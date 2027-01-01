//! Additive run controls. Workflow routing remains owned by the engine.
use crate::{
    db::{StoredNodeResult, StoredRun},
    workflow::{Node, NodeKind, Workflow},
};
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};

/// Copied or simulated output must not become a newly verified finding or cost.
pub fn is_new_execution(row: &StoredNodeResult) -> bool {
    serde_json::from_str::<serde_json::Value>(&row.structured_json)
        .is_ok_and(|metadata| metadata.get("reusedFrom").is_none() && metadata["simulated"] != true)
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct RunOptions {
    #[serde(default)]
    pub dry_run: bool,
    /// Real data and real AI, but nothing is sent or changed (v1.2.0,
    /// `rehearsal.rs`).
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub rehearsal: bool,
    #[serde(default)]
    pub fixtures: HashMap<String, Vec<FixtureResult>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub spend_limit_usd: Option<f64>,
    /// Per-run override for the workflow's saved Agent-attempt budget.
    /// `Some(n)` replaces it for this run; `None` inherits the saved value.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub max_agent_attempts: Option<u32>,
    /// Per-run override for the advisory tool-call allowance.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub max_tool_calls: Option<u32>,
    /// Per-run override for the advisory nested-subagent allowance.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub max_subagents: Option<u32>,
    /// When true, saved workflow limits are ignored for this run (explicit
    /// clearing). Overrides above still apply.
    #[serde(default)]
    pub ignore_saved_limits: bool,
    /// The memory this run continues (v0.5.0), by name: created on first
    /// use. Blank means none; absent uses the workflow's `defaults.memory`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub memory: Option<String>,
}
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct FixtureResult {
    pub status: String,
    #[serde(default)]
    pub stdout: String,
    #[serde(default)]
    pub stderr: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub exit_code: Option<i32>,
    #[serde(default, skip_serializing_if = "serde_json::Value::is_null")]
    pub structured: serde_json::Value,
}
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RunExecution {
    #[serde(default)]
    pub options: RunOptions,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub recovered_from: Option<String>,
    /// The test on past work that this run belongs to (`examples.rs`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub trial: Option<crate::examples::TrialRun>,
    /// The observation that this run prepares a draft for (`alongside.rs`).
    /// Such a run only rehearses, whatever its options say.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub alongside: Option<crate::alongside::AlongsideRun>,
    /// The language of the app when the run started (v1.2.0): another choice
    /// in between does not change the half of a result. Absent in a run of an
    /// earlier version.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub language: Option<String>,
    #[serde(default)]
    pub recovery_choices: HashMap<String, RecoveryChoice>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub spend_pause: Option<SpendPause>,
    /// Effective limits snapshotted when the run started. Later workflow
    /// edits never change an existing run.
    #[serde(default)]
    pub resolved_limits: ResolvedLimits,
    /// What may leave this computer in this run (v1.2.0). Absent in a run of
    /// an earlier version.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub privacy: Option<crate::private_mode::Privacy>,
    /// Agent attempts dispatched so far in this run (retries and loop
    /// visits count). Survives approvals, restarts and continuations;
    /// recovery starts a new budget and reused results are not re-charged.
    #[serde(default)]
    pub consumed_agent_attempts: u32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub usage_pause: Option<UsagePause>,
    /// Feedback cutoff, correction rounds and a feedback pause.
    #[serde(
        default,
        skip_serializing_if = "crate::feedback::FeedbackState::is_empty"
    )]
    pub feedback: crate::feedback::FeedbackState,
    /// The workspace folder chosen when the run started (v0.4.0), for steps
    /// with no folder of their own. Kept with the run, so changing the
    /// workspace root or renaming the workflow never moves a run that is
    /// waiting, and its Files still look in the right place.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub workspace: Option<String>,
    /// A rehearsal or a one-time task whose workspace folder was not there
    /// before (v1.2.0). It goes again when nothing is in it.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub workspace_is_new: bool,
    /// The run's own Git worktree (v1.1.0), when the workflow asks for one.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub worktree: Option<crate::worktree::RunWorktree>,
    /// The memory this run continues, as it read when the run started.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub memory: Option<crate::run_memory::RunMemory>,
    /// Paused because the steps left wait for the person's answers (v0.5.3).
    /// Answering resumes the run; approving cannot.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub questions_pause: Option<QuestionsPause>,
    /// The step of another run that started this one (v1.1.0).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub nested: Option<crate::nested::Origin>,
    /// The event of a watcher that started this run (v1.2.0).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub event: Option<StartEvent>,
    /// Another AI started this run (v1.2.0). One that goes on after a failure
    /// keeps it: its inputs are still from there.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub started_by: Option<crate::other_ais::StartedBy>,
    /// Paused because a run this one started waits for the person. It goes on
    /// by itself after that; approving or answering here cannot.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub child_pause: Option<crate::nested::ChildPause>,
    /// The file this run was started from, when its workflow is not saved in
    /// Orchevia (v1.1.0), or a task that is done once (v1.2.0).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub file: Option<RunFile>,
    /// A task that is done once and that was not asked to end with a short result: its
    /// whole reply is the answer. Absent in a run of an earlier version, which was asked.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub whole_answer: bool,
}
/// What a watcher found, as it was when it started the run.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StartEvent {
    /// After a restart it tells whether the event had its run.
    pub id: String,
    /// What the watcher looked for, as a hash. An approval that goes on by
    /// itself holds only for that.
    pub scope: String,
    /// The inputs that the event brought. The others are the person's choice.
    pub brought: Vec<String>,
}

