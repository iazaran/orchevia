//! Steps without a program (v1.2.0): Web request, Change data, Wait, Send a
//! message and File.

use super::*;
use crate::actions::{Action, End, Intent, Kind, Look, Start};
use crate::workflow::Workflow;
use std::path::Path;
use std::time::SystemTime;

/// A step's text in a message. Chat services refuse longer ones.
pub(super) const MAX_MESSAGE_CHARS: usize = 3_500;
use crate::exact::MAX_MESSAGE_TITLE as MAX_TITLE_CHARS;
const NOTHING_SENT: &str = "Nothing was sent, because the step stopped before that.";
/// How often a run looks again when others take its new items.
const MAX_CLAIMS: usize = 5;

/// What this computer lacks for a step, before a run starts.
pub(crate) fn missing_setup(db: &SqliteDb, node: &Node) -> Option<(&'static str, String)> {
    match node.kind {
        NodeKind::Http if node.config.app_action.is_some() => {
            super::business_step::missing(db, node.config.app_action.as_ref()?)
        }
        NodeKind::Http if node.config.website.is_some() => {
            let chosen = node.config.website.as_ref()?;
            let id = chosen.export_id.trim();
            // Without a choice, the check of the workflow says so.
            if id.is_empty() || matches!(db.website_export(id), Ok(Some(_))) {
                return None;
            }
            Some(("website-missing", crate::web_export::not_here(&chosen.name)))
        }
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
            if let Some(draft) = &node.config.draft {
                return super::reply_draft::missing(db, draft);
            }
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
pub(super) struct Live<'a> {
    db: &'a SqliteDb,
    task: &'a TaskInput,
    id: Option<i64>,
    started: Instant,
}

impl<'a> Live<'a> {
    pub(super) fn start(db: &'a SqliteDb, task: &'a TaskInput) -> Self {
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

    pub(super) fn finish(self, row: NewNodeResult<'_>) {
        let row = NewNodeResult {
            run_id: &self.task.run_id,
            node_id: &self.task.node.id,
            duration_ms: self.started.elapsed().as_millis().min(u128::from(u64::MAX)) as u64,
            ..row
        };
        self.db.finish_or_note(self.id, row);
    }

    fn succeed(self, text: &str, about: &serde_json::Value) -> TaskOutcome {
        self.finish(NewNodeResult {
            stdout: text,
            structured_json: &about.to_string(),
            ..NewNodeResult::simple("", "", "succeeded", Some(0), None)
        });
        TaskOutcome::Succeeded
    }

    /// An earlier try did it, so the step only says so. Without its answer from
    /// then, a later step that needs it would go on with nothing.
    pub(super) fn repeat(
        self,
        action: &Action,
        said: Option<&str>,
        mut about: serde_json::Value,
    ) -> TaskOutcome {
        let mut note = sending::already(action);
        if said.is_none() {
            if let Some(problem) = sending::needs_answer(self.db, self.task) {
                return self.fail(&problem);
            }
            note.push_str("\nIts answer from then is not known here.");
        }
        about[sending::DONE_BEFORE] = action.id.into();
        self.finish(NewNodeResult {
            stdout: said.unwrap_or_default(),
            stderr: &note,
            structured_json: &about.to_string(),
            ..NewNodeResult::simple("", "", "succeeded", Some(0), None)
        });
        TaskOutcome::Succeeded
    }

    pub(super) fn fail(self, problem: &str) -> TaskOutcome {
        self.finish(NewNodeResult::simple("", "", "failed", None, Some(problem)));
        TaskOutcome::Failed
    }

    pub(super) fn cancel(self) -> TaskOutcome {
        let note = Some("Cancelled by user.");
        self.finish(NewNodeResult::simple("", "", "cancelled", None, note));
        TaskOutcome::Cancelled
    }

    pub(super) fn vars(&self) -> Result<HashMap<String, String>, String> {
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

/// Write down a web request that sends or changes something. `None`: it only
/// reads.
fn web_line(
    sending: &sending::Sending,
    task: &TaskInput,
    request: &crate::web_request::WebRequest,
    letter: Option<&crate::einvoice::Letter>,
) -> Result<Option<Start>, String> {
    let Some(intent) = exact::the_intent(&sending.db, task)? else {
        return Ok(None);
    };
    if let Some(letter) = letter {
        if intent.revision != letter.fingerprint {
            return Err("The file of the e-invoice changed while it was read, so nothing was sent. Go on with the run to send the new one.".into());
        }
        if let Some(before) = sending.elsewhere(Kind::Web, &intent)? {
            return Ok(Some(before));
        }
    }
    // The same change once more leaves everything as it is.
    let look = |one: &Action| {
        if request.method.repeatable() && one.says(Kind::Web, &intent) {
            Look::Harmless
        } else {
            Look::Unknown
        }
    };
    if letter.is_none() {
        return sending.begin(Kind::Web, intent.clone(), look).map(Some);
    }
    let start = sending.begin(Kind::Web, intent.clone(), look)?;
    // Two runs that look at the same moment both find nothing. The one that
    // wrote its line first goes on.
    if let Start::Go(id) = start {
        let before = sending.elsewhere_before(id, Kind::Web, &intent)?;
        if let Some(before) = before {
            sending.end(
                id,
                &End::refused(
                    "Another run was sending the same e-invoice, so this one sent nothing.",
                ),
            );
            return Ok(Some(before));
        }
    }
    Ok(Some(start))
}

fn web_end(result: &Result<crate::web_request::Answer, crate::web_request::Failed>) -> End {
    use crate::web_request::Arrived;
    match result {
        // Forms of web pages answer like this, and so does a page where the
        // person has to sign in first.
        Ok(answer) if answer.is_another_page => End::lost(format!(
            "The service took the request and showed another page of {}. That page does not say whether it worked.",
            answer.address.host_str().unwrap_or_default()
        )),
        Ok(answer) => {
            let (id, url) = sending::named(&answer.text);
            End::answered(id, url)
        }
        Err(failed) => match failed.arrived {
            Arrived::No => End::refused(&failed.message),
            Arrived::Maybe => End::lost(&failed.message),
            Arrived::Yes => End::answered("", ""),
        },
    }
}

pub(super) async fn web_request(
    db: &Arc<SqliteDb>,
    task: &TaskInput,
    flag: &Arc<AtomicBool>,
) -> TaskOutcome {
    let live = Live::start(db, task);
    let mut vars = match live.vars() {
        Ok(vars) => vars,
        Err(problem) => return live.fail(&problem),
    };
    let Some(request) = &task.node.config.http else {
        return live.fail("This step has no address.");
    };
    let letter = match invoicing::letter(db, task, &mut vars) {
        Ok(letter) => letter,
        Err(problem) => return live.fail(&problem),
    };
    let approved = task.approved.as_ref().map(|one| &one.action);
    let sending = sending::Sending::of(db, task);
    let line = match web_line(&sending, task, request, letter.as_ref()) {
        Ok(line) => line,
        Err(problem) => return live.fail(&problem),
    };
    let line = match line {
        Some(Start::Done(action)) => {
            let said = sending.said_then(&action);
            return live.repeat(&action, said.as_deref(), serde_json::json!({}));
        }
        Some(Start::Ask(problem)) => return live.fail(&problem),
        Some(Start::Go(id)) => Some(id),
        None => None,
    };
    let said = approved.map(|action| {
        if action.fields.is_empty() {
            crate::web_request::Said::Text(action.content.clone())
        } else {
            let values = action.fields.iter().map(|field| field.value.clone());
            crate::web_request::Said::Values(values.collect())
        }
    });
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
            only_here: task.privacy(db).is_local(),
        },
        said.as_ref(),
    )
    .await;
    if let Some(id) = line {
        sending.end(id, &web_end(&result));
    }
    let (answer, problem) = match result {
        Ok(answer) => (Some(answer), None),
        Err(failed) if failed.cancelled => return live.cancel(),
        Err(failed) => (failed.answer.map(|answer| *answer), Some(failed.message)),
    };
    let mut about = answer.as_ref().map_or(serde_json::json!({}), |answer| {
        serde_json::json!({ "http": {
            "method": request.method.name(),
            "status": answer.status,
            "contentType": answer.content_type,
            "tries": answer.tries,
        }})
    });
    if let Some(id) = line {
        about[sending::SENT] = id.into();
    }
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

/// Read a website that the person showed. The app opens its window for it.
pub(super) async fn website(
    db: &SqliteDb,
    task: &TaskInput,
    flag: &Arc<AtomicBool>,
) -> TaskOutcome {
    use crate::web_export::{LastRead, Reading, Stop, Why};
    let live = Live::start(db, task);
    let chosen = task.node.config.website.clone().unwrap_or_default();
    let id = chosen.export_id.trim();
    let ready = db
        .website_export_for(id, &chosen.name)
        .and_then(|export| Ok((export, crate::web_export::reader()?)));
    let (export, reader) = match ready {
        Ok(ready) => ready,
        Err(stop) => return live.fail(&stop.message),
    };
    let limit = task
        .node
        .config
        .timeout_secs
        .map_or(crate::web_export::USUAL_TIME, |secs| {
            Duration::from_secs(secs.clamp(1, MAX_TIMEOUT_SECS))
        });
    let retry = task.node.config.retry.as_ref();
    let tries = retry.map_or(1, |retry| retry.max_attempts.clamp(1, 10));
    let mut attempt = 1;
    let read = async {
        loop {
            let read = tokio::time::timeout(limit, reader.read(export.clone())).await;
            let result: Result<Reading, Stop> = read.unwrap_or_else(|_| {
                let time = wait_text(limit.as_secs());
                let message =
                    format!("The website was not read within {time}, the time limit of this step.");
                Err(Stop::new(Why::Failed, message))
            });
            // Only trouble with the network can be over the next time.
            let again = attempt < tries && result.as_ref().is_err_and(|s| s.why == Why::Failed);
            if !again {
                return result;
            }
            if let Some(retry) = retry {
                let delay = retry_delay(retry.delay_ms.min(60_000), retry.backoff, attempt);
                tokio::time::sleep(delay).await;
            }
            attempt += 1;
        }
    };
    // Dropping it closes the window.
    let Some(result) = crate::web_request::unless_cancelled(flag, read).await else {
        return live.cancel();
    };
    let _ = db.remember_website_read(id, &LastRead::of(&result));
    let reading = match result {
        Ok(reading) => reading,
        Err(stop) if stop.why == Why::SignIn => {
            return live.fail(&format!(
                "{} Open Settings, Websites, and choose “Sign in again” for “{}”.",
                stop.message, export.name
            ));
        }
        Err(stop) => return live.fail(&stop.message),
    };
    let text = reading.text(chosen.shape);
    let length = text.chars().count();
    if length > MAX_STREAM_CHARS {
        return live.fail(&format!(
            "The list is too long for one step: {length} characters, and a step holds {MAX_STREAM_CHARS}. Read fewer columns, rows or pages."
        ));
    }
    let about = serde_json::json!({ "website": {
        "name": export.name,
        "rows": reading.rows.len(),
        "pages": reading.pages,
    }});
    live.finish(NewNodeResult {
        stdout: &text,
        stderr: &reading.notes.join("\n"),
        structured_json: &about.to_string(),
        ..NewNodeResult::simple("", "", "succeeded", Some(0), None)
    });
    TaskOutcome::Succeeded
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
    let trial = task.execution.trial.clone();
    let language = task.language_of_results(db);
    // A long list takes a moment, and other steps go on meanwhile.
    let work = tokio::task::spawn_blocking({
        let db = Arc::clone(db);
        move || -> Result<crate::data::Changed, String> {
            for _ in 0..MAX_CLAIMS {
                let seen = match &trial {
                    _ if !remembers => HashSet::new(),
                    // What was new then. Typed values are all new.
                    Some(trial) => match &trial.from_run {
                        Some(run) => {
                            db.seen_items_until(&workflow_id, &node_id, run, Some(trial.at))
                        }
                        None => Ok(HashSet::new()),
                    }
                    .map_err(|error| error.to_string())?,
                    None => (db.seen_items(&workflow_id, &node_id, &run_id))
                        .map_err(|error| error.to_string())?,
                };
                let is_seen = |key: &str| seen.contains(&crate::db::seen_key(key));
                let changed = crate::data::run_in(&change, &vars, &is_seen, language)?;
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

/// The folder of the workflow, for a run that works in the folder of one
/// conversation.
fn shared_folder(task: &TaskInput, folder: Option<&str>) -> Option<String> {
    let folder = folder.filter(|folder| Some(*folder) == task.workspace_dir.as_deref())?;
    crate::chats::folder_of_all(folder).map(|all| all.to_string_lossy().into_owned())
}

/// Where a File step works and what it writes there.
pub(super) fn file_place(
    db: &SqliteDb,
    task: &TaskInput,
    vars: &HashMap<String, String>,
) -> Result<(crate::file_step::Place, String), String> {
    let work = task.node.config.file.clone().unwrap_or_default();
    let folder = command_working_dir(task);
    let in_folder = |folder| crate::file_step::place(&task.node, &task.origins, vars, folder);
    let mut place = in_folder(folder)?;
    if let Some(shared) = shared_folder(task, folder) {
        use crate::file_step::FileAction;
        // A table of all requests is one table, whoever wrote.
        let keeps = matches!(work.action, FileAction::Add | FileAction::Record);
        let reads = matches!(
            work.action,
            FileAction::Read | FileAction::List | FileAction::Invoice
        );
        let other = in_folder(Some(&shared))?;
        if keeps || (reads && !place.path.exists() && other.path.exists()) {
            place = other;
        }
    }
    place.no_links(&work)?;
    let place = in_copy(db, task, &work, place)?;
    let text = match work.own_text() {
        Some(text) => crate::prompt::render_prompt_strict(text, vars)?,
        None => String::new(),
    };
    Ok((place, text))
}

/// The files that a step reads when its path is a value with a list of them.
fn several_files(
    db: &SqliteDb,
    task: &TaskInput,
    vars: &HashMap<String, String>,
) -> Result<Option<Vec<crate::file_step::Place>>, String> {
    let work = task.node.config.file.clone().unwrap_or_default();
    if work.action != crate::file_step::FileAction::Read {
        return Ok(None);
    }
    let folder = command_working_dir(task);
    let listed = crate::file_step::listed_places(&work, &task.origins, vars, folder)?;
    let copied = listed.map(|places| {
        let places = places.into_iter();
        places
            .map(|place| in_copy(db, task, &work, place))
            .collect()
    });
    copied.transpose()
}

/// Read all of them. Nothing is written.
async fn read_files(
    task: &TaskInput,
    live: Live<'_>,
    places: Vec<crate::file_step::Place>,
) -> TaskOutcome {
    if places.is_empty() {
        return live.fail("The list has no file, so there is nothing to read.");
    }
    let keeps_sources = !task.execution.options.practice();
    let done = tokio::task::spawn_blocking(move || {
        // Looked at first: a change in between counts as one.
        let sources: Vec<_> = (places.iter().filter(|_| keeps_sources))
            .filter_map(|place| crate::exact::file_source(&place.path))
            .collect();
        crate::file_step::read_all(&places).map(|done| (done, sources))
    });
    let (done, sources) = match done.await {
        Ok(Ok(done)) => done,
        Ok(Err(problem)) => return live.fail(&problem),
        Err(_) => return live.fail("The files could not be read."),
    };
    let mut about = serde_json::json!({});
    if !sources.is_empty() {
        about["sources"] = serde_json::json!(sources);
    }
    live.finish(NewNodeResult {
        stdout: &done.text,
        stderr: &done.note,
        structured_json: &about.to_string(),
        ..NewNodeResult::simple("", "", "succeeded", Some(0), None)
    });
    TaskOutcome::Succeeded
}

/// The same place in the run's own copy of the project, when it has one.
pub(super) fn in_copy(
    db: &SqliteDb,
    task: &TaskInput,
    work: &crate::file_step::FileWork,
    mut place: crate::file_step::Place,
) -> Result<crate::file_step::Place, String> {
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
    place.no_links(work)?;
    Ok(place)
}

/// What a rehearsal says about a file that it does not write.
pub(super) fn file_plan(
    db: &SqliteDb,
    task: &TaskInput,
    vars: &HashMap<String, String>,
) -> Result<(String, String), String> {
    let found = file_change(db, task, vars)?;
    let path = crate::paths::with_slashes(&found.path);
    Ok((format!("{} {path}", found.does), found.text))
}

/// What a File step that keeps records would add to its table.
pub(super) fn record_plan(
    db: &SqliteDb,
    task: &TaskInput,
    vars: &HashMap<String, String>,
) -> Result<recording::Preview, String> {
    let (place, text) = file_place(db, task, vars)?;
    let work = task.node.config.file.clone().unwrap_or_default();
    recording::preview(db, task, &place, &text, &work)
}

/// Why a test on past work cannot tell what the table of such a step held then.
pub(super) fn unknown_table(db: &SqliteDb, task: &TaskInput) -> Option<&'static str> {
    task.execution.trial.as_ref()?;
    let vars = rehearse::vars_of(db, task).unwrap_or_default();
    let (place, _) = file_place(db, task, &vars).ok()?;
    recording::unknown_table(db, task, &place)
}

/// The e-invoice that a step would make, in the values that later steps use.
pub(super) fn invoice_told(
    db: &SqliteDb,
    task: &TaskInput,
    vars: &HashMap<String, String>,
) -> Result<serde_json::Value, String> {
    let (_, text) = file_place(db, task, vars)?;
    Ok(serde_json::json!(invoicing::told_of(&invoicing::make(
        task, &text
    )?)))
}

/// The rows that such a step is for, also those that are there already.
pub(super) fn record_rows(
    db: &SqliteDb,
    task: &TaskInput,
    vars: &HashMap<String, String>,
) -> Result<recording::Wanted, String> {
    let (place, text) = file_place(db, task, vars)?;
    let work = task.node.config.file.clone().unwrap_or_default();
    recording::wanted(db, task, &place, &text, &work)
}

/// What a File step does.
pub(super) struct FileChange {
    /// The words in front of the path.
    pub does: String,
    pub path: std::path::PathBuf,
    pub text: String,
    /// What a person should know besides.
    pub notes: Vec<String>,
}

/// What a File step does, with which file, and the text.
pub(super) fn file_change(
    db: &SqliteDb,
    task: &TaskInput,
    vars: &HashMap<String, String>,
) -> Result<FileChange, String> {
    use crate::file_step::FileAction;
    let (place, text) = file_place(db, task, vars)?;
    let work = task.node.config.file.clone().unwrap_or_default();
    if work.action == FileAction::MakeInvoice {
        let made = invoicing::make(task, &text)?;
        let over = if work.replace {
            ", over the one before,"
        } else {
            ""
        };
        return Ok(FileChange {
            does: format!("Save the e-invoice “{}”{over} as", made.invoice.title()),
            path: place.path,
            text: made.xml,
            notes: made.notes,
        });
    }
    let does = match work.action {
        FileAction::Read => "Read",
        FileAction::List => "List the files of",
        FileAction::Save if work.replace => "Save, over the one before,",
        FileAction::Save => "Save the file",
        FileAction::Add => "Add to",
        FileAction::Record => "Keep records in",
        FileAction::Invoice => "Check the e-invoices of",
        FileAction::MakeInvoice => "Save the e-invoice",
    };
    Ok(FileChange {
        does: does.into(),
        path: place.path,
        text,
        notes: Vec::new(),
    })
}

/// Write down what is about to be written in a file, unless it is there from an
/// earlier try. `how`: whether it goes over the file that is there, and whether
/// nothing in it may become a formula.
fn file_line(
    sending: &sending::Sending,
    write: &crate::file_step::Text<'_>,
    how: (bool, bool),
    line: &std::cell::Cell<Option<i64>>,
) -> Result<crate::file_step::Go, String> {
    use crate::file_step::Go;
    let intent = Intent {
        target: crate::paths::with_slashes(write.path),
        content: write.text.to_string(),
        revision: write.before.map_or_else(String::new, |at| at.to_string()),
        ..Intent::default()
    };
    let found = std::cell::RefCell::new(None);
    let look = |one: &Action| {
        let text = one.says(Kind::File, &intent).then_some(write.text);
        let (look, path) = earlier::in_file(one, how, text);
        *found.borrow_mut() = path;
        look
    };
    match sending.begin(Kind::File, intent.clone(), look)? {
        Start::Go(id) => {
            line.set(Some(id));
            Ok(Go::Now)
        }
        Start::Done(action) => {
            let path = found.into_inner();
            Ok(Go::Already(path.unwrap_or_else(|| {
                std::path::PathBuf::from(if action.url.is_empty() {
                    action.target
                } else {
                    action.url
                })
            })))
        }
        Start::Ask(problem) => Err(problem),
    }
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
    if file_step::reads_invoices(&task.node) {
        return check_invoices(db, task, live).await;
    }
    match live.vars().and_then(|vars| several_files(db, task, &vars)) {
        Ok(None) => {}
        Ok(Some(places)) => return read_files(task, live, places).await,
        Err(problem) => return live.fail(&problem),
    }
    let (place, text) = match live.vars().and_then(|vars| file_place(db, task, &vars)) {
        Ok(found) => found,
        Err(problem) => return live.fail(&problem),
    };
    let mut told = None;
    let text = if file_step::makes_invoice(&task.node) {
        match invoicing::make(task, &text) {
            Ok(made) => {
                told = Some(invoicing::told_of(&made));
                made.xml
            }
            Err(problem) => return live.fail(&problem),
        }
    } else {
        text
    };
    let text = match &task.approved {
        // It is made from its data again, and must be the same.
        Some(approved) if told.is_some() && approved.action.content != text => {
            return live.fail("The data of the invoice is not the same any more as when it was approved, so nothing was saved.");
        }
        // Rows are made from the entries again, and must be the same.
        Some(approved) if !crate::file_step::keeps_records(&task.node) => {
            approved.action.content.clone()
        }
        _ => text,
    };
    let work = task.node.config.file.clone().unwrap_or_default();
    let guard = file_step::needs_care(&work, &task.origins);
    let (run, node) = (task.run_id.clone(), task.node.id.clone());
    let sending = sending::Sending::of(db, task);
    let step = recording::Step::of(task);
    let keeps_source = !task.execution.options.practice();
    let done = tokio::task::spawn_blocking({
        let db = Arc::clone(db);
        move || {
            let line = std::cell::Cell::new(None);
            let how = (work.replace, guard);
            let ask = |write: file_step::Text<'_>| file_line(&sending, &write, how, &line);
            // The person can put the file back later (`undo.rs`).
            let follow = |file: &Path| crate::undo::begin_file(&db, &run, &node, file);
            let keeps = work.action == FileAction::Record;
            if work.action.writes() && !keeps && text.trim().is_empty() {
                return Err("The text is empty, so there is nothing to write.".into());
            }
            // Another program can have put a link there since.
            place.no_links(&work)?;
            let result = match work.action {
                FileAction::Read => {
                    // Looked at first: a change in between counts as one.
                    let source =
                        (keeps_source.then(|| crate::exact::file_source(&place.path))).flatten();
                    return file_step::read(&place).map(|done| (done, source));
                }
                FileAction::List => return Ok((file_step::list(&place.path)?, None)),
                FileAction::Invoice => return Err("This step has no invoice to read.".into()),
                FileAction::Save | FileAction::MakeInvoice => {
                    file_step::save(&place, &text, work.replace, guard, ask, follow)
                }
                FileAction::Add => file_step::add(&place, &text, guard, ask, follow),
                FileAction::Record => {
                    let done = recording::keep(&sending, &step, &place, &text, &work)?;
                    return Ok((done, None));
                }
            };
            if let Some(id) = line.get() {
                let end = match &result {
                    Ok(done) => {
                        let wrote = done.wrote.as_deref().map(crate::paths::with_slashes);
                        End::answered("", wrote.unwrap_or_default())
                    }
                    Err(problem) => wrote_after_all(&sending.db, id, how, problem),
                };
                sending.end(id, &end);
            }
            result.map(|done| (done, None))
        }
    });
    let (done, source) = match done.await {
        Ok(Ok(done)) => done,
        Ok(Err(problem)) => return live.fail(&problem),
        Err(_) => return live.fail("The file could not be used."),
    };
    let mut about = serde_json::json!({ "file": {
        "wrote": done.wrote.as_deref().map(crate::paths::with_slashes),
        "rows": done.rows,
    }});
    if let Some(kept) = done.kept {
        recording::note(&mut about, kept);
    }
    if let Some(told) = &told {
        invoicing::note(&mut about, told);
    }
    if let Some(source) = source {
        about["sources"] = serde_json::json!([source]);
    }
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

/// Read and check e-invoices. Nothing is written.
async fn check_invoices(db: &Arc<SqliteDb>, task: &TaskInput, live: Live<'_>) -> TaskOutcome {
    let found = match live
        .vars()
        .and_then(|vars| invoicing::find(db, task, &vars))
    {
        Ok(found) => found,
        Err(problem) => return live.fail(&problem),
    };
    let keeps_sources = !task.execution.options.practice();
    let done = tokio::task::spawn_blocking(move || found.check(keeps_sources)).await;
    let done = match done {
        Ok(Ok(done)) => done,
        Ok(Err(problem)) => return live.fail(&problem),
        Err(_) => return live.fail("The e-invoices could not be read."),
    };
    let mut about = serde_json::json!({});
    invoicing::note(&mut about, &done.told);
    if !done.sources.is_empty() {
        about["sources"] = serde_json::json!(done.sources);
    }
    live.finish(NewNodeResult {
        stdout: &done.text,
        stderr: &done.note,
        structured_json: &about.to_string(),
        ..NewNodeResult::simple("", "", "succeeded", Some(0), None)
    });
    TaskOutcome::Succeeded
}

/// What became of a file whose writing broke off.
fn wrote_after_all(db: &SqliteDb, id: i64, (replaces, guard): (bool, bool), problem: &str) -> End {
    let Some(line) = db.outside_action(id).ok().flatten() else {
        return End::lost(problem);
    };
    if !line.whole() {
        return End::lost(problem);
    }
    let way = earlier::way(&line, replaces);
    match crate::file_step::is_there(Path::new(&line.target), way, &line.content, guard) {
        Some(Some(path)) => End::answered("", crate::paths::with_slashes(&path)),
        Some(None) => End::refused(problem),
        None => End::lost(problem),
    }
}

/// Somebody who gets a message.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) struct Receiver {
    pub id: String,
    pub address: String,
    pub name: String,
}

impl Receiver {
    /// The words for this one. A service can get another name or address.
    pub fn gets(self, words: Intent) -> Intent {
        Intent {
            place: crate::actions::digest(&[&self.id, &self.address]),
            part: self.id,
            target: self.name,
            ..words
        }
    }
}

/// Who gets a message to `to` now, without the Inbox of this computer.
pub(super) fn receivers(db: &SqliteDb, to: &str) -> Vec<Receiver> {
    let found = crate::standing::addresses(db, to).unwrap_or_default();
    let named = |(id, address): (String, String)| Receiver {
        name: crate::notify::service_name(db, &id).unwrap_or_else(|| id.clone()),
        id,
        address,
    };
    found.into_iter().map(named).collect()
}

/// The names of everybody who gets it, for a person.
pub(super) fn receiver_names(db: &SqliteDb, to: &str) -> Vec<String> {
    let mut names = Vec::new();
    if to.is_empty() || to == "inbox" {
        names.push("your Inbox".to_string());
    }
    names.extend(receivers(db, to).into_iter().map(|one| one.name));
    names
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
    if let Some(draft) = &task.node.config.draft {
        return super::reply_draft::write(db, task, draft, flag).await;
    }
    if flag.load(Ordering::SeqCst) {
        return TaskOutcome::Cancelled;
    }
    let live = Live::start(db, task);
    let config = &task.node.config;
    let composed = match &task.approved {
        Some(approved) => Ok((
            approved.action.title.clone().unwrap_or_default(),
            approved.action.content.clone(),
        )),
        None => live.vars().and_then(|vars| composed(task, &vars)),
    };
    let (title, body) = match composed {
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
    // Each one has its own line, so that a second try goes only to those that
    // did not get it.
    let sending = sending::Sending::of(db, task);
    let mut places = Vec::new();
    let mut late = Vec::new();
    let mut missed = Vec::new();
    let mut lines: Vec<(String, i64)> = Vec::new();
    let mut now: Vec<(String, String)> = Vec::new();
    let mut asks = None;
    let all = receivers(db, &to);
    if let Some(approved) = task.approved.as_ref().filter(|_| !sending.is_done()) {
        match crate::standing::place_of(db, &to) {
            Ok(place) if place == approved.action.place => {}
            Ok(_) => return live.fail(
                "Who gets this message changed after your yes. Nothing was sent. Go on with the run to look at it again.",
            ),
            Err(error) => return live.fail(&error.to_string()),
        }
    }
    for one in all {
        let allowed = |list: &Vec<(String, String)>| {
            (list.iter()).any(|(id, address)| *id == one.id && *address == one.address)
        };
        if !only.as_ref().is_none_or(allowed) {
            continue;
        }
        let intent = one.clone().gets(Intent {
            title: title.clone(),
            content: body.clone(),
            ..Intent::default()
        });
        // The person saw that the message went out already, and nobody asked
        // them about somebody who was added since.
        if sending.is_done() {
            let doing = sending.doing(Kind::Message);
            match db.all_done(doing, std::slice::from_ref(&intent)) {
                Ok(true) => places.push(one.name),
                Ok(false) => late.push(one.name),
                Err(error) => return live.fail(&error.to_string()),
            }
            continue;
        }
        // Nobody can look whether a message arrived.
        match sending.begin(Kind::Message, intent, |_| Look::Unknown) {
            Ok(Start::Go(id)) => {
                lines.push((one.id.clone(), id));
                now.push((one.id, one.address));
            }
            Ok(Start::Done(_)) => places.push(one.name),
            Ok(Start::Ask(problem)) => asks = Some(problem),
            Err(problem) => {
                for (_, id) in &lines {
                    sending.end(*id, &End::refused(NOTHING_SENT));
                }
                return live.fail(&problem);
            }
        }
    }
    let had = places.len();
    if sending.is_done() {
        places.sort();
        let mut note =
            String::from("An earlier try already sent this message, so it was not sent again.");
        if !late.is_empty() {
            note.push_str(&format!(
                "\nNot sent to these, because they were added later: {}. Start the workflow again to send it to them too.",
                late.join(", ")
            ));
        }
        let about = serde_json::json!({ "message": { "sentTo": places } });
        live.finish(NewNodeResult {
            stdout: &body,
            stderr: &note,
            structured_json: &about.to_string(),
            ..NewNodeResult::simple("", "", "succeeded", Some(0), None)
        });
        return TaskOutcome::Succeeded;
    }
    // Whoever has it got it after the Inbox of this computer.
    if had > 0 && to.is_empty() {
        places.push("Inbox".to_string());
    } else if to.is_empty() || to == "inbox" {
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
    // Without any receiver the app itself says what is wrong with it.
    let nobody = now.is_empty() && had == 0 && asks.is_none() && !to.is_empty();
    if to != "inbox" && (!now.is_empty() || nobody) {
        let sent = crate::notify::deliver(crate::notify::Message {
            to: (!to.is_empty()).then(|| to.clone()),
            // Nobody has a line in the record then, so nobody may get it.
            only: Some(now),
            title,
            body: body.clone(),
            run_id: task.run_id.clone(),
        });
        // Stopping the run stops the tries that are left too.
        match crate::web_request::unless_cancelled(flag, sent).await {
            None => {
                for (_, id) in &lines {
                    sending.end(
                        *id,
                        &End::lost("The run was stopped before the answer came."),
                    );
                }
                return live.cancel();
            }
            Some(Ok(sent)) => {
                close_messages(&sending, &lines, &sent.receipts);
                // The only one that this step names did not get it.
                if !to.is_empty() && sent.to.is_empty() {
                    return live.fail(&sent.missed.join(" "));
                }
                places.extend(sent.to);
                missed = sent.missed;
            }
            Some(Err(problem)) => {
                for (_, id) in &lines {
                    sending.end(*id, &End::refused(&problem));
                }
                return live.fail(&problem);
            }
        }
    }
    if let Some(problem) = asks {
        return live.fail(&problem);
    }
    places.sort();
    let about = serde_json::json!({ "message": { "sentTo": places } });
    live.finish(NewNodeResult {
        stdout: &body,
        stderr: &missed.join("\n"),
        structured_json: &about.to_string(),
        ..NewNodeResult::simple("", "", "succeeded", Some(0), None)
    });
    TaskOutcome::Succeeded
}

/// Close the line of everybody with what the app says about them.
fn close_messages(
    sending: &sending::Sending,
    lines: &[(String, i64)],
    receipts: &[crate::notify::Receipt],
) {
    use crate::notify::Received;
    for (to, id) in lines {
        let receipt = receipts.iter().find(|receipt| receipt.to == *to);
        let end = match receipt.map(|receipt| &receipt.result) {
            Some(Received::Yes) => End::answered("", ""),
            Some(Received::No(problem)) => End::refused(problem),
            Some(Received::Maybe(problem)) => End::lost(problem),
            None => End::lost("The app did not say whether it was sent."),
        };
        sending.end(*id, &end);
    }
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
