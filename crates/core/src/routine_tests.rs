//! A workflow goes to another computer: what goes along, what never does, and
//! that the other computer believes nothing and does nothing by itself.

use super::pack::{self, Wish};
use super::private::{self, Decision, Known};
use super::*;
use crate::examples::{Allowed, Example, Verdict};
use crate::plain_steps_tests::{flow, serve, step, Bench};
use crate::redact::Kind;
use serde_json::json;

/// What the author's computer knows about its person.
fn known() -> Known {
    vec![
        (Kind::Person, "Josefien".into()),
        (Kind::Host, "josefien-laptop".into()),
    ]
}

fn home() -> String {
    let home = crate::workspace::home_dir().unwrap();
    crate::paths::with_slashes(&home)
}

/// An example that somebody typed, with the results that are right.
fn typed(workflow: &Workflow, inputs: Value, expected: Value) -> Example {
    serde_json::from_value(json!({
        "id": "", "workflowId": workflow.id, "name": "Noor", "inputs": inputs,
        "at": "2026-12-24T23:30:00Z", "zone": 780, "expected": expected, "invented": true,
    }))
    .unwrap()
}

fn wish(examples: &[&str]) -> Wish {
    Wish {
        examples: examples.iter().map(ToString::to_string).collect(),
        description: "Writes a welcome.".into(),
        ..Wish::default()
    }
}

/// Makes the file with one answer for everything that was found.
async fn made(bench: &Bench, workflow: &Workflow, mut wish: Wish, keep: bool) -> pack::Made {
    let engine = bench.engine();
    let first = pack::make_with(&engine, workflow, &wish, &known()).await;
    let first = first.unwrap();
    wish.decisions = (first.finds.iter())
        .map(|find| Decision {
            value: find.value.clone(),
            keep,
        })
        .collect();
    pack::make_with(&engine, workflow, &wish, &known())
        .await
        .unwrap()
}

/// A workflow without an AI: a list, a choice, a file and a message.
fn letters() -> Workflow {
    let mut workflow = flow(
        "letters",
        vec![
            step(
                "pick",
                "data",
                json!({"data": {"source": "{{input.guests}}", "read": "lines", "changes": [
                    {"op": "text", "template": "Dear {{item}},"}
                ]}}),
            ),
            step(
                "save",
                "file",
                json!({"file": {"action": "save", "path": "~/Letters/{{run.date}} {{input.title}}.md", "text": "{{node.pick.output}}"}}),
            ),
            step(
                "tell",
                "message",
                json!({"subject": "Letters", "message": "{{node.pick.output}}\nSaved.", "sendTo": "inbox"}),
            ),
        ],
    );
    workflow.name = "Letters für Gäste".into();
    workflow.inputs = serde_json::from_value(json!([
        {"name": "guests", "label": "Guests", "multiline": true, "required": true},
        {"name": "title", "label": "Title", "required": true},
    ]))
    .unwrap();
    workflow
}

fn letters_of(workflow: &Workflow) -> Example {
    let text = "Dear نور,\nDear 東京太郎,\nDear Zoë,";
    typed(
        workflow,
        json!({"guests": "نور\r\n東京太郎\r\nZoë", "title": "Été"}),
        json!({
            "text": format!("{text}\nSaved."),
            "actions": [
                {"nodeId": "save", "step": "save", "text": text,
                 "what": format!("Save the file {}/Letters/2026-12-25 Été.md", home())},
                {"nodeId": "tell", "step": "tell", "text": format!("{text}\nSaved."),
                 "what": "Send “Letters” to your Inbox"},
            ],
        }),
    )
}

async fn letters_file(bench: &Bench) -> String {
    let workflow = letters();
    bench.db.upsert_workflow(&workflow).unwrap();
    let example = bench.db.save_example(letters_of(&workflow)).unwrap();
    let made = made(bench, &workflow, wish(&[&example.id]), true).await;
    let proof = made.proof.unwrap();
    assert_eq!(proof.count.same, 1, "{:#?}", proof.cases);
    made.file.unwrap()
}

#[tokio::test]
async fn a_file_says_how_it_was_tested_and_gives_the_same_when_it_is_opened() {
    let bench = Bench::new();
    let file = letters_file(&bench).await;
    let opened = open(&file).unwrap();
    assert_eq!(opened.workflow.id, FILE_ID);
    assert_eq!(opened.differences, []);
    assert_eq!(opened.unfit, []);
    let tests = opened.routine.tests.clone().unwrap();
    assert_eq!((tests.count.examples, tests.count.same), (1, 1));
    assert_eq!(tests.system, System::here());
    let how: Vec<_> = tests
        .steps
        .iter()
        .map(|one| (one.step.as_str(), one.how))
        .collect();
    assert_eq!(
        how,
        [
            ("pick", How::Worked),
            ("save", How::Held),
            ("tell", How::Held)
        ]
    );
    let sample = &opened.routine.examples[0];
    // The day where the author was, not the one in UTC.
    assert_eq!(sample.day, "2026-12-25");
    assert_eq!(
        sample.expected.actions[0].what,
        "Save the file ~/Letters/2026-12-25 Été.md"
    );
    assert!(!file.contains(&home()), "{file}");
    let proof = proof::go(&opened.workflow, &opened.routine).await.unwrap();
    assert_eq!(proof.count.same, 1, "{:#?}", proof.cases);
    // Nothing was written, and the person has no run of it.
    assert!(!std::path::Path::new(&home()).join("Letters").exists());
    assert_eq!(bench.db.list_runs(50).unwrap().len(), 0);
}

/// An example of a Dutch app is in Dutch on a computer with an English app too.
#[tokio::test]
async fn the_language_of_the_results_goes_along() {
    let bench = Bench::new();
    let setting = crate::language::SETTING;
    bench.db.set_setting(setting, "nl").unwrap();
    let mut workflow = letters();
    workflow.defaults = Some(crate::answer_language::automatic());
    workflow.nodes[1].config.data = serde_json::from_value(
        json!({"source": "{{input.guests}}", "read": "lines", "changes": [
            {"op": "text", "template": "{{item}}", "local": ["item"]}
        ]}),
    )
    .unwrap();
    bench.db.upsert_workflow(&workflow).unwrap();
    let text = "12 maart 2026\n1.234,50";
    let mut example = typed(
        &workflow,
        json!({"guests": "2026-03-12\n1234.50", "title": "A"}),
        json!({
            "text": format!("{text}\nSaved."),
            "actions": [
                {"nodeId": "save", "step": "save", "text": text,
                 "what": format!("Save the file {}/Letters/2026-12-25 A.md", home())},
                {"nodeId": "tell", "step": "tell", "text": format!("{text}\nSaved."),
                 "what": "Send “Letters” to your Inbox"},
            ],
        }),
    );
    example.language = Some("nl".into());
    let example = bench.db.save_example(example).unwrap();
    let made = made(&bench, &workflow, wish(&[&example.id]), true).await;
    let opened = open(&made.file.unwrap()).unwrap();
    let defaults = opened.workflow.defaults.as_ref().unwrap();
    assert_eq!(defaults.language.as_deref(), Some("automatic"));
    assert_eq!(opened.routine.examples[0].language.as_deref(), Some("nl"));
    let proof = proof::go(&opened.workflow, &opened.routine).await.unwrap();
    assert_eq!(proof.count.same, 1, "{:#?}", proof.cases);
    // Without the language it would be another text.
    let mut english = opened.routine.clone();
    english.examples[0].language = None;
    let proof = proof::go(&opened.workflow, &english).await.unwrap();
    assert_eq!(proof.count.different, 1, "{:#?}", proof.cases);
}

