//! Entries of a table that wait for a person (v1.2.0).
//!
//! A File step writes what is new and clear by itself. Everything else waits
//! here, with what it was made from, until somebody decides. Every look judges
//! the entries again beside the table as it is now, so a row that somebody
//! changed by hand counts. A decision only counts for what the person saw, and
//! only once.

use crate::actions::{self, Doing, End, Intent, Kind, Look, Start};
use crate::db::{DbError, DbResult, SqliteDb};
use crate::decided_from::{self, What};
use crate::einvoice::OfSupplier;
use crate::record_table::{is_open_elsewhere, name_of};
use crate::records::{
    self, Case, Difference, Entry, FieldType, Judged, Outcome, Problem, RecordField, RecordWork,
    Sheet, Typed,
};
use chrono::{DateTime, NaiveDate, Utc};
use rusqlite::{params, Row};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashMap, HashSet};
use std::fs::File;
use std::path::{Path, PathBuf};
use std::sync::MutexGuard;
use std::time::Duration;

pub(crate) const TABLE: &str = "CREATE TABLE IF NOT EXISTS record_entries (
   id INTEGER PRIMARY KEY AUTOINCREMENT,
   run_id TEXT NOT NULL,
   workflow_id TEXT NOT NULL,
   workflow_name TEXT NOT NULL,
   node_id TEXT NOT NULL,
   step TEXT NOT NULL,
   place TEXT NOT NULL,
   settings TEXT NOT NULL,
   entry TEXT NOT NULL,
   digest TEXT NOT NULL,
   typed TEXT NOT NULL DEFAULT '{}',
   line TEXT NOT NULL DEFAULT '',
   state TEXT NOT NULL,
   revision INTEGER NOT NULL DEFAULT 1,
   created_at TEXT NOT NULL,
   decided_at TEXT NOT NULL DEFAULT ''
 );
 CREATE INDEX IF NOT EXISTS record_entries_place ON record_entries(place, state);
 CREATE INDEX IF NOT EXISTS record_entries_run ON record_entries(run_id, node_id);";

const LOCK_WAIT: Duration = Duration::from_secs(30);
/// How often a table is read again when somebody changes it meanwhile.
pub(crate) const MAX_TRIES: usize = 5;
/// How long the list keeps what is settled. A skipped entry is remembered.
const KEEP_DAYS: i64 = 90;
const MAX_SETTLED: usize = 50;
const MAX_WAITING: usize = 2_000;
/// How many of them are looked at in one go.
const MAX_SHOWN: usize = 500;
/// A value of a very long text is only shown from its beginning.
const MAX_TEXT: usize = 2_000;

/// What became of an entry.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum State {
    Waiting,
    Added,
    /// The table had it already.
    Same,
    /// It took the place of the old row.
    Replaced,
    /// The old row stays.
    Kept,
    Skipped,
}

impl State {
    fn text(self) -> &'static str {
        match self {
            Self::Waiting => "waiting",
            Self::Added => "added",
            Self::Same => "same",
            Self::Replaced => "replaced",
            Self::Kept => "kept",
            Self::Skipped => "skipped",
        }
    }

    fn read(text: &str) -> Self {
        match text {
            "added" => Self::Added,
            "same" => Self::Same,
            "replaced" => Self::Replaced,
            "kept" => Self::Kept,
            "skipped" => Self::Skipped,
            _ => Self::Waiting,
        }
    }

    /// For somebody who decides about it a second time.
    fn already(self) -> &'static str {
        match self {
            Self::Waiting => {
                "This entry changed since you opened it. Look at it again, then decide."
            }
            Self::Added | Self::Same => {
                "Somebody decided about this entry already: it is in the table."
            }
            Self::Replaced => "Somebody decided about this entry already: it replaced the old row.",
            Self::Kept => "Somebody decided about this entry already: the old row stays.",
            Self::Skipped => "Somebody decided about this entry already: it was left out.",
        }
    }
}

/// The step that keeps the records.
#[derive(Debug, Clone, Copy)]
pub(crate) struct Keeper<'a> {
    pub run_id: &'a str,
    pub workflow_id: &'a str,
    pub workflow_name: &'a str,
    pub node_id: &'a str,
    pub step: &'a str,
}

#[derive(Debug, Clone)]
struct Stored {
    id: i64,
    run_id: String,
    workflow_id: String,
    workflow_name: String,
    node_id: String,
    step: String,
    place: String,
    settings: String,
    entry: Entry,
    typed: Typed,
    state: State,
    revision: i64,
    created_at: String,
    decided_at: String,
}

const COLUMNS: &str = "id, run_id, workflow_id, workflow_name, node_id, step, place, settings, entry, typed, state, revision, created_at, decided_at";

