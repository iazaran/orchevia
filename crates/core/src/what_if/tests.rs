//! Cases with an answer that can be worked out by hand, and invented history.

use super::*;
use crate::invented::{at, paid, same, workflow, Past};
use crate::run_controls::{RunExecution, RunOptions};
use serde_json::{json, Value};

const SEC: f64 = 1_000.0;
const MIN: f64 = 60.0 * SEC;
const HOUR: f64 = 60.0 * MIN;

fn now() -> DateTime<Utc> {
    at("2026-12-24T12:00:00Z")
}

fn database() -> Arc<SqliteDb> {
    Arc::new(SqliteDb::open_in_memory().unwrap())
}

/// A command that works in a folder of its own, so runs go on side by side.
fn command(id: &str) -> Value {
    json!({"id": id, "type": "command", "config": {"executable": "true", "workingDir": "/tmp"}})
}

fn typed(what: What, step: &str, low: f64, high: f64) -> Assumed {
    Assumed {
        workflow_id: "w".into(),
        step_id: step.into(),
        what,
        low,
        high,
    }
}

/// Exactly that long.
fn took(step: &str, ms: f64) -> Assumed {
    typed(What::Took, step, ms, ms)
}

fn ask(db: &Arc<SqliteDb>, request: Request) -> WhatIf {
    look(
        db,
        &Request {
            workflow_id: "w".into(),
            ..request
        },
        now(),
    )
    .unwrap()
}

fn assume(db: &Arc<SqliteDb>, assumed: Vec<Assumed>) -> WhatIf {
    ask(
        db,
        Request {
            assumed,
            ..Request::default()
        },
    )
}

#[track_caller]
fn exactly(range: Option<Range>, value: f64) {
    let range = range.expect("a value");
    for one in [range.low, range.mid, range.high] {
        assert!((one - value).abs() < 0.01, "{range:?} is not {value}");
    }
}

#[track_caller]
fn about(value: f64, wanted: f64, apart: f64) {
    assert!(
        (value - wanted).abs() <= apart,
        "{value} is not {wanted} ± {apart}"
    );
}

fn line() -> Workflow {
    workflow(
        "w",
        json!([
            {"id": "start", "type": "start"},
            command("a"),
            command("b"),
            {"id": "ok", "type": "approval", "config": {"message": "Fine?"}},
            command("c"),
            {"id": "end", "type": "end"},
        ]),
        json!([
            ["start", "a"],
            ["a", "b"],
            ["b", "ok"],
            ["ok", "c"],
            ["c", "end"]
        ]),
    )
}

fn times() -> Vec<Assumed> {
    vec![
        took("a", 10.0 * SEC),
        took("b", 20.0 * SEC),
        typed(What::Wait, "ok", HOUR, HOUR),
        took("c", 5.0 * SEC),
    ]
}

#[test]
fn steps_after_each_other_add_up_and_the_approval_is_a_wait() {
    let db = database();
    db.upsert_workflow(&line()).unwrap();
    let found = assume(&db, times());
    exactly(found.before.typical_ms, 35.0 * SEC + HOUR);
    exactly(found.before.slow_ms, 35.0 * SEC + HOUR);
    exactly(found.before.work_ms, 35.0 * SEC);
    exactly(found.before.wait_ms, HOUR);
    exactly(Some(found.before.decisions), 1.0);
    exactly(Some(found.before.fails), 0.0);
    assert_eq!(found.before.waiting.len(), 1);
    assert_eq!(found.before.waiting[0].kind, PlaceKind::Approval);
    assert_eq!(found.before.waiting[0].step_id, "ok");
    exactly(Some(found.before.waiting[0].come), 1.0);
    // Nobody knows how much comes in, so nothing is said about it.
    assert_eq!(found.before.per_week, None);
    assert_eq!(found.before.waiting[0].pieces, None);
    assert!(found.after.is_none() && found.workflow.is_none());
    assert!(!found.view.enough);
}

#[test]
fn nothing_known_gives_no_number() {
    let db = database();
    db.upsert_workflow(&line()).unwrap();
    let found = assume(&db, Vec::new());
    assert_eq!(found.before.typical_ms, None);
    assert_eq!(found.before.cost_usd, None);
    let missing: Vec<_> = (found.before.missing.iter())
        .map(|one| (one.step_id.as_str(), one.what))
        .collect();
    assert_eq!(
        missing,
        [
            ("a", What::Took),
            ("b", What::Took),
            ("ok", What::Wait),
            ("c", What::Took)
        ]
    );
}

#[test]
fn steps_beside_each_other_take_as_long_as_the_longest() {
    let db = database();
    let wf = workflow(
        "w",
        json!([
            {"id": "start", "type": "start"},
            command("a"),
            command("b"),
            command("c"),
            {"id": "end", "type": "end"},
        ]),
        json!([
            ["start", "a"],
            ["start", "b"],
            ["a", "c"],
            ["b", "c"],
            ["c", "end"]
        ]),
    );
    db.upsert_workflow(&wf).unwrap();
    let found = assume(
        &db,
        vec![
            took("a", 10.0 * SEC),
            took("b", 30.0 * SEC),
            took("c", 5.0 * SEC),
        ],
    );
    exactly(found.before.typical_ms, 35.0 * SEC);
}

