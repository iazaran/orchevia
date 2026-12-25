//! What a test on past work may do outside, whose answer it takes, and that it
//! never says more than it knows. The rest of it is in `examples_tests.rs`.

use crate::agents::AgentProfile;
use crate::business_engine_tests::{act, draft, pennylane};
use crate::db::RunStatus;
use crate::examples::tests::{inputs, saved, tell, think, tried, Ai, ASK, FREE};
use crate::examples::{Allowed, Case, Example, Steps, Trial, TrialState, Verdict};
use crate::plain_steps_tests::{flow, serve, step, Bench};
use crate::workflow::Workflow;
use serde_json::{json, Value};
use std::collections::{BTreeSet, HashMap};

const READ: Allowed = Allowed {
    ask: false,
    read: true,
    steps: None,
};

fn whys(case: &Case) -> Vec<(&str, &str)> {
    let now = case.now.as_ref().unwrap();
    let whys = now.untested.iter();
    whys.map(|one| (one.node_id.as_str(), one.why.as_str()))
        .collect()
}

async fn allowed(bench: &Bench, trial: &Trial, allowed: Allowed) -> Trial {
    let engine = bench.engine();
    engine.allow_trial(&trial.id, allowed).unwrap();
    engine.run_trial(&trial.id).await.unwrap()
}

// -- Outside -------------------------------------------------------------------

#[tokio::test]
async fn no_app_is_asked_for_a_name_before_the_person_allows_it() {
    let bench = Bench::new();
    let (stand, _invoices) = pennylane(&bench);
    let customer = "Boulangerie Martin";
    let before = saved(&bench, vec![draft(customer)], &["list"]);
    let given = inputs(&[("list", "complet")]);
    assert_eq!(
        bench.go(&before, "real", &given).await,
        RunStatus::Succeeded
    );
    bench.engine().keep_example("real").unwrap();
    let asked = stand.asked().len();

    // Nothing is another one: the answer of then is enough.
    let trial = tried(&bench, &before, &before, FREE).await;
    assert_eq!(trial.cases[0].verdict, Some(Verdict::Same), "{trial:#?}");
    assert_eq!(stand.asked().len(), asked);

    let mut now = before.clone();
    let action = now.nodes[1].config.app_action.as_mut().unwrap();
    action.fields.insert("date".into(), "2026-12-29".into());
    let trial = tried(&bench, &before, &now, FREE).await;
    let case = &trial.cases[0];
    assert_eq!(stand.asked().len(), asked, "{:?}", stand.asked());
    assert_eq!(case.verdict, Some(Verdict::Untested), "{case:#?}");
    assert_eq!(whys(case), [("make", "It reads something else now.")]);
    // What is known is shown all the same.
    assert!(case.changes.iter().any(|one| {
        let now = one.now.as_deref().unwrap_or("");
        now.contains("2026-12-29")
    }));

    let trial = allowed(&bench, &trial, READ).await;
    let case = &trial.cases[0];
    assert_eq!(case.verdict, Some(Verdict::Different), "{case:#?}");
    let new = stand.asked().split_off(asked);
    assert!(!new.is_empty());
    assert!(new.iter().all(|one| one.method == "GET"), "{new:?}");
}

/// The first AI is asked, and what it says leads to somebody else.
fn two_ways(ways: &str) -> Workflow {
    let other = json!({"agentProfileId": "other", "prompt": "Mail: {{input.guest}}"});
    let mut workflow = flow("w", vec![think(ways)]);
    let more = json!({
        "nodes": [
            {"id": "kind", "type": "condition", "position": {"x": 0, "y": 0}, "config": {"condition": {
                "logic": "and", "clauses": [
                    {"left": "node.think.output", "op": "contains", "right": "invoice"}]}}},
            {"id": "other", "type": "agent", "position": {"x": 0, "y": 0}, "config": other},
        ],
        "edges": [
            {"id": "a", "source": "think", "target": "kind"},
            {"id": "b", "source": "kind", "target": "end", "label": "true"},
            {"id": "c", "source": "kind", "target": "other", "label": "false"},
            {"id": "d", "source": "other", "target": "end"},
        ],
    });
    let nodes: Vec<crate::workflow::Node> = serde_json::from_value(more["nodes"].clone()).unwrap();
    workflow.nodes.extend(nodes);
    workflow.edges.retain(|edge| edge.source != "think");
    let edges: Vec<crate::workflow::Edge> = serde_json::from_value(more["edges"].clone()).unwrap();
    workflow.edges.extend(edges);
    workflow.inputs = serde_json::from_value(json!([{"name": "guest", "required": true}])).unwrap();
    assert_eq!(crate::workflow::validate_workflow(&workflow), []);
    workflow
}

