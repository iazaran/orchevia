//! `orchevia run`, `list`, `status` and `mcp` (see `orchevia_core::terminal`), and the
//! part of the open app that does what they ask.

use std::sync::Arc;
use std::time::{Duration, Instant};

use orchevia_core::db::SqliteDb;
use orchevia_core::ownership::close_stopped_runs;
use orchevia_core::run_requests::{RunRequest, RunTarget};
use orchevia_core::terminal::for_ais::{self, Desk};
use orchevia_core::terminal::{self, args::Invocation, Terminal};
use tauri::Manager;

use crate::commands::{self, AppState};

/// How often the app looks for requests. It reads one number from memory,
/// which tells whether another process wrote to the database.
const POLL: Duration = Duration::from_millis(500);
/// How often the app looks for runs whose command was killed.
const SWEEP: Duration = Duration::from_secs(30);

/// Run a command without a window and return its exit code. Nothing here needs
/// a display.
pub fn execute(invocation: Invocation) -> i32 {
    let json = invocation.json();
    let Some(folder) = terminal::data_dir() else {
        return refuse(
            json,
            terminal::NOT_STARTED,
            if cfg!(windows) {
                "The folder for app data is not known. Set APPDATA, then try again."
            } else {
                "The home folder is not known. Set HOME, then try again."
            },
        );
    };
    let runtime = match tokio::runtime::Builder::new_multi_thread()
        .enable_all()
        .build()
    {
        Ok(runtime) => runtime,
        Err(e) => {
            return refuse(
                json,
                terminal::NOT_STARTED,
                &format!("Could not start: {e}"),
            )
        }
    };
    let code = runtime.block_on(async {
        let (asked, stop) = tokio::sync::mpsc::unbounded_channel();
        // Only a run has something to end well; the others just stop.
        if matches!(invocation, Invocation::Run(_) | Invocation::Mcp) {
            listen_for_stop(&asked);
        }
        if invocation == Invocation::Mcp {
            return answer_other_ais(folder.join("orchevia.db"), stop).await;
        }
        Terminal {
            db_path: folder.join("orchevia.db"),
            version: orchevia_core::updates::current_version(),
            check: &crate::connection::may_run_offline,
            prepare,
            stop,
            out: &mut std::io::stdout(),
            err: &mut std::io::stderr(),
        }
        .execute(invocation)
        .await
    });
    // Nothing that the command started may outlive it.
    orchevia_core::process::terminate_all_process_groups();
    runtime.shutdown_background();
    code
}

/// Until the app that started this command closes it.
async fn answer_other_ais(
    db_path: std::path::PathBuf,
    stop: tokio::sync::mpsc::UnboundedReceiver<()>,
) -> i32 {
    let desk = Desk::new(
        db_path,
        orchevia_core::updates::current_version(),
        crate::connection::may_run_offline,
        prepare,
    );
    // Later the reader below holds the input, and Windows would not answer.
    orchevia_core::tools::in_terminal();
    let (lines, out, writer) = for_ais::connect(std::io::stdin(), std::io::stdout());
    for_ais::serve(Arc::new(desk), lines, out, stop).await;
    // What was said last still goes out.
    let _ = tokio::task::spawn_blocking(move || writer.join()).await;
    terminal::SUCCEEDED
}

/// End a command that did nothing, and say why.
pub fn refuse(json: bool, code: i32, message: &str) -> i32 {
    let (mut out, mut err) = (std::io::stdout(), std::io::stderr());
    terminal::report_problem(&mut out, &mut err, json, code, message)
}

fn prepare(db: &Arc<SqliteDb>) {
    // The open app does both at its start.
    crate::keys::start();
    crate::outlook::start();
    crate::alerts::Alerts::deliver_only(Arc::clone(db));
    orchevia_core::tools::refresh_search_environment();
    orchevia_core::tools::prefer_installed_agents();
    commands::keep_awake_as_chosen(db);
    orchevia_core::language::configure(orchevia_core::language::Language::of(db));
}

/// Ctrl+C, a closed terminal and a request to end all cancel the run.
#[cfg(unix)]
fn listen_for_stop(asked: &tokio::sync::mpsc::UnboundedSender<()>) {
    use tokio::signal::unix::{signal, SignalKind};
    for kind in [
        SignalKind::interrupt(),
        SignalKind::terminate(),
        SignalKind::hangup(),
    ] {
        if orchevia_core::process::ignores_signal(kind.as_raw_value()) {
            continue;
        }
        if let Ok(mut signals) = signal(kind) {
            let asked = asked.clone();
            tokio::spawn(async move {
                while signals.recv().await.is_some() {
                    if asked.send(()).is_err() {
                        break;
                    }
                }
            });
        }
    }
}

