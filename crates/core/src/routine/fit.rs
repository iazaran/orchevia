//! What a workflow needs on the computer that runs it, and the systems that it
//! can work on. Read from its steps, without looking at this computer.

use crate::reach::{self, Names};
use crate::workflow::{GitOp, Node, NodeKind, Workflow};
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum System {
    Windows,
    #[serde(rename = "macos")]
    MacOs,
    Linux,
}

pub const SYSTEMS: [System; 3] = [System::Windows, System::MacOs, System::Linux];

impl System {
    pub fn here() -> Self {
        if cfg!(windows) {
            Self::Windows
        } else if cfg!(target_os = "macos") {
            Self::MacOs
        } else {
            Self::Linux
        }
    }

    pub fn name(self) -> &'static str {
        match self {
            Self::Windows => "Windows",
            Self::MacOs => "macOS",
            Self::Linux => "Linux",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum NeedKind {
    /// An AI for a role.
    Ai,
    App,
    /// A saved key, by its name only.
    Key,
    /// A service that gets messages.
    Service,
    Mailbox,
    /// The export of a website.
    Website,
    Folder,
    File,
    Program,
    /// GitHub's own program, signed in.
    GitHub,
    /// Something that its author left open.
    Unfinished,
}

/// Something that the person chooses or sets up. Mirrors `RoutineNeed` in
/// `src/lib/routine.ts`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Need {
    pub kind: NeedKind,
    pub name: String,
    /// The names of the steps, and the id of the first one.
    pub steps: Vec<String>,
    pub node: String,
}

/// A step that cannot work on a system, and why.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Unfit {
    /// The id of the step.
    pub node: String,
    pub step: String,
    pub why: String,
}

/// In a file, the id of an app or a service is its name.
pub fn names(workflow: &Workflow) -> Names {
    let own = |id: Option<&String>| {
        id.map(|id| id.trim().to_string())
            .filter(|id| !id.is_empty())
    };
    let nodes = || workflow.nodes.iter();
    Names {
        apps: nodes()
            .filter_map(|node| node.config.mcp_server_id.as_ref())
            .filter_map(|id| Some((id.clone(), own(Some(id))?)))
            .collect(),
        services: nodes()
            .filter_map(|node| own(node.config.send_to.as_ref()))
            .filter(|id| id != "inbox")
            .map(|id| (id.clone(), id))
            .collect(),
        ..Names::default()
    }
}

/// The part of a path that names a place of one person: its folder, without
/// values that a run fills in.
pub(crate) fn own_folder(path: &str) -> Option<&str> {
    let path = path.trim();
    let fixed = path.split("{{").next().unwrap_or("");
    let end = fixed.rfind(['/', '\\'])?;
    let folder = &fixed[..end];
    let rooted = folder.starts_with(['~', '/', '\\']) || reach::drive_of(path).is_some();
    let named = folder.split(['/', '\\']).filter(|part| !part.is_empty());
    let named = named.filter(|part| *part != "~" && !part.ends_with(':'));
    (rooted && named.count() > 0).then_some(folder)
}

/// Every setting of a step that is a path, and whether it is a folder.
pub(crate) fn paths_of<'a>(node: &'a Node) -> Vec<(&'a str, bool)> {
    let config = &node.config;
    let mut found = Vec::new();
    let mut add = |path: Option<&'a str>, folder: bool| {
        found.extend(
            path.map(str::trim)
                .filter(|path| !path.is_empty())
                .map(|path| (path, folder)),
        );
    };
    let work = config.file.as_ref();
    match node.kind {
        NodeKind::File => {
            let list = work.is_some_and(|work| work.action == crate::file_step::FileAction::List);
            add(work.and_then(crate::file_step::FileWork::earlier), false);
            add(work.map(|work| work.path.as_str()), list);
        }
        NodeKind::Http => {
            use crate::business::Kind;
            let http = config.http.as_ref();
            add(http.and_then(|http| http.invoice.as_deref()), false);
            let action = config.app_action.as_ref();
            let known = action.and_then(|action| Some((action, action.known()?.1)));
            if let Some((action, deed)) = known {
                for field in &deed.fields {
                    let folder = field.kind == Kind::Folder;
                    if folder || field.kind == Kind::File {
                        add(action.fields.get(&field.name).map(String::as_str), folder);
                    }
                }
            }
        }
        NodeKind::Command => {
            add(config.script_file.as_deref(), false);
            let program = config.executable.as_deref();
            add(program.filter(|name| name.contains(['/', '\\'])), false);
        }
        NodeKind::Data => {
            let check = config.data.as_ref().and_then(|change| change.check());
            for source in check.iter().flat_map(|check| &check.sources) {
                match source.from {
                    crate::fact_check::SourceFrom::File => add(Some(&source.text), false),
                    crate::fact_check::SourceFrom::Folder => add(Some(&source.text), true),
                    _ => {}
                }
            }
        }
        NodeKind::Git => {
            if let Some(GitOp::WorktreeAdd { path, .. } | GitOp::WorktreeRemove { path }) =
                &config.git_op
            {
                add(Some(path), true);
            }
        }
        _ => {}
    }
    add(config.working_dir.as_deref(), true);
    found
}

