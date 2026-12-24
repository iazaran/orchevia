//! What steps do outside Orchevia, and what became of it (v1.2.0).
//!
//! A line is written before a step sends, posts or publishes something, and it
//! is closed with the answer of the service. When an answer got lost, the line
//! says so. A run that goes on after that first looks whether the thing is
//! there, and asks the person when nobody can tell. So nothing is done twice
//! only because an answer, the program or the power was gone.
//!
//! One rule covers every way to come here again. A failed run and all runs
//! that go on from it, one after the other or side by side, are one
//! [`Family`]. What a step does at one time of its run is one thing for the
//! whole family, and [`begin`] is the only door to it:
//!
//! - It is confirmed: nobody does it again.
//! - Another run of the family is at it: this one stops.
//! - Nobody can tell: look, or ask the person. What the person says counts.
//! - Other words went out already: ask once, unless somebody chose to do the
//!   step again.
//! - The run comes from a backup, so its lines may be too old: the same as
//!   when nobody can tell.
//!
//! The last look and the new line are one transaction, so two programs cannot
//! both find nothing.

use crate::db::{DbError, DbResult, SqliteDb};
use crate::decided_from::{self, What};
use chrono::{DateTime, Utc};
use rusqlite::{params, Connection, OptionalExtension, Row, TransactionBehavior};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::{HashMap, HashSet};

pub(crate) const TABLE: &str = "CREATE TABLE IF NOT EXISTS outside_actions (
   id INTEGER PRIMARY KEY AUTOINCREMENT,
   run_id TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
   node_id TEXT NOT NULL,
   visit INTEGER NOT NULL,
   part TEXT NOT NULL DEFAULT '',
   step TEXT NOT NULL DEFAULT '',
   kind TEXT NOT NULL,
   target TEXT NOT NULL,
   account TEXT NOT NULL DEFAULT '',
   title TEXT NOT NULL DEFAULT '',
   content TEXT NOT NULL DEFAULT '',
   digest TEXT NOT NULL,
   revision TEXT NOT NULL DEFAULT '',
   state TEXT NOT NULL,
   proof TEXT NOT NULL DEFAULT '',
   external_id TEXT NOT NULL DEFAULT '',
   url TEXT NOT NULL DEFAULT '',
   problem TEXT NOT NULL DEFAULT '',
   approval_id INTEGER,
   created_at TEXT NOT NULL,
   updated_at TEXT NOT NULL
 );
 CREATE INDEX IF NOT EXISTS outside_actions_run ON outside_actions(run_id, node_id);
 CREATE INDEX IF NOT EXISTS outside_actions_state ON outside_actions(state);";

/// When a backup was put back. The runs before that may have sent more than
/// this database knows.
pub(crate) const RESTORED: &str = "actions.restoredAt";
const FROM_BACKUP: &str = "This run comes from a backup.";
/// How long a file was before something was added to it, when a backup lost it.
const NOT_KNOWN: &str = "unknown";
/// How often [`begin`] looks again when another program was faster.
const MAX_TURNS: usize = 10;

/// The longest text that a line keeps.
const MAX_CONTENT: usize = 100_000;
/// The most lines that a list has.
const MAX_LISTED: usize = 500;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Kind {
    /// A comment on a pull request or an issue.
    Comment,
    PullRequest,
    /// A GitHub Actions workflow that a step starts.
    Job,
    Message,
    /// A web request that sends or changes something.
    Web,
    /// A tool of a connected app.
    App,
    /// A program or an AI of a step that publishes.
    Program,
    /// A file or a table on this computer.
    File,
    /// A reply that waits in a mailbox. Nothing is sent.
    Draft,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum State {
    /// The step is at it.
    Pending,
    Confirmed,
    /// It did not happen.
    Failed,
    /// Nobody can tell yet whether it happened.
    Uncertain,
}

/// Who says that it happened, or that it did not.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Proof {
    #[default]
    None,
    /// The service answered.
    Answer,
    /// Orchevia looked there afterwards.
    Found,
    /// The person looked.
    Person,
    /// Only the program that did it says so.
    Program,
}

macro_rules! as_text {
    ($kind:ty) => {
        impl $kind {
            fn text(self) -> String {
                serde_json::to_value(self)
                    .ok()
                    .and_then(|value| value.as_str().map(str::to_string))
                    .unwrap_or_default()
            }
            fn read(text: String) -> rusqlite::Result<Self> {
                serde_json::from_value(serde_json::Value::String(text)).map_err(|error| {
                    rusqlite::Error::FromSqlConversionFailure(
                        0,
                        rusqlite::types::Type::Text,
                        Box::new(error),
                    )
                })
            }
        }
    };
}
as_text!(Kind);
as_text!(State);

