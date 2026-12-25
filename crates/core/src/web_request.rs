//! The **Web request** step (v1.2.0): read from or send to an API.
//!
//! Values of a run go into an address, a JSON body or a form with the right
//! escaping, so a title with a quote cannot break the request and a value
//! cannot change where it goes. A key is only sent to its own hosts
//! (`keys.rs`). `src/lib/web-request.ts` mirrors [`problems`], [`address`]
//! and [`json_body`]; `src/test/web-request.json` pins both.

use crate::prompt::{referenced_variables, render_prompt_strict};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashMap};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::Duration;

/// More than this is not kept: a step's result has a limit of its own.
const MAX_ANSWER: usize = 5_000_000;
const MAX_REDIRECTS: usize = 5;
/// How long a person has to unlock the credential store.
const UNLOCK_WAIT: Duration = Duration::from_secs(120);
/// Follow from the address and the content. Another `Host` could lead a key to
/// another site behind the same address.
const OWN_HEADERS: [&str; 5] = [
    "host",
    "content-length",
    "transfer-encoding",
    "connection",
    "upgrade",
];
/// The longest pause a service may ask for before another try.
const MAX_PAUSE: Duration = Duration::from_secs(120);

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Method {
    #[default]
    Get,
    Post,
    Put,
    Patch,
    Delete,
}

impl Method {
    pub fn name(self) -> &'static str {
        match self {
            Self::Get => "GET",
            Self::Post => "POST",
            Self::Put => "PUT",
            Self::Patch => "PATCH",
            Self::Delete => "DELETE",
        }
    }

    /// A second try cannot do the same thing twice.
    pub(crate) fn repeatable(self) -> bool {
        !matches!(self, Self::Post | Self::Patch)
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize)]
pub struct Pair {
    pub name: String,
    #[serde(default)]
    pub value: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", tag = "type")]
pub enum Body {
    Json { text: String },
    Form { fields: Vec<Pair> },
    Text { text: String },
}

/// How the request signs in with a saved key.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", tag = "type")]
pub enum Auth {
    /// `Authorization: Bearer <key>`
    Bearer { key: String },
    /// A header of its own, such as `X-Api-Key`. Some services want a word
    /// before the key, such as `Authorization: Bot <key>`.
    Header {
        key: String,
        name: String,
        #[serde(default, skip_serializing_if = "String::is_empty")]
        prefix: String,
    },
    /// A part of the address, such as `?api_key=`.
    Query { key: String, name: String },
    /// A user name, with the key as the password.
    Basic { key: String, user: String },
}

impl Auth {
    pub(crate) fn key_mut(&mut self) -> &mut String {
        match self {
            Self::Bearer { key }
            | Self::Header { key, .. }
            | Self::Query { key, .. }
            | Self::Basic { key, .. } => key,
        }
    }

    pub fn key(&self) -> &str {
        match self {
            Self::Bearer { key }
            | Self::Header { key, .. }
            | Self::Query { key, .. }
            | Self::Basic { key, .. } => key,
        }
    }
}

/// What a step keeps of the answer.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Keep {
    /// What a person reads: a page without its code, a feed as a list, and
    /// everything else as it is.
    #[default]
    Text,
    /// The same, with the address of each link.
    Links,
    /// The newest entries of a site: its feed as a list.
    Entries,
    Raw,
}

impl Keep {
    fn is_text(&self) -> bool {
        *self == Self::Text
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct WebRequest {
    pub method: Method,
    pub url: String,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub query: Vec<Pair>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub headers: Vec<Pair>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub body: Option<Body>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub auth: Option<Auth>,
    #[serde(skip_serializing_if = "Keep::is_text")]
    pub keep: Keep,
    /// The file of an e-invoice. It is checked before anything is sent, and
    /// the request says `{{invoice.xml}}` or another of its values.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub invoice: Option<String>,
    /// The action of a service that filled this in, so its form opens again.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub from: Option<ServiceAction>,
}

/// Names one action of `services.rs`. A run does not need it.
#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct ServiceAction {
    pub source: String,
    pub action: String,
    pub service: String,
    pub name: String,
    /// Labels of the fields that still need a value.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub missing: Vec<String>,
    /// What was typed in a field and does not fit yet, by field.
    #[serde(skip_serializing_if = "BTreeMap::is_empty")]
    pub unfinished: BTreeMap<String, String>,
}

/// Header names that are for keys. Mirrored in `web-request.ts`.
const KEY_HEADERS: [&str; 6] = [
    "authorization",
    "proxy-authorization",
    "x-api-key",
    "api-key",
    "apikey",
    "x-auth-token",
];

fn header_name(name: &str) -> bool {
    !name.is_empty()
        && name
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"!#$%&'*+-.^_`|~".contains(&b))
}

/// Whether an address is this computer or its own network.
pub fn nearby(ip: std::net::IpAddr) -> bool {
    match ip {
        std::net::IpAddr::V4(ip) => {
            let [a, b, ..] = ip.octets();
            let shared = a == 100 && (64..128).contains(&b);
            ip.is_loopback() || ip.is_private() || ip.is_link_local() || a == 0 || shared
        }
        std::net::IpAddr::V6(ip) => match ip.to_ipv4_mapped() {
            Some(ip) => nearby(ip.into()),
            None => {
                let first = ip.segments()[0];
                let unique = first & 0xfe00 == 0xfc00 || first & 0xffc0 == 0xfe80;
                ip.is_loopback() || ip.is_unspecified() || unique
            }
        },
    }
}

