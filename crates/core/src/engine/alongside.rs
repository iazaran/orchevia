//! Prepares the suggestions of `alongside.rs`: what the person agrees to, one
//! rehearsal for each item, and what it would have sent or changed.

use super::*;
use crate::agents::{AdapterKind, AgentProfile};
use crate::alongside::{
    compare::add_rows, look, new_id, until, ActKind, AlongsideRun, Asked, Glance, Item, ItemState,
    Kept, Observation, Plan, Stage, Suggested, Suggestion, Tell, Terms, Whole, CHANGED,
};
use crate::examples::{Act, Untested};
use crate::rehearsal::Reason;
use crate::schedule::{Watcher, WatcherKind};
use chrono::Utc;
use std::path::Path;

/// Runs that may work at the same time before a suggestion waits.
const PLACES: usize = 2;
/// Tries for one item, when the app was closed in the middle.
const TRIES: u32 = 3;
/// Between two rounds of looking.
const ROUND: Duration = Duration::from_secs(if cfg!(test) { 1 } else { 20 });

/// An act for a comparison with what a person did.
pub(super) struct Beside {
    act: Suggested,
    /// It only tells the person.
    tells: bool,
    /// The table had these rows already.
    known: bool,
}

/// Whether a message goes only to the person: into their Inbox, and to the
/// services that they get their own messages with.
fn tells_the_person(node: &Node) -> bool {
    node.kind == NodeKind::Message
        && node.config.draft.is_none()
        && matches!(
            node.config.send_to.as_deref().unwrap_or("").trim(),
            "" | "inbox"
        )
}

fn kind_of(node: &Node) -> ActKind {
    match node.kind {
        NodeKind::Message if node.config.draft.is_some() => ActKind::Mail,
        NodeKind::Message => ActKind::Message,
        NodeKind::File if crate::file_step::keeps_records(node) => ActKind::Row,
        NodeKind::File => ActKind::File,
        NodeKind::Mcp | NodeKind::Ticket => ActKind::App,
        _ => ActKind::Other,
    }
}

/// What the steps of these workflows can do outside.
fn acts_of<'a>(
    workflows: impl Iterator<Item = &'a Workflow>,
    held: impl Fn(&Node) -> bool,
) -> Vec<ActKind> {
    let (mut kinds, mut tells) = (Vec::new(), false);
    for node in workflows.flat_map(|workflow| &workflow.nodes) {
        if tells_the_person(node) {
            tells = true;
        } else if held(node) && !kinds.contains(&kind_of(node)) {
            kinds.push(kind_of(node));
        }
    }
    match (kinds.is_empty(), tells) {
        (true, true) => vec![ActKind::Message],
        (true, false) => vec![ActKind::Result],
        _ => kinds,
    }
}

/// What [`beside`] found.
#[derive(Default)]
pub(super) struct Found {
    pub beside: Vec<Beside>,
    pub untested: Vec<Untested>,
}

/// One act of a run, with what a comparison needs besides its words.
pub(super) fn beside(
    db: &SqliteDb,
    cancel: &CancellationRegistry,
    task: &TaskInput,
    vars: &HashMap<String, String>,
    row: &StoredNodeResult,
    act: &Act,
) -> Result<Found, EngineError> {
    let node = &task.node;
    let mut found = Found::default();
    if node.kind == NodeKind::Workflow {
        // The acts are those of the runs that it started.
        let progress = crate::nested::progress_of(row);
        for item in progress.into_iter().flat_map(|progress| progress.results) {
            let run = item.run_id.map(|id| db.get_run(&id)).transpose()?.flatten();
            let Some(run) = run else { continue };
            let seen = trial::look(db, cancel, &run)?;
            found.beside.extend(seen.beside);
            found.untested.extend(seen.outcome.untested);
        }
        return Ok(found);
    }
    let mut one = Suggested {
        kind: kind_of(node),
        node_id: act.node_id.clone(),
        step: act.step.clone(),
        what: act.what.clone(),
        text: act.text.clone(),
        place: String::new(),
        adds: false,
        example: None,
    };
    let refused = |why: String| Untested {
        node_id: act.node_id.clone(),
        step: act.step.clone(),
        why,
    };
    match one.kind {
        ActKind::Row => {
            let rows = match steps::record_rows(db, task, vars) {
                Ok(rows) => rows,
                Err(problem) => {
                    found.untested.push(refused(problem));
                    return Ok(found);
                }
            };
            one.place = crate::paths::with_slashes(&rows.path);
            one.example = Some(act.clone());
            for (lines, known) in [(&rows.rows, false), (&rows.there, true)] {
                if lines.is_empty() {
                    continue;
                }
                found.beside.push(Beside {
                    act: Suggested {
                        what: add_rows(lines.len(), &one.place),
                        text: format!("{}\n{}", rows.head, lines.join("\n")),
                        ..one.clone()
                    },
                    tells: false,
                    known,
                });
            }
            return Ok(found);
        }
        ActKind::File => match steps::file_change(db, task, vars) {
            Ok(change) => {
                one.place = crate::paths::with_slashes(&change.path);
                let action = node.config.file.as_ref().map(|work| work.action);
                one.adds = action == Some(crate::file_step::FileAction::Add);
            }
            Err(problem) => {
                found.untested.push(refused(problem));
                return Ok(found);
            }
        },
        _ => {}
    }
    found.beside.push(Beside {
        act: one,
        tells: tells_the_person(node),
        known: false,
    });
    Ok(found)
}

/// Where the text of an AI goes: the name of the AI, who gets it, and whether
/// it stays on this computer.
fn asked(step: String, profile: &AgentProfile) -> Asked {
    let (mut service, mut place, mut here) = (
        profile.adapter.display_name().to_string(),
        match profile.adapter {
            AdapterKind::Claude => "Anthropic".to_string(),
            AdapterKind::Codex => "OpenAI".to_string(),
            _ => String::new(),
        },
        false,
    );
    if let Some(connection) = &profile.connection {
        if let Some(known) = crate::direct::service(&connection.service) {
            service.clone_from(&known.name);
        }
        let url = (connection.base().ok()).and_then(|base| reqwest::Url::parse(&base).ok());
        if let Some(url) = url {
            here = crate::web_request::is_this_computer(&url) && !connection.is_elsewhere();
            place = url.host_str().unwrap_or_default().to_string();
        }
    }
    Asked {
        step,
        profile: profile.name.clone(),
        service,
        place,
        here,
    }
}

