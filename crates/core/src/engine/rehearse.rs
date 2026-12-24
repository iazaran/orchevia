//! What a step would have done, for a run that is a rehearsal. The rules are
//! in `rehearsal.rs`.

use super::*;
use crate::rehearsal::{Filled, Reason};

/// The longest text of a step that was only shown.
const MAX_SHOWN_CHARS: usize = 8_000;

/// One line that says what a step would do, and the text it would do it with.
struct Would {
    what: String,
    text: String,
}

fn reason_now(db: &SqliteDb, node: &Node, unknown: &HashSet<String>) -> Option<Reason> {
    let profile = (node.kind == NodeKind::Agent)
        .then_some(node.config.agent_profile_id.as_deref())
        .flatten()
        .and_then(|id| db.get_effective_agent_profile(id).ok().flatten());
    crate::rehearsal::shown(node, profile.as_ref())
        .or_else(|| crate::rehearsal::depends(node, unknown).then_some(Reason::Depends))
}

/// The steps among `ready` that are only shown.
pub(super) fn only_shown(
    db: &SqliteDb,
    workflow: &Workflow,
    rows: &[StoredNodeResult],
    ready: &[String],
) -> HashSet<String> {
    let unknown = crate::rehearsal::unknown_answers(workflow, rows);
    let steps = workflow
        .nodes
        .iter()
        .filter(|node| ready.contains(&node.id) && reason_now(db, node, &unknown).is_some());
    steps.map(|node| node.id.clone()).collect()
}

/// The steps of this run whose answer only a real run knows.
fn unknown_now(db: &SqliteDb, task: &TaskInput) -> HashSet<String> {
    db.get_run_workflow(&task.run_id)
        .ok()
        .flatten()
        .zip(db.list_node_results(&task.run_id).ok())
        .map(|(workflow, rows)| crate::rehearsal::unknown_answers(&workflow, &rows))
        .unwrap_or_default()
}

fn uses_unknown(db: &SqliteDb, task: &TaskInput) -> bool {
    crate::rehearsal::depends(&task.node, &unknown_now(db, task))
}

/// Why this step is only shown in this run. `None`: do it.
pub(super) fn reason(db: &SqliteDb, task: &TaskInput) -> Option<Reason> {
    if !task.execution.options.rehearsal {
        return None;
    }
    let unknown = unknown_now(db, task);
    if let found @ Some(_) = reason_now(db, &task.node, &unknown) {
        return found;
    }
    acts_with(task, &filled(db, task)?)
}

/// With its values filled in, a step can turn out to do more than read.
fn acts_with(task: &TaskInput, filled: &Filled) -> Option<Reason> {
    let reason = match filled {
        Filled::Command(..) => Reason::Changes,
        Filled::Address(_) => Reason::Sends,
    };
    (!crate::rehearsal::still_reads(&task.node, filled)).then_some(reason)
}

/// The command or the address of a step with its values.
pub(super) fn filled(db: &SqliteDb, task: &TaskInput) -> Option<Filled> {
    let mut vars = vars_of(db, task).ok()?;
    if task.node.kind == NodeKind::Command {
        task.origins.tame(&mut vars);
    }
    filled_with(task, &vars)
}

fn filled_with(task: &TaskInput, vars: &HashMap<String, String>) -> Option<Filled> {
    match task.node.kind {
        NodeKind::Command => {
            let (program, args) = command_invocation(task, vars, false).ok()?;
            Some(Filled::Command(program, args))
        }
        NodeKind::Http => {
            let request = task.node.config.http.as_ref()?;
            let (address, _) = crate::web_request::preview(request, vars).ok()?;
            Some(Filled::Address(address))
        }
        _ => None,
    }
}

pub(super) fn vars_of(db: &SqliteDb, task: &TaskInput) -> Result<HashMap<String, String>, String> {
    build_vars(
        db,
        &task.workflow_id,
        &task.workflow_name,
        &task.run_id,
        &task.inputs,
    )
    .map_err(|error| error.to_string())
}

/// A rehearsal, or a task that is done once, leaves no folder behind that it
/// made and did not use. After a failure the person may go on.
pub(super) fn tidy(db: &SqliteDb, run_id: &str) {
    let Some(run) = db.get_run(run_id).ok().flatten() else {
        return;
    };
    let others = || {
        db.list_active_runs().is_ok_and(|runs| {
            runs.iter()
                .any(|other| other.workflow_id == run.workflow_id)
        })
    };
    if !run.execution.options.rehearsal && run.status != RunStatus::Succeeded {
        return;
    }
    if let (true, Some(folder)) = (run.execution.workspace_is_new, &run.execution.workspace) {
        if !others() {
            // Only an empty folder can be removed like this.
            let _ = std::fs::remove_dir(folder);
        }
    }
}

