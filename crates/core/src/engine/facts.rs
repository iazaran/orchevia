//! Reads what a text is compared with (`fact_check.rs`): when its step runs,
//! when an approval shows the text, and right before it is sent.

use super::*;
use crate::claims::{Report, Source};
use crate::exact::Planned;
use crate::fact_check::{self, Evidence, FactSource, SourceFrom, TextCheck};
use crate::file_step::{FileAction, FileWork};
use crate::mailbox::{self, Head, Mailbox};
use crate::workflow::Workflow;

/// How long all mails of a source may take.
const MAIL_PATIENCE: Duration = Duration::from_secs(60);
/// The newest mails whose sender and subject are looked at.
const MAIL_HEADS: u32 = 100;
/// Mails of the person that are read.
const MAIL_FOUND: usize = 20;
/// The newest mails of others, which can also be about the person.
const MAIL_OTHERS: usize = 20;

/// The parts of a check that other steps can use, besides PASS or FAIL.
pub(super) fn parts_of(
    row: &StoredNodeResult,
    language: Option<crate::language::Language>,
) -> Vec<(&'static str, String)> {
    let Some((report, _)) = checked_in(row) else {
        return Vec::new();
    };
    let claims = serde_json::to_string_pretty(&report.claims).unwrap_or_default();
    let told = report.describe_in(language.unwrap_or(crate::language::Language::English));
    vec![("report", told), ("claims", claims)]
}

pub(super) fn is_check(row: &StoredNodeResult) -> bool {
    checked_in(row).is_some()
}

/// The report of a check with the name of what it was compared with.
fn checked_in(row: &StoredNodeResult) -> Option<(Report, String)> {
    if !row.structured_json.contains("\"facts\"") {
        return None;
    }
    let about: serde_json::Value = serde_json::from_str(&row.structured_json).ok()?;
    let facts = about.get("facts")?;
    let report = serde_json::from_value(facts.get("report")?.clone()).ok()?;
    let name = facts.get("evidence").and_then(serde_json::Value::as_str);
    Some((report, name.unwrap_or_default().to_string()))
}

pub(super) async fn check(db: &Arc<SqliteDb>, task: &TaskInput) -> TaskOutcome {
    let live = steps::Live::start(db, task);
    let work = tokio::task::spawn_blocking({
        let (db, task) = (Arc::clone(db), task.clone());
        move || -> Result<_, String> {
            let draft = draft_of(&db, &task)?;
            if draft.trim().is_empty() {
                return Err("The text to check is empty.".into());
            }
            // First, so that a change in between counts as one.
            let read = read_from(&db, &task);
            let (evidence, notes) = gather(&db, &task)?;
            let report = evidence.check(&draft);
            let name = db
                .keep_evidence(&task.run_id, &task.node.id, &evidence)
                .map_err(|error| error.to_string())?;
            Ok((report, name, notes, read))
        }
    });
    let (report, name, notes, read) = match work.await {
        Ok(Ok(done)) => done,
        Ok(Err(problem)) => return live.fail(&problem),
        Err(_) => return live.fail("The facts could not be checked."),
    };
    let about = serde_json::json!({
        "facts": { "report": report, "evidence": name },
        "read": read,
    });
    live.finish(NewNodeResult {
        stdout: crate::data::verdict(&report),
        stderr: &notes.join("\n"),
        structured_json: &about.to_string(),
        ..NewNodeResult::simple("", "", "succeeded", Some(0), None)
    });
    TaskOutcome::Succeeded
}

fn vars_of(db: &SqliteDb, task: &TaskInput) -> Result<HashMap<String, String>, String> {
    build_vars(
        db,
        &task.workflow_id,
        &task.workflow_name,
        &task.run_id,
        &task.inputs,
    )
    .map_err(|error| error.to_string())
}

fn draft_of(db: &SqliteDb, task: &TaskInput) -> Result<String, String> {
    let change = task.node.config.data.as_ref().ok_or(NOTHING)?;
    crate::data::checked_text(change, &vars_of(db, task)?)
}

const NOTHING: &str = "This step has nothing to check.";

