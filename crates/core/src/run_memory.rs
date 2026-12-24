//! Run memory (v0.5.0): what earlier runs did, carried into later ones.
//!
//! A memory is a named, local notebook, such as "Epic PAY-120". A run that
//! continues a memory gives each of its AI steps a bounded "Memory from
//! earlier runs" section, and when the run ends Orchevia adds an entry built
//! from what the run recorded: its inputs, each step's status with an excerpt
//! of what it said, the files agents changed and the links they reported.
//! Nothing is guessed and nothing leaves the machine.
//!
//! Long memories stay within their character budget in two ways. Rendering
//! always shortens the oldest entries to one-line digests first (and leaves
//! out the oldest digests if needed), so a run never gets more than the
//! budget. A memory may also name a summarizer profile: when its entries
//! outgrow the budget, that CLI rewrites the editable summary to include the
//! older runs, which are then marked as folded in, as AI tools compact a long
//! conversation. Every entry and the summary stay visible and editable.

use serde::{Deserialize, Serialize};
use std::collections::HashMap;

use crate::db::{StoredNodeResult, StoredRun};
use crate::workflow::{NodeKind, Workflow};

pub const MAX_NAME_CHARS: usize = 80;
pub const MAX_SUMMARY_CHARS: usize = 16_000;
pub const MAX_ENTRY_CHARS: usize = 6_000;
pub const MIN_BUDGET_CHARS: u32 = 2_000;
pub const MAX_BUDGET_CHARS: u32 = 32_000;
pub const DEFAULT_BUDGET_CHARS: u32 = 8_000;
/// Entries kept per memory; beyond it the oldest folded ones go first.
pub const MAX_ENTRIES: usize = 200;
/// The newest entries a compaction leaves as they are.
pub const KEEP_LATEST: usize = 2;
/// Characters of a step's output an entry keeps.
const AGENT_EXCERPT_CHARS: usize = 600;
const COMMAND_EXCERPT_CHARS: usize = 300;
const DIGEST_LINE_CHARS: usize = 160;
/// The newest run keeps at least this much when it is cut to fit.
const MIN_NEWEST_CHARS: usize = 200;
/// What one older run's line takes, at most (stamp, names and the digest).
const DIGEST_ROOM: usize = DIGEST_LINE_CHARS + 80;
const MAX_FILES: usize = 20;
const MAX_LINKS: usize = 10;

fn default_budget() -> u32 {
    DEFAULT_BUDGET_CHARS
}

/// A named memory and its settings.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Memory {
    pub id: String,
    pub name: String,
    /// Editable running summary; a summarizer profile rewrites it.
    #[serde(default)]
    pub summary: String,
    /// Characters a run receives from this memory at most.
    #[serde(default = "default_budget")]
    pub budget_chars: u32,
    /// Profile whose CLI compacts older entries into the summary.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub summarizer_profile_id: Option<String>,
    /// Why the last automatic compaction failed, until one succeeds.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub last_compaction_error: Option<String>,
    /// Read-only: how many entries it holds.
    #[serde(default)]
    pub entry_count: u32,
    /// Read-only: when the newest entry was added.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub last_entry_at: Option<String>,
    #[serde(default)]
    pub created_at: String,
    #[serde(default)]
    pub updated_at: String,
    /// Input only: the summary the editor loaded. A save whose summary is
    /// unchanged from it keeps whatever the summary is now (a summarizer may
    /// have folded runs in meanwhile); a changed summary over a newer one is
    /// refused instead of undoing that compaction.
    #[serde(default, skip_serializing)]
    pub summary_base: Option<String>,
}

/// One run's notes in a memory.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MemoryEntry {
    pub id: i64,
    pub memory_id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub run_id: Option<String>,
    #[serde(default)]
    pub workflow_name: String,
    #[serde(default)]
    pub status: String,
    pub text: String,
    /// Already part of the summary: kept for reference, not sent to runs.
    #[serde(default)]
    pub folded: bool,
    pub created_at: String,
}

/// A memory with its entries (oldest first) and what the next run receives.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MemoryDetail {
    pub memory: Memory,
    pub entries: Vec<MemoryEntry>,
    pub preview: String,
}

/// The memory a run continues, captured when it starts so retries, approvals
/// and restarts all see the same text.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RunMemory {
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub text: String,
}

/// Lower-case, trimmed, inner spaces collapsed: two names that read the same
/// are the same memory.
pub fn name_key(name: &str) -> String {
    name.split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .to_lowercase()
}

/// A memory name as saved, or why it cannot be one.
pub fn clean_name(name: &str) -> Result<String, String> {
    let name = name.split_whitespace().collect::<Vec<_>>().join(" ");
    if name.is_empty() {
        return Err("Name the memory.".into());
    }
    if name.chars().count() > MAX_NAME_CHARS {
        return Err(format!(
            "A memory name can be at most {MAX_NAME_CHARS} characters."
        ));
    }
    if name.chars().any(char::is_control) || name.contains("{{") {
        return Err("A memory name cannot hold line breaks or {{…}} variables.".into());
    }
    Ok(name)
}

/// Why a memory's settings cannot be saved, if they cannot.
pub fn validate_memory(memory: &Memory) -> Result<(), String> {
    clean_name(&memory.name)?;
    if memory.summary.chars().count() > MAX_SUMMARY_CHARS {
        return Err(format!(
            "The summary can be at most {MAX_SUMMARY_CHARS} characters."
        ));
    }
    if !(MIN_BUDGET_CHARS..=MAX_BUDGET_CHARS).contains(&memory.budget_chars) {
        return Err(format!(
            "A run can receive {MIN_BUDGET_CHARS}–{MAX_BUDGET_CHARS} characters of memory."
        ));
    }
    Ok(())
}

/// Characters, not bytes: `text` cut to `max` with an ellipsis.
fn head(text: &str, max: usize) -> String {
    if text.chars().count() <= max {
        return text.to_string();
    }
    let mut out: String = text.chars().take(max.saturating_sub(1)).collect();
    out.push('…');
    out
}

/// The last `max` characters, marked as cut at the start.
fn tail(text: &str, max: usize) -> String {
    let count = text.chars().count();
    if count <= max {
        return text.to_string();
    }
    let mut out = String::from("…");
    out.extend(text.chars().skip(count - max.saturating_sub(1)));
    out
}

/// `text` cut to `max` characters keeping both ends.
fn ends(text: &str, max: usize) -> String {
    let chars: Vec<char> = text.chars().collect();
    if chars.len() <= max {
        return text.to_string();
    }
    let marker = "\n…\n";
    let room = max.saturating_sub(marker.chars().count());
    let first = room.div_ceil(2);
    let last = room - first;
    let mut out: String = chars[..first].iter().collect();
    out.push_str(marker);
    out.extend(&chars[chars.len() - last..]);
    out
}

/// Blank lines collapsed and each line trimmed, so excerpts stay compact.
fn compact_lines(text: &str) -> String {
    text.lines()
        .map(str::trim_end)
        .filter(|line| !line.trim().is_empty())
        .collect::<Vec<_>>()
        .join("\n")
}

/// One line for a digest or a value.
fn one_line(text: &str) -> String {
    text.split_whitespace().collect::<Vec<_>>().join(" ")
}

/// `2026-11-30T14:02:11Z` as `2026-11-30 14:02 UTC`.
fn stamp(created_at: &str) -> String {
    let short: String = created_at.chars().take(16).collect();
    if short.chars().count() < 16 {
        return created_at.to_string();
    }
    format!("{} UTC", short.replace('T', " "))
}

/// Opaque tokens a run's output might contain, replaced before they are
/// stored: known key prefixes and long unbroken mixed runs. Git commit ids
/// (40 or 64 lower-case hex) stay, because later runs need them.
pub fn scrub_secrets(text: &str) -> String {
    const PREFIXES: &[&str] = &[
        "ghp_",
        "gho_",
        "ghu_",
        "ghs_",
        "ghr_",
        "github_pat_",
        "glpat-",
        "xoxb-",
        "xoxp-",
        "xoxa-",
        "sk-",
        "sk_live_",
        "rk_live_",
        "AKIA",
        "ASIA",
        "AIza",
    ];
    let mut out = String::with_capacity(text.len());
    let mut word = String::new();
    let flush = |word: &mut String, out: &mut String| {
        if !word.is_empty() {
            let is_sha = (word.len() == 40 || word.len() == 64)
                && word
                    .chars()
                    .all(|c| c.is_ascii_digit() || ('a'..='f').contains(&c));
            let known = PREFIXES
                .iter()
                .any(|p| word.starts_with(p) && word.len() >= p.len() + 12);
            // A long unbroken run of letters and digits; names built from short
            // words (`feature-pay-121-add-refund`, a UUID, a test name) stay.
            let commit_id = |part: &str| {
                (part.len() == 40 || part.len() == 64)
                    && part
                        .chars()
                        .all(|c| c.is_ascii_digit() || ('a'..='f').contains(&c))
            };
            let opaque = word.len() >= 32
                && word.split(['-', '_']).any(|part| {
                    part.len() >= 24
                        && !commit_id(part)
                        && part.chars().any(|c| c.is_ascii_digit())
                        && part.chars().any(|c| c.is_ascii_alphabetic())
                });
            if known || (opaque && !is_sha) {
                out.push_str("[redacted]");
            } else {
                out.push_str(word);
            }
            word.clear();
        }
    };
    for ch in text.chars() {
        if ch.is_ascii_alphanumeric() || ch == '_' || ch == '-' {
            word.push(ch);
        } else {
            flush(&mut word, &mut out);
            out.push(ch);
        }
    }
    flush(&mut word, &mut out);
    out
}

/// `https://user:secret@host/…` without the `user:secret@`.
pub fn strip_url_credentials(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut rest = text;
    while let Some(at) = rest.find("://") {
        let (before, after) = rest.split_at(at + 3);
        out.push_str(before);
        let end = after
            .find(|c: char| matches!(c, '/' | '?' | '#' | '"' | '\'') || c.is_whitespace())
            .unwrap_or(after.len());
        let authority = &after[..end];
        if let Some(i) = authority.rfind('@') {
            out.push_str(&authority[i + 1..]);
        } else {
            out.push_str(authority);
        }
        rest = &after[end..];
    }
    out.push_str(rest);
    out
}

/// Control characters (a NUL from `find -print0`, terminal escapes) become
/// spaces: a prompt holding them could not be passed to some CLIs.
pub fn strip_controls(text: &str) -> String {
    text.chars()
        .map(|c| {
            if c.is_control() && c != '\n' && c != '\t' {
                ' '
            } else {
                c
            }
        })
        .collect()
}

/// The words of an input name: `dbPassword`, `db_password` and `DB-PASSWORD`
/// all read `db password`.
fn name_words(name: &str) -> Vec<String> {
    let mut words: Vec<String> = Vec::new();
    let mut word = String::new();
    let mut previous_lower = false;
    for c in name.chars() {
        if !c.is_ascii_alphanumeric() {
            if !word.is_empty() {
                words.push(std::mem::take(&mut word));
            }
            previous_lower = false;
            continue;
        }
        if c.is_ascii_uppercase() && previous_lower && !word.is_empty() {
            words.push(std::mem::take(&mut word));
        }
        previous_lower = c.is_ascii_lowercase() || c.is_ascii_digit();
        word.push(c.to_ascii_lowercase());
    }
    if !word.is_empty() {
        words.push(word);
    }
    words
}

