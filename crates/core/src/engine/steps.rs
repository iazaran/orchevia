//! Steps without a program (v1.2.0): Web request, Change data, Wait, Send a
//! message and File.

use super::*;
use crate::workflow::Workflow;
use std::path::Path;
use std::time::SystemTime;

/// A step's text in a message. Chat services refuse longer ones.
const MAX_MESSAGE_CHARS: usize = 3_500;
const MAX_TITLE_CHARS: usize = 150;
/// How often a run looks again when others take its new items.
const MAX_CLAIMS: usize = 5;

/// What this computer lacks for a step, before a run starts.
pub(crate) fn missing_setup(db: &SqliteDb, node: &Node) -> Option<(&'static str, String)> {
    match node.kind {
        NodeKind::Http => {
            let name = node.config.http.as_ref()?.auth.as_ref()?.key().trim();
            let known = crate::keys::list(db).unwrap_or_default();
            (!known.iter().any(|key| key.name == name)).then(|| {
                (
                    "key-missing",
                    format!("The key '{name}' is not saved on this computer. Add it in Settings under Keys."),
                )
            })
        }
        NodeKind::Message => {
            let to = node.config.send_to.as_deref().unwrap_or("").trim();
            let known = to.is_empty() || to == "inbox" || crate::notify::has_service(db, to);
            (!known).then(|| {
                (
                    "message-service-missing",
                    "The service this message goes to is not set up on this computer. Choose another one in the step.".into(),
                )
            })
        }
        _ => None,
    }
}

/// A row that shows the step at work, and the one place that closes it.
struct Live<'a> {
    db: &'a SqliteDb,
    task: &'a TaskInput,
    id: Option<i64>,
    started: Instant,
}

impl<'a> Live<'a> {
    fn start(db: &'a SqliteDb, task: &'a TaskInput) -> Self {
        Self {
            db,
            task,
            id: db.start_node_result(&task.run_id, &task.node.id, 1).ok(),
            started: Instant::now(),
        }
    }

    fn note(&self, name: &str, value: &serde_json::Value) {
        if let Some(id) = self.id {
            let _ = self.db.merge_result_metadata(id, name, value);
        }
    }

    fn finish(self, row: NewNodeResult<'_>) {
        let row = NewNodeResult {
            run_id: &self.task.run_id,
            node_id: &self.task.node.id,
            duration_ms: self.started.elapsed().as_millis().min(u128::from(u64::MAX)) as u64,
            ..row
        };
        persist_command_result(self.db, self.id, row);
    }

    fn succeed(self, text: &str, about: &serde_json::Value) -> TaskOutcome {
        self.finish(NewNodeResult {
            stdout: text,
            structured_json: &about.to_string(),
            ..NewNodeResult::simple("", "", "succeeded", Some(0), None)
        });
        TaskOutcome::Succeeded
    }

    fn fail(self, problem: &str) -> TaskOutcome {
        self.finish(NewNodeResult::simple("", "", "failed", None, Some(problem)));
        TaskOutcome::Failed
    }

    fn cancel(self) -> TaskOutcome {
        let note = Some("Cancelled by user.");
        self.finish(NewNodeResult::simple("", "", "cancelled", None, note));
        TaskOutcome::Cancelled
    }

    fn vars(&self) -> Result<HashMap<String, String>, String> {
        let task = self.task;
        build_vars(
            self.db,
            &task.workflow_id,
            &task.workflow_name,
            &task.run_id,
            &task.inputs,
        )
        .map_err(|error| error.to_string())
    }
}

