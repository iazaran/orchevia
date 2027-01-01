//! Tauri commands: thin adapters over `orchevia-core` + the engine.
//!
//! The UI must never spawn processes or touch SQLite directly; everything
//! goes through these commands.

use orchevia_core::private_mode;
use orchevia_core::scheduler::RunStarter;
use orchevia_core::worktree::left_behind::{self, LeftBehind, LookedAt};
use orchevia_core::worktree::Leaving;
use orchevia_core::{
    agents::{
        build_agent_command, discover_agent_skills, AdapterInfo, AdapterKind, AgentProfile,
        AgentSkillInfo,
    },
    benefit,
    db::{SqliteDb, StoredNodeResult, StoredRun, StoredWorkflow},
    draft_context,
    engine::{plainly, CancellationRegistry, Engine},
    evidence,
    mcp::McpServerConfig,
    pilot,
    process::CommandSpec,
    project_files,
    prompt::referenced_variables,
    redact,
    run_requests::chosen_version,
    tools::{default_tools, discover_tools, ToolStatus},
    undo, what_if,
    workflow::{validate_workflow, Workflow, CURRENT_SCHEMA_VERSION},
    workflow_history::{Change, VersionReason, WorkflowVersion, WorkflowVersionContent},
};
use std::sync::Arc;
use tauri::State;
use uuid::Uuid;

pub struct AppState {
    pub connector: Arc<crate::connection::Connector>,
    pub db: Arc<SqliteDb>,
    pub engine: Engine,
    pub cancel: CancellationRegistry,
    pub scheduler_wake: Arc<tokio::sync::Notify>,
    /// One change of a watcher after another. Turning one on can take a while, and
    /// a pause or a deletion that comes meanwhile has to win.
    pub watcher_turn: tokio::sync::Mutex<()>,
    /// Something for `keep_alongside` to look at now.
    pub alongside_wake: Arc<tokio::sync::Notify>,
    /// Whether the desktop shows tray icons, probed once off the UI thread at
    /// launch (unset while probing; `None` inside when unknown).
    pub tray_available: Arc<std::sync::OnceLock<Option<bool>>>,
    /// The "still running" notice is shown once per session.
    pub background_notice_shown: Arc<std::sync::atomic::AtomicBool>,
    /// A quit is waiting for the person to confirm stopping running runs; a
    /// second close or tray Quit while it waits goes through.
    pub quit_pending: Arc<std::sync::atomic::AtomicBool>,
}

impl AppState {
    pub fn new(db: Arc<SqliteDb>) -> Self {
        let cancel = CancellationRegistry::default();
        let engine = Engine::new(Arc::clone(&db), cancel.clone());
        let scheduler_wake = Arc::new(tokio::sync::Notify::new());
        Self {
            connector: Arc::new(crate::connection::Connector::with_runtime(
                EngineStarter {
                    db: Arc::clone(&db),
                    cancel: cancel.clone(),
                },
                Arc::clone(&scheduler_wake),
            )),
            db,
            engine,
            cancel,
            scheduler_wake,
            alongside_wake: Arc::new(tokio::sync::Notify::new()),
            watcher_turn: tokio::sync::Mutex::new(()),
            quit_pending: Arc::new(std::sync::atomic::AtomicBool::new(false)),
            tray_available: Arc::new(std::sync::OnceLock::new()),
            background_notice_shown: Arc::new(std::sync::atomic::AtomicBool::new(false)),
        }
    }

    pub fn scheduler_starter(&self) -> EngineStarter {
        EngineStarter {
            db: Arc::clone(&self.db),
            cancel: self.cancel.clone(),
        }
    }
}

#[tauri::command]
pub async fn workspace_action(
    state: State<'_, AppState>,
    alerts: State<'_, Arc<crate::alerts::Alerts>>,
    action: crate::connection::Action,
) -> Result<crate::connection::View, String> {
    let read = matches!(action, crate::connection::Action::Status);
    let view = state.connector.act(&state.db, action).await;
    if !read {
        // A browser that lost its access gets no more alerts either.
        alerts.drop_browsers().await;
    }
    view
}
#[tauri::command]
pub fn list_browser_activity(
    state: State<AppState>,
    browser: Option<String>,
    limit: u32,
) -> Result<Vec<orchevia_core::browser_activity::BrowserActivity>, String> {
    state
        .db
        .list_browser_activity(
            chrono::Utc::now().timestamp_millis(),
            browser.as_deref(),
            limit,
        )
        .map_err(|e| e.to_string())
}
#[tauri::command]
pub fn workspace_preview(
    state: State<AppState>,
    workflow_id: String,
) -> Result<orchevia_core::connected::Preview, String> {
    orchevia_core::connected::preview(&state.db, &workflow_id)
}

/// The active report links of this computer, and why no new one can be made.
#[tauri::command]
pub async fn list_shared_reports(
    state: State<'_, AppState>,
) -> Result<crate::connection::share::Links, String> {
    state.connector.shared_reports(&state.db).await
}

/// Make a link to a finished run's report that anyone with the link can read.
#[tauri::command]
pub async fn share_run_report(
    state: State<'_, AppState>,
    run_id: String,
    result_id: i64,
    days: u32,
) -> Result<crate::connection::share::Link, String> {
    state
        .connector
        .share_report(&state.db, run_id, result_id, days)
        .await
}

/// Delete the online copy of a report before its time.
#[tauri::command]
pub async fn delete_shared_report(state: State<'_, AppState>, id: String) -> Result<(), String> {
    state.connector.delete_shared_report(&state.db, id).await
}

#[derive(Debug, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RunStarted {
    pub run_id: String,
}

#[tauri::command]
pub fn encode_workflow_document(
    state: State<AppState>,
    workflow: Workflow,
) -> Result<orchevia_core::workflow_document::DocumentSession, String> {
    orchevia_core::workflow_document::export_document(
        &workflow,
        &state.db.list_agent_profiles().map_err(|e| e.to_string())?,
    )
}
#[tauri::command]
pub fn decode_workflow_document(
    state: State<AppState>,
    json: String,
    base: Option<Workflow>,
    node_ids: Option<std::collections::HashMap<String, String>>,
) -> Result<Workflow, String> {
    let profiles = state.db.list_agent_profiles().map_err(|e| e.to_string())?;
    orchevia_core::workflow_document::import_document(
        &json,
        base.as_ref(),
        &node_ids.unwrap_or_default(),
        &profiles,
        &default_role_map(&state),
        &format!("wf-{}", Uuid::new_v4().simple()),
    )
}

// -- Workflow files in a project folder --------------------------------------

#[tauri::command(async)]
pub fn list_project_files(
    state: State<AppState>,
    folder: String,
) -> Result<project_files::ProjectFolder, String> {
    project_files::list(&state.db, &folder)
}

#[tauri::command(async)]
pub fn read_project_file(
    state: State<AppState>,
    folder: String,
    file: String,
) -> Result<project_files::ProjectFileContent, String> {
    project_files::read(&state.db, &folder, &file)
}

#[tauri::command(async)]
pub fn link_project_file(
    state: State<AppState>,
    workflow_id: String,
    folder: String,
    file: String,
    stamp: String,
) -> Result<(), String> {
    project_files::link(&state.db, &workflow_id, &folder, &file, &stamp)
}

#[tauri::command(async)]
pub fn project_file_link(
    state: State<AppState>,
    workflow_id: String,
) -> Result<Option<project_files::ProjectLink>, String> {
    project_files::linked(&state.db, &workflow_id)
}

#[tauri::command(async)]
pub fn preview_project_save(
    state: State<AppState>,
    workflow_id: String,
    folder: String,
    file: String,
) -> Result<project_files::ProjectSave, String> {
    project_files::preview_save(&state.db, &workflow_id, &folder, &file)
}

#[tauri::command(async)]
pub fn save_project_file(
    state: State<AppState>,
    workflow_id: String,
    folder: String,
    file: String,
    stamp: String,
) -> Result<(), String> {
    project_files::save(&state.db, &workflow_id, &folder, &file, &stamp)
}

#[tauri::command]
pub async fn take_project_file(
    state: State<'_, AppState>,
    workflow: Workflow,
    expected_updated_at: chrono::DateTime<chrono::Utc>,
    copy: Option<Workflow>,
    folder: String,
    file: String,
    stamp: String,
) -> Result<project_files::ProjectTaken, String> {
    for workflow in [Some(&workflow), copy.as_ref()].into_iter().flatten() {
        check_schema(workflow)?;
        if let Some(problem) = orchevia_core::nested::save_problem(&state.db, workflow) {
            return Err(problem);
        }
    }
    let taken = project_files::take(
        &state.db,
        &workflow,
        expected_updated_at,
        copy.as_ref(),
        &folder,
        &file,
        &stamp,
    )?;
    if let Some(copy) = &taken.copy {
        // Only how the copy looks. Everything else is saved already.
        let _ = orchevia_core::connected::copy_display(&state.db, &workflow.id, &copy.id);
    }
    state.connector.after_save(&state.db).await;
    Ok(taken)
}

// -- Workflows ---------------------------------------------------------------

#[tauri::command]
pub fn list_workflows(state: State<AppState>) -> Result<Vec<StoredWorkflow>, String> {
    state.db.list_workflows().map_err(|e| e.to_string())
}

#[tauri::command]
pub fn get_workflow(state: State<AppState>, id: String) -> Result<Option<StoredWorkflow>, String> {
    state.db.get_workflow(&id).map_err(|e| e.to_string())
}

/// `reason` names a change that always keeps the version before it, such as
/// a restore. Leave it out for ordinary edits.
#[tauri::command]
pub async fn save_workflow(
    state: State<'_, AppState>,
    workflow: Workflow,
    expected_updated_at: Option<chrono::DateTime<chrono::Utc>>,
    copy_of: Option<String>,
    reason: Option<VersionReason>,
) -> Result<StoredWorkflow, String> {
    let change = Change {
        reason: reason.unwrap_or_default(),
        remote: false,
    };
    save_change(state, workflow, expected_updated_at, copy_of, change).await
}

fn check_schema(workflow: &Workflow) -> Result<(), String> {
    if workflow.schema_version > CURRENT_SCHEMA_VERSION {
        return Err(format!(
            "Unsupported schema version {}.",
            workflow.schema_version
        ));
    }
    Ok(())
}

pub(crate) async fn save_change(
    state: State<'_, AppState>,
    workflow: Workflow,
    expected_updated_at: Option<chrono::DateTime<chrono::Utc>>,
    copy_of: Option<String>,
    change: Change,
) -> Result<StoredWorkflow, String> {
    check_schema(&workflow)?;
    if let Some(problem) = orchevia_core::nested::save_problem(&state.db, &workflow) {
        return Err(problem);
    }
    if let Some(source) = copy_of {
        orchevia_core::connected::copy_display(&state.db, &source, &workflow.id)?;
    }
    let saved = state
        .db
        .save_workflow_version(&workflow, expected_updated_at, change)
        .map_err(|e| e.to_string())?;
    // It may do more now than what the person allows other AIs. Every start
    // checks that too, so here it is only about saying it soon.
    if let Err(e) = orchevia_core::other_ais::settle(&state.db) {
        eprintln!("[other AIs] {e}");
    }
    state.connector.after_save(&state.db).await;
    Ok(saved)
}

