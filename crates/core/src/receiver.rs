//! The receiver (v1.5.0): a small Cloudflare Worker in the person's own free
//! account. WhatsApp and Microsoft Teams bring messages only to a public
//! address, and this computer has none. The receiver keeps them until this
//! computer takes them (`receiver/receiver.js`).
//!
//! [`set_up`] needs a Cloudflare token once and keeps it nowhere. After that
//! one key opens the receiver. The address for Meta or Microsoft and the word
//! that Meta asks for follow from the key, as in the script.
//!
//! Rules of Cloudflare that this follows, from developers.cloudflare.com
//! (December 2026): a multipart upload to `/workers/scripts/{name}`, the
//! declarative `exports` for a Durable Object, which an update may repeat, and
//! `{"success": false, "errors": [{"code", "message"}]}` when something fails.

use crate::web_request::{percent, send_prepared, Fetched, Method, Prepared};
use reqwest::header::{HeaderMap, HeaderValue, AUTHORIZATION, CONTENT_TYPE};
use serde::Deserialize;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::collections::BTreeMap;
use std::sync::{Mutex, PoisonError};
use std::time::{Duration, Instant};

#[cfg(test)]
mod tests;

/// Cloudflare's page for a new token, with the name and the two permissions
/// already filled in: Workers Scripts to edit, and Account Settings to read.
pub const TOKEN_LINK: &str = "https://dash.cloudflare.com/profile/api-tokens?permissionGroupKeys=%5B%7B%22key%22%3A%22workers_scripts%22%2C%22type%22%3A%22edit%22%7D%2C%7B%22key%22%3A%22account_settings%22%2C%22type%22%3A%22read%22%7D%5D&accountId=%2A&zoneId=all&name=Orchevia%20receiver";

const SCRIPT: &str = include_str!("../../../receiver/receiver.js");
/// How the script begins. Nothing without it is ever replaced.
const MARK: &str = "// orchevia-receiver:";
const MODULE: &str = "receiver.js";
const NAME: &str = "orchevia-receiver";
/// `orchevia-receiver-2` and so on, when a name is taken.
const MOST_NAMES: usize = 9;
const COMPATIBLE_WITH: &str = "2026-12-01";

const ONE_REQUEST: Duration = Duration::from_secs(30);
const ONE_LOOK: Duration = Duration::from_secs(10);
/// How long a new receiver may take until it answers.
const PATIENCE: Duration = Duration::from_millis(if cfg!(test) { 400 } else { 120_000 });
const BREATH: Duration = Duration::from_millis(if cfg!(test) { 10 } else { 2_000 });
/// The first address of an account is not known everywhere at once. Whoever asks
/// too early is told for half an hour that it does not exist.
const NEW_ADDRESS: Duration = Duration::from_millis(if cfg!(test) { 20 } else { 20_000 });
/// A script of somebody else can be large. The start of it is enough.
const MAX_ANSWER: usize = 4 * 1024 * 1024;
const MAX_LETTERS: usize = 32 * 1024 * 1024;
/// How many messages come at once.
const AT_ONCE: usize = 100;

const NOT_VALID: &str =
    "The address or the key of the receiver is not valid. Set it up again in Settings under Apps.";
const NOT_READ: &str = "The answer of Cloudflare cannot be read. Try again later.";
const NOT_A_RECEIVER: &str = "Something else answered at the address of the receiver. Check the internet connection. If it works, set the receiver up again in Settings under Apps.";

/// A receiver that works.
#[derive(Clone, PartialEq, Eq)]
pub struct Made {
    /// Such as `https://orchevia-receiver.example.workers.dev`.
    pub address: String,
    /// Opens it. It belongs into the credential store.
    pub key: String,
}

impl std::fmt::Debug for Made {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Made")
            .field("address", &self.address)
            .finish_non_exhaustive()
    }
}

