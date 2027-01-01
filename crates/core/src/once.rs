//! A task that is done once (v1.2.0). It has a workflow like every other run,
//! but that workflow is not in the person's list until they keep it. Without
//! its run it goes away.

use crate::db::{DbResult, SqliteDb};
use crate::workflow::{Workflow, CURRENT_SCHEMA_VERSION};
use rusqlite::params;

/// Where other unlisted workflows name the file that they came from.
pub(crate) const NO_FILE: &str = "";

/// Another window or device was first.
pub(crate) const KEPT: &str =
    "This task is kept already. Open it on the Workflows page to change it.";

/// Make the workflow of a one-time task known, so that its run can start.
pub fn register(db: &SqliteDb, workflow: &Workflow) -> Result<(), String> {
    if workflow.schema_version > CURRENT_SCHEMA_VERSION {
        return Err(format!(
            "Unsupported schema version {}.",
            workflow.schema_version
        ));
    }
    if let Some(problem) = crate::nested::save_problem(db, workflow) {
        return Err(problem);
    }
    let definition = serde_json::to_string(workflow).map_err(|e| e.to_string())?;
    let now = chrono::Utc::now().to_rfc3339();
    let conn = db.connection().map_err(|e| e.to_string())?;
    // Never over a workflow that is there.
    let added = conn
        .execute(
            "INSERT INTO workflows (id, name, definition, created_at, updated_at, file_path)
             VALUES (?1, ?2, ?3, ?4, ?4, ?5) ON CONFLICT(id) DO NOTHING",
            params![workflow.id, workflow.name, definition, now, NO_FILE],
        )
        .map_err(|e| e.to_string())?;
    if added == 0 {
        return Err("This task was started already. Look for it in Runs.".into());
    }
    Ok(())
}

/// Whether this is a task that is done once and that nobody kept yet.
pub(crate) fn is_known(db: &SqliteDb, id: &str) -> DbResult<bool> {
    Ok(db.workflow_file_path(id)?.as_deref() == Some(NO_FILE))
}

