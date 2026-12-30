//! What is new in a folder or on a site, without any setup (v1.2.0).
//!
//! A person chooses a folder or a site and sees at once what is there. Each
//! later look shows what came since. If they want to hear about it by
//! themselves, an ordinary automation takes over: a watcher and a workflow
//! that puts the names or headlines into the Inbox.
//!
//! Looking only reads names, sizes and dates. No file is opened, moved or
//! changed.
//!
//! Nothing is told twice. A look and an automation that only tells share one
//! memory, and only one of them works with it at a time ([`hold`]).

use crate::db::{DbResult, SqliteDb};
use crate::schedule::{Watcher, WatcherKind};
use crate::scheduler::{workflow_consumes_input, Scheduler};
use crate::watch::{
    outside_text, scan, whole_name, FolderState, FoundFile, ScanProblem, MAX_WATCHED,
};
use crate::watch_web::{EntryState, Found, Site};
use crate::workflow::{Node, NodeKind, Workflow};
use chrono::{DateTime, SecondsFormat, SubsecRound, Utc};
use rusqlite::{params, OptionalExtension};
use serde::{de::DeserializeOwned, Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::path::Path;
use std::sync::{Arc, Mutex, OnceLock, PoisonError, Weak};
use std::time::Duration;

/// Where somebody looked, and what they saw there. Old versions ignore it.
pub(crate) const TABLE: &str = "CREATE TABLE IF NOT EXISTS lookouts (
  kind TEXT NOT NULL,
  place TEXT NOT NULL,
  state TEXT NOT NULL,
  watcher_id TEXT,
  looked_at TEXT NOT NULL,
  PRIMARY KEY (kind, place)
);";

/// What one answer lists. The numbers beside it always count everything.
const MAX_SHOWN: usize = 200;
/// What is kept of the last new things, and shown in a question.
const MAX_KEPT: usize = 20;
/// Places without an automation that are remembered.
const MAX_PLACES: i64 = 30;
/// A file that changed this recently may still be written.
const JUST_NOW: Duration = Duration::from_secs(2);
const SECOND_LOOK: Duration = Duration::from_millis(800);
/// What fits well into one message, in characters.
const MESSAGE: usize = 3_000;

// -- What the person sees --------------------------------------------------------

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum PlaceKind {
    Folder,
    /// A site or its feed.
    Feed,
}

/// A file or a headline.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Seen {
    /// The name below the folder, or the headline.
    pub name: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub size: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub link: Option<String>,
    /// When the file was changed or the headline was published, if known.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub date: Option<String>,
    /// The name was known, its content is another one now.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub new_version: bool,
}

/// What was new at one look.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct News {
    pub at: DateTime<Utc>,
    pub count: usize,
    pub items: Vec<Seen>,
}

/// The automation that tells about a place.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Repeat {
    pub watcher_id: String,
    pub workflow_id: String,
    pub enabled: bool,
    pub every_secs: u64,
    /// It only tells, so it shares its memory with the looks. Otherwise the
    /// person made more of it, and a look must not take its work away.
    pub only_tells: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Looked {
    pub kind: PlaceKind,
    pub place: String,
    /// Short, for titles: `Downloads`, `example.com`.
    pub name: String,
    pub at: DateTime<Utc>,
    /// The look before. `None`: this was the first one.
    pub since: Option<DateTime<Utc>>,
    pub total: usize,
    /// All that is there, the newest first.
    pub items: Vec<Seen>,
    /// What came since then. While the automation is paused this is what came
    /// in the pause, and it stays new until the person decides about it.
    pub fresh: Vec<Seen>,
    pub fresh_count: usize,
    /// Files that something is still writing. They count at the next look.
    pub writing: Vec<String>,
    pub writing_count: usize,
    /// What an earlier look showed as new.
    pub before: Option<News>,
    pub repeat: Option<Repeat>,
}

/// A place where somebody looked before.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Lookout {
    pub kind: PlaceKind,
    pub place: String,
    pub name: String,
    pub looked_at: DateTime<Utc>,
    pub repeat: Option<Repeat>,
}

/// What came while an automation was paused.
#[derive(Debug, Clone, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Missed {
    pub count: usize,
    pub items: Vec<Seen>,
    pub since: Option<DateTime<Utc>>,
    /// Why nobody can say it now, such as a site that does not answer.
    pub problem: Option<String>,
}

// -- Places ------------------------------------------------------------------------

#[derive(Debug, Clone, PartialEq)]
struct Place {
    kind: PlaceKind,
    at: String,
}

impl Place {
    fn new(kind: PlaceKind, text: &str) -> Result<Self, String> {
        let text = text.trim();
        let at = match kind {
            PlaceKind::Folder => {
                if !Path::new(text).is_absolute() {
                    return Err("Choose a folder, or write its full path.".into());
                }
                let path = crate::paths::with_slashes(Path::new(text));
                match path.trim_end_matches('/') {
                    "" => "/".into(),
                    // The top of a disk needs its slash.
                    disk if disk.ends_with(':') => format!("{disk}/"),
                    folder => folder.to_string(),
                }
            }
            PlaceKind::Feed => {
                let address = if text.contains("://") || !text.contains('.') {
                    text.to_string()
                } else {
                    format!("https://{text}")
                };
                if crate::watch::address_problem(&address).is_some() {
                    return Err(
                        "Write the address of a site or feed, such as https://www.example.com."
                            .into(),
                    );
                }
                address
            }
        };
        Ok(Self { kind, at })
    }

