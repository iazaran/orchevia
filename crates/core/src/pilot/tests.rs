use super::*;
use crate::invented::{at, paid, same, workflow, Past};
use serde_json::json;

fn database() -> SqliteDb {
    let db = SqliteDb::open_in_memory().unwrap();
    let wf = workflow(
        "invoices",
        json!([{"id": "read", "type": "agent"}]),
        json!([]),
    );
    db.upsert_workflow(&wf).unwrap();
    db
}

const SHARED: &str = concat!(env!("CARGO_MANIFEST_DIR"), "/../../src/test/pilot.json");

fn shared() -> serde_json::Value {
    serde_json::from_str(&std::fs::read_to_string(SHARED).unwrap()).unwrap()
}

fn begin(db: &SqliteDb, days: u32) -> Pilot {
    let plan = Plan {
        how_before: "By hand".into(),
        days,
        least_pieces: 3,
        less_time: 30,
        ..Plan::default()
    };
    let made = Change::Create {
        workflow_id: "invoices".into(),
        plan,
    };
    let id = change(db, &made, at("2026-12-01T08:00:00Z"))
        .unwrap()
        .unwrap()
        .id;
    for minutes in [12.0, 13.0, 11.0] {
        let (id, way) = (id.clone(), Way::ByHand);
        let add = Change::Add { id, way, minutes };
        change(db, &add, at("2026-12-01T09:00:00Z")).unwrap();
    }
    change(db, &Change::Begin { id }, at("2026-12-02T00:00:00Z"))
        .unwrap()
        .unwrap()
}

fn work(db: &SqliteDb, id: &str, began: &str) {
    let wf = db.get_workflow("invoices").unwrap().unwrap().definition;
    Past::of(db, &wf).run(
        id,
        "succeeded",
        at(began),
        &[("read", "succeeded", 0, 1, paid(0.1))],
    );
}

/// The interface does the same steps, `src/lib/pilot.test.ts`.
#[test]
fn a_person_can_do_these_steps_and_no_others() {
    let shared = shared();
    let db = database();
    let made: Change = serde_json::from_value(json!({
        "kind": "create", "workflowId": "invoices", "plan": shared["plan"],
    }))
    .unwrap();
    let id = change(&db, &made, at("2026-12-01T08:00:00Z"))
        .unwrap()
        .unwrap()
        .id;
    let again = change(&db, &made, at("2026-12-01T08:00:00Z")).unwrap_err();
    assert!(again.to_string().contains("has a pilot already"), "{again}");
    for step in shared["steps"].as_array().unwrap() {
        let mut wanted = step["change"].clone();
        wanted["id"] = json!(id);
        let wanted: Change = serde_json::from_value(wanted).unwrap();
        let before = list(&db).unwrap();
        let found = change(&db, &wanted, at(step["now"].as_str().unwrap()));
        match step["error"].as_str() {
            Some(error) => {
                assert_eq!(found.unwrap_err().to_string(), error, "{step}");
                assert_eq!(list(&db).unwrap(), before, "{step}");
            }
            None => assert!(found.unwrap().is_some(), "{step}"),
        }
    }
    let mut ended = serde_json::to_value(&list(&db).unwrap()[0]).unwrap();
    ended["id"] = json!("p");
    ended["workflow"] = json!("Invoices");
    same(&ended, &shared["ended"], "ended");
}

/// The interface comes to the same conclusions, `src/lib/pilot.test.ts`.
#[test]
fn the_shared_pilots_give_the_shared_results() {
    for case in shared()["judged"].as_array().unwrap() {
        same(
            &judged(case),
            &case["result"],
            case["name"].as_str().unwrap(),
        );
    }
}

fn judged(case: &serde_json::Value) -> serde_json::Value {
    let pilot: Pilot = serde_json::from_value(case["pilot"].clone()).unwrap();
    let pieces: Vec<Piece> = serde_json::from_value(case["pieces"].clone()).unwrap();
    let value: Value = serde_json::from_value(case["value"].clone()).unwrap();
    let versions = usize::try_from(case["versions"].as_u64().unwrap()).unwrap();
    serde_json::to_value(judge(&pilot, &pieces, &value, versions)).unwrap()
}

