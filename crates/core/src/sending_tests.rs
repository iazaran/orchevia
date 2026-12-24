//! What messages, web services and files get, and that nothing gets it twice.

use crate::actions::{Kind, Proof, State, Which};
use crate::db::RunStatus;
use crate::exact::{exact_in, Edit, Exact, Reviewed};
use crate::notify::{Delivered, Receipt, Received, PRETEND};
use crate::plain_steps_tests::{flow, serve, step, Bench};
use crate::workflow::Workflow;
use serde_json::{json, Value};
use std::sync::{Arc, Mutex};

pub(crate) fn lines(bench: &Bench) -> Vec<crate::actions::Action> {
    bench.db.list_outside_actions(&Which::default()).unwrap()
}

pub(crate) fn gate() -> Value {
    step("gate", "approval", json!({"message": "OK?", "exact": true}))
}

pub(crate) fn asked(bench: &Bench, run: &str) -> (i64, Exact) {
    let row = bench.row(run, "gate");
    assert_eq!(row.status, "paused");
    (row.id, exact_in(&row.structured_json).unwrap())
}

pub(crate) async fn approve(bench: &Bench, wf: &Workflow, run: &str, edits: Vec<Edit>) {
    let (id, exact) = asked(bench, run);
    let reviewed = Reviewed {
        seen: exact.seen,
        edits,
        allow: Vec::new(),
    };
    let engine = bench.engine();
    let next = engine
        .claim_approval(run, true, None, Some(id), Some(&reviewed), wf.clone())
        .unwrap()
        .unwrap();
    engine.execute(next, run.into()).await;
}

pub(crate) async fn go_on(bench: &Bench, from: &str, to: &str) -> RunStatus {
    let engine = bench.engine();
    engine.go_on(from, to, false, None, to).unwrap();
    let workflow = bench.db.get_run_workflow(to).unwrap().unwrap();
    engine.execute(workflow, to.into()).await;
    bench.db.get_run(to).unwrap().unwrap().status
}

/// Two services that this test plays. Each keeps what it got.
struct Services {
    got: Arc<Mutex<Vec<(String, String)>>>,
    ids: Vec<String>,
}

impl Services {
    fn new(bench: &Bench, name: &str, answers: &[Received]) -> Self {
        let got = Arc::new(Mutex::new(Vec::new()));
        let ids: Vec<String> = (0..answers.len()).map(|i| format!("{name}-{i}")).collect();
        let list: Vec<Value> = ids
            .iter()
            .map(|id| json!({"id": id, "name": id, "enabled": true, "addressId": "a"}))
            .collect();
        bench
            .db
            .set_setting("alerts.channels", &json!(list).to_string())
            .unwrap();
        let answers = answers.to_vec();
        let (kept, known) = (Arc::clone(&got), ids.clone());
        for id in &ids {
            let (answers, kept, known) = (answers.clone(), Arc::clone(&kept), known.clone());
            PRETEND.lock().unwrap().push((
                id.clone(),
                Box::new(move |message| {
                    let mut done = Delivered::default();
                    for (to, _) in message.only.iter().flatten() {
                        let at = known.iter().position(|id| id == to).unwrap();
                        // Only the first time goes wrong.
                        let first = !kept.lock().unwrap().iter().any(|(id, _)| id == to);
                        let result = if first {
                            answers[at].clone()
                        } else {
                            Received::Yes
                        };
                        kept.lock()
                            .unwrap()
                            .push((to.clone(), message.body.clone()));
                        match &result {
                            Received::Yes => done.to.push(to.clone()),
                            Received::No(why) | Received::Maybe(why) => {
                                done.missed.push(format!("{to}: {why}"));
                            }
                        }
                        done.receipts.push(Receipt {
                            to: to.clone(),
                            result,
                        });
                    }
                    done
                }),
            ));
        }
        Self { got, ids }
    }

    fn got(&self, at: usize) -> usize {
        let got = self.got.lock().unwrap();
        got.iter().filter(|(id, _)| *id == self.ids[at]).count()
    }
}

