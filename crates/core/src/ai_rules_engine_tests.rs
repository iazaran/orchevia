//! The rules of a workflow in real runs, with programs and a small web server
//! that stand in for the AIs and keep every question that they got.

use crate::ai_rules::before_task;
use crate::answer_language_engine_tests::Ai;
use crate::db::RunStatus;
use crate::examples::tests::tried;
use crate::plain_steps_tests::{flow, serve, step, Bench};
use crate::run_controls::changed_steps;
use crate::workflow::Workflow;
use serde_json::{json, Value};

const RULES: &str = "Write short sentences. The list is {{input.list}}.";
const FILLED: &str = "Write short sentences. The list is salt.";

/// One AI step after the other, with these settings, and the rules.
fn asks(bench: &Bench, rules: &str, steps: &[Value]) -> Workflow {
    let steps = steps.iter().enumerate().map(|(at, more)| {
        let task = format!("Do work {}.", at + 1);
        let mut config = json!({ "agentProfileId": "writer", "prompt": task });
        for (key, value) in more.as_object().unwrap() {
            config[key] = value.clone();
        }
        step(&format!("s{}", at + 1), "agent", config)
    });
    let mut workflow = flow("w", steps.collect());
    workflow.defaults = serde_json::from_value(json!({ "aiRules": rules })).unwrap();
    assert_eq!(crate::workflow::validate_workflow(&workflow), []);
    bench.db.upsert_workflow(&workflow).unwrap();
    workflow
}

fn whole(task: &str) -> String {
    before_task(Some(FILLED), task)
}

#[tokio::test]
async fn every_ai_step_gets_them_before_its_task_and_one_leaves_them_out() {
    let bench = Bench::new();
    let ai = Ai::new(&bench, "writer", &["One.", "Two."], json!({}));
    let skips = json!({"skipAiRules": true});
    let workflow = asks(&bench, RULES, &[json!({}), skips]);
    let ended = bench.run(&workflow, "r1", "salt", json!({})).await;
    assert_eq!(ended, RunStatus::Succeeded);
    let asked = ai.asked();
    assert!(asked[0].starts_with(&whole("Do work 1.")), "{}", asked[0]);
    assert!(asked[1].starts_with("Do work 2."), "{}", asked[1]);
    assert!(!asked[1].contains("short sentences"));

    // The preview before a run shows the same.
    let inputs = [("list".to_string(), "salt".to_string())].into();
    let shown = |id: &str| {
        let (shown, _) = crate::engine::preview(&bench.db, &workflow, id, &inputs, false).unwrap();
        shown.text
    };
    assert!(shown("s1").starts_with(&whole("Do work 1.")));
    assert!(!shown("s2").contains("short sentences"));
}

#[tokio::test]
async fn an_ai_service_and_the_ai_that_steps_in_get_them_too() {
    let bench = Bench::new();
    let delta = json!({"choices": [{"delta": {"content": "Done."}}]});
    let stop = json!({"choices": [{"delta": {}, "finish_reason": "stop"}]});
    let answer = format!("data: {delta}\n\ndata: {stop}\n\n");
    let (base, served) = serve(&[("200 OK", &answer)]);
    let service = json!({
        "id": "service", "name": "service", "adapter": "direct", "model": "tiny",
        "permissionLevel": "cliSettings",
        "connection": {"service": "ollama", "address": base},
    });
    let service = serde_json::from_value(service).unwrap();
    bench.db.upsert_agent_profile(&service).unwrap();
    let first = Ai::new(&bench, "writer", &[], json!({"secondChoice": "service"}));
    let workflow = asks(&bench, RULES, &[json!({})]);
    let ended = bench.run(&workflow, "r1", "salt", json!({})).await;
    assert_eq!(ended, RunStatus::Succeeded, "{:?}", bench.row("r1", "s1"));
    assert!(first.asked()[0].starts_with(&whole("Do work 1.")));
    let request = served.join().unwrap().remove(0);
    let sent = serde_json::to_string(&whole("Do work 1.")).unwrap();
    assert!(request.contains(sent.trim_matches('"')), "{request}");
}

