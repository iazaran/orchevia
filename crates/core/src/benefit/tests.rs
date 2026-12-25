use super::*;
use crate::invented::{at, paid, same, workflow, Past};
use serde_json::json;

fn invoices() -> crate::workflow::Workflow {
    workflow(
        "invoices",
        json!([
            {"id": "start", "type": "start"},
            {"id": "read", "type": "agent"},
            {"id": "test", "type": "command", "config": {"executable": "npm", "args": ["test"]}},
            {"id": "facts", "type": "data", "config": {"data": {
                "source": "{{node.read.stdout}}",
                "changes": [{"op": "check", "sources": [
                    {"name": "Mail", "text": "{{node.start.stdout}}"},
                ]}],
            }}},
            {"id": "ok", "type": "approval"},
            {"id": "table", "type": "file"}
        ]),
        json!([
            ["start", "read"],
            ["read", "test"],
            ["test", "facts"],
            ["facts", "ok"],
            ["ok", "table"]
        ]),
    )
}

fn database() -> SqliteDb {
    SqliteDb::open_in_memory().unwrap()
}

const MINUTE: i64 = 60_000;

fn december(ids: &[&str]) -> Request {
    Request {
        from: at("2026-12-01T00:00:00Z"),
        to: at("2027-01-01T00:00:00Z"),
        workflow_ids: ids.iter().map(ToString::to_string).collect(),
    }
}

fn no_facts() -> serde_json::Value {
    json!({"facts": {"report": {"pass": false, "summary": "1 has no source.", "claims": [], "broken": [
        {"key": "soon", "words": "tomorrow", "rule": "No promises about time.", "start": 0, "end": 8},
        {"key": "price", "words": "90 EUR", "rule": "No prices.", "start": 9, "end": 15}
    ]}}})
}

#[test]
fn it_counts_what_the_runs_wrote_down() {
    let db = database();
    let wf = invoices();
    db.set_setting("time.byHand", "{\"invoices\":15}").unwrap();
    db.set_setting(
        SETTING,
        "{\"hourly\":30,\"currency\":\"EUR\",\"perUsd\":0.5,\"lookMinutes\":2}",
    )
    .unwrap();
    let past = Past::of(&db, &wf);
    // A good piece: a test failed and passed, two entries were there already.
    past.run(
        "good",
        "succeeded",
        at("2026-12-03T09:00:00Z"),
        &[
            ("read", "succeeded", 0, MINUTE, paid(0.40)),
            (
                "test",
                "failed",
                MINUTE,
                2 * MINUTE,
                json!({"command": "npm test"}),
            ),
            ("read", "succeeded", 2 * MINUTE, 3 * MINUTE, paid(0.20)),
            (
                "test",
                "succeeded",
                3 * MINUTE,
                4 * MINUTE,
                json!({"command": "npm test"}),
            ),
            ("ok", "approved", 4 * MINUTE, 9 * MINUTE, json!({})),
            (
                "table",
                "succeeded",
                9 * MINUTE,
                9 * MINUTE,
                json!({
                    "recordsKept": {"added": 3, "alreadyThere": 2, "toReview": 1}
                }),
            ),
        ],
    );
    // The person said no: that is no finished work, but it cost money.
    past.run(
        "declined",
        "failed",
        at("2026-12-04T09:00:00Z"),
        &[
            (
                "read",
                "succeeded",
                0,
                MINUTE,
                json!({"agentUsage": {"adapter": "claude"}}),
            ),
            ("facts", "succeeded", MINUTE, MINUTE, no_facts()),
            ("ok", "rejected", MINUTE, 2 * MINUTE, json!({})),
        ],
    );
    // Outside the period.
    past.run(
        "older",
        "succeeded",
        at("2026-11-30T23:59:59Z"),
        &[("read", "succeeded", 0, MINUTE, paid(9.0))],
    );
    let found = what_it_brought(&db, &december(&[])).unwrap();
    let all = &found.all;
    assert_eq!((all.finished, all.failed), (1, 1));
    assert!((all.cost_usd - 0.6).abs() < 1e-9);
    assert_eq!(all.unknown_costs, 1);
    assert_eq!((all.duplicates, all.repaired, all.facts), (2, 1, 2));
    assert_eq!((all.rejected, all.corrected), (1, 1));
    // An approval, an entry to decide about, and a no.
    assert_eq!(all.looks, 3);
    // 15 minutes for one finished piece, 2 for each look.
    assert_eq!(all.by_hand_minutes, Some(15.0));
    assert_eq!(all.look_minutes, Some(6.0));
    assert_eq!(all.saved_minutes, Some(9.0));
    assert_eq!(all.worth, Some(4.5));
    assert!((all.cost.unwrap() - 0.3).abs() < 1e-9);
    // Newest first, and each number leads to its runs.
    let ids: Vec<&str> = found.pieces.iter().map(|piece| &*piece.run_id).collect();
    assert_eq!(ids, ["declined", "good"]);
    assert_eq!(found.workflows.len(), 1);
    assert_eq!(found.workflows[0].by_hand, Some(15));
}

