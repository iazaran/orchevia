//! Online services by name (v1.2.0). Thousands of services publish a
//! description of what they can do (OpenAPI). This reads one and turns every
//! action into a short form, so a person can choose "Create a task" instead
//! of writing a request.
//!
//! Three sources: short descriptions that come with the app (free services
//! without a key, and well-known ones that publish none), descriptions that a
//! service publishes itself, and the public directory APIs.guru (CC0), which
//! is larger and older. Nothing is contacted before a person searches.

use crate::web_request::Method;
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use sha2::{Digest, Sha256};
use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::time::Duration;

#[cfg(test)]
mod tests;

const DIRECTORY: &str = "https://api.apis.guru/v2/list.json";
/// Starts the source of a description that comes with the app.
const INSIDE: &str = "orchevia:";
const EVERYDAY: &str = include_str!("services/everyday.json");
const READY: &str = include_str!("services/ready.json");
const KNOWN: &str = include_str!("services/known.json");

/// GitHub's own description has 15 MB.
const MAX_DOWNLOAD: usize = 40_000_000;
const FRESH: Duration = Duration::from_secs(7 * 24 * 3600);
const MAX_ACTIONS: usize = 5000;
const MAX_FIELDS: usize = 50;
const MAX_DEPTH: usize = 3;
const SHOWN_SERVICES: usize = 40;
const SHOWN_ACTIONS: usize = 60;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Origin {
    /// Comes with the app and needs no key.
    Everyday,
    /// Published by the service itself.
    Service,
    /// From the public directory.
    Directory,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ServiceInfo {
    pub name: String,
    #[serde(default)]
    pub about: String,
    /// Address of the description.
    pub source: String,
    pub origin: Origin,
    /// Day of the last change in the directory.
    #[serde(default)]
    pub updated: String,
}

/// How a service signs in, in the words of `web_request::Auth`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SignIn {
    /// `bearer`, `header`, `query` or `basic`.
    #[serde(rename = "type")]
    pub kind: String,
    #[serde(default)]
    pub name: String,
    /// The word before the key in a header.
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub prefix: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Place {
    /// A part of the address of the service itself, such as an account name.
    Server,
    Path,
    Query,
    Header,
    Body,
    Form,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum FieldKind {
    Text,
    Number,
    YesNo,
    /// Texts, one for each line.
    List,
    /// Numbers, one for each line.
    Numbers,
    /// JSON that is too nested for a form.
    Json,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Field {
    pub place: Place,
    /// Names from the outside in; only a body has more than one.
    pub path: Vec<String>,
    pub label: String,
    pub kind: FieldKind,
    pub required: bool,
    #[serde(default)]
    pub help: String,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub choices: Vec<String>,
    /// Shown in the empty field; a JSON field starts with it.
    #[serde(default)]
    pub example: String,
    /// What a field that is needed starts with.
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub preset: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Action {
    pub id: String,
    pub name: String,
    pub group: String,
    pub method: Method,
    pub path: String,
    #[serde(default)]
    pub about: String,
    #[serde(default)]
    pub fields: Vec<Field>,
    /// Why the form cannot do everything, in plain words.
    #[serde(default)]
    pub note: Option<String>,
}

/// One description, reduced to what a form needs. Kept in the cache.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Service {
    pub name: String,
    pub about: String,
    pub source: String,
    /// `https://api.example.com/v2`, or empty when only the person knows it.
    pub base: String,
    pub sign_in: Option<SignIn>,
    /// Where a person finds the key.
    #[serde(default)]
    pub key_help: String,
    /// Parts of the base address.
    #[serde(default)]
    pub server: Vec<Field>,
    pub actions: Vec<Action>,
}

/// What the interface lists: no fields, they come with one action.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ActionInfo {
    pub id: String,
    pub name: String,
    pub group: String,
    pub about: String,
    pub sends: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Found {
    pub service: Service,
    pub actions: Vec<ActionInfo>,
    /// How many match in all.
    pub total: usize,
}

/// What Orchevia knows better than the description of a service.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Known {
    name: String,
    about: String,
    source: String,
    #[serde(default)]
    base: Option<String>,
    #[serde(default)]
    sign_in: Option<SignIn>,
    #[serde(default)]
    key_help: String,
}

fn known() -> Vec<Known> {
    serde_json::from_str(KNOWN).unwrap_or_default()
}

/// The descriptions that come with the app. The free ones come first.
fn own() -> Vec<Value> {
    [EVERYDAY, READY]
        .iter()
        .flat_map(|list| serde_json::from_str::<Vec<Value>>(list).unwrap_or_default())
        .collect()
}

/// The free services, one action in each line, for an AI that drafts.
pub fn free_actions() -> String {
    let list = serde_json::from_str::<Vec<Value>>(EVERYDAY).unwrap_or_default();
    let mut out = String::new();
    for service in list.iter().filter_map(|item| read_service(item, "").ok()) {
        for action in &service.actions {
            let query = action
                .fields
                .iter()
                .filter(|field| field.place == Place::Query)
                .map(|field| format!("{}={}", field.path.join("."), field.example));
            out.push_str(&format!(
                "    {}: {}{}?{}\n",
                action.name,
                service.base,
                action.path,
                query.collect::<Vec<_>>().join("&")
            ));
        }
    }
    out
}

fn inside(description: &Value) -> String {
    format!("{INSIDE}{}", text(&description["info"]["x-id"]))
}

// -- Finding a service -------------------------------------------------------

/// Services whose name or description has every word. The best matches first:
/// free ones and those of the service itself before the directory.
pub async fn find(folder: &Path, query: &str) -> Result<Vec<ServiceInfo>, String> {
    let mut own = own()
        .iter()
        .map(|item| ServiceInfo {
            name: text(&item["info"]["title"]),
            about: text(&item["info"]["description"]),
            source: inside(item),
            origin: if item["security"].is_array() {
                Origin::Service
            } else {
                Origin::Everyday
            },
            updated: String::new(),
        })
        .chain(known().into_iter().map(|item| ServiceInfo {
            name: item.name,
            about: item.about,
            source: item.source,
            origin: Origin::Service,
            updated: String::new(),
        }))
        .collect::<Vec<_>>();
    own.sort_by_key(|item| (item.origin != Origin::Everyday, item.name.to_lowercase()));
    let words = words_of(query);
    if words.is_empty() {
        return Ok(own);
    }
    let near = best(own.iter(), &words);
    let far = match directory(folder).await {
        Ok(all) => best(all.iter(), &words),
        // Without a connection the ones that come with the app still work.
        Err(_) if !near.is_empty() => vec![],
        Err(error) => return Err(error),
    };
    let names: HashSet<String> = near.iter().map(|s| s.name.to_lowercase()).collect();
    Ok(near
        .into_iter()
        .chain(
            far.into_iter()
                .filter(|service| !names.contains(&service.name.to_lowercase())),
        )
        .take(SHOWN_SERVICES)
        .collect())
}

fn words_of(query: &str) -> Vec<String> {
    query
        .to_lowercase()
        .split_whitespace()
        .map(str::to_string)
        .collect()
}

/// Lower is better; none when a word is missing.
fn rank(name: &str, more: &str, words: &[String]) -> Option<usize> {
    let (name, more) = (name.to_lowercase(), more.to_lowercase());
    let mut score = 0;
    for word in words {
        score += if name == *word {
            0
        } else if name.starts_with(word.as_str()) {
            1
        } else if name
            .split(|c: char| !c.is_alphanumeric())
            .any(|part| part.starts_with(word.as_str()))
        {
            2
        } else if name.contains(word.as_str()) {
            3
        } else if more.contains(word.as_str()) {
            6
        } else {
            return None;
        };
    }
    Some(score)
}

fn best<'a>(all: impl Iterator<Item = &'a ServiceInfo>, words: &[String]) -> Vec<ServiceInfo> {
    let mut found: Vec<_> = all
        .filter_map(|s| rank(&s.name, &format!("{} {}", s.about, s.source), words).map(|r| (r, s)))
        .collect();
    found.sort_by_key(|(score, service)| (*score, service.name.len()));
    found.into_iter().map(|(_, s)| s.clone()).collect()
}

async fn directory(folder: &Path) -> Result<Vec<ServiceInfo>, String> {
    let file = folder.join("directory.json");
    let read =
        || -> Option<Vec<ServiceInfo>> { serde_json::from_slice(&std::fs::read(&file).ok()?).ok() };
    if is_fresh(&file) {
        if let Some(kept) = read() {
            return Ok(kept);
        }
    }
    let list = match download(DIRECTORY).await {
        Ok((raw, _)) => slim(&raw)?,
        // An old list is better than none.
        Err(error) => return read().ok_or(error),
    };
    keep(&file, &list);
    Ok(list)
}

fn slim(raw: &str) -> Result<Vec<ServiceInfo>, String> {
    let all: Map<String, Value> =
        serde_json::from_str(raw).map_err(|_| "The directory of services cannot be read.")?;
    let list = all.iter().filter_map(|(id, item)| {
        let version = &item["versions"][item["preferred"].as_str()?];
        let info = &version["info"];
        let title = text(&info["title"]);
        // `twilio.com:api` names the company better than "Twilio - Api" does.
        let company = id.split(':').next().unwrap_or(id);
        Some(ServiceInfo {
            name: if title.is_empty() {
                company.to_string()
            } else {
                shorten(&title, 80)
            },
            about: shorten(
                &format!("{company}. {}", plain(&text(&info["description"]))),
                160,
            ),
            source: version["swaggerUrl"].as_str()?.to_string(),
            origin: Origin::Directory,
            updated: text(&version["updated"]).chars().take(10).collect(),
        })
    });
    Ok(list.collect())
}

// -- Keeping what was read ---------------------------------------------------

fn is_fresh(file: &Path) -> bool {
    std::fs::metadata(file)
        .and_then(|about| about.modified())
        .is_ok_and(|at| at.elapsed().unwrap_or_default() < FRESH)
}

/// A cache only: failing to write it costs the next search a download.
fn keep<T: Serialize>(file: &Path, value: &T) {
    let write = || -> std::io::Result<()> {
        if let Some(folder) = file.parent() {
            std::fs::create_dir_all(folder)?;
        }
        let part = file.with_extension("part");
        std::fs::write(&part, serde_json::to_vec(value)?)?;
        std::fs::rename(&part, file)
    };
    if let Err(error) = write() {
        eprintln!("Could not keep a service description: {error}");
    }
}

/// Descriptions no one opened for a month go.
fn clean(folder: &Path) {
    let Ok(files) = std::fs::read_dir(folder) else {
        return;
    };
    for file in files.flatten() {
        let old = file
            .metadata()
            .and_then(|about| about.modified())
            .is_ok_and(|at| at.elapsed().unwrap_or_default() > FRESH * 4);
        if old && file.path().extension().is_some_and(|kind| kind == "json") {
            let _ = std::fs::remove_file(file.path());
        }
    }
}

fn cached(folder: &Path, source: &str) -> PathBuf {
    let name = Sha256::digest(source.as_bytes());
    let short: String = name.iter().take(16).map(|b| format!("{b:02x}")).collect();
    folder.join(format!("{short}.json"))
}

async fn download(address: &str) -> Result<(String, String), String> {
    let url = reqwest::Url::parse(address)
        .ok()
        .filter(|url| matches!(url.scheme(), "https" | "http") && url.has_host())
        .ok_or("Enter a full web address, starting with https://.")?;
    let host = url.host_str().unwrap_or_default().to_string();
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(90))
        .connect_timeout(Duration::from_secs(15))
        .user_agent(concat!("Orchevia/", env!("CARGO_PKG_VERSION")))
        .build()
        .map_err(|_| "The request could not be prepared.")?;
    let gone =
        |_| format!("{host} cannot be reached. Check the address and the internet connection.");
    let mut response = client.get(url).send().await.map_err(gone)?;
    if !response.status().is_success() {
        return Err(format!("{host} answered {}.", response.status().as_u16()));
    }
    let address = response.url().to_string();
    let mut bytes = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(gone)? {
        if bytes.len() + chunk.len() > MAX_DOWNLOAD {
            return Err("This description is too large to read.".into());
        }
        bytes.extend_from_slice(&chunk);
    }
    Ok((String::from_utf8_lossy(&bytes).into_owned(), address))
}