/// Whether the name of a host already says that it is this computer or its own
/// network.
pub fn names_own_network(host: &str) -> bool {
    let host = host.trim_matches(['[', ']']).trim_end_matches('.');
    host.eq_ignore_ascii_case("localhost")
        || [".localhost", ".local", ".internal", ".lan", ".home.arpa"]
            .iter()
            .any(|end| host.to_ascii_lowercase().ends_with(end))
        || host.parse().is_ok_and(nearby)
}

/// What is wrong with the settings. `true` marks a warning.
pub fn problems(request: &WebRequest) -> Vec<(bool, String)> {
    let mut found = Vec::new();
    let mut say = |text: &str| found.push((false, text.to_string()));
    let url = request.url.trim();
    let plain = url.to_ascii_lowercase();
    let missing = request.from.as_ref().map_or(&[][..], |from| &from.missing);
    for label in missing {
        say(&format!("Fill in '{label}'."));
    }
    if !missing.is_empty() {
        // The address is not complete yet.
    } else if url.is_empty() {
        say("Enter a web address.");
    } else if !url.starts_with("{{") {
        if !plain.starts_with("https://") && !plain.starts_with("http://") {
            say("The address must start with https:// or http://.");
        } else if plain
            .split_once("://")
            .is_none_or(|(_, rest)| rest.is_empty() || rest.starts_with(['/', '?', '#']))
        {
            say("The address has no host. Write one such as https://api.example.com/items.");
        }
    }
    let mut of_invoice: Vec<String> = (templates(request).into_iter())
        .flat_map(referenced_variables)
        .filter(|name| name.starts_with(OF_INVOICE))
        .collect();
    of_invoice.sort();
    of_invoice.dedup();
    let has_file = |path: &String| !path.trim().is_empty();
    if (request.invoice.is_some() || !of_invoice.is_empty())
        && !request.invoice.as_ref().is_some_and(has_file)
    {
        say("Choose the e-invoice to send.");
    }
    if request.invoice.is_some() && of_invoice.is_empty() {
        say("The request says nothing of the e-invoice. Put {{invoice.xml}} into its content, or leave the e-invoice out.");
    }
    for name in &of_invoice {
        if !crate::einvoice::SEND_VALUES.contains(&&name[OF_INVOICE.len()..]) {
            say(&format!("An e-invoice has no value '{name}'."));
        }
    }
    if request.query.iter().any(|pair| pair.name.trim().is_empty()) {
        say("Name each value that is added to the address.");
    }
    if request.headers.iter().any(|h| !header_name(h.name.trim())) {
        say("A header name has letters, digits and dashes, such as Accept-Language.");
    }
    let signs = match &request.auth {
        Some(Auth::Header { name, .. }) => Some(name.as_str()),
        _ => None,
    };
    let mut names = request.headers.iter().map(|h| h.name.as_str()).chain(signs);
    if let Some(name) = names.find(|name| {
        let name = name.trim().to_ascii_lowercase();
        OWN_HEADERS.contains(&name.as_str())
    }) {
        found.push((
            false,
            format!(
                "Leave out the header '{}'. Orchevia sets it from the address and the content.",
                name.trim()
            ),
        ));
    }
    let mut say = |text: &str| found.push((false, text.to_string()));
    if let Some(Body::Form { fields }) = &request.body {
        if fields.is_empty() || fields.iter().any(|field| field.name.trim().is_empty()) {
            say("Name each field of the form.");
        }
    }
    if request.method == Method::Get && request.body.is_some() {
        say("A GET request sends no content. Choose POST, PUT or PATCH.");
    }
    if request.method != Method::Get && request.keep == Keep::Entries {
        say("The newest entries of a site can only be read, not sent.");
    }
    if let Some(auth) = &request.auth {
        if auth.key().trim().is_empty() {
            say("Choose the saved key to sign in with.");
        }
        match auth {
            Auth::Header { name, .. } if !header_name(name.trim()) => {
                say("Name the header for the key, such as X-Api-Key.");
            }
            Auth::Query { name, .. } if name.trim().is_empty() => {
                say("Name the part of the address for the key, such as api_key.");
            }
            Auth::Basic { user, .. } if user.trim().is_empty() => {
                say("Enter the user name to sign in with.");
            }
            _ => {}
        }
    }
    for header in &request.headers {
        let name = header.name.trim().to_ascii_lowercase();
        if KEY_HEADERS.contains(&name.as_str()) && !header.value.trim().is_empty() {
            found.push((
                true,
                format!(
                    "'{}' usually holds a key. Save it as a key and choose it under Sign in, so it is not stored in the workflow.",
                    header.name.trim()
                ),
            ));
        }
    }
    found
}

/// Why a request cannot be tried from the editor of its step.
pub fn no_try(request: &WebRequest) -> Option<&'static str> {
    // Only a run checks the e-invoice, writes down that it went out, and
    // notices that it did before.
    request.invoice.as_ref().map(|_| {
        "An e-invoice is sent by a run only. Rehearse the workflow to see what would be sent."
    })
}

/// How the values of the e-invoice begin that a request sends.
const OF_INVOICE: &str = "invoice.";

