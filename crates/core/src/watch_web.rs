//! One check of the watchers for everyone: new entries of a site, a page that
//! changed, a new mail, and other workflows that failed or are done (v1.2.0).
//!
//! The rules of `watch.rs` hold here too. The first check only records what is
//! there, unless the person wants to see it work at once. An event is written
//! down before its run starts, so it never runs twice. What other people wrote
//! goes through [`outside_text`] or [`safe_link`] first.
//!
//! What was found and could not start yet is kept with the state, so a slow
//! site is not read again while a run is open.

use crate::db::{RunStatus, StoredRun};
use crate::mailbox::{self, Head, Mailbox};
use crate::schedule::{Watcher, WatcherKind};
use crate::scheduler::{workflow_consumes_input, RunStarter, Scheduler};
use crate::watch::{mentions, opened_during, outside_text, plain_line, safe_link, shown_name};
use crate::watch_poll::{count, quiet, summary, Outcome};
use crate::web_request::{Keep, WebRequest};
use crate::web_text::Entry;
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::{HashMap, HashSet};
use std::path::Path;
use std::sync::atomic::AtomicBool;
use std::sync::Arc;
use std::time::Duration;

/// More than this at once is a flood. The newest count.
const MAX_FOUND: usize = 20;
const MAX_KNOWN: usize = 3_000;
const MAX_LINES: usize = 10_000;
/// How long a site or a mail server may take.
const PATIENCE: Duration = Duration::from_secs(20);
/// A mail can bring large files.
const MAIL_PATIENCE: Duration = Duration::from_secs(60);
/// After so many changes in a row the page probably changes all the time.
const RESTLESS: u32 = 5;
/// A run that was started by a run that was started by …
const MAX_CHAIN: usize = 20;

// -- What is remembered ----------------------------------------------------------

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub(crate) struct EntryState {
    known: Vec<String>,
    waiting: Vec<Found>,
    read_at: Option<DateTime<Utc>>,
}