fn stored(row: &Row<'_>) -> rusqlite::Result<Stored> {
    let entry: String = row.get(8)?;
    let typed: String = row.get(9)?;
    let state: String = row.get(10)?;
    Ok(Stored {
        id: row.get(0)?,
        run_id: row.get(1)?,
        workflow_id: row.get(2)?,
        workflow_name: row.get(3)?,
        node_id: row.get(4)?,
        step: row.get(5)?,
        place: row.get(6)?,
        settings: row.get(7)?,
        entry: serde_json::from_str(&entry).unwrap_or_default(),
        typed: serde_json::from_str(&typed).unwrap_or_default(),
        state: State::read(&state),
        revision: row.get(11)?,
        created_at: row.get(12)?,
        decided_at: row.get(13)?,
    })
}

/// The same for an entry that comes again: what it says about the fields.
pub(crate) fn digest_of(work: &RecordWork, entry: &Entry) -> String {
    let mut parts = Vec::new();
    for field in &work.fields {
        let key = crate::data::column_key(&field.name);
        for part in entry {
            if crate::data::column_key(&part.name) == key && !part.text.trim().is_empty() {
                parts.push(key.clone());
                let vat = Some(crate::records::plain_vat(&part.text))
                    .filter(|vat| field.says(OfSupplier::Vat) && !vat.is_empty());
                parts.push(vat.unwrap_or_else(|| crate::values::alike(&part.text)));
                // `1.250` is another question as a number than as a text.
                let amount = crate::values::amount(&part.text, crate::values::Style::default());
                if part.number && amount.is_err() {
                    parts.push("number".into());
                }
            }
        }
    }
    if parts.is_empty() {
        parts.extend(entry.iter().map(|part| part.text.clone()));
    }
    let parts: Vec<&str> = parts.iter().map(String::as_str).collect();
    actions::digest(&parts)
}

/// Nobody else writes this table as long as it lives.
pub(crate) struct Alone {
    _here: MutexGuard<'static, ()>,
    _everywhere: Option<File>,
}

pub(crate) fn alone(db: &SqliteDb, place: &Path) -> Result<Alone, String> {
    let here = crate::file_step::one_at_a_time();
    let folder = {
        let conn = db.connection().map_err(|error| error.to_string())?;
        conn.path()
            .filter(|path| !path.is_empty())
            .map(|path| Path::new(path).with_file_name("locks"))
    };
    let everywhere = match folder {
        // A database in memory belongs to this process alone.
        None => None,
        Some(folder) => {
            let name = actions::digest(&[&crate::paths::with_slashes(place)]);
            let cannot = |error: std::io::Error| format!("The table cannot be locked: {error}");
            std::fs::create_dir_all(&folder).map_err(cannot)?;
            let lock = folder.join(format!("table-{}.lock", &name[..32]));
            let lock = crate::ownership::lock_within(&lock, LOCK_WAIT).map_err(cannot)?;
            Some(lock.ok_or("Another run is still writing this table. Try again soon.")?)
        }
    };
    Ok(Alone {
        _here: here,
        _everywhere: everywhere,
    })
}

/// What became of the very same entry before.
#[derive(Debug, Clone)]
pub(crate) struct Before {
    pub state: State,
    pub typed: Typed,
}

impl SqliteDb {
    /// What became of the same entries before, the last time that each came.
    /// `until`: as it was at this time.
    pub(crate) fn decided_records(
        &self,
        place: &str,
        work: &RecordWork,
        entries: &[Entry],
        until: Option<DateTime<Utc>>,
    ) -> DbResult<Vec<Option<Before>>> {
        let until = until.map(|until| until.to_rfc3339());
        let conn = self.connection()?;
        let mut found = conn.prepare(
            "SELECT CASE WHEN decided_at >= ?3 THEN 'waiting' ELSE state END, typed
             FROM record_entries WHERE place = ?1 AND digest = ?2
               AND (?3 IS NULL OR created_at < ?3)
             ORDER BY id DESC LIMIT 1",
        )?;
        let mut all = Vec::with_capacity(entries.len());
        for entry in entries {
            let mut rows = found.query(params![place, digest_of(work, entry), until])?;
            let Some(row) = rows.next()? else {
                all.push(None);
                continue;
            };
            let (state, typed): (String, String) = (row.get(0)?, row.get(1)?);
            all.push(Some(Before {
                state: State::read(&state),
                typed: serde_json::from_str(&typed).unwrap_or_default(),
            }));
        }
        Ok(all)
    }

