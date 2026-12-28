//! A step that runs another workflow, once or for each item of a list (v1.1.0).
//!
//! Each run of the other workflow is an ordinary run in the same tables, with
//! its own steps, limits, approvals and questions. It is linked to the result
//! row of the step that started it, one run for one item: a unique index makes
//! sure that no item can start twice. The step goes through its items one after
//! another and gives control back to the engine between them, so the parent's
//! limits, feedback and cancellation count there as for any other step.
//!
//! A run that waits for the person holds the run that started it. That one
//! pauses with [`ChildPause`] once nothing else in it can run, and goes on by
//! itself ([`Engine::resume_waiting_parents`]) when the person has decided.
//!
//! The definitions of all workflows below a run are stored when it starts, so
//! an edit or an approval given meanwhile never changes what later items do.
//!
//! [`check`] and [`list_items`] are mirrored in `src/lib/nested.ts`;
//! `src/test/nested-parity.json` pins both to the same answers.

use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::Duration;

use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};

use crate::db::{DbResult, NewNodeResult, RunStatus, SqliteDb, StoredNodeResult, StoredRun};
use crate::earlier::{did_something, history, way_of, works_on_new_results, Way};
use crate::engine::trial::{answered_below, asked_below, AI, MIXED};
use crate::engine::{Engine, EngineError, WORKSPACE_BUSY};
use crate::ownership::Process;
use crate::run_controls::{self, FixtureResult, ResolvedLimits, RunExecution, RunOptions};
use crate::workflow::{
    validate_workflow, ConditionOp, ItemFailure, Node, NodeKind, ValidationIssue,
    ValidationSeverity, Workflow,
};

/// Workflows below the first one: A runs B, B runs C, C runs D.
pub const MAX_DEPTH: usize = 3;
/// Items one step goes through.
pub const MAX_ITEMS: usize = 50;
/// Runs one run can start, with the runs that those start.
pub const MAX_RUNS: usize = 200;
/// How often a step looks at a run that something else continues, or for a
/// workspace folder that is in use.
const POLL: Duration = Duration::from_millis(250);
/// Polls between two looks for processes that stopped: five seconds.
const CHECK_OWNERS_EVERY: u32 = if cfg!(test) { 2 } else { 20 };
/// The step's result stays below what the engine keeps of any output.
const MAX_OUTPUT_CHARS: usize = 190_000;
/// How much of an item its run keeps as a name.
const MAX_LABEL_CHARS: usize = 120;

/// What only the other workflows can tell, on top of
/// [`crate::workflow::VALIDATION_CODES`].
pub const CODES: &[&str] = &[
    "nested-workflow-missing",
    "nested-workflow-loop",
    "nested-workflow-depth",
    "nested-workflow-invalid",
    "nested-input-missing",
    "nested-input-unknown",
];

/// The step a run was started by.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Origin {
    pub parent_run_id: String,
    pub node_id: String,
    /// The step's result row: one visit of the step.
    pub result_id: i64,
    /// 0-based place in the list.
    pub index: u32,
    pub total: u32,
    /// The start of the item's text; absent when the step has no list.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub item: Option<String>,
    /// Inputs that hold a text somebody else wrote, such as a mail that
    /// started the run above (v1.2.0).
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub outside: BTreeMap<String, crate::outside::Outside>,
    /// Inputs that a step made up, such as the answer of an AI. They are not
    /// the person's own choice (v1.2.0).
    #[serde(default, skip_serializing_if = "BTreeSet::is_empty")]
    pub made: BTreeSet<String>,
    /// Inputs with words of a mail, or with what a mail chose. They prove no
    /// promise to its sender (`theirs.rs`, v1.2.0).
    #[serde(default, skip_serializing_if = "BTreeSet::is_empty")]
    pub theirs: BTreeSet<String>,
}

/// Why a run waits: a run it started waits for the person.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChildPause {
    pub run_id: String,
    pub since: String,
}

/// One item (or the only run) of a step, in its row's metadata.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ItemResult {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub run_id: Option<String>,
    /// `running`, `paused`, `succeeded` or `failed`.
    pub status: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub output: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
    /// Kept from the run this one recovers; nothing ran again.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub reused: bool,
    /// Its answer is that of a step which a rehearsal only showed.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub unknown: bool,
    /// How many steps of its run a rehearsal only showed.
    #[serde(default, skip_serializing_if = "none_held")]
    pub held_back: u32,
    /// The person chose there that nothing goes on.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub stopped: bool,
}

fn none_held(count: &u32) -> bool {
    *count == 0
}

impl ItemResult {
    fn new(run_id: Option<String>, status: &str) -> Self {
        Self {
            run_id,
            status: status.into(),
            output: String::new(),
            error: None,
            reused: false,
            unknown: false,
            held_back: 0,
            stopped: false,
        }
    }

    fn active(&self) -> bool {
        matches!(self.status.as_str(), "running" | "paused")
    }
}

/// Where a step is, kept as `nested` in its row's metadata.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Progress {
    pub workflow_id: String,
    pub workflow_name: String,
    /// The list as it was when the step started; absent without one.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub items: Option<Vec<String>>,
    #[serde(default)]
    pub on_item_failure: ItemFailure,
    #[serde(default)]
    pub results: Vec<ItemResult>,
}

impl Progress {
    fn total(&self) -> usize {
        self.items.as_ref().map_or(1, Vec::len)
    }

    /// The last item, when its run has not ended yet.
    fn active(&self) -> Option<&ItemResult> {
        self.results.last().filter(|item| item.active())
    }

    /// Whether the person stopped the run of the last item, so that nothing goes
    /// on: no item after it, and no step after this one.
    fn stopped(&self) -> bool {
        self.results.last().is_some_and(|item| item.stopped)
    }

    /// Whether the items after a failed one do not start.
    fn ends_early(&self) -> bool {
        let failed = self.results.last().map(|item| item.status.as_str()) == Some("failed");
        self.stopped() || (failed && self.on_item_failure == ItemFailure::Stop)
    }

    fn failed(&self) -> usize {
        let failed = self.results.iter().filter(|item| item.status == "failed");
        failed.count()
    }
}

pub fn progress_of(row: &StoredNodeResult) -> Option<Progress> {
    let value: serde_json::Value = serde_json::from_str(&row.structured_json).ok()?;
    serde_json::from_value(value.get("nested")?.clone()).ok()
}

/// The steps of a workflow that run another one, with its id (may be blank).
pub fn steps(workflow: &Workflow) -> impl Iterator<Item = (&Node, &str)> {
    let nodes = workflow.nodes.iter();
    nodes.filter_map(|node| target(node).map(|id| (node, id)))
}

/// The id of the workflow a step runs (may be blank), when it runs one.
pub(crate) fn target(node: &Node) -> Option<&str> {
    (node.kind == NodeKind::Workflow)
        .then(|| node.config.workflow_id.as_deref().unwrap_or("").trim())
}

// -- The workflows below a workflow -----------------------------------------

/// Every workflow below one, by id.
pub type Tree = BTreeMap<String, Workflow>;

fn issue(code: &str, message: String, node: &Node) -> ValidationIssue {
    debug_assert!(CODES.contains(&code), "unlisted code {code}");
    ValidationIssue {
        code: code.to_string(),
        message,
        severity: ValidationSeverity::Error,
        node_id: Some(node.id.clone()),
        edge_id: None,
    }
}

/// Load what `workflow` runs, directly or through others. A workflow that is
/// not there is left out.
pub(crate) fn load(workflow: &Workflow, lookup: &dyn Fn(&str) -> Option<Workflow>) -> Tree {
    let mut tree = Tree::new();
    let mut missing = BTreeSet::new();
    let mut open: Vec<String> = steps(workflow).map(|(_, id)| id.to_string()).collect();
    while let Some(id) = open.pop() {
        if id.is_empty() || id == workflow.id || tree.contains_key(&id) || missing.contains(&id) {
            continue;
        }
        match lookup(&id) {
            Some(found) => {
                open.extend(steps(&found).map(|(_, id)| id.to_string()));
                tree.insert(id, found);
            }
            None => {
                missing.insert(id);
            }
        }
    }
    tree
}

/// Levels from `id` down, counting itself; `Err` with the workflow that comes
/// back to one above it.
fn levels(
    id: &str,
    first: &Workflow,
    tree: &Tree,
    above: &mut Vec<String>,
    known: &mut HashMap<String, usize>,
) -> Result<usize, String> {
    if id == first.id || above.iter().any(|parent| parent == id) {
        return Err(above.last().cloned().unwrap_or_default());
    }
    if let Some(levels) = known.get(id) {
        return Ok(*levels);
    }
    let Some(workflow) = tree.get(id) else {
        return Ok(0);
    };
    above.push(id.to_string());
    let mut below = 0;
    for (_, next) in steps(workflow) {
        below = below.max(levels(next, first, tree, above, known)?);
    }
    above.pop();
    known.insert(id.to_string(), below + 1);
    Ok(below + 1)
}