/// Inputs whose values are never copied into a memory: a word such as
/// `password`, `token` or `secret`, or a pair such as `api key` (`author` and
/// `ticketKey` are not).
pub(crate) fn sensitive_input(name: &str) -> bool {
    const WORDS: &[&str] = &[
        "password",
        "passwd",
        "pwd",
        "passphrase",
        "secret",
        "secrets",
        "token",
        "tokens",
        "apikey",
        "credential",
        "credentials",
        "auth",
        "authorization",
        "cookie",
        "cookies",
        "privatekey",
        "pat",
    ];
    const PAIRS: &[(&str, &str)] = &[
        ("api", "key"),
        ("private", "key"),
        ("access", "key"),
        ("secret", "key"),
        ("license", "key"),
        ("signing", "key"),
        ("encryption", "key"),
        ("ssh", "key"),
        ("deploy", "key"),
        ("client", "secret"),
    ];
    let words = name_words(name);
    words.iter().any(|w| WORDS.contains(&w.as_str()))
        || words
            .windows(2)
            .any(|pair| PAIRS.contains(&(pair[0].as_str(), pair[1].as_str())))
}

/// Everything a memory stores goes through this: control characters,
/// credentials in links and token-shaped text are removed.
fn clean_for_memory(text: &str) -> String {
    scrub_secrets(&strip_url_credentials(&strip_controls(text)))
}

fn kind_label(kind: NodeKind) -> &'static str {
    match kind {
        NodeKind::Agent => "AI step",
        NodeKind::Command => "command",
        NodeKind::Approval => "approval",
        NodeKind::Condition => "condition",
        NodeKind::Git => "Git",
        NodeKind::GitHub => "GitHub",
        NodeKind::Ticket => "ticket",
        NodeKind::Mcp => "MCP tool",
        NodeKind::Workflow => "workflow",
        NodeKind::Http => "web page or service",
        NodeKind::Data => "list",
        NodeKind::Wait => "wait",
        NodeKind::Message => "message",
        NodeKind::File => "file",
        NodeKind::Start => "start",
        NodeKind::End => "end",
    }
}

/// `https://…` links in `text`, without trailing punctuation.
fn links_in(text: &str, found: &mut Vec<String>) {
    for word in text.split_whitespace() {
        let Some(start) = word.find("https://") else {
            continue;
        };
        let link = word[start..]
            .trim_end_matches(['.', ',', ';', ':', ')', ']', '>', '"', '\'', '`', '*']);
        if link.len() > "https://".len()
            && link.chars().count() <= 200
            && !found.iter().any(|l| l == link)
        {
            found.push(link.to_string());
        }
    }
}

/// The notes a finished run adds to its memory: inputs, each step that ran
/// (its latest visit), the files agents changed and the links that came up.
pub fn build_entry(workflow: &Workflow, run: &StoredRun, rows: &[StoredNodeResult]) -> String {
    let mut out = String::new();
    let mut inputs: Vec<(&String, &String)> = run
        .inputs
        .iter()
        .filter(|(_, value)| !value.trim().is_empty())
        .collect();
    inputs.sort_by(|a, b| a.0.cmp(b.0));
    let origins = crate::outside::Origins::of_start(workflow, &run.inputs, &run.execution);
    if !inputs.is_empty() {
        let list = inputs
            .iter()
            .map(|(key, value)| {
                if sensitive_input(key) {
                    format!("{key} = [redacted]")
                } else if let Some(kind) = origins.get(&format!("input.{key}")) {
                    // Somebody else wrote it, and later prompts read these
                    // notes.
                    let text = head(&one_line(&clean_for_memory(value)), 200).to_string();
                    format!("{key} = {}", crate::outside::marked(&text, kind))
                } else {
                    format!("{key} = {}", head(&one_line(&clean_for_memory(value)), 200))
                }
            })
            .collect::<Vec<_>>()
            .join(" · ");
        out.push_str(&format!("Inputs: {list}\n"));
    }
    // Latest result per step, in the order steps first ran.
    let mut order: Vec<&str> = Vec::new();
    let mut latest: HashMap<&str, &StoredNodeResult> = HashMap::new();
    for row in rows {
        if row.status == "checked"
            || crate::questions::is_question_row(&row.status)
            || row.node_id.starts_with("__")
            || row.node_id == "run"
        {
            continue;
        }
        if !latest.contains_key(row.node_id.as_str()) {
            order.push(&row.node_id);
        }
        latest.insert(&row.node_id, row);
    }
    let mut steps = Vec::new();
    let mut files: Vec<String> = Vec::new();
    let mut links: Vec<String> = Vec::new();
    for id in order {
        let Some(row) = latest.get(id) else { continue };
        let node = workflow.nodes.iter().find(|n| n.id == id);
        let kind = node.map(|n| n.kind);
        if matches!(kind, Some(NodeKind::Start | NodeKind::End)) || row.status == "skipped" {
            continue;
        }
        let label = node
            .and_then(|n| n.label.clone())
            .filter(|l| !l.trim().is_empty())
            .unwrap_or_else(|| id.to_string());
        let mut status = row.status.clone();
        if let Some(code) = row.exit_code.filter(|c| *c != 0) {
            status.push_str(&format!(", exit {code}"));
        }
        // Cleaned before excerpting, so a cut never leaves half a token.
        let mut stdout = clean_for_memory(&row.stdout);
        if crate::second_opinion::is_kept_back(row) {
            // No later run works from an answer that did not count.
            stdout.clear();
        }
        let body = compact_lines(&stdout);
        let excerpt = match kind {
            Some(NodeKind::Agent) => head(&body, AGENT_EXCERPT_CHARS),
            Some(NodeKind::Approval) => head(&one_line(&stdout), 200),
            Some(NodeKind::Condition) => String::new(),
            _ => tail(&body, COMMAND_EXCERPT_CHARS),
        };
        let excerpt = if origins.is_text(id) && !excerpt.is_empty() {
            crate::outside::marked(&excerpt, crate::outside::Outside::Text)
        } else {
            excerpt.to_string()
        };
        let error = row
            .error
            .as_deref()
            .filter(|e| !e.trim().is_empty() && row.status != "succeeded")
            .map(|e| format!(" Error: {}", head(&one_line(&clean_for_memory(e)), 200)))
            .unwrap_or_default();
        let line = format!(
            "- {} ({}, {status}){}{error}",
            head(&one_line(&label), 80),
            kind.map(kind_label).unwrap_or("step"),
            if excerpt.is_empty() {
                String::new()
            } else {
                format!(":\n  {}", excerpt.replace('\n', "\n  "))
            }
        );
        steps.push(line);
        links_in(&stdout, &mut links);
        if let Ok(meta) = serde_json::from_str::<serde_json::Value>(&row.structured_json) {
            if let Some(list) = meta
                .get("agentDigest")
                .and_then(|d| d.get("files"))
                .and_then(|f| f.as_array())
            {
                for file in list {
                    let path = file.get("path").and_then(|p| p.as_str()).unwrap_or("");
                    let path = strip_controls(path);
                    let path = path.as_str();
                    let change = file.get("change").and_then(|c| c.as_str()).unwrap_or("");
                    if path.is_empty() {
                        continue;
                    }
                    let item = if change.is_empty() || change == "edited" {
                        path.to_string()
                    } else {
                        format!("{path} ({change})")
                    };
                    if !files.contains(&item) {
                        files.push(item);
                    }
                }
            }
            if let Some(url) = meta.get("url").and_then(|u| u.as_str()) {
                links_in(&clean_for_memory(url), &mut links);
            }
        }
    }
    if !steps.is_empty() {
        out.push_str("Steps:\n");
        out.push_str(&steps.join("\n"));
        out.push('\n');
    }
    if !files.is_empty() {
        let extra = files.len().saturating_sub(MAX_FILES);
        let mut list = files
            .into_iter()
            .take(MAX_FILES)
            .collect::<Vec<_>>()
            .join(", ");
        if extra > 0 {
            list.push_str(&format!(" and {extra} more"));
        }
        out.push_str(&format!("Files changed: {list}\n"));
    }
    if !links.is_empty() {
        let list = links
            .into_iter()
            .take(MAX_LINKS)
            .collect::<Vec<_>>()
            .join(" ");
        out.push_str(&format!("Links: {list}\n"));
    }
    if out.is_empty() {
        out.push_str("No step reported anything.\n");
    }
    head(
        &without_secrets(out.trim_end(), &run.inputs),
        MAX_ENTRY_CHARS,
    )
}

/// A run's text for a place where others may read it, such as a memory or the
/// log of a command: token-shaped text, terminal escapes and the values of
/// sensitive inputs are removed wherever a step echoed them.
pub fn without_secrets(text: &str, inputs: &HashMap<String, String>) -> String {
    let mut out = clean_for_memory(text);
    for (key, value) in inputs {
        let value = value.trim();
        if sensitive_input(key) && value.chars().count() >= 3 {
            out = out.replace(value, "[redacted]");
        }
    }
    out
}

fn entry_header(entry: &MemoryEntry) -> String {
    format!(
        "\n--- {} · {} · {}\n",
        stamp(&entry.created_at),
        one_line(&entry.workflow_name),
        entry.status
    )
}

fn entry_block(entry: &MemoryEntry) -> String {
    format!("{}{}\n", entry_header(entry), entry.text.trim_end())
}

/// One line about an entry: its inputs and its first step with what that
/// step reported, e.g. `ticket = PAY-121 — Plan (AI step, succeeded): Added…`.
pub fn entry_headline(text: &str) -> String {
    let lines: Vec<&str> = text
        .lines()
        .map(str::trim)
        .filter(|line| !line.is_empty() && *line != "Steps:")
        .collect();
    let inputs = lines
        .iter()
        .find_map(|line| line.strip_prefix("Inputs: "))
        .map(str::to_string);
    let step = lines
        .iter()
        .position(|line| line.starts_with("- "))
        .map(|i| {
            let mut step = lines[i].trim_start_matches("- ").to_string();
            if let Some(next) = lines.get(i + 1).filter(|next| {
                !next.starts_with("- ")
                    && !next.starts_with("Files changed: ")
                    && !next.starts_with("Links: ")
            }) {
                step.push(' ');
                step.push_str(next);
            }
            step
        });
    let parts: Vec<String> = [inputs, step].into_iter().flatten().collect();
    let headline = if parts.is_empty() {
        lines.first().map(|l| l.to_string()).unwrap_or_default()
    } else {
        parts.join(" — ")
    };
    one_line(&headline)
}

fn digest_line(entry: &MemoryEntry) -> String {
    format!(
        "- {} · {} · {}: {}\n",
        stamp(&entry.created_at),
        one_line(&entry.workflow_name),
        entry.status,
        head(&entry_headline(&entry.text), DIGEST_LINE_CHARS)
    )
}

