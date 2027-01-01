//! SQLite persistence for workflows and run history.
//!
//! Uses `rusqlite` with a bundled SQLite build so contributors don't need a
//! system SQLite. All timestamps are RFC 3339 UTC strings.

use chrono::{DateTime, Utc};
use rusqlite::{params, Connection, OptionalExtension, TransactionBehavior};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::path::Path;
use std::sync::{Arc, Mutex};
use thiserror::Error;

use crate::agents::{AgentProfile, PermissionLevel};
use crate::decided_from::{self, What};
use crate::feedback::{self, RunFeedback};
use crate::mcp::McpServerConfig;
use crate::notify::{Notification, NotificationPrefs};
use crate::ownership::Process;
use crate::run_controls::{RunExecution, SpendPause};
use crate::schedule::Schedule;
use crate::workflow::Workflow;
use crate::workflow_history::{self, Change, VersionReason};

#[derive(Debug, Error)]
pub enum DbError {
    #[error("sqlite error: {0}")]
    Sqlite(#[from] rusqlite::Error),
    #[error("serialization error: {0}")]
    Serde(#[from] serde_json::Error),
    #[error("workflow not found: {0}")]
    NotFound(String),
    #[error("filesystem error: {0}")]
    Io(String),
    /// A sentence for the person: what they asked for cannot be done now.
    #[error("{0}")]
    Refused(String),
}

pub type DbResult<T> = Result<T, DbError>;

/// Changes to feedback items; `None` keeps the stored value.
#[derive(Debug, Default, Clone)]
pub struct FeedbackPatch<'a> {
    pub status: Option<&'a str>,
    pub decision: Option<&'a str>,
    pub target: Option<&'a str>,
    pub check_result_id: Option<i64>,
    pub round: Option<u32>,
    /// Appended to the item's correction result ids.
    pub correction_result_id: Option<i64>,
}

/// Stored workflow row.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StoredWorkflow {
    pub id: String,
    pub name: String,
    pub definition: Workflow,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum RunStatus {
    Pending,
    Running,
    Paused,
    Succeeded,
    Failed,
    Cancelled,
}

impl RunStatus {
    pub fn as_str(self) -> &'static str {
        match self {
            RunStatus::Pending => "pending",
            RunStatus::Running => "running",
            RunStatus::Paused => "paused",
            RunStatus::Succeeded => "succeeded",
            RunStatus::Failed => "failed",
            RunStatus::Cancelled => "cancelled",
        }
    }

    pub fn parse_status(s: &str) -> Self {
        match s {
            "running" => RunStatus::Running,
            "paused" => RunStatus::Paused,
            "succeeded" => RunStatus::Succeeded,
            "failed" => RunStatus::Failed,
            "cancelled" => RunStatus::Cancelled,
            _ => RunStatus::Pending,
        }
    }
}

pub(crate) struct StepStamp {
    pub node_id: String,
    pub status: String,
    pub duration: u64,
    pub start: Option<DateTime<Utc>>,
}

/// One attempt of a step, without its output.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct StepState {
    pub id: i64,
    pub node_id: String,
    pub status: String,
    pub exit_code: Option<i32>,
    pub error: Option<String>,
    pub attempt: u32,
    pub duration_ms: u64,
    /// Another AI goes on with the step.
    pub handed_over: bool,
}

/// A run's outcome and times, without its inputs or execution settings.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RunStamp {
    /// Only Home needs a link to a failure. The limited relay has its own opaque ids.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub failed_run_id: Option<String>,
    /// The start is known, but the outcome or practice flags cannot be trusted.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub unreadable: bool,
    pub workflow_id: String,
    pub status: RunStatus,
    pub started_at: DateTime<Utc>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub finished_at: Option<DateTime<Utc>>,
    /// It only showed what it would do.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub practice: bool,
}

/// What the usage report needs to know about a run.
pub(crate) struct UsageRun {
    pub id: String,
    pub workflow_id: String,
    pub started_at: DateTime<Utc>,
    pub dry_run: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StoredRun {
    #[serde(default)]
    pub execution: RunExecution,
    pub id: String,
    pub workflow_id: String,
    pub status: RunStatus,
    pub started_at: DateTime<Utc>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub finished_at: Option<DateTime<Utc>>,
    /// Workflow input values used for this run (merged over defaults).
    #[serde(default)]
    pub inputs: std::collections::HashMap<String, String>,
    /// Why the text that it waits with cannot go out as it is
    /// (`fact_check.rs`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub not_ready: Option<crate::fact_check::NotReady>,
}

/// The last question of a run that waits, for [`StoredRun::not_ready`]. The
/// table of runs is `runs` in the query.
const NOT_READY: &str = "CASE WHEN runs.status = 'paused' THEN (
    SELECT CASE WHEN json_valid(n.structured_json)
                THEN json_extract(n.structured_json, '$.exact.notReady') END
    FROM node_results n WHERE n.run_id = runs.id ORDER BY n.id DESC LIMIT 1) END";

/// The runs that lists show: not those that a step of another run or a trial
/// started.
const OWN_RUNS: &str = "parent_run_id IS NULL AND trial_id IS NULL";

/// The newest runs of this kind: `?1` is how many, `?2` a workflow or nothing.
fn run_rows_sql(condition: &str) -> String {
    format!(
        "SELECT id, workflow_id, status, started_at, finished_at, inputs, execution_json, {NOT_READY} FROM runs WHERE ({condition}) AND (?2 IS NULL OR workflow_id = ?2) ORDER BY started_at DESC LIMIT ?1"
    )
}

fn not_ready(found: Option<String>) -> Option<crate::fact_check::NotReady> {
    serde_json::from_str(&found?).ok()
}

/// The most runs one search returns. Filters reach the older ones.
pub const MAX_FOUND_RUNS: i64 = 1000;

/// What the Runs page looks for. An empty field matches every run.
#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct RunFilter {
    /// Words that all have to appear in the workflow name, an input value or
    /// the run id.
    pub text: String,
    /// A stored status, or `active` for pending, running and waiting runs.
    pub status: String,
    pub workflow_id: String,
    pub limit: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StoredNodeResult {
    pub id: i64,
    pub run_id: String,
    pub node_id: String,
    pub status: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub exit_code: Option<i32>,
    #[serde(default)]
    pub stdout: String,
    #[serde(default)]
    pub stderr: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
    pub started_at: DateTime<Utc>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub finished_at: Option<DateTime<Utc>>,
    /// 1-based attempt number (retries record multiple rows).
    #[serde(default = "one_u32")]
    pub attempt: u32,
    #[serde(default)]
    pub duration_ms: u64,
    /// Normalized envelope extras as JSON, e.g. `{"severity":"P0"}`.
    #[serde(default)]
    pub structured_json: String,
}

fn one_u32() -> u32 {
    1
}

/// Input for recording a node result (struct form keeps the call readable).
#[derive(Debug, Clone, Copy)]
pub struct NewNodeResult<'a> {
    pub run_id: &'a str,
    pub node_id: &'a str,
    pub status: &'a str,
    pub exit_code: Option<i32>,
    pub stdout: &'a str,
    pub stderr: &'a str,
    pub error: Option<&'a str>,
    pub attempt: u32,
    pub duration_ms: u64,
    pub structured_json: &'a str,
}

impl<'a> NewNodeResult<'a> {
    /// Simple result without attempt/structured metadata (attempt 1).
    pub fn simple(
        run_id: &'a str,
        node_id: &'a str,
        status: &'a str,
        exit_code: Option<i32>,
        error: Option<&'a str>,
    ) -> Self {
        Self {
            run_id,
            node_id,
            status,
            exit_code,
            stdout: "",
            stderr: "",
            error,
            attempt: 1,
            duration_ms: 0,
            structured_json: "{}",
        }
    }
}

/// The events of watchers whose run was deleted before they noted it.
const EVENTS_BEGAN: &str = "events.began";

/// Files that were run without importing them exist only for their runs, and
/// for those that a step of these runs may still start. A new one may get its
/// run in a moment.
const FORGET_FILES_WITHOUT_RUNS: &str = "DELETE FROM workflows
     WHERE file_path IS NOT NULL AND id NOT IN (SELECT workflow_id FROM runs)
       AND updated_at < strftime('%Y-%m-%dT%H:%M:%S', 'now', '-1 minute')
       AND id NOT IN (SELECT entry.key
         FROM runs, json_each(runs.nested_definitions) AS entry)";

/// The failed runs that an open run recovers, with those that they recovered:
/// it still reads which of their items are done.
const RECOVERED_BY_OPEN_RUNS: &str = "WITH RECURSIVE source(id) AS (
     SELECT json_extract(execution_json, '$.recoveredFrom') FROM runs
     WHERE status IN ('running', 'paused')
     UNION SELECT json_extract(r.execution_json, '$.recoveredFrom')
     FROM runs r JOIN source ON r.id = source.id)
   SELECT id FROM source WHERE id IS NOT NULL";

/// The runs that **Clear finished** deletes. Those that a step started stay
/// and go with the run of that step.
pub(crate) fn finished_runs() -> String {
    format!(
        "status NOT IN ('running', 'paused') AND parent_run_id IS NULL
         AND id NOT IN ({RECOVERED_BY_OPEN_RUNS})"
    )
}

/// A deleted run counts as a good one, so what a failed one let through goes
/// before the runs that `which` names, and with them the runs they started.
fn forget_lost_items(tx: &Connection, which: &str, values: impl rusqlite::Params) -> DbResult<()> {
    tx.execute(
        &format!(
            "DELETE FROM seen_items WHERE run_id IN (
               WITH RECURSIVE gone(id, status) AS (
                 SELECT id, status FROM runs WHERE {which}
                 UNION
                 SELECT runs.id, runs.status FROM runs JOIN gone ON runs.parent_run_id = gone.id)
               SELECT id FROM gone WHERE status IN ('failed', 'cancelled'))"
        ),
        values,
    )?;
    Ok(())
}

/// More than any list a step reads; the oldest are forgotten first.
pub const MAX_SEEN_ITEMS: usize = 20_000;
/// What stands at a run that its process left in the middle.
const APP_ENDED: &str = "Orchevia closed while this run was in progress.";
const COMMAND_ENDED: &str = "The terminal command that did this run stopped before it finished.";
const FEEDBACK_AFTER_RESTART: &str =
    "Orchevia restarted before this feedback was handled. Go on with the run to handle it there.";

/// An item can be long and private, so only its hash is kept.
pub fn seen_key(item: &str) -> String {
    use sha2::{Digest, Sha256};
    let hash = Sha256::digest(item.as_bytes());
    hash.iter().take(16).map(|b| format!("{b:02x}")).collect()
}

/// Thread-safe SQLite wrapper. Tauri commands share one instance.
pub struct SqliteDb {
    conn: Mutex<Connection>,
    /// Marks the runs this process works on. Absent in tests, for a database
    /// that is only checked, and where files cannot be locked.
    process: Option<Arc<Process>>,
    pub(crate) unsaved: crate::engine::saving::Unsaved,
}

/// What a deletion of workflows did.
#[derive(Debug, Default)]
pub(crate) struct Deleted {
    /// At least one of them was there.
    pub any: bool,
    /// Suggestions that were being prepared with one of them. Nobody needs them
    /// any more, so they have to end.
    pub suggestions: Vec<String>,
}

/// Settings that change what every AI may do.
const FOR_EVERY_AGENT: [&str; 2] = [
    crate::agents::PERMISSION_DEFAULT_SETTING,
    crate::abilities::ABILITIES_SETTING,
];
/// When one of them was changed the last time.
const AGENTS_CHANGED: &str = "agents.changedAt";
/// The first start added the sample workflow, or there was no need to.
const SAMPLE_ADDED: &str = "workflows.sampleAdded";

/// What a run keeps about its execution. One that another version wrote in
/// its own way must not hide all the others. A finished one is left out, and
/// the log says so. An open one stays without its details: it still holds its
/// folder and its place, and a person can cancel it.
fn readable(id: &str, status: &str, execution: &str) -> Option<RunExecution> {
    match serde_json::from_str(execution) {
        Ok(execution) => Some(execution),
        Err(e) => {
            eprintln!("[orchevia] run '{id}' cannot be read: {e}");
            matches!(status, "pending" | "running" | "paused").then(RunExecution::default)
        }
    }
}

/// The file is made smaller when this much of it is empty, and a quarter.
const MIN_EMPTY_BYTES: i64 = 10 * 1024 * 1024;
/// More than this takes too long for a start.
const MOST_KEPT_BYTES: i64 = 256 * 1024 * 1024;

