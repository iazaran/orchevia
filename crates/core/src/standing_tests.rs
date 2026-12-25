//! Approvals that learn, through the engine.

use crate::db::{NewNodeResult, RunStatus, SqliteDb};
use crate::engine::{CancellationRegistry, Engine};
use crate::run_controls::RunOptions;
use crate::standing::{ask_again, habit, let_pass, standing, Ended, SETTING, TIMES};
use crate::workflow::Workflow;
use serde_json::json;
use std::sync::Arc;

struct Bench {
    db: Arc<SqliteDb>,
    engine: Engine,
    workflow: Workflow,
    runs: usize,
}

impl Bench {
    /// Start → approval → a data step → end.
    fn new() -> Self {
        let db = Arc::new(SqliteDb::open_in_memory().unwrap());
        let workflow = Workflow::from_json(
            &json!({"schemaVersion":6,"id":"w","name":"Newsletter",
                "nodes":[{"id":"s","type":"start"},
                    {"id":"ask","type":"approval","config":{"message":"Send it?"}},
                    {"id":"after","type":"data","config":{"data":{"source":"[1,2]","changes":[{"op":"first","count":1}]}}},
                    {"id":"e","type":"end"}],
                "edges":[{"id":"1","source":"s","target":"ask"},
                    {"id":"2","source":"ask","target":"after"},
                    {"id":"3","source":"after","target":"e"}]})
            .to_string(),
        )
        .unwrap();
        db.upsert_workflow(&workflow).unwrap();
        Self {
            engine: Engine::new(db.clone(), CancellationRegistry::default()),
            db,
            workflow,
            runs: 0,
        }
    }

    async fn start(&mut self) -> String {
        self.start_with(RunOptions::default()).await
    }

    async fn start_with(&mut self, options: RunOptions) -> String {
        self.runs += 1;
        let id = format!("run-{}", self.runs);
        self.engine
            .start_run_with_options(&self.workflow, &id, &Default::default(), &options)
            .unwrap();
        self.engine.execute(self.workflow.clone(), id.clone()).await;
        id
    }

    fn status(&self, run: &str) -> RunStatus {
        self.db.get_run(run).unwrap().unwrap().status
    }

    async fn decide(&self, run: &str, yes: bool, note: Option<&str>) {
        self.engine
            .approve_run(run, yes, note, self.workflow.clone())
            .await
            .unwrap();
    }

    /// Say yes in some runs.
    async fn agree(&mut self, times: usize) -> String {
        let mut last = String::new();
        for _ in 0..times {
            last = self.start().await;
            assert_eq!(self.status(&last), RunStatus::Paused);
            self.decide(&last, true, None).await;
        }
        last
    }

    fn save(&mut self, change: impl FnOnce(&mut Workflow)) {
        change(&mut self.workflow);
        self.db.upsert_workflow(&self.workflow).unwrap();
    }

    fn ended(&self, run: &str) -> Option<Ended> {
        habit(&self.db, run).unwrap().unwrap().ended
    }
}

#[tokio::test]
async fn it_is_offered_after_a_few_yeses_and_asks_again_after_its_times() {
    let mut b = Bench::new();
    let first = b.start().await;
    let known = habit(&b.db, &first).unwrap().unwrap();
    assert_eq!((known.in_a_row, known.offered), (0, false));
    b.decide(&first, true, None).await;
    assert!(let_pass(&b.db, &first, "ask").is_err(), "once is no habit");
    b.agree(1).await;
    let third = b.start().await;
    let known = habit(&b.db, &third).unwrap().unwrap();
    assert_eq!((known.in_a_row, known.offered), (2, true));
    // Only after the yes itself.
    assert!(let_pass(&b.db, &third, "ask").is_err());
    b.decide(&third, true, None).await;
    // Another run is not the one that was decided last.
    assert!(let_pass(&b.db, &first, "ask").is_err());
    assert_eq!(let_pass(&b.db, &third, "ask").unwrap().left, TIMES);

    for left in (0..TIMES).rev() {
        let run = b.start().await;
        assert_eq!(b.status(&run), RunStatus::Succeeded);
        let rows = b.db.list_node_results(&run).unwrap();
        let row = rows.iter().find(|row| row.node_id == "ask").unwrap();
        assert_eq!(row.status, "approved");
        let about: serde_json::Value = serde_json::from_str(&row.structured_json).unwrap();
        assert_eq!(about["standing"]["left"], left);
        assert!(rows.iter().all(|row| row.status != "paused"));
    }
    assert!(standing(&b.db, "w").unwrap().is_empty());
    let again = b.start().await;
    assert_eq!(b.status(&again), RunStatus::Paused);
    let known = habit(&b.db, &again).unwrap().unwrap();
    assert_eq!((known.ended, known.offered), (Some(Ended::Used), true));
    // One yes renews it.
    b.decide(&again, true, None).await;
    let_pass(&b.db, &again, "ask").unwrap();
    let run = b.start().await;
    assert_eq!(b.status(&run), RunStatus::Succeeded);
    // The evidence never calls that a decision of now.
    let kinds = |run: &str| -> Vec<crate::evidence::DecisionKind> {
        let found = crate::evidence::of_run(&b.db, run).unwrap();
        found.decisions.iter().map(|one| one.kind).collect()
    };
    assert_eq!(kinds(&run), [crate::evidence::DecisionKind::ByItself]);
    assert_eq!(kinds(&again), [crate::evidence::DecisionKind::Approved]);
}