/// An entry as a run gets it.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
struct Found {
    title: String,
    url: String,
    text: String,
    date: String,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
struct PageState {
    /// Marks of the lines at the last look.
    lines: Vec<String>,
    waiting: String,
    read_at: Option<DateTime<Utc>>,
    /// The last look found another page altogether, such as an error page.
    odd: bool,
    changes: u32,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
struct MailState {
    validity: u32,
    last: u32,
    waiting: Vec<Head>,
    read_at: Option<DateTime<Utc>>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
struct RunState {
    handled: Vec<String>,
}

fn mark(text: &str) -> String {
    let hash = Sha256::digest(text.as_bytes());
    hash.iter().take(8).map(|b| format!("{b:02x}")).collect()
}

fn entry_mark(entry: &Entry) -> String {
    let first = [&entry.id, &entry.link, &entry.title]
        .into_iter()
        .find(|text| !text.is_empty());
    mark(first.map_or("", String::as_str))
}

/// Add marks to the known ones. What is there now is never forgotten.
fn remember(known: &mut Vec<String>, now: impl Iterator<Item = String>, limit: usize) {
    let mut seen = HashSet::new();
    let mut all: Vec<String> = now.filter(|mark| seen.insert(mark.clone())).collect();
    let limit = limit.max(all.len());
    let older = known.drain(..).filter(|mark| seen.insert(mark.clone()));
    all.extend(older);
    all.truncate(limit);
    *known = all;
}

fn or<'a>(text: &'a str, other: &'a str) -> &'a str {
    if text.trim().is_empty() {
        other
    } else {
        text
    }
}

/// `here` is a site of the person's own network. Only that one may name other
/// places there: a later step may open the link.
fn found(entry: &Entry, here: bool) -> Found {
    let near = |link: &String| {
        let url = reqwest::Url::parse(link).ok();
        url.as_ref()
            .and_then(|url| url.host_str())
            .is_none_or(crate::web_request::names_own_network)
    };
    Found {
        title: or(&outside_text(&entry.title), "(no title)").to_string(),
        url: safe_link(&entry.link)
            .filter(|link| here || !near(link))
            .unwrap_or_default(),
        text: outside_text(&entry.summary),
        date: outside_text(&entry.date),
    }
}

// -- Reading ------------------------------------------------------------------------

async fn read_web(address: &str, keep: Keep) -> Result<crate::web_request::Answer, String> {
    let request = WebRequest {
        // It is an address, not a template.
        url: address.replace("{{", "\\{{"),
        keep,
        ..WebRequest::default()
    };
    let flag = Arc::new(AtomicBool::new(false));
    let none = HashMap::new();
    crate::web_request::send(&request, &none, PATIENCE, 1, |_| Duration::ZERO, &flag)
        .await
        .map_err(|failed| failed.message)
}

/// The entries of a site, the newest first.
async fn read_entries(address: &str) -> Result<Vec<Entry>, String> {
    let answer = read_web(address, Keep::Entries).await?;
    let mut entries: Vec<Entry> =
        serde_json::from_str(&answer.text).map_err(|_| "This feed cannot be read.".to_string())?;
    // Most feeds have this order already. A feed without dates keeps its own.
    if entries.iter().all(|entry| time_of(entry).is_some()) {
        entries.sort_by_key(|entry| std::cmp::Reverse(time_of(entry)));
    }
    Ok(entries)
}

fn time_of(entry: &Entry) -> Option<DateTime<Utc>> {
    entry.date.parse().ok()
}

/// The lines of a page as a person reads them.
async fn read_lines(address: &str) -> Result<Vec<String>, String> {
    let answer = read_web(address, Keep::Text).await?;
    if let Some(note) = answer.note {
        return Err(note.to_string());
    }
    Ok(answer
        .text
        .lines()
        .map(|line| line.split_whitespace().collect::<Vec<_>>().join(" "))
        .filter(|line| line.chars().count() > 1)
        .take(MAX_LINES)
        .collect())
}

async fn in_time<T>(
    host: &str,
    work: impl std::future::Future<Output = Result<T, String>>,
) -> Result<T, String> {
    tokio::time::timeout(MAIL_PATIENCE, work)
        .await
        .unwrap_or_else(|_| Err(format!("{host} did not answer in time.")))
}

impl Scheduler {
    /// Whether something that was found waits for a free place.
    pub(crate) fn keeps_waiting(&self, watcher: &Watcher) -> bool {
        matches!(
            watcher.kind,
            WatcherKind::NewEntry | WatcherKind::PageChanged | WatcherKind::NewMail
        ) && self
            .watch_state::<serde_json::Value>(watcher)
            .ok()
            .flatten()
            .is_some_and(|state| match &state["waiting"] {
                serde_json::Value::Array(list) => !list.is_empty(),
                serde_json::Value::String(text) => !text.is_empty(),
                _ => false,
            })
    }

    /// Whether to look at the source again, or only at what waits.
    fn look_now(watcher: &Watcher, read_at: Option<DateTime<Utc>>, now: DateTime<Utc>) -> bool {
        !watcher.more
            || read_at.is_none_or(|at| {
                now.signed_duration_since(at).num_seconds()
                    >= i64::try_from(watcher.source_interval_secs()).unwrap_or(i64::MAX)
            })
    }

    fn skipped(&self, watcher: &Watcher, number: usize, one: &str, many: &str) {
        self.notify(
            "watcher-error",
            "Watcher skipped some",
            &format!(
                "Watcher '{}': {} at once. Only the newest {MAX_FOUND} start a run.",
                watcher.name,
                count(number, one, many)
            ),
            None,
        );
    }

    // -- New entries -------------------------------------------------------------

