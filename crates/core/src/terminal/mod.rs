//! `orchevia run`, `list`, `status` and `mcp`: Orchevia without a window.
//!
//! While the app is open, `run` asks it to do the run and only watches the
//! database, so the app stays the one place that starts work. Without the app,
//! the command executes the run itself, in this process. Either way the run
//! has one owner (see [`crate::ownership`]).

pub mod args;
pub mod for_ais;
pub(crate) mod summary;

use std::collections::{HashMap, HashSet};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;

use tokio::sync::mpsc::UnboundedReceiver;
use tokio::time::Instant;

use crate::db::{RunStatus, SqliteDb, StoredWorkflow};
use crate::engine::{CancellationRegistry, Engine};
use crate::ownership;
use crate::project_files::{self, FileRun, Helpers};
use crate::run_memory::{sensitive_input, strip_controls, without_secrets};
use crate::run_requests::{RequestState, RunRequest, RunTarget};
use crate::workflow::Workflow;
use args::{Invocation, RunArgs, Source, Trust};
use summary::{Progress, RunSummary};

pub const SUCCEEDED: i32 = 0;
pub const FAILED: i32 = 1;
pub const USAGE: i32 = 2;
pub const WAITS: i32 = 3;
pub const NOT_STARTED: i32 = 4;
pub const TIMED_OUT: i32 = 124;
pub const INTERRUPTED: i32 = 130;

/// How often a command looks at the run.
const POLL: Duration = Duration::from_millis(250);
/// How long the open app has to take a request, and then to start the run.
const APP_TAKES: Duration = Duration::from_secs(10);
const APP_STARTS: Duration = Duration::from_secs(60);
/// How long the app has to cancel a run before the command stops waiting.
const APP_CANCELS: Duration = Duration::from_secs(if cfg!(test) { 2 } else { 15 });

/// Whether a saved workflow may run, from what this computer knows.
pub type Check<'a> = &'a (dyn Fn(&SqliteDb, &str) -> Result<(), String> + Sync);

pub struct Terminal<'a> {
    pub db_path: PathBuf,
    pub version: &'a str,
    pub check: Check<'a>,
    /// What the app does at its start and a run here needs too.
    pub prepare: fn(&Arc<SqliteDb>),
    /// One message for each Ctrl+C or request to end.
    pub stop: UnboundedReceiver<()>,
    /// Results. Progress and problems go to `err`.
    pub out: &'a mut (dyn Write + Send),
    pub err: &'a mut (dyn Write + Send),
}

/// Why a command ends early, with its exit code.
struct Failure(i32, String);

impl From<String> for Failure {
    fn from(message: String) -> Self {
        Self(NOT_STARTED, message)
    }
}

impl From<crate::db::DbError> for Failure {
    fn from(error: crate::db::DbError) -> Self {
        Self(NOT_STARTED, error.to_string())
    }
}

type Outcome = Result<i32, Failure>;

/// Why a command stops looking at its run.
#[derive(Clone, Copy, PartialEq, Eq)]
enum Ending {
    /// The run ended or waits for a person.
    Own,
    TimedOut,
    /// Ctrl+C cancelled a run of this command.
    Interrupted,
    /// Ctrl+C ended only the watching.
    Left,
}

enum Asked {
    Started(String),
    /// It started although the person pressed Ctrl+C.
    Left(String),
    Refused(String),
    /// The app closed or did not take the request, which is gone now.
    NoAnswer,
}

/// Where the app keeps its data. The same place as Tauri's `app_data_dir`.
pub fn data_dir() -> Option<PathBuf> {
    const IDENTIFIER: &str = "dev.orchevia.app";
    let folder = |name: &str| {
        std::env::var_os(name)
            .map(PathBuf::from)
            .filter(|path| path.is_absolute())
    };
    let base = if cfg!(windows) {
        folder("APPDATA")?
    } else if cfg!(target_os = "macos") {
        folder("HOME")?.join("Library/Application Support")
    } else {
        folder("XDG_DATA_HOME").or_else(|| Some(folder("HOME")?.join(".local/share")))?
    };
    Some(base.join(IDENTIFIER))
}

/// Say why a command ends without a result. With `json` this is also the one
/// object on stdout, so that a script can read every ending.
pub fn report_problem(
    out: &mut dyn Write,
    err: &mut dyn Write,
    json: bool,
    code: i32,
    message: &str,
) -> i32 {
    let _ = writeln!(err, "{}", strip_controls(message));
    if json {
        let problem = serde_json::json!({ "error": message, "exitCode": code });
        let _ = writeln!(out, "{problem:#}");
        let _ = out.flush();
    }
    code
}

