//! Web request, Change data, Wait and Send a message in real runs, with a
//! server on this computer. Nothing here uses the network.

use crate::db::{RunStatus, SqliteDb, StoredNodeResult};
use crate::engine::{CancellationRegistry, Engine};
use crate::run_controls::{RecoveryChoice, RunOptions};
use crate::workflow::Workflow;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::io::{Read, Write};
use std::sync::Arc;
use std::time::{Duration, Instant};

pub(crate) fn flow(id: &str, steps: Vec<Value>) -> Workflow {
    let mut nodes = vec![json!({"id": "start", "type": "start"})];
    nodes.extend(steps);
    nodes.push(json!({"id": "end", "type": "end"}));
    for node in &mut nodes {
        node["position"] = json!({"x": 0, "y": 0});
    }
    let edges: Vec<Value> = nodes
        .windows(2)
        .enumerate()
        .map(|(i, pair)| json!({"id": format!("e{i}"), "source": pair[0]["id"], "target": pair[1]["id"]}))
        .collect();
    serde_json::from_value(json!({
        "schemaVersion": 6, "id": id, "name": "Morning news",
        "inputs": [{"name": "list", "default": "a\nb"}],
        "nodes": nodes, "edges": edges,
    }))
    .unwrap()
}

pub(crate) fn step(id: &str, kind: &str, config: Value) -> Value {
    json!({"id": id, "type": kind, "config": config})
}

pub(crate) struct Bench {
    pub(crate) db: Arc<SqliteDb>,
    pub(crate) cancel: CancellationRegistry,
}

impl Bench {
    pub(crate) fn new() -> Self {
        let db = SqliteDb::open_in_memory().unwrap();
        // Tests use the same names. One must not tidy the folder of another.
        let root = crate::workspace::home_dir().unwrap();
        let root = root.join(uuid::Uuid::new_v4().simple().to_string());
        let root = root.to_string_lossy();
        db.set_setting(crate::workspace::WORKSPACE_ROOT_SETTING, &root)
            .unwrap();
        Self {
            db: Arc::new(db),
            cancel: CancellationRegistry::default(),
        }
    }

    pub(crate) fn engine(&self) -> Engine {
        Engine::new(Arc::clone(&self.db), self.cancel.clone())
    }

    pub(crate) async fn run(
        &self,
        wf: &Workflow,
        run: &str,
        list: &str,
        options: Value,
    ) -> RunStatus {
        self.db.upsert_workflow(wf).unwrap();
        let inputs = HashMap::from([("list".to_string(), list.to_string())]);
        let options: RunOptions = serde_json::from_value(options).unwrap();
        self.engine()
            .start_run_with_options(wf, run, &inputs, &options)
            .unwrap();
        self.engine().execute(wf.clone(), run.into()).await;
        self.db.get_run(run).unwrap().unwrap().status
    }

    pub(crate) fn row(&self, run: &str, node: &str) -> StoredNodeResult {
        let rows = self.db.list_node_results(run).unwrap();
        rows.into_iter()
            .rev()
            .find(|row| row.node_id == node)
            .unwrap_or_else(|| panic!("no result of {node}"))
    }
}

/// Answers each request with the next text and returns what it was sent.
pub(crate) fn serve(answers: &[(&str, &str)]) -> (String, std::thread::JoinHandle<Vec<String>>) {
    let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let base = format!("http://{}", listener.local_addr().unwrap());
    let answers: Vec<(String, String)> = answers
        .iter()
        .map(|(status, body)| (status.to_string(), body.to_string()))
        .collect();
    let served = std::thread::spawn(move || {
        let mut seen = Vec::new();
        for (status, body) in answers {
            let (mut stream, _) = listener.accept().unwrap();
            let mut buffer = [0u8; 8192];
            let count = stream.read(&mut buffer).unwrap();
            seen.push(String::from_utf8_lossy(&buffer[..count]).to_string());
            let head = format!(
                "HTTP/1.1 {status}\r\nConnection: close\r\nContent-Type: application/json\r\nContent-Length: {}\r\n\r\n",
                body.len()
            );
            stream.write_all(head.as_bytes()).unwrap();
            stream.write_all(body.as_bytes()).unwrap();
        }
        seen
    });
    (base, served)
}