/// Record what the step would have done. It counts as done, so the steps after
/// it go on.
pub(super) fn show(db: &SqliteDb, task: &TaskInput, reason: Reason) -> TaskOutcome {
    show_with(db, task, reason, None)
}

/// [`show`], with the answer that the step got then and what it was asked.
pub(super) fn show_with(
    db: &SqliteDb,
    task: &TaskInput,
    reason: Reason,
    then: Option<(&run_controls::FixtureResult, &str)>,
) -> TaskOutcome {
    shown(db, task, reason, then, true)
}

/// [`show_with`] for the file of somebody else: no app is asked for anything.
pub(super) fn show_apart(
    db: &SqliteDb,
    task: &TaskInput,
    reason: Reason,
    then: Option<(&run_controls::FixtureResult, &str)>,
) -> TaskOutcome {
    shown(db, task, reason, then, false)
}

fn shown(
    db: &SqliteDb,
    task: &TaskInput,
    reason: Reason,
    then: Option<(&run_controls::FixtureResult, &str)>,
    may_ask: bool,
) -> TaskOutcome {
    if task.node.kind == NodeKind::Condition {
        return decide(db, task);
    }
    // The table is known, so later steps read what a real run would tell. A test
    // on past work takes what the step told then: the table has changed since.
    let mut kept = then.and_then(|(result, _)| recording::noted(&result.structured));
    let would = vars_of(db, task).and_then(|mut vars| {
        if task.node.kind == NodeKind::Command {
            // As the command itself would get them.
            task.origins.check_script(&task.node)?;
            task.origins.tame(&mut vars);
        }
        if kept.is_none() && crate::file_step::keeps_records(&task.node) {
            let found = steps::record_plan(db, task, &vars)?;
            let (what, text) = found.words();
            kept = Some(found.kept);
            return Ok(Would { what, text });
        }
        // A name that the app does not know stops a real run too.
        let action = task.node.config.app_action.as_ref();
        let known = may_ask && then.is_none() && !uses_unknown(db, task);
        if let Some(action) = action.filter(|_| known && task.node.kind == NodeKind::Http) {
            business_step::plan(db, task, action, &vars)?;
        }
        would(db, task, &vars)
    });
    match would {
        Ok(would) => record(db, &task.run_id, &task.node, reason, &would, then, kept),
        // What a real run would stop at too.
        Err(problem) => {
            let row =
                NewNodeResult::simple(&task.run_id, &task.node.id, "failed", None, Some(&problem));
            let _ = db.record_node_result(row);
            TaskOutcome::Failed
        }
    }
}

/// A condition that only a real run can answer. The rehearsal goes on all the
/// same, on the way that leads to the end.
fn decide(db: &SqliteDb, task: &TaskInput) -> TaskOutcome {
    let workflow = db.get_run_workflow(&task.run_id).ok().flatten();
    let way = workflow.is_none_or(|workflow| crate::rehearsal::way(&workflow, &task.node.id));
    let about = serde_json::json!({
        "branch": way.to_string(),
        "rehearsed": {
            "reason": Reason::Depends,
            "what": format!("Choose a way. Only a real run knows which, so this rehearsal took “{way}”"),
            "text": "",
            "unknown": false,
        },
    });
    let recorded = db.record_node_result(NewNodeResult {
        stdout: &way.to_string(),
        structured_json: &about.to_string(),
        ..NewNodeResult::simple(&task.run_id, &task.node.id, "succeeded", Some(0), None)
    });
    if recorded.is_ok() {
        TaskOutcome::ConditionBranch(way)
    } else {
        TaskOutcome::Failed
    }
}

/// The approval of a rehearsal: the person sees the question, and it goes on.
pub(super) fn show_approval(db: &SqliteDb, run_id: &str, node: &Node, question: &str) {
    let would = Would {
        what: "Ask you before it goes on".into(),
        text: question.into(),
    };
    record(db, run_id, node, Reason::Asks, &would, None, None);
}

/// A step that a test on past work could not try, and why.
pub(super) fn untested(db: &SqliteDb, task: &TaskInput, why: &str) -> TaskOutcome {
    let label = sending::step_name(&task.node);
    let about = serde_json::json!({
        "rehearsed": {
            "reason": Reason::Untested,
            "what": "Not tested",
            "text": "",
            "unknown": true,
            "untested": why,
        },
        "notDispatched": true,
    });
    let recorded = db.record_node_result(NewNodeResult {
        stdout: &crate::rehearsal::no_answer(&label),
        structured_json: &about.to_string(),
        ..NewNodeResult::simple(&task.run_id, &task.node.id, "succeeded", Some(0), None)
    });
    match recorded {
        Ok(_) => TaskOutcome::Succeeded,
        Err(_) => TaskOutcome::Failed,
    }
}

