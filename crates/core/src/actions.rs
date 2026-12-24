//! What steps do outside Orchevia, and what became of it (v1.2.0).
//!
//! A line is written before a step sends, posts or publishes something, and it
//! is closed with the answer of the service. When an answer got lost, the line
//! says so. A run that goes on after that first looks whether the thing is
//! there, and asks the person when nobody can tell. So nothing is done twice
//! only because an answer, the program or the power was gone.

use crate::db::{DbError, DbResult, SqliteDb};
use crate::decided_from::{self, What};
use chrono::{DateTime, Utc};
use rusqlite::{params, OptionalExtension, Row};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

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

    /// Whether it is this very thing.
    pub(crate) fn says(&self, kind: Kind, intent: &Intent) -> bool {
        self.digest == intent.digest(kind)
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
    pub target: String,
    pub account: String,
    pub title: String,
    pub content: String,
    pub revision: String,
    pub approval_id: Option<i64>,
}

impl Intent {
    /// The same thing for the same receiver. The version and the account are no
    /// part of it: the same words are still the same words.
    fn digest(&self, kind: Kind) -> String {
        digest(&[&kind.text(), &self.target, &self.title, &self.content])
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

impl SqliteDb {
    /// The run with every run that it goes on from, newest first.
    fn line_of_runs(&self, run_id: &str) -> DbResult<Vec<String>> {
        let conn = self.connection()?;
        let mut found = conn.prepare(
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

    /// What this step did before at the same time of its run, newest first:
    /// in this run and in those that it goes on from.
    fn earlier_actions(&self, doing: Doing<'_>, visit: u32, part: &str) -> DbResult<Vec<Action>> {
        let runs = self.line_of_runs(doing.run_id)?;
        let conn = self.connection()?;
        let mut found = conn.prepare(&format!(
            "SELECT {COLUMNS} {FROM}
             WHERE a.run_id = ?1 AND a.node_id = ?2 AND a.visit = ?3 AND a.part = ?4
             ORDER BY a.id DESC"
        ))?;
        let mut all = Vec::new();
        for run in runs {
            let rows = found.query_map(params![run, doing.node_id, visit, part], action)?;
            for row in rows {
                all.push(row?);
            }
        }
        Ok(all)
    }

    /// When a run began that a backup brought back, with those that it goes on
    /// from. `None`: this database knows everything that it did.
    fn began_before_backup(&self, run_id: &str) -> DbResult<Option<String>> {
        let Some(restored) = self.get_setting(RESTORED)? else {
            return Ok(None);
        };
        let Some(first) = self.line_of_runs(run_id)?.pop() else {
            return Ok(None);
        };
        let began: Option<String> = self
            .connection()?
            .query_row(
                "SELECT started_at FROM runs WHERE id = ?1",
                [first],
                |row| row.get(0),
            )
            .optional()?;
        let time = |text: &str| DateTime::parse_from_rfc3339(text).ok();
        Ok(began.filter(|began| match (time(began), time(&restored)) {
            (Some(began), Some(restored)) => began < restored,
            _ => true,
        }))
    }

    /// What this step sent, or may have sent, at this time of its run: in this
    /// run and in those that it goes on from, newest first.
    pub(crate) fn sent_before(&self, run_id: &str, node_id: &str) -> DbResult<Vec<Action>> {
        let visit = self.visit_now(run_id, node_id)?;
        let runs = self.line_of_runs(run_id)?;
        let conn = self.connection()?;
        let mut found = conn.prepare(&format!(
            "SELECT {COLUMNS} {FROM}
             WHERE a.run_id = ?1 AND a.node_id = ?2 AND a.visit = ?3 AND a.state != 'failed'
             ORDER BY a.id DESC"
        ))?;
        let mut all = Vec::new();
        for run in runs {
            for row in found.query_map(params![run, node_id, visit], action)? {
                all.push(row?);
            }
        }
        Ok(all)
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
        let visit = self.visit_now(doing.run_id, doing.node_id)?;
        let own = self.line_of_runs(doing.run_id)?;
        let conn = self.connection()?;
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
            if !(is_same_time && own.contains(&row.run_id)) {
                return Ok(Some(row));
            }
        }
        Ok(None)
    }

    /// Whether every one of these is confirmed already at this time of the step,
    /// by this run or one that it goes on from.
    pub(crate) fn all_done(&self, doing: Doing<'_>, intents: &[Intent]) -> DbResult<bool> {
        if intents.is_empty() {
            return Ok(false);
        }
        let visit = self.visit_now(doing.run_id, doing.node_id)?;
        for intent in intents {
            let digest = intent.digest(doing.kind);
            let earlier = self.earlier_actions(doing, visit, &intent.part)?;
            if !earlier
                .iter()
                .any(|one| one.state == State::Confirmed && one.digest == digest)
            {
                return Ok(false);
            }
        }
        Ok(true)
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

    fn write_action(&self, doing: Doing<'_>, visit: u32, intent: &Intent) -> DbResult<i64> {
        let now = Utc::now().to_rfc3339();
        let conn = self.connection()?;
        conn.execute(
            "INSERT INTO outside_actions (run_id, node_id, visit, part, step, kind, target,
               account, title, content, digest, revision, state, approval_id, created_at, updated_at)
             VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,'pending',?13,?14,?14)",
            params![
                doing.run_id,
                doing.node_id,
                visit,
                intent.part,
                doing.step,
                doing.kind.text(),
                intent.target,
                intent.account,
                intent.title,
                cut(&intent.content),
                intent.digest(doing.kind),
                intent.revision,
                intent.approval_id,
                now
            ],
        )?;
        Ok(conn.last_insert_rowid())
    }

    fn date_action(&self, id: i64, at: &str) -> DbResult<()> {
        self.connection()?.execute(
            "UPDATE outside_actions SET created_at = ?2 WHERE id = ?1",
            params![id, at],
        )?;
        Ok(())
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
             SET state = ?2, proof = ?3, external_id = ?4, url = ?5, problem = ?6, updated_at = ?7
             WHERE id = ?1 AND state IN ('pending', 'uncertain')",
            params![
                id,
                state.text(),
                proof_text(proof),
                external_id,
                url,
                problem,
                Utc::now().to_rfc3339()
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
    /// every try of it, also in a run that goes on from this one. A clear no of
    /// the service begins a new one: some of them remember it with the name.
    pub(crate) fn mark_for(&self, doing: Doing<'_>, parts: &[&str]) -> DbResult<String> {
        let visit = self.visit_now(doing.run_id, doing.node_id)?;
        let first = self.line_of_runs(doing.run_id)?.pop();
        let refused = (self.earlier_actions(doing, visit, "")?.iter())
            .filter(|one| one.state == State::Failed && one.proof == Proof::Answer)
            .count();
        let (visit, refused) = (visit.to_string(), refused.to_string());
        let first = first.unwrap_or_else(|| doing.run_id.to_string());
        let mut all = vec![first.as_str(), doing.node_id, &visit, &refused];
        all.extend(parts);
        let digest = digest(&all);
        Ok(format!("ORC-{}", digest[..10].to_uppercase()))
    }

    /// Which time the step does its work now, from 1. A correction starts over.
    pub(crate) fn visit_now(&self, run_id: &str, node_id: &str) -> DbResult<u32> {
        let rows = self.list_node_results(run_id)?;
        let after = crate::run_controls::superseded_by_corrections(&rows);
        let after = after.get(node_id).copied().unwrap_or(0);
        let done = rows
            .iter()
            .filter(|row| row.node_id == node_id && row.id > after && row.status == "succeeded");
        Ok(u32::try_from(done.count()).unwrap_or(u32::MAX - 1) + 1)
    }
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

/// Write down what the step is about to do, after a look at what earlier tries
/// of it did.
pub(crate) fn begin(
    db: &SqliteDb,
    doing: Doing<'_>,
    intent: &Intent,
    look: impl Fn(&Action) -> Look,
) -> Result<Start, String> {
    let read = |error: DbError| error.to_string();
    // Every outside action begins here, so a run that only prepares drafts can
    // have none, whatever became of its other settings.
    if db.only_prepares(doing.run_id).map_err(read)? {
        return Err(crate::alongside::ONLY_DRAFTS.into());
    }
    let visit = db.visit_now(doing.run_id, doing.node_id).map_err(read)?;
    let digest = intent.digest(doing.kind);
    let earlier = db
        .earlier_actions(doing, visit, &intent.part)
        .map_err(read)?;
    let mut earlier = earlier;
    if earlier.is_empty() {
        if let Some(began) = db.began_before_backup(doing.run_id).map_err(read)? {
            let id = db.write_action(doing, visit, intent).map_err(read)?;
            db.date_action(id, &began).map_err(read)?;
            let problem =
                format!("{FROM_BACKUP} What it did after the backup was made is not known here.");
            db.close_action(id, &End::lost(problem)).map_err(read)?;
            earlier.extend(db.outside_action(id).map_err(read)?);
        }
    }
    let mut arrived_late = None;
    for one in &earlier {
        // What a program did depends on more than how it is started.
        if one.kind == Kind::Program && one.state == State::Confirmed {
            continue;
        }
        // A file can be checked at any time, and the person can have put it
        // back as it was before.
        let open = match one.state {
            State::Pending | State::Uncertain => true,
            State::Confirmed => one.kind == Kind::File && one.digest == digest,
            State::Failed => false,
        };
        if !open {
            if one.state == State::Confirmed && one.digest == digest {
                return Ok(Start::Done(Box::new(one.clone())));
            }
            continue;
        }
        // How long the file was then is not known.
        let unknown = one.kind == Kind::File && !one.revision.is_empty() && one.may_be_older();
        match if unknown { Look::Unknown } else { look(one) } {
            Look::There { id, url } => {
                let end = End::Confirmed {
                    proof: Proof::Found,
                    id,
                    url,
                };
                db.close_action(one.id, &end).map_err(read)?;
                let found = db.outside_action(one.id).map_err(read)?;
                let found = found.unwrap_or_else(|| one.clone());
                if one.digest == digest {
                    return Ok(Start::Done(Box::new(found)));
                }
                arrived_late.get_or_insert(found);
            }
            Look::NotThere if one.state == State::Confirmed => {}
            Look::NotThere => {
                db.close_action(one.id, &End::not_there()).map_err(read)?;
            }
            Look::Harmless => {
                let end = End::Failed {
                    proof: Proof::None,
                    problem: "Its answer was lost. It was done again, which changes nothing more."
                        .into(),
                };
                db.close_action(one.id, &end).map_err(read)?;
            }
            Look::Unknown => {
                // From now on it stands there as one to look at.
                let problem = if one.problem.is_empty() {
                    "Orchevia was closed or the run ended before the answer came.".to_string()
                } else {
                    one.problem.clone()
                };
                db.close_action(one.id, &End::lost(problem)).map_err(read)?;
                return Ok(Start::Ask(ask(one)));
            }
        }
    }
    if let Some(one) = arrived_late {
        return Ok(Start::Ask(format!(
            "The text of an earlier try did arrive after all: {}. This try has other words, so it would be a second one. Look at both under Sent and changed. If you want the second one too, go on with the run again.",
            if one.url.is_empty() { &one.target } else { &one.url }
        )));
    }
    db.write_action(doing, visit, intent)
        .map(Start::Go)
        .map_err(read)
}

#[cfg(test)]
#[path = "actions_tests.rs"]
mod tests;
