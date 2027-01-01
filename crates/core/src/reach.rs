//! What one workflow can touch, by name (v1.2.0): what it sends, changes and
//! reads, and which AI reads along. The app shows the same label from
//! `src/lib/touch.ts`; `src/test/reach.json` pins both.
//!
//! For a workflow that goes to somebody else or comes from there
//! (`routine.rs`) it knows no saved AI and no other workflow. For one that
//! another AI may start (`other_ais.rs`) it gets both. It never knows of an
//! approval that goes on by itself. In doubt it says more, never less.

use crate::agents::{AgentProfile, WorkingDirMode};
use crate::direct::FileAccess;
use crate::fact_check::SourceFrom;
use crate::file_step::FileAction;
use crate::workflow::{Node, NodeKind, Workflow};
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Group {
    /// It leaves this computer.
    Sends,
    Changes,
    Reads,
    /// An AI reads along.
    Thinks,
}

/// Mirrors `Touch` in `src/lib/touch.ts`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Touch {
    pub group: Group,
    pub what: String,
    /// The names: services, programs, folders.
    #[serde(rename = "where")]
    pub place: Vec<String>,
    /// Every step that does it waits for the person's yes first.
    pub asks: bool,
}

/// Mirrors `TouchLabel` in `src/lib/touch.ts`.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Reach {
    pub touches: Vec<Touch>,
    /// Names of saved keys that it signs in with.
    pub keys: Vec<String>,
}

/// The names of what a step uses, by the id in its settings.
#[derive(Debug, Clone, Default)]
pub struct Names {
    pub apps: HashMap<String, String>,
    pub services: HashMap<String, String>,
    /// The saved AIs, as a run uses them. Without the one that a step names,
    /// it is "the one you choose".
    pub ais: Vec<AgentProfile>,
    /// The workflows that a step can run. One that is missing can do anything.
    pub below: crate::nested::Tree,
    /// Whole paths and no names of steps: to compare two versions, not to show.
    pub exact: bool,
}

/// The end of a path is enough to know the folder.
fn folder_name(path: &str) -> String {
    if path.contains("{{") {
        return "a folder that you choose".into();
    }
    let mut parts = path.split(['/', '\\']).filter(|part| !part.is_empty());
    parts.next_back().unwrap_or(path).to_string()
}

/// Mirrors `whoIs` in `src/lib/touch.ts`.
fn who_is(profile: &AgentProfile) -> String {
    let Some(connection) = &profile.connection else {
        return crate::private_mode::provider(profile).name;
    };
    let name = crate::direct::service(&connection.service).map_or("an AI service", |s| &s.name);
    let own = connection.address.as_deref().unwrap_or("").trim();
    let host = (!own.is_empty())
        .then(|| reqwest::Url::parse(&connection.base().ok()?).ok())
        .flatten()
        .and_then(|url| url.host_str().map(str::to_string));
    match host {
        Some(host) => format!("{name} ({host})"),
        None => name.to_string(),
    }
}

/// A path as it is, with its folder when it goes on from there.
fn place_of(path: &str, folder: &str) -> String {
    let rooted = ["~", "/", r"\\", "{{", "file:"]
        .iter()
        .any(|start| path.starts_with(start))
        || drive_of(path).is_some();
    if rooted {
        path.to_string()
    } else {
        format!("{path} in {folder}")
    }
}

/// The letter of a Windows drive that a path starts with.
pub(crate) fn drive_of(path: &str) -> Option<char> {
    let mut chars = path.chars();
    let letter = chars.next().filter(char::is_ascii_alphabetic)?;
    (chars.next() == Some(':') && matches!(chars.next(), Some('/' | '\\'))).then_some(letter)
}

/// The site of an address. Mirrors `siteOf` in `src/lib/plain-steps.ts`.
pub(crate) fn site_of(url: &str) -> String {
    let text = url.trim();
    let lower = text.to_ascii_lowercase();
    let text = ["https://", "http://"]
        .iter()
        .find(|scheme| lower.starts_with(**scheme))
        .map_or(text, |scheme| &text[scheme.len()..]);
    if text.starts_with("{{") {
        return "an address from this run".into();
    }
    let site = text.split(['/', '?', '#']).next().unwrap_or("");
    site.strip_prefix("www.").unwrap_or(site).to_string()
}