impl Terminal<'_> {
    // A closed pipe (`orchevia list | head`) is no reason to stop a run. Names
    // and output may come from others and must not control the terminal.
    fn say(&mut self, line: &str) {
        let _ = writeln!(self.err, "{}", strip_controls(line));
    }

    fn print(&mut self, text: &str) {
        let _ = writeln!(self.out, "{}", strip_controls(text));
        let _ = self.out.flush();
    }

    fn print_json(&mut self, value: &impl serde::Serialize) {
        match serde_json::to_string_pretty(value) {
            Ok(text) => self.print(&text),
            Err(e) => self.say(&format!("Could not write the result: {e}")),
        }
    }

    /// Do what the command line asks and return the exit code.
    pub async fn execute(&mut self, invocation: Invocation) -> i32 {
        let json = invocation.json();
        let result = match invocation {
            // The caller opens the app itself, and answers other AIs.
            Invocation::Open | Invocation::Mcp => Ok(SUCCEEDED),
            Invocation::Help => {
                self.print(args::HELP.trim_end());
                Ok(SUCCEEDED)
            }
            Invocation::Version => {
                self.print(&format!("orchevia {}", self.version));
                Ok(SUCCEEDED)
            }
            Invocation::List { json } => self.list(json),
            Invocation::Status { run_id, json } => self.status(&run_id, json),
            Invocation::Run(args) => self.run(args).await,
        };
        result.unwrap_or_else(|Failure(code, message)| {
            report_problem(self.out, self.err, json, code, &message)
        })
    }

    fn open(&self) -> Result<SqliteDb, String> {
        ownership::open_for_command(&self.db_path, self.version)
    }

    fn list(&mut self, json: bool) -> Outcome {
        // Looking must not create anything.
        let workflows = if self.db_path.is_file() {
            self.open()?.list_workflows()?
        } else {
            Vec::new()
        };
        if json {
            let workflows: Vec<_> = workflows
                .into_iter()
                .map(|stored| {
                    let mut inputs = stored.definition.inputs;
                    for input in &mut inputs {
                        if sensitive_input(&input.name) {
                            input.default = None;
                        }
                    }
                    serde_json::json!({
                        "id": stored.id,
                        "name": stored.name,
                        "updatedAt": stored.updated_at,
                        "inputs": inputs,
                    })
                })
                .collect();
            self.print_json(&serde_json::json!({ "workflows": workflows }));
        } else if workflows.is_empty() {
            self.say("There are no workflows yet. Open Orchevia to make one.");
        } else {
            for stored in &workflows {
                let inputs: Vec<_> = stored
                    .definition
                    .inputs
                    .iter()
                    .map(|input| {
                        let must = input.required && input.default.is_none();
                        format!("{}{}", input.name, if must { " (required)" } else { "" })
                    })
                    .collect();
                self.print(&stored.name);
                self.print(&format!("  id:     {}", stored.id));
                if !inputs.is_empty() {
                    self.print(&format!("  inputs: {}", inputs.join(", ")));
                }
            }
        }
        Ok(SUCCEEDED)
    }

    fn status(&mut self, run_id: &str, json: bool) -> Outcome {
        let unknown = || Failure(NOT_STARTED, format!("There is no run '{run_id}'."));
        if !self.db_path.is_file() {
            return Err(unknown());
        }
        let db = self.open()?;
        ownership::close_stopped_runs(&db);
        let run = summary::of(&db, run_id)?.ok_or_else(unknown)?;
        if json {
            self.print_json(&run);
            return Ok(SUCCEEDED);
        }
        self.print(&format!("{} ({})", run.workflow_name, run.run_id));
        for step in &run.steps {
            let time = match step.duration_ms {
                0 => String::new(),
                ms => format!(" ({})", summary::duration(ms)),
            };
            self.print(&format!("  {}: {}{time}", step.name, step.status));
        }
        self.print(&run.headline());
        if let Some(result) = &run.result {
            self.print(&format!("\n{result}"));
        }
        Ok(SUCCEEDED)
    }

    async fn run(&mut self, args: RunArgs) -> Outcome {
        let saved = matches!(args.source, Source::Saved(_));
        if saved && !self.db_path.is_file() {
            return Err(Failure::from(
                "There are no workflows yet. Open Orchevia to make one.".to_string(),
            ));
        }
        let db = Arc::new(self.open()?);
        let (target, workflow) = match &args.source {
            Source::Saved(wanted) => {
                let stored = find_workflow(db.list_workflows()?, wanted)?;
                let target = RunTarget::Saved {
                    id: stored.id,
                    updated_at: stored.updated_at,
                };
                (target, stored.definition)
            }
            Source::File(path) => {
                // The helper for a role depends on the CLIs that are here.
                self.get_ready(&db).await?;
                self.trusted_file(&db, path, &args.trust)?
            }
        };
        let inputs = prepare_inputs(&workflow, &args.inputs)?;
        let deadline = args.timeout.map(|limit| Instant::now() + limit);
        let refused = |reason: &str| Failure::from(for_a_log(reason, &workflow, &inputs));

        if ownership::app_is_open(&self.db_path) {
            let request = RunRequest {
                target: target.clone(),
                inputs: inputs.clone(),
                started_by: None,
            };
            match ask_the_app(&self.db_path, &db, &request, &mut self.stop).await? {
                Asked::Started(run_id) if args.wait => {
                    return self.watch(&db, &run_id, deadline, args.json).await;
                }
                Asked::Left(run_id) => {
                    return self.finish(&db, &run_id, Ending::Left, args.json);
                }
                Asked::Refused(reason) => return Err(refused(&reason)),
                Asked::Started(run_id) => {
                    self.say(&format!("Orchevia runs '{}'.", workflow.name));
                    if args.json {
                        self.print_json(&serde_json::json!({
                            "runId": run_id, "workflowId": workflow.id,
                            "workflowName": workflow.name, "status": "running",
                        }));
                    } else {
                        self.print(&run_id);
                    }
                    return Ok(SUCCEEDED);
                }
                Asked::NoAnswer => {}
            }
        }
        if !args.wait {
            return Err(Failure::from(
                "Orchevia is not open, so nothing could continue the run after this command. Open Orchevia first, or leave out --no-wait.".to_string(),
            ));
        }
        if saved {
            (self.check)(&db, &workflow.id)?;
            self.get_ready(&db).await?;
        }
        let checked = target.workflow(&db)?;
        // A run that a stopped process left behind may block its workflow.
        ownership::close_stopped_runs(&db);
        not_interrupted(&mut self.stop)?;

        let cancel = CancellationRegistry::default();
        let run_id = format!("run-{}", uuid::Uuid::new_v4().simple());
        // Before the run exists, so that no Ctrl+C can miss it.
        cancel.flag_for(&run_id);
        let engine = Engine::new(Arc::clone(&db), cancel);
        engine
            .start_run(&checked, &run_id, &inputs)
            .map_err(|e| match e {
                crate::engine::EngineError::Validation(message) => refused(&message),
                other => refused(&other.to_string()),
            })?;
        self.run_here(&db, &engine, checked, run_id, deadline, args.json)
            .await
    }

    /// Do what a run needs first. It takes a moment.
    async fn get_ready(&mut self, db: &Arc<SqliteDb>) -> Result<(), Failure> {
        let (prepare, db) = (self.prepare, Arc::clone(db));
        let work = tokio::task::spawn_blocking(move || prepare(&db));
        tokio::select! {
            biased;
            Some(()) = self.stop.recv() => Err(nothing_started()),
            _ = work => Ok(()),
        }
    }

    /// A file may come from a repository that others write to. It runs only
    /// when the person approved exactly this content of it.
    fn trusted_file(
        &mut self,
        db: &SqliteDb,
        path: &str,
        trust: &Trust,
    ) -> Result<(RunTarget, Workflow), Failure> {
        let path = person_is_in().unwrap_or_default().join(path);
        let (path, text) = project_files::open_to_run(&path)?;
        let helpers = Helpers::of(db)?;
        let run = FileRun::new(path, text, &helpers)?;
        let code = run.code();
        let problem = match trust {
            Trust::Current => None,
            Trust::Code(given) => (!given.eq_ignore_ascii_case(&code))
                .then_some("The code after --trust is for another version of the file."),
            Trust::No => (!run.is_approved(db)?)
                .then_some("You have not trusted this version of the file yet."),
        };
        if let Some(problem) = problem {
            for line in summary::review(&run, |w| project_files::risks(w, &helpers)) {
                self.say(&line);
            }
            return Err(Failure::from(format!(
                "{problem} Read it, then run the command again with --trust={code}"
            )));
        }
        if *trust != Trust::No {
            run.approve(db)?;
        }
        let target = RunTarget::File {
            path: run.path.display().to_string(),
            text: run.text,
            code,
        };
        Ok((target, run.workflow))
    }

    /// Follow a run of the app until it ends or waits for a person.
    async fn watch(
        &mut self,
        db: &SqliteDb,
        run_id: &str,
        deadline: Option<Instant>,
        json: bool,
    ) -> Outcome {
        let gone = || {
            Failure(
                FAILED,
                format!("The run {run_id} is no longer in Orchevia."),
            )
        };
        let workflow = db.get_run_workflow(run_id)?.ok_or_else(gone)?;
        self.say(&format!(
            "Orchevia runs '{}' ({run_id}). Ctrl+C stops watching, not the run.",
            workflow.name
        ));
        let mut progress = Progress::default();
        let mut timed_out: Option<Instant> = None;
        let mut unreadable = 0;
        loop {
            tokio::select! {
                () = tokio::time::sleep(POLL) => {}
                Some(()) = self.stop.recv() => {
                    return self.finish(db, run_id, Ending::Left, json);
                }
            }
            // The app may have closed or crashed.
            ownership::close_stopped_runs(db);
            let run = match db.get_run(run_id) {
                Ok(run) => run.ok_or_else(gone)?,
                // Another process may be busy with the database for a moment.
                Err(_) if unreadable < 40 => {
                    unreadable += 1;
                    continue;
                }
                Err(e) => return Err(Failure(FAILED, e.to_string())),
            };
            unreadable = 0;
            for line in progress.news(db, run_id, &workflow) {
                self.say(&line);
            }
            if !matches!(run.status, RunStatus::Running | RunStatus::Pending) {
                break;
            }
            match timed_out {
                None if deadline.is_some_and(|at| Instant::now() >= at) => {
                    self.say("The time is over. Cancelling the run.");
                    db.request_cancel(run_id)?;
                    timed_out = Some(Instant::now());
                }
                Some(at) if at.elapsed() > APP_CANCELS => break,
                _ => {}
            }
        }
        let ending = timed_out.map_or(Ending::Own, |_| Ending::TimedOut);
        self.finish(db, run_id, ending, json)
    }

    /// Execute a run that was just started in this process.
    async fn run_here(
        &mut self,
        db: &SqliteDb,
        engine: &Engine,
        workflow: Workflow,
        run_id: String,
        deadline: Option<Instant>,
        json: bool,
    ) -> Outcome {
        self.say(&format!(
            "Running '{}' ({run_id}). Ctrl+C cancels it.",
            workflow.name
        ));
        let mut progress = Progress::default();
        let mut ending = Ending::Own;
        let mut stops = 0;
        {
            let work = engine.execute(workflow.clone(), run_id.clone());
            tokio::pin!(work);
            loop {
                tokio::select! {
                    // Ctrl+C first: one that is waiting already must cancel
                    // the run before its first step.
                    biased;
                    Some(()) = self.stop.recv() => {
                        stops += 1;
                        if stops > 1 {
                            ending = Ending::Interrupted;
                            // Dropping the work ends what is left of it.
                            crate::process::terminate_all_process_groups();
                            break;
                        }
                        if ending == Ending::Own {
                            ending = Ending::Interrupted;
                        }
                        self.say("Cancelling the run. Press Ctrl+C again to stop at once.");
                        let _ = engine.cancel_run(&run_id);
                    }
                    () = &mut work => break,
                    () = tokio::time::sleep(POLL) => {}
                }
                for line in progress.news(db, &run_id, &workflow) {
                    self.say(&line);
                }
                cancel_requested(db, engine);
                if ending == Ending::Own && deadline.is_some_and(|at| Instant::now() >= at) {
                    self.say("The time is over. Cancelling the run.");
                    ending = Ending::TimedOut;
                    let _ = engine.cancel_run(&run_id);
                }
            }
        }
        // The app may have asked while the run was about to wait for a person.
        cancel_requested(db, engine);
        if stops > 1 {
            db.close_runs_without_process(|owner| owner != db.owner())?;
        }
        for line in progress.news(db, &run_id, &workflow) {
            self.say(&line);
        }
        let code = self.finish(db, &run_id, ending, json)?;
        tokio::select! {
            () = engine.finish_memory() => {}
            Some(()) = self.stop.recv() => crate::process::terminate_all_process_groups(),
        }
        Ok(code)
    }

    /// Print how the run ended, or why it waits. Only its result, or the JSON
    /// object, goes to stdout.
    fn finish(&mut self, db: &SqliteDb, run_id: &str, ending: Ending, json: bool) -> Outcome {
        let mut run = summary::of(db, run_id)?.ok_or_else(|| {
            Failure(
                FAILED,
                format!("The run {run_id} is no longer in Orchevia."),
            )
        })?;
        let code = match (run.status, ending) {
            (_, Ending::Left) => INTERRUPTED,
            (RunStatus::Succeeded, _) => SUCCEEDED,
            (RunStatus::Paused, _) => WAITS,
            (_, Ending::Interrupted) => INTERRUPTED,
            // Never for a run that may still be at work.
            (RunStatus::Cancelled, Ending::TimedOut) => TIMED_OUT,
            _ => FAILED,
        };
        let headline = match (run.status, ending) {
            (RunStatus::Running | RunStatus::Pending, Ending::Left) => {
                format!("Orchevia continues the run. See orchevia status {run_id}")
            }
            (RunStatus::Running | RunStatus::Pending, Ending::TimedOut) => {
                let still = format!(
                    "The run {run_id} could not be cancelled in time. It still works in the app: open Orchevia, then Runs."
                );
                run.error = Some(still.clone());
                still
            }
            _ => run.headline(),
        };
        self.say(&headline);
        if json {
            #[derive(serde::Serialize)]
            #[serde(rename_all = "camelCase")]
            struct Finished {
                #[serde(flatten)]
                run: RunSummary,
                exit_code: i32,
            }
            self.print_json(&Finished {
                run,
                exit_code: code,
            });
        } else if let Some(result) = &run.result {
            self.print(result);
        }
        Ok(code)
    }
}

