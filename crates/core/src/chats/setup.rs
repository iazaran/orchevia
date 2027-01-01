//! The receiver of the person: a small program in their own free account at
//! Cloudflare that takes messages from Meta and Microsoft while this computer
//! is behind a router or off (`receiver/`). One is enough for all connections.

use super::services;
use crate::business;
use crate::db::SqliteDb;
use crate::keys::Key;
use crate::receiver;
use serde::{Deserialize, Serialize};

const SETTING: &str = "chats.receiver";
/// How the name of its key begins among the saved ones.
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

/// Whether this key was made for the receiver at this address. A restored backup
/// can bring the address of another computer, and no key goes there.
fn fits(saved: &Saved, key: &Key) -> bool {
    let Ok(url) = reqwest::Url::parse(&saved.address) else {
        return false;
    };
    let host = url.host_str().unwrap_or_default();
    (url.scheme() == "https" || cfg!(test)) && crate::keys::may_go_to(&key.hosts, host)
}

pub(crate) fn key(saved: &Saved) -> Result<String, String> {
    let key = crate::keys::read(&saved.key).map_err(|problem| {
        // It names the key when the store has none. The person does not know it.
        if problem.contains(&saved.key) {
            "The key of your receiver is not on this computer, for example after you restored a backup. Set the receiver up again in Settings under Apps.".into()
        } else {
            problem
        }
    })?;
    if !fits(saved, &key) {
        return Err("The key on this computer belongs to another receiver than the saved address, for example after you restored a backup. Set the receiver up again in Settings under Apps.".into());
    }
    Ok(key.value)
}

/// Keep a receiver that works. The same key keeps its name. A new one gets a name
/// that no key has, also on another computer, so it replaces none.
fn keep(db: &SqliteDb, made: &receiver::Made) -> Result<(), String> {
    let host = reqwest::Url::parse(&made.address).ok();
    let host = host.and_then(|url| url.host_str().map(String::from));
    let host = host.ok_or("Cloudflare named no address.")?;
    let same = saved(db)?.filter(|old| key(old).is_ok_and(|key| key == made.key));
    let name = same.map_or_else(
        || {
            let number = uuid::Uuid::new_v4().simple().to_string();
            format!("{KEY}-{}", number.get(..12).unwrap_or(&number))
        },
        |old| old.key,
    );
    crate::keys::save(db, &name, Some(&made.key), &[host])?;
    let new = Saved {
        address: made.address.clone(),
        key: name,
    };
    let text = serde_json::to_string(&new).map_err(|e| e.to_string())?;
    db.set_setting(SETTING, &text).map_err(|e| e.to_string())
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
    keep(db, &made)?;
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
        // A key that belongs to something else stays.
        let other = crate::keys::read(&saved.key).is_ok_and(|key| !fits(&saved, &key));
        if !other {
            crate::keys::remove(db, &saved.key)?;
        }
    }
    db.delete_settings(SETTING).map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn made(key: &str) -> receiver::Made {
        receiver::Made {
            address: "https://orchevia-receiver.bakery.workers.dev".into(),
            key: key.into(),
        }
    }

    #[test]
    fn a_new_receiver_never_takes_the_name_of_another_key() {
        let db = SqliteDb::open_in_memory().unwrap();
        let mine = crate::keys::save(&db, KEY, Some("something else"), &[]).unwrap();
        keep(&db, &made("first")).unwrap();
        let first = saved(&db).unwrap().unwrap();
        assert!(first.key.starts_with("message-receiver-") && first.key != mine.name);
        assert_eq!(key(&first).unwrap(), "first");
        // The same receiver brought up to date keeps its key and the name of it.
        keep(&db, &made("first")).unwrap();
        assert_eq!(saved(&db).unwrap().unwrap(), first);
        keep(&db, &made("second")).unwrap();
        assert_ne!(saved(&db).unwrap().unwrap().key, first.key);

        // To forget it takes only its own key away.
        let other = Saved {
            address: first.address,
            key: KEY.into(),
        };
        let text = serde_json::to_string(&other).unwrap();
        db.set_setting(SETTING, &text).unwrap();
        remove(&db).unwrap();
        assert_eq!(saved(&db).unwrap(), None);
        assert_eq!(crate::keys::read(KEY).unwrap().value, "something else");
    }
}