/// What the values of a step leave open or name wrongly for `target`.
fn input_issues(node: &Node, target: &Workflow) -> Vec<ValidationIssue> {
    let values = node.config.workflow_inputs.as_ref();
    let value = |name: &str| values.and_then(|v| v.get(name)).map_or("", |v| v.trim());
    let mut issues = Vec::new();
    for input in &target.inputs {
        let has_default = input
            .default
            .as_deref()
            .is_some_and(|default| !default.trim().is_empty());
        if input.required && !has_default && value(&input.name).is_empty() {
            issues.push(issue(
                "nested-input-missing",
                format!("'{}' needs a value for '{}'.", target.name, input.name),
                node,
            ));
        }
    }
    for name in values.into_iter().flat_map(BTreeMap::keys) {
        if !value(name).is_empty() && !target.inputs.iter().any(|input| input.name == *name) {
            issues.push(issue(
                "nested-input-unknown",
                format!(
                    "'{}' has no input '{name}'. Remove this value.",
                    target.name
                ),
                node,
            ));
        }
    }
    issues
}

/// Why a workflow below cannot run, or `None` when it and those below it can.
fn not_ready(workflow: &Workflow, tree: &Tree, seen: &mut HashSet<String>) -> Option<String> {
    if !seen.insert(workflow.id.clone()) {
        return None;
    }
    let own = validate_workflow(workflow)
        .into_iter()
        .find(|issue| issue.severity == ValidationSeverity::Error)
        .map(|issue| crate::workflow::issue_line(workflow, &issue));
    let problem = own.or_else(|| {
        steps(workflow).find_map(|(node, id)| match tree.get(id) {
            None => Some("A step runs a workflow that is not there.".to_string()),
            Some(target) => input_issues(node, target)
                .into_iter()
                .next()
                .map(|issue| issue.message),
        })
    });
    if let Some(problem) = problem {
        return Some(format!(
            "'{}' is not ready to run: {problem}",
            workflow.name
        ));
    }
    steps(workflow).find_map(|(_, id)| not_ready(tree.get(id)?, tree, seen))
}

/// Check the steps that run other workflows, with those workflows at hand, and
/// return them. Blank steps and a step that names its own workflow are left to
/// [`validate_workflow`].
pub fn check(
    workflow: &Workflow,
    lookup: &dyn Fn(&str) -> Option<Workflow>,
) -> (Tree, Vec<ValidationIssue>) {
    let tree = load(workflow, lookup);
    let mut issues = Vec::new();
    for (node, id) in steps(workflow) {
        if id.is_empty() || id == workflow.id {
            continue;
        }
        let Some(target) = tree.get(id) else {
            issues.push(issue(
                "nested-workflow-missing",
                match crate::project_files::file_beside(id) {
                    Some(file) => format!(
                        "This step runs {file}. Open that file from the project folder too, or choose another workflow."
                    ),
                    None => {
                        "The workflow this step runs is not there any more. Choose another one."
                            .to_string()
                    }
                },
                node,
            ));
            continue;
        };
        match levels(id, workflow, &tree, &mut Vec::new(), &mut HashMap::new()) {
            Err(last) => {
                let last = tree.get(&last).map_or(target, |workflow| workflow);
                issues.push(issue(
                    "nested-workflow-loop",
                    format!(
                        "This would never end: '{}' runs a workflow that it was started by.",
                        last.name
                    ),
                    node,
                ));
                continue;
            }
            Ok(levels) if levels > MAX_DEPTH => {
                issues.push(issue(
                    "nested-workflow-depth",
                    format!(
                        "'{}' runs workflows that run workflows, {levels} levels deep. At most {MAX_DEPTH} are allowed.",
                        target.name
                    ),
                    node,
                ));
                continue;
            }
            Ok(_) => {}
        }
        issues.extend(input_issues(node, target));
        if let Some(message) = not_ready(target, &tree, &mut HashSet::new()) {
            issues.push(issue("nested-workflow-invalid", message, node));
        }
    }
    (tree, issues)
}

/// [`check`] against the saved workflows.
pub fn check_saved(db: &SqliteDb, workflow: &Workflow) -> (Tree, Vec<ValidationIssue>) {
    if steps(workflow).next().is_none() {
        return (Tree::new(), Vec::new());
    }
    check(workflow, &|id| saved(db, workflow, id))
}

/// A workflow that a step below `first` runs. One from a file that is only run
/// counts for a run of such a file, and for no other.
fn saved(db: &SqliteDb, first: &Workflow, id: &str) -> Option<Workflow> {
    let stored = db.get_workflow(id).ok().flatten();
    stored.map(|stored| stored.definition).or_else(|| {
        crate::project_files::is_from_file(first)
            .then(|| db.file_workflow(id).ok().flatten())
            .flatten()
    })
}

/// The steps whose workflow, or one that it runs, is not the one it was.
pub(crate) fn changed_below(workflow: &Workflow, then: &Tree, now: &Tree) -> Vec<String> {
    let mut other: HashSet<&str> = now
        .iter()
        .filter(|(id, now)| {
            then.get(*id)
                .is_none_or(|then| crate::engine::is_different(then, now))
        })
        .map(|(id, _)| id.as_str())
        .collect();
    loop {
        let runs_one = |w: &Workflow| steps(w).any(|(_, id)| other.contains(id));
        let more: Vec<&str> = now
            .iter()
            .filter(|(id, w)| !other.contains(id.as_str()) && runs_one(w))
            .map(|(id, _)| id.as_str())
            .collect();
        if more.is_empty() {
            break;
        }
        other.extend(more);
    }
    steps(workflow)
        .filter(|(_, id)| other.contains(id))
        .map(|(node, _)| node.id.clone())
        .collect()
}

/// Every saved workflow below this one.
pub fn below(db: &SqliteDb, workflow: &Workflow) -> Tree {
    load(workflow, &|id| saved(db, workflow, id))
}

/// The workflows that this one can run, from those that a run kept.
pub(crate) fn reached(workflow: &Workflow, kept: &Tree) -> Tree {
    load(workflow, &|id| kept.get(id).cloned())
}

/// Why this workflow cannot be saved: it would run itself through others, or
/// too many of them. Everything else can be finished later.
pub fn save_problem(db: &SqliteDb, workflow: &Workflow) -> Option<String> {
    if steps(workflow).any(|(_, id)| !id.is_empty() && id == workflow.id) {
        return Some("A workflow cannot run itself.".to_string());
    }
    let (_, issues) = check_saved(db, workflow);
    issues
        .into_iter()
        .find(|issue| {
            matches!(
                issue.code.as_str(),
                "nested-workflow-loop" | "nested-workflow-depth"
            )
        })
        .map(|issue| issue.message)
}

/// Runs that work now, in the app or in a terminal. One with the runs that its
/// steps started counts once.
pub fn running_runs(db: &SqliteDb) -> DbResult<usize> {
    let mut runs = db.list_active_runs()?;
    runs.retain(|run| run.status == RunStatus::Running);
    let first = runs.iter().filter(|run| run.execution.nested.is_none());
    Ok(first.count().max(usize::from(!runs.is_empty())))
}

/// What this computer lacks to run the workflows below, one message each.
///
/// A rehearsal needs nothing for the steps it only shows.
pub(crate) fn unavailable(
    db: &SqliteDb,
    tree: &Tree,
    chosen: &HashMap<String, crate::private_mode::Privacy>,
    rehearsal: bool,
) -> DbResult<Vec<String>> {
    let mut messages = Vec::new();
    for workflow in tree.values() {
        let mut say = |problem: String| messages.push(format!("'{}': {problem}", workflow.name));
        let only_shown = if rehearsal {
            crate::rehearsal::plan(workflow, |id| {
                db.get_effective_agent_profile(id).ok().flatten()
            })
        } else {
            HashMap::new()
        };
        for node in &workflow.nodes {
            let config = &node.config;
            if only_shown.contains_key(&node.id) {
                continue;
            }
            match node.kind {
                NodeKind::Agent => {
                    let id = config.agent_profile_id.as_deref().unwrap_or("");
                    match db.get_effective_agent_profile(id)? {
                        None => say(format!("The AI '{id}' is not there any more.")),
                        // Its second choice does the step then.
                        Some(profile)
                            if chosen.get(&workflow.id).is_some_and(|privacy| {
                                crate::no_answer::replaced(db, node, &profile, privacy).is_some()
                            }) => {}
                        Some(profile) => {
                            let program = profile.effective_executable();
                            if !crate::engine::is_executable_available(&program) {
                                say(format!(
                                    "The AI '{}' needs '{program}', which was not found.",
                                    profile.name
                                ));
                            } else if let Some(problem) = crate::tools::wrong_program(&program) {
                                say(format!("The AI '{}': {problem}", profile.name));
                            } else if let Some(problem) = crate::direct::missing(db, &profile) {
                                say(problem);
                            }
                        }
                    }
                    for (_, problem) in crate::second_opinion::missing(db, node)? {
                        say(problem);
                    }
                }
                NodeKind::Mcp | NodeKind::Ticket => {
                    let id = config.mcp_server_id.as_deref().unwrap_or("");
                    match db.get_mcp_server(id)? {
                        None => say(format!("Unknown MCP server '{id}'.")),
                        Some(server) if !server.enabled => {
                            say(format!("MCP server '{}' is disabled.", server.name));
                        }
                        Some(_) => {}
                    }
                }
                NodeKind::Http | NodeKind::Message => {
                    if let Some((_, problem)) = crate::engine::missing_setup(db, node) {
                        say(problem);
                    }
                }
                _ => {}
            }
        }
    }
    messages.dedup();
    Ok(messages)
}