/// Every text of a request that takes `{{…}}` values, without the path of its
/// e-invoice.
fn templates(request: &WebRequest) -> Vec<&str> {
    let mut all = vec![request.url.as_str()];
    all.extend(request.query.iter().map(|pair| pair.value.as_str()));
    all.extend(request.headers.iter().map(|pair| pair.value.as_str()));
    match &request.body {
        Some(Body::Json { text } | Body::Text { text }) => all.push(text),
        Some(Body::Form { fields }) => all.extend(fields.iter().map(|f| f.value.as_str())),
        None => {}
    }
    if let Some(Auth::Basic { user, .. }) = &request.auth {
        all.push(user);
    }
    all
}

pub fn referenced(request: &WebRequest) -> Vec<String> {
    let mut names: Vec<String> = templates(request)
        .into_iter()
        .chain(request.invoice.as_deref())
        .flat_map(referenced_variables)
        // `problems` looks at those.
        .filter(|name| !name.starts_with(OF_INVOICE))
        .collect();
    names.sort();
    names.dedup();
    names
}

// -- Putting values in -----------------------------------------------------------

/// Everything but letters, digits and `-_.~`, like `encodeURIComponent`.
pub(crate) fn percent(value: &str) -> String {
    let mut out = String::new();
    for byte in value.bytes() {
        if byte.is_ascii_alphanumeric() || b"-_.~".contains(&byte) {
            out.push(byte as char);
        } else {
            out.push_str(&format!("%{byte:02X}"));
        }
    }
    out
}

fn with(
    vars: &HashMap<String, String>,
    names: &[String],
    change: impl Fn(&str) -> String,
) -> HashMap<String, String> {
    names
        .iter()
        .filter_map(|name| vars.get(name).map(|value| (name.clone(), change(value))))
        .collect()
}

/// The address with its values. One inside is encoded, so a value never adds
/// a folder, a host or an option. Only an address that starts with a value
/// takes that one as it is: a link that a step before found.
pub fn address(request: &WebRequest, vars: &HashMap<String, String>) -> Result<String, String> {
    let url = request.url.trim();
    let (first, rest) = match url.starts_with("{{").then(|| url.find("}}")).flatten() {
        Some(end) => url.split_at(end + 2),
        None => ("", url),
    };
    let start = render_prompt_strict(first, vars)?;
    let names = referenced_variables(rest);
    let mut out = start.trim().to_string();
    // A missing value is reported by its name.
    out.push_str(&render_prompt_strict(rest, &with(vars, &names, percent))?);
    let plain = out.to_ascii_lowercase();
    if !plain.starts_with("https://") && !plain.starts_with("http://") {
        return Err("The address must start with https:// or http://.".into());
    }
    let mut parts = Vec::new();
    for pair in &request.query {
        let value = render_prompt_strict(&pair.value, vars)?;
        parts.push(format!("{}={}", percent(pair.name.trim()), percent(&value)));
    }
    if parts.is_empty() {
        return Ok(out);
    }
    let (page, anchor) = out.split_once('#').unwrap_or((&out, ""));
    let join = match page.split_once('?') {
        None => "?",
        Some((_, "")) => "",
        Some(_) => "&",
    };
    let anchor = if anchor.is_empty() {
        String::new()
    } else {
        format!("#{anchor}")
    };
    Ok(format!("{page}{join}{}{anchor}", parts.join("&")))
}

/// A JSON body with its values. Between quotes a value is text and gets
/// escaped. Outside of them JSON goes in as it is, and other text with quotes.
pub fn json_body(template: &str, vars: &HashMap<String, String>) -> Result<String, String> {
    let mut out = String::new();
    let mut quoted = false;
    let mut rest = template;
    while let Some(c) = rest.chars().next() {
        if rest.starts_with("\\{{") {
            out.push_str("{{");
            rest = rest.get(3..).unwrap_or("");
            continue;
        }
        if let Some(end) = rest.starts_with("{{").then(|| rest.find("}}")).flatten() {
            let (value, after) = rest.split_at(end + 2);
            if !referenced_variables(value).is_empty() {
                let value = render_prompt_strict(value, vars)?;
                let as_text = serde_json::to_string(&value).unwrap_or_default();
                if quoted {
                    out.push_str(as_text.get(1..as_text.len() - 1).unwrap_or(""));
                } else if serde_json::from_str::<serde::de::IgnoredAny>(&value).is_ok() {
                    out.push_str(value.trim());
                } else {
                    out.push_str(&as_text);
                }
                rest = after;
                continue;
            }
        }
        let mut length = c.len_utf8();
        if c == '\\' && quoted {
            // The character after a backslash never ends a text.
            length += rest.chars().nth(1).map_or(0, char::len_utf8);
        } else if c == '"' {
            quoted = !quoted;
        }
        let (piece, after) = rest.split_at(length);
        out.push_str(piece);
        rest = after;
    }
    serde_json::from_str::<serde::de::IgnoredAny>(&out)
        .map_err(|error| format!("The content is not valid JSON: {error}."))?;
    Ok(out)
}

// -- Sending ---------------------------------------------------------------------

/// What came back.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Answer {
    pub status: u16,
    pub content_type: String,
    pub text: String,
    /// The answer was longer than what is kept.
    pub cut: bool,
    /// What a person should know about the text.
    pub note: Option<&'static str>,
    /// Where it came from in the end. It can hold a key.
    #[serde(skip)]
    pub address: reqwest::Url,
    /// The service only named another page, and this is that page. It says
    /// nothing about what became of the request.
    #[serde(skip)]
    pub is_another_page: bool,
    pub tries: u32,
}

