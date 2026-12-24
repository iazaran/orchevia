//! The workflows that "Teach by example" makes (`src/lib/taught.ts`), run for
//! real. `src/test/taught.snap` has them with their lessons as examples.

use crate::db::RunStatus;
use crate::examples::{Allowed, Example, Verdict};
use crate::plain_steps_tests::{flow, step, Bench};
use crate::workflow::Workflow;
use serde_json::{json, Value};
use std::collections::HashMap;

fn all() -> Vec<(Workflow, Vec<Example>)> {
    let text = include_str!("../../../src/test/taught.snap");
    let all: Vec<Value> = serde_json::from_str(text).unwrap();
    let read = |one: Value| {
        (
            serde_json::from_value(one["workflow"].clone()).unwrap(),
            serde_json::from_value(one["examples"].clone()).unwrap(),
        )
    };
    all.into_iter().map(read).collect()
}

async fn run(bench: &Bench, workflow: &Workflow, id: &str, text: &str) -> Vec<(String, String)> {
    let inputs = HashMap::from([("text".to_string(), text.to_string())]);
    let engine = bench.engine();
    engine.start_run(workflow, id, &inputs).unwrap();
    engine.execute(workflow.clone(), id.into()).await;
    let run = bench.db.get_run(id).unwrap().unwrap();
    assert_eq!(run.status, RunStatus::Succeeded, "{text}");
    let told = bench.db.list_notifications(50, false).unwrap();
    told.into_iter()
        .filter(|one| one.run_id.as_deref() == Some(id) && one.kind == "message")
        .map(|one| (one.title, one.body))
        .collect()
}

#[tokio::test]
async fn every_lesson_comes_out_as_the_person_showed_it() {
    for (workflow, examples) in all() {
        let bench = Bench::new();
        assert_eq!(crate::workflow::validate_workflow(&workflow), []);
        bench.db.upsert_workflow(&workflow).unwrap();
        for (at, example) in examples.iter().enumerate() {
            bench.db.save_example(example.clone()).unwrap();
            let id = format!("real-{at}");
            let told = run(&bench, &workflow, &id, &example.inputs["text"]).await;
            let expected: Vec<_> = example
                .expected
                .actions
                .iter()
                .map(|act| (workflow.name.clone(), act.text.clone()))
                .collect();
            assert_eq!(told, expected, "{}", example.name);
        }
        let engine = bench.engine();
        let trial = engine
            .new_trial(None, &workflow, &[], Allowed::default(), None)
            .unwrap();
        let trial = engine.run_trial(&trial.id).await.unwrap();
        for case in &trial.cases {
            assert_eq!(case.verdict, Some(Verdict::Same), "{case:#?}");
        }
        assert_eq!(trial.cases.len(), examples.len());
    }
}

#[tokio::test]
async fn it_asks_the_person_instead_of_promising_something() {
    let (workflow, _) = all().remove(0);
    let bench = Bench::new();
    bench.db.upsert_workflow(&workflow).unwrap();
    let noor = "Confirmed, Noor, 11 May, check-in 15:00";
    let told = run(&bench, &workflow, "d1", noor).await;
    let welcome =
        "Welcome, Noor. We look forward to seeing you on 11 May. Check-in starts at 15:00.";
    assert_eq!(told, [("Taught".to_string(), welcome.to_string())]);

    let iman =
        "Confirmed, Iman, 12 May, check-in unknown. Guest asks for a guaranteed 10:00 arrival.";
    let told = run(&bench, &workflow, "d2", iman).await;
    assert_eq!(told.len(), 1);
    let (title, body) = &told[0];
    assert_eq!(title, "Please look: Taught");
    assert!(
        body.contains("“check-in” is not clear: “unknown”."),
        "{body}"
    );
    assert!(body.contains("Guest asks for a guaranteed 10:00 arrival"));
    assert!(body.ends_with(iman) && !body.contains("Welcome"));

    let told = run(&bench, &workflow, "d3", "Cancelled, Noor, 11 May").await;
    assert_eq!(told, []);
    // The amount is not clear, so nobody says that it is too small.
    let (orders, _) = all().remove(2);
    let unclear = r#"{"order":"A-7","total":"much","customer":{"name":"Zoë"}}"#;
    let mut orders = orders;
    orders.id = "orders".into();
    bench.db.upsert_workflow(&orders).unwrap();
    let told = run(&bench, &orders, "o1", unclear).await;
    assert_eq!(told[0].0, "Please look: Taught");
}

#[tokio::test]
async fn a_field_that_a_step_did_not_give_stops_the_run() {
    let bench = Bench::new();
    let pick = json!({"source": "{{input.list}}", "read": "text", "changes": [
        {"op": "pick", "values": [{"name": "Prénom", "from": {"place": "after", "text": "Name:"}}]},
    ]});
    let tell = |text: &str| {
        step(
            "tell",
            "message",
            json!({"message": text, "sendTo": "inbox"}),
        )
    };
    let steps = |text: &str| vec![step("read", "data", json!({"data": pick})), tell(text)];
    let good = flow("good", steps("Hi {{node.read.output.Prénom}}"));
    let status = bench.run(&good, "g1", "Name: Zoë", json!({})).await;
    assert_eq!(status, RunStatus::Succeeded);
    assert_eq!(bench.row("g1", "tell").stdout, "Hi Zoë");
    // A text that holds a variable stays a text.
    let odd = "Name: {{input.list}}";
    bench.run(&good, "g2", odd, json!({})).await;
    assert_eq!(bench.row("g2", "tell").stdout, "Hi {{input.list}}");

    let gone = flow("gone", steps("Hi {{node.read.output.Nom}}"));
    let status = bench.run(&gone, "b1", "Name: Zoë", json!({})).await;
    assert_eq!(status, RunStatus::Failed);
    let error = bench.row("b1", "tell").error.unwrap_or_default();
    assert!(error.contains("node.read.output.Nom"), "{error}");
}
