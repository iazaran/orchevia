//! Keep the computer from going to sleep by itself while Orchevia works.
//!
//! A small system tool holds the request: `caffeinate` on macOS,
//! `gnome-session-inhibit` or `systemd-inhibit` on Linux. It ends when its
//! input closes, so nothing is left behind when Orchevia quits or crashes. On
//! Windows a thread of Orchevia holds it. The screen may still turn off, and
//! closing a laptop's lid still puts it to sleep.

#[cfg(not(windows))]
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::{Arc, Mutex, MutexGuard, OnceLock};
use std::time::Duration;

pub const KEEP_AWAKE_SETTING: &str = "power.keepAwake";
const REASON: &str = "Orchevia is running workflows";

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum KeepAwake {
    Never,
    /// Only while a workflow runs, not while one waits for a person.
    #[default]
    Runs,
    /// As long as Orchevia is open, so that schedules start on time.
    Always,
}

impl KeepAwake {
    pub fn parse(value: &str) -> Result<Self, String> {
        match value {
            "never" => Ok(Self::Never),
            "runs" => Ok(Self::Runs),
            "always" => Ok(Self::Always),
            _ => Err("Keep awake is 'never', 'runs' or 'always'.".into()),
        }
    }
    /// The saved choice. Anything unreadable counts as the default.
    pub fn from_setting(value: Option<&str>) -> Self {
        value
            .and_then(|value| Self::parse(value).ok())
            .unwrap_or_default()
    }
}

/// A clock that stands still while the computer sleeps. Compare it with the wall
/// clock to notice sleep. `Instant` does this on Linux and macOS, but on Windows
/// it goes on during sleep.
#[cfg(not(windows))]
pub fn awake_time() -> Duration {
    static START: OnceLock<std::time::Instant> = OnceLock::new();
    START.get_or_init(std::time::Instant::now).elapsed()
}

#[cfg(windows)]
pub fn awake_time() -> Duration {
    let mut ticks = 0u64;
    // SAFETY: the pointer is valid for the call, which only writes a u64.
    let known = unsafe {
        windows_sys::Win32::System::WindowsProgramming::QueryUnbiasedInterruptTime(&mut ticks)
    };
    if known == 0 {
        return Duration::ZERO;
    }
    // Ticks of 100 nanoseconds.
    Duration::from_micros(ticks / 10)
}

/// A request to stay awake. Dropping it ends the request.
trait Hold: Send {
    fn active(&mut self) -> bool;
}

#[cfg(not(windows))]
struct ToolHold {
    child: Option<Child>,
    input: Option<ChildStdin>,
}

#[cfg(not(windows))]
impl Hold for ToolHold {
    fn active(&mut self) -> bool {
        self.child
            .as_mut()
            .is_some_and(|child| matches!(child.try_wait(), Ok(None)))
    }
}

#[cfg(not(windows))]
impl Drop for ToolHold {
    fn drop(&mut self) {
        drop(self.input.take());
        if let Some(mut child) = self.child.take() {
            // Reap it, without making the run wait.
            std::thread::spawn(move || {
                let _ = child.wait();
            });
        }
    }
}

fn on_path(name: &str) -> bool {
    std::env::var_os("PATH").is_some_and(|path| {
        std::env::split_paths(&path).any(|dir| crate::tools::is_executable_file(&dir.join(name)))
    })
}

/// The tool for this desktop, with the arguments before its `cat` command.
fn tool(
    platform: &str,
    desktop: &str,
    installed: impl Fn(&str) -> bool,
) -> Option<(&'static str, Vec<&'static str>)> {
    let gnome = desktop.split(':').any(|d| d.eq_ignore_ascii_case("gnome"));
    match platform {
        // `-i` keeps the system awake but lets the display sleep.
        "macos" if installed("caffeinate") => Some(("caffeinate", vec!["-i"])),
        // GNOME decides about automatic sleep in its session, not in logind.
        "linux" if gnome && installed("gnome-session-inhibit") => Some((
            "gnome-session-inhibit",
            vec![
                "--app-id",
                "dev.orchevia.app",
                "--reason",
                REASON,
                "--inhibit",
                "suspend",
            ],
        )),
        "linux" if installed("systemd-inhibit") => Some((
            "systemd-inhibit",
            vec![
                "--what=sleep",
                "--who=Orchevia",
                "--why",
                REASON,
                "--mode=block",
            ],
        )),
        _ => None,
    }
}

fn system_tool() -> Option<(&'static str, Vec<&'static str>)> {
    let desktop = std::env::var("XDG_CURRENT_DESKTOP").unwrap_or_default();
    tool(crate::desktop::platform(), &desktop, on_path)
}