impl SqliteDb {
    /// The connection, for modules that keep their own tables (run memory).
    pub(crate) fn connection(&self) -> DbResult<std::sync::MutexGuard<'_, Connection>> {
        self.conn
            .lock()
            .map_err(|_| DbError::Io("Database lock is poisoned.".to_string()))
    }

    pub fn open(path: &Path) -> DbResult<Self> {
        if let Some(parent) = path.parent() {
            if !parent.as_os_str().is_empty() {
                std::fs::create_dir_all(parent)
                    .map_err(|e| DbError::Io(format!("{}: {e}", path.display())))?;
            }
        }
        Self::with(Connection::open(path)?)
    }

    pub fn open_in_memory() -> DbResult<Self> {
        Self::with(Connection::open_in_memory()?)
    }

    fn with(mut conn: Connection) -> DbResult<Self> {
        // The app and a command may write at the same time. A transaction that
        // reads first and writes later is refused when another process wrote
        // in between; one that takes its turn at the start waits instead.
        conn.set_transaction_behavior(TransactionBehavior::Immediate);
        let db = Self {
            conn: Mutex::new(conn),
            process: None,
            unsaved: Default::default(),
        };
        db.migrate()?;
        Ok(db)
    }

    /// SQLite keeps the place of deleted history in the file. Give it back once
    /// that is a large part. Only for a moment when no other process has the
    /// file open. An error changes nothing.
    pub(crate) fn give_back_space(&self) -> DbResult<bool> {
        let conn = self.connection()?;
        let read =
            |name: &str| conn.query_row(&format!("PRAGMA {name}"), [], |row| row.get::<_, i64>(0));
        let (pages, empty) = (read("page_count")?, read("freelist_count")?);
        let size = read("page_size")?;
        if empty * size < MIN_EMPTY_BYTES
            || empty * 4 < pages
            || (pages - empty) * size > MOST_KEPT_BYTES
        {
            return Ok(false);
        }
        conn.execute_batch("VACUUM; PRAGMA wal_checkpoint(TRUNCATE);")?;
        Ok(true)
    }

    pub(crate) fn set_process(&mut self, process: Arc<Process>) {
        self.process = Some(process);
    }

    pub(crate) fn process(&self) -> Option<&Process> {
        self.process.as_deref()
    }

    /// The token that marks a run as this process's work.
    pub(crate) fn owner(&self) -> Option<&str> {
        self.process().map(Process::token)
    }

    fn migrate(&self) -> DbResult<()> {
        let conn = self
            .conn
            .lock()
            .map_err(|_| DbError::Io("Database lock is poisoned.".to_string()))?;
        conn.execute_batch(
            "PRAGMA journal_mode = WAL;
             PRAGMA foreign_keys = ON;
             CREATE TABLE IF NOT EXISTS workflows (
               id TEXT PRIMARY KEY,
               name TEXT NOT NULL,
               definition TEXT NOT NULL,
               created_at TEXT NOT NULL,
               updated_at TEXT NOT NULL
             );
             CREATE TABLE IF NOT EXISTS runs (
               id TEXT PRIMARY KEY,
               workflow_id TEXT NOT NULL REFERENCES workflows(id) ON DELETE CASCADE,
               status TEXT NOT NULL,
               started_at TEXT NOT NULL,
               finished_at TEXT
             );
             CREATE INDEX IF NOT EXISTS idx_runs_workflow ON runs(workflow_id);
             CREATE INDEX IF NOT EXISTS idx_runs_status ON runs(status);
             CREATE TABLE IF NOT EXISTS node_results (
               id INTEGER PRIMARY KEY AUTOINCREMENT,
               run_id TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
               node_id TEXT NOT NULL,
               status TEXT NOT NULL,
               exit_code INTEGER,
               stdout TEXT NOT NULL DEFAULT '',
               stderr TEXT NOT NULL DEFAULT '',
               error TEXT,
               started_at TEXT NOT NULL,
               finished_at TEXT
             );
             CREATE INDEX IF NOT EXISTS idx_node_results_run ON node_results(run_id);
             CREATE TABLE IF NOT EXISTS agent_profiles (
               id TEXT PRIMARY KEY,
               name TEXT NOT NULL,
               definition TEXT NOT NULL,
               created_at TEXT NOT NULL,
               updated_at TEXT NOT NULL
             );
             CREATE TABLE IF NOT EXISTS known_folders (
               path TEXT PRIMARY KEY,
               last_used TEXT NOT NULL
             );
             CREATE TABLE IF NOT EXISTS mcp_servers (
               id TEXT PRIMARY KEY,
               name TEXT NOT NULL,
               definition TEXT NOT NULL,
               created_at TEXT NOT NULL,
               updated_at TEXT NOT NULL
             );
             -- The tools an app listed when it was last asked (v1.1.0), so a
             -- draft need not start it again. Can be lost without harm.
             CREATE TABLE IF NOT EXISTS mcp_tools (
               server_id TEXT PRIMARY KEY REFERENCES mcp_servers(id) ON DELETE CASCADE,
               setup TEXT NOT NULL,
               tools TEXT NOT NULL,
               checked_at TEXT NOT NULL
             );
             CREATE TABLE IF NOT EXISTS schedules (
               id TEXT PRIMARY KEY,
               name TEXT NOT NULL,
               definition TEXT NOT NULL,
               created_at TEXT NOT NULL,
               updated_at TEXT NOT NULL
             );
             CREATE TABLE IF NOT EXISTS watchers (
               id TEXT PRIMARY KEY,
               name TEXT NOT NULL,
               definition TEXT NOT NULL,
               created_at TEXT NOT NULL,
               updated_at TEXT NOT NULL
             );
             CREATE TABLE IF NOT EXISTS notifications (
               id INTEGER PRIMARY KEY AUTOINCREMENT,
               kind TEXT NOT NULL,
               title TEXT NOT NULL DEFAULT '',
               body TEXT NOT NULL DEFAULT '',
               run_id TEXT,
               created_at TEXT NOT NULL,
               read INTEGER NOT NULL DEFAULT 0
             );
             CREATE INDEX IF NOT EXISTS idx_notifications_created ON notifications(created_at);
             CREATE TABLE IF NOT EXISTS settings (
               key TEXT PRIMARY KEY,
               value TEXT NOT NULL
             );
             CREATE TABLE IF NOT EXISTS preferences (
               key TEXT PRIMARY KEY,
               scope TEXT NOT NULL DEFAULT '*',
               value TEXT NOT NULL,
               source TEXT NOT NULL DEFAULT 'accepted',
               enabled INTEGER NOT NULL DEFAULT 1,
               note TEXT NOT NULL DEFAULT '',
               updated_at TEXT NOT NULL
             );
             -- What the new items filter of a step let through (v1.2.0), as hashes.
             CREATE TABLE IF NOT EXISTS seen_items (
               workflow_id TEXT NOT NULL REFERENCES workflows(id) ON DELETE CASCADE,
               node_id TEXT NOT NULL,
               item TEXT NOT NULL,
               run_id TEXT NOT NULL,
               PRIMARY KEY (workflow_id, node_id, item, run_id)
             );
             CREATE INDEX IF NOT EXISTS seen_items_run ON seen_items(run_id);
             CREATE TABLE IF NOT EXISTS observation_counts (
               key TEXT PRIMARY KEY,
               count INTEGER NOT NULL DEFAULT 0
             );
             CREATE TABLE IF NOT EXISTS generations (
               id TEXT PRIMARY KEY,
               goal TEXT NOT NULL,
               generator_profile TEXT NOT NULL DEFAULT '',
               proposal_json TEXT NOT NULL DEFAULT '',
               status TEXT NOT NULL DEFAULT 'proposed',
               created_at TEXT NOT NULL
             );
             CREATE TABLE IF NOT EXISTS user_templates (
               id TEXT PRIMARY KEY,
               name TEXT NOT NULL,
               definition TEXT NOT NULL,
               created_at TEXT NOT NULL,
               updated_at TEXT NOT NULL
             );",
        )?;
        conn.execute_batch(
            "CREATE TABLE IF NOT EXISTS run_feedback (
               id INTEGER PRIMARY KEY AUTOINCREMENT,
               run_id TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
               node_id TEXT NOT NULL,
               result_id INTEGER,
               text TEXT NOT NULL,
               status TEXT NOT NULL,
               decision TEXT NOT NULL DEFAULT '',
               target_node_id TEXT,
               check_result_id INTEGER,
               correction_result_ids TEXT NOT NULL DEFAULT '[]',
               round INTEGER,
               carried_from INTEGER,
               acknowledged INTEGER NOT NULL DEFAULT 0,
               created_at TEXT NOT NULL,
               updated_at TEXT NOT NULL
             );
             CREATE INDEX IF NOT EXISTS run_feedback_run ON run_feedback(run_id);",
        )?;
        // Run memory (v0.5.0). Entries outlive their runs: the run id is a
        // reference, not a foreign key, so clearing run history keeps notes.
        conn.execute_batch(
            "CREATE TABLE IF NOT EXISTS memories (
               id TEXT PRIMARY KEY,
               name TEXT NOT NULL,
               name_key TEXT NOT NULL UNIQUE,
               summary TEXT NOT NULL DEFAULT '',
               budget_chars INTEGER NOT NULL DEFAULT 8000,
               summarizer_profile_id TEXT,
               last_compaction_error TEXT,
               created_at TEXT NOT NULL,
               updated_at TEXT NOT NULL
             );
             CREATE TABLE IF NOT EXISTS memory_entries (
               id INTEGER PRIMARY KEY AUTOINCREMENT,
               memory_id TEXT NOT NULL REFERENCES memories(id) ON DELETE CASCADE,
               run_id TEXT,
               workflow_name TEXT NOT NULL DEFAULT '',
               status TEXT NOT NULL DEFAULT '',
               text TEXT NOT NULL,
               folded INTEGER NOT NULL DEFAULT 0,
               created_at TEXT NOT NULL
             );
             CREATE INDEX IF NOT EXISTS idx_memory_entries_memory ON memory_entries(memory_id);
             CREATE UNIQUE INDEX IF NOT EXISTS idx_memory_entries_run ON memory_entries(memory_id, run_id);",
        )?;
        conn.execute_batch("CREATE TABLE IF NOT EXISTS recovery_requests (request_id TEXT PRIMARY KEY, source_run_id TEXT NOT NULL, run_id TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE, choices TEXT NOT NULL); CREATE TABLE IF NOT EXISTS recovery_results (run_id TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE, node_id TEXT NOT NULL, visit INTEGER NOT NULL, definition TEXT NOT NULL, PRIMARY KEY(run_id,node_id,visit));")?;
        conn.execute_batch(crate::run_requests::TABLE)?;
        conn.execute_batch(crate::shared_reports::TABLE)?;
        conn.execute_batch(crate::actions::TABLE)?;
        conn.execute_batch(crate::examples::TABLES)?;
        conn.execute_batch(crate::alongside::TABLES)?;
        crate::alongside::careful(&conn)?;
        conn.execute_batch(crate::record_review::TABLE)?;
        conn.execute_batch(crate::fact_check::TABLE)?;
        conn.execute_batch(crate::imports::TABLE)?;
        conn.execute_batch(crate::routine::TABLE)?;
        conn.execute_batch(crate::project_files::TABLES)?;
        conn.execute_batch(crate::browser_activity::TABLES)?;
        conn.execute_batch(crate::web_export::TABLE)?;
        conn.execute_batch(crate::lookout::TABLE)?;
        conn.execute_batch(crate::decided_from::TABLE)?;
        conn.execute_batch(crate::evidence::TABLE)?;
        conn.execute_batch(crate::private_mode::store::TABLES)?;
        conn.execute_batch(crate::pilot::TABLE)?;
        conn.execute_batch(crate::advisor::TABLE)?;
        conn.execute_batch(crate::assistants::TABLES)?;
        conn.execute_batch(crate::chats::TABLES)?;
        conn.execute_batch(crate::other_ais::TABLES)?;
        // Earlier workflow versions (v1.1.0). An older app ignores both.
        conn.execute_batch(workflow_history::TABLE)?;
        // Milestone 3 columns (idempotent for existing databases).
        for (table, column, ddl) in [
            // Equals `updated_at` while another device wrote the stored version.
            ("workflows", "remote_at", "TEXT"),
            ("runs", "inputs", "TEXT NOT NULL DEFAULT '{}'"),
            ("runs", "execution_json", "TEXT NOT NULL DEFAULT '{}'"),
            ("runs", "workflow_definition", "TEXT"),
            // Runs started by a step of another run (v1.1.0, `nested.rs`).
            // Deleting a run deletes the runs it started.
            (
                "runs",
                "parent_run_id",
                "TEXT REFERENCES runs(id) ON DELETE CASCADE",
            ),
            ("runs", "parent_result_id", "INTEGER"),
            // The test on past work that it belongs to (v1.2.0, `examples.rs`).
            ("runs", "trial_id", "TEXT"),
            ("runs", "item_index", "INTEGER"),
            // The workflows below a run as they were when it started, by id.
            ("runs", "nested_definitions", "TEXT"),
            // The process that executes the run (v1.1.0), see `ownership`.
            ("runs", "owner", "TEXT"),
            ("runs", "cancel_requested", "INTEGER NOT NULL DEFAULT 0"),
            // Whether the app was told how its run ended.
            ("other_ai_starts", "heard", "INTEGER NOT NULL DEFAULT 0"),
            // Set for a file that is run without importing it (v1.1.0). Its
            // runs need the row, but it is not one of the person's workflows.
            ("workflows", "file_path", "TEXT"),
            ("node_results", "attempt", "INTEGER NOT NULL DEFAULT 1"),
            ("node_results", "duration_ms", "INTEGER NOT NULL DEFAULT 0"),
            (
                "node_results",
                "structured_json",
                "TEXT NOT NULL DEFAULT '{}'",
            ),
        ] {
            if !has_column(&conn, table, column)? {
                conn.execute(
                    &format!("ALTER TABLE {table} ADD COLUMN {column} {ddl}"),
                    [],
                )?;
            }
        }
        for (column, ddl) in crate::actions::COLUMNS_SINCE {
            if !has_column(&conn, "outside_actions", column)? {
                let add = format!("ALTER TABLE outside_actions ADD COLUMN {column} {ddl}");
                conn.execute(&add, [])?;
            }
        }
        // One run for one item of one visit of a step, whatever happens. The newest
        // runs are read every few seconds, so they come from an index, in order.
        conn.execute_batch(
            "CREATE INDEX IF NOT EXISTS idx_runs_parent ON runs(parent_run_id);
             CREATE INDEX IF NOT EXISTS idx_runs_recent ON runs(parent_run_id, trial_id, started_at);
             CREATE UNIQUE INDEX IF NOT EXISTS idx_runs_item ON runs(parent_result_id, item_index)
               WHERE parent_result_id IS NOT NULL;",
        )?;
        Ok(())
    }

    // -- Run feedback -------------------------------------------------------

    fn feedback_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<RunFeedback> {
        let corrections: String = row.get(9)?;
        Ok(RunFeedback {
            id: row.get(0)?,
            run_id: row.get(1)?,
            node_id: row.get(2)?,
            result_id: row.get(3)?,
            text: row.get(4)?,
            status: row.get(5)?,
            decision: row.get(6)?,
            target_node_id: row.get(7)?,
            check_result_id: row.get(8)?,
            correction_result_ids: serde_json::from_str(&corrections).unwrap_or_default(),
            round: row.get(10)?,
            carried_from: row.get(11)?,
            acknowledged: row.get::<_, i64>(12)? != 0,
            created_at: row.get(13)?,
            updated_at: row.get(14)?,
        })
    }

    /// Feedback on a step of a running or paused run. It is `pending` until
    /// the run's next checkpoint, or `late` once the run started publishing
    /// (claimed under the same lock, see [`Self::claim_publication`]).
    pub fn submit_feedback(
        &self,
        run_id: &str,
        node_id: &str,
        result_id: Option<i64>,
        text: &str,
    ) -> DbResult<RunFeedback> {
        let text = feedback::validate_text(text).map_err(DbError::Io)?;
        let mut conn = self
            .conn
            .lock()
            .map_err(|_| DbError::Io("Database lock is poisoned.".into()))?;
        let tx = conn.transaction()?;
        let run: Option<(String, String)> = tx
            .query_row(
                "SELECT status, execution_json FROM runs WHERE id = ?1",
                params![run_id],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()?;
        let Some((status, execution)) = run else {
            return Err(DbError::NotFound(format!("run {run_id}")));
        };
        if status != "running" && status != "paused" {
            return Err(DbError::Io(
                "This run has finished; feedback can only be added while it is running or paused."
                    .into(),
            ));
        }
        let execution: RunExecution = serde_json::from_str(&execution)?;
        if execution.feedback.closed {
            return Err(DbError::Io(
                "This run is finishing; feedback can no longer change it.".into(),
            ));
        }
        let count: i64 = tx.query_row(
            "SELECT COUNT(*) FROM run_feedback WHERE run_id = ?1",
            params![run_id],
            |r| r.get(0),
        )?;
        if count >= feedback::MAX_FEEDBACK_PER_RUN {
            return Err(DbError::Io(format!(
                "A run accepts at most {} feedback messages.",
                feedback::MAX_FEEDBACK_PER_RUN
            )));
        }
        let started: i64 = tx.query_row(
            "SELECT COUNT(*) FROM node_results WHERE run_id = ?1 AND node_id = ?2 AND status != 'skipped'",
            params![run_id, node_id],
            |r| r.get(0),
        )?;
        if started == 0 || node_id.starts_with("__") || node_id == "run" {
            return Err(DbError::Io(
                "Feedback can be added to a step once it has started.".into(),
            ));
        }
        if let Some(id) = result_id {
            let owned: i64 = tx.query_row(
                "SELECT COUNT(*) FROM node_results WHERE id = ?1 AND run_id = ?2 AND node_id = ?3",
                params![id, run_id, node_id],
                |r| r.get(0),
            )?;
            if owned == 0 {
                return Err(DbError::Io(
                    "That result does not belong to this step of this run.".into(),
                ));
            }
        }
        let (status, decision) = match &execution.feedback.publication_started {
            Some(started) => (
                feedback::LATE,
                format!(
                    "Arrived after \"{}\" started publishing. What was already published cannot be recalled, so this feedback is recorded but not applied in this run.",
                    started.label
                ),
            ),
            None => (feedback::PENDING, String::new()),
        };
        let now = Utc::now().to_rfc3339();
        tx.execute(
            "INSERT INTO run_feedback (run_id, node_id, result_id, text, status, decision, created_at, updated_at) \
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?7)",
            params![run_id, node_id, result_id, text, status, decision, now],
        )?;
        let id = tx.last_insert_rowid();
        decided_from::note(&tx, run_id, What::Feedback, id);
        let item = tx.query_row(
            "SELECT id, run_id, node_id, result_id, text, status, decision, target_node_id, check_result_id, correction_result_ids, round, carried_from, acknowledged, created_at, updated_at FROM run_feedback WHERE id = ?1",
            params![id],
            Self::feedback_row,
        )?;
        tx.commit()?;
        Ok(item)
    }

    pub fn list_feedback(&self, run_id: &str) -> DbResult<Vec<RunFeedback>> {
        let conn = self
            .conn
            .lock()
            .map_err(|_| DbError::Io("Database lock is poisoned.".into()))?;
        let mut stmt = conn.prepare(
            "SELECT id, run_id, node_id, result_id, text, status, decision, target_node_id, check_result_id, correction_result_ids, round, carried_from, acknowledged, created_at, updated_at FROM run_feedback WHERE run_id = ?1 ORDER BY id",
        )?;
        let rows = stmt.query_map(params![run_id], Self::feedback_row)?;
        Ok(rows.collect::<Result<Vec<_>, _>>()?)
    }

    /// Feedback still to handle, or handled badly and not yet seen at a pause.
    /// Feedback to check, or handled badly and not yet seen at a pause; with
    /// `corrections`, also feedback whose correction round is still running.
    fn feedback_waiting(
        conn: &Connection,
        run_id: &str,
        corrections: bool,
    ) -> rusqlite::Result<bool> {
        conn.query_row(
            "SELECT EXISTS(SELECT 1 FROM run_feedback WHERE run_id = ?1 AND \
             (status IN (?2, ?3) OR (?6 AND status = ?4) OR (status = ?5 AND acknowledged = 0)))",
            params![
                run_id,
                feedback::PENDING,
                feedback::CHECKING,
                feedback::CORRECTING,
                feedback::NEEDS_ATTENTION,
                corrections
            ],
            |r| r.get(0),
        )
    }

    /// Whether the run has feedback to check or that needs the person.
    /// Corrections still running are the engine's to judge: they hold a
    /// checkpoint only once their step has run again.
    pub fn has_waiting_feedback(&self, run_id: &str) -> DbResult<bool> {
        let conn = self
            .conn
            .lock()
            .map_err(|_| DbError::Io("Database lock is poisoned.".into()))?;
        Ok(Self::feedback_waiting(&conn, run_id, false)?)
    }

    /// Claim a feedback window transition when no feedback waits. `finish`
    /// closes feedback for a run about to finish; otherwise this records the
    /// first publishing step's dispatch, the feedback cutoff. Runs under the
    /// connection lock, like [`Self::submit_feedback`], so each submission
    /// lands wholly before (and is handled first) or after (late or refused).
    pub fn claim_feedback_cutoff(
        &self,
        run_id: &str,
        publication: Option<(&str, &str)>,
    ) -> DbResult<bool> {
        let mut conn = self
            .conn
            .lock()
            .map_err(|_| DbError::Io("Database lock is poisoned.".into()))?;
        let tx = conn.transaction()?;
        // Publishing and finishing also wait for corrections in progress.
        if Self::feedback_waiting(&tx, run_id, true)? {
            return Ok(false);
        }
        let value: String = tx.query_row(
            "SELECT execution_json FROM runs WHERE id = ?1",
            params![run_id],
            |r| r.get(0),
        )?;
        let mut execution: RunExecution = serde_json::from_str(&value)?;
        match publication {
            Some((node_id, label)) => {
                if execution.feedback.publication_started.is_some() {
                    return Ok(true);
                }
                execution.feedback.publication_started = Some(feedback::PublicationStart {
                    node_id: node_id.into(),
                    label: label.into(),
                    at: Utc::now().to_rfc3339(),
                });
            }
            None => execution.feedback.closed = true,
        }
        tx.execute(
            "UPDATE runs SET execution_json = ?1 WHERE id = ?2",
            params![serde_json::to_string(&execution)?, run_id],
        )?;
        tx.commit()?;
        Ok(true)
    }

    /// Change feedback items; `None` leaves a field as it is.
    pub fn update_feedback(&self, ids: &[i64], patch: &FeedbackPatch<'_>) -> DbResult<()> {
        let mut conn = self
            .conn
            .lock()
            .map_err(|_| DbError::Io("Database lock is poisoned.".into()))?;
        let tx = conn.transaction()?;
        let now = Utc::now().to_rfc3339();
        for id in ids {
            tx.execute(
                "UPDATE run_feedback SET status = COALESCE(?1, status), decision = COALESCE(?2, decision), \
                 target_node_id = COALESCE(?3, target_node_id), check_result_id = COALESCE(?4, check_result_id), \
                 round = COALESCE(?5, round), updated_at = ?6 WHERE id = ?7",
                params![
                    patch.status,
                    patch.decision.map(|d| d.chars().take(2000).collect::<String>()),
                    patch.target,
                    patch.check_result_id,
                    patch.round,
                    now,
                    id
                ],
            )?;
            if let Some(result_id) = patch.correction_result_id {
                let current: String = tx.query_row(
                    "SELECT correction_result_ids FROM run_feedback WHERE id = ?1",
                    params![id],
                    |r| r.get(0),
                )?;
                let mut list: Vec<i64> = serde_json::from_str(&current).unwrap_or_default();
                if !list.contains(&result_id) {
                    list.push(result_id);
                }
                tx.execute(
                    "UPDATE run_feedback SET correction_result_ids = ?1 WHERE id = ?2",
                    params![serde_json::to_string(&list)?, id],
                )?;
            }
        }
        tx.commit()?;
        Ok(())
    }

    /// Start a correction round: the routing marker row (replayed on resume)
    /// and the run's round count, in one transaction. Returns the row id.
    pub fn record_correction_round(
        &self,
        run_id: &str,
        round: u32,
        summary: &str,
        structured_json: &str,
    ) -> DbResult<i64> {
        let mut conn = self
            .conn
            .lock()
            .map_err(|_| DbError::Io("Database lock is poisoned.".into()))?;
        let tx = conn.transaction()?;
        let now = Utc::now().to_rfc3339();
        tx.execute(
            "INSERT INTO node_results (run_id, node_id, status, stdout, stderr, started_at, finished_at, attempt, duration_ms, structured_json) \
             VALUES (?1, ?2, 'correcting', ?3, '', ?4, ?4, 1, 0, ?5)",
            params![run_id, feedback::ROUND_NODE, summary, now, structured_json],
        )?;
        let id = tx.last_insert_rowid();
        let value: String = tx.query_row(
            "SELECT execution_json FROM runs WHERE id = ?1",
            params![run_id],
            |r| r.get(0),
        )?;
        let mut execution: RunExecution = serde_json::from_str(&value)?;
        execution.feedback.rounds = round;
        tx.execute(
            "UPDATE runs SET execution_json = ?1 WHERE id = ?2",
            params![serde_json::to_string(&execution)?, run_id],
        )?;
        tx.commit()?;
        Ok(id)
    }

    /// Mark that an approval and everything after it starts over, because what
    /// the person approved is not what would be sent now.
    pub(crate) fn record_ask_again(
        &self,
        run_id: &str,
        why: &str,
        plan: &feedback::CorrectionPlan,
    ) -> DbResult<()> {
        let rounds = self
            .get_run(run_id)?
            .map_or(0, |run| run.execution.feedback.rounds);
        let about = serde_json::json!({"feedbackRound": {
            "round": rounds,
            "targets": plan.roots,
            "roots": plan.roots,
            "affected": plan.affected,
            "refreshed": plan.refreshed,
            "feedbackIds": [],
            "reason": "askAgain",
            "why": why,
        }});
        self.record_correction_round(run_id, rounds, why, &about.to_string())?;
        // Nothing went out yet, so there is still time for feedback.
        self.connection()?.execute(
            "UPDATE runs SET execution_json = json_remove(execution_json, '$.feedback.publicationStarted')
             WHERE id = ?1 AND NOT EXISTS (
               SELECT 1 FROM outside_actions
               WHERE run_id = ?1 AND state != 'failed' AND kind != 'file')",
            [run_id],
        )?;
        Ok(())
    }

    /// Keep what an approval shows now, when nobody decided or looked again
    /// meanwhile.
    pub(crate) fn renew_exact(
        &self,
        run_id: &str,
        approval_id: i64,
        seen: &str,
        exact: &crate::exact::Exact,
    ) -> DbResult<bool> {
        let changed = self.connection()?.execute(
            "UPDATE node_results SET structured_json = json_set(structured_json, '$.exact', json(?3))
             WHERE id = ?2 AND run_id = ?1 AND status = 'paused'
               AND json_extract(structured_json, '$.exact.seen') = ?4
               AND NOT EXISTS (SELECT 1 FROM node_results later
                 WHERE later.run_id = ?1 AND later.id > ?2)
               AND EXISTS (SELECT 1 FROM runs WHERE id = ?1 AND status = 'paused')",
            params![run_id, approval_id, serde_json::to_string(exact)?, seen],
        )?;
        Ok(changed > 0)
    }

    /// Start over from the steps that read an older version. The run goes on
    /// from there, as after an answer. `false`: it does not wait there any more.
    pub(crate) fn check_new_version(
        &self,
        run_id: &str,
        approval_id: i64,
        plan: &feedback::CorrectionPlan,
        summary: &str,
    ) -> DbResult<bool> {
        if self.pending_approval_id(run_id)? != Some(approval_id) {
            return Ok(false);
        }
        let rounds = self
            .get_run(run_id)?
            .map_or(0, |run| run.execution.feedback.rounds);
        let changed = self.connection()?.execute(
            "UPDATE runs SET status = 'running', finished_at = NULL, owner = ?2, cancel_requested = 0
             WHERE id = ?1 AND status = 'paused'",
            params![run_id, self.owner()],
        )?;
        if changed == 0 {
            return Ok(false);
        }
        let about = serde_json::json!({"feedbackRound": {
            "round": rounds,
            "targets": plan.roots,
            "roots": plan.roots,
            "affected": plan.affected,
            "refreshed": plan.refreshed,
            "feedbackIds": [],
            "reason": "newVersion",
        }});
        self.record_correction_round(run_id, rounds, summary, &about.to_string())?;
        Ok(true)
    }

    /// Merge one key into a result row's metadata (a feedback check's marker
    /// and decision).
    pub fn merge_result_metadata(
        &self,
        id: i64,
        key: &str,
        value: &serde_json::Value,
    ) -> DbResult<()> {
        let conn = self
            .conn
            .lock()
            .map_err(|_| DbError::Io("Database lock is poisoned.".into()))?;
        conn.execute(
            "UPDATE node_results SET structured_json = json_set(CASE WHEN json_valid(structured_json) \
             THEN structured_json ELSE '{}' END, ?1, json(?2)) WHERE id = ?3",
            params![format!("$.{key}"), value.to_string(), id],
        )?;
        Ok(())
    }

    /// Pause before a checkpoint because feedback needs the person: a
    /// correction-round limit, a check that could not decide, a failed
    /// correction. Mirrors [`Self::pause_for_spend`].
    pub fn pause_for_feedback(&self, run_id: &str, reason: &str) -> DbResult<()> {
        let mut conn = self
            .conn
            .lock()
            .map_err(|_| DbError::Io("Database lock is poisoned.".into()))?;
        let tx = conn.transaction()?;
        let value: String = tx.query_row(
            "SELECT execution_json FROM runs WHERE id=?1 AND status='running'",
            params![run_id],
            |r| r.get(0),
        )?;
        let mut execution: RunExecution = serde_json::from_str(&value)?;
        let now = Utc::now().to_rfc3339();
        tx.execute(
            "INSERT INTO node_results (run_id,node_id,status,started_at,finished_at,error) VALUES (?1,?2,'guardPaused',?3,?3,?4)",
            params![run_id, feedback::GUARD_NODE, now, reason],
        )?;
        execution.feedback.pause = Some(feedback::FeedbackPause {
            id: tx.last_insert_rowid(),
            reason: reason.into(),
        });
        tx.execute(
            "UPDATE runs SET status='paused',finished_at=?1,execution_json=?2 WHERE id=?3",
            params![now, serde_json::to_string(&execution)?, run_id],
        )?;
        tx.commit()?;
        Ok(())
    }

    /// Continue a run paused for feedback as it is: the items that needed
    /// attention are marked seen and the run goes on to its checkpoint.
    pub fn continue_feedback_run(&self, run_id: &str, expected_pause_id: i64) -> DbResult<bool> {
        let mut conn = self
            .conn
            .lock()
            .map_err(|_| DbError::Io("Database lock is poisoned.".into()))?;
        let tx = conn.transaction()?;
        let value: Option<String> = tx
            .query_row(
                "SELECT execution_json FROM runs WHERE id=?1 AND status='paused'",
                params![run_id],
                |r| r.get(0),
            )
            .optional()?;
        let Some(value) = value else {
            return Ok(false);
        };
        let mut execution: RunExecution = serde_json::from_str(&value)?;
        if execution.feedback.pause.as_ref().map(|p| p.id) != Some(expected_pause_id) {
            return Ok(false);
        }
        execution.feedback.pause = None;
        let now = Utc::now().to_rfc3339();
        tx.execute(
            "UPDATE runs SET status='running',finished_at=NULL,execution_json=?1,owner=?3,cancel_requested=0 WHERE id=?2",
            params![serde_json::to_string(&execution)?, run_id, self.owner()],
        )?;
        tx.execute(
            "UPDATE run_feedback SET acknowledged = 1, updated_at = ?1 WHERE run_id = ?2 AND status = ?3",
            params![now, run_id, feedback::NEEDS_ATTENTION],
        )?;
        tx.execute(
            "INSERT INTO node_results (run_id,node_id,status,started_at,finished_at) VALUES (?1,?2,'guardContinued',?3,?3)",
            params![run_id, feedback::GUARD_NODE, now],
        )?;
        tx.commit()?;
        Ok(true)
    }

    /// When a run ends without handling its feedback (failed, cancelled,
    /// restarted), say so on every item still waiting.
    pub fn close_open_feedback(&self, run_id: &str, reason: &str) -> DbResult<usize> {
        let conn = self
            .conn
            .lock()
            .map_err(|_| DbError::Io("Database lock is poisoned.".into()))?;
        Ok(Self::close_feedback_in(
            &conn,
            run_id,
            reason,
            &Utc::now().to_rfc3339(),
        )?)
    }

    // -- Workflows ----------------------------------------------------------

    pub fn upsert_workflow(&self, workflow: &Workflow) -> DbResult<StoredWorkflow> {
        self.save_workflow_version(workflow, None, Change::default())
    }

    /// Save over the version the caller last saw, and keep that version in
    /// the workflow's history when it should stay reachable.
    pub fn save_workflow_version(
        &self,
        workflow: &Workflow,
        expected: Option<DateTime<Utc>>,
        change: Change,
    ) -> DbResult<StoredWorkflow> {
        self.save_workflow_at(workflow, expected, change, Utc::now())
    }

    pub(crate) fn save_workflow_at(
        &self,
        workflow: &Workflow,
        expected: Option<DateTime<Utc>>,
        change: Change,
        now: DateTime<Utc>,
    ) -> DbResult<StoredWorkflow> {
        let mut conn = self.connection()?;
        let tx = conn.transaction()?;
        let stored = Self::save_workflow_in(&tx, workflow, expected, change, now)?;
        tx.commit()?;
        Ok(stored)
    }

    /// One of several changes that belong together.
    pub(crate) fn save_workflow_in(
        tx: &rusqlite::Transaction<'_>,
        workflow: &Workflow,
        expected: Option<DateTime<Utc>>,
        change: Change,
        now: DateTime<Utc>,
    ) -> DbResult<StoredWorkflow> {
        let definition = serde_json::to_string(workflow)?;
        let existing: Option<(String, String)> = tx
            .query_row(
                "SELECT created_at,updated_at FROM workflows WHERE id = ?1",
                params![workflow.id],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .optional()?;
        // Saving a task that was done once keeps it: now it is in the list.
        let kept = tx.execute(
            "UPDATE workflows SET file_path = NULL WHERE id = ?1 AND file_path = ?2",
            params![workflow.id, crate::once::NO_FILE],
        )? > 0;
        if let Some(stamp) = expected {
            if existing
                .as_ref()
                .and_then(|(_, value)| value.parse::<DateTime<Utc>>().ok())
                != Some(stamp)
            {
                return Err(DbError::Io(
                    "A newer workflow was saved. Reload it or keep your edits as a separate copy."
                        .into(),
                ));
            }
        }
        if let Some((created, updated)) = &existing {
            let same: bool = tx.query_row(
                "SELECT definition=? FROM workflows WHERE id=?",
                params![definition, workflow.id],
                |r| r.get(0),
            )?;
            if same {
                return Ok(StoredWorkflow {
                    id: workflow.id.clone(),
                    name: workflow.name.clone(),
                    definition: workflow.clone(),
                    created_at: created.parse().unwrap_or(now),
                    updated_at: updated.parse().unwrap_or(now),
                });
            }
        }
        if !kept && existing.is_some() && change.reason == VersionReason::Once {
            return Err(DbError::Io(crate::once::KEPT.into()));
        }
        if !kept {
            workflow_history::keep(tx, workflow, change, now)?;
        }
        let created_at = existing.map(|r| r.0).unwrap_or_else(|| now.to_rfc3339());
        tx.execute(
            "INSERT INTO workflows (id, name, definition, created_at, updated_at, remote_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6)
             ON CONFLICT(id) DO UPDATE SET name = excluded.name, definition = excluded.definition, updated_at = excluded.updated_at, remote_at = excluded.remote_at",
            params![
                workflow.id,
                workflow.name,
                definition,
                created_at,
                now.to_rfc3339(),
                change.remote.then(|| now.to_rfc3339())
            ],
        )?;
        Ok(StoredWorkflow {
            id: workflow.id.clone(),
            name: workflow.name.clone(),
            definition: workflow.clone(),
            created_at: created_at.parse().unwrap_or(now),
            updated_at: now,
        })
    }

    pub fn get_workflow(&self, id: &str) -> DbResult<Option<StoredWorkflow>> {
        let conn = self
            .conn
            .lock()
            .map_err(|_| DbError::Io("Database lock is poisoned.".to_string()))?;
        let row: Option<(String, String, String, String, String)> = conn
            .query_row(
                "SELECT id, name, definition, created_at, updated_at FROM workflows WHERE id = ?1 AND file_path IS NULL",
                params![id],
                |row| {
                    Ok((
                        row.get(0)?,
                        row.get(1)?,
                        row.get(2)?,
                        row.get(3)?,
                        row.get(4)?,
                    ))
                },
            )
            .optional()?;
        row.map(
            |(id, name, definition, created_at, updated_at)| -> DbResult<StoredWorkflow> {
                Ok(StoredWorkflow {
                    id,
                    name,
                    definition: Workflow::from_json(&definition)?,
                    created_at: created_at.parse().unwrap_or_else(|_| Utc::now()),
                    updated_at: updated_at.parse().unwrap_or_else(|_| Utc::now()),
                })
            },
        )
        .transpose()
    }

    /// The first start adds a sample. It does not come back to a person who
    /// deleted it.
    pub fn add_first_sample(&self) -> DbResult<()> {
        if self.get_setting(SAMPLE_ADDED)?.is_some() {
            return Ok(());
        }
        if self.list_workflows()?.is_empty() {
            self.upsert_workflow(&crate::workflow::sample_workflow())?;
        }
        self.sample_was_added()
    }

    pub(crate) fn sample_was_added(&self) -> DbResult<()> {
        self.set_setting(SAMPLE_ADDED, "1")
    }

    pub fn list_workflows(&self) -> DbResult<Vec<StoredWorkflow>> {
        let conn = self
            .conn
            .lock()
            .map_err(|_| DbError::Io("Database lock is poisoned.".to_string()))?;
        let mut stmt = conn.prepare(
            "SELECT id, name, definition, created_at, updated_at FROM workflows WHERE file_path IS NULL ORDER BY updated_at DESC",
        )?;
        let rows = stmt.query_map([], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, String>(2)?,
                row.get::<_, String>(3)?,
                row.get::<_, String>(4)?,
            ))
        })?;
        let mut out = Vec::new();
        for row in rows {
            let (id, name, definition, created_at, updated_at) = row?;
            // Corrupt definitions must not take down the whole list: skip
            // the row loudly (stderr) so the app stays usable and the damage
            // is visible in logs/diagnostics.
            let definition = match Workflow::from_json(&definition) {
                Ok(definition) => definition,
                Err(e) => {
                    eprintln!("[orchevia] skipping corrupt workflow '{id}': {e}");
                    continue;
                }
            };
            out.push(StoredWorkflow {
                id,
                name,
                definition,
                created_at: created_at.parse().unwrap_or_else(|_| Utc::now()),
                updated_at: updated_at.parse().unwrap_or_else(|_| Utc::now()),
            });
        }
        Ok(out)
    }

    /// Whether no open run needs this workflow; says why when one does. A run
    /// that only prepares a suggestion does not count: it ends first.
    pub fn may_delete_workflow(&self, id: &str) -> DbResult<()> {
        Self::may_delete_workflow_in(&*self.connection()?, id)
    }

    fn may_delete_workflow_in(conn: &Connection, id: &str) -> DbResult<()> {
        let open = "json_extract(runs.execution_json, '$.alongside') IS NULL
                    AND runs.status IN ('running', 'paused')";
        let active: bool = conn.query_row(
            &format!("SELECT EXISTS(SELECT 1 FROM runs WHERE workflow_id = ?1 AND {open})"),
            params![id],
            |row| row.get(0),
        )?;
        if active {
            return Err(DbError::Refused(format!(
                "Workflow '{id}' has running or paused runs; cancel them before deleting."
            )));
        }
        let needed: Option<String> = conn
            .query_row(
                &format!(
                    "SELECT COALESCE(json_extract(runs.workflow_definition, '$.name'), runs.workflow_id)
                     FROM runs, json_each(runs.nested_definitions) AS entry
                     WHERE {open} AND entry.key = ?1 LIMIT 1"
                ),
                params![id],
                |row| row.get(0),
            )
            .optional()?;
        if let Some(name) = needed {
            return Err(DbError::Refused(format!(
                "A run of '{name}' still needs this workflow. Let it finish or cancel it before deleting."
            )));
        }
        Ok(())
    }

    pub fn delete_workflow(&self, id: &str) -> DbResult<bool> {
        Ok(self.delete_workflows(&[id], |_| Ok(()))?.any)
    }

    /// Delete all of these with what belongs to them, and change what `also`
    /// changes: everything, or nothing at all when an open run still needs one
    /// or when a part of it fails.
    pub(crate) fn delete_workflows(
        &self,
        ids: &[&str],
        also: impl FnOnce(&rusqlite::Transaction<'_>) -> DbResult<()>,
    ) -> DbResult<Deleted> {
        let mut watchers = self.list_watchers()?;
        watchers.retain(|watcher| ids.contains(&watcher.workflow_id.as_str()));
        let mut conn = self.connection()?;
        let tx = conn.transaction()?;
        let mut done = Deleted::default();
        for id in ids {
            Self::may_delete_workflow_in(&tx, id)?;
            // After that, only suggestions are open.
            let mut open = tx.prepare(
                "SELECT id FROM runs WHERE status IN ('running', 'paused') AND (workflow_id = ?1
                   OR EXISTS (SELECT 1 FROM json_each(nested_definitions) WHERE key = ?1))",
            )?;
            for run in open.query_map([id], |row| row.get(0))? {
                done.suggestions.push(run?);
            }
        }
        also(&tx)?;
        crate::lookout::keep_memory(&tx, &watchers);
        let mut compared = 0;
        for id in ids {
            compared += tx.execute("DELETE FROM alongside WHERE workflow_id = ?1", [id])?;
            done.any |= Self::delete_workflow_in(&tx, id)?;
        }
        tx.commit()?;
        if compared > 0 {
            // Nothing that was compared stays readable in the file. When someone
            // else reads now, the next checkpoint does it.
            let _ = conn.query_row("PRAGMA wal_checkpoint(TRUNCATE)", [], |_| Ok(()));
        }
        Ok(done)
    }

    fn delete_workflow_in(tx: &Connection, id: &str) -> DbResult<bool> {
        crate::budget::remember_deleted(tx, &crate::budget::Leaving::Workflow(id), Utc::now())?;
        let changed = tx.execute("DELETE FROM workflows WHERE id = ?1", params![id])?;
        if changed > 0 {
            // Its schedules and watchers can only fail from now on (v0.5.0),
            // and what its watchers remember is of no use.
            tx.execute(
                "DELETE FROM settings WHERE key LIKE 'watcher.%' AND EXISTS (
                    SELECT 1 FROM watchers
                    WHERE CASE WHEN json_valid(definition) THEN json_extract(definition, '$.workflowId') END = ?1
                    AND substr(settings.key, 1, length(watchers.id) + 9) = 'watcher.' || watchers.id || '.')",
                params![id],
            )?;
            for table in ["schedules", "watchers"] {
                tx.execute(
                    &format!(
                        "DELETE FROM {table} WHERE CASE WHEN json_valid(definition) THEN json_extract(definition, '$.workflowId') END = ?1"
                    ),
                    params![id],
                )?;
            }
        }
        Ok(changed > 0)
    }

    // -- Only new items (v1.2.0) --------------------------------------------

    /// What earlier runs of a step let through, as [`seen_key`]s. A run that
    /// failed or was cancelled did not finish its work, so its items count as
    /// new again. The run itself does not count: a step that runs again after
    /// a correction gives the same items.
    pub fn seen_items(
        &self,
        workflow_id: &str,
        node_id: &str,
        run_id: &str,
    ) -> DbResult<std::collections::HashSet<String>> {
        self.seen_items_until(workflow_id, node_id, run_id, None)
    }

    /// [`Self::seen_items`] of the runs that started before `until`.
    pub(crate) fn seen_items_until(
        &self,
        workflow_id: &str,
        node_id: &str,
        run_id: &str,
        until: Option<DateTime<Utc>>,
    ) -> DbResult<std::collections::HashSet<String>> {
        let conn = self.connection()?;
        let mut stmt = conn.prepare(
            "SELECT DISTINCT item FROM seen_items
             LEFT JOIN runs ON runs.id = seen_items.run_id
             WHERE seen_items.workflow_id = ?1 AND node_id = ?2 AND run_id <> ?3
             AND COALESCE(runs.status, '') NOT IN ('failed', 'cancelled')
             AND (?4 IS NULL OR runs.started_at IS NULL OR runs.started_at < ?4)",
        )?;
        let until = until.map(|time| time.to_rfc3339());
        let rows = stmt.query_map(params![workflow_id, node_id, run_id, until], |row| {
            row.get(0)
        })?;
        Ok(rows.collect::<Result<_, _>>()?)
    }

    /// Keep the new items of a run for it. `false` when another run took one
    /// of them since this run looked: nothing is kept then.
    pub fn claim_items(
        &self,
        workflow_id: &str,
        node_id: &str,
        run_id: &str,
        items: &[String],
    ) -> DbResult<bool> {
        let mut conn = self.connection()?;
        let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
        for item in items {
            let key = seen_key(item);
            let taken: bool = tx
                .prepare_cached(
                    "SELECT EXISTS(SELECT 1 FROM seen_items
                     LEFT JOIN runs ON runs.id = seen_items.run_id
                     WHERE seen_items.workflow_id = ?1 AND node_id = ?2 AND item = ?3
                     AND run_id <> ?4
                     AND COALESCE(runs.status, '') NOT IN ('failed', 'cancelled'))",
                )?
                .query_row(params![workflow_id, node_id, key, run_id], |row| row.get(0))?;
            if taken {
                return Ok(false);
            }
            tx.prepare_cached(
                "INSERT OR IGNORE INTO seen_items (workflow_id, node_id, item, run_id) VALUES (?1, ?2, ?3, ?4)",
            )?
            .execute(params![workflow_id, node_id, key, run_id])?;
        }
        // The oldest go first. Failed runs have a limit of their own, and the
        // items of runs that are not over stay: a run that fails later must
        // not have pushed out what was handled before it.
        for over in ["('', 'succeeded')", "('failed', 'cancelled')"] {
            tx.execute(
                &format!(
                    "DELETE FROM seen_items WHERE rowid IN (
                       SELECT seen_items.rowid FROM seen_items
                       LEFT JOIN runs ON runs.id = seen_items.run_id
                       WHERE seen_items.workflow_id = ?1 AND node_id = ?2 AND run_id <> ?3
                       AND COALESCE(runs.status, '') IN {over}
                       ORDER BY seen_items.rowid DESC LIMIT -1 OFFSET ?4)"
                ),
                params![workflow_id, node_id, run_id, MAX_SEEN_ITEMS as i64],
            )?;
        }
        tx.commit()?;
        Ok(true)
    }

    /// A recovered run that keeps a step's result keeps its `count` items too,
    /// so they do not count as new once more after it succeeds. `false` when
    /// another run handled one of them since, or when they are forgotten.
    pub fn carry_items(
        &self,
        workflow_id: &str,
        node_id: &str,
        from: &str,
        to: &str,
        count: usize,
    ) -> DbResult<bool> {
        let mut conn = self.connection()?;
        let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let taken: bool = tx.query_row(
            "SELECT EXISTS(SELECT 1 FROM seen_items AS mine
             JOIN seen_items AS other USING (workflow_id, node_id, item)
             LEFT JOIN runs ON runs.id = other.run_id
             WHERE mine.workflow_id = ?1 AND mine.node_id = ?2 AND mine.run_id = ?3
             AND other.run_id NOT IN (?3, ?4)
             AND COALESCE(runs.status, '') NOT IN ('failed', 'cancelled'))",
            params![workflow_id, node_id, from, to],
            |row| row.get(0),
        )?;
        if taken {
            return Ok(false);
        }
        let known: i64 = tx.query_row(
            "SELECT COUNT(*) FROM seen_items
             WHERE workflow_id = ?1 AND node_id = ?2 AND run_id = ?3",
            params![workflow_id, node_id, from],
            |row| row.get(0),
        )?;
        if known < count as i64 {
            return Ok(false);
        }
        tx.execute(
            "INSERT OR IGNORE INTO seen_items (workflow_id, node_id, item, run_id)
             SELECT workflow_id, node_id, item, ?4 FROM seen_items
             WHERE workflow_id = ?1 AND node_id = ?2 AND run_id = ?3",
            params![workflow_id, node_id, from, to],
        )?;
        tx.commit()?;
        Ok(true)
    }

    /// Let every item of a step count as new again. Returns how many it knew.
    pub fn forget_items(&self, workflow_id: &str, node_id: &str) -> DbResult<usize> {
        let changed = self.connection()?.execute(
            "DELETE FROM seen_items WHERE workflow_id = ?1 AND node_id = ?2",
            params![workflow_id, node_id],
        )?;
        Ok(changed)
    }

    /// How many times a step of a run succeeded.
    pub fn successes(&self, run_id: &str, node_id: &str) -> DbResult<u32> {
        let count = self.connection()?.query_row(
            "SELECT COUNT(*) FROM node_results
             WHERE run_id = ?1 AND node_id = ?2 AND status = 'succeeded'",
            params![run_id, node_id],
            |row| row.get(0),
        )?;
        Ok(count)
    }

    // -- Runs ---------------------------------------------------------------

    pub fn create_run(
        &self,
        id: &str,
        workflow_id: &str,
        inputs: &std::collections::HashMap<String, String>,
    ) -> DbResult<StoredRun> {
        let workflow = self
            .get_workflow(workflow_id)?
            .ok_or_else(|| DbError::NotFound(workflow_id.to_string()))?;
        self.create_run_with_workflow(id, &workflow.definition, inputs)
    }

    pub fn create_run_with_workflow(
        &self,
        id: &str,
        workflow: &Workflow,
        inputs: &std::collections::HashMap<String, String>,
    ) -> DbResult<StoredRun> {
        self.create_run_with_execution(id, workflow, inputs, &RunExecution::default())
    }

    pub fn create_run_with_execution(
        &self,
        id: &str,
        workflow: &Workflow,
        inputs: &std::collections::HashMap<String, String>,
        execution: &RunExecution,
    ) -> DbResult<StoredRun> {
        self.create_run_with_nested(id, workflow, inputs, execution, &crate::nested::Tree::new())
    }

    /// A workflow as a run keeps it: a step whose AI is an agent of another
    /// system says that it changes things there. So it gets a line under "Sent
    /// and changed", and is never repeated without a decision.
    pub(crate) fn as_kept<'a>(
        &self,
        workflow: &'a Workflow,
    ) -> DbResult<std::borrow::Cow<'a, Workflow>> {
        let mut kept = std::borrow::Cow::Borrowed(workflow);
        for (at, node) in workflow.nodes.iter().enumerate() {
            let id = (node.kind == crate::workflow::NodeKind::Agent)
                .then_some(node.config.agent_profile_id.as_deref())
                .flatten();
            let Some(profile) = id.map(|id| self.get_agent_profile(id)).transpose()? else {
                continue;
            };
            let connection = profile.and_then(|profile| profile.connection);
            if connection.is_some_and(|one| one.may_act()) {
                kept.to_mut().nodes[at].config.publishes = Some(true);
            }
        }
        Ok(kept)
    }

    pub(crate) fn tree_as_kept(&self, tree: &crate::nested::Tree) -> DbResult<crate::nested::Tree> {
        tree.iter()
            .map(|(id, one)| Ok((id.clone(), self.as_kept(one)?.into_owned())))
            .collect()
    }

    /// A run keeps the language that the app speaks when it starts. One that a
    /// step of another run starts takes the one of that run.
    fn with_language(&self, execution: &RunExecution) -> DbResult<RunExecution> {
        let mut execution = execution.clone();
        if execution.language.is_none() {
            let above = match &execution.nested {
                Some(origin) => self.get_run(&origin.parent_run_id)?,
                None => None,
            };
            let above = above.and_then(|run| run.execution.language);
            let now = || crate::language::Language::of(self).code().into();
            execution.language = Some(above.unwrap_or_else(now));
        }
        Ok(execution)
    }

    /// [`Self::create_run_with_execution`] with the workflows below it, and
    /// linked to the step that starts it when `execution.nested` names one.
    pub(crate) fn create_run_with_nested(
        &self,
        id: &str,
        workflow: &Workflow,
        inputs: &std::collections::HashMap<String, String>,
        execution: &RunExecution,
        nested: &crate::nested::Tree,
    ) -> DbResult<StoredRun> {
        let execution = &self.with_language(execution)?;
        if execution.alongside.is_some() && !execution.options.rehearsal {
            return Err(DbError::Refused(crate::alongside::ONLY_DRAFTS.into()));
        }
        let workflow_id = &workflow.id;
        let below = match nested.is_empty() {
            true => None,
            false => Some(serde_json::to_string(&self.tree_as_kept(nested)?)?),
        };
        let origin = execution.nested.as_ref();
        let now = Utc::now();
        let inputs_json = serde_json::to_string(inputs)?;
        let execution_json = serde_json::to_string(execution)?;
        let definition = serde_json::to_string(self.as_kept(workflow)?.as_ref())?;
        let mut conn = self.connection()?;
        let tx = conn.transaction()?;
        if let Some(by) = execution.started_by.as_ref().filter(|_| origin.is_none()) {
            crate::other_ais::bind(&tx, workflow_id, id, by)?;
        }
        if let (Some(event), Some(watcher)) = (&execution.event, inputs.get("automationId")) {
            let found: Option<String> = (tx.query_row(
                "SELECT definition FROM watchers WHERE id = ?1",
                params![watcher],
                |row| row.get(0),
            ))
            .optional()?;
            let watcher = found.map(|raw| serde_json::from_str(&raw)).transpose()?;
            if !watcher.is_some_and(|one| crate::scheduler::still_wanted(&one, workflow_id, event))
            {
                return Err(DbError::Refused(crate::scheduler::WATCHER_CHANGED.into()));
            }
        }
        tx.execute(
            "INSERT INTO runs (id, workflow_id, status, started_at, inputs, workflow_definition, execution_json, nested_definitions, parent_run_id, parent_result_id, item_index, owner, trial_id) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13)",
            params![
                id,
                workflow_id,
                RunStatus::Running.as_str(),
                now.to_rfc3339(),
                inputs_json,
                definition,
                execution_json,
                below,
                origin.map(|origin| &origin.parent_run_id),
                origin.map(|origin| origin.result_id),
                origin.map(|origin| origin.index),
                self.owner(),
                // Neither kind is a run that the person started.
                (execution.trial.as_ref().map(|trial| &trial.trial_id))
                    .or(execution.alongside.as_ref().map(|one| &one.observation_id))
            ],
        )?;
        tx.commit()?;
        Ok(StoredRun {
            execution: execution.clone(),
            id: id.to_string(),
            workflow_id: workflow_id.to_string(),
            status: RunStatus::Running,
            started_at: now,
            finished_at: None,
            inputs: inputs.clone(),
            not_ready: None,
        })
    }

    /// New runs use their immutable snapshot. Pre-snapshot runs fall back to
    /// the saved workflow because their original definition is unavailable.
    pub fn get_run_workflow(&self, id: &str) -> DbResult<Option<Workflow>> {
        let conn = self
            .conn
            .lock()
            .map_err(|_| DbError::Io("Database lock is poisoned.".to_string()))?;
        let definition: Option<String> = conn.query_row(
            "SELECT COALESCE(r.workflow_definition, w.definition) FROM runs r JOIN workflows w ON w.id = r.workflow_id WHERE r.id = ?1",
            params![id],
            |row| row.get(0),
        ).optional()?;
        definition
            .map(|json| Workflow::from_json(&json).map_err(DbError::from))
            .transpose()
    }

    /// Recovery may only use the immutable definition captured when the run started.
    pub fn get_run_snapshot(&self, id: &str) -> DbResult<Option<Workflow>> {
        let conn = self
            .conn
            .lock()
            .map_err(|_| DbError::Io("Database lock is poisoned.".into()))?;
        let definition: Option<String> = conn
            .query_row(
                "SELECT workflow_definition FROM runs WHERE id=?1",
                params![id],
                |row| row.get(0),
            )
            .optional()?
            .flatten();
        definition
            .map(|json| Workflow::from_json(&json).map_err(DbError::from))
            .transpose()
    }

    pub fn finish_run(&self, id: &str, status: RunStatus) -> DbResult<()> {
        let conn = self
            .conn
            .lock()
            .map_err(|_| DbError::Io("Database lock is poisoned.".to_string()))?;
        conn.execute(
            "UPDATE runs SET status = ?1, finished_at = ?2 WHERE id = ?3",
            params![status.as_str(), Utc::now().to_rfc3339(), id],
        )?;
        Ok(())
    }

    /// Record what happened to a run's worktree; the rest of its execution
    /// state stays as it is.
    pub(crate) fn set_run_worktree(
        &self,
        id: &str,
        worktree: &crate::worktree::RunWorktree,
    ) -> DbResult<()> {
        self.connection()?.execute(
            "UPDATE runs SET execution_json = json_set(execution_json, '$.worktree', json(?1)) WHERE id = ?2",
            params![serde_json::to_string(worktree)?, id],
        )?;
        Ok(())
    }

    /// Every run that asked for a worktree, with its status.
    pub(crate) fn runs_with_worktree(
        &self,
    ) -> DbResult<Vec<(String, RunStatus, crate::worktree::RunWorktree)>> {
        let conn = self.connection()?;
        let mut stmt = conn.prepare(
            "SELECT id, status, json_extract(execution_json, '$.worktree') FROM runs \
             WHERE execution_json LIKE '%\"worktree\"%' \
             AND json_extract(execution_json, '$.worktree') IS NOT NULL",
        )?;
        let mut rows = stmt.query([])?;
        let mut out = Vec::new();
        while let Some(row) = rows.next()? {
            // A record another version wrote differently is not ours to touch.
            if let Ok(worktree) = serde_json::from_str(&row.get::<_, String>(2)?) {
                out.push((
                    row.get(0)?,
                    RunStatus::parse_status(&row.get::<_, String>(1)?),
                    worktree,
                ));
            }
        }
        Ok(out)
    }

    /// Identify the exact approval without reading or exporting any step output.
    pub fn pending_approval_id(&self, id: &str) -> DbResult<Option<i64>> {
        self.connection()?.query_row("SELECT n.id FROM node_results n JOIN runs r ON r.id=n.run_id WHERE n.run_id=?1 AND n.status='paused' AND r.status='paused' AND json_extract(r.execution_json,'$.spendPause') IS NULL AND json_extract(r.execution_json,'$.usagePause') IS NULL AND json_extract(r.execution_json,'$.feedback.pause') IS NULL AND json_extract(r.execution_json,'$.questionsPause') IS NULL AND json_extract(r.execution_json,'$.childPause') IS NULL ORDER BY n.id DESC LIMIT 1",[id],|r|r.get(0)).optional().map_err(DbError::from)
    }

    /// Whether the approval that a run waits for shows exact words.
    pub fn waits_for_exact(&self, run_id: &str) -> DbResult<bool> {
        let Some(id) = self.pending_approval_id(run_id)? else {
            return Ok(false);
        };
        Ok(self.connection()?.query_row(
            "SELECT json_type(structured_json, '$.exact') IS NOT NULL
             FROM node_results WHERE id = ?1",
            [id],
            |row| row.get(0),
        )?)
    }

    /// Claim a paused run and record its decision in one transaction. A second
    /// request cannot resume the same gate or alter a terminal run.
    pub fn decide_paused_run(
        &self,
        id: &str,
        approved: bool,
        note: &str,
        expected_approval_id: Option<i64>,
    ) -> DbResult<bool> {
        self.decide_exactly(id, approved, note, expected_approval_id, None)
    }

    /// The same, with what the person saw and changed when the approval shows
    /// the exact words (`exact.rs`).
    pub fn decide_exactly(
        &self,
        id: &str,
        approved: bool,
        note: &str,
        expected_approval_id: Option<i64>,
        reviewed: Option<&crate::exact::Reviewed>,
    ) -> DbResult<bool> {
        if self.get_run(id)?.is_some_and(|r| {
            r.execution.spend_pause.is_some()
                || r.execution.usage_pause.is_some()
                || r.execution.feedback.pause.is_some()
                || r.execution.questions_pause.is_some()
                || r.execution.child_pause.is_some()
        }) {
            return Ok(false);
        }
        let now = Utc::now().to_rfc3339();
        let mut conn = self
            .conn
            .lock()
            .map_err(|_| DbError::Io("Database lock is poisoned.".to_string()))?;
        let tx = conn.transaction()?;
        let changed = tx.execute(
            "UPDATE runs SET status = ?1, finished_at = ?2, owner = ?4, cancel_requested = 0 WHERE id = ?3 AND status = 'paused' AND json_extract(execution_json, '$.spendPause') IS NULL AND json_extract(execution_json, '$.usagePause') IS NULL AND json_extract(execution_json, '$.feedback.pause') IS NULL AND json_extract(execution_json, '$.questionsPause') IS NULL AND json_extract(execution_json, '$.childPause') IS NULL",
            params![
                if approved { "running" } else { "failed" },
                if approved { None } else { Some(&now) },
                id,
                self.owner()
            ],
        )?;
        if changed == 0 {
            return Ok(false);
        }
        let paused: Option<(i64, String, String)> = tx.query_row(
            "SELECT id, node_id, structured_json FROM node_results WHERE run_id = ?1 AND status = 'paused' ORDER BY id DESC LIMIT 1",
            params![id],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
        ).optional()?;
        let Some((approval_id, node_id, question)) = paused else {
            return Ok(false);
        };
        if expected_approval_id.is_some_and(|expected| expected != approval_id) {
            return Ok(false);
        }
        // What the yes stands for goes on with it (`standing.rs`).
        let mut about = serde_json::json!({});
        if let Some(asked) = crate::standing::asked_in(&question) {
            about["asked"] = serde_json::json!(asked);
        }
        if let Some(exact) = crate::exact::exact_in(&question) {
            let exact = if approved {
                let kept = |check: &crate::fact_check::TextCheck| {
                    crate::fact_check::kept_in(&tx, id, &check.node_id, &check.evidence)
                        .ok()
                        .flatten()
                };
                crate::exact::decide(exact, reviewed, Utc::now(), &kept)
                    .map_err(DbError::Refused)?
            } else {
                exact
            };
            about["exact"] = serde_json::json!(exact);
        }
        let about = about.to_string();
        tx.execute(
            "INSERT INTO node_results (run_id, node_id, status, exit_code, stdout, stderr, error, started_at, finished_at, attempt, duration_ms, structured_json)
             VALUES (?1, ?2, ?3, ?4, ?5, '', ?6, ?7, ?7, 1, 0, ?8)",
            params![id, node_id, if approved { "approved" } else { "rejected" }, if approved { Some(0) } else { None }, note, if approved { None } else { Some("Rejected by user.") }, now, about],
        )?;
        decided_from::note(&tx, id, What::Result, tx.last_insert_rowid());
        if !approved {
            Self::close_feedback_in(
                &tx,
                id,
                "The approval was rejected before this feedback was handled. Go on with the run to handle it there.",
                &now,
            )?;
        }
        tx.commit()?;
        Ok(true)
    }

    pub fn cancel_paused_run(&self, id: &str) -> DbResult<bool> {
        let mut conn = self
            .conn
            .lock()
            .map_err(|_| DbError::Io("Database lock is poisoned.".to_string()))?;
        let tx = conn.transaction()?;
        let now = Utc::now().to_rfc3339();
        let cancelled = tx.execute(
            "UPDATE runs SET status = 'cancelled', finished_at = ?1 WHERE id = ?2 AND status = 'paused'",
            params![now, id],
        )? > 0;
        if cancelled {
            Self::close_feedback_in(
                &tx,
                id,
                "The run was cancelled before this feedback was handled.",
                &now,
            )?;
        }
        tx.commit()?;
        Ok(cancelled)
    }

    /// Open feedback of a run that ends without handling it.
    fn close_feedback_in(
        conn: &Connection,
        run_id: &str,
        reason: &str,
        now: &str,
    ) -> rusqlite::Result<usize> {
        conn.execute(
            "UPDATE run_feedback SET status = ?1, decision = ?2, updated_at = ?3 \
             WHERE run_id = ?4 AND status IN (?5, ?6, ?7)",
            params![
                feedback::NOT_PROCESSED,
                reason,
                now,
                run_id,
                feedback::PENDING,
                feedback::CHECKING,
                feedback::CORRECTING
            ],
        )
    }

    /// The newest runs, without those a step of another run started: they
    /// show in that run.
    pub fn list_runs(&self, limit: i64) -> DbResult<Vec<StoredRun>> {
        self.list_run_rows(limit, OWN_RUNS, None)
    }

    #[cfg(test)]
    pub(crate) fn list_all_runs(&self) -> DbResult<Vec<StoredRun>> {
        self.list_run_rows(i64::MAX, "1", None)
    }

    /// Every stored run, newest first, for the usage report, which must never
    /// be built from a capped recent list. Only what it needs, so a run that
    /// another version wrote in its own way counts too: its steps were paid.
    pub(crate) fn list_runs_for_usage(&self) -> DbResult<Vec<UsageRun>> {
        let conn = self.connection()?;
        let mut stmt = conn.prepare(
            "SELECT id, workflow_id, started_at,
                    CASE WHEN json_valid(execution_json)
                         THEN COALESCE(json_extract(execution_json, '$.options.dryRun') = 1, 0)
                         ELSE 0 END
             FROM runs ORDER BY started_at DESC",
        )?;
        let rows = stmt.query_map([], |row| {
            let started_at: String = row.get(2)?;
            Ok(UsageRun {
                id: row.get(0)?,
                workflow_id: row.get(1)?,
                started_at: started_at.parse().unwrap_or_else(|_| Utc::now()),
                dry_run: row.get(3)?,
            })
        })?;
        Ok(rows.collect::<Result<_, _>>()?)
    }

    /// Status and times of every run started at or after `since`, newest
    /// first. Only run metadata, so Home can count a whole window
    /// (never the capped recent list) cheaply. A run with the runs its steps
    /// started counts once.
    pub fn list_run_stamps(&self, since: DateTime<Utc>) -> DbResult<Vec<RunStamp>> {
        let conn = self
            .conn
            .lock()
            .map_err(|_| DbError::Io("Database lock is poisoned.".to_string()))?;
        let mut stmt = conn.prepare(
            "SELECT status, started_at, finished_at, workflow_id,
                        CASE WHEN json_valid(execution_json) THEN
                          CASE
                            WHEN json_type(execution_json, '$.options.dryRun') = 'true'
                              OR json_type(execution_json, '$.options.rehearsal') = 'true' THEN 1
                            WHEN json_type(execution_json, '$.options.dryRun') = 'false'
                              AND COALESCE(json_type(execution_json, '$.options.rehearsal'), 'false') = 'false' THEN 0
                          END
                        END, id, execution_json
                      FROM runs WHERE parent_run_id IS NULL AND trial_id IS NULL ORDER BY started_at DESC",
        )?;
        let mut rows = stmt.query([])?;
        let mut out = Vec::new();
        while let Some(row) = rows.next()? {
            let started_at: String = row.get(1)?;
            // An unreadable start belongs to no window; skip it rather than
            // guess, and keep scanning (no early stop on text order).
            let Ok(started_at) = started_at.parse::<DateTime<Utc>>() else {
                continue;
            };
            if started_at < since {
                continue;
            }
            let status: String = row.get(0)?;
            let practice: Option<bool> = row.get(4)?;
            let outcome = RunStatus::parse_status(&status);
            let unreadable = practice.is_none() || outcome.as_str() != status;
            // A newer version can have written options get_run cannot open.
            // Only inspect the full execution for a possible failure link.
            let link = outcome == RunStatus::Failed
                && !unreadable
                && practice == Some(false)
                && row
                    .get_ref(6)?
                    .as_str()
                    .is_ok_and(|s| serde_json::from_str::<RunExecution>(s).is_ok());
            out.push(RunStamp {
                failed_run_id: if link { Some(row.get(5)?) } else { None },
                unreadable,
                workflow_id: row.get(3)?,
                status: outcome,
                started_at,
                finished_at: row
                    .get::<_, Option<String>>(2)?
                    .and_then(|s| s.parse().ok()),
                practice: practice.unwrap_or_default(),
            });
        }
        out.sort_by_key(|stamp| std::cmp::Reverse(stamp.started_at));
        Ok(out)
    }

    /// Runs that match a filter, newest first, however old they are. Runs a
    /// step of another run started are found by a filter only.
    pub fn search_runs(&self, filter: &RunFilter) -> DbResult<Vec<StoredRun>> {
        let limit = filter.limit.clamp(1, MAX_FOUND_RUNS);
        let text = filter.text.to_lowercase();
        let words: Vec<&str> = text.split_whitespace().collect();
        let conn = self.connection()?;
        // SQLite's LIKE ignores case for ASCII only, so text is compared here.
        let mut stmt = conn.prepare(&format!(
            "SELECT runs.id, runs.workflow_id, runs.status, runs.started_at, runs.finished_at, runs.inputs,
                    runs.execution_json, w.name,
                    CASE WHEN ?4 AND json_valid(runs.workflow_definition)
                         THEN json_extract(runs.workflow_definition, '$.name') END,
                    {NOT_READY}
             FROM runs LEFT JOIN workflows w ON w.id = runs.workflow_id
             WHERE runs.trial_id IS NULL AND (?1 = '' OR runs.workflow_id = ?1)
               AND (?2 = '' OR runs.status = ?2
                    OR (?2 = 'active' AND runs.status IN ('pending', 'running', 'paused')))
               AND (runs.parent_run_id IS NULL OR ?4 OR ?1 != '' OR ?2 != '')
             ORDER BY runs.started_at DESC, runs.rowid DESC LIMIT ?3",
        ))?;
        let searching = !words.is_empty();
        let mut rows = stmt.query(params![
            filter.workflow_id,
            filter.status,
            if searching { -1 } else { limit },
            searching
        ])?;
        let mut out = Vec::new();
        while let Some(row) = rows.next()? {
            let id: String = row.get(0)?;
            let inputs: std::collections::HashMap<String, String> = row
                .get::<_, Option<String>>(5)?
                .and_then(|s| serde_json::from_str(&s).ok())
                .unwrap_or_default();
            if searching {
                // A run is found by the name it had and by its current one.
                let names = [
                    row.get::<_, Option<String>>(7)?,
                    row.get::<_, Option<String>>(8)?,
                ];
                let known = names
                    .iter()
                    .flatten()
                    .chain(inputs.values())
                    .chain([&id])
                    .map(|part| part.to_lowercase())
                    .collect::<Vec<_>>();
                if !words
                    .iter()
                    .all(|word| known.iter().any(|part| part.contains(word)))
                {
                    continue;
                }
            }
            let status: String = row.get(2)?;
            let Some(mut execution) = readable(&id, &status, &row.get::<_, String>(6)?) else {
                continue;
            };
            if let Some(memory) = execution.memory.as_mut() {
                memory.text.clear();
            }
            out.push(StoredRun {
                execution,
                id,
                workflow_id: row.get(1)?,
                status: RunStatus::parse_status(&status),
                started_at: row
                    .get::<_, String>(3)?
                    .parse()
                    .unwrap_or_else(|_| Utc::now()),
                finished_at: row
                    .get::<_, Option<String>>(4)?
                    .and_then(|s| s.parse().ok()),
                inputs,
                not_ready: not_ready(row.get(9)?),
            });
            if out.len() as i64 == limit {
                break;
            }
        }
        Ok(out)
    }

    pub fn list_active_runs(&self) -> DbResult<Vec<StoredRun>> {
        self.list_run_rows(i64::MAX, "status IN ('pending', 'running', 'paused')", None)
    }

    /// Poll only watched workflows. A long run's final update must survive
    /// newer starts, including bursts of unrelated local work. Keep active
    /// runs first and the same bounded window of recent history.
    pub(crate) fn workspace_run_stamps(
        &self,
        workflows: &[&str],
    ) -> DbResult<Vec<(String, RunStamp)>> {
        let conn = self.connection()?;
        let mut stmt = conn.prepare(
            "WITH watched AS (SELECT value FROM json_each(?1))
             SELECT id, workflow_id, status, started_at, finished_at
             FROM runs WHERE workflow_id IN watched AND trial_id IS NULL
               AND status IN ('running', 'paused', 'succeeded', 'failed', 'cancelled')
             ORDER BY status IN ('running', 'paused') DESC,
                      COALESCE(finished_at, started_at) DESC, rowid DESC
             LIMIT 32 + (SELECT COUNT(*) FROM runs WHERE workflow_id IN watched
                         AND trial_id IS NULL AND status IN ('running', 'paused'))",
        )?;
        let mut rows = stmt.query([serde_json::to_string(workflows)?])?;
        let mut out = Vec::new();
        while let Some(row) = rows.next()? {
            // Never infer that a run started after consent if its time is unreadable.
            let Ok(started_at) = row.get::<_, String>(3)?.parse() else {
                continue;
            };
            let stamp = RunStamp {
                failed_run_id: None,
                unreadable: false,
                workflow_id: row.get(1)?,
                practice: false,
                status: RunStatus::parse_status(&row.get::<_, String>(2)?),
                started_at,
                finished_at: row
                    .get::<_, Option<String>>(4)?
                    .and_then(|s| s.parse().ok()),
            };
            out.push((row.get(0)?, stamp));
        }
        Ok(out)
    }

    /// The workspace needs only the latest step states, never captured streams.
    pub(crate) fn workspace_step_stamps(&self, run: &str) -> DbResult<Vec<StepStamp>> {
        let conn = self.connection()?;
        let mut stmt = conn.prepare(
            "SELECT node_id, status, duration_ms, started_at
             FROM node_results WHERE run_id=?1 ORDER BY id DESC LIMIT 64",
        )?;
        let rows = stmt.query_map([run], |r| {
            let duration = r.get::<_, Option<i64>>(2)?.unwrap_or(0).max(0) as u64;
            Ok(StepStamp {
                node_id: r.get(0)?,
                status: r.get(1)?,
                duration,
                start: r.get::<_, String>(3)?.parse().ok(),
            })
        })?;
        Ok(rows.collect::<Result<Vec<_>, _>>()?)
    }

    /// How the steps of a run are doing, oldest first, without their output.
    pub fn list_step_states(&self, run_id: &str) -> DbResult<Vec<StepState>> {
        let conn = self.connection()?;
        let mut stmt = conn.prepare(
            "SELECT id, node_id, status, exit_code, error, attempt, duration_ms,
                    CASE WHEN json_valid(structured_json)
                         THEN json_type(structured_json, '$.noAnswer.next') IS NOT NULL
                         ELSE 0 END
             FROM node_results WHERE run_id = ?1 ORDER BY id",
        )?;
        let rows = stmt.query_map([run_id], |row| {
            Ok(StepState {
                id: row.get(0)?,
                node_id: row.get(1)?,
                status: row.get(2)?,
                exit_code: row.get(3)?,
                error: row.get(4)?,
                attempt: row.get(5)?,
                duration_ms: row.get::<_, i64>(6)?.max(0) as u64,
                handed_over: row.get(7)?,
            })
        })?;
        Ok(rows.collect::<Result<_, _>>()?)
    }

    /// Only successful reports advance the cursor. A cancelled or failed
    /// summary must leave its evidence available to the next check.
    pub(crate) fn motif_checkpoint(
        &self,
        workflow: &str,
        node: &str,
        scope: &str,
    ) -> DbResult<Option<String>> {
        let conn = self
            .conn
            .lock()
            .map_err(|_| DbError::Io("Database lock is poisoned.".into()))?;
        Ok(conn.query_row(
            "SELECT json_extract(n.structured_json, '$.motifKeys')
             FROM runs r JOIN node_results n ON r.id=n.run_id
             WHERE r.workflow_id=?1 AND n.node_id=?2 AND r.status='succeeded' AND n.status='succeeded'
             AND CASE WHEN json_valid(n.structured_json) THEN json_extract(n.structured_json,'$.motifScope') END = ?3
             ORDER BY n.id DESC LIMIT 1",
            params![workflow,node,scope],|r|r.get(0)).optional()?)
    }

    /// Read only bounded run metadata, never prompts, inputs, outputs or memory.
    pub(crate) fn motif_history(&self, workflow: &str) -> DbResult<Vec<(String, String, String)>> {
        let conn = self
            .conn
            .lock()
            .map_err(|_| DbError::Io("Database lock is poisoned.".into()))?;
        let mut stmt=conn.prepare("SELECT id,status,started_at FROM runs WHERE workflow_id=?1 AND trial_id IS NULL AND finished_at IS NOT NULL ORDER BY started_at DESC LIMIT 21")?;
        let rows = stmt.query_map([workflow], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))?;
        Ok(rows.collect::<Result<Vec<_>, _>>()?)
    }

    pub(crate) fn motif_attempts(&self, workflow: &str, since: DateTime<Utc>) -> DbResult<u32> {
        let conn = self
            .conn
            .lock()
            .map_err(|_| DbError::Io("Database lock is poisoned.".into()))?;
        Ok(conn.query_row(
            "SELECT COUNT(*) FROM node_results n JOIN runs r ON r.id=n.run_id
             WHERE r.workflow_id=?1 AND julianday(n.started_at)>=julianday(?2)
             AND n.status!='skipped' AND coalesce(json_extract(r.execution_json,'$.options.dryRun'),0)=0
             AND (r.trial_id IS NULL OR coalesce(json_extract(n.structured_json,'$.notDispatched'),0)=0)
             AND EXISTS (SELECT 1 FROM json_each(r.workflow_definition,'$.nodes') a
                         WHERE json_extract(a.value,'$.id')=n.node_id AND json_extract(a.value,'$.type')='agent')",
            params![workflow,since.to_rfc3339()],|r|r.get(0))?)
    }

    pub fn list_workflow_runs(&self, workflow_id: &str, limit: i64) -> DbResult<Vec<StoredRun>> {
        self.list_run_rows(limit, "trial_id IS NULL", Some(workflow_id))
    }

    /// The last runs of a workflow that did its real work, newest first:
    /// without rehearsals, trials and suggestions.
    pub(crate) fn list_real_runs(
        &self,
        workflow_id: &str,
        limit: usize,
    ) -> DbResult<Vec<StoredRun>> {
        self.list_run_rows(limit as i64, Self::real_runs(), Some(workflow_id))
    }

    /// Every such run that waits for a person, also when many came after it.
    pub(crate) fn list_waiting_runs(&self, workflow_id: &str) -> DbResult<Vec<StoredRun>> {
        let mut runs = self.list_run_rows(i64::MAX, "status = 'paused'", Some(workflow_id))?;
        runs.retain(|run| !run.execution.options.practice() && run.execution.alongside.is_none());
        Ok(runs)
    }

    fn real_runs() -> &'static str {
        "trial_id IS NULL AND json_extract(execution_json, '$.alongside') IS NULL
         AND COALESCE(json_extract(execution_json, '$.options.dryRun'), 0) = 0
         AND COALESCE(json_extract(execution_json, '$.options.rehearsal'), 0) = 0"
    }

    /// Runs that ended this way at `since` or later, with the time, those that
    /// ended first at the front. Without the runs that steps started.
    pub(crate) fn list_ended_runs(
        &self,
        status: RunStatus,
        since: DateTime<Utc>,
        limit: usize,
    ) -> DbResult<Vec<(String, DateTime<Utc>)>> {
        let conn = self
            .conn
            .lock()
            .map_err(|_| DbError::Io("Database lock is poisoned.".to_string()))?;
        // The times are all written the same way, so their text sorts too.
        let mut stmt = conn.prepare(
            "SELECT id, finished_at FROM runs WHERE parent_run_id IS NULL AND trial_id IS NULL AND status = ?1 AND finished_at >= ?2 ORDER BY finished_at, id LIMIT ?3",
        )?;
        let rows = stmt.query_map(
            params![status.as_str(), since.to_rfc3339(), limit as i64],
            |row| Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?)),
        )?;
        let mut found = Vec::new();
        for row in rows {
            let (id, at) = row?;
            found.push((id, at.parse().unwrap_or(since)));
        }
        Ok(found)
    }

    fn list_run_rows(
        &self,
        limit: i64,
        condition: &'static str,
        workflow_id: Option<&str>,
    ) -> DbResult<Vec<StoredRun>> {
        let conn = self
            .conn
            .lock()
            .map_err(|_| DbError::Io("Database lock is poisoned.".to_string()))?;
        let mut stmt = conn.prepare(&run_rows_sql(condition))?;
        let rows = stmt.query_map(params![limit, workflow_id], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, String>(2)?,
                row.get::<_, String>(3)?,
                row.get::<_, Option<String>>(4)?,
                row.get::<_, Option<String>>(5)?,
                row.get::<_, String>(6)?,
                row.get::<_, Option<String>>(7)?,
            ))
        })?;
        let mut out = Vec::new();
        for row in rows {
            let (id, workflow_id, status, started_at, finished_at, inputs, execution, open) = row?;
            let Some(mut execution) = readable(&id, &status, &execution) else {
                continue;
            };
            // Lists show which memory a run continued, never its text (up to
            // 32,000 characters a run): `get_run` and the engine keep it.
            if let Some(memory) = execution.memory.as_mut() {
                memory.text.clear();
            }
            out.push(StoredRun {
                execution,
                id,
                workflow_id,
                status: RunStatus::parse_status(&status),
                started_at: started_at.parse().unwrap_or_else(|_| Utc::now()),
                finished_at: finished_at.and_then(|s: String| s.parse().ok()),
                inputs: inputs
                    .and_then(|s| serde_json::from_str(&s).ok())
                    .unwrap_or_default(),
                not_ready: not_ready(open),
            });
        }
        Ok(out)
    }

    pub fn get_run(&self, id: &str) -> DbResult<Option<StoredRun>> {
        // Tuple is wide; alias keeps the row mapping readable.
        type RunRow = (
            String,
            String,
            String,
            String,
            Option<String>,
            Option<String>,
            String,
            Option<String>,
        );
        let conn = self
            .conn
            .lock()
            .map_err(|_| DbError::Io("Database lock is poisoned.".to_string()))?;
        let row: Option<RunRow> = conn
            .query_row(
                &format!("SELECT id, workflow_id, status, started_at, finished_at, inputs, execution_json, {NOT_READY} FROM runs WHERE id = ?1"),
                params![id],
                |row| {
                    Ok((
                        row.get(0)?,
                        row.get(1)?,
                        row.get(2)?,
                        row.get(3)?,
                        row.get(4)?,
                        row.get(5)?,
                        row.get(6)?,
                        row.get(7)?,
                    ))
                },
            )
            .optional()?;
        row.map(
            |(id, workflow_id, status, started_at, finished_at, inputs, execution, open)| -> DbResult<StoredRun> { Ok(StoredRun {
                execution: serde_json::from_str(&execution)?,
                id,
                workflow_id,
                status: RunStatus::parse_status(&status),
                started_at: started_at.parse().unwrap_or_else(|_| Utc::now()),
                finished_at: finished_at.and_then(|s: String| s.parse().ok()),
                inputs: inputs
                    .and_then(|s| serde_json::from_str(&s).ok())
                    .unwrap_or_default(),
                not_ready: not_ready(open),
            }) },
        ).transpose()
    }

    /// Persist recovery provenance and reusable visit data before dispatch.
    #[allow(clippy::too_many_arguments)]
    /// Whether a recovery request id was already used (it then returns its run).
    pub fn recovery_request_exists(&self, request_id: &str) -> DbResult<bool> {
        let conn = self
            .conn
            .lock()
            .map_err(|_| DbError::Io("Database lock is poisoned.".into()))?;
        Ok(conn.query_row(
            "SELECT EXISTS(SELECT 1 FROM recovery_requests WHERE request_id=?1)",
            params![request_id],
            |r| r.get(0),
        )?)
    }

    /// What `Engine::start_for_event` writes with a run.
    #[cfg(test)]
    pub(crate) fn note_event(&self, run: &str, event: &str) {
        let sql = "UPDATE runs SET execution_json = json_set(execution_json, '$.event',
                   json_object('id', ?2, 'scope', '', 'brought', json_array())) WHERE id = ?1";
        let changed = self
            .connection()
            .and_then(|c| Ok(c.execute(sql, params![run, event])?));
        assert_eq!(changed.expect("written"), 1);
    }

    /// Whether an event of a watcher had its run.
    pub(crate) fn has_event_run(&self, event: &str) -> DbResult<bool> {
        let found = self.connection()?.query_row(
            "SELECT EXISTS (SELECT 1 FROM runs WHERE json_extract(execution_json, '$.event.id') = ?1)
                 OR EXISTS (SELECT 1 FROM settings, json_each(settings.value)
                            WHERE settings.key = ?2 AND json_each.value = ?1)",
            params![event, EVENTS_BEGAN],
            |row| row.get(0),
        )?;
        Ok(found)
    }

    /// The run that an event of a watcher began. Its name is empty when that run
    /// was deleted since.
    pub(crate) fn event_run(&self, event: &str) -> DbResult<Option<String>> {
        let run: Option<String> = (self.connection()?)
            .query_row(
                "SELECT id FROM runs WHERE json_extract(execution_json, '$.event.id') = ?1",
                [event],
                |row| row.get(0),
            )
            .optional()?;
        match run {
            None if self.has_event_run(event)? => Ok(Some(String::new())),
            run => Ok(run),
        }
    }

    /// Before runs go: remember those events of theirs that a watcher still has
    /// to note, so that it does not start again for them.
    fn keep_events_in(
        tx: &rusqlite::Transaction<'_>,
        going: &str,
        values: impl rusqlite::Params,
    ) -> DbResult<()> {
        let open = |event: &str| -> DbResult<bool> {
            Ok(tx.query_row(
                "SELECT EXISTS (SELECT 1 FROM settings
                                WHERE key LIKE 'watcher.%' AND instr(value, ?1) > 0)",
                params![event],
                |row| row.get(0),
            )?)
        };
        let mut events: Vec<String> = tx
            .prepare(&format!(
                "SELECT json_extract(execution_json, '$.event.id') FROM runs
                 WHERE {going} AND json_extract(execution_json, '$.event.id') IS NOT NULL"
            ))?
            .query_map(values, |row| row.get(0))?
            .collect::<Result<_, _>>()?;
        let kept: Option<String> = tx
            .query_row(
                "SELECT value FROM settings WHERE key = ?1",
                params![EVENTS_BEGAN],
                |row| row.get(0),
            )
            .optional()?;
        let had = kept.is_some();
        let kept = kept.and_then(|text| serde_json::from_str::<Vec<String>>(&text).ok());
        events.extend(kept.unwrap_or_default());
        let mut still = Vec::new();
        for event in events {
            if open(&event)? {
                still.push(event);
            }
        }
        if had || !still.is_empty() {
            tx.execute(
                "INSERT INTO settings (key, value) VALUES (?1, ?2)
                 ON CONFLICT(key) DO UPDATE SET value = excluded.value",
                params![EVENTS_BEGAN, serde_json::json!(still).to_string()],
            )?;
        }
        Ok(())
    }

    #[allow(clippy::too_many_arguments)]
    pub fn create_recovery_run(
        &self,
        id: &str,
        source: &StoredRun,
        workflow: &Workflow,
        execution: &RunExecution,
        seeds: &[StoredNodeResult],
        request_id: &str,
        below: Option<&crate::nested::Tree>,
    ) -> DbResult<String> {
        let workflow = &self.as_kept(workflow)?;
        let below = below.map(|tree| self.tree_as_kept(tree)).transpose()?;
        let below = below.as_ref();
        let execution = &self.with_language(execution)?;
        let mut conn = self
            .conn
            .lock()
            .map_err(|_| DbError::Io("Database lock is poisoned.".into()))?;
        let tx = conn.transaction()?;
        let choices = serde_json::to_value(&execution.recovery_choices)?;
        let existing: Option<(String, String, String)> = tx
            .query_row(
                "SELECT source_run_id,run_id,choices FROM recovery_requests WHERE request_id=?1",
                params![request_id],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
            )
            .optional()?;
        if let Some((prior_source, prior_id, prior_choices)) = existing {
            if prior_source != source.id
                || serde_json::from_str::<serde_json::Value>(&prior_choices)? != choices
            {
                return Err(DbError::Io(
                    "Recovery request already used with different decisions.".into(),
                ));
            }
            return Ok(prior_id);
        }
        let status: String = tx.query_row(
            "SELECT status FROM runs WHERE id=?1",
            params![source.id],
            |r| r.get(0),
        )?;
        if status != "failed" {
            return Err(DbError::Io("Only failed runs can be recovered.".into()));
        }
        let origin = execution.nested.as_ref();
        tx.execute("INSERT INTO runs (id,workflow_id,status,started_at,inputs,workflow_definition,execution_json,parent_run_id,parent_result_id,item_index,owner) VALUES (?1,?2,'running',?3,?4,?5,?6,?7,?8,?9,?10)",params![id,workflow.id,Utc::now().to_rfc3339(),serde_json::to_string(&source.inputs)?,serde_json::to_string(workflow)?,serde_json::to_string(execution)?,origin.map(|o| &o.parent_run_id),origin.map(|o| o.result_id),origin.map(|o| o.index),self.owner()])?;
        match below {
            Some(tree) if tree.is_empty() => {}
            Some(tree) => {
                tx.execute(
                    "UPDATE runs SET nested_definitions = ?2 WHERE id = ?1",
                    params![id, serde_json::to_string(tree)?],
                )?;
            }
            None => {
                tx.execute(
                    "UPDATE runs SET nested_definitions = (SELECT nested_definitions FROM runs WHERE id = ?2) WHERE id = ?1",
                    params![id, source.id],
                )?;
            }
        }
        let mut visits = std::collections::HashMap::<String, u32>::new();
        for row in seeds {
            let visit = visits.entry(row.node_id.clone()).or_default();
            *visit += 1;
            tx.execute("INSERT INTO recovery_results (run_id,node_id,visit,definition) VALUES (?1,?2,?3,?4)",params![id,row.node_id,*visit,serde_json::to_string(row)?])?;
        }
        tx.execute("INSERT INTO recovery_requests (request_id,source_run_id,run_id,choices) VALUES (?1,?2,?3,?4)",params![request_id,source.id,id,choices.to_string()])?;
        // Feedback the failed run never handled moves to the new run, where
        // it is checked at the first checkpoint like any other.
        let now = Utc::now().to_rfc3339();
        tx.execute(
            "INSERT INTO run_feedback (run_id, node_id, text, status, carried_from, created_at, updated_at) \
             SELECT ?1, node_id, text, ?2, id, ?3, ?3 FROM run_feedback \
             WHERE run_id = ?4 AND status = ?5 ORDER BY id",
            params![id, feedback::PENDING, now, source.id, feedback::NOT_PROCESSED],
        )?;
        tx.commit()?;
        Ok(id.into())
    }

    pub fn recovery_result(
        &self,
        run_id: &str,
        node_id: &str,
        visit: u32,
    ) -> DbResult<Option<StoredNodeResult>> {
        let conn = self
            .conn
            .lock()
            .map_err(|_| DbError::Io("Database lock is poisoned.".into()))?;
        let value:Option<String>=conn.query_row("SELECT definition FROM recovery_results WHERE run_id=?1 AND node_id=?2 AND visit=?3",params![run_id,node_id,visit],|r|r.get(0)).optional()?;
        value
            .map(|v| serde_json::from_str(&v).map_err(DbError::from))
            .transpose()
    }

    /// All results that a run was to use again, in the order of their visits.
    pub(crate) fn recovery_results(&self, run_id: &str) -> DbResult<Vec<StoredNodeResult>> {
        let conn = self.connection()?;
        let mut stmt = conn.prepare(
            "SELECT definition FROM recovery_results WHERE run_id = ?1 ORDER BY node_id, visit",
        )?;
        let rows = stmt.query_map(params![run_id], |row| row.get::<_, String>(0))?;
        rows.map(|row| serde_json::from_str(&row?).map_err(DbError::from))
            .collect()
    }

    /// Whether a step of the run waits for answers: its latest row asked.
    fn has_open_questions(conn: &Connection, run_id: &str) -> rusqlite::Result<bool> {
        conn.query_row(
            "SELECT EXISTS(SELECT 1 FROM node_results r WHERE r.run_id = ?1 AND r.status = ?2 \
             AND NOT EXISTS(SELECT 1 FROM node_results l WHERE l.run_id = r.run_id \
             AND l.node_id = r.node_id AND l.id > r.id AND l.status != ?3))",
            params![
                run_id,
                crate::questions::ASKING,
                crate::questions::FEEDBACK_CHECK
            ],
            |row| row.get(0),
        )
    }

    /// Whether answers recorded after row `seen` wait to be used: a step's
    /// latest row is `answered`, so the step has not run again since.
    fn has_unused_answers(conn: &Connection, run_id: &str, seen: i64) -> rusqlite::Result<bool> {
        conn.query_row(
            "SELECT EXISTS(SELECT 1 FROM node_results r WHERE r.run_id = ?1 AND r.status = ?2 \
             AND r.id > ?4 \
             AND NOT EXISTS(SELECT 1 FROM node_results l WHERE l.run_id = r.run_id \
             AND l.node_id = r.node_id AND l.id > r.id AND l.status != ?3))",
            params![
                run_id,
                crate::questions::ANSWERED,
                crate::questions::FEEDBACK_CHECK,
                seen
            ],
            |row| row.get(0),
        )
    }

    /// Pause a run whose remaining steps wait for answers (v0.5.3), or for a
    /// run they started that waits for the person (v1.1.0). `false`
    /// when neither is so any more, or when answers were recorded after
    /// result row `seen`, the newest the scheduler read (they did not resume
    /// the run, which was running): the run goes on and the answered step runs
    /// while the others still wait. Answers the scheduler saw but could not
    /// use yet do not stop the pause.
    pub fn pause_for_questions(&self, run_id: &str, seen: i64) -> DbResult<bool> {
        let mut conn = self
            .conn
            .lock()
            .map_err(|_| DbError::Io("Database lock is poisoned.".into()))?;
        let tx = conn.transaction()?;
        let value: Option<String> = tx
            .query_row(
                "SELECT execution_json FROM runs WHERE id=?1 AND status='running'",
                params![run_id],
                |r| r.get(0),
            )
            .optional()?;
        let Some(value) = value else {
            return Err(DbError::NotFound(format!("Run {run_id} is not running.")));
        };
        let asking = Self::has_open_questions(&tx, run_id)?;
        let child: Option<String> = tx
            .query_row(
                "SELECT id FROM runs WHERE parent_run_id = ?1 AND status = 'paused' LIMIT 1",
                params![run_id],
                |r| r.get(0),
            )
            .optional()?;
        if (!asking && child.is_none()) || Self::has_unused_answers(&tx, run_id, seen)? {
            return Ok(false);
        }
        let mut execution: RunExecution = serde_json::from_str(&value)?;
        let now = Utc::now().to_rfc3339();
        execution.questions_pause =
            asking.then(|| crate::run_controls::QuestionsPause { since: now.clone() });
        execution.child_pause = child.map(|run_id| crate::nested::ChildPause {
            run_id,
            since: now.clone(),
        });
        tx.execute(
            "UPDATE runs SET status='paused',finished_at=?1,execution_json=?2 WHERE id=?3",
            params![now, serde_json::to_string(&execution)?, run_id],
        )?;
        tx.commit()?;
        Ok(true)
    }

    /// Record the person's answers to an asking row (v0.5.3): the latest row
    /// of its step, in a run that is running or paused. `true` when the run
    /// was paused for answers and runs again now: the caller executes it.
    pub fn answer_questions(
        &self,
        run_id: &str,
        result_id: i64,
        answers: &[crate::questions::Answer],
    ) -> DbResult<bool> {
        let mut conn = self
            .conn
            .lock()
            .map_err(|_| DbError::Io("Database lock is poisoned.".into()))?;
        let tx = conn.transaction()?;
        let run: Option<(String, String)> = tx
            .query_row(
                "SELECT status, execution_json FROM runs WHERE id=?1",
                params![run_id],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()?;
        let Some((status, value)) = run else {
            return Err(DbError::NotFound(run_id.into()));
        };
        if status != "running" && status != "paused" {
            return Err(DbError::Io(
                "This run is no longer waiting for answers.".into(),
            ));
        }
        let asked: Option<(String, String, String)> = tx
            .query_row(
                "SELECT node_id, status, structured_json FROM node_results WHERE id=?1 AND run_id=?2",
                params![result_id, run_id],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
            )
            .optional()?;
        let Some((node_id, row_status, structured)) = asked else {
            return Err(DbError::Io(
                "These questions are not part of this run.".into(),
            ));
        };
        let later: bool = tx.query_row(
            "SELECT EXISTS(SELECT 1 FROM node_results WHERE run_id=?1 AND node_id=?2 AND id>?3 AND status!=?4)",
            params![run_id, node_id, result_id, crate::questions::FEEDBACK_CHECK],
            |r| r.get(0),
        )?;
        if row_status != crate::questions::ASKING || later {
            return Err(DbError::Io("These questions were already answered.".into()));
        }
        let round = serde_json::from_str::<serde_json::Value>(&structured)
            .ok()
            .and_then(|v| {
                serde_json::from_value::<crate::questions::QuestionRound>(
                    v.get("questions")?.clone(),
                )
                .ok()
            })
            .ok_or_else(|| DbError::Io("These questions could not be read.".into()))?;
        let about: serde_json::Value = serde_json::from_str(&structured).unwrap_or_default();
        let answers = match crate::second_opinion::part_of(&about) {
            Some(_) => crate::second_opinion::valid_answers(&round.items, answers),
            None => crate::questions::validate_answers(&round.items, answers),
        }
        .map_err(DbError::Io)?;
        let now = Utc::now().to_rfc3339();
        tx.execute(
            "INSERT INTO node_results (run_id, node_id, status, stdout, stderr, started_at, finished_at, attempt, duration_ms, structured_json) \
             VALUES (?1, ?2, ?3, '', '', ?4, ?4, 1, 0, ?5)",
            params![
                run_id,
                node_id,
                crate::questions::ANSWERED,
                now,
                serde_json::json!({"answers": answers, "questionsResultId": result_id}).to_string()
            ],
        )?;
        decided_from::note(&tx, run_id, What::Result, tx.last_insert_rowid());
        let mut execution: RunExecution = serde_json::from_str(&value)?;
        let resume = status == "paused" && execution.questions_pause.is_some();
        if resume {
            execution.questions_pause = None;
            // Checked again, and set again if that run still waits.
            execution.child_pause = None;
            tx.execute(
                "UPDATE runs SET status='running',finished_at=NULL,execution_json=?1,owner=?3,cancel_requested=0 WHERE id=?2",
                params![serde_json::to_string(&execution)?, run_id, self.owner()],
            )?;
        }
        tx.commit()?;
        Ok(resume)
    }

    pub fn pause_for_spend(&self, run_id: &str, reported_usd: f64) -> DbResult<()> {
        let mut conn = self
            .conn
            .lock()
            .map_err(|_| DbError::Io("Database lock is poisoned.".into()))?;
        let tx = conn.transaction()?;
        let value: String = tx.query_row(
            "SELECT execution_json FROM runs WHERE id=?1 AND status='running'",
            params![run_id],
            |r| r.get(0),
        )?;
        let mut execution: RunExecution = serde_json::from_str(&value)?;
        let now = Utc::now().to_rfc3339();
        let why = format!("Reported spend reached USD {reported_usd:.4}. In-flight work and missing reports can exceed the limit.");
        tx.execute("INSERT INTO node_results (run_id,node_id,status,started_at,finished_at,error) VALUES (?1,'__spend_guard','guardPaused',?2,?2,?3)",params![run_id,now,why])?;
        execution.spend_pause = Some(SpendPause {
            id: tx.last_insert_rowid(),
            reported_usd,
        });
        tx.execute(
            "UPDATE runs SET status='paused',finished_at=?1,execution_json=?2 WHERE id=?3",
            params![now, serde_json::to_string(&execution)?, run_id],
        )?;
        tx.commit()?;
        Ok(())
    }

    pub fn continue_spend_run(
        &self,
        run_id: &str,
        expected_pause_id: i64,
        limit: Option<f64>,
    ) -> DbResult<bool> {
        let pause = self.get_run(run_id)?.and_then(|r| r.execution.spend_pause);
        let raised = match pause.filter(|pause| pause.id == expected_pause_id) {
            Some(pause) => {
                let more = limit.map(|limit| (limit - pause.reported_usd).max(0.0));
                crate::nested::raised_above(self, run_id, crate::nested::More::Usd(more))?
            }
            None => return Ok(false),
        };
        let mut conn = self
            .conn
            .lock()
            .map_err(|_| DbError::Io("Database lock is poisoned.".into()))?;
        let tx = conn.transaction()?;
        let value: Option<String> = tx
            .query_row(
                "SELECT execution_json FROM runs WHERE id=?1 AND status='paused'",
                params![run_id],
                |r| r.get(0),
            )
            .optional()?;
        let Some(value) = value else {
            return Ok(false);
        };
        let mut execution: RunExecution = serde_json::from_str(&value)?;
        let Some(pause) = execution.spend_pause.as_ref() else {
            return Ok(false);
        };
        if pause.id != expected_pause_id {
            return Ok(false);
        }
        if limit.is_some_and(|n| !n.is_finite() || n <= pause.reported_usd) {
            return Err(DbError::Io(
                "New spend limit must exceed the current reported total.".into(),
            ));
        }
        execution.options.spend_limit_usd = limit;
        execution.resolved_limits.spend_limit_usd = limit;
        execution.spend_pause = None;
        tx.execute(
            "UPDATE runs SET status='running',finished_at=NULL,execution_json=?1,owner=?3,cancel_requested=0 WHERE id=?2",
            params![serde_json::to_string(&execution)?, run_id, self.owner()],
        )?;
        crate::nested::raise(&tx, &raised)?;
        let now = Utc::now().to_rfc3339();
        tx.execute("INSERT INTO node_results (run_id,node_id,status,started_at,finished_at) VALUES (?1,'__spend_guard','guardContinued',?2,?2)",params![run_id,now])?;
        tx.commit()?;
        Ok(true)
    }

    /// Durable pause when the enforced Agent-attempt budget is exhausted.
    /// Mirrors [`Db::pause_for_spend`]: partial output is preserved, the
    /// guard row is `guardPaused` (never a success marker), and ordinary
    /// approval cannot clear it.
    pub fn pause_for_usage(
        &self,
        run_id: &str,
        consumed_attempts: u32,
        limit_attempts: u32,
    ) -> DbResult<()> {
        let mut conn = self
            .conn
            .lock()
            .map_err(|_| DbError::Io("Database lock is poisoned.".into()))?;
        let tx = conn.transaction()?;
        let value: String = tx.query_row(
            "SELECT execution_json FROM runs WHERE id=?1 AND status='running'",
            params![run_id],
            |r| r.get(0),
        )?;
        let mut execution: RunExecution = serde_json::from_str(&value)?;
        let now = Utc::now().to_rfc3339();
        tx.execute("INSERT INTO node_results (run_id,node_id,status,started_at,finished_at,error) VALUES (?1,'__usage_guard','guardPaused',?2,?2,?3)",params![run_id,now,format!("Agent attempt budget exhausted: {consumed_attempts}/{limit_attempts} attempts dispatched. Extend the budget or cancel; unfinished scope stays unfinished.")])?;
        execution.usage_pause = Some(crate::run_controls::UsagePause {
            id: tx.last_insert_rowid(),
            consumed_attempts,
            limit_attempts,
        });
        execution.consumed_agent_attempts = consumed_attempts;
        tx.execute(
            "UPDATE runs SET status='paused',finished_at=?1,execution_json=?2 WHERE id=?3",
            params![now, serde_json::to_string(&execution)?, run_id],
        )?;
        tx.commit()?;
        Ok(())
    }

    /// Continue after a usage pause with an explicit extension. The new cap
    /// must exceed what was already consumed; `None` removes the cap for
    /// the rest of the run. Stale or duplicate pause ids are rejected.
    pub fn continue_usage_run(
        &self,
        run_id: &str,
        expected_pause_id: i64,
        extension: Option<u32>,
    ) -> DbResult<bool> {
        let pause = self.get_run(run_id)?.and_then(|r| r.execution.usage_pause);
        let raised = match pause.filter(|pause| pause.id == expected_pause_id) {
            Some(pause) => {
                let more = extension.map(|next| next.saturating_sub(pause.consumed_attempts));
                crate::nested::raised_above(self, run_id, crate::nested::More::Attempts(more))?
            }
            None => return Ok(false),
        };
        let mut conn = self
            .conn
            .lock()
            .map_err(|_| DbError::Io("Database lock is poisoned.".into()))?;
        let tx = conn.transaction()?;
        let value: Option<String> = tx
            .query_row(
                "SELECT execution_json FROM runs WHERE id=?1 AND status='paused'",
                params![run_id],
                |r| r.get(0),
            )
            .optional()?;
        let Some(value) = value else {
            return Ok(false);
        };
        let mut execution: RunExecution = serde_json::from_str(&value)?;
        let Some(pause) = execution.usage_pause.as_ref() else {
            return Ok(false);
        };
        if pause.id != expected_pause_id {
            return Ok(false);
        }
        if let Some(next) = extension {
            crate::run_controls::validate_limit_value(
                "Agent attempt limit",
                next,
                crate::run_controls::MAX_ATTEMPTS_LIMIT,
            )
            .map_err(DbError::Io)?;
        }
        match extension {
            Some(next) if next <= pause.consumed_attempts => {
                return Err(DbError::Io(
                    "New attempt budget must exceed the attempts already consumed.".into(),
                ));
            }
            Some(next) => {
                execution.resolved_limits.max_agent_attempts = Some(next);
                execution.options.max_agent_attempts = Some(next);
            }
            None => {
                execution.resolved_limits.max_agent_attempts = None;
                execution.options.max_agent_attempts = None;
            }
        }
        execution.usage_pause = None;
        tx.execute(
            "UPDATE runs SET status='running',finished_at=NULL,execution_json=?1,owner=?3,cancel_requested=0 WHERE id=?2",
            params![serde_json::to_string(&execution)?, run_id, self.owner()],
        )?;
        crate::nested::raise(&tx, &raised)?;
        let now = Utc::now().to_rfc3339();
        tx.execute("INSERT INTO node_results (run_id,node_id,status,started_at,finished_at) VALUES (?1,'__usage_guard','guardContinued',?2,?2)",params![run_id,now])?;
        tx.commit()?;
        Ok(true)
    }

    /// Persist the dispatched-attempt counter so approvals, restarts and
    /// continuations never reset the budget.
    pub fn record_consumed_attempts(&self, run_id: &str, consumed: u32) -> DbResult<()> {
        let mut conn = self
            .conn
            .lock()
            .map_err(|_| DbError::Io("Database lock is poisoned.".into()))?;
        let tx = conn.transaction()?;
        let value: Option<String> = tx
            .query_row(
                "SELECT execution_json FROM runs WHERE id=?1",
                params![run_id],
                |r| r.get(0),
            )
            .optional()?;
        let Some(value) = value else { return Ok(()) };
        let mut execution: RunExecution = serde_json::from_str(&value)?;
        if execution.consumed_agent_attempts == consumed {
            return Ok(());
        }
        execution.consumed_agent_attempts = consumed;
        tx.execute(
            "UPDATE runs SET execution_json=?1 WHERE id=?2",
            params![serde_json::to_string(&execution)?, run_id],
        )?;
        tx.commit()?;
        Ok(())
    }

    /// Whether there is such a run, or why it must stay. Asked before its
    /// worktrees are removed: a run that stays keeps them.
    /// The run that started this one.
    pub(crate) fn run_above(&self, id: &str) -> Option<String> {
        let conn = self.connection().ok()?;
        let above = "SELECT parent_run_id FROM runs WHERE id = ?1";
        let above = conn.query_row(above, params![id], |row| row.get(0));
        above.optional().ok().flatten().flatten()
    }

    pub fn may_delete_run(&self, id: &str) -> DbResult<bool> {
        Self::may_delete_run_in(&*self.connection()?, id)
    }

    fn may_delete_run_in(conn: &Connection, id: &str) -> DbResult<bool> {
        let run: Option<(String, Option<String>)> = conn
            .query_row(
                "SELECT status, parent_run_id FROM runs WHERE id = ?1",
                params![id],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .optional()?;
        let status = match run {
            None => return Ok(false),
            Some((_, Some(_))) => {
                return Err(DbError::Io(
                    "A step of another run started this one. Delete that run to delete both."
                        .into(),
                ))
            }
            Some((status, None)) => status,
        };
        if status == RunStatus::Running.as_str() || status == RunStatus::Paused.as_str() {
            return Err(DbError::Io(format!(
                "Run '{id}' is still {status}; cancel it before deleting."
            )));
        }
        let needed: bool = conn.query_row(
            &format!("SELECT ?1 IN ({RECOVERED_BY_OPEN_RUNS})"),
            [id],
            |row| row.get(0),
        )?;
        if needed {
            return Err(DbError::Io(
                "A run that recovers this one is not finished. Let it finish or cancel it before deleting.".into(),
            ));
        }
        Ok(true)
    }

    /// Delete one finished run, its node results and the runs it started.
    /// Running/paused runs are refused — cancel first, so the engine never
    /// writes into a deleted run. A run another one started goes with that one.
    pub fn delete_run(&self, id: &str) -> DbResult<bool> {
        crate::standing::remember(self)?;
        let mut conn = self.connection()?;
        let tx = conn.transaction()?;
        if !Self::may_delete_run_in(&tx, id)? {
            return Ok(false);
        }
        crate::budget::remember_deleted(&tx, &crate::budget::Leaving::Run(id), Utc::now())?;
        crate::actions::hand_over(&tx, "id = ?1", params![id])?;
        Self::keep_events_in(&tx, "id = ?1", params![id])?;
        tx.execute("DELETE FROM node_results WHERE run_id = ?1", params![id])?;
        forget_lost_items(&tx, "id = ?1", params![id])?;
        let changed = tx.execute("DELETE FROM runs WHERE id = ?1", params![id])?;
        tx.execute(FORGET_FILES_WITHOUT_RUNS, [])?;
        tx.commit()?;
        Ok(changed > 0)
    }

    /// Delete all finished runs and their results. Running/paused runs are
    /// kept; returns (removed, kept).
    pub fn clear_finished_runs(&self) -> DbResult<(usize, usize)> {
        crate::standing::remember(self)?;
        let mut conn = self
            .conn
            .lock()
            .map_err(|_| DbError::Io("Database lock is poisoned.".to_string()))?;
        let tx = conn.transaction()?;
        crate::budget::remember_deleted(&tx, &crate::budget::Leaving::Finished, Utc::now())?;
        crate::actions::hand_over(&tx, &finished_runs(), [])?;
        forget_lost_items(&tx, &finished_runs(), [])?;
        Self::keep_events_in(&tx, &finished_runs(), [])?;
        let removed = tx.execute(&format!("DELETE FROM runs WHERE {}", finished_runs()), [])?;
        tx.execute(FORGET_FILES_WITHOUT_RUNS, [])?;
        let kept: i64 = tx.query_row(
            "SELECT COUNT(*) FROM runs WHERE parent_run_id IS NULL AND trial_id IS NULL",
            [],
            |row| row.get(0),
        )?;
        tx.commit()?;
        Ok((removed, kept as usize))
    }

    /// Create a visible row before a Command or Agent process finishes.
    /// Claim a shared Agent slot and create its live row under one database
    /// transaction. Running siblings and retries cannot claim the same slot.
    pub(crate) fn try_start_agent_attempt(
        &self,
        run_id: &str,
        node_id: &str,
        attempt: u32,
        agent_ids: &std::collections::HashSet<String>,
        max_attempts: u32,
    ) -> DbResult<Option<i64>> {
        let mut conn = self
            .conn
            .lock()
            .map_err(|_| DbError::Io("Database lock is poisoned.".into()))?;
        let tx = conn.transaction()?;
        let consumed = {
            let mut stmt = tx.prepare(
                "SELECT node_id,status,structured_json FROM node_results WHERE run_id=?1",
            )?;
            let rows = stmt.query_map(params![run_id], |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, String>(2)?,
                ))
            })?;
            let mut consumed = 0u32;
            for row in rows {
                let (id, status, metadata) = row?;
                if agent_ids.contains(&id)
                    && crate::run_controls::is_dispatched_record(&status, &metadata)
                {
                    consumed += 1;
                }
            }
            consumed
        };
        let consumed = consumed + crate::nested::attempts_below(&tx, run_id)?;
        if consumed >= max_attempts {
            return Ok(None);
        }
        tx.execute("INSERT INTO node_results (run_id,node_id,status,started_at,attempt,structured_json) VALUES (?1,?2,'running',?3,?4,'{}')",params![run_id,node_id,Utc::now().to_rfc3339(),attempt])?;
        let id = tx.last_insert_rowid();
        let value: String = tx.query_row(
            "SELECT execution_json FROM runs WHERE id=?1",
            params![run_id],
            |row| row.get(0),
        )?;
        let mut execution: RunExecution = serde_json::from_str(&value)?;
        execution.consumed_agent_attempts = consumed + 1;
        tx.execute(
            "UPDATE runs SET execution_json=?1 WHERE id=?2",
            params![serde_json::to_string(&execution)?, run_id],
        )?;
        tx.commit()?;
        Ok(Some(id))
    }

    /// Create a visible row before a Command or Agent process finishes.
    pub fn start_node_result(&self, run_id: &str, node_id: &str, attempt: u32) -> DbResult<i64> {
        let now = Utc::now().to_rfc3339();
        let conn = self
            .conn
            .lock()
            .map_err(|_| DbError::Io("Database lock is poisoned.".to_string()))?;
        conn.execute(
            "INSERT INTO node_results (run_id, node_id, status, started_at, attempt, structured_json) \
             VALUES (?1, ?2, 'running', ?3, ?4, '{}')",
            params![run_id, node_id, now, attempt],
        )?;
        Ok(conn.last_insert_rowid())
    }

    /// Replace a running row's captured streams; later snapshots include both
    /// streams so the UI sees a coherent prefix on every poll.
    pub fn update_node_output(&self, id: i64, stdout: &str, stderr: &str) -> DbResult<()> {
        self.update_node_progress(id, stdout, stderr, None)
    }

    /// [`Self::update_node_output`] plus the live agent digest, merged into
    /// the row's metadata so markers written at its start survive.
    pub fn update_node_progress(
        &self,
        id: i64,
        stdout: &str,
        stderr: &str,
        digest: Option<&str>,
    ) -> DbResult<()> {
        let conn = self
            .conn
            .lock()
            .map_err(|_| DbError::Io("Database lock is poisoned.".to_string()))?;
        let changed = conn.execute(
            "UPDATE node_results SET stdout = ?1, stderr = ?2, structured_json = CASE \
             WHEN ?4 IS NULL THEN structured_json \
             ELSE json_set(CASE WHEN json_valid(structured_json) THEN structured_json ELSE '{}' END, \
             '$.agentDigest', json(?4)) END \
             WHERE id = ?3 AND status = 'running'",
            params![stdout, stderr, id, digest],
        )?;
        if changed == 0 {
            return Err(DbError::NotFound(format!("running node result {id}")));
        }
        Ok(())
    }

    /// Close the steps of a run that ended while they were still running.
    pub fn fail_running_node_results(&self, run_id: &str, reason: &str) -> DbResult<usize> {
        let conn = self.connection()?;
        Ok(Self::fail_results_in(
            &conn,
            run_id,
            reason,
            &Utc::now().to_rfc3339(),
        )?)
    }

    fn fail_results_in(
        conn: &Connection,
        run_id: &str,
        reason: &str,
        now: &str,
    ) -> rusqlite::Result<usize> {
        // A feedback check and a second opinion are never a visit of their
        // step, so they close as a check instead of a failed step.
        conn.execute(
            "UPDATE node_results SET status = CASE WHEN json_valid(structured_json) THEN \
             (CASE WHEN json_extract(structured_json, '$.feedbackCheck') IS NOT NULL \
             OR json_extract(structured_json, '$.secondOpinion') IS NOT NULL \
             THEN 'checked' ELSE 'failed' END) ELSE 'failed' END, \
             error = ?1, finished_at = ?2 WHERE run_id = ?3 AND status = 'running'",
            params![reason, now, run_id],
        )
    }

    /// Runs left `running` by a process that ended can never resume safely:
    /// their CLIs are gone. Close their rows, fail them, and mark their open
    /// feedback as not processed. `works` tells whether the process named by a
    /// run's owner still works on it. Returns the runs closed; one that could
    /// not be closed is left for the next check.
    pub fn close_runs_without_process(
        &self,
        works: impl Fn(Option<&str>) -> bool,
    ) -> DbResult<Vec<String>> {
        let running: Vec<(String, Option<String>)> = {
            let conn = self.connection()?;
            let mut stmt = conn.prepare("SELECT id, owner FROM runs WHERE status = 'running'")?;
            let rows = stmt.query_map([], |row| Ok((row.get(0)?, row.get(1)?)))?;
            rows.collect::<Result<_, _>>()?
        };
        let mut closed = Vec::new();
        for (run_id, owner) in running {
            // Without its process, what the run says now is how it stays.
            if works(owner.as_deref()) || !self.is_running_for(&run_id, owner.as_deref())? {
                continue;
            }
            // The runs that wait for it go first: once this one has failed,
            // another process could go on with them.
            if let Err(e) = self.close_waiting_parents(&run_id, &mut closed) {
                eprintln!("[orchevia] could not close the runs above {run_id}: {e}");
            }
            match self.close_stopped_run(&run_id, owner.as_deref()) {
                Ok(true) => closed.push(run_id),
                Ok(false) => {}
                Err(e) => eprintln!("[orchevia] could not close the stopped run {run_id}: {e}"),
            }
        }
        if !closed.is_empty() {
            if let Err(e) = self.close_orphaned_runs() {
                eprintln!("[orchevia] could not close the runs below a stopped one: {e}");
            }
        }
        Ok(closed)
    }

    /// Whether a run is open, and this process is the one that works on it.
    pub(crate) fn is_own_running(&self, run_id: &str) -> DbResult<bool> {
        self.is_running_for(run_id, self.owner())
    }

    fn is_running_for(&self, run_id: &str, owner: Option<&str>) -> DbResult<bool> {
        Ok(self.connection()?.query_row(
            "SELECT EXISTS (SELECT 1 FROM runs
             WHERE id = ?1 AND status = 'running' AND owner IS ?2)",
            params![run_id, owner],
            |row| row.get(0),
        )?)
    }

    /// Tell the Inbox about a run that was cut short, and note that the
    /// services of the person do not know it yet.
    fn cut_short_in(
        conn: &Connection,
        run_id: &str,
        (title, body, workflow): &(String, String, String),
    ) -> rusqlite::Result<()> {
        Self::push_notification_in(conn, "failure", title, body, Some(run_id))?;
        conn.execute(
            "INSERT OR REPLACE INTO settings (key, value) VALUES (?1, ?2)",
            params![crate::notify::later_key(run_id), workflow],
        )?;
        Ok(())
    }

    /// End a run that waits for the person: all of it or nothing, with the
    /// message about it when `tells`. `false` when it no longer waits.
    pub(crate) fn close_waiting(&self, run_id: &str, why: &str, tells: bool) -> DbResult<bool> {
        let now = Utc::now().to_rfc3339();
        let run = if tells { self.get_run(run_id)? } else { None };
        let told = run.and_then(|run| crate::ownership::cut_short(self, &run));
        let mut conn = self.connection()?;
        let tx = conn.transaction()?;
        let closed = tx.execute(
            "UPDATE runs SET status = ?1, finished_at = ?2 WHERE id = ?3 AND status = 'paused'",
            params![RunStatus::Failed.as_str(), now, run_id],
        )?;
        if closed == 0 {
            return Ok(false);
        }
        Self::close_nested_rows_in(&tx, run_id, &now)?;
        Self::record_result_in(
            &tx,
            NewNodeResult::simple(run_id, "run", "failed", None, Some(why)),
        )?;
        Self::close_feedback_in(&tx, run_id, FEEDBACK_AFTER_RESTART, &now)?;
        if let Some(told) = &told {
            Self::cut_short_in(&tx, run_id, told)?;
        }
        tx.commit()?;
        Ok(true)
    }

    /// All of it or nothing, with the message about it. `false` when another
    /// process was first.
    fn close_stopped_run(&self, run_id: &str, owner: Option<&str>) -> DbResult<bool> {
        let now = Utc::now().to_rfc3339();
        let told = (self.get_run(run_id)?).and_then(|run| crate::ownership::cut_short(self, &run));
        let mut conn = self.connection()?;
        let tx = conn.transaction()?;
        let closed = tx.execute(
            "UPDATE runs SET status = ?1, finished_at = ?2
             WHERE id = ?3 AND status = 'running' AND owner IS ?4",
            params![RunStatus::Failed.as_str(), now, run_id, owner],
        )?;
        if closed == 0 {
            return Ok(false);
        }
        let (step, run) = if owner.is_some_and(|owner| owner.starts_with("command-")) {
            (
                "The terminal command stopped while this step was in progress.",
                COMMAND_ENDED,
            )
        } else {
            (
                "Orchevia closed while this step was in progress.",
                APP_ENDED,
            )
        };
        Self::fail_results_in(&tx, run_id, step, &now)?;
        Self::record_result_in(
            &tx,
            NewNodeResult::simple(run_id, "run", "failed", None, Some(run)),
        )?;
        Self::close_feedback_in(&tx, run_id, FEEDBACK_AFTER_RESTART, &now)?;
        if let Some(told) = &told {
            Self::cut_short_in(&tx, run_id, told)?;
        }
        tx.commit()?;
        Ok(true)
    }

    /// Whether a run has these results because its process ended before it did.
    pub(crate) fn was_cut_short(rows: &[StoredNodeResult]) -> bool {
        rows.iter().any(|row| {
            row.node_id == "run" && matches!(row.error.as_deref(), Some(APP_ENDED | COMMAND_ENDED))
        })
    }

    /// Runs whose steps this process executes: they stop when it ends. A run and
    /// the runs that its steps started count as one.
    pub fn own_running_runs(&self) -> DbResult<usize> {
        let (all, first): (i64, i64) = self.connection()?.query_row(
            "SELECT COUNT(*), COUNT(*) FILTER (WHERE parent_run_id IS NULL) FROM runs
             WHERE status = 'running' AND (owner IS NULL OR owner IS ?1)",
            [self.owner()],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )?;
        Ok(first.max(all.min(1)) as usize)
    }

    /// Ask the process that executes a run to cancel it. `false` when no other
    /// process does.
    pub fn request_cancel(&self, id: &str) -> DbResult<bool> {
        let asked = self.connection()?.execute(
            "UPDATE runs SET cancel_requested = 1
             WHERE id = ?1 AND status = 'running' AND owner IS NOT NULL AND owner IS NOT ?2",
            params![id, self.owner()],
        )?;
        Ok(asked > 0)
    }

    /// Runs of this process that another one asked to cancel.
    pub fn runs_to_cancel(&self) -> DbResult<Vec<String>> {
        let conn = self.connection()?;
        let mut stmt = conn.prepare(
            "SELECT id FROM runs
             WHERE cancel_requested = 1 AND owner = ?1 AND status IN ('running', 'paused')",
        )?;
        let rows = stmt.query_map([self.owner()], |row| row.get(0))?;
        Ok(rows.collect::<Result<_, _>>()?)
    }

    /// Changes when another process has written to the database.
    pub fn outside_changes(&self) -> DbResult<i64> {
        Ok(self
            .connection()?
            .pragma_query_value(None, "data_version", |row| row.get(0))?)
    }

    /// Finalize the same row so the live step does not duplicate on completion.
    pub fn finish_node_result(&self, id: i64, input: NewNodeResult<'_>) -> DbResult<()> {
        let now = Utc::now().to_rfc3339();
        let conn = self
            .conn
            .lock()
            .map_err(|_| DbError::Io("Database lock is poisoned.".to_string()))?;
        let changed = conn.execute(
            "UPDATE node_results SET status = ?1, exit_code = ?2, stdout = ?3, stderr = ?4, \
             error = ?5, finished_at = ?6, duration_ms = ?7, structured_json = ?8 \
             WHERE id = ?9 AND run_id = ?10 AND node_id = ?11 AND attempt = ?12 AND status = 'running'",
            params![
                input.status, input.exit_code, input.stdout, input.stderr, input.error,
                now, input.duration_ms as i64, input.structured_json, id,
                input.run_id, input.node_id, input.attempt,
            ],
        )?;
        if changed == 0 {
            return Err(DbError::NotFound(format!("running node result {id}")));
        }
        Ok(())
    }

    /// Say more about a step that failed just now: another AI goes on with it,
    /// or why none does.
    pub(crate) fn rewrite_failed_result(
        &self,
        id: i64,
        status: &str,
        error: &str,
        structured_json: &str,
    ) -> DbResult<()> {
        let changed = self.connection()?.execute(
            "UPDATE node_results SET status = ?1, error = ?2, structured_json = ?3 \
             WHERE id = ?4 AND status = 'failed'",
            params![status, error, structured_json, id],
        )?;
        match changed {
            0 => Err(DbError::NotFound(format!("failed node result {id}"))),
            _ => Ok(()),
        }
    }

    pub fn record_node_result(&self, input: NewNodeResult<'_>) -> DbResult<()> {
        let conn = self.connection()?;
        Ok(Self::record_result_in(&conn, input)?)
    }

    fn record_result_in(conn: &Connection, input: NewNodeResult<'_>) -> rusqlite::Result<()> {
        let finished = Utc::now();
        let duration =
            chrono::Duration::milliseconds(input.duration_ms.min(i64::MAX as u64) as i64);
        let started = finished.checked_sub_signed(duration).unwrap_or(finished);
        conn.execute(
            "INSERT INTO node_results (run_id, node_id, status, exit_code, stdout, stderr, error, started_at, finished_at, attempt, duration_ms, structured_json)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12)",
            params![
                input.run_id,
                input.node_id,
                input.status,
                input.exit_code,
                input.stdout,
                input.stderr,
                input.error,
                started.to_rfc3339(),
                finished.to_rfc3339(),
                input.attempt,
                input.duration_ms as i64,
                input.structured_json
            ],
        )?;
        Ok(())
    }

    /// Record a skip at a given time: the finish of the step whose routing
    /// skipped it, so a resumed run replays the skip right after that step.
    pub fn record_skip_at(&self, run_id: &str, node_id: &str, at: DateTime<Utc>) -> DbResult<()> {
        let conn = self
            .conn
            .lock()
            .map_err(|_| DbError::Io("Database lock is poisoned.".to_string()))?;
        conn.execute(
            "INSERT INTO node_results (run_id, node_id, status, stdout, stderr, started_at, finished_at, attempt, duration_ms, structured_json)
             VALUES (?1, ?2, 'skipped', '', '', ?3, ?3, 1, 0, '{}')",
            params![run_id, node_id, at.to_rfc3339()],
        )?;
        Ok(())
    }

    /// The newest result row id of a run, 0 when it has none: a cheap way to
    /// tell whether anything was recorded since the scheduler last looked.
    pub fn last_result_id(&self, run_id: &str) -> DbResult<i64> {
        let conn = self
            .conn
            .lock()
            .map_err(|_| DbError::Io("Database lock is poisoned.".to_string()))?;
        Ok(conn.query_row(
            "SELECT COALESCE(MAX(id), 0) FROM node_results WHERE run_id = ?1",
            params![run_id],
            |row| row.get(0),
        )?)
    }

    pub fn list_node_results(&self, run_id: &str) -> DbResult<Vec<StoredNodeResult>> {
        Self::node_results_in(&*self.connection()?, run_id)
    }

    /// The same without what the programs printed: to add up what AIs used.
    /// Those texts are most of the database, and nothing there is counted.
    pub(crate) fn list_node_usage(&self, run_id: &str) -> DbResult<Vec<StoredNodeResult>> {
        Self::node_results_with(
            &*self.connection()?,
            run_id,
            "'', '', NULL",
            "CASE WHEN json_valid(structured_json)
                  THEN json_remove(structured_json, '$.agentActivity', '$.agentDigest')
                  ELSE structured_json END",
        )
    }

    pub(crate) fn node_results_in(
        conn: &Connection,
        run_id: &str,
    ) -> DbResult<Vec<StoredNodeResult>> {
        Self::node_results_with(conn, run_id, "stdout, stderr, error", "structured_json")
    }

    fn node_results_with(
        conn: &Connection,
        run_id: &str,
        texts: &str,
        about: &str,
    ) -> DbResult<Vec<StoredNodeResult>> {
        let mut stmt = conn.prepare_cached(&format!(
            "SELECT id, run_id, node_id, status, exit_code, {texts}, started_at, finished_at, attempt, duration_ms, {about}
             FROM node_results WHERE run_id = ?1 ORDER BY id ASC",
        ))?;
        let rows = stmt.query_map(params![run_id], |row| {
            Ok((
                row.get::<_, i64>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, String>(2)?,
                row.get::<_, String>(3)?,
                row.get::<_, Option<i32>>(4)?,
                row.get::<_, String>(5)?,
                row.get::<_, String>(6)?,
                row.get::<_, Option<String>>(7)?,
                row.get::<_, String>(8)?,
                row.get::<_, Option<String>>(9)?,
                row.get::<_, Option<i64>>(10)?,
                row.get::<_, Option<i64>>(11)?,
                row.get::<_, Option<String>>(12)?,
            ))
        })?;
        let mut out = Vec::new();
        for row in rows {
            let (
                id,
                run_id,
                node_id,
                status,
                exit_code,
                stdout,
                stderr,
                error,
                started_at,
                finished_at,
                attempt,
                duration_ms,
                structured_json,
            ) = row?;
            out.push(StoredNodeResult {
                id,
                run_id,
                node_id,
                status,
                exit_code,
                stdout,
                stderr,
                error,
                started_at: started_at.parse().unwrap_or_else(|_| Utc::now()),
                finished_at: finished_at.and_then(|s: String| s.parse().ok()),
                attempt: attempt.unwrap_or(1).max(1) as u32,
                duration_ms: duration_ms.unwrap_or(0).max(0) as u64,
                structured_json: structured_json.unwrap_or_else(|| "{}".to_string()),
            });
        }
        Ok(out)
    }

    // -- Agent Profiles (Milestone 2) ----------------------------------------

    pub fn upsert_agent_profile(&self, profile: &AgentProfile) -> DbResult<()> {
        let errors = profile.validate_for_save();
        if !errors.is_empty() {
            return Err(DbError::Io(format!(
                "Invalid agent profile: {}",
                errors.join("; ")
            )));
        }
        let now = Utc::now();
        let definition = serde_json::to_string(profile)?;
        let conn = self
            .conn
            .lock()
            .map_err(|_| DbError::Io("Database lock is poisoned.".to_string()))?;
        let existing_created: Option<String> = conn
            .query_row(
                "SELECT created_at FROM agent_profiles WHERE id = ?1",
                params![profile.id],
                |row| row.get(0),
            )
            .optional()?;
        let created_at = existing_created.unwrap_or_else(|| now.to_rfc3339());
        conn.execute(
            "INSERT INTO agent_profiles (id, name, definition, created_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5)
             ON CONFLICT(id) DO UPDATE SET name = excluded.name, definition = excluded.definition, updated_at = excluded.updated_at",
            params![
                profile.id,
                profile.name,
                definition,
                created_at,
                now.to_rfc3339()
            ],
        )?;
        Ok(())
    }

    /// When somebody saved this AI last.
    pub(crate) fn agent_profile_changed_at(&self, id: &str) -> DbResult<Option<DateTime<Utc>>> {
        let conn = self.connection()?;
        let text: Option<String> = conn
            .query_row(
                "SELECT updated_at FROM agent_profiles WHERE id = ?1",
                params![id],
                |row| row.get(0),
            )
            .optional()?;
        let time = text.and_then(|text| DateTime::parse_from_rfc3339(&text).ok());
        Ok(time.map(|time| time.with_timezone(&Utc)))
    }

    pub fn get_agent_profile(&self, id: &str) -> DbResult<Option<AgentProfile>> {
        let conn = self
            .conn
            .lock()
            .map_err(|_| DbError::Io("Database lock is poisoned.".to_string()))?;
        let row: Option<String> = conn
            .query_row(
                "SELECT definition FROM agent_profiles WHERE id = ?1",
                params![id],
                |row| row.get(0),
            )
            .optional()?;
        row.map(|definition| {
            serde_json::from_str::<AgentProfile>(&definition).map_err(DbError::from)
        })
        .transpose()
    }

    pub fn list_agent_profiles(&self) -> DbResult<Vec<AgentProfile>> {
        let conn = self
            .conn
            .lock()
            .map_err(|_| DbError::Io("Database lock is poisoned.".to_string()))?;
        let mut stmt = conn.prepare("SELECT definition FROM agent_profiles ORDER BY name ASC")?;
        let rows = stmt.query_map([], |row| row.get::<_, String>(0))?;
        let mut out = Vec::new();
        for row in rows {
            let definition = row?;
            match serde_json::from_str::<AgentProfile>(&definition) {
                Ok(profile) => out.push(profile),
                Err(e) => eprintln!("[orchevia] skipping corrupt agent_profiles row: {e}"),
            }
        }
        Ok(out)
    }

    /// The app-wide permission level that profiles at
    /// [`PermissionLevel::AppDefault`] follow. Unset (not chosen yet) and
    /// unreadable values mean the CLI's own settings.
    pub fn agent_permission_default(&self) -> DbResult<PermissionLevel> {
        Ok(self
            .get_setting(crate::agents::PERMISSION_DEFAULT_SETTING)?
            .and_then(|value| crate::agents::parse_permission_default(&value).ok())
            .unwrap_or(PermissionLevel::CliSettings))
    }

    /// The last time that somebody changed an AI, or what every AI may do.
    pub(crate) fn agent_changed_at(&self, id: &str) -> DbResult<Option<DateTime<Utc>>> {
        let app = self.get_setting(AGENTS_CHANGED)?;
        let app = app.and_then(|text| DateTime::parse_from_rfc3339(&text).ok());
        let app = app.map(|time| time.with_timezone(&Utc));
        let own = self.agent_profile_changed_at(id)?;
        Ok(own.map(|own| app.map_or(own, |app| own.max(app))))
    }

    /// The app-wide choices profiles follow when they run: the permission
    /// level and the abilities chosen in Environment. Unreadable abilities
    /// grant nothing.
    pub fn agent_app_settings(&self) -> DbResult<crate::agents::AppAgentSettings> {
        Ok(crate::agents::AppAgentSettings {
            permission: self.agent_permission_default()?,
            abilities: crate::abilities::stored_abilities(
                self.get_setting(crate::abilities::ABILITIES_SETTING)?
                    .as_deref(),
            ),
            servers: self.list_mcp_servers()?,
        })
    }

    /// A profile as runs use it, with the app-wide permission level and
    /// abilities applied ([`AgentProfile::for_run`]). Use this wherever the
    /// profile decides what a CLI may do: building commands and judging trust.
    pub fn get_effective_agent_profile(&self, id: &str) -> DbResult<Option<AgentProfile>> {
        let app = self.agent_app_settings()?;
        Ok(self
            .get_agent_profile(id)?
            .map(|profile| profile.for_run(&app)))
    }

    /// Every profile as runs use it; see [`Self::get_effective_agent_profile`].
    pub fn list_effective_agent_profiles(&self) -> DbResult<Vec<AgentProfile>> {
        let app = self.agent_app_settings()?;
        Ok(self
            .list_agent_profiles()?
            .into_iter()
            .map(|profile| profile.for_run(&app))
            .collect())
    }

    pub fn delete_agent_profile(&self, id: &str) -> DbResult<bool> {
        let mut conn = self.connection()?;
        let tx = conn.transaction()?;
        let changed = tx.execute("DELETE FROM agent_profiles WHERE id = ?1", params![id])?;
        // A memory that summarized with it goes back to shortening older runs.
        tx.execute(
            "UPDATE memories SET summarizer_profile_id = NULL WHERE summarizer_profile_id = ?1",
            params![id],
        )?;
        // Nobody is asked any more in the place of those that had chosen it. They
        // are others from now on (`agent_profile_changed_at`).
        tx.execute(
            "UPDATE agent_profiles SET definition = json_remove(definition, '$.secondChoice'), \
             updated_at = ?2 \
             WHERE json_valid(definition) AND json_extract(definition, '$.secondChoice') = ?1",
            params![id, Utc::now().to_rfc3339()],
        )?;
        tx.commit()?;
        Ok(changed > 0)
    }

    // -- MCP servers (Milestone 4) -------------------------------------------

    pub fn upsert_mcp_server(&self, server: &McpServerConfig) -> DbResult<()> {
        self.save_mcp_server_if_unchanged(server, None)
    }

    /// Guard edits using the last definition the editor saw, when available.
    pub fn save_mcp_server_if_unchanged(
        &self,
        server: &McpServerConfig,
        expected: Option<&McpServerConfig>,
    ) -> DbResult<()> {
        let errors = server.validate();
        if !errors.is_empty() {
            return Err(DbError::Io(format!(
                "Invalid MCP server: {}",
                errors.join("; ")
            )));
        }
        if let Some(before) = expected {
            if before.id != server.id
                || !self.replace_definition_if_unchanged(
                    "mcp_servers",
                    &server.id,
                    &server.name,
                    before,
                    server,
                )?
            {
                return Err(DbError::Refused(
                    "Nothing was saved. Close this form to see how it is now.".into(),
                ));
            }
            return Ok(());
        }
        let now = Utc::now();
        let definition = serde_json::to_string(server)?;
        let conn = self
            .conn
            .lock()
            .map_err(|_| DbError::Io("Database lock is poisoned.".to_string()))?;
        let existing_created: Option<String> = conn
            .query_row(
                "SELECT created_at FROM mcp_servers WHERE id = ?1",
                params![server.id],
                |row| row.get(0),
            )
            .optional()?;
        let created_at = existing_created.unwrap_or_else(|| now.to_rfc3339());
        conn.execute(
            "INSERT INTO mcp_servers (id, name, definition, created_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5)
             ON CONFLICT(id) DO UPDATE SET name = excluded.name, definition = excluded.definition, updated_at = excluded.updated_at",
            params![
                server.id,
                server.name,
                definition,
                created_at,
                now.to_rfc3339()
            ],
        )?;
        Ok(())
    }

    pub fn get_mcp_server(&self, id: &str) -> DbResult<Option<McpServerConfig>> {
        let conn = self
            .conn
            .lock()
            .map_err(|_| DbError::Io("Database lock is poisoned.".to_string()))?;
        let row: Option<String> = conn
            .query_row(
                "SELECT definition FROM mcp_servers WHERE id = ?1",
                params![id],
                |row| row.get(0),
            )
            .optional()?;
        row.map(|definition| {
            serde_json::from_str::<McpServerConfig>(&definition).map_err(DbError::from)
        })
        .transpose()
    }

    pub fn list_mcp_servers(&self) -> DbResult<Vec<McpServerConfig>> {
        let conn = self
            .conn
            .lock()
            .map_err(|_| DbError::Io("Database lock is poisoned.".to_string()))?;
        let mut stmt = conn.prepare("SELECT definition FROM mcp_servers ORDER BY name ASC")?;
        let rows = stmt.query_map([], |row| row.get::<_, String>(0))?;
        let mut out = Vec::new();
        for row in rows {
            let definition = row?;
            match serde_json::from_str::<McpServerConfig>(&definition) {
                Ok(server) => out.push(server),
                Err(e) => eprintln!("[orchevia] skipping corrupt mcp_servers row: {e}"),
            }
        }
        Ok(out)
    }

    pub fn delete_mcp_server(&self, id: &str) -> DbResult<bool> {
        let conn = self
            .conn
            .lock()
            .map_err(|_| DbError::Io("Database lock is poisoned.".to_string()))?;
        let changed = conn.execute("DELETE FROM mcp_servers WHERE id = ?1", params![id])?;
        Ok(changed > 0)
    }

    /// Remember the tools an app just listed with this setup. An app that is
    /// no longer saved is skipped, and one that now lists nothing is forgotten.
    pub fn remember_mcp_tools(
        &self,
        server: &McpServerConfig,
        tools: &[crate::draft_context::KnownTool],
        at: DateTime<Utc>,
    ) -> DbResult<()> {
        let conn = self
            .conn
            .lock()
            .map_err(|_| DbError::Io("Database lock is poisoned.".to_string()))?;
        if tools.is_empty() {
            conn.execute(
                "DELETE FROM mcp_tools WHERE server_id = ?1",
                params![server.id],
            )?;
            return Ok(());
        }
        let tools = serde_json::to_string(tools)?;
        conn.execute(
            "INSERT INTO mcp_tools (server_id, setup, tools, checked_at)
             SELECT id, ?2, ?3, ?4 FROM mcp_servers WHERE id = ?1
             ON CONFLICT(server_id) DO UPDATE SET setup = excluded.setup,
               tools = excluded.tools, checked_at = excluded.checked_at",
            params![server.id, mcp_setup(server)?, tools, at.to_rfc3339()],
        )?;
        Ok(())
    }

    /// The remembered tools of these apps, by id. A list from another command
    /// or other arguments says nothing about the present one.
    pub fn remembered_mcp_tools(
        &self,
        servers: &[McpServerConfig],
    ) -> DbResult<HashMap<String, crate::draft_context::RememberedTools>> {
        let conn = self
            .conn
            .lock()
            .map_err(|_| DbError::Io("Database lock is poisoned.".to_string()))?;
        let mut stmt = conn.prepare(
            "SELECT tools, checked_at FROM mcp_tools WHERE server_id = ?1 AND setup = ?2",
        )?;
        let mut out = HashMap::new();
        for server in servers {
            let row: Option<(String, String)> = stmt
                .query_row(params![server.id, mcp_setup(server)?], |row| {
                    Ok((row.get(0)?, row.get(1)?))
                })
                .optional()?;
            let Some((tools, at)) = row else { continue };
            // A list this version cannot read is asked for again.
            if let (Ok(tools), Ok(at)) = (
                serde_json::from_str(&tools),
                DateTime::parse_from_rfc3339(&at),
            ) {
                out.insert(
                    server.id.clone(),
                    crate::draft_context::RememberedTools {
                        tools,
                        checked_at: at.with_timezone(&Utc),
                    },
                );
            }
        }
        Ok(out)
    }

    /// Record a project folder as recently used (local-only, no secrets).
    pub fn touch_known_folder(&self, path: &str) -> DbResult<()> {
        let trimmed = path.trim();
        if trimmed.is_empty() {
            return Err(DbError::Io("Folder path must not be empty.".to_string()));
        }
        let conn = self
            .conn
            .lock()
            .map_err(|_| DbError::Io("Database lock is poisoned.".to_string()))?;
        conn.execute(
            "INSERT INTO known_folders (path, last_used) VALUES (?1, ?2)
             ON CONFLICT(path) DO UPDATE SET last_used = excluded.last_used",
            params![trimmed, Utc::now().to_rfc3339()],
        )?;
        Ok(())
    }

    pub fn list_known_folders(&self, limit: i64) -> DbResult<Vec<String>> {
        let conn = self
            .conn
            .lock()
            .map_err(|_| DbError::Io("Database lock is poisoned.".to_string()))?;
        let mut stmt =
            conn.prepare("SELECT path FROM known_folders ORDER BY last_used DESC LIMIT ?1")?;
        let rows = stmt.query_map(params![limit.clamp(1, 100)], |row| row.get::<_, String>(0))?;
        rows.collect::<Result<Vec<_>, _>>().map_err(DbError::from)
    }
}

