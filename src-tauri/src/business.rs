//! What the interface may do with business apps (`orchevia_core::business`).
//! A key goes in once and never comes back out.

use std::collections::HashMap;
use std::sync::Arc;

use orchevia_core::business::{self, AppAction, ConnectionInfo, NewConnection, Saved, Tried};
use tauri::State;

use crate::commands::AppState;

type Result<T> = std::result::Result<T, String>;

/// Every connection, the accounts of Microsoft too. Never a key.
#[tauri::command]
pub fn list_app_connections(state: State<'_, AppState>) -> Result<Vec<ConnectionInfo>> {
    business::list(&state.db)
}

/// Look whether the key opens the app, and keep both.
#[tauri::command]
pub async fn save_app_connection(
    state: State<'_, AppState>,
    connection: NewConnection,
) -> Result<Saved> {
    business::save(&state.db, connection).await
}

/// Look whether a connection still works, and which companies it opens.
#[tauri::command]
pub async fn check_app_connection(
    state: State<'_, AppState>,
    app: String,
    name: String,
) -> Result<Saved> {
    business::check(&state.db, &app, &name).await
}

#[tauri::command]
pub async fn choose_app_company(
    state: State<'_, AppState>,
    app: String,
    name: String,
    company: String,
) -> Result<ConnectionInfo> {
    business::choose_company(&state.db, &app, &name, &company).await
}

/// Forget a connection and its key.
#[tauri::command]
pub async fn remove_app_connection(
    state: State<'_, AppState>,
    app: String,
    name: String,
) -> Result<()> {
    business::remove(&state.db, &app, &name).await
}

/// Start the sign-in of an app that has no key to paste, and return its page.
/// The interface opens it in the browser of the person.
#[tauri::command]
pub async fn begin_app_sign_in(
    state: State<'_, AppState>,
    connection: NewConnection,
) -> Result<String> {
    business::begin_sign_in(&Arc::clone(&state.db), connection).await
}

/// Wait until the person is done in the browser. `None`: it was cancelled.
#[tauri::command]
pub async fn finish_app_sign_in() -> Result<Option<Saved>> {
    business::finish_sign_in().await
}

#[tauri::command]
pub fn cancel_app_sign_in() {
    business::cancel_sign_in();
}

/// Run a reading action once, for "Try it".
#[tauri::command]
pub async fn try_app_action(
    state: State<'_, AppState>,
    action: AppAction,
    vars: HashMap<String, String>,
) -> Result<Tried> {
    business::try_it(&state.db, &action, &vars).await
}