    pub(crate) async fn poll_entries(
        &self,
        starter: &Arc<dyn RunStarter>,
        watcher: &Watcher,
        now: DateTime<Utc>,
        budget: &mut usize,
    ) -> Outcome {
        let stored = self.watch_state::<EntryState>(watcher)?;
        let first = stored.is_none();
        let mut state = stored.unwrap_or_default();
        if first || Self::look_now(watcher, state.read_at, now) {
            let address = watcher.address.as_deref().unwrap_or_default();
            let entries = read_entries(address).await?;
            let here = reqwest::Url::parse(address).is_ok_and(|url| {
                url.host_str()
                    .is_some_and(crate::web_request::names_own_network)
            });
            let known: HashSet<&String> = state.known.iter().collect();
            // A site that gave its entries new names did not write them again.
            let before = state.read_at.map(|at| at - chrono::Duration::days(2));
            let old = |entry: &Entry| matches!((time_of(entry), before), (Some(at), Some(before)) if at < before);
            let words = watcher.words.as_deref();
            let mut fresh: Vec<Found> = entries
                .iter()
                .filter(|entry| !known.contains(&entry_mark(entry)) && !old(entry))
                .filter(|entry| mentions(&format!("{}\n{}", entry.title, entry.summary), words))
                .map(|entry| found(entry, here))
                .collect();
            if first {
                fresh.truncate(usize::from(watcher.start_with_newest));
            }
            remember(&mut state.known, entries.iter().map(entry_mark), MAX_KNOWN);
            state.read_at = Some(now);
            if fresh.len() > MAX_FOUND {
                self.skipped(watcher, fresh.len(), "new entry", "new entries");
                fresh.truncate(MAX_FOUND);
            }
            // The oldest starts first.
            state.waiting.extend(fresh.into_iter().rev());
            let over = state.waiting.len().saturating_sub(MAX_FOUND * 5);
            state.waiting.drain(..over);
            self.save_watch_state(watcher, &state)?;
            if first && state.waiting.is_empty() {
                return quiet(format!(
                    "first check done, {} known. The next new one starts a run",
                    count(entries.len(), "entry already", "entries already")
                ));
            }
        }
        if state.waiting.is_empty() {
            return quiet("no new entries");
        }
        if !self.may_start(watcher, None, budget)? {
            return summary(watcher, &[], state.waiting.len(), "");
        }
        let workflow = self.definition(watcher)?;
        let mut claimed = state.clone();
        let (event, what) = if workflow_consumes_input(&workflow, "entries") {
            let all = std::mem::take(&mut claimed.waiting);
            (
                HashMap::from([("entries".to_string(), listed(&all)?)]),
                count(all.len(), "entry", "entries"),
            )
        } else {
            let next = claimed.waiting.remove(0);
            let what = shown_name(&next.title);
            (
                HashMap::from([
                    ("entryTitle".to_string(), next.title),
                    ("entryUrl".to_string(), next.url),
                    (
                        "entryText".to_string(),
                        or(&next.text, "(no text)").to_string(),
                    ),
                ]),
                what,
            )
        };
        let run = self.start_claimed(starter, watcher, &state, &claimed, event, budget)?;
        summary(
            watcher,
            &[format!("{what} → {run}")],
            claimed.waiting.len(),
            "new entry",
        )
    }

    fn definition(&self, watcher: &Watcher) -> Result<crate::workflow::Workflow, String> {
        Ok(self
            .db
            .get_workflow(&watcher.workflow_id)
            .map_err(|e| e.to_string())?
            .ok_or_else(|| format!("Unknown workflow '{}'.", watcher.workflow_id))?
            .definition)
    }

    // -- Changes on a page ----------------------------------------------------------