    /// Where this watcher looks, when it looks at a place of this kind.
    fn of(watcher: &Watcher) -> Option<Self> {
        match watcher.kind {
            WatcherKind::FolderChanged => Self::new(PlaceKind::Folder, &watcher.repo_dir).ok(),
            WatcherKind::NewEntry => Self::new(PlaceKind::Feed, watcher.address.as_deref()?).ok(),
            _ => None,
        }
    }

    fn name(&self) -> String {
        let name = match self.kind {
            PlaceKind::Folder => Path::new(&self.at)
                .file_name()
                .map(|name| name.to_string_lossy().into_owned()),
            PlaceKind::Feed => reqwest::Url::parse(&self.at)
                .ok()
                .and_then(|url| url.host_str().map(str::to_owned))
                .map(|host| host.strip_prefix("www.").unwrap_or(&host).to_string()),
        };
        whole_name(name.as_deref().unwrap_or(&self.at))
    }

    fn word(&self) -> &'static str {
        match self.kind {
            PlaceKind::Folder => "folder",
            PlaceKind::Feed => "feed",
        }
    }

    fn lock(&self) -> String {
        format!("{} {}", self.word(), self.at)
    }
}

/// Whether this kind can say what came while it was paused.
pub(crate) fn remembers(kind: WatcherKind) -> bool {
    matches!(kind, WatcherKind::FolderChanged | WatcherKind::NewEntry)
}

/// The workflow gets the names of new files as a text and never where they
/// are, so any name will do.
pub(crate) fn names_only(workflow: &Workflow) -> bool {
    let reads = |input| workflow_consumes_input(workflow, input);
    reads("fileNames") && !reads("filePath") && !reads("filePaths")
}

/// The workflow puts everything that is new into the Inbox and does nothing
/// else with it. Only then does the person know it already after a look: a
/// service tells others, and a condition may choose.
pub(crate) fn tells_only(workflow: &Workflow) -> bool {
    let to_inbox = |node: &Node| {
        node.kind == NodeKind::Message
            && node.config.draft.is_none()
            && node.config.send_to.as_deref() == Some("inbox")
    };
    let ends = |node: &Node| matches!(node.kind, NodeKind::Start | NodeKind::End);
    workflow.nodes.iter().any(to_inbox)
        && (workflow.nodes.iter()).all(|node| ends(node) || to_inbox(node))
}

/// The workflow only tells, whoever it is and whatever it chooses first. It
/// changes no file.
pub(crate) fn changes_no_file(workflow: &Workflow) -> bool {
    let quiet = |node: &Node| match node.kind {
        NodeKind::Message => node.config.draft.is_none(),
        kind => matches!(
            kind,
            NodeKind::Start | NodeKind::End | NodeKind::Condition | NodeKind::Data
        ),
    };
    workflow.nodes.iter().all(quiet)
}

struct Repeating {
    watcher: Watcher,
    workflow: Workflow,
    /// It has one memory with the looks.
    shares: bool,
}

impl Repeating {
    fn shown(&self) -> Repeat {
        Repeat {
            watcher_id: self.watcher.id.clone(),
            workflow_id: self.watcher.workflow_id.clone(),
            enabled: self.watcher.enabled,
            every_secs: self.watcher.source_interval_secs(),
            only_tells: self.shares,
        }
    }
}

/// The automation that tells about this place: the one that was made here, or
/// one that the person set up to do the same.
fn repeating(
    db: &SqliteDb,
    place: &Place,
    made_here: Option<&str>,
) -> Result<Option<Repeating>, String> {
    let mut found: Option<Repeating> = None;
    for watcher in db.list_watchers().map_err(|e| e.to_string())? {
        if Place::of(&watcher).as_ref() != Some(place) {
            continue;
        }
        let stored = db.get_workflow(&watcher.workflow_id);
        let Some(stored) = stored.map_err(|e| e.to_string())? else {
            continue;
        };
        let workflow = stored.definition;
        let shares = watcher.pattern.is_none()
            && watcher.words.is_none()
            && tells_only(&workflow)
            && (place.kind == PlaceKind::Feed || names_only(&workflow));
        let own = made_here == Some(watcher.id.as_str());
        if !own && !shares {
            continue;
        }
        let better = own || found.as_ref().is_none_or(|other| !other.watcher.enabled);
        if better {
            found = Some(Repeating {
                watcher,
                workflow,
                shares,
            });
        }
        if own {
            break;
        }
    }
    Ok(found)
}

// -- One at a time -----------------------------------------------------------------

pub(crate) type Held = tokio::sync::OwnedMutexGuard<()>;
type Locks = Mutex<HashMap<String, Weak<tokio::sync::Mutex<()>>>>;

