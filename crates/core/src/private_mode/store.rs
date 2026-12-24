//! What a run keeps on this computer: the hidden values, and the texts that
//! its AIs got. Both go when the run is deleted.

use super::veil::Entry;
use super::{Hidden, Privacy};
use crate::db::{DbResult, SqliteDb};
use crate::private_text::{Kind, KINDS};
use rusqlite::{params, OptionalExtension};
use serde::Serialize;

pub(crate) const TABLES: &str = "CREATE TABLE IF NOT EXISTS stand_ins (
   run_id TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
   kind TEXT NOT NULL,
   number INTEGER NOT NULL,
   value TEXT NOT NULL,
   literal INTEGER NOT NULL DEFAULT 0,
   PRIMARY KEY (run_id, kind, number)
 );
 CREATE TABLE IF NOT EXISTS sent_texts (
   id INTEGER PRIMARY KEY AUTOINCREMENT,
   run_id TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
   result_id INTEGER NOT NULL,
   part TEXT NOT NULL,
   text TEXT NOT NULL,
   same_as INTEGER,
   cut INTEGER NOT NULL DEFAULT 0
 );
 CREATE INDEX IF NOT EXISTS sent_texts_run ON sent_texts(run_id, result_id);
 CREATE TABLE IF NOT EXISTS memory_privacy (
   memory_id TEXT PRIMARY KEY REFERENCES memories(id) ON DELETE CASCADE,
   privacy TEXT NOT NULL
 );
 CREATE TABLE IF NOT EXISTS private_sent (
   workflow_id TEXT PRIMARY KEY,
   runs INTEGER NOT NULL,
   last_run TEXT NOT NULL,
   what TEXT NOT NULL,
   recipient TEXT NOT NULL
 );";

/// The longest text that is kept as it was sent.
const LONGEST: usize = 200_000;
/// All texts of one run together. After that only their beginnings are kept.
const MOST_OF_RUN: i64 = 20_000_000;
const SHORT: usize = 2_000;

fn id(kind: Kind) -> String {
    serde_json::to_value(kind)
        .ok()
        .and_then(|value| value.as_str().map(str::to_string))
        .unwrap_or_default()
}

fn kind(id_: &str) -> Option<Kind> {
    KINDS.into_iter().find(|kind| id(*kind) == id_)
}

/// A text that an AI got in one try of a step.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SentText {
    /// `task` for the question itself, or the name of the tool whose answer
    /// it is.
    pub part: String,
    pub text: String,
    /// Only the beginning was kept.
    pub cut: bool,
}

/// The hidden values of a run, by its first run.
pub(super) fn entries(db: &SqliteDb, first_run: &str) -> DbResult<Vec<Entry>> {
    let conn = db.connection()?;
    let mut stmt = conn.prepare(
        "SELECT kind, number, value, literal FROM stand_ins WHERE run_id = ?1 ORDER BY rowid",
    )?;
    let rows = stmt.query_map([first_run], |row| {
        Ok((
            row.get::<_, String>(0)?,
            row.get::<_, u32>(1)?,
            row.get::<_, String>(2)?,
            row.get::<_, bool>(3)?,
        ))
    })?;
    let mut entries = Vec::new();
    for row in rows {
        let (name, number, value, literal) = row?;
        entries.extend(kind(&name).map(|kind| Entry {
            kind,
            number,
            value,
            literal,
        }));
    }
    Ok(entries)
}

/// Save a value with its number. Of a password only the number: Orchevia keeps
/// no passwords outside the store of the computer.
pub(super) fn add(db: &SqliteDb, first_run: &str, entry: &Entry) -> DbResult<()> {
    let value = match entry.kind {
        Kind::Secret if !entry.literal => "",
        _ => &entry.value,
    };
    db.connection()?.execute(
        "INSERT INTO stand_ins (run_id, kind, number, value, literal) VALUES (?1, ?2, ?3, ?4, ?5)",
        params![
            first_run,
            id(entry.kind),
            entry.number,
            value,
            entry.literal
        ],
    )?;
    Ok(())
}

impl SqliteDb {
    /// The values behind the stand-ins of a run. Only for the person at this
    /// computer.
    pub fn hidden_values(&self, run_id: &str) -> DbResult<Vec<Hidden>> {
        let first = self.first_run(run_id)?;
        let entries = entries(self, &first)?;
        Ok(entries
            .iter()
            .filter(|entry| !entry.literal)
            .map(Hidden::of)
            .collect())
    }