/// The files and folders of a check in the version of now. One that cannot be
/// read is told by `gather`.
fn read_from(db: &SqliteDb, task: &TaskInput) -> fact_check::LookedAt {
    let mut read = fact_check::LookedAt::default();
    let check = task.node.config.data.as_ref().and_then(|data| data.check());
    let (Some(check), Ok(vars)) = (check, vars_of(db, task)) else {
        return read;
    };
    let about = crate::prompt::render_prompt_strict(&check.about, &vars).unwrap_or_default();
    for source in &check.sources {
        if fact_check::not_given(source, &vars) {
            continue;
        }
        let place = |action| place_of(db, task, action, &source.text, &vars).ok();
        match source.from {
            SourceFrom::File => {
                let file = place(FileAction::Read);
                read.files
                    .extend(file.and_then(|place| crate::exact::file_source(&place.path)));
            }
            SourceFrom::Folder => {
                read.folders
                    .extend(place(FileAction::List).map(|place| fact_check::ReadFolder {
                        name: source.name.clone(),
                        version: fact_check::folder_version(&place.path, &about),
                        place: crate::paths::with_slashes(&place.path),
                        about: about.clone(),
                    }));
            }
            SourceFrom::Text | SourceFrom::Mail => {}
        }
    }
    read
}

/// Read every source of a check as it is now, with what was left out.
fn gather(db: &SqliteDb, task: &TaskInput) -> Result<(Evidence, Vec<String>), String> {
    let change = task.node.config.data.as_ref().ok_or(NOTHING)?;
    let check = change.check().ok_or(NOTHING)?;
    let vars = vars_of(db, task)?;
    let about = crate::prompt::render_prompt_strict(&check.about, &vars)?;
    let mut sources = Vec::new();
    let mut notes = Vec::new();
    let theirs = task.origins.mails(&vars);
    for source in &check.sources {
        let source = &FactSource {
            theirs: theirs.wrote(source),
            ..source.clone()
        };
        if fact_check::not_given(source, &vars) {
            notes.push(format!(
                "Nothing was chosen for the source '{}', so it was left out.",
                source.name.trim()
            ));
            continue;
        }
        match source.from {
            SourceFrom::Text => {
                let mut one = fact_check::of_text(source, &vars)?;
                // A test on past work compares with the file of then.
                let live = task.execution.trial.is_none();
                let behind = || file_behind(db, task, &source.text, &vars);
                if let Some(now) = live.then(behind).flatten() {
                    one.text = now;
                }
                sources.push(one);
            }
            SourceFrom::File => {
                let place = place_of(db, task, FileAction::Read, &source.text, &vars)?;
                sources.push(fact_check::of_file(&place, source)?);
            }
            SourceFrom::Folder => {
                if about.trim().is_empty() {
                    return Err(nobody(source));
                }
                let place = place_of(db, task, FileAction::List, &source.text, &vars)?;
                let (found, left) = fact_check::of_folder(&place.path, source, &about)?;
                sources.extend(found);
                notes.extend(left);
            }
            SourceFrom::Mail => {
                let whose = crate::prompt::render_prompt_strict(&source.text, &vars)?;
                let whose = if whose.trim().is_empty() {
                    &about
                } else {
                    &whose
                };
                if whose.trim().is_empty() {
                    return Err(nobody(source));
                }
                sources.extend(mails(db, &task.workflow_id, source, whose)?);
            }
        }
    }
    let evidence = Evidence {
        about,
        sources,
        rules: check.rules.clone(),
        pass: check.pass.clone(),
    };
    Ok((evidence, notes))
}

fn nobody(source: &FactSource) -> String {
    format!(
        "It is not known whom the text is about, so nothing was looked up in '{}'.",
        source.name
    )
}

/// The place of a source, by the same rules as a File step.
fn place_of(
    db: &SqliteDb,
    task: &TaskInput,
    action: FileAction,
    path: &str,
    vars: &HashMap<String, String>,
) -> Result<crate::file_step::Place, String> {
    let mut node = task.node.clone();
    node.kind = NodeKind::File;
    node.config.file = Some(FileWork {
        action,
        path: path.into(),
        ..FileWork::default()
    });
    Ok(steps::file_place(db, &task.for_node(&node), vars)?.0)
}

/// The text of a file as it is now, when a source is the result of a step that
/// read this file. `None`: it is something else, or the file cannot be read.
/// Then an exact approval says so itself.
fn file_behind(
    db: &SqliteDb,
    task: &TaskInput,
    template: &str,
    vars: &HashMap<String, String>,
) -> Option<String> {
    let name = template.trim().strip_prefix("{{")?.strip_suffix("}}")?;
    let id = name.trim().strip_prefix("node.")?;
    let id = id.strip_suffix(".output").unwrap_or(id);
    let workflow = db.get_run_workflow(&task.run_id).ok().flatten()?;
    let workflow = crate::worktree::bind(&workflow, task.execution.worktree.as_ref());
    let node = workflow.nodes.iter().find(|node| node.id == id)?;
    let work = node.config.file.as_ref()?;
    if node.kind != NodeKind::File || work.action != FileAction::Read {
        return None;
    }
    let (place, _) = steps::file_place(db, &task.for_node(node), vars).ok()?;
    Some(crate::file_step::read(&place).ok()?.text)
}