/// Wait until nobody else works with this memory: a second click, another
/// device and the scheduler could all look at the same moment. A look takes
/// its place first and then the watcher, the scheduler only the watcher.
pub(crate) async fn hold(db: &SqliteDb, what: &str) -> Held {
    static LOCKS: OnceLock<Locks> = OnceLock::new();
    let key = format!("{:p} {what}", std::ptr::from_ref(db));
    let lock = {
        let mut locks = LOCKS
            .get_or_init(Locks::default)
            .lock()
            .unwrap_or_else(PoisonError::into_inner);
        locks.retain(|_, lock| lock.strong_count() > 0);
        let known = locks.get(&key).and_then(Weak::upgrade);
        known.unwrap_or_else(|| {
            let lock = Arc::new(tokio::sync::Mutex::new(()));
            locks.insert(key, Arc::downgrade(&lock));
            lock
        })
    };
    lock.lock_owned().await
}

// -- What is remembered --------------------------------------------------------------

/// The state of a place in the table.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
struct Memory {
    /// A [`FolderState`] or an [`EntryState`], as a watcher keeps it too.
    known: Option<serde_json::Value>,
    /// The watcher keeps it at the moment.
    lent: bool,
    before: Option<News>,
}

#[derive(Debug, Clone)]
struct Row {
    memory: Memory,
    watcher_id: Option<String>,
    looked_at: DateTime<Utc>,
}

impl Memory {
    fn known<T: DeserializeOwned>(&self) -> Option<T> {
        T::deserialize(self.known.as_ref()?).ok()
    }

    fn keep<T: Serialize>(&mut self, state: &T) -> Result<(), String> {
        self.known = Some(serde_json::to_value(state).map_err(|e| e.to_string())?);
        Ok(())
    }
}

fn read_row(conn: &rusqlite::Connection, place: &Place) -> DbResult<Option<Row>> {
    let row: Option<(String, Option<String>, String)> = conn
        .query_row(
            "SELECT state, watcher_id, looked_at FROM lookouts WHERE kind = ?1 AND place = ?2",
            params![place.word(), place.at],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
        )
        .optional()?;
    Ok(row.and_then(|(state, watcher_id, looked_at)| {
        Some(Row {
            memory: serde_json::from_str(&state).ok()?,
            watcher_id,
            looked_at: looked_at.parse().ok()?,
        })
    }))
}

fn save_row(conn: &rusqlite::Connection, place: &Place, row: &Row) -> DbResult<()> {
    let state = serde_json::to_string(&row.memory)?;
    conn.execute(
        "INSERT INTO lookouts (kind, place, state, watcher_id, looked_at)
         VALUES (?1, ?2, ?3, ?4, ?5)
         ON CONFLICT (kind, place) DO UPDATE SET state = excluded.state,
           watcher_id = excluded.watcher_id, looked_at = excluded.looked_at",
        params![
            place.word(),
            place.at,
            state,
            row.watcher_id,
            row.looked_at.to_rfc3339_opts(SecondsFormat::Millis, true)
        ],
    )?;
    conn.execute(
        "DELETE FROM lookouts WHERE watcher_id IS NULL AND rowid NOT IN
           (SELECT rowid FROM lookouts WHERE watcher_id IS NULL
            ORDER BY looked_at DESC, kind, place LIMIT ?1)",
        params![MAX_PLACES],
    )?;
    Ok(())
}

fn stored_row(db: &SqliteDb, place: &Place) -> Result<Option<Row>, String> {
    let row = db.connection().and_then(|conn| read_row(&conn, place));
    row.map_err(|e| e.to_string())
}

fn store_row(db: &SqliteDb, place: &Place, row: &Row) -> Result<(), String> {
    let saved = (db.connection()).and_then(|conn| save_row(&conn, place, row));
    saved.map_err(|e| e.to_string())
}

/// These watchers are deleted in the same change. What they told stays known to
/// the looks at the same places.
pub(crate) fn keep_memory(conn: &rusqlite::Connection, watchers: &[Watcher]) {
    for watcher in watchers {
        let Some(place) = Place::of(watcher) else {
            continue;
        };
        let Ok(Some(mut row)) = read_row(conn, &place) else {
            continue;
        };
        take_back(conn, &mut row, watcher);
        if row.watcher_id.as_deref() == Some(watcher.id.as_str()) {
            row.watcher_id = None;
        }
        let _ = save_row(conn, &place, &row);
    }
}

/// The looks have their own memory again, with all that the watcher told.
fn take_back(conn: &rusqlite::Connection, row: &mut Row, watcher: &Watcher) {
    if !std::mem::take(&mut row.memory.lent) {
        return;
    }
    let key = crate::scheduler::watcher_setting_key(watcher, "state");
    let state: Option<String> = conn
        .query_row("SELECT value FROM settings WHERE key = ?1", [key], |row| {
            row.get(0)
        })
        .ok();
    if let Some(state) = state.and_then(|raw| serde_json::from_str(&raw).ok()) {
        row.memory.known = Some(state);
    }
}

// -- Looking --------------------------------------------------------------------------

