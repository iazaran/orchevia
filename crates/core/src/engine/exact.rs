//! Prepares what an exact approval shows, and compares it again right before
//! something is sent (`exact.rs` holds the rules).

use super::*;
use crate::actions::{Intent, Kind};
use crate::exact::{
    Again, Approved, Checked, Earlier, Exact, Field, Found, Later, Planned, Source, SourceKind,
    Standing,
};
use crate::github::GhRunner;
use crate::workflow::{GitHubOp, Workflow};
use chrono::{DateTime, Utc};

/// How long one look at GitHub may take.
const LOOK_SECS: u64 = 30;

/// The time of a file comes from a clock that is a tick behind, so what a step
/// writes right after its start seems to be older than that.
const CLOCK_LAG: chrono::Duration = chrono::Duration::milliseconds(20);

pub(super) fn runner() -> GhRunner {
    GhRunner {
        executable: crate::github::default_executable(),
        timeout_secs: LOOK_SECS,
    }
}

/// What the approval needs to know about its run.
pub(super) struct Asking<'a> {
    pub db: &'a Arc<SqliteDb>,
    pub workflow: &'a Workflow,
    pub run_id: &'a str,
    pub approval: &'a str,
    pub rows: &'a [StoredNodeResult],
    /// Steps that are over in this round of the run.
    pub over: &'a HashSet<String>,
    /// Makes the task of a step, as the run would.
    pub task: &'a dyn Fn(&Node) -> TaskInput,
}

/// A step after the approval, with the condition that leads to it.
struct Ahead<'a> {
    node: &'a Node,
    only_if: Option<String>,
}

