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
pub(crate) const MAIL_PATIENCE: Duration = Duration::from_secs(60);
/// After so many changes in a row the page probably changes all the time.
const RESTLESS: u32 = 5;
/// A run that was started by a run that was started by …
const MAX_CHAIN: usize = 20;
/// What may wait for a free place. More stays where it is, or is said to be
/// left out.
pub(crate) const MAX_QUEUE: usize = 100;
/// Parts of a page's new text that may wait, each for its own run.
const MAX_PARTS: usize = 5;
/// Mails whose sender and subject are read together, and how often in one check.
const MAIL_PAGE: usize = 50;
const MAIL_PAGES: usize = 10;
/// After so many runs that each led to the next mail, the watcher slows down.
pub(crate) const MAX_IN_A_ROW: usize = 10;
const RUNS_PAGE: usize = 200;

// -- What is remembered ----------------------------------------------------------

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub(crate) struct EntryState {
    known: Vec<String>,
    /// Found, but not handed to a run yet. The oldest is first.
    pub(crate) waiting: Vec<Found>,
    pub(crate) read_at: Option<DateTime<Utc>>,
}

impl EntryState {
    /// What a site has that is not known yet, in the order of the site.
    pub(crate) fn news(&self, site: &Site, words: Option<&str>) -> Vec<Found> {
        // A list can also name the same entry twice.
        let mut known: HashSet<String> = self.known.iter().cloned().collect();
        // A site that gave its entries new names did not write them again.
        let before = self.read_at.map(|at| at - chrono::Duration::days(2));
        let old = |entry: &Entry| matches!((time_of(entry), before), (Some(at), Some(before)) if at < before);
        site.entries
            .iter()
            .filter(|entry| known.insert(entry_mark(entry)) && !old(entry))
            .filter(|entry| mentions(&format!("{}\n{}", entry.title, entry.summary), words))
            .map(|entry| found(entry, site.own_network))
            .collect()
    }

    /// What waited before a pause waits again, and what was known then stays
    /// known: a site can take an entry away and bring it back.
    pub(crate) fn put_back(&mut self, kept: Self) {
        let now = std::mem::replace(&mut self.known, kept.known);
        remember(&mut self.known, now.into_iter(), MAX_KNOWN);
        let now = std::mem::replace(&mut self.waiting, kept.waiting);
        for one in now {
            if !self.waiting.contains(&one) {
                self.waiting.push(one);
            }
        }
    }

    /// From now on all of this is known.
    pub(crate) fn remember(&mut self, site: &Site, now: DateTime<Utc>) {
        remember(
            &mut self.known,
            site.entries.iter().map(entry_mark),
            MAX_KNOWN,
        );
        self.read_at = Some(now);
    }
}

/// The entries of a site as one look found them, the newest first.
pub(crate) struct Site {
    entries: Vec<Entry>,
    /// It is in the network of the person.
    own_network: bool,
}

impl Site {
    pub(crate) async fn read(address: &str) -> Result<Self, String> {
        let own_network = reqwest::Url::parse(address).is_ok_and(|url| {
            url.host_str()
                .is_some_and(crate::web_request::names_own_network)
        });
        Ok(Self {
            entries: read_entries(address).await?,
            own_network,
        })
    }

    pub(crate) fn all(&self) -> Vec<Found> {
        let entries = self.entries.iter();
        entries
            .map(|entry| found(entry, self.own_network))
            .collect()
    }
}

/// An entry as a run gets it.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub(crate) struct Found {
    pub(crate) title: String,
    pub(crate) url: String,
    pub(crate) text: String,
    pub(crate) date: String,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
