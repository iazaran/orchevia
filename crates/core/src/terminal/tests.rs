use super::*;
use crate::ownership::Process;

mod for_ais;
mod nested;

use serde_json::{json, Value};
use std::sync::Mutex;
use tokio::sync::mpsc::{unbounded_channel, UnboundedSender};

struct Home {
    dir: tempfile::TempDir,
}

struct Done {
    code: i32,
    out: String,
    err: String,
}

impl Done {
    fn json(&self) -> Value {
        serde_json::from_str(&self.out).expect("one JSON object on stdout")
    }
}

fn allowed(_: &SqliteDb, _: &str) -> Result<(), String> {
    Ok(())
}

impl Home {
    fn new() -> Self {
        Self {
            dir: tempfile::tempdir().expect("folder"),
        }
    }

    fn db_path(&self) -> PathBuf {
        self.dir.path().join("orchevia.db")
    }

    fn db(&self) -> SqliteDb {
        SqliteDb::open(&self.db_path()).expect("database")
    }

    /// Save a workflow of shell steps, one after the other.
    fn save(&self, id: &str, name: &str, inputs: Value, steps: &[(&str, Value)]) {
        let folder = self.dir.path().display().to_string();
        let mut nodes = vec![json!({"id":"start","type":"start"})];
        let mut edges = Vec::new();
        let mut last = "start";
        for (step, node) in steps {
            let mut node = node.clone();
            node["id"] = json!(step);
            nodes.push(node);
            edges.push(json!({"id":format!("to-{step}"),"source":last,"target":step}));
            last = step;
        }
        nodes.push(json!({"id":"end","type":"end"}));
        edges.push(json!({"id":"to-end","source":last,"target":"end"}));
        let workflow: Workflow = serde_json::from_value(json!({
            "schemaVersion": crate::CURRENT_SCHEMA_VERSION, "id": id, "name": name,
            "inputs": inputs, "defaults": {"repoDir": folder},
            "nodes": nodes, "edges": edges
        }))
        .expect("workflow");
        self.db().upsert_workflow(&workflow).expect("save");
    }

    async fn call(&self, line: &[&str]) -> Done {
        let (_keep, stop) = unbounded_channel();
        self.call_until(line, stop).await
    }

    async fn call_until(&self, line: &[&str], stop: UnboundedReceiver<()>) -> Done {
        let line: Vec<String> = line.iter().map(|word| word.to_string()).collect();
        let (mut out, mut err) = (Vec::new(), Vec::new());
        let code = Terminal {
            db_path: self.db_path(),
            version: "1.2.0",
            check: &allowed,
            prepare: |_| {},
            stop,
            out: &mut out,
            err: &mut err,
        }
        .execute(args::parse(&line).expect("arguments"))
        .await;
        Done {
            code,
            out: String::from_utf8(out).expect("text"),
            err: String::from_utf8(err).expect("text"),
        }
    }

    fn app(&self) -> Arc<SqliteDb> {
        let process = Process::app(&self.db_path(), Duration::ZERO).expect("app");
        let opened = ownership::open_for_app(
            &self.db_path(),
            Some(Arc::new(process)),
            "1.2.0",
            Duration::ZERO,
        );
        Arc::new(opened.expect("database").0)
    }