/// Mirrors `RunFile` in `run-controls.ts`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RunFile {
    /// The name of the workflow in it.
    pub name: String,
    /// Empty for a task that is done once.
    pub path: String,
}
impl RunFile {
    /// A task that is done once, see `once.rs`.
    pub fn is_once(&self) -> bool {
        self.path == crate::once::NO_FILE
    }
}
/// When a run paused for answers (see `RunExecution::questions_pause`).
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct QuestionsPause {
    pub since: String,
}
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SpendPause {
    pub id: i64,
    pub reported_usd: f64,
}
/// Durable pause when the enforced Agent-attempt budget is exhausted.
/// Continuation explicitly extends the budget; cancellation ends the run.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UsagePause {
    pub id: i64,
    pub consumed_attempts: u32,
    pub limit_attempts: u32,
}

/// Saved, optional workflow-wide usage controls. Every field is optional:
/// absent preserves ordinary execution. Only `max_agent_attempts` is
/// hard-enforced by the engine; the remaining allowances travel as advisory
/// guidance inside Agent prompts because the CLIs own their tool loops.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct WorkflowLimits {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub max_agent_attempts: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub max_tool_calls: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub max_subagents: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub spend_limit_usd: Option<f64>,
    /// Correction rounds feedback may start in one run (1–5, default 2).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub max_correction_rounds: Option<u32>,
    /// What may leave this computer (v1.2.0, `private_mode.rs`). It stands
    /// here because every version before that refuses a limit it does not
    /// know, so none of them runs the workflow with less protection.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub privacy: Option<crate::private_mode::Privacy>,
}

/// Effective per-run limits after merging saved workflow limits with the
/// start-run overrides. Snapshotted into `RunExecution` at start.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ResolvedLimits {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub max_agent_attempts: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub max_tool_calls: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub max_subagents: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub spend_limit_usd: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub max_correction_rounds: Option<u32>,
}

impl ResolvedLimits {
    /// Correction rounds this run may make.
    pub fn correction_rounds(&self) -> u32 {
        self.max_correction_rounds
            .unwrap_or(crate::feedback::DEFAULT_CORRECTION_ROUNDS)
    }
}

/// Hard bounds for attempt/tool/subagent allowances (per run or per node).
pub const MAX_ATTEMPTS_LIMIT: u32 = 10_000;
pub const MAX_TOOL_CALL_LIMIT: u32 = 100_000;
pub const MAX_SUBAGENT_LIMIT: u32 = 1_000;

pub fn validate_limit_value(name: &str, value: u32, max: u32) -> Result<(), String> {
    if value == 0 {
        return Err(format!("{name} must be at least 1."));
    }
    if value > max {
        return Err(format!("{name} must not exceed {max}."));
    }
    Ok(())
}

