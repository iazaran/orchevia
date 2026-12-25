//! The advisor (v1.2.0): what somebody could hand over, and what it could
//! bring.
//!
//! The person allows one look at one place: a folder, a mailbox, a table, the
//! runs of their workflows, their AI conversations, or a process that they
//! describe. Each look reads only what it says, once, and changes nothing
//! there. No AI takes part and nothing leaves this computer. Work that repeats
//! becomes a task with an estimate that shows its sum (`calculate.rs`).
//!
//! What is kept: counts, the part of a name or subject that is the same each
//! time, and the answers of the person. The single names and subjects are kept
//! only when the person asks for it. No backup holds any of it, so forgetting
//! deletes every copy.
//!
//! `src/lib/advisor.ts` mirrors the calculation; `src/test/advisor.json` pins
//! both.

mod calculate;
mod catalog;
mod group;
mod mails;
mod places;
mod rhythm;
mod steps;
#[cfg(test)]
mod tests;

pub use calculate::{
    assess, compare, questions, total, worth, Against, AiCost, Compared, Known, Level, Measured,
    Number, Numbers, Opportunity, Origin, Outcome, Question, Range, Reason, Since, Span, Total,
    Verdict,
};
pub use catalog::Next;
pub use rhythm::Rhythm;
pub use steps::{ask_ai, read_document, split, AskAi, Split};

use crate::benefit::{self, Ended, Piece, Reader};
use crate::db::{DbError, DbResult, SqliteDb};
use crate::mailbox::Mailbox;
use chrono::{DateTime, Duration, NaiveDate, NaiveDateTime, Utc};
use rusqlite::{params, OptionalExtension};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashMap};
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};

pub(crate) const TABLE: &str = "CREATE TABLE IF NOT EXISTS advisor (
   part TEXT NOT NULL,
   id TEXT NOT NULL,
   data TEXT NOT NULL,
   PRIMARY KEY (part, id)
 );";

/// How far back every look goes.
pub const DAYS: u32 = 90;
/// Seen at least so often, on at least so many days.
const LEAST_TIMES: usize = 3;
const LEAST_DAYS: usize = 2;
/// Tasks of one look, and of all of them.
const MOST_TASKS: usize = 12;
const MOST_KEPT: usize = 80;
/// The lines of evidence of one task.
const MOST_EVIDENCE: usize = 100;
const MOST_STEPS: usize = 40;
const MOST_TEXT: usize = 300;
const GONE: &str = "This work is not in the list any more.";
const CANCELLED: &str = "The look was stopped. Nothing of it was kept.";

/// No backup holds what the advisor saw.
pub(crate) fn take_out(conn: &rusqlite::Connection) -> rusqlite::Result<()> {
    // Otherwise it stays in the free pages of the file.
    conn.pragma_update(None, "secure_delete", true)?;
    conn.execute_batch("DROP TABLE IF EXISTS advisor")
}

// -- What a task is --------------------------------------------------------------------

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Source {
    Folder,
    Mail,
    Table,
    Runs,
    Ai,
    Process,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Shape {
    /// Files of one kind that arrive.
    Files,
    /// The same with rows in them.
    Tables,
    /// Mails that the person answers.
    Answers,
    /// Mails with a file.
    Attachments,
    /// Mails that nobody answers.
    Reading,
    /// Rows that are added to a table.
    Rows,
    /// Something that the person asks an AI again and again.
    Asked,
    /// A workflow that is started by hand at the same times.
    Started,
    /// Results of a workflow that a person often changes or refuses.
    Corrected,
    /// A workflow that often waits long for a person.
    Waiting,
    /// A process that the person described.
    Process,
}

impl Shape {
    #[cfg(test)]
    pub const ALL: [Self; 11] = [
        Self::Files,
        Self::Tables,
        Self::Answers,
        Self::Attachments,
        Self::Reading,
        Self::Rows,
        Self::Asked,
        Self::Started,
        Self::Corrected,
        Self::Waiting,
        Self::Process,
    ];
}

/// Who can do a part of the work.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum By {
    Rule,
    Ai,
    Person,
}

