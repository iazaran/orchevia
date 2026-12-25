//! What a test on past work may do outside, whose answer it takes, and that it
//! never says more than it knows. The rest of it is in `examples_tests.rs`.

use crate::agents::AgentProfile;
use crate::business_engine_tests::{act, draft, pennylane};
use crate::db::RunStatus;
use crate::examples::tests::{inputs, saved, seen, tell, think, tried, Ai, ASK, FREE};
use crate::examples::{Allowed, Case, Example, Steps, Trial, TrialState, Verdict};
use crate::notify::Received;
use crate::plain_steps_tests::{flow, serve, step, Bench};
use crate::sending_tests::Services;
use crate::workflow::{Workflow, WorkflowInput};
use serde_json::{json, Value};
use std::collections::{BTreeSet, HashMap};

const READ: Allowed = Allowed {
    ask: false,
    read: true,
    steps: None,
    ais: None,
};

fn whys(case: &Case) -> Vec<(&str, &str)> {
    let now = case.now.as_ref().unwrap();
    let whys = now.untested.iter();
    whys.map(|one| (one.node_id.as_str(), one.why.as_str()))
        .collect()
}

async fn allowed(bench: &Bench, trial: &Trial, allowed: Allowed) -> Trial {
    let engine = bench.engine();
    let trial = engine.allow_trial(&trial.id, seen(bench, allowed)).unwrap();
    engine.run_trial(&trial).await.unwrap()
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
                    engine.allow_trial(&trial.id, seen(&bench, ASK))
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
    let trial = engine
        .new_trial(None, &now, &[], seen(&bench, ASK), None)
        .unwrap();
    let old = trial.clone();
    assert_eq!(ai.calls(), 5);
    engine.stop_trial(&trial.id).unwrap();
    let on = engine.allow_trial(&trial.id, seen(&bench, ASK)).unwrap();
    assert_eq!((old.round, on.round), (0, 1));
    // The worker of the first time still holds what it began with.
    let late = engine.run_trial(&old).await.unwrap();
    assert_eq!(late.state, TrialState::Running);
    assert_eq!(ai.calls(), 5);
    let done = engine.run_trial(&on).await.unwrap();
    assert_eq!((done.state, ai.calls()), (TrialState::Done, 10));
}