/// A message, then a step that fails the first time.
fn tell(dir: &std::path::Path, to: &str) -> Workflow {
    let once = "[ -e done ] || { touch done; exit 1; }";
    flow(
        "tell",
        vec![
            step(
                "tell",
                "message",
                json!({"subject": "News", "message": "Hello", "sendTo": to}),
            ),
            step(
                "then",
                "command",
                json!({"executable": "sh", "args": ["-c", once], "workingDir": dir}),
            ),
        ],
    )
}

#[cfg(unix)]
#[tokio::test]
async fn a_message_goes_once_to_everybody_and_an_unsure_one_asks() {
    let bench = Bench::new();
    let dir = tempfile::tempdir().unwrap();
    let services = Services::new(
        &bench,
        "unsure",
        &[Received::Yes, Received::Maybe("No answer came.".into())],
    );
    let wf = tell(dir.path(), "");
    assert_eq!(bench.run(&wf, "r1", "", json!({})).await, RunStatus::Failed);
    let states: Vec<State> = lines(&bench).iter().map(|line| line.state).collect();
    assert_eq!(states, [State::Uncertain, State::Confirmed]);

    // The message is done, so going on does not send it again.
    assert_eq!(go_on(&bench, "r1", "r2").await, RunStatus::Succeeded);
    assert_eq!((services.got(0), services.got(1)), (1, 1));
}

#[tokio::test]
async fn a_message_to_one_service_that_may_have_it_is_not_repeated() {
    let bench = Bench::new();
    let maybe = [Received::Maybe("No answer came.".into())];
    let services = Services::new(&bench, "single", &maybe);
    let wf = flow(
        "tell",
        vec![step(
            "tell",
            "message",
            json!({"message": "Hello", "sendTo": services.ids[0]}),
        )],
    );
    assert_eq!(bench.run(&wf, "r1", "", json!({})).await, RunStatus::Failed);
    assert_eq!(go_on(&bench, "r1", "r2").await, RunStatus::Failed);
    assert_eq!(services.got(0), 1);
    let problem = bench.row("r2", "tell").error.unwrap();
    assert!(problem.contains("Sent and changed"), "{problem}");

    // The person looks, and it is not there.
    let line = lines(&bench).pop().unwrap();
    bench.db.settle_outside_action(line.id, false).unwrap();
    assert_eq!(go_on(&bench, "r2", "r3").await, RunStatus::Succeeded);
    assert_eq!(services.got(0), 2);
}

#[tokio::test]
async fn a_message_that_a_service_refused_is_sent_again() {
    let bench = Bench::new();
    let services = Services::new(&bench, "refused", &[Received::No("Busy.".into())]);
    let wf = flow(
        "tell",
        vec![step(
            "tell",
            "message",
            json!({"message": "Hello", "sendTo": services.ids[0]}),
        )],
    );
    assert_eq!(bench.run(&wf, "r1", "", json!({})).await, RunStatus::Failed);
    assert_eq!(lines(&bench)[0].state, State::Failed);
    assert_eq!(go_on(&bench, "r1", "r2").await, RunStatus::Succeeded);
    assert_eq!(services.got(0), 2);
}

#[tokio::test]
async fn an_approved_message_goes_out_in_the_words_of_the_person() {
    let bench = Bench::new();
    let services = Services::new(&bench, "words", &[Received::Yes]);
    let wf = flow(
        "tell",
        vec![
            gate(),
            step(
                "tell",
                "message",
                json!({"subject": "News", "message": "{{input.list}}", "sendTo": services.ids[0]}),
            ),
        ],
    );
    let status = bench.run(&wf, "r1", "Two rooms free", json!({})).await;
    assert_eq!(status, RunStatus::Paused);
    let (_, exact) = asked(&bench, "r1");
    assert_eq!(exact.actions[0].content, "Two rooms free");
    assert_eq!(exact.actions[0].target, services.ids[0]);
    let edit = Edit {
        node_id: "tell".into(),
        content: Some("One room free".into()),
        ..Edit::default()
    };
    approve(&bench, &wf, "r1", vec![edit]).await;
    let got = services.got.lock().unwrap();
    assert_eq!(got.len(), 1);
    assert_eq!(got[0].1, "One room free");
}

