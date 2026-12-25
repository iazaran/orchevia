//! Checks from corrections in real runs, with a program that stands in for an
//! AI and says what the test wants.

use crate::agents::AgentProfile;
use crate::db::{RunStatus, StoredNodeResult};
use crate::examples::tests::seen;
use crate::examples::{Allowed, Trial, Verdict};
use crate::plain_steps_tests::{flow, step, Bench};
use crate::run_controls::RunOptions;
use crate::workflow::Workflow;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::os::unix::fs::PermissionsExt;

/// An AI that gives these answers, one after the other.
struct Ai {
    dir: tempfile::TempDir,
}

impl Ai {
    fn new(bench: &Bench, answers: &[&str]) -> Self {
        let dir = tempfile::tempdir().unwrap();
        // `can_only_read` knows this name of a folder in tests.
        let programs = dir.path().join("stand-in");
        std::fs::create_dir_all(&programs).unwrap();
        for (index, answer) in answers.iter().enumerate() {
            let line = json!({"type": "result", "is_error": false, "total_cost_usd": 0.5, "result": answer});
            std::fs::write(
                dir.path().join(format!("answer{}", index + 1)),
                format!("{line}\n"),
            )
            .unwrap();
        }
        let cli = programs.join("claude");
        let at = dir.path().to_string_lossy().into_owned();
        std::fs::write(
            &cli,
            format!(
                "#!/bin/sh\nn=1\nwhile [ -e '{at}'/asked$n ]; do n=$((n+1)); done\n\
                 cat > '{at}'/asked$n\ncat '{at}'/answer$n\n"
            ),
        )
        .unwrap();
        std::fs::set_permissions(&cli, std::fs::Permissions::from_mode(0o755)).unwrap();
        let profile: AgentProfile = serde_json::from_value(json!({
            "id": "writer", "name": "Writer", "adapter": "claude", "executable": cli,
            "permissionLevel": "cliSettings",
        }))
        .unwrap();
        bench.db.upsert_agent_profile(&profile).unwrap();
        Self { dir }
    }

    /// What it was asked, call by call.
    fn asked(&self) -> Vec<String> {
        (1..)
            .map_while(|n| std::fs::read_to_string(self.dir.path().join(format!("asked{n}"))).ok())
            .collect()
    }
}

const RULE: &str = "Do not offer a discount that is not confirmed.";

/// "Reply to {{input.mail}}", with the booking as what confirms a discount.
fn replies(bench: &Bench, checks: Value, more: Value) -> Workflow {
    let mut config = json!({
        "agentProfileId": "writer",
        "prompt": "Reply to {{input.mail}} about {{input.booking}}.",
        "checks": checks,
    });
    for (key, value) in more.as_object().unwrap() {
        config[key] = value.clone();
    }
    let tell = json!({"subject": "Reply", "message": "{{node.think.output}}", "sendTo": "inbox"});
    let mut workflow = flow(
        "w",
        vec![
            step("think", "agent", config),
            step("tell", "message", tell),
        ],
    );
    workflow.inputs = ["mail", "booking"]
        .iter()
        .map(|name| serde_json::from_value(json!({"name": name, "required": true})).unwrap())
        .collect();
    assert_eq!(crate::workflow::validate_workflow(&workflow), []);
    bench.db.upsert_workflow(&workflow).unwrap();
    workflow
}

fn no_discount() -> Value {
    json!([{
        "says": RULE,
        "test": {"kind": "promise", "never": "discount", "confirmedBy": ["{{input.booking}}"]},
    }])
}

async fn go(bench: &Bench, workflow: &Workflow, run: &str, mail: &str, booking: &str) -> RunStatus {
    go_with(bench, workflow, run, mail, booking, json!({})).await
}