/// What a step is called when it has no name of its own. Mirrors
/// `NODE_KIND_META`.
fn kind_name(kind: NodeKind) -> &'static str {
    match kind {
        NodeKind::Start => "Start",
        NodeKind::Command => "Command",
        NodeKind::Approval => "Approval",
        NodeKind::Agent => "AI step",
        NodeKind::Condition => "Condition",
        NodeKind::Git => "Git",
        NodeKind::GitHub => "GitHub",
        NodeKind::Ticket => "Ticket",
        NodeKind::Mcp => "App tool",
        NodeKind::Workflow => "Run a workflow",
        NodeKind::Http => "Web page or service",
        NodeKind::Data => "Work on a list",
        NodeKind::Wait => "Wait",
        NodeKind::Message => "Send a message",
        NodeKind::File => "Read or save a file",
        NodeKind::End => "End",
    }
}

/// The name of a step as people see it.
pub(crate) fn step_name(node: &Node) -> String {
    let label = node.label.as_deref().unwrap_or("").trim();
    if label.is_empty() {
        kind_name(node.kind).to_string()
    } else {
        label.to_string()
    }
}

/// `node.a.output` as words, or nothing for a name that nobody knows. Mirrors
/// `valueName` in `src/lib/plain-condition.ts`.
fn value_name(workflow: &Workflow, name: &str) -> Option<String> {
    let step = |id: &str| {
        let node = workflow.nodes.iter().find(|node| node.id == id)?;
        Some(format!("“{}”", step_name(node)))
    };
    match name {
        "run.date" => return Some("Date of the run".into()),
        "run.id" => return Some("this run".into()),
        "workflow.name" => return Some("Name of the workflow".into()),
        _ => {}
    }
    if let Some(input) = name.strip_prefix("input.") {
        let input = workflow.inputs.iter().find(|one| one.name == input)?;
        let label = input.label.as_deref().unwrap_or("").trim();
        let shown = if label.is_empty() { &input.name } else { label };
        return Some(format!("“{shown}”"));
    }
    let rest = name.strip_prefix("node.")?;
    let (id, part) = rest.split_once('.').unwrap_or((rest, "output"));
    if let Some(field) = part.strip_prefix("output.") {
        return Some(format!("“{field}” of {}", step(id)?));
    }
    let step = step(id)?;
    let in_app = (workflow.nodes.iter()).any(|node| {
        node.id == id && node.kind == NodeKind::Http && node.config.app_action.is_some()
    });
    if let Some(label) = in_app.then(|| crate::business::value_label(part)).flatten() {
        return Some(format!("{label}, from {step}"));
    }
    Some(match part {
        "output" => format!("Result of {step}"),
        "status" => format!("How {step} ended"),
        "severity" => format!("Worst problem that {step} found"),
        "exitCode" => format!("Exit code of {step}"),
        "visits" => format!("How often {step} ran"),
        "summary" => format!("What {step} did, in one sentence"),
        "added" => format!("How many records {step} added"),
        "toReview" => format!("How many entries of {step} need a look"),
        "report" => format!("What {step} found, in words"),
        "claims" => format!("What {step} found, as a list"),
        "problems" => format!("How many things {step} found to look at"),
        "details" => format!("What {step} found to look at"),
        _ => return None,
    })
}

/// The end of a path, or all of it to compare two versions.
fn folder_of(names: &Names, path: &str) -> String {
    match names.exact {
        true => path.to_string(),
        false => folder_name(path),
    }
}

