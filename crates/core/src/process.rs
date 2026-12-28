//! Safe child-process execution.
//!
//! Security rules enforced here:
//! - executable and arguments are passed separately to [`std::process::Command`];
//!   no shell is involved, so shell metacharacters in arguments are inert;
//! - callers decide the working directory explicitly; it must exist;
//! - environments are inherited, never dumped or persisted; `PATH` is replaced
//!   by the resolved search path from [`crate::tools::child_path`];
//! - stdout/stderr are captured with a configurable cap to avoid unbounded memory;
//! - every child leads its own process group (on Windows: has its own job
//!   object) so timeouts, cancellation and app exit stop its descendants too
//!   (see [`ProcessGroup`]).

use crate::awake::awake_time;
use std::io::Write;
use std::sync::Mutex;
use std::time::{Duration, Instant};
use thiserror::Error;

#[cfg(windows)]
mod job;
#[cfg(any(windows, test))]
mod launch;

#[derive(Debug, Error)]
pub enum ProcessError {
    #[error("executable must not be empty")]
    EmptyExecutable,
    #[error("working directory does not exist: {0}")]
    MissingWorkingDir(String),
    #[error("failed to spawn '{0}': {1}")]
    Spawn(String, std::io::Error),
    #[error("failed to wait on '{0}': {1}")]
    Wait(String, std::io::Error),
}

#[derive(Debug, Clone)]
pub struct ProcessResult {
    pub exit_code: Option<i32>,
    pub stdout: String,
    pub stderr: String,
    pub duration_ms: u64,
    pub timed_out: bool,
}

/// Maximum bytes kept per stream (remainder truncated with a marker).
pub const MAX_STREAM_BYTES: usize = 256 * 1024;

/// Specification of a command to run. Used for previews and execution alike.
#[derive(Debug, Clone)]
pub struct CommandSpec {
    pub executable: String,
    pub args: Vec<String>,
    pub working_dir: Option<String>,
    /// Text written to the child's stdin, which is then closed (EOF). `None`
    /// connects stdin to null. Prompts travel here so they never hit argv
    /// length limits or appear in other users' process listings.
    pub stdin: Option<String>,
}

impl CommandSpec {
    /// Human-readable preview with shell escaping (display only). Stdin
    /// content is summarized, never inlined.
    pub fn preview(&self) -> String {
        if self.executable == crate::direct::PROGRAM {
            return crate::direct::preview(&self.args);
        }
        let mut parts = vec![shell_escape::escape(self.executable.clone().into()).to_string()];
        for arg in &self.args {
            parts.push(shell_escape::escape(arg.clone().into()).to_string());
        }
        if let Some(input) = &self.stdin {
            parts.push(format!(
                "<prompt via stdin, {} chars>",
                input.chars().count()
            ));
        }
        parts.join(" ")
    }
}

/// Time between `SIGTERM` and `SIGKILL` when stopping a process group.
pub const TERMINATE_GRACE: Duration = Duration::from_secs(2);

/// Process groups that may still need cleanup when the application exits.
static LIVE_GROUPS: Mutex<Vec<u32>> = Mutex::new(Vec::new());

/// A command for the program at `exe` (see [`crate::tools::require_executable`])
/// with the `PATH` that every child gets, and a note of the run that it works
/// for. Each argument arrives as it is.
pub fn command(exe: &str, args: &[String]) -> std::process::Command {
    #[cfg(windows)]
    let mut cmd = launch::command(exe, args);
    #[cfg(not(windows))]
    let mut cmd = {
        let mut cmd = std::process::Command::new(exe);
        cmd.args(args);
        cmd.env("PATH", crate::tools::child_path());
        cmd
    };
    if let Some(runs) = crate::other_ais::mark::value() {
        cmd.env(crate::other_ais::mark::VARIABLE, runs);
    }
    cmd
}

/// Why `cmd` did not start, in words that help.
pub(crate) fn spawn_error(cmd: &std::process::Command, error: std::io::Error) -> std::io::Error {
    #[cfg(windows)]
    {
        launch::explain(cmd.get_program(), error)
    }
    #[cfg(not(windows))]
    {
        let _ = cmd;
        error
    }
}

/// Start a child as the leader of a new process group, so [`ProcessGroup`] can
/// signal it together with its descendants. On Windows the child gets no
/// console window, and waits until [`ProcessGroup::new`] lets it run.
pub fn isolate_process_group(cmd: &mut std::process::Command) {
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        cmd.process_group(0);
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(job::CREATION_FLAGS);
    }
    #[cfg(not(any(unix, windows)))]
    let _ = cmd;
}

/// Ownership of a spawned child's process group.
///
/// Cancellation, timeouts and app exit call [`ProcessGroup::terminate`] /
/// [`ProcessGroup::kill`]. A normal exit calls [`ProcessGroup::release`] and
/// leaves deliberately backgrounded descendants alone, as before. Dropping an
/// unreleased group (for example an aborted task) kills it. Windows has no
/// `SIGTERM`: both ways to stop end every process of the child's job at once.
#[derive(Debug)]
pub struct ProcessGroup {
    pgid: Option<u32>,
}

