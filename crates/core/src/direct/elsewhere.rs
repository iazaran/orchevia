//! Agents that live in another system (v1.2.0): the agent of a company, of a
//! partner or of another program. It gets the task of a step as one message and
//! its answer comes back. It has tools and data of its own, which Orchevia
//! neither sees nor holds back, so a workflow treats it like something that
//! can act, unless the person says that it only answers.
//!
//! Most of them speak A2A, the open protocol for agents (1.0 and 0.3). The
//! others have one address that takes a message.

use super::wire::{Line, Lines, Piece, Used};
use super::Connection;
use crate::no_answer::Why;
use reqwest::header::{HeaderValue, CONTENT_TYPE, RETRY_AFTER};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::time::Duration;

/// What an agent speaks, from `src/lib/ai-services.json`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Speaks {
    A2a,
    Mistral,
    Dify,
    N8n,
    Flowise,
    Langflow,
}

const VERSION: &str = "1.0";
/// A card is a page of text. An answer can hold a small file.
const MAX_CARD: usize = 1_000_000;
const MAX_ANSWER: usize = 30_000_000;
/// How often a line may break off while an agent works.
const MAX_BREAKS: u32 = 8;
const MAX_TRIES: u32 = 3;
/// The first pause before an agent is asked how far it is. The next are longer.
const FIRST_LOOK: Duration = Duration::from_millis(if cfg!(test) { 20 } else { 1000 });
const NOT_JSON: &str = "gave an answer that Orchevia cannot read";

/// Why there is no answer.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) enum Trouble {
    /// Nothing was done there: it was not reached, or it turned the task away.
    Untouched(String),
    /// The same for a reason that another AI does not have.
    NoAnswer(Why, String),
    /// The task arrived, and nobody knows what became of it.
    Unsure(String),
    /// It said itself that this did not work.
    Failed(String),
}

type Heard<T> = Result<T, Trouble>;

#[derive(Debug, Default)]
pub(super) struct Reply {
    pub text: String,
    pub used: Used,
    pub model: String,
}

/// What a person sees about an agent before it gets anything.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Card {
    pub name: String,
    pub about: String,
    /// Who runs it.
    pub provider: String,
    pub skills: Vec<String>,
    pub sign_in: SignIn,
    /// The site that the messages go to.
    pub sends_to: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum SignIn {
    None,
    Key,
    /// A sign-in in a browser or a certificate, which Orchevia does not do.
    Other,
}

/// Read what an agent says about itself.
pub async fn look_up(connection: &Connection) -> Result<Card, String> {
    let stop = std::sync::Arc::default();
    let line = super::open(connection, &stop)
        .await
        .map_err(|(_, problem)| problem)?;
    if line.service.agent != Some(Speaks::A2a) {
        return Err("Only an agent that speaks A2A says what it is.".into());
    }
    let card = read_card(&line).await.map_err(Trouble::words)?;
    let way = way(&card, &line.address)?;
    let text = |at: &str, most| {
        let found = card.pointer(at).and_then(Value::as_str).unwrap_or_default();
        line.hide(&crate::services::shorten(
            &crate::services::plain(found),
            most,
        ))
    };
    let skills = card["skills"].as_array().into_iter().flatten();
    let skills = skills
        .filter_map(|skill| skill["name"].as_str())
        .map(|name| {
            line.hide(&crate::services::shorten(
                &crate::services::plain(name),
                100,
            ))
        })
        .filter(|name| !name.is_empty());
    let name = text("/name", 100);
    Ok(Card {
        name: match name.is_empty() {
            true => way.host.clone(),
            false => name,
        },
        about: text("/description", 500),
        provider: text("/provider/organization", 100),
        skills: skills.take(20).collect(),
        sign_in: sign_ins(&card).0,
        sends_to: way.host,
    })
}

impl Trouble {
    pub(super) fn words(self) -> String {
        match self {
            Self::Untouched(text)
            | Self::NoAnswer(_, text)
            | Self::Unsure(text)
            | Self::Failed(text) => text,
        }
    }

    /// Whether the agent may have done something before that.
    pub(super) fn was_at_work(&self) -> bool {
        matches!(self, Self::Unsure(_) | Self::Failed(_))
    }

    pub(super) fn why(&self) -> Option<Why> {
        match self {
            Self::NoAnswer(why, _) => Some(*why),
            _ => None,
        }
    }
}

