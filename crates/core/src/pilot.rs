//! A pilot (v1.2.0): find out for one workflow whether it really saves time.
//!
//! The person first writes down how the work was done, for how long they try
//! it and what counts as success, and times 3 to 10 pieces of work by hand.
//! Then it begins. From there on the plan and the times by hand stay as they
//! are: the plan can only change with a note that everybody sees. Orchevia
//! counts what the runs did, and the person times their own part. At the end
//! the result is written down once and stays, also when the runs are deleted.
//!
//! Everything is on this computer, and nothing is sent. Mirrored in
//! `src/lib/pilot.ts`.

mod judge;
#[cfg(test)]
mod tests;

pub use judge::{judge, Conclusion, Gap, GapKind, Goal, GoalKind, Judged, Measured, Met, Share};

use crate::benefit::{self, Piece, Reader, Value};
use crate::db::{DbError, DbResult, SqliteDb};
use chrono::{DateTime, Duration, Utc};
use rusqlite::{params, OptionalExtension};
use serde::{Deserialize, Serialize};

pub(crate) const TABLE: &str = "CREATE TABLE IF NOT EXISTS pilots (
   id TEXT PRIMARY KEY,
   workflow_id TEXT NOT NULL,
   definition TEXT NOT NULL,
   created_at TEXT NOT NULL
 );";

/// Times by hand before it can begin, and the most of them.
pub const LEAST_BY_HAND: usize = 3;
pub const MOST_BY_HAND: usize = 10;
/// Times of the person's own part during the pilot.
pub const MOST_WITH: usize = 30;
const MOST_PILOTS: usize = 100;
const MOST_CHANGES: usize = 50;
const MOST_TEXT: usize = 2_000;
/// One day.
const MOST_MINUTES: f64 = 24.0 * 60.0;

/// What the person writes down before it begins. Mirrored by `PilotPlan`.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Plan {
    /// How the work was done before, in the words of the person.
    pub how_before: String,
    pub days: u32,
    /// It succeeded when at least this many pieces were finished,
    pub least_pieces: u32,
    /// when people need at least this much less time for one, in percent,
    pub less_time: u32,
    /// and when at most this share failed or was corrected, in percent.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub most_failed: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub most_corrected: Option<u32>,
}

impl Plan {
    fn check(&self) -> Result<(), String> {
        if self.how_before.trim().is_empty() {
            return Err("Write down how the work was done before.".into());
        }
        if self.how_before.chars().count() > MOST_TEXT {
            return Err(format!("Use at most {MOST_TEXT} characters."));
        }
        if !(1..=365).contains(&self.days) {
            return Err("A pilot takes 1 to 365 days.".into());
        }
        if !(3..=10_000).contains(&self.least_pieces) {
            return Err("Plan at least 3 finished pieces of work.".into());
        }
        if !(1..=99).contains(&self.less_time) {
            return Err("Enter from 1 to 99 percent less time.".into());
        }
        let share = |share: Option<u32>| share.is_none_or(|share| share <= 100);
        if !share(self.most_failed) || !share(self.most_corrected) {
            return Err("Enter a share from 0 to 100 percent.".into());
        }
        Ok(())
    }
}

/// By hand before, or the part that people still do with Orchevia.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Way {
    ByHand,
    With,
}

/// The minutes of a person for one piece of work.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Timed {
    pub way: Way,
    pub minutes: f64,
    /// The person typed it, and the stopwatch did not measure it.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub typed: bool,
    pub at: DateTime<Utc>,
}

/// The stopwatch, while it runs.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Clock {
    pub way: Way,
    pub since: DateTime<Utc>,
}

/// The plan as it was before the person changed it during the pilot.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Changed {
    pub at: DateTime<Utc>,
    pub before: Plan,
    pub why: String,
}

/// What the runs did, as it was written down at the end.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Kept {
    pub pieces: Vec<Piece>,
    pub value: Value,
    /// How many versions of the workflow did the work.
    pub versions: usize,
    pub judged: Judged,
}

