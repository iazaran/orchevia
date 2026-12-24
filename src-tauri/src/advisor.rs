//! Commands for the advisor (`orchevia_core::advisor`). What a look may read
//! and what stays of it is decided there.

use crate::commands::AppState;
use orchevia_core::advisor::{
    self, AskAi, Change, Evidence, Looked, Place, Split, State as Advice,
};
use orchevia_core::engine::CancellationRegistry;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use tauri::State;

const LOOK: &str = "advisor-look";
const SPLIT: &str = "advisor-split";

/// One look or question at a time, which can be stopped.
struct Turn {
    name: &'static str,
    registry: CancellationRegistry,
    stop: Arc<AtomicBool>,
}

impl Turn {
    fn begin(state: &AppState, name: &'static str) -> Self {
        // Another window gave up on the last one, so that one ends.
        state.cancel.cancel(name);
        state.cancel.remove(name);
        Self {
            name,
            registry: state.cancel.clone(),
            stop: state.cancel.flag_for(name),
        }
    }
}

impl Drop for Turn {
    fn drop(&mut self) {
        // A newer one keeps its own.
        if !self.stop.load(Ordering::SeqCst) {
            self.registry.remove(self.name);
        }
    }
}

async fn apart<T: Send + 'static>(
    work: impl FnOnce() -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(work)
        .await
        .map_err(|error| format!("The advisor stopped: {error}"))?
}

/// What the advisor knows so far. Nothing is looked at for it.
#[tauri::command]
pub async fn get_advice(state: State<'_, AppState>) -> Result<Advice, String> {
    let db = state.db.clone();
    apart(move || advisor::state(&db).map_err(|error| error.to_string())).await
}

/// The lines behind one task, if the person kept them.
#[tauri::command]
pub fn advisor_evidence(state: State<AppState>, task: String) -> Result<Vec<Evidence>, String> {
    (state.db.advisor_evidence(&task)).map_err(|error| error.to_string())
}

/// One look at the one place that the person allowed with this click.
#[tauri::command]
pub async fn look_with_advisor(
    state: State<'_, AppState>,
    place: Place,
    keep: bool,
) -> Result<Looked, String> {
    let turn = Turn::begin(&state, LOOK);
    let (db, stop) = (state.db.clone(), Arc::clone(&turn.stop));
    // A folder and a table are read without a pause, so not on this thread.
    apart(move || tauri::async_runtime::block_on(advisor::look(&db, place, keep, &stop))).await
}

#[tauri::command]
pub fn stop_advisor(state: State<AppState>) -> bool {
    let look = state.cancel.cancel(LOOK);
    state.cancel.cancel(SPLIT) || look
}

#[tauri::command]
pub async fn change_advice(state: State<'_, AppState>, change: Change) -> Result<Advice, String> {
    let db = state.db.clone();
    apart(move || {
        db.change_advisor(change, chrono::Utc::now())
            .and_then(|()| advisor::state(&db))
            .map_err(|error| error.to_string())
    })
    .await
}

/// Really deletes everything that the advisor kept.
#[tauri::command]
pub async fn forget_advice(state: State<'_, AppState>) -> Result<Advice, String> {
    state.cancel.cancel(LOOK);
    let db = state.db.clone();
    apart(move || {
        db.forget_advisor()
            .and_then(|()| advisor::state(&db))
            .map_err(|error| error.to_string())
    })
    .await
}

/// The steps of a described process, by rules on this computer.
#[tauri::command]
pub fn split_process(text: String) -> Result<Split, String> {
    advisor::split(&text)
}

/// The text of a document that the person picked for this.
#[tauri::command]
pub async fn read_process_document(path: String) -> Result<String, String> {
    apart(move || advisor::read_document(&path)).await
}

/// The same by the AI that the person said yes to.
#[tauri::command]
pub async fn split_process_with_ai(
    state: State<'_, AppState>,
    ask: AskAi,
) -> Result<Split, String> {
    let turn = Turn::begin(&state, SPLIT);
    let (db, stop) = (state.db.clone(), Arc::clone(&turn.stop));
    apart(move || advisor::ask_ai(&db, &ask, &stop)).await
}