/// Give one task to an agent and wait for its answer.
pub(super) async fn ask(
    line: &Line,
    connection: &Connection,
    model: &str,
    prompt: &str,
    alive: &(dyn Fn() + Sync),
) -> Heard<Reply> {
    let reply = match line.service.agent {
        Some(Speaks::A2a) => a2a(line, connection, prompt, alive).await?,
        Some(Speaks::Mistral) => mistral(line, model, prompt, alive).await?,
        Some(Speaks::Dify) => dify(line, prompt, alive).await?,
        Some(Speaks::N8n) => {
            let body = json!({
                "action": "sendMessage",
                "sessionId": uuid::Uuid::new_v4().to_string(),
                "chatInput": prompt
            });
            let key = (line.key.as_deref())
                .map(|key| format!("Basic {}", crate::web_request::base64(key.as_bytes())));
            let call = posts(line, &line.address, &body);
            let text = whole(line, signed(call, "authorization", key)?, alive).await?;
            Reply {
                text: from_n8n(line, &text)?,
                ..Reply::default()
            }
        }
        Some(Speaks::Flowise) => {
            let body = json!({"question": prompt, "streaming": false});
            let call = posts(line, &line.address, &body);
            let text = whole(line, signed(call, "authorization", bearer(line))?, alive).await?;
            let answer = json_of(line, &text)?;
            Reply {
                text: match (answer["text"].as_str(), answer.get("json")) {
                    (Some(text), _) => text.to_string(),
                    (None, Some(json)) => json.to_string(),
                    (None, None) => text_or_none(line, answer.get("text"))?,
                },
                ..Reply::default()
            }
        }
        Some(Speaks::Langflow) => {
            let body = json!({
                "input_value": prompt, "input_type": "chat", "output_type": "chat",
                "session_id": uuid::Uuid::new_v4().to_string()
            });
            let call = posts(line, &line.address, &body);
            let text = whole(line, signed(call, "x-api-key", line.key.clone())?, alive).await?;
            let answer = json_of(line, &text)?;
            let found = answer.pointer("/outputs/0/outputs/0/results/message/text");
            let other = answer.pointer("/outputs/0/outputs/0/messages/0/message");
            Reply {
                text: text_or_none(line, found.or(other))?,
                ..Reply::default()
            }
        }
        None => {
            return Err(Trouble::Failed(
                "This is no agent of another system.".into(),
            ))
        }
    };
    if reply.text.trim().is_empty() {
        return Err(Trouble::Failed(format!(
            "{} is done and gave no answer. Say in the task what it should write back.",
            line.name()
        )));
    }
    Ok(reply)
}

// -- Any of them ---------------------------------------------------------------

fn posts(line: &Line, address: &str, body: &Value) -> reqwest::RequestBuilder {
    (line.client.post(address))
        .header(CONTENT_TYPE, "application/json")
        .body(body.to_string())
}

fn bearer(line: &Line) -> Option<String> {
    line.key.as_ref().map(|key| format!("Bearer {key}"))
}

fn signed(
    call: reqwest::RequestBuilder,
    header: &str,
    value: Option<String>,
) -> Heard<reqwest::RequestBuilder> {
    let Some(value) = value else {
        return Ok(call);
    };
    let mut value = HeaderValue::from_str(&value).map_err(|_| {
        Trouble::Untouched("This key has characters that no key has. Save it again.".into())
    })?;
    value.set_sensitive(true);
    let header = reqwest::header::HeaderName::from_bytes(header.as_bytes()).map_err(|_| {
        Trouble::Untouched("This agent wants its key in a way that cannot be sent.".into())
    })?;
    Ok(call.header(header, value))
}

/// Send a request. The agent does its work once, so only what it turned away
/// is sent again.
async fn send(
    line: &Line,
    call: reqwest::RequestBuilder,
    alive: &(dyn Fn() + Sync),
) -> Heard<reqwest::Response> {
    let name = line.name();
    let mut tries = 1;
    loop {
        let lost = || Trouble::Unsure(lost(&name));
        let once = call
            .try_clone()
            .ok_or_else(|| Trouble::Untouched("The request could not be prepared.".into()))?;
        let response = once
            .send()
            .await
            .map_err(|error| match error.is_connect() {
                true => Trouble::NoAnswer(
                    Why::Unreachable,
                    format!(
                        "{name} cannot be reached. Check the address and the internet connection."
                    ),
                ),
                false => lost(),
            })?;
        alive();
        let status = response.status().as_u16();
        if response.status().is_success() {
            return Ok(response);
        }
        let pause = (response.headers().get(RETRY_AFTER))
            .and_then(|text| text.to_str().ok()?.trim().parse().ok())
            .map_or(Duration::from_secs(1 << tries), Duration::from_secs);
        let text = body(response, 100_000, alive).await.unwrap_or_default();
        // `429` says that nothing was done. `503` can also come from something
        // in front of an agent that is at work already.
        let again = status == 429 || (status == 503 && !line.acts);
        if again && tries < MAX_TRIES && pause <= Duration::from_secs(60) {
            tries += 1;
            tokio::time::sleep(pause).await;
            alive();
            continue;
        }
        return Err(turned_away(line, status, &text));
    }
}

/// The text at the place where the answer stands. Nothing there is no answer,
/// and anything else than a text is a part that nobody can read.
fn text_or_none(line: &Line, found: Option<&Value>) -> Heard<String> {
    match found {
        None | Some(Value::Null) => Ok(String::new()),
        Some(Value::String(text)) => Ok(text.clone()),
        Some(_) => Err(broken(line)),
    }
}

/// A part of an answer that has not the form of one. The rest could say
/// something else without it, so none of it is an answer.
fn broken(line: &Line) -> Trouble {
    Trouble::Unsure(unreadable(&line.name()))
}

fn unreadable(name: &str) -> String {
    format!("A part of the answer of {name} cannot be read. It may have done its work all the same: look there before you run this step again.")
}

fn lost(name: &str) -> String {
    format!("The connection to {name} broke off after it got the task. It may have done its work all the same: look there before you run this step again.")
}

