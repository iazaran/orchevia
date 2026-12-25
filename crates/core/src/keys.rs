//! Saved keys (v1.2.0): the API keys and tokens that Web request steps and
//! apps (MCP servers) use, without a shell profile.
//!
//! A value lives only in the credential store of the operating system. The
//! database lists the names. Each key says to which addresses it may go, next
//! to its value, so a workflow from somebody else cannot send it elsewhere.

use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::mpsc::RecvTimeoutError;
use std::sync::{Arc, Mutex, PoisonError, RwLock};
use std::time::{Duration, Instant};

use crate::db::SqliteDb;

type Result<T> = std::result::Result<T, String>;

const SETTING: &str = "keys.list";
const MAX_KEYS: usize = 100;
const MAX_VALUE: usize = 8_192;
const MAX_HOSTS: usize = 10;
/// The person did not unlock the credential store in time.
pub const NO_ANSWER: &str =
    "The credential store of this computer did not answer in time. Unlock it, then run this again.";

/// The credential store. The app sets it at the start (`src-tauri/src/keys.rs`).
pub trait Vault: Send + Sync {
    fn read(&self, name: &str) -> Result<Option<String>>;
    fn write(&self, name: &str, secret: &str) -> Result<()>;
    fn remove(&self, name: &str) -> Result<()>;
}

static VAULT: RwLock<Option<Arc<dyn Vault>>> = RwLock::new(None);
/// Read once, so that a run does not ask to unlock the store for each step.
static KNOWN: Mutex<Option<HashMap<String, Key>>> = Mutex::new(None);
/// Counts changes, so that a slow read does not bring back an older value.
static CHANGES: AtomicU64 = AtomicU64::new(0);
/// Held while a key is changed: each change starts from what is saved.
static CHANGING: Mutex<()> = Mutex::new(());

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
    let _changing = CHANGING.lock().unwrap_or_else(PoisonError::into_inner);
    change(db, name, value, hosts)
}

fn change(db: &SqliteDb, name: &str, value: Option<&str>, hosts: &[String]) -> Result<KeyInfo> {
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
        None if keys.iter().any(|key| key.name == name) => fresh(name)?.value,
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
    let _changing = CHANGING.lock().unwrap_or_else(PoisonError::into_inner);
    // The value first: a secret must not stay behind unseen.
    vault()?.remove(name)?;
    remember(name, None);
    let mut keys = list(db)?;
    keys.retain(|key| key.name != name);
    store(db, &keys)
}

fn remember(name: &str, key: Option<Key>) {
    let mut known = KNOWN.lock().unwrap_or_else(PoisonError::into_inner);
    CHANGES.fetch_add(1, Ordering::SeqCst);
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
    fresh(name)
}

/// [`read`] for a thread that may not wait for as long as the person takes.
pub fn read_within(name: &str, limit: Duration, cancel: &AtomicBool) -> Result<Key> {
    let (sender, receiver) = std::sync::mpsc::channel();
    let wanted = name.to_string();
    std::thread::spawn(move || {
        let _ = sender.send(read(&wanted));
    });
    let began = Instant::now();
    loop {
        match receiver.recv_timeout(Duration::from_millis(25)) {
            Ok(result) => return result,
            Err(RecvTimeoutError::Disconnected) => return Err(NO_ANSWER.into()),
            Err(RecvTimeoutError::Timeout) if cancel.load(Ordering::SeqCst) => {
                return Err("Cancelled.".into())
            }
            Err(RecvTimeoutError::Timeout) if began.elapsed() >= limit => {
                return Err(NO_ANSWER.into())
            }
            Err(RecvTimeoutError::Timeout) => {}
        }
    }
}

/// [`read`], from the credential store itself.
fn fresh(name: &str) -> Result<Key> {
    let changes = CHANGES.load(Ordering::SeqCst);
    let key: Key = vault()?
        .read(name)?
        .and_then(|text| serde_json::from_str(&text).ok())
        .ok_or_else(|| {
            format!(
                "The key '{name}' is not saved on this computer. Add it in Settings under Keys."
            )
        })?;
    let mut known = KNOWN.lock().unwrap_or_else(PoisonError::into_inner);
    if CHANGES.load(Ordering::SeqCst) == changes {
        let known = known.get_or_insert_with(HashMap::new);
        known.insert(name.to_string(), key.clone());
    }
    Ok(key)
}

/// Let a key go to one more address. What the credential store allows now
/// counts, not the list: a restored backup can still name an address that was
/// taken away.
pub fn allow(db: &SqliteDb, name: &str, host: &str) -> Result<KeyInfo> {
    let _changing = CHANGING.lock().unwrap_or_else(PoisonError::into_inner);
    let mut hosts = fresh(name)?.hosts;
    hosts.push(host.to_string());
    change(db, name, None, &hosts)
}