pub(super) async fn web_request(
    db: &SqliteDb,
    task: &TaskInput,
    flag: &Arc<AtomicBool>,
) -> TaskOutcome {
    let live = Live::start(db, task);
    let vars = match live.vars() {
        Ok(vars) => vars,
        Err(problem) => return live.fail(&problem),
    };
    let Some(request) = &task.node.config.http else {
        return live.fail("This step has no address.");
    };
    let retry = task.node.config.retry.as_ref();
    let result = crate::web_request::send(
        request,
        &vars,
        integration_timeout(task),
        retry.map_or(1, |r| r.max_attempts.clamp(1, 10)),
        |attempt| {
            retry.map_or(Duration::ZERO, |r| {
                retry_delay(r.delay_ms.min(60_000), r.backoff, attempt)
            })
        },
        flag,
        crate::web_request::Reach {
            typed: !task.origins.choose_host(&request.url),
            only_reads: task.execution.options.rehearsal
                && task.node.config.only_reads != Some(true),
        },
    )
    .await;
    let (answer, problem) = match result {
        Ok(answer) => (Some(answer), None),
        Err(failed) if failed.cancelled => return live.cancel(),
        Err(failed) => (failed.answer.map(|answer| *answer), Some(failed.message)),
    };
    let about = answer.as_ref().map_or(serde_json::json!({}), |answer| {
        serde_json::json!({ "http": {
            "method": request.method.name(),
            "status": answer.status,
            "contentType": answer.content_type,
            "tries": answer.tries,
        }})
    });
    let text = answer.as_ref().map(|a| a.text.clone()).unwrap_or_default();
    let cut = answer.as_ref().is_some_and(|a| a.cut) || text.chars().count() > MAX_STREAM_CHARS;
    let note = answer.as_ref().and_then(|a| a.note);
    let failed = problem.is_some();
    live.finish(NewNodeResult {
        stdout: &truncate_chars(text),
        stderr: match note {
            Some(note) => note,
            None if cut => {
                "The answer was too long and is cut off. Ask for less, for example with a limit in the address."
            }
            None => "",
        },
        structured_json: &about.to_string(),
        ..NewNodeResult::simple(
            "",
            "",
            if failed { "failed" } else { "succeeded" },
            (!failed).then_some(0),
            problem.as_deref(),
        )
    });
    if failed {
        TaskOutcome::Failed
    } else {
        TaskOutcome::Succeeded
    }
}

pub(super) async fn change_data(db: &Arc<SqliteDb>, task: &TaskInput) -> TaskOutcome {
    let live = Live::start(db, task);
    let vars = match live.vars() {
        Ok(vars) => vars,
        Err(problem) => return live.fail(&problem),
    };
    let Some(change) = task.node.config.data.clone() else {
        return live.fail("This step has nothing to change.");
    };
    let remembers = change
        .changes
        .iter()
        .any(|op| matches!(op, crate::data::DataOp::New { .. }));
    let (workflow_id, node_id, run_id) = (
        task.workflow_id.clone(),
        task.node.id.clone(),
        task.run_id.clone(),
    );
    let keeps = remembers && !task.execution.options.practice();
    // A long list takes a moment, and other steps go on meanwhile.
    let work = tokio::task::spawn_blocking({
        let db = Arc::clone(db);
        move || -> Result<crate::data::Changed, String> {
            for _ in 0..MAX_CLAIMS {
                let seen = if remembers {
                    db.seen_items(&workflow_id, &node_id, &run_id)
                        .map_err(|error| error.to_string())?
                } else {
                    HashSet::new()
                };
                let changed = crate::data::run(&change, &vars, &|key| {
                    seen.contains(&crate::db::seen_key(key))
                })?;
                if !keeps {
                    return Ok(changed);
                }
                if changed.fresh.len() > crate::db::MAX_SEEN_ITEMS {
                    return Err(format!(
                        "This list has {} new items, and a step can remember {}. Add 'Keep the first few' after 'Keep only new items': the next runs get the rest.",
                        changed.fresh.len(),
                        crate::db::MAX_SEEN_ITEMS
                    ));
                }
                let kept = db.claim_items(&workflow_id, &node_id, &run_id, &changed.fresh);
                if kept.map_err(|error| error.to_string())? {
                    return Ok(changed);
                }
                // Another run took some of them meanwhile: look again.
            }
            Err(
                "Other runs of this workflow keep taking the same new items. Run it again later."
                    .into(),
            )
        }
    });
    let changed = match work.await {
        Ok(Ok(changed)) => changed,
        Ok(Err(problem)) => return live.fail(&problem),
        Err(_) => return live.fail("The data could not be changed."),
    };
    let about = serde_json::json!({ "data": {
        "remembered": if keeps { changed.fresh.len() } else { 0 },
        "itemsIn": changed.items_in,
        "itemsOut": changed.items_out,
    }});
    live.succeed(&changed.text, &about)
}

