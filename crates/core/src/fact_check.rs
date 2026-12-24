//! Checking the facts in a text as a step of a workflow (v1.2.0): what the
//! person chose, what the text was compared with, and what they allowed.
//!
//! `claims.rs` compares. `engine/facts.rs` reads the sources, and an exact
//! approval (`exact.rs`) shows the result beside the words that go out.
//! Mirrored by `src/lib/fact-check.ts`.

use std::collections::HashMap;
use std::io::Read;
use std::path::{Path, PathBuf};

use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};

use crate::claims::{self, Never, Passage, Problem, Question, Report, Rule, Source, Verdict};
use crate::db::{DbResult, SqliteDb};

const MOST_SOURCES: usize = 20;
const MOST_RULES: usize = 50;
/// Files of a folder that are looked at, and that a text is compared with.
const MOST_FILES: usize = 2_000;
const MOST_FOUND: usize = 40;
/// All files of a folder that are read, in bytes.
const MOST_READ: u64 = 50 * 1024 * 1024;
/// How many versions of the sources a step keeps for its approvals.
const KEPT: usize = 4;
/// Files of a folder that hold a text.
const TEXTS: &[&str] = &["txt", "md", "csv", "tsv", "json", "html", "htm", "eml"];

/// Whether a check can read this file as a source.
pub(crate) fn is_text(path: &Path) -> bool {
    let end = path.extension().map(|end| end.to_string_lossy());
    end.is_some_and(|end| TEXTS.contains(&end.to_ascii_lowercase().as_str()))
}

/// What a source is read from.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum SourceFrom {
    /// The text itself, often the result of a step.
    #[default]
    Text,
    File,
    /// The files of a folder that name the person of the text.
    Folder,
    /// Mails in the mailbox that this workflow watches.
    Mail,
}

/// Something that facts are compared with.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FactSource {
    /// What the person calls it.
    #[serde(default)]
    pub name: String,
    #[serde(default)]
    pub from: SourceFrom,
    /// The text or the path, as a template. For mails, whose mails they are;
    /// empty means the person of the text.
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub text: String,
    /// When a text was written, as a template.
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub at: String,
    /// The customer wrote it, so it confirms nothing.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub theirs: bool,
}

/// What "Check the facts" of a data step does.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FactCheck {
    /// Whom or what the text is about, as a template.
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub about: String,
    #[serde(default)]
    pub sources: Vec<FactSource>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub rules: Vec<Rule>,
    /// Verdicts that also pass.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub pass: Vec<Verdict>,
}

/// A file or a folder that this run was not given: its value is empty, as with
/// an optional input. The check goes on without it, and says so.
pub(crate) fn not_given(source: &FactSource, vars: &HashMap<String, String>) -> bool {
    matches!(source.from, SourceFrom::File | SourceFrom::Folder)
        && !source.text.trim().is_empty()
        && crate::prompt::render_prompt_strict(&source.text, vars)
            .is_ok_and(|place| place.trim().is_empty())
}

/// What is missing in the settings. Mirrored by `factCheckProblems`.
pub fn problems(check: &FactCheck) -> Vec<String> {
    let mut found = Vec::new();
    if check.sources.is_empty() && check.rules.is_empty() {
        found.push("add at least one source to compare with.".to_string());
    }
    if check.sources.len() > MOST_SOURCES {
        found.push(format!("use at most {MOST_SOURCES} sources."));
    }
    if check.rules.len() > MOST_RULES {
        found.push(format!("use at most {MOST_RULES} rules."));
    }
    let nobody = check.about.trim().is_empty();
    for (index, source) in check.sources.iter().enumerate() {
        let name = source.name.trim();
        if name.is_empty() {
            found.push("give every source a name.".into());
            continue;
        }
        let earlier = check.sources.iter().take(index);
        if earlier.into_iter().any(|other| other.name.trim() == name) {
            found.push(format!("two sources have the name '{name}'."));
        }
        let empty = source.text.trim().is_empty();
        match source.from {
            SourceFrom::Text if empty => found.push(format!("choose the text of '{name}'.")),
            SourceFrom::File if empty => found.push(format!("choose the file of '{name}'.")),
            SourceFrom::Folder if empty => found.push(format!("choose the folder of '{name}'.")),
            SourceFrom::Folder if nobody => found.push(format!(
                "write whom the text is about, so that the right files of '{name}' are found."
            )),
            SourceFrom::Mail if empty && nobody => found.push(format!(
                "write whom the text is about, so that the right mails of '{name}' are found."
            )),
            _ => {}
        }
    }
    for rule in &check.rules {
        let says = rule.says.trim();
        if says.is_empty() {
            found.push("write every rule in your own words.".into());
            continue;
        }
        if rule.never == Never::Words && rule.words.iter().all(|word| word.trim().is_empty()) {
            found.push(format!("write the words that '{says}' does not allow."));
        }
        let known = |name: &String| check.sources.iter().any(|one| one.name == *name);
        if rule.source.as_ref().is_some_and(|name| !known(name)) {
            found.push(format!("'{says}' names a source that is not there."));
        }
    }
    found
}

