//! A rehearsal (v1.2.0): the run reads real data and asks the real AI, but
//! nothing is sent, published or changed. A step that would do so is only
//! shown, with what it would have done. Mirrored in `src/lib/rehearsal.ts`;
//! `src/test/rehearsal.json` pins both.

use crate::agents::{AdapterKind, AgentProfile};
use crate::db::StoredNodeResult;
use crate::workflow::{program_name, GitHubOp, GitOp, Node, NodeKind};
use serde::Serialize;
use std::collections::{HashMap, HashSet};

/// Why a rehearsal only shows a step.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Reason {
    /// It asks the person, who is there now anyway.
    Asks,
    Waits,
    Sends,
    /// It changes files or a repository, or nobody can tell.
    Changes,
    /// An app may do anything with what it gets.
    App,
    /// This AI program has no way to only read.
    Program,
    /// It works with the answer of a step that was only shown.
    Depends,
}

/// The tools that Claude Code may use in a rehearsal.
const READING_TOOLS: &str = "Read,Glob,Grep,WebSearch,WebFetch";

/// What a rehearsal tells an AI step, last in its prompt.
pub const NOTE: &str = "\n\n## This is a rehearsal\n\nYou can read, but you cannot change files, run commands or send anything. Do as much of the work as reading allows. Where you would change or send something, do not try: write exactly what you would change or send instead, so that a person can judge it.";

/// Commands that only read, whatever their arguments are. Anything else counts
/// as a change unless the person marked the step.
fn only_reads(executable: &str, args: &[String]) -> bool {
    let words: Vec<&str> = args.iter().map(|arg| arg.trim()).collect();
    let first = words.first().copied().unwrap_or("");
    let second = words.get(1).copied().unwrap_or("");
    // A path can lead to any program with that name. These options write what
    // the command shows into a file, or open it somewhere else.
    if executable.contains(['/', '\\'])
        || words
            .iter()
            .any(|word| word.starts_with("--output") || *word == "--web" || *word == "-w")
    {
        return false;
    }
    match program_name(executable).as_str() {
        "ls" | "cat" | "head" | "tail" | "wc" | "pwd" | "whoami" | "uname" | "df" | "du"
        | "echo" => true,
        "git" => matches!(
            first,
            "status" | "diff" | "log" | "show" | "rev-parse" | "ls-files" | "blame" | "shortlog"
        ),
        "gh" => matches!(
            (first, second),
            ("pr", "view" | "diff" | "list" | "checks" | "status")
                | ("issue", "view" | "list" | "status")
                | ("run", "view" | "list")
                | ("repo", "view" | "list")
                | ("release", "view" | "list")
        ),
        _ => false,
    }
}

/// Why this step is only shown. `None`: a rehearsal really does it.
pub fn shown(node: &Node, profile: Option<&AgentProfile>) -> Option<Reason> {
    let config = &node.config;
    let marked = config.only_reads == Some(true);
    match node.kind {
        NodeKind::Start
        | NodeKind::End
        | NodeKind::Condition
        | NodeKind::Data
        | NodeKind::Ticket
        // Its steps are rehearsed one by one.
        | NodeKind::Workflow => None,
        NodeKind::Approval => Some(Reason::Asks),
        NodeKind::Wait => Some(Reason::Waits),
        NodeKind::Message => Some(Reason::Sends),
        NodeKind::Http => {
            let reads = marked
                || (config.publishes != Some(true)
                    && config
                        .http
                        .as_ref()
                        .is_none_or(|http| http.method == crate::web_request::Method::Get));
            (!reads).then_some(Reason::Sends)
        }
        NodeKind::Command => {
            let reads = marked
                || (config.script_file.is_none()
                    && config.publishes != Some(true)
                    && only_reads(config.executable.as_deref().unwrap_or(""), &config.args));
            (!reads).then_some(Reason::Changes)
        }
        NodeKind::Mcp => (!marked).then_some(Reason::App),
        NodeKind::Git => matches!(
            config.git_op,
            Some(
                GitOp::BranchCreate { .. }
                    | GitOp::Checkout { .. }
                    | GitOp::Stage { .. }
                    | GitOp::Commit { .. }
                    | GitOp::WorktreeAdd { .. }
                    | GitOp::WorktreeRemove { .. }
            )
        )
        .then_some(Reason::Changes),
        NodeKind::GitHub => matches!(
            config.github_op,
            Some(
                GitHubOp::CreatePr { .. }
                    | GitHubOp::PostComment { .. }
                    | GitHubOp::CommentIssue { .. }
                    | GitHubOp::RunWorkflow { .. }
            )
        )
        .then_some(Reason::Sends),
        NodeKind::Agent => profile
            .is_some_and(|profile| !can_only_read(profile))
            .then_some(Reason::Program),
    }
}

/// Whether Orchevia can hold this AI to reading.
pub fn can_only_read(profile: &AgentProfile) -> bool {
    matches!(
        profile.adapter,
        AdapterKind::Direct | AdapterKind::Claude | AdapterKind::Codex
    )
}

/// The profile of an AI step in a rehearsal: it reads files and web pages, and
/// has no apps, no commands and none of its own arguments.
pub fn reading_profile(profile: AgentProfile) -> Option<AgentProfile> {
    if !can_only_read(&profile) {
        return None;
    }
    let (connection, skills) = (profile.connection.clone(), profile.skills.clone());
    let mut reads = crate::run_memory::summarizer_profile(profile);
    reads.skills = skills;
    match reads.adapter {
        AdapterKind::Direct => {
            reads.connection = connection.map(|mut connection| {
                let web = connection.web;
                connection.only_reads();
                connection.web = web;
                connection
            });
        }
        AdapterKind::Claude => {
            reads.extra_args = [
                "--tools",
                READING_TOOLS,
                "--allowedTools",
                READING_TOOLS,
                "--strict-mcp-config",
            ]
            .map(String::from)
            .to_vec();
        }
        // Its own settings name the apps it may use.
        AdapterKind::Codex => reads.extra_args.push("--ignore-user-config".into()),
        _ => {}
    }
    Some(reads)
}

