//! Problems that would stop a workflow, found before it runs (v1.2.0).
//!
//! The check only looks: it reads the settings of the app and what the disk
//! says about a file. It changes nothing, gives no permission, sends nothing
//! and asks no AI. It opens no connection either; [`connect`] does, after a
//! click, and [`Report::contacts`] names the hosts before.
//!
//! It never decides whether a workflow may start. `Engine::check_start` does,
//! and what that refuses is in this list too.
//!
//! [`watch`] looks at the workflows that start by themselves, so that a
//! missing folder is not found out at three in the morning.

pub mod connect;
mod disk;
pub mod watch;

use crate::agents::{AdapterKind, AgentProfile, WorkingDirMode};
use crate::db::SqliteDb;
use crate::fact_check::SourceFrom;
use crate::file_step::FileAction;
use crate::nested::Tree;
use crate::outside::Origins;
use crate::schedule::{Schedule, Watcher, WatcherKind};
use crate::workflow::{EdgeKind, GitOp, Node, NodeKind, ValidationIssue, Workflow};
use chrono::Utc;
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};

/// What a finding is about. Mirrored by `FindingKind` in `src/lib/preflight.ts`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Kind {
    Folder,
    File,
    Program,
    Ai,
    Key,
    App,
    Mailbox,
    Message,
    Website,
    Input,
    Waits,
    Limit,
    Step,
    Start,
    Privacy,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Severity {
    /// The run cannot start, or a step of it cannot work.
    Stops,
    /// It depends on something that the check cannot know.
    MayStop,
    /// Nothing is wrong. With a `fix`, it is good to know.
    Fine,
}

/// Where in the app the person can change it.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Place {
    Step,
    /// The settings of the workflow, such as its project folder.
    Workflow,
    /// The form that starts it.
    StartForm,
    /// The schedule or watcher.
    Automation,
    Agents,
    Apps,
    Keys,
    Mailboxes,
    Websites,
    Tools,
    Usage,
    Alerts,
    /// Outside of the app, such as a disk that is full.
    Elsewhere,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Finding {
    /// Stays the same when the words change.
    pub code: &'static str,
    pub kind: Kind,
    pub severity: Severity,
    /// One sentence: what is wrong, or what was found.
    pub problem: String,
    /// One sentence: what to do.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub fix: Option<String>,
    pub place: Place,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub node_id: Option<String>,
    /// The name of the step.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub step: Option<String>,
    /// Other steps with the same problem, when one change helps them all.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub also_in: Vec<String>,
    /// The workflow that has the step, when another one runs it.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub workflow_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub workflow: Option<String>,
    /// The AI it is about: the interface knows how its last check ended.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub profile_id: Option<String>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Report {
    /// What stops it first.
    pub findings: Vec<Finding>,
    /// Who is asked for an answer when the person wants to check the
    /// connections, by name.
    pub contacts: Vec<String>,
}

impl Report {
    pub fn stops(&self) -> impl Iterator<Item = &Finding> {
        let found = self.findings.iter();
        found.filter(|one| one.severity == Severity::Stops)
    }
}

/// How the workflow starts.
#[derive(Debug, Clone, Copy)]
pub enum StartedBy<'a> {
    /// With what the form has so far. It says itself which fields are empty.
    Person(&'a HashMap<String, String>),
    Schedule(&'a Schedule),
    Watcher(&'a Watcher),
}

impl StartedBy<'_> {
    fn itself(self) -> bool {
        !matches!(self, Self::Person(_))
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Depth {
    /// Settings and files only. No program is started.
    Quiet,
    /// Programs that are known to only print their version say it.
    Programs,
}

/// The same as [`StartedBy`], as the interface sends it.
#[derive(Debug, Clone, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum Starter {
    Person { inputs: HashMap<String, String> },
    Schedule { schedule: Box<Schedule> },
    Watcher { watcher: Box<Watcher> },
}

impl Starter {
    pub fn by(&self) -> StartedBy<'_> {
        match self {
            Self::Person { inputs } => StartedBy::Person(inputs),
            Self::Schedule { schedule } => StartedBy::Schedule(schedule),
            Self::Watcher { watcher } => StartedBy::Watcher(watcher),
        }
    }
}

/// Somebody to ask for an answer, after a click.
#[derive(Debug, Clone, PartialEq)]
enum Ask {
    /// The start page of a host, without anything of the workflow.
    Site(reqwest::Url),
    /// The models of an AI program on this computer.
    LocalAi {
        connection: crate::direct::Connection,
        model: String,
    },
    /// A mail server.
    Mail(String),
    /// The GitHub CLI asks with its own sign-in.
    GitHub,
}

#[derive(Debug, Clone, PartialEq)]
pub struct Contact {
    name: String,
    ask: Ask,
    /// The finding that its answer becomes.
    about: Finding,
}

/// A workflow with more hosts than this is hard to imagine.
const MOST_CONTACTS: usize = 20;

/// Look at what this workflow needs, and at the ones that it runs.
pub fn check(db: &SqliteDb, workflow: &Workflow, by: StartedBy<'_>, depth: Depth) -> Report {
    let mut look = Look::new(db, by, depth);
    look.all(workflow);
    look.report()
}

/// The ones to ask after a click, out of those that the person saw.
pub fn contacts(
    db: &SqliteDb,
    workflow: &Workflow,
    by: StartedBy<'_>,
    seen: &[String],
) -> Vec<Contact> {
    let mut look = Look::new(db, by, Depth::Quiet);
    look.all(workflow);
    look.contacts.retain(|contact| seen.contains(&contact.name));
    look.contacts
}

/// A step, or something of the workflow around it.
#[derive(Clone, Copy)]
struct Here<'a> {
    workflow: &'a Workflow,
    /// It runs as a step of another workflow.
    below: bool,
    node: Option<&'a Node>,
}

/// What a step can read of the values of its run before it starts.
struct Known {
    vars: HashMap<String, String>,
    origins: Origins,
}

/// How bad it is when a folder is not right for its step.
#[derive(Clone, Copy)]
struct Blame {
    /// It is there and not allowed, or not what it should be.
    wrong: Severity,
    /// It is not there.
    absent: Severity,
    /// A step before can still make it.
    made: bool,
}

const WATCHED: Blame = Blame {
    wrong: Severity::Stops,
    absent: Severity::Stops,
    made: false,
};

struct Look<'a> {
    db: &'a SqliteDb,
    by: StartedBy<'a>,
    depth: Depth,
    profiles: Vec<AgentProfile>,
    keys: Vec<crate::keys::KeyInfo>,
    findings: Vec<Finding>,
    contacts: Vec<Contact>,
    disks: HashSet<String>,
    versions: HashMap<PathBuf, bool>,
    /// What may leave this computer in the steps that are looked at now: the
    /// choice of their workflow with that of its memory and of those above it.
    privacy: crate::private_mode::Privacy,
}

impl<'a> Look<'a> {
    fn new(db: &'a SqliteDb, by: StartedBy<'a>, depth: Depth) -> Self {
        Self {
            db,
            by,
            depth,
            profiles: db.list_effective_agent_profiles().unwrap_or_default(),
            keys: crate::keys::list(db).unwrap_or_default(),
            findings: Vec::new(),
            contacts: Vec::new(),
            disks: HashSet::new(),
            versions: HashMap::new(),
            privacy: crate::private_mode::Privacy::default(),
        }
    }

    fn report(self) -> Report {
        let mut findings = self.findings;
        // The order of the steps stays within each group.
        findings.sort_by_key(|one| match (one.severity, one.fix.is_some()) {
            (Severity::Stops, _) => 0,
            (Severity::MayStop, _) => 1,
            (Severity::Fine, true) => 2,
            (Severity::Fine, false) => 3,
        });
        let mut contacts: Vec<String> = Vec::new();
        for contact in self.contacts {
            if !contacts.contains(&contact.name) {
                contacts.push(contact.name);
            }
        }
        Report { findings, contacts }
    }

    fn all(&mut self, workflow: &Workflow) {
        let top = Here {
            workflow,
            below: false,
            node: None,
        };
        let values = self.start(top);
        self.limits(top, &values);
        let (tree, issues) = crate::nested::check_saved(self.db, workflow);
        for issue in &issues {
            self.issue(top, issue);
        }
        self.approval(top, &tree);
        let privacy = self.privacy(top, &values);
        self.leaves(top, &privacy);
        let mut chosen = crate::private_mode::below(self.db, &privacy, &tree);
        self.privacy = privacy;
        self.steps(top, values);
        for below in tree.values() {
            let here = Here {
                workflow: below,
                below: true,
                node: None,
            };
            let Some(privacy) = chosen.remove(&below.id) else {
                continue;
            };
            self.privacy = privacy;
            self.leaves(here, &self.privacy.clone());
            self.steps(here, given_from_above(below, workflow, &tree));
        }
    }

    // -- What is found --------------------------------------------------------

    fn finding(&self, here: Here<'_>, code: &'static str, kind: Kind, place: Place) -> Finding {
        let label = |node: &Node| {
            let own = node.label.as_deref().map(str::trim);
            own.filter(|label| !label.is_empty())
                .unwrap_or(&node.id)
                .to_string()
        };
        Finding {
            code,
            kind,
            severity: Severity::Fine,
            problem: String::new(),
            fix: None,
            place,
            node_id: here.node.map(|node| node.id.clone()),
            step: here.node.map(label),
            also_in: Vec::new(),
            workflow_id: here.below.then(|| here.workflow.id.clone()),
            workflow: here.below.then(|| here.workflow.name.clone()),
            profile_id: None,
        }
    }