    /// The values whose stand-ins are in the texts of one row.
    pub fn hidden_in(&self, run_id: &str, result_id: i64) -> DbResult<Vec<Hidden>> {
        let mut labels = std::collections::HashSet::new();
        for sent in self.sent_texts(run_id, result_id)? {
            for hit in super::stand_ins::find(&sent.text) {
                labels.extend(hit.numbers.iter().map(|(number, _, _)| (hit.kind, *number)));
            }
        }
        let mut values = self.hidden_values(run_id)?;
        values.retain(|one| {
            let number = one.label.rsplit(' ').next();
            number
                .and_then(|number| number.parse().ok())
                .is_some_and(|number| labels.contains(&(one.kind, number)))
        });
        Ok(values)
    }

    /// What the AI of one row got, in the order in which it got it.
    pub fn sent_texts(&self, run_id: &str, result_id: i64) -> DbResult<Vec<SentText>> {
        let conn = self.connection()?;
        let mut stmt = conn.prepare(
            "SELECT sent.part, COALESCE(first.text, sent.text), sent.cut
             FROM sent_texts sent LEFT JOIN sent_texts first ON first.id = sent.same_as
             WHERE sent.run_id = ?1 AND sent.result_id = ?2 ORDER BY sent.id",
        )?;
        let rows = stmt.query_map(params![run_id, result_id], |row| {
            Ok(SentText {
                part: row.get(0)?,
                text: row.get(1)?,
                cut: row.get(2)?,
            })
        })?;
        Ok(rows.collect::<Result<_, _>>()?)
    }

    /// The strictest choice of the runs that wrote in a memory.
    pub(super) fn memory_privacy(&self, memory_id: &str) -> DbResult<Option<Privacy>> {
        let saved: Option<String> = self
            .connection()?
            .query_row(
                "SELECT saved.privacy FROM memory_privacy saved
                 JOIN memories ON memories.id = saved.memory_id
                 WHERE saved.memory_id = ?1 AND (TRIM(memories.summary) <> ''
                   OR EXISTS (SELECT 1 FROM memory_entries WHERE memory_id = ?1))",
                [memory_id],
                |row| row.get(0),
            )
            .optional()?;
        Ok(saved.map(|text| serde_json::from_str(&text)).transpose()?)
    }

    /// A run with this choice writes in a memory.
    pub(crate) fn tighten_memory(&self, memory_id: &str, privacy: &Privacy) -> DbResult<()> {
        let both = match self.memory_privacy(memory_id)? {
            Some(before) => before.and(privacy.clone()),
            None => privacy.clone(),
        };
        let text = serde_json::to_string(&both.tidy())?;
        self.connection()?.execute(
            "INSERT INTO memory_privacy (memory_id, privacy) VALUES (?1, ?2)
             ON CONFLICT(memory_id) DO UPDATE SET privacy = excluded.privacy",
            [memory_id, &text],
        )?;
        Ok(())
    }

    /// Keep a text as an AI gets it. A try with the same text points to the
    /// first one.
    pub(crate) fn note_sent(
        &self,
        run_id: &str,
        result_id: i64,
        part: &str,
        text: &str,
    ) -> DbResult<()> {
        let conn = self.connection()?;
        let used: i64 = conn.query_row(
            "SELECT COALESCE(SUM(LENGTH(text)), 0) FROM sent_texts WHERE run_id = ?1",
            [run_id],
            |row| row.get(0),
        )?;
        let most = if used > MOST_OF_RUN { SHORT } else { LONGEST };
        let kept: String = text.chars().take(most).collect();
        let cut = kept.len() < text.len();
        let same: Option<i64> = conn
            .query_row(
                "SELECT id FROM sent_texts
                 WHERE run_id = ?1 AND same_as IS NULL AND text = ?2 AND cut = ?3 LIMIT 1",
                params![run_id, kept, cut],
                |row| row.get(0),
            )
            .optional()?;
        let stored = if same.is_some() { "" } else { &kept };
        conn.execute(
            "INSERT INTO sent_texts (run_id, result_id, part, text, same_as, cut)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
            params![run_id, result_id, part, stored, same, cut],
        )?;
        Ok(())
    }
}