#[tokio::test]
async fn a_no_a_note_and_practice_are_no_habit() {
    let mut b = Bench::new();
    b.agree(2).await;
    let no = b.start().await;
    b.decide(&no, false, None).await;
    b.agree(2).await;
    let noted = b.start().await;
    b.decide(&noted, true, Some("Only the first page.")).await;
    let run = b.agree(2).await;
    assert!(let_pass(&b.db, &run, "ask").is_err());

    let practice = b
        .start_with(RunOptions {
            dry_run: true,
            ..RunOptions::default()
        })
        .await;
    assert_eq!(b.status(&practice), RunStatus::Paused);
    assert_eq!(habit(&b.db, &practice).unwrap(), None);
    b.decide(&practice, true, None).await;
    assert!(let_pass(&b.db, &practice, "ask").is_err());

    // Practice uses none of the times.
    let run = b.agree(1).await;
    let_pass(&b.db, &run, "ask").unwrap();
    let practice = b
        .start_with(RunOptions {
            dry_run: true,
            ..RunOptions::default()
        })
        .await;
    assert_eq!(b.status(&practice), RunStatus::Paused);
    assert_eq!(standing(&b.db, "w").unwrap()[0].left, TIMES);
}

#[tokio::test]
async fn a_changed_workflow_asks_again() {
    let mut b = Bench::new();
    let run = b.agree(3).await;
    let_pass(&b.db, &run, "ask").unwrap();
    // Names and places change nothing.
    b.save(|w| {
        w.name = "Monthly letter".into();
        w.nodes[2].label = Some("Split".into());
        w.nodes[2].position.x = 300.0;
    });
    let run = b.start().await;
    assert_eq!(b.status(&run), RunStatus::Succeeded);
    b.save(|w| w.nodes[1].config.message = Some("Send it to everyone?".into()));
    let run = b.start().await;
    assert_eq!(b.status(&run), RunStatus::Paused);
    assert_eq!(b.ended(&run), Some(Ended::Changed));
    // The earlier yeses were for another workflow.
    assert!(!habit(&b.db, &run).unwrap().unwrap().offered);
}

#[tokio::test]
async fn a_run_that_went_wrong_asks_again_and_a_new_yes_counts() {
    let mut b = Bench::new();
    let run = b.agree(3).await;
    let_pass(&b.db, &run, "ask").unwrap();
    let wrong = b.start().await;
    b.db.finish_run(&wrong, RunStatus::Failed).unwrap();
    let run = b.start().await;
    assert_eq!(b.status(&run), RunStatus::Paused);
    assert_eq!(b.ended(&run), Some(Ended::Wrong));
    b.decide(&run, true, None).await;
    let_pass(&b.db, &run, "ask").unwrap();
    for _ in 0..2 {
        let run = b.start().await;
        assert_eq!(b.status(&run), RunStatus::Succeeded);
    }
}

