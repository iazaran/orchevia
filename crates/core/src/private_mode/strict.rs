//! What a step may not do in a workflow with a choice about what leaves this
//! computer. The engine asks before every step, `check_start` and the Check
//! before running ask before the run. `src/lib/private-mode.ts` has the same
//! rules for the page; `src/test/private-mode.json` pins both.

use super::{provider, Privacy};
use crate::agents::AgentProfile;
use crate::db::SqliteDb;
use crate::fact_check::SourceFrom;
use crate::mcp::McpServerConfig;
use crate::rehearsal::Filled;
use crate::workflow::{Node, NodeConfig, NodeKind, Workflow};
use std::collections::{BTreeMap, HashMap};

/// Why a step cannot work with the choice of its workflow.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct Conflict {
    pub code: &'static str,
    pub problem: String,
    pub fix: String,
}

impl Conflict {
    fn new(code: &'static str, problem: impl Into<String>, fix: impl Into<String>) -> Self {
        Self {
            code,
            problem: problem.into(),
            fix: fix.into(),
        }
    }

    pub fn text(&self) -> String {
        format!("{} {}", self.problem, self.fix)
    }
}

const TAKE_OUT: &str =
    "Take this step out, or change “What may leave this computer” for this workflow.";

/// Whether an app is a bridge to an address on the internet. The word of a
/// person cannot change that.
fn leads_outside(server: &McpServerConfig) -> bool {
    let parts = std::iter::once(&server.command).chain(&server.args);
    parts.into_iter().any(|part| {
        let mut rest = part.as_str();
        while let Some(at) = rest.find("http") {
            rest = &rest[at..];
            let end = rest
                .find(|c: char| c.is_whitespace() || matches!(c, '"' | '\'' | ',' | ')'))
                .unwrap_or(rest.len());
            let address = reqwest::Url::parse(&rest[..end]);
            if address.is_ok_and(|url| {
                matches!(url.scheme(), "http" | "https")
                    && !crate::web_request::is_this_computer(&url)
            }) {
                return true;
            }
            rest = &rest[4..];
        }
        false
    })
}

/// Whether a command only reads on this computer.
fn stays(program: &str, args: &[String]) -> bool {
    crate::workflow::program_name(program) != "gh" && crate::rehearsal::only_reads(program, args)
}

/// Whether an address certainly leads to this computer, whatever its values are.
fn leads_here(address: &str) -> Option<bool> {
    let address = address.trim();
    let (fixed, open) = match address.split_once("{{") {
        Some((fixed, _)) => (fixed, true),
        None => (address, false),
    };
    let (_, rest) = fixed.split_once("://")?;
    // "http://localhost{{x}}" can become any host.
    if open && !rest.contains(['/', '?', '#']) {
        return None;
    }
    let url = reqwest::Url::parse(fixed).ok()?;
    Some(crate::web_request::is_this_computer(&url))
}

fn marked(config: &NodeConfig) -> bool {
    config.stays_local == Some(true)
}

