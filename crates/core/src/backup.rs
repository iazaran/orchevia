//! Full backups: one SQLite file with the workflows, runs, automations and
//! settings of this computer.
//!
//! A backup never holds the identity of this computer in a connected
//! workspace, and the operating system keeps the secret keys, so a restored
//! file cannot act as another computer. A restore is prepared and checked
//! while the app runs, then swapped in at the next start, before anything
//! opens the database. The replaced database is kept.

use std::path::{Path, PathBuf};

use rusqlite::{Connection, OpenFlags, OptionalExtension};
use serde::Serialize;

use crate::connected::State;
use crate::db::SqliteDb;

/// The version that last opened the database.
const LAST_VERSION: &str = "app.lastVersion";
const BACKUP_VERSION: &str = "backup.version";
const BACKUP_CREATED: &str = "backup.createdAt";
/// Automatic copies of each kind that stay.
const KEEP: usize = 2;
const BEFORE_UPDATE: &str = "before-update-";
const BEFORE_RESTORE: &str = "before-restore-";
/// Never removed: it may be all that is left of the person's work.
const DAMAGED: &str = "damaged-";
/// A confirmed restore is for the restart that follows. Later, the current
/// database may hold newer work.
const CONFIRMED_FOR: std::time::Duration = std::time::Duration::from_secs(3600);

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BackupSummary {
    /// Absent for a plain copy of a database file.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub created_at: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub version: Option<String>,
    pub workflows: usize,
    pub runs: i64,
    pub automations: usize,
}

/// Where the automatic copies are kept.
pub fn folder(db_path: &Path) -> PathBuf {
    db_path.with_file_name("backups")
}

fn candidate(db_path: &Path) -> PathBuf {
    db_path.with_file_name("restore-candidate.db")
}

fn ready(db_path: &Path) -> PathBuf {
    db_path.with_file_name("restore-ready.db")
}

/// SQLite keeps recent changes in files beside the database.
fn with_companions(path: &Path) -> [PathBuf; 3] {
    ["", "-wal", "-shm"].map(|suffix| {
        let mut name = path.as_os_str().to_os_string();
        name.push(suffix);
        PathBuf::from(name)
    })
}

fn remove(path: &Path) {
    for file in with_companions(path) {
        let _ = std::fs::remove_file(file);
    }
}

fn setting(conn: &Connection, key: &str) -> Option<String> {
    conn.query_row("SELECT value FROM settings WHERE key = ?1", [key], |row| {
        row.get(0)
    })
    .optional()
    .ok()
    .flatten()
}

/// Copy a database, with the changes that are still in its companion files,
/// into a new file that only this person can read.
fn copy(source: &Connection, target: &Path) -> Result<Connection, String> {
    drop(crate::private_file::create(target).map_err(|e| e.to_string())?);
    // SQLite fills a file that exists only while it is empty.
    source
        .execute("VACUUM INTO ?1", [target.to_string_lossy()])
        .map_err(|e| e.to_string())?;
    let conn = Connection::open(target).map_err(|e| e.to_string())?;
    check(&conn)?;
    // One file: no companions once it is closed.
    conn.pragma_update(None, "journal_mode", "DELETE")
        .map_err(|e| e.to_string())?;
    // On Windows a journal beside the file would get the permissions of the
    // folder. This copy needs none: it is thrown away when anything fails.
    if cfg!(windows) {
        conn.pragma_update(None, "journal_mode", "OFF")
            .map_err(|e| e.to_string())?;
    }
    Ok(conn)
}

fn check(conn: &Connection) -> Result<(), String> {
    let result: String = conn
        .query_row("PRAGMA quick_check(1)", [], |row| row.get(0))
        .map_err(|e| e.to_string())?;
    if result == "ok" {
        Ok(())
    } else {
        Err(format!("The file is damaged: {result}"))
    }
}

/// Without the identity, a copy on another computer cannot act as this one.
const ONLY_HERE: [&str; 6] = [
    "paired_workspace",
    "workspace_versions",
    "workspace_checks",
    // Holds the keys of report links, which work only from this pairing.
    "shared_reports",
    // Both are about the browsers of this pairing and stay here.
    "browser_activity",
    "browser_seen",
];

/// What commands asked for, and the files the person trusted on this computer.
/// A file from somebody else must not start a run or bring its own approvals,
/// so these are also taken out of a backup that comes in.
const NEVER_RESTORED: [&str; 4] = [
    "run_requests",
    "approved_files",
    "other_ai_tools",
    "other_ai_starts",
];

/// They come back empty when the database is opened.
fn drop_tables(conn: &Connection, tables: &[&str]) -> Result<(), String> {
    for table in tables {
        conn.execute_batch(&format!("DROP TABLE IF EXISTS {table}"))
            .map_err(|e| e.to_string())?;
    }
    Ok(())
}

