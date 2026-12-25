//! A rehearsal (v1.2.0): the run reads real data and asks the real AI, but
//! nothing is sent, published or changed. A step that would do so is only
//! shown, with what it would have done. Mirrored in `src/lib/rehearsal.ts`;
//! `src/test/rehearsal.json` pins both.

use crate::agents::{AdapterKind, AgentProfile};
use crate::db::StoredNodeResult;
use crate::direct::Connection;
use crate::workflow::{
    classify_edge_label, program_name, EdgeKind, GitHubOp, GitOp, Node, NodeKind, Workflow,
};
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::sync::OnceLock;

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
    /// A test on past work has no answer for it (`examples.rs`).
    Untested,
}

/// The tools that Claude Code may use in a rehearsal.
const READING_TOOLS: &str = "Read,Glob,Grep,WebSearch,WebFetch";

/// What a rehearsal tells an AI step, last in its prompt.
pub const NOTE: &str = "\n\n## This is a rehearsal\n\nYou can read, but you cannot change files, run commands or send anything. Your usual skills, apps and plug-ins are off. If the folder holds instructions for AI helpers, such as CLAUDE.md or AGENTS.md, read them first. Do as much of the work as reading allows. Where you would change or send something, do not try: write exactly what you would change or send instead, so that a person can judge it.";

/// What only reads, in the words of `src/lib/rehearsal-rules.json`.
#[derive(Debug, Default, Deserialize)]
struct Rules {
    /// Programs that only read, whatever they get.
    plain: String,
    programs: HashMap<String, Program>,
    git: GitCare,
    /// Words that say that an address or a tool does something.
    acts: String,
    /// Those of them that also name a thing: `/post/7`.
    things: String,
    /// Parts of an address that carry such a word: `?action=delete`.
    verbs: String,
    /// Words that say that a tool only reads.
    tools: String,
}

#[derive(Debug, Default, Deserialize)]
struct Program {
    /// How many words name a command: `git log`, `gh pr view`.
    words: usize,
    commands: Vec<String>,
    /// Options that only change what is shown. Any other one could write a
    /// file, open a window or start a program.
    options: String,
}

/// What keeps Git from starting programs that its settings name, and from
/// writing down what it found.
#[derive(Debug, Default, Deserialize)]
struct GitCare {
    first: String,
    after: String,
    shows: String,
}

fn rules() -> &'static Rules {
    static RULES: OnceLock<Rules> = OnceLock::new();
    RULES.get_or_init(|| {
        // Checked by a test. Without rules, everything is only shown.
        serde_json::from_str(include_str!("../../../src/lib/rehearsal-rules.json"))
            .unwrap_or_default()
    })
}

fn has(list: &str, word: &str) -> bool {
    list.split(' ').any(|known| known == word)
}

impl Program {
    fn allows(&self, option: &str) -> bool {
        let name = option.split('=').next().unwrap_or(option);
        if has(&self.options, name) {
            return true;
        }
        let Some(short) = name.strip_prefix('-').filter(|rest| !rest.starts_with('-')) else {
            return false;
        };
        // `-5`, `-n5`, `-U3`, or several in one: `-sb`.
        let number = short.trim_start_matches(|c: char| c.is_ascii_alphabetic());
        let letters = &short[..short.len() - number.len()];
        number.chars().all(|c| c.is_ascii_digit())
            && (number.is_empty() || letters.len() <= 1)
            && letters
                .chars()
                .all(|letter| has(&self.options, &format!("-{letter}")))
    }
}

/// Whether a command only reads. Anything else counts as a change unless the
/// person marked the step.
pub(crate) fn only_reads(executable: &str, args: &[String]) -> bool {
    // A path can lead to any program with that name.
    if executable.contains(['/', '\\']) {
        return false;
    }
    let rules = rules();
    let program = program_name(executable);
    if has(&rules.plain, &program) {
        return true;
    }
    let Some(known) = rules.programs.get(&program) else {
        return false;
    };
    let words: Vec<&str> = args.iter().map(|arg| arg.trim()).collect();
    if words.len() < known.words || !known.commands.contains(&words[..known.words].join(" ")) {
        return false;
    }
    let mut names = false;
    words[known.words..].iter().all(|word| {
        // `%G` checks a signature with a program that the settings name.
        if word.contains("%G") {
            return false;
        }
        names = names || *word == "--";
        names || *word == "-" || !word.starts_with('-') || known.allows(word)
    })
}

