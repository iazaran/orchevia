//! Workflow domain model: serializable, versioned, canvas-independent.
//!
//! The persisted workflow definition is the source of truth. Visual positions
//! are stored alongside nodes but execution semantics depend only on the
//! graph (nodes + edges), never on coordinates.

use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};

/// Current workflow schema version. Bump when making breaking changes and
/// add a migration in [`migrate_workflow_json`].
pub const CURRENT_SCHEMA_VERSION: u32 = 6;

/// Upper bound for any node/profile timeout (12 h). Long AI implementations
/// need hours; the bound still guarantees termination. Per-node
/// `extend_on_output` additionally slides the deadline while output flows.
pub const MAX_TIMEOUT_SECS: u64 = 43_200;

/// A workflow definition.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Workflow {
    pub schema_version: u32,
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub nodes: Vec<Node>,
    #[serde(default)]
    pub edges: Vec<Edge>,
    /// Typed workflow inputs available as `{{input.<name>}}` (Milestone 3).
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub inputs: Vec<WorkflowInput>,
    /// Workflow-level defaults so Git/GitHub nodes don't repeat the same
    /// repository and branch on every node. Node config always wins when set.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub defaults: Option<WorkflowDefaults>,
    /// Saved, optional workflow-wide usage controls (v0.1.14). Absent
    /// preserves ordinary execution; only the Agent-attempt budget is
    /// hard-enforced, the rest is advisory guidance for the CLIs.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub limits: Option<crate::run_controls::WorkflowLimits>,
}

/// Repository/branch defaults shared by a workflow's Git/GitHub nodes.
#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkflowDefaults {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub repo_dir: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub branch: Option<String>,
    /// The memory runs continue unless the start form picks another (v0.5.0).
    /// May use `{{input.…}}` and `{{workflow.name}}`, e.g. `Epic {{input.epic}}`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub memory: Option<String>,
    /// Each run works in its own Git worktree of the project folder's
    /// repository (v1.1.0). Off unless the person or a template sets it.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub worktree: bool,
    /// That worktree starts from the newest state on the server (v1.3.0),
    /// which Orchevia fetches first.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub worktree_fresh: bool,
    /// The language of what its AI steps write (v1.2.0, `answer_language.rs`):
    /// `automatic`, or the code of a language of the app. Absent: a question
    /// says nothing about it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub language: Option<String>,
    /// What every AI of this workflow keeps to (v1.3.0, `ai_rules.rs`). It goes
    /// before the task of each AI step.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ai_rules: Option<String>,
}

/// A declared workflow input.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkflowInput {
    pub name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub label: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub default: Option<String>,
    #[serde(default)]
    pub required: bool,
    /// Help shown under the field when a run starts (v0.4.0).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub description: Option<String>,
    /// A long value (a brief, notes, a list): the start form shows a text area.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub multiline: bool,
    /// The values a run may use: the start form offers a choice, and a run
    /// with any other value is refused.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub options: Vec<String>,
    /// What the value names (v0.5.2): `file`, `files` or `folder` give the
    /// start form a Browse button, and a run refuses a full path that is not
    /// there. `files` holds a list (`input_files`). Absent means text. A string, so an unknown kind is a validation
    /// message rather than a document that cannot be read.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub kind: Option<String>,
}

/// The kinds a workflow input may name (mirrored in `workflow.ts`).
pub const INPUT_KINDS: [&str; 3] = ["file", "files", "folder"];
/// The most files that one input can name (mirrored in `workflow.ts`).
pub const MAX_INPUT_FILES: usize = 200;

/// The files that an input of kind `files` names: a list, as the start form,
/// a watcher or a step gives it, or one path in each line, as people type it.
pub fn input_files(value: &str) -> Vec<String> {
    let given = crate::file_step::listed(value)
        .unwrap_or_else(|| value.lines().map(str::to_string).collect());
    let mut files: Vec<String> = Vec::new();
    for path in given {
        if !path.trim().is_empty() && !files.contains(&path) {
            files.push(path);
        }
    }
    files
}

/// How a run keeps them: as a list, or nothing (`fileList` in `workflow.ts`).
pub fn file_list(files: &[String]) -> String {
    if files.is_empty() {
        return String::new();
    }
    serde_json::json!(files).to_string()
}

impl WorkflowInput {
    /// What people call it: its label, or its name when it has none.
    pub fn shown_name(&self) -> &str {
        let label = self.label.as_deref().map(str::trim);
        label
            .filter(|label| !label.is_empty())
            .unwrap_or(&self.name)
    }

    /// `file`, `files` or `folder` when the input names paths on this computer.
    pub fn path_kind(&self) -> Option<&str> {
        self.kind
            .as_deref()
            .map(str::trim)
            .filter(|kind| INPUT_KINDS.contains(kind))
    }

    /// The paths in a value of this input. None for an input that is a text.
    pub fn paths_in(&self, value: &str) -> Vec<String> {
        match self.path_kind() {
            Some("files") => input_files(value),
            Some(_) if !value.trim().is_empty() => vec![value.to_string()],
            _ => Vec::new(),
        }
    }
}

/// A path as typed or pasted, cleaned the same way on both sides
/// (`normalizePathInput` in `workflow.ts`): trimmed, one pair of surrounding
/// quotes removed (file managers copy `'/my file.pdf'`), and a `file://` URI
/// for this computer turned into its path. A URI that does not decode, or
/// names another computer, stays as it was.
pub fn normalize_path_input(value: &str) -> String {
    from_uri(unquoted(value.trim()).trim())
}

/// What a typed or pasted path says, with nothing taken from the path itself
/// (`exactPathInput` in `workflow.ts`): no quotes around it, no `file://`, no
/// spaces in front of a full path, and not the line break that a program prints
/// after it. A space at its end stays, because with it another file is meant.
pub fn exact_path_input(value: &str) -> String {
    let path = unquoted(value.trim());
    if path.trim().starts_with("file://") {
        return from_uri(path.trim());
    }
    let path = if path == value.trim() {
        value.trim_end_matches(['\r', '\n'])
    } else {
        path
    };
    let start = path.trim_start();
    let has_drive = matches!(start.as_bytes(), [letter, b':', b'/' | b'\\', ..]
        if letter.is_ascii_alphabetic());
    let has_root = ["/", "\\\\", "~/"]
        .iter()
        .any(|root| start.starts_with(root));
    if has_drive || has_root { start } else { path }.to_string()
}

/// Without one pair of quotes around it.
fn unquoted(text: &str) -> &str {
    let inside = |quote| text.strip_prefix(quote)?.strip_suffix(quote);
    inside('\'').or_else(|| inside('"')).unwrap_or(text)
}

/// A `file://` address of this computer as a path, and any other text as it is.
fn from_uri(text: &str) -> String {
    let Some(rest) = text.strip_prefix("file://") else {
        return text.to_string();
    };
    let rest = rest.strip_prefix("localhost").unwrap_or(rest);
    // `file://server/share/a.pdf` names another computer: left as typed, so
    // it never turns into a relative path on this one.
    if !rest.starts_with('/') {
        return text.to_string();
    }
    let Some(decoded) = percent_decode(rest) else {
        return text.to_string();
    };
    // `file:///C:/Users/me/a.txt` names `C:/Users/me/a.txt`.
    let bytes = decoded.as_bytes();
    if bytes.len() >= 4
        && bytes[0] == b'/'
        && bytes[1].is_ascii_alphabetic()
        && bytes[2] == b':'
        && (bytes[3] == b'/' || bytes[3] == b'\\')
    {
        return decoded[1..].to_string();
    }
    decoded
}

/// `%XX` escapes as UTF-8; `None` for a bad escape or bytes that are not UTF-8.
pub(crate) fn percent_decode(text: &str) -> Option<String> {
    let bytes = text.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' {
            let hex = bytes.get(i + 1..i + 3)?;
            if !hex.iter().all(u8::is_ascii_hexdigit) {
                return None;
            }
            out.push(u8::from_str_radix(std::str::from_utf8(hex).ok()?, 16).ok()?);
            i += 3;
        } else {
            out.push(bytes[i]);
            i += 1;
        }
    }
    String::from_utf8(out).ok()
}

/// Bounds for input help text and choices (mirrored in `workflow.ts`).
pub const MAX_INPUT_DESCRIPTION_CHARS: usize = 500;
pub const MAX_INPUT_OPTIONS: usize = 50;
pub const MAX_INPUT_OPTION_CHARS: usize = 200;

/// Why an input's help text or choices cannot be saved, if they cannot.
pub fn input_settings_problem(input: &WorkflowInput) -> Option<String> {
    let name = &input.name;
    if let Some(kind) = input.kind.as_deref() {
        let Some(kind) = input.path_kind() else {
            return Some(format!(
                "Input '{name}' asks for '{}'; use file, files, folder or leave it as text.",
                kind.trim()
            ));
        };
        let kind = match kind {
            "files" => "files".to_string(),
            one => format!("a {one}"),
        };
        if !input.options.is_empty() {
            return Some(format!(
                "Input '{name}' asks for {kind}, so it cannot also offer choices."
            ));
        }
        if input.multiline {
            return Some(format!(
                "Input '{name}' asks for {kind}, so it cannot also be long text."
            ));
        }
    }
    if input
        .description
        .as_deref()
        .is_some_and(|d| d.chars().count() > MAX_INPUT_DESCRIPTION_CHARS)
    {
        return Some(format!(
            "Input '{name}' help text must be at most {MAX_INPUT_DESCRIPTION_CHARS} characters."
        ));
    }
    if input.options.len() > MAX_INPUT_OPTIONS {
        return Some(format!(
            "Input '{name}' can offer at most {MAX_INPUT_OPTIONS} choices."
        ));
    }
    let mut seen = std::collections::HashSet::new();
    for option in &input.options {
        let trimmed = option.trim();
        if trimmed.is_empty() {
            return Some(format!("Input '{name}' has a blank choice."));
        }
        if option.chars().count() > MAX_INPUT_OPTION_CHARS {
            return Some(format!(
                "Input '{name}' choices must be at most {MAX_INPUT_OPTION_CHARS} characters."
            ));
        }
        if !seen.insert(trimmed) {
            return Some(format!(
                "Input '{name}' lists the choice '{trimmed}' twice."
            ));
        }
    }
    if let Some(default) = input.default.as_deref().map(str::trim) {
        if !default.is_empty()
            && !input.options.is_empty()
            && !input.options.iter().any(|o| o.trim() == default)
        {
            return Some(format!(
                "Input '{name}' defaults to '{default}', which is not one of its choices."
            ));
        }
    }
    None
}

/// A value outside an input's choices, as the message a run start shows.
pub fn input_choice_problem(input: &WorkflowInput, value: &str) -> Option<String> {
    let value = value.trim();
    if input.options.is_empty() || value.is_empty() {
        return None;
    }
    if input.options.iter().any(|o| o.trim() == value) {
        return None;
    }
    Some(format!(
        "“{}” must be one of: {}.",
        input.shown_name(),
        input
            .options
            .iter()
            .map(|o| o.trim())
            .collect::<Vec<_>>()
            .join(", ")
    ))
}

/// A single node in the workflow graph.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Node {
    pub id: String,
    #[serde(rename = "type")]
    pub kind: NodeKind,
    #[serde(default)]
    pub position: Position,
    #[serde(default)]
    pub config: NodeConfig,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub label: Option<String>,
}

/// Supported node kinds: Start/Command/Approval/End (M1), Agent (M2),
/// Condition (M3), Git/GitHub/Ticket/Mcp integrations (M4), Workflow (v1.1.0).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum NodeKind {
    Start,
    Command,
    Approval,
    Agent,
    Condition,
    Git,
    /// Canonical JSON is `gitHub` (camelCase); `github` is accepted for the
    /// TypeScript frontend and older payloads.
    #[serde(rename = "github", alias = "gitHub")]
    GitHub,
    Ticket,
    Mcp,
    /// Runs another workflow, once or for each item of a list (`nested.rs`).
    Workflow,
    /// Asks or tells a web address something (`web_request.rs`, v1.2.0).
    Http,
    /// Picks, filters, sorts or rewrites data (`data.rs`, v1.2.0).
    Data,
    /// Waits for a while (v1.2.0).
    Wait,
    /// Sends a message to the person or a chat (v1.2.0).
    Message,
    /// Reads, lists or writes files (`file_step.rs`, v1.2.0).
    File,
    End,
}

/// What a step that runs a workflow for each item does when an item fails.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ItemFailure {
    /// The step fails and the items after it do not start.
    #[default]
    Stop,
    /// The next items still run; the result says which ones failed.
    Continue,
}

/// Canvas position. Execution never depends on this.
#[derive(Debug, Clone, Copy, PartialEq, Default, Serialize, Deserialize)]
pub struct Position {
    pub x: f64,
    pub y: f64,
}

/// Per-kind configuration.
#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NodeConfig {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub executable: Option<String>,
    #[serde(default)]
    pub args: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub working_dir: Option<String>,
    /// Command nodes only: a script to run as `<executable or bash> <script>
    /// <args…>`, so `executable` becomes the interpreter. Relative paths
    /// resolve against the effective working folder (node `working_dir`, else
    /// `defaults.repo_dir`); `~/` is the home folder. Never templated.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub script_file: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub message: Option<String>,
    // -- AI Agent node (Milestone 2) -------------------------------------
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub agent_profile_id: Option<String>,
    /// Logical role (`planning`, `implementation`, …) resolved to a profile
    /// at instantiation (templates/proposals, Milestone 6). Never executed
    /// raw: compile roles before running.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub agent_role: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub prompt: Option<String>,
    /// Explicit conversation group within this run; absent keeps fresh sessions.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub session_group: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub session_max_turns: Option<u32>,
    /// Completed outputs appended as bounded, marked handoffs.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub context_refs: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub context_max_chars: Option<u32>,
    /// Advisory per-node tool-call allowance for Agent nodes (v0.1.14).
    /// Observed where the CLI reports tool events, enforced never: the CLI
    /// owns its tool loop. Travels inside the injected usage policy.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub max_tool_calls: Option<u32>,
    /// Advisory per-node nested-subagent allowance for Agent nodes.
    /// The agent is instructed not to spawn subagents unless allowed.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub max_subagents: Option<u32>,
    /// Claude Code allow rules this Agent node needs (`mcp__jira`,
    /// `Bash(git *)`), declared by a workflow or template author. Advisory:
    /// import and run start show which ones the chosen profile does not
    /// grant and offer to add them; nothing is granted implicitly.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub required_tools: Vec<String>,
    /// Node ids whose outputs are exposed as `{{node.<id>.output}}` plus
    /// their raw stdout under `{{node.<id>}}`.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub input_refs: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub timeout_secs: Option<u64>,
    /// When true, the timeout counts from the last stdout/stderr output
    /// instead of node start ("AI is working, not hanging"): each chunk of
    /// output restarts the countdown, up to MAX_TIMEOUT_SECS total.
    #[serde(default)]
    pub extend_on_output: bool,
    // -- Advanced engine (Milestone 3) -----------------------------------
    /// Bounded retry policy for Command/Agent nodes.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub retry: Option<RetryPolicy>,
    /// How many times this node may execute in one run (loop support).
    /// Default 1; nodes on a cycle must set >= 2 (explicit bound).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub max_visits: Option<u32>,
    /// Condition expression for Condition nodes.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub condition: Option<ConditionConfig>,
    // -- Integrations (Milestone 4) --------------------------------------
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub git_op: Option<GitOp>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub github_op: Option<GitHubOp>,
    /// Ticket key template (`{{…}}` allowed) for Ticket nodes.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ticket_key: Option<String>,
    /// MCP server id for Ticket/Mcp nodes.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub mcp_server_id: Option<String>,
    /// MCP tool name for Mcp nodes.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub mcp_tool: Option<String>,
    /// MCP string arguments (values are `{{…}}` templates) for Mcp nodes.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub mcp_args: Option<std::collections::HashMap<String, String>>,
    /// This step publishes outside the machine (a push, a PR, a comment, a
    /// release). Feedback sent during a run is handled before the first such
    /// step starts. GitHub steps that change something publish unless this
    /// is `false`; any other step only when it is `true`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub publishes: Option<bool>,
    /// Approval steps only: show the exact texts and places of the steps after
    /// it, and send only those (v1.2.0, `exact.rs`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub exact: Option<bool>,
    /// The person says that this step only reads, so a rehearsal really does
    /// it (v1.2.0). For commands, apps and web requests that send something.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub only_reads: Option<bool>,
    /// The person says that this step does not use the internet, so it may
    /// work when nothing leaves this computer (v1.2.0, `private_mode.rs`).
    /// For commands and apps.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub stays_local: Option<bool>,
    /// AI steps only: `false` leaves the run's memory out of this step's
    /// prompt (v0.5.0). Absent or `true` includes it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub include_memory: Option<bool>,
    /// AI steps only (v0.5.3): the step may ask the person running it
    /// questions. It ends a reply with a questions block; the run waits for
    /// the answers in Runs, then the step runs again with them. Absent or
    /// `false` never asks.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ask_questions: Option<bool>,
    /// Question rounds one visit of the step may ask, 1–10 (default 3).
    /// Needs `ask_questions`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub max_question_rounds: Option<u32>,
    // -- Run a workflow (v1.1.0) -----------------------------------------
    /// The id of the workflow this step runs.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub workflow_id: Option<String>,
    /// Values for that workflow's inputs, by input name (`{{…}}` templates).
    /// An input left out keeps its default.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub workflow_inputs: Option<std::collections::BTreeMap<String, String>>,
    /// The list to go through (a `{{…}}` template): the workflow runs once
    /// for each item, one after another, with `{{item}}` and `{{itemIndex}}`
    /// in its inputs. Absent runs it once.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub for_each: Option<String>,
    /// Only with `for_each`; absent stops at the first item that fails.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub on_item_failure: Option<ItemFailure>,
    // -- Steps without a program (v1.2.0) --------------------------------
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub http: Option<crate::web_request::WebRequest>,
    /// Instead of `http`: a website that the person showed (`web_export.rs`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub website: Option<crate::web_export::WebsiteUse>,
    /// Instead of `http`: a ready action of a business app (`business.rs`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub app_action: Option<crate::business::AppAction>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub data: Option<crate::data::DataChange>,
    /// How long a Wait step waits, 1 second to 12 hours.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub wait_secs: Option<u64>,
    /// The title of a message. Its text is `message`; both take `{{…}}`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub subject: Option<String>,
    /// Where a message goes: `inbox`, the id of a service, or absent for the
    /// Inbox and every service that is on.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub send_to: Option<String>,
    /// The message becomes a reply draft in a mailbox. Nothing is sent, so
    /// `subject` and `send_to` do not go with it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub draft: Option<crate::outlook::ReplyDraft>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub file: Option<crate::file_step::FileWork>,
    /// What is missing before this step can run (v1.2.0, `unfinished.rs`). A
    /// run stops here with these words.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub unfinished: Option<String>,
    /// What the person corrected before (v1.2.0, `checks.rs`): an AI step is
    /// told these rules, and its answer is tested against them.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub checks: Vec<crate::checks::Check>,
    /// Other AIs check the answer of this AI step (v1.2.0,
    /// `second_opinion.rs`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub second_opinion: Option<crate::second_opinion::SecondOpinion>,
    /// This AI step writes in another language than its workflow says (v1.2.0,
    /// `answer_language.rs`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub language: Option<String>,
    /// This AI step does without the rules of its workflow (v1.3.0,
    /// `ai_rules.rs`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub skip_ai_rules: Option<bool>,
}

