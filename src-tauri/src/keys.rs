//! The credential store behind the saved keys (`orchevia_core::keys`), what
//! the interface may do with them, and the tries in the editor of a step that
//! uses one. A value goes in and never comes back.

use std::collections::HashMap;
use std::sync::atomic::AtomicBool;
use std::sync::Arc;
use std::time::Duration;

use orchevia_core::einvoice;
use orchevia_core::keys::{self, KeyInfo, Vault};
use orchevia_core::web_request::{self, Answer, WebRequest};
use tauri::State;

use crate::commands::AppState;

type Result<T> = std::result::Result<T, String>;

const LOCKED: &str =
    "The credential store of this computer is locked or not available. Unlock it and try again.";

struct Keychain;

impl Keychain {
    fn entry(name: &str) -> Result<keyring::Entry> {
        if cfg!(test) {
            return Err("Tests never open the credential store of this computer.".into());
        }
        keyring::Entry::new("dev.orchevia.app.keys", name).map_err(|_| LOCKED.to_string())
    }
}

impl Vault for Keychain {
    fn read(&self, name: &str) -> Result<Option<String>> {
        match Self::entry(name)?.get_password() {
            Ok(secret) => Ok(Some(secret)),
            Err(keyring::Error::NoEntry) => Ok(None),
            Err(_) => Err(LOCKED.into()),
        }
    }
    fn write(&self, name: &str, secret: &str) -> Result<()> {
        Self::entry(name)?
            .set_password(secret)
            .map_err(|_| LOCKED.into())
    }
    fn remove(&self, name: &str) -> Result<()> {
        match Self::entry(name)?.delete_credential() {
            Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
            Err(_) => Err(LOCKED.into()),
        }
    }
}

/// Runs read keys from the credential store of this computer from now on.
pub fn start() {
    keys::set_vault(Arc::new(Keychain));
}

/// The store may wait for the person to unlock it, so never on the UI thread.
async fn apart<T: Send + 'static>(work: impl FnOnce() -> Result<T> + Send + 'static) -> Result<T> {
    tauri::async_runtime::spawn_blocking(work)
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
pub fn list_keys(state: State<'_, AppState>) -> Result<Vec<KeyInfo>> {
    keys::list(&state.db)
}

#[tauri::command]
pub async fn save_key(
    state: State<'_, AppState>,
    name: String,
    value: Option<String>,
    hosts: Vec<String>,
) -> Result<KeyInfo> {
    let db = Arc::clone(&state.db);
    apart(move || keys::save(&db, &name, value.as_deref(), &hosts)).await
}

/// Let a key go to one more address.
#[tauri::command]
pub async fn allow_key_host(
    state: State<'_, AppState>,
    name: String,
    host: String,
) -> Result<KeyInfo> {
    let db = Arc::clone(&state.db);
    apart(move || keys::allow(&db, &name, &host)).await
}

#[tauri::command]
pub async fn delete_key(state: State<'_, AppState>, name: String) -> Result<()> {
    let db = Arc::clone(&state.db);
    apart(move || keys::remove(&db, &name)).await
}

/// Send the request of a step once, to see what comes back before a run.
#[tauri::command]
pub async fn try_web_request(request: WebRequest, vars: HashMap<String, String>) -> Result<Answer> {
    if let Some(why) = web_request::no_try(&request) {
        return Err(why.into());
    }
    let limit = Duration::from_secs(30);
    let flag = Arc::new(AtomicBool::new(false));
    let reach = web_request::Reach {
        typed: true,
        ..Default::default()
    };
    web_request::send(
        &request,
        &vars,
        limit,
        1,
        |_| Duration::ZERO,
        &flag,
        reach,
        None,
    )
    .await
    .map_err(|failed| failed.message)
}

/// Read an e-invoice in the editor: a pasted text or a file in base64, or the
/// sample when there is neither.
#[tauri::command]
pub fn try_invoice(
    name: String,
    text: String,
    file: Option<String>,
    rules: einvoice::Rules,
) -> Result<einvoice::TriedInvoice> {
    einvoice::try_reading(&name, &text, file.as_deref(), rules)
}

/// Make an e-invoice from sample data in the editor. Nothing is saved.
/// `has_language`: the workflow has a language of the results, so its columns
/// can have names in every language. An older browser does not say it.
#[tauri::command]
pub fn try_new_invoice(
    text: String,
    invoice: einvoice::InvoiceWork,
    has_language: Option<bool>,
) -> Result<einvoice::TriedNew> {
    let names = einvoice::Names::for_results(has_language.unwrap_or(false));
    einvoice::try_making(&text, &invoice, names)
}

/// How many items a step with **Only new items** remembers.
#[tauri::command]
pub fn seen_items(
    state: State<'_, AppState>,
    workflow_id: String,
    node_id: String,
) -> Result<usize> {
    let seen = state.db.seen_items(&workflow_id, &node_id, "");
    seen.map(|items| items.len()).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn forget_items(
    state: State<'_, AppState>,
    workflow_id: String,
    node_id: String,
) -> Result<usize> {
    state
        .db
        .forget_items(&workflow_id, &node_id)
        .map_err(|e| e.to_string())
}
