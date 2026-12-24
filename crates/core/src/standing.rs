//! Approvals that learn (v1.2.0).
//!
//! Who says yes to the same question again and again stops reading it. After
//! some approvals in a row Orchevia offers to go on by itself the next times,
//! and then asks again, so that somebody still looks now and then.
//!
//! It holds for one approval of one workflow as it was when the person
//! decided. It ends early when the workflow, or one that it runs, changed;
//! when a step may do more than then; and when the last run that went on by
//! itself went wrong, was cancelled, or had its files put back.

use crate::db::{DbResult, SqliteDb};
use crate::nested::Tree;
use crate::trust::{nested_risks, workflow_risks_with_profiles, RiskCategory};
use crate::workflow::{Position, Workflow};
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::BTreeSet;

/// Approvals in a row, without a note, before it is offered.
pub const ASKED: usize = 3;
/// How often it goes on by itself before it asks again.
pub const TIMES: u32 = 10;
/// The setting that holds them. Never part of a restored backup: what one
/// computer may do alone is decided there.
pub const SETTING: &str = "approvals.standing";
/// Older decisions than these say nothing about a habit.
const LOOK_BACK: usize = 20;

/// Why it asks again before the person said so.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Ended {
    /// It went on as often as agreed.
    Used,
    /// The workflow, or one that it runs, is not as it was.
    Changed,
    /// An AI or a workflow below may do more now.
    More,
    /// The last run that went on by itself failed or was cancelled, or its
    /// files were put back.
    Wrong,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Entry {
    workflow_id: String,
    node_id: String,
    /// The workflow as it was, without names and places.
    print: String,
    risks: Vec<RiskCategory>,
    left: u32,
    since: DateTime<Utc>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    ended: Option<Ended>,
}

/// An approval that goes on by itself for now.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Standing {
    pub node_id: String,
    /// How often it still does.
    pub left: u32,
    pub since: DateTime<Utc>,
}

/// What the person did before with the approval that waits.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Habit {
    pub node_id: String,
    /// Approved in a row, without a note, with the workflow as it is.
    pub in_a_row: usize,
    /// Whether saying yes now is enough to let it go on by itself.
    pub offered: bool,
    pub times: u32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ended: Option<Ended>,
}

/// One decision of a person.
pub(crate) struct Decision {
    pub run_id: String,
    pub approved: bool,
    pub note: String,
}

fn plain(workflow: &Workflow) -> serde_json::Value {
    let mut workflow = workflow.clone();
    workflow.name = String::new();
    for node in &mut workflow.nodes {
        node.position = Position::default();
        node.label = None;
    }
    serde_json::to_value(&workflow).unwrap_or_default()
}

fn print_of(workflow: &Workflow, below: &Tree) -> String {
    let all: Vec<_> = std::iter::once(workflow)
        .chain(below.values())
        .map(plain)
        .collect();
    let digest = Sha256::digest(serde_json::Value::from(all).to_string().as_bytes());
    digest.iter().map(|byte| format!("{byte:02x}")).collect()
}

fn risks_of(db: &SqliteDb, workflow: &Workflow, below: &Tree) -> DbResult<BTreeSet<RiskCategory>> {
    let profiles = db.list_agent_profiles()?;
    let mut risks = workflow_risks_with_profiles(workflow, &profiles);
    risks.extend(nested_risks(below, &profiles));
    Ok(risks)
}

/// The workflow of a run, as it was when the run began.
fn print_of_run(db: &SqliteDb, run_id: &str) -> DbResult<Option<String>> {
    let Some(workflow) = db.get_run_snapshot(run_id)? else {
        return Ok(None);
    };
    Ok(Some(print_of(&workflow, &db.nested_definitions(run_id)?)))
}

fn read(value: Option<&str>) -> Vec<Entry> {
    value
        .and_then(|value| serde_json::from_str(value).ok())
        .unwrap_or_default()
}

/// Change the list, without another program in between.
fn change<R>(db: &SqliteDb, by: impl FnOnce(&mut Vec<Entry>) -> R) -> DbResult<R> {
    db.change_setting(SETTING, |value| {
        let mut list = read(value);
        let result = by(&mut list);
        (serde_json::to_string(&list).unwrap_or_default(), result)
    })
}

/// How often the person approved in a row, newest first, with the workflow of
/// `print`.
fn in_a_row(db: &SqliteDb, workflow_id: &str, node_id: &str, print: &str) -> DbResult<usize> {
    let mut count = 0;
    for decision in db.approval_decisions(workflow_id, node_id, LOOK_BACK)? {
        if !decision.approved
            || !decision.note.trim().is_empty()
            || print_of_run(db, &decision.run_id)?.as_deref() != Some(print)
        {
            break;
        }
        count += 1;
    }
    Ok(count)
}