/// Every template of the settings.
pub fn templates(check: &FactCheck) -> Vec<&str> {
    let sources = check.sources.iter();
    let sources = sources.flat_map(|source| [source.text.as_str(), source.at.as_str()]);
    sources.chain([check.about.as_str()]).collect()
}

/// Whether a text comes from the mail that started the run. Anybody can write
/// one. Mirrored by `isMail`.
pub(crate) fn is_mail(template: &str) -> bool {
    let names = crate::prompt::referenced_variables(template);
    names.iter().any(|name| name.starts_with("input.mail"))
}

/// A text of the settings with its values.
pub(crate) fn of_text(
    source: &FactSource,
    vars: &HashMap<String, String>,
) -> Result<Source, String> {
    let filled = |template: &str| crate::prompt::render_prompt_strict(template, vars);
    let at = filled(&source.at)?;
    Ok(Source {
        name: source.name.trim().to_string(),
        text: filled(&source.text)?,
        at: Some(at.trim().to_string()).filter(|at| !at.is_empty()),
        theirs: source.theirs || is_mail(&source.text),
        ..Source::default()
    })
}

/// The sources of a check that has only texts. The others need a run.
pub fn of_texts(check: &FactCheck, vars: &HashMap<String, String>) -> Result<Evidence, String> {
    let mut sources = Vec::new();
    for source in &check.sources {
        if source.from != SourceFrom::Text {
            return Err(format!(
                "The source '{}' is only read while the workflow runs.",
                source.name
            ));
        }
        sources.push(of_text(source, vars)?);
    }
    Ok(Evidence {
        about: crate::prompt::render_prompt_strict(&check.about, vars)?,
        sources,
        rules: check.rules.clone(),
        pass: check.pass.clone(),
    })
}

/// What a text was compared with, word for word, so that changed words are
/// compared with the same.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Evidence {
    #[serde(default)]
    pub about: String,
    #[serde(default)]
    pub sources: Vec<Source>,
    #[serde(default)]
    pub rules: Vec<Rule>,
    #[serde(default)]
    pub pass: Vec<Verdict>,
}

impl Evidence {
    pub fn check(&self, text: &str) -> Report {
        let about = self.about.trim();
        claims::check(&Question {
            text,
            about: (!about.is_empty()).then_some(about),
            sources: &self.sources,
            rules: &self.rules,
            pass: &self.pass,
        })
    }

    pub(crate) fn name(&self) -> String {
        crate::actions::digest(&[&serde_json::to_string(self).unwrap_or_default()])
    }
}

/// Something that a person let through once, and why.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Allowed {
    /// Names the fact or the rule in the report.
    pub key: String,
    pub words: String,
    /// What the report said about it.
    pub why: String,
    pub note: String,
}

/// What the person wants to let through this one time.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Allow {
    /// The step that sends the words.
    pub node_id: String,
    /// The step that checked them. Another check can find something else in the
    /// same words, and needs its own reason.
    #[serde(default)]
    pub check: String,
    pub key: String,
    pub note: String,
}

/// The checked words of an action. Mirrored by `TextCheck`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TextCheck {
    /// The step that checks.
    pub node_id: String,
    pub step: String,
    pub report: Report,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub pass: Vec<Verdict>,
    /// Names what is kept of the sources.
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub evidence: String,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub allowed: Vec<Allowed>,
}

impl TextCheck {
    /// What nobody let through.
    pub fn open(&self) -> Vec<Problem> {
        let mut found = self.report.problems(&self.pass);
        found.retain(|one| !self.allowed.iter().any(|allowed| allowed.key == one.key));
        found
    }
}

/// Why a text that waits for its yes cannot go out as it is.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NotReady {
    pub why: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub passage: Option<Passage>,
}