/// By hand 12 +- 1, with Orchevia 2 +- 0: worked out on paper.
#[test]
fn the_ranges_follow_the_rules_that_a_reader_can_check() {
    let time = |way, minutes| Timed {
        way,
        minutes,
        typed: false,
        at: at("2026-12-01T08:00:00Z"),
    };
    let mut pilot = begin(&database(), 30);
    pilot.times = [11.0, 12.0, 13.0]
        .map(|minutes| time(Way::ByHand, minutes))
        .into_iter()
        .chain([2.0; 4].map(|minutes| time(Way::With, minutes)))
        .collect();
    let pieces = vec![
        Piece {
            ended: crate::benefit::Ended::Finished,
            ..Piece::default()
        };
        10
    ];
    let found = judge(&pilot, &pieces, &Value::default(), 1);
    // The spread is 1, for three times 2.920 / sqrt(3) = 1.686.
    let by_hand = found.by_hand.unwrap().minutes;
    assert!((by_hand.low - 10.314).abs() < 0.001, "{by_hand:?}");
    // The same time four times is no certainty: at least half a minute.
    let with = found.with.unwrap().minutes;
    assert_eq!((with.low, with.mid, with.high), (1.5, 2.0, 2.5));
    let each = found.saved_each.unwrap();
    assert!((each.low - 7.814).abs() < 0.001 && (each.mid - 10.0).abs() < 1e-9);
    assert_eq!(found.saved_all.unwrap().mid, each.mid * 10.0);
    // None of 10 failed, which can still be 21 of 100.
    let failed = found.failed.unwrap();
    assert_eq!((failed.share.low, failed.share.mid), (0.0, 0.0));
    assert!((failed.share.high - 0.2129).abs() < 0.0001, "{failed:?}");
    assert_eq!(found.conclusion, Conclusion::Helped);
}

#[test]
fn only_work_of_the_pilot_counts_and_the_result_stays() {
    let db = database();
    let pilot = begin(&db, 10);
    work(&db, "before", "2026-12-01T23:59:59Z");
    work(&db, "first", "2026-12-02T00:00:00Z");
    work(&db, "last", "2026-12-11T23:59:59Z");
    work(&db, "late", "2026-12-12T00:00:00Z");
    let now = at("2026-12-20T00:00:00Z");
    let ids = |result: &PilotResult| -> Vec<String> {
        let pieces = result.kept.pieces.iter();
        pieces.map(|piece| piece.run_id.clone()).collect()
    };
    assert_eq!(
        ids(&result(&db, &pilot.id, now).unwrap()),
        ["first", "last"]
    );
    let id = pilot.id.clone();
    change(&db, &Change::End { id }, now).unwrap();
    let over = result(&db, &pilot.id, now).unwrap();
    assert_eq!(over.kept.judged.conclusion, Conclusion::NotEnough);
    // The runs go, and what the person typed changes.
    for id in ["first", "last"] {
        db.delete_run(id).unwrap();
    }
    db.set_setting(
        crate::benefit::SETTING,
        "{\"hourly\":9,\"currency\":\"EUR\"}",
    )
    .unwrap();
    assert_eq!(result(&db, &pilot.id, now).unwrap(), over);
    let id = pilot.id.clone();
    assert_eq!(change(&db, &Change::Delete { id }, now).unwrap(), None);
    assert!(result(&db, &pilot.id, now).is_err());
}

#[test]
fn a_change_of_the_workflow_during_the_pilot_is_told() {
    let db = database();
    let pilot = begin(&db, 10);
    work(&db, "first", "2026-12-02T00:00:00Z");
    let mut wf = db.get_workflow("invoices").unwrap().unwrap().definition;
    wf.nodes[0].position.x = 40.0;
    db.upsert_workflow(&wf).unwrap();
    work(&db, "moved", "2026-12-03T00:00:00Z");
    let now = at("2026-12-04T00:00:00Z");
    assert_eq!(result(&db, &pilot.id, now).unwrap().kept.versions, 1);
    wf.nodes[0].config.prompt = Some("Read all of it".into());
    db.upsert_workflow(&wf).unwrap();
    work(&db, "changed", "2026-12-03T00:00:00Z");
    let found = result(&db, &pilot.id, now).unwrap();
    assert_eq!(found.kept.versions, 2);
    let gap = Gap {
        kind: GapKind::WorkflowChanged,
        count: 1,
    };
    assert!(found.kept.judged.gaps.contains(&gap));
}

/// After a change of the rules, write the shared results again with
/// `cargo test -p orchevia-core --lib write_the_shared -- --ignored`, then
/// `npx prettier --write src/test/pilot.json src/test/benefit.json`, and read
/// what changed.
#[test]
#[ignore = "writes files of the repository"]
fn write_the_shared_results() {
    let mut shared = shared();
    for index in 0..shared["judged"].as_array().unwrap().len() {
        shared["judged"][index]["result"] = judged(&shared["judged"][index]);
    }
    let mut pilot: Pilot = serde_json::from_value(json!({
        "id": "p", "workflowId": "invoices", "workflow": "Invoices",
        "plan": shared["plan"], "createdAt": "2026-12-01T08:00:00Z", "times": [],
    }))
    .unwrap();
    for step in shared["steps"].as_array().unwrap() {
        let change: Change = serde_json::from_value(step["change"].clone()).unwrap();
        let mut next = pilot.clone();
        if next
            .apply(&change, at(step["now"].as_str().unwrap()))
            .is_ok()
        {
            pilot = next;
        }
    }
    shared["ended"] = serde_json::to_value(pilot).unwrap();
    std::fs::write(SHARED, serde_json::to_string(&shared).unwrap()).unwrap();
}