/// `Result {{run.date}}.md` as `Result (date of the run).md`.
pub(crate) fn readable(workflow: &Workflow, text: &str) -> String {
    let mut out = String::new();
    let mut rest = text;
    while let Some((before, after)) = rest.split_once("{{") {
        out.push_str(before);
        let Some((name, behind)) = after.split_once("}}") else {
            out.push_str("{{");
            rest = after;
            continue;
        };
        match value_name(workflow, name.trim()) {
            Some(words) if words.contains('“') => out.push_str(&words),
            Some(words) => {
                let mut letters = words.chars();
                let first = letters.next().map(char::to_lowercase);
                out.push('(');
                out.extend(first.into_iter().flatten());
                out.push_str(letters.as_str());
                out.push(')');
            }
            None => out.push_str(&format!("{{{{{name}}}}}")),
        }
        rest = behind;
    }
    out.push_str(rest);
    out
}

/// Whether a step only reads as far as Orchevia itself can see. What the
/// workflow says about itself does not count: it can come from somebody else.
pub(crate) fn seen_to_read(node: &Node) -> bool {
    let mut plain = node.clone();
    plain.config.only_reads = None;
    crate::rehearsal::shown(&plain, None).is_none()
}

/// The whole address is one answer from the start of the run.
fn is_given(url: &str) -> bool {
    let name = url
        .trim()
        .strip_prefix("{{")
        .and_then(|rest| rest.strip_suffix("}}"))
        .and_then(|name| name.trim().strip_prefix("input."));
    name.is_some_and(|name| {
        !name.is_empty()
            && (name.chars()).all(|c| c.is_ascii_alphanumeric() || matches!(c, '_' | '-'))
    })
}

/// The name of the saved key that a step signs in with.
pub(crate) fn key_of(node: &Node) -> Option<&str> {
    let http = (node.kind == NodeKind::Http).then_some(node.config.http.as_ref())??;
    Some(http.auth.as_ref()?.key()).filter(|key| !key.is_empty())
}

struct Collector {
    found: Vec<Touch>,
    keys: Vec<String>,
}

impl Collector {
    fn add(&mut self, group: Group, what: &str, place: String, asks: bool) {
        let known = (self.found.iter_mut()).find(|one| one.group == group && one.what == what);
        match known {
            Some(known) => {
                known.asks &= asks;
                if !known.place.contains(&place) {
                    known.place.push(place);
                }
            }
            None => self.found.push(Touch {
                group,
                what: what.into(),
                place: vec![place],
                asks,
            }),
        }
    }

    /// What an AI may do. Mirrors `agentTouches` in `src/lib/touch.ts`.
    fn ai(&mut self, node: &Node, names: &Names, own: &str, asks: bool) {
        let config = &node.config;
        let id = config.agent_profile_id.as_deref().unwrap_or("").trim();
        let role = config.agent_role.as_deref();
        let found: Vec<&AgentProfile> = (names.ais.iter())
            .filter(|one| match id {
                "" => role.is_some() && one.role.as_deref() == role,
                id => one.id == id,
            })
            .collect();
        let mut add = |group, what: &str, place: String| self.add(group, what, place, asks);
        let thinks = |profile: &AgentProfile| match crate::private_mode::provider(profile).here {
            true => "Asks an AI on this computer",
            false => "Gives texts to an AI",
        };
        if found.is_empty() {
            add(Group::Thinks, "Asks an AI", "the one you choose".into());
            add(Group::Changes, "Can change files in", own.into());
        }
        for profile in found {
            // An AI can have a folder of its own, whatever the step says.
            let its = profile.working_dir.as_deref().unwrap_or("").trim();
            let folder = match profile.working_dir_mode {
                WorkingDirMode::Node => own.to_string(),
                WorkingDirMode::Profile if !its.is_empty() => folder_of(names, its),
                _ => "the folder that Orchevia started in".to_string(),
            };
            let who = who_is(profile);
            let connection = profile.connection.as_ref();
            let files = connection.map_or(FileAccess::Write, |one| one.files);
            add(Group::Thinks, thinks(profile), who.clone());
            if profile.has_full_access() {
                // The same for every AI, when two versions are compared.
                let through = match names.exact {
                    true => String::new(),
                    false => format!("through {who}"),
                };
                add(Group::Changes, "Can do anything on this computer", through);
            } else if files == FileAccess::Read {
                add(Group::Reads, "Reads files in", folder);
            } else if files == FileAccess::Write {
                add(Group::Changes, "Can change files in", folder);
            }
            if profile.uses_browser() {
                let what = "Uses your browser and the sites you are signed in to";
                add(Group::Sends, what, who.clone());
            }
            if connection.is_some_and(|one| one.web) {
                add(Group::Reads, "Searches and reads the web", who);
            }
            for app in connection.iter().flat_map(|one| &one.apps) {
                let app = names.apps.get(app);
                let app = app.map_or("an app that you choose", String::as_str);
                add(Group::Sends, "Can use your apps", app.into());
            }
            for rule in &profile.allowed_tools {
                if rule.starts_with(crate::abilities::BROWSER_TOOL_RULE) {
                    continue;
                }
                let app = rule.strip_prefix("mcp__").unwrap_or("");
                let app = app.split("__").next().unwrap_or("").replace('_', " ");
                if !app.is_empty() {
                    add(Group::Sends, "Can use your apps", app);
                }
            }
        }
        // Those that check its answer only get the texts.
        for by in config.second_opinion.iter().flat_map(|one| &one.by) {
            match names.ais.iter().find(|one| one.id == *by) {
                Some(profile) => add(Group::Thinks, thinks(profile), who_is(profile)),
                None => add(Group::Thinks, "Asks an AI", "the one you choose".into()),
            }
        }
    }

