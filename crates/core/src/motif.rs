//! Motif is an ordinary scheduled workflow. Its Git step reads a bounded
//! snapshot and records the source keys along with the existing step result.
use crate::agents::{AdapterKind, AgentProfile};
use crate::workflow::{GitOp, NodeKind, Workflow};
use crate::SqliteDb;
use chrono::Utc;
use std::collections::{HashMap, HashSet};

pub(crate) const READY: &str = "## Changes to summarize";

pub(crate) fn enabled(w: &Workflow) -> bool {
    w.nodes
        .iter()
        .any(|n| n.kind == NodeKind::Git && n.config.git_op == Some(GitOp::Activity))
}

fn input<'a>(values: &'a HashMap<String, String>, key: &str) -> &'a str {
    values.get(key).map(|s| s.trim()).unwrap_or_default()
}

fn github_project(name: &str) -> bool {
    let mut parts = name.split('/');
    let valid = |s: &str| {
        !s.is_empty()
            && s.len() <= 100
            && !matches!(s, "." | "..")
            && s.bytes()
                .all(|b| b.is_ascii_alphanumeric() || b"-_.".contains(&b))
    };
    matches!((parts.next(),parts.next(),parts.next()),(Some(a),Some(b),None) if valid(a)&&valid(b))
}

pub(crate) fn allowance(values: &HashMap<String, String>) -> Result<u32, String> {
    values.get("motifLimit").map_or(Ok(0), |s| {
        s.trim()
            .parse::<u32>()
            .ok()
            .filter(|v| *v <= 24)
            .ok_or_else(|| "Set a Motif summary limit from 0 to 24.".into())
    })
}

pub(crate) fn validate(w: &Workflow, values: &HashMap<String, String>) -> Result<(), String> {
    for key in ["motifGitHub", "motifWorkflow", "motifLimit"] {
        if !input(values, key).is_empty() && !w.inputs.iter().any(|i| i.name == key) {
            return Err(format!("Declare {key} in the workflow before using it."));
        }
    }
    let github = input(values, "motifGitHub");
    if !github.is_empty() && !github_project(github) {
        return Err("Choose a GitHub repository as owner/repository or leave it blank.".into());
    }
    let history = input(values, "motifWorkflow");
    if !history.is_empty() && history == w.id {
        return Err("Choose another workflow for Motif history.".into());
    }
    allowance(values)?;
    let mut agents = 0;
    let mut sources = 0;
    for node in &w.nodes {
        let c = &node.config;
        match node.kind {
            NodeKind::Start | NodeKind::End | NodeKind::Condition => {}
            NodeKind::Git if c.git_op == Some(GitOp::Activity) => sources += 1,
            NodeKind::Agent
                if c.session_group.is_none()
                    && c.ask_questions != Some(true)
                    && c.retry.is_none()
                    && c.max_visits.unwrap_or(1) == 1
                    && c.include_memory == Some(false)
                    && c.second_opinion.is_none() =>
            {
                agents += 1;
            }
            _ => {
                return Err("Motif allows only a read-only activity check, conditions and one fresh summary without memory, questions or retries.".into());
            }
        }
    }
    if sources != 1 || agents > 1 {
        return Err("Use one activity source and at most one summary in a Motif workflow.".into());
    }
    Ok(())
}

/// The summarizer gets data on stdin, with its model and reasoning choices
/// preserved. Drop inherited abilities, tools, browser and arbitrary arguments.
pub(crate) fn restricted(profile: AgentProfile) -> Result<AgentProfile, String> {
    if profile.adapter != AdapterKind::Claude
        || std::path::Path::new(&profile.effective_executable())
            .file_name()
            .and_then(|v| v.to_str())
            != Some("claude")
    {
        return Err("A summary by Motif needs an AI of Claude Code that starts the program claude. Choose the local report of Motif to do without an AI.".into());
    }
    let mut safe = crate::run_memory::summarizer_profile(profile);
    // Claude sends its working directory with the prompt even in safe
    // mode. Never expose the selected repository or profile directory.
    safe.working_dir_mode = crate::agents::WorkingDirMode::Profile;
    safe.working_dir = Some(std::path::MAIN_SEPARATOR_STR.to_string());
    safe.extra_args.extend(
        [
            "--safe-mode",
            "--no-session-persistence",
            "--mcp-config",
            r#"{"mcpServers":{}}"#,
        ]
        .map(str::to_string),
    );
    Ok(safe)
}

// Do not allow source text to introduce Markdown, links or workflow syntax.
fn title(text: &str) -> String {
    text.chars()
        .take(120)
        .map(|c| {
            if c.is_alphanumeric() || " -_.,!?()/".contains(c) {
                c
            } else {
                ' '
            }
        })
        .collect::<String>()
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
}

