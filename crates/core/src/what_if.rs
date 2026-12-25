//! "What if": a model of a process that the person can change without risk
//! (v1.2.0). It comes from the real runs of a workflow on this computer and of
//! the workflows it runs. Where too little is known, the person types what they
//! think, and that stays marked as typed. Nothing is started, saved or sent,
//! and no AI is asked. How it works and what it leaves out is written down for
//! people in `docs/what-if-and-benefit.md`. Mirrored in `src/lib/what-if-*.ts`.

pub(crate) mod chance;
mod change;
mod flow;
mod history;
#[cfg(test)]
mod tests;

pub use change::{Between, Change};

use crate::agents::AgentProfile;
use crate::db::{DbResult, SqliteDb};
use crate::engine::simulate::Ways;
use crate::nested::{self, Tree};
use crate::schedule::WatcherKind;
use crate::workflow::{Node, NodeKind, Workflow};
use chance::{mark, part_of, Amount, Share, Tally};
use chrono::{DateTime, Datelike, Duration, Timelike, Utc};
use flow::{difference, range, Arrivals, Flow, Outcome, Process, Step, World};
use history::{Attempts, History, Seen};
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::sync::Arc;

/// From here on the runs say something. With fewer the window says so.
pub const ENOUGH_RUNS: usize = 5;
/// The days that say how much work comes in.
const DAYS_OF_WORK: i64 = 56;
const MOST_CHANGES: usize = 20;
const MOST_ASSUMED: usize = 500;
/// A year in milliseconds, and more money than one step ever costs.
const MOST_MS: f64 = 31_536_000_000.0;
const MOST_USD: f64 = 100_000.0;
const MOST_PER_WEEK: f64 = 100_000.0;
/// A day in minutes.
const MOST_MINUTES: f64 = 1_440.0;

/// What the person can type about a step.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum What {
    /// The time of its work, in milliseconds.
    Took,
    /// How long it waits for a person, in milliseconds.
    Wait,
    /// How often it fails, from 0 to 1.
    Fails,
    /// How often a condition says yes, from 0 to 1.
    Yes,
    /// What one attempt costs, in USD.
    Cost,
    /// How many items its list has.
    Items,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Assumed {
    pub workflow_id: String,
    pub step_id: String,
    pub what: What,
    pub low: f64,
    pub high: f64,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Request {
    pub workflow_id: String,
    /// The workflow as it is in the editor, when that is not saved.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub edited: Option<Workflow>,
    pub changes: Vec<Change>,
    pub assumed: Vec<Assumed>,
    /// How many pieces of work come in, typed by the person.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub per_week: Option<Between>,
    /// How many minutes a person works on one decision.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub minutes: Option<Between>,
}

/// Where most of the possible worlds lie.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Range {
    pub low: f64,
    pub mid: f64,
    pub high: f64,
}

/// What was seen: half of them took at most `typical`, nine of ten `slow`.
#[derive(Debug, Clone, Copy, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Usual {
    pub typical: f64,
    pub slow: f64,
    pub count: usize,
}

impl Usual {
    fn of(samples: &[f64]) -> Option<Self> {
        let mut sorted = samples.to_vec();
        sorted.sort_by(f64::total_cmp);
        Some(Self {
            typical: part_of(&sorted, 0.5)?,
            slow: part_of(&sorted, 0.9)?,
            count: sorted.len(),
        })
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Count {
    pub yes: usize,
    pub of: usize,
}

impl Count {
    fn of(tally: Tally) -> Option<Self> {
        (tally.of > 0).then_some(Self {
            yes: tally.yes,
            of: tally.of,
        })
    }
}

/// Another AI that did a step before.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OtherAi {
    pub profile_id: String,
    pub runs: usize,
    pub tests: usize,
    pub took: Option<Usual>,
    pub cost: Option<Usual>,
}

/// One step as it was seen.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StepView {
    pub workflow_id: String,
    /// The name of the workflow, for a step of one that another runs.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub within: Option<String>,
    pub step_id: String,
    pub label: String,
    pub kind: NodeKind,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub profile_id: Option<String>,
    /// Runs that came to it, and those with other settings than now.
    pub runs: usize,
    pub older: usize,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub took: Option<Usual>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub fails: Option<Count>,
    /// After a failure.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub fails_again: Option<Count>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub yes: Option<Count>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cost: Option<Usual>,
    pub unknown_costs: usize,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub asked: Option<Count>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub wait: Option<Usual>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub rejected: Option<Count>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub items: Option<Usual>,
    pub max_attempts: u32,
    /// Steps that send or change something outside, and whether a person looks
    /// before them on every way.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub looked: Option<bool>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub others: Vec<OtherAi>,
    /// What nobody knows about it, so that the person can type it.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub missing: Vec<What>,
    /// The newest runs that came to it.
    pub run_ids: Vec<String>,
}

/// Why the next piece of work starts when the one before is over.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum InTurn {
    /// They share one folder.
    Folder,
    /// A schedule or a trigger starts one at a time.
    Automation,
}

/// Entries of a table that wait for a person beside the runs.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Entries {
    pub waiting: usize,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub wait: Option<Usual>,
}

/// The process as the real runs show it.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct View {
    pub workflow_id: String,
    pub name: String,
    pub runs: usize,
    pub finished: usize,
    pub failed: usize,
    pub stopped: usize,
    pub open: usize,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub since: Option<DateTime<Utc>>,
    /// Pieces of work in the days that were looked at.
    pub pieces: usize,
    pub days: usize,
    pub enough: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub in_turn: Option<InTurn>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub limited: Option<Count>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub entries: Option<Entries>,
    pub steps: Vec<StepView>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum PlaceKind {
    /// Before it begins: the one before is not over.
    Start,
    Approval,
    /// An AI asked a question.
    Answer,
    /// A run stopped at its limit.
    Limit,
}