#[tokio::test]
async fn a_list_from_the_web_is_shortened_and_sent_as_a_message() {
    let bench = Bench::new();
    let (base, served) = serve(&[
        ("503 Service Unavailable", "busy"),
        (
            "200 OK",
            r#"{"items":[{"t":"One","n":1},{"t":"Two","n":5},{"t":"Three","n":9}]}"#,
        ),
    ]);
    let wf = flow(
        "news",
        vec![
            step(
                "get",
                "http",
                json!({
                    "http": {"url": format!("{base}/news"), "query": [{"name": "q", "value": "{{input.list}}"}]},
                    "retry": {"maxAttempts": 2, "delayMs": 1},
                }),
            ),
            step(
                "pick",
                "data",
                json!({"data": {"source": "{{node.get.output}}", "changes": [
                    {"op": "take", "path": "items"},
                    {"op": "keep", "field": "n", "test": "greater", "value": "2"},
                    {"op": "text", "template": "- {{item.t}}"}
                ]}}),
            ),
            step(
                "tell",
                "message",
                json!({
                    "subject": "News for {{input.list}}", "message": "Today:\n{{node.pick.output}}", "sendTo": "inbox"
                }),
            ),
        ],
    );
    let status = bench.run(&wf, "r1", "a&b", json!({})).await;
    assert_eq!(status, RunStatus::Succeeded, "{:?}", bench.row("r1", "get"));
    let about: Value = serde_json::from_str(&bench.row("r1", "get").structured_json).unwrap();
    assert_eq!(about["http"]["status"], 200);
    assert_eq!(about["http"]["tries"], 2);
    assert_eq!(bench.row("r1", "pick").stdout, "- Two\n- Three");
    let about: Value = serde_json::from_str(&bench.row("r1", "pick").structured_json).unwrap();
    assert_eq!(
        about["data"],
        json!({"remembered": 0, "itemsIn": 3, "itemsOut": 2})
    );
    let note = bench.db.list_notifications(10, false).unwrap().remove(0);
    assert_eq!(note.title, "News for a&b");
    assert_eq!(note.body, "Today:\n- Two\n- Three");
    assert_eq!(note.run_id.as_deref(), Some("r1"));
    let asked = served.join().unwrap();
    assert!(asked[1].starts_with("GET /news?q=a%26b HTTP/1.1"));
}