/// A fingerprint of what decides which tools an app has: its command and
/// arguments. These can hold a key, so they are not stored a second time.
fn mcp_setup(server: &McpServerConfig) -> DbResult<String> {
    use sha2::{Digest, Sha256};
    let setup = serde_json::to_vec(&(&server.command, &server.args))?;
    Ok(Sha256::digest(setup)
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect())
}

/// Whether a SQLite table already has a column (for idempotent migrations).
fn has_column(conn: &rusqlite::Connection, table: &str, column: &str) -> DbResult<bool> {
    let mut stmt = conn.prepare(&format!("PRAGMA table_info({table})"))?;
    let names: Vec<String> = stmt
        .query_map([], |row| row.get::<_, String>(1))?
        .collect::<Result<Vec<_>, _>>()?;
    Ok(names.iter().any(|n| n == column))
}

impl SqliteDb {
    // -- Schedules + watchers (Milestone 5, disabled-by-default) --------------

    pub fn upsert_schedule(&self, schedule: &Schedule) -> DbResult<()> {
        let errors = schedule.validate();
        if !errors.is_empty() {
            return Err(DbError::Io(format!(
                "Invalid schedule: {}",
                errors.join("; ")
            )));
        }
        self.upsert_definition("schedules", &schedule.id, &schedule.name, schedule)
    }