/// A step that was only shown, and whose answer nobody knows.
pub fn has_no_answer(row: &StoredNodeResult) -> bool {
    serde_json::from_str::<serde_json::Value>(&row.structured_json)
        .is_ok_and(|about| about["rehearsed"]["unknown"] == true)
}

/// The steps that were only shown and whose answer nobody knows.
pub fn unknown_answers(rows: &[StoredNodeResult]) -> HashSet<String> {
    let mut latest: HashMap<&str, &StoredNodeResult> = HashMap::new();
    for row in rows {
        latest.insert(&row.node_id, row);
    }
    latest
        .into_iter()
        .filter(|(_, row)| has_no_answer(row))
        .map(|(id, _)| id.to_string())
        .collect()
}

/// Whether a step uses the answer of one of `unknown`. An AI step can work
/// with a note instead, and a condition with whether the step succeeded.
pub fn depends(node: &Node, unknown: &HashSet<String>) -> bool {
    if unknown.is_empty() || matches!(node.kind, NodeKind::Agent | NodeKind::Condition) {
        return false;
    }
    let text = serde_json::to_string(&node.config).unwrap_or_default();
    crate::prompt::referenced_variables(&text)
        .iter()
        .filter_map(|name| name.strip_prefix("node."))
        .any(|name| {
            let (id, field) = name.split_once('.').unwrap_or((name, "output"));
            field == "output" && unknown.contains(id)
        })
}

/// What the steps after a step that was only shown read as its answer.
pub fn no_answer(label: &str) -> String {
    format!("(Only a real run knows the answer of “{label}”.)")
}

#[cfg(test)]
mod tests {
    use super::*;

    fn cases() -> serde_json::Value {
        serde_json::from_str(include_str!("../../../src/test/rehearsal.json")).unwrap()
    }

    #[test]
    fn the_app_and_the_engine_agree_on_what_is_only_shown() {
        for case in cases()["steps"].as_array().unwrap() {
            let node: Node = serde_json::from_value(serde_json::json!({
                "id": "step", "type": case["type"], "config": case["config"],
            }))
            .unwrap();
            let profile = case["adapter"].as_str().map(|adapter| {
                serde_json::from_value(
                    serde_json::json!({"id": "p", "name": "P", "adapter": adapter}),
                )
                .unwrap()
            });
            let why = serde_json::to_value(shown(&node, profile.as_ref())).unwrap();
            assert_eq!(why, case["shown"], "{case}");
        }
    }

    #[test]
    fn an_ai_can_only_read() {
        let profile = |value: serde_json::Value| -> AgentProfile {
            let mut all = serde_json::json!({"id": "p", "name": "P"});
            all.as_object_mut()
                .unwrap()
                .extend(value.as_object().unwrap().clone());
            serde_json::from_value(all).unwrap()
        };
        let claude = reading_profile(profile(serde_json::json!({
            "adapter": "claude", "permissionLevel": "fullAccess",
            "extraArgs": ["--dangerously-skip-permissions", "--mcp-config", "all.json"],
            "browser": true,
        })))
        .unwrap();
        let spec = crate::agents::build_agent_command(&claude, "Hi", None).unwrap();
        let line = spec.args.join(" ");
        assert!(line.contains(&format!("--tools {READING_TOOLS}")), "{line}");
        assert!(line.contains("--strict-mcp-config"), "{line}");
        for word in ["dangerously", "bypass", "all.json", "--chrome"] {
            assert!(!line.contains(word), "{line}");
        }
        let codex = reading_profile(profile(serde_json::json!({
            "adapter": "codex", "permissionLevel": "fullAccess",
        })))
        .unwrap();
        let spec = crate::agents::build_agent_command(&codex, "Hi", None).unwrap();
        let line = spec.args.join(" ");
        assert!(line.contains("--sandbox read-only"), "{line}");
        assert!(line.contains("--ignore-user-config"), "{line}");
        assert!(!line.contains("dangerously"), "{line}");
        let direct = reading_profile(profile(serde_json::json!({
            "adapter": "direct", "model": "m",
            "connection": {"service": "anthropic", "key": "k", "files": "write", "web": true,
                "apps": ["notion"]},
        })))
        .unwrap()
        .connection
        .unwrap();
        assert_eq!(direct.files, crate::direct::FileAccess::Read);
        assert!(direct.web && direct.apps.is_empty());
        assert!(reading_profile(profile(serde_json::json!({"adapter": "gemini"}))).is_none());
    }

    #[test]
    fn a_step_that_needs_an_unknown_answer_is_found() {
        let node = |kind: &str, config: serde_json::Value| -> Node {
            serde_json::from_value(serde_json::json!({"id": "n", "type": kind, "config": config}))
                .unwrap()
        };
        let unknown = HashSet::from(["create".to_string()]);
        let reads = |text: &str| serde_json::json!({"executable": "echo", "args": [text]});
        assert!(depends(
            &node("command", reads("{{node.create}}")),
            &unknown
        ));
        assert!(depends(
            &node("command", reads("{{node.create.output}}")),
            &unknown
        ));
        for known in [
            "{{node.create.status}}",
            "{{node.other}}",
            "\\{{node.create}}",
        ] {
            assert!(
                !depends(&node("command", reads(known)), &unknown),
                "{known}"
            );
        }
        assert!(!depends(
            &node("agent", serde_json::json!({"prompt": "{{node.create}}"})),
            &unknown
        ));
    }
}