/// What a status means when it is no answer.
fn turned_away(line: &Line, status: u16, text: &str) -> Trouble {
    let name = line.name();
    let said = super::wire::said(text, &|text| line.hide(text));
    let quote = |text: String| match said.is_empty() {
        true => text,
        false => format!("{text} It said: {said}"),
    };
    match status {
        401 | 403 => {
            let problem = match line.key {
                Some(_) => {
                    format!("{name} did not accept the key. Check it in Settings under Keys.")
                }
                None => format!("{name} needs a key. Choose one in Settings under AI agents."),
            };
            Trouble::NoAnswer(Why::NoKey, quote(problem))
        }
        402 => Trouble::NoAnswer(
            Why::NoCredit,
            quote(format!("There is no credit left with {name}.")),
        ),
        404 | 405 => Trouble::Untouched(quote(format!(
            "There is no agent at this address of {name}. Check it in Settings under AI agents."
        ))),
        503 if line.acts => Trouble::Unsure(quote(format!(
            "{name} did not take the task or could not finish it (503). It may have done a part of the work: look there before you run this step again."
        ))),
        429 | 503 => Trouble::NoAnswer(
            Why::Busy,
            quote(format!("{name} is busy. Try again later.")),
        ),
        // Something there gave up while the agent was working.
        500.. => Trouble::Unsure(quote(format!(
            "{name} has a problem of its own ({status}). It may have done a part of the work: look there before you run this step again."
        ))),
        _ => Trouble::Failed(quote(format!("{name} did not accept the task ({status})."))),
    }
}

async fn body(
    mut response: reqwest::Response,
    most: usize,
    alive: &(dyn Fn() + Sync),
) -> Option<String> {
    let mut bytes = Vec::new();
    while let Some(chunk) = response.chunk().await.ok()? {
        alive();
        bytes.extend_from_slice(&chunk);
        if bytes.len() > most {
            return None;
        }
    }
    Some(String::from_utf8_lossy(&bytes).into_owned())
}

/// The whole answer to a request, as it arrived.
async fn whole(
    line: &Line,
    call: reqwest::RequestBuilder,
    alive: &(dyn Fn() + Sync),
) -> Heard<String> {
    let response = send(line, call, alive).await?;
    let text = body(response, MAX_ANSWER, alive).await;
    text.ok_or_else(|| Trouble::Unsure(lost(&line.name())))
}

fn json_of(line: &Line, text: &str) -> Heard<Value> {
    serde_json::from_str(text).map_err(|_| {
        Trouble::Unsure(format!(
            "{} {NOT_JSON}. Look there what it did.",
            line.name()
        ))
    })
}

// -- A2A -------------------------------------------------------------------------

/// Where and how an agent takes messages.
#[derive(Debug, Clone, PartialEq, Eq)]
struct Way {
    url: String,
    host: String,
    /// 1.0, and not the older 0.3.
    new: bool,
    /// With paths and not as calls in one address.
    paths: bool,
    tenant: Option<String>,
    /// The header that the key goes into, and what stands before it.
    header: String,
    before: &'static str,
}

fn origin(address: &str) -> Option<String> {
    let url = reqwest::Url::parse(address).ok()?;
    Some(url.origin().ascii_serialization())
}

/// The places where a card can be, best first.
fn places(address: &str) -> Vec<String> {
    if address.ends_with(".json") {
        return vec![address.to_string()];
    }
    let mut found = vec![format!("{address}/.well-known/agent-card.json")];
    found.extend(origin(address).map(|own| format!("{own}/.well-known/agent-card.json")));
    found.push(format!("{address}/.well-known/agent.json"));
    found.push(address.to_string());
    found.dedup();
    found
}

async fn read_card(line: &Line) -> Heard<Value> {
    let mut last = None;
    for place in places(&line.address) {
        // The card is for everyone. Only one that is not gets the key.
        for key in [None, bearer(line)] {
            let asks = key.is_some();
            let call = signed(line.client.get(&place), "authorization", key)?
                .timeout(Duration::from_secs(30));
            let response = call.send().await.map_err(|_| {
                Trouble::NoAnswer(
                    Why::Unreachable,
                    format!(
                        "{} cannot be reached. Check the address and the internet connection.",
                        line.name()
                    ),
                )
            })?;
            let status = response.status().as_u16();
            let text = body(response, MAX_CARD, &|| {}).await.unwrap_or_default();
            if (200..300).contains(&status) {
                let card = serde_json::from_str::<Value>(&text).unwrap_or_default();
                if card["supportedInterfaces"].is_array() || card["url"].is_string() {
                    return Ok(card);
                }
            }
            if matches!(status, 401 | 403) {
                last = Some(turned_away(line, status, &text));
                if !asks && line.key.is_some() {
                    continue;
                }
            }
            break;
        }
    }
    Err(last.unwrap_or_else(|| {
        Trouble::Untouched(format!(
            "Orchevia found no agent at {}. Enter the address that its owner gives for A2A, or the address of its card (agent-card.json).",
            line.name()
        ))
    }))
}