#[test]
fn at_most_four_steps_work_at_a_time() {
    let db = database();
    let mut nodes = vec![json!({"id": "start", "type": "start"})];
    let mut edges = Vec::new();
    for id in ["a", "b", "c", "d", "e"] {
        nodes.push(command(id));
        edges.push(json!(["start", id]));
        edges.push(json!([id, "end"]));
    }
    nodes.push(json!({"id": "end", "type": "end"}));
    let wf = workflow("w", json!(nodes), json!(edges));
    db.upsert_workflow(&wf).unwrap();
    let all = ["a", "b", "c", "d", "e"].map(|id| took(id, 10.0 * SEC));
    exactly(assume(&db, all.to_vec()).before.typical_ms, 20.0 * SEC);
}

#[test]
fn an_approval_waits_until_nothing_else_is_at_work() {
    let db = database();
    let wf = workflow(
        "w",
        json!([
            {"id": "start", "type": "start"},
            {"id": "ok", "type": "approval", "config": {"message": "Fine?"}},
            command("a"),
            command("b"),
            {"id": "end", "type": "end"},
        ]),
        json!([
            ["start", "ok"],
            ["start", "a"],
            ["a", "b"],
            ["ok", "end"],
            ["b", "end"]
        ]),
    );
    db.upsert_workflow(&wf).unwrap();
    let found = assume(
        &db,
        vec![
            took("a", 10.0 * SEC),
            took("b", 20.0 * SEC),
            typed(What::Wait, "ok", MIN, MIN),
        ],
    );
    // The approval stands first in the workflow and is asked before "a".
    exactly(found.before.typical_ms, 90.0 * SEC);
    exactly(found.before.wait_ms, 60.0 * SEC);
}

/// Work, a check, and back to the work when it is not good.
fn round(visits: u32) -> Workflow {
    let mut work = command("work");
    work["config"]["maxVisits"] = json!(visits);
    workflow(
        "w",
        json!([
            {"id": "start", "type": "start"},
            work,
            {"id": "good", "type": "condition", "config": {"maxVisits": visits, "condition": {
                "logic": "and", "clauses": [{"left": "node.work.exitCode", "op": "equals", "right": "0"}]}}},
            command("after"),
            {"id": "end", "type": "end"},
        ]),
        json!([
            ["start", "work"],
            ["work", "good"],
            ["good", "after", "true"],
            ["good", "work", "false"],
            ["after", "end"]
        ]),
    )
}

#[test]
fn a_loop_ends_at_its_limit() {
    let db = database();
    db.upsert_workflow(&round(3)).unwrap();
    let known = |yes: f64| {
        assume(
            &db,
            vec![
                took("work", 10.0 * SEC),
                took("after", SEC),
                typed(What::Yes, "good", yes, yes),
            ],
        )
    };
    let always = known(1.0).before;
    exactly(always.typical_ms, 11.0 * SEC);
    exactly(Some(always.fails), 0.0);
    let never = known(0.0).before;
    exactly(Some(never.fails), 1.0);
    exactly(never.work_ms, 30.0 * SEC);
    assert_eq!(never.typical_ms, None);
    assert_eq!(never.fails_at[0].step_id, "good");
    // Good in one of two: three tries leave an eighth that never is.
    let half = known(0.5).before;
    about(half.fails.mid, 0.125, 0.02);
    // 10 s, and 10 s more in a half and in a quarter; "after" in seven eighths.
    about(half.work_ms.unwrap().mid, 17_500.0 + 875.0, 500.0);
}

#[test]
fn trying_again_helps_as_often_as_the_person_typed() {
    let db = database();
    db.upsert_workflow(&line()).unwrap();
    let mut assumed = times();
    assumed.push(typed(What::Fails, "a", 0.5, 0.5));
    let found = ask(
        &db,
        Request {
            assumed,
            changes: vec![Change::Retries {
                step_id: "a".into(),
                max_attempts: 3,
            }],
            ..Request::default()
        },
    );
    about(found.before.fails.mid, 0.5, 0.03);
    let after = found.after.unwrap();
    about(after.fails.mid, 0.125, 0.03);
    let fails = found.difference.unwrap().fails.unwrap();
    assert_eq!(fails.verdict, Verdict::Less);
    // The person typed how often it fails, so nothing is unknown here.
    assert!(found.notes.is_empty());
    let node = &found.workflow.unwrap().nodes[1];
    assert_eq!(node.config.retry.as_ref().unwrap().max_attempts, 3);
}

#[test]
fn nobody_knows_whether_trying_again_helps_before_it_was_tried() {
    let db = database();
    let wf = line();
    let past = Past::of(&db, &wf);
    for number in 0..40 {
        let failed = number % 4 == 0;
        let began = now() - Duration::hours(number * 10 + 1);
        let ended = if failed { "failed" } else { "succeeded" };
        past.run(
            &format!("r{number}"),
            ended,
            began,
            &[("a", ended, 0, 10_000, json!({}))],
        );
    }
    let found = ask(
        &db,
        Request {
            changes: vec![Change::Retries {
                step_id: "a".into(),
                max_attempts: 2,
            }],
            ..Request::default()
        },
    );
    about(found.before.fails.mid, 0.25, 0.05);
    let after = found.after.unwrap().fails;
    // From "it helps as if nothing had happened" to "it never helps".
    assert!(after.low < 0.12 && after.high > 0.2, "{after:?}");
    assert_eq!(found.notes[0].kind, NoteKind::AgainUnknown);
}