// -- The list ----------------------------------------------------------------

pub(crate) fn json_items(text: &str) -> Option<Vec<String>> {
    let serde_json::Value::Array(values) = serde_json::from_str(text).ok()? else {
        return None;
    };
    let items = values.into_iter().map(|value| match value {
        serde_json::Value::String(text) => text,
        other => other.to_string(),
    });
    Some(items.collect())
}

/// The insides of the text's ``` blocks.
fn code_blocks(text: &str) -> Vec<String> {
    let mut blocks = Vec::new();
    let mut open: Option<Vec<&str>> = None;
    for line in text.lines() {
        if line.trim_start().starts_with("```") {
            match open.take() {
                Some(lines) => blocks.push(lines.join("\n")),
                None => open = Some(Vec::new()),
            }
        } else if let Some(lines) = open.as_mut() {
            lines.push(line);
        }
    }
    blocks
}

/// The items of a list: a JSON list, alone or in a code block (the last one
/// counts, as AI steps put it at the end), or else one item for each line.
pub fn list_items(text: &str) -> Result<Vec<String>, String> {
    let text = text.trim();
    let blocks = code_blocks(text);
    let json = json_items(text).or_else(|| blocks.iter().rev().find_map(|b| json_items(b.trim())));
    let items = match json {
        Some(items) => items,
        None => {
            // A text that is one code block is read without its marks.
            let whole = text.starts_with("```") && text.ends_with("```") && blocks.len() == 1;
            let text = match blocks.first() {
                Some(block) if whole => block.trim(),
                _ => text,
            };
            if text.starts_with('[') && text.ends_with(']') {
                return Err("The list starts like a JSON list but cannot be read as one.".into());
            }
            if serde_json::from_str::<serde_json::Value>(text).is_ok_and(|v| v.is_object()) {
                return Err(
                    "The list is a single JSON object. Give a JSON list, or one item for each line."
                        .into(),
                );
            }
            let lines = text.lines().map(str::trim).map(|line| {
                let bullet = ["- ", "* ", "• "].iter().find_map(|b| line.strip_prefix(b));
                bullet.unwrap_or(line).trim()
            });
            lines
                .filter(|line| !line.is_empty())
                .map(String::from)
                .collect()
        }
    };
    if items.len() > MAX_ITEMS {
        return Err(format!(
            "The list has {} items. A step goes through at most {MAX_ITEMS}.",
            items.len()
        ));
    }
    Ok(items)
}

fn shortened(text: &str, max: usize) -> String {
    match text.char_indices().nth(max) {
        Some((end, _)) => format!("{}…", &text[..end]),
        None => text.to_string(),
    }
}

// -- What a run gives back ---------------------------------------------------

/// The steps an End step follows, looking past conditions and approvals.
/// Mirrored by `reportResult` in `src/lib/run-report.ts`.
pub fn final_steps(workflow: &Workflow) -> HashSet<&str> {
    let kinds: HashMap<&str, NodeKind> = workflow
        .nodes
        .iter()
        .map(|node| (node.id.as_str(), node.kind))
        .collect();
    let ends = workflow.nodes.iter().filter(|n| n.kind == NodeKind::End);
    let mut queue: Vec<&str> = ends.map(|n| n.id.as_str()).collect();
    let mut seen = HashSet::new();
    let mut finals = HashSet::new();
    while let Some(target) = queue.pop() {
        if !seen.insert(target) {
            continue;
        }
        for edge in workflow.edges.iter().filter(|edge| edge.target == target) {
            match kinds.get(edge.source.as_str()) {
                Some(kind) if routing(*kind) => queue.push(&edge.source),
                Some(_) => {
                    finals.insert(edge.source.as_str());
                }
                None => {}
            }
        }
    }
    finals
}

/// Kinds whose output is a decision, never a result.
fn routing(kind: NodeKind) -> bool {
    matches!(
        kind,
        NodeKind::Start | NodeKind::Condition | NodeKind::Approval | NodeKind::End
    )
}

/// The text a finished run gives to the step that started it: what Runs shows
/// as its report. That is the last step that leads to an End, else the last AI
/// reply, else the last output.
pub fn result_text(workflow: &Workflow, rows: &[StoredNodeResult]) -> String {
    text_of(result_row(workflow, rows))
}

fn text_of(row: Option<&StoredNodeResult>) -> String {
    row.map(|row| row.stdout.trim().to_string())
        .unwrap_or_default()
}

fn result_row<'a>(
    workflow: &Workflow,
    rows: &'a [StoredNodeResult],
) -> Option<&'a StoredNodeResult> {
    let finals = final_steps(workflow);
    let kinds: HashMap<&str, NodeKind> = workflow
        .nodes
        .iter()
        .map(|node| (node.id.as_str(), node.kind))
        .collect();
    let printed: Vec<(&StoredNodeResult, NodeKind)> = rows
        .iter()
        .rev()
        .filter(|row| row.status == "succeeded" && !row.stdout.trim().is_empty())
        .filter_map(|row| Some((row, *kinds.get(row.node_id.as_str())?)))
        .filter(|(_, kind)| !routing(*kind))
        .collect();
    let row = printed
        .iter()
        .find(|(row, _)| finals.contains(row.node_id.as_str()))
        .or_else(|| printed.iter().find(|(_, kind)| *kind == NodeKind::Agent))
        .or(printed.first());
    row.map(|(row, _)| *row)
}

/// The result that a strict PASS or FAIL condition reads: what the last step
/// before an End printed, also when that is nothing. An earlier reply is not
/// the answer of a run whose last step gave none.
fn strict_row<'a>(
    workflow: &Workflow,
    rows: &'a [StoredNodeResult],
) -> Option<&'a StoredNodeResult> {
    let finals = final_steps(workflow);
    if finals.is_empty() {
        return result_row(workflow, rows);
    }
    rows.iter()
        .rfind(|row| row.status == "succeeded" && finals.contains(row.node_id.as_str()))
}

/// Take what a run that succeeded gives to the step that started it.
fn take_result(
    db: &SqliteDb,
    workflow: &Workflow,
    run: &StoredRun,
    into: &mut ItemResult,
) -> DbResult<()> {
    let rows = db.list_node_results(&run.id)?;
    let strict = match &run.execution.nested {
        Some(origin) => decides(db, origin)?,
        None => false,
    };
    let row = if strict {
        strict_row(workflow, &rows)
    } else {
        result_row(workflow, &rows)
    };
    into.output = text_of(row);
    into.unknown = row.is_some_and(crate::rehearsal::has_no_answer);
    into.held_back = crate::rehearsal::held_back(&rows);
    Ok(())
}

/// Why a run failed, from its last failed step.
pub(crate) fn failure_text(rows: &[StoredNodeResult]) -> Option<String> {
    let error = |row: &StoredNodeResult| {
        let error = crate::second_opinion::error_to_pass_on(row);
        error.filter(|e| !e.trim().is_empty()).map(str::to_string)
    };
    let failed = || {
        rows.iter()
            .rev()
            .filter(|row| matches!(row.status.as_str(), "failed" | "rejected"))
    };
    failed()
        .filter(|row| row.node_id != "run")
        .find_map(error)
        .or_else(|| failed().find_map(error))
        .map(|text| shortened(text.trim(), 600))
}

/// Results in the order of the list, for later steps: a JSON list with the
/// item, its status and its output or error.
fn list_output(progress: &Progress) -> String {
    let items = progress.items.as_deref().unwrap_or_default();
    let mut cap = MAX_OUTPUT_CHARS;
    loop {
        let entries: Vec<serde_json::Value> = progress
            .results
            .iter()
            .enumerate()
            .map(|(index, result)| {
                let mut entry = serde_json::json!({
                    "item": items.get(index).map(|item| shortened(item, cap)),
                    "status": result.status,
                });
                match &result.error {
                    Some(error) => entry["error"] = serde_json::json!(error),
                    None => entry["output"] = serde_json::json!(shortened(&result.output, cap)),
                }
                entry
            })
            .collect();
        let text = serde_json::Value::Array(entries).to_string();
        if cap < 100 || text.chars().count() <= MAX_OUTPUT_CHARS {
            return text;
        }
        cap /= 2;
    }
}

// -- Limits and what the engine looks at between steps -----------------------

const BELOW: &str = "WITH RECURSIVE below(id) AS (
    SELECT id FROM runs WHERE parent_run_id = ?1
    UNION ALL SELECT r.id FROM runs r JOIN below ON r.parent_run_id = below.id)";

