//! Which process works on a run.
//!
//! The app and `orchevia run` can use one database at the same time. Each of
//! them has a token and locks its own file in the `locks` folder beside the
//! database until it ends. A run stores the token of the process that executes
//! it. The operating system frees a lock when its process ends, also after a
//! crash or a kill, so nothing here can go stale: a run whose lock is held is
//! alive and belongs to that process alone, and a run whose lock is free has
//! stopped for good.

use std::fs::File;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::{Duration, Instant};

use crate::db::{DbResult, SqliteDb};

/// Held by the open app. A command that finds it asks the app to do the work.
const APP_LOCK: &str = "app.lock";
/// Held for a moment by whoever opens the database or starts a run.
const TURN_LOCK: &str = "turn.lock";
const APP: &str = "app-";
const COMMAND: &str = "command-";
const POLL: Duration = Duration::from_millis(50);
/// A copy of a large database before an update takes a while.
const TURN_WAIT: Duration = Duration::from_secs(60);
/// Another start takes a moment, and a command waits for its answer.
const START_WAIT: Duration = Duration::from_secs(if cfg!(test) { 2 } else { 20 });

#[derive(Debug, thiserror::Error)]
pub enum LockError {
    #[error("Orchevia is already open for this person in another session.")]
    AppOpen,
    /// Some network folders have no locks.
    #[error("Orchevia cannot lock files in {0}: {1}")]
    Unavailable(String, std::io::Error),
}

/// Whether the lock was free. It ends with `file`, or with the process.
#[cfg(unix)]
fn try_lock(file: &File, exclusive: bool) -> std::io::Result<bool> {
    use std::os::fd::AsRawFd;
    let kind = if exclusive {
        libc::LOCK_EX
    } else {
        libc::LOCK_SH
    };
    loop {
        // SAFETY: `flock` takes two integers, and `file` keeps the descriptor
        // open during the call.
        if unsafe { libc::flock(file.as_raw_fd(), kind | libc::LOCK_NB) } == 0 {
            return Ok(true);
        }
        let error = std::io::Error::last_os_error();
        match error.kind() {
            std::io::ErrorKind::WouldBlock => return Ok(false),
            std::io::ErrorKind::Interrupted => {}
            _ => return Err(error),
        }
    }
}

#[cfg(windows)]
fn try_lock(file: &File, exclusive: bool) -> std::io::Result<bool> {
    use std::os::windows::io::AsRawHandle;
    use windows_sys::Win32::Foundation::{ERROR_IO_PENDING, ERROR_LOCK_VIOLATION};
    use windows_sys::Win32::Storage::FileSystem::{
        LockFileEx, LOCKFILE_EXCLUSIVE_LOCK, LOCKFILE_FAIL_IMMEDIATELY,
    };
    let kind = if exclusive {
        LOCKFILE_EXCLUSIVE_LOCK
    } else {
        0
    };
    let mut start = windows_sys::Win32::System::IO::OVERLAPPED::default();
    // SAFETY: `file` keeps the handle open during the call, and `start` (the
    // beginning of the file, no event) lives as long. The handle is synchronous,
    // so the call is over when it returns.
    let locked = unsafe {
        LockFileEx(
            file.as_raw_handle(),
            kind | LOCKFILE_FAIL_IMMEDIATELY,
            0,
            1,
            0,
            &mut start,
        )
    };
    if locked != 0 {
        return Ok(true);
    }
    let error = std::io::Error::last_os_error();
    let busy = [ERROR_LOCK_VIOLATION, ERROR_IO_PENDING];
    if busy
        .iter()
        .any(|code| error.raw_os_error() == Some(*code as i32))
    {
        Ok(false)
    } else {
        Err(error)
    }
}

#[cfg(not(any(unix, windows)))]
fn try_lock(_file: &File, _exclusive: bool) -> std::io::Result<bool> {
    Err(std::io::ErrorKind::Unsupported.into())
}

