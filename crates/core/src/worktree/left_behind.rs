//! Copies of projects that runs left on this computer (v1.3.0), for the list
//! in Settings → Tools & folders.
//!
//! A folder is on the list when a run in the history has it, or when Git's own
//! record of it holds Orchevia's mark. One that only has the right name or
//! place is not. Whether a copy may go is for the checks of `worktree.rs`
//! alone, and they look again right before Git removes it.

use super::{
    admin_dir, clean_up, in_use, look, may_go_on, verify, Ignored, RunWorktree, WorktreeRemoval,
    CLEANING, OWNER_FILE, PARENT,
};
use crate::db::{RunStatus, SqliteDb};
use serde::Serialize;
use std::collections::BTreeSet;
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant, SystemTime};

/// Counting the size of a folder ends here, so that a large one does not keep
/// the computer busy.
const MAX_ENTRIES: usize = 300_000;
const MAX_TIME: Duration = Duration::from_secs(15);
/// The workspace folder can have copies of another Orchevia on this computer,
/// such as one with other data. Nobody works in a copy that did not change for
/// so long.
const QUIET: Duration = Duration::from_secs(24 * 60 * 60);

const NOT_SURE: &str = "Orchevia cannot tell whether this is still the copy that it made. The project may have been moved or deleted.";

/// A copy of a project that is still there.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LeftBehind {
    pub path: String,
    /// The project that it is a copy of.
    pub repo: String,
    /// The last run that worked there, while it is in the history.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub run_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub workflow: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub made_at: Option<String>,
    /// Why it stays, as far as this shows without a look at its files.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub stays: Option<String>,
}

/// What only a look at the files of a copy tells.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LookedAt {
    /// Why it stays. `None`: Git has everything that is in it.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub stays: Option<String>,
    pub bytes: u64,
    /// `false`: it is larger, and Orchevia stopped counting.
    pub whole: bool,
}

type Runs = Vec<(String, RunStatus, RunWorktree)>;

/// Every copy that is still there, the oldest first.
pub fn list(db: &SqliteDb) -> Result<Vec<LeftBehind>, String> {
    let runs = db.runs_with_worktree().map_err(|e| e.to_string())?;
    let recorded = runs.iter().filter(|(_, _, one)| one.isolated());
    let mut paths: BTreeSet<String> = recorded.map(|(_, _, one)| one.path.clone()).collect();
    paths.extend(marked(db, &runs));
    let found = paths.iter().filter_map(|path| one(db, &runs, path));
    let mut found: Vec<LeftBehind> = found.map(|(item, _)| item).collect();
    found.sort_by(|a, b| a.made_at.cmp(&b.made_at));
    Ok(found)
}

/// Look at the files of one of them. This can take a while.
pub fn look_at(db: &SqliteDb, path: &str) -> Result<LookedAt, String> {
    let (item, worktree) = known(db, path)?;
    // Something else may be at this place now, and it is not looked through.
    if verify(&worktree).is_err() {
        return Ok(LookedAt {
            stays: item.stays,
            bytes: 0,
            whole: false,
        });
    }
    let stays = item
        .stays
        .or_else(|| match look(&worktree, Ignored::Known) {
            Ok(found) => found.reason(),
            Err(problem) => Some(problem),
        });
    let (bytes, whole) = size(Path::new(path), MAX_ENTRIES, MAX_TIME);
    Ok(LookedAt {
        stays,
        bytes,
        whole,
    })
}

/// Remove one of them, if Git has everything in it at this moment.
pub fn remove(db: &SqliteDb, path: &str) -> Result<WorktreeRemoval, String> {
    let _one = CLEANING.lock().unwrap_or_else(|e| e.into_inner());
    let (item, worktree) = known(db, path)?;
    let reason = match item.stays {
        Some(reason) => Some(reason),
        None => clean_up(db, &worktree, Ignored::Known)?.map(|(reason, _)| reason),
    };
    Ok(WorktreeRemoval {
        removed: reason.is_none(),
        reason,
        ignored: vec![],
    })
}

/// Show one of them in the file manager.
pub fn open(db: &SqliteDb, path: &str) -> Result<(), String> {
    let (item, worktree) = known(db, path)?;
    verify(&worktree).map_err(|_| NOT_SURE.to_string())?;
    crate::desktop::open_path(Path::new(&item.path))
}

/// The copy at this path as it is now, and nothing that is not on the list.
fn known(db: &SqliteDb, path: &str) -> Result<(LeftBehind, RunWorktree), String> {
    let runs = db.runs_with_worktree().map_err(|e| e.to_string())?;
    let listed = runs
        .iter()
        .any(|(_, _, one)| one.isolated() && one.path == path)
        || marked(db, &runs).contains(path);
    listed
        .then(|| one(db, &runs, path))
        .flatten()
        .ok_or_else(|| {
            "This folder is not there any more, or something else took its place.".into()
        })
}

/// The run that Orchevia made the folder for, by its mark in Git's record.
fn mark(path: &Path) -> Option<String> {
    std::fs::read_to_string(admin_dir(path)?.join(OWNER_FILE)).ok()
}

/// Copies with that mark in the folders where Orchevia makes them, also those
/// of runs that are not in the history any more.
fn marked(db: &SqliteDb, runs: &Runs) -> BTreeSet<String> {
    // The workspace folder may have been another one before.
    let before = runs.iter().filter_map(|(_, _, one)| {
        let all = Path::new(&one.path).parent()?.parent()?;
        (all.file_name()? == PARENT).then(|| all.to_path_buf())
    });
    let now = crate::workspace::root(db).map(|root| root.join(PARENT));
    let places: BTreeSet<PathBuf> = before
        .chain(now)
        .filter_map(|all| crate::paths::real(all).ok())
        .collect();
    let copies = places
        .iter()
        .flat_map(|all| folders(all))
        .flat_map(|project| folders(&project));
    copies
        .filter(|copy| mark(copy).is_some())
        .filter_map(|copy| copy.to_str().map(String::from))
        .collect()
}

