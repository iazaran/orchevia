//! One question and its answer, in the three forms that AI services speak:
//! `messages` (Anthropic), `responses` (OpenAI) and `chat` (nearly all the
//! others). The rest of the app sees only [`Turn`] and [`Output`].

use super::Service;
use crate::no_answer::Why;
use serde::Deserialize;
use serde_json::{json, Value};
use std::time::Duration;

/// The newest form of the Messages API this was written against.
const MESSAGES_VERSION: &str = "2026-10-21";
const FALLBACKS: &str = "server-side-fallback-2026-07-01";
/// No answer of a model is larger.
const MAX_ANSWER: usize = 60_000_000;
/// How long to wait for what comes after a whole answer.
const LAST_NUMBERS: Duration = Duration::from_secs(5);
const TRIES: u32 = 5;

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Protocol {
    Messages,
    Responses,
    #[default]
    Chat,
}

/// A tool as every service describes it.
#[derive(Debug, Clone)]
pub struct Tool {
    pub name: String,
    pub about: String,
    pub schema: Value,
}

/// A tool that the model wants to use.
#[derive(Debug, Clone)]
pub struct Call {
    pub id: String,
    pub name: String,
    /// The text it wrote, when that is not an object.
    pub input: Result<Value, String>,
}

/// A picture or a PDF that a tool found, in base64.
#[derive(Debug, Clone)]
pub struct Media {
    pub kind: String,
    pub data: String,
}

/// What a tool answered.
#[derive(Debug, Clone, Default)]
pub struct Output {
    pub id: String,
    pub text: String,
    pub failed: bool,
    pub media: Option<Media>,
    /// Whether a file was made that was not there before.
    pub created: bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Stop {
    Done,
    Tools,
    /// The service wants the same conversation once more to go on.
    Again,
    /// The answer is longer than the model may write.
    Cut,
    /// The conversation is longer than the model can read.
    Full,
    Refused(String),
    /// It ended for a reason that does not mean a whole answer.
    Odd(String),
}

/// Tokens as the Messages API counts them: what came from the cache is not
/// part of `input`.
#[derive(Debug, Clone, Copy, Default, PartialEq)]
pub struct Used {
    /// Whether the service said anything about it.
    pub known: bool,
    pub input: u64,
    pub output: u64,
    pub read: u64,
    pub created: u64,
    /// What the service looked up on the web, which it bills apart.
    pub searches: u64,
    /// In US dollars, when the service says it.
    pub cost: Option<f64>,
}

#[derive(Debug, Clone)]
pub struct Turn {
    pub text: String,
    pub calls: Vec<Call>,
    /// What the service looked up on the web by itself.
    pub searches: Vec<String>,
    pub stop: Stop,
    pub used: Used,
    /// The model that answered; empty when it does not say.
    pub model: String,
}

/// A failed request, in words for a person.
#[derive(Debug, Clone)]
pub struct Problem {
    pub message: String,
    again: bool,
    pause: Option<Duration>,
    /// The answer of the service to a request that it did not accept.
    refused: Option<String>,
    /// Set when another AI could answer in its place.
    pub why: Option<Why>,
}

impl Problem {
    fn new(message: impl Into<String>) -> Self {
        Self {
            message: message.into(),
            again: false,
            pause: None,
            refused: None,
            why: None,
        }
    }

    fn passing(message: impl Into<String>) -> Self {
        Self {
            again: true,
            ..Self::new(message)
        }
    }
}

/// Where the questions go, and the key.
pub struct Line {
    pub client: reqwest::Client,
    /// Without `/` at its end.
    pub address: String,
    pub key: Option<String>,
    /// Where the key may go.
    pub hosts: Vec<String>,
    pub service: &'static Service,
    /// It can do things there that nobody sees here.
    pub acts: bool,
}

impl Line {
    pub fn name(&self) -> String {
        if !self.service.address.is_empty() {
            return self.service.short_name().to_string();
        }
        let url = reqwest::Url::parse(&self.address).ok();
        let host = url.as_ref().and_then(|url| url.host_str());
        host.unwrap_or("The AI service").to_string()
    }

    /// Nothing that is shown or stored repeats the key.
    pub fn hide(&self, text: &str) -> String {
        match &self.key {
            Some(key) => crate::keys::hide(text, std::slice::from_ref(key)),
            None => text.to_string(),
        }
    }

    pub fn signed(&self, call: reqwest::RequestBuilder) -> Result<reqwest::RequestBuilder, String> {
        let hidden = |text: &str| {
            let mut value = reqwest::header::HeaderValue::from_str(text)
                .map_err(|_| "This key has characters that no key has. Save it again.")?;
            value.set_sensitive(true);
            Ok::<_, String>(value)
        };
        let messages = self.service.protocol == Protocol::Messages;
        let call = if messages {
            call.header("anthropic-version", MESSAGES_VERSION)
        } else {
            call
        };
        Ok(match &self.key {
            None => call,
            Some(key) if messages => call.header("x-api-key", hidden(key)?),
            Some(key) => call.header(
                reqwest::header::AUTHORIZATION,
                hidden(&format!("Bearer {key}"))?,
            ),
        })
    }

    /// What a service says about its error, for a comparison.
    fn lower(&self, text: &str) -> String {
        let said = said(text, &|text| self.hide(text)).to_lowercase();
        format!("{said}\n{}", codes(text))
    }