fn open_private(path: &Path) -> std::io::Result<File> {
    let mut options = std::fs::OpenOptions::new();
    options.read(true).write(true).create(true).truncate(false);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    crate::paths::open_itself(&mut options, path)
}

/// Wait until `path` can be locked. `None` after `wait`.
pub(crate) fn lock_within(path: &Path, wait: Duration) -> std::io::Result<Option<File>> {
    wait_for(path, wait, true)
}

/// The same for a lock that several can have, while nobody has it alone.
pub(crate) fn share_within(path: &Path, wait: Duration) -> std::io::Result<Option<File>> {
    wait_for(path, wait, false)
}

fn wait_for(path: &Path, wait: Duration, alone: bool) -> std::io::Result<Option<File>> {
    let file = open_private(path)?;
    let deadline = Instant::now() + wait;
    while !try_lock(&file, alone)? {
        if Instant::now() >= deadline {
            return Ok(None);
        }
        std::thread::sleep(POLL);
    }
    Ok(Some(file))
}

fn folder(db_path: &Path) -> PathBuf {
    db_path.with_file_name("locks")
}

/// Whether the app has this database open. Versions before 1.1.0 hold no lock
/// and are not seen.
pub fn app_is_open(db_path: &Path) -> bool {
    // Shared, so that two checks at once never see each other.
    File::open(folder(db_path).join(APP_LOCK))
        .and_then(|file| try_lock(&file, false))
        .is_ok_and(|free| !free)
}

/// This process, for as long as the value lives.
#[derive(Debug)]
pub struct Process {
    folder: PathBuf,
    token: String,
    _presence: File,
    _app: Option<File>,
}

impl Process {
    /// The app. A copy that is restarting may need a moment to end.
    pub fn app(db_path: &Path, wait: Duration) -> Result<Self, LockError> {
        let folder = folder(db_path);
        let failed = |e| LockError::Unavailable(folder.display().to_string(), e);
        prepare(&folder).map_err(failed)?;
        let app = lock_within(&folder.join(APP_LOCK), wait)
            .map_err(failed)?
            .ok_or(LockError::AppOpen)?;
        Self::enter(folder, APP, Some(app))
    }

    /// A command in a terminal.
    pub fn command(db_path: &Path) -> Result<Self, LockError> {
        let folder = folder(db_path);
        prepare(&folder).map_err(|e| LockError::Unavailable(folder.display().to_string(), e))?;
        Self::enter(folder, COMMAND, None)
    }

    fn enter(folder: PathBuf, kind: &str, app: Option<File>) -> Result<Self, LockError> {
        let token = format!("{kind}{}", uuid::Uuid::new_v4().simple());
        // Locked before it gets its name: whoever sees the file sees the lock.
        let unnamed = folder.join(format!("{token}.new"));
        let presence = open_private(&unnamed).and_then(|file| {
            if !try_lock(&file, true)? {
                return Err(std::io::ErrorKind::WouldBlock.into());
            }
            std::fs::rename(&unnamed, folder.join(format!("{token}.lock")))?;
            Ok(file)
        });
        match presence {
            Ok(presence) => {
                let process = Self {
                    folder,
                    token,
                    _presence: presence,
                    _app: app,
                };
                process.clear_ended();
                Ok(process)
            }
            Err(e) => {
                let _ = std::fs::remove_file(&unnamed);
                Err(LockError::Unavailable(folder.display().to_string(), e))
            }
        }
    }

    pub fn token(&self) -> &str {
        &self.token
    }

    pub fn is_command(&self) -> bool {
        self.token.starts_with(COMMAND)
    }

    /// Whether the process with this token still runs. When that cannot be
    /// told, it counts as running: its work is never taken away on a guess.
    pub fn is_alive(&self, token: &str) -> bool {
        if token == self.token {
            return true;
        }
        if !token.chars().all(|c| c.is_ascii_alphanumeric() || c == '-') {
            return false;
        }
        match File::open(self.folder.join(format!("{token}.lock"))) {
            Ok(file) => !try_lock(&file, false).unwrap_or(false),
            Err(e) => e.kind() != std::io::ErrorKind::NotFound,
        }
    }