    async fn wait_for(&self, file: &str) {
        let path = self.dir.path().join(file);
        for _ in 0..200 {
            if path.exists() {
                return;
            }
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
        panic!("{file} never appeared");
    }
}

fn shell(script: &str) -> Value {
    json!({"type":"command","label":"Shell","config":{"executable":"sh","args":["-c", script]}})
}

fn approval() -> Value {
    json!({"type":"approval","label":"Look first","config":{"message":"OK?"}})
}

/// The part of the open app that commands talk to.
fn serve(db: Arc<SqliteDb>) -> tokio::task::JoinHandle<()> {
    tokio::spawn(async move {
        let registry = CancellationRegistry::default();
        loop {
            tokio::time::sleep(Duration::from_millis(20)).await;
            let engine = Engine::new(Arc::clone(&db), registry.clone());
            cancel_requested(&db, &engine);
            while let Ok(Some((id, request))) = db.take_run_request() {
                let request = request.expect("same version");
                let workflow = match request.target.workflow(&db) {
                    Ok(workflow) => workflow,
                    Err(reason) => {
                        db.answer_run_request(&id, &Err(reason)).unwrap();
                        continue;
                    }
                };
                let run_id = format!("run-app-{id}");
                let engine = Engine::new(Arc::clone(&db), registry.clone());
                let started = match &request.started_by {
                    Some(by) => engine.start_for_ai(&workflow, &run_id, &request.inputs, by),
                    None => engine.start_run(&workflow, &run_id, &request.inputs),
                };
                let answer = started.map(|_| run_id.clone()).map_err(|e| e.to_string());
                db.answer_run_request(&id, &answer).unwrap();
                if answer.is_ok() {
                    tokio::spawn(async move { engine.execute(workflow, run_id).await });
                }
            }
        }
    })
}

/// The run's process ids, written by its step.
fn is_running(pid: &str) -> bool {
    crate::process::test_support::running(pid.trim().parse().expect("a process id"))
}

#[tokio::test]
async fn a_run_prints_its_result_and_nothing_else_on_stdout() {
    let home = Home::new();
    home.save(
        "w1",
        "Say hello",
        json!([{"name":"who","required":true},{"name":"api_token"}]),
        &[(
            "say",
            shell("echo \"hello {{input.who}} {{input.api_token}}\""),
        )],
    );
    let done = home
        .call(&[
            "run",
            "say HELLO",
            "--input",
            "who=world",
            "--input",
            "api_token=quite-secret",
        ])
        .await;
    assert_eq!(done.code, SUCCEEDED, "{}", done.err);
    assert_eq!(done.out, "hello world [redacted]\n");
    assert!(done.err.contains("Shell: done"), "{}", done.err);
    assert!(!done.err.contains("quite-secret"));

    let done = home
        .call(&["run", "w1", "--json", "--input", "who=you"])
        .await;
    let body = done.json();
    assert_eq!(body["status"], "succeeded");
    assert_eq!(body["exitCode"], 0);
    assert_eq!(body["workflowName"], "Say hello");
    assert_eq!(body["result"], "hello you");
    assert_eq!(body["steps"][0]["exitCode"], 0);
    let run_id = body["runId"].as_str().expect("id");
    let status = home.call(&["status", run_id, "--json"]).await;
    assert_eq!(status.code, SUCCEEDED);
    assert_eq!(status.json()["result"], "hello you");
    // Its process is gone, and it left no lock behind.
    let locks = std::fs::read_dir(home.dir.path().join("locks")).unwrap();
    assert_eq!(locks.count(), 1, "only the turn file stays");
}

#[tokio::test]
async fn a_failed_run_has_its_own_code_and_says_why() {
    let home = Home::new();
    home.save("w", "Fails", json!([]), &[("bad", shell("exit 7"))]);
    let done = home.call(&["run", "w"]).await;
    assert_eq!((done.code, done.out.as_str()), (FAILED, ""));
    assert!(
        done.err.contains("The run failed. 'Shell':"),
        "{}",
        done.err
    );
    assert_eq!(
        home.call(&["run", "w", "--json"]).await.json()["exitCode"],
        1
    );
}

#[tokio::test]
async fn what_cannot_start_says_so() {
    let home = Home::new();
    let empty = home.call(&["list"]).await;
    assert_eq!((empty.code, empty.out.as_str()), (SUCCEEDED, ""));
    assert_eq!(home.call(&["run", "w"]).await.code, NOT_STARTED);
    assert_eq!(home.call(&["status", "r"]).await.code, NOT_STARTED);
    assert!(!home.db_path().exists(), "looking creates nothing");

    let inputs = json!([{"name":"topic","required":true}]);
    home.save("a", "Notes", inputs, &[("s", shell("true"))]);
    home.save("b", "notes", json!([]), &[("s", shell("true"))]);
    for (line, part) in [
        (vec!["run", "nothing"], "There is no workflow 'nothing'"),
        (vec!["run", "NOTES"], "Use an id: "),
        (vec!["run", "a"], "topic"),
        (
            vec!["run", "a", "--input", "topc=x"],
            "Its inputs are: topic.",
        ),
        (vec!["run", "b", "--input", "x=y"], "has no inputs"),
        (vec!["run", "b", "--no-wait"], "is not open"),
        (vec!["status", "r"], "There is no run 'r'"),
    ] {
        let done = home.call(&line).await;
        assert_eq!(done.code, NOT_STARTED, "{line:?}");
        assert!(done.err.contains(part), "{line:?}: {}", done.err);
        assert_eq!(done.out, "", "{line:?}");
    }
    assert!(home.db().list_runs(10).unwrap().is_empty());
    // An exact name wins over one in another case.
    assert_eq!(home.call(&["run", "notes"]).await.code, SUCCEEDED);
    let failed = home.call(&["run", "nothing", "--json"]).await.json();
    assert_eq!(failed["exitCode"], NOT_STARTED);
}

#[tokio::test]
async fn a_restore_that_waits_keeps_commands_out() {
    let home = Home::new();
    home.save("w", "W", json!([]), &[("s", shell("true"))]);
    std::fs::write(home.dir.path().join("restore-ready.db"), "").unwrap();
    let done = home.call(&["run", "w"]).await;
    assert_eq!(done.code, NOT_STARTED);
    assert!(done.err.contains("restore a backup"), "{}", done.err);
}

#[tokio::test]
async fn an_approval_pauses_the_run_and_the_app_can_continue_it() {
    let home = Home::new();
    home.save(
        "w",
        "Asks",
        json!([]),
        &[("first", shell("echo one")), ("gate", approval())],
    );
    let done = home.call(&["run", "w", "--json"]).await;
    assert_eq!(done.code, WAITS);
    assert!(done.err.contains("waits for your approval at 'Look first'"));
    assert!(done.err.contains("open Orchevia and choose Runs"));
    let body = done.json();
    assert_eq!(body["status"], "paused");
    assert_eq!(body["waitsFor"], "approval");
    assert_eq!(body.get("finishedAt"), None);
    let run_id = body["runId"].as_str().unwrap().to_string();

    let app = home.app();
    let engine = Engine::new(Arc::clone(&app), CancellationRegistry::default());
    let workflow = app.get_run_workflow(&run_id).unwrap().unwrap();
    let workflow = engine
        .claim_approval(&run_id, true, None, None, None, workflow)
        .unwrap()
        .expect("approved here");
    engine.execute(workflow, run_id.clone()).await;
    let run = app.get_run(&run_id).unwrap().unwrap();
    assert_eq!(run.status, RunStatus::Succeeded);
}

async fn start_long_run(
    home: Arc<Home>,
    line: &'static [&'static str],
) -> (tokio::task::JoinHandle<Done>, UnboundedSender<()>, String) {
    home.save(
        "w",
        "Long",
        json!([]),
        &[(
            "s",
            shell("sleep 60 & echo $! > child; echo $$ > parent; wait"),
        )],
    );
    let (ask, stop) = unbounded_channel();
    let runner = Arc::clone(&home);
    let task = tokio::spawn(async move { runner.call_until(line, stop).await });
    home.wait_for("parent").await;
    let child = std::fs::read_to_string(home.dir.path().join("child")).unwrap();
    assert!(is_running(&child));
    (task, ask, child)
}