impl<'a> Asking<'a> {
    /// The steps up to the next approval, in the order of the run.
    fn ahead(&self) -> Vec<Ahead<'a>> {
        let loops = crate::workflow::find_loop_edges(self.workflow);
        let mut found: Vec<Ahead<'a>> = Vec::new();
        let mut open: std::collections::VecDeque<(&str, Option<String>)> =
            std::collections::VecDeque::from([(self.approval, None)]);
        let mut known: HashSet<&str> = HashSet::new();
        while let Some((from, only_if)) = open.pop_front() {
            let source = self.workflow.nodes.iter().find(|node| node.id == from);
            let out = self.workflow.edges.iter();
            for edge in out.filter(|edge| edge.source == from && !loops.contains(&edge.id)) {
                let Some(node) = (self.workflow.nodes.iter()).find(|node| node.id == edge.target)
                else {
                    continue;
                };
                // A no of the person does not lead to what they approve.
                let failure = edge.label.as_deref() == Some("failure");
                if (from == self.approval && failure)
                    || matches!(node.kind, NodeKind::Approval | NodeKind::End)
                    || !known.insert(&node.id)
                {
                    continue;
                }
                let only_if = match source {
                    Some(source) if failure => {
                        Some(format!("Only when “{}” fails.", sending::step_name(source)))
                    }
                    Some(source) if source.kind == NodeKind::Condition => Some(format!(
                        "Only when “{}” leads there.",
                        sending::step_name(source)
                    )),
                    _ => only_if.clone(),
                };
                if !self.over.contains(&node.id) {
                    found.push(Ahead {
                        node,
                        only_if: only_if.clone(),
                    });
                }
                open.push_back((&node.id, only_if));
            }
        }
        found
    }

    /// Everything that the person decides about. It asks GitHub, so it is not
    /// for a thread that others wait for. `before` is what it showed until now,
    /// with its row.
    pub fn prepare(&self, notice: Option<String>, before: Option<(&Exact, i64)>) -> Exact {
        let mut exact = Exact {
            notice,
            ..Exact::default()
        };
        let facts = facts::Facts::before(
            self.db,
            self.run_id,
            self.workflow,
            self.rows,
            &upstream(self.workflow, self.approval),
            self.task,
        );
        let mut unknown = HashSet::new();
        let mut between: Vec<&Node> = Vec::new();
        for Ahead { node, only_if } in self.ahead() {
            let task = (self.task)(node);
            let step = sending::step_name(node);
            let left = task.execution.recovery_choices.get(&node.id);
            let reused = matches!(left, Some(RecoveryChoice::Skip | RecoveryChoice::Reuse));
            let uses = crate::rehearsal::depends(node, &unknown);
            unknown.insert(node.id.clone());
            let too_early = reviewing::needs_a_step_first(node, &task, &between);
            if reused {
                continue;
            }
            between.push(node);
            let mut later = |why: &str| {
                exact.later.push(Later {
                    node_id: node.id.clone(),
                    step: step.clone(),
                    why: why.into(),
                });
            };
            if crate::unfinished::missing(node).is_some() {
                later("This step is not finished, so the run stops there.");
                continue;
            }
            let Some(kind) = sending::kind_of(node) else {
                if node.kind == NodeKind::Workflow {
                    later("It runs another workflow. That one asks for itself.");
                } else if let Some(why) = unseen(self.db, node) {
                    later(why);
                }
                continue;
            };
            if node.kind == NodeKind::Agent {
                later("An AI does this step, so its words exist only when it runs.");
                continue;
            }
            if uses || too_early {
                later("It uses the result of a step that runs only after your yes.");
                continue;
            }
            match plan(self.db, &task) {
                Ok(Some(mut planned)) => {
                    let doing = crate::actions::Doing {
                        run_id: self.run_id,
                        node_id: &node.id,
                        step: &step,
                        kind,
                    };
                    // The words of the person are still about the checked text.
                    let checks = facts.on(node, &planned);
                    let mut others = self.carry(&task, &mut planned);
                    planned.earlier = earlier::tries(self.db, &task, &planned);
                    if planned.earlier.iter().any(|one| one.found == Found::There) {
                        // The record says so now, and it can have had other words.
                        others = self.carry(&task, &mut planned);
                    }
                    let intents = intents(self.db, &task, &planned);
                    planned.done = !planned.earlier.iter().any(Earlier::holds)
                        && self.db.all_done(doing, &intents).unwrap_or(false);
                    if !planned.done {
                        for (line, says) in others {
                            planned.second.push(line);
                            planned.limits.push(says);
                        }
                    }
                    planned.only_if = only_if;
                    if !planned.done {
                        facts.check(&checks, &mut planned);
                        if let Some(why) = facts.unread(&checks) {
                            exact.blocked.get_or_insert_with(|| why.clone());
                        }
                    }
                    exact.actions.push(planned);
                }
                Ok(None) => {}
                Err(problem) => {
                    later("It could not be prepared.");
                    exact
                        .blocked
                        .get_or_insert(format!("“{step}” cannot be prepared: {problem}"));
                }
            }
        }
        exact.sources = self.look(match before {
            Some((exact, row)) => seen_in(&exact.sources, row),
            None => {
                let before = upstream(self.workflow, self.approval);
                crate::exact::sources_of(self.workflow, self.rows, |id| before.contains(id))
            }
        });
        self.block_old_sources(&mut exact);
        let stopped = facts.changed(&exact.actions);
        if exact.again.is_none() && !stopped.is_empty() {
            exact.again = again(self.db, self.workflow, self.run_id, self.approval, &stopped);
        }
        exact.not_ready = exact.why_not_ready();
        exact.named()
    }

    /// When an earlier try sent the words of this step with the changes of the
    /// person, those are the words. When it sent others, the person decides
    /// here whether they want a second one. They see every one of those: the
    /// lines in the record, each with what it says about them.
    fn carry(&self, task: &TaskInput, planned: &mut Planned) -> Vec<(i64, String)> {
        let sent = self.db.sent_before(self.run_id, &planned.node_id);
        let intents = |planned: &Planned| with_files(self.db, task, planned);
        let mut others = Vec::new();
        let mut are_known = false;
        for line in sent.unwrap_or_default() {
            // Somebody who gets it no more, or a table that looks for itself.
            if !intents(planned)
                .iter()
                .any(|intent| intent.part == line.part)
            {
                continue;
            }
            let row = line.approval_id.and_then(|id| {
                let rows = self.db.list_node_results(&line.run_id).ok()?;
                rows.into_iter().find(|row| row.id == id)
            });
            let then = row
                .and_then(|row| crate::exact::exact_in(&row.structured_json))
                .and_then(|then| {
                    let mut all = then.actions.into_iter();
                    all.find(|action| action.node_id == planned.node_id)
                });
            // Only the newest one says which words those are.
            let same = then.filter(|then| !are_known && then.made() == planned.made());
            if let Some(then) = same {
                are_known = true;
                planned.was.clone_from(&then.was);
                planned.edited = then.edited;
                planned.before = then.before;
                planned.title = then.title;
                planned.content = then.content;
                planned.fields = then.fields;
            }
            // The same words can go to another place now.
            let is_second = line.state == crate::actions::State::Confirmed
                && !(intents(planned).iter()).any(|intent| line.settles(planned.kind, intent));
            if is_second {
                // The address does not say everything, such as the branch of a job.
                let there = if line.url.is_empty() || line.url == line.target {
                    line.target.clone()
                } else {
                    format!("{}, {}", line.target, line.url)
                };
                are_known = true;
                let says = match line.kind {
                    Kind::Program => format!("An earlier try already did this work, so this would be the second time: {there}"),
                    _ => format!("An earlier try already sent other words or sent them elsewhere, so this would be a second one: {there}"),
                };
                others.push((line.id, says));
            }
        }
        others
    }

    /// When the steps of this run were at work after a row that can change a
    /// file or a commit.
    fn at_work_after(&self, row: i64) -> Vec<(DateTime<Utc>, DateTime<Utc>)> {
        let ended = |one: &&StoredNodeResult| {
            one.id > row && matches!(one.status.as_str(), "succeeded" | "failed" | "checked")
        };
        let changes = |one: &&StoredNodeResult| {
            let mut nodes = self.workflow.nodes.iter();
            nodes
                .find(|node| node.id == one.node_id)
                .is_some_and(|node| {
                    let own = matches!(
                        node.kind,
                        NodeKind::Command | NodeKind::Agent | NodeKind::Git | NodeKind::File
                    );
                    node.kind == NodeKind::Workflow
                        || push_step::pushes(node)
                        || (own && crate::no_answer::may_change(self.db, node))
                })
        };
        (self.rows.iter().filter(ended).filter(changes))
            .map(|one| {
                let end = one.finished_at.unwrap_or(one.started_at);
                (one.started_at - CLOCK_LAG, end)
            })
            .collect()
    }

    /// Whether the run itself made a thing what it is now. That a step of it
    /// changed something is not enough: it must be this one, and nobody may
    /// have been there after it.
    fn made_it(
        &self,
        node_id: &str,
        row: i64,
        (from, now): (&str, &str),
        file: Option<&str>,
    ) -> bool {
        let at_work = self.at_work_after(row);
        if at_work.is_empty() {
            return false;
        }
        if let Some(path) = file {
            let path = std::path::Path::new(path);
            let noted = crate::undo::is_as_left(self.db, self.run_id, path);
            // Without a note its time says whether a step was at work then.
            return noted.unwrap_or_else(|| {
                let time = std::fs::metadata(path).and_then(|file| file.modified());
                let time = time.map(DateTime::<Utc>::from);
                self.is_in_own_copy(path)
                    && time.is_ok_and(|time| {
                        at_work
                            .iter()
                            .any(|(from, to)| *from <= time && time <= *to)
                    })
            });
        }
        let node = self.workflow.nodes.iter().find(|n| n.id == node_id);
        let root = node.and_then(|node| resolve_repo_root(&(self.task)(node)).ok());
        root.is_some_and(|root| {
            let own_copy = self.is_in_own_copy(std::path::Path::new(&root));
            let at_work = if own_copy { &at_work[..] } else { &[] };
            crate::git::head_sha(&root).is_ok_and(|head| head == now)
                && crate::git::made_here(&root, (from, now), &self.commits(), at_work)
        })
    }

    /// The commits whose names the steps of this run got back, also those of
    /// the workflows that it ran, and what the run itself pushed.
    fn commits(&self) -> HashSet<String> {
        let below = self.db.runs_below(self.run_id).unwrap_or_default();
        let below = below.iter().filter(|run| *run != self.run_id);
        let below = below.flat_map(|run| self.db.list_node_results(run).unwrap_or_default());
        let mut all = HashSet::new();
        for one in self.rows.iter().cloned().chain(below) {
            let is_commit = one.status == "succeeded" && one.structured_json.contains("\"commit\"");
            let about: serde_json::Value = if is_commit {
                serde_json::from_str(&one.structured_json).unwrap_or_default()
            } else {
                continue;
            };
            if let (Some("commit"), Some(id)) = (about["op"].as_str(), about["commit"].as_str()) {
                all.insert(id.to_string());
            }
            let pushed = about["pushed"].as_array().into_iter().flatten();
            all.extend(pushed.filter_map(|id| id.as_str().map(str::to_string)));
        }
        all
    }

    /// Whether this is in the copy of the project that only this run has. A
    /// person can still work there while it waits.
    fn is_in_own_copy(&self, path: &std::path::Path) -> bool {
        let run = self.db.get_run(self.run_id).ok().flatten();
        let copy = run.and_then(|run| run.execution.worktree);
        let copies = copy.iter().filter(|copy| copy.created);
        crate::worktree::copy_with(copies, path).is_some()
    }

    /// Everything that was read, with what it is now.
    fn look(&self, mut seen: Vec<crate::exact::Seen>) -> Vec<Checked> {
        seen.sort_by_key(|one| std::cmp::Reverse(one.row));
        let mut looked: HashMap<String, Option<String>> = HashMap::new();
        let mut found: Vec<Checked> = Vec::new();
        for one in seen {
            let mut source = one.source;
            let now = looked
                .entry(source.place.clone())
                .or_insert_with(|| self.version_now(&one.node_id, &source))
                .clone();
            // What the run did itself is no news.
            if let Some(now) = now.as_ref().filter(|now| **now != source.version) {
                let file = (source.kind == SourceKind::File).then_some(source.place.as_str());
                if self.made_it(&one.node_id, one.row, (&source.version, now), file) {
                    source.version.clone_from(now);
                }
            }
            let known = |old: &Checked| {
                old.source.place == source.place && old.source.version == source.version
            };
            if found.iter().any(known) {
                continue;
            }
            let node = self.workflow.nodes.iter().find(|n| n.id == one.node_id);
            found.push(Checked {
                step: node.map_or_else(String::new, sending::step_name),
                source,
                node_id: one.node_id,
                now,
            });
        }
        found
    }

    fn block_old_sources(&self, exact: &mut Exact) {
        let old: Vec<String> = (exact.sources.iter())
            .filter(|source| source.changed())
            .map(|source| source.node_id.clone())
            .collect();
        if let Some(source) = exact.changed_source() {
            let why = crate::exact::why_changed(source);
            let back = exact.taken_back().map(|back| format!("{} ", back.why));
            exact.blocked = Some(format!(
                "{}{why} Nothing is sent for the older version.",
                back.unwrap_or_default()
            ));
            exact.again = again(self.db, self.workflow, self.run_id, self.approval, &old);
        } else if let Some(source) = exact.sources.iter().find(|one| one.now.is_none()) {
            exact.blocked.get_or_insert(format!(
                "Orchevia could not look whether {} is still the same. Check the connection, then look again.",
                source.source.name
            ));
        }
    }

    fn version_now(&self, node_id: &str, source: &Source) -> Option<String> {
        if source.kind == SourceKind::File {
            return Some(crate::exact::fingerprint(std::path::Path::new(
                &source.place,
            )));
        }
        let node = self.workflow.nodes.iter().find(|n| n.id == node_id)?;
        let root = resolve_repo_root(&(self.task)(node)).ok()?;
        let (_, number) = source.place.rsplit_once('#')?;
        let pr = crate::github::pr_details(&runner(), &root, number.parse().ok()?).ok()?;
        (!pr.head_sha.is_empty()).then_some(pr.head_sha)
    }
}

