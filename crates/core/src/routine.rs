//! A workflow for somebody else, in one file that also shows that it works
//! (v1.2.0): the workflow, made-up examples with the results that are right,
//! what it can touch, what it needs, and how its author tested it.
//!
//! The file is a workflow like any other, with one more part, `routine`. An
//! older Orchevia does not know that part and opens the plain workflow.
//!
//! Nothing in the file is proof. The author's computer wrote it, and anybody
//! can change it: what a workflow can touch and what comes out of its examples
//! is worked out again on the computer that opens it. Opening it runs, reads,
//! connects and allows nothing.
//!
//! [`pack`] makes the file, [`fit`] says where it can work, [`proof`] goes
//! through the examples, and [`arrive`] adds it to the workflows here.

pub mod arrive;
pub mod fit;
pub mod made_up;
pub mod pack;
pub mod private;
pub mod proof;

use crate::db::{DbError, DbResult, SqliteDb};
use crate::examples::Outcome;
use crate::reach::{self, Reach};
use crate::workflow::{NodeKind, Workflow};
use fit::{Need, System, Unfit};
use rusqlite::{params, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::{BTreeMap, HashSet};

pub(crate) const TABLE: &str = "CREATE TABLE IF NOT EXISTS routines (
   workflow_id TEXT PRIMARY KEY REFERENCES workflows(id) ON DELETE CASCADE,
   file TEXT NOT NULL,
   updated_at TEXT NOT NULL
 );";

/// The only form of the part so far. A later one gets another number.
pub const VERSION: u32 = 1;
/// The first Orchevia that reads the part.
pub const FIRST_APP: &str = "1.2.0";
/// The name of the workflow in a file: it is nobody's own.
pub(crate) const FILE_ID: &str = "routine";

/// Everything in the file. The page that opens it has the same limit.
pub const MAX_BYTES: usize = 5_000_000;
const MAX_STEPS: usize = 500;
const MAX_ANSWERS: usize = 1_000;
const MAX_NAME: usize = 200;
/// A description, in characters.
const MAX_WORDS: usize = 4_000;
/// How deep the values in the file may go. Steps need far less.
const MAX_DEPTH: usize = 40;

/// The part that makes a workflow a routine. Mirrors `Routine` in
/// `src/lib/routine.ts`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Routine {
    pub version: u32,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub description: String,
    /// What the author calls themselves. Never filled in by the app.
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub author: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub license: String,
    /// What it can touch, as the author's computer saw it.
    #[serde(default)]
    pub reach: Reach,
    #[serde(default)]
    pub needs: Vec<Need>,
    #[serde(default)]
    pub fits: Fits,
    #[serde(default)]
    pub examples: Vec<Sample>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tests: Option<Tests>,
}

/// Where it works, as the author's computer saw it.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Fits {
    /// The smallest version of Orchevia.
    pub app: String,
    pub systems: Vec<System>,
    /// The kinds of its steps.
    pub steps: Vec<String>,
}

/// A made-up example, without anything of the computer that it comes from.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Sample {
    pub name: String,
    /// The day that it takes for today, such as `2026-12-24`.
    pub day: String,
    /// The language of the app that it was made with, such as `nl`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub language: Option<String>,
    #[serde(default)]
    pub inputs: BTreeMap<String, String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub answers: Vec<SampleAnswer>,
    /// What is right for these values.
    pub expected: Outcome,
}

/// What a step answered, in the order of the run.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SampleAnswer {
    /// The id of the step.
    pub step: String,
    pub text: String,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub failed: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub exit_code: Option<i32>,
    /// A test asked it anew after the run that the example comes from.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub fresh: bool,
    /// What later steps use besides the text.
    #[serde(default, skip_serializing_if = "Value::is_null")]
    pub more: Value,
}

/// What the author's computer says about its test. It is a statement and no
/// signature.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Tests {
    pub day: String,
    /// The version of Orchevia that tested it.
    pub app: String,
    pub system: System,
    #[serde(flatten)]
    pub count: Count,
    #[serde(default)]
    pub steps: Vec<StepTest>,
}

/// How many examples ended how.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Count {
    pub examples: usize,
    pub same: usize,
    pub different: usize,
    /// It ended in a mistake.
    pub broken: usize,
    /// Some of it could not be tested, so it does not count as the same.
    pub untested: usize,
}

/// How the examples tried a step, all together.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StepTest {
    /// The id of the step.
    pub step: String,
    pub name: String,
    pub how: How,
    /// Why it was not tested.
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub why: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum How {
    Worked,
    Passed,
    Held,
    Saved,
    Fresh,
    Not,
}

