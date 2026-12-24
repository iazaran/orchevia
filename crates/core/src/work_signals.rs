//! A look at how the person already works (v0.6.0), so setup can suggest
//! profiles and workflows for their kind of work.
//!
//! Runs only when the person asks for it in the setup wizard. It reads the
//! prompts they typed into Claude Code, Codex and Gemini CLI, and the program
//! names in their shell history, on this computer, and returns counts: how
//! many prompts mention each topic in `work-profiles.json` and which known
//! programs they run. Nothing is stored, and no AI is asked: it is fast, free
//! and private. Only `repeated_work` sees a prompt, to show the person what
//! they ask again and again.

use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::io::{Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};

const WORK_PROFILES_JSON: &str = include_str!("../../../src/lib/work-profiles.json");

/// Prompts read per AI CLI, newest first.
const MAX_PROMPTS_PER_SOURCE: usize = 2000;
/// Shell commands read in all, newest first.
const MAX_COMMANDS: usize = 5000;
/// Session files read per AI CLI, newest first.
const MAX_SESSION_FILES: usize = 120;
/// Bytes read from the end of a history file; older lines are left out.
const MAX_TAIL_BYTES: u64 = 4 * 1024 * 1024;
/// Bytes read from the end of one session transcript (they hold tool output).
const MAX_SESSION_TAIL_BYTES: u64 = 1024 * 1024;
/// Bytes read for a Codex session's first line (its `session_meta` header).
const MAX_HEADER_BYTES: u64 = 256 * 1024;
/// Bytes read from the start of a Claude Code transcript to tell a headless
/// `claude -p` session by its first `entrypoint`.
const MAX_CLAUDE_HEAD_BYTES: u64 = 64 * 1024;
/// Session files listed, newest first; headless ones are skipped cheaply, and
/// at most `MAX_SESSION_FILES` of the rest are read.
const MAX_LISTED_FILES: usize = 2000;
/// Characters of one prompt that are matched (a pasted log adds nothing).
const MAX_PROMPT_CHARS: usize = 4000;
/// Programs listed in the result.
const MAX_PROGRAMS: usize = 12;

#[derive(Deserialize)]
struct Catalog {
    topics: Vec<CatalogTopic>,
}

#[derive(Deserialize)]
struct CatalogTopic {
    id: String,
    keywords: Vec<String>,
    programs: Vec<String>,
}

/// What to look at; each is the person's choice.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ScanOptions {
    #[serde(default)]
    pub ai_history: bool,
    #[serde(default)]
    pub shell_history: bool,
}

/// One place that was looked at.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SignalSource {
    pub id: String,
    pub name: String,
    pub found: bool,
    /// Prompts (AI CLIs) or commands (shell) read from it.
    pub items: u32,
}

/// How often a topic came up.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TopicSignal {
    pub id: String,
    pub prompt_hits: u32,
    pub command_hits: u32,
}

/// A known program and how often it was run.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProgramCount {
    pub name: String,
    pub count: u32,
}

/// The counts the setup wizard turns into suggestions.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkSignals {
    pub sources: Vec<SignalSource>,
    /// Every topic, most mentioned first.
    pub topics: Vec<TopicSignal>,
    pub programs: Vec<ProgramCount>,
    pub prompts: u32,
    pub commands: u32,
    /// Distinct project folders the AI CLIs worked in.
    pub projects: u32,
}

/// The setting that keeps what the person told setup about their work
/// (TypeScript `PERSONAL_SETTING`).
pub const PERSONAL_SETTING: &str = "personal.profile";
/// Room for the answers and a dozen ideas.
pub const MAX_PERSONAL_BYTES: usize = 8000;

/// A saved work profile is a JSON object whose `roles`, `tasks`, `apps` and
/// `ideas` are lists of text; the app drops unknown entries when it reads it
/// (TypeScript `validatePersonalSetting`).
pub fn validate_personal_setting(value: &str) -> Result<(), String> {
    const INVALID: &str = "What you do must be a JSON object of text lists.";
    let parsed: serde_json::Value = serde_json::from_str(value).map_err(|_| INVALID.to_string())?;
    let object = parsed.as_object().ok_or_else(|| INVALID.to_string())?;
    for key in ["roles", "tasks", "apps", "ideas"] {
        match object.get(key) {
            None => {}
            Some(serde_json::Value::Array(items)) if items.iter().all(|i| i.is_string()) => {}
            Some(_) => return Err(INVALID.to_string()),
        }
    }
    Ok(())
}

/// The workflows that a person keeps at the top of Home (TypeScript
/// `SHORTCUTS_SETTING`).
pub const SHORTCUTS_SETTING: &str = "home.shortcuts";
pub const MAX_SHORTCUTS_BYTES: usize = 2000;
const MOST_SHORTCUTS: usize = 12;

/// Mirror of TypeScript `parseShortcuts`.
pub fn validate_shortcuts(value: &str) -> Result<(), String> {
    serde_json::from_str::<Vec<String>>(value)
        .ok()
        .filter(|ids| ids.len() <= MOST_SHORTCUTS && ids.iter().all(|id| !id.trim().is_empty()))
        .map(|_| ())
        .ok_or_else(|| format!("Shortcuts must be a list of at most {MOST_SHORTCUTS} workflows."))
}

