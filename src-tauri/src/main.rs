//! Orchevia desktop entry point.

// No console window beside the app. A development build keeps it for messages.
#![cfg_attr(all(windows, not(debug_assertions)), windows_subsystem = "windows")]

mod advisor;
mod alerts;
mod alongside;
mod assistants;
mod business;
mod chats;
mod commands;
mod connection;
mod keys;
mod lookout;
mod other_ais;
mod outlook;
mod preflight;
mod private_mode;
mod push;
mod routines;
mod services;
mod start_problem;
mod terminal;
mod tray;
mod web_export;

use commands::AppState;
use orchevia_core::db::SqliteDb;
use orchevia_core::language::say;
use orchevia_core::ownership;
use std::sync::Arc;
use tauri::Manager;

/// A copy that restarts, or a short command, ends well within this.
const LOCK_WAIT: std::time::Duration = std::time::Duration::from_secs(10);

pub(crate) fn default_db_path(app_handle: &tauri::AppHandle) -> std::path::PathBuf {
    app_handle
        .path()
        .app_data_dir()
        .unwrap_or_else(|_| std::env::temp_dir().join("orchevia"))
        .join("orchevia.db")
}

/// Hold the lock of the open app. `None` where files cannot be locked: the app
/// works as before, and commands refuse to run beside it.
fn this_app(db_path: &std::path::Path) -> Option<Arc<ownership::Process>> {
    match ownership::Process::app(db_path, LOCK_WAIT) {
        Ok(process) => Some(Arc::new(process)),
        // Two apps would start every schedule twice.
        Err(error @ ownership::LockError::AppOpen) => {
            eprintln!("{error}");
            orchevia_core::notify::dispatch_os(
                &say("Orchevia is already open"),
                &say("It runs in another session of this account. Close it there first."),
            );
            std::process::exit(1);
        }
        Err(error) => {
            eprintln!("[orchevia] {error}");
            None
        }
    }
}

/// Generate a small tray icon (accent dot on dark rounded square), so no
/// binary asset is needed for the tray.
fn tray_icon() -> tauri::image::Image<'static> {
    const SIZE: u32 = 32;
    let mut rgba = vec![0u8; (SIZE * SIZE * 4) as usize];
    for y in 0..SIZE {
        for x in 0..SIZE {
            let dx = x as f32 - 15.5;
            let dy = y as f32 - 15.5;
            let dist = (dx * dx + dy * dy).sqrt();
            let idx = ((y * SIZE + x) * 4) as usize;
            if dist <= 13.0 {
                // Warm accent dot.
                rgba[idx] = 0x60;
                rgba[idx + 1] = 0xa5;
                rgba[idx + 2] = 0xfa;
                rgba[idx + 3] = 0xff;
            } else {
                rgba[idx + 3] = 0x00;
            }
        }
    }
    tauri::image::Image::new_owned(rgba, SIZE, SIZE)
}

fn background_mode(db: &SqliteDb) -> bool {
    db.get_setting("background.mode")
        .ok()
        .flatten()
        .map(|v| v == "1")
        .unwrap_or(false)
}

/// Bring the main window back (relaunch, tray menu, macOS dock click).
/// Whether a quit has to wait for the person: runs are running and this is
/// the first request. The app's window shows and asks; a second request
/// while it asks goes through.
fn ask_before_quitting(app: &tauri::AppHandle) -> bool {
    use tauri::Emitter;
    // Without a database nothing runs.
    let Some(state) = app.try_state::<AppState>() else {
        return false;
    };
    let running = commands::running_run_count(&state.db);
    if running == 0
        || state
            .quit_pending
            .swap(true, std::sync::atomic::Ordering::SeqCst)
    {
        return false;
    }
    show_main_window(app);
    if app
        .emit(
            "orchevia://quit-requested",
            serde_json::json!({ "running": running }),
        )
        .is_err()
    {
        state
            .quit_pending
            .store(false, std::sync::atomic::Ordering::SeqCst);
        return false;
    }
    true
}

/// Quit in the tray or the menu bar: ask first while runs are running.
fn request_quit(app: &tauri::AppHandle) {
    if !ask_before_quitting(app) {
        app.exit(0);
    }
}

