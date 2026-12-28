//! What a step would have done, for a run that is a rehearsal. The rules are
//! in `rehearsal.rs`.

use super::*;
use crate::rehearsal::{Filled, Reason};
use std::path::Path;

/// The longest text of a step that was only shown.
const MAX_SHOWN_CHARS: usize = 8_000;

/// One line that says what a step would do, and the text it would do it with.
struct Would {
    what: String,
    text: String,
}

/// Whether a step that is only shown may look into its app, its table or its
/// file for it.
#[derive(Debug, Clone, Copy)]
pub(super) enum Look {
    Now,
    /// It may not, and this says why. Without its table or its file a step is
    /// not shown at all. Of a name in an app nobody knows whether it is there.
    Not(&'static str),
}

/// What a step would have to open to say what it would do. `then`: what it told
/// when it was done, for a test on past work.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum Opens {
    Table,
    Invoice,
}

pub(super) fn opens(
    db: &SqliteDb,
    task: &TaskInput,
    then: Option<&run_controls::FixtureResult>,
) -> Option<Opens> {
    let known = then.is_some_and(|then| recording::noted(&then.structured).is_some());
    if crate::file_step::keeps_records(&task.node) {
        return (!known).then_some(Opens::Table);
    }
    let vars = vars_of(db, task).unwrap_or_default();
    invoicing::is_closed(db, task, &vars).then_some(Opens::Invoice)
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
    show_with(db, task, reason, None, Look::Now)
}

/// [`show`], with the answer that the step got then and what it was asked.
pub(super) fn show_with(
    db: &SqliteDb,
    task: &TaskInput,
    reason: Reason,
    then: Option<(&run_controls::FixtureResult, &str)>,
    look: Look,
) -> TaskOutcome {
    if task.node.kind == NodeKind::Condition {
        return decide(db, task);
    }
    if let Look::Not(why) = look {
        if opens(db, task, then.map(|(then, _)| then)).is_some() {
            return untested(db, task, why);
        }
    }
    // The table is known, so later steps read what a real run would tell. A test
    // on past work takes what the step told then: the table has changed since.
    let mut kept = then.and_then(|(result, _)| recording::noted(&result.structured));
    let looks = kept.is_none() && crate::file_step::keeps_records(&task.node);
    if let Some(why) = looks.then(|| steps::unknown_table(db, task)).flatten() {
        return untested(db, task, why);
    }
    let mut told = None;
    let mut open = None;
    let would = vars_of(db, task).and_then(|mut vars| {
        if task.node.kind == NodeKind::Command {
            // As the command itself would get them.
            task.origins.check_script(&task.node)?;
            task.origins.tame(&mut vars);
        }
        if looks {
            let found = steps::record_plan(db, task, &vars)?;
            let (what, text) = found.words();
            kept = Some(found.kept);
            return Ok(Would { what, text });
        }
        if crate::file_step::makes_invoice(&task.node) {
            told = Some(steps::invoice_told(db, task, &vars)?);
        }
        // A name that the app does not know stops a real run too.
        let action = task.node.config.app_action.as_ref();
        let known = then.is_none() && !uses_unknown(db, task);
        if let Some(action) = action.filter(|_| known && task.node.kind == NodeKind::Http) {
            match look {
                Look::Now => {
                    business_step::plan(db, task, action, &vars)?;
                }
                Look::Not(why) => {
                    let asks = business_step::asks_first(task, action, &vars)?;
                    open = asks.then_some(why);
                }
            }
        }
        would(db, task, &vars)
    });
    match would {
        Ok(would) => {
            let noted = Noted {
                then,
                kept,
                told,
                open,
            };
            record(db, &task.run_id, &task.node, reason, &would, noted)
        }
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
    record(db, run_id, node, Reason::Asks, &would, Noted::default());
}

/// A step that a test on past work could not try, and why.
pub(super) fn untested(db: &SqliteDb, task: &TaskInput, why: &str) -> TaskOutcome {
    let answer = crate::rehearsal::no_answer(&sending::step_name(&task.node));
    let mut about = serde_json::json!({
        "rehearsed": {
            "reason": Reason::Untested,
            "what": "Not tested",
            "text": "",
            "unknown": true,
            "untested": why,
        },
        "notDispatched": true,
    });
    note_names(&task.node, &answer, &mut about);
    let recorded = db.record_node_result(NewNodeResult {
        stdout: &answer,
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
    row: &StoredNodeResult,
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
    let about = serde_json::from_str(&row.structured_json).unwrap_or_default();
    let mut would = match invoicing::would_then(db, task, &vars, &about) {
        Some((what, text)) => Would { what, text },
        None => would(db, task, &vars).ok()?,
    };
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
        to: Some(goes_to(db, task, &vars)),
        stored: recording::noted(&about).map(|kept| recording::did(&kept)),
        ..crate::examples::Act::default()
    })
}

/// What a row says beside the words of its step.
#[derive(Default)]
struct Noted<'a> {
    /// The answer of then, and what it was asked.
    then: Option<(&'a run_controls::FixtureResult, &'a str)>,
    kept: Option<serde_json::Value>,
    /// About the e-invoice that it would make.
    told: Option<serde_json::Value>,
    /// Why nobody knows yet whether the step could do it.
    open: Option<&'static str>,
}

