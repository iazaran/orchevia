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

/// A run that goes on from another one, as `create_recovery_run` writes it.
fn go_on(db: &SqliteDb, from: &str, id: &str) {
    db.finish_run(from, crate::db::RunStatus::Failed).unwrap();
    db.create_run(id, "wf", &HashMap::new()).unwrap();
    let conn = db.connection().unwrap();
    conn.execute(
        "UPDATE runs SET execution_json = json_set(execution_json, '$.recoveredFrom', ?1)
         WHERE id = ?2",
        [from, id],
    )
    .unwrap();
    conn.execute(
        "INSERT INTO recovery_requests (request_id, source_run_id, run_id, choices)
         VALUES (?2, ?1, ?2, '{}')",
        [from, id],
    )
    .unwrap();
}

/// A new row of a step, with its id.
fn row_of(db: &SqliteDb, run_id: &str, node_id: &str, status: &str) -> i64 {
    let row = crate::db::NewNodeResult::simple(run_id, node_id, status, None, None);
    db.record_node_result(row).unwrap();
    db.list_node_results(run_id).unwrap().last().unwrap().id
}

/// The step of this run ended well.
fn went_through(db: &SqliteDb, run_id: &str, node_id: &str) {
    row_of(db, run_id, node_id, "succeeded");
}