fn started_at_login(args: &[String]) -> bool {
    args.iter()
        .skip(1)
        .any(|arg| arg == orchevia_core::login_start::BACKGROUND_ARG)
}

/// Whether to start without a window: at sign-in, with background mode on.
fn start_hidden(db: &SqliteDb, args: &[String]) -> bool {
    let show = db
        .get_setting(orchevia_core::login_start::SHOW_WINDOW_ONCE)
        .is_ok_and(|value| value.as_deref() == Some("1"));
    if show {
        let _ = db.set_setting(orchevia_core::login_start::SHOW_WINDOW_ONCE, "0");
    }
    !show && background_mode(db) && started_at_login(args)
}

fn show_main_window(app: &tauri::AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
    }
}

fn main() {
    use orchevia_core::terminal::{args, USAGE};
    let given: Vec<String> = std::env::args_os()
        .skip(1)
        .map(|arg| arg.to_string_lossy().into_owned())
        .collect();
    // Before Tauri: a command has to work where there is no display.
    match args::parse(&given) {
        Ok(args::Invocation::Open) => open_app(),
        Ok(invocation) => {
            // Another program talks to `mcp` through pipes, and a console
            // would take their place.
            #[cfg(windows)]
            if invocation != args::Invocation::Mcp {
                terminal::use_console();
            }
            std::process::exit(terminal::execute(invocation))
        }
        Err(problem) => {
            #[cfg(windows)]
            terminal::use_console();
            let json = given.iter().any(|arg| arg == "--json");
            terminal::refuse(json, USAGE, &problem);
            eprintln!("See orchevia --help.");
            std::process::exit(USAGE);
        }
    }
}