fn seen_in(sources: &[Checked], row: i64) -> Vec<crate::exact::Seen> {
    let seen = sources.iter().map(|one| crate::exact::Seen {
        node_id: one.node_id.clone(),
        row,
        source: one.source.clone(),
    });
    seen.collect()
}

/// What nobody can show about a step that may change something. `None` for a
/// step that only reads or works inside the run.
fn unseen(db: &SqliteDb, node: &Node) -> Option<&'static str> {
    if !matches!(node.kind, NodeKind::Agent | NodeKind::Command) {
        return None;
    }
    if !crate::no_answer::may_change(db, node) {
        return None;
    }
    Some(if node.kind == NodeKind::Agent {
        "An AI does this step and may change things, so what it does exists only when it runs."
    } else {
        "A program does this step. Orchevia cannot see what it does before it runs."
    })
}

/// Every step that leads to this one, without the ways back of loops.
pub(super) fn upstream(workflow: &Workflow, node_id: &str) -> HashSet<String> {
    let loops = crate::workflow::find_loop_edges(workflow);
    let pairs = crate::run_controls::dependency_pairs_except(workflow, &loops);
    let mut found: HashSet<String> = HashSet::new();
    let mut open = vec![node_id.to_string()];
    while let Some(id) = open.pop() {
        for (from, to) in &pairs {
            if *to == id && found.insert(from.clone()) {
                open.push(from.clone());
            }
        }
    }
    found
}