/// The files of a folder, and the names of those that something still writes.
async fn read_folder(folder: &str) -> Result<(Vec<FoundFile>, HashSet<String>), String> {
    let first = scan_folder(folder).await?;
    if first.iter().all(|file| file.quiet_for(JUST_NOW)) {
        return Ok((first, HashSet::new()));
    }
    tokio::time::sleep(SECOND_LOOK).await;
    let again = scan_folder(folder).await?;
    let before: HashMap<&str, &str> = first
        .iter()
        .map(|file| (file.path.as_str(), file.stamp.as_str()))
        .collect();
    let writing = again
        .iter()
        .filter(|file| before.get(file.path.as_str()) != Some(&file.stamp.as_str()))
        .map(|file| file.path.clone())
        .collect();
    Ok((again, writing))
}

async fn scan_folder(folder: &str) -> Result<Vec<FoundFile>, String> {
    let path = folder.to_string();
    let found = tokio::task::spawn_blocking(move || scan(&path, None))
        .await
        .map_err(|e| e.to_string())?;
    let shown = whole_name(folder);
    found.map_err(|problem| match problem {
        ScanProblem::Gone => format!(
            "Orchevia cannot find the folder {shown}. If it is on a USB stick or in a network, connect that first, then look again."
        ),
        ScanProblem::Unreadable(error) => format!(
            "Orchevia may not look into the folder {shown}. Allow it in the settings of your computer, or choose another folder. The computer says: {error}"
        ),
        ScanProblem::TooLarge | ScanProblem::TooMany => format!(
            "{shown} holds more than {MAX_WATCHED} files, together with the folders in it. Choose a smaller folder, such as one inside it."
        ),
    })
}

fn rfc3339(at: DateTime<Utc>) -> String {
    at.to_rfc3339_opts(SecondsFormat::Secs, true)
}

fn shown_file(file: &FoundFile, new_version: bool) -> Seen {
    Seen {
        name: whole_name(&file.path),
        size: Some(file.size()),
        link: None,
        date: file.changed[0].map(|at| rfc3339(at.into())),
        new_version,
    }
}

/// The newest first: what was changed or put there last.
fn newest(mut files: Vec<&FoundFile>) -> Vec<&FoundFile> {
    files.sort_by(|a, b| {
        let last = |file: &FoundFile| file.changed.iter().flatten().max().copied();
        last(b).cmp(&last(a)).then_with(|| a.path.cmp(&b.path))
    });
    files
}

fn shown_entry(entry: &Found) -> Seen {
    Seen {
        name: whole_name(&entry.title.split_whitespace().collect::<Vec<_>>().join(" ")),
        size: None,
        link: Some(entry.url.clone()).filter(|url| !url.is_empty()),
        date: entry.date.parse().ok().map(rfc3339),
        new_version: false,
    }
}

/// What one look found.
struct Finding {
    since: Option<DateTime<Utc>>,
    all: Vec<Seen>,
    fresh: Vec<Seen>,
    writing: Vec<String>,
}

impl Finding {
    fn of_folder(
        since: Option<DateTime<Utc>>,
        files: &[FoundFile],
        writing: HashSet<String>,
        fresh: impl Fn(&FoundFile) -> Option<bool>,
    ) -> Self {
        let sorted = newest(files.iter().collect());
        let mut writing: Vec<String> = writing.iter().map(|name| whole_name(name)).collect();
        writing.sort();
        Self {
            since,
            all: sorted.iter().map(|file| shown_file(file, false)).collect(),
            fresh: sorted
                .iter()
                .filter_map(|file| Some(shown_file(file, fresh(file)?)))
                .collect(),
            writing,
        }
    }
}

/// A look at a place that has its own memory.
async fn look_alone(
    place: &Place,
    memory: &mut Memory,
    since: Option<DateTime<Utc>>,
    at: DateTime<Utc>,
) -> Result<Finding, String> {
    if place.kind == PlaceKind::Feed {
        let site = Site::read(&place.at).await?;
        let known = memory.known::<EntryState>();
        let since = since.filter(|_| known.is_some());
        let mut state = known.unwrap_or_default();
        let news = match since {
            Some(_) => state.news(&site, None),
            None => Vec::new(),
        };
        state.remember(&site, at);
        memory.keep(&state)?;
        return Ok(Finding {
            since,
            all: site.all().iter().map(shown_entry).collect(),
            fresh: news.iter().map(shown_entry).collect(),
            writing: Vec::new(),
        });
    }
    let (files, writing) = read_folder(&place.at).await?;
    let known = memory.known::<FolderState>();
    let since = since.filter(|_| known.is_some());
    let mut state = known.unwrap_or_default();
    let finding = Finding::of_folder(since, &files, writing.clone(), |file| {
        let known = state.seen.get(&file.path);
        let new = since.is_some() && known != Some(&file.stamp) && !writing.contains(&file.path);
        new.then_some(known.is_some())
    });
    let done: Vec<&FoundFile> = (files.iter())
        .filter(|file| !writing.contains(&file.path))
        .collect();
    if state.seen.len() + done.len() > 2 * MAX_WATCHED {
        let there: HashSet<&str> = files.iter().map(|file| file.path.as_str()).collect();
        state.seen.retain(|path, _| there.contains(path.as_str()));
    }
    let done = done.into_iter();
    (state.seen).extend(done.map(|file| (file.path.clone(), file.stamp.clone())));
    memory.keep(&state)?;
    Ok(finding)
}