/// One thing that a step did or was about to do. Mirrored by `OutsideAction`
/// in `src/lib/actions.ts`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Action {
    pub id: i64,
    pub run_id: String,
    pub workflow_id: String,
    pub workflow_name: String,
    pub node_id: String,
    pub step: String,
    /// Which time the step did it in its run, from 1.
    pub visit: u32,
    /// One receiver of several.
    pub part: String,
    pub kind: Kind,
    /// Where it goes, in words for people.
    pub target: String,
    /// As whom.
    pub account: String,
    pub title: String,
    pub content: String,
    /// The version it is about, such as the commit that was reviewed.
    pub revision: String,
    pub state: State,
    pub proof: Proof,
    /// The name that the service gave it.
    pub external_id: String,
    pub url: String,
    pub problem: String,
    /// The approval that the exact text comes from.
    pub approval_id: Option<i64>,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
    #[serde(skip)]
    digest: String,
}

impl Action {
    /// Written down for something that may have happened after a backup.
    fn may_be_older(&self) -> bool {
        self.problem.starts_with(FROM_BACKUP)
    }

    /// Something was added to a file, and nobody knows where it ended before.
    fn lost_its_place(&self) -> bool {
        self.kind == Kind::File && self.revision == NOT_KNOWN
    }

    /// Whether it is this very thing.
    pub(crate) fn says(&self, kind: Kind, intent: &Intent) -> bool {
        self.digest == intent.digest(kind)
    }

    /// Whether it is done for good. What a program did depends on more than
    /// how it is started, so there only the word of the person counts.
    fn is_done(&self) -> bool {
        self.state == State::Confirmed
            && (self.kind != Kind::Program || self.proof == Proof::Person)
    }

    /// Whether this very thing is done for good.
    pub(crate) fn settles(&self, kind: Kind, intent: &Intent) -> bool {
        self.is_done() && self.says(kind, intent)
    }

    /// Whether the line has the whole text.
    pub(crate) fn whole(&self) -> bool {
        self.content.chars().count() < MAX_CONTENT
    }
}

/// What a step is about to do.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub(crate) struct Intent {
    pub part: String,
    /// Where it goes, in words for people. They name everything that makes it
    /// another place, such as the branch or the method of a request.
    pub target: String,
    /// The place itself, when the words do not name it for sure: a service
    /// that somebody can rename.
    pub place: String,
    pub account: String,
    pub title: String,
    pub content: String,
    pub revision: String,
    pub approval_id: Option<i64>,
    /// The person saw that an earlier try sent other words, and approved these.
    pub second: bool,
}

impl Intent {
    /// The same thing for the same receiver. The version and the account are no
    /// part of it: the same words are still the same words.
    fn digest(&self, kind: Kind) -> String {
        let place = if self.place.is_empty() {
            &self.target
        } else {
            &self.place
        };
        digest(&[&kind.text(), place, &self.title, &self.content])
    }
}

pub(crate) fn digest(parts: &[&str]) -> String {
    let mut all = Sha256::new();
    for part in parts {
        all.update((part.len() as u64).to_le_bytes());
        all.update(part.as_bytes());
    }
    in_hex(&all.finalize())
}

pub(crate) fn digest_bytes(bytes: &[u8]) -> String {
    in_hex(&Sha256::digest(bytes))
}

fn in_hex(bytes: &[u8]) -> String {
    bytes.iter().map(|byte| format!("{byte:02x}")).collect()
}

/// The step of a run that does something.
#[derive(Debug, Clone, Copy)]
pub(crate) struct Doing<'a> {
    pub run_id: &'a str,
    pub node_id: &'a str,
    pub step: &'a str,
    pub kind: Kind,
}

/// What a look at the service says about a thing whose answer got lost.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum Look {
    There {
        id: String,
        url: String,
    },
    NotThere,
    Unknown,
    /// Doing it again changes nothing more.
    Harmless,
}

/// Whether the step may do it now.
#[derive(Debug, Clone, PartialEq)]
pub(crate) enum Start {
    /// It is written down. Do it, then close this line.
    Go(i64),
    /// An earlier try already did it.
    Done(Box<Action>),
    /// Nobody can tell whether an earlier try did it, so it does not go on.
    Ask(String),
}

const COLUMNS: &str = "a.id, a.run_id, r.workflow_id, COALESCE(w.name, ''), a.node_id, a.step,
     a.visit, a.part, a.kind, a.target, a.account, a.title, a.content, a.revision,
     CASE WHEN a.state = 'pending' AND r.status NOT IN ('running', 'pending')
          THEN 'uncertain' ELSE a.state END,
     a.proof, a.external_id, a.url, a.problem, a.approval_id, a.created_at, a.updated_at, a.digest";
const FROM: &str = "FROM outside_actions a JOIN runs r ON r.id = a.run_id
     LEFT JOIN workflows w ON w.id = r.workflow_id";

fn when(row: &Row<'_>, column: usize) -> rusqlite::Result<DateTime<Utc>> {
    let text: String = row.get(column)?;
    Ok(DateTime::parse_from_rfc3339(&text)
        .map(|time| time.with_timezone(&Utc))
        .unwrap_or_default())
}