impl ProcessGroup {
    /// Track the group led by `pid` (the direct child spawned with
    /// [`isolate_process_group`]). Windows can refuse this. The child then ended
    /// before it did anything, and the error says why it could not start.
    pub fn new(pid: Option<u32>) -> std::io::Result<Self> {
        let pgid = pid.filter(|pid| cfg!(any(unix, windows)) && *pid > 1);
        if let Some(id) = pgid {
            #[cfg(windows)]
            job::adopt(id)?;
            if let Ok(mut live) = LIVE_GROUPS.lock() {
                live.push(id);
            }
        }
        Ok(Self { pgid })
    }

    /// [`ProcessGroup::new`] for a child that is not left behind on an error.
    pub(crate) fn of(child: &mut std::process::Child) -> std::io::Result<Self> {
        Self::new(Some(child.id())).inspect_err(|_| {
            let _ = child.kill();
            let _ = child.wait();
        })
    }

    /// Ask every process in the group to stop (`SIGTERM`).
    pub fn terminate(&self) {
        if let Some(id) = self.pgid {
            signal_group(id, Signal::Terminate);
        }
    }

    /// Stop every remaining process in the group immediately (`SIGKILL`).
    pub fn kill(&self) {
        if let Some(id) = self.pgid {
            signal_group(id, Signal::Kill);
        }
    }

    /// The direct child finished normally; stop tracking without signalling.
    pub fn release(&mut self) {
        if let Some(id) = self.pgid.take() {
            #[cfg(windows)]
            job::forget(id, true);
            unregister(id);
        }
    }
}

impl Drop for ProcessGroup {
    fn drop(&mut self) {
        if let Some(id) = self.pgid.take() {
            signal_group(id, Signal::Kill);
            #[cfg(windows)]
            job::forget(id, false);
            unregister(id);
        }
    }
}

fn unregister(id: u32) {
    if let Ok(mut live) = LIVE_GROUPS.lock() {
        live.retain(|other| *other != id);
    }
}

#[derive(Clone, Copy)]
enum Signal {
    Probe,
    Terminate,
    Kill,
}

/// Send `signal` to process group `pgid`. Returns whether any process received it.
#[cfg(unix)]
fn signal_group(pgid: u32, signal: Signal) -> bool {
    let Ok(pgid) = libc::pid_t::try_from(pgid) else {
        return false;
    };
    if pgid <= 1 {
        return false;
    }
    let signal = match signal {
        Signal::Probe => 0,
        Signal::Terminate => libc::SIGTERM,
        Signal::Kill => libc::SIGKILL,
    };
    // SAFETY: killpg takes two integers and has no memory-safety requirements;
    // `pgid` is a group this process created and is never 0 or 1.
    unsafe { libc::killpg(pgid, signal) == 0 }
}

#[cfg(windows)]
fn signal_group(pgid: u32, signal: Signal) -> bool {
    match signal {
        Signal::Probe => job::running(pgid),
        Signal::Terminate | Signal::Kill => job::stop(pgid),
    }
}

#[cfg(not(any(unix, windows)))]
fn signal_group(_pgid: u32, _signal: Signal) -> bool {
    false
}

/// Whether any process remains in group `pgid`. On Windows only while its
/// [`ProcessGroup`] is not released.
pub fn process_group_alive(pgid: u32) -> bool {
    signal_group(pgid, Signal::Probe)
}

/// Whether this program was started with a signal ignored, as `nohup` does
/// for the end of the terminal and a script for its background jobs. It must
/// then not take that signal as a wish to stop.
#[cfg(unix)]
pub fn ignores_signal(signal: i32) -> bool {
    // SAFETY: with a null `act`, `sigaction` only writes the present action to
    // `current`, which is a valid place for one.
    unsafe {
        let mut current: libc::sigaction = std::mem::zeroed();
        libc::sigaction(signal, std::ptr::null(), &mut current) == 0
            && current.sa_sigaction == libc::SIG_IGN
    }
}

/// Stop every tracked child process group: `SIGTERM`, up to
/// [`TERMINATE_GRACE`] for them to exit, then `SIGKILL`. Called on app exit.
pub fn terminate_all_process_groups() {
    let groups = LIVE_GROUPS
        .lock()
        .map(|live| live.clone())
        .unwrap_or_default();
    terminate_groups(&groups);
}

fn terminate_groups(groups: &[u32]) {
    for id in groups {
        signal_group(*id, Signal::Terminate);
    }
    let deadline = Instant::now() + TERMINATE_GRACE;
    while Instant::now() < deadline && groups.iter().any(|id| process_group_alive(*id)) {
        std::thread::sleep(Duration::from_millis(25));
    }
    for id in groups {
        signal_group(*id, Signal::Kill);
    }
}