/// The values without the number of the run, which is another one each time.
pub(super) fn in_any_run(vars: &HashMap<String, String>) -> HashMap<String, String> {
    let mut vars = vars.clone();
    vars.insert("run.id".into(), "run".into());
    vars
}

/// What a step works on that only confirms what it did. A confirmation of then
/// says nothing about another file, branch, project or job.
pub(super) fn target(
    db: &SqliteDb,
    task: &TaskInput,
    vars: &HashMap<String, String>,
) -> Option<String> {
    use crate::workflow::{GitHubOp, GitOp};
    let config = &task.node.config;
    let place = goes_to(db, task, vars);
    let vars = &in_any_run(vars);
    let parts = match task.node.kind {
        NodeKind::File => {
            let work = config.file.as_ref()?;
            // It tells about the rows of a table, and not only that it is done.
            if crate::file_step::keeps_records(&task.node) {
                return None;
            }
            let (place, _) = steps::file_place(db, task, vars).ok()?;
            let path = crate::paths::with_slashes(&place.path);
            serde_json::json!([work.action, path, work.replace])
        }
        NodeKind::Git => {
            let op = render_git_op(config.git_op.as_ref()?, vars).ok()?;
            let mut op = apply_git_branch_default(op, task);
            if let GitOp::Commit { message } = &mut op {
                message.clear();
            }
            serde_json::json!([place, op])
        }
        NodeKind::GitHub => {
            let mut op = exact::github_op(task, vars).ok()?;
            match &mut op {
                GitHubOp::CreatePr { title, body, .. } => {
                    title.clear();
                    body.clear();
                }
                GitHubOp::PostComment { body, .. } | GitHubOp::CommentIssue { body, .. } => {
                    body.clear();
                }
                GitHubOp::AnswerConversations { answers, .. } => answers.clear(),
                _ => {}
            }
            serde_json::json!([place, op, folder_of(task)])
        }
        _ => return None,
    };
    Some(parts.to_string())
}

/// The folder that a step works in: its own one, or that of the workflow.
fn folder_of(task: &TaskInput) -> String {
    let project = task.workflow_defaults.as_ref();
    let project = project.and_then(|defaults| defaults.repo_dir.as_deref());
    let mut folders = [task.node.config.working_dir.as_deref(), project].into_iter();
    let folder = folders.find_map(|dir| dir.map(str::trim).filter(|dir| !dir.is_empty()));
    crate::paths::with_slashes(Path::new(folder.unwrap_or_default()))
}

/// Whether the folder of a GitHub step may be opened to see its project. A test
/// on past work opens the one of then, and another one only after a yes.
fn may_see_project(db: &SqliteDb, task: &TaskInput) -> bool {
    let Some(trial) = &task.execution.trial else {
        return true;
    };
    let Some(example) = db.example(&trial.example_id).ok().flatten() else {
        return false;
    };
    if example.from_n8n.is_some() || trial.portable {
        return false;
    }
    let folder = folder_of(task);
    let own = example
        .answers
        .iter()
        .filter(|one| one.node_id == task.node.id);
    let mut then = own.filter_map(|one| {
        let target: serde_json::Value = serde_json::from_str(one.target.as_deref()?).ok()?;
        Some(target[2] == folder)
    });
    trial.allowed.may_read(&trial.example_id, &task.node.id) || then.any(|same| same)
}