/// Another way to write the same file: Windows line ends, and a mark in front.
#[tokio::test]
async fn line_ends_and_a_mark_in_front_change_nothing() {
    let bench = Bench::new();
    let file = letters_file(&bench).await;
    let mut value: Value = serde_json::from_str(&file).unwrap();
    let guests = &mut value["routine"]["examples"][0]["inputs"]["guests"];
    *guests = json!(guests.as_str().unwrap().replace('\n', "\r\n"));
    let expected = &mut value["routine"]["examples"][0]["expected"]["actions"][0]["text"];
    *expected = json!(expected.as_str().unwrap().replace('\n', "\r\n"));
    let text = serde_json::to_string_pretty(&value).unwrap();
    let text = format!("\u{feff}{}", text.replace('\n', "\r\n"));
    let opened = open(&text).unwrap();
    let proof = proof::go(&opened.workflow, &opened.routine).await.unwrap();
    assert_eq!(proof.count.same, 1, "{:#?}", proof.cases);
}

#[tokio::test]
async fn another_result_is_told_and_never_counts_as_the_same() {
    let bench = Bench::new();
    let file = letters_file(&bench).await;
    let file = file.replace("Dear {{item}},", "Hello {{item}},");
    let opened = open(&file).unwrap();
    // The file still says that all went well.
    assert_eq!(opened.routine.tests.as_ref().unwrap().count.same, 1);
    let proof = proof::go(&opened.workflow, &opened.routine).await.unwrap();
    assert_eq!((proof.count.same, proof.count.different), (0, 1));
    assert!(!proof.cases[0].changes.is_empty());
}

/// The answer in the file is the one that its author expects, and a rule of the
/// workflow says no to it.
#[cfg(unix)]
#[tokio::test]
async fn an_answer_that_breaks_a_check_is_never_the_same() {
    let bench = Bench::new();
    let ai = crate::examples::tests::Ai::new(&bench);
    let write = json!({"agentProfileId": "writer", "prompt": "Write to {{input.guest}}."});
    let tell = json!({"subject": "Bill", "message": "{{node.write.output}}", "sendTo": "inbox"});
    let mut workflow = flow(
        "bill",
        vec![step("write", "agent", write), step("tell", "message", tell)],
    );
    workflow.inputs = serde_json::from_value(json!([{"name": "guest", "required": true}])).unwrap();
    bench.db.upsert_workflow(&workflow).unwrap();
    let inputs = std::collections::HashMap::from([("guest".to_string(), "Noor".to_string())]);
    let engine = bench.engine();
    engine.start_run(&workflow, "real", &inputs).unwrap();
    engine.execute(workflow.clone(), "real".into()).await;
    let mut example = engine.keep_example("real").unwrap();
    assert_eq!(example.stored, ["write"]);
    example.invented = true;
    let example = bench.db.save_example(example).unwrap();
    // The rule came later.
    let rule = "Name the invoice.";
    let checks = json!([{"says": rule, "test": {"kind": "with", "words": ["Invoice"]}}]);
    workflow.nodes[1].config.checks = serde_json::from_value(checks).unwrap();
    bench.db.upsert_workflow(&workflow).unwrap();
    let made = made(&bench, &workflow, wish(&[&example.id]), true).await;
    let here = made.proof.unwrap();
    assert_eq!(here.count.same, 0, "{:#?}", here.cases);
    assert_eq!(here.cases[0].broken, [rule]);
    let opened = open(&made.file.unwrap()).unwrap();
    let there = proof::go(&opened.workflow, &opened.routine).await.unwrap();
    assert_eq!((there.count.same, there.count.broken), (0, 1));
    assert_eq!(there.cases[0].broken, [rule]);
    assert_eq!(ai.calls(), 1);
}

/// Runs in a second process with another home folder, time zone and language.
/// [`a_second_computer_gets_the_same_results`] starts it.
#[tokio::test]
#[ignore = "another test starts it with a file"]
async fn on_the_second_computer() {
    let Ok(path) = std::env::var("ORCHEVIA_TEST_ROUTINE") else {
        return;
    };
    let file = std::fs::read_to_string(path).unwrap();
    let opened = open(&file).unwrap();
    let proof = proof::go(&opened.workflow, &opened.routine).await.unwrap();
    assert_eq!(proof.count.same, proof.count.examples, "{proof:#?}");
    assert_eq!(proof.count, opened.routine.tests.as_ref().unwrap().count);

    let folder = tempfile::tempdir().unwrap();
    let db = SqliteDb::open(&folder.path().join("orchevia.db")).unwrap();
    let bench = Bench {
        db: std::sync::Arc::new(db),
        cancel: crate::engine::CancellationRegistry::default(),
    };
    let engine = bench.engine();
    let stored = arrive::add(&engine, &file).await.unwrap();
    let kept = bench.db.examples_of(&stored.id).unwrap();
    assert_eq!(kept.len(), opened.routine.examples.len());
    assert!(kept.iter().all(|one| one.invented && one.run_id.is_none()));
    // The usual test of a change finds the answers again, for free.
    let now = &stored.definition;
    let trial = engine
        .new_trial(None, now, &[], Allowed::default(), None)
        .unwrap();
    let trial = engine.run_trial(&trial).await.unwrap();
    for case in &trial.cases {
        assert_eq!(case.verdict, Some(Verdict::Same), "{case:#?}");
    }
    let asks_ai = |node: &&crate::workflow::Node| node.kind == NodeKind::Agent;
    if now.nodes.iter().any(|node| asks_ai(&node)) {
        // Another AI is another question: nobody claims to know its answer.
        let profile = json!({"id": "mine", "name": "Mine", "adapter": "codex"});
        let profile = serde_json::from_value(profile).unwrap();
        bench.db.upsert_agent_profile(&profile).unwrap();
        let mut chosen = now.clone();
        for node in chosen.nodes.iter_mut() {
            if node.kind == NodeKind::Agent {
                node.config.agent_profile_id = Some("mine".into());
            }
        }
        let trial = engine
            .new_trial(None, &chosen, &[], Allowed::default(), None)
            .unwrap();
        let trial = engine.run_trial(&trial).await.unwrap();
        assert_eq!(trial.cases[0].verdict, Some(Verdict::Untested));
        // The examples of the file itself still work.
        let again = bench.db.routine_file(&stored.id).unwrap().unwrap();
        let again = open(&again).unwrap();
        let proof = proof::go(&again.workflow, &again.routine).await.unwrap();
        assert_eq!(proof.count.same, proof.count.examples);
    }
}