/// A copy that stays in this folder is made at start, before the window, so it
/// skips the second pass over the file.
fn write_backup(source: &Path, target: &Path, version: &str, leaves: bool) -> Result<(), String> {
    let source = Connection::open_with_flags(
        source,
        OpenFlags::SQLITE_OPEN_READ_WRITE | OpenFlags::SQLITE_OPEN_NO_MUTEX,
    )
    .map_err(|e| e.to_string())?;
    source
        .busy_timeout(std::time::Duration::from_secs(10))
        .map_err(|e| e.to_string())?;
    let conn = copy(&source, target)?;
    drop(source);
    crate::alongside::take_out(&conn).map_err(|e| e.to_string())?;
    crate::advisor::take_out(&conn).map_err(|e| e.to_string())?;
    drop_tables(&conn, &ONLY_HERE)?;
    drop_tables(&conn, &NEVER_RESTORED)?;
    for (key, value) in [
        (BACKUP_VERSION, version),
        (BACKUP_CREATED, &chrono::Utc::now().to_rfc3339()),
    ] {
        conn.execute(
            "INSERT INTO settings(key, value) VALUES(?1, ?2)
             ON CONFLICT(key) DO UPDATE SET value = excluded.value",
            [key, value],
        )
        .map_err(|e| e.to_string())?;
    }
    if leaves {
        // Deleted pages may still hold what was dropped above.
        conn.execute_batch("VACUUM").map_err(|e| e.to_string())?;
    }
    conn.close().map_err(|(_, e)| e.to_string())?;
    on_disk(target).map_err(|e| e.to_string())
}

/// Wait until the content of `file` is on the disk. Windows does this only for
/// a file that is open for writing.
fn on_disk(file: &Path) -> std::io::Result<()> {
    std::fs::File::options().write(true).open(file)?.sync_all()
}

/// Save a backup of the database at `db_path` to `target`, which may replace
/// an older backup.
pub fn save(db_path: &Path, target: &Path, version: &str) -> Result<(), String> {
    let parent = target
        .parent()
        .ok_or_else(|| "Choose a folder for the backup.".to_string())?;
    let same_folder = match (crate::paths::real(parent), db_path.parent()) {
        (Ok(chosen), Some(own)) => crate::paths::real(own).is_ok_and(|own| own == chosen),
        _ => false,
    };
    if same_folder {
        return Err("Choose another folder: Orchevia keeps its own files in this one.".into());
    }
    // Finished beside the target first: a full disk must not cost the person
    // the backup they already had.
    let partial = target.with_file_name(format!(
        ".orchevia-{}.tmp",
        &uuid::Uuid::new_v4().simple().to_string()[..12]
    ));
    let result = write_backup(db_path, &partial, version, true)
        .and_then(|()| std::fs::rename(&partial, target).map_err(|e| e.to_string()));
    if result.is_err() {
        remove(&partial);
    }
    result.map_err(|e| format!("Could not save the backup: {e}"))
}

/// Check a chosen file and prepare it as the next database. Nothing changes
/// until [`confirm`] and a restart.
pub fn prepare(db_path: &Path, source: &Path, version: &str) -> Result<BackupSummary, String> {
    let next = candidate(db_path);
    remove(&next);
    let result = prepare_candidate(&next, source, version);
    if result.is_err() {
        remove(&next);
    }
    result
}

fn prepare_candidate(next: &Path, source: &Path, version: &str) -> Result<BackupSummary, String> {
    const NOT_A_BACKUP: &str = "This file is not an Orchevia backup.";
    if !source.is_file() {
        return Err("Choose a backup file.".into());
    }
    let original = Connection::open_with_flags(
        source,
        OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX,
    )
    .map_err(|_| NOT_A_BACKUP.to_string())?;
    let known: i64 = original
        .query_row(
            "SELECT count(*) FROM sqlite_master WHERE type = 'table'
             AND name IN ('workflows', 'runs', 'node_results', 'settings')",
            [],
            |row| row.get(0),
        )
        .map_err(|_| NOT_A_BACKUP.to_string())?;
    // Orchevia creates neither, and they could act on later writes.
    let foreign: i64 = original
        .query_row(
            "SELECT count(*) FROM sqlite_master WHERE type IN ('trigger', 'view')",
            [],
            |row| row.get(0),
        )
        .map_err(|_| NOT_A_BACKUP.to_string())?;
    if known != 4 || foreign != 0 {
        return Err(NOT_A_BACKUP.into());
    }
    let made_by = setting(&original, BACKUP_VERSION)
        .or_else(|| setting(&original, LAST_VERSION))
        .filter(|made_by| !made_by.is_empty());
    if let Some(made_by) = &made_by {
        if crate::updates::is_newer(made_by, version) {
            return Err(format!(
                "This backup was made by Orchevia {made_by}. Update Orchevia first, then restore it."
            ));
        }
    }
    let created_at = setting(&original, BACKUP_CREATED);
    let failed = |e: String| format!("Could not read the backup: {e}");
    let conn = copy(&original, next).map_err(failed)?;
    drop(original);
    drop_tables(&conn, &NEVER_RESTORED).map_err(failed)?;
    crate::alongside::take_out(&conn).map_err(|e| failed(e.to_string()))?;
    crate::advisor::take_out(&conn).map_err(|e| failed(e.to_string()))?;
    conn.execute(
        // Schedules come back switched off, and approvals ask again.
        "DELETE FROM settings WHERE key IN (?1, ?2, ?3)",
        [BACKUP_VERSION, BACKUP_CREATED, crate::standing::SETTING],
    )
    .map_err(|e| failed(e.to_string()))?;
    let runs = conn
        .query_row("SELECT count(*) FROM runs", [], |row| row.get(0))
        .map_err(|e| failed(e.to_string()))?;
    drop(conn);

    // Opening it here also applies the changes of newer versions, so a file
    // that this version cannot use is refused before anything is replaced.
    let db = SqliteDb::open(next).map_err(|e| failed(e.to_string()))?;
    let read = |e: crate::db::DbError| failed(e.to_string());
    let workflows = db.list_workflows().map_err(read)?.len();
    let schedules = db.list_schedules().map_err(read)?;
    let watchers = db.list_watchers().map_err(read)?;
    let automations = schedules.len() + watchers.len();
    let mut paused = 0;
    // Written as they are, without the checks of a save: a folder of another
    // system is not a full path here, and must not stop the whole restore.
    for before in schedules.iter().filter(|schedule| schedule.enabled) {
        let mut schedule = before.clone();
        schedule.enabled = false;
        if !db.record_schedule_check(before, &schedule).map_err(read)? {
            return Err(failed("a schedule could not be turned off".into()));
        }
        paused += 1;
    }
    for before in watchers.iter().filter(|watcher| watcher.enabled) {
        let mut watcher = before.clone();
        watcher.enabled = false;
        if !db.record_watcher_check(before, &watcher).map_err(read)? {
            return Err(failed("a watcher could not be turned off".into()));
        }
        paused += 1;
    }
    State::default().save(&db)?;
    // The sign-ins at websites on this computer can belong to other lists and accounts.
    db.set_setting(crate::web_export::OLD_SIGN_INS, "1")
        .map_err(read)?;
    // What was sent after this backup was made is not in it.
    db.set_setting(crate::actions::RESTORED, &chrono::Utc::now().to_rfc3339())
        .map_err(read)?;
    // An older version must not put this file in place.
    remember_version(&db, version);
    db.set_setting(crate::login_start::SHOW_WINDOW_ONCE, "1")
        .map_err(read)?;
    let body = if paused == 0 {
        "Your workflows, runs and settings are back.".to_string()
    } else {
        "Your workflows, runs and settings are back. Schedules and watchers are off, so that \
         two computers never do the same work. Turn on the ones you need in Automations."
            .to_string()
    };
    db.push_notification("update", "Your backup was restored", &body, None)
        .map_err(read)?;
    // Everything above must be in the one file that is put in place later.
    db.connection()
        .and_then(|conn| Ok(alone(&conn)?))
        .map_err(read)?;
    drop(db);
    on_disk(next).map_err(|e| failed(e.to_string()))?;
    Ok(BackupSummary {
        created_at,
        version: made_by,
        workflows,
        runs,
        automations,
    })
}