/// Whether this computer offers a way to stay awake.
pub fn available() -> bool {
    cfg!(windows) || system_tool().is_some()
}

/// Windows ties the request to the thread that made it, so one thread makes
/// it, waits, and takes it back.
#[cfg(windows)]
struct ThreadHold {
    /// Closing this ends the thread.
    end: Option<std::sync::mpsc::Sender<()>>,
    thread: Option<std::thread::JoinHandle<()>>,
}

#[cfg(windows)]
impl ThreadHold {
    fn start() -> Option<Self> {
        use windows_sys::Win32::System::Power::{
            SetThreadExecutionState, ES_CONTINUOUS, ES_SYSTEM_REQUIRED,
        };
        let (end, ended) = std::sync::mpsc::channel::<()>();
        let (held, answer) = std::sync::mpsc::channel();
        let thread = std::thread::Builder::new()
            .name("keep-awake".into())
            .spawn(move || {
                // SAFETY: the call takes only flags. It returns the state before,
                // or zero when it failed.
                let before = unsafe { SetThreadExecutionState(ES_CONTINUOUS | ES_SYSTEM_REQUIRED) };
                if held.send(before != 0).is_err() || before == 0 {
                    return;
                }
                let _ = ended.recv();
                // SAFETY: as above. The end of the thread would do the same.
                unsafe { SetThreadExecutionState(ES_CONTINUOUS) };
            })
            .ok()?;
        answer.recv().ok().filter(|held| *held)?;
        Some(Self {
            end: Some(end),
            thread: Some(thread),
        })
    }
}

#[cfg(windows)]
impl Hold for ThreadHold {
    fn active(&mut self) -> bool {
        self.thread
            .as_ref()
            .is_some_and(|thread| !thread.is_finished())
    }
}

#[cfg(windows)]
impl Drop for ThreadHold {
    fn drop(&mut self) {
        drop(self.end.take());
        if let Some(thread) = self.thread.take() {
            let _ = thread.join();
        }
    }
}

#[cfg(windows)]
fn system_hold() -> Option<Box<dyn Hold>> {
    Some(Box::new(ThreadHold::start()?))
}

#[cfg(not(windows))]
fn system_hold() -> Option<Box<dyn Hold>> {
    let (program, args) = system_tool()?;
    let mut child = Command::new(program)
        .args(args)
        .arg("cat")
        .stdin(Stdio::piped())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .ok()?;
    let input = child.stdin.take();
    Some(Box::new(ToolHold {
        child: Some(child),
        input,
    }))
}

struct State {
    mode: KeepAwake,
    running: usize,
    hold: Option<Box<dyn Hold>>,
}

struct Awake {
    start: Box<dyn Fn() -> Option<Box<dyn Hold>> + Send + Sync>,
    state: Mutex<State>,
}

impl Awake {
    fn new(
        mode: KeepAwake,
        start: impl Fn() -> Option<Box<dyn Hold>> + Send + Sync + 'static,
    ) -> Self {
        Self {
            start: Box::new(start),
            state: Mutex::new(State {
                mode,
                running: 0,
                hold: None,
            }),
        }
    }
    fn change(&self, change: impl FnOnce(&mut State)) {
        let mut state: MutexGuard<'_, State> = match self.state.lock() {
            Ok(guard) => guard,
            Err(poisoned) => poisoned.into_inner(),
        };
        change(&mut state);
        let wanted = match state.mode {
            KeepAwake::Never => false,
            KeepAwake::Runs => state.running > 0,
            KeepAwake::Always => true,
        };
        if !wanted {
            state.hold = None;
        } else if !state.hold.as_mut().is_some_and(|hold| hold.active()) {
            state.hold = (self.start)();
        }
    }
}

/// Only the desktop app sets this, so tests and tools never hold anything.
static APP: OnceLock<Arc<Awake>> = OnceLock::new();

/// Apply the person's choice, at startup and when it changes.
pub fn configure(mode: KeepAwake) {
    APP.get_or_init(|| Arc::new(Awake::new(mode, system_hold)))
        .change(|state| state.mode = mode);
}

/// Counts one working run until it is dropped.
pub struct RunningGuard(Option<Arc<Awake>>);

/// Call when a run starts or continues to work.
pub fn running() -> RunningGuard {
    RunningGuard::new(APP.get().cloned())
}

impl RunningGuard {
    fn new(awake: Option<Arc<Awake>>) -> Self {
        if let Some(awake) = &awake {
            awake.change(|state| state.running += 1);
        }
        Self(awake)
    }
}