#[test]
fn a_list_runs_the_other_workflow_for_each_item() {
    let db = database();
    let child = workflow(
        "child",
        json!([{"id": "start", "type": "start"}, command("do"), {"id": "end", "type": "end"}]),
        json!([["start", "do"], ["do", "end"]]),
    );
    db.upsert_workflow(&child).unwrap();
    let list = |stop: &str| {
        workflow(
            "w",
            json!([
                {"id": "start", "type": "start"},
                {"id": "each", "type": "workflow",
                 "config": {"workflowId": "child", "forEach": "{{input.list}}", "onItemFailure": stop}},
                {"id": "end", "type": "end"},
            ]),
            json!([["start", "each"], ["each", "end"]]),
        )
    };
    db.upsert_workflow(&list("stop")).unwrap();
    let assumed = |fails: f64| {
        let child = |what: What, low: f64| Assumed {
            workflow_id: "child".into(),
            ..typed(what, "do", low, low)
        };
        vec![
            typed(What::Items, "each", 3.0, 3.0),
            child(What::Took, 10.0 * SEC),
            child(What::Fails, fails),
        ]
    };
    let found = assume(&db, assumed(0.0));
    exactly(found.before.typical_ms, 30.0 * SEC);
    assert_eq!(found.view.steps[1].within.as_deref(), Some("child"));
    // One failure ends it: 1 - 0.8 * 0.8 * 0.8.
    let found = assume(&db, assumed(0.2));
    about(found.before.fails.mid, 0.488, 0.05);
    assert_eq!(found.before.fails_at[0].label, "do");
    // Only when all fail: 0.2 * 0.2 * 0.2.
    db.upsert_workflow(&list("continue")).unwrap();
    let found = assume(&db, assumed(0.2));
    about(found.before.fails.mid, 0.008, 0.015);
}

/// The engine starts at most so many runs of other workflows for one run.
#[test]
fn a_run_ends_where_it_may_not_start_another_one() {
    let db = database();
    let child = workflow(
        "child",
        json!([{"id": "start", "type": "start"}, command("do"), {"id": "end", "type": "end"}]),
        json!([["start", "do"], ["do", "end"]]),
    );
    db.upsert_workflow(&child).unwrap();
    let lists = |goes_on: &str| {
        let each = |id: &str| {
            json!({"id": id, "type": "workflow",
                "config": {"workflowId": "child", "forEach": "{{input.list}}", "onItemFailure": goes_on}})
        };
        workflow(
            "w",
            json!([{"id": "start", "type": "start"}, each("a"), each("b"), each("c"), each("d"), each("e"),
                {"id": "end", "type": "end"}]),
            json!([
                ["start", "a"],
                ["a", "b"],
                ["b", "c"],
                ["c", "d"],
                ["d", "e"],
                ["e", "end"]
            ]),
        )
    };
    let with = |last: f64| {
        let child = |what: What, value: f64| Assumed {
            workflow_id: "child".into(),
            ..typed(what, "do", value, value)
        };
        let mut all: Vec<_> = (["a", "b", "c", "d"].into_iter())
            .map(|step| typed(What::Items, step, 50.0, 50.0))
            .collect();
        all.push(typed(What::Items, "e", last, last));
        all.extend([child(What::Took, SEC), child(What::Fails, 0.0)]);
        all
    };
    for (goes_on, last, fails, work) in [
        ("stop", 50.0, 1.0, 200.0),
        ("continue", 50.0, 1.0, 200.0),
        ("stop", 0.0, 0.0, 200.0),
    ] {
        db.upsert_workflow(&lists(goes_on)).unwrap();
        let before = assume(&db, with(last)).before;
        exactly(Some(before.fails), fails);
        exactly(before.work_ms, work * SEC);
        let places: Vec<_> = (before.fails_at.iter())
            .map(|one| one.step_id.as_str())
            .collect();
        assert_eq!(places, if fails > 0.0 { vec!["e"] } else { vec![] });
    }
}

/// How long an answer takes says nothing about how often the AI asks.
#[test]
fn an_ai_asks_as_often_as_before_when_the_person_types_how_long_it_waits() {
    let db = database();
    let mut wf = with_ai();
    wf.nodes[1].config.ask_questions = Some(true);
    let past = Past::of(&db, &wf);
    for number in 0..40 {
        past.run(
            &format!("r{number}"),
            "succeeded",
            now() - Duration::hours(number * 11 + 25),
            &[
                ("read", "asking", 0, 1_000, paid(0.1)),
                ("read", "answered", 60_000, 60_000, json!({})),
                ("read", "succeeded", 60_000, 61_000, paid(0.1)),
            ],
        );
    }
    let answers = |found: &WhatIf| {
        let place = |place: &&Waiting| place.kind == PlaceKind::Answer;
        let place = found.before.waiting.iter().find(place).cloned();
        place.map(|place| (place.come.mid, place.ms.mid))
    };
    let (often, long) = answers(&assume(&db, Vec::new())).unwrap();
    about(often, 1.0, 0.05);
    about(long, MIN, 5.0 * SEC);
    let typed = assume(&db, vec![typed(What::Wait, "read", 5.0 * MIN, 5.0 * MIN)]);
    let (now_often, now_long) = answers(&typed).unwrap();
    about(now_often, often, 0.001);
    about(now_long, 5.0 * MIN * often, SEC);
}