/// A place where work waits.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Waiting {
    pub kind: PlaceKind,
    pub workflow_id: String,
    pub step_id: String,
    pub label: String,
    /// The mean wait of a piece of work here.
    pub ms: Range,
    /// How many pieces stand here at any moment.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub pieces: Option<Range>,
    /// How many of them come here at all, from 0 to 1.
    pub come: Range,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FailsAt {
    pub workflow_id: String,
    pub step_id: String,
    pub label: String,
    pub share: Range,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Missing {
    pub workflow_id: String,
    pub step_id: String,
    pub label: String,
    pub what: What,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GoesOut {
    pub workflow_id: String,
    pub step_id: String,
    pub label: String,
    /// A person looks before it on every way.
    pub looked: bool,
}

/// Whether more comes in than can be done.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Grows {
    No,
    Maybe,
    Yes,
}

/// What comes out of the calculation, for the workflow as it is or changed.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Side {
    /// From coming in to the end: half are done by then, and nine of ten.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub typical_ms: Option<Range>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub slow_ms: Option<Range>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub work_ms: Option<Range>,
    /// All waiting of a piece of work together.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub wait_ms: Option<Range>,
    /// How often a person decides or answers for one piece of work.
    pub decisions: Range,
    /// Minutes of a person for one piece, and hours in a week. Only when the
    /// person typed how long one decision takes them.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub person_minutes: Option<Range>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub person_hours: Option<Range>,
    /// What the AIs report for one piece, and for a month.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cost_usd: Option<Range>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub month_usd: Option<Range>,
    /// Some AI steps do not say what they cost, so it is at least this.
    pub cost_at_least: bool,
    pub uses_ai: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub per_week: Option<Range>,
    pub fails: Range,
    pub rejected: Range,
    pub waiting: Vec<Waiting>,
    pub fails_at: Vec<FailsAt>,
    pub goes_out: Vec<GoesOut>,
    pub grows: Grows,
    /// What the numbers leave out, because nobody knows it.
    pub missing: Vec<Missing>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Verdict {
    Less,
    More,
    Same,
    /// It can go either way.
    Unclear,
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Shift {
    pub low: f64,
    pub mid: f64,
    pub high: f64,
    pub verdict: Verdict,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Difference {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub typical_ms: Option<Shift>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub slow_ms: Option<Shift>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub wait_ms: Option<Shift>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cost_usd: Option<Shift>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub month_usd: Option<Shift>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub fails: Option<Shift>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub decisions: Option<Shift>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub person_hours: Option<Shift>,
}

/// What the person has to know about a change that no number shows.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum NoteKind {
    /// It was never tried again, so nobody knows whether that helps.
    AgainUnknown,
    /// Whether the answers of this AI are as good is not part of this.
    AnswersUnknown,
    /// How often a rule cannot decide is not part of this.
    RuleUnknown,
    /// How often this approval will say no is not part of this.
    ApprovalUnknown,
    /// Something goes out that nobody looks at any more.
    NobodyLooks,
    /// Both steps may use the same files.
    SameFiles,
    /// The numbers of this step are from before it was changed.
    Changed,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Note {
    pub kind: NoteKind,
    pub step_id: String,
    pub label: String,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WhatIf {
    pub view: View,
    pub before: Side,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub after: Option<Side>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub difference: Option<Difference>,
    /// The workflow with the changes that the editor can take over.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub workflow: Option<Workflow>,
    pub notes: Vec<Note>,
}

fn label(node: &Node) -> String {
    let label = node.label.as_deref().map(str::trim);
    let label = label.filter(|label| !label.is_empty());
    label.unwrap_or(&node.id).to_string()
}

fn check(request: &Request) -> Result<(), String> {
    if request.changes.len() > MOST_CHANGES || request.assumed.len() > MOST_ASSUMED {
        return Err("These are too many changes at once.".into());
    }
    if let Some(per_week) = request.per_week {
        per_week.check(MOST_PER_WEEK)?;
    }
    if let Some(minutes) = request.minutes {
        minutes.check(MOST_MINUTES)?;
    }
    for one in &request.assumed {
        let most = match one.what {
            What::Took | What::Wait => MOST_MS,
            What::Fails | What::Yes => 1.0,
            What::Cost => MOST_USD,
            What::Items => nested::MAX_ITEMS as f64,
        };
        Between {
            low: one.low,
            high: one.high,
        }
        .check(most)?;
    }
    for change in &request.changes {
        match change {
            Change::Volume { per_week } => per_week.check(MOST_PER_WEEK)?,
            Change::Answer { wait_ms, .. } => wait_ms.check(MOST_MS)?,
            Change::AddApproval { wait_ms, .. } => {
                wait_ms.map_or(Ok(()), |wait| wait.check(MOST_MS))?;
            }
            Change::Ai {
                took_ms, cost_usd, ..
            } => {
                took_ms.map_or(Ok(()), |took| took.check(MOST_MS))?;
                cost_usd.map_or(Ok(()), |cost| cost.check(MOST_USD))?;
            }
            _ => {}
        }
    }
    Ok(())
}

/// Everything that both sides are built from.
struct Known<'a> {
    request: &'a Request,
    /// The workflows as they are saved, that the histories were read for.
    saved: HashMap<String, Workflow>,
    histories: HashMap<String, History>,
    days: Vec<Vec<f64>>,
}

/// A workflow with those below it, and what is changed beside it.
struct Version<'a> {
    workflow: &'a Workflow,
    below: &'a Tree,
    changes: &'a [Change],
}

struct Place {
    kind: PlaceKind,
    workflow_id: String,
    step_id: String,
    label: String,
}

struct Built {
    process: Process,
    places: Vec<Place>,
    /// The workflow of each flow.
    ids: Vec<String>,
    labels: HashMap<(usize, String), String>,
    missing: Vec<(usize, String, What)>,
    uses_ai: bool,
}

/// Work that a step does without a program: less than a second.
fn is_quick(kind: NodeKind) -> bool {
    matches!(
        kind,
        NodeKind::Start | NodeKind::End | NodeKind::Condition | NodeKind::Approval
    )
}

impl Known<'_> {
    fn typed(&self, workflow_id: &str, step_id: &str, what: What) -> Option<(f64, f64)> {
        let mut all = self.request.assumed.iter().rev();
        all.find(|one| one.workflow_id == workflow_id && one.step_id == step_id && one.what == what)
            .map(|one| (one.low, one.high))
    }

    fn seen(&self, workflow_id: &str, node: &Node) -> Option<&Seen> {
        let saved = self.saved.get(workflow_id)?;
        let was = saved.nodes.iter().find(|was| was.id == node.id)?;
        if was.kind != node.kind {
            return None;
        }
        self.histories.get(workflow_id)?.steps.get(&node.id)
    }

    /// The attempts of a step with the AI that it has in this version.
    fn attempts(&self, workflow_id: &str, node: &Node) -> (Attempts, usize, usize) {
        let Some(seen) = self.seen(workflow_id, node) else {
            return Default::default();
        };
        let saved = self.saved.get(workflow_id);
        let was = saved.and_then(|saved| saved.nodes.iter().find(|was| was.id == node.id));
        let was = was.and_then(|was| was.config.agent_profile_id.as_deref());
        if node.kind != NodeKind::Agent {
            return (seen.own.clone(), seen.own.runs.len(), 0);
        }
        seen.with_ai(node.config.agent_profile_id.as_deref(), was)
    }

    /// How long people took for the other approvals of the workflow.
    fn other_waits(&self, workflow: &Workflow) -> Vec<f64> {
        (workflow.nodes.iter())
            .filter(|node| node.kind == NodeKind::Approval)
            .filter_map(|node| self.seen(&workflow.id, node))
            .flat_map(|seen| seen.waits.iter().copied())
            .collect()
    }

    fn build(&self, db: &Arc<SqliteDb>, version: &Version) -> Result<Built, String> {
        let mut ids = vec![version.workflow.id.clone()];
        let mut workflows = vec![version.workflow];
        for (id, workflow) in version.below {
            if !ids.contains(id) {
                ids.push(id.clone());
                workflows.push(workflow);
            }
        }
        let mut built = Built {
            process: Process {
                flows: Vec::new(),
                arrivals: self.arrivals(version.changes),
                in_turn: false,
                minutes: (self.request.minutes).map_or(Amount::Unknown, |minutes| {
                    Amount::Typed(minutes.low * 60_000.0, minutes.high * 60_000.0)
                }),
                places: 0,
                can_fail: 0,
            },
            places: Vec::new(),
            ids: ids.clone(),
            labels: HashMap::new(),
            missing: Vec::new(),
            uses_ai: false,
        };
        for (index, workflow) in workflows.iter().enumerate() {
            let changes = if index == 0 { version.changes } else { &[] };
            let mut steps = HashMap::new();
            for node in &workflow.nodes {
                let step = self.step(workflow, node, changes, index, &ids, &mut built);
                built.labels.insert((index, node.id.clone()), label(node));
                steps.insert(node.id.clone(), step);
            }
            let history = self.histories.get(&workflow.id);
            built.places.push(Place {
                kind: PlaceKind::Limit,
                workflow_id: workflow.id.clone(),
                step_id: String::new(),
                label: workflow.name.clone(),
            });
            built.process.flows.push(Flow {
                ways: Ways::of(db, workflow)?,
                steps,
                // One that was never reached is probably not set.
                limited: match history.map(|one| one.limits) {
                    Some(limits) if limits.yes > 0 => Share::Seen(limits),
                    _ => Share::Typed(0.0, 0.0),
                },
                limit_wait: Amount::seen(
                    history
                        .map(|one| one.limit_waits.clone())
                        .unwrap_or_default(),
                ),
                limit_place: built.places.len() - 1,
                mark: mark(&workflow.id),
            });
        }
        built.process.places = built.places.len();
        Ok(built)
    }

    fn step(
        &self,
        workflow: &Workflow,
        node: &Node,
        changes: &[Change],
        index: usize,
        ids: &[String],
        built: &mut Built,
    ) -> Step {
        let id = node.id.as_str();
        let typed = |what: What| self.typed(&workflow.id, id, what);
        let amount = |what: What, seen: Amount| match typed(what) {
            Some((low, high)) => Amount::Typed(low, high),
            None => seen,
        };
        let seen = self.seen(&workflow.id, node);
        let (attempts, ..) = self.attempts(&workflow.id, node);
        let rule = (changes.iter())
            .any(|change| matches!(change, Change::NoAi { step_id } if step_id == id));
        let is_ai = node.kind == NodeKind::Agent && !rule;
        let mut missing = Vec::new();
        let mut took = amount(What::Took, Amount::seen(attempts.took.clone()));
        let took_failed = match typed(What::Took) {
            Some((low, high)) => Amount::Typed(low, high),
            None => Amount::seen(attempts.took_failed.clone()),
        };
        let mut cost = Amount::Typed(0.0, 0.0);
        if is_ai {
            built.uses_ai = true;
            cost = amount(What::Cost, Amount::seen(attempts.costs.clone()));
        }
        for change in changes {
            if let Change::Ai {
                step_id,
                took_ms,
                cost_usd,
                ..
            } = change
            {
                if step_id != id || rule {
                    continue;
                }
                if let Some(typed) = took_ms {
                    took = Amount::Typed(typed.low, typed.high);
                }
                if let Some(typed) = cost_usd {
                    cost = Amount::Typed(typed.low, typed.high);
                }
            }
        }
        if rule {
            took = Amount::Typed(0.0, 1_000.0);
        } else if node.kind == NodeKind::Wait {
            let secs = node.config.wait_secs.unwrap_or(0) as f64;
            took = Amount::Typed(secs * 1000.0, secs * 1000.0);
        } else if !took.known() {
            if is_quick(node.kind) {
                took = Amount::Typed(0.0, 0.0);
            } else if node.kind != NodeKind::Workflow {
                missing.push(What::Took);
            }
        }
        let partly = attempts.unknown_costs > 0 && !matches!(cost, Amount::Typed(..));
        if !cost.known() || partly {
            missing.push(What::Cost);
        }
        let share = |what: What, tally: Tally| match typed(what) {
            Some((low, high)) => Share::Typed(low, high),
            None if tally.of > 0 => Share::Seen(tally),
            None => Share::Unknown,
        };
        let tally = |of: fn(&Seen) -> Tally| seen.map(of).unwrap_or_default();
        let yes = share(What::Yes, tally(|seen| seen.yes));
        if node.kind == NodeKind::Condition && yes == Share::Unknown {
            missing.push(What::Yes);
        }
        let approval = node.kind == NodeKind::Approval;
        let asks = approval || (is_ai && node.config.ask_questions == Some(true));
        // How long it takes says nothing about how often it happens.
        let asked = match tally(|seen| seen.asked) {
            tally if asks && tally.of > 0 => Share::Seen(tally),
            _ if approval => Share::Typed(1.0, 1.0),
            _ => Share::Typed(0.0, 0.0),
        };
        let mut wait = amount(
            What::Wait,
            Amount::seen(seen.map(|seen| seen.waits.clone()).unwrap_or_default()),
        );
        if approval && !wait.known() {
            // A new one is probably decided like the others.
            wait = Amount::seen(self.other_waits(workflow));
        }
        for change in changes.iter().filter(|_| asks) {
            match change {
                Change::Answer { step_id, wait_ms }
                    if step_id.as_deref().is_none_or(|step| step == id) =>
                {
                    wait = Amount::Typed(wait_ms.low, wait_ms.high);
                }
                _ => {}
            }
        }
        if approval && seen.is_none() {
            // Typed together with the change that put it there.
            let new = changes.iter().find_map(|change| match change {
                Change::AddApproval { before, wait_ms } => (workflow.edges.iter())
                    .any(|edge| edge.source == id && edge.target == *before)
                    .then_some(*wait_ms)
                    .flatten(),
                _ => None,
            });
            if let Some(typed) = new {
                wait = Amount::Typed(typed.low, typed.high);
            }
        }
        if approval && !wait.known() {
            missing.push(What::Wait);
        }
        let list = node.kind == NodeKind::Workflow
            && (node.config.for_each.as_deref()).is_some_and(|list| !list.trim().is_empty());
        let mut items = list.then(|| {
            amount(
                What::Items,
                Amount::seen(seen.map(|seen| seen.items.clone()).unwrap_or_default()),
            )
        });
        if items.as_ref().is_some_and(|items| !items.known()) {
            missing.push(What::Items);
            items = Some(Amount::Typed(1.0, 1.0));
        }
        if !matches!(node.kind, NodeKind::Start | NodeKind::End) {
            built.process.can_fail += 1;
        }
        built.missing.extend(
            missing
                .into_iter()
                .map(|what| (index, node.id.clone(), what)),
        );
        let retry = node.config.retry.as_ref();
        let retry = retry.filter(|_| change::can_retry(node.kind) && !rule);
        built.places.push(Place {
            kind: if approval {
                PlaceKind::Approval
            } else {
                PlaceKind::Answer
            },
            workflow_id: workflow.id.clone(),
            step_id: node.id.clone(),
            label: label(node),
        });
        let child = nested::target(node).and_then(|id| ids.iter().position(|one| one == id));
        Step {
            mark: mark(&format!("{} {id}", workflow.id)),
            took_failed: if took_failed.known() {
                took_failed
            } else {
                took.clone()
            },
            took,
            fails: if rule {
                Share::Typed(0.0, 0.0)
            } else {
                share(What::Fails, attempts.first)
            },
            fails_again: share(What::Fails, attempts.again),
            yes,
            yes_again: match typed(What::Yes) {
                Some(_) => Share::Unknown,
                None => share(What::Yes, tally(|seen| seen.yes_again)),
            },
            cost,
            is_ai,
            asked,
            wait,
            rejected: Share::Seen(tally(|seen| seen.rejected)),
            attempts: retry.map_or(1, |retry| retry.max_attempts.clamp(1, 10)),
            delay_ms: retry.map_or(0.0, |retry| retry.delay_ms.min(60_000) as f64),
            backoff: retry.is_some_and(|retry| retry.backoff),
            place: built.places.len() - 1,
            child,
            items,
            on_item_failure: node.config.on_item_failure.unwrap_or_default(),
            unfinished: crate::unfinished::missing(node).is_some(),
            approval,
        }
    }

    fn arrivals(&self, changes: &[Change]) -> Arrivals {
        let changed = changes.iter().rev().find_map(|change| match change {
            Change::Volume { per_week } => Some(*per_week),
            _ => None,
        });
        let count: usize = self.days.iter().map(Vec::len).sum();
        let seen = count as f64 / self.days.len().max(1) as f64 * 7.0;
        match changed.or(self.request.per_week) {
            Some(typed) if seen > 0.0 => Arrivals::Seen {
                days: self.days.clone(),
                times: (typed.low / seen, typed.high / seen),
            },
            Some(typed) => Arrivals::Typed(typed.low, typed.high),
            None if seen > 0.0 => Arrivals::Seen {
                days: self.days.clone(),
                times: (1.0, 1.0),
            },
            None => Arrivals::Unknown,
        }
    }
}

/// The moments of each day in which work came in, up to yesterday. Whole weeks
/// when there are at least three.
fn days_of(starts: &[DateTime<Utc>], now: DateTime<Utc>) -> Vec<Vec<f64>> {
    let day = |at: &DateTime<Utc>| i64::from(at.num_days_from_ce());
    let today = day(&now);
    let Some(first) = starts.iter().map(day).min() else {
        return Vec::new();
    };
    // A computer that began today has one day, as short as it is.
    let end = if first >= today { today + 1 } else { today };
    let mut from = first.max(end - DAYS_OF_WORK);
    if end - from >= 21 {
        from = end - (end - from) / 7 * 7;
    }
    let mut days = vec![Vec::new(); (end - from).max(0) as usize];
    for at in starts {
        let moment = f64::from(at.num_seconds_from_midnight()) * 1000.0;
        if let Some(day) = days.get_mut((day(at) - from).max(-1) as usize) {
            day.push(moment);
        }
    }
    for day in &mut days {
        day.sort_by(f64::total_cmp);
    }
    days
}

fn in_turn(
    db: &SqliteDb,
    workflow: &Workflow,
    profiles: &[AgentProfile],
) -> DbResult<Option<InTurn>> {
    if crate::workspace::workflow_uses_workspace(workflow, profiles) {
        return Ok(Some(InTurn::Folder));
    }
    let schedules = db.list_schedules()?;
    let own = |id: &str, enabled: bool| enabled && id == workflow.id;
    // Runs for different pull requests go on beside each other.
    let beside = |kind: WatcherKind| kind.is_github() && kind != WatcherKind::NewIssue;
    let automatic = (schedules.iter()).any(|one| own(&one.workflow_id, one.enabled))
        || (db.list_watchers()?.iter())
            .any(|one| own(&one.workflow_id, one.enabled) && !beside(one.kind));
    Ok(automatic.then_some(InTurn::Automation))
}

fn entries(db: &SqliteDb, workflow_id: &str, now: DateTime<Utc>) -> DbResult<Option<Entries>> {
    let conn = db.connection()?;
    let mut found = conn.prepare(
        "SELECT state, created_at, decided_at FROM record_entries WHERE workflow_id = ?1",
    )?;
    let rows = found.query_map([workflow_id], |row| {
        Ok((
            row.get::<_, String>(0)?,
            row.get::<_, Option<String>>(1)?,
            row.get::<_, Option<String>>(2)?,
        ))
    })?;
    let since = now - Duration::days(history::MOST_DAYS);
    let (mut waiting, mut waits) = (0, Vec::new());
    for row in rows {
        let (state, created, decided) = row?;
        if state == "waiting" {
            waiting += 1;
            continue;
        }
        let time = |text: Option<String>| text.and_then(|text| text.parse::<DateTime<Utc>>().ok());
        if let (Some(created), Some(decided)) = (time(created), time(decided)) {
            if created >= since {
                waits.push((decided - created).num_milliseconds().max(0) as f64);
            }
        }
    }
    let wait = Usual::of(&waits);
    Ok((waiting > 0 || wait.is_some()).then_some(Entries { waiting, wait }))
}

fn view_steps(known: &Known, built: &Built, workflow: &Workflow, below: &Tree) -> Vec<StepView> {
    let out = change::outside(workflow, below);
    let mut all = Vec::new();
    for (index, id) in built.ids.iter().enumerate() {
        let one = if index == 0 {
            Some(workflow)
        } else {
            below.get(id)
        };
        let Some(one) = one else { continue };
        let history = known.histories.get(id);
        for node in &one.nodes {
            if matches!(node.kind, NodeKind::Start | NodeKind::End) {
                continue;
            }
            let seen = known.seen(id, node);
            let own = seen.map(|seen| &seen.own);
            let profile = node.config.agent_profile_id.as_deref();
            let mut others: Vec<OtherAi> = Vec::new();
            if let Some(seen) = seen {
                let ids: std::collections::BTreeSet<&String> =
                    seen.others.keys().chain(seen.tests.keys()).collect();
                for other in ids.into_iter().filter(|other| profile != Some(other)) {
                    let (attempts, runs, tests) = seen.with_ai(Some(other), profile);
                    others.push(OtherAi {
                        profile_id: other.clone(),
                        runs,
                        tests,
                        took: Usual::of(&attempts.took),
                        cost: Usual::of(&attempts.costs),
                    });
                }
            }
            let looked = (out.iter())
                .filter(|one| one.workflow_id == *id && one.step_id == node.id)
                .map(|one| one.looked)
                .reduce(|all, one| all && one);
            let quick = node.kind == NodeKind::Workflow || node.kind == NodeKind::Approval;
            all.push(StepView {
                workflow_id: id.clone(),
                within: (index > 0).then(|| one.name.clone()),
                step_id: node.id.clone(),
                label: label(node),
                kind: node.kind,
                profile_id: profile.map(str::to_string),
                runs: seen.map_or(0, |seen| seen.runs.len()),
                older: seen.map_or(0, |seen| seen.older),
                took: own.filter(|_| !quick).and_then(|own| Usual::of(&own.took)),
                fails: own.and_then(|own| Count::of(own.first)),
                fails_again: own.and_then(|own| Count::of(own.again)),
                yes: seen.and_then(|seen| {
                    let (first, later) = (seen.yes, seen.yes_again);
                    Count::of(Tally {
                        yes: first.yes + later.yes,
                        of: first.of + later.of,
                    })
                }),
                cost: own.and_then(|own| Usual::of(&own.costs)),
                unknown_costs: own.map_or(0, |own| own.unknown_costs),
                asked: (seen.and_then(|seen| Count::of(seen.asked)))
                    .filter(|count| node.kind == NodeKind::Approval || count.yes > 0),
                wait: seen.and_then(|seen| Usual::of(&seen.waits)),
                rejected: seen.and_then(|seen| Count::of(seen.rejected)),
                items: seen.and_then(|seen| Usual::of(&seen.items)),
                max_attempts: (node.config.retry.as_ref())
                    .filter(|_| change::can_retry(node.kind))
                    .map_or(1, |retry| retry.max_attempts.clamp(1, 10)),
                looked,
                others,
                missing: (built.missing.iter())
                    .filter(|(flow, step, _)| *flow == index && *step == node.id)
                    .map(|(.., what)| *what)
                    .collect(),
                run_ids: (seen.into_iter().flat_map(|seen| &seen.runs))
                    .take(5)
                    .filter_map(|run| history?.ids.get(*run).cloned())
                    .collect(),
            });
        }
    }
    all
}

/// Nothing at all is known, so there is nothing to show.
fn knows_nothing(built: &Built) -> bool {
    let steps = built
        .process
        .flows
        .iter()
        .flat_map(|flow| flow.steps.values());
    !steps
        .into_iter()
        .any(|step| match (&step.took, &step.wait) {
            (Amount::Seen(..), _) | (_, Amount::Seen(..) | Amount::Typed(..)) => true,
            (Amount::Typed(_, high), _) => *high > 0.0,
            _ => false,
        })
}

fn side(known: &Known, built: &Built, out: &Outcome, version: &Version) -> Side {
    let worlds = &out.worlds;
    let nothing = Range {
        low: 0.0,
        mid: 0.0,
        high: 0.0,
    };
    let blank = knows_nothing(built);
    let of = |value: &dyn Fn(&World) -> Option<f64>| range(worlds, value);
    let known_time = |found: Option<Range>| found.filter(|_| !blank);
    let mut waiting = Vec::new();
    if let Some(ms) = of(&|world| world.start_wait).filter(|_| built.process.in_turn && !blank) {
        waiting.push(Waiting {
            kind: PlaceKind::Start,
            workflow_id: version.workflow.id.clone(),
            step_id: String::new(),
            label: version.workflow.name.clone(),
            ms,
            pieces: of(&|world| world.start_standing),
            come: Range {
                low: 1.0,
                mid: 1.0,
                high: 1.0,
            },
        });
    }
    for (index, place) in built.places.iter().enumerate() {
        let come = of(&|world| world.come.get(index).copied()).unwrap_or(nothing);
        let ms = of(&|world| world.waits.get(index).copied()).unwrap_or(nothing);
        if come.high <= 0.0 {
            continue;
        }
        waiting.push(Waiting {
            kind: place.kind,
            workflow_id: place.workflow_id.clone(),
            step_id: place.step_id.clone(),
            label: place.label.clone(),
            ms,
            pieces: of(&|world| world.standing.as_ref()?.get(index).copied()),
            come,
        });
    }
    waiting.sort_by(|a, b| b.ms.mid.total_cmp(&a.ms.mid));
    let name = |flow: usize, step: &str| {
        let found = built.labels.get(&(flow, step.to_string()));
        found.cloned().unwrap_or_else(|| step.to_string())
    };
    let id_of = |flow: usize| built.ids.get(flow).cloned().unwrap_or_default();
    let places: HashSet<&(usize, String)> = worlds
        .iter()
        .flat_map(|world| world.fails_at.keys())
        .collect();
    let mut fails_at: Vec<FailsAt> = (places.into_iter())
        .filter_map(|place| {
            let share = of(&|world| Some(world.fails_at.get(place).copied().unwrap_or(0.0)))?;
            Some(FailsAt {
                workflow_id: id_of(place.0),
                step_id: place.1.clone(),
                label: name(place.0, &place.1),
                share,
            })
        })
        .collect();
    fails_at.sort_by(|a, b| {
        (b.share.high.total_cmp(&a.share.high)).then_with(|| a.step_id.cmp(&b.step_id))
    });
    fails_at.truncate(5);
    let loads: Vec<f64> = worlds.iter().filter_map(|world| world.load).collect();
    let full = loads.iter().filter(|load| **load >= 1.0).count();
    let grows = match full * 10 {
        0 => Grows::No,
        many if many >= loads.len() * 9 => Grows::Yes,
        some if some >= loads.len() => Grows::Maybe,
        _ => Grows::No,
    };
    let missing: Vec<Missing> = (built.missing.iter())
        .filter(|(flow, step, _)| out.reached.contains(&(*flow, step.clone())))
        .map(|(flow, step, what)| Missing {
            workflow_id: id_of(*flow),
            step_id: step.clone(),
            label: name(*flow, step),
            what: *what,
        })
        .collect();
    let costs = |place: &(usize, String)| {
        let step = built.process.flows.get(place.0);
        step.and_then(|flow| flow.steps.get(&place.1))
            .is_some_and(|step| step.is_ai && step.cost.known())
    };
    let any_cost = out.reached.iter().any(costs);
    let month = |world: &World| Some(world.cost * world.per_week? * 365.0 / 12.0 / 7.0);
    let typed = known.request.minutes.is_some();
    Side {
        typical_ms: known_time(of(&|world| world.typical)),
        slow_ms: known_time(of(&|world| world.slow)),
        work_ms: known_time(of(&|world| Some(world.work))),
        wait_ms: known_time(of(&|world| Some(waited(world)))),
        decisions: of(&|world| Some(world.decisions)).unwrap_or(nothing),
        person_minutes: of(&|world| Some(world.minutes / 60_000.0)).filter(|_| typed),
        person_hours: of(&hours).filter(|_| typed),
        cost_usd: of(&|world| Some(world.cost)).filter(|_| any_cost),
        month_usd: of(&month).filter(|_| any_cost),
        cost_at_least: missing.iter().any(|one| one.what == What::Cost),
        uses_ai: built.uses_ai,
        per_week: of(&|world| world.per_week),
        fails: of(&|world| Some(world.fails)).unwrap_or(nothing),
        rejected: of(&|world| Some(world.rejected)).unwrap_or(nothing),
        waiting,
        fails_at,
        goes_out: (change::outside(version.workflow, version.below).into_iter())
            .filter_map(|one| {
                let flow = built.ids.iter().position(|id| *id == one.workflow_id)?;
                Some(GoesOut {
                    label: name(flow, &one.step_id),
                    workflow_id: one.workflow_id,
                    step_id: one.step_id,
                    looked: one.looked,
                })
            })
            .collect(),
        grows,
        missing,
    }
}

fn waited(world: &World) -> f64 {
    world.waits.iter().sum::<f64>() + world.start_wait.unwrap_or(0.0)
}

fn hours(world: &World) -> Option<f64> {
    Some(world.minutes / 3_600_000.0 * world.per_week?)
}

/// Less than this part of what it was is no difference.
const NOTHING: f64 = 0.005;

fn shift(before: &[World], after: &[World], of: impl Fn(&World) -> Option<f64>) -> Option<Shift> {
    let was = range(before, &of)?;
    let found = difference(before, after, of)?;
    let small = was.mid.abs() * NOTHING;
    let verdict = if found.low.abs() <= small && found.high.abs() <= small {
        Verdict::Same
    } else if found.low > 0.0 {
        Verdict::More
    } else if found.high < 0.0 {
        Verdict::Less
    } else {
        Verdict::Unclear
    };
    Some(Shift {
        low: found.low,
        mid: found.mid,
        high: found.high,
        verdict,
    })
}

fn compared(before: &Side, after: &Side, was: &[World], is: &[World]) -> Difference {
    let both = |one: bool, other: bool, found: Option<Shift>| found.filter(|_| one && other);
    let times = (before.typical_ms.is_some(), after.typical_ms.is_some());
    // Without a price of a step, the costs of that side are only the least. So
    // what is known holds in one direction: a side that is known costs less
    // than the least of the other one, or nobody can say.
    let any = before.cost_usd.is_some() || after.cost_usd.is_some();
    let cost = |found: Option<Shift>| {
        found
            .filter(|_| any)
            .filter(|found| match (before.cost_at_least, after.cost_at_least) {
                (false, false) => true,
                (true, false) => found.verdict == Verdict::Less,
                (false, true) => found.verdict == Verdict::More,
                (true, true) => false,
            })
    };
    let people = before.person_hours.is_some() && after.person_hours.is_some();
    let month = |world: &World| Some(world.cost * world.per_week? * 365.0 / 12.0 / 7.0);
    Difference {
        typical_ms: both(times.0, times.1, shift(was, is, |world| world.typical)),
        slow_ms: both(times.0, times.1, shift(was, is, |world| world.slow)),
        wait_ms: both(
            times.0,
            times.1,
            shift(was, is, |world| Some(waited(world))),
        ),
        cost_usd: cost(shift(was, is, |world| Some(world.cost))),
        month_usd: cost(shift(was, is, month)),
        fails: shift(was, is, |world| Some(world.fails)),
        decisions: shift(was, is, |world| Some(world.decisions)),
        person_hours: both(people, people, shift(was, is, hours)),
    }
}

fn notes(
    known: &Known,
    request: &Request,
    before: &Workflow,
    after: &Workflow,
    sides: (&Side, &Side),
) -> Vec<Note> {
    let mut all: Vec<Note> = Vec::new();
    let mut add = |kind: NoteKind, workflow: &Workflow, id: &str| {
        let node = workflow.nodes.iter().find(|node| node.id == id);
        let note = Note {
            kind,
            step_id: id.to_string(),
            label: node.map_or_else(|| id.to_string(), label),
        };
        if !all.contains(&note) {
            all.push(note);
        }
    };
    for change in &request.changes {
        match change {
            Change::Ai { step_id, .. } => add(NoteKind::AnswersUnknown, after, step_id),
            Change::NoAi { step_id } => add(NoteKind::RuleUnknown, after, step_id),
            Change::AddApproval { before: step, .. } => {
                add(NoteKind::ApprovalUnknown, after, step);
            }
            Change::Retries {
                step_id,
                max_attempts,
            } => {
                let node = after.nodes.iter().find(|node| node.id == *step_id);
                let again = node.map(|node| known.attempts(&after.id, node).0.again.of);
                let typed = known.typed(&after.id, step_id, What::Fails).is_some();
                if *max_attempts > 1 && again.unwrap_or(0) == 0 && !typed {
                    add(NoteKind::AgainUnknown, after, step_id);
                }
            }
            Change::AtOnce { second, .. } => add(NoteKind::SameFiles, after, second),
            _ => {}
        }
    }
    for one in sides.1.goes_out.iter().filter(|one| !one.looked) {
        let was = (sides.0.goes_out.iter())
            .find(|was| was.workflow_id == one.workflow_id && was.step_id == one.step_id);
        if was.is_some_and(|was| was.looked) {
            all.push(Note {
                kind: NoteKind::NobodyLooks,
                step_id: one.step_id.clone(),
                label: one.label.clone(),
            });
        }
    }
    if let Some(edited) = &request.edited {
        for node in &edited.nodes {
            let was = before.nodes.iter().find(|was| was.id == node.id);
            let other = was.is_some_and(|was| was.kind == node.kind && was.config != node.config);
            if other && known.seen(&before.id, node).is_some() {
                all.push(Note {
                    kind: NoteKind::Changed,
                    step_id: node.id.clone(),
                    label: label(node),
                });
            }
        }
    }
    all
}

/// Looks at a workflow as a process, and at what changes would do to it.
pub fn look(db: &Arc<SqliteDb>, request: &Request, now: DateTime<Utc>) -> Result<WhatIf, String> {
    check(request)?;
    let failed = |e: crate::db::DbError| e.to_string();
    let stored = db.get_workflow(&request.workflow_id).map_err(failed)?;
    let saved = stored.map(|stored| stored.definition);
    let Some(before) = saved.clone().or_else(|| request.edited.clone()) else {
        return Err("This workflow is not here any more.".into());
    };
    let below = nested::below(db, &before);
    let mut after = request.edited.clone().unwrap_or_else(|| before.clone());
    after.id.clone_from(&before.id);
    for change in &request.changes {
        change.apply(&mut after)?;
    }
    let below_after = nested::below(db, &after);
    let profiles = db.list_agent_profiles().map_err(failed)?;
    let mut histories = HashMap::new();
    let mut all_saved = HashMap::from([(before.id.clone(), before.clone())]);
    for (id, workflow) in below.iter().chain(&below_after) {
        all_saved
            .entry(id.clone())
            .or_insert_with(|| workflow.clone());
    }
    for (id, workflow) in &all_saved {
        histories.insert(
            id.clone(),
            History::read(db, workflow, now).map_err(failed)?,
        );
    }
    let empty = History::default();
    let own = histories.get(&before.id).unwrap_or(&empty);
    let days = days_of(&own.starts, now);
    let mut view = View {
        workflow_id: before.id.clone(),
        name: before.name.clone(),
        runs: own.runs(),
        finished: own.finished,
        failed: own.failed,
        stopped: own.stopped,
        open: own.open,
        since: own.first,
        pieces: days.iter().map(Vec::len).sum(),
        days: days.len(),
        enough: own.finished >= ENOUGH_RUNS,
        in_turn: in_turn(db, &before, &profiles).map_err(failed)?,
        limited: Count::of(own.limits).filter(|count| count.yes > 0),
        entries: entries(db, &before.id, now).map_err(failed)?,
        steps: Vec::new(),
    };
    let known = Known {
        request,
        saved: all_saved,
        histories,
        days,
    };
    let first = Version {
        workflow: &before,
        below: &below,
        changes: &[],
    };
    let mut was = known.build(db, &first)?;
    was.process.in_turn = view.in_turn.is_some();
    view.steps = view_steps(&known, &was, &before, &below);
    let changed = !request.changes.is_empty()
        || (request.edited.as_ref()).is_some_and(|edited| Some(edited) != saved.as_ref());
    if !changed {
        let out = was.process.run(was.process.size()?)?;
        return Ok(WhatIf {
            view,
            before: side(&known, &was, &out, &first),
            after: None,
            difference: None,
            workflow: None,
            notes: Vec::new(),
        });
    }
    let second = Version {
        workflow: &after,
        below: &below_after,
        changes: &request.changes,
    };
    let mut is = known.build(db, &second)?;
    is.process.in_turn = in_turn(db, &after, &profiles).map_err(failed)?.is_some();
    // The same worlds and pieces on both sides.
    let (one, other) = (was.process.size()?, is.process.size()?);
    let size = (one.0.min(other.0), one.1.min(other.1));
    let out = (was.process.run(size)?, is.process.run(size)?);
    let sides = (
        side(&known, &was, &out.0, &first),
        side(&known, &is, &out.1, &second),
    );
    let edits = request.edited.is_some() || request.changes.iter().any(Change::is_edit);
    Ok(WhatIf {
        view,
        difference: Some(compared(&sides.0, &sides.1, &out.0.worlds, &out.1.worlds)),
        notes: notes(&known, request, &before, &after, (&sides.0, &sides.1)),
        before: sides.0,
        after: Some(sides.1),
        workflow: edits.then_some(after),
    })
}
