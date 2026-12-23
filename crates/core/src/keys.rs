//! Saved keys (v1.2.0): the API keys and tokens that Web request steps and
//! apps (MCP servers) use, without a shell profile.
//!
//! A value lives only in the credential store of the operating system. The
//! database lists the names. Each key says to which addresses it may go, next
//! to its value, so a workflow from somebody else cannot send it elsewhere.

use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::sync::{Arc, Mutex, PoisonError, RwLock};

use crate::db::SqliteDb;

type Result<T> = std::result::Result<T, String>;

const SETTING: &str = "keys.list";
const MAX_KEYS: usize = 100;
const MAX_VALUE: usize = 8_192;
const MAX_HOSTS: usize = 10;

/// The credential store. The app sets it at the start (`src-tauri/src/keys.rs`).
pub trait Vault: Send + Sync {
    fn read(&self, name: &str) -> Result<Option<String>>;
    fn write(&self, name: &str, secret: &str) -> Result<()>;
    fn remove(&self, name: &str) -> Result<()>;
}

static VAULT: RwLock<Option<Arc<dyn Vault>>> = RwLock::new(None);
/// Read once, so that a run does not ask to unlock the store for each step.
static KNOWN: Mutex<Option<HashMap<String, Key>>> = Mutex::new(None);

pub fn set_vault(vault: Arc<dyn Vault>) {
    *VAULT.write().unwrap_or_else(PoisonError::into_inner) = Some(vault);
}

fn vault() -> Result<Arc<dyn Vault>> {
    #[cfg(test)]
    tests::use_memory();
    VAULT
        .read()
        .unwrap_or_else(PoisonError::into_inner)
        .clone()
        .ok_or_else(|| "The credential store of this computer is not available.".into())
}

/// A key as it is stored. Never sent to the interface.
#[derive(Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Key {
    pub value: String,
    /// The hosts a Web request may send it to: `api.example.com` or
    /// `*.example.com`. Empty for a key that only apps use.
    #[serde(default)]
    pub hosts: Vec<String>,
}

/// What the list shows. Never the value.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct KeyInfo {
    pub name: String,
    #[serde(default)]
    pub hosts: Vec<String>,
    /// The last characters, to tell two keys apart.
    #[serde(default)]
    pub ending: String,
    pub updated_at: chrono::DateTime<chrono::Utc>,
}

/// Why a name cannot be used. Mirrors `keyNameProblem` in `src/lib/keys.ts`.
pub fn name_problem(name: &str) -> Option<&'static str> {
    let mut chars = name.chars();
    let fits = chars.next().is_some_and(|c| c.is_ascii_alphabetic())
        && name.len() <= 40
        && chars.all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-');
    (!fits)
        .then_some("A key name starts with a letter and has up to 40 letters, digits, '-' or '_'.")
}

/// A host as it is stored, from what a person wrote or pasted.
/// Mirrors `cleanHost` in `src/lib/keys.ts`.
pub fn clean_host(text: &str) -> Result<String> {
    let bare = text.trim().to_ascii_lowercase();
    let bare = bare
        .split_once("://")
        .map_or(bare.as_str(), |(_, rest)| rest);
    let host = bare.split(['/', '?', '#']).next().unwrap_or("");
    let host = host.rsplit_once(':').map_or(host, |(name, port)| {
        if port.bytes().all(|b| b.is_ascii_digit()) {
            name
        } else {
            host
        }
    });
    let name = host.strip_prefix("*.").unwrap_or(host);
    let labels: Vec<&str> = name.split('.').collect();
    let fits = host.len() <= 253
        && labels.iter().all(|label| {
            !label.is_empty()
                && !label.starts_with('-')
                && !label.ends_with('-')
                && label.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-')
        })
        // `*.com` would be half of the internet.
        && (host == name || labels.len() > 1);
    if fits {
        Ok(host.to_string())
    } else {
        Err(format!(
            "'{}' is not an address. Write a host such as api.example.com.",
            text.trim()
        ))
    }
}