#[test]
fn it_ends_when_the_person_says_so_or_a_step_may_do_more() {
    let mut b = Bench::new();
    b.save(|w| {
        w.nodes[2].kind = crate::NodeKind::Agent;
        w.nodes[2].config =
            serde_json::from_value(json!({"agentProfileId":"p","prompt":"Write it"})).unwrap();
    });
    b.db.upsert_agent_profile(&profile("p", "appDefault"))
        .unwrap();
    let mut last = String::new();
    for _ in 0..3 {
        last = b.question(&[]);
        b.yes(&last);
    }
    let_pass(&b.db, &last, "ask").unwrap();
    assert_eq!(b.look(&[]).unwrap().left, TIMES - 1);
    // The setting of the whole app counts too, also with the same profile.
    b.db.set_setting(crate::agents::PERMISSION_DEFAULT_SETTING, "fullAccess")
        .unwrap();
    assert_eq!(b.look(&[]), None);
    let run = b.question(&[]);
    assert_eq!(b.ended(&run), Some(Ended::More));
    // The earlier yeses were for an AI that could do less.
    b.yes(&run);
    assert!(let_pass(&b.db, &run, "ask").is_err());

    for _ in 0..2 {
        last = b.question(&[]);
        b.yes(&last);
    }
    let_pass(&b.db, &last, "ask").unwrap();
    assert!(b.look(&[]).is_some());
    ask_again(&b.db, "w", "ask").unwrap();
    assert_eq!(b.look(&[]), None);
    // An old yes brings nothing back. Only a new one does.
    assert!(let_pass(&b.db, &last, "ask").is_err());
    let run = b.question(&[]);
    assert_eq!(b.ended(&run), None, "the person knows");
    b.yes(&run);
    let_pass(&b.db, &run, "ask").unwrap();
    assert!(b.look(&[]).is_some());
}

fn profile(id: &str, level: &str) -> crate::agents::AgentProfile {
    serde_json::from_value(json!({
        "id": id, "name": id, "adapter": "claude", "extraArgs": [],
        "workingDirMode": "node", "defaultTimeoutSecs": 60, "permissionLevel": level
    }))
    .unwrap()
}

/// Questions and answers without a step that would run.
impl Bench {
    fn begin(&mut self, inputs: &[(&str, &str)], event: bool) -> String {
        self.runs += 1;
        let id = format!("run-{}", self.runs);
        let inputs = (inputs.iter())
            .map(|(name, value)| ((*name).to_string(), (*value).to_string()))
            .collect();
        let watcher = event.then(|| self.db.get_watcher("x").unwrap().unwrap());
        let execution = crate::run_controls::RunExecution {
            event: watcher.map(|watcher| crate::scheduler::event_of(&id, &self.workflow, &watcher)),
            ..Default::default()
        };
        self.db
            .create_run_with_execution(&id, &self.workflow, &inputs, &execution)
            .unwrap();
        id
    }

    fn question_of(&mut self, id: String) -> String {
        let asked = crate::standing::asked(&self.db, &id).unwrap();
        self.db
            .record_node_result(NewNodeResult {
                structured_json: &json!({ "asked": asked }).to_string(),
                ..NewNodeResult::simple(&id, "ask", "paused", None, None)
            })
            .unwrap();
        self.db.finish_run(&id, RunStatus::Paused).unwrap();
        id
    }

    fn question(&mut self, inputs: &[(&str, &str)]) -> String {
        let id = self.begin(inputs, false);
        self.question_of(id)
    }

    fn yes(&self, run: &str) {
        assert!(self.db.decide_paused_run(run, true, "", None).unwrap());
    }

    /// Whether a new run would go on by itself.
    fn look(&mut self, inputs: &[(&str, &str)]) -> Option<crate::standing::Standing> {
        let id = self.begin(inputs, false);
        let passed = crate::standing::pass(&self.db, &id, "ask").unwrap().0;
        passed.map(|passed| passed.standing)
    }
}

#[test]
fn every_step_counts_not_only_the_kinds_of_rights() {
    let mut b = Bench::new();
    b.save(|w| {
        let config = |id: &str| {
            serde_json::from_value(json!({"agentProfileId": id, "prompt": "Write it"})).unwrap()
        };
        w.nodes[2].kind = crate::NodeKind::Agent;
        w.nodes[2].config = config("strong");
        let mut second = w.nodes[2].clone();
        second.id = "second".into();
        second.config = config("weak");
        w.nodes.push(second);
    });
    b.db.upsert_agent_profile(&profile("strong", "fullAccess"))
        .unwrap();
    b.db.upsert_agent_profile(&profile("weak", "cliSettings"))
        .unwrap();
    let mut last = String::new();
    for _ in 0..3 {
        last = b.question(&[]);
        b.yes(&last);
    }
    let_pass(&b.db, &last, "ask").unwrap();
    assert!(b.look(&[]).is_some());
    // The workflow as a whole may do nothing new, but this step does.
    b.db.upsert_agent_profile(&profile("weak", "fullAccess"))
        .unwrap();
    assert_eq!(b.look(&[]), None);
}