const NEEDS_BROWSER: &str = "This page has hardly any text of its own: it builds its content in a browser. An AI step with a browser can read such a page.";

#[derive(Debug)]
pub struct Failed {
    pub message: String,
    pub answer: Option<Box<Answer>>,
    pub cancelled: bool,
    /// Whether the service has the request all the same.
    pub arrived: Arrived,
    pub(crate) again: bool,
    pause: Option<Duration>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum Arrived {
    /// It was not reached, or it refused.
    #[default]
    No,
    Maybe,
    /// It said yes, and something went wrong after that.
    Yes,
}

/// A body that a person approved word for word, instead of the one that the
/// step would fill in.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Said {
    Text(String),
    /// The values of a form, in its order.
    Values(Vec<String>),
}

impl From<String> for Failed {
    fn from(message: String) -> Self {
        Self {
            message,
            answer: None,
            cancelled: false,
            arrived: Arrived::No,
            again: false,
            pause: None,
        }
    }
}

struct Ready {
    url: reqwest::Url,
    headers: reqwest::header::HeaderMap,
    body: Option<Vec<u8>>,
    signed: bool,
    /// Go on to the address that the service names instead.
    follow: bool,
    secrets: Vec<String>,
}

/// A request that another part of Orchevia made ready, such as an action of an
/// app. Its secrets never show up in an answer or a message.
pub(crate) struct Prepared {
    pub method: Method,
    pub url: reqwest::Url,
    pub headers: reqwest::header::HeaderMap,
    pub body: Option<Vec<u8>>,
    /// It carries what opens an account, so it goes to no other address.
    pub signed: bool,
    pub follow: bool,
    pub typed: bool,
}

/// Send it once. Any status is an answer.
pub(crate) async fn send_prepared(
    request: Prepared,
    timeout: Duration,
    most: usize,
) -> Result<Fetched, Failed> {
    if request.signed && request.url.scheme() != "https" && !is_this_computer(&request.url) {
        return Err(
            "A key is only sent to an address that starts with https://."
                .to_string()
                .into(),
        );
    }
    let reach = Reach {
        typed: request.typed,
        only_reads: false,
        only_here: false,
    };
    let guard = Guard::new(&request.url, reach);
    let ready = Ready {
        url: request.url,
        headers: request.headers,
        body: request.body,
        signed: request.signed,
        follow: request.follow,
        secrets: Vec::new(),
    };
    fetch(&ready, &guard, request.method, timeout, most).await
}

pub(crate) fn is_this_computer(url: &reqwest::Url) -> bool {
    let host = url.host_str().unwrap_or_default();
    let bare = host.trim_start_matches('[').trim_end_matches(']');
    host == "localhost"
        || host.ends_with(".localhost")
        || bare
            .parse::<std::net::IpAddr>()
            .is_ok_and(|ip| ip.is_loopback())
}

/// The kind of a content, and its text with the values in it.
fn content(body: &Body, vars: &HashMap<String, String>) -> Result<(&'static str, String), String> {
    Ok(match body {
        Body::Json { text } => ("application/json", json_body(text, vars)?),
        Body::Text { text } => (
            "text/plain; charset=utf-8",
            render_prompt_strict(text, vars)?,
        ),
        Body::Form { fields } => {
            let mut parts = Vec::new();
            for field in fields {
                let value = render_prompt_strict(&field.value, vars)?;
                parts.push(format!(
                    "{}={}",
                    percent(field.name.trim()),
                    percent(&value)
                ));
            }
            ("application/x-www-form-urlencoded", parts.join("&"))
        }
    })
}

/// Where a request would go and what it would send, for a person to read. The
/// key of the request is neither read nor shown.
pub(crate) fn preview(
    request: &WebRequest,
    vars: &HashMap<String, String>,
) -> Result<(String, String), String> {
    if let Some((_, problem)) = problems(request).into_iter().find(|(warning, _)| !warning) {
        return Err(problem);
    }
    let text = match &request.body {
        None => String::new(),
        Some(Body::Form { fields }) => {
            let mut lines = Vec::new();
            for field in fields {
                let value = render_prompt_strict(&field.value, vars)?;
                lines.push(format!("{}: {value}", field.name.trim()));
            }
            lines.join("\n")
        }
        Some(body) => content(body, vars)?.1,
    };
    Ok((address(request, vars)?, text))
}