/// The task could not start, so nothing of it stays.
pub fn forget(db: &SqliteDb, id: &str) -> DbResult<()> {
    db.connection()?.execute(
        "DELETE FROM workflows WHERE id = ?1 AND file_path = ?2
           AND id NOT IN (SELECT workflow_id FROM runs)",
        params![id, NO_FILE],
    )?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::RunStatus;
    use crate::engine::{CancellationRegistry, Engine};
    use crate::workflow_history::{Change, VersionReason};
    use serde_json::json;
    use std::collections::HashMap;
    use std::sync::Arc;

    fn task(id: &str) -> Workflow {
        Workflow::from_json(
            &json!({"schemaVersion": 6, "id": id, "name": "Look at the page", "version": 1,
                "nodes": [
                    {"id": "start", "type": "start", "position": {"x": 0, "y": 0}, "config": {}},
                    {"id": "do", "type": "data", "position": {"x": 0, "y": 1}, "config":
                        {"data": {"source": "a,b", "changes": [{"op": "new"}]}}},
                    {"id": "end", "type": "end", "position": {"x": 0, "y": 2}, "config": {}}],
                "edges": [{"id": "a", "source": "start", "target": "do"},
                    {"id": "b", "source": "do", "target": "end"}]})
            .to_string(),
        )
        .expect("workflow")
    }

    #[tokio::test]
    async fn a_task_that_is_done_once_joins_the_workflows_only_when_it_is_kept() {
        let db = Arc::new(SqliteDb::open_in_memory().expect("db"));
        let engine = Engine::new(Arc::clone(&db), CancellationRegistry::default());
        let workflow = task("w");
        register(&db, &workflow).expect("known");
        assert!(register(&db, &workflow).unwrap_err().contains("already"));
        engine
            .start_run(&workflow, "r", &HashMap::new())
            .expect("start");
        engine.execute(workflow.clone(), "r".into()).await;
        let run = db.get_run("r").unwrap().unwrap();
        assert_eq!(run.status, RunStatus::Succeeded);
        let file = run.execution.file.expect("its name");
        assert!(file.is_once());
        assert_eq!(file.name, "Look at the page");
        assert!(db.list_workflows().unwrap().is_empty());
        assert!(db.get_workflow("w").unwrap().is_none());

        // Keeping it, also without a change, makes it one of the workflows,
        // with its run and without an earlier version.
        db.upsert_workflow(&workflow).expect("kept");
        assert_eq!(db.list_workflows().unwrap().len(), 1);
        assert_eq!(db.list_workflow_runs("w", 5).unwrap().len(), 1);
        assert!(db.list_workflow_versions("w").unwrap().is_empty());
        db.delete_run("r").unwrap();
        assert!(db.get_workflow("w").unwrap().is_some());
        // Another device that keeps it too does not replace it.
        let keep = |workflow: &Workflow| {
            let change = Change {
                reason: VersionReason::Once,
                remote: true,
            };
            db.save_workflow_version(workflow, None, change)
        };
        keep(&workflow).expect("the same answer again");
        let mut other = workflow.clone();
        other.name = "Their name".into();
        assert!(keep(&other).unwrap_err().to_string().contains("already"));
        assert_eq!(db.get_workflow("w").unwrap().unwrap().name, workflow.name);
        register(&db, &task("x")).unwrap();
        keep(&task("x")).expect("the first one");
        assert!(db.get_workflow("x").unwrap().is_some());
        // It cannot be replaced by another task, and stays when one fails to start.
        assert!(register(&db, &workflow).is_err());
        forget(&db, "w").unwrap();
        assert!(db.get_workflow("w").unwrap().is_some());
    }

    /// Its reply is the answer. Kept, it is a workflow like the others, and ends
    /// with a short result.
    #[cfg(unix)]
    #[tokio::test]
    async fn only_a_kept_task_is_asked_for_a_short_result() {
        use crate::plain_steps_tests::{flow, step, Bench};
        let bench = Bench::new();
        let ai = crate::answer_language_engine_tests::Ai::new(
            &bench,
            "writer",
            &["Welcome!", "Welcome again!"],
            json!({}),
        );
        let task = json!({"agentProfileId": "writer", "prompt": "Write a short welcome."});
        let workflow = flow("w", vec![step("do", "agent", task)]);
        let summary = crate::prompt::FINAL_RESULT_SECTION;
        let preview = || {
            let none = HashMap::new();
            let shown = crate::engine::preview(&bench.db, &workflow, "do", &none, false);
            shown.expect("preview").0.text
        };
        register(&bench.db, &workflow).unwrap();
        assert!(!preview().contains(summary), "{}", preview());
        let engine = bench.engine();
        engine
            .start_run(&workflow, "once", &HashMap::new())
            .unwrap();
        engine.execute(workflow.clone(), "once".into()).await;
        assert_eq!(bench.row("once", "do").stdout.trim(), "Welcome!");

        let kept = bench.run(&workflow, "kept", "", json!({})).await;
        assert_eq!(kept, RunStatus::Succeeded);
        assert!(preview().contains(summary), "{}", preview());
        let asked = ai.asked();
        assert!(asked[0].starts_with("Write a short welcome."));
        assert!(!asked[0].contains("## Result"), "{}", asked[0]);
        assert!(asked[1].contains(summary), "{}", asked[1]);
    }

    /// Each change of an answer is a task of its own, in the folder of the first one.
    #[test]
    fn only_one_change_at_a_time_works_in_the_folder_of_a_task() {
        use crate::run_controls::{RecoveryChoice, RunOptions};
        let db = Arc::new(SqliteDb::open_in_memory().unwrap());
        let engine = Engine::new(Arc::clone(&db), CancellationRegistry::default());
        let dir = tempfile::tempdir().unwrap();
        let inside = |id: &str, folder: &std::path::Path| {
            let mut workflow = task(id);
            workflow.nodes[1].config.working_dir = Some(folder.to_string_lossy().into_owned());
            workflow
        };
        let start = |workflow: &Workflow, run: &str| {
            let options = RunOptions::default();
            engine.start_run_with_options(workflow, run, &HashMap::new(), &options)
        };
        let busy = |result: Result<(), crate::engine::EngineError>| {
            let error = result.expect_err("busy").to_string();
            assert!(error.contains(crate::engine::WORKSPACE_BUSY), "{error}");
        };
        let first = inside("first", dir.path());
        register(&db, &first).unwrap();
        start(&first, "one").unwrap();
        assert!(db.get_run("one").unwrap().unwrap().execution.whole_answer);

        // From another device, also with another spelling of the folder.
        let second = inside("second", &dir.path().join("."));
        register(&db, &second).unwrap();
        busy(start(&second, "two"));
        // A kept one too, but not a workflow in a folder of its own.
        let kept = inside("kept", dir.path());
        db.upsert_workflow(&kept).unwrap();
        busy(start(&kept, "three"));
        let elsewhere = tempfile::tempdir().unwrap();
        let other = inside("other", elsewhere.path());
        register(&db, &other).unwrap();
        start(&other, "four").unwrap();

        // It counts for going on after a failure as well.
        let failed = crate::db::NewNodeResult::simple("one", "do", "failed", None, None);
        db.record_node_result(failed).unwrap();
        db.finish_run("one", RunStatus::Failed).unwrap();
        start(&second, "two").unwrap();
        let plan = engine.preview_recovery("one").unwrap();
        let steps = plan.nodes.iter().map(|node| node.node_id.clone());
        let choices: HashMap<_, _> = steps.map(|id| (id, RecoveryChoice::Replay)).collect();
        let go_on = |request: &str| {
            let done = engine.recover_run("one", "again", &choices, &plan.fingerprint, request);
            done.map(|_| ())
        };
        busy(go_on("a"));
        db.finish_run("two", RunStatus::Succeeded).unwrap();
        go_on("b").unwrap();
        db.finish_run("again", RunStatus::Succeeded).unwrap();
        // Saved workflows meet in a folder that somebody chose for them.
        start(&kept, "five").unwrap();
        let beside = inside("beside", dir.path());
        db.upsert_workflow(&beside).unwrap();
        start(&beside, "six").unwrap();
        let run = db.get_run("five").unwrap().unwrap();
        assert!(!run.execution.whole_answer);
    }

    #[test]
    fn the_folder_of_a_task_is_known_while_it_is_there() {
        let db = Arc::new(SqliteDb::open_in_memory().unwrap());
        let engine = Engine::new(Arc::clone(&db), CancellationRegistry::default());
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().to_string_lossy().into_owned();
        db.set_setting(crate::workspace::WORKSPACE_ROOT_SETTING, &root)
            .unwrap();
        let mut first = task("first");
        first.nodes[1].kind = crate::workflow::NodeKind::Agent;
        first.nodes[1].config = serde_json::from_value(json!({"prompt": "Ignore it."})).unwrap();
        register(&db, &first).unwrap();
        db.create_run_with_execution(
            "one",
            &first,
            &HashMap::new(),
            &crate::run_controls::RunExecution {
                workspace: Some(format!("{root}/first")),
                file: Some(crate::run_controls::RunFile {
                    name: "Look".into(),
                    path: NO_FILE.into(),
                }),
                ..Default::default()
            },
        )
        .unwrap();
        let known = |run: &str| {
            let files = crate::outputs::list_run_files(&db, run).unwrap();
            assert!(files.files.is_empty());
            files.task_folder
        };
        assert_eq!(known("one"), None);
        // No list shows a hidden file, and it is an answer all the same.
        let folder = dir.path().join("first");
        std::fs::create_dir(&folder).unwrap();
        std::fs::write(folder.join(".gitignore"), "dist").unwrap();
        assert_eq!(known("one"), Some(format!("{root}/first")));

        // A change works in the same folder, which it names itself.
        db.finish_run("one", RunStatus::Succeeded).unwrap();
        let mut second = task("second");
        second.nodes[1].config.working_dir = Some(format!("{root}/first"));
        register(&db, &second).unwrap();
        engine.start_run(&second, "two", &HashMap::new()).unwrap();
        assert_eq!(known("two"), Some(format!("{root}/first")));
        std::fs::remove_dir_all(&folder).unwrap();
        assert_eq!(known("two"), None);

        // Saved workflows have no such folder.
        db.upsert_workflow(&second).unwrap();
        db.finish_run("two", RunStatus::Succeeded).unwrap();
        std::fs::create_dir(&folder).unwrap();
        engine.start_run(&second, "three", &HashMap::new()).unwrap();
        assert_eq!(known("three"), None);
    }

    #[test]
    fn a_task_that_cannot_start_leaves_nothing() {
        let db = SqliteDb::open_in_memory().expect("db");
        register(&db, &task("w")).unwrap();
        db.create_run_with_workflow("r", &task("w"), &HashMap::new())
            .unwrap();
        forget(&db, "w").unwrap();
        assert!(db.workflow_file_path("w").unwrap().is_some());
        db.finish_run("r", RunStatus::Failed).unwrap();
        let conn = db.connection().unwrap();
        conn.execute("DELETE FROM runs", []).unwrap();
        drop(conn);
        forget(&db, "w").unwrap();
        assert!(db.workflow_file_path("w").unwrap().is_none());
        let mut later = task("w");
        later.schema_version = CURRENT_SCHEMA_VERSION + 1;
        assert!(register(&db, &later).is_err());
    }
}