// --- mails

/// The mails of a person, in the mailbox that this workflow watches.
fn mails(
    db: &SqliteDb,
    workflow_id: &str,
    source: &FactSource,
    whose: &str,
) -> Result<Vec<Source>, String> {
    let watchers = db.list_watchers().map_err(|error| error.to_string())?;
    let mut boxes: Vec<Mailbox> = Vec::new();
    for watcher in watchers {
        let own = watcher.workflow_id == workflow_id
            && watcher.kind == crate::schedule::WatcherKind::NewMail;
        if let Some(mailbox) = watcher.mailbox.filter(|one| own && !boxes.contains(one)) {
            boxes.push(mailbox);
        }
    }
    if boxes.is_empty() {
        return Err(format!(
            "The source '{}' reads the mailbox that starts this workflow, and there is none. Let a new mail start the workflow, or take this source out.",
            source.name
        ));
    }
    let work = async {
        let mut found = Vec::new();
        for mailbox in &boxes {
            found.extend(mails_in(db, mailbox, source, whose).await?);
        }
        Ok::<_, String>(found)
    };
    let read = || {
        let runtime = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .map_err(|error| error.to_string())?;
        runtime.block_on(async {
            let late = || "The mail server takes too long.".to_string();
            (tokio::time::timeout(MAIL_PATIENCE, work).await).map_err(|_| late())?
        })
    };
    // Its own thread: the caller can be one that may not wait.
    std::thread::scope(|scope| scope.spawn(read).join())
        .unwrap_or_else(|_| Err("The mails could not be read.".into()))
        .map_err(|problem| format!("The source '{}' cannot be read: {problem}", source.name))
}

async fn mails_in(
    db: &SqliteDb,
    mailbox: &Mailbox,
    source: &FactSource,
    whose: &str,
) -> Result<Vec<Source>, String> {
    let signs = |c: char| matches!(c, '<' | '>' | '(' | ')' | '"' | ',' | ';');
    let words = || whose.split(|c: char| c.is_whitespace() || signs(c));
    let address = words().find(|word| word.contains('@'));
    let names: Vec<&str> = words().filter(|word| !word.contains('@')).collect();
    let names = names.join(" ");
    let (mut opened, heads) = Opened::newest(db, mailbox).await?;
    let theirs = |head: &Head| {
        address.is_some_and(|address| head.address.eq_ignore_ascii_case(address))
            || crate::claims::mentions(&format!("{} {}", head.from, head.subject), &names)
    };
    let (own, others): (Vec<_>, Vec<_>) = heads.into_iter().partition(|(_, head)| theirs(head));
    let mut found = Vec::new();
    let own = own.into_iter().take(MAIL_FOUND).map(|one| (one, true));
    let others = others.into_iter().take(MAIL_OTHERS);
    for ((id, head), sure) in own.chain(others.map(|one| (one, false))) {
        let Some(mail) = opened.mail(&id).await? else {
            continue;
        };
        if !sure && !crate::claims::mentions(&mail.text, &names) {
            continue;
        }
        let at = head.at.parse::<chrono::DateTime<chrono::Utc>>().ok();
        found.push(Source {
            name: format!("{}: {}", source.name, or_unnamed(&head.subject)),
            text: format!("{}\n\n{}", mail.subject, mail.text),
            at: at.map(fact_check::local),
            by: Some(head.from).filter(|from| !from.is_empty()),
            // Anybody can write a mail, so none confirms anything.
            theirs: true,
            ..Source::default()
        });
    }
    if let Opened::Server(session) = opened {
        session.end().await;
    }
    Ok(found)
}

/// A mailbox that is open for reading, wherever it is.
enum Opened<'a> {
    Server(mailbox::Open),
    Outlook(crate::outlook::Reading<'a>),
}