/// Spawn, retrying briefly on `ETXTBSY`. Linux refuses to execute a file that
/// is still open for writing; a just-written script hits this when another
/// thread's freshly forked child still holds the descriptor until its own
/// `exec`. Other errors return immediately; at most about 310 ms is added.
pub(crate) fn spawn_retrying<T>(
    mut spawn: impl FnMut() -> std::io::Result<T>,
) -> std::io::Result<T> {
    let mut delay = Duration::from_millis(10);
    for _ in 0..5 {
        match spawn() {
            Err(error) if is_text_busy(&error) => {
                std::thread::sleep(delay);
                delay *= 2;
            }
            result => return result,
        }
    }
    spawn()
}

fn is_text_busy(error: &std::io::Error) -> bool {
    #[cfg(unix)]
    {
        error.raw_os_error() == Some(libc::ETXTBSY)
    }
    #[cfg(not(unix))]
    {
        let _ = error;
        false
    }
}

/// `PWD` for a child started in `dir`. The inherited value names Orchevia's
/// own folder, and some CLIs (OpenCode) take their project folder from
/// `PWD` before the real working directory, so it must match `dir`. Only
/// absolute folders are passed on; a relative one has no correct `PWD`.
pub(crate) fn child_pwd(dir: &str) -> Option<&str> {
    std::path::Path::new(dir).is_absolute().then_some(dir)
}

/// Let `cmd` start in `dir`. Windows has no `PWD` of its own, and the shell of
/// Git for Windows writes paths there in its own way (`/c/work`), so a child
/// gets none and finds out itself.
pub(crate) fn start_in(cmd: &mut std::process::Command, dir: &str) {
    cmd.current_dir(dir);
    #[cfg(windows)]
    launch::trust_own_folder(cmd, dir.as_ref());
    if cfg!(windows) {
        cmd.env_remove("PWD");
    } else if let Some(pwd) = child_pwd(dir) {
        cmd.env("PWD", pwd);
    }
}

/// Write `input` to a child's stdin on a detached thread, then close it (EOF).
/// A child that exits without reading produces `EPIPE`, which is ignored; the
/// writer never delays result collection.
pub(crate) fn feed_stdin(pipe: std::process::ChildStdin, input: String) -> std::io::Result<()> {
    std::thread::Builder::new()
        .name("orchevia-stdin".into())
        .spawn(move || {
            let mut pipe = pipe;
            let _ = pipe.write_all(input.as_bytes());
        })
        .map(|_| ())
}

/// Run a command to completion. Blocks the calling thread; Tauri callers run
/// this on a blocking thread pool so the UI stays responsive.
pub fn run_command(
    spec: &CommandSpec,
    timeout: Option<Duration>,
) -> Result<ProcessResult, ProcessError> {
    run_observed(spec, timeout, None)
}

pub(crate) struct CommandObserver<'a> {
    pub cancel: &'a std::sync::atomic::AtomicBool,
    pub activity: &'a dyn Fn(),
    /// How long the program may still go on after `cancel`. Then it is ended as
    /// at its time limit, so that it can clean up. Without it, it is killed.
    pub grace: Option<Duration>,
}

pub(crate) fn run_observed(
    spec: &CommandSpec,
    timeout: Option<Duration>,
    observer: Option<CommandObserver<'_>>,
) -> Result<ProcessResult, ProcessError> {
    run_prepared(spec, timeout, observer, |_| {})
}

/// `prepare` changes the command before it starts, such as its environment.
pub(crate) fn run_prepared(
    spec: &CommandSpec,
    timeout: Option<Duration>,
    observer: Option<CommandObserver<'_>>,
    prepare: impl FnOnce(&mut std::process::Command),
) -> Result<ProcessResult, ProcessError> {
    if spec.executable.trim().is_empty() {
        return Err(ProcessError::EmptyExecutable);
    }
    if let Some(dir) = spec.working_dir.as_deref() {
        if !crate::paths::is_folder(dir) {
            return Err(ProcessError::MissingWorkingDir(dir.to_string()));
        }
    }
    let exe = crate::tools::require_executable(&spec.executable).map_err(|message| {
        ProcessError::Spawn(
            spec.executable.clone(),
            std::io::Error::new(std::io::ErrorKind::NotFound, message),
        )
    })?;
    let started = Instant::now();
    let mut cmd = command(&exe, &spec.args);
    if let Some(dir) = spec.working_dir.as_deref() {
        start_in(&mut cmd, dir);
    }
    // Avoid interactive prompts inheriting the terminal.
    cmd.stdin(if spec.stdin.is_some() {
        std::process::Stdio::piped()
    } else {
        std::process::Stdio::null()
    });
    cmd.stdout(std::process::Stdio::piped());
    cmd.stderr(std::process::Stdio::piped());
    isolate_process_group(&mut cmd);
    prepare(&mut cmd);

    run_with_timeout(
        cmd,
        timeout,
        &spec.executable,
        spec.stdin.clone(),
        started,
        observer,
    )
}