    pub(crate) async fn poll_page(
        &self,
        starter: &Arc<dyn RunStarter>,
        watcher: &Watcher,
        now: DateTime<Utc>,
        budget: &mut usize,
    ) -> Outcome {
        let address = watcher.address.as_deref().unwrap_or_default();
        let stored = self.watch_state::<PageState>(watcher)?;
        let first = stored.is_none();
        let mut state = stored.unwrap_or_default();
        if first || Self::look_now(watcher, state.read_at, now) {
            let lines = read_lines(address).await?;
            let marks: Vec<String> = lines.iter().map(|line| mark(line)).collect();
            let known: HashSet<&String> = state.lines.iter().collect();
            state.read_at = Some(now);
            // An error page or a question for people is not news. A page that
            // really is another one still is at the next look.
            let strange = !known.is_empty() && !marks.iter().any(|mark| known.contains(mark));
            if strange && !state.odd {
                state.odd = true;
                self.save_watch_state(watcher, &state)?;
                return quiet("the page looks completely different. If it stays so, that counts");
            }
            let words = watcher.words.as_deref();
            let fresh: Vec<&str> = lines
                .iter()
                .zip(&marks)
                .filter(|(line, mark)| !known.contains(mark) && mentions(line, words))
                .map(|(line, _)| line.as_str())
                .collect();
            let news = !fresh.is_empty() && (!first || watcher.start_with_newest);
            if news {
                state.waiting = outside_text(&format!("{}\n{}", state.waiting, fresh.join("\n")));
            }
            state.changes = if news && !first { state.changes + 1 } else { 0 };
            let all = marks.len();
            state.lines = marks;
            state.odd = false;
            self.save_watch_state(watcher, &state)?;
            if state.changes == RESTLESS {
                self.notify(
                    "watcher-error",
                    "A page changes all the time",
                    &format!(
                        "Watcher '{}': the page was different at each of the last {RESTLESS} checks. If these changes do not matter to you, add words that you look for, or check it less often.",
                        watcher.name
                    ),
                    None,
                );
            }
            if first && state.waiting.is_empty() {
                return quiet(format!(
                    "first check done, {}. New text on the page starts a run",
                    count(all, "line of text", "lines of text")
                ));
            }
        }
        if state.waiting.is_empty() {
            return quiet("no new text");
        }
        if !self.may_start(watcher, None, budget)? {
            return summary(watcher, &[], 1, "");
        }
        let mut claimed = state.clone();
        let changes = std::mem::take(&mut claimed.waiting);
        let event = HashMap::from([
            (
                "pageUrl".to_string(),
                safe_link(address).unwrap_or_default(),
            ),
            ("pageChanges".to_string(), changes),
        ]);
        let run = self.start_claimed(starter, watcher, &state, &claimed, event, budget)?;
        summary(
            watcher,
            &[format!("the page changed → {run}")],
            0,
            "page changed",
        )
    }

    // -- New mails --------------------------------------------------------------------