#[tokio::test]
async fn an_answer_with_an_error_fails_the_step_and_keeps_the_answer() {
    let bench = Bench::new();
    let (base, _served) = serve(&[("404 Not Found", r#"{"error":"no such list"}"#)]);
    let wf = flow(
        "gone",
        vec![step("get", "http", json!({"http": {"url": base}}))],
    );
    assert_eq!(bench.run(&wf, "r", "", json!({})).await, RunStatus::Failed);
    let row = bench.row("r", "get");
    assert!(row.stdout.contains("no such list"));
    assert!(row.error.unwrap().contains("404"));
}

fn only_new() -> Workflow {
    flow(
        "watch",
        vec![
            step(
                "new",
                "data",
                json!({"data": {"source": "{{input.list}}", "changes": [{"op": "new"}]}}),
            ),
            step(
                "then",
                "command",
                json!({"executable": "sh", "args": ["-c", "[ \"$1\" != stop ]", "sh", "{{node.new.output}}"]}),
            ),
        ],
    )
}

#[tokio::test]
async fn only_new_items_pass_and_unfinished_runs_do_not_count() {
    let bench = Bench::new();
    let wf = only_new();
    let got = |run: &str| bench.row(run, "new").stdout;
    bench.run(&wf, "r1", "a\nb", json!({})).await;
    assert_eq!(got("r1"), "a\nb");
    bench.run(&wf, "r2", "a\nb\nc", json!({})).await;
    assert_eq!(got("r2"), "c");
    // A dry run shows what is new and remembers nothing.
    let dry = json!({"dryRun": true, "fixtures": {"then": [{"status": "succeeded"}]}});
    bench.run(&wf, "r3", "c\nstop", dry).await;
    assert_eq!(got("r3"), "stop");
    // The next step fails, so its item comes again.
    assert_eq!(
        bench.run(&wf, "r4", "stop", json!({})).await,
        RunStatus::Failed
    );
    bench.run(&wf, "r5", "stop\nd", json!({})).await;
    assert_eq!(got("r5"), "stop\nd");
    assert_eq!(bench.db.forget_items("watch", "new").unwrap(), 6);
    bench.run(&wf, "r6", "a", json!({})).await;
    assert_eq!(got("r6"), "a");
}

#[tokio::test]
async fn a_recovered_run_keeps_its_items_and_does_not_wait_again() {
    let bench = Bench::new();
    let mut wf = only_new();
    let wait = step("pause", "wait", json!({"waitSecs": 1}));
    let mut value = serde_json::to_value(&wf).unwrap();
    let mut wait = wait;
    wait["position"] = json!({"x": 0, "y": 0});
    value["nodes"].as_array_mut().unwrap().insert(2, wait);
    value["edges"][1]["target"] = json!("pause");
    value["edges"]
        .as_array_mut()
        .unwrap()
        .push(json!({"id": "more", "source": "pause", "target": "then"}));
    wf = serde_json::from_value(value).unwrap();
    let started = Instant::now();
    assert_eq!(
        bench.run(&wf, "r1", "stop", json!({})).await,
        RunStatus::Failed
    );
    assert!(started.elapsed() >= Duration::from_secs(1));
    assert_eq!(bench.row("r1", "pause").stdout, "Waited 1 second.");

    let engine = bench.engine();
    let plan = engine.preview_recovery("r1").unwrap();
    let choices: HashMap<String, RecoveryChoice> = plan
        .nodes
        .iter()
        .map(|node| {
            let choice = match node.node_id.as_str() {
                "then" => RecoveryChoice::Skip,
                "pause" => RecoveryChoice::Replay,
                _ => RecoveryChoice::Reuse,
            };
            (node.node_id.clone(), choice)
        })
        .collect();
    engine
        .recover_run("r1", "r2", &choices, &plan.fingerprint, "r2")
        .unwrap();
    let snapshot = bench.db.get_run_workflow("r2").unwrap().unwrap();
    engine.execute(snapshot, "r2".into()).await;
    let status = bench.db.get_run("r2").unwrap().unwrap().status;
    assert_eq!(status, RunStatus::Succeeded);
    // Nobody had to choose that: the wait is over, so its result is kept.
    let paused = bench.row("r2", "pause");
    assert_eq!(paused.stdout, "Waited 1 second.");
    assert!(paused.structured_json.contains("reusedFrom"));
    // The item was handled in the recovered run.
    bench.run(&wf, "r3", "stop\nd", json!({})).await;
    assert_eq!(bench.row("r3", "new").stdout, "d");
    // By now another run handled it, so it must not go out twice.
    let plan = engine.preview_recovery("r1").unwrap();
    engine
        .recover_run("r1", "r4", &choices, &plan.fingerprint, "r4")
        .unwrap();
    let snapshot = bench.db.get_run_workflow("r4").unwrap().unwrap();
    engine.execute(snapshot, "r4".into()).await;
    let row = bench.row("r4", "new");
    assert_eq!(row.error.as_deref(), Some(crate::data::HANDLED_SINCE));
}

#[tokio::test]
async fn a_wait_can_be_cancelled_and_is_skipped_in_a_dry_run() {
    let bench = Bench::new();
    let wf = flow(
        "slow",
        vec![step("pause", "wait", json!({"waitSecs": 3600}))],
    );
    bench.run(&wf, "dry", "", json!({"dryRun": true})).await;
    assert_eq!(
        bench.row("dry", "pause").stdout,
        "Dry run: this step waits 1 hour."
    );
    let cancel = bench.cancel.clone();
    let stop = tokio::spawn(async move {
        tokio::time::sleep(Duration::from_millis(400)).await;
        cancel.cancel("r");
    });
    assert_eq!(
        bench.run(&wf, "r", "", json!({})).await,
        RunStatus::Cancelled
    );
    stop.await.unwrap();
    let row = bench.row("r", "pause");
    assert_eq!(row.status, "cancelled");
}

#[test]
fn a_missing_key_or_service_stops_a_run_before_it_starts() {
    let bench = Bench::new();
    let signed =
        json!({"http": {"url": "https://a.example", "auth": {"type": "bearer", "key": "nobody"}}});
    let told = json!({"message": "Hi", "sendTo": "gone"});
    for (kind, config, wanted) in [("http", signed, "nobody"), ("message", told, "service")] {
        let wf = flow("lacks", vec![step("it", kind, config)]);
        bench.db.upsert_workflow(&wf).unwrap();
        let error = bench
            .engine()
            .start_run(&wf, "r", &HashMap::new())
            .unwrap_err()
            .to_string();
        assert!(error.contains(wanted), "{error}");
        assert!(bench.db.get_run("r").unwrap().is_none());
    }
}

#[test]
fn the_oldest_items_are_forgotten_first_and_deleted_runs_still_count() {
    let bench = Bench::new();
    let wf = only_new();
    bench.db.upsert_workflow(&wf).unwrap();
    bench
        .db
        .create_run("old", "watch", &HashMap::new())
        .unwrap();
    let items: Vec<String> = (0..20_010).map(|n| n.to_string()).collect();
    let claim = |run: &str, items: &[String]| {
        let kept = bench.db.claim_items("watch", "new", run, items);
        kept.unwrap()
    };
    assert!(claim("old", &items));
    // The items of a run that is not over all stay.
    let known = |run: &str| bench.db.seen_items("watch", "new", run).unwrap();
    assert_eq!(known("later").len(), 20_010);
    let done = |run: &str, status| bench.db.finish_run(run, status).unwrap();
    done("old", RunStatus::Succeeded);
    bench
        .db
        .create_run("next", "watch", &HashMap::new())
        .unwrap();
    // Another run already has one of them, so this one gets none.
    assert!(!claim("next", &["fresh".into(), "20009".into()]));
    assert_eq!(known("later").len(), 20_010);
    assert!(claim("next", &["fresh".into()]));
    let seen = known("next");
    assert_eq!(seen.len(), 20_000);
    assert!(!seen.contains(&crate::db::seen_key("0")));
    assert!(seen.contains(&crate::db::seen_key("20009")));
    // A failed run gives its items back, also when it is deleted later.
    assert!(known("later").contains(&crate::db::seen_key("fresh")));
    done("next", RunStatus::Failed);
    assert!(!known("later").contains(&crate::db::seen_key("fresh")));
    bench.db.delete_run("next").unwrap();
    assert!(!known("later").contains(&crate::db::seen_key("fresh")));
    bench.db.delete_run("old").unwrap();
    assert_eq!(known("later").len(), 20_000);
}