/// Look at this computer's AI CLI and shell histories, as chosen.
pub fn scan(options: ScanOptions) -> Result<WorkSignals, String> {
    let home = crate::workspace::home_dir()
        .ok_or_else(|| "Orchevia could not find your home folder.".to_string())?;
    scan_home(&home, options)
}

/// [`scan`] against a given home folder (tests use a temporary one).
pub fn scan_home(home: &Path, options: ScanOptions) -> Result<WorkSignals, String> {
    let catalog: Catalog = serde_json::from_str(WORK_PROFILES_JSON)
        .map_err(|e| format!("The work catalog is unreadable: {e}"))?;
    let matchers: Vec<(String, Vec<String>)> = catalog
        .topics
        .iter()
        .map(|t| {
            (
                t.id.clone(),
                t.keywords
                    .iter()
                    .map(|k| padded(&k.to_lowercase()))
                    .collect(),
            )
        })
        .collect();
    let mut prompt_hits: HashMap<&str, u32> = HashMap::new();
    let mut command_hits: HashMap<&str, u32> = HashMap::new();
    let mut sources = Vec::new();
    let mut prompts = 0u32;
    let mut projects: HashSet<String> = HashSet::new();

    if options.ai_history {
        for (id, name, read) in READERS {
            let harvest = read(home);
            for prompt in &harvest.prompts {
                let text = padded(&normalize(&prompt.text));
                for (topic, keywords) in &matchers {
                    if keywords.iter().any(|k| text.contains(k.as_str())) {
                        *prompt_hits.entry(topic.as_str()).or_default() += 1;
                    }
                }
            }
            let items = u32::try_from(harvest.prompts.len()).unwrap_or(u32::MAX);
            prompts = prompts.saturating_add(items);
            projects.extend(harvest.projects);
            sources.push(SignalSource {
                id: id.into(),
                name: name.into(),
                found: harvest.found,
                items,
            });
        }
    }

    let mut commands = 0u32;
    let mut program_counts: HashMap<String, u32> = HashMap::new();
    if options.shell_history {
        let known: HashMap<&str, Vec<&str>> = {
            let mut map: HashMap<&str, Vec<&str>> = HashMap::new();
            for topic in &catalog.topics {
                for program in &topic.programs {
                    map.entry(program.as_str())
                        .or_default()
                        .push(topic.id.as_str());
                }
            }
            map
        };
        let (found, lines) = shell_commands(home);
        commands = u32::try_from(lines.len()).unwrap_or(u32::MAX);
        for line in &lines {
            let mut seen_topics: HashSet<&str> = HashSet::new();
            for program in programs_in(line) {
                if let Some(topics) = known.get(program.as_str()) {
                    *program_counts.entry(program.clone()).or_default() += 1;
                    seen_topics.extend(topics.iter().copied());
                }
            }
            for topic in seen_topics {
                *command_hits.entry(topic).or_default() += 1;
            }
        }
        sources.push(SignalSource {
            id: "shell".into(),
            name: "Terminal history".into(),
            found,
            items: commands,
        });
    }

    let mut topics: Vec<TopicSignal> = catalog
        .topics
        .iter()
        .map(|t| TopicSignal {
            id: t.id.clone(),
            prompt_hits: prompt_hits.get(t.id.as_str()).copied().unwrap_or(0),
            command_hits: command_hits.get(t.id.as_str()).copied().unwrap_or(0),
        })
        .collect();
    // Stable: equal counts keep the catalog's order.
    topics.sort_by_key(|t| std::cmp::Reverse(u64::from(t.prompt_hits) + u64::from(t.command_hits)));
    let mut programs: Vec<ProgramCount> = program_counts
        .into_iter()
        .map(|(name, count)| ProgramCount { name, count })
        .collect();
    programs.sort_by(|a, b| b.count.cmp(&a.count).then_with(|| a.name.cmp(&b.name)));
    programs.truncate(MAX_PROGRAMS);
    Ok(WorkSignals {
        sources,
        topics,
        programs,
        prompts,
        commands,
        projects: u32::try_from(projects.len()).unwrap_or(u32::MAX),
    })
}

/// Reads one AI CLI's local prompt history.
type HistoryReader = fn(&Path) -> Harvest;

/// The AI CLIs whose history can be read.
pub(crate) const READERS: [(&str, &str, HistoryReader); 3] = [
    ("claude", "Claude Code", claude_prompts),
    ("codex", "Codex", codex_prompts),
    ("gemini", "Gemini CLI", gemini_prompts),
];

/// Something the person asked an AI. It never leaves this computer.
#[derive(Debug, Clone, Default, PartialEq)]
pub(crate) struct Prompt {
    pub text: String,
    /// It was longer: only the beginning is kept.
    pub cut: bool,
    pub at: Option<DateTime<Utc>>,
    /// It began a conversation, so it can be understood without one.
    pub opens: bool,
    /// The folder the AI worked in.
    pub folder: Option<String>,
}

/// Prompts read from one AI CLI, newest first.
#[derive(Default)]
pub(crate) struct Harvest {
    pub found: bool,
    pub prompts: Vec<Prompt>,
    projects: HashSet<String>,
}

