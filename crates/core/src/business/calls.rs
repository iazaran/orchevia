//! The requests to a business app: signing them, waiting when the app asks for
//! it, reading page after page, and saying in plain words what went wrong.

use super::catalog::{
    Again, Also, App, At, Deed, FileFrom, First, Keep, Pages, PagesBy, Request, SignInKind, Wire,
};
use super::connections::{Company, Connection};
use super::fields::{Given, HIGHEST_MOST};
use super::fill::{at, fill, fill_path, first_at, is_empty, look, named, names_in, text_of, Scope};
use crate::chats::line::Line;
use crate::db::SqliteDb;
use crate::values::{alike, Decimal};
use crate::web_request::{percent, send_prepared, Arrived, Fetched, Method, Prepared};
use chrono::{DateTime, Utc};
use reqwest::header::{HeaderMap, HeaderName, HeaderValue};
use serde_json::{json, Map, Value};
use std::collections::{BTreeMap, HashMap, HashSet};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, PoisonError};
use std::time::{Duration, Instant};

const MAX_JSON: usize = 16 * 1024 * 1024;
/// The largest file that goes to or comes from an app.
pub const MAX_FILE: usize = 50 * 1024 * 1024;
const MAX_PAGES: usize = 50;
/// How many numbers stand in one address.
const IN_ONE_QUESTION: usize = 50;
/// How often one request is tried.
const MAX_TRIES: u32 = 5;
/// How long it waits in all when the app asks for a pause.
const MAX_PAUSE: Duration = Duration::from_secs(if cfg!(test) { 2 } else { 120 });
/// The first pause when the app does not say how long.
const BREATH: Duration = Duration::from_millis(if cfg!(test) { 10 } else { 2_000 });

/// Why something in an app did not work.
#[derive(Debug, Clone)]
pub struct Trouble {
    pub message: String,
    /// Whether the app has the request.
    pub arrived: Arrived,
    /// The same request can work later.
    pub again: bool,
    pub cancelled: bool,
    /// What the app answered, or 0.
    pub status: u16,
}

impl Trouble {
    /// Before any request, or without a doubt about it.
    pub fn here(message: impl Into<String>) -> Self {
        Self {
            message: message.into(),
            arrived: Arrived::No,
            again: false,
            cancelled: false,
            status: 0,
        }
    }

    fn stopped() -> Self {
        Self {
            cancelled: true,
            ..Self::here("Cancelled.")
        }
    }
}

impl From<String> for Trouble {
    fn from(message: String) -> Self {
        Self::here(message)
    }
}

/// How a request says who asks.
pub(super) enum Way {
    /// One header with the key in it.
    Key {
        header: HeaderName,
        value: String,
    },
    /// Odoo before version 19 takes the key with every request.
    OdooRpc {
        database: String,
        user: String,
        key: String,
        /// The number of the user, once Odoo said it.
        who: Mutex<Option<i64>>,
    },
    Microsoft {
        mailbox: String,
    },
    Sage(super::sage::Pass),
    /// A service with messages (`chats.rs`).
    Chat(Box<Line>),
    /// The conversations on this computer.
    Own,
}

impl Way {
    pub fn of(
        app: &App,
        connection: &Connection,
        scope: &Scope,
        secret: &str,
    ) -> Result<Self, String> {
        let setting = |name: &str| text_of(scope.get(&format!("settings.{name}")));
        if app.wire == Some(Wire::Odoo) && setting("version") == "old" {
            return Ok(Self::OdooRpc {
                database: setting("database"),
                user: setting("user"),
                key: secret.to_string(),
                who: Mutex::new(None),
            });
        }
        let auth = reqwest::header::AUTHORIZATION;
        let (header, value) = match app.sign_in.kind {
            SignInKind::Bearer => (auth, format!("Bearer {secret}")),
            SignInKind::Header => (
                HeaderName::from_bytes(app.sign_in.header.as_bytes())
                    .map_err(|_| "The list of apps names a wrong header.".to_string())?,
                secret.to_string(),
            ),
            SignInKind::Basic => {
                let user =
                    text_of(&fill(&app.sign_in.user.clone().into(), scope)?.unwrap_or_default());
                let pair = crate::web_request::base64(format!("{user}:{secret}").as_bytes());
                (auth, format!("Basic {pair}"))
            }
            SignInKind::Sage => return super::sage::Pass::of(connection, secret).map(Self::Sage),
            SignInKind::Microsoft => {
                return Err("Accounts of Microsoft are connected by signing in.".into())
            }
            SignInKind::None => return Ok(Self::Own),
        };
        Ok(Self::Key { header, value })
    }
}

/// An app that is open for one step.
pub struct Door<'a> {
    pub(super) db: &'a SqliteDb,
    pub app: &'static App,
    /// The name of the connection.
    pub name: String,
    pub company: Option<Company>,
    pub(super) settings: Scope,
    base: String,
    way: Way,
    /// The person just typed the key, and it is not saved yet.
    pub(super) typed: bool,
    /// The step was stopped.
    pub cancel: Arc<AtomicBool>,
    pub timeout: Duration,
    /// The run whose step this is. Empty for a try.
    pub run: String,
}

/// The answer of an app.
struct Reply {
    value: Value,
    bytes: Vec<u8>,
    headers: HeaderMap,
}

/// What a request carries besides what the list of apps says.
#[derive(Default)]
struct Extra<'b> {
    /// Where the page parameters go and what they are.
    page: Vec<(bool, String, Value)>,
    headers: Vec<(String, String)>,
    file: Option<&'b [u8]>,
    /// The whole address of the next page.
    next: Option<String>,
    /// It changes nothing, so it can be repeated.
    reads: bool,
    /// The answer is a file, or sends the request on to one.
    raw: bool,
}

/// A record as the next steps get it: names and values in a steady order.
pub type Record = Vec<(String, Value)>;

/// A file that came from an app.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Got {
    pub name: String,
    pub bytes: Vec<u8>,
}

/// What an action gave.
#[derive(Debug, Clone, Default)]
pub struct Done {
    pub records: Vec<Record>,
    /// It was a list, also when it has one record.
    pub list: bool,
    /// The app has more than what was asked for.
    pub more: bool,
    pub file: Option<Got>,
    /// What a person should know about it.
    pub note: String,
}

/// Whether something is there after the answer got lost.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Seen {
    There { id: String, link: String },
    NotThere,
    Unsure(String),
}

/// The next moment at which each app may be asked again.
static NEXT: Mutex<Option<HashMap<String, Instant>>> = Mutex::new(None);

/// How long to wait so that requests to one app keep their distance.
fn wait_for_turn(place: &str, pace: Duration) -> Duration {
    let mut next = NEXT.lock().unwrap_or_else(PoisonError::into_inner);
    let next = next.get_or_insert_with(HashMap::new);
    let now = Instant::now();
    let turn = next
        .get(place)
        .copied()
        .filter(|at| *at > now)
        .unwrap_or(now);
    next.insert(place.to_string(), turn + pace);
    turn.saturating_duration_since(now)
}