fn action(row: &Row<'_>) -> rusqlite::Result<Action> {
    let proof: String = row.get(15)?;
    Ok(Action {
        id: row.get(0)?,
        run_id: row.get(1)?,
        workflow_id: row.get(2)?,
        workflow_name: row.get(3)?,
        node_id: row.get(4)?,
        step: row.get(5)?,
        visit: row.get(6)?,
        part: row.get(7)?,
        kind: Kind::read(row.get(8)?)?,
        target: row.get(9)?,
        account: row.get(10)?,
        title: row.get(11)?,
        content: row.get(12)?,
        revision: row.get(13)?,
        state: State::read(row.get(14)?)?,
        proof: serde_json::from_value(proof.into()).unwrap_or_default(),
        external_id: row.get(16)?,
        url: row.get(17)?,
        problem: row.get(18)?,
        approval_id: row.get(19)?,
        created_at: when(row, 20)?,
        updated_at: when(row, 21)?,
        digest: row.get(22)?,
    })
}

fn proof_text(proof: Proof) -> String {
    serde_json::to_value(proof)
        .ok()
        .and_then(|value| value.as_str().map(str::to_string))
        .unwrap_or_default()
}

/// Which lines a list shows.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Which {
    #[serde(default)]
    pub run_id: Option<String>,
    /// Only those that need a look.
    #[serde(default)]
    pub uncertain: bool,
    /// Older than this line.
    #[serde(default)]
    pub before: Option<i64>,
    #[serde(default)]
    pub limit: Option<usize>,
}

/// The runs that do one and the same work: a run, those that it goes on from,
/// and every other one that goes on from one of them. For a run that a step
/// started, also the runs that the same step started for the same item.
#[derive(Debug, Default)]
struct Family {
    /// The same for all of them.
    name: String,
    /// When the first one began that is still there.
    began: Option<String>,
    /// The run and those that it goes on from, newest first.
    own: Vec<String>,
    /// The others. Nobody who looks at this run has seen what they did.
    others: Vec<String>,
}

/// The run with every run that it goes on from, newest first.
fn line_of_runs(conn: &Connection, run_id: &str) -> DbResult<Vec<String>> {
    let mut found = conn.prepare_cached(
        "WITH RECURSIVE line(id, depth) AS (
           SELECT ?1, 0 UNION
           SELECT json_extract(r.execution_json, '$.recoveredFrom'), line.depth + 1
           FROM runs r JOIN line ON r.id = line.id
           WHERE json_extract(r.execution_json, '$.recoveredFrom') IS NOT NULL
             AND line.depth < 1000)
         SELECT id FROM line ORDER BY depth",
    )?;
    let rows = found.query_map([run_id], |row| row.get(0))?;
    Ok(rows.collect::<Result<_, _>>()?)
}

/// Every run that goes on from this one, also through others.
fn runs_after(conn: &Connection, run_id: &str) -> DbResult<Vec<String>> {
    let mut found = conn.prepare_cached(
        "WITH RECURSIVE after(id) AS (
           SELECT ?1 UNION
           SELECT q.run_id FROM recovery_requests q JOIN after ON q.source_run_id = after.id)
         SELECT id FROM after WHERE id != ?1",
    )?;
    let rows = found.query_map([run_id], |row| row.get(0))?;
    Ok(rows.collect::<Result<_, _>>()?)
}

/// The place of a run among those that a step started.
struct Slot {
    parent: String,
    workflow: String,
    node: String,
    result: i64,
    index: i64,
    item: Option<String>,
}

fn slot_of(conn: &Connection, run_id: &str) -> DbResult<Option<Slot>> {
    let mut found = conn.prepare_cached(
        "SELECT parent_run_id, workflow_id, json_extract(execution_json, '$.nested.nodeId'),
           parent_result_id, item_index, json_extract(execution_json, '$.nested.item')
         FROM runs WHERE id = ?1 AND parent_run_id IS NOT NULL AND parent_result_id IS NOT NULL",
    )?;
    let slot = found.query_row([run_id], |row| {
        Ok(Slot {
            parent: row.get(0)?,
            workflow: row.get(1)?,
            node: row.get::<_, Option<String>>(2)?.unwrap_or_default(),
            result: row.get(3)?,
            index: row.get::<_, Option<i64>>(4)?.unwrap_or(0),
            item: row.get(5)?,
        })
    });
    Ok(slot.optional()?)
}