fn finish(output: std::process::Output, started: Instant, timed_out: bool) -> ProcessResult {
    ProcessResult {
        exit_code: output.status.code(),
        stdout: truncate_lossy(output.stdout),
        stderr: truncate_lossy(output.stderr),
        duration_ms: started.elapsed().as_millis().min(u128::from(u64::MAX)) as u64,
        timed_out,
    }
}

fn truncate_lossy(bytes: Vec<u8>) -> String {
    let mut s = String::from_utf8_lossy(&bytes).into_owned();
    if s.len() > MAX_STREAM_BYTES {
        let mut end = MAX_STREAM_BYTES;
        while !s.is_char_boundary(end) {
            end -= 1;
        }
        s.truncate(end);
        s.push_str(CUT);
    }
    s
}

/// What stands at the end of an output that is not whole.
pub(crate) const CUT: &str = "\n… [truncated]";

/// Whether an output was cut off, so what is missing there says nothing.
pub(crate) fn is_cut(output: &str) -> bool {
    output.ends_with(CUT)
}

/// Poll-based timeout that stops the child's process group on expiry
/// (`SIGTERM`, grace period, `SIGKILL`). Simple and portable.
fn run_with_timeout(
    mut cmd: std::process::Command,
    limit: Option<Duration>,
    executable: &str,
    input: Option<String>,
    started: Instant,
    observer: Option<CommandObserver<'_>>,
) -> Result<ProcessResult, ProcessError> {
    use std::sync::{
        atomic::{AtomicBool, Ordering},
        Arc,
    };
    let activity = Arc::new(AtomicBool::new(false));
    let mut child = spawn_retrying(|| cmd.spawn())
        .map_err(|e| ProcessError::Spawn(executable.to_string(), spawn_error(&cmd, e)))?;
    let mut group =
        ProcessGroup::of(&mut child).map_err(|e| ProcessError::Spawn(executable.to_string(), e))?;
    if let (Some(input), Some(pipe)) = (input, child.stdin.take()) {
        if let Err(error) = feed_stdin(pipe, input) {
            group.kill();
            let _ = child.kill();
            let _ = child.wait();
            return Err(ProcessError::Wait(executable.to_string(), error));
        }
    }
    // Drain both pipes while the child is alive; otherwise a verbose child
    // blocks on a full pipe and can never exit before its timeout.
    struct Reader {
        captured: std::sync::Arc<std::sync::Mutex<Vec<u8>>>,
        done: std::sync::mpsc::Receiver<()>,
    }
    impl Reader {
        fn finish(self, deadline: Instant, executable: &str) -> Result<Vec<u8>, ProcessError> {
            // A grandchild can inherit a pipe after the direct child exits.
            // Bound the drain; detached readers retain only capped buffers.
            let _ = self
                .done
                .recv_timeout(deadline.saturating_duration_since(Instant::now()));
            self.captured
                .lock()
                .map(|bytes| bytes.clone())
                .map_err(|_| {
                    ProcessError::Wait(
                        executable.to_string(),
                        std::io::Error::other("output capture poisoned"),
                    )
                })
        }
    }
    fn reader<R: std::io::Read + Send + 'static>(
        pipe: Option<R>,
        activity: Arc<AtomicBool>,
    ) -> std::io::Result<Reader> {
        let captured = std::sync::Arc::new(std::sync::Mutex::new(Vec::new()));
        let output = std::sync::Arc::clone(&captured);
        let (done, receiver) = std::sync::mpsc::sync_channel(1);
        std::thread::Builder::new().spawn(move || {
            if let Some(mut pipe) = pipe {
                let mut chunk = [0u8; 8192];
                loop {
                    match pipe.read(&mut chunk) {
                        Ok(0) => break,
                        Ok(n) => {
                            activity.store(true, Ordering::Relaxed);
                            let Ok(mut kept) = output.lock() else { break };
                            let retain = n.min((MAX_STREAM_BYTES + 1).saturating_sub(kept.len()));
                            kept.extend_from_slice(&chunk[..retain]);
                        }
                        Err(error) if error.kind() == std::io::ErrorKind::Interrupted => continue,
                        Err(_) => break,
                    }
                }
            }
            let _ = done.send(());
        })?;
        Ok(Reader {
            captured,
            done: receiver,
        })
    }
    let readers = reader(child.stdout.take(), activity.clone()).and_then(|stdout| {
        reader(child.stderr.take(), activity.clone()).map(|stderr| (stdout, stderr))
    });
    let (stdout, stderr) = match readers {
        Ok(readers) => readers,
        Err(error) => {
            group.kill();
            let _ = child.kill();
            let _ = child.wait();
            return Err(ProcessError::Wait(executable.to_string(), error));
        }
    };
    let mut timed_out = false;
    // Time asleep does not count for the limit.
    let began = awake_time();
    let mut last_signal = None::<Instant>;
    let mut terminated_at: Option<Instant> = None;
    let mut ends_at = None::<Instant>;
    loop {
        if let Some(watch) = &observer {
            let stop = watch.cancel.load(Ordering::SeqCst);
            if let Some(grace) = watch.grace.filter(|_| stop) {
                ends_at.get_or_insert_with(|| Instant::now() + grace);
            } else if stop {
                group.kill();
                let _ = child.kill();
                let _ = child.wait();
                return Err(ProcessError::Wait(
                    executable.into(),
                    std::io::Error::new(std::io::ErrorKind::Interrupted, "Generation cancelled."),
                ));
            }
            if last_signal.is_none_or(|t| t.elapsed() >= Duration::from_millis(500))
                && activity.swap(false, Ordering::Relaxed)
            {
                (watch.activity)();
                last_signal = Some(Instant::now());
            }
        }
        match child
            .try_wait()
            .map_err(|e| ProcessError::Wait(executable.to_string(), e))?
        {
            Some(status) => {
                if timed_out {
                    // Descendants that ignored SIGTERM must not outlive the timeout.
                    group.kill();
                }
                group.release();
                let drain_deadline = Instant::now() + Duration::from_secs(2);
                return Ok(finish(
                    std::process::Output {
                        status,
                        stdout: stdout.finish(drain_deadline, executable)?,
                        stderr: stderr.finish(drain_deadline, executable)?,
                    },
                    started,
                    timed_out,
                ));
            }
            None => {
                let over = limit.is_some_and(|limit| awake_time() - began >= limit)
                    || ends_at.is_some_and(|at| Instant::now() >= at);
                if !timed_out && over {
                    group.terminate();
                    terminated_at = Some(Instant::now());
                    timed_out = true;
                    #[cfg(not(unix))]
                    let _ = child.kill();
                }
                if terminated_at.is_some_and(|at| at.elapsed() >= TERMINATE_GRACE) {
                    group.kill();
                    let _ = child.kill();
                    terminated_at = None;
                }
                std::thread::sleep(Duration::from_millis(25));
            }
        }
    }
}