fn prepare(
    request: &WebRequest,
    vars: &HashMap<String, String>,
    said: Option<&Said>,
) -> Result<Ready, String> {
    use reqwest::header::{HeaderMap, HeaderName, HeaderValue, AUTHORIZATION, CONTENT_TYPE};
    if let Some((_, problem)) = problems(request).into_iter().find(|(warning, _)| !warning) {
        return Err(problem);
    }
    let address = address(request, vars)?;
    let mut url = reqwest::Url::parse(&address)
        .map_err(|_| "The address is not valid. Check the values in it.".to_string())?;
    if !url.username().is_empty() || url.password().is_some() {
        return Err("Leave the user name and password out of the address. Use Sign in.".into());
    }
    url.set_fragment(None);
    let header = |text: &str| {
        HeaderValue::from_str(text.trim())
            .map_err(|_| "A header value must be one line of plain text.".to_string())
    };
    let named = |name: &str| {
        HeaderName::from_bytes(name.trim().as_bytes())
            .map_err(|_| format!("'{name}' is not a header name."))
    };
    let mut headers = HeaderMap::new();
    for pair in &request.headers {
        let value = render_prompt_strict(&pair.value, vars)?;
        headers.insert(named(&pair.name)?, header(&value)?);
    }
    let body = match &request.body {
        None => None,
        Some(body) => {
            let (kind, text) = match (body, said) {
                (Body::Json { .. }, Some(Said::Text(text))) => ("application/json", text.clone()),
                (Body::Text { .. }, Some(Said::Text(text))) => {
                    ("text/plain; charset=utf-8", text.clone())
                }
                (Body::Form { fields }, Some(Said::Values(values))) => {
                    let pairs = fields.iter().zip(values);
                    let parts: Vec<String> = pairs
                        .map(|(field, value)| {
                            format!("{}={}", percent(field.name.trim()), percent(value))
                        })
                        .collect();
                    ("application/x-www-form-urlencoded", parts.join("&"))
                }
                _ => content(body, vars)?,
            };
            headers
                .entry(CONTENT_TYPE)
                .or_insert(HeaderValue::from_static(kind));
            Some(text.into_bytes())
        }
    };
    let mut secrets = Vec::new();
    if let Some(auth) = &request.auth {
        let name = auth.key().trim();
        let key = crate::keys::read(name)?;
        let host = url.host_str().unwrap_or_default().to_string();
        if !crate::keys::may_go_to(&key.hosts, &host) {
            return Err(format!(
                "The key '{name}' may not go to {host}. Add this address to the key in Settings under Keys if you trust it."
            ));
        }
        if url.scheme() != "https" && !is_this_computer(&url) {
            return Err("A key is only sent to an address that starts with https://.".into());
        }
        let hidden = |mut value: HeaderValue| {
            value.set_sensitive(true);
            value
        };
        match auth {
            Auth::Bearer { .. } => {
                let value = header(&format!("Bearer {}", key.value))?;
                headers.insert(AUTHORIZATION, hidden(value));
            }
            Auth::Header { name, prefix, .. } => {
                let value = format!("{} {}", prefix.trim(), key.value);
                headers.insert(named(name)?, hidden(header(value.trim())?));
            }
            Auth::Query { name, .. } => {
                url.query_pairs_mut().append_pair(name.trim(), &key.value);
            }
            Auth::Basic { user, .. } => {
                let user = render_prompt_strict(user, vars)?;
                let pair = base64(format!("{}:{}", user.trim(), key.value).as_bytes());
                headers.insert(AUTHORIZATION, hidden(header(&format!("Basic {pair}"))?));
                secrets.push(pair);
            }
        }
        secrets.push(key.value);
    }
    Ok(Ready {
        url,
        headers,
        body,
        signed: request.auth.is_some(),
        follow: true,
        secrets,
    })
}

pub(crate) fn base64(bytes: &[u8]) -> String {
    const LETTERS: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::new();
    for chunk in bytes.chunks(3) {
        let word = chunk
            .iter()
            .chain([&0, &0])
            .take(3)
            .fold(0u32, |word, byte| word << 8 | u32::from(*byte));
        for place in 0..4 {
            if place > chunk.len() {
                out.push('=');
            } else {
                let index = (word >> (18 - 6 * place)) & 63;
                out.push(LETTERS.get(index as usize).map_or('=', |b| *b as char));
            }
        }
    }
    out
}

/// The other way round, in either alphabet, with or without its end. `None`:
/// it is something else.
pub(crate) fn from_base64(text: &str) -> Option<Vec<u8>> {
    let mut out = Vec::new();
    let (mut word, mut bits) = (0u32, 0);
    for byte in text.trim_end_matches('=').bytes() {
        let value = match byte {
            b'A'..=b'Z' => byte - b'A',
            b'a'..=b'z' => byte - b'a' + 26,
            b'0'..=b'9' => byte - b'0' + 52,
            b'-' | b'+' => 62,
            b'_' | b'/' => 63,
            _ => return None,
        };
        word = (word << 6) | u32::from(value);
        bits += 6;
        if bits >= 8 {
            bits -= 8;
            out.push(u8::try_from((word >> bits) & 0xff).ok()?);
        }
    }
    Some(out)
}

/// Only the person sends a request into their own network. A site of others,
/// its feed or a redirect cannot lead there.
struct Guard {
    /// The host that the person entered; `None` when a text of others chose it.
    typed: Option<String>,
    /// A rehearsal goes to no address that names an action.
    only_reads: bool,
    acted: AtomicBool,
    /// Nothing may leave this computer.
    only_here: bool,
    left: AtomicBool,
    /// The person's host is in their own network itself.
    own: AtomicBool,
    stopped: AtomicBool,
}

impl Guard {
    fn new(url: &reqwest::Url, reach: Reach) -> Arc<Self> {
        let host = url.host_str().unwrap_or_default().to_string();
        Arc::new(Self {
            own: AtomicBool::new(reach.typed && names_own_network(&host)),
            typed: reach.typed.then_some(host),
            only_reads: reach.only_reads,
            acted: AtomicBool::new(false),
            only_here: reach.only_here,
            left: AtomicBool::new(false),
            stopped: AtomicBool::new(false),
        })
    }

