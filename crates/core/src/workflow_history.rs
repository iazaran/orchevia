//! Earlier versions of a workflow (v1.1.0).
//!
//! Every statement that replaces a stored workflow calls [`keep`] first, in the
//! same transaction. A save therefore either keeps the version before it or
//! does not happen. Definitions leave this module only through
//! `get_workflow_version`; the online outline never reads this table.

use chrono::{DateTime, Duration, Utc};
use rusqlite::{params, OptionalExtension, Transaction};
use serde::{Deserialize, Serialize};

use crate::db::{DbError, DbResult, SqliteDb};
use crate::workflow::Workflow;

/// The most versions one workflow keeps. Mirrors `MAX_VERSIONS` in
/// `src/lib/workflow-history.ts`, like the two limits below.
pub const MAX_VERSIONS: usize = 50;
/// The most text the versions of one workflow take. The newest always stays.
pub const MAX_VERSION_BYTES: usize = 5_000_000;
/// Ongoing editing keeps at most one version in this time.
pub const EDITING_MINUTES: i64 = 10;

pub(crate) const TABLE: &str = "CREATE TABLE IF NOT EXISTS workflow_history (
   id INTEGER PRIMARY KEY AUTOINCREMENT,
   workflow_id TEXT NOT NULL REFERENCES workflows(id) ON DELETE CASCADE,
   reason TEXT NOT NULL,
   digest TEXT NOT NULL,
   definition TEXT NOT NULL,
   saved_at TEXT NOT NULL,
   kept_at TEXT NOT NULL
 );
 CREATE INDEX IF NOT EXISTS idx_workflow_history ON workflow_history(workflow_id, id);";

/// Why a version was kept.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum VersionReason {
    /// An earlier version was restored over it.
    Restore,
    /// A refined draft was applied.
    Refine,
    /// The JSON editor replaced it.
    Json,
    /// The person chose something that did well on the examples.
    Examples,
    /// The person tried a change in the model of the process and used it.
    WhatIf,
    /// A paired browser or an online version changed it.
    Remote,
    /// A run used it.
    Run,
    /// A task that was done once is kept. There is nothing before it, so this
    /// reason is never stored: it only refuses to replace a kept task.
    Once,
    /// Ordinary editing. Also what an unknown reason from a newer app means.
    #[default]
    #[serde(other)]
    Edit,
}

impl VersionReason {
    fn as_str(self) -> &'static str {
        match self {
            Self::Restore => "restore",
            Self::Refine => "refine",
            Self::Json => "json",
            Self::Examples => "examples",
            Self::WhatIf => "whatIf",
            Self::Remote => "remote",
            Self::Run => "run",
            Self::Once => "once",
            Self::Edit => "edit",
        }
    }

    fn parse(value: &str) -> Self {
        serde_json::from_value(value.into()).unwrap_or_default()
    }
}

/// What is about to replace a stored workflow.
#[derive(Debug, Clone, Copy, Default)]
pub struct Change {
    pub reason: VersionReason,
    /// It comes from a paired browser or an online version, not this app.
    pub remote: bool,
}

/// One earlier version, without its definition.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkflowVersion {
    pub id: i64,
    pub reason: VersionReason,
    /// When this version was saved, not when it was replaced.
    pub saved_at: DateTime<Utc>,
}

/// One earlier version to look at, restore or copy.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkflowVersionContent {
    #[serde(flatten)]
    pub version: WorkflowVersion,
    pub definition: Workflow,
}

fn digest(workflow: &Workflow) -> DbResult<String> {
    crate::connected::digest(workflow).map_err(DbError::Io)
}

/// A run that started since this version was saved ran exactly this version.
fn used_by_run(
    tx: &Transaction<'_>,
    workflow_id: &str,
    saved_at: &str,
    content: &str,
) -> DbResult<bool> {
    // Recovered runs keep the definition of the run they continue.
    let mut stmt = tx.prepare_cached(
        "SELECT DISTINCT workflow_definition FROM runs
         WHERE workflow_id = ?1 AND started_at >= ?2 AND workflow_definition IS NOT NULL",
    )?;
    let mut rows = stmt.query(params![workflow_id, saved_at])?;
    while let Some(row) = rows.next()? {
        let raw: String = row.get(0)?;
        if let Ok(used) = Workflow::from_json(&raw) {
            if digest(&used)? == content {
                return Ok(true);
            }
        }
    }
    Ok(false)
}