/// Why this step cannot work. `None`: it can.
pub(crate) fn conflict(
    privacy: &Privacy,
    node: &Node,
    profile: Option<&AgentProfile>,
    server: Option<&McpServerConfig>,
) -> Option<Conflict> {
    if privacy.hides() && node.kind == NodeKind::Agent {
        let to = provider(profile?);
        return (!to.here && to.opens_files && !privacy.open_files).then(|| {
            Conflict::new(
                "private-opens-files",
                format!(
                    "{} opens files by itself, and Orchevia cannot hide anything in them.",
                    to.name
                ),
                "Choose an AI service for this step, which gets its files through Orchevia, or allow it under “What may leave this computer”.",
            )
        });
    }
    if !privacy.is_local() {
        return None;
    }
    let config = &node.config;
    match node.kind {
        NodeKind::Start
        | NodeKind::End
        | NodeKind::Condition
        | NodeKind::Approval
        | NodeKind::Wait
        | NodeKind::File
        | NodeKind::Git
        // Each of its steps is looked at too.
        | NodeKind::Workflow => None,
        NodeKind::Agent => {
            let profile = profile?;
            let to = provider(profile);
            let connection = profile.connection.as_ref();
            if connection.is_some_and(crate::direct::Connection::is_elsewhere) {
                return Some(Conflict::new(
                    "local-ai-outside",
                    format!("The AI '{}' is an agent of another system, and Orchevia cannot see what that does with its texts.", profile.name),
                    "Choose an AI on this computer for this step, such as Ollama or LM Studio.",
                ));
            }
            if !to.here {
                return Some(Conflict::new(
                    "local-ai-outside",
                    format!("The AI '{}' sends its texts to {}, outside this computer.", profile.name, to.name),
                    "Choose an AI on this computer for this step, such as Ollama or LM Studio.",
                ));
            }
            if connection.is_some_and(|one| one.web || !one.apps.is_empty()) {
                return Some(Conflict::new(
                    "local-ai-reaches-out",
                    format!("The AI '{}' may read web pages or use apps.", profile.name),
                    "Turn both off for it in Settings under AI agents, or choose another AI for this step.",
                ));
            }
            None
        }
        NodeKind::Data => {
            let check = config.data.as_ref()?.check()?;
            let mail = check.sources.iter().any(|source| source.from == SourceFrom::Mail);
            mail.then(|| {
                Conflict::new(
                    "local-step-outside",
                    "This check reads mails, and the mailbox is outside this computer.",
                    "Choose another source for it, or change “What may leave this computer” for this workflow.",
                )
            })
        }
        NodeKind::Http if config.website.is_some() => Some(Conflict::new(
            "local-step-outside",
            "This step reads a website.",
            TAKE_OUT,
        )),
        NodeKind::Http if config.app_action.is_some() => {
            let action = config.app_action.as_ref()?;
            use crate::business::Talk;
            if let Some(talk) = action.talk() {
                return (talk == Talk::Sends).then(|| {
                    Conflict::new(
                        "local-step-outside",
                        "This step sends a message to somebody outside this computer.",
                        TAKE_OUT,
                    )
                });
            }
            let name = action.known().map_or(action.app.as_str(), |(app, _)| &app.name);
            Some(Conflict::new(
                "local-step-outside",
                format!("This step works with {name}, which is outside this computer."),
                TAKE_OUT,
            ))
        }
        NodeKind::Http => match leads_here(&config.http.as_ref()?.url) {
            Some(true) => None,
            Some(false) => Some(Conflict::new(
                "local-step-outside",
                "This step asks an address outside this computer.",
                TAKE_OUT,
            )),
            None => Some(Conflict::new(
                "local-step-unknown",
                "Nobody can tell yet where the address of this step leads.",
                "Begin it with an address on this computer, such as http://localhost:8080/.",
            )),
        },
        NodeKind::GitHub => Some(Conflict::new(
            "local-step-outside",
            "This step works with GitHub.",
            TAKE_OUT,
        )),
        NodeKind::Message if config.draft.is_some() => Some(Conflict::new(
            "local-step-outside",
            "This step puts a draft in a mailbox, which is outside this computer.",
            TAKE_OUT,
        )),
        NodeKind::Message => {
            let to = config.send_to.as_deref().unwrap_or("").trim();
            (to != "inbox").then(|| {
                Conflict::new(
                    "local-step-outside",
                    "This step sends a message to a service outside this computer.",
                    "Choose “Only my Inbox in Orchevia” in the step, or change “What may leave this computer” for this workflow.",
                )
            })
        }
        NodeKind::Mcp | NodeKind::Ticket => {
            if server.is_some_and(leads_outside) {
                return Some(Conflict::new(
                    "local-step-outside",
                    "The app of this step works at an address on the internet.",
                    TAKE_OUT,
                ));
            }
            (!marked(config)).then(|| {
                Conflict::new(
                    "local-step-unknown",
                    "Orchevia cannot see whether the app of this step uses the internet.",
                    "If you know that it does not, turn on “This step stays on this computer” in the step.",
                )
            })
        }
        NodeKind::Command => {
            let sees = config.script_file.is_none()
                && stays(config.executable.as_deref().unwrap_or(""), &config.args);
            (!sees && !marked(config)).then(|| {
                Conflict::new(
                    "local-step-unknown",
                    "Orchevia cannot see whether the program of this step uses the internet.",
                    "If you know that it does not, turn on “This step stays on this computer” in the step.",
                )
            })
        }
    }
}

/// Why an AI cannot check the answer of a step. It only answers, so what it
/// may do otherwise does not count.
pub(crate) fn checker_conflict(privacy: &Privacy, profile: &AgentProfile) -> Option<Conflict> {
    let to = provider(profile);
    if to.here {
        return None;
    }
    if privacy.is_local() {
        return Some(Conflict::new(
            "local-ai-outside",
            format!(
                "The AI '{}', which checks the answer, sends its texts to {}, outside this computer.",
                profile.name, to.name
            ),
            "Choose an AI on this computer to check it, such as Ollama or LM Studio.",
        ));
    }
    (privacy.hides() && to.opens_files && !privacy.open_files).then(|| {
        Conflict::new(
            "private-opens-files",
            format!(
                "{}, which checks the answer, can open files by itself, and Orchevia cannot hide anything in them.",
                to.name
            ),
            "Choose an AI service to check it, or allow it under “What may leave this computer”.",
        )
    })
}

