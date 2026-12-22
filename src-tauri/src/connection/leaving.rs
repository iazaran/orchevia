//! Computers that were disconnected here while the service did not answer.
//!
//! Local access ends at once. What the service still keeps, above all report
//! links that anyone with the link can read, ends when it hears of it. So the
//! credential stays until then, and the service is told again.
use super::{load, post, store, Connector, DECLINED, REVOKED};
use orchevia_core::db::SqliteDb;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

const SETTING: &str = "connection.leaving";
/// A report link ends by itself after at most 30 days.
const KEPT: i64 = 31 * 86_400_000;
const FIRST: Duration = Duration::from_secs(60);
const SLOWEST: Duration = Duration::from_secs(3600);
const DAY: Duration = Duration::from_secs(86_400);

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
struct Left {
    id: String,
    at: i64,
    /// Report links that were open then. Zero after the person was told.
    links: usize,
}

#[derive(Default)]
pub(super) struct Leaving {
    /// Credentials that are open already, so that no prompt is needed.
    keys: Mutex<HashMap<String, Arc<String>>>,
    next: Mutex<Option<(Instant, Duration)>>,
}

fn list(db: &SqliteDb) -> Vec<Left> {
    let stored = db.get_setting(SETTING).ok().flatten();
    stored
        .and_then(|text| serde_json::from_str(&text).ok())
        .unwrap_or_default()
}
fn save(db: &SqliteDb, list: &[Left]) {
    if let Ok(text) = serde_json::to_string(list) {
        let _ = db.set_setting(SETTING, &text);
    }
}

/// Records how an attempt ended. Returns how many report links the person
/// should know about.
fn settle(db: &SqliteDb, id: &str, done: bool, now: i64) -> usize {
    let mut left = list(db);
    let mut links = 0;
    left.retain(|item| item.id != id || (!done && item.at > now - KEPT));
    for item in left.iter_mut().filter(|item| item.id == id) {
        links = std::mem::take(&mut item.links);
    }
    save(db, &left);
    links
}

impl Leaving {
    pub fn add(&self, db: &SqliteDb, id: &str, key: Option<Arc<String>>, links: usize, now: i64) {
        let mut left = list(db);
        left.retain(|item| item.id != id);
        let id = id.to_owned();
        if let (Some(key), Ok(mut keys)) = (key, self.keys.lock()) {
            keys.insert(id.clone(), key);
        }
        left.push(Left { id, at: now, links });
        save(db, &left);
        if let Ok(mut next) = self.next.lock() {
            *next = None;
        }
    }
    fn due(&self) -> bool {
        let next = self.next.lock().ok().and_then(|next| *next);
        !next.is_some_and(|(at, _)| at > Instant::now())
    }
    fn wait(&self) {
        let last = self.next.lock().ok().and_then(|next| *next);
        self.pause(last.map_or(FIRST, |(_, pause)| (pause * 2).min(SLOWEST)));
    }
    fn pause(&self, pause: Duration) {
        if let Ok(mut next) = self.next.lock() {
            *next = Some((Instant::now() + pause, pause));
        }
    }
    fn key(&self, id: &str) -> Option<Arc<String>> {
        self.keys.lock().ok()?.get(id).cloned()
    }
}

impl Connector {
    /// Tell the service about computers that left while it did not answer.
    pub(super) async fn finish_leaving(&self, db: &SqliteDb) {
        if !self.leaving.due() {
            return;
        }
        let mut again = false;
        for item in list(db) {
            let key = match self.leaving.key(&item.id) {
                Some(key) => Ok(key),
                None => load(item.id.clone()).await,
            };
            let done = match key {
                Ok(key) => match post::<Value>(&key, "disconnect", json!({"v":1})).await {
                    Ok(_) => true,
                    Err(error) => error == REVOKED,
                },
                // Each try would open the prompt again.
                Err(error) if error == DECLINED => return self.leaving.pause(DAY),
                Err(_) => false,
            };
            let now = chrono::Utc::now().timestamp_millis();
            let links = settle(db, &item.id, done, now);
            if done {
                let _ = store(item.id.clone(), None).await;
                if let Ok(mut keys) = self.leaving.keys.lock() {
                    keys.remove(&item.id);
                }
            } else if links > 0 {
                let _ = db.push_notification(
                    "workspace",
                    "Report links are still open",
                    &format!("This computer is disconnected, but the service did not answer. {links} report links can still be opened. Orchevia tells the service again while the app is open. You can also remove this computer on the website, in Settings under Devices."),
                    None,
                );
            }
            again |= !done;
        }
        if again {
            self.leaving.wait();
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_computer_stays_on_the_list_until_the_service_knows() {
        let db = SqliteDb::open_in_memory().unwrap();
        let leaving = Leaving::default();
        leaving.add(&db, "pc", Some(Arc::new("key".into())), 2, 1_000);
        assert_eq!(leaving.key("pc").unwrap().as_str(), "key");
        assert!(leaving.due());
        // No answer: the person hears about the open links once.
        assert_eq!(settle(&db, "pc", false, 2_000), 2);
        assert_eq!(settle(&db, "pc", false, 3_000), 0);
        assert_eq!(list(&db).len(), 1);
        leaving.wait();
        assert!(!leaving.due());
        // Another disconnect is tried at once.
        leaving.add(&db, "other", None, 0, 4_000);
        assert!(leaving.due());
        assert_eq!(settle(&db, "pc", true, 5_000), 0);
        assert_eq!(list(&db)[0].id, "other");
        // By then every link has ended by itself.
        settle(&db, "other", false, 5_000 + KEPT);
        assert_eq!(list(&db), []);
    }
}
