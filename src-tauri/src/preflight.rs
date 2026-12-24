//! The check before a workflow runs. The rules are in
//! `orchevia_core::preflight`; these commands only read.

use crate::commands::AppState;
use orchevia_core::db::SqliteDb;
use orchevia_core::preflight::{
    check, connect, contacts, watch, Depth, Finding, Report, StartedBy, Starter,
};
use orchevia_core::workflow::Workflow;
use std::collections::HashMap;
use std::sync::Arc;
use tauri::State;

/// A folder on a slow disk or a program that starts slowly holds up nobody.
async fn beside<T: Send + 'static>(
    state: &State<'_, AppState>,
    look: impl FnOnce(&SqliteDb) -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    let db = Arc::clone(&state.db);
    tokio::task::spawn_blocking(move || look(&db))
        .await
        .map_err(|error| error.to_string())?
}

/// What this workflow needs and does not find. `programs`: also ask the
/// programs that Orchevia knows for their version.
#[tauri::command]
pub async fn preflight(
    state: State<'_, AppState>,
    workflow: Workflow,
    by: Starter,
    programs: bool,
) -> Result<Report, String> {
    let depth = if programs {
        Depth::Programs
    } else {
        Depth::Quiet
    };
    beside(&state, move |db| Ok(check(db, &workflow, by.by(), depth))).await
}

/// The same for what is saved, so it also suits a browser that may only look:
/// nobody can ask about a folder that no workflow names.
#[tauri::command]
pub async fn preflight_saved(
    state: State<'_, AppState>,
    workflow_id: String,
    schedule_id: Option<String>,
    watcher_id: Option<String>,
) -> Result<Report, String> {
    beside(&state, move |db| {
        let text = |error: orchevia_core::db::DbError| error.to_string();
        let workflow = db.get_workflow(&workflow_id).map_err(text)?;
        let workflow = workflow.ok_or("This workflow is not there any more.")?;
        let look = |by: StartedBy<'_>| check(db, &workflow.definition, by, Depth::Quiet);
        let gone = "This automation is not there any more.";
        if let Some(id) = schedule_id {
            let schedule = db.get_schedule(&id).map_err(text)?.ok_or(gone)?;
            return Ok(look(StartedBy::Schedule(&schedule)));
        }
        if let Some(id) = watcher_id {
            let watcher = db.get_watcher(&id).map_err(text)?.ok_or(gone)?;
            return Ok(look(StartedBy::Watcher(&watcher)));
        }
        Ok(look(StartedBy::Person(&HashMap::new())))
    })
    .await
}

/// After a click: whether the services answer. `seen` are the names that the
/// person was shown; nobody else is asked.
#[tauri::command]
pub async fn preflight_connect(
    state: State<'_, AppState>,
    workflow: Workflow,
    by: Starter,
    seen: Vec<String>,
) -> Result<Vec<Finding>, String> {
    let ask = beside(&state, move |db| {
        Ok(contacts(db, &workflow, by.by(), &seen))
    })
    .await?;
    connect::connect(ask).await
}

/// The problems of schedules and watchers that are in the Inbox.
#[tauri::command]
pub fn start_warnings(state: State<AppState>) -> Result<Vec<watch::Warning>, String> {
    watch::warnings(&state.db)
}