/// Use the prepared file at the next start.
pub fn confirm(db_path: &Path) -> Result<(), String> {
    let next = candidate(db_path);
    // Closed since `prepare`, so everything is in the main file.
    let [_, changes, _] = with_companions(&next);
    if !next.is_file() || changes.exists() {
        return Err("Choose the backup file again.".into());
    }
    std::fs::File::options()
        .write(true)
        .open(&next)
        .and_then(|file| file.set_modified(std::time::SystemTime::now()))
        .map_err(|e| format!("Could not prepare it: {e}"))?;
    std::fs::rename(&next, ready(db_path)).map_err(|e| format!("Could not prepare it: {e}"))
}

/// The person changed their mind.
pub fn discard(db_path: &Path) {
    remove(&candidate(db_path));
}

/// Whether the next start of the app replaces the database.
pub fn restore_waits(db_path: &Path) -> bool {
    ready(db_path).is_file()
}

/// Call before opening the database. Puts a confirmed restore in place, or
/// keeps a copy when another version of the app is about to change the
/// database. A problem never stops the start; it is returned for the log.
pub fn on_start(db_path: &Path, version: &str) -> Vec<String> {
    let mut notes = Vec::new();
    discard(db_path);
    let result = if restore_waits(db_path) {
        put_in_place(db_path, version).map_err(|e| format!("The backup was not restored: {e}"))
    } else {
        copy_before_update(db_path, version)
            .map_err(|e| format!("No copy was made before the update: {e}"))
    };
    if let Err(note) = result {
        notes.push(note);
    }
    for kind in [BEFORE_UPDATE, BEFORE_RESTORE] {
        prune(&folder(db_path), kind);
    }
    notes
}

/// Call before a command opens the database. Only the app replaces it, and it
/// is about to when a restore waits.
pub fn before_command(db_path: &Path, version: &str) -> Result<(), String> {
    if restore_waits(db_path) {
        return Err("Orchevia is about to restore a backup. Open the app first.".into());
    }
    if let Err(note) = copy_before_update(db_path, version) {
        eprintln!("No copy was made before the update: {note}");
    }
    prune(&folder(db_path), BEFORE_UPDATE);
    Ok(())
}

/// Call after opening the database.
pub fn remember_version(db: &SqliteDb, version: &str) {
    let known = db.get_setting(LAST_VERSION).ok().flatten();
    if known.as_deref() != Some(version) {
        // Versions before 1.3.1 added the sample workflow without a note. A
        // person who has no workflow now deleted it.
        if known.is_some() {
            let _ = db.sample_was_added();
        }
        let _ = db.set_setting(LAST_VERSION, version);
    }
}

fn automatic_copy(db_path: &Path, kind: &str) -> Result<PathBuf, String> {
    let folder = folder(db_path);
    std::fs::create_dir_all(&folder).map_err(|e| e.to_string())?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = std::fs::set_permissions(&folder, std::fs::Permissions::from_mode(0o700));
    }
    // Names sort by time. The suffix keeps two copies in one second apart.
    Ok(folder.join(format!(
        "{kind}{}-{}.db",
        chrono::Utc::now().format("%Y%m%d-%H%M%S"),
        &uuid::Uuid::new_v4().simple().to_string()[..6]
    )))
}

fn put_in_place(db_path: &Path, version: &str) -> Result<(), String> {
    let next = ready(db_path);
    let result = replace(db_path, &next, version);
    if result.is_err() {
        // Never tried again at a later start, when there is newer work.
        remove(&next);
    }
    result
}