pub fn validate_workflow_limits(limits: &WorkflowLimits) -> Result<(), String> {
    if let Some(n) = limits.max_agent_attempts {
        validate_limit_value("Agent attempt limit", n, MAX_ATTEMPTS_LIMIT)?;
    }
    if let Some(n) = limits.max_tool_calls {
        validate_limit_value("The number of tool uses", n, MAX_TOOL_CALL_LIMIT)?;
    }
    if let Some(n) = limits.max_subagents {
        validate_limit_value("The number of helpers", n, MAX_SUBAGENT_LIMIT)?;
    }
    if let Some(n) = limits.spend_limit_usd {
        if !n.is_finite() || n <= 0.0 {
            return Err("Spend limit must be a positive finite USD amount.".into());
        }
    }
    if let Some(n) = limits.max_correction_rounds {
        validate_limit_value(
            "Correction round limit",
            n,
            crate::feedback::MAX_CORRECTION_ROUNDS,
        )?;
    }
    Ok(())
}

/// Merge saved workflow limits with per-run overrides. `ignore_saved_limits`
/// clears every saved value; explicit overrides still apply on top.
pub fn resolve_limits(saved: Option<&WorkflowLimits>, options: &RunOptions) -> ResolvedLimits {
    let base = if options.ignore_saved_limits {
        None
    } else {
        saved
    };
    ResolvedLimits {
        max_agent_attempts: options
            .max_agent_attempts
            .or_else(|| base.and_then(|l| l.max_agent_attempts)),
        max_tool_calls: options
            .max_tool_calls
            .or_else(|| base.and_then(|l| l.max_tool_calls)),
        max_subagents: options
            .max_subagents
            .or_else(|| base.and_then(|l| l.max_subagents)),
        spend_limit_usd: options
            .spend_limit_usd
            .or_else(|| base.and_then(|l| l.spend_limit_usd)),
        // No per-run override; cleared like the others it falls back to 2.
        max_correction_rounds: base.and_then(|l| l.max_correction_rounds),
    }
}

/// Agent attempts actually dispatched in this run: new executions of Agent
/// nodes only. Reused (`reusedFrom`) and simulated (dry-run fixture) results
/// are never charged; retries and loop visits each count.
pub fn count_agent_attempts(workflow: &Workflow, rows: &[StoredNodeResult]) -> u32 {
    let ids: std::collections::HashSet<String> = workflow
        .nodes
        .iter()
        .filter(|n| n.kind == NodeKind::Agent)
        .map(|n| n.id.clone())
        .collect();
    count_dispatched_attempts(rows, &ids)
}

/// Same count over an explicit Agent-node id set (for task-level gates that
/// do not hold the whole workflow definition).
pub fn count_dispatched_attempts(
    rows: &[StoredNodeResult],
    agent_ids: &std::collections::HashSet<String>,
) -> u32 {
    rows.iter()
        .filter(|row| agent_ids.contains(&row.node_id) && is_dispatched_attempt(row))
        .count() as u32
}

/// Guard, skip and preflight rows never represent a dispatched CLI process.
pub(crate) fn is_dispatched_attempt(row: &StoredNodeResult) -> bool {
    is_dispatched_record(&row.status, &row.structured_json)
}

pub(crate) fn is_dispatched_record(status: &str, structured_json: &str) -> bool {
    let metadata = serde_json::from_str::<serde_json::Value>(structured_json).unwrap_or_default();
    matches!(
        status,
        "running" | "succeeded" | "failed" | "retrying" | "cancelled" | "checked" | "asking"
    ) && metadata.get("reusedFrom").is_none()
        && metadata["simulated"] != true
        && metadata["notDispatched"] != true
}
/// How often one visit of an AI step can ask the AI: its retries, and once more
/// when the answer breaks a check of the person.
pub(crate) fn tries(node: &Node) -> u32 {
    let retries = node.config.retry.as_ref().map_or(1, |r| r.max_attempts);
    let tested = crate::checks::on(node)
        .into_iter()
        .any(crate::checks::is_tested);
    let again = tested && crate::engine::kind_of(node).is_none();
    retries.max(1) + u32::from(again)
}

