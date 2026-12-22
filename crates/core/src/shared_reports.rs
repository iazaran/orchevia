//! The report links this computer made. The key of a link exists only here and
//! in the link itself: the workspace service has the encrypted report without
//! it, and a backup leaves this table out.

use rusqlite::params;

use crate::db::{DbResult, SqliteDb};

/// The service allows as many active links for each account, so the list here
/// never grows past it.
pub const MAX_SHARED_REPORTS: usize = 20;

pub(crate) const TABLE: &str = "CREATE TABLE IF NOT EXISTS shared_reports (
   id TEXT PRIMARY KEY,
   secret TEXT NOT NULL,
   run_id TEXT NOT NULL,
   title TEXT NOT NULL,
   device TEXT NOT NULL,
   created_at INTEGER NOT NULL,
   expires_at INTEGER NOT NULL
 );";

/// One link. Times are in Unix milliseconds.
#[derive(Clone, PartialEq, Eq)]
pub struct SharedReport {
    pub id: String,
    pub secret: String,
    pub run_id: String,
    pub title: String,
    /// The pairing that made it. Its links end with it.
    pub device: String,
    pub created_at: i64,
    pub expires_at: i64,
}

impl SqliteDb {
    /// The active links of this pairing, newest first. Forgets all others.
    pub fn shared_reports(&self, device: &str, now: i64) -> DbResult<Vec<SharedReport>> {
        let conn = self.connection()?;
        conn.execute(
            "DELETE FROM shared_reports WHERE expires_at <= ?1 OR device <> ?2",
            params![now, device],
        )?;
        let mut statement = conn.prepare(
            "SELECT id, secret, run_id, title, device, created_at, expires_at
             FROM shared_reports ORDER BY created_at DESC, id LIMIT ?1",
        )?;
        let rows = statement.query_map([MAX_SHARED_REPORTS as i64], |row| {
            Ok(SharedReport {
                id: row.get(0)?,
                secret: row.get(1)?,
                run_id: row.get(2)?,
                title: row.get(3)?,
                device: row.get(4)?,
                created_at: row.get(5)?,
                expires_at: row.get(6)?,
            })
        })?;
        Ok(rows.collect::<Result<_, _>>()?)
    }

    pub fn save_shared_report(&self, link: &SharedReport) -> DbResult<()> {
        self.connection()?.execute(
            "INSERT INTO shared_reports (id, secret, run_id, title, device, created_at, expires_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
            params![
                link.id,
                link.secret,
                link.run_id,
                link.title,
                link.device,
                link.created_at,
                link.expires_at
            ],
        )?;
        Ok(())
    }

    pub fn forget_shared_report(&self, id: &str) -> DbResult<()> {
        self.connection()?
            .execute("DELETE FROM shared_reports WHERE id = ?1", [id])?;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn link(id: &str, device: &str, created_at: i64) -> SharedReport {
        SharedReport {
            id: id.into(),
            secret: "key".into(),
            run_id: "run".into(),
            title: "Weekly notes".into(),
            device: device.into(),
            created_at,
            expires_at: created_at + 1_000,
        }
    }

    #[test]
    fn keeps_only_the_active_links_of_this_pairing() {
        let db = SqliteDb::open_in_memory().unwrap();
        for item in [
            link("a", "pc", 10),
            link("b", "pc", 20),
            link("c", "old", 20),
        ] {
            db.save_shared_report(&item).unwrap();
        }
        let ids = |now: i64| -> Vec<String> {
            db.shared_reports("pc", now)
                .unwrap()
                .into_iter()
                .map(|item| item.id)
                .collect()
        };
        assert_eq!(ids(100), ["b", "a"]);
        // The other pairing's link is gone for good, and so is an expired one.
        assert!(db.shared_reports("old", 100).unwrap().is_empty());
        db.save_shared_report(&link("a", "pc", 10)).unwrap();
        db.save_shared_report(&link("b", "pc", 20)).unwrap();
        assert_eq!(ids(1_010), ["b"]);
        db.forget_shared_report("b").unwrap();
        assert!(ids(100).is_empty());
    }

    #[test]
    fn disconnecting_forgets_every_link_and_its_key() {
        let db = SqliteDb::open_in_memory().unwrap();
        db.save_shared_report(&link("a", "pc", 10)).unwrap();
        crate::connected::State::default().save(&db).unwrap();
        assert!(db.shared_reports("pc", 0).unwrap().is_empty());
    }
}