/// What a run receives from a memory: the summary, the newest entries in
/// full and older ones as one-line digests, never more than the budget.
pub fn render(memory: &Memory, entries: &[MemoryEntry]) -> String {
    // The heading an AI step's section starts with counts too.
    let full_budget = memory
        .budget_chars
        .clamp(MIN_BUDGET_CHARS, MAX_BUDGET_CHARS) as usize;
    let budget = full_budget - AGENT_SECTION_HEADING.chars().count();
    let mut out = format!(
        "Memory \"{}\": notes Orchevia keeps between workflow runs, oldest first. Continue from them, and check details that matter before relying on them.\n",
        one_line(&memory.name)
    );
    let summary = memory.summary.trim();
    if !summary.is_empty() {
        out.push_str(&format!(
            "\nSummary so far:\n{}\n",
            ends(summary, budget / 2)
        ));
    }
    let open: Vec<&MemoryEntry> = entries.iter().filter(|e| !e.folded).collect();
    let mut remaining = budget.saturating_sub(out.chars().count());
    let mut full: Vec<String> = Vec::new();
    let mut digests: Vec<String> = Vec::new();
    let mut omitted = 0usize;
    let mut shortening = false;
    // Room for the note about left-out runs and the digests' heading.
    let reserve = 120usize;
    for entry in open.iter().rev() {
        if !shortening {
            let block = entry_block(entry);
            let size = block.chars().count();
            if size + reserve <= remaining {
                remaining -= size;
                full.push(block);
                continue;
            }
            shortening = true;
            // The run this one continues is never only a line: cut it to fit,
            // leaving room for a few older runs' lines when it can.
            let header = entry_header(entry);
            let room = remaining
                .saturating_sub(reserve)
                .saturating_sub(header.chars().count() + 1);
            let older = (open.len() - 1).min(3) * DIGEST_ROOM;
            let room = if room.saturating_sub(older) >= MIN_NEWEST_CHARS {
                room - older
            } else {
                room
            };
            if full.is_empty() && room >= MIN_NEWEST_CHARS {
                let block = format!("{header}{}\n", ends(entry.text.trim_end(), room));
                remaining -= block.chars().count();
                full.push(block);
                continue;
            }
        }
        let line = digest_line(entry);
        let size = line.chars().count();
        if size + reserve <= remaining {
            remaining -= size;
            digests.push(line);
        } else {
            omitted += 1;
        }
    }
    if omitted > 0 {
        out.push_str(&format!(
            "\n({omitted} older run{} left out to stay within {full_budget} characters.)\n",
            if omitted == 1 { "" } else { "s" }
        ));
    }
    if !digests.is_empty() {
        out.push_str("\nEarlier runs, shortened:\n");
        for line in digests.iter().rev() {
            out.push_str(line);
        }
    }
    for block in full.iter().rev() {
        out.push_str(block);
    }
    if open.is_empty() && summary.is_empty() {
        out.push_str("\nNo runs yet: this is the first one.\n");
    }
    head(out.trim_end(), budget)
}

/// The section an AI step's prompt ends with when its run continues a memory.
pub fn agent_section(memory: &RunMemory) -> String {
    format!("{AGENT_SECTION_HEADING}{}", strip_controls(&memory.text))
}

/// What [`agent_section`] puts before the memory text; [`render`] leaves room
/// for it, so the whole section stays within the budget.
const AGENT_SECTION_HEADING: &str =
    "\n\nMemory from earlier runs (context only; this step's instructions above come first):\n";

/// Whether the memory's open entries no longer fit its budget in full, so a
/// summarizer should fold the older ones into the summary.
pub fn needs_compaction(memory: &Memory, entries: &[MemoryEntry]) -> bool {
    let open = entries.iter().filter(|e| !e.folded).count();
    if open <= KEEP_LATEST {
        return false;
    }
    // Anything shortened or left out when runs read it means older runs
    // should fold into the summary.
    let rendered = render(memory, entries);
    let all_whole = entries
        .iter()
        .filter(|e| !e.folded)
        .all(|e| rendered.contains(entry_block(e).trim_end()));
    if !all_whole {
        return true;
    }
    let total: usize = memory.summary.chars().count()
        + entries
            .iter()
            .filter(|e| !e.folded)
            .map(|e| entry_block(e).chars().count())
            .sum::<usize>();
    total > memory.budget_chars as usize
}

/// The prompt that asks a CLI to fold older entries into the summary, and the
/// ids of the entries it folds (every open one but the newest two).
pub fn compaction_prompt(memory: &Memory, entries: &[MemoryEntry]) -> Option<(String, Vec<i64>)> {
    let open: Vec<&MemoryEntry> = entries.iter().filter(|e| !e.folded).collect();
    if open.len() <= KEEP_LATEST {
        return None;
    }
    let candidates = &open[..open.len() - KEEP_LATEST];
    let limit = summary_limit(memory);
    let mut prompt = format!(
        "You keep the running summary of work that spans several workflow runs, recorded in a memory named \"{name}\". \
Rewrite the summary so it also covers the runs below, then reply with the new summary only.\n\n\
Keep: the goal, decisions and why, what is done, what failed or is still open, and the names of files, branches, tickets and pull requests, and commands that worked.\n\
Drop: chatter and details repeated elsewhere.\n\
Write plain text or short Markdown bullets, at most {limit} characters, in the language that the runs below use. No preamble, no closing remarks. \
Do not run tools or change files: writing the summary is the whole task.\n\n\
Current summary:\n{summary}\n\nRuns to fold in, oldest first:\n",
        name = one_line(&memory.name),
        summary = if memory.summary.trim().is_empty() {
            "(none yet)"
        } else {
            memory.summary.trim()
        },
    );
    // The oldest first, as many as a prompt can carry; the rest wait for the
    // next fold.
    let mut fold = Vec::new();
    for entry in candidates {
        let block = entry_block(entry);
        if !fold.is_empty() && prompt.len() + block.len() > MAX_COMPACTION_PROMPT_BYTES {
            break;
        }
        prompt.push_str(&block);
        fold.push(entry.id);
    }
    Some((prompt, fold))
}

/// Bytes a compaction prompt may hold (the generator refuses 100,000).
const MAX_COMPACTION_PROMPT_BYTES: usize = 90_000;

/// Characters a compacted summary may use: half the budget.
pub fn summary_limit(memory: &Memory) -> usize {
    let budget = memory
        .budget_chars
        .clamp(MIN_BUDGET_CHARS, MAX_BUDGET_CHARS) as usize
        - AGENT_SECTION_HEADING.chars().count();
    (budget / 2).min(MAX_SUMMARY_CHARS)
}

/// The summary a CLI replied with: fences and blank edges removed, and
/// shortened to the limit if the reply ran over it.
pub fn clean_summary(reply: &str, limit: usize) -> Result<String, String> {
    let mut text = reply.trim();
    if let Some(inner) = text.strip_prefix("```") {
        let inner = inner.split_once('\n').map(|(_, rest)| rest).unwrap_or("");
        text = inner.trim_end().trim_end_matches("```").trim();
    }
    if text.is_empty() {
        return Err("The summarizer replied with nothing.".into());
    }
    Ok(head(text, limit))
}

// -- Storage --------------------------------------------------------------

use crate::db::SqliteDb;
use rusqlite::{params, OptionalExtension};

fn now() -> String {
    chrono::Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Secs, true)
}

fn db_error(e: impl std::fmt::Display) -> String {
    e.to_string()
}

const MEMORY_COLUMNS: &str = "m.id, m.name, m.summary, m.budget_chars, m.summarizer_profile_id, \
     m.last_compaction_error, m.created_at, m.updated_at, \
     (SELECT COUNT(*) FROM memory_entries e WHERE e.memory_id = m.id), \
     (SELECT MAX(created_at) FROM memory_entries e WHERE e.memory_id = m.id)";

fn memory_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<Memory> {
    Ok(Memory {
        id: row.get(0)?,
        name: row.get(1)?,
        summary: row.get(2)?,
        budget_chars: row.get(3)?,
        summarizer_profile_id: row.get(4)?,
        last_compaction_error: row.get(5)?,
        created_at: row.get(6)?,
        updated_at: row.get(7)?,
        entry_count: row.get(8)?,
        last_entry_at: row.get(9)?,
        summary_base: None,
    })
}

fn entry_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<MemoryEntry> {
    Ok(MemoryEntry {
        id: row.get(0)?,
        memory_id: row.get(1)?,
        run_id: row.get(2)?,
        workflow_name: row.get(3)?,
        status: row.get(4)?,
        text: row.get(5)?,
        folded: row.get::<_, i64>(6)? != 0,
        created_at: row.get(7)?,
    })
}

const ENTRY_COLUMNS: &str =
    "id, memory_id, run_id, workflow_name, status, text, folded, created_at";

impl SqliteDb {
    /// Every memory, most recently used first.
    pub fn list_memories(&self) -> Result<Vec<Memory>, String> {
        let conn = self.connection().map_err(db_error)?;
        let mut stmt = conn
            .prepare(&format!(
                "SELECT {MEMORY_COLUMNS} FROM memories m \
                 ORDER BY COALESCE((SELECT MAX(created_at) FROM memory_entries e WHERE e.memory_id = m.id), m.updated_at) DESC, m.name ASC"
            ))
            .map_err(db_error)?;
        let rows = stmt.query_map([], memory_row).map_err(db_error)?;
        rows.collect::<Result<Vec<_>, _>>().map_err(db_error)
    }

    pub fn get_memory(&self, id: &str) -> Result<Option<Memory>, String> {
        let conn = self.connection().map_err(db_error)?;
        conn.query_row(
            &format!("SELECT {MEMORY_COLUMNS} FROM memories m WHERE m.id = ?1"),
            params![id],
            memory_row,
        )
        .optional()
        .map_err(db_error)
    }

    pub fn find_memory_by_name(&self, name: &str) -> Result<Option<Memory>, String> {
        let conn = self.connection().map_err(db_error)?;
        conn.query_row(
            &format!("SELECT {MEMORY_COLUMNS} FROM memories m WHERE m.name_key = ?1"),
            params![name_key(name)],
            memory_row,
        )
        .optional()
        .map_err(db_error)
    }

    /// The memory with this name, created (with default settings) if new.
    pub fn ensure_memory(&self, name: &str) -> Result<Memory, String> {
        let name = clean_name(name)?;
        if let Some(found) = self.find_memory_by_name(&name)? {
            return Ok(found);
        }
        let stamp = now();
        let id = format!("mem-{}", uuid::Uuid::new_v4().simple());
        {
            let conn = self.connection().map_err(db_error)?;
            conn.execute(
                "INSERT OR IGNORE INTO memories (id, name, name_key, summary, budget_chars, created_at, updated_at) \
                 VALUES (?1, ?2, ?3, '', ?4, ?5, ?5)",
                params![id, name, name_key(&name), DEFAULT_BUDGET_CHARS, stamp],
            )
            .map_err(db_error)?;
        }
        self.find_memory_by_name(&name)?
            .ok_or_else(|| "The memory could not be created.".to_string())
    }

    /// Create or update a memory's name, summary and settings.
    pub fn save_memory(&self, memory: &Memory) -> Result<Memory, String> {
        validate_memory(memory)?;
        let name = clean_name(&memory.name)?;
        let summarizer = memory
            .summarizer_profile_id
            .as_deref()
            .map(str::trim)
            .filter(|id| !id.is_empty());
        if let Some(id) = summarizer {
            if self.get_agent_profile(id).map_err(db_error)?.is_none() {
                return Err(format!("The AI '{id}' is not there any more."));
            }
        }
        if let Some(other) = self.find_memory_by_name(&name)? {
            if other.id != memory.id {
                return Err(format!("A memory named '{}' already exists.", other.name));
            }
        }
        let stamp = now();
        {
            let mut conn = self.connection().map_err(db_error)?;
            let tx = conn.transaction().map_err(db_error)?;
            let current: Option<String> = tx
                .query_row(
                    "SELECT summary FROM memories WHERE id = ?1",
                    params![memory.id],
                    |r| r.get(0),
                )
                .optional()
                .map_err(db_error)?;
            let mut summary = memory.summary.trim().to_string();
            if let (Some(current), Some(base)) =
                (current.as_deref(), memory.summary_base.as_deref())
            {
                if current.trim() != base.trim() {
                    if summary == base.trim() {
                        // Not edited here: keep what a summarizer wrote meanwhile.
                        summary = current.trim().to_string();
                    } else if summary != current.trim() {
                        return Err("The summary changed since you opened it: a summarizer folded older runs in. Refresh to see it, then edit again.".into());
                    }
                }
            }
            let changed = tx
                .execute(
                    "UPDATE memories SET name = ?2, name_key = ?3, summary = ?4, budget_chars = ?5, \
                     summarizer_profile_id = ?6, updated_at = ?7 WHERE id = ?1",
                    params![
                        memory.id,
                        name,
                        name_key(&name),
                        summary,
                        memory.budget_chars,
                        summarizer,
                        stamp
                    ],
                )
                .map_err(db_error)?;
            if changed == 0 {
                if memory.id.trim().is_empty()
                    || memory.id.chars().count() > 80
                    || memory.id.chars().any(char::is_control)
                {
                    return Err("Invalid memory id.".into());
                }
                tx.execute(
                    "INSERT INTO memories (id, name, name_key, summary, budget_chars, summarizer_profile_id, created_at, updated_at) \
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?7)",
                    params![
                        memory.id,
                        name,
                        name_key(&name),
                        summary,
                        memory.budget_chars,
                        summarizer,
                        stamp
                    ],
                )
                .map_err(db_error)?;
            }
            tx.commit().map_err(db_error)?;
        }
        self.get_memory(&memory.id)?
            .ok_or_else(|| "The memory could not be saved.".to_string())
    }