/// Process checks for the cleanup tests that do not rely on the `killpg` probe
/// those tests verify. `ps -o stat= -p <pid>` prints just the state with both
/// procps (Linux) and BSD `ps` (macOS). A zombie has exited and only waits for
/// its parent, so it counts as stopped: macOS `killpg` already skips zombies,
/// while Linux still finds them until they are reaped.
#[cfg(all(test, any(unix, windows)))]
pub(crate) mod test_support {
    use std::path::Path;
    use std::time::{Duration, Instant};

    #[cfg(unix)]
    pub(crate) use std::os::unix::fs::{symlink, PermissionsExt};

    /// Windows has no exec bit: a script counts as a program by its `#!`.
    #[cfg(windows)]
    pub(crate) trait PermissionsExt {
        fn from_mode(_mode: u32) -> std::fs::Permissions {
            std::fs::metadata(std::env::temp_dir())
                .expect("temporary folder")
                .permissions()
        }
    }
    #[cfg(windows)]
    impl PermissionsExt for std::fs::Permissions {}

    #[cfg(windows)]
    pub(crate) fn symlink(target: impl AsRef<Path>, link: impl AsRef<Path>) -> std::io::Result<()> {
        if target.as_ref().is_dir() {
            std::os::windows::fs::symlink_dir(target, link)
        } else {
            std::os::windows::fs::symlink_file(target, link)
        }
    }

    /// `name` with these arguments, found and started like a step's program.
    pub(crate) fn program(name: &str, args: &[&str]) -> std::process::Command {
        let args: Vec<String> = args.iter().map(|arg| (*arg).to_string()).collect();
        super::command(&crate::tools::require_executable(name).expect(name), &args)
    }

    /// `path` for the text of a shell script.
    pub(crate) fn in_script(path: impl AsRef<Path>) -> String {
        shell_escape::unix::escape(crate::paths::with_slashes(path.as_ref()).into()).into_owned()
    }

    /// What `pwd` prints in this folder.
    #[cfg(unix)]
    pub(crate) fn pwd(folder: impl AsRef<Path>) -> String {
        folder.as_ref().to_string_lossy().into_owned()
    }

    /// The folder that `pwd` printed.
    #[cfg(unix)]
    pub(crate) fn printed_folder(pwd: &str) -> std::path::PathBuf {
        pwd.into()
    }

    /// What `pwd` of Git for Windows prints in this folder.
    #[cfg(windows)]
    pub(crate) fn pwd(folder: impl AsRef<Path>) -> String {
        let printed = cygpath("-u", folder.as_ref().to_str().expect("text"));
        // Only a drive ends in a slash there: `/d/`.
        printed.trim_end_matches('/').to_string()
    }

    #[cfg(windows)]
    pub(crate) fn printed_folder(pwd: &str) -> std::path::PathBuf {
        cygpath("-w", pwd).into()
    }