/// A Git repository operation (all arg-based, lossy states refused).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", tag = "op")]
pub enum GitOp {
    Status,
    /// Read-only Motif change report for this repository.
    Activity,
    DiffSummary,
    BranchCreate {
        name: String,
    },
    Checkout {
        name: String,
        #[serde(default, rename = "allowDirty", alias = "allow_dirty")]
        allow_dirty: bool,
    },
    Stage {
        #[serde(default)]
        paths: Vec<String>,
    },
    Commit {
        message: String,
    },
    WorktreeAdd {
        path: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        branch: Option<String>,
    },
    WorktreeRemove {
        path: String,
    },
    WorktreeList,
    Remotes,
}

/// A GitHub operation via the local `gh` CLI (user's own auth).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", tag = "op")]
pub enum GitHubOp {
    /// PR for the current branch (succeeds empty-handed when none).
    PrStatus,
    ListPrs {
        #[serde(default, skip_serializing_if = "Option::is_none")]
        state: Option<String>,
    },
    PrDetails {
        number: u64,
    },
    PrFiles {
        number: u64,
    },
    PrChecks {
        number: u64,
    },
    CreatePr {
        title: String,
        #[serde(default)]
        body: String,
        base: String,
        head: String,
        #[serde(default)]
        draft: bool,
    },
    PostComment {
        number: u64,
        body: String,
    },
    /// Wait for CI to finish (v0.4.0): a pull request's checks (number 0:
    /// the run's `prNumber` input), or with no number the checks on the
    /// repository folder's current commit. Fails when a check fails, with the
    /// failed jobs' log ends in its output.
    WaitChecks {
        #[serde(default)]
        number: u64,
    },
    /// Run a GitHub Actions workflow (`workflow_dispatch`), wait for it, and
    /// optionally download its artifacts into a folder of the repository.
    RunWorkflow {
        /// File name (`build.yml`), name or id of the workflow.
        workflow: String,
        /// Branch or tag; blank uses the workflow default branch, else the
        /// repository's default.
        #[serde(default, rename = "ref", skip_serializing_if = "String::is_empty")]
        git_ref: String,
        #[serde(default, skip_serializing_if = "std::collections::BTreeMap::is_empty")]
        inputs: std::collections::BTreeMap<String, String>,
        #[serde(
            default,
            rename = "artifactsDir",
            skip_serializing_if = "Option::is_none"
        )]
        artifacts_dir: Option<String>,
    },
    /// A GitHub issue (number 0: the run's `issueNumber` input), also as
    /// `{{ticket.*}}` variables.
    IssueDetails {
        number: u64,
    },
    ListIssues {
        #[serde(default, skip_serializing_if = "Option::is_none")]
        state: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        label: Option<String>,
    },
    CommentIssue {
        number: u64,
        body: String,
    },
    /// Push the current branch of the folder to its server (v1.3.0), never by
    /// force. A new branch then also belongs to the one on the server.
    PushBranch {
        /// Also when the folder is on the main branch of the repository.
        #[serde(
            default,
            rename = "allowMain",
            skip_serializing_if = "std::ops::Not::not"
        )]
        allow_main: bool,
    },
    /// Ask people and teams for a review (v1.3.0). In this and the next two,
    /// number 0 is the run's `prNumber` input, or else the open pull request of
    /// the current branch.
    AskReview {
        #[serde(default)]
        number: u64,
        /// `alice, acme/platform`: names and teams, also in lines.
        #[serde(default)]
        reviewers: String,
        /// Also those who reviewed an older commit.
        #[serde(default, skip_serializing_if = "std::ops::Not::not")]
        again: bool,
    },
    /// Wait until somebody reviewed the newest commit of a pull request
    /// (v1.3.0), with the open conversations as its values.
    WaitReview {
        #[serde(default)]
        number: u64,
        /// A person or a bot. Blank: anybody.
        #[serde(default, skip_serializing_if = "String::is_empty")]
        reviewer: String,
        /// When the time is over, the run goes on instead of failing.
        #[serde(default, rename = "goOn", skip_serializing_if = "std::ops::Not::not")]
        go_on: bool,
    },
    /// Answer open conversations of a pull request (v1.3.0).
    AnswerConversations {
        #[serde(default)]
        number: u64,
        /// A JSON list of `{"id", "answer", "solved"}`.
        #[serde(default)]
        answers: String,
        /// Mark as solved what the list calls solved.
        #[serde(
            default,
            rename = "markSolved",
            skip_serializing_if = "std::ops::Not::not"
        )]
        mark_solved: bool,
    },
}

/// Whether this step runs `gh`. A push only needs Git, with any server.
pub(crate) fn needs_gh(node: &Node) -> bool {
    let op = node.config.github_op.as_ref();
    node.kind == NodeKind::GitHub && !matches!(op, Some(GitHubOp::PushBranch { .. }))
}

impl GitHubOp {
    /// Whether it changes something on GitHub. A new operation has to be decided
    /// here. Mirrored by `changesGitHub` in `src/lib/workflow.ts`.
    pub(crate) fn changes(&self) -> bool {
        match self {
            Self::CreatePr { .. }
            | Self::PostComment { .. }
            | Self::CommentIssue { .. }
            | Self::RunWorkflow { .. }
            | Self::PushBranch { .. }
            | Self::AskReview { .. }
            | Self::AnswerConversations { .. } => true,
            Self::PrStatus
            | Self::ListPrs { .. }
            | Self::PrDetails { .. }
            | Self::PrFiles { .. }
            | Self::PrChecks { .. }
            | Self::WaitChecks { .. }
            | Self::WaitReview { .. }
            | Self::IssueDetails { .. }
            | Self::ListIssues { .. } => false,
        }
    }
}

/// Bounded retry policy. Attempt counts are 1-based: `max_attempts: 1` means
/// "run once, never retry".
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RetryPolicy {
    pub max_attempts: u32,
    #[serde(default)]
    pub delay_ms: u64,
    #[serde(default)]
    pub backoff: bool,
}

/// How clauses in a condition combine.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ConditionLogic {
    And,
    Or,
}

/// Comparison operators for condition clauses.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ConditionOp {
    Equals,
    /// Exactly `PASS` or `FAIL`; any other text fails the step. Saved as a
    /// strict `equals`, so older versions can still open the workflow.
    #[serde(alias = "verdict_is", alias = "verdict")]
    VerdictIs,
    /// Accepts `not_equals` (LLMs often emit snake_case in proposals).
    #[serde(alias = "not_equals")]
    NotEquals,
    Contains,
    /// Accepts `not_contains` (same reason as above).
    #[serde(alias = "not_contains")]
    NotContains,
    Greater,
    Less,
    /// Accepts `greater_or_equal`.
    #[serde(alias = "greater_or_equal")]
    GreaterOrEqual,
    /// Accepts `less_or_equal`.
    #[serde(alias = "less_or_equal")]
    LessOrEqual,
}

impl ConditionOp {
    /// Parse operator text (`==`, `!=`, `contains`, `not contains`, ...).
    pub fn parse(text: &str) -> Option<Self> {
        match text.to_ascii_lowercase().as_str() {
            "==" | "=" | "eq" | "equals" => Some(ConditionOp::Equals),
            "verdict" | "verdictis" => Some(ConditionOp::VerdictIs),
            "!=" | "<>" | "ne" => Some(ConditionOp::NotEquals),
            "contains" => Some(ConditionOp::Contains),
            "not contains" | "!contains" | "notcontains" => Some(ConditionOp::NotContains),
            ">" | "gt" => Some(ConditionOp::Greater),
            "<" | "lt" => Some(ConditionOp::Less),
            ">=" | "gte" => Some(ConditionOp::GreaterOrEqual),
            "<=" | "lte" => Some(ConditionOp::LessOrEqual),
            _ => None,
        }
    }

    pub fn symbol(self) -> &'static str {
        match self {
            ConditionOp::Equals => "==",
            ConditionOp::VerdictIs => "verdict",
            ConditionOp::NotEquals => "!=",
            ConditionOp::Contains => "contains",
            ConditionOp::NotContains => "not contains",
            ConditionOp::Greater => ">",
            ConditionOp::Less => "<",
            ConditionOp::GreaterOrEqual => ">=",
            ConditionOp::LessOrEqual => "<=",
        }
    }
}

/// One `<variable> <operator> <value>` comparison.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(from = "SavedClause", into = "SavedClause")]
pub struct ConditionClause {
    pub left: String,
    pub op: ConditionOp,
    pub right: String,
    /// `right` names an answer of the start form or a value of the run, such as
    /// `{{input.closes}}` (v1.5.0). Without this, as in all older workflows,
    /// it is a text that is compared as it stands there.
    pub variable: bool,
}

impl ConditionClause {
    /// What `right` names, when the clause compares with a value.
    pub(crate) fn named(&self) -> Option<&str> {
        let name = || crate::conditions::compared_value(&self.right);
        self.variable.then(name).flatten()
    }
}

/// How a clause is written: `verdictIs` becomes `equals` with `strict`, which
/// versions before 1.1.0 read as an ordinary comparison.
#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct SavedClause {
    left: String,
    op: ConditionOp,
    right: String,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    strict: bool,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    variable: bool,
}

impl From<SavedClause> for ConditionClause {
    fn from(saved: SavedClause) -> Self {
        let op = match saved.op {
            ConditionOp::Equals if saved.strict => ConditionOp::VerdictIs,
            op => op,
        };
        Self {
            left: saved.left,
            op,
            right: saved.right,
            variable: saved.variable,
        }
    }
}

impl From<ConditionClause> for SavedClause {
    fn from(clause: ConditionClause) -> Self {
        let strict = clause.op == ConditionOp::VerdictIs;
        Self {
            left: clause.left,
            op: if strict {
                ConditionOp::Equals
            } else {
                clause.op
            },
            right: clause.right,
            strict,
            variable: clause.variable,
        }
    }
}

/// The two answers a strict condition accepts.
pub(crate) fn is_verdict(text: &str) -> bool {
    matches!(text, "PASS" | "FAIL")
}

/// A small boolean formula over run variables (no scripting, no eval).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ConditionConfig {
    pub logic: ConditionLogic,
    #[serde(default)]
    pub clauses: Vec<ConditionClause>,
}

/// A directed edge between two nodes.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Edge {
    pub id: String,
    pub source: String,
    pub target: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub label: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ValidationSeverity {
    Error,
    Warning,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ValidationIssue {
    pub code: String,
    pub message: String,
    pub severity: ValidationSeverity,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub node_id: Option<String>,
    /// The connection an issue is about (unknown endpoints, labels, loops).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub edge_id: Option<String>,
}

/// The same for PowerShell and `cmd`, which have no safe place for a value
/// after a command.
const WINDOWS_SHELL_RUN_DATA_MESSAGE: &str = "This step puts run data ({{node.…}} or {{ticket.…}}) inside a PowerShell or cmd command, where a ticket's text or an agent's reply could run as commands. Save the commands as a PowerShell script (.ps1), choose Script file, run it with powershell and pass the value as an argument: the script reads it as $args[0].";

const SHELL_RUN_DATA_MESSAGE: &str = "This step puts run data ({{node.…}} or {{ticket.…}}) inside a shell script, where a ticket's text or an agent's reply could run as commands. Pass it after the script instead (bash -c 'echo \"$1\"' orchevia \"{{node.x.output}}\") and read it as $1.";

/// The program that a path or a name means: `git` for `/usr/bin/git` and for
/// `C:\Program Files\Git\cmd\git.exe`. Mirrored by `programName` in
/// `src/lib/workflow.ts`.
pub fn program_name(exe: &str) -> String {
    let exe = exe.trim();
    let name = exe.rsplit(['/', '\\']).next().unwrap_or(exe).to_lowercase();
    [".exe", ".cmd", ".bat", ".com"]
        .iter()
        .find_map(|extension| name.strip_suffix(extension))
        .unwrap_or(&name)
        .to_string()
}

/// Whether the name is one of a Windows batch file. Mirrored by `isBatchFile` in
/// `src/lib/workflow.ts`.
pub fn is_batch_file(path: &str) -> bool {
    let path = path.trim().to_ascii_lowercase();
    path.ends_with(".cmd") || path.ends_with(".bat")
}

/// The warning for a shell's `-c` script that holds `{{node.…}}` or
/// `{{ticket.…}}`: text from a ticket or an agent would be parsed as shell.
/// Values passed after the script (`bash -c '…"$1"…' orchevia
/// "{{node.x.output}}"`) stay one argument. PowerShell and `cmd` read
/// everything that follows as one command. Mirrored by `shellRunDataProblem`
/// in `src/lib/workflow.ts`.
fn shell_run_data_problem(node: &Node) -> Option<&'static str> {
    shell_script_holds(node, holds_run_data)
}

/// The same warning for a script that holds any text `wanted` finds.
pub(crate) fn shell_script_holds(
    node: &Node,
    wanted: impl Fn(&str) -> bool,
) -> Option<&'static str> {
    const SHELLS: &[&str] = &["sh", "bash", "zsh", "dash", "ksh", "fish"];
    let mut exe = program_name(node.config.executable.as_deref().unwrap_or(""));
    let mut args: &[String] = &node.config.args;
    // `env [-i] [-u NAME] [NAME=value…] bash -c …` runs the shell too.
    if exe == "env" {
        let mut i = 0;
        while let Some(arg) = args.get(i) {
            if arg == "-u" || arg == "--unset" {
                i += 2;
            } else if arg.starts_with('-') || arg.contains('=') {
                i += 1;
            } else {
                break;
            }
        }
        let shell = args.get(i)?;
        exe = program_name(shell);
        args = &args[i + 1..];
    }
    let windows = match exe.as_str() {
        "powershell" | "pwsh" => Some(powershell_command(args, exe == "powershell")),
        "cmd" => {
            let runs = |arg: &String| {
                let arg = arg.to_ascii_lowercase();
                arg.starts_with('/') && (arg.contains("/c") || arg.contains("/k"))
            };
            Some(args.iter().position(runs).map_or(&[][..], |at| &args[at..]))
        }
        _ => None,
    };
    if let Some(command) = windows {
        let found = command.iter().any(|arg| wanted(arg));
        return found.then_some(WINDOWS_SHELL_RUN_DATA_MESSAGE);
    }
    let found = SHELLS.contains(&exe.as_str())
        && args.iter().enumerate().any(|(i, arg)| {
            let flags = arg.strip_prefix('-').unwrap_or("");
            !arg.starts_with("--")
                && !flags.is_empty()
                && flags.chars().all(|c| c.is_ascii_alphabetic())
                && flags.contains('c')
                && args.get(i + 1).is_some_and(|script| wanted(script))
        });
    found.then_some(SHELL_RUN_DATA_MESSAGE)
}

/// The texts of a step in which `{{…}}` is filled in.
pub(crate) fn templates_of(node: &Node) -> Vec<String> {
    let config = &node.config;
    let value = match node.kind {
        NodeKind::Command => serde_json::to_value(&config.args),
        NodeKind::Agent => serde_json::to_value(&config.prompt),
        NodeKind::Approval => serde_json::to_value(&config.message),
        NodeKind::Message => {
            serde_json::to_value((&config.message, &config.subject, &config.draft))
        }
        NodeKind::Http => {
            let action = config.app_action.as_ref().map(|action| &action.fields);
            serde_json::to_value((&config.http, action))
        }
        NodeKind::Data => serde_json::to_value(&config.data),
        NodeKind::File => {
            let work = config.file.as_ref();
            let texts: Vec<&str> = work
                .into_iter()
                .flat_map(|work| work.paths().chain(work.own_text()))
                .collect();
            serde_json::to_value(texts)
        }
        NodeKind::Mcp => serde_json::to_value(&config.mcp_args),
        NodeKind::Ticket => serde_json::to_value(&config.ticket_key),
        NodeKind::Workflow => serde_json::to_value((&config.workflow_inputs, &config.for_each)),
        NodeKind::Git if !matches!(config.git_op, Some(GitOp::Stage { .. })) => {
            serde_json::to_value(&config.git_op)
        }
        NodeKind::GitHub if !matches!(config.github_op, Some(GitHubOp::ListPrs { .. })) => {
            serde_json::to_value(&config.github_op)
        }
        _ => return Vec::new(),
    };
    value.map(|value| texts_in(&value)).unwrap_or_default()
}

/// Every text in some settings.
pub(crate) fn texts_in(settings: &impl Serialize) -> Vec<String> {
    fn texts(value: serde_json::Value, into: &mut Vec<String>) {
        match value {
            serde_json::Value::String(text) => into.push(text),
            serde_json::Value::Array(values) => values.into_iter().for_each(|v| texts(v, into)),
            serde_json::Value::Object(values) => values.into_values().for_each(|v| texts(v, into)),
            _ => {}
        }
    }
    let mut found = Vec::new();
    if let Ok(value) = serde_json::to_value(settings) {
        texts(value, &mut found);
    }
    found
}

/// The arguments that PowerShell reads as a command: all after `-Command`,
/// which may be shortened to `-c`, or the one after `-EncodedCommand`. Without an option in front, a text is a
/// command for the PowerShell of Windows (`own`) and a file for version 6 and
/// later. What follows a file is only data. Mirrored by `powershellCommand`.
fn powershell_command(args: &[String], own: bool) -> &[String] {
    let mut value = false;
    for (at, arg) in args.iter().enumerate() {
        let arg = arg.to_ascii_lowercase();
        let name = arg.trim_start_matches(['-', '/']);
        let option = arg.len() > name.len() && name.chars().all(|c| c.is_ascii_alphabetic());
        if !option {
            if !value {
                return if own { &args[at..] } else { &[] };
            }
            value = false;
        } else if name.is_empty() || "file".starts_with(name) {
            return &[];
        } else if "command".starts_with(name) {
            return &args[at + 1..];
        } else if name == "cwa"
            || name == "ec"
            || "commandwithargs".starts_with(name)
            || "encodedcommand".starts_with(name)
        {
            return args.get(at + 1..at + 2).unwrap_or_default();
        } else {
            // `-NoProfile` and the like stand alone. Others take a value.
            value = !(name.starts_with("no") || matches!(name, "sta" | "mta"));
        }
    }
    &[]
}

fn holds_run_data(text: &str) -> bool {
    text.match_indices("{{").any(|(at, _)| {
        let rest = text[at + 2..].trim_start();
        rest.starts_with("node.") || rest.starts_with("ticket.")
    })
}

/// Why a workflow's memory name would not resolve, if it would not.
pub fn memory_name_problem(wf: &Workflow, template: &str) -> Option<String> {
    let template = template.trim();
    if template.is_empty() {
        return None;
    }
    if template.chars().any(char::is_control) {
        return Some("The memory name must be on one line.".into());
    }
    let mut names = crate::prompt::referenced_variables(template);
    names.sort();
    for name in names {
        let known = name == "workflow.name"
            || name == "workflow.id"
            || name
                .strip_prefix("input.")
                .is_some_and(|input| wf.inputs.iter().any(|i| i.name == input));
        if !known {
            return Some(format!(
                "The memory name uses {{{{{name}}}}}: only {{{{input.<name>}}}} of a declared input, {{{{workflow.name}}}} and {{{{workflow.id}}}} fill it in, so runs would continue no memory."
            ));
        }
    }
    // `Notes {{` or `{{ my var }}` is not a placeholder: it stays as typed.
    let filled: std::collections::HashMap<String, String> =
        crate::prompt::referenced_variables(template)
            .into_iter()
            .map(|name| (name, "x".to_string()))
            .collect();
    if crate::prompt::render_prompt(template, &filled)
        .0
        .contains("{{")
    {
        return Some(
            "The memory name has {{ that is not a variable such as {{input.<name>}}.".into(),
        );
    }
    if !template.contains("{{") && template.chars().count() > crate::run_memory::MAX_NAME_CHARS {
        return Some(format!(
            "A memory name can be at most {} characters.",
            crate::run_memory::MAX_NAME_CHARS
        ));
    }
    None
}

