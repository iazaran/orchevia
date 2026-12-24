use super::*;
use crate::workflow::Workflow;
use std::cell::Cell;
use std::collections::HashMap;

fn store() -> SqliteDb {
    let db = SqliteDb::open_in_memory().unwrap();
    let workflow: Workflow = serde_json::from_value(serde_json::json!({
        "schemaVersion": 6, "id": "wf", "name": "Reviews",
        "nodes": [{ "id": "start", "type": "start", "position": { "x": 0, "y": 0 } }],
        "edges": []
    }))
    .unwrap();
    db.upsert_workflow(&workflow).unwrap();
    db.create_run("one", "wf", &HashMap::new()).unwrap();
    db
}

/// A run that goes on from another one.
fn go_on(db: &SqliteDb, from: &str, id: &str) {
    db.finish_run(from, crate::db::RunStatus::Failed).unwrap();
    db.create_run(id, "wf", &HashMap::new()).unwrap();
    db.connection()
        .unwrap()
        .execute(
            "UPDATE runs SET execution_json = json_set(execution_json, '$.recoveredFrom', ?1)
             WHERE id = ?2",
            [from, id],
        )
        .unwrap();
}

fn doing(run_id: &str) -> Doing<'_> {
    Doing {
        run_id,
        node_id: "post",
        step: "Post the comment",
        kind: Kind::Comment,
    }
}

fn comment(content: &str) -> Intent {
    Intent {
        target: "Pull request 42 of acme/shop".into(),
        account: "octocat".into(),
        content: content.into(),
        revision: "aaa".into(),
        ..Intent::default()
    }
}

fn started(start: Start) -> i64 {
    match start {
        Start::Go(id) => id,
        other => panic!("{other:?}"),
    }
}

const NEVER: fn(&Action) -> Look = |_| panic!("nothing to look at");

#[test]
fn a_step_writes_down_what_it_does_and_what_became_of_it() {
    let db = store();
    let id = started(begin(&db, doing("one"), &comment("Fine."), NEVER).unwrap());
    let row = db.outside_action(id).unwrap().unwrap();
    assert_eq!(row.state, State::Pending);
    assert_eq!(row.workflow_name, "Reviews");
    assert!(db
        .close_action(id, &End::answered("7", "https://github.com/x#7"))
        .unwrap());
    let row = db.outside_action(id).unwrap().unwrap();
    assert_eq!(
        (row.state, row.proof, row.external_id.as_str()),
        (State::Confirmed, Proof::Answer, "7")
    );
    // Nothing changes a line that is closed.
    assert!(!db.close_action(id, &End::lost("late")).unwrap());
    assert!(db.settle_outside_action(id, false).is_err());
}

#[test]
fn what_is_confirmed_is_never_done_again() {
    let db = store();
    let id = started(begin(&db, doing("one"), &comment("Fine."), NEVER).unwrap());
    db.close_action(id, &End::answered("7", "")).unwrap();
    go_on(&db, "one", "two");
    go_on(&db, "two", "three");
    match begin(&db, doing("three"), &comment("Fine."), NEVER).unwrap() {
        Start::Done(action) => assert_eq!(action.id, id),
        other => panic!("{other:?}"),
    }
    // Another run that somebody starts is a new one.
    db.create_run("other", "wf", &HashMap::new()).unwrap();
    started(begin(&db, doing("other"), &comment("Fine."), NEVER).unwrap());
    // So are other words in the same line, and another time in a loop.
    started(begin(&db, doing("three"), &comment("Not fine."), NEVER).unwrap());
    db.record_node_result(crate::db::NewNodeResult::simple(
        "one",
        "post",
        "succeeded",
        Some(0),
        None,
    ))
    .unwrap();
    started(begin(&db, doing("one"), &comment("Fine."), NEVER).unwrap());
}

#[test]
fn a_lost_answer_is_looked_up_before_anything_is_done_again() {
    let db = store();
    let id = started(begin(&db, doing("one"), &comment("Fine."), NEVER).unwrap());
    // The computer went off: the line was never closed.
    go_on(&db, "one", "two");
    assert_eq!(
        db.outside_action(id).unwrap().unwrap().state,
        State::Uncertain
    );
    let looks = Cell::new(0);
    let there = |_: &Action| {
        looks.set(looks.get() + 1);
        Look::There {
            id: "7".into(),
            url: "https://github.com/x#7".into(),
        }
    };
    match begin(&db, doing("two"), &comment("Fine."), there).unwrap() {
        Start::Done(action) => {
            assert_eq!(
                (action.id, action.state, action.proof),
                (id, State::Confirmed, Proof::Found)
            );
        }
        other => panic!("{other:?}"),
    }
    assert_eq!(looks.get(), 1);
    assert_eq!(db.list_outside_actions(&Which::default()).unwrap().len(), 1);
}

#[test]
fn what_is_not_there_is_done_again() {
    let db = store();
    let id = started(begin(&db, doing("one"), &comment("Fine."), NEVER).unwrap());
    db.close_action(id, &End::lost("no answer")).unwrap();
    go_on(&db, "one", "two");
    started(begin(&db, doing("two"), &comment("Fine."), |_| Look::NotThere).unwrap());
    assert_eq!(db.outside_action(id).unwrap().unwrap().state, State::Failed);
}