#[tokio::test]
async fn a_yes_for_one_ai_is_none_for_another_that_comes_up_later() {
    let bench = Bench::new();
    let first = Ai::new(&bench);
    let other = Ai::new(&bench);
    let mut profile = bench.db.get_agent_profile("writer").unwrap().unwrap();
    profile.id = "other".into();
    profile.name = "Other".into();
    bench.db.upsert_agent_profile(&profile).unwrap();
    // `Ai::new` saves the same AI twice, so the step has the first one again.
    let program = first.program();
    profile.id = "writer".into();
    profile.executable = Some(program);
    bench.db.upsert_agent_profile(&profile).unwrap();

    let before = two_ways("invoice {{input.guest}}");
    bench.db.upsert_workflow(&before).unwrap();
    let given = inputs(&[("guest", "Noor")]);
    assert_eq!(
        bench.go(&before, "real", &given).await,
        RunStatus::Succeeded
    );
    let example = bench.engine().keep_example("real").unwrap();
    assert_eq!((first.calls(), other.calls()), (1, 0));
    let now = two_ways("letter {{input.guest}}");

    let trial = tried(&bench, &before, &now, FREE).await;
    // The way to the end has no other AI, so only the first one is named.
    assert!(whys(&trial.cases[0]).contains(&("think", "The AI is asked something else now.")));
    assert!(whys(&trial.cases[0]).iter().all(|(id, _)| *id != "other"));

    let steps = Steps::from([(example.id.clone(), BTreeSet::from(["think".into()]))]);
    let yes = Allowed {
        steps: Some(steps),
        ..ASK
    };
    let trial = allowed(&bench, &trial, yes).await;
    let case = &trial.cases[0];
    assert_eq!((first.calls(), other.calls()), (2, 0));
    assert_eq!(case.verdict, Some(Verdict::Untested), "{case:#?}");
    assert_eq!(
        whys(case),
        [("other", "The AI is asked something else now.")]
    );

    // A yes without names is one for what is open now.
    let trial = allowed(&bench, &trial, ASK).await;
    assert_eq!((first.calls(), other.calls()), (2, 1));
    assert_eq!(
        trial.cases[0].verdict,
        Some(Verdict::Different),
        "{trial:#?}"
    );
}

#[tokio::test]
async fn two_that_allow_a_test_at_the_same_time_start_it_once() {
    let bench = Bench::new();
    let _ai = Ai::new(&bench);
    let steps = vec![think("{{input.guest}}"), tell("{{node.think.output}}")];
    let before = saved(&bench, steps, &["guest"]);
    bench
        .go(&before, "real", &inputs(&[("guest", "Noor")]))
        .await;
    bench.engine().keep_example("real").unwrap();
    let mut now = before.clone();
    now.nodes[1].config.prompt = Some("friend {{input.guest}}".into());
    let trial = tried(&bench, &before, &now, FREE).await;

    let all = std::sync::Barrier::new(8);
    let started = std::thread::scope(|scope| {
        let tries: Vec<_> = (0..8)
            .map(|_| {
                scope.spawn(|| {
                    let engine = bench.engine();
                    all.wait();
                    engine.allow_trial(&trial.id, ASK)
                })
            })
            .collect();
        let tries = tries.into_iter().map(|one| one.join().unwrap());
        tries.filter(Result::is_ok).count()
    });
    assert_eq!(started, 1);
}

#[tokio::test]
async fn a_test_that_goes_on_after_a_stop_has_one_worker() {
    let bench = Bench::new();
    let ai = Ai::new(&bench);
    let steps = vec![think("{{input.guest}}"), tell("{{node.think.output}}")];
    let before = saved(&bench, steps, &["guest"]);
    for guest in ["Noor", "Ada", "Bo", "Cy", "Di"] {
        bench.go(&before, guest, &inputs(&[("guest", guest)])).await;
        bench.engine().keep_example(guest).unwrap();
    }
    let mut now = before.clone();
    now.nodes[1].config.prompt = Some("friend {{input.guest}}".into());
    let engine = bench.engine();
    let trial = engine.new_trial(None, &now, &[], ASK, None).unwrap();
    let old = trial.clone();
    assert_eq!(ai.calls(), 5);
    engine.stop_trial(&trial.id).unwrap();
    let on = engine.allow_trial(&trial.id, ASK).unwrap();
    assert_eq!((old.round, on.round), (0, 1));
    // The worker of the first time still holds what it began with.
    let late = engine.work_on(&old).await.unwrap();
    assert_eq!(late.state, TrialState::Running);
    assert_eq!(ai.calls(), 5);
    let done = engine.run_trial(&trial.id).await.unwrap();
    assert_eq!((done.state, ai.calls()), (TrialState::Done, 10));
}