    fn others(&self) -> Vec<String> {
        std::fs::read_dir(&self.folder)
            .into_iter()
            .flatten()
            .flatten()
            .filter_map(|entry| {
                let name = entry.file_name().into_string().ok()?;
                let token = name.strip_suffix(".lock")?;
                (token.starts_with(APP) || token.starts_with(COMMAND)).then(|| token.to_string())
            })
            .filter(|token| *token != self.token)
            .collect()
    }

    /// Remove the files of processes that ended without doing it themselves.
    fn clear_ended(&self) {
        for token in self.others() {
            if !self.is_alive(&token) {
                let _ = std::fs::remove_file(self.folder.join(format!("{token}.lock")));
            }
        }
    }

    /// Wait until no command uses the database, before it is replaced.
    pub fn wait_for_commands(&self, wait: Duration) -> bool {
        let deadline = Instant::now() + wait;
        while self
            .others()
            .iter()
            .any(|token| token.starts_with(COMMAND) && self.is_alive(token))
        {
            if Instant::now() >= deadline {
                return false;
            }
            std::thread::sleep(POLL);
        }
        true
    }

    /// Only one process at a time holds the turn. Without it after a long
    /// wait, opening the database goes on: SQLite refuses what conflicts.
    fn turn_to_open(&self) -> Option<File> {
        lock_within(&self.folder.join(TURN_LOCK), TURN_WAIT)
            .ok()
            .flatten()
    }

    /// The right to summarize a memory, until the file is dropped. `None` while
    /// another process does it. The file on disk stays: without it, two
    /// processes could hold two files with one name.
    pub fn turn_to_summarize(&self, memory_id: &str) -> Option<File> {
        let id: String = memory_id
            .chars()
            .filter(|c| c.is_ascii_alphanumeric() || *c == '-')
            .collect();
        lock_within(&self.folder.join(format!("memory-{id}.lock")), POLL)
            .ok()
            .flatten()
    }

    /// The turn to start a run. Nothing else keeps two runs of two processes
    /// out of one folder, so there is no start without it.
    pub fn turn_to_start(&self) -> Option<File> {
        lock_within(&self.folder.join(TURN_LOCK), START_WAIT).unwrap_or_else(|e| {
            eprintln!("[orchevia] {}: {e}", self.folder.join(TURN_LOCK).display());
            None
        })
    }
}

impl Drop for Process {
    fn drop(&mut self) {
        let _ = std::fs::remove_file(self.folder.join(format!("{}.lock", self.token)));
    }
}

fn prepare(folder: &Path) -> std::io::Result<()> {
    std::fs::create_dir_all(folder)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(folder, std::fs::Permissions::from_mode(0o700))?;
    }
    Ok(())
}

/// Open the database for the app. First a backup the person chose to restore is
/// put in place, or a copy is made in case this version changes the file.
/// Commands get `wait` to end before a restore; one that works longer must not
/// lose the file underneath, so the restore then waits for the next start.
pub fn open_for_app(
    db_path: &Path,
    process: Option<Arc<Process>>,
    version: &str,
    wait: Duration,
) -> DbResult<(SqliteDb, Vec<String>)> {
    let in_use = crate::backup::restore_waits(db_path)
        && process
            .as_ref()
            .is_some_and(|process| !process.wait_for_commands(wait));
    // The first start of a new version changes tables: one process at a time.
    let turn = process.as_deref().and_then(Process::turn_to_open);
    let notes = if in_use {
        vec![
            "The backup was not restored yet, because a command still works with your data. Restart Orchevia within an hour of your choice, or choose the backup again."
                .into(),
        ]
    } else {
        crate::backup::on_start(db_path, version)
    };
    let mut db = SqliteDb::open(db_path)?;
    crate::backup::remember_version(&db, version);
    // With the turn, no command can open the file in the meantime.
    let alone = |process: &Arc<Process>| process.others().iter().all(|one| !process.is_alive(one));
    if turn.is_some() && process.as_ref().is_some_and(alone) {
        if let Err(e) = db.give_back_space() {
            eprintln!("[orchevia] could not make the database file smaller: {e}");
        }
    }
    drop(turn);
    if let Some(process) = process {
        db.set_process(process);
    }
    close_runs(&db, true);
    Ok((db, notes))
}