// -- One service -------------------------------------------------------------

/// The service behind a description, from the cache when it is fresh.
async fn open(folder: &Path, source: &str) -> Result<Service, String> {
    if source.starts_with(INSIDE) {
        let own = own();
        let item = own.iter().find(|item| inside(item) == source);
        return read_service(item.ok_or("This service is not known.")?, source);
    }
    let file = cached(folder, source);
    let kept = || -> Option<Service> { serde_json::from_slice(&std::fs::read(&file).ok()?).ok() };
    if is_fresh(&file) {
        if let Some(service) = kept() {
            return Ok(service);
        }
    }
    let read = match description(source).await {
        Ok((value, address)) => {
            let mut service = read_service(&value, &address)?;
            service.source = source.to_string();
            if let Some(better) = known().into_iter().find(|item| item.source == source) {
                improve(&mut service, better);
            }
            service
        }
        Err(error) => return kept().ok_or(error),
    };
    clean(folder);
    keep(&file, &read);
    Ok(read)
}

fn improve(service: &mut Service, known: Known) {
    service.name = known.name;
    service.about = known.about;
    service.key_help = known.key_help;
    if let Some(sign_in) = known.sign_in {
        service.sign_in = (sign_in.kind != "none").then_some(sign_in);
    }
    if let Some(base) = known.base {
        let parts = base_fields(&base, &Value::Null);
        service.base = base;
        service.server = parts;
    }
}