/// What the runs below a run reported so far, in USD.
fn spent_below(conn: &Connection, run_id: &str) -> rusqlite::Result<f64> {
    let mut stmt = conn.prepare_cached(&format!(
        "{BELOW} SELECT n.status, n.structured_json FROM node_results n
         JOIN below ON n.run_id = below.id
         WHERE n.structured_json LIKE '%\"reported_cost_usd\"%'"
    ))?;
    let mut rows = stmt.query([run_id])?;
    let mut total = 0.0;
    while let Some(row) = rows.next()? {
        let (status, metadata): (String, String) = (row.get(0)?, row.get(1)?);
        total += run_controls::reported_cost(&status, &metadata)
            .flatten()
            .unwrap_or(0.0);
    }
    Ok(total)
}

/// AI attempts of the runs a run started. Each of those counts its own the
/// same way, so all levels are in.
pub(crate) fn attempts_below(conn: &Connection, run_id: &str) -> rusqlite::Result<u32> {
    conn.query_row(
        "SELECT COALESCE(SUM(json_extract(execution_json, '$.consumedAgentAttempts')), 0)
         FROM runs WHERE parent_run_id = ?1",
        [run_id],
        |row| row.get(0),
    )
}

/// The steps that run other workflows, as the engine sees them on one tick.
#[derive(Debug, Default)]
pub(crate) struct Tick {
    /// Spent and used by the runs below: they count for this run too.
    pub spent_usd: f64,
    pub attempts: u32,
    /// Steps in the middle of a visit, also between two items: no other step
    /// that runs workflows starts before they are done.
    pub open: HashSet<String>,
    /// Steps with a run that has not ended for them yet: going on with one
    /// starts nothing new, so no limit holds it back.
    pub collecting: HashSet<String>,
    /// Steps whose run waits for the person.
    pub held: HashSet<String>,
    /// The limits as they are now: a person who lets a run below go on past
    /// its limit also raises these ([`raised_above`]).
    pub limits: Option<ResolvedLimits>,
}

impl Tick {
    pub fn read(
        db: &SqliteDb,
        workflow: &Workflow,
        run_id: &str,
        rows: &[StoredNodeResult],
    ) -> DbResult<Self> {
        let mut tick = Self::default();
        if steps(workflow).next().is_none() {
            return Ok(tick);
        }
        for (node, _) in steps(workflow) {
            let Some(progress) = open_row(rows, &node.id).and_then(progress_of) else {
                continue;
            };
            tick.open.insert(node.id.clone());
            let Some(child) = progress.active().and_then(|item| item.run_id.clone()) else {
                continue;
            };
            tick.collecting.insert(node.id.clone());
            if db.run_status(&child)? == Some(RunStatus::Paused) {
                tick.held.insert(node.id.clone());
            }
        }
        let conn = db.connection()?;
        tick.spent_usd = spent_below(&conn, run_id)?;
        tick.attempts = attempts_below(&conn, run_id)?;
        let limits: Option<String> = conn.query_row(
            "SELECT json_extract(execution_json, '$.resolvedLimits') FROM runs WHERE id = ?1",
            [run_id],
            |row| row.get(0),
        )?;
        tick.limits = limits.map(|json| serde_json::from_str(&json)).transpose()?;
        Ok(tick)
    }
}

/// Steps that can use AI in the workflows they run.
pub(crate) fn steps_with_ai(
    db: &SqliteDb,
    workflow: &Workflow,
    run_id: &str,
) -> DbResult<HashSet<String>> {
    let mut with_ai = HashSet::new();
    for (node, id) in steps(workflow) {
        let mut open = vec![id.to_string()];
        let mut seen = HashSet::new();
        while let Some(id) = open.pop() {
            if !seen.insert(id.clone()) {
                continue;
            }
            let Some(target) = db.nested_definition(run_id, &id)? else {
                continue;
            };
            if target.nodes.iter().any(|n| n.kind == NodeKind::Agent) {
                with_ai.insert(node.id.clone());
                break;
            }
            open.extend(steps(&target).map(|(_, id)| id.to_string()));
        }
    }
    Ok(with_ai)
}

fn smaller<T: PartialOrd + Copy>(own: Option<T>, left: Option<T>) -> Option<T> {
    match (own, left) {
        (Some(own), Some(left)) if left < own => Some(left),
        (own, left) => own.or(left),
    }
}

/// AI attempts and USD that count for a run: its own and those below it.
fn used(db: &SqliteDb, run: &StoredRun) -> DbResult<(u32, f64)> {
    let workflow = db.get_run_workflow(&run.id)?;
    let rows = db.list_node_results(&run.id)?;
    let (attempts, spent) = {
        let conn = db.connection()?;
        (
            attempts_below(&conn, &run.id)?,
            spent_below(&conn, &run.id)?,
        )
    };
    Ok(workflow.map_or((attempts, spent), |workflow| {
        (
            attempts + run_controls::count_agent_attempts(&workflow, &rows),
            spent + run_controls::reported_spend(&workflow, &rows, false).reported_usd,
        )
    }))
}

/// What a person gives a run that waits at a limit: how much more it may use,
/// or `None` for no limit any more.
#[derive(Debug, Clone, Copy)]
pub(crate) enum More {
    Attempts(Option<u32>),
    Usd(Option<f64>),
}

/// The runs above a run count what it uses. Those with too little left for
/// `more` get as much with it, as the person was told; the list says what to
/// write. A run without a limit cannot be below one that has one.
pub(crate) fn raised_above(
    db: &SqliteDb,
    run_id: &str,
    more: More,
) -> DbResult<Vec<(String, &'static str, serde_json::Value)>> {
    let mut raised = Vec::new();
    let mut origin = db.get_run(run_id)?.and_then(|run| run.execution.nested);
    while let Some(from) = origin {
        let Some(run) = db.get_run(&from.parent_run_id)? else {
            break;
        };
        let limits = &run.execution.resolved_limits;
        let limited = match more {
            More::Attempts(_) => limits.max_agent_attempts.is_some(),
            More::Usd(_) => limits.spend_limit_usd.is_some(),
        };
        if limited {
            let (attempts, spent) = used(db, &run)?;
            match more {
                More::Attempts(Some(more)) => {
                    let needed =
                        (attempts.saturating_add(more)).min(run_controls::MAX_ATTEMPTS_LIMIT);
                    if limits
                        .max_agent_attempts
                        .is_some_and(|limit| limit < needed)
                    {
                        raised.push((run.id, "maxAgentAttempts", serde_json::json!(needed)));
                    }
                }
                More::Usd(Some(more)) => {
                    if limits
                        .spend_limit_usd
                        .is_some_and(|limit| limit < spent + more)
                    {
                        raised.push((run.id, "spendLimitUsd", serde_json::json!(spent + more)));
                    }
                }
                More::Attempts(None) | More::Usd(None) => {
                    return Err(crate::db::DbError::Io(LIMITED_ABOVE.into()));
                }
            }
        }
        origin = run.execution.nested;
    }
    Ok(raised)
}

/// Same text as in `src/lib/mock-nested.ts`.
pub(crate) const LIMITED_ABOVE: &str =
    "The run that started this one has a limit, so this one needs a number too.";