/// Open the database for a command. The error is for the person.
pub fn open_for_command(db_path: &Path, version: &str) -> Result<SqliteDb, String> {
    let process = Process::command(db_path).map_err(|e| e.to_string())?;
    let turn = process.turn_to_open();
    crate::backup::before_command(db_path, version)?;
    let mut db = SqliteDb::open(db_path)
        .map_err(|e| format!("Could not open {}: {e}", db_path.display()))?;
    crate::backup::remember_version(&db, version);
    drop(turn);
    db.set_process(Arc::new(process));
    Ok(db)
}

/// Mark runs failed whose process ended before they did, so that history stays
/// truthful. They still add their notes to the memory they continued. Safe at
/// any time, from any process.
pub fn close_stopped_runs(db: &SqliteDb) {
    close_runs(db, false);
}

/// `unowned` also closes the runs of versions before 1.1.0. Only the start of
/// the app may do that: at that moment no older app can be working on them.
fn close_runs(db: &SqliteDb, unowned: bool) {
    let closed = db.close_runs_without_process(|owner| match (owner, db.process()) {
        (Some(owner), Some(process)) => process.is_alive(owner),
        // Without its own lock, this process cannot tell whether the owner
        // still runs.
        (Some(_), None) => true,
        (None, _) => !unowned,
    });
    if unowned {
        let _ = db.close_orphaned_runs();
    }
    let closed = closed.unwrap_or_else(|e| {
        eprintln!("[orchevia] could not look for stopped runs: {e}");
        Vec::new()
    });
    for run_id in closed {
        let _ = crate::run_memory::record_interrupted_run(db, &run_id);
    }
    let _ = db.close_trials();
    crate::notify::send_waiting(db);
}

/// What the Inbox says about a run that is cut short, and the name of its
/// workflow. What a watcher found is known from the start of its run on, so
/// nothing else would tell that nobody finished it.
pub(crate) fn cut_short(
    db: &SqliteDb,
    run: &crate::db::StoredRun,
) -> Option<(String, String, String)> {
    // The run that started it tells, and a rehearsal leaves nothing undone.
    if run.execution.nested.is_some() || run.execution.options.practice() {
        return None;
    }
    let workflow = db.get_run_workflow(&run.id).ok().flatten();
    let workflow = workflow.map_or_else(|| run.workflow_id.clone(), |workflow| workflow.name);
    let (title, body, _) = crate::notify::render_event(&crate::notify::NotifyEvent::CutShort {
        run_id: run.id.clone(),
        workflow: workflow.clone(),
        about: crate::watch::found(&run.inputs),
    });
    Some((title, body, workflow))
}

#[cfg(all(test, any(unix, windows)))]
mod tests {
    use super::*;
    use crate::db::RunStatus;
    use std::collections::HashMap;

    fn scratch() -> (tempfile::TempDir, PathBuf) {
        let dir = tempfile::tempdir().expect("folder");
        let path = dir.path().join("orchevia.db");
        (dir, path)
    }

    fn command(path: &Path) -> SqliteDb {
        open_for_command(path, "1.2.0").expect("database")
    }

    /// The app as it opens. It closes the runs that nobody works on.
    fn app(path: &Path) -> SqliteDb {
        let process = Process::app(path, Duration::ZERO).expect("app");
        open_for_app(path, Some(Arc::new(process)), "1.2.0", Duration::ZERO)
            .expect("database")
            .0
    }

    fn start(db: &SqliteDb, id: &str) {
        let workflow = crate::workflow::sample_workflow();
        db.upsert_workflow(&workflow).expect("workflow");
        db.create_run_with_workflow(id, &workflow, &HashMap::new())
            .expect("run");
    }