/// Without a folder of its own: one run after the other.
fn in_one_folder() -> Workflow {
    let mut wf = line();
    for node in &mut wf.nodes {
        node.config.working_dir = None;
    }
    wf
}

#[test]
fn work_queues_when_only_one_can_go_on_at_a_time() {
    let db = database();
    let wf = in_one_folder();
    let past = Past::of(&db, &wf);
    // Two pieces at nine every day for four weeks, one hour each.
    for day in 1..=28 {
        for piece in 0..2 {
            past.run(
                &format!("d{day}p{piece}"),
                "succeeded",
                at("2026-12-24T09:00:00Z") - Duration::days(day),
                &[
                    ("a", "succeeded", 0, 1_000, json!({})),
                    ("ok", "paused", 1_000, 1_000, json!({})),
                    ("ok", "approved", 3_600_000, 3_600_000, json!({})),
                ],
            );
        }
    }
    let exact = vec![
        took("a", 0.0),
        took("b", 0.0),
        took("c", 0.0),
        typed(What::Wait, "ok", HOUR, HOUR),
        typed(What::Fails, "a", 0.0, 0.0),
        typed(What::Fails, "b", 0.0, 0.0),
        typed(What::Fails, "c", 0.0, 0.0),
    ];
    let before = assume(&db, exact.clone()).before;
    // One waits an hour and is done after two, the other after one.
    let start = &before.waiting[1];
    assert_eq!(start.kind, PlaceKind::Start);
    about(start.ms.mid, 0.5 * HOUR, 0.03 * HOUR);
    about(before.wait_ms.unwrap().mid, 1.5 * HOUR, 0.05 * HOUR);
    about(before.slow_ms.unwrap().mid, 2.0 * HOUR, 0.01 * HOUR);
    exactly(before.per_week, 14.0);
    // Fourteen a week that each stand here for an hour: a twelfth of the time.
    about(before.waiting[0].pieces.unwrap().mid, 14.0 / 168.0, 0.01);
    assert_eq!(before.grows, Grows::No);
    // Thirty a day take thirty hours: it can never be done.
    let found = ask(
        &db,
        Request {
            assumed: exact,
            changes: vec![Change::Volume {
                per_week: Between {
                    low: 210.0,
                    high: 210.0,
                },
            }],
            ..Request::default()
        },
    );
    let after = found.after.unwrap();
    about(after.per_week.unwrap().mid, 210.0, 1.0);
    assert_eq!(after.grows, Grows::Yes);
    assert_eq!(after.waiting[0].kind, PlaceKind::Start);
    // Not a change of the workflow, so there is nothing to take over.
    assert_eq!(found.workflow, None);
}

#[test]
fn one_person_takes_one_decision_at_a_time() {
    let db = database();
    let wf = line();
    let past = Past::of(&db, &wf);
    for day in 1..=28 {
        for piece in 0..3 {
            let began = at("2026-12-24T09:00:00Z") - Duration::days(day);
            past.run(&format!("d{day}p{piece}"), "succeeded", began, &[]);
        }
    }
    let known = |minutes: f64| {
        let mut assumed = times();
        for step in ["a", "b", "c"] {
            assumed.push(took(step, 0.0));
        }
        assumed.push(typed(What::Wait, "ok", 10.0 * MIN, 10.0 * MIN));
        ask(
            &db,
            Request {
                assumed,
                minutes: Some(Between {
                    low: minutes,
                    high: minutes,
                }),
                ..Request::default()
            },
        )
        .before
    };
    // Three at once, ten minutes of work each: 10, 20 and 30 minutes.
    let busy = known(10.0);
    about(busy.wait_ms.unwrap().mid, 20.0 * MIN, MIN);
    about(busy.typical_ms.unwrap().mid, 20.0 * MIN, 0.1);
    exactly(busy.person_minutes, 10.0);
    exactly(busy.person_hours, 3.5);
    // Without work of their own they only wait for the answer.
    let free = known(0.0);
    exactly(free.typical_ms, 10.0 * MIN);
}

/// Each run: the AI, then the person after `wait` minutes.
fn with_ai() -> Workflow {
    workflow(
        "w",
        json!([
            {"id": "start", "type": "start"},
            {"id": "read", "type": "agent", "label": "Read the invoice",
             "config": {"agentProfileId": "big", "prompt": "Read", "workingDir": "/tmp"}},
            {"id": "ok", "type": "approval", "config": {"message": "Fine?"}},
            {"id": "send", "type": "message", "config": {"message": "Paid", "channel": "inbox"}},
            {"id": "end", "type": "end"},
        ]),
        json!([
            ["start", "read"],
            ["read", "ok"],
            ["ok", "send"],
            ["send", "end"]
        ]),
    )
}

fn invoices(db: &SqliteDb, wf: &Workflow, count: i64) {
    let past = Past::of(db, wf);
    for number in 0..count {
        let vary = number % 5;
        let read = 50_000 + vary * 5_000;
        let decided = read + (20 + vary * 5) * 60_000;
        past.run(
            &format!("r{number}"),
            "succeeded",
            now() - Duration::hours(number * 11 + 25),
            &[
                (
                    "read",
                    "succeeded",
                    0,
                    read,
                    paid(0.08 + vary as f64 * 0.01),
                ),
                ("ok", "paused", read, read, json!({})),
                ("ok", "approved", decided, decided, json!({})),
                ("send", "succeeded", decided, decided + 500, json!({})),
            ],
        );
    }
}