    fn push(&mut self, finding: Finding) {
        let one_change = finding.place != Place::Step;
        let known = self.findings.iter_mut().find(|one| {
            let place = (one.place, &one.workflow_id) == (finding.place, &finding.workflow_id);
            let step = one.node_id == finding.node_id;
            // The same folder or program is named once when all is well.
            let fine = one.fix.is_none() && finding.fix.is_none();
            one.problem == finding.problem && (fine || (place && (step || one_change)))
        });
        let Some(known) = known else {
            self.findings.push(finding);
            return;
        };
        if finding.severity == Severity::Stops && known.severity != Severity::Stops {
            known.severity = finding.severity;
            known.fix = finding.fix;
        }
        if let Some(step) = finding.step.filter(|_| known.fix.is_some()) {
            if known.step.as_ref() != Some(&step) && !known.also_in.contains(&step) {
                known.also_in.push(step);
            }
        }
    }

    fn say(
        &mut self,
        finding: Finding,
        severity: Severity,
        problem: impl Into<String>,
        fix: impl Into<String>,
    ) {
        self.push(Finding {
            severity,
            problem: problem.into(),
            fix: Some(fix.into()),
            ..finding
        });
    }

    fn fine(&mut self, finding: Finding, found: impl Into<String>) {
        self.push(Finding {
            severity: Severity::Fine,
            problem: found.into(),
            fix: None,
            ..finding
        });
    }

    /// A step that cannot work ends the run, unless the workflow has a way on
    /// for that.
    fn fails(here: Here<'_>) -> Severity {
        let goes_on = here.node.is_some_and(|node| {
            here.workflow.edges.iter().any(|edge| {
                edge.source == node.id
                    && crate::workflow::classify_edge_label(edge.label.as_deref())
                        == EdgeKind::Failure
            })
        });
        if goes_on {
            Severity::MayStop
        } else {
            Severity::Stops
        }
    }

    /// What the check of a workflow or of its setup said, in the same list.
    fn issue(&mut self, here: Here<'_>, issue: &ValidationIssue) {
        if issue.severity != crate::workflow::ValidationSeverity::Error {
            return;
        }
        let nodes = &here.workflow.nodes;
        let here = Here {
            node: (issue.node_id.as_deref()).and_then(|id| nodes.iter().find(|node| node.id == id)),
            ..here
        };
        let (code, kind, place, otherwise) = about(&issue.code, here.node.is_some());
        let (problem, fix) = in_two(&issue.message, otherwise);
        let finding = self.finding(here, code, kind, place);
        self.say(finding, Severity::Stops, problem, fix);
    }

    // -- How it starts --------------------------------------------------------

    /// The values of the form as this start gives them, and what is wrong with
    /// them. Those that only the event brings are left out.
    fn start(&mut self, here: Here<'_>) -> HashMap<String, String> {
        let workflow = here.workflow;
        let place = if self.by.itself() {
            Place::Automation
        } else {
            Place::StartForm
        };
        let mut given = HashMap::new();
        let mut later: &[&str] = &[];
        let own = match self.by {
            StartedBy::Person(inputs) => inputs,
            StartedBy::Schedule(schedule) => {
                given.insert("automationKind".to_string(), "schedule".to_string());
                given.insert("automationId".to_string(), schedule.id.clone());
                given.insert("automationTrigger".to_string(), "scheduled".to_string());
                &schedule.inputs
            }
            StartedBy::Watcher(watcher) => {
                later = crate::scheduler::brought_by_event(workflow, watcher);
                match crate::scheduler::watcher_trigger(watcher) {
                    Ok(trigger) => given = trigger,
                    Err(problem) => {
                        let finding = self.finding(here, "watcher-incomplete", Kind::Start, place);
                        let fix = "Open the automation and choose what it looks at.";
                        self.say(finding, Severity::Stops, problem, fix);
                    }
                }
                &watcher.inputs
            }
        };
        for (name, value) in own {
            let declared = workflow.inputs.iter().any(|input| &input.name == name);
            if declared && !later.contains(&name.as_str()) && !given.contains_key(name) {
                given.insert(name.clone(), value.clone());
            }
        }
        let mut values = given.clone();
        for input in &workflow.inputs {
            if later.contains(&input.name.as_str()) {
                values.remove(&input.name);
                continue;
            }
            let alone = std::iter::once(input);
            let (merged, issues) = crate::engine::Engine::resolve_run_inputs(alone, &given, false);
            if let Some(value) = merged.get(&input.name) {
                values.insert(input.name.clone(), value.clone());
            }
            for issue in issues {
                self.field(here, input, &issue, place);
            }
        }
        if crate::motif::enabled(workflow) {
            if let Err(problem) = crate::motif::validate(workflow, &values) {
                let (problem, fix) = in_two(&problem, "Open the workflow and complete it.");
                let finding = self.finding(here, "motif-invalid", Kind::Start, Place::Workflow);
                self.say(finding, Severity::Stops, problem, fix);
            }
        }
        values
    }

    fn field(
        &mut self,
        here: Here<'_>,
        input: &crate::workflow::WorkflowInput,
        issue: &ValidationIssue,
        place: Place,
    ) {
        let label = input.shown_name();
        let itself = self.by.itself();
        let (code, problem) = match issue.code.as_str() {
            // The form marks its empty fields itself.
            "input-required" if !itself => return,
            "input-required" => (
                "input-required",
                format!(
                    "“{label}” has no value, and nobody is there to fill it in when it starts by itself."
                ),
            ),
            code => (
                match code {
                    "input-path-missing" => "input-path-missing",
                    _ => "input-invalid",
                },
                issue.message.clone(),
            ),
        };
        let fix = if itself {
            match self.by {
                StartedBy::Watcher(_) => {
                    format!("Open the automation and give “{label}” a value that fits.")
                }
                _ => format!("Open the schedule and give “{label}” a value that fits."),
            }
        } else {
            format!("Give “{label}” another value in the start form.")
        };
        let finding = self.finding(here, code, Kind::Input, place);
        self.say(finding, Severity::Stops, problem, fix);
    }

    /// What the person agreed to for a start without them.
    fn approval(&mut self, top: Here<'_>, tree: &Tree) {
        let finding = self.finding(top, "start-not-allowed", Kind::Start, Place::Automation);
        let (allowed, watcher) = match self.by {
            StartedBy::Person(_) => return,
            StartedBy::Schedule(schedule) => {
                if !schedule.trusted {
                    let own = crate::trust::may_enable_schedule(
                        top.workflow,
                        tree,
                        &self.profiles,
                        false,
                    );
                    if own.is_err() {
                        self.say(
                            finding.clone(),
                            Severity::Stops,
                            "This schedule may not do yet what its workflow does.",
                            "Open the schedule, look at what the workflow can touch, and allow it there.",
                        );
                    }
                }
                (&schedule.approved_risks, None)
            }
            StartedBy::Watcher(watcher) => (&watcher.approved_risks, Some(watcher)),
        };
        if let Err(problem) = crate::trust::may_run_nested(tree, &self.profiles, allowed) {
            let (problem, fix) = in_two(&problem, "Open it, review it and save it again.");
            self.say(finding.clone(), Severity::Stops, problem, fix);
        }
        let Some(watcher) = watcher else {
            return;
        };
        self.watched(top, watcher);
        // This one asks Git where the project of a step begins.
        if self.depth == Depth::Programs || !watcher.kind.is_github() {
            let known = self.findings.iter().any(|one| one.code == finding.code);
            let checked =
                crate::scheduler::validate_watcher_definition(self.db, top.workflow, watcher);
            if let Err(problem) = checked.as_ref().map_err(String::as_str) {
                if !known {
                    let (problem, fix) = in_two(problem, "Open the automation and save it again.");
                    let finding = Finding {
                        code: "watcher-scope",
                        ..finding
                    };
                    self.say(finding, Severity::Stops, problem, fix);
                }
            }
        }
    }

    /// The place that a watcher looks at.
    fn watched(&mut self, top: Here<'_>, watcher: &Watcher) {
        let of = |look: &Self, code, kind| look.finding(top, code, kind, Place::Automation);
        if watcher.kind.is_github() {
            self.github(of(self, "github-cli-missing", Kind::Program));
            self.repository(
                of(self, "folder-missing", Kind::Folder),
                &watcher.repo_dir,
                WATCHED,
            );
        } else if watcher.kind == WatcherKind::FolderChanged {
            let finding = of(self, "folder-missing", Kind::Folder);
            self.folder(finding, &watcher.repo_dir, false, WATCHED);
        }
        if let (WatcherKind::NewMail, Some(mailbox)) = (watcher.kind, &watcher.mailbox) {
            self.mailbox(top, mailbox);
        }
        if let Some(address) = &watcher.address {
            self.site(of(self, "site-unreachable", Kind::Website), address);
        }
        let followed = watcher.after_workflow.as_deref().map(str::trim);
        if let Some(id) = followed.filter(|id| !id.is_empty()) {
            if matches!(self.db.get_workflow(id), Ok(None)) {
                self.say(
                    of(self, "followed-workflow-missing", Kind::Start),
                    Severity::Stops,
                    "The workflow that this automation follows is not there any more.",
                    "Open the automation and choose another workflow to follow.",
                );
            }
        }
    }