/// The workflow with everything that decides what its suggestions are.
fn digest_of(db: &SqliteDb, workflow: &Workflow) -> Result<String, EngineError> {
    let below = crate::nested::below(db, workflow);
    let all = || std::iter::once(workflow).chain(below.values());
    let mut rights = crate::standing::rights(db, all())?;
    // Who gets a message does not matter, because none is sent.
    rights.retain(|name, _| name.starts_with("ai ") || name.starts_with("app "));
    let plain: Vec<_> = all().map(crate::standing::plain).collect();
    // Also when the choice for all workflows changes. Less strict needs a yes.
    let privacy = crate::private_mode::of(db, workflow);
    Ok(crate::standing::digest(&serde_json::json!([
        plain, rights, privacy
    ])))
}

fn with_words(words: Option<&str>) -> String {
    let words = words.map(str::trim).filter(|words| !words.is_empty());
    words.map_or_else(String::new, |words| format!(" that mention “{words}”"))
}

fn inside(path: &str, folder: &str) -> bool {
    let real =
        |path: &str| crate::paths::real(path).unwrap_or_else(|_| Path::new(path).to_path_buf());
    let (path, folder) = (real(path), real(folder));
    path.starts_with(folder)
}

/// The places that are read, for the person, and what is wrong with them.
fn places(db: &SqliteDb, plan: &Plan, workflow: &Workflow) -> (Vec<String>, Vec<String>) {
    let (mut reads, mut problems) = (Vec::new(), Vec::new());
    let consumes = |input| crate::scheduler::workflow_consumes_input(workflow, input);
    let mailbox = (plan.watcher.as_ref()).and_then(|watcher| watcher.mailbox.as_ref());
    let account = mailbox.map_or_else(String::new, |mailbox| match mailbox.is_outlook() {
        true => crate::outlook::account_name(db, &mailbox.account).unwrap_or_default(),
        false => mailbox.user.clone(),
    });
    if let Some(watcher) = &plan.watcher {
        let folder = &watcher.repo_dir;
        let pattern = watcher
            .pattern
            .as_deref()
            .map(str::trim)
            .filter(|one| !one.is_empty());
        let named = pattern.map_or_else(String::new, |one| format!(" with a name like {one}"));
        match watcher.kind {
            WatcherKind::FolderChanged if crate::lookout::names_only(workflow) => {
                reads.push(format!("The names of new and changed files{named} in the folder {folder}."));
            }
            WatcherKind::FolderChanged => {
                reads.push(format!("New and changed files{named} in the folder {folder}."));
            }
            WatcherKind::NewEntry => reads.push(format!(
                "New entries{} of {}.",
                with_words(watcher.words.as_deref()),
                watcher.address.as_deref().unwrap_or_default()
            )),
            WatcherKind::NewMail => {
                let folder = mailbox.map_or("", |one| match one.folder_name.as_str() {
                    "" => one.folder.as_str(),
                    name => name,
                });
                let folder = if folder.is_empty() { "Inbox" } else { folder };
                let files = if consumes("mailFiles") { ", with their attached files" } else { "" };
                reads.push(format!(
                    "New mails{} in the folder “{folder}” of {account}{files}. They stay unread.",
                    with_words(watcher.words.as_deref())
                ));
            }
            _ => problems.push("Orchevia can work alongside you with new files, new mails and new entries of a site. Choose one of them.".into()),
        }
    }
    if plan.paste.is_some() {
        reads.push("The texts that you paste for it.".into());
    }
    if let Some(sent) = &plan.compare.sent {
        match mailbox {
            None => problems.push("The folder with your sent mails can only be read together with new mails of the same mailbox.".into()),
            Some(mailbox) => {
                let name = match (sent.name.trim(), sent.folder.trim()) {
                    ("", "") => "Sent",
                    ("", folder) => folder,
                    (name, _) => name,
                };
                reads.push(format!(
                    "Of the mails in your folder “{name}” of {account}: whom each new one answers. The text only when it answers one of the mails above."
                ));
                if !mailbox.is_outlook() && sent.folder.trim().is_empty() {
                    problems.push("Enter the name of the folder with your sent mails, such as “Sent”.".into());
                }
                if mailbox.is_outlook()
                    && !sent.folder.trim().is_empty()
                    && !crate::outlook::is_id(sent.folder.trim())
                {
                    problems.push("Choose the folder with your sent mails again.".into());
                }
                if !sent.folder.trim().is_empty() && sent.folder.trim() == mailbox.folder {
                    problems.push("New mails and your sent mails have to be in two folders.".into());
                }
            }
        }
    }
    let watched = (plan.watcher.as_ref())
        .filter(|watcher| watcher.kind == WatcherKind::FolderChanged)
        .map(|watcher| watcher.repo_dir.as_str());
    if let Some(folder) = &plan.compare.folder {
        reads.push(format!(
            "New and changed files in the folder {folder}, to see what you made yourself."
        ));
        if !Path::new(folder).is_absolute() || !crate::paths::is_folder(folder) {
            problems.push(format!(
                "The folder {folder} is not there. Choose the folder with your results again."
            ));
        } else if watched.is_some_and(|one| inside(folder, one) || inside(one, folder)) {
            problems.push("The folder with your results and the folder with new files have to be apart. Otherwise your results would look like new work.".into());
        }
    }
    if let Some(table) = &plan.compare.table {
        reads.push(format!(
            "New rows in the table {table}, to see what you added yourself."
        ));
        let path = Path::new(table);
        if !path.is_absolute() || crate::record_table::sign_of(path).is_none() {
            problems.push("Choose a table that is a .csv or .tsv file.".into());
        } else if let Some(problem) = crate::record_table::seen_from_outside(path) {
            // Its content is private too, and nobody said yes yet.
            problems.push(problem);
        } else if let Some(folder) = path.parent().filter(|_| watched.is_some()) {
            if watched.is_some_and(|one| inside(&folder.to_string_lossy(), one)) {
                problems.push("The table is in the folder with new files. Otherwise every row of yours would look like new work. Choose a table elsewhere.".into());
            }
        }
    }
    (reads, problems)
}

