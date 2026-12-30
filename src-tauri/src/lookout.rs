//! What is new in a folder or on a site, without setup. Everything is decided
//! in `orchevia_core::lookout`.
use crate::commands::AppState;
use orchevia_core::lookout::{self, Looked, Lookout, Missed, PlaceKind, Repeat};
use orchevia_core::schedule::Watcher;
use tauri::State;

#[tauri::command]
pub async fn look_for_new(
    state: State<'_, AppState>,
    kind: PlaceKind,
    place: String,
) -> Result<Looked, String> {
    lookout::look(&state.db, kind, &place).await
}

#[tauri::command]
pub fn list_lookouts(state: State<AppState>) -> Result<Vec<Lookout>, String> {
    lookout::list(&state.db)
}

#[tauri::command]
pub async fn forget_lookout(
    state: State<'_, AppState>,
    kind: PlaceKind,
    place: String,
) -> Result<(), String> {
    lookout::forget(&state.db, kind, &place).await
}

#[tauri::command]
pub async fn repeat_lookout(
    state: State<'_, AppState>,
    kind: PlaceKind,
    place: String,
) -> Result<Repeat, String> {
    let repeat = lookout::repeat(&state.db, kind, &place).await?;
    state.scheduler_wake.notify_one();
    Ok(repeat)
}

/// What came while a watcher was paused. Nothing is recorded or started.
#[tauri::command]
pub async fn missed_by_watcher(state: State<'_, AppState>, id: String) -> Result<Missed, String> {
    lookout::missed(&state.db, &id).await
}

/// `tell`: what came in the pause goes on its way too.
#[tauri::command]
pub async fn resume_watcher(
    state: State<'_, AppState>,
    id: String,
    tell: bool,
    expected: Option<Watcher>,
) -> Result<Watcher, String> {
    let watcher = lookout::resume_if_unchanged(&state.db, &id, tell, expected.as_ref()).await?;
    state.scheduler_wake.notify_one();
    Ok(watcher)
}
