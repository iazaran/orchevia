//! What an AI service may do in a step: files in the folder of the step, web
//! pages, and the apps that a person chose. There is no way to run a command.
//!
//! The names and inputs are those of Claude Code, so a run shows the work of
//! every AI in the same way.

use super::wire::{Media, Output, Protocol, Tool};
use super::FileAccess;
use crate::mcp::{McpServerConfig, Session};
use serde_json::{json, Value};
use std::io::Read;
use std::path::{Component, Path, PathBuf};
use std::sync::atomic::AtomicBool;
use std::sync::{Arc, Mutex, PoisonError};
use std::time::Duration;

/// The longest text one tool gives back.
const MAX_TEXT: usize = 60_000;
const MAX_FILE: u64 = 5_000_000;
const MAX_MEDIA: u64 = 20_000_000;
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
fn is_private(path: &Path) -> bool {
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
    session: Mutex<Session>,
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
}

pub struct Toolbox {
    files: Option<Files>,
    web: bool,
    apps: Vec<Arc<App>>,
    app_tools: Vec<AppTool>,
    pub list: Vec<Tool>,
}

type Answer = Result<Output, String>;

fn text(text: impl Into<String>) -> Answer {
    Ok(Output {
        text: text.into(),
        ..Output::default()
    })
}