    fn step(&mut self, workflow: &Workflow, node: &Node, names: &Names, folder: &str, asks: bool) {
        let config = &node.config;
        let readable = |workflow: &Workflow, text: &str| match names.exact {
            true => text.to_string(),
            false => readable(workflow, text),
        };
        // A run stops before it does anything.
        if crate::unfinished::missing(node).is_some() {
            return;
        }
        if node.kind == NodeKind::Agent {
            return self.ai(node, names, folder, asks);
        }
        let harmless = seen_to_read(node);
        // The workflow says so itself, and nobody checked it.
        let said = !harmless && config.only_reads == Some(true);
        let mut add =
            |group: Group, what: &str, place: &str| self.add(group, what, place.into(), asks);
        let or = |text: &str, other: &str| {
            if text.is_empty() {
                other.to_string()
            } else {
                text.to_string()
            }
        };
        match node.kind {
            NodeKind::Message => {
                if let Some(draft) = &config.draft {
                    let place = if draft.account.contains("{{") {
                        "the Outlook mailbox that the mail came to"
                    } else {
                        "an Outlook mailbox that you choose"
                    };
                    let what = "Writes reply drafts, which only you can send, into";
                    return add(Group::Sends, what, place);
                }
                match config.send_to.as_deref().unwrap_or("").trim() {
                    "inbox" => add(Group::Changes, "Writes to", "your Inbox"),
                    "" => add(
                        Group::Sends,
                        "Sends messages to",
                        "where you get your alerts",
                    ),
                    id => add(
                        Group::Sends,
                        "Sends messages to",
                        (names.services.get(id))
                            .map_or("a service that you choose", String::as_str),
                    ),
                }
            }
            NodeKind::File => {
                let work = config.file.clone().unwrap_or_default();
                let path = work.path.trim();
                let place = if path.is_empty() {
                    "a file that you choose".to_string()
                } else {
                    readable(workflow, &place_of(path, folder))
                };
                match work.action {
                    FileAction::List => add(Group::Reads, "Lists the files of", &place),
                    FileAction::Read => add(Group::Reads, "Reads the file", &place),
                    FileAction::Add => add(Group::Changes, "Adds to the file", &place),
                    FileAction::Record => {
                        add(Group::Changes, "Adds new records to the table", &place);
                    }
                    FileAction::Save if work.replace => {
                        add(Group::Changes, "Replaces the file", &place);
                    }
                    FileAction::Save => add(Group::Changes, "Saves a new file", &place),
                    FileAction::Invoice => {
                        if let Some(earlier) = work.earlier() {
                            let earlier = readable(workflow, &place_of(earlier, folder));
                            add(Group::Reads, "Reads the file", &earlier);
                        }
                        add(Group::Reads, "Reads e-invoices from", &place);
                    }
                    FileAction::MakeInvoice => {
                        add(Group::Changes, "Saves a new e-invoice as", &place);
                    }
                }
            }
            NodeKind::Data => {
                let check = config.data.as_ref().and_then(|change| change.check());
                for source in check.iter().flat_map(|check| &check.sources) {
                    let path = source.text.trim();
                    let place = |none: &str| match path {
                        "" => none.to_string(),
                        path => readable(workflow, &place_of(path, folder)),
                    };
                    match source.from {
                        SourceFrom::Text => {}
                        SourceFrom::File => add(
                            Group::Reads,
                            "Reads the file",
                            &place("a file that you choose"),
                        ),
                        SourceFrom::Folder => add(
                            Group::Reads,
                            "Reads the files of",
                            &place("a folder that you choose"),
                        ),
                        SourceFrom::Mail => add(
                            Group::Reads,
                            "Reads mails in",
                            "the mailbox that starts this workflow",
                        ),
                    }
                }
            }
            NodeKind::Http => {
                if let Some(action) = &config.app_action {
                    let known = action.known();
                    let app = known.map_or("an app that you choose", |(app, _)| &app.name);
                    let own = known.is_some_and(|(app, _)| app.is_own());
                    use crate::business::Talk;
                    match action.talk() {
                        Some(Talk::Sends) if own => {
                            return add(
                                Group::Sends,
                                "Answers people on",
                                "the service they wrote on",
                            );
                        }
                        Some(Talk::Sends) => return add(Group::Sends, "Sends messages to", app),
                        Some(Talk::HandsOver) => {
                            return add(Group::Changes, "Hands conversations over to", "you");
                        }
                        Some(Talk::Reads) => {
                            return add(Group::Reads, "Reads conversations on", "this computer");
                        }
                        None => {}
                    }
                    if action.saves() {
                        let into = action.fields.get("folder").map_or("", |text| text.trim());
                        let into = readable(workflow, &or(into, folder));
                        add(Group::Changes, "Saves files into", &into);
                    }
                    return if action.changes() {
                        add(Group::Sends, "Creates or changes something in", app)
                    } else {
                        add(Group::Reads, "Reads from", app)
                    };
                }
                if let Some(website) = &config.website {
                    let name = website.name.trim();
                    let which = if name.is_empty() {
                        "an export that you choose".to_string()
                    } else {
                        format!("“{name}”")
                    };
                    return add(Group::Reads, "Reads the website you showed as", &which);
                }
                let request = config.http.clone().unwrap_or_default();
                let invoice = request.invoice.as_deref().unwrap_or("").trim();
                if !invoice.is_empty() {
                    let invoice = readable(workflow, &place_of(invoice, folder));
                    add(Group::Reads, "Reads the file", &invoice);
                }
                let place = or(&site_of(&request.url), "an address that you enter");
                if !harmless {
                    let what = if said {
                        "Should only read, but can send to"
                    } else {
                        "Sends data to"
                    };
                    return add(Group::Sends, what, &place);
                }
                let more = serde_json::json!([request.query, request.headers]).to_string();
                if is_given(&request.url) && !more.contains("{{") {
                    add(
                        Group::Reads,
                        "Reads from the web",
                        "the address it is started with",
                    );
                } else if request.url.contains("{{") || more.contains("{{") {
                    // An address can carry texts out of the run too.
                    let what = "Opens, with texts of this run in it,";
                    add(Group::Sends, what, &place);
                } else {
                    add(Group::Reads, "Reads from the web", &place);
                }
            }
            NodeKind::Command => {
                let executable = config.executable.as_deref().unwrap_or("");
                let program = crate::workflow::program_name(executable);
                let program = or(&program, "a program that you choose");
                if harmless {
                    return add(Group::Reads, "Looks things up with", &program);
                }
                let what = if said {
                    "Should only read, but can change things with"
                } else {
                    "Runs programs"
                };
                add(Group::Changes, what, &program);
                if config.publishes == Some(true)
                    || crate::workflow::command_publishes(executable, &config.args)
                {
                    add(Group::Sends, "Publishes with", &program);
                }
            }
            NodeKind::Mcp | NodeKind::Ticket => {
                let id = config.mcp_server_id.as_deref().unwrap_or("");
                let app = names
                    .apps
                    .get(id)
                    .map_or("an app that you choose", |name| name);
                if harmless {
                    add(Group::Reads, "Reads from your apps", app);
                } else if said {
                    add(Group::Sends, "Should only read from", app);
                } else {
                    add(Group::Sends, "Can use your apps", app);
                }
            }
            NodeKind::Git if harmless => add(Group::Reads, "Reads the history of", folder),
            NodeKind::Git => add(Group::Changes, "Changes the Git repository in", folder),
            NodeKind::GitHub if harmless => add(Group::Reads, "Reads from", "GitHub"),
            NodeKind::GitHub => add(Group::Sends, "Writes on", "GitHub"),
            NodeKind::Workflow => add(
                Group::Sends,
                "Can do anything through",
                "a workflow that is not here",
            ),
            NodeKind::Start
            | NodeKind::Agent
            | NodeKind::End
            | NodeKind::Approval
            | NodeKind::Condition
            | NodeKind::Wait => {}
        }
    }
}