fn family_of(conn: &Connection, run_id: &str, depth: usize) -> DbResult<Family> {
    let own = line_of_runs(conn, run_id)?;
    let first = own.last().map_or(run_id, String::as_str).to_string();
    let mut family = Family {
        others: runs_after(conn, &first)?,
        name: first,
        began: None,
        own,
    };
    for run in family.own.iter().rev() {
        family.began = (conn.prepare_cached("SELECT started_at FROM runs WHERE id = ?1")?)
            .query_row([run], |row| row.get(0))
            .optional()?;
        if family.began.is_some() {
            break;
        }
    }
    let mut slot = None;
    for run in &family.own {
        slot = slot_of(conn, run)?;
        if slot.is_some() {
            break;
        }
    }
    if let Some(slot) = slot.filter(|_| depth <= crate::nested::MAX_DEPTH) {
        let above = family_of(conn, &slot.parent, depth + 1)?;
        let time = |run: &str, result| time_of(conn, run, &slot.node, Some(result));
        let visit = time(&slot.parent, slot.result)?;
        let mut children = conn.prepare_cached(
            "SELECT id FROM runs WHERE parent_run_id = ?1 AND COALESCE(item_index, 0) = ?2",
        )?;
        for (parents, are_own) in [(&above.own, true), (&above.others, false)] {
            for parent in parents {
                let ids = children.query_map(params![parent, slot.index], |row| row.get(0))?;
                for id in ids.collect::<Result<Vec<String>, _>>()? {
                    let same = slot_of(conn, &id)?.filter(|one| {
                        one.node == slot.node
                            && one.workflow == slot.workflow
                            && one.index == slot.index
                            && one.item == slot.item
                    });
                    match same {
                        Some(same) if time(parent, same.result)? == visit => {}
                        _ => continue,
                    }
                    let to = if are_own {
                        &mut family.own
                    } else {
                        &mut family.others
                    };
                    to.push(id);
                }
            }
        }
        family.began = above.began.or(family.began);
        let item = slot.item.unwrap_or_default();
        let (visit, index) = (visit.to_string(), slot.index.to_string());
        family.name = digest(&[&above.name, &slot.node, &visit, &index, &item]);
    }
    let mut seen = HashSet::new();
    family.own.retain(|run| seen.insert(run.clone()));
    family.others.retain(|run| seen.insert(run.clone()));
    Ok(family)
}

/// Which time a step does its work now, from 1, or did it before this row. A
/// correction starts over.
fn time_of(conn: &Connection, run_id: &str, node_id: &str, before: Option<i64>) -> DbResult<u32> {
    let mut rows = SqliteDb::node_results_in(conn, run_id)?;
    if let Some(before) = before {
        rows.retain(|row| row.id < before);
    }
    let after = crate::run_controls::superseded_by_corrections(&rows);
    let after = after.get(node_id).copied().unwrap_or(0);
    let done = rows
        .iter()
        .filter(|row| row.node_id == node_id && row.id > after && row.status == "succeeded");
    Ok(u32::try_from(done.count()).unwrap_or(u32::MAX - 1) + 1)
}

/// A line of the family, for one that is about to do the same thing.
struct Earlier {
    action: Action,
    /// Of this run or one that it goes on from.
    own: bool,
}

/// What the step did before at the same time of its run, newest first: in this
/// run and in every other one of its family.
fn earlier_in(
    conn: &Connection,
    family: &Family,
    node_id: &str,
    visit: u32,
    part: Option<&str>,
) -> DbResult<Vec<Earlier>> {
    let mut found = conn.prepare_cached(&format!(
        "SELECT {COLUMNS} {FROM}
         WHERE a.run_id = ?1 AND a.node_id = ?2 AND a.visit = ?3 AND (?4 IS NULL OR a.part = ?4)"
    ))?;
    let mut all = Vec::new();
    for (runs, own) in [(&family.own, true), (&family.others, false)] {
        for run in runs {
            for row in found.query_map(params![run, node_id, visit, part], action)? {
                all.push(Earlier { action: row?, own });
            }
        }
    }
    all.sort_by_key(|one| std::cmp::Reverse(one.action.id));
    Ok(all)
}

/// A new line.
struct Line<'a> {
    doing: Doing<'a>,
    visit: u32,
    intent: &'a Intent,
    state: State,
    problem: &'a str,
    /// When the thing began that it is about. `None`: now.
    since: Option<&'a str>,
}

impl Line<'_> {
    fn write(&self, conn: &Connection) -> DbResult<i64> {
        let now = Utc::now().to_rfc3339();
        let Self { doing, intent, .. } = self;
        conn.execute(
            "INSERT INTO outside_actions (run_id, node_id, visit, part, step, kind, target,
               account, title, content, digest, revision, state, problem, approval_id,
               created_at, updated_at)
             VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?14,?15,?16,?17)",
            params![
                doing.run_id,
                doing.node_id,
                self.visit,
                intent.part,
                doing.step,
                doing.kind.text(),
                intent.target,
                intent.account,
                intent.title,
                cut(&intent.content),
                intent.digest(doing.kind),
                intent.revision,
                self.state.text(),
                self.problem,
                intent.approval_id,
                self.since.unwrap_or(&now),
                now
            ],
        )?;
        Ok(conn.last_insert_rowid())
    }

    /// Write it, unless something changed since the family had these lines.
    fn claim(&self, db: &SqliteDb, seen: &[(i64, State)]) -> DbResult<Option<i64>> {
        let mut conn = db.connection()?;
        let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let doing = self.doing;
        let family = family_of(&tx, doing.run_id, 0)?;
        let part = Some(self.intent.part.as_str());
        let now = earlier_in(&tx, &family, doing.node_id, self.visit, part)?;
        if !now
            .iter()
            .map(|one| (one.action.id, one.action.state))
            .eq(seen.iter().copied())
        {
            return Ok(None);
        }
        let id = self.write(&tx)?;
        tx.commit()?;
        Ok(Some(id))
    }
}