/// The start of a sentence in the middle of another one. `VAT` stays.
fn small(text: &str) -> String {
    let mut chars = text.chars();
    let (Some(first), Some(second)) = (chars.next(), chars.next()) else {
        return text.to_string();
    };
    if second.is_uppercase() {
        return text.to_string();
    }
    first
        .to_lowercase()
        .chain(std::iter::once(second))
        .chain(chars)
        .collect()
}

impl<'a> Door<'a> {
    pub(super) fn new(
        db: &'a SqliteDb,
        app: &'static App,
        name: String,
        settings: Scope,
        base: String,
        way: Way,
    ) -> Self {
        Self {
            db,
            app,
            name,
            company: None,
            settings,
            base,
            way,
            typed: false,
            cancel: Arc::new(AtomicBool::new(false)),
            timeout: Duration::from_secs(60),
            run: String::new(),
        }
    }

    pub(crate) fn db(&self) -> &'a SqliteDb {
        self.db
    }

    /// The way to a service with messages.
    pub(crate) fn line(&self) -> Option<Line> {
        let Way::Chat(line) = &self.way else {
            return None;
        };
        let mut line = line.as_ref().clone();
        line.cancel = Arc::clone(&self.cancel);
        line.typed = self.typed;
        line.us.clone_from(&self.company);
        Some(line)
    }

    /// Its actions are not in the list of apps, but in `chats/act.rs`.
    pub(crate) fn has_messages(&self) -> bool {
        matches!(self.way, Way::Chat(_) | Way::Own)
    }

    /// The values of the fields with those of the connection.
    fn scope(&self, given: &Scope) -> Scope {
        let mut scope = given.clone();
        scope.extend(&self.settings);
        scope
    }

    async fn pause(&self, how_long: Duration) -> Result<(), Trouble> {
        let until = Instant::now() + how_long;
        loop {
            if self.cancel.load(Ordering::SeqCst) {
                return Err(Trouble::stopped());
            }
            let left = until.saturating_duration_since(Instant::now());
            if left.is_zero() {
                return Ok(());
            }
            tokio::time::sleep(left.min(Duration::from_millis(100))).await;
        }
    }

    /// Send a request of the list of apps, wait when the app asks for it, and
    /// repeat what may be repeated.
    async fn ask(
        &self,
        request: &Request,
        scope: &Scope,
        extra: &Extra<'_>,
        deed: Option<&Deed>,
    ) -> Result<Reply, Trouble> {
        let mut refused: Option<String> = None;
        let mut waited = Duration::ZERO;
        let mut tries = 0;
        loop {
            tries += 1;
            let pace = Duration::from_millis(if cfg!(test) { 0 } else { self.app.pace });
            let turn = wait_for_turn(&format!("{}\0{}", self.app.id, self.name), pace);
            self.pause(turn).await?;
            let (prepared, secret) = self
                .prepare(request, scope, extra, refused.as_deref())
                .await?;
            let sending = send_prepared(
                prepared,
                self.timeout,
                if extra.raw { MAX_FILE } else { MAX_JSON },
            );
            let sent = crate::web_request::unless_cancelled(&self.cancel, sending).await;
            let Some(sent) = sent else {
                return Err(Trouble {
                    arrived: Arrived::Maybe,
                    ..Trouble::stopped()
                });
            };
            let breath = BREATH * 2u32.pow(tries.min(4) - 1);
            let fetched = match sent {
                Ok(fetched) => fetched,
                Err(failed) => {
                    let safe = match failed.arrived {
                        Arrived::No => failed.again,
                        _ => extra.reads,
                    };
                    if safe && tries < 3 {
                        self.pause(breath).await?;
                        continue;
                    }
                    return Err(Trouble {
                        arrived: failed.arrived,
                        again: true,
                        ..Trouble::here(failed.message)
                    });
                }
            };
            let status = fetched.status.as_u16();
            if fetched.cut {
                return Err(Trouble {
                    arrived: fetched.arrived,
                    ..Trouble::here(format!("The answer of {} is too long.", self.app.name))
                });
            }
            let done = fetched.status.is_success() || extra.raw && fetched.status.is_redirection();
            if done {
                let value = if extra.raw {
                    serde_json::from_slice(&fetched.bytes).unwrap_or_default()
                } else {
                    self.read(&fetched)?
                };
                if let Some(trouble) = self.odoo_trouble(&value, &secret, deed) {
                    return Err(trouble);
                }
                let value = match self.way {
                    Way::OdooRpc { .. } => value.get("result").cloned().unwrap_or_default(),
                    _ => value,
                };
                return Ok(Reply {
                    value,
                    bytes: fetched.bytes,
                    headers: fetched.headers,
                });
            }
            let renews = matches!(self.way, Way::Microsoft { .. } | Way::Sage(_));
            if status == 401 && renews && refused.is_none() {
                refused = Some(secret);
                continue;
            }
            let busy = status == 429;
            let broken = extra.reads && matches!(status, 408 | 500..=599);
            if (busy && tries < MAX_TRIES) || (broken && tries < 3) {
                let pause = fetched.pause().unwrap_or(breath).max(BREATH);
                waited += pause;
                if waited <= MAX_PAUSE {
                    self.pause(pause).await?;
                    continue;
                }
            }
            return Err(self.trouble(&fetched, &secret, deed));
        }
    }

    fn read(&self, fetched: &Fetched) -> Result<Value, Trouble> {
        let text = String::from_utf8_lossy(&fetched.bytes);
        let text = text.trim_start_matches('\u{feff}').trim();
        if text.is_empty() {
            return Ok(Value::Null);
        }
        serde_json::from_str(text).map_err(|_| Trouble {
            arrived: fetched.arrived,
            ..Trouble::here(format!(
                "The answer of {} cannot be read. Check the address of the connection “{}”.",
                self.app.name, self.name
            ))
        })
    }

    /// The request with everything in it, and what must not be shown.
    async fn prepare(
        &self,
        request: &Request,
        scope: &Scope,
        extra: &Extra<'_>,
        refused: Option<&str>,
    ) -> Result<(Prepared, String), Trouble> {
        let mut headers = HeaderMap::new();
        let plain = |name: &str, value: &str| -> Result<(HeaderName, HeaderValue), String> {
            Ok((
                HeaderName::from_bytes(name.as_bytes()).map_err(|_| "Wrong header name.")?,
                HeaderValue::from_str(value.trim())
                    .map_err(|_| "The key or a value has signs that cannot be sent.")?,
            ))
        };
        headers.insert(
            reqwest::header::ACCEPT,
            HeaderValue::from_static("application/json"),
        );
        for (name, value) in self.app.headers.iter().chain(&request.headers) {
            if let Some(value) = fill(value, scope)? {
                let (name, value) = plain(name, &text_of(&value))?;
                headers.insert(name, value);
            }
        }
        for (name, value) in &extra.headers {
            let (name, value) = plain(name, value)?;
            headers.insert(name, value);
        }
        let mut base = self.base.clone();
        let mut secret = String::new();
        match &self.way {
            Way::Key { header, value } => {
                secret.clone_from(value);
                headers.insert(header.clone(), hidden(value)?);
            }
            Way::Microsoft { mailbox } => {
                let way = crate::outlook::way_in(self.db, mailbox, refused).await;
                let way = way.map_err(|problem| Trouble::here(problem.text()))?;
                headers.insert(
                    reqwest::header::AUTHORIZATION,
                    hidden(&format!("Bearer {}", way.pass))?,
                );
                base = way.base;
                secret = way.pass;
            }
            Way::Sage(pass) => {
                let access = pass.access(refused).await?;
                headers.insert(
                    reqwest::header::AUTHORIZATION,
                    hidden(&format!("Bearer {access}"))?,
                );
                secret = access;
            }
            Way::OdooRpc { key, .. } => secret.clone_from(key),
            // Their requests are in `chats/services`.
            Way::Chat(_) | Way::Own => {
                return Err(Trouble::here("This app works with messages only."));
            }
        }
        let mut body = match &request.body {
            Some(body) => fill(body, scope)?.or(Some(json!({}))),
            None => None,
        };
        let mut query: Vec<String> = Vec::new();
        for (name, value) in &request.query {
            if let Some(value) = fill(value, scope)? {
                query.push(format!("{}={}", percent(name), percent(&text_of(&value))));
            }
        }
        for (in_body, name, value) in &extra.page {
            match body.as_mut().and_then(Value::as_object_mut) {
                Some(body) if *in_body => {
                    body.insert(name.clone(), value.clone());
                }
                _ => query.push(format!("{}={}", percent(name), percent(&text_of(value)))),
            }
        }
        let path = fill_path(&request.path, scope)?;
        let mut method = request.method;
        let mut address = format!("{}{path}", base.trim_end_matches('/'));
        if let Way::OdooRpc { .. } = &self.way {
            address = format!("{}/jsonrpc", base.trim_end_matches('/'));
            method = Method::Post;
            body = Some(self.odoo_call(&path, body, &request.positional).await?);
        }
        if !query.is_empty() {
            address = format!("{address}?{}", query.join("&"));
        }
        let mut url = reqwest::Url::parse(&address)
            .map_err(|_| Trouble::here("The address of the connection is not valid."))?;
        if let Some(next) = &extra.next {
            let next = reqwest::Url::parse(next).ok().filter(|next| {
                next.scheme() == url.scheme()
                    && next.host_str() == url.host_str()
                    && next.port_or_known_default() == url.port_or_known_default()
            });
            url = next.ok_or_else(|| {
                Trouble::here(format!(
                    "{} named another address for the next page.",
                    self.app.name
                ))
            })?;
        }
        let mut kind = "application/json";
        let body = if let Some(file) = extra.file {
            kind = "application/octet-stream";
            Some(file.to_vec())
        } else if let Some(form) = &request.form {
            kind = "application/x-www-form-urlencoded";
            let mut parts = Vec::new();
            for (name, value) in form {
                if let Some(value) = fill(value, scope)? {
                    parts.push(format!("{}={}", percent(name), percent(&text_of(&value))));
                }
            }
            Some(parts.join("&").into_bytes())
        } else {
            body.map(|body| body.to_string().into_bytes())
        };
        if body.is_some() {
            headers.insert(
                reqwest::header::CONTENT_TYPE,
                HeaderValue::from_static(kind),
            );
        }
        let prepared = Prepared {
            method,
            url,
            headers,
            body,
            signed: true,
            // A key goes only to the address that it is for.
            follow: false,
            // The person typed the address of an app that they run themselves.
            typed: self.app.hosts.is_empty() || cfg!(test),
        };
        Ok((prepared, secret))
    }

    // -- Odoo before version 19 ------------------------------------------------------

    /// `/json/2/res.partner/search_read` with named values as a JSON-RPC call.
    async fn odoo_call(
        &self,
        path: &str,
        body: Option<Value>,
        positional: &[String],
    ) -> Result<Value, Trouble> {
        let Way::OdooRpc {
            database,
            user,
            key,
            who,
        } = &self.way
        else {
            return Err(Trouble::here("This is no Odoo."));
        };
        let known = *who.lock().unwrap_or_else(PoisonError::into_inner);
        let uid = match known {
            Some(uid) => uid,
            None => {
                let asked = json!({"jsonrpc": "2.0", "method": "call", "id": 1, "params": {
                    "service": "common", "method": "authenticate",
                    "args": [database, user, key, {}],
                }});
                let uid = self.odoo_who(asked).await?;
                *who.lock().unwrap_or_else(PoisonError::into_inner) = Some(uid);
                uid
            }
        };
        let mut words = path.trim_start_matches("/json/2/").split('/');
        let (model, method) = (words.next().unwrap_or(""), words.next().unwrap_or(""));
        let mut named = match body {
            Some(Value::Object(named)) => named,
            _ => Map::new(),
        };
        let args: Vec<Value> = positional
            .iter()
            .map(|name| named.remove(name).unwrap_or_else(|| json!([])))
            .collect();
        Ok(
            json!({"jsonrpc": "2.0", "method": "call", "id": 1, "params": {
                "service": "object", "method": "execute_kw",
                "args": [database, uid, key, model, method, args, named],
            }}),
        )
    }

    /// Who the key belongs to. Nothing changes here.
    async fn odoo_who(&self, asked: Value) -> Result<i64, Trouble> {
        let url = reqwest::Url::parse(&format!("{}/jsonrpc", self.base.trim_end_matches('/')))
            .map_err(|_| Trouble::here("The address of the connection is not valid."))?;
        let mut headers = HeaderMap::new();
        headers.insert(
            reqwest::header::CONTENT_TYPE,
            HeaderValue::from_static("application/json"),
        );
        let request = Prepared {
            method: Method::Post,
            url,
            headers,
            body: Some(asked.to_string().into_bytes()),
            signed: true,
            follow: false,
            typed: true,
        };
        let fetched = send_prepared(request, self.timeout, MAX_JSON)
            .await
            .map_err(|failed| Trouble {
                again: true,
                ..Trouble::here(failed.message)
            })?;
        let secret = match &self.way {
            Way::OdooRpc { key, .. } => key.as_str(),
            _ => "",
        };
        if !fetched.status.is_success() {
            return Err(Trouble {
                arrived: Arrived::No,
                ..self.trouble(&fetched, secret, None)
            });
        }
        let value = self.read(&fetched).map_err(|trouble| Trouble {
            arrived: Arrived::No,
            ..trouble
        })?;
        if let Some(trouble) = self.odoo_trouble(&value, secret, None) {
            return Err(trouble);
        }
        value["result"].as_i64().ok_or_else(|| Trouble {
            status: 401,
            ..Trouble::here(format!(
                "Odoo does not accept this. Check the database, the email and the key of the connection “{}”.",
                self.name
            ))
        })
    }

    /// Odoo before version 19 says no with a good status.
    fn odoo_trouble(&self, value: &Value, secret: &str, deed: Option<&Deed>) -> Option<Trouble> {
        if !matches!(self.way, Way::OdooRpc { .. }) {
            return None;
        }
        let error = value.get("error")?;
        let name = text_of(at(error, "data/name"));
        let status = if name.contains("AccessDenied") {
            401
        } else if name.contains("AccessError") {
            403
        } else {
            422
        };
        let said = self.said(value, secret);
        Some(Trouble {
            // Odoo takes back everything that it began.
            arrived: Arrived::No,
            ..self.explain(status, &said, deed)
        })
    }

    // -- What went wrong ---------------------------------------------------------------

    /// What the app says about it, without the key.
    fn said(&self, value: &Value, secret: &str) -> String {
        let mut said: Vec<String> = Vec::new();
        for place in &self.app.says {
            for found in look(value, place) {
                let found = match found {
                    Value::String(text) => text.clone(),
                    Value::Number(_) => continue,
                    _ => continue,
                };
                let line = crate::watch::plain_line(&found, 300);
                if !line.is_empty() && !said.contains(&line) {
                    said.push(line);
                }
            }
            if !said.is_empty() {
                break;
            }
        }
        said.truncate(4);
        let bare = secret.split_once(' ').map_or(secret, |(_, key)| key);
        let hide = [secret.to_string(), bare.to_string()];
        let hide: Vec<String> = hide.into_iter().filter(|one| !one.is_empty()).collect();
        crate::keys::hide(&said.join(" "), &hide)
    }

    fn trouble(&self, fetched: &Fetched, secret: &str, deed: Option<&Deed>) -> Trouble {
        let value: Value = serde_json::from_slice(&fetched.bytes).unwrap_or_default();
        let said = self.said(&value, secret);
        Trouble {
            arrived: fetched.arrived,
            ..self.explain(fetched.status.as_u16(), &said, deed)
        }
    }

    /// An error of the app for a person who never saw a status number.
    fn explain(&self, status: u16, said: &str, deed: Option<&Deed>) -> Trouble {
        let name = &self.app.name;
        let quote = if said.is_empty() {
            String::new()
        } else {
            format!(" {name} says: {said}")
        };
        let signs_in = matches!(
            self.app.sign_in.kind,
            SignInKind::Microsoft | SignInKind::Sage
        );
        let what = if signs_in { "sign-in" } else { "key" };
        // Where the person looks for it in the app.
        let place = (self.app.sign_in.steps.get(1))
            .filter(|_| !signs_in)
            .map_or(String::new(), |step| format!(" In {name}: {step}"));
        let message = match status {
            401 if signs_in => format!(
                "{name} does not accept the sign-in of “{}” any more. Sign in again in Settings under Apps.{quote}",
                self.name
            ),
            401 if self.typed => format!(
                "{name} does not accept this key. Check that you copied all of it, and that it was not removed.{quote}"
            ),
            401 => format!(
                "{name} does not accept the key of the connection “{}”. It may have ended, or it was removed.{place} Then save the new one in Settings under Apps.{quote}",
                self.name
            ),
            403 => match deed {
                Some(deed) => format!(
                    "The {what} of “{}” is not allowed to do this: {}. {}{place}{quote}",
                    self.name,
                    small(&deed.name),
                    deed.needs
                ),
                None => format!(
                    "The {what} of “{}” is not allowed to do this in {name}.{place}{quote}",
                    self.name
                ),
            },
            404 | 410 => format!("{name} did not find this.{quote}"),
            429 => format!("{name} gets too many requests right now. Try again in a few minutes."),
            408 | 500..=599 => {
                format!("{name} has a problem right now (error {status}). Try again later.{quote}")
            }
            300..=399 => format!(
                "{name} sent the request on to another address. Check the address of the connection “{}”.",
                self.name
            ),
            _ if said.is_empty() => format!("{name} refused this without a reason (error {status})."),
            _ => format!("{name} refused this: {said}"),
        };
        Trouble {
            again: matches!(status, 408 | 429 | 500..=599),
            status,
            ..Trouble::here(message)
        }
    }

    // -- Lists -------------------------------------------------------------------------

    /// Everything of a list, page after page, up to `most` that `keep` lets
    /// through, and whether there is more. An error when nobody can tell.
    async fn list(
        &self,
        request: &Request,
        place: &str,
        scope: &Scope,
        most: usize,
        deed: &Deed,
    ) -> Result<(Vec<Value>, bool), Trouble> {
        let mut whole = true;
        let all = self.pages_of(request, place, scope, most, deed, &mut whole);
        let all = all.await?;
        if !whole {
            return Err(Trouble {
                again: true,
                ..Trouble::here(format!(
                    "{} did not give the whole list, so nobody can tell what is missing. Try it again.",
                    self.app.name
                ))
            });
        }
        Ok(all)
    }

    /// The same. `whole` is `false` when a page had no list, or when the app
    /// says that there is more and does not say how to get it.
    async fn pages_of(
        &self,
        request: &Request,
        place: &str,
        scope: &Scope,
        most: usize,
        deed: &Deed,
        whole: &mut bool,
    ) -> Result<(Vec<Value>, bool), Trouble> {
        let single = Pages {
            by: PagesBy::Cursor,
            send: String::new(),
            next: String::new(),
            more: String::new(),
            last: String::new(),
            field: String::new(),
            from: 0,
            size: String::new(),
            most: 0,
            place: String::new(),
        };
        let pages = (deed.pages.as_ref())
            .or(self.app.pages.as_ref())
            .unwrap_or(&single);
        let in_body = pages.place == "body";
        // One more than what is wanted shows whether there is more.
        let size = match (pages.most, deed.keep.is_empty()) {
            (0, _) => 0,
            (most_of_app, true) => most_of_app.min(most as u64 + 1),
            (most_of_app, false) => most_of_app,
        };
        let mut found: Vec<Value> = Vec::new();
        let mut extra = Extra {
            reads: true,
            ..Extra::default()
        };
        let mut next = match pages.by {
            PagesBy::Page if pages.from > 0 => Some(json!(pages.from)),
            _ => None,
        };
        let mut read = 0u64;
        let mut gone_to = HashSet::new();
        for page in 0..MAX_PAGES as u64 {
            extra.page.clear();
            if size > 0 && !pages.size.is_empty() {
                extra.page.push((in_body, pages.size.clone(), size.into()));
            }
            if let Some(next) = next.take() {
                extra.page.push((in_body, pages.send.clone(), next));
            }
            let reply = self.ask(request, scope, &extra, Some(deed)).await?;
            let rows: Vec<Value> = match at(&reply.value, place) {
                Value::Array(rows) => rows.clone(),
                Value::Null => {
                    *whole = false;
                    Vec::new()
                }
                _ => {
                    return Err(Trouble::here(format!(
                        "The answer of {} is not a list, as its documentation says.",
                        self.app.name
                    )))
                }
            };
            let count = rows.len() as u64;
            read += count;
            let last = rows.last().cloned();
            for row in rows {
                if keeps(&deed.keep, &row, scope)? {
                    found.push(row);
                }
            }
            if found.len() > most {
                found.truncate(most);
                return Ok((found, true));
            }
            let said = |place: &str| (!place.is_empty()).then(|| at(&reply.value, place).clone());
            let full = size > 0 && count >= size;
            if said(&pages.last) == Some(Value::Bool(true))
                || said(&pages.more) == Some(Value::Bool(false))
            {
                return Ok((found, false));
            }
            let has_more = said(&pages.more) == Some(Value::Bool(true));
            // A page can be empty before the last one, so what the app names as
            // the next one counts, and not how much this one has.
            let named = said(&pages.next).filter(|next| !is_empty(next));
            match pages.by {
                PagesBy::Link | PagesBy::Cursor => {
                    // The same place once more leads nowhere.
                    let new = named.filter(|next| gone_to.insert(text_of(next)));
                    match new {
                        Some(link) if matches!(pages.by, PagesBy::Link) => {
                            extra.next = Some(text_of(&link));
                        }
                        Some(cursor) => next = Some(cursor),
                        None => {
                            *whole &=
                                !has_more && said(&pages.next).is_none_or(|one| is_empty(&one));
                            return Ok((found, false));
                        }
                    }
                }
                PagesBy::After => {
                    let id = last.map(|last| at(&last, &pages.field).clone());
                    match id.filter(|id| !is_empty(id)) {
                        Some(id) if full || !pages.more.is_empty() => next = Some(id),
                        _ => {
                            *whole &= !has_more && !full;
                            return Ok((found, false));
                        }
                    }
                }
                PagesBy::Page | PagesBy::Offset => {
                    let more = match said(&pages.next) {
                        Some(_) => named.is_some(),
                        None => {
                            (count > 0 && (full || !pages.last.is_empty()))
                                || said(&pages.last) == Some(Value::Bool(false))
                        }
                    };
                    if !more {
                        return Ok((found, false));
                    }
                    next = Some(match pages.by {
                        PagesBy::Page => (pages.from + page + 1).into(),
                        _ => read.into(),
                    });
                }
            }
        }
        Ok((found, true))
    }

    /// The requests that come before the one that counts.
    async fn before(
        &self,
        first: &[First],
        scope: &mut Scope,
        deed: Option<&Deed>,
    ) -> Result<(), Trouble> {
        for one in first {
            let extra = Extra {
                reads: true,
                ..Extra::default()
            };
            let reply = self.ask(&one.request, scope, &extra, deed).await;
            let reply = reply.map_err(|trouble| Trouble {
                arrived: Arrived::No,
                ..trouble
            })?;
            let value = if one.take.contains('*') {
                let next = self.app.pages.as_ref().map_or("", |pages| &pages.next);
                if !next.is_empty() && !is_empty(at(&reply.value, next)) {
                    return Err(Trouble::here(format!(
                        "{} gave only a part of a list that this needs.",
                        self.app.name
                    )));
                }
                look(&reply.value, &one.take).into_iter().cloned().collect()
            } else {
                at(&reply.value, &one.take).clone()
            };
            if is_empty(&value) {
                return Err(Trouble::here(if one.none.is_empty() {
                    format!("{} did not find this.", self.app.name)
                } else {
                    one.none.clone()
                }));
            }
            scope.set(format!("first.{}", one.name), value);
        }
        Ok(())
    }

    /// The companies that the connection opens. Without an address for that, a
    /// look at one list shows whether the key works.
    pub async fn check(&self) -> Result<Vec<Company>, Trouble> {
        if let Some(line) = self.line() {
            return Ok(vec![crate::chats::who(&line).await?]);
        }
        let mut scope = self.scope(&Scope::default());
        scope.set("today", super::fields::today().into());
        let Some(who) = &self.app.who else {
            let easy = |deed: &&Deed| {
                deed.reads
                    && !deed.hidden
                    && !deed.saves()
                    && deed.fields.iter().all(|f| !f.required)
            };
            if let Some(deed) = self.app.actions.iter().find(easy) {
                let list = deed.list.as_deref().unwrap_or("");
                match self.list(&deed.request, list, &scope, 1, deed).await {
                    // It is a good key that may do something else.
                    Err(trouble) if trouble.status == 403 => {}
                    Err(trouble) => return Err(trouble),
                    Ok(_) => {}
                }
            }
            return Ok(Vec::new());
        };
        self.before(&who.first, &mut scope, None).await?;
        let extra = Extra {
            reads: true,
            ..Extra::default()
        };
        // The company is not known yet, or it is what we look for.
        scope.set("connection.company", Value::Null);
        let reply = self.ask(&who.request, &scope, &extra, None).await?;
        let all: Vec<&Value> = match &who.list {
            Some(place) => look(&reply.value, &format!("{place}/*")),
            None => vec![&reply.value],
        };
        let companies: Vec<Company> = all
            .into_iter()
            .map(|one| Company {
                id: text_of(&first_at(one, who.id.all())),
                name: crate::watch::plain_line(&text_of(&first_at(one, who.name.all())), 200),
            })
            .filter(|company| !company.id.is_empty())
            .collect();
        if companies.is_empty() {
            return Err(Trouble::here(format!(
                "{} did not say which company this key belongs to.",
                self.app.name
            )));
        }
        Ok(companies)
    }

    // -- Names into numbers ------------------------------------------------------------

    /// People write the name of a customer, and the app wants its number.
    /// Returns each name with its number, for the approval.
    pub async fn resolve(
        &self,
        deed: &Deed,
        given: &mut Given,
    ) -> Result<Vec<(String, String)>, Trouble> {
        if self.has_messages() {
            return crate::chats::act::resolve(self, deed, given).await;
        }
        let mut known = HashMap::new();
        let mut found = Vec::new();
        for field in &deed.fields {
            if field.finds.is_some() {
                let value = given.scope.get(&field.name).clone();
                if is_empty(&value) {
                    continue;
                }
                let id = self.number_of(field, &text_of(&value), &mut known).await?;
                found.push((field.label.clone(), text_of(&id)));
                given.scope.set(field.name.clone(), id);
            }
            let columns: Vec<_> = field.columns.iter().filter(|c| c.finds.is_some()).collect();
            if columns.is_empty() {
                continue;
            }
            let mut rows = given.scope.get(&field.name).clone();
            for (line, row) in rows.as_array_mut().into_iter().flatten().enumerate() {
                for column in &columns {
                    let text = text_of(&row[&column.name]);
                    if text.is_empty() {
                        continue;
                    }
                    let id = self.number_of(column, &text, &mut known).await?;
                    let label = format!("Line {}, {}", line + 1, column.label);
                    found.push((label, text_of(&id)));
                    row[&column.name] = id;
                }
            }
            given.scope.set(field.name.clone(), rows);
        }
        Ok(found)
    }

    async fn number_of(
        &self,
        field: &super::catalog::Field,
        text: &str,
        // What a search found, and whether there is more.
        known: &mut HashMap<(String, String), (Vec<Record>, bool)>,
    ) -> Result<Value, Trouble> {
        let Some(finds) = &field.finds else {
            return Ok(text.into());
        };
        if finds.ids.is(text) {
            return Ok(finds.ids.value(text));
        }
        let deed = (self.app.action(&finds.with))
            .ok_or_else(|| Trouble::here("The list of apps names an unknown action."))?;
        let by = if finds.by.is_empty() { "" } else { text };
        let place = (finds.with.clone(), by.to_string());
        if !known.contains_key(&place) {
            let mut scope = Scope::default();
            scope.set("today", super::fields::today().into());
            if !finds.by.is_empty() {
                scope.set(finds.by.clone(), text.into());
            }
            let scope = self.scope(&scope);
            let list = deed.list.as_deref().unwrap_or("");
            let (rows, more) = self
                .list(&deed.request, list, &scope, HIGHEST_MOST, deed)
                .await
                .map_err(|trouble| Trouble {
                    arrived: Arrived::No,
                    ..trouble
                })?;
            let rows = rows.iter().map(|row| record(deed, row)).collect();
            known.insert(place.clone(), (rows, more));
        }
        let (all, more) = (known.get(&place)).map_or((&[][..], false), |(all, more)| (all, *more));
        let key = alike(text);
        let number = Decimal::plain(text.trim_end_matches('%').trim());
        let value = |record: &Record, name: &str| {
            let found = record.iter().find(|(one, _)| one == name);
            found.map_or(String::new(), |(_, value)| text_of(value))
        };
        let named = |record: &&Record| alike(&value(record, "name")) == key;
        let mut fits: Vec<&Record> = all.iter().filter(named).collect();
        if fits.is_empty() {
            let also = |record: &&Record| {
                finds.also.iter().any(|name| {
                    let value = value(record, name);
                    let same = number.is_some() && Decimal::plain(&value) == number;
                    !value.is_empty() && (same || alike(&value) == key)
                })
            };
            fits = all.iter().filter(also).collect();
        }
        let label = small(&field.label);
        if more && fits.len() < 2 {
            // Another one with this name can be among those that nobody read.
            return Err(Trouble::here(format!(
                "{}: {} has too many entries to be certain which one “{text}” is. Write the number of the right one instead.",
                field.label, self.app.name
            )));
        }
        match fits.as_slice() {
            [one] => Ok((one.iter().find(|(name, _)| name == "id"))
                .map_or(Value::Null, |(_, id)| id.clone())),
            [] => {
                let near: Vec<String> = (all.iter().take(5))
                    .map(|one| format!("“{}”", value(one, "name")))
                    .collect();
                Err(Trouble::here(format!(
                    "{}: {} has no {label} with exactly the name “{text}”.{}",
                    field.label,
                    self.app.name,
                    if near.is_empty() {
                        String::new()
                    } else {
                        format!(" It has {}.", near.join(", "))
                    }
                )))
            }
            several => {
                let ids: Vec<String> = (several.iter().take(5))
                    .map(|one| format!("{} ({})", value(one, "name"), value(one, "id")))
                    .collect();
                Err(Trouble::here(format!(
                    "{}: “{text}” is there {} times in {}: {}. Write the number of the right one instead.",
                    field.label,
                    several.len(),
                    self.app.name,
                    ids.join(", ")
                )))
            }
        }
    }

    // -- Doing it ----------------------------------------------------------------------

    /// Run an action with values that were read and resolved.
    pub async fn run(
        &self,
        deed: &Deed,
        given: &Given,
        file: Option<&[u8]>,
    ) -> Result<Done, Trouble> {
        if self.has_messages() {
            return crate::chats::act::run(self, deed, given, file).await;
        }
        let mut scope = self.scope(&given.scope);
        self.before(&deed.first, &mut scope, Some(deed)).await?;
        if let Some(place) = &deed.list {
            let (mut rows, more) = self
                .list(&deed.request, place, &scope, given.most, deed)
                .await?;
            let note = match &deed.also {
                Some(also) => self.complete(also, &mut rows, &scope).await?,
                None => String::new(),
            };
            let records = match &deed.rows {
                Some(table) => {
                    let columns = scope.get(&format!("first.{}", table.columns)).clone();
                    rows.iter()
                        .map(|row| cells(&columns, at(row, &table.cells)))
                        .collect()
                }
                None => rows.iter().map(|row| record(deed, row)).collect(),
            };
            return Ok(Done {
                records,
                list: true,
                more,
                note,
                ..Done::default()
            });
        }
        let headers = match &deed.again {
            Some(Again::Key { headers, .. }) => (headers.iter())
                .map(|(name, value)| {
                    let value = fill(&value.clone().into(), &scope)?.unwrap_or_default();
                    Ok((name.clone(), text_of(&value)))
                })
                .collect::<Result<_, String>>()?,
            _ => Vec::new(),
        };
        let from = deed.file.as_ref().map(|file| file.save);
        let extra = Extra {
            headers,
            file,
            reads: deed.reads,
            raw: matches!(from, Some(FileFrom::Answer | FileFrom::Moved)),
            ..Extra::default()
        };
        let reply = self.ask(&deed.request, &scope, &extra, Some(deed)).await?;
        let mut done = Done {
            records: vec![record(deed, &reply.value)],
            ..Done::default()
        };
        if let Some(expect) = &deed.expect {
            let is = text_of(at(&reply.value, &expect.path));
            if is != expect.is {
                done.note.clone_from(&expect.says);
            }
        }
        if deed.file.is_some() {
            done.file = Some(self.file(deed, &reply, &scope).await?);
        }
        Ok(done)
    }

    /// Put the whole thing in place of its number in every row. Returns what to
    /// say when the key may not read such things: the rows are right without.
    async fn complete(
        &self,
        also: &Also,
        rows: &mut [Value],
        scope: &Scope,
    ) -> Result<String, Trouble> {
        let deed = (self.app.action(&also.with))
            .ok_or_else(|| Trouble::here("The list of apps names an unknown action."))?;
        let place = deed.list.as_deref().unwrap_or("");
        let number = |row: &Value| text_of(at(row, "id"));
        let mut seen = HashSet::new();
        let ids: Vec<Value> = (rows.iter())
            .map(|row| at(at(row, &also.at), "id"))
            .filter(|id| !is_empty(id) && seen.insert(text_of(id)))
            .cloned()
            .collect();
        let mut known: HashMap<String, Value> = HashMap::new();
        let mut scope = scope.clone();
        for some in ids.chunks(IN_ONE_QUESTION) {
            scope.set("ids", some.into());
            let found = self
                .list(&deed.request, place, &scope, some.len(), deed)
                .await;
            match found {
                Ok((found, _)) => known.extend(found.into_iter().map(|one| (number(&one), one))),
                Err(trouble) if trouble.status == 403 => return Ok(also.none.clone()),
                Err(trouble) => return Err(trouble),
            }
        }
        for row in rows {
            let whole = known.get(&number(at(row, &also.at)));
            if let (Some(row), Some(whole)) = (row.as_object_mut(), whole) {
                row.insert(also.at.clone(), whole.clone());
            }
        }
        Ok(String::new())
    }

    /// The file that an answer has or points to.
    async fn file(&self, deed: &Deed, reply: &Reply, scope: &Scope) -> Result<Got, Trouble> {
        let Some(file) = &deed.file else {
            return Err(Trouble::here("This action gives no file."));
        };
        let none = || Trouble::here(file.none.clone());
        let found = || text_of(&first_at(&reply.value, file.at.all()));
        let bytes = match file.save {
            FileFrom::Answer => reply.bytes.clone(),
            FileFrom::Base64 => {
                let text: String = found().chars().filter(|c| !c.is_whitespace()).collect();
                crate::outlook::sign_in::from_base64url(&text).ok_or_else(none)?
            }
            FileFrom::Link => self.fetch(&found(), none).await?,
            FileFrom::Moved => {
                let link = reply.headers.get(reqwest::header::LOCATION);
                let link = link.and_then(|link| link.to_str().ok()).unwrap_or("");
                self.fetch(link, none).await?
            }
        };
        if bytes.is_empty() {
            return Err(none());
        }
        let name = file.name.iter().find_map(|one| {
            let name = if one.contains('{') {
                text_of(&fill(&one.clone().into(), scope).ok()??)
            } else {
                text_of(at(&reply.value, one))
            };
            file_name(&name, &file.end)
        });
        Ok(Got {
            name: name.unwrap_or_else(|| {
                let end = if file.end.is_empty() {
                    "bin"
                } else {
                    &file.end
                };
                format!("{}.{end}", self.app.id)
            }),
            bytes,
        })
    }

    /// A file at an address that an app names for a short time. No key goes
    /// there.
    async fn fetch(&self, link: &str, none: impl Fn() -> Trouble) -> Result<Vec<u8>, Trouble> {
        if link.is_empty() {
            return Err(none());
        }
        let own = reqwest::Url::parse(&self.base);
        let url = own
            .and_then(|own| own.join(link))
            .or_else(|_| reqwest::Url::parse(link))
            .map_err(|_| none())?;
        let request = Prepared {
            method: Method::Get,
            url,
            headers: HeaderMap::new(),
            body: None,
            signed: false,
            follow: true,
            // An app on this computer has its files here too.
            typed: self.app.hosts.is_empty() || cfg!(test),
        };
        let fetched = crate::web_request::unless_cancelled(
            &self.cancel,
            send_prepared(request, self.timeout, MAX_FILE),
        )
        .await
        .ok_or_else(Trouble::stopped)?
        .map_err(|failed| Trouble {
            again: true,
            ..Trouble::here(failed.message)
        })?;
        if fetched.cut {
            return Err(Trouble::here("The file is larger than 50 MB."));
        }
        if !fetched.status.is_success() {
            return Err(Trouble {
                again: true,
                ..Trouble::here(format!(
                    "{} did not give the file (error {}).",
                    self.app.name,
                    fetched.status.as_u16()
                ))
            });
        }
        Ok(fetched.bytes)
    }

    // -- After a lost answer -------------------------------------------------------------

    /// Look whether a change happened. `values` are those that it had, and
    /// `since` is when it was tried.
    pub async fn find_again(
        &self,
        deed: &Deed,
        values: &Scope,
        since: DateTime<Utc>,
    ) -> Result<Seen, Trouble> {
        let Some(Again::Find {
            request,
            list,
            id,
            link,
            is,
            created,
            sure,
        }) = &deed.again
        else {
            return Ok(Seen::Unsure(String::new()));
        };
        let mut scope = self.scope(values);
        self.before(&deed.first, &mut scope, Some(deed)).await?;
        let looks = Deed {
            id: String::new(),
            name: deed.name.clone(),
            help: String::new(),
            words: String::new(),
            reads: true,
            hidden: true,
            work: false,
            careful: String::new(),
            fields: Vec::new(),
            one_of: Vec::new(),
            first: Vec::new(),
            request: Request::default(),
            pages: None,
            also: None,
            list: None,
            rows: None,
            keep: Vec::new(),
            file: None,
            results: Default::default(),
            expect: None,
            again: None,
            note: String::new(),
            needs: deed.needs.clone(),
            docs: String::new(),
            tested: None,
        };
        let mut whole = true;
        let rows = match list {
            Some(place) => {
                let pages = self.pages_of(request, place, &scope, HIGHEST_MOST, &looks, &mut whole);
                let (rows, more) = pages.await?;
                whole &= !more;
                rows
            }
            None => {
                let extra = Extra {
                    reads: true,
                    ..Extra::default()
                };
                match self.ask(request, &scope, &extra, Some(&looks)).await {
                    Ok(reply) => vec![reply.value],
                    Err(trouble) if trouble.status == 404 => Vec::new(),
                    Err(trouble) => return Err(trouble),
                }
            }
        };
        let mark = text_of(scope.get("mark"));
        let mut own_mark = false;
        let mut wanted: Vec<(&String, String)> = Vec::new();
        for (place, value) in is {
            let value = text_of(&fill(value, &scope)?.unwrap_or_default());
            own_mark |= !mark.is_empty() && value.contains(&mark);
            wanted.push((place, value));
        }
        let fits = |row: &&Value| {
            wanted
                .iter()
                .all(|(place, value)| alike(&text_of(at(row, place))) == alike(value))
        };
        let mut found: Vec<&Value> = rows.iter().filter(fits).collect();
        let long_before = |row: &Value| {
            let made = moment(&text_of(at(row, created)));
            made.map(|made| made < since - chrono::Duration::minutes(2))
        };
        // The request asks for the place of the thing. What is there without
        // being this one can have replaced it, unless it is older.
        if let (None, Some(row)) = (list, rows.first()) {
            let known = (wanted.iter()).all(|(place, _)| !is_empty(at(row, place)));
            if known && found.is_empty() && *sure && long_before(row) == Some(true) {
                return Ok(Seen::NotThere);
            }
            if !known || found.is_empty() {
                return Ok(Seen::Unsure(String::new()));
            }
        }
        if !own_mark && list.is_some() && !created.is_empty() {
            // Something with the same reference can be older than this try.
            let mut unclear = false;
            found.retain(|row| {
                let older = long_before(row);
                unclear |= older.is_none();
                older != Some(true)
            });
            if unclear {
                return Ok(Seen::Unsure(String::new()));
            }
        }
        // Without its own mark, another one can be among those that nobody read.
        if !whole && (found.is_empty() || !own_mark) {
            return Ok(Seen::Unsure(format!(
                "{} did not give the whole list.",
                self.app.name
            )));
        }
        match found.as_slice() {
            [] if *sure => Ok(Seen::NotThere),
            [] => Ok(Seen::Unsure(String::new())),
            [one] => Ok(Seen::There {
                id: text_of(at(one, id)),
                link: if link.is_empty() {
                    String::new()
                } else {
                    text_of(at(one, link))
                },
            }),
            _ => Ok(Seen::Unsure(format!(
                "More than one entry in {} fits.",
                self.app.name
            ))),
        }
    }
}