#[tokio::test]
async fn a_service_that_was_added_after_the_question_asks_again() {
    let bench = Bench::new();
    let services = Services::new(&bench, "more", &[Received::Yes]);
    let wf = flow(
        "tell",
        vec![
            gate(),
            step("tell", "message", json!({"message": "Hello", "sendTo": ""})),
        ],
    );
    bench.run(&wf, "r1", "", json!({})).await;
    let list = json!([
        {"id": services.ids[0], "name": "One", "enabled": true, "addressId": "a"},
        {"id": "more-new", "name": "Two", "enabled": true, "addressId": "b"},
    ]);
    bench
        .db
        .set_setting("alerts.channels", &list.to_string())
        .unwrap();
    approve(&bench, &wf, "r1", Vec::new()).await;
    let status = bench.db.get_run("r1").unwrap().unwrap().status;
    assert_eq!(status, RunStatus::Paused);
    assert_eq!(services.got(0), 0);
    let notice = asked(&bench, "r1").1.notice.unwrap();
    assert!(notice.contains("Two"), "{notice}");
}

#[tokio::test]
async fn a_web_service_gets_the_approved_text_once() {
    let bench = Bench::new();
    let (base, served) = serve(&[("201 Created", r#"{"id": 7, "url": "https://x.test/7"}"#)]);
    let wf = flow(
        "post",
        vec![
            gate(),
            step(
                "send",
                "http",
                json!({"http": {
                    "method": "post", "url": format!("{base}/notes"),
                    "body": {"type": "json", "text": "{\"text\": \"{{input.list}}\"}"},
                }}),
            ),
        ],
    );
    let status = bench.run(&wf, "r1", "hello", json!({})).await;
    assert_eq!(status, RunStatus::Paused, "{:?}", bench.row("r1", "gate"));
    let (_, exact) = asked(&bench, "r1");
    assert!(exact.actions[0].json);
    let edit = Edit {
        node_id: "send".into(),
        content: Some("{\"text\": \"good evening\"}".into()),
        ..Edit::default()
    };
    approve(&bench, &wf, "r1", vec![edit]).await;
    let row = bench.row("r1", "send");
    assert_eq!(row.status, "succeeded", "{:?}", row.error);
    let asked = served.join().unwrap();
    assert!(asked[0].ends_with("{\"text\": \"good evening\"}"));
    let line = &lines(&bench)[0];
    assert_eq!((line.kind, line.state), (Kind::Web, State::Confirmed));
    assert_eq!(
        (line.external_id.as_str(), line.url.as_str()),
        ("7", "https://x.test/7")
    );
}

#[tokio::test]
async fn a_web_service_without_an_answer_is_not_asked_again() {
    // It takes the request and closes the line.
    let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let base = format!("http://{}", listener.local_addr().unwrap());
    let count = Arc::new(Mutex::new(0));
    let seen = Arc::clone(&count);
    std::thread::spawn(move || {
        for stream in listener.incoming() {
            let mut stream = stream.unwrap();
            let mut buffer = [0u8; 4096];
            let _ = std::io::Read::read(&mut stream, &mut buffer);
            *seen.lock().unwrap() += 1;
        }
    });
    let bench = Bench::new();
    let send = |method: &str| {
        flow(
            method,
            vec![step(
                "send",
                "http",
                json!({"http": {"method": method, "url": base, "body": {"type": "text", "text": "x"}}}),
            )],
        )
    };
    let status = bench.run(&send("post"), "r1", "", json!({})).await;
    assert_eq!(status, RunStatus::Failed);
    assert_eq!(lines(&bench)[0].state, State::Uncertain);
    assert_eq!(*count.lock().unwrap(), 1);
    assert_eq!(go_on(&bench, "r1", "r2").await, RunStatus::Failed);
    assert_eq!(*count.lock().unwrap(), 1);
    // The same PUT once more changes nothing, so that one is repeated.
    let status = bench.run(&send("put"), "p1", "", json!({})).await;
    assert_eq!(status, RunStatus::Failed);
    let before = *count.lock().unwrap();
    go_on(&bench, "p1", "p2").await;
    assert!(*count.lock().unwrap() > before);
}

#[cfg(unix)]
#[tokio::test]
async fn a_line_in_a_file_is_written_once() {
    let bench = Bench::new();
    let dir = tempfile::tempdir().unwrap();
    let once = "[ -e done ] || { touch done; exit 1; }";
    let wf = flow(
        "rows",
        vec![
            step(
                "row",
                "file",
                json!({"workingDir": dir.path(), "file": {
                    "action": "add", "path": "invoices.csv", "text": "number,total\nINV-7,120.00"}}),
            ),
            step(
                "then",
                "command",
                json!({"executable": "sh", "args": ["-c", once], "workingDir": dir.path()}),
            ),
        ],
    );
    let status = bench.run(&wf, "r1", "", json!({})).await;
    assert_eq!(status, RunStatus::Failed);
    let file = dir.path().join("invoices.csv");
    let text = || std::fs::read_to_string(&file).unwrap();
    assert_eq!(text().matches("INV-7").count(), 1);
    // The computer went off after the row was written and before it was said.
    bench
        .db
        .connection()
        .unwrap()
        .execute_batch(
            "UPDATE outside_actions SET state = 'pending', proof = '', url = '';
             UPDATE node_results SET status = 'failed', error = 'Interrupted' WHERE node_id = 'row';",
        )
        .unwrap();
    std::fs::remove_file(dir.path().join("done")).ok();
    let status = go_on(&bench, "r1", "r2").await;
    let row = bench.row("r2", "row");
    assert_eq!(row.status, "succeeded", "{status:?} {:?}", row.error);
    assert_eq!(text().matches("INV-7").count(), 1, "{}", text());
    let line = lines(&bench).pop().unwrap();
    assert_eq!((line.state, line.proof), (State::Confirmed, Proof::Found));
}

#[tokio::test]
async fn an_approved_file_gets_the_words_of_the_person_and_a_changed_source_asks_again() {
    let bench = Bench::new();
    let dir = tempfile::tempdir().unwrap();
    let source = dir.path().join("prices.txt");
    std::fs::write(&source, "Room 100").unwrap();
    let wf = flow(
        "note",
        vec![
            step(
                "read",
                "file",
                json!({"workingDir": dir.path(), "file": {"action": "read", "path": "prices.txt"}}),
            ),
            gate(),
            step(
                "save",
                "file",
                json!({"workingDir": dir.path(), "file": {
                    "action": "save", "path": "offer.txt", "text": "{{node.read.output}}"}}),
            ),
        ],
    );
    let status = bench.run(&wf, "r1", "", json!({})).await;
    assert_eq!(status, RunStatus::Paused, "{:?}", bench.row("r1", "read"));
    std::fs::write(&source, "Room 120").unwrap();
    approve(&bench, &wf, "r1", Vec::new()).await;
    assert!(!dir.path().join("offer.txt").exists());
    let (id, exact) = asked(&bench, "r1");
    assert_eq!(
        exact.notice.as_deref(),
        Some("prices.txt was changed since it was read.")
    );
    let engine = bench.engine();
    let workflow = engine.check_new_version("r1", id).unwrap();
    engine.execute(workflow, "r1".into()).await;
    let (_, exact) = asked(&bench, "r1");
    assert_eq!(exact.actions[0].content, "Room 120");
    let edit = Edit {
        node_id: "save".into(),
        content: Some("Room 120 euros".into()),
        ..Edit::default()
    };
    approve(&bench, &wf, "r1", vec![edit]).await;
    let text = std::fs::read_to_string(dir.path().join("offer.txt")).unwrap();
    assert_eq!(text.trim(), "Room 120 euros");
}

/// An app whose tool `create_note` writes each call into `calls`. With a file
/// `silent` it takes the call and then says nothing any more.
#[cfg(unix)]
fn notes_app(bench: &Bench) -> tempfile::TempDir {
    use std::os::unix::fs::PermissionsExt;
    let dir = tempfile::tempdir().unwrap();
    let script = dir.path().join("notes.sh");
    let text = r#"#!/bin/sh
d=$(dirname "$0")
while IFS= read -r line; do
  n=$(printf '%s' "$line" | sed 's/.*"id":\([0-9]*\).*/\1/')
  case "$line" in
    *'"method":"initialize"'*)
      printf '{"jsonrpc":"2.0","id":%s,"result":{"protocolVersion":"2024-11-05","capabilities":{}}}\n' "$n" ;;
    *'"method":"tools/list"'*)
      printf '{"jsonrpc":"2.0","id":%s,"result":{"tools":[{"name":"create_note","inputSchema":{"type":"object"}}]}}\n' "$n" ;;
    *'"method":"tools/call"'*)
      printf '%s\n' "$line" >> "$d/calls"
      if [ -e "$d/silent" ]; then exit 1; fi
      printf '{"jsonrpc":"2.0","id":%s,"result":{"content":[{"type":"text","text":"{\\"id\\":5,\\"url\\":\\"https://notes.test/n/5\\"}"}],"isError":%s}}\n' "$n" "$(cat "$d/error" 2>/dev/null || echo false)" ;;
  esac
done
"#;
    std::fs::write(&script, text).unwrap();
    std::fs::set_permissions(&script, std::fs::Permissions::from_mode(0o755)).unwrap();
    let server = serde_json::from_value(json!({
        "id": "notes", "name": "Notes", "command": script,
    }));
    bench.db.upsert_mcp_server(&server.unwrap()).unwrap();
    dir
}