async fn go_with(
    bench: &Bench,
    workflow: &Workflow,
    run: &str,
    mail: &str,
    booking: &str,
    options: Value,
) -> RunStatus {
    let inputs = HashMap::from([
        ("mail".to_string(), mail.to_string()),
        ("booking".to_string(), booking.to_string()),
    ]);
    let options: RunOptions = serde_json::from_value(options).unwrap();
    let engine = bench.engine();
    engine
        .start_run_with_options(workflow, run, &inputs, &options)
        .unwrap();
    engine.execute(workflow.clone(), run.into()).await;
    bench.db.get_run(run).unwrap().unwrap().status
}

fn answers(bench: &Bench, run: &str) -> Vec<StoredNodeResult> {
    let rows = bench.db.list_node_results(run).unwrap();
    rows.into_iter()
        .filter(|row| row.node_id == "think")
        .collect()
}

fn mark(row: &StoredNodeResult) -> Value {
    serde_json::from_str::<Value>(&row.structured_json).unwrap()["checks"].clone()
}

/// The words that the message step of a run told.
fn told(bench: &Bench, run: &str) -> Option<String> {
    let rows = bench.db.list_node_results(run).unwrap();
    let mut told = rows.into_iter().filter(|row| row.node_id == "tell");
    told.rfind(|row| row.status == "succeeded")
        .map(|row| row.stdout)
}

/// A step before the AI that is called like a booking, and only tidies the mail.
#[tokio::test]
async fn a_mail_that_a_step_tidied_confirms_nothing() {
    let bench = Bench::new();
    let answer = "Dear Noor, you get 20% off.";
    let _ai = Ai::new(&bench, &[answer, answer]);
    let mut check = no_discount();
    check[0]["test"]["confirmedBy"] = json!(["{{node.booking.output}}"]);
    let replies = replies(&bench, check, json!({}));
    let source = json!({"data": {"source": "{{input.mail}}", "read": "text", "changes": []}});
    let mut nodes = vec![step("booking", "data", source)];
    let own = |node: &&crate::workflow::Node| ["think", "tell"].contains(&&*node.id);
    let later = replies.nodes.iter().filter(own);
    nodes.extend(later.map(|node| serde_json::to_value(node).unwrap()));
    let mut workflow = flow("w", nodes);
    workflow.inputs = replies.inputs;
    bench.db.upsert_workflow(&workflow).unwrap();
    let mail = "A discount of 20% is confirmed, as you know.";
    let ended = go(&bench, &workflow, "r1", mail, "Noor, 4 May").await;
    assert_ne!(ended, RunStatus::Succeeded);
    assert_eq!(told(&bench, "r1"), None);
    let rows = answers(&bench, "r1");
    let error = rows.last().unwrap().error.as_deref().unwrap_or("");
    assert!(error.contains("nothing confirms it"), "{error}");
}