/// Why it stays with a person.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Why {
    Sending,
    Paying,
    Deciding,
    People,
    Law,
    Health,
    /// The words of the step do not tell who can do it.
    Unclear,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Part {
    /// A name of the catalog, or a step in the words of the person.
    pub what: String,
    pub by: By,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub why: Option<Why>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum NextKind {
    /// A ready-made workflow.
    Template,
    /// The ready-made assistant for this kind of work.
    Assistant,
    Teach,
    Generate,
    /// The window for work that is asked again and again.
    Repeats,
    Schedule,
    WhatIf,
    Alongside,
}

/// A step of a described process.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ProcessStep {
    pub text: String,
    /// `None`: its words do not tell.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub by: Option<By>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub why: Option<Why>,
    /// Who prepares it, when a person does it in the end.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub help: Option<By>,
}

/// An empty column of a table.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Empty {
    pub column: String,
    pub count: u32,
}

/// What was counted. No name and no subject is in it.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Seen {
    pub count: u32,
    /// The days that the look covered, at most [`DAYS`].
    pub window: u32,
    /// On how many days it happened.
    pub days: u32,
    /// How often in 30 days: the quietest and the busiest time.
    pub low: u32,
    pub high: u32,
    pub rhythm: Rhythm,
    /// Days since the last time.
    pub quiet: u32,
    /// Different senders, or different words in the names of files.
    pub others: u32,
    /// Everything else of its kind, too different to be one piece of work.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub mixed: bool,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub limited: bool,
    /// The days come from the names of the files, not from their dates.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub by_name: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub answered: Option<u32>,
    /// Answered within a day. `None`: nobody can tell when.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub soon: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub attached: Option<u32>,
    /// Rows of the whole table, and its emptiest columns.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub rows: Option<u32>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub empty: Vec<Empty>,
    /// Finished pieces of work that the counted ones belong to.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub of: Option<u32>,
    /// The hours that it usually waited.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub hours: Option<u32>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Per {
    /// A working day.
    Day,
    Week,
    Month,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Times {
    pub count: u32,
    pub per: Per,
}

/// Whoever does it. Nobody is named and nobody is counted.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Who {
    Me,
    Somebody,
    Both,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Same {
    /// Nearly the same each time.
    Same,
    Partly,
    Different,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Unknown {
    Times,
    Minutes,
    Same,
    Who,
}

/// What the person said about a task.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields, default)]
pub struct Answers {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub times: Option<Times>,
    /// Minutes by hand for one of them.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub minutes: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub same: Option<Same>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub who: Option<Who>,
    /// Answered with "I do not know".
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub unknown: Vec<Unknown>,
    /// The person wants to leave it as it is.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub leave: bool,
}

impl Answers {
    fn check(&self) -> Result<(), String> {
        if self
            .times
            .is_some_and(|times| !(1..=1_000).contains(&times.count))
        {
            return Err("Enter how often from 1 to 1000.".into());
        }
        if self
            .minutes
            .is_some_and(|minutes| !(1..=1_440).contains(&minutes))
        {
            return Err("Enter whole minutes from 1 to 1440.".into());
        }
        if self.unknown.len() > 4 {
            return Err("These answers do not fit together.".into());
        }
        Ok(())
    }
}

/// A workflow that does the work now, with the estimate as it was then.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Followed {
    pub workflow_id: String,
    pub since: DateTime<Utc>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub estimate: Option<Span>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub times: Option<Number>,
}