/// How to reach the agent of a card, or why Orchevia cannot.
fn way(card: &Value, from: &str) -> Result<Way, String> {
    let text = |value: &Value| value.as_str().unwrap_or_default().trim().to_string();
    let mut found = Vec::new();
    for one in card["supportedInterfaces"].as_array().into_iter().flatten() {
        let version = text(&one["protocolVersion"]);
        let new = version.starts_with("1.") || version == "1";
        let binding = text(&one["protocolBinding"]);
        let paths = binding == "HTTP+JSON";
        if (new && paths) || (binding == "JSONRPC" && (new || version.starts_with("0.3"))) {
            found.push((new, paths, text(&one["url"]), text(&one["tenant"])));
        }
    }
    // The form of 0.3, which cards of 1.0 can have beside theirs.
    let old = text(&card["protocolVersion"]);
    if found.is_empty() && (old.starts_with("0.3") || old.starts_with("0.2")) {
        let main = text(&card["preferredTransport"]);
        if main.is_empty() || main == "JSONRPC" {
            found.push((false, false, text(&card["url"]), String::new()));
        }
        for one in card["additionalInterfaces"]
            .as_array()
            .into_iter()
            .flatten()
        {
            if one["transport"] == "JSONRPC" {
                found.push((false, false, text(&one["url"]), String::new()));
            }
        }
    }
    // The newest first, else as the agent prefers.
    found.sort_by_key(|(new, ..)| !new);
    let Some((new, paths, url, tenant)) = found.into_iter().next() else {
        return Err("This agent speaks a form of A2A that Orchevia does not know. It knows 1.0 and 0.3 over HTTP.".into());
    };
    let parsed = reqwest::Url::parse(&url).ok();
    let host = parsed.as_ref().and_then(|url| url.host_str());
    let (Some(parsed), Some(host)) = (&parsed, host) else {
        return Err("The card of this agent has no address that works.".into());
    };
    let near = reqwest::Url::parse(from)
        .ok()
        .and_then(|url| url.host_str().map(crate::web_request::names_own_network))
        .unwrap_or(false);
    let own = crate::web_request::names_own_network(host);
    // A page on the internet does not say what is asked in the own network.
    let safe = match parsed.scheme() {
        "https" => !own || near,
        "http" => own && near,
        _ => false,
    };
    if !safe || !parsed.username().is_empty() || parsed.password().is_some() {
        return Err(format!(
            "The card of this agent sends messages to {host}, and that address is not safe."
        ));
    }
    let (header, before) = sign_ins(card).1;
    Ok(Way {
        host: host.to_string(),
        url: url.trim_end_matches('/').to_string(),
        new,
        paths,
        tenant: Some(tenant).filter(|tenant| !tenant.is_empty()),
        header,
        before,
    })
}

/// What a card wants as a sign-in, and how a key is sent.
fn sign_ins(card: &Value) -> (SignIn, (String, &'static str)) {
    let plain = ("authorization".to_string(), "Bearer ");
    let wanted = ["securityRequirements", "security"]
        .iter()
        .find_map(|name| card[*name].as_array().filter(|all| !all.is_empty()));
    let Some(wanted) = wanted else {
        return (SignIn::None, plain);
    };
    let kind = |name: &str| -> Option<(String, &'static str)> {
        let scheme = &card["securitySchemes"][name];
        let text = |value: &Value| value.as_str().unwrap_or_default().to_ascii_lowercase();
        let (key, http) = (
            scheme.get("apiKeySecurityScheme"),
            scheme.get("httpAuthSecurityScheme"),
        );
        let key = key.or_else(|| (scheme["type"] == "apiKey").then_some(scheme));
        let http = http.or_else(|| (scheme["type"] == "http").then_some(scheme));
        if let Some(key) = key {
            let place = key.get("location").or_else(|| key.get("in"));
            let name = key["name"].as_str().unwrap_or_default().trim();
            return (place.map(text).as_deref() == Some("header") && !name.is_empty())
                .then(|| (name.to_string(), ""));
        }
        match text(&http?["scheme"]).as_str() {
            "bearer" => Some(("authorization".to_string(), "Bearer ")),
            "basic" => Some(("authorization".to_string(), "Basic ")),
            _ => None,
        }
    };
    let mut open = false;
    for one in wanted {
        // `{"schemes": {"key": {}}}` in 1.0, `{"key": []}` in 0.3.
        let names = one.get("schemes").unwrap_or(one).as_object();
        let names: Vec<&String> = names.into_iter().flat_map(|all| all.keys()).collect();
        match names.as_slice() {
            [] => open = true,
            [name] => {
                if let Some(how) = kind(name) {
                    return (SignIn::Key, how);
                }
            }
            // Two sign-ins at the same time.
            _ => {}
        }
    }
    (if open { SignIn::None } else { SignIn::Other }, plain)
}

/// One agent and the task that it works on. Dropped before the end, it tells
/// the agent to stop.
struct Work<'a> {
    line: &'a Line,
    client: reqwest::Client,
    way: Way,
    task: Option<String>,
}