/// Keep the stored version of a workflow that `next` is about to replace.
///
/// Kept every time: the version before a restore, a refined draft or a JSON
/// edit, a version a run used, and the last version from this app before
/// another device changes it (and the other way around). Other edits keep one
/// version per [`EDITING_MINUTES`], so the version from before a pause stays.
pub(crate) fn keep(
    tx: &Transaction<'_>,
    next: &Workflow,
    change: Change,
    now: DateTime<Utc>,
) -> DbResult<()> {
    let stored: Option<(String, String, bool)> = tx
        .query_row(
            "SELECT definition, updated_at, remote_at IS updated_at FROM workflows WHERE id = ?1",
            [&next.id],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
        )
        .optional()?;
    let Some((raw, saved_at, remote)) = stored else {
        return Ok(());
    };
    // A damaged definition cannot be shown or restored.
    let Ok(previous) = Workflow::from_json(&raw) else {
        return Ok(());
    };
    let content = digest(&previous)?;
    if content == digest(next)? {
        return Ok(());
    }
    let reason = if matches!(
        change.reason,
        VersionReason::Restore
            | VersionReason::Refine
            | VersionReason::Json
            | VersionReason::Examples
            | VersionReason::WhatIf
    ) {
        change.reason
    } else if used_by_run(tx, &next.id, &saved_at, &content)? {
        VersionReason::Run
    } else {
        let reason = if change.remote {
            VersionReason::Remote
        } else {
            VersionReason::Edit
        };
        if change.remote == remote {
            let recent: bool = tx.query_row(
                "SELECT EXISTS(SELECT 1 FROM workflow_history
                 WHERE workflow_id = ?1 AND reason IN ('edit', 'remote')
                   AND kept_at > ?2 AND kept_at <= ?3)",
                params![
                    next.id,
                    (now - Duration::minutes(EDITING_MINUTES)).to_rfc3339(),
                    now.to_rfc3339()
                ],
                |row| row.get(0),
            )?;
            if recent {
                return Ok(());
            }
        }
        reason
    };
    // The same content is listed once, where it was used last.
    tx.execute(
        "DELETE FROM workflow_history WHERE workflow_id = ?1 AND digest = ?2",
        params![next.id, content],
    )?;
    tx.execute(
        "INSERT INTO workflow_history (workflow_id, reason, digest, definition, saved_at, kept_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
        params![
            next.id,
            reason.as_str(),
            content,
            raw,
            saved_at,
            now.to_rfc3339()
        ],
    )?;
    tx.execute(
        "DELETE FROM workflow_history WHERE workflow_id = ?1 AND id NOT IN (
           SELECT id FROM (
             SELECT id, ROW_NUMBER() OVER newest AS place,
                    SUM(LENGTH(CAST(definition AS BLOB))) OVER newest AS bytes
             FROM workflow_history WHERE workflow_id = ?1
             WINDOW newest AS (ORDER BY id DESC)
           ) WHERE place = 1 OR (place <= ?2 AND bytes <= ?3)
         )",
        params![next.id, MAX_VERSIONS as i64, MAX_VERSION_BYTES as i64],
    )?;
    Ok(())
}

fn version(row: &rusqlite::Row<'_>) -> rusqlite::Result<WorkflowVersion> {
    Ok(WorkflowVersion {
        id: row.get(0)?,
        reason: VersionReason::parse(&row.get::<_, String>(1)?),
        saved_at: row
            .get::<_, String>(2)?
            .parse()
            .unwrap_or_else(|_| Utc::now()),
    })
}

impl SqliteDb {
    /// The kept versions of a workflow, newest first.
    pub fn list_workflow_versions(&self, workflow_id: &str) -> DbResult<Vec<WorkflowVersion>> {
        let conn = self.connection()?;
        let mut stmt = conn.prepare(
            "SELECT id, reason, saved_at FROM workflow_history
             WHERE workflow_id = ?1 ORDER BY id DESC",
        )?;
        let rows = stmt.query_map([workflow_id], version)?;
        Ok(rows.collect::<Result<_, _>>()?)
    }

