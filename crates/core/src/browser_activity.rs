//! What paired browsers did on this computer, for the person to check.
//!
//! Reads are not listed: an open page repeats them all the time. The list
//! says who, when, what and how it ended. It never holds inputs, answers or
//! any other content.

use rusqlite::params;
use serde::Serialize;

use crate::db::{DbResult, SqliteDb};

/// Kept entries, for all browsers together.
const LIMIT: u32 = 1000;
/// Kept for this long, in milliseconds.
const KEPT: i64 = 90 * 86_400_000;
/// Being online is noted at most this often, in milliseconds.
const SEEN_EVERY: i64 = 5 * 60_000;

pub(crate) const TABLES: &str = "CREATE TABLE IF NOT EXISTS browser_activity (
   id INTEGER PRIMARY KEY AUTOINCREMENT,
   at INTEGER NOT NULL,
   browser TEXT NOT NULL,
   name TEXT NOT NULL,
   action TEXT NOT NULL,
   detail TEXT NOT NULL DEFAULT '',
   ok INTEGER NOT NULL
 );
 CREATE INDEX IF NOT EXISTS browser_activity_of ON browser_activity(browser, id);
 CREATE TABLE IF NOT EXISTS browser_seen (browser TEXT PRIMARY KEY, at INTEGER NOT NULL);";

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BrowserActivity {
    pub id: i64,
    /// Unix milliseconds.
    pub at: i64,
    pub browser: String,
    /// What the browser was called then. It may be gone by now.
    pub name: String,
    /// The command, or a change of access such as `access.approved`.
    pub action: String,
    /// The name of the workflow or item, when there is one.
    pub detail: String,
    pub ok: bool,
}

/// A name may come from anywhere. One line is enough to recognise it.
fn line(text: &str) -> String {
    let words: Vec<&str> = text.split_whitespace().collect();
    words.join(" ").chars().take(80).collect()
}

impl SqliteDb {
    pub fn log_browser_activity(
        &self,
        at: i64,
        (browser, name): (&str, &str),
        action: &str,
        detail: &str,
        ok: bool,
    ) -> DbResult<()> {
        let conn = self.connection()?;
        conn.execute(
            "INSERT INTO browser_activity (at, browser, name, action, detail, ok)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
            params![at, browser, line(name), action, line(detail), ok],
        )?;
        conn.execute(
            "DELETE FROM browser_activity WHERE at < ?1 OR id <=
                 (SELECT id FROM browser_activity ORDER BY id DESC LIMIT 1 OFFSET ?2)",
            params![at - KEPT, LIMIT],
        )?;
        Ok(())
    }

    /// The newest entries first, of one browser or of all.
    pub fn list_browser_activity(
        &self,
        now: i64,
        browser: Option<&str>,
        limit: u32,
    ) -> DbResult<Vec<BrowserActivity>> {
        let conn = self.connection()?;
        conn.execute(
            "DELETE FROM browser_activity WHERE at < ?1",
            params![now - KEPT],
        )?;
        let mut statement = conn.prepare(
            "SELECT id, at, browser, name, action, detail, ok FROM browser_activity
                 WHERE ?1 IS NULL OR browser = ?1 ORDER BY id DESC LIMIT ?2",
        )?;
        let rows = statement.query_map(params![browser, limit.min(LIMIT)], |row| {
            Ok(BrowserActivity {
                id: row.get(0)?,
                at: row.get(1)?,
                browser: row.get(2)?,
                name: row.get(3)?,
                action: row.get(4)?,
                detail: row.get(5)?,
                ok: row.get(6)?,
            })
        })?;
        Ok(rows.collect::<Result<_, _>>()?)
    }

    pub fn note_browser_seen(&self, browser: &str, at: i64) -> DbResult<()> {
        let conn = self.connection()?;
        conn.execute(
            "INSERT INTO browser_seen VALUES (?1, ?2) ON CONFLICT(browser)
                 DO UPDATE SET at = excluded.at WHERE excluded.at >= browser_seen.at + ?3",
            params![browser, at, SEEN_EVERY],
        )?;
        conn.execute("DELETE FROM browser_seen WHERE at < ?1", params![at - KEPT])?;
        Ok(())
    }

    /// When each browser was here last, to within a few minutes.
    pub fn browsers_seen(&self) -> DbResult<std::collections::HashMap<String, i64>> {
        let conn = self.connection()?;
        let mut statement = conn.prepare("SELECT browser, at FROM browser_seen")?;
        let rows = statement.query_map([], |row| Ok((row.get(0)?, row.get(1)?)))?;
        Ok(rows.collect::<Result<_, _>>()?)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn lists_the_newest_first_and_forgets_the_oldest() {
        let db = SqliteDb::open_in_memory().unwrap();
        let day = 86_400_000;
        let log = |at, browser: &str, detail: &str| {
            db.log_browser_activity(at, (browser, "Phone"), "run_workflow", detail, true)
                .unwrap();
        };
        log(day, "a", "First\n  line");
        log(2 * day, "b", &"x".repeat(200));
        let all = db.list_browser_activity(2 * day, None, 10).unwrap();
        assert_eq!(all.len(), 2);
        assert_eq!((all[0].browser.as_str(), all[0].detail.len()), ("b", 80));
        assert_eq!(all[1].detail, "First line");
        let one = db.list_browser_activity(2 * day, Some("a"), 10).unwrap();
        assert_eq!(one, all[1..]);
        // Ninety days later the first two are gone.
        log(93 * day, "a", "Later");
        assert_eq!(
            db.list_browser_activity(2 * day, None, 10).unwrap().len(),
            1
        );
        for _ in 0..LIMIT + 5 {
            log(93 * day, "a", "Many");
        }
        let kept = db.list_browser_activity(93 * day, None, u32::MAX).unwrap();
        assert_eq!(kept.len(), LIMIT as usize);
        // Also when nothing new was added since.
        let late = db.list_browser_activity(184 * day, None, 10).unwrap();
        assert_eq!(late, []);
    }

    #[test]
    fn notes_when_a_browser_was_here_without_writing_all_the_time() {
        let db = SqliteDb::open_in_memory().unwrap();
        db.note_browser_seen("a", 1_000).unwrap();
        db.note_browser_seen("a", 60_000).unwrap();
        assert_eq!(db.browsers_seen().unwrap()["a"], 1_000);
        db.note_browser_seen("a", 1_000 + SEEN_EVERY).unwrap();
        assert_eq!(db.browsers_seen().unwrap()["a"], 1_000 + SEEN_EVERY);
        db.note_browser_seen("b", KEPT + 2 * SEEN_EVERY).unwrap();
        assert_eq!(db.browsers_seen().unwrap().len(), 1);
    }
}