/// What runs again when the person wants the new version checked. `None` when
/// this run cannot do that.
pub(super) fn again(
    db: &SqliteDb,
    workflow: &Workflow,
    run_id: &str,
    approval: &str,
    old: &[String],
) -> Option<Again> {
    let run = db.get_run(run_id).ok().flatten()?;
    let start = |id: &String| {
        (workflow.nodes.iter()).any(|node| node.id == *id && node.kind == NodeKind::Start)
    };
    // The watcher gave this run one commit, and it stays with that.
    let fixed = ["prHeadSha", "headSha"];
    if old.iter().any(start) && fixed.iter().any(|name| run.inputs.contains_key(*name)) {
        return None;
    }
    let plan = crate::feedback::correction_plan(workflow, old);
    let before = upstream(workflow, approval);
    let runs = |id: &String| before.contains(id);
    let again: Vec<&Node> = (workflow.nodes.iter())
        .filter(|node| plan.roots.contains(&node.id) || plan.affected.contains(&node.id))
        .filter(|node| runs(&node.id) && node.kind != NodeKind::Start)
        .collect();
    // What went out already stays as it is.
    let lines = db
        .list_outside_actions(&crate::actions::Which {
            run_id: Some(run_id.into()),
            limit: Some(500),
            ..Default::default()
        })
        .ok()?;
    if again.iter().any(|node| {
        sending::kind_of(node).is_some_and(|kind| kind != Kind::File)
            && lines.iter().any(|line| line.node_id == node.id)
    }) {
        return None;
    }
    Some(Again {
        node_ids: old.to_vec(),
        ai_steps: (again.iter())
            .filter(|node| node.kind == NodeKind::Agent)
            .count(),
        steps: again.into_iter().map(sending::step_name).collect(),
    })
}

