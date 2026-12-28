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
use std::fs::{File, Metadata};
use std::hash::{DefaultHasher, Hash, Hasher};
use std::io::{Error, ErrorKind, Read, Write};
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant, SystemTime};

/// `0` turns it off.
pub const SETTING: &str = "undo.files";
pub const KEEP_DAYS: i64 = 14;
/// Runs that changed files. The days and the room are the real limit; this only
/// keeps reading what was noted about them quick.
const KEEP_RUNS: usize = 1_000;
/// What cleaning up leaves at most.
const KEEP_BYTES: u64 = 1024 * 1024 * 1024;

/// A larger file is not copied before a step, only noticed.
const MAX_FILE: u64 = 20 * 1024 * 1024;
/// What the copies of one folder take at most.
const MAX_COPIED: u64 = 500 * 1024 * 1024;
/// What all copies take at most, until the next time of cleaning up.
const MAX_ROOM: u64 = KEEP_BYTES + MAX_COPIED;
const MAX_FILES: usize = 20_000;
const MAX_VISITED: usize = 50_000;
/// Of the folders that are only looked at to know whether they changed.
const MAX_SUMMED: usize = 300_000;
const MAX_TIME: Duration = Duration::from_secs(20);
/// For files that are only read to compare them, where times do not tell.
const COMPARE_TIME: Duration = Duration::from_secs(10);
/// Putting files back is what the person waits for, so it may take longer.
const MAX_WORK: Duration = Duration::from_secs(600);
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
        let same_content = match (&self.hash, &other.hash) {
            (Some(a), Some(b)) => a == b,
            _ => true,
        };
        !self.fresh && !other.fresh && self.same_times(other) && same_content
    }

    /// It looks untouched, but there was no time to read it, and the times of a
    /// file do not tell every change here.
    fn is_unsure(&self, other: &Self, times_tell: bool) -> bool {
        !times_tell && self.link.is_none() && (self.hash.is_none() || other.hash.is_none())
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

/// Whether the times of a file tell every change.
const TIMES_TELL: bool = cfg!(unix);

fn same(a: Option<&Entry>, b: Option<&Entry>) -> bool {
    match (a, b) {
        (None, None) => true,
        (Some(a), Some(b)) => a.same(b),
        _ => false,
    }
}

/// They look the same, but nobody could tell for sure.
fn is_unsure(a: Option<&Entry>, b: Option<&Entry>, times_tell: bool) -> bool {
    matches!((a, b), (Some(a), Some(b)) if a.is_unsure(b, times_tell))
}

/// The files of a folder at one moment, by full path.
#[derive(Debug, Default, Serialize, Deserialize)]
struct Look {
    folder: String,
    /// The run that it was made for. The copies go with this run.
    #[serde(default)]
    run: String,
    at: DateTime<Utc>,
    files: BTreeMap<String, Entry>,
    dirs: BTreeSet<String>,
    /// Nobody looked in here, so nothing can be said about what is inside.
    skipped: BTreeSet<String>,
    /// A part of `skipped` could not be read.
    unread: bool,
    /// It did not stop early.
    whole: bool,
}

impl Look {
    fn skips(&self, path: &str) -> bool {
        !self.skipped.is_empty()
            && Path::new(path)
                .ancestors()
                .filter_map(Path::to_str)
                .any(|above| self.skipped.contains(above))
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct Change {
    before: Option<Entry>,
    after: Option<Entry>,
    /// The looks that `before` and `after` come from.
    since: DateTime<Utc>,
    until: DateTime<Utc>,
    /// Its path before, when only its letters are written in another way now.
    /// On many disks both are one file.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    name_was: Option<String>,
    /// Something else changed it too, so putting it back undoes that as well.
    #[serde(default)]
    mixed: bool,
    /// What was there when the person put the file back.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    undone: Option<Undone>,
    /// Written down before a file is touched. It stays after a crash, and
    /// when the file could not go back to its place.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    trying: Option<Trying>,
    /// The runs and steps that changed it, also those above a nested one.
    #[serde(default, skip_serializing_if = "BTreeSet::is_empty")]
    steps: BTreeSet<RunStep>,
}

/// A run and one of its steps.
type RunStep = (String, String);

#[derive(Debug, Clone, Serialize, Deserialize)]
struct Undone {
    was: Option<Entry>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct Trying {
    /// Part of the names of the files that are only there for a moment.
    id: String,
    was: Option<Entry>,
    again: bool,
}

impl Change {
    fn old_name<'a>(&'a self, path: &'a str) -> &'a str {
        self.name_was.as_deref().unwrap_or(path)
    }

    /// Where the file is now.
    fn here<'a>(&'a self, path: &'a str) -> &'a str {
        if self.undone.is_some() {
            self.old_name(path)
        } else {
            path
        }
    }

    /// Every version that only Orchevia may still have.
    fn kept(&self) -> impl Iterator<Item = &Entry> {
        let undone = self.undone.as_ref().and_then(|undone| undone.was.as_ref());
        let trying = self.trying.as_ref().and_then(|trying| trying.was.as_ref());
        [self.before.as_ref(), undone, trying].into_iter().flatten()
    }

    fn done(&mut self, again: bool, was: Option<Entry>, now: Option<Entry>) {
        self.trying = None;
        if again {
            self.undone = None;
            self.after = now;
        } else {
            self.undone = Some(Undone { was });
        }
    }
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
    /// Files that were put aside and could not be removed yet. Orchevia has a
    /// copy of each.
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    aside: BTreeMap<PathBuf, Entry>,
}

/// The looks before and after some steps.
#[derive(Clone, Copy)]
struct Around<'a> {
    before: &'a Look,
    after: &'a Look,
    /// Something else may have changed files too.
    mixed: bool,
    steps: &'a [RunStep],
}

impl Record {
    /// Whether it names only files in its own folders. A damaged one is not
    /// used: files are moved and removed by these names.
    fn is_sound(&self) -> bool {
        let plain = |path: &Path| {
            let mut parts = path.components();
            path.is_absolute() && !parts.any(|part| part == std::path::Component::ParentDir)
        };
        let inside = |path: &Path| {
            plain(path)
                && self
                    .folders
                    .iter()
                    .any(|folder| path != Path::new(folder) && path.starts_with(folder))
        };
        let ours = |path: &Path| {
            let name = path.file_name().and_then(|name| name.to_str());
            let id = name.and_then(|name| name.strip_prefix(".orchevia-")?.strip_suffix(".old"));
            id.is_some_and(is_id)
        };
        self.folders.iter().all(|folder| plain(Path::new(folder)))
            && self.dirs.iter().all(|dir| inside(Path::new(dir)))
            && self.aside.keys().all(|path| inside(path) && ours(path))
            && self.changes.iter().all(|(path, change)| {
                inside(Path::new(path))
                    && inside(Path::new(change.old_name(path)))
                    && change.trying.as_ref().is_none_or(|t| is_id(&t.id))
            })
    }

    /// Nothing to put back, and nothing to tell about it.
    fn is_empty(&self) -> bool {
        self.changes.is_empty()
            && self.dirs.is_empty()
            && self.aside.is_empty()
            && !self.partial
            && !self.moved
    }

    fn was_undone(&self) -> bool {
        self.changes
            .values()
            .any(|change| change.undone.is_some() || change.trying.is_some())
    }
}

/// How long looking may take, and how much it may copy.
struct Budget {
    until: Instant,
    bytes: u64,
}

impl Budget {
    fn new(time: Duration, bytes: u64) -> Self {
        Self {
            until: Instant::now() + time,
            bytes,
        }
    }

    fn is_over(&self) -> bool {
        Instant::now() > self.until
    }

    fn take(&mut self, read: usize) -> std::io::Result<()> {
        if self.is_over() {
            return Err(Error::other("Reading it takes too long."));
        }
        self.bytes = self
            .bytes
            .checked_sub(read as u64)
            .ok_or_else(|| Error::other("There is no room for a copy of it."))?;
        Ok(())
    }
}

fn text(path: &Path) -> Option<String> {
    path.to_str().map(String::from)
}

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

/// Nothing that leads to another folder.
fn is_id(text: &str) -> bool {
    !text.is_empty() && text.chars().all(|c| c.is_ascii_alphanumeric() || c == '-')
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
        let place = Path::new(path).parent()?;
        // The same folder can have a second name, such as RUNNER~1 on Windows.
        let place = crate::paths::real(place).unwrap_or_else(|_| place.to_path_buf());
        Some(Self(place.join("undo")))
    }

    fn make(&self) -> std::io::Result<()> {
        for part in ["files", "runs", "folders", "open"] {
            std::fs::create_dir_all(self.0.join(part))?;
        }
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            std::fs::set_permissions(&self.0, std::fs::Permissions::from_mode(0o700))?;
        }
        Ok(())
    }

    /// Among all processes. Alone to change what is written down, to clean up
    /// or to put files back. Together to copy files: a copy is never cleaned
    /// up before the step that needs it is written down.
    fn lock(&self, alone: bool) -> Found<File> {
        self.make().map_err(|e| e.to_string())?;
        let path = self.0.join("lock");
        let lock = if alone {
            crate::ownership::lock_within(&path, LOCK_WAIT)
        } else {
            crate::ownership::share_within(&path, LOCK_WAIT)
        };
        lock.map_err(|e| e.to_string())?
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

    /// A step at work: `json` says where, `look` has the files before it,
    /// `lock` is held as long as its process works on it, and `mixed` says
    /// that another run worked there at the same time.
    fn open_path(&self, id: &str, part: &str) -> PathBuf {
        self.0.join("open").join(format!("{id}.{part}"))
    }

    /// The files in one of its folders.
    fn list(&self, part: &str) -> std::io::Result<Vec<PathBuf>> {
        match std::fs::read_dir(self.0.join(part)) {
            Ok(files) => files.map(|file| file.map(|file| file.path())).collect(),
            Err(error) if error.kind() == ErrorKind::NotFound => Ok(Vec::new()),
            Err(error) => Err(error),
        }
    }

    /// Every step at work, and those that a crash left behind.
    fn open_steps(&self) -> Found<Vec<(String, Open)>> {
        let mut steps = Vec::new();
        for path in self.list("open").map_err(|e| e.to_string())? {
            let name = path.file_name().and_then(|name| name.to_str());
            let Some(id) = name.and_then(|name| name.strip_suffix(".json")) else {
                continue;
            };
            match Self::read::<Open>(&path) {
                Ok(step) => steps.extend(step.map(|step| (id.to_string(), step))),
                Err(error) if error.kind() == ErrorKind::InvalidData => {}
                Err(error) => return Err(error.to_string()),
            }
        }
        Ok(steps)
    }

    /// Whether a process still works on it. Its lock ends with the process.
    fn is_alive(&self, id: &str) -> bool {
        !matches!(
            crate::ownership::lock_within(&self.open_path(id, "lock"), Duration::ZERO),
            Ok(Some(_))
        )
    }

    /// The step is written down.
    fn close(&self, id: &str) {
        for part in ["json", "look", "mixed", "lock"] {
            let _ = std::fs::remove_file(self.open_path(id, part));
        }
    }

    /// What all copies take.
    fn sizes(&self) -> HashMap<String, u64> {
        let list = |path: PathBuf| std::fs::read_dir(path).into_iter().flatten().flatten();
        list(self.0.join("files"))
            .flat_map(|short| list(short.path()))
            .filter_map(|copy| {
                let name = copy.file_name().to_str()?.to_string();
                Some((name, copy.metadata().ok()?.len()))
            })
            .collect()
    }

    fn room(&self) -> u64 {
        MAX_ROOM.saturating_sub(self.sizes().values().sum())
    }

    /// `None` when it is not there. A file that cannot be read now is not
    /// taken for one that is gone, nor for a damaged one (`InvalidData`).
    fn read<T: serde::de::DeserializeOwned>(path: &Path) -> std::io::Result<Option<T>> {
        match std::fs::read(path) {
            Ok(bytes) => serde_json::from_slice(&bytes)
                .map(Some)
                .map_err(|error| Error::new(ErrorKind::InvalidData, error)),
            Err(error) if error.kind() == ErrorKind::NotFound => Ok(None),
            Err(error) => Err(error),
        }
    }

    fn write<T: Serialize>(&self, path: &Path, value: &T) -> Found<()> {
        let bytes = serde_json::to_vec(value).map_err(|e| e.to_string())?;
        self.place(path, &bytes).map_err(|e| e.to_string())
    }

    /// Whole or not at all.
    fn place(&self, path: &Path, bytes: &[u8]) -> std::io::Result<()> {
        let new = self.0.join(format!("{}.new", uuid::Uuid::new_v4()));
        let written = private(&new)
            .and_then(|mut file| {
                file.write_all(bytes)?;
                file.sync_data()
            })
            .and_then(|()| std::fs::rename(&new, path));
        if written.is_err() {
            let _ = std::fs::remove_file(&new);
        }
        written
    }

    fn record(&self, run: &str) -> Found<Option<Record>> {
        Self::read_record(&self.run_path(run))
            .map_err(|error| format!("What was noted about this run cannot be read: {error}"))
    }

    fn read_record(path: &Path) -> std::io::Result<Option<Record>> {
        let record = Self::read::<Record>(path)?;
        if record.as_ref().is_some_and(|record| !record.is_sound()) {
            return Err(Error::new(ErrorKind::InvalidData, "It is damaged."));
        }
        Ok(record)
    }

    /// The record of a run after everything that a crash or another program
    /// interrupted was finished or taken back.
    fn settled(&self, run: &str) -> Found<Option<Record>> {
        let record = self.record(run)?;
        let unfinished = record.as_ref().is_some_and(|record| {
            !record.aside.is_empty() || record.changes.values().any(|c| c.trying.is_some())
        });
        if !unfinished && self.open_steps()?.iter().all(|(id, _)| self.is_alive(id)) {
            return Ok(record);
        }
        let _lock = self.lock(true)?;
        settle(self, None)?;
        let mut record = self.record(run)?;
        if let Some(record) = record.as_mut() {
            mend(self, record)?;
        }
        Ok(record)
    }

    /// Copy a file. Returns what it was, and whether it stayed so meanwhile.
    /// `sure`: this will be the only copy, so a damaged one does not count.
    fn keep(&self, path: &Path, budget: &mut Budget, sure: bool) -> std::io::Result<(Entry, bool)> {
        let mut from = open(path)?;
        let about = |file: &File| {
            entry(path, &file.metadata()?).ok_or_else(|| Error::other("This is not a file."))
        };
        let mut was = about(&from)?;
        if was.size > budget.bytes {
            return Err(Error::other("It is too large to keep a copy of it."));
        }
        let new = self.0.join(format!("{}.new", uuid::Uuid::new_v4()));
        let copied = (|| {
            let mut to = private(&new)?;
            let hash = copy(&mut from, Some(&mut to), Some(budget))?;
            let steady = about(&from)?.same_times(&was);
            let place = self.copy_path(&hash);
            let known = if sure {
                hash_of(&place, &mut Budget::new(MAX_WORK, u64::MAX)).is_ok_and(|old| old == hash)
            } else {
                place.is_file()
            };
            if known {
                std::fs::remove_file(&new)?;
                budget.bytes += was.size;
            } else {
                if sure {
                    to.sync_data()?;
                }
                drop(to);
                if let Some(folder) = place.parent() {
                    std::fs::create_dir_all(folder)?;
                }
                std::fs::rename(&new, &place)?;
            }
            was.fresh |= !steady;
            was.hash = Some(hash);
            Ok((was, steady))
        })();
        if copied.is_err() {
            let _ = std::fs::remove_file(&new);
        }
        copied
    }
}

/// Read a file to its end, and write it to another one. Returns its hash.
fn copy(
    from: &mut File,
    mut to: Option<&mut File>,
    mut budget: Option<&mut Budget>,
) -> std::io::Result<String> {
    let mut hash = Sha256::new();
    let mut part = vec![0; 128 * 1024];
    loop {
        let read = from.read(&mut part)?;
        if read == 0 {
            return Ok(hex(&hash.finalize()));
        }
        if let Some(budget) = budget.as_deref_mut() {
            budget.take(read)?;
        }
        let part = part.get(..read).unwrap_or_default();
        hash.update(part);
        if let Some(to) = to.as_deref_mut() {
            to.write_all(part)?;
        }
    }
}

fn private(path: &Path) -> std::io::Result<File> {
    let mut options = std::fs::OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    options.open(path)
}

/// The file itself, never the target of a link, and nothing to wait for.
fn open(path: &Path) -> std::io::Result<File> {
    let file = crate::paths::open_itself(std::fs::OpenOptions::new().read(true), path)?;
    if file.metadata()?.is_file() {
        Ok(file)
    } else {
        Err(Error::other("This is not a file."))
    }
}

fn hash_of(path: &Path, budget: &mut Budget) -> std::io::Result<String> {
    copy(&mut open(path)?, None, Some(budget))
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

/// What is there now, `None` for nothing and for a folder. A file is only read
/// when `known` leaves a doubt.
///
/// A program can give a file its old times again. Only Unix has one more that
/// it cannot set, so elsewhere the content is read.
fn now_at(
    path: &str,
    known: &[Option<&Entry>],
    budget: &mut Budget,
) -> std::io::Result<Option<Entry>> {
    let path = Path::new(path);
    let meta = match std::fs::symlink_metadata(path) {
        Ok(meta) => meta,
        Err(error) if matches!(error.kind(), ErrorKind::NotFound | ErrorKind::NotADirectory) => {
            return Ok(None);
        }
        Err(error) => return Err(error),
    };
    let Some(mut now) = entry(path, &meta) else {
        return Ok(None);
    };
    if now.link.is_some() {
        return Ok(Some(now));
    }
    let known: Vec<&Entry> = known.iter().copied().flatten().collect();
    let same = known.iter().find(|entry| entry.untouched(&now));
    now.hash = match same.filter(|_| TIMES_TELL) {
        Some(same) => same.hash.clone(),
        None => hash_of(path, budget).ok(),
    };
    Ok(Some(now))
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
/// `file`: look at nothing else in this folder.
fn look(folder: &Path, file: Option<&str>, known: Option<&Look>, store: Option<&Store>) -> Look {
    let mut budget = Budget::new(MAX_TIME, MAX_COPIED);
    let mut found = Look {
        folder: text(folder).unwrap_or_default(),
        at: Utc::now(),
        whole: true,
        ..Look::default()
    };
    let (mut visited, mut copies, mut measured) = (0, 0, false);
    let mut only_compared = Vec::new();
    let mut next = VecDeque::from([folder.to_path_buf()]);
    while let Some(dir) = next.pop_front() {
        let entries: Box<dyn Iterator<Item = std::io::Result<PathBuf>>> = match file {
            Some(file) => Box::new(std::iter::once(Ok(PathBuf::from(file)))),
            None => {
                let Ok(entries) = std::fs::read_dir(&dir) else {
                    found.unread = true;
                    found.skipped.extend(text(&dir));
                    continue;
                };
                Box::new(entries.map(|item| item.map(|item| item.path())))
            }
        };
        for item in entries {
            visited += 1;
            if visited > MAX_VISITED || found.files.len() >= MAX_FILES || budget.is_over() {
                found.whole = false;
                return found;
            }
            let Ok(path) = item else {
                found.whole = false;
                continue;
            };
            let Some(name) = text(&path) else {
                found.unread = true;
                continue;
            };
            if crate::paths::names_a_device(&path) {
                found.skipped.insert(name);
                continue;
            }
            let meta = match std::fs::symlink_metadata(&path) {
                Ok(meta) => meta,
                Err(error) if error.kind() == ErrorKind::NotFound => continue,
                Err(_) => {
                    found.unread = true;
                    found.skipped.insert(name);
                    continue;
                }
            };
            if meta.is_dir() {
                if left_out(&path) {
                    found.skipped.insert(name);
                } else {
                    found.dirs.insert(name);
                    next.push_back(path);
                }
                continue;
            }
            let Some(mut now) = entry(&path, &meta) else {
                // Not a file, such as a pipe.
                found.skipped.insert(name);
                continue;
            };
            let known = known.and_then(|known| known.files.get(&name));
            if let Some(known) = known.filter(|known| TIMES_TELL && known.untouched(&now)) {
                now.hash = known.hash.clone();
                copies += now.hash.as_ref().map_or(0, |_| now.size);
            } else if let Some(store) = store.filter(|_| {
                now.link.is_none() && now.size <= MAX_FILE && copies + now.size <= MAX_COPIED
            }) {
                if !measured {
                    measured = true;
                    budget.bytes = budget.bytes.min(store.room());
                }
                // Something may write to it at this moment. Half of the old
                // and half of the new text is worse than no copy.
                for _ in 0..3 {
                    match store.keep(&path, &mut budget, false) {
                        Ok((kept, true)) => {
                            now = kept;
                            copies += now.size;
                            break;
                        }
                        Ok((_, false)) => {}
                        Err(_) => break,
                    }
                }
            }
            if !TIMES_TELL && now.link.is_none() && now.hash.is_none() {
                only_compared.push((now.size, name.clone()));
            }
            found.files.insert(name, now);
        }
    }
    // The copies come first: they can bring a file back. The small ones are
    // read first here, so that most files are known.
    only_compared.sort();
    let mut budget = Budget::new(COMPARE_TIME, u64::MAX);
    for (_, name) in only_compared {
        if budget.is_over() {
            break;
        }
        let hash = hash_of(Path::new(&name), &mut budget).ok();
        if let Some(file) = found.files.get_mut(&name) {
            file.hash = hash;
        }
    }
    found
}

/// The first part of a small file.
fn small_text(path: &Path) -> Option<String> {
    let mut words = String::new();
    open(path)
        .ok()?
        .take(4096)
        .read_to_string(&mut words)
        .ok()?;
    Some(words)
}

/// Where Git keeps what it knows about a folder.
fn git_of(folder: &Path) -> Option<PathBuf> {
    folder
        .ancestors()
        .find_map(|dir| git_behind(&dir.join(".git")))
}

/// The folder that a `.git` is or leads to.
fn git_behind(git: &Path) -> Option<PathBuf> {
    if std::fs::metadata(git).ok()?.is_dir() {
        return Some(git.into());
    }
    let words = small_text(git)?;
    Some(git.parent()?.join(words.strip_prefix("gitdir:")?.trim()))
}

/// Which branch or commit a folder is on.
fn head(folder: &Path) -> Option<String> {
    let head = git_of(folder)?.join("HEAD");
    match std::fs::read_link(&head) {
        Ok(branch) => text(&branch),
        Err(_) => small_text(&head),
    }
}

/// The new files whose names were only written in another way before, with
/// the name before. On a disk where both names are one file, a new and a
/// deleted file would otherwise be told about it.
fn only_renamed(
    gone: &BTreeSet<&String>,
    made: &BTreeMap<&String, &Entry>,
) -> HashMap<String, String> {
    let mut by_letters: HashMap<String, (Vec<&String>, Vec<&String>)> = HashMap::new();
    for path in made.keys() {
        by_letters
            .entry(path.to_lowercase())
            .or_default()
            .0
            .push(path);
    }
    for path in gone {
        by_letters
            .entry(path.to_lowercase())
            .or_default()
            .1
            .push(path);
    }
    #[cfg_attr(not(unix), allow(unused_mut))]
    let mut renamed: HashMap<String, String> = by_letters
        .into_values()
        .filter_map(|(new, old)| match (new.as_slice(), old.as_slice()) {
            ([new], [old]) => Some(((*new).clone(), (*old).clone())),
            _ => None,
        })
        .collect();
    // The old name still finds it: é can be written in two ways.
    #[cfg(unix)]
    for old in gone {
        use std::os::unix::fs::MetadataExt;
        let Ok(meta) = std::fs::symlink_metadata(old.as_str()) else {
            continue;
        };
        let near = |path: &str| Path::new(path).parent() == Path::new(old.as_str()).parent();
        let new = made
            .iter()
            .find(|(path, entry)| entry.id == meta.ino() && near(path));
        if let Some((new, _)) = new {
            renamed.insert((*new).clone(), (*old).clone());
        }
    }
    renamed
}

impl Record {
    /// Add what is different between two looks at one folder.
    fn add(&mut self, around: Around<'_>) {
        let Around { before, after, .. } = around;
        self.at = Utc::now();
        self.folders.insert(before.folder.clone());
        self.partial |= !before.whole || !after.whole || before.unread || after.unread;
        let mut budget = Budget::new(MAX_TIME, MAX_COPIED);
        let mut gone = BTreeSet::new();
        for (path, was) in &before.files {
            if let Some(now) = after.files.get(path) {
                if !was.untouched(now) {
                    self.change(path, None, Some(was), Some(now), around, &mut budget);
                } else if was.is_unsure(now, TIMES_TELL) {
                    self.partial = true;
                }
                continue;
            }
            if after.whole && !after.skips(path) {
                gone.insert(path);
                continue;
            }
            // Nobody looked there afterwards, so it may well be there.
            match now_at(path, &[Some(was)], &mut budget) {
                Ok(now) if same(Some(was), now.as_ref()) => {
                    self.partial |= is_unsure(Some(was), now.as_ref(), TIMES_TELL);
                }
                Ok(now) => {
                    self.change(path, None, Some(was), now.as_ref(), around, &mut budget);
                }
                Err(_) => self.partial = true,
            }
        }
        // Where the first look stopped, a file may have been there already.
        let made: BTreeMap<&String, &Entry> = after
            .files
            .iter()
            .filter(|(path, _)| {
                before.whole && !before.files.contains_key(*path) && !before.skips(path)
            })
            .collect();
        let mut renamed = only_renamed(&gone, &made);
        renamed.retain(|new, _| !self.changes.contains_key(new));
        for (path, now) in &made {
            let old = renamed.get(*path);
            let was = old.and_then(|old| before.files.get(old));
            if let Some(old) = old {
                gone.remove(old);
            }
            self.change(path, old, was, Some(now), around, &mut budget);
        }
        for path in gone {
            let was = before.files.get(path);
            self.change(path, None, was, None, around, &mut budget);
        }
        if before.whole {
            let new = after.dirs.difference(&before.dirs);
            self.dirs
                .extend(new.filter(|dir| !before.skips(dir)).cloned());
        }
    }

    fn change(
        &mut self,
        path: &str,
        old_name: Option<&String>,
        was: Option<&Entry>,
        now: Option<&Entry>,
        around: Around<'_>,
        budget: &mut Budget,
    ) {
        let Around { before, after, .. } = around;
        let mut now = now.cloned();
        if let Some(now) = now.as_mut() {
            if now.hash.is_none() && now.link.is_none() && now.size <= MAX_FILE {
                now.hash = hash_of(Path::new(path), budget).ok();
            }
        }
        // What is known about a file goes with it to its new name.
        let known = match old_name {
            Some(old) => self.changes.remove(old),
            None => self.changes.remove(path),
        };
        let fresh = known.is_none();
        let mut change = known.unwrap_or_else(|| Change {
            before: was.cloned(),
            after: now.clone(),
            since: before.at,
            until: after.at,
            name_was: None,
            mixed: false,
            undone: None,
            trying: None,
            steps: BTreeSet::new(),
        });
        change.steps.extend(around.steps.iter().cloned());
        if change.name_was.is_none() {
            change.name_was = old_name.cloned();
        }
        if change.name_was.as_deref() == Some(path) || change.before.is_none() {
            change.name_was = None;
        }
        change.mixed |= around.mixed;
        if before.at < change.since {
            // Steps at the same time: this one began first.
            change.before = was.cloned();
            change.since = before.at;
        } else if before.at > change.until && !same(change.after.as_ref(), was) {
            change.mixed = true;
        }
        if after.at >= change.until {
            change.after = now;
            change.until = after.at;
        }
        let nothing =
            change.name_was.is_none() && same(change.before.as_ref(), change.after.as_ref());
        if nothing {
            return;
        }
        if fresh && self.changes.len() >= MAX_CHANGES {
            self.partial = true;
            return;
        }
        self.changes.insert(path.into(), change);
    }
}

// --- Around a step ----------------------------------------------------------

/// What other processes read about a step at work.
#[derive(Debug, Clone, Serialize, Deserialize)]
struct Open {
    run: String,
    folder: String,
    /// The step writes only this file of the folder.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    file: Option<String>,
    head: Option<String>,
    #[serde(default)]
    steps: Vec<RunStep>,
}

impl Open {
    fn place(&self) -> &str {
        self.file.as_deref().unwrap_or(&self.folder)
    }
}

/// A step works in a folder until this ends.
#[derive(Debug)]
pub(crate) struct Session {
    store: Store,
    id: String,
    about: Open,
    look: Look,
    /// Ends with the process, also after a crash.
    held: Option<File>,
}

/// One of them is in the other.
fn overlap(a: &str, b: &str) -> bool {
    Path::new(a).starts_with(b) || Path::new(b).starts_with(a)
}

fn enabled(db: &SqliteDb) -> bool {
    db.get_setting(SETTING).ok().flatten().as_deref() != Some("0")
}

/// The run that a person started.
struct First {
    run: crate::db::StoredRun,
    /// The folders of its own worktrees, and of those of the runs in between.
    own: Vec<String>,
    /// The steps through which it started the run that was asked for.
    steps: Vec<RunStep>,
}

fn first_run(db: &SqliteDb, run_id: &str) -> Option<First> {
    let mut run = db.get_run(run_id).ok()??;
    let (mut own, mut steps) = (Vec::new(), Vec::new());
    loop {
        own.extend(run.execution.worktree.take().map(|worktree| worktree.path));
        let Some(origin) = run.execution.nested.take() else {
            return Some(First { run, own, steps });
        };
        run = db.get_run(&origin.parent_run_id).ok()??;
        steps.push((origin.parent_run_id, origin.node_id));
    }
}

/// Look at the folder of a step before it starts. `None` when there is
/// nothing to put back later, and also when looking fails: a step never
/// fails because of it.
pub(crate) fn begin(db: &SqliteDb, run_id: &str, node_id: &str, folder: &str) -> Option<Session> {
    begin_in(db, (run_id, node_id), Path::new(folder), None)
}

/// The same for a step that writes this one file, so no other is looked at.
/// Its folder is there already.
pub(crate) fn begin_file(
    db: &SqliteDb,
    run_id: &str,
    node_id: &str,
    file: &Path,
) -> Option<Session> {
    let name = file.file_name()?.to_str()?;
    begin_in(db, (run_id, node_id), file.parent()?, Some(name))
}

/// A whole disk, the home folder or one above it: far too much to look at.
fn holds_home(folder: &Path) -> bool {
    folder.parent().is_none()
        || crate::paths::home().is_some_and(|home| {
            home.starts_with(folder)
                || crate::paths::real(home).is_ok_and(|home| home.starts_with(folder))
        })
}

fn begin_in(
    db: &SqliteDb,
    (run_id, node_id): (&str, &str),
    folder: &Path,
    file: Option<&str>,
) -> Option<Session> {
    if !enabled(db) {
        return None;
    }
    let store = Store::of(db)?;
    let folder = crate::paths::real(folder).ok()?;
    let name = text(&folder)?;
    let file = match file {
        Some(file) => Some(text(&folder.join(file))?),
        None => None,
    };
    let too_much = file.is_none() && (holds_home(&folder) || store.0.starts_with(&folder));
    let too_much = too_much || folder.starts_with(&store.0) || folder.ancestors().any(git_storage);
    let First {
        run,
        own,
        mut steps,
    } = first_run(db, run_id)?;
    steps.push((run_id.to_string(), node_id.to_string()));
    let options = &run.execution.options;
    // The run's own copy of a repository is cleaned up with Git.
    let in_own_copy = own.iter().filter(|path| !path.is_empty()).any(|path| {
        folder.starts_with(path)
            || crate::paths::real(path).is_ok_and(|path| folder.starts_with(path))
    });
    if too_much || options.rehearsal || options.dry_run || in_own_copy {
        return None;
    }
    let id = uuid::Uuid::new_v4().to_string();
    let about = Open {
        run: run.id,
        folder: name.clone(),
        file,
        head: head(&folder),
        steps,
    };
    let held = {
        let _lock = store.lock(true).ok()?;
        let _ = settle(&store, Some(about.place()));
        let held =
            crate::ownership::lock_within(&store.open_path(&id, "lock"), Duration::ZERO).ok()??;
        store.write(&store.open_path(&id, "json"), &about).ok()?;
        for (other, step) in store.open_steps().ok()? {
            // Nobody can tell which of two runs changed a file.
            if step.run != about.run && overlap(step.place(), about.place()) {
                for id in [&other, &id] {
                    let _ = private(&store.open_path(id, "mixed"));
                }
            }
        }
        held
    };
    let mut session = Session {
        store: store.clone(),
        id,
        about,
        look: Look::default(),
        held: Some(held),
    };
    let _lock = store.lock(false).ok()?;
    let place = store.look_path(&name);
    let known = Store::read::<Look>(&place).ok().flatten();
    let file = session.about.file.as_deref();
    let mut look = look(&folder, file, known.as_ref(), Some(&store));
    look.run.clone_from(&session.about.run);
    store
        .write(&store.open_path(&session.id, "look"), &look)
        .ok()?;
    if file.is_none() {
        let _ = store.write(&place, &look);
    }
    session.look = look;
    Some(session)
}

impl Session {
    fn end(&self) -> Found<()> {
        // Without a first look there is nothing to compare.
        if !self.look.folder.is_empty() {
            let folder = Path::new(&self.about.folder);
            let moved = head(folder) != self.about.head;
            let now = look(folder, self.about.file.as_deref(), Some(&self.look), None);
            let _lock = self.store.lock(true)?;
            let mixed = moved || self.store.open_path(&self.id, "mixed").exists();
            let around = Around {
                before: &self.look,
                after: &now,
                mixed,
                steps: &self.about.steps,
            };
            note(&self.store, &self.about.run, around, moved)?;
        }
        self.store.close(&self.id);
        Ok(())
    }
}

impl Drop for Session {
    /// The step ended, however it did.
    fn drop(&mut self) {
        if let Err(error) = self.end() {
            // What is written down stays, and the next look at it goes on.
            eprintln!(
                "[orchevia] could not note the files that run {} changed: {error}",
                self.about.run
            );
        }
        self.held = None;
    }
}

/// A folder before a program works in it, only to know afterwards whether it
/// changed. Nothing of it is kept, so this also works where nothing can be put
/// back later.
pub(crate) struct Glance {
    folder: PathBuf,
    head: Option<String>,
    look: Look,
    /// What waits for the next commit, and when the last one was made. `None`
    /// inside: Git does not say it.
    git: Option<Option<[u64; 2]>>,
    /// The folders of tools and the rest of what Git keeps, as one number.
    rest: Option<u64>,
}

impl Glance {
    /// `None`: nobody can look at all of it.
    pub(crate) fn of(folder: &str) -> Option<Self> {
        let folder = crate::paths::real(Path::new(folder)).ok()?;
        if holds_home(&folder) {
            return None;
        }
        let mut look = look(&folder, None, None, None);
        read_fresh(&mut look, None);
        Some(Self {
            head: head(&folder),
            git: git_of(&folder).map(|git| made_with(&folder, &git)),
            rest: sum_of(&folder, &look),
            look,
            folder,
        })
    }

    /// Whether something is different now. `None`: nobody can tell.
    pub(crate) fn changed(&self) -> Option<bool> {
        let was = &self.look;
        let mut now = look(&self.folder, None, None, None);
        read_fresh(&mut now, Some(was));
        let sure = was.whole && now.whole && !was.unread && !now.unread;
        let names = was.dirs != now.dirs || !was.files.keys().eq(now.files.keys());
        let git = git_of(&self.folder).map(|git| made_with(&self.folder, &git));
        let moved = matches!((self.git, git), (Some(Some(was)), Some(Some(now))) if was != now);
        if head(&self.folder) != self.head || moved || (sure && names) {
            return Some(true);
        }
        let pairs = was.files.iter().filter_map(|(path, was)| {
            let now = now.files.get(path)?;
            Some(match (&was.hash, &now.hash) {
                _ if !was.same_times(now) => Some(true),
                _ if TIMES_TELL && !was.fresh && !now.fresh => Some(false),
                _ if was.link.is_some() => Some(false),
                (Some(was), Some(now)) => Some(was != now),
                _ => None,
            })
        });
        let found: Vec<Option<bool>> = pairs.collect();
        if found.contains(&Some(true)) {
            return Some(true);
        }
        // Other programs also write there all the time, such as one that shows
        // a website while it is made. So a difference proves nothing.
        let quiet = self.rest.is_some() && self.rest == sum_of(&self.folder, &now);
        let told = self.git == git && git != Some(None);
        (sure && quiet && told && !found.contains(&None)).then_some(false)
    }
}

fn number_of(value: &impl Hash) -> u64 {
    let mut number = DefaultHasher::new();
    value.hash(&mut number);
    number.finish()
}

/// What waits for the next commit, and the list of the commits made here.
fn made_with(folder: &Path, git: &Path) -> Option<[u64; 2]> {
    let staged = crate::git::git(
        &text(folder)?,
        &["diff", "--cached", "--raw", "--no-abbrev", "--no-renames"],
        20,
    )
    .ok()?;
    // A longer list was cut, and what is behind the cut could be different.
    if staged.len() >= crate::process::MAX_STREAM_BYTES {
        return None;
    }
    let made = std::fs::metadata(git.join("logs").join("HEAD")).ok();
    let made = made.map(|made| (made.len(), change_times(&made)));
    Some([number_of(&staged), number_of(&made)])
}

/// What only reading leaves behind: Git writes down the times of the files that
/// it looked at, and that it asked for news.
/// `git` belongs to the folder itself, and [`made_with`] looks at the rest of it.
fn is_only_a_note(path: &Path, git: &Path) -> bool {
    let name = path.file_name().unwrap_or_default().to_string_lossy();
    path.parent() == Some(git)
        && (name == "index" || name == "FETCH_HEAD" || name.ends_with(".lock"))
}

/// One number for all that a look leaves out, such as the packages of a project
/// and what Git keeps. It says whether something is different there and never
/// what. `None`: a part cannot be read, or it is too much.
fn sum_of(folder: &Path, look: &Look) -> Option<u64> {
    let end = Instant::now() + COMPARE_TIME;
    let mut next: Vec<PathBuf> = look.skipped.iter().map(PathBuf::from).collect();
    // Git can keep its own things outside the folder, and those of a copy of
    // another project inside it. Two ways can lead to one place.
    let real = |path: PathBuf| crate::paths::real(&path).unwrap_or(path);
    let follow = |git: PathBuf, next: &mut Vec<PathBuf>| {
        let shared = small_text(&git.join("commondir"));
        next.extend(shared.map(|shared| real(git.join(shared.trim()))));
        next.push(git);
    };
    let is_git = |path: &Path| path.file_name().is_some_and(|name| name == ".git");
    let git = git_of(folder).map(real);
    let inside = look.files.keys().map(Path::new).filter(|path| is_git(path));
    let git_behind = |path: &Path| git_behind(path).filter(|git| git.is_dir());
    for git in git
        .iter()
        .cloned()
        .chain(inside.filter_map(git_behind).map(real))
    {
        follow(git, &mut next);
    }
    let mut seen: HashSet<PathBuf> = HashSet::new();
    let mut sum = 0u64;
    while let Some(path) = next.pop() {
        let known = !seen.insert(path.clone());
        let note = (git.as_deref()).is_some_and(|git| is_only_a_note(&path, git));
        if known || note {
            continue;
        }
        if seen.len() > MAX_SUMMED || Instant::now() > end {
            return None;
        }
        // Nobody opens it, so only its name says something.
        if crate::paths::names_a_device(&path) {
            sum = sum.wrapping_add(number_of(&path));
            continue;
        }
        let meta = std::fs::symlink_metadata(&path).ok()?;
        let about = if meta.is_dir() {
            for item in std::fs::read_dir(&path).ok()? {
                next.push(item.ok()?.path());
            }
            // Its times also change with a file that is there for a moment.
            None
        } else {
            if is_git(&path) {
                if let Some(git) = git_behind(&path) {
                    follow(real(git), &mut next);
                }
            }
            Some((meta.len(), change_times(&meta)))
        };
        sum = sum.wrapping_add(number_of(&(path, about)));
    }
    Some(sum)
}

/// Read the files whose times prove nothing.
fn read_fresh(look: &mut Look, other: Option<&Look>) {
    let mut budget = Budget::new(COMPARE_TIME, MAX_COPIED);
    for (path, file) in &mut look.files {
        let other = other.and_then(|other| other.files.get(path));
        let fresh = file.fresh || other.is_some_and(|other| other.fresh);
        if fresh && file.link.is_none() && file.hash.is_none() {
            file.hash = hash_of(Path::new(path), &mut budget).ok();
        }
    }
}

fn note(store: &Store, run: &str, around: Around<'_>, moved: bool) -> Found<()> {
    let known = store.record(run)?;
    let first = known.is_none();
    let mut record = known.unwrap_or_else(|| Record {
        run: run.into(),
        ..Record::default()
    });
    record.add(around);
    record.moved |= moved;
    if first && record.is_empty() {
        return Ok(());
    }
    store.write(&store.run_path(run), &record)
}

/// The steps of this run whose files the person put back as they were before.
/// Their results do not stand any more. A run that goes on from another one
/// also uses results of that one.
pub(crate) fn undone_steps(db: &SqliteDb, run_id: &str) -> Found<BTreeSet<String>> {
    let mut found = BTreeSet::new();
    let Some(store) = Store::of(db).filter(|store| store.0.is_dir()) else {
        return Ok(found);
    };
    // The steps that the runs after this one did themselves.
    let mut own: HashSet<String> = HashSet::new();
    let mut next = Some(run_id.to_string());
    let mut seen = HashSet::new();
    while let Some(id) = next.filter(|id| seen.insert(id.clone())) {
        let Some(run) = db.get_run(&id).map_err(|e| e.to_string())? else {
            break;
        };
        if let Some(first) = first_run(db, &id) {
            let record = store.settled(&first.run.id)?.unwrap_or_default();
            // Nobody can say yet whether this file is back.
            if record.changes.values().any(|c| c.trying.is_some()) {
                return Err("Orchevia is still putting back files of this run. Something else uses one of them. Try again soon.".into());
            }
            let undone = record.changes.values().filter(|c| c.undone.is_some());
            found.extend(
                undone
                    .flat_map(|change| &change.steps)
                    .filter(|(run, step)| *run == id && !own.contains(step))
                    .map(|(_, step)| step.clone()),
            );
        }
        let rows = db.list_node_results(&id).map_err(|e| e.to_string())?;
        let choices = run.execution.recovery_choices.into_iter();
        own.extend(
            choices
                .filter(|(_, choice)| *choice != crate::run_controls::RecoveryChoice::Reuse)
                .map(|(step, _)| step)
                // It can have stopped before it got there.
                .filter(|step| rows.iter().any(|row| row.node_id == *step)),
        );
        next = run.execution.recovered_from;
    }
    Ok(found)
}

/// Orchevia was closed in the middle of a step: compare now. Others may have
/// changed files since, so nothing is taken for the run's own work.
fn settle(store: &Store, folder: Option<&str>) -> Found<()> {
    for (id, step) in store.open_steps()? {
        if folder.is_some_and(|folder| !overlap(folder, step.place())) || store.is_alive(&id) {
            continue;
        }
        let noted = match Store::read::<Look>(&store.open_path(&id, "look")) {
            Ok(Some(before)) => {
                let folder = Path::new(&step.folder);
                let now = look(folder, step.file.as_deref(), Some(&before), None);
                let around = Around {
                    before: &before,
                    after: &now,
                    mixed: true,
                    steps: &step.steps,
                };
                note(store, &step.run, around, false)
            }
            // It ended before the step began.
            Ok(None) => Ok(()),
            // Also a damaged one still names copies: `tidy` decides.
            Err(error) => Err(error.to_string()),
        };
        if noted.is_ok() {
            store.close(&id);
        }
    }
    Ok(())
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
    /// The person put it back and changed it since: this is their own work.
    Own,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FileChange {
    pub path: String,
    pub folder: String,
    pub rel_path: String,
    pub kind: ChangeKind,
    pub state: FileState,
    /// Which version the person saw in the list. Another one is not touched.
    pub seen: String,
    /// Putting it back would undo the work of this run too, so it stays.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub other: Option<OtherRun>,
    /// What another run changed since cannot be read, so it stays too.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub unread: bool,
}

/// Another run that changed the same file, for example with rows of its own.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OtherRun {
    pub run_id: String,
    /// The workflow that ran.
    pub name: String,
    pub at: DateTime<Utc>,
    /// It changed the file only after this run, so it can be put back first.
    pub is_later: bool,
}

/// A file that the person chose, as the list showed it.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChosenFile {
    pub path: String,
    pub seen: String,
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
    /// Files that the last try wrote beside those that the person changed.
    pub saved: Vec<String>,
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
    Some((folder.clone(), name_in(folder, path)?))
}

/// The name of a file in a folder.
fn name_in(folder: &str, path: &Path) -> Option<String> {
    let rel = path.strip_prefix(folder).ok()?;
    Some(crate::paths::with_slashes(rel))
}

/// How a file looks in the list that the person sees: from outside and inside.
fn seen(now: Option<&Entry>) -> String {
    now.map_or_else(
        || "-".into(),
        |now| {
            let outside = format!("{:?}", (now.size, now.times, now.mode, now.id, &now.link));
            let inside = match &now.hash {
                Some(hash) => name_of(hash),
                // There was no time to read it.
                None if now.link.is_none() && (now.fresh || !TIMES_TELL) => "?".into(),
                None => "-".into(),
            };
            format!("{}.{inside}", name_of(&outside))
        },
    )
}

/// Whether it still is what the person saw in the list.
fn is_as_seen(now: Option<&Entry>, chosen: &str) -> bool {
    let now = seen(now);
    let outside = |text: &str| text.split('.').next().map(str::to_string);
    !chosen.ends_with('?')
        && (now == chosen || (chosen.ends_with(".-") && outside(&now) == outside(chosen)))
}

/// Whether Orchevia could make this version again.
fn has_copy(store: &Store, target: Option<&Entry>) -> bool {
    target.is_none_or(|target| match (&target.link, &target.hash) {
        (Some(_), _) => cfg!(unix),
        (_, Some(hash)) => store.copy_path(hash).is_file(),
        _ => false,
    })
}

/// `None` when there is nothing to put back.
fn state_of(store: &Store, change: &Change, now: Option<&Entry>) -> Option<FileState> {
    let is_back = same(now, change.before.as_ref());
    if change.undone.is_some() {
        return Some(if is_back {
            FileState::Undone
        } else {
            FileState::Own
        });
    }
    if is_back && change.name_was.is_none() {
        return None;
    }
    Some(if !has_copy(store, change.before.as_ref()) {
        FileState::NoCopy
    } else if change.mixed || !same(now, change.after.as_ref()) {
        FileState::Later
    } else {
        FileState::Ready
    })
}

fn shown(store: &Store, record: &Record) -> RunChanges {
    let mut budget = Budget::new(MAX_TIME, u64::MAX);
    let mut problems = Vec::new();
    let mut partial = record.partial;
    let files = record
        .changes
        .iter()
        .filter_map(|(path, change)| {
            let (folder, rel_path) = place_of(record, path)?;
            if change.trying.is_some() {
                problems.push(FileProblem {
                    rel_path,
                    problem: "Orchevia could not finish with it, as something else uses it. Open this page again to try once more.".into(),
                });
                return None;
            }
            let known: Vec<Option<&Entry>> = change
                .kept()
                .map(Some)
                .chain([change.after.as_ref()])
                .collect();
            let now = match now_at(change.here(path), &known, &mut budget) {
                Ok(now) => now,
                Err(error) => {
                    problems.push(FileProblem {
                        rel_path,
                        problem: format!("It cannot be read now: {error}"),
                    });
                    return None;
                }
            };
            let Some(state) = state_of(store, change, now.as_ref()) else {
                partial |= is_unsure(change.before.as_ref(), now.as_ref(), TIMES_TELL);
                return None;
            };
            Some(FileChange {
                state,
                seen: seen(now.as_ref()),
                path: path.clone(),
                folder,
                rel_path,
                kind: match (&change.before, &change.after) {
                    (None, _) => ChangeKind::New,
                    (_, None) => ChangeKind::Deleted,
                    _ => ChangeKind::Changed,
                },
                other: None,
                unread: false,
            })
        })
        .collect();
    RunChanges {
        files,
        partial,
        branch_moved: record.moved,
        kept_until: Some(record.at + chrono::Duration::days(KEEP_DAYS)),
        problems,
        saved: Vec::new(),
    }
}

/// The runs that changed files too.
struct Others<'a> {
    db: &'a SqliteDb,
    records: Vec<Record>,
    /// When the last one was written that cannot be read.
    unread: Option<DateTime<Utc>>,
}

impl<'a> Others<'a> {
    fn of(db: &'a SqliteDb, store: &Store, run: &str) -> Found<Self> {
        let mut found = Self {
            db,
            records: Vec::new(),
            unread: None,
        };
        for path in store.list("runs").map_err(|error| error.to_string())? {
            match Store::read_record(&path) {
                Ok(record) => found
                    .records
                    .extend(record.filter(|record| record.run != run)),
                Err(_) => {
                    let written = std::fs::metadata(&path).and_then(|meta| meta.modified());
                    let at = written.map_or_else(|_| Utc::now(), DateTime::<Utc>::from);
                    found.unread = found.unread.max(Some(at));
                }
            }
        }
        Ok(found)
    }

    /// Whether a run may have changed files after this change, and nobody knows
    /// which ones.
    fn is_unread(&self, change: &Change) -> bool {
        // The time of a file can be behind the clock: a tick on Linux, up to two
        // seconds on some disks. In doubt the file stays as it is.
        let behind = chrono::Duration::seconds(2);
        self.unread.is_some_and(|at| at + behind > change.since)
    }

    /// The last run whose change of a file would be lost with this one. What
    /// was done before this run is in the version that comes back.
    fn after(&self, path: &str, change: &Change) -> Option<OtherRun> {
        let theirs = |record: &'_ Record| record.changes.get(path).cloned();
        let (record, own) = (self.records.iter())
            .filter_map(|record| Some((record, theirs(record)?)))
            .filter(|(_, own)| own.undone.is_none() && own.until > change.since)
            .max_by_key(|(_, own)| own.until)?;
        let run = self.db.get_run(&record.run).ok().flatten();
        let name = run.and_then(|run| self.db.get_workflow(&run.workflow_id).ok().flatten());
        Some(OtherRun {
            run_id: record.run.clone(),
            name: name.map_or(String::new(), |workflow| workflow.name),
            at: own.until,
            is_later: own.since >= change.until,
        })
    }
}

/// What a run changed, with the other runs that need the same files.
fn shown_beside(db: &SqliteDb, store: &Store, record: &Record) -> Found<RunChanges> {
    let mut found = shown(store, record);
    let mut later = (found.files.iter_mut())
        .filter(|file| file.state == FileState::Later)
        .peekable();
    if later.peek().is_some() {
        let others = Others::of(db, store, &record.run)?;
        for file in later {
            let change = record.changes.get(&file.path);
            file.other = change.and_then(|change| others.after(&file.path, change));
            file.unread = file.other.is_none() && change.is_some_and(|it| others.is_unread(it));
        }
    }
    Ok(found)
}

/// What a run changed in the folders its steps worked in.
pub fn changes(db: &SqliteDb, run_id: &str) -> Found<RunChanges> {
    let Some(store) = Store::of(db).filter(|store| store.0.is_dir()) else {
        return Ok(RunChanges::default());
    };
    let run = first_run(db, run_id)
        .ok_or("This run is not there any more.")?
        .run;
    match store.settled(&run.id)? {
        Some(record) => shown_beside(db, &store, &record),
        None => Ok(RunChanges::default()),
    }
}

/// A file as a run left it, beside what is there now.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct Left {
    pub path: String,
    pub rel_path: String,
    pub kind: ChangeKind,
    pub size: u64,
    /// The SHA-256 of what the run left. A very large file has none.
    pub hash: Option<String>,
    pub at: DateTime<Utc>,
    /// The steps of this run that changed it.
    pub steps: Vec<String>,
    pub now: LeftNow,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum LeftNow {
    Same,
    /// When it was saved last, if the disk tells.
    Changed(Option<DateTime<Utc>>),
    Gone,
    /// The person put back what was there before the run.
    PutBack,
    Unknown,
}

/// The files that a run made or changed, and whether some may be missing.
pub(crate) fn left_by(db: &SqliteDb, run_id: &str) -> Found<(Vec<Left>, bool)> {
    let Some(store) = Store::of(db).filter(|store| store.0.is_dir()) else {
        return Ok((Vec::new(), false));
    };
    let first = first_run(db, run_id).ok_or("This run is not there any more.")?;
    let Some(record) = store.settled(&first.run.id)? else {
        return Ok((Vec::new(), false));
    };
    let mut budget = Budget::new(MAX_TIME, u64::MAX);
    let mut files = Vec::new();
    for (path, change) in &record.changes {
        let steps: Vec<String> = (change.steps.iter())
            .filter(|(run, _)| run == run_id)
            .map(|(_, step)| step.clone())
            .collect();
        // A look from before runs were told apart belongs to the first one.
        if steps.is_empty() && !(change.steps.is_empty() && first.run.id == run_id) {
            continue;
        }
        let Some((_, rel_path)) = place_of(&record, path) else {
            continue;
        };
        let known = [change.after.as_ref(), change.before.as_ref()];
        let now = match now_at(change.here(path), &known, &mut budget) {
            Err(_) => LeftNow::Unknown,
            Ok(now) if change.undone.is_some() && same(now.as_ref(), change.before.as_ref()) => {
                LeftNow::PutBack
            }
            Ok(now) if same(now.as_ref(), change.after.as_ref()) => LeftNow::Same,
            Ok(None) => LeftNow::Gone,
            Ok(Some(now)) => LeftNow::Changed(
                (now.times[0] > 0).then(|| DateTime::from_timestamp_nanos(now.times[0])),
            ),
        };
        files.push(Left {
            path: path.clone(),
            rel_path,
            kind: match (&change.before, &change.after) {
                (None, _) => ChangeKind::New,
                (_, None) => ChangeKind::Deleted,
                _ => ChangeKind::Changed,
            },
            size: change.after.as_ref().map_or(0, |after| after.size),
            hash: change.after.as_ref().and_then(|after| after.hash.clone()),
            at: change.until,
            steps,
            now,
        });
    }
    Ok((files, record.partial))
}

/// Whether a file is now as this run, or one that it goes on from, left it.
/// `None`: there is no note about it.
pub(crate) fn is_as_left(db: &SqliteDb, run_id: &str, path: &Path) -> Option<bool> {
    let store = Store::of(db).filter(|store| store.0.is_dir())?;
    let real = crate::paths::real(path).unwrap_or_else(|_| path.to_path_buf());
    let mut budget = Budget::new(MAX_TIME, u64::MAX);
    let mut next = Some(run_id.to_string());
    let mut seen = BTreeSet::new();
    while let Some(id) = next.filter(|id| seen.insert(id.clone())) {
        let first = first_run(db, &id)?;
        let record = store.settled(&first.run.id).ok().flatten();
        let mut changes = record.iter().flat_map(|record| &record.changes);
        let found = changes.find(|(path, change)| Path::new(change.here(path)) == real);
        if let Some((path, change)) = found {
            let own = change.steps.iter().any(|(run, _)| *run == id);
            let known = [change.after.as_ref()];
            let now = now_at(change.here(path), &known, &mut budget);
            return Some(
                own && !change.mixed
                    && change.undone.is_none()
                    && now.is_ok_and(|now| same(now.as_ref(), change.after.as_ref())),
            );
        }
        let run = db.get_run(&id).ok().flatten();
        next = run.and_then(|run| run.execution.recovered_from);
    }
    None
}

/// Whether a step of this run changed files in the folder that it worked in.
pub(crate) fn changed_by(db: &SqliteDb, run_id: &str, step: &str) -> bool {
    let record = Store::of(db)
        .filter(|store| store.0.is_dir())
        .zip(first_run(db, run_id))
        .and_then(|(store, first)| store.settled(&first.run.id).ok().flatten());
    record.is_some_and(|record| {
        let mut steps = record.changes.values().flat_map(|change| &change.steps);
        steps.any(|(run, by)| run == run_id && by == step)
    })
}

/// Nobody put a link on the way to it meanwhile.
fn way_is_clear(folder: &str, path: &Path) -> bool {
    let folder = Path::new(folder);
    path.starts_with(folder)
        && crate::paths::real(folder).is_ok_and(|real| real == folder)
        && path
            .ancestors()
            .skip(1)
            .take_while(|above| *above != folder)
            .all(|above| match std::fs::symlink_metadata(above) {
                Ok(meta) => !meta.is_symlink(),
                Err(error) => {
                    matches!(error.kind(), ErrorKind::NotFound | ErrorKind::NotADirectory)
                }
            })
}

#[cfg(unix)]
fn make_link(target: &str, path: &Path) -> std::io::Result<()> {
    std::os::unix::fs::symlink(target, path)
}

#[cfg(not(unix))]
fn make_link(_target: &str, _path: &Path) -> std::io::Result<()> {
    Err(Error::other("Links cannot be put back here."))
}

/// Remove a file whose content Orchevia has.
fn remove(path: &Path) -> std::io::Result<()> {
    #[cfg(windows)]
    if let Ok(meta) = std::fs::symlink_metadata(path) {
        let mut may = meta.permissions();
        if may.readonly() {
            #[allow(clippy::permissions_set_readonly_false)]
            may.set_readonly(false);
            std::fs::set_permissions(path, may)?;
        }
    }
    std::fs::remove_file(path)
}

/// Write a version of a file under a name of its own.
fn make(store: &Store, target: &Entry, path: &Path) -> std::io::Result<()> {
    if let Some(link) = &target.link {
        return make_link(link, path);
    }
    let gone = || Error::other("Orchevia has no copy of it any more.");
    let hash = target.hash.as_ref().ok_or_else(gone)?;
    let mut from = File::open(store.copy_path(hash)).map_err(|_| gone())?;
    let mut to = private(path)?;
    if copy(&mut from, Some(&mut to), None)? != *hash {
        return Err(Error::other("The copy of it is damaged."));
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        to.set_permissions(std::fs::Permissions::from_mode(target.mode))?;
    }
    #[cfg(not(unix))]
    {
        let mut may = to.metadata()?.permissions();
        may.set_readonly(target.mode != 0);
        to.set_permissions(may)?;
    }
    to.sync_data()
}

fn look_at(path: &Path) -> Option<Entry> {
    let meta = std::fs::symlink_metadata(path).ok()?;
    entry(path, &meta)
}

/// Whether a file that was only moved is still what it was, by its content:
/// some programs write to a file and give it its old time again.
fn still(path: &Path, was: &Entry) -> bool {
    let Some(now) = look_at(path) else {
        return false;
    };
    let untouched = now.size == was.size
        && now.times[0] == was.times[0]
        && now.mode == was.mode
        && now.id == was.id
        && now.link == was.link;
    untouched
        && (was.link.is_some()
            || hash_of(path, &mut Budget::new(MAX_WORK, u64::MAX)).ok() == was.hash)
}

/// One file that becomes another version of itself.
struct Swap {
    path: String,
    rel_path: String,
    folder: String,
    here: PathBuf,
    to: PathBuf,
    id: String,
    was: Option<Entry>,
    target: Option<Entry>,
}

/// The names beside a file that are only there for a moment.
fn beside(path: &Path, id: &str, end: &str) -> PathBuf {
    path.with_file_name(format!(".orchevia-{id}.{end}"))
}

/// What became of the file that a [`Swap`] put aside.
enum Old {
    Gone,
    /// It could not be removed yet.
    Stays(PathBuf),
    /// Somebody wrote to it at this moment, so it is theirs.
    Written(PathBuf),
}

/// How a [`Swap`] ended without its new version.
enum Failed {
    /// Everything is as it was.
    Undone(Error),
    /// The file could not go back to its place and is still beside it.
    Aside(Error),
}

impl From<Error> for Failed {
    fn from(error: Error) -> Self {
        Self::Undone(error)
    }
}

impl Swap {
    /// Nothing is ever written over: the file goes aside, is looked at once
    /// more, and only then its new version takes the free place.
    fn run(&self, store: &Store) -> Result<Old, Failed> {
        let new = beside(&self.to, &self.id, "new");
        let old = beside(&self.here, &self.id, "old");
        if !way_is_clear(&self.folder, &self.here) || !way_is_clear(&self.folder, &self.to) {
            return Err(Error::other("Its folder is somewhere else now.").into());
        }
        crate::paths::spell_folders(Path::new(&self.folder), &self.here, &self.to)?;
        let made = match &self.target {
            Some(target) => {
                if let Some(folder) = self.to.parent() {
                    std::fs::create_dir_all(folder).map_err(|error| match error.kind() {
                        ErrorKind::AlreadyExists | ErrorKind::NotADirectory => {
                            Error::other("There is a file with the name of its folder now.")
                        }
                        _ => error,
                    })?;
                }
                make(store, target, &new)
            }
            None => Ok(()),
        };
        let done = made
            .map_err(Failed::from)
            .and_then(|()| self.exchange(&new, &old));
        if done.is_err() && self.target.is_some() {
            let _ = remove(&new);
        }
        done
    }

    fn exchange(&self, new: &Path, old: &Path) -> Result<Old, Failed> {
        // What was there goes back to its place.
        let back = |why: Error| {
            if self.was.is_none() || crate::paths::move_to_free(old, &self.here).is_ok() {
                return Failed::Undone(why);
            }
            Failed::Aside(Error::other(format!(
                "Something else uses it at this moment. What was there before is beside it as {}.",
                old.file_name().unwrap_or_default().to_string_lossy()
            )))
        };
        let mut moved = None;
        if let Some(was) = &self.was {
            crate::paths::move_to_free(&self.here, old)?;
            moved = look_at(old);
            if !still(old, was) {
                return Err(back(Error::other("It changed at this moment. Try again.")));
            }
        }
        if self.target.is_some() {
            // An empty folder has nothing to lose.
            if std::fs::symlink_metadata(&self.to).is_ok_and(|meta| meta.is_dir())
                && std::fs::remove_dir(&self.to).is_err()
            {
                return Err(back(Error::other("There is a folder with this name now.")));
            }
            crate::paths::move_to_free(new, &self.to).map_err(back)?;
        }
        // The new version is there, whatever becomes of the old one.
        let Some(moved) = moved else {
            return Ok(Old::Gone);
        };
        // A program that had it open can still have written to it.
        let written = look_at(old).is_some_and(|now| !now.same_times(&moved))
            || (!TIMES_TELL && self.was.as_ref().is_some_and(|was| !still(old, was)));
        if written {
            return Ok(Old::Written(old.to_path_buf()));
        }
        Ok(match remove(old) {
            Ok(()) => Old::Gone,
            Err(_) => Old::Stays(old.to_path_buf()),
        })
    }
}

/// Write a version that only Orchevia has beside a file that somebody changed.
/// Returns its name.
fn save_beside(store: &Store, version: &Entry, path: &Path) -> std::io::Result<PathBuf> {
    let new = beside(path, &uuid::Uuid::new_v4().to_string(), "new");
    let stem = path.file_stem().unwrap_or_default().to_string_lossy();
    let end = path
        .extension()
        .map(|end| format!(".{}", end.to_string_lossy()));
    let end = end.unwrap_or_default();
    let placed = make(store, version, &new).and_then(|()| {
        for number in 1..100 {
            let count = if number == 1 {
                String::new()
            } else {
                format!(" {number}")
            };
            let place = path.with_file_name(format!("{stem} (kept{count}){end}"));
            match crate::paths::move_to_free(&new, &place) {
                Err(error) if error.kind() == ErrorKind::AlreadyExists => {}
                done => return done.map(|()| place),
            }
        }
        Err(ErrorKind::AlreadyExists.into())
    });
    if placed.is_err() {
        let _ = remove(&new);
    }
    placed
}

/// Orchevia ended while it put files back, or could not finish: finish what
/// was begun, or take it back. When nobody can tell any more how it ended, the
/// file stays as it is, and the version from before is kept.
fn mend(store: &Store, record: &mut Record) -> Found<()> {
    let mut any = false;
    let mut budget = Budget::new(MAX_WORK, u64::MAX);
    let mut aside = std::mem::take(&mut record.aside);
    let folders: HashMap<String, String> = record
        .changes
        .iter()
        .filter(|(_, change)| change.trying.is_some())
        .filter_map(|(path, _)| Some((path.clone(), place_of(record, path)?.0)))
        .collect();
    for (path, change) in &mut record.changes {
        let (Some(trying), Some(folder)) = (change.trying.clone(), folders.get(path)) else {
            continue;
        };
        let undone = change.undone.as_ref().and_then(|undone| undone.was.clone());
        let old_name = PathBuf::from(change.old_name(path));
        let (here, to, target) = if trying.again {
            (old_name, PathBuf::from(path), undone)
        } else {
            (PathBuf::from(path), old_name, change.before.clone())
        };
        let (new, old) = (
            beside(&to, &trying.id, "new"),
            beside(&here, &trying.id, "old"),
        );
        if !way_is_clear(folder, &here) || !way_is_clear(folder, &to) {
            continue;
        }
        let waits = match std::fs::symlink_metadata(&old) {
            Ok(_) => true,
            Err(error) if error.kind() == ErrorKind::NotFound => false,
            Err(_) => continue,
        };
        let Ok(now) = now_at(&to.to_string_lossy(), &[target.as_ref()], &mut budget) else {
            continue;
        };
        // On a disk where `Docs` and `docs` are one, the same file is under
        // both names: only the letters tell whether it is back.
        let spelled = target.is_none() || {
            let _ = crate::paths::spell_folders(Path::new(folder), &here, &to);
            crate::paths::is_spelled(&here, &to)
        };
        let _ = remove(&new);
        any = true;
        if spelled && same(now.as_ref(), target.as_ref()) && !(target.is_none() && waits) {
            change.done(trying.again, trying.was.clone(), now);
            aside.extend(trying.was.filter(|_| waits).map(|was| (old, was)));
            continue;
        }
        if waits {
            match crate::paths::move_to_free(&old, &here) {
                Ok(()) => {
                    change.trying = None;
                    continue;
                }
                // Something else is at its place now.
                Err(error) if error.kind() == ErrorKind::AlreadyExists => {}
                Err(_) => continue,
            }
        }
        let was = trying.was.as_ref();
        let Ok(there) = now_at(&here.to_string_lossy(), &[was], &mut budget) else {
            continue;
        };
        change.trying = None;
        if !trying.again && was.is_some() && !same(there.as_ref(), was) {
            change.undone = Some(Undone { was: trying.was });
        }
    }
    // Only what Orchevia itself put there, and has a copy of.
    let before = aside.len();
    aside.retain(|path, was| still(path, was) && remove(path).is_err());
    any |= before != aside.len();
    record.aside = aside;
    if any {
        store.write(&store.run_path(&record.run), record)?;
    }
    Ok(())
}

/// Put files back as they were before the run, or with `again` as they were
/// before the person put them back.
pub fn put_back(
    db: &SqliteDb,
    run_id: &str,
    files: &[ChosenFile],
    again: bool,
) -> Found<RunChanges> {
    let store = Store::of(db).ok_or("Orchevia kept no copies.")?;
    let run = first_run(db, run_id)
        .ok_or("This run is not there any more.")?
        .run;
    if matches!(run.status, RunStatus::Running | RunStatus::Paused) {
        return Err("Wait until the run has ended.".into());
    }
    let _lock = store.lock(true)?;
    settle(&store, None)?;
    let mut record = store
        .record(&run.id)?
        .ok_or("Orchevia kept no copies for this run.")?;
    mend(&store, &mut record)?;
    let busy = store.open_steps()?;
    let others = Others::of(db, &store, &run.id)?;
    let mut budget = Budget::new(MAX_WORK, store.room());
    let mut problems = Vec::new();
    let mut saved = Vec::new();
    let mut swaps: Vec<Swap> = Vec::new();
    for ChosenFile { path, seen: chosen } in files {
        let Some((folder, rel_path)) = place_of(&record, path) else {
            continue;
        };
        let Some(change) = record.changes.get_mut(path) else {
            continue;
        };
        if change.undone.is_some() != again {
            continue;
        }
        let trying = change.trying.is_some();
        let mut prepare = || -> Result<Option<Swap>, String> {
            if trying {
                return Err("Something else uses it at this moment. Try again.".into());
            }
            if busy.iter().any(|(_, step)| overlap(&step.folder, &folder)) {
                return Err(
                    "Another run works in this folder. Try again when it has ended.".into(),
                );
            }
            let old_name = PathBuf::from(change.old_name(path));
            let (here, to, target) = match &change.undone {
                Some(undone) => (old_name, PathBuf::from(path), undone.was.clone()),
                None => (PathBuf::from(path), old_name, change.before.clone()),
            };
            if !way_is_clear(&folder, &here) || !way_is_clear(&folder, &to) {
                return Err("Its folder is somewhere else now.".into());
            }
            let known = [change.before.as_ref(), change.after.as_ref()];
            let now = now_at(&here.to_string_lossy(), &known, &mut budget)
                .map_err(|error| error.to_string())?;
            if !is_as_seen(now.as_ref(), chosen) {
                return Err("It changed after this list was made. Look at it again first.".into());
            }
            let is_back = same(now.as_ref(), change.before.as_ref());
            if again && !is_back {
                // The person's own work stays, and gets the other one beside it.
                let version = target.as_ref().ok_or("It changed after you put it back.")?;
                let place = save_beside(&store, version, &to).map_err(|e| e.to_string())?;
                saved.extend(name_in(&folder, &place));
                return Ok(None);
            }
            if !again && is_back && change.name_was.is_none() {
                return Ok(None);
            }
            if !has_copy(&store, target.as_ref()) {
                return Err("Orchevia has no copy of it.".into());
            }
            let is_later = state_of(&store, change, now.as_ref()) == Some(FileState::Later);
            if let Some(other) = others.after(path, change).filter(|_| !again && is_later) {
                return Err(if other.is_later {
                    "Another run changed it after this one, and that would be lost. Undo that run first.".into()
                } else {
                    "Another run changed it at the same time, and that would be lost.".into()
                });
            }
            if !again && is_later && others.is_unread(change) {
                return Err("What another run changed cannot be read, so nobody knows whether something would be lost.".into());
            }
            let was = match now {
                Some(now) if now.link.is_none() => {
                    let (was, steady) = store.keep(&here, &mut budget, true).map_err(|error| {
                        format!("Orchevia could not keep a copy of it first: {error}")
                    })?;
                    if !steady || !was.same_times(&now) {
                        return Err("Something writes to it at this moment. Try again.".into());
                    }
                    Some(was)
                }
                Some(_) if !cfg!(unix) => {
                    return Err("It is a link now, which could not be brought back here.".into());
                }
                now => now,
            };
            Ok(Some(Swap {
                path: path.clone(),
                rel_path: rel_path.clone(),
                folder: folder.clone(),
                here,
                to,
                id: uuid::Uuid::new_v4().to_string(),
                was,
                target,
            }))
        };
        match prepare() {
            Ok(Some(swap)) => {
                change.trying = Some(Trying {
                    id: swap.id.clone(),
                    was: swap.was.clone(),
                    again,
                });
                swaps.push(swap);
            }
            Ok(None) => {}
            Err(problem) => problems.push(FileProblem { rel_path, problem }),
        }
    }
    record.at = Utc::now();
    // Written down first: what was there can be brought back, whatever happens.
    let place = store.run_path(&run.id);
    store.write(&place, &record)?;
    // Files that go make room for a folder or a file with the same name.
    swaps.sort_by_key(|swap| swap.target.is_some());
    let mut emptied = BTreeSet::new();
    let mut tidied = false;
    for swap in swaps {
        if swap.target.is_some() && !tidied {
            tidied = true;
            remove_empty(&emptied);
        }
        let done = swap.run(&store);
        let Some(change) = record.changes.get_mut(&swap.path) else {
            continue;
        };
        match done {
            Ok(old) => {
                match (old, &swap.was) {
                    (Old::Stays(path), Some(was)) => {
                        record.aside.insert(path, was.clone());
                    }
                    (Old::Written(path), _) => problems.push(FileProblem {
                        rel_path: swap.rel_path.clone(),
                        problem: format!(
                            "Something wrote to it at this moment. That version is beside it as {}.",
                            path.file_name().unwrap_or_default().to_string_lossy()
                        ),
                    }),
                    _ => {}
                }
                let target = swap.target.as_ref();
                let now = now_at(&swap.to.to_string_lossy(), &[target], &mut budget);
                if !again && (swap.target.is_none() || swap.here != swap.to) {
                    // Folders that the run made and that may be empty now.
                    let above = swap.here.ancestors().skip(1).filter_map(text);
                    emptied.extend(
                        above
                            .filter(|dir| record.dirs.contains(dir))
                            .map(|dir| (dir, swap.folder.clone())),
                    );
                }
                change.done(again, swap.was, now.unwrap_or(swap.target));
            }
            Err(failed) => {
                let error = match failed {
                    Failed::Undone(error) => {
                        change.trying = None;
                        error
                    }
                    // It is tried again the next time.
                    Failed::Aside(error) => error,
                };
                problems.push(FileProblem {
                    rel_path: swap.rel_path,
                    problem: error.to_string(),
                });
            }
        }
    }
    remove_empty(&emptied);
    store.write(&place, &record)?;
    let mut changes = shown_beside(db, &store, &record)?;
    let more = std::mem::take(&mut changes.problems).into_iter();
    let new = |one: &FileProblem| problems.iter().all(|p| p.rel_path != one.rel_path);
    let more: Vec<FileProblem> = more.filter(new).collect();
    problems.extend(more);
    Ok(RunChanges {
        problems,
        saved,
        ..changes
    })
}

/// Remove folders with nothing in them, the inner first.
fn remove_empty(dirs: &BTreeSet<(String, String)>) {
    for (dir, folder) in dirs.iter().rev() {
        let path = Path::new(dir);
        let is_real = std::fs::symlink_metadata(path).is_ok_and(|meta| meta.is_dir());
        if is_real && way_is_clear(folder, path) {
            let _ = std::fs::remove_dir(path);
        }
    }
}

// --- Cleaning up ----------------------------------------------------------------

/// Remove copies that nobody needs any more, and all of them when the person
/// turned this off. Returns how much room the rest takes.
pub fn tidy(db: &SqliteDb) -> Found<u64> {
    let Some(store) = Store::of(db).filter(|store| store.0.is_dir()) else {
        return Ok(0);
    };
    let _lock = store.lock(true)?;
    settle(&store, None)?;
    let on = enabled(db);
    let steps = store.open_steps()?;
    if !on && !steps.is_empty() {
        // The step that works now is the last one.
        return Ok(0);
    }
    let old = Utc::now() - chrono::Duration::days(KEEP_DAYS);
    let gone = |run: &str| matches!(db.run_status(run), Ok(None));
    let files = |part: &str| store.list(part).map_err(|e| e.to_string());
    // What cannot be read names copies that nobody knows about now. Then none
    // is removed, and the next time tells more.
    let damaged = |path: &Path, error: &Error| -> bool {
        let written = std::fs::metadata(path).and_then(|meta| meta.modified());
        error.kind() == ErrorKind::InvalidData
            && (!on || written.is_ok_and(|at| DateTime::<Utc>::from(at) < old))
    };
    // What a step at work started from.
    let mut at_work: HashSet<String> = HashSet::new();
    for path in files("open")? {
        let end = path.extension().and_then(|end| end.to_str());
        let read = match end {
            Some("json") => Store::read::<Open>(&path).map(|_| None),
            Some("look") => Store::read::<Look>(&path),
            _ => continue,
        };
        match read {
            Ok(look) => {
                let files = look.into_iter().flat_map(|look| look.files.into_values());
                at_work.extend(files.filter_map(|entry| entry.hash));
            }
            Err(error) if !damaged(&path, &error) => return Err(error.to_string()),
            Err(_) => {
                if let Some(id) = path.file_stem().and_then(|id| id.to_str()) {
                    store.close(id);
                }
            }
        }
    }
    let mut records: Vec<(PathBuf, Record)> = Vec::new();
    for path in files("runs")? {
        match Store::read_record(&path) {
            Ok(Some(record)) if on && record.at > old && !gone(&record.run) => {
                records.push((path, record));
            }
            Err(error) if !damaged(&path, &error) => return Err(error.to_string()),
            _ => {
                let _ = std::fs::remove_file(&path);
            }
        }
    }
    // The last look at a folder only saves copying its files again.
    let mut looks: Vec<(PathBuf, Look)> = Vec::new();
    for path in files("folders")? {
        match Store::read::<Look>(&path) {
            Ok(Some(look)) if on && look.at > old && !gone(&look.run) => looks.push((path, look)),
            Err(error) if error.kind() != ErrorKind::InvalidData => {
                return Err(error.to_string());
            }
            _ => {
                let _ = std::fs::remove_file(&path);
            }
        }
    }
    // What the person put back is the only copy of the run's work, so it
    // stays for its whole time.
    records.sort_by_key(|(_, record)| (!record.was_undone(), std::cmp::Reverse(record.at)));
    let mut runs = 0;
    records.retain(|(path, record)| {
        // Without a change it takes no place from a run that has one.
        runs += usize::from(!record.was_undone() && !record.changes.is_empty());
        let stays = runs <= KEEP_RUNS;
        if !stays {
            let _ = std::fs::remove_file(path);
        }
        stays
    });
    looks.sort_by_key(|(_, look)| std::cmp::Reverse(look.at));
    let sizes = store.sizes();
    let size = |hash: &String| sizes.get(hash).copied().unwrap_or(0);
    let mut kept = at_work;
    let mut room: u64 = kept.iter().map(size).sum();
    // What is noted about the runs takes room as well.
    let mut notes = 0;
    let mut full = false;
    let mut fits = |entries: &mut dyn Iterator<Item = &Entry>, note: u64, always: bool| {
        let new: HashSet<&String> = entries
            .filter_map(|entry| entry.hash.as_ref())
            .filter(|hash| !kept.contains(*hash))
            .collect();
        let more: u64 = new.iter().map(|hash| size(hash)).sum();
        full |= !always && room + more + notes + note > KEEP_BYTES;
        if full && !always {
            return false;
        }
        room += more;
        notes += note;
        kept.extend(new.into_iter().cloned());
        true
    };
    // The newest first, until there is no room for more. The looks are last.
    for (path, record) in &records {
        let note = std::fs::metadata(path).map_or(0, |meta| meta.len());
        let mut entries = record.changes.values().flat_map(Change::kept);
        if !fits(&mut entries, note, record.was_undone()) {
            let _ = std::fs::remove_file(path);
        }
    }
    for (path, look) in &looks {
        if !fits(&mut look.files.values(), 0, false) {
            let _ = std::fs::remove_file(path);
        }
    }
    for hash in sizes.keys().filter(|hash| !kept.contains(*hash)) {
        let _ = std::fs::remove_file(store.copy_path(hash));
    }
    for half in std::fs::read_dir(&store.0).into_iter().flatten().flatten() {
        if half.path().extension().is_some_and(|end| end == "new") {
            let _ = std::fs::remove_file(half.path());
        }
    }
    Ok(room)
}

#[cfg(test)]
#[path = "undo_tests.rs"]
mod tests;
