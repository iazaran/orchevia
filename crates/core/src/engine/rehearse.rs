//! What a step would have done, for a run that is a rehearsal. The rules are
//! in `rehearsal.rs`.

use super::*;
use crate::rehearsal::Reason;

/// The longest text of a step that was only shown.
const MAX_SHOWN_CHARS: usize = 8_000;

/// One line that says what a step would do, and the text it would do it with.
struct Would {
    what: String,
    text: String,
}

/// Why this step is only shown in this run. `None`: do it.
pub(super) fn reason(db: &SqliteDb, task: &TaskInput) -> Option<Reason> {
    let options = &task.execution.options;
    if !options.rehearsal {
        return None;
    }
    let profile = (task.node.kind == NodeKind::Agent)
        .then_some(task.node.config.agent_profile_id.as_deref())
        .flatten()
        .and_then(|id| db.get_effective_agent_profile(id).ok().flatten());
    let reason = crate::rehearsal::shown(&task.node, profile.as_ref());
    reason.or_else(|| {
        let unknown = crate::rehearsal::unknown_answers(&db.list_node_results(&task.run_id).ok()?);
        crate::rehearsal::depends(&task.node, &unknown).then_some(Reason::Depends)
    })
}

/// Record what the step would have done. It counts as done, so the steps after
/// it go on.
pub(super) fn show(db: &SqliteDb, task: &TaskInput, reason: Reason) -> TaskOutcome {
    let vars = build_vars(
        db,
        &task.workflow_id,
        &task.workflow_name,
        &task.run_id,
        &task.inputs,
    )
    .map_err(|error| error.to_string());
    let would = vars.and_then(|mut vars| {
        if task.node.kind == NodeKind::Command {
            // As the command itself would get them.
            let outside = task.outside();
            crate::watch::outside_in_script(&task.node, &outside)?;
            crate::watch::tame_outside(&mut vars, &outside);
        }
        would(db, task, &vars)
    });
    match would {
        Ok(would) => record(db, &task.run_id, &task.node, reason, &would),
        // What a real run would stop at too.
        Err(problem) => {
            let row =
                NewNodeResult::simple(&task.run_id, &task.node.id, "failed", None, Some(&problem));
            let _ = db.record_node_result(row);
            TaskOutcome::Failed
        }
    }
}

/// The approval of a rehearsal: the person sees the question, and it goes on.
pub(super) fn show_approval(db: &SqliteDb, run_id: &str, node: &Node, question: &str) {
    let would = Would {
        what: "Ask you before it goes on".into(),
        text: question.into(),
    };
    record(db, run_id, node, Reason::Asks, &would);
}

fn record(db: &SqliteDb, run_id: &str, node: &Node, reason: Reason, would: &Would) -> TaskOutcome {
    let label = node.label.as_deref().unwrap_or("").trim();
    let label = if label.is_empty() { &node.id } else { label };
    // A message is its own answer, and waiting or asking has none.
    let (answer, unknown) = match node.kind {
        NodeKind::Message => (would.text.clone(), false),
        NodeKind::Wait | NodeKind::Approval => (String::new(), false),
        _ => (crate::rehearsal::no_answer(label), true),
    };
    let about = serde_json::json!({
        "rehearsed": {
            "reason": reason,
            "what": shorten(&would.what, 300),
            "text": shorten(&would.text, MAX_SHOWN_CHARS),
            "unknown": unknown,
        },
        // No AI was asked, so it uses up none of the allowed attempts.
        "notDispatched": true,
    });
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
    let render = |text: Option<&String>| {
        crate::prompt::render_prompt_strict(text.map_or("", String::as_str), vars)
    };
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
        NodeKind::Message => {
            let title = render(config.subject.as_ref())?;
            let text = render(config.message.as_ref())?;
            if text.trim().is_empty() {
                return Err("The message is empty, so it would not be sent.".into());
            }
            let title = title.split_whitespace().collect::<Vec<_>>().join(" ");
            let title = if title.is_empty() {
                task.workflow_name.clone()
            } else {
                title
            };
            let place = match config.send_to.as_deref().unwrap_or("").trim() {
                "" => "your Inbox and every service that is on".to_string(),
                "inbox" => "your Inbox".to_string(),
                id => crate::notify::service_name(db, id)
                    .unwrap_or_else(|| "a service that is not set up".into()),
            };
            Would {
                what: format!("Send “{title}” to {place}"),
                text: text.trim().to_string(),
            }
        }
        NodeKind::Http => {
            let request = config.http.as_ref().ok_or("This step has no address.")?;
            let (address, content) = crate::web_request::preview(request, vars)?;
            Would {
                what: format!("{} {address}", request.method.name()),
                text: content,
            }
        }
        NodeKind::Command => {
            let (program, args) = command_invocation(task, vars, true)?;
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
        NodeKind::Git => git(&render_git_op(
            config.git_op.as_ref().ok_or("Git node has no operation.")?,
            vars,
        )?),
        NodeKind::GitHub => {
            let op = config
                .github_op
                .as_ref()
                .ok_or("GitHub node has no operation.")?;
            github(&render_github_op(
                &resolve_pr_number(op, &task.inputs)?,
                vars,
            )?)
        }
        NodeKind::Agent => Would {
            what: "Ask the AI".into(),
            text: render_prompt(config.prompt.as_deref().unwrap_or(""), vars).0,
        },
        NodeKind::Data => plain("Work on a list"),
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