    /// Why a request did not work, from the status and the text of the answer.
    pub fn explain(&self, status: u16, text: &str, model: &str) -> String {
        let name = self.name();
        let said = said(text, &|text| self.hide(text));
        let lower = self.lower(text);
        let has = |words: &[&str]| words.iter().any(|word| lower.contains(word));
        let quote = |text: String| match said.is_empty() {
            true => text,
            false => format!("{text} It said: {said}"),
        };
        quote(match status {
            _ if has(DECLINED) => format!(
                "{name} declined this task because of its rules about content. Change what the step asks for, or choose another model."
            ),
            _ if status == 402 || has(NO_CREDIT) => {
                format!("There is no credit left with {name}. Add some on its website.")
            }
            401 => match self.key {
                Some(_) => format!("{name} did not accept the key. Check it in Settings under Keys."),
                None => format!("{name} needs a key. Choose one in Settings under AI agents."),
            },
            403 => format!("{name} does not let this key use '{model}'. Choose another model, or check what the key may do on its website."),
            404 => format!("{name} does not know the model '{model}', or this key may not use it. Choose another one."),
            _ if has(TOO_LONG) => FULL.into(),
            413 => FULL.into(),
            429 => format!("{name} is busy, or this key reached its limit for now. Try again later."),
            _ if has(&["support tool", "tool use", "tool calling", "tools is not supported", "function calling"]) => format!(
                "The model '{model}' cannot use tools. Choose another model, or let this agent use no files, web pages or apps."
            ),
            _ if has(&["reasoning_effort", "reasoning.effort", "output_config.effort", "does not support the effort"]) => {
                format!("The model '{model}' does not know this effort. Choose Default for it.")
            }
            500.. => format!("{name} has a problem of its own right now ({status}). Try again later."),
            _ => format!("{name} did not accept the request ({status})."),
        })
    }
}

impl Line {
    /// Whether another AI could answer after this error: nothing was done, and
    /// neither the task nor its words are the reason.
    fn no_answer(&self, status: u16, text: &str) -> Option<Why> {
        let said = self.lower(text);
        let has = |words: &[&str]| words.iter().any(|word| said.contains(word));
        match status {
            _ if has(DECLINED) || has(&["context_length"]) => None,
            _ if status == 402 || has(NO_CREDIT) => Some(Why::NoCredit),
            401 => Some(Why::NoKey),
            _ if has(NO_KEY) => Some(Why::NoKey),
            _ if has(TOO_LONG) => None,
            _ if has(NO_MODEL) => Some(Why::NoModel),
            _ if has(BUSY) => Some(Why::Busy),
            403 | 404 => Some(Why::NoModel),
            408 | 429 | 500.. => Some(Why::Busy),
            _ => None,
        }
    }

    /// The same question would get the same error, whatever its number says.
    fn is_final(&self, text: &str) -> bool {
        let said = self.lower(text);
        [DECLINED, NO_CREDIT, NO_KEY, TOO_LONG, NO_MODEL]
            .iter()
            .any(|words| words.iter().any(|word| said.contains(word)))
    }
}

/// The codes and the words of the services. What a service calls an error counts
/// before its number: one with a content filter answers 400, 403 or 422.
const DECLINED: &[&str] = &[
    "content_filter",
    "content filter",
    "content_policy",
    "responsibleaipolicyviolation",
    "moderation",
    "flagged",
];
const NO_CREDIT: &[&str] = &[
    "insufficient_quota",
    "insufficient_credits",
    "billing_error",
    "billing_hard_limit",
    "credit balance",
    "insufficient balance",
];
const NO_KEY: &[&str] = &[
    "authentication_error",
    "invalid_api_key",
    "api_key_invalid",
    "api key not valid",
    "api key expired",
    "invalid api key",
];
const NO_MODEL: &[&str] = &["model_not_found", "model_not_available"];
const BUSY: &[&str] = &[
    "rate_limit_exceeded",
    "rate_limit_error",
    "overloaded_error",
];
const TOO_LONG: &[&str] = &[
    "context_length",
    "context length",
    "context window",
    "too many tokens",
    "prompt is too long",
];

/// What a service calls its error, such as `insufficient_quota`.
fn codes(text: &str) -> String {
    let value: Value = serde_json::from_str(text).unwrap_or_default();
    // Google puts it into a list.
    let value = value.get(0).cloned().unwrap_or(value);
    let inside = [
        "/error/code",
        "/error/type",
        "/error/status",
        "/error/innererror/code",
        "/error/metadata/error_type",
        "/code",
        "/type",
        "/choices/0/error/code",
    ];
    let found = inside.iter().filter_map(|at| value.pointer(at)?.as_str());
    found.collect::<Vec<_>>().join("\n").to_lowercase()
}

pub const FULL: &str = "The task is longer than this model can read. Shorten what the step gets, or choose a model that reads more.";

/// The message inside the error of a service, or the start of the text.
/// `hide` takes the key out before anything is cut: a part of it would stay.
pub fn said(text: &str, hide: &dyn Fn(&str) -> String) -> String {
    let value: Value = serde_json::from_str(text).unwrap_or_default();
    // Google puts it into a list.
    let value = value.get(0).cloned().unwrap_or(value);
    let found = [
        "/error/metadata/raw",
        "/error/message",
        "/error",
        "/message",
        "/detail",
    ]
    .iter()
    .find_map(|at| value.pointer(at)?.as_str())
    .map(str::to_string)
    .unwrap_or_else(|| crate::services::plain(text));
    crate::services::shorten(hide(&found).trim(), 300)
}

/// One conversation with a model.
pub struct Talk {
    pub model: String,
    pub effort: Option<String>,
    pub system: String,
    pub tools: Vec<Tool>,
    /// Let the service search the web by itself, where it can.
    pub web: bool,
    pub service: &'static Service,
    /// The messages, in the form of the service. Only ever added to: what a
    /// model thought belongs to exactly what was said before.
    history: Vec<Value>,
    /// The longest answer to ask for.
    most: Option<u64>,
    /// The service does not hand out what a model thought.
    plain: bool,
    container: Option<Value>,
    /// Answers that ended in the middle. The service counts them all the same.
    broken: Vec<Turn>,
}

impl Talk {
    pub fn new(service: &'static Service, model: &str, system: String, prompt: &str) -> Self {
        let first = json!({"role": "user", "content": prompt});
        let history = match service.protocol {
            Protocol::Chat => vec![json!({"role": "system", "content": system}), first],
            _ => vec![first],
        };
        Self {
            model: model.to_string(),
            effort: None,
            system,
            tools: Vec::new(),
            web: false,
            service,
            history,
            most: match service.protocol {
                Protocol::Messages => Some(64_000),
                _ => service.max_tokens,
            },
            plain: false,
            container: None,
            broken: Vec::new(),
        }
    }