    pub fn get_schedule(&self, id: &str) -> DbResult<Option<Schedule>> {
        self.get_definition("schedules", id)
    }

    pub fn list_schedules(&self) -> DbResult<Vec<Schedule>> {
        self.list_definitions("schedules")
    }

    pub fn delete_schedule(&self, id: &str) -> DbResult<bool> {
        self.delete_settings(&crate::scheduler::trying_key(id))?;
        self.delete_definition("schedules", id)
    }

    pub fn upsert_watcher(&self, watcher: &crate::schedule::Watcher) -> DbResult<()> {
        self.save_watcher_if_unchanged(watcher, None)
    }

    /// Guard edits using the last definition the editor saw, when available.
    pub fn save_watcher_if_unchanged(
        &self,
        watcher: &crate::schedule::Watcher,
        expected: Option<&crate::schedule::Watcher>,
    ) -> DbResult<()> {
        let errors = watcher.validate();
        if !errors.is_empty() {
            return Err(DbError::Io(format!(
                "Invalid automation: {}",
                errors.join("; ")
            )));
        }
        if let Some(expected) = expected {
            // Keep the last poll. If it finishes while saving, check the settings
            // again and retry against the updated row, as for schedules.
            let mut saved = false;
            for _ in 0..5 {
                let Some(current) = self.get_watcher(&watcher.id)? else {
                    break;
                };
                if !current.same_settings(expected) {
                    break;
                }
                let mut next = watcher.clone();
                next.prepare_save(Some(&current));
                if self.record_watcher_check(&current, &next)? {
                    saved = true;
                    break;
                }
            }
            if !saved {
                return Err(DbError::Refused(
                    "This automation was changed meanwhile. Try again.".into(),
                ));
            }
        } else {
            self.upsert_definition("watchers", &watcher.id, &watcher.name, watcher)?;
        }
        if watcher.kind.records_first() {
            crate::watch_poll::forget_other_scopes(self, watcher)?;
        }
        Ok(())
    }