/// The description at an address, or the one that a page there leads to.
async fn description(source: &str) -> Result<(Value, String), String> {
    let (raw, address) = download(source).await?;
    if let Some(value) = parse(&raw) {
        return Ok((value, address));
    }
    const NONE: &str = "No service description was found at this address. Search the help pages of the service for “OpenAPI” or “Swagger” and paste that address.";
    let base = reqwest::Url::parse(&address).map_err(|_| NONE)?;
    for link in links(&raw, &base) {
        if let Ok((raw, address)) = download(link.as_str()).await {
            if let Some(value) = parse(&raw) {
                return Ok((value, address));
            }
        }
    }
    Err(NONE.into())
}

/// Where a page, or the website it is on, usually keeps its description.
fn links(page: &str, base: &reqwest::Url) -> Vec<reqwest::Url> {
    const USUAL: [&str; 6] = [
        "/openapi.json",
        "/swagger.json",
        "/openapi.yaml",
        "/v3/api-docs",
        "/swagger/v1/swagger.json",
        "/api/openapi.json",
    ];
    let written = regex::Regex::new(
        r#"["'(=\s]([^"'()<>\s=]*(?:openapi|swagger|api-docs)[^"'()<>\s=]*\.(?:json|ya?ml))"#,
    )
    .map(|found| {
        found
            .captures_iter(page)
            .filter_map(|c| c.get(1).map(|m| m.as_str().to_string()))
            .take(4)
            .collect::<Vec<_>>()
    })
    .unwrap_or_default();
    let mut seen = HashSet::new();
    written
        .into_iter()
        .chain(USUAL.map(str::to_string))
        .filter_map(|link| base.join(&link).ok())
        // The page may name other websites, not other networks.
        .filter(|url| url.scheme() == base.scheme())
        .filter(|url| seen.insert(url.to_string()))
        .collect()
}