/// Every code [`validate_workflow`] can report. The TypeScript twin
/// (`VALIDATION_CODES` in `src/lib/workflow.ts`) and the shared parity
/// fixture (`src/test/validation-parity.json`) must list the same codes.
pub const VALIDATION_CODES: &[&str] = &[
    "schema-too-new",
    "name-required",
    "single-start",
    "end-required",
    "edge-unknown-source",
    "edge-unknown-target",
    "edge-self-loop",
    "command-executable-required",
    "command-executable-suspicious",
    "command-timeout-invalid",
    "command-script-required",
    "command-script-templated",
    "command-script-dir-required",
    "command-script-misplaced",
    "command-shell-run-data",
    "publish-unmarked",
    "publish-misplaced",
    "agent-session-group-invalid",
    "agent-session-variable-invalid",
    "agent-session-turns-invalid",
    "agent-question-rounds-invalid",
    "agent-context-limit-invalid",
    "agent-context-ref-invalid",
    "agent-profile-required",
    "agent-role-unknown",
    "agent-prompt-required",
    "agent-timeout-invalid",
    "agent-input-unknown",
    "agent-tool-allowance-invalid",
    "agent-subagent-allowance-invalid",
    "agent-required-tools-invalid",
    "agent-allowance-misplaced",
    "agent-required-tools-misplaced",
    "prompt-unknown-variable",
    "approval-unknown-variable",
    "condition-required",
    "condition-unknown-ref",
    "condition-verdict-invalid",
    "condition-value-required",
    "condition-branches-required",
    "git-op-required",
    "motif-invalid",
    "git-dir-required",
    "git-branch-required",
    "git-branch-invalid",
    "git-paths-required",
    "git-message-required",
    "git-path-required",
    "git-worktree-managed",
    "worktree-fresh-alone",
    "github-op-required",
    "github-title-required",
    "github-branches-required",
    "github-body-required",
    "github-reviewers-required",
    "github-answers-required",
    "github-workflow-required",
    "github-artifacts-dir-invalid",
    "ticket-key-required",
    "ticket-server-required",
    "mcp-server-required",
    "mcp-tool-required",
    "nested-workflow-required",
    "nested-workflow-loop",
    "nested-list-required",
    "nested-variable-unknown",
    "nested-settings-misplaced",
    "http-invalid",
    "http-key-in-header",
    "app-connection-missing",
    "data-invalid",
    "file-invalid",
    "wait-time-invalid",
    "message-text-required",
    "draft-invalid",
    "step-variable-unknown",
    "step-settings-misplaced",
    "step-unfinished",
    "step-unfinished-invalid",
    "step-checks-invalid",
    "step-second-opinion-invalid",
    "answer-language-invalid",
    "answer-language-misplaced",
    "ai-rules-invalid",
    "retry-unbounded",
    "retry-delay-invalid",
    "loop-limit-invalid",
    "input-name-invalid",
    "input-duplicate",
    "input-settings-invalid",
    "memory-name-invalid",
    "workflow-limits-invalid",
    "edge-label-unknown",
    "edge-label-misplaced",
    "cycle-needs-condition",
    "cycle-unbounded",
    "cycle-into-end",
    "unreachable-node",
    "dead-end-node",
];

/// Whether a step publishes outside the machine; see [`NodeConfig::publishes`].
/// Mirrored by `isPublicationStep` in `src/lib/workflow.ts`.
pub fn publishes(node: &Node) -> bool {
    match node.config.publishes {
        Some(explicit) => {
            explicit
                && !matches!(
                    node.kind,
                    NodeKind::Start
                        | NodeKind::End
                        | NodeKind::Condition
                        | NodeKind::Approval
                        | NodeKind::Data
                        | NodeKind::Wait
                        | NodeKind::File
                )
        }
        // Another workflow can publish anything, so feedback is handled first.
        None if node.kind == NodeKind::Workflow || node.kind == NodeKind::Message => true,
        None if node.kind == NodeKind::Http => {
            let (http, action) = (&node.config.http, &node.config.app_action);
            (http.as_ref()).is_some_and(|http| http.method != crate::web_request::Method::Get)
                || (action.as_ref()).is_some_and(crate::business::AppAction::changes)
        }
        None => {
            let op = node.config.github_op.as_ref();
            node.kind == NodeKind::GitHub && op.is_some_and(GitHubOp::changes)
        }
    }
}

/// Commands that plainly publish: `git push`, `gh pr create`, a package
/// publish. Read from the program and its arguments as written, including
/// `env … git push` and `bash -c "… git push"`; a script file's contents are
/// not read. Mirrored by `commandPublishes` in `src/lib/workflow.ts`.
pub fn command_publishes(executable: &str, args: &[String]) -> bool {
    const PUBLISHING: [&str; 28] = [
        "git push",
        "gh pr create",
        "gh pr comment",
        "gh pr merge",
        "gh pr review",
        "gh release create",
        "gh issue comment",
        "glab mr create",
        "npm publish",
        "pnpm publish",
        "yarn publish",
        "cargo publish",
        "twine upload",
        "docker push",
        // Releases, store uploads and deploys (v0.4.0).
        "gh workflow run",
        "gh release upload",
        "fastlane deliver",
        "fastlane supply",
        "fastlane pilot",
        "fastlane upload_to_play_store",
        "fastlane upload_to_app_store",
        "fastlane upload_to_testflight",
        "eas submit",
        "eas-cli submit",
        "firebase deploy",
        "netlify deploy",
        "vercel deploy",
        // `vercel` with no command deploys; `--prod` makes it production.
        "vercel --prod",
    ];
    let line = std::iter::once(executable)
        .chain(args.iter().map(String::as_str))
        .collect::<Vec<_>>()
        .join(" ")
        .to_lowercase();
    let words: Vec<String> = line
        .split(|c: char| c.is_whitespace() || matches!(c, ';' | '&' | '|' | '(' | ')' | '"' | '\''))
        .filter(|w| !w.is_empty())
        .map(program_name)
        .collect();
    let words: Vec<&str> = words.iter().map(String::as_str).collect();
    PUBLISHING.iter().any(|phrase| {
        let parts: Vec<&str> = phrase.split(' ').collect();
        (0..words.len()).any(|start| phrase_at(&words, start, &parts))
    })
}

/// `parts` in order from `words[start]`, skipping options between them
/// (`git -C dir push`, `gh -R owner/repo pr create`).
fn phrase_at(words: &[&str], start: usize, parts: &[&str]) -> bool {
    const WITH_VALUE: [&str; 6] = ["-c", "-C", "-R", "--repo", "--git-dir", "--work-tree"];
    // How far ahead a phrase's option (`vercel --prod`) may come, past other
    // options and their values (`vercel --yes --token t --prod`).
    const OPTION_REACH: usize = 6;
    let mut at = start;
    for (index, part) in parts.iter().enumerate() {
        if index > 0 && part.starts_with('-') {
            match (at..words.len().min(at + OPTION_REACH)).find(|&i| words.get(i) == Some(part)) {
                Some(found) => at = found,
                None => return false,
            }
        }
        // Options are skipped between words, unless the phrase names one.
        if index > 0 && !part.starts_with('-') {
            while words.get(at).is_some_and(|w| w.starts_with('-')) {
                let flag = words.get(at).copied().unwrap_or("");
                at += if WITH_VALUE.iter().any(|f| f.eq_ignore_ascii_case(flag)) {
                    2
                } else {
                    1
                };
            }
        }
        if words.get(at) != Some(part) {
            return false;
        }
        at += 1;
    }
    true
}

/// Error codes that mean "this machine still needs configuring" (a folder,
/// a server) rather than a broken graph: templates and generated drafts may
/// carry them into the editor as setup items instead of being refused.
pub const SETUP_ISSUE_CODES: &[&str] = &[
    "git-dir-required",
    "command-script-dir-required",
    "ticket-server-required",
    "mcp-server-required",
    "nested-workflow-required",
];

/// Mirrored in `src/lib/workflow.ts`.
const CONDITION_NEEDS_VALUE: &str =
    "Write the word to look for. Without one, this always goes the same way.";

/// Whether a script path names its own root (`/…`, `~/…` or `C:\…`) instead of
/// resolving against the step's working folder. Purely textual, so validation
/// agrees with the TypeScript twin, also for a workflow from another system.
pub fn script_path_is_rooted(path: &str) -> bool {
    let path = path.trim();
    path.starts_with('/') || path.starts_with("~/") || names_a_drive(path)
}

/// `C:\…` or `C:/…`, or a folder of another computer, `\\server\…`.
fn names_a_drive(path: &str) -> bool {
    let bytes = path.as_bytes();
    path.starts_with(r"\\")
        || matches!(bytes, [drive, b':', b'/' | b'\\', ..] if drive.is_ascii_alphabetic())
}

/// Resolve a Command step's script path: `~/` against `home`, absolute paths
/// as they are, and anything else against the step's working folder.
pub fn resolve_script_file(
    path: &str,
    working_dir: Option<&str>,
    home: Option<&std::path::Path>,
) -> Result<std::path::PathBuf, String> {
    let path = path.trim();
    if path.is_empty() {
        return Err("This step has no script file to run.".to_string());
    }
    if let Some(rest) = path.strip_prefix("~/") {
        // `~//opt/x.sh` would leave the home folder.
        let rest = rest.trim_start_matches(['/', '\\']);
        return home.map(|home| home.join(rest)).ok_or_else(|| {
            format!(
                "Cannot expand '~' in '{path}': {} is not set.",
                crate::paths::HOME
            )
        });
    }
    let candidate = std::path::Path::new(path);
    if candidate.is_absolute() {
        return Ok(candidate.to_path_buf());
    }
    // On Windows, `/opt/x.sh` and `C:x.sh` depend on the drive and the folder
    // that Orchevia itself is in, not on the working folder of the step.
    if !crate::paths::is_relative(candidate) {
        return Err(format!(
            "Script file '{path}' is not a full path on Windows. Start it with the drive, such as C:\\work\\ci.sh, or write it from the working folder."
        ));
    }
    let resolved = working_dir
        .map(str::trim)
        .filter(|dir| !dir.is_empty())
        .map(|dir| std::path::Path::new(dir).join(candidate));
    // Linux and macOS allow a folder with the name `C:`.
    if names_a_drive(path) && !resolved.as_ref().is_some_and(|path| path.exists()) {
        return Err(format!(
            "Script file '{path}' is a path of a Windows computer. Choose the script on this one."
        ));
    }
    match resolved {
        Some(path) => Ok(path),
        None => Err(format!(
            "Script file '{path}' is relative, but this step has no working folder: set one on the step or set a workflow default."
        )),
    }
}

impl Workflow {
    pub fn new(id: impl Into<String>, name: impl Into<String>) -> Self {
        Self {
            schema_version: CURRENT_SCHEMA_VERSION,
            id: id.into(),
            name: name.into(),
            nodes: Vec::new(),
            edges: Vec::new(),
            inputs: Vec::new(),
            defaults: None,
            limits: None,
        }
    }

    /// Parse from JSON, applying migrations for older schema versions.
    pub fn from_json(json: &str) -> Result<Self, serde_json::Error> {
        let mut wf: Workflow = serde_json::from_str(json).map_err(|e| {
            // A step type from a newer version names itself instead of
            // leaving the reader with serde's list of the known ones.
            match unknown_step_type(json) {
                Some(message) => serde::de::Error::custom(message),
                None => e,
            }
        })?;
        migrate_workflow(&mut wf);
        Ok(wf)
    }

    pub fn to_json(&self) -> Result<String, serde_json::Error> {
        serde_json::to_string_pretty(self)
    }
}

/// A message for the first step whose type this version does not have.
/// Mirrored by `unknownStepType` in `src/lib/workflow.ts`.
fn unknown_step_type(json: &str) -> Option<String> {
    let value: serde_json::Value = serde_json::from_str(json).ok()?;
    value.get("nodes")?.as_array()?.iter().find_map(|node| {
        let kind = node.get("type")?;
        let name = kind.as_str()?;
        serde_json::from_value::<NodeKind>(kind.clone())
            .is_err()
            .then(|| {
                format!(
                    "This workflow has a step of a type this version of Orchevia does not know ('{name}'). Update Orchevia to use it."
                )
            })
    })
}

/// Apply forward migrations so older persisted workflows load.
fn migrate_workflow(wf: &mut Workflow) {
    if wf.schema_version == 0 {
        wf.schema_version = 1;
    }
    if wf.schema_version == 1 {
        // v1 -> v2: Agent node fields are all optional with defaults, so no
        // data rewrite is needed; just bump the version marker.
        wf.schema_version = 2;
    }
    if wf.schema_version == 2 {
        // v2 -> v3: Condition/retry/inputs/max_visits fields all default, and
        // `inputs` defaults to empty. Bump only.
        wf.schema_version = 3;
    }
    if wf.schema_version == 3 {
        // v3 -> v4: Git/GitHub/Ticket/Mcp node kinds + op configs, all
        // optional with defaults. Bump only.
        wf.schema_version = 4;
    }
    if wf.schema_version == 4 {
        // v4 -> v5: `agent_role` is optional with a default. Bump only.
        wf.schema_version = 5;
    }
    if wf.schema_version == 5 {
        // v5 -> v6: workflow-level `defaults` (repo_dir/branch) are optional.
        // Bump only.
        wf.schema_version = 6;
    }
    // Future migrations go here, guarded by `if wf.schema_version < N`.
}

/// Routing meaning of an edge label.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum EdgeKind {
    /// Taken when the source succeeds (default for unlabeled edges).
    Success,
    /// Taken when the source fails.
    Failure,
    /// Taken when a Condition evaluates to true.
    TrueBranch,
    /// Taken when a Condition evaluates to false.
    FalseBranch,
    /// Unrecognized label: treated as Success, flagged by validation.
    Unknown,
}

/// Classify an edge label (case-insensitive, trimmed).
pub fn classify_edge_label(label: Option<&str>) -> EdgeKind {
    match label.unwrap_or("").trim().to_ascii_lowercase().as_str() {
        "" | "success" | "ok" | "on success" | "default" => EdgeKind::Success,
        "failure" | "fail" | "error" | "on failure" | "on error" => EdgeKind::Failure,
        "true" | "yes" | "on true" => EdgeKind::TrueBranch,
        "false" | "no" | "on false" => EdgeKind::FalseBranch,
        _ => EdgeKind::Unknown,
    }
}

/// Find loop-back edges: edges whose target is an ancestor in a DFS walk
/// from Start. Loop edges are excluded from join readiness counts and may
/// only re-trigger nodes with `max_visits >= 2`. Returns edge ids.
pub fn find_loop_edges(wf: &Workflow) -> std::collections::HashSet<String> {
    let mut loop_edges = std::collections::HashSet::new();
    let Some(start) = wf.nodes.iter().find(|n| n.kind == NodeKind::Start) else {
        return loop_edges;
    };
    let mut outgoing: std::collections::HashMap<&str, Vec<&Edge>> =
        std::collections::HashMap::new();
    for edge in &wf.edges {
        outgoing.entry(edge.source.as_str()).or_default().push(edge);
    }
    // Iterative DFS with an explicit on-stack set for back-edge detection.
    let mut visited: std::collections::HashSet<String> = std::collections::HashSet::new();
    let mut on_stack: std::collections::HashSet<String> = std::collections::HashSet::new();
    let mut stack: Vec<(&str, usize)> = vec![(start.id.as_str(), 0)];
    on_stack.insert(start.id.clone());
    while let Some((node_id, child_idx)) = stack.pop() {
        let children = outgoing.get(node_id).cloned().unwrap_or_default();
        if child_idx < children.len() {
            stack.push((node_id, child_idx + 1));
            let edge = children[child_idx];
            if on_stack.contains(edge.target.as_str()) {
                loop_edges.insert(edge.id.clone());
            } else if visited.insert(edge.target.clone()) {
                on_stack.insert(edge.target.clone());
                // Leak-free: target ids live in `wf`; find the &str slice.
                let target: &str = wf
                    .nodes
                    .iter()
                    .find(|n| n.id == edge.target)
                    .map(|n| n.id.as_str())
                    .unwrap_or(edge.target.as_str());
                stack.push((target, 0));
            }
        } else {
            on_stack.remove(node_id);
        }
    }
    loop_edges
}

/// Nodes reachable from `from` following outgoing edges (including `from`).
pub fn reachable_from(wf: &Workflow, from: &str) -> std::collections::HashSet<String> {
    let mut seen = std::collections::HashSet::new();
    let mut stack = vec![from.to_string()];
    while let Some(current) = stack.pop() {
        if !seen.insert(current.clone()) {
            continue;
        }
        for edge in wf.edges.iter().filter(|e| e.source == current) {
            stack.push(edge.target.clone());
        }
    }
    seen
}

/// Whether `target` is reachable from `from`.
pub fn can_reach(wf: &Workflow, from: &str, target: &str) -> bool {
    reachable_from(wf, from).contains(target)
}

/// The AI steps whose reply is the run's result (v0.6.0), asked to end it with
/// a short `## Result` section: Agent steps leading to an End node, looking
/// past conditions and approvals on the way, that no other working step
/// follows directly (one that loops back to it, as a retry does, doesn't
/// count; after a condition or an approval the run may end with this reply),
/// and whose output no other step reads (a `{{node.<id>…}}`
/// reference, a condition clause, a context or input reference), since a
/// reader may need the reply's exact format. Mirrored by `resultStepIds` in
/// `run-report.ts`.
pub fn result_step_ids(wf: &Workflow) -> std::collections::HashSet<String> {
    let kinds: std::collections::HashMap<&str, NodeKind> =
        wf.nodes.iter().map(|n| (n.id.as_str(), n.kind)).collect();
    let mut finals = std::collections::HashSet::new();
    let mut queue: Vec<&str> = wf
        .nodes
        .iter()
        .filter(|n| n.kind == NodeKind::End)
        .map(|n| n.id.as_str())
        .collect();
    let mut seen: std::collections::HashSet<&str> = queue.iter().copied().collect();
    while let Some(target) = queue.pop() {
        for edge in wf.edges.iter().filter(|e| e.target == target) {
            let Some(kind) = kinds.get(edge.source.as_str()) else {
                continue;
            };
            if !seen.insert(edge.source.as_str()) {
                continue;
            }
            match kind {
                NodeKind::Start | NodeKind::End | NodeKind::Condition | NodeKind::Approval => {
                    queue.push(edge.source.as_str());
                }
                NodeKind::Agent => {
                    finals.insert(edge.source.clone());
                }
                _ => {}
            }
        }
    }
    finals.retain(|id| !output_is_read(wf, id) && !work_follows(wf, &kinds, id));
    finals
}

/// Whether a working step follows `id` directly (not through a condition or
/// an approval, after which the run may end with `id`'s reply), unless it
/// loops back to `id`, as a retry does.
fn work_follows(
    wf: &Workflow,
    kinds: &std::collections::HashMap<&str, NodeKind>,
    id: &str,
) -> bool {
    wf.edges.iter().filter(|e| e.source == id).any(|edge| {
        let next = edge.target.as_str();
        let working = !matches!(
            kinds.get(next),
            None | Some(NodeKind::End | NodeKind::Condition | NodeKind::Approval | NodeKind::Start)
        );
        working && next != id && !can_reach(wf, next, id)
    })
}