pub(crate) fn raise(
    conn: &Connection,
    raised: &[(String, &'static str, serde_json::Value)],
) -> rusqlite::Result<()> {
    for (id, limit, value) in raised {
        conn.execute(
            "UPDATE runs SET execution_json = json_set(execution_json,
               '$.resolvedLimits.' || ?2, json(?3), '$.options.' || ?2, json(?3))
             WHERE id = ?1",
            params![id, limit, value.to_string()],
        )?;
    }
    Ok(())
}

/// The limits of a run started by `parent`: its own saved ones, and never more
/// than the parent has left. Both limits count what already ran below.
fn child_limits(db: &SqliteDb, parent: &StoredRun, target: &Workflow) -> DbResult<ResolvedLimits> {
    let own = run_controls::resolve_limits(target.limits.as_ref(), &RunOptions::default());
    let limits = &parent.execution.resolved_limits;
    if parent.execution.options.dry_run {
        return Ok(own);
    }
    let (used, spent) = used(db, parent)?;
    let attempts_left = limits.max_agent_attempts.map(|n| n.saturating_sub(used));
    let usd_left = limits.spend_limit_usd.map(|usd| (usd - spent).max(0.0));
    Ok(ResolvedLimits {
        max_agent_attempts: smaller(own.max_agent_attempts, attempts_left),
        spend_limit_usd: smaller(own.spend_limit_usd, usd_left),
        max_tool_calls: smaller(own.max_tool_calls, limits.max_tool_calls),
        max_subagents: smaller(own.max_subagents, limits.max_subagents),
        max_correction_rounds: own.max_correction_rounds,
    })
}

/// The steps whose reply a strict condition of the workflow reads.
fn strict_sources(workflow: &Workflow) -> HashSet<&str> {
    let conditions = workflow
        .nodes
        .iter()
        .filter_map(|n| n.config.condition.as_ref());
    conditions
        .flat_map(|condition| &condition.clauses)
        .filter(|clause| clause.op == ConditionOp::VerdictIs)
        .filter_map(|clause| clause.left.trim().strip_prefix("node."))
        .map(|source| source.strip_suffix(".output").unwrap_or(source))
        .collect()
}

/// Whether a strict condition above reads this run's result, so that result
/// has to be exactly PASS or FAIL. A run can also pass on the result of a run
/// it started.
pub(crate) fn decides(db: &SqliteDb, origin: &Origin) -> DbResult<bool> {
    // The result of a list is never one word.
    if origin.item.is_some() {
        return Ok(false);
    }
    let Some(workflow) = db.get_run_workflow(&origin.parent_run_id)? else {
        return Ok(false);
    };
    if strict_sources(&workflow).contains(origin.node_id.as_str()) {
        return Ok(true);
    }
    if !final_steps(&workflow).contains(origin.node_id.as_str()) {
        return Ok(false);
    }
    let parent = db.get_run(&origin.parent_run_id)?;
    match parent.and_then(|run| run.execution.nested) {
        Some(above) => decides(db, &above),
        None => Ok(false),
    }
}

/// A dry run goes through the other workflow too. Its steps succeed with a
/// made-up result and its approvals are given, so nothing real starts and
/// nothing waits. A step that a strict condition reads replies PASS, and so do
/// the last steps when `decides`.
fn simulated(workflow: &Workflow, decides: bool) -> HashMap<String, Vec<FixtureResult>> {
    let mut strict = strict_sources(workflow);
    if decides {
        strict.extend(final_steps(workflow));
    }
    let nodes = workflow.nodes.iter().filter(|node| {
        node.kind == NodeKind::Approval
            || (run_controls::effectful(node.kind) && node.kind != NodeKind::Workflow)
    });
    nodes
        .map(|node| {
            let approval = node.kind == NodeKind::Approval;
            let label = node.label.as_deref().unwrap_or(&node.id);
            let result = FixtureResult {
                status: if approval { "approved" } else { "succeeded" }.into(),
                stdout: if approval {
                    String::new()
                } else if strict.contains(node.id.as_str()) {
                    "PASS".into()
                } else {
                    format!("Simulated result of '{label}'.")
                },
                stderr: String::new(),
                exit_code: None,
                structured: serde_json::Value::Null,
            };
            let visits = node.config.max_visits.unwrap_or(1).clamp(1, 100) as usize;
            (node.id.clone(), vec![result; visits])
        })
        .collect()
}

// -- Storage -----------------------------------------------------------------

/// The step's row while its visit is not over.
fn open_row<'a>(rows: &'a [StoredNodeResult], node_id: &str) -> Option<&'a StoredNodeResult> {
    let last = rows.iter().rev().find(|row| row.node_id == node_id);
    last.filter(|row| row.status == "running")
}

impl SqliteDb {
    pub fn run_status(&self, id: &str) -> DbResult<Option<RunStatus>> {
        let status: Option<String> = self
            .connection()?
            .query_row("SELECT status FROM runs WHERE id = ?1", [id], |row| {
                row.get(0)
            })
            .optional()?;
        Ok(status.map(|status| RunStatus::parse_status(&status)))
    }

    /// The first run above this one, or the run itself.
    pub(crate) fn first_run(&self, id: &str) -> DbResult<String> {
        Ok(self.connection()?.query_row(
            "WITH RECURSIVE above(id, parent) AS (
               SELECT id, parent_run_id FROM runs WHERE id = ?1
               UNION ALL SELECT r.id, r.parent_run_id FROM runs r JOIN above ON r.id = above.parent)
             SELECT id FROM above WHERE parent IS NULL",
            [id],
            |row| row.get(0),
        )?)
    }

    /// A workflow as it was when the first run above `run_id` started.
    pub(crate) fn nested_definition(
        &self,
        run_id: &str,
        workflow_id: &str,
    ) -> DbResult<Option<Workflow>> {
        let first = self.first_run(run_id)?;
        let definition: Option<String> = self
            .connection()?
            .query_row(
                "SELECT entry.value FROM runs, json_each(runs.nested_definitions) AS entry
                 WHERE runs.id = ?1 AND entry.key = ?2",
                [&first, workflow_id],
                |row| row.get(0),
            )
            .optional()?;
        definition
            .map(|json| Workflow::from_json(&json).map_err(Into::into))
            .transpose()
    }

    /// The workflows that a run can start, as they were when the first run
    /// began. A change since then does not reach the run.
    pub fn run_tree(&self, run_id: &str) -> DbResult<Tree> {
        self.nested_definitions(&self.first_run(run_id)?)
    }

    pub fn run_definitions(&self, run_id: &str) -> DbResult<Vec<Workflow>> {
        Ok(self.run_tree(run_id)?.into_values().collect())
    }

    /// All workflows that a first run kept for the steps below it.
    pub(crate) fn nested_definitions(&self, first: &str) -> DbResult<Tree> {
        let kept: Option<String> = self
            .connection()?
            .query_row(
                "SELECT nested_definitions FROM runs WHERE id = ?1",
                [first],
                |row| row.get(0),
            )
            .optional()?
            .flatten();
        Ok(kept.map_or(Ok(Tree::new()), |json| serde_json::from_str(&json))?)
    }

    /// Every run that this one started, and those that they started.
    pub(crate) fn runs_below(&self, run_id: &str) -> DbResult<HashSet<String>> {
        let conn = self.connection()?;
        let mut stmt = conn.prepare(&format!("{BELOW} SELECT id FROM below"))?;
        let ids = stmt.query_map([run_id], |row| row.get(0))?;
        Ok(ids.collect::<Result<_, _>>()?)
    }

    /// The runs that leave the history together.
    pub(crate) fn runs_leaving(
        &self,
        leaving: crate::budget::Leaving<'_>,
    ) -> DbResult<HashSet<String>> {
        use crate::budget::Leaving;
        let (first, id) = match leaving {
            Leaving::Run(id) => ("id = ?1".to_string(), id),
            Leaving::Workflow(id) => ("workflow_id = ?1".to_string(), id),
            Leaving::Finished => (format!("{} AND ?1 = ''", crate::db::finished_runs()), ""),
        };
        let conn = self.connection()?;
        let mut stmt = conn.prepare(&format!(
            "WITH RECURSIVE gone(id) AS (SELECT id FROM runs WHERE {first}
               UNION SELECT r.id FROM runs r JOIN gone ON r.parent_run_id = gone.id)
             SELECT id FROM gone"
        ))?;
        let ids = stmt.query_map([id], |row| row.get(0))?;
        Ok(ids.collect::<Result<_, _>>()?)
    }

    /// Runs below the first run of this one's tree.
    fn nested_runs(&self, run_id: &str) -> DbResult<usize> {
        let first = self.first_run(run_id)?;
        let count: i64 = self.connection()?.query_row(
            &format!("{BELOW} SELECT COUNT(*) FROM below"),
            [first],
            |row| row.get(0),
        )?;
        Ok(count as usize)
    }

    /// The run of one item, if it was started.
    fn nested_run(&self, result_id: i64, index: usize) -> DbResult<Option<String>> {
        Ok(self
            .connection()?
            .query_row(
                "SELECT id FROM runs WHERE parent_result_id = ?1 AND item_index = ?2",
                params![result_id, index as i64],
                |row| row.get(0),
            )
            .optional()?)
    }

    /// Runs a run started that have not ended.
    fn open_children(&self, run_id: &str) -> DbResult<Vec<String>> {
        let conn = self.connection()?;
        let mut stmt = conn.prepare(
            "SELECT id FROM runs WHERE parent_run_id = ?1 AND status IN ('running', 'paused')",
        )?;
        let ids = stmt.query_map([run_id], |row| row.get(0))?;
        Ok(ids.collect::<Result<_, _>>()?)
    }

    /// Paused runs whose own run no longer waits for the person.
    fn released_parents(&self) -> DbResult<Vec<String>> {
        let conn = self.connection()?;
        let mut stmt = conn.prepare(
            "SELECT p.id FROM runs p WHERE p.status = 'paused'
               AND json_extract(p.execution_json, '$.childPause') IS NOT NULL
               AND NOT EXISTS (SELECT 1 FROM runs c WHERE c.parent_run_id = p.id AND c.status = 'paused')",
        )?;
        let ids = stmt.query_map([], |row| row.get(0))?;
        Ok(ids.collect::<Result<_, _>>()?)
    }

    /// Take a released run back to running; `false` when something else did,
    /// or it waits again.
    pub(crate) fn claim_released_parent(&self, run_id: &str) -> DbResult<bool> {
        let changed = self.connection()?.execute(
            "UPDATE runs SET status = 'running', finished_at = NULL, owner = ?2, cancel_requested = 0,
               execution_json = json_remove(execution_json, '$.childPause', '$.questionsPause')
             WHERE id = ?1 AND status = 'paused'
               AND json_extract(execution_json, '$.childPause') IS NOT NULL
               AND NOT EXISTS (SELECT 1 FROM runs c WHERE c.parent_run_id = runs.id AND c.status = 'paused')",
            params![run_id, self.owner()],
        )?;
        Ok(changed > 0)
    }

    /// Start a visit of a step: one insert, so the row always says what it
    /// goes through.
    fn start_nested_row(
        &self,
        run_id: &str,
        node_id: &str,
        progress: &Progress,
        ais: &str,
    ) -> DbResult<StoredNodeResult> {
        let id = {
            let conn = self.connection()?;
            conn.execute(
                "INSERT INTO node_results (run_id, node_id, status, started_at, attempt, structured_json)
                 VALUES (?1, ?2, 'running', ?3, 1, ?4)",
                params![
                    run_id,
                    node_id,
                    chrono::Utc::now().to_rfc3339(),
                    serde_json::json!({ "nested": progress, AI: ais }).to_string()
                ],
            )?;
            conn.last_insert_rowid()
        };
        let rows = self.list_node_results(run_id)?;
        rows.into_iter()
            .find(|row| row.id == id)
            .ok_or_else(|| crate::db::DbError::NotFound(format!("node result {id}")))
    }

    /// The rows a run that ended left behind for steps it did not finish.
    pub(crate) fn close_nested_rows(&self, run_id: &str) -> DbResult<()> {
        let now = chrono::Utc::now().to_rfc3339();
        Ok(Self::close_nested_rows_in(
            &*self.connection()?,
            run_id,
            &now,
        )?)
    }

    pub(crate) fn close_nested_rows_in(
        conn: &rusqlite::Connection,
        run_id: &str,
        now: &str,
    ) -> rusqlite::Result<()> {
        conn.execute(
            "UPDATE node_results SET status = 'cancelled', finished_at = ?2,
               error = 'The run ended before this step did.'
             WHERE run_id = ?1 AND status = 'running'
               AND CASE WHEN json_valid(structured_json)
                        THEN json_extract(structured_json, '$.nested') END IS NOT NULL",
            [run_id, now],
        )?;
        Ok(())
    }

    /// After a process stopped: a run that waited for one of the runs it did
    /// ends with it. It must not take the stop for a failed item and go on by
    /// itself with the next one; the person recovers it and continues there.
    pub(crate) fn close_waiting_parents(
        &self,
        stopped: &str,
        closed: &mut Vec<String>,
    ) -> DbResult<()> {
        let mut origin = self.get_run(stopped)?.and_then(|run| run.execution.nested);
        while let Some(from) = origin {
            let id = from.parent_run_id;
            let Some(run) = self.get_run(&id)? else {
                break;
            };
            if run.status == RunStatus::Paused
                && self.close_waiting(
                    &id,
                    "Orchevia closed while a run that this one started was in progress.",
                    true,
                )?
            {
                closed.push(id);
            }
            origin = run.execution.nested;
        }
        Ok(())
    }

    /// After a process stopped: runs that wait for the person, but whose first
    /// run was interrupted, have nothing left to go on with. They end like that run,
    /// so its recovery continues them where they stopped.
    pub(crate) fn close_orphaned_runs(&self) -> DbResult<()> {
        loop {
            let orphans: Vec<String> = {
                let conn = self.connection()?;
                let mut stmt = conn.prepare(
                    "SELECT c.id FROM runs c JOIN runs p ON p.id = c.parent_run_id
                     WHERE c.status = 'paused' AND p.status NOT IN ('running', 'paused')",
                )?;
                let ids = stmt.query_map([], |row| row.get(0))?;
                ids.collect::<Result<_, _>>()?
            };
            if orphans.is_empty() {
                return Ok(());
            }
            for id in orphans {
                self.close_waiting(
                    &id,
                    "Orchevia closed while the run that started this one was in progress.",
                    false,
                )?;
            }
        }
    }
}