fn parse(raw: &str) -> Option<Value> {
    let raw = raw.trim_start_matches('\u{feff}').trim_start();
    let value: Value = if raw.starts_with('{') {
        serde_json::from_str(raw).ok()?
    } else if raw.starts_with('<') {
        return None;
    } else {
        serde_saphyr::from_str::<Yaml>(raw).ok()?.0
    };
    let described = value["openapi"].is_string() || value["swagger"].is_string();
    (described && value["paths"].is_object()).then_some(value)
}

/// YAML as JSON. A number may be too large for JSON, and the answers of an
/// action are named by numbers.
struct Yaml(Value);

impl<'de> Deserialize<'de> for Yaml {
    fn deserialize<D: serde::Deserializer<'de>>(from: D) -> Result<Self, D::Error> {
        from.deserialize_any(YamlReader).map(Self)
    }
}

struct YamlReader;

impl<'de> serde::de::Visitor<'de> for YamlReader {
    type Value = Value;

    fn expecting(&self, to: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        to.write_str("a value")
    }
    fn visit_bool<E>(self, value: bool) -> Result<Value, E> {
        Ok(value.into())
    }
    fn visit_i64<E>(self, value: i64) -> Result<Value, E> {
        Ok(value.into())
    }
    fn visit_u64<E>(self, value: u64) -> Result<Value, E> {
        Ok(value.into())
    }
    fn visit_i128<E>(self, value: i128) -> Result<Value, E> {
        Ok((value as f64).into())
    }
    fn visit_u128<E>(self, value: u128) -> Result<Value, E> {
        Ok((value as f64).into())
    }
    fn visit_f64<E>(self, value: f64) -> Result<Value, E> {
        Ok(value.into())
    }
    fn visit_str<E>(self, value: &str) -> Result<Value, E> {
        Ok(value.into())
    }
    fn visit_unit<E>(self) -> Result<Value, E> {
        Ok(Value::Null)
    }
    fn visit_none<E>(self) -> Result<Value, E> {
        Ok(Value::Null)
    }
    fn visit_some<D: serde::Deserializer<'de>>(self, from: D) -> Result<Value, D::Error> {
        Yaml::deserialize(from).map(|yaml| yaml.0)
    }
    fn visit_seq<A: serde::de::SeqAccess<'de>>(self, mut list: A) -> Result<Value, A::Error> {
        let mut out = Vec::new();
        while let Some(Yaml(item)) = list.next_element()? {
            out.push(item);
        }
        Ok(out.into())
    }
    fn visit_map<A: serde::de::MapAccess<'de>>(self, mut map: A) -> Result<Value, A::Error> {
        let mut out = Map::new();
        while let Some((Yaml(name), Yaml(value))) = map.next_entry()? {
            let name = name
                .as_str()
                .map_or_else(|| name.to_string(), str::to_string);
            out.insert(name, value);
        }
        Ok(out.into())
    }
}

/// What a service can do: the actions with every word, at most 60.
pub async fn look(folder: &Path, source: &str, query: &str) -> Result<Found, String> {
    let mut service = open(folder, source).await?;
    let words = words_of(query);
    let mut found: Vec<(usize, usize, &Action)> = service
        .actions
        .iter()
        .enumerate()
        .filter_map(|(at, action)| {
            let more = format!("{} {} {}", action.group, action.about, action.path);
            rank(&action.name, &more, &words).map(|score| (score, at, action))
        })
        .collect();
    found.sort_by_key(|(score, at, _)| (*score, *at));
    let total = found.len();
    let actions = found
        .into_iter()
        .take(SHOWN_ACTIONS)
        .map(|(_, _, action)| ActionInfo {
            id: action.id.clone(),
            name: action.name.clone(),
            group: action.group.clone(),
            about: action.about.clone(),
            sends: action.method != Method::Get,
        })
        .collect();
    service.actions = vec![];
    Ok(Found {
        service,
        actions,
        total,
    })
}

/// The form of one action, with the service it belongs to.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ActionForm {
    pub service: Service,
    pub action: Action,
}

pub async fn action(folder: &Path, source: &str, id: &str) -> Result<ActionForm, String> {
    let mut service = open(folder, source).await?;
    let action = std::mem::take(&mut service.actions)
        .into_iter()
        .find(|action| action.id == id)
        .ok_or("The service no longer describes this action. Choose another one.")?;
    Ok(ActionForm { service, action })
}

// -- Reading a description ---------------------------------------------------

fn text(value: &Value) -> String {
    value.as_str().unwrap_or_default().trim().to_string()
}