impl Drop for Work<'_> {
    fn drop(&mut self) {
        let Some(id) = self.task.take() else {
            return;
        };
        let (Ok(call), Ok(runtime)) = (
            self.call(Ask::Stop, json!({ "id": id })),
            tokio::runtime::Handle::try_current(),
        ) else {
            return;
        };
        // As far as it goes: nobody waits for this answer.
        runtime.spawn(call.timeout(Duration::from_secs(20)).send());
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Ask {
    Start,
    Look,
    Stop,
}

impl Work<'_> {
    fn call(&self, ask: Ask, mut params: Value) -> Heard<reqwest::RequestBuilder> {
        let way = &self.way;
        let id = params["id"].as_str().unwrap_or_default().to_string();
        let call = if way.paths {
            let task: String = reqwest::Url::parse("https://a.example")
                .ok()
                .and_then(|mut url| {
                    url.path_segments_mut().ok()?.push(&id);
                    Some(url.path().to_string())
                })
                .unwrap_or_default();
            let tenant = way.tenant.as_ref().map(|name| format!("/{name}"));
            let base = format!("{}{}", way.url, tenant.unwrap_or_default());
            match ask {
                Ask::Start => (self.client.post(format!("{base}/message:send")))
                    .header(CONTENT_TYPE, "application/a2a+json")
                    .body(params.to_string()),
                Ask::Look => self.client.get(format!("{base}/tasks{task}")),
                Ask::Stop => (self.client.post(format!("{base}/tasks{task}:cancel")))
                    .header(CONTENT_TYPE, "application/a2a+json")
                    .body("{}"),
            }
        } else {
            if let Some(tenant) = &way.tenant {
                params["tenant"] = json!(tenant);
            }
            let method = match (ask, way.new) {
                (Ask::Start, true) => "SendMessage",
                (Ask::Look, true) => "GetTask",
                (Ask::Stop, true) => "CancelTask",
                (Ask::Start, false) => "message/send",
                (Ask::Look, false) => "tasks/get",
                (Ask::Stop, false) => "tasks/cancel",
            };
            let body = json!({
                "jsonrpc": "2.0", "id": uuid::Uuid::new_v4().to_string(),
                "method": method, "params": params
            });
            (self.client.post(&way.url))
                .header(CONTENT_TYPE, "application/json")
                .body(body.to_string())
        };
        let call = match way.new {
            true => call.header("A2A-Version", VERSION),
            false => call,
        };
        let key = self.line.key.as_ref().map(|key| match way.before {
            "Basic " => format!("Basic {}", crate::web_request::base64(key.as_bytes())),
            before => format!("{before}{key}"),
        });
        signed(call, &way.header, key)
    }

    /// The task or the message in an answer.
    fn result(&self, text: &str) -> Heard<Value> {
        let mut answer = json_of(self.line, text)?;
        if let Some(error) = answer.get("error").filter(|error| !error.is_null()) {
            let said = super::wire::said(&json!({ "error": error }).to_string(), &|text| {
                self.line.hide(text)
            });
            return Err(Trouble::Failed(format!(
                "{} did not do the task. It said: {said}",
                self.line.name()
            )));
        }
        if !self.way.paths {
            answer = answer["result"].take();
        }
        Ok(answer)
    }
}

async fn a2a(
    line: &Line,
    connection: &Connection,
    prompt: &str,
    alive: &(dyn Fn() + Sync),
) -> Heard<Reply> {
    let card = read_card(line).await?;
    alive();
    let way = way(&card, &line.address).map_err(Trouble::Untouched)?;
    // Its owner can send it elsewhere at any time. The person decides that.
    if connection.sends_to.as_deref().map(str::trim) != Some(way.host.as_str()) {
        return Err(Trouble::Untouched(format!(
            "This agent now takes its messages at {}. Look it up again in Settings under AI agents to agree to that.",
            way.host
        )));
    }
    if let (Some(_), Some(name)) = (&line.key, connection.key_name()) {
        if !crate::keys::may_go_to(&line.hosts, &way.host) {
            return Err(Trouble::Untouched(super::not_there(name, &way.host)));
        }
    }
    let mut work = Work {
        client: super::client(&way.url).map_err(Trouble::Untouched)?,
        line,
        way,
        task: None,
    };
    let id = uuid::Uuid::new_v4().to_string();
    let message = match work.way.new {
        true => json!({"messageId": id, "role": "ROLE_USER", "parts": [{"text": prompt}]}),
        false => {
            json!({"kind": "message", "messageId": id, "role": "user", "parts": [{"kind": "text", "text": prompt}]})
        }
    };
    let mut wishes =
        json!({"acceptedOutputModes": ["text/plain", "text/markdown", "application/json"]});
    match work.way.new {
        true => wishes["returnImmediately"] = json!(true),
        false => wishes["blocking"] = json!(false),
    }
    let call = work.call(
        Ask::Start,
        json!({"message": message, "configuration": wishes}),
    )?;
    let text = whole(line, call, alive).await?;
    let mut found = work.result(&text)?;
    // `{"task": …}` or `{"message": …}` in 1.0, the thing itself in 0.3.
    for name in ["task", "message"] {
        if work.way.new && found[name].is_object() {
            let is_task = name == "task";
            found = found[name].take();
            if !is_task {
                found["kind"] = json!("message");
            }
            break;
        }
    }
    if found["kind"] == "message" || !found["status"].is_object() {
        return Ok(Reply {
            text: parts(&found["parts"]).ok_or_else(|| broken(line))?,
            ..Reply::default()
        });
    }
    work.task = found["id"].as_str().map(str::to_string);
    let mut wait = FIRST_LOOK;
    let mut breaks = 0;
    loop {
        match state(&found).as_str() {
            "completed" => {
                work.task = None;
                return Ok(Reply {
                    text: outcome(&found).ok_or_else(|| broken(line))?,
                    ..Reply::default()
                });
            }
            "failed" | "canceled" | "rejected" => {
                work.task = None;
                let said = told(&found).unwrap_or_default();
                let said = line.hide(&crate::services::shorten(&said, 500));
                let what = match state(&found).as_str() {
                    "rejected" => "turned the task down",
                    "canceled" => "stopped the task",
                    _ => "could not do the task",
                };
                return Err(Trouble::Failed(match said.is_empty() {
                    true => format!("{} {what}.", line.name()),
                    false => format!("{} {what}. It said: {said}", line.name()),
                }));
            }
            "input_required" => {
                let question = told(&found).ok_or_else(|| broken(line))?;
                return asks_back(line, &question, prompt);
            }
            "auth_required" => {
                return Err(Trouble::Failed(format!(
                    "{} needs someone to sign in there before it can go on. Do that in its own app, then run this step again.",
                    line.name()
                )))
            }
            _ => {}
        }
        let Some(id) = work.task.clone() else {
            return Err(Trouble::Unsure(format!(
                "{} works on the task and does not say how to ask for its answer. Look there what it did.",
                line.name()
            )));
        };
        tokio::time::sleep(wait).await;
        wait = (wait * 3 / 2).min(Duration::from_secs(10));
        // To look is harmless, so a line that breaks off is tried again.
        let look = work.call(Ask::Look, json!({ "id": id }))?;
        let look = look.timeout(Duration::from_secs(60));
        let next = match look.send().await {
            Ok(response) if response.status().is_success() => {
                body(response, MAX_ANSWER, &|| {}).await
            }
            Ok(response) if matches!(response.status().as_u16(), 429 | 500..) => None,
            Ok(response) => {
                let status = response.status().as_u16();
                let text = body(response, 100_000, &|| {}).await.unwrap_or_default();
                return Err(Trouble::Unsure(turned_away(line, status, &text).words()));
            }
            Err(_) => None,
        };
        match next {
            Some(text) => {
                breaks = 0;
                let mut now = work.result(&text)?;
                if now["task"].is_object() {
                    now = now["task"].take();
                }
                // A task that stands still is no sign of life.
                if now != found {
                    alive();
                }
                found = now;
            }
            None if breaks < MAX_BREAKS => breaks += 1,
            None => return Err(Trouble::Unsure(lost(&line.name()))),
        }
    }
}