/// One more run, whose AI did not say what it cost.
fn invoices_without_a_price(db: &SqliteDb, wf: &Workflow) {
    let about = json!({"agentUsage": {"adapter": "claude"}});
    Past::of(db, wf).run(
        "silent",
        "succeeded",
        now() - Duration::hours(30),
        &[("read", "succeeded", 0, 50_000, about)],
    );
}

#[test]
fn many_runs_give_a_narrow_answer_and_a_few_a_wide_one() {
    let width = |count: i64| {
        let db = database();
        invoices(&db, &with_ai(), count);
        let found = assume(&db, Vec::new());
        assert_eq!(found.view.runs, count as usize);
        assert_eq!(found.view.enough, count >= 5);
        let typical = found.before.typical_ms.unwrap();
        assert!(
            typical.low < 31.0 * MIN && typical.high > 31.0 * MIN,
            "{typical:?}"
        );
        let cost = found.before.cost_usd.unwrap();
        assert!(cost.low < 0.1 && cost.high > 0.1, "{cost:?}");
        (typical.high / typical.low, cost.high / cost.low)
    };
    let (many, few) = (width(60), width(2));
    assert!(many.0 < 1.25 && many.1 < 1.25, "{many:?}");
    assert!(few.0 > 1.8 && few.1 > 1.8, "{few:?}");
}

#[test]
fn the_view_shows_what_was_seen_and_where_to_look() {
    let db = database();
    invoices(&db, &with_ai(), 20);
    let view = assume(&db, Vec::new()).view;
    let read = &view.steps[0];
    assert_eq!((read.label.as_str(), read.runs), ("Read the invoice", 20));
    let took = read.took.unwrap();
    assert_eq!((took.typical, took.count), (60_000.0, 20));
    assert_eq!(read.fails, Some(Count { yes: 0, of: 20 }));
    assert_eq!(read.cost.unwrap().count, 20);
    assert_eq!(read.run_ids[0], "r0");
    let approval = &view.steps[1];
    assert_eq!(approval.wait.unwrap().typical, 30.0 * MIN);
    assert_eq!(approval.rejected, Some(Count { yes: 0, of: 20 }));
    // Something goes out here, and a person looked before it.
    assert_eq!(view.steps[2].looked, Some(true));
}

#[test]
fn practice_and_tests_and_runs_of_others_are_no_pieces_of_work() {
    let db = database();
    let wf = with_ai();
    invoices(&db, &wf, 6);
    let practice = |dry_run: bool, rehearsal: bool| RunExecution {
        options: RunOptions {
            dry_run,
            rehearsal,
            ..RunOptions::default()
        },
        ..RunExecution::default()
    };
    let row = [("read", "succeeded", 0, 1, paid(90.0))];
    let yesterday = now() - Duration::days(1);
    for (id, execution) in [
        ("dry", practice(true, false)),
        ("show", practice(false, true)),
    ] {
        Past::of(&db, &wf)
            .with(execution)
            .run(id, "succeeded", yesterday, &row);
    }
    // One that goes on with a failed run is the same piece of work.
    let again = RunExecution {
        recovered_from: Some("r1".into()),
        ..RunExecution::default()
    };
    let reused = json!({"reusedFrom": {"runId": "r1", "resultId": 1}, "agentUsage": {"reported_cost_usd": 90.0}});
    Past::of(&db, &wf).with(again).run(
        "again",
        "succeeded",
        yesterday,
        &[("read", "succeeded", 0, 1, reused)],
    );
    let view = assume(&db, Vec::new()).view;
    assert_eq!((view.runs, view.pieces), (7, 6));
    assert_eq!(view.steps[0].took.unwrap().count, 6);
    assert!(view.steps[0].cost.unwrap().slow < 1.0);
}

#[test]
fn a_step_that_the_second_choice_did_counts_for_that_ai() {
    let db = database();
    let wf = with_ai();
    invoices(&db, &wf, 6);
    let ai = |id: &str| json!({"id": id, "name": id});
    let gave_up =
        json!({"noAnswer": {"why": "planLimit", "first": ai("big"), "next": ai("small")}});
    let mut did = paid(0.01);
    did["standsIn"] = json!({"why": "planLimit", "first": ai("big"), "by": ai("small")});
    Past::of(&db, &wf).run(
        "other",
        "succeeded",
        now() - Duration::hours(3),
        &[
            ("read", "retrying", 0, 900, gave_up),
            ("read", "succeeded", 1_000, 7_000, did),
        ],
    );
    let view = assume(&db, Vec::new()).view;
    let read = &view.steps[0];
    // A limit of a plan says nothing about how well or how fast it works.
    assert_eq!(read.took.unwrap().count, 6);
    assert_eq!(read.fails, Some(Count { yes: 0, of: 6 }));
    assert_eq!(read.others[0].profile_id, "small");
    assert_eq!(read.others[0].runs, 1);
}