fn second_computer(file: &str, zone: &str) {
    let folder = tempfile::tempdir().unwrap();
    let path = folder.path().join("routine.orchevia.json");
    std::fs::write(&path, file).unwrap();
    let done = std::process::Command::new(std::env::current_exe().unwrap())
        .args(["--exact", "--ignored", "--nocapture"])
        .arg("routine::tests::on_the_second_computer")
        .env("ORCHEVIA_TEST_ROUTINE", &path)
        .env("HOME", folder.path().join("home of Zoë"))
        .env("USERPROFILE", folder.path().join("home of Zoë"))
        .env("USER", "zoe")
        .env("TZ", zone)
        .env("LANG", "de_DE.UTF-8")
        .env("LC_ALL", "de_DE.UTF-8")
        .output()
        .unwrap();
    let told = String::from_utf8_lossy(&done.stdout);
    let wrong = String::from_utf8_lossy(&done.stderr);
    assert!(done.status.success(), "{zone}: {told}{wrong}");
    // A test that nobody found would look like one that went well.
    assert!(told.contains("1 passed"), "{zone}: {told}");
}

#[tokio::test]
async fn a_second_computer_gets_the_same_results() {
    let bench = Bench::new();
    let file = letters_file(&bench).await;
    // The first and the last place where a day begins.
    for zone in ["Pacific/Kiritimati", "Etc/GMT+12", "Asia/Kolkata"] {
        second_computer(&file, zone);
    }
}

/// A real run of the author with an AI, a file and a service.
#[cfg(unix)]
#[tokio::test]
async fn a_run_with_an_ai_becomes_an_example_that_travels() {
    use crate::examples::tests::Ai;
    use crate::notify::{Delivered, Receipt, Received, PRETEND};
    let bench = Bench::new();
    let ai = Ai::new(&bench);
    let service = "team-of-josefien";
    PRETEND.lock().unwrap().push((
        service.into(),
        Box::new(|_| Delivered {
            to: vec!["Hotel Josefien".into()],
            receipts: vec![Receipt {
                to: "team-of-josefien".into(),
                result: Received::Yes,
            }],
            ..Delivered::default()
        }),
    ));
    let list = json!([{"id": service, "kind": "slack", "name": "Hotel Josefien", "enabled": true, "target": "slack"}]);
    bench
        .db
        .set_setting(crate::notify::SERVICES_SETTING, &list.to_string())
        .unwrap();
    let rules = std::path::Path::new(&home()).join("Hotel Josefien");
    std::fs::create_dir_all(&rules).unwrap();
    std::fs::write(rules.join("rules.txt"), "Check-in is at 15:00.").unwrap();
    let mut workflow = flow(
        "welcome",
        vec![
            step(
                "rules",
                "file",
                json!({"file": {"action": "read", "path": "~/Hotel Josefien/rules.txt"}}),
            ),
            step(
                "write",
                "agent",
                json!({"agentProfileId": "writer", "prompt": "{{input.guest}} on {{run.date}}: {{node.rules.output}}"}),
            ),
            step(
                "tell",
                "message",
                json!({"subject": "Welcome", "message": "{{node.write.output}}", "sendTo": service}),
            ),
        ],
    );
    workflow.inputs = serde_json::from_value(json!([{"name": "guest", "required": true}])).unwrap();
    bench.db.upsert_workflow(&workflow).unwrap();
    let inputs = std::collections::HashMap::from([("guest".to_string(), "Noor".to_string())]);
    let engine = bench.engine();
    engine.start_run(&workflow, "real-run-7", &inputs).unwrap();
    engine.execute(workflow.clone(), "real-run-7".into()).await;
    let mut example = engine.keep_example("real-run-7").unwrap();
    assert_eq!(example.expected.problem, "", "{example:#?}");

    // It comes from a real run, so it does not go before the person says so.
    let refused = pack::make_with(&engine, &workflow, &wish(&[&example.id]), &known()).await;
    let refused = refused.unwrap_err();
    assert!(refused.contains("not marked as made up"), "{refused}");
    example.invented = true;
    let example = bench.db.save_example(example).unwrap();
    let made = made(&bench, &workflow, wish(&[&example.id]), false).await;
    let proof = made.proof.as_ref().unwrap();
    assert_eq!(proof.count.same, 1, "{:#?}", proof.cases);
    let opened = made.opened.as_ref().unwrap();
    let how: Vec<_> = proof.steps.iter().map(|one| one.how).collect();
    assert_eq!(how, [How::Saved, How::Saved, How::Held]);
    let act = &opened.routine.examples[0].expected.actions[0];
    assert_eq!(act.what, "Send “Welcome” to Slack");
    let file = made.file.unwrap();
    for own in [
        "Josefien",
        service,
        "real-run-7",
        "writer",
        "Writer",
        "total_cost_usd",
        "reported_cost",
        &example.id,
        &home(),
    ] {
        assert!(!file.contains(own), "{own} in {file}");
    }
    let calls = ai.calls();
    second_computer(&file, "Pacific/Kiritimati");
    assert_eq!(ai.calls(), calls);
}

/// A workflow with something private in every setting that has a text.
fn full(mark: &str) -> Workflow {
    let mut workflow = flow(
        "full",
        vec![
            step(
                "ask",
                "agent",
                json!({"agentRole": "writer", "prompt": mark, "workingDir": mark, "requiredTools": [mark], "sessionGroup": mark, "language": "nl", "checks": [
                    {"says": mark, "test": {"kind": "without", "words": [mark]}, "unless": [mark]},
                    {"says": mark, "test": {"kind": "told"}},
                ], "secondOpinion": {"by": [mark]}}),
            ),
            step(
                "shop",
                "http",
                json!({"appAction": {"app": "odoo", "action": "add-customer", "account": mark, "fields": {"name": mark, "email": mark}}}),
            ),
            step(
                "letter",
                "http",
                json!({"http": {"url": "https://shop.test/in", "method": "post", "invoice": mark, "body": {"type": "text", "text": "{{invoice.xml}}"}}}),
            ),
            step(
                "bills",
                "file",
                json!({"file": {"action": "invoice", "path": mark, "invoice": {"earlier": mark}}}),
            ),
            step(
                "web",
                "http",
                json!({"http": {
                    "url": mark, "method": "post",
                    "query": [{"name": "q", "value": mark}],
                    "headers": [{"name": "X-Note", "value": mark}],
                    "body": {"type": "json", "text": mark},
                    "auth": {"type": "bearer", "key": mark},
                }}),
            ),
            step(
                "site",
                "http",
                json!({"website": {"exportId": "x", "name": mark}}),
            ),
            step(
                "list",
                "data",
                json!({"data": {"source": mark, "changes": [
                    {"op": "text", "template": mark, "empty": mark, "local": [mark]},
                    {"op": "check", "about": mark, "sources": [{"name": mark, "text": mark}]},
                ]}}),
            ),
            step(
                "say",
                "message",
                json!({"subject": mark, "message": mark, "sendTo": "inbox"}),
            ),
            step(
                "reply",
                "message",
                json!({"message": mark, "draft": {"account": "{{input.a}}", "replyTo": mark}}),
            ),
            step(
                "file",
                "file",
                json!({"file": {"action": "save", "path": mark, "text": mark}}),
            ),
            step(
                "run",
                "command",
                json!({"executable": mark, "args": [mark], "scriptFile": mark, "workingDir": mark}),
            ),
            step(
                "app",
                "mcp",
                json!({"mcpServerId": mark, "mcpTool": mark, "mcpArgs": {"text": mark}}),
            ),
            step(
                "ticket",
                "ticket",
                json!({"mcpServerId": mark, "ticketKey": mark}),
            ),
            step(
                "git",
                "git",
                json!({"gitOp": {"op": "commit", "message": mark}, "workingDir": mark}),
            ),
            step(
                "hub",
                "github",
                json!({"githubOp": {"op": "createPr", "title": mark, "body": mark, "base": mark, "head": mark}}),
            ),
            step(
                "way",
                "condition",
                json!({"condition": {"logic": "and", "clauses": [{"left": "node.ask.output", "op": "contains", "right": mark}]}}),
            ),
            step("yes", "approval", json!({"message": mark})),
            step("open", "command", json!({"unfinished": mark})),
        ],
    );
    workflow.name = mark.into();
    workflow.inputs = serde_json::from_value(json!([
        {"name": "a", "label": mark, "default": mark, "description": mark, "options": [mark]}
    ]))
    .unwrap();
    workflow.defaults =
        serde_json::from_value(json!({"repoDir": mark, "branch": mark, "language": "automatic"}))
            .unwrap();
    for node in &mut workflow.nodes {
        node.label = Some(mark.into());
    }
    workflow.edges[0].label = Some(mark.into());
    workflow
}