/// `TASK_STATE_INPUT_REQUIRED` and `input-required` are the same.
fn state(task: &Value) -> String {
    let name = task["status"]["state"].as_str().unwrap_or_default();
    name.trim_start_matches("TASK_STATE_")
        .to_ascii_lowercase()
        .replace('-', "_")
}

/// The texts of a message or a result. A file is only named: nothing is
/// fetched from an address that an answer holds. `None` when a part holds
/// nothing that can be read.
fn parts(parts: &Value) -> Option<String> {
    let mut found = Vec::new();
    let all = match parts {
        Value::Null => &[],
        parts => parts.as_array()?.as_slice(),
    };
    for part in all {
        if let Some(text) = part.get("text").filter(|text| !text.is_null()) {
            found.push(text.as_str()?.to_string());
            continue;
        }
        if let Some(data) = part.get("data").filter(|data| !data.is_null()) {
            let text = serde_json::to_string_pretty(data).unwrap_or_default();
            found.push(format!("```json\n{text}\n```"));
            continue;
        }
        let file = part.get("file").unwrap_or(part);
        let name = ["filename", "name"]
            .iter()
            .find_map(|name| file[*name].as_str())
            .map(str::trim)
            .filter(|name| !name.is_empty())
            .unwrap_or("without a name");
        let at = ["url", "fileWithUri", "uri"]
            .iter()
            .find_map(|name| file[*name].as_str());
        match at {
            Some(at) => found.push(format!("File: {name}, {at}")),
            None if file
                .get("raw")
                .or_else(|| file.get("fileWithBytes"))
                .is_some() =>
            {
                found.push(format!("File: {name}, which Orchevia did not save"));
            }
            None => return None,
        }
    }
    Some(found.join("\n"))
}

/// The last words of an agent about its task.
fn told(task: &Value) -> Option<String> {
    parts(&task["status"]["message"]["parts"])
}

/// `None` when a part of it cannot be read.
fn outcome(task: &Value) -> Option<String> {
    let mut texts = Vec::new();
    let artifacts = match &task["artifacts"] {
        Value::Null => &[],
        artifacts => artifacts.as_array()?.as_slice(),
    };
    for one in artifacts {
        // One without its parts is one that did not arrive whole.
        texts.push(parts(one.get("parts").filter(|all| all.is_array())?)?);
    }
    texts.retain(|text| !text.trim().is_empty());
    if !texts.is_empty() {
        return Some(texts.join("\n\n"));
    }
    let last = told(task)?;
    if !last.trim().is_empty() {
        return Some(last);
    }
    for message in task["history"].as_array().into_iter().flatten().rev() {
        if matches!(message["role"].as_str(), Some("ROLE_AGENT" | "agent")) {
            let text = parts(&message["parts"])?;
            if !text.trim().is_empty() {
                return Some(text);
            }
        }
    }
    Some(String::new())
}

/// The agent wants to know something first. A step that may ask the person
/// passes the question on; the answer starts the task again with it.
fn asks_back(line: &Line, question: &str, prompt: &str) -> Heard<Reply> {
    let question = question.trim();
    if question.is_empty() {
        return Err(Trouble::Failed(format!(
            "{} wants to know something first and does not say what.",
            line.name()
        )));
    }
    if !prompt.contains(crate::questions::QUESTIONS_FENCE) {
        return Err(Trouble::Failed(format!(
            "{} wants to know something first: “{}” Write the answer into the task of this step, or let the step ask you questions.",
            line.name(),
            line.hide(&crate::services::shorten(question, 500))
        )));
    }
    Ok(Reply {
        text: format!(
            "```{}\n{}\n```",
            crate::questions::QUESTIONS_FENCE,
            json!([{ "question": question }])
        ),
        ..Reply::default()
    })
}

