//! The receiver of the person: a small program in their own free account at
//! Cloudflare that takes messages from Meta and Microsoft while this computer
//! is behind a router or off (`receiver/`). One is enough for all connections.

use super::services;
use crate::business;
use crate::db::SqliteDb;
use crate::receiver;
use serde::{Deserialize, Serialize};

const SETTING: &str = "chats.receiver";
/// The name of its key among the saved ones.
const KEY: &str = "message-receiver";

/// Where it is. Its key stays in the credential store of the computer.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub(crate) struct Saved {
    pub address: String,
    pub key: String,
}

/// What the interface shows of it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ReceiverInfo {
    pub address: String,
    /// What the person copies to Meta or Microsoft, one for each connection.
    pub doors: Vec<DoorInfo>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DoorInfo {
    pub app: String,
    pub account: String,
    pub address: String,
    /// The word that Meta asks for. Empty for Microsoft.
    pub word: String,
}

/// Where the person makes the token that sets it up.
pub const TOKEN_LINK: &str = receiver::TOKEN_LINK;

pub(crate) fn saved(db: &SqliteDb) -> Result<Option<Saved>, String> {
    let text = db.get_setting(SETTING).map_err(|e| e.to_string())?;
    Ok(text.and_then(|text| serde_json::from_str(&text).ok()))
}

pub(crate) fn key(saved: &Saved) -> Result<String, String> {
    Ok(crate::keys::read(&saved.key)?.value)
}

pub fn info(db: &SqliteDb) -> Result<Option<ReceiverInfo>, String> {
    let Some(saved) = saved(db)? else {
        return Ok(None);
    };
    let mut doors = Vec::new();
    for (app, account) in business::lines(db) {
        let Some(service) = services::Service::of(&app.id).filter(|one| one.needs_receiver())
        else {
            continue;
        };
        let (address, word) =
            services::receiver_address(db, &app.id, &account)?.unwrap_or_default();
        doors.push(DoorInfo {
            app: app.id.clone(),
            account,
            address,
            word: if service == services::Service::WhatsApp {
                word
            } else {
                String::new()
            },
        });
    }
    Ok(Some(ReceiverInfo {
        address: saved.address,
        doors,
    }))
}

/// Put it into the account that the token opens, or bring it up to date there.
/// The token is used once and kept nowhere.
pub async fn set_up(db: &SqliteDb, token: &str) -> Result<ReceiverInfo, String> {
    let token = token.trim();
    if token.is_empty() {
        return Err("Paste the token of Cloudflare.".into());
    }
    let before = saved(db)?;
    let known = before.as_ref().and_then(|saved| key(saved).ok());
    let made = receiver::set_up(token, known.as_deref()).await?;
    receiver::check(&made.address, &made.key).await?;
    let host = reqwest::Url::parse(&made.address).ok();
    let host = host.and_then(|url| url.host_str().map(String::from));
    let host = host.ok_or("Cloudflare named no address.")?;
    crate::keys::save(db, KEY, Some(&made.key), &[host])?;
    let new = Saved {
        address: made.address,
        key: KEY.into(),
    };
    let text = serde_json::to_string(&new).map_err(|e| e.to_string())?;
    db.set_setting(SETTING, &text).map_err(|e| e.to_string())?;
    info(db)?.ok_or_else(|| "The receiver could not be saved.".into())
}

/// Whether it answers, and how many messages wait there.
pub async fn check(db: &SqliteDb) -> Result<u32, String> {
    let saved = saved(db)?.ok_or("There is no receiver yet.")?;
    receiver::check(&saved.address, &key(&saved)?).await
}

/// Forget it on this computer. What is at Cloudflare stays until the person
/// deletes it there.
pub fn remove(db: &SqliteDb) -> Result<(), String> {
    if let Some(saved) = saved(db)? {
        crate::keys::remove(db, &saved.key)?;
    }
    db.delete_settings(SETTING).map_err(|e| e.to_string())
}
