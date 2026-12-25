//! The credential store behind connected Outlook mailboxes
//! (`orchevia_core::outlook`), and what the interface may do with them. What
//! opens a mailbox never leaves this process, not even to the interface.

use std::sync::Arc;

use orchevia_core::keys::Vault;
use orchevia_core::outlook::{self, AccountInfo, App, DraftNow, Folder, Setup};
use tauri::State;

use crate::commands::AppState;

type Result<T> = std::result::Result<T, String>;

const LOCKED: &str =
    "The credential store of this computer is locked or not available. Unlock it and try again.";

struct Mailboxes;

fn entry(name: &str) -> keyring::Result<keyring::Entry> {
    if cfg!(test) {
        return Err(keyring::Error::NoStorageAccess(
            "Tests never open the credential store of this computer.".into(),
        ));
    }
    keyring::Entry::new("dev.orchevia.app.mail", name)
}

/// Windows takes only short secrets, and Microsoft's can be longer.
#[cfg(windows)]
mod short {
    use super::entry;
    use crate::connection::pieces::{self, Entries};
    use keyring::Result;

    struct Credentials;

    impl Entries for Credentials {
        fn read(&self, name: &str) -> Result<Vec<u8>> {
            entry(name)?.get_secret()
        }
        fn write(&self, name: &str, value: &[u8]) -> Result<()> {
            entry(name)?.set_secret(value)
        }
        fn delete(&self, name: &str) -> Result<()> {
            entry(name)?.delete_credential()
        }
    }

    pub fn read(name: &str) -> Result<String> {
        pieces::get(&Credentials, name)
    }
    pub fn write(name: &str, secret: &str) -> Result<()> {
        pieces::put(&Credentials, name, secret)
    }
    pub fn remove(name: &str) -> Result<()> {
        pieces::delete(&Credentials, name)
    }
}

#[cfg(not(windows))]
mod short {
    use super::entry;
    use keyring::Result;

    pub fn read(name: &str) -> Result<String> {
        entry(name)?.get_password()
    }
    pub fn write(name: &str, secret: &str) -> Result<()> {
        entry(name)?.set_password(secret)
    }
    pub fn remove(name: &str) -> Result<()> {
        entry(name)?.delete_credential()
    }
}

impl Vault for Mailboxes {
    fn read(&self, name: &str) -> Result<Option<String>> {
        match short::read(name) {
            Ok(secret) => Ok(Some(secret)),
            Err(keyring::Error::NoEntry) => Ok(None),
            Err(_) => Err(LOCKED.into()),
        }
    }
    fn write(&self, name: &str, secret: &str) -> Result<()> {
        short::write(name, secret).map_err(|_| LOCKED.into())
    }
    fn remove(&self, name: &str) -> Result<()> {
        match short::remove(name) {
            Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
            Err(_) => Err(LOCKED.into()),
        }
    }
}

/// Mailboxes open with the credential store of this computer from now on.
pub fn start() {
    outlook::set_vault(Arc::new(Mailboxes));
}

#[tauri::command]
pub fn outlook_setup(state: State<'_, AppState>) -> Result<Setup> {
    outlook::setup(&state.db)
}

#[tauri::command]
pub fn save_outlook_app(state: State<'_, AppState>, own: App) -> Result<Setup> {
    outlook::save_app(&state.db, own)
}

#[tauri::command]
pub fn list_outlook_accounts(state: State<'_, AppState>) -> Result<Vec<AccountInfo>> {
    outlook::list(&state.db)
}

/// Start a sign-in and return Microsoft's page. The interface opens it in the
/// browser of the person. `more`: what a step needs next to mail.
#[tauri::command]
pub async fn begin_outlook_sign_in(
    state: State<'_, AppState>,
    account: Option<String>,
    more: Option<Vec<String>>,
) -> Result<String> {
    outlook::begin_with(&state.db, account.as_deref(), &more.unwrap_or_default()).await
}

/// Wait until the person is done in the browser. `None`: it was cancelled.
#[tauri::command]
pub async fn finish_outlook_sign_in() -> Result<Option<AccountInfo>> {
    outlook::finish().await
}

#[tauri::command]
pub fn cancel_outlook_sign_in() {
    outlook::cancel();
}

#[tauri::command]
pub async fn check_outlook_account(state: State<'_, AppState>, id: String) -> Result<AccountInfo> {
    outlook::check(&state.db, &id).await
}

#[tauri::command]
pub async fn disconnect_outlook_account(state: State<'_, AppState>, id: String) -> Result<()> {
    outlook::disconnect(&state.db, &id).await
}

#[tauri::command]
pub async fn list_outlook_folders(state: State<'_, AppState>, id: String) -> Result<Vec<Folder>> {
    outlook::folders(&state.db, &id).await
}

/// Whether a draft that a step wrote still waits.
#[tauri::command]
pub async fn look_at_reply_draft(
    state: State<'_, AppState>,
    run_id: String,
    result_id: i64,
) -> Result<DraftNow> {
    outlook::draft_of_run(&state.db, &run_id, result_id).await
}
