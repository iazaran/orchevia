//! A run never goes past a step that is not finished, and a test beside n8n
//! sends nothing, asks nobody and says what it could not try.

use crate::db::RunStatus;
use crate::examples::tests::seen;
use crate::examples::{Allowed, Example, Verdict};
use crate::from_n8n::Compared;
use crate::plain_steps_tests::{flow, serve, step, Bench};
use crate::run_controls::{RecoveryChoice, RunOptions};
use crate::sending_tests::lines;
use crate::workflow::{validate_workflow, Workflow};
use serde_json::{json, Value};
use std::collections::HashMap;

const WHY: &str = "The code of n8n does not run here.";

fn tell(id: &str, message: &str) -> Value {
    step(
        id,
        "message",
        json!({"subject": "News", "message": message, "sendTo": "inbox"}),
    )
}

/// Tell before, the step that is not finished, tell after, and a way for a
/// failure that would hide it.
fn blocked(kind: &str, config: Value) -> Workflow {
    let mut config = config;
    config["unfinished"] = json!(WHY);
    let steps = vec![
        tell("before", "Before"),
        step("code", kind, config),
        tell("after", "After"),
        tell("rescue", "It failed"),
    ];
    let mut workflow = flow("w", steps);
    let ways = [
        ("start", "before", None),
        ("before", "code", None),
        ("code", "after", None),
        ("code", "rescue", Some("failure")),
        ("after", "end", None),
        ("rescue", "end", None),
    ];
    workflow.edges = (ways.iter().enumerate())
        .map(|(at, (source, target, label))| {
            let edge =
                json!({"id": format!("e{at}"), "source": source, "target": target, "label": label});
            serde_json::from_value(edge).unwrap()
        })
        .collect();
    workflow
}

fn did(bench: &Bench, run: &str, node: &str) -> bool {
    let rows = bench.db.list_node_results(run).unwrap();
    rows.iter()
        .any(|row| row.node_id == node && row.status != "skipped" && row.status != "cancelled")
}

#[tokio::test]
async fn every_kind_of_run_stops_at_a_step_that_is_not_finished() {
    let kinds = [
        ("command", json!({"args": ["touch", "/tmp/never"]})),
        ("agent", json!({"prompt": "Work"})),
        ("http", json!({"http": {"url": "http://127.0.0.1:9/x"}})),
        (
            "data",
            json!({"data": {"source": "a", "changes": [{"op": "first", "count": 1}]}}),
        ),
        ("message", json!({"message": "Hi"})),
        ("wait", json!({"waitSecs": 1})),
        (
            "condition",
            json!({"condition": {"logic": "and", "clauses": []}}),
        ),
        ("workflow", json!({})),
        ("ticket", json!({"ticketKey": "A-1"})),
        ("mcp", json!({})),
        ("git", json!({})),
        ("file", json!({})),
    ];
    let given = json!([{"status": "succeeded", "stdout": "made up"}]);
    for (kind, config) in &kinds {
        let mut dry = json!({"dryRun": true, "fixtures": {
            "before": given, "after": given, "rescue": given,
        }});
        // Not even a result that the person wrote for it.
        if !["data", "wait", "condition"].contains(kind) {
            dry["fixtures"]["code"] = given.clone();
        }
        let runs = [
            ("live", json!({})),
            ("rehearsal", json!({"rehearsal": true})),
            ("dry", dry),
        ];
        let bench = Bench::new();
        let workflow = blocked(kind, config.clone());
        for (run, options) in &runs {
            let status = bench.run(&workflow, run, "", options.clone()).await;
            let at = format!("{kind}, {run}");
            assert_eq!(status, RunStatus::Failed, "{at}");
            let row = bench.row(run, "code");
            assert_eq!(row.status, "failed", "{at}");
            assert_eq!(
                row.error.as_deref(),
                Some("This step is not finished, so the run stopped here. The code of n8n does not run here."),
                "{at}"
            );
            assert!(did(&bench, run, "before"), "{at}");
            assert!(!did(&bench, run, "after"), "{at}");
            // Nothing went wrong that somebody planned for.
            assert!(!did(&bench, run, "rescue"), "{at}");
        }
        let said = crate::terminal::summary::of(&bench.db, "live");
        let error = said.unwrap().unwrap().error.unwrap();
        assert!(error.contains(WHY), "{kind}: {error}");
    }
}

