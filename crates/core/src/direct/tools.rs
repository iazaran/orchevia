//! What an AI service may do in a step: files in the folder of the step, web
//! pages, and the apps that a person chose. There is no way to run a command.
//!
//! The names and inputs are those of Claude Code, so a run shows the work of
//! every AI in the same way.

use super::shade::Shade;
use super::wire::{Media, Output, Protocol, Tool};
use super::FileAccess;
use crate::mcp::{McpServerConfig, Session};
use crate::private_mode::Veil;
use serde_json::{json, Value};
use std::collections::BTreeMap;
use std::fs::{File, OpenOptions};
use std::io::{Read, Seek, Write};
use std::path::{Component, Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex, PoisonError};
use std::time::Duration;

/// The longest text one tool gives back.
const MAX_TEXT: usize = 60_000;
const MAX_FILE: u64 = 5_000_000;
const MAX_MEDIA: u64 = 20_000_000;
const MAX_ALL_MEDIA: u64 = 40_000_000;
const MAX_PAGE: usize = 5_000_000;
const MAX_LINES: usize = 2000;
const MAX_FOUND: usize = 300;
const MAX_VISITED: usize = 50_000;
/// Services take up to 128, and a model chooses badly among more.
const MAX_TOOLS: usize = 128;
const MAX_NAME: usize = 64;
const START_APP: Duration = Duration::from_secs(120);
const CALL_APP: Duration = Duration::from_secs(300);
/// Folders with nothing a person wrote.
const SKIPPED: [&str; 6] = [
    ".git",
    "node_modules",
    "target",
    ".venv",
    "__pycache__",
    ".cache",
];

/// Files that hold keys. No step sends them to a service.
pub(crate) fn is_private(path: &Path) -> bool {
    path.components().any(|part| {
        let Component::Normal(name) = part else {
            return false;
        };
        let name = name.to_string_lossy().to_ascii_lowercase();
        let example = [".example", ".sample", ".template", ".dist"]
            .iter()
            .any(|end| name.ends_with(end));
        matches!(
            name.as_str(),
            ".git"
                | ".ssh"
                | ".aws"
                | ".gnupg"
                | ".kube"
                | ".netrc"
                | "_netrc"
                | ".npmrc"
                | ".pypirc"
                | ".git-credentials"
                | ".pgpass"
                | ".htpasswd"
                | "credentials"
                | "credentials.json"
        ) || name.starts_with("id_rsa")
            || name.starts_with("id_ed25519")
            || name.starts_with("id_ecdsa")
            || ((name == ".env" || name.starts_with(".env.") || name.ends_with(".env")) && !example)
            || [".pem", ".key", ".p12", ".pfx", ".keystore", ".jks", ".kdbx"]
                .iter()
                .any(|end| name.ends_with(end))
    })
}

/// The apps of a step while it runs. Each one stays open between two calls.
struct App {
    name: String,
    /// The only tools that the person chose. `None`: all of them.
    only: Option<Vec<String>>,
    session: Mutex<Session>,
}

impl App {
    fn may_use(&self, tool: &str) -> bool {
        (self.only.as_ref()).is_none_or(|only| only.iter().any(|one| one == tool))
    }
}

struct AppTool {
    /// The name that the service sees.
    name: String,
    app: usize,
    tool: String,
}

/// The folder of the step and what may be done in it.
#[derive(Clone)]
struct Files {
    /// Without links in it. Nothing outside of it is read or changed.
    folder: PathBuf,
    access: FileAccess,
    protocol: Protocol,
    /// The step was stopped: nothing is changed any more.
    stop: Arc<AtomicBool>,
    /// The size of the pictures and documents that the model saw. Each one is
    /// sent again with every later question.
    media: Arc<AtomicU64>,
    /// Private values are hidden from the model.
    shade: Option<Shade>,
    /// What the person chose for this run, without links: to read only.
    chosen: Vec<PathBuf>,
}

pub struct Toolbox {
    stop: Arc<AtomicBool>,
    files: Option<Files>,
    web: Option<crate::services::Pages>,
    apps: Vec<Arc<App>>,
    app_tools: Vec<AppTool>,
    pub list: Vec<Tool>,
    veil: Option<Veil>,
}

type Answer = Result<Output, String>;

fn text(text: impl Into<String>) -> Answer {
    Ok(Output {
        text: text.into(),
        ..Output::default()
    })
}

impl Toolbox {
    pub fn new(
        folder: Option<PathBuf>,
        files: FileAccess,
        web: Option<crate::services::Pages>,
        protocol: Protocol,
        stop: &Arc<AtomicBool>,
    ) -> Self {
        let files = folder
            .filter(|_| files != FileAccess::None)
            .map(|folder| Files {
                folder,
                access: files,
                protocol,
                stop: Arc::clone(stop),
                media: Arc::default(),
                shade: None,
                chosen: Vec::new(),
            });
        let mut toolbox = Self {
            stop: Arc::clone(stop),
            files,
            web,
            apps: Vec::new(),
            app_tools: Vec::new(),
            list: Vec::new(),
            veil: None,
        };
        toolbox.list = toolbox.own_tools();
        toolbox
    }