#[tokio::test]
async fn ctrl_c_cancels_an_own_run_with_its_children() {
    let home = Arc::new(Home::new());
    let (task, ask, child) = start_long_run(Arc::clone(&home), &["run", "w"]).await;
    ask.send(()).unwrap();
    let done = task.await.unwrap();
    assert_eq!((done.code, done.out.as_str()), (INTERRUPTED, ""));
    assert!(done.err.contains("The run was cancelled."), "{}", done.err);
    assert!(!is_running(&child));
    assert_eq!(
        home.db().list_runs(1).unwrap()[0].status,
        RunStatus::Cancelled
    );
}

#[tokio::test]
async fn ctrl_c_before_the_start_starts_nothing() {
    let home = Home::new();
    home.save("w", "W", json!([]), &[("s", shell("touch ran"))]);
    let app = Arc::new(Mutex::new(None));
    for open in [false, true] {
        *app.lock().unwrap() = open.then(|| home.app());
        let (ask, stop) = unbounded_channel();
        ask.send(()).unwrap();
        let done = home.call_until(&["run", "w", "--json"], stop).await;
        assert_eq!(done.code, INTERRUPTED, "{}", done.err);
        let said = json!({"error": "Nothing was started.", "exitCode": INTERRUPTED});
        assert_eq!(done.json(), said);
        assert!(home.db().take_run_request().unwrap().is_none());
    }
    assert!(home.db().list_runs(5).unwrap().is_empty());
}