pub(crate) fn wait_text(secs: u64) -> String {
    let part = |count: u64, name: &str| {
        (count > 0).then(|| format!("{count} {name}{}", if count == 1 { "" } else { "s" }))
    };
    let parts: Vec<String> = [
        part(secs / 3600, "hour"),
        part(secs / 60 % 60, "minute"),
        part(secs % 60, "second"),
    ]
    .into_iter()
    .flatten()
    .collect();
    parts.join(" ")
}

pub(super) async fn wait(db: &SqliteDb, task: &TaskInput, flag: &Arc<AtomicBool>) -> TaskOutcome {
    let secs = task
        .node
        .config
        .wait_secs
        .unwrap_or(0)
        .min(MAX_TIMEOUT_SECS);
    let live = Live::start(db, task);
    if task.execution.options.dry_run {
        let text = format!("Dry run: this step waits {}.", wait_text(secs));
        return live.succeed(&text, &serde_json::json!({ "simulated": true }));
    }
    // The clock on the wall: time asleep counts, and a person reads it so too.
    let until = SystemTime::now() + Duration::from_secs(secs);
    let shown = chrono::DateTime::<chrono::Utc>::from(until).to_rfc3339();
    live.note("waitUntil", &serde_json::json!(shown));
    while let Ok(left) = until.duration_since(SystemTime::now()) {
        // A clock that was set back must not hold the step for longer.
        if left.is_zero() || live.started.elapsed() >= Duration::from_secs(secs) {
            break;
        }
        if !sleep_interruptible(left.min(Duration::from_millis(500)), flag).await {
            return live.cancel();
        }
    }
    if flag.load(Ordering::SeqCst) {
        return live.cancel();
    }
    let text = format!("Waited {}.", wait_text(secs));
    live.succeed(&text, &serde_json::json!({ "waitUntil": shown }))
}

/// Where a File step works and what it writes there.
fn file_place(
    db: &SqliteDb,
    task: &TaskInput,
    vars: &HashMap<String, String>,
) -> Result<(crate::file_step::Place, String), String> {
    let work = task.node.config.file.clone().unwrap_or_default();
    let folder = command_working_dir(task);
    let mut place = crate::file_step::place(&task.node, &task.origins, vars, folder)?;
    place.no_links(&work)?;
    // The run's own copy of the project, also for a whole path into it. A run
    // that another one started also stays out of the project of that one.
    let above = crate::worktree::above(db, task.execution.nested.as_ref())
        .map_err(|error| error.to_string())?;
    let copies = || task.execution.worktree.iter().chain(&above);
    let copy = place
        .moved(|path| copies().find_map(|worktree| crate::worktree::file_in_copy(worktree, path)));
    // What is only read may come from elsewhere through a link of the project.
    let missing = |copy: &crate::file_step::Place| {
        !work.writes() && !copy.path.exists() && place.path.exists()
    };
    let elsewhere = || {
        let real = crate::paths::real(&place.path);
        real.is_ok_and(|real| !copies().any(|worktree| real.starts_with(&worktree.repo)))
    };
    if let Some(copy) = copy.filter(|copy| !(missing(copy) && elsewhere())) {
        if missing(&copy) {
            return Err(format!(
                "'{}' is not in the run's own copy of the project: Git does not have it, or a step before removed it. Commit it, or keep it outside the project.",
                crate::paths::with_slashes(&place.path)
            ));
        }
        place = copy;
    }
    // A folder of the project is already the one in the copy (`worktree::bind`).
    place.copy = crate::worktree::copy_with(copies(), &place.path);
    place.no_links(&work)?;
    let text = match work.text.filter(|_| work.action.writes()) {
        Some(text) => crate::prompt::render_prompt_strict(&text, vars)?,
        None => String::new(),
    };
    Ok((place, text))
}