    /// Hide private values in everything that the tools answer. Pictures and
    /// PDF files stay closed: nothing can be hidden in them.
    pub fn hide(&mut self, veil: &Veil) {
        self.veil = Some(veil.clone());
        if let Some(files) = &mut self.files {
            files.shade = Some(Shade::new(veil.clone()));
        }
        self.list = self.own_tools();
    }

    pub fn hides(&self) -> bool {
        self.veil.is_some()
    }

    /// Let the model read the files and folders that the person chose for this
    /// run (`chosen_files.rs`). A file that can hold keys stays closed.
    pub fn also_reads(&mut self, places: &[String]) {
        let Some(files) = &mut self.files else {
            return;
        };
        files.chosen = (places.iter())
            .map(Path::new)
            .filter(|place| place.is_absolute() && !is_private(place))
            .filter_map(|place| crate::paths::real(place).ok())
            .filter(|place| !is_private(place))
            .collect();
        self.list = self.own_tools();
    }

    pub fn reads_chosen(&self) -> bool {
        self.files.as_ref().is_some_and(|f| !f.chosen.is_empty())
    }

    /// An answer before it is shortened, so that no value is cut in two.
    fn covered(&self, answer: &str) -> Result<String, String> {
        match &self.veil {
            Some(veil) => veil.cover(answer),
            None => Ok(answer.to_string()),
        }
    }

    /// The folder, when files may be used at all.
    pub fn folder(&self) -> Option<&Path> {
        self.files.as_ref().map(|files| files.folder.as_path())
    }

    fn own_tools(&self) -> Vec<Tool> {
        let field = |about: &str| json!({"type": "string", "description": about});
        let number = |about: &str| json!({"type": "integer", "description": about});
        let tool = |name: &str, about: &str, fields: Value, needed: &[&str]| Tool {
            name: name.into(),
            about: about.into(),
            schema: json!({
                "type": "object", "properties": fields, "required": needed,
                "additionalProperties": false
            }),
        };
        let mut list = Vec::new();
        if let Some(files) = &self.files {
            let media = match files.protocol {
                _ if self.hides() => "",
                Protocol::Chat => "",
                _ => " Also shows a picture or a PDF.",
            };
            let chosen = !files.chosen.is_empty();
            let path = match chosen {
                true => {
                    "Path inside the working folder, or the full path of a file that the task names"
                }
                false => "Path inside the working folder",
            };
            // The other two look through the working folder, or through one that
            // the person chose.
            let with_folder = |mut fields: Value| {
                if files.chosen.iter().any(|place| place.is_dir()) {
                    fields["folder"] = field(
                        "Only for a folder that the task names: its full path. Without it, the working folder",
                    );
                }
                fields
            };
            list.push(tool(
                "Read",
                &format!("Read a file in the working folder. A long file comes in parts: use offset and limit for the next lines.{media}"),
                json!({
                    "file_path": field(path),
                    "offset": number("First line to read, counted from 1"),
                    "limit": number("How many lines to read, up to 2000")
                }),
                &["file_path"],
            ));
            list.push(tool(
                "Glob",
                "List files in the working folder by name, such as **/*.csv or notes/*.",
                with_folder(json!({"pattern": field("Pattern with *, ** and ?")})),
                &["pattern"],
            ));
            list.push(tool(
                "Grep",
                "Find the lines that match a regular expression in the files of the working folder.",
                with_folder(json!({
                    "pattern": field("Regular expression"),
                    "glob": field("Only files with this name pattern, such as *.md")
                })),
                &["pattern"],
            ));
        }
        if self
            .files
            .as_ref()
            .is_some_and(|files| files.access == FileAccess::Write)
        {
            list.push(tool(
                "Write",
                "Make a file in the working folder, or replace the whole content of one.",
                json!({
                    "file_path": field("Path inside the working folder"),
                    "content": field("The whole content")
                }),
                &["file_path", "content"],
            ));
            list.push(tool(
                "Edit",
                "Change a part of a file in the working folder. old_string must be in the file exactly once, with the same spaces and line breaks.",
                json!({
                    "file_path": field("Path inside the working folder"),
                    "old_string": field("The text to replace"),
                    "new_string": field("The new text"),
                    "replace_all": {"type": "boolean", "description": "Replace every place instead of the only one"}
                }),
                &["file_path", "old_string", "new_string"],
            ));
        }
        if self.web.is_some() {
            list.push(tool(
                "WebFetch",
                "Read the text of a web page or of a file on the internet.",
                json!({"url": field("The full address, starting with https://")}),
                &["url"],
            ));
        }
        list
    }