struct PageState {
    /// Marks of the lines at the last look.
    lines: Vec<String>,
    /// New text, in parts that each fit into one run.
    waiting: Vec<String>,
    read_at: Option<DateTime<Utc>>,
    /// The lines of another page altogether, such as an error page, that the
    /// last look found.
    odd: Vec<String>,
    changes: u32,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub(crate) struct MailState {
    pub(crate) validity: u32,
    /// The last mail that was looked at. The ones after it are new.
    last: u32,
    pub(crate) waiting: Vec<Head>,
    pub(crate) read_at: Option<DateTime<Utc>>,
    /// More mails came than one check reads. They stay on the server.
    pub(crate) behind: bool,
    /// The sender of the last run's mail, and how many of the runs before it
    /// each led to the next mail.
    sender: String,
    in_a_row: usize,
    started_at: Option<DateTime<Utc>>,
    held: bool,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
struct RunState {
    /// Everything that ended before this was looked at.
    since: Option<DateTime<Utc>>,
    /// Runs since then that were looked at, with the time they ended.
    handled: Vec<(String, DateTime<Utc>)>,
    waiting: Vec<String>,
}

pub(crate) fn mark(text: &str) -> String {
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

pub(crate) fn or<'a>(text: &'a str, other: &'a str) -> &'a str {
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
    crate::web_request::send(
        &request,
        &none,
        PATIENCE,
        1,
        |_| Duration::ZERO,
        &flag,
        crate::web_request::Reach {
            typed: true,
            ..Default::default()
        },
        None,
    )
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

pub(crate) async fn in_time<T>(
    host: &str,
    work: impl std::future::Future<Output = Result<T, String>>,
) -> Result<T, String> {
    tokio::time::timeout(MAIL_PATIENCE, work)
        .await
        .unwrap_or_else(|_| Err(format!("{host} did not answer in time.")))
}

/// Whether runs and mails follow each other so closely that the next one
/// waits.
pub(crate) fn goes_around(
    in_a_row: usize,
    started_at: Option<DateTime<Utc>>,
    now: DateTime<Utc>,
) -> bool {
    in_a_row >= MAX_IN_A_ROW && started_at.is_some_and(|at| now - at < chrono::Duration::hours(1))
}

/// Save the files of a mail into the folder that the person chose, if any.
pub(crate) async fn save_files(
    folder: &str,
    mail: &mut mailbox::Mail,
) -> Result<mailbox::Saved, String> {
    if folder.is_empty() {
        return Ok(mailbox::Saved::default());
    }
    let files = std::mem::take(&mut mail.files);
    let mut saved = mailbox::save_all(Path::new(folder), files).await?;
    mail.left_out.append(&mut saved.left_out);
    Ok(saved)
}

/// What a run gets from a mail.
pub(crate) fn mail_event(
    mail: &mailbox::Mail,
    saved: &mailbox::Saved,
) -> Result<HashMap<String, String>, String> {
    let paths: Vec<String> = saved
        .paths
        .iter()
        .map(|path| path.to_string_lossy().replace('\\', "/"))
        .collect();
    let files = serde_json::to_string(&paths).map_err(|e| e.to_string())?;
    Ok(HashMap::from([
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
        ("mailFiles".to_string(), files),
    ]))
}

/// Add the new mails to the ones that wait, some at a time: what is not read
/// yet stays on the server for the next check. The first look only learns what
/// is there, and takes the newest one `with_newest`.
pub(crate) async fn read_new_heads(
    mailbox: &Mailbox,
    state: &mut MailState,
    first: bool,
    with_newest: bool,
    wanted: impl Fn(&Head) -> bool,
) -> Result<mailbox::Open, String> {
    let host = &mailbox.host;
    let (mut session, place) = in_time(host, mailbox::open(mailbox)).await?;
    if first || state.validity != place.validity {
        state.waiting.clear();
        state.validity = place.validity;
        state.last = place.next.saturating_sub(1);
        state.behind = false;
        if first && with_newest {
            let newest = in_time(host, async {
                let numbers = session.newest(place, MAIL_PAGE as u32).await?;
                session.heads(&numbers).await
            });
            let mut newest = newest.await?;
            state.last = newest
                .last()
                .map_or(state.last, |head| head.uid.max(state.last));
            newest.retain(wanted);
            state.waiting.extend(newest.pop());
        }
        return Ok(session);
    }
    let from = state.last.saturating_add(1);
    let numbers = match place.next > from {
        true => in_time(host, session.numbers(from)).await?,
        false => Vec::new(),
    };
    state.behind = false;
    for (at, page) in numbers.chunks(MAIL_PAGE).enumerate() {
        if at == MAIL_PAGES || state.waiting.len() >= MAX_QUEUE {
            state.behind = true;
            return Ok(session);
        }
        let mut heads = in_time(host, session.heads(page)).await?;
        heads.retain(&wanted);
        state.waiting.extend(heads);
        state.last = page.last().copied().unwrap_or(state.last);
    }
    state.last = state.last.max(place.next.saturating_sub(1));
    Ok(session)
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
            .is_some_and(|state| {
                state["behind"] == true
                    || state["waiting"]
                        .as_array()
                        .is_some_and(|list| !list.is_empty())
            })
    }

    /// Whether to look at the source again, or only at what waits.
    pub(crate) fn look_now(
        watcher: &Watcher,
        read_at: Option<DateTime<Utc>>,
        now: DateTime<Utc>,
    ) -> bool {
        !watcher.more
            || read_at.is_none_or(|at| {
                now.signed_duration_since(at).num_seconds()
                    >= i64::try_from(watcher.source_interval_secs()).unwrap_or(i64::MAX)
            })
    }

    fn skipped(&self, watcher: &Watcher, what: &str) {
        self.notify(
            "watcher-error",
            "Automation skipped some",
            &format!("Automation '{}': {what}", watcher.name),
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
        let workflow = self.definition(watcher)?;
        let together = workflow_consumes_input(&workflow, "entryList");
        if first || Self::look_now(watcher, state.read_at, now) {
            let site = Site::read(watcher.address.as_deref().unwrap_or_default()).await?;
            let mut fresh = state.news(&site, watcher.words.as_deref());
            if first {
                fresh.truncate(usize::from(watcher.start_with_newest));
            }
            state.remember(&site, now);
            // All together they need one run only.
            let most = if together { MAX_QUEUE } else { MAX_FOUND };
            let room = most.min(MAX_QUEUE.saturating_sub(state.waiting.len()));
            if fresh.len() > room {
                let waiting = match state.waiting.len() {
                    0 => String::new(),
                    number => format!(" while {number} still wait"),
                };
                self.skipped(
                    watcher,
                    &format!(
                        "{} at once{waiting}. Only the newest {room} start a run.",
                        count(fresh.len(), "new entry", "new entries"),
                    ),
                );
                fresh.truncate(room);
            }
            // The oldest starts first.
            state.waiting.extend(fresh.into_iter().rev());
            self.save_watch_state(watcher, &state)?;
            if first && state.waiting.is_empty() {
                return quiet(format!(
                    "first check done, {}. The next new one starts a run",
                    count(
                        site.entries.len(),
                        "entry already known",
                        "entries already known"
                    )
                ));
            }
        }
        if state.waiting.is_empty() {
            return quiet("no new entries");
        }
        if !self.may_start(watcher, None, budget)? {
            return summary(watcher, &[], state.waiting.len(), "");
        }
        let mut claimed = state.clone();
        let (event, what) = if together {
            let list = crate::lookout::headlines_text(&claimed.waiting);
            let all = count(claimed.waiting.len(), "entry", "entries");
            claimed.waiting.clear();
            (HashMap::from([("entryList".to_string(), list)]), all)
        } else if workflow_consumes_input(&workflow, "entries") {
            let (list, taken) = listed(&claimed.waiting)?;
            claimed.waiting.drain(..taken);
            (
                HashMap::from([("entries".to_string(), list)]),
                count(taken, "entry", "entries"),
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
            if strange && !state.odd.iter().any(|mark| marks.contains(mark)) {
                state.odd = marks;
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
                let whole = add_lines(
                    &mut state.waiting,
                    &fresh,
                    if first { 1 } else { MAX_PARTS },
                );
                if !whole && !first {
                    self.skipped(watcher, "the page has more new text than its runs can take. A part of it was left out.");
                }
            }
            state.changes = if news && !first { state.changes + 1 } else { 0 };
            let all = marks.len();
            state.lines = marks;
            state.odd = Vec::new();
            self.save_watch_state(watcher, &state)?;
            if state.changes == RESTLESS {
                self.notify(
                    "watcher-error",
                    "A page changes all the time",
                    &format!(
                        "Automation '{}': the page was different at each of the last {RESTLESS} checks. If these changes do not matter to you, add words that you look for, or check it less often.",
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
            return summary(watcher, &[], state.waiting.len(), "");
        }
        let mut claimed = state.clone();
        let changes = claimed.waiting.remove(0);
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
            claimed.waiting.len(),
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
        if mailbox.is_outlook() {
            return self.poll_outlook(starter, watcher, now, budget).await;
        }
        let began = std::time::Instant::now();
        let stored = self.watch_state::<MailState>(watcher)?;
        let first = stored.is_none();
        let mut state = stored.unwrap_or_default();
        let mut open = None;
        // With a full queue the others stay on the server, where none is lost.
        let room = state.waiting.len() < MAX_QUEUE;
        if first || (room && (state.behind || Self::look_now(watcher, state.read_at, now))) {
            let known = state.waiting.len();
            let session = self
                .read_heads(watcher, &mailbox, &mut state, first)
                .await?;
            state.read_at = Some(now);
            self.save_watch_state(watcher, &state)?;
            if state.waiting.len() > known {
                starter.look_at_waiting(&watcher.workflow_id);
            }
            if first && state.waiting.is_empty() {
                session.end().await;
                return quiet("first check done. The next new mail starts a run");
            }
            open = Some(session);
        }
        let mut done = Vec::new();
        while !state.waiting.is_empty() {
            // The other automations wait too.
            if began.elapsed() > MAIL_PATIENCE || !self.may_start(watcher, None, budget)? {
                break;
            }
            let next = state
                .waiting
                .first()
                .map(|head| (&*head.address, &*head.at));
            let in_a_row = self.led_to(watcher, &state.sender, state.in_a_row, next)?;
            if goes_around(in_a_row, state.started_at, now) {
                if !state.held {
                    state.held = true;
                    self.save_watch_state(watcher, &state)?;
                    self.tell_circle(watcher, in_a_row, &state.sender);
                }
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
                        session.end().await;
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
            // A large mail takes a while. Its files belong into the folder
            // that the person wants now.
            if !self.watcher_current(watcher)? {
                return Err(crate::watch_poll::CHANGED.into());
            }
            let saved = save_files(folder, &mut mail).await?;
            let event = mail_event(&mail, &saved)?;
            claimed.held &= in_a_row >= MAX_IN_A_ROW;
            claimed.in_a_row = in_a_row;
            claimed.sender = head.address;
            claimed.started_at = Some(now);
            let started = self.start_claimed(starter, watcher, &state, &claimed, event, budget);
            let run = started.inspect_err(|_| saved.remove())?;
            state = claimed;
            done.push(format!(
                "{} → {run}",
                shown_name(or(&mail.subject, "a mail"))
            ));
            if !folder.is_empty() {
                self.tell_left_out(watcher, &mut mail);
            }
        }
        if let Some(session) = open {
            session.end().await;
        }
        if done.is_empty() && state.waiting.is_empty() {
            return quiet("no new mails");
        }
        if state.held && done.is_empty() {
            return quiet(format!(
                "each run was followed by the next mail, so it starts one run an hour ({} waiting)",
                state.waiting.len()
            ));
        }
        summary(watcher, &done, state.waiting.len(), "new mail")
    }

    /// [`read_new_heads`], without the mails that the workflow itself sent.
    async fn read_heads(
        &self,
        watcher: &Watcher,
        mailbox: &Mailbox,
        state: &mut MailState,
        first: bool,
    ) -> Result<mailbox::Open, String> {
        let since = state.read_at.map(|at| at - chrono::Duration::minutes(1));
        // A mail that the workflow itself sent must not start the next run.
        let spans = self.work_spans(watcher, since, None)?;
        let wanted = |head: &Head| {
            let own =
                head.address.eq_ignore_ascii_case(&mailbox.user) && opened_during(&head.at, &spans);
            !own && mentions(
                &format!("{}\n{}", head.from, head.subject),
                watcher.words.as_deref(),
            )
        };
        read_new_heads(mailbox, state, first, watcher.start_with_newest, wanted).await
    }

    /// How many runs in a row were each followed at once by the next mail of
    /// the same `sender`, with the mail that is next now (its address and when
    /// it came).
    pub(crate) fn led_to(
        &self,
        watcher: &Watcher,
        sender: &str,
        in_a_row: usize,
        next: Option<(&str, &str)>,
    ) -> Result<usize, String> {
        let Some((address, at)) = next else {
            return Ok(0);
        };
        if address.is_empty() || address != sender {
            return Ok(0);
        }
        let runs = self
            .db
            .list_workflow_runs(&watcher.workflow_id, 1)
            .map_err(|e| e.to_string())?;
        // Services take a moment to deliver a mail.
        let spans: Vec<_> = runs
            .iter()
            .map(|run| {
                let end = run.finished_at.map(|at| at + chrono::Duration::minutes(10));
                (run.started_at, end)
            })
            .collect();
        Ok(match opened_during(at, &spans) {
            true => in_a_row + 1,
            false => 0,
        })
    }

    pub(crate) fn tell_circle(&self, watcher: &Watcher, in_a_row: usize, sender: &str) {
        self.notify(
            "watcher-error",
            "Mails may go around in a circle",
            &format!(
                "Automation '{}': {in_a_row} times in a row, a run was followed at once by the next mail from {}. If the workflow itself causes these mails, let it send them elsewhere, or add words that only the right mails have. Until then it starts one run an hour.",
                watcher.name,
                shown_name(sender)
            ),
            None,
        );
    }

    pub(crate) fn tell_left_out(&self, watcher: &Watcher, mail: &mut mailbox::Mail) {
        if mail.left_out.is_empty() {
            return;
        }
        mail.left_out.truncate(5);
        self.notify(
            "watcher-error",
            "Files of a mail were not saved",
            &format!(
                "Automation '{}', mail '{}': {}.",
                watcher.name,
                shown_name(&mail.subject),
                mail.left_out.join(", ")
            ),
            None,
        );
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
        let ended = |since: DateTime<Utc>| {
            self.db
                .list_ended_runs(wanted, since, RUNS_PAGE)
                .map_err(|e| e.to_string())
        };
        // Two runs that end together can be written down in the other order,
        // and a clock can be set back a little.
        let slack = chrono::Duration::minutes(10);
        let stored = self.watch_state::<RunState>(watcher)?;
        let Some((mut state, mut since)) = stored.and_then(|state| {
            let since = state.since?;
            Some((state, since))
        }) else {
            // Whatever ended before now is not news, however many there are.
            let mut since = Utc::now() - slack;
            let mut handled: Vec<(String, DateTime<Utc>)> = Vec::new();
            loop {
                let page = ended(since)?;
                let last = page.last().map(|(_, at)| *at);
                handled.retain(|run| !page.contains(run));
                let full = page.len() >= RUNS_PAGE;
                handled.extend(page);
                match last.filter(|at| full && *at > since) {
                    Some(at) => since = at,
                    None => break,
                }
            }
            since = Utc::now() - slack;
            let state = RunState {
                since: Some(since),
                handled,
                waiting: Vec::new(),
            };
            self.save_watch_state(watcher, &state)?;
            return quiet(if watcher.kind == WatcherKind::WorkflowFailed {
                "first check done. The next failure starts a run"
            } else {
                "first check done. The next finished run starts one"
            });
        };
        // By the time they ended, so a long run is seen too. A full queue
        // leaves the others for later: they stay in the list of runs.
        while state.waiting.len() < MAX_QUEUE {
            let page = ended(since)?;
            let known: HashSet<&String> = state.handled.iter().map(|(id, _)| id).collect();
            let new: Vec<(String, DateTime<Utc>)> = page
                .iter()
                .filter(|(id, _)| !known.contains(id))
                .cloned()
                .collect();
            for (id, _) in &new {
                let run = self.db.get_run(id).map_err(|e| e.to_string())?;
                let Some(run) = run.filter(|run| !run.execution.options.practice()) else {
                    continue;
                };
                let other = watcher
                    .after_workflow
                    .as_ref()
                    .is_some_and(|id| *id != run.workflow_id);
                if !other
                    && run.workflow_id != watcher.workflow_id
                    && !self.goes_in_circles(&run, &watcher.workflow_id)?
                {
                    state.waiting.push(run.id);
                }
            }
            let last = page.last().map(|(_, at)| *at);
            state.handled.extend(new);
            if page.len() < RUNS_PAGE {
                since = since.max(Utc::now() - slack);
                break;
            }
            // More than a page can only end at one moment when a clock stands
            // still.
            match last.filter(|at| *at > since) {
                Some(at) => since = at,
                None => break,
            }
        }
        state.since = Some(since);
        state.handled.retain(|(_, at)| *at >= since);
        self.save_watch_state(watcher, &state)?;
        if state.waiting.is_empty() {
            return quiet("nothing new");
        }
        let mut started = Vec::new();
        while let Some(id) = state.waiting.first().cloned() {
            let mut claimed = state.clone();
            claimed.waiting.remove(0);
            let Some(run) = self.db.get_run(&id).map_err(|e| e.to_string())? else {
                // Deleted while it waited.
                state = claimed;
                self.save_watch_state(watcher, &state)?;
                continue;
            };
            if !self.may_start(watcher, None, budget)? {
                break;
            }
            let (name, result) = self.ending(&run)?;
            let event = HashMap::from([
                ("endedWorkflow".to_string(), name.clone()),
                ("endedRunId".to_string(), id),
                ("endedResult".to_string(), result),
            ]);
            let new = self.start_claimed(starter, watcher, &state, &claimed, event, budget)?;
            state = claimed;
            started.push(format!("{} → {new}", shown_name(&name)));
        }
        if started.is_empty() && state.waiting.is_empty() {
            return quiet("nothing new");
        }
        let reason = if watcher.kind == WatcherKind::WorkflowFailed {
            "a workflow failed"
        } else {
            "a workflow was done"
        };
        summary(watcher, &started, state.waiting.len(), reason)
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

/// Put new lines into parts of the size that one run takes. `false` when some
/// had to be left out.
fn add_lines(parts: &mut Vec<String>, lines: &[&str], most: usize) -> bool {
    for line in lines {
        let line = outside_text(line);
        let size = line.chars().count();
        if size == 0 {
            continue;
        }
        let fits = parts
            .last()
            .is_some_and(|part| part.chars().count() + 1 + size <= crate::watch::MAX_OUTSIDE_TEXT);
        if fits {
            if let Some(part) = parts.last_mut() {
                part.push('\n');
                part.push_str(&line);
            }
        } else if parts.len() < most {
            parts.push(line);
        } else {
            return false;
        }
    }
    true
}

/// As many of the first ones as an input can hold, as a list for the step
/// "Work on a list", and how many these are.
pub(crate) fn listed(all: &[Found]) -> Result<(String, usize), String> {
    let (mut limit, mut taken) = (2_000, all.len());
    loop {
        let short: Vec<serde_json::Value> = all
            .iter()
            .take(taken)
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
        // Letters of a brace that a text ends with stay apart in JSON.
        if outside_text(&text) == text {
            return Ok((text, taken));
        }
        if limit > 0 {
            limit /= 2;
        } else if taken > 1 {
            taken -= 1;
        } else {
            return Err("An entry is too long for a run.".into());
        }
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
pub async fn look(db: &crate::db::SqliteDb, watcher: &Watcher) -> Result<Look, String> {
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
            if mailbox.is_outlook() {
                let heads =
                    in_time(crate::outlook::HOST, crate::outlook::look(db, &mailbox)).await?;
                return Ok(look_at_mails(heads, words));
            }
            in_time(&mailbox.host, async {
                let (mut session, place) = mailbox::open(&mailbox).await?;
                let numbers = session.newest(place, 20).await?;
                let heads = session.heads(&numbers).await?;
                session.end().await;
                let heads = heads.into_iter().rev().map(|h| (h.from, h.subject));
                Ok(look_at_mails(heads.collect(), words))
            })
            .await
        }
        _ => Err("There is nothing to try for this kind.".into()),
    }
}

/// Sender and subject of the newest mails, newest first.
fn look_at_mails(mut mails: Vec<(String, String)>, words: Option<&str>) -> Look {
    let all = mails.len();
    mails.retain(|(from, subject)| mentions(&format!("{from}\n{subject}"), words));
    Look {
        text: if words.is_some() && all > 0 {
            format!(
                "Signed in. {} of the newest {all} mails fit your words.",
                mails.len()
            )
        } else {
            "Signed in.".to_string()
        },
        items: mails
            .iter()
            .take(3)
            .map(|(from, subject)| {
                shown_name(&outside_text(&format!("{from}: {subject}")).replace('\n', " "))
            })
            .collect(),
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
pub(crate) mod tests;