#[tokio::test]
async fn ctrl_c_during_the_start_cancels_before_the_first_step() {
    let home = Home::new();
    home.save("w", "W", json!([]), &[("s", shell("touch ran"))]);
    let db = Arc::new(home.db_as_command());
    let workflow = db.get_workflow("w").unwrap().unwrap().definition;
    let cancel = CancellationRegistry::default();
    cancel.flag_for("run-1");
    let engine = Engine::new(Arc::clone(&db), cancel);
    engine
        .start_run(&workflow, "run-1", &HashMap::new())
        .unwrap();
    let (ask, stop) = unbounded_channel();
    ask.send(()).unwrap();
    let (mut out, mut err) = (Vec::new(), Vec::new());
    let mut terminal = Terminal {
        db_path: home.db_path(),
        version: "1.2.0",
        check: &allowed,
        prepare: |_| {},
        stop,
        out: &mut out,
        err: &mut err,
    };
    let code = terminal
        .run_here(&db, &engine, workflow, "run-1".into(), None, false)
        .await;
    assert!(code.is_ok_and(|code| code == INTERRUPTED));
    let run = db.get_run("run-1").unwrap().unwrap();
    assert_eq!(run.status, RunStatus::Cancelled);
    assert!(!home.dir.path().join("ran").exists());
}

#[tokio::test]
async fn a_timeout_cancels_the_run() {
    let home = Arc::new(Home::new());
    let (task, _ask, child) = start_long_run(
        Arc::clone(&home),
        &["run", "w", "--json", "--timeout", "0.02"],
    )
    .await;
    let done = task.await.unwrap();
    assert_eq!(done.code, TIMED_OUT, "{}", done.err);
    assert_eq!(done.json()["status"], "cancelled");
    assert_eq!(done.json()["exitCode"], TIMED_OUT);
    assert!(!is_running(&child));
}

#[tokio::test]
async fn another_process_can_cancel_the_run() {
    let home = Arc::new(Home::new());
    let (task, _ask, child) = start_long_run(Arc::clone(&home), &["run", "w"]).await;
    let app = home.app();
    let run_id = app.list_runs(1).unwrap()[0].id.clone();
    let engine = Engine::new(Arc::clone(&app), CancellationRegistry::default());
    assert!(engine.cancel_run(&run_id).unwrap());
    assert_eq!(task.await.unwrap().code, FAILED);
    assert!(!is_running(&child));
}