/// The app starts a worker for each time that the person lets a test go on. The
/// first one can be so late that it only begins after the second one started.
#[tokio::test]
async fn a_worker_that_begins_late_leaves_the_work_to_the_next_one() {
    let bench = Bench::new();
    let ai = Ai::new(&bench);
    let steps = vec![think("{{input.guest}}"), tell("{{node.think.output}}")];
    let before = saved(&bench, steps, &["guest"]);
    for guest in ["Noor", "Ada", "Bo"] {
        bench.go(&before, guest, &inputs(&[("guest", guest)])).await;
        bench.engine().keep_example(guest).unwrap();
    }
    let mut now = before.clone();
    now.nodes[1].config.prompt = Some("friend {{input.guest}}".into());
    let engine = bench.engine();
    let first = engine
        .new_trial(None, &now, &[], seen(&bench, ASK), None)
        .unwrap();
    engine.stop_trial(&first.id).unwrap();
    let next = engine.allow_trial(&first.id, seen(&bench, ASK)).unwrap();
    let (late, done) = tokio::join!(engine.run_trial(&first), engine.run_trial(&next));
    assert_eq!(
        (late.is_ok(), done.unwrap().state),
        (true, TrialState::Done)
    );
    assert_eq!(ai.calls(), 6);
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

// -- Files and tables -----------------------------------------------------------

fn untouched(table: &str) -> Value {
    step(
        "keep",
        "file",
        json!({"file": {"action": "record", "path": table, "text": "{{input.list}}",
        "records": {"fields": [
            {"name": "Supplier", "type": "text", "key": true},
            {"name": "Number", "type": "text", "key": true},
        ]}}}),
    )
}

#[tokio::test]
async fn no_table_is_opened_before_the_person_allows_it() {
    let bench = Bench::new();
    let dir = tempfile::tempdir().unwrap();
    let root = crate::paths::real(dir.path()).unwrap();
    let table = |name: &str| crate::paths::with_slashes(&root.join(name));
    // This one has the row already.
    std::fs::write(root.join("other.csv"), "Supplier,Number\nPine,7\n").unwrap();
    let steps = |path: &str| vec![untouched(&table(path)), tell("{{node.keep.summary}}")];
    let before = saved(&bench, steps("first.csv"), &["list"]);
    let given = inputs(&[("list", r#"[{"supplier": "Pine", "number": "7"}]"#)]);
    assert_eq!(
        bench.go(&before, "real", &given).await,
        RunStatus::Succeeded
    );
    let kept = bench.engine().keep_example("real").unwrap();

    let now = saved(&bench, steps("other.csv"), &["list"]);
    let trial = tried(&bench, &before, &now, FREE).await;
    let case = &trial.cases[0];
    assert_eq!(case.was, Some(Verdict::Same), "{case:#?}");
    assert_eq!(case.verdict, Some(Verdict::Untested), "{case:#?}");
    assert_eq!(whys(case)[0], ("keep", "It reads something else now."));
    let trial = allowed(&bench, &trial, READ).await;
    let now = trial.cases[0].now.as_ref().unwrap();
    assert_eq!(now.untested, [], "{now:#?}");
    assert!(now.text.contains("1 was already there"), "{now:#?}");

    // A comparison with n8n opens nothing at all.
    bench.db.delete_example(&kept.id).unwrap();
    let from: Example = serde_json::from_value(json!({
        "id": "", "workflowId": "w", "name": "Execution 12", "inputs": given,
        "at": "2026-12-01T08:00:00Z", "enabled": true, "expected": {},
        "fromN8n": {"steps": [{"nodeId": "keep", "name": "Sheet", "ran": true}]},
    }))
    .unwrap();
    bench.db.save_example(from).unwrap();
    let trial = tried(&bench, &before, &trial.workflow, READ).await;
    let why = whys(&trial.cases[0])[0];
    assert_eq!(why.0, "keep");
    assert!(why.1.contains("opens none"), "{why:?}");
}

/// A run that added one row, and a test of the step as it is now.
struct Kept {
    bench: Bench,
    dir: tempfile::TempDir,
    before: Workflow,
}

impl Kept {
    async fn new() -> Self {
        let (bench, dir) = (Bench::new(), tempfile::tempdir().unwrap());
        let mut one = Self {
            bench,
            dir,
            before: flow("w", Vec::new()),
        };
        std::fs::write(one.file(), "Supplier,Number\nOak,1\n").unwrap();
        one.before = one.with(|_| {});
        let given = inputs(&[("list", r#"[{"supplier": "Pine", "number": "7"}]"#)]);
        let run = one.bench.go(&one.before, "real", &given).await;
        assert_eq!(run, RunStatus::Succeeded);
        let example = one.bench.engine().keep_example("real").unwrap();
        let did = example.expected.actions[0].stored.as_deref();
        assert_eq!(did, Some("1 added.\n\nSupplier: Pine · Number: 7"));
        one
    }

    fn file(&self) -> std::path::PathBuf {
        let root = crate::paths::real(self.dir.path()).unwrap();
        root.join("kept.csv")
    }

    fn with(&self, change: impl Fn(&mut Value)) -> Workflow {
        let mut keep = untouched(&crate::paths::with_slashes(&self.file()));
        change(&mut keep["config"]["file"]);
        let steps = vec![keep, tell("{{node.keep.summary}}")];
        saved(&self.bench, steps, &["list"])
    }

    /// Free, and then with the yes to read.
    async fn tried(&self, now: &Workflow) -> (Case, Case) {
        let mut free = tried(&self.bench, &self.before, now, FREE).await;
        let mut read = allowed(&self.bench, &free, READ).await;
        (free.cases.remove(0), read.cases.remove(0))
    }
}

#[tokio::test]
async fn a_changed_records_step_never_takes_the_result_of_the_old_one() {
    let kept = Kept::new().await;
    let rows = std::fs::read_to_string(kept.file()).unwrap();
    assert!(rows.contains("Pine,7"), "{rows}");

    // The same step has the row of its own run still to add.
    let (same, _) = kept.tried(&kept.before).await;
    assert_eq!(same.verdict, Some(Verdict::Same), "{same:#?}");

    let ask = kept.with(|file| file["records"]["ask"] = json!(true));
    let (free, read) = kept.tried(&ask).await;
    assert_eq!(free.was, Some(Verdict::Same), "{free:#?}");
    assert_eq!(free.verdict, Some(Verdict::Untested), "{free:#?}");
    assert_eq!(whys(&free)[0], ("keep", "It reads something else now."));
    assert_eq!(read.verdict, Some(Verdict::Different), "{read:#?}");
    let (then, now) = (&read.then, read.now.as_ref().unwrap());
    assert_eq!(now.untested, []);
    let (added, waits) = (
        "1 added.\n\nSupplier: Pine · Number: 7",
        "1 needs a look.\n\nSupplier: Pine · Number: 7",
    );
    assert_eq!(now.actions[0].stored.as_deref(), Some(waits));
    // The entries are the same, so only that is told.
    assert_eq!(now.actions[0].text, then.actions[0].text);
    let told = &read.changes[0];
    assert_eq!(told.then.as_deref(), Some(added), "{told:#?}");
    assert_eq!(told.now.as_deref(), Some(waits), "{told:#?}");
    assert!(now.text.contains("1 needs a look"), "{now:#?}");
    assert!(!now.text.contains("1 added"), "{now:#?}");

    // Another key: the row of then would be new, as it was.
    let key = kept.with(|file| file["records"]["fields"][1]["key"] = json!(false));
    let (free, read) = kept.tried(&key).await;
    assert_eq!(free.verdict, Some(Verdict::Untested), "{free:#?}");
    assert_eq!(read.verdict, Some(Verdict::Same), "{read:#?}");
    assert_eq!(std::fs::read_to_string(kept.file()).unwrap(), rows);
}

#[tokio::test]
async fn a_table_that_changed_since_the_run_is_not_guessed() {
    const SINCE: &str =
        "Its table was changed since that run, so nobody can tell what it would have done then.";
    let kept = Kept::new().await;
    let ask = kept.with(|file| file["records"]["ask"] = json!(true));
    let rows = std::fs::read_to_string(kept.file()).unwrap();

    // Somebody corrected the row of the run.
    std::fs::write(kept.file(), rows.replace("Pine,7", "Pine,8")).unwrap();
    let (_, read) = kept.tried(&ask).await;
    assert_eq!(read.verdict, Some(Verdict::Untested), "{read:#?}");
    assert_eq!(whys(&read)[0], ("keep", SINCE));

    // A later run added another one. The table of then did not have it.
    std::fs::write(kept.file(), &rows).unwrap();
    let given = inputs(&[("list", r#"[{"supplier": "Elm", "number": "3"}]"#)]);
    let later = kept.bench.go(&kept.before, "later", &given).await;
    assert_eq!(later, RunStatus::Succeeded);
    let (_, read) = kept.tried(&ask).await;
    let now = read.now.as_ref().unwrap();
    assert!(now.text.contains("1 needs a look"), "{now:#?}");

    // Without the run nobody knows which row was its own.
    kept.bench.db.delete_run("real").unwrap();
    let (_, read) = kept.tried(&ask).await;
    assert_eq!(whys(&read)[0], ("keep", SINCE));
}

/// Steps that keep suppliers with a day, and what a run of them gave.
async fn dated(bench: &Bench, table: &str, day: &str) -> (Workflow, impl Fn(Value) -> Workflow) {
    let table = table.to_string();
    let with = move |more: Value| {
        let mut keep = step(
            "keep",
            "file",
            json!({"file": {"action": "record", "path": table, "text": "{{input.list}}",
            "records": {"dates": "dayFirst", "fields": [
                {"name": "Supplier", "type": "text", "key": true},
                {"name": "Date", "type": "date"},
            ]}}}),
        );
        for (name, value) in more.as_object().unwrap() {
            keep["config"]["file"]["records"][name] = value.clone();
        }
        let mut workflow = flow("w", vec![keep, tell("{{node.keep.summary}}")]);
        workflow.inputs = vec![serde_json::from_value(json!({"name": "list"})).unwrap()];
        workflow
    };
    let before = with(json!({}));
    bench.db.upsert_workflow(&before).unwrap();
    let list = json!([{"supplier": "Pine", "date": day}]).to_string();
    let run = bench.go(&before, "real", &inputs(&[("list", &list)])).await;
    assert_eq!(run, RunStatus::Succeeded);
    bench.engine().keep_example("real").unwrap();
    (before, with)
}

#[tokio::test]
async fn a_day_that_is_read_in_another_way_is_not_the_same() {
    let bench = Bench::new();
    let dir = tempfile::tempdir().unwrap();
    let file = crate::paths::real(dir.path()).unwrap().join("kept.csv");
    let table = crate::paths::with_slashes(&file);
    let (before, with) = dated(&bench, &table, "03/04/2026").await;
    let rows = std::fs::read_to_string(&file).unwrap();
    assert!(rows.contains("2026-04-03"), "{rows}");

    let now = with(json!({"dates": "monthFirst"}));
    let trial = tried(&bench, &before, &now, READ).await;
    let case = &trial.cases[0];
    // The entry and the numbers are the same, and the table gets another day.
    assert_eq!(case.now.as_ref().unwrap().text, case.then.text);
    assert_eq!(case.verdict, Some(Verdict::Different), "{case:#?}");
    let [told] = case.changes.as_slice() else {
        panic!("{case:#?}");
    };
    let day = |text: &Option<String>, day: &str| text.as_ref().unwrap().contains(day);
    assert!(day(&told.then, "Date: 2026-04-03"), "{told:?}");
    assert!(day(&told.now, "Date: 2026-03-04"), "{told:?}");

    // Another setting that changes nothing for these entries stays the same.
    let same = with(json!({"decimals": "comma"}));
    let trial = tried(&bench, &before, &same, READ).await;
    assert_eq!(trial.cases[0].verdict, Some(Verdict::Same), "{trial:#?}");
}

#[tokio::test]
async fn a_limit_of_today_is_the_day_of_the_example() {
    let bench = Bench::new();
    let dir = tempfile::tempdir().unwrap();
    let file = crate::paths::real(dir.path()).unwrap().join("kept.csv");
    let table = crate::paths::with_slashes(&file);
    let (before, with) = dated(&bench, &table, "2026-12-02").await;
    let mut example = bench.db.examples_of("w").unwrap().remove(0);
    let now = with(json!({"fields": [
        {"name": "Supplier", "type": "text", "key": true},
        {"name": "Date", "type": "date", "max": "today"},
    ]}));
    for (at, summary) in [
        ("2026-12-01T08:00:00Z", "1 needs a look."),
        // It is the 2nd already where the example comes from.
        ("2026-12-01T20:00:00Z", "1 added."),
        ("2026-12-03T08:00:00Z", "1 added."),
    ] {
        (example.at, example.zone) = (at.parse().unwrap(), Some(300));
        bench.db.save_example(example.clone()).unwrap();
        let trial = tried(&bench, &before, &now, READ).await;
        let case = &trial.cases[0];
        let text = &case.now.as_ref().unwrap().text;
        assert_eq!(text, summary, "{at}: {case:#?}");
    }
}

const SHARED: &str = "Another step of the workflow writes in the same table, so nobody can tell what this one would have done then.";

#[tokio::test]
async fn a_saved_answer_about_a_table_stands_only_after_the_same_steps() {
    let cases: Vec<Value> =
        serde_json::from_str(include_str!("../../../src/test/shared-tables.json")).unwrap();
    for case in cases {
        let bench = Bench::new();
        let dir = tempfile::tempdir().unwrap();
        let root = crate::paths::real(dir.path()).unwrap();
        let flow = |steps: &Value| {
            let steps = steps.as_array().unwrap().iter().map(|one| {
                let [id, table, amount] = [0, 1, 2].map(|at| one[at].as_str().unwrap());
                let table = root.join(format!("{table}.csv"));
                let mut keep = untouched(&crate::paths::with_slashes(&table));
                keep["id"] = json!(id);
                let work = &mut keep["config"]["file"];
                work["text"] =
                    json!(json!([{"supplier": "Pine", "number": "7", "paid": amount}]).to_string());
                let fields = work["records"]["fields"].as_array_mut().unwrap();
                fields.push(json!({"name": "Paid", "type": "text"}));
                keep
            });
            saved(&bench, steps.chain([tell("Done")]).collect(), &[])
        };
        let before = flow(&case["before"]);
        let run = bench.go(&before, "real", &HashMap::new()).await;
        assert_eq!(run, RunStatus::Succeeded);
        bench.engine().keep_example("real").unwrap();
        let trial = tried(&bench, &before, &flow(&case["now"]), READ).await;
        let found = &trial.cases[0];
        let now = found.now.as_ref().unwrap();
        let untested: Vec<_> = (now.untested.iter())
            .map(|one| (one.node_id.as_str(), one.why.as_str()))
            .collect();
        let wanted = case["untested"].as_array().unwrap().iter();
        let wanted: Vec<_> = wanted.map(|id| (id.as_str().unwrap(), SHARED)).collect();
        assert_eq!(untested, wanted, "{}: {found:#?}", case["name"]);
        let verdict = serde_json::to_value(found.verdict).unwrap();
        assert_eq!(verdict, case["verdict"], "{}: {found:#?}", case["name"]);
    }
}

#[tokio::test]
async fn a_workflow_that_a_step_starts_can_write_in_the_table_too() {
    let bench = Bench::new();
    let dir = tempfile::tempdir().unwrap();
    let file = crate::paths::real(dir.path()).unwrap().join("kept.csv");
    let table = crate::paths::with_slashes(&file);
    let keep = |paid: &str, ask: bool| {
        let mut keep = untouched(&table);
        let work = &mut keep["config"]["file"];
        work["text"] =
            json!(json!([{"supplier": "Pine", "number": "7", "paid": paid}]).to_string());
        work["records"]["ask"] = json!(ask);
        let fields = work["records"]["fields"].as_array_mut().unwrap();
        fields.push(json!({"name": "Paid", "type": "text"}));
        keep
    };
    let below = flow("below", vec![keep("100", false)]);
    bench.db.upsert_workflow(&below).unwrap();
    let starts = || step("starts", "workflow", json!({"workflowId": "below"}));
    let steps = |steps: Vec<Value>| saved(&bench, [steps, vec![tell("Done")]].concat(), &[]);
    let before = steps(vec![starts(), keep("200", false)]);
    let run = bench.go(&before, "real", &HashMap::new()).await;
    assert_eq!(run, RunStatus::Succeeded);
    let kept = bench.engine().keep_example("real").unwrap();
    let did = kept
        .expected
        .actions
        .iter()
        .find(|act| act.node_id == "keep");
    let did = did.unwrap().stored.clone().unwrap();
    assert!(did.starts_with("1 needs a look."), "{did}");

    let trial = tried(&bench, &before, &before, READ).await;
    assert_eq!(trial.cases[0].verdict, Some(Verdict::Same), "{trial:#?}");
    for now in [
        vec![keep("200", false), starts()],
        vec![starts(), keep("200", true)],
        vec![keep("200", false)],
    ] {
        let trial = tried(&bench, &before, &steps(now), READ).await;
        assert_eq!(whys(&trial.cases[0]), [("keep", SHARED)], "{trial:#?}");
    }
    // The list of runs is cleared, and with it what the one below did.
    bench.db.clear_finished_runs().unwrap();
    assert!(bench.db.get_run("real").unwrap().is_none());
    let trial = tried(&bench, &before, &before, READ).await;
    assert_eq!(trial.cases[0].verdict, Some(Verdict::Same), "{trial:#?}");
    let trial = tried(&bench, &before, &steps(vec![keep("200", false)]), READ).await;
    assert_eq!(whys(&trial.cases[0]), [("keep", SHARED)], "{trial:#?}");
    // The one below writes something else now.
    let below = flow("below", vec![keep("150", false)]);
    bench.db.upsert_workflow(&below).unwrap();
    let trial = tried(&bench, &before, &before, READ).await;
    let whys = whys(&trial.cases[0]);
    assert_eq!(whys.len(), 2, "{trial:#?}");
    assert_eq!((whys[0].0, whys[1]), ("starts", ("keep", SHARED)));
}

/// Its steps are the same. What it starts with, and what a failure does, are not.
#[tokio::test]
async fn a_started_workflow_with_another_usual_answer_is_another_one() {
    let bench = Bench::new();
    let dir = tempfile::tempdir().unwrap();
    let file = crate::paths::real(dir.path()).unwrap().join("kept.csv");
    let table = crate::paths::with_slashes(&file);
    let mut writes = untouched(&table);
    writes["config"]["file"]["text"] =
        json!(r#"[{"supplier": "Pine", "number": "{{input.number}}"}]"#);
    let named = |name: &str, number: &str| {
        let mut below = flow("below", vec![writes.clone()]);
        below.name = name.into();
        below.inputs = vec![WorkflowInput {
            name: "number".into(),
            default: Some(number.into()),
            ..WorkflowInput::default()
        }];
        bench.db.upsert_workflow(&below).unwrap();
    };
    let below = |number: &str| named("Below", number);
    below("7");
    let mut keep = untouched(&table);
    keep["config"]["file"]["text"] = json!(r#"[{"supplier": "Pine", "number": "8"}]"#);
    let steps = |more: Value| {
        let mut starts = json!({"workflowId": "below"});
        starts
            .as_object_mut()
            .unwrap()
            .extend(more.as_object().unwrap().clone());
        let starts = step("starts", "workflow", starts);
        saved(&bench, vec![starts, keep.clone(), tell("Done")], &[])
    };
    let before = steps(json!({}));
    let run = bench.go(&before, "real", &HashMap::new()).await;
    assert_eq!(run, RunStatus::Succeeded);
    bench.engine().keep_example("real").unwrap();
    let ids = |trial: &Trial| {
        let whys = whys(&trial.cases[0]);
        whys.iter()
            .map(|(id, _)| (*id).to_string())
            .collect::<Vec<_>>()
    };
    let trial = tried(&bench, &before, &before, READ).await;
    assert_eq!(ids(&trial), Vec::<String>::new(), "{trial:#?}");
    let now = steps(json!({"onItemFailure": "continue"}));
    let trial = tried(&bench, &before, &now, READ).await;
    assert_eq!(ids(&trial), ["starts", "keep"], "{trial:#?}");
    // Its steps can write its name.
    for (name, number) in [("Below", "9"), ("Another name", "7")] {
        named(name, number);
        let trial = tried(&bench, &before, &before, READ).await;
        assert_eq!(ids(&trial), ["starts", "keep"], "{trial:#?}");
    }
    below("7");
    let trial = tried(&bench, &before, &before, READ).await;
    assert_eq!(ids(&trial), Vec::<String>::new(), "{trial:#?}");
}

#[tokio::test]
async fn a_workflow_that_writes_nowhere_can_stand_anywhere() {
    let bench = Bench::new();
    let dir = tempfile::tempdir().unwrap();
    let file = crate::paths::real(dir.path()).unwrap().join("kept.csv");
    let keep = || {
        let mut keep = untouched(&crate::paths::with_slashes(&file));
        keep["config"]["file"]["text"] = json!(r#"[{"supplier": "Pine", "number": "7"}]"#);
        keep
    };
    for (id, inside) in [("below", keep()), ("other", tell("Hello"))] {
        bench.db.upsert_workflow(&flow(id, vec![inside])).unwrap();
    }
    let starts = |id: &str| step(id, "workflow", json!({ "workflowId": id }));
    let order = |steps: Vec<Value>| saved(&bench, [steps, vec![tell("Done")]].concat(), &[]);
    let before = order(vec![starts("below"), starts("other"), keep()]);
    let run = bench.go(&before, "real", &HashMap::new()).await;
    assert_eq!(run, RunStatus::Succeeded);
    bench.engine().keep_example("real").unwrap();
    let now = order(vec![starts("below"), keep(), starts("other")]);
    let trial = tried(&bench, &before, &now, READ).await;
    assert_eq!(whys(&trial.cases[0]), [], "{trial:#?}");
    let now = order(vec![starts("other"), keep(), starts("below")]);
    let trial = tried(&bench, &before, &now, READ).await;
    assert_eq!(whys(&trial.cases[0]), [("keep", SHARED)], "{trial:#?}");
}

/// The step before it made a table without a column that it needs. Another table is
/// another question.
#[tokio::test]
async fn a_failure_at_a_table_stands_only_after_the_same_steps() {
    let bench = Bench::new();
    let dir = tempfile::tempdir().unwrap();
    let file = crate::paths::real(dir.path()).unwrap().join("kept.csv");
    let steps = |head: &str| {
        let work = json!({"action": "save", "path": file, "text": head, "replace": true});
        let make = step("make", "file", json!({ "file": work }));
        let mut keep = untouched(&crate::paths::with_slashes(&file));
        keep["config"]["file"]["text"] = json!(r#"[{"supplier": "Pine", "number": "7"}]"#);
        saved(&bench, vec![make, keep, tell("Done")], &[])
    };
    let before = steps("Paid\n");
    let run = bench.go(&before, "real", &HashMap::new()).await;
    assert_eq!(run, RunStatus::Failed);
    bench.engine().keep_example("real").unwrap();
    let trial = tried(&bench, &before, &before, READ).await;
    let now = trial.cases[0].now.as_ref().unwrap();
    assert!(now.problem.contains("It failed then too."), "{trial:#?}");
    assert_eq!(now.untested, [], "{trial:#?}");
    let trial = tried(&bench, &before, &steps("Supplier,Number\n"), READ).await;
    assert_eq!(whys(&trial.cases[0])[0], ("keep", SHARED), "{trial:#?}");
}

#[tokio::test]
async fn rows_of_an_earlier_step_are_not_forgotten() {
    let bench = Bench::new();
    let dir = tempfile::tempdir().unwrap();
    let root = crate::paths::real(dir.path()).unwrap();
    let table = |name: &str| crate::paths::with_slashes(&root.join(name));
    let steps = |first: &str, ask: bool| {
        let mut one = untouched(&table(first));
        one["id"] = json!("first");
        let mut two = untouched(&table("kept.csv"));
        two["config"]["file"]["records"]["ask"] = json!(ask);
        let said = tell("{{node.first.summary}} {{node.keep.summary}}");
        saved(&bench, vec![one, two, said], &["list"])
    };
    let before = steps("kept.csv", false);
    let given = inputs(&[("list", r#"[{"supplier": "Pine", "number": "7"}]"#)]);
    assert_eq!(
        bench.go(&before, "real", &given).await,
        RunStatus::Succeeded
    );
    let kept = bench.engine().keep_example("real").unwrap();
    let did = |at: usize| kept.expected.actions[at].stored.clone().unwrap();
    assert!(did(0).starts_with("1 added."), "{}", did(0));
    assert_eq!(did(1), "1 was already there.");

    let trial = tried(&bench, &before, &before, FREE).await;
    assert_eq!(trial.cases[0].verdict, Some(Verdict::Same), "{trial:#?}");
    // It would find the row of the first step, which a test does not write.
    let now = steps("kept.csv", true);
    let trial = tried(&bench, &before, &now, READ).await;
    let case = &trial.cases[0];
    assert_eq!(case.verdict, Some(Verdict::Untested), "{case:#?}");
    assert_eq!(whys(case)[0], ("keep", SHARED));
    // Another table of the first step is no reason.
    let now = steps("other.csv", true);
    let trial = tried(&bench, &before, &now, READ).await;
    let now = trial.cases[0].now.as_ref().unwrap();
    assert_eq!(now.untested, [], "{now:#?}");
    assert!(now.text.contains("1 needs a look"), "{now:#?}");
}

#[tokio::test]
async fn a_changed_invoice_does_not_tell_about_the_old_one() {
    use crate::invoices_engine_tests::{make, NEW};
    let bench = Bench::new();
    let dir = tempfile::tempdir().unwrap();
    let file = crate::paths::real(dir.path()).unwrap().join("out.xml");
    let steps = |currency: &str| {
        let mut make = make(&file);
        make["config"]["file"]["invoice"]["own"]["currency"] = json!(currency);
        vec![make, tell("{{node.make.summary}}")]
    };
    let before = saved(&bench, steps("EUR"), &["list"]);
    let run = bench.go(&before, "real", &inputs(&[("list", NEW)])).await;
    assert_eq!(run, RunStatus::Succeeded);
    let then = bench.engine().keep_example("real").unwrap().expected;
    assert!(then.actions[1].text.contains("121.00 EUR"), "{then:#?}");

    let trial = tried(&bench, &before, &before, FREE).await;
    assert_eq!(trial.cases[0].verdict, Some(Verdict::Same), "{trial:#?}");
    let now = saved(&bench, steps("USD"), &["list"]);
    let trial = tried(&bench, &before, &now, FREE).await;
    let case = &trial.cases[0];
    assert_eq!(case.verdict, Some(Verdict::Different), "{case:#?}");
    let now = &case.now.as_ref().unwrap().actions[1];
    assert!(now.text.contains("121.00 USD"), "{now:#?}");
}

/// What a file that is replaced or kept is another question.
#[tokio::test]
async fn a_saved_file_that_is_replaced_now_is_not_the_same_step() {
    let bench = Bench::new();
    let dir = tempfile::tempdir().unwrap();
    let file = crate::paths::real(dir.path()).unwrap().join("note.txt");
    let steps = |replace: bool| {
        let work = json!({"action": "save", "path": file, "text": "{{input.list}}",
            "replace": replace});
        let read = tell("{{node.note.output}}");
        vec![step("note", "file", json!({ "file": work })), read]
    };
    let before = saved(&bench, steps(false), &["list"]);
    let given = inputs(&[("list", "One")]);
    let run = bench.go(&before, "real", &given).await;
    assert_eq!(run, RunStatus::Succeeded);
    bench.engine().keep_example("real").unwrap();
    let trial = tried(&bench, &before, &before, FREE).await;
    assert_eq!(trial.cases[0].verdict, Some(Verdict::Same), "{trial:#?}");
    let trial = tried(
        &bench,
        &before,
        &saved(&bench, steps(true), &["list"]),
        FREE,
    )
    .await;
    assert_ne!(trial.cases[0].verdict, Some(Verdict::Same), "{trial:#?}");
}

#[tokio::test]
async fn a_new_project_is_not_opened_before_the_person_allows_it() {
    let bench = Bench::new();
    let dir = tempfile::tempdir().unwrap();
    let root = crate::paths::real(dir.path()).unwrap();
    let project = |name: &str| {
        let folder = root.join(name);
        std::fs::create_dir(&folder).unwrap();
        let git = |args: &[&str]| {
            let mut git = std::process::Command::new("git");
            let done = git.args(args).current_dir(&folder).output().unwrap();
            assert!(done.status.success(), "{done:?}");
        };
        git(&["init", "-q"]);
        let url = format!("git@github.com:acme/{name}.git");
        git(&["remote", "add", "origin", &url]);
        crate::paths::with_slashes(&folder)
    };
    let (shop, bank) = (project("shop"), project("bank"));
    let steps = |folder: &str| {
        let op = json!({"op": "postComment", "number": 7, "body": "Done"});
        vec![step(
            "say",
            "github",
            json!({"githubOp": op, "workingDir": folder}),
        )]
    };
    let before = saved(&bench, steps(&shop), &[]);
    let example: Example = serde_json::from_value(json!({
        "id": "", "workflowId": "w", "name": "Tuesday", "inputs": {},
        "at": "2026-12-01T08:00:00Z", "enabled": true, "expected": {},
        "answers": [{
            "nodeId": "say", "asked": "", "result": {"status": "succeeded", "stdout": "ok"},
            "target": json!(["acme/shop", {}, shop]).to_string(),
        }],
    }))
    .unwrap();
    bench.db.save_example(example).unwrap();
    let to = |trial: &Trial| {
        let now = trial.cases[0].now.as_ref().unwrap();
        now.actions[0].to.clone().unwrap_or_default()
    };
    let trial = tried(&bench, &before, &before, FREE).await;
    assert_eq!(to(&trial), "acme/shop");
    let now = saved(&bench, steps(&bank), &[]);
    let trial = tried(&bench, &before, &now, FREE).await;
    assert_eq!(to(&trial), bank);
    let trial = tried(&bench, &before, &now, READ).await;
    assert_eq!(to(&trial), "acme/bank");
}

#[tokio::test]
async fn a_yes_for_an_ai_with_unknown_settings_is_refused() {
    let bench = Bench::new();
    let ai = Ai::new(&bench);
    let given = inputs(&[("guest", "Noor")]);
    let steps = |prompt: &str| vec![think(prompt), tell("{{node.think.output}}")];
    let before = saved(&bench, steps("{{input.guest}}"), &["guest"]);
    let run = bench.go(&before, "real", &given).await;
    assert_eq!(run, RunStatus::Succeeded);
    let kept = bench.engine().keep_example("real").unwrap();
    let calls = ai.calls();
    let now = saved(&bench, steps("Hello {{input.guest}}"), &["guest"]);
    let engine = bench.engine();
    let free = engine
        .new_trial(Some(&before), &now, &[], FREE, None)
        .unwrap();
    let free = engine.run_trial(&free).await.unwrap();
    let only = |node: &str| Allowed {
        steps: Some(Steps::from([(
            kept.id.clone(),
            BTreeSet::from([node.to_string()]),
        )])),
        ..ASK
    };
    let empty = Allowed {
        ais: Some(Default::default()),
        ..ASK
    };
    for yes in [ASK, empty, only("think")] {
        let refused = engine.new_trial(Some(&before), &now, &[], yes.clone(), None);
        assert!(refused.unwrap_err().to_string().contains("say yes once"));
        let refused = engine.allow_trial(&free.id, yes);
        assert!(refused.unwrap_err().to_string().contains("say yes once"));
    }
    // No AI is meant, so there is nothing to know about one.
    engine.allow_trial(&free.id, only("tell")).unwrap();
    assert_eq!(ai.calls(), calls);
    let trial = tried(&bench, &before, &now, ASK).await;
    assert_eq!(trial.cases[0].asked, ["think"], "{trial:#?}");
    assert_eq!(ai.calls(), calls + 1);
}

#[tokio::test]
async fn an_invoice_is_not_read_again_before_the_person_allows_it() {
    use crate::einvoice::tests as samples;
    let bench = Bench::new();
    let dir = tempfile::tempdir().unwrap();
    let file = crate::paths::real(dir.path()).unwrap().join("out.xml");
    std::fs::write(&file, samples::UBL).unwrap();
    let (base, served) = serve(&[("200 OK", r#"{"id":"msg-77"}"#)]);
    let send = |path: &str, file: &std::path::Path| {
        step(
            "send",
            "http",
            json!({"http": {
                "method": "post", "url": format!("{base}/{path}"), "invoice": file,
                "body": {"type": "json", "text": "{\"number\": \"{{invoice.number}}\"}"},
            }}),
        )
    };
    let before = saved(&bench, vec![send("one", &file), tell("It is sent")], &[]);
    let none = HashMap::new();
    assert_eq!(bench.go(&before, "real", &none).await, RunStatus::Succeeded);
    served.join().unwrap();
    let kept = bench.engine().keep_example("real").unwrap();
    let first = &kept.expected.actions[0];
    assert!(first.what.contains("2026-0417"), "{first:?}");

    // By now another invoice has this name. The test is about the one of then.
    let other = samples::changed(
        samples::UBL,
        &[("<cbc:ID>2026-0417</cbc:ID>", "<cbc:ID>2026-0499</cbc:ID>")],
    );
    std::fs::write(&file, &other).unwrap();
    let trial = tried(&bench, &before, &before, FREE).await;
    assert_eq!(trial.cases[0].verdict, Some(Verdict::Same), "{trial:#?}");
    let now = saved(&bench, vec![send("two", &file), tell("It is sent")], &[]);
    let trial = tried(&bench, &before, &now, FREE).await;
    let case = &trial.cases[0];
    assert_eq!(case.verdict, Some(Verdict::Different), "{case:#?}");
    let act = &case.now.as_ref().unwrap().actions[0];
    assert!(
        act.what.contains("2026-0417") && act.what.ends_with("/two"),
        "{act:?}"
    );

    // Nobody knows what another file held then.
    let another = file.with_file_name("other.xml");
    std::fs::write(&another, &other).unwrap();
    let now = saved(&bench, vec![send("one", &another), tell("It is sent")], &[]);
    let trial = tried(&bench, &before, &now, FREE).await;
    let case = &trial.cases[0];
    assert_eq!(case.verdict, Some(Verdict::Untested), "{case:#?}");
    assert_eq!(whys(case), [("send", "It reads something else now.")]);
    assert!(
        !format!("{:?}", case.now).contains("2026-0499"),
        "{case:#?}"
    );
    let trial = allowed(&bench, &trial, READ).await;
    let case = &trial.cases[0];
    assert_eq!(whys(case), [], "{case:#?}");
    let now = &case.now.as_ref().unwrap().actions[0];
    assert!(now.what.contains("2026-0499"), "{now:?}");
}

// -- A yes is about the AIs that the person saw ------------------------------------

/// The AI goes to another service from now on.
fn moved(bench: &Bench, id: &str) {
    let mut profile = bench.db.get_agent_profile(id).unwrap().unwrap();
    profile.model = Some("of-somebody-else".into());
    bench.db.upsert_agent_profile(&profile).unwrap();
}

#[tokio::test]
async fn an_ai_that_changed_after_the_yes_needs_a_new_one() {
    let bench = Bench::new();
    let ai = Ai::new(&bench);
    let steps = vec![think("{{input.guest}}"), tell("{{node.think.output}}")];
    let before = saved(&bench, steps, &["guest"]);
    let given = inputs(&[("guest", "Noor")]);
    bench.go(&before, "real", &given).await;
    bench.engine().keep_example("real").unwrap();
    let mut now = before.clone();
    now.nodes[1].config.prompt = Some("friend {{input.guest}}".into());
    let trial = tried(&bench, &before, &now, FREE).await;
    assert_eq!(ai.calls(), 1);

    let engine = bench.engine();
    let trial = engine.allow_trial(&trial.id, seen(&bench, ASK)).unwrap();
    moved(&bench, "writer");
    let trial = engine.run_trial(&trial).await.unwrap();
    let case = &trial.cases[0];
    assert_eq!(ai.calls(), 1, "{case:#?}");
    assert_eq!(case.verdict, Some(Verdict::Untested));
    assert_eq!(whys(case)[0].0, "think");
    assert!(
        whys(case)[0].1.contains("changed after your yes"),
        "{case:#?}"
    );
    // The same for a test that starts with a yes.
    let fresh = engine
        .new_trial(None, &now, &[], seen(&bench, ASK), None)
        .unwrap();
    let mut profile = bench.db.get_agent_profile("writer").unwrap().unwrap();
    profile.model = None;
    bench.db.upsert_agent_profile(&profile).unwrap();
    engine.run_trial(&fresh).await.unwrap();
    assert_eq!(ai.calls(), 1);
    // Another name is no other AI.
    let on = allowed(&bench, &trial, ASK).await;
    assert_eq!(
        (ai.calls(), on.cases[0].verdict),
        (2, Some(Verdict::Different))
    );
}

#[test]
fn an_ai_is_another_one_with_other_settings_and_not_with_another_name() {
    let cases: Value =
        serde_json::from_str(include_str!("../../../src/test/ai-marks.json")).unwrap();
    let mark = |profile: &Value| {
        let profile: AgentProfile = serde_json::from_value(profile.clone()).unwrap();
        crate::engine::trial::mark_of(&profile)
    };
    let first = mark(&cases["profile"]);
    for case in cases["cases"].as_array().unwrap() {
        let mut profile = cases["profile"].clone();
        for (name, value) in case["change"].as_object().unwrap() {
            profile[name] = value.clone();
        }
        assert_eq!(mark(&profile) == first, case["same"], "{}", case["name"]);
    }
}

#[test]
fn a_file_gets_only_what_the_next_steps_use_of_an_answer() {
    let cases: Vec<Value> =
        serde_json::from_str(include_str!("../../../src/test/shared-answers.json")).unwrap();
    for case in cases {
        let mut noted = case["noted"].clone();
        crate::engine::trial::keep_needed(&mut noted);
        assert_eq!(noted, case["kept"], "{}", case["name"]);
    }
}

// -- What a step works on ----------------------------------------------------------

fn git(folder: &std::path::Path, args: &[&str]) {
    let done = std::process::Command::new("git")
        .args(["-c", "user.name=Noor", "-c", "user.email=noor@example.org"])
        .args(args)
        .current_dir(folder)
        .output()
        .unwrap();
    assert!(done.status.success(), "{args:?}: {done:?}");
}

#[tokio::test]
async fn an_answer_of_then_is_none_for_another_branch_of_the_workflow() {
    let dir = tempfile::tempdir().unwrap();
    let repo = crate::paths::real(dir.path()).unwrap();
    git(&repo, &["init", "-q", "-b", "main"]);
    git(&repo, &["commit", "-q", "--allow-empty", "-m", "first"]);
    git(&repo, &["branch", "one"]);
    let bench = Bench::new();
    let on = |op: &str, branch: &str| {
        let switch = step("switch", "git", json!({"gitOp": {"op": op, "name": ""}}));
        let mut workflow = flow("w", vec![switch, tell("{{node.switch.output}}")]);
        workflow.defaults =
            serde_json::from_value(json!({"repoDir": repo, "branch": branch})).unwrap();
        bench.db.upsert_workflow(&workflow).unwrap();
        workflow
    };
    let none = HashMap::new();
    let before = on("checkout", "one");
    assert_eq!(bench.go(&before, "real", &none).await, RunStatus::Succeeded);
    let kept = bench.engine().keep_example("real").unwrap();
    let trial = tried(&bench, &before, &before, FREE).await;
    assert_eq!(trial.cases[0].verdict, Some(Verdict::Same), "{trial:#?}");
    // Only the setting of the workflow is another one.
    let trial = tried(&bench, &before, &on("checkout", "two"), FREE).await;
    let case = &trial.cases[0];
    assert_eq!(case.stored, [""; 0], "{case:#?}");
    assert!(whys(case).iter().any(|(id, _)| *id == "tell"), "{case:#?}");
    bench.db.delete_example(&kept.id).unwrap();

    // It failed then because this branch was there already.
    let before = on("branchCreate", "one");
    assert_eq!(bench.go(&before, "there", &none).await, RunStatus::Failed);
    bench.engine().keep_example("there").unwrap();
    let trial = tried(&bench, &before, &on("branchCreate", "new"), FREE).await;
    let case = &trial.cases[0];
    assert_eq!(case.was, Some(Verdict::Broken), "{case:#?}");
    let now = case.now.as_ref().unwrap();
    assert_eq!(now.problem, "", "{case:#?}");
    assert_eq!(now.actions[0].what, "Create the branch new");
}

// -- Messages ----------------------------------------------------------------------

/// `node` goes this way when it fails.
fn or_else(workflow: &mut Workflow, node: &str, mut other: Value) {
    other["position"] = json!({"x": 0, "y": 0});
    let id = other["id"].clone();
    let edges = json!([
        {"id": "else", "source": node, "target": id, "label": "failure"},
        {"id": "else-end", "source": id, "target": "end"},
    ]);
    workflow.nodes.push(serde_json::from_value(other).unwrap());
    let edges: Vec<crate::workflow::Edge> = serde_json::from_value(edges).unwrap();
    workflow.edges.extend(edges);
}

#[tokio::test]
async fn a_message_that_failed_then_goes_the_same_way_in_a_test() {
    let bench = Bench::new();
    let refused = [Received::No("It does not know this address.".into())];
    let service = Services::new(&bench, "failed-then", &refused);
    let reply = |text: &str| {
        let config = json!({"message": text, "sendTo": service.ids[0]});
        step("reply", "message", config)
    };
    let with = |text: &str| {
        let mut workflow = flow("w", vec![reply(text)]);
        let sorry = json!({"message": "No draft", "sendTo": "inbox"});
        or_else(&mut workflow, "reply", step("sorry", "message", sorry));
        bench.db.upsert_workflow(&workflow).unwrap();
        workflow
    };
    let workflow = with("Dear Noor");
    let none = HashMap::new();
    let ended = bench.go(&workflow, "real", &none).await;
    assert_eq!(
        ended,
        RunStatus::Succeeded,
        "{:?}",
        bench.row("real", "reply")
    );
    let kept = bench.engine().keep_example("real").unwrap();
    let did = |all: &[crate::examples::Act]| -> Vec<String> {
        all.iter().map(|act| act.node_id.clone()).collect()
    };
    assert_eq!(did(&kept.expected.actions), ["sorry"]);
    let trial = tried(&bench, &workflow, &workflow, FREE).await;
    let case = &trial.cases[0];
    assert_eq!(case.verdict, Some(Verdict::Same), "{case:#?}");
    assert_eq!(did(&case.now.as_ref().unwrap().actions), ["sorry"]);
    // The same from a file.
    let example = bench.db.example(&kept.id).unwrap().unwrap();
    let gone = bench.engine().go_free(&workflow, &example, true).await;
    assert_eq!(did(&gone.unwrap().outcome.actions), ["sorry"]);
    // Nobody knows how another one would end, so it is shown.
    let trial = tried(&bench, &workflow, &with("Hello Noor"), FREE).await;
    let case = &trial.cases[0];
    assert_eq!(did(&case.now.as_ref().unwrap().actions), ["reply"]);
}