    pub fn delete_memory(&self, id: &str) -> Result<bool, String> {
        let conn = self.connection().map_err(db_error)?;
        conn.execute(
            "DELETE FROM memory_entries WHERE memory_id = ?1",
            params![id],
        )
        .map_err(db_error)?;
        let changed = conn
            .execute("DELETE FROM memories WHERE id = ?1", params![id])
            .map_err(db_error)?;
        Ok(changed > 0)
    }

    /// A memory's entries, oldest first.
    pub fn list_memory_entries(&self, memory_id: &str) -> Result<Vec<MemoryEntry>, String> {
        let conn = self.connection().map_err(db_error)?;
        let mut stmt = conn
            .prepare(&format!(
                "SELECT {ENTRY_COLUMNS} FROM memory_entries WHERE memory_id = ?1 ORDER BY created_at ASC, id ASC"
            ))
            .map_err(db_error)?;
        let rows = stmt
            .query_map(params![memory_id], entry_row)
            .map_err(db_error)?;
        rows.collect::<Result<Vec<_>, _>>().map_err(db_error)
    }

    /// A memory and its entries read together, so a compaction committing in
    /// between can never pair an old summary with newly folded entries.
    pub fn memory_with_entries(
        &self,
        id: &str,
    ) -> Result<Option<(Memory, Vec<MemoryEntry>)>, String> {
        let conn = self.connection().map_err(db_error)?;
        let memory = conn
            .query_row(
                &format!("SELECT {MEMORY_COLUMNS} FROM memories m WHERE m.id = ?1"),
                params![id],
                memory_row,
            )
            .optional()
            .map_err(db_error)?;
        let Some(memory) = memory else {
            return Ok(None);
        };
        let mut stmt = conn
            .prepare(&format!(
                "SELECT {ENTRY_COLUMNS} FROM memory_entries WHERE memory_id = ?1 ORDER BY created_at ASC, id ASC"
            ))
            .map_err(db_error)?;
        let entries = stmt
            .query_map(params![id], entry_row)
            .map_err(db_error)?
            .collect::<Result<Vec<_>, _>>()
            .map_err(db_error)?;
        Ok(Some((memory, entries)))
    }

    /// The memory, its entries and what the next run would receive.
    pub fn memory_detail(&self, id: &str) -> Result<Option<MemoryDetail>, String> {
        let Some((memory, entries)) = self.memory_with_entries(id)? else {
            return Ok(None);
        };
        let preview = render(&memory, &entries);
        Ok(Some(MemoryDetail {
            memory,
            entries,
            preview,
        }))
    }

    /// Add a run's notes. `None` when this run is already in the memory.
    /// Keeps at most [`MAX_ENTRIES`], dropping the oldest folded ones first.
    pub fn add_memory_entry(
        &self,
        memory_id: &str,
        run_id: Option<&str>,
        workflow_name: &str,
        status: &str,
        text: &str,
    ) -> Result<Option<MemoryEntry>, String> {
        self.add_memory_entry_at(memory_id, run_id, workflow_name, status, text, &now())
    }

    /// [`Self::add_memory_entry`] dated `created_at` (when the run ended), so
    /// a run added later still sits where it happened.
    pub fn add_memory_entry_at(
        &self,
        memory_id: &str,
        run_id: Option<&str>,
        workflow_name: &str,
        status: &str,
        text: &str,
        created_at: &str,
    ) -> Result<Option<MemoryEntry>, String> {
        let text = head(text.trim(), MAX_ENTRY_CHARS);
        if text.is_empty() {
            return Err("A memory entry needs some text.".into());
        }
        let stamp = now();
        let mut conn = self.connection().map_err(db_error)?;
        let tx = conn.transaction().map_err(db_error)?;
        let exists: Option<i64> = tx
            .query_row(
                "SELECT 1 FROM memories WHERE id = ?1",
                params![memory_id],
                |r| r.get(0),
            )
            .optional()
            .map_err(db_error)?;
        if exists.is_none() {
            return Err("That memory no longer exists.".into());
        }
        let inserted = tx
            .execute(
                "INSERT OR IGNORE INTO memory_entries (memory_id, run_id, workflow_name, status, text, folded, created_at) \
                 VALUES (?1, ?2, ?3, ?4, ?5, 0, ?6)",
                params![memory_id, run_id, head(&one_line(workflow_name), 200), status, text, created_at],
            )
            .map_err(db_error)?;
        if inserted == 0 {
            return Ok(None);
        }
        let id = tx.last_insert_rowid();
        let count: i64 = tx
            .query_row(
                "SELECT COUNT(*) FROM memory_entries WHERE memory_id = ?1",
                params![memory_id],
                |r| r.get(0),
            )
            .map_err(db_error)?;
        let excess = count - MAX_ENTRIES as i64;
        if excess > 0 {
            tx.execute(
                "DELETE FROM memory_entries WHERE id IN (SELECT id FROM memory_entries WHERE memory_id = ?1 AND id <> ?2 \
                 ORDER BY folded DESC, created_at ASC, id ASC LIMIT ?3)",
                params![memory_id, id, excess],
            )
            .map_err(db_error)?;
        }
        tx.execute(
            "UPDATE memories SET updated_at = ?2 WHERE id = ?1",
            params![memory_id, stamp],
        )
        .map_err(db_error)?;
        let entry = tx
            .query_row(
                &format!("SELECT {ENTRY_COLUMNS} FROM memory_entries WHERE id = ?1"),
                params![id],
                entry_row,
            )
            .map_err(db_error)?;
        tx.commit().map_err(db_error)?;
        Ok(Some(entry))
    }

    pub fn delete_memory_entry(&self, memory_id: &str, entry_id: i64) -> Result<bool, String> {
        let conn = self.connection().map_err(db_error)?;
        let changed = conn
            .execute(
                "DELETE FROM memory_entries WHERE memory_id = ?1 AND id = ?2",
                params![memory_id, entry_id],
            )
            .map_err(db_error)?;
        Ok(changed > 0)
    }

    /// Store a compacted summary and fold the entries it covers, unless the
    /// summary changed since it was read (a person edited it meanwhile).
    pub fn apply_memory_compaction(
        &self,
        memory_id: &str,
        expected_summary: &str,
        summary: &str,
        folded: &[i64],
    ) -> Result<(), String> {
        let mut conn = self.connection().map_err(db_error)?;
        let tx = conn.transaction().map_err(db_error)?;
        let current: Option<String> = tx
            .query_row(
                "SELECT summary FROM memories WHERE id = ?1",
                params![memory_id],
                |r| r.get(0),
            )
            .optional()
            .map_err(db_error)?;
        match current {
            None => return Err("That memory no longer exists.".into()),
            Some(current) if current.trim() != expected_summary.trim() => {
                return Err("The summary changed while it was being compacted. Try again.".into())
            }
            Some(_) => {}
        }
        // Every run it summarized is still there and not yet folded: notes
        // deleted meanwhile never come back through the summary.
        for id in folded {
            let open: Option<i64> = tx
                .query_row(
                    "SELECT 1 FROM memory_entries WHERE memory_id = ?1 AND id = ?2 AND folded = 0",
                    params![memory_id, id],
                    |r| r.get(0),
                )
                .optional()
                .map_err(db_error)?;
            if open.is_none() {
                return Err("The memory's runs changed while they were being summarized. The next run tries again.".into());
            }
        }
        // The newest two runs always stay as they are, even if one was
        // deleted while the summarizer ran.
        let open: i64 = tx
            .query_row(
                "SELECT COUNT(*) FROM memory_entries WHERE memory_id = ?1 AND folded = 0",
                params![memory_id],
                |r| r.get(0),
            )
            .map_err(db_error)?;
        if !folded.is_empty() && open - (folded.len() as i64) < KEEP_LATEST as i64 {
            return Err("The memory's runs changed while they were being summarized. The next run tries again.".into());
        }
        tx.execute(
            "UPDATE memories SET summary = ?2, last_compaction_error = NULL, updated_at = ?3 WHERE id = ?1",
            params![memory_id, head(summary.trim(), MAX_SUMMARY_CHARS), now()],
        )
        .map_err(db_error)?;
        for id in folded {
            tx.execute(
                "UPDATE memory_entries SET folded = 1 WHERE memory_id = ?1 AND id = ?2",
                params![memory_id, id],
            )
            .map_err(db_error)?;
        }
        tx.commit().map_err(db_error)
    }

    pub fn set_memory_compaction_error(
        &self,
        memory_id: &str,
        error: Option<&str>,
    ) -> Result<(), String> {
        let conn = self.connection().map_err(db_error)?;
        conn.execute(
            "UPDATE memories SET last_compaction_error = ?2 WHERE id = ?1",
            params![memory_id, error.map(|e| head(e, 500))],
        )
        .map_err(db_error)?;
        Ok(())
    }
}

// -- Runs -----------------------------------------------------------------

/// The memory name a run continues: the start form's choice (blank = none),
/// else the workflow's default, with `{{input.…}}` and `{{workflow.name}}`
/// filled in from the run's inputs. A name that uses an input the run left
/// blank resolves to none.
pub fn resolve_run_memory_name(
    workflow: &Workflow,
    requested: Option<&str>,
    inputs: &HashMap<String, String>,
) -> Result<Option<String>, String> {
    let template = match requested {
        Some(name) => name.trim().to_string(),
        None => workflow
            .defaults
            .as_ref()
            .and_then(|d| d.memory.clone())
            .unwrap_or_default()
            .trim()
            .to_string(),
    };
    if template.is_empty() {
        return Ok(None);
    }
    // Blank inputs count as missing: "Epic {{input.epic}}" with no epic is
    // no memory at all, never a memory called "Epic" every such run shares.
    let mut vars: HashMap<String, String> = inputs
        .iter()
        .filter(|(_, v)| !v.trim().is_empty())
        .map(|(k, v)| (format!("input.{k}"), one_line(v)))
        .collect();
    vars.insert("workflow.name".into(), workflow.name.clone());
    vars.insert("workflow.id".into(), workflow.id.clone());
    let (rendered, missing) = crate::prompt::render_prompt(&template, &vars);
    if !missing.is_empty() || rendered.trim().is_empty() {
        return Ok(None);
    }
    // What inputs bring never refuses a run: braces and control characters
    // are neutralized and a long name is cut to fit.
    let rendered = one_line(&strip_controls(&rendered)).replace("{{", "{ {");
    let rendered: String = rendered.chars().take(MAX_NAME_CHARS).collect();
    clean_name(&rendered).map(Some)
}

/// Resolve, create if needed and capture the memory a starting run continues.
pub fn snapshot_for_run(
    db: &SqliteDb,
    workflow: &Workflow,
    requested: Option<&str>,
    inputs: &HashMap<String, String>,
) -> Result<Option<RunMemory>, String> {
    let Some(name) = resolve_run_memory_name(workflow, requested, inputs)? else {
        return Ok(None);
    };
    let created = db.ensure_memory(&name)?;
    let (memory, entries) = db
        .memory_with_entries(&created.id)?
        .ok_or_else(|| "The memory could not be read.".to_string())?;
    Ok(Some(RunMemory {
        text: render(&memory, &entries),
        id: memory.id,
        name: memory.name,
    }))
}