#[test]
fn another_ai_brings_the_times_and_costs_it_had_here() {
    let db = database();
    let wf = with_ai();
    let mut small = wf.clone();
    small.nodes[1].config.agent_profile_id = Some("small".into());
    let past = Past::of(&db, &small);
    for number in 0..12 {
        past.run(
            &format!("s{number}"),
            "succeeded",
            now() - Duration::hours(number * 7 + 2),
            &[("read", "succeeded", 0, 6_000, paid(0.01))],
        );
    }
    db.upsert_workflow(&wf).unwrap();
    invoices(&db, &wf, 20);
    let change = |took_ms: Option<Between>, id: &str| {
        ask(
            &db,
            Request {
                changes: vec![Change::Ai {
                    step_id: "read".into(),
                    profile_id: id.into(),
                    took_ms,
                    cost_usd: None,
                }],
                ..Request::default()
            },
        )
    };
    let found = change(None, "small");
    let read = &found.view.steps[0];
    // The other AI's runs are not mixed with those of this one.
    assert_eq!(read.took.unwrap().count, 20);
    assert_eq!(read.others[0].profile_id, "small");
    assert_eq!((read.others[0].runs, read.others[0].tests), (12, 0));
    let after = found.after.unwrap();
    about(after.cost_usd.unwrap().mid, 0.01, 0.002);
    let difference = found.difference.unwrap();
    assert_eq!(difference.cost_usd.unwrap().verdict, Verdict::Less);
    assert_eq!(found.notes[0].kind, NoteKind::AnswersUnknown);
    let next = found.workflow.unwrap();
    assert_eq!(
        next.nodes[1].config.agent_profile_id.as_deref(),
        Some("small")
    );
    // One that never did this step: nobody knows, unless the person types it.
    let found = change(None, "new");
    let after = found.after.unwrap();
    assert!(after.cost_at_least && after.cost_usd.is_none());
    assert_eq!(after.missing.len(), 2);
    // So nobody can say that it saves money.
    let difference = found.difference.unwrap();
    assert_eq!((difference.cost_usd, difference.month_usd), (None, None));
    let priced = |low: f64| {
        let cost_usd = Some(Between { low, high: low });
        let changes = vec![Change::Ai {
            step_id: "read".into(),
            profile_id: "new".into(),
            took_ms: None,
            cost_usd,
        }];
        ask(
            &db,
            Request {
                changes,
                ..Request::default()
            },
        )
    };
    // Nothing is a price too, when the person types it.
    for (typed, verdict) in [(0.0, Verdict::Less), (3.0, Verdict::More)] {
        let found = priced(typed);
        let after = found.after.unwrap();
        exactly(after.cost_usd, typed);
        assert!(!after.cost_at_least);
        let difference = found.difference.unwrap();
        assert_eq!(difference.cost_usd.unwrap().verdict, verdict);
    }
    // A run of now that did not report its cost makes "now" too low, never
    // too high: only what is less all the same is said.
    invoices_without_a_price(&db, &wf);
    for (typed, verdict) in [(0.0, Some(Verdict::Less)), (3.0, None)] {
        let found = priced(typed);
        assert!(found.before.cost_at_least && found.before.cost_usd.is_some());
        let difference = found.difference.unwrap();
        assert_eq!(difference.cost_usd.map(|cost| cost.verdict), verdict);
        assert_eq!(difference.month_usd.map(|cost| cost.verdict), verdict);
    }
    let after = change(
        Some(Between {
            low: 1.0,
            high: 2.0,
        }),
        "new",
    )
    .after;
    assert_eq!(after.unwrap().missing.len(), 1);
}

#[test]
fn a_rule_costs_nothing_and_nobody_looks_without_an_approval() {
    let db = database();
    invoices(&db, &with_ai(), 20);
    let found = ask(
        &db,
        Request {
            changes: vec![
                Change::NoAi {
                    step_id: "read".into(),
                },
                Change::RemoveApproval {
                    step_id: "ok".into(),
                },
            ],
            ..Request::default()
        },
    );
    let after = found.after.unwrap();
    assert!(!after.uses_ai);
    assert!(after.typical_ms.unwrap().high < 3_000.0);
    exactly(Some(after.decisions), 0.0);
    assert_eq!(after.waiting, []);
    let kinds: Vec<_> = found.notes.iter().map(|note| note.kind).collect();
    assert_eq!(kinds, [NoteKind::RuleUnknown, NoteKind::NobodyLooks]);
    let difference = found.difference.unwrap();
    assert_eq!(difference.typical_ms.unwrap().verdict, Verdict::Less);
    // The rule itself is made in its own window. The rest can be taken over.
    let next = found.workflow.unwrap();
    assert_eq!(next.nodes[1].kind, NodeKind::Agent);
    assert_eq!(next.nodes.len(), 4);
}

