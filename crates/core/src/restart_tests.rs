//! What is left when the program is killed, the computer sleeps or its clock
//! jumps: nothing runs twice, and what waits for the person still waits.

use crate::db::{RunStatus, SqliteDb};
use crate::engine::{CancellationRegistry, Engine, EngineError};
use crate::ownership::{open_for_app, Process};
use crate::schedule::{check_window, Schedule};
use crate::scheduler::{RunStarter, Scheduler};
use crate::workflow::Workflow;
use chrono::{DateTime, Duration, Utc};
use serde_json::json;
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::{Arc, Mutex};

/// Tells the test binary to be the app that gets killed, in this folder.
const KILLED_APP: &str = "ORCHEVIA_TEST_KILLED_APP";

fn start(folder: &Path) -> (Arc<SqliteDb>, Engine) {
    let path = folder.join("orchevia.db");
    let wait = std::time::Duration::from_secs(5);
    let process = Arc::new(Process::app(&path, wait).unwrap());
    let (db, _) = open_for_app(&path, Some(process), "1.2.0", wait).unwrap();
    let db = Arc::new(db);
    let engine = Engine::new(Arc::clone(&db), CancellationRegistry::default());
    (db, engine)
}

/// Steps in one row. Each writes its name to the file `steps`, once each time it
/// is done, so the file tells what really happened.
fn workflow(id: &str, folder: &Path, steps: &[&str]) -> Workflow {
    let mut nodes = vec![json!({"id": "start", "type": "start"})];
    nodes.extend(steps.iter().map(|step| match *step {
        "gate" => json!({"id": "gate", "type": "approval"}),
        // Begins, and ends only when the file `go` is there.
        "long" => json!({"id": "long", "type": "command", "config": {"executable": "sh", "args":
            ["-c", "echo long-began | tee -a steps; n=0; while [ ! -e go ] && [ $n -lt 300 ]; do sleep 0.1; n=$((n+1)); done"]}}),
        name => json!({"id": name, "type": "command", "config": {"executable": "sh", "args":
            ["-c", format!("echo {id}-{name} >> steps")]}}),
    }));
    nodes.push(json!({"id": "end", "type": "end"}));
    let edges: Vec<_> = nodes
        .windows(2)
        .enumerate()
        .map(|(i, pair)| json!({"id": format!("e{i}"), "source": pair[0]["id"], "target": pair[1]["id"]}))
        .collect();
    serde_json::from_value(json!({
        "schemaVersion": crate::workflow::CURRENT_SCHEMA_VERSION, "id": id, "name": id,
        "defaults": {"repoDir": folder}, "nodes": nodes, "edges": edges,
    }))
    .unwrap()
}

async fn run(db: &SqliteDb, engine: &Engine, workflow: &Workflow) {
    db.upsert_workflow(workflow).unwrap();
    engine
        .start_run(workflow, &workflow.id, &HashMap::new())
        .unwrap();
    engine.execute(workflow.clone(), workflow.id.clone()).await;
}

fn done(folder: &Path) -> Vec<String> {
    let text = std::fs::read_to_string(folder.join("steps")).unwrap_or_default();
    text.lines().map(str::to_string).collect()
}

fn status(db: &SqliteDb, run: &str) -> RunStatus {
    db.get_run(run).unwrap().unwrap().status
}

/// Approve it twice, as from two windows. Only one decision counts.
async fn approve_twice(engine: &Engine, workflow: &Workflow) {
    let id = &workflow.id;
    let (one, two) = tokio::join!(
        engine.approve_run(id, true, None, workflow.clone()),
        engine.approve_run(id, true, None, workflow.clone()),
    );
    let refused = [one, two]
        .iter()
        .filter(|result| matches!(result, Err(EngineError::NotPaused(_))))
        .count();
    assert_eq!(refused, 1);
}

/// Does nothing by itself. The test below starts it as another process.
#[test]
fn the_app_that_gets_killed() {
    let Some(folder) = std::env::var_os(KILLED_APP).map(PathBuf::from) else {
        return;
    };
    let runtime = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .unwrap();
    runtime.block_on(async {
        let (db, engine) = start(&folder);
        run(
            &db,
            &engine,
            &workflow("waits", &folder, &["one", "gate", "two"]),
        )
        .await;
        let other = folder.join("other");
        run(
            &db,
            &engine,
            &workflow("works", &other, &["one", "long", "two"]),
        )
        .await;
    });
}

