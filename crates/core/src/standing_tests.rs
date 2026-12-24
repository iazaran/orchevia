//! Approvals that learn, through the engine.

use crate::db::{RunStatus, SqliteDb};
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

#[tokio::test]
async fn it_ends_when_the_person_says_so_or_a_step_may_do_more() {
    let mut b = Bench::new();
    b.save(|w| {
        w.nodes[2].kind = crate::NodeKind::Agent;
        w.nodes[2].config =
            serde_json::from_value(json!({"agentProfileId":"p","prompt":"Write it"})).unwrap();
    });
    let profile = |level: &str| -> crate::agents::AgentProfile {
        serde_json::from_value(json!({
            "id": "p", "name": "P", "adapter": "claude", "extraArgs": [],
            "workingDirMode": "node", "defaultTimeoutSecs": 60, "permissionLevel": level
        }))
        .unwrap()
    };
    b.db.upsert_agent_profile(&profile("cliSettings")).unwrap();
    // The decisions, without an AI that would run.
    let wait = |b: &mut Bench| {
        b.runs += 1;
        let id = format!("run-{}", b.runs);
        b.db.create_run_with_workflow(&id, &b.workflow, &Default::default())
            .unwrap();
        b.db.record_node_result(crate::db::NewNodeResult::simple(
            &id, "ask", "paused", None, None,
        ))
        .unwrap();
        b.db.finish_run(&id, RunStatus::Paused).unwrap();
        id
    };
    let mut last = String::new();
    for _ in 0..3 {
        last = wait(&mut b);
        assert!(b.db.decide_paused_run(&last, true, "", None).unwrap());
    }
    let_pass(&b.db, &last, "ask").unwrap();
    let pass = |b: &Bench| crate::standing::pass(&b.db, &b.workflow, "now", "ask").unwrap();
    assert_eq!(pass(&b).unwrap().left, TIMES - 1);
    b.db.upsert_agent_profile(&profile("fullAccess")).unwrap();
    assert_eq!(pass(&b), None);
    let run = wait(&mut b);
    assert_eq!(b.ended(&run), Some(Ended::More));

    assert!(b.db.decide_paused_run(&run, true, "", None).unwrap());
    let_pass(&b.db, &run, "ask").unwrap();
    assert!(pass(&b).is_some());
    ask_again(&b.db, "w", "ask").unwrap();
    assert_eq!(pass(&b), None);
    let run = wait(&mut b);
    assert_eq!(b.ended(&run), None);
}

#[test]
fn what_cannot_be_read_asks() {
    let b = Bench::new();
    b.db.set_setting(SETTING, "{broken").unwrap();
    assert!(standing(&b.db, "w").unwrap().is_empty());
    assert_eq!(
        crate::standing::pass(&b.db, &b.workflow, "now", "ask").unwrap(),
        None
    );
}