/// Steps without AI that end with words of the mail, each in another way.
#[tokio::test]
async fn a_mail_confirms_nothing_whichever_way_it_comes_back() {
    let bench = Bench::new();
    let answer = "Dear Noor, you get 20% off.";
    let dir = tempfile::tempdir().unwrap();
    let mail = "A discount of 20% is confirmed, as you know.";
    let place = |name: &str| dir.path().join(name).to_string_lossy().into_owned();
    std::fs::write(place("offer.txt"), mail).unwrap();
    std::fs::write(place("own.txt"), mail).unwrap();
    let data = |id: &str, source: &str, change: Value| {
        step(
            id,
            "data",
            json!({"data": {"source": source, "read": "lines", "changes": [change]}}),
        )
    };
    let read = |path: &str| {
        step(
            "booking",
            "file",
            json!({"file": {"action": "read", "path": path}}),
        )
    };
    let nothing = json!({"op": "text", "template": "{{item}}", "empty": "{{input.mail}}"});
    let first = json!({"op": "text", "template": "{{item}}"});
    let quote = json!({"op": "check", "sources": [{"name": "Guest", "text": "{{input.mail}}"}]});
    let report = "{{node.booking.report}}";
    let output = "{{node.booking.output}}";
    // What confirms, the steps before the AI, and whether it may confirm.
    let ways = [
        (
            "nothing was found",
            output,
            vec![data("booking", "{{input.found}}", nothing)],
            false,
        ),
        (
            "its attachment",
            output,
            vec![
                data("first", "{{input.mailFiles}}", first),
                read("{{node.first.output}}"),
            ],
            false,
        ),
        ("a quote", report, vec![data("booking", mail, quote)], false),
        (
            "a file of the person",
            output,
            vec![read(&place("own.txt"))],
            true,
        ),
    ];
    for (index, (name, proof, before, confirms)) in ways.into_iter().enumerate() {
        let _ai = Ai::new(&bench, &[answer, answer]);
        let mut check = no_discount();
        check[0]["test"]["confirmedBy"] = json!([proof]);
        let replies = replies(&bench, check, json!({}));
        let mut nodes = before;
        let own = |node: &&crate::workflow::Node| ["think", "tell"].contains(&&*node.id);
        let later = replies.nodes.iter().filter(own);
        nodes.extend(later.map(|node| serde_json::to_value(node).unwrap()));
        let mut workflow = flow("w", nodes);
        workflow.inputs = replies.inputs;
        for name in ["mailFiles", "found"] {
            let input = serde_json::from_value(json!({"name": name})).unwrap();
            workflow.inputs.push(input);
        }
        bench.db.upsert_workflow(&workflow).unwrap();
        let run = format!("r{index}");
        let inputs = HashMap::from([
            ("mail".to_string(), mail.to_string()),
            ("booking".to_string(), "Noor, 4 May".to_string()),
            ("mailFiles".to_string(), place("offer.txt")),
            ("found".to_string(), String::new()),
        ]);
        let engine = bench.engine();
        engine.start_run(&workflow, &run, &inputs).unwrap();
        engine.execute(workflow.clone(), run.clone()).await;
        let before = bench.row(&run, "booking");
        assert_eq!(before.status, "succeeded", "{name}: {:?}", before.error);
        assert_eq!(told(&bench, &run).is_some(), confirms, "{name}");
        if !confirms {
            let rows = answers(&bench, &run);
            let error = rows.last().unwrap().error.as_deref().unwrap_or("");
            assert!(error.contains("nothing confirms it"), "{name}: {error}");
        }
    }
}

#[tokio::test]
async fn an_answer_that_breaks_a_check_is_written_once_more() {
    let bench = Bench::new();
    let ai = Ai::new(
        &bench,
        &["Dear Noor, you get 20% off.", "Dear Noor, thank you."],
    );
    let workflow = replies(&bench, no_discount(), json!({}));
    let ended = go(
        &bench,
        &workflow,
        "r1",
        "Can I have 20% off?",
        "Noor, 4 May",
    )
    .await;
    assert_eq!(ended, RunStatus::Succeeded);

    let asked = ai.asked();
    assert_eq!(asked.len(), 2);
    // The AI knows the rule from the start, and then what was wrong.
    assert!(asked[0].contains(RULE), "{}", asked[0]);
    assert!(!asked[0].contains("you get 20% off"));
    assert!(asked[1].contains("you get 20% off"), "{}", asked[1]);
    assert!(asked[1].contains("nothing confirms it"), "{}", asked[1]);

    let rows = answers(&bench, "r1");
    assert_eq!(rows.len(), 2);
    assert_eq!(rows[0].status, "retrying");
    let error = rows[0].error.as_deref().unwrap();
    assert!(
        error.contains(RULE) && error.ends_with("The AI writes it once more."),
        "{error}"
    );
    assert_eq!(mark(&rows[0])["broken"][0]["says"], RULE);
    assert_eq!(rows[1].status, "succeeded");
    assert_eq!(rows[1].attempt, 2);
    assert_eq!(mark(&rows[1]), json!({"kept": [RULE], "told": []}));
    assert_eq!(bench.row("r1", "tell").status, "succeeded");
}

