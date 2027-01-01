//! Orchevia core: workflow domain model, persistence, process execution, tool discovery.
//!
//! This crate is intentionally free of Tauri/GUI dependencies so the complete
//! business logic can be unit-tested on any machine without system webview
//! libraries installed.

pub mod abilities;
pub mod actions;
pub mod advisor;
mod agent_output;
pub mod agent_speed;
pub mod agents;
pub mod ai_rules;
pub mod alongside;
pub mod answer_language;
pub mod app_registry;
pub mod assistants;
pub mod awake;
pub mod backup;
pub mod benefit;
pub mod browser_activity;
pub mod browser_inputs;
pub mod budget;
pub mod business;
pub mod chats;
pub mod by_hand;
pub mod checks;
mod chosen_files;
pub mod claims;
pub mod codex_options;
mod column_names;
pub mod conditions;
pub mod connected;
pub mod data;
pub mod db;
pub mod decided_from;
pub mod desktop;
pub mod direct;
pub mod draft_context;
mod earlier;
pub mod einvoice;
pub mod engine;
pub mod evidence;
pub mod exact;
pub mod examples;
pub mod fact_check;
pub mod feedback;
pub mod file_step;
pub mod from_n8n;
pub mod generation;
pub mod git;
pub mod github;
pub mod imports;
#[cfg(test)]
pub(crate) mod invented;
pub mod keys;
pub mod language;
pub mod login_start;
pub mod lookout;
pub mod mailbox;
pub mod mcp;
pub mod memory;
mod motif;
pub mod nested;
pub mod no_answer;
pub mod notify;
pub mod once;
mod one_place;
pub mod other_ais;
pub mod outlook;
pub mod outputs;
pub mod outside;
pub mod ownership;
pub mod paths;
pub mod permissions;
pub mod pick;
pub mod pilot;
pub mod preflight;
mod private_file;
pub mod private_mode;
pub mod private_text;
pub mod process;
pub mod project_detect;
pub mod project_files;
pub mod prompt;
pub mod questions;
pub mod reach;
pub mod receiver;
pub mod record_review;
mod record_table;
pub mod records;
pub mod redact;
#[cfg(windows)]
mod registry;
pub mod rehearsal;
pub mod repeated_work;
pub mod review;
mod reviews;
pub mod routine;
pub mod rows;
pub mod run_controls;
pub mod run_memory;
pub mod run_report;
pub mod run_requests;
pub mod schedule;
pub mod scheduler;
pub mod second_opinion;
pub mod services;
pub mod setup_check;
pub mod shared_reports;
pub mod shell_variables;
pub mod standing;
pub mod start_problem;
pub mod templates;
pub mod terminal;
pub mod ticket;
pub mod tools;
pub mod trust;
pub mod undo;
pub mod unfinished;
pub mod updates;
pub mod usage;
pub mod values;
pub mod watch;
mod watch_poll;
pub mod watch_web;
pub mod web_export;
pub mod web_request;
pub mod web_text;
pub mod what_if;
pub mod work_signals;
pub mod workflow;
pub mod workflow_history;
pub mod workspace;
pub mod worktree;
pub mod your_words;

pub use agents::AgentProfile;
pub use db::SqliteDb;
pub use workflow::{
    Edge, Node, NodeConfig, NodeKind, Position, ValidationIssue, ValidationSeverity, Workflow,
    CURRENT_SCHEMA_VERSION,
};

pub mod workflow_document;

#[cfg(test)]
mod ai_program_engine_tests;
#[cfg(all(test, unix))]
mod ai_rules_engine_tests;
#[cfg(all(test, unix))]
mod answer_language_engine_tests;
#[cfg(test)]
mod business_engine_tests;
#[cfg(all(test, unix))]
mod checks_engine_tests;
#[cfg(test)]
mod cli_canary;
#[cfg(test)]
mod drafts_tests;
#[cfg(all(test, unix))]
mod exact_engine_tests;
#[cfg(test)]
mod fact_engine_tests;
#[cfg(test)]
mod feedback_engine_tests;
#[cfg(all(test, unix))]
mod generation_engine_tests;
#[cfg(test)]
mod invoices_engine_tests;
#[cfg(test)]
mod plain_steps_tests;
#[cfg(test)]
mod private_mode_engine_tests;
#[cfg(test)]
mod questions_engine_tests;
#[cfg(test)]
mod records_engine_tests;
#[cfg(all(test, unix))]
mod rehearsal_tests;
#[cfg(all(test, unix))]
mod restart_tests;
#[cfg(all(test, unix))]
mod review_steps_tests;
#[cfg(test)]
mod run_control_tests;
#[cfg(all(test, unix))]
mod second_choice_engine_tests;
#[cfg(all(test, unix))]
mod second_opinion_engine_tests;
#[cfg(test)]
mod sending_tests;
#[cfg(test)]
mod standing_tests;
#[cfg(test)]
mod taught_tests;
pub mod theirs;
#[cfg(all(test, unix))]
mod trial_tests;
#[cfg(all(test, unix))]
mod unfinished_tests;
