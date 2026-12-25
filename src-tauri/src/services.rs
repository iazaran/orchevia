//! Online services by name (`orchevia_core::services`) for the interface.

use orchevia_core::app_registry::{self, RegistryApp};
use orchevia_core::direct::{self, Card, Connection, LocalAi, ModelInfo};
use orchevia_core::services::{self, ActionForm, Found, ServiceInfo};
use tauri::{AppHandle, Manager};

type Result<T> = std::result::Result<T, String>;

/// What was read is kept here, so the next look is quick and works offline.
fn folder(app: &AppHandle) -> Result<std::path::PathBuf> {
    app.path()
        .app_cache_dir()
        .map(|cache| cache.join("services"))
        .map_err(|_| "The folder for temporary files cannot be found.".into())
}

#[tauri::command]
pub async fn find_services(app: AppHandle, query: String) -> Result<Vec<ServiceInfo>> {
    services::find(&folder(&app)?, &query).await
}

#[tauri::command]
pub async fn open_service(app: AppHandle, source: String, query: String) -> Result<Found> {
    services::look(&folder(&app)?, &source, &query).await
}

#[tauri::command]
pub async fn service_action(
    app: AppHandle,
    source: String,
    id: String,
    asked: bool,
) -> Result<Option<ActionForm>> {
    services::action(&folder(&app)?, &source, &id, asked).await
}

/// Apps from the public registry, for a person to look over.
#[tauri::command]
pub async fn find_registry_apps(query: String) -> Result<Vec<RegistryApp>> {
    app_registry::search(&query).await
}

/// The models that an AI service offers with a saved key.
#[tauri::command]
pub async fn list_ai_models(connection: Connection) -> Result<Vec<ModelInfo>> {
    direct::models(&connection).await
}

/// What an agent of another system says about itself. It gets no task.
#[tauri::command]
pub async fn look_up_agent(connection: Connection) -> Result<Card> {
    direct::look_up(&connection).await
}

/// AI programs that answer on this computer right now.
#[tauri::command]
pub async fn find_local_ai() -> Result<Vec<LocalAi>> {
    Ok(direct::find_local().await)
}