/// What to offer with the approval that a run waits for. `None` when it waits
/// for none, or only practises.
pub fn habit(db: &SqliteDb, run_id: &str) -> DbResult<Option<Habit>> {
    let Some(run) = db.get_run(run_id)? else {
        return Ok(None);
    };
    let waits = db.list_node_results(run_id)?.pop();
    let Some(row) = waits.filter(|row| row.status == "paused") else {
        return Ok(None);
    };
    if run.execution.options.practice() {
        return Ok(None);
    }
    let Some(print) = print_of_run(db, run_id)? else {
        return Ok(None);
    };
    let in_a_row = in_a_row(db, &run.workflow_id, &row.node_id, &print)?;
    let ended = read(db.get_setting(SETTING)?.as_deref())
        .into_iter()
        .find(|one| one.workflow_id == run.workflow_id && one.node_id == row.node_id)
        .and_then(|one| one.ended);
    Ok(Some(Habit {
        node_id: row.node_id,
        in_a_row,
        offered: in_a_row + 1 >= ASKED,
        times: TIMES,
        ended,
    }))
}

/// The person approved in this run and lets the same approval go on by itself
/// the next times.
pub fn let_pass(db: &SqliteDb, run_id: &str, node_id: &str) -> Result<Standing, String> {
    const NOT_YET: &str = "Approve it a few times in a row first.";
    let failed = |e: crate::db::DbError| e.to_string();
    let run = db.get_run(run_id).map_err(failed)?.ok_or(NOT_YET)?;
    let workflow = db
        .get_run_snapshot(run_id)
        .map_err(failed)?
        .ok_or(NOT_YET)?;
    let below = db.nested_definitions(run_id).map_err(failed)?;
    let print = print_of(&workflow, &below);
    let newest = db
        .approval_decisions(&run.workflow_id, node_id, 1)
        .map_err(failed)?;
    // Only what the person has just decided, in this run.
    if newest.first().is_none_or(|one| one.run_id != run_id)
        || in_a_row(db, &run.workflow_id, node_id, &print).map_err(failed)? < ASKED
    {
        return Err(NOT_YET.into());
    }
    let entry = Entry {
        workflow_id: run.workflow_id.clone(),
        node_id: node_id.to_string(),
        print,
        risks: (risks_of(db, &workflow, &below).map_err(failed)?)
            .into_iter()
            .collect(),
        left: TIMES,
        since: Utc::now(),
        ended: None,
    };
    let standing = Standing {
        node_id: entry.node_id.clone(),
        left: entry.left,
        since: entry.since,
    };
    let known: BTreeSet<String> = (db.list_workflows().map_err(failed)?)
        .into_iter()
        .map(|workflow| workflow.id)
        .collect();
    change(db, |list| {
        // What belonged to deleted workflows goes with them.
        list.retain(|one| {
            known.contains(&one.workflow_id)
                && !(one.workflow_id == entry.workflow_id && one.node_id == entry.node_id)
        });
        list.push(entry);
    })
    .map_err(failed)?;
    Ok(standing)
}

/// Whether a run may go on without asking, which uses one of the times. Any
/// doubt means that the person is asked.
pub(crate) fn pass(
    db: &SqliteDb,
    workflow: &Workflow,
    run_id: &str,
    node_id: &str,
) -> DbResult<Option<Standing>> {
    let mine = |one: &Entry| one.workflow_id == workflow.id && one.node_id == node_id;
    let Some(entry) = read(db.get_setting(SETTING)?.as_deref())
        .into_iter()
        .find(|one| mine(one) && one.ended.is_none())
    else {
        return Ok(None);
    };
    let below = db.nested_definitions(run_id)?;
    let since = serde_json::to_value(entry.since).unwrap_or_default();
    let last = db.last_that_passed(&workflow.id, node_id, since.as_str().unwrap_or(""))?;
    let wrong = last.is_some_and(|(id, status)| {
        status == "failed"
            || status == "cancelled"
            || !crate::undo::undone_steps(db, &id).is_ok_and(|steps| steps.is_empty())
    });
    let ended = if print_of(workflow, &below) != entry.print {
        Some(Ended::Changed)
    } else if risks_of(db, workflow, &below)?
        .iter()
        .any(|risk| !entry.risks.contains(risk))
    {
        Some(Ended::More)
    } else if wrong {
        Some(Ended::Wrong)
    } else {
        None
    };
    change(db, |list| {
        // Another run can have used the last time since.
        let one = list
            .iter_mut()
            .find(|one| mine(one) && one.ended.is_none() && one.since == entry.since)?;
        if ended.is_some() || one.left == 0 {
            one.ended = ended.or(Some(Ended::Used));
            return None;
        }
        one.left -= 1;
        let standing = Standing {
            node_id: one.node_id.clone(),
            left: one.left,
            since: one.since,
        };
        if one.left == 0 {
            one.ended = Some(Ended::Used);
        }
        Some(standing)
    })
}

/// Ask from now on, as before.
pub fn ask_again(db: &SqliteDb, workflow_id: &str, node_id: &str) -> DbResult<()> {
    change(db, |list| {
        list.retain(|one| one.workflow_id != workflow_id || one.node_id != node_id);
    })
}

/// The approvals of a workflow that go on by themselves for now.
pub fn standing(db: &SqliteDb, workflow_id: &str) -> DbResult<Vec<Standing>> {
    Ok(read(db.get_setting(SETTING)?.as_deref())
        .into_iter()
        .filter(|one| one.workflow_id == workflow_id && one.ended.is_none())
        .map(|one| Standing {
            node_id: one.node_id,
            left: one.left,
            since: one.since,
        })
        .collect())
}
