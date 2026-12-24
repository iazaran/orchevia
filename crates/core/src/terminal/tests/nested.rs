//! Steps that run another workflow, in a run that a command does itself.
use super::*;

fn below(workflow: &str) -> Value {
    json!({"type":"workflow","label":"Below","config":{"workflowId":workflow}})
}

fn only(db: &SqliteDb, workflow: &str) -> crate::db::StoredRun {
    let mut runs = db.list_all_runs().expect("runs");
    runs.retain(|run| run.workflow_id == workflow);
    assert_eq!(runs.len(), 1, "{runs:?}");
    runs.remove(0)
}

#[tokio::test]
async fn the_report_and_the_exit_code_cover_the_run_below() {
    let home = Home::new();
    home.save("low", "Low", json!([]), &[("s", shell("echo from below"))]);
    home.save("top", "Top", json!([]), &[("b", below("low"))]);
    let done = home.call(&["run", "top"]).await;
    assert_eq!(done.code, SUCCEEDED, "{}", done.err);
    assert!(done.out.contains("from below"), "{}", done.out);
    home.save("low", "Low", json!([]), &[("s", shell("exit 7"))]);
    let done = home.call(&["run", "top"]).await;
    assert_eq!(done.code, FAILED, "{}", done.err);
}

#[tokio::test]
async fn a_run_that_waits_below_goes_on_only_in_the_app() {
    let home = Home::new();
    home.save("low", "Low", json!([]), &[("gate", approval())]);
    home.save("mid", "Mid", json!([]), &[("b", below("low"))]);
    home.save(
        "top",
        "Top",
        json!([]),
        &[("b", below("mid")), ("after", shell("echo done > after"))],
    );
    let done = home.call(&["run", "top", "--json"]).await;
    assert_eq!(done.code, WAITS, "{}", done.err);
    let says = "waits for your approval in the workflow 'Low'";
    assert!(done.err.contains(says), "{}", done.err);
    let body = done.json();
    assert_eq!(body["waitsFor"], "approval");
    assert_eq!(body["waitsIn"], "Low");
    let top = body["runId"].as_str().unwrap().to_string();

    let app = home.app();
    let engine = Engine::new(Arc::clone(&app), CancellationRegistry::default());
    let low = only(&app, "low").id;
    let workflow = app.get_run_workflow(&low).unwrap().unwrap();
    let workflow = engine
        .claim_approval(&low, true, None, None, None, workflow)
        .unwrap()
        .expect("approved here");
    engine.execute(workflow, low).await;
    // Another command looks at the runs meanwhile. It ends too soon to work on
    // the ones above, so it leaves them to the app.
    let command = Arc::new(home.db_as_command());
    Engine::new(Arc::clone(&command), CancellationRegistry::default()).resume_waiting_parents();
    assert_eq!(command.own_running_runs().unwrap(), 0);
    for _ in 0..200 {
        engine.resume_waiting_parents();
        if app.get_run(&top).unwrap().unwrap().status == RunStatus::Succeeded {
            break;
        }
        tokio::time::sleep(Duration::from_millis(25)).await;
    }
    assert_eq!(
        app.get_run(&top).unwrap().unwrap().status,
        RunStatus::Succeeded
    );
    assert!(home.dir.path().join("after").exists());
}

#[tokio::test]
async fn runs_below_belong_to_the_command_and_end_with_it() {
    let home = Home::new();
    home.save("low", "Low", json!([]), &[("s", shell("echo x"))]);
    home.save("top", "Top", json!([]), &[("b", below("low"))]);
    let command = Arc::new(home.db_as_command());
    let engine = Engine::new(Arc::clone(&command), CancellationRegistry::default());
    let workflow = command.get_workflow("top").unwrap().unwrap().definition;
    engine
        .start_run(&workflow, "run-top", &Default::default())
        .unwrap();
    engine.execute(workflow, "run-top".into()).await;
    // As if the command was killed while both still worked.
    let low = only(&command, "low").id;
    for run in ["run-top", &low] {
        command.finish_run(run, RunStatus::Running).unwrap();
    }
    assert_eq!(
        command.own_running_runs().unwrap(),
        1,
        "one run to a person"
    );
    let app = home.app();
    ownership::close_stopped_runs(&app);
    assert_eq!(
        app.get_run(&low).unwrap().unwrap().status,
        RunStatus::Running
    );
    drop((engine, command));
    for _ in 0..100 {
        ownership::close_stopped_runs(&app);
        if app.get_run("run-top").unwrap().unwrap().status == RunStatus::Failed {
            break;
        }
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    for run in ["run-top", &low] {
        assert_eq!(app.get_run(run).unwrap().unwrap().status, RunStatus::Failed);
    }
}