/// What a step sent or changed, or would have, with the values that it had.
/// `None` when it only reads, asks or waits. The words that a person approved
/// count instead of those that the run made.
pub(super) fn act(
    db: &SqliteDb,
    task: &TaskInput,
    vars: &HashMap<String, String>,
    before: &[StoredNodeResult],
) -> Option<crate::examples::Act> {
    let node = &task.node;
    if matches!(
        node.kind,
        NodeKind::Agent
            | NodeKind::Approval
            | NodeKind::Condition
            | NodeKind::Data
            | NodeKind::End
            | NodeKind::Start
            | NodeKind::Ticket
            | NodeKind::Wait
    ) {
        return None;
    }
    let mut vars = vars.clone();
    if node.kind == NodeKind::Command {
        task.origins.tame(&mut vars);
    }
    let acts = node.kind == NodeKind::Workflow
        || reason_now(db, node, &HashSet::new()).is_some()
        || filled_with(task, &vars).is_some_and(|filled| acts_with(task, &filled).is_some());
    if !acts {
        return None;
    }
    let mut would = would(db, task, &vars).ok()?;
    if let crate::exact::Standing::Approved(approved) = crate::exact::standing(before, &node.id) {
        if approved.action.edited {
            would.text = approved.action.content.clone();
            if let (NodeKind::Message, Some(title)) = (node.kind, &approved.action.title) {
                would.what = format!("Send “{title}” to {}", approved.action.target);
            }
        }
    }
    Some(crate::examples::Act {
        what: would.what,
        text: would.text,
        ..crate::examples::Act::default()
    })
}

fn record(
    db: &SqliteDb,
    run_id: &str,
    node: &Node,
    reason: Reason,
    would: &Would,
    then: Option<(&run_controls::FixtureResult, &str)>,
    kept: Option<serde_json::Value>,
) -> TaskOutcome {
    let label = node.label.as_deref().unwrap_or("").trim();
    let label = if label.is_empty() { &node.id } else { label };
    // A message is its own answer, and waiting or asking has none.
    let (answer, unknown) = match node.kind {
        NodeKind::Message => (would.text.clone(), false),
        NodeKind::Wait | NodeKind::Approval => (String::new(), false),
        _ if then.is_some() => (
            then.map(|(result, _)| result.stdout.clone())
                .unwrap_or_default(),
            false,
        ),
        _ => (crate::rehearsal::no_answer(label), true),
    };
    let mut about = serde_json::json!({
        "rehearsed": {
            "reason": reason,
            "what": shorten(&would.what, 300),
            "text": shorten(&would.text, MAX_SHOWN_CHARS),
            "unknown": unknown,
        },
        // No AI was asked, so it uses up none of the allowed attempts.
        "notDispatched": true,
    });
    if unknown {
        business_step::note_unknown(node, &answer, &mut about);
    }
    if let Some((_, asked)) = then {
        about["asked"] = serde_json::json!(asked);
        about["stored"] = serde_json::json!(true);
    }
    if let Some(kept) = kept {
        recording::note(&mut about, kept);
    }
    let status = if node.kind == NodeKind::Approval {
        "approved"
    } else {
        "succeeded"
    };
    let recorded = db.record_node_result(NewNodeResult {
        stdout: &answer,
        structured_json: &about.to_string(),
        ..NewNodeResult::simple(run_id, &node.id, status, Some(0), None)
    });
    if recorded.is_ok() {
        TaskOutcome::Succeeded
    } else {
        TaskOutcome::Failed
    }
}

fn shorten(text: &str, most: usize) -> String {
    if text.chars().count() <= most {
        return text.to_string();
    }
    let mut short: String = text.chars().take(most - 1).collect();
    short.push('…');
    short
}