    /// Another test may start a program at the same moment. Until that program
    /// runs, it shares every open file, and with it the lock.
    fn soon(check: impl Fn() -> bool) -> bool {
        (0..100).any(|_| {
            let done = check();
            if !done {
                std::thread::sleep(Duration::from_millis(20));
            }
            done
        })
    }

    fn status(db: &SqliteDb, id: &str) -> RunStatus {
        db.get_run(id).expect("read").expect("run").status
    }

    #[test]
    fn one_app_at_a_time_and_commands_see_it() {
        let (_dir, path) = scratch();
        assert!(!app_is_open(&path));
        let app = Process::app(&path, Duration::ZERO).expect("app");
        assert!(app_is_open(&path));
        assert!(matches!(
            Process::app(&path, Duration::ZERO),
            Err(LockError::AppOpen)
        ));
        let command = Process::command(&path).expect("command");
        assert!(command.is_alive(app.token()) && app.is_alive(command.token()));
        drop(app);
        assert!(soon(|| !app_is_open(&path)));
        Process::app(&path, Duration::from_secs(2)).expect("the next app");
    }

    fn closes(db: &SqliteDb, id: &str) -> bool {
        soon(|| {
            close_stopped_runs(db);
            status(db, id) == RunStatus::Failed
        })
    }

    #[test]
    fn an_app_start_leaves_the_runs_of_a_command_alone() {
        let (_dir, path) = scratch();
        let terminal = command(&path);
        start(&terminal, "run-1");
        let app = app(&path);
        close_stopped_runs(&app);
        assert_eq!(status(&app, "run-1"), RunStatus::Running);
        // Once the command is gone, its run has stopped.
        drop(terminal);
        assert!(closes(&app, "run-1"));
        let rows = app.list_node_results("run-1").expect("rows");
        let why = rows.last().and_then(|row| row.error.clone());
        assert!(why.expect("reason").contains("terminal command"));
    }

    #[test]
    fn a_command_leaves_the_runs_of_the_app_alone() {
        let (_dir, path) = scratch();
        let app = app(&path);
        start(&app, "run-1");
        let terminal = command(&path);
        close_stopped_runs(&terminal);
        assert_eq!(status(&terminal, "run-1"), RunStatus::Running);
        drop(app);
        assert!(closes(&terminal, "run-1"));
    }

    #[test]
    fn runs_of_older_versions_are_closed_only_by_a_starting_app() {
        let (_dir, path) = scratch();
        start(&SqliteDb::open(&path).expect("an older app"), "old");
        let terminal = command(&path);
        close_stopped_runs(&terminal);
        assert_eq!(status(&terminal, "old"), RunStatus::Running);
        assert_eq!(status(&app(&path), "old"), RunStatus::Failed);
    }

    #[test]
    fn an_app_that_cannot_lock_leaves_the_runs_of_others_alone() {
        let (_dir, path) = scratch();
        start(&SqliteDb::open(&path).expect("an older app"), "old");
        let terminal = command(&path);
        start(&terminal, "run-1");
        let (app, _) = open_for_app(&path, None, "1.2.0", Duration::ZERO).expect("app");
        close_stopped_runs(&app);
        assert_eq!(status(&app, "run-1"), RunStatus::Running);
        assert_eq!(status(&app, "old"), RunStatus::Failed);
    }