impl SqliteDb {
    /// When this database is an older copy of what the runs did: the moment it
    /// was put back, if the family began before that.
    fn put_back_after(&self, family: &Family) -> DbResult<Option<DateTime<Utc>>> {
        let Some(restored) = self.get_setting(RESTORED)? else {
            return Ok(None);
        };
        let time = |text: &str| {
            let time = DateTime::parse_from_rfc3339(text).ok();
            time.map(|time| time.with_timezone(&Utc))
        };
        let Some(began) = &family.began else {
            return Ok(None);
        };
        Ok(match (time(began), time(&restored)) {
            (Some(began), Some(restored)) => (began < restored).then_some(restored),
            // Whatever it is, the run is not known to be newer.
            (_, restored) => Some(restored.unwrap_or(DateTime::<Utc>::MAX_UTC)),
        })
    }

    /// What this step sent, or may have sent, at this time of its run: in this
    /// run and in every other one of its family, newest first.
    pub(crate) fn sent_before(&self, run_id: &str, node_id: &str) -> DbResult<Vec<Action>> {
        let conn = self.connection()?;
        let visit = time_of(&conn, run_id, node_id, None)?;
        let family = family_of(&conn, run_id, 0)?;
        let all = earlier_in(&conn, &family, node_id, visit, None)?;
        let all = all.into_iter().map(|one| one.action);
        Ok(all.filter(|one| one.state != State::Failed).collect())
    }

    /// The same version of a thing that went to the same place, or may have
    /// gone there, at another time than `begin` looks at: by another run, or by
    /// another step. Only lines that are older than the one with this id.
    pub(crate) fn sent_elsewhere(
        &self,
        doing: Doing<'_>,
        intent: &Intent,
        id: i64,
    ) -> DbResult<Option<Action>> {
        let conn = self.connection()?;
        let visit = time_of(&conn, doing.run_id, doing.node_id, None)?;
        let family = family_of(&conn, doing.run_id, 0)?;
        let ours = |run: &String| family.own.contains(run) || family.others.contains(run);
        let mut found = conn.prepare(&format!(
            "SELECT {COLUMNS} {FROM}
             WHERE a.kind = ?1 AND a.revision = ?2 AND a.target = ?3 AND a.id < ?4
               AND a.state != 'failed'
             ORDER BY a.id DESC"
        ))?;
        let rows = found.query_map(
            params![doing.kind.text(), intent.revision, intent.target, id],
            action,
        )?;
        for row in rows {
            let row = row?;
            let is_same_time = row.node_id == doing.node_id && row.visit == visit;
            if !(is_same_time && ours(&row.run_id)) {
                return Ok(Some(row));
            }
        }
        Ok(None)
    }

    /// Whether every one of these is confirmed already at this time of the step,
    /// by any run of the family.
    pub(crate) fn all_done(&self, doing: Doing<'_>, intents: &[Intent]) -> DbResult<bool> {
        if intents.is_empty() {
            return Ok(false);
        }
        let conn = self.connection()?;
        let visit = time_of(&conn, doing.run_id, doing.node_id, None)?;
        let family = family_of(&conn, doing.run_id, 0)?;
        for intent in intents {
            let earlier = earlier_in(&conn, &family, doing.node_id, visit, Some(&intent.part))?;
            if !earlier
                .iter()
                .any(|one| one.action.settles(doing.kind, intent))
            {
                return Ok(false);
            }
        }
        Ok(true)
    }

    /// The names of all jobs on GitHub that a line in the record is about.
    pub(crate) fn known_jobs(&self) -> DbResult<HashSet<String>> {
        let conn = self.connection()?;
        let mut found = conn.prepare(
            "SELECT external_id FROM outside_actions WHERE kind = ?1 AND external_id != ''",
        )?;
        let rows = found.query_map([Kind::Job.text()], |row| row.get(0))?;
        Ok(rows.collect::<Result<_, _>>()?)
    }

    pub fn outside_action(&self, id: i64) -> DbResult<Option<Action>> {
        Ok(self
            .connection()?
            .query_row(
                &format!("SELECT {COLUMNS} {FROM} WHERE a.id = ?1"),
                [id],
                action,
            )
            .optional()?)
    }

