//! Put files back as they were before a run.
//!
//! Before an AI step or a command starts, the files of its folder are copied
//! to Orchevia's own folder. A file that did not change since an earlier look
//! is not copied again, so usually only the first look takes time. When the
//! step ended, the folder is compared with that look, and the run remembers
//! what changed. The person can put back every file, or some, and can take
//! that back too. Nothing leaves this computer, and the copies go after
//! [`KEEP_DAYS`] days.

use crate::db::{RunStatus, SqliteDb};
use crate::outputs::{change_times, git_storage};
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet, VecDeque};
use std::fs::Metadata;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::{Duration, Instant, SystemTime};

/// `0` turns it off.
pub const SETTING: &str = "undo.files";
pub const KEEP_DAYS: i64 = 14;
const KEEP_RUNS: usize = 20;
const KEEP_BYTES: u64 = 1024 * 1024 * 1024;

/// A larger file is not copied, only noticed.
const MAX_FILE: u64 = 20 * 1024 * 1024;
/// What the copies of one folder take at most.
const MAX_COPIED: u64 = 500 * 1024 * 1024;
const MAX_FILES: usize = 20_000;
const MAX_VISITED: usize = 50_000;
const MAX_TIME: Duration = Duration::from_secs(20);
/// The changes one run remembers.
const MAX_CHANGES: usize = 5_000;
const LOCK_WAIT: Duration = Duration::from_secs(30);
/// Coarser than the clock of the usual file systems.
const FRESH: Duration = Duration::from_millis(20);

/// Folders of other tools, which they make again. Never looked at.
const LEFT_OUT: &[&str] = &[
    ".git",
    ".hg",
    ".svn",
    ".jj",
    "node_modules",
    "bower_components",
    "__pycache__",
    ".cache",
    ".tox",
    ".gradle",
    ".next",
    ".nuxt",
    ".turbo",
    ".parcel-cache",
    ".pnpm-store",
    ".terraform",
    "Pods",
    "DerivedData",
    ".Trash",
    "$RECYCLE.BIN",
];

/// The same, only beside one of these files: anybody may have a folder with
/// this name.
const MADE_BESIDE: &[(&str, &[&str])] = &[
    ("target", &["Cargo.toml", "pom.xml", "build.sbt"]),
    ("vendor", &["composer.json", "go.mod", "Gemfile"]),
];

type Found<T> = Result<T, String>;

/// A file or link as it was at one moment.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
struct Entry {
    size: u64,
    /// When it was modified and when its status changed, in nanoseconds.
    times: [i64; 2],
    mode: u32,
    id: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    hash: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    link: Option<String>,
    /// Written at the moment it was looked at. Another change could still get
    /// the same time, so its times prove nothing.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    fresh: bool,
}

impl Entry {
    fn same_times(&self, other: &Self) -> bool {
        self.size == other.size
            && self.times == other.times
            && self.mode == other.mode
            && self.id == other.id
            && self.link == other.link
    }

    /// Nothing touched it in between.
    fn untouched(&self, other: &Self) -> bool {
        !self.fresh && !other.fresh && self.same_times(other)
    }

    /// Both have the same content.
    fn same(&self, other: &Self) -> bool {
        if self.untouched(other) || (self.link.is_some() && self.link == other.link) {
            return true;
        }
        match (&self.hash, &other.hash) {
            (Some(a), Some(b)) => a == b && self.mode == other.mode,
            _ => self.same_times(other),
        }
    }
}

fn same(a: Option<&Entry>, b: Option<&Entry>) -> bool {
    match (a, b) {
        (None, None) => true,
        (Some(a), Some(b)) => a.same(b),
        _ => false,
    }
}

/// The files of a folder at one moment, by full path.
#[derive(Debug, Default, Serialize, Deserialize)]
struct Look {
    folder: String,
    at: DateTime<Utc>,
    files: BTreeMap<String, Entry>,
    dirs: BTreeSet<String>,
    /// Every file was seen.
    whole: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct Change {
    before: Option<Entry>,
    after: Option<Entry>,
    /// Something else changed it too, so putting it back undoes that as well.
    #[serde(default)]
    mixed: bool,
    /// What was there when the person put the file back.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    undone: Option<Undone>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct Undone {
    was: Option<Entry>,
}

/// What one run changed, also through the workflows it ran.
#[derive(Debug, Default, Serialize, Deserialize)]
struct Record {
    run: String,
    at: DateTime<Utc>,
    folders: BTreeSet<String>,
    changes: BTreeMap<String, Change>,
    dirs: BTreeSet<String>,
    /// Some files could not be looked at.
    #[serde(default)]
    partial: bool,
    /// The Git branch or commit was another one afterwards.
    #[serde(default)]
    moved: bool,
}

impl Record {
    fn was_undone(&self) -> bool {
        self.changes.values().any(|change| change.undone.is_some())
    }
}

/// Runs whose steps work in a folder at this moment.
struct Working {
    runs: BTreeSet<String>,
    steps: usize,
    look: Arc<Look>,
    head: Option<String>,
}

static WORKING: Mutex<Option<HashMap<PathBuf, Working>>> = Mutex::new(None);

fn working() -> MutexGuard<'static, Option<HashMap<PathBuf, Working>>> {
    WORKING.lock().unwrap_or_else(|e| e.into_inner())
}