/// Whether another step reads `id`'s output: names it in a context or input
/// reference, or mentions `node.<id>` (any variable of it) anywhere in its
/// configuration.
fn output_is_read(wf: &Workflow, id: &str) -> bool {
    let needle = format!("node.{id}");
    wf.nodes.iter().filter(|n| n.id != id).any(|node| {
        if node.config.context_refs.iter().any(|r| r == id)
            || node.config.input_refs.iter().any(|r| r == id)
        {
            return true;
        }
        let Ok(text) = serde_json::to_string(&node.config) else {
            return true;
        };
        text.match_indices(&needle).any(|(at, _)| {
            !text[at + needle.len()..]
                .chars()
                .next()
                .is_some_and(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-')
        })
    })
}

/// Well-known agent roles for templates, proposals, and role defaults.
/// `writer`, `researcher`, `analyst` and `designer` (v0.5.2) name work beyond
/// code; mirrored by `WELL_KNOWN_ROLES` in `agents.ts`.
pub fn well_known_roles() -> Vec<String> {
    [
        "planning",
        "implementation",
        "fastReview",
        "deepReview",
        "writer",
        "researcher",
        "analyst",
        "designer",
        "workflowGenerator",
        "workflowAssistance",
        "generalPurpose",
    ]
    .into_iter()
    .map(str::to_string)
    .collect()
}

/// The roles a role's steps use, in order, until a profile takes the role
/// itself (mirrored by `ROLE_FALLBACKS` in `agents.ts`). The roles for work
/// beyond code fall back to the one those template steps used before them,
/// so a setup made before v0.5.2 runs every template unchanged. Every other
/// role ends at General purpose, so one helper is enough to start (v1.2.0).
pub fn role_fallbacks(role: &str) -> &'static [&'static str] {
    match role {
        "writer" | "researcher" | "analyst" | "designer" => &["implementation", "generalPurpose"],
        "planning" | "implementation" | "fastReview" | "deepReview" | "workflowGenerator"
        | "workflowAssistance" => &["generalPurpose"],
        _ => &[],
    }
}

/// What each role is for, as the generator is told (one line per role).
pub fn role_purpose(role: &str) -> &'static str {
    match role {
        "planning" => "plans, outlines, briefs and prompts",
        "implementation" => "makes what a step asks for: code, documents, files",
        "fastReview" => "a quick check of work",
        "deepReview" => "a thorough check: correctness, facts, numbers, sources",
        "writer" => "writes and translates text: posts, copy, emails, captions",
        "researcher" => "researches the web and documents and cites sources",
        "analyst" => "works with data and numbers, runs Python, makes charts",
        "designer" => "images, illustrations and other visual work",
        "workflowGenerator" => "drafts workflows from a goal",
        "workflowAssistance" => "arranges and improves workflows",
        "generalPurpose" => "anything else",
        _ => "",
    }
}

pub fn is_known_role(role: &str) -> bool {
    well_known_roles().iter().any(|r| r == role)
}

/// Resolve logical `agent_role`s to concrete profile ids. Returns the
/// resolved workflow plus the list of roles that had no mapping (caller
/// surfaces them as validation-grade errors, never silent).
pub fn resolve_agent_roles(
    workflow: &Workflow,
    role_map: &std::collections::HashMap<String, String>,
) -> (Workflow, Vec<String>) {
    let mut resolved = workflow.clone();
    let mut unmapped = Vec::new();
    for node in resolved
        .nodes
        .iter_mut()
        .filter(|n| n.kind == NodeKind::Agent)
    {
        if node
            .config
            .agent_profile_id
            .as_deref()
            .is_some_and(|id| !id.trim().is_empty())
        {
            node.config.agent_role = None;
            continue;
        }
        if let Some(role) = node.config.agent_role.clone() {
            match role_map.get(&role) {
                Some(profile_id) => {
                    node.config.agent_profile_id = Some(profile_id.clone());
                    node.config.agent_role = None;
                }
                None => {
                    if !unmapped.contains(&role) {
                        unmapped.push(role);
                    }
                }
            }
        }
    }
    unmapped.sort();
    (resolved, unmapped)
}

/// A name is valid for workflow inputs: 1-64 chars of letters/digits/`_`/`-`,
/// starting with a letter or underscore.
pub fn is_valid_input_name(name: &str) -> bool {
    let mut chars = name.chars();
    match chars.next() {
        Some(c) if c.is_ascii_alphabetic() || c == '_' => {}
        _ => return false,
    }
    name.len() <= 64
        && name
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-')
}

/// Validate a workflow before execution. Returns issues (errors + warnings).
/// Execution is allowed only when no `Error` issues exist.
pub fn validate_workflow(wf: &Workflow) -> Vec<ValidationIssue> {
    let mut issues = Vec::new();

    if wf.schema_version > CURRENT_SCHEMA_VERSION {
        push_error(
            &mut issues,
            "schema-too-new",
            format!(
                "Workflow schema v{} is newer than supported v{}. Please update Orchevia.",
                wf.schema_version, CURRENT_SCHEMA_VERSION
            ),
            None,
        );
        return issues;
    }

    if wf.name.trim().is_empty() {
        push_error(
            &mut issues,
            "name-required",
            "Workflow name must not be empty.".to_string(),
            None,
        );
    }

    if let Some(source) = wf
        .nodes
        .iter()
        .find(|n| n.kind == NodeKind::Git && n.config.git_op == Some(GitOp::Activity))
    {
        if let Err(message) = crate::motif::validate(wf, &Default::default()) {
            push_error(
                &mut issues,
                "motif-invalid",
                message,
                Some(source.id.clone()),
            );
        }
    }
    let starts: Vec<&Node> = wf
        .nodes
        .iter()
        .filter(|n| n.kind == NodeKind::Start)
        .collect();
    let ends: Vec<&Node> = wf
        .nodes
        .iter()
        .filter(|n| n.kind == NodeKind::End)
        .collect();
    if starts.len() != 1 {
        push_error(
            &mut issues,
            "single-start",
            format!(
                "A workflow needs exactly one start. This one has {}.",
                starts.len()
            ),
            None,
        );
    }
    if ends.is_empty() {
        push_error(
            &mut issues,
            "end-required",
            "Workflow must have at least one End node.".to_string(),
            None,
        );
    }

    let node_ids: std::collections::HashSet<&str> =
        wf.nodes.iter().map(|n| n.id.as_str()).collect();
    for edge in &wf.edges {
        if !node_ids.contains(edge.source.as_str()) {
            push_edge_error(
                &mut issues,
                "edge-unknown-source",
                format!(
                    "The connection '{}' comes from a step that is not there ('{}').",
                    edge.id, edge.source
                ),
                None,
                edge,
            );
        }
        if !node_ids.contains(edge.target.as_str()) {
            push_edge_error(
                &mut issues,
                "edge-unknown-target",
                format!(
                    "The connection '{}' leads to a step that is not there ('{}').",
                    edge.id, edge.target
                ),
                None,
                edge,
            );
        }
        if edge.source == edge.target {
            push_edge_error(
                &mut issues,
                "edge-self-loop",
                format!("The connection '{}' leads from a step to itself.", edge.id),
                Some(edge.source.clone()),
                edge,
            );
        }
    }

    for (code, message, step) in crate::answer_language::problems(wf.defaults.as_ref(), &wf.nodes) {
        push_error(&mut issues, code, message.to_string(), step);
    }
    for problem in crate::ai_rules::problems(wf) {
        push_error(&mut issues, "ai-rules-invalid", problem, None);
    }
    if let Some((code, message)) = crate::worktree::fresh_problem(wf) {
        push_error(&mut issues, code, message, None);
    }

    // Node-level config checks.
    for node in &wf.nodes {
        for problem in crate::checks::problems(node) {
            push_error(
                &mut issues,
                "step-checks-invalid",
                problem,
                Some(node.id.clone()),
            );
        }
        for problem in crate::second_opinion::problems(node) {
            push_error(
                &mut issues,
                "step-second-opinion-invalid",
                problem,
                Some(node.id.clone()),
            );
        }
        if node.config.unfinished.is_some() && crate::unfinished::fits(node.kind) {
            // A run never gets to its other settings.
            if let Some(problem) = crate::unfinished::problem(node) {
                push_error(
                    &mut issues,
                    "step-unfinished-invalid",
                    problem.to_string(),
                    Some(node.id.clone()),
                );
            } else {
                push_warning(
                    &mut issues,
                    "step-unfinished",
                    "This step is not finished. A run stops here.".to_string(),
                    Some(node.id.clone()),
                );
            }
            continue;
        }
        match node.kind {
            NodeKind::Command => {
                let exe = node.config.executable.as_deref().unwrap_or("").trim();
                // A script file runs with `bash` when no interpreter is named.
                if exe.is_empty() && node.config.script_file.is_none() {
                    push_error(
                        &mut issues,
                        "command-executable-required",
                        "Enter the command to run, or choose a script file.".to_string(),
                        Some(node.id.clone()),
                    );
                } else if exe == "compose" {
                    push_warning(
                        &mut issues,
                        "command-executable-suspicious",
                        "`compose` is not a standalone tool here — use executable `docker` with args starting `compose` (or the `docker-compose` binary).".to_string(),
                        Some(node.id.clone()),
                    );
                }
                if let Some(t) = node.config.timeout_secs {
                    if !(1..=MAX_TIMEOUT_SECS).contains(&t) {
                        push_error(
                            &mut issues,
                            "command-timeout-invalid",
                            "Command timeout must be between 1 second and 12 hours (43200)."
                                .to_string(),
                            Some(node.id.clone()),
                        );
                    }
                }
                if let Some(script) = node.config.script_file.as_deref() {
                    validate_script_file(wf, node, script, &mut issues);
                }
                if let Some(message) = shell_run_data_problem(node) {
                    push_warning(
                        &mut issues,
                        "command-shell-run-data",
                        message.to_string(),
                        Some(node.id.clone()),
                    );
                }
                if node.config.publishes.is_none()
                    && node.config.script_file.is_none()
                    && command_publishes(exe, &node.config.args)
                {
                    push_warning(
                        &mut issues,
                        "publish-unmarked",
                        "This command looks like it publishes (a push, a pull request, a release). Turn on Publishes so feedback sent during a run is handled before it runs.".to_string(),
                        Some(node.id.clone()),
                    );
                }
                validate_retry(node, &mut issues);
                validate_max_visits(node, &mut issues);
            }
            NodeKind::Agent => {
                if let Some(group) = node.config.session_group.as_deref() {
                    if group.trim().is_empty()
                        || group.chars().count() > 256
                        || group.contains(['\0', '\n', '\r'])
                    {
                        push_error(
                            &mut issues,
                            "agent-session-group-invalid",
                            "Session group must be 1–256 characters with no line breaks.".into(),
                            Some(node.id.clone()),
                        );
                    }
                    for name in crate::prompt::render_prompt(group, &HashMap::new()).1 {
                        let checked = if name.contains('.') {
                            check_variable_ref(wf, &name, &node_ids)
                        } else {
                            Err(format!(
                                "'{name}' needs its step in front of it: node.{name}.output."
                            ))
                        };
                        if let Err(message) = checked {
                            push_error(
                                &mut issues,
                                "agent-session-variable-invalid",
                                message,
                                Some(node.id.clone()),
                            );
                        }
                    }
                }
                if node
                    .config
                    .session_max_turns
                    .is_some_and(|n| !(1..=20).contains(&n) || node.config.session_group.is_none())
                {
                    push_error(
                        &mut issues,
                        "agent-session-turns-invalid",
                        "Session max turns must be 1–20 and requires a session group.".into(),
                        Some(node.id.clone()),
                    );
                }
                if node.config.max_question_rounds.is_some_and(|n| {
                    !(1..=crate::questions::MAX_ROUNDS).contains(&n)
                        || node.config.ask_questions != Some(true)
                }) {
                    push_error(
                        &mut issues,
                        "agent-question-rounds-invalid",
                        format!(
                            "Question rounds must be 1–{} and need Ask me questions turned on.",
                            crate::questions::MAX_ROUNDS
                        ),
                        Some(node.id.clone()),
                    );
                }
                if node.config.context_max_chars.is_some_and(|n| {
                    !(256..=64000).contains(&n) || node.config.context_refs.is_empty()
                }) {
                    push_error(&mut issues, "agent-context-limit-invalid", "Context budget must be 256–64000 characters and requires context references.".into(), Some(node.id.clone()));
                }
                let mut refs = HashSet::new();
                if node.config.context_refs.len() > 16 {
                    push_error(
                        &mut issues,
                        "agent-context-ref-invalid",
                        "Select at most 16 context references.".into(),
                        Some(node.id.clone()),
                    );
                }
                for id in &node.config.context_refs {
                    if id == &node.id || !node_ids.contains(id.as_str()) || !refs.insert(id) {
                        push_error(&mut issues, "agent-context-ref-invalid", format!("Context reference '{id}' must be a unique, existing, different node."), Some(node.id.clone()));
                    }
                }
                let profile = node.config.agent_profile_id.as_deref().unwrap_or("").trim();
                let role = node.config.agent_role.as_deref().unwrap_or("").trim();
                if profile.is_empty() && role.is_empty() {
                    push_error(
                        &mut issues,
                        "agent-profile-required",
                        "Choose the AI that does this step.".to_string(),
                        Some(node.id.clone()),
                    );
                }
                if !role.is_empty() && !is_known_role(role) {
                    push_warning(
                        &mut issues,
                        "agent-role-unknown",
                        format!("Agent role '{role}' is not a well-known role; resolve it before running."),
                        Some(node.id.clone()),
                    );
                }
                let prompt = node.config.prompt.as_deref().unwrap_or("").trim();
                if prompt.is_empty() {
                    push_error(
                        &mut issues,
                        "agent-prompt-required",
                        "Say what the AI should do in this step.".to_string(),
                        Some(node.id.clone()),
                    );
                }
                if let Some(t) = node.config.timeout_secs {
                    if !(1..=MAX_TIMEOUT_SECS).contains(&t) {
                        push_error(
                            &mut issues,
                            "agent-timeout-invalid",
                            "AI Agent timeout must be between 1 second and 12 hours (43200)."
                                .to_string(),
                            Some(node.id.clone()),
                        );
                    }
                }
                for input in &node.config.input_refs {
                    if !node_ids.contains(input.as_str()) {
                        push_error(
                            &mut issues,
                            "agent-input-unknown",
                            format!("This step uses the result of a step that is not there ('{input}')."),
                            Some(node.id.clone()),
                        );
                    }
                }
                if let Some(n) = node.config.max_tool_calls {
                    if let Err(message) = crate::run_controls::validate_limit_value(
                        "The number of tool uses",
                        n,
                        crate::run_controls::MAX_TOOL_CALL_LIMIT,
                    ) {
                        push_error(
                            &mut issues,
                            "agent-tool-allowance-invalid",
                            message,
                            Some(node.id.clone()),
                        );
                    }
                }
                if let Some(n) = node.config.max_subagents {
                    if let Err(message) = crate::run_controls::validate_limit_value(
                        "The number of helpers",
                        n,
                        crate::run_controls::MAX_SUBAGENT_LIMIT,
                    ) {
                        push_error(
                            &mut issues,
                            "agent-subagent-allowance-invalid",
                            message,
                            Some(node.id.clone()),
                        );
                    }
                }
                for message in crate::permissions::validate_tool_rules(
                    &node.config.required_tools,
                    "Required tools",
                ) {
                    push_error(
                        &mut issues,
                        "agent-required-tools-invalid",
                        message,
                        Some(node.id.clone()),
                    );
                }
                validate_retry(node, &mut issues);
                validate_max_visits(node, &mut issues);
            }
            NodeKind::Condition => {
                match node.config.condition.as_ref() {
                    None => push_error(
                        &mut issues,
                        "condition-required",
                        "Say what this condition looks at.".to_string(),
                        Some(node.id.clone()),
                    ),
                    Some(condition) => {
                        if condition.clauses.is_empty() {
                            push_error(
                                &mut issues,
                                "condition-required",
                                "Say what this condition looks at.".to_string(),
                                Some(node.id.clone()),
                            );
                        }
                        for clause in &condition.clauses {
                            if clause.variable && clause.named().is_none() {
                                push_error(
                                    &mut issues,
                                    "condition-unknown-ref",
                                    crate::conditions::no_value(&clause.right),
                                    Some(node.id.clone()),
                                );
                            }
                            let names = [Some(clause.left.as_str()), clause.named()];
                            for name in names.into_iter().flatten() {
                                let Err(message) = check_variable_ref(wf, name, &node_ids) else {
                                    continue;
                                };
                                push_error(
                                    &mut issues,
                                    "condition-unknown-ref",
                                    format!("Condition references unknown variable: {message}"),
                                    Some(node.id.clone()),
                                );
                            }
                            if clause.op == ConditionOp::VerdictIs && !is_verdict(&clause.right) {
                                push_error(
                                    &mut issues,
                                    "condition-verdict-invalid",
                                    "A strict condition compares with PASS or FAIL.".to_string(),
                                    Some(node.id.clone()),
                                );
                            }
                            // Every text contains an empty one.
                            let looks_inside = matches!(
                                clause.op,
                                ConditionOp::Contains | ConditionOp::NotContains
                            );
                            if looks_inside && clause.right.is_empty() {
                                // Older versions let it run, so it still does.
                                push_warning(
                                    &mut issues,
                                    "condition-value-required",
                                    CONDITION_NEEDS_VALUE.to_string(),
                                    Some(node.id.clone()),
                                );
                            }
                        }
                        // Branch edges: exactly one true + one false outgoing.
                        let outs: Vec<&Edge> =
                            wf.edges.iter().filter(|e| e.source == node.id).collect();
                        let has_true = outs.iter().any(|e| {
                            classify_edge_label(e.label.as_deref()) == EdgeKind::TrueBranch
                        });
                        let has_false = outs.iter().any(|e| {
                            classify_edge_label(e.label.as_deref()) == EdgeKind::FalseBranch
                        });
                        if !has_true || !has_false {
                            push_error(
                                &mut issues,
                                "condition-branches-required",
                                "A condition needs two ways: one for yes and one for no."
                                    .to_string(),
                                Some(node.id.clone()),
                            );
                        }
                    }
                }
                validate_max_visits(node, &mut issues);
            }
            NodeKind::Start | NodeKind::End | NodeKind::Approval => {
                validate_max_visits(node, &mut issues);
            }
            NodeKind::Git => {
                match node.config.git_op.as_ref() {
                    None => push_error(
                        &mut issues,
                        "git-op-required",
                        "Choose what to do with Git.".to_string(),
                        Some(node.id.clone()),
                    ),
                    Some(op) => {
                        validate_git_op(node, op, default_branch(wf), &mut issues);
                        if crate::worktree::enabled(wf)
                            && matches!(
                                op,
                                GitOp::WorktreeAdd { .. } | GitOp::WorktreeRemove { .. }
                            )
                        {
                            push_error(
                                &mut issues,
                                "git-worktree-managed",
                                crate::worktree::OWN_WORKTREE_STEP.to_string(),
                                Some(node.id.clone()),
                            );
                        }
                    }
                }
                if node
                    .config
                    .working_dir
                    .as_deref()
                    .unwrap_or("")
                    .trim()
                    .is_empty()
                    && wf
                        .defaults
                        .as_ref()
                        .and_then(|d| d.repo_dir.as_deref())
                        .unwrap_or("")
                        .trim()
                        .is_empty()
                {
                    push_error(
                        &mut issues,
                        "git-dir-required",
                        "Choose the folder of the project, in this step or in the settings of the workflow.".to_string(),
                        Some(node.id.clone()),
                    );
                }
                validate_max_visits(node, &mut issues);
            }
            NodeKind::GitHub => {
                match node.config.github_op.as_ref() {
                    None => push_error(
                        &mut issues,
                        "github-op-required",
                        "Choose what to do on GitHub.".to_string(),
                        Some(node.id.clone()),
                    ),
                    Some(op) => validate_github_op(node, op, default_branch(wf), &mut issues),
                }
                if node
                    .config
                    .working_dir
                    .as_deref()
                    .unwrap_or("")
                    .trim()
                    .is_empty()
                    && wf
                        .defaults
                        .as_ref()
                        .and_then(|d| d.repo_dir.as_deref())
                        .unwrap_or("")
                        .trim()
                        .is_empty()
                {
                    push_error(
                        &mut issues,
                        "git-dir-required",
                        "Choose the folder of the project, in this step or in the settings of the workflow.".to_string(),
                        Some(node.id.clone()),
                    );
                }
                validate_max_visits(node, &mut issues);
            }
            NodeKind::Ticket => {
                if node
                    .config
                    .ticket_key
                    .as_deref()
                    .unwrap_or("")
                    .trim()
                    .is_empty()
                {
                    push_error(
                        &mut issues,
                        "ticket-key-required",
                        "Enter which ticket, for example DEV-1234.".to_string(),
                        Some(node.id.clone()),
                    );
                }
                if node
                    .config
                    .mcp_server_id
                    .as_deref()
                    .unwrap_or("")
                    .trim()
                    .is_empty()
                {
                    push_error(
                        &mut issues,
                        "ticket-server-required",
                        "Choose the app that has the ticket (Jira or Shortcut).".to_string(),
                        Some(node.id.clone()),
                    );
                }
                validate_max_visits(node, &mut issues);
            }
            NodeKind::Mcp => {
                if node
                    .config
                    .mcp_server_id
                    .as_deref()
                    .unwrap_or("")
                    .trim()
                    .is_empty()
                {
                    push_error(
                        &mut issues,
                        "mcp-server-required",
                        "Choose the app.".to_string(),
                        Some(node.id.clone()),
                    );
                }
                if node
                    .config
                    .mcp_tool
                    .as_deref()
                    .unwrap_or("")
                    .trim()
                    .is_empty()
                {
                    push_error(
                        &mut issues,
                        "mcp-tool-required",
                        "Choose the tool of the app.".to_string(),
                        Some(node.id.clone()),
                    );
                }
                validate_max_visits(node, &mut issues);
            }
            NodeKind::Workflow => {
                validate_workflow_step(wf, node, &node_ids, &mut issues);
                validate_max_visits(node, &mut issues);
            }
            NodeKind::Http
            | NodeKind::Data
            | NodeKind::Wait
            | NodeKind::Message
            | NodeKind::File => {
                validate_plain_step(wf, node, &node_ids, &mut issues);
                validate_max_visits(node, &mut issues);
                if node.kind == NodeKind::Http {
                    validate_retry(node, &mut issues);
                }
            }
        }
        let own = |kind: NodeKind, set: bool| set && node.kind != kind;
        if own(
            NodeKind::Http,
            node.config.http.is_some()
                || node.config.website.is_some()
                || node.config.app_action.is_some(),
        ) || own(NodeKind::Data, node.config.data.is_some())
            || own(NodeKind::Wait, node.config.wait_secs.is_some())
            || own(NodeKind::File, node.config.file.is_some())
            || own(
                NodeKind::Message,
                node.config.send_to.is_some()
                    || node.config.subject.is_some()
                    || node.config.draft.is_some(),
            )
            || own(NodeKind::Approval, node.config.exact.is_some())
            || own(NodeKind::Agent, node.config.skip_ai_rules.is_some())
            || node.config.unfinished.is_some()
        {
            push_error(
                &mut issues,
                "step-settings-misplaced",
                "This step has settings of another kind of step.".to_string(),
                Some(node.id.clone()),
            );
        }
        if node.kind != NodeKind::Workflow
            && (node.config.workflow_id.is_some()
                || node.config.workflow_inputs.is_some()
                || node.config.for_each.is_some()
                || node.config.on_item_failure.is_some())
        {
            push_error(
                &mut issues,
                "nested-settings-misplaced",
                "Only a \"Run a workflow\" step can choose a workflow, its inputs or a list."
                    .to_string(),
                Some(node.id.clone()),
            );
        }
        // Usage allowances only apply to AI Agent nodes: anywhere else they
        // would be silently ignored, so they are rejected instead of dropped.
        if node.kind != NodeKind::Agent
            && (node.config.max_tool_calls.is_some() || node.config.max_subagents.is_some())
        {
            push_error(
                &mut issues,
                "agent-allowance-misplaced",
                "Only an AI step has numbers of tool uses and helpers.".to_string(),
                Some(node.id.clone()),
            );
        }
        if node.kind != NodeKind::Agent && !node.config.required_tools.is_empty() {
            push_error(
                &mut issues,
                "agent-required-tools-misplaced",
                "Required tools only apply to AI Agent nodes.".to_string(),
                Some(node.id.clone()),
            );
        }
        if node.kind != NodeKind::Command && node.config.script_file.is_some() {
            push_error(
                &mut issues,
                "command-script-misplaced",
                "Only Command steps run script files.".to_string(),
                Some(node.id.clone()),
            );
        }
        if node.config.publishes.is_some()
            && matches!(
                node.kind,
                NodeKind::Start
                    | NodeKind::End
                    | NodeKind::Condition
                    | NodeKind::Approval
                    | NodeKind::Data
                    | NodeKind::Wait
                    | NodeKind::File
            )
        {
            push_error(
                &mut issues,
                "publish-misplaced",
                "Only steps that do work (commands, AI agents, Git, GitHub, tickets, MCP, web services, messages, other workflows) can publish.".to_string(),
                Some(node.id.clone()),
            );
        }
        // Prompt template variable references (agent nodes).
        if node.kind == NodeKind::Agent {
            if let Some(template) = node.config.prompt.as_deref() {
                for name in crate::prompt::referenced_variables(template) {
                    if let Err(message) = check_variable_ref(wf, &name, &node_ids) {
                        push_error(
                            &mut issues,
                            "prompt-unknown-variable",
                            format!("Prompt references unknown variable: {message}"),
                            Some(node.id.clone()),
                        );
                    }
                }
            }
        }
    }

    // An approval never fails, so a wrong name in its text is only a warning.
    for node in wf.nodes.iter().filter(|n| n.kind == NodeKind::Approval) {
        let text = node.config.message.as_deref().unwrap_or_default();
        for name in crate::prompt::referenced_variables(text) {
            if let Err(message) = check_variable_ref(wf, &name, &node_ids) {
                push_warning(
                    &mut issues,
                    "approval-unknown-variable",
                    format!("The approval shows this name as it is: {message}"),
                    Some(node.id.clone()),
                );
            }
        }
    }

    // The memory runs continue: only inputs and the workflow's own name or
    // id fill it in; anything else would leave every run without memory.
    if let Some(template) = wf.defaults.as_ref().and_then(|d| d.memory.as_deref()) {
        if let Some(message) = memory_name_problem(wf, template) {
            push_warning(&mut issues, "memory-name-invalid", message, None);
        }
    }

    // Workflow inputs: names valid + unique.
    {
        let mut seen_inputs = std::collections::HashSet::new();
        for input in &wf.inputs {
            if !is_valid_input_name(&input.name) {
                push_error(
                    &mut issues,
                    "input-name-invalid",
                    format!(
                        "Input name '{}' must start with a letter/underscore and hold letters, digits, '_' or '-'.",
                        input.name
                    ),
                    None,
                );
            }
            if !seen_inputs.insert(input.name.clone()) {
                push_error(
                    &mut issues,
                    "input-duplicate",
                    format!("Duplicate workflow input '{}'.", input.name),
                    None,
                );
            }
            if let Some(problem) = input_settings_problem(input) {
                push_error(&mut issues, "input-settings-invalid", problem, None);
            }
        }
    }

    // Workflow-wide usage limits (v0.1.14): optional, errors on
    // zero/out-of-range values. Absent preserves ordinary execution.
    if let Some(limits) = &wf.limits {
        if let Err(message) = crate::run_controls::validate_workflow_limits(limits) {
            push_error(&mut issues, "workflow-limits-invalid", message, None);
        }
    }

    // Edge labels: true/false only make sense on Condition outputs; unknown
    // labels warn (treated as success at runtime).
    {
        let by_id: std::collections::HashMap<&str, &Node> =
            wf.nodes.iter().map(|n| (n.id.as_str(), n)).collect();
        for edge in &wf.edges {
            let kind = classify_edge_label(edge.label.as_deref());
            if kind == EdgeKind::Unknown {
                push_warning(
                    &mut issues,
                    "edge-label-unknown",
                    format!(
                        "The connection '{}' has the unknown name '{}'. It is followed when the step worked.",
                        edge.id,
                        edge.label.as_deref().unwrap_or("")
                    ),
                    None,
                );
                if let Some(issue) = issues.last_mut() {
                    issue.edge_id = Some(edge.id.clone());
                }
                continue;
            }
            if matches!(kind, EdgeKind::TrueBranch | EdgeKind::FalseBranch) {
                let source_kind = by_id.get(edge.source.as_str()).map(|n| n.kind);
                if source_kind != Some(NodeKind::Condition) {
                    push_edge_error(
                        &mut issues,
                        "edge-label-misplaced",
                        format!(
                            "The connection '{}' is for yes or no, but does not come from a condition.",
                            edge.id
                        ),
                        None,
                        edge,
                    );
                }
            }
        }
    }

    // Cycles: every loop-back edge must pass through a Condition (loop guard)
    // and every node on the cycle needs an explicit bound (max_visits >= 2).
    {
        let loop_edges = find_loop_edges(wf);
        let by_id: std::collections::HashMap<&str, &Node> =
            wf.nodes.iter().map(|n| (n.id.as_str(), n)).collect();
        // A node on several loops still needs one bound: report it once.
        let mut unbounded: HashSet<&str> = HashSet::new();
        for edge in wf.edges.iter().filter(|e| loop_edges.contains(&e.id)) {
            // Nodes on this cycle: reachable from target AND able to reach source.
            let from_target = reachable_from(wf, &edge.target);
            let cycle_nodes: Vec<&Node> = wf
                .nodes
                .iter()
                .filter(|n| from_target.contains(&n.id) && can_reach(wf, &n.id, &edge.source))
                .collect();
            if !cycle_nodes.iter().any(|n| n.kind == NodeKind::Condition) {
                push_edge_error(
                    &mut issues,
                    "cycle-needs-condition",
                    format!(
                        "The loop over the connection '{}' has no way out. Put a condition in it that can leave it.",
                        edge.id
                    ),
                    Some(edge.source.clone()),
                    edge,
                );
            }
            for node in cycle_nodes {
                if node.config.max_visits.unwrap_or(1) < 2 && unbounded.insert(node.id.as_str()) {
                    push_error(
                        &mut issues,
                        "cycle-unbounded",
                        format!(
                            "'{}' is in a loop. Say how often it may run, at least 2 times.",
                            node_label(node)
                        ),
                        Some(node.id.clone()),
                    );
                }
            }
        }
        // Loop edges into End nodes make no sense (End terminates).
        for edge in wf.edges.iter().filter(|e| loop_edges.contains(&e.id)) {
            if by_id.get(edge.target.as_str()).map(|n| n.kind) == Some(NodeKind::End) {
                push_edge_error(
                    &mut issues,
                    "cycle-into-end",
                    format!(
                        "The connection '{}' of a loop leads to the end, which stops the run.",
                        edge.id
                    ),
                    Some(edge.target.clone()),
                    edge,
                );
            }
        }
    }

    // Reachability: nodes unreachable from Start produce warnings.
    if starts.len() == 1 {
        // `starts[0]` is safe: length checked above.
        let start_id = starts[0].id.clone();
        let mut reachable = std::collections::HashSet::new();
        let mut stack = vec![start_id.as_str()];
        // Build adjacency.
        let mut outgoing: std::collections::HashMap<&str, Vec<&str>> =
            std::collections::HashMap::new();
        for edge in &wf.edges {
            outgoing
                .entry(edge.source.as_str())
                .or_default()
                .push(edge.target.as_str());
        }
        while let Some(current) = stack.pop() {
            if !reachable.insert(current) {
                continue;
            }
            if let Some(next) = outgoing.get(current) {
                stack.extend(next.iter());
            }
        }
        for node in &wf.nodes {
            if !reachable.contains(node.id.as_str()) {
                push_warning(
                    &mut issues,
                    "unreachable-node",
                    format!(
                        "'{}' never runs: nothing leads to it from the start.",
                        node_label(node)
                    ),
                    Some(node.id.clone()),
                );
            }
        }
        // Dead-end check: non-End nodes with no outgoing edge.
        for node in &wf.nodes {
            if node.kind == NodeKind::End {
                continue;
            }
            let has_outgoing = wf.edges.iter().any(|e| e.source == node.id);
            if has_outgoing {
                continue;
            }
            // A terminal Approval/Command node is suspicious.
            push_warning(
                &mut issues,
                "dead-end-node",
                format!(
                    "Nothing comes after '{}', so the run ends there.",
                    node_label(node)
                ),
                Some(node.id.clone()),
            );
        }
    }

    issues
}

