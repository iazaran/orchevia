//! What may leave this computer. The rules are in
//! `orchevia_core::private_mode`.

use crate::commands::AppState;
use orchevia_core::engine::Preview;
use orchevia_core::private_mode::{self, Hidden, Privacy, SentText};
use orchevia_core::workflow::Workflow;
use std::collections::HashMap;
use std::sync::Arc;
use tauri::State;

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PrivacySettings {
    /// The choice for every workflow without its own.
    for_all: Privacy,
    /// How many own words are hidden. The words stay here.
    words: usize,
}

#[tauri::command]
pub fn privacy_settings(state: State<AppState>) -> PrivacySettings {
    PrivacySettings {
        for_all: private_mode::for_all(&state.db),
        words: private_mode::own_words(&state.db).len(),
    }
}

#[tauri::command]
pub fn save_privacy_default(state: State<AppState>, privacy: Privacy) -> Result<(), String> {
    private_mode::set_for_all(&state.db, privacy).map_err(|error| error.to_string())
}

/// "Always hide these words". Only for the person at this computer.
#[tauri::command]
pub fn own_hidden_words(state: State<AppState>) -> Vec<String> {
    private_mode::own_words(&state.db)
}

#[tauri::command]
pub fn save_own_hidden_words(
    state: State<AppState>,
    words: Vec<String>,
) -> Result<Vec<String>, String> {
    private_mode::set_own_words(&state.db, &words)
}

async fn look(
    state: &State<'_, AppState>,
    workflow: Workflow,
    node_id: String,
    inputs: HashMap<String, String>,
) -> Result<(Preview, Vec<Hidden>), String> {
    let db = Arc::clone(&state.db);
    tokio::task::spawn_blocking(move || {
        orchevia_core::engine::preview(&db, &workflow, &node_id, &inputs, true)
    })
    .await
    .map_err(|error| error.to_string())?
}

/// The text that the AI of a step gets, as a run would send it now.
#[tauri::command]
pub async fn preview_ai_text(
    state: State<'_, AppState>,
    workflow: Workflow,
    node_id: String,
    inputs: HashMap<String, String>,
) -> Result<Preview, String> {
    Ok(look(&state, workflow, node_id, inputs).await?.0)
}

/// The values behind the stand-ins of that text.
#[tauri::command]
pub async fn preview_hidden_values(
    state: State<'_, AppState>,
    workflow: Workflow,
    node_id: String,
    inputs: HashMap<String, String>,
) -> Result<Vec<Hidden>, String> {
    Ok(look(&state, workflow, node_id, inputs).await?.1)
}

/// What the AI of one try of a step really got.
#[tauri::command]
pub fn sent_to_ai(
    state: State<AppState>,
    run_id: String,
    result_id: i64,
) -> Result<Vec<SentText>, String> {
    let sent = state.db.sent_texts(&run_id, result_id);
    sent.map_err(|error| error.to_string())
}

/// The values behind the stand-ins in those texts.
#[tauri::command]
pub fn hidden_from_ai(
    state: State<AppState>,
    run_id: String,
    result_id: i64,
) -> Result<Vec<Hidden>, String> {
    let hidden = state.db.hidden_in(&run_id, result_id);
    hidden.map_err(|error| error.to_string())
}