// -- One address that takes a message --------------------------------------------

async fn mistral(
    line: &Line,
    agent: &str,
    prompt: &str,
    alive: &(dyn Fn() + Sync),
) -> Heard<Reply> {
    let body = json!({"agent_id": agent, "inputs": prompt, "stream": false, "store": false});
    let call = posts(line, &format!("{}/conversations", line.address), &body);
    let text = whole(line, signed(call, "authorization", bearer(line))?, alive).await?;
    let answer = json_of(line, &text)?;
    let mut reply = Reply::default();
    for one in answer["outputs"].as_array().into_iter().flatten() {
        match one["type"].as_str().unwrap_or_default() {
            "message.output" => {
                // What it said before it handed the work on is not the answer.
                reply.text = match &one["content"] {
                    Value::Array(chunks) => {
                        let mut whole = String::new();
                        for chunk in chunks {
                            match (chunk["text"].as_str(), chunk["type"].as_str()) {
                                (Some(text), _) => whole.push_str(text),
                                (None, Some("text") | None) => return Err(broken(line)),
                                // A file or a source.
                                (None, Some(_)) => {}
                            }
                        }
                        whole
                    }
                    content => text_or_none(line, Some(content))?,
                };
                if let Some(model) = one["model"].as_str() {
                    reply.model = model.to_string();
                }
            }
            "function.call" => {
                return Err(Trouble::Failed(
                    "This Mistral agent wants to use a function of its own program, which Orchevia does not have. Take the function out of the agent, or choose another one.".into(),
                ))
            }
            _ => {}
        }
    }
    let count = |name: &str| answer["usage"][name].as_u64();
    if let (Some(input), Some(output)) = (count("prompt_tokens"), count("completion_tokens")) {
        reply.used = Used {
            known: true,
            input,
            output,
            ..Used::default()
        };
    }
    Ok(reply)
}

/// The Mistral agents of a key.
pub(super) async fn agents(line: &Line) -> Result<Vec<super::ModelInfo>, String> {
    let address = format!("{}/agents/pages?page_size=200", line.address);
    let call = signed(line.client.get(address), "authorization", bearer(line));
    let call = call
        .map_err(Trouble::words)?
        .timeout(Duration::from_secs(30));
    let text = whole(line, call, &|| {}).await.map_err(Trouble::words)?;
    let answer = json_of(line, &text).map_err(Trouble::words)?;
    let all = ["data", "agents", "items"]
        .iter()
        .find_map(|name| answer[*name].as_array())
        .or_else(|| answer.as_array());
    let found: Vec<_> = all
        .into_iter()
        .flatten()
        .filter_map(|agent| {
            let id = agent["id"].as_str()?.to_string();
            let name = agent["name"].as_str().unwrap_or(&id).to_string();
            Some(super::ModelInfo { id, name })
        })
        .collect();
    if found.is_empty() {
        return Err("There is no agent yet. Make one on the website of Mistral first.".into());
    }
    Ok(found)
}

async fn dify(line: &Line, prompt: &str, alive: &(dyn Fn() + Sync)) -> Heard<Reply> {
    // Its agents only answer in parts.
    let body = json!({
        "query": prompt, "inputs": {}, "response_mode": "streaming", "user": "orchevia"
    });
    let call = posts(line, &format!("{}/chat-messages", line.address), &body);
    let mut response = send(line, signed(call, "authorization", bearer(line))?, alive).await?;
    let mut lines = Lines::default();
    let mut reply = Reply::default();
    // Whether all of the text so far came in the parts of an agent.
    let mut in_parts = false;
    let mut ended = false;
    let mut size = 0;
    loop {
        let chunk = match response.chunk().await {
            Ok(chunk) => chunk,
            Err(_) if ended => None,
            Err(_) => return Err(Trouble::Unsure(lost(&line.name()))),
        };
        let pieces = match &chunk {
            Some(chunk) => {
                size += chunk.len();
                if size > MAX_ANSWER {
                    return Err(Trouble::Unsure(lost(&line.name())));
                }
                lines.read(chunk)
            }
            None => std::mem::take(&mut lines).rest().into_iter().collect(),
        };
        for piece in pieces {
            let event = match piece {
                Piece::Event(event) => event,
                Piece::End => continue,
                Piece::Damaged if ended => continue,
                // Without this part the rest means something else.
                Piece::Damaged => return Err(broken(line)),
            };
            if event["event"] != "ping" {
                alive();
            }
            ended |= of_dify(line, &event, &mut reply, &mut in_parts)?;
        }
        if chunk.is_none() {
            break;
        }
    }
    if !ended {
        return Err(Trouble::Unsure(lost(&line.name())));
    }
    Ok(reply)
}