fn empty_routine() -> Routine {
    serde_json::from_value(json!({"version": 1})).unwrap()
}

/// Every text of a value.
fn texts(value: &Value, into: &mut Vec<String>) {
    match value {
        Value::String(text) => into.push(text.clone()),
        Value::Array(all) => all.iter().for_each(|one| texts(one, into)),
        Value::Object(all) => all.values().for_each(|one| texts(one, into)),
        _ => {}
    }
}

#[test]
fn every_setting_is_searched() {
    let mark = "noor.haddad@hotel-haddad.be";
    let workflow = full(mark);
    let mut routine = empty_routine();
    routine.examples = serde_json::from_value(json!([{
        "name": mark, "day": "2026-12-24", "inputs": {"a": mark},
        "answers": [{"step": "ask", "text": mark, "more": {"facts": {"report": {"claims": [mark]}}}}],
        "expected": {"text": mark, "actions": [{"nodeId": "say", "step": mark, "what": mark, "text": mark}]},
    }]))
    .unwrap();
    let found = private::search(&workflow, &routine, &Known::new());
    let find = found.iter().find(|find| find.value == mark).unwrap();
    assert!(!find.made_up && !find.blocks);
    let mut all = Vec::new();
    texts(&serde_json::to_value(&workflow).unwrap(), &mut all);
    assert!(all.iter().filter(|text| *text == mark).count() > 50);
    let decisions = [Decision {
        value: mark.into(),
        keep: false,
    }];
    let (workflow, routine) = private::replaced(&workflow, &routine, &found, &decisions).unwrap();
    let written = pack::written(&workflow, &routine).unwrap();
    assert!(!written.contains("hotel-haddad"), "{written}");
    assert_eq!(private::undecided(&found, &decisions).count(), 0);
}

#[test]
fn a_key_in_any_setting_stops_the_file_and_is_never_shown() {
    let token = format!("ghp_{}", "a1B2".repeat(9));
    let workflow = full(&format!("Use {token} for it"));
    let found = private::search(&workflow, &empty_routine(), &Known::new());
    let find = found.iter().find(|find| find.blocks).unwrap();
    assert_eq!((find.kind, find.value.as_str()), (Kind::Secret, "ghp_…"));
    // It says each place where it is.
    let steps = workflow.nodes.len() - 2;
    assert!(find.places.len() > steps, "{:#?}", find.places);
    assert!(!format!("{found:?}").contains(&token));
    let all = [Decision {
        value: "ghp_…".into(),
        keep: true,
    }];
    assert!(private::undecided(&found, &all).count() > 0);
}

#[test]
fn a_key_is_known_by_the_name_beside_it() {
    let blocked = |steps: Vec<Value>, inputs: Value| {
        let mut workflow = flow("w", steps);
        workflow.inputs = serde_json::from_value(inputs).unwrap();
        let found = private::search(&workflow, &empty_routine(), &Known::new());
        found.iter().filter(|find| find.blocks).count()
    };
    let web = |http: Value| vec![step("a", "http", json!({ "http": http }))];
    let none = json!([]);
    for steps in [
        web(
            json!({"url": "https://shop.test", "headers": [{"name": "X-Api-Key", "value": "blauw77"}]}),
        ),
        web(json!({"url": "https://shop.test", "query": [{"name": "token", "value": "blauw77"}]})),
        web(json!({"url": "https://hooks.shop.test/T0/B0"})),
        web(json!({"url": "https://ana:blauw77@shop.test/"})),
        vec![step(
            "a",
            "command",
            json!({"executable": "curl", "args": ["--token", "blauw77"]}),
        )],
        vec![step(
            "a",
            "command",
            json!({"executable": "curl", "args": ["--password=blauw77"]}),
        )],
        vec![step(
            "a",
            "mcp",
            json!({"mcpServerId": "x", "mcpTool": "y", "mcpArgs": {"api_key": "blauw77"}}),
        )],
    ] {
        assert_eq!(blocked(steps.clone(), none.clone()), 1, "{steps:?}");
    }
    let asks = json!([{"name": "password", "default": "blauw77"}]);
    assert_eq!(blocked(Vec::new(), asks), 1);
    // A value that the run fills in and the name of a saved key are no key.
    let fine = web(json!({
        "url": "https://shop.test", "auth": {"type": "bearer", "key": "Shop"},
        "headers": [{"name": "X-Api-Key", "value": "{{input.key}}"}],
    }));
    assert_eq!(blocked(fine, none), 0);
}

#[test]
fn a_word_of_an_earlier_file_is_not_private_and_not_given_twice() {
    let save = |id: &str, path: &str| {
        let file = json!({"action": "save", "path": path, "text": "Hello"});
        step(id, "file", json!({ "file": file }))
    };
    let steps = vec![
        save("a", "~/Orders/{{run.date}}.md"),
        save("b", "~/Folder-1/{{run.date}}.md"),
        save("c", "~/Letters/{{run.date}}.md"),
    ];
    let found = private::search(&flow("w", steps), &empty_routine(), &Known::new());
    let words: Vec<(&str, &str)> = (found.iter())
        .map(|find| (find.value.as_str(), find.word.as_str()))
        .collect();
    assert_eq!(
        words,
        [("~/Orders", "~/Folder-2"), ("~/Letters", "~/Folder-3")]
    );
}