    /// Write scheduler bookkeeping only if the stored row still equals
    /// `before`; false when it changed meanwhile or was deleted.
    pub fn record_schedule_check(
        &self,
        before: &crate::schedule::Schedule,
        after: &crate::schedule::Schedule,
    ) -> DbResult<bool> {
        self.replace_definition_if_unchanged("schedules", &before.id, &after.name, before, after)
    }

    /// Poll bookkeeping must not resurrect deleted watchers or overwrite a
    /// configuration changed while `gh` was running.
    pub fn record_watcher_check(
        &self,
        before: &crate::schedule::Watcher,
        after: &crate::schedule::Watcher,
    ) -> DbResult<bool> {
        self.replace_definition_if_unchanged("watchers", &before.id, &after.name, before, after)
    }

    /// Compare-and-swap on a stored definition, comparing parsed values under
    /// one lock. Comparing JSON text would never match a row written by an
    /// older version (renamed or since-added fields), so its bookkeeping
    /// could never be recorded.
    fn replace_definition_if_unchanged<T>(
        &self,
        table: &str,
        id: &str,
        name: &str,
        before: &T,
        after: &T,
    ) -> DbResult<bool>
    where
        T: serde::Serialize + serde::de::DeserializeOwned + PartialEq,
    {
        let allowed = ["schedules", "watchers", "mcp_servers"];
        if !allowed.contains(&table) {
            return Err(DbError::Io("Unknown definition table.".to_string()));
        }
        let conn = self
            .conn
            .lock()
            .map_err(|_| DbError::Io("Database lock is poisoned.".into()))?;
        let stored: Option<String> = conn
            .query_row(
                &format!("SELECT definition FROM {table} WHERE id = ?1"),
                params![id],
                |row| row.get(0),
            )
            .optional()?;
        let current = stored.and_then(|definition| serde_json::from_str::<T>(&definition).ok());
        if current.as_ref() != Some(before) {
            return Ok(false);
        }
        conn.execute(
            &format!(
                "UPDATE {table} SET definition = ?1, name = ?2, updated_at = ?3 WHERE id = ?4"
            ),
            params![
                serde_json::to_string(after)?,
                name,
                Utc::now().to_rfc3339(),
                id
            ],
        )?;
        Ok(true)
    }