#[test]
fn another_value_or_key_is_another_question() {
    let mut b = Bench::new();
    b.save(|w| {
        w.nodes[2].kind = crate::NodeKind::Http;
        w.nodes[2].config = serde_json::from_value(json!({"http": {
            "url": "https://{{input.stage}}.example.com", "method": "post",
            "auth": {"type": "bearer", "key": "Shop"}}}))
        .unwrap();
    });
    let key = |at: &str| {
        json!([{"name": "Shop", "hosts": ["example.com"], "ending": "", "updatedAt": at}])
            .to_string()
    };
    let old = key("2026-12-01T10:00:00Z");
    b.db.set_setting("keys.list", &old).unwrap();
    let test = [("stage", "test")];
    for _ in 0..2 {
        let run = b.question(&test);
        b.yes(&run);
    }
    let live = b.question(&[("stage", "live")]);
    b.yes(&live);
    assert!(let_pass(&b.db, &live, "ask").is_err(), "not the same place");
    let mut last = String::new();
    for _ in 0..3 {
        last = b.question(&test);
        b.yes(&last);
    }
    let_pass(&b.db, &last, "ask").unwrap();
    assert!(b.look(&test).is_some());
    assert_eq!(b.look(&[("stage", "live")]), None);
    let run = b.question(&test);
    assert_eq!(b.ended(&run), Some(Ended::Changed));
    b.yes(&run);
    let_pass(&b.db, &run, "ask").unwrap();
    // The same name with another value behind it.
    b.db.set_setting("keys.list", &key("2026-12-02T10:00:00Z"))
        .unwrap();
    assert_eq!(b.look(&test), None);
}

impl Bench {
    fn watch(&self, watcher: serde_json::Value) {
        let mut all = json!({
            "id": "x", "name": "x", "workflowId": "w", "repoDir": "", "enabled": true
        });
        for (name, value) in watcher.as_object().unwrap() {
            all[name] = value.clone();
        }
        self.db
            .upsert_watcher(&serde_json::from_value(all).unwrap())
            .unwrap();
    }

    /// Whether a run that the watcher starts would go on by itself.
    fn event(&mut self, inputs: &[(&str, &str)]) -> bool {
        let inputs = [&[("automationId", "x")], inputs].concat();
        let id = self.begin(&inputs, true);
        (crate::standing::pass(&self.db, &id, "ask").unwrap().0).is_some()
    }

    fn let_events_pass(&mut self, events: [&[(&str, &str)]; 3]) {
        let mut last = String::new();
        for inputs in events {
            let inputs = [&[("automationId", "x")], inputs].concat();
            let id = self.begin(&inputs, true);
            last = self.question_of(id);
            self.yes(&last);
        }
        let_pass(&self.db, &last, "ask").unwrap();
    }
}

#[test]
fn an_event_may_bring_something_else_every_time() {
    let mut b = Bench::new();
    let news = |words: &str| {
        json!({"kind": "newEntry", "address": "https://news.test",
            "words": words, "inputs": {"tone": "short"}})
    };
    b.watch(news("jazz"));
    b.let_events_pass([
        &[("entryTitle", "One"), ("tone", "short")],
        &[("entryTitle", "Two"), ("tone", "short")],
        &[("entryTitle", "Three"), ("tone", "short")],
    ]);
    assert!(b.event(&[("entryTitle", "Four"), ("tone", "short")]));
    // What the person chose for the watcher is not from the event.
    assert!(!b.event(&[("entryTitle", "Five"), ("tone", "long")]));

    // Neither is what it looks for: as it was when the run began, whatever
    // happens to the watcher after that.
    let mut b = Bench::new();
    b.watch(news("jazz"));
    b.let_events_pass([
        &[("entryTitle", "One"), ("tone", "short")],
        &[("entryTitle", "Two"), ("tone", "short")],
        &[("entryTitle", "Three"), ("tone", "short")],
    ]);
    let four = [
        ("automationId", "x"),
        ("entryTitle", "Four"),
        ("tone", "short"),
    ];
    let jazz = [b.begin(&four, true), b.begin(&four, true)];
    b.watch(news("rock"));
    let rock = b.begin(&four, true);
    let passes = |run: &str| {
        let passed = crate::standing::pass(&b.db, run, "ask").unwrap().0;
        passed.is_some()
    };
    assert!(passes(&jazz[0]));
    b.db.delete_watcher("x").unwrap();
    assert!(passes(&jazz[1]));
    assert!(!passes(&rock));
}