#[test]
fn practice_and_tests_never_count() {
    let db = database();
    let wf = invoices();
    let row = [("read", "succeeded", 0, MINUTE, paid(1.0))];
    for (id, execution) in [
        ("dry", json!({"options": {"dryRun": true}})),
        ("rehearsed", json!({"options": {"rehearsal": true}})),
    ] {
        Past::of(&db, &wf)
            .with(serde_json::from_value(execution).unwrap())
            .run(id, "succeeded", at("2026-12-03T09:00:00Z"), &row);
    }
    Past::of(&db, &wf).run("test", "succeeded", at("2026-12-03T09:00:00Z"), &row);
    db.connection()
        .unwrap()
        .execute("UPDATE runs SET trial_id = 'trial' WHERE id = 'test'", [])
        .unwrap();
    let found = what_it_brought(&db, &december(&[])).unwrap();
    assert_eq!(found.all, Sums::default());
    assert_eq!(found.pieces, []);
}

/// A failed run and the one that went on with it are one piece of work, and a
/// result that was used again is not paid twice.
#[test]
fn runs_that_go_on_are_one_piece() {
    let db = database();
    let wf = invoices();
    Past::of(&db, &wf).run(
        "first",
        "failed",
        at("2026-12-03T09:00:00Z"),
        &[
            ("read", "succeeded", 0, MINUTE, paid(0.5)),
            ("test", "failed", MINUTE, 2 * MINUTE, json!({})),
        ],
    );
    let mut used = paid(0.5);
    used["reusedFrom"] = json!({"runId": "first"});
    Past::of(&db, &wf)
        .with(serde_json::from_value(json!({"options": {}, "recoveredFrom": "first"})).unwrap())
        .run(
            "second",
            "succeeded",
            at("2027-01-02T09:00:00Z"),
            &[
                ("read", "succeeded", 0, 0, used),
                ("test", "succeeded", 0, MINUTE, json!({})),
            ],
        );
    let found = what_it_brought(&db, &december(&[])).unwrap();
    assert_eq!((found.all.finished, found.all.failed), (1, 0));
    assert_eq!(found.all.cost_usd, 0.5);
    assert_eq!(found.pieces[0].run_id, "second");
    assert_eq!(found.pieces[0].earlier, ["first"]);
    // It began in December, so January has none of it.
    let january = Request {
        from: at("2027-01-01T00:00:00Z"),
        to: at("2027-02-01T00:00:00Z"),
        workflow_ids: Vec::new(),
    };
    assert_eq!(what_it_brought(&db, &january).unwrap().pieces, []);
}