    /// Whether an entry took the place of a row in this table since then. What
    /// that row said is not kept.
    pub(crate) fn replaced_since(&self, place: &str, at: DateTime<Utc>) -> DbResult<bool> {
        Ok(self.connection()?.query_row(
            "SELECT EXISTS (SELECT 1 FROM record_entries
               WHERE place = ?1 AND state = 'replaced' AND decided_at >= ?2)",
            [place, &at.to_rfc3339()],
            |row| row.get(0),
        )?)
    }

    /// Let a person look at these entries. The same one never waits twice.
    /// Gives back how many are new.
    pub(crate) fn keep_records(
        &self,
        keeper: Keeper<'_>,
        place: &str,
        work: &RecordWork,
        entries: &[(&Entry, &Typed)],
    ) -> DbResult<usize> {
        let settings = serde_json::to_string(work)?;
        let now = Utc::now();
        let old = (now - chrono::Duration::days(KEEP_DAYS)).to_rfc3339();
        let now = now.to_rfc3339();
        let mut conn = self.connection()?;
        let tx = conn.transaction()?;
        // What a person typed or left out is remembered.
        tx.execute(
            "DELETE FROM record_entries WHERE state IN ('added', 'same', 'replaced')
               AND typed = '{}' AND decided_at < ?1",
            [old],
        )?;
        let mut waiting = 0;
        for (entry, typed) in entries {
            waiting += tx.execute(
                "INSERT INTO record_entries (run_id, workflow_id, workflow_name, node_id, step,
                   place, settings, entry, typed, digest, state, created_at)
                 SELECT ?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,'waiting',?11
                 WHERE NOT EXISTS (SELECT 1 FROM record_entries
                   WHERE place = ?6 AND digest = ?10 AND state = 'waiting')",
                params![
                    keeper.run_id,
                    keeper.workflow_id,
                    keeper.workflow_name,
                    keeper.node_id,
                    keeper.step,
                    place,
                    settings,
                    serde_json::to_string(entry)?,
                    serde_json::to_string(typed)?,
                    digest_of(work, entry),
                    now,
                ],
            )?;
        }
        tx.commit()?;
        Ok(waiting)
    }

    fn records_where(&self, rest: &str, values: impl rusqlite::Params) -> DbResult<Vec<Stored>> {
        let conn = self.connection()?;
        let mut found = conn.prepare(&format!(
            "SELECT {COLUMNS} FROM record_entries WHERE {rest}"
        ))?;
        let rows = found.query_map(values, stored)?;
        Ok(rows.collect::<Result<_, _>>()?)
    }

    fn record(&self, id: i64) -> DbResult<Option<Stored>> {
        Ok(self.records_where("id = ?1", [id])?.pop())
    }

    fn waiting_records(&self, place: &str) -> DbResult<Vec<Stored>> {
        self.records_where(
            "place = ?1 AND state = 'waiting' ORDER BY id LIMIT ?2",
            params![place, MAX_WAITING as i64],
        )
    }

    /// What a person decides now.
    fn settle_record(&self, one: &Stored, state: State, typed: &Typed) -> DbResult<bool> {
        let done = self.settle_as(one, state, typed)?;
        if done {
            decided_from::note(&*self.connection()?, &one.run_id, What::Entry, one.id);
        }
        Ok(done)
    }

    /// Settle an entry that still waits as it was seen. `false`: somebody else
    /// was first.
    fn settle_as(&self, one: &Stored, state: State, typed: &Typed) -> DbResult<bool> {
        let decided = if state == State::Waiting {
            String::new()
        } else {
            Utc::now().to_rfc3339()
        };
        let changed = self.connection()?.execute(
            "UPDATE record_entries SET state = ?3, typed = ?4, line = '', decided_at = ?5,
               revision = revision + 1
             WHERE id = ?1 AND revision = ?2 AND state = ?6",
            params![
                one.id,
                one.revision,
                state.text(),
                serde_json::to_string(typed)?,
                decided,
                one.state.text()
            ],
        )?;
        Ok(changed > 0)
    }

    /// Write down what is about to be written, so that it is known when that
    /// breaks off.
    fn try_record(&self, id: i64, typed: &Typed, line: &str) -> DbResult<()> {
        self.connection()?.execute(
            "UPDATE record_entries SET typed = ?2, line = ?3 WHERE id = ?1 AND state = 'waiting'",
            params![id, serde_json::to_string(typed)?, line],
        )?;
        Ok(())
    }
}

// -- What a person sees --------------------------------------------------------------