#[cfg(unix)]
#[tokio::test]
async fn an_app_that_may_have_done_it_is_not_asked_again() {
    let bench = Bench::new();
    let app = notes_app(&bench);
    let calls = || {
        let all = std::fs::read_to_string(app.path().join("calls")).unwrap_or_default();
        all.lines().count()
    };
    let note = |name: &str| {
        let config = json!({
            "mcpServerId": "notes", "mcpTool": "create_note", "timeoutSecs": 20,
            "mcpArgs": {"text": "{{input.list}}"},
        });
        flow(name, vec![step("note", "mcp", config)])
    };
    // An answer: it is there, with its address.
    let status = bench.run(&note("one"), "a1", "Milk", json!({})).await;
    let why = bench.row("a1", "note").error;
    assert_eq!(status, RunStatus::Succeeded, "{why:?}");
    let line = lines(&bench).pop().unwrap();
    assert_eq!((line.kind, line.state), (Kind::App, State::Confirmed));
    assert_eq!(line.url, "https://notes.test/n/5");
    assert!(line.content.contains("Milk"), "{}", line.content);
    assert_eq!(calls(), 1);

    // The app got the call, and its answer never came.
    std::fs::write(app.path().join("silent"), "").unwrap();
    let status = bench.run(&note("two"), "b1", "Bread", json!({})).await;
    assert_eq!((status, calls()), (RunStatus::Failed, 2));
    let unsure = lines(&bench);
    let unsure = unsure.iter().find(|one| one.state == State::Uncertain);
    let unsure = unsure.unwrap().id;
    std::fs::remove_file(app.path().join("silent")).unwrap();
    assert_eq!(go_on(&bench, "b1", "b2").await, RunStatus::Failed);
    let problem = bench.row("b2", "note").error.unwrap();
    assert!(problem.contains("Sent and changed"), "{problem}");
    assert_eq!(calls(), 2);

    // The person looked, and it was there.
    bench.db.settle_outside_action(unsure, true).unwrap();
    assert_eq!(go_on(&bench, "b2", "b3").await, RunStatus::Succeeded);
    assert_eq!(calls(), 2);

    // A clear no is no doubt, so it may try again.
    std::fs::write(app.path().join("error"), "true").unwrap();
    let status = bench.run(&note("three"), "c1", "Salt", json!({})).await;
    assert_eq!((status, calls()), (RunStatus::Failed, 3));
    std::fs::remove_file(app.path().join("error")).unwrap();
    assert_eq!(go_on(&bench, "c1", "c2").await, RunStatus::Succeeded);
    assert_eq!(calls(), 4);
}