/// What the person has to choose or set up, in the order of the steps.
pub fn needs(workflow: &Workflow) -> Vec<Need> {
    let mut found: Vec<Need> = Vec::new();
    let mut add = |kind: NeedKind, name: &str, node: Option<&Node>| {
        let step = node.map(reach::step_name);
        let known = (found.iter_mut()).find(|one| one.kind == kind && one.name == name);
        match known {
            Some(known) => {
                if let Some(step) = step.filter(|step| !known.steps.contains(step)) {
                    known.steps.push(step);
                }
            }
            None => found.push(Need {
                kind,
                name: name.into(),
                steps: step.into_iter().collect(),
                node: node.map(|node| node.id.clone()).unwrap_or_default(),
            }),
        }
    };
    let project = workflow.defaults.as_ref();
    let project = project.and_then(|one| one.repo_dir.as_deref());
    if let Some(folder) = project.map(str::trim).filter(|folder| !folder.is_empty()) {
        add(NeedKind::Folder, folder, None);
    }
    for one in &workflow.nodes {
        let config = &one.config;
        let node = Some(one);
        if let Some(missing) = crate::unfinished::missing(one) {
            add(NeedKind::Unfinished, missing.trim(), node);
            continue;
        }
        match one.kind {
            NodeKind::Agent => {
                let role = config.agent_role.as_deref().unwrap_or("generalPurpose");
                add(NeedKind::Ai, role, node);
            }
            NodeKind::Mcp | NodeKind::Ticket => {
                let app = config.mcp_server_id.as_deref().unwrap_or("").trim();
                add(NeedKind::App, app, node);
            }
            NodeKind::Message if config.draft.is_some() => {
                let draft = config.draft.as_ref();
                // A mail that starts it says which mailbox it came to.
                add(
                    NeedKind::Mailbox,
                    if draft.is_some_and(|draft| draft.account.contains("{{")) {
                        "the one that gets the mails"
                    } else {
                        "the one for the drafts"
                    },
                    node,
                );
            }
            NodeKind::Message => match config.send_to.as_deref().unwrap_or("").trim() {
                "" | "inbox" => {}
                service => add(NeedKind::Service, service, node),
            },
            NodeKind::Http => {
                if let Some((app, _)) = config.app_action.as_ref().and_then(|one| one.known()) {
                    let any = "a service with messages, such as Telegram or Slack";
                    add(
                        NeedKind::App,
                        if app.is_own() { any } else { &app.name },
                        node,
                    );
                }
                if let Some(website) = &config.website {
                    add(NeedKind::Website, website.name.trim(), node);
                }
                if let Some(key) = reach::key_of(one) {
                    add(NeedKind::Key, key, node);
                }
            }
            NodeKind::Command => {
                let program = config.executable.as_deref().unwrap_or("");
                let program = crate::workflow::program_name(program);
                if !program.is_empty() {
                    add(NeedKind::Program, &program, node);
                }
            }
            NodeKind::Git => add(NeedKind::Program, "git", node),
            NodeKind::GitHub => add(NeedKind::GitHub, "GitHub", node),
            _ => {}
        }
        for (path, folder) in paths_of(one) {
            let rooted = path.starts_with(['~', '/', '\\']) || reach::drive_of(path).is_some();
            let program = one.kind == NodeKind::Command
                && one.config.executable.as_deref().map(str::trim) == Some(path);
            if !rooted || program {
                continue;
            }
            if folder {
                add(NeedKind::Folder, path, node);
            } else if let Some(folder) = own_folder(path) {
                // A new file needs its folder. One that is read must be there.
                let work = one.config.file.as_ref();
                let writes = work.is_some_and(crate::file_step::FileWork::writes);
                if writes || path.contains("{{") {
                    add(NeedKind::Folder, folder, node);
                } else {
                    add(NeedKind::File, path, node);
                }
            } else {
                add(NeedKind::File, path, node);
            }
        }
    }
    found
}