    /// Start the apps and learn what they can do. This waits for each of them.
    /// `chosen` has the only tools that the model may use of an app.
    pub fn open_apps(
        &mut self,
        servers: &[McpServerConfig],
        chosen: &BTreeMap<String, Vec<String>>,
        stop: &Arc<AtomicBool>,
    ) -> Result<(), String> {
        for server in servers {
            let mut session = Session::open(server, START_APP, stop)?;
            let mut tools = session.tools(START_APP)?;
            let only = chosen.get(&server.id).cloned();
            if let Some(only) = &only {
                let gone = |name: &&String| !tools.iter().any(|tool| tool.name == **name);
                let gone: Vec<&str> = only.iter().filter(gone).map(String::as_str).collect();
                if !gone.is_empty() {
                    return Err(format!(
                        "The app “{}” does not have these chosen tools any more: {}. Choose its tools again for this agent in Settings under AI agents.",
                        server.name,
                        gone.join(", ")
                    ));
                }
                tools.retain(|tool| only.contains(&tool.name));
            }
            let app = self.apps.len();
            let slug = usable(&server.name);
            for tool in tools {
                let whole = format!("mcp__{slug}__{}", usable(&tool.name));
                let name = free_name(&whole, |name| self.list.iter().any(|t| t.name == name));
                self.list.push(Tool {
                    name: name.clone(),
                    about: crate::services::shorten(&tool.description, 1000),
                    schema: schema(tool.input_schema),
                });
                self.app_tools.push(AppTool {
                    name,
                    app,
                    tool: tool.name,
                });
            }
            self.apps.push(Arc::new(App {
                name: server.name.clone(),
                only,
                session: Mutex::new(session),
            }));
        }
        if self.list.len() > MAX_TOOLS {
            return Err(format!(
                "The chosen apps bring {} tools, and a model can use up to {MAX_TOOLS}. Choose only some tools of an app, or fewer apps, for this agent in Settings under AI agents.",
                self.list.len()
            ));
        }
        Ok(())
    }

    pub async fn run(&self, name: &str, input: &Value) -> Output {
        let answer = match name {
            "WebFetch" if self.web.is_some() => self.page(input).await,
            _ => match self.app_tools.iter().find(|tool| tool.name == name) {
                Some(tool) => self.app(tool, input).await,
                None => self.file(name, input).await,
            },
        };
        answer.unwrap_or_else(|problem| Output {
            text: problem,
            failed: true,
            ..Output::default()
        })
    }

    async fn app(&self, tool: &AppTool, input: &Value) -> Answer {
        let app = self.apps.get(tool.app).ok_or("This app is closed.")?;
        // Asked again for every call, whatever the model was offered.
        if !app.may_use(&tool.tool) {
            return Err(format!(
                "This agent may not use the tool “{}” of “{}”.",
                tool.tool, app.name
            ));
        }
        let (app, name, mut input) = (Arc::clone(app), tool.tool.clone(), input.clone());
        if let Some(veil) = &self.veil {
            // The app is the person's own, and works with the real values.
            veil.restore_json(&mut input);
        }
        let done = tokio::task::spawn_blocking(move || {
            let mut session = app.session.lock().unwrap_or_else(PoisonError::into_inner);
            session
                .call(&name, &input, CALL_APP)
                .map_err(|problem| format!("{}: {problem}", app.name))
        });
        let (failed, answer) = done.await.map_err(|_| "This app stopped.")??;
        Ok(Output {
            text: cut(&self.covered(&answer)?),
            failed,
            ..Output::default()
        })
    }

    async fn page(&self, input: &Value) -> Answer {
        let address = wanted(input, "url")?;
        let (raw, at) = crate::services::download(address, MAX_PAGE, None, self.web)
            .await
            .map_err(|problem| match problem.contains("own network") {
                true => "Pages on the own network of this computer are not read here.".into(),
                false => problem,
            })?;
        if raw.contains('\0') {
            return Err("This is a file, not a text.".into());
        }
        let base = reqwest::Url::parse(&at).ok();
        let shown = match crate::web_text::is_page("", &raw) {
            true => crate::web_text::page(&raw, base.as_ref()),
            false => raw,
        };
        text(match shown.trim().is_empty() {
            true => "This page has no text of its own. It builds its content in a browser.".into(),
            false => {
                let at = match &self.veil {
                    // It holds what the model asked for.
                    Some(veil) => veil.cover_whole(&veil.recover(&at))?,
                    None => at,
                };
                format!("Text of {at}:\n\n{}", cut(&self.covered(&shown)?))
            }
        })
    }