/// The one pull request that a watcher follows is the person's choice.
#[test]
fn another_pull_request_to_follow_asks_again() {
    let mut b = Bench::new();
    let follow = |number: u64| json!({"kind": "prUpdated", "prNumber": number, "repoDir": "/r"});
    b.watch(follow(12));
    b.let_events_pass([
        &[("prNumber", "12"), ("prHeadSha", "a")],
        &[("prNumber", "12"), ("prHeadSha", "b")],
        &[("prNumber", "12"), ("prHeadSha", "c")],
    ]);
    assert!(b.event(&[("prNumber", "12"), ("prHeadSha", "d")]));
    b.watch(follow(13));
    assert!(!b.event(&[("prNumber", "13"), ("prHeadSha", "e")]));

    // One that takes every pull request finds the number.
    let mut b = Bench::new();
    b.save(|w| w.nodes[1].config.message = Some("Answer {{input.prNumber}}?".into()));
    b.watch(json!({"kind": "reviewRequested", "repoDir": "/r"}));
    b.let_events_pass([
        &[("prNumber", "1"), ("prHeadSha", "a")],
        &[("prNumber", "2"), ("prHeadSha", "b")],
        &[("prNumber", "3"), ("prHeadSha", "c")],
    ]);
    assert!(b.event(&[("prNumber", "4"), ("prHeadSha", "d")]));
}

#[test]
fn a_new_receiver_of_the_messages_asks_again() {
    let mut b = Bench::new();
    b.save(|w| {
        w.nodes[2].kind = crate::NodeKind::Message;
        w.nodes[2].config = serde_json::from_value(json!({"message": "Done"})).unwrap();
    });
    let team = |error: serde_json::Value, name: &str| {
        json!([{"id": "team", "kind": "slack", "name": name, "enabled": true,
            "target": "hooks.slack.com", "addressId": "a1", "lastError": error}])
        .to_string()
    };
    let phone = |on: bool| {
        json!([{"id": "phone", "kind": "browser", "name": "Phone", "enabled": on,
            "target": "", "browser": "b1"}])
        .to_string()
    };
    let set = |b: &Bench, services: String, browsers: String| {
        b.db.set_setting("alerts.channels", &services).unwrap();
        b.db.set_setting("alerts.browsers", &browsers).unwrap();
    };
    set(&b, team(json!(null), "Team"), phone(false));
    let mut last = String::new();
    for _ in 0..3 {
        last = b.question(&[]);
        b.yes(&last);
    }
    let_pass(&b.db, &last, "ask").unwrap();
    // Whether the last message arrived says nothing about who gets this one.
    set(&b, team(json!("It did not answer."), "Us"), phone(false));
    assert!(b.look(&[]).is_some());
    // A run that went on by itself tells nobody else either.
    let went = b.begin(&[], false);
    let passed = crate::standing::pass(&b.db, &went, "ask").unwrap().0;
    let note = serde_json::to_string(&passed.unwrap()).unwrap();
    let approved = |node: &str, about: &str| {
        let row = NewNodeResult::simple(&went, node, "approved", Some(0), None);
        b.db.record_node_result(NewNodeResult {
            structured_json: about,
            ..row
        })
        .unwrap();
    };
    approved("ask", &note);
    use crate::standing::MayGet;
    let who = |to: &str| crate::standing::may_get(&b.db, &went, to).unwrap();
    let same = |to: &str| who(to) != MayGet::Changed;
    // Exactly these get it, whoever is added while it is on its way.
    let these = vec![("team".to_string(), "a1".to_string())];
    assert_eq!(who(""), MayGet::These(these));
    set(&b, team(json!(null), "Team"), phone(true));
    assert!(!same("") && same("inbox"));
    // The person said yes since then, at first to something else.
    approved("other", "{}");
    assert!(!same(""));
    approved("ask", "{}");
    assert_eq!(who(""), MayGet::Named);
    assert_eq!(b.look(&[]), None);
    let run = b.question(&[]);
    assert_eq!(b.ended(&run), Some(Ended::More));
}