impl Harvest {
    fn full(&self) -> bool {
        self.prompts.len() >= MAX_PROMPTS_PER_SOURCE
    }
    fn push(&mut self, text: &str, at: Option<DateTime<Utc>>, folder: Option<&str>) {
        if self.full() || !typed(text) {
            return;
        }
        let text = text.trim();
        self.prompts.push(Prompt {
            text: text.chars().take(MAX_PROMPT_CHARS).collect(),
            cut: text.chars().nth(MAX_PROMPT_CHARS).is_some(),
            at,
            opens: false,
            folder: folder.map(str::to_string),
        });
    }

    /// The oldest prompt that a file gave began its conversation, when the
    /// file was read from its start.
    fn opened(&mut self, before: usize, whole: bool) {
        if whole && self.prompts.len() > before {
            if let Some(first) = self.prompts.last_mut() {
                first.opens = true;
            }
        }
    }
}

/// Wrapped command output, notes of the program and the summary of a longer
/// conversation are not what the person typed.
pub(crate) fn typed(text: &str) -> bool {
    let text = text.trim();
    !text.is_empty()
        && ![
            "<",
            "# AGENTS.md",
            "[Request interrupted",
            "Caveat: The messages below",
            "This session is being continued from a previous conversation",
        ]
        .iter()
        .any(|start| text.starts_with(start))
}

/// The time in a line of a history, as text or as a number.
fn time_of(value: &serde_json::Value) -> Option<DateTime<Utc>> {
    ["timestamp", "ts"].iter().find_map(|name| {
        let time = value.get(name)?;
        match time.as_str() {
            Some(text) => DateTime::parse_from_rfc3339(text).ok().map(DateTime::into),
            None => at_seconds(time.as_f64()?),
        }
    })
}

/// A time in seconds, or in milliseconds, since 1970.
pub(crate) fn at_seconds(number: f64) -> Option<DateTime<Utc>> {
    let millis = if number.abs() < 1e11 {
        number * 1000.0
    } else {
        number
    };
    // Far from any number that does not fit.
    (millis.abs() < 1e15).then(|| DateTime::from_timestamp_millis(millis as i64))?
}

/// Whether [`tail_lines`] reads all of a file.
fn fits(path: &Path, max: u64) -> bool {
    std::fs::metadata(path).is_ok_and(|about| about.len() <= max)
}

/// Lowercase words separated by single spaces; `-` stays inside a word.
fn normalize(text: &str) -> String {
    let lower: String = text
        .chars()
        .take(MAX_PROMPT_CHARS)
        .map(|c| {
            if c.is_alphanumeric() || c == '-' {
                c.to_lowercase().next().unwrap_or(c)
            } else {
                ' '
            }
        })
        .collect();
    lower.split_whitespace().collect::<Vec<_>>().join(" ")
}

/// ` text ` so a keyword matches whole words only.
fn padded(text: &str) -> String {
    format!(" {} ", normalize(text))
}

/// The last `max` bytes of a file as lines, the first partial one dropped.
fn tail_lines(path: &Path, max: u64) -> Vec<String> {
    let Ok(mut file) = std::fs::File::open(path) else {
        return Vec::new();
    };
    let len = file.metadata().map(|m| m.len()).unwrap_or(0);
    let start = len.saturating_sub(max);
    if file.seek(SeekFrom::Start(start)).is_err() {
        return Vec::new();
    }
    let mut bytes = Vec::new();
    if file.take(max).read_to_end(&mut bytes).is_err() {
        return Vec::new();
    }
    let text = String::from_utf8_lossy(&bytes);
    let mut lines: Vec<String> = text.lines().map(str::to_string).collect();
    if start > 0 && !lines.is_empty() {
        lines.remove(0);
    }
    lines
}

/// A file's first line, up to `max` bytes.
fn head_line(path: &Path, max: u64) -> Option<String> {
    let file = std::fs::File::open(path).ok()?;
    let mut line = String::new();
    std::io::BufRead::read_line(&mut std::io::BufReader::new(file.take(max)), &mut line).ok()?;
    Some(line)
}

/// Files under `dir` (to `depth` levels) whose name passes `keep`, newest first.
fn newest_files(dir: &Path, depth: u32, keep: &dyn Fn(&str) -> bool) -> Vec<PathBuf> {
    let mut found: Vec<(std::time::SystemTime, PathBuf)> = Vec::new();
    let mut stack = vec![(dir.to_path_buf(), 0u32)];
    while let Some((current, level)) = stack.pop() {
        let Ok(entries) = std::fs::read_dir(&current) else {
            continue;
        };
        for entry in entries.flatten() {
            let Ok(kind) = entry.file_type() else {
                continue;
            };
            let path = entry.path();
            if kind.is_dir() {
                if level < depth {
                    stack.push((path, level + 1));
                }
            } else if kind.is_file() && path.file_name().and_then(|n| n.to_str()).is_some_and(&keep)
            {
                let modified = entry
                    .metadata()
                    .and_then(|m| m.modified())
                    .unwrap_or(std::time::UNIX_EPOCH);
                found.push((modified, path));
            }
        }
    }
    found.sort_by_key(|entry| std::cmp::Reverse(entry.0));
    found
        .into_iter()
        .take(MAX_LISTED_FILES)
        .map(|(_, path)| path)
        .collect()
}

/// The first `max` bytes of a file, as text.
fn head_text(path: &Path, max: u64) -> String {
    let mut bytes = Vec::new();
    if let Ok(file) = std::fs::File::open(path) {
        let _ = file.take(max).read_to_end(&mut bytes);
    }
    String::from_utf8_lossy(&bytes).into_owned()
}