    fn mailbox(&mut self, top: Here<'_>, mailbox: &crate::mailbox::Mailbox) {
        if mailbox.is_outlook() {
            let finding = self.finding(top, "mailbox-missing", Kind::Mailbox, Place::Mailboxes);
            let known = crate::outlook::list(self.db).unwrap_or_default();
            match known.iter().find(|one| one.id == mailbox.account.trim()) {
                None => self.say(
                    finding,
                    Severity::Stops,
                    "The mailbox that this automation reads is not connected on this computer.",
                    "Connect it in Settings → Apps, or choose another one in the automation.",
                ),
                Some(account) if !account.problem.is_empty() => self.say(
                    finding,
                    Severity::Stops,
                    format!("{}: {}", account.address, account.problem),
                    "Connect the mailbox again in Settings → Apps.",
                ),
                Some(account) => {
                    self.fine(
                        finding,
                        format!("The mailbox {} is connected.", account.address),
                    );
                }
            }
            return;
        }
        if self.key(top, &mailbox.key, &mailbox.host) {
            let about = self.finding(top, "mail-unreachable", Kind::Mailbox, Place::Automation);
            self.contact(mailbox.host.clone(), Ask::Mail(mailbox.host.clone()), about);
        }
    }

    // -- What may leave this computer -----------------------------------------

    /// What counts for this run, with a word about it when it is not
    /// everything.
    fn privacy(
        &mut self,
        top: Here<'_>,
        values: &HashMap<String, String>,
    ) -> crate::private_mode::Privacy {
        use crate::private_mode::{of, with_memory, MayLeave};
        let mut privacy = of(self.db, top.workflow);
        let of_kind = |look: &Self, code| look.finding(top, code, Kind::Privacy, Place::Workflow);
        if let Some((memory, both)) = with_memory(self.db, top.workflow, None, values, &privacy) {
            let finding = of_kind(self, "private-memory");
            self.say(
                finding,
                Severity::Fine,
                format!(
                    "The memory “{memory}” has notes of runs with “{}”, so the same counts here.",
                    both.name()
                ),
                "Choose another memory to use the choice of the workflow.",
            );
            privacy = both;
        }
        let choice = of_kind(self, "private-choice");
        match privacy.may_leave {
            MayLeave::Everything => {
                if let Some(line) = crate::private_mode::offer::line(self.db, top.workflow, values)
                {
                    let finding = of_kind(self, "private-offer");
                    self.say(
                        finding,
                        Severity::Fine,
                        line,
                        "Orchevia can put stand-ins such as “Person 1” in their place first.",
                    );
                }
            }
            MayLeave::Hide => self.fine(
                choice,
                "Personal data is hidden before a text goes to an AI outside this computer. Rules find most of it, not all.",
            ),
            MayLeave::Local => {
                self.fine(choice, "Nothing leaves this computer.");
            }
        }
        privacy
    }

    /// The steps that do not fit that choice.
    fn leaves(&mut self, here: Here<'_>, privacy: &crate::private_mode::Privacy) {
        let done = |node: &Node| crate::unfinished::missing(node).is_none();
        let found = crate::private_mode::strict::conflicts(self.db, privacy, here.workflow, done);
        for (node, conflict) in found {
            let here = Here {
                node: Some(node),
                ..here
            };
            let finding = self.finding(here, conflict.code, Kind::Privacy, Place::Step);
            self.say(finding, Severity::Stops, conflict.problem, conflict.fix);
        }
        if let Some(conflict) =
            crate::private_mode::strict::copy_conflict(privacy, here.workflow, false)
        {
            let finding = self.finding(here, conflict.code, Kind::Privacy, Place::Workflow);
            self.say(finding, Severity::Stops, conflict.problem, conflict.fix);
        }
        if !(privacy.hides() && privacy.open_files) {
            return;
        }
        for node in here.workflow.nodes.iter().filter(|node| done(node)) {
            let Some(to) = self.profile(node).map(crate::private_mode::provider) else {
                continue;
            };
            if to.here || !to.opens_files {
                continue;
            }
            let here = Here {
                node: Some(node),
                ..here
            };
            let finding = self.finding(here, "private-files-open", Kind::Privacy, Place::Step);
            self.say(
                finding,
                Severity::Fine,
                format!(
                    "{} opens files by itself. Personal data in them is not hidden.",
                    to.name
                ),
                "Choose an AI service for this step if its files hold personal data.",
            );
        }
    }

    // -- Limits ---------------------------------------------------------------

    fn limits(&mut self, top: Here<'_>, values: &HashMap<String, String>) {
        let now = Utc::now();
        let itself = self.by.itself();
        let finding = self.finding(top, "budget-used", Kind::Limit, Place::Usage);
        if crate::budget::holds(self.db, &top.workflow.id, now) && itself {
            self.say(
                finding,
                Severity::Stops,
                "The AI budget of this month is used up, so nothing with an AI starts by itself.",
                "Raise the budget in Settings → Usage & costs, or wait for the next month.",
            );
        } else if let Ok(status) = crate::budget::status(self.db, now) {
            let asks_ai = |workflow: &Workflow| {
                let mut nodes = workflow.nodes.iter();
                nodes.any(|node| node.kind == NodeKind::Agent)
            };
            let below = crate::nested::below(self.db, top.workflow);
            let uses_ai = asks_ai(top.workflow) || below.values().any(asks_ai);
            let nearly = status.budget.filter(|budget| {
                uses_ai
                    && status.spent_usd * 100.0
                        >= budget.monthly_usd * f64::from(crate::budget::WARN_PERCENT)
            });
            if let Some(budget) = nearly {
                let used = status.spent_usd >= budget.monthly_usd;
                let problem = if used {
                    "The AI budget of this month is used up."
                } else {
                    "The AI budget of this month is nearly used up."
                };
                let held = itself && budget.hold_automations;
                let severity = if held {
                    Severity::MayStop
                } else {
                    Severity::Fine
                };
                self.say(
                    finding,
                    severity,
                    problem,
                    "Look at what was spent in Settings → Usage & costs.",
                );
            }
        }
        if crate::motif::enabled(top.workflow) {
            let Ok(limit) = crate::motif::allowance(values) else {
                return;
            };
            let since = now - chrono::Duration::hours(24);
            let used = self.db.motif_attempts(&top.workflow.id, since).unwrap_or(0);
            if limit > 0 && used >= limit {
                let finding = self.finding(top, "daily-limit-used", Kind::Limit, Place::StartForm);
                self.say(
                    finding,
                    Severity::MayStop,
                    format!("All {limit} summaries of the last 24 hours are used, so there is no new one now."),
                    "Wait, or raise the limit where the workflow starts.",
                );
            }
        }
    }

    // -- The steps ------------------------------------------------------------

    fn steps(&mut self, here: Here<'_>, values: HashMap<String, String>) {
        let workflow = here.workflow;
        for issue in crate::workflow::validate_workflow(workflow) {
            self.issue(here, &issue);
        }
        // Git says which server the project has. Nobody asks that server here.
        if self.depth == Depth::Programs && crate::worktree::starts_fresh(workflow) {
            if let Err(problem) = crate::worktree::server_of(workflow) {
                let (problem, fix) = in_two(&problem, "Open the settings of the workflow.");
                let finding = self.finding(here, "copy-no-server", Kind::Folder, Place::Workflow);
                self.say(finding, Severity::Stops, problem, fix);
            }
        }
        let motif = crate::motif::enabled(workflow);
        let missing =
            match crate::engine::missing_for_steps(self.db, workflow, &self.privacy, motif, |_| {
                true
            }) {
                Ok(missing) => missing,
                Err(error) => {
                    let (problem, fix) =
                        in_two(&error.to_string(), "Choose another AI in the step.");
                    let finding = self.finding(here, "ai-not-suitable", Kind::Ai, Place::Agents);
                    self.say(finding, Severity::Stops, problem, fix);
                    Vec::new()
                }
            };
        for issue in &missing {
            self.setup(here, issue);
        }
        let lacking: HashSet<&str> = (missing.iter())
            // An AI that only checks the answer says nothing about the first.
            .filter(|issue| !issue.code.starts_with("second-opinion-"))
            .filter_map(|issue| issue.node_id.as_deref())
            .collect();
        let known = Known {
            origins: match self.by {
                StartedBy::Watcher(watcher) if !here.below => {
                    Origins::of_watcher(workflow, watcher.kind)
                }
                _ => Origins::of_run(workflow, &values, None),
            },
            vars: (values.into_iter())
                .map(|(name, value)| (format!("input.{name}"), value))
                .chain([
                    ("workflow.id".to_string(), workflow.id.clone()),
                    ("workflow.name".to_string(), workflow.name.clone()),
                ])
                .collect(),
        };
        let start = workflow.nodes.iter().find(|n| n.kind == NodeKind::Start);
        let reached = start.map_or_else(HashSet::new, |start| {
            crate::workflow::reachable_from(workflow, &start.id)
        });
        let passes = crate::standing::standing(self.db, &workflow.id).unwrap_or_default();
        for node in workflow.nodes.iter().filter(|n| reached.contains(&n.id)) {
            let here = Here {
                node: Some(node),
                ..here
            };
            if let Some(missing) = crate::unfinished::missing(node) {
                // Nothing else of it matters before that.
                let finding = self.finding(here, "step-unfinished", Kind::Step, Place::Step);
                let problem = format!("This step is not finished. {}", missing.trim());
                self.say(
                    finding,
                    Severity::Stops,
                    problem.trim(),
                    "Open the step and finish it, or put another one in its place.",
                );
                continue;
            }
            let ready = !lacking.contains(node.id.as_str());
            match node.kind {
                NodeKind::Command => self.command(here, node),
                NodeKind::Agent => self.agent(here, node, ready),
                NodeKind::File => self.file(here, node, &known),
                NodeKind::Data => self.sources(here, node, &known),
                NodeKind::Git | NodeKind::GitHub => self.git(here, node),
                NodeKind::Http => self.http(here, node, &known, ready),
                NodeKind::Mcp | NodeKind::Ticket if ready => self.app(here, node),
                NodeKind::Message if ready => self.message(here, node),
                NodeKind::Approval
                    if self.by.itself() && !passes.iter().any(|one| one.node_id == node.id) =>
                {
                    let finding =
                        self.finding(here, "waits-for-approval", Kind::Waits, Place::Step);
                    self.say(
                        finding,
                        Severity::Fine,
                        "The run waits here until you say yes or no, also at night.",
                        "Answer in the Inbox or on your phone, or take the step out if you do not need it.",
                    );
                }
                _ => {}
            }
        }
    }