/// The same with the AIs that check its answer.
pub(crate) fn questions(node: &Node) -> u32 {
    let acts = crate::engine::kind_of(node).is_some();
    tries(node) + crate::second_opinion::attempts(node, acts)
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum RecoveryChoice {
    Reuse,
    Replay,
    Skip,
}
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RecoveryNode {
    pub node_id: String,
    pub label: String,
    pub kind: NodeKind,
    pub affected: bool,
    pub previous_status: Option<String>,
    pub choices: Vec<RecoveryChoice>,
}
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RecoveryPlan {
    pub source_run_id: String,
    pub fingerprint: String,
    pub nodes: Vec<RecoveryNode>,
}

pub fn effectful(kind: NodeKind) -> bool {
    matches!(
        kind,
        NodeKind::Command
            | NodeKind::Agent
            | NodeKind::Git
            | NodeKind::GitHub
            | NodeKind::Ticket
            | NodeKind::Mcp
            | NodeKind::Workflow
            | NodeKind::Http
            | NodeKind::Message
            | NodeKind::File
    )
}

/// Steps that a recovery keeps by itself when nothing before them runs again:
/// a wait is over, and the items of a list count as handled only with the
/// result that had them.
pub fn carried(node: &Node) -> bool {
    use crate::data::DataOp;
    let remembers = |change: &crate::data::DataChange| {
        let mut changes = change.changes.iter();
        changes.any(|op| matches!(op, DataOp::New { .. }))
    };
    node.kind == NodeKind::Wait
        || (node.kind == NodeKind::Data && node.config.data.as_ref().is_some_and(remembers))
}

impl RunOptions {
    /// A dry run or a rehearsal: nothing outside this run may count on it.
    pub fn practice(&self) -> bool {
        self.dry_run || self.rehearsal
    }

    /// What a report of this run starts with, so that nobody takes it for a
    /// real one.
    pub fn note(&self) -> Option<&'static str> {
        if self.dry_run {
            Some(crate::run_report::DRY_RUN_NOTE)
        } else if self.rehearsal {
            Some(crate::run_report::REHEARSAL_NOTE)
        } else {
            None
        }
    }

    pub fn validate(&self, workflow: &Workflow) -> Result<(), String> {
        if self.rehearsal && self.dry_run {
            return Err("Choose a rehearsal or a dry run, not both.".into());
        }
        if self.rehearsal && crate::motif::enabled(workflow) {
            return Err("This workflow only reads. Run it instead of rehearsing it.".into());
        }
        if self
            .spend_limit_usd
            .is_some_and(|n| !n.is_finite() || n <= 0.0)
        {
            return Err("Spend limit must be a positive finite USD amount.".into());
        }
        if let Some(n) = self.max_agent_attempts {
            validate_limit_value("Agent attempt limit", n, MAX_ATTEMPTS_LIMIT)?;
        }
        if let Some(n) = self.max_tool_calls {
            validate_limit_value("The number of tool uses", n, MAX_TOOL_CALL_LIMIT)?;
        }
        if let Some(n) = self.max_subagents {
            validate_limit_value("The number of helpers", n, MAX_SUBAGENT_LIMIT)?;
        }
        if !self.dry_run && !self.fixtures.is_empty() {
            return Err("Fixtures require Dry run.".into());
        }
        if self.dry_run && self.spend_limit_usd.is_some() {
            return Err("Dry-run fixtures do not measure actual spend.".into());
        }
        for (key, fixtures) in &self.fixtures {
            // `feedback:<AI step>` feeds that step's feedback checks.
            let check = key.strip_prefix("feedback:");
            let id = check.unwrap_or(key);
            let node = workflow
                .nodes
                .iter()
                .find(|n| n.id == *id)
                .ok_or_else(|| format!("There is no step '{key}' for this result."))?;
            if check.is_some() && node.kind != NodeKind::Agent {
                return Err(format!(
                    "Feedback-check fixtures need an AI step; '{id}' is not one."
                ));
            }
            if !effectful(node.kind) && node.kind != NodeKind::Approval {
                return Err(format!("'{id}' gives no result that you could write."));
            }
            if fixtures.len() > 1000 {
                return Err("At most 1000 fixture attempts per node.".into());
            }
            for fixture in fixtures {
                let allowed = if node.kind == NodeKind::Approval {
                    matches!(fixture.status.as_str(), "approved" | "rejected" | "paused")
                } else {
                    matches!(fixture.status.as_str(), "succeeded" | "failed")
                };
                if !allowed {
                    return Err(format!("Invalid fixture status for '{id}'."));
                }
                if fixture.stdout.len()
                    + fixture.stderr.len()
                    + fixture.structured.to_string().len()
                    > 800_000
                {
                    return Err("Fixture output exceeds 800000 bytes.".into());
                }
                if !fixture.structured.is_null() && !fixture.structured.is_object() {
                    return Err("Fixture structured output must be an object.".into());
                }
                if fixture.structured.as_object().is_some_and(|o| {
                    [
                        "agentSession",
                        "agentUsage",
                        "agentActivity",
                        "simulated",
                        "reusedFrom",
                        "command",
                        "agentDigest",
                        "correction",
                        "feedbackCheck",
                        "nested",
                        "secondOpinion",
                        crate::no_answer::MARK,
                        crate::no_answer::STANDS_IN,
                        crate::no_answer::UNTOUCHED,
                    ]
                    .iter()
                    .any(|k| o.contains_key(*k))
                }) {
                    return Err("Fixture contains reserved execution metadata.".into());
                }
            }
        }
        Ok(())
    }
}