/// A look at a place that an automation tells about. While that is paused the
/// look records nothing: the person decides what happens with it.
async fn look_shared(
    scheduler: &Scheduler,
    repeating: &Repeating,
    at: DateTime<Utc>,
) -> Result<Finding, String> {
    let Repeating {
        watcher, workflow, ..
    } = repeating;
    scheduler.recover_dispatch(watcher)?;
    let records = watcher.enabled;
    if watcher.kind == WatcherKind::NewEntry {
        let site = Site::read(watcher.address.as_deref().unwrap_or_default()).await?;
        let known = scheduler.watch_state::<EntryState>(watcher)?;
        let first = known.is_none();
        let mut state = known.unwrap_or_default();
        let since = state.read_at;
        let mut news = Vec::new();
        if !first {
            news = state.news(&site, None);
            news.extend(state.waiting.iter().rev().cloned());
        }
        if records {
            state.remember(&site, at);
            state.waiting.clear();
            scheduler.save_watch_state(watcher, &state)?;
        }
        return Ok(Finding {
            since,
            all: site.all().iter().map(shown_entry).collect(),
            fresh: news.iter().map(shown_entry).collect(),
            writing: Vec::new(),
        });
    }
    let (files, writing) = read_folder(&watcher.repo_dir).await?;
    let known = scheduler.watch_state::<FolderState>(watcher)?;
    let since = scheduler.looked_at(watcher)?.filter(|_| known.is_some());
    let mut state = known.unwrap_or_else(|| FolderState::first(&files));
    scheduler.review_folder(watcher, workflow, &mut state, &files)?;
    let finding = Finding::of_folder(since, &files, writing.clone(), |file| {
        let new = state.waiting.contains_key(&file.path) && !writing.contains(&file.path);
        new.then(|| state.seen.contains_key(&file.path))
    });
    if records {
        let told: Vec<String> = (state.waiting.keys())
            .filter(|path| !writing.contains(*path))
            .cloned()
            .collect();
        state.claim(&told);
        scheduler.save_watch_state(watcher, &state)?;
        scheduler.save_looked_at(watcher, at)?;
    }
    Ok(finding)
}

/// Look at a folder or a site now. What this shows as new counts as known
/// from then on, unless the automation of this place is paused.
pub async fn look(db: &Arc<SqliteDb>, kind: PlaceKind, place: &str) -> Result<Looked, String> {
    let place = Place::new(kind, place)?;
    let _place = hold(db, &place.lock()).await;
    let row = stored_row(db, &place)?;
    let made_here = row.as_ref().and_then(|row| row.watcher_id.clone());
    let mut found = repeating(db, &place, made_here.as_deref())?;
    // While this waited, the scheduler or another device may have worked with
    // the same memory.
    let mut _watcher = None;
    if let Some(shared) = found.as_ref().filter(|repeating| repeating.shares) {
        _watcher = Some(hold(db, &shared.watcher.id).await);
        found = repeating(db, &place, made_here.as_deref())?;
    }
    // As it is stored, so that the next look names the same moment.
    let at = Utc::now().trunc_subsecs(3);
    let since = row.as_ref().map(|row| row.looked_at);
    let mut row = row.unwrap_or(Row {
        memory: Memory::default(),
        watcher_id: None,
        looked_at: at,
    });
    let shared = found.as_ref().filter(|repeating| repeating.shares);
    let paused = shared.is_some_and(|shared| !shared.watcher.enabled);
    let finding = match shared {
        Some(shared) => {
            let scheduler = Scheduler::new(Arc::clone(db));
            let finding = look_shared(&scheduler, shared, at).await?;
            row.memory.lent = true;
            // This was its first look: the next check must not start over.
            if !paused && shared.watcher.last_checked_at.is_none() {
                let looked = Watcher {
                    last_checked_at: Some(at),
                    ..shared.watcher.clone()
                };
                let _ = db.record_watcher_check(&shared.watcher, &looked);
            }
            finding
        }
        None => {
            if let Some(changed) = &found {
                let conn = db.connection().map_err(|e| e.to_string())?;
                take_back(&conn, &mut row, &changed.watcher);
            }
            look_alone(&place, &mut row.memory, since, at).await?
        }
    };
    let before = row.memory.before.clone();
    if !paused && !finding.fresh.is_empty() {
        row.memory.before = Some(News {
            at,
            count: finding.fresh.len(),
            items: finding.fresh.iter().take(MAX_KEPT).cloned().collect(),
        });
    }
    row.looked_at = at;
    store_row(db, &place, &row)?;
    let first = |list: &[Seen]| list.iter().take(MAX_SHOWN).cloned().collect();
    Ok(Looked {
        kind,
        name: place.name(),
        place: place.at,
        at,
        since: finding.since,
        total: finding.all.len(),
        items: first(&finding.all),
        fresh: first(&finding.fresh),
        fresh_count: finding.fresh.len(),
        writing_count: finding.writing.len(),
        writing: finding.writing.into_iter().take(MAX_KEPT).collect(),
        before,
        repeat: found.as_ref().map(Repeating::shown),
    })
}