/// Another way in which this workflow already works by itself.
pub(crate) fn repeats(db: &SqliteDb, workflow_id: &str) -> Result<Option<String>, EngineError> {
    let watchers = db.list_watchers()?;
    let watcher = (watchers.into_iter())
        .find(|one| one.enabled && one.workflow_id == workflow_id)
        .map(|one| one.name);
    let schedules = || -> Result<Option<String>, EngineError> {
        let all = db.list_schedules()?;
        Ok((all.into_iter())
            .find(|one| one.enabled && one.workflow_id == workflow_id)
            .map(|one| one.name))
    };
    match watcher {
        Some(name) => Ok(Some(name)),
        None => schedules(),
    }
}

fn problem(error: DbError) -> EngineError {
    match error {
        DbError::Refused(text) => EngineError::Validation(text),
        other => other.into(),
    }
}

impl Engine {
    /// What the person agrees to. It reads their settings, and none of the
    /// places that it names except whether they are there.
    pub fn alongside_terms(&self, plan: Plan) -> Result<Terms, EngineError> {
        Ok(self.terms(plan)?.0)
    }

    fn terms(&self, mut plan: Plan) -> Result<(Terms, Workflow, Vec<ActKind>), EngineError> {
        let db = &self.db;
        plan.normalize();
        let stored = db.get_workflow(&plan.workflow_id)?;
        let workflow = stored.map(|stored| stored.definition).ok_or_else(|| {
            EngineError::Validation(
                "Save this workflow first. Then it can work alongside you.".into(),
            )
        })?;
        let below = crate::nested::below(db, &workflow);
        let (reads, mut problems) = places(db, &plan, &workflow);
        if db.workflow_file_path(&workflow.id)?.is_some() {
            problems.push(
                "This workflow is a file that was run without importing it. Import it first."
                    .into(),
            );
        }
        if crate::motif::enabled(&workflow) {
            problems.push(
                "A workflow that works in rounds on its own cannot work alongside you.".into(),
            );
        }
        if let Some(name) = repeats(db, &workflow.id)? {
            problems.push(format!(
                "This workflow already starts by itself with “{name}”. Pause that first, or it does the work for real."
            ));
        }
        problems.extend(self.input_problems(&plan, &workflow));
        let profile = |id: &str| db.get_effective_agent_profile(id).ok().flatten();
        let (mut asks, mut steps) = (Vec::new(), Vec::new());
        let (mut marked, mut held, mut asks_person) = (Vec::new(), Vec::new(), false);
        let mut held_ids: HashSet<(String, String)> = HashSet::new();
        for one in std::iter::once(&workflow).chain(below.values()) {
            let plan = crate::rehearsal::plan(one, profile);
            for node in &one.nodes {
                let name = sending::step_name(node);
                if let Some(missing) = crate::unfinished::missing(node) {
                    problems.push(format!("The step “{name}” is not finished: {missing}"));
                }
                let reason = plan.get(&node.id);
                asks_person |= reason == Some(&Reason::Asks);
                match (reason, node.kind) {
                    (Some(Reason::Program), _) => {
                        let id = node.config.agent_profile_id.as_deref().unwrap_or("");
                        let ai = profile(id).map_or_else(String::new, |one| one.name);
                        problems.push(format!(
                            "The step “{name}” asks {ai}, and Orchevia cannot hold that program to reading. Choose Claude Code, Codex or an AI service for it."
                        ));
                    }
                    (Some(Reason::Sends | Reason::Changes | Reason::App), _) => {
                        held_ids.insert((one.id.clone(), node.id.clone()));
                        held.push(name);
                    }
                    (Some(_), _) => {}
                    (None, NodeKind::Agent) => {
                        let id = node.config.agent_profile_id.as_deref().unwrap_or("");
                        let by = crate::second_opinion::on(node);
                        let first = profile(id);
                        let second = first.as_ref().and_then(crate::no_answer::chosen);
                        let ids = std::iter::once(id)
                            .chain(second)
                            .chain(by.iter().flat_map(|one| one.by.iter().map(String::as_str)));
                        asks.extend(
                            ids.filter_map(profile)
                                .map(|profile| asked(name.clone(), &profile)),
                        );
                    }
                    (
                        None,
                        NodeKind::File
                        | NodeKind::Http
                        | NodeKind::Command
                        | NodeKind::Git
                        | NodeKind::GitHub
                        | NodeKind::Ticket
                        | NodeKind::Mcp,
                    ) => {
                        let mut bare = node.clone();
                        bare.config.only_reads = None;
                        let trusted = node.config.only_reads == Some(true)
                            && crate::rehearsal::shown(&bare, None).is_some();
                        if trusted {
                            marked.push(name.clone());
                        }
                        steps.push(name);
                    }
                    (None, _) => {}
                }
            }
        }
        let own = |node: &Node| {
            let mut all = std::iter::once(&workflow).chain(below.values());
            all.any(|one| {
                let same = one.nodes.iter().any(|other| std::ptr::eq(other, node));
                same && held_ids.contains(&(one.id.clone(), node.id.clone()))
            })
        };
        let acts = acts_of(std::iter::once(&workflow).chain(below.values()), own);
        let mut notes = Vec::new();
        let privacy = self.privacy_of(&workflow, None);
        if privacy.may_leave != crate::private_mode::MayLeave::Everything {
            notes.push(format!(
                "“{}” counts here too, as in every run of this workflow.",
                privacy.name()
            ));
        }
        if asks_person {
            notes.push("The steps that ask for your approval do not ask now. A suggestion goes on as if you had said yes.".to_string());
        }
        if plan.compare.is_empty() {
            notes.push("You named no place where your own work can be seen, so you tell it for each item what you did.".to_string());
        } else if !acts.iter().all(|kind| plan.compare.sees(*kind)) {
            notes.push("A part of your own work cannot be seen in the places that you named, so it asks you about some items.".to_string());
        }
        if problems.is_empty() {
            let inputs = self.sample_inputs(&plan, &workflow);
            let options = RunOptions {
                rehearsal: true,
                ..RunOptions::default()
            };
            match self.check_start(&workflow, &inputs, &options, &privacy, false, None) {
                Ok(_) => {}
                Err(EngineError::Validation(text)) => problems.push(text),
                Err(error) => problems.push(error.to_string()),
            }
        }
        let mut told = HashSet::new();
        problems.retain(|problem| told.insert(problem.clone()));
        let digest = digest_of(db, &workflow)?;
        let before = db.observation_of(&workflow.id)?;
        let mark = before.as_ref().map(Observation::mark);
        let fingerprint = crate::standing::digest(&serde_json::json!([plan, digest, mark]));
        let before = before.map(|one| db.glance_of(&one.id)).transpose();
        let terms = Terms {
            workflow_name: workflow.name.clone(),
            plan,
            reads,
            asks,
            steps,
            marked,
            held,
            problems,
            notes,
            before: before.map_err(problem)?,
            fingerprint,
        };
        Ok((terms, workflow, acts))
    }

