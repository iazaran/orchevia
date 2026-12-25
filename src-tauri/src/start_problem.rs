//! The window that opens when the database cannot be opened. It works without
//! `AppState`: nothing else of the app runs then.

use orchevia_core::backup::{self, BackupSummary};
use orchevia_core::start_problem::StartProblem;
use tauri::Manager;

/// The page that `src/main.tsx` shows for this.
const PAGE: &str = "index.html#start-problem";
/// Its heading. `scripts/verify-linux-install.sh` tells this window from the
/// one of the app by it.
const TITLE: &str = "Orchevia could not open your data";

/// Keep the problem for the window, and open the window.
pub(crate) fn show(app: &tauri::App, problem: StartProblem) -> tauri::Result<()> {
    app.manage(problem);
    for config in &app.config().app.windows {
        let mut config = config.clone();
        config.url = tauri::WebviewUrl::App(PAGE.into());
        config.title = TITLE.into();
        tauri::WebviewWindowBuilder::from_config(app.handle(), &config)?
            .browser_accelerator_keys(false)
            .build()?;
    }
    Ok(())
}

/// These commands replace the database without asking what still works with it,
/// so they are only for an app that has none.
fn has_problem(app: &tauri::AppHandle) -> Result<(), String> {
    match app.try_state::<StartProblem>() {
        Some(_) => Ok(()),
        None => Err("Orchevia has started. Use Backup in Settings.".into()),
    }
}

/// `None` in an app that has started.
#[tauri::command]
pub fn start_problem(app: tauri::AppHandle) -> Option<StartProblem> {
    let problem = app.try_state::<StartProblem>()?;
    Some(StartProblem::clone(&problem))
}

/// Check a copy that Orchevia made itself. Nothing is replaced before
/// `restore_backup`.
#[tauri::command]
pub async fn choose_automatic_copy(
    app: tauri::AppHandle,
    name: String,
) -> Result<BackupSummary, String> {
    has_problem(&app)?;
    tauri::async_runtime::spawn_blocking(move || {
        backup::prepare_automatic(
            &crate::default_db_path(&app),
            &name,
            orchevia_core::updates::current_version(),
        )
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Restart, for a problem that the person has solved.
#[tauri::command]
pub fn start_again(app: tauri::AppHandle) -> Result<(), String> {
    has_problem(&app)?;
    app.restart()
}

/// Keep the damaged file aside and restart without workflows.
#[tauri::command]
pub fn start_empty(app: tauri::AppHandle) -> Result<(), String> {
    has_problem(&app)?;
    backup::start_empty(&crate::default_db_path(&app))?;
    app.restart()
}