    fn body(&self) -> Value {
        match self.service.protocol {
            Protocol::Messages => self.messages_body(),
            Protocol::Responses => self.responses_body(),
            Protocol::Chat => self.chat_body(),
        }
    }

    fn messages_body(&self) -> Value {
        let mut tools: Vec<Value> = self
            .tools
            .iter()
            .map(|tool| {
                json!({
                    "name": tool.name, "description": tool.about,
                    "input_schema": tool.schema, "eager_input_streaming": true
                })
            })
            .collect();
        if self.web {
            // Models before 4.6 know only the first form of the search.
            let old = self.model.contains("-4-5");
            let kind = if old {
                "web_search_20250305"
            } else {
                "web_search_20260318"
            };
            tools.push(json!({"type": kind, "name": "web_search", "max_uses": 20}));
        }
        let mut body = json!({
            "model": self.model, "max_tokens": self.most, "stream": true,
            "system": self.system, "messages": self.history,
            "cache_control": {"type": "ephemeral"}
        });
        if !tools.is_empty() {
            body["tools"] = tools.into();
        }
        if let Some(effort) = &self.effort {
            body["output_config"] = json!({ "effort": effort });
        }
        if self.falls_back() {
            body["fallbacks"] = "default".into();
        }
        if let Some(container) = &self.container {
            body["container"] = container.clone();
        }
        body
    }

    /// Another model of the service answers when this one may not.
    fn falls_back(&self) -> bool {
        const MODELS: [&str; 7] = [
            "claude-fable-5-1",
            "claude-fable-5-2",
            "claude-opus-5",
            "claude-opus-5-5",
            "claude-opus-5-6",
            "claude-sonnet-5-5",
            "claude-sonnet-5-6",
        ];
        self.service.protocol == Protocol::Messages && MODELS.contains(&self.model.as_str())
    }

    fn responses_body(&self) -> Value {
        let mut tools: Vec<Value> = self
            .tools
            .iter()
            .map(|tool| {
                json!({
                    "type": "function", "name": tool.name, "description": tool.about,
                    "parameters": tool.schema, "strict": false
                })
            })
            .collect();
        if self.web {
            tools.push(json!({"type": "web_search"}));
        }
        let mut body = json!({
            "model": self.model, "instructions": self.system, "input": self.history,
            "stream": true, "store": false
        });
        if !tools.is_empty() {
            body["tools"] = tools.into();
        }
        if !self.plain {
            body["include"] = json!(["reasoning.encrypted_content"]);
        }
        if let Some(effort) = &self.effort {
            body["reasoning"] = json!({ "effort": effort });
        }
        body
    }

    fn chat_body(&self) -> Value {
        let mut body = json!({
            "model": self.model, "messages": self.history, "stream": true
        });
        if !self.plain {
            body["stream_options"] = json!({"include_usage": true});
        }
        if !self.tools.is_empty() {
            let tools = self.tools.iter().map(|tool| {
                json!({"type": "function", "function": {
                    "name": tool.name, "description": tool.about, "parameters": tool.schema
                }})
            });
            body["tools"] = tools.collect::<Vec<_>>().into();
        }
        if let Some(effort) = &self.effort {
            body["reasoning_effort"] = effort.as_str().into();
        }
        if let Some(most) = self.most {
            body["max_tokens"] = most.into();
        }
        body
    }

    /// Whether the same question can be asked in a way that this service takes.
    fn adapt(&mut self, refused: &str) -> bool {
        let lower = refused.to_lowercase();
        if let Some(limit) = longest_answer(&lower) {
            if self.most.is_some_and(|most| most > limit) {
                self.most = Some(limit);
                return true;
            }
        }
        let word = match self.service.protocol {
            Protocol::Messages => return false,
            Protocol::Responses => "encrypted",
            Protocol::Chat => "stream_options",
        };
        if self.plain || !lower.contains(word) {
            return false;
        }
        self.plain = true;
        // Without its content, a thought is only a number the service forgot.
        self.history.retain(|item| item["type"] != "reasoning");
        true
    }

    /// Ask, and read the answer into the conversation. `alive` is called for
    /// everything that arrives.
    pub async fn ask(&mut self, line: &Line, alive: &(dyn Fn() + Sync)) -> Result<Turn, Problem> {
        let mut tries = 1;
        loop {
            let problem = match self.once(line, alive).await {
                Ok(turn) => return Ok(turn),
                Err(problem) => problem,
            };
            if problem
                .refused
                .as_deref()
                .is_some_and(|text| self.adapt(text))
            {
                continue;
            }
            if !problem.again || tries >= TRIES {
                return Err(problem);
            }
            let wait = problem
                .pause
                .unwrap_or(Duration::from_secs(1 << tries))
                .min(Duration::from_secs(60));
            tries += 1;
            alive();
            tokio::time::sleep(wait).await;
            alive();
        }
    }