/// The arguments for a command that only reads, so that Git keeps to it too.
pub(crate) fn careful(executable: &str, args: Vec<String>) -> Vec<String> {
    if program_name(executable) != "git" || !only_reads(executable, &args) {
        return args;
    }
    let care = &rules().git;
    let words = |list: &str| list.split(' ').map(String::from).collect::<Vec<_>>();
    let mut all = words(&care.first);
    let mut args = args.into_iter();
    let command = args.next().unwrap_or_default();
    let shows = has(&care.shows, command.trim());
    all.push(command);
    if shows {
        all.extend(words(&care.after));
    }
    all.extend(args);
    all
}

/// The first word of `sendMessage`, `send-message` or `Send`.
fn first_word(name: &str) -> String {
    let mut word = String::new();
    let mut small = false;
    for letter in name.chars() {
        if !letter.is_alphabetic() || (small && letter.is_uppercase()) {
            break;
        }
        small = letter.is_lowercase();
        word.extend(letter.to_lowercase());
    }
    word
}

/// The letters that an address writes as numbers. Mirrors `decoded` in
/// `src/lib/rehearsal.ts`.
fn decoded(address: &str) -> String {
    let mut bytes = Vec::with_capacity(address.len());
    let mut rest = address.as_bytes();
    while let Some((first, after)) = rest.split_first() {
        let number = (*first == b'%')
            .then(|| after.get(..2))
            .flatten()
            .and_then(|two| std::str::from_utf8(two).ok())
            .filter(|two| two.bytes().all(|b| b.is_ascii_hexdigit()))
            .and_then(|two| u8::from_str_radix(two, 16).ok())
            // The parts of an address stay the parts that they are.
            .filter(u8::is_ascii_alphanumeric);
        bytes.push(number.unwrap_or(*first));
        rest = match number {
            Some(_) => after.get(2..).unwrap_or_default(),
            None => after,
        };
    }
    String::from_utf8_lossy(&bytes).into_owned()
}

/// Whether an address names an action, like `/bot/sendMessage` or
/// `?action=delete`. A GET request should only read, and some services do
/// something on one all the same.
pub(crate) fn acts(address: &str) -> bool {
    let rules = rules();
    let mut plain = String::new();
    // What a variable will hold is looked at once it is filled in.
    let mut rest = address;
    while let Some((before, after)) = rest.split_once("{{") {
        plain.push_str(before);
        rest = after.split_once("}}").map_or("", |(_, after)| after);
    }
    plain.push_str(rest);
    // `/%73end` is `/send`.
    let plain = decoded(plain.split('#').next().unwrap_or(""));
    let plain = plain.as_str();
    let (path, query) = plain.split_once('?').unwrap_or((plain, ""));
    let path = path.split_once("://").map_or(path, |(_, rest)| rest);
    let (host, path) = path.split_once('/').unwrap_or((path, ""));
    if matches!(
        first_word(host).as_str(),
        "hook" | "hooks" | "webhook" | "webhooks"
    ) {
        return true;
    }
    let does = |part: &str, thing: bool| {
        part.split(['.', ':', ',']).any(|name| {
            let word = first_word(name);
            has(&rules.acts, &word)
                && !(thing && name.len() == word.len() && has(&rules.things, &word))
        })
    };
    let parts: Vec<&str> = path.split('/').filter(|part| !part.is_empty()).collect();
    let last = parts.len().saturating_sub(1);
    parts
        .iter()
        .enumerate()
        .any(|(index, part)| does(part, index < last))
        || query.split('&').any(|pair| {
            let (name, value) = pair.split_once('=').unwrap_or((pair, ""));
            has(&rules.verbs, &name.to_lowercase()) && does(value, false)
        })
}

/// Whether the name of a tool says that it only reads: `jira_get_issue`.
pub(crate) fn reading_tool(name: &str) -> bool {
    let mut words = Vec::new();
    let mut rest = name.trim();
    while !rest.is_empty() {
        let word = first_word(rest);
        let length = rest
            .char_indices()
            .nth(word.chars().count().max(1))
            .map_or(rest.len(), |(at, _)| at);
        rest = &rest[length..];
        words.push(word);
    }
    let any = |list: &str| words.iter().any(|word| has(list, word));
    any(&rules().tools) && !any(&rules().acts)
}