/// A file that was read. Mirrors `OpenedRoutine` in `src/lib/routine.ts`.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Opened {
    pub workflow: Workflow,
    pub routine: Routine,
    /// What it can really touch, worked out here.
    pub reach: Reach,
    /// Where the file says something else about that.
    pub differences: Vec<reach::Difference>,
    pub needs: Vec<Need>,
    /// The system of this computer, and the steps that cannot work on it.
    pub system: System,
    pub unfit: Vec<Unfit>,
    /// What this computer changes or leaves out when it adds the workflow.
    pub notes: Vec<String>,
}

/// Names of the settings that a step has, by its kind of value.
fn unknown_setting(value: &Value) -> Option<String> {
    let nodes = value.get("nodes")?.as_array()?;
    nodes.iter().find_map(|node| {
        let config = node.get("config")?.as_object()?;
        let unknown = config
            .keys()
            .find(|key| !crate::workflow_document::knows_setting(key))?;
        let name = ["label", "id"].iter().find_map(|key| {
            let text = node.get(*key)?.as_str()?.trim();
            (!text.is_empty()).then(|| text.to_string())
        });
        Some(format!(
            "The step “{}” uses a setting that this Orchevia does not know: “{}”. Update Orchevia to use this file.",
            short(&name.unwrap_or_default(), 80),
            short(unknown, 80)
        ))
    })
}

fn short(text: &str, most: usize) -> String {
    if text.chars().count() <= most {
        return text.to_string();
    }
    let mut cut: String = text.chars().take(most).collect();
    cut.push('…');
    cut
}

fn depth(value: &Value) -> usize {
    match value {
        Value::Array(all) => 1 + all.iter().map(depth).max().unwrap_or(0),
        Value::Object(all) => 1 + all.values().map(depth).max().unwrap_or(0),
        _ => 0,
    }
}

/// Whether a file has the part that makes it a routine, without judging it.
pub fn is_routine(text: &str) -> bool {
    let text = text.trim_start_matches('\u{feff}');
    text.len() <= MAX_BYTES
        && text.contains("\"routine\"")
        && serde_json::from_str::<Value>(text).is_ok_and(|value| value["routine"].is_object())
}

/// Read a file from somebody else. Everything in it is data: it is checked,
/// and nothing of it is done.
pub fn open(text: &str) -> Result<Opened, String> {
    if text.len() > MAX_BYTES {
        return Err("This file is too large. A routine has at most 5 MB.".into());
    }
    // Some editors put this mark in front.
    let text = text.trim_start_matches('\u{feff}');
    let value: Value = serde_json::from_str(text).map_err(|_| {
        "This is no file of Orchevia, or only a part of one. Ask for it again.".to_string()
    })?;
    if depth(&value) > MAX_DEPTH {
        return Err("The values in this file are nested too deep, so it stays closed.".into());
    }
    let part = value
        .get("routine")
        .filter(|part| part.is_object())
        .ok_or("This file has a workflow without examples or tests. Import it as a workflow.")?;
    match part.get("version").and_then(Value::as_u64) {
        Some(version) if version == u64::from(VERSION) => {}
        Some(version) if version > u64::from(VERSION) => {
            return Err("A newer Orchevia made this file. Update Orchevia to open it.".into());
        }
        _ => return Err("This file does not say which form it has, so it stays closed.".into()),
    }
    let schema = value.get("schemaVersion").and_then(Value::as_u64);
    if schema.is_none_or(|schema| schema > u64::from(crate::workflow::CURRENT_SCHEMA_VERSION)) {
        return Err("A newer Orchevia made this workflow. Update Orchevia to open it.".into());
    }
    if let Some(problem) = unknown_setting(&value) {
        return Err(problem);
    }
    let routine: Routine = serde_json::from_value(part.clone())
        .map_err(|error| format!("A part of this file cannot be read: {error}."))?;
    let workflow = Workflow::from_json(text)
        .map_err(|error| format!("The workflow in this file cannot be read: {error}"))?;
    check(&workflow, &routine)?;
    let reach_of = |workflow: &Workflow| reach::of(workflow, &fit::names(workflow));
    // The author's computer saw the steps with what the author says about them.
    // The person sees them without that.
    let differences = reach::differences(&reach_of(&workflow), &routine.reach);
    let (workflow, notes) = arrive::tamed(workflow);
    let system = System::here();
    Ok(Opened {
        reach: reach_of(&workflow),
        differences,
        needs: fit::needs(&workflow),
        unfit: fit::unfit(&workflow, system),
        system,
        workflow,
        routine,
        notes,
    })
}