    /// The same checks as for an automation, without saving one.
    fn input_problems(&self, plan: &Plan, workflow: &Workflow) -> Vec<String> {
        let mut problems = Vec::new();
        if let Some(watcher) = &plan.watcher {
            problems.extend(watcher.validate());
            // Nothing that the workflows below can do is done here, so there is
            // nothing to approve. An automation asks for that itself.
            let below = crate::nested::below(&self.db, workflow);
            let profiles = self.db.list_effective_agent_profiles().unwrap_or_default();
            let risks = crate::trust::nested_risks(&below, &profiles);
            let only_shown = Watcher {
                approved_risks: risks.into_iter().collect(),
                ..watcher.clone()
            };
            let checked =
                crate::scheduler::validate_watcher_definition(&self.db, workflow, &only_shown)
                    .and_then(|()| {
                        crate::scheduler::watcher_inputs(workflow, watcher, None).map(|_| ())
                    });
            problems.extend(checked.err());
        }
        match (&plan.paste, &plan.watcher) {
            (Some(name), _) if !workflow.inputs.iter().any(|input| input.name == *name) => {
                problems.push("Choose the input that a pasted text goes into.".into());
            }
            (None, None) => problems.push(
                "Choose where new things come from, or the input for the texts that you paste."
                    .into(),
            ),
            _ => {}
        }
        problems
    }

    /// Values for a check: what an item brings is not known yet.
    fn sample_inputs(&self, plan: &Plan, workflow: &Workflow) -> HashMap<String, String> {
        let mut inputs = plan.inputs.clone();
        if let Some(watcher) = &plan.watcher {
            let known = crate::scheduler::watcher_inputs(workflow, watcher, None);
            inputs.extend(known.unwrap_or_default());
            for name in crate::scheduler::brought_by_event(workflow, watcher) {
                inputs.insert((*name).to_string(), "sample".into());
            }
            // It names no automation, because there is none.
            inputs.remove("automationKind");
            inputs.remove("automationId");
        }
        if let Some(name) = &plan.paste {
            inputs
                .entry(name.clone())
                .or_insert_with(|| "sample".into());
        }
        inputs
    }

    /// Begin, or go on, after the person said yes to exactly these terms.
    /// `keep`: the items of before stay. Otherwise they are deleted.
    pub async fn start_alongside(
        &self,
        plan: Plan,
        fingerprint: &str,
        keep: bool,
    ) -> Result<Glance, EngineError> {
        let refuse = |text: &str| EngineError::Validation(text.to_string());
        let place = format!("alongside of {}", plan.workflow_id);
        let _turn = crate::lookout::hold(&self.db, &place).await;
        let (terms, workflow, acts) = self.terms(plan)?;
        if terms.fingerprint != fingerprint {
            return Err(refuse(CHANGED));
        }
        if !terms.problems.is_empty() {
            return Err(EngineError::Validation(terms.problems.join("\n")));
        }
        let plan = terms.plan;
        let digest = digest_of(&self.db, &workflow)?;
        let before = self.db.observation_of(&workflow.id)?;
        let now = Utc::now();
        let goes_on = before.as_ref().filter(|_| keep);
        // Another comparison has another id, also in the place of this one: a
        // form that is still open somewhere is about the one that it showed.
        let id = goes_on.map_or_else(|| new_id("alongside"), |one| one.id.clone());
        let looks = before.as_ref().map_or(&id, |one| &one.id);
        let _look = crate::lookout::hold(&self.db, &format!("alongside {looks}")).await;
        let mut whole = Whole {
            seen: Observation {
                id: id.clone(),
                workflow_id: workflow.id.clone(),
                until: until(&plan, now),
                version: 1,
                digest: digest.clone(),
                acts: acts.clone(),
                takes: Some(plan.takes(&workflow)),
                stage: Stage::Running,
                started_at: now,
                ended_at: None,
                trouble: None,
                gaps: Vec::new(),
                attempts: 0,
                cost_usd: 0.0,
                unknown_cost: 0,
                looked_at: None,
                compared_at: None,
                loose: Vec::new(),
                left_out: Vec::new(),
                told_at: None,
                told: None,
                ended_why: String::new(),
                turned_on: None,
                plan: plan.clone(),
            },
            memory: look::Memory::default(),
            items: Vec::new(),
            fresh: Vec::new(),
        };
        // What came while nobody watched belongs to no yes.
        let same_places = goes_on.is_some_and(|before| {
            before.stage.is_open()
                && before.plan.compare == plan.compare
                && same_place(before.plan.watcher.as_ref(), plan.watcher.as_ref())
        });
        if !same_places {
            look::begin(&self.db, &mut whole, &workflow)
                .await
                .map_err(EngineError::Validation)?;
        }
        if goes_on.is_none() {
            let added = (self.db).add_observation(&whole.seen, &whole.memory, before.as_ref());
            if added.is_err() {
                look::delete_files(&self.db, &id);
            }
            added.map_err(problem)?;
            if let Some(before) = &before {
                self.clean_up_after(&before.id)?;
            }
            return self.db.glance_of(&id).map_err(problem);
        }
        self.take_finished(&id)?;
        let done = self.db.change_observation(&id, |now_there| {
            let old = &mut now_there.seen;
            let changed = old.digest != digest;
            if changed {
                old.version += 1;
            }
            let fresh = whole.seen;
            old.plan = fresh.plan;
            old.digest = fresh.digest;
            old.acts = fresh.acts;
            old.takes = fresh.takes;
            old.until = fresh.until;
            old.stage = Stage::Running;
            old.ended_at = None;
            old.ended_why = String::new();
            old.told = None;
            old.trouble = None;
            old.turned_on = None;
            (old.attempts, old.cost_usd, old.unknown_cost) = (0, 0.0, 0);
            if !same_places {
                old.looked_at = fresh.looked_at;
                now_there.memory = whole.memory;
            }
            let version = old.version;
            for item in &mut now_there.items {
                // It gets its turn with the workflow as it is now. One that is
                // being prepared belongs to the workflow of before.
                if item.state == ItemState::Waiting {
                    item.version = version;
                }
            }
            Ok(())
        });
        done.map_err(problem)?;
        self.db.glance_of(&id).map_err(problem)
    }