/// Work that repeats, or a process that somebody described.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Task {
    pub source: Source,
    pub shape: Shape,
    /// The part of the name or subject that is the same each time, with `…`
    /// for what changes. Empty when nothing is.
    pub title: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub topic: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub seen: Option<Seen>,
    /// The workflow whose runs these are.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub workflow_id: Option<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub steps: Vec<ProcessStep>,
    #[serde(default)]
    pub answers: Answers,
    /// When the person took a next step.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tried_at: Option<DateTime<Utc>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub followed: Option<Followed>,
}

/// One line behind a count. Kept only when the person wants it.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Evidence {
    /// The local day and time, or only the day.
    pub at: String,
    pub text: String,
    #[serde(skip_serializing_if = "String::is_empty")]
    pub who: String,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub answered: bool,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub attached: bool,
}

// -- A look ----------------------------------------------------------------------------

/// Where the person allows one look.
#[derive(Debug, Clone, PartialEq, Deserialize)]
#[serde(tag = "source", rename_all = "camelCase")]
pub enum Place {
    Folder {
        path: String,
    },
    Mail {
        mailbox: Box<Mailbox>,
        /// The folder of the sent mails in a mailbox with a server of its own.
        /// Empty: nobody can tell when a mail was answered.
        #[serde(default)]
        sent: String,
    },
    Table {
        path: String,
    },
    Runs,
    Ai,
    Process {
        title: String,
        steps: Vec<ProcessStep>,
    },
}

impl Place {
    pub fn source(&self) -> Source {
        match self {
            Self::Folder { .. } => Source::Folder,
            Self::Mail { .. } => Source::Mail,
            Self::Table { .. } => Source::Table,
            Self::Runs => Source::Runs,
            Self::Ai => Source::Ai,
            Self::Process { .. } => Source::Process,
        }
    }

    /// The same place has the same name each time. Nobody can read the place
    /// in it.
    fn id(&self) -> String {
        let place = match self {
            Self::Folder { path } | Self::Table { path } => path.trim().to_string(),
            Self::Mail { mailbox, .. } => [
                &mailbox.account,
                &mailbox.host,
                &mailbox.user,
                &mailbox.folder,
            ]
            .map(|part| part.trim())
            .join("\n"),
            Self::Runs | Self::Ai => String::new(),
            Self::Process { title, .. } => crate::values::alike(title),
        };
        named(self.source().name(), &place)
    }
}

fn named(kind: &str, text: &str) -> String {
    use sha2::{Digest, Sha256};
    let digest = Sha256::digest(format!("{kind}\n{text}"));
    let hex: String = (digest.iter().take(8))
        .map(|byte| format!("{byte:02x}"))
        .collect();
    format!("{kind}-{hex}")
}

/// What a look read, without the place.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Look {
    pub id: String,
    pub source: Source,
    pub at: DateTime<Utc>,
    /// Files, mails, rows, runs, questions or steps that were counted.
    pub counted: u32,
    /// The days that they cover.
    pub window: u32,
    /// Tasks that repeat in it.
    pub found: u32,
    /// It stopped before the end, because there was too much.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub limited: bool,
    /// The list of evidence is kept.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub kept: bool,
}

/// A task that a look found, with the lines behind it.
#[derive(Debug, Clone, PartialEq)]
struct Found {
    /// What makes it the same task at the next look.
    key: String,
    task: Task,
    evidence: Vec<Evidence>,
}

#[derive(Debug, Default)]
struct Harvest {
    counted: usize,
    window: u32,
    limited: bool,
    found: Vec<Found>,
}

/// A text on one line, without signs that nobody sees.
fn said(text: &str, limit: usize) -> String {
    let clean: String = (text.chars())
        .map(|c| if crate::watch::invisible(c) { ' ' } else { c })
        .collect();
    let line = clean.split_whitespace().collect::<Vec<_>>().join(" ");
    if line.chars().count() <= limit {
        return line;
    }
    let short: String = line.chars().take(limit - 1).collect();
    format!("{}…", short.trim_end())
}

