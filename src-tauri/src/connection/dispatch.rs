//! Explicit native allowlist. Browser messages never enter the IPC router.
//! Parameter types, application state, validation and execution are shared
//! with the registered desktop commands.
use crate::advisor;
use crate::alongside;
use crate::assistants;
use crate::commands::{self, AppState};
use crate::lookout;
use crate::other_ais;
use crate::preflight;
use crate::private_mode;
use orchevia_core::browser_inputs::{hidden, visible, PLACES};
use orchevia_core::connected::Result;
use orchevia_core::workflow_history::{Change, VersionReason};
use serde_json::{json, Value};
use tauri::Manager;

/// A browser sees the names in the same folders that it may browse.
fn may_look(app: &tauri::AppHandle, state: &AppState, args: &Value) -> Result<()> {
    if args["kind"] == "folder" {
        may_see(app, state, &args["place"])?;
    }
    Ok(())
}

fn may_see(app: &tauri::AppHandle, state: &AppState, path: &Value) -> Result<()> {
    let home = app.path().home_dir();
    let home = home.map_err(|_| "Home folder unavailable.")?;
    let root = orchevia_core::workspace::root(&state.db);
    let path = path.as_str().unwrap_or_default().trim();
    visible(&home, root.as_deref(), std::path::Path::new(path))?;
    Ok(())
}

/// The same for a look of the advisor. AI conversations stay on the computer,
/// as everywhere else.
fn may_advise(app: &tauri::AppHandle, state: &AppState, place: &Value) -> Result<()> {
    match place["source"].as_str() {
        Some("folder" | "table") => may_see(app, state, &place["path"]),
        Some("ai") => Err("Look into your AI conversations on the computer itself.".into()),
        _ => Ok(()),
    }
}

