//! One connection to a service with messages, and the requests over it. The key
//! goes only to the hosts that the list of apps names, and is in no message.

use super::Service;
use crate::business::{App, Company, Trouble};
use crate::web_request::{percent, send_prepared, Arrived, Fetched, Method, Prepared};
use reqwest::header::{HeaderMap, HeaderName, HeaderValue};
use serde_json::Value;
use std::collections::{BTreeMap, HashMap};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, PoisonError};
use std::time::{Duration, Instant};

const MAX_ANSWER: usize = 8 * 1024 * 1024;
const MAX_TRIES: u32 = 4;
/// How long one request waits in all when the service asks for a pause.
const MAX_PAUSE: Duration = Duration::from_secs(if cfg!(test) { 2 } else { 90 });
const BREATH: Duration = Duration::from_millis(if cfg!(test) { 5 } else { 1_500 });

/// A connection that is open for one piece of work.
#[derive(Clone)]
pub(crate) struct Line {
    pub service: Service,
    pub app: &'static App,
    /// The name of the connection.
    pub account: String,
    pub settings: BTreeMap<String, String>,
    pub key: String,
    /// The second secret, when the service has one.
    pub second: String,
    /// Our own account in the service, once a look found it out.
    pub us: Option<Company>,
    /// The start of every address. Tests have a stand-in there.
    pub base: String,
    /// The person just typed the key.
    pub typed: bool,
    pub cancel: Arc<AtomicBool>,
}

#[derive(Debug, Clone, Default)]
pub(super) enum Content {
    #[default]
    None,
    Json(Value),
    Form(Vec<(String, String)>),
    /// A form with files. Each part: its name, the name of its file, its bytes.
    Parts(Vec<Part>),
    Raw(Vec<u8>),
}

#[derive(Debug, Clone)]
pub(super) struct Part {
    pub name: String,
    pub file: Option<String>,
    pub bytes: Vec<u8>,
}

impl Part {
    pub fn text(name: &str, value: impl Into<String>) -> Self {
        Self {
            name: name.into(),
            file: None,
            bytes: value.into().into_bytes(),
        }
    }

    pub fn file(name: &str, file: &super::services::Attached) -> Self {
        Self {
            name: name.into(),
            file: Some(file.name.clone()),
            bytes: file.bytes.clone(),
        }
    }
}