/// Whether a key may go to this host.
pub fn may_go_to(hosts: &[String], host: &str) -> bool {
    let host = host.to_ascii_lowercase();
    hosts
        .iter()
        .any(|allowed| match allowed.strip_prefix("*.") {
            Some(parent) => host
                .strip_suffix(parent)
                .is_some_and(|rest| rest.len() > 1 && rest.ends_with('.')),
            None => *allowed == host,
        })
}

pub fn list(db: &SqliteDb) -> Result<Vec<KeyInfo>> {
    match db.get_setting(SETTING).map_err(|e| e.to_string())? {
        Some(text) => {
            serde_json::from_str(&text).map_err(|_| "The list of keys cannot be read.".into())
        }
        None => Ok(Vec::new()),
    }
}

fn store(db: &SqliteDb, keys: &[KeyInfo]) -> Result<()> {
    let text = serde_json::to_string(keys).map_err(|e| e.to_string())?;
    db.set_setting(SETTING, &text).map_err(|e| e.to_string())
}

/// Add or change a key. Without a value, the stored one stays.
pub fn save(db: &SqliteDb, name: &str, value: Option<&str>, hosts: &[String]) -> Result<KeyInfo> {
    let name = name.trim();
    if let Some(problem) = name_problem(name) {
        return Err(problem.into());
    }
    let mut clean: Vec<String> = Vec::new();
    for host in hosts.iter().filter(|host| !host.trim().is_empty()) {
        let host = clean_host(host)?;
        if !clean.contains(&host) {
            clean.push(host);
        }
    }
    if clean.len() > MAX_HOSTS {
        return Err(format!("A key can go to up to {MAX_HOSTS} addresses."));
    }
    let mut keys = list(db)?;
    let value = match value.map(str::trim).filter(|value| !value.is_empty()) {
        Some(value) => value.to_string(),
        None if keys.iter().any(|key| key.name == name) => read(name)?.value,
        None => return Err("Paste the key.".into()),
    };
    if value.len() > MAX_VALUE || value.contains(['\0', '\n', '\r']) {
        return Err("A key is one line of text.".into());
    }
    let position = keys.iter().position(|key| key.name == name);
    if position.is_none() && keys.len() >= MAX_KEYS {
        return Err(format!("Up to {MAX_KEYS} keys can be saved."));
    }
    let info = KeyInfo {
        name: name.to_string(),
        hosts: clean.clone(),
        ending: ending(&value),
        updated_at: chrono::Utc::now(),
    };
    let key = Key {
        value,
        hosts: clean,
    };
    let text = serde_json::to_string(&key).map_err(|e| e.to_string())?;
    vault()?.write(name, &text)?;
    remember(name, Some(key));
    match position.and_then(|at| keys.get_mut(at)) {
        Some(old) => *old = info.clone(),
        None => keys.push(info.clone()),
    }
    keys.sort_by_key(|key| key.name.to_lowercase());
    store(db, &keys)?;
    Ok(info)
}

/// Enough to recognise a long key, and nothing of a short one.
fn ending(value: &str) -> String {
    let count = value.chars().count();
    if count < 16 {
        return String::new();
    }
    value.chars().skip(count - 4).collect()
}

pub fn remove(db: &SqliteDb, name: &str) -> Result<()> {
    // The value first: a secret must not stay behind unseen.
    vault()?.remove(name)?;
    remember(name, None);
    let mut keys = list(db)?;
    keys.retain(|key| key.name != name);
    store(db, &keys)
}

fn remember(name: &str, key: Option<Key>) {
    let mut known = KNOWN.lock().unwrap_or_else(PoisonError::into_inner);
    let known = known.get_or_insert_with(HashMap::new);
    match key {
        Some(key) => known.insert(name.to_string(), key),
        None => known.remove(name),
    };
}

/// The value of a key. This may wait for the person to unlock the store.
pub fn read(name: &str) -> Result<Key> {
    let known = KNOWN.lock().unwrap_or_else(PoisonError::into_inner);
    if let Some(key) = known.as_ref().and_then(|known| known.get(name)) {
        return Ok(key.clone());
    }
    drop(known);
    let key: Key = vault()?
        .read(name)?
        .and_then(|text| serde_json::from_str(&text).ok())
        .ok_or_else(|| {
            format!(
                "The key '{name}' is not saved on this computer. Add it in Settings under Keys."
            )
        })?;
    remember(name, Some(key.clone()));
    Ok(key)
}