fn many(count: usize) -> u32 {
    u32::try_from(count).unwrap_or(u32::MAX)
}

/// When a look happens, and in which time zone the person lives.
#[derive(Clone, Copy)]
struct Now {
    utc: DateTime<Utc>,
    /// Tests choose their own zone.
    local: fn(DateTime<Utc>) -> NaiveDateTime,
}

impl Now {
    fn real() -> Self {
        Self {
            utc: Utc::now(),
            local: |at| at.with_timezone(&chrono::Local).naive_local(),
        }
    }

    fn today(&self) -> NaiveDate {
        (self.local)(self.utc).date()
    }

    /// The first day of the look.
    fn floor(&self) -> NaiveDate {
        self.today() - Duration::days(i64::from(DAYS) - 1)
    }

    fn day(&self, at: DateTime<Utc>) -> NaiveDate {
        (self.local)(at).date()
    }

    fn shown(&self, at: DateTime<Utc>) -> String {
        (self.local)(at).format("%Y-%m-%dT%H:%M").to_string()
    }
}

/// The answer to a look. The evidence is only here, unless it is kept.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Looked {
    pub look: Look,
    /// Tasks of this look, by their id.
    pub evidence: BTreeMap<String, Vec<Evidence>>,
    pub state: State,
}

/// Look once at one place that the person allowed just now.
pub async fn look(
    db: &SqliteDb,
    place: Place,
    keep: bool,
    cancel: &AtomicBool,
) -> Result<Looked, String> {
    let home = crate::workspace::home_dir();
    look_at(db, place, keep, cancel, Now::real(), home).await
}

async fn look_at(
    db: &SqliteDb,
    place: Place,
    keep: bool,
    cancel: &AtomicBool,
    now: Now,
    home: Option<PathBuf>,
) -> Result<Looked, String> {
    let harvest = match &place {
        Place::Folder { path } => places::folder(path, now, cancel)?,
        Place::Table { path } => places::table(path, now)?,
        Place::Mail { mailbox, sent } => mails::look(db, mailbox, sent, now, cancel).await?,
        Place::Runs => places::runs(db, now)?,
        Place::Ai => {
            let home = home.ok_or("Orchevia could not find your home folder.")?;
            places::asked(&home, now)
        }
        Place::Process { title, steps } => places::process(title, steps)?,
    };
    if cancel.load(Ordering::SeqCst) {
        return Err(CANCELLED.into());
    }
    let look = Look {
        id: place.id(),
        source: place.source(),
        at: now.utc,
        counted: many(harvest.counted),
        window: harvest.window,
        found: many(harvest.found.len()),
        limited: harvest.limited,
        kept: keep,
    };
    let evidence = db
        .keep_look(&look, harvest.found)
        .map_err(|error| error.to_string())?;
    Ok(Looked {
        look,
        evidence,
        state: state_at(db, now.utc).map_err(|error| error.to_string())?,
    })
}

// -- What is kept ----------------------------------------------------------------------

/// A task as it is stored.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Kept {
    /// The look that found it.
    look: String,
    #[serde(flatten)]
    task: Task,
}

fn read<T: serde::de::DeserializeOwned>(
    conn: &rusqlite::Connection,
    part: &str,
) -> DbResult<Vec<(String, T)>> {
    let mut found = conn.prepare("SELECT id, data FROM advisor WHERE part = ?1 ORDER BY id")?;
    let rows = found.query_map([part], |row| {
        Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
    })?;
    let mut all = Vec::new();
    for row in rows {
        let (id, data) = row?;
        // Another version may know more. What it wrote stays there.
        if let Ok(data) = serde_json::from_str(&data) {
            all.push((id, data));
        }
    }
    Ok(all)
}

fn write(conn: &rusqlite::Connection, part: &str, id: &str, data: &impl Serialize) -> DbResult<()> {
    let data = serde_json::to_string(data).map_err(|e| DbError::Refused(e.to_string()))?;
    conn.execute(
        "INSERT INTO advisor(part, id, data) VALUES(?1, ?2, ?3)
         ON CONFLICT(part, id) DO UPDATE SET data = excluded.data",
        params![part, id, data],
    )?;
    Ok(())
}