// -- Running the step --------------------------------------------------------

/// What the engine hands over for one dispatch of the step.
pub(crate) struct Step<'a> {
    pub run_id: &'a str,
    pub node: &'a Node,
    pub execution: &'a RunExecution,
    pub vars: HashMap<String, String>,
    pub origins: &'a crate::outside::Origins,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum StepOutcome {
    /// One item ended and more follow: dispatch the step again.
    Next,
    /// The item's run waits for the person.
    Waiting,
    Succeeded,
    Failed,
    /// It failed because the person stopped the run of its item.
    Stopped,
    Cancelled,
}

struct Open {
    row: StoredNodeResult,
    progress: Progress,
}

/// How an item came to its run, or did not.
enum Started {
    Run(String, Box<Workflow>),
    Kept(ItemResult),
    Failed(String),
    Cancelled,
}

/// Go on with a step until its current item ended or waits for the person.
/// Everything it needs to know is in the database, so it does not matter
/// whether it was dispatched before, by this app process or an earlier one.
pub(crate) async fn run_step(
    engine: &Engine,
    step: Step<'_>,
    flag: &Arc<AtomicBool>,
) -> Result<StepOutcome, EngineError> {
    let db = engine.db();
    let rows = db.list_node_results(step.run_id)?;
    let found = open_row(&rows, &step.node.id)
        .and_then(|row| progress_of(row).map(|progress| (row.clone(), progress)));
    let mut open = match found {
        Some((row, progress)) => Open { row, progress },
        None => match begin(db, &step)? {
            Ok(open) => open,
            Err(message) => {
                db.record_node_result(NewNodeResult::simple(
                    step.run_id,
                    &step.node.id,
                    "failed",
                    None,
                    Some(&message),
                ))?;
                return Ok(StepOutcome::Failed);
            }
        },
    };
    if open.progress.active().is_none() {
        let index = open.progress.results.len();
        if index >= open.progress.total() {
            return finish(db, &step, &mut open);
        }
        if flag.load(Ordering::SeqCst) {
            return cancelled(db, &step, &open);
        }
        match start_item(engine, &step, &open, index, flag).await? {
            Started::Run(run_id, target) => {
                let started = ItemResult::new(Some(run_id.clone()), "running");
                open.progress.results.push(started);
                save(db, &open)?;
                let running = engine.execute_nested(*target, run_id.clone());
                tokio::pin!(running);
                while tokio::time::timeout(POLL, &mut running).await.is_err() {
                    if flag.load(Ordering::SeqCst) {
                        engine.cancel_run(&run_id)?;
                    }
                }
            }
            Started::Kept(result) => open.progress.results.push(result),
            Started::Failed(error) => open.progress.results.push(ItemResult {
                error: Some(error),
                ..ItemResult::new(None, "failed")
            }),
            Started::Cancelled => return cancelled(db, &step, &open),
        }
    }
    if let Some(run_id) = open.progress.active().and_then(|item| item.run_id.clone()) {
        let result = follow(engine, &run_id, flag).await?;
        let waiting = result.status == "paused";
        let share = MAX_OUTPUT_CHARS / open.progress.total().max(1) * 2;
        if let Some(last) = open.progress.results.last_mut() {
            *last = ItemResult {
                output: shortened(&result.output, share.min(MAX_OUTPUT_CHARS)),
                ..result
            };
        }
        if waiting {
            save(db, &open)?;
            return Ok(StepOutcome::Waiting);
        }
    }
    if flag.load(Ordering::SeqCst) {
        return cancelled(db, &step, &open);
    }
    if open.progress.ends_early() || open.progress.results.len() >= open.progress.total() {
        return finish(db, &step, &mut open);
    }
    save(db, &open)?;
    Ok(StepOutcome::Next)
}

fn save(db: &SqliteDb, open: &Open) -> Result<(), EngineError> {
    db.merge_result_metadata(open.row.id, "nested", &serde_json::json!(open.progress))?;
    Ok(())
}

/// Read the list and record the step as started.
fn begin(db: &SqliteDb, step: &Step<'_>) -> Result<Result<Open, String>, EngineError> {
    let config = &step.node.config;
    let id = config.workflow_id.as_deref().unwrap_or("").trim();
    let Some(target) = db.nested_definition(step.run_id, id)? else {
        return Ok(Err(
            "The workflow this step runs is not there any more. Choose another one.".into(),
        ));
    };
    let items = match config.for_each.as_deref() {
        None => None,
        Some(template) => {
            let (text, missing) = crate::prompt::render_prompt(template, &step.vars);
            if !missing.is_empty() {
                return Ok(Err(format!(
                    "The list has no value for: {}.",
                    missing.join(", ")
                )));
            }
            match list_items(&text) {
                Ok(items) if items.is_empty() => {
                    // A step that did not run made no list, not an empty one.
                    if let Some(step) = skipped_source(db, step, template)? {
                        return Ok(Err(format!(
                            "There is no list: '{step}' was skipped in this run."
                        )));
                    }
                    Some(items)
                }
                Ok(items) => Some(items),
                Err(message) => return Ok(Err(message)),
            }
        }
    };
    let progress = Progress {
        workflow_id: target.id,
        workflow_name: target.name,
        items,
        on_item_failure: config.on_item_failure.unwrap_or_default(),
        results: Vec::new(),
    };
    let ais = asked_below(db, step.run_id);
    let row = db.start_nested_row(step.run_id, &step.node.id, &progress, &ais)?;
    Ok(Ok(Open { row, progress }))
}