/// A table with entries that wait. Mirrored by `RecordsWaiting` in
/// `src/lib/records.ts`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Waiting {
    pub place: String,
    pub name: String,
    pub workflow_name: String,
    pub count: usize,
    pub since: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Do {
    /// Write a new row.
    Add,
    /// Write it in the place of the old row.
    Replace,
    /// Leave the old row as it is.
    Keep,
    /// Leave the entry out.
    Skip,
    /// Only keep what was typed.
    Save,
    /// Put an entry that was left out back into the list.
    Reopen,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FieldValue {
    pub field: String,
    #[serde(rename = "type")]
    pub kind: FieldType,
    /// As it goes into the table, or as it came when it is unclear.
    pub text: String,
    pub clear: bool,
    /// A person typed it.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub typed: bool,
}

/// An entry that waits, beside the table as it is now. Mirrored by
/// `RecordEntry`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Entered {
    pub id: i64,
    pub revision: i64,
    pub run_id: String,
    pub workflow_id: String,
    pub workflow_name: String,
    /// The step that keeps the table. Two of them can have the same name.
    pub node_id: String,
    pub step: String,
    pub created_at: String,
    /// The values that tell it from others.
    pub title: String,
    pub outcome: Outcome,
    pub values: Vec<FieldValue>,
    /// Everything that the step before said about it.
    pub came: Entry,
    pub problems: Vec<Problem>,
    pub differences: Vec<Difference>,
    /// The row of the table that has this record, as it stands there.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub old_row: Option<String>,
    /// The row as it would be written.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub new_row: Option<String>,
    /// An entry before it that is new and has the same record.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub twin: Option<i64>,
    /// What this entry can do now.
    pub can: Vec<Do>,
    /// What a decision compares: the rows as the person saw them.
    pub seen: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Settled {
    pub id: i64,
    pub revision: i64,
    pub title: String,
    pub state: State,
    pub decided_at: String,
    pub run_id: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Review {
    pub place: String,
    pub name: String,
    pub fields: Vec<RecordField>,
    /// The first line of the table.
    pub head: String,
    /// How many rows it has now.
    pub rows: usize,
    /// Why nothing can be written now.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub problem: Option<String>,
    /// Another program seems to have it open.
    pub open_elsewhere: bool,
    /// How many wait. The list has the first ones.
    pub waiting: usize,
    pub entries: Vec<Entered>,
    /// What became of the last ones, newest first.
    pub settled: Vec<Settled>,
}

/// What a correction changes, before it is saved.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Checked {
    pub entry: Entered,
    /// Other entries that become something else with it.
    pub others: Vec<Effect>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Effect {
    pub id: i64,
    pub title: String,
    pub before: Outcome,
    pub after: Outcome,
}

/// What a person decides about one entry.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Decision {
    pub id: i64,
    pub revision: i64,
    #[serde(rename = "do")]
    pub act: Do,
    /// The values that the person typed instead, by the name of the field.
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub values: Typed,
    #[serde(default)]
    pub seen: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Decided {
    pub id: i64,
    /// Why it was not done. Then nothing changed.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub problem: Option<String>,
}

fn read_settings(text: &str) -> RecordWork {
    serde_json::from_str(text).unwrap_or_default()
}

fn case<'e>(one: &'e Stored, typed: &'e Typed, accepted: bool) -> Case<'e> {
    Case {
        entry: &one.entry,
        typed,
        accepted,
    }
}

/// What was typed before, with what is typed now on top.
fn with_typed(one: &Stored, values: &Typed) -> Typed {
    let mut typed = one.typed.clone();
    typed.extend(values.clone());
    typed
}

fn entered(
    work: &RecordWork,
    sheet: &Sheet<'_>,
    one: &Stored,
    typed: &Typed,
    judged: &Judged,
) -> Entered {
    let values: Vec<FieldValue> = (work.fields.iter().zip(&judged.values))
        .map(|(field, value)| {
            let name = field.name.trim();
            let raw = || match typed.get(name) {
                Some(text) => text.clone(),
                None => {
                    let key = crate::data::column_key(name);
                    let found = one.entry.iter().find(|part| {
                        crate::data::column_key(&part.name) == key && !part.text.trim().is_empty()
                    });
                    found.map_or_else(String::new, |part| part.text.clone())
                }
            };
            FieldValue {
                field: name.to_string(),
                kind: field.kind,
                text: value.as_ref().map_or_else(raw, ToString::to_string),
                clear: value.is_some(),
                typed: typed.contains_key(name),
            }
        })
        .collect();
    let is_whole = !matches!(judged.outcome, Outcome::Unclear | Outcome::Incomplete);
    let one_row = match judged.rows.as_slice() {
        [row] => Some(*row),
        _ => None,
    };
    let old_row = judged.rows.last().map(|row| sheet.table.row_text(*row));
    let new_row = match (judged.outcome, one_row) {
        (Outcome::Ready | Outcome::Unusual, _) => Some(sheet.new_line(&judged.values)),
        (Outcome::Revised, Some(row)) => Some(sheet.changed_line(row, &judged.values)),
        _ => None,
    };
    let mut can = Vec::new();
    if is_whole && judged.twin.is_none() {
        match judged.outcome {
            Outcome::Ready | Outcome::Unusual => can.push(Do::Add),
            Outcome::Revised if one_row.is_some() => can.push(Do::Replace),
            _ => {}
        }
        if matches!(judged.outcome, Outcome::Revised | Outcome::Duplicate) {
            can.push(Do::Keep);
        }
    }
    if !can.contains(&Do::Keep) {
        can.push(Do::Skip);
    }
    let mut problems = judged.problems.clone();
    if judged.outcome == Outcome::Revised && judged.rows.len() > 1 {
        problems.push(Problem {
            field: String::new(),
            what: Outcome::Revised,
            why: format!(
                "The table has this record in {} rows, so nobody can tell which one is replaced. Correct the table by hand.",
                judged.rows.len()
            ),
            may: Vec::new(),
        });
    }
    let seen = actions::digest(&[
        &serde_json::to_string(&judged.outcome).unwrap_or_default(),
        old_row.as_deref().unwrap_or_default(),
        new_row.as_deref().unwrap_or_default(),
    ]);
    let title = match records::title_of(work, &judged.values) {
        title if title.is_empty() => {
            let first = one.entry.iter().map(|part| part.text.trim());
            let first = first.filter(|text| !text.is_empty()).take(2);
            let words = first.collect::<Vec<_>>().join(" · ");
            words.chars().take(80).collect()
        }
        title => title,
    };
    Entered {
        id: one.id,
        revision: one.revision,
        run_id: one.run_id.clone(),
        workflow_id: one.workflow_id.clone(),
        workflow_name: one.workflow_name.clone(),
        node_id: one.node_id.clone(),
        step: one.step.clone(),
        created_at: one.created_at.clone(),
        title,
        outcome: judged.outcome,
        values,
        came: in_short(&one.entry),
        problems,
        differences: judged.differences.clone(),
        old_row,
        new_row,
        twin: None,
        can,
        seen,
    }
}

fn in_short(entry: &Entry) -> Entry {
    let mut entry = entry.clone();
    for part in &mut entry {
        if part.text.chars().count() > MAX_TEXT {
            part.text = part.text.chars().take(MAX_TEXT).collect();
            part.text.push('…');
        }
    }
    entry
}

fn today() -> NaiveDate {
    chrono::Local::now().date_naive()
}

/// Every table that has entries which wait.
pub fn waiting(db: &SqliteDb) -> DbResult<Vec<Waiting>> {
    let conn = db.connection()?;
    let mut found = conn.prepare(
        "SELECT place, workflow_name, COUNT(*), MIN(created_at), MAX(id) FROM record_entries
         WHERE state = 'waiting' GROUP BY place ORDER BY MAX(id) DESC",
    )?;
    let rows = found.query_map([], |row| {
        let place: String = row.get(0)?;
        Ok(Waiting {
            name: name_of(Path::new(&place)),
            place,
            workflow_name: row.get(1)?,
            count: row.get::<_, i64>(2)?.max(0) as usize,
            since: row.get(3)?,
        })
    })?;
    Ok(rows.collect::<Result<_, _>>()?)
}

/// Why nothing can be written into this table now, apart from what it holds.
fn place_problem(path: &Path) -> Option<String> {
    let folder = path.parent()?;
    (!folder.is_dir()).then(|| {
        format!(
            "The folder {} is not there now, so nothing can be written. Connect the disk or put the folder back, then look again.",
            crate::paths::with_slashes(folder)
        )
    })
}

/// The entries of one table that wait, with what became of the last ones.
pub fn review(db: &SqliteDb, place: &str) -> Result<Review, String> {
    let path = PathBuf::from(place);
    recover(db, &path)?;
    let read = |error: DbError| error.to_string();
    let rows = db.waiting_records(place).map_err(read)?;
    let settled = db
        .records_where(
            "place = ?1 AND state != 'waiting' ORDER BY decided_at DESC, id DESC LIMIT ?2",
            params![place, MAX_SETTLED as i64],
        )
        .map_err(read)?;
    let newest = rows.last().or(settled.first());
    let Some(newest) = newest else {
        return Err("No step kept records in this table yet.".into());
    };
    let fields = read_settings(&newest.settings).fields;
    let mut all = Review {
        place: place.to_string(),
        name: name_of(&path),
        fields,
        head: String::new(),
        rows: 0,
        problem: place_problem(&path),
        open_elsewhere: is_open_elsewhere(&path),
        waiting: rows.len(),
        entries: Vec::new(),
        settled: settled.iter().map(settled_one).collect(),
    };
    for (work, group) in groups(&rows) {
        let sheet = match Sheet::open(&path, &work) {
            Ok(sheet) => sheet,
            Err(problem) => {
                all.problem.get_or_insert(problem);
                all.entries
                    .extend(group.iter().map(|one| unread(&work, one)));
                continue;
            }
        };
        all.head = sheet.table.head();
        all.rows = sheet.table.len();
        let cases: Vec<Case<'_>> = group
            .iter()
            .map(|one| case(one, &one.typed, false))
            .collect();
        let judged = sheet.judge(&cases, today());
        for (one, judged) in group.iter().zip(&judged) {
            let mut seen = entered(&work, &sheet, one, &one.typed, judged);
            seen.twin = judged.twin.and_then(|at| group.get(at)).map(|one| one.id);
            all.entries.push(seen);
        }
    }
    all.entries.sort_by_key(|one| one.id);
    all.entries.truncate(MAX_SHOWN);
    Ok(all)
}

fn settled_one(one: &Stored) -> Settled {
    let work = read_settings(&one.settings);
    let said = records::read_entry(&work, &one.entry, &one.typed, today());
    Settled {
        id: one.id,
        revision: one.revision,
        title: records::title_of(&work, &said.values),
        state: one.state,
        decided_at: one.decided_at.clone(),
        run_id: one.run_id.clone(),
    }
}

/// An entry whose table cannot be read now: it can only be left out.
fn unread(work: &RecordWork, one: &Stored) -> Entered {
    let said = records::read_entry(work, &one.entry, &one.typed, today());
    let text = |at: usize| {
        said.values
            .get(at)
            .and_then(Option::as_ref)
            .map(ToString::to_string)
    };
    let first = said
        .problems
        .first()
        .map_or(Outcome::Unclear, |one| one.what);
    Entered {
        id: one.id,
        revision: one.revision,
        run_id: one.run_id.clone(),
        workflow_id: one.workflow_id.clone(),
        workflow_name: one.workflow_name.clone(),
        node_id: one.node_id.clone(),
        step: one.step.clone(),
        created_at: one.created_at.clone(),
        title: records::title_of(work, &said.values),
        outcome: first,
        values: (work.fields.iter().enumerate())
            .map(|(at, field)| FieldValue {
                field: field.name.trim().to_string(),
                kind: field.kind,
                text: text(at).unwrap_or_default(),
                clear: text(at).is_some(),
                typed: one.typed.contains_key(field.name.trim()),
            })
            .collect(),
        came: in_short(&one.entry),
        problems: said.problems,
        differences: Vec::new(),
        old_row: None,
        new_row: None,
        twin: None,
        can: vec![Do::Skip],
        seen: String::new(),
    }
}

/// The entries with the same settings are judged together.
fn groups(rows: &[Stored]) -> Vec<(RecordWork, Vec<&Stored>)> {
    let mut found: Vec<(&str, Vec<&Stored>)> = Vec::new();
    for one in rows {
        match found
            .iter_mut()
            .find(|(settings, _)| *settings == one.settings)
        {
            Some((_, group)) => group.push(one),
            None => found.push((&one.settings, vec![one])),
        }
    }
    (found.into_iter())
        .map(|(settings, group)| (read_settings(settings), group))
        .collect()
}

/// What a correction would do, also to the other entries. Nothing is saved.
pub fn check(db: &SqliteDb, id: i64, values: &Typed) -> Result<Checked, String> {
    let read = |error: DbError| error.to_string();
    let one = db.record(id).map_err(read)?.ok_or(GONE)?;
    if one.state != State::Waiting {
        return Err(one.state.already().into());
    }
    let work = read_settings(&one.settings);
    let sheet = Sheet::open(Path::new(&one.place), &work)?;
    let rows = db.waiting_records(&one.place).map_err(read)?;
    let others: Vec<&Stored> = rows
        .iter()
        .filter(|other| other.id != id && other.settings == one.settings)
        .collect();
    let day = today();
    let before: Vec<Case<'_>> = rows
        .iter()
        .filter(|other| other.settings == one.settings)
        .map(|other| case(other, &other.typed, false))
        .collect();
    let ids: Vec<i64> = (rows.iter())
        .filter(|other| other.settings == one.settings)
        .map(|other| other.id)
        .collect();
    let before: HashMap<i64, Outcome> = (ids.into_iter())
        .zip(
            sheet
                .judge(&before, day)
                .into_iter()
                .map(|judged| judged.outcome),
        )
        .collect();
    let typed = with_typed(&one, values);
    let mut after = vec![case(&one, &typed, true)];
    after.extend(others.iter().map(|other| case(other, &other.typed, false)));
    let after = sheet.judge(&after, day);
    let mut effects = Vec::new();
    for (other, judged) in others.iter().zip(after.iter().skip(1)) {
        let was = before.get(&other.id).copied().unwrap_or(judged.outcome);
        if was != judged.outcome {
            effects.push(Effect {
                id: other.id,
                title: entered(&work, &sheet, other, &other.typed, judged).title,
                before: was,
                after: judged.outcome,
            });
        }
    }
    let judged = after.first().ok_or(GONE)?;
    let mut entry = entered(&work, &sheet, &one, &typed, judged);
    if !entry.can.contains(&Do::Add) && !entry.can.contains(&Do::Replace) {
        entry.can.push(Do::Save);
    }
    Ok(Checked {
        entry,
        others: effects,
    })
}

const GONE: &str = "This entry is not there any more. Load the list again.";

// -- Deciding -------------------------------------------------------------------------

/// Writing that broke off: look at the table itself for what became of it.
pub(crate) fn recover(db: &SqliteDb, path: &Path) -> Result<(), String> {
    let place = crate::paths::with_slashes(path);
    let read = |error: DbError| error.to_string();
    let open = |db: &SqliteDb| {
        db.records_where("place = ?1 AND state = 'waiting' AND line != ''", [&place])
    };
    if open(db).map_err(read)?.is_empty() {
        return Ok(());
    }
    let _alone = alone(db, path)?;
    for one in open(db).map_err(read)? {
        let work = read_settings(&one.settings);
        let Ok(sheet) = Sheet::open(path, &work) else {
            continue;
        };
        let judged = sheet.judge(&[case(&one, &one.typed, false)], today());
        let Some(judged) = judged.first() else {
            continue;
        };
        let is_there = judged.outcome == Outcome::Duplicate;
        let lines = db
            .sent_before(&one.run_id, &one.node_id)
            .map_err(read)?
            .into_iter()
            .filter(|line| line.part == judged.key && line.state != actions::State::Confirmed);
        for line in lines {
            let end = if is_there {
                End::found("")
            } else {
                End::not_there()
            };
            db.close_action(line.id, &end).map_err(read)?;
        }
        if is_there {
            db.settle_as(&one, State::Added, &one.typed)
        } else {
            db.try_record(one.id, &one.typed, "").map(|()| true)
        }
        .map_err(read)?;
    }
    Ok(())
}

/// One entry that a decision writes.
struct Write<'a> {
    one: &'a Stored,
    typed: Typed,
    state: State,
    /// The row that it replaces.
    row: Option<usize>,
    line: String,
    title: String,
    key: String,
}

/// Do what a person decided, each only when it is still as they saw it.
pub fn decide(db: &SqliteDb, decisions: &[Decision]) -> Result<Vec<Decided>, String> {
    let read = |error: DbError| error.to_string();
    let mut places: Vec<String> = Vec::new();
    let mut problems: HashMap<i64, String> = HashMap::new();
    for decision in decisions {
        match db.record(decision.id).map_err(read)? {
            Some(one) if !places.contains(&one.place) => places.push(one.place),
            Some(_) => {}
            None => {
                problems.insert(decision.id, GONE.into());
            }
        }
    }
    for place in places {
        let path = PathBuf::from(&place);
        recover(db, &path)?;
        let _alone = alone(db, &path)?;
        problems.extend(decide_in(db, &path, decisions)?);
    }
    Ok((decisions.iter())
        .map(|decision| Decided {
            id: decision.id,
            problem: problems.get(&decision.id).cloned(),
        })
        .collect())
}

/// The decisions about one table. Gives back those that were not done.
fn decide_in(
    db: &SqliteDb,
    path: &Path,
    decisions: &[Decision],
) -> Result<HashMap<i64, String>, String> {
    let read = |error: DbError| error.to_string();
    let place = crate::paths::with_slashes(path);
    let mut problems: HashMap<i64, String> = HashMap::new();
    let mut open: Vec<(Stored, &Decision)> = Vec::new();
    let mut known = HashSet::new();
    for decision in decisions {
        let Some(one) = db.record(decision.id).map_err(read)? else {
            continue;
        };
        if one.place != place || !known.insert(one.id) {
            continue;
        }
        let again = decision.act == Do::Reopen && matches!(one.state, State::Skipped | State::Kept);
        if one.revision != decision.revision || (one.state != State::Waiting && !again) {
            problems.insert(one.id, one.state.already().into());
            continue;
        }
        let state = match decision.act {
            Do::Skip => State::Skipped,
            Do::Reopen => State::Waiting,
            _ => {
                open.push((one, decision));
                continue;
            }
        };
        let typed = one.typed.clone();
        if !db.settle_record(&one, state, &typed).map_err(read)? {
            problems.insert(one.id, State::Waiting.already().into());
        }
    }
    if open.is_empty() {
        return Ok(problems);
    }
    if let Some(problem) = place_problem(path) {
        problems.extend(open.iter().map(|(one, _)| (one.id, problem.clone())));
        return Ok(problems);
    }
    // Each step of a run writes its own rows, so that taking back one run leaves
    // those of the others.
    let mut groups: Vec<Vec<&(Stored, &Decision)>> = Vec::new();
    for one in &open {
        let its = |one: &Stored| {
            (
                one.settings.clone(),
                one.run_id.clone(),
                one.node_id.clone(),
            )
        };
        let same = |group: &&mut Vec<&(Stored, &Decision)>| {
            (group.first()).is_some_and(|first| its(&first.0) == its(&one.0))
        };
        match groups.iter_mut().find(same) {
            Some(group) => group.push(one),
            None => groups.push(vec![one]),
        }
    }
    for group in groups {
        let settings = group.first().map(|(one, _)| read_settings(&one.settings));
        match write_group(db, path, &settings.unwrap_or_default(), &group) {
            Ok(found) => problems.extend(found),
            Err(problem) => {
                problems.extend(group.iter().map(|(one, _)| (one.id, problem.clone())));
            }
        }
    }
    Ok(problems)
}

fn write_group(
    db: &SqliteDb,
    path: &Path,
    work: &RecordWork,
    group: &[&(Stored, &Decision)],
) -> Result<HashMap<i64, String>, String> {
    let read = |error: DbError| error.to_string();
    for _ in 0..MAX_TRIES {
        let mut problems: HashMap<i64, String> = HashMap::new();
        let sheet = Sheet::open(path, work)?;
        let typed: Vec<Typed> = (group.iter())
            .map(|(one, decision)| with_typed(one, &decision.values))
            .collect();
        // Those that are written count for the ones after them, the others not.
        let mut writes: Vec<Write<'_>> = Vec::new();
        let mut settles: Vec<(&Stored, &Typed, State)> = Vec::new();
        for ((one, decision), typed) in group.iter().zip(&typed) {
            let mut cases: Vec<Case<'_>> = (writes.iter())
                .map(|write| case(write.one, &write.typed, true))
                .collect();
            cases.push(case(one, typed, true));
            let Some(judged) = sheet.judge(&cases, today()).pop() else {
                continue;
            };
            let now = entered(work, &sheet, one, typed, &judged);
            let state = match decision.act {
                Do::Save => {
                    settles.push((one, typed, State::Waiting));
                    continue;
                }
                Do::Keep if now.can.contains(&Do::Keep) => {
                    settles.push((one, typed, State::Kept));
                    continue;
                }
                Do::Add if now.can.contains(&Do::Add) => State::Added,
                Do::Replace if now.can.contains(&Do::Replace) => State::Replaced,
                _ => {
                    problems.insert(one.id, changed_since(&now));
                    continue;
                }
            };
            if now.seen != decision.seen {
                problems.insert(one.id, changed_since(&now));
                continue;
            }
            let write = Write {
                one,
                typed: typed.clone(),
                state,
                row: judged
                    .rows
                    .first()
                    .copied()
                    .filter(|_| state == State::Replaced),
                line: now.new_row.unwrap_or_default(),
                title: now.title,
                key: judged.key,
            };
            // The person said that an earlier try already wrote it.
            let lines = db.sent_before(&one.run_id, &one.node_id).map_err(read)?;
            let intent = intent(path, &write);
            if (lines.iter()).any(|line| actions::said_done(db, line, Kind::File, &intent)) {
                settles.push((one, typed, state));
                continue;
            }
            writes.push(write);
        }
        if !writes.is_empty() && !write_rows(db, path, &sheet, &writes)? {
            // Somebody changed the table at this very moment.
            continue;
        }
        for (one, typed, state) in settles {
            if !db.settle_record(one, state, typed).map_err(read)? {
                problems.insert(one.id, State::Waiting.already().into());
            }
        }
        return Ok(problems);
    }
    Err(BUSY.into())
}

pub(crate) const BUSY: &str = "Another program keeps changing this table, so nothing was written. Close it there, then try again.";

fn changed_since(now: &Entered) -> String {
    let what = match now.outcome {
        Outcome::Ready | Outcome::Unusual => "The table does not have this record any more.",
        Outcome::Duplicate => "The table has this record with the same values now.",
        Outcome::Revised => "The table has this record with other values now.",
        Outcome::Incomplete | Outcome::Unclear => "A value is still missing or unclear.",
    };
    format!("{what} Nothing was written for it. Look at it again, then decide.")
}

/// `false`: the table is not the one that was read any more.
fn write_rows(
    db: &SqliteDb,
    path: &Path,
    sheet: &Sheet<'_>,
    writes: &[Write<'_>],
) -> Result<bool, String> {
    let read = |error: DbError| error.to_string();
    let name = name_of(path);
    let added: Vec<String> = (writes.iter())
        .filter(|write| write.row.is_none())
        .map(|write| write.line.clone())
        .collect();
    let changed: Vec<(usize, String)> = (writes.iter())
        .filter_map(|write| Some((write.row?, write.line.clone())))
        .collect();
    let content = sheet.table.with(&added, &changed, &name)?;
    let mut lines: Vec<i64> = Vec::new();
    let close = |lines: &[i64], end: &End| {
        for id in lines {
            if let Err(error) = db.close_action(*id, end) {
                eprintln!("[orchevia] could not close the record of an action: {error}");
            }
        }
    };
    for write in writes {
        let begun = begin(db, path, write).and_then(|line| {
            lines.extend(line);
            db.try_record(write.one.id, &write.typed, &write.line)
                .map_err(read)
        });
        if let Err(problem) = begun {
            close(&lines, &End::refused(&problem));
            return Err(problem);
        }
    }
    let run = writes.first().map(|write| write.one);
    let follow = |file: &Path| {
        run.and_then(|one| crate::undo::begin_file(db, &one.run_id, &one.node_id, file))
    };
    let done = sheet.table.replace_with(path, &content, follow);
    let end = match &done {
        Ok(true) => End::answered("", crate::paths::with_slashes(path)),
        Ok(false) => End::refused("The table was changed at that moment, so it was read again."),
        Err(problem) => End::refused(problem),
    };
    close(&lines, &end);
    for write in writes {
        if matches!(done, Ok(true)) {
            db.settle_record(write.one, write.state, &write.typed)
                .map(|_| ())
        } else {
            db.try_record(write.one.id, &write.one.typed, "")
        }
        .map_err(read)?;
    }
    done
}

/// A row for the record of actions.
fn intent(path: &Path, write: &Write<'_>) -> Intent {
    Intent {
        part: write.key.clone(),
        target: crate::paths::with_slashes(path),
        title: write.title.clone(),
        content: write.line.clone(),
        ..Intent::default()
    }
}

/// The line of the record of actions. A run that was deleted has none.
fn begin(db: &SqliteDb, path: &Path, write: &Write<'_>) -> Result<Option<i64>, String> {
    let one = write.one;
    if db
        .get_run(&one.run_id)
        .map_err(|error| error.to_string())?
        .is_none()
    {
        return Ok(None);
    }
    let doing = Doing {
        run_id: &one.run_id,
        node_id: &one.node_id,
        step: &one.step,
        kind: Kind::File,
    };
    // The table itself says that the row is not there.
    match actions::begin(db, doing, &intent(path, write), |_| Look::NotThere)? {
        Start::Go(id) => Ok(Some(id)),
        Start::Done(_) => Err(
            "Somebody said at this moment that this row is done, so nothing was written.".into(),
        ),
        Start::Ask(problem) => Err(problem),
    }
}