    #[cfg(windows)]
    fn cygpath(to: &str, path: &str) -> String {
        let output = program("cygpath", &[to, path])
            .output()
            .expect("cygpath is part of Git for Windows");
        assert!(output.status.success(), "{path}");
        String::from_utf8_lossy(&output.stdout).trim().to_string()
    }

    /// `/work/app` as a full path of this system.
    pub(crate) fn full(path: &str) -> String {
        if cfg!(windows) {
            format!("C:{path}")
        } else {
            path.to_string()
        }
    }

    /// The process id a test script wrote to `file` (`echo $! > file`).
    pub(crate) fn recorded_pid(file: &Path) -> u32 {
        let deadline = Instant::now() + Duration::from_secs(3);
        loop {
            if let Some(pid) = std::fs::read_to_string(file)
                .ok()
                .and_then(|text| text.trim().parse().ok())
            {
                return pid;
            }
            assert!(
                Instant::now() < deadline,
                "no process id recorded in {}",
                file.display()
            );
            std::thread::sleep(Duration::from_millis(20));
        }
    }

    /// Whether `pid` is still running. Scripts record the id that Git for
    /// Windows gives to its processes, which its own `ps` knows.
    #[cfg(windows)]
    pub(crate) fn running(pid: u32) -> bool {
        let output = program("ps", &["-p", &pid.to_string()])
            .output()
            .expect("ps is part of Git for Windows");
        String::from_utf8_lossy(&output.stdout).lines().count() > 1
    }

    /// Whether `pid` is still running (not exited, not a zombie).
    #[cfg(unix)]
    pub(crate) fn running(pid: u32) -> bool {
        let output = std::process::Command::new("ps")
            .args(["-o", "stat=", "-p", &pid.to_string()])
            .output()
            .expect("ps is available on Linux and macOS");
        let state = String::from_utf8_lossy(&output.stdout);
        let state = state.trim();
        output.status.success() && !state.is_empty() && !state.starts_with('Z')
    }