/// A message as the service sent it. Nobody has checked its signature yet.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
pub struct Letter {
    /// It only goes up.
    pub id: i64,
    /// When it arrived, in milliseconds since 1970.
    pub at: i64,
    /// `authorization`, `x-hub-signature-256` and `content-type`, if they came.
    pub headers: BTreeMap<String, String>,
    pub body: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
pub struct Taken {
    pub letters: Vec<Letter>,
    /// More wait. Ask again with the id of the last letter.
    pub more: bool,
}

// -- What follows from the key --------------------------------------------------------------

/// Mirrors `word` in `receiver/receiver.js`.
fn word(name: &str, key: &str) -> String {
    let bytes = Sha256::digest(format!("{name}:{}", key.trim()).as_bytes());
    bytes.iter().take(16).map(|b| format!("{b:02x}")).collect()
}

/// What the person copies to Meta or Microsoft. `source` has small letters,
/// digits and dashes, 40 at most.
pub fn inbound_address(address: &str, key: &str, source: &str) -> String {
    format!(
        "{}/in/{}/{source}",
        address.trim().trim_end_matches('/'),
        word("door", key)
    )
}

/// What Meta calls the verify token.
pub fn verify_word(key: &str) -> String {
    word("verify", key)
}

/// The last line of the uploaded script. It says which key opens this receiver,
/// without the key, so that only the right one is ever replaced.
fn owner(key: &str) -> String {
    format!("// for {}", word("owner", key))
}

/// Each number holds 122 random bits of the operating system.
fn new_key() -> String {
    let number = || uuid::Uuid::new_v4().simple();
    format!("{}{}", number(), number())
}

/// The script takes no shorter one.
fn is_key(key: &str) -> bool {
    key.len() >= 32 && key.bytes().all(|b| b.is_ascii_graphic())
}

// -- Talking to the receiver ------------------------------------------------------------------

fn request(
    method: Method,
    address: &str,
    pass: &str,
    body: Option<(String, Vec<u8>)>,
) -> Result<Prepared, String> {
    let wrong = || NOT_VALID.to_string();
    let url = reqwest::Url::parse(address).map_err(|_| wrong())?;
    let mut pass = HeaderValue::from_str(&format!("Bearer {pass}")).map_err(|_| wrong())?;
    pass.set_sensitive(true);
    let mut headers = HeaderMap::new();
    headers.insert(AUTHORIZATION, pass);
    let body = match body {
        None => None,
        Some((kind, bytes)) => {
            let kind = HeaderValue::from_str(&kind).map_err(|_| wrong())?;
            headers.insert(CONTENT_TYPE, kind);
            Some(bytes)
        }
    };
    Ok(Prepared {
        method,
        url,
        headers,
        body,
        signed: true,
        follow: false,
        typed: true,
    })
}

async fn ask_receiver(
    address: &str,
    key: &str,
    question: &str,
    timeout: Duration,
) -> Result<Fetched, String> {
    let address = format!("{}{question}", address.trim().trim_end_matches('/'));
    let request = request(Method::Get, &address, key.trim(), None)?;
    let fetched = send_prepared(request, timeout, MAX_LETTERS)
        .await
        .map_err(|failed| failed.message)?;
    let status = fetched.status.as_u16();
    // Cloudflare answers itself when the free requests of a day are used up.
    let used_up = status == 429 || !fetched.status.is_success() && has(&fetched.bytes, "1027");
    Err(match status {
        _ if used_up => "The free requests of your Cloudflare account are used up for today. The receiver goes on after midnight UTC.".into(),
        200 if fetched.cut => "The answer of the receiver is too long.".into(),
        200 => return Ok(fetched),
        401 => "The receiver does not accept the key of this computer. Set the receiver up again in Settings under Apps.".into(),
        404 => "The receiver is not there any more. Somebody may have deleted it at Cloudflare. Set it up again in Settings under Apps.".into(),
        503 => "The receiver cannot work right now. What Cloudflare gives for free may be used up for today. Then it goes on after midnight UTC.".into(),
        500..=599 => format!("The receiver has a problem right now (error {status}). Try again later."),
        _ => NOT_A_RECEIVER.into(),
    })
}

fn has(bytes: &[u8], text: &str) -> bool {
    String::from_utf8_lossy(bytes).contains(text)
}

/// Forget the letters up to `after` at the receiver, and get the next ones. The
/// same ones come again until `after` says that this computer has them.
pub async fn take(address: &str, key: &str, source: &str, after: i64) -> Result<Taken, String> {
    let question = format!(
        "/take?source={}&after={}&limit={AT_ONCE}",
        percent(source),
        after.max(0)
    );
    let fetched = ask_receiver(address, key, &question, ONE_REQUEST).await?;
    serde_json::from_slice(&fetched.bytes).map_err(|_| NOT_A_RECEIVER.to_string())
}

/// Whether the receiver works, and how many letters of all sources wait there.
pub async fn check(address: &str, key: &str) -> Result<u32, String> {
    let fetched = ask_receiver(address, key, "/check", ONE_LOOK).await?;
    let said: Value = serde_json::from_slice(&fetched.bytes).unwrap_or_default();
    (said["ok"] == true)
        .then(|| said["waiting"].as_u64()?.try_into().ok())
        .flatten()
        .ok_or_else(|| NOT_A_RECEIVER.to_string())
}

// -- Setting it up ----------------------------------------------------------------------------

/// Where Cloudflare is. Only tests put something else here.
#[derive(Debug, Clone)]
pub(crate) struct Places {
    pub api: String,
    /// The address of a Worker, with `{name}` and `{account}` in it.
    pub worker: String,
}

impl Default for Places {
    fn default() -> Self {
        Self {
            api: "https://api.cloudflare.com/client/v4".into(),
            worker: "https://{name}.{account}.workers.dev".into(),
        }
    }
}

impl Places {
    fn worker(&self, name: &str, account: &str) -> String {
        self.worker
            .replace("{name}", name)
            .replace("{account}", account)
    }
}

/// The key of a receiver that was uploaded and did not answer in time, by account.
/// Whoever tries again goes on with it instead of making a second one. It stays in
/// memory.
static BEGUN: Mutex<BTreeMap<String, String>> = Mutex::new(BTreeMap::new());

/// Upload the receiver, or bring the one that `known` opens up to date: then
/// its addresses stay the same. It takes up to two minutes.
///
/// A receiver with another key belongs to another computer, or to an earlier
/// installation. It stays as it is, and this one gets a name of its own.
pub async fn set_up(token: &str, known: Option<&str>) -> Result<Made, String> {
    set_up_at(&Places::default(), token, known).await
}

pub(crate) async fn set_up_at(
    places: &Places,
    token: &str,
    known: Option<&str>,
) -> Result<Made, String> {
    let token = token.trim();
    if token.is_empty() {
        return Err("Paste the token from Cloudflare first.".into());
    }
    if !token.bytes().all(|b| b.is_ascii_graphic()) {
        return Err("This is not a token of Cloudflare. Copy only the token itself, without the text around it, and paste it again.".into());
    }
    let cloudflare = Cloudflare { places, token };
    let account = cloudflare.account().await?;
    let begun = || BEGUN.lock().unwrap_or_else(PoisonError::into_inner);
    let known = known
        .map(|key| key.trim().to_string())
        .filter(|key| is_key(key))
        .or_else(|| begun().get(&account).cloned());

    // First of all: a new address needs the most time.
    let (workers, is_new) = cloudflare.workers_name(&account).await?;
    let name = (cloudflare.free_name(&account, &workers, known.as_deref())).await?;
    let made = Made {
        address: places.worker(&name, &workers),
        key: known.unwrap_or_else(new_key),
    };
    begun().insert(account.clone(), made.key.clone());
    cloudflare.upload(&account, &name, &made.key).await?;
    cloudflare.open(&account, &name).await?;

    if is_new {
        tokio::time::sleep(NEW_ADDRESS).await;
    }
    let until = Instant::now() + PATIENCE;
    while check(&made.address, &made.key).await.is_err() {
        if Instant::now() > until {
            return Err("The receiver is at Cloudflare now, but it does not answer yet. A new address can take a while. Keep the token, and try again in half an hour.".into());
        }
        tokio::time::sleep(BREATH).await;
    }
    begun().remove(&account);
    Ok(made)
}

/// Why Cloudflare did not do something, in plain words.
struct Refusal {
    status: u16,
    code: i64,
    message: String,
}

impl From<Refusal> for String {
    fn from(refusal: Refusal) -> Self {
        refusal.message
    }
}

/// The account has no name for its Workers yet. Cloudflare's own tool `wrangler`
/// goes by this code and the next one too.
const NO_NAME: i64 = 10_007;
const NAME_TAKEN: i64 = 10_031;

struct Cloudflare<'a> {
    places: &'a Places,
    token: &'a str,
}