    pub fn get_watcher(&self, id: &str) -> DbResult<Option<crate::schedule::Watcher>> {
        self.get_definition("watchers", id)
    }

    pub fn list_watchers(&self) -> DbResult<Vec<crate::schedule::Watcher>> {
        self.list_definitions("watchers")
    }

    /// Remove a watcher and what it remembers (file names, revisions).
    pub fn delete_watcher(&self, id: &str) -> DbResult<bool> {
        if let Some(watcher) = self.get_watcher(id)? {
            crate::lookout::keep_memory(&*self.connection()?, &[watcher]);
        }
        let removed = self.delete_definition("watchers", id)?;
        self.delete_settings(&format!("watcher.{id}."))?;
        Ok(removed)
    }

    fn upsert_definition<T: serde::Serialize>(
        &self,
        table: &str,
        id: &str,
        name: &str,
        value: &T,
    ) -> DbResult<()> {
        let allowed = ["schedules", "watchers"];
        if !allowed.contains(&table) {
            return Err(DbError::Io("Unknown definition table.".to_string()));
        }
        let now = Utc::now();
        let definition = serde_json::to_string(value)?;
        let conn = self
            .conn
            .lock()
            .map_err(|_| DbError::Io("Database lock is poisoned.".to_string()))?;
        let existing_created: Option<String> = conn
            .query_row(
                &format!("SELECT created_at FROM {table} WHERE id = ?1"),
                params![id],
                |row| row.get(0),
            )
            .optional()?;
        let created_at = existing_created.unwrap_or_else(|| now.to_rfc3339());
        conn.execute(
            &format!(
                "INSERT INTO {table} (id, name, definition, created_at, updated_at)
                 VALUES (?1, ?2, ?3, ?4, ?5)
                 ON CONFLICT(id) DO UPDATE SET name = excluded.name, definition = excluded.definition, updated_at = excluded.updated_at"
            ),
            params![id, name, definition, created_at, now.to_rfc3339()],
        )?;
        Ok(())
    }

    fn get_definition<T: serde::de::DeserializeOwned>(
        &self,
        table: &str,
        id: &str,
    ) -> DbResult<Option<T>> {
        let allowed = ["schedules", "watchers"];
        if !allowed.contains(&table) {
            return Err(DbError::Io("Unknown definition table.".to_string()));
        }
        let conn = self
            .conn
            .lock()
            .map_err(|_| DbError::Io("Database lock is poisoned.".to_string()))?;
        let row: Option<String> = conn
            .query_row(
                &format!("SELECT definition FROM {table} WHERE id = ?1"),
                params![id],
                |row| row.get(0),
            )
            .optional()?;
        row.map(|definition| serde_json::from_str(&definition).map_err(DbError::from))
            .transpose()
    }

    fn list_definitions<T: serde::de::DeserializeOwned>(&self, table: &str) -> DbResult<Vec<T>> {
        let allowed = ["schedules", "watchers"];
        if !allowed.contains(&table) {
            return Err(DbError::Io("Unknown definition table.".to_string()));
        }
        let conn = self
            .conn
            .lock()
            .map_err(|_| DbError::Io("Database lock is poisoned.".to_string()))?;
        let mut stmt =
            conn.prepare(&format!("SELECT definition FROM {table} ORDER BY name ASC"))?;
        let rows = stmt.query_map([], |row| row.get::<_, String>(0))?;
        let mut out = Vec::new();
        for row in rows {
            let definition = row?;
            match serde_json::from_str::<T>(&definition) {
                Ok(value) => out.push(value),
                Err(e) => eprintln!("[orchevia] skipping corrupt {table} row: {e}"),
            }
        }
        Ok(out)
    }

    fn delete_definition(&self, table: &str, id: &str) -> DbResult<bool> {
        let allowed = ["schedules", "watchers"];
        if !allowed.contains(&table) {
            return Err(DbError::Io("Unknown definition table.".to_string()));
        }
        let conn = self
            .conn
            .lock()
            .map_err(|_| DbError::Io("Database lock is poisoned.".to_string()))?;
        let changed = conn.execute(&format!("DELETE FROM {table} WHERE id = ?1"), params![id])?;
        Ok(changed > 0)
    }

    // -- Notifications ---------------------------------------------------------

    pub fn push_notification(
        &self,
        kind: &str,
        title: &str,
        body: &str,
        run_id: Option<&str>,
    ) -> DbResult<i64> {
        let conn = self.connection()?;
        Ok(Self::push_notification_in(
            &conn, kind, title, body, run_id,
        )?)
    }

    fn push_notification_in(
        conn: &Connection,
        kind: &str,
        title: &str,
        body: &str,
        run_id: Option<&str>,
    ) -> rusqlite::Result<i64> {
        conn.execute(
            "INSERT INTO notifications (kind, title, body, run_id, created_at, read)
             VALUES (?1, ?2, ?3, ?4, ?5, 0)",
            params![
                kind,
                truncate_text(title, 200),
                truncate_text(body, 2000),
                run_id,
                Utc::now().to_rfc3339()
            ],
        )?;
        Ok(conn.last_insert_rowid())
    }

    pub fn list_notifications(&self, limit: i64, unread_only: bool) -> DbResult<Vec<Notification>> {
        let conn = self
            .conn
            .lock()
            .map_err(|_| DbError::Io("Database lock is poisoned.".to_string()))?;
        // A question that somebody answered, wherever they did, asks nothing any
        // more. A run that waits again has a newer one, and one that waits for a
        // run below it has nothing to answer itself.
        conn.execute(
            "UPDATE notifications SET read = 1
             WHERE read = 0 AND kind = 'approval' AND run_id IS NOT NULL
               AND (NOT EXISTS (SELECT 1 FROM runs
                      WHERE runs.id = notifications.run_id AND runs.status = 'paused'
                        AND (json_extract(runs.execution_json, '$.childPause') IS NULL
                          OR json_extract(runs.execution_json, '$.questionsPause') IS NOT NULL))
                 OR EXISTS (SELECT 1 FROM notifications AS newer
                      WHERE newer.kind = 'approval' AND newer.run_id = notifications.run_id
                        AND newer.id > notifications.id))",
            [],
        )?;
        let sql = if unread_only {
            "SELECT id, kind, title, body, run_id, created_at, read FROM notifications WHERE read = 0 ORDER BY id DESC LIMIT ?1"
        } else {
            "SELECT id, kind, title, body, run_id, created_at, read FROM notifications ORDER BY id DESC LIMIT ?1"
        };
        let mut stmt = conn.prepare(sql)?;
        let rows = stmt.query_map(params![limit.clamp(1, 200)], |row| {
            Ok((
                row.get::<_, i64>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, String>(2)?,
                row.get::<_, String>(3)?,
                row.get::<_, Option<String>>(4)?,
                row.get::<_, String>(5)?,
                row.get::<_, i64>(6)?,
            ))
        })?;
        let mut out = Vec::new();
        for row in rows {
            let (id, kind, title, body, run_id, created_at, read) = row?;
            out.push(Notification {
                id,
                kind,
                title,
                body,
                run_id,
                created_at: created_at.parse().unwrap_or_else(|_| Utc::now()),
                read: read != 0,
            });
        }
        // Retention: keep the table bounded.
        let _ = conn.execute(
            "DELETE FROM notifications WHERE id NOT IN (SELECT id FROM notifications ORDER BY id DESC LIMIT 500)",
            [],
        );
        Ok(out)
    }

    pub fn mark_notification_read(&self, id: i64) -> DbResult<()> {
        let conn = self
            .conn
            .lock()
            .map_err(|_| DbError::Io("Database lock is poisoned.".to_string()))?;
        conn.execute(
            "UPDATE notifications SET read = 1 WHERE id = ?1",
            params![id],
        )?;
        Ok(())
    }

    /// Say something else in an item that is there already, such as that its
    /// problem is gone. `read` marks it as seen; otherwise that stays as it is.
    /// The number of a deleted item can come back, so the kind must fit too.
    pub(crate) fn rewrite_notification(
        &self,
        (id, kind): (i64, &str),
        title: &str,
        body: &str,
        read: bool,
    ) -> DbResult<()> {
        let conn = self
            .conn
            .lock()
            .map_err(|_| DbError::Io("Database lock is poisoned.".to_string()))?;
        conn.execute(
            "UPDATE notifications SET title = ?2, body = ?3, read = max(read, ?4)
             WHERE id = ?1 AND kind = ?5",
            params![
                id,
                truncate_text(title, 200),
                truncate_text(body, 2000),
                read,
                kind
            ],
        )?;
        Ok(())
    }

    pub(crate) fn delete_notification(&self, id: i64, kind: &str) -> DbResult<()> {
        let conn = self
            .conn
            .lock()
            .map_err(|_| DbError::Io("Database lock is poisoned.".to_string()))?;
        conn.execute(
            "DELETE FROM notifications WHERE id = ?1 AND kind = ?2",
            params![id, kind],
        )?;
        Ok(())
    }

    pub fn mark_all_notifications_read(&self) -> DbResult<()> {
        let conn = self
            .conn
            .lock()
            .map_err(|_| DbError::Io("Database lock is poisoned.".to_string()))?;
        conn.execute("UPDATE notifications SET read = 1", [])?;
        Ok(())
    }

    // -- Settings ---------------------------------------------------------------

    /// Claim before dispatch, including for non-transactional tool calls.
    /// A crash between claim and receipt is an unknown outcome, never a retry.
    pub fn claim_browser_request(&self, id: &str, expires: i64, now: i64) -> DbResult<bool> {
        let mut conn = self
            .conn
            .lock()
            .map_err(|_| DbError::Io("Database lock is poisoned.".into()))?;
        let tx = conn.transaction()?;
        tx.execute_batch("CREATE TABLE IF NOT EXISTS browser_requests (id TEXT PRIMARY KEY, expires INTEGER NOT NULL); CREATE INDEX IF NOT EXISTS browser_expiry ON browser_requests(expires);
            CREATE TABLE IF NOT EXISTS browser_edits (id TEXT PRIMARY KEY REFERENCES browser_requests(id) ON DELETE CASCADE, stamp TEXT NOT NULL);")?;
        tx.execute(
            "DELETE FROM browser_requests WHERE expires < ?1",
            params![now - 86400000],
        )?;
        let claimed = tx.execute(
            "INSERT OR IGNORE INTO browser_requests VALUES (?1,?2)",
            params![id, expires],
        )?;
        tx.commit()?;
        Ok(claimed == 1)
    }

    /// A later queued edit may use only the exact record left by its
    /// predecessor. The receipt contains a fingerprint, never the content.
    pub fn record_browser_edit(&self, id: &str, stamp: &str) -> DbResult<()> {
        let conn = self
            .conn
            .lock()
            .map_err(|_| DbError::Io("Database lock is poisoned.".into()))?;
        conn.execute(
            "INSERT INTO browser_edits (id, stamp) VALUES (?1, ?2)",
            params![id, stamp],
        )?;
        Ok(())
    }

    pub fn browser_edit_matches(&self, id: &str, stamp: &str) -> DbResult<bool> {
        let conn = self
            .conn
            .lock()
            .map_err(|_| DbError::Io("Database lock is poisoned.".into()))?;
        Ok(conn.query_row(
            "SELECT EXISTS(SELECT 1 FROM browser_edits WHERE id=?1 AND stamp=?2)",
            params![id, stamp],
            |row| row.get(0),
        )?)
    }

    pub fn get_setting(&self, key: &str) -> DbResult<Option<String>> {
        let conn = self
            .conn
            .lock()
            .map_err(|_| DbError::Io("Database lock is poisoned.".to_string()))?;
        conn.query_row(
            "SELECT value FROM settings WHERE key = ?1",
            params![key],
            |row| row.get(0),
        )
        .optional()
        .map_err(DbError::from)
    }

    pub fn set_setting(&self, key: &str, value: &str) -> DbResult<()> {
        let conn = self
            .conn
            .lock()
            .map_err(|_| DbError::Io("Database lock is poisoned.".to_string()))?;
        let write = "INSERT INTO settings (key, value) VALUES (?1, ?2)
             ON CONFLICT(key) DO UPDATE SET value = excluded.value";
        if FOR_EVERY_AGENT.contains(&key) {
            let read = "SELECT value FROM settings WHERE key = ?1";
            let before: Option<String> =
                conn.query_row(read, [key], |row| row.get(0)).optional()?;
            if before.as_deref() != Some(value) {
                conn.execute(write, params![AGENTS_CHANGED, Utc::now().to_rfc3339()])?;
            }
        }
        conn.execute(write, params![key, value])?;
        Ok(())
    }

    /// Write some settings and remove `gone`, all or nothing.
    pub(crate) fn replace_settings(
        &self,
        values: &[(String, String)],
        gone: Option<&str>,
    ) -> DbResult<()> {
        let mut conn = self
            .conn
            .lock()
            .map_err(|_| DbError::Io("Database lock is poisoned.".to_string()))?;
        let tx = conn.transaction()?;
        for (key, value) in values {
            tx.execute(
                "INSERT INTO settings (key, value) VALUES (?1, ?2)
                 ON CONFLICT(key) DO UPDATE SET value = excluded.value",
                params![key, value],
            )?;
        }
        tx.execute("DELETE FROM settings WHERE key = ?1", params![gone])?;
        tx.commit()?;
        Ok(())
    }

    /// Read a setting and write what `change` makes of it, with nobody in
    /// between.
    pub(crate) fn change_setting<R>(
        &self,
        key: &str,
        change: impl FnOnce(Option<&str>) -> (String, R),
    ) -> DbResult<R> {
        let mut conn = self
            .conn
            .lock()
            .map_err(|_| DbError::Io("Database lock is poisoned.".to_string()))?;
        let tx = conn.transaction()?;
        let before: Option<String> = tx
            .query_row("SELECT value FROM settings WHERE key = ?1", [key], |row| {
                row.get(0)
            })
            .optional()?;
        let (after, result) = change(before.as_deref());
        tx.execute(
            "INSERT INTO settings (key, value) VALUES (?1, ?2)
             ON CONFLICT(key) DO UPDATE SET value = excluded.value",
            params![key, after],
        )?;
        tx.commit()?;
        Ok(result)
    }

    /// What a person decided about one approval of a workflow, newest first.
    /// Decisions that were carried over, went on by themselves or were only
    /// practice are none.
    pub(crate) fn approval_decisions(
        &self,
        workflow_id: &str,
        node_id: &str,
        limit: usize,
    ) -> DbResult<Vec<crate::standing::Decision>> {
        let conn = self
            .conn
            .lock()
            .map_err(|_| DbError::Io("Database lock is poisoned.".to_string()))?;
        let mut stmt = conn.prepare(
            "SELECT n.run_id, n.status, n.stdout, n.id, n.structured_json FROM node_results n
             JOIN runs r ON r.id = n.run_id
             WHERE r.workflow_id = ?1 AND n.node_id = ?2 AND n.status IN ('approved', 'rejected')
               AND json_extract(n.structured_json, '$.reusedFrom') IS NULL
               AND json_extract(n.structured_json, '$.standing') IS NULL
               AND COALESCE(json_extract(r.execution_json, '$.options.dryRun'), 0) = 0
               AND COALESCE(json_extract(r.execution_json, '$.options.rehearsal'), 0) = 0
             ORDER BY n.id DESC LIMIT ?3",
        )?;
        let rows = stmt.query_map(params![workflow_id, node_id, limit as i64], |row| {
            Ok(crate::standing::Decision {
                run_id: row.get(0)?,
                approved: row.get::<_, String>(1)? == "approved",
                note: row.get(2)?,
                id: row.get(3)?,
                asked: crate::standing::asked_in(&row.get::<_, String>(4)?),
            })
        })?;
        Ok(rows.collect::<Result<_, _>>()?)
    }

    /// What is noted with the last yes at each approval of this run, and of
    /// those that belong to the same first one.
    pub(crate) fn all_yes(&self, run_id: &str) -> DbResult<Vec<String>> {
        let first = self.first_run(run_id)?;
        let conn = self.connection()?;
        let sql = "WITH RECURSIVE tree(id) AS (
               SELECT ?1 UNION
               SELECT runs.id FROM runs JOIN tree ON runs.parent_run_id = tree.id)
             SELECT n.structured_json, max(n.id) FROM node_results n
             JOIN tree ON tree.id = n.run_id
             WHERE n.status = 'approved'
               AND json_extract(n.structured_json, '$.reusedFrom') IS NULL
             GROUP BY n.run_id, n.node_id";
        let mut found = conn.prepare(sql)?;
        let rows = found.query_map(params![first], |row| row.get(0))?;
        Ok(rows.collect::<Result<_, _>>()?)
    }

    /// The runs that this approval let go on by itself since then, and how
    /// they are.
    pub(crate) fn runs_that_passed(
        &self,
        workflow_id: &str,
        node_id: &str,
        since: &str,
    ) -> DbResult<Vec<(String, String)>> {
        let conn = self
            .conn
            .lock()
            .map_err(|_| DbError::Io("Database lock is poisoned.".to_string()))?;
        let mut stmt = conn.prepare(
            "SELECT DISTINCT r.id, r.status FROM node_results n JOIN runs r ON r.id = n.run_id
             WHERE r.workflow_id = ?1 AND n.node_id = ?2 AND n.status = 'approved'
               AND json_extract(n.structured_json, '$.standing.since') = ?3",
        )?;
        let rows = stmt.query_map(params![workflow_id, node_id, since], |row| {
            Ok((row.get(0)?, row.get(1)?))
        })?;
        Ok(rows.collect::<Result<_, _>>()?)
    }

    /// Tests: a disk that takes no more settings whose name ends in `end`.
    #[cfg(test)]
    pub(crate) fn refuse_settings(&self, end: &str) {
        let sql = format!(
            "DROP TRIGGER IF EXISTS refuse; CREATE TEMP TRIGGER refuse BEFORE INSERT ON settings
             WHEN NEW.key LIKE '%{end}' BEGIN SELECT RAISE(ABORT, 'disk is full'); END;"
        );
        let conn = self.connection().expect("open");
        conn.execute_batch(&sql).expect("trigger");
    }

    /// Tests: a run that started and ended earlier than now.
    #[cfg(test)]
    pub(crate) fn move_run_back(&self, id: &str, by: chrono::Duration) {
        let run = self.get_run(id).expect("read").expect("run");
        let back = |at: DateTime<Utc>| (at - by).to_rfc3339();
        self.conn
            .lock()
            .expect("lock")
            .execute(
                "UPDATE runs SET started_at = ?1, finished_at = ?2 WHERE id = ?3",
                params![back(run.started_at), run.finished_at.map(back), id],
            )
            .expect("move");
    }

    /// Remove every setting whose name starts with `prefix`.
    pub fn delete_settings(&self, prefix: &str) -> DbResult<()> {
        let conn = self
            .conn
            .lock()
            .map_err(|_| DbError::Io("Database lock is poisoned.".to_string()))?;
        conn.execute(
            "DELETE FROM settings WHERE substr(key, 1, length(?1)) = ?1",
            params![prefix],
        )?;
        Ok(())
    }

    /// The settings whose name starts with `prefix`, without it, by name.
    pub(crate) fn settings_below(&self, prefix: &str) -> DbResult<Vec<(String, String)>> {
        let conn = self.connection()?;
        let mut stmt = conn.prepare(
            "SELECT substr(key, length(?1) + 1), value FROM settings
             WHERE substr(key, 1, length(?1)) = ?1 ORDER BY key",
        )?;
        let rows = stmt.query_map([prefix], |row| Ok((row.get(0)?, row.get(1)?)))?;
        Ok(rows.collect::<Result<_, _>>()?)
    }

    pub fn get_notification_prefs(&self) -> DbResult<NotificationPrefs> {
        match self.get_setting("notifications.prefs")? {
            Some(raw) => serde_json::from_str(&raw).map_err(DbError::from),
            None => Ok(NotificationPrefs::default()),
        }
    }

    pub fn set_notification_prefs(&self, prefs: &NotificationPrefs) -> DbResult<()> {
        self.set_setting("notifications.prefs", &serde_json::to_string(prefs)?)
    }
}