/// The kept earlier versions of a workflow, newest first, without definitions.
#[tauri::command]
pub fn list_workflow_versions(
    state: State<AppState>,
    workflow_id: String,
) -> Result<Vec<WorkflowVersion>, String> {
    state
        .db
        .list_workflow_versions(&workflow_id)
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn get_workflow_version(
    state: State<AppState>,
    workflow_id: String,
    version_id: i64,
) -> Result<Option<WorkflowVersionContent>, String> {
    state
        .db
        .get_workflow_version(&workflow_id, version_id)
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn delete_workflow(state: State<'_, AppState>, id: String) -> Result<bool, String> {
    // Its runs go with it, and what was compared beside the person.
    let deleted = state.engine.delete_workflows(&[id]).await;
    let deleted = deleted.map_err(plainly)?;
    state.connector.after_save(&state.db).await;
    Ok(deleted)
}

#[tauri::command]
pub fn validate_workflow_cmd(
    state: State<AppState>,
    workflow: Workflow,
) -> Result<Vec<orchevia_core::workflow::ValidationIssue>, String> {
    let mut issues = validate_workflow(&workflow);
    issues.extend(orchevia_core::nested::check_saved(&state.db, &workflow).1);
    Ok(issues)
}

// -- Environment -------------------------------------------------------------

/// Re-resolve the login shell PATH (dropping cached lookups), then probe the
/// registered tools. Runs on a blocking thread: never on the UI thread.
#[tauri::command]
pub async fn detect_tools() -> Result<Vec<ToolStatus>, String> {
    let mut tools = tauri::async_runtime::spawn_blocking(|| {
        orchevia_core::tools::refresh_search_environment();
        orchevia_core::codex_options::forget();
        discover_tools(&default_tools())
    })
    .await
    .map_err(|e| format!("Tool detection failed to join: {e}"))?;
    let probes: Vec<_> = tools
        .iter()
        .enumerate()
        .filter(|(_, tool)| tool.installed && AdapterKind::parse(&tool.id).is_some())
        .map(|(index, tool)| {
            (
                index,
                tauri::async_runtime::spawn(orchevia_core::agent_speed::inspect_models(
                    tool.clone(),
                )),
            )
        })
        .collect();
    for (index, probe) in probes {
        if let Ok(tool) = probe.await {
            tools[index] = tool;
        }
    }
    Ok(tools)
}

#[tauri::command]
pub async fn inspect_agent_executable(
    adapter: AdapterKind,
    executable: String,
) -> Result<ToolStatus, String> {
    orchevia_core::agent_speed::inspect_executable(adapter, executable).await
}

// -- Runs --------------------------------------------------------------------

#[tauri::command]
pub async fn run_workflow(
    state: State<'_, AppState>,
    workflow_id: String,
    inputs: Option<std::collections::HashMap<String, String>>,
    options: Option<orchevia_core::run_controls::RunOptions>,
    updated_at: Option<chrono::DateTime<chrono::Utc>>,
    rehearsed: Option<String>,
) -> Result<RunStarted, String> {
    state
        .connector
        .before_start(&state.db, &workflow_id)
        .await?;
    let stored = state
        .db
        .get_workflow(&workflow_id)
        .map_err(|e| e.to_string())?
        .ok_or_else(|| format!("Unknown workflow '{workflow_id}'."))?;
    let workflow = chosen_version(stored, updated_at)?;
    start_saved(
        &state,
        workflow,
        inputs.unwrap_or_default(),
        options.unwrap_or_default(),
        rehearsed.as_deref(),
    )
}

/// Do a task now, once. Its workflow is not in the list until the person
/// keeps it.
#[tauri::command]
pub async fn do_once(state: State<'_, AppState>, workflow: Workflow) -> Result<RunStarted, String> {
    orchevia_core::once::register(&state.db, &workflow)?;
    let id = workflow.id.clone();
    start_saved(
        &state,
        workflow,
        Default::default(),
        Default::default(),
        None,
    )
    .inspect_err(|_| {
        let _ = orchevia_core::once::forget(&state.db, &id);
    })
}

pub(crate) fn start_saved(
    state: &AppState,
    workflow: Workflow,
    inputs: std::collections::HashMap<String, String>,
    options: orchevia_core::run_controls::RunOptions,
    rehearsed: Option<&str>,
) -> Result<RunStarted, String> {
    let run_id = format!("run-{}", Uuid::new_v4().simple());
    let engine = &state.engine;
    match rehearsed {
        Some(rehearsal) => engine.start_rehearsed(&workflow, &run_id, &inputs, &options, rehearsal),
        None => engine.start_run_with_options(&workflow, &run_id, &inputs, &options),
    }
    .map_err(|e| e.to_string())?;
    Ok(execute_started(state, workflow, run_id))
}

/// Start a run that another AI asked for (`orchevia_core::other_ais`).
pub(crate) fn start_for_ai(
    state: &AppState,
    workflow: Workflow,
    inputs: &std::collections::HashMap<String, String>,
    by: &orchevia_core::other_ais::StartedBy,
) -> Result<RunStarted, String> {
    let run_id = format!("run-{}", Uuid::new_v4().simple());
    let started = state.engine.start_for_ai(&workflow, &run_id, inputs, by);
    started.map_err(|e| e.to_string())?;
    Ok(execute_started(state, workflow, run_id))
}

fn execute_started(state: &AppState, workflow: Workflow, run_id: String) -> RunStarted {
    // Clone what the background task needs; the command returns immediately.
    let engine_db = Arc::clone(&state.db);
    let cancel = state.cancel.clone();
    let run_id_clone = run_id.clone();
    tokio::spawn(async move {
        let engine = Engine::new(engine_db, cancel);
        engine.execute(workflow, run_id_clone).await;
    });
    RunStarted { run_id }
}

#[tauri::command]
pub fn preview_recovery(
    state: State<AppState>,
    run_id: String,
) -> Result<orchevia_core::run_controls::RecoveryPlan, String> {
    state
        .engine
        .preview_recovery(&run_id)
        .map_err(|e| e.to_string())
}
#[tauri::command]
pub async fn recover_run(
    state: State<'_, AppState>,
    run_id: String,
    choices: std::collections::HashMap<String, orchevia_core::run_controls::RecoveryChoice>,
    fingerprint: String,
    request_id: String,
) -> Result<RunStarted, String> {
    let new_id = format!("run-{}", Uuid::new_v4().simple());
    let recovered = state
        .engine
        .recover_run(&run_id, &new_id, &choices, &fingerprint, &request_id)
        .map_err(|e| e.to_string())?;
    execute_recovered(&state, recovered, &new_id)
}

/// The ways on from a failed run, and what each of them does again.
#[tauri::command]
pub fn ways_on(
    state: State<AppState>,
    run_id: String,
) -> Result<orchevia_core::run_controls::WaysOn, String> {
    state.engine.ways_on(&run_id).map_err(|e| e.to_string())
}

/// Go on where a failed run stopped. With `changed` it uses the workflow as it
/// is saved now, in the version that the person saw.
#[tauri::command]
pub async fn go_on_with_run(
    state: State<'_, AppState>,
    run_id: String,
    changed: bool,
    updated_at: Option<chrono::DateTime<chrono::Utc>>,
    request_id: String,
) -> Result<RunStarted, String> {
    if changed {
        let run = state.db.get_run(&run_id).map_err(|e| e.to_string())?;
        let workflow_id = run.ok_or("This run is not there any more.")?.workflow_id;
        let connector = &state.connector;
        connector.before_start(&state.db, &workflow_id).await?;
    }
    let new_id = format!("run-{}", Uuid::new_v4().simple());
    let recovered = state
        .engine
        .go_on(&run_id, &new_id, changed, updated_at, &request_id)
        .map_err(|e| e.to_string())?;
    execute_recovered(&state, recovered, &new_id)
}

/// Go on after a check of the person stopped the answer of an AI, with the
/// words that the person chose for it.
#[tauri::command]
pub async fn go_on_with_words(
    state: State<'_, AppState>,
    run_id: String,
    node_id: String,
    words: String,
    request_id: String,
) -> Result<RunStarted, String> {
    let new_id = format!("run-{}", Uuid::new_v4().simple());
    let recovered = state
        .engine
        .go_on_with(&run_id, &new_id, &node_id, &words, &request_id)
        .map_err(|e| e.to_string())?;
    execute_recovered(&state, recovered, &new_id)
}

/// A repeated request gives back its run, which already works.
fn execute_recovered(
    state: &AppState,
    recovered: String,
    new_id: &str,
) -> Result<RunStarted, String> {
    if recovered == new_id {
        let workflow = state
            .db
            .get_run_workflow(new_id)
            .map_err(|e| e.to_string())?
            .ok_or("Run snapshot unavailable.")?;
        let db = Arc::clone(&state.db);
        let cancel = state.cancel.clone();
        let child_id = recovered.clone();
        tokio::spawn(async move {
            Engine::new(db, cancel).execute(workflow, child_id).await;
        });
    }
    Ok(RunStarted { run_id: recovered })
}
#[tauri::command]
pub async fn continue_spend_run(
    state: State<'_, AppState>,
    run_id: String,
    expected_pause_id: i64,
    limit: Option<f64>,
) -> Result<(), String> {
    let workflow = state
        .engine
        .claim_spend_continuation(&run_id, expected_pause_id, limit)
        .map_err(|e| e.to_string())?;
    let db = Arc::clone(&state.db);
    let cancel = state.cancel.clone();
    tokio::spawn(async move {
        Engine::new(db, cancel).execute(workflow, run_id).await;
    });
    Ok(())
}

#[tauri::command]
pub async fn continue_usage_run(
    state: State<'_, AppState>,
    run_id: String,
    expected_pause_id: i64,
    extension: Option<u32>,
) -> Result<(), String> {
    let workflow = state
        .engine
        .claim_usage_continuation(&run_id, expected_pause_id, extension)
        .map_err(|e| e.to_string())?;
    let db = Arc::clone(&state.db);
    let cancel = state.cancel.clone();
    tokio::spawn(async move {
        Engine::new(db, cancel).execute(workflow, run_id).await;
    });
    Ok(())
}

#[tauri::command]
pub async fn continue_feedback_run(
    state: State<'_, AppState>,
    run_id: String,
    expected_pause_id: i64,
) -> Result<(), String> {
    let workflow = state
        .engine
        .claim_feedback_continuation(&run_id, expected_pause_id)
        .map_err(|e| e.to_string())?;
    let db = Arc::clone(&state.db);
    let cancel = state.cancel.clone();
    tokio::spawn(async move {
        Engine::new(db, cancel).execute(workflow, run_id).await;
    });
    Ok(())
}

/// The person's answers to the questions an AI step asked (v0.5.3). The run
/// continues at once when it was waiting only for them.
#[tauri::command]
pub async fn answer_step_questions(
    state: State<'_, AppState>,
    run_id: String,
    result_id: i64,
    answers: Vec<orchevia_core::questions::Answer>,
) -> Result<(), String> {
    let workflow = state
        .engine
        .claim_answers(&run_id, result_id, &answers)
        .map_err(|e| match e {
            orchevia_core::engine::EngineError::Validation(message) => message,
            other => other.to_string(),
        })?;
    if let Some(workflow) = workflow {
        let db = Arc::clone(&state.db);
        let cancel = state.cancel.clone();
        tokio::spawn(async move {
            Engine::new(db, cancel).execute(workflow, run_id).await;
        });
    }
    Ok(())
}

/// Feedback on a step of a running or paused run, handled at its next
/// checkpoint.
#[tauri::command]
pub fn submit_step_feedback(
    state: State<AppState>,
    run_id: String,
    node_id: String,
    result_id: Option<i64>,
    text: String,
) -> Result<orchevia_core::feedback::RunFeedback, String> {
    state
        .engine
        .submit_feedback(&run_id, &node_id, result_id, &text)
        .map_err(|e| match e {
            orchevia_core::engine::EngineError::Validation(message) => message,
            other => other.to_string(),
        })
}

#[tauri::command]
pub fn list_run_feedback(
    state: State<AppState>,
    run_id: String,
) -> Result<Vec<orchevia_core::feedback::RunFeedback>, String> {
    state.db.list_feedback(&run_id).map_err(|e| e.to_string())
}

#[tauri::command(async)]
pub fn usage_summary(
    state: State<AppState>,
    filter: Option<orchevia_core::usage::UsageFilter>,
) -> Result<orchevia_core::usage::UsageSummary, String> {
    orchevia_core::usage::usage_summary(&state.db, &filter.unwrap_or_default())
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn run_stamps(
    state: State<AppState>,
    since: String,
) -> Result<Vec<orchevia_core::db::RunStamp>, String> {
    orchevia_core::usage::run_stamps(&state.db, &since)
}

#[tauri::command]
pub fn adapter_capabilities(
    state: State<AppState>,
) -> Result<Vec<orchevia_core::usage::AdapterCapabilities>, String> {
    let _ = state;
    Ok(orchevia_core::agents::AdapterKind::all()
        .into_iter()
        .map(|info| orchevia_core::usage::adapter_capabilities(info.id))
        .collect())
}

#[tauri::command]
pub fn cancel_run(state: State<AppState>, run_id: String) -> Result<bool, String> {
    // A run that waited for this one goes on in the background.
    let runtime = tauri::async_runtime::handle();
    let _entered = runtime.inner().enter();
    state.engine.cancel_run(&run_id).map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn approve_run(
    state: State<'_, AppState>,
    run_id: String,
    approved: bool,
    note: Option<String>,
    expected_approval_id: Option<i64>,
    reviewed: Option<orchevia_core::exact::Reviewed>,
) -> Result<(), String> {
    // Resume the definition captured for this run, including after edits.
    let workflow = state
        .db
        .get_run_workflow(&run_id)
        .map_err(|e| e.to_string())?
        .ok_or_else(|| format!("Unknown run '{run_id}'."))?;
    let engine_db = Arc::clone(&state.db);
    let cancel = state.cancel.clone();
    let engine = Engine::new(engine_db, cancel);
    // Record the decision now and continue the run in the background, like
    // spend and usage continuations: the call must not wait for the run.
    let resumed = engine
        .claim_approval(
            &run_id,
            approved,
            note.as_deref(),
            expected_approval_id,
            reviewed.as_ref(),
            workflow,
        )
        .map_err(|e| e.to_string())?;
    if let Some(workflow) = resumed {
        tokio::spawn(async move {
            engine.execute(workflow, run_id).await;
        });
    }
    Ok(())
}

/// Prepare again what an approval shows, as it is now.
#[tauri::command]
pub async fn look_again(
    state: State<'_, AppState>,
    run_id: String,
    approval_id: i64,
) -> Result<orchevia_core::exact::Exact, String> {
    let engine = Engine::new(Arc::clone(&state.db), state.cancel.clone());
    tokio::task::spawn_blocking(move || engine.look_again(&run_id, approval_id))
        .await
        .map_err(|e| e.to_string())?
        .map_err(|e| e.to_string())
}

/// Compare changed words of one action with the sources of its checks.
#[tauri::command]
pub async fn check_words(
    state: State<'_, AppState>,
    run_id: String,
    approval_id: i64,
    edit: orchevia_core::exact::Edit,
) -> Result<Vec<orchevia_core::fact_check::TextCheck>, String> {
    let engine = Engine::new(Arc::clone(&state.db), state.cancel.clone());
    tokio::task::spawn_blocking(move || engine.check_words(&run_id, approval_id, &edit))
        .await
        .map_err(|e| e.to_string())?
        .map_err(|e| e.to_string())
}

/// Check the newer version of what an approval was made from, then ask again.
#[tauri::command]
pub async fn check_new_version(
    state: State<'_, AppState>,
    run_id: String,
    approval_id: i64,
) -> Result<(), String> {
    let engine = Engine::new(Arc::clone(&state.db), state.cancel.clone());
    let workflow = engine
        .check_new_version(&run_id, approval_id)
        .map_err(|e| e.to_string())?;
    tokio::spawn(async move {
        engine.execute(workflow, run_id).await;
    });
    Ok(())
}

/// What steps sent or changed outside Orchevia, newest first.
#[tauri::command]
pub fn list_outside_actions(
    state: State<AppState>,
    which: orchevia_core::actions::Which,
) -> Result<Vec<orchevia_core::actions::Action>, String> {
    state
        .db
        .list_outside_actions(&which)
        .map_err(|e| e.to_string())
}

/// The person looked, and says whether it is there.
#[tauri::command]
pub fn settle_outside_action(
    state: State<AppState>,
    id: i64,
    happened: bool,
) -> Result<orchevia_core::actions::Action, String> {
    state
        .db
        .settle_outside_action(id, happened)
        .map_err(|e| e.to_string())
}

/// What the import of this workflow kept, and what is still to do.
#[tauri::command]
pub fn get_import_report(
    state: State<AppState>,
    workflow_id: String,
) -> Result<Option<orchevia_core::imports::ImportReport>, String> {
    state
        .db
        .import_report(&workflow_id)
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn save_import_report(
    state: State<AppState>,
    workflow_id: String,
    report: orchevia_core::imports::ImportReport,
) -> Result<(), String> {
    state
        .db
        .save_import_report(&workflow_id, &report)
        .map_err(|e| e.to_string())
}

/// The past work that changes of this workflow are tested on.
#[tauri::command]
pub fn list_examples(
    state: State<AppState>,
    workflow_id: String,
) -> Result<Vec<orchevia_core::examples::Example>, String> {
    state
        .db
        .list_examples(&workflow_id)
        .map_err(|e| e.to_string())
}

/// Keep a run that is over as an example.
#[tauri::command]
pub fn keep_example(
    state: State<AppState>,
    run_id: String,
) -> Result<orchevia_core::examples::Example, String> {
    state.engine.keep_example(&run_id).map_err(plainly)
}

#[tauri::command]
pub fn save_example(
    state: State<AppState>,
    example: orchevia_core::examples::Example,
) -> Result<orchevia_core::examples::Example, String> {
    state.db.save_example(example).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn delete_example(state: State<AppState>, id: String) -> Result<bool, String> {
    state.db.delete_example(&id).map_err(|e| e.to_string())
}

/// The settings of each AI as a name, for a yes to ask it in a test.
#[tauri::command]
pub fn ai_marks(state: State<AppState>) -> Result<orchevia_core::examples::Marks, String> {
    state.engine.ai_marks().map_err(plainly)
}

/// `trial` as it was given out: each worker has a round of its own.
fn go_on_with_trial(state: &AppState, trial: orchevia_core::examples::Trial) {
    let (db, cancel) = (Arc::clone(&state.db), state.cancel.clone());
    tokio::spawn(async move {
        if let Err(error) = Engine::new(db, cancel).run_trial(&trial).await {
            eprintln!("[orchevia] a test on examples stopped: {error}");
        }
    });
}

/// Test a workflow on its examples. It sends and changes nothing.
#[tauri::command]
pub async fn start_trial(
    state: State<'_, AppState>,
    workflow: Workflow,
    before: Option<Workflow>,
    examples: Vec<String>,
    allowed: orchevia_core::examples::Allowed,
    contender: Option<orchevia_core::examples::Contender>,
) -> Result<orchevia_core::examples::Trial, String> {
    let trial = state
        .engine
        .new_trial(before.as_ref(), &workflow, &examples, allowed, contender)
        .map_err(plainly)?;
    go_on_with_trial(&state, trial.clone());
    Ok(trial)
}

/// Go on with what the test could not try, now that the person allows more.
#[tauri::command]
pub async fn allow_trial(
    state: State<'_, AppState>,
    trial_id: String,
    allowed: orchevia_core::examples::Allowed,
) -> Result<orchevia_core::examples::Trial, String> {
    let trial = state
        .engine
        .allow_trial(&trial_id, allowed)
        .map_err(plainly)?;
    go_on_with_trial(&state, trial.clone());
    Ok(trial)
}

#[tauri::command]
pub fn stop_trial(
    state: State<AppState>,
    trial_id: String,
) -> Result<Option<orchevia_core::examples::Trial>, String> {
    let runtime = tauri::async_runtime::handle();
    let _entered = runtime.inner().enter();
    state.engine.stop_trial(&trial_id).map_err(plainly)
}

#[tauri::command]
pub fn get_trial(
    state: State<AppState>,
    trial_id: String,
) -> Result<Option<orchevia_core::examples::Trial>, String> {
    state.db.get_trial(&trial_id).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn list_trials(
    state: State<AppState>,
    workflow_id: String,
) -> Result<Vec<orchevia_core::examples::Trial>, String> {
    state
        .db
        .list_trials(&workflow_id)
        .map_err(|e| e.to_string())
}

/// What the person thinks of a difference.
#[tauri::command]
pub fn judge_case(
    state: State<AppState>,
    trial_id: String,
    example_id: String,
    judged: Option<orchevia_core::examples::Judged>,
) -> Result<orchevia_core::examples::Trial, String> {
    state
        .db
        .judge_case(&trial_id, &example_id, judged)
        .map_err(|e| e.to_string())
}

/// From now on, what came out of the test is what is right.
#[tauri::command]
pub fn accept_case(
    state: State<AppState>,
    trial_id: String,
    example_id: String,
) -> Result<orchevia_core::examples::Example, String> {
    state
        .db
        .accept_case(&trial_id, &example_id)
        .map_err(|e| e.to_string())
}

/// The tables with entries that wait for the person.
#[tauri::command]
pub fn list_waiting_records(
    state: State<AppState>,
) -> Result<Vec<orchevia_core::record_review::Waiting>, String> {
    orchevia_core::record_review::waiting(&state.db).map_err(|e| e.to_string())
}

/// The entries of one table that wait, beside the table as it is now.
#[tauri::command]
pub async fn review_records(
    state: State<'_, AppState>,
    place: String,
) -> Result<orchevia_core::record_review::Review, String> {
    let db = Arc::clone(&state.db);
    tokio::task::spawn_blocking(move || orchevia_core::record_review::review(&db, &place))
        .await
        .map_err(|e| e.to_string())?
}

/// What a correction would do, also to the other entries. Nothing is saved.
#[tauri::command]
pub async fn check_record(
    state: State<'_, AppState>,
    id: i64,
    values: orchevia_core::records::Typed,
) -> Result<orchevia_core::record_review::Checked, String> {
    let db = Arc::clone(&state.db);
    tokio::task::spawn_blocking(move || orchevia_core::record_review::check(&db, id, &values))
        .await
        .map_err(|e| e.to_string())?
}

/// Do what the person decided about entries, each only when it is still as
/// they saw it.
#[tauri::command]
pub async fn decide_records(
    state: State<'_, AppState>,
    decisions: Vec<orchevia_core::record_review::Decision>,
) -> Result<Vec<orchevia_core::record_review::Decided>, String> {
    let db = Arc::clone(&state.db);
    // The entries keep from which browser that was.
    let work = move || orchevia_core::record_review::decide(&db, &decisions);
    tokio::task::spawn_blocking(orchevia_core::decided_from::carry(work))
        .await
        .map_err(|e| e.to_string())?
}

/// What the person did before with the approval that a run waits for.
#[tauri::command]
pub fn approval_habit(
    state: State<AppState>,
    run_id: String,
) -> Result<Option<orchevia_core::standing::Habit>, String> {
    orchevia_core::standing::habit(&state.db, &run_id).map_err(|e| e.to_string())
}

/// After a yes: let this approval go on by itself the next times.
#[tauri::command]
pub fn let_approval_pass(
    state: State<AppState>,
    run_id: String,
    node_id: String,
) -> Result<orchevia_core::standing::Standing, String> {
    orchevia_core::standing::let_pass(&state.db, &run_id, &node_id)
}

/// Ask for this approval again from the next run on.
#[tauri::command]
pub fn ask_again(
    state: State<AppState>,
    workflow_id: String,
    node_id: String,
) -> Result<(), String> {
    orchevia_core::standing::ask_again(&state.db, &workflow_id, &node_id).map_err(|e| e.to_string())
}

/// The approvals of a workflow that go on by themselves for now.
#[tauri::command]
pub fn standing_approvals(
    state: State<AppState>,
    workflow_id: String,
) -> Result<Vec<orchevia_core::standing::Standing>, String> {
    orchevia_core::standing::standing(&state.db, &workflow_id).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn list_known_folders(
    state: State<AppState>,
    limit: Option<i64>,
) -> Result<Vec<String>, String> {
    state
        .db
        .list_known_folders(limit.unwrap_or(20))
        .map_err(|e| e.to_string())
}

// -- Integrations: GitHub, MCP (Milestone 4) -----------------------------------
// (Git itself runs inside workflows through Git nodes in the engine; the
// native repo-inspector commands were removed with the Changes view.)

#[derive(Debug, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GitHubState {
    pub installed: bool,
    pub authenticated: bool,
    // Absent rather than null: the UI types these as optional strings.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub user: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub version: Option<String>,
}

#[derive(Debug, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GitBranches {
    pub current: String,
    pub branches: Vec<String>,
}

/// Branches of the repo containing `working_dir`: current + list for branch
/// pickers. Narrow helper for branch fields (with one-click Detect): the full
/// repo inspector stays removed by design.
#[tauri::command(async)]
pub fn git_branches(working_dir: String) -> Result<GitBranches, String> {
    let root = orchevia_core::git::discover_root(working_dir.trim())
        .ok_or_else(|| "Not a git repository.".to_string())?;
    let (current, branches) = orchevia_core::git::branches(&root)?;
    if current.trim().is_empty() {
        return Err("Could not determine the current branch.".to_string());
    }
    Ok(GitBranches { current, branches })
}

/// Back-compat alias returning just the current branch.
#[tauri::command(async)]
pub fn git_current_branch(working_dir: String) -> Result<String, String> {
    Ok(git_branches(working_dir)?.current)
}

#[tauri::command(async)]
pub fn github_state() -> Result<GitHubState, String> {
    let installed = orchevia_core::tools::find_executable("gh").is_some();
    if !installed {
        return Ok(GitHubState {
            installed: false,
            authenticated: false,
            user: None,
            version: None,
        });
    }
    let runner = orchevia_core::github::GhRunner::default();
    let auth = orchevia_core::github::auth_status(&runner);
    let version = orchevia_core::tools::default_tools()
        .into_iter()
        .find(|t| t.id == "gh")
        .and_then(|def| {
            orchevia_core::tools::discover_tools(&[def])
                .into_iter()
                .next()
        })
        .and_then(|s| s.version);
    Ok(GitHubState {
        installed: true,
        authenticated: auth.authenticated,
        user: auth.user,
        version,
    })
}

#[tauri::command]
pub fn list_mcp_servers(state: State<AppState>) -> Result<Vec<McpServerConfig>, String> {
    state.db.list_mcp_servers().map_err(|e| e.to_string())
}

#[tauri::command]
pub fn save_mcp_server(
    state: State<AppState>,
    server: McpServerConfig,
    expected: Option<McpServerConfig>,
) -> Result<McpServerConfig, String> {
    state
        .db
        .save_mcp_server_if_unchanged(&server, expected.as_ref())
        .map_err(|e| e.to_string())?;
    state
        .db
        .get_mcp_server(&server.id)
        .map_err(|e| e.to_string())?
        .ok_or_else(|| "Failed to read back saved MCP server.".to_string())
}

#[tauri::command]
pub fn delete_mcp_server(state: State<AppState>, id: String) -> Result<bool, String> {
    state.db.delete_mcp_server(&id).map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn mcp_list_tools(
    state: State<'_, AppState>,
    server_id: String,
) -> Result<Vec<orchevia_core::mcp::McpToolInfo>, String> {
    let server = state
        .db
        .get_mcp_server(&server_id)
        .map_err(|e| e.to_string())?
        .ok_or_else(|| format!("Unknown MCP server '{server_id}'."))?;
    // Discovery runs on a blocking thread so a slow server never stalls the
    // async runtime; bounded at 45 s (first `uvx` run downloads the package).
    let cancel = state.cancel.flag_for(&format!("mcp-discover-{server_id}"));
    let db = state.db.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let tools =
            orchevia_core::mcp::list_tools(&server, std::time::Duration::from_secs(45), &cancel)?;
        remember_tools(&db, &server, &tools);
        Ok(tools)
    })
    .await
    .map_err(|e| format!("MCP discovery failed to join: {e}"))?
}

/// What each saved app could do when it last showed its tools, by the id of the
/// app. Starts nothing.
#[tauri::command]
pub fn remembered_mcp_tools(
    state: State<AppState>,
) -> Result<std::collections::HashMap<String, draft_context::RememberedTools>, String> {
    let servers = state.db.list_mcp_servers().map_err(|e| e.to_string())?;
    state
        .db
        .remembered_mcp_tools(&servers)
        .map_err(|e| e.to_string())
}

/// Keep a tool list for later drafts. Losing it only costs a new start.
fn remember_tools(
    db: &SqliteDb,
    server: &McpServerConfig,
    tools: &[orchevia_core::mcp::McpToolInfo],
) {
    let known = orchevia_core::draft_context::known_tools(tools);
    if let Err(e) = db.remember_mcp_tools(server, &known, chrono::Utc::now()) {
        eprintln!("[orchevia] could not remember the tools of an app: {e}");
    }
}

/// Check one MCP server on request: found, started, tools listed, and the
/// tools saved workflows use. Never calls a tool; bounded at 45 s (a first
/// `npx`/`uvx` run downloads the package) and cancellable.
#[tauri::command]
pub async fn mcp_check_server(
    state: State<'_, AppState>,
    server_id: String,
) -> Result<orchevia_core::mcp::McpCheckReport, String> {
    let server = state
        .db
        .get_mcp_server(&server_id)
        .map_err(|e| e.to_string())?
        .ok_or_else(|| format!("Unknown MCP server '{server_id}'."))?;
    let workflows: Vec<orchevia_core::workflow::Workflow> = state
        .db
        .list_workflows()
        .map_err(|e| e.to_string())?
        .into_iter()
        .map(|stored| stored.definition)
        .collect();
    let required = orchevia_core::mcp::required_tools(&workflows, &server_id);
    let key = format!("mcp-check-{server_id}");
    // A fresh flag per check: an earlier cancel must not stop this one.
    state.cancel.remove(&key);
    let cancel = state.cancel.flag_for(&key);
    let registry = state.cancel.clone();
    let db = state.db.clone();
    let report = tauri::async_runtime::spawn_blocking(move || {
        let report = orchevia_core::mcp::check_server(
            &server,
            &required,
            std::time::Duration::from_secs(45),
            &cancel,
        );
        // A check that failed says nothing about the tools it had before.
        if !report.tools.is_empty() {
            remember_tools(&db, &server, &report.tools);
        }
        report
    })
    .await
    .map_err(|e| format!("MCP check failed to join: {e}"))?;
    registry.remove(&key);
    Ok(report)
}

#[tauri::command]
pub fn cancel_mcp_check(state: State<AppState>, server_id: String) -> bool {
    state.cancel.cancel(&format!("mcp-check-{server_id}"))
}

#[derive(Debug, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EnvPresence {
    pub name: String,
    pub present: bool,
}

/// Which of the named environment variables are visible to Orchevia (and
/// therefore to spawned MCP servers). Names only — values are never read,
/// returned, or logged. Lets users prove a shell-profile export actually
/// reached the desktop app before debugging the server itself.
#[tauri::command]
pub fn mcp_env_present(names: Vec<String>) -> Vec<EnvPresence> {
    names
        .into_iter()
        .take(20)
        .map(|raw| {
            let name = raw.trim().chars().take(64).collect::<String>();
            let present = !name.is_empty()
                && std::env::var_os(&name)
                    .map(|v| !v.is_empty())
                    .unwrap_or(false);
            EnvPresence { name, present }
        })
        .collect()
}

#[tauri::command]
pub fn mcp_preview(
    server_id: String,
    command: String,
    args: Vec<String>,
) -> Result<String, String> {
    let _ = server_id;
    Ok(orchevia_core::mcp::preview_server(
        &orchevia_core::mcp::McpServerConfig {
            id: server_id,
            name: String::new(),
            command,
            args,
            enabled: true,
            keys: Default::default(),
        },
    ))
}

// -- Automation: schedules, watchers, notifications (Milestone 5) ---------------

/// Starts runs for the background scheduler (validates + spawns like a
/// manual run, but marks the run id as scheduler-started).
#[derive(Clone)]
pub struct EngineStarter {
    pub db: Arc<SqliteDb>,
    pub cancel: CancellationRegistry,
}

impl orchevia_core::scheduler::RunStarter for EngineStarter {
    fn start_workflow_run(
        &self,
        workflow_id: &str,
        inputs: &std::collections::HashMap<String, String>,
    ) -> Result<String, String> {
        let stored = self
            .db
            .get_workflow(workflow_id)
            .map_err(|e| e.to_string())?
            .ok_or_else(|| format!("Unknown workflow '{workflow_id}'."))?;
        self.start_snapshot(stored.definition, inputs, true, None)
    }

    fn start_event_run(
        &self,
        workflow_id: &str,
        inputs: &std::collections::HashMap<String, String>,
        event: &orchevia_core::run_controls::StartEvent,
    ) -> Result<String, String> {
        let stored = self
            .db
            .get_workflow(workflow_id)
            .map_err(|e| e.to_string())?
            .ok_or_else(|| format!("Unknown workflow '{workflow_id}'."))?;
        self.start_snapshot(stored.definition, inputs, true, Some(event))
    }

    fn look_at_waiting(&self, workflow_id: &str) {
        let engine = Engine::new(Arc::clone(&self.db), self.cancel.clone());
        let workflow_id = workflow_id.to_string();
        // Not awaited: the watchers go on meanwhile, and what fails now is
        // looked at again when somebody opens it or before it is sent.
        drop(tokio::task::spawn_blocking(move || {
            engine.look_at_waiting(&workflow_id)
        }));
    }
}
impl EngineStarter {
    pub(crate) fn start_snapshot(
        &self,
        workflow: Workflow,
        inputs: &std::collections::HashMap<String, String>,
        scheduled: bool,
        event: Option<&orchevia_core::run_controls::StartEvent>,
    ) -> Result<String, String> {
        orchevia_core::scheduler::validate_dispatch_inputs(&self.db, &workflow, inputs)?;
        let source = if scheduled { "sched" } else { "remote" };
        let run_id = format!("run-{source}-{}", Uuid::new_v4().simple());
        let engine = Engine::new(Arc::clone(&self.db), self.cancel.clone());
        match event {
            Some(event) => engine.start_for_event(&workflow, &run_id, inputs, event),
            None => engine.start_run(&workflow, &run_id, inputs),
        }
        .map_err(|e| e.to_string())?;
        let run_id_clone = run_id.clone();
        tokio::spawn(async move {
            engine.execute(workflow, run_id_clone).await;
        });
        Ok(run_id)
    }
}

#[tauri::command]
pub fn list_schedules(
    state: State<AppState>,
) -> Result<Vec<orchevia_core::schedule::Schedule>, String> {
    state.db.list_schedules().map_err(|e| e.to_string())
}

#[tauri::command]
pub fn save_schedule(
    state: State<AppState>,
    schedule: orchevia_core::schedule::Schedule,
    expected: Option<orchevia_core::schedule::Schedule>,
) -> Result<orchevia_core::schedule::Schedule, String> {
    // Keep run bookkeeping from the stored copy and recompute the next slot
    // when timing changes or the schedule is re-enabled, so the UI shows it
    // immediately and never keeps a slot from the old timing.
    let saved = orchevia_core::scheduler::save_schedule_if_unchanged(
        &state.db,
        &schedule,
        chrono::Utc::now(),
        expected.as_ref(),
    )?;
    state.scheduler_wake.notify_one();
    Ok(saved)
}

#[tauri::command]
pub fn delete_schedule(state: State<AppState>, id: String) -> Result<bool, String> {
    state.db.delete_schedule(&id).map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn fire_schedule_now(
    state: State<'_, AppState>,
    id: String,
    // The workflow that was confirmed for this start, if one was.
    workflow_id: Option<String>,
) -> Result<RunStarted, String> {
    let schedule = schedule_to_fire(&state.db, &id, workflow_id.as_deref())?;
    let inputs = orchevia_core::scheduler::schedule_inputs(&state.db, &schedule, true)?;
    let starter = EngineStarter {
        db: Arc::clone(&state.db),
        cancel: state.cancel.clone(),
    };
    let run_id = starter.start_workflow_run(&schedule.workflow_id, &inputs)?;
    // Record the manual fire on the stored row without overwriting a
    // concurrent scheduler check or save.
    let _ = orchevia_core::scheduler::record_manual_run(
        &state.db,
        &schedule.id,
        &run_id,
        chrono::Utc::now(),
    );
    Ok(RunStarted { run_id })
}

fn schedule_to_fire(
    db: &SqliteDb,
    id: &str,
    confirmed: Option<&str>,
) -> Result<orchevia_core::schedule::Schedule, String> {
    let schedule = db
        .get_schedule(id)
        .map_err(|e| e.to_string())?
        .ok_or_else(|| format!("Unknown schedule '{id}'."))?;
    if confirmed.is_some_and(|workflow| workflow != schedule.workflow_id) {
        return Err("This schedule now starts another workflow. Refresh and try again.".into());
    }
    Ok(schedule)
}

/// GitHub's answer about the latest release, for the app window and a paired
/// browser. The window's content policy allows no outside requests, so it asks
/// here. One fixed public address: no redirects, account or browser data.
#[tauri::command]
pub async fn latest_release() -> Result<serde_json::Value, String> {
    let response = reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(std::time::Duration::from_secs(15))
        .build()
        .map_err(|_| "Network unavailable.")?
        .get("https://api.github.com/repos/iazaran/orchevia/releases/latest")
        .header("User-Agent", "Orchevia")
        .header("Accept", "application/vnd.github+json")
        .send()
        .await
        .map_err(|_| "Could not reach GitHub to check for updates.")?;
    if let Some(error) = release_refusal(response.status().as_u16()) {
        return Err(error);
    }
    crate::connection::read_json(response)
        .await
        .map_err(|_| "Could not read GitHub's answer to the update check.".to_string())
}

/// Same wording as `fetchUpdateCheck` in `src/lib/updates.ts`.
fn release_refusal(status: u16) -> Option<String> {
    match status {
        200..=299 => None,
        404 => Some("No published release was found.".into()),
        _ => Some(format!("GitHub answered {status} to the update check.")),
    }
}

/// Tray, platform and install facts for the Background and Updates sections.
#[tauri::command]
pub fn desktop_info(
    app: tauri::AppHandle,
    state: State<AppState>,
) -> orchevia_core::desktop::DesktopInfo {
    orchevia_core::desktop::desktop_info(
        state.tray_available.get().copied().flatten(),
        updater_configured(&app),
    )
}

/// The build carries the public key that verifies update signatures
/// (`plugins.updater.pubkey` in `tauri.conf.json`).
fn updater_configured(app: &tauri::AppHandle) -> bool {
    app.config()
        .plugins
        .0
        .get("updater")
        .and_then(|updater| updater.get("pubkey"))
        .and_then(serde_json::Value::as_str)
        .is_some_and(|key| !key.trim().is_empty())
}

/// Give up when nothing arrives for this long, as after another Wi-Fi or a
/// night asleep. The whole download has no limit: a slow line needs its time.
const UPDATE_QUIET: std::time::Duration = std::time::Duration::from_secs(60);

fn gives_up(client: reqwest::ClientBuilder, quiet: std::time::Duration) -> reqwest::ClientBuilder {
    client.connect_timeout(quiet / 2).read_timeout(quiet)
}

/// Download the signed update for `version`, replace this copy and restart.
/// Refused for installs a package manager owns and while a run is running:
/// a restart would stop its CLIs and the run could not resume.
#[tauri::command]
pub async fn install_update(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    version: String,
) -> Result<(), String> {
    use tauri_plugin_updater::UpdaterExt;
    let kind = orchevia_core::desktop::install_kind();
    if !orchevia_core::desktop::supports_in_place_update(kind) || !updater_configured(&app) {
        return Err(match kind {
            "apt" => "Update it with apt: sudo apt update && sudo apt upgrade. Restart Orchevia afterwards.".into(),
            "deb" => "Download the new .deb and install it over this one.".into(),
            _ => "This copy cannot update itself; download the new version instead.".into(),
        });
    }
    orchevia_core::login_start::stays_here()?;
    no_running_runs(&state)?;
    let update = app
        .updater_builder()
        .configure_client(|client| gives_up(client, UPDATE_QUIET))
        .build()
        .map_err(|e| format!("Could not prepare the update: {e}"))?
        .check()
        .await
        .map_err(|e| format!("Could not fetch the update: {e}. Download it instead."))?
        .ok_or_else(|| "No newer signed update was found; download it instead.".to_string())?;
    if orchevia_core::updates::parse_version(&update.version)
        != orchevia_core::updates::parse_version(&version)
    {
        return Err(format!(
            "The signed update is {}, not {version}. Check again, then install.",
            update.version
        ));
    }
    let bytes = update
        .download(|_, _| {}, || {})
        .await
        .map_err(|e| {
            format!("Could not download the update: {e}. Nothing was changed. Check your connection and try again.")
        })?;
    // A schedule or the user may have started a run during the download.
    // From here no run or continuation is admitted, and any admitted before
    // is already recorded; the hold lifts if this returns early.
    let _hold = state.cancel.hold_admission();
    no_running_runs(&state)?;
    // This copy may have been started without a window. Said before: on Windows
    // the installer ends this program and opens the new one, so `install` only
    // comes back when it failed.
    let show_window = |value| {
        state
            .db
            .set_setting(orchevia_core::login_start::SHOW_WINDOW_ONCE, value)
    };
    let _ = show_window("1");
    if let Err(e) = update.install(bytes) {
        let _ = show_window("0");
        return Err(format!("Could not install the update: {e}"));
    }
    app.restart()
}

fn no_running_runs(state: &State<'_, AppState>) -> Result<(), String> {
    let running = orchevia_core::nested::running_runs(&state.db).map_err(|e| e.to_string())?;
    if running == 0 {
        return Ok(());
    }
    Err(format!(
        "Finish or cancel the {running} running workflow{} first: restarting would stop {}.",
        if running == 1 { "" } else { "s" },
        if running == 1 { "it" } else { "them" }
    ))
}

/// Save everything Orchevia stores to one file the person picks. `None` when
/// the dialog was cancelled.
#[tauri::command]
pub async fn save_backup(app: tauri::AppHandle) -> Result<Option<String>, String> {
    use tauri_plugin_dialog::DialogExt;
    tauri::async_runtime::spawn_blocking(move || {
        let name = format!(
            "Orchevia backup {}.db",
            chrono::Local::now().format("%Y-%m-%d")
        );
        let Some(chosen) = app
            .dialog()
            .file()
            .set_file_name(name)
            .add_filter("Orchevia backup", &["db"])
            .blocking_save_file()
        else {
            return Ok(None);
        };
        let path = chosen
            .into_path()
            .map_err(|e| format!("Cannot save there: {e}"))?;
        orchevia_core::backup::save(
            &crate::default_db_path(&app),
            &path,
            orchevia_core::updates::current_version(),
        )?;
        Ok(Some(path.to_string_lossy().into_owned()))
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Pick a backup and check it. Nothing is replaced before `restore_backup`.
/// `automatic` starts in the folder of the copies that Orchevia made itself.
#[tauri::command]
pub async fn choose_backup(
    app: tauri::AppHandle,
    automatic: bool,
) -> Result<Option<orchevia_core::backup::BackupSummary>, String> {
    use tauri_plugin_dialog::DialogExt;
    restore_allowed(&app)?;
    tauri::async_runtime::spawn_blocking(move || {
        let mut dialog = app.dialog().file().add_filter("Orchevia backup", &["db"]);
        if automatic {
            let folder = orchevia_core::backup::folder(&crate::default_db_path(&app));
            if !folder.is_dir() {
                return Err(
                    "There is no automatic copy yet. Orchevia makes one before an update or \
                     a restore."
                        .into(),
                );
            }
            dialog = dialog.set_directory(folder);
        }
        let Some(chosen) = dialog.blocking_pick_file() else {
            return Ok(None);
        };
        let path = chosen
            .into_path()
            .map_err(|e| format!("Cannot read it: {e}"))?;
        orchevia_core::backup::prepare(
            &crate::default_db_path(&app),
            &path,
            orchevia_core::updates::current_version(),
        )
        .map(Some)
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Forget the file from `choose_backup`.
#[tauri::command]
pub fn discard_backup(app: tauri::AppHandle) {
    orchevia_core::backup::discard(&crate::default_db_path(&app));
}

/// Restart with the file from `choose_backup`.
#[tauri::command]
pub fn restore_backup(app: tauri::AppHandle) -> Result<(), String> {
    use tauri::Manager;
    let state = app.try_state::<AppState>();
    let _hold = state.as_ref().map(|state| state.cancel.hold_admission());
    restore_allowed(&app)?;
    orchevia_core::backup::confirm(&crate::default_db_path(&app))?;
    app.restart()
}

fn restore_allowed(app: &tauri::AppHandle) -> Result<(), String> {
    use tauri::Manager;
    // Without a database that could be opened, there is nothing to protect.
    let Some(state) = app.try_state::<AppState>() else {
        return Ok(());
    };
    no_running_runs(&state)?;
    // The web would keep a computer that can no longer answer.
    if orchevia_core::connected::State::device_id_for_cleanup(&state.db).is_some() {
        return Err(
            "Disconnect this computer from the web workspace first. You can connect it again \
             after the restore."
                .into(),
        );
    }
    Ok(())
}

/// Quit from inside the app: on desktops without a tray (GNOME without the
/// AppIndicator extension) this is the only way out of background mode.
#[tauri::command]
pub fn quit_app(app: tauri::AppHandle) {
    app.exit(0);
}

/// Use the choice in Settings for keeping the computer awake during runs.
pub fn keep_awake_as_chosen(db: &SqliteDb) {
    use orchevia_core::awake;
    awake::configure(awake::KeepAwake::from_setting(
        db.get_setting(awake::KEEP_AWAKE_SETTING)
            .unwrap_or_default()
            .as_deref(),
    ));
}

/// Runs whose processes a quit would stop. Paused runs wait safely, and a run
/// of a command in a terminal goes on without the app.
pub fn running_run_count(db: &SqliteDb) -> usize {
    db.own_running_runs().unwrap_or(0)
}

/// The app asked to quit while runs were running: drop the pending quit so
/// the next close asks again.
#[tauri::command]
pub fn cancel_quit(state: State<AppState>) {
    state
        .quit_pending
        .store(false, std::sync::atomic::Ordering::SeqCst);
}

/// Open one of Orchevia's own GitHub pages (release notes, downloads).
#[tauri::command]
pub fn open_external_url(url: String) -> Result<(), String> {
    orchevia_core::desktop::open_external(&url)
}

/// Open a web or mail link the person clicked (and confirmed) in the app.
#[tauri::command]
pub fn open_link(url: String) -> Result<(), String> {
    orchevia_core::desktop::open_web_link(&url)
}

/// Announce an available release once: Inbox entry, plus a desktop
/// notification when system notifications are on.
#[tauri::command]
pub fn record_update_notice(state: State<AppState>, version: String) -> Result<bool, String> {
    orchevia_core::updates::record_update_notice(&state.db, &version)
}

#[tauri::command]
pub fn schedule_preview(
    kind: orchevia_core::schedule::ScheduleKind,
    timezone: String,
    count: Option<u8>,
) -> Result<Vec<String>, String> {
    // Reuse the same validators the save path uses.
    let probe = orchevia_core::schedule::Schedule {
        approved_risks: Vec::new(),
        id: "preview".into(),
        name: "preview".into(),
        workflow_id: "preview".into(),
        inputs: Default::default(),
        kind: kind.clone(),
        timezone: timezone.clone(),
        enabled: true,
        trusted: true,
        missed_policy: orchevia_core::schedule::MissedPolicy::Skip,
        last_run_at: None,
        next_run_at: None,
        last_status: None,
        deferred_slot: None,
    };
    let errors = probe.validate();
    if !errors.is_empty() {
        return Err(errors.join("; "));
    }
    Ok(orchevia_core::schedule::upcoming(
        &kind,
        &timezone,
        chrono::Utc::now(),
        count.unwrap_or(3) as usize,
    )
    .into_iter()
    .map(|dt| dt.to_rfc3339())
    .collect())
}

#[tauri::command]
pub fn list_watchers(
    state: State<AppState>,
) -> Result<Vec<orchevia_core::schedule::Watcher>, String> {
    state.db.list_watchers().map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn save_watcher(
    state: State<'_, AppState>,
    watcher: orchevia_core::schedule::Watcher,
    expected: Option<orchevia_core::schedule::Watcher>,
) -> Result<orchevia_core::schedule::Watcher, String> {
    keep_watcher(&state, watcher, expected.as_ref()).await
}

async fn keep_watcher(
    state: &AppState,
    mut watcher: orchevia_core::schedule::Watcher,
    expected: Option<&orchevia_core::schedule::Watcher>,
) -> Result<orchevia_core::schedule::Watcher, String> {
    let _turn = state.watcher_turn.lock().await;
    let stored = |id: &str| state.db.get_watcher(id).map_err(|e| e.to_string());
    // Enabling is the trust opt-in; declared repository bindings must agree.
    if watcher.enabled {
        let known = stored(&watcher.id)?.is_some();
        let problems = watcher_problems(&state.db, watcher.clone()).await?;
        if let Some(problem) = problems.into_iter().next() {
            return Err(problem);
        }
        if known && stored(&watcher.id)?.is_none() {
            return Err("This automation was deleted in the meantime.".into());
        }
    }
    // Read after that: it can have checked for something new meanwhile.
    if expected.is_none() {
        watcher.prepare_save(stored(&watcher.id)?.as_ref());
    } else {
        // The guarded write merges current poll information on every attempt.
        watcher.normalize();
    }
    state
        .db
        .save_watcher_if_unchanged(&watcher, expected)
        .map_err(|e| e.to_string())?;
    state.scheduler_wake.notify_one();
    stored(&watcher.id)?.ok_or_else(|| "Failed to read back saved automation.".to_string())
}

/// Why this watcher cannot be on. It asks Git about its folders, which takes a
/// while on a slow drive, so never on the thread of the window.
async fn watcher_problems(
    db: &Arc<orchevia_core::db::SqliteDb>,
    mut watcher: orchevia_core::schedule::Watcher,
) -> Result<Vec<String>, String> {
    watcher.normalize();
    let db = Arc::clone(db);
    tokio::task::spawn_blocking(move || {
        match orchevia_core::scheduler::validate_watcher_workflow(&db, &watcher) {
            Ok(()) => Vec::new(),
            Err(message) => vec![message],
        }
    })
    .await
    .map_err(|e| e.to_string())
}

/// Look once at the site, page or mailbox of a watcher, to see what it finds
/// before it is saved. Nothing is recorded and nothing starts.
#[tauri::command]
pub async fn try_watcher(
    state: State<'_, AppState>,
    watcher: orchevia_core::schedule::Watcher,
) -> Result<orchevia_core::watch_web::Look, String> {
    orchevia_core::watch_web::look(&state.db, &watcher).await
}

#[tauri::command]
pub async fn watcher_scope_issues(
    state: State<'_, AppState>,
    watcher: orchevia_core::schedule::Watcher,
) -> Result<Vec<String>, String> {
    watcher_problems(&state.db, watcher).await
}

#[tauri::command]
pub async fn delete_watcher(state: State<'_, AppState>, id: String) -> Result<bool, String> {
    let _turn = state.watcher_turn.lock().await;
    state.db.delete_watcher(&id).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn workflow_risks(
    state: State<AppState>,
    workflow: Workflow,
) -> Result<Vec<orchevia_core::trust::RiskCategory>, String> {
    let profiles = state
        .db
        .list_effective_agent_profiles()
        .map_err(|e| e.to_string())?;
    let mut risks = orchevia_core::trust::workflow_risks_with_profiles(&workflow, &profiles);
    let below = orchevia_core::nested::below(&state.db, &workflow);
    risks.extend(orchevia_core::trust::nested_risks(&below, &profiles));
    Ok(risks.into_iter().collect())
}

#[tauri::command(async)]
pub fn get_run_findings(
    state: State<AppState>,
    run_id: String,
) -> Result<Vec<orchevia_core::review::GroupedFinding>, String> {
    if state
        .db
        .get_run(&run_id)
        .map_err(|e| e.to_string())?
        .is_some_and(|r| r.execution.options.dry_run)
    {
        return Ok(Vec::new());
    }
    let workflow = state
        .db
        .get_run_workflow(&run_id)
        .map_err(|e| e.to_string())?
        .ok_or_else(|| format!("Unknown run '{run_id}'."))?;
    let results = state
        .db
        .list_node_results(&run_id)
        .map_err(|e| e.to_string())?;
    Ok(orchevia_core::review::run_review_findings(
        &workflow,
        &results,
        |id| {
            state
                .db
                .get_agent_profile(id)
                .ok()
                .flatten()
                .map(|p| p.name)
        },
    ))
}

#[tauri::command(async)]
pub fn list_notifications(
    state: State<AppState>,
    limit: Option<i64>,
    unread_only: Option<bool>,
) -> Result<Vec<orchevia_core::notify::Notification>, String> {
    state
        .db
        .list_notifications(limit.unwrap_or(50), unread_only.unwrap_or(false))
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn mark_notification_read(state: State<AppState>, id: i64) -> Result<(), String> {
    state
        .db
        .mark_notification_read(id)
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn mark_all_notifications_read(state: State<AppState>) -> Result<(), String> {
    state
        .db
        .mark_all_notifications_read()
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn get_notification_prefs(
    state: State<AppState>,
) -> Result<orchevia_core::notify::NotificationPrefs, String> {
    state.db.get_notification_prefs().map_err(|e| e.to_string())
}

#[tauri::command]
pub fn set_notification_prefs(
    state: State<AppState>,
    prefs: orchevia_core::notify::NotificationPrefs,
) -> Result<(), String> {
    state
        .db
        .set_notification_prefs(&prefs)
        .map_err(|e| e.to_string())
}

/// The changes that somebody closed in the bar at the top, and the version that they
/// started with. Mirrored in `important-changes.ts`, which writes it.
const IMPORTANT_CHANGES_SETTING: &str = "ui.importantChanges";
const MAX_IMPORTANT_CHANGES_BYTES: usize = 4_000;

const ALLOWED_SETTINGS: &[&str] = &[
    "background.mode",
    orchevia_core::awake::KEEP_AWAKE_SETTING,
    "notifications.os",
    orchevia_core::language::SETTING,
    "ui.theme",
    "ui.sidebarCollapsed",
    IMPORTANT_CHANGES_SETTING,
    "updates.check",
    "updates.dismissedVersion",
    "onboarding.completed",
    "workflow.assistanceProfileId",
    orchevia_core::agents::PERMISSION_DEFAULT_SETTING,
    orchevia_core::abilities::ABILITIES_SETTING,
    "usage.plans",
    "usage.planShare",
    orchevia_core::budget::SETTING,
    orchevia_core::workspace::WORKSPACE_ROOT_SETTING,
    orchevia_core::work_signals::PERSONAL_SETTING,
    orchevia_core::work_signals::SHORTCUTS_SETTING,
    orchevia_core::undo::SETTING,
    orchevia_core::by_hand::SETTING,
    orchevia_core::by_hand::AGAIN_SETTING,
    benefit::SETTING,
    // The release whose What's new card on Home was closed.
    "whatsNew.seen",
];

/// User-taught model names per adapter ("claude" | "codex" | "custom").
/// Neither CLI exposes a non-interactive model list (Claude Code tracks it as
/// an open feature request; Codex only has the interactive /model picker),
/// and querying provider APIs would need API keys Orchevia will never ask
/// for — so users teach Orchevia their models once, and every profile editor
/// suggests the union of presets + these. Stored as JSON in settings.
fn custom_models_key(adapter: &str) -> Option<String> {
    let kind = orchevia_core::agents::AdapterKind::parse(adapter.trim())?;
    Some(format!("models.custom.{}", kind.as_str()))
}

fn parse_custom_models(json: &str) -> Result<Vec<String>, String> {
    let raw: Vec<serde_json::Value> =
        serde_json::from_str(json).map_err(|_| "Model list must be JSON.".to_string())?;
    if raw.len() > 50 {
        return Err("At most 50 custom models per adapter.".to_string());
    }
    let mut out = Vec::with_capacity(raw.len());
    for item in raw {
        let name = item.as_str().unwrap_or("").trim();
        if name.is_empty() {
            continue;
        }
        if name.len() > 120 {
            return Err("Model names must be at most 120 characters.".to_string());
        }
        if !out.iter().any(|n: &String| n == name) {
            out.push(name.to_string());
        }
    }
    Ok(out)
}

#[tauri::command]
pub fn list_custom_models(state: State<AppState>, adapter: String) -> Result<Vec<String>, String> {
    let key = custom_models_key(&adapter).ok_or_else(|| "Unknown adapter.".to_string())?;
    match state.db.get_setting(&key).map_err(|e| e.to_string())? {
        None => Ok(Vec::new()),
        Some(json) => parse_custom_models(&json),
    }
}

#[tauri::command]
pub fn save_custom_models(
    state: State<AppState>,
    adapter: String,
    models: Vec<String>,
) -> Result<Vec<String>, String> {
    let key = custom_models_key(&adapter).ok_or_else(|| "Unknown adapter.".to_string())?;
    let cleaned = parse_custom_models(&serde_json::to_string(&models).unwrap_or_default())?;
    let stored = serde_json::to_string(&cleaned).map_err(|e| e.to_string())?;
    state
        .db
        .set_setting(&key, &stored)
        .map_err(|e| e.to_string())?;
    Ok(cleaned)
}

#[tauri::command]
pub fn get_setting(state: State<AppState>, key: String) -> Result<Option<String>, String> {
    get_setting_for_db(&state.db, &key)
}

fn get_setting_for_db(db: &SqliteDb, key: &str) -> Result<Option<String>, String> {
    if !ALLOWED_SETTINGS.contains(&key) {
        return Err(format!("Setting '{key}' is not user-configurable."));
    }
    db.get_setting(key).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn set_setting(
    app: tauri::AppHandle,
    state: State<AppState>,
    key: String,
    value: String,
) -> Result<(), String> {
    set_setting_for_db(&state.db, &key, &value)?;
    if key == orchevia_core::language::SETTING {
        orchevia_core::language::configure(orchevia_core::language::Language::parse(&value)?);
        crate::tray::say_again(&app);
    }
    if key == orchevia_core::awake::KEEP_AWAKE_SETTING {
        orchevia_core::awake::configure(orchevia_core::awake::KeepAwake::parse(&value)?);
    }
    if key == orchevia_core::budget::SETTING {
        orchevia_core::budget::forget_told(&state.db);
        // The new amount may be used up already.
        orchevia_core::budget::check(&state.db, chrono::Utc::now());
        // Schedules may start again.
        state.scheduler_wake.notify_one();
    }
    Ok(())
}

/// The monthly budget for AI steps and what this month has cost so far.
#[tauri::command(async)]
pub fn budget_status(
    state: State<AppState>,
) -> Result<orchevia_core::budget::BudgetStatus, String> {
    orchevia_core::budget::status(&state.db, chrono::Utc::now()).map_err(|e| e.to_string())
}

/// Start Orchevia when the person signs in to this computer, or stop doing so.
#[tauri::command]
pub fn set_start_at_login(enabled: bool) -> Result<(), String> {
    orchevia_core::login_start::set_enabled(enabled)
}

fn set_setting_for_db(db: &SqliteDb, key: &str, value: &str) -> Result<(), String> {
    if !ALLOWED_SETTINGS.contains(&key) {
        return Err(format!("Setting '{key}' is not user-configurable."));
    }
    if key == "updates.check" && value != "0" && value != "1" {
        return Err("Update checks are on ('1') or off ('0').".to_string());
    }
    if key == orchevia_core::undo::SETTING && value != "0" && value != "1" {
        return Err("Copies for undoing are on ('1') or off ('0').".to_string());
    }
    if key == orchevia_core::language::SETTING {
        orchevia_core::language::Language::parse(value)?;
    }
    if key == orchevia_core::awake::KEEP_AWAKE_SETTING {
        orchevia_core::awake::KeepAwake::parse(value)?;
    }
    if key == "updates.dismissedVersion" && orchevia_core::updates::parse_version(value).is_none() {
        return Err(format!("'{value}' is not a release version."));
    }
    // The plans document is JSON; it stays bounded but needs more room than
    // scalar preferences.
    let max_len = if key.starts_with("usage.") || key == orchevia_core::abilities::ABILITIES_SETTING
    {
        8000
    } else if key == orchevia_core::workspace::WORKSPACE_ROOT_SETTING {
        orchevia_core::workspace::MAX_ROOT_BYTES
    } else if key == orchevia_core::work_signals::PERSONAL_SETTING {
        orchevia_core::work_signals::MAX_PERSONAL_BYTES
    } else if key == orchevia_core::work_signals::SHORTCUTS_SETTING {
        orchevia_core::work_signals::MAX_SHORTCUTS_BYTES
    } else if key == orchevia_core::by_hand::SETTING || key == orchevia_core::by_hand::AGAIN_SETTING
    {
        orchevia_core::by_hand::MAX_BYTES
    } else if key == benefit::SETTING {
        benefit::MAX_BYTES
    } else if key == IMPORTANT_CHANGES_SETTING {
        MAX_IMPORTANT_CHANGES_BYTES
    } else {
        200
    };
    if value.len() > max_len {
        return Err("Setting value too long.".to_string());
    }
    if key == orchevia_core::agents::PERMISSION_DEFAULT_SETTING {
        orchevia_core::agents::parse_permission_default(value)?;
    }
    if key == orchevia_core::abilities::ABILITIES_SETTING {
        orchevia_core::abilities::parse_abilities_setting(value)?;
    }
    if key == orchevia_core::workspace::WORKSPACE_ROOT_SETTING {
        orchevia_core::workspace::validate_root_setting(value)?;
    }
    if key == orchevia_core::work_signals::PERSONAL_SETTING {
        orchevia_core::work_signals::validate_personal_setting(value)?;
    }
    if key == orchevia_core::work_signals::SHORTCUTS_SETTING {
        orchevia_core::work_signals::validate_shortcuts(value)?;
    }
    if key == orchevia_core::by_hand::SETTING {
        orchevia_core::by_hand::validate(value)?;
    }
    if key == orchevia_core::by_hand::AGAIN_SETTING {
        orchevia_core::by_hand::validate_again(value)?;
    }
    if key == benefit::SETTING {
        benefit::parse(value)?;
    }
    orchevia_core::usage::validate_usage_setting(key, value)?;
    db.set_setting(key, value).map_err(|e| e.to_string())
}

#[tauri::command(async)]
pub fn list_runs(state: State<AppState>, limit: Option<i64>) -> Result<Vec<StoredRun>, String> {
    state
        .db
        .list_runs(limit.unwrap_or(50).clamp(1, 500))
        .map_err(|e| e.to_string())
}

/// Search the whole run history, not only the recent runs of `list_runs`.
#[tauri::command(async)]
pub fn search_runs(
    state: State<AppState>,
    filter: orchevia_core::db::RunFilter,
) -> Result<Vec<StoredRun>, String> {
    state.db.search_runs(&filter).map_err(|e| e.to_string())
}

/// Runs still pending, running or waiting, however old: they stay on Home and
/// in the sidebar count when many newer runs push them out of `list_runs`.
#[tauri::command(async)]
pub fn list_active_runs(state: State<AppState>) -> Result<Vec<StoredRun>, String> {
    state.db.list_active_runs().map_err(|e| e.to_string())
}

#[tauri::command(async)]
pub fn get_run(state: State<AppState>, run_id: String) -> Result<Option<StoredRun>, String> {
    state.db.get_run(&run_id).map_err(|e| e.to_string())
}

#[tauri::command(async)]
pub fn get_run_workflow(
    state: State<AppState>,
    run_id: String,
) -> Result<Option<Workflow>, String> {
    state
        .db
        .get_run_workflow(&run_id)
        .map_err(|e| e.to_string())
}

/// The workflows that it runs, as they were when the first run began.
#[tauri::command]
pub fn run_definitions(state: State<AppState>, run_id: String) -> Result<Vec<Workflow>, String> {
    state.db.run_definitions(&run_id).map_err(|e| e.to_string())
}

#[tauri::command(async)]
pub fn get_run_results(
    state: State<AppState>,
    run_id: String,
) -> Result<Vec<StoredNodeResult>, String> {
    state
        .db
        .list_node_results(&run_id)
        .map_err(|e| e.to_string())
}

/// The workspace root: steps with no folder of their own run in
/// `<root>/<Workflow name>`.
#[tauri::command]
pub fn workspace_root(state: State<AppState>) -> Result<String, String> {
    orchevia_core::workspace::root(&state.db)
        .map(|root| root.to_string_lossy().into_owned())
        .ok_or_else(|| {
            "No home folder: set a workspace folder in Settings → Tools & folders.".to_string()
        })
}

/// Verified outputs for this run, newest first.
#[tauri::command]
pub async fn list_run_files(
    state: State<'_, AppState>,
    run_id: String,
) -> Result<orchevia_core::outputs::RunFiles, String> {
    let db = Arc::clone(&state.db);
    tauri::async_runtime::spawn_blocking(move || {
        orchevia_core::outputs::list_run_files(&db, &run_id)
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Other files that changed in the run's folders while it worked.
#[tauri::command]
pub async fn list_changed_files(
    state: State<'_, AppState>,
    run_id: String,
) -> Result<orchevia_core::outputs::RunFiles, String> {
    let db = Arc::clone(&state.db);
    tauri::async_runtime::spawn_blocking(move || {
        orchevia_core::outputs::list_changed_files(&db, &run_id)
    })
    .await
    .map_err(|e| e.to_string())?
}

/// What a run changed in the files of the folders its steps worked in.
#[tauri::command]
pub async fn run_changes(
    state: State<'_, AppState>,
    run_id: String,
) -> Result<undo::RunChanges, String> {
    let db = Arc::clone(&state.db);
    tauri::async_runtime::spawn_blocking(move || undo::changes(&db, &run_id))
        .await
        .map_err(|e| e.to_string())?
}

/// What is certain about a run, with the files of this computer as they are
/// now. Asks no service.
#[tauri::command]
pub async fn run_evidence(
    state: State<'_, AppState>,
    run_id: String,
) -> Result<evidence::Evidence, String> {
    let db = Arc::clone(&state.db);
    tauri::async_runtime::spawn_blocking(move || evidence::of_run(&db, &run_id))
        .await
        .map_err(|e| e.to_string())?
}

/// A workflow as a process, and what changes would do to it. Starts, saves and
/// sends nothing.
#[tauri::command]
pub async fn what_if(
    state: State<'_, AppState>,
    request: what_if::Request,
) -> Result<what_if::WhatIf, String> {
    let db = Arc::clone(&state.db);
    tauri::async_runtime::spawn_blocking(move || what_if::look(&db, &request, chrono::Utc::now()))
        .await
        .map_err(|e| e.to_string())?
}

/// What the work of a period brought, from the real runs of this computer.
#[tauri::command]
pub async fn what_it_brought(
    state: State<'_, AppState>,
    request: benefit::Request,
) -> Result<benefit::Benefit, String> {
    let db = Arc::clone(&state.db);
    tauri::async_runtime::spawn_blocking(move || benefit::what_it_brought(&db, &request))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command(async)]
pub fn list_pilots(state: State<AppState>) -> Result<Vec<pilot::Pilot>, String> {
    pilot::list(&state.db).map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn pilot_result(
    state: State<'_, AppState>,
    id: String,
) -> Result<pilot::PilotResult, String> {
    let db = Arc::clone(&state.db);
    tauri::async_runtime::spawn_blocking(move || pilot::result(&db, &id, chrono::Utc::now()))
        .await
        .map_err(|e| e.to_string())?
        .map_err(|e| e.to_string())
}

/// Set up, time, begin, change, end or delete a pilot. `None`: it is deleted.
#[tauri::command]
pub async fn change_pilot(
    state: State<'_, AppState>,
    change: pilot::Change,
) -> Result<Option<pilot::Pilot>, String> {
    let db = Arc::clone(&state.db);
    tauri::async_runtime::spawn_blocking(move || pilot::change(&db, &change, chrono::Utc::now()))
        .await
        .map_err(|e| e.to_string())?
        .map_err(|e| e.to_string())
}

/// The same after asking GitHub whether the pull requests of the run changed.
#[tauri::command]
pub async fn look_at_evidence_again(
    state: State<'_, AppState>,
    run_id: String,
) -> Result<evidence::Evidence, String> {
    let db = Arc::clone(&state.db);
    tauri::async_runtime::spawn_blocking(move || evidence::look_online(&db, &run_id))
        .await
        .map_err(|e| e.to_string())?
}

/// What a person may not want to show in a text, before they share it.
/// `known` are values that the page knows from elsewhere, such as an account.
#[tauri::command]
pub async fn find_private_text(
    text: String,
    known: Vec<redact::PrivateText>,
) -> Result<Vec<redact::PrivateText>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let own = redact::of_this_computer();
        let own = own.iter().map(|(kind, value)| (*kind, value.as_str()));
        let known: Vec<_> = (known.iter())
            .map(|one| (one.kind, one.value.as_str()))
            .chain(own)
            .collect();
        redact::values(&text, &known)
    })
    .await
    .map_err(|e| e.to_string())
}

/// Put files back as they were before a run, or take that back (`again`).
#[tauri::command]
pub async fn put_files_back(
    state: State<'_, AppState>,
    run_id: String,
    files: Vec<undo::ChosenFile>,
    again: bool,
) -> Result<undo::RunChanges, String> {
    let db = Arc::clone(&state.db);
    tauri::async_runtime::spawn_blocking(move || undo::put_back(&db, &run_id, &files, again))
        .await
        .map_err(|e| e.to_string())?
}

/// How much room the copies take that undoing file changes needs.
#[tauri::command]
pub async fn undo_space(state: State<'_, AppState>) -> Result<u64, String> {
    let db = Arc::clone(&state.db);
    tauri::async_runtime::spawn_blocking(move || undo::tidy(&db))
        .await
        .map_err(|e| e.to_string())?
}

/// One of the run's files for preview: text, or base64 media.
#[tauri::command]
pub async fn read_run_file(
    state: State<'_, AppState>,
    run_id: String,
    path: String,
) -> Result<orchevia_core::outputs::RunFilePreview, String> {
    let db = Arc::clone(&state.db);
    tauri::async_runtime::spawn_blocking(move || {
        orchevia_core::outputs::read_run_file(&db, &run_id, &path)
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Open one of the run's documents or media files, or show it in its folder.
#[tauri::command]
pub async fn open_run_file(
    state: State<'_, AppState>,
    run_id: String,
    path: String,
    reveal: bool,
) -> Result<(), String> {
    let db = Arc::clone(&state.db);
    tauri::async_runtime::spawn_blocking(move || {
        orchevia_core::outputs::open_run_file(&db, &run_id, &path, reveal)
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Like save_text_as, only the system picker can supply the destination.
/// The source is verified both before the dialog and when copying.
#[tauri::command]
pub async fn save_run_file(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    run_id: String,
    path: String,
) -> Result<Option<String>, String> {
    use orchevia_core::outputs;
    use tauri_plugin_dialog::DialogExt;
    let db = Arc::clone(&state.db);
    tauri::async_runtime::spawn_blocking(move || {
        let source = outputs::run_file(&db, &run_id, &path)?;
        let name = std::path::Path::new(&source.path)
            .file_name()
            .and_then(|n| n.to_str())
            .ok_or_else(|| "This file has no usable name.".to_string())?;
        let Some(chosen) = app.dialog().file().set_file_name(name).blocking_save_file() else {
            return Ok(None);
        };
        let destination = chosen
            .into_path()
            .map_err(|e| format!("Cannot save there: {e}"))?;
        outputs::save_run_file(&db, &run_id, &path, &destination)?;
        Ok(Some(destination.to_string_lossy().into_owned()))
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Remove a finished run's own worktree when Git has everything in it.
/// Ignored files keep it until the person agrees to lose them.
#[tauri::command]
pub async fn remove_run_worktree(
    state: State<'_, AppState>,
    run_id: String,
    ignored_too: bool,
) -> Result<orchevia_core::worktree::WorktreeRemoval, String> {
    let db = Arc::clone(&state.db);
    tauri::async_runtime::spawn_blocking(move || {
        orchevia_core::worktree::remove_for_run(&db, &run_id, ignored_too)
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Show a run's own worktree in the file manager.
#[tauri::command]
pub async fn open_run_worktree(state: State<'_, AppState>, run_id: String) -> Result<(), String> {
    let db = Arc::clone(&state.db);
    tauri::async_runtime::spawn_blocking(move || {
        orchevia_core::worktree::open_for_run(&db, &run_id)
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Copies of projects that runs left on this computer. They are looked at one
/// by one with [`look_at_left_behind`], because that takes a while.
#[tauri::command]
pub async fn left_behind(state: State<'_, AppState>) -> Result<Vec<LeftBehind>, String> {
    let db = Arc::clone(&state.db);
    tauri::async_runtime::spawn_blocking(move || left_behind::list(&db))
        .await
        .map_err(|e| e.to_string())?
}

/// The size of one of these copies, and whether Git has everything in it.
#[tauri::command]
pub async fn look_at_left_behind(
    state: State<'_, AppState>,
    path: String,
) -> Result<LookedAt, String> {
    let db = Arc::clone(&state.db);
    tauri::async_runtime::spawn_blocking(move || left_behind::look_at(&db, &path))
        .await
        .map_err(|e| e.to_string())?
}

/// Remove one of these copies when Git has everything in it now.
#[tauri::command]
pub async fn remove_left_behind(
    state: State<'_, AppState>,
    path: String,
) -> Result<orchevia_core::worktree::WorktreeRemoval, String> {
    let db = Arc::clone(&state.db);
    tauri::async_runtime::spawn_blocking(move || left_behind::remove(&db, &path))
        .await
        .map_err(|e| e.to_string())?
}

/// Show one of these copies in the file manager.
#[tauri::command]
pub async fn open_left_behind(state: State<'_, AppState>, path: String) -> Result<(), String> {
    let db = Arc::clone(&state.db);
    tauri::async_runtime::spawn_blocking(move || left_behind::open(&db, &path))
        .await
        .map_err(|e| e.to_string())?
}

/// The worktree folders that deleting a run, all runs of a workflow or every
/// finished one removes only when Git has everything in them. Asked before the person
/// confirms, because the runs a step started have folders too.
#[tauri::command]
pub async fn run_worktree_folders(
    state: State<'_, AppState>,
    run_id: Option<String>,
    workflow_id: Option<String>,
) -> Result<Vec<String>, String> {
    let db = Arc::clone(&state.db);
    tauri::async_runtime::spawn_blocking(move || {
        let leaving = match (&run_id, &workflow_id) {
            (Some(id), _) => Leaving::Run(id),
            (None, Some(id)) => Leaving::Workflow(id),
            (None, None) => Leaving::Finished,
        };
        orchevia_core::worktree::folders_leaving(&db, leaving)
    })
    .await
    .map_err(|e| e.to_string())
}

/// Delete one finished run and its node results. Running/paused runs are
/// refused — cancel first, so the engine never writes into a deleted run.
#[tauri::command(async)]
pub fn delete_run(state: State<AppState>, run_id: String) -> Result<bool, String> {
    // Asked first: a run that has to stay keeps its worktrees.
    if state
        .db
        .may_delete_run(&run_id)
        .map_err(|e| e.to_string())?
    {
        orchevia_core::worktree::release_deleted(&state.db, Leaving::Run(&run_id));
    }
    let deleted = state.db.delete_run(&run_id).map_err(|e| e.to_string())?;
    let _ = undo::tidy(&state.db);
    Ok(deleted)
}

#[derive(Debug, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ClearedRuns {
    pub removed: usize,
    pub kept: usize,
}

/// Delete all finished runs and their results. Running/paused runs are kept.
#[tauri::command(async)]
pub fn clear_finished_runs(state: State<AppState>) -> Result<ClearedRuns, String> {
    orchevia_core::worktree::release_deleted(&state.db, Leaving::Finished);
    let (removed, kept) = state.db.clear_finished_runs().map_err(|e| e.to_string())?;
    let _ = undo::tidy(&state.db);
    Ok(ClearedRuns { removed, kept })
}

/// Render a safe display preview of a command (shell-escaped, display only).
#[tauri::command]
pub fn preview_command(executable: String, args: Vec<String>) -> Result<String, String> {
    Ok(CommandSpec {
        executable,
        args,
        working_dir: None,
        stdin: None,
    }
    .preview())
}

// -- Agent Profiles / adapters (Milestone 2) ----------------------------------

#[tauri::command]
pub fn list_adapters() -> Result<Vec<AdapterInfo>, String> {
    Ok(AdapterKind::all())
}

#[tauri::command]
pub fn list_agent_profiles(state: State<AppState>) -> Result<Vec<AgentProfile>, String> {
    state.db.list_agent_profiles().map_err(|e| e.to_string())
}

#[tauri::command]
pub fn list_agent_skills(
    adapter: AdapterKind,
    working_dir: Option<String>,
) -> Result<Vec<AgentSkillInfo>, String> {
    Ok(discover_agent_skills(
        adapter,
        working_dir.as_deref().map(std::path::Path::new),
    ))
}

#[tauri::command]
pub async fn verify_agent_speed(adapter: AdapterKind, model: String) -> Result<(), String> {
    orchevia_core::agent_speed::verify_agent_speed(adapter, model.trim()).await
}

#[tauri::command]
pub async fn save_agent_profile(
    state: State<'_, AppState>,
    profile: AgentProfile,
) -> Result<AgentProfile, String> {
    if profile.speed == Some(orchevia_core::agents::AgentSpeed::Fast) {
        if let Some(error) = profile.validate().into_iter().next() {
            return Err(error);
        }
        orchevia_core::agent_speed::verify_agent_speed(
            profile.adapter,
            profile.model.as_deref().unwrap_or_default().trim(),
        )
        .await?;
    }
    state
        .db
        .upsert_agent_profile(&profile)
        .map_err(|e| e.to_string())?;
    state
        .db
        .get_agent_profile(&profile.id)
        .map_err(|e| e.to_string())?
        .ok_or_else(|| "Failed to read back saved profile.".to_string())
}

#[tauri::command]
pub fn delete_agent_profile(state: State<AppState>, id: String) -> Result<bool, String> {
    state
        .db
        .delete_agent_profile(&id)
        .map_err(|e| e.to_string())
}

#[derive(Debug, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentPreview {
    pub executable: String,
    pub args: Vec<String>,
    pub preview: String,
    pub referenced_variables: Vec<String>,
}

#[tauri::command]
pub async fn preview_agent_command(
    state: State<'_, AppState>,
    profile_id: String,
    prompt_template: String,
    working_dir: Option<String>,
) -> Result<AgentPreview, String> {
    let profile = state
        .db
        .get_effective_agent_profile(&profile_id)
        .map_err(|e| e.to_string())?
        .ok_or_else(|| format!("The AI '{profile_id}' is not there any more."))?;
    orchevia_core::codex_options::look(&profile, working_dir.as_deref()).await;
    // Render a note, not secrets: placeholders stay unresolved in preview.
    // Fallible throughout: a profile whose directory vanished reports the
    // problem instead of panicking (no expect() on production paths).
    let spec = build_agent_command(&profile, &prompt_template, working_dir.as_deref())
        .or_else(|first_err| {
            build_agent_command(
                &profile,
                "prompt preview (unresolved variables shown verbatim)",
                None,
            )
            .map_err(|_| first_err)
        })
        .map_err(|e| e.to_string())?;
    Ok(AgentPreview {
        executable: spec.executable.clone(),
        args: spec.args.clone(),
        preview: spec.preview(),
        referenced_variables: referenced_variables(&prompt_template),
    })
}

/// One short real prompt with the profile at its effective permission level:
/// installed, signed in, reads and edits files headless. Only on request.
#[tauri::command]
pub async fn check_agent_setup(
    state: State<'_, AppState>,
    profile_id: String,
) -> Result<orchevia_core::setup_check::SetupCheckReport, String> {
    let profile = state
        .db
        .get_effective_agent_profile(&profile_id)
        .map_err(|e| e.to_string())?
        .ok_or_else(|| format!("The AI '{profile_id}' is not there any more."))?;
    tauri::async_runtime::spawn_blocking(move || {
        orchevia_core::setup_check::check_agent_setup(&profile)
    })
    .await
    .map_err(|e| format!("Setup check failed to join: {e}"))
}

/// What Claude Code or Codex brings from the user's own setup: the MCP servers
/// and connectors it loads itself, the browser extension, skills, personal
/// instructions and the rules its settings already allow. Runs only the CLI's
/// listing commands, never a prompt. The CLI comes from the first profile of
/// that adapter with its own executable, else its default name.
#[tauri::command]
pub async fn detect_agent_abilities(
    state: State<'_, AppState>,
    adapter: String,
) -> Result<orchevia_core::abilities::HostAbilities, String> {
    let kind = orchevia_core::agents::AdapterKind::parse(adapter.trim())
        .ok_or_else(|| format!("Unknown agent '{adapter}'."))?;
    let executable = state
        .db
        .list_agent_profiles()
        .map_err(|e| e.to_string())?
        .into_iter()
        .filter(|profile| profile.adapter == kind)
        .find_map(|profile| profile.executable.filter(|e| !e.trim().is_empty()));
    tauri::async_runtime::spawn_blocking(move || {
        orchevia_core::abilities::detect_abilities(
            kind,
            executable.as_deref(),
            orchevia_core::abilities::DETECT_TIMEOUT,
        )
    })
    .await
    .map_err(|e| format!("Detecting abilities failed to join: {e}"))?
}

/// How the person already works, for setup suggestions (v0.6.0): topic and
/// program counts from their own AI CLI and shell histories, read on this
/// computer only when they ask. No text is kept or sent anywhere.
#[tauri::command]
pub async fn scan_work_signals(
    options: orchevia_core::work_signals::ScanOptions,
) -> Result<orchevia_core::work_signals::WorkSignals, String> {
    tauri::async_runtime::spawn_blocking(move || orchevia_core::work_signals::scan(options))
        .await
        .map_err(|e| format!("Looking at your history failed to join: {e}"))?
}

/// What the person asked an AI again and again (v1.2.0): in the AI programs of
/// this computer, or in an export of chats that they pick. Read here only when
/// they ask; nothing is kept or sent anywhere. `None` when no file was picked.
#[tauri::command]
pub async fn find_repeated_work(
    app: tauri::AppHandle,
    source: RepeatSource,
) -> Result<Option<orchevia_core::repeated_work::RepeatedWork>, String> {
    use orchevia_core::repeated_work;
    use tauri_plugin_dialog::DialogExt;
    tauri::async_runtime::spawn_blocking(move || {
        if source == RepeatSource::Programs {
            return repeated_work::find().map(Some);
        }
        let picked = app
            .dialog()
            .file()
            .add_filter("Export of ChatGPT or Claude", &["zip", "json"])
            .blocking_pick_file();
        let Some(picked) = picked else {
            return Ok(None);
        };
        let path = picked
            .into_path()
            .map_err(|e| format!("Cannot read it: {e}"))?;
        repeated_work::find_in_export(&path).map(Some)
    })
    .await
    .map_err(|e| format!("Looking for repeated work failed to join: {e}"))?
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum RepeatSource {
    Programs,
    Export,
}

// -- Generation, templates, memory (Milestone 6) -------------------------------

/// Role → profile map from configured profiles, completed by accepted
/// role preferences (accepted existing profile choices precede first-role fallback).
fn default_role_map(state: &State<AppState>) -> std::collections::HashMap<String, String> {
    orchevia_core::memory::role_map_for_db(&state.db)
}

#[tauri::command]
pub fn role_map_default(
    state: State<AppState>,
) -> Result<std::collections::HashMap<String, String>, String> {
    Ok(default_role_map(&state))
}

#[derive(Debug, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TemplateList {
    pub builtin: Vec<orchevia_core::templates::Template>,
    pub user: Vec<orchevia_core::templates::Template>,
}

#[tauri::command]
pub fn list_templates(state: State<AppState>) -> Result<TemplateList, String> {
    Ok(TemplateList {
        builtin: orchevia_core::templates::builtin_templates(),
        user: state.db.list_user_templates().map_err(|e| e.to_string())?,
    })
}

#[tauri::command]
pub fn save_user_template(
    state: State<AppState>,
    template: orchevia_core::templates::Template,
) -> Result<orchevia_core::templates::Template, String> {
    state
        .db
        .upsert_user_template(&template)
        .map_err(|e| e.to_string())?;
    // Read back through list (no get-by-id helper by design).
    state
        .db
        .list_user_templates()
        .map_err(|e| e.to_string())?
        .into_iter()
        .find(|t| t.id == template.id)
        .ok_or_else(|| "Failed to read back saved template.".to_string())
}

#[tauri::command]
pub fn save_workflow_as_template(
    state: State<AppState>,
    workflow_id: String,
    name: String,
    category: Option<String>,
) -> Result<orchevia_core::templates::Template, String> {
    let stored = state
        .db
        .get_workflow(&workflow_id)
        .map_err(|e| e.to_string())?
        .ok_or_else(|| format!("Unknown workflow '{workflow_id}'."))?;
    // Keep exact reviewer choices locally. Portable export resolves IDs to names.
    let definition = stored.definition.clone();
    let template = orchevia_core::templates::Template {
        id: format!("user-{}", uuid::Uuid::new_v4().simple()),
        version: orchevia_core::templates::TEMPLATE_SCHEMA_VERSION,
        name,
        description: format!("Saved from workflow '{}'.", stored.name),
        category: category.unwrap_or_else(|| "general".to_string()),
        workflow: definition,
        start: None,
        samples: Vec::new(),
        sources: Vec::new(),
    };
    state
        .db
        .upsert_user_template(&template)
        .map_err(|e| e.to_string())?;
    Ok(template)
}

#[tauri::command]
pub fn delete_user_template(state: State<AppState>, id: String) -> Result<bool, String> {
    state
        .db
        .delete_user_template(&id)
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn export_template(
    state: State<AppState>,
    id: String,
    builtin: bool,
) -> Result<String, String> {
    let template = find_template(&state, &id, builtin)?;
    orchevia_core::templates::export_developer_template(
        &template,
        &state.db.list_agent_profiles().map_err(|e| e.to_string())?,
    )
}

#[tauri::command]
pub fn import_template(
    state: State<AppState>,
    json: String,
) -> Result<orchevia_core::templates::Template, String> {
    let mut template = orchevia_core::templates::import_developer_template(
        &json,
        &state.db.list_agent_profiles().map_err(|e| e.to_string())?,
    )?;
    // Namespace imported ids to avoid collisions.
    template.id = format!("user-{}", uuid::Uuid::new_v4().simple());
    state
        .db
        .upsert_user_template(&template)
        .map_err(|e| e.to_string())?;
    Ok(template)
}

fn find_template(
    state: &State<AppState>,
    id: &str,
    builtin: bool,
) -> Result<orchevia_core::templates::Template, String> {
    if builtin {
        orchevia_core::templates::builtin_templates()
            .into_iter()
            .find(|t| t.id == id)
            .ok_or_else(|| format!("Unknown template '{id}'."))
    } else {
        state
            .db
            .list_user_templates()
            .map_err(|e| e.to_string())?
            .into_iter()
            .find(|t| t.id == id)
            .ok_or_else(|| format!("Unknown template '{id}'."))
    }
}

#[derive(Debug, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct InstantiationPreview {
    pub workflow: Workflow,
    pub setup_needed: Vec<String>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub fresh_session_steps: Vec<String>,
}

#[tauri::command]
pub fn instantiate_template(
    state: State<AppState>,
    id: String,
    builtin: bool,
    role_map: Option<std::collections::HashMap<String, String>>,
    source: Option<orchevia_core::templates::ChosenSource>,
) -> Result<InstantiationPreview, String> {
    let mut template = find_template(&state, &id, builtin)?;
    if let Some(source) = source {
        template = template.taken_from(&source)?;
    }
    let map = role_map.unwrap_or_else(|| default_role_map(&state));
    let mut instantiated = orchevia_core::templates::instantiate(&template, &map, true)?;
    let fresh_session_steps = if builtin {
        let profiles = state.db.list_agent_profiles().map_err(|e| e.to_string())?;
        orchevia_core::agents::use_supported_sessions(&mut instantiated.workflow, &profiles)
    } else {
        Vec::new()
    };
    Ok(InstantiationPreview {
        workflow: instantiated.workflow,
        setup_needed: instantiated.setup_needed,
        fresh_session_steps,
    })
}

#[derive(Debug, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GenerationPreview {
    pub generation_id: String,
    pub proposal_name: String,
    pub explanation: String,
    pub workflow: Workflow,
    pub issues: Vec<orchevia_core::workflow::ValidationIssue>,
    pub unavailable: Vec<String>,
    pub risk_labels: Vec<String>,
    pub risky_nodes: Vec<String>,
    pub blocking: Vec<String>,
    pub repairs: Vec<String>,
    pub setup_needed: Vec<String>,
    pub unmapped_roles: Vec<String>,
    /// Local discovery results only. Server ids never enter the prompt.
    pub mcp_tools: std::collections::BTreeMap<String, Vec<String>>,
    // Same local DTO as list_mcp_servers. Compare to discovery, never to a refreshed store.
    pub mcp_sources: Vec<McpServerConfig>,
    pub step_roles: std::collections::BTreeMap<String, String>,
    /// The saved workflow each step asks for, by name. The review offers it.
    pub step_workflows: std::collections::BTreeMap<String, String>,
    pub dependencies:
        std::collections::BTreeMap<String, orchevia_core::generation::DraftDependencies>,
}

#[tauri::command]
pub async fn check_draft_resources(
    repo_dir: Option<String>,
    resources: Vec<orchevia_core::generation::DraftResource>,
) -> Result<Vec<&'static str>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        orchevia_core::generation::check_draft_resources(repo_dir.as_deref(), &resources)
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Max generator-goal length in characters. Covers the user goal plus the
/// declared-inputs/repair context the UI appends, with headroom below the
/// generator prompt ceiling.
const MAX_GOAL_CHARS: usize = 12_000;

#[derive(Debug, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkflowAssistanceRequest {
    pub workflow_id: String,
    pub mode: orchevia_core::generation::AssistanceMode,
    /// The failed run that a repair is for.
    #[serde(default)]
    pub run_id: Option<String>,
}

/// Every request has its own progress channel and its own cancellation flag.
/// Remove it on all exits, including invalid goals, errors and dropped futures.
struct GenerationGuard {
    id: String,
    registry: CancellationRegistry,
    flag: Arc<std::sync::atomic::AtomicBool>,
}

impl Drop for GenerationGuard {
    fn drop(&mut self) {
        self.flag.store(true, std::sync::atomic::Ordering::SeqCst);
        self.registry.remove(&self.id);
    }
}

#[tauri::command]
pub fn cancel_generation(state: State<'_, AppState>, request_id: String) -> bool {
    state.cancel.cancel(&format!("draft-{request_id}"))
}

#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct GenerationRequest {
    profile_id: String,
    goal: String,
    repo_dir: Option<String>,
    branch: Option<String>,
    assistance: Option<WorkflowAssistanceRequest>,
    request_id: Option<String>,
}

#[tauri::command]
pub async fn generate_workflow(
    state: State<'_, AppState>,
    request: GenerationRequest,
    // Ready actions of apps that share words with the goal, as the interface
    // finds them ("odoo/list-orders"). Only those that exist are used. Not a
    // part of the request, as an older Orchevia refuses what it does not know there.
    likely: Option<Vec<String>>,
    progress: tauri::ipc::Channel<&'static str>,
) -> Result<GenerationPreview, String> {
    let GenerationRequest {
        profile_id,
        goal,
        repo_dir,
        branch,
        assistance,
        request_id,
    } = request;
    let id = format!(
        "draft-{}",
        request_id.unwrap_or_else(|| Uuid::new_v4().to_string())
    );
    let guard = GenerationGuard {
        id: id.clone(),
        registry: state.cancel.clone(),
        flag: state.cancel.flag_for(&id),
    };
    let report = |stage: &'static str| -> Result<(), String> {
        if guard.flag.load(std::sync::atomic::Ordering::SeqCst) {
            return Err("Generation cancelled.".into());
        }
        let _ = progress.send(stage);
        Ok(())
    };
    report("context")?;
    if goal.trim().is_empty() {
        return Err("Describe what you want to do first.".to_string());
    }
    // Character budget (not bytes — multibyte text must not be penalized).
    // The frontend appends declared-inputs/repair context to the goal before
    // sending, so the cap covers the total, with headroom below the generator
    // prompt ceiling.
    if goal.chars().count() > MAX_GOAL_CHARS {
        return Err(format!(
            "Goal is too long (max {MAX_GOAL_CHARS} characters)."
        ));
    }
    let base = assistance
        .as_ref()
        .map(|request| {
            state
                .db
                .get_workflow(&request.workflow_id)
                .map_err(|e| e.to_string())?
                .map(|stored| stored.definition)
                .ok_or_else(|| "The workflow for assistance no longer exists.".to_string())
        })
        .transpose()?;
    let (repo_dir, branch) = if let Some(workflow) = &base {
        (
            orchevia_core::generation::assistance_repo_dir(workflow),
            workflow.defaults.as_ref().and_then(|d| d.branch.clone()),
        )
    } else {
        (repo_dir, branch)
    };
    let profile = state
        .db
        .get_effective_agent_profile(&profile_id)
        .map_err(|e| e.to_string())?
        .ok_or_else(|| format!("The AI '{profile_id}' is not there any more."))?;
    let repairs = assistance.as_ref().is_some_and(|a| a.run_id.is_some());
    let profile = if repairs {
        orchevia_core::rehearsal::offline_profile(profile)?
    } else {
        profile
    };
    // What may leave this computer counts for a draft too.
    let mut privacy = match &base {
        Some(workflow) => private_mode::of(&state.db, workflow),
        None => private_mode::for_all(&state.db),
    };
    if let Some(run) = assistance.as_ref().and_then(|a| a.run_id.as_deref()) {
        privacy = privacy.and(private_mode::of_run(&state.db, run));
    }
    let apart = Arc::new(private_mode::Apart::new(&state.db, &privacy, &profile)?);
    if let Some(problem) = orchevia_core::direct::missing(&state.db, &profile) {
        return Err(problem);
    }
    if !cli_available(&profile.effective_executable()) {
        return Err(format!(
            "The AI '{}' needs '{}', which was not found on PATH. Set the full executable \
             path in the profile, or install it and choose Look again in Settings → Your AIs.",
            profile.name,
            profile.effective_executable()
        ));
    }
    // Optional repo grounding: validated here (length + existence), then
    // handed to the prompt (recon instructions) and the compiled workflow
    // (node working dirs + workflow defaults).
    let repo_dir = repo_dir
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);
    if let Some(dir) = repo_dir.as_deref() {
        if dir.len() > 500 {
            return Err("Repository directory is too long.".to_string());
        }
        if !orchevia_core::paths::is_folder(dir) {
            return Err(format!("Repository directory does not exist: {dir}"));
        }
    }
    let branch = branch
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);
    if let Some(b) = branch.as_deref() {
        if b.len() > 200 {
            return Err("Branch name is too long.".to_string());
        }
    }
    let repo_dir = repo_dir
        .as_deref()
        .map(|dir| {
            orchevia_core::paths::real(dir)
                .map(|path| path.to_string_lossy().into_owned())
                .map_err(|e| e.to_string())
        })
        .transpose()?;
    let repo = match repo_dir.clone() {
        None => None,
        Some(dir) => {
            let folder = dir.clone();
            let facts = tauri::async_runtime::spawn_blocking(move || {
                draft_context::describe_project(std::path::Path::new(&folder))
            })
            .await
            .map_err(|e| e.to_string())?;
            Some(orchevia_core::generation::RepoContext {
                dir,
                branch: branch.clone(),
                facts,
            })
        }
    };
    let roles = orchevia_core::workflow::well_known_roles();
    let profiles = state.db.list_agent_profiles().map_err(|e| e.to_string())?;
    let memory_scope = repo
        .as_ref()
        .map(|context| orchevia_core::memory::project_scope(&context.dir))
        .transpose()?;
    let preferences = state.db.list_preferences().map_err(|e| e.to_string())?;
    let role_map =
        orchevia_core::memory::resolve_role_defaults_with(&profiles, &preferences, |p| {
            orchevia_core::tools::profile_program_found(&p.effective_executable())
        });
    let memory_context =
        orchevia_core::memory::project_context(&preferences, memory_scope.as_deref());
    // As runs use them, so apps allowed once for everything count here too.
    let effective = state
        .db
        .list_effective_agent_profiles()
        .map_err(|e| e.to_string())?;
    let mut profile_context =
        orchevia_core::generation::build_profile_context(&effective, &role_map, &memory_context);
    if let (Some(workflow), Some(request)) = (&base, &assistance) {
        let run_context = match &request.run_id {
            Some(run) => orchevia_core::generation::failed_run_context(&state.db, workflow, run)?,
            None => orchevia_core::generation::latest_assistance_run_context(&state.db, workflow)?,
        };
        profile_context.push('\n');
        profile_context.push_str(&orchevia_core::generation::build_assistance_context(
            workflow,
            request.mode,
            &profiles,
            &run_context,
        )?);
    }
    // The configured MCP servers' actual tool names and required argument keys
    // prevent the generator from inventing Jira REST credentials or an MCP
    // method that the installed server does not expose. Lists that were read
    // not long ago are used as they are; the others are asked for now.
    // Arrangement preserves the entire graph. No new apps can be added, so
    // avoid launching unrelated servers for layout-only requests.
    let arrange = assistance
        .as_ref()
        .is_some_and(|a| a.mode == orchevia_core::generation::AssistanceMode::Arrange);
    let servers: Vec<McpServerConfig> = state
        .db
        .list_mcp_servers()
        .map_err(|e| e.to_string())?
        .into_iter()
        .filter(|s| {
            s.enabled
                && (!arrange
                    || base.as_ref().is_some_and(|w| {
                        w.nodes
                            .iter()
                            .any(|n| n.config.mcp_server_id.as_ref() == Some(&s.id))
                    }))
        })
        .collect();
    let remembered = state
        .db
        .remembered_mcp_tools(&servers)
        .map_err(|e| e.to_string())?;
    let (mut apps, mut ask) =
        draft_context::plan_apps(goal.trim(), servers, remembered, chrono::Utc::now());
    if privacy.is_local() {
        // An app can use the internet as soon as it starts.
        ask.clear();
    }
    if !ask.is_empty() {
        report("tools")?;
    }
    // Overlap the waits. The order of the goal stays, so response time does
    // not reorder the prompt.
    let probes: Vec<_> = ask
        .into_iter()
        .map(|server| {
            let cancel = guard.flag.clone();
            let db = state.db.clone();
            tauri::async_runtime::spawn_blocking(move || {
                let (tools, _) = orchevia_core::mcp::read_tools(
                    &server,
                    std::time::Duration::from_secs(12),
                    &cancel,
                )
                .ok()?;
                remember_tools(&db, &server, &tools);
                Some((server.id, draft_context::known_tools(&tools)))
            })
        })
        .collect();
    for probe in probes {
        let answer = probe
            .await
            .map_err(|e| format!("MCP discovery task failed to join: {e}"))?;
        report("tools")?;
        if let Some((id, tools)) = answer {
            if let Some(app) = apps.iter_mut().find(|app| app.server.id == id) {
                app.tools = tools;
                app.checked = true;
            }
        }
    }
    let apps = draft_context::order_apps(goal.trim(), apps);
    let saved: Vec<Workflow> = if arrange {
        Vec::new()
    } else {
        let stored = state.db.list_workflows().map_err(|e| e.to_string())?;
        stored.into_iter().map(|stored| stored.definition).collect()
    };
    // An arrangement keeps its steps, so it needs no actions.
    let app_actions = if arrange {
        Default::default()
    } else {
        let connected = orchevia_core::business::connected_apps(&state.db);
        orchevia_core::business::actions_for(goal.trim(), &likely.unwrap_or_default(), &connected)
    };
    let compose = |max_chars: usize| {
        let mut context = profile_context.clone();
        if max_chars > 0 {
            context.push_str(&draft_context::describe_apps(goal.trim(), &apps, max_chars));
        }
        if !arrange && max_chars > 0 {
            context.push_str(&draft_context::describe_workflows(
                goal.trim(),
                &saved,
                base.as_ref().map(|w| w.id.as_str()),
                max_chars / 2,
            ));
            context.push_str(&draft_context::describe_programs(cli_available));
            context.push_str(&draft_context::describe_keys(
                &orchevia_core::keys::list(&state.db).unwrap_or_default(),
            ));
        }
        orchevia_core::generation::build_generator_prompt(
            goal.trim(),
            &roles,
            &[
                "start",
                "command",
                "approval",
                "agent",
                "condition",
                "git",
                "github",
                "ticket",
                "mcp",
                "workflow",
                "http",
                "data",
                "wait",
                "message",
                "file",
                "end",
            ],
            repo.as_ref(),
            &context,
            &app_actions.text,
        )
    };
    // Help with an existing workflow already carries that workflow.
    let mut prompt = compose(if base.is_some() { 12_000 } else { 24_000 });
    // What the person has is a help. It must never be the reason that a goal
    // does not fit.
    for max_chars in [6_000, 1_000, 0] {
        if prompt.len() <= orchevia_core::generation::MAX_PROMPT_BYTES {
            break;
        }
        prompt = compose(max_chars);
    }
    let (mut mcp_tools, mut mcp_sources) = (std::collections::BTreeMap::new(), Vec::new());
    for app in apps.into_iter().filter(|app| app.checked) {
        mcp_tools.insert(
            app.server.id.clone(),
            app.tools.into_iter().map(|tool| tool.name).collect(),
        );
        mcp_sources.push(app.server);
    }
    let generation_id = format!("gen-{}", uuid::Uuid::new_v4().simple());
    let workflow_id = format!("wf-gen-{}", uuid::Uuid::new_v4().simple());
    let defaults = repo.map(|r| orchevia_core::workflow::WorkflowDefaults {
        repo_dir: Some(r.dir),
        branch: r.branch,
        ..Default::default()
    });
    // Blocking CLI run on a worker thread; bounded by the profile timeout.
    let ask_generator = |prompt: String| {
        let activity = progress.clone();
        let cancel = guard.flag.clone();
        let profile = profile.clone();
        let repo_dir = repo_dir.clone();
        let apart = Arc::clone(&apart);
        async move {
            tauri::async_runtime::spawn_blocking(move || {
                orchevia_core::generation::run_generator_observed(
                    &apart,
                    &profile,
                    &prompt,
                    repo_dir.as_deref(),
                    &cancel,
                    &|| {
                        let _ = activity.send("output");
                    },
                )
            })
            .await
            .map_err(|e| format!("Generator task failed to join: {e}"))?
        }
    };
    let read_answer = |output: &str| -> Drafted {
        let proposal = orchevia_core::generation::parse_proposal(output)?;
        let compiled = if let (Some(workflow), Some(request)) = (&base, &assistance) {
            orchevia_core::generation::compile_assistance_proposal(
                &proposal,
                workflow,
                request.mode,
                &role_map,
                &profiles,
            )
        } else {
            orchevia_core::generation::compile_proposal_with_profiles(
                &proposal,
                &role_map,
                &workflow_id,
                defaults.clone(),
                &profiles,
            )
        };
        Ok((proposal, compiled))
    };
    report("model")?;
    let mut output = ask_generator(prompt.clone()).await?;
    report("validating")?;
    let mut drafted = read_answer(&output);
    // One more try, only when the answer cannot be used as it is. The AI gets
    // its own answer and the reason, which is faster than a whole new draft.
    if let Some(problem) = draft_problem(&drafted) {
        if let Some(again) =
            orchevia_core::generation::build_correction_prompt(&prompt, &output, &problem)
        {
            report("correcting")?;
            match ask_generator(again).await {
                Ok(second) => {
                    let corrected = read_answer(&second);
                    if better_draft(&corrected, &drafted) {
                        output = second;
                        drafted = corrected;
                    }
                }
                // The first answer and its problem are still worth showing.
                Err(e) => {
                    report("validating")?;
                    eprintln!("[orchevia] the correction of a draft failed: {e}");
                }
            }
        }
    }
    let (proposal, compiled) = match drafted {
        Ok(drafted) => drafted,
        Err(e) => {
            let _ = state.db.record_generation(
                &generation_id,
                goal.trim(),
                &profile_id,
                &unreadable_for_history(&output),
                "failed",
            );
            return Err(format!(
                "{e} You can retry or repair the wording and generate again."
            ));
        }
    };
    let proposal_json = serde_json::to_string_pretty(&proposal).unwrap_or_default();
    report("validating")?;
    match compiled {
        Ok(preview) => {
            let _ = state.db.record_generation(
                &generation_id,
                goal.trim(),
                &profile_id,
                &proposal_json,
                "proposed",
            );
            // Borrow before the partial moves below (blocking_errors takes &self).
            let blocking = preview.blocking_errors();
            Ok(GenerationPreview {
                generation_id,
                proposal_name: proposal.name.clone(),
                explanation: preview.explanation.clone(),
                workflow: preview.workflow,
                issues: preview.issues,
                unavailable: preview.unavailable,
                risk_labels: preview.risk_labels,
                risky_nodes: preview.risky_nodes,
                blocking,
                repairs: app_actions
                    .short
                    .into_iter()
                    .chain(preview.repairs)
                    .collect(),
                setup_needed: preview.setup_needed,
                unmapped_roles: preview.unmapped_roles,
                mcp_tools,
                mcp_sources,
                dependencies: proposal
                    .nodes
                    .iter()
                    .map(|n| (n.key.clone(), n.config.dependencies.clone()))
                    .collect(),
                step_roles: proposal
                    .nodes
                    .iter()
                    .filter_map(|n| n.config.role.as_ref().map(|r| (n.key.clone(), r.clone())))
                    .collect(),
                step_workflows: proposal
                    .nodes
                    .iter()
                    .filter_map(|n| {
                        orchevia_core::generation::suggested_workflow(&n.config)
                            .map(|name| (n.key.clone(), name))
                    })
                    .collect(),
            })
        }
        Err(e) => {
            let _ = state.db.record_generation(
                &generation_id,
                goal.trim(),
                &profile_id,
                &proposal_json,
                "failed",
            );
            Err(format!("Proposal rejected: {e}"))
        }
    }
}

/// An answer of the drafting AI: not readable, or a proposal that compiled or not.
type Drafted = Result<
    (
        orchevia_core::generation::GenerationProposal,
        Result<orchevia_core::generation::CompiledPreview, String>,
    ),
    String,
>;

/// What the drafting AI has to correct, if anything.
fn draft_problem(drafted: &Drafted) -> Option<String> {
    match drafted {
        Err(e) | Ok((_, Err(e))) => Some(e.clone()),
        Ok((_, Ok(preview))) => {
            let errors = preview.draft_errors();
            (!errors.is_empty()).then(|| errors.join(" "))
        }
    }
}

/// Whether the corrected answer is closer to a usable draft.
fn better_draft(corrected: &Drafted, first: &Drafted) -> bool {
    let rank = |drafted: &Drafted| match drafted {
        Err(_) => (2, 0),
        Ok((_, Err(_))) => (1, 0),
        Ok((_, Ok(preview))) => (0, preview.draft_errors().len()),
    };
    // Fewer mistakes because a step is gone is no better draft, and an
    // approval must stay that approval.
    let complete = match (corrected, first) {
        (Ok((new, _)), Ok((old, _))) => {
            old.approvals().is_subset(&new.approvals())
                && new.step_keys().len() >= old.step_keys().len()
        }
        _ => true,
    };
    complete && rank(corrected) < rank(first)
}

/// What the history keeps of an answer that is no proposal. Only an attempt
/// at one is worth reading again. Anything else can be a message of the CLI
/// about this computer.
fn unreadable_for_history(output: &str) -> String {
    use orchevia_core::run_memory::{scrub_secrets, strip_url_credentials};
    match orchevia_core::generation::proposal_attempt(output) {
        Some(json) => {
            let start: String = json.chars().take(20_000).collect();
            scrub_secrets(&strip_url_credentials(&start))
        }
        None => r#"{"note":"The answer was not a workflow, so it was not kept."}"#.into(),
    }
}

/// PATH/file check (exec bit included) shared by generator + test flows (no spawning).
fn cli_available(exe: &str) -> bool {
    orchevia_core::tools::find_executable(exe).is_some()
}

#[tauri::command]
pub fn mark_generation_status(
    state: State<AppState>,
    id: String,
    status: String,
) -> Result<(), String> {
    if !["proposed", "accepted", "discarded", "failed"].contains(&status.as_str()) {
        return Err("Unknown generation status.".to_string());
    }
    if state
        .db
        .update_generation_status(&id, &status)
        .map_err(|e| e.to_string())?
    {
        Ok(())
    } else {
        Err(format!("Unknown generation '{id}'."))
    }
}

#[tauri::command]
pub fn list_generations(
    state: State<AppState>,
    limit: Option<i64>,
) -> Result<Vec<orchevia_core::db::StoredGeneration>, String> {
    state
        .db
        .list_generations(limit.unwrap_or(50))
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn get_project_memory_context(
    state: State<AppState>,
    repo_dir: Option<String>,
) -> Result<orchevia_core::memory::ProjectMemoryContext, String> {
    let scope = repo_dir
        .filter(|d| !d.trim().is_empty())
        .map(|d| orchevia_core::memory::project_scope(&d))
        .transpose()?;
    let preferences = state.db.list_preferences().map_err(|e| e.to_string())?;
    Ok(orchevia_core::memory::project_context(
        &preferences,
        scope.as_deref(),
    ))
}

/// Suggested test/lint/build commands and conventions for a repository,
/// read from its manifest files. Never runs anything.
#[tauri::command(async)]
pub fn detect_project_commands(
    repo_dir: String,
) -> Result<Vec<orchevia_core::project_detect::DetectedCommand>, String> {
    orchevia_core::project_detect::detect_project_commands(std::path::Path::new(repo_dir.trim()))
}

#[tauri::command]
pub fn save_project_preference(
    state: State<AppState>,
    repo_dir: String,
    field: String,
    value: serde_json::Value,
    note: String,
) -> Result<orchevia_core::memory::Preference, String> {
    let scope = orchevia_core::memory::project_scope(&repo_dir)?;
    let preference = orchevia_core::memory::Preference {
        key: orchevia_core::memory::project_key(&scope, &field)?,
        scope,
        value,
        source: "manual".into(),
        enabled: true,
        note,
    };
    state
        .db
        .upsert_preference(&preference)
        .map_err(|e| e.to_string())?;
    Ok(preference)
}

#[tauri::command]
pub fn list_preferences(
    state: State<AppState>,
) -> Result<Vec<orchevia_core::memory::Preference>, String> {
    state.db.list_preferences().map_err(|e| e.to_string())
}

#[tauri::command]
pub fn save_preference(
    state: State<AppState>,
    preference: orchevia_core::memory::Preference,
) -> Result<orchevia_core::memory::Preference, String> {
    orchevia_core::memory::validate_preference(&preference)?;
    let stored = preference;
    state
        .db
        .upsert_preference(&stored)
        .map_err(|e| e.to_string())?;
    Ok(stored)
}

#[tauri::command]
pub fn delete_preference(state: State<AppState>, key: String) -> Result<bool, String> {
    state.db.delete_preference(&key).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn reset_memory(state: State<AppState>) -> Result<(), String> {
    state.db.reset_memory().map_err(|e| e.to_string())
}

#[tauri::command]
pub fn export_memory(state: State<AppState>) -> Result<String, String> {
    let prefs = state.db.list_preferences().map_err(|e| e.to_string())?;
    orchevia_core::memory::export_preferences(&prefs)
}

#[tauri::command]
pub fn import_memory(state: State<AppState>, json: String) -> Result<usize, String> {
    let prefs = orchevia_core::memory::import_preferences(&json)?;
    state
        .db
        .import_preferences(&prefs)
        .map_err(|e| e.to_string())
}

/// Record observed edits; returns fresh suggestions (if learning is on).
#[tauri::command]
pub fn observe_edits(
    state: State<AppState>,
    observations: Vec<orchevia_core::memory::EditObservation>,
) -> Result<Vec<orchevia_core::memory::Preference>, String> {
    let prefs = state.db.list_preferences().map_err(|e| e.to_string())?;
    if !orchevia_core::memory::learning_enabled(&prefs) {
        return Ok(Vec::new());
    }
    for observation in observations.iter().take(20) {
        orchevia_core::memory::validate_observation(observation)?;
    }
    let mut suggestions = Vec::new();
    for observation in observations.iter().take(20) {
        let counter_key = orchevia_core::memory::observation_counter_key(observation);
        let key = orchevia_core::memory::preference_key(&observation.scope, &observation.field);
        if prefs.iter().any(|p| p.key == key)
            || suggestions
                .iter()
                .any(|p: &orchevia_core::memory::Preference| p.key == key)
        {
            continue;
        }
        let count = state
            .db
            .bump_observation(&counter_key)
            .map_err(|e| e.to_string())?;
        if count >= orchevia_core::memory::SUGGESTION_THRESHOLD {
            let suggestion = orchevia_core::memory::Preference {
                key,
                scope: observation.scope.clone(),
                value: serde_json::Value::String(observation.to.clone()),
                source: "suggested".to_string(),
                enabled: true,
                note: format!(
                    "Suggested after {count} saved edits to {}. Previous value: {}.",
                    observation.field,
                    observation.from.chars().take(80).collect::<String>()
                ),
            };
            state
                .db
                .upsert_preference(&suggestion)
                .map_err(|e| e.to_string())?;
            suggestions.push(suggestion);
        }
    }
    Ok(suggestions)
}

// -- Diagnostics (Milestone 7) --------------------------------------------------------

/// Privacy-preserving local diagnostics bundle: versions, counts, tool
/// availability, recent error kinds. No prompts, no file contents, no
/// credentials, no environment dumps. Preview in the UI; never uploaded.
#[tauri::command(async)]
pub fn diagnostics_bundle(state: State<AppState>) -> Result<String, String> {
    let tools = discover_tools(&default_tools());
    let search = orchevia_core::tools::search_environment();
    let runs = state.db.list_runs(1000).map_err(|e| e.to_string())?;
    let mut by_status = std::collections::HashMap::new();
    for run in &runs {
        *by_status.entry(format!("{:?}", run.status)).or_insert(0u32) += 1;
    }
    let recent_errors: Vec<serde_json::Value> = state
        .db
        .list_notifications(200, false)
        .map(|notes| {
            notes
                .into_iter()
                .filter(|n| n.kind == "failure" || n.kind == "schedule-blocked")
                .take(20)
                .map(|n| {
                    serde_json::json!({
                        "kind": n.kind,
                        "title": n.title.chars().take(160).collect::<String>(),
                        "at": n.created_at.to_rfc3339(),
                    })
                })
                .collect()
        })
        .unwrap_or_default();
    let bundle = serde_json::json!({
        "orcheviaVersion": env!("CARGO_PKG_VERSION"),
        "os": std::env::consts::OS,
        "arch": std::env::consts::ARCH,
        "schemaVersions": {
            "workflow": CURRENT_SCHEMA_VERSION,
            "generation": orchevia_core::generation::GENERATION_SCHEMA_VERSION,
            "template": orchevia_core::templates::TEMPLATE_SCHEMA_VERSION,
        },
        "counts": {
            "workflows": state.db.list_workflows().map(|w| w.len()).unwrap_or(0),
            "runs": runs.len(),
            "runsByStatus": by_status,
            "agentProfiles": state.db.list_agent_profiles().map(|v| v.len()).unwrap_or(0),
            "mcpServers": state.db.list_mcp_servers().map(|v| v.len()).unwrap_or(0),
            "schedules": state.db.list_schedules().map(|v| v.len()).unwrap_or(0),
            "watchers": state.db.list_watchers().map(|v| v.len()).unwrap_or(0),
            "templates": state.db.list_user_templates().map(|v| v.len()).unwrap_or(0),
            "preferences": state.db.list_preferences().map(|v| v.len()).unwrap_or(0),
        },
        "searchPath": {
            "source": search.source(),
            "directories": search.dirs().len(),
            "note": search.note(),
        },
        "tools": tools.iter().map(|t| serde_json::json!({
            "id": t.id,
            "installed": t.installed,
            "version": t.version,
        })).collect::<Vec<_>>(),
        "settings": {
            "background.mode": state.db.get_setting("background.mode").unwrap_or(None),
            "updates.check": state.db.get_setting("updates.check").unwrap_or(None),
            "notifications.os": state.db.get_setting("notifications.os").unwrap_or(None),
        },
        "recentErrors": recent_errors,
        "note": "Local-only bundle. Review before sharing; it contains counts, versions, and error titles — no prompts, files, or credentials.",
    });
    serde_json::to_string_pretty(&bundle).map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    /// A server that sends one byte of five every `pace`, but only `most`.
    async fn slow_file(most: usize, pace: std::time::Duration) -> String {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = format!("http://{}", listener.local_addr().unwrap());
        tokio::spawn(async move {
            let (mut stream, _) = listener.accept().await.unwrap();
            let _ = stream.read(&mut [0; 4096]).await.unwrap();
            let head = "HTTP/1.1 200 OK\r\nContent-Length: 5\r\n\r\n";
            stream.write_all(head.as_bytes()).await.unwrap();
            for _ in 0..most {
                tokio::time::sleep(pace).await;
                stream.write_all(b"x").await.unwrap();
            }
            std::future::pending::<()>().await;
        });
        address
    }

    #[tokio::test]
    async fn an_update_gives_up_on_a_dead_line_and_waits_for_a_slow_one() {
        use std::time::Duration;
        let load = |address: String| async move {
            let quiet = Duration::from_millis(1500);
            let client = super::gives_up(reqwest::Client::builder(), quiet)
                .build()
                .unwrap();
            client.get(address).send().await?.bytes().await
        };
        // Longer than `quiet` in all, but never without news for so long.
        let pace = Duration::from_millis(400);
        assert_eq!(&load(slow_file(5, pace).await).await.unwrap()[..], b"xxxxx");
        let dead = load(slow_file(2, pace).await);
        let given_up = tokio::time::timeout(Duration::from_secs(20), dead).await;
        assert!(given_up.unwrap().is_err());
    }

    #[test]
    fn a_run_starts_only_the_version_the_person_saw() {
        let db = orchevia_core::db::SqliteDb::open_in_memory().unwrap();
        let mut workflow = orchevia_core::workflow::sample_workflow();
        let seen = db.upsert_workflow(&workflow).unwrap();
        assert!(super::chosen_version(seen.clone(), Some(seen.updated_at)).is_ok());
        workflow.name = "Undone".into();
        let undone = db.upsert_workflow(&workflow).unwrap();
        let error = super::chosen_version(undone.clone(), Some(seen.updated_at)).unwrap_err();
        assert!(error.contains("changed just before"), "{error}");
        // Clients before 1.1 name no version.
        assert_eq!(super::chosen_version(undone, None).unwrap().name, "Undone");
    }

    #[test]
    fn update_check_refusals_say_what_github_answered() {
        assert_eq!(super::release_refusal(200), None);
        assert_eq!(
            super::release_refusal(404).as_deref(),
            Some("No published release was found.")
        );
        // An hourly limit or an outage is not "no release".
        for status in [302, 403, 503] {
            assert_eq!(
                super::release_refusal(status),
                Some(format!("GitHub answered {status} to the update check."))
            );
        }
    }

    #[test]
    #[ignore = "asks GitHub for the public release"]
    fn the_latest_release_is_readable() {
        let body = tauri::async_runtime::block_on(super::latest_release()).unwrap();
        assert!(body["tag_name"].as_str().unwrap().starts_with('v'));
    }

    #[test]
    fn personal_profile_setting_validates_before_storage() {
        let db = orchevia_core::db::SqliteDb::open_in_memory().unwrap();
        let key = orchevia_core::work_signals::PERSONAL_SETTING;
        let value = r#"{"roles":["creator"],"tasks":["video"],"apps":[],"ideas":["Plan my week"]}"#;
        super::set_setting_for_db(&db, key, value).unwrap();
        assert!(super::set_setting_for_db(&db, key, r#"{"roles":"creator"}"#).is_err());
        let long = format!(r#"{{"ideas":["{}"]}}"#, "x".repeat(8000));
        assert!(super::set_setting_for_db(&db, key, &long).is_err());
        assert_eq!(db.get_setting(key).unwrap().as_deref(), Some(value));
        let key = orchevia_core::by_hand::SETTING;
        super::set_setting_for_db(&db, key, r#"{"wf-a":15}"#).unwrap();
        assert!(super::set_setting_for_db(&db, key, r#"{"wf-a":0}"#).is_err());
        let key = orchevia_core::by_hand::AGAIN_SETTING;
        super::set_setting_for_db(&db, key, r#"{"wf-a":true}"#).unwrap();
        assert!(super::set_setting_for_db(&db, key, r#"{"wf-a":1}"#).is_err());

        let key = orchevia_core::benefit::SETTING;
        super::set_setting_for_db(&db, key, r#"{"hourly":40,"currency":"EUR"}"#).unwrap();
        assert!(super::set_setting_for_db(&db, key, r#"{"hourly":40}"#).is_err());
        assert!(super::set_setting_for_db(&db, key, &" ".repeat(401)).is_err());

        let key = orchevia_core::work_signals::SHORTCUTS_SETTING;
        super::set_setting_for_db(&db, key, r#"["wf-a","wf-b"]"#).unwrap();
        for wrong in [
            r#"{"wf-a":1}"#,
            "[1]",
            r#"[" "]"#,
            &format!("[{}]", vec![r#""a""#; 13].join(",")),
        ] {
            assert!(
                super::set_setting_for_db(&db, key, wrong).is_err(),
                "{wrong}"
            );
        }
    }

    #[test]
    fn the_closed_whats_new_release_is_remembered() {
        let db = orchevia_core::db::SqliteDb::open_in_memory().unwrap();
        assert_eq!(
            super::get_setting_for_db(&db, "whatsNew.seen").unwrap(),
            None
        );
        super::set_setting_for_db(&db, "whatsNew.seen", "0.6.1").unwrap();
        assert_eq!(
            super::get_setting_for_db(&db, "whatsNew.seen")
                .unwrap()
                .as_deref(),
            Some("0.6.1")
        );
    }

    #[test]
    fn a_confirmed_start_never_starts_another_workflow() {
        let db = orchevia_core::db::SqliteDb::open_in_memory().unwrap();
        for id in ["first", "second"] {
            let mut workflow = orchevia_core::workflow::sample_workflow();
            workflow.id = id.into();
            db.upsert_workflow(&workflow).unwrap();
        }
        let schedule: orchevia_core::schedule::Schedule = serde_json::from_value(
            serde_json::json!({"id": "s", "name": "Nightly", "workflowId": "first", "enabled": true, "kind": {"kind": "interval", "everySecs": 3600}}),
        )
        .unwrap();
        db.upsert_schedule(&schedule).unwrap();
        let start = |confirmed| super::schedule_to_fire(&db, "s", confirmed);
        assert_eq!(start(None).unwrap().workflow_id, "first");
        assert!(start(Some("first")).is_ok());
        assert!(start(Some("second"))
            .unwrap_err()
            .contains("another workflow"));
        assert!(super::schedule_to_fire(&db, "none", None).is_err());
    }

    #[test]
    fn the_language_is_one_of_five_or_the_one_of_the_computer() {
        let db = orchevia_core::db::SqliteDb::open_in_memory().unwrap();
        let key = orchevia_core::language::SETTING;
        assert_eq!(key, "ui.language");
        for value in ["en", "de", "system:fr"] {
            super::set_setting_for_db(&db, key, value).unwrap();
        }
        for value in ["", "it", "DE", "system", "system:it"] {
            assert!(
                super::set_setting_for_db(&db, key, value).is_err(),
                "{value}"
            );
        }
        assert_eq!(db.get_setting(key).unwrap().as_deref(), Some("system:fr"));
        assert_eq!(
            orchevia_core::language::Language::of(&db),
            orchevia_core::language::Language::French
        );
    }

    #[test]
    fn closed_changes_have_room_and_stay_bounded() {
        let db = orchevia_core::db::SqliteDb::open_in_memory().unwrap();
        let key = super::IMPORTANT_CHANGES_SETTING;
        // So a paired browser may save it without a line in the activity.
        assert!(key.starts_with("ui."));
        let ids: Vec<String> = (100..200)
            .map(|n| format!("a-change-with-a-long-name-{n}"))
            .collect();
        let all = serde_json::json!({"since": "1.4.3", "closed": ids}).to_string();
        super::set_setting_for_db(&db, key, &all).unwrap();
        assert_eq!(db.get_setting(key).unwrap().as_deref(), Some(&*all));
        assert!(super::set_setting_for_db(&db, key, &"x".repeat(4_001)).is_err());
    }

    #[test]
    fn usage_plan_settings_validate_before_storage() {
        let db = orchevia_core::db::SqliteDb::open_in_memory().unwrap();
        super::set_setting_for_db(&db, "usage.planShare", "50").unwrap();
        for value in ["101", "-1", "NaN", "Infinity"] {
            assert!(super::set_setting_for_db(&db, "usage.planShare", value).is_err());
        }
        assert_eq!(
            db.get_setting("usage.planShare").unwrap().as_deref(),
            Some("50")
        );
        let plans = r#"{
            "claude": {"billing": "subscription", "monthlyUsd": 120, "name": "Max"},
            "codex": {"billing": "api"},
            "gemini": {"billing": "api"},
            "cli-ollama": {"billing": "free"}
        }"#;
        super::set_setting_for_db(&db, "usage.plans", plans).unwrap();
        for invalid in [
            "not json",
            r#"{"custom":{"billing":"api"}}"#,
            r#"{"claude":{"billing":"subscription"}}"#,
            r#"{"claude":{"billing":"subscription","monthlyUsd":-1}}"#,
            r#"{"codex":{"billing":"api","monthlyUsd":20}}"#,
            r#"{"cli-ollama":{"billing":"free","monthlyUsd":20}}"#,
        ] {
            assert!(
                super::set_setting_for_db(&db, "usage.plans", invalid).is_err(),
                "invalid plan was accepted ({invalid})"
            );
        }
        assert_eq!(
            db.get_setting("usage.plans").unwrap().as_deref(),
            Some(plans)
        );
        // The billing-period fee lists these replaced are no longer settings.
        assert!(super::set_setting_for_db(&db, "usage.subscriptionFees", "[]").is_err());
    }

    #[test]
    fn assistance_setting_round_trips_and_unknown_keys_are_rejected() {
        let db = orchevia_core::db::SqliteDb::open_in_memory().expect("db");
        assert_eq!(
            super::get_setting_for_db(&db, "workflow.assistanceProfileId").unwrap(),
            None
        );
        super::set_setting_for_db(&db, "workflow.assistanceProfileId", "assistant").unwrap();
        assert_eq!(
            super::get_setting_for_db(&db, "workflow.assistanceProfileId")
                .unwrap()
                .as_deref(),
            Some("assistant")
        );
        assert!(super::get_setting_for_db(&db, "private.setting").is_err());
        assert!(super::set_setting_for_db(&db, "private.setting", "value").is_err());
        assert_eq!(db.get_setting("private.setting").unwrap(), None);
    }

    #[test]
    fn agent_abilities_are_validated_before_they_are_saved() {
        let db = orchevia_core::db::SqliteDb::open_in_memory().expect("db");
        let key = orchevia_core::abilities::ABILITIES_SETTING;
        super::set_setting_for_db(
            &db,
            key,
            r#"{"browser":true,"allowedTools":["mcp__claude_ai_Atlassian_Rovo","WebFetch"]}"#,
        )
        .unwrap();
        for invalid in ["[]", "{", r#"{"allowedTools":["Bash(rm -rf /"]}"#] {
            assert!(
                super::set_setting_for_db(&db, key, invalid).is_err(),
                "{invalid}"
            );
        }
        // A long allow-list fits; the scalar 200-character limit does not apply.
        let many: Vec<String> = (0..40).map(|i| format!("mcp__server_{i}")).collect();
        let value = serde_json::json!({ "browser": false, "allowedTools": many }).to_string();
        assert!(value.len() > 200);
        super::set_setting_for_db(&db, key, &value).unwrap();
        assert_eq!(
            super::get_setting_for_db(&db, key).unwrap().as_deref(),
            Some(value.as_str())
        );
    }

    #[test]
    fn agent_permission_default_accepts_only_app_wide_levels() {
        let db = orchevia_core::db::SqliteDb::open_in_memory().expect("db");
        let key = orchevia_core::agents::PERMISSION_DEFAULT_SETTING;
        assert_eq!(super::get_setting_for_db(&db, key).unwrap(), None);
        for value in ["allowedTools", "appDefault", "bypass", ""] {
            assert!(
                super::set_setting_for_db(&db, key, value).is_err(),
                "{value}"
            );
        }
        assert_eq!(db.get_setting(key).unwrap(), None);
        super::set_setting_for_db(&db, key, "fullAccess").unwrap();
        assert_eq!(
            super::get_setting_for_db(&db, key).unwrap().as_deref(),
            Some("fullAccess")
        );
        super::set_setting_for_db(&db, key, "cliSettings").unwrap();
        assert_eq!(
            db.agent_permission_default().unwrap(),
            orchevia_core::agents::PermissionLevel::CliSettings
        );
    }

    use super::{custom_models_key, parse_custom_models, AppState};

    #[cfg(any(unix, windows))]
    #[tokio::test]
    async fn manual_controls_cancel_scheduler_runs_with_partial_output() {
        use orchevia_core::{db::RunStatus, scheduler::RunStarter, workflow::NodeKind};
        use std::{collections::HashMap, sync::Arc, time::Duration};

        let db = Arc::new(orchevia_core::db::SqliteDb::open_in_memory().expect("db"));
        let mut workflow = orchevia_core::workflow::sample_workflow();
        let command = workflow
            .nodes
            .iter_mut()
            .find(|node| node.kind == NodeKind::Command)
            .expect("command");
        let node_id = command.id.clone();
        command.config.executable = Some("sh".into());
        command.config.args = vec!["-c".into(), "printf scheduled; sleep 5".into()];
        db.upsert_workflow(&workflow).expect("workflow");
        let state = AppState::new(Arc::clone(&db));
        let run_id = state
            .scheduler_starter()
            .start_workflow_run(&workflow.id, &HashMap::new())
            .expect("scheduled run");

        tokio::time::timeout(Duration::from_secs(3), async {
            loop {
                if db
                    .list_node_results(&run_id)
                    .expect("results")
                    .iter()
                    .any(|result| result.node_id == node_id && result.stdout.contains("scheduled"))
                {
                    break;
                }
                tokio::time::sleep(Duration::from_millis(20)).await;
            }
        })
        .await
        .expect("running output");
        assert!(state.engine.cancel_run(&run_id).expect("cancel"));
        tokio::time::timeout(Duration::from_secs(3), async {
            loop {
                if db
                    .get_run(&run_id)
                    .expect("run")
                    .is_some_and(|run| run.status == RunStatus::Cancelled)
                {
                    break;
                }
                tokio::time::sleep(Duration::from_millis(20)).await;
            }
        })
        .await
        .expect("cancelled run");
        let results = db.list_node_results(&run_id).expect("results");
        assert!(results.iter().any(|result| result.node_id == node_id
            && result.status == "cancelled"
            && result.stdout.contains("scheduled")));
    }

    #[tokio::test]
    async fn a_pause_right_after_turning_a_watcher_on_wins() {
        let db = std::sync::Arc::new(orchevia_core::db::SqliteDb::open_in_memory().expect("db"));
        let workflow = orchevia_core::workflow::sample_workflow();
        db.upsert_workflow(&workflow).expect("workflow");
        let state = AppState::new(std::sync::Arc::clone(&db));
        let watcher = |enabled: bool| -> orchevia_core::schedule::Watcher {
            serde_json::from_value(serde_json::json!({
                "id": "news", "name": "News", "workflowId": workflow.id, "kind": "newEntry",
                "address": "https://example.org/feed", "repoDir": "", "enabled": enabled,
                "checkIntervalSecs": 3600,
            }))
            .expect("watcher")
        };
        let (on, off) = tokio::join!(
            super::keep_watcher(&state, watcher(true), None),
            super::keep_watcher(&state, watcher(false), None),
        );
        assert!(on.expect("on").enabled);
        assert!(!off.expect("off").enabled);
        let paused = db.get_watcher("news").expect("db").expect("saved");
        assert!(!paused.enabled);
        let mut edited = paused.clone();
        edited.name = "Different".into();
        db.upsert_watcher(&edited).unwrap();
        assert!(super::keep_watcher(&state, watcher(true), Some(&paused))
            .await
            .is_err());
        assert_eq!(db.get_watcher("news").unwrap(), Some(edited));
        let expected = watcher(true);
        let mut checked = expected.clone();
        checked.last_checked_at = Some(chrono::Utc::now());
        checked.last_result = Some("quiet".into());
        db.upsert_watcher(&checked).unwrap();
        let paused = super::keep_watcher(&state, watcher(false), Some(&expected))
            .await
            .unwrap();
        assert!(!paused.enabled);
        assert_eq!(paused.last_checked_at, checked.last_checked_at);
        assert_eq!(paused.last_result, checked.last_result);
    }

    #[test]
    fn role_preferences_do_not_resolve_deleted_profiles() {
        let db = orchevia_core::db::SqliteDb::open_in_memory().expect("db");
        db.upsert_preference(&orchevia_core::memory::Preference {
            key: orchevia_core::memory::keys::DEEP_REVIEW_PROFILE.into(),
            scope: "*".into(),
            value: serde_json::json!("deleted-profile"),
            source: "accepted".into(),
            enabled: true,
            note: String::new(),
        })
        .expect("preference");
        assert!(!orchevia_core::memory::role_map_for_db(&db).contains_key("deepReview"));
    }

    #[test]
    fn custom_model_registry_validates() {
        assert!(custom_models_key("claude").is_some());
        assert!(custom_models_key(" Codex ").is_some());
        assert!(custom_models_key("custom").is_some());
        assert_eq!(
            custom_models_key(" Gemini ").as_deref(),
            Some("models.custom.gemini")
        );
        assert!(custom_models_key("gpt").is_none());
        assert_eq!(
            parse_custom_models(r#"["a", "b", "a", "  "]"#).expect("parse"),
            vec!["a".to_string(), "b".to_string()]
        );
        assert!(parse_custom_models(r#"{"x":1}"#).is_err());
        assert!(parse_custom_models(r#"[""]"#)
            .expect("blanks skipped")
            .is_empty());
    }
}

// -- Run memory (v0.5.0) ----------------------------------------------------

#[tauri::command]
pub fn list_memories(
    state: State<AppState>,
) -> Result<Vec<orchevia_core::run_memory::Memory>, String> {
    state.db.list_memories()
}

#[tauri::command]
pub fn get_memory(
    state: State<AppState>,
    id: String,
) -> Result<Option<orchevia_core::run_memory::MemoryDetail>, String> {
    state.db.memory_detail(&id)
}

#[tauri::command]
pub fn save_memory(
    state: State<AppState>,
    memory: orchevia_core::run_memory::Memory,
) -> Result<orchevia_core::run_memory::Memory, String> {
    state.db.save_memory(&memory)
}

#[tauri::command]
pub fn delete_memory(state: State<AppState>, id: String) -> Result<bool, String> {
    state.db.delete_memory(&id)
}

#[tauri::command]
pub fn delete_memory_entry(
    state: State<AppState>,
    memory_id: String,
    entry_id: i64,
) -> Result<bool, String> {
    state.db.delete_memory_entry(&memory_id, entry_id)
}

/// What remembering a run did: the memory (created if new) and the entry,
/// or none when the run was already in it.
#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RememberedRun {
    memory: orchevia_core::run_memory::Memory,
    entry: Option<orchevia_core::run_memory::MemoryEntry>,
}

#[tauri::command]
pub fn remember_run(
    state: State<AppState>,
    run_id: String,
    memory_name: String,
) -> Result<RememberedRun, String> {
    let (memory, entry) =
        orchevia_core::run_memory::remember_run_by_name(&state.db, &run_id, &memory_name)?;
    Ok(RememberedRun { memory, entry })
}

/// Fold older entries into the summary now, with the memory's summarizer or
/// the given profile. Runs the CLI on a blocking thread.
#[tauri::command]
pub async fn summarize_memory(
    state: State<'_, AppState>,
    id: String,
    profile_id: Option<String>,
) -> Result<orchevia_core::run_memory::Memory, String> {
    let db = Arc::clone(&state.db);
    let memory = tauri::async_runtime::spawn_blocking(move || {
        let memory = orchevia_core::run_memory::compact(&db, &id, profile_id.as_deref())?;
        // Runs that ended while this fold held the memory, or a backlog
        // larger than one prompt, are folded in the background.
        if let Ok(Some(due)) = orchevia_core::run_memory::compaction_due(&db, &id) {
            std::thread::spawn(move || orchevia_core::run_memory::compact_after_run(&db, &due));
        }
        Ok::<_, String>(memory)
    })
    .await
    .map_err(|e| format!("Summarizing failed to join: {e}"))??;
    Ok(memory)
}

/// Save text the app shows (a run report) to a file the person picks in the
/// system's Save dialog. The path never comes from the page. `None` when the
/// dialog was cancelled.
#[tauri::command]
pub async fn save_text_as(
    app: tauri::AppHandle,
    suggested_name: String,
    text: String,
) -> Result<Option<String>, String> {
    use tauri_plugin_dialog::DialogExt;
    if text.len() > 5_000_000 {
        return Err("This text is too large to save from here.".into());
    }
    let mut name: String = suggested_name
        .chars()
        .map(|c| {
            // Names in every script, not only in Latin letters.
            if c.is_alphanumeric() || "-_. ".contains(c) {
                c
            } else {
                '-'
            }
        })
        .take(120)
        // A file system counts bytes.
        .scan(0, |bytes, c| {
            *bytes += c.len_utf8();
            (*bytes <= 240).then_some(c)
        })
        .collect();
    name = name.trim().trim_start_matches('.').to_string();
    if name.is_empty() {
        name = "report.md".into();
    }
    let (kind, ending) = if name.to_ascii_lowercase().ends_with(".html") {
        ("Web page", "html")
    } else if name.ends_with(".orchevia.json") {
        ("Orchevia workflow", "json")
    } else if name.to_ascii_lowercase().ends_with(".csv") {
        ("Table", "csv")
    } else {
        if !name.to_ascii_lowercase().ends_with(".md") {
            name.push_str(".md");
        }
        ("Markdown", "md")
    };
    let chosen = tauri::async_runtime::spawn_blocking(move || {
        app.dialog()
            .file()
            .set_file_name(&name)
            .add_filter(kind, &[ending])
            .blocking_save_file()
    })
    .await
    .map_err(|e| format!("The Save dialog failed: {e}"))?;
    let Some(chosen) = chosen else {
        return Ok(None);
    };
    let path = chosen
        .into_path()
        .map_err(|e| format!("Cannot save there: {e}"))?;
    orchevia_core::paths::replace(&path, |file| {
        std::io::Write::write_all(file, text.as_bytes())
    })
    .map_err(|e| format!("Could not save the file: {e}"))?;
    Ok(Some(path.to_string_lossy().into_owned()))
}

#[cfg(test)]
mod draft_tests {
    use super::*;

    fn drafted(text: &str) -> Drafted {
        let proposal = orchevia_core::generation::parse_proposal(text)?;
        let compiled = orchevia_core::generation::compile_proposal(
            &proposal,
            &std::collections::HashMap::new(),
            "wf",
            None,
        );
        Ok((proposal, compiled))
    }

    #[test]
    fn a_correction_counts_only_when_it_is_closer_to_a_usable_draft() {
        let good = drafted(
            r#"{"name":"A","nodes":[{"key":"start","type":"start"},{"key":"end","type":"end"}],"edges":[{"from":"start","to":"end"}]}"#,
        );
        // The command step has nothing to run.
        let incomplete = drafted(
            r#"{"name":"A","nodes":[{"key":"start","type":"start"},{"key":"run","type":"command","config":{}},{"key":"end","type":"end"}],"edges":[{"from":"start","to":"run"},{"from":"run","to":"end"}]}"#,
        );
        let unreadable = drafted("I could not do it.");
        assert_eq!(draft_problem(&good), None);
        assert!(draft_problem(&incomplete).is_some());
        assert!(draft_problem(&unreadable).is_some());
        // The correction only dropped the step.
        assert!(!better_draft(&good, &incomplete));
        let corrected = drafted(
            r#"{"name":"A","nodes":[{"key":"start","type":"start"},{"key":"run","type":"command","config":{"executable":"ls"}},{"key":"end","type":"end"}],"edges":[{"from":"start","to":"run"},{"from":"run","to":"end"}]}"#,
        );
        assert!(better_draft(&corrected, &incomplete));
        // An approval turned into something else.
        let asks = drafted(
            r#"{"name":"A","nodes":[{"key":"start","type":"start"},{"key":"ok","type":"approval"},{"key":"run","type":"command","config":{}},{"key":"end","type":"end"}],"edges":[{"from":"start","to":"ok"},{"from":"ok","to":"run"},{"from":"run","to":"end"}]}"#,
        );
        let asks_no_more = drafted(
            r#"{"name":"A","nodes":[{"key":"start","type":"start"},{"key":"ok","type":"command","config":{"executable":"ls"}},{"key":"run","type":"command","config":{"executable":"ls"}},{"key":"end","type":"end"}],"edges":[{"from":"start","to":"ok"},{"from":"ok","to":"run"},{"from":"run","to":"end"}]}"#,
        );
        assert!(draft_problem(&asks).is_some());
        assert_eq!(draft_problem(&asks_no_more), None);
        assert!(!better_draft(&asks_no_more, &asks));
        // Two steps with one key cannot both stay.
        let twice = drafted(
            r#"{"name":"A","nodes":[{"key":"start","type":"start"},{"key":"end","type":"end"},{"key":"end","type":"end"}],"edges":[{"from":"start","to":"end"}]}"#,
        );
        assert!(matches!(twice, Ok((_, Err(_)))));
        assert!(better_draft(&good, &twice));
        // Another word for an approval is an approval too.
        let pause = drafted(
            r#"{"name":"A","nodes":[{"key":"start","type":"start"},{"key":"ok","type":"Pause"},{"key":"run","type":"command","config":{}},{"key":"end","type":"end"}],"edges":[{"from":"start","to":"ok"},{"from":"ok","to":"run"},{"from":"run","to":"end"}]}"#,
        );
        assert!(draft_problem(&pause).is_some());
        assert!(!better_draft(&asks_no_more, &pause));
        assert!(better_draft(&incomplete, &unreadable));
        assert!(!better_draft(&unreadable, &incomplete));
        assert!(!better_draft(&incomplete, &incomplete));
    }

    #[test]
    fn the_history_keeps_only_an_attempt_at_a_draft() {
        let kept = unreadable_for_history(
            r#"{"nodes":[{"key":1}],"x":"https://me:pw@example.com ghp_abcdefghijklmnopqrstuvwx1234"}"#,
        );
        assert!(
            kept.contains("example.com") && kept.contains("nodes"),
            "{kept}"
        );
        assert!(!kept.contains("pw@") && !kept.contains("ghp_"), "{kept}");
        for other in ["Failed: password=abc", r#"{"error":"no","token":"abc"}"#] {
            assert!(!unreadable_for_history(other).contains("abc"));
        }
    }
}