#[test]
fn a_second_approval_is_decided_like_the_first_until_the_person_says_otherwise() {
    let db = database();
    invoices(&db, &with_ai(), 30);
    let change = |wait_ms: Option<Between>| {
        ask(
            &db,
            Request {
                changes: vec![Change::AddApproval {
                    before: "send".into(),
                    wait_ms,
                }],
                ..Request::default()
            },
        )
    };
    let found = change(None);
    let after = found.after.unwrap();
    // Both, but for a piece that failed or was refused before.
    about(after.decisions.mid, 2.0, 0.05);
    assert!(after.decisions.low > 1.7, "{:?}", after.decisions);
    about(after.typical_ms.unwrap().mid, 61.0 * MIN, 5.0 * MIN);
    let found = change(Some(Between {
        low: 5.0 * MIN,
        high: 5.0 * MIN,
    }));
    let difference = found.difference.unwrap().typical_ms.unwrap();
    // The same luck on both sides, so only the change is left.
    about(difference.low, 5.0 * MIN, 0.01);
    about(difference.high, 5.0 * MIN, 0.01);
    assert_eq!(difference.verdict, Verdict::More);
}

#[test]
fn what_is_in_the_editor_can_be_tried_before_it_is_saved() {
    let db = database();
    let wf = with_ai();
    invoices(&db, &wf, 20);
    let mut edited = wf.clone();
    edited.nodes[1].config.prompt = Some("Read it twice".into());
    let look = |edited: &Workflow| {
        ask(
            &db,
            Request {
                edited: Some(edited.clone()),
                ..Request::default()
            },
        )
    };
    let found = look(&edited);
    assert_eq!(found.notes[0].kind, NoteKind::Changed);
    assert_eq!(found.workflow.as_ref(), Some(&edited));
    let cost = found.difference.unwrap().cost_usd.unwrap();
    assert_eq!(cost.verdict, Verdict::Same);
    // The same workflow is no change.
    assert_eq!(look(&wf).after, None);
    assert_eq!(db.get_workflow("w").unwrap().unwrap().definition, wf);
}

#[test]
fn nothing_is_started_or_saved() {
    let db = database();
    invoices(&db, &with_ai(), 5);
    let all = || -> Vec<(String, i64)> {
        let conn = db.connection().unwrap();
        let mut tables = conn
            .prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name")
            .unwrap();
        let names: Vec<String> = (tables.query_map([], |row| row.get(0)).unwrap())
            .map(Result::unwrap)
            .collect();
        (names.into_iter())
            .map(|name| {
                let count = conn
                    .query_row(&format!("SELECT COUNT(*) FROM \"{name}\""), [], |row| {
                        row.get(0)
                    })
                    .unwrap();
                (name, count)
            })
            .collect()
    };
    let before = all();
    ask(
        &db,
        Request {
            changes: vec![Change::AddApproval {
                before: "send".into(),
                wait_ms: None,
            }],
            ..Request::default()
        },
    );
    assert_eq!(all(), before);
}

#[test]
fn every_template_can_be_gone_through() {
    for template in crate::templates::builtin_templates() {
        let db = database();
        let wf = Workflow {
            id: "w".into(),
            ..template.workflow.clone()
        };
        let ways = Ways::of(&db, &wf).unwrap();
        for luck in [true, false] {
            let went = ways
                .go(&mut |node, visit| crate::engine::simulate::Visit {
                    ok: true,
                    // The other way in a later round, as a review ends.
                    yes: (node.kind == NodeKind::Condition).then_some(luck == (visit == 1)),
                    ..Default::default()
                })
                .unwrap();
            let limit = went.failed_at.is_some();
            assert!(went.ok || limit, "{} stands still", template.id);
        }
    }
}

#[test]
fn numbers_that_make_no_sense_are_refused() {
    let db = database();
    db.upsert_workflow(&line()).unwrap();
    let refused = |request: Request| {
        let request = Request {
            workflow_id: "w".into(),
            ..request
        };
        look(&db, &request, now()).unwrap_err()
    };
    let two = "Type a number, or two with the smaller one first.";
    for (low, high) in [(2.0, 1.0), (-1.0, 1.0), (0.0, f64::NAN), (0.0, 1.5)] {
        let assumed = vec![typed(What::Fails, "a", low, high)];
        assert_eq!(
            refused(Request {
                assumed,
                ..Request::default()
            }),
            two
        );
    }
    let gone = look(&db, &Request::default(), now()).unwrap_err();
    assert_eq!(gone, "This workflow is not here any more.");
}

/// The changes that both languages make, `src/test/what-if-changes.json`.
#[test]
fn a_change_gives_the_workflow_that_the_interface_gives() {
    let cases: Value =
        serde_json::from_str(include_str!("../../../../src/test/what-if-changes.json")).unwrap();
    for case in cases["cases"].as_array().unwrap() {
        let name = case["name"].as_str().unwrap();
        let mut wf: Workflow =
            serde_json::from_value(cases["workflows"][case["workflow"].as_str().unwrap()].clone())
                .unwrap();
        let change: Change = serde_json::from_value(case["change"].clone()).unwrap();
        match change.apply(&mut wf) {
            Ok(()) => {
                assert_eq!(case["error"], Value::Null, "{name}");
                let edges: Vec<String> = (wf.edges.iter())
                    .map(|edge| {
                        let label = edge.label.as_deref().unwrap_or("");
                        format!("{} {} {} {label}", edge.id, edge.source, edge.target)
                            .trim()
                            .to_string()
                    })
                    .collect();
                assert_eq!(json!(edges), case["edges"], "{name}");
                for (id, node) in case["nodes"].as_object().into_iter().flatten() {
                    let found = wf.nodes.iter().find(|node| node.id == *id);
                    let node: Node = serde_json::from_value(node.clone()).unwrap();
                    assert_eq!(found, Some(&node), "{name}: {id}");
                }
                let ids: Vec<&str> = wf.nodes.iter().map(|node| node.id.as_str()).collect();
                assert_eq!(json!(ids), case["ids"], "{name}");
            }
            Err(error) => assert_eq!(json!(error), case["error"], "{name}"),
        }
    }
}