fn check(workflow: &Workflow, routine: &Routine) -> Result<(), String> {
    let refuse = |text: &str| Err(text.to_string());
    if workflow.nodes.len() > MAX_STEPS || workflow.edges.len() > MAX_STEPS * 4 {
        return refuse("This workflow has too many steps to open it.");
    }
    if workflow.name.trim().is_empty() || workflow.name.chars().count() > MAX_NAME {
        return refuse("This workflow has no name, or one that is too long.");
    }
    if let Some(problem) = cannot_travel(workflow) {
        return Err(problem);
    }
    let long = |text: &str, most: usize| text.chars().count() > most;
    if long(&routine.description, MAX_WORDS)
        || long(&routine.author, MAX_NAME)
        || long(&routine.license, MAX_NAME)
    {
        return refuse("The description, the author or the licence in this file is too long.");
    }
    let touches = &routine.reach.touches;
    let places: usize = touches.iter().map(|touch| touch.place.len()).sum();
    if touches.len() > MAX_STEPS
        || places > MAX_STEPS * 4
        || routine.reach.keys.len() > MAX_STEPS
        || routine.needs.len() > MAX_STEPS * 4
        || (routine.tests.as_ref()).is_some_and(|tests| tests.steps.len() > MAX_STEPS)
    {
        return refuse("This file says too much about itself to be right, so it stays closed.");
    }
    if routine.examples.len() > crate::examples::MAX_CASES {
        return Err(format!(
            "This file has more than {} examples, so it stays closed.",
            crate::examples::MAX_CASES
        ));
    }
    let steps: HashSet<&str> = workflow.nodes.iter().map(|node| node.id.as_str()).collect();
    for sample in &routine.examples {
        let name = short(sample.name.trim(), 60);
        if name.is_empty() || long(&sample.name, MAX_NAME) {
            return refuse("An example in this file has no name, or one that is too long.");
        }
        if proof::noon(&sample.day).is_none() {
            return Err(format!("The day of the example “{name}” is not a date."));
        }
        if sample.answers.len() > MAX_ANSWERS {
            return Err(format!("The example “{name}” has too many answers."));
        }
        if let Some(one) = (sample.answers.iter()).find(|one| !steps.contains(one.step.as_str())) {
            return Err(format!(
                "The example “{name}” has an answer for a step that is not there: “{}”.",
                short(&one.step, 60)
            ));
        }
    }
    let errors: Vec<String> = crate::workflow::validate_workflow(workflow)
        .into_iter()
        .filter(|issue| {
            issue.severity == crate::workflow::ValidationSeverity::Error
                && !crate::workflow::SETUP_ISSUE_CODES.contains(&issue.code.as_str())
        })
        .take(3)
        .map(|issue| crate::workflow::issue_line(workflow, &issue))
        .collect();
    if !errors.is_empty() {
        return Err(format!(
            "The workflow in this file cannot work: {}",
            errors.join("; ")
        ));
    }
    Ok(())
}

/// Why a workflow cannot go to somebody else in one file.
pub(crate) fn cannot_travel(workflow: &Workflow) -> Option<String> {
    if crate::motif::enabled(workflow) {
        return Some(
            "This workflow reads the history of your own repositories, so it cannot be shared this way.".into(),
        );
    }
    let node = (workflow.nodes.iter()).find(|node| node.kind == NodeKind::Workflow)?;
    Some(format!(
        "The step “{}” runs another workflow, and one file holds one workflow. Put its steps into this one first.",
        reach::step_name(node)
    ))
}

impl SqliteDb {
    /// The file that a workflow came from, as it was then.
    pub fn routine_file(&self, workflow_id: &str) -> DbResult<Option<String>> {
        Ok(self
            .connection()?
            .query_row(
                "SELECT file FROM routines WHERE workflow_id = ?1",
                [workflow_id],
                |row| row.get(0),
            )
            .optional()?)
    }

    pub(crate) fn keep_routine_file(&self, workflow_id: &str, file: &str) -> DbResult<()> {
        if file.len() > MAX_BYTES {
            return Err(DbError::Refused("This file is too large to keep.".into()));
        }
        self.connection()?.execute(
            "INSERT INTO routines (workflow_id, file, updated_at) VALUES (?1, ?2, ?3)
             ON CONFLICT(workflow_id) DO UPDATE SET file = excluded.file,
                                                    updated_at = excluded.updated_at",
            params![workflow_id, file, chrono::Utc::now().to_rfc3339()],
        )?;
        Ok(())
    }
}

#[cfg(test)]
#[path = "routine_tests.rs"]
mod tests;