    async fn file(&self, name: &str, input: &Value) -> Answer {
        let unknown = || format!("There is no tool '{name}'.");
        let files = self.files.clone().ok_or_else(unknown)?;
        let (name, input) = (name.to_string(), input.clone());
        // A large folder takes a while to look through.
        tokio::task::spawn_blocking(move || files.run(&name, &input))
            .await
            .map_err(|_| "This did not work.")?
    }
}

/// The apps end when the step does, also when it is stopped half-way.
impl Drop for Toolbox {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::SeqCst);
        let apps = std::mem::take(&mut self.apps);
        if !apps.is_empty() {
            // This can wait a moment for an app, and nothing else should.
            std::thread::spawn(move || drop(apps));
        }
    }
}

impl Files {
    fn run(&self, name: &str, input: &Value) -> Answer {
        let folder = self.folder.as_path();
        match (name, self.access) {
            ("Read", _) => self.read(input),
            ("Glob", _) => find(
                self.looks_in(input)?,
                input,
                &self.stop,
                self.shade.as_ref(),
            ),
            ("Grep", _) => search(
                self.looks_in(input)?,
                input,
                &self.stop,
                self.shade.as_ref(),
            ),
            ("Write", FileAccess::Write) => write(folder, input, &self.stop, self.shade.as_ref()),
            ("Edit", FileAccess::Write) => edit(folder, input, &self.stop, self.shade.as_ref()),
            ("Write" | "Edit", _) => Err("This agent may not change files.".into()),
            _ => Err(format!("There is no tool '{name}'.")),
        }
    }

    /// The full path that the model gave, as this computer knows it.
    fn full(&self, given: &str) -> Option<PathBuf> {
        let given = match &self.shade {
            Some(shade) => shade.veil.recover(given.trim()),
            None => given.trim().to_string(),
        };
        // Windows signs in at another computer as soon as it looks there.
        if crate::paths::is_elsewhere(&given) || !Path::new(&given).is_absolute() {
            return None;
        }
        Some(PathBuf::from(given))
    }

    /// The working folder, or a folder that the person chose for this run.
    fn looks_in(&self, input: &Value) -> Result<&Path, String> {
        let given = input["folder"].as_str().unwrap_or_default();
        if given.trim().is_empty() {
            return Ok(&self.folder);
        }
        let real = self.full(given).and_then(|at| crate::paths::real(at).ok());
        let real = real.ok_or(NOT_CHOSEN)?;
        let known = (self.chosen.iter()).find(|place| **place == real && place.is_dir());
        match known {
            Some(place) => Ok(place),
            None if real == self.folder => Ok(&self.folder),
            None => Err(NOT_CHOSEN.into()),
        }
    }

    /// The file that the model wants to read, and the folder that it may not
    /// leave: the working folder, or what the person chose for this run.
    fn to_read(&self, input: &Value) -> Result<(PathBuf, PathBuf), String> {
        let at = self.full(wanted(input, "file_path")?);
        if let Some(chosen) = at.and_then(|at| self.chosen_at(&at)) {
            return chosen;
        }
        let path = named(&self.folder, input, self.shade.as_ref())?;
        Ok((path, self.folder.clone()))
    }

    /// The same for a full path, when the person chose it or a folder above it.
    fn chosen_at(&self, at: &Path) -> Option<Result<(PathBuf, PathBuf), String>> {
        let real = crate::paths::real(at).ok();
        self.chosen.iter().find_map(|place| {
            if !place.is_dir() {
                let folder = place.parent()?.to_path_buf();
                return (real.as_ref() == Some(place)).then(|| Ok((place.clone(), folder)));
            }
            let below = at.strip_prefix(place).ok();
            let below = below.or_else(|| real.as_deref()?.strip_prefix(place).ok())?;
            let below = below.to_str()?;
            // The names in a folder can hold a hidden value of their own.
            let below = match &self.shade {
                Some(shade) => shade.path(&below.replace('\\', "/")),
                None => below.to_string(),
            };
            Some(inside(place, &below).map(|path| (path, place.clone())))
        })
    }