fn open_app() {
    let app = tauri::Builder::default()
        // First: a second launch (app menu, dock, desktop file) shows the
        // running window instead of starting another app and scheduler.
        .plugin(tauri_plugin_single_instance::init(|app, argv, _cwd| {
            // The start at sign-in may find a copy that is open already.
            if !started_at_login(&argv) {
                show_main_window(app);
            }
        }))
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .setup(|app| {
            let db_path = default_db_path(app.handle());
            // Runs left in `running` state by a previous session (crash or
            // quit mid-run) can never resume safely: the child processes are
            // gone. They are marked failed here so history stays truthful;
            // their unhandled feedback waits for a deliberate recovery. A run
            // that a command in a terminal still works on goes on.
            let version = orchevia_core::updates::current_version();
            let opened = ownership::open_for_app(&db_path, this_app(&db_path), version, LOCK_WAIT);
            let (db, notes) = match opened {
                Ok(opened) => opened,
                Err(e) => {
                    eprintln!("Failed to open database at {}: {e}", db_path.display());
                    let problem =
                        orchevia_core::start_problem::StartProblem::new(&db_path, &e, version);
                    return Ok(start_problem::show(app, problem)?);
                }
            };
            for note in notes {
                eprintln!("[backup] {note}");
                let _ = db.push_notification("update", "Backup", &note, None);
            }
            let db = Arc::new(db);
            orchevia_core::language::configure(orchevia_core::language::Language::of(&db));
            // A fresh install opens with something runnable (uname/echo only).
            let _ = db.add_first_sample();
            commands::keep_awake_as_chosen(&db);
            // A new AppImage has a new file name. A development build must not
            // take over the entry of the installed app.
            if !cfg!(debug_assertions) {
                orchevia_core::login_start::refresh();
            }
            // Runs whose end this app did not see to the last step.
            let worktree_db = Arc::clone(&db);
            tauri::async_runtime::spawn_blocking(move || {
                orchevia_core::worktree::release_unfinished(&worktree_db);
                let _ = orchevia_core::undo::tidy(&worktree_db);
            });
            keys::start();
            outlook::start();
            let state = AppState::new(Arc::clone(&db));
            // Manual controls and automation must address the same active runs.
            let starter: Arc<dyn orchevia_core::scheduler::RunStarter> =
                Arc::new(state.scheduler_starter());
            let engine = orchevia_core::engine::Engine::new(Arc::clone(&db), state.cancel.clone());
            let scheduler_wake = Arc::clone(&state.scheduler_wake);
            let beside = orchevia_core::engine::Engine::new(Arc::clone(&db), state.cancel.clone());
            let alongside_wake = Arc::clone(&state.alongside_wake);
            let tray_available = Arc::clone(&state.tray_available);
            tauri::async_runtime::spawn(Arc::clone(&state.connector).run(Arc::clone(&db)));
            let browsers = Arc::new(connection::paired::Browsers {
                connector: Arc::clone(&state.connector),
                db: Arc::clone(&db),
            });
            chats::start(&state);
            app.manage(state);
            web_export::start(app.handle());
            app.manage(alerts::Alerts::start(Arc::clone(&db), browsers));
            tauri::async_runtime::spawn(connection::paired::serve(app.handle().clone()));
            // The tray probe may wait on the session bus; keep it off the UI
            // thread.
            tauri::async_runtime::spawn_blocking(move || {
                let _ = tray_available.set(orchevia_core::desktop::tray_available());
            });

            // Background scheduler: schedules + watchers, conservative poll.
            let scheduler_db = Arc::clone(&db);
            let commands_app = app.handle().clone();
            tauri::async_runtime::spawn(async move {
                // Resolve the login shell PATH once, off the main thread, before
                // automation can start CLIs. Lookups made meanwhile use the
                // fallback PATH; tool detection waits for this resolution.
                let _ = tauri::async_runtime::spawn_blocking(
                    || {orchevia_core::tools::refresh_search_environment();orchevia_core::tools::prefer_installed_agents();},
                )
                .await;
                // Runs that a command in a terminal asks for need the same PATH.
                tauri::async_runtime::spawn(terminal::serve(commands_app));
                // Looks at what starts by itself before it does.
                tauri::async_runtime::spawn(orchevia_core::preflight::watch::keep_watch(
                    Arc::clone(&scheduler_db),
                ));
                // Prepares suggestions, and never does anything with them.
                tauri::async_runtime::spawn(async move {
                    beside.keep_alongside(alongside_wake).await;
                });
                let scheduler = orchevia_core::scheduler::Scheduler::new(scheduler_db);
                let mut previous: Option<(chrono::DateTime<chrono::Utc>, std::time::Duration)> =
                    None;
                loop {
                    // Runs whose own run got its answer just before a quit.
                    engine.resume_waiting_parents();
                    // Evaluate persisted due slots before advancing them. This
                    // also checks enabled watchers immediately on launch/save.
                    // Slots that came due since the previous check run even if
                    // noticed late; the missed-run policy covers only time the
                    // app was closed or the computer slept.
                    let now = chrono::Utc::now();
                    let awake = orchevia_core::awake::awake_time();
                    let window = orchevia_core::schedule::check_window(
                        previous.map(|(wall, _)| wall),
                        previous
                            .map(|(_, before)| awake.saturating_sub(before))
                            .unwrap_or_default(),
                        now,
                    );
                    previous = Some((now, awake));
                    let notes = scheduler.tick(&starter, now, window).await;
                    for note in notes {
                        eprintln!("[scheduler] {note}");
                    }
                    // Sleep until the next slot or watcher poll (at most a
                    // minute); saves wake the loop at once.
                    let wait = scheduler.next_wait(chrono::Utc::now());
                    tokio::select! {
                        _ = tokio::time::sleep(wait) => {},
                        _ = scheduler_wake.notified() => {},
                    }
                }
            });

            // System tray: explicit background presence with Show/Quit.
            // No hidden daemon is ever installed; the tray exists only while
            // the app runs, and closing the window quits unless the user
            // opted into background mode in Settings.
            let handle = app.handle();
            #[cfg(target_os = "macos")]
            app.set_menu(tray::menu_bar(handle)?)?;
            let tray = tauri::tray::TrayIconBuilder::with_id(tray::ID)
                .icon(tray_icon())
                .tooltip(tray::tooltip())
                .menu(&tray::menu(handle)?)
                .show_menu_on_left_click(true)
                // Gets the choices in the menu bar of macOS too.
                .on_menu_event(|app_handle, event| match event.id.as_ref() {
                    "show" => show_main_window(app_handle),
                    "quit" => request_quit(app_handle),
                    _ => {}
                })
                .build(app);
            // The app works without it, and a person must not lose the app over it.
            if let Err(error) = tray {
                eprintln!("[orchevia] no tray icon: {error}");
            }
            // Last, so that a window never opens on a workspace that failed to
            // load, and never flashes when Orchevia starts without one.
            let args: Vec<String> = std::env::args_os()
                .map(|arg| arg.to_string_lossy().into_owned())
                .collect();
            let hidden = start_hidden(&db, &args);
            for config in &app.config().app.windows {
                tauri::WebviewWindowBuilder::from_config(app.handle(), config)?
                    .visible(!hidden)
                    // On Windows, F5 and Ctrl+R would load the page again, and
                    // what was typed would be gone.
                    .browser_accelerator_keys(false)
                    .build()?;
            }
            Ok(())
        })
        .on_window_event(|window, event| {
            // The window with a website closes by itself and never quits the app.
            if window.label() != "main" {
                return;
            }
            if matches!(event, tauri::WindowEvent::Destroyed) {
                web_export::close(window.app_handle());
            }
            if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                let Some(state) = window.try_state::<AppState>() else {
                    return;
                };
                if background_mode(&state.db) {
                    // Background mode: hide instead of quitting so
                    // schedules/watchers keep running. Quit via the tray menu
                    // or Automations → Background mode.
                    api.prevent_close();
                    let _ = window.hide();
                    eprintln!("[orchevia] window hidden (background mode on)");
                    // Without a tray icon nothing shows the app is still
                    // running: say so once per session, and how to get back.
                    let no_tray = state.tray_available.get().copied().flatten() == Some(false);
                    if no_tray
                        && !state
                            .background_notice_shown
                            .swap(true, std::sync::atomic::Ordering::Relaxed)
                    {
                        std::thread::spawn(|| {
                            orchevia_core::notify::dispatch_os(
                                &say("Orchevia is still running"),
                                &say("Schedules and watchers keep running. Open Orchevia from your app menu to show it again; quit from Automations → Background mode."),
                            );
                        });
                    }
                } else if ask_before_quitting(window.app_handle()) {
                    // Closing quits: running steps would be killed, so the
                    // app asks first.
                    api.prevent_close();
                }
            }
        })
        .invoke_handler(web_export::only_for_the_app(tauri::generate_handler![
            commands::workspace_action,
            commands::workspace_preview,
            commands::list_browser_activity,
            commands::encode_workflow_document,
            commands::decode_workflow_document,
            commands::list_project_files,
            commands::read_project_file,
            commands::link_project_file,
            commands::project_file_link,
            commands::preview_project_save,
            commands::save_project_file,
            commands::take_project_file,
            commands::list_workflows,
            commands::get_workflow,
            commands::save_workflow,
            commands::list_workflow_versions,
            commands::get_workflow_version,
            commands::delete_workflow,
            commands::validate_workflow_cmd,
            commands::detect_tools,
            commands::inspect_agent_executable,
            commands::run_workflow,
            commands::do_once,
            commands::preview_recovery,
            commands::recover_run,
            commands::go_on_with_run,
            commands::go_on_with_words,
            commands::ways_on,
            commands::continue_spend_run,
            commands::continue_usage_run,
            commands::continue_feedback_run,
            commands::answer_step_questions,
            commands::mcp_check_server,
            commands::cancel_mcp_check,
            commands::submit_step_feedback,
            commands::list_run_feedback,
            commands::usage_summary,
            commands::budget_status,
            commands::run_stamps,
            commands::adapter_capabilities,
            commands::approve_run,
            commands::look_again,
            commands::check_words,
            commands::check_new_version,
            commands::list_outside_actions,
            commands::settle_outside_action,
            commands::get_import_report,
            commands::save_import_report,
            routines::make_routine,
            routines::open_routine,
            routines::try_routine,
            routines::add_routine,
            routines::add_template_samples,
            routines::try_template_sample,
            routines::routine_file,
            routines::example_words,
            routines::make_up_example,
            advisor::get_advice,
            advisor::advisor_evidence,
            advisor::look_with_advisor,
            advisor::stop_advisor,
            advisor::change_advice,
            advisor::forget_advice,
            advisor::split_process,
            advisor::read_process_document,
            advisor::split_process_with_ai,
            assistants::list_assistants,
            assistants::set_up_assistant,
            assistants::save_business_knowledge,
            assistants::look_at_table,
            assistants::choose_assistant_table,
            assistants::pause_assistant,
            assistants::remove_assistant,
            assistants::give_assistant_task,
            alongside::alongside_terms,
            alongside::start_alongside,
            alongside::list_alongside,
            alongside::get_alongside,
            alongside::answer_alongside,
            alongside::keep_alongside_example,
            alongside::paste_alongside,
            alongside::stop_alongside,
            alongside::discard_alongside,
            alongside::hand_over_alongside,
            commands::list_examples,
            commands::ai_marks,
            commands::keep_example,
            commands::save_example,
            commands::delete_example,
            commands::start_trial,
            commands::allow_trial,
            commands::stop_trial,
            commands::get_trial,
            commands::list_trials,
            commands::judge_case,
            commands::accept_case,
            commands::list_waiting_records,
            commands::review_records,
            commands::check_record,
            commands::decide_records,
            commands::approval_habit,
            commands::let_approval_pass,
            commands::ask_again,
            commands::standing_approvals,
            commands::cancel_run,
            commands::list_runs,
            commands::list_active_runs,
            commands::search_runs,
            commands::get_run,
            commands::get_run_workflow,
            commands::run_definitions,
            commands::get_run_results,
            commands::list_shared_reports,
            commands::share_run_report,
            commands::delete_shared_report,
            commands::workspace_root,
            commands::list_run_files,
            commands::list_changed_files,
            commands::run_changes,
            commands::run_evidence,
            commands::what_if,
            commands::what_it_brought,
            commands::list_pilots,
            commands::pilot_result,
            commands::change_pilot,
            commands::look_at_evidence_again,
            commands::find_private_text,
            commands::put_files_back,
            commands::undo_space,
            commands::read_run_file,
            commands::open_run_file,
            commands::save_run_file,
            commands::remove_run_worktree,
            commands::open_run_worktree,
            commands::run_worktree_folders,
            commands::left_behind,
            commands::look_at_left_behind,
            commands::remove_left_behind,
            commands::open_left_behind,
            commands::delete_run,
            commands::clear_finished_runs,
            commands::preview_command,
            commands::list_adapters,
            commands::list_agent_profiles,
            commands::list_agent_skills,
            commands::verify_agent_speed,
            commands::save_agent_profile,
            commands::delete_agent_profile,
            commands::preview_agent_command,
            commands::check_agent_setup,
            commands::detect_agent_abilities,
            commands::scan_work_signals,
            commands::find_repeated_work,
            commands::install_update,
            commands::list_known_folders,
            commands::git_current_branch,
            commands::git_branches,
            commands::github_state,
            commands::list_mcp_servers,
            commands::save_mcp_server,
            commands::delete_mcp_server,
            commands::mcp_list_tools,
            commands::remembered_mcp_tools,
            commands::mcp_env_present,
            commands::mcp_preview,
            commands::list_schedules,
            commands::save_schedule,
            commands::delete_schedule,
            commands::fire_schedule_now,
            commands::schedule_preview,
            commands::desktop_info,
            commands::quit_app,
            commands::cancel_quit,
            commands::open_external_url,
            commands::open_link,
            commands::save_text_as,
            commands::save_backup,
            commands::choose_backup,
            commands::discard_backup,
            commands::restore_backup,
            start_problem::start_problem,
            start_problem::choose_automatic_copy,
            start_problem::start_again,
            start_problem::start_empty,
            commands::latest_release,
            commands::record_update_notice,
            commands::list_watchers,
            commands::save_watcher,
            commands::watcher_scope_issues,
            commands::try_watcher,
            commands::delete_watcher,
            lookout::look_for_new,
            lookout::list_lookouts,
            lookout::forget_lookout,
            lookout::repeat_lookout,
            lookout::missed_by_watcher,
            lookout::resume_watcher,
            commands::workflow_risks,
            preflight::preflight,
            preflight::preflight_saved,
            preflight::preflight_connect,
            preflight::start_warnings,
            other_ais::other_ais,
            other_ais::switch_other_ai,
            other_ais::save_other_ai_limit,
            private_mode::privacy_settings,
            private_mode::save_privacy_default,
            private_mode::own_hidden_words,
            private_mode::save_own_hidden_words,
            private_mode::preview_ai_text,
            private_mode::preview_hidden_values,
            private_mode::sent_to_ai,
            private_mode::hidden_from_ai,
            commands::get_run_findings,
            commands::list_notifications,
            commands::mark_notification_read,
            commands::mark_all_notifications_read,
            commands::get_notification_prefs,
            commands::set_notification_prefs,
            commands::list_custom_models,
            commands::save_custom_models,
            commands::get_setting,
            commands::set_setting,
            commands::set_start_at_login,
            alerts::list_alert_channels,
            alerts::save_alert_channel,
            alerts::delete_alert_channel,
            alerts::test_alert_channel,
            services::find_services,
            services::open_service,
            services::service_action,
            services::find_registry_apps,
            services::list_ai_models,
            services::look_up_agent,
            services::find_local_ai,
            keys::list_keys,
            keys::save_key,
            keys::allow_key_host,
            keys::delete_key,
            keys::try_web_request,
            keys::try_invoice,
            keys::try_new_invoice,
            keys::seen_items,
            keys::forget_items,
            outlook::outlook_setup,
            outlook::save_outlook_app,
            outlook::list_outlook_accounts,
            outlook::begin_outlook_sign_in,
            outlook::finish_outlook_sign_in,
            outlook::cancel_outlook_sign_in,
            outlook::check_outlook_account,
            outlook::disconnect_outlook_account,
            outlook::list_outlook_folders,
            outlook::look_at_reply_draft,
            business::list_app_connections,
            business::save_app_connection,
            business::check_app_connection,
            business::choose_app_company,
            business::remove_app_connection,
            business::begin_app_sign_in,
            business::finish_app_sign_in,
            business::cancel_app_sign_in,
            business::try_app_action,
            chats::list_chats,
            chats::open_chat,
            chats::chat_seen,
            chats::answer_chat,
            chats::set_chat_state,
            chats::delete_chat,
            chats::open_chat_file,
            chats::chat_lines,
            chats::chat_rooms,
            chats::message_receiver,
            chats::set_up_message_receiver,
            chats::check_message_receiver,
            chats::remove_message_receiver,
            commands::diagnostics_bundle,
            commands::role_map_default,
            commands::list_templates,
            commands::save_user_template,
            commands::save_workflow_as_template,
            commands::delete_user_template,
            commands::export_template,
            commands::import_template,
            commands::instantiate_template,
            commands::generate_workflow,
            commands::cancel_generation,
            commands::check_draft_resources,
            commands::mark_generation_status,
            commands::list_generations,
            commands::get_project_memory_context,
            commands::save_project_preference,
            commands::detect_project_commands,
            commands::list_preferences,
            commands::list_memories,
            commands::get_memory,
            commands::save_memory,
            commands::delete_memory,
            commands::delete_memory_entry,
            commands::remember_run,
            commands::summarize_memory,
            commands::save_preference,
            commands::delete_preference,
            commands::reset_memory,
            commands::export_memory,
            commands::import_memory,
            commands::observe_edits,
            web_export::list_website_exports,
            web_export::rename_website_export,
            web_export::delete_website_export,
            web_export::run_website_export,
            web_export::cancel_website_export,
            web_export::save_website_table,
            web_export::start_website_showing,
            web_export::website_showing,
            web_export::website_showing_action,
            web_export::save_website_export,
            web_export::stop_website_showing,
        ]))
        .build(tauri::generate_context!());
    match app {
        Ok(app) => app.run(|_handle, event| match event {
            // Closing the last window asks first while runs are running. The
            // app's own quit passes an exit code and is never held. macOS sends
            // nothing here for Quit in the Dock and for signing out.
            tauri::RunEvent::ExitRequested {
                code: None, api, ..
            } => {
                if ask_before_quitting(_handle) {
                    api.prevent_exit();
                }
            }
            tauri::RunEvent::Exit => {
                // Stop CLI process trees that are still running on quit.
                orchevia_core::process::terminate_all_process_groups();
            }
            // Dock click while the window is hidden in background mode.
            #[cfg(target_os = "macos")]
            tauri::RunEvent::Reopen {
                has_visible_windows: false,
                ..
            } => show_main_window(_handle),
            _ => {}
        }),
        Err(error) => {
            eprintln!("Failed to start Orchevia: {error}");
            std::process::exit(1);
        }
    }
}