fn shorten(text: &str, most: usize) -> String {
    if text.chars().count() <= most {
        return text.to_string();
    }
    let short: String = text.chars().take(most - 1).collect();
    let end = short.rfind(' ').filter(|at| *at > most / 2);
    format!("{}…", short[..end.unwrap_or(short.len())].trim_end())
}

/// Descriptions are written in Markdown or HTML; a form shows one plain line.
fn plain(raw: &str) -> String {
    let mut out = String::new();
    let mut tag = false;
    // `[label](address)` keeps its label.
    let mut skip = false;
    let mut before = ' ';
    for c in raw.chars() {
        match c {
            '<' => tag = true,
            '>' if tag => tag = false,
            '(' if before == ']' => skip = true,
            ')' if skip => skip = false,
            '[' | ']' | '*' | '`' | '#' | '\\' => {}
            _ if tag || skip => {}
            _ if c.is_whitespace() => {
                if !out.ends_with(' ') {
                    out.push(' ');
                }
            }
            _ => out.push(c),
        }
        before = c;
    }
    out.trim().to_string()
}

/// `due_date` and `dueDate` read as "Due date".
fn label(name: &str) -> String {
    let mut out = String::new();
    let mut last = ' ';
    for c in name.trim_end_matches("[]").chars() {
        if matches!(c, '_' | '-' | '.' | '[' | ']') {
            if !out.ends_with(' ') {
                out.push(' ');
            }
        } else if c.is_uppercase() && last.is_lowercase() {
            out.push(' ');
            out.extend(c.to_lowercase());
        } else {
            out.push(c);
        }
        last = c;
    }
    let mut letters = out.trim().chars();
    letters.next().map_or_else(String::new, |first| {
        first.to_uppercase().collect::<String>() + letters.as_str()
    })
}

struct Reader<'a> {
    root: &'a Value,
}