    fn allows(&self, url: &reqwest::Url) -> bool {
        if self.only_reads && crate::rehearsal::acts(url.as_str()) {
            self.acted.store(true, Ordering::SeqCst);
            return false;
        }
        if self.only_here && !is_this_computer(url) {
            self.left.store(true, Ordering::SeqCst);
            return false;
        }
        let host = url.host_str().unwrap_or_default();
        let fine = self.typed.as_deref() == Some(host)
            || self.own.load(Ordering::SeqCst)
            || !names_own_network(host);
        if !fine {
            self.stopped.store(true, Ordering::SeqCst);
        }
        fine
    }

    fn problem(&self, host: &str) -> String {
        if self.acted.load(Ordering::SeqCst) {
            return format!("{host} led to an address that may do something. A rehearsal only reads, so it stopped there.");
        }
        if self.left.load(Ordering::SeqCst) {
            return format!("{host} led to an address outside this computer, and nothing of this workflow may leave it. So it stopped there.");
        }
        format!("{host} led into your own network, so nothing was read there. Enter that address yourself if you trust it.")
    }
}

/// Finds the addresses of a host for [`Guard`]: a public name can also mean a
/// computer in the own network.
struct Finder(Arc<Guard>);

impl reqwest::dns::Resolve for Finder {
    fn resolve(&self, name: reqwest::dns::Name) -> reqwest::dns::Resolving {
        let guard = Arc::clone(&self.0);
        Box::pin(async move {
            let found: Vec<std::net::SocketAddr> =
                tokio::net::lookup_host((name.as_str(), 0)).await?.collect();
            if found.iter().any(|at| nearby(at.ip())) {
                if guard.typed.as_deref() == Some(name.as_str()) {
                    guard.own.store(true, Ordering::SeqCst);
                } else if !guard.own.load(Ordering::SeqCst) {
                    guard.stopped.store(true, Ordering::SeqCst);
                    return Err("This address is in the own network.".into());
                }
            }
            Ok(Box::new(found.into_iter()) as reqwest::dns::Addrs)
        })
    }
}

/// Follows a redirect, but never to plain `http`, never into the own network
/// of the person, and never with a key to another host or port. `moved` tells
/// that the first address was reached, and `reads` that from there on a page is
/// only read, whatever the request was before.
fn redirects(
    url: &reqwest::Url,
    with_key: bool,
    moved: Arc<AtomicBool>,
    reads: Arc<AtomicBool>,
    guard: Arc<Guard>,
) -> reqwest::redirect::Policy {
    let (origin, scheme) = (url.origin(), url.scheme().to_string());
    reqwest::redirect::Policy::custom(move |attempt| {
        moved.store(true, Ordering::SeqCst);
        // Only 307 and 308 send the same request on.
        if matches!(attempt.status().as_u16(), 301..=303) {
            reads.store(true, Ordering::SeqCst);
        }
        let next = attempt.url();
        let weaker = scheme == "https" && next.scheme() != "https";
        let elsewhere = with_key && next.origin() != origin;
        if weaker || elsewhere || !guard.allows(next) {
            attempt.error("The service sent the request on to another address.")
        } else if attempt.previous().len() > MAX_REDIRECTS {
            attempt.error("The service sent the request on too many times.")
        } else {
            attempt.follow()
        }
    })
}

/// The links of a page start from its address, so a key in it would end up in
/// each of them.
fn without_secrets(url: &reqwest::Url, secrets: &[String]) -> reqwest::Url {
    let mut url = url.clone();
    let (kept, all): (Vec<_>, usize) = {
        let pairs: Vec<(String, String)> = url.query_pairs().into_owned().collect();
        let count = pairs.len();
        let safe = pairs.into_iter().filter(|(_, v)| !secrets.contains(v));
        (safe.collect(), count)
    };
    if kept.len() < all {
        url.set_query(None);
        if !kept.is_empty() {
            url.query_pairs_mut().extend_pairs(kept);
        }
    }
    url
}

/// What went wrong, without the address: it can hold a key.
fn explain(error: &reqwest::Error, host: &str) -> String {
    if error.is_redirect() {
        return format!(
            "{host} sent the request on to another address. Enter that address in the step if you trust it."
        );
    }
    if error.is_timeout() {
        return format!("{host} did not answer in time.");
    }
    if error.is_connect() {
        return format!("{host} cannot be reached. Check the address and the internet connection.");
    }
    format!("The connection to {host} broke off.")
}

/// What a service sent back, before anybody reads it.
pub(crate) struct Fetched {
    pub status: reqwest::StatusCode,
    pub headers: reqwest::header::HeaderMap,
    pub bytes: Vec<u8>,
    /// There was more than anybody asked for.
    pub cut: bool,
    address: reqwest::Url,
    pub arrived: Arrived,
    moved: bool,
    is_another_page: bool,
}

impl Fetched {
    pub fn header(&self, name: &str) -> Option<&str> {
        self.headers.get(name)?.to_str().ok()
    }

    /// How long the service asks to wait.
    pub fn pause(&self) -> Option<Duration> {
        let text = self.header("retry-after")?;
        text.trim().parse().ok().map(Duration::from_secs)
    }
}