    /// Stop, with what is compared already.
    pub fn stop_alongside(&self, id: &str) -> Result<Glance, EngineError> {
        self.take_finished(id)?;
        let glance = self.db.stop_alongside(id).map_err(problem)?;
        self.cancel_suggestions(id)?;
        Ok(glance)
    }

    /// Delete the suggestions, the texts and the observation itself.
    pub fn discard_alongside(&self, id: &str) -> Result<bool, EngineError> {
        let gone = self.db.forget_observation(id)?;
        self.clean_up_after(id)?;
        Ok(gone)
    }

    /// The runs and the files of a comparison that is gone.
    fn clean_up_after(&self, id: &str) -> Result<(), EngineError> {
        let ended = self.cancel_suggestions(id);
        look::delete_files(&self.db, id);
        ended
    }

    /// Delete workflows with their runs and with what was compared beside the
    /// person: all of them, or nothing at all when an open run needs one. A
    /// suggestion that is prepared at this moment does not keep them.
    pub async fn delete_workflows(&self, ids: &[String]) -> Result<bool, EngineError> {
        self.delete_workflows_with(ids, |_| Ok(())).await
    }

    /// The same, in one change with what `also` does. Nothing ends and no file
    /// goes before all of it is done, so a refusal leaves everything as it was.
    pub(crate) async fn delete_workflows_with(
        &self,
        ids: &[String],
        also: impl FnOnce(&rusqlite::Transaction<'_>) -> Result<(), DbError> + Send + 'static,
    ) -> Result<bool, EngineError> {
        let mut seen = self.db.observations()?;
        seen.retain(|one| ids.contains(&one.workflow_id));
        let (db, all) = (Arc::clone(&self.db), ids.to_vec());
        let deleted = tokio::task::spawn_blocking(move || {
            let of_one = |id: &String| crate::worktree::of_workflow(&db, id);
            let folders: Vec<_> = all.iter().flat_map(of_one).collect();
            let ids: Vec<&str> = all.iter().map(String::as_str).collect();
            Ok::<_, DbError>((db.delete_workflows(&ids, also)?, folders))
        });
        let failed = |e: tokio::task::JoinError| EngineError::Validation(e.to_string());
        let (deleted, folders) = deleted.await.map_err(failed)??;
        self.end_suggestions(&deleted.suggestions).await;
        for one in &seen {
            look::delete_files(&self.db, &one.id);
        }
        if !folders.is_empty() {
            let db = Arc::clone(&self.db);
            // What their runs left on disk goes only when Git has it.
            let cleaned = tokio::task::spawn_blocking(move || {
                crate::worktree::release_left(&db, &folders);
            });
            cleaned.await.map_err(failed)?;
        }
        Ok(deleted.any)
    }

    /// End these suggestions, and wait until nothing works for them any more.
    async fn end_suggestions(&self, runs: &[String]) {
        if runs.is_empty() {
            return;
        }
        let turn = crate::lookout::hold(&self.db, "alongside work");
        tokio::pin!(turn);
        for _ in 0..100 {
            for run in runs {
                let _ = self.cancel_run(run);
            }
            tokio::select! {
                _ = &mut turn => return,
                () = tokio::time::sleep(Duration::from_millis(100)) => {}
            }
        }
    }

    fn cancel_suggestions(&self, id: &str) -> Result<(), EngineError> {
        for run in self.db.trial_runs(id)? {
            self.cancel_run(&run)?;
            // One that works still ends first, and is deleted then.
            let _ = self.db.delete_run(&run);
        }
        Ok(())
    }

    /// Whether the workflow is still the one that the person said yes to.
    fn compare_versions(&self, seen: &Observation) -> Result<Option<Workflow>, EngineError> {
        let Some(stored) = self.db.get_workflow(&seen.workflow_id)? else {
            return Ok(None);
        };
        let same = digest_of(&self.db, &stored.definition)? == seen.digest;
        let wanted = match (seen.stage, same) {
            (Stage::Running, false) => Some(Stage::Changed),
            (Stage::Changed, true) => Some(Stage::Running),
            _ => None,
        };
        if let Some(stage) = wanted {
            let from = seen.stage;
            self.db.change_observation(&seen.id, |whole| {
                if whole.seen.stage == from {
                    whole.seen.stage = stage;
                }
                Ok(())
            })?;
        }
        Ok(same.then_some(stored.definition))
    }

    /// Look at everything that is due, end what is over, and say so once.
    /// `true`: there is something to work on.
    pub async fn look_alongside(&self) -> Result<bool, EngineError> {
        let mut new = false;
        for seen in self.db.observations()? {
            if seen.stage.is_open() {
                self.take_finished(&seen.id)?;
                if let Some(name) = repeats(&self.db, &seen.workflow_id)? {
                    // What it does for real would look like the person's work.
                    self.db.change_observation(&seen.id, |whole| {
                        whole.stop(Utc::now());
                        whole.seen.ended_why = format!(
                            "The workflow now starts by itself with “{name}”, so there is nothing to compare any more."
                        );
                        Ok(())
                    })?;
                    self.cancel_suggestions(&seen.id)?;
                    continue;
                }
                self.compare_versions(&seen)?;
                match look::look(&self.db, &seen.id, Utc::now()).await {
                    Ok(found) => new |= found,
                    Err(problem) => eprintln!("[alongside] {problem}"),
                }
                self.db.change_observation(&seen.id, |whole| {
                    whole.tick(Utc::now());
                    Ok(())
                })?;
            }
            self.tell_alongside(&seen.id)?;
        }
        Ok(new)
    }

    /// One calm line in the Inbox, when the person wants it. Nothing pops up.
    fn tell_alongside(&self, id: &str) -> Result<(), EngineError> {
        let now = Utc::now();
        let Ok(glance) = self.db.glance_of(id) else {
            return Ok(());
        };
        let seen = &glance.observation;
        if seen.plan.tell == Tell::Never || seen.stage == Stage::Stopped {
            return Ok(());
        }
        let new_stage = seen.told != Some(seen.stage);
        let since = seen.told_at.unwrap_or(seen.started_at);
        let daily = seen.plan.tell == Tell::Daily && now - since >= chrono::Duration::hours(24);
        let line = match seen.stage {
            Stage::Done if new_stage => "The comparison is ready.",
            Stage::Limit if new_stage => {
                "The limit that you set is used up, so no more suggestions are prepared."
            }
            Stage::Changed if new_stage => {
                "The workflow is another one now. Say whether it goes on."
            }
            Stage::Running | Stage::Comparing if daily => "It still works alongside you.",
            _ => return Ok(()),
        };
        let counts = &glance.counts;
        if daily && !new_stage && counts.items == 0 {
            return Ok(());
        }
        let title = format!("Alongside you: {}", glance.workflow_name);
        let body = format!("{line} {}", sentence(counts));
        let stage = seen.stage;
        let noted = self.db.change_observation(id, |whole| {
            let first = whole.seen.stage == stage;
            if first {
                whole.seen.told_at = Some(now);
                whole.seen.told = Some(stage);
            }
            Ok(first)
        })?;
        if noted == Some(true) {
            self.db
                .push_notification("alongside", &title, &body, None)?;
        }
        Ok(())
    }

    /// Prepare one suggestion. `false`: there is nothing to do now.
    pub async fn suggest_next(&self) -> Result<bool, EngineError> {
        // One after another, so that they never crowd out the person's runs.
        let _turn = crate::lookout::hold(&self.db, "alongside work").await;
        self.settle_suggestions()?;
        for seen in self.db.observations()? {
            if seen.stage != Stage::Running {
                continue;
            }
            let items = self.db.alongside_items(&seen.id)?;
            let open = |item: &&Item| item.state == ItemState::Waiting;
            let Some(item) = items.iter().find(open) else {
                continue;
            };
            let active = self.db.list_active_runs()?;
            let busy = active.iter().filter(|run| run.execution.nested.is_none());
            if busy.count() >= PLACES
                || crate::budget::holds(&self.db, &seen.workflow_id, Utc::now())
            {
                return Ok(false);
            }
            let Some(workflow) = self.compare_versions(&seen)? else {
                continue;
            };
            if seen.used_up() {
                self.db.change_observation(&seen.id, |whole| {
                    whole.tick(Utc::now());
                    Ok(())
                })?;
                continue;
            }
            return self.suggest(&seen, &workflow, item).await;
        }
        Ok(false)
    }

    async fn suggest(
        &self,
        seen: &Observation,
        workflow: &Workflow,
        item: &Item,
    ) -> Result<bool, EngineError> {
        let run_id = format!("run-alongside-{}", uuid::Uuid::new_v4().simple());
        let begun = self.change_item(&seen.id, &item.id, |one| {
            if one.tries >= TRIES {
                one.state = ItemState::Failed;
                one.run_id = None;
                one.problem = "It could not be prepared, also not after three tries.".into();
                return false;
            }
            one.tries += 1;
            one.state = ItemState::Working;
            one.run_id = Some(run_id.clone());
            true
        })?;
        if begun != Some(true) {
            return Ok(true);
        }
        let saved = workflow.limits.as_ref();
        let own = saved.and_then(|limits| limits.max_agent_attempts);
        let own_usd = saved.and_then(|limits| limits.spend_limit_usd);
        let least = |a: Option<f64>, b: Option<f64>| match (a, b) {
            (Some(a), Some(b)) => Some(a.min(b)),
            (one, other) => one.or(other),
        };
        let options = RunOptions {
            rehearsal: true,
            max_agent_attempts: Some(own.map_or(seen.left(), |own| own.min(seen.left()))),
            spend_limit_usd: least(own_usd, seen.left_usd()),
            ..RunOptions::default()
        };
        let mark = AlongsideRun {
            observation_id: seen.id.clone(),
            item_id: item.id.clone(),
        };
        let inputs: HashMap<String, String> = item.inputs.clone().into_iter().collect();
        let start = Start {
            alongside: Some(&mark),
            ..Start::default()
        };
        match self.start(workflow, &run_id, &inputs, &options, start) {
            Ok(()) => {}
            Err(EngineError::Updating | EngineError::StartsBusy) => {
                self.change_item(&seen.id, &item.id, |one| {
                    one.state = ItemState::Waiting;
                    one.run_id = None;
                    one.tries = one.tries.saturating_sub(1);
                })?;
                return Ok(false);
            }
            Err(error) => {
                self.change_item(&seen.id, &item.id, |one| {
                    one.state = ItemState::Failed;
                    one.run_id = None;
                    one.problem = error.to_string();
                })?;
                return Ok(true);
            }
        }
        self.execute_nested(workflow.clone(), run_id.clone()).await;
        self.harvest(&seen.id, &item.id, &run_id)?;
        // Nothing of it stays, except what it cost this month.
        self.cancel_run(&run_id)?;
        self.db.delete_run(&run_id)?;
        Ok(true)
    }

    /// Runs that were left when the app was closed. Nobody prepares anything at
    /// this moment, so each of them is over: what it asked counts for the limit,
    /// and what it found is kept and not asked again.
    fn settle_suggestions(&self) -> Result<(), EngineError> {
        let all = self.db.observations()?;
        if all.is_empty() {
            return Ok(());
        }
        for seen in all {
            for item in self.db.alongside_items(&seen.id)? {
                let Some(run) = &item.run_id else { continue };
                let status = self.db.get_run(run)?.map(|run| run.status);
                if matches!(status, Some(RunStatus::Running | RunStatus::Pending)) {
                    // Its process still ends. Look again in a moment.
                    self.cancel_run(run)?;
                    continue;
                }
                self.harvest(&seen.id, &item.id, run)?;
                if status.is_some() {
                    self.cancel_run(run)?;
                    self.db.delete_run(run)?;
                }
            }
        }
        self.delete_left_runs()
    }

    /// Keep what a run found that came to its end, before anything ends or is
    /// deleted here: its suggestion was paid for. Right at any moment, also when
    /// somebody else does the same.
    fn take_finished(&self, id: &str) -> Result<(), EngineError> {
        for item in self.db.alongside_items(id)? {
            let Some(run) = &item.run_id else { continue };
            let status = self.db.run_status(run)?;
            if matches!(status, Some(RunStatus::Succeeded | RunStatus::Failed)) {
                self.harvest(id, &item.id, run)?;
            }
        }
        Ok(())
    }

    fn change_item<T>(
        &self,
        id: &str,
        item_id: &str,
        change: impl FnOnce(&mut Item) -> T,
    ) -> Result<Option<T>, EngineError> {
        let done = self.db.change_observation(id, |whole| {
            Ok((whole.items.iter_mut())
                .find(|item| item.id == item_id)
                .map(change))
        });
        Ok(done?.flatten())
    }

    /// Keep what the run would have done, and what it cost.
    fn harvest(&self, id: &str, item_id: &str, run_id: &str) -> Result<(), EngineError> {
        let Some(run) = self.db.get_run(run_id)? else {
            self.change_item(id, item_id, |one| {
                if one.run_id.as_deref() == Some(run_id) {
                    one.run_id = None;
                    one.state = ItemState::Waiting;
                }
            })?;
            return Ok(());
        };
        let cut_short = SqliteDb::was_cut_short(&self.db.list_node_results(run_id)?);
        let (attempts, cost, unknown) = self.spent_on(run_id)?;
        let limit = run.execution.spend_pause.is_some() || run.execution.usage_pause.is_some();
        let result = match run.status {
            // A stop by the person, or the end of the app.
            RunStatus::Cancelled => None,
            _ if cut_short => None,
            RunStatus::Paused if limit => Some(Err(
                "It reached the limit that this workflow has for one run.".to_string(),
            )),
            RunStatus::Paused => Some(Err(
                "It stopped to ask you something, so there is no suggestion. The questions of an AI step can be turned off in the step.".to_string(),
            )),
            _ => match trial::look(&self.db, &self.cancel, &run) {
                Ok(found) if found.outcome.problem.is_empty() => Some(Ok(found)),
                Ok(found) => Some(Err(found.outcome.problem)),
                Err(error) => Some(Err(error.to_string())),
            },
        };
        let now = Utc::now();
        let kept = match &result {
            Some(Ok(found)) => Some(Kept {
                answers: found.answers.clone(),
                memory: run.execution.memory.clone(),
                language: run.execution.language.clone(),
            }),
            _ => None,
        };
        let there = self.db.change_observation(id, |whole| {
            let other = |one: &Item| one.id == item_id && one.run_id.as_deref() != Some(run_id);
            if whole.items.iter().any(other) {
                // It is counted and kept already.
                return Ok(false);
            }
            whole.seen.attempts += attempts;
            whole.seen.cost_usd += cost;
            whole.seen.unknown_cost += unknown;
            let used_up = whole.seen.used_up();
            let (acts, version) = (whole.seen.acts.clone(), whole.seen.version);
            let Some(one) = whole.items.iter_mut().find(|one| one.id == item_id) else {
                return Ok(false);
            };
            one.run_id = None;
            match result {
                // It has its turn again once the person allows more.
                Some(Err(_)) if limit && used_up => {
                    one.state = ItemState::Waiting;
                    one.tries = 0;
                }
                None => one.state = ItemState::Waiting,
                Some(Err(why)) => {
                    one.state = ItemState::Failed;
                    one.problem = why;
                }
                Some(Ok(found)) => {
                    one.state = ItemState::Ready;
                    one.suggestion = Some(suggestion(found, &acts, now));
                    one.settle();
                }
            }
            if one.state == ItemState::Waiting {
                one.version = version;
            }
            whole.sort_loose();
            whole.tick(now);
            Ok(true)
        })?;
        if let (Some(true), Some(kept)) = (there, kept) {
            self.db.keep_for_example(item_id, &kept)?;
        }
        Ok(())
    }

    /// The questions to an AI in a run and in those that it started.
    fn spent_on(&self, run_id: &str) -> Result<(u32, f64, u32), EngineError> {
        let (mut attempts, mut cost, mut unknown) = (0, 0.0, 0);
        let mut open = vec![run_id.to_string()];
        while let Some(id) = open.pop() {
            let rows = self.db.list_node_results(&id)?;
            if let Some(workflow) = self.db.get_run_workflow(&id)? {
                let spend = run_controls::reported_spend(&workflow, &rows, false);
                attempts += run_controls::count_agent_attempts(&workflow, &rows);
                cost += spend.reported_usd;
                unknown += u32::try_from(spend.unknown_attempts).unwrap_or(u32::MAX);
            }
            let below = rows.iter().filter_map(crate::nested::progress_of);
            open.extend(
                below
                    .flat_map(|one| one.results)
                    .filter_map(|one| one.run_id),
            );
        }
        Ok((attempts, cost, unknown))
    }

    /// The person made a real automation of it. This turns that on, with the
    /// place where it begins, so that it never works from another one. `work`:
    /// what came during the comparison counts as new for the automation and is
    /// worked on now. Otherwise it counts as done.
    pub async fn hand_over_alongside(
        &self,
        id: &str,
        watcher_id: &str,
        work: bool,
    ) -> Result<Glance, EngineError> {
        let refuse = |text: &str| EngineError::Validation(text.to_string());
        let seen = self.db.observation(id)?;
        let seen = seen.ok_or_else(|| refuse("This comparison is gone."))?;
        let watcher = self.db.get_watcher(watcher_id)?;
        let watcher = watcher
            .filter(|one| one.workflow_id == seen.workflow_id)
            .ok_or_else(|| refuse("This automation belongs to another workflow."))?;
        self.take_finished(id)?;
        let same = same_place(Some(&watcher), seen.plan.watcher.as_ref());
        if work {
            let began = self.db.alongside_memory(id).map_err(problem)?.began;
            let Some(began) = began.filter(|_| same && crate::lookout::remembers(watcher.kind))
            else {
                return Err(refuse("This automation looks at another place, so it starts with what comes from now on."));
            };
            crate::lookout::start_from(&self.db, &watcher.id, &began, seen.started_at)
                .await
                .map_err(EngineError::Validation)?;
        } else if !watcher.enabled {
            // The newest thing that is there came meanwhile, and it is done.
            if same && watcher.start_with_newest && !self.db.alongside_items(id)?.is_empty() {
                let known = Watcher {
                    start_with_newest: false,
                    ..watcher.clone()
                };
                if !self.db.record_watcher_check(&watcher, &known)? {
                    return Err(refuse("This automation was changed meanwhile. Try again."));
                }
            }
            crate::lookout::resume(&self.db, &watcher.id, false)
                .await
                .map_err(EngineError::Validation)?;
        }
        self.db.change_observation(id, |whole| {
            whole.stop(Utc::now());
            whole.seen.ended_why.clear();
            whole.seen.turned_on = Some(watcher.id.clone());
            Ok(())
        })?;
        self.cancel_suggestions(id)?;
        self.db.glance_of(id).map_err(problem)
    }

    /// Runs and files that an earlier end of the app left.
    pub fn tidy_alongside(&self) -> Result<(), EngineError> {
        self.settle_suggestions()?;
        look::tidy(&self.db);
        self.delete_left_runs()
    }

    /// Runs whose item is gone.
    fn delete_left_runs(&self) -> Result<(), EngineError> {
        let mut kept = HashSet::new();
        for seen in self.db.observations()? {
            let items = self.db.alongside_items(&seen.id)?;
            kept.extend(items.into_iter().filter_map(|item| item.run_id));
        }
        for run in self.db.suggesting_runs()? {
            if !kept.contains(&run) {
                self.cancel_run(&run)?;
                let _ = self.db.delete_run(&run);
            }
        }
        Ok(())
    }

    /// Work alongside the person until the app ends.
    pub async fn keep_alongside(&self, wake: Arc<tokio::sync::Notify>) {
        if let Err(error) = self.tidy_alongside() {
            eprintln!("[alongside] {error}");
        }
        let news = tokio::sync::Notify::new();
        let looks = async {
            loop {
                if let Err(error) = self.look_alongside().await {
                    eprintln!("[alongside] {error}");
                }
                news.notify_one();
                tokio::select! {
                    () = tokio::time::sleep(ROUND) => {}
                    () = wake.notified() => {}
                }
            }
        };
        let work = async {
            loop {
                match self.suggest_next().await {
                    Ok(true) => {}
                    Ok(false) => news.notified().await,
                    Err(error) => {
                        eprintln!("[alongside] {error}");
                        news.notified().await;
                    }
                }
            }
        };
        tokio::join!(looks, work);
    }
}

/// Whether both comparisons look at the same place, or at none.
fn same_place(one: Option<&Watcher>, other: Option<&Watcher>) -> bool {
    match (one, other) {
        (Some(one), Some(other)) => one.same_place(other),
        (one, other) => one.is_none() && other.is_none(),
    }
}

fn suggestion(found: trial::Seen, acts: &[ActKind], now: chrono::DateTime<Utc>) -> Suggestion {
    // A message to the person is only the news about what the workflow does,
    // unless it does nothing else.
    let only_tells = matches!(acts, [ActKind::Message]);
    let (mut own, mut told, mut known) = (Vec::new(), Vec::new(), Vec::new());
    for one in found.beside {
        match (one.known, one.tells && !only_tells) {
            (true, _) => known.push(one.act),
            (_, true) => told.push(one.act),
            _ => own.push(one.act),
        }
    }
    let text = found.outcome.text;
    if own.is_empty() && matches!(acts, [ActKind::Result]) && !text.trim().is_empty() {
        own.push(Suggested {
            kind: ActKind::Result,
            node_id: String::new(),
            step: String::new(),
            what: "Result".into(),
            text: text.clone(),
            place: String::new(),
            adds: false,
            example: None,
        });
    }
    let mut untested = found.outcome.untested;
    for one in &mut untested {
        if one.why == trial::USES_UNTESTED {
            one.why = "It uses the answer of a step that was held back.".into();
        }
    }
    Suggestion {
        acts: own,
        told,
        known,
        text,
        untested,
        at: now,
    }
}

/// `12 items: 7 the same, 3 different, 2 not compared.`
fn sentence(counts: &crate::alongside::Counts) -> String {
    let left = counts.items - counts.compared();
    let parts = [
        (counts.same, format!("{} the same", counts.same)),
        (counts.different, format!("{} different", counts.different)),
        (counts.omission, format!("{} missed", counts.omission)),
        (
            counts.false_alarm,
            format!("{} where you did nothing", counts.false_alarm),
        ),
        (left, format!("{left} not compared")),
    ];
    let parts: Vec<String> = (parts.into_iter())
        .filter(|(count, _)| *count > 0)
        .map(|(_, said)| said)
        .collect();
    match counts.items {
        0 => "Nothing new came.".into(),
        1 => format!("1 item: {}.", parts.join(", ")),
        many => format!("{many} items: {}.", parts.join(", ")),
    }
}