    pub fn list_outside_actions(&self, which: &Which) -> DbResult<Vec<Action>> {
        let limit = which.limit.unwrap_or(100).clamp(1, MAX_LISTED);
        let conn = self.connection()?;
        let mut found = conn.prepare(&format!(
            "SELECT * FROM (SELECT {COLUMNS} {FROM}
               WHERE (?1 IS NULL OR a.run_id = ?1) AND (?2 IS NULL OR a.id < ?2)
                 AND (?3 = 0 OR a.state = 'uncertain'
                      OR (a.state = 'pending' AND r.status NOT IN ('running', 'pending')))
               ORDER BY a.id DESC LIMIT ?4)"
        ))?;
        let rows = found.query_map(
            params![which.run_id, which.before, which.uncertain, limit as i64],
            action,
        )?;
        Ok(rows.collect::<Result<_, _>>()?)
    }

    /// Close a line. One that is closed already stays as it is, unless nobody
    /// could tell yet.
    pub(crate) fn close_action(&self, id: i64, end: &End) -> DbResult<bool> {
        let (state, proof, external_id, url, problem) = match end {
            End::Confirmed { proof, id, url } => {
                (State::Confirmed, *proof, id.as_str(), url.as_str(), "")
            }
            End::Failed { proof, problem } => (State::Failed, *proof, "", "", problem.as_str()),
            End::Uncertain { problem } => (State::Uncertain, Proof::None, "", "", problem.as_str()),
        };
        let changed = self.connection()?.execute(
            "UPDATE outside_actions
             SET state = ?2, proof = ?3, external_id = ?4, url = ?5, updated_at = ?7,
               problem = CASE WHEN ?2 = 'failed' AND substr(problem, 1, length(?8)) = ?8
                 THEN ?8 || ' ' || ?6 ELSE ?6 END
             WHERE id = ?1 AND state IN ('pending', 'uncertain')",
            params![
                id,
                state.text(),
                proof_text(proof),
                external_id,
                url,
                problem,
                Utc::now().to_rfc3339(),
                // It stays known that the person was asked about the backup.
                FROM_BACKUP
            ],
        )?;
        Ok(changed > 0)
    }

    /// The person looked and says whether it happened.
    pub fn settle_outside_action(&self, id: i64, happened: bool) -> DbResult<Action> {
        let found = self.outside_action(id)?;
        let Some(before) = found.filter(|one| one.state == State::Uncertain) else {
            return Err(DbError::Refused(
                "This is settled already. Load the page again to see it as it is now.".into(),
            ));
        };
        let end = if happened {
            End::Confirmed {
                proof: Proof::Person,
                id: before.external_id,
                url: before.url,
            }
        } else {
            End::Failed {
                proof: Proof::Person,
                problem: "You looked, and it did not happen.".into(),
            }
        };
        self.close_action(id, &end)?;
        decided_from::note(&*self.connection()?, &before.run_id, What::Action, id);
        self.outside_action(id)?
            .ok_or_else(|| DbError::NotFound(id.to_string()))
    }

    /// A short name for what a step does at this time of its run, the same for
    /// every try of it, also in any other run of the family. A clear no of the
    /// service begins a new one: some of them remember it with the name.
    pub(crate) fn mark_for(&self, doing: Doing<'_>, parts: &[&str]) -> DbResult<String> {
        let conn = self.connection()?;
        let visit = time_of(&conn, doing.run_id, doing.node_id, None)?;
        let family = family_of(&conn, doing.run_id, 0)?;
        let earlier = earlier_in(&conn, &family, doing.node_id, visit, Some(""))?;
        let refused = (earlier.iter().map(|one| &one.action))
            .filter(|one| one.state == State::Failed && one.proof == Proof::Answer)
            .count();
        let (visit, refused) = (visit.to_string(), refused.to_string());
        let mut all = vec![family.name.as_str(), doing.node_id, &visit, &refused];
        all.extend(parts);
        let digest = digest(&all);
        Ok(format!("ORC-{}", digest[..10].to_uppercase()))
    }

    /// Which time the step does its work now, from 1. A correction starts over.
    pub(crate) fn visit_now(&self, run_id: &str, node_id: &str) -> DbResult<u32> {
        time_of(&*self.connection()?, run_id, node_id, None)
    }

    /// Whether the step ended well at the time of this line. Then it is only
    /// done again when somebody chooses that.
    fn went_through(&self, line: &Action) -> DbResult<bool> {
        Ok(self.visit_now(&line.run_id, &line.node_id)? > line.visit)
    }
}

/// The runs that `which` names are deleted now, with those that they started.
/// Each leaves what it did to another one of its family, so that nobody does
/// it again. The last one takes it along.
pub(crate) fn hand_over(
    conn: &Connection,
    which: &str,
    values: impl rusqlite::Params,
) -> DbResult<()> {
    let mut found = conn.prepare(&format!(
        "WITH RECURSIVE gone(id) AS (
           SELECT id FROM runs WHERE {which}
           UNION SELECT runs.id FROM runs JOIN gone ON runs.parent_run_id = gone.id)
         SELECT id, EXISTS(SELECT 1 FROM outside_actions WHERE run_id = gone.id) FROM gone"
    ))?;
    let gone = found.query_map(values, |row| Ok((row.get(0)?, row.get(1)?)))?;
    let gone = gone.collect::<Result<HashMap<String, bool>, _>>()?;
    let mut is_there = conn.prepare("SELECT EXISTS(SELECT 1 FROM runs WHERE id = ?1)")?;
    for run in gone.iter().filter(|(_, did)| **did).map(|(run, _)| run) {
        let family = family_of(conn, run, 0)?;
        let others = family.own.iter().chain(&family.others);
        for heir in others.filter(|heir| !gone.contains_key(*heir)) {
            if is_there.query_row([heir], |row| row.get(0))? {
                conn.execute(
                    "UPDATE outside_actions SET run_id = ?2 WHERE run_id = ?1",
                    [run, heir],
                )?;
                break;
            }
        }
    }
    Ok(())
}

fn cut(content: &str) -> &str {
    match content.char_indices().nth(MAX_CONTENT) {
        Some((at, _)) => &content[..at],
        None => content,
    }
}

/// How a line ends.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum End {
    Confirmed {
        proof: Proof,
        id: String,
        url: String,
    },
    Failed {
        proof: Proof,
        problem: String,
    },
    Uncertain {
        problem: String,
    },
}