fn truncate_text(text: &str, max: usize) -> String {
    if text.chars().count() > max {
        text.chars().take(max).collect()
    } else {
        text.to_string()
    }
}

impl SqliteDb {
    // -- Memory, generations, user templates (Milestone 6) ---------------------

    pub fn upsert_preference(&self, pref: &crate::memory::Preference) -> DbResult<()> {
        self.import_preferences(std::slice::from_ref(pref))
            .map(|_| ())
    }

    pub fn import_preferences(&self, preferences: &[crate::memory::Preference]) -> DbResult<usize> {
        if preferences.len() > 200 {
            return Err(DbError::Io("Too many preferences (max 200).".into()));
        }
        let mut keys = std::collections::HashSet::new();
        for pref in preferences {
            crate::memory::validate_preference(pref).map_err(DbError::Io)?;
            if !keys.insert(&pref.key) {
                return Err(DbError::Io("Duplicate preference key in import.".into()));
            }
        }
        let mut conn = self
            .conn
            .lock()
            .map_err(|_| DbError::Io("Database lock is poisoned.".into()))?;
        let transaction = conn.transaction()?;
        for pref in preferences {
            let prior: Option<String> = transaction
                .query_row(
                    "SELECT scope FROM preferences WHERE key = ?1",
                    params![pref.key],
                    |row| row.get(0),
                )
                .optional()?;
            if prior.as_ref().is_some_and(|scope| {
                scope != &pref.scope
                    && (scope.starts_with("repo:") || pref.scope.starts_with("repo:"))
            }) {
                return Err(DbError::Io(
                    "Project preference key collision; nothing imported.".into(),
                ));
            }
            transaction.execute(
                "INSERT INTO preferences (key, scope, value, source, enabled, note, updated_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)
                 ON CONFLICT(key) DO UPDATE SET scope = excluded.scope, value = excluded.value, source = excluded.source, enabled = excluded.enabled, note = excluded.note, updated_at = excluded.updated_at",
                params![pref.key, pref.scope, serde_json::to_string(&pref.value)?, pref.source, i64::from(pref.enabled), pref.note, Utc::now().to_rfc3339()],
            )?;
        }
        transaction.commit()?;
        Ok(preferences.len())
    }

    pub fn list_preferences(&self) -> DbResult<Vec<crate::memory::Preference>> {
        let conn = self
            .conn
            .lock()
            .map_err(|_| DbError::Io("Database lock is poisoned.".to_string()))?;
        let mut stmt = conn.prepare(
            "SELECT key, scope, value, source, enabled, note FROM preferences ORDER BY key ASC",
        )?;
        let rows = stmt.query_map([], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, String>(2)?,
                row.get::<_, String>(3)?,
                row.get::<_, i64>(4)?,
                row.get::<_, String>(5)?,
            ))
        })?;
        let mut out = Vec::new();
        for row in rows {
            let (key, scope, value, source, enabled, note) = row?;
            let value: serde_json::Value = serde_json::from_str(&value).map_err(|e| {
                rusqlite::Error::FromSqlConversionFailure(
                    2,
                    rusqlite::types::Type::Text,
                    Box::new(e),
                )
            })?;
            out.push(crate::memory::Preference {
                key,
                scope,
                value,
                source,
                enabled: enabled != 0,
                note,
            });
        }
        Ok(out)
    }

    pub fn delete_preference(&self, key: &str) -> DbResult<bool> {
        let conn = self
            .conn
            .lock()
            .map_err(|_| DbError::Io("Database lock is poisoned.".to_string()))?;
        let changed = conn.execute("DELETE FROM preferences WHERE key = ?1", params![key])?;
        Ok(changed > 0)
    }

    pub fn reset_memory(&self) -> DbResult<()> {
        let conn = self
            .conn
            .lock()
            .map_err(|_| DbError::Io("Database lock is poisoned.".to_string()))?;
        conn.execute("DELETE FROM preferences", [])?;
        conn.execute("DELETE FROM observation_counts", [])?;
        Ok(())
    }

    pub fn observation_count(&self, counter_key: &str) -> DbResult<u32> {
        let conn = self
            .conn
            .lock()
            .map_err(|_| DbError::Io("Database lock is poisoned.".to_string()))?;
        let count: Option<i64> = conn
            .query_row(
                "SELECT count FROM observation_counts WHERE key = ?1",
                params![counter_key],
                |row| row.get(0),
            )
            .optional()?;
        Ok(count.unwrap_or(0).max(0) as u32)
    }

    pub fn bump_observation(&self, counter_key: &str) -> DbResult<u32> {
        let conn = self
            .conn
            .lock()
            .map_err(|_| DbError::Io("Database lock is poisoned.".to_string()))?;
        conn.execute(
            "INSERT INTO observation_counts (key, count) VALUES (?1, 1)
             ON CONFLICT(key) DO UPDATE SET count = count + 1",
            params![counter_key],
        )?;
        let count: i64 = conn.query_row(
            "SELECT count FROM observation_counts WHERE key = ?1",
            params![counter_key],
            |row| row.get(0),
        )?;
        Ok(count.max(0) as u32)
    }

    pub fn record_generation(
        &self,
        id: &str,
        goal: &str,
        generator_profile: &str,
        proposal_json: &str,
        status: &str,
    ) -> DbResult<()> {
        let conn = self
            .conn
            .lock()
            .map_err(|_| DbError::Io("Database lock is poisoned.".to_string()))?;
        conn.execute(
            "INSERT INTO generations (id, goal, generator_profile, proposal_json, status, created_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
            params![id, goal, generator_profile, proposal_json, status, Utc::now().to_rfc3339()],
        )?;
        // Retention: keep history bounded (configurable via settings).
        let keep: i64 = self
            .get_setting_inner(&conn, "history.generations")
            .and_then(|v| v.parse().ok())
            .unwrap_or(100)
            .clamp(10, 1000);
        conn.execute(
            "DELETE FROM generations WHERE id NOT IN (SELECT id FROM generations ORDER BY created_at DESC LIMIT ?1)",
            params![keep],
        )?;
        Ok(())
    }

    /// Change a recorded generation's status. Returns false for an unknown id.
    pub fn update_generation_status(&self, id: &str, status: &str) -> DbResult<bool> {
        let conn = self
            .conn
            .lock()
            .map_err(|_| DbError::Io("Database lock is poisoned.".to_string()))?;
        let changed = conn.execute(
            "UPDATE generations SET status = ?2 WHERE id = ?1",
            params![id, status],
        )?;
        Ok(changed > 0)
    }

    pub fn list_generations(&self, limit: i64) -> DbResult<Vec<StoredGeneration>> {
        let conn = self
            .conn
            .lock()
            .map_err(|_| DbError::Io("Database lock is poisoned.".to_string()))?;
        let mut stmt = conn.prepare(
            "SELECT id, goal, generator_profile, proposal_json, status, created_at
             FROM generations ORDER BY created_at DESC LIMIT ?1",
        )?;
        let rows = stmt.query_map(params![limit.clamp(1, 200)], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, String>(2)?,
                row.get::<_, String>(3)?,
                row.get::<_, String>(4)?,
                row.get::<_, String>(5)?,
            ))
        })?;
        let mut out = Vec::new();
        for row in rows {
            let (id, goal, generator_profile, proposal_json, status, created_at) = row?;
            out.push(StoredGeneration {
                id,
                goal,
                generator_profile,
                proposal_json,
                status,
                created_at: created_at.parse().unwrap_or_else(|_| Utc::now()),
            });
        }
        Ok(out)
    }

    pub fn upsert_user_template(&self, template: &crate::templates::Template) -> DbResult<()> {
        let errors = template.validate();
        if !errors.is_empty() {
            return Err(DbError::Io(format!(
                "Invalid template: {}",
                errors.join("; ")
            )));
        }
        let now = Utc::now();
        let definition = serde_json::to_string(template)?;
        let conn = self
            .conn
            .lock()
            .map_err(|_| DbError::Io("Database lock is poisoned.".to_string()))?;
        let existing_created: Option<String> = conn
            .query_row(
                "SELECT created_at FROM user_templates WHERE id = ?1",
                params![template.id],
                |row| row.get(0),
            )
            .optional()?;
        let created_at = existing_created.unwrap_or_else(|| now.to_rfc3339());
        conn.execute(
            "INSERT INTO user_templates (id, name, definition, created_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5)
             ON CONFLICT(id) DO UPDATE SET name = excluded.name, definition = excluded.definition, updated_at = excluded.updated_at",
            params![template.id, template.name, definition, created_at, now.to_rfc3339()],
        )?;
        Ok(())
    }

    pub fn list_user_templates(&self) -> DbResult<Vec<crate::templates::Template>> {
        let conn = self
            .conn
            .lock()
            .map_err(|_| DbError::Io("Database lock is poisoned.".to_string()))?;
        let mut stmt = conn.prepare("SELECT definition FROM user_templates ORDER BY name ASC")?;
        let rows = stmt.query_map([], |row| row.get::<_, String>(0))?;
        let mut out = Vec::new();
        for row in rows {
            let definition = row?;
            match serde_json::from_str::<crate::templates::Template>(&definition) {
                Ok(template) => out.push(template),
                Err(e) => eprintln!("[orchevia] skipping corrupt user_templates row: {e}"),
            }
        }
        Ok(out)
    }

    pub fn delete_user_template(&self, id: &str) -> DbResult<bool> {
        let conn = self
            .conn
            .lock()
            .map_err(|_| DbError::Io("Database lock is poisoned.".to_string()))?;
        let changed = conn.execute("DELETE FROM user_templates WHERE id = ?1", params![id])?;
        Ok(changed > 0)
    }

    fn get_setting_inner(&self, conn: &rusqlite::Connection, key: &str) -> Option<String> {
        conn.query_row(
            "SELECT value FROM settings WHERE key = ?1",
            params![key],
            |row| row.get(0),
        )
        .optional()
        .ok()
        .flatten()
    }
}