    fn read(&self, input: &Value) -> Answer {
        let (path, folder) = self.to_read(input)?;
        let about = std::fs::metadata(&path).map_err(|e| failed("read", &e))?;
        if about.is_dir() {
            return Err("This is a folder. Use Glob to list its files.".into());
        }
        let end = path.extension().and_then(|end| end.to_str());
        let kind = match end.unwrap_or_default().to_ascii_lowercase().as_str() {
            "png" => "image/png",
            "jpg" | "jpeg" => "image/jpeg",
            "gif" => "image/gif",
            "webp" => "image/webp",
            "pdf" => "application/pdf",
            _ => "",
        };
        if !kind.is_empty() && self.shade.is_some() {
            return Err("Pictures and PDF files stay closed in this workflow: private values cannot be hidden in them. Go on without this file, and say in your answer that you did not read it.".into());
        }
        if !kind.is_empty() {
            if self.protocol == Protocol::Chat {
                return Err("This AI service only reads text files here.".into());
            }
            let size = about.len();
            if self.media.load(Ordering::SeqCst) + size > MAX_ALL_MEDIA {
                return Err(format!(
                    "This step already looked at pictures and documents of nearly {} MB together, the most it can. Go on with what you saw.",
                    MAX_ALL_MEDIA / 1_000_000
                ));
            }
            let bytes = load(&folder, &path, MAX_MEDIA)?;
            self.media.fetch_add(bytes.len() as u64, Ordering::SeqCst);
            return Ok(Output {
                media: Some(Media {
                    kind: kind.into(),
                    data: crate::web_request::base64(&bytes),
                }),
                ..Output::default()
            });
        }
        let mut content = load_text(&folder, &path)?;
        if let Some(shade) = &self.shade {
            content = shade.veil.cover(&content)?;
        }
        let number = |name: &str, usual: usize| {
            let given = input[name].as_u64().and_then(|n| usize::try_from(n).ok());
            given.filter(|n| *n > 0).unwrap_or(usual)
        };
        let (offset, limit) = (
            number("offset", 1),
            number("limit", MAX_LINES).min(MAX_LINES),
        );
        let total = content.lines().count();
        let mut shown = String::new();
        let mut last = offset.saturating_sub(1);
        for line in content.lines().skip(offset - 1).take(limit) {
            if shown.len() + line.len() > MAX_TEXT {
                if shown.is_empty() {
                    shown = cut(line);
                    last += 1;
                }
                break;
            }
            shown.push_str(line);
            shown.push('\n');
            last += 1;
        }
        if total == 0 {
            shown = "(This file is empty.)".into();
        } else if last < total {
            shown.push_str(&format!(
                "\n(Lines {offset} to {last} of {total}. Read on with offset {}.)",
                last + 1
            ));
        }
        text(shown)
    }
}

/// Models of some services stop at a keyword that says nothing to them.
fn schema(given: Option<Value>) -> Value {
    let mut schema = given.filter(Value::is_object).unwrap_or_else(|| json!({}));
    if let Some(fields) = schema.as_object_mut() {
        fields.remove("$schema");
        fields.remove("$id");
        fields.insert("type".into(), "object".into());
        fields.entry("properties").or_insert_with(|| json!({}));
    }
    schema
}

/// A name that fits, and that no other tool has.
fn free_name(whole: &str, taken: impl Fn(&str) -> bool) -> String {
    let mut name = whole.to_string();
    let mut number = 1;
    while name.len() > MAX_NAME || taken(&name) {
        number += 1;
        let end = format!("_{number}");
        name = whole.chars().take(MAX_NAME - end.len()).collect();
        name.push_str(&end);
    }
    name
}

/// Letters that a tool name may have.
fn usable(name: &str) -> String {
    let clean: String = name
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || c == '-' {
                c
            } else {
                '_'
            }
        })
        .collect();
    let mut short = String::new();
    for c in clean.trim_matches('_').chars() {
        // Two of them separate the app from its tool.
        if c != '_' || !short.ends_with('_') {
            short.push(c);
        }
    }
    if short.is_empty() {
        "app".into()
    } else {
        short
    }
}

fn cut(text: &str) -> String {
    if text.len() <= MAX_TEXT {
        return text.to_string();
    }
    let mut end = MAX_TEXT;
    while !text.is_char_boundary(end) {
        end -= 1;
    }
    format!(
        "{}\n\n(The rest is left out: it is too long.)",
        &text[..end]
    )
}

fn wanted<'a>(input: &'a Value, name: &str) -> Result<&'a str, String> {
    input[name]
        .as_str()
        .ok_or_else(|| format!("'{name}' is missing, or not a text."))
}

fn failed(what: &str, error: &std::io::Error) -> String {
    match error.kind() {
        std::io::ErrorKind::NotFound => "There is no such file. Use Glob to list the files.".into(),
        std::io::ErrorKind::PermissionDenied => {
            format!("This computer does not let the app {what} this file.")
        }
        _ => format!(
            "The file could not be {}: {error}",
            if what == "read" { "read" } else { "written" }
        ),
    }
}