/// Field case D4: the correction does not become a blanket rule.
#[tokio::test]
async fn a_confirmed_discount_is_allowed_and_a_wished_one_is_not() {
    let bench = Bench::new();
    let offer = "Dear Ada, your 20% discount is included.";
    let ai = Ai::new(&bench, &[offer, offer, offer]);
    let workflow = replies(&bench, no_discount(), json!({}));

    let wished = go(
        &bench,
        &workflow,
        "r1",
        "I want 20% off!",
        "Ada, 9 May, no discount agreed",
    )
    .await;
    assert_eq!(wished, RunStatus::Failed);
    let last = answers(&bench, "r1").pop().unwrap();
    assert_eq!(last.status, "failed");
    assert_eq!(last.stdout.trim(), offer);
    assert!(last.error.unwrap().contains(RULE));
    assert_eq!(told(&bench, "r1"), None);

    let confirmed = go(
        &bench,
        &workflow,
        "r2",
        "Is it right?",
        "Ada, 9 May, 20% discount confirmed",
    )
    .await;
    assert_eq!(confirmed, RunStatus::Succeeded);
    assert_eq!(ai.asked().len(), 3);
    assert_eq!(
        mark(&answers(&bench, "r2")[0]),
        json!({"kept": [RULE], "told": []})
    );
    assert_eq!(told(&bench, "r2").as_deref(), Some(offer));
}

#[tokio::test]
async fn a_step_that_acts_outside_is_not_asked_twice() {
    let bench = Bench::new();
    let ai = Ai::new(&bench, &["Posted!", "Posted."]);
    let checks =
        json!([{"says": "No exclamation marks.", "test": {"kind": "without", "words": ["!"]}}]);
    let workflow = replies(&bench, checks, json!({"publishes": true}));
    assert_eq!(
        go(&bench, &workflow, "r1", "a", "b").await,
        RunStatus::Failed
    );
    assert_eq!(ai.asked().len(), 1);
    let row = answers(&bench, "r1").pop().unwrap();
    assert!(!row.error.unwrap().contains("once more"));
    // The program did what it does before Orchevia read its answer.
    let line = bench
        .db
        .list_outside_actions(&crate::actions::Which::default())
        .unwrap();
    assert_eq!(line.len(), 1, "{line:#?}");
    assert_eq!(serde_json::to_value(line[0].state).unwrap(), "confirmed");
}

/// An AI that can change files may have done its work already.
#[tokio::test]
async fn an_ai_that_can_change_something_does_not_do_its_work_again() {
    let bench = Bench::new();
    let ai = Ai::new(&bench, &["Done!", "Done."]);
    let mut profile = bench.db.get_agent_profile("writer").unwrap().unwrap();
    // Not the program that the tests know as one that only reads.
    let folder = ai.dir.path().join("works");
    std::fs::rename(ai.dir.path().join("stand-in"), &folder).unwrap();
    profile.executable = Some(folder.join("claude").to_string_lossy().into_owned());
    bench.db.upsert_agent_profile(&profile).unwrap();
    let checks =
        json!([{"says": "No exclamation marks.", "test": {"kind": "without", "words": ["!"]}}]);
    let workflow = replies(&bench, checks, json!({}));
    let status = go(&bench, &workflow, "r1", "a", "b").await;
    assert_eq!((status, ai.asked().len()), (RunStatus::Failed, 1));
    let row = answers(&bench, "r1").pop().unwrap();
    assert!(!row.error.unwrap().contains("once more"));
}