/// A recorded workflow-generation proposal.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StoredGeneration {
    pub id: String,
    pub goal: String,
    pub generator_profile: String,
    pub proposal_json: String,
    /// proposed | accepted | discarded | failed
    pub status: String,
    pub created_at: DateTime<Utc>,
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The list is read every few seconds: it may not sort the whole history.
    #[test]
    fn the_newest_runs_come_from_an_index_in_order() {
        let db = SqliteDb::open_in_memory().unwrap();
        let conn = db.conn.lock().unwrap();
        let mut plan = conn
            .prepare(&format!("EXPLAIN QUERY PLAN {}", run_rows_sql(OWN_RUNS)))
            .unwrap();
        let steps: Vec<String> = plan
            .query_map(params![100, None::<&str>], |row| row.get(3))
            .unwrap()
            .collect::<Result<_, _>>()
            .unwrap();
        assert!(
            steps
                .iter()
                .any(|step| step.contains("USING INDEX idx_runs_recent")),
            "{steps:?}"
        );
        // The one sort is that of the last question of a run that waits.
        assert!(
            !steps
                .iter()
                .any(|step| step.contains("TEMP B-TREE FOR ORDER BY")),
            "{steps:?}"
        );
    }

    #[test]
    fn a_deleted_sample_does_not_come_back_at_the_next_start() {
        let db = SqliteDb::open_in_memory().unwrap();
        let all = || db.list_workflows().unwrap();
        db.add_first_sample().unwrap();
        assert_eq!(all().len(), 1);
        db.delete_workflow(&all()[0].id).unwrap();
        db.add_first_sample().unwrap();
        assert!(all().is_empty());
    }

    #[test]
    fn a_sample_that_was_deleted_before_an_update_does_not_come_back() {
        let count = |db: &SqliteDb| db.list_workflows().unwrap().len();
        // 1.3.0 noted its version, but not that it had added the sample.
        let db = SqliteDb::open_in_memory().unwrap();
        db.set_setting("app.lastVersion", "1.3.0").unwrap();
        crate::backup::remember_version(&db, "1.3.1");
        db.add_first_sample().unwrap();
        assert_eq!(count(&db), 0);
        // A new installation, also when a command came before the app.
        let db = SqliteDb::open_in_memory().unwrap();
        crate::backup::remember_version(&db, "1.3.1");
        crate::backup::remember_version(&db, "1.3.1");
        db.add_first_sample().unwrap();
        assert_eq!(count(&db), 1);
    }

    #[test]
    fn a_person_with_own_workflows_gets_no_sample_after_an_update() {
        let db = SqliteDb::open_in_memory().unwrap();
        let mut own = crate::workflow::sample_workflow();
        own.id = "own".into();
        db.upsert_workflow(&own).unwrap();
        db.add_first_sample().unwrap();
        db.delete_workflow("own").unwrap();
        db.add_first_sample().unwrap();
        assert!(db.list_workflows().unwrap().is_empty());
    }

    #[test]
    fn generation_status_changes_in_place() {
        let db = SqliteDb::open_in_memory().unwrap();
        db.record_generation("g1", "goal", "p", "{}", "proposed")
            .unwrap();
        assert!(db.update_generation_status("g1", "accepted").unwrap());
        assert!(!db.update_generation_status("missing", "accepted").unwrap());
        let generations = db.list_generations(10).unwrap();
        assert_eq!(generations.len(), 1);
        assert_eq!(generations[0].status, "accepted");
    }
    use crate::workflow::{Edge, Node, NodeConfig, NodeKind, Position, CURRENT_SCHEMA_VERSION};

    #[test]
    fn v011_review_recovery_refuses_legacy_runs_without_a_snapshot() {
        let db = std::sync::Arc::new(SqliteDb::open_in_memory().unwrap());
        let wf = sample_workflow("legacy-recovery");
        db.upsert_workflow(&wf).unwrap();
        db.create_run("legacy", &wf.id, &Default::default())
            .unwrap();
        db.conn
            .lock()
            .unwrap()
            .execute(
                "UPDATE runs SET workflow_definition=NULL WHERE id='legacy'",
                [],
            )
            .unwrap();
        db.finish_run("legacy", RunStatus::Failed).unwrap();
        let engine = crate::engine::Engine::new(db, Default::default());
        assert!(engine.preview_recovery("legacy").is_err());
        assert!(engine
            .recover_run("legacy", "child", &Default::default(), "", "legacy-request")
            .is_err());
    }

    #[test]
    fn v011_review_measured_results_have_real_intervals() {
        let db = SqliteDb::open_in_memory().unwrap();
        let wf = sample_workflow("timing");
        db.upsert_workflow(&wf).unwrap();
        db.create_run("timing", &wf.id, &Default::default())
            .unwrap();
        db.record_node_result(NewNodeResult {
            duration_ms: 30_000,
            ..NewNodeResult::simple("timing", "git", "succeeded", Some(0), None)
        })
        .unwrap();
        let row = db.list_node_results("timing").unwrap().remove(0);
        assert_eq!(
            (row.finished_at.unwrap() - row.started_at).num_milliseconds(),
            30_000
        );
    }

    fn sample_workflow(id: &str) -> Workflow {
        Workflow {
            schema_version: CURRENT_SCHEMA_VERSION,
            id: id.to_string(),
            name: format!("Workflow {id}"),
            inputs: Vec::new(),
            defaults: None,
            limits: None,
            nodes: vec![Node {
                id: "start".into(),
                kind: NodeKind::Start,
                position: Position::default(),
                config: NodeConfig::default(),
                label: None,
            }],
            edges: vec![Edge {
                id: "e1".into(),
                source: "start".into(),
                target: "start".into(),
                label: None,
            }],
        }
    }

    #[test]
    fn preference_import_is_atomic_and_project_collisions_are_refused() {
        let db = SqliteDb::open_in_memory().unwrap();
        let p = crate::memory::Preference {
            key: "example".into(),
            scope: "*".into(),
            value: serde_json::json!("safe"),
            source: "manual".into(),
            enabled: true,
            note: String::new(),
        };
        let bad = crate::memory::Preference {
            key: "second".into(),
            value: serde_json::json!("bearer value"),
            ..p.clone()
        };
        assert!(db.import_preferences(&[p.clone(), bad]).is_err());
        assert!(db.list_preferences().unwrap().is_empty());
        db.import_preferences(&[p]).unwrap();
        let scope = "repo:/project-a";
        let a = crate::memory::Preference {
            key: crate::memory::project_key(scope, "testCommand").unwrap(),
            scope: scope.into(),
            value: serde_json::json!("make test"),
            source: "manual".into(),
            enabled: true,
            note: String::new(),
        };
        db.upsert_preference(&a).unwrap();
        let b = crate::memory::Preference {
            scope: "repo:/project-b".into(),
            ..a.clone()
        };
        assert!(db.upsert_preference(&b).is_err());
        assert_eq!(db.list_preferences().unwrap().len(), 2);
    }

    #[test]
    fn direct_run_lookup_retains_snapshot_beyond_recent_list() {
        let db = SqliteDb::open_in_memory().unwrap();
        let wf = sample_workflow("snapshots");
        db.upsert_workflow(&wf).unwrap();
        db.create_run_with_workflow("original-run", &wf, &std::collections::HashMap::new())
            .unwrap();
        for i in 0..105 {
            db.create_run_with_workflow(
                &format!("recent-{i}"),
                &wf,
                &std::collections::HashMap::new(),
            )
            .unwrap();
        }
        let mut edited = wf.clone();
        edited.name = "Edited later".into();
        db.upsert_workflow(&edited).unwrap();
        assert_eq!(db.list_runs(100).unwrap().len(), 100);
        assert!(db.get_run("original-run").unwrap().is_some());
        assert_eq!(db.get_run_workflow("original-run").unwrap(), Some(wf));
        assert!(db.get_run("missing").unwrap().is_none());
    }

    #[test]
    fn workflow_crud_round_trip() {
        let db = SqliteDb::open_in_memory().expect("open");
        let wf = sample_workflow("wf-1");
        let stored = db.upsert_workflow(&wf).expect("upsert");
        assert_eq!(stored.id, "wf-1");
        let fetched = db.get_workflow("wf-1").expect("get").expect("exists");
        assert_eq!(fetched.definition, wf);
        let list = db.list_workflows().expect("list");
        assert_eq!(list.len(), 1);
        assert!(db.delete_workflow("wf-1").expect("delete"));
        assert!(db.get_workflow("wf-1").expect("get").is_none());
    }

    #[test]
    fn poisoned_database_lock_returns_an_error_instead_of_panicking() {
        let db = SqliteDb::open_in_memory().expect("open");
        let poisoned = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            let _guard = db.conn.lock().expect("initial lock");
            panic!("simulate poisoned lock");
        }));
        assert!(poisoned.is_err());
        assert!(
            matches!(db.list_workflows(), Err(DbError::Io(message)) if message == "Database lock is poisoned.")
        );
    }

    #[test]
    fn workflow_deletion_refuses_running_and_paused_runs() {
        for status in [RunStatus::Running, RunStatus::Paused] {
            let db = SqliteDb::open_in_memory().expect("open");
            db.upsert_workflow(&sample_workflow("wf-active"))
                .expect("workflow");
            db.create_run("run-active", "wf-active", &std::collections::HashMap::new())
                .expect("run");
            db.finish_run("run-active", status).expect("status");
            assert!(db.delete_workflow("wf-active").is_err());
            assert!(db.get_run("run-active").expect("run").is_some());
            db.finish_run("run-active", RunStatus::Cancelled)
                .expect("cancel");
            assert!(db.delete_workflow("wf-active").expect("delete"));
            assert!(db.get_run("run-active").expect("cascade").is_none());
        }
    }

    #[test]
    fn run_search_reaches_every_run_by_name_input_status_and_workflow() {
        let db = SqliteDb::open_in_memory().expect("open");
        let mut first = sample_workflow("wf-1");
        first.name = "Übersicht am Morgen".into();
        db.upsert_workflow(&first).expect("workflow");
        let mut second = sample_workflow("wf-2");
        second.name = "Release notes".into();
        db.upsert_workflow(&second).expect("workflow");
        let add = |id: &str, workflow: &str, ticket: &str, status: RunStatus| {
            let inputs = std::collections::HashMap::from([("ticket".into(), ticket.into())]);
            db.create_run(id, workflow, &inputs).expect("run");
            db.finish_run(id, status).expect("status");
        };
        add("run-old", "wf-1", "ABC-1 100%_done", RunStatus::Failed);
        for i in 0..120 {
            add(&format!("run-{i}"), "wf-2", "none", RunStatus::Succeeded);
        }
        add("run-wait", "wf-2", "ABC-2", RunStatus::Paused);
        // The name a run had stays searchable after the workflow is renamed.
        first.name = "Daily overview".into();
        db.upsert_workflow(&first).expect("rename");

        let find = |text: &str, status: &str, workflow: &str, limit: i64| -> Vec<String> {
            db.search_runs(&RunFilter {
                text: text.into(),
                status: status.into(),
                workflow_id: workflow.into(),
                limit,
            })
            .expect("search")
            .into_iter()
            .map(|run| run.id)
            .collect()
        };
        assert_eq!(find("abc", "", "", 100), ["run-wait", "run-old"]);
        assert_eq!(find("  ÜBERSICHT  abc-1 ", "", "", 100), ["run-old"]);
        assert_eq!(find("daily", "", "", 100), ["run-old"]);
        assert_eq!(find("100%_", "", "", 100), ["run-old"]);
        assert_eq!(find("run-wait", "", "", 100), ["run-wait"]);
        assert_eq!(find("", "failed", "", 100), ["run-old"]);
        assert_eq!(find("", "active", "", 100), ["run-wait"]);
        assert_eq!(find("", "", "wf-1", 100), ["run-old"]);
        assert_eq!(find("abc", "succeeded", "", 100), [""; 0]);
        // Newest first, up to the limit, with and without words.
        assert_eq!(find("", "", "", 2), ["run-wait", "run-119"]);
        assert_eq!(find("release", "", "", 2), ["run-wait", "run-119"]);
        assert_eq!(find("", "", "", 0).len(), 1);
        assert_eq!(find("", "", "", i64::MAX).len(), 122);
    }

    #[test]
    fn pre_snapshot_database_migrates_and_resumes_with_saved_definition() {
        let directory = tempfile::tempdir().expect("directory");
        let path = directory.path().join("legacy.sqlite");
        let mut workflow = sample_workflow("wf-legacy");
        {
            let db = SqliteDb::open(&path).expect("open");
            db.upsert_workflow(&workflow).expect("workflow");
            db.create_run(
                "run-legacy",
                &workflow.id,
                &std::collections::HashMap::new(),
            )
            .expect("run");
            workflow.name = "Saved later".into();
            db.upsert_workflow(&workflow).expect("edit");
            db.conn
                .lock()
                .expect("connection")
                .execute("ALTER TABLE runs DROP COLUMN workflow_definition", [])
                .expect("legacy schema");
        }
        let db = SqliteDb::open(&path).expect("migrate old database");
        assert_eq!(
            db.get_run_workflow("run-legacy")
                .expect("definition")
                .expect("run"),
            workflow
        );
        assert!(db
            .get_run_workflow("missing-run")
            .expect("missing")
            .is_none());
    }

    #[test]
    fn run_history_records_node_results() {
        let db = SqliteDb::open_in_memory().expect("open");
        db.upsert_workflow(&sample_workflow("wf-1"))
            .expect("upsert");
        db.create_run("run-1", "wf-1", &std::collections::HashMap::new())
            .expect("create run");
        db.record_node_result(NewNodeResult {
            run_id: "run-1",
            node_id: "start",
            status: "succeeded",
            exit_code: Some(0),
            stdout: "out",
            stderr: "err",
            error: None,
            attempt: 1,
            duration_ms: 5,
            structured_json: "{}",
        })
        .expect("record");
        db.finish_run("run-1", RunStatus::Succeeded)
            .expect("finish");
        let runs = db.list_runs(10).expect("list runs");
        assert_eq!(runs.len(), 1);
        assert_eq!(runs[0].status, RunStatus::Succeeded);
        assert!(runs[0].finished_at.is_some());
        let results = db.list_node_results("run-1").expect("results");
        assert_eq!(results.len(), 1);
        assert_eq!(results[0].stdout, "out");
    }

    #[test]
    fn restart_closes_live_node_rows_without_losing_output() {
        let db = SqliteDb::open_in_memory().expect("open");
        db.upsert_workflow(&sample_workflow("wf-1"))
            .expect("upsert");
        db.create_run("run-1", "wf-1", &std::collections::HashMap::new())
            .expect("create run");
        let id = db.start_node_result("run-1", "cmd", 1).expect("start node");
        db.update_node_output(id, "partial", "warning")
            .expect("output");
        db.fail_running_node_results("run-1", "Application restarted.")
            .expect("close running nodes");
        let rows = db.list_node_results("run-1").expect("results");
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0].status, "failed");
        assert_eq!(rows[0].stdout, "partial");
        assert_eq!(rows[0].stderr, "warning");
        assert!(rows[0].finished_at.is_some());
    }

    #[test]
    fn live_progress_merges_the_digest_into_the_row_metadata() {
        let db = SqliteDb::open_in_memory().expect("open");
        db.upsert_workflow(&sample_workflow("wf-1"))
            .expect("upsert");
        db.create_run("run-1", "wf-1", &std::collections::HashMap::new())
            .expect("create run");
        let id = db.start_node_result("run-1", "cmd", 1).expect("start node");
        db.update_node_progress(id, "Tool: Bash", "", Some(r#"{"doing":"Running ls"}"#))
            .expect("progress");
        let rows = db.list_node_results("run-1").expect("results");
        let metadata: serde_json::Value =
            serde_json::from_str(&rows[0].structured_json).expect("json");
        assert_eq!(metadata["agentDigest"]["doing"], "Running ls");
        // Output without a digest leaves the metadata alone.
        db.update_node_output(id, "Tool: Bash\nmore", "")
            .expect("output");
        let rows = db.list_node_results("run-1").expect("results");
        assert!(rows[0].structured_json.contains("Running ls"));
        assert_eq!(rows[0].stdout, "Tool: Bash\nmore");
    }

    #[test]
    fn run_deletion_refuses_active_and_clears_finished() {
        let db = SqliteDb::open_in_memory().expect("open");
        db.upsert_workflow(&sample_workflow("wf-1"))
            .expect("upsert");
        for run_id in ["run-active", "run-done"] {
            db.create_run(run_id, "wf-1", &std::collections::HashMap::new())
                .expect("create run");
            db.record_node_result(NewNodeResult::simple(
                run_id,
                "start",
                "succeeded",
                None,
                None,
            ))
            .expect("record");
        }
        db.finish_run("run-done", RunStatus::Succeeded)
            .expect("finish");
        // Active runs are refused: cancel first.
        assert!(db.delete_run("run-active").is_err());
        assert!(!db.delete_run("run-missing").expect("unknown"));
        assert!(db.delete_run("run-done").expect("delete"));
        assert!(db.get_run("run-done").expect("get").is_none());
        assert!(db
            .list_node_results("run-done")
            .expect("results")
            .is_empty());
        // Clear removes finished, keeps the active one.
        db.finish_run("run-active", RunStatus::Failed)
            .expect("finish");
        db.create_run("run-2", "wf-1", &std::collections::HashMap::new())
            .expect("create run");
        let (removed, kept) = db.clear_finished_runs().expect("clear");
        assert_eq!(removed, 1);
        assert_eq!(kept, 1);
        assert_eq!(db.list_runs(10).expect("list").len(), 1);
    }

    #[test]
    fn agent_profile_crud_round_trip() {
        use crate::agents::{AdapterKind, AgentProfile, WorkingDirMode};
        let db = SqliteDb::open_in_memory().expect("open");
        let profile = AgentProfile {
            connection: None,
            second_choice: None,
            id: "prof-1".to_string(),
            name: "Claude — Implementation".to_string(),
            adapter: AdapterKind::Claude,
            executable: None,
            model: Some("opus".to_string()),
            effort: None,
            best_for: None,
            speed: None,
            extra_args: vec![],
            skills: vec![],
            working_dir_mode: WorkingDirMode::Inherit,
            working_dir: None,
            default_timeout_secs: 600,
            role: Some("implementation".to_string()),
            permission_level: crate::agents::PermissionLevel::AllowedTools,
            allowed_tools: vec!["mcp__jira".to_string(), "Bash(git status *)".to_string()],
            browser: None,
        };
        db.upsert_agent_profile(&profile).expect("upsert");
        let fetched = db
            .get_agent_profile("prof-1")
            .expect("get")
            .expect("exists");
        assert_eq!(fetched, profile);
        // Older definitions have no bestFor field. Saving a specialty on one
        // of those profiles should make it available after the next reload.
        assert!(fetched.best_for.is_none());
        let updated = AgentProfile {
            best_for: Some("Release notes in English and French".into()),
            ..fetched
        };
        db.upsert_agent_profile(&updated).expect("save specialty");
        assert_eq!(
            db.get_agent_profile("prof-1").expect("reload").as_ref(),
            Some(&updated)
        );
        assert_eq!(db.list_agent_profiles().expect("list"), vec![updated]);
        assert!(db.delete_agent_profile("prof-1").expect("delete"));
        assert!(db.get_agent_profile("prof-1").expect("get").is_none());
    }

    #[test]
    fn effective_profiles_follow_the_app_permission_default() {
        use crate::agents::{
            AdapterKind, AgentProfile, WorkingDirMode, PERMISSION_DEFAULT_SETTING,
        };
        let db = SqliteDb::open_in_memory().expect("open");
        let profile = |id: &str, permission_level| AgentProfile {
            connection: None,
            second_choice: None,
            id: id.to_string(),
            name: id.to_string(),
            adapter: AdapterKind::Claude,
            executable: None,
            model: None,
            effort: None,
            best_for: None,
            speed: None,
            extra_args: vec![],
            skills: vec![],
            working_dir_mode: WorkingDirMode::Inherit,
            working_dir: None,
            default_timeout_secs: 600,
            role: None,
            permission_level,
            allowed_tools: vec!["Edit".to_string()],
            browser: None,
        };
        db.upsert_agent_profile(&profile("follows", PermissionLevel::AppDefault))
            .expect("upsert");
        db.upsert_agent_profile(&profile("own", PermissionLevel::AllowedTools))
            .expect("upsert");
        let level = |id: &str| {
            db.get_effective_agent_profile(id)
                .expect("get")
                .expect("exists")
                .permission_level
        };
        // Not chosen yet, or an unreadable value: the CLI's own settings.
        assert_eq!(
            db.agent_permission_default().expect("default"),
            PermissionLevel::CliSettings
        );
        assert_eq!(level("follows"), PermissionLevel::CliSettings);
        db.set_setting(PERMISSION_DEFAULT_SETTING, "allowedTools")
            .expect("set");
        assert_eq!(level("follows"), PermissionLevel::CliSettings);
        db.set_setting(PERMISSION_DEFAULT_SETTING, "fullAccess")
            .expect("set");
        assert_eq!(level("follows"), PermissionLevel::FullAccess);
        assert_eq!(level("own"), PermissionLevel::AllowedTools);
        let listed = db.list_effective_agent_profiles().expect("list");
        assert_eq!(
            listed.iter().filter(|p| p.has_full_access()).count(),
            1,
            "{listed:?}"
        );
        // The stored definition keeps the profile's own choice.
        assert_eq!(
            db.get_agent_profile("follows")
                .expect("get")
                .expect("exists")
                .permission_level,
            PermissionLevel::AppDefault
        );
        assert!(db
            .get_effective_agent_profile("missing")
            .expect("get")
            .is_none());
    }

    #[test]
    fn runs_use_the_abilities_chosen_in_environment() {
        use crate::agents::{AdapterKind, AgentProfile, PermissionLevel, WorkingDirMode};
        let db = SqliteDb::open_in_memory().expect("open");
        db.upsert_agent_profile(&AgentProfile {
            connection: None,
            second_choice: None,
            id: "c".into(),
            name: "C".into(),
            adapter: AdapterKind::Claude,
            executable: None,
            model: None,
            effort: None,
            best_for: None,
            speed: None,
            extra_args: vec![],
            skills: vec![],
            working_dir_mode: WorkingDirMode::Inherit,
            working_dir: None,
            default_timeout_secs: 600,
            role: None,
            permission_level: PermissionLevel::AppDefault,
            allowed_tools: vec![],
            browser: None,
        })
        .expect("upsert");
        let resolved = |db: &SqliteDb| {
            db.get_effective_agent_profile("c")
                .expect("get")
                .expect("some")
        };
        assert_eq!(resolved(&db).browser, None);
        db.set_setting(
            crate::abilities::ABILITIES_SETTING,
            r#"{"browser":true,"allowedTools":["mcp__claude_ai_Slack"]}"#,
        )
        .expect("set");
        let profile = resolved(&db);
        assert_eq!(profile.browser, Some(true));
        assert_eq!(
            profile.allowed_tools,
            ["mcp__claude_ai_Slack", "mcp__claude-in-chrome"]
        );
        assert!(db.list_effective_agent_profiles().expect("list")[0].uses_browser());
        // A broken value grants nothing.
        db.set_setting(crate::abilities::ABILITIES_SETTING, "{")
            .expect("set");
        assert_eq!(resolved(&db).browser, None);
        assert_eq!(resolved(&db).permission_level, PermissionLevel::CliSettings);
    }

    #[test]
    fn invalid_profile_rejected_on_upsert() {
        use crate::agents::{AdapterKind, AgentProfile, WorkingDirMode};
        let db = SqliteDb::open_in_memory().expect("open");
        let profile = AgentProfile {
            connection: None,
            second_choice: None,
            id: "bad".to_string(),
            name: "   ".to_string(),
            adapter: AdapterKind::Codex,
            executable: None,
            model: None,
            effort: None,
            best_for: None,
            speed: None,
            extra_args: vec![],
            skills: vec![],
            working_dir_mode: WorkingDirMode::Inherit,
            working_dir: None,
            default_timeout_secs: 0,
            role: None,
            permission_level: Default::default(),
            allowed_tools: vec![],
            browser: None,
        };
        assert!(db.upsert_agent_profile(&profile).is_err());
    }

    #[test]
    fn file_backed_db_persists_across_reopen() {
        let dir = tempfile::tempdir().expect("tempdir");
        let path = dir.path().join("orchevia.db");
        {
            let db = SqliteDb::open(&path).expect("open");
            db.upsert_workflow(&sample_workflow("wf-9"))
                .expect("upsert");
        }
        let db2 = SqliteDb::open(&path).expect("reopen");
        assert!(db2.get_workflow("wf-9").expect("get").is_some());
    }
}

#[cfg(test)]
#[path = "upgrade_tests.rs"]
mod upgrade_tests;

#[cfg(test)]
mod automation_tests {
    use super::feedback_tests::db_with_run;
    use super::*;
    use crate::schedule::{Schedule, ScheduleKind, Watcher};

    #[test]
    fn bookkeeping_is_recorded_on_rows_written_by_older_versions() {
        let db = SqliteDb::open_in_memory().expect("db");
        // An old row: legacy `every_secs`, no timezone, trust or policy.
        {
            let conn = db.conn.lock().expect("lock");
            conn.execute(
                "INSERT INTO schedules (id, name, definition, created_at, updated_at) VALUES ('old', 'Old', ?1, ?2, ?2)",
                params![
                    r#"{"id":"old","name":"Old","workflowId":"wf-1","kind":{"kind":"interval","every_secs":3600},"enabled":true}"#,
                    Utc::now().to_rfc3339()
                ],
            )
            .expect("insert");
        }
        let before = db.get_schedule("old").expect("get").expect("row");
        assert!(before.inputs.is_empty());
        let mut after = before.clone();
        after.last_status = Some("started run-1".into());
        assert!(db.record_schedule_check(&before, &after).expect("check"));
        assert_eq!(
            db.get_schedule("old")
                .expect("get")
                .expect("row")
                .last_status,
            after.last_status
        );
        // A changed or deleted row is left alone.
        assert!(!db.record_schedule_check(&before, &after).expect("stale"));
        db.delete_schedule("old").expect("delete");
        assert!(!db.record_schedule_check(&after, &before).expect("deleted"));
    }

    fn schedule(id: &str) -> Schedule {
        Schedule {
            approved_risks: Vec::new(),
            id: id.into(),
            name: format!("Sched {id}"),
            workflow_id: "wf-1".into(),
            inputs: Default::default(),
            kind: ScheduleKind::Interval { every_secs: 3600 },
            timezone: "utc".into(),
            enabled: false,
            trusted: false,
            missed_policy: crate::schedule::MissedPolicy::Skip,
            last_run_at: None,
            next_run_at: None,
            last_status: None,
            deferred_slot: None,
        }
    }

    #[test]
    fn deleting_a_workflow_removes_only_its_automations() {
        let db = SqliteDb::open_in_memory().expect("open");
        for id in ["wf-1", "wf-2"] {
            db.upsert_workflow(&crate::workflow::Workflow::new(id, id))
                .expect("upsert");
        }
        db.upsert_schedule(&schedule("mine")).expect("upsert");
        let mut other = schedule("other");
        other.workflow_id = "wf-2".into();
        db.upsert_schedule(&other).expect("upsert");
        assert!(db.delete_workflow("wf-1").expect("delete"));
        let left: Vec<String> = db
            .list_schedules()
            .expect("list")
            .into_iter()
            .map(|s| s.id)
            .collect();
        assert_eq!(left, vec!["other".to_string()]);
    }

    #[test]
    fn schedule_crud_round_trip() {
        let db = SqliteDb::open_in_memory().expect("open");
        db.upsert_schedule(&schedule("s1")).expect("upsert");
        assert_eq!(db.list_schedules().expect("list").len(), 1);
        assert!(db.get_schedule("s1").expect("get").is_some());
        assert!(db.delete_schedule("s1").expect("delete"));
        assert!(db.get_schedule("s1").expect("get").is_none());
    }

    #[test]
    fn invalid_schedule_rejected() {
        let db = SqliteDb::open_in_memory().expect("open");
        let mut bad = schedule("bad");
        bad.kind = ScheduleKind::Interval { every_secs: 5 };
        assert!(db.upsert_schedule(&bad).is_err());
    }

    #[test]
    fn watcher_crud_and_interval_floor() {
        let db = SqliteDb::open_in_memory().expect("open");
        let watcher: Watcher = serde_json::from_value(serde_json::json!({
            "id": "w1", "name": "Reviews", "workflowId": "wf-1",
            "kind": "reviewRequested", "repoDir": "/tmp", "checkIntervalSecs": 900
        }))
        .unwrap();
        db.upsert_watcher(&watcher).expect("upsert");
        assert_eq!(db.list_watchers().expect("list").len(), 1);
        let mut too_fast = watcher.clone();
        too_fast.id = "w2".into();
        too_fast.check_interval_secs = 60;
        assert!(db.upsert_watcher(&too_fast).is_err());
    }

    #[test]
    fn notifications_push_list_and_read() {
        let db = db_with_run(RunStatus::Paused);
        db.push_notification("approval", "T", "B", Some("run-1"))
            .expect("push");
        db.push_notification("info", "T2", "B2", None)
            .expect("push");
        assert_eq!(db.list_notifications(10, false).expect("list").len(), 2);
        assert_eq!(db.list_notifications(10, true).expect("unread").len(), 2);
        db.mark_all_notifications_read().expect("read");
        assert!(db.list_notifications(10, true).expect("unread").is_empty());
    }

    #[test]
    fn a_question_that_was_answered_is_no_news_any_more() {
        let db = db_with_run(RunStatus::Paused);
        let unread = || -> Vec<String> {
            let items = db.list_notifications(10, true).expect("list");
            items.into_iter().map(|item| item.title).collect()
        };
        for title in ["First", "Second"] {
            db.push_notification("approval", title, "", Some("run-1"))
                .expect("push");
        }
        db.push_notification("failure", "Broken", "", Some("run-1"))
            .expect("push");
        // The run asks once at a time.
        assert_eq!(unread(), ["Broken", "Second"]);
        db.finish_run("run-1", RunStatus::Running).expect("answer");
        assert_eq!(unread(), ["Broken"]);
        assert_eq!(db.list_notifications(10, false).expect("list").len(), 3);
    }

    /// The run below asks in a message of its own.
    #[test]
    fn a_run_that_waits_for_another_one_asks_nothing_itself() {
        let db = db_with_run(RunStatus::Paused);
        db.push_notification("approval", "Yes?", "", Some("run-1"))
            .expect("push");
        let waits = |execution: serde_json::Value| {
            db.connection()
                .expect("db")
                .execute(
                    "UPDATE runs SET execution_json = ?1 WHERE id = 'run-1'",
                    params![execution.to_string()],
                )
                .expect("execution");
            db.list_notifications(10, true).expect("list").len()
        };
        let below = serde_json::json!({"runId": "below", "since": "2026-12-01T00:00:00Z"});
        let asks = serde_json::json!({"since": "2026-12-01T00:00:00Z"});
        assert_eq!(waits(serde_json::json!({})), 1);
        let both = serde_json::json!({"childPause": below, "questionsPause": asks});
        assert_eq!(waits(both), 1);
        assert_eq!(waits(serde_json::json!({ "childPause": below })), 0);
    }

    #[test]
    fn settings_and_prefs_round_trip() {
        let db = SqliteDb::open_in_memory().expect("open");
        assert!(db.get_setting("x").expect("get").is_none());
        db.set_setting("x", "1").expect("set");
        assert_eq!(db.get_setting("x").expect("get").as_deref(), Some("1"));
        let prefs = db.get_notification_prefs().expect("prefs");
        assert!(prefs.on_approval);
        let mut custom = prefs;
        custom.on_scheduled_success = true;
        db.set_notification_prefs(&custom).expect("save");
        assert!(
            db.get_notification_prefs()
                .expect("prefs")
                .on_scheduled_success
        );
    }
}

#[cfg(test)]
mod corruption_tests {
    use super::*;

    #[test]
    fn corrupt_workflow_row_does_not_break_listing() {
        let db = SqliteDb::open_in_memory().expect("open");
        let conn = db.conn.lock().expect("lock");
        let now = Utc::now().to_rfc3339();
        conn.execute(
            "INSERT INTO workflows (id, name, definition, created_at, updated_at) VALUES ('good', 'G', '{\"schemaVersion\":5,\"id\":\"good\",\"name\":\"G\",\"nodes\":[],\"edges\":[]}', ?1, ?1)",
            params![now],
        )
        .expect("insert good");
        conn.execute(
            "INSERT INTO workflows (id, name, definition, created_at, updated_at) VALUES ('bad', 'B', 'not-json{{{', ?1, ?1)",
            params![now],
        )
        .expect("insert bad");
        drop(conn);
        let list = db.list_workflows().expect("list tolerates corruption");
        assert_eq!(list.len(), 1);
        assert_eq!(list[0].id, "good");
    }
}

#[cfg(test)]
mod run_stamp_tests {
    use super::*;

    #[test]
    fn stamps_cover_the_whole_window_newest_first() {
        let db = SqliteDb::open_in_memory().expect("open");
        let now = Utc::now();
        let conn = db.conn.lock().expect("lock");
        conn.execute(
            "INSERT INTO workflows (id, name, definition, created_at, updated_at) VALUES ('w', 'W', '{}', ?1, ?1)",
            params![now.to_rfc3339()],
        )
        .expect("insert workflow");
        // More runs than any recent-list cap, plus one before the window and
        // one whose start cannot be read.
        for i in 0..150i64 {
            let started = now - chrono::Duration::minutes(i * 30);
            let finished = started + chrono::Duration::minutes(5);
            let status = if i % 10 == 0 { "failed" } else { "succeeded" };
            conn.execute(
                "INSERT INTO runs (id, workflow_id, status, started_at, finished_at, execution_json) VALUES (?1, 'w', ?2, ?3, ?4, '{}')",
                params![format!("r{i}"), status, started.to_rfc3339(), finished.to_rfc3339()],
            )
            .expect("insert");
        }
        conn.execute(
            "INSERT INTO runs (id, workflow_id, status, started_at, execution_json) VALUES ('old', 'w', 'succeeded', ?1, '{}')",
            params![(now - chrono::Duration::days(30)).to_rfc3339()],
        )
        .expect("insert old");
        conn.execute(
            "INSERT INTO runs (id, workflow_id, status, started_at, execution_json) VALUES ('odd', 'w', 'running', 'not a date', '{}')",
            [],
        )
        .expect("insert odd");
        conn.execute(
            "UPDATE runs SET execution_json = ?1 WHERE id = 'r0'",
            params![serde_json::to_string(&RunExecution::default()).unwrap()],
        )
        .unwrap();
        drop(conn);
        let since = now - chrono::Duration::days(14);
        for kind in ["dryRun", "rehearsal"] {
            let conn = db.connection().expect("lock");
            conn.execute(
                "UPDATE runs SET execution_json = ?1 WHERE id = 'r1'",
                params![serde_json::json!({"options": {kind: true}}).to_string()],
            )
            .expect("practice");
            drop(conn);
            let stamps = db.list_run_stamps(since).expect("stamps");
            assert_eq!(stamps.iter().filter(|s| s.practice).count(), 1, "{kind}");
        }
        let stamps = db.list_run_stamps(since).expect("stamps");
        assert_eq!(stamps.len(), 150);
        assert!(stamps
            .windows(2)
            .all(|w| w[0].started_at >= w[1].started_at));
        assert_eq!(
            stamps
                .iter()
                .filter(|s| s.status == RunStatus::Failed)
                .count(),
            15
        );
        assert!(stamps.iter().all(|s| s.finished_at.is_some()));
        let json = serde_json::to_value(&stamps[0]).expect("json");
        assert_eq!(json["status"], "failed");
        assert!(json["startedAt"].is_string() && json["finishedAt"].is_string());
        assert_eq!(json["workflowId"], "w");
        assert_eq!(json["failedRunId"], "r0");
        assert_eq!(json.as_object().map(|o| o.len()), Some(5));
        assert_eq!(stamps.iter().filter(|s| s.unreadable).count(), 148);
        assert!(stamps[1..].iter().all(|s| s.failed_run_id.is_none()));
    }
}

#[cfg(test)]
mod feedback_tests {
    use super::*;
    use crate::feedback;

    pub(super) fn db_with_run(status: RunStatus) -> SqliteDb {
        let db = SqliteDb::open_in_memory().expect("open");
        let workflow = crate::workflow::sample_workflow();
        db.upsert_workflow(&workflow).expect("workflow");
        db.create_run_with_execution(
            "run-1",
            &workflow,
            &std::collections::HashMap::new(),
            &RunExecution::default(),
        )
        .expect("run");
        db.record_node_result(NewNodeResult::simple(
            "run-1",
            "impl",
            "succeeded",
            Some(0),
            None,
        ))
        .expect("row");
        if status != RunStatus::Running {
            db.finish_run("run-1", status).expect("status");
        }
        db
    }

    fn statuses(db: &SqliteDb) -> Vec<String> {
        db.list_feedback("run-1")
            .expect("list")
            .into_iter()
            .map(|f| f.status)
            .collect()
    }

    #[test]
    fn feedback_is_taken_only_on_started_steps_of_live_runs() {
        let db = db_with_run(RunStatus::Running);
        let item = db
            .submit_feedback("run-1", "impl", None, "  Keep the old config.  ")
            .expect("submit");
        assert_eq!(item.status, feedback::PENDING);
        assert_eq!(item.text, "Keep the old config.");
        assert!(db.has_waiting_feedback("run-1").expect("waiting"));
        db.record_node_result(NewNodeResult::simple(
            "run-1",
            "skipped-step",
            "skipped",
            None,
            None,
        ))
        .expect("skip row");
        for (node, text) in [
            ("tests", "x"),
            ("impl", "   "),
            ("run", "x"),
            ("__feedback", "x"),
            ("skipped-step", "x"),
        ] {
            assert!(
                db.submit_feedback("run-1", node, None, text).is_err(),
                "{node}"
            );
        }
        assert!(db
            .submit_feedback("run-1", "impl", Some(9999), "x")
            .is_err());
        assert!(db.submit_feedback("missing", "impl", None, "x").is_err());
        for status in [
            RunStatus::Succeeded,
            RunStatus::Failed,
            RunStatus::Cancelled,
        ] {
            let finished = db_with_run(status);
            let error = finished
                .submit_feedback("run-1", "impl", None, "x")
                .unwrap_err();
            assert!(error.to_string().contains("finished"), "{error}");
        }
        let paused = db_with_run(RunStatus::Paused);
        assert!(paused.submit_feedback("run-1", "impl", None, "x").is_ok());
    }

    #[test]
    fn a_run_takes_at_most_fifty_messages() {
        let db = db_with_run(RunStatus::Running);
        for n in 0..feedback::MAX_FEEDBACK_PER_RUN {
            db.submit_feedback("run-1", "impl", None, &format!("note {n}"))
                .expect("submit");
        }
        assert!(db
            .submit_feedback("run-1", "impl", None, "one more")
            .is_err());
    }

    #[test]
    fn the_cutoff_waits_for_feedback_and_later_feedback_is_late() {
        let db = db_with_run(RunStatus::Running);
        let first = db
            .submit_feedback("run-1", "impl", None, "a")
            .expect("submit");
        // Waiting feedback blocks the first publishing step.
        assert!(!db
            .claim_feedback_cutoff("run-1", Some(("push", "Push branch")))
            .expect("claim"));
        db.update_feedback(
            &[first.id],
            &FeedbackPatch {
                status: Some(feedback::SATISFIED),
                ..FeedbackPatch::default()
            },
        )
        .expect("update");
        assert!(db
            .claim_feedback_cutoff("run-1", Some(("push", "Push branch")))
            .expect("claim"));
        let late = db
            .submit_feedback("run-1", "impl", None, "b")
            .expect("late");
        assert_eq!(late.status, feedback::LATE);
        assert!(late.decision.contains("\"Push branch\" started publishing"));
        assert!(!db.has_waiting_feedback("run-1").expect("waiting"));
        // A later publishing step does not move the cutoff.
        assert!(db
            .claim_feedback_cutoff("run-1", Some(("pr", "Open PR")))
            .expect("claim"));
        let run = db.get_run("run-1").expect("get").expect("run");
        assert_eq!(
            run.execution
                .feedback
                .publication_started
                .map(|p| p.node_id),
            Some("push".into())
        );
        // Closing for the finish refuses anything later.
        assert!(db.claim_feedback_cutoff("run-1", None).expect("finish"));
        assert!(db.submit_feedback("run-1", "impl", None, "c").is_err());
    }

    #[test]
    fn a_feedback_pause_needs_its_own_continue_and_marks_items_seen() {
        let db = db_with_run(RunStatus::Running);
        let item = db
            .submit_feedback("run-1", "impl", None, "a")
            .expect("submit");
        db.update_feedback(
            &[item.id],
            &FeedbackPatch {
                status: Some(feedback::NEEDS_ATTENTION),
                decision: Some("The check did not decide."),
                ..FeedbackPatch::default()
            },
        )
        .expect("update");
        assert!(db.has_waiting_feedback("run-1").expect("waiting"), "unseen");
        db.pause_for_feedback("run-1", "Feedback needs your attention.")
            .expect("pause");
        let run = db.get_run("run-1").expect("get").expect("run");
        assert_eq!(run.status, RunStatus::Paused);
        let pause = run.execution.feedback.pause.expect("pause");
        // An approval decision cannot clear it.
        assert!(!db
            .decide_paused_run("run-1", true, "", None)
            .expect("decide"));
        assert!(!db
            .continue_feedback_run("run-1", pause.id + 1)
            .expect("stale"));
        assert!(db
            .continue_feedback_run("run-1", pause.id)
            .expect("continue"));
        assert!(!db.continue_feedback_run("run-1", pause.id).expect("twice"));
        assert!(db.list_feedback("run-1").expect("list")[0].acknowledged);
        assert!(!db.has_waiting_feedback("run-1").expect("waiting"));
        assert_eq!(
            db.get_run("run-1").expect("get").expect("run").status,
            RunStatus::Running
        );
    }

    #[test]
    fn one_run_of_another_version_does_not_hide_the_others() {
        let db = db_with_run(RunStatus::Succeeded);
        let workflow = crate::workflow::sample_workflow().id;
        db.create_run("run-2", &workflow, &Default::default())
            .expect("run");
        let ids = |runs: Vec<StoredRun>| runs.into_iter().map(|run| run.id).collect::<Vec<_>>();
        assert_eq!(ids(db.list_runs(10).expect("runs")).len(), 2);
        db.connection()
            .expect("db")
            .execute(
                "UPDATE runs SET execution_json = json_set(execution_json, '$.options.fromTomorrow', 1)
                 WHERE id = 'run-2'",
                [],
            )
            .expect("newer");
        // It still works or waits, so it still holds its folder.
        db.connection()
            .expect("db")
            .execute("UPDATE runs SET status = 'paused' WHERE id = 'run-2'", [])
            .expect("paused");
        assert_eq!(ids(db.list_active_runs().expect("active")), ["run-2"]);
        assert_eq!(ids(db.list_runs(10).expect("runs")).len(), 2);
        assert!(db.cancel_paused_run("run-2").expect("cancelled"));
        assert_eq!(ids(db.list_runs(10).expect("runs")), ["run-1"]);
        assert!(db.list_active_runs().expect("active").is_empty());
    }

    #[test]
    fn a_restart_closes_checks_as_checks_and_leaves_feedback_for_recovery() {
        let db = db_with_run(RunStatus::Running);
        db.submit_feedback("run-1", "impl", None, "a")
            .expect("submit");
        let check = db.start_node_result("run-1", "impl", 1).expect("check row");
        db.merge_result_metadata(
            check,
            "feedbackCheck",
            &serde_json::json!({"feedbackIds":[1]}),
        )
        .expect("marker");
        let step = db.start_node_result("run-1", "tests", 1).expect("step row");
        assert_eq!(
            db.close_runs_without_process(|_| false).expect("close"),
            ["run-1"]
        );
        let rows = db.list_node_results("run-1").expect("rows");
        let status = |id: i64| rows.iter().find(|r| r.id == id).map(|r| r.status.clone());
        assert_eq!(status(check).as_deref(), Some("checked"));
        assert_eq!(status(step).as_deref(), Some("failed"));
        assert_eq!(statuses(&db), [feedback::NOT_PROCESSED]);
        assert_eq!(
            db.get_run("run-1").expect("get").expect("run").status,
            RunStatus::Failed
        );
        // Recovery carries the unhandled feedback into the new run.
        let source = db.get_run("run-1").expect("get").expect("run");
        let workflow = db.get_run_snapshot("run-1").expect("snapshot").expect("wf");
        db.create_recovery_run(
            "run-2",
            &source,
            &workflow,
            &RunExecution::default(),
            &[],
            "req",
            None,
        )
        .expect("recover");
        let carried = db.list_feedback("run-2").expect("list");
        assert_eq!(carried.len(), 1);
        assert_eq!(carried[0].status, feedback::PENDING);
        assert_eq!(carried[0].carried_from, Some(1));
        assert_eq!(carried[0].text, "a");
    }

    #[test]
    fn cancelling_or_rejecting_a_paused_run_closes_its_feedback() {
        let db = db_with_run(RunStatus::Running);
        db.submit_feedback("run-1", "impl", None, "a")
            .expect("submit");
        db.finish_run("run-1", RunStatus::Paused).expect("pause");
        assert!(db.cancel_paused_run("run-1").expect("cancel"));
        let item = &db.list_feedback("run-1").expect("list")[0];
        assert_eq!(item.status, feedback::NOT_PROCESSED);
        assert!(item.decision.contains("cancelled"));
        let db = db_with_run(RunStatus::Running);
        db.submit_feedback("run-1", "impl", None, "a")
            .expect("submit");
        db.record_node_result(NewNodeResult::simple("run-1", "gate", "paused", None, None))
            .expect("paused row");
        db.finish_run("run-1", RunStatus::Paused).expect("pause");
        assert!(db
            .decide_paused_run("run-1", false, "", None)
            .expect("reject"));
        let item = &db.list_feedback("run-1").expect("list")[0];
        assert_eq!(item.status, feedback::NOT_PROCESSED);
        assert!(item.decision.contains("rejected"));
    }

    #[test]
    fn rounds_and_corrections_are_recorded() {
        let db = db_with_run(RunStatus::Running);
        let item = db
            .submit_feedback("run-1", "impl", None, "a")
            .expect("submit");
        let marker = db
            .record_correction_round(
                "run-1",
                1,
                "Correcting impl",
                r#"{"feedbackRound":{"round":1}}"#,
            )
            .expect("round");
        db.update_feedback(
            &[item.id],
            &FeedbackPatch {
                status: Some(feedback::CORRECTING),
                round: Some(1),
                correction_result_id: Some(marker),
                ..FeedbackPatch::default()
            },
        )
        .expect("update");
        db.update_feedback(
            &[item.id],
            &FeedbackPatch {
                correction_result_id: Some(marker),
                ..FeedbackPatch::default()
            },
        )
        .expect("again");
        let stored = &db.list_feedback("run-1").expect("list")[0];
        assert_eq!(stored.round, Some(1));
        assert_eq!(stored.correction_result_ids, [marker]);
        let run = db.get_run("run-1").expect("get").expect("run");
        assert_eq!(run.execution.feedback.rounds, 1);
        assert_eq!(
            db.close_open_feedback("run-1", "Cancelled.")
                .expect("close"),
            1
        );
        // Deleting the run deletes its feedback.
        db.finish_run("run-1", RunStatus::Cancelled)
            .expect("finish");
        db.delete_run("run-1").expect("delete");
        assert!(db.list_feedback("run-1").expect("list").is_empty());
    }

    #[test]
    fn stale_edit_cannot_replace_a_changed_app_or_bring_it_back() {
        let db = SqliteDb::open_in_memory().unwrap();
        let old: McpServerConfig = serde_json::from_value(
            serde_json::json!({"id":"notes","name":"Notes","command":"npx"}),
        )
        .unwrap();
        let mut new = old.clone();
        new.name = "Latest".into();
        db.upsert_mcp_server(&old).unwrap();
        db.save_mcp_server_if_unchanged(&new, Some(&old)).unwrap();
        assert!(db.save_mcp_server_if_unchanged(&old, Some(&old)).is_err());
        assert_eq!(db.get_mcp_server("notes").unwrap(), Some(new));
        db.delete_mcp_server("notes").unwrap();
        assert!(db.save_mcp_server_if_unchanged(&old, Some(&old)).is_err());
        assert!(db.get_mcp_server("notes").unwrap().is_none());
    }

    #[test]
    fn an_app_keeps_its_tools_until_its_setup_changes() {
        let db = SqliteDb::open_in_memory().unwrap();
        let mut server: McpServerConfig = serde_json::from_value(serde_json::json!({
            "id": "notes", "name": "Notes", "command": "npx",
            "args": ["notes-mcp", "--key", "s3cret"], "enabled": true
        }))
        .unwrap();
        let tools = vec![crate::draft_context::KnownTool {
            name: "find".into(),
            about: "Find a note".into(),
            required: vec!["query: string".into()],
            says_reads_only: true,
            ..Default::default()
        }];
        let at = DateTime::parse_from_rfc3339("2026-12-22T10:00:00Z")
            .unwrap()
            .with_timezone(&Utc);
        // Not saved yet: nothing to remember it for.
        db.remember_mcp_tools(&server, &tools, at).unwrap();
        db.upsert_mcp_server(&server).unwrap();
        let known = |server: &McpServerConfig| {
            db.remembered_mcp_tools(std::slice::from_ref(server))
                .unwrap()
                .remove("notes")
        };
        assert_eq!(known(&server), None);

        db.remember_mcp_tools(&server, &tools, at).unwrap();
        let expected = crate::draft_context::RememberedTools {
            tools,
            checked_at: at,
        };
        assert_eq!(known(&server), Some(expected.clone()));
        let stored: String = db
            .conn
            .lock()
            .unwrap()
            .query_row("SELECT setup FROM mcp_tools", [], |row| row.get(0))
            .unwrap();
        assert!(!stored.contains("s3cret"));

        // Another name is the same app, other arguments are not.
        server.name = "My notes".into();
        db.upsert_mcp_server(&server).unwrap();
        assert_eq!(known(&server), Some(expected.clone()));
        // It answered, and offers nothing any more.
        db.remember_mcp_tools(&server, &[], at).unwrap();
        assert_eq!(known(&server), None);
        db.remember_mcp_tools(&server, &expected.tools, at).unwrap();
        server.args.push("--space=work".into());
        db.upsert_mcp_server(&server).unwrap();
        assert_eq!(known(&server), None);

        db.delete_mcp_server("notes").unwrap();
        let left: i64 = db
            .conn
            .lock()
            .unwrap()
            .query_row("SELECT COUNT(*) FROM mcp_tools", [], |row| row.get(0))
            .unwrap();
        assert_eq!(left, 0);
    }
}