/// The real place of a path, when it is in the folder. A link cannot lead out
/// of it, and neither can `..`.
fn inside(folder: &Path, given: &str) -> Result<PathBuf, String> {
    let away = || AWAY.to_string();
    // Windows signs in at another computer as soon as it looks there.
    if crate::paths::is_elsewhere(given) && !crate::paths::is_elsewhere(&folder.to_string_lossy()) {
        return Err(away());
    }
    let given = Path::new(given.trim());
    if given.as_os_str().is_empty() {
        return Err("'file_path' is empty.".into());
    }
    let path = folder.join(given);
    if crate::paths::names_a_device(path.strip_prefix(folder).unwrap_or(&path)) {
        return Err("This name cannot be used for a file here.".into());
    }
    // A new file has no real place yet, its nearest folder has.
    let mut known = path.as_path();
    let mut rest = Vec::new();
    let real = loop {
        match crate::paths::real(known) {
            Ok(real) => break real,
            // A link to nowhere would be followed when it is written.
            Err(_) if std::fs::symlink_metadata(known).is_ok() => return Err(away()),
            Err(_) => {
                let name = known.file_name().ok_or_else(away)?;
                rest.push(name.to_os_string());
                known = known.parent().ok_or_else(away)?;
            }
        }
    };
    let path = rest.iter().rev().fold(real, |path, name| path.join(name));
    may_use(folder, &path)?;
    Ok(path)
}

const AWAY: &str = "Only files in the working folder can be used.";
const NOT_CHOSEN: &str =
    "Only the working folder and the folders that the task names can be looked through.";

/// Whether a real place is in the folder and holds no keys.
fn may_use(folder: &Path, path: &Path) -> Result<(), String> {
    let own = path.strip_prefix(folder).map_err(|_| AWAY)?;
    if own
        .components()
        .any(|part| !matches!(part, Component::Normal(_)))
    {
        return Err(AWAY.into());
    }
    if is_private(own) {
        return Err(
            "This file can hold keys or passwords, so no AI step reads or changes it.".into(),
        );
    }
    Ok(())
}

/// Open a file that [`inside`] or [`walk`] found. Another program can put a
/// link in its place in the meantime, so what is open now is checked again.
fn open(folder: &Path, path: &Path, options: &mut OpenOptions, what: &str) -> Result<File, String> {
    let file = crate::paths::open_itself(options, path).map_err(|e| failed(what, &e))?;
    if !file.metadata().is_ok_and(|about| about.is_file()) {
        return Err("This is not a file.".into());
    }
    let place = crate::paths::of_open_file(&file)
        .ok_or("This computer does not say where this file is, so no AI step uses it.")?;
    may_use(folder, &place)?;
    // Its other name can be `.env`, or a file outside of the folder.
    if crate::paths::names_of(&file).map_err(|e| failed(what, &e))? > 1 {
        return Err(
            "This file has a second name somewhere else on this computer, so no AI step uses it."
                .into(),
        );
    }
    Ok(file)
}

fn go_on(stop: &AtomicBool) -> Result<(), String> {
    match stop.load(Ordering::SeqCst) {
        true => Err("This step was stopped.".into()),
        false => Ok(()),
    }
}

/// Make the folders of a new file, one at a time: another program can put a
/// link in the place of one of them in the meantime.
fn make_folders(folder: &Path, parent: &Path, stop: &AtomicBool) -> Result<(), String> {
    let below = parent.strip_prefix(folder).map_err(|_| AWAY)?;
    let mut path = folder.to_path_buf();
    for name in below.components() {
        go_on(stop)?;
        path.push(name);
        match std::fs::create_dir(&path) {
            Ok(()) => {}
            Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => {}
            Err(error) => return Err(failed("write", &error)),
        }
        let real = crate::paths::real(&path).map_err(|e| failed("write", &e))?;
        may_use(folder, &real)?;
        if real != path {
            return Err(AWAY.into());
        }
    }
    Ok(())
}

/// Write a whole file. Gives back whether it is a new one.
fn save(folder: &Path, path: &Path, content: &str, stop: &AtomicBool) -> Result<bool, String> {
    go_on(stop)?;
    let made = open(
        folder,
        path,
        OpenOptions::new().write(true).create_new(true),
        "write",
    );
    let created = made.is_ok();
    let mut file = match made {
        Ok(file) => file,
        Err(_) if std::fs::symlink_metadata(path).is_ok() => {
            open(folder, path, OpenOptions::new().write(true), "write")?
        }
        Err(problem) => return Err(problem),
    };
    // Opening a file can take a while, on a network drive for example.
    if let Err(stopped) = go_on(stop) {
        drop(file);
        if created {
            let _ = std::fs::remove_file(path);
        }
        return Err(stopped);
    }
    file.set_len(0)
        .and_then(|()| file.rewind())
        .and_then(|()| file.write_all(content.as_bytes()))
        .map_err(|e| failed("write", &e))?;
    Ok(created)
}

fn load(folder: &Path, path: &Path, most: u64) -> Result<Vec<u8>, String> {
    let file = open(folder, path, OpenOptions::new().read(true), "read")?;
    let mut bytes = Vec::new();
    file.take(most + 1)
        .read_to_end(&mut bytes)
        .map_err(|e| failed("read", &e))?;
    if bytes.len() as u64 > most {
        return Err(format!("This file is larger than {} MB.", most / 1_000_000));
    }
    Ok(bytes)
}