/// One request and everything that comes back, up to `most` bytes.
async fn fetch(
    ready: &Ready,
    guard: &Arc<Guard>,
    method: Method,
    timeout: Duration,
    most: usize,
) -> Result<Fetched, Failed> {
    let host = ready.url.host_str().unwrap_or_default().to_string();
    if !guard.allows(&ready.url) {
        return Err(guard.problem(&host).into());
    }
    let moved = Arc::new(AtomicBool::new(false));
    let reads = Arc::new(AtomicBool::new(false));
    // Somebody may have typed the key into the header instead of choosing it.
    let is_key = |name: &reqwest::header::HeaderName| KEY_HEADERS.contains(&name.as_str());
    let with_key = ready.signed || ready.headers.keys().any(is_key);
    let follow = if ready.follow {
        redirects(
            &ready.url,
            with_key,
            Arc::clone(&moved),
            Arc::clone(&reads),
            Arc::clone(guard),
        )
    } else {
        reqwest::redirect::Policy::none()
    };
    let mut client = reqwest::Client::builder();
    if guard.only_here {
        // A proxy would be another computer.
        client = client.no_proxy();
    }
    let client = client
        .timeout(timeout)
        .connect_timeout(Duration::from_secs(20).min(timeout))
        .redirect(follow)
        .dns_resolver(Arc::new(Finder(Arc::clone(guard))))
        // The address of a request can hold a key.
        .referer(false)
        .user_agent(concat!("Orchevia/", env!("CARGO_PKG_VERSION")))
        .build()
        .map_err(|_| "The request could not be prepared.".to_string())?;
    let kind = match method {
        Method::Get => reqwest::Method::GET,
        Method::Post => reqwest::Method::POST,
        Method::Put => reqwest::Method::PUT,
        Method::Patch => reqwest::Method::PATCH,
        Method::Delete => reqwest::Method::DELETE,
    };
    let mut call = client
        .request(kind, ready.url.clone())
        .headers(ready.headers.clone());
    if let Some(body) = &ready.body {
        call = call.body(body.clone());
    }
    // The first service already has a request that was sent on, and what comes
    // after that says nothing about it. Reading changes nothing anywhere.
    let handed_on = || moved.load(Ordering::SeqCst) && method != Method::Get;
    let mut response = call.send().await.map_err(|error| {
        let stopped = [&guard.stopped, &guard.acted, &guard.left];
        if stopped.iter().any(|one| one.load(Ordering::SeqCst)) {
            return Failed {
                arrived: if handed_on() {
                    Arrived::Maybe
                } else {
                    Arrived::No
                },
                ..Failed::from(guard.problem(&host))
            };
        }
        Failed {
            // After a redirect the first service already has the request.
            again: (error.is_connect() && !moved.load(Ordering::SeqCst))
                || (method.repeatable() && !error.is_redirect()),
            arrived: if error.is_connect() && !moved.load(Ordering::SeqCst) {
                Arrived::No
            } else {
                Arrived::Maybe
            },
            ..Failed::from(explain(&error, &host))
        }
    })?;
    let status = response.status();
    let is_another_page = reads.load(Ordering::SeqCst) && method != Method::Get;
    // The service has it, and its answer says what became of it.
    let arrived = if status.is_success() && !is_another_page {
        Arrived::Yes
    } else if status.is_client_error() && status.as_u16() != 408 && !handed_on() {
        Arrived::No
    } else {
        Arrived::Maybe
    };
    let headers = response.headers().clone();
    let address = response.url().clone();
    let mut bytes = Vec::new();
    let mut cut = false;
    while let Some(chunk) = response.chunk().await.map_err(|error| Failed {
        again: method.repeatable(),
        arrived,
        ..Failed::from(explain(&error, &host))
    })? {
        let room = most - bytes.len();
        bytes.extend_from_slice(chunk.get(..room.min(chunk.len())).unwrap_or(&chunk));
        if chunk.len() > room {
            cut = true;
            break;
        }
    }
    Ok(Fetched {
        status,
        headers,
        bytes,
        cut,
        address,
        arrived,
        moved: moved.load(Ordering::SeqCst),
        is_another_page,
    })
}

async fn once(
    ready: &Ready,
    guard: &Arc<Guard>,
    method: Method,
    timeout: Duration,
) -> Result<Answer, Failed> {
    let host = ready.url.host_str().unwrap_or_default().to_string();
    let fetched = fetch(ready, guard, method, timeout, MAX_ANSWER).await?;
    let content_type = fetched.header("content-type").unwrap_or_default();
    let content_type = crate::keys::hide(content_type, &ready.secrets);
    let pause = fetched.pause();
    let Fetched {
        status,
        bytes,
        cut,
        address,
        arrived,
        moved,
        is_another_page,
        ..
    } = fetched;
    if bytes.contains(&0) {
        return Err(Failed {
            arrived,
            ..Failed::from(format!(
                "{host} answered with a file ({}), not with text.",
                if content_type.is_empty() {
                    "unknown type"
                } else {
                    &content_type
                }
            ))
        });
    }
    let text = crate::web_text::decode(&bytes, &content_type);
    let answer = Answer {
        status: status.as_u16(),
        content_type,
        text: crate::keys::hide(&text, &ready.secrets),
        cut,
        note: None,
        address: without_secrets(&address, &ready.secrets),
        is_another_page,
        tries: 1,
    };
    if status.is_success() {
        return Ok(answer);
    }
    let reason = status.canonical_reason().unwrap_or("");
    let short: String = answer.text.trim().chars().take(300).collect();
    let mut message = format!("{host} answered {} {reason}", status.as_u16());
    message = message.trim_end().to_string();
    if matches!(status.as_u16(), 401 | 403) && !ready.signed {
        message.push_str(". It may need a key: choose one under Sign in");
    }
    if short.is_empty() {
        message.push('.');
    } else {
        message.push_str(&format!(": {short}"));
    }
    // `429` says that nothing was done. After `503` that is only likely.
    let busy = matches!(status.as_u16(), 429 | 503);
    Err(Failed {
        message,
        answer: Some(Box::new(answer)),
        cancelled: false,
        arrived,
        // The page after a redirect says it only for itself.
        again: (status.as_u16() == 429 && !moved)
            || (method.repeatable() && matches!(status.as_u16(), 500 | 502..=504)),
        pause: pause.filter(|_| busy),
    })
}