/// The steps that a run can come to without passing one of `stops`.
fn reached(workflow: &Workflow, stops: impl Fn(&Node) -> bool) -> HashSet<&str> {
    let starts = workflow
        .nodes
        .iter()
        .filter(|node| node.kind == NodeKind::Start);
    let mut open: Vec<&str> = starts.map(|node| node.id.as_str()).collect();
    let mut seen: HashSet<&str> = open.iter().copied().collect();
    while let Some(id) = open.pop() {
        let node = workflow.nodes.iter().find(|node| node.id == id);
        if node.is_none_or(&stops) {
            continue;
        }
        for edge in workflow.edges.iter().filter(|edge| edge.source == id) {
            if seen.insert(&edge.target) {
                open.push(&edge.target);
            }
        }
    }
    seen
}

impl Collector {
    /// The steps of a workflow and of those that it runs. `above` are the
    /// workflows that led here.
    fn walk<'a>(
        &mut self,
        workflow: &'a Workflow,
        names: &'a Names,
        asked: bool,
        above: &mut Vec<&'a str>,
    ) {
        // At an approval the run waits, so what only comes after one needs a yes.
        let free = reached(workflow, |node| node.kind == NodeKind::Approval);
        let all = reached(workflow, |_| false);
        let root = workflow.defaults.as_ref();
        let root = root
            .and_then(|one| one.repo_dir.as_deref())
            .unwrap_or("")
            .trim();
        let shared = if root.is_empty() {
            "the folder of the run".to_string()
        } else {
            folder_of(names, root)
        };
        above.push(&workflow.id);
        for node in &workflow.nodes {
            let id = node.id.as_str();
            let asks = asked || (!free.contains(id) && all.contains(id));
            let own = node.config.working_dir.as_deref().unwrap_or("").trim();
            let folder = if own.is_empty() {
                shared.clone()
            } else {
                folder_of(names, own)
            };
            let next = crate::nested::target(node).and_then(|id| names.below.get(id));
            match next {
                Some(next) if above.contains(&next.id.as_str()) => {}
                Some(next) => self.walk(next, names, asks, above),
                None => self.step(workflow, node, names, &folder, asks),
            }
            if let Some(key) = key_of(node) {
                if !self.keys.iter().any(|known| known == key) {
                    self.keys.push(key.into());
                }
            }
        }
        above.pop();
    }
}