// -- Whose answer it is ----------------------------------------------------------

#[tokio::test]
async fn an_answer_belongs_to_the_ai_as_it_was_when_it_answered() {
    let bench = Bench::new();
    let ai = Ai::new(&bench);
    let steps = vec![think("{{input.guest}}"), tell("{{node.think.output}}")];
    let workflow = saved(&bench, steps, &["guest"]);
    let given = inputs(&[("guest", "Noor")]);
    bench.go(&workflow, "real", &given).await;
    let model = |model: Option<&str>| {
        let mut profile = bench.db.get_agent_profile("writer").unwrap().unwrap();
        profile.model = model.map(Into::into);
        bench.db.upsert_agent_profile(&profile).unwrap();
    };
    // The next day it has another model, and then the run becomes an example.
    model(Some("large"));
    let example = bench.engine().keep_example("real").unwrap();
    let trial = tried(&bench, &workflow, &workflow, FREE).await;
    let case = &trial.cases[0];
    assert_eq!(case.verdict, Some(Verdict::Untested), "{case:#?}");
    assert_eq!(whys(case)[0].0, "think");
    model(None);
    let trial = tried(&bench, &workflow, &workflow, FREE).await;
    assert_eq!(trial.cases[0].verdict, Some(Verdict::Same));
    assert_eq!(ai.calls(), 1);

    // A run of an earlier version did not note it. The AI was saved again
    // since, so nobody knows.
    let forget = |run: &str| {
        let conn = bench.db.connection().unwrap();
        let sql = "UPDATE node_results SET structured_json = json_remove(structured_json, '$.askedAi') WHERE run_id = ?1";
        conn.execute(sql, [run]).unwrap();
    };
    bench.db.delete_example(&example.id).unwrap();
    forget("real");
    let example = bench.engine().keep_example("real").unwrap();
    let trial = tried(&bench, &workflow, &workflow, FREE).await;
    assert_eq!(trial.cases[0].verdict, Some(Verdict::Untested));
    bench.db.delete_example(&example.id).unwrap();
    // With an AI that nobody touched since, it is known.
    bench.go(&workflow, "later", &given).await;
    forget("later");
    bench.engine().keep_example("later").unwrap();
    let trial = tried(&bench, &workflow, &workflow, FREE).await;
    assert_eq!(trial.cases[0].verdict, Some(Verdict::Same));
}

#[tokio::test]
async fn the_answer_of_a_second_choice_is_none_of_the_first_ai() {
    let bench = Bench::new();
    let ai = Ai::new(&bench);
    let mut first: AgentProfile = bench.db.get_agent_profile("writer").unwrap().unwrap();
    first.id = "first".into();
    first.name = "First".into();
    first.executable = Some("/nowhere/stand-in/claude".into());
    first.second_choice = Some("writer".into());
    first.model = Some("large".into());
    bench.db.upsert_agent_profile(&first).unwrap();
    let mut asks = think("{{input.guest}}");
    asks["config"]["agentProfileId"] = json!("first");
    let steps = vec![asks, tell("{{node.think.output}}")];
    let workflow = saved(&bench, steps, &["guest"]);
    let given = inputs(&[("guest", "Noor")]);
    assert_eq!(
        bench.go(&workflow, "real", &given).await,
        RunStatus::Succeeded
    );
    assert_eq!(ai.calls(), 1);
    bench.engine().keep_example("real").unwrap();
    let trial = tried(&bench, &workflow, &workflow, FREE).await;
    let case = &trial.cases[0];
    assert_eq!(case.verdict, Some(Verdict::Untested), "{case:#?}");
    // The one that really wrote it is that AI, whoever names it.
    let mut direct = workflow.clone();
    direct.nodes[1].config.agent_profile_id = Some("writer".into());
    let trial = tried(&bench, &workflow, &direct, FREE).await;
    assert_eq!(trial.cases[0].verdict, Some(Verdict::Same), "{trial:#?}");
    assert_eq!(ai.calls(), 1);
}