impl<'a> Reader<'a> {
    /// Follows `$ref` inside the description. A loop ends after a few steps.
    fn at(&self, mut value: &'a Value) -> &'a Value {
        for _ in 0..8 {
            let Some(reference) = value["$ref"].as_str() else {
                return value;
            };
            let Some(found) = reference
                .strip_prefix('#')
                .and_then(|pointer| self.root.pointer(&decoded(pointer)))
            else {
                return &Value::Null;
            };
            value = found;
        }
        &Value::Null
    }

    /// One schema with its `allOf` parts put together and one choice made.
    fn shape(&self, value: &'a Value, depth: usize) -> Shape<'a> {
        let value = self.at(value);
        let mut shape = Shape {
            help: plain(&text(&value["description"])),
            read_only: value["readOnly"] == true,
            kind: kind_of(value),
            ..Shape::default()
        };
        if let Some(fields) = value["properties"].as_object() {
            shape
                .fields
                .extend(fields.iter().map(|(k, v)| (k.as_str(), v)));
        }
        let names = value["required"].as_array().into_iter().flatten();
        shape.required.extend(names.filter_map(Value::as_str));
        let values = value["enum"].as_array().into_iter().flatten();
        shape.choices.extend(values.filter_map(as_choice));
        shape.example = [&value["example"], &value["default"], &value["examples"][0]]
            .into_iter()
            .find(|v| !v.is_null());
        shape.items = value.get("items");
        if depth < 6 {
            for part in value["allOf"].as_array().into_iter().flatten() {
                shape.add(self.shape(part, depth + 1));
            }
            // Any of the choices is right, so the first one that says something.
            for name in ["oneOf", "anyOf"] {
                let choice = value[name].as_array().into_iter().flatten();
                let one = choice
                    .map(|part| self.shape(part, depth + 1))
                    .find(|part| part.kind != Some("null"));
                if let Some(one) = one {
                    shape.add(one);
                }
            }
        }
        if shape.kind.is_none() && !shape.fields.is_empty() {
            shape.kind = Some("object");
        }
        shape
    }

    /// An example value, for data that a form cannot show.
    fn sample(&self, value: &'a Value, depth: usize) -> Value {
        let shape = self.shape(value, 0);
        if let Some(example) = shape.example {
            return example.clone();
        }
        if let Some(choice) = shape.choices.first() {
            return Value::String(choice.clone());
        }
        match shape.kind {
            Some("object") if depth < 4 => {
                let needed = shape
                    .fields
                    .iter()
                    .filter(|(name, _)| shape.required.contains(name))
                    .collect::<Vec<_>>();
                let chosen = if needed.is_empty() {
                    shape.fields.iter().take(3).collect()
                } else {
                    needed
                };
                Value::Object(
                    chosen
                        .into_iter()
                        .take(12)
                        .map(|(name, field)| (name.to_string(), self.sample(field, depth + 1)))
                        .collect(),
                )
            }
            Some("object") => Value::Object(Map::new()),
            Some("array") => Value::Array(
                shape
                    .items
                    .filter(|_| depth < 4)
                    .map(|items| self.sample(items, depth + 1))
                    .into_iter()
                    .collect(),
            ),
            Some("integer" | "number") => Value::from(0),
            Some("boolean") => Value::Bool(false),
            _ => Value::String(String::new()),
        }
    }

    /// The field of one value that is not flattened further.
    fn field(&self, place: Place, path: Vec<String>, value: &'a Value, required: bool) -> Field {
        let shape = self.shape(value, 0);
        let name = path.last().map_or("", String::as_str);
        let kind = match shape.kind {
            Some("integer" | "number") => FieldKind::Number,
            Some("boolean") => FieldKind::YesNo,
            Some("array") => {
                let of = shape.items.map(|items| self.shape(items, 0).kind);
                match of {
                    Some(Some("string") | None) => FieldKind::List,
                    Some(Some("integer" | "number")) => FieldKind::Numbers,
                    _ => FieldKind::Json,
                }
            }
            Some("object") => FieldKind::Json,
            _ => FieldKind::Text,
        };
        let first = |value: &Value| match value {
            Value::String(text) => text.clone(),
            Value::Bool(_) | Value::Number(_) => value.to_string(),
            _ => String::new(),
        };
        let only = shape.choices.first().filter(|_| shape.choices.len() == 1);
        let preset = match &self.at(value)["default"] {
            _ if !required || kind == FieldKind::Json => String::new(),
            Value::Null => only.cloned().unwrap_or_default(),
            given => first(given),
        };
        let example = if kind == FieldKind::Json {
            serde_json::to_string_pretty(&self.sample(value, 0)).unwrap_or_default()
        } else {
            shape.example.map_or_else(String::new, |v| match v {
                Value::String(text) => shorten(text, 80),
                Value::Array(_) | Value::Object(_) | Value::Null => String::new(),
                other => other.to_string(),
            })
        };
        Field {
            place,
            label: label(name),
            path,
            kind,
            required,
            help: shorten(&shape.help, 200),
            choices: if kind == FieldKind::Text && shape.choices.len() <= 60 {
                shape.choices
            } else {
                vec![]
            },
            // `{{apiVersion}}` is a placeholder of other tools, and would be
            // a variable here.
            example: if example.len() > 4000 || example.contains("{{") {
                String::new()
            } else {
                example
            },
            preset,
        }
    }

    /// The fields of a body: objects inside it are shown as their own fields.
    fn body(
        &self,
        place: Place,
        value: &'a Value,
        path: &[String],
        needed: bool,
        out: &mut Vec<Field>,
    ) {
        let shape = self.shape(value, 0);
        for (name, field) in &shape.fields {
            let inner = self.shape(field, 0);
            if inner.read_only {
                continue;
            }
            let required = needed && shape.required.contains(name);
            let mut path = path.to_vec();
            path.push((*name).to_string());
            let open = inner.kind == Some("object") && !inner.fields.is_empty();
            if place == Place::Body && open && path.len() < MAX_DEPTH {
                self.body(place, field, &path, required, out);
            } else {
                out.push(self.field(place, path, field, required));
            }
        }
    }
}

#[derive(Default)]
struct Shape<'a> {
    kind: Option<&'static str>,
    fields: Vec<(&'a str, &'a Value)>,
    required: HashSet<&'a str>,
    choices: Vec<String>,
    items: Option<&'a Value>,
    example: Option<&'a Value>,
    help: String,
    read_only: bool,
}

impl<'a> Shape<'a> {
    fn add(&mut self, other: Shape<'a>) {
        for (name, field) in other.fields {
            if !self.fields.iter().any(|(known, _)| *known == name) {
                self.fields.push((name, field));
            }
        }
        self.required.extend(other.required);
        self.kind = self.kind.or(other.kind);
        self.items = self.items.or(other.items);
        self.example = self.example.or(other.example);
        if self.choices.is_empty() {
            self.choices = other.choices;
        }
        if self.help.is_empty() {
            self.help = other.help;
        }
    }
}

/// `type` is a name, or a list with `null` since OpenAPI 3.1.
fn kind_of(value: &Value) -> Option<&'static str> {
    let known = |name: &str| {
        [
            "object", "array", "string", "integer", "number", "boolean", "null",
        ]
        .into_iter()
        .find(|kind| *kind == name)
    };
    match &value["type"] {
        Value::String(name) => known(name),
        Value::Array(names) => names
            .iter()
            .filter_map(Value::as_str)
            .find(|name| *name != "null")
            .and_then(known),
        _ => None,
    }
}

fn as_choice(value: &Value) -> Option<String> {
    match value {
        Value::String(text) if !text.is_empty() => Some(text.clone()),
        Value::Number(number) => Some(number.to_string()),
        _ => None,
    }
}

/// A JSON pointer in a `$ref` may be percent-encoded.
fn decoded(pointer: &str) -> String {
    let mut bytes = Vec::new();
    let mut rest = pointer.as_bytes();
    while let Some((&first, after)) = rest.split_first() {
        let code = after
            .get(..2)
            .filter(|_| first == b'%')
            .and_then(|hex| std::str::from_utf8(hex).ok())
            .and_then(|hex| u8::from_str_radix(hex, 16).ok());
        bytes.push(code.unwrap_or(first));
        rest = if code.is_some() {
            after.get(2..).unwrap_or(&[])
        } else {
            after
        };
    }
    String::from_utf8_lossy(&bytes).into_owned()
}