fn encode(data: impl serde::Serialize) -> Result<Value> {
    serde_json::to_value(data).map_err(|_| "Cannot encode desktop result.".into())
}
pub(super) async fn dispatch(
    app: &tauri::AppHandle,
    cmd: &str,
    args: &Value,
    progress: tauri::ipc::Channel<&'static str>,
) -> Result<Value> {
    let state = app.state::<AppState>();
    macro_rules! arg {
        ($key:literal) => {
            serde_json::from_value(args[$key].clone())
                .map_err(|_| concat!("Invalid ", $key, "."))?
        };
    }
    match cmd {
        "latest_release" => commands::latest_release().await,
        "browse_folder" => {
            let home = app
                .path()
                .home_dir()
                .map_err(|_| "Home folder unavailable.")?;
            let requested: String = arg!("path");
            let root = orchevia_core::workspace::root(&state.db);
            tauri::async_runtime::spawn_blocking(move || browse(&home, root.as_deref(), &requested))
                .await
                .map_err(|_| "Cannot read folder.")?
        }
        "encode_workflow_document" => {
            encode(commands::encode_workflow_document(state, arg!("workflow"))?)
        }
        "decode_workflow_document" => encode(commands::decode_workflow_document(
            state,
            arg!("json"),
            arg!("base"),
            arg!("nodeIds"),
        )?),
        "list_workflows" => encode(commands::list_workflows(state)?),
        "get_workflow" => encode(commands::get_workflow(state, arg!("id"))?),
        "save_workflow" => {
            let reason: Option<VersionReason> = arg!("reason");
            let change = Change {
                reason: reason.unwrap_or_default(),
                remote: true,
            };
            encode(
                commands::save_change(
                    state,
                    arg!("workflow"),
                    arg!("expectedUpdatedAt"),
                    arg!("copyOf"),
                    change,
                )
                .await?,
            )
        }
        // Whoever may read a workflow in full may read its earlier versions.
        "list_workflow_versions" => {
            encode(commands::list_workflow_versions(state, arg!("workflowId"))?)
        }
        "get_workflow_version" => encode(commands::get_workflow_version(
            state,
            arg!("workflowId"),
            arg!("versionId"),
        )?),
        "delete_workflow" => encode(commands::delete_workflow(state, arg!("id")).await?),
        "validate_workflow_cmd" => {
            encode(commands::validate_workflow_cmd(state, arg!("workflow"))?)
        }
        "detect_tools" => encode(commands::detect_tools().await?),
        "inspect_agent_executable" => {
            encode(commands::inspect_agent_executable(arg!("adapter"), arg!("executable")).await?)
        }
        "preview_recovery" => encode(commands::preview_recovery(state, arg!("runId"))?),
        "ways_on" => encode(commands::ways_on(state, arg!("runId"))?),
        "do_once" => encode(commands::do_once(state, arg!("workflow")).await?),
        "go_on_with_run" => encode(
            commands::go_on_with_run(
                state,
                arg!("runId"),
                arg!("changed"),
                arg!("updatedAt"),
                arg!("requestId"),
            )
            .await?,
        ),
        "go_on_with_words" => encode(
            commands::go_on_with_words(
                state,
                arg!("runId"),
                arg!("nodeId"),
                arg!("words"),
                arg!("requestId"),
            )
            .await?,
        ),
        "recover_run" => encode(
            commands::recover_run(
                state,
                arg!("runId"),
                arg!("choices"),
                arg!("fingerprint"),
                arg!("requestId"),
            )
            .await?,
        ),
        "continue_spend_run" => encode(
            commands::continue_spend_run(
                state,
                arg!("runId"),
                arg!("expectedPauseId"),
                arg!("limit"),
            )
            .await?,
        ),
        "continue_usage_run" => encode(
            commands::continue_usage_run(
                state,
                arg!("runId"),
                arg!("expectedPauseId"),
                arg!("extension"),
            )
            .await?,
        ),
        "continue_feedback_run" => encode(
            commands::continue_feedback_run(state, arg!("runId"), arg!("expectedPauseId")).await?,
        ),
        "answer_step_questions" => encode(
            commands::answer_step_questions(
                state,
                arg!("runId"),
                arg!("resultId"),
                arg!("answers"),
            )
            .await?,
        ),
        "submit_step_feedback" => encode(commands::submit_step_feedback(
            state,
            arg!("runId"),
            arg!("nodeId"),
            arg!("resultId"),
            arg!("text"),
        )?),
        "list_run_feedback" => encode(commands::list_run_feedback(state, arg!("runId"))?),
        "budget_status" => encode(commands::budget_status(state)?),
        "usage_summary" => encode(commands::usage_summary(state, arg!("filter"))?),
        "run_stamps" => encode(commands::run_stamps(state, arg!("since"))?),
        "adapter_capabilities" => encode(commands::adapter_capabilities(state)?),
        "cancel_run" => encode(commands::cancel_run(state, arg!("runId"))?),
        "approve_run" => encode(
            commands::approve_run(
                state,
                arg!("runId"),
                arg!("approved"),
                arg!("note"),
                arg!("expectedApprovalId"),
                arg!("reviewed"),
            )
            .await?,
        ),
        "look_again" => {
            encode(commands::look_again(state, arg!("runId"), arg!("approvalId")).await?)
        }
        "check_words" => encode(
            commands::check_words(state, arg!("runId"), arg!("approvalId"), arg!("edit")).await?,
        ),
        "check_new_version" => {
            encode(commands::check_new_version(state, arg!("runId"), arg!("approvalId")).await?)
        }
        "list_outside_actions" => encode(commands::list_outside_actions(state, arg!("which"))?),
        "settle_outside_action" => encode(commands::settle_outside_action(
            state,
            arg!("id"),
            arg!("happened"),
        )?),
        "get_import_report" => encode(commands::get_import_report(state, arg!("workflowId"))?),
        "save_import_report" => encode(commands::save_import_report(
            state,
            arg!("workflowId"),
            arg!("report"),
        )?),
        "make_routine" => {
            encode(crate::routines::make_routine(state, arg!("workflowId"), arg!("wish")).await?)
        }
        "open_routine" => encode(crate::routines::open_routine(arg!("file"))?),
        "try_routine" => encode(crate::routines::try_routine(arg!("file")).await?),
        "add_routine" => encode(crate::routines::add_routine(state, arg!("file")).await?),
        "try_template_sample" => {
            encode(crate::routines::try_template_sample(state, arg!("templateId")).await?)
        }
        "add_template_samples" => encode(
            crate::routines::add_template_samples(state, arg!("workflowId"), arg!("templateId"))
                .await?,
        ),
        "routine_file" => encode(crate::routines::routine_file(state, arg!("workflowId"))?),
        "example_words" => encode(crate::routines::example_words(state, arg!("id"))?),
        "make_up_example" => encode(
            crate::routines::make_up_example(state, arg!("id"), arg!("name"), arg!("words"))
                .await?,
        ),
        "get_advice" => encode(advisor::get_advice(state).await?),
        "advisor_evidence" => encode(advisor::advisor_evidence(state, arg!("task"))?),
        "look_with_advisor" => {
            may_advise(app, &state, &args["place"])?;
            encode(advisor::look_with_advisor(state, arg!("place"), arg!("keep")).await?)
        }
        "stop_advisor" => encode(advisor::stop_advisor(state)),
        "change_advice" => encode(advisor::change_advice(state, arg!("change")).await?),
        "forget_advice" => encode(advisor::forget_advice(state).await?),
        "split_process" => encode(advisor::split_process(arg!("text"))?),
        "read_process_document" => {
            may_see(app, &state, &args["path"])?;
            encode(advisor::read_process_document(arg!("path")).await?)
        }
        "split_process_with_ai" => {
            encode(advisor::split_process_with_ai(state, arg!("ask")).await?)
        }
        "list_assistants" => encode(assistants::list_assistants(state)?),
        "set_up_assistant" => encode(assistants::set_up_assistant(state, arg!("plan")).await?),
        "save_business_knowledge" => encode(assistants::save_business_knowledge(
            state,
            arg!("business"),
            arg!("id"),
            arg!("extra"),
        )?),
        "look_at_table" => encode(assistants::look_at_table(arg!("path")).await?),
        "choose_assistant_table" => {
            encode(assistants::choose_assistant_table(state, arg!("chosen")).await?)
        }
        "pause_assistant" => encode(assistants::pause_assistant(
            state,
            arg!("id"),
            arg!("paused"),
        )?),
        "remove_assistant" => {
            encode(assistants::remove_assistant(state, arg!("id"), arg!("keepWorkflows")).await?)
        }
        "give_assistant_task" => encode(
            assistants::give_assistant_task(state, arg!("id"), arg!("task"), arg!("files")).await?,
        ),
        "alongside_terms" => encode(alongside::alongside_terms(state, arg!("plan")).await?),
        "start_alongside" => encode(
            alongside::start_alongside(state, arg!("plan"), arg!("fingerprint"), arg!("keep"))
                .await?,
        ),
        "list_alongside" => encode(alongside::list_alongside(state)?),
        "get_alongside" => encode(alongside::get_alongside(state, arg!("id"))?),
        "answer_alongside" => encode(alongside::answer_alongside(
            state,
            arg!("id"),
            arg!("itemId"),
            arg!("say"),
        )?),
        "keep_alongside_example" => encode(alongside::keep_alongside_example(
            state,
            arg!("id"),
            arg!("itemId"),
        )?),
        "paste_alongside" => encode(alongside::paste_alongside(state, arg!("id"), arg!("text"))?),
        "stop_alongside" => encode(alongside::stop_alongside(state, arg!("id"))?),
        "discard_alongside" => encode(alongside::discard_alongside(state, arg!("id"))?),
        "hand_over_alongside" => encode(
            alongside::hand_over_alongside(state, arg!("id"), arg!("watcherId"), arg!("work"))
                .await?,
        ),
        "ai_marks" => encode(commands::ai_marks(state)?),
        "list_examples" => encode(commands::list_examples(state, arg!("workflowId"))?),
        "keep_example" => encode(commands::keep_example(state, arg!("runId"))?),
        "save_example" => encode(commands::save_example(state, arg!("example"))?),
        "delete_example" => encode(commands::delete_example(state, arg!("id"))?),
        "start_trial" => encode(
            commands::start_trial(
                state,
                arg!("workflow"),
                arg!("before"),
                arg!("examples"),
                arg!("allowed"),
                arg!("contender"),
            )
            .await?,
        ),
        "allow_trial" => {
            encode(commands::allow_trial(state, arg!("trialId"), arg!("allowed")).await?)
        }
        "stop_trial" => encode(commands::stop_trial(state, arg!("trialId"))?),
        "get_trial" => encode(commands::get_trial(state, arg!("trialId"))?),
        "list_trials" => encode(commands::list_trials(state, arg!("workflowId"))?),
        "judge_case" => encode(commands::judge_case(
            state,
            arg!("trialId"),
            arg!("exampleId"),
            arg!("judged"),
        )?),
        "accept_case" => encode(commands::accept_case(
            state,
            arg!("trialId"),
            arg!("exampleId"),
        )?),
        "list_waiting_records" => encode(commands::list_waiting_records(state)?),
        "review_records" => encode(commands::review_records(state, arg!("place")).await?),
        "check_record" => encode(commands::check_record(state, arg!("id"), arg!("values")).await?),
        "decide_records" => encode(commands::decide_records(state, arg!("decisions")).await?),
        "approval_habit" => encode(commands::approval_habit(state, arg!("runId"))?),
        "let_approval_pass" => encode(commands::let_approval_pass(
            state,
            arg!("runId"),
            arg!("nodeId"),
        )?),
        "ask_again" => encode(commands::ask_again(
            state,
            arg!("workflowId"),
            arg!("nodeId"),
        )?),
        "standing_approvals" => encode(commands::standing_approvals(state, arg!("workflowId"))?),
        "list_known_folders" => encode(commands::list_known_folders(state, arg!("limit"))?),
        "git_branches" => encode(commands::git_branches(arg!("workingDir"))?),
        "git_current_branch" => encode(commands::git_current_branch(arg!("workingDir"))?),
        "github_state" => encode(commands::github_state()?),
        "list_keys" => encode(crate::keys::list_keys(state)?),
        "list_website_exports" => encode(crate::web_export::list_website_exports(state)?),
        "find_services" => {
            encode(crate::services::find_services(app.clone(), arg!("query")).await?)
        }
        "open_service" => {
            encode(crate::services::open_service(app.clone(), arg!("source"), arg!("query")).await?)
        }
        "service_action" => encode(
            crate::services::service_action(app.clone(), arg!("source"), arg!("id"), arg!("asked"))
                .await?,
        ),
        "find_registry_apps" => encode(crate::services::find_registry_apps(arg!("query")).await?),
        "list_ai_models" => encode(crate::services::list_ai_models(arg!("connection")).await?),
        "look_up_agent" => encode(crate::services::look_up_agent(arg!("connection")).await?),
        "find_local_ai" => encode(crate::services::find_local_ai().await?),
        "try_web_request" => {
            encode(crate::keys::try_web_request(arg!("request"), arg!("vars")).await?)
        }
        "try_invoice" => encode(crate::keys::try_invoice(
            arg!("name"),
            arg!("text"),
            arg!("file"),
            arg!("rules"),
        )?),
        "try_new_invoice" => encode(crate::keys::try_new_invoice(
            arg!("text"),
            arg!("invoice"),
            arg!("hasLanguage"),
        )?),
        "seen_items" => encode(crate::keys::seen_items(
            state,
            arg!("workflowId"),
            arg!("nodeId"),
        )?),
        "forget_items" => encode(crate::keys::forget_items(
            state,
            arg!("workflowId"),
            arg!("nodeId"),
        )?),
        "outlook_setup" => encode(crate::outlook::outlook_setup(state)?),
        "list_outlook_accounts" => encode(crate::outlook::list_outlook_accounts(state)?),
        "check_outlook_account" => {
            encode(crate::outlook::check_outlook_account(state, arg!("id")).await?)
        }
        "list_outlook_folders" => {
            encode(crate::outlook::list_outlook_folders(state, arg!("id")).await?)
        }
        "look_at_reply_draft" => encode(
            crate::outlook::look_at_reply_draft(state, arg!("runId"), arg!("resultId")).await?,
        ),
        "list_app_connections" => encode(crate::business::list_app_connections(state)?),
        "check_app_connection" => {
            encode(crate::business::check_app_connection(state, arg!("app"), arg!("name")).await?)
        }
        "try_app_action" => {
            encode(crate::business::try_app_action(state, arg!("action"), arg!("vars")).await?)
        }
        "list_chats" => encode(crate::chats::list_chats(state, arg!("most"), arg!("find"))?),
        "open_chat" => encode(crate::chats::open_chat(state, arg!("id"), arg!("most"))?),
        "chat_seen" => encode(crate::chats::chat_seen(state, arg!("id"), arg!("newest"))?),
        // Without a file: the browser could name any one of this computer.
        "answer_chat" => {
            encode(crate::chats::answer_chat(state, arg!("id"), arg!("text"), None).await?)
        }
        "set_chat_state" => encode(crate::chats::set_chat_state(
            state,
            arg!("id"),
            arg!("answers"),
        )?),
        "delete_chat" => encode(crate::chats::delete_chat(state, arg!("id"))?),
        "chat_lines" => encode(crate::chats::chat_lines(state)?),
        "chat_rooms" => {
            encode(crate::chats::chat_rooms(state, arg!("app"), arg!("account")).await?)
        }
        "list_mcp_servers" => encode(commands::list_mcp_servers(state)?),
        "save_mcp_server" => encode(commands::save_mcp_server(
            state,
            arg!("server"),
            arg!("expected"),
        )?),
        "delete_mcp_server" => encode(commands::delete_mcp_server(state, arg!("id"))?),
        "mcp_list_tools" => encode(commands::mcp_list_tools(state, arg!("serverId")).await?),
        "remembered_mcp_tools" => encode(commands::remembered_mcp_tools(state)?),
        "mcp_check_server" => encode(commands::mcp_check_server(state, arg!("serverId")).await?),
        "cancel_mcp_check" => encode(commands::cancel_mcp_check(state, arg!("serverId"))),
        "mcp_env_present" => encode(commands::mcp_env_present(arg!("names"))),
        "list_schedules" => encode(commands::list_schedules(state)?),
        "save_schedule" => encode(commands::save_schedule(
            state,
            arg!("schedule"),
            arg!("expected"),
        )?),
        "delete_schedule" => encode(commands::delete_schedule(state, arg!("id"))?),
        "fire_schedule_now" => {
            encode(commands::fire_schedule_now(state, arg!("id"), arg!("workflowId")).await?)
        }
        "desktop_info" => encode(commands::desktop_info(app.clone(), state)),
        "record_update_notice" => encode(commands::record_update_notice(state, arg!("version"))?),
        "schedule_preview" => encode(commands::schedule_preview(
            arg!("kind"),
            arg!("timezone"),
            arg!("count"),
        )?),
        "list_watchers" => encode(commands::list_watchers(state)?),
        "save_watcher" => {
            encode(commands::save_watcher(state, arg!("watcher"), arg!("expected")).await?)
        }
        "try_watcher" => encode(commands::try_watcher(state, arg!("watcher")).await?),
        "watcher_scope_issues" => {
            encode(commands::watcher_scope_issues(state, arg!("watcher")).await?)
        }
        "delete_watcher" => encode(commands::delete_watcher(state, arg!("id")).await?),
        "look_for_new" => {
            may_look(app, &state, args)?;
            encode(lookout::look_for_new(state, arg!("kind"), arg!("place")).await?)
        }
        "list_lookouts" => encode(lookout::list_lookouts(state)?),
        "forget_lookout" => {
            encode(lookout::forget_lookout(state, arg!("kind"), arg!("place")).await?)
        }
        "repeat_lookout" => {
            may_look(app, &state, args)?;
            encode(lookout::repeat_lookout(state, arg!("kind"), arg!("place")).await?)
        }
        "missed_by_watcher" => encode(lookout::missed_by_watcher(state, arg!("id")).await?),
        "resume_watcher" => encode(
            lookout::resume_watcher(state, arg!("id"), arg!("tell"), arg!("expected")).await?,
        ),
        "workflow_risks" => encode(commands::workflow_risks(state, arg!("workflow"))?),
        "preflight" => encode(
            preflight::preflight(state, arg!("workflow"), arg!("by"), arg!("programs")).await?,
        ),
        "preflight_saved" => encode(
            preflight::preflight_saved(
                state,
                arg!("workflowId"),
                arg!("scheduleId"),
                arg!("watcherId"),
            )
            .await?,
        ),
        "preflight_connect" => encode(
            preflight::preflight_connect(state, arg!("workflow"), arg!("by"), arg!("seen")).await?,
        ),
        "start_warnings" => encode(preflight::start_warnings(state)?),
        "other_ais" => encode(other_ais::other_ais(state).await?),
        "switch_other_ai" => {
            encode(other_ais::switch_other_ai(state, arg!("workflowId"), arg!("on")).await?)
        }
        "save_other_ai_limit" => {
            encode(other_ais::save_other_ai_limit(state, arg!("perDay")).await?)
        }
        "privacy_settings" => encode(private_mode::privacy_settings(state)),
        "save_privacy_default" => {
            encode(private_mode::save_privacy_default(state, arg!("privacy"))?)
        }
        "preview_ai_text" => encode(
            private_mode::preview_ai_text(state, arg!("workflow"), arg!("nodeId"), arg!("inputs"))
                .await?,
        ),
        "sent_to_ai" => encode(private_mode::sent_to_ai(
            state,
            arg!("runId"),
            arg!("resultId"),
        )?),
        "get_run_findings" => encode(commands::get_run_findings(state, arg!("runId"))?),
        "list_notifications" => encode(commands::list_notifications(
            state,
            arg!("limit"),
            arg!("unreadOnly"),
        )?),
        "mark_notification_read" => encode(commands::mark_notification_read(state, arg!("id"))?),
        "mark_all_notifications_read" => encode(commands::mark_all_notifications_read(state)?),
        "get_notification_prefs" => encode(commands::get_notification_prefs(state)?),
        "set_notification_prefs" => encode(commands::set_notification_prefs(state, arg!("prefs"))?),
        "list_custom_models" => encode(commands::list_custom_models(state, arg!("adapter"))?),
        "save_custom_models" => encode(commands::save_custom_models(
            state,
            arg!("adapter"),
            arg!("models"),
        )?),
        "get_setting" => encode(commands::get_setting(state, arg!("key"))?),
        "set_setting" => encode(commands::set_setting(
            app.clone(),
            state,
            arg!("key"),
            arg!("value"),
        )?),
        "list_runs" => encode(commands::list_runs(state, arg!("limit"))?),
        "list_active_runs" => encode(commands::list_active_runs(state)?),
        "search_runs" => encode(commands::search_runs(state, arg!("filter"))?),
        "get_run" => encode(commands::get_run(state, arg!("runId"))?),
        "get_run_workflow" => encode(commands::get_run_workflow(state, arg!("runId"))?),
        "run_definitions" => encode(commands::run_definitions(state, arg!("runId"))?),
        "list_shared_reports" => encode(commands::list_shared_reports(state).await?),
        "share_run_report" => encode(
            commands::share_run_report(state, arg!("runId"), arg!("resultId"), arg!("days"))
                .await?,
        ),
        "delete_shared_report" => encode(commands::delete_shared_report(state, arg!("id")).await?),
        "get_run_results" => encode(commands::get_run_results(state, arg!("runId"))?),
        "workspace_root" => encode(commands::workspace_root(state)?),
        "list_run_files" => encode(commands::list_run_files(state, arg!("runId")).await?),
        "list_changed_files" => encode(commands::list_changed_files(state, arg!("runId")).await?),
        "run_changes" => encode(commands::run_changes(state, arg!("runId")).await?),
        "run_evidence" => encode(commands::run_evidence(state, arg!("runId")).await?),
        "what_if" => encode(commands::what_if(state, arg!("request")).await?),
        "what_it_brought" => encode(commands::what_it_brought(state, arg!("request")).await?),
        "list_pilots" => encode(commands::list_pilots(state)?),
        "pilot_result" => encode(commands::pilot_result(state, arg!("id")).await?),
        "change_pilot" => encode(commands::change_pilot(state, arg!("change")).await?),
        "look_at_evidence_again" => {
            encode(commands::look_at_evidence_again(state, arg!("runId")).await?)
        }
        "find_private_text" => {
            encode(commands::find_private_text(arg!("text"), arg!("known")).await?)
        }
        "put_files_back" => encode(
            commands::put_files_back(state, arg!("runId"), arg!("files"), arg!("again")).await?,
        ),
        "undo_space" => encode(commands::undo_space(state).await?),
        "read_run_file" if args["download"] == true => {
            let run: String = arg!("runId");
            let path: String = arg!("path");
            let db = std::sync::Arc::clone(&state.db);
            encode(
                tauri::async_runtime::spawn_blocking(move || {
                    orchevia_core::outputs::download_run_file(&db, &run, &path)
                })
                .await
                .map_err(|e| e.to_string())??,
            )
        }
        "read_run_file" => {
            encode(commands::read_run_file(state, arg!("runId"), arg!("path")).await?)
        }
        "open_run_file" => encode(
            commands::open_run_file(state, arg!("runId"), arg!("path"), arg!("reveal")).await?,
        ),
        "run_worktree_folders" => {
            encode(commands::run_worktree_folders(state, arg!("runId"), arg!("workflowId")).await?)
        }
        "delete_run" => encode(commands::delete_run(state, arg!("runId"))?),
        "clear_finished_runs" => encode(commands::clear_finished_runs(state)?),
        "preview_command" => encode(commands::preview_command(arg!("executable"), arg!("args"))?),
        "list_adapters" => encode(commands::list_adapters()?),
        "list_agent_profiles" => encode(commands::list_agent_profiles(state)?),
        "list_agent_skills" => encode(commands::list_agent_skills(
            arg!("adapter"),
            arg!("workingDir"),
        )?),
        "verify_agent_speed" => {
            encode(commands::verify_agent_speed(arg!("adapter"), arg!("model")).await?)
        }
        "save_agent_profile" => encode(commands::save_agent_profile(state, arg!("profile")).await?),
        "delete_agent_profile" => encode(commands::delete_agent_profile(state, arg!("id"))?),
        "preview_agent_command" => encode(
            commands::preview_agent_command(
                state,
                arg!("profileId"),
                arg!("promptTemplate"),
                arg!("workingDir"),
            )
            .await?,
        ),
        "check_agent_setup" => encode(commands::check_agent_setup(state, arg!("profileId")).await?),
        "detect_agent_abilities" => {
            encode(commands::detect_agent_abilities(state, arg!("adapter")).await?)
        }
        "scan_work_signals" => encode(commands::scan_work_signals(arg!("options")).await?),
        "role_map_default" => encode(commands::role_map_default(state)?),
        "list_templates" => encode(commands::list_templates(state)?),
        "save_user_template" => encode(commands::save_user_template(state, arg!("template"))?),
        "save_workflow_as_template" => encode(commands::save_workflow_as_template(
            state,
            arg!("workflowId"),
            arg!("name"),
            arg!("category"),
        )?),
        "delete_user_template" => encode(commands::delete_user_template(state, arg!("id"))?),
        "export_template" => encode(commands::export_template(
            state,
            arg!("id"),
            arg!("builtin"),
        )?),
        "import_template" => encode(commands::import_template(state, arg!("json"))?),
        "instantiate_template" => encode(commands::instantiate_template(
            state,
            arg!("id"),
            arg!("builtin"),
            arg!("roleMap"),
            arg!("source"),
        )?),
        "check_draft_resources" => {
            encode(commands::check_draft_resources(arg!("repoDir"), arg!("resources")).await?)
        }
        "cancel_generation" => encode(commands::cancel_generation(state, arg!("requestId"))),
        "generate_workflow" => encode(
            commands::generate_workflow(state, arg!("request"), arg!("likely"), progress).await?,
        ),
        "mark_generation_status" => encode(commands::mark_generation_status(
            state,
            arg!("id"),
            arg!("status"),
        )?),
        "list_generations" => encode(commands::list_generations(state, arg!("limit"))?),
        "get_project_memory_context" => encode(commands::get_project_memory_context(
            state,
            arg!("repoDir"),
        )?),
        "detect_project_commands" => encode(commands::detect_project_commands(arg!("repoDir"))?),
        "save_project_preference" => encode(commands::save_project_preference(
            state,
            arg!("repoDir"),
            arg!("field"),
            arg!("value"),
            arg!("note"),
        )?),
        "list_preferences" => encode(commands::list_preferences(state)?),
        "save_preference" => encode(commands::save_preference(state, arg!("preference"))?),
        "delete_preference" => encode(commands::delete_preference(state, arg!("key"))?),
        "reset_memory" => encode(commands::reset_memory(state)?),
        "export_memory" => encode(commands::export_memory(state)?),
        "import_memory" => encode(commands::import_memory(state, arg!("json"))?),
        "observe_edits" => encode(commands::observe_edits(state, arg!("observations"))?),
        "diagnostics_bundle" => encode(commands::diagnostics_bundle(state)?),
        "list_memories" => encode(commands::list_memories(state)?),
        "get_memory" => encode(commands::get_memory(state, arg!("id"))?),
        "save_memory" => encode(commands::save_memory(state, arg!("memory"))?),
        "delete_memory" => encode(commands::delete_memory(state, arg!("id"))?),
        "delete_memory_entry" => encode(commands::delete_memory_entry(
            state,
            arg!("memoryId"),
            arg!("entryId"),
        )?),
        "remember_run" => encode(commands::remember_run(
            state,
            arg!("runId"),
            arg!("memoryName"),
        )?),
        "summarize_memory" => {
            encode(commands::summarize_memory(state, arg!("id"), arg!("profileId")).await?)
        }
        _ => Err("Update Orchevia on the selected computer to use this action.".into()),
    }
}