/// The folders in a folder, without links to others.
fn folders(parent: &Path) -> Vec<PathBuf> {
    let entries = std::fs::read_dir(parent).into_iter().flatten().flatten();
    entries
        .filter(|entry| entry.file_type().is_ok_and(|kind| kind.is_dir()))
        .map(|entry| entry.path())
        .collect()
}

fn one(db: &SqliteDb, runs: &Runs, path: &str) -> Option<(LeftBehind, RunWorktree)> {
    let folder = Path::new(path);
    folder.symlink_metadata().ok()?;
    let mark = mark(folder);
    let here = || {
        let here = runs.iter().filter(|(_, _, one)| one.path == path);
        here.filter(|(_, _, one)| one.isolated())
    };
    // A recovery works on in the folder of the run before it.
    let owners = here().filter(|(_, _, one)| !one.shared);
    let last = owners
        .filter_map(|(id, _, _)| db.get_run(id).ok().flatten())
        .max_by_key(|run| run.started_at);
    let recorded = here().next().map(|(_, _, one)| one.clone());
    let orphan = recorded.is_none();
    let worktree = RunWorktree {
        created: true,
        shared: false,
        ..match recorded {
            Some(recorded) => recorded,
            None => RunWorktree {
                repo: project_of(folder)?,
                path: path.to_string(),
                owner: mark.clone()?,
                ..RunWorktree::default()
            },
        }
    };
    let waits = here().any(|(_, status, _)| *status == RunStatus::Paused);
    let stays = if verify(&worktree).is_err() {
        Some(NOT_SURE)
    } else if in_use(db, path).unwrap_or(true) {
        Some(if waits {
            "A run that waits for you works in it."
        } else {
            "A run still works in it."
        })
    } else if last.as_ref().is_some_and(|run| may_go_on(db, run)) {
        Some("Its run failed and can still go on there. If you do not need that, remove the worktree on the page of the run.")
    } else if orphan && !quiet(folder) {
        Some("Its run is not in the history, and something changed there in the last 24 hours. Another Orchevia on this computer may still use it.")
    } else {
        None
    };
    let made = admin_dir(folder)
        .and_then(|admin| changed(&admin.join(OWNER_FILE)))
        .map(chrono::DateTime::<chrono::Utc>::from)
        .or(last.as_ref().map(|run| run.started_at));
    let workflow = last.as_ref().and_then(|run| {
        let then = db.get_run_workflow(&run.id).ok().flatten();
        then.map(|workflow| workflow.name)
    });
    let item = LeftBehind {
        path: path.to_string(),
        repo: worktree.repo.clone(),
        run_id: last.map(|run| run.id),
        workflow,
        made_at: made.map(|at| at.to_rfc3339()),
        stays: stays.map(String::from),
    };
    Some((item, worktree))
}

/// The project of a copy, as Git's record of the copy names it.
fn project_of(copy: &Path) -> Option<String> {
    let admin = admin_dir(copy)?;
    let common = std::fs::read_to_string(admin.join("commondir")).ok()?;
    let common = crate::paths::real(admin.join(common.trim())).ok()?;
    let project = match common.file_name() {
        Some(name) if name == ".git" => common.parent()?,
        // A project without files of its own, or one inside another.
        _ => &common,
    };
    project.to_str().map(String::from)
}

fn changed(file: &Path) -> Option<SystemTime> {
    file.symlink_metadata().ok()?.modified().ok()
}

/// Whether Git did nothing in this copy for a while.
fn quiet(copy: &Path) -> bool {
    let Some(admin) = admin_dir(copy) else {
        return false;
    };
    let files = [OWNER_FILE, "HEAD", "index", "logs/HEAD"];
    let last = files.iter().filter_map(|file| changed(&admin.join(file)));
    let ago = |at: SystemTime| at.elapsed().unwrap_or_default();
    last.max().is_some_and(|last| ago(last) >= QUIET)
}

/// The size of the files in a folder. A link counts as itself, never what it
/// leads to. `false`: there is more.
fn size(folder: &Path, max_entries: usize, max_time: Duration) -> (u64, bool) {
    let began = Instant::now();
    let mut open = vec![folder.to_path_buf()];
    let (mut bytes, mut seen, mut whole) = (0, 0, true);
    while let Some(folder) = open.pop() {
        let Ok(entries) = std::fs::read_dir(&folder) else {
            whole = false;
            continue;
        };
        for entry in entries.flatten() {
            seen += 1;
            if seen > max_entries || began.elapsed() > max_time {
                return (bytes, false);
            }
            // The entry itself, also when it is a link.
            let Ok(entry_is) = entry.metadata() else {
                continue;
            };
            if entry_is.is_dir() {
                open.push(entry.path());
            } else {
                bytes += entry_is.len();
            }
        }
    }
    (bytes, whole)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn counting_a_large_folder_ends() {
        let folder = tempfile::tempdir().unwrap();
        std::fs::create_dir(folder.path().join("in")).unwrap();
        for name in ["a", "b", "in/c"] {
            std::fs::write(folder.path().join(name), "1234").unwrap();
        }
        assert_eq!(size(folder.path(), 10, MAX_TIME), (12, true));
        assert!(!size(folder.path(), 2, MAX_TIME).1);
        assert_eq!(size(folder.path(), 10, Duration::ZERO), (0, false));
    }
}
