//! `orchevia run`, `list` and `status` (see `orchevia_core::terminal`), and the
//! part of the open app that does what they ask.

use std::time::{Duration, Instant};

use orchevia_core::db::SqliteDb;
use orchevia_core::ownership::close_stopped_runs;
use orchevia_core::run_requests::{RunRequest, RunTarget};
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
            "The home folder is not known. Set HOME, then try again.",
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
        if matches!(invocation, Invocation::Run(_)) {
            listen_for_stop(&asked);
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

/// End a command that did nothing, and say why.
pub fn refuse(json: bool, code: i32, message: &str) -> i32 {
    let (mut out, mut err) = (std::io::stdout(), std::io::stderr());
    terminal::report_problem(&mut out, &mut err, json, code, message)
}

fn prepare(db: &SqliteDb) {
    orchevia_core::tools::refresh_search_environment();
    orchevia_core::tools::prefer_installed_agents();
    commands::keep_awake_as_chosen(db);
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

#[cfg(not(unix))]
fn listen_for_stop(asked: &tokio::sync::mpsc::UnboundedSender<()>) {
    let asked = asked.clone();
    tokio::spawn(async move {
        while tokio::signal::ctrl_c().await.is_ok() && asked.send(()).is_ok() {}
    });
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
    commands::start_saved(
        state,
        request.target.workflow(&state.db)?,
        request.inputs,
        orchevia_core::run_controls::RunOptions::default(),
    )
    .map(|started| started.run_id)
}