/// The values that a later look for this change needs, as they are sent now.
/// Keys are not among them.
pub fn values_to_keep(deed: &Deed, scope: &Scope) -> Result<Map<String, Value>, String> {
    let mut names = Vec::new();
    let mut of = |request: &Request| {
        names_in(&request.path, &mut names);
        let more = (request.query.values()).chain(request.headers.values());
        for one in more.chain(&request.body) {
            names_in(one, &mut names);
        }
        for one in request.form.iter().flat_map(BTreeMap::values) {
            names_in(one, &mut names);
        }
    };
    deed.first.iter().for_each(|one| of(&one.request));
    if let Some(Again::Find { request, is, .. }) = &deed.again {
        of(request);
        is.values().for_each(|one| names_in(one, &mut names));
    }
    let mut kept = Map::new();
    for name in names {
        let is_own = !name.starts_with("connection.") && !name.starts_with("first.");
        if let Some(value) = named(&name, scope)?.filter(|_| is_own && name != "mark") {
            kept.insert(name, value);
        }
    }
    Ok(kept)
}

/// The hash that Microsoft gives for a file: each byte starts 11 bits further
/// on a ring of 160 bits, and the length is put over the last 64.
pub fn quick_xor_hash(bytes: &[u8]) -> String {
    let mut ring = [0u8; 20];
    let mut bit = 0;
    for byte in bytes {
        let wide = u16::from(*byte) << (bit % 8);
        ring[bit / 8] ^= (wide & 0xff) as u8;
        ring[(bit / 8 + 1) % 20] ^= (wide >> 8) as u8;
        bit = (bit + 11) % 160;
    }
    for (at, byte) in (bytes.len() as u64).to_le_bytes().into_iter().enumerate() {
        ring[12 + at] ^= byte;
    }
    crate::web_request::base64(&ring)
}

