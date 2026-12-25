//! Tests on past work: what counts as the same, and that nothing is sent,
//! asked or paid for without a yes.

use super::*;
use crate::agents::AgentProfile;
use crate::db::RunStatus;
use crate::plain_steps_tests::{flow, serve, step, Bench};
use crate::sending_tests::{approve, asked, gate, go_on, lines};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::os::unix::fs::PermissionsExt;

/// An AI that says the first line of its question back, and counts.
pub(crate) struct Ai {
    dir: tempfile::TempDir,
}

impl Ai {
    pub(crate) fn new(bench: &Bench) -> Self {
        let dir = tempfile::tempdir().unwrap();
        // `can_only_read` knows this name of a folder in tests.
        let programs = dir.path().join("stand-in");
        std::fs::create_dir_all(&programs).unwrap();
        let cli = programs.join("claude");
        let log = dir.path().join("calls").to_string_lossy().into_owned();
        std::fs::write(
            &cli,
            format!(
                "#!/bin/sh\nread -r line\ncat > /dev/null\necho \"$line\" >> '{log}'\n\
                 printf '{{\"type\":\"result\",\"is_error\":false,\"total_cost_usd\":0.5,\"result\":\"Dear %s\"}}\\n' \"$line\"\n"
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

    pub(crate) fn program(&self) -> String {
        let program = self.dir.path().join("stand-in/claude");
        program.to_string_lossy().into_owned()
    }

    pub(crate) fn calls(&self) -> usize {
        std::fs::read_to_string(self.dir.path().join("calls"))
            .unwrap_or_default()
            .lines()
            .count()
    }
}

pub(crate) fn think(prompt: &str) -> Value {
    step(
        "think",
        "agent",
        json!({"agentProfileId": "writer", "prompt": prompt}),
    )
}

pub(crate) fn tell(message: &str) -> Value {
    step(
        "tell",
        "message",
        json!({"subject": "News", "message": message, "sendTo": "inbox"}),
    )
}

pub(crate) fn inputs(all: &[(&str, &str)]) -> HashMap<String, String> {
    let pairs = all.iter().map(|(k, v)| (k.to_string(), v.to_string()));
    pairs.collect()
}

/// A saved workflow with these steps and the inputs that it asks for.
pub(crate) fn saved(bench: &Bench, steps: Vec<Value>, asks: &[&str]) -> Workflow {
    let mut workflow = flow("w", steps);
    workflow.inputs = asks
        .iter()
        .map(|name| serde_json::from_value(json!({"name": name, "required": true})).unwrap())
        .collect();
    bench.db.upsert_workflow(&workflow).unwrap();
    workflow
}

impl Bench {
    pub(crate) async fn go(
        &self,
        workflow: &Workflow,
        run: &str,
        inputs: &HashMap<String, String>,
    ) -> RunStatus {
        let engine = self.engine();
        engine.start_run(workflow, run, inputs).unwrap();
        engine.execute(workflow.clone(), run.into()).await;
        self.db.get_run(run).unwrap().unwrap().status
    }
}

/// A yes as the app gives it: with the settings that the page shows.
pub(crate) fn seen(bench: &Bench, allowed: Allowed) -> Allowed {
    let ais = bench.engine().ai_marks().unwrap();
    Allowed {
        ais: allowed.ask.then_some(ais),
        ..allowed
    }
}

pub(crate) async fn tried(
    bench: &Bench,
    before: &Workflow,
    now: &Workflow,
    allowed: Allowed,
) -> Trial {
    let engine = bench.engine();
    let trial = engine
        .new_trial(Some(before), now, &[], seen(bench, allowed), None)
        .unwrap();
    engine.run_trial(&trial).await.unwrap()
}

pub(crate) const FREE: Allowed = Allowed {
    ask: false,
    read: false,
    steps: None,
    ais: None,
};
pub(crate) const ASK: Allowed = Allowed {
    ask: true,
    read: false,
    steps: None,
    ais: None,
};

#[tokio::test]
async fn an_unchanged_workflow_gives_the_same_without_asking_anyone() {
    let bench = Bench::new();
    let ai = Ai::new(&bench);
    let steps = vec![think("{{input.guest}}"), tell("{{node.think.output}}")];
    let workflow = saved(&bench, steps, &["guest"]);
    let run = bench
        .go(&workflow, "real", &inputs(&[("guest", "Noor")]))
        .await;
    assert_eq!(run, RunStatus::Succeeded);
    let sent = lines(&bench).len();

    let example = bench.engine().keep_example("real").unwrap();
    assert_eq!(example.name, "Noor");
    assert_eq!(example.stored, ["think"]);
    assert_eq!(example.expected.actions[0].text, "Dear Noor");
    assert_eq!(example.expected.untested, []);
    // The same run stays one example.
    bench.engine().keep_example("real").unwrap();
    assert_eq!(bench.db.list_examples("w").unwrap().len(), 1);

    let trial = tried(&bench, &workflow, &workflow, FREE).await;
    let case = &trial.cases[0];
    assert_eq!(trial.state, TrialState::Done);
    assert_eq!(case.verdict, Some(Verdict::Same), "{case:#?}");
    assert_eq!(case.was, Some(Verdict::Same));
    assert_eq!(case.stored, ["think"]);
    assert_eq!((case.asked.len(), case.cost_usd), (0, 0.0));
    assert_eq!(case.unknown_costs, 0);
    assert_eq!(ai.calls(), 1);
    assert_eq!(lines(&bench).len(), sent);
    // The test is no run of the person.
    let runs = bench.db.list_runs(50).unwrap();
    assert_eq!(runs.len(), 1);
    assert_eq!(bench.db.list_workflow_runs("w", 50).unwrap().len(), 1);
}

#[tokio::test]
async fn it_shows_what_a_change_does_and_can_become_the_right_result() {
    let bench = Bench::new();
    let ai = Ai::new(&bench);
    let before = saved(
        &bench,
        vec![think("{{input.guest}}"), tell("{{node.think.output}}")],
        &["guest"],
    );
    bench
        .go(&before, "real", &inputs(&[("guest", "Noor")]))
        .await;
    bench.engine().keep_example("real").unwrap();
    let mut now = before.clone();
    now.nodes[2].config.message = Some("{{node.think.output}}, see you soon".into());

    let trial = tried(&bench, &before, &now, FREE).await;
    let case = &trial.cases[0];
    assert_eq!(case.verdict, Some(Verdict::Different));
    assert_eq!(case.was, Some(Verdict::Same));
    let change = &case.changes[0];
    assert_eq!(change.part, Part::Action);
    assert_eq!(change.then.as_deref(), Some("Dear Noor"));
    assert_eq!(change.now.as_deref(), Some("Dear Noor, see you soon"));
    assert_eq!(case.changes.len(), 1);

    let judged = bench
        .db
        .judge_case(&trial.id, &case.example_id, Some(Judged::Better))
        .unwrap();
    assert_eq!(judged.cases[0].judged, Some(Judged::Better));
    bench.db.accept_case(&trial.id, &case.example_id).unwrap();
    let trial = tried(&bench, &before, &now, FREE).await;
    assert_eq!(trial.cases[0].verdict, Some(Verdict::Same));
    assert_eq!(trial.cases[0].was, Some(Verdict::Different));
    assert_eq!(ai.calls(), 1);
}

#[tokio::test]
async fn another_ai_does_the_same_work_and_each_keeps_what_it_took() {
    let bench = Bench::new();
    let ai = Ai::new(&bench);
    let steps = vec![think("{{input.guest}}"), tell("{{node.think.output}}")];
    let workflow = saved(&bench, steps, &["guest"]);
    bench
        .go(&workflow, "real", &inputs(&[("guest", "Noor")]))
        .await;
    bench.engine().keep_example("real").unwrap();
    // The same program under another name with another model: a new question.
    let mut second = bench.db.get_agent_profile("writer").unwrap().unwrap();
    second.id = "second".into();
    second.name = "Second".into();
    second.model = Some("small".into());
    bench.db.upsert_agent_profile(&second).unwrap();
    let mut other = workflow.clone();
    other.nodes[1].config.agent_profile_id = Some("second".into());

    let as_one = |name: &str, profile: Option<&str>| Contender {
        group: "g".into(),
        name: name.into(),
        steps: vec!["think".into()],
        profile_id: profile.map(Into::into),
        rule: false,
    };
    let engine = bench.engine();
    let refused = engine.new_trial(
        None,
        &workflow,
        &[],
        seen(&bench, ASK),
        Some(as_one(" ", None)),
    );
    assert!(refused.unwrap_err().to_string().contains("a name"));
    let today = engine
        .new_trial(
            None,
            &workflow,
            &[],
            seen(&bench, ASK),
            Some(as_one("Writer", None)),
        )
        .unwrap();
    let new = engine
        .new_trial(
            None,
            &other,
            &[],
            seen(&bench, ASK),
            Some(as_one("Second", Some("second"))),
        )
        .unwrap();
    let today = engine.run_trial(&today).await.unwrap();
    let new = engine.run_trial(&new).await.unwrap();
    assert_eq!(ai.calls(), 2);
    // The answer of then costs nothing now, and still shows what it took.
    let (old, now) = (&today.cases[0], &new.cases[0]);
    assert_eq!((old.stored.len(), old.cost_usd), (1, 0.0));
    assert_eq!((now.asked.len(), now.cost_usd), (1, 0.5));
    for case in [old, now] {
        let work = case.work.clone().unwrap();
        assert_eq!(
            (work.answers, work.cost_usd, work.unknown_costs),
            (1, 0.5, 0)
        );
        assert!(work.duration_ms > 0, "{work:?}");
    }
    // The comparison can be shown again.
    let kept = bench.db.list_trials("w").unwrap();
    let names: Vec<_> = kept
        .iter()
        .filter_map(|trial| trial.contender.as_ref())
        .filter(|one| one.group == "g")
        .map(|one| one.name.as_str())
        .collect();
    assert_eq!(names.len(), 2, "{names:?}");
    // A paired browser that watches the workflow sees the real run only.
    let seen = bench.db.workspace_run_stamps(&["w"]).unwrap();
    assert_eq!(seen.len(), 1);
    // The saved workflow is as it was.
    let saved = bench.db.get_workflow("w").unwrap().unwrap().definition;
    assert_eq!(
        saved.nodes[1].config.agent_profile_id.as_deref(),
        Some("writer")
    );
}

/// A rule in the place of an AI is compared like another AI, and asks none.
#[tokio::test]
async fn a_rule_is_compared_with_the_ai_on_the_same_example() {
    let bench = Bench::new();
    let ai = Ai::new(&bench);
    let before = saved(
        &bench,
        vec![think("{{input.guest}}"), tell("{{node.think.output}}")],
        &["guest"],
    );
    bench
        .go(&before, "real", &inputs(&[("guest", "Noor")]))
        .await;
    let example = bench.engine().keep_example("real").unwrap();
    let mut now = before.clone();
    now.nodes[1] = serde_json::from_value(step(
        "think",
        "data",
        json!({"data": {"source": "{{input.guest}}", "read": "lines", "changes": [
            {"op": "text", "template": example.expected.text.replace("Noor", "{{item}}")},
        ]}}),
    ))
    .unwrap();
    let rule = Contender {
        group: "g".into(),
        name: "A step without AI".into(),
        steps: vec!["think".into()],
        profile_id: None,
        rule: true,
    };
    let engine = bench.engine();
    let trial = engine.new_trial(None, &now, &[], FREE, Some(rule)).unwrap();
    let trial = engine.run_trial(&trial).await.unwrap();
    let case = &trial.cases[0];
    assert_eq!(case.verdict, Some(Verdict::Same), "{case:#?}");
    assert_eq!((case.asked.len(), ai.calls()), (0, 1));
    assert_eq!(case.work.clone().unwrap().answers, 0);
    let kept = &bench.db.list_trials("w").unwrap()[0];
    assert!(kept.contender.as_ref().unwrap().rule);
}

#[tokio::test]
async fn another_question_is_untested_until_the_person_allows_it() {
    let bench = Bench::new();
    let ai = Ai::new(&bench);
    let before = saved(
        &bench,
        vec![think("{{input.guest}}"), tell("{{node.think.output}}")],
        &["guest"],
    );
    bench
        .go(&before, "real", &inputs(&[("guest", "Noor")]))
        .await;
    bench.engine().keep_example("real").unwrap();
    let mut now = before.clone();
    now.nodes[1].config.prompt = Some("friend {{input.guest}}".into());

    let trial = tried(&bench, &before, &now, FREE).await;
    let case = &trial.cases[0];
    assert_eq!(case.verdict, Some(Verdict::Untested), "{case:#?}");
    let untested = &case.now.as_ref().unwrap().untested;
    assert_eq!(untested[0].node_id, "think");
    assert_eq!(untested[0].why, "The AI is asked something else now.");
    // What it cannot know never becomes the right result.
    assert!(bench.db.accept_case(&trial.id, &case.example_id).is_err());
    assert_eq!(ai.calls(), 1);

    let engine = bench.engine();
    let trial = engine.allow_trial(&trial.id, seen(&bench, ASK)).unwrap();
    let trial = engine.run_trial(&trial).await.unwrap();
    let case = &trial.cases[0];
    assert_eq!(case.verdict, Some(Verdict::Different), "{case:#?}");
    assert_eq!(case.asked, ["think"]);
    assert_eq!(case.cost_usd, 0.5);
    assert_eq!(
        case.changes[0].now.as_deref(),
        Some("Dear friend Noor"),
        "{case:#?}"
    );
    assert_eq!(ai.calls(), 2);
    // Nobody pays for the same question twice.
    let trial = tried(&bench, &before, &now, FREE).await;
    assert_eq!(trial.cases[0].verdict, Some(Verdict::Different));
    assert_eq!(trial.cases[0].stored, ["think"]);
    assert_eq!(ai.calls(), 2);
    // Neither does another AI count as the same one.
    let mut profile = bench
        .db
        .get_effective_agent_profile("writer")
        .unwrap()
        .unwrap();
    profile.model = Some("another".into());
    bench.db.upsert_agent_profile(&profile).unwrap();
    let trial = tried(&bench, &before, &now, FREE).await;
    assert_eq!(trial.cases[0].verdict, Some(Verdict::Untested));
}

/// An AI that works in the folder of the workflow is no reason to ask the
/// service again.
#[tokio::test]
async fn a_request_beside_an_ai_with_a_folder_keeps_its_answer() {
    let bench = Bench::new();
    let ai = Ai::new(&bench);
    let (base, asked_there) = serve(&[("200 OK", "Noor")]);
    let look = step(
        "look",
        "http",
        json!({"http": {"method": "get", "url": format!("{base}/guest")}}),
    );
    let steps = vec![
        look,
        think("{{node.look.output}}"),
        tell("{{node.think.output}}"),
    ];
    let workflow = saved(&bench, steps, &[]);
    bench.go(&workflow, "real", &HashMap::new()).await;
    assert_eq!(asked_there.join().unwrap().len(), 1);
    bench.engine().keep_example("real").unwrap();

    let trial = tried(&bench, &workflow, &workflow, FREE).await;
    let case = &trial.cases[0];
    assert_eq!(case.verdict, Some(Verdict::Same), "{case:#?}");
    assert_eq!(case.stored, ["look", "think"]);
    assert_eq!(ai.calls(), 1);
}

#[tokio::test]
async fn a_request_that_changes_something_is_shown_with_its_answer_of_then() {
    let bench = Bench::new();
    let (base, asked_there) = serve(&[("200 OK", "{\"number\": 7}")]);
    let post = |text: &str| {
        step(
            "post",
            "http",
            json!({"http": {"method": "post", "url": format!("{base}/orders"),
                "body": {"type": "json", "text": text}}}),
        )
    };
    let before = saved(
        &bench,
        vec![post("{\"a\": 1}"), tell("Order {{node.post.output}}")],
        &[],
    );
    bench.go(&before, "real", &HashMap::new()).await;
    assert_eq!(asked_there.join().unwrap().len(), 1);
    let example = bench.engine().keep_example("real").unwrap();
    let whats: Vec<&str> = (example.expected.actions.iter())
        .map(|act| act.step.as_str())
        .collect();
    assert_eq!(whats, ["post", "tell"]);

    // The server is gone, so a second request would fail.
    let trial = tried(&bench, &before, &before, ASK).await;
    assert_eq!(
        trial.cases[0].verdict,
        Some(Verdict::Same),
        "{:#?}",
        trial.cases[0]
    );
    // Another content could get another answer, and the message uses it.
    let now = saved(
        &bench,
        vec![post("{\"a\": 2}"), tell("Order {{node.post.output}}")],
        &[],
    );
    let trial = tried(&bench, &before, &now, FREE).await;
    let case = &trial.cases[0];
    assert_eq!(case.verdict, Some(Verdict::Untested));
    let post = case.changes.iter().find(|one| one.name.contains("POST"));
    assert!(post.is_some_and(|one| one.now.is_some()), "{case:#?}");
}

#[tokio::test]
async fn words_that_a_person_changed_are_what_is_right() {
    let bench = Bench::new();
    let workflow = saved(&bench, vec![gate(), tell("Hello")], &[]);
    let run = bench.go(&workflow, "real", &HashMap::new()).await;
    assert_eq!(run, RunStatus::Paused);
    let (_, exact) = asked(&bench, "real");
    let edit = crate::exact::Edit {
        node_id: exact.actions[0].node_id.clone(),
        title: None,
        content: Some("Good evening".into()),
        fields: None,
    };
    approve(&bench, &workflow, "real", vec![edit]).await;
    assert_eq!(bench.row("real", "tell").status, "succeeded");
    let example = bench.engine().keep_example("real").unwrap();
    assert_eq!(example.expected.actions[0].text, "Good evening");
    // Without the person, the workflow still says the old words.
    let trial = tried(&bench, &workflow, &workflow, FREE).await;
    let case = &trial.cases[0];
    assert_eq!(case.verdict, Some(Verdict::Different));
    assert_eq!(case.changes[0].then.as_deref(), Some("Good evening"));
    assert_eq!(case.changes[0].now.as_deref(), Some("Hello"));
}

#[tokio::test]
async fn what_cannot_start_or_ends_in_a_mistake_is_broken() {
    let bench = Bench::new();
    let before = saved(&bench, vec![tell("Hi {{input.guest}}")], &["guest"]);
    bench
        .go(&before, "real", &inputs(&[("guest", "Noor")]))
        .await;
    bench.engine().keep_example("real").unwrap();
    let now = saved(&bench, vec![tell("Hi {{input.name}}")], &["name"]);
    let trial = tried(&bench, &before, &now, FREE).await;
    let case = &trial.cases[0];
    assert_eq!(case.verdict, Some(Verdict::Broken));
    assert_eq!(case.was, Some(Verdict::Same));
    assert!(!case.now.as_ref().unwrap().problem.is_empty());
}

#[tokio::test]
async fn a_test_goes_back_to_the_day_and_the_list_of_then() {
    let bench = Bench::new();
    let pick = |more: Value| {
        let mut changes = vec![json!({"op": "new"})];
        changes.extend(more.as_array().unwrap().clone());
        step(
            "pick",
            "data",
            json!({"data": {"source": "{{input.list}}", "changes": changes}}),
        )
    };
    let before = saved(
        &bench,
        vec![pick(json!([])), tell("{{run.date}} {{node.pick.output}}")],
        &["list"],
    );
    let list = |text: &str| inputs(&[("list", text)]);
    bench.go(&before, "one", &list("[\"a\",\"b\"]")).await;
    bench.go(&before, "two", &list("[\"a\",\"b\",\"c\"]")).await;
    bench.go(&before, "three", &list("[\"c\",\"d\"]")).await;
    let mut example = bench.engine().keep_example("two").unwrap();
    assert!(example.expected.actions[0].text.contains('c'));
    assert!(!example.expected.actions[0].text.contains('b'));
    // The question of the list is another one, so it is worked out again.
    let now = saved(
        &bench,
        vec![
            pick(json!([{"op": "first", "count": 5}])),
            tell("{{run.date}} {{node.pick.output}}"),
        ],
        &["list"],
    );
    let trial = tried(&bench, &before, &now, FREE).await;
    assert_eq!(
        trial.cases[0].verdict,
        Some(Verdict::Same),
        "{:#?}",
        trial.cases[0]
    );
    example.at = "2026-03-01T12:00:00Z".parse().unwrap();
    bench.db.save_example(example).unwrap();
    let trial = tried(&bench, &before, &now, FREE).await;
    let now = trial.cases[0].now.as_ref().unwrap();
    assert!(now.actions[0].text.starts_with("2026-03-01"), "{now:#?}");
}

#[tokio::test]
async fn typed_examples_can_be_changed_and_a_deleted_workflow_takes_them_along() {
    let bench = Bench::new();
    let ai = Ai::new(&bench);
    let steps = vec![think("{{input.guest}}"), tell("{{node.think.output}}")];
    let workflow = saved(&bench, steps, &["guest"]);
    let typed: Example = serde_json::from_value(json!({
        "id": "", "workflowId": "w", "name": " Iman ", "inputs": {"guest": "Iman"},
        "at": "2026-12-12T10:00:00Z", "expected": {"text": "Dear Iman"},
    }))
    .unwrap();
    let mut example = bench.db.save_example(typed).unwrap();
    assert_eq!(example.name, "Iman");
    let trial = tried(&bench, &workflow, &workflow, FREE).await;
    assert_eq!(trial.cases[0].verdict, Some(Verdict::Untested));
    let trial = tried(&bench, &workflow, &workflow, ASK).await;
    assert_eq!(trial.cases[0].asked, ["think"]);
    assert_eq!(ai.calls(), 1);

    // A new name keeps the answers, other values do not.
    example.name = "Iman, late".into();
    let example = bench.db.save_example(example).unwrap();
    assert_eq!(example.stored, ["think"]);
    let mut other = example.clone();
    other.inputs.insert("guest".into(), "Vale".into());
    assert_eq!(bench.db.save_example(other).unwrap().stored.len(), 0);
    let nameless = Example {
        name: "  ".into(),
        ..example.clone()
    };
    assert!(bench.db.save_example(nameless).is_err());
    let off = Example {
        enabled: false,
        ..example
    };
    bench.db.save_example(off).unwrap();
    let none = bench.engine().new_trial(None, &workflow, &[], FREE, None);
    assert!(none.is_err());

    assert!(bench.db.delete_workflow("w").unwrap());
    assert!(bench.db.list_examples("w").unwrap().is_empty());
    assert!(bench.db.list_trials("w").unwrap().is_empty());
}

#[tokio::test]
async fn a_failed_run_that_went_on_is_an_example_of_its_end() {
    let bench = Bench::new();
    let dir = tempfile::tempdir().unwrap();
    let file = dir.path().join("late.txt").to_string_lossy().into_owned();
    let read = step(
        "read",
        "command",
        json!({"executable": "cat", "args": [file]}),
    );
    let workflow = saved(&bench, vec![read, tell("{{node.read.output}}")], &[]);
    let run = bench.go(&workflow, "real", &HashMap::new()).await;
    assert_eq!(run, RunStatus::Failed);
    let broken = bench.engine().example_of_run("real").unwrap();
    assert!(
        broken.expected.problem.contains("failed") || broken.expected.problem.contains("exit"),
        "{}",
        broken.expected.problem
    );
    std::fs::write(dir.path().join("late.txt"), "Here").unwrap();
    assert_eq!(go_on(&bench, "real", "again").await, RunStatus::Succeeded);
    let example = bench.engine().keep_example("again").unwrap();
    assert_eq!(example.expected.actions[0].text, "Here");
    assert_eq!(example.expected.problem, "");
}

#[test]
fn it_compares_texts_fields_and_actions_as_the_screen_does() {
    #[derive(Deserialize)]
    struct Pair {
        name: String,
        then: Outcome,
        now: Outcome,
        changes: Vec<Change>,
    }
    let pairs: Vec<Pair> =
        serde_json::from_str(include_str!("../../../src/test/examples.json")).unwrap();
    assert!(pairs.len() > 3);
    for pair in pairs {
        assert_eq!(
            changes(&pair.then, &pair.now),
            pair.changes,
            "{}",
            pair.name
        );
    }
}