fn would(db: &SqliteDb, task: &TaskInput, vars: &HashMap<String, String>) -> Result<Would, String> {
    let config = &task.node.config;
    let app = || {
        let id = config.mcp_server_id.as_deref().unwrap_or("");
        db.get_mcp_server(id)
            .ok()
            .flatten()
            .map_or_else(|| id.to_string(), |server| server.name)
    };
    Ok(match task.node.kind {
        NodeKind::Wait => Would {
            what: format!("Wait {}", steps::wait_text(config.wait_secs.unwrap_or(0))),
            text: String::new(),
        },
        NodeKind::Message if config.draft.is_some() => {
            let draft = config.draft.clone().unwrap_or_default();
            let (what, text) = super::reply_draft::would(db, config, &draft, vars)?;
            Would { what, text }
        }
        NodeKind::Message => {
            let (title, text) = steps::composed(task, vars)?;
            let place = match config.send_to.as_deref().unwrap_or("").trim() {
                "" => "your Inbox and every service that is on".to_string(),
                "inbox" => "your Inbox".to_string(),
                id => crate::notify::service_name(db, id)
                    .unwrap_or_else(|| "a service that is not set up".into()),
            };
            Would {
                what: format!("Send “{title}” to {place}"),
                text,
            }
        }
        NodeKind::Http if config.app_action.is_some() => {
            let action = config.app_action.clone().unwrap_or_default();
            let (what, text) = business_step::would(&action, vars)?;
            Would { what, text }
        }
        NodeKind::Http if config.website.is_some() => Would {
            what: format!(
                "Read the website export “{}”",
                config.website.as_ref().map_or("", |w| w.name.trim())
            ),
            text: String::new(),
        },
        NodeKind::Http => {
            let request = config.http.as_ref().ok_or("This step has no address.")?;
            let mut vars = vars.clone();
            let letter = invoicing::letter(db, task, &mut vars)?;
            let (address, content) = crate::web_request::preview(request, &vars)?;
            let what = format!("{} {address}", request.method.name());
            Would {
                what: match letter {
                    Some(letter) => format!("Send the e-invoice {} with {what}", letter.title),
                    None => what,
                },
                text: content,
            }
        }
        NodeKind::Command => {
            let (program, args) = command_invocation(task, vars, false)?;
            Would {
                what: "Run a command".into(),
                text: command_preview(&program, &args),
            }
        }
        NodeKind::Mcp => {
            let mut values = Vec::new();
            for (name, value) in config.mcp_args.iter().flatten() {
                let value = crate::prompt::render_prompt_strict(value, vars)?;
                values.push(format!("{name}: {value}"));
            }
            values.sort();
            Would {
                what: format!(
                    "Use “{}” of {}",
                    config.mcp_tool.as_deref().unwrap_or("").trim(),
                    app()
                ),
                text: values.join("\n"),
            }
        }
        NodeKind::Git => {
            let op = config
                .git_op
                .as_ref()
                .ok_or("This step does not say what to do with Git.")?;
            git(&apply_git_branch_default(render_git_op(op, vars)?, task))
        }
        NodeKind::GitHub => {
            let op = config
                .github_op
                .as_ref()
                .ok_or("This step does not say what to do on GitHub.")?;
            let op = render_github_op(&resolve_pr_number(op, &task.inputs)?, vars)?;
            github(&apply_github_branch_default(op, task))
        }
        NodeKind::Agent => Would {
            what: "Ask the AI".into(),
            text: render_prompt(config.prompt.as_deref().unwrap_or(""), vars).0,
        },
        NodeKind::Data => plain("Work on a list"),
        NodeKind::File => {
            let (what, text) = steps::file_plan(db, task, vars)?;
            Would { what, text }
        }
        NodeKind::Ticket => plain(&format!("Read a ticket in {}", app())),
        NodeKind::Workflow => plain("Run another workflow"),
        NodeKind::Start | NodeKind::End | NodeKind::Condition | NodeKind::Approval => plain(""),
    })
}

fn plain(what: &str) -> Would {
    Would {
        what: what.into(),
        text: String::new(),
    }
}

fn git(op: &crate::workflow::GitOp) -> Would {
    use crate::workflow::GitOp as Op;
    let (what, text) = match op {
        Op::BranchCreate { name } => (format!("Create the branch {name}"), String::new()),
        Op::Checkout { name, .. } => (format!("Switch to the branch {name}"), String::new()),
        Op::Stage { paths } if paths.is_empty() => {
            ("Add all changes to the next commit".into(), String::new())
        }
        Op::Stage { paths } => ("Add files to the next commit".into(), paths.join("\n")),
        Op::Commit { message } => ("Create a commit".into(), message.clone()),
        Op::WorktreeAdd { path, .. } => (format!("Create the worktree {path}"), String::new()),
        Op::WorktreeRemove { path } => (format!("Remove the worktree {path}"), String::new()),
        Op::Status | Op::Activity | Op::DiffSummary | Op::WorktreeList | Op::Remotes => {
            ("Read the repository".into(), String::new())
        }
    };
    Would { what, text }
}

fn github(op: &crate::workflow::GitHubOp) -> Would {
    use crate::workflow::GitHubOp as Op;
    let (what, text) = match op {
        Op::CreatePr {
            title,
            body,
            base,
            head,
            ..
        } => (
            format!("Open a pull request from {head} into {base}: {title}"),
            body.clone(),
        ),
        Op::PostComment { number, body } => {
            (format!("Comment on pull request {number}"), body.clone())
        }
        Op::CommentIssue { number, body } => (format!("Comment on issue {number}"), body.clone()),
        Op::RunWorkflow {
            workflow, inputs, ..
        } => (
            format!("Start {workflow} on GitHub"),
            inputs
                .iter()
                .map(|(name, value)| format!("{name}: {value}"))
                .collect::<Vec<_>>()
                .join("\n"),
        ),
        _ => ("Read from GitHub".into(), String::new()),
    };
    Would { what, text }
}