/// A step that the list comes from and that was skipped in this run.
fn skipped_source(
    db: &SqliteDb,
    step: &Step<'_>,
    template: &str,
) -> Result<Option<String>, EngineError> {
    let skipped = crate::prompt::referenced_variables(template)
        .into_iter()
        .filter_map(|name| crate::prompt::step_of_result(&name).map(str::to_string))
        .find(|id| {
            let status = step.vars.get(&format!("node.{id}.status"));
            status.is_some_and(|status| status == "skipped")
        });
    let Some(id) = skipped else {
        return Ok(None);
    };
    let workflow = db.get_run_workflow(step.run_id)?;
    let label = workflow
        .and_then(|w| w.nodes.into_iter().find(|node| node.id == id))
        .and_then(|node| node.label);
    Ok(Some(label.unwrap_or(id)))
}

/// Start the run of one item, or say why it cannot. A folder in use by a run
/// that goes on is waited for; one that waits for the person is not.
async fn start_item(
    engine: &Engine,
    step: &Step<'_>,
    open: &Open,
    index: usize,
    flag: &Arc<AtomicBool>,
) -> Result<Started, EngineError> {
    let db = engine.db();
    let progress = &open.progress;
    let Some(target) = db.nested_definition(step.run_id, &progress.workflow_id)? else {
        return Ok(Started::Failed(
            "The workflow is not there any more.".into(),
        ));
    };
    // Started before, but the step did not get to note it.
    if let Some(run_id) = db.nested_run(open.row.id, index)? {
        return Ok(Started::Run(run_id, Box::new(target)));
    }
    if db.get_workflow(&target.id)?.is_none() && db.file_workflow(&target.id)?.is_none() {
        return Ok(Started::Failed(format!(
            "'{}' was deleted, so it cannot run.",
            target.name
        )));
    }
    let item = progress.items.as_ref().and_then(|items| items.get(index));
    let mut vars = step.vars.clone();
    if let Some(item) = item {
        vars.insert("item".into(), item.clone());
        vars.insert("itemIndex".into(), (index + 1).to_string());
    }
    let mut inputs = HashMap::new();
    let listed = step.node.config.for_each.as_deref();
    let listed = listed.and_then(|list| step.origins.passed_on(list, None));
    let mut outside = BTreeMap::new();
    let mut made = BTreeSet::new();
    let mut theirs = BTreeSet::new();
    let list = step.node.config.for_each.as_deref();
    let mails = step.origins.mails(&vars);
    for (name, template) in step.node.config.workflow_inputs.iter().flatten() {
        if template.trim().is_empty() {
            continue;
        }
        let (value, missing) = crate::prompt::render_prompt(template, &vars);
        if !missing.is_empty() {
            return Ok(Started::Failed(format!(
                "The input '{name}' has no value for: {}.",
                missing.join(", ")
            )));
        }
        if let Some(kind) = step.origins.passed_on(template, listed) {
            outside.insert(name.clone(), kind);
        }
        if step.origins.makes(template, list) {
            made.insert(name.clone());
        }
        if mails.passes(template, list) {
            theirs.insert(name.clone());
        }
        inputs.insert(name.clone(), value);
    }
    let dry_run = step.execution.options.dry_run;
    // Like its parent, so notices know whether somebody started it by hand.
    let prefix = if step.run_id.starts_with("run-sched-") {
        "run-sched"
    } else {
        "run"
    };
    let run_id = format!("{prefix}-step-{}-{index}", open.row.id);
    let run_id = format!("{run_id}-{}", chrono::Utc::now().timestamp_millis());
    let origin = Origin {
        parent_run_id: step.run_id.to_string(),
        node_id: step.node.id.clone(),
        result_id: open.row.id,
        index: index as u32,
        total: progress.total() as u32,
        item: item.map(|item| shortened(item, MAX_LABEL_CHARS)),
        outside,
        made,
        theirs,
    };
    let mut stopped = None;
    let earlier = match earlier_run(db, step, open, index, &target, &inputs)? {
        Some(Earlier::Run(run)) => Some(run),
        Some(Earlier::Deleted) => {
            return Ok(Started::Failed(
                "This item succeeded before, but its run was deleted, so its result is gone. Start a new run to do it again.".into(),
            ));
        }
        None => None,
    };
    if let Some(earlier) = earlier {
        match way_of(db, &earlier)? {
            Way::Keep => {
                let mut kept = ItemResult::new(Some(earlier.id.clone()), "succeeded");
                kept.reused = true;
                take_result(db, &target, &earlier, &mut kept)?;
                return Ok(Started::Kept(kept));
            }
            // It goes on where it stopped, in its folder. When that folder is
            // gone, the item starts from its first step, but never when that
            // would do something once more.
            Way::GoOn => {
                let above = engine.worktrees_above(Some(&origin))?;
                let folder =
                    crate::worktree::check_change(db, &target, &earlier, &above).and_then(|()| {
                        crate::worktree::for_recovery(db, &target, &earlier, &run_id, &above)
                    });
                match folder {
                    Ok(_) => stopped = Some(earlier.id),
                    Err(why) if did_something(db, &earlier.id)? => {
                        return Ok(Started::Failed(format!(
                            "{why} Starting this item from its first step would do its finished steps twice."
                        )));
                    }
                    Err(_) => {}
                }
            }
            Way::Afresh => {}
        }
    }
    if db.nested_runs(step.run_id)? >= MAX_RUNS {
        return Ok(Started::Failed(format!(
            "This run already started {MAX_RUNS} runs of other workflows, the most it can."
        )));
    }
    let options = RunOptions {
        dry_run,
        rehearsal: step.execution.options.rehearsal,
        fixtures: if dry_run {
            simulated(&target, decides(db, &origin)?)
        } else {
            HashMap::new()
        },
        ..RunOptions::default()
    };
    let Some(parent) = db.get_run(step.run_id)? else {
        return Err(EngineError::UnknownRun(step.run_id.to_string()));
    };
    let limits = child_limits(db, &parent, &target)?;
    let mut waited = 0;
    loop {
        if flag.load(Ordering::SeqCst) {
            return Ok(Started::Cancelled);
        }
        if !dry_run {
            if let Err(error) = still_approved(db, step.run_id)? {
                return Ok(Started::Failed(error));
            }
        }
        let from = (origin.clone(), limits.clone());
        let started = match &stopped {
            Some(earlier) => engine.continue_nested(earlier, &run_id, &target, from),
            None => engine.start_nested(&target, &run_id, &inputs, &options, from),
        };
        match started {
            Ok(()) => return Ok(Started::Run(run_id, Box::new(target))),
            // An update that is about to install finds this run and gives up.
            Err(EngineError::Updating) => {}
            Err(EngineError::Validation(message)) if message.contains(WORKSPACE_BUSY) => {
                let waits = db.list_active_runs()?.into_iter().any(|run| {
                    run.workflow_id == target.id
                        && run.status == RunStatus::Paused
                        && !run.execution.options.practice()
                });
                if waits {
                    return Ok(Started::Failed(format!(
                        "Another run of '{}' waits for you and keeps its folder. Finish or cancel that run first.",
                        target.name
                    )));
                }
            }
            Err(error) => return Ok(Started::Failed(error.to_string())),
        }
        // A run in a terminal may have stopped without a word. Its folder
        // would stay in use for ever.
        waited += 1;
        if waited % CHECK_OWNERS_EVERY == 0 {
            crate::ownership::close_stopped_runs(db);
        }
        tokio::time::sleep(POLL).await;
    }
}

/// An automation was approved with what the workflows below it could do. An AI
/// agent may have got more rights since the run started, while it waited.
fn still_approved(db: &SqliteDb, run_id: &str) -> Result<Result<(), String>, EngineError> {
    let first = db.first_run(run_id)?;
    let Some(run) = db.get_run(&first)? else {
        return Ok(Ok(()));
    };
    let below = db.nested_definitions(&first)?;
    Ok(crate::scheduler::check_nested_approval(
        db,
        &run.inputs,
        &below,
    ))
}

enum Earlier {
    Run(Box<StoredRun>),
    /// It succeeded, and somebody deleted it since.
    Deleted,
}