fn remove(conn: &rusqlite::Connection, part: &str, id: &str) -> DbResult<()> {
    conn.execute(
        "DELETE FROM advisor WHERE part = ?1 AND id = ?2",
        params![part, id],
    )?;
    Ok(())
}

/// What the person changes. Mirrored by `AdvisorChange`.
#[derive(Debug, Clone, PartialEq, Deserialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum Change {
    Answers {
        task: String,
        answers: Answers,
    },
    /// `None`: back to the careful ones.
    Numbers {
        numbers: Option<Numbers>,
    },
    /// The person took a next step for this task.
    Tried {
        task: String,
    },
    Follow {
        task: String,
        workflow_id: String,
    },
    Unfollow {
        task: String,
    },
    Remove {
        task: String,
    },
}

impl SqliteDb {
    /// What this look saw takes the place of what the last one saw there.
    /// Answers stay, and so does a task that somebody follows.
    fn keep_look(
        &self,
        look: &Look,
        found: Vec<Found>,
    ) -> DbResult<BTreeMap<String, Vec<Evidence>>> {
        let mut conn = self.connection()?;
        conn.pragma_update(None, "secure_delete", true)?;
        let change = conn.transaction()?;
        let known: Vec<(String, Kept)> = read(&change, "task")?;
        let mut shown = BTreeMap::new();
        let mut now_there = Vec::new();
        for Found {
            key,
            mut task,
            mut evidence,
        } in found
        {
            let id = named(look.source.name(), &format!("{}\n{key}", look.id));
            if let Some((_, before)) = known.iter().find(|(known, _)| *known == id) {
                task.answers.clone_from(&before.task.answers);
                task.tried_at = before.task.tried_at;
                task.followed.clone_from(&before.task.followed);
            }
            evidence.truncate(MOST_EVIDENCE);
            let kept = Kept {
                look: look.id.clone(),
                task,
            };
            write(&change, "task", &id, &kept)?;
            match look.kept && !evidence.is_empty() {
                true => write(&change, "evidence", &id, &evidence)?,
                false => remove(&change, "evidence", &id)?,
            }
            now_there.push(id.clone());
            shown.insert(id, evidence);
        }
        for (id, before) in &known {
            if before.look != look.id || now_there.contains(id) {
                continue;
            }
            remove(&change, "evidence", id)?;
            if before.task.followed.is_none() {
                remove(&change, "task", id)?;
            }
        }
        write(&change, "look", &look.id, look)?;
        let count: i64 = change.query_row(
            "SELECT count(*) FROM advisor WHERE part = 'task'",
            [],
            |row| row.get(0),
        )?;
        if usize::try_from(count).unwrap_or(usize::MAX) > MOST_KEPT {
            return Err(DbError::Refused(format!(
                "The advisor keeps up to {MOST_KEPT} tasks. Remove some, or forget all of it, and look again."
            )));
        }
        change.commit()?;
        Ok(shown)
    }

    /// The lines behind a task, if they were kept.
    pub fn advisor_evidence(&self, task: &str) -> DbResult<Vec<Evidence>> {
        let conn = self.connection()?;
        let found: Option<String> = conn
            .query_row(
                "SELECT data FROM advisor WHERE part = 'evidence' AND id = ?1",
                [task],
                |row| row.get(0),
            )
            .optional()?;
        Ok(found
            .and_then(|data| serde_json::from_str(&data).ok())
            .unwrap_or_default())
    }

    /// Really deletes everything that the advisor kept.
    pub fn forget_advisor(&self) -> DbResult<()> {
        let conn = self.connection()?;
        conn.pragma_update(None, "secure_delete", true)?;
        conn.execute("DELETE FROM advisor", [])?;
        // What was deleted can still be in the journal.
        let _ = conn.query_row("PRAGMA wal_checkpoint(TRUNCATE)", [], |_| Ok(()));
        Ok(())
    }