fn replace(db_path: &Path, next: &Path, version: &str) -> Result<(), String> {
    if !db_path.exists() {
        // The last start stopped after everything else was moved away below.
        return std::fs::rename(next, db_path).map_err(|e| e.to_string());
    }
    let confirmed = next.metadata().and_then(|meta| meta.modified()).ok();
    if confirmed.is_none_or(|at| at.elapsed().is_ok_and(|age| age > CONFIRMED_FOR)) {
        return Err("Orchevia did not restart in time. Choose the backup again.".into());
    }
    // It was checked when it was chosen, but the disk may have failed since.
    let conn = Connection::open(next).map_err(|e| e.to_string())?;
    check(&conn)?;
    let prepared_by = setting(&conn, LAST_VERSION);
    drop(conn);
    if prepared_by.is_some_and(|by| crate::updates::is_newer(&by, version)) {
        return Err("A newer version of Orchevia prepared it. Update Orchevia first.".into());
    }
    set_aside(db_path, BEFORE_RESTORE, Some(next)).map(|_| ())
}

/// Move the database to the folder of the copies, and `next` into its place. All
/// of it or nothing. Returns where the old one is now.
fn set_aside(db_path: &Path, kind: &str, next: Option<&Path>) -> Result<PathBuf, String> {
    let old = automatic_copy(db_path, kind)?;
    let mut moved: Vec<(PathBuf, PathBuf)> = Vec::new();
    // The main file goes last. After a crash in between, no recent changes of the
    // old database lie next to the restored one, where they would be read into it.
    let files = with_companions(db_path)
        .into_iter()
        .zip(with_companions(&old))
        .rev();
    let result = match into_one_file(db_path) {
        // A damaged database cannot be tidied up, only set aside as it is.
        Ok(()) | Err(None) => files
            .filter(|(from, _)| from.exists())
            .try_for_each(|(from, to)| {
                std::fs::rename(&from, &to)?;
                moved.push((from, to));
                Ok(())
            })
            .and_then(|()| next.map_or(Ok(()), |next| std::fs::rename(next, db_path)))
            .map_err(|e: std::io::Error| e.to_string()),
        Err(Some(error)) => Err(error),
    };
    if result.is_err() {
        for (from, to) in moved {
            let _ = std::fs::rename(to, from);
        }
    }
    result.map(|()| old)
}

/// A copy that Orchevia made itself, for the person to choose from.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AutomaticCopy {
    /// The name of the file in [`folder`].
    pub name: String,
    pub made_at: chrono::DateTime<chrono::Utc>,
    /// Made before a restore, so it holds what the restore replaced. Else it was
    /// made before an update.
    pub before_restore: bool,
}

/// The copies that Orchevia made itself, the newest first.
pub fn automatic_copies(db_path: &Path) -> Vec<AutomaticCopy> {
    let Ok(entries) = std::fs::read_dir(folder(db_path)) else {
        return Vec::new();
    };
    let mut copies: Vec<AutomaticCopy> = entries
        .flatten()
        .filter_map(|entry| {
            let name = entry.file_name().into_string().ok()?;
            let kind = [BEFORE_UPDATE, BEFORE_RESTORE]
                .into_iter()
                .find(|kind| automatic_name(&name, kind))?;
            let stamp = name.get(kind.len()..kind.len() + 15)?;
            let made_at = chrono::NaiveDateTime::parse_from_str(stamp, "%Y%m%d-%H%M%S").ok()?;
            Some(AutomaticCopy {
                made_at: made_at.and_utc(),
                before_restore: kind == BEFORE_RESTORE,
                name,
            })
        })
        .collect();
    copies.sort_by(|a, b| b.made_at.cmp(&a.made_at).then_with(|| b.name.cmp(&a.name)));
    copies
}

/// [`prepare`] for one of [`automatic_copies`].
pub fn prepare_automatic(
    db_path: &Path,
    name: &str,
    version: &str,
) -> Result<BackupSummary, String> {
    if !automatic_copies(db_path)
        .iter()
        .any(|copy| copy.name == name)
    {
        return Err("This copy is not there any more. Choose another one.".into());
    }
    prepare(db_path, &folder(db_path).join(name), version)
}

/// Set a database that cannot be opened aside, so that the next start makes a new
/// one. Returns where it is now. It is never removed automatically.
pub fn start_empty(db_path: &Path) -> Result<PathBuf, String> {
    discard(db_path);
    set_aside(db_path, DAMAGED, None)
        .map_err(|e| format!("The file could not be set aside, so nothing changed: {e}"))
}

/// Bring the recent changes into the main file, so that one rename moves
/// everything. `None` when the file is damaged.
fn into_one_file(db_path: &Path) -> Result<(), Option<String>> {
    let failed = |e: rusqlite::Error| match e.sqlite_error_code() {
        Some(rusqlite::ErrorCode::DatabaseCorrupt | rusqlite::ErrorCode::NotADatabase) => None,
        _ => Some(e.to_string()),
    };
    let conn = Connection::open(db_path).map_err(failed)?;
    conn.busy_timeout(std::time::Duration::from_secs(5))
        .map_err(failed)?;
    alone(&conn).map_err(failed)?;
    conn.close().map_err(|(_, e)| failed(e))
}