/// Mirrored by `Pilot`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Pilot {
    pub id: String,
    pub workflow_id: String,
    /// Its name when the pilot was set up.
    pub workflow: String,
    pub plan: Plan,
    pub created_at: DateTime<Utc>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub began_at: Option<DateTime<Utc>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ended_at: Option<DateTime<Utc>>,
    #[serde(default)]
    pub times: Vec<Timed>,
    /// Times that the person took out again. They stay visible.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub taken_out: Vec<Timed>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub changes: Vec<Changed>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub clock: Option<Clock>,
}

/// As it is stored: with the result, when it is over.
#[derive(Serialize, Deserialize)]
struct Stored {
    #[serde(flatten)]
    pilot: Pilot,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    kept: Option<Kept>,
}

/// Mirrored by `PilotResult`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PilotResult {
    pub pilot: Pilot,
    #[serde(flatten)]
    pub kept: Kept,
}

/// What a person does with a pilot. Mirrored by `PilotChange`.
#[derive(Debug, Clone, Deserialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum Change {
    Create {
        workflow_id: String,
        plan: Plan,
    },
    /// After the beginning only with a reason.
    Plan {
        id: String,
        plan: Plan,
        #[serde(default)]
        why: String,
    },
    Begin {
        id: String,
    },
    /// Start the stopwatch.
    Start {
        id: String,
        way: Way,
    },
    /// Stop it, and keep the time or not.
    Stop {
        id: String,
        keep: bool,
    },
    Add {
        id: String,
        way: Way,
        minutes: f64,
    },
    TakeOut {
        id: String,
        /// When it was noted down.
        at: DateTime<Utc>,
    },
    End {
        id: String,
    },
    Delete {
        id: String,
    },
}

fn refuse<T>(why: impl Into<String>) -> DbResult<T> {
    Err(DbError::Refused(why.into()))
}

impl Pilot {
    pub fn times_of(&self, way: Way) -> impl Iterator<Item = &Timed> {
        self.times.iter().filter(move |timed| timed.way == way)
    }

    /// Work that begins from here on does not count any more.
    pub fn until(&self) -> Option<DateTime<Utc>> {
        let planned = self.began_at? + Duration::days(self.plan.days.into());
        Some(self.ended_at.map_or(planned, |ended| ended.min(planned)))
    }

    fn note(&mut self, way: Way, minutes: f64, typed: bool, now: DateTime<Utc>) -> DbResult<()> {
        let (count, most) = (
            self.times_of(way).count(),
            match way {
                Way::ByHand => MOST_BY_HAND,
                Way::With => MOST_WITH,
            },
        );
        if way == Way::ByHand && self.began_at.is_some() {
            return refuse("The pilot has begun, so the times by hand stay as they are.");
        }
        if way == Way::With && self.began_at.is_none() {
            return refuse("Begin the pilot first.");
        }
        if count >= most {
            return refuse(format!("{most} times are enough."));
        }
        // With Orchevia, no time at all can be.
        let least = if way == Way::ByHand {
            judge::SHORTEST
        } else {
            0.0
        };
        if !minutes.is_finite() || !(least..=MOST_MINUTES).contains(&minutes) {
            return refuse("Enter the minutes for one piece of work, up to a day.");
        }
        // The moment names it, so no two are the same.
        let last = self
            .times
            .iter()
            .chain(&self.taken_out)
            .map(|timed| timed.at)
            .max();
        let at = last.map_or(now, |last| now.max(last + Duration::milliseconds(1)));
        self.times.push(Timed {
            way,
            minutes: (minutes * 10.0).round() / 10.0,
            typed,
            at,
        });
        Ok(())
    }

    fn change_plan(&mut self, plan: Plan, why: &str, now: DateTime<Utc>) -> DbResult<()> {
        plan.check().map_err(DbError::Refused)?;
        if plan == self.plan {
            return Ok(());
        }
        if self.began_at.is_some() {
            let why = why.trim();
            if why.is_empty() {
                return refuse(
                    "The pilot has begun. Say why you change the plan. The report shows it.",
                );
            }
            if why.chars().count() > MOST_TEXT {
                return refuse(format!("Use at most {MOST_TEXT} characters."));
            }
            if self.changes.len() >= MOST_CHANGES {
                return refuse(
                    "The plan was changed too often. End this pilot and set up another one.",
                );
            }
            self.changes.push(Changed {
                at: now,
                before: std::mem::replace(&mut self.plan, plan),
                why: why.to_string(),
            });
            return Ok(());
        }
        self.plan = plan;
        Ok(())
    }