    /// Something that the run would refuse to start without.
    fn setup(&mut self, here: Here<'_>, issue: &ValidationIssue) {
        let node =
            (here.workflow.nodes.iter()).find(|node| Some(&node.id) == issue.node_id.as_ref());
        let profile = node.and_then(|node| self.profile(node)).cloned();
        let here = Here { node, ..here };
        match (issue.code.as_str(), profile) {
            ("agent-cli-unavailable", Some(profile)) => {
                let program = profile.effective_executable();
                let finding = Finding {
                    profile_id: Some(profile.id.clone()),
                    ..self.finding(here, "program-missing", Kind::Program, Place::Agents)
                };
                match crate::tools::wrong_program(&program) {
                    Some(problem) if crate::engine::is_executable_available(&program) => {
                        let (problem, fix) =
                            in_two(&problem, "Choose the program again in Settings → AI agents.");
                        self.say(finding, Severity::Stops, problem, fix);
                    }
                    _ => self.say(
                        finding,
                        Severity::Stops,
                        format!(
                            "The AI “{}” needs the program “{program}”, which was not found on this computer.",
                            profile.name
                        ),
                        "Install it and choose Look again in Settings → AI agents, or choose another AI in the step.",
                    ),
                }
            }
            // Said once for each step, with its folder.
            ("git-cli-unavailable" | "gh-cli-unavailable", _) => {}
            _ => self.issue(here, issue),
        }
    }

    fn profile(&self, node: &Node) -> Option<&AgentProfile> {
        let id = node.config.agent_profile_id.as_deref()?;
        self.profiles.iter().find(|profile| profile.id == id)
    }

    /// Another step can make what this one needs, such as a program that
    /// writes the file. The check cannot know that.
    fn made_before(here: Here<'_>) -> bool {
        let Some(node) = here.node else {
            return false;
        };
        here.workflow.nodes.iter().any(|other| {
            let makes = match other.kind {
                NodeKind::Command
                | NodeKind::Agent
                | NodeKind::Workflow
                | NodeKind::Mcp
                | NodeKind::Git => true,
                NodeKind::File => other.config.file.as_ref().is_some_and(|work| work.writes()),
                _ => false,
            };
            makes
                && other.id != node.id
                && crate::workflow::reachable_from(here.workflow, &other.id).contains(&node.id)
        })
    }

    fn blame(here: Here<'_>) -> Blame {
        let (wrong, made) = (Self::fails(here), Self::made_before(here));
        Blame {
            wrong,
            absent: if made { Severity::MayStop } else { wrong },
            made,
        }
    }

    /// The folder that the step or its workflow names, and where to change it.
    fn own_folder(here: Here<'_>, node: &Node) -> Option<(String, Place)> {
        let filled = |text: Option<&str>| {
            let text = text.map(str::trim).filter(|text| !text.is_empty());
            text.map(str::to_string)
        };
        let defaults = here.workflow.defaults.as_ref();
        filled(node.config.working_dir.as_deref())
            .map(|folder| (folder, Place::Step))
            .or_else(|| {
                filled(defaults.and_then(|all| all.repo_dir.as_deref()))
                    .map(|folder| (folder, Place::Workflow))
            })
    }

    /// Where the step works, looked at. `None` when that is not known or the
    /// folder is not there.
    fn work_folder(&mut self, here: Here<'_>, node: &Node, writes: bool) -> Option<String> {
        if let Some((folder, place)) = Self::own_folder(here, node) {
            let finding = self.finding(here, "folder-missing", Kind::Folder, place);
            return self
                .folder(finding, &folder, writes, Self::blame(here))
                .then_some(folder);
        }
        let root = crate::workspace::root(self.db)?;
        let folder =
            crate::workspace::workflow_folder(&root, &here.workflow.name, &here.workflow.id);
        let finding = self.finding(here, "workspace-not-writable", Kind::Folder, Place::Tools);
        // The run makes it.
        let there = disk::nearest(&folder)?;
        if !there.is_dir() || !disk::may_write(&there) {
            self.say(
                finding,
                Severity::Stops,
                format!(
                    "Orchevia may not make the folder for the files of this workflow in {}.",
                    shown(&there)
                ),
                "Choose another folder for the files of runs in Settings → Tools & folders.",
            );
            return None;
        }
        self.room(finding, &there);
        Some(crate::paths::with_slashes(&folder))
    }

    /// Whether the step can work in this folder.
    fn folder(&mut self, finding: Finding, folder: &str, writes: bool, blame: Blame) -> bool {
        let path = Path::new(folder);
        if folder.contains("{{") {
            self.say(
                Finding {
                    code: "folder-templated",
                    ..finding
                },
                blame.wrong,
                format!("The folder “{folder}” holds a value of the run, and a folder cannot."),
                "Choose the folder itself.",
            );
            return false;
        }
        if !crate::paths::is_folder(folder) {
            self.say(
                finding,
                blame.absent,
                format!("The folder {folder} is not there."),
                if blame.made {
                    "This is fine when a step before makes it. Otherwise choose another folder."
                } else {
                    "Choose another folder, or connect the disk that it is on."
                },
            );
            return false;
        }
        if !disk::may_read(path) {
            self.say(
                Finding {
                    code: "folder-not-readable",
                    ..finding
                },
                blame.wrong,
                format!("Orchevia may not open the folder {folder}."),
                "Allow it in the settings of the folder on this computer, or choose another folder.",
            );
            return false;
        }
        if writes && !disk::may_write(path) {
            self.say(
                Finding {
                    code: "folder-not-writable",
                    ..finding
                },
                blame.wrong,
                format!("Orchevia may not write in the folder {folder}."),
                "Allow it in the settings of the folder on this computer, or choose another folder.",
            );
            return false;
        }
        if writes {
            self.room(finding.clone(), path);
        }
        self.fine(finding, format!("The folder {folder} is there."));
        true
    }

    /// A disk that is nearly full is told once.
    fn room(&mut self, finding: Finding, folder: &Path) {
        if !self.disks.insert(disk::disk_of(folder)) {
            return;
        }
        if let Some(left) = disk::little_room(folder) {
            self.say(
                Finding {
                    code: "disk-nearly-full",
                    place: Place::Elsewhere,
                    ..finding
                },
                Severity::MayStop,
                format!(
                    "The disk with {} has only {} left.",
                    shown(folder),
                    disk::megabytes(left)
                ),
                "Make room on it before the workflow runs.",
            );
        }
    }

    /// A folder of a Git project.
    fn repository(&mut self, finding: Finding, folder: &str, blame: Blame) -> bool {
        if !self.folder(finding.clone(), folder, false, blame) {
            return false;
        }
        if crate::git::inside_repository(Path::new(folder)) {
            return true;
        }
        self.say(
            Finding {
                code: "folder-not-git",
                ..finding
            },
            blame.absent,
            format!("The folder {folder} is not a Git project."),
            "Choose the folder of a project that uses Git.",
        );
        false
    }

    /// The program itself, and that it starts where that is safe to try.
    fn program(&mut self, finding: Finding, name: &str) {
        let Some(path) = crate::tools::find_executable(name) else {
            return;
        };
        if self.depth == Depth::Programs && name != crate::direct::PROGRAM {
            // Others can open a window or update themselves when they start.
            let only_says_it = crate::tools::default_tools().into_iter().find(|tool| {
                !tool.version_args.is_empty() && tool.executables.iter().any(|one| one == name)
            });
            if let Some(tool) = only_says_it {
                let starts = *self.versions.entry(path.clone()).or_insert_with(|| {
                    crate::tools::probe_version(&path, &tool.version_args).is_some()
                });
                if !starts {
                    self.say(
                        Finding {
                            code: "program-does-not-start",
                            ..finding
                        },
                        Severity::MayStop,
                        format!("The program “{name}” is there, but it did not start when Orchevia asked for its version."),
                        "Start it once in a terminal to see what is wrong, or install it again.",
                    );
                    return;
                }
            }
        }
        self.fine(finding, format!("The program “{name}” is there."));
    }