/// The one thing that a step is about to do. `None` when it does nothing
/// outside.
pub(super) fn plan(db: &SqliteDb, task: &TaskInput) -> Result<Option<Planned>, String> {
    let Some(kind) = sending::kind_of(&task.node) else {
        return Ok(None);
    };
    let mut vars = build_vars(
        db,
        &task.workflow_id,
        &task.workflow_name,
        &task.run_id,
        &task.inputs,
    )
    .map_err(|error| error.to_string())?;
    let config = &task.node.config;
    let base = Planned::new(kind);
    let planned = match task.node.kind {
        NodeKind::GitHub => on_github(task, &vars)?,
        NodeKind::Message if config.draft.is_some() => {
            let draft = config.draft.as_ref().ok_or("This step has no mailbox.")?;
            reply_draft::plan(db, config, draft, &vars)?
        }
        NodeKind::Message => {
            let (title, content) = steps::composed(task, &vars)?;
            let to = config.send_to.as_deref().unwrap_or("").trim();
            let names = steps::receiver_names(db, to);
            if names.is_empty() {
                return Err(
                    "Nobody would get this message. Choose who gets it in the step.".into(),
                );
            }
            Planned {
                does: "Send a message".into(),
                target: names.join(", "),
                place: crate::standing::place_of(db, to).map_err(|error| error.to_string())?,
                title: Some(title),
                content,
                most: Some(steps::MAX_MESSAGE_CHARS),
                editable: true,
                ..base
            }
        }
        NodeKind::Http if config.app_action.is_some() => {
            let action = config.app_action.as_ref().ok_or("This step has no app.")?;
            business_step::plan(db, task, action, &vars)?
        }
        NodeKind::Http => {
            let request = config.http.as_ref().ok_or("This step has no address.")?;
            let letter = invoicing::letter(db, task, &mut vars)?;
            let (address, content) = crate::web_request::preview(request, &vars)?;
            let fields = match &request.body {
                Some(crate::web_request::Body::Form { fields }) => fields
                    .iter()
                    .map(|field| {
                        Ok(Field {
                            name: field.name.trim().to_string(),
                            value: crate::prompt::render_prompt_strict(&field.value, &vars)?,
                        })
                    })
                    .collect::<Result<Vec<_>, String>>()?,
                _ => Vec::new(),
            };
            Planned {
                does: match &letter {
                    Some(_) => {
                        format!("Send an e-invoice with a {} request", request.method.name())
                    }
                    None => format!("Send a {} request", request.method.name()),
                },
                title: letter.as_ref().map(|letter| letter.title.clone()),
                place: format!("{} {address}", request.method.name()),
                target: address,
                account: (request.auth.as_ref())
                    .map_or_else(String::new, |auth| format!("key “{}”", auth.key().trim())),
                // The e-invoice was checked as it is.
                editable: request.body.is_some() && letter.is_none(),
                revision: letter
                    .as_ref()
                    .map_or_else(String::new, |one| one.fingerprint.clone()),
                limits: letter.map_or_else(Vec::new, |one| one.notes),
                json: matches!(request.body, Some(crate::web_request::Body::Json { .. })),
                content: if fields.is_empty() {
                    content
                } else {
                    String::new()
                },
                fields,
                ..base
            }
        }
        NodeKind::Mcp => {
            let id = config.mcp_server_id.as_deref().unwrap_or("");
            let server = db.get_mcp_server(id).ok().flatten();
            let server = server
                .filter(|one| one.enabled)
                .ok_or("The app of this step is not set up or is switched off.")?;
            let tool = config.mcp_tool.as_deref().unwrap_or("").trim();
            Planned {
                does: format!("Use “{tool}” of {}", server.name),
                target: format!("“{tool}” of {}", server.name),
                place: crate::actions::digest(&[
                    tool,
                    &serde_json::to_string(&server).unwrap_or_default(),
                ]),
                account: format!("the account that {} is connected with", server.name),
                fields: app_values(task, &vars)?,
                editable: true,
                ..base
            }
        }
        NodeKind::File if crate::file_step::keeps_records(&task.node) => {
            let found = steps::record_plan(db, task, &vars)?;
            let shown = crate::paths::with_slashes(&found.path);
            Planned {
                does: found.does,
                target: shown.clone(),
                place: shown,
                content: found.content,
                // A value is corrected where the entries wait.
                editable: false,
                revision: found.revision,
                limits: found.notes,
                ..base
            }
        }
        NodeKind::File => {
            let work = config.file.clone().unwrap_or_default();
            let found = steps::file_change(db, task, &vars)?;
            let path = found.path;
            let shown = crate::paths::with_slashes(&path);
            Planned {
                does: found.does,
                target: shown.clone(),
                place: shown,
                content: found.text,
                // A new invoice is only corrected in its data.
                editable: !crate::file_step::makes_invoice(&task.node),
                limits: found.notes,
                // Rows are only added, so other rows may come meanwhile.
                revision: if work.replace {
                    crate::exact::fingerprint(&path)
                } else {
                    String::new()
                },
                ..base
            }
        }
        NodeKind::Command => {
            task.origins.check_script(&task.node)?;
            task.origins.tame(&mut vars);
            let (program, args) = command_invocation(task, &vars, true)?;
            let folder = command_working_dir(task).unwrap_or("").to_string();
            Planned {
                does: "Run a program that publishes".into(),
                target: if folder.is_empty() {
                    "this computer".into()
                } else {
                    folder.clone()
                },
                content: command_preview(&program, &args),
                revision: crate::git::head_sha(&folder).unwrap_or_default(),
                place: folder,
                editable: false,
                limits: vec![
                    "A program decides itself what it sends. Orchevia shows how it is started."
                        .into(),
                ],
                ..base
            }
        }
        _ => return Ok(None),
    };
    Ok(Some(Planned {
        node_id: task.node.id.clone(),
        step: sending::step_name(&task.node),
        ..planned
    }))
}

/// The values of an app's tool, filled in and in a fixed order.
pub(super) fn app_values(
    task: &TaskInput,
    vars: &HashMap<String, String>,
) -> Result<Vec<Field>, String> {
    let mut fields = Vec::new();
    for (name, template) in task.node.config.mcp_args.iter().flatten() {
        fields.push(Field {
            name: name.clone(),
            value: crate::prompt::render_prompt_strict(template, vars)?,
        });
    }
    fields.sort_by(|a, b| a.name.cmp(&b.name));
    Ok(fields)
}

/// The operation of a GitHub step with everything filled in.
pub(super) fn github_op(
    task: &TaskInput,
    vars: &HashMap<String, String>,
) -> Result<GitHubOp, String> {
    let op = (task.node.config.github_op.as_ref())
        .ok_or("This step does not say what to do on GitHub.")?;
    let op = render_github_op(&resolve_pr_number(op, &task.inputs)?, vars)?;
    Ok(apply_github_branch_default(op, task))
}