/// In a run that recovers a failed one: the run this item had there, when the
/// item and every value it got are still the same.
fn earlier_run(
    db: &SqliteDb,
    step: &Step<'_>,
    open: &Open,
    index: usize,
    target: &Workflow,
    inputs: &HashMap<String, String>,
) -> Result<Option<Earlier>, EngineError> {
    let Some(source) = step.execution.recovered_from.as_deref() else {
        return Ok(None);
    };
    // Only the visit that the failed run ended in is continued. One before it
    // that runs again starts afresh, and so does one after it.
    let visits = |rows: &[StoredNodeResult]| -> Vec<StoredNodeResult> {
        let of_step = rows.iter().filter(|row| row.node_id == step.node.id);
        of_step.cloned().collect()
    };
    let now = db.list_node_results(step.run_id)?;
    let choices = &step.execution.recovery_choices;
    let workflow = db.get_run_snapshot(step.run_id)?;
    if works_on_new_results(workflow.as_ref(), choices, &now, &step.node.id) {
        return Ok(None);
    }
    // What a feedback correction replaced there does not count as a visit.
    let mut before = visits(&run_controls::current_results(&history(db, source)?.rows));
    let now = visits(&now);
    let visit = now.iter().filter(|row| row.id < open.row.id).count();
    if before.len() != visit + 1 {
        return Ok(None);
    }
    let Some(row) = before.pop() else {
        return Ok(None);
    };
    // The step had succeeded, so the person chose to do all of it again. Only
    // when they put back files of some items, the others are kept.
    let undone = || crate::undo::undone_steps(db, source).map_err(EngineError::Validation);
    if row.status == "succeeded" && !undone()?.contains(&step.node.id) {
        return Ok(None);
    }
    let Some(earlier) = progress_of(&row) else {
        return Ok(None);
    };
    let item = |progress: &Progress| {
        let items = progress.items.as_ref()?;
        items.get(index).cloned()
    };
    if earlier.workflow_id != target.id || item(&earlier) != item(&open.progress) {
        return Ok(None);
    }
    let Some(result) = earlier.results.get(index) else {
        return Ok(None);
    };
    let Some(run_id) = result.run_id.clone() else {
        return Ok(None);
    };
    let Some(run) = db.get_run(&run_id)? else {
        // Doing it again could publish something twice.
        return Ok((result.status == "succeeded").then_some(Earlier::Deleted));
    };
    let inputs = &crate::assistants::filled(db, target, inputs)?;
    let (values, _) =
        Engine::resolve_run_inputs(target.inputs.iter(), inputs, step.execution.options.dry_run);
    Ok((run.inputs == values).then(|| Earlier::Run(Box::new(run))))
}

/// Wait until a run ended or waits for the person, and read how it went.
async fn follow(
    engine: &Engine,
    run_id: &str,
    flag: &Arc<AtomicBool>,
) -> Result<ItemResult, EngineError> {
    let db = engine.db();
    let mut result = ItemResult::new(Some(run_id.to_string()), "failed");
    loop {
        let status = db.run_status(run_id)?;
        if matches!(status, Some(RunStatus::Running | RunStatus::Paused))
            && flag.load(Ordering::SeqCst)
        {
            engine.cancel_run(run_id)?;
        }
        match status {
            Some(RunStatus::Running | RunStatus::Pending) => tokio::time::sleep(POLL).await,
            Some(RunStatus::Paused) if flag.load(Ordering::SeqCst) => {}
            Some(RunStatus::Paused) => {
                result.status = "paused".into();
                return Ok(result);
            }
            Some(RunStatus::Succeeded) => {
                result.status = "succeeded".into();
                if let (Some(workflow), Some(run)) =
                    (db.get_run_workflow(run_id)?, db.get_run(run_id)?)
                {
                    take_result(db, &workflow, &run, &mut result)?;
                }
                return Ok(result);
            }
            Some(RunStatus::Cancelled) => {
                result.error = Some("The run was cancelled.".into());
                return Ok(result);
            }
            Some(RunStatus::Failed) => {
                let rows = db.list_node_results(run_id)?;
                result.held_back = crate::rehearsal::held_back(&rows);
                result.stopped = is_stopped(&rows);
                let error = failure_text(&rows);
                result.error = Some(error.unwrap_or_else(|| "The run failed.".into()));
                return Ok(result);
            }
            None => {
                result.error = Some("The run is not there any more.".into());
                return Ok(result);
            }
        }
    }
}

/// Whether the person stopped this run, or a run below it.
fn is_stopped(rows: &[StoredNodeResult]) -> bool {
    rows.iter().any(|row| {
        crate::second_opinion::is_stopped_here(row)
            || progress_of(row).is_some_and(|below| below.stopped())
    })
}

fn close(
    db: &SqliteDb,
    step: &Step<'_>,
    open: &Open,
    status: &str,
    stdout: &str,
    error: Option<&str>,
) -> Result<(), EngineError> {
    save(db, open)?;
    let took = chrono::Utc::now() - open.row.started_at;
    let mut metadata = serde_json::json!({ "nested": open.progress });
    if step.execution.options.dry_run {
        metadata["simulated"] = serde_json::json!(true);
    }
    if open.progress.results.iter().any(|item| item.unknown) {
        metadata["unknownAnswer"] = serde_json::json!(true);
    }
    // Which AIs it asked. With answers from several settings it is no question that
    // could be asked again.
    let began: serde_json::Value =
        serde_json::from_str(&open.row.structured_json).unwrap_or_default();
    let ais = began[AI].as_str().and_then(|began| {
        let began = (open.row.started_at, began);
        answered_below(db, step.run_id, began, &open.progress.results)
    });
    let ais = ais.unwrap_or_else(|| format!("{MIXED} {}", open.row.id));
    metadata[AI] = serde_json::json!(ais);
    db.finish_node_result(
        open.row.id,
        NewNodeResult {
            run_id: step.run_id,
            node_id: &step.node.id,
            status,
            exit_code: (status == "succeeded").then_some(0),
            stdout,
            stderr: "",
            error,
            attempt: open.row.attempt,
            duration_ms: took.num_milliseconds().max(0) as u64,
            structured_json: &metadata.to_string(),
        },
    )?;
    Ok(())
}

fn cancelled(db: &SqliteDb, step: &Step<'_>, open: &Open) -> Result<StepOutcome, EngineError> {
    close(db, step, open, "cancelled", "", Some("Cancelled by user."))?;
    Ok(StepOutcome::Cancelled)
}

/// All items ended, or one failed and the step stops there.
fn finish(db: &SqliteDb, step: &Step<'_>, open: &mut Open) -> Result<StepOutcome, EngineError> {
    let progress = &open.progress;
    let name = &progress.workflow_name;
    let (output, error) = if progress.items.is_none() {
        let only = progress.results.first();
        let error = only.and_then(|item| item.error.clone());
        (
            only.map(|item| shortened(&item.output, MAX_OUTPUT_CHARS))
                .unwrap_or_default(),
            error.map(|error| format!("'{name}' did not succeed: {error}")),
        )
    } else {
        let (failed, total) = (progress.failed(), progress.total());
        let error = if progress.ends_early() {
            let last = progress.results.last().and_then(|item| item.error.clone());
            let left = total - progress.results.len();
            let rest = match left {
                0 => String::new(),
                1 => " The item after it did not start.".to_string(),
                left => format!(" The {left} items after it did not start."),
            };
            Some(format!(
                "Item {} of {total} failed: {}{rest}",
                progress.results.len(),
                last.unwrap_or_default()
            ))
        } else if failed > 0 && failed == total {
            Some(format!("All {total} items failed."))
        } else {
            None
        };
        (list_output(progress), error)
    };
    // The outputs are in the step's result now; keep the row small.
    if open.progress.items.is_some() {
        for item in &mut open.progress.results {
            item.output.clear();
        }
    }
    let (status, outcome) = match &error {
        None => ("succeeded", StepOutcome::Succeeded),
        Some(_) if open.progress.stopped() => ("failed", StepOutcome::Stopped),
        Some(_) => ("failed", StepOutcome::Failed),
    };
    close(db, step, open, status, &output, error.as_deref())?;
    Ok(outcome)
}

impl Engine {
    /// A run ended. What it started ends with it, and so does the row of a
    /// step that still waited for one.
    pub(crate) fn end_nested(&self, run_id: &str) -> Result<(), EngineError> {
        for child in self.db().open_children(run_id)? {
            self.cancel_run(&child)?;
        }
        self.db().close_nested_rows(run_id)?;
        Ok(())
    }

    /// Go on with every run that waited for the person in a run it started,
    /// once that one no longer waits. Safe to call at any time; it needs a
    /// Tokio runtime and does nothing without one. Only the app does this: a
    /// command in a terminal ends as soon as its own run waits.
    pub fn resume_waiting_parents(&self) {
        if self.db().process().is_some_and(Process::is_command) {
            return;
        }
        let Ok(runtime) = tokio::runtime::Handle::try_current() else {
            return;
        };
        for run_id in self.db().released_parents().unwrap_or_default() {
            match self.claim_released_parent(&run_id) {
                Ok(Some((engine, workflow))) => {
                    runtime.spawn(async move { engine.execute(workflow, run_id).await });
                }
                // An update installs, or another call took it.
                Ok(None) => {}
                Err(e) => eprintln!("[orchevia] could not continue run {run_id}: {e}"),
            }
        }
    }
}

#[cfg(all(test, any(unix, windows)))]
#[path = "nested_tests.rs"]
mod tests;