const SHARED: &str = concat!(env!("CARGO_MANIFEST_DIR"), "/../../src/test/what-if.json");

/// What comes out for each case of the shared runs, without the workflow.
fn shared() -> (Value, Vec<Value>) {
    let shared: Value = serde_json::from_str(&std::fs::read_to_string(SHARED).unwrap()).unwrap();
    let db = database();
    let known = |id: &Value| -> Workflow {
        serde_json::from_value(shared["workflows"][id.as_str().unwrap()].clone()).unwrap()
    };
    for id in ["child", "main", "new", "checked", "one", "many"] {
        db.upsert_workflow(&known(&json!(id))).unwrap();
    }
    for run in shared["runs"].as_array().unwrap() {
        let mut then = known(run.get("definition").unwrap_or(&run["workflow"]));
        then.id = run["workflow"].as_str().unwrap().into();
        let execution = run.get("execution").cloned().unwrap_or(json!({}));
        let rows = run["rows"].as_array().unwrap();
        let lines: Vec<crate::invented::Line> = (rows.iter())
            .map(|row| {
                let (from, to) = (row[2].as_i64().unwrap(), row[3].as_i64().unwrap());
                let (step, status) = (row[0].as_str().unwrap(), row[1].as_str().unwrap());
                (step, status, from, to, row[4].clone())
            })
            .collect();
        Past::of(&db, &then)
            .with(serde_json::from_value(execution).unwrap())
            .run(
                run["id"].as_str().unwrap(),
                run["status"].as_str().unwrap(),
                at(run["startedAt"].as_str().unwrap()),
                &lines,
            );
    }
    let found = (shared["cases"].as_array().unwrap().iter())
        .map(|case| {
            let request: Request = serde_json::from_value(case["request"].clone()).unwrap();
            let found = look(&db, &request, at(shared["now"].as_str().unwrap())).unwrap();
            let mut found = serde_json::to_value(found).unwrap();
            found.as_object_mut().unwrap().remove("workflow");
            found
        })
        .collect();
    (shared, found)
}

/// The browser copy gets the same numbers, `src/lib/mock-what-if.test.ts`.
#[test]
fn the_shared_runs_give_the_shared_numbers() {
    let (shared, found) = shared();
    for (case, found) in shared["cases"].as_array().unwrap().iter().zip(&found) {
        same(found, &case["result"], case["name"].as_str().unwrap());
    }
}

/// After a change of the calculation, write the shared numbers again with
/// `cargo test -p orchevia-core --lib write_the_shared_numbers -- --ignored`,
/// then `npx prettier --write src/test/what-if.json`, and read what changed.
#[test]
#[ignore = "writes a file of the repository"]
fn write_the_shared_numbers() {
    let (mut shared, found) = shared();
    for (index, found) in found.into_iter().enumerate() {
        shared["cases"][index]["result"] = found;
    }
    std::fs::write(SHARED, serde_json::to_string(&shared).unwrap()).unwrap();
}

/// `cargo test --release -p orchevia-core --lib a_long_history -- --ignored --nocapture`
#[test]
#[ignore = "measures time, which other programs disturb"]
fn a_long_history_takes_less_than_a_second() {
    let db = database();
    let steps: Vec<String> = (0..20).map(|n| format!("step{n}")).collect();
    let nodes: Vec<Value> = std::iter::once(json!({"id": "start", "type": "start"}))
        .chain(steps.iter().map(|id| json!({"id": id, "type": "agent"})))
        .chain([
            json!({"id": "ok", "type": "approval"}),
            json!({"id": "end", "type": "end"}),
        ])
        .collect();
    let ids: Vec<&str> = std::iter::once("start")
        .chain(steps.iter().map(String::as_str))
        .chain(["ok", "end"])
        .collect();
    let edges: Vec<Value> = ids
        .windows(2)
        .map(|pair| json!([pair[0], pair[1]]))
        .collect();
    let wf = workflow("w", json!(nodes), json!(edges));
    let past = Past::of(&db, &wf);
    for number in 0..300_i64 {
        let lines: Vec<crate::invented::Line> = (steps.iter().zip(0_i64..))
            .map(|(id, step)| {
                let from = step * 60_000;
                let to = from + 20_000 + (number * 7_919 + step * 104_729) % 40_000;
                (id.as_str(), "succeeded", from, to, paid(0.05))
            })
            .chain([("ok", "approved", 1_200_000, 1_800_000 + number, json!({}))])
            .collect();
        let began = now() - chrono::Duration::hours(12 * (number + 1));
        past.run(&format!("r{number}"), "succeeded", began, &lines);
    }
    let request = Request {
        workflow_id: "w".into(),
        changes: vec![Change::RemoveApproval {
            step_id: "ok".into(),
        }],
        ..Request::default()
    };
    let began = std::time::Instant::now();
    let found = ask(&db, request);
    let took = began.elapsed();
    println!("{took:?} for {} runs", found.view.finished);
    assert!(took.as_secs_f64() < 1.0, "{took:?}");
}
