//! What an AI outside this computer really gets, and what comes back. Whole
//! runs against a small AI service on this computer that keeps every request.

use crate::db::RunStatus;
use crate::engine::Engine;
use crate::plain_steps_tests::{flow, step, Bench};
use crate::private_mode::{self, Privacy};
use crate::workflow::Workflow;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::io::{Read, Write};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

const MAIL: &str = "From: Jan Peeters <jan.peeters@example.com>\nSubject: Refund\nHello, please pay BE71 0961 2345 6769 before Friday. Call me at +32 470 12 34 56.\nRegards,\nJan";
/// None of these may be in a request.
const PRIVATE: &[&str] = &[
    "Jan",
    "Peeters",
    "peeters",
    "example.com",
    "0961",
    "6769",
    "470",
    "Eva",
    "Maes",
    "Blue Falcon",
    "hunter2",
];

enum Reply {
    Says(String),
    Uses(&'static str, Value),
    Fails,
}

/// An AI service that this test plays.
struct Cloud {
    base: String,
    got: Arc<Mutex<Vec<String>>>,
}

fn body_of(request: &str) -> Value {
    let body = request.split_once("\r\n\r\n").map_or("", |(_, body)| body);
    serde_json::from_str(body).unwrap_or_default()
}

/// The texts of a request, the newest last.
fn texts(request: &str) -> Vec<String> {
    let messages = body_of(request)["messages"].clone();
    let list = messages.as_array().cloned().unwrap_or_default();
    list.iter()
        .filter_map(|one| one["content"].as_str().map(str::to_string))
        .collect()
}

impl Cloud {
    /// `answer` gets the newest text and the number of the request.
    fn new(answer: impl Fn(&str, usize) -> Reply + Send + 'static) -> Self {
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let base = format!("http://{}/v1", listener.local_addr().unwrap());
        let got = Arc::new(Mutex::new(Vec::new()));
        let kept = Arc::clone(&got);
        std::thread::spawn(move || {
            for stream in listener.incoming() {
                let Ok(mut stream) = stream else { return };
                let mut bytes = Vec::new();
                let mut buffer = [0u8; 8192];
                let request = loop {
                    let text = String::from_utf8_lossy(&bytes).into_owned();
                    if let Some((head, body)) = text.split_once("\r\n\r\n") {
                        let length = head.lines().find_map(|line| {
                            let line = line.to_lowercase();
                            let length = line.strip_prefix("content-length:")?.trim().parse();
                            length.ok()
                        });
                        if body.len() >= length.unwrap_or(0) {
                            break text;
                        }
                    }
                    match stream.read(&mut buffer) {
                        Ok(count) if count > 0 => bytes.extend_from_slice(&buffer[..count]),
                        _ => break String::new(),
                    }
                };
                if request.is_empty() {
                    continue;
                }
                let number = {
                    let mut kept = kept.lock().unwrap();
                    kept.push(request.clone());
                    kept.len()
                };
                let newest = texts(&request).pop().unwrap_or_default();
                let (status, events) = match answer(&newest, number) {
                    Reply::Fails => ("400 Bad Request", Vec::new()),
                    Reply::Says(text) => (
                        "200 OK",
                        vec![
                            json!({"model": "big", "choices": [{"delta": {"content": text}}]}),
                            json!({"choices": [{"delta": {}, "finish_reason": "stop"}]}),
                        ],
                    ),
                    Reply::Uses(name, input) => (
                        "200 OK",
                        vec![
                            json!({"choices": [{"delta": {"tool_calls": [{"index": 0,
                                "id": format!("call-{number}"),
                                "function": {"name": name, "arguments": input.to_string()}}]}}]}),
                            json!({"choices": [{"delta": {}, "finish_reason": "tool_calls"}]}),
                        ],
                    ),
                };
                let mut answer = format!("HTTP/1.1 {status}\r\nConnection: close\r\n\r\n");
                for event in events {
                    answer.push_str(&format!("data: {event}\n\n"));
                }
                let _ = stream.write_all(answer.as_bytes());
            }
        });
        Self { base, got }
    }

    /// Says the same to everybody.
    fn saying(text: &'static str) -> Self {
        Self::new(move |_, _| Reply::Says(text.into()))
    }

    fn got(&self) -> Vec<String> {
        self.got.lock().unwrap().clone()
    }

    /// The question of each request.
    fn questions(&self) -> Vec<String> {
        let questions = self.got().into_iter().map(|one| {
            let mut texts = body_of(&one)["messages"]
                .as_array()
                .cloned()
                .unwrap_or_default();
            texts.retain(|one| one["role"] == "user");
            texts
                .first()
                .and_then(|one| one["content"].as_str())
                .unwrap_or_default()
                .to_string()
        });
        questions.collect()
    }

    #[track_caller]
    fn got_nothing_private(&self, at_least: usize) {
        let got = self.got();
        assert!(got.len() >= at_least, "only {} requests", got.len());
        for request in got {
            // Every question tells the day, and the name of the first month has a
            // name of these mails in it.
            // The port and the length are any number, so they can have one of them in it.
            let request: Vec<&str> = request
                .lines()
                .filter(|line| !line.starts_with("host: ") && !line.starts_with("content-length: "))
                .collect();
            let request = request.join("\n").replace(" January ", " ");
            for value in PRIVATE {
                assert!(!request.contains(value), "{value} is in\n{request}");
            }
        }
    }

    /// An AI with a model that the service of Ollama does, so outside.
    fn outside(&self, bench: &Bench, id: &str, more: Value) {
        self.profile(bench, id, "big:cloud", more);
    }

    /// The same address with a model on this computer.
    fn here(&self, bench: &Bench, id: &str) {
        self.profile(bench, id, "tiny", json!({}));
    }