    fn apply(&mut self, change: &Change, now: DateTime<Utc>) -> DbResult<()> {
        if self.ended_at.is_some() {
            return refuse("This pilot is over, so it stays as it is.");
        }
        match change {
            Change::Create { .. } | Change::Delete { .. } => {}
            Change::Plan { plan, why, .. } => self.change_plan(plan.clone(), why, now)?,
            Change::Begin { .. } => {
                if self.began_at.is_some() {
                    return refuse("This pilot has begun already.");
                }
                if self.times_of(Way::ByHand).count() < LEAST_BY_HAND {
                    return refuse(format!(
                        "Time at least {LEAST_BY_HAND} pieces of work by hand first."
                    ));
                }
                if self.clock.is_some() {
                    return refuse("Stop the stopwatch first.");
                }
                self.began_at = Some(now);
            }
            Change::Start { way, .. } => {
                if self.clock.is_some() {
                    return refuse("The stopwatch runs already.");
                }
                // The same rules as for the time that will come out of it.
                self.clone().note(*way, 1.0, false, now)?;
                self.clock = Some(Clock {
                    way: *way,
                    since: now,
                });
            }
            Change::Stop { keep, .. } => {
                let Some(clock) = self.clock.take() else {
                    return refuse("The stopwatch does not run.");
                };
                if *keep {
                    let ms = (now - clock.since).num_milliseconds().max(0);
                    let minutes = ms as f64 / 60_000.0;
                    if minutes > MOST_MINUTES {
                        return refuse("The stopwatch ran for more than a day. Stop it without keeping the time, and type the minutes.");
                    }
                    self.note(clock.way, minutes.max(0.1), false, now)?;
                }
            }
            Change::Add { way, minutes, .. } => self.note(*way, *minutes, true, now)?,
            Change::TakeOut { at, .. } => {
                let Some(place) = self.times.iter().position(|timed| timed.at == *at) else {
                    return refuse("This time is not there any more.");
                };
                if self
                    .times
                    .get(place)
                    .is_some_and(|timed| timed.way == Way::ByHand)
                    && self.began_at.is_some()
                {
                    return refuse("The pilot has begun, so the times by hand stay as they are.");
                }
                let gone = self.times.remove(place);
                self.taken_out.push(gone);
            }
            Change::End { .. } => {
                if self.began_at.is_none() {
                    return refuse("This pilot has not begun.");
                }
                self.clock = None;
                self.ended_at = Some(now);
            }
        }
        Ok(())
    }
}

impl Change {
    fn id(&self) -> Option<&str> {
        match self {
            Self::Create { .. } => None,
            Self::Plan { id, .. }
            | Self::Begin { id }
            | Self::Start { id, .. }
            | Self::Stop { id, .. }
            | Self::Add { id, .. }
            | Self::TakeOut { id, .. }
            | Self::End { id }
            | Self::Delete { id } => Some(id),
        }
    }
}

fn read(conn: &rusqlite::Connection, id: &str) -> DbResult<Stored> {
    let found: Option<String> = conn
        .query_row("SELECT definition FROM pilots WHERE id = ?1", [id], |row| {
            row.get(0)
        })
        .optional()?;
    match found {
        Some(text) => Ok(serde_json::from_str(&text)?),
        None => refuse("This pilot is not there any more."),
    }
}

/// All pilots, newest first, without the runs behind them.
pub fn list(db: &SqliteDb) -> DbResult<Vec<Pilot>> {
    let conn = db.connection()?;
    let mut found =
        conn.prepare("SELECT definition FROM pilots ORDER BY created_at DESC, rowid DESC")?;
    let rows = found.query_map([], |row| row.get::<_, String>(0))?;
    let mut all = Vec::new();
    for text in rows {
        // One that cannot be read does not hide the others.
        if let Ok(stored) = serde_json::from_str::<Stored>(&text?) {
            all.push(stored.pilot);
        }
    }
    Ok(all)
}