/// Whether Ctrl+C came while nothing was waiting for it.
fn not_interrupted(stop: &mut UnboundedReceiver<()>) -> Result<(), Failure> {
    match stop.try_recv() {
        Ok(()) => Err(nothing_started()),
        Err(_) => Ok(()),
    }
}

/// Hand the run to the open app.
async fn ask_the_app(
    db_path: &Path,
    db: &SqliteDb,
    request: &RunRequest,
    stop: &mut UnboundedReceiver<()>,
) -> Result<Asked, Failure> {
    not_interrupted(stop)?;
    let id = db.ask_for_run(request, APP_TAKES)?;
    let asked = Instant::now();
    let mut stopped = false;
    loop {
        tokio::select! {
            () = tokio::time::sleep(POLL) => {}
            Some(()) = stop.recv() => {
                if db.withdraw_run_request(&id)? {
                    return Err(nothing_started());
                }
                // Too late: wait for the id, to tell where the run is.
                stopped = true;
            }
        }
        let open = ownership::app_is_open(db_path);
        match db.run_request_state(&id)? {
            RequestState::Started(run_id) => {
                db.forget_run_request(&id)?;
                return Ok(if stopped {
                    Asked::Left(run_id)
                } else {
                    Asked::Started(run_id)
                });
            }
            RequestState::Refused(reason) => {
                db.forget_run_request(&id)?;
                return Ok(Asked::Refused(reason));
            }
            RequestState::Waiting if !open || asked.elapsed() > APP_TAKES => {
                // Only a request that is certainly gone may run here.
                if !db.withdraw_run_request(&id)? {
                    continue;
                }
                if open {
                    return Err(Failure::from(
                        "Orchevia is open but does not answer. Restart it, then try again."
                            .to_string(),
                    ));
                }
                return Ok(Asked::NoAnswer);
            }
            RequestState::Waiting => {}
            RequestState::Taken if open && asked.elapsed() < APP_STARTS => {}
            RequestState::Taken | RequestState::Gone => {
                return Err(Failure::from(
                    "Orchevia did not say whether the run started. Open it and look in Runs."
                        .to_string(),
                ));
            }
        }
    }
}