    fn profile(&self, bench: &Bench, id: &str, model: &str, more: Value) {
        let mut connection = json!({"service": "ollama", "address": self.base});
        for (name, value) in more.as_object().unwrap() {
            connection[name] = value.clone();
        }
        let profile = json!({"id": id, "name": id, "adapter": "direct", "model": model,
            "connection": connection, "defaultTimeoutSecs": 60});
        bench
            .db
            .upsert_agent_profile(&serde_json::from_value(profile).unwrap())
            .unwrap();
    }
}

fn think(id: &str, prompt: &str) -> Value {
    step(
        id,
        "agent",
        json!({"agentProfileId": "ai", "prompt": prompt}),
    )
}

fn with(mut workflow: Workflow, privacy: Value) -> Workflow {
    let privacy: Privacy = serde_json::from_value(privacy).unwrap();
    private_mode::set_own(&mut workflow, Some(privacy));
    workflow
}

fn hiding(id: &str, steps: Vec<Value>) -> Workflow {
    with(flow(id, steps), json!({"mayLeave": "hide"}))
}

fn local(id: &str, steps: Vec<Value>) -> Workflow {
    with(flow(id, steps), json!({"mayLeave": "local"}))
}

fn told(bench: &Bench, run: &str, node: &str) -> Value {
    let row = bench.row(run, node);
    let about: Value = serde_json::from_str(&row.structured_json).unwrap();
    about[private_mode::TOLD].clone()
}

/// Everything that a run keeps as sent holds no private value either.
fn kept_nothing_private(bench: &Bench, run: &str) {
    for row in bench.db.list_node_results(run).unwrap() {
        for sent in bench.db.sent_texts(run, row.id).unwrap() {
            for value in PRIVATE {
                assert!(!sent.text.contains(value), "{value} in {}", sent.text);
            }
        }
        for value in PRIVATE {
            let about: Value = serde_json::from_str(&row.structured_json).unwrap_or_default();
            let told = about[private_mode::TOLD].to_string();
            assert!(!told.contains(value), "{told}");
        }
    }
}

async fn wait_for(what: &str, mut ready: impl FnMut() -> bool) {
    let limit = Instant::now() + Duration::from_secs(20);
    while !ready() {
        assert!(Instant::now() < limit, "{what} did not happen");
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
}

#[tokio::test]
async fn an_ai_outside_gets_stand_ins_and_the_run_keeps_the_real_values() {
    let bench = Bench::new();
    let cloud = Cloud::new(|text, _| {
        assert!(text.contains("Person 1"), "{text}");
        match text.contains("Second step") {
            false => Reply::Says("Refund person 1 on IBAN 1. Write to Mail address 1.".into()),
            true => Reply::Says("Done for PERSON 1.".into()),
        }
    });
    cloud.outside(&bench, "ai", json!({}));
    let mut second = think("second", "Second step for {{node.first.output}}");
    second["config"]["contextRefs"] = json!(["first"]);
    let tell = json!({"subject": "Done", "message": "{{node.first.output}}", "sendTo": "inbox"});
    let workflow = hiding(
        "w",
        vec![
            think("first", "Read this mail:\n{{input.list}}"),
            second,
            step("tell", "message", tell),
        ],
    );
    let status = bench.run(&workflow, "r", MAIL, json!({})).await;
    assert_eq!(status, RunStatus::Succeeded);
    cloud.got_nothing_private(2);
    kept_nothing_private(&bench, "r");

    let answer = "Refund Jan Peeters on BE71 0961 2345 6769. Write to jan.peeters@example.com.";
    assert_eq!(bench.row("r", "first").stdout.trim(), answer);
    assert_eq!(
        bench.row("r", "second").stdout.trim(),
        "Done for Jan Peeters."
    );
    let words = &bench.row("r", "tell").stdout;
    assert!(words.contains(answer), "{words}");
    // The same person has the same name in both steps.
    let questions = cloud.questions();
    assert!(questions[0].contains("From: Person 1 <Mail address 1>"));
    assert!(questions[1].contains("Refund Person 1 on IBAN 1"));

    let first = told(&bench, "r", "first");
    assert_eq!(first["mayLeave"], "hide");
    assert_eq!(first["here"], false);
    assert_eq!(first["hidden"]["iban"], 1);
    assert_eq!(first["hidden"]["mail"], 1);
    assert_eq!(first["hidden"]["phone"], 1);
    assert_eq!(first["leftOver"], Value::Null);
    let row = bench.row("r", "first");
    let sent = bench.db.sent_texts("r", row.id).unwrap();
    assert_eq!(sent.len(), 1);
    assert_eq!(
        (sent[0].part.as_str(), &sent[0].text),
        ("task", &questions[0])
    );
    let values = bench.db.hidden_values("r").unwrap();
    assert!(values
        .iter()
        .any(|one| one.label == "IBAN 1" && one.value.as_deref() == Some("BE71 0961 2345 6769")));
}

#[tokio::test]
async fn without_the_choice_nothing_changes_and_the_run_still_says_what_was_sent() {
    let bench = Bench::new();
    let cloud = Cloud::saying("Hello Person 1.");
    cloud.outside(&bench, "ai", json!({}));
    let workflow = flow("w", vec![think("first", "Read: {{input.list}}")]);
    bench.run(&workflow, "r", MAIL, json!({})).await;
    let question = &cloud.questions()[0];
    assert!(question.starts_with(&format!("Read: {MAIL}")), "{question}");
    assert!(!question.contains("Hidden values"));
    // The words of the AI stay its words.
    assert_eq!(bench.row("r", "first").stdout.trim(), "Hello Person 1.");
    let first = told(&bench, "r", "first");
    assert_eq!(first["mayLeave"], "everything");
    assert_eq!(first["hidden"], Value::Null);
    let id = bench.row("r", "first").id;
    assert_eq!(bench.db.sent_texts("r", id).unwrap()[0].text, *question);
}

#[tokio::test]
async fn an_ai_on_this_computer_gets_the_real_values() {
    let bench = Bench::new();
    let cloud = Cloud::saying("Fine.");
    cloud.here(&bench, "ai");
    for (id, workflow) in [
        ("a", hiding("a", vec![think("first", "{{input.list}}")])),
        ("b", local("b", vec![think("first", "{{input.list}}")])),
    ] {
        let status = bench.run(&workflow, id, MAIL, json!({})).await;
        assert_eq!(status, RunStatus::Succeeded);
        assert_eq!(told(&bench, id, "first")["here"], true);
    }
    for question in cloud.questions() {
        assert!(question.contains("Jan Peeters"), "{question}");
    }
}

#[tokio::test]
async fn the_choice_for_all_workflows_and_the_own_words_count() {
    let bench = Bench::new();
    let cloud = Cloud::saying("About Hidden word 1.");
    cloud.outside(&bench, "ai", json!({}));
    let hide = Privacy {
        may_leave: private_mode::MayLeave::Hide,
        ..Privacy::default()
    };
    private_mode::set_for_all(&bench.db, hide).unwrap();
    private_mode::set_own_words(&bench.db, &["Blue Falcon".into()]).unwrap();
    let workflow = flow("w", vec![think("first", "{{input.list}}")]);
    let text = "The blue falcon project, by Blue Falcon.";
    bench.run(&workflow, "r", text, json!({})).await;
    cloud.got_nothing_private(1);
    assert!(!cloud.got()[0].contains("blue falcon"));
    let answer = bench.row("r", "first").stdout;
    assert_eq!(answer.trim().to_lowercase(), "about blue falcon.");
}

#[tokio::test]
async fn a_step_that_is_tried_again_hides_the_same_values() {
    let bench = Bench::new();
    let cloud = Cloud::new(|_, number| match number {
        1 => Reply::Fails,
        _ => Reply::Says("Dear Person 1".into()),
    });
    cloud.outside(&bench, "ai", json!({}));
    let mut ask = think("first", "{{input.list}}");
    ask["config"]["retry"] = json!({"maxAttempts": 2, "delayMs": 0});
    let status = bench
        .run(&hiding("w", vec![ask]), "r", MAIL, json!({}))
        .await;
    assert_eq!(status, RunStatus::Succeeded);
    cloud.got_nothing_private(2);
    let questions = cloud.questions();
    assert_eq!(questions[0], questions[1]);
    assert_eq!(bench.row("r", "first").stdout.trim(), "Dear Jan Peeters");
    // Both tries say what they sent.
    let rows = bench.db.list_node_results("r").unwrap();
    let tries: Vec<_> = rows.iter().filter(|row| row.node_id == "first").collect();
    assert_eq!(tries.len(), 2);
    for row in tries {
        let sent = bench.db.sent_texts("r", row.id).unwrap();
        assert_eq!(sent[0].text, questions[0]);
    }
}

#[tokio::test]
async fn a_check_from_a_correction_reads_the_real_answer_and_tells_no_value() {
    let bench = Bench::new();
    let cloud = Cloud::new(|_, number| match number {
        1 => Reply::Says("Dear customer, we refund you on IBAN 1.".into()),
        _ => Reply::Says("Dear Person 1, we refund you on IBAN 1.".into()),
    });
    cloud.outside(&bench, "ai", json!({}));
    let mut write = think("first", "Answer this mail:\n{{input.list}}");
    write["config"]["checks"] = json!([
        {"says": "Say the name of Jan Peeters.", "test": {"kind": "with", "words": ["Jan Peeters"]}},
    ]);
    let workflow = hiding("w", vec![write]);
    let status = bench.run(&workflow, "r", MAIL, json!({})).await;
    assert_eq!(
        status,
        RunStatus::Succeeded,
        "{:?}",
        bench.row("r", "first")
    );
    cloud.got_nothing_private(2);
    kept_nothing_private(&bench, "r");
    let questions = cloud.questions();
    assert!(questions[0].contains("- Say the name of Person 1."));
    let again = "Your last answer:\n\nDear customer, we refund you on IBAN 1.";
    assert!(questions[1].contains(again), "{}", questions[1]);
    let rows = bench.db.list_node_results("r").unwrap();
    let answers: Vec<_> = (rows.iter().filter(|row| row.node_id == "first"))
        .map(|row| (row.status.as_str(), row.stdout.trim()))
        .collect();
    let iban = "we refund you on BE71 0961 2345 6769.";
    assert_eq!(
        answers,
        [
            ("retrying", &*format!("Dear customer, {iban}")),
            ("succeeded", &*format!("Dear Jan Peeters, {iban}")),
        ]
    );
    // The text that can be seen before a run has the rules in it as well.
    let inputs = HashMap::from([("list".to_string(), MAIL.to_string())]);
    let (seen, _) = crate::engine::preview(&bench.db, &workflow, "first", &inputs, false).unwrap();
    assert_eq!(seen.text, questions[0]);
}

#[tokio::test]
async fn the_files_that_an_ai_service_gets_are_hidden_too() {
    let bench = Bench::new();
    let folder = tempfile::tempdir().unwrap();
    let file = |name: &str| folder.path().join(name);
    std::fs::create_dir(file("guests")).unwrap();
    std::fs::write(file("guests/letter.txt"), MAIL).unwrap();
    std::fs::write(file("From Blue Falcon.txt"), "Room 5\n").unwrap();
    std::fs::write(file("scan.pdf"), b"%PDF-1.4 Jan Peeters").unwrap();
    private_mode::set_own_words(&bench.db, &["Blue Falcon".into()]).unwrap();
    let cloud = Cloud::new(|text, number| match number {
        1 => Reply::Uses("Glob", json!({"pattern": "**/*"})),
        2 => {
            assert!(text.contains("From Hidden word 1.txt"), "{text}");
            Reply::Uses("Read", json!({"file_path": "guests/letter.txt"}))
        }
        3 => {
            assert!(text.contains("From: Person 1 <Mail address 1>"), "{text}");
            Reply::Uses("Read", json!({"file_path": "From Hidden word 1.txt"}))
        }
        4 => {
            assert!(text.contains("Room 5"), "{text}");
            Reply::Uses("Grep", json!({"pattern": "pay IBAN"}))
        }
        5 => {
            assert!(text.contains("letter.txt:3:"), "{text}");
            Reply::Uses("Read", json!({"file_path": "scan.pdf"}))
        }
        6 => {
            assert!(text.contains("cannot be hidden"), "{text}");
            Reply::Uses(
                "Write",
                json!({"file_path": "answer to Person 1.csv", "content": "name,iban\nPerson 1,IBAN 1\n"}),
            )
        }
        7 => Reply::Uses(
            "Edit",
            json!({"file_path": "guests/letter.txt",
                "old_string": "please pay IBAN 1 before Friday",
                "new_string": "IBAN 1 of Person 1 is paid"}),
        ),
        _ => {
            assert!(text.contains("changed"), "{text}");
            Reply::Says("Wrote the answer to Person 1.".into())
        }
    });
    cloud.outside(&bench, "ai", json!({"files": "write"}));
    let mut ask = think("first", "Answer the letter in the folder.");
    ask["config"]["workingDir"] = json!(folder.path());
    let status = bench
        .run(&hiding("w", vec![ask]), "r", "x", json!({}))
        .await;
    let row = bench.row("r", "first");
    assert_eq!(status, RunStatus::Succeeded, "{}", row.stderr);
    cloud.got_nothing_private(8);
    kept_nothing_private(&bench, "r");
    // The path of a folder often holds the name of its person.
    let path = folder.path().to_string_lossy().into_owned();
    assert!(!cloud.got().iter().any(|one| one.contains(&path)));

    let read = |name: &str| std::fs::read_to_string(file(name)).unwrap();
    assert_eq!(
        read("answer to Jan Peeters.csv"),
        "name,iban\nJan Peeters,BE71 0961 2345 6769\n"
    );
    assert_eq!(
        read("guests/letter.txt"),
        MAIL.replace(
            "please pay BE71 0961 2345 6769 before Friday",
            "BE71 0961 2345 6769 of Jan Peeters is paid"
        )
    );
    assert_eq!(row.stdout.trim(), "Wrote the answer to Jan Peeters.");
    let sent = bench.db.sent_texts("r", row.id).unwrap();
    let parts: Vec<_> = sent.iter().map(|one| one.part.as_str()).collect();
    assert_eq!(
        parts,
        ["task", "Glob", "Read", "Read", "Grep", "Read", "Write", "Edit"]
    );
    assert_eq!(told(&bench, "r", "first")["hidden"]["ownWord"], 1);
}

#[tokio::test]
async fn questions_of_an_ai_and_the_answers_stay_private_there() {
    let bench = Bench::new();
    let cloud = Cloud::new(|_, number| {
        match number {
        1 => Reply::Says(
            "One thing first.\n```orchevia-questions\n{\"questions\":[{\"id\":\"who\",\"question\":\"Is Person 1 a guest?\",\"options\":[{\"label\":\"Person 1 is\"},{\"label\":\"No\"}]}]}\n```".into(),
        ),
        _ => Reply::Says("Person 1 and Mail address 2 are fine.".into()),
    }
    });
    cloud.outside(&bench, "ai", json!({}));
    let mut ask = think("first", "{{input.list}}");
    ask["config"]["askQuestions"] = json!(true);
    let status = bench
        .run(&hiding("w", vec![ask]), "r", MAIL, json!({}))
        .await;
    assert_eq!(status, RunStatus::Paused);
    let asked = bench.row("r", "first");
    assert!(asked.stdout.contains("Is Jan Peeters a guest?"));
    assert!(asked.structured_json.contains("Jan Peeters is"));
    let answers =
        json!([{"id": "who", "choices": ["Jan Peeters is"], "text": "Copy eva.maes@example.com"}]);
    bench
        .engine()
        .answer_questions(
            "r",
            asked.id,
            &serde_json::from_value::<Vec<_>>(answers).unwrap(),
        )
        .await
        .unwrap();
    cloud.got_nothing_private(2);
    let second = &cloud.questions()[1];
    assert!(second.contains("Is Person 1 a guest?"), "{second}");
    assert!(second.contains("Copy Mail address 2"), "{second}");
    assert_eq!(
        bench.row("r", "first").stdout.trim(),
        "Jan Peeters and eva.maes@example.com are fine."
    );
}

#[tokio::test]
async fn a_check_of_feedback_and_the_correction_hide_too() {
    let bench = Bench::new();
    let cloud = Cloud::new(|text, _| {
        if text.contains("This is a check only") {
            return Reply::Says("```orchevia-feedback\n{\"decision\":\"change\",\"explanation\":\"Person 1 is missing.\",\"change\":\"Greet Person 1 and Mail address 2.\"}\n```".into());
        }
        match text.contains("Feedback to apply") {
            true => Reply::Says("Dear Person 1, Mail address 2".into()),
            false => Reply::Says("Hello, IBAN 1".into()),
        }
    });
    cloud.outside(&bench, "ai", json!({}));
    let mut slow = step(
        "tests",
        "command",
        json!({"executable": "sh", "args": ["-c", "sleep 1; true"]}),
    );
    slow["config"]["workingDir"] = json!(std::env::temp_dir());
    let mut push = slow.clone();
    push["id"] = json!("push");
    push["config"]["args"] = json!(["-c", "true"]);
    push["config"]["publishes"] = json!(true);
    let workflow = hiding("w", vec![think("first", "{{input.list}}"), slow, push]);
    bench.db.upsert_workflow(&workflow).unwrap();
    let inputs = HashMap::from([("list".to_string(), MAIL.to_string())]);
    let engine = Arc::new(bench.engine());
    engine.start_run(&workflow, "r", &inputs).unwrap();
    let running = {
        let (engine, workflow) = (Arc::clone(&engine), workflow.clone());
        tokio::spawn(async move { engine.execute(workflow, "r".into()).await })
    };
    wait_for("the second step", || {
        let rows = bench.db.list_node_results("r").unwrap();
        rows.iter()
            .any(|row| row.node_id == "tests" && row.status == "running")
    })
    .await;
    engine
        .submit_feedback(
            "r",
            "first",
            None,
            "Greet Jan Peeters, and eva.maes@example.com",
        )
        .unwrap();
    running.await.unwrap();
    cloud.got_nothing_private(3);
    kept_nothing_private(&bench, "r");
    let items = bench.db.list_feedback("r").unwrap();
    assert_eq!(items[0].status, crate::feedback::ADDRESSED, "{items:#?}");
    let rows = bench.db.list_node_results("r").unwrap();
    let last = rows
        .iter()
        .rfind(|row| row.node_id == "first" && row.status == "succeeded");
    assert_eq!(
        last.unwrap().stdout.trim(),
        "Dear Jan Peeters, eva.maes@example.com"
    );
    // The check quoted the earlier result and the words of the person.
    let check = &cloud.questions()[1];
    assert!(check.contains("Hello, IBAN 1"), "{check}");
    assert!(
        check.contains("Greet Person 1, and Mail address 2"),
        "{check}"
    );
}

#[tokio::test]
async fn notes_of_a_memory_are_hidden_and_keep_their_choice() {
    let bench = Bench::new();
    let cloud = Cloud::new(|text, _| match text.contains("Runs to fold in") {
        true => Reply::Says("Person 1 got a refund.".into()),
        false => Reply::Says("Refund for Person 1 on IBAN 1".into()),
    });
    cloud.outside(&bench, "ai", json!({}));
    let mut workflow = hiding("w", vec![think("first", "{{input.list}}")]);
    workflow.defaults = Some(serde_json::from_value(json!({"memory": "Guests"})).unwrap());
    bench.run(&workflow, "r1", MAIL, json!({})).await;
    let memory = bench.db.find_memory_by_name("Guests").unwrap().unwrap();
    let notes = &bench.db.list_memory_entries(&memory.id).unwrap()[0].text;
    assert!(notes.contains("Jan Peeters"), "{notes}");
    assert!(private_mode::of_memory(&bench.db, &memory.id).hides());

    // Another workflow that sends everything may not send these notes.
    let mut open = flow("other", vec![think("first", "Go on.")]);
    open.defaults.clone_from(&workflow.defaults);
    let status = bench.run(&open, "r2", "x", json!({})).await;
    assert_eq!(status, RunStatus::Succeeded);
    cloud.got_nothing_private(2);
    assert!(cloud.questions()[1].contains("Refund for Person 1 on IBAN 1"));
    let of_run = private_mode::of_run(&bench.db, "r2");
    assert!(of_run.hides());

    // Neither may the AI that sums them up get them.
    for run in ["r3", "r4", "r5", "r6"] {
        bench.run(&workflow, run, MAIL, json!({})).await;
    }
    let before = cloud.got().len();
    let db = Arc::clone(&bench.db);
    let id = memory.id.clone();
    let done =
        tokio::task::spawn_blocking(move || crate::run_memory::compact(&db, &id, Some("ai")))
            .await
            .unwrap()
            .unwrap();
    assert!(cloud.got().len() > before);
    cloud.got_nothing_private(before + 1);
    assert_eq!(done.summary, "Jan Peeters got a refund.");

    // Notes of a strict run go to no AI outside at all.
    let strict: Privacy = serde_json::from_value(json!({"mayLeave": "local"})).unwrap();
    bench.db.tighten_memory(&memory.id, &strict).unwrap();
    let engine = bench.engine();
    let refused = engine.start_run(&open, "r7", &HashMap::new()).unwrap_err();
    let refused = refused.to_string();
    assert!(
        refused.contains("The memory “Guests” has notes"),
        "{refused}"
    );
    let count = cloud.got().len();
    let db = Arc::clone(&bench.db);
    let failed = tokio::task::spawn_blocking(move || {
        crate::run_memory::compact(&db, &memory.id, Some("ai"))
    });
    let failed = failed.await.unwrap().unwrap_err();
    assert!(failed.contains("nothing may leave"), "{failed}");
    assert_eq!(cloud.got().len(), count);
}

#[tokio::test]
async fn a_workflow_that_a_step_runs_follows_the_stricter_choice() {
    let bench = Bench::new();
    let cloud = Cloud::saying("For Person 1");
    cloud.outside(&bench, "ai", json!({}));
    let below = with(
        flow("below", vec![think("inner", "{{input.list}}")]),
        json!({"mayLeave": "everything"}),
    );
    bench.db.upsert_workflow(&below).unwrap();
    let run_it = step(
        "run",
        "workflow",
        json!({"workflowId": "below", "workflowInputs": {"list": "{{input.list}}"}}),
    );
    let above = hiding(
        "above",
        vec![run_it.clone(), think("last", "{{node.run.output}}")],
    );
    let status = bench.run(&above, "r", MAIL, json!({})).await;
    assert_eq!(status, RunStatus::Succeeded);
    cloud.got_nothing_private(2);
    // One person, one name, in both runs.
    assert!(cloud.questions()[1].contains("For Person 1"));
    assert_eq!(bench.row("r", "last").stdout.trim(), "For Jan Peeters");

    let strict = local("strict", vec![run_it]);
    bench.db.upsert_workflow(&strict).unwrap();
    let engine = bench.engine();
    let refused = engine.start_run(&strict, "s", &HashMap::new()).unwrap_err();
    let refused = refused.to_string();
    assert!(refused.contains("step 'inner'"), "{refused}");
    assert!(refused.contains("outside this computer"), "{refused}");
    assert_eq!(cloud.got().len(), 2);
}

#[cfg(unix)]
#[tokio::test]
async fn a_comparison_of_ais_hides_and_refuses_like_a_run() {
    use crate::examples::{tests::seen, Allowed, Contender};
    let bench = Bench::new();
    let cloud = Cloud::saying("Dear Person 1");
    cloud.outside(&bench, "ai", json!({}));
    cloud.outside(&bench, "second", json!({}));
    cloud.here(&bench, "own");
    let workflow = hiding("w", vec![think("first", "{{input.list}}")]);
    bench.run(&workflow, "r", MAIL, json!({})).await;
    bench.engine().keep_example("r").unwrap();
    let compare = |workflow: &Workflow, with: &str| {
        let mut other = workflow.clone();
        other.nodes[1].config.agent_profile_id = Some(with.into());
        let contender = Contender {
            group: "g".into(),
            name: with.into(),
            steps: vec!["first".into()],
            profile_id: Some(with.into()),
            rule: false,
        };
        let ask = Allowed {
            ask: true,
            read: false,
            steps: None,
            ais: None,
        };
        bench
            .engine()
            .new_trial(None, &other, &[], seen(&bench, ask), Some(contender))
            .unwrap()
    };
    let mut profile = bench.db.get_agent_profile("second").unwrap().unwrap();
    profile.model = Some("other:cloud".into());
    bench.db.upsert_agent_profile(&profile).unwrap();
    let trial = compare(&workflow, "second");
    let trial = bench.engine().run_trial(&trial).await.unwrap();
    assert_eq!(trial.cases[0].asked, ["first"], "{trial:#?}");
    cloud.got_nothing_private(2);
    assert_eq!(cloud.got().len(), 2);

    // With the strict choice an AI outside is not asked, and one here is.
    let strict = with(workflow.clone(), json!({"mayLeave": "local"}));
    bench.db.upsert_workflow(&strict).unwrap();
    let trial = compare(&strict, "second");
    let trial = bench.engine().run_trial(&trial).await.unwrap();
    assert_eq!(cloud.got().len(), 2, "{trial:#?}");
    let trial = compare(&strict, "own");
    bench.engine().run_trial(&trial).await.unwrap();
    assert_eq!(cloud.got().len(), 3);
}

/// A connected AI is told which day it is. In a test on past work that is the
/// day of the example.
#[cfg(unix)]
#[tokio::test]
async fn an_ai_that_a_test_asks_takes_the_day_of_then() {
    use crate::examples::tests::{tried, ASK};
    let bench = Bench::new();
    let cloud = Cloud::saying("Two are late");
    cloud.outside(&bench, "ai", json!({}));
    let asks = |prompt: &str| flow("w", vec![think("first", prompt)]);
    let before = asks("Which are late? {{input.list}}");
    bench.run(&before, "r", "Order 7", json!({})).await;
    let mut example = bench.engine().keep_example("r").unwrap();
    example = bench.db.example(&example.id).unwrap().unwrap();
    (example.at, example.zone) = ("2026-12-01T08:00:00Z".parse().unwrap(), Some(0));
    bench.db.save_example(example).unwrap();
    let trial = tried(&bench, &before, &asks("Late: {{input.list}}"), ASK).await;
    assert_eq!(trial.cases[0].asked, ["first"], "{trial:#?}");
    let asked: Vec<String> = (cloud.got().iter())
        .map(|one| texts(one).remove(0))
        .collect();
    let day = "Today is Tuesday, 1 December 2026.";
    let then: Vec<bool> = asked.iter().map(|text| text.contains(day)).collect();
    assert_eq!(then, [false, true], "{asked:#?}");
}

/// A program that keeps what it gets, writes a file and changes another one.
#[cfg(unix)]
fn program(bench: &Bench, dir: &std::path::Path) {
    use std::os::unix::fs::PermissionsExt;
    let log = dir.join("asked.log");
    let cli = dir.join("claude");
    let answer = json!({"type": "result", "is_error": false, "result": "Wrote to Person 1."});
    let writes = |name: &str, kind: &str| {
        json!({"type": "user", "message": {"role": "user", "content": [
            {"type": "tool_result", "tool_use_id": name, "content": "ok"}]},
            "tool_use_result": {"type": kind}})
    };
    let calls = |name: &str, tool: &str, input: Value| {
        json!({"type": "assistant", "message": {"role": "assistant", "content": [
            {"type": "tool_use", "id": name, "name": tool, "input": input}]}})
    };
    let events = [
        calls(
            "a",
            "Write",
            json!({"file_path": "new.txt", "content": "Dear Person 1"}),
        ),
        writes("a", "create"),
        calls(
            "b",
            "Edit",
            json!({"file_path": "old.txt", "old_string": "x", "new_string": "Person 1"}),
        ),
        writes("b", ""),
        answer,
    ];
    let events: String = events.iter().map(|one| format!("{one}\n")).collect();
    std::fs::write(dir.join("events"), events).unwrap();
    std::fs::write(
        &cli,
        format!(
            "#!/bin/sh\ncat >> '{log}'\nprintf '%s\\n' \"$@\" >> '{log}'\nprintf 'Dear Person 1' > new.txt\nprintf 'Was Person 1' > old.txt\ncat '{events}'\n",
            log = log.display(),
            events = dir.join("events").display()
        ),
    )
    .unwrap();
    std::fs::set_permissions(&cli, std::fs::Permissions::from_mode(0o755)).unwrap();
    let profile = json!({"id": "ai", "name": "Writer", "adapter": "claude", "executable": cli,
        "permissionLevel": "cliSettings"});
    bench
        .db
        .upsert_agent_profile(&serde_json::from_value(profile).unwrap())
        .unwrap();
}

#[cfg(unix)]
#[tokio::test]
async fn a_program_that_opens_files_needs_a_yes_and_is_never_called_protected() {
    let bench = Bench::new();
    let dir = tempfile::tempdir().unwrap();
    program(&bench, dir.path());
    let folder = tempfile::tempdir().unwrap();
    std::fs::write(folder.path().join("old.txt"), "x").unwrap();
    let mut ask = think("first", "{{input.list}}");
    ask["config"]["workingDir"] = json!(folder.path());
    let workflow = hiding("w", vec![ask]);
    bench.db.upsert_workflow(&workflow).unwrap();
    let inputs = HashMap::from([("list".to_string(), MAIL.to_string())]);
    let engine = bench.engine();
    let refused = engine.start_run(&workflow, "no", &inputs).unwrap_err();
    let refused = refused.to_string();
    assert!(refused.contains("opens files by itself"), "{refused}");
    assert!(!dir.path().join("asked.log").exists());

    let yes = with(workflow, json!({"mayLeave": "hide", "openFiles": true}));
    let status = bench.run(&yes, "r", MAIL, json!({})).await;
    assert_eq!(status, RunStatus::Succeeded);
    let asked = std::fs::read_to_string(dir.path().join("asked.log")).unwrap();
    for value in PRIVATE {
        assert!(!asked.contains(value), "{value} in {asked}");
    }
    assert_eq!(
        bench.row("r", "first").stdout.trim(),
        "Wrote to Jan Peeters."
    );
    let read = |name: &str| std::fs::read_to_string(folder.path().join(name)).unwrap();
    // Its own new file is put right. In one that was there it is only told.
    assert_eq!(read("new.txt"), "Dear Jan Peeters");
    assert_eq!(read("old.txt"), "Was Person 1");
    let told = told(&bench, "r", "first");
    assert_eq!(told["opensFiles"], true);
    assert_eq!(told["leftOver"], json!(["in the file old.txt"]));
}

/// The start refuses every step that leaves the computer, by its name.
#[tokio::test]
async fn nothing_leaves_when_the_person_says_so() {
    let bench = Bench::new();
    let cloud = Cloud::saying("never");
    cloud.outside(&bench, "ai", json!({}));
    let app =
        json!({"id": "app", "name": "Notes", "command": "notes-mcp", "args": [], "enabled": true});
    bench
        .db
        .upsert_mcp_server(&serde_json::from_value(app).unwrap())
        .unwrap();
    let web = cloud.base.replace("127.0.0.1", "example.com");
    for (kind, config) in [
        ("agent", json!({"agentProfileId": "ai", "prompt": "x"})),
        ("http", json!({"http": {"method": "get", "url": web}})),
        ("http", json!({"website": {"url": "https://example.com"}})),
        (
            "github",
            json!({"operation": "listPrs", "workingDir": "/tmp"}),
        ),
        ("message", json!({"message": "x"})),
        (
            "message",
            json!({"message": "x", "draft": {"to": "a@example.com"}}),
        ),
        ("mcp", json!({"mcpServerId": "app", "toolName": "t"})),
        (
            "command",
            json!({"executable": "curl", "args": ["https://example.com"]}),
        ),
    ] {
        let mut one = step("s", kind, config);
        one["label"] = json!("Send it");
        let workflow = local("w", vec![one]);
        bench.db.upsert_workflow(&workflow).unwrap();
        for options in [json!({}), json!({"rehearsal": false})] {
            let options = serde_json::from_value(options).unwrap();
            let engine = bench.engine();
            let refused = engine.start_run_with_options(&workflow, "r", &HashMap::new(), &options);
            let refused = refused.unwrap_err().to_string();
            assert!(refused.contains("Send it"), "{kind}: {refused}");
        }
        assert!(bench.db.get_run("r").unwrap().is_none());
    }
    assert!(cloud.got().is_empty());
}

/// The step itself refuses too: what was right at the start can change.
#[tokio::test]
async fn a_step_looks_again_before_it_starts() {
    let bench = Bench::new();
    let cloud = Cloud::saying("Fine.");
    cloud.here(&bench, "ai");
    let workflow = local("w", vec![think("first", "{{input.list}}")]);
    bench.db.upsert_workflow(&workflow).unwrap();
    let inputs = HashMap::from([("list".to_string(), MAIL.to_string())]);
    let engine: Engine = bench.engine();
    engine.start_run(&workflow, "r", &inputs).unwrap();
    // Now the same AI works outside.
    cloud.outside(&bench, "ai", json!({}));
    engine.execute(workflow.clone(), "r".into()).await;
    let row = bench.row("r", "first");
    assert_eq!(row.status, "failed");
    assert!(cloud.got().is_empty());
    let about: Value = serde_json::from_str(&row.structured_json).unwrap();
    assert_eq!(about["privacyRule"], "local-ai-outside");
    assert_eq!(about["notDispatched"], true);
    assert_eq!(bench.db.sent_texts("r", row.id).unwrap(), []);

    // Going on after it is refused as well, and works with an AI here.
    let refused = engine.go_on("r", "r2", false, None, "r2").unwrap_err();
    assert!(
        refused.to_string().contains("outside this computer"),
        "{refused}"
    );
    cloud.here(&bench, "ai");
    let status = crate::sending_tests::go_on(&bench, "r", "r3").await;
    assert_eq!(status, RunStatus::Succeeded);
    assert!(private_mode::of_run(&bench.db, "r3").is_local());
}

#[tokio::test]
async fn an_address_that_a_value_completes_is_checked_when_it_is_known() {
    let bench = Bench::new();
    let (base, served) = crate::plain_steps_tests::serve(&[("200 OK", "{}")]);
    let get = |url: String| {
        step(
            "get",
            "http",
            json!({"http": {"method": "get", "url": url}}),
        )
    };
    let workflow = local("w", vec![get(format!("{base}/{{{{input.list}}}}"))]);
    let status = bench.run(&workflow, "r", "a", json!({})).await;
    assert_eq!(
        status,
        RunStatus::Succeeded,
        "{}",
        bench.row("r", "get").stderr
    );
    assert_eq!(served.join().unwrap().len(), 1);

    // A page here that sends the request on to the internet.
    let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let base = format!("http://{}", listener.local_addr().unwrap());
    std::thread::spawn(move || {
        let (mut stream, _) = listener.accept().unwrap();
        let mut buffer = [0u8; 4096];
        let _ = stream.read(&mut buffer);
        let _ = stream.write_all(
            b"HTTP/1.1 302 Found\r\nLocation: http://example.com/\r\nContent-Length: 0\r\nConnection: close\r\n\r\n",
        );
    });
    let workflow = local("w", vec![get(base)]);
    let status = bench.run(&workflow, "r2", "a", json!({})).await;
    assert_eq!(status, RunStatus::Failed);
    let row = bench.row("r2", "get");
    let why = format!("{} {}", row.stderr, row.error.unwrap_or_default());
    assert!(why.contains("this computer"), "{why}");
}

#[tokio::test]
async fn a_draft_of_a_workflow_hides_and_refuses_like_a_step() {
    let bench = Bench::new();
    let cloud = Cloud::saying("{\"name\": \"For Person 1\"}");
    cloud.outside(&bench, "ai", json!({}));
    let profile = bench.db.get_effective_agent_profile("ai").unwrap().unwrap();
    let hide: Privacy = serde_json::from_value(json!({"mayLeave": "hide"})).unwrap();
    let apart = private_mode::Apart::new(&bench.db, &hide, &profile).unwrap();
    let answer = tokio::task::spawn_blocking(move || {
        let stop = Arc::default();
        let prompt = format!("Make a workflow for this mail.\n{MAIL}");
        crate::generation::run_generator_cli(&apart, &profile, &prompt, None, &stop)
    });
    let answer = answer.await.unwrap().unwrap();
    assert_eq!(answer.trim(), "{\"name\": \"For Jan Peeters\"}");
    cloud.got_nothing_private(1);
}

/// The first AI is on this computer, and the one that checks it is outside. It
/// disagrees with the account, first by itself and then once more.
fn looked_at(privacy: &str) -> Workflow {
    let mut one = think("first", "Answer this mail:\n{{input.list}}");
    one["config"]["secondOpinion"] = json!({"by": ["second"], "whenOpen": "goOn"});
    with(flow("w", vec![one]), json!({ "mayLeave": privacy }))
}

const HIDDEN_OPINION: &str = "```orchevia-opinion\n{\"points\": [{\"point\": 1, \"says\": \"disagrees\", \"words\": \"We pay Person 1 tomorrow\", \"why\": \"Person 1 asks for IBAN 1 before Friday.\", \"quote\": \"please pay IBAN 1 before Friday\", \"instead\": \"We pay Person 1 on Friday\"}]}\n```";

#[tokio::test]
async fn an_ai_that_checks_an_answer_gets_stand_ins_and_its_quotes_are_tested_with_the_real_words()
{
    let bench = Bench::new();
    let home = Cloud::new(|text, number| {
        assert!(text.contains("BE71 0961 2345 6769"), "{text}");
        Reply::Says(match number {
            1 => "We pay Jan Peeters tomorrow, on BE71 0961 2345 6769.".into(),
            _ => "```orchevia-reply\n{\"points\": [{\"point\": 1, \"does\": \"defends\", \"why\": \"Tomorrow is before Friday.\", \"quote\": \"please pay BE71 0961 2345 6769 before Friday\"}]}\n```".into(),
        })
    });
    home.here(&bench, "ai");
    let cloud = Cloud::saying(HIDDEN_OPINION);
    cloud.outside(&bench, "second", json!({}));
    let status = bench.run(&looked_at("hide"), "r", MAIL, json!({})).await;
    assert_eq!(status, RunStatus::Succeeded);
    // The answer, and then the defence of the first AI too.
    cloud.got_nothing_private(2);
    assert_eq!(cloud.got().len(), 2);
    assert!(cloud.questions()[1].contains("Tomorrow is before Friday."));

    let about: Value = serde_json::from_str(&bench.row("r", "first").structured_json).unwrap();
    let point = &about["secondOpinion"]["points"][0];
    assert_eq!(point["end"], "open", "{about}");
    assert_eq!(point["words"], "We pay Jan Peeters tomorrow");
    assert_eq!(
        point["quote"],
        "please pay BE71 0961 2345 6769 before Friday"
    );
    assert_eq!(point["reply"]["from"], "list");
    assert_eq!(about["secondOpinion"]["by"][0]["state"], "checked");
    // What went out is kept for each question by itself.
    let rows = bench.db.list_node_results("r").unwrap();
    let sent = rows.iter().filter(|row| row.status == "checked");
    let mut outside = 0;
    for row in sent {
        let about: Value = serde_json::from_str(&row.structured_json).unwrap();
        if about["secondOpinion"]["by"] != "second" {
            continue;
        }
        outside += 1;
        assert_eq!(about[private_mode::TOLD]["here"], false);
        assert_eq!(about[private_mode::TOLD]["hidden"]["iban"], 1);
        for text in bench.db.sent_texts("r", row.id).unwrap() {
            for value in PRIVATE {
                assert!(!text.text.contains(value), "{value} in {}", text.text);
            }
        }
    }
    assert_eq!(outside, 2);
}

#[tokio::test]
async fn an_ai_outside_cannot_check_an_answer_that_stays_here() {
    let bench = Bench::new();
    let home = Cloud::saying("We pay tomorrow.");
    home.here(&bench, "ai");
    let cloud = Cloud::saying("never");
    cloud.outside(&bench, "second", json!({}));
    let workflow = looked_at("local");
    bench.db.upsert_workflow(&workflow).unwrap();
    let inputs = HashMap::from([("list".to_string(), MAIL.to_string())]);
    let refused = bench.engine().start_run(&workflow, "no", &inputs);
    let refused = refused.unwrap_err().to_string();
    assert!(refused.contains("which checks the answer"), "{refused}");
    let found = checked(&bench, &workflow, MAIL);
    assert_eq!(codes(&found), ["local-ai-outside", "private-choice"]);

    // One on this computer may.
    home.here(&bench, "second");
    assert_eq!(codes(&checked(&bench, &workflow, MAIL)), ["private-choice"]);
    let status = bench.run(&workflow, "r", MAIL, json!({})).await;
    assert_eq!(status, RunStatus::Succeeded);
    assert!(home.got().len() == 2 && cloud.got().is_empty());
}

fn checked(bench: &Bench, workflow: &Workflow, list: &str) -> Vec<Value> {
    use crate::preflight::{check, Depth, StartedBy};
    let inputs = HashMap::from([("list".to_string(), list.to_string())]);
    let report = check(
        &bench.db,
        workflow,
        StartedBy::Person(&inputs),
        Depth::Quiet,
    );
    let all = json!(report)["findings"].as_array().cloned().unwrap();
    all.into_iter()
        .filter(|one| one["kind"] == "privacy")
        .collect()
}

fn codes(findings: &[Value]) -> Vec<&str> {
    let codes = findings.iter().filter_map(|one| one["code"].as_str());
    codes.collect()
}

#[tokio::test]
async fn the_text_can_be_seen_before_a_run_and_is_the_one_that_a_run_sends() {
    let bench = Bench::new();
    let cloud = Cloud::saying("Dear Person 1");
    cloud.outside(&bench, "ai", json!({}));
    let mut last = think("second", "Check: {{node.first.output}}");
    last["config"]["contextRefs"] = json!(["first"]);
    let workflow = hiding("w", vec![think("first", "Read: {{input.list}}"), last]);
    let given = |list: &str| HashMap::from([("list".to_string(), list.to_string())]);
    let look = |node: &str, list: &str| {
        crate::engine::preview(&bench.db, &workflow, node, &given(list), true).unwrap()
    };
    let (before, hidden) = look("first", MAIL);
    assert!(!before.to.here && !before.last_run && before.refused.is_none());
    for value in PRIVATE {
        assert!(!before.text.contains(value), "{value} in {}", before.text);
    }
    // The name, and the first name below the letter.
    assert_eq!(before.hidden[&crate::private_text::Kind::Person], 2);
    assert!(hidden.iter().any(|one| one.label == "Person 1"
        && one
            .value
            .as_deref()
            .is_some_and(|value| value.contains("Jan"))));
    // Nobody was asked, and nothing was saved.
    assert!(cloud.got().is_empty());
    let (second, _) = look("second", MAIL);
    assert!(
        second.text.contains("Only a real run knows the answer"),
        "{}",
        second.text
    );

    bench.run(&workflow, "r", MAIL, json!({})).await;
    assert_eq!(cloud.questions()[0], before.text);
    let (second, _) = look("second", "");
    assert!(second.last_run);
    assert!(
        second.text.contains("Check: Dear Person 1"),
        "{}",
        second.text
    );
    let row = bench.row("r", "first");
    let shown = bench.db.hidden_in("r", row.id).unwrap();
    assert!(shown.iter().any(|one| one.label == "Person 1"));

    let strict = with(workflow.clone(), json!({"mayLeave": "local"}));
    let inputs = given(MAIL);
    let (refused, hidden) =
        crate::engine::preview(&bench.db, &strict, "first", &inputs, true).unwrap();
    assert_eq!(refused.text, "");
    assert!(hidden.is_empty());
    assert!(refused.refused.unwrap().contains("outside this computer"));
}

#[tokio::test]
async fn hiding_is_offered_before_the_first_run_and_not_again_after_the_second() {
    let bench = Bench::new();
    let cloud = Cloud::saying("Fine.");
    cloud.outside(&bench, "ai", json!({}));
    let workflow = flow("w", vec![think("first", "{{input.list}}")]);
    let found = checked(&bench, &workflow, MAIL);
    assert_eq!(codes(&found), ["private-offer"]);
    assert_eq!(found[0]["severity"], "fine");
    assert_eq!(
        found[0]["problem"],
        "Bank accounts (IBAN) go to Ollama as they are."
    );
    // One name is in every mail.
    assert!(checked(&bench, &workflow, "From: Jan Peeters\nHello").is_empty());

    // Seen before the run: it is not said again.
    bench.run(&workflow, "r1", MAIL, json!({})).await;
    assert!(checked(&bench, &workflow, MAIL).is_empty());
    // Nobody could see it before: said once after the run.
    let found = checked(&bench, &workflow, "Hello");
    assert_eq!(codes(&found), ["private-offer"]);
    assert!(found[0]["problem"]
        .as_str()
        .unwrap()
        .contains("in the last run"));
    bench.run(&workflow, "r2", MAIL, json!({})).await;
    assert!(checked(&bench, &workflow, "Hello").is_empty());

    // Somebody who chose is not asked.
    let chosen = with(
        flow("x", vec![think("first", "{{input.list}}")]),
        json!({"mayLeave": "everything"}),
    );
    assert!(checked(&bench, &chosen, MAIL).is_empty());
}

#[tokio::test]
async fn the_check_before_running_tells_the_choice_and_what_does_not_fit() {
    let bench = Bench::new();
    let cloud = Cloud::saying("Fine.");
    cloud.outside(&bench, "ai", json!({}));
    let steps = || {
        vec![
            think("first", "{{input.list}}"),
            step("post", "message", json!({"message": "Done"})),
        ]
    };
    let found = checked(&bench, &hiding("a", steps()), MAIL);
    assert_eq!(codes(&found), ["private-choice"]);
    let found = checked(&bench, &local("b", steps()), MAIL);
    assert_eq!(
        codes(&found),
        ["local-ai-outside", "local-step-outside", "private-choice"]
    );
    assert_eq!(found[0]["severity"], "stops");
    assert_eq!(found[0]["nodeId"], "first");
    assert_eq!(found[1]["nodeId"], "post");
}

#[test]
fn alerts_of_a_strict_run_stay_on_this_computer() {
    let bench = Bench::new();
    for (id, workflow, may) in [
        ("a", local("a", vec![]), false),
        ("b", hiding("b", vec![]), true),
        ("c", flow("c", vec![]), true),
    ] {
        bench.db.upsert_workflow(&workflow).unwrap();
        bench.db.create_run(id, id, &HashMap::new()).unwrap();
        assert_eq!(crate::notify::may_leave(&bench.db, Some(id)), may, "{id}");
    }
    assert!(crate::notify::may_leave(&bench.db, None));
}