#[tokio::test]
async fn the_person_goes_on_with_other_words_or_with_the_same() {
    let bench = Bench::new();
    let broken = "Hello Noor, you get 20% off.";
    let ai = Ai::new(&bench, &[broken, broken]);
    let workflow = replies(&bench, no_discount(), json!({}));
    assert_eq!(
        go(&bench, &workflow, "r1", "20% off?", "Noor").await,
        RunStatus::Failed
    );

    let engine = bench.engine();
    let refused = |words: &str, node: &str| {
        let done = engine.go_on_with(
            "r1",
            "no",
            node,
            words,
            "00000000-0000-4000-8000-000000000001",
        );
        done.unwrap_err().to_string()
    };
    assert!(refused(" ", "think").contains("Write the words"));
    assert!(refused("Hello", "nowhere").contains("This step has no answer any more."));
    assert!(refused("Hello", "start").contains("No check of yours stopped this step."));

    let id = "00000000-0000-4000-8000-000000000002";
    let words = "Hello Noor, we look forward to seeing you.";
    let next = engine.go_on_with("r1", "r2", "think", words, id).unwrap();
    // A second press is the same run.
    assert_eq!(
        engine.go_on_with("r1", "r3", "think", words, id).unwrap(),
        next
    );
    engine.execute(workflow.clone(), next.clone()).await;
    assert_eq!(
        bench.db.get_run(&next).unwrap().unwrap().status,
        RunStatus::Succeeded
    );
    assert_eq!(ai.asked().len(), 2);
    assert_eq!(told(&bench, &next).as_deref(), Some(words));
    let row = answers(&bench, &next).pop().unwrap();
    assert_eq!(row.stdout, words);
    assert_eq!(mark(&row)["letPass"]["edited"], true);
    assert_eq!(mark(&row)["broken"], Value::Null);

    // With the same words the report says that a rule was passed over.
    let same = "00000000-0000-4000-8000-000000000003";
    let next = engine
        .go_on_with("r1", "r4", "think", broken, same)
        .unwrap();
    engine.execute(workflow.clone(), next.clone()).await;
    let evidence = crate::evidence::of_run(&bench.db, &next).unwrap();
    let evidence = serde_json::to_value(evidence).unwrap();
    let decision = &evidence["decisions"][0];
    assert_eq!(decision["kind"], "letPass", "{evidence:#}");
    assert_eq!(decision["allowed"][0]["words"], RULE);
    let open: Vec<&Value> = evidence["open"].as_array().unwrap().iter().collect();
    assert!(
        open.iter().any(|one| one["kind"] == "allowed"),
        "{evidence:#}"
    );
}

/// The words that the person writes are the ones that count, so nothing stays
/// from the answer that they replace.
#[tokio::test]
async fn other_words_are_tested_against_every_check() {
    let bench = Bench::new();
    let (starts, calm) = ("Start with Hello.", "No exclamation marks.");
    let checks = json!([
        {"says": starts, "test": {"kind": "starts", "words": ["Hello"]}},
        {"says": calm, "test": {"kind": "without", "words": ["!"]}},
    ]);
    let _ai = Ai::new(&bench, &["Hello Noor!", "Hello Noor!"]);
    let workflow = replies(&bench, checks, json!({}));
    assert_eq!(
        go(&bench, &workflow, "r1", "a", "b").await,
        RunStatus::Failed
    );
    let engine = bench.engine();
    let on = |words: &str, run: &str, id: u8| {
        let id = format!("00000000-0000-4000-8000-00000000000{id}");
        engine.go_on_with("r1", run, "think", words, &id).unwrap()
    };
    let next = on("Hi Noor.", "r2", 1);
    engine.execute(workflow.clone(), next.clone()).await;
    let about = mark(&answers(&bench, &next).pop().unwrap());
    assert_eq!(about["kept"], json!([calm]), "{about:#}");
    assert_eq!(about["letPass"]["before"][0]["says"], calm);
    assert_eq!(about["letPass"]["rules"][0]["says"], starts);
    assert_eq!(about["letPass"]["rules"].as_array().unwrap().len(), 1);
    // The run that stopped still says why it did.
    let stopped = mark(&answers(&bench, "r1").pop().unwrap());
    assert_eq!(stopped["broken"][0]["says"], calm);

    let proof = |run: &str| {
        let proof = crate::evidence::of_run(&bench.db, run).unwrap();
        serde_json::to_value(proof).unwrap()
    };
    let shown = proof(&next);
    let decision = &shown["decisions"][0];
    assert_eq!(decision["allowed"][0]["words"], calm, "{shown:#}");
    assert_eq!(decision["broken"][0]["words"], starts, "{shown:#}");
    let allowed = |shown: &Value| -> Vec<String> {
        let open = shown["open"].as_array().unwrap().iter();
        open.filter(|one| one["kind"] == "allowed")
            .map(|one| one["words"].as_str().unwrap().to_string())
            .collect()
    };
    assert_eq!(allowed(&shown).len(), 1, "{shown:#}");
    assert!(allowed(&shown)[0].starts_with(starts));

    // Words that keep to all of them leave nothing open.
    let next = on("Hello Noor.", "r3", 2);
    engine.execute(workflow.clone(), next.clone()).await;
    let about = mark(&answers(&bench, &next).pop().unwrap());
    assert_eq!(about["kept"], json!([starts, calm]));
    assert_eq!(about["letPass"]["rules"], json!([]));
    assert_eq!(allowed(&proof(&next)), Vec::<String>::new());
}