// A remote picker must not open a dialog on the unattended computer. Return
// names only, never contents. Keep hidden data and symlinks out of the list.
fn browse(
    home: &std::path::Path,
    workspace: Option<&std::path::Path>,
    requested: &str,
) -> Result<Value> {
    let requested = if requested.is_empty() {
        home
    } else {
        std::path::Path::new(requested)
    };
    let (directory, root) = visible(home, workspace, requested)?;
    let mut items = Vec::new();
    for entry in directory.read_dir().map_err(|_| PLACES)?.flatten() {
        let Some(name) = entry.file_name().to_str().map(str::to_string) else {
            continue;
        };
        let Ok(kind) = entry.file_type() else {
            continue;
        };
        if hidden(&name)
            || orchevia_core::paths::is_hidden_by_system(&entry.path())
            || (!kind.is_file() && !kind.is_dir())
        {
            continue;
        }
        items.push(json!({"name":name,"path":entry.path(),"folder":kind.is_dir()}));
        if items.len() > 500 {
            break;
        }
    }
    items.sort_by(|a, b| a["name"].as_str().cmp(&b["name"].as_str()));
    let more = items.len() > 500;
    items.truncate(500);
    let parent = directory.parent().filter(|dir| dir.starts_with(&root));
    Ok(json!({"items":items,"path":directory,"parent":parent,"more":more}))
}