    fn command(&mut self, here: Here<'_>, node: &Node) {
        let folder = self.work_folder(here, node, false);
        let script = node.config.script_file.as_deref().map(str::trim);
        let program = node.config.executable.as_deref().unwrap_or("").trim();
        let program = match (program, script) {
            ("", Some(_)) => "bash",
            (program, _) => program,
        };
        // An empty one is said by the check of the workflow.
        if !program.is_empty() {
            let finding = self.finding(here, "program-missing", Kind::Program, Place::Step);
            let has_folder = program.contains('/') || (cfg!(windows) && program.contains('\\'));
            let beside = folder.as_deref().filter(|_| has_folder);
            let beside = beside.is_some_and(|folder| {
                crate::tools::is_executable_file(&Path::new(folder).join(program))
            });
            if beside || crate::engine::is_executable_available(program) {
                self.program(finding, program);
            } else if !has_folder || folder.is_some() || Path::new(program).is_absolute() {
                let made = has_folder && Self::made_before(here);
                let worst = if made {
                    Severity::MayStop
                } else {
                    Self::fails(here)
                };
                self.say(
                    finding,
                    worst,
                    format!("The program “{program}” was not found on this computer."),
                    if made {
                        "This is fine when a step before makes it. Otherwise choose another program in the step."
                    } else {
                        "Install it, or enter its full path in the step."
                    },
                );
            }
        }
        for name in crate::shell_variables::missing(&node.config) {
            let finding = self.finding(here, "variable-missing", Kind::Program, Place::Elsewhere);
            self.say(
                finding,
                Severity::MayStop,
                crate::shell_variables::problem(&name),
                crate::shell_variables::fix(&name),
            );
        }
        let Some(script) = script.filter(|one| !one.is_empty() && !one.contains("{{")) else {
            return;
        };
        let home = crate::paths::home();
        let own = Self::own_folder(here, node).map(|(folder, _)| folder);
        let path = crate::workflow::resolve_script_file(script, own.as_deref(), home.as_deref());
        let finding = self.finding(here, "file-missing", Kind::File, Place::Step);
        match path {
            Ok(path) => self.reads(here, finding, &path, false),
            Err(problem) => {
                let (problem, fix) = in_two(&problem, "Choose the script again in the step.");
                self.say(finding, Self::fails(here), problem, fix);
            }
        }
    }

    /// A file or a folder that the step reads.
    fn reads(&mut self, here: Here<'_>, finding: Finding, path: &Path, folder: bool) {
        let what = if folder { "folder" } else { "file" };
        let name = shown(path);
        let right = if folder {
            path.is_dir()
        } else {
            path.is_file()
        };
        if right && disk::may_read(path) {
            self.fine(finding, format!("The {what} {name} is there."));
            return;
        }
        let other = path.exists();
        let made = !other && Self::made_before(here);
        let severity = if made {
            Severity::MayStop
        } else {
            Self::fails(here)
        };
        let (code, problem, fix) = match (right, other, made) {
            (true, ..) => (
                "file-not-readable",
                format!("Orchevia may not open the {what} {name}."),
                "Allow it in the settings of the file on this computer, or choose another one in the step.",
            ),
            (_, true, _) => (
                "file-wrong-kind",
                format!("The step needs a {what}, and {name} is something else."),
                "Choose another one in the step.",
            ),
            (_, _, true) => (
                "file-missing",
                format!("The {what} {name} is not there now."),
                "This is fine when a step before makes it. Otherwise choose another one in the step.",
            ),
            _ => (
                "file-missing",
                format!("The {what} {name} is not there."),
                "Put it back, or choose another one in the step.",
            ),
        };
        self.say(Finding { code, ..finding }, severity, problem, fix);
    }

    /// What a step compares a text with: files, folders and mails.
    fn sources(&mut self, here: Here<'_>, node: &Node, known: &Known) {
        let change = node.config.data.as_ref();
        for source in change
            .and_then(|change| change.check())
            .map_or(&[][..], |check| &check.sources)
        {
            if crate::fact_check::not_given(source, &known.vars) {
                continue;
            }
            let action = match source.from {
                SourceFrom::Text => continue,
                SourceFrom::File => FileAction::Read,
                SourceFrom::Folder => FileAction::List,
                SourceFrom::Mail => {
                    let watchers = self.db.list_watchers().unwrap_or_default();
                    let own = |watcher: &Watcher| {
                        watcher.workflow_id == here.workflow.id && watcher.mailbox.is_some()
                    };
                    if !watchers.iter().any(own) {
                        let finding = self.finding(
                            here,
                            "source-mailbox-missing",
                            Kind::Mailbox,
                            Place::Step,
                        );
                        self.say(
                            finding,
                            Self::fails(here),
                            format!(
                                "The source “{}” reads the mailbox that starts this workflow, and there is none.",
                                source.name
                            ),
                            "Let a new mail start the workflow, or take this source out of the step.",
                        );
                    }
                    continue;
                }
            };
            self.like_file(here, node, known, action, &source.text);
        }
    }

    /// A file or a folder that another kind of step reads.
    fn like_file(
        &mut self,
        here: Here<'_>,
        node: &Node,
        known: &Known,
        action: FileAction,
        path: &str,
    ) {
        let mut reads = node.clone();
        reads.kind = NodeKind::File;
        reads.config.file = Some(crate::file_step::FileWork {
            action,
            path: path.to_string(),
            ..Default::default()
        });
        self.file(here, &reads, known);
    }

    fn file(&mut self, here: Here<'_>, node: &Node, known: &Known) {
        let Some(work) = node.config.file.as_ref() else {
            return;
        };
        let path = work.path.trim();
        if path.is_empty() {
            return;
        }
        let finding = self.finding(here, "file-missing", Kind::File, Place::Step);
        let needed = crate::prompt::referenced_variables(path);
        let open =
            |name: &String| (known.vars.get(name)).is_none_or(|value| value.trim().is_empty());
        if needed.iter().any(open) {
            self.say(
                Finding {
                    code: "path-known-later",
                    ..finding
                },
                Severity::Fine,
                format!(
                    "The path “{path}” holds a value of the run, so nobody can check it before."
                ),
                "Rehearse the workflow to see where it leads.",
            );
            return;
        }
        // A watcher found these files a moment ago.
        let filled = crate::prompt::render_prompt_lenient(path, &known.vars);
        if work.action == FileAction::Invoice && crate::file_step::listed(&filled).is_some() {
            return;
        }
        // Several files that the person chose at the start.
        if work.action == FileAction::Read {
            let own = Self::own_folder(here, node).map(|(folder, _)| folder);
            let places =
                crate::file_step::listed_places(work, &known.origins, &known.vars, own.as_deref());
            if let Ok(Some(places)) = places {
                for place in &places {
                    self.reads(here, finding.clone(), &place.path, false);
                }
                return;
            }
        }
        let relative =
            crate::paths::is_relative(Path::new(&crate::workspace::plain_path_input(path)));
        let folder = if relative && !path.starts_with("{{") {
            match self.work_folder(here, node, work.writes()) {
                Some(folder) => Some(folder),
                None => return,
            }
        } else {
            Self::own_folder(here, node).map(|(folder, _)| folder)
        };
        let place = crate::file_step::place(node, &known.origins, &known.vars, folder.as_deref());
        let place = match place.and_then(|place| place.no_links(work).map(|()| place)) {
            Ok(place) => place.path,
            Err(problem) => {
                let (problem, fix) = in_two(&problem, "Choose the file again in the step.");
                let finding = Finding {
                    code: "file-path-wrong",
                    ..finding
                };
                self.say(finding, Self::fails(here), problem, fix);
                return;
            }
        };
        match work.action {
            FileAction::Read => self.reads(here, finding, &place, false),
            // One e-invoice, or all of a folder.
            FileAction::Invoice => self.reads(here, finding, &place, place.is_dir()),
            FileAction::List => self.reads(here, finding, &place, true),
            FileAction::Save | FileAction::Add | FileAction::Record | FileAction::MakeInvoice => {
                self.writes(here, finding, &place, work);
            }
        }
    }

    /// A file that the step writes: missing folders are made by the run.
    fn writes(
        &mut self,
        here: Here<'_>,
        finding: Finding,
        path: &Path,
        work: &crate::file_step::FileWork,
    ) {
        if path.is_dir() {
            self.say(
                Finding {
                    code: "file-wrong-kind",
                    ..finding
                },
                Self::fails(here),
                format!("The step writes a file, and {} is a folder.", shown(path)),
                "Add the name of the file in the step.",
            );
            return;
        }
        let there = std::fs::symlink_metadata(path).is_ok();
        let changes = there && (work.action != FileAction::Save || work.replace);
        let folder = path.parent().and_then(disk::nearest);
        let allowed = folder
            .as_deref()
            .is_some_and(|folder| folder.is_dir() && disk::may_write(folder));
        if !allowed || (changes && !disk::may_write(path)) {
            let at = if allowed || folder.is_none() {
                path.to_path_buf()
            } else {
                folder.unwrap_or_default()
            };
            self.say(
                Finding {
                    code: "folder-not-writable",
                    ..finding
                },
                Self::fails(here),
                format!("Orchevia may not write in {}.", shown(&at)),
                "Allow it in the settings of the folder on this computer, or choose another place in the step.",
            );
            return;
        }
        let records = work.records.as_ref();
        let table = records.filter(|_| there && work.action == FileAction::Record);
        if let Some(problem) = table.and_then(|table| table.misfit(path)) {
            let (problem, fix) = in_two(&problem, "Open the table, or change the step.");
            let finding = Finding {
                code: "table-does-not-fit",
                ..finding
            };
            self.say(finding, Self::fails(here), problem, fix);
            return;
        }
        if let Some(folder) = folder {
            self.room(finding.clone(), &folder);
            self.fine(
                finding,
                format!("Orchevia may write in {}.", shown(&folder)),
            );
        }
    }