/// Every way a service may write a value that it repeats.
pub fn forms(value: &str) -> Vec<String> {
    let json = serde_json::to_string(value).unwrap_or_default();
    let mut address = reqwest::Url::parse("https://a").ok();
    let form = address.as_mut().and_then(|url| {
        url.query_pairs_mut().append_pair("a", value);
        Some(url.query()?.strip_prefix("a=")?.to_string())
    });
    let mut all = vec![
        value.to_string(),
        json.get(1..json.len().saturating_sub(1))
            .unwrap_or("")
            .to_string(),
        crate::web_request::percent(value),
        form.unwrap_or_default(),
    ];
    all.sort();
    all.dedup();
    all
}

/// Take the values of keys out of a text before it is stored or shown: some
/// services repeat what they were sent. A short value only counts as a word of
/// its own, or a password such as `a1` would take letters out of every text.
pub fn hide(text: &str, secrets: &[String]) -> String {
    let mut forms: Vec<String> = secrets.iter().flat_map(|secret| forms(secret)).collect();
    forms.retain(|form| !form.trim().is_empty());
    // A longer form can hold a shorter one.
    forms.sort_by_key(|form| std::cmp::Reverse(form.len()));
    let mut text = text.to_string();
    for form in &forms {
        if !text.contains(form.as_str()) {
            continue;
        }
        if form.len() >= 6 {
            text = text.replace(form.as_str(), HIDDEN);
            continue;
        }
        let mut out = String::with_capacity(text.len());
        let mut rest = text.as_str();
        while let Some(at) = rest.find(form.as_str()) {
            let (before, found) = rest.split_at(at);
            let after = found.get(form.len()..).unwrap_or("");
            let word = |c: Option<char>| c.is_some_and(char::is_alphanumeric);
            let previous = before.chars().last().or_else(|| out.chars().last());
            out.push_str(before);
            out.push_str(if word(previous) || word(after.chars().next()) {
                form
            } else {
                HIDDEN
            });
            rest = after;
        }
        out.push_str(rest);
        text = out;
    }
    // JSON can write each letter in more than one way, such as `\/`.
    if !forms.is_empty() && text.contains('\\') && text.trim_start().starts_with(['{', '[']) {
        if let Ok(value) = serde_json::from_str::<serde_json::Value>(&text) {
            let clean = hide_json(value.clone(), secrets);
            if clean != value {
                return clean.to_string();
            }
        }
    }
    text
}

const HIDDEN: &str = "•••";

/// [`hide`] in every text of a JSON value, names of fields included.
pub fn hide_json(value: serde_json::Value, secrets: &[String]) -> serde_json::Value {
    use serde_json::Value;
    if secrets.is_empty() {
        return value;
    }
    match value {
        Value::String(text) => Value::String(hide(&text, secrets)),
        Value::Array(items) => items
            .into_iter()
            .map(|item| hide_json(item, secrets))
            .collect(),
        Value::Object(fields) => fields
            .into_iter()
            .map(|(name, value)| (hide(&name, secrets), hide_json(value, secrets)))
            .collect(),
        Value::Number(number) if secrets.contains(&number.to_string()) => HIDDEN.into(),
        other => other,
    }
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
    fn one_more_address_does_not_bring_back_one_that_was_taken_away() {
        let db = SqliteDb::open_in_memory().unwrap();
        let both = ["old.example.com".to_string(), "api.example.com".into()];
        save(&db, "restored", Some("a-long-value"), &both).unwrap();
        let backup = db.get_setting(SETTING).unwrap().unwrap();
        save(&db, "restored", None, &both[1..]).unwrap();
        db.set_setting(SETTING, &backup).unwrap();
        let info = allow(&db, "restored", "new.example.com").unwrap();
        assert_eq!(info.hosts, ["api.example.com", "new.example.com"]);
        assert_eq!(list(&db).unwrap(), [info]);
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
        let secrets = ["secret-value".to_string(), "abc".into(), String::new()];
        assert_eq!(hide("a secret-value, abc", &secrets), "a •••, •••");
        // A short one inside a word is part of that word.
        assert_eq!(hide("abcd abc=abc", &secrets), "abcd •••=•••");
        // As an address, a form and JSON write it.
        let odd = ["a b~c\"d/e".to_string()];
        for text in [
            "a b~c\"d/e",
            "a%20b~c%22d%2Fe",
            "a+b%7Ec%22d%2Fe",
            "a b~c\\\"d/e",
        ] {
            assert_eq!(hide(&format!("<{text}>"), &odd), "<•••>", "{text}");
        }
        let json = serde_json::json!({ "secret-value": ["x secret-value", 1, { "a": "abc" }] });
        assert_eq!(
            hide_json(json, &secrets),
            serde_json::json!({ "•••": ["x •••", 1, { "a": "•••" }] })
        );
    }
}