/// Whether a Claude Code transcript is a headless `claude -p` session (its
/// first `entrypoint` names the SDK): Orchevia's own steps among them.
fn claude_headless(path: &Path) -> bool {
    const NEEDLE: &str = r#""entrypoint":""#;
    let head = head_text(path, MAX_CLAUDE_HEAD_BYTES);
    head.find(NEEDLE)
        .is_some_and(|at| head[at + NEEDLE.len()..].starts_with("sdk"))
}

/// Text in a message's `content`: a string, or `{type: "text", text}` parts.
pub(crate) fn content_text(content: &serde_json::Value) -> Option<String> {
    match content {
        serde_json::Value::String(text) => Some(text.clone()),
        serde_json::Value::Array(parts) => {
            let texts: Vec<&str> = parts
                .iter()
                .filter(|p| {
                    p.get("type")
                        .and_then(|t| t.as_str())
                        .is_none_or(|t| t == "text" || t == "input_text")
                })
                .filter_map(|p| p.get("text").and_then(|t| t.as_str()))
                .collect();
            (!texts.is_empty()).then(|| texts.join("\n"))
        }
        _ => None,
    }
}

/// What the person typed in a line of a Claude Code transcript.
fn claude_prompt(line: &str) -> Option<(String, serde_json::Value)> {
    // Parse only the person's lines, not the long tool output ones.
    if !line.contains(r#""type":"user""#) {
        return None;
    }
    let value: serde_json::Value = serde_json::from_str(line).ok()?;
    let is = |name: &str| value.get(name).and_then(|m| m.as_bool()) == Some(true);
    let text = |name: &str| value.get(name).and_then(|m| m.as_str());
    // Not the person typing: notes, a subagent's prompts, a headless
    // `claude -p` run (Orchevia's own steps among them), or a turn that a
    // schedule or a finished task began.
    if text("type") != Some("user")
        || is("isMeta")
        || is("isSidechain")
        || is("isCompactSummary")
        || text("entrypoint").is_some_and(|e| e.starts_with("sdk"))
        || text("turnOrigin").is_some_and(|from| from != "human")
    {
        return None;
    }
    let message = value.get("message")?;
    if message.get("role").and_then(|r| r.as_str()) != Some("user") {
        return None;
    }
    let text = message.get("content").and_then(content_text)?;
    Some((text, value))
}

/// Claude Code: session transcripts per project, else the prompt history.
fn claude_prompts(home: &Path) -> Harvest {
    let mut harvest = Harvest::default();
    let projects_dir = home.join(".claude/projects");
    let mut read = 0;
    // A continued conversation repeats the lines of the one before.
    let mut seen = HashSet::new();
    for file in newest_files(&projects_dir, 1, &|name| name.ends_with(".jsonl")) {
        harvest.found = true;
        if read >= MAX_SESSION_FILES {
            break;
        }
        if claude_headless(&file) {
            continue;
        }
        read += 1;
        let before = harvest.prompts.len();
        for line in tail_lines(&file, MAX_SESSION_TAIL_BYTES).iter().rev() {
            if harvest.full() {
                break;
            }
            let Some((text, value)) = claude_prompt(line) else {
                continue;
            };
            let at = time_of(&value);
            if at.is_some() && !seen.insert((at, text.clone())) {
                continue;
            }
            harvest.push(&text, at, value.get("cwd").and_then(|c| c.as_str()));
        }
        harvest.opened(before, fits(&file, MAX_SESSION_TAIL_BYTES));
        // The question that began a long conversation is far above its end.
        if !harvest.full() && !fits(&file, MAX_SESSION_TAIL_BYTES) {
            let head = head_text(&file, MAX_HEADER_BYTES);
            let first = head
                .lines()
                .filter_map(claude_prompt)
                .find(|(text, _)| typed(text));
            if let Some((text, value)) = first {
                let at = time_of(&value);
                if at.is_none() || seen.insert((at, text.clone())) {
                    let before = harvest.prompts.len();
                    harvest.push(&text, at, value.get("cwd").and_then(|c| c.as_str()));
                    harvest.opened(before, true);
                }
            }
        }
        // A folder counts only when the person typed something there.
        if harvest.prompts.len() > before {
            if let Some(project) = file.parent().and_then(|p| p.file_name()) {
                harvest
                    .projects
                    .insert(format!("claude:{}", project.to_string_lossy()));
            }
        }
        if harvest.full() {
            break;
        }
    }
    if harvest.prompts.is_empty() {
        let history = home.join(".claude/history.jsonl");
        if history.is_file() {
            harvest.found = true;
        }
        for line in tail_lines(&history, MAX_TAIL_BYTES).iter().rev() {
            let Ok(value) = serde_json::from_str::<serde_json::Value>(line) else {
                continue;
            };
            if let Some(project) = value.get("project").and_then(|p| p.as_str()) {
                harvest.projects.insert(format!("claude:{project}"));
            }
            if let Some(text) = value.get("display").and_then(|d| d.as_str()) {
                let folder = value.get("project").and_then(|p| p.as_str());
                harvest.push(text, time_of(&value), folder);
            }
        }
    }
    harvest
}

