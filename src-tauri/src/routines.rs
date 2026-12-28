//! Workflows that go to somebody else, or come from there, in one file
//! (`orchevia_core::routine`).

use std::sync::Arc;

use orchevia_core::db::StoredWorkflow;
use orchevia_core::engine::Engine;
use orchevia_core::examples::Example;
use orchevia_core::language::Language;
use orchevia_core::routine::{self, made_up, pack, proof, Opened};
use orchevia_core::templates::samples;
use tauri::State;

use crate::commands::AppState;

type Result<T> = std::result::Result<T, String>;

fn engine(state: &AppState) -> Engine {
    Engine::new(Arc::clone(&state.db), state.cancel.clone())
}

/// Make the file of a workflow, as far as nothing is left to decide. Nothing is
/// saved or sent: the person saves the text.
#[tauri::command]
pub async fn make_routine(
    state: State<'_, AppState>,
    workflow_id: String,
    wish: pack::Wish,
) -> Result<pack::Made> {
    let stored = state.db.get_workflow(&workflow_id);
    let stored = stored.map_err(|e| e.to_string())?;
    let workflow = stored.ok_or("This workflow was deleted.")?.definition;
    pack::make(&engine(&state), &workflow, &wish).await
}

/// Read a file. Nothing of it is saved, and nothing of it runs.
#[tauri::command]
pub fn open_routine(file: String) -> Result<Opened> {
    routine::open(&file)
}

/// Go through the examples of a file, without anything of this computer.
#[tauri::command]
pub async fn try_routine(file: String) -> Result<proof::Proof> {
    let opened = routine::open(&file)?;
    proof::go(&opened.workflow, &opened.routine).await
}

/// Add the workflow of a file. It has nothing on and nothing chosen.
#[tauri::command]
pub async fn add_routine(state: State<'_, AppState>, file: String) -> Result<StoredWorkflow> {
    let stored = routine::arrive::add(&engine(&state), &file).await?;
    state.connector.after_save(&state.db).await;
    Ok(stored)
}

/// Give a workflow that a template just made the made-up examples of it. No AI
/// is asked for them, and nothing is sent.
#[tauri::command]
pub async fn add_template_samples(
    state: State<'_, AppState>,
    workflow_id: String,
    template_id: String,
) -> Result<usize> {
    samples::add(&engine(&state), &workflow_id, &template_id).await
}

/// Go through the first made-up example of a template. Nothing is saved, asked
/// or sent.
#[tauri::command]
pub async fn try_template_sample(
    state: State<'_, AppState>,
    template_id: String,
) -> Result<samples::Tried> {
    samples::try_first(&template_id, Language::of(&state.db)).await
}

/// The file that a workflow came from.
#[tauri::command]
pub fn routine_file(state: State<AppState>, workflow_id: String) -> Result<Option<String>> {
    let file = state.db.routine_file(&workflow_id);
    file.map_err(|e| e.to_string())
}

/// The values of an example that look private, with a made-up one for each.
#[tauri::command]
pub fn example_words(state: State<AppState>, id: String) -> Result<Vec<made_up::Word>> {
    made_up::words(&state.db, &id)
}

/// A new example with other values. The real one stays as it is.
#[tauri::command]
pub async fn make_up_example(
    state: State<'_, AppState>,
    id: String,
    name: String,
    words: Vec<made_up::Word>,
) -> Result<Example> {
    made_up::make(&engine(&state), &id, &name, &words).await
}