/// The answer as the step keeps it, or the feed to read instead of a page.
fn shape(keep: Keep, mut answer: Answer) -> Result<Answer, Result<reqwest::Url, String>> {
    if keep == Keep::Raw {
        return Ok(answer);
    }
    if crate::web_text::is_feed(&answer.text) {
        let entries = crate::web_text::feed(&answer.text);
        answer.text = serde_json::to_string_pretty(&entries).unwrap_or_default();
        answer.cut = false;
        return Ok(answer);
    }
    let page = crate::web_text::is_page(&answer.content_type, &answer.text);
    if keep == Keep::Entries {
        let feed = page
            .then(|| crate::web_text::feed_address(&answer.text, &answer.address))
            .flatten();
        return Err(feed.ok_or_else(|| {
            "This site names no list of its newest entries. Enter the address of its feed (RSS), or read the page instead.".into()
        }));
    }
    if page {
        let links = (keep == Keep::Links).then_some(&answer.address);
        let text = crate::web_text::page(&answer.text, links);
        if text.trim().len() < 200 && answer.text.len() > 5_000 {
            answer.note = Some(NEEDS_BROWSER);
        }
        answer.text = text;
    }
    Ok(answer)
}

/// Wait for `work`, unless the run is cancelled first.
pub(crate) async fn unless_cancelled<T>(
    flag: &Arc<AtomicBool>,
    work: impl std::future::Future<Output = T>,
) -> Option<T> {
    let mut work = std::pin::pin!(work);
    loop {
        if flag.load(Ordering::SeqCst) {
            return None;
        }
        if let Ok(done) = tokio::time::timeout(Duration::from_millis(50), &mut work).await {
            return Some(done);
        }
    }
}

/// Where a request may lead.
#[derive(Debug, Clone, Copy, Default)]
pub struct Reach {
    /// The person entered the host, not a text of others.
    pub typed: bool,
    /// It must not do anything there, as in a rehearsal.
    pub only_reads: bool,
    /// Only an address on this computer, also after a redirect.
    pub only_here: bool,
}

/// Send a request, with up to `tries` tries when another one can help.
#[allow(clippy::too_many_arguments)]
pub async fn send(
    request: &WebRequest,
    vars: &HashMap<String, String>,
    timeout: Duration,
    tries: u32,
    wait: impl Fn(u32) -> Duration,
    flag: &Arc<AtomicBool>,
    reach: Reach,
    said: Option<&Said>,
) -> Result<Answer, Failed> {
    let cancelled = || Failed {
        cancelled: true,
        ..Failed::from("Cancelled by user.".to_string())
    };
    // The credential store can wait for the person to unlock it.
    let mut ready = {
        let (request, vars, said) = (request.clone(), vars.clone(), said.cloned());
        let work = tokio::task::spawn_blocking(move || prepare(&request, &vars, said.as_ref()));
        unless_cancelled(flag, tokio::time::timeout(UNLOCK_WAIT.max(timeout), work))
            .await
            .ok_or_else(cancelled)?
            .map_err(|_| crate::keys::NO_ANSWER.to_string())?
            .map_err(|_| "The request could not be prepared.".to_string())??
    };
    let guard = Guard::new(&ready.url, reach);
    let mut attempt = 1;
    let mut feed_found = false;
    loop {
        let result = unless_cancelled(flag, once(&ready, &guard, request.method, timeout))
            .await
            .ok_or_else(|| Failed {
                arrived: Arrived::Maybe,
                ..cancelled()
            })?;
        let mut failed =
            match result {
                Ok(answer) => match shape(request.keep, answer) {
                    Ok(answer) => {
                        return Ok(Answer {
                            tries: attempt,
                            // A page can write a key in a way that only shows now.
                            text: crate::keys::hide(&answer.text, &ready.secrets),
                            ..answer
                        });
                    }
                    // The page itself was read, and a page that names itself as
                    // its feed would go around in circles.
                    Err(Ok(feed)) if !ready.signed && feed != ready.url && !feed_found => {
                        feed_found = true;
                        ready.url = feed;
                        continue;
                    }
                    Err(Ok(_)) => return Err(Failed {
                        arrived: Arrived::Yes,
                        ..Failed::from(
                            "The feed of this site cannot be read. Enter its address in the step."
                                .to_string(),
                        )
                    }),
                    Err(Err(problem)) => {
                        return Err(Failed {
                            arrived: Arrived::Yes,
                            ..Failed::from(problem)
                        })
                    }
                },
                Err(failed) => failed,
            };
        let pause = failed.pause.unwrap_or_default().max(wait(attempt));
        if !failed.again || attempt >= tries || pause > MAX_PAUSE {
            if let Some(answer) = &mut failed.answer {
                answer.tries = attempt;
            }
            return Err(failed);
        }
        unless_cancelled(flag, tokio::time::sleep(pause))
            .await
            .ok_or_else(cancelled)?;
        attempt += 1;
    }
}

#[cfg(test)]
mod tests;