impl End {
    pub fn answered(id: impl Into<String>, url: impl Into<String>) -> Self {
        Self::Confirmed {
            proof: Proof::Answer,
            id: id.into(),
            url: url.into(),
        }
    }

    pub fn refused(problem: impl Into<String>) -> Self {
        Self::Failed {
            proof: Proof::Answer,
            problem: problem.into(),
        }
    }

    /// Orchevia looked, and it is there.
    pub fn found(url: impl Into<String>) -> Self {
        Self::Confirmed {
            proof: Proof::Found,
            id: String::new(),
            url: url.into(),
        }
    }

    pub fn not_there() -> Self {
        Self::Failed {
            proof: Proof::Found,
            problem: "It is not there, so it did not happen.".into(),
        }
    }

    pub fn lost(problem: impl Into<String>) -> Self {
        Self::Uncertain {
            problem: problem.into(),
        }
    }
}

/// What people read when a run stops because nobody can tell.
pub(crate) fn ask(action: &Action) -> String {
    let what = if action.title.is_empty() {
        action.target.clone()
    } else {
        format!("“{}” to {}", action.title, action.target)
    };
    format!(
        "An earlier try did not get an answer, so nobody can tell whether this already happened: {what}. Look there first. Then say under Sent and changed whether it is there, and go on with the run."
    )
}

/// What the earlier lines say about a new one.
enum Weighed {
    /// Nothing speaks against it.
    Free,
    Start(Start),
    /// Other words went out, and nobody was told yet. The person decides.
    Second(Box<Action>),
    /// Another program closed a line at this moment.
    Again,
}

/// One who is about to do something, with what the family did before.
struct Weighing<'a> {
    db: &'a SqliteDb,
    doing: Doing<'a>,
    intent: &'a Intent,
    digest: String,
    earlier: Vec<Earlier>,
}

impl Weighing<'_> {
    /// Close a line that was open, also in what we know. `false`: somebody else
    /// was faster.
    fn close(&mut self, at: usize, end: &End) -> DbResult<bool> {
        let id = self.earlier[at].action.id;
        let closed = self.db.close_action(id, end)?;
        if let Some(now) = self.db.outside_action(id)? {
            self.earlier[at].action = now;
        }
        Ok(closed)
    }

    /// Whether a run of this line already stopped because of it, or began after
    /// it with a look at it.
    fn is_met(&self, at: usize) -> bool {
        self.earlier[..at].iter().any(|one| one.own)
    }

    /// Whether the person has to hear about this one, which is done.
    fn needs_a_word(&self, at: usize) -> DbResult<bool> {
        let Earlier { action, own } = &self.earlier[at];
        if self.intent.second || self.is_met(at) || action.run_id == self.doing.run_id {
            return Ok(false);
        }
        Ok(!(*own && self.db.went_through(action)?))
    }

    /// Whether the files of the step were put back, so that the word of the
    /// person is about something else.
    fn was_put_back(&self, line: &Action) -> bool {
        crate::undo::undone_steps(self.db, &line.run_id)
            .is_ok_and(|steps| steps.contains(&line.node_id))
    }

    fn weigh(&mut self, look: &impl Fn(&Action) -> Look) -> DbResult<Weighed> {
        let mut second = None;
        for at in 0..self.earlier.len() {
            let one = self.earlier[at].action.clone();
            let same = one.digest == self.digest;
            let done = one.state == State::Confirmed;
            if one.state == State::Failed {
                continue;
            }
            if one.state == State::Pending && one.run_id != self.doing.run_id {
                return Ok(Weighed::Start(Start::Ask(format!(
                    "Another run that goes on from the same run is doing this right now: {}. Wait until it is finished. Then go on with this run.",
                    named(&one)
                ))));
            }
            // A file can be checked at any time, and the person can have put it
            // back as it was before.
            let is_file = one.kind == Kind::File && !one.lost_its_place();
            if done && !(is_file && same) {
                if same && one.is_done() {
                    return Ok(Weighed::Start(Start::Done(Box::new(one))));
                }
                // A table or a file says itself whether the other words are there.
                let gone = is_file && look(&one) == Look::NotThere;
                if !gone && self.needs_a_word(at)? {
                    second.get_or_insert(one);
                }
                continue;
            }
            // How long the file was then is not known.
            let seen = if one.lost_its_place() {
                Look::Unknown
            } else {
                look(&one)
            };
            if done {
                // It was there for sure. Only a file without it, or one that was
                // put back, is written again.
                let gone = match seen {
                    Look::There { .. } | Look::Harmless => false,
                    Look::NotThere if one.proof != Proof::Person => true,
                    Look::NotThere | Look::Unknown => self.was_put_back(&one),
                };
                if gone {
                    continue;
                }
                return Ok(Weighed::Start(Start::Done(Box::new(one))));
            }
            let end = match seen {
                Look::There { id, url } => End::Confirmed {
                    proof: Proof::Found,
                    id,
                    url,
                },
                Look::NotThere => End::not_there(),
                Look::Harmless => End::Failed {
                    proof: Proof::None,
                    problem: "Its answer was lost. It was done again, which changes nothing more."
                        .into(),
                },
                // From now on it stands there as one to look at.
                Look::Unknown => End::lost(if one.problem.is_empty() {
                    "Orchevia was closed or the run ended before the answer came.".to_string()
                } else {
                    one.problem.clone()
                }),
            };
            if !self.close(at, &end)? {
                return Ok(Weighed::Again);
            }
            match end {
                End::Uncertain { .. } => return Ok(Weighed::Start(Start::Ask(ask(&one)))),
                End::Confirmed { .. } => {
                    let now = self.earlier[at].action.clone();
                    if same {
                        return Ok(Weighed::Start(Start::Done(Box::new(now))));
                    }
                    if !self.intent.second {
                        second.get_or_insert(now);
                    }
                }
                End::Failed { .. } => {}
            }
        }
        Ok(second.map_or(Weighed::Free, |one| Weighed::Second(Box::new(one))))
    }

    /// Whether these lines say what happened after a backup was made.
    fn knows_since(&self, restored: DateTime<Utc>) -> bool {
        self.earlier.iter().any(|Earlier { action, .. }| {
            action.may_be_older()
                || action.created_at > restored
                || (action.proof == Proof::Person && action.updated_at > restored)
        })
    }

    fn seen(&self) -> Vec<(i64, State)> {
        let all = self.earlier.iter().map(|one| &one.action);
        all.map(|one| (one.id, one.state)).collect()
    }
}