impl Cloudflare<'_> {
    async fn send(
        &self,
        method: Method,
        path: &str,
        body: Option<(String, Vec<u8>)>,
    ) -> Result<Fetched, Refusal> {
        let broken = |message| Refusal {
            status: 0,
            code: 0,
            message,
        };
        let address = format!("{}{path}", self.places.api);
        let request = request(method, &address, self.token, body).map_err(broken)?;
        send_prepared(request, ONE_REQUEST, MAX_ANSWER)
            .await
            .map_err(|failed| broken(failed.message))
    }

    /// The `result` of an answer.
    async fn ask(
        &self,
        method: Method,
        path: &str,
        body: Option<(String, Vec<u8>)>,
    ) -> Result<Value, Refusal> {
        let fetched = self.send(method, path, body).await?;
        let mut said: Value = serde_json::from_slice(&fetched.bytes).unwrap_or_default();
        if fetched.status.is_success() && said["success"] == true {
            return Ok(said["result"].take());
        }
        Err(self.refusal(&fetched))
    }

    async fn say(&self, method: Method, path: &str, body: Value) -> Result<Value, Refusal> {
        let body = (
            "application/json".to_string(),
            body.to_string().into_bytes(),
        );
        self.ask(method, path, Some(body)).await
    }

    fn refusal(&self, fetched: &Fetched) -> Refusal {
        let status = fetched.status.as_u16();
        let said: Value = serde_json::from_slice(&fetched.bytes).unwrap_or_default();
        let first = &said["errors"][0];
        let quote = match first["message"].as_str() {
            Some(text) => {
                let text = crate::keys::hide(text, &[self.token.to_string()]);
                format!(" Cloudflare says: {}", crate::watch::plain_line(&text, 300))
            }
            None => String::new(),
        };
        let message = match status {
            401 | 403 => format!("This token is not allowed to make the receiver. Make a new token with the link, and leave its two permissions as they are.{quote}"),
            429 => "Cloudflare gets too many requests right now. Try again in a few minutes.".into(),
            408 | 500..=599 => format!("Cloudflare has a problem right now (error {status}). Try again later.{quote}"),
            200..=299 => NOT_READ.into(),
            _ => format!("Cloudflare refused this (error {status}).{quote}"),
        };
        Refusal {
            status,
            code: first["code"].as_i64().unwrap_or_default(),
            message,
        }
    }

    /// The id of the account that the token is for.
    async fn account(&self) -> Result<String, String> {
        let found = self.ask(Method::Get, "/accounts?per_page=50", None).await;
        let found = found.map_err(|refusal| match refusal.status {
            // Nothing else was asked yet, so it is the token itself.
            400 | 401 | 403 => "Cloudflare does not accept this token. Copy all of it, or make a new one with the link, and paste it again.".to_string(),
            _ => refusal.message,
        })?;
        let accounts = found.as_array().map_or(&[][..], Vec::as_slice);
        match accounts {
            [] => Err("This token opens no Cloudflare account. Make a new token with the link, and leave its two permissions as they are.".into()),
            [one] => match one["id"].as_str() {
                Some(id) if id.bytes().all(|b| b.is_ascii_alphanumeric()) => Ok(id.to_string()),
                _ => Err(NOT_READ.into()),
            },
            many => {
                let names: Vec<String> = (many.iter().take(5))
                    .filter_map(|one| one["name"].as_str())
                    .map(|name| format!("“{}”", crate::watch::plain_line(name, 60)))
                    .collect();
                Err(format!(
                    "This token opens several Cloudflare accounts: {}. Make the token for one account: on the page of the link, choose it under Account Resources.",
                    names.join(", ")
                ))
            }
        }
    }

    /// The name of the account in the addresses of its Workers, and whether it is
    /// new. An account without one gets a name that says nothing about the person.
    async fn workers_name(&self, account: &str) -> Result<(String, bool), String> {
        let path = format!("/accounts/{account}/workers/subdomain");
        let name_in = |found: &Value| {
            let name = found["subdomain"].as_str()?.to_string();
            let fits = |b: u8| b.is_ascii_alphanumeric() || b == b'-';
            (!name.is_empty() && name.bytes().all(fits)).then_some(name)
        };
        match self.ask(Method::Get, &path, None).await {
            Ok(found) => {
                if let Some(name) = name_in(&found) {
                    return Ok((name, false));
                }
                // Never give a new name to an account that has one: that would
                // change the addresses of all its Workers.
                if !matches!(&found["subdomain"], Value::Null) {
                    return Err(NOT_READ.into());
                }
            }
            Err(refusal) if refusal.code == NO_NAME => {}
            Err(refusal) => return Err(refusal.message),
        }
        for _ in 0..3 {
            let letters = uuid::Uuid::new_v4().into_bytes();
            let letters = letters.iter().map(|byte| char::from(b'a' + byte % 26));
            let name: String = "receiver-".chars().chain(letters.take(8)).collect();
            match self
                .say(Method::Put, &path, json!({ "subdomain": name }))
                .await
            {
                Ok(found) => return Ok((name_in(&found).unwrap_or(name), true)),
                Err(refusal) if refusal.code == NAME_TAKEN => {}
                Err(refusal) => return Err(refusal.message),
            }
        }
        Err("Cloudflare gave no address for the receiver. Try again later.".into())
    }

    /// The receiver that `known` opens, or the first name that nobody uses.
    async fn free_name(
        &self,
        account: &str,
        workers: &str,
        known: Option<&str>,
    ) -> Result<String, String> {
        let path = format!("/accounts/{account}/workers/scripts");
        let found = self.ask(Method::Get, &path, None).await?;
        let scripts = found.as_array().map_or(&[][..], Vec::as_slice);
        let mut free = None;
        for number in 1..=MOST_NAMES {
            let name = match number {
                1 => NAME.to_string(),
                _ => format!("{NAME}-{number}"),
            };
            if !scripts.iter().any(|script| script["id"] == name.as_str()) {
                free.get_or_insert(name);
            } else if let Some(key) = known {
                let address = self.places.worker(&name, workers);
                if self.is_ours(account, &name, &address, key).await? {
                    return Ok(name);
                }
            }
        }
        free.ok_or_else(|| {
            format!("There are already {MOST_NAMES} receivers in this Cloudflare account. Delete the ones that you do not use, under Workers on dash.cloudflare.com, and try again.")
        })
    }

    /// Whether a Worker is the receiver that `key` opens. Another one that only
    /// does not answer right now is never taken for it.
    async fn is_ours(
        &self,
        account: &str,
        name: &str,
        address: &str,
        key: &str,
    ) -> Result<bool, String> {
        let path = format!("/accounts/{account}/workers/scripts/{name}/content/v2");
        let fetched = self.send(Method::Get, &path, None).await?;
        match fetched.status.as_u16() {
            200 if !has(&fetched.bytes, MARK) => Ok(false),
            200 if has(&fetched.bytes, &owner(key)) => Ok(true),
            // Somebody deployed it by hand, without the last line.
            200 => Ok(check(address, key).await.is_ok()),
            // No script in it, such as a site, or deleted just now.
            204 | 404 => Ok(false),
            _ => Err(self.refusal(&fetched).message),
        }
    }

    async fn upload(&self, account: &str, name: &str, key: &str) -> Result<(), String> {
        let path = format!("/accounts/{account}/workers/scripts/{name}");
        self.ask(Method::Put, &path, Some(parcel(key))).await?;
        Ok(())
    }

    /// Give it its public address.
    async fn open(&self, account: &str, name: &str) -> Result<(), String> {
        let path = format!("/accounts/{account}/workers/scripts/{name}/subdomain");
        let body = json!({ "enabled": true, "previews_enabled": false });
        self.say(Method::Post, &path, body).await?;
        Ok(())
    }
}