/// Where a step sends or changes something, as far as its words do not say it:
/// the project, the folder, the key and the names beside an address. Two steps
/// with the same words and another one of these do not do the same.
fn goes_to(db: &SqliteDb, task: &TaskInput, vars: &HashMap<String, String>) -> String {
    let config = &task.node.config;
    match task.node.kind {
        NodeKind::GitHub if may_see_project(db, task) => match resolve_repo_root(task) {
            Ok(root) => crate::github::project_name(&root),
            Err(_) => folder_of(task),
        },
        NodeKind::GitHub | NodeKind::Git | NodeKind::Command => folder_of(task),
        NodeKind::Http => {
            let vars = &in_any_run(vars);
            let request = config.http.as_ref();
            let key = request.and_then(|request| request.auth.as_ref());
            let key = key.map(|auth| format!("With the key “{}”", auth.key().trim()));
            let headers = request.into_iter().flat_map(|request| &request.headers);
            let headers = headers.map(|pair| {
                let value = crate::prompt::render_prompt_lenient(&pair.value, vars);
                format!("{}: {}", pair.name.trim(), value.trim())
            });
            key.into_iter()
                .chain(headers)
                .collect::<Vec<_>>()
                .join("\n")
        }
        _ => String::new(),
    }
}

fn record(
    db: &SqliteDb,
    run_id: &str,
    node: &Node,
    reason: Reason,
    would: &Would,
    noted: Noted<'_>,
) -> TaskOutcome {
    let Noted {
        then,
        kept,
        told,
        open,
    } = noted;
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
    if unknown && kept.is_none() && told.is_none() {
        note_names(node, &answer, &mut about);
    }
    if let Some(why) = open {
        about["rehearsed"]["open"] = serde_json::json!(why);
    }
    if let Some((result, asked)) = then {
        about["asked"] = serde_json::json!(asked);
        about["stored"] = serde_json::json!(true);
        business_step::note_then(&result.structured, &mut about);
    }
    if let Some(kept) = kept {
        recording::note(&mut about, kept);
    }
    if let Some(told) = told {
        about[invoicing::KEPT] = told;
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

/// The steps after it can use more than its result. Without these names they
/// would fail, although a real run gives them.
fn note_names(node: &Node, answer: &str, about: &mut serde_json::Value) {
    let names = crate::rehearsal::names_of(node);
    if !names.is_empty() {
        about["rehearsed"]["names"] = serde_json::json!(names);
    }
    business_step::note_unknown(node, answer, about);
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
        Op::WorktreeAdd { path, branch } => (
            match branch.as_deref().map(str::trim) {
                None | Some("") => format!("Create the worktree {path}"),
                Some(branch) => format!("Create the worktree {path} with the branch {branch}"),
            },
            String::new(),
        ),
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
            draft,
        } => (
            match draft {
                false => format!("Open a pull request from {head} into {base}: {title}"),
                true => format!("Open a draft pull request from {head} into {base}: {title}"),
            },
            body.clone(),
        ),
        Op::PostComment { number, body } => {
            (format!("Comment on pull request {number}"), body.clone())
        }
        Op::CommentIssue { number, body } => (format!("Comment on issue {number}"), body.clone()),
        Op::RunWorkflow {
            workflow,
            git_ref,
            inputs,
            ..
        } => (
            match git_ref.trim() {
                "" => format!("Start {workflow} on GitHub"),
                git_ref => format!("Start {workflow} on GitHub, on {git_ref}"),
            },
            inputs
                .iter()
                .map(|(name, value)| format!("{name}: {value}"))
                .collect::<Vec<_>>()
                .join("\n"),
        ),
        Op::PushBranch { .. } => ("Push the current branch".into(), String::new()),
        Op::AskReview {
            number, reviewers, ..
        } => (
            match number {
                0 => "Ask for a review of the pull request of this branch".into(),
                number => format!("Ask for a review of pull request {number}"),
            },
            reviewers.trim().to_string(),
        ),
        Op::AnswerConversations {
            number, answers, ..
        } => (
            match number {
                0 => "Answer conversations of the pull request of this branch".into(),
                number => format!("Answer conversations of pull request {number}"),
            },
            crate::reviews::answers_in(answers).map_or_else(
                |_| answers.clone(),
                |all| {
                    let all = all.into_iter().map(|one| one.answer);
                    all.filter(|one| !one.is_empty())
                        .collect::<Vec<_>>()
                        .join("\n\n")
                },
            ),
        ),
        _ => ("Read from GitHub".into(), String::new()),
    };
    Would { what, text }
}