fn on_github(task: &TaskInput, vars: &HashMap<String, String>) -> Result<Planned, String> {
    let op = github_op(task, vars)?;
    let root = resolve_repo_root(task)?;
    if let GitHubOp::PushBranch { allow_main } = op {
        // Git signs in by itself, and not always as the person of `gh`.
        return push_step::plan(&root, allow_main);
    }
    let runner = runner();
    let op = reviewing::with_number(op, &root, &runner)?;
    let mut planned = sending::describe(&op, &crate::github::project_name(&root))
        .ok_or("This GitHub step does not change anything.")?;
    let who = crate::github::auth_status(&runner);
    if !who.authenticated {
        return Err("The GitHub program is not signed in, or it did not answer. Sign in with `gh auth login`.".into());
    }
    planned.account = who.user.unwrap_or_default();
    match &op {
        GitHubOp::PostComment { number, .. } => {
            let pr = crate::github::pr_details(&runner, &root, *number)?;
            planned.revision = pr.head_sha;
            planned.standing = pr.state.to_ascii_lowercase();
            planned.target_url = pr.url;
        }
        GitHubOp::CommentIssue { number, .. } => {
            let (state, url) = crate::github::issue_state(&runner, &root, *number)?;
            planned.standing = state;
            planned.target_url = url;
        }
        GitHubOp::CreatePr { head, .. } => {
            planned.revision = crate::git::commit_of(&root, head).unwrap_or_default();
        }
        GitHubOp::AskReview { number, .. } | GitHubOp::AnswerConversations { number, .. } => {
            let pr = crate::github::pr_details(&runner, &root, *number)?;
            planned.revision = pr.head_sha;
            planned.standing = pr.state.to_ascii_lowercase();
            planned.target_url = pr.url;
        }
        _ => {}
    }
    match &op {
        GitHubOp::AskReview { reviewers, .. } => {
            crate::reviews::names_in(reviewers)?;
        }
        GitHubOp::AnswerConversations {
            number,
            answers,
            mark_solved,
        } => {
            let all = crate::reviews::conversations(&runner, &root, *number)?;
            reviewing::with_places(&mut planned, (answers, *mark_solved), &all)?;
        }
        _ => {}
    }
    Ok(planned)
}

pub(super) fn in_words(planned: &Planned) -> Intent {
    Intent {
        target: planned.target.clone(),
        account: planned.account.clone(),
        title: planned.title.clone().unwrap_or_default(),
        content: planned.words(),
        fields: parts(&planned.fields),
        ..Intent::default()
    }
}

/// The values one by one, so that two actions that only read alike stay two.
pub(super) fn parts(fields: &[Field]) -> Vec<(String, String)> {
    let part = |field: &Field| (field.name.clone(), field.value.clone());
    fields.iter().map(part).collect()
}

/// The same action as the record knows it: one for each receiver.
pub(super) fn intents(db: &SqliteDb, task: &TaskInput, planned: &Planned) -> Vec<Intent> {
    let one = in_words(planned);
    match &task.node.config.github_op {
        Some(GitHubOp::PushBranch { .. }) => return vec![push_step::intent(planned)],
        Some(GitHubOp::AskReview { .. }) => return vec![reviewing::ask_intent(planned)],
        Some(GitHubOp::AnswerConversations { .. }) => {
            let (id, name) = (&task.workflow_id, &task.workflow_name);
            let vars = build_vars(db, id, name, &task.run_id, &task.inputs);
            let op = vars
                .map_err(|error| error.to_string())
                .and_then(|vars| github_op(task, &vars))
                .map(|op| sending::with_words(op, planned));
            let Ok(GitHubOp::AnswerConversations {
                answers,
                mark_solved,
                ..
            }) = op
            else {
                return Vec::new();
            };
            return reviewing::answer_intents(planned, (&answers, mark_solved));
        }
        _ => {}
    }
    match planned.kind {
        Kind::Message => {
            let to = task.node.config.send_to.as_deref().unwrap_or("").trim();
            steps::receivers(db, to)
                .into_iter()
                .map(|receiver| receiver.gets(one.clone()))
                .collect()
        }
        Kind::Draft => vec![Intent {
            part: reply_draft::mail_in(&planned.place),
            ..one
        }],
        Kind::Web if task.node.config.app_action.is_some() => {
            vec![business_step::intent(planned)]
        }
        Kind::Web => vec![Intent {
            // With the method: another one does something else there.
            place: planned.place.clone(),
            // Another run finds the same e-invoice by it.
            revision: planned.revision.clone(),
            ..one
        }],
        // A file can be gone again, so only a look at it says what is done.
        Kind::File => Vec::new(),
        _ => vec![one],
    }
}

/// The same, also for a file: only a look at it says whether it is done.
pub(super) fn with_files(db: &SqliteDb, task: &TaskInput, planned: &Planned) -> Vec<Intent> {
    let mut all = intents(db, task, planned);
    if planned.kind == Kind::File && !crate::file_step::keeps_records(&task.node) {
        all.push(in_words(planned));
    }
    all
}

/// What a step that does one thing outside is about to do, with the words that
/// the person approved. `None` for one that only reads or practises.
pub(super) fn the_intent(db: &SqliteDb, task: &TaskInput) -> Result<Option<Intent>, String> {
    if task.execution.options.practice() || sending::kind_of(&task.node).is_none() {
        return Ok(None);
    }
    let planned = match &task.approved {
        Some(approved) => Some(approved.action.clone()),
        None => plan(db, task)?,
    };
    Ok(planned.and_then(|planned| intents(db, task, &planned).pop()))
}