/// Programs that only one system has, and those that two of them have.
const ONLY_WINDOWS: &[&str] = &["cmd", "powershell", "wscript", "cscript", "msbuild"];
const ONLY_MAC: &[&str] = &["osascript", "open", "pbcopy", "pbpaste", "say", "defaults"];
const ONLY_LINUX: &[&str] = &[
    "apt",
    "apt-get",
    "dpkg",
    "dnf",
    "pacman",
    "systemctl",
    "notify-send",
    "xdg-open",
    "gsettings",
    "flatpak",
    "snap",
];
const NOT_WINDOWS: &[&str] = &[
    "bash",
    "sh",
    "zsh",
    "fish",
    "dash",
    "make",
    "chmod",
    "chown",
    "grep",
    "sed",
    "awk",
    "cat",
    "ls",
    "cp",
    "mv",
    "rm",
    "touch",
    "which",
    "env",
    "osascript",
];

/// Why a program or a path cannot be there on a system.
fn program_problem(program: &str, system: System) -> Option<String> {
    let has = |list: &[&str]| list.contains(&program);
    let only = [
        (ONLY_WINDOWS, System::Windows),
        (ONLY_MAC, System::MacOs),
        (ONLY_LINUX, System::Linux),
    ];
    let owner = only.iter().find(|(list, _)| has(list)).map(|(_, one)| *one);
    if let Some(owner) = owner.filter(|owner| *owner != system) {
        return Some(format!(
            "It starts “{program}”, which only {} has.",
            owner.name()
        ));
    }
    (system == System::Windows && has(NOT_WINDOWS)).then(|| {
        format!("It starts “{program}”, which Windows does not have by itself. Install it, or change this step.")
    })
}

fn path_problem(path: &str, system: System) -> Option<String> {
    let windows = reach::drive_of(path).is_some() || path.starts_with(r"\\");
    let other = path.starts_with('/');
    let shown = super::short(path, 80);
    match system {
        System::Windows if other => Some(format!(
            "“{shown}” is a place on Linux or macOS. Choose one of your own."
        )),
        System::MacOs | System::Linux if windows => Some(format!(
            "“{shown}” is a place on Windows. Choose one of your own."
        )),
        _ => None,
    }
}

/// The steps that cannot work on a system as they are.
pub fn unfit(workflow: &Workflow, system: System) -> Vec<Unfit> {
    let mut found = Vec::new();
    let project = workflow.defaults.as_ref();
    let project = project.and_then(|one| one.repo_dir.as_deref());
    if let Some(why) = project.and_then(|folder| path_problem(folder.trim(), system)) {
        found.push(Unfit {
            node: String::new(),
            step: "Project folder".into(),
            why,
        });
    }
    for node in &workflow.nodes {
        if crate::unfinished::missing(node).is_some() {
            continue;
        }
        let mut problems: Vec<String> = Vec::new();
        if node.kind == NodeKind::Command {
            let executable = node.config.executable.as_deref().unwrap_or("").trim();
            let script = node.config.script_file.as_deref().unwrap_or("").trim();
            let batch = crate::workflow::is_batch_file(script)
                || crate::workflow::is_batch_file(executable);
            // Without a program, a script file starts with Bash.
            let program = match executable {
                "" if !script.is_empty() && !batch => "bash".to_string(),
                name => crate::workflow::program_name(name),
            };
            if batch && system != System::Windows {
                problems.push("It starts a batch file, which only Windows can do.".into());
            } else if !executable.contains(['/', '\\']) || executable.is_empty() {
                problems.extend(program_problem(&program, system));
            }
        }
        problems.extend(
            paths_of(node)
                .into_iter()
                .filter_map(|(path, _)| path_problem(path, system)),
        );
        problems.dedup();
        found.extend(problems.into_iter().map(|why| Unfit {
            node: node.id.clone(),
            step: reach::step_name(node),
            why,
        }));
    }
    found
}

/// The systems on which every step can work.
pub fn systems(workflow: &Workflow) -> Vec<System> {
    let mut all = SYSTEMS.to_vec();
    all.retain(|system| unfit(workflow, *system).is_empty());
    all
}

/// The kinds of the steps, each once.
pub fn kinds(workflow: &Workflow) -> Vec<String> {
    let mut found: Vec<String> = Vec::new();
    for node in &workflow.nodes {
        let kind = serde_json::to_value(node.kind).unwrap_or_default();
        let kind = kind.as_str().unwrap_or("").to_string();
        if !matches!(node.kind, NodeKind::Start | NodeKind::End) && !found.contains(&kind) {
            found.push(kind);
        }
    }
    found
}