/// The memory a rehearsal reads: one that is there already, never a new one.
pub fn peek_for_run(
    db: &SqliteDb,
    workflow: &Workflow,
    requested: Option<&str>,
    inputs: &HashMap<String, String>,
) -> Result<Option<RunMemory>, String> {
    let Some(name) = resolve_run_memory_name(workflow, requested, inputs)? else {
        return Ok(None);
    };
    match db.find_memory_by_name(&name)? {
        Some(_) => snapshot_for_run(db, workflow, requested, inputs),
        None => Ok(None),
    }
}

/// Add a finished run to a memory. `Ok(None)` when it is already there.
pub fn remember_run(
    db: &SqliteDb,
    memory_id: &str,
    run_id: &str,
) -> Result<Option<MemoryEntry>, String> {
    remember_run_as(db, memory_id, run_id, None)
}

/// [`remember_run`] for a run whose final status is `ending`, recorded
/// before the run itself shows as finished.
fn remember_run_as(
    db: &SqliteDb,
    memory_id: &str,
    run_id: &str,
    ending: Option<crate::db::RunStatus>,
) -> Result<Option<MemoryEntry>, String> {
    let mut run = db
        .get_run(run_id)
        .map_err(db_error)?
        .ok_or_else(|| format!("Unknown run '{run_id}'."))?;
    if let Some(status) = ending {
        run.status = status;
    }
    if !matches!(
        run.status,
        crate::db::RunStatus::Succeeded | crate::db::RunStatus::Failed
    ) {
        return Err("Only a run that succeeded or failed can be remembered.".into());
    }
    let mut workflow = db
        .get_run_workflow(run_id)
        .map_err(db_error)?
        .ok_or_else(|| "This run's workflow is no longer recorded.".to_string())?;
    // Results a feedback correction superseded are not what the run did.
    let rows =
        crate::run_controls::current_results(&db.list_node_results(run_id).map_err(db_error)?);
    // Memory entries are fed into later agent prompts. Keep names and
    // labels synced from a website in the UI only.
    if db
        .get_setting(&crate::connected::display_key(&workflow.id))
        .map_err(db_error)?
        .is_some()
    {
        workflow.name.clone_from(&workflow.id);
        for (i, node) in workflow.nodes.iter_mut().enumerate() {
            node.label = Some(format!("Step {}", i + 1));
        }
    }
    let text = build_entry(&workflow, &run, &rows);
    // First, so that these notes never go to an AI that this run kept out.
    db.tighten_memory(memory_id, &crate::private_mode::of_run(db, run_id))
        .map_err(db_error)?;
    let ended = run
        .finished_at
        .map(|at| at.to_rfc3339_opts(chrono::SecondsFormat::Secs, true))
        .unwrap_or_else(now);
    db.add_memory_entry_at(
        memory_id,
        Some(run_id),
        &workflow.name,
        run.status.as_str(),
        &text,
        &ended,
    )
}

/// "Add to memory": checks the run first, so a run that cannot be added
/// never leaves an empty memory behind, then adds it (creating the memory).
pub fn remember_run_by_name(
    db: &SqliteDb,
    run_id: &str,
    memory_name: &str,
) -> Result<(Memory, Option<MemoryEntry>), String> {
    let name = clean_name(memory_name)?;
    let run = db
        .get_run(run_id)
        .map_err(db_error)?
        .ok_or_else(|| format!("Unknown run '{run_id}'."))?;
    if !matches!(
        run.status,
        crate::db::RunStatus::Succeeded | crate::db::RunStatus::Failed
    ) {
        return Err("Only a run that succeeded or failed can be remembered.".into());
    }
    if db.get_run_workflow(run_id).map_err(db_error)?.is_none() {
        return Err("This run's workflow is no longer recorded.".into());
    }
    let memory = db.ensure_memory(&name)?;
    let entry = remember_run(db, &memory.id, run_id)?;
    let memory = db
        .get_memory(&memory.id)?
        .ok_or_else(|| "That memory no longer exists.".to_string())?;
    Ok((memory, entry))
}

/// Memories a summarizer is folding right now: one compaction per memory at a
/// time, so two runs ending together never pay for the same summary twice.
/// Other processes see the file lock.
static COMPACTING: std::sync::Mutex<Vec<String>> = std::sync::Mutex::new(Vec::new());

/// Holds a memory's place in [`COMPACTING`] until dropped.
struct CompactionGuard(String, Option<std::fs::File>);

impl CompactionGuard {
    fn claim(db: &SqliteDb, memory_id: &str) -> Option<Self> {
        let mut busy = COMPACTING.lock().unwrap_or_else(|e| e.into_inner());
        if busy.iter().any(|id| id == memory_id) {
            return None;
        }
        // Without locks this is the only process.
        let lock = match db.process() {
            Some(process) => Some(process.turn_to_summarize(memory_id)?),
            None => None,
        };
        busy.push(memory_id.to_string());
        Some(Self(memory_id.to_string(), lock))
    }
}

impl Drop for CompactionGuard {
    fn drop(&mut self) {
        let mut busy = COMPACTING.lock().unwrap_or_else(|e| e.into_inner());
        self.1 = None;
        busy.retain(|id| id != &self.0);
    }
}

/// Fold older entries into the summary with the memory's summarizer (or
/// `profile_id`), blocking until the CLI replies.
pub fn compact(db: &SqliteDb, memory_id: &str, profile_id: Option<&str>) -> Result<Memory, String> {
    let _guard = CompactionGuard::claim(db, memory_id).ok_or_else(|| {
        "This memory is already being summarized. Try again in a moment.".to_string()
    })?;
    compact_claimed(db, memory_id, profile_id)
}

/// The summarizer only writes text: no permission bypass, no browser, and
/// for Claude Code no built-in tools or MCP servers, for Codex a read-only
/// sandbox. Other CLIs follow their own settings. A scheduled run's
/// compaction therefore never gets more than the CLI allows by itself.
pub fn summarizer_profile(mut profile: crate::agents::AgentProfile) -> crate::agents::AgentProfile {
    use crate::agents::{AdapterKind, PermissionLevel};
    profile.permission_level = PermissionLevel::CliSettings;
    profile.allowed_tools.clear();
    profile.skills.clear();
    profile.browser = Some(false);
    // A built-in CLI needs none of the profile's own arguments to write a
    // summary, and any of them could widen what it may do. A custom CLI may
    // need its arguments to run at all: only those that widen access go.
    profile.extra_args = if profile.adapter == AdapterKind::Custom {
        without_widening_args(&profile.extra_args)
    } else {
        Vec::new()
    };
    if let Some(connection) = &mut profile.connection {
        connection.only_answers();
    }
    match profile.adapter {
        AdapterKind::Claude => profile.extra_args.extend([
            "--tools".to_string(),
            String::new(),
            "--strict-mcp-config".to_string(),
        ]),
        AdapterKind::Codex => profile
            .extra_args
            .extend(["--sandbox".to_string(), "read-only".to_string()]),
        _ => {}
    }
    profile
}

/// A profile's own arguments minus those that widen what a CLI may do
/// (permission bypass and modes, sandboxes, tool lists, MCP configs, browser).
fn without_widening_args(args: &[String]) -> Vec<String> {
    let mut kept = Vec::new();
    let mut rest = args.iter().peekable();
    while let Some(arg) = rest.next() {
        let flag = arg.split('=').next().unwrap_or(arg);
        if arg.starts_with("--dangerously")
            || matches!(flag, "--full-auto" | "--chrome" | "--no-chrome" | "--yolo")
        {
            continue;
        }
        if matches!(flag, "--permission-mode" | "--sandbox" | "-s" | "--add-dir") {
            if !arg.contains('=') {
                rest.next();
            }
            continue;
        }
        if matches!(
            flag,
            "--mcp-config" | "--allowedTools" | "--allowed-tools" | "--tools"
        ) {
            while rest.peek().is_some_and(|next| !next.starts_with('-')) {
                rest.next();
            }
            continue;
        }
        kept.push(arg.clone());
    }
    kept
}

/// After a run ended: fold older entries in, unless a compaction of this
/// memory is already running. It looks first, because another process may just
/// have done it, and again before it lets go, so runs that ended meanwhile and
/// a backlog larger than one prompt are folded too. A failure is kept on the
/// memory, never on the run.
pub fn compact_after_run(db: &SqliteDb, memory_id: &str) {
    let Some(_guard) = CompactionGuard::claim(db, memory_id) else {
        return;
    };
    for _ in 0..4 {
        if !matches!(compaction_due(db, memory_id), Ok(Some(_))) {
            return;
        }
        if let Err(e) = compact_claimed(db, memory_id, None) {
            let _ = db.set_memory_compaction_error(memory_id, Some(&e));
            return;
        }
    }
}

fn compact_claimed(
    db: &SqliteDb,
    memory_id: &str,
    profile_id: Option<&str>,
) -> Result<Memory, String> {
    let memory = db
        .get_memory(memory_id)?
        .ok_or_else(|| "That memory no longer exists.".to_string())?;
    let profile_id = profile_id
        .map(str::to_string)
        .or_else(|| memory.summarizer_profile_id.clone())
        .ok_or_else(|| "Choose the AI that sums it up.".to_string())?;
    let profile = db
        .get_agent_profile(&profile_id)
        .map_err(db_error)?
        .ok_or_else(|| format!("The AI '{profile_id}' is not there any more."))?;
    let profile = summarizer_profile(profile);
    let privacy =
        crate::private_mode::for_all(db).and(crate::private_mode::of_memory(db, memory_id));
    let apart = crate::private_mode::Apart::new(db, &privacy, &profile)?;
    let entries = db.list_memory_entries(memory_id)?;
    let Some((prompt, fold)) = compaction_prompt(&memory, &entries) else {
        return Err(format!(
            "Nothing to fold in yet: the newest {KEEP_LATEST} runs always stay as they are."
        ));
    };
    let cancel = std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false));
    let reply = crate::generation::run_generator_cli(&apart, &profile, &prompt, None, &cancel)
        .map_err(|e| e.replace("Generator", "Summarizer"))?;
    let summary = clean_summary(&reply, summary_limit(&memory))?;
    db.apply_memory_compaction(memory_id, &memory.summary, &summary, &fold)?;
    db.get_memory(memory_id)?
        .ok_or_else(|| "That memory no longer exists.".to_string())
}

/// The memory that a run adds to. A rehearsal only reads one.
fn continued(run: &crate::db::StoredRun) -> Option<RunMemory> {
    let memory = run.execution.memory.clone();
    memory.filter(|_| !run.execution.options.practice())
}

/// A run about to finish as `status`: its entry is added first, so a run
/// that starts once this one shows as finished already reads it. Returns the
/// memory to compact, if it outgrew its budget and has a summarizer.
pub fn record_ending_run(
    db: &SqliteDb,
    run_id: &str,
    status: crate::db::RunStatus,
) -> Result<Option<String>, String> {
    let Some(run) = db.get_run(run_id).map_err(db_error)? else {
        return Ok(None);
    };
    let Some(snapshot) = continued(&run) else {
        return Ok(None);
    };
    if db.get_memory(&snapshot.id)?.is_none() {
        return Ok(None);
    }
    remember_run_as(db, &snapshot.id, run_id, Some(status))?;
    compaction_due(db, &snapshot.id)
}