#[tokio::test]
async fn a_killed_app_repeats_no_step_and_keeps_the_approval() {
    let dir = tempfile::tempdir().unwrap();
    let folder = dir.path();
    let other = folder.join("other");
    std::fs::create_dir(&other).unwrap();
    let mut app = Command::new(std::env::current_exe().unwrap())
        .args(["restart_tests::the_app_that_gets_killed", "--exact"])
        .env(KILLED_APP, folder)
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .spawn()
        .unwrap();
    for _ in 0..600 {
        if done(&other).len() == 2 {
            break;
        }
        std::thread::sleep(std::time::Duration::from_millis(50));
    }
    // What the step says is saved in short intervals.
    std::thread::sleep(std::time::Duration::from_secs(1));
    app.kill().unwrap();
    app.wait().unwrap();
    assert_eq!(done(&other), ["works-one", "long-began"]);

    // Twice, because the second start must not find more to do than the first.
    for _ in 0..2 {
        let (db, engine) = start(folder);
        engine.resume_waiting_parents();
        assert_eq!(status(&db, "waits"), RunStatus::Paused);
        assert_eq!(status(&db, "works"), RunStatus::Failed);
        let rows = db.list_node_results("works").unwrap();
        let said = |step: &str| -> Vec<(String, String)> {
            rows.iter()
                .filter(|row| row.node_id == step)
                .map(|row| (row.status.clone(), row.error.clone().unwrap_or_default()))
                .collect()
        };
        assert_eq!(said("one"), [("succeeded".to_string(), String::new())]);
        let closed = "Orchevia closed while this step was in progress.";
        assert_eq!(said("long"), [("failed".to_string(), closed.to_string())]);
        assert!(said("two").is_empty());
        let step = rows.iter().find(|row| row.node_id == "long").unwrap();
        assert_eq!(step.stdout.trim(), "long-began");
        assert_eq!(done(&other), ["works-one", "long-began"]);
    }

    let (db, engine) = start(folder);
    let waits = db.get_run_workflow("waits").unwrap().unwrap();
    approve_twice(&engine, &waits).await;
    assert_eq!(status(&db, "waits"), RunStatus::Succeeded);
    assert_eq!(done(folder), ["waits-one", "waits-two"]);
    // Let the step of the killed app end.
    std::fs::write(other.join("go"), "").unwrap();
}

#[tokio::test]
async fn an_approval_outlives_a_day_of_sleep_and_a_changed_clock() {
    // As if the clock moved forward by a day and a bit since the run stopped, or
    // back, so that its times are in the future.
    for hours in [-26, 26] {
        let dir = tempfile::tempdir().unwrap();
        let folder = dir.path();
        let waits = workflow("waits", folder, &["one", "gate", "two"]);
        {
            let (db, engine) = start(folder);
            run(&db, &engine, &waits).await;
            let at = (Utc::now() + Duration::hours(hours)).to_rfc3339();
            let conn = db.connection().unwrap();
            conn.execute("UPDATE runs SET started_at = ?1, finished_at = ?1", [&at])
                .unwrap();
            conn.execute(
                "UPDATE node_results SET started_at = ?1, finished_at = ?1",
                [&at],
            )
            .unwrap();
        }
        let (db, engine) = start(folder);
        assert_eq!(status(&db, "waits"), RunStatus::Paused);
        assert_eq!(db.list_active_runs().unwrap().len(), 1);
        approve_twice(&engine, &waits).await;
        assert_eq!(status(&db, "waits"), RunStatus::Succeeded, "{hours} hours");
        assert_eq!(done(folder), ["waits-one", "waits-two"], "{hours} hours");
    }
}

#[derive(Default)]
struct Started(Mutex<Vec<String>>);

impl RunStarter for Started {
    fn start_workflow_run(
        &self,
        workflow_id: &str,
        _: &HashMap<String, String>,
    ) -> Result<String, String> {
        let mut all = self.0.lock().unwrap();
        all.push(workflow_id.to_string());
        Ok(format!("run-{}", all.len()))
    }
}

/// The app stays open while the computer sleeps for a day over many slots.
#[tokio::test]
async fn after_a_day_of_sleep_each_schedule_does_what_its_policy_says() {
    let db = Arc::new(SqliteDb::open_in_memory().unwrap());
    // Between two slots: hourly ones are due at the full hour.
    let now: DateTime<Utc> = "2026-03-10T12:20:00Z".parse().unwrap();
    let asleep = now - Duration::hours(25);
    for (id, policy) in [("catches-up", "runOnce"), ("waits", "skip")] {
        db.upsert_workflow(&workflow(id, Path::new("/"), &["one"]))
            .unwrap();
        let schedule: Schedule = serde_json::from_value(json!({
            "id": id, "name": id, "workflowId": id, "timezone": "utc",
            "kind": {"kind": "interval", "everySecs": 3600},
            "enabled": true, "trusted": true, "missedPolicy": policy,
            "nextRunAt": asleep + Duration::minutes(10),
        }))
        .unwrap();
        db.upsert_schedule(&schedule).unwrap();
    }
    let started = Arc::new(Started::default());
    let starter: Arc<dyn RunStarter> = started.clone();
    let scheduler = Scheduler::new(Arc::clone(&db));
    // The computer was awake for only half a minute since the check before.
    let awake = std::time::Duration::from_secs(30);
    scheduler
        .tick(&starter, now, check_window(Some(asleep), awake, now))
        .await;
    let next = now + Duration::seconds(30);
    scheduler
        .tick(&starter, next, check_window(Some(now), awake, next))
        .await;
    assert_eq!(*started.0.lock().unwrap(), ["catches-up"]);
    for id in ["catches-up", "waits"] {
        let saved = db.get_schedule(id).unwrap().unwrap();
        assert!(saved.enabled && saved.next_run_at.is_some_and(|slot| slot > now));
        let said = saved.last_status.unwrap_or_default();
        assert_eq!(said.starts_with("skipped:"), id == "waits", "{id}: {said}");
    }
}