/// The same once the values of the step are filled in: an address or a command
/// can turn out to be another one.
pub(crate) fn filled_conflict(privacy: &Privacy, node: &Node, filled: &Filled) -> Option<Conflict> {
    if !privacy.is_local() {
        return None;
    }
    let fine = match filled {
        Filled::Address(address) => {
            reqwest::Url::parse(address).is_ok_and(|url| crate::web_request::is_this_computer(&url))
        }
        Filled::Command(program, args) => marked(&node.config) || stays(program, args),
    };
    (!fine).then(|| {
        Conflict::new(
            "local-step-outside",
            "With its values filled in, this step would leave this computer.",
            "Look at the values it got, or change “What may leave this computer” for this workflow.",
        )
    })
}

/// [`conflict`] with what this computer knows about the AI and the app.
pub(crate) fn conflict_here(db: &SqliteDb, privacy: &Privacy, node: &Node) -> Option<Conflict> {
    let config = &node.config;
    let profile = (node.kind == NodeKind::Agent)
        .then_some(config.agent_profile_id.as_deref())
        .flatten()
        .and_then(|id| db.get_effective_agent_profile(id).ok().flatten());
    let server = matches!(node.kind, NodeKind::Mcp | NodeKind::Ticket)
        .then_some(config.mcp_server_id.as_deref())
        .flatten()
        .and_then(|id| db.get_mcp_server(id).ok().flatten());
    let checkers = crate::second_opinion::on(node).map(|setting| &setting.by);
    conflict(privacy, node, profile.as_ref(), server.as_ref()).or_else(|| {
        (checkers.into_iter().flatten())
            .filter_map(|id| db.get_effective_agent_profile(id).ok().flatten())
            .find_map(|profile| checker_conflict(privacy, &profile))
    })
}

/// Every step of a workflow that cannot work with the choice, with its name.
pub(crate) fn conflicts<'a>(
    db: &SqliteDb,
    privacy: &Privacy,
    workflow: &'a Workflow,
    done: impl Fn(&Node) -> bool,
) -> Vec<(&'a Node, Conflict)> {
    let steps = workflow.nodes.iter().filter(|node| done(node));
    steps
        .filter_map(|node| Some((node, conflict_here(db, privacy, node)?)))
        .collect()
}

/// Fetching from a server is not something that stays on this computer.
pub(crate) fn fetches() -> Conflict {
    Conflict::new(
        "local-copy-from-server",
        "A run would get the newest state from the server, but nothing may leave this computer.",
        "Turn off “Start from the newest state on the server”, or change “What may leave this computer” for this workflow.",
    )
}

/// The same for the own copy of a run. Practice gets none.
pub(crate) fn copy_conflict(
    privacy: &Privacy,
    workflow: &Workflow,
    practice: bool,
) -> Option<Conflict> {
    let fetched = !practice && crate::worktree::starts_fresh(workflow);
    (privacy.is_local() && fetched).then(fetches)
}

/// The same for the workflows that its steps run, one line for each step.
pub(crate) fn conflicts_below(
    db: &SqliteDb,
    chosen: &HashMap<String, Privacy>,
    tree: &BTreeMap<String, Workflow>,
    rehearsal: bool,
) -> Vec<String> {
    let mut lines = Vec::new();
    for workflow in tree.values() {
        let Some(privacy) = chosen.get(&workflow.id) else {
            continue;
        };
        let only_shown = match rehearsal {
            true => crate::rehearsal::plan(workflow, |id| {
                db.get_effective_agent_profile(id).ok().flatten()
            }),
            false => HashMap::new(),
        };
        let found = conflicts(db, privacy, workflow, |node| {
            !only_shown.contains_key(&node.id) && crate::unfinished::missing(node).is_none()
        });
        if let Some(conflict) = copy_conflict(privacy, workflow, rehearsal) {
            lines.push(format!("'{}': {}", workflow.name, conflict.text()));
        }
        for (node, conflict) in found {
            let name = node.label.as_deref().unwrap_or(&node.id);
            lines.push(format!(
                "'{}', step '{name}': {}",
                workflow.name,
                conflict.text()
            ));
        }
    }
    lines
}