/// Where somebody looked before, the last one first.
pub fn list(db: &SqliteDb) -> Result<Vec<Lookout>, String> {
    let rows: Vec<(String, String, Option<String>, String)> = (|| -> DbResult<_> {
        let conn = db.connection()?;
        let mut query = conn.prepare(
            "SELECT kind, place, watcher_id, looked_at FROM lookouts
             ORDER BY looked_at DESC, kind, place",
        )?;
        let rows = query.query_map([], |row| {
            Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?))
        })?;
        Ok(rows.collect::<Result<_, _>>()?)
    })()
    .map_err(|e| e.to_string())?;
    let mut places = Vec::new();
    for (kind, at, watcher_id, looked_at) in rows {
        let kind = match kind.as_str() {
            "folder" => PlaceKind::Folder,
            "feed" => PlaceKind::Feed,
            // A newer version wrote it.
            _ => continue,
        };
        let place = Place { kind, at };
        let Ok(looked_at) = looked_at.parse() else {
            continue;
        };
        places.push(Lookout {
            kind,
            name: place.name(),
            looked_at,
            repeat: repeating(db, &place, watcher_id.as_deref())?.map(|found| found.shown()),
            place: place.at,
        });
    }
    Ok(places)
}

/// Take a place off the list. Its automation goes on.
pub async fn forget(db: &SqliteDb, kind: PlaceKind, place: &str) -> Result<(), String> {
    let place = Place::new(kind, place)?;
    let _place = hold(db, &place.lock()).await;
    db.connection()
        .and_then(|conn| {
            conn.execute(
                "DELETE FROM lookouts WHERE kind = ?1 AND place = ?2",
                params![place.word(), place.at],
            )
            .map_err(Into::into)
        })
        .map(|_| ())
        .map_err(|e| e.to_string())
}

// -- Telling by itself -------------------------------------------------------------------

/// The parts one below the other, as many as fit into a message, and how many
/// more there are.
fn fitting(parts: impl ExactSizeIterator<Item = String>, gap: &str) -> String {
    let all = parts.len();
    let (mut text, mut taken) = (String::new(), 0);
    for part in parts {
        if taken > 0 {
            if text.chars().count() + gap.len() + part.chars().count() > MESSAGE {
                break;
            }
            text.push_str(gap);
        }
        text.push_str(&part);
        taken += 1;
    }
    if taken < all {
        text.push_str(&format!("{gap}And {} more.", all - taken));
    }
    outside_text(&text)
}

/// The names of new files for a message, one on each line. `true` marks a
/// file whose name was known already.
pub(crate) fn names_text(files: &[(&str, bool)]) -> String {
    let lines = files.iter().map(|(path, known)| {
        let mark = if *known { " (new version)" } else { "" };
        format!("{}{mark}", whole_name(path))
    });
    fitting(lines, "\n")
}

/// New headlines with their links for a message, the newest first. `waiting`
/// has the oldest first.
pub(crate) fn headlines_text(waiting: &[Found]) -> String {
    let parts = waiting.iter().rev().map(|entry| {
        let title = shown_entry(entry).name;
        let mut part: String = title.chars().take(200).collect();
        if title.chars().count() > 200 {
            part.push('…');
        }
        if !entry.url.is_empty() && entry.url.len() <= 500 {
            part.push('\n');
            part.push_str(&entry.url);
        }
        part
    });
    fitting(parts, "\n\n")
}

/// From now on Orchevia looks by itself and puts what is new into the Inbox.
/// It starts from the last look, so nothing is lost or told again. A second
/// click finds the automation of the first one.
pub async fn repeat(db: &Arc<SqliteDb>, kind: PlaceKind, place: &str) -> Result<Repeat, String> {
    let place = Place::new(kind, place)?;
    let _place = hold(db, &place.lock()).await;
    let row = stored_row(db, &place)?;
    let made_here = row.as_ref().and_then(|row| row.watcher_id.as_deref());
    if let Some(found) = repeating(db, &place, made_here)? {
        return Ok(found.shown());
    }
    let known = row.and_then(|row| Some((row.memory.known.clone()?, row)));
    let Some((known, mut row)) = known else {
        return Err("Look at it once first, so that Orchevia knows what is there already.".into());
    };
    let name = place.name();
    let mut workflow = workflow_for(kind, &name)?;
    crate::your_words::in_your_words(&mut workflow, crate::language::Language::of(db));
    let (watches, folder, address, every) = match kind {
        PlaceKind::Folder => (WatcherKind::FolderChanged, place.at.clone(), None, 60),
        PlaceKind::Feed => (
            WatcherKind::NewEntry,
            String::new(),
            Some(place.at.clone()),
            900,
        ),
    };
    let watcher: Watcher = serde_json::from_value(serde_json::json!({
        "id": format!("watcher-{}", uuid::Uuid::new_v4().simple()),
        "name": workflow.name,
        "workflowId": workflow.id,
        "kind": watches,
        "repoDir": folder,
        "address": address,
        "enabled": true,
        "checkIntervalSecs": every,
        "lastCheckedAt": row.looked_at,
        "lastResult": "waiting: first check",
    }))
    .map_err(|e| e.to_string())?;
    db.upsert_workflow(&workflow).map_err(|e| e.to_string())?;
    let scheduler = Scheduler::new(Arc::clone(db));
    let saved = crate::scheduler::validate_watcher_workflow(db, &watcher)
        // Its memory first: a check can begin as soon as the watcher is there.
        .and_then(|()| scheduler.save_watch_state(&watcher, &known))
        .and_then(|()| scheduler.save_looked_at(&watcher, row.looked_at))
        .and_then(|()| db.upsert_watcher(&watcher).map_err(|e| e.to_string()));
    if let Err(problem) = saved {
        let _ = db.delete_settings(&format!("watcher.{}.", watcher.id));
        let _ = db.delete_workflow(&workflow.id);
        return Err(problem);
    }
    row.memory.lent = true;
    row.watcher_id = Some(watcher.id.clone());
    store_row(db, &place, &row)?;
    Ok(Repeating {
        watcher,
        workflow,
        shares: true,
    }
    .shown())
}