    async fn once(&mut self, line: &Line, alive: &(dyn Fn() + Sync)) -> Result<Turn, Problem> {
        let path = match self.service.protocol {
            Protocol::Messages => "messages",
            Protocol::Responses => "responses",
            Protocol::Chat => "chat/completions",
        };
        let body = serde_json::to_vec(&self.body())
            .map_err(|_| Problem::new("The request could not be prepared."))?;
        let mut call = line
            .signed(line.client.post(format!("{}/{path}", line.address)))
            .map_err(Problem::new)?
            .header(reqwest::header::CONTENT_TYPE, "application/json")
            .body(body);
        if self.falls_back() {
            call = call.header("anthropic-beta", FALLBACKS);
        }
        // A program that is not running here does not start by itself.
        let away = |error: reqwest::Error| Problem {
            again: !(line.service.local && error.is_connect()),
            why: Some(Why::Unreachable),
            ..Problem::new(unreachable(line))
        };
        let mut response = call.send().await.map_err(away)?;
        alive();
        let status = response.status().as_u16();
        if !response.status().is_success() {
            let header = response.headers().get(reqwest::header::RETRY_AFTER);
            let pause = header
                .and_then(|text| text.to_str().ok()?.trim().parse().ok())
                .map(Duration::from_secs);
            let mut bytes = Vec::new();
            while let Ok(Some(chunk)) = response.chunk().await {
                bytes.extend_from_slice(&chunk);
                if bytes.len() > 100_000 {
                    break;
                }
            }
            let text = String::from_utf8_lossy(&bytes).into_owned();
            let why = line.no_answer(status, &text);
            let passes = matches!(status, 408 | 409 | 429 | 500 | 502..=504 | 529)
                || (status < 500 && why == Some(Why::Busy));
            return Err(Problem {
                // An empty account is also a 429 for some, and stays one.
                again: passes && !line.is_final(&text),
                pause,
                why,
                message: line.explain(status, &text, &self.model),
                refused: (status == 400 || status == 422).then_some(text),
            });
        }
        let mut reader = Reader::new(self.service.protocol);
        match self.read(line, alive, &mut response, &mut reader).await {
            Ok(()) => Ok(self.keep(reader)),
            Err(problem) => {
                self.broken.extend(reader.so_far());
                Err(problem)
            }
        }
    }

    /// The answers that ended in the middle since the last look.
    pub fn take_broken(&mut self) -> Vec<Turn> {
        std::mem::take(&mut self.broken)
    }

    async fn read(
        &self,
        line: &Line,
        alive: &(dyn Fn() + Sync),
        response: &mut reqwest::Response,
        reader: &mut Reader,
    ) -> Result<(), Problem> {
        let name = line.name();
        let broke = |_| Problem {
            why: Some(Why::Unreachable),
            ..Problem::passing(format!("The connection to {name} broke off."))
        };
        let mut lines = Lines::default();
        let mut size = 0;
        let mut deadline = None;
        let mut done = false;
        while !done {
            // The last numbers can come after the answer, but some services
            // keep the line open for ever.
            let next = match deadline {
                None => response.chunk().await,
                Some(at) => match tokio::time::timeout_at(at, response.chunk()).await {
                    Ok(next) => next,
                    Err(_) => break,
                },
            };
            let chunk = match next {
                Ok(Some(chunk)) => chunk,
                Ok(None) => break,
                Err(_) if reader.ended => break,
                Err(error) => return Err(broke(error)),
            };
            alive();
            size += chunk.len();
            if size > MAX_ANSWER {
                return Err(Problem::new(format!("The answer of {name} is too long.")));
            }
            for piece in lines.read(&chunk) {
                match piece {
                    Piece::Event(event) => reader
                        .event(&event)
                        .map_err(|problem| self.said_so(line, problem))?,
                    Piece::End => done = true,
                    // Without this part the rest means something else.
                    Piece::Damaged => {
                        return Err(Problem::passing(format!(
                            "A part of the answer of {name} cannot be read."
                        )))
                    }
                }
            }
            if reader.ended {
                done |= self.service.protocol != Protocol::Chat;
                deadline = deadline.or(Some(tokio::time::Instant::now() + LAST_NUMBERS));
            }
        }
        if let Some(Piece::Event(event)) = lines.rest().filter(|_| !done) {
            reader
                .event(&event)
                .map_err(|problem| self.said_so(line, problem))?;
        }
        if !reader.ended {
            return Err(Problem {
                why: Some(Why::Unreachable),
                ..Problem::passing(format!("{name} stopped in the middle of its answer."))
            });
        }
        Ok(())
    }

    /// An error that arrives in the middle of an answer.
    fn said_so(&self, line: &Line, event: Value) -> Problem {
        let text = event.to_string();
        let error = event.get("error").unwrap_or(&event);
        let kind = [&error["type"], &error["code"]].map(|kind| match kind {
            Value::String(text) => text.to_lowercase(),
            other => other.to_string(),
        });
        let is = |words: &[&str]| {
            kind.iter()
                .any(|kind| words.iter().any(|w| kind.contains(w)))
        };
        let status = if is(&["overloaded", "rate_limit", "429"]) {
            429
        } else if is(&["api_error", "server_error", "500", "502", "503", "timeout"]) {
            500
        } else {
            400
        };
        Problem {
            again: status != 400 && !line.is_final(&text),
            why: line.no_answer(status, &text),
            ..Problem::new(line.explain(status, &text, &self.model))
        }
    }

    /// Put an answer into the conversation and say what it holds.
    fn keep(&mut self, reader: Reader) -> Turn {
        match self.service.protocol {
            Protocol::Messages => self.keep_messages(reader),
            Protocol::Responses => self.keep_responses(reader),
            Protocol::Chat => self.keep_chat(reader),
        }
    }