    /// What a watcher found counts as known when its run starts.
    #[test]
    fn a_run_that_was_cut_short_is_told_with_what_it_worked_on() {
        let (_dir, path) = scratch();
        let first = app(&path);
        let workflow = crate::workflow::sample_workflow();
        first.upsert_workflow(&workflow).expect("workflow");
        let text = |values: [(&str, &str); 2]| {
            values
                .map(|(name, value)| (name.to_string(), value.to_string()))
                .into()
        };
        let mail = text([("watcherKind", "newMail"), ("mailSubject", "Late arrival")]);
        for (id, inputs) in [("mail", &mail), ("hand", &HashMap::new())] {
            first
                .create_run_with_workflow(id, &workflow, inputs)
                .expect("run");
        }
        let rehearsal = crate::run_controls::RunExecution {
            options: crate::run_controls::RunOptions {
                rehearsal: true,
                ..Default::default()
            },
            ..Default::default()
        };
        first
            .create_run_with_execution("rehearsal", &workflow, &mail, &rehearsal)
            .expect("run");
        assert!(first
            .list_notifications(10, false)
            .expect("read")
            .is_empty());
        drop(first);
        let again = app(&path);
        let mut told: Vec<_> = (again.list_notifications(10, true).expect("read"))
            .into_iter()
            .map(|note| (note.run_id.unwrap_or_default(), note.kind, note.body))
            .collect();
        told.sort();
        let name = &workflow.name;
        let says = |id: &str, about: &str| {
            let body = format!(
                "'{name}' stopped in the middle, because Orchevia closed. {about}Open it to go on."
            );
            (id.to_string(), "failure".to_string(), body)
        };
        let wanted = [
            says("hand", ""),
            says("mail", "It was working on 'Late arrival'. "),
        ];
        assert_eq!(told, wanted);
        close_stopped_runs(&again);
        assert_eq!(again.list_notifications(10, true).expect("read").len(), 2);
        // Others learn only that it stopped, as soon as somebody can tell them.
        assert_eq!(told_outside(&again), [&*wanted[0].2, &*wanted[0].2]);
        assert!(told_outside(&again).is_empty());
    }

    /// What the services of the person get now.
    fn told_outside(db: &SqliteDb) -> Vec<String> {
        let told = std::cell::RefCell::new(Vec::new());
        crate::notify::hand_over(db, |event| {
            told.borrow_mut().push(event.body);
            true
        });
        told.into_inner()
    }

    /// The queue can be full, and the app can close another run meanwhile.
    #[test]
    fn a_message_outside_waits_until_somebody_takes_it() {
        let (_dir, path) = scratch();
        let first = app(&path);
        start(&first, "run-1");
        drop(first);
        let again = app(&path);
        crate::notify::hand_over(&again, |_| false);
        crate::notify::hand_over(&again, |event| {
            assert_eq!(event.run_id.as_deref(), Some("run-1"));
            let another = crate::notify::later_key("run-12");
            again.set_setting(&another, "Another one").expect("later");
            true
        });
        let left = told_outside(&again);
        assert_eq!(left.len(), 1);
        assert!(left[0].starts_with("'Another one' stopped"), "{left:?}");
    }

    /// Nor does anybody outside learn how many there are.
    #[test]
    fn what_stays_on_this_computer_is_not_counted_outside() {
        let (_dir, path) = scratch();
        let first = app(&path);
        let mut private = crate::workflow::sample_workflow();
        private.id = "private".into();
        private.limits = Some(crate::run_controls::WorkflowLimits {
            privacy: Some(crate::private_mode::Privacy {
                may_leave: crate::private_mode::MayLeave::Local,
                ..Default::default()
            }),
            ..Default::default()
        });
        first.upsert_workflow(&private).expect("workflow");
        for number in 1..=4 {
            let id = format!("private-{number}");
            (first.create_run_with_workflow(&id, &private, &HashMap::new())).expect("run");
        }
        start(&first, "open");
        drop(first);
        let again = app(&path);
        assert_eq!(again.list_notifications(10, true).expect("read").len(), 5);
        let told = told_outside(&again);
        assert_eq!(told.len(), 1, "{told:?}");
        assert!(told[0].starts_with(&format!(
            "'{}' stopped",
            crate::workflow::sample_workflow().name
        )));
        assert!(again
            .settings_below("notify.later.")
            .expect("read")
            .is_empty());
    }