fn nothing_started() -> Failure {
    Failure(INTERRUPTED, "Nothing was started.".into())
}

/// Why a run did not start, without secrets. The text may name the value of an
/// input as the engine reads it, for example with the full path of a file.
fn for_a_log(reason: &str, workflow: &Workflow, inputs: &HashMap<String, String>) -> String {
    let (values, _) = Engine::resolve_run_inputs(workflow.inputs.iter(), inputs, false);
    without_secrets(reason, &values)
}

/// Cancel the runs of this process that the app or another command asked for.
/// Tells whether there are any, as a run needs a moment to stop.
pub fn cancel_requested(db: &SqliteDb, engine: &Engine) -> bool {
    let runs = db.runs_to_cancel().unwrap_or_default();
    for run_id in &runs {
        let _ = engine.cancel_run(run_id);
    }
    !runs.is_empty()
}

/// By id, then by exact name, then by name in any case.
fn find_workflow(workflows: Vec<StoredWorkflow>, wanted: &str) -> Result<StoredWorkflow, String> {
    let lower = wanted.trim().to_lowercase();
    let tests: [&dyn Fn(&StoredWorkflow) -> bool; 3] =
        [&|w| w.id == wanted, &|w| w.name == wanted, &|w| {
            w.name.trim().to_lowercase() == lower
        }];
    for matches in tests {
        let found: Vec<_> = workflows.iter().filter(|w| matches(w)).collect();
        match found.as_slice() {
            [] => {}
            [one] => return Ok((*one).clone()),
            several => {
                let ids: Vec<_> = several.iter().map(|w| w.id.as_str()).collect();
                return Err(format!(
                    "{} workflows have the name '{wanted}'. Use an id: {}.",
                    several.len(),
                    ids.join(", ")
                ));
            }
        }
    }
    Err(format!(
        "There is no workflow '{wanted}'. See orchevia list."
    ))
}