    fn keep_messages(&mut self, reader: Reader) -> Turn {
        let mut turn = reader.turn();
        let mut blocks: Vec<Value> = Vec::new();
        for (mut block, written) in reader.blocks {
            match block["type"].as_str().unwrap_or_default() {
                "tool_use" => {
                    let input = object(&written, &block["input"]);
                    block["input"] = match &input {
                        Ok(input) => input.clone(),
                        Err(text) => json!({ "INVALID_JSON": text }),
                    };
                    turn.calls.push(Call {
                        id: block["id"].as_str().unwrap_or_default().into(),
                        name: block["name"].as_str().unwrap_or_default().into(),
                        input,
                    });
                }
                "server_tool_use" => {
                    if let Ok(input) = object(&written, &block["input"]) {
                        block["input"] = input;
                    }
                    if let Some(query) = block["input"]["query"].as_str() {
                        turn.searches.push(query.into());
                    }
                }
                // What came before was the work of the model that stopped.
                "fallback" => {
                    turn.calls.clear();
                    blocks.retain(|block: &Value| {
                        !matches!(
                            block["type"].as_str(),
                            Some("thinking" | "redacted_thinking" | "tool_use")
                        )
                    });
                    if let Some(model) = block.pointer("/to/model").and_then(Value::as_str) {
                        turn.model = model.into();
                    }
                }
                "text" => {
                    let text = block["text"].as_str().unwrap_or_default();
                    if text.is_empty() {
                        continue;
                    }
                    turn.text.push_str(text);
                }
                _ => {}
            }
            blocks.push(block);
        }
        if !blocks.is_empty() {
            self.history
                .push(json!({"role": "assistant", "content": blocks}));
        }
        if !reader.container.is_null() {
            self.container = Some(reader.container);
        }
        turn.stop = match reader.stop.as_str() {
            "tool_use" => Stop::Tools,
            "pause_turn" => Stop::Again,
            "max_tokens" => Stop::Cut,
            "model_context_window_exceeded" => Stop::Full,
            "refusal" => Stop::Refused(reader.why),
            "end_turn" | "stop_sequence" => Stop::Done,
            other => Stop::Odd(other.into()),
        };
        turn
    }

    fn keep_responses(&mut self, reader: Reader) -> Turn {
        let mut turn = reader.turn();
        let mut refused = None;
        for item in &reader.items {
            match item["type"].as_str().unwrap_or_default() {
                "message" => {
                    for part in item["content"].as_array().into_iter().flatten() {
                        if let Some(text) = part["text"].as_str() {
                            turn.text.push_str(text);
                        }
                        if let Some(text) = part["refusal"].as_str() {
                            refused = Some(text.to_string());
                        }
                    }
                }
                "function_call" => turn.calls.push(Call {
                    id: item["call_id"].as_str().unwrap_or_default().into(),
                    name: item["name"].as_str().unwrap_or_default().into(),
                    input: object(item["arguments"].as_str().unwrap_or_default(), &Value::Null),
                }),
                "web_search_call" => turn.searches.push(looked_up(item)),
                _ => {}
            }
        }
        turn.stop = match (reader.stop.as_str(), refused) {
            ("max_output_tokens", _) => Stop::Cut,
            ("content_filter", _) => Stop::Refused(reader.why),
            (_, Some(why)) => Stop::Refused(why),
            _ if !reader.whole => Stop::Odd(reader.stop),
            _ if !turn.calls.is_empty() => Stop::Tools,
            _ => Stop::Done,
        };
        // A thought alone cannot be sent again.
        if turn.text.is_empty() && turn.calls.is_empty() {
            return turn;
        }
        let plain = self.plain;
        self.history.extend(
            reader
                .items
                .into_iter()
                .filter(|item| !plain || item["type"] != "reasoning"),
        );
        turn
    }

    fn keep_chat(&mut self, reader: Reader) -> Turn {
        let mut turn = reader.turn();
        let mut message = json!({"role": "assistant", "content": reader.text});
        for name in &self.service.echo {
            if let Some(value) = reader.extra.get(name.as_str()) {
                message[name] = value.clone();
            }
        }
        let mut calls = Vec::new();
        for (at, (call, written)) in reader.blocks.iter().enumerate() {
            let id = match call["id"].as_str() {
                Some(id) if !id.is_empty() => id.to_string(),
                _ => format!("call_{}_{at}", self.history.len()),
            };
            let name = call["name"].as_str().unwrap_or_default().to_string();
            let input = object(written, &Value::Null);
            // A service reads the arguments again, so they have to be JSON.
            let arguments = input.clone().unwrap_or_else(|_| json!({})).to_string();
            let mut kept = json!({
                "id": id, "type": "function",
                "function": {"name": name, "arguments": arguments}
            });
            if !call["extra_content"].is_null() {
                kept["extra_content"] = call["extra_content"].clone();
            }
            calls.push(kept);
            turn.calls.push(Call { id, name, input });
        }
        let cut = matches!(
            reader.stop.as_str(),
            "length" | "model_length" | "max_tokens"
        );
        turn.stop = match reader.stop.to_lowercase().as_str() {
            _ if cut => Stop::Cut,
            "content_filter" => Stop::Refused(String::new()),
            "stop" | "eos" | "eos_token" | "end_turn" | "stop_sequence" | "complete"
            | "tool_calls" | "function_call" | "tool_use" => match turn.calls.is_empty() {
                true => Stop::Done,
                false => Stop::Tools,
            },
            other => Stop::Odd(other.into()),
        };
        if !calls.is_empty() && !cut {
            message["tool_calls"] = calls.into();
        }
        turn.text = without_thoughts(&reader.text).to_string();
        if !reader.text.is_empty() || message.get("tool_calls").is_some() {
            self.history.push(message);
        }
        turn
    }

    /// Something that Orchevia asks in between.
    pub fn say(&mut self, text: &str) {
        self.history.push(json!({"role": "user", "content": text}));
    }