#[tokio::test]
async fn the_ai_that_checks_an_answer_only_hears_that_there_were_rules() {
    let bench = Bench::new();
    let opinion = |points: Value| {
        let points = json!({ "points": points });
        format!("I looked.\n\n```orchevia-opinion\n{points}\n```")
    };
    let against = opinion(json!([{
        "says": "disagrees", "words": "Salt and pepper", "why": "Only salt is on the list.",
        "quote": "Do work 1.", "instead": "Salt",
    }]));
    let defends = json!({"points": [{
        "point": 1, "does": "defends", "why": "The list is the rule.", "quote": "The list is salt.",
    }]});
    let defends = format!("```orchevia-reply\n{defends}\n```");
    let agrees = opinion(json!([{
        "point": 1, "says": "agrees", "words": "Salt and pepper", "why": "It was right.",
        "quote": "Do work 1.", "instead": "",
    }]));
    let writer = Ai::new(&bench, "writer", &["Salt and pepper.", &defends], json!({}));
    let checker = Ai::new(&bench, "checker", &[&against, &agrees], json!({}));
    let look = json!({"secondOpinion": {"by": ["checker"]}});
    let workflow = asks(&bench, RULES, std::slice::from_ref(&look));
    let ended = bench.run(&workflow, "r1", "salt", json!({})).await;
    assert_eq!(ended, RunStatus::Succeeded);
    for question in checker.asked() {
        for rule in ["Write short sentences", "The list is"] {
            assert!(!question.contains(rule), "{question}");
        }
        assert!(question.contains("rules of the workflow that you do not see"));
    }
    let again = &checker.asked()[1];
    assert!(
        again.contains("defends its answer with a rule that you do not see"),
        "{again}"
    );
    // Whoever wrote the answer keeps to them, and a quote from them counts.
    let reply = &writer.asked()[1];
    assert!(reply.contains(FILLED), "{reply}");
    let about: Value = serde_json::from_str(&bench.row("r1", "s1").structured_json).unwrap();
    let points = &about[crate::second_opinion::KEY]["points"];
    assert_eq!(points[0]["reply"]["does"], "defends", "{about:#}");

    // Without rules nobody hears of any.
    let checker = Ai::new(&bench, "checker", &[&opinion(json!([]))], json!({}));
    let _writer = Ai::new(&bench, "writer", &["Salt."], json!({}));
    let workflow = asks(&bench, "", &[look]);
    bench.run(&workflow, "r2", "salt", json!({})).await;
    assert!(!checker.asked()[0].contains("that you do not see, for example"));
}

#[tokio::test]
async fn private_words_in_them_are_hidden_like_in_a_task() {
    let bench = Bench::new();
    let ai = Ai::new(&bench, "writer", &["Done."], json!({}));
    let rules = "Send questions to {{input.list}}.";
    let mut workflow = asks(&bench, rules, &[json!({})]);
    let privacy = json!({"mayLeave": "hide", "openFiles": true});
    crate::private_mode::set_own(&mut workflow, serde_json::from_value(privacy).unwrap());
    let address = "camille@example.com";
    let ended = bench.run(&workflow, "r1", address, json!({})).await;
    assert_eq!(ended, RunStatus::Succeeded);
    let question = &ai.asked()[0];
    assert!(question.contains("Send questions to "), "{question}");
    assert!(!question.contains(address), "{question}");
}

#[tokio::test]
async fn an_example_asks_again_when_they_changed() {
    let bench = Bench::new();
    let answers = ["One.", "Two.", "Three."];
    let ai = Ai::new(&bench, "writer", &answers, json!({}));
    let skips = json!({"skipAiRules": true});
    let before = asks(&bench, RULES, &[json!({}), skips.clone()]);
    bench.run(&before, "r1", "salt", json!({})).await;
    bench.engine().keep_example("r1").unwrap();
    assert_eq!(ai.asked().len(), 2);
    let now = asks(&bench, "Write long sentences.", &[json!({}), skips]);
    let allowed = crate::examples::Allowed {
        ask: true,
        ..Default::default()
    };
    tried(&bench, &before, &now, allowed).await;
    // Only the step that gets them has another question now.
    let asked = ai.asked();
    assert_eq!(asked.len(), 3, "{asked:#?}");
    assert!(asked[2].contains("Write long sentences."));
}

#[test]
fn only_the_steps_that_get_them_are_changed_by_them() {
    let bench = Bench::new();
    let steps = [json!({}), json!({"skipAiRules": true})];
    let before = asks(&bench, RULES, &steps);
    let now = asks(&bench, "Write long sentences.", &steps);
    let changed = |before: &Workflow, now: &Workflow| {
        let mut ids: Vec<_> = changed_steps(before, now).into_iter().collect();
        ids.sort();
        ids
    };
    assert_eq!(changed(&before, &now), ["s1"]);
    let mut none = before.clone();
    none.defaults = None;
    assert_eq!(changed(&before, &none), ["s1"]);
    // Another folder still holds for all of them.
    let mut moved = before.clone();
    if let Some(defaults) = &mut moved.defaults {
        defaults.repo_dir = Some("/work".into());
    }
    assert_eq!(changed(&before, &moved).len(), 4);
}

#[test]
fn a_text_of_somebody_else_in_them_is_known_as_one() {
    let bench = Bench::new();
    let mut workflow = asks(&bench, "Keep to this: {{input.list}}", &[json!({})]);
    workflow.inputs = vec![serde_json::from_value(json!({"name": "list"})).unwrap()];
    let origins = |workflow: &Workflow| {
        crate::outside::Origins::of_ai(workflow, &["list".to_string()]).get("node.s1")
    };
    assert_eq!(origins(&workflow), Some(crate::outside::Outside::Told));
    workflow.nodes[1].config.skip_ai_rules = Some(true);
    assert_eq!(origins(&workflow), None);
    assert!(!crate::scheduler::workflow_consumes_input(
        &workflow, "list"
    ));
    workflow.nodes[1].config.skip_ai_rules = None;
    assert!(crate::scheduler::workflow_consumes_input(&workflow, "list"));
}