/// Fails while another program uses the database, or without room on the disk.
fn alone(conn: &Connection) -> rusqlite::Result<()> {
    let mode: String = conn.query_row("PRAGMA journal_mode = DELETE", [], |row| row.get(0))?;
    if mode.eq_ignore_ascii_case("delete") {
        Ok(())
    } else {
        Err(rusqlite::Error::SqliteFailure(
            rusqlite::ffi::Error::new(rusqlite::ffi::SQLITE_BUSY),
            Some("The database is in use.".into()),
        ))
    }
}

fn copy_before_update(db_path: &Path, version: &str) -> Result<(), String> {
    if !db_path.is_file() {
        return Ok(());
    }
    let conn = Connection::open(db_path).map_err(|e| e.to_string())?;
    let has_work = conn
        .query_row("SELECT EXISTS(SELECT 1 FROM workflows)", [], |row| {
            row.get::<_, bool>(0)
        })
        .unwrap_or(false);
    let previous = setting(&conn, LAST_VERSION);
    drop(conn);
    if !has_work || previous.as_deref() == Some(version) {
        return Ok(());
    }
    let target = automatic_copy(db_path, BEFORE_UPDATE)?;
    // Versions before 1.1.0 did not record theirs.
    let result = write_backup(db_path, &target, previous.as_deref().unwrap_or(""), false);
    if result.is_err() {
        remove(&target);
    }
    result
}

/// Exactly the names [`automatic_copy`] gives: a file someone saved in the same
/// folder is never removed.
fn automatic_name(name: &str, kind: &str) -> bool {
    let Some(rest) = name
        .strip_prefix(kind)
        .and_then(|rest| rest.strip_suffix(".db"))
    else {
        return false;
    };
    let parts: Vec<&str> = rest.split('-').collect();
    let [day, time, end] = parts.as_slice() else {
        return false;
    };
    let digits = |text: &str, len| text.len() == len && text.bytes().all(|b| b.is_ascii_digit());
    digits(day, 8)
        && digits(time, 6)
        && end.len() == 6
        && end.bytes().all(|b| b.is_ascii_hexdigit())
}