    /// Put what the tools answered into the conversation.
    pub fn answer(&mut self, outputs: Vec<Output>) {
        match self.service.protocol {
            Protocol::Messages => {
                let results = outputs.into_iter().map(|output| {
                    let mut content = Vec::new();
                    if !output.text.is_empty() {
                        content.push(json!({"type": "text", "text": output.text}));
                    }
                    if let Some(media) = output.media {
                        let kind = if media.kind == "application/pdf" {
                            "document"
                        } else {
                            "image"
                        };
                        content.push(json!({"type": kind, "source": {
                            "type": "base64", "media_type": media.kind, "data": media.data
                        }}));
                    }
                    json!({
                        "type": "tool_result", "tool_use_id": output.id,
                        "is_error": output.failed, "content": content
                    })
                });
                let content: Vec<_> = results.collect();
                self.history
                    .push(json!({"role": "user", "content": content}));
            }
            Protocol::Responses => self.history.extend(outputs.into_iter().map(|output| {
                let content = match output.media {
                    None => output.text.into(),
                    Some(media) => {
                        let data = format!("data:{};base64,{}", media.kind, media.data);
                        json!([if media.kind == "application/pdf" {
                            json!({"type": "input_file", "filename": "file.pdf", "file_data": data})
                        } else {
                            json!({"type": "input_image", "image_url": data})
                        }])
                    }
                };
                json!({"type": "function_call_output", "call_id": output.id, "output": content})
            })),
            Protocol::Chat => self.history.extend(outputs.into_iter().map(
                |output| json!({"role": "tool", "tool_call_id": output.id, "content": output.text}),
            )),
        }
    }
}

pub fn unreachable(line: &Line) -> String {
    let name = line.name();
    match line.service.local {
        true => format!("{name} does not answer. Start it on this computer, then try again."),
        false => format!("{name} cannot be reached. Check the internet connection."),
    }
}

/// What OpenAI looked up on the web: words, or a page that it opened.
fn looked_up(item: &Value) -> String {
    let action = &item["action"];
    let what = action["query"].as_str().or_else(|| action["url"].as_str());
    what.unwrap_or_default().into()
}

/// `max_tokens: 64000 > 8192, which is the maximum…`
fn longest_answer(text: &str) -> Option<u64> {
    let (_, rest) = text.split_once("max_tokens")?;
    let (_, rest) = rest.split_once('>')?;
    let digits: String = rest
        .trim()
        .chars()
        .take_while(char::is_ascii_digit)
        .collect();
    digits.parse().ok().filter(|limit| *limit > 0)
}

/// The input of a tool as an object, or the text that is not one.
fn object(written: &str, given: &Value) -> Result<Value, String> {
    if written.trim().is_empty() {
        return Ok(if given.is_object() {
            given.clone()
        } else {
            json!({})
        });
    }
    serde_json::from_str(written)
        .ok()
        .filter(Value::is_object)
        .ok_or_else(|| written.to_string())
}

/// Some models on this computer write what they think before the answer.
fn without_thoughts(text: &str) -> &str {
    let start = text.trim_start();
    let end = "</think>";
    match start
        .strip_prefix("<think>")
        .and_then(|rest| rest.find(end).map(|at| (rest, at)))
    {
        Some((rest, at)) => rest.get(at + end.len()..).unwrap_or_default().trim_start(),
        None => text,
    }
}

#[derive(Debug, Clone, PartialEq)]
pub enum Piece {
    Event(Value),
    /// `[DONE]`: nothing follows.
    End,
    Damaged,
}

/// Splits what arrives into the events of a stream.
#[derive(Default)]
pub struct Lines {
    rest: Vec<u8>,
    data: String,
}

impl Lines {
    pub fn read(&mut self, chunk: &[u8]) -> Vec<Piece> {
        let mut events = Vec::new();
        for byte in chunk {
            if *byte != b'\n' {
                self.rest.push(*byte);
                continue;
            }
            let line = String::from_utf8_lossy(&std::mem::take(&mut self.rest)).into_owned();
            events.extend(self.line(line.trim_end_matches('\r')));
        }
        events
    }

    fn line(&mut self, line: &str) -> Option<Piece> {
        if let Some(data) = line.strip_prefix("data:") {
            if !self.data.is_empty() {
                self.data.push('\n');
            }
            self.data.push_str(data.strip_prefix(' ').unwrap_or(data));
            return None;
        }
        if !line.is_empty() {
            // A service without a stream sends one plain JSON answer.
            if !is_field(line) {
                self.data.push_str(line);
            }
            return None;
        }
        self.take()
    }

    fn take(&mut self) -> Option<Piece> {
        let data = std::mem::take(&mut self.data);
        Some(match data.trim() {
            "" => return None,
            "[DONE]" => Piece::End,
            text => serde_json::from_str(text).map_or(Piece::Damaged, Piece::Event),
        })
    }

    pub fn rest(mut self) -> Option<Piece> {
        let line = String::from_utf8_lossy(&std::mem::take(&mut self.rest)).into_owned();
        let first = self.line(line.trim_end_matches('\r'));
        first.or_else(|| self.take())
    }
}

/// The other lines of a stream: `event: …`, `id: …`, `retry: …`, `: comment`.
fn is_field(line: &str) -> bool {
    ["event:", "id:", "retry:", ":"]
        .iter()
        .any(|field| line.starts_with(field))
}

/// Puts the pieces of one answer together.
struct Reader {
    protocol: Protocol,
    /// Blocks of `messages` and calls of `chat`, each with the input as it is
    /// written so far.
    blocks: Vec<(Value, String)>,
    /// Where each call of `chat` said that it is.
    places: Vec<Option<u64>>,
    items: Vec<Value>,
    text: String,
    extra: serde_json::Map<String, Value>,
    stop: String,
    why: String,
    used: Used,
    /// Whether the counts of what went in and what came out were there.
    told: [bool; 2],
    model: String,
    container: Value,
    ended: bool,
    /// The service says that nothing is missing.
    whole: bool,
    /// OpenAI is looking something up at this moment.
    looking: bool,
}

impl Reader {
    fn new(protocol: Protocol) -> Self {
        Self {
            protocol,
            blocks: Vec::new(),
            places: Vec::new(),
            items: Vec::new(),
            text: String::new(),
            extra: serde_json::Map::new(),
            stop: String::new(),
            why: String::new(),
            used: Used::default(),
            told: [false; 2],
            model: String::new(),
            container: Value::Null,
            ended: false,
            whole: false,
            looking: false,
        }
    }

