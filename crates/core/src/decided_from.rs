//! On which device a person decided something (v1.2.0): this computer or the
//! name of a paired browser. The connection knows the browser, and the record
//! of a decision is written much deeper, so the name goes along with the task.

use crate::db::{DbResult, SqliteDb};
use rusqlite::{params, Connection};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::future::Future;

pub(crate) const TABLE: &str = "CREATE TABLE IF NOT EXISTS decided_from (
   what TEXT NOT NULL,
   item INTEGER NOT NULL,
   run_id TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
   device TEXT NOT NULL,
   PRIMARY KEY (what, item)
 );
 CREATE INDEX IF NOT EXISTS decided_from_run ON decided_from(run_id);";

tokio::task_local! {
    static BROWSER: String;
}

/// Do the work of a request that came from this paired browser.
pub async fn browser<F: Future>(name: String, work: F) -> F::Output {
    BROWSER.scope(name, work).await
}

/// The paired browser whose request is being done. `None` is this computer.
pub(crate) fn here() -> Option<String> {
    BROWSER.try_with(Clone::clone).ok()
}

/// The same work on another thread still knows where it came from.
pub fn carry<R>(work: impl FnOnce() -> R) -> impl FnOnce() -> R {
    let name = BROWSER.try_with(Clone::clone).ok();
    move || match name {
        Some(name) => BROWSER.sync_scope(name, work),
        None => work(),
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub(crate) enum What {
    /// A row of `node_results`: an approval or answers.
    Result,
    Feedback,
    /// A line of "Sent and changed".
    Action,
    /// An entry of a table.
    Entry,
}

impl What {
    fn text(self) -> &'static str {
        match self {
            Self::Result => "result",
            Self::Feedback => "feedback",
            Self::Action => "action",
            Self::Entry => "entry",
        }
    }
}

/// Mirrored by `DecidedOn` in `src/lib/evidence.ts`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Device {
    /// The paired browser. `None` is this computer.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub browser: Option<String>,
}

/// A decision counts, also when this note cannot be written.
pub(crate) fn note(conn: &Connection, run_id: &str, what: What, item: i64) {
    let device = BROWSER.try_with(Clone::clone).unwrap_or_default();
    let _ = conn.execute(
        "INSERT OR REPLACE INTO decided_from (what, item, run_id, device) VALUES (?1, ?2, ?3, ?4)",
        params![what.text(), item, run_id, device],
    );
}

/// Where the decisions of a run were made. Those from before are not here.
pub(crate) struct Devices(HashMap<(String, i64), String>);

impl Devices {
    pub fn of(db: &SqliteDb, run_id: &str) -> DbResult<Self> {
        let conn = db.connection()?;
        let mut found =
            conn.prepare("SELECT what, item, device FROM decided_from WHERE run_id = ?1")?;
        let rows = found.query_map([run_id], |row| {
            Ok(((row.get(0)?, row.get(1)?), row.get(2)?))
        })?;
        Ok(Self(rows.collect::<Result<_, _>>()?))
    }

    pub fn get(&self, what: What, item: i64) -> Option<Device> {
        let device = self.0.get(&(what.text().to_string(), item))?;
        Some(Device {
            browser: (!device.is_empty()).then(|| device.clone()),
        })
    }
}