/// One sentence about the first problem, for a step or a list.
pub(crate) fn why_not(report: &Report, open: &[Problem]) -> Option<NotReady> {
    let first = open.first()?;
    if let Some(back) = report
        .taken_back
        .as_ref()
        .filter(|one| one.key == first.key)
    {
        return Some(NotReady {
            why: back.why.clone(),
            passage: Some(back.passage.clone()),
        });
    }
    let claim = report.claims.iter().find(|claim| claim.key == first.key);
    let more = match open.len() - 1 {
        0 => String::new(),
        1 => " One more is open.".into(),
        more => format!(" {more} more are open."),
    };
    let words = if first.words.is_empty() {
        String::new()
    } else {
        format!("“{}”: ", first.words)
    };
    Some(NotReady {
        why: format!("{words}{}{more}", first.why),
        passage: claim.and_then(|claim| claim.passages.last().cloned()),
    })
}

// --- a folder

/// A file of a folder, before it is read.
struct Found {
    path: PathBuf,
    name: String,
    changed: std::time::SystemTime,
    size: u64,
}

/// The files of a folder that name the person, newest first, and what was left
/// out in words.
pub(crate) fn of_folder(
    folder: &Path,
    source: &FactSource,
    about: &str,
) -> Result<(Vec<Source>, Vec<String>), String> {
    let mut notes = Vec::new();
    let cannot = |why: String| format!("The source '{}' cannot be read: {why}", source.name);
    let entries = std::fs::read_dir(folder)
        .map_err(|error| cannot(format!("{} ({error})", crate::paths::with_slashes(folder))))?;
    let mut files: Vec<Found> = Vec::new();
    for entry in entries {
        let entry = entry.map_err(|error| cannot(error.to_string()))?;
        let name = entry.file_name().to_string_lossy().into_owned();
        let path = entry.path();
        let end = path.extension().map(|end| end.to_string_lossy());
        let end = end.map(|end| end.to_ascii_lowercase()).unwrap_or_default();
        if name.starts_with(['.', '~']) || !TEXTS.contains(&end.as_str()) {
            continue;
        }
        // A link in the folder can lead anywhere, so it is not followed.
        let Ok(meta) = entry.metadata() else { continue };
        if meta.is_file() {
            files.push(Found {
                path,
                name,
                changed: meta.modified().unwrap_or(std::time::UNIX_EPOCH),
                size: meta.len(),
            });
        }
    }
    files.sort_by(|a, b| b.changed.cmp(&a.changed).then_with(|| a.name.cmp(&b.name)));
    if files.len() > MOST_FILES {
        notes.push(format!(
            "'{}' has {} files. Only the newest {MOST_FILES} were looked at.",
            source.name,
            files.len()
        ));
        files.truncate(MOST_FILES);
    }
    let mut left = MOST_READ;
    let mut found = Vec::new();
    for file in files {
        if file.size > left {
            notes.push(format!(
                "'{}' is too large to read all of it. Older files were left out.",
                source.name
            ));
            break;
        }
        left -= file.size;
        let one = if file.name.to_ascii_lowercase().ends_with(".eml") {
            bytes_of(&file.path).map(|raw| a_mail(source, &file.name, &raw))
        } else {
            let read = crate::file_step::read(&crate::file_step::Place {
                path: file.path.clone(),
                within: Some(folder.to_path_buf()),
                copy: None,
            });
            read.ok().map(|done| Source {
                name: format!("{}: {}", source.name, file.name),
                text: done.text,
                at: Some(local(file.changed.into())),
                saved: true,
                by: None,
                theirs: source.theirs,
            })
        };
        let Some(one) = one else {
            notes.push(format!("{} could not be read.", file.name));
            continue;
        };
        let by = one.by.as_deref().unwrap_or("");
        if !claims::mentions(&format!("{} {by} {}", file.name, one.text), about) {
            continue;
        }
        if found.len() == MOST_FOUND {
            notes.push(format!(
                "More than {MOST_FOUND} files of '{}' name “{}”. Only the newest were compared.",
                source.name,
                about.trim()
            ));
            break;
        }
        found.push(one);
    }
    Ok((found, notes))
}

/// The files that a check read, so that a later look can tell whether they
/// still say the same.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct LookedAt {
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub files: Vec<crate::exact::Source>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub folders: Vec<ReadFolder>,
}

/// What the files of a folder say about a person.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ReadFolder {
    pub name: String,
    pub place: String,
    pub about: String,
    pub version: String,
}

/// Names what a folder says about a person now. Empty when it is not there.
pub(crate) fn folder_version(folder: &Path, about: &str) -> String {
    let source = FactSource::default();
    let Ok((found, _)) = of_folder(folder, &source, about) else {
        return String::new();
    };
    let words = found.iter().flat_map(|one| [&*one.name, &*one.text]);
    crate::actions::digest(&words.collect::<Vec<_>>())
}