    fn turn(&self) -> Turn {
        Turn {
            text: String::new(),
            calls: Vec::new(),
            searches: Vec::new(),
            stop: Stop::Done,
            used: self.used,
            model: self.model.clone(),
        }
    }

    /// What an answer that ended in the middle did until then: what it looked up
    /// on the web and what it used. `None` when it did not begin.
    fn so_far(&self) -> Option<Turn> {
        let mut turn = self.turn();
        for (block, written) in &self.blocks {
            if block["type"] == "server_tool_use" {
                let input = object(written, &block["input"]).unwrap_or_default();
                let query = input["query"].as_str().unwrap_or_default();
                turn.searches.push(query.into());
            }
        }
        let items = self.items.iter();
        turn.searches.extend(
            items
                .filter(|item| item["type"] == "web_search_call")
                .map(looked_up),
        );
        turn.searches.extend(self.looking.then(String::new));
        let began = self.looking
            || !(self.blocks.is_empty() && self.items.is_empty() && self.text.is_empty())
            || !self.extra.is_empty()
            || self.told.contains(&true);
        began.then_some(turn)
    }

    /// `Err` holds an event that is an error.
    fn event(&mut self, event: &Value) -> Result<(), Value> {
        let failed = event["type"] == "error"
            || event["type"] == "response.failed"
            || event.get("error").is_some_and(|error| !error.is_null());
        if failed {
            // It still says what it did and used until then.
            if event["type"] == "response.failed" {
                self.closing(&event["response"], true);
            }
            if self.protocol == Protocol::Chat {
                self.count_chat(&event["usage"]);
            }
            let inside = event
                .get("response")
                .filter(|inside| !inside["error"].is_null());
            return Err(inside.unwrap_or(event).clone());
        }
        match self.protocol {
            Protocol::Messages => self.messages(event),
            Protocol::Responses => self.responses(event),
            Protocol::Chat => return self.chat(event),
        }
        Ok(())
    }

    fn messages(&mut self, event: &Value) {
        match event["type"].as_str().unwrap_or_default() {
            "message_start" => {
                let message = &event["message"];
                self.model = message["model"].as_str().unwrap_or_default().into();
                self.count(&message["usage"]);
                self.container = message["container"]["id"].clone();
            }
            "content_block_start" => self
                .blocks
                .push((event["content_block"].clone(), String::new())),
            "content_block_delta" => {
                let at = event["index"]
                    .as_u64()
                    .and_then(|at| usize::try_from(at).ok());
                let Some((block, written)) = at.and_then(|at| self.blocks.get_mut(at)) else {
                    return;
                };
                let delta = &event["delta"];
                let mut add = |name: &str| {
                    let more = delta[name].as_str().unwrap_or_default();
                    match block.get_mut(name) {
                        Some(Value::String(text)) => text.push_str(more),
                        _ => block[name] = more.into(),
                    }
                };
                match delta["type"].as_str().unwrap_or_default() {
                    "text_delta" => add("text"),
                    "thinking_delta" => add("thinking"),
                    "signature_delta" => add("signature"),
                    "input_json_delta" => {
                        written.push_str(delta["partial_json"].as_str().unwrap_or_default());
                    }
                    "citations_delta" => match block.get_mut("citations") {
                        Some(Value::Array(all)) => all.push(delta["citation"].clone()),
                        _ => block["citations"] = json!([delta["citation"]]),
                    },
                    _ => {}
                }
            }
            "message_delta" => {
                let delta = &event["delta"];
                if let Some(stop) = delta["stop_reason"].as_str() {
                    self.stop = stop.into();
                }
                let why = [
                    delta.pointer("/stop_details/explanation"),
                    delta.pointer("/stop_details/category"),
                ];
                if let Some(why) = why.into_iter().flatten().find_map(Value::as_str) {
                    self.why = why.into();
                }
                if delta["container"]["id"].is_string() {
                    self.container = delta["container"]["id"].clone();
                }
                self.count(&event["usage"]);
            }
            "message_stop" => self.ended = true,
            _ => {}
        }
    }

    /// The counts of `messages`: each one replaces the one before it.
    fn count(&mut self, usage: &Value) {
        for (name, to) in [
            ("input_tokens", &mut self.used.input),
            ("output_tokens", &mut self.used.output),
            ("cache_read_input_tokens", &mut self.used.read),
            ("cache_creation_input_tokens", &mut self.used.created),
        ] {
            if let Some(count) = usage[name].as_u64() {
                *to = count;
                self.told[0] |= name == "input_tokens";
                self.told[1] |= name == "output_tokens";
            }
        }
        self.used.known = self.told == [true; 2];
        if let Some(count) = usage["server_tool_use"]["web_search_requests"].as_u64() {
            self.used.searches = count;
        }
    }