/// The results that still stand: a feedback correction supersedes a step's
/// results before its round, so a step the round has not run again since
/// has none.
pub fn current_results(rows: &[StoredNodeResult]) -> Vec<StoredNodeResult> {
    let superseded = superseded_by_corrections(rows);
    rows.iter()
        .filter(|r| superseded.get(&r.node_id).is_none_or(|after| r.id > *after))
        .cloned()
        .collect()
}

/// The steps of a changed workflow that are not as they were: another setting
/// or another way in. Names and places on the canvas do not count.
pub fn changed_steps(before: &Workflow, now: &Workflow) -> HashSet<String> {
    // Its folder and branch hold for every step, its rules only for the steps
    // that get them.
    let moved = crate::ai_rules::others(before) != crate::ai_rules::others(now);
    now.nodes
        .iter()
        .filter(|node| {
            moved
                || !before.nodes.iter().any(|old| {
                    old.id == node.id
                        && old.kind == node.kind
                        && old.config == node.config
                        && crate::ai_rules::of(before.defaults.as_ref(), old)
                            == crate::ai_rules::of(now.defaults.as_ref(), node)
                        && same_ways(before, now, &node.id)
                })
        })
        .map(|node| node.id.clone())
        .collect()
}

/// Whether the same lines lead to a step in both.
pub fn same_ways(before: &Workflow, now: &Workflow, id: &str) -> bool {
    let ways = |workflow: &Workflow| -> HashSet<(String, Option<String>)> {
        let into = workflow.edges.iter().filter(|edge| edge.target == id);
        into.map(|edge| (edge.source.clone(), edge.label.clone()))
            .collect()
    };
    ways(before) == ways(now)
}

/// What a step says that the person left out of a recovery.
pub const LEFT_OUT: &str = "Explicitly skipped during recovery.";

/// Whether the way of a loop's last round did not lead to a step that did its
/// work in a round before. That work still stands.
fn only_later_round(before: Option<&StoredNodeResult>, row: &StoredNodeResult) -> bool {
    row.status == "skipped"
        && row.error.as_deref() != Some(LEFT_OUT)
        && before.is_some_and(|before| before.status == "succeeded")
}

/// Steps that a run did not do: the way to them was not taken, or (`true`) the
/// person left them out. No result after them has anything of theirs.
pub fn passed_by(rows: &[StoredNodeResult]) -> HashMap<String, bool> {
    let mut last: HashMap<String, Option<bool>> = HashMap::new();
    let mut before: HashMap<String, StoredNodeResult> = HashMap::new();
    for row in current_results(rows) {
        if only_later_round(before.get(&row.node_id), &row) {
            continue;
        }
        let left_out = row.error.as_deref() == Some(LEFT_OUT);
        let state = (row.status == "skipped").then_some(left_out);
        last.insert(row.node_id.clone(), state);
        before.insert(row.node_id.clone(), row);
    }
    last.into_iter()
        .filter_map(|(id, state)| Some((id, state?)))
        .collect()
}

/// A step that is done again although it worked. The id tells apart steps with
/// the same name, and the same step for each item of a list.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Again {
    pub id: String,
    pub name: String,
}