fn push_error(
    issues: &mut Vec<ValidationIssue>,
    code: &str,
    message: String,
    node_id: Option<String>,
) {
    debug_assert!(VALIDATION_CODES.contains(&code), "unlisted code {code}");
    issues.push(ValidationIssue {
        code: code.to_string(),
        message,
        severity: ValidationSeverity::Error,
        node_id,
        edge_id: None,
    });
}

/// An error about one connection (and optionally the step it points at).
fn push_edge_error(
    issues: &mut Vec<ValidationIssue>,
    code: &str,
    message: String,
    node_id: Option<String>,
    edge: &Edge,
) {
    push_error(issues, code, message, node_id);
    if let Some(issue) = issues.last_mut() {
        issue.edge_id = Some(edge.id.clone());
    }
}

fn push_warning(
    issues: &mut Vec<ValidationIssue>,
    code: &str,
    message: String,
    node_id: Option<String>,
) {
    debug_assert!(VALIDATION_CODES.contains(&code), "unlisted code {code}");
    issues.push(ValidationIssue {
        code: code.to_string(),
        message,
        severity: ValidationSeverity::Warning,
        node_id,
        edge_id: None,
    });
}

/// An issue in a list or an error, with the step it is about. Mirrored by
/// `issueLine` of the UI.
pub fn issue_line(wf: &Workflow, issue: &ValidationIssue) -> String {
    let label = issue
        .node_id
        .as_deref()
        .and_then(|id| wf.nodes.iter().find(|node| node.id == id))
        .map(|node| {
            node.label
                .as_deref()
                .map(str::trim)
                .filter(|label| !label.is_empty())
                .unwrap_or(&node.id)
        });
    match label {
        Some(label) if !issue.message.contains(&format!("'{label}'")) => {
            format!("{label}: {}", issue.message)
        }
        _ => issue.message.clone(),
    }
}

fn node_label(node: &Node) -> String {
    node.label
        .clone()
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| format!("{:?} ({})", node.kind, node.id))
}

/// The workflow's default branch, trimmed, when one is set. The engine fills
/// blank branch fields from it, so validation accepts them too.
fn default_branch(wf: &Workflow) -> Option<&str> {
    wf.defaults
        .as_ref()
        .and_then(|d| d.branch.as_deref())
        .map(str::trim)
        .filter(|s| !s.is_empty())
}

/// Validate per-operation Git fields.
fn validate_git_op(
    node: &Node,
    op: &GitOp,
    default_branch: Option<&str>,
    issues: &mut Vec<ValidationIssue>,
) {
    let blank = |s: &str| s.trim().is_empty();
    let mut err = |code: &str, message: String| {
        push_error(issues, code, message, Some(node.id.clone()));
    };
    match op {
        GitOp::Status
        | GitOp::Activity
        | GitOp::DiffSummary
        | GitOp::WorktreeList
        | GitOp::Remotes => {}
        GitOp::BranchCreate { name } | GitOp::Checkout { name, .. } => {
            let name = if blank(name) {
                default_branch.unwrap_or("")
            } else {
                name.as_str()
            };
            if blank(name) {
                err(
                    "git-branch-required",
                    "Git branch operation needs a name: set it on the step or set a workflow default branch.".to_string(),
                );
            } else if let Err(message) = crate::git::validate_branch_name(name) {
                err("git-branch-invalid", message);
            }
        }
        GitOp::Stage { paths } => {
            if paths.iter().all(|p| blank(p)) {
                err(
                    "git-paths-required",
                    "Stage needs at least one explicit path (no implicit -A).".to_string(),
                );
            }
        }
        GitOp::Commit { message } => {
            if blank(message) {
                err(
                    "git-message-required",
                    "Commit needs an explicit message.".to_string(),
                );
            }
        }
        GitOp::WorktreeAdd { path, branch } => {
            if blank(path) {
                err(
                    "git-path-required",
                    "Worktree needs an explicit path.".to_string(),
                );
            }
            if let Some(name) = branch {
                if !blank(name) {
                    if let Err(message) = crate::git::validate_branch_name(name) {
                        err("git-branch-invalid", message);
                    }
                }
            }
        }
        GitOp::WorktreeRemove { path } => {
            if blank(path) {
                err(
                    "git-path-required",
                    "Worktree removal needs an explicit path.".to_string(),
                );
            }
        }
    }
}

/// Validate per-operation GitHub fields.
fn validate_github_op(
    node: &Node,
    op: &GitHubOp,
    default_branch: Option<&str>,
    issues: &mut Vec<ValidationIssue>,
) {
    let mut err = |code: &str, message: String| {
        push_error(issues, code, message, Some(node.id.clone()));
    };
    match op {
        GitHubOp::PrStatus
        | GitHubOp::ListPrs { .. }
        | GitHubOp::PrDetails { .. }
        | GitHubOp::PrFiles { .. }
        | GitHubOp::PrChecks { .. }
        | GitHubOp::WaitChecks { .. }
        | GitHubOp::WaitReview { .. }
        | GitHubOp::PushBranch { .. }
        | GitHubOp::IssueDetails { .. }
        | GitHubOp::ListIssues { .. } => {}
        GitHubOp::AskReview { reviewers, .. } => {
            if reviewers.trim().is_empty() {
                err(
                    "github-reviewers-required",
                    "Write who should review the pull request.".to_string(),
                );
            }
        }
        GitHubOp::AnswerConversations { answers, .. } => {
            if answers.trim().is_empty() {
                err(
                    "github-answers-required",
                    "Choose the step that writes the answers.".to_string(),
                );
            }
        }
        GitHubOp::CommentIssue { body, .. } => {
            if body.trim().is_empty() {
                err(
                    "github-body-required",
                    "Comments need an explicit body.".to_string(),
                );
            }
        }
        GitHubOp::RunWorkflow {
            workflow,
            artifacts_dir,
            ..
        } => {
            if workflow.trim().is_empty() {
                err(
                    "github-workflow-required",
                    "Running a GitHub Actions workflow needs its file name or name (e.g. build.yml)."
                        .to_string(),
                );
            } else if !workflow_name_ok(workflow) {
                err(
                    "github-workflow-required",
                    "A workflow name must not start with '-' or hold line breaks.".to_string(),
                );
            }
            if let Some(dir) = artifacts_dir {
                if !artifacts_dir_ok(dir) {
                    err(
                        "github-artifacts-dir-invalid",
                        "The artifacts folder must be a relative folder inside the repository (no '..', not absolute).".to_string(),
                    );
                }
            }
        }
        GitHubOp::CreatePr {
            title, base, head, ..
        } => {
            if title.trim().is_empty() {
                err(
                    "github-title-required",
                    "PR creation needs an explicit title.".to_string(),
                );
            }
            if base.trim().is_empty() || (head.trim().is_empty() && default_branch.is_none()) {
                err(
                    "github-branches-required",
                    "PR creation needs base and head branches (a blank head uses the workflow default branch).".to_string(),
                );
            }
        }
        GitHubOp::PostComment { body, .. } => {
            if body.trim().is_empty() {
                err(
                    "github-body-required",
                    "Comments need an explicit body.".to_string(),
                );
            }
        }
    }
}