#[cfg(windows)]
fn listen_for_stop(asked: &tokio::sync::mpsc::UnboundedSender<()>) {
    use tokio::signal::windows;
    // One kind of signal, one type: only the names differ.
    macro_rules! listen {
        ($($kind:ident),+) => {$(
            if let Ok(mut signals) = windows::$kind() {
                let asked = asked.clone();
                tokio::spawn(async move {
                    while signals.recv().await.is_some() {
                        if asked.send(()).is_err() {
                            break;
                        }
                    }
                });
            }
        )+};
    }
    listen!(ctrl_c, ctrl_break, ctrl_close, ctrl_logoff, ctrl_shutdown);
}

/// Orchevia is a program with windows, so Windows gives it no console, not even
/// the one of the terminal that starts it. Use that one for a command. Output
/// that goes to a file or another program is connected already.
#[cfg(windows)]
pub fn use_console() {
    use windows_sys::Win32::Foundation::{
        GENERIC_READ, GENERIC_WRITE, HANDLE, INVALID_HANDLE_VALUE,
    };
    use windows_sys::Win32::Storage::FileSystem::{
        CreateFileW, GetFileType, FILE_SHARE_READ, FILE_SHARE_WRITE, FILE_TYPE_UNKNOWN,
        OPEN_EXISTING,
    };
    use windows_sys::Win32::System::Console::{
        AttachConsole, GetStdHandle, SetStdHandle, ATTACH_PARENT_PROCESS, STD_ERROR_HANDLE,
        STD_HANDLE, STD_OUTPUT_HANDLE,
    };
    let connected = |stream: STD_HANDLE| -> Option<HANDLE> {
        // SAFETY: both calls only ask about a handle of this process, and
        // answer for one that is missing or closed too.
        let handle: HANDLE = unsafe { GetStdHandle(stream) };
        (!handle.is_null()
            && handle != INVALID_HANDLE_VALUE
            && unsafe { GetFileType(handle) } != FILE_TYPE_UNKNOWN)
            .then_some(handle)
    };
    // Asked now, because the console takes the place of a file or a pipe too.
    let streams = [STD_OUTPUT_HANDLE, STD_ERROR_HANDLE].map(|stream| (stream, connected(stream)));
    // SAFETY: it takes no pointers. Without a console there, or with one of its
    // own, nothing changes.
    if unsafe { AttachConsole(ATTACH_PARENT_PROCESS) } == 0 {
        return;
    }
    let name: Vec<u16> = "CONOUT$\0".encode_utf16().collect();
    for (stream, before) in streams {
        if let Some(handle) = before {
            // SAFETY: the handle was open above and nothing here closes it.
            unsafe { SetStdHandle(stream, handle) };
            continue;
        }
        // SAFETY: the name ends in zero and lives during the call; the other
        // pointers are optional. The handle stays open until the process ends,
        // as standard output does.
        unsafe {
            let console = CreateFileW(
                name.as_ptr(),
                GENERIC_READ | GENERIC_WRITE,
                FILE_SHARE_READ | FILE_SHARE_WRITE,
                std::ptr::null(),
                OPEN_EXISTING,
                0,
                std::ptr::null_mut(),
            );
            if console != INVALID_HANDLE_VALUE {
                SetStdHandle(stream, console);
            }
        }
    }
}

/// In the open app: start the runs that commands ask for, and cancel the ones
/// they ask to cancel.
pub async fn serve(app: tauri::AppHandle) {
    let state = app.state::<AppState>();
    let mut seen = None;
    let mut busy = false;
    let mut swept = Instant::now();
    loop {
        tokio::time::sleep(POLL).await;
        if swept.elapsed() >= SWEEP {
            swept = Instant::now();
            close_stopped_runs(&state.db);
            state.engine.save_endings();
            // A workflow can do more by now than what the person allowed other
            // AIs, also when another app or a setting changed.
            if let Err(e) = orchevia_core::other_ais::settle(&state.db) {
                eprintln!("[other AIs] {e}");
            }
        }
        let Ok(changes) = state.db.outside_changes() else {
            continue;
        };
        if !busy && seen == Some(changes) {
            continue;
        }
        seen = Some(changes);
        busy = terminal::cancel_requested(&state.db, &state.engine);
        while let Ok(Some((id, request))) = state.db.take_run_request() {
            let answer = match request {
                Ok(request) => start(&state, request).await,
                Err(reason) => Err(reason),
            };
            if let Err(e) = state.db.answer_run_request(&id, &answer) {
                eprintln!("[terminal] {e}");
            }
        }
    }
}

/// The same steps as Run in the app.
async fn start(state: &AppState, request: RunRequest) -> Result<String, String> {
    if let RunTarget::Saved { id, .. } = &request.target {
        state.connector.before_start(&state.db, id).await?;
    }
    let workflow = request.target.workflow(&state.db)?;
    let started = match request.started_by {
        Some(by) => commands::start_for_ai(state, workflow, &request.inputs, &by),
        None => commands::start_saved(
            state,
            workflow,
            request.inputs,
            orchevia_core::run_controls::RunOptions::default(),
            None,
        ),
    };
    started.map(|started| started.run_id)
}