impl<'a> Opened<'a> {
    /// With its newest mails, newest first, each with the name to read it by.
    async fn newest(
        db: &'a SqliteDb,
        mailbox: &Mailbox,
    ) -> Result<(Self, Vec<(String, Head)>), String> {
        if mailbox.is_outlook() {
            let reading = crate::outlook::Reading::open(db, mailbox)?;
            let heads = reading.heads(MAIL_HEADS as usize).await?;
            return Ok((Self::Outlook(reading), heads));
        }
        let (mut session, place) = mailbox::open(mailbox).await?;
        let numbers = session.newest(place, MAIL_HEADS).await?;
        let mut heads = session.heads(&numbers).await?;
        heads.reverse();
        let named = heads.into_iter().map(|head| (head.uid.to_string(), head));
        Ok((Self::Server(session), named.collect()))
    }

    async fn mail(&mut self, id: &str) -> Result<Option<mailbox::Mail>, String> {
        match self {
            Self::Server(session) => match id.parse() {
                Ok(number) => session.mail(number, false).await,
                Err(_) => Ok(None),
            },
            Self::Outlook(reading) => reading.mail(id).await,
        }
    }
}

fn or_unnamed(subject: &str) -> &str {
    if subject.trim().is_empty() {
        "(no subject)"
    } else {
        subject.trim()
    }
}

// --- the words that go out

/// A check of this run that came before, with its sources as they are now.
struct Known {
    node_id: String,
    step: String,
    draft: String,
    /// The values that the checked text is made of.
    reads: Vec<String>,
    passed: bool,
    evidence: Option<(Evidence, String)>,
}

/// The checks that count for the steps after an approval.
#[derive(Default)]
pub(super) struct Facts {
    known: Vec<Known>,
    /// Why a source of one of them could not be read again.
    unread: HashMap<String, String>,
}

/// One text with single spaces, to find it again in the words of a step.
fn plain(text: &str) -> String {
    text.split_whitespace().collect::<Vec<_>>().join(" ")
}

fn value_name(name: &str) -> String {
    name.strip_suffix(".output").unwrap_or(name).to_string()
}

impl Facts {
    pub fn before(
        db: &SqliteDb,
        run_id: &str,
        workflow: &Workflow,
        rows: &[StoredNodeResult],
        before: &HashSet<String>,
        task: &dyn Fn(&Node) -> TaskInput,
    ) -> Self {
        let mut facts = Self::default();
        for node in workflow
            .nodes
            .iter()
            .filter(|node| before.contains(&node.id))
        {
            let change = node.config.data.as_ref();
            let Some(change) = change.filter(|change| change.check().is_some()) else {
                continue;
            };
            let row = rows.iter().rev().find(|row| row.node_id == node.id);
            let Some(row) = row.filter(|row| row.status == "succeeded") else {
                continue;
            };
            let task = task(node);
            let Ok(draft) = draft_of(db, &task) else {
                continue;
            };
            let step = sending::step_name(node);
            let evidence = match gather(db, &task) {
                Ok((evidence, _)) => db
                    .keep_evidence(run_id, &node.id, &evidence)
                    .ok()
                    .map(|name| (evidence, name)),
                Err(problem) => {
                    let why = format!("“{step}” could not look at its sources again. {problem}");
                    facts.unread.insert(node.id.clone(), why);
                    let name = checked_in(row).map(|(_, name)| name).unwrap_or_default();
                    let kept = db.evidence(run_id, &node.id, &name).ok().flatten();
                    kept.map(|evidence| (evidence, name))
                }
            };
            let reads = crate::prompt::referenced_variables(&change.source);
            facts.known.push(Known {
                node_id: node.id.clone(),
                step,
                draft: plain(&draft),
                reads: reads.iter().map(|name| value_name(name)).collect(),
                passed: row.stdout == "PASS",
                evidence,
            });
        }
        facts
    }

    /// Which checks looked at the words that this step sends.
    pub fn on(&self, node: &Node, planned: &Planned) -> Vec<usize> {
        if self.known.is_empty() {
            return Vec::new();
        }
        let words = plain(&planned.outgoing());
        let used: HashSet<String> = crate::workflow::templates_of(node)
            .iter()
            .flat_map(|template| crate::prompt::referenced_variables(template))
            .map(|name| value_name(&name))
            .collect();
        let covers = |known: &Known| {
            (!known.draft.is_empty() && words.contains(&known.draft))
                || known.reads.iter().any(|name| used.contains(name))
        };
        let all = self.known.iter().enumerate();
        all.filter(|(_, known)| covers(known))
            .map(|(index, _)| index)
            .collect()
    }

