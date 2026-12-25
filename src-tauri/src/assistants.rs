//! Commands for the ready-made assistants (`orchevia_core::assistants`).

use crate::commands::{start_saved, AppState, RunStarted};
use orchevia_core::assistants::{
    self, AssistantView, Assistants, Business, Changed, Chosen, Seen, SetUp,
};
use tauri::State;

type Result<T> = std::result::Result<T, String>;

#[tauri::command]
pub fn list_assistants(state: State<AppState>) -> Result<Assistants> {
    assistants::list(&state.db).map_err(|e| e.to_string())
}

/// Make the workflows of the chosen jobs. Nothing starts.
#[tauri::command]
pub async fn set_up_assistant(state: State<'_, AppState>, plan: SetUp) -> Result<AssistantView> {
    let made = assistants::set_up(&state.engine, &plan).await?;
    state.connector.after_save(&state.db).await;
    Ok(made)
}

/// What the assistants know, from the next run on.
#[tauri::command]
pub fn save_business_knowledge(
    state: State<AppState>,
    business: Business,
    id: Option<String>,
    extra: String,
) -> Result<Assistants> {
    assistants::save_knowledge(&state.db, &business, id.as_deref(), &extra)
}

/// The columns of a table that the person chose. Nothing of it is kept.
#[tauri::command]
pub async fn look_at_table(path: String) -> Result<Vec<Seen>> {
    tokio::task::spawn_blocking(move || assistants::look_at_table(&path))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn choose_assistant_table(
    state: State<'_, AppState>,
    chosen: Chosen,
) -> Result<Assistants> {
    let db = std::sync::Arc::clone(&state.db);
    let list = tokio::task::spawn_blocking(move || {
        assistants::choose_table(&db, &chosen)?;
        assistants::list(&db).map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| e.to_string())??;
    state.connector.after_save(&state.db).await;
    Ok(list)
}

/// Turn off what starts its jobs, or turn on again what this turned off.
#[tauri::command]
pub fn pause_assistant(state: State<AppState>, id: String, paused: bool) -> Result<Changed> {
    let changed = assistants::pause(&state.engine, &id, paused)?;
    state.scheduler_wake.notify_one();
    Ok(changed)
}

#[tauri::command]
pub async fn remove_assistant(
    state: State<'_, AppState>,
    id: String,
    keep_workflows: bool,
) -> Result<Assistants> {
    let removed = assistants::remove(&state.engine, &id, keep_workflows).await;
    state.connector.after_save(&state.db).await;
    removed?;
    assistants::list(&state.db).map_err(|e| e.to_string())
}

/// One run of a normal workflow, with what the assistant knows and its limits.
#[tauri::command]
pub async fn give_assistant_task(
    state: State<'_, AppState>,
    id: String,
    task: String,
    files: Vec<String>,
) -> Result<RunStarted> {
    let (workflow, inputs) = assistants::task(&state.db, &id, &task, &files)?;
    let made = workflow.id.clone();
    start_saved(&state, workflow, inputs, Default::default(), None).inspect_err(|_| {
        let _ = orchevia_core::once::forget(&state.db, &made);
    })
}