/// A line for people, short.
fn named(action: &Action) -> &str {
    if action.url.is_empty() {
        &action.target
    } else {
        &action.url
    }
}

/// Write down what the step is about to do, after a look at what the runs of
/// its family did.
pub(crate) fn begin(
    db: &SqliteDb,
    doing: Doing<'_>,
    intent: &Intent,
    look: impl Fn(&Action) -> Look,
) -> Result<Start, String> {
    // Every outside action begins here, so a run that only prepares drafts can
    // have none, whatever became of its other settings.
    if (db.only_prepares(doing.run_id)).map_err(|error| error.to_string())? {
        return Err(crate::alongside::ONLY_DRAFTS.into());
    }
    match begun(db, doing, intent, &look) {
        Ok(Some(start)) => Ok(start),
        Ok(None) => Err(
            "Another run is doing the same thing at this moment. Go on with this run again.".into(),
        ),
        Err(error) => Err(error.to_string()),
    }
}

/// `None`: others were faster every time.
fn begun(
    db: &SqliteDb,
    doing: Doing<'_>,
    intent: &Intent,
    look: &impl Fn(&Action) -> Look,
) -> DbResult<Option<Start>> {
    let visit = db.visit_now(doing.run_id, doing.node_id)?;
    for _ in 0..MAX_TURNS {
        let (family, earlier) = {
            let conn = db.connection()?;
            let family = family_of(&conn, doing.run_id, 0)?;
            let part = Some(intent.part.as_str());
            let earlier = earlier_in(&conn, &family, doing.node_id, visit, part)?;
            (family, earlier)
        };
        let restored = db.put_back_after(&family)?;
        let mut weighing = Weighing {
            db,
            doing,
            intent,
            digest: intent.digest(doing.kind),
            earlier,
        };
        let is_known = restored.is_none_or(|restored| weighing.knows_since(restored));
        let mut line = Line {
            doing,
            visit,
            intent,
            state: State::Pending,
            problem: "",
            since: None,
        };
        match weighing.weigh(look)? {
            Weighed::Start(start) => return Ok(Some(start)),
            Weighed::Again => {}
            Weighed::Second(one) => {
                // Its own line says that the person heard about it.
                line.state = State::Failed;
                line.problem = "It was not done, because an earlier try already did it.";
                if line.claim(db, &weighing.seen())?.is_some() {
                    return Ok(Some(Start::Ask(second(&one))));
                }
            }
            Weighed::Free if is_known => {
                if let Some(id) = line.claim(db, &weighing.seen())? {
                    return Ok(Some(Start::Go(id)));
                }
            }
            // What the runs did after the backup was made is not here.
            Weighed::Free => {
                let mut then = intent.clone();
                if doing.kind == Kind::File && !then.revision.is_empty() {
                    then.revision = NOT_KNOWN.into();
                }
                let problem = format!(
                    "{FROM_BACKUP} What it did after the backup was made is not known here."
                );
                let older = Line {
                    intent: &then,
                    state: State::Uncertain,
                    problem: &problem,
                    since: family.began.as_deref(),
                    ..line
                };
                // The next turn looks for it, or asks.
                older.claim(db, &weighing.seen())?;
            }
        }
    }
    Ok(None)
}

/// What people read when other words of the same step went out already.
fn second(one: &Action) -> String {
    let there = named(one);
    if one.kind == Kind::Program {
        return format!(
            "An earlier try already did this work: {there}. Look at it under Sent and changed. If you want it done once more, go on with the run again."
        );
    }
    format!(
        "An earlier try already did this with other words: {there}. Now it would be done a second time. Look at it under Sent and changed. If you want that too, go on with the run again."
    )
}

#[cfg(test)]
#[path = "actions_tests.rs"]
mod tests;