fn read_service(root: &Value, address: &str) -> Result<Service, String> {
    let reader = Reader { root };
    let old = root["swagger"].is_string();
    let (base, server) = base_of(root, address, old);
    let sign_in = sign_in(&reader, old);
    let mut actions = Vec::new();
    for (path, item) in root["paths"].as_object().into_iter().flatten() {
        let item = reader.at(item);
        for (name, method) in [
            ("get", Method::Get),
            ("post", Method::Post),
            ("put", Method::Put),
            ("patch", Method::Patch),
            ("delete", Method::Delete),
        ] {
            let about = &item[name];
            if !about.is_object() || about["deprecated"] == true || actions.len() >= MAX_ACTIONS {
                continue;
            }
            actions.push(read_action(&reader, path, method, item, about, old));
        }
    }
    if actions.is_empty() {
        return Err("This description lists nothing that a step can do.".into());
    }
    let info = &root["info"];
    Ok(Service {
        name: shorten(&text(&info["title"]), 80),
        about: shorten(&plain(&text(&info["description"])), 300),
        source: address.to_string(),
        base,
        server,
        sign_in,
        key_help: text(&info["x-key-help"]),
        actions,
    })
}

/// The address every action starts with, and the parts a person fills in.
fn base_of(root: &Value, address: &str, old: bool) -> (String, Vec<Field>) {
    let here = reqwest::Url::parse(address).ok();
    if old {
        let host = text(&root["host"]);
        let scheme = root["schemes"]
            .as_array()
            .and_then(|all| {
                let plain = all.iter().all(|s| s != "https");
                plain.then(|| all.first().map(text)).flatten()
            })
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| "https".into());
        let base = if host.is_empty() {
            here.map(|url| url.origin().ascii_serialization())
                .unwrap_or_default()
        } else {
            format!("{scheme}://{host}")
        };
        let path = text(&root["basePath"]);
        return finish(format!("{base}{path}"), &Value::Null);
    }
    let servers = root["servers"].as_array().map_or(&[][..], Vec::as_slice);
    // A test server is no place for real work.
    let server = servers
        .iter()
        .find(|s| {
            let url = text(&s["url"]).to_lowercase();
            url.starts_with("https")
                && !["sandbox", "staging", "localhost"]
                    .iter()
                    .any(|w| url.contains(w))
        })
        .or(servers.first())
        .unwrap_or(&Value::Null);
    let written = text(&server["url"]);
    let base = if written.contains("://") {
        written
    } else {
        // Relative to where the description is, which is the service itself
        // unless it was published on a code host.
        here.filter(|url| {
            !matches!(
                url.host_str(),
                Some("raw.githubusercontent.com" | "api.apis.guru" | "github.com")
            )
        })
        .map(|url| format!("{}{written}", url.origin().ascii_serialization()))
        .unwrap_or_default()
    };
    finish(base, &server["variables"])
}

fn finish(base: String, variables: &Value) -> (String, Vec<Field>) {
    let base = base.trim_end_matches('/').to_string();
    let fields = base_fields(&base, variables);
    (base, fields)
}

/// `{name}` parts of the base address.
fn base_fields(base: &str, variables: &Value) -> Vec<Field> {
    let mut fields = Vec::new();
    let mut rest = base;
    while let Some((_, after)) = rest.split_once('{') {
        let Some((name, after)) = after.split_once('}') else {
            break;
        };
        rest = after;
        let about = &variables[name];
        let choices = about["enum"].as_array().into_iter().flatten();
        fields.push(Field {
            place: Place::Server,
            path: vec![name.to_string()],
            label: label(name),
            kind: FieldKind::Text,
            required: true,
            help: shorten(&plain(&text(&about["description"])), 200),
            choices: choices.filter_map(as_choice).collect(),
            example: String::new(),
            preset: text(&about["default"]),
        });
    }
    fields
}

/// The first way to sign in that one key can do.
fn sign_in(reader: &Reader<'_>, old: bool) -> Option<SignIn> {
    let root = reader.root;
    let schemes = if old {
        &root["securityDefinitions"]
    } else {
        &root["components"]["securitySchemes"]
    };
    let of = |name: &str| -> Option<SignIn> {
        let scheme = reader.at(&schemes[name]);
        let kind = |kind: &str, name: String| {
            Some(SignIn {
                kind: kind.into(),
                name,
                prefix: text(&scheme["x-prefix"]),
            })
        };
        match scheme["type"].as_str()? {
            "http" if text(&scheme["scheme"]).eq_ignore_ascii_case("basic") => {
                kind("basic", String::new())
            }
            "basic" => kind("basic", String::new()),
            // An access token of the service works as OAuth does.
            "http" | "oauth2" | "openIdConnect" => kind("bearer", String::new()),
            "apiKey" => match scheme["in"].as_str()? {
                place @ ("header" | "query") => {
                    let name = text(&scheme["name"]);
                    // `User-Agent` is asked for by a few services and is no key.
                    (!name.eq_ignore_ascii_case("user-agent"))
                        .then(|| kind(place, name))
                        .flatten()
                }
                _ => None,
            },
            _ => None,
        }
    };
    let asked = root["security"].as_array().into_iter().flatten();
    let names: Vec<&String> = asked
        .filter_map(Value::as_object)
        .filter(|one| one.len() == 1)
        .flat_map(|one| one.keys())
        .chain(schemes.as_object().into_iter().flat_map(|all| all.keys()))
        .collect();
    let found: Vec<SignIn> = names.iter().filter_map(|name| of(name)).collect();
    // A key a person can copy comes before OAuth.
    let simple = names
        .iter()
        .find(|name| {
            let kind = reader.at(&schemes[name.as_str()])["type"].as_str();
            !matches!(kind, Some("oauth2" | "openIdConnect"))
        })
        .and_then(|name| of(name));
    simple.or_else(|| found.into_iter().next())
}