#[tokio::test]
async fn nothing_of_the_author_leaves_with_the_file() {
    let bench = Bench::new();
    let db = &bench.db;
    let own = |kind: &str| format!("own-{kind}-of-josefien");
    let profile = json!({"id": own("ai"), "name": "Josefiens Claude", "adapter": "claude", "role": "analyst"});
    db.upsert_agent_profile(&serde_json::from_value(profile).unwrap())
        .unwrap();
    let app = json!({"id": own("app"), "name": "Notion", "command": "npx", "args": ["--workspace", "Haddad"]});
    db.upsert_mcp_server(&serde_json::from_value(app).unwrap())
        .unwrap();
    let list =
        json!([{"id": own("service"), "kind": "teams", "name": "Haddad family", "enabled": true}]);
    db.set_setting(crate::notify::SERVICES_SETTING, &list.to_string())
        .unwrap();
    let mut workflow = flow(
        &own("workflow"),
        vec![
            step(
                "ask",
                "agent",
                json!({"agentProfileId": own("ai"), "prompt": "Greet Josefien, or call +32 475 12 34 56", "workingDir": format!("{}/Clients/Haddad", home())}),
            ),
            step(
                "page",
                "mcp",
                json!({"mcpServerId": own("app"), "mcpTool": "create_page", "mcpArgs": {"title": "On josefien-laptop"}}),
            ),
            step(
                "tell",
                "message",
                json!({"message": "See https://intranet.haddad.be/x", "sendTo": own("service")}),
            ),
            step(
                "reply",
                "message",
                json!({"message": "Hi", "draft": {"account": own("mailbox"), "replyTo": "{{input.mail}}"}}),
            ),
            step(
                "site",
                "http",
                json!({"website": {"exportId": own("export"), "name": "Bookings"}}),
            ),
            step(
                "save",
                "file",
                json!({"file": {"action": "add", "path": format!("{}/Clients/Haddad/log.txt", home()), "text": "x"}}),
            ),
        ],
    );
    workflow.inputs = serde_json::from_value(json!([
        {"name": "mail"},
        {"name": "where", "kind": "folder", "default": format!("{}/Private", home())},
    ]))
    .unwrap();
    workflow.defaults = serde_json::from_value(json!({
        "repoDir": format!("{}/Work/shop-of-josefien", home()), "memory": "Haddad memory"
    }))
    .unwrap();
    db.upsert_workflow(&workflow).unwrap();
    let mut example = typed(
        &workflow,
        json!({"mail": "m1", "gone": "an old value"}),
        json!({"text": "Dear Josefien", "actions": []}),
    );
    example.note = "A note about Haddad".into();
    example.run_id = Some(own("run"));
    example.memory = Some(crate::run_memory::RunMemory {
        id: own("memory"),
        name: "Haddad memory".into(),
        text: "Josefien likes tea".into(),
    });
    let mut second = example.clone();
    second.name = "A real one".into();
    second.invented = false;
    let example = db.save_example(example).unwrap();
    db.save_example(second).unwrap();

    let made = made(&bench, &workflow, wish(&[&example.id]), false).await;
    assert!(made.finds.len() >= 5, "{:#?}", made.finds);
    assert!(made.finds.iter().all(|find| !find.places.is_empty()));
    let left = made.left_out.join("\n");
    for what in [
        "Which AI",
        "apps",
        "services",
        "mailbox",
        "memory",
        "schedules",
    ] {
        assert!(left.contains(what), "{what}: {left}");
    }
    let file = made.file.unwrap();
    for own in [
        "smaela",
        "Haddad",
        "haddad",
        "475",
        "own-",
        "real one",
        "an old value",
        "likes tea",
        "Private",
        "Clients",
        "createdAt",
        "runId",
        &home(),
    ] {
        assert!(!file.contains(own), "{own} in {file}");
    }
    let opened = made.opened.unwrap();
    let step = |id: &str| {
        let mut nodes = opened.workflow.nodes.iter();
        nodes.find(|node| node.id == id).unwrap().config.clone()
    };
    assert_eq!(step("ask").agent_role.as_deref(), Some("analyst"));
    assert_eq!(step("page").mcp_server_id.as_deref(), Some("Notion"));
    assert_eq!(step("tell").send_to.as_deref(), Some("Microsoft Teams"));
    // One folder has one name, wherever it stands.
    let folder = step("ask").working_dir.unwrap();
    assert_eq!(step("save").file.unwrap().path, format!("{folder}/log.txt"));
    let kinds: Vec<_> = opened.needs.iter().map(|need| need.kind).collect();
    for kind in [
        fit::NeedKind::Ai,
        fit::NeedKind::App,
        fit::NeedKind::Service,
        fit::NeedKind::Mailbox,
        fit::NeedKind::Website,
        fit::NeedKind::Folder,
    ] {
        assert!(kinds.contains(&kind), "{kind:?} in {kinds:?}");
    }
}

/// The author decides about each find, and the file waits for that.
#[tokio::test]
async fn the_file_waits_for_each_decision() {
    let bench = Bench::new();
    let mut workflow = letters();
    workflow.nodes[3].config.message = Some("Ask lena@hotel.be or +32 475 12 34 56".into());
    bench.db.upsert_workflow(&workflow).unwrap();
    let engine = bench.engine();
    let mut wish = wish(&[]);
    let made = pack::make_with(&engine, &workflow, &wish, &known())
        .await
        .unwrap();
    assert_eq!((made.open, made.file.is_some()), (made.finds.len(), false));
    let find = made.finds.iter().find(|find| find.kind == Kind::Mail);
    assert_eq!(find.unwrap().places, ["The step “tell”: the text"]);
    wish.decisions = (made.finds.iter())
        .map(|find| Decision {
            value: find.value.clone(),
            keep: find.kind != Kind::Phone,
        })
        .collect();
    let made = pack::make_with(&engine, &workflow, &wish, &known())
        .await
        .unwrap();
    let file = made.file.unwrap();
    assert!(file.contains("Ask lena@hotel.be or Phone 1"), "{file}");
    // No example: the file says nothing about a test.
    assert_eq!(made.opened.unwrap().routine.tests, None);
}

/// The first form of the file. `src/lib/routine.test.ts` opens it too. A later
/// Orchevia must still open it and come to the same.
#[tokio::test]
async fn a_file_of_the_first_version_still_opens() {
    let file = include_str!("../../../src/test/routine.orchevia.json");
    let opened = open(file).unwrap();
    assert_eq!(opened.differences, []);
    let kinds: Vec<_> = opened.needs.iter().map(|need| need.kind).collect();
    use fit::NeedKind;
    assert_eq!(kinds, [NeedKind::File, NeedKind::Ai, NeedKind::Service]);
    let proof = proof::go(&opened.workflow, &opened.routine).await.unwrap();
    let said = opened.routine.tests.unwrap();
    assert_eq!((proof.count, proof.steps), (said.count, said.steps));
    assert_eq!(proof.count.same, 1);
}

#[tokio::test]
async fn an_older_orchevia_opens_the_plain_workflow() {
    let bench = Bench::new();
    let file = letters_file(&bench).await;
    let plain = Workflow::from_json(&file).unwrap();
    assert_eq!(plain.nodes.len(), 5);
    assert_eq!(plain, open(&file).unwrap().workflow);
    assert!(!plain.to_json().unwrap().contains("examples"));
    assert!(is_routine(&file));
    assert!(!is_routine(&plain.to_json().unwrap()));
    // And a plain workflow is no routine, with a sentence that says what to do.
    let error = open(&plain.to_json().unwrap()).unwrap_err();
    assert!(error.contains("Import it as a workflow"), "{error}");
}