fn text(path: &Path) -> Option<String> {
    path.to_str().map(String::from)
}

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

fn name_of(value: &str) -> String {
    hex(&Sha256::digest(value.as_bytes())[..16])
}

// --- The store -----------------------------------------------------------

/// Orchevia's own folder for the copies, beside the database.
#[derive(Debug, Clone)]
struct Store(PathBuf);

impl Store {
    fn of(db: &SqliteDb) -> Option<Self> {
        let conn = db.connection().ok()?;
        let path = conn.path().filter(|path| !path.is_empty())?;
        Some(Self(Path::new(path).with_file_name("undo")))
    }

    fn make(&self) -> std::io::Result<()> {
        for part in ["files", "runs", "folders"] {
            std::fs::create_dir_all(self.0.join(part))?;
        }
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            std::fs::set_permissions(&self.0, std::fs::Permissions::from_mode(0o700))?;
        }
        Ok(())
    }

    /// One at a time, also among processes: a copy is never cleaned up
    /// before the run that needs it is written down.
    fn lock(&self) -> Found<std::fs::File> {
        self.make().map_err(|e| e.to_string())?;
        crate::ownership::lock_within(&self.0.join("lock"), LOCK_WAIT)
            .map_err(|e| e.to_string())?
            .ok_or_else(|| "Orchevia is still busy with other files. Try again soon.".into())
    }

    fn copy_path(&self, hash: &str) -> PathBuf {
        let short = hash.get(..2).unwrap_or("00");
        self.0.join("files").join(short).join(hash)
    }

    fn run_path(&self, run: &str) -> PathBuf {
        self.0.join("runs").join(name_of(run) + ".json")
    }

    fn look_path(&self, folder: &str) -> PathBuf {
        self.0.join("folders").join(name_of(folder) + ".json")
    }

    /// Which runs work in a folder. It stays behind only after a crash.
    fn open_path(&self, folder: &str) -> PathBuf {
        self.0.join("folders").join(name_of(folder) + ".open")
    }

    fn read<T: serde::de::DeserializeOwned>(path: &Path) -> Option<T> {
        serde_json::from_slice(&std::fs::read(path).ok()?).ok()
    }

    fn write<T: Serialize>(&self, path: &Path, value: &T) -> Found<()> {
        let bytes = serde_json::to_vec(value).map_err(|e| e.to_string())?;
        self.place(path, &bytes).map_err(|e| e.to_string())
    }

    /// Whole or not at all.
    fn place(&self, path: &Path, bytes: &[u8]) -> std::io::Result<()> {
        let new = self.0.join(format!("{}.new", uuid::Uuid::new_v4()));
        let written = private(&new)
            .and_then(|mut file| file.write_all(bytes))
            .and_then(|()| std::fs::rename(&new, path));
        if written.is_err() {
            let _ = std::fs::remove_file(&new);
        }
        written
    }

    fn record(&self, run: &str) -> Option<Record> {
        Self::read(&self.run_path(run))
    }

    /// Copy a file of any size and return its hash.
    fn keep(&self, path: &Path) -> std::io::Result<String> {
        let mut from = open(path)?;
        let new = self.0.join(format!("{}.new", uuid::Uuid::new_v4()));
        let copied = (|| {
            let mut to = private(&new)?;
            let mut hash = Sha256::new();
            let mut part = vec![0; 128 * 1024];
            loop {
                let read = from.read(&mut part)?;
                if read == 0 {
                    break;
                }
                let part = part.get(..read).unwrap_or_default();
                hash.update(part);
                to.write_all(part)?;
            }
            let hash = hex(&hash.finalize());
            let place = self.copy_path(&hash);
            if place.is_file() {
                std::fs::remove_file(&new)?;
            } else {
                if let Some(folder) = place.parent() {
                    std::fs::create_dir_all(folder)?;
                }
                std::fs::rename(&new, &place)?;
            }
            Ok(hash)
        })();
        if copied.is_err() {
            let _ = std::fs::remove_file(&new);
        }
        copied
    }
}