    pub(crate) async fn poll_mail(
        &self,
        starter: &Arc<dyn RunStarter>,
        watcher: &Watcher,
        now: DateTime<Utc>,
        budget: &mut usize,
    ) -> Outcome {
        let mailbox = watcher.mailbox.clone().unwrap_or_default();
        let stored = self.watch_state::<MailState>(watcher)?;
        let first = stored.is_none();
        let mut state = stored.unwrap_or_default();
        let mut open = None;
        if first || Self::look_now(watcher, state.read_at, now) {
            let since = state.read_at.map(|at| at - chrono::Duration::minutes(1));
            let (mut session, place) = in_time(&mailbox.host, mailbox::open(&mailbox)).await?;
            let last = place.next.saturating_sub(1);
            let started_over = first || state.validity != place.validity;
            let from = match (started_over, first && watcher.start_with_newest) {
                (_, true) => last.max(1),
                (true, false) => place.next,
                (false, false) => state.last.saturating_add(1),
            };
            let mut heads = in_time(&mailbox.host, async {
                if from > last {
                    return Ok(Vec::new());
                }
                let mut numbers = session.numbers(from).await?;
                let over = numbers.len().saturating_sub(MAX_FOUND * 5);
                numbers.drain(..over);
                session.heads(&numbers).await
            })
            .await?;
            let highest = heads.iter().map(|head| head.uid).max().unwrap_or(0);
            // A mail that the workflow itself sent must not start the next run.
            let spans = self.work_spans(watcher, since, None)?;
            heads.retain(|head| {
                let own = head.address.eq_ignore_ascii_case(&mailbox.user)
                    && opened_during(&head.at, &spans);
                !own && mentions(
                    &format!("{}\n{}", head.from, head.subject),
                    watcher.words.as_deref(),
                )
            });
            if heads.len() > MAX_FOUND {
                self.skipped(watcher, heads.len(), "new mail", "new mails");
                heads.drain(..heads.len() - MAX_FOUND);
            }
            if started_over {
                state.waiting.clear();
            }
            state.validity = place.validity;
            state.last = last
                .max(highest)
                .max(if started_over { 0 } else { state.last });
            state.read_at = Some(now);
            state.waiting.extend(heads);
            self.save_watch_state(watcher, &state)?;
            if first && state.waiting.is_empty() {
                session.end().await;
                return quiet("first check done. The next new mail starts a run");
            }
            open = Some(session);
        }
        let mut done = Vec::new();
        while !state.waiting.is_empty() {
            if !self.may_start(watcher, None, budget)? {
                break;
            }
            let mut session = match open.take() {
                Some(session) => session,
                None => {
                    let (session, place) = in_time(&mailbox.host, mailbox::open(&mailbox)).await?;
                    if place.validity != state.validity {
                        // The numbers of the mails mean something else now.
                        state.waiting.clear();
                        self.save_watch_state(watcher, &state)?;
                        return quiet("the mail server numbered its mails again");
                    }
                    session
                }
            };
            let folder = watcher.repo_dir.trim();
            let mut claimed = state.clone();
            let head = claimed.waiting.remove(0);
            let mail = in_time(&mailbox.host, session.mail(head.uid, !folder.is_empty())).await?;
            open = Some(session);
            let Some(mut mail) = mail else {
                // Somebody moved or deleted it since.
                state = claimed;
                self.save_watch_state(watcher, &state)?;
                continue;
            };
            let mut saved = Vec::new();
            if !folder.is_empty() {
                for (name, bytes) in &mail.files {
                    match mailbox::save(Path::new(folder), name, bytes) {
                        Ok(path) => saved.push(path),
                        Err(problem) => {
                            remove(&saved);
                            return Err(problem);
                        }
                    }
                }
            }
            let paths: Vec<String> = saved
                .iter()
                .map(|path| path.to_string_lossy().replace('\\', "/"))
                .collect();
            let event = HashMap::from([
                (
                    "mailFrom".to_string(),
                    or(&outside_text(&mail.from), "(unknown sender)").to_string(),
                ),
                (
                    "mailSubject".to_string(),
                    or(&outside_text(&mail.subject), "(no subject)").to_string(),
                ),
                (
                    "mailText".to_string(),
                    or(&outside_text(&mail.text), "(no text)").to_string(),
                ),
                (
                    "mailFiles".to_string(),
                    serde_json::to_string(&paths).map_err(|e| e.to_string())?,
                ),
            ]);
            let started = self.start_claimed(starter, watcher, &state, &claimed, event, budget);
            let run = started.inspect_err(|_| remove(&saved))?;
            state = claimed;
            done.push(format!(
                "{} → {run}",
                shown_name(or(&mail.subject, "a mail"))
            ));
            if !mail.left_out.is_empty() && !folder.is_empty() {
                mail.left_out.truncate(5);
                self.notify(
                    "watcher-error",
                    "Files of a mail were not saved",
                    &format!(
                        "Watcher '{}', mail '{}': {}.",
                        watcher.name,
                        shown_name(&mail.subject),
                        mail.left_out.join(", ")
                    ),
                    None,
                );
            }
        }
        if let Some(session) = open {
            let _ = tokio::time::timeout(Duration::from_secs(3), session.end()).await;
        }
        if done.is_empty() && state.waiting.is_empty() {
            return quiet("no new mails");
        }
        summary(watcher, &done, state.waiting.len(), "new mail")
    }

    // -- Other workflows -----------------------------------------------------------------