#[tokio::test]
async fn nobody_can_choose_a_way_around_it() {
    for choice in [
        RecoveryChoice::Reuse,
        RecoveryChoice::Skip,
        RecoveryChoice::Replay,
    ] {
        let bench = Bench::new();
        // The run before had a result for this step.
        let mut old = blocked("command", json!({}));
        old.nodes[2].config.unfinished = None;
        old.nodes[2].config.executable = Some("true".into());
        old.nodes[3].config.message = Some("{{node.gone.output}}".into());
        bench.db.upsert_workflow(&old).unwrap();
        let engine = bench.engine();
        let options: RunOptions = serde_json::from_value(json!({"dryRun": true, "fixtures": {
            "before": [{"status": "succeeded"}],
            "code": [{"status": "succeeded", "stdout": "old"}],
            "after": [{"status": "failed"}],
        }}))
        .unwrap();
        // The change in between made the step one that is not finished.
        let now = blocked("command", json!({}));
        engine
            .start_run_with_options(&now, "first", &HashMap::new(), &options)
            .unwrap();
        bench
            .db
            .record_node_result(crate::db::NewNodeResult {
                stdout: "old",
                ..crate::db::NewNodeResult::simple("first", "code", "succeeded", Some(0), None)
            })
            .unwrap();
        bench.db.finish_run("first", RunStatus::Failed).unwrap();
        let plan = engine.preview_recovery("first").unwrap();
        let choices = HashMap::from([
            ("before".to_string(), RecoveryChoice::Skip),
            ("code".to_string(), choice),
            ("after".to_string(), RecoveryChoice::Replay),
            ("rescue".to_string(), RecoveryChoice::Replay),
        ]);
        let started = engine.recover_run("first", "again", &choices, &plan.fingerprint, "ask");
        if started.is_err() {
            continue;
        }
        engine.execute(now, "again".into()).await;
        assert!(!did(&bench, "again", "after"), "{choice:?}");
        assert!(!did(&bench, "again", "rescue"), "{choice:?}");
    }
}

#[test]
fn the_step_says_what_is_missing_and_its_other_settings_wait() {
    let workflow = blocked("ticket", json!({"ticketKey": "{{input.gone}}"}));
    let issues = validate_workflow(&workflow);
    let codes: Vec<&str> = issues.iter().map(|issue| issue.code.as_str()).collect();
    assert_eq!(codes, ["step-unfinished"]);

    let mut done = workflow;
    done.nodes[2].config.unfinished = None;
    let codes: Vec<String> = (validate_workflow(&done).into_iter())
        .map(|issue| issue.code)
        .collect();
    assert!(codes.contains(&"ticket-server-required".to_string()));
}

// -- Beside n8n ----------------------------------------------------------------

/// Reads a list, keeps the first two, writes a text, tells it.
fn news(url: &str, message: &str) -> Workflow {
    flow(
        "w",
        vec![
            step("fetch", "http", json!({"http": {"url": url}})),
            step(
                "limit",
                "data",
                json!({"data": {"source": "{{node.fetch.output}}", "changes": [{"op": "first", "count": 2}]}}),
            ),
            step(
                "text",
                "data",
                json!({"data": {"source": "{{node.limit.output}}", "changes": [{"op": "text", "template": message}]}}),
            ),
            step(
                "tell",
                "message",
                json!({"message": "{{node.text.output}}", "sendTo": "inbox"}),
            ),
        ],
    )
}

fn example(steps: Value) -> Example {
    serde_json::from_value(json!({
        "id": "", "workflowId": "w", "name": "Execution 12", "inputs": {},
        "at": "2026-12-01T08:00:00Z", "enabled": true,
        "expected": {"text": "A and B", "actions": []},
        "fromN8n": {"steps": steps},
    }))
    .unwrap()
}