/// An artifacts folder stays inside the repository: relative, no `..`
/// component, not blank, one line. Templated values are checked as written.
pub fn artifacts_dir_ok(dir: &str) -> bool {
    let dir = dir.trim();
    !dir.is_empty()
        && !dir.starts_with('/')
        && !dir.starts_with('~')
        && !dir.starts_with('\\')
        && !dir.starts_with('-')
        && !dir.contains(['\0', '\n', '\r'])
        && !dir
            .split(['/', '\\'])
            .any(|part| part == ".." || part.eq_ignore_ascii_case(".git"))
        // A drive letter (`C:`), counted in characters like the TypeScript
        // twin, so both sides agree on any text.
        && dir.chars().nth(1) != Some(':')
}

/// A workflow name or file is one argument to `gh workflow run`: never an
/// option, never more than one line.
pub fn workflow_name_ok(workflow: &str) -> bool {
    let workflow = workflow.trim();
    !workflow.starts_with('-') && !workflow.contains(['\0', '\n', '\r'])
}

/// Validate a Command step's script path (its existence is checked when the
/// step runs, on the machine that runs it).
fn validate_script_file(
    wf: &Workflow,
    node: &Node,
    script: &str,
    issues: &mut Vec<ValidationIssue>,
) {
    if script.trim().is_empty() {
        push_error(
            issues,
            "command-script-required",
            "Choose the script file this step runs.".to_string(),
            Some(node.id.clone()),
        );
        return;
    }
    if script.contains("{{") {
        push_error(
            issues,
            "command-script-templated",
            "Script file paths are not templated: use a fixed path and pass values as arguments."
                .to_string(),
            Some(node.id.clone()),
        );
    }
    let has_dir = |dir: Option<&str>| dir.is_some_and(|d| !d.trim().is_empty());
    if !script_path_is_rooted(script)
        && !has_dir(node.config.working_dir.as_deref())
        && !has_dir(wf.defaults.as_ref().and_then(|d| d.repo_dir.as_deref()))
    {
        push_error(
            issues,
            "command-script-dir-required",
            "A relative script path needs a working folder: set one on the step, or one for the whole workflow in its settings.".to_string(),
            Some(node.id.clone()),
        );
    }
}

/// Validate a retry policy: bounded attempts, sane delay.
fn validate_retry(node: &Node, issues: &mut Vec<ValidationIssue>) {
    if let Some(retry) = node.config.retry.as_ref() {
        if !(1..=10).contains(&retry.max_attempts) {
            push_error(
                issues,
                "retry-unbounded",
                "Retry max attempts must be between 1 and 10.".to_string(),
                Some(node.id.clone()),
            );
        }
        if retry.delay_ms > 60_000 {
            push_error(
                issues,
                "retry-delay-invalid",
                "Retry delay must not exceed 60 seconds.".to_string(),
                Some(node.id.clone()),
            );
        }
    }
}

/// Validate the loop bound: 1 (default, no loop) through 100.
fn validate_max_visits(node: &Node, issues: &mut Vec<ValidationIssue>) {
    if let Some(max) = node.config.max_visits {
        if !(1..=100).contains(&max) {
            push_error(
                issues,
                "loop-limit-invalid",
                "How often a step may run must be between 1 and 100.".to_string(),
                Some(node.id.clone()),
            );
        }
    }
}

/// Web request, Change data, Wait and Send a message (v1.2.0).
/// Mirrored by `plainStepIssues` in `src/lib/workflow.ts`.
fn validate_plain_step(
    wf: &Workflow,
    node: &Node,
    node_ids: &std::collections::HashSet<&str>,
    issues: &mut Vec<ValidationIssue>,
) {
    let config = &node.config;
    let mut names = Vec::new();
    match node.kind {
        NodeKind::Http if config.app_action.is_some() => {
            let action = config.app_action.clone().unwrap_or_default();
            if config.http.is_some() || config.website.is_some() {
                let message =
                    "This step works with an app, so it cannot have an address or a website too.";
                push_error(
                    issues,
                    "http-invalid",
                    message.into(),
                    Some(node.id.clone()),
                );
            }
            for (hint, message) in crate::business::problems(&action) {
                let id = Some(node.id.clone());
                if hint {
                    push_warning(issues, "app-connection-missing", message, id);
                } else {
                    push_error(issues, "http-invalid", message, id);
                }
            }
            for text in action.templates() {
                names.extend(crate::prompt::referenced_variables(text));
            }
            names.sort();
            names.dedup();
        }
        NodeKind::Http if config.website.is_some() => {
            let chosen = config.website.clone().unwrap_or_default();
            for message in crate::web_export::step_problems(&chosen, config.http.is_some()) {
                push_error(issues, "http-invalid", message, Some(node.id.clone()));
            }
        }
        NodeKind::Http => {
            let request = config.http.clone().unwrap_or_default();
            for (warning, message) in crate::web_request::problems(&request) {
                let id = Some(node.id.clone());
                if warning {
                    push_warning(issues, "http-key-in-header", message, id);
                } else {
                    push_error(issues, "http-invalid", message, id);
                }
            }
            names = crate::web_request::referenced(&request);
        }
        NodeKind::Data => {
            let change = config.data.clone().unwrap_or_default();
            if change.source.trim().is_empty() {
                let message = "Choose the data this step changes.".to_string();
                push_error(issues, "data-invalid", message, Some(node.id.clone()));
            }
            for message in crate::data::problems(&change) {
                push_error(issues, "data-invalid", message, Some(node.id.clone()));
            }
            names = crate::data::referenced(&change);
        }
        NodeKind::File => {
            let work = config.file.clone().unwrap_or_default();
            for message in crate::file_step::problems(&work) {
                push_error(issues, "file-invalid", message, Some(node.id.clone()));
            }
            names = crate::file_step::referenced(&work);
        }
        NodeKind::Wait => {
            if !(1..=MAX_TIMEOUT_SECS).contains(&config.wait_secs.unwrap_or(0)) {
                push_error(
                    issues,
                    "wait-time-invalid",
                    "Choose how long to wait, from 1 second to 12 hours.".to_string(),
                    Some(node.id.clone()),
                );
            }
        }
        _ => {
            let text = config.message.as_deref().unwrap_or("");
            let draft = config.draft.as_ref();
            if text.trim().is_empty() {
                let message = match draft {
                    Some(_) => "Write the text of the reply.",
                    None => "Write the message to send.",
                };
                push_error(
                    issues,
                    "message-text-required",
                    message.to_string(),
                    Some(node.id.clone()),
                );
            }
            let mut templates = vec![text, config.subject.as_deref().unwrap_or("")];
            if let Some(draft) = draft {
                for message in draft.problems(config) {
                    push_error(issues, "draft-invalid", message, Some(node.id.clone()));
                }
                templates.extend([draft.account.as_str(), draft.reply_to.as_str()]);
            }
            for template in templates {
                names.extend(crate::prompt::referenced_variables(template));
            }
            names.sort();
            names.dedup();
        }
    }
    for name in names {
        if let Err(problem) = check_variable_ref(wf, &name, node_ids) {
            push_error(
                issues,
                "step-variable-unknown",
                format!("This step uses an unknown variable: {problem}"),
                Some(node.id.clone()),
            );
        }
    }
}

/// A step that runs another workflow, as far as this workflow alone can tell.
/// What needs the other workflows is checked in `nested::check`.
fn validate_workflow_step(
    wf: &Workflow,
    node: &Node,
    node_ids: &std::collections::HashSet<&str>,
    issues: &mut Vec<ValidationIssue>,
) {
    let config = &node.config;
    let target = config.workflow_id.as_deref().unwrap_or("").trim();
    if target.is_empty() {
        push_error(
            issues,
            "nested-workflow-required",
            "Choose the workflow this step runs.".to_string(),
            Some(node.id.clone()),
        );
    } else if target == wf.id {
        push_error(
            issues,
            "nested-workflow-loop",
            "A workflow cannot run itself.".to_string(),
            Some(node.id.clone()),
        );
    }
    if let Some(list) = config.for_each.as_deref() {
        if list.trim().is_empty() {
            push_error(
                issues,
                "nested-list-required",
                "Choose the list this step goes through.".to_string(),
                Some(node.id.clone()),
            );
        }
        for name in crate::prompt::referenced_variables(list) {
            if let Err(message) = check_variable_ref(wf, &name, node_ids) {
                push_error(
                    issues,
                    "nested-variable-unknown",
                    format!("The list uses an unknown variable: {message}"),
                    Some(node.id.clone()),
                );
            }
        }
    }
    for (input, template) in config.workflow_inputs.iter().flatten() {
        for name in crate::prompt::referenced_variables(template) {
            if config.for_each.is_some() && matches!(name.as_str(), "item" | "itemIndex") {
                continue;
            }
            if let Err(message) = check_variable_ref(wf, &name, node_ids) {
                push_error(
                    issues,
                    "nested-variable-unknown",
                    format!("The value for '{input}' uses an unknown variable: {message}"),
                    Some(node.id.clone()),
                );
            }
        }
    }
}

/// Whether an action of an app has this in its result.
fn gives(node: &Node, field: &str) -> bool {
    let action = node.config.app_action.as_ref();
    node.kind == NodeKind::Http
        && action.is_some_and(|action| action.gives().iter().any(|name| name == field))
}

/// Check a `dotted.path` variable reference against workflow inputs, node
/// ids, and the `workflow.*` namespace. Returns `Ok(())` or a description.
fn check_variable_ref(
    wf: &Workflow,
    name: &str,
    node_ids: &std::collections::HashSet<&str>,
) -> Result<(), String> {
    if ["run.id", "run.date", "run.time", "run.weekday"].contains(&name) {
        return Ok(());
    }
    let mut parts = name.split('.');
    match parts.next().unwrap_or("") {
        "workflow" => match parts.next().unwrap_or("") {
            "name" | "id" => Ok(()),
            other => Err(format!("'{name}': workflow has no field '{other}'.")),
        },
        "input" => match parts.next() {
            Some(input) if wf.inputs.iter().any(|i| i.name == input) => Ok(()),
            Some(input) => Err(format!("'{name}': no workflow input '{input}'.")),
            None => Err(format!("'{name}': expected input.<name>.")),
        },
        // Ticket aliases resolve at runtime from the latest ticket result.
        "ticket" => match parts.next() {
            Some("key" | "title" | "description" | "acceptanceCriteria" | "status" | "url") => {
                Ok(())
            }
            Some(field) => Err(format!("'{name}': ticket has no field '{field}'.")),
            None => Err(format!("'{name}': expected ticket.<field>.")),
        },
        "node" => match parts.next() {
            Some(id) if node_ids.contains(id) => match parts.next() {
                None | Some("output" | "status" | "exitCode" | "severity" | "visits") => Ok(()),
                Some(field)
                    if (wf.nodes.iter()).any(|node| {
                        node.id == id && crate::file_step::values_of(node).contains(&field)
                    }) =>
                {
                    Ok(())
                }
                Some("report" | "claims")
                    if (wf.nodes.iter()).any(|node| {
                        let change = node.config.data.as_ref();
                        node.id == id && change.is_some_and(|change| change.check().is_some())
                    }) =>
                {
                    Ok(())
                }
                Some(field)
                    if (wf.nodes.iter()).any(|node| node.id == id && gives(node, field)) =>
                {
                    Ok(())
                }
                Some(field) => Err(format!("'{name}': a step gives no '{field}'.")),
            },
            Some(id) => Err(format!("'{name}': there is no step '{id}'.")),
            None => Err(format!("'{name}': expected node.<id>[.field].")),
        },
        // Bare single-segment names are legacy shorthand for node outputs.
        other if !name.contains('.') => {
            if node_ids.contains(other) {
                Ok(())
            } else {
                Err(format!(
                    "'{name}' is not a result, an answer or a value of this workflow."
                ))
            }
        }
        _ => Err(format!(
            "'{name}': must start with workflow., input., or node.."
        )),
    }
}

/// Compute a deterministic execution order by walking from Start following
/// edges. Milestone 1 supports linear flows: at each step the first outgoing
/// edge (in definition order) is taken. Returns node ids in visit order.
/// Stops at End nodes, dead ends, or cycles (cycle reported as an error).
pub fn plan_execution_order(wf: &Workflow) -> Result<Vec<String>, String> {
    let start = wf
        .nodes
        .iter()
        .find(|n| n.kind == NodeKind::Start)
        .ok_or_else(|| "Workflow has no Start node.".to_string())?;
    let mut order = Vec::new();
    let mut visited = std::collections::HashSet::new();
    let mut current = start.id.clone();
    loop {
        if !visited.insert(current.clone()) {
            return Err(format!("The steps go in a circle at '{current}'."));
        }
        order.push(current.clone());
        let node = wf
            .nodes
            .iter()
            .find(|n| n.id == current)
            .ok_or_else(|| format!("Unknown node '{current}'."))?;
        if node.kind == NodeKind::End {
            break;
        }
        let next = wf.edges.iter().find(|e| e.source == current);
        match next {
            Some(edge) => current = edge.target.clone(),
            None => break,
        }
    }
    Ok(order)
}