/// Whether a step does what it says only in its words: a command or an address
/// that reads can do something else once its values are filled in.
pub(crate) fn still_reads(node: &Node, filled: &Filled) -> bool {
    if node.config.only_reads == Some(true) {
        return true;
    }
    match filled {
        Filled::Command(program, args) => only_reads(program, args),
        Filled::Address(address) => !acts(address),
    }
}

/// A step with its values filled in.
#[derive(Debug)]
pub(crate) enum Filled {
    Command(String, Vec<String>),
    Address(String),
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
        // Its steps are rehearsed one by one.
        | NodeKind::Workflow => None,
        NodeKind::Approval => Some(Reason::Asks),
        NodeKind::Wait => Some(Reason::Waits),
        // A draft leaves nothing, but it is a new mail in the mailbox.
        NodeKind::Message if config.draft.is_some() => Some(Reason::Changes),
        NodeKind::Message => Some(Reason::Sends),
        NodeKind::File => (config.file.as_ref())
            .is_some_and(crate::file_step::FileWork::writes)
            .then_some(Reason::Changes),
        NodeKind::Ticket => {
            let tool = config.mcp_tool.as_deref().unwrap_or("").trim();
            (!marked && !tool.is_empty() && !reading_tool(tool)).then_some(Reason::App)
        }
        NodeKind::Http if config.app_action.is_some() => {
            let action = config.app_action.as_ref()?;
            (action.changes() || action.saves()).then_some(Reason::Changes)
        }
        NodeKind::Http => {
            let reads = marked
                || (config.publishes != Some(true)
                    && config.http.as_ref().is_none_or(|http| {
                        http.method == crate::web_request::Method::Get && !acts(&http.url)
                    }));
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

/// Whether Orchevia can hold this AI to reading: it knows the program, and the
/// profile starts that program and not one of the person's own.
pub fn can_only_read(profile: &AgentProfile) -> bool {
    match profile.adapter {
        // An agent of another system has tools that Orchevia does not see. The
        // person can say that it only answers.
        AdapterKind::Direct => !(profile.connection.as_ref()).is_some_and(Connection::may_act),
        AdapterKind::Claude | AdapterKind::Codex => {
            // A path can lead to any program with that name.
            let program = profile.effective_executable();
            let stands_in = cfg!(test) && program.contains("/stand-in/");
            (stands_in || !program.contains(['/', '\\']))
                && program_name(&program) == profile.adapter.default_executable()
        }
        _ => false,
    }
}

/// The profile of an AI step in a rehearsal: it reads files and web pages. It
/// has no apps, no commands and none of its own arguments, and it starts
/// without the hooks and plug-ins of the person, which could do anything.
pub fn reading_profile(profile: AgentProfile) -> Option<AgentProfile> {
    if !can_only_read(&profile) {
        return None;
    }
    let connection = profile.connection.clone();
    if connection.as_ref().is_some_and(Connection::is_elsewhere) {
        return Some(profile);
    }
    let mut reads = crate::run_memory::summarizer_profile(profile);
    let args: &[&str] = match reads.adapter {
        AdapterKind::Direct => {
            reads.connection = connection.map(|mut connection| {
                let web = connection.web;
                connection.only_reads();
                connection.web = web;
                connection.rehearses = true;
                connection
            });
            &[]
        }
        AdapterKind::Claude => &[
            "--tools",
            READING_TOOLS,
            "--allowedTools",
            READING_TOOLS,
            "--strict-mcp-config",
            "--mcp-config",
            r#"{"mcpServers":{}}"#,
            "--safe-mode",
            "--no-session-persistence",
        ],
        // Its own settings name the apps and hooks it may use. The rest are
        // on without any settings.
        _ => &[
            "--sandbox",
            "read-only",
            "--ignore-user-config",
            "--ignore-rules",
            "--ephemeral",
            "-c",
            "features.apps=false",
            "-c",
            "features.hooks=false",
            "-c",
            "features.plugins=false",
        ],
    };
    reads.extra_args = args.iter().map(ToString::to_string).collect();
    Some(reads)
}

/// The profile for a question that holds words of others, such as what a failed
/// step printed. It can read files, and has nothing that sends or changes
/// anything, whatever those words ask for.
pub fn offline_profile(profile: AgentProfile) -> Result<AgentProfile, String> {
    let elsewhere = (profile.connection.as_ref()).is_some_and(Connection::is_elsewhere);
    let reads = (!elsewhere).then(|| reading_profile(profile)).flatten();
    let mut reads = reads.ok_or(NEEDS_A_READER)?;
    if let Some(connection) = &mut reads.connection {
        connection.web = false;
    }
    match reads.adapter {
        AdapterKind::Claude => {
            for arg in reads.extra_args.iter_mut().filter(|a| *a == READING_TOOLS) {
                *arg = "Read,Glob,Grep".into();
            }
        }
        AdapterKind::Codex => {
            let off = ["-c", "web_search=\"disabled\""];
            reads.extra_args.extend(off.map(String::from));
        }
        _ => {}
    }
    Ok(reads)
}

/// The profile of an AI that only answers: it has no files, no web, no apps and
/// no commands, whatever the words that it reads ask for. `None`: Orchevia
/// cannot hold this program to that.
pub fn answering_profile(profile: AgentProfile) -> Option<AgentProfile> {
    let mut answers = offline_profile(profile).ok()?;
    if let Some(connection) = &mut answers.connection {
        connection.only_answers();
        connection.rehearses = false;
    }
    match answers.adapter {
        AdapterKind::Claude => {
            // Everything after this switch is a list of names, so it is there
            // once and empty.
            answers.extra_args = [
                "--tools",
                "",
                "--strict-mcp-config",
                "--mcp-config",
                r#"{"mcpServers":{}}"#,
                "--safe-mode",
                "--no-session-persistence",
            ]
            .map(String::from)
            .to_vec();
        }
        AdapterKind::Codex => {
            for feature in ANSWERS_WITHOUT {
                let off = format!("features.{feature}=false");
                answers.extra_args.extend(["-c".to_string(), off]);
            }
        }
        _ => {}
    }
    Some(answers)
}

/// What Codex could do by itself besides writing an answer.
const ANSWERS_WITHOUT: &[&str] = &[
    "shell_tool",
    "unified_exec",
    "view_image",
    "image_generation",
    "browser_use",
    "computer_use",
];

/// Mirrors `NEEDS_A_READER` in `rehearsal.ts`.
pub const NEEDS_A_READER: &str = "What the failed step printed can hold words of others, so a repair needs an AI that Orchevia can hold to reading: Claude Code, Codex or an AI service.";

fn about(row: &StoredNodeResult) -> serde_json::Value {
    serde_json::from_str(&row.structured_json).unwrap_or_default()
}

/// A step that was only shown, or whose workflow ended with such a step, and
/// whose answer nobody knows.
pub fn has_no_answer(row: &StoredNodeResult) -> bool {
    let about = about(row);
    about["rehearsed"]["unknown"] == true || about["unknownAnswer"] == true
}

/// How many steps of a run were only shown, also in the runs it started.
pub(crate) fn held_back(rows: &[StoredNodeResult]) -> u32 {
    rows.iter()
        .map(|row| {
            let below = crate::nested::progress_of(row).map_or(0, |progress| {
                progress.results.iter().map(|item| item.held_back).sum()
            });
            below + u32::from(about(row)["rehearsed"].is_object())
        })
        .sum()
}

/// Stands for the values of a ticket that nobody read.
const TICKET: &str = "ticket.";

fn reads_a_ticket(node: &Node) -> bool {
    node.kind == NodeKind::Ticket
        || matches!(node.config.github_op, Some(GitHubOp::IssueDetails { .. }))
}

const TICKET_FIELDS: [&str; 6] = [
    "key",
    "title",
    "description",
    "acceptanceCriteria",
    "status",
    "url",
];

/// The names that a step gives to the steps after it, besides its result. An
/// app gives its own ones (`business_step::note_unknown`).
pub(crate) fn names_of(node: &Node) -> Vec<String> {
    let data = node.config.data.as_ref();
    let checked: &[&str] = match data.and_then(|data| data.check()) {
        Some(_) if node.kind == NodeKind::Data => &["report", "claims"],
        _ => &[],
    };
    let own = crate::file_step::values_of(node).iter().chain(checked);
    let own = own.map(|name| format!("node.{}.{name}", node.id));
    let ticket = TICKET_FIELDS.iter().filter(|_| reads_a_ticket(node));
    own.chain(ticket.map(|name| format!("{TICKET}{name}")))
        .collect()
}

/// The names of [`names_of`] whose values nobody knows, in the result of a step.
pub(crate) fn unknown_names(structured_json: &str) -> Vec<String> {
    if !structured_json.contains("\"names\"") {
        return Vec::new();
    }
    let about: serde_json::Value = serde_json::from_str(structured_json).unwrap_or_default();
    serde_json::from_value(about["rehearsed"]["names"].clone()).unwrap_or_default()
}

/// The steps that were only shown and whose answer nobody knows.
pub fn unknown_answers(workflow: &Workflow, rows: &[StoredNodeResult]) -> HashSet<String> {
    let mut latest: HashMap<&str, &StoredNodeResult> = HashMap::new();
    for row in rows {
        latest.insert(&row.node_id, row);
    }
    let mut unknown: HashSet<String> = latest
        .iter()
        .filter(|(_, row)| has_no_answer(row))
        .map(|(id, _)| id.to_string())
        .collect();
    let ticket = |node: &Node| reads_a_ticket(node) && unknown.contains(&node.id);
    if workflow.nodes.iter().any(ticket) {
        unknown.insert(TICKET.into());
    }
    for (id, row) in &latest {
        if !unknown.contains(*id) {
            continue;
        }
        let about = about(row);
        // Its table was looked into, or its e-invoice was worked out.
        for (told, names) in [
            ("recordsKept", crate::file_step::RECORD_VALUES),
            ("invoicesChecked", crate::file_step::INVOICE_VALUES),
        ] {
            if about[told].is_object() {
                let names = names.iter();
                unknown.extend(names.map(|name| known(&format!("node.{id}.{name}"))));
            }
        }
    }
    unknown
}

/// Stands among the unknown answers for a value that is known all the same.
pub(crate) fn known(name: &str) -> String {
    format!("known {name}")
}

/// Whether a step uses the answer of one of `unknown`. An AI step can work
/// with a note instead.
pub fn depends(node: &Node, unknown: &HashSet<String>) -> bool {
    if unknown.is_empty() || node.kind == NodeKind::Agent {
        return false;
    }
    let uses = |name: &str| match name.strip_prefix("node.") {
        // A step that was only shown counts as done, so its status is known.
        Some(own) => {
            let (id, field) = own.split_once('.').unwrap_or((own, "output"));
            let is_known =
                matches!(field, "status" | "exitCode" | "visits") || unknown.contains(&known(name));
            !is_known && unknown.contains(id)
        }
        None => name.starts_with(TICKET) && unknown.contains(TICKET),
    };
    if let (NodeKind::Condition, Some(condition)) = (node.kind, &node.config.condition) {
        return condition
            .clauses
            .iter()
            .any(|clause| uses(clause.left.trim()));
    }
    let text = serde_json::to_string(&node.config).unwrap_or_default();
    crate::prompt::referenced_variables(&text)
        .iter()
        .any(|name| uses(name))
}

/// Why each step is only shown, as far as this is known before the run: also
/// the steps that need the answer of one.
pub fn plan(
    workflow: &Workflow,
    profile: impl Fn(&str) -> Option<AgentProfile>,
) -> HashMap<String, Reason> {
    let mut why = HashMap::new();
    let mut unknown = HashSet::new();
    loop {
        let known = why.len();
        for node in &workflow.nodes {
            if why.contains_key(&node.id) {
                continue;
            }
            let id = node.config.agent_profile_id.as_deref().unwrap_or("");
            let reason = shown(node, profile(id).as_ref())
                .or_else(|| depends(node, &unknown).then_some(Reason::Depends));
            let Some(reason) = reason else { continue };
            why.insert(node.id.clone(), reason);
            if !matches!(
                node.kind,
                NodeKind::Message | NodeKind::Wait | NodeKind::Approval | NodeKind::Condition
            ) {
                unknown.insert(node.id.clone());
                if reads_a_ticket(node) {
                    unknown.insert(TICKET.into());
                }
            }
        }
        if why.len() == known {
            return why;
        }
    }
}

/// The way that a rehearsal takes at a condition nobody can answer: “true”,
/// unless only “false” leads on and does not go back.
pub fn way(workflow: &Workflow, node_id: &str) -> bool {
    let back = crate::workflow::find_loop_edges(workflow);
    let leads_on = |answer: EdgeKind| {
        workflow.edges.iter().any(|edge| {
            edge.source == node_id
                && !back.contains(&edge.id)
                && classify_edge_label(edge.label.as_deref()) == answer
        })
    };
    leads_on(EdgeKind::TrueBranch) || !leads_on(EdgeKind::FalseBranch)
}

/// Take back every “This step only reads” and “This step stays on this
/// computer” that the person did not give to this very step: a file or a draft
/// cannot say so about itself. `known` is the workflow as the person has it.
pub fn keep_marks(workflow: &mut Workflow, known: Option<&Workflow>) {
    for node in &mut workflow.nodes {
        if node.config.only_reads.is_none() && node.config.stays_local.is_none() {
            continue;
        }
        let same = known
            .and_then(|known| known.nodes.iter().find(|old| old.id == node.id))
            .is_some_and(|old| old.kind == node.kind && old.config == node.config);
        if !same {
            node.config.only_reads = None;
            node.config.stays_local = None;
        }
    }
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
                serde_json::from_value(serde_json::json!({"id": "p", "name": "P",
                    "adapter": adapter, "executable": case["executable"],
                    "connection": case["connection"]}))
                .unwrap()
            });
            let why = serde_json::to_value(shown(&node, profile.as_ref())).unwrap();
            assert_eq!(why, case["shown"], "{case}");
        }
    }

    fn workflow(case: &serde_json::Value) -> Workflow {
        serde_json::from_value(serde_json::json!({
            "schemaVersion": crate::CURRENT_SCHEMA_VERSION, "id": "w", "name": "W",
            "nodes": case["nodes"], "edges": case["edges"],
        }))
        .unwrap()
    }

    #[test]
    fn the_app_and_the_engine_agree_on_the_names_that_a_step_gives() {
        for case in cases()["names"].as_array().unwrap() {
            let node: Node = serde_json::from_value(serde_json::json!({
                "id": "step", "type": case["type"], "config": case["config"],
            }))
            .unwrap();
            let names = serde_json::json!(names_of(&node));
            assert_eq!(names, case["names"], "{case}");
        }
    }

    #[test]
    fn the_app_and_the_engine_agree_on_commands_and_addresses() {
        assert!(!rules().programs.is_empty());
        for case in cases()["commands"].as_array().unwrap() {
            let args: Vec<String> = serde_json::from_value(case[1].clone()).unwrap();
            assert_eq!(
                only_reads(case[0].as_str().unwrap(), &args),
                case[2],
                "{case}"
            );
        }
        for case in cases()["addresses"].as_array().unwrap() {
            assert_eq!(acts(case[0].as_str().unwrap()), case[1], "{case}");
        }
    }

    #[test]
    fn the_app_and_the_engine_agree_on_what_follows_from_a_step_that_was_only_shown() {
        for case in cases()["plans"].as_array().unwrap() {
            let why = serde_json::to_value(plan(&workflow(case), |_| None)).unwrap();
            assert_eq!(why, case["shown"], "{case}");
        }
        for case in cases()["ways"].as_array().unwrap() {
            assert_eq!(way(&workflow(case), "c"), case["way"], "{case}");
        }
    }

    #[test]
    fn git_starts_no_other_program_and_writes_nothing() {
        let dir = tempfile::tempdir().unwrap();
        let at = dir.path().to_string_lossy().into_owned();
        let git = |args: &[String]| {
            let output = std::process::Command::new("git")
                .args(args)
                .current_dir(&at)
                .output()
                .unwrap();
            assert!(output.status.success(), "{args:?}: {output:?}");
        };
        let words = |line: &str| line.split(' ').map(String::from).collect::<Vec<_>>();
        git(&words("init -q"));
        std::fs::write(dir.path().join("a.txt"), "one\n").unwrap();
        std::fs::write(dir.path().join(".gitattributes"), "*.txt diff=own\n").unwrap();
        git(&words("add ."));
        git(&words(
            "-c user.name=A -c user.email=a@a.example commit -qm one",
        ));
        let program = dir.path().join("own.sh");
        std::fs::write(
            &program,
            format!("#!/bin/sh\ntouch '{at}/started'\ncat \"$1\"\n"),
        )
        .unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            std::fs::set_permissions(&program, std::fs::Permissions::from_mode(0o755)).unwrap();
        }
        for setting in ["diff.external", "diff.own.textconv", "core.fsmonitor"] {
            git(&[
                "config".into(),
                setting.into(),
                program.to_string_lossy().into_owned(),
            ]);
        }
        std::fs::write(dir.path().join("a.txt"), "two\n").unwrap();
        for line in [
            "diff",
            "log -p",
            "show",
            "blame a.txt",
            "status -s",
            "shortlog HEAD",
            "diff --stat HEAD",
        ] {
            let args = careful("git", words(line));
            assert_ne!(args, words(line));
            git(&args);
            assert!(!dir.path().join("started").exists(), "{line}");
        }
        assert_eq!(careful("echo", words("a b")), words("a b"));
        assert_eq!(careful("git", words("push")), words("push"));
    }

    #[test]
    fn only_the_person_says_what_a_step_does_not_do() {
        let step = |config: serde_json::Value| {
            workflow(&serde_json::json!({"edges": [], "nodes": [
                {"id": "a", "type": "command", "position": {"x": 0, "y": 0}, "config": config}]}))
        };
        for mark in ["onlyReads", "staysLocal"] {
            let marked = step(serde_json::json!({"executable": "x", mark: true}));
            let mut own = marked.clone();
            keep_marks(&mut own, Some(&marked));
            assert_eq!(own, marked);
            let other = step(serde_json::json!({"executable": "rm", mark: true}));
            let unmarked = step(serde_json::json!({"executable": "x"}));
            for (mut file, known) in [
                (marked.clone(), None),
                (other, Some(&marked)),
                (marked.clone(), Some(&unmarked)),
            ] {
                keep_marks(&mut file, known);
                let config = &file.nodes[0].config;
                assert_eq!((config.only_reads, config.stays_local), (None, None));
            }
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
        assert!(line.contains(r#"--mcp-config {"mcpServers":{}}"#), "{line}");
        assert!(line.contains("--safe-mode"), "{line}");
        assert!(line.contains("--no-session-persistence"), "{line}");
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
        assert!(line.contains("--ephemeral"), "{line}");
        assert!(line.contains("features.apps=false"), "{line}");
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
        assert!(direct.web && direct.rehearses && direct.apps.is_empty());
        // What a failed step printed goes to nobody, not even as a search.
        let claude = offline_profile(profile(serde_json::json!({"adapter": "claude"}))).unwrap();
        let spec = crate::agents::build_agent_command(&claude, "Hi", None).unwrap();
        let line = spec.args.join(" ");
        assert!(line.contains("--tools Read,Glob,Grep"), "{line}");
        assert!(!line.contains("Web"), "{line}");
        let codex = offline_profile(profile(serde_json::json!({"adapter": "codex"}))).unwrap();
        let spec = crate::agents::build_agent_command(&codex, "Hi", None).unwrap();
        let line = spec.args.join(" ");
        assert!(line.contains("web_search=\"disabled\""), "{line}");
        assert!(line.contains("--sandbox read-only"), "{line}");
        let direct = offline_profile(profile(serde_json::json!({
            "adapter": "direct", "model": "m",
            "connection": {"service": "anthropic", "key": "k", "files": "read", "web": true},
        })));
        assert!(!direct.unwrap().connection.unwrap().web);
        let gemini = || profile(serde_json::json!({"adapter": "gemini"}));
        assert!(reading_profile(gemini()).is_none());
        assert!(offline_profile(gemini()).is_err());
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
        assert!(depends(
            &node("command", reads("{{node.create.severity}}")),
            &unknown
        ));
        assert!(!depends(
            &node("agent", serde_json::json!({"prompt": "{{node.create}}"})),
            &unknown
        ));
    }
}