/// Why a step does not send now what a person approved.
pub(super) enum Refused {
    /// The approval asks again.
    Ask { approval: String, why: String },
    /// It could not be looked at.
    Failed(String),
}

/// Right before a step does something outside: whether an exact approval stands
/// for it, and still for the same.
pub(super) fn still(
    db: &Arc<SqliteDb>,
    task: &TaskInput,
    workflow: &Workflow,
) -> Result<Option<Box<Approved>>, Refused> {
    let failed = |error: crate::db::DbError| Refused::Failed(error.to_string());
    let rows = db.list_node_results(&task.run_id).map_err(failed)?;
    let approved = match crate::exact::standing(&rows, &task.node.id) {
        Standing::Free => {
            return match facts::new_problem(db, task, workflow, &rows) {
                Ok(None) => Ok(None),
                Ok(Some(why)) => Err(Refused::Failed(format!(
                    "The facts in this text were checked, and something changed since. {why} Nothing was sent."
                ))),
                Err(problem) => Err(Refused::Failed(format!(
                    "The facts in this text could not be checked again, so nothing was sent. {problem}"
                ))),
            }
        }
        Standing::Used(approval) => {
            return Err(Refused::Ask {
                approval,
                why: "Your yes was for one time, and this step already used it.".into(),
            })
        }
        // It went out before, so nothing is left to compare.
        Standing::Approved(approved) if approved.action.done => return Ok(Some(approved)),
        Standing::Approved(approved) => approved,
    };
    let ask = |why: String| Refused::Ask {
        approval: approved.approval.clone(),
        why,
    };
    let cannot = |problem: String| {
        Refused::Failed(format!(
            "Orchevia could not compare this with what you approved, so nothing was sent. {problem}"
        ))
    };
    let now = match plan(db, task) {
        Ok(Some(now)) => now,
        Ok(None) => return Err(ask("This step was changed after your yes.".into())),
        Err(problem) => return Err(cannot(problem)),
    };
    let asking = Asking {
        db,
        workflow,
        run_id: &task.run_id,
        approval: &approved.approval,
        rows: &rows,
        over: &HashSet::new(),
        task: &|node| task.for_node(node),
    };
    let sources = asking.look(seen_in(&approved.sources, approved.row));
    let mut then = (*approved).clone();
    // The run itself can have pushed or saved it after the yes. That is no news.
    if then.action.revision != now.revision && then.action.place == now.place {
        let file = (now.kind == Kind::File).then_some(now.place.as_str());
        let change = (then.action.revision.as_str(), now.revision.as_str());
        if asking.made_it(&task.node.id, approved.row, change, file) {
            then.action.revision.clone_from(&now.revision);
        }
    }
    let facts = facts::no_longer(db, workflow, &approved.action, &|node| task.for_node(node));
    if let Ok(Some(why)) = facts {
        return Err(ask(why));
    }
    if let Some(one) = sources.iter().find(|one| one.now.is_none()) {
        return Err(cannot(format!(
            "{} could not be looked at.",
            one.source.name
        )));
    }
    match crate::exact::no_longer(&then, &now, &sources, chrono::Utc::now()) {
        Some(why) => Err(ask(why)),
        None => match facts {
            Err(problem) => Err(cannot(problem)),
            Ok(_) => {
                let mut approved = approved;
                approved.action.revision = then.action.revision;
                Ok(Some(approved))
            }
        },
    }
}

/// What a step read, for an approval that comes later.
pub(super) fn pull_request(root: &str, number: u64, head: &str) -> Option<Source> {
    (!head.is_empty()).then(|| Source {
        kind: SourceKind::Commit,
        name: format!("Pull request {number}"),
        place: format!("{}#{number}", crate::github::project_name(root)),
        version: head.into(),
    })
}

/// What a run begins with: the pull request and the files of its inputs. Only
/// looked at when an approval compares it later.
pub(super) fn begun_with(task: &TaskInput, workflow: &Workflow) -> Vec<Source> {
    if !crate::exact::has_exact(workflow) || task.execution.options.practice() {
        return Vec::new();
    }
    let mut found = Vec::new();
    for input in &workflow.inputs {
        if input.path_kind() == Some("folder") {
            continue;
        }
        let given = task.inputs.get(&input.name).map(String::as_str);
        for path in input.paths_in(given.unwrap_or("")) {
            found.extend(crate::exact::file_source(std::path::Path::new(path.trim())));
        }
    }
    if (task.execution.privacy.as_ref()).is_some_and(crate::private_mode::Privacy::is_local) {
        return found;
    }
    let number = (task.inputs.get("prNumber"))
        .and_then(|text| text.trim().trim_start_matches('#').parse::<u64>().ok());
    if let (Some(number), Ok(root)) = (number, resolve_repo_root(task)) {
        // The commit that the watcher saw, or else the one of now.
        let given = task.inputs.get("prHeadSha").filter(|sha| !sha.is_empty());
        let head = given.cloned().or_else(|| {
            let pr = crate::github::pr_details(&runner(), &root, number).ok()?;
            Some(pr.head_sha)
        });
        found.extend(head.and_then(|head| pull_request(&root, number, &head)));
    }
    found
}