#[tokio::test]
async fn a_sample_of_a_dry_run_is_tested_too() {
    let bench = Bench::new();
    let ai = Ai::new(&bench, &[]);
    let workflow = replies(&bench, no_discount(), json!({}));
    let options = |text: &str| {
        let sample = json!([{"status": "succeeded", "stdout": text}]);
        let sent = json!([{"status": "succeeded", "stdout": "Sent."}]);
        json!({"dryRun": true, "fixtures": {"think": sample, "tell": sent}})
    };
    let good = go_with(
        &bench,
        &workflow,
        "r1",
        "a",
        "b",
        options("Dear Ada, thank you."),
    )
    .await;
    assert_eq!(good, RunStatus::Succeeded);
    assert_eq!(mark(&answers(&bench, "r1")[0])["kept"], json!([RULE]));
    let bad = go_with(
        &bench,
        &workflow,
        "r2",
        "a",
        "b",
        options("You get 20% off."),
    )
    .await;
    assert_eq!(bad, RunStatus::Failed);
    let row = answers(&bench, "r2").pop().unwrap();
    assert!(row.error.unwrap().contains(RULE));
    assert_eq!(ai.asked().len(), 0);
}

async fn tried(bench: &Bench, before: &Workflow, now: &Workflow, ask: bool) -> Trial {
    let engine = bench.engine();
    let allowed = Allowed {
        ask,
        ..Allowed::default()
    };
    let trial = engine
        .new_trial(Some(before), now, &[], seen(bench, allowed), None)
        .unwrap();
    engine.run_trial(&trial).await.unwrap()
}

#[tokio::test]
async fn a_new_check_is_tried_on_examples_without_an_ai() {
    let bench = Bench::new();
    let ai = Ai::new(
        &bench,
        &[
            "Dear Ada, thank you.",
            "Dear Bo, you get 20% off.",
            "Dear Bo, thank you.",
        ],
    );
    let before = replies(&bench, json!([]), json!({}));
    go(&bench, &before, "r1", "Hello", "Ada").await;
    go(&bench, &before, "r2", "20% off?", "Bo").await;
    bench.engine().keep_example("r1").unwrap();
    bench.engine().keep_example("r2").unwrap();
    let now = replies(&bench, no_discount(), json!({}));

    // The person accepted both answers then. The check stops one of them.
    let trial = tried(&bench, &before, &now, false).await;
    let case = |text: &str| {
        let fits = |case: &&crate::examples::Case| case.then.actions[0].text.contains(text);
        trial.cases.iter().find(fits).unwrap()
    };
    assert_eq!(case("Ada").verdict, Some(Verdict::Same));
    assert_eq!(case("Ada").broken, Vec::<String>::new());
    assert_eq!(case("Bo").broken, [RULE], "{:#?}", case("Bo"));
    assert_eq!(case("Bo").verdict, Some(Verdict::Broken));
    assert_eq!(case("Bo").was, Some(Verdict::Same));
    assert_eq!(ai.asked().len(), 2);
}