/// Take the values of keys out of a text before it is stored or shown: some
/// services repeat what they were sent.
pub fn hide(text: &str, secrets: &[String]) -> String {
    let mut text = text.to_string();
    for secret in secrets.iter().filter(|secret| secret.len() >= 6) {
        if text.contains(secret.as_str()) {
            text = text.replace(secret.as_str(), "•••");
        }
    }
    text
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;

    #[derive(Default)]
    struct Memory(Mutex<HashMap<String, String>>);
    impl Vault for Memory {
        fn read(&self, name: &str) -> Result<Option<String>> {
            Ok(self.0.lock().unwrap().get(name).cloned())
        }
        fn write(&self, name: &str, secret: &str) -> Result<()> {
            let mut all = self.0.lock().unwrap();
            all.insert(name.into(), secret.into());
            Ok(())
        }
        fn remove(&self, name: &str) -> Result<()> {
            self.0.lock().unwrap().remove(name);
            Ok(())
        }
    }

    /// Tests share one store in memory; each uses names of its own.
    pub(super) fn use_memory() {
        static ONCE: std::sync::Once = std::sync::Once::new();
        ONCE.call_once(|| set_vault(Arc::new(Memory::default())));
    }

    #[test]
    fn a_key_keeps_its_value_out_of_the_list_and_the_database() {
        let db = SqliteDb::open_in_memory().unwrap();
        let hosts = ["https://API.Example.com/v1".to_string(), " ".into()];
        let info = save(&db, "shop", Some(" sk-live-1234567890abcd "), &hosts).unwrap();
        assert_eq!(info.hosts, ["api.example.com"]);
        assert_eq!(info.ending, "abcd");
        let stored = db.get_setting(SETTING).unwrap().unwrap();
        assert!(!stored.contains("1234567890"));
        // Changing the addresses keeps the value.
        save(&db, "shop", None, &["*.example.com".into()]).unwrap();
        let key = read("shop").unwrap();
        assert_eq!(key.value, "sk-live-1234567890abcd");
        assert_eq!(key.hosts, ["*.example.com"]);
        assert_eq!(list(&db).unwrap().len(), 1);
        remove(&db, "shop").unwrap();
        assert!(read("shop").err().unwrap().contains("not saved"));
        assert!(list(&db).unwrap().is_empty());
    }

    #[test]
    fn names_values_and_addresses_are_checked() {
        let db = SqliteDb::open_in_memory().unwrap();
        for name in ["", "1st", "a b", "a.b", &"x".repeat(41)] {
            assert!(save(&db, name, Some("value"), &[]).is_err(), "{name}");
        }
        assert!(save(&db, "new-one", None, &[]).is_err());
        assert!(save(&db, "lines", Some("a\nb"), &[]).is_err());
        assert_eq!(save(&db, "short", Some("abc"), &[]).unwrap().ending, "");
        for host in ["*.com", "a b", "-x.com", "x..com", "*", "@"] {
            assert!(clean_host(host).is_err(), "{host}");
        }
        assert_eq!(clean_host("localhost:8080").unwrap(), "localhost");
    }

    #[test]
    fn a_key_only_goes_to_its_own_hosts() {
        let hosts = ["api.example.com".to_string(), "*.shop.test".into()];
        for host in [
            "api.example.com",
            "API.example.com",
            "a.shop.test",
            "b.a.shop.test",
        ] {
            assert!(may_go_to(&hosts, host), "{host}");
        }
        for host in [
            "example.com",
            "evil-api.example.com",
            "api.example.com.evil.test",
            "shop.test",
            "evilshop.test",
            ".shop.test",
        ] {
            assert!(!may_go_to(&hosts, host), "{host}");
        }
        assert!(!may_go_to(&[], "api.example.com"));
    }

    #[test]
    fn values_are_hidden_in_texts() {
        let secrets = ["secret-value".to_string(), "abc".into()];
        assert_eq!(hide("a secret-value, abc", &secrets), "a •••, abc");
    }
}