/// What a rehearsal says about a file that it does not write.
pub(super) fn file_plan(
    db: &SqliteDb,
    task: &TaskInput,
    vars: &HashMap<String, String>,
) -> Result<(String, String), String> {
    use crate::file_step::FileAction;
    let (place, text) = file_place(db, task, vars)?;
    let work = task.node.config.file.clone().unwrap_or_default();
    let does = match work.action {
        FileAction::Read => "Read",
        FileAction::List => "List the files of",
        FileAction::Save if work.replace => "Save, over the one before,",
        FileAction::Save => "Save the file",
        FileAction::Add => "Add to",
    };
    let path = crate::paths::with_slashes(&place.path);
    Ok((format!("{does} {path}"), text))
}

pub(super) async fn file(
    db: &Arc<SqliteDb>,
    task: &TaskInput,
    flag: &Arc<AtomicBool>,
) -> TaskOutcome {
    use crate::file_step::{self, FileAction};
    if flag.load(Ordering::SeqCst) {
        return TaskOutcome::Cancelled;
    }
    let live = Live::start(db, task);
    let (place, text) = match live.vars().and_then(|vars| file_place(db, task, &vars)) {
        Ok(found) => found,
        Err(problem) => return live.fail(&problem),
    };
    let work = task.node.config.file.clone().unwrap_or_default();
    let guard = file_step::needs_care(&work, &task.origins);
    let (run, node) = (task.run_id.clone(), task.node.id.clone());
    let done = tokio::task::spawn_blocking({
        let db = Arc::clone(db);
        move || {
            // The person can put the file back later (`undo.rs`).
            let follow = |file: &Path| crate::undo::begin_file(&db, &run, &node, file);
            if work.action.writes() && text.trim().is_empty() {
                return Err("The text is empty, so there is nothing to write.".into());
            }
            // Another program can have put a link there since.
            place.no_links(&work)?;
            match work.action {
                FileAction::Read => file_step::read(&place),
                FileAction::List => file_step::list(&place.path),
                FileAction::Save => file_step::save(&place, &text, work.replace, guard, follow),
                FileAction::Add => file_step::add(&place, &text, guard, follow),
            }
        }
    });
    let done = match done.await {
        Ok(Ok(done)) => done,
        Ok(Err(problem)) => return live.fail(&problem),
        Err(_) => return live.fail("The file could not be used."),
    };
    let mut about = serde_json::json!({ "file": {
        "wrote": done.wrote.as_deref().map(crate::paths::with_slashes),
        "rows": done.rows,
    }});
    let folder = done.wrote.as_deref().and_then(Path::parent);
    if let Some(folder) = folder.and_then(|folder| crate::paths::real(folder).ok()) {
        about["outputFolder"] = serde_json::json!(folder);
    }
    live.finish(NewNodeResult {
        stdout: &done.text,
        stderr: &done.note,
        structured_json: &about.to_string(),
        ..NewNodeResult::simple("", "", "succeeded", Some(0), None)
    });
    TaskOutcome::Succeeded
}