    /// Why one of these checks cannot be made again now.
    pub fn unread(&self, which: &[usize]) -> Option<&String> {
        let known = which.iter().filter_map(|index| self.known.get(*index));
        known
            .filter_map(|known| self.unread.get(&known.node_id))
            .next()
    }

    /// Compare the words of an action with the sources of these checks.
    pub fn check(&self, which: &[usize], planned: &mut Planned) {
        let words = planned.outgoing();
        for known in which.iter().filter_map(|index| self.known.get(*index)) {
            let Some((evidence, name)) = &known.evidence else {
                continue;
            };
            planned.checks.push(TextCheck {
                node_id: known.node_id.clone(),
                step: known.step.clone(),
                report: evidence.check(&words),
                pass: evidence.pass.clone(),
                evidence: name.clone(),
                allowed: Vec::new(),
            });
        }
        if which.is_empty() && !words.trim().is_empty() {
            if let Some(known) = self.known.last() {
                planned.limits.push(format!(
                    "“{}” did not check these words, because they are not the text that it read.",
                    known.step
                ));
            }
        }
    }

    /// The checks that let the text through and would stop it now.
    pub fn changed(&self, actions: &[Planned]) -> Vec<String> {
        let stopped = |known: &&Known| {
            known.passed
                && (actions.iter().flat_map(|action| &action.checks))
                    .any(|check| check.node_id == known.node_id && !check.open().is_empty())
        };
        let known = self.known.iter().filter(stopped);
        known.map(|known| known.node_id.clone()).collect()
    }
}

/// Why words that a person approved are not true any more. `Err`: a source
/// could not be read.
pub(super) fn no_longer(
    db: &SqliteDb,
    workflow: &Workflow,
    approved: &Planned,
    task: &dyn Fn(&Node) -> TaskInput,
) -> Result<Option<String>, String> {
    let words = approved.outgoing();
    for check in &approved.checks {
        let node = workflow.nodes.iter().find(|node| node.id == check.node_id);
        let node = node.ok_or("The step that checked the facts is gone.")?;
        let (evidence, _) = gather(db, &task(node))?;
        let mut now = TextCheck {
            report: evidence.check(&words),
            ..check.clone()
        };
        // A reason counts for what the person saw, and not for something new.
        now.allowed
            .retain(|one| check.report.agrees_on(&now.report, &one.key));
        if let Some(problem) = fact_check::why_not(&now.report, &now.open()) {
            return Ok(Some(problem.why));
        }
    }
    Ok(None)
}

/// The same for a step that no exact approval showed. What its check found is
/// known to whoever let it go on. Something new stops it.
pub(super) fn new_problem(
    db: &SqliteDb,
    task: &TaskInput,
    workflow: &Workflow,
    rows: &[StoredNodeResult],
) -> Result<Option<String>, String> {
    let checked = |node: &&Node| {
        let row = rows.iter().rev().find(|row| row.node_id == node.id);
        row.and_then(checked_in).is_some()
    };
    let before = exact::upstream(workflow, &task.node.id);
    if !(workflow.nodes.iter().filter(checked)).any(|node| before.contains(&node.id)) {
        return Ok(None);
    }
    let Some(mut planned) = exact::plan(db, task)? else {
        return Ok(None);
    };
    let then: HashMap<String, String> = (rows.iter())
        .filter_map(|row| Some((row.node_id.clone(), checked_in(row)?.1)))
        .collect();
    let facts = Facts::before(db, &task.run_id, workflow, rows, &before, &|node| {
        task.for_node(node)
    });
    let on = facts.on(&task.node, &planned);
    if on.is_empty() {
        return Ok(None);
    }
    if let Some(problem) = facts.unread(&on) {
        return Err(problem.clone());
    }
    let words = planned.outgoing();
    facts.check(&on, &mut planned);
    for check in &planned.checks {
        let name = then.get(&check.node_id).map_or("", String::as_str);
        let known = db.evidence(&task.run_id, &check.node_id, name);
        let known = known.ok().flatten().map(|evidence| {
            let report = evidence.check(&words);
            let problems = report.problems(&evidence.pass);
            (report, problems)
        });
        let mut open = check.open();
        open.retain(|one| {
            !known.as_ref().is_some_and(|(report, problems)| {
                problems.iter().any(|old| old.key == one.key)
                    && report.agrees_on(&check.report, &one.key)
            })
        });
        if let Some(problem) = fact_check::why_not(&check.report, &open) {
            return Ok(Some(problem.why));
        }
    }
    Ok(None)
}