fn load_text(folder: &Path, path: &Path) -> Result<String, String> {
    let bytes = load(folder, path, MAX_FILE)?;
    if bytes.contains(&0) {
        return Err("This file holds no text.".into());
    }
    Ok(String::from_utf8_lossy(&bytes).into_owned())
}

/// Every file of the folder with its path from there, in the order of names.
fn walk(folder: &Path, stop: &AtomicBool, each: &mut dyn FnMut(&str, &Path) -> bool) {
    let mut left = vec![folder.to_path_buf()];
    let mut visited = 0;
    while let Some(at) = left.pop() {
        let Ok(entries) = std::fs::read_dir(&at) else {
            continue;
        };
        let mut entries: Vec<_> = entries.flatten().collect();
        entries.sort_by_key(std::fs::DirEntry::file_name);
        let mut folders = Vec::new();
        for entry in entries {
            visited += 1;
            if visited > MAX_VISITED || stop.load(Ordering::SeqCst) {
                return;
            }
            let path = entry.path();
            // A link is not followed: it can lead out of the folder.
            let Ok(kind) = entry.file_type() else {
                continue;
            };
            let Ok(own) = path.strip_prefix(folder) else {
                continue;
            };
            if is_private(own) {
                continue;
            }
            if kind.is_dir() {
                let name = entry.file_name();
                if !SKIPPED.iter().any(|skipped| name == *skipped) {
                    folders.push(path);
                }
            } else if kind.is_file() && !each(&own.to_string_lossy().replace('\\', "/"), &path) {
                return;
            }
        }
        folders.reverse();
        left.extend(folders);
    }
}

/// `**/*.md` as a regular expression.
fn pattern(glob: &str) -> Result<regex::Regex, String> {
    let glob = glob.trim().trim_start_matches("./");
    // A name alone means a file anywhere.
    let glob = match glob.contains('/') {
        true => glob.trim_start_matches('/').to_string(),
        false => format!("**/{glob}"),
    };
    let mut out = String::from("(?i)^");
    let mut rest = glob.as_str();
    let mut choices = 0;
    while let Some(c) = rest.chars().next() {
        let used = if rest.starts_with("**/") {
            out.push_str("(?:.*/)?");
            3
        } else if rest.starts_with("**") {
            out.push_str(".*");
            2
        } else {
            match c {
                '*' => out.push_str("[^/]*"),
                '?' => out.push_str("[^/]"),
                '{' => {
                    choices += 1;
                    out.push_str("(?:");
                }
                '}' if choices > 0 => {
                    choices -= 1;
                    out.push(')');
                }
                ',' if choices > 0 => out.push('|'),
                _ => out.push_str(&regex::escape(&c.to_string())),
            }
            c.len_utf8()
        };
        rest = &rest[used..];
    }
    out.push('$');
    regex::Regex::new(&out).map_err(|_| "This pattern cannot be read.".into())
}

/// The file that the model names.
fn named(folder: &Path, input: &Value, shade: Option<&Shade>) -> Result<PathBuf, String> {
    let given = wanted(input, "file_path")?;
    match shade {
        Some(shade) => inside(folder, &shade.path(given)),
        None => inside(folder, given),
    }
}

/// The name of a file as the model sees it.
fn shown_name(name: &str, shade: Option<&Shade>) -> Result<String, String> {
    match shade {
        Some(shade) => shade.name(name),
        None => Ok(name.to_string()),
    }
}

/// A name that was hidden already keeps its form in the answer.
fn kept(name: String, shade: Option<&Shade>) -> String {
    match shade {
        Some(shade) => {
            shade.veil.written(&shade.veil.recover(&name));
            shade.veil.keep(&name)
        }
        None => name,
    }
}

fn find(folder: &Path, input: &Value, stop: &AtomicBool, shade: Option<&Shade>) -> Answer {
    let pattern = pattern(wanted(input, "pattern")?)?;
    let mut found = Vec::new();
    let mut more = false;
    let mut problem = None;
    walk(folder, stop, &mut |name, _| {
        let name = match shown_name(name, shade) {
            Ok(name) => name,
            Err(why) => {
                problem = Some(why);
                return false;
            }
        };
        if pattern.is_match(&name) {
            more = found.len() == MAX_FOUND;
            if !more {
                found.push(kept(name, shade));
            }
        }
        !more
    });
    if let Some(problem) = problem {
        return Err(problem);
    }
    text(match (found.is_empty(), more) {
        (true, _) => "No file has such a name.".into(),
        (_, true) => format!(
            "{}\n(There are more. Use a narrower pattern.)",
            found.join("\n")
        ),
        _ => found.join("\n"),
    })
}