    /// Whether `pid` stops running within three seconds.
    pub(crate) fn stops(pid: u32) -> bool {
        let deadline = Instant::now() + Duration::from_secs(3);
        while running(pid) && Instant::now() < deadline {
            std::thread::sleep(Duration::from_millis(20));
        }
        !running(pid)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[cfg(any(unix, windows))]
    #[test]
    fn cancellation_stops_a_silent_generator_and_reports_only_observed_output() {
        use std::sync::atomic::{AtomicBool, Ordering};
        let cancel = AtomicBool::new(false);
        let dir = tempfile::tempdir().unwrap();
        let pid = dir.path().join("child");
        let spec = CommandSpec {
            executable: "sh".into(),
            args: vec![
                "-c".into(),
                "sleep 360 & echo $! > \"$1\"; printf waiting >&2; wait".into(),
                "sh".into(),
                pid.to_string_lossy().into_owned(),
            ],
            stdin: None,
            working_dir: None,
        };
        let now = Instant::now();
        let result = run_observed(
            &spec,
            Some(Duration::from_secs(5)),
            Some(CommandObserver {
                grace: None,
                cancel: &cancel,
                activity: &|| cancel.store(true, Ordering::SeqCst),
            }),
        );
        assert!(result.unwrap_err().to_string().contains("cancelled"));
        assert!(cancel.load(Ordering::SeqCst));
        assert!(now.elapsed() < Duration::from_secs(3));
        assert!(test_support::stops(test_support::recorded_pid(&pid)));
    }

    #[test]
    #[cfg(any(unix, windows))]
    fn verbose_command_is_drained_before_its_timeout() {
        let spec = CommandSpec {
            executable: "sh".into(),
            args: vec![
                "-c".into(),
                "head -c 1048576 /dev/zero; head -c 1048576 /dev/zero >&2".into(),
            ],
            working_dir: None,
            stdin: None,
        };
        let result = run_command(&spec, Some(Duration::from_secs(2))).expect("run");
        assert!(
            !result.timed_out,
            "a successful verbose child must not block on its pipes"
        );
        assert_eq!(result.exit_code, Some(0));
        assert!(result.stdout.ends_with("… [truncated]"));
        assert!(result.stderr.ends_with("… [truncated]"));
        assert!(result.stdout.len() < 262200);
        assert!(result.stderr.len() < 262200);
    }

    #[test]
    fn truncating_output_preserves_a_utf8_boundary() {
        let mut bytes = vec![b'a'; MAX_STREAM_BYTES - 1];
        bytes.extend_from_slice("é trailing".as_bytes());
        let output = truncate_lossy(bytes);
        assert!(output.ends_with("… [truncated]"));
        assert!(!output.contains('é'));
    }

    #[cfg(any(unix, windows))]
    #[test]
    fn exited_child_does_not_wait_forever_for_a_background_pipe_holder() {
        let spec = CommandSpec {
            executable: "sh".into(),
            args: vec!["-c".into(), "printf before; sleep 4 &".into()],
            working_dir: None,
            stdin: None,
        };
        let started = Instant::now();
        let result = run_command(&spec, Some(Duration::from_secs(1))).expect("run");
        assert!(started.elapsed() < Duration::from_millis(2750));
        assert_eq!(result.stdout, "before");
        assert_eq!(result.exit_code, Some(0));
        assert!(!result.timed_out);
    }

    #[cfg(any(unix, windows))]
    #[test]
    fn timed_out_child_keeps_partial_output_without_waiting_for_descendants() {
        let spec = CommandSpec {
            executable: "sh".into(),
            args: vec!["-c".into(), "printf before; sleep 4 & wait".into()],
            working_dir: None,
            stdin: None,
        };
        let started = Instant::now();
        let result = run_command(&spec, Some(Duration::from_millis(100))).expect("run");
        assert!(started.elapsed() < Duration::from_millis(2750));
        assert_eq!(result.stdout, "before");
        assert!(result.timed_out);
    }

    #[test]
    fn runs_echo_successfully() {
        let spec = CommandSpec {
            executable: "echo".into(),
            args: vec!["hello".into()],
            working_dir: None,
            stdin: None,
        };
        let result = run_command(&spec, None).expect("run");
        assert_eq!(result.exit_code, Some(0));
        assert!(result.stdout.contains("hello"));
        assert!(!result.timed_out);
    }

    #[test]
    fn nonzero_exit_is_captured_not_error() {
        let spec = CommandSpec {
            executable: "false".into(),
            args: vec![],
            working_dir: None,
            stdin: None,
        };
        let result = run_command(&spec, None).expect("run");
        assert_ne!(result.exit_code, Some(0));
    }

    #[test]
    fn empty_executable_rejected() {
        let spec = CommandSpec {
            executable: "   ".into(),
            args: vec![],
            working_dir: None,
            stdin: None,
        };
        assert!(matches!(
            run_command(&spec, None),
            Err(ProcessError::EmptyExecutable)
        ));
    }

    #[test]
    fn missing_working_dir_rejected() {
        let spec = CommandSpec {
            executable: "echo".into(),
            args: vec![],
            working_dir: Some("/definitely/not/a/real/dir-xyz".into()),
            stdin: None,
        };
        assert!(matches!(
            run_command(&spec, None),
            Err(ProcessError::MissingWorkingDir(_))
        ));
    }

    #[test]
    fn arguments_are_not_shell_interpreted() {
        // If a shell were involved, `$(...)` or `;` would execute.
        let spec = CommandSpec {
            executable: "echo".into(),
            args: vec!["a; echo pwned".into(), "$(echo pwned)".into()],
            working_dir: None,
            stdin: None,
        };
        let result = run_command(&spec, None).expect("run");
        assert!(result.stdout.contains("a; echo pwned"));
    }

    #[test]
    fn preview_escapes_spaces() {
        let spec = CommandSpec {
            executable: "git".into(),
            args: vec!["commit".into(), "-m".into(), "hello world".into()],
            working_dir: None,
            stdin: None,
        };
        let preview = spec.preview();
        let quoted = ["hello\\ world", "'hello world'", "\"hello world\""];
        assert!(quoted.iter().any(|text| preview.contains(text)));
    }

    #[cfg(any(unix, windows))]
    #[test]
    fn children_see_their_working_folder_as_pwd() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().to_string_lossy().into_owned();
        // `env` prints the environment as received, unlike a shell, which
        // would recompute PWD itself.
        let spec = CommandSpec {
            executable: "env".into(),
            args: vec![],
            working_dir: Some(path.clone()),
            stdin: None,
        };
        let out = run_command(&spec, Some(Duration::from_secs(10))).unwrap();
        #[cfg(unix)]
        assert!(out.stdout.lines().any(|line| line == format!("PWD={path}")));
        #[cfg(windows)]
        {
            assert!(!out.stdout.contains("PWD="), "{}", out.stdout);
            let spec = CommandSpec {
                executable: "sh".into(),
                args: vec!["-c".into(), "pwd; cd ..; pwd".into()],
                ..spec
            };
            let out = run_command(&spec, Some(Duration::from_secs(10))).unwrap();
            let above = dir.path().parent().unwrap();
            assert_eq!(
                out.stdout,
                format!(
                    "{}\n{}\n",
                    test_support::pwd(&path),
                    test_support::pwd(above)
                )
            );
        }
        assert_eq!(child_pwd("relative/dir"), None);
    }

    #[cfg(any(unix, windows))]
    #[test]
    fn large_stdin_is_delivered_and_closed() {
        // 300 KB exceeds Linux's 128 KiB single-argument limit; `wc` only
        // finishes once stdin reaches EOF.
        let spec = CommandSpec {
            executable: "sh".into(),
            args: vec!["-c".into(), "wc -c | tr -d ' '".into()],
            working_dir: None,
            stdin: Some("x".repeat(300_000)),
        };
        let result = run_command(&spec, Some(Duration::from_secs(10))).expect("run");
        assert!(!result.timed_out);
        assert_eq!(result.stdout.trim(), "300000");
        assert!(spec.preview().ends_with("<prompt via stdin, 300000 chars>"));
        assert!(!spec.preview().contains("xxxx"));
    }