fn hidden(value: &str) -> Result<HeaderValue, String> {
    let mut value = HeaderValue::from_str(value.trim())
        .map_err(|_| "The key has signs that cannot be sent. Copy it again.")?;
    value.set_sensitive(true);
    Ok(value)
}

/// A moment as apps write it. Without a zone it is UTC, as Odoo has it.
fn moment(text: &str) -> Option<DateTime<Utc>> {
    if let Ok(exact) = DateTime::parse_from_rfc3339(text) {
        return Some(exact.to_utc());
    }
    let bare: String = text.replacen('T', " ", 1).chars().take(19).collect();
    chrono::NaiveDateTime::parse_from_str(&bare, "%Y-%m-%d %H:%M:%S")
        .ok()
        .map(|time| time.and_utc())
}

/// Whether a row passes what the app itself cannot leave out.
fn keeps(rules: &[Keep], row: &Value, scope: &Scope) -> Result<bool, String> {
    for rule in rules {
        let off = !rule.only_if.is_empty() && !scope.wants(&rule.only_if.clone().into())
            || !rule.unless.is_empty() && scope.wants(&rule.unless.clone().into());
        if off {
            continue;
        }
        let found = first_at(row, rule.path.all());
        let fits = if let Some(is) = &rule.is {
            found == *is
        } else if let Some(not) = &rule.not {
            found != *not
        } else if let Some(above) = rule.above {
            text_of(&found).parse::<f64>().is_ok_and(|n| n > above)
        } else if let Some(before) = &rule.before {
            let limit = text_of(&fill(before, scope)?.unwrap_or_default());
            let day: String = text_of(&found).chars().take(10).collect();
            day.len() == 10 && day < limit
        } else if let Some(has) = &rule.has {
            match fill(has, scope)? {
                Some(wanted) => {
                    let wanted = alike(&text_of(&wanted));
                    (rule.path.all().iter())
                        .any(|place| alike(&text_of(at(row, place))).contains(&wanted))
                }
                None => true,
            }
        } else {
            true
        };
        if !fits {
            return Ok(false);
        }
    }
    Ok(true)
}