    pub(crate) fn poll_runs(
        &self,
        starter: &Arc<dyn RunStarter>,
        watcher: &Watcher,
        budget: &mut usize,
    ) -> Outcome {
        let wanted = if watcher.kind == WatcherKind::WorkflowFailed {
            RunStatus::Failed
        } else {
            RunStatus::Succeeded
        };
        let mut runs = self.db.list_runs(500).map_err(|e| e.to_string())?;
        // By the time they ended: a long run can end after a later one.
        runs.sort_by_key(|run| run.finished_at);
        let ended = |run: &&StoredRun| run.status == wanted && !run.execution.options.practice();
        let Some(mut state) = self.watch_state::<RunState>(watcher)? else {
            let state = RunState {
                handled: runs.iter().filter(ended).map(|r| r.id.clone()).collect(),
            };
            self.save_watch_state(watcher, &state)?;
            return quiet(if watcher.kind == WatcherKind::WorkflowFailed {
                "first check done. The next failure starts a run"
            } else {
                "first check done. The next finished run starts one"
            });
        };
        let known: HashSet<String> = state.handled.iter().cloned().collect();
        let mut ready = Vec::new();
        for run in runs.iter().filter(ended) {
            if known.contains(&run.id) || run.workflow_id == watcher.workflow_id {
                continue;
            }
            let other = watcher
                .after_workflow
                .as_ref()
                .is_some_and(|id| *id != run.workflow_id);
            if other || self.goes_in_circles(run, &watcher.workflow_id)? {
                continue;
            }
            ready.push(run);
        }
        // Only runs that are still listed matter.
        state
            .handled
            .retain(|id| runs.iter().any(|run| run.id == *id));
        if ready.is_empty() {
            return quiet("nothing new");
        }
        let mut started = Vec::new();
        let mut waiting = 0;
        for run in ready {
            if !self.may_start(watcher, None, budget)? {
                waiting += 1;
                continue;
            }
            let (name, result) = self.ending(run)?;
            let event = HashMap::from([
                ("endedWorkflow".to_string(), name.clone()),
                ("endedRunId".to_string(), run.id.clone()),
                ("endedResult".to_string(), result),
            ]);
            let before = state.clone();
            state.handled.push(run.id.clone());
            let new = self.start_claimed(starter, watcher, &before, &state, event, budget)?;
            started.push(format!("{} → {new}", shown_name(&name)));
        }
        let reason = if watcher.kind == WatcherKind::WorkflowFailed {
            "a workflow failed"
        } else {
            "a workflow was done"
        };
        summary(watcher, &started, waiting, reason)
    }

    /// Whether the workflow is one of those that led to this run: A starts B,
    /// B starts A, and so on for ever.
    fn goes_in_circles(&self, run: &StoredRun, workflow_id: &str) -> Result<bool, String> {
        let mut next = run.inputs.get("endedRunId").cloned();
        for _ in 0..MAX_CHAIN {
            let Some(id) = next else {
                return Ok(false);
            };
            let Some(above) = self.db.get_run(&id).map_err(|e| e.to_string())? else {
                return Ok(false);
            };
            if above.workflow_id == workflow_id {
                return Ok(true);
            }
            next = above.inputs.get("endedRunId").cloned();
        }
        Ok(true)
    }