fn read_action(
    reader: &Reader<'_>,
    path: &str,
    method: Method,
    item: &Value,
    about: &Value,
    old: bool,
) -> Action {
    let mut fields: Vec<Field> = Vec::new();
    let mut note = None;
    let own = about["parameters"].as_array().into_iter().flatten();
    let shared = item["parameters"].as_array().into_iter().flatten();
    let mut seen = HashSet::new();
    let mut wrapped = None;
    for parameter in own.chain(shared) {
        let parameter = reader.at(parameter);
        let name = text(&parameter["name"]);
        let place = match parameter["in"].as_str() {
            Some("path") => Place::Path,
            Some("query") => Place::Query,
            Some("header") => Place::Header,
            Some("formData") => Place::Form,
            Some("body") => {
                wrapped = Some(&parameter["schema"]);
                continue;
            }
            _ => continue,
        };
        // Orchevia sets these by itself.
        let lower = name.to_lowercase();
        let ours = place == Place::Header
            && ["accept", "content-type", "authorization", "user-agent"].contains(&lower.as_str());
        if name.is_empty() || ours || !seen.insert((place, name.clone())) {
            continue;
        }
        // Swagger 2 writes the type next to the name.
        let schema = parameter.get("schema").unwrap_or(parameter);
        let required = parameter["required"] == true || place == Place::Path;
        let mut field = reader.field(place, vec![name], schema, required);
        let help = plain(&text(&parameter["description"]));
        if !help.is_empty() {
            field.help = shorten(&help, 200);
        }
        if let Some(example) = parameter["example"].as_str() {
            field.example = shorten(example, 80);
        }
        if parameter["type"] == "file" {
            note = Some(NO_FILES.to_string());
            continue;
        }
        fields.push(field);
    }
    let request = reader.at(&about["requestBody"]);
    let content = |kind: &str| {
        request["content"].as_object().and_then(|all| {
            all.iter()
                .find(|(name, _)| name.starts_with(kind))
                .map(|(_, about)| &about["schema"])
        })
    };
    let (place, schema) = if old {
        (Place::Body, wrapped)
    } else if let Some(schema) =
        content("application/json").or_else(|| content("application/vnd.api+json"))
    {
        (Place::Body, Some(schema))
    } else if let Some(schema) = content("application/x-www-form-urlencoded") {
        (Place::Form, Some(schema))
    } else {
        if request["content"].is_object() {
            note = Some(NO_FILES.to_string());
        }
        (Place::Body, None)
    };
    if let (Some(schema), true) = (schema, method != Method::Get) {
        let needed = old || request["required"] == true || request["required"].is_null();
        let before = fields.len();
        reader.body(place, schema, &[], needed, &mut fields);
        if fields.len() == before {
            // A list, or data of any shape: one field holds all of it.
            let mut whole = reader.field(place, vec![], schema, needed);
            whole.kind = FieldKind::Json;
            whole.label = "Content".into();
            if whole.example.is_empty() {
                whole.example = "{}".into();
            }
            whole.choices = vec![];
            fields.push(whole);
        }
    }
    // What is needed comes first, each part in the order of the service.
    fields.sort_by_key(|field| !field.required);
    fields.truncate(MAX_FIELDS.max(fields.iter().filter(|field| field.required).count()));
    let summary = plain(&text(&about["summary"]));
    let long = plain(&text(&about["description"]));
    let id = text(&about["operationId"]);
    let name = if !summary.is_empty() {
        summary
    } else if !long.is_empty() && long.len() <= 80 {
        long.clone()
    } else if !id.is_empty() {
        label(&id)
    } else {
        format!("{} {path}", method.name())
    };
    Action {
        id: format!("{} {path}", method.name()),
        name: shorten(name.trim_end_matches('.'), 100),
        group: shorten(
            &about["tags"][0].as_str().map_or_else(String::new, label),
            60,
        ),
        method,
        path: path.to_string(),
        about: shorten(&long, 200),
        fields,
        note,
    }
}

const NO_FILES: &str =
    "This action takes a file, which a web step cannot send. Use an app (MCP) or a command for it.";