    fn advisor_task(&self, id: &str) -> DbResult<Kept> {
        let conn = self.connection()?;
        let found: Option<String> = conn
            .query_row(
                "SELECT data FROM advisor WHERE part = 'task' AND id = ?1",
                [id],
                |row| row.get(0),
            )
            .optional()?;
        found
            .and_then(|data| serde_json::from_str(&data).ok())
            .ok_or_else(|| DbError::Refused(GONE.into()))
    }

    fn change_advisor_task(&self, id: &str, change: impl FnOnce(&mut Task)) -> DbResult<()> {
        let mut kept = self.advisor_task(id)?;
        change(&mut kept.task);
        write(&*self.connection()?, "task", id, &kept)
    }

    pub fn change_advisor(&self, change: Change, now: DateTime<Utc>) -> DbResult<()> {
        match change {
            Change::Answers { task, mut answers } => {
                answers.check().map_err(DbError::Refused)?;
                // An answer takes the place of "I do not know".
                answers.unknown.retain(|what| match what {
                    Unknown::Times => answers.times.is_none(),
                    Unknown::Minutes => answers.minutes.is_none(),
                    Unknown::Same => answers.same.is_none(),
                    Unknown::Who => answers.who.is_none(),
                });
                self.change_advisor_task(&task, |task| task.answers = answers)
            }
            Change::Numbers { numbers: None } => remove(&*self.connection()?, "numbers", "own"),
            Change::Numbers {
                numbers: Some(numbers),
            } => {
                numbers.check().map_err(DbError::Refused)?;
                write(&*self.connection()?, "numbers", "own", &numbers)
            }
            Change::Tried { task } => {
                self.change_advisor_task(&task, |task| task.tried_at = Some(now))
            }
            Change::Follow { task, workflow_id } => {
                if self.get_workflow(&workflow_id)?.is_none() {
                    return Err(DbError::Refused(
                        "This workflow is not there any more.".into(),
                    ));
                }
                let state = state_at(self, now)?;
                let found = state.tasks.into_iter().find(|one| one.id == task);
                let estimate = found.as_ref().and_then(|one| one.opportunity.month);
                let times = found.and_then(|one| one.opportunity.times);
                self.change_advisor_task(&task, |task| {
                    task.followed = Some(Followed {
                        workflow_id,
                        since: now,
                        estimate,
                        times,
                    });
                })
            }
            Change::Unfollow { task } => {
                self.change_advisor_task(&task, |task| task.followed = None)
            }
            Change::Remove { task } => {
                let conn = self.connection()?;
                conn.pragma_update(None, "secure_delete", true)?;
                remove(&conn, "evidence", &task)?;
                remove(&conn, "task", &task)
            }
        }
    }
}

// -- What the page shows ---------------------------------------------------------------

/// The workflow that does the work now, and how the estimate did.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Following {
    /// `None`: it was deleted.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
    pub since: Since,
    pub compared: Compared,
    /// The conclusion of the last pilot with this workflow, if it has one.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub pilot: Option<crate::pilot::Conclusion>,
}

/// A workflow that was made after the person took a next step.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Made {
    pub workflow_id: String,
    pub name: String,
}

/// Mirrored by `AdvisorTask`.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Shown {
    pub id: String,
    #[serde(flatten)]
    pub task: Task,
    pub opportunity: Opportunity,
    /// The saved time in the currency of the person.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub worth: Option<Worth>,
    /// The list of evidence is there.
    pub has_evidence: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub following: Option<Following>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub maybe: Option<Made>,
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Worth {
    pub low: f64,
    pub high: f64,
}