#[test]
fn a_name_counts_when_a_step_writes_it() {
    let mut b = Bench::new();
    b.save(|w| w.nodes[1].config.message = Some("Send {{workflow.name}}?".into()));
    let mut last = String::new();
    for _ in 0..3 {
        last = b.question(&[]);
        b.yes(&last);
    }
    let_pass(&b.db, &last, "ask").unwrap();
    b.save(|w| w.name = "Another".into());
    assert_eq!(b.look(&[]), None);
}

#[tokio::test]
async fn a_failed_run_counts_also_after_it_left_the_history() {
    let mut b = Bench::new();
    let run = b.agree(3).await;
    let_pass(&b.db, &run, "ask").unwrap();
    let wrong = b.start().await;
    // A run that ended well later does not make up for it.
    let good = b.start().await;
    assert_eq!(b.status(&good), RunStatus::Succeeded);
    b.db.finish_run(&wrong, RunStatus::Failed).unwrap();
    b.db.delete_run(&wrong).unwrap();
    let run = b.start().await;
    assert_eq!(b.status(&run), RunStatus::Paused);
    assert_eq!(b.ended(&run), Some(Ended::Wrong));
}

/// Start → approval → a step that works → one that fails → end.
fn fails_after(b: &mut Bench, last: &str) {
    b.save(|w| {
        let mut broken = w.nodes[2].clone();
        broken.id = "broken".into();
        // A step whose work a run that goes on keeps.
        w.nodes[2].config = serde_json::from_value(
            json!({"data":{"source": "[1,2]", "read": "json", "changes":[{"op":"new"}]}}),
        )
        .unwrap();
        broken.config = serde_json::from_value(
            json!({"data":{"source": last, "read": "json", "changes":[{"op":"first","count":1}]}}),
        )
        .unwrap();
        w.nodes.retain(|node| node.id != "broken");
        w.nodes.push(broken);
        w.edges = serde_json::from_value(json!([
            {"id":"1","source":"s","target":"ask"},
            {"id":"2","source":"ask","target":"after"},
            {"id":"3","source":"after","target":"broken"},
            {"id":"4","source":"broken","target":"e"}
        ]))
        .unwrap();
    });
}

#[tokio::test]
async fn going_on_after_a_failure_asks_when_nobody_looked() {
    let mut b = Bench::new();
    fails_after(&mut b, "{half");
    let mut last = String::new();
    for _ in 0..3 {
        last = b.start().await;
        b.decide(&last, true, None).await;
        assert_eq!(b.status(&last), RunStatus::Failed);
    }
    let_pass(&b.db, &last, "ask").unwrap();
    let by_itself = b.start().await;
    assert_eq!(b.status(&by_itself), RunStatus::Failed);

    let go_on = |b: &Bench, from: &str, id: &str, changed: bool| {
        b.engine.go_on(from, id, changed, None, id).unwrap();
        b.db.get_run_snapshot(id).unwrap().unwrap()
    };
    let workflow = go_on(&b, &by_itself, "again", false);
    b.engine.execute(workflow, "again".into()).await;
    assert_eq!(b.status("again"), RunStatus::Paused);
    // The yes of a person still counts for the same steps.
    let workflow = go_on(&b, &last, "kept", false);
    b.engine.execute(workflow, "kept".into()).await;
    assert_eq!(b.status("kept"), RunStatus::Failed);
    // What comes after it is something else now, so it is asked, and the step
    // that worked is not done again.
    fails_after(&mut b, "[3]");
    let workflow = go_on(&b, &last, "changed", true);
    b.engine.execute(workflow.clone(), "changed".into()).await;
    assert_eq!(b.status("changed"), RunStatus::Paused);
    b.engine
        .approve_run("changed", true, None, workflow)
        .await
        .unwrap();
    assert_eq!(b.status("changed"), RunStatus::Succeeded);
    let rows = b.db.list_node_results("changed").unwrap();
    let after = rows.iter().find(|row| row.node_id == "after").unwrap();
    assert!(after.structured_json.contains("reusedFrom"));
}

