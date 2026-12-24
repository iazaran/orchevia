//! Which workflows other AIs may start. The rules are in
//! `orchevia_core::other_ais`.

use crate::commands::AppState;
use orchevia_core::db::SqliteDb;
use orchevia_core::other_ais::{self, Overview};
use std::sync::Arc;
use tauri::State;

/// It reads every workflow, so not on the thread of the window.
async fn apart(
    state: State<'_, AppState>,
    work: impl FnOnce(&SqliteDb) -> Result<Overview, String> + Send + 'static,
) -> Result<Overview, String> {
    let db = Arc::clone(&state.db);
    tauri::async_runtime::spawn_blocking(move || work(&db))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn other_ais(state: State<'_, AppState>) -> Result<Overview, String> {
    apart(state, other_ais::overview).await
}

#[tauri::command]
pub async fn switch_other_ai(
    state: State<'_, AppState>,
    workflow_id: String,
    on: bool,
) -> Result<Overview, String> {
    apart(state, move |db| other_ais::switch(db, &workflow_id, on)).await
}

#[tauri::command]
pub async fn save_other_ai_limit(
    state: State<'_, AppState>,
    per_day: u32,
) -> Result<Overview, String> {
    apart(state, move |db| other_ais::set_per_day(db, per_day)).await
}