/// Work of a step that starts another workflow belongs to the run that has
/// the step.
#[test]
fn runs_below_belong_to_the_run_above() {
    let db = database();
    let (wf, child) = (
        invoices(),
        workflow("child", json!([{"id": "ai", "type": "agent"}]), json!([])),
    );
    Past::of(&db, &wf).run(
        "above",
        "succeeded",
        at("2026-12-03T09:00:00Z"),
        &[("read", "succeeded", 0, MINUTE, paid(0.25))],
    );
    Past::of(&db, &child)
        .with(
            serde_json::from_value(json!({"options": {}, "nested": {
                "parentRunId": "above", "nodeId": "read", "resultId": 1, "index": 0, "total": 1
            }}))
            .unwrap(),
        )
        .run(
            "below",
            "succeeded",
            at("2026-12-03T09:00:10Z"),
            &[("ai", "succeeded", 0, MINUTE, paid(0.5))],
        );
    let found = what_it_brought(&db, &december(&[])).unwrap();
    assert_eq!(found.pieces.len(), 1);
    assert_eq!(found.all.cost_usd, 0.75);
    assert_eq!(
        what_it_brought(&db, &december(&["child"])).unwrap().pieces,
        []
    );
}

#[test]
fn a_run_with_nothing_new_saved_nothing() {
    let db = database();
    db.set_setting("time.byHand", "{\"news\":10}").unwrap();
    let wf = workflow(
        "news",
        json!([{"id": "new", "type": "data", "config": {"data": {
            "source": "[]", "changes": [{"op": "new"}]
        }}}]),
        json!([]),
    );
    for (id, stdout) in [("quiet", "[]\n"), ("news", "[1]")] {
        Past::of(&db, &wf).run(
            id,
            "succeeded",
            at("2026-12-03T09:00:00Z"),
            &[("new", "succeeded", 0, 1, json!({}))],
        );
        db.connection()
            .unwrap()
            .execute(
                "UPDATE node_results SET stdout = ?2 WHERE run_id = ?1",
                [id, stdout],
            )
            .unwrap();
    }
    let found = what_it_brought(&db, &december(&[])).unwrap();
    assert_eq!((found.all.finished, found.all.nothing), (1, 1));
    assert_eq!(found.all.saved_minutes, Some(10.0));
}

/// A run went to its end on the way for a no.
#[test]
fn work_that_a_person_turned_down_is_not_finished() {
    let db = database();
    let wf = invoices();
    for (id, then) in [("no", "rejected"), ("yes", "approved")] {
        Past::of(&db, &wf).run(
            id,
            "succeeded",
            at("2026-12-03T09:00:00Z"),
            &[
                ("ok", "rejected", 0, 1, json!({})),
                ("ok", then, 2, 3, json!({})),
            ],
        );
    }
    let found = what_it_brought(&db, &december(&[])).unwrap();
    assert_eq!((found.all.finished, found.all.declined), (1, 1));
}

/// Nobody decided when a standing yes did, and steps on a monthly plan have no
/// price of their own.
#[test]
fn a_plan_and_a_standing_yes_are_told_apart() {
    let db = database();
    db.set_setting("usage.plans", "{\"claude\":{\"billing\":\"subscription\"}}")
        .unwrap();
    Past::of(&db, &invoices()).run(
        "run",
        "succeeded",
        at("2026-12-03T09:00:00Z"),
        &[
            ("read", "succeeded", 0, 1, paid(3.0)),
            ("ok", "approved", 1, 2, json!({"standing": {"id": "s"}})),
        ],
    );
    let all = what_it_brought(&db, &december(&[])).unwrap().all;
    assert_eq!((all.cost_usd, all.on_plan, all.unknown_costs), (0.0, 1, 0));
    assert_eq!(all.looks, 0);
    // Without minutes by hand there is no estimate, and no guess either.
    assert_eq!((all.saved_minutes, all.worth, all.cost), (None, None, None));
}

const SHARED: &str = concat!(env!("CARGO_MANIFEST_DIR"), "/../../src/test/benefit.json");