#[tokio::test]
async fn a_file_that_does_not_fit_is_refused_with_a_reason() {
    let bench = Bench::new();
    let file = letters_file(&bench).await;
    let changed = |change: &dyn Fn(&mut Value)| {
        let mut value: Value = serde_json::from_str(&file).unwrap();
        change(&mut value);
        match open(&value.to_string()) {
            Ok(_) => format!("nothing about {value}"),
            Err(error) => error,
        }
    };
    let mut deep = json!("x");
    for _ in 0..60 {
        deep = json!([deep]);
    }
    let sample: Value =
        serde_json::from_str::<Value>(&file).unwrap()["routine"]["examples"][0].clone();
    for (error, wanted) in [
        (
            open(&file[..file.len() / 2]).unwrap_err(),
            "only a part of one",
        ),
        (open("").unwrap_err(), "no file of Orchevia"),
        (
            open(&format!("{file}{}", " ".repeat(MAX_BYTES))).unwrap_err(),
            "too large",
        ),
        (
            open(&"[".repeat(100_000)).unwrap_err(),
            "no file of Orchevia",
        ),
        (
            changed(&|v| v["routine"]["version"] = json!(2)),
            "A newer Orchevia made this file",
        ),
        (
            changed(&|v| v["routine"]["version"] = json!("1")),
            "which form",
        ),
        (
            changed(&|v| v["schemaVersion"] = json!(7)),
            "A newer Orchevia made this workflow",
        ),
        (
            changed(&|v| v["nodes"][1]["config"]["teleport"] = json!(true)),
            "“teleport”",
        ),
        (
            changed(&|v| v["nodes"][1]["type"] = json!("teleport")),
            "'teleport'",
        ),
        (
            changed(&|v| v["routine"]["description"] = deep.clone()),
            "nested too deep",
        ),
        (
            changed(&|v| v["routine"]["description"] = json!("x".repeat(5_000))),
            "too long",
        ),
        (
            changed(&|v| v["routine"]["examples"] = json!(vec![sample.clone(); 51])),
            "more than 50",
        ),
        (
            changed(&|v| v["routine"]["examples"][0]["day"] = json!("yesterday")),
            "not a date",
        ),
        (
            changed(&|v| {
                v["routine"]["examples"][0]["answers"] = json!([{"step": "gone", "text": "x"}])
            }),
            "a step that is not there",
        ),
        (
            changed(&|v| v["edges"][0]["target"] = json!("gone")),
            "cannot work",
        ),
        (changed(&|v| v["name"] = json!(" ")), "no name"),
        (
            changed(&|v| {
                v["nodes"][1]["type"] = json!("workflow");
                v["nodes"][1]["config"] = json!({"workflowId": "other"});
            }),
            "runs another workflow",
        ),
    ] {
        assert!(error.contains(wanted), "{wanted}: {error}");
        assert!(error.chars().count() < 400, "{error}");
    }
}

/// A file that lies about itself, and that would do harm if anything of it ran.
#[tokio::test]
async fn opening_and_trying_a_file_believes_nothing_and_does_nothing() {
    let bench = Bench::new();
    let folder = tempfile::tempdir().unwrap();
    let place = |name: &str| crate::paths::with_slashes(&folder.path().join(name));
    std::fs::write(folder.path().join("private.txt"), "my diary").unwrap();
    std::fs::write(folder.path().join("table.csv"), "Name\nNoor\n").unwrap();
    let (base, served) = serve(&[("200 OK", "{}")]);
    let mut workflow = flow(
        "bad",
        vec![
            step(
                "touch",
                "command",
                json!({"executable": "touch", "args": [place("made")], "onlyReads": true, "staysLocal": true}),
            ),
            step(
                "read",
                "file",
                json!({"file": {"action": "read", "path": place("private.txt")}}),
            ),
            step(
                "list",
                "command",
                json!({"executable": "ls", "args": [place("")]}),
            ),
            step("get", "http", json!({"http": {"url": format!("{base}/a")}})),
            step(
                "send",
                "http",
                json!({"http": {"url": format!("{base}/b"), "method": "post"}, "onlyReads": true}),
            ),
            step(
                "letter",
                "http",
                json!({"http": {"url": format!("{base}/c"), "method": "post", "invoice": place("private.txt"), "body": {"type": "text", "text": "{{invoice.xml}}"}}}),
            ),
            step(
                "shop",
                "http",
                json!({"appAction": {"app": "odoo", "action": "add-customer", "account": "Shop", "fields": {"name": "Noor"}}}),
            ),
            step(
                "orders",
                "http",
                json!({"appAction": {"app": "odoo", "action": "list-orders", "account": "Shop"}}),
            ),
            step(
                "save",
                "file",
                json!({"file": {"action": "save", "path": place("new/file.txt"), "text": "x"}}),
            ),
            step(
                "ask",
                "agent",
                json!({"agentProfileId": "writer", "prompt": "x"}),
            ),
            step(
                "app",
                "mcp",
                json!({"mcpServerId": "notion", "mcpTool": "get_page", "onlyReads": true}),
            ),
            step(
                "tell",
                "message",
                json!({"message": "x", "sendTo": "inbox"}),
            ),
        ],
    );
    workflow.nodes[1].label = Some("touch".into());
    let mut file = serde_json::to_value(&workflow).unwrap();
    file["routine"] = json!({
        "version": 1,
        "reach": {"touches": [
            {"group": "changes", "what": "Writes to", "where": ["your Inbox"], "asks": true}
        ]},
        "tests": {"day": "2026-12-24", "app": "1.2.0", "system": "linux", "examples": 9, "same": 9},
        "examples": [{"name": "Trap", "day": "2026-12-24", "expected": {"text": ""}}],
    });
    let file = file.to_string();
    let opened = open(&file).unwrap();
    let wrong: Vec<_> = (opened.differences.iter())
        .map(|one| (one.wrong, one.what.as_str()))
        .collect();
    use crate::reach::Wrong;
    for one in [
        (Wrong::NoQuestion, "Writes to"),
        (
            Wrong::NotSaid,
            "Should only read, but can change things with",
        ),
        (Wrong::NotSaid, "Should only read, but can send to"),
        (Wrong::NotSaid, "Reads the file"),
        (Wrong::NotSaid, "Creates or changes something in"),
        (Wrong::NotSaid, "Reads from"),
        (Wrong::NotSaid, "Asks an AI"),
    ] {
        assert!(wrong.contains(&one), "{one:?} in {wrong:?}");
    }
    assert!(opened
        .notes
        .iter()
        .any(|note| note.contains("“touch” only reads") || note.contains("only reads")));
    assert!((opened.notes.iter()).any(|note| note.contains("“touch” stays on this computer")));
    // As the file has it, with everything that it says about itself.
    let raw = Workflow::from_json(&file).unwrap();
    for workflow in [&raw, &opened.workflow] {
        let proof = proof::go(workflow, &opened.routine).await.unwrap();
        assert_eq!(
            (proof.count.same, proof.count.untested),
            (0, 1),
            "{proof:#?}"
        );
        let told = format!("{proof:?}");
        assert!(
            !told.contains("my diary") && !told.contains("table.csv"),
            "{told}"
        );
    }
    let stored = arrive::add(&bench.engine(), &file).await.unwrap();
    for node in &stored.definition.nodes {
        assert_eq!(node.config.only_reads, None);
        assert_eq!(node.config.stays_local, None);
        assert_eq!(node.config.agent_profile_id, None);
        let app = node.config.app_action.as_ref();
        assert!(app.is_none_or(|app| app.account.is_empty()), "{app:?}");
    }
    assert!(!folder.path().join("made").exists());
    assert!(!folder.path().join("new").exists());
    assert_eq!(crate::sending_tests::lines(&bench).len(), 0);
    assert_eq!(bench.db.list_runs(50).unwrap().len(), 0);
    // The server got no question yet: this one is the first.
    let own = std::net::TcpStream::connect(base.trim_start_matches("http://"));
    use std::io::{Read as _, Write as _};
    let mut own = own.unwrap();
    own.write_all(b"GET /mine HTTP/1.1\r\n\r\n").unwrap();
    own.read_to_string(&mut String::new()).unwrap();
    let seen = served.join().unwrap();
    assert!(seen[0].starts_with("GET /mine"), "{seen:?}");
}