/// First-run sample: Start → Inspect Environment → Run Command → End.
/// Safe everywhere (`uname`, `echo`), used to seed fresh desktop installs.
pub fn sample_workflow() -> Workflow {
    let node = |id: &str, kind: NodeKind, y: f64, label: &str, config: NodeConfig| Node {
        id: format!("sample-{id}"),
        kind,
        position: Position { x: 80.0, y },
        config,
        label: Some(label.to_string()),
    };
    let edge = |id: &str, source: &str, target: &str| Edge {
        id: format!("sample-{id}"),
        source: format!("sample-{source}"),
        target: format!("sample-{target}"),
        label: None,
    };
    Workflow {
        schema_version: CURRENT_SCHEMA_VERSION,
        id: "wf-sample".to_string(),
        name: "Sample: Environment Check".to_string(),
        inputs: Vec::new(),
        defaults: None,
        limits: None,
        nodes: vec![
            node(
                "start",
                NodeKind::Start,
                60.0,
                "Start",
                NodeConfig::default(),
            ),
            node(
                "env",
                NodeKind::Command,
                180.0,
                "Inspect Environment",
                NodeConfig {
                    executable: Some("uname".to_string()),
                    args: vec!["-a".to_string()],
                    ..NodeConfig::default()
                },
            ),
            node(
                "cmd",
                NodeKind::Command,
                300.0,
                "Run Command",
                NodeConfig {
                    executable: Some("echo".to_string()),
                    args: vec!["Hello from Orchevia".to_string()],
                    ..NodeConfig::default()
                },
            ),
            node("end", NodeKind::End, 420.0, "End", NodeConfig::default()),
        ],
        edges: vec![
            edge("e0", "start", "env"),
            edge("e1", "env", "cmd"),
            edge("e2", "cmd", "end"),
        ],
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn linear_workflow() -> Workflow {
        Workflow {
            schema_version: CURRENT_SCHEMA_VERSION,
            id: "wf-1".to_string(),
            name: "Sample".to_string(),
            inputs: Vec::new(),
            defaults: None,
            limits: None,
            nodes: vec![
                Node {
                    id: "start".into(),
                    kind: NodeKind::Start,
                    position: Position { x: 0.0, y: 0.0 },
                    config: NodeConfig::default(),
                    label: Some("Start".into()),
                },
                Node {
                    id: "cmd".into(),
                    kind: NodeKind::Command,
                    position: Position { x: 0.0, y: 100.0 },
                    config: NodeConfig {
                        executable: Some("echo".into()),
                        args: vec!["hello".into()],
                        ..NodeConfig::default()
                    },
                    label: Some("Run Command".into()),
                },
                Node {
                    id: "end".into(),
                    kind: NodeKind::End,
                    position: Position { x: 0.0, y: 200.0 },
                    config: NodeConfig::default(),
                    label: Some("End".into()),
                },
            ],
            edges: vec![
                Edge {
                    id: "e1".into(),
                    source: "start".into(),
                    target: "cmd".into(),
                    label: None,
                },
                Edge {
                    id: "e2".into(),
                    source: "cmd".into(),
                    target: "end".into(),
                    label: None,
                },
            ],
        }
    }

    #[test]
    fn valid_workflow_has_no_errors() {
        let wf = linear_workflow();
        let issues = validate_workflow(&wf);
        assert!(
            issues
                .iter()
                .all(|i| i.severity == ValidationSeverity::Warning),
            "unexpected errors: {issues:?}"
        );
    }

    #[test]
    fn missing_start_is_error() {
        let mut wf = linear_workflow();
        wf.nodes.retain(|n| n.kind != NodeKind::Start);
        let issues = validate_workflow(&wf);
        assert!(issues
            .iter()
            .any(|i| i.code == "single-start" && i.severity == ValidationSeverity::Error));
    }

    #[test]
    fn command_without_executable_is_error() {
        let mut wf = linear_workflow();
        wf.nodes
            .iter_mut()
            .find(|n| n.id == "cmd")
            .expect("cmd node")
            .config
            .executable = None;
        let issues = validate_workflow(&wf);
        assert!(issues
            .iter()
            .any(|i| i.code == "command-executable-required"));
    }

    #[test]
    fn unreachable_node_warns() {
        let mut wf = linear_workflow();
        wf.nodes.push(Node {
            id: "orphan".into(),
            kind: NodeKind::Command,
            position: Position::default(),
            config: NodeConfig {
                executable: Some("echo".into()),
                ..NodeConfig::default()
            },
            label: None,
        });
        let issues = validate_workflow(&wf);
        assert!(issues.iter().any(|i| i.code == "unreachable-node"));
    }

    #[test]
    fn execution_order_follows_edges() {
        let wf = linear_workflow();
        assert_eq!(
            plan_execution_order(&wf).expect("order"),
            vec!["start".to_string(), "cmd".to_string(), "end".to_string()]
        );
    }

    #[test]
    fn execution_order_detects_cycle() {
        let mut wf = linear_workflow();
        wf.edges.push(Edge {
            id: "e3".into(),
            source: "cmd".into(),
            target: "start".into(),
            label: None,
        });
        // First outgoing edge from cmd is still e2 (definition order), so walk
        // terminates at end. Replace edges to force the cycle instead.
        wf.edges = vec![
            Edge {
                id: "e1".into(),
                source: "start".into(),
                target: "cmd".into(),
                label: None,
            },
            Edge {
                id: "e3".into(),
                source: "cmd".into(),
                target: "start".into(),
                label: None,
            },
        ];
        assert!(plan_execution_order(&wf).is_err());
    }

    #[test]
    fn serialization_round_trip() {
        let wf = linear_workflow();
        let json = wf.to_json().expect("serialize");
        let parsed = Workflow::from_json(&json).expect("deserialize");
        assert_eq!(wf, parsed);
    }

    #[test]
    fn checkout_accepts_frontend_dirty_opt_in() {
        let op: GitOp = serde_json::from_value(serde_json::json!({
            "op": "checkout", "name": "feature/test", "allowDirty": true
        }))
        .expect("frontend checkout parses");
        assert_eq!(
            op,
            GitOp::Checkout {
                name: "feature/test".into(),
                allow_dirty: true,
            }
        );
        let without_opt_in: GitOp = serde_json::from_value(serde_json::json!({
            "op": "checkout", "name": "feature/test"
        }))
        .expect("checkout without dirty opt-in parses");
        assert!(matches!(
            without_opt_in,
            GitOp::Checkout {
                allow_dirty: false,
                ..
            }
        ));
    }

    #[test]
    fn checkout_legacy_dirty_opt_in_serializes_as_camel_case() {
        let op: GitOp = serde_json::from_value(serde_json::json!({
            "op": "checkout", "name": "feature/test", "allow_dirty": true
        }))
        .expect("saved checkout remains compatible");
        assert_eq!(
            serde_json::to_value(op).expect("serialize checkout"),
            serde_json::json!({
                "op": "checkout", "name": "feature/test", "allowDirty": true
            })
        );
    }

    /// The TypeScript frontend speaks slightly different spellings in one
    /// place (`github` instead of camelCase `gitHub`). Every node kind and op
    /// the UI can emit must deserialize — this is the contract that broke the
    /// "Demo: PR review" save path.
    #[test]
    fn frontend_spellings_deserialize() {
        let json = r#"{
            "schemaVersion": 4, "id": "w", "name": "N",
            "inputs": [{"name": "x"}],
            "nodes": [
                {"id": "s", "type": "start", "position": {"x": 0, "y": 0}, "config": {}},
                {"id": "g", "type": "github", "position": {"x": 0, "y": 0},
                 "config": {"workingDir": "/r", "githubOp": {"op": "createPr", "title": "T", "body": "B", "base": "main", "head": "f", "draft": true}}},
                {"id": "h", "type": "git", "position": {"x": 0, "y": 0},
                 "config": {"workingDir": "/r", "gitOp": {"op": "commit", "message": "M"}}},
                {"id": "c", "type": "condition", "position": {"x": 0, "y": 0},
                 "config": {"condition": {"logic": "or", "clauses": [{"left": "input.x", "op": "contains", "right": "y"}]}}},
                {"id": "e", "type": "end", "position": {"x": 0, "y": 0}, "config": {}}
            ],
            "edges": [
                {"id": "e1", "source": "s", "target": "g"},
                {"id": "e2", "source": "g", "target": "h"},
                {"id": "e3", "source": "h", "target": "c", "label": "success"},
                {"id": "e4", "source": "c", "target": "e", "label": "true"}
            ]
        }"#;
        let wf = Workflow::from_json(json).expect("frontend spellings must parse");
        assert!(wf.nodes.iter().any(|n| n.kind == NodeKind::GitHub));
        // Only the deliberately incomplete branch wiring may error (the
        // fixture has a `true` edge but no `false` edge).
        for issue in validate_workflow(&wf) {
            assert!(
                issue.severity != crate::workflow::ValidationSeverity::Error
                    || issue.code == "condition-branches-required",
                "unexpected error: {issue:?}"
            );
        }
    }

    #[test]
    fn schema_v0_migrates_to_current() {
        let json = r#"{"schemaVersion":0,"id":"w","name":"N","nodes":[],"edges":[]}"#;
        let wf = Workflow::from_json(json).expect("parse");
        assert_eq!(wf.schema_version, CURRENT_SCHEMA_VERSION);
    }

    #[test]
    fn schema_v1_migrates_to_v2() {
        let json = r#"{"schemaVersion":1,"id":"w","name":"N","nodes":[],"edges":[]}"#;
        let wf = Workflow::from_json(json).expect("parse");
        assert_eq!(wf.schema_version, CURRENT_SCHEMA_VERSION);
    }

    #[test]
    fn agent_node_requires_profile_and_prompt() {
        let mut wf = linear_workflow();
        wf.nodes.push(Node {
            id: "agent".into(),
            kind: NodeKind::Agent,
            position: Position::default(),
            config: NodeConfig::default(),
            label: None,
        });
        let issues = validate_workflow(&wf);
        assert!(issues.iter().any(|i| i.code == "agent-profile-required"));
        assert!(issues.iter().any(|i| i.code == "agent-prompt-required"));
    }

    #[test]
    fn agent_node_with_profile_and_prompt_validates() {
        let mut wf = linear_workflow();
        wf.nodes.push(Node {
            id: "agent".into(),
            kind: NodeKind::Agent,
            position: Position::default(),
            config: NodeConfig {
                agent_profile_id: Some("p1".into()),
                prompt: Some("Review {{workflow.name}}".into()),
                ..NodeConfig::default()
            },
            label: None,
        });
        let issues = validate_workflow(&wf);
        assert!(
            !issues.iter().any(|i| i.code == "agent-profile-required"),
            "unexpected: {issues:?}"
        );
    }

    fn branch_fixture() -> Workflow {
        // Start -> Cond -true-> A -\
        //                -false-> B -+-> Join -> End
        let node = |id: &str, kind: NodeKind, config: NodeConfig| Node {
            id: id.into(),
            kind,
            position: Position::default(),
            config,
            label: None,
        };
        let edge = |id: &str, source: &str, target: &str, label: Option<&str>| Edge {
            id: id.into(),
            source: source.into(),
            target: target.into(),
            label: label.map(str::to_string),
        };
        Workflow {
            schema_version: CURRENT_SCHEMA_VERSION,
            id: "wf-branch".into(),
            name: "Branch".into(),
            inputs: Vec::new(),
            defaults: None,
            limits: None,
            nodes: vec![
                node("start", NodeKind::Start, NodeConfig::default()),
                node(
                    "cond",
                    NodeKind::Condition,
                    NodeConfig {
                        condition: Some(ConditionConfig {
                            logic: ConditionLogic::Or,
                            clauses: vec![ConditionClause {
                                left: "input.mode".into(),
                                op: ConditionOp::Equals,
                                right: "fast".into(),
                                variable: false,
                            }],
                        }),
                        ..NodeConfig::default()
                    },
                ),
                node(
                    "a",
                    NodeKind::Command,
                    NodeConfig {
                        executable: Some("echo".into()),
                        ..NodeConfig::default()
                    },
                ),
                node(
                    "b",
                    NodeKind::Command,
                    NodeConfig {
                        executable: Some("echo".into()),
                        ..NodeConfig::default()
                    },
                ),
                node(
                    "join",
                    NodeKind::Command,
                    NodeConfig {
                        executable: Some("echo".into()),
                        ..NodeConfig::default()
                    },
                ),
                node("end", NodeKind::End, NodeConfig::default()),
            ],
            edges: vec![
                edge("e0", "start", "cond", None),
                edge("e1", "cond", "a", Some("true")),
                edge("e2", "cond", "b", Some("false")),
                edge("e3", "a", "join", None),
                edge("e4", "b", "join", None),
                edge("e5", "join", "end", None),
            ],
        }
    }

    #[test]
    fn condition_with_branches_and_declared_input_validates() {
        let mut wf = branch_fixture();
        wf.inputs.push(WorkflowInput {
            name: "mode".into(),
            label: None,
            default: Some("fast".into()),
            required: false,
            ..Default::default()
        });
        let issues = validate_workflow(&wf);
        let errors: Vec<&ValidationIssue> = issues
            .iter()
            .filter(|i| i.severity == ValidationSeverity::Error)
            .collect();
        assert!(errors.is_empty(), "unexpected errors: {errors:?}");
    }

    #[test]
    fn condition_missing_branches_is_error() {
        let mut wf = branch_fixture();
        wf.edges.retain(|e| e.id != "e2");
        let issues = validate_workflow(&wf);
        assert!(issues
            .iter()
            .any(|i| i.code == "condition-branches-required"));
    }

    /// `src/test/final-result.json` pins the result steps and the
    /// instruction they get, shared with `run-report.ts`.
    #[test]
    fn result_steps_match_the_shared_fixture() {
        #[derive(serde::Deserialize)]
        #[serde(rename_all = "camelCase")]
        struct Fixture {
            section: String,
            workflow: Workflow,
            result_steps: Vec<String>,
        }
        let fixture: Fixture =
            serde_json::from_str(include_str!("../../../src/test/final-result.json"))
                .expect("fixture");
        assert_eq!(fixture.section, crate::prompt::FINAL_RESULT_SECTION);
        let mut ids: Vec<String> = result_step_ids(&fixture.workflow).into_iter().collect();
        ids.sort();
        assert_eq!(ids, fixture.result_steps);
    }

    #[test]
    fn condition_unknown_ref_is_error() {
        let mut wf = branch_fixture();
        let cond = wf.nodes.iter_mut().find(|n| n.id == "cond").expect("cond");
        cond.config.condition = Some(ConditionConfig {
            logic: ConditionLogic::And,
            clauses: vec![ConditionClause {
                left: "node.ghost.output".into(),
                op: ConditionOp::Equals,
                right: "x".into(),
                variable: false,
            }],
        });
        let issues = validate_workflow(&wf);
        assert!(issues.iter().any(|i| i.code == "condition-unknown-ref"));
    }

    #[test]
    fn prompt_unknown_variable_is_error() {
        let mut wf = linear_workflow();
        let cmd = wf.nodes.iter_mut().find(|n| n.id == "cmd").expect("cmd");
        cmd.kind = NodeKind::Agent;
        cmd.config = NodeConfig {
            agent_profile_id: Some("p1".into()),
            prompt: Some("Hello {{input.missing}}".into()),
            ..NodeConfig::default()
        };
        let issues = validate_workflow(&wf);
        assert!(issues.iter().any(|i| i.code == "prompt-unknown-variable"));
    }

    #[test]
    fn retry_bounds_are_enforced() {
        let mut wf = linear_workflow();
        let cmd = wf.nodes.iter_mut().find(|n| n.id == "cmd").expect("cmd");
        cmd.config.retry = Some(RetryPolicy {
            max_attempts: 99,
            delay_ms: 0,
            backoff: false,
        });
        let issues = validate_workflow(&wf);
        assert!(issues.iter().any(|i| i.code == "retry-unbounded"));
    }

    #[test]
    fn unbounded_cycle_is_rejected() {
        // cmd -> cond -> cmd loop without max_visits.
        let mut wf = linear_workflow();
        wf.nodes.push(Node {
            id: "cond".into(),
            kind: NodeKind::Condition,
            position: Position::default(),
            config: NodeConfig {
                condition: Some(ConditionConfig {
                    logic: ConditionLogic::And,
                    clauses: vec![ConditionClause {
                        left: "workflow.name".into(),
                        op: ConditionOp::NotEquals,
                        right: "done".into(),
                        variable: false,
                    }],
                }),
                ..NodeConfig::default()
            },
            label: None,
        });
        wf.edges = vec![
            Edge {
                id: "e1".into(),
                source: "start".into(),
                target: "cmd".into(),
                label: None,
            },
            Edge {
                id: "e2".into(),
                source: "cmd".into(),
                target: "cond".into(),
                label: None,
            },
            Edge {
                id: "e3".into(),
                source: "cond".into(),
                target: "end".into(),
                label: Some("false".into()),
            },
            Edge {
                id: "e4".into(),
                source: "cond".into(),
                target: "cmd".into(),
                label: Some("true".into()),
            },
        ];
        let issues = validate_workflow(&wf);
        assert!(issues.iter().any(|i| i.code == "cycle-unbounded"));
        // Bounding both cycle nodes clears it.
        for id in ["cmd", "cond"] {
            wf.nodes
                .iter_mut()
                .find(|n| n.id == id)
                .expect("node")
                .config
                .max_visits = Some(3);
        }
        let issues = validate_workflow(&wf);
        assert!(
            !issues.iter().any(|i| i.code == "cycle-unbounded"),
            "unexpected: {issues:?}"
        );
    }

    /// start → implement → test → gate -true-> fix → test (inner loop);
    /// gate -false-> review → outer -true-> `outer_to` (outer loop);
    /// outer -false-> end. Every step but `unbounded` sets `maxVisits`.
    fn nested_loop_workflow(outer_to: &str, unbounded: Option<&str>) -> Workflow {
        use serde_json::json;
        let gate = |id: &str, step: &str| {
            json!({"id": id, "type": "condition", "config": {"condition": {"logic": "and",
                "clauses": [{"left": format!("node.{step}.output"), "op": "contains", "right": "again"}]}}})
        };
        let command =
            |id: &str| json!({"id": id, "type": "command", "config": {"executable": "echo"}});
        let mut nodes = vec![
            json!({"id": "start", "type": "start"}),
            command("implement"),
            command("test"),
            gate("gate", "test"),
            command("fix"),
            command("review"),
            gate("outer", "review"),
            json!({"id": "end", "type": "end"}),
        ];
        for node in &mut nodes {
            let id = node["id"].as_str().unwrap_or_default().to_string();
            if !["start", "end"].contains(&id.as_str()) && unbounded != Some(id.as_str()) {
                node["config"]["maxVisits"] = json!(4);
            }
        }
        let edge = |id: &str, source: &str, target: &str, label: Option<&str>| json!({"id": id, "source": source, "target": target, "label": label});
        let wf = json!({
            "schemaVersion": CURRENT_SCHEMA_VERSION,
            "id": "wf-nested",
            "name": "Nested",
            "nodes": nodes,
            "edges": [
                edge("e0", "start", "implement", None),
                edge("e1", "implement", "test", None),
                edge("e2", "test", "gate", None),
                edge("e3", "gate", "fix", Some("true")),
                edge("e4", "fix", "test", None),
                edge("e5", "gate", "review", Some("false")),
                edge("e6", "review", "outer", None),
                edge("e7", "outer", outer_to, Some("true")),
                edge("e8", "outer", "end", Some("false")),
            ],
        });
        Workflow::from_json(&wf.to_string()).expect("nested workflow")
    }

    #[test]
    fn nested_loops_validate_and_every_repeated_step_needs_a_bound() {
        // The outer loop restarts at the inner loop's first step, or at a
        // step before it.
        for outer_to in ["test", "implement"] {
            let wf = nested_loop_workflow(outer_to, None);
            let loops = find_loop_edges(&wf);
            assert!(loops.contains("e4") && loops.contains("e7"), "{loops:?}");
            let issues = validate_workflow(&wf);
            assert!(
                !issues
                    .iter()
                    .any(|i| i.severity == ValidationSeverity::Error),
                "{outer_to}: {issues:?}"
            );
            let mut repeated = vec!["test", "gate", "fix", "review", "outer"];
            if outer_to == "implement" {
                repeated.push("implement");
            }
            for step in repeated {
                let issues = validate_workflow(&nested_loop_workflow(outer_to, Some(step)));
                assert!(
                    issues
                        .iter()
                        .any(|i| i.code == "cycle-unbounded" && i.node_id.as_deref() == Some(step)),
                    "{outer_to}/{step}: {issues:?}"
                );
            }
        }
        // A step before both loops runs once and needs no bound.
        let issues = validate_workflow(&nested_loop_workflow("test", Some("implement")));
        assert!(
            !issues.iter().any(|i| i.code == "cycle-unbounded"),
            "{issues:?}"
        );
    }

    #[test]
    fn pasted_paths_match_the_shared_cases() {
        let fixture: serde_json::Value =
            serde_json::from_str(include_str!("../../../src/test/path-inputs.json")).unwrap();
        for case in fixture["cases"].as_array().unwrap() {
            let input = case[0].as_str().unwrap();
            assert_eq!(
                normalize_path_input(input),
                case[1].as_str().unwrap(),
                "{input:?}"
            );
        }
        for case in fixture["exact"].as_array().unwrap() {
            let input = case[0].as_str().unwrap();
            let exact = exact_path_input(input);
            assert_eq!(exact, case[1].as_str().unwrap(), "{input:?}");
            assert_eq!(exact_path_input(&exact), exact, "{input:?}");
        }
        for case in fixture["lists"].as_array().unwrap() {
            let input = case[0].as_str().unwrap();
            assert_eq!(serde_json::json!(input_files(input)), case[1], "{input:?}");
        }
        assert_eq!(file_list(&[]), "");
        assert_eq!(
            file_list(&["/a, b".into(), "/c".into()]),
            r#"["/a, b","/c"]"#
        );
    }

    #[test]
    fn input_help_text_and_choices_stay_bounded() {
        let check = |input: WorkflowInput| {
            let mut wf = linear_workflow();
            wf.inputs.push(input);
            validate_workflow(&wf)
                .into_iter()
                .filter(|i| i.code == "input-settings-invalid")
                .map(|i| i.message)
                .collect::<Vec<_>>()
        };
        let base = || WorkflowInput {
            name: "tone".into(),
            ..Default::default()
        };
        assert!(check(WorkflowInput {
            options: vec!["Friendly".into(), "Formal".into()],
            default: Some("Formal".into()),
            description: Some("How the post should sound.".into()),
            multiline: false,
            ..base()
        })
        .is_empty());
        let cases = [
            (
                WorkflowInput {
                    options: vec!["A".into(), " ".into()],
                    ..base()
                },
                "Input 'tone' has a blank choice.",
            ),
            (
                WorkflowInput {
                    options: vec!["A".into(), " A".into()],
                    ..base()
                },
                "Input 'tone' lists the choice 'A' twice.",
            ),
            (
                WorkflowInput {
                    options: vec!["A".into()],
                    default: Some("B".into()),
                    ..base()
                },
                "Input 'tone' defaults to 'B', which is not one of its choices.",
            ),
            (
                WorkflowInput {
                    description: Some("x".repeat(MAX_INPUT_DESCRIPTION_CHARS + 1)),
                    ..base()
                },
                "Input 'tone' help text must be at most 500 characters.",
            ),
            (
                WorkflowInput {
                    options: (0..=MAX_INPUT_OPTIONS).map(|i| i.to_string()).collect(),
                    ..base()
                },
                "Input 'tone' can offer at most 50 choices.",
            ),
            (
                WorkflowInput {
                    options: vec!["x".repeat(MAX_INPUT_OPTION_CHARS + 1)],
                    ..base()
                },
                "Input 'tone' choices must be at most 200 characters.",
            ),
        ];
        for (input, message) in cases {
            assert_eq!(check(input), [message]);
        }
        // Path inputs (v0.5.2): file or folder, never with choices or long text.
        assert!(check(WorkflowInput {
            kind: Some("file".into()),
            description: Some("Any document.".into()),
            ..base()
        })
        .is_empty());
        assert!(check(WorkflowInput {
            kind: Some(" folder ".into()),
            ..base()
        })
        .is_empty());
        for (input, message) in [
            (
                WorkflowInput {
                    kind: Some("image".into()),
                    ..base()
                },
                "Input 'tone' asks for 'image'; use file, files, folder or leave it as text.",
            ),
            (
                WorkflowInput {
                    kind: Some("file".into()),
                    options: vec!["a.md".into()],
                    ..base()
                },
                "Input 'tone' asks for a file, so it cannot also offer choices.",
            ),
            (
                WorkflowInput {
                    kind: Some("folder".into()),
                    multiline: true,
                    ..base()
                },
                "Input 'tone' asks for a folder, so it cannot also be long text.",
            ),
        ] {
            assert_eq!(check(input), [message]);
        }
        // New fields stay out of saved JSON until used.
        let json = serde_json::to_string(&base()).unwrap();
        assert_eq!(json, r#"{"name":"tone","required":false}"#);
        let full: WorkflowInput = serde_json::from_str(
            r#"{"name":"tone","multiline":true,"options":["A"],"description":"Help"}"#,
        )
        .unwrap();
        assert!(full.multiline);
        assert_eq!(full.options, ["A"]);
        let file: WorkflowInput = serde_json::from_str(r#"{"name":"doc","kind":"file"}"#).unwrap();
        assert_eq!(file.path_kind(), Some("file"));
        assert_eq!(
            serde_json::to_string(&file).unwrap(),
            r#"{"name":"doc","required":false,"kind":"file"}"#
        );
    }

    #[test]
    fn duplicate_inputs_rejected() {
        let mut wf = linear_workflow();
        for _ in 0..2 {
            wf.inputs.push(WorkflowInput {
                name: "branch".into(),
                label: None,
                default: None,
                required: false,
                ..Default::default()
            });
        }
        assert!(validate_workflow(&wf)
            .iter()
            .any(|i| i.code == "input-duplicate"));
    }

    #[test]
    fn loop_edges_detect_back_edge() {
        let mut wf = linear_workflow();
        wf.edges.push(Edge {
            id: "back".into(),
            source: "cmd".into(),
            target: "start".into(),
            label: None,
        });
        let loops = find_loop_edges(&wf);
        assert!(loops.contains("back"));
        assert!(!loops.contains("e1"));
    }
}

#[cfg(test)]
mod integration_validation_tests {
    use super::*;

    fn node_with(id: &str, kind: NodeKind, config: NodeConfig) -> Node {
        Node {
            id: id.into(),
            kind,
            position: Position::default(),
            config,
            label: None,
        }
    }

    fn shell(workflow_nodes: Vec<Node>) -> Workflow {
        let mut nodes = vec![node_with("start", NodeKind::Start, NodeConfig::default())];
        nodes.extend(workflow_nodes);
        nodes.push(node_with("end", NodeKind::End, NodeConfig::default()));
        Workflow {
            schema_version: CURRENT_SCHEMA_VERSION,
            id: "wf".into(),
            name: "W".into(),
            inputs: Vec::new(),
            defaults: None,
            limits: None,
            nodes,
            edges: Vec::new(),
        }
    }

    #[test]
    fn git_node_requires_op_and_dir() {
        let wf = shell(vec![node_with("g", NodeKind::Git, NodeConfig::default())]);
        let issues = validate_workflow(&wf);
        assert!(issues.iter().any(|i| i.code == "git-op-required"));
        assert!(issues.iter().any(|i| i.code == "git-dir-required"));
    }

    #[test]
    fn git_status_with_dir_validates() {
        let wf = shell(vec![node_with(
            "g",
            NodeKind::Git,
            NodeConfig {
                git_op: Some(GitOp::Status),
                working_dir: Some("/tmp".into()),
                ..NodeConfig::default()
            },
        )]);
        let issues = validate_workflow(&wf);
        assert!(
            !issues
                .iter()
                .any(|i| i.code == "git-op-required" || i.code == "git-dir-required"),
            "{issues:?}"
        );
    }

    #[test]
    fn github_create_pr_requires_branches() {
        let wf = shell(vec![node_with(
            "g",
            NodeKind::GitHub,
            NodeConfig {
                github_op: Some(GitHubOp::CreatePr {
                    title: "".into(),
                    body: String::new(),
                    base: "main".into(),
                    head: "".into(),
                    draft: true,
                }),
                working_dir: Some("/tmp".into()),
                ..NodeConfig::default()
            },
        )]);
        let issues = validate_workflow(&wf);
        assert!(issues.iter().any(|i| i.code == "github-title-required"));
        assert!(issues.iter().any(|i| i.code == "github-branches-required"));
    }

    #[test]
    fn blank_branches_use_the_workflow_default_branch() {
        let checkout = node_with(
            "co",
            NodeKind::Git,
            NodeConfig {
                git_op: Some(GitOp::Checkout {
                    name: " ".into(),
                    allow_dirty: false,
                }),
                ..NodeConfig::default()
            },
        );
        let pr = node_with(
            "pr",
            NodeKind::GitHub,
            NodeConfig {
                github_op: Some(GitHubOp::CreatePr {
                    title: "Ship it".into(),
                    body: String::new(),
                    base: "main".into(),
                    head: String::new(),
                    draft: true,
                }),
                ..NodeConfig::default()
            },
        );
        let branch_codes = |wf: &Workflow| -> Vec<String> {
            validate_workflow(wf)
                .into_iter()
                .filter(|i| {
                    i.code.starts_with("git-branch") || i.code == "github-branches-required"
                })
                .map(|i| i.code)
                .collect()
        };
        let mut wf = shell(vec![checkout, pr]);
        wf.defaults = Some(WorkflowDefaults {
            repo_dir: Some("/tmp".into()),
            branch: None,
            ..Default::default()
        });
        assert_eq!(
            branch_codes(&wf),
            vec!["git-branch-required", "github-branches-required"]
        );
        // The engine fills both blanks from the default, so validation agrees.
        wf.defaults = Some(WorkflowDefaults {
            repo_dir: Some("/tmp".into()),
            branch: Some("feature/x".into()),
            ..Default::default()
        });
        assert!(branch_codes(&wf).is_empty(), "{:?}", validate_workflow(&wf));
        // An invalid default is reported on the step that would use it.
        wf.defaults = Some(WorkflowDefaults {
            repo_dir: Some("/tmp".into()),
            branch: Some("bad..name".into()),
            ..Default::default()
        });
        assert_eq!(branch_codes(&wf), vec!["git-branch-invalid"]);
    }

    #[test]
    fn ticket_and_mcp_require_refs() {
        let wf = shell(vec![
            node_with("t", NodeKind::Ticket, NodeConfig::default()),
            node_with("m", NodeKind::Mcp, NodeConfig::default()),
        ]);
        let issues = validate_workflow(&wf);
        assert!(issues.iter().any(|i| i.code == "ticket-key-required"));
        assert!(issues.iter().any(|i| i.code == "ticket-server-required"));
        assert!(issues.iter().any(|i| i.code == "mcp-server-required"));
        assert!(issues.iter().any(|i| i.code == "mcp-tool-required"));
    }

    #[test]
    fn schema_v3_migrates_to_v4() {
        let json = r#"{"schemaVersion":3,"id":"w","name":"N","nodes":[],"edges":[]}"#;
        let wf = Workflow::from_json(json).expect("parse");
        assert_eq!(wf.schema_version, CURRENT_SCHEMA_VERSION);
    }

    #[test]
    fn schema_v4_migrates_to_v5() {
        // v4 is what frontends wrote before the version stamp was fixed;
        // agent_role defaults, so migration is bump-only.
        let json = r#"{"schemaVersion":4,"id":"w","name":"N","nodes":[],"edges":[]}"#;
        let wf = Workflow::from_json(json).expect("parse");
        assert_eq!(wf.schema_version, CURRENT_SCHEMA_VERSION);
    }

    #[test]
    fn compose_executable_warns() {
        let mut wf = Workflow::new("w", "N");
        wf.nodes.push(Node {
            id: "c".into(),
            kind: NodeKind::Command,
            position: Position::default(),
            config: NodeConfig {
                executable: Some("compose".to_string()),
                args: vec!["up".to_string(), "-d".to_string()],
                ..Default::default()
            },
            label: None,
        });
        assert!(validate_workflow(&wf)
            .iter()
            .any(|i| i.code == "command-executable-suspicious"));
    }

    #[test]
    fn schema_v5_migrates_to_v6_with_empty_defaults() {
        let json = r#"{"schemaVersion":5,"id":"w","name":"N","nodes":[],"edges":[]}"#;
        let wf = Workflow::from_json(json).expect("parse");
        assert_eq!(wf.schema_version, CURRENT_SCHEMA_VERSION);
        assert!(wf.defaults.is_none());
    }

    #[test]
    fn workflow_defaults_satisfy_git_dir_validation() {
        let mut wf = Workflow::new("w", "N");
        wf.nodes.push(Node {
            id: "g".into(),
            kind: NodeKind::Git,
            position: Position::default(),
            config: NodeConfig {
                git_op: Some(GitOp::Status),
                ..Default::default()
            },
            label: None,
        });
        // No node dir, no default: error.
        assert!(validate_workflow(&wf)
            .iter()
            .any(|i| i.code == "git-dir-required"));
        // Workflow default clears it.
        wf.defaults = Some(WorkflowDefaults {
            repo_dir: Some("/repo".into()),
            branch: Some("feature/x".into()),
            ..Default::default()
        });
        assert!(!validate_workflow(&wf)
            .iter()
            .any(|i| i.code == "git-dir-required"));
    }
}

#[cfg(test)]
mod sample_tests {
    use super::*;

    #[test]
    fn sample_validates_cleanly() {
        let wf = sample_workflow();
        let issues = validate_workflow(&wf);
        let errors: Vec<&ValidationIssue> = issues
            .iter()
            .filter(|i| i.severity == ValidationSeverity::Error)
            .collect();
        assert!(errors.is_empty(), "{errors:?}");
    }
}

#[cfg(test)]
mod perf_tests {
    use super::*;
    use std::time::Instant;

    /// Representative large canvas: validation must stay interactive.
    #[test]
    fn validates_200_nodes_quickly() {
        let mut wf = Workflow::new("big", "Big");
        wf.nodes.push(Node {
            id: "start".into(),
            kind: NodeKind::Start,
            position: Position::default(),
            config: NodeConfig::default(),
            label: None,
        });
        for i in 0..198 {
            wf.nodes.push(Node {
                id: format!("cmd-{i}"),
                kind: NodeKind::Command,
                position: Position::default(),
                config: NodeConfig {
                    executable: Some("echo".into()),
                    ..NodeConfig::default()
                },
                label: None,
            });
        }
        wf.nodes.push(Node {
            id: "end".into(),
            kind: NodeKind::End,
            position: Position::default(),
            config: NodeConfig::default(),
            label: None,
        });
        for pair in ["start".to_string()]
            .into_iter()
            .chain((0..198).map(|i| format!("cmd-{i}")))
            .collect::<Vec<String>>()
            .windows(2)
        {
            wf.edges.push(Edge {
                id: format!("e-{}", pair[0]),
                source: pair[0].clone(),
                target: pair[1].clone(),
                label: None,
            });
        }
        wf.edges.push(Edge {
            id: "e-last".into(),
            source: "cmd-197".into(),
            target: "end".into(),
            label: None,
        });
        let started = Instant::now();
        let issues = validate_workflow(&wf);
        assert!(
            started.elapsed() < std::time::Duration::from_secs(2),
            "validation too slow: {:?}",
            started.elapsed()
        );
        assert!(
            issues
                .iter()
                .all(|i| i.severity != ValidationSeverity::Error),
            "{issues:?}"
        );
    }
}

/// One fixture keeps this validator and its TypeScript twin
/// (`validateWorkflowLocal`, checked by `src/lib/validation-parity.test.ts`)
/// in step: both must report exactly the issues each case lists.
#[cfg(test)]
mod parity_tests {
    use super::*;
    use serde_json::{json, Value};

    const FIXTURE: &str = include_str!("../../../src/test/validation-parity.json");

    fn fixture() -> Value {
        serde_json::from_str(FIXTURE).expect("fixture is JSON")
    }

    fn strings(value: &Value) -> Vec<String> {
        value
            .as_array()
            .expect("array")
            .iter()
            .map(|v| v.as_str().expect("string").to_string())
            .collect()
    }

    /// Fill the fields cases leave out, exactly like the TypeScript test.
    fn case_workflow(case: &Value) -> Workflow {
        let mut wf = case["workflow"].clone();
        let object = wf.as_object_mut().expect("workflow object");
        object
            .entry("schemaVersion")
            .or_insert(json!(CURRENT_SCHEMA_VERSION));
        object.entry("id").or_insert(json!("wf-parity"));
        object.entry("name").or_insert(json!("Parity"));
        for node in object
            .get_mut("nodes")
            .and_then(Value::as_array_mut)
            .expect("nodes")
        {
            let node = node.as_object_mut().expect("node object");
            node.entry("position").or_insert(json!({"x": 0, "y": 0}));
            node.entry("config").or_insert(json!({}));
        }
        Workflow::from_json(&wf.to_string()).expect("case workflow parses")
    }

    fn key(code: &str, severity: &str, node: Option<&str>, edge: Option<&str>) -> String {
        format!(
            "{code} {severity} node={} edge={}",
            node.unwrap_or("-"),
            edge.unwrap_or("-")
        )
    }

    #[test]
    fn every_case_reports_exactly_the_listed_issues() {
        let mut mismatches = Vec::new();
        for case in fixture()["cases"].as_array().expect("cases") {
            let mut expected: Vec<String> = case["issues"]
                .as_array()
                .expect("issues")
                .iter()
                .map(|i| {
                    key(
                        i["code"].as_str().expect("code"),
                        i["severity"].as_str().expect("severity"),
                        i["nodeId"].as_str(),
                        i["edgeId"].as_str(),
                    )
                })
                .collect();
            let mut actual: Vec<String> = validate_workflow(&case_workflow(case))
                .iter()
                .map(|i| {
                    let severity = match i.severity {
                        ValidationSeverity::Error => "error",
                        ValidationSeverity::Warning => "warning",
                    };
                    key(
                        &i.code,
                        severity,
                        i.node_id.as_deref(),
                        i.edge_id.as_deref(),
                    )
                })
                .collect();
            expected.sort();
            actual.sort();
            if expected != actual {
                mismatches.push(format!(
                    "{}\n  expected: {expected:#?}\n  actual: {actual:#?}",
                    case["name"]
                ));
            }
        }
        assert!(mismatches.is_empty(), "{}", mismatches.join("\n"));
    }

    #[test]
    fn the_fixture_lists_and_exercises_every_code() {
        let fixture = fixture();
        let codes = strings(&fixture["codes"]);
        let mut listed = codes.clone();
        listed.sort();
        let mut known: Vec<String> = VALIDATION_CODES.iter().map(|c| c.to_string()).collect();
        known.sort();
        assert_eq!(listed, known, "fixture codes vs VALIDATION_CODES");
        let exercised: HashSet<String> = fixture["cases"]
            .as_array()
            .expect("cases")
            .iter()
            .flat_map(|c| c["issues"].as_array().expect("issues").iter())
            .map(|i| i["code"].as_str().expect("code").to_string())
            .collect();
        for code in &codes {
            assert!(exercised.contains(code), "no case reports {code}");
        }
        assert_eq!(
            strings(&fixture["setupCodes"]),
            SETUP_ISSUE_CODES.to_vec(),
            "fixture setupCodes vs SETUP_ISSUE_CODES"
        );
    }

    /// Exemptions are run-start checks that need the database or PATH. They
    /// stay out of `validate_workflow` and must really exist in the engine.
    #[test]
    fn exemptions_are_real_run_start_checks() {
        let engine = concat!(
            include_str!("engine.rs"),
            include_str!("engine/steps.rs"),
            include_str!("engine/reply_draft.rs")
        );
        for exemption in fixture()["exemptions"].as_array().expect("exemptions") {
            let code = exemption["code"].as_str().expect("code");
            assert!(!VALIDATION_CODES.contains(&code), "{code} is validated");
            assert!(
                exemption["reason"]
                    .as_str()
                    .is_some_and(|r| !r.trim().is_empty()),
                "{code} needs a reason"
            );
            assert!(
                engine.contains(&format!("\"{code}\"")),
                "{code} is not a run-start check in the engine"
            );
        }
    }
}

#[cfg(test)]
mod script_file_tests {
    use super::*;
    use std::path::{Path, PathBuf};

    #[test]
    fn a_rooted_path_never_starts_from_the_working_folder() {
        for rooted in [
            "/usr/bin/x.sh",
            " ~/bin/x.sh",
            "C:\\x.ps1",
            "d:/x.sh",
            "\\\\server\\x.ps1",
        ] {
            assert!(script_path_is_rooted(rooted), "{rooted}");
            let found = resolve_script_file(rooted, Some("work"), Some(Path::new("/home/me")));
            assert!(
                !found.is_ok_and(|path| path.starts_with("work")),
                "{rooted}"
            );
        }
        for relative in [
            "scripts/x.sh",
            "./x.sh",
            "../x.sh",
            "~x.sh",
            "~",
            "C:x",
            "\\x.ps1",
        ] {
            assert!(!Path::new(relative.trim()).is_absolute(), "{relative}");
            assert!(!script_path_is_rooted(relative), "{relative}");
        }
    }

    #[test]
    fn script_paths_resolve_against_the_working_folder_and_home() {
        let home = Path::new("/home/me");
        assert_eq!(
            resolve_script_file(" scripts/ci.sh ", Some("/repo"), Some(home)),
            Ok(PathBuf::from("/repo/scripts/ci.sh"))
        );
        assert_eq!(
            resolve_script_file("~/bin/ci.sh", Some("/repo"), Some(home)),
            Ok(PathBuf::from("/home/me/bin/ci.sh"))
        );
        let full = if cfg!(windows) {
            "C:/opt/ci.sh"
        } else {
            "/opt/ci.sh"
        };
        assert_eq!(
            resolve_script_file(full, None, None),
            Ok(PathBuf::from(full))
        );
        let relative = resolve_script_file("ci.sh", Some("  "), Some(home)).unwrap_err();
        assert!(relative.contains("no working folder"), "{relative}");
        let no_home = resolve_script_file("~/ci.sh", Some("/repo"), None).unwrap_err();
        assert!(no_home.contains(crate::paths::HOME), "{no_home}");
        assert!(resolve_script_file(" ", Some("/repo"), Some(home)).is_err());
    }

    /// `\repo\ci.sh` would leave the working folder, and with it the separate
    /// worktree of a run.
    #[cfg(windows)]
    #[test]
    fn a_script_path_without_its_drive_is_refused() {
        for path in [r"\repo\ci.sh", "/repo/ci.sh", "C:ci.sh"] {
            let error = resolve_script_file(path, Some(r"C:\repo"), None).unwrap_err();
            assert!(error.contains("not a full path"), "{error}");
        }
    }

    /// `C:` is a usual name there, and older versions ran such a script.
    #[cfg(unix)]
    #[test]
    fn a_folder_with_the_name_of_a_drive_still_works() {
        let dir = tempfile::tempdir().unwrap();
        let folder = dir.path().to_str();
        for path in ["C:/ci.sh", r"C:\ci.sh"] {
            let error = resolve_script_file(path, folder, None).unwrap_err();
            assert!(error.contains("Windows"), "{error}");
            let file = dir.path().join(path);
            std::fs::create_dir_all(file.parent().unwrap()).unwrap();
            std::fs::write(&file, "").unwrap();
            assert_eq!(resolve_script_file(path, folder, None), Ok(file));
            assert!(resolve_script_file(path, None, None).is_err());
        }
    }

    #[test]
    fn script_file_round_trips_as_camel_case() {
        let config: NodeConfig = serde_json::from_value(serde_json::json!({
            "executable": "python3", "scriptFile": "tools/check.py", "args": ["--fast"]
        }))
        .unwrap();
        assert_eq!(config.script_file.as_deref(), Some("tools/check.py"));
        let value = serde_json::to_value(&config).unwrap();
        assert_eq!(value["scriptFile"], "tools/check.py");
        assert!(serde_json::to_value(NodeConfig::default()).unwrap()["scriptFile"].is_null());
    }
}

#[cfg(test)]
mod publication_tests {
    use super::*;

    fn shared() -> serde_json::Value {
        serde_json::from_str(include_str!("../../../src/test/publishing-commands.json"))
            .expect("shared publishing commands")
    }

    fn argv(line: &serde_json::Value) -> (String, Vec<String>) {
        let words: Vec<String> = line
            .as_array()
            .expect("argv")
            .iter()
            .map(|w| w.as_str().unwrap_or("").to_string())
            .collect();
        (words[0].clone(), words[1..].to_vec())
    }

    #[test]
    fn publishing_commands_match_the_shared_list() {
        let fixture = shared();
        for line in fixture["publishes"].as_array().expect("publishes") {
            let (exe, args) = argv(line);
            assert!(command_publishes(&exe, &args), "{line}");
        }
        for line in fixture["local"].as_array().expect("local") {
            let (exe, args) = argv(line);
            assert!(!command_publishes(&exe, &args), "{line}");
        }
    }

    #[test]
    fn github_writes_publish_unless_turned_off_and_routing_never_does() {
        let mut pr = Node {
            id: "pr".into(),
            kind: NodeKind::GitHub,
            label: None,
            position: Position::default(),
            config: NodeConfig {
                github_op: Some(GitHubOp::PostComment {
                    number: 1,
                    body: "x".into(),
                }),
                ..NodeConfig::default()
            },
        };
        assert!(publishes(&pr));
        pr.config.publishes = Some(false);
        assert!(!publishes(&pr));
        pr.config.github_op = Some(GitHubOp::PrChecks { number: 1 });
        pr.config.publishes = None;
        assert!(!publishes(&pr));
        pr.config.publishes = Some(true);
        assert!(publishes(&pr));
        pr.kind = NodeKind::Approval;
        assert!(!publishes(&pr), "an approval never publishes");
        let value = serde_json::to_value(NodeConfig::default()).expect("json");
        assert!(value.get("publishes").is_none(), "absent unless set");
    }
}