/// The script with its settings, as Cloudflare wants them. The same for a new
/// receiver and for an update (`receiver/wrangler.jsonc` mirrors them).
fn parcel(key: &str) -> (String, Vec<u8>) {
    let settings = json!({
        "main_module": MODULE,
        "compatibility_date": COMPATIBLE_WITH,
        "bindings": [
            { "type": "durable_object_namespace", "name": "BOX", "class_name": "Box" },
            { "type": "secret_text", "name": "KEY", "text": key },
        ],
        "exports": { "Box": { "type": "durable-object", "storage": "sqlite" } },
        "observability": { "enabled": false },
    });
    let owner = owner(key);
    let edge = format!("orchevia-{}", uuid::Uuid::new_v4().simple());
    let body = format!(
        "--{edge}\r\nContent-Disposition: form-data; name=\"metadata\"\r\nContent-Type: application/json\r\n\r\n{settings}\r\n\
         --{edge}\r\nContent-Disposition: form-data; name=\"{MODULE}\"; filename=\"{MODULE}\"\r\nContent-Type: application/javascript+module\r\n\r\n{SCRIPT}{owner}\n\r\n\
         --{edge}--\r\n"
    );
    let kind = format!("multipart/form-data; boundary={edge}");
    (kind, body.into_bytes())
}