    /// Name and result of a run that ended.
    fn ending(&self, run: &StoredRun) -> Result<(String, String), String> {
        let workflow = self
            .db
            .get_run_workflow(&run.id)
            .map_err(|e| e.to_string())?;
        let rows = self
            .db
            .list_node_results(&run.id)
            .map_err(|e| e.to_string())?;
        let result = match (&workflow, run.status) {
            (_, RunStatus::Failed) => crate::nested::failure_text(&rows).unwrap_or_default(),
            (Some(workflow), _) => crate::nested::result_text(workflow, &rows),
            (None, _) => String::new(),
        };
        let name = workflow.map(|workflow| workflow.name).unwrap_or_default();
        Ok((
            or(&plain_line(&name, 200), "a workflow").to_string(),
            or(&outside_text(&result), "(no text)").to_string(),
        ))
    }
}

fn remove(files: &[std::path::PathBuf]) {
    for file in files {
        let _ = std::fs::remove_file(file);
    }
}

/// A list for the step "Work on a list", as long as an input may be.
fn listed(all: &[Found]) -> Result<String, String> {
    let mut limit = 2_000;
    loop {
        let short: Vec<serde_json::Value> = all
            .iter()
            .map(|entry| {
                serde_json::json!({
                    "title": entry.title.chars().take(300).collect::<String>(),
                    "url": entry.url,
                    "text": entry.text.chars().take(limit).collect::<String>(),
                    "date": entry.date,
                })
            })
            .collect();
        let text = serde_json::to_string(&short).map_err(|e| e.to_string())?;
        if limit == 0 || text.chars().count() <= crate::watch::MAX_OUTSIDE_TEXT {
            return Ok(outside_text(&text));
        }
        limit /= 2;
    }
}

// -- Before it is saved ------------------------------------------------------------------

/// What a watcher sees now, for the person who sets it up.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Look {
    pub text: String,
    /// The newest that fit, one line each.
    pub items: Vec<String>,
}

/// Look once. Nothing is recorded and nothing starts.
pub async fn look(watcher: &Watcher) -> Result<Look, String> {
    let mut watcher = watcher.clone();
    watcher.normalize();
    let words = watcher.words.as_deref();
    let address = watcher.address.as_deref().unwrap_or_default();
    let short = |text: &str| shown_name(&outside_text(text).replace('\n', " "));
    match watcher.kind {
        WatcherKind::NewEntry | WatcherKind::PageChanged => {
            if let Some(problem) = crate::watch::address_problem(address) {
                return Err(problem);
            }
        }
        _ => {}
    }
    match watcher.kind {
        WatcherKind::NewEntry => {
            let entries = read_entries(address).await?;
            let fits: Vec<&Entry> = entries
                .iter()
                .filter(|entry| mentions(&format!("{}\n{}", entry.title, entry.summary), words))
                .collect();
            Ok(Look {
                text: seen(entries.len(), fits.len(), words, "entry", "entries"),
                items: fits.iter().take(3).map(|e| short(&e.title)).collect(),
            })
        }
        WatcherKind::PageChanged => {
            let lines = read_lines(address).await?;
            let fits: Vec<&String> = lines.iter().filter(|line| mentions(line, words)).collect();
            Ok(Look {
                text: seen(
                    lines.len(),
                    fits.len(),
                    words,
                    "line of text",
                    "lines of text",
                ),
                items: fits.iter().take(3).map(|line| short(line)).collect(),
            })
        }
        WatcherKind::NewMail => {
            let mailbox: Mailbox = watcher.mailbox.clone().unwrap_or_default();
            in_time(&mailbox.host, async {
                let (mut session, place) = mailbox::open(&mailbox).await?;
                let from = place.next.saturating_sub(50).max(1);
                let mut numbers = session.numbers(from).await?;
                let over = numbers.len().saturating_sub(20);
                numbers.drain(..over);
                let mut heads = session.heads(&numbers).await?;
                session.end().await;
                let all = heads.len();
                heads.retain(|h| mentions(&format!("{}\n{}", h.from, h.subject), words));
                Ok(Look {
                    text: if words.is_some() && all > 0 {
                        format!(
                            "Signed in. {} of the newest {all} mails fit your words.",
                            heads.len()
                        )
                    } else {
                        "Signed in.".to_string()
                    },
                    items: heads
                        .iter()
                        .rev()
                        .take(3)
                        .map(|h| short(&format!("{}: {}", h.from, h.subject)))
                        .collect(),
                })
            })
            .await
        }
        _ => Err("There is nothing to try for this kind.".into()),
    }
}

fn seen(all: usize, fits: usize, words: Option<&str>, one: &str, many: &str) -> String {
    let all = count(all, one, many);
    if words.is_some() {
        format!("Found {all}, {fits} with your words.")
    } else {
        format!("Found {all}.")
    }
}

#[cfg(test)]
#[path = "watch_web_tests.rs"]
mod tests;