#[tokio::test]
async fn the_open_app_does_the_run_and_the_command_watches() {
    let home = Arc::new(Home::new());
    let app = home.app();
    let serving = serve(Arc::clone(&app));
    home.save(
        "quick",
        "Quick",
        json!([{"name":"who","label":"Who is it for?","required":true}]),
        &[("s", shell("echo hi {{input.who}}"))],
    );
    let done = home.call(&["run", "quick", "--input", "who=you"]).await;
    assert_eq!((done.code, done.out.as_str()), (SUCCEEDED, "hi you\n"));
    assert!(app.list_runs(1).unwrap()[0].id.starts_with("run-app-"));

    let refused = home.call(&["run", "quick"]).await;
    assert_eq!(refused.code, NOT_STARTED);
    assert_eq!(
        refused.err,
        "“Who is it for?” needs an answer. Add it like this: --input who=…\n"
    );

    let started = home
        .call(&["run", "quick", "--no-wait", "--input", "who=x"])
        .await;
    assert_eq!(started.code, SUCCEEDED);
    assert!(started.out.starts_with("run-app-"), "{}", started.out);

    // Ctrl+C leaves the app's run alone; a timeout cancels it.
    let (task, ask, child) = start_long_run(Arc::clone(&home), &["run", "w", "--json"]).await;
    ask.send(()).unwrap();
    let left = task.await.unwrap();
    assert_eq!(left.code, INTERRUPTED);
    assert_eq!(left.json()["status"], "running");
    assert_eq!(left.json()["exitCode"], INTERRUPTED);
    assert!(
        left.err.contains("Orchevia continues the run"),
        "{}",
        left.err
    );
    assert!(is_running(&child));
    let run_id = app
        .list_runs(10)
        .unwrap()
        .into_iter()
        .find(|run| run.status == RunStatus::Running)
        .unwrap()
        .id;
    assert!(home.db_as_command().request_cancel(&run_id).unwrap());
    for _ in 0..100 {
        if app.get_run(&run_id).unwrap().unwrap().status == RunStatus::Cancelled {
            break;
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    assert!(!is_running(&child));
    serving.abort();
}

impl Home {
    fn db_as_command(&self) -> SqliteDb {
        ownership::open_for_command(&self.db_path(), "1.2.0").expect("database")
    }
}

#[tokio::test]
async fn when_the_app_closes_the_command_takes_over_only_what_it_never_took() {
    let home = Arc::new(Home::new());
    home.save("w", "W", json!([]), &[("s", shell("echo here"))]);
    // Open, but it closes before it looks at requests.
    let app = Arc::new(Mutex::new(Some(home.app())));
    let closing = Arc::clone(&app);
    let runner = Arc::clone(&home);
    let task = tokio::spawn(async move { runner.call(&["run", "w"]).await });
    tokio::time::sleep(Duration::from_millis(400)).await;
    closing.lock().unwrap().take();
    let done = task.await.unwrap();
    assert_eq!((done.code, done.out.as_str()), (SUCCEEDED, "here\n"));
    let db = home.db();
    assert_eq!(db.list_runs(10).unwrap().len(), 1);
    assert!(db.take_run_request().unwrap().is_none());
}

/// An app that starts the run for a command and then does nothing any more.
async fn an_app_that_hangs(
    home: &Arc<Home>,
    line: &'static [&'static str],
) -> (tokio::task::JoinHandle<Done>, Arc<SqliteDb>) {
    let app = home.app();
    home.save("w", "W", json!([]), &[("s", shell("true"))]);
    let workflow = app.get_workflow("w").unwrap().unwrap().definition;
    let asked = Arc::clone(home);
    let task = tokio::spawn(async move { asked.call(line).await });
    loop {
        if let Some((id, _)) = app.take_run_request().unwrap() {
            app.create_run_with_workflow("run-1", &workflow, &HashMap::new())
                .unwrap();
            app.answer_run_request(&id, &Ok("run-1".into())).unwrap();
            break;
        }
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    (task, app)
}

#[tokio::test]
async fn a_run_ends_as_failed_when_the_app_that_did_it_is_gone() {
    let home = Arc::new(Home::new());
    let (task, app) = an_app_that_hangs(&home, &["run", "w"]).await;
    tokio::time::sleep(Duration::from_millis(500)).await;
    drop(app);
    let done = task.await.unwrap();
    assert_eq!(done.code, FAILED);
    assert!(done.err.contains("The run failed."), "{}", done.err);
}

#[tokio::test]
async fn a_timeout_never_claims_that_a_working_run_was_cancelled() {
    let home = Arc::new(Home::new());
    let line = &["run", "w", "--json", "--timeout", "0.01"];
    let (task, app) = an_app_that_hangs(&home, line).await;
    let done = task.await.unwrap();
    assert_eq!(done.code, FAILED, "{}", done.err);
    let body = done.json();
    assert_eq!(body["status"], "running");
    assert_eq!(body["exitCode"], FAILED);
    let why = body["error"].as_str().unwrap();
    assert!(
        why.contains("run-1") && why.contains("still works"),
        "{why}"
    );
    assert!(done.err.contains(why), "{}", done.err);
    assert_eq!(app.runs_to_cancel().unwrap(), ["run-1"]);
}

/// The package was updated while an app from before 1.1.0 is still open.
#[tokio::test]
async fn commands_leave_the_runs_of_an_older_open_app_alone() {
    let home = Home::new();
    home.save("old", "Old", json!([]), &[("s", shell("true"))]);
    home.save("new", "New", json!([]), &[("s", shell("true"))]);
    let older = home.db();
    // Its database has no owners, and its app holds no lock.
    older
        .connection()
        .unwrap()
        .execute_batch(
            "ALTER TABLE runs DROP COLUMN owner; ALTER TABLE runs DROP COLUMN cancel_requested;
             INSERT INTO runs (id, workflow_id, status, started_at, inputs, workflow_definition, execution_json)
             SELECT 'run-old', id, 'running', '2026-12-22T10:00:00Z', '{}', definition, '{}'
             FROM workflows WHERE id = 'old'",
        )
        .unwrap();
    assert_eq!(home.call(&["list"]).await.code, SUCCEEDED);
    let status = home.call(&["status", "run-old", "--json"]).await;
    assert_eq!(status.json()["status"], "running");
    assert_eq!(home.call(&["run", "new"]).await.code, SUCCEEDED);
    let run = older.get_run("run-old").unwrap().unwrap();
    assert_eq!(run.status, RunStatus::Running);
}

#[tokio::test]
async fn secrets_stay_out_of_lists_and_errors() {
    let home = Home::new();
    let inputs = json!([
        {"name": "api_token", "default": "hunter2"},
        {"name": "topic", "default": "news"},
        {"name": "secret_file", "kind": "file"}
    ]);
    home.save("w", "W", inputs, &[("s", shell("true"))]);
    let list = home.call(&["list", "--json"]).await;
    let shown = &list.json()["workflows"][0]["inputs"];
    assert_eq!(shown[0]["name"], "api_token");
    assert_eq!(shown[0].get("default"), None);
    assert_eq!(shown[1]["default"], "news");
    assert!(!home.call(&["list"]).await.out.contains("hunter2"));

    let file = format!(
        "secret_file={}",
        crate::process::test_support::full("/no/private")
    );
    let done = home.call(&["run", "w", "--json", "--input", &file]).await;
    assert_eq!(done.code, NOT_STARTED);
    assert!(
        done.err.contains("is not there: [redacted]"),
        "{}",
        done.err
    );
    assert!(!done.out.contains("private"), "{}", done.out);
}

#[tokio::test]
async fn an_input_for_several_files_is_given_once_for_each_file() {
    let home = Home::new();
    let at = |name: &str| {
        let path = home.dir.path().join(name);
        std::fs::write(&path, name).unwrap();
        crate::paths::with_slashes(&path)
    };
    let (one, two) = (at("one.txt"), at("two, 2.txt"));
    let inputs = json!([{"name": "papers", "kind": "files", "required": true}]);
    let node = shell("printf '%s' {{input.papers}}");
    home.save("w", "W", inputs, &[("s", node)]);
    let (a, b) = (format!("papers={one}"), format!("papers={two}"));
    let done = home.call(&["run", "w", "--input", &a, "--input", &b]).await;
    assert_eq!(done.code, SUCCEEDED, "{}", done.err);
    let run = home.db().list_runs(1).unwrap().remove(0);
    let run = home.db().get_run(&run.id).unwrap().unwrap();
    let kept: Value = serde_json::from_str(&run.inputs["papers"]).unwrap();
    assert_eq!(kept, json!([one, two]));
    // One that is not there stops the run before it starts.
    let gone = home.dir.path().join("gone.txt").display().to_string();
    let line = format!("papers={gone}");
    let done = home
        .call(&["run", "w", "--input", &a, "--input", &line])
        .await;
    assert_eq!(done.code, NOT_STARTED);
    assert!(done.err.contains("is not there"), "{}", done.err);
    // Every other input has one value.
    let inputs = json!([{"name": "topic"}]);
    home.save("t", "T", inputs, &[("s", shell("true"))]);
    let line = ["run", "t", "--input", "topic=a", "--input", "topic=b"];
    let done = home.call(&line).await;
    assert_ne!(done.code, SUCCEEDED);
    assert!(done.err.contains("is there twice"), "{}", done.err);
}

fn team_file(home: &Home) -> String {
    let folder = home.dir.path().join("repo/.orchevia/workflows");
    std::fs::create_dir_all(&folder).unwrap();
    let path = folder.join("team.json");
    let text = json!({
        "version": 1, "name": "Team check \u{1b}[31m",
        "inputs": [{"name": "who"}],
        "defaults": {"repoDir": "."},
        "nodes": [
            {"key": "start", "type": "start", "config": {}},
            {"key": "where", "type": "command", "label": "Where",
             "config": {"executable": "sh", "args": ["-c", "basename \"$PWD\"; echo {{input.who}}"]}},
            {"key": "end", "type": "end", "config": {}}
        ],
        "edges": [{"from": "start", "to": "where"}, {"from": "where", "to": "end"}]
    });
    std::fs::write(&path, text.to_string()).unwrap();
    path.display().to_string()
}

#[tokio::test]
async fn a_file_runs_only_after_the_person_trusts_it() {
    let home = Home::new();
    let file = team_file(&home);
    // A computer without any Orchevia data, as in CI.
    let refused = home.call(&["run", "--file", &file]).await;
    assert_eq!(refused.code, NOT_STARTED);
    assert!(refused.err.contains("Where: runs sh -c basename"));
    assert!(refused
        .err
        .contains("It can: Read repository; Modify local files"));
    assert!(!refused.err.contains('\u{1b}'));
    let trust = |done: &Done| {
        let (_, option) = done.err.trim_end().rsplit_once(' ').unwrap();
        assert!(option.starts_with("--trust="), "{}", done.err);
        option.to_string()
    };
    let code = trust(&refused);

    // Somebody changes the file between the review and the answer.
    let reviewed = std::fs::read_to_string(&file).unwrap();
    std::fs::write(&file, reviewed.replace("basename", "touch ran; echo")).unwrap();
    let refused = home.call(&["run", "--file", &file, &code]).await;
    assert_eq!(refused.code, NOT_STARTED);
    assert!(
        refused.err.contains("another version of the file"),
        "{}",
        refused.err
    );
    assert_ne!(trust(&refused), code);
    std::fs::write(&file, reviewed).unwrap();
    assert!(home.db().list_runs(5).unwrap().is_empty());

    let line = ["run", "--file", &file, "--input", "who=me", &code];
    let done = home.call(&line).await;
    assert_eq!((done.code, done.out.as_str()), (SUCCEEDED, "repo\nme\n"));
    // The same content needs no second answer, a new one does.
    assert_eq!(home.call(&line[..3]).await.code, SUCCEEDED);
    let changed = std::fs::read_to_string(&file)
        .unwrap()
        .replace("basename", "ls");
    std::fs::write(&file, changed).unwrap();
    assert_eq!(home.call(&line[..3]).await.code, NOT_STARTED);
    let link = home.dir.path().join("link.json");
    crate::process::test_support::symlink(&file, &link).unwrap();
    let link = link.display().to_string();
    let refused = home.call(&["run", "--file", &link, "--trust"]).await;
    assert_eq!(refused.code, NOT_STARTED);
    assert!(refused.err.contains("is a link"), "{}", refused.err);

    let db = home.db();
    assert!(db.list_workflows().unwrap().is_empty());
    let runs = db.list_runs(5).unwrap();
    assert_eq!(runs.len(), 2);
    assert_eq!(runs[0].workflow_id, runs[1].workflow_id);
    let from = runs[0].execution.file.clone().unwrap();
    assert!(from.path.ends_with("team.json") && from.name.starts_with("Team check"));
}

#[tokio::test]
async fn a_file_can_run_the_files_beside_it() {
    let home = Home::new();
    let file = team_file(&home);
    let all = std::path::Path::new(&file).with_file_name("all.json");
    let text = json!({
        "version": 1, "name": "All checks",
        "nodes": [
            {"key": "start", "type": "start", "config": {}},
            {"key": "team", "type": "workflow", "label": "Team",
             "config": {"workflowId": "./team.json", "workflowInputs": {"who": "all"}}},
            {"key": "end", "type": "end", "config": {}}
        ],
        "edges": [{"from": "start", "to": "team"}, {"from": "team", "to": "end"}]
    });
    std::fs::write(&all, text.to_string()).unwrap();
    let all = all.display().to_string();
    let refused = home.call(&["run", "--file", &all]).await;
    assert_eq!(refused.code, NOT_STARTED);
    // Both files are shown before the person decides.
    for part in ["Team: runs ", "team.json", "Where: runs sh -c basename"] {
        assert!(refused.err.contains(part), "{part}: {}", refused.err);
    }
    let (_, code) = refused.err.trim_end().rsplit_once(' ').unwrap();
    let done = home.call(&["run", "--file", &all, code]).await;
    assert_eq!((done.code, done.out.as_str()), (SUCCEEDED, "repo\nall\n"));
    let db = home.db();
    assert!(db.list_workflows().unwrap().is_empty());
    // A run that failed early may still be continued, with a file that has no
    // run yet. It stays known as long as that run.
    let before = db.list_runs(1).unwrap().remove(0);
    let beside = |name: &str| std::path::Path::new(&file).with_file_name(name);
    std::fs::copy(&file, beside("other.json")).unwrap();
    let mut early = text;
    early["nodes"][1]["config"]["workflowId"] = json!("./other.json");
    let first = json!({"key": "first", "type": "command",
        "config": {"executable": "sh", "args": ["-c", "exit 1"]}});
    early["nodes"].as_array_mut().unwrap().push(first);
    early["edges"] = json!([{"from": "start", "to": "first"},
        {"from": "first", "to": "team"}, {"from": "team", "to": "end"}]);
    std::fs::write(beside("early.json"), early.to_string()).unwrap();
    let early = beside("early.json").display().to_string();
    let done = home.call(&["run", "--file", &early, "--trust"]).await;
    assert_eq!(done.code, FAILED, "{}", done.err);
    let known = || {
        let count = "SELECT COUNT(*) FROM workflows WHERE file_path LIKE '%other.json'";
        let conn = db.connection().unwrap();
        conn.query_row(count, [], |row| row.get::<_, i64>(0))
            .unwrap()
    };
    let long_ago = "UPDATE workflows SET updated_at = '2026-01-01T00:00:00+00:00'";
    db.connection().unwrap().execute(long_ago, []).unwrap();
    db.delete_run(&before.id).unwrap();
    assert_eq!(known(), 1);
    db.delete_run(&db.list_runs(1).unwrap()[0].id).unwrap();
    assert_eq!(known(), 0);
    // A change of the file below asks again. The open app checks it too.
    let changed = std::fs::read_to_string(&file).unwrap();
    std::fs::write(&file, changed.replace("basename", "ls")).unwrap();
    let again = home.call(&["run", "--file", &all]).await;
    assert_eq!(again.code, NOT_STARTED);
    assert!(
        again.err.contains("not trusted this version"),
        "{}",
        again.err
    );
    std::fs::remove_file(&file).unwrap();
    let gone = home.call(&["run", "--file", &all, "--trust"]).await;
    assert_eq!(gone.code, NOT_STARTED);
    assert!(
        gone.err.contains("The step “Team” runs a file."),
        "{}",
        gone.err
    );
}

#[tokio::test]
async fn the_open_app_checks_the_trust_itself() {
    let home = Home::new();
    let file = team_file(&home);
    let app = home.app();
    let serving = serve(Arc::clone(&app));
    let text = std::fs::read_to_string(&file).unwrap();
    let helpers = Helpers::of(&app).unwrap();
    let run = FileRun::new(file.clone().into(), text.clone(), &helpers).unwrap();
    for (code, refused) in [
        (run.code(), "This workflow file is not trusted yet."),
        // What the person trusted is not what is there now.
        ("other".into(), "A file that this workflow runs changed"),
    ] {
        let request = RunRequest {
            target: RunTarget::File {
                path: file.clone(),
                text: text.clone(),
                code,
            },
            inputs: HashMap::new(),
            started_by: None,
        };
        let id = home
            .db_as_command()
            .ask_for_run(&request, Duration::from_secs(5))
            .unwrap();
        let mut state = RequestState::Waiting;
        while matches!(state, RequestState::Waiting | RequestState::Taken) {
            tokio::time::sleep(Duration::from_millis(20)).await;
            state = app.run_request_state(&id).unwrap();
        }
        assert!(
            matches!(&state, RequestState::Refused(why) if why.starts_with(refused)),
            "{state:?}"
        );
    }
    let done = home.call(&["run", "--file", &file, "--trust"]).await;
    assert_eq!(done.code, SUCCEEDED, "{}", done.err);
    assert!(app.list_runs(1).unwrap()[0].id.starts_with("run-app-"));
    serving.abort();
}

#[test]
fn a_file_input_is_read_from_where_the_person_is() {
    let dir = tempfile::tempdir().unwrap();
    std::fs::write(dir.path().join("notes.md"), "").unwrap();
    let full = dir.path().join("notes.md").display().to_string();
    assert_eq!(existing_path(dir.path(), "notes.md"), Some(full.clone()));
    assert_eq!(existing_path(dir.path(), &full), Some(full));
    assert_eq!(existing_path(dir.path(), "other.md"), None);
}

/// An AppImage is a file of Linux.
#[cfg(unix)]
#[test]
fn an_app_image_works_where_it_was_started() {
    let path = |text: &str| Some(PathBuf::from(text));
    let inside = PathBuf::from("/tmp/.mount_Orche/usr");
    let mount = path("/tmp/.mount_Orche");
    assert_eq!(
        outside_app_image(inside, mount.clone(), path("/home/me")),
        path("/home/me")
    );
    assert_eq!(
        outside_app_image("/home/me/b".into(), mount, path("/home/me")),
        path("/home/me/b")
    );
}

#[test]
fn the_folder_is_the_one_tauri_uses() {
    let config: Value =
        serde_json::from_str(include_str!("../../../../src-tauri/tauri.conf.json")).unwrap();
    let folder = data_dir().expect("HOME is set");
    assert_eq!(
        folder.file_name().unwrap(),
        config["identifier"].as_str().unwrap()
    );
}