pub(crate) fn collect(
    db: &SqliteDb,
    workflow: &str,
    node: &str,
    root: &str,
    inputs: &HashMap<String, String>,
) -> Result<(String, String), String> {
    let gh = input(inputs, "motifGitHub");
    let history = input(inputs, "motifWorkflow");
    let scope = serde_json::json!([root, gh, history]).to_string();
    let previous = db
        .motif_checkpoint(workflow, node, &scope)
        .map_err(|e| e.to_string())?;
    let seen: HashSet<String> = previous
        .as_deref()
        .map(serde_json::from_str)
        .transpose()
        .map_err(|e| e.to_string())?
        .unwrap_or_default();
    let mut keys = Vec::new();
    let mut items = Vec::new();
    let mut add = |key: String, line: String| {
        if !seen.contains(&key) {
            items.push(line);
        }
        keys.push(key);
    };
    let commits = crate::git::git(
        root,
        &[
            "--no-pager",
            "log",
            "--no-show-signature",
            "-21",
            "--format=%H%x09%s",
            "HEAD",
            "--",
        ],
        15,
    )
    .map_err(|_| "Git history unavailable. Check the repository and its current branch.")?;
    let mut limited = commits.lines().count() > 20;
    for row in commits.lines().take(20) {
        let (id, subject) = row
            .split_once('\t')
            .ok_or("Incomplete Git history. Try again.")?;
        if id.len() < 12 || !id.bytes().all(|b| b.is_ascii_hexdigit()) {
            return Err("Incomplete Git history. Try again.".into());
        }
        add(
            format!("git:{id}"),
            format!("| Commit | {} | `{}` |", title(subject), &id[..12]),
        );
    }
    if !history.is_empty() {
        if history == workflow
            || db
                .get_workflow(history)
                .map_err(|e| e.to_string())?
                .is_none()
        {
            return Err(
                "Run history unavailable. Choose another existing workflow ID or clear the source."
                    .into(),
            );
        }
        let rows = db.motif_history(history).map_err(|e| e.to_string())?;
        limited |= rows.len() > 20;
        for (id, status, date) in rows.into_iter().take(20) {
            add(
                format!("run:{id}"),
                format!(
                    "| Run | {} · {} | `{}` |",
                    title(&status),
                    chrono::DateTime::parse_from_rfc3339(&date)
                        .map(|at| at
                            .with_timezone(&Utc)
                            .format("%Y-%m-%d %H:%M UTC")
                            .to_string())
                        .unwrap_or_else(|_| "time unavailable".into()),
                    title(&id)
                ),
            );
        }
    }
    if !gh.is_empty() {
        if !github_project(gh) {
            return Err("Invalid GitHub repository.".into());
        }
        let route = format!("repos/{gh}/pulls?state=all&sort=updated&direction=desc&per_page=21");
        let pulls = crate::github::GhRunner {timeout_secs:15,..Default::default()}.run(
            root,
            &[
                "api",
                "--hostname",
                "github.com",
                "--method",
                "GET",
                &route,
                "--jq",
                "[.[] | {number,title,state,updated_at}]",
            ],
        ).map_err(|_| "GitHub unavailable. Check the selected repository and gh sign-in, or clear the GitHub source.")?;
        #[derive(serde::Deserialize)]
        struct Pull {
            number: u64,
            title: String,
            state: String,
            updated_at: String,
        }
        let pulls: Vec<Pull> = serde_json::from_str(&pulls)
            .map_err(|_| "GitHub returned incomplete pull request data.")?;
        limited |= pulls.len() > 20;
        for pull in pulls.into_iter().take(20) {
            let n = pull.number;
            add(
                format!("pr:{n}:{}", pull.updated_at),
                format!(
                    "| Pull request | {} · {} | [#{n}](https://github.com/{gh}/pull/{n}) |",
                    title(&pull.title),
                    title(&pull.state)
                ),
            );
        }
    }
    let limit = allowance(inputs)?;
    let allowed = limit > 0
        && db
            .motif_attempts(workflow, Utc::now() - chrono::Duration::hours(24))
            .map_err(|e| e.to_string())?
            < limit;
    let mut text = if items.is_empty() {
        "**No changes since the last successful check.** No AI summary requested.".to_owned()
    } else {
        let count = items.len();
        let noun = if count == 1 { "item" } else { "items" };
        let heading = if previous.is_some() {
            format!("{count} new or updated {noun}")
        } else {
            format!("{count} {noun} in the first snapshot")
        };
        let mut text = format!(
            "**{heading}**\n\n| Source | Activity | Evidence |\n| --- | --- | --- |\n{}",
            items.join("\n")
        );
        if allowed {
            text.insert_str(0, &format!("{READY}\n\n"));
        } else if inputs.contains_key("motifLimit") {
            text.push_str(if limit == 0 {
                "\n\nAI summary disabled."
            } else {
                "\n\nAI summary skipped. The 24-hour limit was reached."
            });
        }
        text
    };
    if limited {
        text.push_str(
            "\n\nLimited to the latest 20 records per source. Older changes may be missing.",
        );
    }
    let data = serde_json::json!({"motifScope":scope,"motifKeys":keys,"motifSummary":allowed&&!items.is_empty()});
    Ok((text, data.to_string()))
}

/// Check again at the call boundary. A changed condition or recovery must
/// never turn an empty or limited check into a billable attempt.
pub(crate) fn allow_summary(
    db: &SqliteDb,
    workflow: &str,
    run: &str,
    inputs: &HashMap<String, String>,
) -> Result<(), String> {
    let limit = allowance(inputs)?;
    let allowed = db
        .list_node_results(run)
        .map_err(|e| e.to_string())?
        .iter()
        .any(|row| {
            row.status == "succeeded"
                && serde_json::from_str::<serde_json::Value>(&row.structured_json).is_ok_and(|v| {
                    v["provenance"] == "git"
                        && v["motifSummary"] == true
                        && v["reusedFrom"].is_null()
                })
        });
    if !allowed
        || db
            .motif_attempts(workflow, Utc::now() - chrono::Duration::hours(24))
            .map_err(|e| e.to_string())?
            >= limit
    {
        return Err("No fresh changes or Motif summary allowance exhausted.".into());
    }
    Ok(())
}