/// The title and the text of a message, as they are sent.
pub(super) fn composed(
    task: &TaskInput,
    vars: &HashMap<String, String>,
) -> Result<(String, String), String> {
    let config = &task.node.config;
    let render = |template: Option<&String>| {
        crate::prompt::render_prompt_strict(template.map_or("", String::as_str), vars)
    };
    let title = render(config.subject.as_ref())?;
    let body = render(config.message.as_ref())?;
    let title = match title.split_whitespace().collect::<Vec<_>>().join(" ") {
        title if title.is_empty() => task.workflow_name.clone(),
        title => title,
    };
    let body = shorten(body.trim(), MAX_MESSAGE_CHARS);
    if body.is_empty() {
        return Err("The message is empty, so there is nothing to send.".into());
    }
    Ok((shorten(&title, MAX_TITLE_CHARS), body))
}

pub(super) async fn message(
    db: &Arc<SqliteDb>,
    task: &TaskInput,
    flag: &Arc<AtomicBool>,
) -> TaskOutcome {
    if flag.load(Ordering::SeqCst) {
        return TaskOutcome::Cancelled;
    }
    let live = Live::start(db, task);
    let config = &task.node.config;
    let (title, body) = match live.vars().and_then(|vars| composed(task, &vars)) {
        Ok(message) => message,
        Err(problem) => return live.fail(&problem),
    };
    let to = config.send_to.as_deref().unwrap_or("").trim().to_string();
    let only = match crate::standing::may_get(db, &task.run_id, &to) {
        Ok(crate::standing::MayGet::Named) => None,
        Ok(crate::standing::MayGet::These(these)) => Some(these),
        Ok(crate::standing::MayGet::Changed) => return live.fail(
            "Who gets this message changed after the approval went on by itself. Nothing was sent. Run the workflow again: it asks you first.",
        ),
        Err(error) => return live.fail(&error.to_string()),
    };
    let mut places = Vec::new();
    let mut missed = Vec::new();
    if to.is_empty() || to == "inbox" {
        let shown = {
            let (db, title, body) = (Arc::clone(db), title.clone(), body.clone());
            let run_id = task.run_id.clone();
            tokio::task::spawn_blocking(move || {
                crate::notify::show(&db, "message", &title, &body, Some(&run_id))
            })
            .await
        };
        match shown {
            Ok(Ok(())) => places.push("Inbox".to_string()),
            Ok(Err(problem)) => return live.fail(&problem),
            Err(_) => return live.fail("The message could not be shown."),
        }
    }
    if to != "inbox" {
        let sent = crate::notify::deliver(crate::notify::Message {
            to: (!to.is_empty()).then(|| to.clone()),
            only,
            title,
            body: body.clone(),
            run_id: task.run_id.clone(),
        });
        // Stopping the run stops the tries that are left too.
        match crate::web_request::unless_cancelled(flag, sent).await {
            None => return live.cancel(),
            Some(Ok(sent)) => {
                places.extend(sent.to);
                missed = sent.missed;
            }
            Some(Err(problem)) => return live.fail(&problem),
        }
    }
    let about = serde_json::json!({ "message": { "sentTo": places } });
    live.finish(NewNodeResult {
        stdout: &body,
        stderr: &missed.join("\n"),
        structured_json: &about.to_string(),
        ..NewNodeResult::simple("", "", "succeeded", Some(0), None)
    });
    TaskOutcome::Succeeded
}

fn shorten(text: &str, most: usize) -> String {
    if text.chars().count() <= most {
        return text.to_string();
    }
    let mut short: String = text.chars().take(most - 1).collect();
    short.push('…');
    short
}

/// Everything the steps of a workflow lack on this computer.
pub(super) fn setup_issues(
    db: &SqliteDb,
    workflow: &Workflow,
    done: impl Fn(&Node) -> bool,
) -> Vec<crate::workflow::ValidationIssue> {
    workflow
        .nodes
        .iter()
        .filter(|node| done(node))
        .filter_map(|node| {
            missing_setup(db, node).map(|(code, message)| crate::workflow::ValidationIssue {
                code: code.to_string(),
                message,
                severity: ValidationSeverity::Error,
                node_id: Some(node.id.clone()),
                edge_id: None,
            })
        })
        .collect()
}