fn news_in_n8n() -> Value {
    json!([
        {"nodeId": "fetch", "name": "Fetch", "ran": true, "gave": r#"[{"t":"A"},{"t":"B"},{"t":"C"}]"#},
        {"nodeId": "limit", "name": "Limit", "ran": true, "gave": r#"[{"t":"A"},{"t":"B"}]"#},
        {"nodeId": "tell", "name": "Slack", "ran": true, "gave": "- A\n- B"},
    ])
}

async fn compared(bench: &Bench, workflow: &Workflow, example: Example) -> crate::examples::Case {
    bench.db.upsert_workflow(workflow).unwrap();
    bench.db.save_example(example).unwrap();
    let everything = Allowed {
        ask: true,
        read: true,
        steps: None,
        ais: None,
    };
    let engine = bench.engine();
    let trial = engine
        .new_trial(None, workflow, &[], seen(bench, everything), None)
        .unwrap();
    let trial = engine.run_trial(&trial).await.unwrap();
    trial.cases.into_iter().next().unwrap()
}

#[tokio::test]
async fn the_same_work_is_the_same_step_by_step_and_nobody_is_asked() {
    let bench = Bench::new();
    // Nobody listens there: a call would fail.
    let workflow = news("http://127.0.0.1:9/news", "- {{item.t}}");
    let case = compared(&bench, &workflow, example(news_in_n8n())).await;
    let seen = case.n8n.clone().unwrap();
    let results: Vec<(&str, Compared)> = (seen.steps.iter())
        .map(|line| (line.name.as_str(), line.result))
        .collect();
    assert_eq!(
        results,
        [
            ("Fetch", Compared::Untested),
            ("Limit", Compared::Same),
            ("Slack", Compared::Same),
        ],
        "{case:#?}"
    );
    assert_eq!(seen.end.result, Compared::Same);
    assert_eq!(seen.end.name, "Slack");
    // One step was not asked, so the whole is never called the same.
    assert_eq!(case.verdict, Some(Verdict::Untested));
    assert_eq!(lines(&bench).len(), 0);
    assert_eq!(case.asked.len(), 0);

    // A list of examples does not carry the answers, and a new name keeps them.
    let mut listed = bench.db.list_examples("w").unwrap().remove(0);
    let short = listed.from_n8n.as_ref().unwrap();
    assert!(short.steps.iter().all(|step| step.gave.is_none()));
    listed.name = "Another name".into();
    bench.db.save_example(listed.clone()).unwrap();
    let kept = bench.db.example(&listed.id).unwrap().unwrap();
    assert!(kept.from_n8n.unwrap().steps[0].gave.is_some());
    // Other values are another example.
    listed.inputs.insert("list".into(), "x".into());
    bench.db.save_example(listed.clone()).unwrap();
    let kept = bench.db.example(&listed.id).unwrap().unwrap();
    assert_eq!(kept.from_n8n, None);
}

#[tokio::test]
async fn a_difference_shows_both_values() {
    let bench = Bench::new();
    let workflow = news("http://127.0.0.1:9/news", "* {{item.t}}");
    let case = compared(&bench, &workflow, example(news_in_n8n())).await;
    assert_eq!(case.verdict, Some(Verdict::Different));
    let seen = case.n8n.unwrap();
    let line = &seen.steps[2];
    assert_eq!(line.result, Compared::Different);
    assert_eq!(line.then.as_deref(), Some("- A\n- B"));
    assert_eq!(line.now.as_deref(), Some("* A\n* B"));
    assert_eq!(seen.end, *line);
    assert_eq!(case.changes[0].name, "Slack");
}

#[tokio::test]
async fn a_step_that_is_not_finished_goes_on_with_the_answer_of_n8n_or_stops_the_test() {
    for known in [true, false] {
        let bench = Bench::new();
        let mut workflow = news("http://127.0.0.1:9/news", "- {{item.t}}");
        let fetch = &mut workflow.nodes[1];
        fetch.config.unfinished = Some("Choose the key again.".into());
        let mut steps = news_in_n8n();
        if !known {
            steps[0] = json!({"nodeId": "fetch", "name": "Fetch", "ran": true});
        }
        let case = compared(&bench, &workflow, example(steps)).await;
        let seen = case.n8n.unwrap();
        let first = &seen.steps[0];
        assert_eq!(first.result, Compared::Untested);
        if known {
            assert_eq!(first.why, crate::from_n8n::UNFINISHED_USED);
            assert_eq!(seen.steps[2].result, Compared::Same);
            assert_eq!(case.verdict, Some(Verdict::Untested));
        } else {
            assert_eq!(case.verdict, Some(Verdict::Broken));
            assert!(first.why.ends_with("Choose the key again."), "{first:?}");
            let problem = case.now.unwrap().problem;
            assert!(problem.contains("Choose the key again."), "{problem}");
            assert_eq!(seen.end.result, Compared::Untested);
        }
    }
}

#[tokio::test]
async fn a_request_that_sends_something_is_only_shown() {
    let bench = Bench::new();
    let (base, served) = serve(&[]);
    let workflow = flow(
        "w",
        vec![
            step(
                "post",
                "http",
                json!({"http": {"url": format!("{base}/orders"), "method": "post", "body": {"type": "text", "text": "1"}}}),
            ),
            tell("tell", "{{node.post.output}}"),
        ],
    );
    let steps = json!([
        {"nodeId": "post", "name": "Order", "ran": true, "gave": "made"},
        {"nodeId": "tell", "name": "Slack", "ran": true, "gave": "made"},
    ]);
    let case = compared(&bench, &workflow, example(steps)).await;
    assert!(served.join().unwrap().is_empty());
    let seen = case.n8n.unwrap();
    assert_eq!(seen.steps[0].result, Compared::Untested);
    assert_eq!(seen.steps[1].result, Compared::Same);
}

#[tokio::test]
async fn both_go_the_same_way_or_the_test_says_so() {
    let choose = |right: &str| {
        let mut workflow = flow(
            "w",
            vec![
                step(
                    "check",
                    "condition",
                    json!({"condition": {"logic": "and", "clauses": [{"left": "input.list", "op": "equals", "right": right}]}}),
                ),
                tell("yes", "Yes"),
                tell("no", "No"),
            ],
        );
        let ways = [
            ("start", "check", None),
            ("check", "yes", Some("true")),
            ("check", "no", Some("false")),
            ("yes", "end", None),
            ("no", "end", None),
        ];
        workflow.edges = (ways.iter().enumerate())
            .map(|(at, (source, target, label))| {
                let edge = json!({"id": format!("e{at}"), "source": source, "target": target, "label": label});
                serde_json::from_value(edge).unwrap()
            })
            .collect();
        workflow
    };
    let steps = json!([
        {"nodeId": "check", "name": "If", "ran": true, "gave": "true"},
        {"nodeId": "yes", "name": "Slack", "ran": true, "gave": "Yes"},
        {"nodeId": "no", "name": "Mail", "ran": false},
    ]);
    let mut given = example(steps);
    given.inputs.insert("list".into(), "a".into());
    let case = compared(&Bench::new(), &choose("a"), given.clone()).await;
    assert_eq!(case.verdict, Some(Verdict::Same), "{case:#?}");
    let case = compared(&Bench::new(), &choose("b"), given).await;
    assert_eq!(case.verdict, Some(Verdict::Different));
    let results: Vec<Compared> = (case.n8n.unwrap().steps.iter())
        .map(|line| line.result)
        .collect();
    assert_eq!(results, [Compared::Different; 3]);
}

// -- What the interface makes of an n8n file ----------------------------------

/// `src/lib/n8n-engine.test.ts` writes it.
fn made_by_the_import() -> Value {
    serde_json::from_str(include_str!("../../../src/test/n8n/imported.snap")).unwrap()
}

#[tokio::test]
async fn no_import_from_n8n_goes_past_a_step_that_somebody_has_to_finish() {
    let made = made_by_the_import();
    let imports = made["imports"].as_array().unwrap();
    assert_eq!(imports.len(), 8);
    for one in imports {
        let workflow: Workflow = serde_json::from_value(one["workflow"].clone()).unwrap();
        let name = &workflow.id;
        let errors: Vec<_> = (validate_workflow(&workflow).into_iter())
            .filter(|issue| issue.severity == crate::workflow::ValidationSeverity::Error)
            .collect();
        assert!(errors.is_empty(), "{name}: {errors:?}");
        let bench = Bench::new();
        bench.db.upsert_workflow(&workflow).unwrap();
        let report: crate::imports::ImportReport =
            serde_json::from_value(one["report"].clone()).unwrap();
        bench.db.save_import_report(name, &report).unwrap();
        // The same text comes back: the interface reads what it wrote.
        let kept = bench.db.import_report(name).unwrap().unwrap();
        assert_eq!(serde_json::to_value(kept).unwrap(), one["report"], "{name}");
        // Whatever needs a connection, an AI or a command waits.
        for node in &workflow.nodes {
            let kind = serde_json::to_value(node.kind).unwrap();
            let waits = ["agent", "command", "message", "mcp", "ticket", "workflow"];
            if waits.contains(&kind.as_str().unwrap()) {
                let missing = crate::unfinished::missing(node);
                assert!(missing.is_some(), "{name}: {}", node.id);
            }
        }
    }
}

#[tokio::test]
async fn an_imported_workflow_stops_at_the_node_that_orchevia_does_not_have() {
    let made = made_by_the_import();
    let odds = (made["imports"].as_array().unwrap().iter())
        .find(|one| one["workflow"]["id"] == "odds")
        .unwrap();
    let workflow: Workflow = serde_json::from_value(odds["workflow"].clone()).unwrap();
    let bench = Bench::new();
    let status = bench.run(&workflow, "live", "", json!({})).await;
    assert_eq!(status, RunStatus::Failed);
    let error = bench.row("live", "convert").error.unwrap();
    assert!(error.contains("n8n-nodes-pdf-magic"), "{error}");
    for later in ["something_newer", "run_a_script", "on_another_computer"] {
        assert!(workflow.nodes.iter().any(|node| node.id == later));
        assert!(!did(&bench, "live", later), "{later}");
    }
    assert_eq!(lines(&bench).len(), 0);
}

#[tokio::test]
async fn an_execution_of_n8n_is_compared_without_asking_anybody() {
    let made = made_by_the_import();
    let workflow: Workflow = serde_json::from_value(made["compare"]["workflow"].clone()).unwrap();
    let example: Example = serde_json::from_value(made["compare"]["example"].clone()).unwrap();
    let bench = Bench::new();
    let case = compared(&bench, &workflow, example).await;
    let seen = case.n8n.clone().unwrap();
    let results: Vec<(&str, Compared)> = (seen.steps.iter())
        .map(|line| (line.name.as_str(), line.result))
        .collect();
    assert_eq!(
        results,
        [
            ("Read the news", Compared::Untested),
            ("Newest two", Compared::Same),
            ("Tell the team", Compared::Same),
        ],
        "{case:#?}"
    );
    assert_eq!(seen.end.result, Compared::Same);
    assert_eq!(lines(&bench).len(), 0);
}

/// Edit Fields at the end and before a list step: the fields that it leaves out
/// do not come back, and a wrong value at the end is found.
#[tokio::test]
async fn the_fields_that_n8n_leaves_out_stay_out() {
    let made = made_by_the_import();
    let picked = json!({"origin": "demo-origin", "User-Agent": "demo-client"});
    use Compared::{Different, Same, Untested};
    let wanted = [
        (vec![Untested, Same], Verdict::Untested, picked.clone()),
        (
            vec![Untested, Different],
            Verdict::Different,
            picked.clone(),
        ),
        (
            vec![Untested, Same, Same],
            Verdict::Untested,
            json!([picked]),
        ),
    ];
    let trials = made["fields"].as_array().unwrap();
    assert_eq!(trials.len(), wanted.len());
    for (one, (results, verdict, text)) in trials.iter().zip(wanted) {
        let workflow: Workflow = serde_json::from_value(one["workflow"].clone()).unwrap();
        let example: Example = serde_json::from_value(one["example"].clone()).unwrap();
        let bench = Bench::new();
        let case = compared(&bench, &workflow, example).await;
        let seen = case.n8n.clone().unwrap();
        let found: Vec<Compared> = seen.steps.iter().map(|line| line.result).collect();
        assert_eq!(found, results, "{case:#?}");
        assert_eq!(seen.end.result, *results.last().unwrap());
        assert_eq!(case.verdict, Some(verdict));
        let now: Value = serde_json::from_str(&case.now.unwrap().text).unwrap();
        assert_eq!(now, text);
        assert_eq!(case.asked.len(), 0);
        assert_eq!(lines(&bench).len(), 0);
    }
}

/// Two ways end well at the same time. The run report takes the last one, and so
/// does the comparison, whichever of them is like the one of n8n.
#[tokio::test]
async fn the_end_that_is_compared_is_the_one_of_the_run_report() {
    let mut results = Vec::new();
    for ended in ["A", "B"] {
        let bench = Bench::new();
        let gives = |id: &str, text: &str| {
            let change = json!([{"op": "text", "template": text}]);
            step(
                id,
                "data",
                json!({"data": {"source": "x", "read": "lines", "changes": change}}),
            )
        };
        let mut workflow = flow("w", vec![gives("a", "A"), gives("b", "B")]);
        let edges = json!([
            {"id": "1", "source": "start", "target": "a"},
            {"id": "2", "source": "start", "target": "b"},
            {"id": "3", "source": "a", "target": "end"},
            {"id": "4", "source": "b", "target": "end"},
        ]);
        workflow.edges = serde_json::from_value(edges).unwrap();
        workflow.inputs.clear();
        let mut one = example(json!([
            {"nodeId": "a", "name": "A", "ran": true, "gave": "A"},
            {"nodeId": "b", "name": "B", "ran": true, "gave": "B"},
        ]));
        one.from_n8n.as_mut().unwrap().end = Some(ended.into());
        let case = compared(&bench, &workflow, one).await;
        let end = case.n8n.clone().unwrap().end;
        assert_eq!(end.now, Some(case.now.unwrap().text), "{end:#?}");
        results.push(end.result);
    }
    assert!(results.contains(&Compared::Different), "{results:?}");
}