    #[cfg(any(unix, windows))]
    #[test]
    fn child_exiting_without_reading_stdin_does_not_hang() {
        let spec = CommandSpec {
            executable: "sh".into(),
            args: vec!["-c".into(), "printf early; exit 3".into()],
            working_dir: None,
            stdin: Some("y".repeat(4 * 1024 * 1024)),
        };
        let started = Instant::now();
        let result = run_command(&spec, Some(Duration::from_secs(10))).expect("run");
        assert!(started.elapsed() < Duration::from_secs(3));
        assert_eq!(result.exit_code, Some(3));
        assert_eq!(result.stdout, "early");
    }

    #[cfg(any(unix, windows))]
    fn wait_until_group_gone(group: u32) -> bool {
        let deadline = Instant::now() + Duration::from_secs(3);
        while process_group_alive(group) && Instant::now() < deadline {
            std::thread::sleep(Duration::from_millis(20));
        }
        !process_group_alive(group)
    }

    #[cfg(any(unix, windows))]
    #[test]
    fn timeout_stops_descendants_in_the_process_group() {
        let dir = tempfile::tempdir().expect("tempdir");
        let group_file = dir.path().join("group");
        let sleeper_file = dir.path().join("sleeper");
        let spec = CommandSpec {
            executable: "sh".into(),
            args: vec![
                "-c".into(),
                format!(
                    "echo $$ > {}; sleep 30 & echo $! > {}; printf started; wait",
                    shell_escape::unix::escape(group_file.to_string_lossy()),
                    shell_escape::unix::escape(sleeper_file.to_string_lossy())
                ),
            ],
            working_dir: None,
            stdin: None,
        };
        let result = run_command(&spec, Some(Duration::from_millis(300))).expect("run");
        assert!(result.timed_out);
        assert_eq!(result.stdout, "started");
        let group = test_support::recorded_pid(&group_file);
        assert!(
            wait_until_group_gone(group),
            "grandchild survived the timeout"
        );
        let sleeper = test_support::recorded_pid(&sleeper_file);
        assert!(
            test_support::stops(sleeper),
            "grandchild survived the timeout"
        );
    }

    /// Nothing can put a program that already ended in a job.
    #[cfg(windows)]
    #[test]
    fn a_program_that_gets_no_job_is_not_started() {
        let mut child = test_support::program("sh", &["-c", "exit 0"])
            .spawn()
            .expect("spawn");
        child.wait().expect("wait");
        let error = ProcessGroup::of(&mut child).expect_err("no job");
        assert!(error.to_string().contains("was not started"), "{error}");
        assert!(!process_group_alive(child.id()));
        assert!(!LIVE_GROUPS.lock().expect("registry").contains(&child.id()));
    }

    #[cfg(any(unix, windows))]
    #[test]
    fn app_exit_cleanup_stops_tracked_groups() {
        let dir = tempfile::tempdir().expect("tempdir");
        let sleeper_file = dir.path().join("sleeper");
        let mut child = {
            let script = format!(
                "sleep 30 & echo $! > {}; wait",
                shell_escape::unix::escape(sleeper_file.to_string_lossy())
            );
            let mut cmd = test_support::program("sh", &["-c", &script]);
            isolate_process_group(&mut cmd);
            cmd.spawn().expect("spawn")
        };
        let mut group = ProcessGroup::of(&mut child).expect("group");
        assert!(process_group_alive(child.id()));
        // Both probes see the live grandchild, so neither can pass by default.
        let sleeper = test_support::recorded_pid(&sleeper_file);
        assert!(test_support::running(sleeper));
        let tracked = LIVE_GROUPS.lock().expect("registry").clone();
        assert!(tracked.contains(&child.id()));
        // Exit cleanup signals the tracked list; scoped here so parallel
        // tests keep their own children.
        terminate_groups(&[child.id()]);
        let _ = child.wait();
        assert!(wait_until_group_gone(child.id()));
        assert!(test_support::stops(sleeper), "grandchild survived app exit");
        group.release();
        assert!(!LIVE_GROUPS.lock().expect("registry").contains(&child.id()));
    }

    #[cfg(unix)]
    #[test]
    fn spawn_retries_only_text_file_busy_errors() {
        let mut calls = 0;
        let result: std::io::Result<u8> = spawn_retrying(|| {
            calls += 1;
            if calls < 3 {
                Err(std::io::Error::from_raw_os_error(libc::ETXTBSY))
            } else {
                Ok(7)
            }
        });
        assert_eq!(result.unwrap(), 7);
        assert_eq!(calls, 3);
        let mut other = 0;
        let failed: std::io::Result<u8> = spawn_retrying(|| {
            other += 1;
            Err(std::io::Error::from(std::io::ErrorKind::NotFound))
        });
        assert!(failed.is_err());
        assert_eq!(other, 1);
    }
}