/// One file as a source, with the time at which it was saved.
pub(crate) fn of_file(
    place: &crate::file_step::Place,
    source: &FactSource,
) -> Result<Source, String> {
    let name = source.name.trim();
    let mail = place.path.extension().is_some_and(|end| end == "eml");
    if mail {
        let read = std::fs::read(&place.path);
        let raw = read.map_err(|error| format!("The source '{name}' cannot be read: {error}"))?;
        return Ok(Source {
            name: name.into(),
            ..a_mail(source, "", &raw)
        });
    }
    let changed = std::fs::metadata(&place.path).and_then(|meta| meta.modified());
    Ok(Source {
        name: name.into(),
        text: crate::file_step::read(place)?.text,
        at: changed.ok().map(|at| local(at.into())),
        saved: true,
        by: None,
        theirs: source.theirs,
    })
}

/// The bytes of a file, never of one that a link leads to.
fn bytes_of(path: &Path) -> Option<Vec<u8>> {
    let mut options = std::fs::OpenOptions::new();
    let file = crate::paths::open_itself(options.read(true), path).ok()?;
    let mut bytes = Vec::new();
    file.take(MOST_READ).read_to_end(&mut bytes).ok()?;
    Some(bytes)
}

pub(crate) fn local(at: chrono::DateTime<chrono::Utc>) -> String {
    let at = at.with_timezone(&chrono::Local);
    at.to_rfc3339_opts(chrono::SecondsFormat::Secs, false)
}

/// A saved mail. Like every mail, it confirms nothing: anybody can write one.
fn a_mail(source: &FactSource, name: &str, raw: &[u8]) -> Source {
    let mail = crate::mailbox::read(raw);
    let sent = mail_parser::MessageParser::default()
        .parse_headers(raw)
        .and_then(|headers| headers.date().map(|date| date.to_rfc3339()));
    Source {
        name: format!("{}: {name}", source.name),
        text: format!("{}\n\n{}", mail.subject, mail.text),
        at: sent,
        saved: false,
        by: Some(mail.from).filter(|from| !from.is_empty()),
        theirs: true,
    }
}

// --- what a step keeps

/// The sources of the checks that an approval shows. They go with their run.
pub(crate) const TABLE: &str = "CREATE TABLE IF NOT EXISTS fact_sources (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    run_id TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
    node_id TEXT NOT NULL,
    name TEXT NOT NULL,
    kept TEXT NOT NULL,
    created_at TEXT NOT NULL,
    UNIQUE (run_id, node_id, name)
);";

pub(crate) fn kept_in(
    conn: &Connection,
    run_id: &str,
    node_id: &str,
    name: &str,
) -> DbResult<Option<Evidence>> {
    let kept: Option<String> = conn
        .query_row(
            "SELECT kept FROM fact_sources WHERE run_id = ?1 AND node_id = ?2 AND name = ?3",
            params![run_id, node_id, name],
            |row| row.get(0),
        )
        .optional()?;
    Ok(kept.and_then(|kept| serde_json::from_str(&kept).ok()))
}

impl SqliteDb {
    /// Keep what a text was compared with. Gives back its name.
    pub(crate) fn keep_evidence(
        &self,
        run_id: &str,
        node_id: &str,
        evidence: &Evidence,
    ) -> DbResult<String> {
        let name = evidence.name();
        let mut conn = self.connection()?;
        let tx = conn.transaction()?;
        tx.execute(
            "INSERT OR REPLACE INTO fact_sources (run_id, node_id, name, kept, created_at)
             VALUES (?1, ?2, ?3, ?4, ?5)",
            params![
                run_id,
                node_id,
                name,
                serde_json::to_string(evidence)?,
                chrono::Utc::now().to_rfc3339()
            ],
        )?;
        tx.execute(
            "DELETE FROM fact_sources WHERE run_id = ?1 AND node_id = ?2 AND id NOT IN (
               SELECT id FROM fact_sources WHERE run_id = ?1 AND node_id = ?2
               ORDER BY id DESC LIMIT ?3)",
            params![run_id, node_id, KEPT as i64],
        )?;
        tx.commit()?;
        Ok(name)
    }

    pub(crate) fn evidence(
        &self,
        run_id: &str,
        node_id: &str,
        name: &str,
    ) -> DbResult<Option<Evidence>> {
        kept_in(&*self.connection()?, run_id, node_id, name)
    }
}

#[cfg(test)]
#[path = "fact_check_tests.rs"]
mod tests;