/// Check the names, and read a file or folder relative to where the person is.
/// The engine checks the values, as for every run.
fn prepare_inputs(
    workflow: &Workflow,
    given: &[(String, String)],
) -> Result<HashMap<String, String>, String> {
    let here = person_is_in();
    // As the start form does: what is not given has its default, or is blank.
    let mut inputs: HashMap<_, _> = workflow
        .inputs
        .iter()
        .map(|input| {
            (
                input.name.clone(),
                input.default.clone().unwrap_or_default(),
            )
        })
        .collect();
    let mut again: HashSet<&String> = HashSet::new();
    for (name, value) in given {
        let Some(input) = workflow.inputs.iter().find(|input| input.name == *name) else {
            let known: Vec<_> = workflow.inputs.iter().map(|i| i.name.as_str()).collect();
            return Err(if known.is_empty() {
                format!("'{}' has no inputs.", workflow.name)
            } else {
                format!(
                    "'{}' has no input '{name}'. Its inputs are: {}.",
                    workflow.name,
                    known.join(", ")
                )
            });
        };
        let near = |path: &str| {
            let here = here.as_deref()?;
            existing_path(here, path)
        };
        if input.path_kind() == Some("files") {
            // Given more than once, it has all of them.
            let mut files = match again.contains(name) {
                true => inputs
                    .get(name)
                    .map_or_else(Vec::new, |known| input.paths_in(known)),
                false => Vec::new(),
            };
            again.insert(name);
            let more = input.paths_in(value);
            files.extend(more.into_iter().map(|path| near(&path).unwrap_or(path)));
            inputs.insert(name.clone(), crate::workflow::file_list(&files));
            continue;
        }
        if !again.insert(name) {
            return Err(format!("The input '{name}' is there twice."));
        }
        let nearby = (input.path_kind().is_some() && !value.trim().is_empty())
            .then(|| near(value))
            .flatten();
        inputs.insert(name.clone(), nearby.unwrap_or_else(|| value.clone()));
    }
    // The window shows the field. Here people need its name.
    let missing = workflow.inputs.iter().find(|input| {
        let value = inputs.get(&input.name).map_or("", String::as_str);
        input.required && value.trim().is_empty()
    });
    if let Some(input) = missing {
        return Err(format!(
            "“{}” needs an answer. Add it like this: --input {}=…",
            input.shown_name(),
            input.name
        ));
    }
    Ok(inputs)
}

/// The folder the person is in. An AppImage starts its program inside itself
/// and remembers that folder in `OWD`.
fn person_is_in() -> Option<PathBuf> {
    let variable = |name: &str| std::env::var_os(name).map(PathBuf::from);
    outside_app_image(
        std::env::current_dir().ok()?,
        variable("APPDIR"),
        variable("OWD"),
    )
}

fn outside_app_image(
    here: PathBuf,
    app_image: Option<PathBuf>,
    before: Option<PathBuf>,
) -> Option<PathBuf> {
    if app_image.is_some_and(|inside| here.starts_with(inside)) {
        before.filter(|folder| folder.is_absolute())
    } else {
        Some(here)
    }
}

fn existing_path(here: &Path, value: &str) -> Option<String> {
    let path = here.join(value);
    path.exists()
        .then(|| path.to_str().map(str::to_string))
        .flatten()
}

#[cfg(all(test, any(unix, windows)))]
mod tests;