fn private(path: &Path) -> std::io::Result<std::fs::File> {
    let mut options = std::fs::OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    options.open(path)
}

/// The file itself, never the target of a link.
fn open(path: &Path) -> std::io::Result<std::fs::File> {
    let file = crate::paths::open_itself(std::fs::OpenOptions::new().read(true), path)?;
    if file.metadata()?.is_file() {
        Ok(file)
    } else {
        Err(std::io::Error::other("This is not a file."))
    }
}

fn hash_of(path: &Path) -> Option<String> {
    let mut file = open(path).ok()?;
    let mut hash = Sha256::new();
    let mut part = vec![0; 128 * 1024];
    loop {
        match file.read(&mut part).ok()? {
            0 => return Some(hex(&hash.finalize())),
            read => hash.update(part.get(..read)?),
        }
    }
}

// --- Looking at a folder --------------------------------------------------

fn entry(path: &Path, meta: &Metadata) -> Option<Entry> {
    let link = if meta.is_symlink() {
        Some(text(&std::fs::read_link(path).ok()?)?)
    } else if meta.is_file() {
        None
    } else {
        return None;
    };
    let at = |time: Option<SystemTime>| {
        time.and_then(|time| time.duration_since(SystemTime::UNIX_EPOCH).ok())
            .and_then(|since| i64::try_from(since.as_nanos()).ok())
            .unwrap_or(0)
    };
    #[cfg(unix)]
    let (mode, id) = {
        use std::os::unix::fs::MetadataExt;
        (meta.mode() & 0o7777, meta.ino())
    };
    #[cfg(not(unix))]
    let (mode, id) = (u32::from(meta.permissions().readonly()), 0);
    let times = change_times(meta).map(at);
    let fresh = at(SystemTime::now().checked_sub(FRESH)) <= times[0].max(times[1]);
    Some(Entry {
        size: meta.len(),
        times,
        fresh,
        mode,
        id,
        hash: None,
        link,
    })
}

/// What is there now. A file is only read when `known` leaves a doubt.
fn entry_now(path: &str, known: &[Option<&Entry>]) -> Option<Entry> {
    let path = Path::new(path);
    let mut now = entry(path, &std::fs::symlink_metadata(path).ok()?)?;
    if now.link.is_some() {
        return Some(now);
    }
    let known: Vec<&Entry> = known.iter().copied().flatten().collect();
    if let Some(same) = known.iter().find(|entry| entry.untouched(&now)) {
        now.hash = same.hash.clone();
    } else if known.iter().any(|entry| entry.size == now.size) {
        now.hash = hash_of(path);
    }
    Some(now)
}

fn left_out(path: &Path) -> bool {
    let Some(name) = path.file_name().and_then(|name| name.to_str()) else {
        return true;
    };
    LEFT_OUT
        .iter()
        .any(|other| name.eq_ignore_ascii_case(other))
        || path.join("CACHEDIR.TAG").is_file()
        || path.join("pyvenv.cfg").is_file()
        || git_storage(path)
        || MADE_BESIDE.iter().any(|(folder, files)| {
            name == *folder
                && path
                    .parent()
                    .is_some_and(|above| files.iter().any(|file| above.join(file).is_file()))
        })
}

/// Everything in `folder`, the upper folders first. `store` gets a copy of
/// each file that `known` does not have.
fn look(folder: &Path, known: Option<&Look>, store: Option<&Store>) -> Look {
    let until = Instant::now() + MAX_TIME;
    let mut found = Look {
        folder: text(folder).unwrap_or_default(),
        at: Utc::now(),
        whole: true,
        ..Look::default()
    };
    let (mut visited, mut copies) = (0, 0);
    let mut next = VecDeque::from([folder.to_path_buf()]);
    while let Some(dir) = next.pop_front() {
        let Ok(entries) = std::fs::read_dir(&dir) else {
            found.whole = false;
            continue;
        };
        for item in entries {
            visited += 1;
            if visited > MAX_VISITED || found.files.len() >= MAX_FILES || Instant::now() > until {
                found.whole = false;
                return found;
            }
            let Ok(path) = item.map(|item| item.path()) else {
                found.whole = false;
                continue;
            };
            let Ok(meta) = std::fs::symlink_metadata(&path) else {
                continue;
            };
            let Some(name) = text(&path) else {
                found.whole = false;
                continue;
            };
            if meta.is_dir() {
                if !left_out(&path) {
                    found.dirs.insert(name);
                    next.push_back(path);
                }
                continue;
            }
            let Some(mut now) = entry(&path, &meta) else {
                continue;
            };
            let known = known.and_then(|known| known.files.get(&name));
            if let Some(known) = known.filter(|known| known.untouched(&now)) {
                now.hash = known.hash.clone();
            } else if let Some(store) = store.filter(|_| {
                now.link.is_none() && now.size <= MAX_FILE && copies + now.size <= MAX_COPIED
            }) {
                now.hash = store.keep(&path).ok();
            }
            if now.hash.is_some() {
                copies += now.size;
            }
            found.files.insert(name, now);
        }
    }
    found
}