impl Drop for RunningGuard {
    fn drop(&mut self) {
        if let Some(awake) = &self.0 {
            awake.change(|state| state.running = state.running.saturating_sub(1));
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};

    struct Fake {
        held: Arc<AtomicUsize>,
        lost: Arc<AtomicBool>,
    }
    impl Hold for Fake {
        fn active(&mut self) -> bool {
            !self.lost.load(Ordering::SeqCst)
        }
    }
    impl Drop for Fake {
        fn drop(&mut self) {
            self.held.fetch_sub(1, Ordering::SeqCst);
        }
    }

    #[test]
    fn stays_awake_only_as_long_as_the_choice_asks_for() {
        let held = Arc::new(AtomicUsize::new(0));
        let started = Arc::new(AtomicUsize::new(0));
        let lost = Arc::new(AtomicBool::new(false));
        let (h, s, l) = (held.clone(), started.clone(), lost.clone());
        let awake = Arc::new(Awake::new(KeepAwake::Runs, move || {
            h.fetch_add(1, Ordering::SeqCst);
            s.fetch_add(1, Ordering::SeqCst);
            l.store(false, Ordering::SeqCst);
            Some(Box::new(Fake {
                held: h.clone(),
                lost: l.clone(),
            }) as Box<dyn Hold>)
        }));
        let run = || RunningGuard::new(Some(awake.clone()));
        let holds = || held.load(Ordering::SeqCst);
        let set = |mode| awake.change(|state| state.mode = mode);

        assert_eq!(holds(), 0);
        let first = run();
        let second = run();
        assert_eq!((holds(), started.load(Ordering::SeqCst)), (1, 1));
        drop(first);
        assert_eq!(holds(), 1, "one run still works");
        // The tool ended by itself. The next change asks again.
        lost.store(true, Ordering::SeqCst);
        let third = run();
        assert_eq!((holds(), started.load(Ordering::SeqCst)), (1, 2));
        drop(second);
        drop(third);
        assert_eq!(holds(), 0);

        set(KeepAwake::Always);
        assert_eq!(holds(), 1);
        drop(run());
        assert_eq!(holds(), 1);
        set(KeepAwake::Never);
        let quiet = run();
        assert_eq!(holds(), 0);
        // Changing the setting during a run applies at once.
        set(KeepAwake::Runs);
        assert_eq!(holds(), 1);
        drop(quiet);
        assert_eq!(holds(), 0);
    }

    #[test]
    fn picks_the_tool_that_the_desktop_listens_to() {
        let all = |_: &str| true;
        let name = |platform, desktop, installed: &dyn Fn(&str) -> bool| {
            tool(platform, desktop, installed).map(|(program, _)| program)
        };
        assert_eq!(
            name("linux", "ubuntu:GNOME", &all),
            Some("gnome-session-inhibit")
        );
        assert_eq!(name("linux", "KDE", &all), Some("systemd-inhibit"));
        assert_eq!(
            name("linux", "GNOME", &|tool| tool == "systemd-inhibit"),
            Some("systemd-inhibit")
        );
        assert_eq!(name("macos", "", &all), Some("caffeinate"));
        assert_eq!(name("linux", "GNOME", &|_| false), None);
        assert_eq!(name("other", "", &all), None);
    }

    #[test]
    fn an_unknown_choice_is_refused_and_reads_as_the_default() {
        assert_eq!(KeepAwake::parse("always"), Ok(KeepAwake::Always));
        assert!(KeepAwake::parse("sometimes").is_err());
        assert_eq!(KeepAwake::from_setting(None), KeepAwake::Runs);
        assert_eq!(KeepAwake::from_setting(Some("sometimes")), KeepAwake::Runs);
        assert_eq!(KeepAwake::from_setting(Some("never")), KeepAwake::Never);
    }

    #[cfg(windows)]
    #[test]
    fn a_thread_holds_the_request_until_it_is_dropped() {
        assert!(available());
        let mut hold = ThreadHold::start().expect("Windows accepts the request");
        assert!(hold.active());
        drop(hold);
    }

    #[cfg(unix)]
    #[test]
    fn the_tool_ends_when_its_input_closes() {
        let mut child = Command::new("cat")
            .stdin(Stdio::piped())
            .stdout(Stdio::null())
            .spawn()
            .unwrap();
        let input = child.stdin.take();
        let mut hold = ToolHold {
            child: Some(child),
            input,
        };
        assert!(hold.active());
        drop(hold.input.take());
        for _ in 0..200 {
            if !hold.active() {
                return;
            }
            std::thread::sleep(std::time::Duration::from_millis(10));
        }
        panic!("the tool kept running");
    }
}