    /// The app can end again at any moment, so the message and the end of the
    /// run are one step.
    #[test]
    fn a_run_is_not_closed_without_its_message() {
        let (_dir, path) = scratch();
        let terminal = command(&path);
        start(&terminal, "run-1");
        let app = app(&path);
        drop(terminal);
        let sql = |sql: &str| (app.connection().expect("db").execute_batch(sql)).expect("sql");
        sql("CREATE TRIGGER full BEFORE INSERT ON notifications
             BEGIN SELECT RAISE(ABORT, 'disk full'); END");
        assert!(!closes(&app, "run-1"));
        assert_eq!(status(&app, "run-1"), RunStatus::Running);
        sql("DROP TRIGGER full");
        assert!(closes(&app, "run-1"));
        assert_eq!(app.list_notifications(10, true).expect("read").len(), 1);
    }

    #[test]
    fn a_start_gives_back_the_space_of_deleted_history() {
        let (_dir, path) = scratch();
        let size = || std::fs::metadata(&path).expect("file").len();
        let first = app(&path);
        start(&first, "run-1");
        let sql = |db: &SqliteDb, sql: &str| {
            (db.connection().expect("db").execute_batch(sql)).expect("sql");
        };
        let fill = "INSERT INTO node_results (run_id, node_id, status, started_at, stdout)
             VALUES ('run-1', 'big', 'succeeded', '2026-01-01', hex(zeroblob(8000000)))";
        let clear = "DELETE FROM node_results WHERE node_id = 'big'";
        sql(&first, fill);
        sql(&first, clear);
        drop(first);
        assert!(size() > 15_000_000, "{}", size());
        // A command that works with the file keeps it as it is.
        let terminal = command(&path);
        let second = app(&path);
        assert!(size() > 15_000_000, "{}", size());
        drop(terminal);
        drop(second);
        let small = || {
            let again = app(&path);
            assert!(again.get_run("run-1").expect("read").is_some());
            size() < 2_000_000
        };
        assert!(soon(small), "{}", size());
    }

    #[test]
    fn many_runs_that_were_cut_short_are_one_message_outside() {
        let (_dir, path) = scratch();
        let first = app(&path);
        for number in 1..=4 {
            start(&first, &format!("run-{number}"));
        }
        drop(first);
        let again = app(&path);
        assert_eq!(again.list_notifications(10, true).expect("read").len(), 4);
        let told = told_outside(&again);
        assert_eq!(told.len(), 1);
        assert!(told[0].starts_with("4 workflows stopped in the middle"));
    }

    #[test]
    fn without_failure_alerts_the_inbox_still_tells() {
        let (_dir, path) = scratch();
        let first = app(&path);
        let quiet = crate::notify::NotificationPrefs {
            on_failure: false,
            ..first.get_notification_prefs().expect("read")
        };
        first.set_notification_prefs(&quiet).expect("save");
        start(&first, "run-1");
        drop(first);
        let again = app(&path);
        assert_eq!(again.list_notifications(10, true).expect("read").len(), 1);
        assert!(told_outside(&again).is_empty());
    }

    #[test]
    fn a_run_whose_close_fails_is_closed_by_the_next_check() {
        let (_dir, path) = scratch();
        let terminal = command(&path);
        start(&terminal, "run-1");
        let app = app(&path);
        drop(terminal);
        let sql = |sql: &str| {
            app.connection()
                .expect("db")
                .execute_batch(sql)
                .expect("sql")
        };
        sql("CREATE TRIGGER full BEFORE INSERT ON node_results
             BEGIN SELECT RAISE(ABORT, 'disk full'); END");
        assert!(!closes(&app, "run-1"));
        assert_eq!(status(&app, "run-1"), RunStatus::Running);
        sql("DROP TRIGGER full");
        assert!(closes(&app, "run-1"));
    }

    #[test]
    fn a_run_does_not_start_without_its_turn() {
        use crate::engine::{CancellationRegistry, Engine};
        let (_dir, path) = scratch();
        let db = Arc::new(command(&path));
        let engine = Engine::new(Arc::clone(&db), CancellationRegistry::default());
        let workflow = crate::workflow::sample_workflow();
        db.upsert_workflow(&workflow).expect("workflow");
        let turn = lock_within(&folder(&path).join(TURN_LOCK), Duration::from_secs(2))
            .expect("lock")
            .expect("free");
        let refused = engine
            .start_run(&workflow, "run-1", &HashMap::new())
            .expect_err("busy");
        assert_eq!(refused.to_string(), crate::engine::STARTS_BUSY);
        assert!(db.get_run("run-1").expect("read").is_none());
        drop(turn);
        engine
            .start_run(&workflow, "run-1", &HashMap::new())
            .expect("its turn");
    }

    #[test]
    fn a_restore_waits_for_commands_and_commands_wait_for_a_restore() {
        let (dir, path) = scratch();
        let terminal = command(&path);
        start(&terminal, "run-1");
        // A backup that is to replace the database.
        let ready = dir.path().join("restore-ready.db");
        SqliteDb::open(&ready).expect("a backup");
        assert!(open_for_command(&path, "1.2.0").is_err());
        let first = app(&path);
        assert_eq!(status(&first, "run-1"), RunStatus::Running);
        assert!(ready.exists());
        drop((terminal, first));
        assert!(soon(|| Process::app(&path, Duration::ZERO)
            .is_ok_and(|process| process.wait_for_commands(Duration::ZERO))));
        assert!(app(&path).get_run("run-1").expect("read").is_none());
        assert!(!ready.exists());
    }

    #[test]
    fn a_continued_run_belongs_to_the_process_that_continues_it() {
        let (_dir, path) = scratch();
        let terminal = command(&path);
        start(&terminal, "run-1");
        terminal
            .record_node_result(crate::db::NewNodeResult::simple(
                "run-1", "gate", "paused", None, None,
            ))
            .expect("gate");
        terminal
            .finish_run("run-1", RunStatus::Paused)
            .expect("pause");
        let app = app(&path);
        assert!(app
            .decide_paused_run("run-1", true, "", None)
            .expect("approve"));
        drop(terminal);
        close_stopped_runs(&app);
        assert_eq!(status(&app, "run-1"), RunStatus::Running);
        assert_eq!(app.own_running_runs().expect("count"), 1);
    }

    #[test]
    fn a_cancel_reaches_the_process_that_runs_it() {
        let (_dir, path) = scratch();
        let terminal = command(&path);
        start(&terminal, "run-1");
        let other = command(&path);
        assert_eq!(other.own_running_runs().expect("count"), 0);
        assert!(terminal.runs_to_cancel().expect("none").is_empty());
        assert!(other.request_cancel("run-1").expect("ask"));
        assert!(other.runs_to_cancel().expect("not here").is_empty());
        assert_eq!(terminal.runs_to_cancel().expect("asked"), ["run-1"]);
        // Its own runs and finished ones need no request.
        assert!(!terminal.request_cancel("run-1").expect("own"));
        terminal
            .finish_run("run-1", RunStatus::Cancelled)
            .expect("cancelled");
        assert!(terminal.runs_to_cancel().expect("done").is_empty());
        assert!(!other.request_cancel("run-1").expect("finished"));
    }

    #[test]
    fn lock_files_do_not_collect_and_odd_tokens_open_nothing() {
        let (_dir, path) = scratch();
        let first = Process::command(&path).expect("first");
        let left = folder(&path).join("command-left.lock");
        std::fs::write(&left, "").expect("a file of an ended process");
        std::fs::write(path.with_file_name("outside.lock"), "").expect("outside");
        assert!(!first.is_alive("command-left"));
        assert!(!first.is_alive("../outside"));
        let app = Process::app(&path, Duration::ZERO).expect("app");
        assert!(!left.exists());
        assert!(!app.wait_for_commands(Duration::ZERO));
        drop(first);
        assert!(app.wait_for_commands(Duration::ZERO));
        assert_eq!(app.others(), Vec::<String>::new());
    }
}