/// Which branch or commit a folder is on.
fn head(folder: &Path) -> Option<String> {
    let git = folder.ancestors().find_map(|dir| {
        let git = dir.join(".git");
        let meta = std::fs::symlink_metadata(&git).ok()?;
        if meta.is_dir() {
            return Some(git);
        }
        let points = std::fs::read_to_string(&git).ok()?;
        Some(dir.join(points.strip_prefix("gitdir:")?.trim()))
    })?;
    std::fs::read_to_string(git.join("HEAD")).ok()
}

impl Record {
    /// Add what is different between two looks at one folder.
    fn add(&mut self, before: &Look, after: &mut Look, mixed: bool) {
        self.at = Utc::now();
        self.folders.insert(before.folder.clone());
        self.partial |= !before.whole || !after.whole;
        let paths: BTreeSet<&String> = before.files.keys().chain(after.files.keys()).collect();
        let paths: Vec<String> = paths.into_iter().cloned().collect();
        for path in paths {
            let was = before.files.get(&path);
            let mut now = after.files.get(&path).cloned();
            // Where a look stopped early, a file it lacks may still be there.
            if was.is_none() && !before.whole {
                continue;
            }
            if now.is_none() && !after.whole {
                now = entry_now(&path, &[was]);
            }
            if was
                .zip(now.as_ref())
                .is_some_and(|(was, now)| was.untouched(now))
            {
                continue;
            }
            if let Some(now) = now.as_mut() {
                if now.hash.is_none() && now.link.is_none() && now.size <= MAX_FILE {
                    now.hash = hash_of(Path::new(&path));
                }
            }
            if same(was, now.as_ref()) {
                continue;
            }
            if let Some(change) = self.changes.get_mut(&path) {
                change.mixed |= mixed || !same(change.after.as_ref(), was);
                change.after = now;
                if same(change.before.as_ref(), change.after.as_ref()) {
                    self.changes.remove(&path);
                }
            } else if self.changes.len() < MAX_CHANGES {
                let change = Change {
                    before: was.cloned(),
                    after: now,
                    mixed,
                    undone: None,
                };
                self.changes.insert(path, change);
            } else {
                self.partial = true;
            }
        }
        if before.whole {
            self.dirs
                .extend(after.dirs.difference(&before.dirs).cloned());
        }
    }
}

// --- Around a step ----------------------------------------------------------

/// A step works in a folder until this ends.
#[derive(Debug)]
pub(crate) struct Session {
    store: Store,
    folder: PathBuf,
}

fn enabled(db: &SqliteDb) -> bool {
    db.get_setting(SETTING).ok().flatten().as_deref() != Some("0")
}

/// The run that a person started, and the folders of its own worktrees.
fn first_run(db: &SqliteDb, run_id: &str) -> Option<(crate::db::StoredRun, Vec<String>)> {
    let mut run = db.get_run(run_id).ok()??;
    let mut own = Vec::new();
    loop {
        own.extend(run.execution.worktree.take().map(|worktree| worktree.path));
        let Some(origin) = run.execution.nested.take() else {
            return Some((run, own));
        };
        run = db.get_run(&origin.parent_run_id).ok()??;
    }
}