/// The values that an action promises, from one thing of the answer.
fn record(deed: &Deed, value: &Value) -> Record {
    let mut out = Record::new();
    for named in deed.gives() {
        let Some(places) = deed.results.get(&named.name) else {
            continue;
        };
        let found = tidy(named.kind, &named.name, first_in(value, places));
        out.push((named.name.clone(), found));
    }
    out
}

fn first_in(value: &Value, places: &At) -> Value {
    first_at(value, places.all())
}

/// A date without its midnight, an amount with its cents, and nothing for the
/// `false` with which Odoo says that there is no value.
fn tidy(kind: super::catalog::Kind, name: &str, value: Value) -> Value {
    use super::catalog::Kind;
    if value == Value::Bool(false) || value.is_null() {
        return Value::String(String::new());
    }
    let text = text_of(&value);
    match kind {
        Kind::Date => {
            let day: String = text.chars().take(10).collect();
            let is_day = chrono::NaiveDate::parse_from_str(&day, "%Y-%m-%d").is_ok();
            Value::String(if is_day { day } else { text })
        }
        Kind::Amount => match Decimal::plain(&text) {
            Some(_) => Value::String(match text.split_once('.') {
                _ if name == "percent" => trimmed(&text),
                None => format!("{text}.00"),
                Some((whole, part)) => {
                    let part = part.trim_end_matches('0');
                    format!("{whole}.{part:0<2}")
                }
            }),
            None => Value::String(text),
        },
        _ => match value {
            Value::String(text) => Value::String(text.trim().to_string()),
            other => other,
        },
    }
}