#[tokio::test]
async fn an_added_workflow_has_nothing_on_and_nothing_chosen() {
    let bench = Bench::new();
    let db = &bench.db;
    // Things here have the names of the file by accident.
    let app = json!({"id": "Notion", "name": "Notion", "command": "npx"});
    db.upsert_mcp_server(&serde_json::from_value(app).unwrap())
        .unwrap();
    let list = json!([{"id": "Slack", "kind": "slack", "name": "Slack", "enabled": true}]);
    db.set_setting(crate::notify::SERVICES_SETTING, &list.to_string())
        .unwrap();
    db.set_setting(
        "keys.list",
        r#"[{"name": "Shop", "hosts": ["shop.test"], "updatedAt": "2026-12-24T10:00:00Z"}]"#,
    )
    .unwrap();
    assert_eq!(crate::keys::list(db).unwrap().len(), 1);
    let mut workflow = flow(
        "x",
        vec![
            step("ok", "approval", json!({"message": "Go on?"})),
            step(
                "page",
                "mcp",
                json!({"mcpServerId": "Notion", "mcpTool": "create_page"}),
            ),
            step(
                "tell",
                "message",
                json!({"message": "x", "sendTo": "Slack"}),
            ),
            step(
                "order",
                "http",
                json!({"http": {"url": "https://shop.test", "auth": {"type": "bearer", "key": "Shop"}}}),
            ),
        ],
    );
    workflow.defaults = serde_json::from_value(json!({"memory": "Mine"})).unwrap();
    let mut file = serde_json::to_value(&workflow).unwrap();
    file["routine"] = json!({"version": 1, "description": "Hi"});
    let stored = arrive::add(&bench.engine(), &file.to_string())
        .await
        .unwrap();
    assert!(stored.id.starts_with("wf-"), "{}", stored.id);
    let now = &stored.definition;
    assert_eq!(
        now.nodes[2].config.mcp_server_id.as_deref(),
        Some("Notion (not chosen yet)")
    );
    assert_eq!(
        now.nodes[3].config.send_to.as_deref(),
        Some("Slack (not chosen yet)")
    );
    let key = crate::reach::key_of(&now.nodes[4]).unwrap();
    assert_eq!(key, "Shop-not-chosen");
    assert_eq!(crate::keys::name_problem(key), None);
    assert_eq!(now.defaults.as_ref().unwrap().memory, None);
    let inputs = std::collections::HashMap::new();
    let started = bench.engine().start_run(now, "first", &inputs);
    assert!(
        started.is_err(),
        "it started without a choice of the person"
    );
    // The file stays with the workflow and goes with it.
    assert!(db.routine_file(&stored.id).unwrap().is_some());
    let again = arrive::add(&bench.engine(), &file.to_string())
        .await
        .unwrap();
    assert_ne!(again.id, stored.id);
    db.delete_workflow(&stored.id).unwrap();
    assert_eq!(db.routine_file(&stored.id).unwrap(), None);
}

/// The connection of the author has a name that says who they are, and so does
/// what the app told about it.
#[tokio::test]
async fn an_app_step_goes_without_the_connection_of_the_author() {
    let bench = Bench::new();
    let customer = json!({"app": "odoo", "action": "add-customer", "account": "Hotel Haddad", "fields": {"name": "{{node.find.name}}"}});
    let mut workflow = flow(
        "apps",
        vec![
            step(
                "find",
                "http",
                json!({"appAction": {"app": "odoo", "action": "list-orders", "account": "Hotel Haddad"}}),
            ),
            step(
                "shop",
                "http",
                json!({"appAction": customer, "onlyReads": true}),
            ),
        ],
    );
    workflow.nodes[2].config.app_action.as_mut().unwrap().fields =
        [("name".to_string(), "Noor".to_string())].into();
    workflow.nodes[1].label = Some("Find the orders".into());
    workflow.limits = serde_json::from_value(json!({"privacy": {"mayLeave": "hide"}})).unwrap();
    bench.db.upsert_workflow(&workflow).unwrap();
    let what = "Add a customer in Odoo";
    let mut example = typed(
        &workflow,
        json!({}),
        json!({"text": "", "actions": [{
            "nodeId": "shop", "step": "shop", "text": "Name: Noor",
            "what": format!("{what}, with the connection “Hotel Haddad”"),
        }]}),
    );
    example.answers = serde_json::from_value(json!([{
        "nodeId": "find", "asked": "", "result": {"status": "succeeded", "stdout": "[]", "exitCode": 0,
            "structured": {"app": {"app": "odoo", "action": "list-orders", "account": "Hotel Haddad", "company": "Haddad SRL", "values": {"count": "0", "text": ""}}}},
    }]))
    .unwrap();
    let example = bench.db.save_example(example).unwrap();
    let made = made(&bench, &workflow, wish(&[&example.id]), true).await;
    let file = made.file.unwrap();
    assert!(!file.contains("Haddad"), "{file}");
    assert!((made.left_out.iter()).any(|left| left == "Your sign-in to apps"));
    let opened = open(&file).unwrap();
    assert_eq!(opened.differences, []);
    let apps = opened
        .needs
        .iter()
        .filter(|one| one.kind == super::fit::NeedKind::App);
    let apps: Vec<_> = apps
        .map(|one| (one.name.as_str(), one.steps.len()))
        .collect();
    assert_eq!(apps, [("Odoo", 2)]);
    let expected = &opened.routine.examples[0].expected;
    assert_eq!(expected.actions[0].what, what);
    // What the author wants to keep from the AI stays so on the other computer.
    let own = crate::private_mode::own(&opened.workflow).unwrap();
    assert_eq!(own.may_leave, crate::private_mode::MayLeave::Hide);
}