/// The ways on from a failed run, and what each does again although it worked.
/// Mirrors `WaysOn` in `run-controls.ts`.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WaysOn {
    /// Those steps, with the workflow as the run used it.
    pub again: Vec<Again>,
    /// The same with the workflow as it is saved now. `None` when that one,
    /// and those that it runs, are not different.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub changed: Option<Vec<Again>>,
}

/// Data references supplement graph dependencies, including ids containing dots.
pub fn recovery_plan(
    run: &StoredRun,
    workflow: &Workflow,
    rows: &[StoredNodeResult],
) -> RecoveryPlan {
    let current = current_results(rows);
    let mut latest: HashMap<&str, &StoredNodeResult> = HashMap::new();
    for row in current.iter().filter(|r| {
        matches!(
            r.status.as_str(),
            "succeeded" | "failed" | "cancelled" | "approved" | "rejected" | "skipped"
        )
    }) {
        if !only_later_round(latest.get(row.node_id.as_str()).copied(), row) {
            latest.insert(&row.node_id, row);
        }
    }
    let affected = invalidated_nodes(workflow, &current);
    let nodes = workflow
        .nodes
        .iter()
        .filter(|n| effectful(n.kind))
        .map(|node| {
            let previous = latest.get(node.id.as_str());
            let mut choices = vec![RecoveryChoice::Replay, RecoveryChoice::Skip];
            if !affected.contains(&node.id) && previous.is_some_and(|r| r.status == "succeeded") {
                choices.insert(0, RecoveryChoice::Reuse);
            }
            RecoveryNode {
                node_id: node.id.clone(),
                label: node.label.clone().unwrap_or_else(|| node.id.clone()),
                kind: node.kind,
                affected: affected.contains(&node.id),
                previous_status: previous.map(|r| r.status.clone()),
                choices,
            }
        })
        .collect();
    RecoveryPlan {
        source_run_id: run.id.clone(),
        fingerprint: format!(
            "{}:{}:{}",
            run.id,
            rows.len(),
            rows.last().map(|r| r.id).unwrap_or(0)
        ),
        nodes,
    }
}

/// For each step a feedback correction round reran (or refreshed and ran
/// again after it), the id of the last such round's marker row: results
/// before it were superseded.
pub fn superseded_by_corrections(rows: &[StoredNodeResult]) -> HashMap<String, i64> {
    let mut superseded = HashMap::new();
    for row in rows {
        let Some((reruns, refreshed)) = round_steps(row) else {
            continue;
        };
        for id in reruns {
            superseded.insert(id, row.id);
        }
        for id in refreshed {
            if rows.iter().any(|later| {
                later.id > row.id
                    && later.node_id == id
                    && matches!(
                        later.status.as_str(),
                        "succeeded" | "failed" | "approved" | "rejected"
                    )
            }) {
                superseded.insert(id, row.id);
            }
        }
    }
    superseded
}

/// Every step a correction round named (rerun or refreshed). In a recovered
/// run their reuse and skip choices and approval seeds stop applying, since
/// they run again on the corrected work.
pub fn corrected_steps(rows: &[StoredNodeResult]) -> HashSet<String> {
    rows.iter()
        .filter_map(round_steps)
        .flat_map(|(reruns, refreshed)| reruns.into_iter().chain(refreshed))
        .collect()
}

/// A correction round's marker: the steps it reruns and those it refreshes.
fn round_steps(row: &StoredNodeResult) -> Option<(Vec<String>, Vec<String>)> {
    if row.node_id != crate::feedback::ROUND_NODE || row.status != "correcting" {
        return None;
    }
    let value = serde_json::from_str::<serde_json::Value>(&row.structured_json).ok()?;
    let list = |keys: &[&str]| -> Vec<String> {
        keys.iter()
            .flat_map(|key| {
                value["feedbackRound"][*key]
                    .as_array()
                    .cloned()
                    .unwrap_or_default()
            })
            .filter_map(|id| id.as_str().map(str::to_string))
            .collect()
    };
    Some((list(&["roots", "affected"]), list(&["refreshed"])))
}

/// Every "B uses A's work" pair: graph edges, `contextRefs`, `inputRefs`,
/// `{{node.A…}}` references and ticket variables. Shared by recovery and
/// feedback corrections.
pub fn dependency_pairs(workflow: &Workflow) -> Vec<(String, String)> {
    dependency_pairs_except(workflow, &HashSet::new())
}