fn prune(folder: &Path, kind: &str) {
    let Ok(entries) = std::fs::read_dir(folder) else {
        return;
    };
    let mut copies: Vec<PathBuf> = entries
        .flatten()
        .map(|entry| entry.path())
        .filter(|path| {
            path.file_name()
                .and_then(|name| name.to_str())
                .is_some_and(|name| automatic_name(name, kind))
        })
        .collect();
    copies.sort();
    let extra = copies.len().saturating_sub(KEEP);
    for path in &copies[..extra] {
        remove(path);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::workflow::sample_workflow;

    const VERSION: &str = "1.1.0";

    fn workspace(dir: &Path, name: &str) -> (PathBuf, SqliteDb) {
        let path = dir.join("orchevia.db");
        std::fs::create_dir_all(dir).unwrap();
        let db = SqliteDb::open(&path).unwrap();
        let mut workflow = sample_workflow();
        workflow.name = name.into();
        db.upsert_workflow(&workflow).unwrap();
        (path, db)
    }

    fn names(db: &SqliteDb) -> Vec<String> {
        let all = db.list_workflows().unwrap();
        all.into_iter().map(|w| w.name).collect()
    }

    fn copies(db_path: &Path, kind: &str) -> usize {
        std::fs::read_dir(folder(db_path)).map_or(0, |entries| {
            entries
                .flatten()
                .filter(|e| e.file_name().to_string_lossy().starts_with(kind))
                .count()
        })
    }

    fn schedule(db: &SqliteDb) {
        let workflow = db.list_workflows().unwrap().remove(0);
        let schedule = serde_json::from_value(serde_json::json!({
            "id": "s1", "name": "Nightly", "workflowId": workflow.id,
            "kind": {"kind": "interval", "everySecs": 1800}, "enabled": true,
            "timezone": "UTC", "createdAt": "2026-01-01T00:00:00Z",
            "updatedAt": "2026-01-01T00:00:00Z",
        }))
        .unwrap();
        db.upsert_schedule(&schedule).unwrap();
    }

    #[test]
    fn a_backup_holds_the_earlier_versions_of_each_workflow() {
        let dir = tempfile::tempdir().unwrap();
        let (path, db) = workspace(&dir.path().join("a"), "First");
        let mut workflow = db.list_workflows().unwrap().remove(0).definition;
        workflow.name = "Second".into();
        db.upsert_workflow(&workflow).unwrap();
        let file = dir.path().join("My backup.orchevia-backup");
        save(&path, &file, VERSION).unwrap();
        let (other, open) = workspace(&dir.path().join("b"), "Theirs");
        prepare(&other, &file, VERSION).unwrap();
        drop(open);
        let restored = SqliteDb::open(&candidate(&other)).unwrap();
        assert_eq!(names(&restored), ["Second"]);
        let kept = restored.list_workflow_versions(&workflow.id).unwrap();
        assert_eq!(kept.len(), 1);
        let version = restored.get_workflow_version(&workflow.id, kept[0].id);
        assert_eq!(version.unwrap().unwrap().definition.name, "First");
    }

    #[test]
    fn a_backup_holds_the_assistants_and_what_they_know() {
        let dir = tempfile::tempdir().unwrap();
        let (path, db) = workspace(&dir.path().join("a"), "Arrivals");
        let workflow = db.list_workflows().unwrap().remove(0).id;
        let now = "2026-12-01T08:00:00Z";
        let rows = format!(
            "INSERT INTO assistants VALUES ('front-desk', '{{\"extra\":\"Dogs may stay.\"}}', '{now}', '{now}');
             INSERT INTO assistant_jobs (assistant, job, workflow_id, created_at)
               VALUES ('front-desk', 'arrivals', '{workflow}', '{now}');
             INSERT INTO business_knowledge VALUES (1, '{{\"about\":\"We are Harbor House.\"}}', '{now}');"
        );
        db.connection().unwrap().execute_batch(&rows).unwrap();
        schedule(&db);
        let file = dir.path().join("My backup.orchevia-backup");
        save(&path, &file, VERSION).unwrap();
        let (other, open) = workspace(&dir.path().join("b"), "Theirs");
        prepare(&other, &file, VERSION).unwrap();
        drop(open);
        let restored = SqliteDb::open(&candidate(&other)).unwrap();
        let all = crate::assistants::list(&restored).unwrap();
        assert_eq!(all.business.about, "We are Harbor House.");
        assert_eq!(all.list[0].extra, "Dogs may stay.");
        assert_eq!(all.list[0].jobs[0].workflow_id, workflow);
        // Nothing repeats until the person turns it on.
        assert_eq!(
            all.list[0].jobs[0].state,
            crate::assistants::JobState::Paused
        );
    }

    #[test]
    fn a_backup_comes_back_on_another_computer() {
        let dir = tempfile::tempdir().unwrap();
        let (path, db) = workspace(&dir.path().join("a"), "Mine");
        schedule(&db);
        db.connection()
            .unwrap()
            .execute_batch(
                "CREATE TABLE IF NOT EXISTS paired_workspace(singleton INTEGER, state TEXT);
                 INSERT INTO paired_workspace VALUES(1, 'identity-of-this-computer');
                 INSERT INTO shared_reports VALUES('id', 'key-of-a-report-link', 'run', 'T', 'pc', 1, 2);
                 INSERT INTO browser_activity (at, browser, name, action, detail, ok)
                 VALUES (1, 'phone', 'the-name-of-my-phone', 'approve_run', '', 1);",
            )
            .unwrap();
        // The app keeps the database open, with changes outside the main file.
        let shared = crate::private_file::tests::open_folder();
        let file = shared.path().join("My backup.orchevia-backup");
        std::fs::write(&file, "an older backup").unwrap();
        save(&path, &file, VERSION).unwrap();
        let bytes = std::fs::read(&file).unwrap();
        for secret in [
            &b"identity-of-this-computer"[..],
            b"key-of-a-report-link",
            b"the-name-of-my-phone",
        ] {
            assert!(!bytes.windows(secret.len()).any(|part| part == secret));
        }
        crate::private_file::tests::assert_private(&file);

        let (other, open) = workspace(&dir.path().join("b"), "Theirs");
        let summary = prepare(&other, &file, VERSION).unwrap();
        assert_eq!(summary.version.as_deref(), Some(VERSION));
        assert!(summary.created_at.is_some());
        assert_eq!((summary.workflows, summary.automations), (1, 1));
        assert_eq!(names(&open), ["Theirs"]);
        confirm(&other).unwrap();
        drop(open);
        assert!(on_start(&other, VERSION).is_empty());

        let restored = SqliteDb::open(&other).unwrap();
        assert_eq!(names(&restored), ["Mine"]);
        assert!(!restored.list_schedules().unwrap()[0].enabled);
        assert!(State::device_id_for_cleanup(&restored).is_none());
        assert_eq!(restored.get_setting(BACKUP_VERSION).unwrap(), None);
        let inbox = restored.list_notifications(10, false).unwrap();
        assert!(inbox[0].body.contains("Turn on the ones you need"));
        drop(restored);

        // The replaced one is kept, and can come back the same way.
        assert_eq!(copies(&other, BEFORE_RESTORE), 1);
        let kept = std::fs::read_dir(folder(&other)).unwrap().next().unwrap();
        prepare(&other, &kept.unwrap().path(), VERSION).unwrap();
        confirm(&other).unwrap();
        assert!(on_start(&other, VERSION).is_empty());
        assert_eq!(names(&SqliteDb::open(&other).unwrap()), ["Theirs"]);
    }

    #[test]
    fn a_folder_watcher_of_another_system_does_not_stop_a_restore() {
        let dir = tempfile::tempdir().unwrap();
        let (path, db) = workspace(&dir.path().join("a"), "Mine");
        // Absolute on neither system, like the other one's folders are here.
        let elsewhere = if cfg!(windows) {
            "/home/me/inbox"
        } else {
            "C:/Users/me/inbox"
        };
        db.connection()
            .unwrap()
            .execute(
                "INSERT INTO watchers VALUES ('w', 'New files', ?1, '', '')",
                [serde_json::json!({
                    "id": "w", "name": "New files", "workflowId": "wf-1",
                    "kind": "folderChanged", "repoDir": elsewhere, "enabled": true,
                    "checkIntervalSecs": 300,
                })
                .to_string()],
            )
            .unwrap();
        assert!(!db.list_watchers().unwrap()[0].validate().is_empty());
        let file = dir.path().join("mine.orchevia-backup");
        save(&path, &file, VERSION).unwrap();

        let (other, open) = workspace(&dir.path().join("b"), "Theirs");
        assert_eq!(prepare(&other, &file, VERSION).unwrap().automations, 1);
        confirm(&other).unwrap();
        drop(open);
        assert!(on_start(&other, VERSION).is_empty());
        let restored = SqliteDb::open(&other).unwrap();
        assert_eq!(names(&restored), ["Mine"]);
        let watcher = &restored.list_watchers().unwrap()[0];
        assert!(!watcher.enabled);
        assert_eq!(watcher.repo_dir, elsewhere);
    }

    #[test]
    fn a_restored_backup_uses_no_sign_in_of_before() {
        let dir = tempfile::tempdir().unwrap();
        let (path, db) = workspace(&dir.path().join("a"), "Orders");
        assert_eq!(db.old_website_sign_ins(), Ok(false));
        let backup = dir.path().join("My backup.orchevia-backup");
        save(&path, &backup, VERSION).unwrap();
        drop(db);
        prepare(&path, &backup, VERSION).unwrap();
        confirm(&path).unwrap();
        assert!(on_start(&path, VERSION).is_empty());
        // The export of the backup has the id of the one that is signed in now.
        let db = SqliteDb::open(&path).unwrap();
        assert_eq!(db.old_website_sign_ins(), Ok(true));
        db.forgot_old_website_sign_ins().unwrap();
        assert_eq!(db.old_website_sign_ins(), Ok(false));
    }

    #[test]
    fn a_restored_file_starts_nothing_and_trusts_no_file() {
        use crate::run_requests::{RunRequest, RunTarget};
        let dir = tempfile::tempdir().unwrap();
        // Not a backup that Orchevia wrote: a database as it is.
        let (file, db) = workspace(&dir.path().join("a"), "Mine");
        let request = RunRequest {
            target: RunTarget::File {
                path: "/x.json".into(),
                text: "{}".into(),
                code: String::new(),
            },
            inputs: Default::default(),
            started_by: None,
        };
        db.ask_for_run(&request, CONFIRMED_FOR).unwrap();
        let approve = "INSERT INTO approved_files VALUES ('key', '2026-01-01')";
        db.connection().unwrap().execute_batch(approve).unwrap();
        drop(db);
        let (other, open) = workspace(&dir.path().join("b"), "Theirs");
        prepare(&other, &file, VERSION).unwrap();
        confirm(&other).unwrap();
        drop(open);
        assert!(on_start(&other, VERSION).is_empty());
        let restored = SqliteDb::open(&other).unwrap();
        assert_eq!(names(&restored), ["Mine"]);
        assert!(restored.take_run_request().unwrap().is_none());
        let count = "SELECT count(*) FROM approved_files";
        let conn = restored.connection().unwrap();
        let trusted: i64 = conn.query_row(count, [], |row| row.get(0)).unwrap();
        assert_eq!(trusted, 0);
    }

    #[test]
    fn a_changed_mind_or_a_wrong_file_changes_nothing() {
        let dir = tempfile::tempdir().unwrap();
        let (path, db) = workspace(&dir.path().join("a"), "Mine");
        let file = dir.path().join("backup");
        assert!(prepare(&path, &file, VERSION)
            .unwrap_err()
            .contains("Choose"));
        std::fs::write(&file, "not a database").unwrap();
        assert!(prepare(&path, &file, VERSION)
            .unwrap_err()
            .contains("not an"));
        let other = Connection::open(dir.path().join("other.db")).unwrap();
        other.execute_batch("CREATE TABLE notes(a)").unwrap();
        assert!(prepare(&path, &dir.path().join("other.db"), VERSION)
            .unwrap_err()
            .contains("not an"));
        std::fs::remove_file(&file).unwrap();

        save(&path, &file, "1.2.0").unwrap();
        assert!(prepare(&path, &file, VERSION)
            .unwrap_err()
            .contains("Update Orchevia first"));
        let conn = Connection::open(&file).unwrap();
        conn.execute_batch(
            "CREATE TRIGGER t AFTER INSERT ON runs BEGIN DELETE FROM workflows; END",
        )
        .unwrap();
        drop(conn);
        assert!(prepare(&path, &file, "1.2.0").is_err());
        std::fs::remove_file(&file).unwrap();

        assert!(confirm(&path).is_err());
        save(&path, &file, VERSION).unwrap();
        prepare(&path, &file, VERSION).unwrap();
        discard(&path);
        assert!(confirm(&path).is_err());
        // Left behind by a crash: not used either.
        prepare(&path, &file, VERSION).unwrap();
        remember_version(&db, VERSION);
        drop(db);
        assert!(on_start(&path, VERSION).is_empty());
        assert!(!candidate(&path).exists());
        assert_eq!(names(&SqliteDb::open(&path).unwrap()), ["Mine"]);
        assert_eq!(copies(&path, BEFORE_RESTORE), 0);
    }

    #[test]
    fn a_failed_save_keeps_the_older_backup() {
        let dir = tempfile::tempdir().unwrap();
        let (path, _db) = workspace(&dir.path().join("a"), "Mine");
        let own = path.with_file_name("orchevia.db");
        assert!(save(&path, &own, VERSION).unwrap_err().contains("another"));
        let file = dir.path().join("backup");
        std::fs::write(&file, "older").unwrap();
        assert!(save(&dir.path().join("none.db"), &file, VERSION).is_err());
        assert_eq!(std::fs::read_to_string(&file).unwrap(), "older");
        let left = std::fs::read_dir(dir.path()).unwrap().count();
        assert_eq!(left, 2, "no partial file stays");
    }

    #[test]
    fn keeps_the_last_two_copies_from_before_an_update() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("orchevia.db");
        // A first start has nothing to copy.
        assert!(on_start(&path, VERSION).is_empty());
        assert_eq!(copies(&path, BEFORE_UPDATE), 0);
        let (_, db) = workspace(dir.path(), "Mine");
        drop(db);
        for (version, expected) in [("1.1.0", 1), ("1.1.0", 1), ("1.2.0", 2), ("1.3.0", 2)] {
            assert!(on_start(&path, version).is_empty());
            let db = SqliteDb::open(&path).unwrap();
            remember_version(&db, version);
            assert_eq!(copies(&path, BEFORE_UPDATE), expected, "{version}");
        }
        assert_eq!(names(&SqliteDb::open(&path).unwrap()), ["Mine"]);
    }

    /// Two workspaces with a confirmed restore of "Mine" over "Theirs".
    fn confirmed(dir: &Path) -> (PathBuf, SqliteDb) {
        let (path, _db) = workspace(&dir.join("a"), "Mine");
        let file = dir.join("backup");
        save(&path, &file, VERSION).unwrap();
        let (other, open) = workspace(&dir.join("b"), "Theirs");
        prepare(&other, &file, VERSION).unwrap();
        let [_, changes, _] = with_companions(&candidate(&other));
        assert!(!changes.exists(), "everything is in the one file");
        confirm(&other).unwrap();
        (other, open)
    }

    #[test]
    fn a_restore_waits_for_no_other_program_and_is_never_tried_later() {
        let dir = tempfile::tempdir().unwrap();
        let (path, open) = confirmed(dir.path());
        // Something still reads the database when the app starts again.
        let reader = open.connection().unwrap();
        reader
            .execute_batch("BEGIN; SELECT * FROM workflows")
            .unwrap();
        let notes = on_start(&path, VERSION);
        assert_eq!(notes.len(), 1, "{notes:?}");
        reader.execute_batch("COMMIT").unwrap();
        drop(reader);
        assert_eq!(names(&open), ["Theirs"]);
        drop(open);
        assert!(!ready(&path).exists());
        assert!(on_start(&path, VERSION).is_empty());
        assert_eq!(names(&SqliteDb::open(&path).unwrap()), ["Theirs"]);
    }

    #[test]
    fn a_restore_belongs_to_the_restart_that_follows() {
        let dir = tempfile::tempdir().unwrap();
        let (path, open) = confirmed(dir.path());
        drop(open);
        let hours_ago = std::time::SystemTime::now() - 2 * CONFIRMED_FOR;
        let file = std::fs::File::options()
            .write(true)
            .open(ready(&path))
            .unwrap();
        file.set_modified(hours_ago).unwrap();
        drop(file);
        let notes = on_start(&path, VERSION);
        assert!(notes[0].contains("Choose the backup again"), "{notes:?}");
        assert!(!ready(&path).exists());
        assert_eq!(names(&SqliteDb::open(&path).unwrap()), ["Theirs"]);

        // An older version does not know what the newer one prepared.
        let dir = tempfile::tempdir().unwrap();
        let (path, open) = confirmed(dir.path());
        drop(open);
        let notes = on_start(&path, "1.0.9");
        assert!(notes[0].contains("Update Orchevia first"), "{notes:?}");
        assert_eq!(names(&SqliteDb::open(&path).unwrap()), ["Theirs"]);
    }

    #[test]
    fn a_damaged_database_is_set_aside_with_its_recent_changes() {
        let dir = tempfile::tempdir().unwrap();
        let (path, open) = confirmed(dir.path());
        drop(open);
        let [_, changes, _] = with_companions(&path);
        std::fs::write(&path, "damaged beyond repair").unwrap();
        std::fs::write(&changes, "recent changes").unwrap();
        assert!(on_start(&path, VERSION).is_empty());
        // Left here, they would be read into the restored database.
        assert!(!changes.exists());
        assert_eq!(copies(&path, BEFORE_RESTORE), 1);
        assert_eq!(names(&SqliteDb::open(&path).unwrap()), ["Mine"]);
    }

    #[test]
    fn a_file_damaged_after_the_choice_does_not_replace_the_data() {
        use std::io::{Seek, SeekFrom, Write};
        for (at, bytes) in [(0, &b"not a database"[..]), (100, &b"broken"[..])] {
            let dir = tempfile::tempdir().unwrap();
            let (path, open) = confirmed(dir.path());
            drop(open);
            let mut file = std::fs::File::options()
                .write(true)
                .open(ready(&path))
                .unwrap();
            file.seek(SeekFrom::Start(at)).unwrap();
            file.write_all(bytes).unwrap();
            drop(file);
            let notes = on_start(&path, VERSION);
            assert_eq!(notes.len(), 1, "{notes:?}");
            assert!(!ready(&path).exists());
            assert_eq!(names(&SqliteDb::open(&path).unwrap()), ["Theirs"]);
        }
    }

    #[test]
    fn only_automatic_copies_are_removed() {
        let dir = tempfile::tempdir().unwrap();
        for name in [
            "before-update-20261201-101010-0a1b2c.db",
            "before-update-20261202-101010-0a1b2c.db",
            "before-update-20261203-101010-0a1b2c.db",
            "before-update-mine.db",
            "before-update-20261201-101010-0a1b2c copy.db",
            "before-update-20261201-keep.db",
        ] {
            std::fs::write(dir.path().join(name), "x").unwrap();
        }
        prune(dir.path(), BEFORE_UPDATE);
        let mut left: Vec<String> = std::fs::read_dir(dir.path())
            .unwrap()
            .map(|e| e.unwrap().file_name().into_string().unwrap())
            .collect();
        left.sort();
        assert_eq!(left.len(), 5, "{left:?}");
        assert!(!left.contains(&"before-update-20261201-101010-0a1b2c.db".to_string()));
    }
}
