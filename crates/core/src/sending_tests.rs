//! What messages, web services and files get, and that nothing gets it twice.

#[cfg(unix)]
use crate::actions::Proof;
use crate::actions::{Kind, State, Which};
use crate::db::RunStatus;
#[cfg(unix)]
use crate::db::SqliteDb;
use crate::exact::{exact_in, Edit, Exact, Found, Reviewed};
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

/// What the approval says about earlier tries that got no answer.
pub(crate) fn found(exact: &Exact) -> Vec<Found> {
    let earlier = exact.actions.iter().flat_map(|one| &one.earlier);
    earlier.map(|one| one.found).collect()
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
pub(crate) struct Services {
    got: Arc<Mutex<Vec<(String, String)>>>,
    pub(crate) ids: Vec<String>,
}

impl Services {
    pub(crate) fn new(bench: &Bench, name: &str, answers: &[Received]) -> Self {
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

#[cfg(unix)]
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

/// It takes the request and closes the line. The approval of the next run says
/// what the same request once more would do.
#[tokio::test]
async fn an_approval_says_what_the_same_request_would_do_once_more() {
    let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let base = format!("http://{}", listener.local_addr().unwrap());
    let count = Arc::new(Mutex::new(0));
    let seen = Arc::clone(&count);
    std::thread::spawn(move || {
        for stream in listener.incoming() {
            let mut buffer = [0u8; 4096];
            let _ = std::io::Read::read(&mut stream.unwrap(), &mut buffer);
            *seen.lock().unwrap() += 1;
        }
    });
    let bench = Bench::new();
    let send = |method: &str| {
        let http = json!({"method": method, "url": base, "body": {"type": "text", "text": "x"}});
        flow(
            method,
            vec![gate(), step("send", "http", json!({ "http": http }))],
        )
    };
    let post = send("post");
    bench.run(&post, "r1", "", json!({})).await;
    approve(&bench, &post, "r1", Vec::new()).await;
    assert_eq!(*count.lock().unwrap(), 1);
    assert_eq!(go_on(&bench, "r1", "r2").await, RunStatus::Paused);
    let (id, exact) = asked(&bench, "r2");
    assert_eq!(found(&exact), [Found::NobodyKnows]);
    // A yes does not help before the person has looked.
    let engine = bench.engine();
    let reviewed = Reviewed {
        seen: exact.seen.clone(),
        edits: Vec::new(),
        allow: Vec::new(),
    };
    let refused = engine.claim_approval("r2", true, None, Some(id), Some(&reviewed), post.clone());
    assert!(refused.unwrap_err().to_string().contains("Nobody can tell"));
    let line = exact.actions[0].earlier[0].line;
    bench.db.settle_outside_action(line, false).unwrap();
    assert!(found(&engine.look_again("r2", id).unwrap()).is_empty());
    approve(&bench, &post, "r2", Vec::new()).await;
    assert_eq!(*count.lock().unwrap(), 2);

    // The same PUT once more leaves everything as it is.
    let put = send("put");
    bench.run(&put, "p1", "", json!({})).await;
    approve(&bench, &put, "p1", Vec::new()).await;
    let before = *count.lock().unwrap();
    assert_eq!(go_on(&bench, "p1", "p2").await, RunStatus::Paused);
    assert_eq!(found(&asked(&bench, "p2").1), [Found::Harmless]);
    approve(&bench, &put, "p2", Vec::new()).await;
    assert!(*count.lock().unwrap() > before);
}

/// Two get the message, and one of them did not answer.
#[cfg(unix)]
#[tokio::test]
async fn an_approval_names_the_one_of_whom_nobody_can_tell() {
    let bench = Bench::new();
    let dir = tempfile::tempdir().unwrap();
    let answers = [Received::Yes, Received::Maybe("No answer came.".into())];
    let services = Services::new(&bench, "both", &answers);
    let once = "[ -e done ] || { touch done; exit 1; }";
    let wf = flow(
        "tell",
        vec![
            gate(),
            step("tell", "message", json!({"message": "Hello", "sendTo": ""})),
            step(
                "then",
                "command",
                json!({"executable": "sh", "args": ["-c", once], "workingDir": dir.path()}),
            ),
        ],
    );
    bench.run(&wf, "r1", "", json!({})).await;
    approve(&bench, &wf, "r1", Vec::new()).await;
    assert_eq!((services.got(0), services.got(1)), (1, 1));
    cut_off(&bench, "r1", &["tell"]);
    assert_eq!(go_on(&bench, "r1", "r2").await, RunStatus::Paused);
    let (id, exact) = asked(&bench, "r2");
    assert_eq!(found(&exact), [Found::NobodyKnows]);
    let doubt = &exact.actions[0].earlier[0];
    assert_eq!(doubt.target, services.ids[1]);
    bench.db.settle_outside_action(doubt.line, true).unwrap();
    let now = bench.engine().look_again("r2", id).unwrap();
    assert!(now.actions[0].done);
    approve(&bench, &wf, "r2", Vec::new()).await;
    assert_eq!(bench.row("r2", "tell").status, "succeeded");
    assert_eq!((services.got(0), services.got(1)), (1, 1));
}

/// A message for the Inbox of this computer does nothing outside. So the record
/// has no line of it, and every run asks about it (as in `mock-earlier.test.ts`).
#[cfg(unix)]
#[tokio::test]
async fn a_message_for_the_own_inbox_is_asked_about_each_time() {
    for to in ["inbox", ""] {
        let bench = Bench::new();
        let dir = tempfile::tempdir().unwrap();
        let once = "[ -e done ] || { touch done; exit 1; }";
        let wf = flow(
            "tell",
            vec![
                gate(),
                step("tell", "message", json!({"message": "Hello", "sendTo": to})),
                step(
                    "then",
                    "command",
                    json!({"executable": "sh", "args": ["-c", once], "workingDir": dir.path()}),
                ),
            ],
        );
        let told = || {
            let all = bench.db.list_notifications(50, false).unwrap();
            all.iter().filter(|one| one.kind == "message").count()
        };
        bench.run(&wf, "r1", "", json!({})).await;
        approve(&bench, &wf, "r1", Vec::new()).await;
        assert_eq!(told(), 1);
        broke_off(&bench, "r1", &["tell"]);
        // Two runs go on from the same one.
        for (count, run) in [(2, "r2"), (3, "r3")] {
            assert_eq!(go_on(&bench, "r1", run).await, RunStatus::Paused);
            let (_, exact) = asked(&bench, run);
            assert!(!exact.actions[0].done);
            assert!(found(&exact).is_empty());
            approve(&bench, &wf, run, Vec::new()).await;
            assert_eq!(bench.row(run, "tell").status, "succeeded");
            assert_eq!(told(), count);
        }
        let messages = lines(&bench);
        assert!(messages.iter().all(|one| one.kind != Kind::Message));
    }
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

/// The steps of a run failed although what they did is there.
fn cut_off(bench: &Bench, run: &str, nodes: &[&str]) {
    let conn = bench.db.connection().unwrap();
    for node in nodes {
        let changed = conn.execute(
            "UPDATE node_results SET status = 'failed', error = 'Interrupted'
             WHERE run_id = ?1 AND node_id = ?2",
            [run, node],
        );
        assert!(changed.unwrap() > 0, "{node}");
    }
}

/// Wait for a file that a step writes.
#[cfg(unix)]
async fn comes(path: &std::path::Path) {
    for _ in 0..2_000 {
        if path.exists() {
            return;
        }
        tokio::time::sleep(std::time::Duration::from_millis(10)).await;
    }
    panic!("no step wrote {}", path.display());
}

/// The approval names a message that went out already, so nothing else may.
#[cfg(unix)]
#[tokio::test]
async fn a_message_that_went_out_does_not_go_to_a_service_that_came_later() {
    let bench = Bench::new();
    let dir = tempfile::tempdir().unwrap();
    let services = Services::new(&bench, "later", &[Received::Yes, Received::Yes]);
    let list = |ids: &[&str]| {
        let all: Vec<Value> = ids
            .iter()
            .map(|id| json!({"id": id, "name": id, "enabled": true, "addressId": "a"}))
            .collect();
        let all = json!(all).to_string();
        bench.db.set_setting("alerts.channels", &all).unwrap();
    };
    list(&["later-0"]);
    // From the second time on it waits until the test says so.
    let wait = "[ -e first ] || { touch first; exit 0; }; touch waits; while [ ! -e go ]; do sleep 0.02; done";
    let once = "[ -e done ] || { touch done; exit 1; }";
    let command = |id: &str, text: &str| {
        step(
            id,
            "command",
            json!({"executable": "sh", "args": ["-c", text], "workingDir": dir.path()}),
        )
    };
    let wf = flow(
        "tell",
        vec![
            gate(),
            command("wait", wait),
            step("tell", "message", json!({"message": "Hello", "sendTo": ""})),
            command("then", once),
        ],
    );
    bench.run(&wf, "r1", "", json!({})).await;
    approve(&bench, &wf, "r1", Vec::new()).await;
    assert_eq!((services.got(0), services.got(1)), (1, 0));
    cut_off(&bench, "r1", &["wait", "tell"]);

    // The person says yes to what is done already, for the one who got it.
    assert_eq!(go_on(&bench, "r1", "r2").await, RunStatus::Paused);
    let (_, exact) = asked(&bench, "r2");
    assert!(exact.actions[0].done, "{exact:?}");
    let added = async {
        comes(&dir.path().join("waits")).await;
        list(&["later-0", "later-1"]);
        std::fs::write(dir.path().join("go"), "").unwrap();
    };
    tokio::join!(approve(&bench, &wf, "r2", Vec::new()), added);
    let status = bench.db.get_run("r2").unwrap().unwrap().status;
    assert_eq!(status, RunStatus::Succeeded);
    assert_eq!((services.got(0), services.got(1)), (1, 0));
    let row = bench.row("r2", "tell");
    assert!(row.stderr.contains("later-1"), "{}", row.stderr);
    assert!(!row.structured_json.contains("later-1"));
}

/// A program that writes a line for each time that it runs.
#[cfg(unix)]
fn publishes(dir: &std::path::Path, then: &str, more: Value) -> Value {
    let text = format!("echo made; echo x >> made; {then}");
    let mut config = json!({
        "executable": "sh", "args": ["-c", text], "workingDir": dir, "publishes": true,
    });
    for (key, value) in more.as_object().unwrap() {
        config[key] = value.clone();
    }
    step("make", "command", config)
}

#[cfg(unix)]
fn made(dir: &std::path::Path) -> usize {
    let text = std::fs::read_to_string(dir.join("made")).unwrap_or_default();
    text.lines().count()
}

#[cfg(unix)]
#[tokio::test]
async fn a_program_that_the_person_saw_done_does_not_run_again() {
    let bench = Bench::new();
    let dir = tempfile::tempdir().unwrap();
    let make = publishes(dir.path(), "sleep 30", json!({"timeoutSecs": 1}));
    let wf = flow("make", vec![make.clone()]);
    assert_eq!(bench.run(&wf, "r1", "", json!({})).await, RunStatus::Failed);
    let line = lines(&bench).pop().unwrap();
    assert_eq!((line.kind, line.state), (Kind::Program, State::Uncertain));
    // Nobody can tell, so it waits for the person.
    assert_eq!(go_on(&bench, "r1", "r2").await, RunStatus::Failed);
    assert_eq!(made(dir.path()), 1);
    bench.db.settle_outside_action(line.id, true).unwrap();
    assert_eq!(go_on(&bench, "r2", "r3").await, RunStatus::Succeeded);
    assert_eq!(made(dir.path()), 1);
    let row = bench.row("r3", "make");
    assert!(row.stderr.contains("not done again"), "{}", row.stderr);

    // A step after it needs its result, and nobody has the whole of it.
    let dir = tempfile::tempdir().unwrap();
    let make = publishes(dir.path(), "sleep 30", json!({"timeoutSecs": 1}));
    let tell = json!({"message": "Made {{node.make.output}}", "sendTo": "inbox"});
    let wf = flow("uses", vec![make, step("tell", "message", tell)]);
    assert_eq!(bench.run(&wf, "u1", "", json!({})).await, RunStatus::Failed);
    let line = lines(&bench).remove(0);
    bench.db.settle_outside_action(line.id, true).unwrap();
    assert_eq!(go_on(&bench, "u1", "u2").await, RunStatus::Failed);
    assert_eq!(made(dir.path()), 1);
    let problem = bench.row("u2", "make").error.unwrap();
    assert!(problem.contains("its result is not known"), "{problem}");
}

#[cfg(unix)]
#[tokio::test]
async fn a_program_that_publishes_is_never_tried_again_by_itself() {
    let bench = Bench::new();
    let dir = tempfile::tempdir().unwrap();
    let retry = json!({"retry": {"maxAttempts": 3, "delayMs": 0}});
    let wf = flow("make", vec![publishes(dir.path(), "exit 1", retry)]);
    assert_eq!(bench.run(&wf, "r1", "", json!({})).await, RunStatus::Failed);
    assert_eq!(made(dir.path()), 1);
    // It said no at its end, and nobody knows what it did before that.
    assert_eq!(lines(&bench)[0].state, State::Uncertain);
    assert_eq!(go_on(&bench, "r1", "r2").await, RunStatus::Failed);
    assert_eq!(made(dir.path()), 1);

    // One that never started did nothing.
    let missing = json!({
        "executable": "/nowhere/program", "args": [], "workingDir": dir.path(),
        "publishes": true, "retry": {"maxAttempts": 2, "delayMs": 0},
    });
    let wf = flow("missing", vec![step("make", "command", missing)]);
    assert_eq!(bench.run(&wf, "m1", "", json!({})).await, RunStatus::Failed);
    assert_eq!(lines(&bench)[0].state, State::Failed);
}

/// Another program can change a file while a run works on another one.
#[cfg(unix)]
#[tokio::test]
async fn only_what_the_run_changed_itself_is_no_news() {
    for (who, is_news) in [("somebody", true), ("run", false)] {
        // Notes about files need a database on the disk.
        let home = tempfile::tempdir().unwrap();
        let db = SqliteDb::open(&home.path().join("orchevia.db")).unwrap();
        let mut bench = Bench::new();
        let root = bench
            .db
            .get_setting(crate::workspace::WORKSPACE_ROOT_SETTING);
        db.set_setting(
            crate::workspace::WORKSPACE_ROOT_SETTING,
            &root.unwrap().unwrap(),
        )
        .unwrap();
        bench.db = Arc::new(db);
        let (dir, other) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
        let prices = dir.path().join("prices.csv");
        std::fs::write(&prices, "Room 100").unwrap();
        let file = |action: &str, path: &str, text: &str| json!({"workingDir": dir.path(), "file": {"action": action, "path": path, "text": text}});
        let own = if is_news {
            "true"
        } else {
            "echo 'Room 120' > prices.csv"
        };
        let wait = "touch waits; while [ ! -e go ]; do sleep 0.02; done";
        let command = |id: &str, folder: &std::path::Path, text: &str| {
            step(
                id,
                "command",
                json!({"executable": "sh", "args": ["-c", text], "workingDir": folder}),
            )
        };
        let wf = flow(
            "offer",
            vec![
                step("read", "file", file("read", "prices.csv", "")),
                step(
                    "sum",
                    "file",
                    file("save", "summary.txt", "{{node.read.output}}"),
                ),
                command("own", dir.path(), own),
                command("wait", other.path(), wait),
                gate(),
                step(
                    "tell",
                    "file",
                    file("save", "offer.txt", "{{node.read.output}}"),
                ),
            ],
        );
        let changed = async {
            comes(&other.path().join("waits")).await;
            if is_news {
                std::fs::write(&prices, "Room 120").unwrap();
            }
            std::fs::write(other.path().join("go"), "").unwrap();
        };
        let (status, ()) = tokio::join!(bench.run(&wf, "r1", "", json!({})), changed);
        assert_eq!(status, RunStatus::Paused, "{who}");
        let (_, exact) = asked(&bench, "r1");
        assert_eq!(
            exact.blocked.is_some(),
            is_news,
            "{who} {:?}",
            exact.blocked
        );
    }
}

/// Another way of the same request is another thing.
#[tokio::test]
async fn another_method_is_another_action() {
    let bench = Bench::new();
    let (base, served) = serve(&[("201 Created", "{}"), ("200 OK", "{}")]);
    let send = |method: &str| {
        let body = json!({"type": "text", "text": "x"});
        let http = json!({"method": method, "url": format!("{base}/a"), "body": body});
        flow("send", vec![step("send", "http", json!({"http": http}))])
    };
    assert_eq!(
        bench.run(&send("post"), "r1", "", json!({})).await,
        RunStatus::Succeeded
    );
    let intent = |method: &str| {
        let wf = send(method);
        let text = json!(wf).to_string();
        bench.db.upsert_workflow(&wf).unwrap();
        text
    };
    cut_off(&bench, "r1", &["send"]);
    bench
        .db
        .connection()
        .unwrap()
        .execute("UPDATE runs SET status = 'failed' WHERE id = 'r1'", [])
        .unwrap();
    intent("patch");
    let engine = bench.engine();
    engine.go_on("r1", "r2", true, None, "r2").unwrap();
    let workflow = bench.db.get_run_workflow("r2").unwrap().unwrap();
    engine.execute(workflow, "r2".into()).await;
    // It says that the first one was done, and does not take it for this one.
    let row = bench.row("r2", "send");
    let problem = row.error.unwrap_or_default();
    assert!(
        problem.contains("already did this with other words"),
        "{problem}"
    );
    assert_eq!(go_on(&bench, "r2", "r3").await, RunStatus::Succeeded);
    let got = served.join().unwrap();
    assert!(got[0].starts_with("POST") && got[1].starts_with("PATCH"));
}

/// A project with a place to push to, which answers slowly as long as a file
/// `slow` is there.
#[cfg(unix)]
fn shop(home: &std::path::Path) -> impl Fn(&str) -> String + '_ {
    let sh = move |script: &str| {
        let out = crate::process::test_support::program("sh", &["-c", script])
            .current_dir(home)
            .output()
            .unwrap();
        let said = String::from_utf8_lossy(&out.stderr);
        assert!(out.status.success(), "{script}: {said}");
        String::from_utf8_lossy(&out.stdout).trim().to_string()
    };
    sh(
        "git init -q --bare -b main there.git && git init -q -b main shop
        printf '#!/bin/sh\\n[ ! -e slow ] || sleep 20\\n' > there.git/hooks/post-receive
        chmod +x there.git/hooks/post-receive && touch there.git/slow && cd shop
        git config user.email me@example.com && git config user.name Me
        git remote add origin ../there.git && git commit -q --allow-empty -m first",
    );
    sh
}

#[cfg(unix)]
#[tokio::test]
async fn a_push_goes_out_again_only_with_the_same_commit() {
    for moves_on in [false, true] {
        let bench = Bench::new();
        let home = tempfile::tempdir().unwrap();
        let sh = shop(home.path());
        let push = json!({
            "executable": "git", "args": ["push", "origin", "HEAD"],
            "workingDir": home.path().join("shop"), "publishes": true, "timeoutSecs": 3,
        });
        let wf = flow("push", vec![step("push", "command", push)]);
        assert_eq!(bench.run(&wf, "r1", "", json!({})).await, RunStatus::Failed);
        assert_eq!(lines(&bench)[0].state, State::Uncertain);
        let there = || sh("git -C there.git rev-parse main");
        let first = there();
        sh("rm there.git/slow");
        if moves_on {
            sh("cd shop && git commit -q --allow-empty -m second");
        }
        let status = go_on(&bench, "r1", "r2").await;
        assert_eq!(there(), first, "nobody approved another commit");
        if moves_on {
            assert_eq!(status, RunStatus::Failed);
            let problem = bench.row("r2", "push").error.unwrap();
            assert!(problem.contains("Sent and changed"), "{problem}");
        } else {
            let problem = bench.row("r2", "push").error;
            assert_eq!(status, RunStatus::Succeeded, "{problem:?}");
        }
    }
}

/// The same when the step tries again by itself: only with the same commit.
#[cfg(unix)]
#[tokio::test]
async fn a_push_that_is_tried_again_sends_nothing_new() {
    for moves_on in [false, true] {
        let bench = Bench::new();
        let home = tempfile::tempdir().unwrap();
        let sh = shop(home.path());
        // Another program commits while the first try waits for its answer.
        sh("printf '#!/bin/sh\\necho x >> tries\\n[ ! -e slow ] || { rm slow; [ ! -e more ] || (unset GIT_DIR; cd ../shop && git commit -q --allow-empty -m second); sleep 20; }\\n' > there.git/hooks/post-receive");
        if moves_on {
            sh("touch there.git/more");
        }
        let push = json!({
            "executable": "git", "args": ["push", "origin", "HEAD"],
            "workingDir": home.path().join("shop"), "publishes": true, "timeoutSecs": 3,
            "retry": {"maxAttempts": 2, "delayMs": 0},
        });
        let wf = flow("push", vec![step("push", "command", push)]);
        let first = sh("git -C shop rev-parse HEAD");
        let status = bench.run(&wf, "r1", "", json!({})).await;
        assert_eq!(sh("git -C there.git rev-parse main"), first);
        let problem = bench.row("r1", "push").error;
        if moves_on {
            assert_ne!(sh("git -C shop rev-parse HEAD"), first);
            assert_eq!(status, RunStatus::Failed);
            assert_eq!(lines(&bench)[0].state, State::Uncertain);
        } else {
            assert_eq!(status, RunStatus::Succeeded, "{problem:?}");
        }
    }
}

/// The wait before the next try is long enough for another program, or the
/// person, to commit something.
#[cfg(unix)]
#[tokio::test]
async fn a_commit_during_the_wait_is_not_pushed() {
    for moves_on in [false, true] {
        let bench = Bench::new();
        let home = tempfile::tempdir().unwrap();
        let sh = shop(home.path());
        let push = json!({
            "executable": "git", "args": ["push", "origin", "HEAD"],
            "workingDir": home.path().join("shop"), "publishes": true, "timeoutSecs": 3,
            "retry": {"maxAttempts": 3, "delayMs": 1500},
        });
        let wf = flow("push", vec![step("push", "command", push)]);
        let first = sh("git -C shop rev-parse HEAD");
        let commits = async {
            loop {
                let rows = bench.db.list_node_results("r1").unwrap();
                if rows.iter().any(|row| row.status == "retrying") {
                    break;
                }
                tokio::time::sleep(std::time::Duration::from_millis(20)).await;
            }
            sh("rm there.git/slow");
            if moves_on {
                sh("cd shop && git commit -q --allow-empty -m second");
            }
        };
        let (status, ()) = tokio::join!(bench.run(&wf, "r1", "", json!({})), commits);
        assert_eq!(sh("git -C there.git rev-parse main"), first);
        let problem = bench.row("r1", "push").error.unwrap_or_default();
        if moves_on {
            assert_eq!(status, RunStatus::Failed);
            assert!(problem.contains("not send the same commits"), "{problem}");
            let last = bench.row("r1", "push");
            assert_eq!(last.exit_code, None);
            assert!(last.structured_json.contains("notDispatched"));
            // What the first try did is still not known.
            assert_eq!(lines(&bench)[0].state, State::Uncertain);
        } else {
            assert_eq!(status, RunStatus::Succeeded, "{problem}");
        }
    }
}

/// A pattern can send more than branches and tags. What another program fetched
/// during the wait does not go out with it.
#[cfg(unix)]
#[tokio::test]
async fn what_was_fetched_during_the_wait_is_not_pushed_by_a_pattern() {
    for fetches in [false, true] {
        let bench = Bench::new();
        let home = tempfile::tempdir().unwrap();
        let sh = shop(home.path());
        sh("cd shop && git update-ref refs/remotes/other/main HEAD");
        let push = json!({
            "executable": "git", "args": ["push", "origin", "refs/*:refs/*"],
            "workingDir": home.path().join("shop"), "publishes": true, "timeoutSecs": 3,
            "retry": {"maxAttempts": 2, "delayMs": 1500},
        });
        let wf = flow("push", vec![step("push", "command", push)]);
        let first = sh("git -C shop rev-parse HEAD");
        let meanwhile = async {
            loop {
                let rows = bench.db.list_node_results("r1").unwrap();
                if rows.iter().any(|row| row.status == "retrying") {
                    break;
                }
                tokio::time::sleep(std::time::Duration::from_millis(20)).await;
            }
            sh("rm there.git/slow");
            if fetches {
                sh("cd shop && git update-ref refs/remotes/other/main \
                    $(git commit-tree -p HEAD -m theirs HEAD^{tree})");
            }
        };
        let (status, ()) = tokio::join!(bench.run(&wf, "r1", "", json!({})), meanwhile);
        let there = sh("git -C there.git rev-parse refs/remotes/other/main");
        assert_eq!(there, first, "nobody approved another commit");
        let problem = bench.row("r1", "push").error.unwrap_or_default();
        if fetches {
            assert_eq!(status, RunStatus::Failed);
            assert!(problem.contains("not send the same commits"), "{problem}");
            assert_eq!(lines(&bench)[0].state, State::Uncertain);
        } else {
            assert_eq!(status, RunStatus::Succeeded, "{problem}");
        }
    }
}

/// Nobody can compare a list of tags that was cut off. So such a push is not
/// done again by itself, and the page says why.
#[cfg(unix)]
#[tokio::test]
async fn a_push_with_too_many_tags_to_compare_is_not_repeated() {
    let bench = Bench::new();
    let home = tempfile::tempdir().unwrap();
    let sh = shop(home.path());
    sh("cd shop && long=$(printf 'a%.0s' $(seq 200)) && head=$(git rev-parse HEAD) &&
        for n in $(seq 1200); do echo \"create refs/tags/$long-$n $head\"; done | git update-ref --stdin");
    let push = json!({
        "executable": "git", "args": ["push", "--tags", "origin"],
        "workingDir": home.path().join("shop"), "publishes": true, "timeoutSecs": 5,
        "retry": {"maxAttempts": 2, "delayMs": 0},
    });
    let wf = flow("push", vec![step("push", "command", push)]);
    assert_eq!(bench.run(&wf, "r1", "", json!({})).await, RunStatus::Failed);
    let problem = bench.row("r1", "push").error.unwrap();
    assert!(problem.contains("too many branches and tags"), "{problem}");
    assert_eq!(bench.row("r1", "push").attempt, 1);
    assert_eq!(lines(&bench)[0].state, State::Uncertain);
    // It comes after all the others, where the list is cut off.
    sh("rm there.git/slow && cd shop && git tag zz");
    assert_eq!(go_on(&bench, "r1", "r2").await, RunStatus::Failed);
    let problem = bench.row("r2", "push").error.unwrap();
    assert!(problem.contains("too many branches and tags"), "{problem}");
    assert_eq!(sh("git -C there.git tag --list zz"), "");
}

/// A new file got a number, because its name was taken. The other file can be
/// gone by the time somebody looks.
#[tokio::test]
async fn a_saved_file_with_a_number_is_found_when_the_first_one_is_gone() {
    for is_known in [false, true] {
        let bench = Bench::new();
        let dir = tempfile::tempdir().unwrap();
        let file = |name: &str| dir.path().join(name);
        std::fs::write(file("report.txt"), "Of last week").unwrap();
        std::fs::write(file("report (2).txt"), "Of this week").unwrap();
        let save = json!({"workingDir": dir.path(), "file": {
            "action": "save", "path": "report.txt", "text": "Of today"}});
        let wf = flow("report", vec![step("save", "file", save)]);
        assert_eq!(
            bench.run(&wf, "r1", "", json!({})).await,
            RunStatus::Succeeded
        );
        assert!(file("report (3).txt").exists());
        if !is_known {
            // The computer went off before the end was written down.
            let conn = bench.db.connection().unwrap();
            conn.execute_batch(
                "UPDATE outside_actions SET state = 'pending', proof = '', url = ''",
            )
            .unwrap();
        }
        broke_off(&bench, "r1", &["save"]);
        std::fs::remove_file(file("report.txt")).unwrap();
        std::fs::remove_file(file("report (2).txt")).unwrap();
        assert_eq!(go_on(&bench, "r1", "r2").await, RunStatus::Succeeded);
        let all = std::fs::read_dir(dir.path()).unwrap();
        let names: Vec<_> = all.map(|one| one.unwrap().file_name()).collect();
        assert_eq!(names, ["report (3).txt"], "known: {is_known}");
        assert!(bench.row("r2", "save").stdout.contains("report (3).txt"));
    }
}

/// The step puts its text over the file that is there. Another file with the same
/// words says nothing about that one.
#[tokio::test]
async fn a_file_that_is_replaced_is_only_found_in_its_own_place() {
    for asks in [false, true] {
        let bench = Bench::new();
        let dir = tempfile::tempdir().unwrap();
        let file = |name: &str| dir.path().join(name);
        let text = |name: &str| std::fs::read_to_string(file(name)).unwrap();
        std::fs::write(file("report.txt"), "Of last week").unwrap();
        let save = json!({"workingDir": dir.path(), "file": {
            "action": "save", "path": "report.txt", "text": "Of today", "replace": true}});
        let mut steps = vec![step("save", "file", save)];
        if asks {
            steps.insert(0, gate());
        }
        let wf = flow("report", steps);
        bench.run(&wf, "r1", "", json!({})).await;
        if asks {
            approve(&bench, &wf, "r1", Vec::new()).await;
        }
        assert_eq!(text("report.txt"), "Of today\n");
        // The computer went off before the file was written.
        bench
            .db
            .connection()
            .unwrap()
            .execute_batch("UPDATE outside_actions SET state = 'pending', proof = '', url = ''")
            .unwrap();
        broke_off(&bench, "r1", &["save"]);
        std::fs::write(file("report.txt"), "Of last week").unwrap();
        std::fs::write(file("report (3).txt"), "Of today\n").unwrap();
        let status = go_on(&bench, "r1", "r2").await;
        if asks {
            assert_eq!(status, RunStatus::Paused);
            assert_eq!(found(&asked(&bench, "r2").1), [Found::NotThere]);
            approve(&bench, &wf, "r2", Vec::new()).await;
        }
        let row = bench.row("r2", "save");
        assert_eq!(row.status, "succeeded", "{:?}", row.error);
        assert_eq!(text("report.txt"), "Of today\n", "asks: {asks}");
        assert!(!row.stdout.contains("(3)"), "{}", row.stdout);

        // It is there now, so it is not written a second time.
        broke_off(&bench, "r2", &["save"]);
        let open = "UPDATE outside_actions SET state = 'pending', proof = '', url = ''";
        bench.db.connection().unwrap().execute_batch(open).unwrap();
        go_on(&bench, "r2", "r3").await;
        if asks {
            assert_eq!(found(&asked(&bench, "r3").1), [Found::There]);
            approve(&bench, &wf, "r3", Vec::new()).await;
        }
        assert_eq!(bench.row("r3", "save").status, "succeeded");
        assert!(lines(&bench).iter().all(|one| one.run_id != "r3"));
    }
}

/// A table of before that has a text where the step writes a formula, or the
/// other way round, is not the table that the step writes.
#[tokio::test]
async fn a_table_that_is_replaced_is_compared_as_the_step_writes_it() {
    for asks in [false, true] {
        for (text, wanted, of_before) in [
            ("Sum\n=1+2", "Sum\n=1+2\n", "Sum\n'=1+2\n"),
            // From another step, so it must not become a formula.
            ("{{node.read.output}}", "Sum\n'=1+2\n", "Sum\n=1+2\n"),
        ] {
            let bench = Bench::new();
            let dir = tempfile::tempdir().unwrap();
            let file = dir.path().join("sums.tsv");
            let save = json!({"workingDir": dir.path(), "file": {
                "action": "save", "path": "sums.tsv", "text": text, "replace": true}});
            std::fs::write(dir.path().join("given.txt"), "Sum\n=1+2").unwrap();
            let read = json!({"workingDir": dir.path(), "file": {
                "action": "read", "path": "given.txt"}});
            let mut steps = vec![step("read", "file", read), step("save", "file", save)];
            if asks {
                steps.insert(1, gate());
            }
            let wf = flow("sums", steps);
            bench.run(&wf, "r1", "", json!({})).await;
            if asks {
                approve(&bench, &wf, "r1", Vec::new()).await;
            }
            assert_eq!(std::fs::read_to_string(&file).unwrap(), wanted);
            // The computer went off before the file was written.
            let open = "UPDATE outside_actions SET state = 'pending', proof = '', url = ''";
            bench.db.connection().unwrap().execute_batch(open).unwrap();
            broke_off(&bench, "r1", &["save"]);
            std::fs::write(&file, of_before).unwrap();
            go_on(&bench, "r1", "r2").await;
            if asks {
                assert_eq!(found(&asked(&bench, "r2").1), [Found::NotThere]);
                approve(&bench, &wf, "r2", Vec::new()).await;
            }
            assert_eq!(bench.row("r2", "save").status, "succeeded");
            assert_eq!(
                std::fs::read_to_string(&file).unwrap(),
                wanted,
                "asks: {asks}"
            );

            // What is there as the step writes it is not written again.
            broke_off(&bench, "r2", &["save"]);
            bench.db.connection().unwrap().execute_batch(open).unwrap();
            go_on(&bench, "r2", "r3").await;
            if asks {
                assert_eq!(found(&asked(&bench, "r3").1), [Found::There]);
                approve(&bench, &wf, "r3", Vec::new()).await;
            }
            assert!(lines(&bench).iter().all(|one| one.run_id != "r3"));
        }
    }
}

/// The same when the file cannot be written at all: the step did nothing.
#[cfg(unix)]
#[tokio::test]
async fn a_replacement_that_failed_is_not_done_by_another_file() {
    use std::os::unix::fs::PermissionsExt;
    let bench = Bench::new();
    let dir = tempfile::tempdir().unwrap();
    std::fs::write(dir.path().join("report.txt"), "Of last week").unwrap();
    std::fs::write(dir.path().join("report (3).txt"), "Of today\n").unwrap();
    let allow = |mode| {
        let mode = std::fs::Permissions::from_mode(mode);
        std::fs::set_permissions(dir.path(), mode).unwrap();
    };
    allow(0o555);
    if std::fs::write(dir.path().join("x"), "x").is_ok() {
        // This account may write everywhere.
        return;
    }
    let save = json!({"workingDir": dir.path(), "file": {
        "action": "save", "path": "report.txt", "text": "Of today", "replace": true}});
    let wf = flow("report", vec![step("save", "file", save)]);
    let status = bench.run(&wf, "r1", "", json!({})).await;
    allow(0o755);
    assert_eq!(status, RunStatus::Failed);
    let line = &lines(&bench)[0];
    assert_eq!(line.state, State::Failed, "{}", line.url);
}

/// Without a word about how it ended, nobody knows what a program did.
#[cfg(unix)]
#[tokio::test]
async fn a_program_whose_end_was_not_kept_is_a_doubt() {
    let bench = Bench::new();
    let dir = tempfile::tempdir().unwrap();
    // The disk is full at that moment.
    bench
        .db
        .connection()
        .unwrap()
        .execute_batch(
            "CREATE TRIGGER full BEFORE INSERT ON node_results WHEN NEW.node_id = 'make'
             BEGIN SELECT RAISE(ABORT, 'disk is full'); END",
        )
        .unwrap();
    let wf = flow("make", vec![publishes(dir.path(), "exit 1", json!({}))]);
    bench.run(&wf, "r1", "", json!({})).await;
    assert_eq!(made(dir.path()), 1);
    assert_eq!(lines(&bench)[0].state, State::Uncertain);
}

/// The same disk, but the program had said that all went well.
#[cfg(unix)]
#[tokio::test]
async fn a_program_that_is_done_is_not_started_again_for_a_result_that_was_not_saved() {
    let bench = Bench::new();
    let dir = tempfile::tempdir().unwrap();
    let sql = |sql: &str| (bench.db.connection().unwrap().execute_batch(sql)).unwrap();
    sql(
        "CREATE TRIGGER full BEFORE UPDATE ON node_results WHEN NEW.status = 'succeeded'
         BEGIN SELECT RAISE(ABORT, 'disk is full'); END",
    );
    let wf = flow("make", vec![publishes(dir.path(), "exit 0", json!({}))]);
    assert_eq!(bench.run(&wf, "r1", "", json!({})).await, RunStatus::Failed);
    assert_eq!(lines(&bench)[0].state, State::Confirmed);
    sql("DROP TRIGGER full");
    // The person hears that, and decides.
    assert_eq!(go_on(&bench, "r1", "r2").await, RunStatus::Failed);
    let problem = bench.row("r2", "make").error.unwrap();
    assert!(problem.contains("already did this work"), "{problem}");
    assert_eq!(made(dir.path()), 1);
}

/// The step of a run that ended well is not over after all.
fn broke_off(bench: &Bench, run: &str, nodes: &[&str]) {
    cut_off(bench, run, nodes);
    let conn = bench.db.connection().unwrap();
    conn.execute("UPDATE runs SET status = 'failed' WHERE id = ?1", [run])
        .unwrap();
}

/// A form often answers with another page. That one says nothing about what
/// became of the form.
#[tokio::test]
async fn a_page_that_a_request_was_sent_on_to_confirms_nothing() {
    let bench = Bench::new();
    let (base, served) = serve(&[
        ("303 See Other\r\nLocation: /login", ""),
        ("200 OK", "<p>Sign in</p>"),
    ]);
    let body = json!({"type": "text", "text": "x"});
    let http = json!({"method": "post", "url": format!("{base}/orders"), "body": body});
    let wf = flow("send", vec![step("send", "http", json!({"http": http}))]);
    let status = bench.run(&wf, "r1", "", json!({})).await;
    assert_eq!(status, RunStatus::Succeeded);
    assert!(served.join().unwrap()[1].starts_with("GET /login"));
    let line = lines(&bench).remove(0);
    assert_eq!(line.state, State::Uncertain);
    broke_off(&bench, "r1", &["send"]);
    assert_eq!(go_on(&bench, "r1", "r2").await, RunStatus::Failed);
    let problem = bench.row("r2", "send").error.unwrap();
    assert!(problem.contains("Sent and changed"), "{problem}");
}

/// What a service said when it could not do it is no result of the step.
#[tokio::test]
async fn the_answer_of_a_try_that_failed_is_no_result() {
    let bench = Bench::new();
    let (base, served) = serve(&[("503 Service Unavailable", "Maintenance")]);
    let body = json!({"type": "text", "text": "x"});
    let http = json!({"method": "post", "url": format!("{base}/orders"), "body": body});
    let wf = flow(
        "send",
        vec![
            step("send", "http", json!({"http": http})),
            step(
                "tell",
                "message",
                json!({"message": "Order {{node.send.output}}", "sendTo": "inbox"}),
            ),
        ],
    );
    assert_eq!(bench.run(&wf, "r1", "", json!({})).await, RunStatus::Failed);
    served.join().unwrap();
    let line = lines(&bench).remove(0);
    assert_eq!(line.state, State::Uncertain);
    bench.db.settle_outside_action(line.id, true).unwrap();
    assert_eq!(go_on(&bench, "r1", "r2").await, RunStatus::Failed);
    let problem = bench.row("r2", "send").error.unwrap();
    assert!(problem.contains("its result is not known"), "{problem}");
    let told = bench.db.list_notifications(10, false).unwrap();
    assert!(told.iter().all(|one| !one.body.contains("Order")));
}

#[cfg(unix)]
#[tokio::test]
async fn values_that_read_alike_in_other_fields_are_another_action() {
    let bench = Bench::new();
    let app = notes_app(&bench);
    let calls = || {
        let all = std::fs::read_to_string(app.path().join("calls")).unwrap_or_default();
        all.lines().count()
    };
    let note = |x: &str, y: &str| {
        let config = json!({
            "mcpServerId": "notes", "mcpTool": "create_note", "timeoutSecs": 20,
            "mcpArgs": {"x": x, "y": y},
        });
        flow("note", vec![step("note", "mcp", config)])
    };
    let status = bench.run(&note("a\ny: b", "c"), "r1", "", json!({})).await;
    assert_eq!((status, calls()), (RunStatus::Succeeded, 1));
    broke_off(&bench, "r1", &["note"]);
    bench.db.upsert_workflow(&note("a", "b\ny: c")).unwrap();
    let engine = bench.engine();
    engine.go_on("r1", "r2", true, None, "r2").unwrap();
    let workflow = bench.db.get_run_workflow("r2").unwrap().unwrap();
    engine.execute(workflow, "r2".into()).await;
    let problem = bench.row("r2", "note").error.unwrap_or_default();
    assert!(problem.contains("with other words"), "{problem}");
    assert_eq!(calls(), 1);
}

#[test]
fn what_a_step_does_outside_is_the_same_in_the_editor() {
    let shared: Value =
        serde_json::from_str(include_str!("../../../src/test/outside-kinds.json")).unwrap();
    for case in shared["cases"].as_array().unwrap() {
        let node = step(
            "one",
            case["type"].as_str().unwrap(),
            case["config"].clone(),
        );
        let node = serde_json::from_value(node).unwrap();
        let kind = crate::engine::kind_of(&node);
        assert_eq!(json!(kind), case["kind"], "{case}");
    }
}