    /// The counts of the others: what came from the cache is part of the input.
    fn count_all(&mut self, input: &Value, cached: &Value, output: &Value, cost: &Value) {
        let told = [input.is_u64(), output.is_u64()];
        // A part of the numbers never replaces the whole.
        if self.told == [true; 2] && told != self.told {
            return;
        }
        let read = cached.as_u64().unwrap_or(0);
        self.told = told;
        self.used = Used {
            known: input.is_u64() && output.is_u64(),
            input: input.as_u64().unwrap_or(0).saturating_sub(read),
            output: output.as_u64().unwrap_or(0),
            read,
            created: 0,
            searches: 0,
            cost: cost
                .as_f64()
                .filter(|cost| cost.is_finite() && *cost >= 0.0)
                .or(self.used.cost),
        };
    }

    fn count_chat(&mut self, usage: &Value) {
        if !usage.is_object() {
            return;
        }
        let cached = &usage["prompt_tokens_details"]["cached_tokens"];
        let cached = match cached.is_u64() {
            true => cached,
            false => &usage["prompt_cache_hit_tokens"],
        };
        let (input, output) = (&usage["prompt_tokens"], &usage["completion_tokens"]);
        // Some providers give an itemized total or a separate estimate.
        let cost = [
            &usage["cost"],
            &usage["cost"]["total_cost"],
            &usage["estimated_cost"],
        ]
        .into_iter()
        .find(|price| price.is_number())
        .unwrap_or(&Value::Null);
        self.count_all(input, cached, output, cost);
    }

    fn responses(&mut self, event: &Value) {
        match event["type"].as_str().unwrap_or_default() {
            "response.output_item.done" => {
                self.looking = false;
                self.items.push(event["item"].clone());
            }
            "response.output_item.added" => {
                self.looking = event["item"]["type"] == "web_search_call";
            }
            kind @ ("response.completed" | "response.incomplete") => {
                self.whole = kind == "response.completed";
                let response = &event["response"];
                self.closing(response, false);
                let why = response.pointer("/incomplete_details/reason");
                self.stop = why.and_then(Value::as_str).unwrap_or_default().into();
                self.ended = true;
            }
            _ => {}
        }
    }

    /// What `responses` says at the end about the whole answer.
    fn closing(&mut self, response: &Value, failed: bool) {
        let items = response["output"].as_array().filter(|all| !all.is_empty());
        match items {
            // It can say less here than it did before.
            Some(items) if failed => {
                self.looking &= !items.iter().any(|item| item["type"] == "web_search_call");
                for item in items {
                    let same = |one: &Value| {
                        one == item || (item["id"].is_string() && one["id"] == item["id"])
                    };
                    if !self.items.iter().any(same) {
                        self.items.push(item.clone());
                    }
                }
            }
            Some(items) => {
                self.looking = false;
                self.items.clone_from(items);
            }
            None => {}
        }
        if let Some(model) = response["model"].as_str() {
            self.model = model.into();
        }
        let usage = &response["usage"];
        if usage.is_object() {
            let cached = &usage["input_tokens_details"]["cached_tokens"];
            let (input, output) = (&usage["input_tokens"], &usage["output_tokens"]);
            self.count_all(input, cached, output, &Value::Null);
        }
    }

    fn chat(&mut self, event: &Value) -> Result<(), Value> {
        if let Some(model) = event["model"].as_str() {
            self.model = model.into();
        }
        self.count_chat(&event["usage"]);
        let choice = &event["choices"][0];
        if !choice["error"].is_null() {
            return Err(choice.clone());
        }
        let piece = match choice["delta"].is_object() {
            true => &choice["delta"],
            false => &choice["message"],
        };
        match &piece["content"] {
            Value::String(text) => self.text.push_str(text),
            Value::Array(parts) => {
                let texts = parts.iter().filter_map(|part| part["text"].as_str());
                self.text.extend(texts);
            }
            _ => {}
        }
        for name in ["reasoning_content", "reasoning_details"] {
            match (&piece[name], self.extra.get_mut(name)) {
                (Value::String(more), Some(Value::String(text))) => text.push_str(more),
                (Value::Array(more), Some(Value::Array(all))) => all.extend(more.iter().cloned()),
                (more @ (Value::String(_) | Value::Array(_)), None) => {
                    self.extra.insert(name.into(), more.clone());
                }
                _ => {}
            }
        }
        for call in piece["tool_calls"].as_array().into_iter().flatten() {
            self.chat_call(call);
        }
        let stop = choice["finish_reason"].as_str();
        if let Some(stop) = stop.filter(|stop| !stop.is_empty()) {
            self.stop = stop.into();
            self.ended = true;
        }
        Ok(())
    }

    fn chat_call(&mut self, call: &Value) {
        let place = call["index"].as_u64();
        let id = call["id"].as_str().unwrap_or_default();
        let last = match place {
            Some(_) => self.places.iter().rposition(|at| *at == place),
            None => self.blocks.len().checked_sub(1),
        };
        // Some services give every call the same place, each with its own id.
        let same = last.filter(|at| {
            let known = self
                .blocks
                .get(*at)
                .and_then(|(call, _)| call["id"].as_str());
            id.is_empty() || known == Some(id)
        });
        let at = same.unwrap_or_else(|| {
            self.places.push(place);
            self.blocks
                .push((json!({"id": id, "name": ""}), String::new()));
            self.blocks.len() - 1
        });
        let Some((block, written)) = self.blocks.get_mut(at) else {
            return;
        };
        let function = &call["function"];
        if let Some(name) = function["name"].as_str().filter(|name| !name.is_empty()) {
            block["name"] = name.into();
        }
        if !call["extra_content"].is_null() {
            block["extra_content"] = call["extra_content"].clone();
        }
        match &function["arguments"] {
            Value::String(more) => written.push_str(more),
            arguments @ Value::Object(_) => *written = arguments.to_string(),
            _ => {}
        }
    }
}

#[cfg(test)]
#[path = "wire_tests.rs"]
mod tests;