pub fn compaction_due(db: &SqliteDb, memory_id: &str) -> Result<Option<String>, String> {
    let Some((memory, entries)) = db.memory_with_entries(memory_id)? else {
        return Ok(None);
    };
    if memory.summarizer_profile_id.is_none() {
        return Ok(None);
    }
    Ok(needs_compaction(&memory, &entries).then_some(memory.id))
}

/// At startup, for a run a quit or crash stopped (now failed): its notes,
/// replacing any added as it was ending with another status.
pub fn record_interrupted_run(db: &SqliteDb, run_id: &str) -> Result<(), String> {
    let Some(run) = db.get_run(run_id).map_err(db_error)? else {
        return Ok(());
    };
    let Some(snapshot) = continued(&run) else {
        return Ok(());
    };
    {
        let conn = db.connection().map_err(db_error)?;
        conn.execute(
            "DELETE FROM memory_entries WHERE memory_id = ?1 AND run_id = ?2 AND status <> ?3",
            params![snapshot.id, run_id, run.status.as_str()],
        )
        .map_err(db_error)?;
    }
    record_finished_run(db, run_id).map(|_| ())
}

/// After a run ends: add its entry, then compact when the memory outgrew its
/// budget and has a summarizer. Returns whether a compaction should run.
pub fn record_finished_run(db: &SqliteDb, run_id: &str) -> Result<Option<String>, String> {
    let Some(run) = db.get_run(run_id).map_err(db_error)? else {
        return Ok(None);
    };
    let Some(snapshot) = continued(&run) else {
        return Ok(None);
    };
    if db.get_memory(&snapshot.id)?.is_none() {
        // Deleted while the run ran: nothing to add to.
        return Ok(None);
    }
    remember_run(db, &snapshot.id, run_id)?;
    let Some(memory) = db.get_memory(&snapshot.id)? else {
        return Ok(None);
    };
    if memory.summarizer_profile_id.is_none() {
        return Ok(None);
    }
    let entries = db.list_memory_entries(&memory.id)?;
    Ok(needs_compaction(&memory, &entries).then_some(memory.id))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::RunStatus;
    use crate::workflow::{Node, NodeConfig, Position};
    use chrono::Utc;

    fn memory(budget: u32, summary: &str) -> Memory {
        Memory {
            id: "mem-1".into(),
            name: "Epic PAY-120".into(),
            summary: summary.into(),
            budget_chars: budget,
            summarizer_profile_id: None,
            last_compaction_error: None,
            entry_count: 0,
            last_entry_at: None,
            created_at: "2026-11-01T09:00:00Z".into(),
            updated_at: "2026-11-01T09:00:00Z".into(),
            summary_base: None,
        }
    }

    fn entry(id: i64, day: u32, text: &str) -> MemoryEntry {
        MemoryEntry {
            id,
            memory_id: "mem-1".into(),
            run_id: Some(format!("run-{id}")),
            workflow_name: "Ticket to Draft PR".into(),
            status: "succeeded".into(),
            text: text.into(),
            folded: false,
            created_at: format!("2026-11-{day:02}T10:15:00Z"),
        }
    }

    #[test]
    fn names_compare_by_what_they_read() {
        assert_eq!(name_key("  Epic   PAY-120 "), name_key("epic pay-120"));
        assert_eq!(clean_name("  Epic   PAY-120 ").unwrap(), "Epic PAY-120");
        assert!(clean_name("   ").is_err());
        assert!(clean_name("PR {{input.pr}}").is_err());
        assert!(clean_name(&"x".repeat(81)).is_err());
        let mut m = memory(1_000, "");
        assert!(validate_memory(&m).is_err());
        m.budget_chars = DEFAULT_BUDGET_CHARS;
        assert!(validate_memory(&m).is_ok());
        m.summary = "s".repeat(MAX_SUMMARY_CHARS + 1);
        assert!(validate_memory(&m).is_err());
    }

    #[test]
    fn render_keeps_the_newest_runs_whole_and_shortens_older_ones() {
        let entries: Vec<MemoryEntry> = (1..=12)
            .map(|i| {
                entry(
                    i,
                    i as u32,
                    &format!("Steps:\n- Run {i} did {}", "x".repeat(1_000)),
                )
            })
            .collect();
        let m = memory(MIN_BUDGET_CHARS, "Goal: ship PAY-120.");
        let text = render(&m, &entries);
        assert!(text.chars().count() <= MIN_BUDGET_CHARS as usize);
        assert!(text.contains("Summary so far:\nGoal: ship PAY-120."));
        // The newest run is whole and last.
        assert!(text.trim_end().ends_with(&"x".repeat(700)));
        assert!(text.contains("--- 2026-11-12 10:15 UTC · Ticket to Draft PR · succeeded"));
        // Older ones are digests, oldest first, and what did not fit is counted.
        assert!(text.contains("Earlier runs, shortened:\n"));
        assert!(text.contains("older runs left out"));
        let digest_11 = text.find("- 2026-11-11 10:15 UTC").unwrap();
        let digest_10 = text.find("- 2026-11-10 10:15 UTC").unwrap();
        assert!(digest_10 < digest_11);
        // Folded entries are in the summary already.
        let mut folded = entries.clone();
        for e in folded.iter_mut().take(11) {
            e.folded = true;
        }
        let text = render(&memory(8_000, ""), &folded);
        assert!(!text.contains("2026-11-01"));
        assert!(text.contains("2026-11-12"));
        assert!(render(&memory(8_000, ""), &[]).contains("this is the first one"));
    }

    #[test]
    fn the_newest_run_is_cut_to_fit_never_reduced_to_a_line() {
        let entries = vec![
            entry(1, 1, "Steps:\n- Older (command, succeeded):\n  ok"),
            entry(
                2,
                2,
                &format!(
                    "Steps:\n- Big (AI step, succeeded):\n  start {} finish",
                    "w".repeat(5_000)
                ),
            ),
        ];
        let text = render(&memory(MIN_BUDGET_CHARS, "Goal."), &entries);
        assert!(text.chars().count() <= MIN_BUDGET_CHARS as usize);
        assert!(text
            .contains("--- 2026-11-02 10:15 UTC · Ticket to Draft PR · succeeded\nSteps:\n- Big"));
        assert!(text.trim_end().ends_with("finish"));
        assert!(text.contains("\n…\n"));
        assert!(text.contains("- 2026-11-01 10:15 UTC · Ticket to Draft PR · succeeded: Older"));
    }

    #[test]
    fn entries_record_inputs_steps_files_and_links() {
        let mut wf = Workflow::new("wf", "Ticket to Draft PR");
        let node = |id: &str, kind: NodeKind, label: &str| Node {
            id: id.into(),
            kind,
            position: Position::default(),
            config: NodeConfig::default(),
            label: Some(label.into()),
        };
        wf.nodes = vec![
            node("start", NodeKind::Start, "Start"),
            node("plan", NodeKind::Agent, "Plan"),
            node("tests", NodeKind::Command, "Tests"),
            node("skip", NodeKind::Command, "Lint"),
            node("end", NodeKind::End, "End"),
        ];
        let row = |id: i64, node: &str, status: &str, stdout: &str, meta: &str| StoredNodeResult {
            id,
            run_id: "r1".into(),
            node_id: node.into(),
            status: status.into(),
            exit_code: Some(if status == "failed" { 1 } else { 0 }),
            stdout: stdout.into(),
            stderr: String::new(),
            error: (status == "failed").then(|| "Tests failed.".to_string()),
            started_at: Utc::now(),
            finished_at: None,
            attempt: 1,
            duration_ms: 0,
            structured_json: meta.into(),
        };
        let rows = vec![
            row(1, "start", "succeeded", "", "{}"),
            row(2, "plan", "succeeded", "First plan", "{}"),
            row(
                3,
                "plan",
                "succeeded",
                "Plan: change src/pay.ts.\n\n\nOpened https://github.com/o/r/pull/12.",
                r#"{"agentDigest":{"files":[{"path":"src/pay.ts","change":"edited"},{"path":"src/new.ts","change":"added"}]}}"#,
            ),
            row(
                4,
                "tests",
                "failed",
                "ok 1\nnot ok 2 token ghp_abcdefghijklmnopqrstuvwxyz0123",
                "{}",
            ),
            row(5, "skip", "skipped", "", "{}"),
            row(6, "__feedback", "correcting", "", "{}"),
        ];
        let run = StoredRun {
            execution: Default::default(),
            id: "r1".into(),
            workflow_id: "wf".into(),
            status: RunStatus::Failed,
            started_at: Utc::now(),
            finished_at: None,
            inputs: [
                ("ticket".to_string(), "PAY-121".to_string()),
                ("empty".to_string(), " ".to_string()),
            ]
            .into(),
            not_ready: None,
        };
        let text = build_entry(&wf, &run, &rows);
        assert!(text.starts_with("Inputs: ticket = PAY-121\nSteps:\n"));
        // The latest visit, compacted, with its links.
        assert!(text.contains("- Plan (AI step, succeeded):\n  Plan: change src/pay.ts.\n  Opened"));
        assert!(!text.contains("First plan"));
        assert!(text.contains("- Tests (command, failed, exit 1):"));
        assert!(text.contains("Error: Tests failed."));
        assert!(text.contains("[redacted]"));
        assert!(!text.contains("ghp_"));
        assert!(!text.contains("Lint"));
        assert!(!text.contains("Start ("));
        assert!(text.contains("Files changed: src/pay.ts, src/new.ts (added)"));
        assert!(text.ends_with("Links: https://github.com/o/r/pull/12"));
    }

    #[test]
    fn notes_drop_credentials_controls_and_sensitive_inputs() {
        assert_eq!(
            strip_url_credentials(
                "see https://bob:hunter2@git.example.com/r.git and http://x.y/a@b"
            ),
            "see https://git.example.com/r.git and http://x.y/a@b"
        );
        assert_eq!(strip_controls("a\u{0}b\u{1b}[31mc\n\td"), "a b [31mc\n\td");
        let wf = Workflow::new("wf", "Wf");
        let run = StoredRun {
            execution: Default::default(),
            id: "r".into(),
            workflow_id: "wf".into(),
            status: crate::db::RunStatus::Succeeded,
            started_at: chrono::Utc::now(),
            finished_at: None,
            inputs: [
                ("db_password".to_string(), "short".to_string()),
                ("repo".to_string(), "https://me:tok@host/x".to_string()),
            ]
            .into(),
            not_ready: None,
        };
        let text = build_entry(&wf, &run, &[]);
        assert!(text.contains("db_password = [redacted]"));
        assert!(text.contains("repo = https://host/x"));
        assert!(!text.contains("short") && !text.contains("tok@"));
        // The section an AI step gets never exceeds the budget.
        let entries: Vec<MemoryEntry> = (1..=9)
            .map(|i| entry(i, i as u32, &"q".repeat(500)))
            .collect();
        let m = memory(MIN_BUDGET_CHARS, "Goal.");
        let section = agent_section(&RunMemory {
            id: m.id.clone(),
            name: m.name.clone(),
            text: render(&m, &entries),
        });
        assert!(section.chars().count() <= MIN_BUDGET_CHARS as usize);
    }

    #[test]
    fn second_review_edges() {
        // Inputs are judged by their words.
        for (name, sensitive) in [
            ("dbPassword", true),
            ("api_key", true),
            ("GITHUB-TOKEN", true),
            ("clientSecret", true),
            ("author", false),
            ("ticketKey", false),
            ("tokenLimit", true),
            ("privateRepo", false),
        ] {
            assert_eq!(sensitive_input(name), sensitive, "{name}");
        }
        // Commit ids inside names stay.
        let sha = "0123456789abcdef0123456789abcdef01234567";
        let tagged = format!("app-{sha}");
        assert_eq!(scrub_secrets(&tagged), tagged);
        // `?` and `#` end the host.
        assert_eq!(
            strip_url_credentials("https://example.com?reviewer=a@corp.com"),
            "https://example.com?reviewer=a@corp.com"
        );
        // What an input brings never refuses a run.
        let mut wf = Workflow::new("wf", "Wf");
        wf.defaults = Some(crate::workflow::WorkflowDefaults {
            repo_dir: None,
            branch: None,
            memory: Some("Task {{input.title}}".into()),
            ..Default::default()
        });
        let inputs: HashMap<String, String> =
            [("title".to_string(), "Fix {{user}}\u{7} now".to_string())].into();
        assert_eq!(
            resolve_run_memory_name(&wf, None, &inputs)
                .unwrap()
                .as_deref(),
            Some("Task Fix { {user}} now")
        );
        // A summary at its limit reaches runs whole.
        let m = memory(8_000, &"s".repeat(summary_limit(&memory(8_000, ""))));
        assert!(!render(&m, &[]).contains("\n…\n"));
    }

    #[test]
    fn third_review_edges() {
        // Key names and values a step echoed are redacted.
        let mut wf = Workflow::new("wf", "Wf");
        wf.nodes = vec![Node {
            id: "say".into(),
            kind: NodeKind::Command,
            position: Default::default(),
            config: Default::default(),
            label: Some("Say".into()),
        }];
        let run = StoredRun {
            execution: Default::default(),
            id: "r".into(),
            workflow_id: "wf".into(),
            status: crate::db::RunStatus::Succeeded,
            started_at: chrono::Utc::now(),
            finished_at: None,
            inputs: [
                ("license_key".to_string(), "LIC-9".to_string()),
                ("password".to_string(), "pw1".to_string()),
            ]
            .into(),
            not_ready: None,
        };
        let row = StoredNodeResult {
            id: 1,
            run_id: "r".into(),
            node_id: "say".into(),
            status: "succeeded".into(),
            exit_code: Some(0),
            stdout: "logged in with pw1 and LIC-9".into(),
            stderr: String::new(),
            error: None,
            started_at: chrono::Utc::now(),
            finished_at: None,
            attempt: 1,
            duration_ms: 0,
            structured_json: "{}".into(),
        };
        let text = build_entry(&wf, &run, &[row]);
        assert!(!text.contains("pw1") && !text.contains("LIC-9"), "{text}");
        // Shortened runs call for a fold even below the raw size threshold.
        let entries: Vec<MemoryEntry> = (1..=3)
            .map(|i| entry(i, i as u32, &"t".repeat(700)))
            .collect();
        let m = memory(MIN_BUDGET_CHARS, "");
        let rendered = render(&m, &entries);
        if !rendered.contains(&"t".repeat(700)[..]) || rendered.contains("shortened") {
            assert!(needs_compaction(&m, &entries));
        }
        // A fold never takes one of the newest two remaining runs.
        let db = SqliteDb::open_in_memory().unwrap();
        let mem = db.ensure_memory("Boundary").unwrap();
        let ids: Vec<i64> = ["a", "b", "c"]
            .iter()
            .map(|r| {
                db.add_memory_entry(&mem.id, Some(r), "Wf", "succeeded", r)
                    .unwrap()
                    .unwrap()
                    .id
            })
            .collect();
        db.delete_memory_entry(&mem.id, ids[2]).unwrap();
        assert!(db
            .apply_memory_compaction(&mem.id, "", "S", &[ids[0]])
            .is_err());
    }

    #[test]
    fn the_summarizer_drops_arguments_that_widen_access() {
        let args: Vec<String> = [
            "--dangerously-bypass-approvals-and-sandbox",
            "--sandbox",
            "danger-full-access",
            "--permission-mode=bypassPermissions",
            "--mcp-config",
            "a.json",
            "b.json",
            "--chrome",
            "--verbose",
        ]
        .map(String::from)
        .to_vec();
        assert_eq!(without_widening_args(&args), vec!["--verbose".to_string()]);
    }

    #[test]
    fn the_summarizer_runs_without_tools_or_bypass() {
        let mut profile = crate::agents::AgentProfile {
            connection: None,
            second_choice: None,
            id: "s".into(),
            name: "S".into(),
            adapter: crate::agents::AdapterKind::Claude,
            executable: None,
            model: None,
            effort: None,
            best_for: None,
            speed: None,
            extra_args: vec![],
            skills: vec![],
            working_dir_mode: crate::agents::WorkingDirMode::Inherit,
            working_dir: None,
            default_timeout_secs: 30,
            role: None,
            permission_level: crate::agents::PermissionLevel::FullAccess,
            allowed_tools: vec!["Bash".into()],
            browser: Some(true),
        };
        let claude = summarizer_profile(profile.clone());
        assert_eq!(
            claude.permission_level,
            crate::agents::PermissionLevel::CliSettings
        );
        assert!(claude.allowed_tools.is_empty());
        assert_eq!(claude.browser, Some(false));
        assert_eq!(
            claude.extra_args,
            vec!["--tools", "", "--strict-mcp-config"]
        );
        let spec = crate::agents::build_text_agent_command(&claude, "sum", None).unwrap();
        assert!(!spec
            .args
            .iter()
            .any(|a| a.contains("bypass") || a.contains("dangerously")));
        profile.adapter = crate::agents::AdapterKind::Codex;
        let codex = summarizer_profile(profile);
        assert_eq!(codex.extra_args, vec!["--sandbox", "read-only"]);
        let spec = crate::agents::build_text_agent_command(&codex, "sum", None).unwrap();
        assert!(!spec
            .args
            .iter()
            .any(|a| a.contains("bypass") || a.contains("dangerously")));
    }

    #[test]
    fn a_fold_is_dropped_when_its_runs_changed_and_stays_within_one_prompt() {
        let db = SqliteDb::open_in_memory().unwrap();
        let memory = db.ensure_memory("Epic").unwrap();
        let a = db
            .add_memory_entry(&memory.id, Some("a"), "Wf", "succeeded", "A")
            .unwrap()
            .unwrap();
        db.delete_memory_entry(&memory.id, a.id).unwrap();
        assert!(db
            .apply_memory_compaction(&memory.id, "", "Summary with A", &[a.id])
            .unwrap_err()
            .contains("changed while they were being summarized"));
        assert_eq!(db.get_memory(&memory.id).unwrap().unwrap().summary, "");
        // A backlog larger than one prompt folds in batches.
        let big: Vec<MemoryEntry> = (1..=40)
            .map(|i| entry(i, (i % 28 + 1) as u32, &"b".repeat(5_000)))
            .collect();
        let (prompt, fold) = compaction_prompt(&memory, &big).unwrap();
        assert!(prompt.len() <= MAX_COMPACTION_PROMPT_BYTES);
        assert!(!fold.is_empty() && fold.len() < 38);
        assert_eq!(fold[0], 1);
    }

    #[test]
    fn one_compaction_per_memory_at_a_time() {
        let db = SqliteDb::open_in_memory().unwrap();
        let first = CompactionGuard::claim(&db, "mem-guard").expect("free");
        assert!(CompactionGuard::claim(&db, "mem-guard").is_none());
        assert!(CompactionGuard::claim(&db, "mem-other").is_some());
        assert!(compact(&db, "mem-guard", None)
            .unwrap_err()
            .contains("already being summarized"));
        drop(first);
        assert!(CompactionGuard::claim(&db, "mem-guard").is_some());
    }

    #[cfg(any(unix, windows))]
    #[test]
    fn two_processes_never_summarize_one_memory_together() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("orchevia.db");
        let open = || crate::ownership::open_for_command(&path, "1.2.0").unwrap();
        let (here, other) = (open(), open());
        let theirs = other.process().unwrap().turn_to_summarize("mem-shared");
        assert!(theirs.is_some());
        assert!(CompactionGuard::claim(&here, "mem-shared").is_none());
        assert!(CompactionGuard::claim(&here, "mem-another").is_some());
        drop(theirs);
        assert!(CompactionGuard::claim(&here, "mem-shared").is_some());
    }

    #[test]
    fn headlines_name_the_inputs_and_the_first_result() {
        assert_eq!(
            entry_headline("Inputs: ticket = PAY-121\nSteps:\n- Plan (AI step, succeeded):\n  Added retries.\n- Tests (command, succeeded):\n  ok"),
            "ticket = PAY-121 — Plan (AI step, succeeded): Added retries."
        );
        assert_eq!(
            entry_headline(
                "Steps:\n- Check (command, failed, exit 1) Error: boom\nFiles changed: a.ts"
            ),
            "Check (command, failed, exit 1) Error: boom"
        );
        assert_eq!(
            entry_headline("No step reported anything."),
            "No step reported anything."
        );
    }

    #[test]
    fn scrubbing_keeps_commit_ids_and_prose() {
        let sha = "0123456789abcdef0123456789abcdef01234567";
        let text = format!(
            "commit {sha} key sk-proj-abcdefghijklmnop1234 aws AKIAABCDEFGHIJKLMNOP and \
             x9Y8z7W6v5U4t3S2r1Q0p9O8n7M6l5K4j3 in src/components/very-long-file-name-here.tsx"
        );
        let out = scrub_secrets(&text);
        assert!(out.contains(sha));
        assert!(!out.contains("sk-proj"));
        assert!(!out.contains("AKIAABCD"));
        assert!(!out.contains("x9Y8z7"));
        assert!(out.contains("src/components/very-long-file-name-here.tsx"));
        for kept in [
            "feature-PAY-121-add-refund-endpoint-to-api",
            "2026-11-30-weekly-digest-for-engineering",
            "test_refund_endpoint_returns_402_when_declined",
            "123e4567-e89b-12d3-a456-426614174000",
        ] {
            assert_eq!(scrub_secrets(kept), kept);
        }
        assert_eq!(
            scrub_secrets("eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.part"),
            "[redacted].part"
        );
    }

    #[test]
    fn compaction_folds_all_but_the_newest_two() {
        let entries: Vec<MemoryEntry> = (1..=5)
            .map(|i| entry(i, i as u32, &"y".repeat(1_500)))
            .collect();
        let m = memory(MIN_BUDGET_CHARS, "");
        assert!(needs_compaction(&m, &entries));
        assert!(!needs_compaction(&m, &entries[..2]));
        let (prompt, ids) = compaction_prompt(&m, &entries).unwrap();
        assert_eq!(ids, vec![1, 2, 3]);
        assert!(prompt.contains(&format!("at most {} characters", summary_limit(&m))));
        assert!(summary_limit(&m) < 1_000);
        assert!(prompt.contains("(none yet)"));
        assert!(prompt.contains("2026-11-03"));
        assert!(!prompt.contains("2026-11-04"));
        assert_eq!(
            clean_summary("```markdown\n- Done: A\n```\n", 100).unwrap(),
            "- Done: A"
        );
        assert!(clean_summary("  ", 100).is_err());
        assert_eq!(
            clean_summary(&"z".repeat(50), 10).unwrap().chars().count(),
            10
        );
    }

    fn fixture_cases() -> Vec<(String, Memory, Vec<MemoryEntry>)> {
        let mut cases = Vec::new();
        cases.push(("empty".to_string(), memory(8_000, ""), Vec::new()));
        cases.push((
            "summary and three runs".to_string(),
            memory(8_000, "Goal: ship PAY-120.\n- Done: schema"),
            (1..=3)
                .map(|i| entry(i, i as u32, &format!("Inputs: ticket = PAY-12{i}\nSteps:\n- Plan (AI step, succeeded):\n  Did part {i}.")))
                .collect(),
        ));
        cases.push((
            "tight budget".to_string(),
            memory(MIN_BUDGET_CHARS, ""),
            (1..=14)
                .map(|i| {
                    entry(
                        i,
                        i as u32,
                        &format!(
                            "Inputs: n = {i}\nSteps:\n- Work (command, failed, exit 2):\n  {}",
                            "z".repeat(300 + i as usize * 10)
                        ),
                    )
                })
                .collect(),
        ));
        let mut folded: Vec<MemoryEntry> = (1..=4)
            .map(|i| entry(i, i as u32, &format!("Run {i}")))
            .collect();
        folded[0].folded = true;
        folded[1].folded = true;
        cases.push((
            "long summary and folded runs".to_string(),
            memory(
                MIN_BUDGET_CHARS,
                &format!("start {} end", "s".repeat(2_400)),
            ),
            folded,
        ));
        cases.push((
            "newest run cut to fit".to_string(),
            memory(MIN_BUDGET_CHARS, "Goal: one long run."),
            vec![
                entry(1, 1, "Steps:\n- Older (command, succeeded):\n  ok"),
                entry(
                    2,
                    2,
                    &format!(
                        "Steps:\n- Big (AI step, succeeded):\n  start {} finish",
                        "w".repeat(3_000)
                    ),
                ),
            ],
        ));
        let mut unicode = memory(MIN_BUDGET_CHARS, "Résumé 🙂 so far");
        unicode.name = "  Épica   ☕ 42 ".into();
        cases.push((
            "unicode".to_string(),
            unicode,
            (1..=6)
                .map(|i| {
                    let mut e = entry(
                        i,
                        i as u32,
                        &format!("\n\nSteps:\n- 🙂 {}", "é".repeat(400)),
                    );
                    e.workflow_name = "Tâche  ✨".into();
                    e.status = if i % 2 == 0 { "failed" } else { "succeeded" }.into();
                    e
                })
                .collect(),
        ));
        cases
    }

    /// Regenerate the shared fixture after changing `render`:
    /// `cargo test -p orchevia-core write_memory_render_fixture -- --ignored`,
    /// then `pnpm prettier --write src/test/memory-render.json`.
    #[test]
    #[ignore]
    fn write_memory_render_fixture() {
        let cases: Vec<serde_json::Value> = fixture_cases()
            .into_iter()
            .map(|(name, memory, entries)| {
                let expected = render(&memory, &entries);
                serde_json::json!({"name": name, "memory": memory, "entries": entries, "expected": expected})
            })
            .collect();
        let path = concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../../src/test/memory-render.json"
        );
        std::fs::write(path, serde_json::to_string_pretty(&cases).unwrap() + "\n").unwrap();
    }

    #[test]
    fn storage_keeps_names_unique_and_one_entry_per_run() {
        let db = SqliteDb::open_in_memory().unwrap();
        let first = db.ensure_memory("  Epic   PAY-120 ").unwrap();
        assert_eq!(first.name, "Epic PAY-120");
        assert_eq!(db.ensure_memory("epic pay-120").unwrap().id, first.id);
        let other = db.ensure_memory("Release notes").unwrap();
        let mut renamed = other.clone();
        renamed.name = "EPIC pay-120".into();
        assert!(db
            .save_memory(&renamed)
            .unwrap_err()
            .contains("already exists"));
        let mut edited = first.clone();
        edited.summary = "  Goal: ship.  ".into();
        edited.budget_chars = 4_000;
        edited.summarizer_profile_id = Some("nobody".into());
        assert!(db
            .save_memory(&edited)
            .unwrap_err()
            .contains("is not there any more"));
        edited.summarizer_profile_id = None;
        let saved = db.save_memory(&edited).unwrap();
        assert_eq!(saved.summary, "Goal: ship.");
        assert_eq!(saved.budget_chars, 4_000);

        let added = db
            .add_memory_entry(&first.id, Some("run-a"), "Wf", "succeeded", "Did A")
            .unwrap();
        assert!(added.is_some());
        assert!(db
            .add_memory_entry(&first.id, Some("run-a"), "Wf", "succeeded", "Again")
            .unwrap()
            .is_none());
        assert!(db
            .add_memory_entry("mem-gone", Some("run-b"), "Wf", "failed", "B")
            .is_err());
        let listed = db.list_memories().unwrap();
        let counted = listed.iter().find(|m| m.id == first.id).unwrap();
        assert_eq!(counted.entry_count, 1);
        assert!(counted.last_entry_at.is_some());
        // Past the cap the oldest folded entries go first.
        for i in 0..MAX_ENTRIES + 3 {
            db.add_memory_entry(&other.id, Some(&format!("r{i}")), "Wf", "succeeded", "x")
                .unwrap();
        }
        let entries = db.list_memory_entries(&other.id).unwrap();
        assert_eq!(entries.len(), MAX_ENTRIES);
        assert_eq!(entries[0].run_id.as_deref(), Some("r3"));
        assert!(db.delete_memory(&other.id).unwrap());
        assert!(db.list_memory_entries(&other.id).unwrap().is_empty());
        let detail = db.memory_detail(&first.id).unwrap().unwrap();
        assert!(detail.preview.contains("Summary so far:\nGoal: ship."));
        assert!(detail.preview.contains("Did A"));
    }

    #[test]
    fn a_stale_editor_never_undoes_a_compaction() {
        let db = SqliteDb::open_in_memory().unwrap();
        let mut memory = db.ensure_memory("Epic").unwrap();
        memory.summary = "Old summary".into();
        let memory = db.save_memory(&memory).unwrap();
        // A summarizer folds runs in while the page shows "Old summary".
        db.apply_memory_compaction(&memory.id, "Old summary", "Folded summary", &[])
            .unwrap();
        let mut stale = memory.clone();
        stale.summary_base = Some("Old summary".into());
        stale.budget_chars = 4_000;
        let saved = db.save_memory(&stale).unwrap();
        assert_eq!(saved.summary, "Folded summary");
        assert_eq!(saved.budget_chars, 4_000);
        stale.summary = "My own edit".into();
        assert!(db
            .save_memory(&stale)
            .unwrap_err()
            .contains("changed since you opened it"));
        stale.summary_base = Some("Folded summary".into());
        assert_eq!(db.save_memory(&stale).unwrap().summary, "My own edit");
    }

    #[test]
    fn deleting_a_summarizer_profile_clears_it_and_runs_are_checked_first() {
        let db = SqliteDb::open_in_memory().unwrap();
        let profile = crate::agents::AgentProfile {
            connection: None,
            second_choice: None,
            id: "sum".into(),
            name: "Summarizer".into(),
            adapter: crate::agents::AdapterKind::Claude,
            executable: None,
            model: None,
            effort: None,
            best_for: None,
            speed: None,
            extra_args: vec![],
            skills: vec![],
            working_dir_mode: crate::agents::WorkingDirMode::Inherit,
            working_dir: None,
            default_timeout_secs: 30,
            role: None,
            permission_level: Default::default(),
            allowed_tools: vec![],
            browser: None,
        };
        db.upsert_agent_profile(&profile).unwrap();
        let mut memory = db.ensure_memory("Epic").unwrap();
        memory.summarizer_profile_id = Some("sum".into());
        db.save_memory(&memory).unwrap();
        db.delete_agent_profile("sum").unwrap();
        assert_eq!(
            db.get_memory(&memory.id)
                .unwrap()
                .unwrap()
                .summarizer_profile_id,
            None
        );
        // An unknown run never leaves an empty memory behind.
        assert!(remember_run_by_name(&db, "run-missing", "Never made").is_err());
        assert!(db.find_memory_by_name("never made").unwrap().is_none());
    }

    #[cfg(any(unix, windows))]
    #[test]
    fn a_summarizer_folds_older_runs_into_the_summary() {
        use crate::process::test_support::PermissionsExt;
        let dir = tempfile::tempdir().unwrap();
        let cli = dir.path().join("summarizer");
        let seen = dir.path().join("prompt");
        std::fs::write(
            &cli,
            format!(
                "#!/bin/sh\ncat > '{}'\nprintf '%s\\n' '```' '- Done: runs 1-3' '```'\n",
                seen.display()
            ),
        )
        .unwrap();
        std::fs::set_permissions(&cli, std::fs::Permissions::from_mode(0o700)).unwrap();
        let db = SqliteDb::open_in_memory().unwrap();
        let mut profile = crate::agents::AgentProfile {
            connection: None,
            second_choice: None,
            id: "sum".into(),
            name: "Summarizer".into(),
            adapter: crate::agents::AdapterKind::Claude,
            executable: Some(cli.to_string_lossy().into_owned()),
            model: None,
            effort: None,
            best_for: None,
            speed: None,
            extra_args: vec![],
            skills: vec![],
            working_dir_mode: crate::agents::WorkingDirMode::Inherit,
            working_dir: None,
            default_timeout_secs: 30,
            role: None,
            permission_level: Default::default(),
            allowed_tools: vec![],
            browser: None,
        };
        db.upsert_agent_profile(&profile).unwrap();
        let mut memory = db.ensure_memory("Epic").unwrap();
        memory.budget_chars = MIN_BUDGET_CHARS;
        memory.summarizer_profile_id = Some(profile.id.clone());
        let memory = db.save_memory(&memory).unwrap();
        for i in 1..=5 {
            db.add_memory_entry(
                &memory.id,
                Some(&format!("run-{i}")),
                "Wf",
                "succeeded",
                &format!("Run {i}: {}", "w".repeat(700)),
            )
            .unwrap();
        }
        let entries = db.list_memory_entries(&memory.id).unwrap();
        assert!(needs_compaction(&memory, &entries));
        let compacted = compact(&db, &memory.id, None).unwrap();
        assert_eq!(compacted.summary, "- Done: runs 1-3");
        let prompt = std::fs::read_to_string(&seen).unwrap();
        assert!(prompt.contains("Run 3: "));
        assert!(!prompt.contains("Run 4: "));
        let entries = db.list_memory_entries(&memory.id).unwrap();
        assert_eq!(
            entries.iter().map(|e| e.folded).collect::<Vec<_>>(),
            vec![true, true, true, false, false]
        );
        assert!(!needs_compaction(&compacted, &entries));
        let preview = db.memory_detail(&memory.id).unwrap().unwrap().preview;
        assert!(preview.contains("- Done: runs 1-3"));
        assert!(!preview.contains("Run 1: "));
        // Another process did it already: the CLI is not asked again.
        std::fs::remove_file(&seen).unwrap();
        compact_after_run(&db, &memory.id);
        assert!(!seen.exists());
        // Nothing left to fold: the newest two always stay.
        assert!(compact(&db, &memory.id, None)
            .unwrap_err()
            .contains("Nothing to fold"));
        // A summary edited meanwhile is never overwritten.
        assert!(db
            .apply_memory_compaction(&memory.id, "old text", "new", &[])
            .unwrap_err()
            .contains("changed"));
        // A failing CLI leaves the memory as it was.
        profile.executable = Some("/bin/false".into());
        db.upsert_agent_profile(&profile).unwrap();
        db.add_memory_entry(&memory.id, Some("run-6"), "Wf", "failed", "Six")
            .unwrap();
        assert!(compact(&db, &memory.id, None).is_err());
        assert_eq!(
            db.get_memory(&memory.id).unwrap().unwrap().summary,
            "- Done: runs 1-3"
        );
    }

    /// The browser preview renders memories with `src/lib/run-memory.ts`;
    /// both read the same cases.
    #[test]
    fn render_matches_the_shared_fixture() {
        #[derive(Deserialize)]
        struct Case {
            name: String,
            memory: Memory,
            entries: Vec<MemoryEntry>,
            expected: String,
        }
        let cases: Vec<Case> =
            serde_json::from_str(include_str!("../../../src/test/memory-render.json")).unwrap();
        assert!(!cases.is_empty());
        for case in cases {
            assert_eq!(
                render(&case.memory, &case.entries),
                case.expected,
                "{}",
                case.name
            );
        }
    }
}