/// [`dependency_pairs`] without the edges in `skip` (loop-back edges, when a
/// correction must not re-arm a loop that may not go round again).
pub fn dependency_pairs_except(
    workflow: &Workflow,
    skip: &HashSet<String>,
) -> Vec<(String, String)> {
    let mut dependencies: Vec<(String, String)> = workflow
        .edges
        .iter()
        .filter(|e| !skip.contains(&e.id))
        .map(|e| (e.source.clone(), e.target.clone()))
        .collect();
    for node in &workflow.nodes {
        if let Ok(config) = serde_json::to_value(&node.config) {
            let text = config.to_string();
            for upstream in &workflow.nodes {
                if node.id != upstream.id
                    && (node.config.context_refs.contains(&upstream.id)
                        || node.config.input_refs.contains(&upstream.id)
                        || (upstream.kind == NodeKind::Ticket && text.contains("ticket."))
                        || text.contains(&format!("node.{}.", upstream.id))
                        || text.contains(&format!("node.{}\"", upstream.id))
                        || text.contains(&format!("node.{}}}}}", upstream.id)))
                {
                    dependencies.push((upstream.id.clone(), node.id.clone()));
                }
            }
        }
    }
    dependencies
}

/// Every step that uses the work of `seeds`, directly or through others
/// (the seeds themselves only when a loop leads back to them).
pub fn downstream_closure(workflow: &Workflow, seeds: &HashSet<String>) -> HashSet<String> {
    closure_over(&dependency_pairs(workflow), seeds)
}

/// Every step reached from `seeds` through `dependencies`.
pub fn closure_over(dependencies: &[(String, String)], seeds: &HashSet<String>) -> HashSet<String> {
    let mut reached: HashSet<String> = HashSet::new();
    let mut frontier: Vec<String> = seeds.iter().cloned().collect();
    while let Some(id) = frontier.pop() {
        for (source, target) in dependencies.iter() {
            if *source == id && reached.insert(target.clone()) {
                frontier.push(target.clone());
            }
        }
    }
    reached
}