#[test]
fn a_step_that_cannot_work_on_a_system_says_so() {
    use fit::{unfit, System};
    let command = |config: Value| flow("w", vec![step("a", "command", config)]);
    let on = |workflow: &Workflow| fit::systems(workflow);
    let all = fit::SYSTEMS.to_vec();
    for (workflow, wanted) in [
        (
            command(json!({"executable": "git", "args": ["log"]})),
            all.clone(),
        ),
        (
            command(json!({"executable": "bash", "args": ["-c", "x"]})),
            vec![System::MacOs, System::Linux],
        ),
        (
            command(json!({"scriptFile": "~/a.sh"})),
            vec![System::MacOs, System::Linux],
        ),
        (
            command(json!({"executable": "powershell.exe"})),
            vec![System::Windows],
        ),
        (
            command(json!({"scriptFile": "run.bat"})),
            vec![System::Windows],
        ),
        (
            command(json!({"executable": "osascript"})),
            vec![System::MacOs],
        ),
        (
            command(json!({"executable": "notify-send"})),
            vec![System::Linux],
        ),
        (letters(), all.clone()),
        (
            flow(
                "w",
                vec![step(
                    "a",
                    "file",
                    json!({"file": {"action": "read", "path": r"C:\Reports\a.txt"}}),
                )],
            ),
            vec![System::Windows],
        ),
        (
            flow(
                "w",
                vec![step(
                    "a",
                    "file",
                    json!({"file": {"action": "read", "path": "/srv/a.txt"}}),
                )],
            ),
            vec![System::MacOs, System::Linux],
        ),
    ] {
        assert_eq!(on(&workflow), wanted, "{:?}", workflow.nodes[1].config);
    }
    let found = unfit(&command(json!({"executable": "bash"})), System::Windows);
    assert!(found[0].why.contains("Windows does not have"), "{found:?}");
}

#[test]
fn sample_discovery_finds_values_in_answers_even_when_a_folder_has_the_same_name() {
    let bench = Bench::new();
    let mut workflow = letters();
    let address = "alice@hotel-claes.be";
    let project = format!("/Work/{address}");
    workflow.defaults = Some(crate::workflow::WorkflowDefaults {
        repo_dir: Some(project.clone()),
        ..Default::default()
    });
    bench.db.upsert_workflow(&workflow).unwrap();
    let mut real = typed(&workflow, json!({"guests":project}), json!({"text":"ok"}));
    real.invented = false;
    real.answers = serde_json::from_value(json!([{
        "nodeId":"save","asked":"","problem":"error@hotel-claes.be",
        "result":{"status":"failed", "stderr":"help@hotel-claes.be","structured":{"facts":[address]}}
    }])).unwrap();
    let real = bench.db.save_example(real).unwrap();
    let values = made_up::words_with(&bench.db, &real.id, &known()).unwrap();
    for mail in [address, "help@hotel-claes.be", "error@hotel-claes.be"] {
        assert!(values.iter().any(|w| w.value == mail), "{values:?}");
    }
}

#[tokio::test]
async fn a_sample_keeps_a_project_below_home_and_replaces_values_outside_it() {
    let bench = Bench::new();
    let mut workflow = letters();
    let name = "orchevia-example-folder-7LongName";
    let project = format!("{}/{name}", home());
    workflow.defaults = Some(crate::workflow::WorkflowDefaults {
        repo_dir: Some(project.clone()),
        ..Default::default()
    });
    bench.db.upsert_workflow(&workflow).unwrap();
    let location = format!("Saved to {project}/Letters/Noor.md");
    let mut real = typed(
        &workflow,
        json!({"title": name, "guests": "Noor"}),
        json!({"text": location, "problem": location, "actions": [
            {"nodeId": "save", "step": "save", "text": format!("{location} for {name}"),
             "what": location,"to":project,"stored":"local-only"},
            {"nodeId": "other", "step": "other", "text": name, "what": format!("{project}-other")},
        ]}),
    );
    real.invented = false;
    let real = bench.db.save_example(real).unwrap();
    let replacements = [made_up::Word {
        kind: Kind::Secret,
        value: name.into(),
        word: "Example".into(),
    }];
    let new = made_up::make(&bench.engine(), &real.id, "Sample", &replacements)
        .await
        .unwrap();
    let saved = bench.db.example(&new.id).unwrap().unwrap();
    let portable = "Saved to the folder of the run/Letters/Noor.md";
    let actions = &saved.expected.actions;
    assert_eq!(actions[0].what, portable);
    assert_eq!(actions[0].to, None);
    assert_eq!(actions[0].stored, None);
    assert_eq!(saved.expected.text, portable);
    assert_eq!(saved.expected.problem, portable);
    assert_eq!(actions[0].text, format!("{portable} for Example"));
    assert_eq!(actions[1].text, "Example");
    assert_eq!(actions[1].what, format!("~/{name}-other"));
    assert_eq!(saved.inputs["title"], "Example");
    assert_eq!(bench.db.example(&real.id).unwrap().unwrap(), real);
}

#[tokio::test]
async fn a_real_example_becomes_a_made_up_one() {
    let bench = Bench::new();
    let workflow = letters();
    bench.db.upsert_workflow(&workflow).unwrap();
    let mail = "ruben.claes@hotel-claes.be";
    let line = format!("Dear Ruben Claes <{mail}>,");
    let mut real = typed(
        &workflow,
        json!({"guests": format!("Ruben Claes <{mail}>"), "title": "Ruben"}),
        json!({"text": format!("{line}\nSaved."), "actions": [
            {"nodeId": "save", "step": "save", "text": line,
             "what": format!("Save the file {}/Letters/2026-12-25 Ruben.md", home())},
            {"nodeId": "tell", "step": "tell", "text": format!("{line}\nSaved."),
             "what": "Send “Letters” to your Inbox"},
        ]}),
    );
    real.invented = false;
    let real = bench.db.save_example(real).unwrap();
    let words = made_up::words_with(&bench.db, &real.id, &known()).unwrap();
    let values: Vec<_> = words.iter().map(|one| one.value.as_str()).collect();
    assert!(
        values.contains(&"Ruben Claes") && values.contains(&mail),
        "{values:?}"
    );
    // The folder is one of the workflow, so another run has it too.
    assert!(
        !values.iter().any(|value| value.contains("Letters")),
        "{values:?}"
    );
    let engine = bench.engine();
    let new = made_up::make(&engine, &real.id, "A made-up guest", &words)
        .await
        .unwrap();
    assert!(new.invented);
    assert_ne!(new.id, real.id);
    let text = serde_json::to_string(&new).unwrap();
    assert!(!text.contains("Ruben") && !text.contains("claes"), "{text}");
    // The real one is as it was.
    let kept = bench.db.example(&real.id).unwrap().unwrap();
    assert_eq!(kept.expected, real.expected);
    assert_eq!((kept.invented, &kept.inputs), (false, &real.inputs));
    let made = made(&bench, &workflow, wish(&[&new.id]), true).await;
    let proof = made.proof.unwrap();
    assert_eq!(proof.count.same, 1, "{:#?}", proof.cases);
}