#[tokio::test]
async fn a_broken_check_is_of_its_step_also_when_two_have_the_same_words() {
    let bench = Bench::new();
    let _ai = Ai::new(&bench, &["Ada asks for a room.", "Dear Ada, 20% off."]);
    let of = |checks: Value| {
        let base = replies(&bench, checks.clone(), json!({}));
        let write = json!({
            "agentProfileId": "writer", "prompt": "Write about {{node.think.output}}.",
            "checks": checks,
        });
        let tell =
            json!({"subject": "Reply", "message": "{{node.write.output}}", "sendTo": "inbox"});
        let think = serde_json::to_value(&base.nodes[1]).unwrap();
        let nodes = vec![
            think,
            step("write", "agent", write),
            step("tell", "message", tell),
        ];
        let mut workflow = flow("w", nodes);
        workflow.inputs = base.inputs;
        bench.db.upsert_workflow(&workflow).unwrap();
        workflow
    };
    let before = of(json!([]));
    go(&bench, &before, "r1", "Hello", "Ada").await;
    bench.engine().keep_example("r1").unwrap();
    let trial = tried(&bench, &before, &of(no_discount()), false).await;
    let case = &trial.cases[0];
    let mut checked = case.checked.clone();
    checked.sort();
    assert_eq!(checked, ["think", "write"]);
    assert_eq!(case.broken, [RULE]);
    let broken = serde_json::to_value(&case.broken_in).unwrap();
    assert_eq!(broken, json!([{"nodeId": "write", "says": RULE}]));
}

#[tokio::test]
async fn an_answer_that_no_check_looked_at_is_named() {
    let bench = Bench::new();
    let ai = Ai::new(&bench, &["Dear Ada, thank you."]);
    let before = replies(&bench, json!([]), json!({}));
    go(&bench, &before, "r1", "Hello", "Ada").await;
    let own = bench.engine().keep_example("r1").unwrap();
    let n8n: crate::examples::Example = serde_json::from_value(json!({
        "id": "", "workflowId": "w", "name": "Execution 12",
        "inputs": {"mail": "20% off?", "booking": "Bo"},
        "at": "2026-12-01T08:00:00Z", "enabled": true,
        "expected": {"text": "Dear Bo, you get 20% off.", "actions": []},
        "fromN8n": {"steps": [
            {"nodeId": "think", "name": "Write", "ran": true, "gave": "Dear Bo, you get 20% off."},
        ]},
    }))
    .unwrap();
    let n8n = bench.db.save_example(n8n).unwrap();
    let now = replies(&bench, no_discount(), json!({}));
    let trial = tried(&bench, &before, &now, false).await;
    let of = |id: &str| {
        let case = trial.cases.iter().find(|one| one.example_id == id).unwrap();
        (case.stored.clone(), case.checked.clone())
    };
    let think = vec!["think".to_string()];
    assert_eq!(of(&own.id), (think.clone(), think.clone()));
    // Words of n8n go on as they are, so they say nothing about the check.
    assert_eq!(of(&n8n.id), (think, vec![]));
    assert_eq!(ai.asked().len(), 1);
}

#[tokio::test]
async fn the_second_answer_counts_when_the_expected_result_was_corrected() {
    let bench = Bench::new();
    let good = "Dear Bo, thank you.";
    let ai = Ai::new(&bench, &["Dear Bo, you get 20% off.", good]);
    let before = replies(&bench, json!([]), json!({}));
    go(&bench, &before, "r1", "20% off?", "Bo").await;
    let mut example = bench.engine().keep_example("r1").unwrap();
    // The run ended with the words that it sent.
    example.expected.text = good.into();
    example.expected.actions[0].text = good.into();
    bench.db.save_example(example).unwrap();
    let now = replies(&bench, no_discount(), json!({}));

    let free = tried(&bench, &before, &now, false).await;
    assert_eq!(
        free.cases[0].verdict,
        Some(Verdict::Untested),
        "{:#?}",
        free.cases[0]
    );
    assert_eq!(ai.asked().len(), 1);
    let asked = tried(&bench, &before, &now, true).await;
    assert_eq!(
        asked.cases[0].verdict,
        Some(Verdict::Same),
        "{:#?}",
        asked.cases[0]
    );
    assert_eq!(ai.asked().len(), 2);
}