pub fn invalidated_nodes(workflow: &Workflow, rows: &[StoredNodeResult]) -> HashSet<String> {
    let mut latest: HashMap<&str, &StoredNodeResult> = HashMap::new();
    for row in rows {
        if matches!(
            row.status.as_str(),
            "succeeded" | "failed" | "cancelled" | "approved" | "rejected" | "skipped"
        ) {
            latest.insert(&row.node_id, row);
        }
    }
    let mut affected: HashSet<String> = latest
        .iter()
        .filter(|(_, r)| matches!(r.status.as_str(), "failed" | "cancelled" | "rejected"))
        .map(|(id, _)| (*id).to_string())
        .collect();
    let dependencies = dependency_pairs(workflow);
    loop {
        let mut changed = false;
        for (source, target) in &dependencies {
            if affected.contains(source) {
                changed |= affected.insert(target.clone());
            }
        }
        if !changed {
            break;
        }
    }
    affected
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReportedSpend {
    pub reported_usd: f64,
    pub reported_attempts: usize,
    pub unknown_attempts: usize,
}
pub fn reported_spend(
    workflow: &Workflow,
    rows: &[StoredNodeResult],
    dry_run: bool,
) -> ReportedSpend {
    let mut result = ReportedSpend::default();
    if dry_run {
        return result;
    }
    for row in rows {
        if !workflow
            .nodes
            .iter()
            .any(|n| n.id == row.node_id && n.kind == NodeKind::Agent)
        {
            continue;
        }
        match reported_cost(&row.status, &row.structured_json) {
            Some(Some(cost)) => {
                result.reported_usd += cost;
                result.reported_attempts += 1;
            }
            Some(None) => result.unknown_attempts += 1,
            None => {}
        }
    }
    result
}

/// What an AI step's row reported: `None` when it is no finished attempt of
/// this run, `Some(None)` when it named no amount.
pub(crate) fn reported_cost(status: &str, structured_json: &str) -> Option<Option<f64>> {
    if matches!(status, "running" | "paused" | "skipped") || status == crate::questions::ANSWERED {
        return None;
    }
    let metadata: serde_json::Value = serde_json::from_str(structured_json).unwrap_or_default();
    if metadata.get("reusedFrom").is_some()
        || metadata["simulated"] == true
        || metadata["notDispatched"] == true
    {
        return None;
    }
    let cost = metadata["agentUsage"]["reported_cost_usd"].as_f64();
    Some(cost.filter(|n| n.is_finite() && *n >= 0.0))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn row(id: i64, node: &str, status: &str, metadata: serde_json::Value) -> StoredNodeResult {
        StoredNodeResult {
            id,
            run_id: "r".into(),
            node_id: node.into(),
            status: status.into(),
            exit_code: None,
            stdout: String::new(),
            stderr: String::new(),
            error: None,
            started_at: chrono::Utc::now(),
            finished_at: None,
            attempt: 1,
            duration_ms: 0,
            structured_json: metadata.to_string(),
        }
    }

    #[test]
    fn a_fixture_cannot_pose_as_the_records_of_a_step() {
        let wf = Workflow::from_json(
            &serde_json::json!({"schemaVersion":6,"id":"wf","name":"W",
            "nodes":[{"id":"start","type":"start"},
              {"id":"a","type":"command","config":{"executable":"echo"}},
              {"id":"end","type":"end"}],
            "edges":[{"id":"e1","source":"start","target":"a"},{"id":"e2","source":"a","target":"end"}]})
            .to_string(),
        )
        .expect("workflow");
        let check = |structured: serde_json::Value| {
            serde_json::from_value::<RunOptions>(serde_json::json!({"dryRun": true,
                "fixtures": {"a": [{"status": "succeeded", "structured": structured}]}}))
            .expect("options")
            .validate(&wf)
        };
        assert_eq!(check(serde_json::json!({"score": 1})), Ok(()));
        for key in ["agentUsage", "nested"] {
            let reply = check(serde_json::json!({ key: {"results": [null]} }));
            assert!(reply.is_err_and(|m| m.contains("reserved")), "{key}");
        }
    }

    #[test]
    fn recovery_never_offers_a_result_a_correction_superseded() {
        // start → a → b → end and start → d → end; a round corrected a and
        // d in parallel; a ran again, d failed before b ran again.
        let wf = Workflow::from_json(
            &serde_json::json!({"schemaVersion":6,"id":"wf","name":"W",
            "nodes":[{"id":"start","type":"start"},
              {"id":"a","type":"agent","config":{"agentProfileId":"p","prompt":"A"}},
              {"id":"b","type":"agent","config":{"agentProfileId":"p","prompt":"B"}},
              {"id":"d","type":"agent","config":{"agentProfileId":"p","prompt":"D"}},
              {"id":"end","type":"end"}],
            "edges":[{"id":"e1","source":"start","target":"a"},{"id":"e2","source":"a","target":"b"},
              {"id":"e3","source":"b","target":"end"},{"id":"e4","source":"start","target":"d"},
              {"id":"e5","source":"d","target":"end"}]})
            .to_string(),
        )
        .expect("workflow");
        let none = serde_json::json!({});
        let rows = vec![
            row(1, "start", "succeeded", none.clone()),
            row(2, "a", "succeeded", none.clone()),
            row(3, "d", "succeeded", none.clone()),
            row(4, "b", "succeeded", none.clone()),
            row(
                5,
                crate::feedback::ROUND_NODE,
                "correcting",
                serde_json::json!({"feedbackRound":{"round":1,"roots":["a","d"],"affected":["b","end"],"refreshed":[]}}),
            ),
            row(6, "a", "succeeded", none.clone()),
            row(7, "d", "failed", none),
        ];
        let run = StoredRun {
            execution: RunExecution::default(),
            id: "r".into(),
            workflow_id: "wf".into(),
            status: crate::db::RunStatus::Failed,
            started_at: chrono::Utc::now(),
            finished_at: None,
            inputs: HashMap::new(),
            not_ready: None,
        };
        let plan = recovery_plan(&run, &wf, &rows);
        let node = |id: &str| {
            plan.nodes
                .iter()
                .find(|n| n.node_id == id)
                .expect("node")
                .clone()
        };
        assert_eq!(node("a").choices[0], RecoveryChoice::Reuse);
        let b = node("b");
        assert!(!b.choices.contains(&RecoveryChoice::Reuse), "{b:?}");
        assert_eq!(b.previous_status, None);
    }
}