/// Mirrored by `AdvisorState`.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct State {
    /// Newest first.
    pub looks: Vec<Look>,
    /// What is worth trying first, and what could bring the most of it.
    pub tasks: Vec<Shown>,
    pub questions: Vec<Question>,
    pub total: Total,
    /// The value of the total in the currency of the person.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub worth: Option<Worth>,
    pub numbers: Numbers,
    /// The person changed the assumptions.
    pub own_numbers: bool,
    /// Own runs of the last [`DAYS`] days, when there are enough of them.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub measured: Option<Measured>,
    pub value: benefit::Value,
}

fn measure<'a>(pieces: impl IntoIterator<Item = &'a Piece>) -> Measured {
    let mut all = Measured::default();
    for piece in pieces {
        if !matches!(
            piece.ended,
            Ended::Finished | Ended::Declined | Ended::Failed
        ) {
            continue;
        }
        let finished = piece.ended == Ended::Finished;
        all.pieces += 1;
        all.finished += u32::from(finished);
        all.fine += u32::from(finished && !piece.corrected());
        all.looks += piece.looks;
        all.cost_usd += piece.cost_usd;
        all.unknown_costs += piece.unknown_costs;
        all.on_plan += piece.on_plan;
    }
    all
}

pub fn state(db: &SqliteDb) -> DbResult<State> {
    state_at(db, Utc::now())
}

fn state_at(db: &SqliteDb, now: DateTime<Utc>) -> DbResult<State> {
    let (tasks, mut looks, numbers, evidence) = {
        let conn = db.connection()?;
        let tasks: Vec<(String, Kept)> = read(&conn, "task")?;
        let looks: Vec<(String, Look)> = read(&conn, "look")?;
        let numbers: Vec<(String, Numbers)> = read(&conn, "numbers")?;
        let mut ids = conn.prepare("SELECT id FROM advisor WHERE part = 'evidence'")?;
        let ids = ids.query_map([], |row| row.get(0))?;
        let evidence = ids.collect::<Result<Vec<String>, _>>()?;
        (tasks, looks, numbers, evidence)
    };
    looks.sort_by(|(a_id, a), (b_id, b)| b.at.cmp(&a.at).then_with(|| a_id.cmp(b_id)));
    let own_numbers = numbers.into_iter().next().map(|(_, numbers)| numbers);
    let numbers = own_numbers.unwrap_or_default();
    let (by_hand, value) = (benefit::by_hand(db), benefit::value(db));

    // Without a task nothing has to be measured.
    let mut own: HashMap<String, Measured> = HashMap::new();
    let mut all = Measured::default();
    let reader = match tasks.is_empty() {
        true => None,
        false => Some(Reader::new(db)?),
    };
    if let Some(reader) = &reader {
        let pieces = reader.pieces(now - Duration::days(i64::from(DAYS)), now, &[])?;
        all = measure(&pieces);
        let about = tasks
            .iter()
            .filter_map(|(_, one)| one.task.workflow_id.as_ref());
        for id in about {
            let pieces = pieces.iter().filter(|piece| piece.workflow_id == *id);
            own.insert(id.clone(), measure(pieces));
        }
    }
    let known = |task: &Task| Known {
        numbers,
        measured: Some(&all),
        own: (task.workflow_id.as_ref()).and_then(|id| own.get(id)),
        by_hand: (task.workflow_id.as_ref()).and_then(|id| by_hand.get(id).copied()),
        look_minutes: value.look_minutes,
        elsewhere: task.topic.is_some()
            // What somebody described was not seen.
            && (tasks.iter()).any(|(_, other)| {
                other.task.topic == task.topic
                    && other.task.source != task.source
                    && other.task.seen.is_some()
            }),
    };
    let mut found: Vec<(String, Task, Opportunity)> = (tasks.iter())
        .map(|(id, kept)| {
            let task = kept.task.clone();
            let opportunity = assess(&task, &known(&task));
            (id.clone(), task, opportunity)
        })
        .collect();
    found.sort_by_key(|(id, _, one)| {
        let could = one.month.map_or(0, |month| month.low + month.high);
        (one.verdict, std::cmp::Reverse(could), id.clone())
    });
    let questions =
        questions((found.iter()).map(|(id, task, opportunity)| (id.as_str(), task, opportunity)));
    let total = total(
        found
            .iter()
            .map(|(_, task, opportunity)| (task, opportunity)),
    );

    let workflows = match found
        .iter()
        .any(|(_, task, _)| task.followed.is_some() || task.tried_at.is_some())
    {
        true => db.list_workflows()?,
        false => Vec::new(),
    };
    let taken: Vec<String> = (found.iter())
        .filter_map(|(_, task, _)| Some(task.followed.as_ref()?.workflow_id.clone()))
        .collect();
    let valued = |month: Span| {
        Some(Worth {
            low: worth(month.low, &value)?,
            high: worth(month.high, &value)?,
        })
    };
    let mut tasks = Vec::new();
    for (id, task, opportunity) in found {
        let following = match (&task.followed, &reader) {
            (Some(followed), Some(reader)) => {
                let name = (workflows.iter())
                    .find(|one| one.id == followed.workflow_id)
                    .map(|one| one.name.clone());
                Some(follow(
                    db, reader, followed, &task, &by_hand, &value, name, now,
                )?)
            }
            _ => None,
        };
        let maybe = (task.tried_at.filter(|_| task.followed.is_none())).and_then(|tried| {
            let made = workflows
                .iter()
                .filter(|one| one.created_at >= tried && !taken.contains(&one.id));
            let newest = made.max_by_key(|one| one.created_at)?;
            Some(Made {
                workflow_id: newest.id.clone(),
                name: newest.name.clone(),
            })
        });
        let worth = opportunity.month.and_then(valued);
        tasks.push(Shown {
            has_evidence: evidence.contains(&id),
            id,
            task,
            opportunity,
            worth,
            following,
            maybe,
        });
    }
    Ok(State {
        looks: looks.into_iter().map(|(_, look)| look).collect(),
        tasks,
        questions,
        worth: valued(total.month),
        total,
        numbers,
        own_numbers: own_numbers.is_some(),
        measured: (all.pieces >= calculate::LEAST_MEASURED).then_some(all),
        value,
    })
}