/// A run that a step of another one started for one item of its list.
fn started_by(db: &SqliteDb, parent: &str, result: i64, item: &str, id: &str) {
    db.create_run(id, "wf", &HashMap::new()).unwrap();
    let origin = serde_json::json!({
        "parentRunId": parent, "nodeId": "each", "resultId": result,
        "index": 0, "total": 1, "item": item,
    });
    db.connection()
        .unwrap()
        .execute(
            "UPDATE runs SET parent_run_id = ?2, parent_result_id = ?3, item_index = 0,
               execution_json = json_set(execution_json, '$.nested', json(?4)) WHERE id = ?1",
            params![id, parent, result, origin.to_string()],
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
    // So are other words after the step went through, because somebody chose
    // to do it again, and another time in a loop.
    went_through(&db, "one", "post");
    started(begin(&db, doing("three"), &comment("Not fine."), NEVER).unwrap());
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

fn asked(start: Start) -> String {
    match start {
        Start::Ask(text) => text,
        other => panic!("{other:?}"),
    }
}

fn found(start: Start) -> i64 {
    match start {
        Start::Done(action) => action.id,
        other => panic!("{other:?}"),
    }
}

#[test]
fn two_recoveries_of_one_run_do_it_once() {
    let db = store();
    go_on(&db, "one", "two");
    go_on(&db, "one", "three");
    let id = started(begin(&db, doing("two"), &comment("Fine."), NEVER).unwrap());
    // The other one is at it right now, so nobody looks and nobody sends.
    let text = asked(begin(&db, doing("three"), &comment("Fine."), NEVER).unwrap());
    assert!(text.contains("Another run"), "{text}");
    assert_eq!(
        db.outside_action(id).unwrap().unwrap().state,
        State::Pending
    );
    db.close_action(id, &End::answered("7", "")).unwrap();
    assert_eq!(
        found(begin(&db, doing("three"), &comment("Fine."), NEVER).unwrap()),
        id
    );
    assert!(db.all_done(doing("three"), &[comment("Fine.")]).unwrap());
}

#[test]
fn a_lost_answer_of_the_other_recovery_counts_too() {
    let db = store();
    go_on(&db, "one", "two");
    go_on(&db, "one", "three");
    let id = started(begin(&db, doing("two"), &comment("Fine."), NEVER).unwrap());
    db.close_action(id, &End::lost("no answer")).unwrap();
    asked(begin(&db, doing("three"), &comment("Fine."), |_| Look::Unknown).unwrap());
    db.settle_outside_action(id, true).unwrap();
    assert_eq!(
        found(begin(&db, doing("three"), &comment("Fine."), NEVER).unwrap()),
        id
    );
}

#[test]
fn other_words_of_the_other_recovery_stop_this_one_once() {
    let db = store();
    go_on(&db, "one", "two");
    go_on(&db, "one", "three");
    let id = started(begin(&db, doing("two"), &comment("First."), NEVER).unwrap());
    db.close_action(id, &End::answered("7", "https://github.com/x#7"))
        .unwrap();
    went_through(&db, "two", "post");
    let text = asked(begin(&db, doing("three"), &comment("Second."), NEVER).unwrap());
    assert!(text.contains("https://github.com/x#7"), "{text}");
    go_on(&db, "three", "four");
    started(begin(&db, doing("four"), &comment("Second."), NEVER).unwrap());
}

#[test]
fn two_programs_at_the_same_moment_do_it_once() {
    let folder = tempfile::tempdir().unwrap();
    let path = folder.path().join("one.db");
    let first = SqliteDb::open(&path).unwrap();
    let workflow = store().get_workflow("wf").unwrap().unwrap().definition;
    first.upsert_workflow(&workflow).unwrap();
    let second = SqliteDb::open(&path).unwrap();
    for time in 0..20 {
        let name = |what: &str| format!("{what}-{time}");
        first
            .create_run(&name("one"), "wf", &HashMap::new())
            .unwrap();
        go_on(&first, &name("one"), &name("two"));
        go_on(&first, &name("one"), &name("three"));
        let both = std::sync::Barrier::new(2);
        let go = |db: &SqliteDb, run: String| -> bool {
            both.wait();
            let start = begin(db, doing(&run), &comment("Fine."), NEVER).unwrap();
            matches!(start, Start::Go(_))
        };
        let went = std::thread::scope(|scope| {
            let one = scope.spawn(|| go(&first, name("two")));
            let two = scope.spawn(|| go(&second, name("three")));
            usize::from(one.join().unwrap()) + usize::from(two.join().unwrap())
        });
        assert_eq!(went, 1);
    }
}

#[test]
fn the_items_of_two_recoveries_are_done_once() {
    let db = store();
    go_on(&db, "one", "two");
    go_on(&db, "one", "three");
    let row = |run: &str| row_of(&db, run, "each", "running");
    started_by(&db, "two", row("two"), "Janssens", "two-a");
    started_by(&db, "three", row("three"), "Janssens", "three-a");
    started_by(&db, "three", row("three"), "Peeters", "three-b");
    let id = started(begin(&db, doing("two-a"), &comment("Fine."), NEVER).unwrap());
    db.close_action(id, &End::answered("7", "")).unwrap();
    assert_eq!(
        found(begin(&db, doing("three-a"), &comment("Fine."), NEVER).unwrap()),
        id
    );
    // Another item is another thing, also with the same words.
    started(begin(&db, doing("three-b"), &comment("Fine."), NEVER).unwrap());
    // And so is the same item another time in a loop.
    went_through(&db, "three", "each");
    started_by(&db, "three", row("three"), "Janssens", "three-c");
    started(begin(&db, doing("three-c"), &comment("Fine."), NEVER).unwrap());
    // They have one name for the services that ask for one.
    let mark = |run| db.mark_for(doing(run), &[]).unwrap();
    assert_eq!(mark("two-a"), mark("three-a"));
    assert_ne!(mark("two-a"), mark("three-b"));
    assert_ne!(mark("two-a"), mark("three-c"));
}

#[test]
fn a_deleted_run_leaves_what_it_did_to_the_others() {
    let db = store();
    go_on(&db, "one", "two");
    let id = started(begin(&db, doing("two"), &comment("Fine."), NEVER).unwrap());
    db.close_action(id, &End::answered("7", "")).unwrap();
    db.finish_run("two", crate::db::RunStatus::Failed).unwrap();
    assert!(db.delete_run("two").unwrap());
    go_on(&db, "one", "three");
    assert_eq!(
        found(begin(&db, doing("three"), &comment("Fine."), NEVER).unwrap()),
        id
    );
    // The same when the run goes that the others go on from.
    db.finish_run("three", crate::db::RunStatus::Failed)
        .unwrap();
    assert!(db.delete_run("one").unwrap());
    go_on(&db, "three", "four");
    assert_eq!(
        found(begin(&db, doing("four"), &comment("Fine."), NEVER).unwrap()),
        id
    );
    // With the last one it goes too.
    db.finish_run("four", crate::db::RunStatus::Failed).unwrap();
    db.delete_run("three").unwrap();
    db.delete_run("four").unwrap();
    assert!(db
        .list_outside_actions(&Which::default())
        .unwrap()
        .is_empty());
}

fn publishing(run_id: &str) -> Doing<'_> {
    Doing {
        node_id: "publish",
        kind: Kind::Program,
        ..doing(run_id)
    }
}

fn command(line: &str) -> Intent {
    Intent {
        target: "/work/shop".into(),
        content: line.into(),
        ..Intent::default()
    }
}

#[test]
fn a_program_that_did_its_work_as_the_person_says_stays_done() {
    let db = store();
    let id = started(begin(&db, publishing("one"), &command("./invoice"), NEVER).unwrap());
    db.close_action(id, &End::lost("It took too long."))
        .unwrap();
    db.settle_outside_action(id, true).unwrap();
    go_on(&db, "one", "two");
    let start = begin(&db, publishing("two"), &command("./invoice"), NEVER).unwrap();
    assert_eq!(found(start), id);
    // Started in another way it would do the work once more, so it asks.
    let other = command("./invoice --again");
    let text = asked(begin(&db, publishing("two"), &other, NEVER).unwrap());
    assert!(text.contains("/work/shop"), "{text}");
    go_on(&db, "two", "three");
    started(begin(&db, publishing("three"), &other, NEVER).unwrap());
}

#[test]
fn a_program_runs_again_when_somebody_chose_that() {
    let db = store();
    let done = End::Confirmed {
        proof: Proof::Program,
        id: String::new(),
        url: String::new(),
    };
    let id = started(begin(&db, publishing("one"), &command("./publish"), NEVER).unwrap());
    db.close_action(id, &done).unwrap();
    // It did its work, but only a check stopped the step after that.
    go_on(&db, "one", "two");
    asked(begin(&db, publishing("two"), &command("./publish"), NEVER).unwrap());
    go_on(&db, "two", "three");
    let id = started(begin(&db, publishing("three"), &command("./publish"), NEVER).unwrap());
    db.close_action(id, &done).unwrap();
    went_through(&db, "three", "publish");
    // The step ended well, so a recovery does it again only by choice.
    go_on(&db, "three", "four");
    started(begin(&db, publishing("four"), &command("./publish"), NEVER).unwrap());
}

#[test]
fn other_words_after_a_lost_answer_need_a_second_yes() {
    let db = store();
    let id = started(begin(&db, doing("one"), &comment("At 10:00."), NEVER).unwrap());
    db.close_action(id, &End::lost("no answer")).unwrap();
    db.settle_outside_action(id, true).unwrap();
    go_on(&db, "one", "two");
    // The clock is part of the text, so the words are others.
    let text = asked(begin(&db, doing("two"), &comment("At 10:05."), NEVER).unwrap());
    assert!(text.contains("Pull request 42 of acme/shop"), "{text}");
    // Whoever approved them after reading that is not asked twice.
    let knows = Intent {
        second: vec![id],
        ..comment("At 10:05.")
    };
    started(begin(&db, doing("two"), &knows, NEVER).unwrap());
}

/// A yes names the action that the person saw, and no other one.
#[test]
fn a_yes_for_a_second_one_is_only_about_the_one_that_it_names() {
    let db = store();
    let first = started(begin(&db, doing("one"), &comment("First."), NEVER).unwrap());
    db.close_action(first, &End::answered("7", "https://github.com/x#7"))
        .unwrap();
    // Two runs go on from the same one, and each has a yes for a second one.
    go_on(&db, "one", "two");
    go_on(&db, "one", "three");
    let knows = |second: i64, content: &str| Intent {
        second: vec![second],
        ..comment(content)
    };
    let id = started(begin(&db, doing("two"), &knows(first, "Second."), NEVER).unwrap());
    db.close_action(id, &End::answered("8", "https://github.com/x#8"))
        .unwrap();
    // Whoever said yes in the other run did not see that one.
    let text = asked(begin(&db, doing("three"), &knows(first, "Third."), NEVER).unwrap());
    assert!(text.contains("https://github.com/x#8"), "{text}");
    assert!(!text.contains("https://github.com/x#7"), "{text}");
    started(begin(&db, doing("three"), &knows(id, "Third."), NEVER).unwrap());
}

#[test]
fn a_backup_from_before_the_second_try_asks() {
    let db = store();
    // The first try failed, then the backup was made.
    let id = started(begin(&db, doing("one"), &comment("Fine."), NEVER).unwrap());
    db.close_action(id, &End::refused("no")).unwrap();
    std::thread::sleep(std::time::Duration::from_millis(5));
    db.set_setting(RESTORED, &Utc::now().to_rfc3339()).unwrap();
    go_on(&db, "one", "two");
    let unknown = |_: &Action| Look::Unknown;
    let text = asked(begin(&db, doing("two"), &comment("Fine."), unknown).unwrap());
    assert!(text.contains("Sent and changed"), "{text}");
    let open = db
        .list_outside_actions(&Which {
            uncertain: true,
            ..Which::default()
        })
        .unwrap();
    assert_eq!(open.len(), 1);
    db.settle_outside_action(open[0].id, false).unwrap();
    // Asked once, not for every try after it.
    go_on(&db, "two", "three");
    let id = started(begin(&db, doing("three"), &comment("Fine."), NEVER).unwrap());
    db.close_action(id, &End::refused("no")).unwrap();
    started(begin(&db, doing("three"), &comment("Fine."), NEVER).unwrap());
}

#[test]
fn a_backup_that_knows_that_it_was_sent_does_not_ask() {
    let db = store();
    let id = started(begin(&db, doing("one"), &comment("Fine."), NEVER).unwrap());
    db.close_action(id, &End::answered("7", "")).unwrap();
    std::thread::sleep(std::time::Duration::from_millis(5));
    db.set_setting(RESTORED, &Utc::now().to_rfc3339()).unwrap();
    go_on(&db, "one", "two");
    let start = begin(&db, doing("two"), &comment("Fine."), NEVER).unwrap();
    assert_eq!(found(start), id);
}

#[test]
fn a_nested_run_of_a_restored_run_asks_too() {
    let db = store();
    std::thread::sleep(std::time::Duration::from_millis(5));
    db.set_setting(RESTORED, &Utc::now().to_rfc3339()).unwrap();
    std::thread::sleep(std::time::Duration::from_millis(5));
    // The run waited in the backup. The run of its item is new.
    let row = row_of(&db, "one", "each", "running");
    started_by(&db, "one", row, "Janssens", "one-a");
    asked(begin(&db, doing("one-a"), &comment("Fine."), |_| Look::Unknown).unwrap());
}

#[test]
fn a_row_that_the_person_saw_is_not_added_again_after_a_backup() {
    let db = store();
    std::thread::sleep(std::time::Duration::from_millis(5));
    db.set_setting(RESTORED, &Utc::now().to_rfc3339()).unwrap();
    let adding = Doing {
        node_id: "add",
        kind: Kind::File,
        ..doing("one")
    };
    // The file is this long now, and the row can be in it already.
    let row = Intent {
        target: "/work/sales.csv".into(),
        content: "Janssens;12".into(),
        revision: "120".into(),
        ..Intent::default()
    };
    asked(begin(&db, adding, &row, NEVER).unwrap());
    let open = db.list_outside_actions(&Which::default()).unwrap();
    // Nobody knows how long the file was before the row.
    assert_ne!(open[0].revision, "120");
    db.settle_outside_action(open[0].id, true).unwrap();
    let start = begin(&db, adding, &row, NEVER).unwrap();
    assert_eq!(found(start), open[0].id);
}

#[test]
fn a_file_that_the_person_saw_is_not_written_again() {
    let db = store();
    let adding = |run| Doing {
        node_id: "add",
        kind: Kind::File,
        ..doing(run)
    };
    let row = Intent {
        target: "/work/sales.csv".into(),
        content: "Janssens;12".into(),
        revision: "120".into(),
        ..Intent::default()
    };
    let id = started(begin(&db, adding("one"), &row, NEVER).unwrap());
    db.close_action(id, &End::lost("It broke off.")).unwrap();
    db.settle_outside_action(id, true).unwrap();
    go_on(&db, "one", "two");
    // Somebody sorted the rows since, so it is not where it was added.
    for look in [Look::NotThere, Look::Unknown] {
        let start = begin(&db, adding("two"), &row, |_| look.clone()).unwrap();
        assert_eq!(found(start), id);
    }
}

/// A backup is put back now.
fn put_back(db: &SqliteDb) {
    let moment = std::time::Duration::from_millis(5);
    std::thread::sleep(moment);
    db.set_setting(RESTORED, &Utc::now().to_rfc3339()).unwrap();
    std::thread::sleep(moment);
}

#[test]
fn a_family_stays_whole_without_a_run_in_the_middle() {
    let db = store();
    let failed = |run: &str| db.finish_run(run, crate::db::RunStatus::Failed).unwrap();
    go_on(&db, "one", "two");
    go_on(&db, "two", "three");
    let id = started(begin(&db, doing("three"), &comment("Fine."), NEVER).unwrap());
    db.close_action(id, &End::answered("7", "")).unwrap();
    failed("three");
    let mark = |run: &str| db.mark_for(doing(run), &[]).unwrap();
    let before = mark("three");
    assert!(db.delete_run("two").unwrap());
    go_on(&db, "one", "four");
    let start = begin(&db, doing("four"), &comment("Fine."), NEVER).unwrap();
    assert_eq!(found(start), id);
    assert_eq!((mark("three"), mark("four")), (before.clone(), before));
    // Also when the first one goes, and then the next in the middle.
    go_on(&db, "four", "five");
    failed("five");
    assert!(db.delete_run("one").unwrap());
    assert!(db.delete_run("four").unwrap());
    go_on(&db, "three", "six");
    for run in ["five", "six"] {
        let start = begin(&db, doing(run), &comment("Fine."), NEVER).unwrap();
        assert_eq!(found(start), id, "{run}");
    }
}

#[test]
fn what_an_item_did_stays_with_the_family_when_its_run_is_deleted() {
    let db = store();
    go_on(&db, "one", "two");
    // Only the recovery came as far as this item.
    started_by(
        &db,
        "two",
        row_of(&db, "two", "each", "running"),
        "Janssens",
        "two-a",
    );
    let id = started(begin(&db, doing("two-a"), &comment("Fine."), NEVER).unwrap());
    db.close_action(id, &End::answered("7", "")).unwrap();
    for run in ["two-a", "two"] {
        db.finish_run(run, crate::db::RunStatus::Failed).unwrap();
    }
    assert!(db.delete_run("two").unwrap());
    go_on(&db, "one", "three");
    let row = row_of(&db, "three", "each", "running");
    started_by(&db, "three", row, "Janssens", "three-a");
    let start = begin(&db, doing("three-a"), &comment("Fine."), NEVER).unwrap();
    assert_eq!(found(start), id);
    // It is still about that item, and not about a step of the run above it.
    started(begin(&db, doing("three"), &comment("Fine."), NEVER).unwrap());
}

#[test]
fn another_backup_asks_again() {
    let db = store();
    let start = || {
        let unknown = |_: &Action| Look::Unknown;
        begin(&db, doing("one"), &comment("Fine."), unknown).unwrap()
    };
    let no = || {
        let open = db.list_outside_actions(&Which {
            uncertain: true,
            ..Which::default()
        });
        db.settle_outside_action(open.unwrap()[0].id, false)
            .unwrap();
    };
    put_back(&db);
    asked(start());
    no();
    // The same backup once more, or a newer one: what the run did since is
    // not in it.
    put_back(&db);
    asked(start());
    no();
    started(start());
}

#[test]
fn a_word_about_other_words_is_none_about_the_backup() {
    let db = store();
    let id = started(begin(&db, doing("one"), &comment("First."), NEVER).unwrap());
    db.close_action(id, &End::answered("7", "")).unwrap();
    put_back(&db);
    go_on(&db, "one", "two");
    let text = asked(begin(&db, doing("two"), &comment("Second."), NEVER).unwrap());
    assert!(text.contains("with other words"), "{text}");
    go_on(&db, "two", "three");
    let unknown = |_: &Action| Look::Unknown;
    let text = asked(begin(&db, doing("three"), &comment("Second."), unknown).unwrap());
    assert!(text.contains("nobody can tell"), "{text}");
}