#[tokio::test]
async fn a_workflow_below_the_one_that_asks_counts_too() {
    let mut b = Bench::new();
    let flow = |id: &str, steps: serde_json::Value| {
        let steps = steps.as_array().unwrap().clone();
        let mut ids = vec!["s".to_string()];
        ids.extend(
            steps
                .iter()
                .map(|one| one["id"].as_str().unwrap().to_string()),
        );
        ids.push("e".into());
        let edges: Vec<_> = (ids.windows(2))
            .map(|two| json!({"id": two[0], "source": two[0], "target": two[1]}))
            .collect();
        let nodes: Vec<_> = std::iter::once(json!({"id":"s","type":"start"}))
            .chain(steps)
            .chain([json!({"id":"e","type":"end"})])
            .collect();
        let all = json!({"schemaVersion":6,"id":id,"name":id,"nodes":nodes,"edges":edges});
        Workflow::from_json(&all.to_string()).unwrap()
    };
    let low = |count: u32| {
        flow(
            "low",
            json!([{"id":"work","type":"data","config":{"data":{"source":"[1,2]",
                "changes":[{"op":"first","count":count}]}}}]),
        )
    };
    b.db.upsert_workflow(&low(1)).unwrap();
    let mid = json!([{"id":"ask","type":"approval","config":{"message":"Do it?"}},
        {"id":"go","type":"workflow","config":{"workflowId":"low"}}]);
    b.db.upsert_workflow(&flow("mid", mid)).unwrap();
    b.workflow = flow(
        "top",
        json!([{"id":"call","type":"workflow","config":{"workflowId":"mid"}}]),
    );
    b.db.upsert_workflow(&b.workflow).unwrap();
    let waiting = |b: &Bench| {
        let runs = b.db.list_all_runs().unwrap();
        let mut open = runs
            .into_iter()
            .filter(|run| run.workflow_id == "mid" && run.status == RunStatus::Paused);
        open.next().map(|run| run.id)
    };
    let mut last = String::new();
    for _ in 0..3 {
        b.start().await;
        last = waiting(&b).expect("asks");
        let workflow = b.db.get_run_snapshot(&last).unwrap().unwrap();
        b.engine
            .approve_run(&last, true, None, workflow)
            .await
            .unwrap();
    }
    let_pass(&b.db, &last, "ask").unwrap();
    b.start().await;
    assert_eq!(waiting(&b), None);
    let top = b.workflow.clone();
    b.db.upsert_workflow(&low(2)).unwrap();
    b.start().await;
    let run = waiting(&b).expect("asks again");
    assert_eq!(b.ended(&run), Some(Ended::Changed));
    b.engine.cancel_run(&run).unwrap();

    // The yes was for what comes after it here, not for another workflow that
    // runs the same one.
    b.db.upsert_workflow(&low(1)).unwrap();
    for _ in 0..3 {
        b.start().await;
        last = waiting(&b).expect("asks");
        let workflow = b.db.get_run_snapshot(&last).unwrap().unwrap();
        b.engine
            .approve_run(&last, true, None, workflow)
            .await
            .unwrap();
    }
    let_pass(&b.db, &last, "ask").unwrap();
    b.start().await;
    assert_eq!(waiting(&b), None);
    b.workflow = flow(
        "other",
        json!([{"id":"call","type":"workflow","config":{"workflowId":"mid"}},
            {"id":"then","type":"data","config":{"data":{"source":"[1,2]",
                "changes":[{"op":"first","count":1}]}}}]),
    );
    b.db.upsert_workflow(&b.workflow).unwrap();
    b.start().await;
    assert!(waiting(&b).is_some());
    b.workflow = top;
}

#[test]
fn what_cannot_be_read_asks() {
    let mut b = Bench::new();
    b.db.set_setting(SETTING, "{broken").unwrap();
    assert!(standing(&b.db, "w").unwrap().is_empty());
    assert_eq!(b.look(&[]), None);
}

#[test]
fn the_state_of_a_pull_request_is_no_standing_approval() {
    let row = |json: &str| {
        serde_json::from_value::<crate::db::StoredNodeResult>(serde_json::json!({
            "id": 1, "runId": "r", "nodeId": "ask", "status": "approved",
            "stdout": "", "stderr": "", "startedAt": "2026-12-24T10:00:00Z", "structuredJson": json,
        }))
        .unwrap()
    };
    assert!(crate::standing::by_itself(&row(
        r#"{"standing":{"left":4}}"#
    )));
    let exact = r#"{"exact":{"saw":{"standing":"open"}},"standing":"open"}"#;
    assert!(!crate::standing::by_itself(&row(exact)));
    assert!(!crate::standing::by_itself(&row("")));
}