#[allow(clippy::too_many_arguments)]
fn follow(
    db: &SqliteDb,
    reader: &Reader,
    followed: &Followed,
    task: &Task,
    by_hand: &BTreeMap<String, u32>,
    value: &benefit::Value,
    name: Option<String>,
    now: DateTime<Utc>,
) -> DbResult<Following> {
    let id = &followed.workflow_id;
    let pieces = reader.pieces(followed.since, now, std::slice::from_ref(id))?;
    // The minutes that were typed for the workflow come before those of the task.
    let mut minutes = by_hand.clone();
    if let Some(typed) = task.answers.minutes {
        minutes.entry(id.clone()).or_insert(typed);
    }
    let sums = benefit::sum(&pieces, &minutes, value);
    let days = now.signed_duration_since(followed.since).num_days().max(0);
    let since = Since {
        days: u32::try_from(days).unwrap_or(u32::MAX),
        pieces: many(pieces.len()),
        finished: sums.finished,
        corrected: sums.corrected,
        // Without a run nothing is known, also not about the time.
        saved: (minutes.get(id)).map(|_| sums.saved_minutes.unwrap_or(0.0)),
    };
    let pilots = crate::pilot::list(db)?;
    let pilot = match pilots.iter().find(|pilot| pilot.workflow_id == *id) {
        Some(pilot) => Some(
            crate::pilot::result(db, &pilot.id, now)?
                .kept
                .judged
                .conclusion,
        ),
        None => None,
    };
    Ok(Following {
        name,
        compared: compare(followed.estimate, &since),
        since,
        pilot,
    })
}