/// What a workflow can touch.
pub fn of(workflow: &Workflow, names: &Names) -> Reach {
    let mut found = Collector {
        found: Vec::new(),
        keys: Vec::new(),
    };
    found.walk(workflow, names, false, &mut Vec::new());
    found.found.sort_by_key(|one| one.group);
    Reach {
        touches: found.found,
        keys: found.keys,
    }
}

/// How a declared reach is wrong.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Wrong {
    /// It can do this, and nobody said so.
    NotSaid,
    /// It was said that it asks first, and it does not.
    NoQuestion,
    /// It was said, and it cannot do it.
    OnlySaid,
}

/// Mirrors `ReachDifference` in `src/lib/routine.ts`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Difference {
    pub wrong: Wrong,
    pub what: String,
    #[serde(rename = "where")]
    pub place: String,
}

/// Where the reach that somebody declared is not the real one.
pub fn differences(real: &Reach, said: &Reach) -> Vec<Difference> {
    let same = |a: &Touch, b: &Touch, place: &String| {
        a.group == b.group && a.what == b.what && (place.is_empty() || b.place.contains(place))
    };
    // Something without a place counts too.
    let places = |touch: &Touch| match touch.place.as_slice() {
        [] => vec![String::new()],
        all => all.to_vec(),
    };
    let mut found = Vec::new();
    let mut add = |wrong, what: &str, place: &str| {
        found.push(Difference {
            wrong,
            what: what.into(),
            place: place.into(),
        });
    };
    let key = "Signs in with the key";
    for touch in &real.touches {
        for place in &places(touch) {
            match said.touches.iter().find(|one| same(touch, one, place)) {
                None => add(Wrong::NotSaid, &touch.what, place),
                Some(one) if one.asks && !touch.asks => {
                    add(Wrong::NoQuestion, &touch.what, place);
                }
                Some(_) => {}
            }
        }
    }
    for name in real.keys.iter().filter(|name| !said.keys.contains(name)) {
        add(Wrong::NotSaid, key, name);
    }
    for touch in &said.touches {
        for place in &places(touch) {
            if !real.touches.iter().any(|one| same(touch, one, place)) {
                add(Wrong::OnlySaid, &touch.what, place);
            }
        }
    }
    for name in said.keys.iter().filter(|name| !real.keys.contains(name)) {
        add(Wrong::OnlySaid, key, name);
    }
    found
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::Value;

    fn cases() -> Vec<Value> {
        let text = include_str!("../../../src/test/reach.json");
        serde_json::from_str(text).unwrap()
    }

    #[test]
    fn the_label_is_the_one_of_the_app() {
        for case in cases() {
            let workflow: Workflow = serde_json::from_value(case["workflow"].clone()).unwrap();
            let names = |list: &str| -> HashMap<String, String> {
                serde_json::from_value(case[list].clone()).unwrap_or_default()
            };
            let names = Names {
                apps: names("apps"),
                services: names("services"),
                ais: serde_json::from_value(case["ais"].clone()).unwrap_or_default(),
                below: serde_json::from_value(case["below"].clone()).unwrap_or_default(),
                exact: false,
            };
            let found = serde_json::to_value(of(&workflow, &names)).unwrap();
            assert_eq!(found, case["reach"], "{}", case["about"]);
        }
    }

    #[test]
    fn a_reach_that_somebody_declared_is_compared_with_the_real_one() {
        let touch = |what: &str, place: &[&str], asks| Touch {
            group: Group::Sends,
            what: what.into(),
            place: place.iter().map(ToString::to_string).collect(),
            asks,
        };
        let real = Reach {
            touches: vec![
                touch("Sends data to", &["a.example", "b.example"], false),
                touch("Writes on", &["GitHub"], true),
                touch("Can do anything", &[], false),
            ],
            keys: vec!["Shop".into()],
        };
        assert_eq!(differences(&real, &real), Vec::new());
        let said = Reach {
            touches: vec![
                touch("Sends data to", &["a.example"], true),
                touch("Writes on", &["GitHub"], false),
                touch("Reads from", &["the moon"], false),
            ],
            keys: Vec::new(),
        };
        let found: Vec<_> = (differences(&real, &said).into_iter())
            .map(|one| (one.wrong, format!("{} {}", one.what, one.place)))
            .collect();
        assert_eq!(
            found,
            [
                (Wrong::NoQuestion, "Sends data to a.example".into()),
                (Wrong::NotSaid, "Sends data to b.example".into()),
                (Wrong::NotSaid, "Can do anything ".into()),
                (Wrong::NotSaid, "Signs in with the key Shop".into()),
                (Wrong::OnlySaid, "Reads from the moon".into()),
            ]
        );
    }
}