/// The approval itself as a task: it holds everything that the tasks of the
/// steps after it need too.
pub(super) fn task_of(
    db: &SqliteDb,
    cancel: &CancellationRegistry,
    workflow: &Workflow,
    run: &crate::db::StoredRun,
    choices: &HashMap<String, RecoveryChoice>,
    approval: &str,
) -> Option<TaskInput> {
    let node = workflow.nodes.iter().find(|node| node.id == approval)?;
    // The folder of the steps that have none of their own.
    let uses = workflow.nodes.iter();
    let workspace_dir =
        uses.filter_map(|node| task_workspace(db, workflow, node, &run.execution, false));
    Some(TaskInput {
        approved: None,
        cancel: cancel.clone(),
        motif: false,
        session_locks: Arc::default(),
        execution: RunExecution {
            recovery_choices: choices.clone(),
            ..run.execution.clone()
        },
        node: node.clone(),
        workflow_id: workflow.id.clone(),
        workflow_name: workflow.name.clone(),
        workflow_defaults: workflow.defaults.clone(),
        workspace_dir: workspace_dir.last(),
        run_id: run.id.clone(),
        inputs: run.inputs.clone(),
        final_step: false,
        corrected: false,
        origins: Arc::new(crate::outside::Origins::of_start(
            workflow,
            &run.inputs,
            &run.execution,
        )),
    })
}

/// What an approval shows that a run comes to now.
pub(super) async fn ask(
    db: &Arc<SqliteDb>,
    workflow: &Workflow,
    task: Option<TaskInput>,
    over: HashSet<String>,
    notice: Option<String>,
) -> Exact {
    let (db, workflow) = (Arc::clone(db), workflow.clone());
    let work = tokio::task::spawn_blocking(move || {
        let task = task?;
        Some(prepared(&db, &workflow, &task, &over, notice, None))
    });
    work.await.ok().flatten().unwrap_or_else(not_prepared)
}

fn not_prepared() -> Exact {
    Exact {
        blocked: Some("What will be sent could not be prepared. Look again.".into()),
        ..Exact::default()
    }
    .named()
}

fn prepared(
    db: &Arc<SqliteDb>,
    workflow: &Workflow,
    task: &TaskInput,
    over: &HashSet<String>,
    notice: Option<String>,
    before: Option<(&Exact, i64)>,
) -> Exact {
    let rows = db.list_node_results(&task.run_id).unwrap_or_default();
    let asking = Asking {
        db,
        workflow,
        run_id: &task.run_id,
        approval: &task.node.id,
        rows: &rows,
        over,
        task: &|node| task.for_node(node),
    };
    asking.prepare(notice, before)
}

/// [`still`], beside the other steps.
pub(super) async fn compare(
    db: &Arc<SqliteDb>,
    task: &TaskInput,
) -> Result<Option<Box<Approved>>, Refused> {
    let (db, task) = (Arc::clone(db), task.clone());
    let work = tokio::task::spawn_blocking(move || {
        let rows = db
            .list_node_results(&task.run_id)
            .map_err(|error| Refused::Failed(error.to_string()))?;
        // Most steps have no exact approval and no check, and then nothing is
        // looked at.
        let checked = rows.iter().any(facts::is_check);
        if !checked && crate::exact::standing(&rows, &task.node.id) == Standing::Free {
            return Ok(None);
        }
        let workflow = db.get_run_workflow(&task.run_id).ok().flatten();
        let workflow = workflow
            .ok_or_else(|| Refused::Failed("The workflow of this run is gone.".to_string()))?;
        let workflow = crate::worktree::bind(&workflow, task.execution.worktree.as_ref());
        still(&db, &task, &workflow)
    });
    work.await
        .unwrap_or_else(|_| Err(Refused::Failed("The approval could not be read.".into())))
}

/// [`begun_with`], beside the other steps.
pub(super) async fn sources_at_start(db: &Arc<SqliteDb>, task: &TaskInput) -> Vec<Source> {
    let (db, task) = (Arc::clone(db), task.clone());
    let work = tokio::task::spawn_blocking(move || {
        let workflow = db.get_run_workflow(&task.run_id).ok().flatten();
        workflow.map_or_else(Vec::new, |workflow| begun_with(&task, &workflow))
    });
    work.await.unwrap_or_default()
}

/// The same approval as it is now. What it was made from is compared with the
/// first time that it asked.
pub(super) fn look_again(
    db: &Arc<SqliteDb>,
    cancel: &CancellationRegistry,
    workflow: &Workflow,
    run: &crate::db::StoredRun,
    choices: &HashMap<String, RecoveryChoice>,
    row: &StoredNodeResult,
    before: &Exact,
) -> Exact {
    let Some(task) = task_of(db, cancel, workflow, run, choices, &row.node_id) else {
        return not_prepared();
    };
    let known = |id: &String| {
        before.actions.iter().any(|one| one.node_id == *id)
            || before.later.iter().any(|one| one.node_id == *id)
    };
    let all = workflow.nodes.iter().map(|node| node.id.clone());
    let over: HashSet<String> = all.filter(|id| !known(id)).collect();
    let sources = Some((before, row.id));
    prepared(db, workflow, &task, &over, before.notice.clone(), sources)
}