fn search(folder: &Path, input: &Value, stop: &AtomicBool, shade: Option<&Shade>) -> Answer {
    let wanted = regex::Regex::new(wanted(input, "pattern")?)
        .map_err(|_| "This regular expression cannot be read.")?;
    let only = match input["glob"]
        .as_str()
        .filter(|glob| !glob.trim().is_empty())
    {
        Some(glob) => Some(pattern(glob)?),
        None => None,
    };
    let mut found: Vec<String> = Vec::new();
    let mut look = |name: &str, path: &Path| -> Result<bool, String> {
        let name = shown_name(name, shade)?;
        if only.as_ref().is_some_and(|only| !only.is_match(&name)) {
            return Ok(true);
        }
        let Ok(mut content) = load_text(folder, path) else {
            return Ok(true);
        };
        if let Some(shade) = shade {
            content = shade.veil.cover(&content)?;
        }
        let name = kept(name, shade);
        for (at, line) in content.lines().enumerate() {
            if found.len() == MAX_FOUND {
                return Ok(false);
            }
            // The model searches in what it may see, and learns nothing about
            // a hidden value by trying.
            let fits = match shade {
                Some(shade) => wanted.is_match(&shade.veil.preview(line)),
                None => wanted.is_match(line),
            };
            if fits {
                let line = crate::services::shorten(line, 300);
                found.push(format!("{name}:{}: {line}", at + 1));
            }
        }
        Ok(true)
    };
    let mut problem = None;
    walk(folder, stop, &mut |name, path| match look(name, path) {
        Ok(go_on) => go_on,
        Err(why) => {
            problem = Some(why);
            false
        }
    });
    if let Some(problem) = problem {
        return Err(problem);
    }
    text(match found.len() {
        0 => "Nothing matches.".into(),
        MAX_FOUND => format!(
            "{}\n(There may be more. Use a narrower pattern.)",
            found.join("\n")
        ),
        _ => found.join("\n"),
    })
}

fn write(folder: &Path, input: &Value, stop: &AtomicBool, shade: Option<&Shade>) -> Answer {
    let path = named(folder, input, shade)?;
    let content = wanted(input, "content")?;
    let content = &match shade {
        Some(shade) => (shade.veil).restore_file(&path.to_string_lossy(), content),
        None => content.to_string(),
    };
    if let Some(parent) = path.parent() {
        make_folders(folder, parent, stop)?;
    }
    let created = save(folder, &path, content, stop)?;
    Ok(Output {
        text: if created {
            "The file was made."
        } else {
            "The file was replaced."
        }
        .into(),
        created,
        ..Output::default()
    })
}

fn edit(folder: &Path, input: &Value, stop: &AtomicBool, shade: Option<&Shade>) -> Answer {
    let path = named(folder, input, shade)?;
    let (old, new) = (wanted(input, "old_string")?, wanted(input, "new_string")?);
    if old.is_empty() || old == new {
        return Err("old_string is empty or the same as new_string.".into());
    }
    let bytes = load(folder, &path, MAX_FILE)?;
    // Other letters would be lost when the file is written again.
    let content = String::from_utf8(bytes)
        .map_err(|_| "This file is not in UTF-8, so it cannot be changed here.")?;
    let all = input["replace_all"].as_bool() == Some(true);
    // Not changed when the text is there never, or too often: so many times.
    let swap = |old: &str, new: &str| -> Result<Result<String, usize>, String> {
        if let Some(shade) = shade {
            return Ok(shade.veil.replace(&content, old, new, all));
        }
        let places = content.matches(old).count();
        let fine = places == 1 || (all && places > 1);
        let grows = new.len().saturating_sub(old.len()).saturating_mul(places);
        if fine && content.len().saturating_add(grows) as u64 > MAX_FILE {
            return Err(too_large());
        }
        Ok(fine.then(|| content.replace(old, new)).ok_or(places))
    };
    // What the model read has no `\r`: lines of Windows end as they did.
    let windows = content.matches("\r\n").count();
    let changed = if windows == 0 || old.contains('\r') {
        swap(old, new)?
    } else {
        let ended = |text: &str| text.replace("\r\n", "\n").replace('\n', "\r\n");
        let as_said = match windows == content.matches('\n').count() {
            true => Err(0),
            // A file with both kinds of lines.
            false => swap(old, new)?,
        };
        match as_said {
            Err(0) => swap(&ended(old), &ended(new))?,
            other => other,
        }
    };
    let changed = match changed {
        Ok(changed) => changed,
        Err(0) => return Err("old_string is not in the file. Read the file again.".into()),
        Err(many) => {
            return Err(format!(
                "old_string is in the file {many} times. Take more of the text around it, or set replace_all."
            ))
        }
    };
    if changed.len() as u64 > MAX_FILE {
        return Err(too_large());
    }
    save(folder, &path, &changed, stop)?;
    text("The file was changed.")
}

fn too_large() -> String {
    format!("The file would be larger than {} MB.", MAX_FILE / 1_000_000)
}

#[cfg(test)]
#[path = "tools_tests.rs"]
mod tests;