/// Look at the folder of a step before it starts. `None` when there is
/// nothing to put back later, and also when looking fails: a step never
/// fails because of it.
pub(crate) fn begin(db: &SqliteDb, run_id: &str, folder: &str) -> Option<Session> {
    if !enabled(db) {
        return None;
    }
    let store = Store::of(db)?;
    let folder = crate::paths::real(folder).ok()?;
    let name = text(&folder)?;
    let too_much = folder.parent().is_none()
        || crate::paths::home().is_some_and(|home| {
            home.starts_with(&folder)
                || crate::paths::real(home).is_ok_and(|home| home.starts_with(&folder))
        })
        || store.0.starts_with(&folder)
        || folder.ancestors().any(git_storage);
    let (run, own) = first_run(db, run_id)?;
    let options = &run.execution.options;
    // The run's own copy of a repository is cleaned up with Git.
    let in_own_copy = own.iter().filter(|path| !path.is_empty()).any(|path| {
        folder.starts_with(path)
            || crate::paths::real(path).is_ok_and(|path| folder.starts_with(path))
    });
    if too_much || options.rehearsal || options.dry_run || in_own_copy {
        return None;
    }
    let _lock = store.lock().ok()?;
    let session = Session {
        store: store.clone(),
        folder: folder.clone(),
    };
    {
        let mut working = working();
        if let Some(open) = working.as_mut().and_then(|open| open.get_mut(&folder)) {
            open.steps += 1;
            open.runs.insert(run.id);
            let _ = store.write(&store.open_path(&name), &open.runs);
            return Some(session);
        }
    }
    settle(db, &store, Some(&name));
    let place = store.look_path(&name);
    let known = Store::read::<Look>(&place);
    let look = look(&folder, known.as_ref(), Some(&store));
    store.write(&place, &look).ok()?;
    let runs = BTreeSet::from([run.id]);
    store.write(&store.open_path(&name), &runs).ok()?;
    let open = Working {
        runs,
        steps: 1,
        look: Arc::new(look),
        head: head(&folder),
    };
    working()
        .get_or_insert_with(HashMap::new)
        .insert(folder, open);
    Some(session)
}

impl Drop for Session {
    /// The step ended, however it did.
    fn drop(&mut self) {
        let lock = self.store.lock();
        let ended = {
            let mut working = working();
            let Some(open) = working.as_mut() else { return };
            match open.get_mut(&self.folder) {
                Some(step) if step.steps > 1 => {
                    step.steps -= 1;
                    None
                }
                _ => open.remove(&self.folder),
            }
        };
        let Some(ended) = ended.filter(|_| lock.is_ok()) else {
            return;
        };
        let moved = head(&self.folder) != ended.head;
        let mut now = look(&self.folder, Some(&ended.look), None);
        for run in &ended.runs {
            let mixed = moved || ended.runs.len() > 1;
            note(&self.store, run, &ended.look, &mut now, mixed, moved);
        }
        let _ = std::fs::remove_file(self.store.open_path(&ended.look.folder));
    }
}

fn note(store: &Store, run: &str, before: &Look, after: &mut Look, mixed: bool, moved: bool) {
    let mut record = store.record(run).unwrap_or_else(|| Record {
        run: run.into(),
        ..Record::default()
    });
    record.add(before, after, mixed);
    record.moved |= moved;
    if let Err(error) = store.write(&store.run_path(run), &record) {
        eprintln!("[orchevia] could not note the files that run {run} changed: {error}");
    }
}

/// Orchevia was closed in the middle of a step: compare now. Others may have
/// changed files since, so nothing is taken for the run's own work.
fn settle(db: &SqliteDb, store: &Store, folder: Option<&str>) {
    let Ok(entries) = std::fs::read_dir(store.0.join("folders")) else {
        return;
    };
    for path in entries.flatten().map(|entry| entry.path()) {
        if path.extension().is_none_or(|end| end != "open") {
            continue;
        }
        let Some(before) = Store::read::<Look>(&path.with_extension("json")) else {
            let _ = std::fs::remove_file(&path);
            continue;
        };
        let at = PathBuf::from(&before.folder);
        let here = working()
            .as_ref()
            .is_some_and(|open| open.contains_key(&at));
        if here || folder.is_some_and(|folder| folder != before.folder) {
            continue;
        }
        let runs = Store::read::<BTreeSet<String>>(&path).unwrap_or_default();
        // Another process may still work on it.
        let running = runs.iter().any(
            |run| matches!(db.get_run(run), Ok(Some(run)) if run.status == RunStatus::Running),
        );
        if running && folder.is_none() {
            continue;
        }
        let mut now = look(&at, Some(&before), None);
        for run in &runs {
            note(store, run, &before, &mut now, true, false);
        }
        let _ = std::fs::remove_file(&path);
    }
}

