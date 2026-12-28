//! Results of steps that the database did not take, for example because the disk
//! is full. The work of such a step is done, and nobody does it again for that:
//! its result waits here until it can be written.

use super::{sleep_interruptible, TaskOutcome, ENDING_RETRIES};
use crate::db::{DbError, DbResult, NewNodeResult, SqliteDb};
use std::sync::atomic::AtomicBool;
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};

/// From this many characters on, a part of what a row says about its step does
/// not fit into the short form.
const SHORT_PART: usize = 4_000;

/// A [`NewNodeResult`] with texts of its own.
#[derive(Debug)]
struct Kept {
    /// The row that shows the step at work.
    live_id: Option<i64>,
    run_id: String,
    node_id: String,
    status: String,
    exit_code: Option<i32>,
    stdout: String,
    stderr: String,
    error: Option<String>,
    attempt: u32,
    duration_ms: u64,
    structured_json: String,
}

impl Kept {
    fn of(live_id: Option<i64>, row: NewNodeResult<'_>) -> Self {
        Self {
            live_id,
            run_id: row.run_id.into(),
            node_id: row.node_id.into(),
            status: row.status.into(),
            exit_code: row.exit_code,
            stdout: row.stdout.into(),
            stderr: row.stderr.into(),
            error: row.error.map(Into::into),
            attempt: row.attempt,
            duration_ms: row.duration_ms,
            structured_json: row.structured_json.into(),
        }
    }

    fn row(&self) -> NewNodeResult<'_> {
        NewNodeResult {
            run_id: &self.run_id,
            node_id: &self.node_id,
            status: &self.status,
            exit_code: self.exit_code,
            stdout: &self.stdout,
            stderr: &self.stderr,
            error: self.error.as_deref(),
            attempt: self.attempt,
            duration_ms: self.duration_ms,
            structured_json: &self.structured_json,
        }
    }

    /// Without what it printed: what it cost still counts, and nobody can take
    /// an answer that is not there for one.
    fn short(&self, problem: &DbError) -> Self {
        let mut about: serde_json::Value =
            serde_json::from_str(&self.structured_json).unwrap_or_default();
        if let Some(parts) = about.as_object_mut() {
            parts.remove(crate::second_opinion::KEY);
            parts.retain(|name, part| {
                matches!(name.as_str(), "agentUsage" | "agentSession")
                    || part.to_string().len() <= SHORT_PART
            });
        }
        let ended = matches!(self.status.as_str(), "succeeded" | crate::questions::ASKING);
        let lost = format!("The step ended, but Orchevia could not save its result: {problem}");
        let error = self.error.as_deref().filter(|_| !ended).unwrap_or(&lost);
        Self::of(
            self.live_id,
            NewNodeResult {
                status: if ended { "failed" } else { &self.status },
                stdout: "",
                stderr: "",
                error: Some(&error.chars().take(SHORT_PART).collect::<String>()),
                structured_json: &match about.is_object() {
                    true => about.to_string(),
                    false => "{}".into(),
                },
                ..self.row()
            },
        )
    }
}

/// What this process could not write yet, the oldest first.
#[derive(Debug, Default)]
pub(crate) struct Unsaved(Mutex<Vec<Kept>>);

impl Unsaved {
    fn all(&self) -> MutexGuard<'_, Vec<Kept>> {
        self.0.lock().unwrap_or_else(PoisonError::into_inner)
    }
}

/// Its row was closed already, or its run is not there any more: later is no
/// better.
fn is_gone(problem: &DbError) -> bool {
    match problem {
        DbError::NotFound(_) => true,
        DbError::Sqlite(rusqlite::Error::SqliteFailure(error, _)) => {
            error.extended_code == rusqlite::ffi::SQLITE_CONSTRAINT_FOREIGNKEY
        }
        _ => false,
    }
}

impl SqliteDb {
    /// Record the result of a step. When that fails, it waits for [`settled`].
    pub(crate) fn note_node_result(&self, row: NewNodeResult<'_>) {
        self.finish_or_note(None, row);
    }

    /// The same for a step whose row shows it at work.
    pub(crate) fn finish_or_note(&self, live_id: Option<i64>, row: NewNodeResult<'_>) {
        let mut all = self.unsaved.all();
        // One after the other: the last row of a step counts.
        let waits = (all.iter()).any(|one| one.run_id == row.run_id && one.node_id == row.node_id);
        if !waits {
            match self.write_result(live_id, row) {
                Err(e) if !is_gone(&e) => {
                    let (run, node) = (row.run_id, row.node_id);
                    eprintln!("[orchevia] could not save a result of {node} in run {run}: {e}");
                }
                _ => return,
            }
        }
        all.push(Kept::of(live_id, row));
    }

    fn write_result(&self, live_id: Option<i64>, row: NewNodeResult<'_>) -> DbResult<()> {
        match live_id {
            Some(id) => self.finish_node_result(id, row),
            None => self.record_node_result(row),
        }
    }

    fn save_noted(&self, wanted: impl Fn(&Kept) -> bool, or_short: bool) -> DbResult<()> {
        let mut all = self.unsaved.all();
        while let Some(at) = all.iter().position(&wanted) {
            let one = &all[at];
            let mut saved = self.write_result(one.live_id, one.row());
            let short = match &saved {
                Err(problem) if or_short && !is_gone(problem) => Some(one.short(problem)),
                _ => None,
            };
            if let Some(short) = short {
                saved = self.write_result(short.live_id, short.row());
            }
            match saved {
                Err(e) if !is_gone(&e) => return Err(e),
                _ => drop(all.remove(at)),
            }
        }
        Ok(())
    }

    /// Before a run ends or waits: write what its steps left here, if need be
    /// without what they printed.
    pub(crate) fn save_last_results(&self, run_id: &str) -> DbResult<()> {
        self.save_noted(|one| one.run_id == run_id, true)
    }

    #[cfg(all(test, unix))]
    pub(crate) fn has_unsaved(&self, run_id: &str) -> bool {
        self.unsaved.all().iter().any(|one| one.run_id == run_id)
    }

    /// Nobody can read the results of this run any more.
    pub(crate) fn forget_unsaved(&self, run_id: &str) {
        self.unsaved.all().retain(|one| one.run_id != run_id);
    }
}

/// Whether every result of a step is saved, now or within some seconds. Whoever
/// stops the run does not wait that long.
pub(super) async fn saved(
    db: &SqliteDb,
    run_id: &str,
    node_id: &str,
    flag: &Arc<AtomicBool>,
) -> bool {
    let of_step = |one: &Kept| one.run_id == run_id && one.node_id == node_id;
    if !db.unsaved.all().iter().any(of_step) {
        return true;
    }
    for wait in ENDING_RETRIES {
        let goes_on = sleep_interruptible(wait, flag).await;
        if db.save_noted(of_step, false).is_ok() {
            return true;
        }
        if !goes_on {
            break;
        }
    }
    false
}

/// How a step ended, once its results are saved. No later step may count on one
/// that is not.
pub(super) async fn settled(
    db: &SqliteDb,
    (run_id, node_id): (&str, &str),
    flag: &Arc<AtomicBool>,
    outcome: TaskOutcome,
) -> TaskOutcome {
    let tried = matches!(outcome, TaskOutcome::Unsaved { .. });
    if tried || saved(db, run_id, node_id, flag).await {
        return outcome;
    }
    TaskOutcome::Unsaved {
        done: matches!(
            outcome,
            TaskOutcome::Succeeded | TaskOutcome::ConditionBranch(_)
        ),
    }
}