/// One event of Dify. Gives whether the answer is whole.
fn of_dify(line: &Line, event: &Value, reply: &mut Reply, in_parts: &mut bool) -> Heard<bool> {
    let kind = event["event"].as_str().ok_or_else(|| broken(line))?;
    let answer = match kind {
        "agent_message" | "message" | "message_replace" => {
            event["answer"].as_str().ok_or_else(|| broken(line))?
        }
        _ => "",
    };
    let failed = |said: &Value| {
        let said = said.as_str().unwrap_or("it did not say why");
        let said = line.hide(&crate::services::shorten(said, 300));
        Trouble::Failed(format!("{} could not do the task: {said}", line.name()))
    };
    match kind {
        "agent_message" => {
            *in_parts |= reply.text.is_empty();
            reply.text.push_str(answer);
        }
        // After the parts of an agent, this holds the whole answer once more.
        // Every other message is the next part, also when it says the same.
        "message" if *in_parts && answer.starts_with(reply.text.as_str()) => {
            reply.text = answer.to_string();
            *in_parts = false;
        }
        "message" => {
            reply.text.push_str(answer);
            *in_parts = false;
        }
        "message_replace" => reply.text = answer.to_string(),
        "message_end" => {
            let usage = &event["metadata"]["usage"];
            let count = |name: &str| usage[name].as_u64();
            if let (Some(input), Some(output)) =
                (count("prompt_tokens"), count("completion_tokens"))
            {
                let price = &usage["total_price"];
                let price = price
                    .as_f64()
                    .or_else(|| price.as_str()?.trim().parse().ok());
                reply.used = Used {
                    known: true,
                    input,
                    output,
                    cost: price.filter(|_| usage["currency"] == "USD"),
                    ..Used::default()
                };
            }
            return Ok(true);
        }
        "error" => return Err(failed(&event["message"])),
        "workflow_finished" if event["data"]["status"] == "failed" => {
            return Err(failed(&event["data"]["error"]))
        }
        "human_input_required" | "workflow_paused" => {
            return Err(Trouble::Unsure(format!(
                "{} waits for a person there. Go on in its own app.",
                line.name()
            )))
        }
        _ => {}
    }
    Ok(false)
}

/// Whether a text is the beginning of JSON and not all of it.
fn cut_off(text: &str) -> bool {
    let text = text.trim();
    let mut inside = text.chars().filter(|c| !c.is_whitespace());
    let (first, second) = (inside.next(), inside.next());
    let begins = match first {
        Some('{') => second.is_none_or(|c| matches!(c, '"' | '}')),
        Some('[') => second.is_none_or(|c| matches!(c, '"' | '{' | '[' | ']')),
        _ => false,
    };
    if begins && !text.ends_with(['}', ']']) {
        return true;
    }
    // It can also end with a bracket that is inside one of its texts.
    let mut all = serde_json::Deserializer::from_str(text).into_iter::<Value>();
    let stops = all.find_map(Result::err).is_some_and(|e| e.is_eof());
    stops && matches!(first, Some('{' | '[' | '"'))
}

/// The answer of a chat of n8n: one object, or one for each part in its own
/// line, from a `begin` to an `end` for each step that speaks. A part that is
/// missing or broken is no answer.
fn from_n8n(line: &Line, text: &str) -> Heard<String> {
    if let Ok(answer) = serde_json::from_str::<Value>(text) {
        let answer = answer.get(0).unwrap_or(&answer);
        if answer["type"].is_null() {
            let found = ["output", "text", "message"]
                .iter()
                .find_map(|name| answer[*name].as_str())
                .or_else(|| answer.as_str());
            // `{"output": null}` says nothing.
            let says = |all: &serde_json::Map<_, _>| all.values().any(|one| !one.is_null());
            return Ok(match found {
                Some(found) => found.to_string(),
                None if answer.as_object().is_some_and(says) => answer.to_string(),
                None => String::new(),
            });
        }
    }
    let parts: Vec<Option<Value>> = (text.lines().map(str::trim))
        .filter(|one| !one.is_empty())
        .map(|one| serde_json::from_str(one).ok())
        .collect();
    let frame = |part: &Value| {
        let kind = part["type"].as_str();
        kind.is_some_and(|kind| matches!(kind, "begin" | "item" | "end" | "error"))
    };
    if !parts.iter().flatten().any(frame) {
        return match cut_off(text) {
            true => Err(Trouble::Unsure(lost(&line.name()))),
            false => Ok(text.to_string()),
        };
    }
    let mut whole = String::new();
    let (mut open, mut ended) = (0_usize, false);
    let broken = || broken(line);
    for part in parts {
        let part = part.ok_or_else(broken)?;
        let content = part["content"].as_str();
        match part["type"].as_str() {
            Some("begin") => open += 1,
            Some("end") => {
                open = open.checked_sub(1).ok_or_else(broken)?;
                ended = true;
            }
            Some("item") if open > 0 => whole.push_str(content.ok_or_else(broken)?),
            Some("item") | None => return Err(broken()),
            Some("error") => {
                let said = content.unwrap_or("it did not say why");
                let said = line.hide(&crate::services::shorten(said, 300));
                return Err(Trouble::Failed(format!(
                    "{} could not do the task. It said: {said}",
                    line.name()
                )));
            }
            // News about its tools.
            Some(_) => {}
        }
    }
    match ended && open == 0 {
        true => Ok(whole),
        false => Err(Trouble::Unsure(lost(&line.name()))),
    }
}

#[cfg(test)]
#[path = "elsewhere_tests.rs"]
mod tests;