// --- What the person sees and does ----------------------------------------------

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum ChangeKind {
    Changed,
    New,
    Deleted,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum FileState {
    /// As the run left it.
    Ready,
    /// Something else changed it too, during or after the run.
    Later,
    /// Too large to copy, or it could not be read.
    NoCopy,
    /// The person put it back.
    Undone,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FileChange {
    pub path: String,
    pub folder: String,
    pub rel_path: String,
    pub kind: ChangeKind,
    pub state: FileState,
}

#[derive(Debug, Default, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RunChanges {
    pub files: Vec<FileChange>,
    /// Some files of the folders were not looked at.
    pub partial: bool,
    /// The run went to another Git branch or commit.
    pub branch_moved: bool,
    /// The copies go then.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub kept_until: Option<DateTime<Utc>>,
    /// What the last try could not do.
    pub problems: Vec<FileProblem>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FileProblem {
    pub rel_path: String,
    pub problem: String,
}

fn place_of(record: &Record, path: &str) -> Option<(String, String)> {
    let path = Path::new(path);
    let folder = record
        .folders
        .iter()
        .filter(|folder| path.starts_with(folder))
        .min_by_key(|folder| folder.len())?;
    let rel = path.strip_prefix(folder).ok()?;
    Some((folder.clone(), crate::paths::with_slashes(rel)))
}

fn state_of(store: &Store, change: &Change, path: &str) -> Option<FileState> {
    let was = change
        .undone
        .as_ref()
        .and_then(|undone| undone.was.as_ref());
    let now = entry_now(path, &[change.before.as_ref(), change.after.as_ref(), was]);
    if same(now.as_ref(), change.before.as_ref()) {
        return change.undone.is_some().then_some(FileState::Undone);
    }
    let copied = change.before.as_ref().is_none_or(|before| {
        before.link.is_some()
            || before
                .hash
                .as_ref()
                .is_some_and(|hash| store.copy_path(hash).is_file())
    });
    Some(if !copied {
        FileState::NoCopy
    } else if change.mixed || !same(now.as_ref(), change.after.as_ref()) {
        FileState::Later
    } else {
        FileState::Ready
    })
}

fn shown(store: &Store, record: &Record) -> RunChanges {
    let files = record
        .changes
        .iter()
        .filter_map(|(path, change)| {
            let (folder, rel_path) = place_of(record, path)?;
            Some(FileChange {
                state: state_of(store, change, path)?,
                path: path.clone(),
                folder,
                rel_path,
                kind: match (&change.before, &change.after) {
                    (None, _) => ChangeKind::New,
                    (_, None) => ChangeKind::Deleted,
                    _ => ChangeKind::Changed,
                },
            })
        })
        .collect();
    RunChanges {
        files,
        partial: record.partial,
        branch_moved: record.moved,
        kept_until: Some(record.at + chrono::Duration::days(KEEP_DAYS)),
        problems: Vec::new(),
    }
}

/// What a run changed in the folders its steps worked in.
pub fn changes(db: &SqliteDb, run_id: &str) -> Found<RunChanges> {
    let Some(store) = Store::of(db).filter(|store| store.0.is_dir()) else {
        return Ok(RunChanges::default());
    };
    let (run, _) = first_run(db, run_id).ok_or("This run is not there any more.")?;
    let _lock = store.lock()?;
    settle(db, &store, None);
    Ok(store
        .record(&run.id)
        .map(|record| shown(&store, &record))
        .unwrap_or_default())
}

/// Every part of the way is a real folder: nobody put a link there meanwhile.
fn way_is_clear(folder: &str, path: &Path) -> bool {
    let folder = Path::new(folder);
    crate::paths::real(folder).is_ok_and(|real| real == folder)
        && path
            .ancestors()
            .skip(1)
            .take_while(|above| *above != folder)
            .all(|above| match std::fs::symlink_metadata(above) {
                Ok(meta) => meta.is_dir(),
                Err(error) => error.kind() == std::io::ErrorKind::NotFound,
            })
}

#[cfg(unix)]
fn make_link(target: &str, path: &Path) -> std::io::Result<()> {
    std::os::unix::fs::symlink(target, path)
}

#[cfg(not(unix))]
fn make_link(_target: &str, _path: &Path) -> std::io::Result<()> {
    Err(std::io::Error::other("Links cannot be put back here."))
}

/// Make `path` what `target` says, whole or not at all.
fn put(store: &Store, path: &Path, target: Option<&Entry>) -> std::io::Result<()> {
    let Some(target) = target else {
        return match std::fs::remove_file(path) {
            Err(error) if error.kind() != std::io::ErrorKind::NotFound => Err(error),
            _ => Ok(()),
        };
    };
    let folder = path
        .parent()
        .ok_or_else(|| std::io::Error::other("It has no folder."))?;
    std::fs::create_dir_all(folder)?;
    let new = folder.join(format!(".orchevia-{}.tmp", uuid::Uuid::new_v4()));
    let done = (|| {
        if let Some(link) = &target.link {
            make_link(link, &new)?;
        } else {
            let hash = target
                .hash
                .as_ref()
                .ok_or_else(|| std::io::Error::other("Orchevia has no copy of it."))?;
            let mut from = std::fs::File::open(store.copy_path(hash))
                .map_err(|_| std::io::Error::other("Orchevia has no copy of it any more."))?;
            let mut to = private(&new)?;
            std::io::copy(&mut from, &mut to)?;
            #[cfg(unix)]
            {
                use std::os::unix::fs::PermissionsExt;
                to.set_permissions(std::fs::Permissions::from_mode(target.mode))?;
            }
        }
        std::fs::rename(&new, path)
    })();
    if done.is_err() {
        let _ = std::fs::remove_file(&new);
    }
    done
}

/// Put files back as they were before the run, or with `again` as they were
/// before the person put them back.
pub fn put_back(db: &SqliteDb, run_id: &str, paths: &[String], again: bool) -> Found<RunChanges> {
    let store = Store::of(db).ok_or("Orchevia kept no copies.")?;
    let (run, _) = first_run(db, run_id).ok_or("This run is not there any more.")?;
    if matches!(run.status, RunStatus::Running | RunStatus::Paused) {
        return Err("Wait until the run has ended.".into());
    }
    let _lock = store.lock()?;
    settle(db, &store, None);
    let mut record = store
        .record(&run.id)
        .ok_or("Orchevia kept no copies for this run.")?;
    let busy = |folder: &str| store.open_path(folder).is_file();
    let mut problems = Vec::new();
    let mut ready = Vec::new();
    for path in paths {
        let Some((folder, rel_path)) = place_of(&record, path) else {
            continue;
        };
        let Some(change) = record.changes.get_mut(path) else {
            continue;
        };
        let file = Path::new(path);
        let mut refuse = |problem: &str| {
            problems.push(FileProblem {
                rel_path: rel_path.clone(),
                problem: problem.into(),
            });
        };
        if busy(&folder) {
            refuse("Another run works in this folder. Try again when it has ended.");
            continue;
        }
        if !way_is_clear(&folder, file) {
            refuse("Its folder is somewhere else now.");
            continue;
        }
        if std::fs::symlink_metadata(file).is_ok_and(|meta| meta.is_dir()) {
            refuse("There is a folder with this name now.");
            continue;
        }
        let mut now = entry_now(path, &[change.before.as_ref()]);
        let is_back = same(now.as_ref(), change.before.as_ref());
        let target = match (&change.undone, again) {
            (Some(undone), true) if is_back => undone.was.clone(),
            (Some(_), true) => {
                refuse("It changed after you put it back.");
                continue;
            }
            (None, true) => continue,
            (_, false) if is_back => continue,
            (_, false) => change.before.clone(),
        };
        if !again {
            if let Some(now) = now.as_mut().filter(|now| now.link.is_none()) {
                match store.keep(file) {
                    Ok(hash) => now.hash = Some(hash),
                    Err(error) => {
                        refuse(&format!(
                            "Orchevia could not keep a copy of it first: {error}"
                        ));
                        continue;
                    }
                }
            }
            change.undone = Some(Undone { was: now });
        }
        ready.push((path.clone(), rel_path, target));
    }
    record.at = Utc::now();
    // Written down first: what was there can be brought back, whatever happens.
    let place = store.run_path(&run.id);
    store.write(&place, &record)?;
    for (path, rel_path, target) in ready {
        let done = put(&store, Path::new(&path), target.as_ref());
        let Some(change) = record.changes.get_mut(&path) else {
            continue;
        };
        match done {
            Ok(()) if again => {
                change.after = entry_now(&path, &[target.as_ref()]);
                change.undone = None;
            }
            Ok(()) => {}
            Err(error) => {
                if !again {
                    change.undone = None;
                }
                problems.push(FileProblem {
                    rel_path,
                    problem: error.to_string(),
                });
            }
        }
    }
    if !again {
        // Folders that the run made and that are empty now, the inner first.
        for dir in record.dirs.iter().rev() {
            let _ = std::fs::remove_dir(dir);
        }
    }
    store.write(&place, &record)?;
    Ok(RunChanges {
        problems,
        ..shown(&store, &record)
    })
}

// --- Cleaning up ----------------------------------------------------------------

/// Remove copies that nobody needs any more, and all of them when the person
/// turned this off. Returns how much room the rest takes.
pub fn tidy(db: &SqliteDb) -> Found<u64> {
    let Some(store) = Store::of(db).filter(|store| store.0.is_dir()) else {
        return Ok(0);
    };
    let _lock = store.lock()?;
    let old = Utc::now() - chrono::Duration::days(KEEP_DAYS);
    let gone = |run: &str| matches!(db.get_run(run), Ok(None));
    let files = |part: &str| {
        std::fs::read_dir(store.0.join(part))
            .into_iter()
            .flatten()
            .flatten()
            .map(|entry| entry.path())
            .filter(|path| path.extension().is_some_and(|end| end == "json"))
            .collect::<Vec<_>>()
    };
    let on = enabled(db);
    let is_open = |path: &Path| path.with_extension("open").is_file();
    let working = files("folders").iter().any(|path| is_open(path));
    if !on && working {
        // The step that works now is the last one.
        return Ok(0);
    }
    let mut records: Vec<(PathBuf, Record)> = Vec::new();
    for path in files("runs") {
        match Store::read::<Record>(&path) {
            Some(record) if on && record.at > old && !gone(&record.run) => {
                records.push((path, record));
            }
            _ => {
                let _ = std::fs::remove_file(&path);
            }
        }
    }
    let mut looks: Vec<(PathBuf, Look)> = Vec::new();
    for path in files("folders") {
        match Store::read::<Look>(&path) {
            Some(look) if on && (look.at > old || is_open(&path)) => looks.push((path, look)),
            _ => {
                let _ = std::fs::remove_file(&path);
            }
        }
    }
    // What the person put back is the only copy of the run's work, so it
    // stays for its whole time.
    records.sort_by_key(|(_, record)| (!record.was_undone(), std::cmp::Reverse(record.at)));
    let undone = records.iter().filter(|(_, r)| r.was_undone()).count();
    for (path, _) in records.drain(records.len().min(undone + KEEP_RUNS)..) {
        let _ = std::fs::remove_file(path);
    }
    looks.sort_by_key(|(path, look)| (!is_open(path), std::cmp::Reverse(look.at)));
    let mut sizes = HashMap::new();
    for short in std::fs::read_dir(store.0.join("files"))
        .into_iter()
        .flatten()
        .flatten()
    {
        for copy in std::fs::read_dir(short.path())
            .into_iter()
            .flatten()
            .flatten()
        {
            if let (Some(hash), Ok(meta)) = (copy.file_name().to_str(), copy.metadata()) {
                sizes.insert(hash.to_string(), meta.len());
            }
        }
    }
    let needed = |records: &[(PathBuf, Record)], looks: &[(PathBuf, Look)]| {
        let mut all: HashSet<String> = HashSet::new();
        for (_, record) in records {
            for change in record.changes.values() {
                let was = change
                    .undone
                    .as_ref()
                    .and_then(|undone| undone.was.as_ref());
                all.extend(
                    [change.before.as_ref(), was]
                        .into_iter()
                        .flatten()
                        .filter_map(|entry| entry.hash.clone()),
                );
            }
        }
        for (_, look) in looks {
            all.extend(look.files.values().filter_map(|entry| entry.hash.clone()));
        }
        all
    };
    let room = |hashes: &HashSet<String>| -> u64 {
        hashes.iter().filter_map(|hash| sizes.get(hash)).sum()
    };
    let mut kept = needed(&records, &looks);
    while room(&kept) > KEEP_BYTES {
        // The last look at a folder only saves copying it again.
        let last_look = looks.last().is_some_and(|(path, _)| !is_open(path));
        let last_run = records
            .last()
            .is_some_and(|(_, record)| !record.was_undone());
        let path = if last_look {
            looks.pop().map(|(path, _)| path)
        } else if last_run {
            records.pop().map(|(path, _)| path)
        } else {
            None
        };
        let Some(path) = path else { break };
        let _ = std::fs::remove_file(path);
        kept = needed(&records, &looks);
    }
    for hash in sizes.keys().filter(|hash| !kept.contains(*hash)) {
        let _ = std::fs::remove_file(store.copy_path(hash));
    }
    for half in std::fs::read_dir(&store.0).into_iter().flatten().flatten() {
        if half.path().extension().is_some_and(|end| end == "new") {
            let _ = std::fs::remove_file(half.path());
        }
    }
    Ok(room(&kept))
}

#[cfg(test)]
#[path = "undo_tests.rs"]
mod tests;
