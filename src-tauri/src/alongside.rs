//! Commands for working alongside the person (`orchevia_core::alongside`).
//! What such an observation may do is decided there.

use crate::commands::AppState;
use orchevia_core::alongside::{Glance, ItemView, Plan, Say, Terms, View};
use orchevia_core::engine::plainly;
use orchevia_core::examples::Example;
use tauri::State;

/// What the person would agree to. Nothing of theirs is read for it.
#[tauri::command]
pub async fn alongside_terms(state: State<'_, AppState>, plan: Plan) -> Result<Terms, String> {
    state.engine.alongside_terms(plan).map_err(plainly)
}

/// Begin or go on, after a yes to exactly these terms.
#[tauri::command]
pub async fn start_alongside(
    state: State<'_, AppState>,
    plan: Plan,
    fingerprint: String,
    keep: bool,
) -> Result<Glance, String> {
    let begun = state.engine.start_alongside(plan, &fingerprint, keep);
    let glance = begun.await.map_err(plainly)?;
    state.alongside_wake.notify_one();
    Ok(glance)
}

#[tauri::command]
pub fn list_alongside(state: State<AppState>) -> Result<Vec<Glance>, String> {
    state.db.list_alongside().map_err(|e| e.to_string())
}

#[tauri::command]
pub fn get_alongside(state: State<AppState>, id: String) -> Result<Option<View>, String> {
    state.db.get_alongside(&id).map_err(|e| e.to_string())
}

/// What the person did with one item, in their own words or in one tap.
#[tauri::command]
pub fn answer_alongside(
    state: State<AppState>,
    id: String,
    item_id: String,
    say: Say,
) -> Result<ItemView, String> {
    let answered = state.db.answer_alongside(&id, &item_id, &say);
    answered.map_err(|e| e.to_string())
}

#[tauri::command]
pub fn keep_alongside_example(
    state: State<AppState>,
    id: String,
    item_id: String,
) -> Result<Example, String> {
    let kept = state.db.keep_alongside_example(&id, &item_id);
    kept.map_err(|e| e.to_string())
}

#[tauri::command]
pub fn paste_alongside(state: State<AppState>, id: String, text: String) -> Result<Glance, String> {
    let glance = state.db.paste_alongside(&id, &text);
    let glance = glance.map_err(|e| e.to_string())?;
    state.alongside_wake.notify_one();
    Ok(glance)
}

#[tauri::command]
pub fn stop_alongside(state: State<AppState>, id: String) -> Result<Glance, String> {
    state.engine.stop_alongside(&id).map_err(plainly)
}

/// Really deletes the suggestions, the texts and the observation.
#[tauri::command]
pub fn discard_alongside(state: State<AppState>, id: String) -> Result<bool, String> {
    state.engine.discard_alongside(&id).map_err(plainly)
}

/// After the person saved a real automation for it. `work`: what came during
/// the comparison is worked on now. Otherwise it counts as done.
#[tauri::command]
pub async fn hand_over_alongside(
    state: State<'_, AppState>,
    id: String,
    watcher_id: String,
    work: bool,
) -> Result<Glance, String> {
    let handed = state.engine.hand_over_alongside(&id, &watcher_id, work);
    let glance = handed.await.map_err(plainly)?;
    state.scheduler_wake.notify_one();
    Ok(glance)
}