/// Codex: session rollouts, else the prompt history. Newer rollouts record
/// a prompt as a user `message` item; older ones also as a `user_message`
/// event, which is preferred so a prompt counts once.
fn codex_prompts(home: &Path) -> Harvest {
    let mut harvest = Harvest::default();
    let sessions = home.join(".codex/sessions");
    let keep = |name: &str| name.starts_with("rollout-") && name.ends_with(".jsonl");
    let mut read = 0;
    for file in newest_files(&sessions, 4, &keep) {
        harvest.found = true;
        if read >= MAX_SESSION_FILES {
            break;
        }
        // Skip headless `codex exec` sessions (Orchevia's own steps among
        // them): their prompts were not typed by the person.
        let header = head_line(&file, MAX_HEADER_BYTES)
            .and_then(|line| serde_json::from_str::<serde_json::Value>(&line).ok());
        let meta = header.as_ref().and_then(|v| v.get("payload"));
        let field = |name: &str| meta.and_then(|p| p.get(name)).and_then(|v| v.as_str());
        // Codex also asks itself, for example to check a command.
        let itself = meta
            .and_then(|p| p.get("source"))
            .is_some_and(|source| source.is_object())
            || field("thread_source").is_some_and(|from| from != "user");
        if itself || field("originator") == Some("codex_exec") || field("source") == Some("exec") {
            continue;
        }
        read += 1;
        let mut folder = field("cwd").map(str::to_string);
        if let Some(cwd) = &folder {
            harvest.projects.insert(format!("codex:{cwd}"));
        }
        let mut events = Vec::new();
        let mut items = Vec::new();
        for line in tail_lines(&file, MAX_SESSION_TAIL_BYTES) {
            let wanted = line.contains("session_meta")
                || line.contains("user_message")
                || line.contains(r#""role":"user""#);
            if !wanted {
                continue;
            }
            let Ok(value) = serde_json::from_str::<serde_json::Value>(&line) else {
                continue;
            };
            let Some(payload) = value.get("payload") else {
                continue;
            };
            let kind = payload.get("type").and_then(|t| t.as_str());
            match value.get("type").and_then(|t| t.as_str()) {
                Some("session_meta") => {
                    if let Some(cwd) = payload.get("cwd").and_then(|c| c.as_str()) {
                        harvest.projects.insert(format!("codex:{cwd}"));
                        folder = Some(cwd.to_string());
                    }
                }
                Some("event_msg") if kind == Some("user_message") => {
                    if let Some(text) = payload.get("message").and_then(|m| m.as_str()) {
                        events.push((text.to_string(), time_of(&value)));
                    }
                }
                Some("response_item")
                    if kind == Some("message")
                        && payload.get("role").and_then(|r| r.as_str()) == Some("user") =>
                {
                    if let Some(text) = payload.get("content").and_then(content_text) {
                        items.push((text, time_of(&value)));
                    }
                }
                _ => {}
            }
        }
        let prompts = if events.is_empty() { items } else { events };
        let before = harvest.prompts.len();
        for (text, at) in prompts.iter().rev() {
            harvest.push(text, *at, folder.as_deref());
        }
        harvest.opened(before, fits(&file, MAX_SESSION_TAIL_BYTES));
        if harvest.full() {
            break;
        }
    }
    if harvest.prompts.is_empty() {
        let history = home.join(".codex/history.jsonl");
        if history.is_file() {
            harvest.found = true;
        }
        for line in tail_lines(&history, MAX_TAIL_BYTES).iter().rev() {
            let Ok(value) = serde_json::from_str::<serde_json::Value>(line) else {
                continue;
            };
            if let Some(text) = value.get("text").and_then(|t| t.as_str()) {
                harvest.push(text, time_of(&value), None);
            }
        }
    }
    harvest
}

/// Gemini CLI: each project's `logs.json` and its saved chats (JSON or
/// JSON Lines, depending on the version).
fn gemini_prompts(home: &Path) -> Harvest {
    let mut harvest = Harvest::default();
    let root = home.join(".gemini/tmp");
    let keep = |name: &str| {
        name == "logs.json"
            || (name.starts_with("session-")
                && (name.ends_with(".json") || name.ends_with(".jsonl")))
    };
    for file in newest_files(&root, 2, &keep)
        .into_iter()
        .take(MAX_SESSION_FILES)
    {
        harvest.found = true;
        if let Some(project) = file
            .ancestors()
            .find(|p| p.parent() == Some(root.as_path()))
            .and_then(|p| p.file_name())
        {
            harvest
                .projects
                .insert(format!("gemini:{}", project.to_string_lossy()));
        }
        let messages: Vec<serde_json::Value> =
            if file.extension().and_then(|e| e.to_str()) == Some("jsonl") {
                tail_lines(&file, MAX_SESSION_TAIL_BYTES)
                    .iter()
                    .filter_map(|line| serde_json::from_str(line).ok())
                    .collect()
            } else {
                let small = std::fs::metadata(&file).is_ok_and(|m| m.len() <= MAX_TAIL_BYTES);
                let value = small
                    .then(|| std::fs::read_to_string(&file).ok())
                    .flatten()
                    .and_then(|text| serde_json::from_str::<serde_json::Value>(&text).ok());
                match value {
                    Some(serde_json::Value::Array(items)) => items,
                    Some(other) => other
                        .get("messages")
                        .and_then(|m| m.as_array())
                        .cloned()
                        .unwrap_or_default(),
                    None => Vec::new(),
                }
            };
        let before = harvest.prompts.len();
        for message in messages.iter().rev() {
            if message.get("type").and_then(|t| t.as_str()) != Some("user") {
                continue;
            }
            if let Some(text) = message
                .get("message")
                .or_else(|| message.get("content"))
                .and_then(content_text)
            {
                harvest.push(&text, time_of(message), None);
            }
        }
        // `logs.json` holds many conversations.
        let one = file.file_name().is_some_and(|name| name != "logs.json");
        harvest.opened(before, one && fits(&file, MAX_SESSION_TAIL_BYTES));
        if harvest.full() {
            break;
        }
    }
    harvest
}

/// The newest shell commands from zsh, bash and fish histories.
fn shell_commands(home: &Path) -> (bool, Vec<String>) {
    let mut found = false;
    let mut commands = Vec::new();
    for (path, fish) in [
        (home.join(".zsh_history"), false),
        (home.join(".zhistory"), false),
        (home.join(".bash_history"), false),
        (home.join(".local/share/fish/fish_history"), true),
    ] {
        if !path.is_file() {
            continue;
        }
        found = true;
        let mut lines: Vec<String> = tail_lines(&path, MAX_TAIL_BYTES)
            .into_iter()
            .filter_map(|line| {
                if fish {
                    line.strip_prefix("- cmd: ").map(str::to_string)
                } else if let Some(rest) = line.strip_prefix(": ") {
                    // zsh extended history: `: 1712345678:0;git status`.
                    rest.split_once(';').map(|(_, cmd)| cmd.to_string())
                } else {
                    Some(line)
                }
            })
            .filter(|line| !line.trim().is_empty())
            .collect();
        let keep = lines.len().saturating_sub(MAX_COMMANDS);
        commands.extend(lines.drain(keep..));
    }
    let keep = commands.len().saturating_sub(MAX_COMMANDS);
    (found, commands.split_off(keep))
}

/// The program each part of a command line runs: `sudo apt …; ffmpeg …` →
/// `apt`, `ffmpeg`. Paths are reduced to names; variable assignments and
/// wrappers (`sudo`, `env`, `time`) are skipped.
fn programs_in(line: &str) -> Vec<String> {
    let mut programs = Vec::new();
    for segment in line.split(['|', ';', '&']) {
        let program = segment.split_whitespace().find(|word| {
            !word.contains('=')
                && !matches!(
                    *word,
                    "sudo" | "env" | "time" | "nohup" | "exec" | "command" | "builtin" | "noglob"
                )
        });
        if let Some(program) = program {
            let name = crate::workflow::program_name(program);
            if !name.is_empty() {
                programs.push(name);
            }
        }
    }
    programs
}

#[cfg(test)]
mod tests {
    #[test]
    fn personal_setting_is_an_object_of_text_lists() {
        assert!(super::validate_personal_setting(r#"{"roles":["creator"],"ideas":[]}"#).is_ok());
        assert!(super::validate_personal_setting("{}").is_ok());
        for bad in [
            "",
            "[]",
            "\"text\"",
            r#"{"roles":"creator"}"#,
            r#"{"tasks":[1]}"#,
        ] {
            assert!(super::validate_personal_setting(bad).is_err(), "{bad}");
        }
    }

    use super::*;

    fn write(path: &Path, text: &str) {
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(path, text).unwrap();
    }

    fn hits(signals: &WorkSignals, id: &str) -> (u32, u32) {
        let topic = signals.topics.iter().find(|t| t.id == id).unwrap();
        (topic.prompt_hits, topic.command_hits)
    }

    #[test]
    fn nothing_is_read_unless_chosen() {
        let home = tempfile::tempdir().unwrap();
        write(
            &home.path().join(".bash_history"),
            "ffmpeg -i a.mp4 b.mp4\n",
        );
        let signals = scan_home(home.path(), ScanOptions::default()).unwrap();
        assert!(signals.sources.is_empty());
        assert_eq!(signals.commands, 0);
        assert!(signals
            .topics
            .iter()
            .all(|t| t.prompt_hits == 0 && t.command_hits == 0));
    }

    #[test]
    fn counts_topics_in_claude_codex_and_gemini_prompts() {
        let home = tempfile::tempdir().unwrap();
        let h = home.path();
        write(
            &h.join(".claude/projects/-home-me-channel/s1.jsonl"),
            &[
                r#"{"type":"user","message":{"role":"user","content":"Write a YouTube script about budget travel"}}"#,
                r#"{"type":"user","message":{"role":"user","content":[{"type":"tool_result","content":"ignored youtube"}]}}"#,
                r#"{"type":"user","isMeta":true,"message":{"role":"user","content":"youtube meta note"}}"#,
                r#"{"type":"user","message":{"role":"user","content":"<command-name>/clear</command-name>"}}"#,
                r#"{"type":"user","isSidechain":true,"message":{"role":"user","content":"Find youtube trends"}}"#,
                r#"{"type":"assistant","message":{"role":"assistant","content":"Here is a youtube script"}}"#,
                "not json",
            ]
            .join("\n"),
        );
        write(
            &h.join(".codex/sessions/2026/12/01/rollout-1.jsonl"),
            &[
                r#"{"type":"session_meta","payload":{"cwd":"/home/me/videos"}}"#,
                r#"{"type":"event_msg","payload":{"type":"user_message","message":"Make three thumbnail ideas for my next video"}}"#,
                r#"{"type":"event_msg","payload":{"type":"agent_message","message":"thumbnail"}}"#,
            ]
            .join("\n"),
        );
        write(
            &h.join(".codex/sessions/2026/12/02/rollout-2.jsonl"),
            &[
                r#"{"type":"session_meta","payload":{"cwd":"/home/me/videos"}}"#,
                r#"{"type":"response_item","payload":{"type":"message","role":"user","content":[{"type":"input_text","text":"<environment_context>cwd</environment_context>"}]}}"#,
                r#"{"type":"response_item","payload":{"type":"message","role":"user","content":[{"type":"input_text","text":"Summarize this spreadsheet of sales"}]}}"#,
                r#"{"type":"response_item","payload":{"type":"message","role":"assistant","content":[{"type":"output_text","text":"spreadsheet"}]}}"#,
            ]
            .join("\n"),
        );
        // A headless `claude -p` run (every line names the SDK entry point).
        write(
            &h.join(".claude/projects/-home-me-runs/s2.jsonl"),
            r#"{"type":"user","entrypoint":"sdk-cli","message":{"role":"user","content":"A youtube video step"}}"#,
        );
        // A headless `codex exec` session: not the person typing.
        write(
            &h.join(".codex/sessions/2026/12/03/rollout-3.jsonl"),
            &[
                r#"{"type":"session_meta","payload":{"cwd":"/home/me/runs","originator":"codex_exec","source":"exec"}}"#,
                r#"{"type":"event_msg","payload":{"type":"user_message","message":"Write a youtube video script"}}"#,
            ]
            .join("\n"),
        );
        write(
            &h.join(".gemini/tmp/def456/chats/session-1.jsonl"),
            &[
                r#"{"sessionId":"x","kind":"main"}"#,
                r#"{"type":"user","content":[{"text":"Draft a reply to this customer complaint"}]}"#,
            ]
            .join("\n"),
        );
        write(
            &h.join(".gemini/tmp/abc123/logs.json"),
            r#"[{"type":"user","message":"Plan a 5 day trip itinerary to Rome"},{"type":"model","message":"itinerary"}]"#,
        );
        let options = ScanOptions {
            ai_history: true,
            shell_history: false,
        };
        let signals = scan_home(h, options).unwrap();
        assert_eq!(signals.prompts, 5);
        // Two Claude/Gemini project folders and one Codex folder (seen twice).
        assert_eq!(signals.projects, 4);
        assert_eq!(hits(&signals, "data"), (1, 0));
        assert_eq!(hits(&signals, "support"), (1, 0));
        assert_eq!(hits(&signals, "video"), (2, 0)); // youtube script + thumbnail
        assert_eq!(hits(&signals, "travel"), (2, 0)); // travel + trip itinerary
        assert_eq!(hits(&signals, "code"), (0, 0));
        let names: Vec<_> = signals
            .sources
            .iter()
            .map(|s| (s.id.as_str(), s.found, s.items))
            .collect();
        assert_eq!(
            names,
            [("claude", true, 1), ("codex", true, 2), ("gemini", true, 2)]
        );
        let totals: Vec<u32> = signals
            .topics
            .iter()
            .map(|t| t.prompt_hits + t.command_hits)
            .collect();
        assert!(
            totals.windows(2).all(|w| w[0] >= w[1]),
            "most mentioned first"
        );
    }

    #[test]
    fn headless_sessions_do_not_use_up_the_files_read() {
        let home = tempfile::tempdir().unwrap();
        let h = home.path();
        let aged = |path: &Path, secs: u64| {
            let file = std::fs::File::options().write(true).open(path).unwrap();
            file.set_modified(std::time::UNIX_EPOCH + std::time::Duration::from_secs(secs))
                .unwrap();
        };
        let typed = h.join(".claude/projects/-home-me-trips/typed.jsonl");
        write(
            &typed,
            r#"{"type":"user","entrypoint":"cli","message":{"role":"user","content":"Plan a trip itinerary to Lisbon"}}"#,
        );
        aged(&typed, 1_000);
        let rollout = h.join(".codex/sessions/2026/01/01/rollout-typed.jsonl");
        write(
            &rollout,
            &[
                r#"{"type":"session_meta","payload":{"cwd":"/home/me/shop","originator":"codex_cli_rs"}}"#,
                r#"{"type":"event_msg","payload":{"type":"user_message","message":"Draft a reply to this customer complaint"}}"#,
            ]
            .join("\n"),
        );
        aged(&rollout, 1_000);
        // More headless runs than the files read, all newer.
        for i in 0..(MAX_SESSION_FILES + 5) {
            let run = h.join(format!(".claude/projects/-home-me-runs/run-{i}.jsonl"));
            write(
                &run,
                &[
                    r#"{"type":"session-owner"}"#,
                    r#"{"type":"user","entrypoint":"sdk-cli","message":{"role":"user","content":"Write the code review"}}"#,
                ]
                .join("\n"),
            );
            aged(&run, 2_000 + i as u64);
            let exec = h.join(format!(".codex/sessions/2026/01/02/rollout-exec-{i}.jsonl"));
            write(
                &exec,
                &[
                    r#"{"type":"session_meta","payload":{"cwd":"/home/me/runs","originator":"codex_exec"}}"#,
                    r#"{"type":"event_msg","payload":{"type":"user_message","message":"Write the code review"}}"#,
                ]
                .join("\n"),
            );
            aged(&exec, 2_000 + i as u64);
        }
        let signals = scan_home(
            h,
            ScanOptions {
                ai_history: true,
                shell_history: false,
            },
        )
        .unwrap();
        assert_eq!(signals.prompts, 2);
        // The runs folders are not counted as the person's projects.
        assert_eq!(signals.projects, 2);
        assert_eq!(hits(&signals, "travel"), (1, 0));
        assert_eq!(hits(&signals, "support"), (1, 0));
        assert_eq!(hits(&signals, "review"), (0, 0));
    }

    #[test]
    fn keywords_match_whole_words_and_phrases() {
        let text = padded(&normalize(
            "We need a pull-request. Pull Request #12, then a follow-up!",
        ));
        assert!(text.contains(&padded("pull request")));
        assert!(text.contains(&padded("follow-up")));
        // "ads" is not found inside "loads".
        assert!(!padded(&normalize("It loads fast")).contains(&padded("ads")));
    }

    #[test]
    fn reads_claude_history_when_there_are_no_transcripts() {
        let home = tempfile::tempdir().unwrap();
        write(
            &home.path().join(".claude/history.jsonl"),
            r#"{"display":"Reply to these customer complaints politely","project":"/home/me/shop"}"#,
        );
        let signals = scan_home(
            home.path(),
            ScanOptions {
                ai_history: true,
                shell_history: false,
            },
        )
        .unwrap();
        assert_eq!(hits(&signals, "support"), (1, 0));
        assert_eq!(signals.projects, 1);
    }

    #[test]
    fn shell_history_counts_known_programs_only() {
        let home = tempfile::tempdir().unwrap();
        let h = home.path();
        write(
            &h.join(".zsh_history"),
            ": 1712345678:0;git status\n: 1712345679:0;FOO=1 sudo /usr/bin/ffmpeg -i in.mov out.mp4 && yt-dlp URL\n: 1712345680:0;my-secret-tool --token abc\n",
        );
        write(
            &h.join(".local/share/fish/fish_history"),
            "- cmd: kubectl get pods\n  when: 1\n",
        );
        let signals = scan_home(
            h,
            ScanOptions {
                ai_history: false,
                shell_history: true,
            },
        )
        .unwrap();
        assert_eq!(signals.commands, 4);
        assert_eq!(hits(&signals, "video"), (0, 1));
        assert_eq!(hits(&signals, "code"), (0, 1));
        assert_eq!(hits(&signals, "devops"), (0, 1));
        let names: Vec<_> = signals.programs.iter().map(|p| p.name.as_str()).collect();
        assert!(names.contains(&"ffmpeg") && names.contains(&"yt-dlp") && names.contains(&"git"));
        // Programs outside the catalog are never reported.
        assert!(!names.contains(&"my-secret-tool"));
        assert_eq!(signals.sources.len(), 1);
        assert!(signals.sources[0].found);
    }

    #[test]
    fn missing_histories_report_not_found() {
        let home = tempfile::tempdir().unwrap();
        let signals = scan_home(
            home.path(),
            ScanOptions {
                ai_history: true,
                shell_history: true,
            },
        )
        .unwrap();
        assert_eq!(signals.sources.len(), 4);
        assert!(signals.sources.iter().all(|s| !s.found && s.items == 0));
    }

    #[test]
    fn programs_in_splits_parts_and_skips_wrappers() {
        assert_eq!(
            programs_in(r"sudo apt update; A=1 time C:\bin\FFmpeg.exe -i x | /bin/grep y"),
            ["apt", "ffmpeg", "grep"]
        );
    }

    /// `cargo test -p orchevia-core real_home_scan -- --ignored --nocapture`
    /// times a scan of this computer's own histories and prints the counts.
    #[test]
    #[ignore]
    fn real_home_scan() {
        let home = crate::paths::home().unwrap();
        let started = std::time::Instant::now();
        let signals = scan_home(
            &home,
            ScanOptions {
                ai_history: true,
                shell_history: true,
            },
        )
        .unwrap();
        let took = started.elapsed();
        for source in &signals.sources {
            println!(
                "{} found={} items={}",
                source.id, source.found, source.items
            );
        }
        for topic in signals.topics.iter().take(8) {
            println!("{} {} {}", topic.id, topic.prompt_hits, topic.command_hits);
        }
        println!("projects={} took={took:?}", signals.projects);
        assert!(took < std::time::Duration::from_secs(10));
    }

    #[test]
    fn long_files_are_read_from_their_end() {
        let home = tempfile::tempdir().unwrap();
        let path = home.path().join("big");
        let filler = "x".repeat(1024);
        let mut text = String::new();
        for _ in 0..(MAX_TAIL_BYTES / 1024 + 10) {
            text.push_str(&filler);
            text.push('\n');
        }
        text.push_str("last line\n");
        write(&path, &text);
        let lines = tail_lines(&path, MAX_TAIL_BYTES);
        assert_eq!(lines.last().map(String::as_str), Some("last line"));
        assert!(lines.iter().all(|l| l.len() <= 1024));
    }
}