    /// One version of this workflow. `None` once it is no longer kept.
    pub fn get_workflow_version(
        &self,
        workflow_id: &str,
        id: i64,
    ) -> DbResult<Option<WorkflowVersionContent>> {
        let conn = self.connection()?;
        let row = conn
            .query_row(
                "SELECT id, reason, saved_at, definition FROM workflow_history
                 WHERE workflow_id = ?1 AND id = ?2",
                params![workflow_id, id],
                |row| Ok((version(row)?, row.get::<_, String>(3)?)),
            )
            .optional()?;
        row.map(|(version, raw)| {
            Ok(WorkflowVersionContent {
                version,
                definition: Workflow::from_json(&raw)?,
            })
        })
        .transpose()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::workflow::sample_workflow;

    /// Saves one workflow at minutes on a clock that ends now.
    struct Editor {
        db: SqliteDb,
        start: DateTime<Utc>,
        id: String,
    }

    impl Editor {
        fn new(db: SqliteDb) -> Self {
            Self {
                db,
                start: Utc::now() - Duration::minutes(1000),
                id: "wf".into(),
            }
        }
        fn workflow(&self, name: &str) -> Workflow {
            Workflow {
                id: self.id.clone(),
                name: name.into(),
                ..sample_workflow()
            }
        }
        fn save_as(&self, minute: i64, name: &str, change: Change) {
            let at = self.start + Duration::minutes(minute);
            self.db
                .save_workflow_at(&self.workflow(name), None, change, at)
                .unwrap();
        }
        fn save(&self, minute: i64, name: &str) {
            self.save_as(minute, name, Change::default());
        }
        fn kept(&self) -> Vec<(String, VersionReason)> {
            self.db
                .list_workflow_versions(&self.id)
                .unwrap()
                .into_iter()
                .map(|v| (self.content(v.id).definition.name, v.reason))
                .collect()
        }
        fn content(&self, id: i64) -> WorkflowVersionContent {
            self.db.get_workflow_version(&self.id, id).unwrap().unwrap()
        }
        fn names(&self) -> Vec<String> {
            self.kept().into_iter().map(|(name, _)| name).collect()
        }
    }

    fn editor() -> Editor {
        Editor::new(SqliteDb::open_in_memory().unwrap())
    }

    fn because(reason: VersionReason) -> Change {
        Change {
            reason,
            ..Change::default()
        }
    }

    const REMOTE: Change = Change {
        reason: VersionReason::Edit,
        remote: true,
    };

    #[test]
    fn editing_keeps_the_version_before_it_and_then_one_per_ten_minutes() {
        let e = editor();
        e.save(0, "first");
        assert!(e.kept().is_empty());
        for minute in 100..125 {
            e.save(minute, &format!("edit {minute}"));
        }
        assert_eq!(e.names(), ["edit 119", "edit 109", "first"]);
        // The state in which the person left it is kept when they return.
        e.save(200, "after a break");
        assert_eq!(
            e.kept()[0],
            ("edit 124".to_string(), VersionReason::Edit),
            "the last state before the break"
        );
        let newest = e.db.list_workflow_versions("wf").unwrap().remove(0);
        assert_eq!(newest.saved_at, e.start + Duration::minutes(124));
    }

    #[test]
    fn large_changes_always_keep_the_version_before_them() {
        let e = editor();
        e.save(0, "a");
        e.save(1, "b");
        e.save_as(2, "c", because(VersionReason::Refine));
        e.save_as(3, "d", because(VersionReason::Json));
        e.save_as(4, "e", because(VersionReason::Restore));
        e.save(5, "f");
        assert_eq!(
            e.kept(),
            [
                ("d".to_string(), VersionReason::Restore),
                ("c".to_string(), VersionReason::Json),
                ("b".to_string(), VersionReason::Refine),
                ("a".to_string(), VersionReason::Edit),
            ]
        );
    }

    #[test]
    fn another_device_never_replaces_a_local_version_that_is_not_kept() {
        let e = editor();
        e.save(0, "a");
        e.save(1, "local");
        e.save_as(2, "remote 1", REMOTE);
        e.save_as(3, "remote 2", REMOTE);
        e.save(4, "local again");
        e.save_as(5, "remote 3", REMOTE);
        assert_eq!(
            e.kept(),
            [
                ("local again".to_string(), VersionReason::Remote),
                ("remote 2".to_string(), VersionReason::Edit),
                ("local".to_string(), VersionReason::Remote),
                ("a".to_string(), VersionReason::Edit),
            ]
        );
    }

    #[test]
    fn a_version_that_a_run_used_is_kept_once_it_changes() {
        let e = editor();
        e.save(997, "a");
        e.save(998, "ran");
        e.db.create_run("run", "wf", &Default::default()).unwrap();
        assert_eq!(e.names(), ["a"]);
        // A run of an unchanged workflow keeps nothing extra.
        e.save(1001, "ran");
        assert_eq!(e.names(), ["a"]);
        e.save(1001, "after the run");
        e.save(1002, "more");
        assert_eq!(e.kept()[0], ("ran".to_string(), VersionReason::Run));
        assert_eq!(e.names(), ["ran", "a"]);
        // It stays when the run is deleted.
        e.db.finish_run("run", crate::db::RunStatus::Succeeded)
            .unwrap();
        assert!(e.db.delete_run("run").unwrap());
        assert_eq!(e.names(), ["ran", "a"]);
    }

    #[test]
    fn a_used_version_is_found_behind_many_other_runs() {
        let e = editor();
        e.save(998, "ran");
        e.db.create_run("run", "wf", &Default::default()).unwrap();
        let other = e.workflow("from another branch");
        for n in 0..30 {
            e.db.create_run_with_workflow(&format!("later-{n}"), &other, &Default::default())
                .unwrap();
        }
        e.save(1002, "after the run");
        assert_eq!(e.kept(), [("ran".to_string(), VersionReason::Run)]);
    }

    #[test]
    fn identical_versions_are_listed_once_where_they_were_used_last() {
        let e = editor();
        e.save(0, "a");
        for (minute, name) in [(1, "b"), (2, "a"), (3, "b"), (4, "a"), (5, "c")] {
            e.save_as(minute, name, because(VersionReason::Restore));
        }
        assert_eq!(e.names(), ["a", "b"]);
        // Every map lists the same settings in another order.
        let arguments = || {
            let mut w = e.workflow("c");
            w.nodes[1].config.mcp_args = Some(
                (0..8)
                    .map(|i| (i.to_string(), "value".to_string()))
                    .collect(),
            );
            w
        };
        for minute in 6..20 {
            let at = e.start + Duration::minutes(minute);
            e.db.save_workflow_at(&arguments(), None, because(VersionReason::Json), at)
                .unwrap();
        }
        assert_eq!(e.names(), ["c", "a", "b"]);
    }

    #[test]
    fn count_and_size_limits_drop_the_oldest_and_never_the_newest() {
        let e = editor();
        for minute in 0..=(MAX_VERSIONS as i64 + 5) {
            e.save_as(
                minute,
                &format!("v{minute}"),
                because(VersionReason::Restore),
            );
        }
        let names = e.names();
        assert_eq!(names.len(), MAX_VERSIONS);
        assert_eq!(names[0], format!("v{}", MAX_VERSIONS + 4));
        assert_eq!(names.last().unwrap(), "v5");

        let large = |minute: i64, name: &str, bytes: usize| {
            let mut w = e.workflow(name);
            w.nodes[1].config.prompt = Some("é".repeat(bytes / 2));
            let at = e.start + Duration::minutes(minute);
            e.db.save_workflow_at(&w, None, because(VersionReason::Restore), at)
                .unwrap();
        };
        large(100, "large 1", MAX_VERSION_BYTES / 2 - 5000);
        large(101, "large 2", MAX_VERSION_BYTES / 2 - 5000);
        large(102, "too large", MAX_VERSION_BYTES + 10);
        let names = e.names();
        assert_eq!(names[..2], ["large 2", "large 1"]);
        assert!(names.len() < 15, "the oldest made room: {names:?}");
        e.save_as(103, "small", because(VersionReason::Restore));
        assert_eq!(e.names(), ["too large"]);
        e.save_as(104, "next", because(VersionReason::Restore));
        assert_eq!(e.names(), ["small"]);
    }

    #[test]
    fn a_refused_save_keeps_nothing_and_deletion_removes_every_version() {
        let e = editor();
        e.save(0, "a");
        let stale = Some(e.start - Duration::minutes(1));
        let change = because(VersionReason::Restore);
        assert!(e
            .db
            .save_workflow_version(&e.workflow("b"), stale, change)
            .is_err());
        assert!(e.kept().is_empty());
        e.save_as(1, "b", change);
        assert_eq!(e.names(), ["a"]);
        let id = e.db.list_workflow_versions("wf").unwrap()[0].id;
        // A version is only readable through its own workflow.
        assert!(e.db.get_workflow_version("other", id).unwrap().is_none());
        assert!(e.db.delete_workflow("wf").unwrap());
        assert!(e.db.get_workflow_version("wf", id).unwrap().is_none());
        // A new version never takes the id of a deleted one.
        e.save(2, "a");
        e.save_as(3, "b", change);
        assert!(e.db.list_workflow_versions("wf").unwrap()[0].id > id);
    }

    #[test]
    fn a_failed_history_write_fails_the_save_too() {
        let e = editor();
        e.save(0, "a");
        e.db.connection()
            .unwrap()
            .execute_batch(
                "CREATE TRIGGER full BEFORE INSERT ON workflow_history
                 BEGIN SELECT RAISE(ABORT, 'disk full'); END;",
            )
            .unwrap();
        assert!(e
            .db
            .save_workflow_version(&e.workflow("b"), None, Change::default())
            .is_err());
        assert_eq!(e.db.get_workflow("wf").unwrap().unwrap().name, "a");
    }

    #[test]
    fn a_damaged_or_older_definition_does_not_block_saving() {
        let e = editor();
        e.save(0, "a");
        let set = |raw: &str| {
            e.db.connection()
                .unwrap()
                .execute("UPDATE workflows SET definition = ?1", [raw])
                .unwrap();
        };
        set("not json");
        e.save(1, "b");
        assert!(e.kept().is_empty());
        set(r#"{"schemaVersion":2,"id":"wf","name":"old"}"#);
        e.save(2, "c");
        let kept = e.content(e.db.list_workflow_versions("wf").unwrap()[0].id);
        assert_eq!(kept.definition.name, "old");
        assert_eq!(
            kept.definition.schema_version,
            crate::workflow::CURRENT_SCHEMA_VERSION
        );
    }

    #[test]
    fn older_databases_and_older_apps_work_without_a_manual_step() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("orchevia.db");
        Editor::new(SqliteDb::open(&path).unwrap()).save(0, "before the update");
        rusqlite::Connection::open(&path)
            .unwrap()
            .execute_batch(
                "DROP TABLE workflow_history; ALTER TABLE workflows DROP COLUMN remote_at;",
            )
            .unwrap();
        let e = Editor::new(SqliteDb::open(&path).unwrap());
        assert!(e.kept().is_empty());
        e.save(1, "after the update");
        assert_eq!(e.names(), ["before the update"]);
        e.save_as(2, "remote", REMOTE);

        // The statements of 1.0.2 on the same file.
        let old = rusqlite::Connection::open(&path).unwrap();
        old.execute_batch("PRAGMA foreign_keys = ON;").unwrap();
        let raw = serde_json::to_string(&e.workflow("older app")).unwrap();
        old.execute(
            "INSERT INTO workflows (id, name, definition, created_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5)
             ON CONFLICT(id) DO UPDATE SET name = excluded.name, definition = excluded.definition, updated_at = excluded.updated_at",
            params!["wf", "older app", raw, "x", (e.start + Duration::minutes(3)).to_rfc3339()],
        )
        .unwrap();
        // Its edit counts as made on this computer, although `remote_at` is set.
        e.save_as(4, "remote again", REMOTE);
        assert_eq!(e.names()[0], "older app");
        assert_eq!(
            old.execute("DELETE FROM workflows WHERE id = 'wf'", [])
                .unwrap(),
            1
        );
        assert!(e.kept().is_empty());
    }

    #[test]
    fn reasons_read_the_same_in_the_app_the_browser_and_the_database() {
        for (reason, name) in [
            (VersionReason::Restore, "restore"),
            (VersionReason::Refine, "refine"),
            (VersionReason::Json, "json"),
            (VersionReason::Examples, "examples"),
            (VersionReason::WhatIf, "whatIf"),
            (VersionReason::Remote, "remote"),
            (VersionReason::Run, "run"),
            (VersionReason::Edit, "edit"),
        ] {
            assert_eq!(serde_json::json!(reason), name);
            assert_eq!(reason.as_str(), name);
            assert_eq!(VersionReason::parse(name), reason);
        }
        // A newer browser must not make a save fail.
        assert_eq!(VersionReason::parse("something new"), VersionReason::Edit);
        assert_eq!(MAX_VERSIONS, 50);
    }
}