fn count_up(db: &SqliteDb, pilot: &Pilot, now: DateTime<Utc>) -> DbResult<Kept> {
    let (pieces, versions) = match (pilot.began_at, pilot.until()) {
        (Some(from), Some(until)) => {
            let reader = Reader::new(db)?;
            // The runs of this very moment count too.
            let to = until.min(now + Duration::milliseconds(1));
            let of = std::slice::from_ref(&pilot.workflow_id);
            let pieces = reader.pieces(from, to, of)?;
            let versions = reader.versions(&pieces)?;
            (pieces, versions)
        }
        _ => (Vec::new(), 0),
    };
    let value = benefit::value(db);
    let judged = judge(pilot, &pieces, &value, versions);
    Ok(Kept {
        pieces,
        value,
        versions,
        judged,
    })
}

/// Where a pilot stands: counted now, or as it was written down at its end.
pub fn result(db: &SqliteDb, id: &str, now: DateTime<Utc>) -> DbResult<PilotResult> {
    let stored = read(&*db.connection()?, id)?;
    let kept = match stored.kept {
        Some(kept) => kept,
        None => count_up(db, &stored.pilot, now)?,
    };
    Ok(PilotResult {
        pilot: stored.pilot,
        kept,
    })
}

fn create(db: &SqliteDb, workflow_id: &str, plan: &Plan, now: DateTime<Utc>) -> DbResult<Pilot> {
    plan.check().map_err(DbError::Refused)?;
    let Some(workflow) = db.get_workflow(workflow_id)? else {
        return refuse("This workflow is not there any more.");
    };
    let all = list(db)?;
    if (all.iter()).any(|pilot| pilot.workflow_id == workflow_id && pilot.ended_at.is_none()) {
        return refuse("This workflow has a pilot already. End or delete it first.");
    }
    if all.len() >= MOST_PILOTS {
        return refuse(format!("There are {MOST_PILOTS} pilots. Delete one first."));
    }
    Ok(Pilot {
        id: uuid::Uuid::new_v4().to_string(),
        workflow_id: workflow_id.to_string(),
        workflow: workflow.name,
        plan: plan.clone(),
        created_at: now,
        began_at: None,
        ended_at: None,
        times: Vec::new(),
        taken_out: Vec::new(),
        changes: Vec::new(),
        clock: None,
    })
}

/// One at a time, so that no two pilots of a workflow begin together and no
/// time gets lost between two devices.
static CHANGING: std::sync::Mutex<()> = std::sync::Mutex::new(());

/// Do what a person asks. `None`: it is deleted.
pub fn change(db: &SqliteDb, change: &Change, now: DateTime<Utc>) -> DbResult<Option<Pilot>> {
    let _turn = CHANGING
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner);
    let (pilot, kept) = match change.id() {
        None => {
            let Change::Create { workflow_id, plan } = change else {
                return refuse("This pilot is not there any more.");
            };
            (create(db, workflow_id, plan, now)?, None)
        }
        Some(id) => {
            let mut stored = read(&*db.connection()?, id)?;
            if matches!(change, Change::Delete { .. }) {
                (db.connection()?).execute("DELETE FROM pilots WHERE id = ?1", [id])?;
                return Ok(None);
            }
            stored.pilot.apply(change, now)?;
            let over = stored.pilot.ended_at.is_some();
            let kept = over.then(|| count_up(db, &stored.pilot, now)).transpose()?;
            (stored.pilot, kept)
        }
    };
    let stored = Stored { pilot, kept };
    db.connection()?.execute(
        "INSERT INTO pilots (id, workflow_id, definition, created_at) VALUES (?1, ?2, ?3, ?4)
         ON CONFLICT(id) DO UPDATE SET definition = excluded.definition",
        params![
            stored.pilot.id,
            stored.pilot.workflow_id,
            serde_json::to_string(&stored)?,
            stored.pilot.created_at.to_rfc3339()
        ],
    )?;
    Ok(Some(stored.pilot))
}