// -- What went wrong, and what an app gave ----------------------------------------

#[tokio::test]
async fn an_action_that_failed_then_fails_in_the_test_too() {
    let bench = Bench::new();
    let (base, asked_there) = serve(&[("500 Internal Server Error", "Closed today")]);
    let post = step(
        "post",
        "http",
        json!({"http": {"method": "post", "url": format!("{base}/orders"),
            "body": {"type": "json", "text": "{\"a\": 1}"}}}),
    );
    let workflow = saved(&bench, vec![post, tell("It is ordered")], &[]);
    let none = HashMap::new();
    assert_eq!(bench.go(&workflow, "real", &none).await, RunStatus::Failed);
    asked_there.join().unwrap();
    let kept = bench.engine().keep_example("real").unwrap();
    assert_eq!(kept.expected.actions, []);

    let trial = tried(&bench, &workflow, &workflow, FREE).await;
    let case = &trial.cases[0];
    let now = case.now.as_ref().unwrap();
    assert_eq!(now.actions, [], "{case:#?}");
    assert!(now.problem.contains("It failed then too."), "{now:#?}");
    assert!(now.problem.contains("500"), "{now:#?}");
    assert_eq!(case.verdict, Some(Verdict::Broken));

    // The same from a file, where only the step says whose answer it is.
    let example = bench.db.example(&kept.id).unwrap().unwrap();
    let gone = bench.engine().go_free(&workflow, &example, true).await;
    let gone = gone.unwrap();
    assert_eq!(gone.outcome.actions, []);
    assert!(gone.outcome.problem.contains("It failed then too."));
}

#[tokio::test]
async fn later_steps_get_the_named_values_that_an_app_gave_then() {
    let bench = Bench::new();
    let (stand, _invoices) = pennylane(&bench);
    let steps = vec![
        act(
            "find",
            "pennylane",
            "find-customer",
            json!({"name": "Boulangerie Martin"}),
        ),
        draft("Boulangerie Martin"),
        tell("Customer {{node.find.id}}, draft {{node.make.id}}"),
    ];
    let workflow = saved(&bench, steps, &["list"]);
    let given = inputs(&[("list", "complet")]);
    assert_eq!(
        bench.go(&workflow, "real", &given).await,
        RunStatus::Succeeded
    );
    let kept = bench.engine().keep_example("real").unwrap();
    assert!(kept.expected.text.contains("Customer 12, draft "));
    let asked = stand.asked().len();
    let trial = tried(&bench, &workflow, &workflow, FREE).await;
    assert_eq!(trial.cases[0].verdict, Some(Verdict::Same), "{trial:#?}");

    // The answers as a file has them: the values, and not whose they are.
    let example = bench.db.example(&kept.id).unwrap().unwrap();
    let engine = bench.engine();
    let gone = engine.go_free(&workflow, &example, false).await.unwrap();
    for answer in &gone.answers {
        let app = &answer.result.structured["app"];
        assert!(!app["values"].is_null(), "{answer:#?}");
        let whose: Value = json!([app["account"], app["company"]]);
        assert_eq!(whose, json!([null, null]));
    }
    let file = Example {
        answers: gone.answers,
        ..example
    };
    let id = bench.db.save_example(file).unwrap().id;
    let file = bench.db.example(&id).unwrap().unwrap();
    let gone = engine.go_free(&workflow, &file, true).await.unwrap();
    assert_eq!(gone.outcome.text, kept.expected.text);
    assert_eq!(gone.outcome.untested, []);
    assert_eq!(stand.asked().len(), asked);
}

/// A step of a file whose answer is not in it asks no app either.
#[tokio::test]
async fn a_test_from_a_file_says_which_name_nobody_looked_up() {
    let bench = Bench::new();
    let (stand, _invoices) = pennylane(&bench);
    let workflow = saved(&bench, vec![draft("Boulangerie Martin")], &["list"]);
    let example: Example = serde_json::from_value(json!({
        "id": "", "workflowId": "w", "name": "Noor", "inputs": {"list": "complet"},
        "at": "2026-12-24T12:00:00Z", "zone": 0, "expected": {},
    }))
    .unwrap();
    let id = bench.db.save_example(example).unwrap().id;
    let example = bench.db.example(&id).unwrap().unwrap();
    let engine = bench.engine();
    let gone = engine.go_free(&workflow, &example, true).await.unwrap();
    assert!(gone.outcome.untested[0].why.contains("asks no app"));
    assert_eq!(stand.asked().len(), 0);
}
