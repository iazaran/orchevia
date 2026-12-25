//! What a command tells about a run. Everything here may end up in a log that
//! others read, so secrets are removed first.

use std::collections::HashMap;

use serde::Serialize;

use crate::db::{DbResult, RunStatus, SqliteDb, StepState, StoredRun};
use crate::project_files::FileRun;
use crate::run_memory::without_secrets;
use crate::trust::RiskCategory;
use crate::workflow::{NodeKind, Workflow};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum WaitsFor {
    Approval,
    Answers,
    SpendLimit,
    AttemptLimit,
    Feedback,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StepSummary {
    pub id: String,
    pub name: String,
    /// The status of its latest attempt.
    pub status: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub exit_code: Option<i32>,
    pub duration_ms: u64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RunSummary {
    pub run_id: String,
    pub workflow_id: String,
    pub workflow_name: String,
    pub status: RunStatus,
    pub started_at: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub finished_at: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub waits_for: Option<WaitsFor>,
    /// The workflow that waits, when a step of this run started it.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub waits_in: Option<String>,
    pub steps: Vec<StepSummary>,
    /// The report of the run, as in Runs.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub result: Option<String>,
    /// Why it failed.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
    /// The same for another AI: without words that the AIs did not agree about.
    #[serde(skip)]
    pub error_for_ais: Option<String>,
}

/// Steps that do work or wait for a person. The others only route.
fn is_shown(workflow: &Workflow, node_id: &str) -> bool {
    workflow.nodes.iter().any(|node| {
        node.id == node_id
            && !matches!(
                node.kind,
                NodeKind::Start | NodeKind::End | NodeKind::Condition
            )
    })
}

pub fn step_name(workflow: &Workflow, node_id: &str) -> String {
    workflow
        .nodes
        .iter()
        .find(|node| node.id == node_id)
        .and_then(|node| node.label.as_deref())
        .map(str::trim)
        .filter(|label| !label.is_empty())
        .unwrap_or(node_id)
        .to_string()
}

/// The names of the steps that do something, in the order of the workflow.
pub fn steps(workflow: &Workflow) -> Vec<String> {
    let ids = workflow.nodes.iter().map(|node| node.id.as_str());
    ids.filter(|id| is_shown(workflow, id))
        .map(|id| step_name(workflow, id))
        .collect()
}

/// The names of the steps that work now.
pub fn at_work(db: &SqliteDb, run_id: &str, workflow: &Workflow) -> Vec<String> {
    // A busy database is asked again in a moment.
    let states = db.list_step_states(run_id).unwrap_or_default();
    let mut names = Vec::new();
    for state in &states {
        if state.status == "running" && is_shown(workflow, &state.node_id) {
            let name = step_name(workflow, &state.node_id);
            if !names.contains(&name) {
                names.push(name);
            }
        }
    }
    names
}

fn waits_for(run: &StoredRun) -> Option<WaitsFor> {
    if run.status != RunStatus::Paused {
        return None;
    }
    let execution = &run.execution;
    Some(if execution.spend_pause.is_some() {
        WaitsFor::SpendLimit
    } else if execution.usage_pause.is_some() {
        WaitsFor::AttemptLimit
    } else if execution.feedback.pause.is_some() {
        WaitsFor::Feedback
    } else if execution.questions_pause.is_some() {
        WaitsFor::Answers
    } else {
        WaitsFor::Approval
    })
}

/// `failed (exit code 2)`, or why it failed when that says more.
fn failure(step: &StepState) -> String {
    match (step.error.as_deref().map(str::trim), step.exit_code) {
        (Some(error), _) if !error.is_empty() => error.to_string(),
        (_, Some(code)) => format!("exit code {code}"),
        _ => "no details".to_string(),
    }
}

/// The run as it is now. `None` for an unknown id.
pub fn of(db: &SqliteDb, run_id: &str) -> DbResult<Option<RunSummary>> {
    let (Some(run), Some(workflow)) = (db.get_run(run_id)?, db.get_run_workflow(run_id)?) else {
        return Ok(None);
    };
    let states = db.list_step_states(run_id)?;
    let mut order: Vec<&str> = Vec::new();
    let mut latest: HashMap<&str, &StepState> = HashMap::new();
    for state in states
        .iter()
        .filter(|s| s.status != "checked" && is_shown(&workflow, &s.node_id))
    {
        if latest.insert(&state.node_id, state).is_none() {
            order.push(&state.node_id);
        }
    }
    let clean = |text: &str| without_secrets(text, &run.inputs);
    // The run's own row only names the step when a step ended the run.
    let says_more = |s: &&StepState| {
        s.status == "failed"
            && !(s.node_id == "run"
                && s.error.as_deref().is_some_and(|e| {
                    e.ends_with(crate::engine::NO_FAILURE_ROUTE)
                            || e.ends_with(crate::engine::NOT_FINISHED)
                            // As versions before 1.2 wrote it.
                            || e.ends_with("failed with no failure route.")
                }))
    };
    let failed = (run.status == RunStatus::Failed)
        .then(|| states.iter().rev().find(says_more))
        .flatten();
    let named = |state: &StepState, why: &str| {
        if state.node_id == "run" || state.node_id.starts_with("__") {
            clean(why)
        } else {
            format!("'{}': {}", step_name(&workflow, &state.node_id), clean(why))
        }
    };
    let error = failed.map(|state| named(state, &failure(state)));
    let rows = match run.status {
        RunStatus::Succeeded | RunStatus::Failed => db.list_node_results(run_id)?,
        _ => Vec::new(),
    };
    let kept_back = failed.and_then(|state| {
        let row = rows.iter().find(|row| row.id == state.id)?;
        let row = (crate::second_opinion::is_kept_back(row)).then_some(row)?;
        Some(named(state, crate::second_opinion::error_to_pass_on(row)?))
    });
    let error_for_ais = kept_back.or_else(|| error.clone());
    let result = if run.status == RunStatus::Succeeded {
        crate::run_report::report(&workflow, &rows).map(|text| clean(text).trim().to_string())
    } else {
        None
    };
    let below = match &run.execution.child_pause {
        Some(child) if run.status == RunStatus::Paused => of(db, &child.run_id)?,
        _ => None,
    };
    let (waits_for, waits_in) = match below {
        Some(below) if below.waits_for.is_some() => (
            below.waits_for,
            below.waits_in.or(Some(below.workflow_name)),
        ),
        _ => (waits_for(&run), None),
    };
    Ok(Some(RunSummary {
        waits_for,
        waits_in,
        steps: order
            .iter()
            .filter_map(|id| latest.get(id))
            .map(|state| StepSummary {
                id: state.node_id.clone(),
                name: step_name(&workflow, &state.node_id),
                status: state.status.clone(),
                exit_code: state.exit_code,
                duration_ms: state.duration_ms,
            })
            .collect(),
        result,
        error,
        error_for_ais,
        run_id: run.id,
        workflow_id: run.workflow_id,
        workflow_name: workflow.name,
        status: run.status,
        started_at: run.started_at.to_rfc3339(),
        // A pause is stored with a time too, but it is not the end.
        finished_at: run
            .finished_at
            .filter(|_| run.status != RunStatus::Paused)
            .map(|at| at.to_rfc3339()),
    }))
}

impl RunSummary {
    /// What the person has to do before it goes on.
    pub fn waiting_text(&self) -> Option<String> {
        let what = match self.waits_for? {
            WaitsFor::Approval => match self.steps.iter().rev().find(|s| s.status == "paused") {
                Some(step) => format!("waits for your approval at '{}'", step.name),
                None => "waits for your approval".into(),
            },
            WaitsFor::Answers => "has questions for you".into(),
            WaitsFor::SpendLimit => "reached its spend limit".into(),
            WaitsFor::AttemptLimit => "used all its AI attempts".into(),
            WaitsFor::Feedback => "needs you to look at your feedback".into(),
        };
        let place = match &self.waits_in {
            Some(workflow) => format!(" in the workflow '{workflow}'"),
            None => String::new(),
        };
        Some(format!(
            "The run {what}{place}. To continue, open Orchevia and choose Runs."
        ))
    }

    /// One line about where the run is.
    pub fn headline(&self) -> String {
        match (self.status, &self.error) {
            (RunStatus::Failed, Some(error)) => format!("The run failed. {error}"),
            (RunStatus::Paused, _) => self
                .waiting_text()
                .unwrap_or_else(|| "The run waits for you.".into()),
            (RunStatus::Cancelled, _) => "The run was cancelled.".into(),
            (status, _) => format!(
                "The run {}.",
                match status {
                    RunStatus::Succeeded => "succeeded",
                    RunStatus::Failed => "failed",
                    _ => "is still running",
                }
            ),
        }
    }
}

pub fn duration(ms: u64) -> String {
    match ms / 1000 {
        0 => format!("{ms} ms"),
        seconds @ 1..=59 => format!("{seconds} s"),
        seconds => format!("{} min {} s", seconds / 60, seconds % 60),
    }
}

/// What a file does, for the person who decides whether to trust it.
pub fn review(run: &FileRun, risks: impl Fn(&Workflow) -> Vec<RiskCategory>) -> Vec<String> {
    let files = run
        .all()
        .map(|file| review_one(file, run, &risks(&file.workflow)));
    files.collect::<Vec<_>>().join(&String::new())
}

fn review_one(run: &FileRun, first: &FileRun, risks: &[RiskCategory]) -> Vec<String> {
    let mut lines = vec![
        format!("'{}' in {}", run.workflow.name, run.path.display()),
        "Its steps:".to_string(),
    ];
    for node in &run.workflow.nodes {
        let config = &node.config;
        let command = || {
            let program = config.executable.iter().chain(&config.script_file);
            let words: Vec<_> = program.chain(&config.args).map(String::as_str).collect();
            words.join(" ")
        };
        let what = match node.kind {
            NodeKind::Start | NodeKind::End | NodeKind::Condition => continue,
            NodeKind::Command => format!("runs {}", command()),
            NodeKind::Agent => "asks an AI helper".into(),
            NodeKind::Approval => "asks you".into(),
            NodeKind::Git => "uses Git".into(),
            NodeKind::GitHub => "uses GitHub".into(),
            NodeKind::Ticket => "reads a ticket".into(),
            NodeKind::Workflow => {
                let id = config.workflow_id.as_deref().unwrap_or("");
                match first.all().find(|file| file.workflow.id == id) {
                    Some(file) => format!("runs {}", file.path.display()),
                    None => "runs another workflow, which is not chosen yet".into(),
                }
            }
            NodeKind::Mcp => format!(
                "uses the tool {}",
                config.mcp_tool.as_deref().unwrap_or("of an MCP server")
            ),
            NodeKind::Http if config.app_action.is_some() => {
                let action = config.app_action.clone().unwrap_or_default();
                let with = match action.account.trim() {
                    "" => String::new(),
                    name => format!(" with your connection '{name}'"),
                };
                let does = match (action.changes(), action.saves()) {
                    (true, _) => "changes something",
                    (_, true) => "saves a file",
                    _ => "reads",
                };
                format!("{does}: {}{with}", action.title())
            }
            NodeKind::Http if config.website.is_some() => {
                let name = config.website.as_ref().map_or("", |w| w.name.trim());
                format!("reads the website export {name}")
            }
            NodeKind::Http => {
                let request = config.http.clone().unwrap_or_default();
                let key = request.auth.as_ref().map(|auth| auth.key());
                let reads = request.method == crate::web_request::Method::Get;
                format!(
                    "{} {}{}",
                    if reads { "reads" } else { "sends data to" },
                    request.url.trim(),
                    key.map_or(String::new(), |key| format!(" with your key '{key}'"))
                )
            }
            NodeKind::Data => "works on a list".into(),
            NodeKind::Wait => format!(
                "waits {}",
                crate::engine::wait_text(config.wait_secs.unwrap_or(0))
            ),
            NodeKind::Message if config.draft.is_some() => {
                "writes a reply draft, without sending it".into()
            }
            NodeKind::Message => "sends a message".into(),
            NodeKind::File => {
                use crate::file_step::FileAction;
                let work = config.file.clone().unwrap_or_default();
                let does = match work.action {
                    FileAction::Read => "reads",
                    FileAction::List => "lists the files of",
                    FileAction::Save => "saves",
                    FileAction::Add => "adds to",
                    FileAction::Record => "keeps records in",
                    FileAction::Invoice => "checks e-invoices from",
                    FileAction::MakeInvoice => "makes the e-invoice",
                };
                format!("{does} {}", work.path.trim())
            }
        };
        let what = without_secrets(&what, &HashMap::new()).replace('\n', "\n      ");
        lines.push(format!("  {}: {what}", step_name(&run.workflow, &node.id)));
    }
    let labels: Vec<_> = risks.iter().map(|risk| risk.label()).collect();
    lines.push(format!("It can: {}.", labels.join("; ")));
    lines
}

/// Prints each step once when it starts and once when it ends.
#[derive(Default)]
pub struct Progress {
    known: HashMap<i64, String>,
}

impl Progress {
    pub fn news(&mut self, db: &SqliteDb, run_id: &str, workflow: &Workflow) -> Vec<String> {
        // A busy database is asked again in a moment.
        let states = db.list_step_states(run_id).unwrap_or_default();
        let mut lines = Vec::new();
        for state in states.iter().filter(|s| is_shown(workflow, &s.node_id)) {
            if self.known.get(&state.id) == Some(&state.status) {
                continue;
            }
            self.known.insert(state.id, state.status.clone());
            let name = step_name(workflow, &state.node_id);
            let again = match state.attempt {
                0 | 1 => String::new(),
                n => format!(", attempt {n}"),
            };
            let time = duration(state.duration_ms);
            let code = state
                .exit_code
                .map_or(String::new(), |code| format!(", exit code {code}"));
            lines.push(match state.status.as_str() {
                "running" => format!("{name}: started{again}"),
                "succeeded" => format!("{name}: done in {time}"),
                "failed" => format!("{name}: failed after {time}{code}"),
                // Another AI goes on, and the row says why.
                "retrying" if state.handed_over => {
                    let why = state.error.as_deref().unwrap_or_default();
                    format!("{name}: {}", without_secrets(why, &HashMap::new()))
                }
                "retrying" => format!("{name}: failed after {time}{code}, tries again"),
                "cancelled" => format!("{name}: cancelled"),
                "approved" => format!("{name}: approved"),
                "rejected" => format!("{name}: rejected"),
                "paused" => format!("{name}: waits for you"),
                "asking" => format!("{name}: has questions for you"),
                _ => continue,
            });
        }
        lines
    }
}