    fn github(&mut self, finding: Finding) {
        if crate::github::cli_available() {
            let about = Finding {
                code: "github-signed-out",
                place: Place::Tools,
                ..finding.clone()
            };
            self.program(finding, "gh");
            self.contact(
                "github.com (through the GitHub CLI)".into(),
                Ask::GitHub,
                about,
            );
        } else {
            self.say(
                Finding {
                    place: Place::Tools,
                    ..finding
                },
                Severity::Stops,
                "The GitHub CLI “gh” was not found on this computer.",
                "Install it, sign in with “gh auth login”, then choose Look again in Settings → Tools & folders.",
            );
        }
    }

    fn git(&mut self, here: Here<'_>, node: &Node) {
        if crate::workflow::needs_gh(node) {
            self.github(self.finding(here, "github-cli-missing", Kind::Program, Place::Tools));
        } else if crate::engine::is_executable_available("git") {
            let finding = self.finding(here, "program-missing", Kind::Program, Place::Tools);
            self.program(finding, "git");
        } else {
            let finding = self.finding(here, "program-missing", Kind::Program, Place::Tools);
            self.say(
                finding,
                Severity::Stops,
                "The program “git” was not found on this computer.",
                "Install Git, then choose Look again in Settings → Tools & folders.",
            );
        }
        // Without a folder, the check of the workflow says so.
        let Some((folder, place)) = Self::own_folder(here, node) else {
            return;
        };
        let blame = Self::blame(here);
        let finding = self.finding(here, "folder-missing", Kind::Folder, place);
        if !self.repository(finding.clone(), &folder, blame) {
            return;
        }
        let changes = matches!(
            node.config.git_op,
            Some(
                GitOp::BranchCreate { .. }
                    | GitOp::Checkout { .. }
                    | GitOp::Stage { .. }
                    | GitOp::Commit { .. }
                    | GitOp::WorktreeAdd { .. }
                    | GitOp::WorktreeRemove { .. }
            )
        );
        if changes {
            self.folder(finding, &folder, true, blame);
        }
    }

    /// The other AIs that check the answer of a step.
    fn second_opinion(&mut self, here: Here<'_>, node: &Node) {
        use crate::second_opinion::{self as second, Same, WhenOpen};
        let Some(setting) = second::on(node) else {
            return;
        };
        if setting.when_open() == WhenOpen::Ask && self.by.itself() {
            let finding = self.finding(here, "waits-for-opinions", Kind::Waits, Place::Step);
            self.say(
                finding,
                Severity::Fine,
                "When the AIs do not agree about the answer, the run waits until you decide, also at night.",
                "Answer in the Inbox or on your phone, or choose another way in the step.",
            );
        }
        let writer = self.profile(node).cloned();
        let find = |id: &str| self.profiles.iter().find(|one| one.id == id).cloned();
        let (by, found): (Vec<_>, Vec<_>) = second::checkers(setting, writer.as_ref(), find)
            .into_iter()
            .map(|one| {
                let profile = find(&one.id);
                (one, profile)
            })
            .unzip();
        for one in &by {
            let Some(same) = one.same else { continue };
            let (code, about) = match same {
                Same::Ai => ("same-ai", "is the same AI"),
                Same::Model => ("same-ai-model", "uses the same model"),
                Same::Provider => ("same-ai-provider", "comes from the same provider"),
            };
            let other = match &one.same_as {
                Some(name) => format!("“{name}”, which checks it too"),
                None => "the one that writes it".to_string(),
            };
            let finding = Finding {
                profile_id: Some(one.id.clone()),
                ..self.finding(here, code, Kind::Ai, Place::Step)
            };
            self.say(
                finding,
                Severity::Fine,
                format!(
                    "“{}” checks the answer and {about} as {other}. They can make the same mistakes.",
                    one.name
                ),
                "Choose an AI of another provider to check the answer.",
            );
        }
        for profile in found.into_iter().flatten() {
            // What stops it was said with everything that the run needs.
            if second::problem_of(self.db, &profile).is_none() {
                self.reached(here, &profile);
            }
        }
    }

    fn agent(&mut self, here: Here<'_>, node: &Node, ready: bool) {
        self.second_opinion(here, node);
        if node.config.ask_questions == Some(true) && self.by.itself() {
            let finding = self.finding(here, "waits-for-answers", Kind::Waits, Place::Step);
            self.say(
                finding,
                Severity::Fine,
                "This AI may ask you something, and the run waits until you answer, also at night.",
                "Answer in the Inbox or on your phone, or turn its questions off in the step.",
            );
        }
        let Some(mut profile) = self.profile(node).cloned() else {
            return;
        };
        if ready && !crate::motif::enabled(here.workflow) {
            if let Some(second) = self.second_choice(here, node, &profile) {
                profile = second;
            }
        }
        let mode = profile.working_dir_mode;
        let changes = needs(&node.config.required_tools, FILE_TOOLS);
        if mode == WorkingDirMode::Node {
            self.work_folder(here, node, changes);
        } else if let (WorkingDirMode::Profile, Some(folder)) = (mode, &profile.working_dir) {
            let finding = self.finding(here, "folder-missing", Kind::Folder, Place::Agents);
            self.folder(finding, folder.trim(), changes, Self::blame(here));
        }
        if !ready {
            return;
        }
        let of = |look: &Self, code, kind, place| Finding {
            profile_id: Some(profile.id.clone()),
            ..look.finding(here, code, kind, place)
        };
        if let Some(problem) = not_allowed(&profile, &node.config.required_tools) {
            self.say(
                of(self, "ai-may-too-little", Kind::Ai, Place::Agents),
                Severity::MayStop,
                problem,
                "Change what this AI may do in Settings → AI agents, or choose another AI in the step.",
            );
        }
        self.reached(here, &profile);
    }

    /// What the second choice of its AI means for this step. Gives that one when
    /// the first is not ready here, so the other does the step.
    fn second_choice(
        &mut self,
        here: Here<'_>,
        node: &Node,
        first: &AgentProfile,
    ) -> Option<AgentProfile> {
        use crate::no_answer::{replaced, second, Second};
        let privacy = self.privacy.clone();
        let about = Finding {
            profile_id: Some(first.id.clone()),
            ..self.finding(here, "ai-second-choice", Kind::Ai, Place::Agents)
        };
        if let Some((why, second)) = replaced(self.db, node, first, &privacy) {
            self.say(
                about,
                Severity::Fine,
                why.would_go_on(&first.name, &second.name),
                "Make the first AI ready in Settings → AI agents, or choose the other one in the step.",
            );
            return Some(second);
        }
        if let Second::Refused(second, because) = second(self.db, node, first, &privacy) {
            self.say(
                about,
                Severity::Fine,
                format!(
                    "If {} does not answer, {} is not asked for this step. {because}",
                    first.name, second.name
                ),
                "Choose another AI for such a case in Settings → AI agents.",
            );
        }
        None
    }

    /// Whether the service or the program of an AI is there.
    fn reached(&mut self, here: Here<'_>, profile: &AgentProfile) {
        let of = |look: &Self, code, kind, place| Finding {
            profile_id: Some(profile.id.clone()),
            ..look.finding(here, code, kind, place)
        };
        match &profile.connection {
            Some(connection) if profile.adapter == AdapterKind::Direct => {
                self.service(here, profile, connection);
            }
            _ => {
                let program = profile.effective_executable();
                let finding = of(self, "program-missing", Kind::Program, Place::Agents);
                self.program(finding, &program);
                let finding = of(self, "ai-sign-in-unknown", Kind::Ai, Place::Agents);
                let catalog = crate::tools::profile_catalog(profile);
                if catalog.is_some_and(|catalog| catalog.signed_in) {
                    self.fine(finding, format!("The AI “{}” is signed in.", profile.name));
                } else {
                    self.say(
                        finding,
                        Severity::Fine,
                        format!("Orchevia cannot see whether the AI “{}” is signed in.", profile.name),
                        "To be sure, check it in Settings → AI agents. That gives it one small task, on your plan.",
                    );
                }
            }
        }
    }

    /// An AI that Orchevia asks itself, online or on this computer.
    fn service(
        &mut self,
        here: Here<'_>,
        profile: &AgentProfile,
        connection: &crate::direct::Connection,
    ) {
        let finding = Finding {
            profile_id: Some(profile.id.clone()),
            ..self.finding(here, "ai-service-wrong", Kind::Ai, Place::Agents)
        };
        let address = match connection.base() {
            Ok(address) => address,
            Err(problem) => {
                let (problem, fix) = in_two(&problem, "Open the AI in Settings → AI agents.");
                self.say(finding, Severity::Stops, problem, fix);
                return;
            }
        };
        let Ok(url) = reqwest::Url::parse(&address) else {
            return;
        };
        let host = url.host_str().unwrap_or_default().to_string();
        if let Some(key) = connection.key_name() {
            let sent = connection.sends_to.as_deref().unwrap_or(&host);
            if !self.key(here, key, &host) || (sent != host && !self.key(here, key, sent)) {
                return;
            }
        }
        let about = Finding {
            code: "ai-service-unreachable",
            ..finding
        };
        let service = crate::direct::service(&connection.service);
        if service.is_some_and(|service| service.local) {
            let name = service.map_or("", |service| service.name.as_str());
            let mut connection = connection.clone();
            // Its answer needs no key, and nothing else is asked.
            connection.key = None;
            let model = profile.model.clone().unwrap_or_default();
            let name = if crate::web_request::is_this_computer(&url) {
                format!("{name} on this computer")
            } else {
                format!("{name} at {host}")
            };
            self.contact(name, Ask::LocalAi { connection, model }, about);
        } else {
            self.site(about, &address);
        }
    }