/// `21.0` as `21`
fn trimmed(text: &str) -> String {
    if text.contains('.') {
        text.trim_end_matches('0').trim_end_matches('.').to_string()
    } else {
        text.to_string()
    }
}

/// A row of a table with the names of its columns.
fn cells(columns: &Value, row: &Value) -> Record {
    let columns = columns.as_array().into_iter().flatten();
    let row = row.as_array().map_or(&[][..], Vec::as_slice);
    columns
        .enumerate()
        .map(|(at, name)| {
            (
                text_of(name),
                row.get(at).cloned().unwrap_or_else(|| "".into()),
            )
        })
        .collect()
}

/// The last part of a name, without signs that a folder does not take.
fn file_name(name: &str, end: &str) -> Option<String> {
    let last = name.rsplit(['/', '\\']).next().unwrap_or("");
    let clean: String = last
        .chars()
        .map(|c| {
            if c.is_control() || ":*?\"<>|".contains(c) {
                '-'
            } else {
                c
            }
        })
        .take(150)
        .collect();
    let clean = clean.trim().trim_matches('.').trim();
    if clean.is_empty() {
        return None;
    }
    let has_end = end.is_empty()
        || clean
            .to_lowercase()
            .ends_with(&format!(".{}", end.to_lowercase()));
    Some(if has_end {
        clean.to_string()
    } else {
        format!("{clean}.{end}")
    })
}