/// The templates that such an automation is made of.
const FILES: &str = "new-files";
const HEADLINES: &str = "new-headlines";

fn workflow_for(kind: PlaceKind, name: &str) -> Result<Workflow, String> {
    let id = match kind {
        PlaceKind::Folder => FILES,
        PlaceKind::Feed => HEADLINES,
    };
    let template = crate::templates::builtin_templates()
        .into_iter()
        .find(|template| template.id == id)
        .ok_or("The template for this is missing.")?;
    let mut workflow = crate::templates::instantiate(&template, &HashMap::new(), true)?.workflow;
    // Two braces would be read as a variable.
    let name = outside_text(name).chars().take(80).collect::<String>();
    workflow.name = format!("New in {name}");
    for node in &mut workflow.nodes {
        if node.kind == NodeKind::Message {
            node.config.subject = Some(workflow.name.clone());
        }
    }
    Ok(workflow)
}

// -- Pause and go on ---------------------------------------------------------------------

fn paused_watcher(db: &SqliteDb, id: &str) -> Result<Watcher, String> {
    db.get_watcher(id)
        .map_err(|e| e.to_string())?
        .ok_or_else(|| "This automation was deleted.".to_string())
}

fn workflow_of(db: &SqliteDb, watcher: &Watcher) -> Result<Workflow, String> {
    db.get_workflow(&watcher.workflow_id)
        .map_err(|e| e.to_string())?
        .map(|stored| stored.definition)
        .ok_or_else(|| "The workflow of this automation was deleted.".to_string())
}

/// What came while this watcher was paused. Nothing is recorded.
pub async fn missed(db: &Arc<SqliteDb>, id: &str) -> Result<Missed, String> {
    let _watcher = hold(db, id).await;
    let watcher = paused_watcher(db, id)?;
    // One that never looked, or starts anew, knows of nothing before.
    if watcher.enabled || !remembers(watcher.kind) || watcher.last_checked_at.is_none() {
        return Ok(Missed::default());
    }
    let scheduler = Scheduler::new(Arc::clone(db));
    scheduler.recover_dispatch(&watcher)?;
    let failed = |problem: String, since| Missed {
        since,
        problem: Some(problem),
        ..Missed::default()
    };
    let found = if watcher.kind == WatcherKind::NewEntry {
        let Some(state) = scheduler.watch_state::<EntryState>(&watcher)? else {
            return Ok(Missed::default());
        };
        let since = state.read_at;
        let site = match Site::read(watcher.address.as_deref().unwrap_or_default()).await {
            Ok(site) => site,
            Err(problem) => return Ok(failed(problem, since)),
        };
        let mut news = state.news(&site, watcher.words.as_deref());
        news.extend(state.waiting.iter().rev().cloned());
        (
            news.len(),
            news.iter().map(shown_entry).collect::<Vec<_>>(),
            since,
        )
    } else {
        let Some(mut state) = scheduler.watch_state::<FolderState>(&watcher)? else {
            return Ok(Missed::default());
        };
        let since = scheduler.looked_at(&watcher)?;
        let files = match scan_matching(&watcher).await {
            Ok(files) => files,
            Err(problem) => return Ok(failed(problem, since)),
        };
        let workflow = workflow_of(db, &watcher)?;
        let notes = scheduler.review_folder(&watcher, &workflow, &mut state, &files)?;
        let waiting = files
            .iter()
            .filter(|file| state.waiting.contains_key(&file.path))
            .collect();
        let shown: Vec<Seen> = newest(waiting)
            .into_iter()
            .map(|file| shown_file(file, state.seen.contains_key(&file.path)))
            .collect();
        (shown.len() + notes.overflow, shown, since)
    };
    let (count, items, since) = found;
    Ok(Missed {
        count,
        items: items.into_iter().take(MAX_KEPT).collect(),
        since,
        problem: None,
    })
}

/// Turn on a watcher that begins with what was there at an earlier moment, so
/// that everything since counts as new. One that looked there itself since then
/// may have worked on some of it, and must not do that again.
pub(crate) async fn start_from(
    db: &Arc<SqliteDb>,
    id: &str,
    state: &serde_json::Value,
    at: DateTime<Utc>,
) -> Result<(), String> {
    let _watcher = hold(db, id).await;
    let before = paused_watcher(db, id)?;
    if before.enabled || before.last_checked_at.is_some_and(|last| last > at) {
        return Err(
            "This automation looked there already, so it starts with what comes from now on."
                .into(),
        );
    }
    let mut next = before.clone();
    next.enabled = true;
    crate::scheduler::validate_watcher_workflow(db, &next)?;
    next.prepare_save(Some(&before));
    next.start_with_newest = false;
    let scheduler = Scheduler::new(Arc::clone(db));
    scheduler.start_from(&before, state)?;
    scheduler.save_looked_at(&before, at)?;
    next.last_checked_at = Some(at);
    let saved = db.record_watcher_check(&before, &next);
    if !saved.map_err(|e| e.to_string())? {
        return Err("This automation was changed meanwhile. Try again.".into());
    }
    Ok(())
}