    fn http(&mut self, here: Here<'_>, node: &Node, known: &Known, ready: bool) {
        if let Some(action) = &node.config.app_action {
            self.business_app(here, node, known, action, ready);
            return;
        }
        if let Some(website) = &node.config.website {
            if ready && !website.export_id.trim().is_empty() {
                let finding = self.finding(here, "website-missing", Kind::Website, Place::Websites);
                let name = website.name.trim();
                self.fine(finding, format!("The website “{name}” is saved here."));
            }
            return;
        }
        let Some(request) = &node.config.http else {
            return;
        };
        if let Some(invoice) = &request.invoice {
            self.like_file(here, node, known, FileAction::Read, invoice);
        }
        let Some(url) = host_of(&request.url, &known.vars) else {
            return;
        };
        if let Some(auth) = request.auth.as_ref().filter(|_| ready) {
            let host = url.host_str().unwrap_or_default();
            if url.scheme() != "https" && !crate::web_request::is_this_computer(&url) {
                let finding = self.finding(here, "key-not-safe", Kind::Key, Place::Step);
                self.say(
                    finding,
                    Self::fails(here),
                    format!("The address of {host} starts with http://, and a key is only sent to https://."),
                    "Change the address in the step.",
                );
                return;
            }
            if !self.key(here, auth.key().trim(), host) {
                return;
            }
        }
        let finding = self.finding(here, "site-unreachable", Kind::Website, Place::Step);
        self.site(finding, url.as_str());
    }

    /// An action in a business app: the connection, and the file it sends or
    /// saves.
    fn business_app(
        &mut self,
        here: Here<'_>,
        node: &Node,
        known: &Known,
        action: &crate::business::AppAction,
        ready: bool,
    ) {
        let Some((app, deed)) = action.known() else {
            return;
        };
        for field in &deed.fields {
            let Some(text) = action.fields.get(&field.name).map(|text| text.trim()) else {
                continue;
            };
            match field.kind {
                _ if text.is_empty() => {}
                crate::business::Kind::File => {
                    self.like_file(here, node, known, FileAction::Read, text);
                }
                crate::business::Kind::Folder if deed.saves() => {
                    let path = format!("{}/file", text.trim_end_matches(['/', '\\']));
                    self.like_file(here, node, known, FileAction::Save, &path);
                }
                _ => {}
            }
        }
        if !ready {
            return;
        }
        let account = action.account.trim();
        let finding = self.finding(here, "app-connection-missing", Kind::App, Place::Step);
        if app.is_own() {
            match crate::business::missing(self.db, app, "", false) {
                Some(problem) => self.say(
                    finding,
                    Self::fails(here),
                    problem,
                    "Open Settings under Apps.",
                ),
                None => self.fine(
                    finding,
                    String::from("Your conversations are on this computer."),
                ),
            }
            return;
        }
        self.fine(
            finding.clone(),
            format!(
                "The connection “{account}” to {} is on this computer.",
                app.name
            ),
        );
        if let Some(host) = crate::business::host_of(self.db, app, account) {
            self.site(finding, &format!("https://{host}/"));
        }
    }

    /// Whether the key is saved and may go to the host. Its value is not read.
    fn key(&mut self, here: Here<'_>, name: &str, host: &str) -> bool {
        let finding = self.finding(here, "key-missing", Kind::Key, Place::Keys);
        let name = name.trim();
        let Some(hosts) = (self.keys.iter())
            .find(|key| key.name == name)
            .map(|key| key.hosts.clone())
        else {
            self.say(
                finding,
                Severity::Stops,
                format!("The key '{name}' is not saved on this computer."),
                "Add it in Settings under Keys.",
            );
            return false;
        };
        if !crate::keys::may_go_to(&hosts, host) {
            self.say(
                Finding {
                    code: "key-not-allowed",
                    ..finding
                },
                Self::fails(here),
                format!("The key '{name}' may not go to {host}."),
                "Add this address to the key in Settings under Keys if you trust it.",
            );
            return false;
        }
        self.fine(
            finding,
            format!("The key '{name}' is saved and may go to {host}."),
        );
        true
    }

    fn app(&mut self, here: Here<'_>, node: &Node) {
        let id = node.config.mcp_server_id.as_deref().unwrap_or("");
        let Ok(Some(server)) = self.db.get_mcp_server(id) else {
            return;
        };
        let finding = self.finding(here, "app-tool-unknown", Kind::App, Place::Step);
        let mut lacks = false;
        for key in server.keys.values() {
            if !self.keys.iter().any(|known| &known.name == key) {
                lacks = true;
                self.say(
                    Finding {
                        code: "app-key-missing",
                        place: Place::Apps,
                        ..finding.clone()
                    },
                    Severity::Stops,
                    format!(
                        "The app “{}” signs in with the key '{key}', which is not saved on this computer.",
                        server.name
                    ),
                    "Add the key in Settings under Keys, or choose another one in the app.",
                );
            }
        }
        if lacks {
            return;
        }
        let one = std::slice::from_ref(&server);
        let known = self.db.remembered_mcp_tools(one).unwrap_or_default();
        let wanted: Vec<&str> = match node.kind {
            NodeKind::Ticket => crate::ticket::TICKET_TOOLS.to_vec(),
            _ => node.config.mcp_tool.as_deref().into_iter().collect(),
        };
        let listed = known.get(&server.id).map(|known| &known.tools);
        let gone = listed.filter(|tools| {
            // A longer list was cut when it was kept.
            tools.len() < crate::draft_context::MAX_KEPT
                && !wanted.is_empty()
                && !tools
                    .iter()
                    .any(|tool| wanted.contains(&tool.name.as_str()))
        });
        if gone.is_some() {
            self.say(
                finding,
                Severity::MayStop,
                match (node.kind, wanted.first()) {
                    (NodeKind::Mcp, Some(tool)) => format!(
                        "The app “{}” had no tool “{tool}” when Orchevia last looked.",
                        server.name
                    ),
                    _ => format!(
                        "The app “{}” had no tool that reads a ticket when Orchevia last looked.",
                        server.name
                    ),
                },
                "Choose the tool again in the step, or check the app in Settings → Apps.",
            );
            return;
        }
        let tool = listed
            .filter(|_| node.kind == NodeKind::Mcp)
            .and_then(|tools| {
                tools
                    .iter()
                    .find(|tool| wanted.contains(&tool.name.as_str()))
            });
        let changed = tool.is_some_and(|tool| self.fields(&finding, node, &server.name, tool));
        if !changed {
            self.fine(finding, format!("The app “{}” is set up.", server.name));
        }
    }

    /// Whether the step and its tool do not fit any more, as far as the app
    /// said when Orchevia last looked.
    fn fields(
        &mut self,
        finding: &Finding,
        node: &Node,
        app: &str,
        tool: &crate::draft_context::KnownTool,
    ) -> bool {
        let given = node.config.mcp_args.clone().unwrap_or_default();
        let name = &tool.name;
        let (lacks, refuses) = (tool.lacks(&given), tool.refuses(&given));
        for field in &lacks {
            self.say(
                Finding {
                    code: "app-field-missing",
                    ..finding.clone()
                },
                Severity::MayStop,
                format!(
                    "The tool “{name}” of the app “{app}” needs the field “{field}”, and the step does not fill it in."
                ),
                "Open the step and fill in this field.",
            );
        }
        for field in &refuses {
            self.say(
                Finding {
                    code: "app-field-unknown",
                    ..finding.clone()
                },
                Severity::MayStop,
                format!(
                    "The tool “{name}” of the app “{app}” does not know the field “{field}” that the step fills in."
                ),
                "Open the step, and remove this field or choose another one.",
            );
        }
        !(lacks.is_empty() && refuses.is_empty())
    }

    fn message(&mut self, here: Here<'_>, node: &Node) {
        if let Some(draft) = &node.config.draft {
            if !draft.account.contains("{{") {
                let finding =
                    self.finding(here, "mailbox-missing", Kind::Mailbox, Place::Mailboxes);
                self.fine(finding, "The mailbox for the draft is connected.");
            }
            return;
        }
        let to = node.config.send_to.as_deref().unwrap_or("").trim();
        if to.is_empty() || to == "inbox" {
            return;
        }
        let Some(service) = crate::notify::service(self.db, to) else {
            return;
        };
        let finding = self.finding(here, "message-service-off", Kind::Message, Place::Alerts);
        let name = service["name"].as_str().unwrap_or("The service");
        if service["enabled"] == false {
            self.say(
                finding,
                Self::fails(here),
                format!("“{name}” gets the message of this step, and it is turned off."),
                "Turn it on under Automations → Alerts, or choose another service in the step.",
            );
        } else if service["lastError"].is_string() {
            self.say(
                Finding {
                    code: "message-service-failed",
                    ..finding
                },
                Severity::MayStop,
                format!("The last alert to “{name}” did not arrive."),
                "Look at it under Automations → Alerts. Orchevia sends no test message by itself.",
            );
        } else {
            self.fine(finding, format!("“{name}” is set up for messages."));
        }
    }