fn summed(shared: &serde_json::Value, case: &serde_json::Value) -> serde_json::Value {
    let pieces: Vec<Piece> = serde_json::from_value(shared["pieces"].clone()).unwrap();
    let by_hand = serde_json::from_value(case["byHand"].clone()).unwrap();
    let value = parse(&case["value"].to_string()).unwrap();
    serde_json::to_value(sum(&pieces, &by_hand, &value)).unwrap()
}

/// See `write_the_shared_results` in `pilot/tests.rs`.
#[test]
#[ignore = "writes a file of the repository"]
fn write_the_shared_sums() {
    let text = std::fs::read_to_string(SHARED).unwrap();
    let mut shared: serde_json::Value = serde_json::from_str(&text).unwrap();
    for index in 0..shared["sums"].as_array().unwrap().len() {
        shared["sums"][index]["result"] = summed(&shared, &shared["sums"][index]);
    }
    std::fs::write(SHARED, serde_json::to_string(&shared).unwrap()).unwrap();
}

#[test]
fn the_interface_adds_up_the_same() {
    let text = std::fs::read_to_string(SHARED).unwrap();
    let shared: serde_json::Value = serde_json::from_str(&text).unwrap();
    for case in shared["values"].as_array().unwrap() {
        let found = parse(case["text"].as_str().unwrap());
        assert_eq!(
            found.err(),
            case["error"].as_str().map(String::from),
            "{case}"
        );
    }
    for case in shared["sums"].as_array().unwrap() {
        let found = summed(&shared, case);
        same(&found, &case["result"], case["name"].as_str().unwrap());
    }
}

/// The interface says the same, `src/lib/first-use.test.ts`.
#[test]
fn a_workflow_tells_how_it_began() {
    let text = include_str!("../../../../src/test/first-weeks.json");
    let shared: serde_json::Value = serde_json::from_str(text).unwrap();
    let day = |number: &serde_json::Value| {
        let ms = number.as_f64().unwrap() * 86_400_000.0;
        at("2026-12-01T09:00:00Z") + chrono::Duration::milliseconds(ms as i64)
    };
    let zero = serde_json::to_value(Sums::default()).unwrap();
    for case in shared["cases"].as_array().unwrap() {
        let pieces: Vec<Piece> = (case["pieces"].as_array().unwrap().iter().rev())
            .map(|one| {
                let mut piece = zero.clone();
                piece["runId"] = json!("run");
                piece["workflowId"] = json!("a");
                piece["startedAt"] = json!(day(&one["day"]));
                for (name, value) in one.as_object().unwrap() {
                    piece[name] = value.clone();
                }
                serde_json::from_value(piece).unwrap()
            })
            .collect();
        let found = beginning(&pieces.iter().collect::<Vec<_>>(), day(&case["now"]));
        let wanted = case.get("tries").map(|tries| Beginning {
            tries: u32::try_from(tries.as_u64().unwrap()).unwrap(),
            first: case.get("first").map(day),
            second_week: (case.get("secondWeek"))
                .map(|week| serde_json::from_value(week.clone()).unwrap()),
        });
        assert_eq!(found, wanted, "{}", case["name"]);
    }
}

#[test]
fn a_workflow_with_more_work_than_the_list_shows_keeps_its_beginning() {
    let db = database();
    let wf = invoices();
    let past = Past::of(&db, &wf);
    let first = at("2026-12-01T09:00:00Z");
    for number in 0..=MOST_PIECES as i64 {
        let began = first + chrono::Duration::minutes(number * 25);
        past.run(&format!("r{number}"), "succeeded", began, &[]);
    }
    let found = what_it_brought(&db, &december(&[])).unwrap();
    assert_eq!((found.pieces.len(), found.left_out), (MOST_PIECES, 1));
    let own = &found.workflows[0];
    assert_eq!(own.sums.finished as usize, MOST_PIECES + 1);
    let wanted = Beginning {
        tries: 1,
        first: Some(first),
        second_week: Some(SecondWeek::Used),
    };
    assert_eq!(own.beginning, Some(wanted));
}