async fn scan_matching(watcher: &Watcher) -> Result<Vec<FoundFile>, String> {
    let (folder, pattern) = (watcher.repo_dir.clone(), watcher.pattern.clone());
    tokio::task::spawn_blocking(move || crate::watch::scan_folder(&folder, pattern.as_deref()))
        .await
        .map_err(|e| e.to_string())?
}

/// Turn a paused watcher on again. `tell`: what came meanwhile counts as new
/// and goes on its way now. Otherwise all that is there at this moment is
/// known, and only what comes later counts. Kinds that cannot say what came
/// always start from now.
pub async fn resume(db: &Arc<SqliteDb>, id: &str, tell: bool) -> Result<Watcher, String> {
    resume_if_unchanged(db, id, tell, None).await
}

/// Only apply an answer to the paused watcher it was given for.
pub async fn resume_if_unchanged(
    db: &Arc<SqliteDb>,
    id: &str,
    tell: bool,
    expected: Option<&Watcher>,
) -> Result<Watcher, String> {
    let _watcher = hold(db, id).await;
    let before = paused_watcher(db, id)?;
    if expected.is_some_and(|one| one != &before) {
        return Err("This automation was changed meanwhile. Try again.".into());
    }
    if before.enabled {
        return Ok(before);
    }
    let mut next = before.clone();
    next.enabled = true;
    crate::scheduler::validate_watcher_workflow(db, &next)?;
    next.prepare_save(Some(&before));
    if let Some(last) = before.last_checked_at.filter(|_| remembers(before.kind)) {
        let scheduler = Scheduler::new(Arc::clone(db));
        scheduler.recover_dispatch(&before)?;
        let now = Utc::now();
        if tell {
            settle(&scheduler, &before).await?;
            // It is due at once, also after a short pause.
            let interval = i64::try_from(next.interval_secs()).unwrap_or(i64::MAX);
            let due = now - chrono::Duration::seconds(interval);
            next.last_checked_at = Some(last.min(due));
        } else {
            let known = start_from_now(&scheduler, &before, now).await?;
            next.last_checked_at = known.then_some(now);
            if !known {
                // Nor does what waited before the pause.
                scheduler.forget_watch_state(&before)?;
            }
        }
        // Otherwise the first look that works records what is there.
        next.last_result = Some("waiting: first check after the pause".into());
    }
    if !db
        .record_watcher_check(&before, &next)
        .map_err(|e| e.to_string())?
    {
        return Err("This automation was changed meanwhile. Try again.".into());
    }
    Ok(next)
}

/// The person saw these files in the question, so they need not wait for a
/// second check, unless something still writes them.
async fn settle(scheduler: &Scheduler, watcher: &Watcher) -> Result<(), String> {
    if watcher.kind != WatcherKind::FolderChanged {
        return Ok(());
    }
    let Some(mut state) = scheduler.watch_state::<FolderState>(watcher)? else {
        return Ok(());
    };
    // The check says what is wrong, and finds the files when that is over.
    let Ok(files) = scan_matching(watcher).await else {
        return Ok(());
    };
    let workflow = workflow_of(&scheduler.db, watcher)?;
    scheduler.review_folder(watcher, &workflow, &mut state, &files)?;
    for file in files.iter().filter(|file| file.quiet_for(JUST_NOW)) {
        if let Some(waiting) = state.waiting.get_mut(&file.path) {
            waiting.settled = true;
        }
    }
    scheduler.save_watch_state(watcher, &state)
}

/// Whether what is there now could be recorded as known.
async fn start_from_now(
    scheduler: &Scheduler,
    watcher: &Watcher,
    now: DateTime<Utc>,
) -> Result<bool, String> {
    if watcher.kind == WatcherKind::NewEntry {
        let Ok(site) = Site::read(watcher.address.as_deref().unwrap_or_default()).await else {
            return Ok(false);
        };
        let mut state = scheduler
            .watch_state::<EntryState>(watcher)?
            .unwrap_or_default();
        state.remember(&site, now);
        state.waiting.clear();
        scheduler.start_from(watcher, &state)?;
        return Ok(true);
    }
    let Ok(files) = scan_matching(watcher).await else {
        return Ok(false);
    };
    let mut state = scheduler
        .watch_state::<FolderState>(watcher)?
        .unwrap_or_default();
    let first = FolderState::first(&files);
    state.seen.extend(first.seen);
    state = FolderState {
        seen: state.seen,
        arrivals: state.arrivals,
        ..FolderState::default()
    };
    scheduler.start_from(watcher, &state)?;
    scheduler.save_looked_at(watcher, now)?;
    Ok(true)
}

#[cfg(test)]
#[path = "lookout_tests.rs"]
mod tests;