impl Toolbox {
    pub fn new(folder: Option<PathBuf>, files: FileAccess, web: bool, protocol: Protocol) -> Self {
        let files = folder
            .filter(|_| files != FileAccess::None)
            .map(|folder| Files {
                folder,
                access: files,
                protocol,
            });
        let mut toolbox = Self {
            files,
            web,
            apps: Vec::new(),
            app_tools: Vec::new(),
            list: Vec::new(),
        };
        toolbox.list = toolbox.own_tools();
        toolbox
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
                Protocol::Chat => "",
                _ => " Also shows a picture or a PDF.",
            };
            list.push(tool(
                "Read",
                &format!("Read a file in the working folder. A long file comes in parts: use offset and limit for the next lines.{media}"),
                json!({
                    "file_path": field("Path inside the working folder"),
                    "offset": number("First line to read, counted from 1"),
                    "limit": number("How many lines to read, up to 2000")
                }),
                &["file_path"],
            ));
            list.push(tool(
                "Glob",
                "List files in the working folder by name, such as **/*.csv or notes/*.",
                json!({"pattern": field("Pattern with *, ** and ?")}),
                &["pattern"],
            ));
            list.push(tool(
                "Grep",
                "Find the lines that match a regular expression in the files of the working folder.",
                json!({
                    "pattern": field("Regular expression"),
                    "glob": field("Only files with this name pattern, such as *.md")
                }),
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
        if self.web {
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
    pub fn open_apps(
        &mut self,
        servers: &[McpServerConfig],
        stop: &Arc<AtomicBool>,
    ) -> Result<(), String> {
        for server in servers {
            let mut session = Session::open(server, START_APP, stop)?;
            let tools = session.tools(START_APP)?;
            let app = self.apps.len();
            let slug = usable(&server.name);
            for tool in tools {
                let mut name = format!("mcp__{slug}__{}", usable(&tool.name));
                let taken = |name: &str| self.list.iter().any(|tool| tool.name == name);
                if name.len() > MAX_NAME || taken(&name) {
                    let end = format!("_{}", self.list.len());
                    name.truncate(MAX_NAME - end.len());
                    name.push_str(&end);
                }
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
                session: Mutex::new(session),
            }));
        }
        if self.list.len() > MAX_TOOLS {
            return Err(format!(
                "The chosen apps bring {} tools, and a model can use up to {MAX_TOOLS}. Choose fewer apps for this agent in Settings under AI agents.",
                self.list.len()
            ));
        }
        Ok(())
    }

    pub async fn run(&self, name: &str, input: &Value) -> Output {
        let answer = match name {
            "WebFetch" if self.web => self.page(input).await,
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
        let (app, name, input) = (Arc::clone(app), tool.tool.clone(), input.clone());
        let done = tokio::task::spawn_blocking(move || {
            let mut session = app.session.lock().unwrap_or_else(PoisonError::into_inner);
            session
                .call(&name, &input, CALL_APP)
                .map_err(|problem| format!("{}: {problem}", app.name))
        });
        let (failed, answer) = done.await.map_err(|_| "This app stopped.")??;
        Ok(Output {
            text: cut(&answer),
            failed,
            ..Output::default()
        })
    }

    async fn page(&self, input: &Value) -> Answer {
        let address = wanted(input, "url")?;
        let (raw, at) = crate::services::download(address, MAX_PAGE, None)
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
            false => format!("Text of {at}:\n\n{}", cut(&shown)),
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
            ("Glob", _) => find(folder, input),
            ("Grep", _) => search(folder, input),
            ("Write", FileAccess::Write) => write(folder, input),
            ("Edit", FileAccess::Write) => edit(folder, input),
            ("Write" | "Edit", _) => Err("This agent may not change files.".into()),
            _ => Err(format!("There is no tool '{name}'.")),
        }
    }

    fn read(&self, input: &Value) -> Answer {
        let path = inside(&self.folder, wanted(input, "file_path")?)?;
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
        if !kind.is_empty() {
            if self.protocol == Protocol::Chat {
                return Err("This AI service only reads text files here.".into());
            }
            let bytes = load(&path, MAX_MEDIA)?;
            return Ok(Output {
                media: Some(Media {
                    kind: kind.into(),
                    data: crate::web_request::base64(&bytes),
                }),
                ..Output::default()
            });
        }
        let content = load_text(&path)?;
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
    let away = || "Only files in the working folder can be used.".to_string();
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
    let own = path.strip_prefix(folder).map_err(|_| away())?;
    if own
        .components()
        .any(|part| !matches!(part, Component::Normal(_)))
    {
        return Err(away());
    }
    if is_private(own) {
        return Err(
            "This file can hold keys or passwords, so no AI step reads or changes it.".into(),
        );
    }
    Ok(path)
}

fn load(path: &Path, most: u64) -> Result<Vec<u8>, String> {
    let file = std::fs::File::open(path).map_err(|e| failed("read", &e))?;
    if !file.metadata().is_ok_and(|about| about.is_file()) {
        return Err("This is not a file.".into());
    }
    let mut bytes = Vec::new();
    file.take(most + 1)
        .read_to_end(&mut bytes)
        .map_err(|e| failed("read", &e))?;
    if bytes.len() as u64 > most {
        return Err(format!("This file is larger than {} MB.", most / 1_000_000));
    }
    Ok(bytes)
}

fn load_text(path: &Path) -> Result<String, String> {
    let bytes = load(path, MAX_FILE)?;
    if bytes.contains(&0) {
        return Err("This file holds no text.".into());
    }
    Ok(String::from_utf8_lossy(&bytes).into_owned())
}

/// Every file of the folder with its path from there, in the order of names.
fn walk(folder: &Path, each: &mut dyn FnMut(&str, &Path) -> bool) {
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
            if visited > MAX_VISITED {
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

fn find(folder: &Path, input: &Value) -> Answer {
    let pattern = pattern(wanted(input, "pattern")?)?;
    let mut found = Vec::new();
    let mut more = false;
    walk(folder, &mut |name, _| {
        if pattern.is_match(name) {
            more = found.len() == MAX_FOUND;
            if !more {
                found.push(name.to_string());
            }
        }
        !more
    });
    text(match (found.is_empty(), more) {
        (true, _) => "No file has such a name.".into(),
        (_, true) => format!(
            "{}\n(There are more. Use a narrower pattern.)",
            found.join("\n")
        ),
        _ => found.join("\n"),
    })
}

fn search(folder: &Path, input: &Value) -> Answer {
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
    walk(folder, &mut |name, path| {
        if only.as_ref().is_some_and(|only| !only.is_match(name)) {
            return true;
        }
        let Ok(content) = load_text(path) else {
            return true;
        };
        for (at, line) in content.lines().enumerate() {
            if found.len() == MAX_FOUND {
                return false;
            }
            if wanted.is_match(line) {
                let line = crate::services::shorten(line, 300);
                found.push(format!("{name}:{}: {line}", at + 1));
            }
        }
        true
    });
    text(match found.len() {
        0 => "Nothing matches.".into(),
        MAX_FOUND => format!(
            "{}\n(There may be more. Use a narrower pattern.)",
            found.join("\n")
        ),
        _ => found.join("\n"),
    })
}

fn write(folder: &Path, input: &Value) -> Answer {
    let path = inside(folder, wanted(input, "file_path")?)?;
    let content = wanted(input, "content")?;
    let created = !path.exists();
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).map_err(|e| failed("write", &e))?;
    }
    std::fs::write(&path, content).map_err(|e| failed("write", &e))?;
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

fn edit(folder: &Path, input: &Value) -> Answer {
    let path = inside(folder, wanted(input, "file_path")?)?;
    let (old, new) = (wanted(input, "old_string")?, wanted(input, "new_string")?);
    if old.is_empty() || old == new {
        return Err("old_string is empty or the same as new_string.".into());
    }
    let bytes = load(&path, MAX_FILE)?;
    // Other letters would be lost when the file is written again.
    let content = String::from_utf8(bytes)
        .map_err(|_| "This file is not in UTF-8, so it cannot be changed here.")?;
    let all = input["replace_all"].as_bool() == Some(true);
    match content.matches(old).count() {
        0 => return Err("old_string is not in the file. Read the file again.".into()),
        1 => {}
        _ if all => {}
        many => {
            return Err(format!(
                "old_string is in the file {many} times. Take more of the text around it, or set replace_all."
            ))
        }
    }
    std::fs::write(&path, content.replace(old, new)).map_err(|e| failed("write", &e))?;
    text("The file was changed.")
}

#[cfg(test)]
#[path = "tools_tests.rs"]
mod tests;