    // -- Whom to ask ----------------------------------------------------------

    /// Only the host counts. A path can hold a name or a secret.
    fn site(&mut self, about: Finding, address: &str) {
        let Some(url) = host_of(address, &HashMap::new()) else {
            return;
        };
        let host = url.host_str().unwrap_or_default().to_string();
        self.contact(host, Ask::Site(url), about);
    }

    fn contact(&mut self, name: String, ask: Ask, about: Finding) {
        let known = self.contacts.iter().any(|known| known.ask == ask);
        if !known && self.contacts.len() < MOST_CONTACTS {
            self.contacts.push(Contact { name, ask, about });
        }
    }
}

/// The start page of an address: its host and port, and nothing else of it.
/// `None` when a step or an event decides where it goes.
fn host_of(address: &str, vars: &HashMap<String, String>) -> Option<reqwest::Url> {
    let filled = crate::prompt::render_prompt_lenient(address.trim(), vars);
    let (scheme, rest) = filled.split_once("://")?;
    let host = rest.split(['/', '?', '#']).next()?;
    if host.contains("{{") || host.contains('@') {
        return None;
    }
    reqwest::Url::parse(&format!("{scheme}://{host}/"))
        .ok()
        .filter(|url| matches!(url.scheme(), "http" | "https") && url.host_str().is_some())
}

/// The values that a workflow gets from the step that runs it, as far as they
/// are the same for every run: what is written there, and its own defaults.
fn given_from_above(workflow: &Workflow, top: &Workflow, tree: &Tree) -> HashMap<String, String> {
    let mut values: HashMap<String, String> = (workflow.inputs.iter())
        .filter_map(|input| Some((input.name.clone(), input.default.clone()?)))
        .collect();
    let mut seen: HashMap<&str, &str> = HashMap::new();
    let steps = std::iter::once(top)
        .chain(tree.values())
        .flat_map(crate::nested::steps)
        .filter(|(_, id)| *id == workflow.id);
    for (name, value) in steps
        .filter_map(|(node, _)| node.config.workflow_inputs.as_ref())
        .flatten()
    {
        let one = seen
            .insert(name, value)
            .is_none_or(|before| before == value);
        if value.contains("{{") || !one {
            values.insert(name.clone(), String::new());
        } else if !value.trim().is_empty() && values.get(name).is_none_or(|v| !v.is_empty()) {
            values.insert(name.clone(), value.clone());
        }
    }
    values
}

/// Rules of Claude Code that let a step change files or start programs.
const FILE_TOOLS: &[&str] = &["Edit", "Write", "MultiEdit", "NotebookEdit"];
const PROGRAM_TOOLS: &[&str] = &["Bash", "PowerShell"];

fn tool_of(rule: &str) -> &str {
    rule.split('(').next().unwrap_or(rule).trim()
}

fn needs(rules: &[String], tools: &[&str]) -> bool {
    rules.iter().any(|rule| tools.contains(&tool_of(rule)))
}

/// Whether a rule allows what another one asks for. Mirrors `ruleCovers` in
/// `src/lib/permissions.ts`.
fn covers(granted: &str, asked: &str) -> bool {
    // Claude Code reads both as every command.
    let granted = if granted == "Bash(*)" {
        "Bash"
    } else {
        granted
    };
    if granted == asked {
        return true;
    }
    let name = tool_of(asked);
    let Some((tool, rest)) = granted.split_once('(') else {
        return granted == name
            || (granted.starts_with("mcp__") && name.starts_with(&format!("{granted}__")));
    };
    let Some((_, wanted)) = asked.split_once('(').filter(|_| tool == name) else {
        return false;
    };
    let rest = rest.strip_suffix(')').unwrap_or(rest);
    let wanted = wanted.strip_suffix(')').unwrap_or(wanted);
    let start = rest.strip_suffix(" *").or_else(|| rest.strip_suffix(":*"));
    start
        .and_then(|start| wanted.strip_prefix(start))
        .is_some_and(|after| after.is_empty() || after.starts_with([' ', ':']))
}

/// What the step asks for and its AI may not do, as far as Orchevia can tell.
/// Codex and other programs have their own settings, which it does not read.
fn not_allowed(profile: &AgentProfile, asked: &[String]) -> Option<String> {
    let name = &profile.name;
    if let Some(connection) = &profile.connection {
        if needs(asked, FILE_TOOLS) && connection.files != crate::direct::FileAccess::Write {
            return Some(format!(
                "This step changes files, and the AI “{name}” may only {}.",
                if connection.files == crate::direct::FileAccess::Read {
                    "read them"
                } else {
                    "write its answer"
                }
            ));
        }
        return needs(asked, PROGRAM_TOOLS)
            .then(|| format!("This step starts programs, and the AI “{name}” cannot do that."));
    }
    if profile.adapter != AdapterKind::Claude || profile.has_full_access() {
        return None;
    }
    let listed = profile.permission_level == crate::agents::PermissionLevel::AllowedTools;
    let missing = asked.iter().any(|rule| {
        !listed || !(profile.allowed_tools.iter()).any(|granted| covers(granted, rule))
    });
    missing.then(|| {
        if needs(asked, FILE_TOOLS) {
            format!("This step changes files, and the AI “{name}” may have to ask you first, which it cannot do in a run.")
        } else {
            format!("This step needs more than the AI “{name}” may do without asking, and it cannot ask in a run.")
        }
    })
}

/// A path as the other pages show it.
fn shown(path: &Path) -> String {
    path.display().to_string()
}

/// Most messages say what is wrong and then what to do.
fn in_two(message: &str, otherwise: &str) -> (String, String) {
    let message = message.trim();
    let ended = |text: &str| {
        let text = text.trim();
        if text.ends_with(['.', '?', '!']) {
            text.to_string()
        } else {
            format!("{text}.")
        }
    };
    match message.trim_end_matches('.').rsplit_once(". ") {
        Some((problem, fix)) => (ended(problem), ended(fix)),
        None => (ended(message), otherwise.to_string()),
    }
}

/// What a code of `validate_workflow`, `missing_for_steps` or `nested` is
/// about, and what to do when its message does not say it.
fn about(code: &str, step: bool) -> (&'static str, Kind, Place, &'static str) {
    const COMPLETE: &str = "Open the step and complete it.";
    match code {
        "agent-role-unresolved" => (
            "ai-not-chosen",
            Kind::Ai,
            Place::Step,
            "Open the step and choose the AI that does it.",
        ),
        "agent-profile-missing" => (
            "ai-missing",
            Kind::Ai,
            Place::Step,
            "Choose another AI in the step.",
        ),
        "agent-session-profile-invalid" => (
            "ai-not-suitable",
            Kind::Ai,
            Place::Step,
            "Choose another AI in the step.",
        ),
        "agent-service-unavailable" => (
            "ai-service-not-ready",
            Kind::Ai,
            Place::Agents,
            "Open the AI in Settings → AI agents.",
        ),
        "agent-cli-unavailable" => (
            "program-missing",
            Kind::Program,
            Place::Agents,
            "Install it and choose Look again in Settings → AI agents.",
        ),
        "second-opinion-missing" => (
            "ai-missing",
            Kind::Ai,
            Place::Step,
            "Choose another AI to check the answer.",
        ),
        "second-opinion-not-suitable" => (
            "ai-not-suitable",
            Kind::Ai,
            Place::Step,
            "Choose another AI to check the answer.",
        ),
        "second-opinion-unavailable" => (
            "ai-service-not-ready",
            Kind::Ai,
            Place::Agents,
            "Look at this AI in Settings → AI agents, or choose another one to check the answer.",
        ),
        "mcp-server-disabled" => (
            "app-off",
            Kind::App,
            Place::Apps,
            "Turn it on in Settings → Apps.",
        ),
        "mcp-server-unavailable" => (
            "app-program-missing",
            Kind::App,
            Place::Apps,
            "Install the program, or set up the app again in Settings → Apps.",
        ),
        "mcp-server-missing" => (
            "app-missing",
            Kind::App,
            Place::Step,
            "Choose another app in the step.",
        ),
        "key-missing" => (
            "key-missing",
            Kind::Key,
            Place::Keys,
            "Add it in Settings under Keys.",
        ),
        "website-missing" => (
            "website-missing",
            Kind::Website,
            Place::Websites,
            "Show the website again in Settings → Websites.",
        ),
        "app-connection-missing" => (
            "app-connection-missing",
            Kind::App,
            Place::Step,
            "Open the step and connect the app there.",
        ),
        "message-service-missing" => (
            "message-service-missing",
            Kind::Message,
            Place::Step,
            "Choose another service in the step.",
        ),
        "reply-mailbox-missing" => (
            "mailbox-missing",
            Kind::Mailbox,
            Place::Mailboxes,
            "Connect the mailbox again in Settings → Apps.",
        ),
        _ if step => ("step-incomplete", Kind::Step, Place::Step, COMPLETE),
        _ => (
            "workflow-incomplete",
            Kind::Step,
            Place::Workflow,
            "Open the workflow and complete it.",
        ),
    }
}

#[cfg(test)]
#[path = "preflight/tests.rs"]
mod tests;