/// One request to a service.
#[derive(Debug, Clone, Default)]
pub(super) struct Ask {
    pub method: Method,
    /// `/chat.postMessage`, or a whole address that the service named.
    pub path: String,
    pub query: Vec<(&'static str, String)>,
    pub headers: Vec<(&'static str, String)>,
    pub content: Content,
    /// It changes nothing, so it can be repeated.
    pub reads: bool,
    /// Longer than usual, for a question that waits for news.
    pub waits: Duration,
    /// The answer is a file.
    pub file: bool,
    /// It carries no key, so it may go to another place that the service named.
    pub open: bool,
}

impl Ask {
    pub fn get(path: impl Into<String>) -> Self {
        Self {
            path: path.into(),
            reads: true,
            ..Self::default()
        }
    }

    pub fn post(path: impl Into<String>, content: Content) -> Self {
        Self {
            method: Method::Post,
            path: path.into(),
            content,
            ..Self::default()
        }
    }

    pub fn with(mut self, name: &'static str, value: impl Into<String>) -> Self {
        self.query.push((name, value.into()));
        self
    }

    pub fn header(mut self, name: &'static str, value: impl Into<String>) -> Self {
        self.headers.push((name, value.into()));
        self
    }

    /// A second try cannot do the same thing twice.
    pub fn harmless(mut self) -> Self {
        self.reads = true;
        self
    }
}

pub(super) struct Said {
    pub status: u16,
    pub headers: HeaderMap,
    pub bytes: Vec<u8>,
    pub value: Value,
    pub arrived: Arrived,
}

impl Said {
    pub fn good(&self) -> bool {
        (200..300).contains(&self.status)
    }

    pub fn text(&self, place: &str) -> String {
        words(&self.value, place)
    }
}

/// The text or number at a place such as `/result/message_id`.
pub(super) fn words(value: &Value, place: &str) -> String {
    match value.pointer(place) {
        Some(Value::String(text)) => text.clone(),
        Some(Value::Number(number)) => number.to_string(),
        Some(Value::Bool(flag)) => flag.to_string(),
        _ => String::new(),
    }
}

/// The next moment at which something may be asked again, so that nothing goes
/// out faster than a service allows.
static NEXT: Mutex<Option<HashMap<String, Instant>>> = Mutex::new(None);

pub(super) fn turn(place: &str, pace: Duration) -> Duration {
    if cfg!(test) {
        return Duration::ZERO;
    }
    let mut next = NEXT.lock().unwrap_or_else(PoisonError::into_inner);
    let next = next.get_or_insert_with(HashMap::new);
    let now = Instant::now();
    next.retain(|_, at| *at > now);
    let at = next.get(place).copied().unwrap_or(now);
    next.insert(place.to_string(), at + pace);
    at.saturating_duration_since(now)
}

/// A name that can stand in a header of a form.
fn bare(name: &str) -> String {
    let keeps = |c: char| match c {
        '"' | '\\' | '/' => '_',
        c if c.is_control() => '_',
        c => c,
    };
    name.chars().map(keeps).collect()
}

fn in_parts(parts: &[Part]) -> (String, Vec<u8>) {
    let edge = format!("orchevia{}", uuid::Uuid::new_v4().simple());
    let mut body = Vec::new();
    for part in parts {
        let mut head = format!(
            "--{edge}\r\nContent-Disposition: form-data; name=\"{}\"",
            bare(&part.name)
        );
        if let Some(file) = &part.file {
            head.push_str(&format!(
                "; filename=\"{}\"\r\nContent-Type: {}",
                bare(file),
                super::services::kind_of(file)
            ));
        }
        head.push_str("\r\n\r\n");
        body.extend_from_slice(head.as_bytes());
        body.extend_from_slice(&part.bytes);
        body.extend_from_slice(b"\r\n");
    }
    body.extend_from_slice(format!("--{edge}--\r\n").as_bytes());
    (format!("multipart/form-data; boundary={edge}"), body)
}

impl Line {
    pub fn setting(&self, name: &str) -> &str {
        self.settings.get(name).map_or("", |text| text.trim())
    }

    pub fn trouble(&self, message: impl AsRef<str>) -> Trouble {
        Trouble::here(self.without_key(message.as_ref()))
    }

    pub fn without_key(&self, text: &str) -> String {
        let hide = [self.key.clone(), self.second.clone()];
        crate::keys::hide(text, &hide)
    }

    /// Whether an address is one of the service, so that the key may go there.
    pub fn is_its_own(&self, url: &reqwest::Url) -> bool {
        if cfg!(test) {
            return true;
        }
        let host = url.host_str().unwrap_or_default();
        url.scheme() == "https" && crate::keys::may_go_to(&self.app.hosts, host)
    }

    /// Ask the service, wait when it asks for it, and repeat what may be
    /// repeated. Every answer comes back, also a no.
    pub(super) async fn ask(&self, ask: Ask) -> Result<Said, Trouble> {
        let mut waited = Duration::ZERO;
        let mut tries = 0;
        loop {
            tries += 1;
            let breath = BREATH * 2u32.pow(tries - 1);
            let fetched = match self.once(&ask).await {
                Ok(fetched) => fetched,
                Err(trouble) => {
                    let safe = ask.reads || trouble.arrived == Arrived::No;
                    if trouble.again && safe && !trouble.cancelled && tries < 3 {
                        self.rest(breath).await?;
                        continue;
                    }
                    return Err(trouble);
                }
            };
            let status = fetched.status.as_u16();
            let value = serde_json::from_slice(&fetched.bytes).unwrap_or_default();
            // A service that is busy did nothing with the request.
            let broken = ask.reads && matches!(status, 408 | 500..=599);
            if (status == 429 && tries < MAX_TRIES) || (broken && tries < 3) {
                let pause = fetched
                    .pause()
                    .or_else(|| said_pause(&value))
                    .unwrap_or(breath)
                    .max(BREATH);
                waited += pause;
                if waited <= MAX_PAUSE {
                    self.rest(pause).await?;
                    continue;
                }
            }
            return Ok(Said {
                status,
                arrived: fetched.arrived,
                headers: fetched.headers,
                bytes: fetched.bytes,
                value,
            });
        }
    }

    pub async fn rest(&self, how_long: Duration) -> Result<(), Trouble> {
        let sleep = tokio::time::sleep(how_long);
        match crate::web_request::unless_cancelled(&self.cancel, sleep).await {
            Some(()) => Ok(()),
            None => Err(stopped(Arrived::No)),
        }
    }

    async fn once(&self, ask: &Ask) -> Result<Fetched, Trouble> {
        if self.cancel.load(Ordering::SeqCst) {
            return Err(stopped(Arrived::No));
        }
        let whole = ask.path.starts_with("https://") || ask.path.starts_with("http://");
        let mut address = if whole {
            ask.path.clone()
        } else {
            format!("{}{}", self.base.trim_end_matches('/'), ask.path)
        };
        if !ask.query.is_empty() {
            let query: Vec<String> = (ask.query.iter())
                .map(|(name, value)| format!("{}={}", percent(name), percent(value)))
                .collect();
            let sign = if address.contains('?') { '&' } else { '?' };
            address = format!("{address}{sign}{}", query.join("&"));
        }
        let url = reqwest::Url::parse(&address)
            .map_err(|_| self.trouble("An address of the service is not valid."))?;
        let keyless = ask.open && url.scheme() == "https" && ask.headers.is_empty();
        if !keyless && !self.is_its_own(&url) {
            return Err(self.trouble(format!(
                "{} named an address that is not its own, so nothing was sent there.",
                self.app.name
            )));
        }
        let mut headers = HeaderMap::new();
        for (name, value) in &ask.headers {
            let wrong = |_| self.trouble("The key has signs that cannot be sent. Copy it again.");
            let mut value = HeaderValue::from_str(value).map_err(wrong)?;
            value.set_sensitive(*name == "authorization");
            headers.insert(HeaderName::from_static(name), value);
        }
        let (kind, body) = match &ask.content {
            Content::None => (String::new(), None),
            Content::Json(value) => (
                "application/json; charset=utf-8".into(),
                Some(value.to_string().into_bytes()),
            ),
            Content::Form(fields) => {
                let parts: Vec<String> = (fields.iter())
                    .map(|(name, value)| format!("{}={}", percent(name), percent(value)))
                    .collect();
                (
                    "application/x-www-form-urlencoded".into(),
                    Some(parts.join("&").into_bytes()),
                )
            }
            Content::Parts(parts) => {
                let (kind, body) = in_parts(parts);
                (kind, Some(body))
            }
            Content::Raw(bytes) => ("application/octet-stream".into(), Some(bytes.clone())),
        };
        if let Ok(kind) = HeaderValue::from_str(&kind) {
            if !kind.is_empty() {
                headers.insert(reqwest::header::CONTENT_TYPE, kind);
            }
        }
        let request = Prepared {
            method: ask.method,
            url,
            headers,
            body,
            signed: true,
            follow: false,
            typed: cfg!(test),
        };
        let most = if ask.file {
            crate::business::MAX_FILE
        } else {
            MAX_ANSWER
        };
        let timeout = Duration::from_secs(45) + ask.waits;
        let sending = send_prepared(request, timeout, most);
        match crate::web_request::unless_cancelled(&self.cancel, sending).await {
            None => Err(stopped(Arrived::Maybe)),
            Some(Ok(fetched)) if fetched.cut => Err(Trouble {
                arrived: fetched.arrived,
                ..self.trouble(format!("The answer of {} is too long.", self.app.name))
            }),
            Some(Ok(fetched)) => Ok(fetched),
            Some(Err(failed)) => Err(Trouble {
                arrived: failed.arrived,
                again: true,
                ..self.trouble(failed.message)
            }),
        }
    }

    // -- What a no means -----------------------------------------------------------------

    /// A no of the service for a person who never saw a status number. `said`:
    /// its own words.
    pub(super) fn no(&self, said: &Said, words: &str) -> Trouble {
        let name = &self.app.name;
        let words = crate::watch::plain_line(words, 300);
        let quote = if words.is_empty() {
            String::new()
        } else {
            format!(" {name} says: {words}")
        };
        let message = match said.status {
            401 => return self.key_refused(&quote),
            403 => format!(
                "The connection “{}” is not allowed to do this in {name}.{quote}",
                self.account
            ),
            404 | 410 => format!("{name} did not find this.{quote}"),
            429 => format!("{name} gets too many messages right now. Try again in a few minutes."),
            408 | 500..=599 => format!(
                "{name} has a problem right now (error {}). Try again later.{quote}",
                said.status
            ),
            _ if words.is_empty() => format!(
                "{name} refused this without a reason (error {}).",
                said.status
            ),
            _ => format!("{name} refused this: {words}"),
        };
        Trouble {
            arrived: said.arrived,
            again: matches!(said.status, 408 | 429 | 500..=599),
            status: said.status,
            ..self.trouble(message)
        }
    }

    pub(super) fn key_refused(&self, quote: &str) -> Trouble {
        let name = &self.app.name;
        let message = if self.typed {
            format!("{name} does not accept this key. Check that you copied all of it, and that it was not removed.{quote}")
        } else {
            format!(
                "{name} does not accept the key of the connection “{}” any more. Make a new one there, and save it in Settings under Apps.{quote}",
                self.account
            )
        };
        Trouble {
            status: 401,
            ..self.trouble(message)
        }
    }
}

fn stopped(arrived: Arrived) -> Trouble {
    Trouble {
        arrived,
        cancelled: true,
        ..Trouble::here("Cancelled.")
    }
}

/// Telegram and Discord write into the answer how long to wait.
fn said_pause(value: &Value) -> Option<Duration> {
    let seconds = value
        .pointer("/parameters/retry_after")
        .or_else(|| value.get("retry_after"))?
        .as_f64()?;
    (0.0..=3_600.0)
        .contains(&seconds)
        .then(|| Duration::from_secs_f64(seconds))
}

/// Comes back once the work has to stop.
pub(super) async fn told_to_stop(flag: &AtomicBool) {
    while !flag.load(Ordering::SeqCst) {
        tokio::time::sleep(Duration::from_millis(200)).await;
    }
}