#[test]
fn without_proof_it_stops_and_the_person_says() {
    let db = store();
    let id = started(begin(&db, doing("one"), &comment("Fine."), NEVER).unwrap());
    db.close_action(id, &End::lost("no answer")).unwrap();
    go_on(&db, "one", "two");
    let unknown = |_: &Action| Look::Unknown;
    for _ in 0..2 {
        match begin(&db, doing("two"), &comment("Fine."), unknown).unwrap() {
            Start::Ask(text) => assert!(text.contains("Pull request 42 of acme/shop"), "{text}"),
            other => panic!("{other:?}"),
        }
    }
    let which = Which {
        uncertain: true,
        ..Which::default()
    };
    assert_eq!(db.list_outside_actions(&which).unwrap().len(), 1);
    db.settle_outside_action(id, true).unwrap();
    assert!(db.list_outside_actions(&which).unwrap().is_empty());
    assert!(matches!(
        begin(&db, doing("two"), &comment("Fine."), unknown).unwrap(),
        Start::Done(_)
    ));
}

#[test]
fn after_a_no_of_the_person_it_is_done() {
    let db = store();
    let id = started(begin(&db, doing("one"), &comment("Fine."), NEVER).unwrap());
    db.close_action(id, &End::lost("no answer")).unwrap();
    db.settle_outside_action(id, false).unwrap();
    go_on(&db, "one", "two");
    started(begin(&db, doing("two"), &comment("Fine."), NEVER).unwrap());
}

#[test]
fn a_text_that_arrived_late_stops_another_one_once() {
    let db = store();
    let id = started(begin(&db, doing("one"), &comment("First."), NEVER).unwrap());
    db.close_action(id, &End::lost("no answer")).unwrap();
    go_on(&db, "one", "two");
    let there = |_: &Action| Look::There {
        id: "7".into(),
        url: "https://github.com/x#7".into(),
    };
    match begin(&db, doing("two"), &comment("Second."), there).unwrap() {
        Start::Ask(text) => assert!(text.contains("https://github.com/x#7"), "{text}"),
        other => panic!("{other:?}"),
    }
    // The person saw it and goes on all the same.
    go_on(&db, "two", "three");
    started(begin(&db, doing("three"), &comment("Second."), NEVER).unwrap());
}

#[test]
fn each_receiver_has_its_own_line() {
    let db = store();
    let to = |part: &str| Intent {
        part: part.into(),
        ..comment("Hello.")
    };
    let slack = started(begin(&db, doing("one"), &to("slack"), NEVER).unwrap());
    db.close_action(slack, &End::answered("", "")).unwrap();
    let mail = started(begin(&db, doing("one"), &to("mail"), NEVER).unwrap());
    db.close_action(mail, &End::refused("no")).unwrap();
    go_on(&db, "one", "two");
    assert!(matches!(
        begin(&db, doing("two"), &to("slack"), NEVER).unwrap(),
        Start::Done(_)
    ));
    started(begin(&db, doing("two"), &to("mail"), NEVER).unwrap());
}

#[test]
fn lists_are_short_and_go_on() {
    let db = store();
    for index in 0..5 {
        let intent = comment(&index.to_string());
        started(begin(&db, doing("one"), &intent, |_| Look::NotThere).unwrap());
    }
    let first = db
        .list_outside_actions(&Which {
            limit: Some(2),
            ..Which::default()
        })
        .unwrap();
    let contents =
        |list: &[Action]| -> Vec<String> { list.iter().map(|one| one.content.clone()).collect() };
    assert_eq!(contents(&first), ["4", "3"]);
    let next = db
        .list_outside_actions(&Which {
            before: Some(first[1].id),
            limit: Some(2),
            run_id: Some("one".into()),
            ..Which::default()
        })
        .unwrap();
    assert_eq!(contents(&next), ["2", "1"]);
}

#[test]
fn a_correction_starts_over() {
    let db = store();
    let done = |status| {
        db.record_node_result(crate::db::NewNodeResult::simple(
            "one", "post", status, None, None,
        ))
        .unwrap();
    };
    assert_eq!(db.visit_now("one", "post").unwrap(), 1);
    done("succeeded");
    done("failed");
    assert_eq!(db.visit_now("one", "post").unwrap(), 2);
    let round = serde_json::json!({ "feedbackRound": { "roots": ["post"] } });
    db.record_correction_round("one", 1, "", &round.to_string())
        .unwrap();
    assert_eq!(db.visit_now("one", "post").unwrap(), 1);
}

#[test]
fn a_run_from_a_backup_asks_before_it_sends() {
    let db = store();
    db.set_setting(
        RESTORED,
        &(Utc::now() + chrono::Duration::seconds(5)).to_rfc3339(),
    )
    .unwrap();
    // The comment can be looked for, from the beginning of the run on.
    let since = Cell::new(None);
    let look = |one: &Action| {
        since.set(Some(one.created_at));
        Look::There {
            id: "7".into(),
            url: String::new(),
        }
    };
    let start = begin(&db, doing("one"), &comment("Fine."), look).unwrap();
    assert!(matches!(start, Start::Done(action) if action.external_id == "7"));
    let began = db.get_run("one").unwrap().unwrap().started_at;
    assert_eq!(since.get(), Some(began));
    // Where nobody can look, the person is asked once.
    let message = Doing {
        node_id: "tell",
        kind: Kind::Message,
        ..doing("one")
    };
    let start = || begin(&db, message, &comment("Fine."), |_| Look::Unknown).unwrap();
    let Start::Ask(problem) = start() else {
        panic!("it asks");
    };
    assert!(problem.contains("Sent and changed"));
    let open = db.list_outside_actions(&Which::default()).unwrap();
    db.settle_outside_action(open[0].id, false).unwrap();
    assert!(matches!(start(), Start::Go(_)));

    // Later runs know everything that they did.
    db.set_setting(RESTORED, "2020-01-01T00:00:00Z").unwrap();
    db.create_run("two", "wf", &HashMap::new()).unwrap();
    started(begin(&db, doing("two"), &comment("Fine."), NEVER).unwrap());
}
