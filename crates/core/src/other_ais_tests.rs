use super::*;
use crate::db::RunStatus;
use crate::engine::{CancellationRegistry, Engine};
use serde_json::{json, Value};
use std::sync::Arc;

fn db() -> Arc<SqliteDb> {
    Arc::new(SqliteDb::open_in_memory().unwrap())
}

fn echo() -> Value {
    json!({"id":"say","type":"command","label":"Say","config":{"executable":"echo","args":["hi"]}})
}

fn send(asks: bool) -> Vec<Value> {
    let mut steps = vec![];
    if asks {
        steps
            .push(json!({"id":"look","type":"approval","label":"Look","config":{"message":"OK?"}}));
    }
    steps.push(json!({"id":"post","type":"message","label":"Post","config":{"message":"hi","sendTo":"team"}}));
    steps
}

fn with_team(db: &SqliteDb) {
    let list = json!([{"id":"team","name":"Team chat","enabled":true}]);
    db.set_setting(crate::notify::SERVICES_SETTING, &list.to_string())
        .unwrap();
}

/// Steps one after the other.
fn workflow(id: &str, name: &str, inputs: Value, steps: Vec<Value>) -> Workflow {
    let mut nodes = vec![json!({"id":"start","type":"start"})];
    let mut edges = Vec::new();
    let mut last = "start".to_string();
    for step in steps {
        let step_id = step["id"].as_str().unwrap().to_string();
        edges.push(json!({"id":format!("to-{step_id}"),"source":last,"target":step_id}));
        nodes.push(step);
        last = step_id;
    }
    nodes.push(json!({"id":"end","type":"end"}));
    edges.push(json!({"id":"to-end","source":last,"target":"end"}));
    serde_json::from_value(json!({
        "schemaVersion": crate::CURRENT_SCHEMA_VERSION, "id": id, "name": name,
        "inputs": inputs, "nodes": nodes, "edges": edges
    }))
    .unwrap()
}

fn save(db: &SqliteDb, workflow: &Workflow) {
    db.upsert_workflow(workflow).unwrap();
}

fn ask(db: &SqliteDb, workflow: &Workflow, value: &str, inside: &[&str]) -> Result<Claim, String> {
    let inputs = HashMap::from([("topic".to_string(), value.to_string())]);
    claim(
        db,
        Wish {
            workflow,
            inputs: &inputs,
            given: vec!["topic".into()],
            app: "Claude Desktop",
            inside: inside.iter().map(|run| run.to_string()).collect(),
        },
    )
}

fn allowed(db: &SqliteDb, workflow: &Workflow, value: &str, inside: &[&str]) -> StartedBy {
    match ask(db, workflow, value, inside).unwrap() {
        Claim::New(by) => by,
        Claim::Same(start) => panic!("{start} is at work"),
    }
}

/// A run that another AI started, as it stands in the database.
fn run(db: &Arc<SqliteDb>, workflow: &Workflow, id: &str, by: &StartedBy) {
    let engine = Engine::new(Arc::clone(db), CancellationRegistry::default());
    engine
        .start_for_ai(workflow, id, &HashMap::new(), by)
        .unwrap();
}

fn end(db: &SqliteDb, id: &str, status: &str) {
    let sql = "UPDATE runs SET status = ?1 WHERE id = ?2";
    db.connection().unwrap().execute(sql, [status, id]).unwrap();
}

fn is_switched_on(db: &SqliteDb, id: &str) -> bool {
    open(db).unwrap().iter().any(|one| one.workflow.id == id)
}

/// The only message in the Inbox.
fn told(db: &SqliteDb) -> (String, String) {
    let all = db.list_notifications(10, false).unwrap();
    assert_eq!(all.len(), 1, "{all:?}");
    assert_eq!(all[0].kind, KIND);
    (all[0].title.clone(), all[0].body.clone())
}

#[test]
fn nothing_starts_before_the_person_switches_it_on() {
    let db = db();
    let one = workflow("a", "Notes", json!([{"name":"topic"}]), vec![echo()]);
    save(&db, &one);
    let all = overview(&db).unwrap();
    assert!(all.tools.iter().all(|tool| !tool.on && tool.tool.is_none()));
    assert_eq!((all.per_day, all.today), (PER_DAY, 0));
    assert!(open(&db).unwrap().is_empty());
    assert!(ask(&db, &one, "x", &[])
        .unwrap_err()
        .contains("not switched"));

    // The engine does not believe a claim that nobody made.
    let engine = Engine::new(Arc::clone(&db), CancellationRegistry::default());
    let made_up = StartedBy {
        app: "Claude Desktop".into(),
        start: "made-up".into(),
        ..StartedBy::default()
    };
    let refused = engine.start_for_ai(&one, "r", &HashMap::new(), &made_up);
    assert!(refused.unwrap_err().to_string().contains("not switched"));
    assert!(db.list_runs(10).unwrap().is_empty());

    let all = switch(&db, "a", true).unwrap();
    assert_eq!(all.tools[0].tool.as_deref(), Some("notes"));
    let by = allowed(&db, &one, "x", &[]);
    assert_eq!(by.given, ["topic"]);
    // One claim is one run, of this workflow.
    let other = workflow("b", "Other", json!([]), vec![echo()]);
    save(&db, &other);
    switch(&db, "b", true).unwrap();
    assert!(engine
        .start_for_ai(&other, "r", &HashMap::new(), &by)
        .is_err());
    run(&db, &one, "r1", &by);
    assert!(engine
        .start_for_ai(&one, "r2", &HashMap::new(), &by)
        .is_err());
    let kept = db.get_run("r1").unwrap().unwrap().execution.started_by;
    assert_eq!(kept, Some(by));
    assert!(switch(&db, "gone", true).is_err());
}

#[test]
fn a_switch_that_goes_off_stops_a_start_that_was_allowed_before() {
    let db = db();
    let one = workflow("a", "Notes", json!([]), vec![echo()]);
    save(&db, &one);
    switch(&db, "a", true).unwrap();
    let by = allowed(&db, &one, "x", &[]);
    assert!(!switch(&db, "a", false).unwrap().tools[0].on);
    let engine = Engine::new(Arc::clone(&db), CancellationRegistry::default());
    assert!(engine
        .start_for_ai(&one, "r", &HashMap::new(), &by)
        .is_err());
    assert!(db.get_run("r").unwrap().is_none());
    // Nor does it come back with the workflow.
    switch(&db, "a", true).unwrap();
    db.delete_workflow("a").unwrap();
    save(&db, &one);
    assert!(!is_switched_on(&db, "a"));
}

#[test]
fn at_most_two_work_at_once_and_a_number_in_a_day() {
    let db = db();
    let inputs = json!([{"name":"topic"}]);
    let one = workflow("a", "Notes", inputs.clone(), vec![echo()]);
    let two = workflow("b", "Report", inputs, vec![echo()]);
    for one in [&one, &two] {
        save(&db, one);
        switch(&db, &one.id, true).unwrap();
    }
    assert!(set_per_day(&db, 0).is_err());
    assert!(set_per_day(&db, MOST_PER_DAY + 1).is_err());
    assert_eq!(set_per_day(&db, 4).unwrap().per_day, 4);
    run(&db, &one, "r1", &allowed(&db, &one, "1", &[]));
    // A start that has no run yet counts too.
    let second = allowed(&db, &two, "2", &[]);
    let full = ask(&db, &one, "3", &[]).unwrap_err();
    assert!(full.contains("2 runs"), "{full}");
    // One that did not work does not.
    take_back(&db, &second.start);
    run(&db, &two, "r2", &allowed(&db, &two, "2", &[]));
    // Nor one that waits for the person.
    end(&db, "r2", RunStatus::Paused.as_str());
    let third = allowed(&db, &one, "3", &[]);
    end(&db, "r1", RunStatus::Succeeded.as_str());
    run(&db, &one, "r3", &third);
    end(&db, "r3", RunStatus::Failed.as_str());
    run(&db, &one, "r4", &allowed(&db, &one, "4", &[]));
    end(&db, "r4", RunStatus::Succeeded.as_str());
    assert_eq!(overview(&db).unwrap().today, 4);
    let over = ask(&db, &one, "5", &[]).unwrap_err();
    assert!(over.contains("4 runs today"), "{over}");
    // Deleting the runs gives no new ones.
    db.delete_run("r4").unwrap();
    assert!(ask(&db, &one, "5", &[]).is_err());
    // Yesterday is over.
    let sql = "UPDATE other_ai_starts SET at = at - 86400000";
    db.connection().unwrap().execute(sql, []).unwrap();
    allowed(&db, &one, "5", &[]);
}

#[test]
fn the_same_start_gives_the_run_that_is_at_work() {
    let db = db();
    let one = workflow("a", "Notes", json!([{"name":"topic"}]), vec![echo()]);
    save(&db, &one);
    switch(&db, "a", true).unwrap();
    let by = allowed(&db, &one, "x", &[]);
    assert_eq!(ask(&db, &one, "x", &[]), Ok(Claim::Same(by.start.clone())));
    assert_eq!(run_of(&db, &by.start), Ok(None));
    run(&db, &one, "r1", &by);
    assert_eq!(run_of(&db, &by.start), Ok(Some("r1".into())));
    for status in [RunStatus::Running, RunStatus::Paused] {
        end(&db, "r1", status.as_str());
        assert_eq!(ask(&db, &one, "x", &[]), Ok(Claim::Same(by.start.clone())));
    }
    assert_eq!(overview(&db).unwrap().today, 1);
    end(&db, "r1", RunStatus::Succeeded.as_str());
    let next = allowed(&db, &one, "x", &[]);
    take_back(&db, &next.start);
    assert!(run_of(&db, &next.start).is_err());
    // The row of a run stays.
    take_back(&db, &by.start);
    assert!(may_see(&db, "r1", "Claude Desktop").unwrap());
}

#[test]
fn an_app_hears_only_of_its_own_runs() {
    let db = db();
    let one = workflow("a", "Notes", json!([{"name":"topic"}]), vec![echo()]);
    save(&db, &one);
    switch(&db, "a", true).unwrap();
    run(&db, &one, "r1", &allowed(&db, &one, "x", &[]));
    db.create_run_with_workflow("mine", &one, &HashMap::new())
        .unwrap();
    let see = |run: &str, app: &str| may_see(&db, run, app).unwrap();
    assert!(see("r1", "Claude Desktop"));
    assert!(!see("r1", "Codex"));
    assert!(!see("mine", "Claude Desktop"));
    assert!(!see("nothing", "Claude Desktop") && !see("", "Claude Desktop"));
    switch(&db, "a", false).unwrap();
    assert!(!see("r1", "Claude Desktop"));
}

#[test]
fn nothing_goes_round_in_circles() {
    let db = db();
    let one = workflow("a", "A", json!([{"name":"topic"}]), vec![echo()]);
    let nested = json!({"id":"sub","type":"workflow","label":"Sub","config":{"workflowId":"a"}});
    let two = workflow("b", "B", json!([]), vec![nested]);
    let free = workflow("c", "C", json!([]), vec![echo()]);
    for one in [&one, &two, &free] {
        save(&db, one);
        switch(&db, &one.id, true).unwrap();
    }
    db.create_run_with_workflow("run-a", &one, &HashMap::new())
        .unwrap();
    // Itself, and one that would run it.
    for again in [&one, &two] {
        let refused = ask(&db, again, "x", &["run-a"]).unwrap_err();
        assert!(refused.contains("inside itself"), "{refused}");
    }
    // Another one may, and then the first is still above.
    let by = allowed(&db, &free, "x", &["run-a"]);
    assert_eq!(by.inside, ["run-a"]);
    run(&db, &free, "run-c", &by);
    assert!(ask(&db, &one, "x", &["run-c"]).is_err());

    // Three runs inside each other are the most.
    let mut inside = "run-c".to_string();
    for level in 3..=4 {
        let id = format!("w{level}");
        let next = workflow(&id, &id, json!([]), vec![echo()]);
        save(&db, &next);
        switch(&db, &id, true).unwrap();
        let asked = ask(&db, &next, "x", &[&inside]);
        if level == 4 {
            let refused = asked.unwrap_err();
            assert!(refused.contains("inside 3 runs"), "{refused}");
            break;
        }
        let Ok(Claim::New(by)) = asked else {
            panic!("{asked:?}")
        };
        end(&db, "run-c", RunStatus::Paused.as_str());
        inside = format!("run-{id}");
        run(&db, &next, &inside, &by);
    }
    // Nobody can tell what is above a run that is not here.
    let refused = ask(&db, &one, "x", &["run-elsewhere"]).unwrap_err();
    assert!(refused.contains("does not know"), "{refused}");
}

#[test]
fn a_workflow_that_can_do_more_goes_off_and_the_inbox_says_why() {
    let db = db();
    with_team(&db);
    save(&db, &workflow("a", "Notes", json!([]), vec![echo()]));
    switch(&db, "a", true).unwrap();
    // A new name keeps it on, with a tool of that name.
    save(&db, &workflow("a", "Weekly notes", json!([]), vec![echo()]));
    assert_eq!(open(&db).unwrap()[0].tool, "weekly_notes");
    assert!(db.list_notifications(10, false).unwrap().is_empty());

    let mut steps = vec![echo()];
    steps.extend(send(true));
    save(&db, &workflow("a", "Weekly notes", json!([]), steps));
    assert!(!is_switched_on(&db, "a"));
    let (title, body) = told(&db);
    assert_eq!(title, "Other AIs can no longer start “Weekly notes”");
    assert!(body.contains("Sends messages to Team chat"), "{body}");
    assert!(body.contains("Settings, Apps"), "{body}");
    // It says it once.
    settle(&db).unwrap();
    told(&db);
}

#[test]
fn a_question_less_counts_as_more_and_a_step_less_as_nothing() {
    let db = db();
    let mut steps = vec![echo()];
    steps.extend(send(true));
    save(&db, &workflow("a", "Post", json!([]), steps));
    switch(&db, "a", true).unwrap();
    // Without the first step it does less.
    save(&db, &workflow("a", "Post", json!([]), send(true)));
    assert!(is_switched_on(&db, "a"));
    save(&db, &workflow("a", "Post", json!([]), send(false)));
    assert!(!is_switched_on(&db, "a"));
    assert!(told(&db).1.contains("without your yes before it"));
    // The person agrees again, now to that.
    switch(&db, "a", true).unwrap();
    assert!(is_switched_on(&db, "a"));
}

#[test]
fn what_a_workflow_runs_counts_as_its_own() {
    let db = db();
    let nested =
        json!({"id":"sub","type":"workflow","label":"Sub","config":{"workflowId":"inner"}});
    save(&db, &workflow("inner", "Inner", json!([]), vec![echo()]));
    save(&db, &workflow("a", "Outer", json!([]), vec![nested]));
    switch(&db, "a", true).unwrap();
    assert!(is_switched_on(&db, "a"));
    save(&db, &workflow("inner", "Inner", json!([]), send(false)));
    assert!(!is_switched_on(&db, "a"));
    assert!(told(&db).1.contains("Sends messages to"));
}

#[test]
fn what_may_not_leave_this_computer_cannot_be_switched_on() {
    use crate::private_mode::{set_own, MayLeave};
    let db = db();
    let privacy = |may_leave| Privacy {
        may_leave,
        ..Privacy::default()
    };
    let mut one = workflow("a", "Notes", json!([]), vec![echo()]);
    set_own(&mut one, Some(privacy(MayLeave::Local)));
    save(&db, &one);
    let refused = switch(&db, "a", true).unwrap_err();
    assert!(refused.contains("may leave this computer"), "{refused}");
    let tool = &overview(&db).unwrap().tools[0];
    assert_eq!(tool.why_not.as_deref(), Some(refused.as_str()));

    set_own(&mut one, Some(privacy(MayLeave::Hide)));
    save(&db, &one);
    assert!(switch(&db, "a", true).unwrap().tools[0].hides);
    // Also when the person chooses it later.
    set_own(&mut one, Some(privacy(MayLeave::Local)));
    save(&db, &one);
    assert!(!is_switched_on(&db, "a"));
    assert!(told(&db).1.contains("may leave this computer"));
}

#[test]
fn the_name_of_a_tool_holds_no_personal_data() {
    use crate::private_mode::{set_own, MayLeave};
    let db = db();
    let name = "Mail to jana@example.com";
    let mut one = workflow("a", name, json!([]), vec![echo()]);
    save(&db, &one);
    let tool = |db: &SqliteDb| open(db).unwrap()[0].tool.clone();
    switch(&db, "a", true).unwrap();
    assert_eq!(tool(&db), "mail_to_jana_example_com");
    switch(&db, "a", false).unwrap();
    let hide = Privacy {
        may_leave: MayLeave::Hide,
        ..Privacy::default()
    };
    set_own(&mut one, Some(hide));
    save(&db, &one);
    switch(&db, "a", true).unwrap();
    assert!(!tool(&db).contains("jana"), "{}", tool(&db));
}

#[test]
fn an_answer_from_another_ai_never_becomes_a_command() {
    let db = db();
    let step = |args: Value| json!({"id":"say","type":"command","label":"Say","config":{"executable":"sh","args":args}});
    let inputs = json!([{"name":"topic"}, {"name":"tone","options":["warm","short"]}]);
    let bad = workflow(
        "a",
        "Notes",
        inputs.clone(),
        vec![step(json!(["-c", "echo {{input.topic}}"]))],
    );
    save(&db, &bad);
    let refused = switch(&db, "a", true).unwrap_err();
    assert!(refused.contains("“Say”"), "{refused}");
    // As an argument of its own it stays a text, and a choice has the words
    // of the person.
    let good = step(json!([
        "-c",
        "echo \"$1\" {{input.tone}}",
        "sh",
        "{{input.topic}}"
    ]));
    save(&db, &workflow("a", "Notes", inputs, vec![good]));
    switch(&db, "a", true).unwrap();

    let origins = Origins::of_ai(&bad, &["topic".into()]);
    assert!(!origins.is_own("input.topic"));
    assert!(origins.is_own("input.tone"));
}

#[test]
fn no_habit_of_the_person_covers_a_start_of_another_ai() {
    let db = db();
    with_team(&db);
    let one = workflow("a", "Post", json!([{"name":"topic"}]), send(true));
    save(&db, &one);
    switch(&db, "a", true).unwrap();
    run(&db, &one, "r1", &allowed(&db, &one, "1", &[]));
    end(&db, "r1", RunStatus::Succeeded.as_str());
    run(&db, &one, "r2", &allowed(&db, &one, "1", &[]));
    db.create_run_with_workflow("mine", &one, &HashMap::new())
        .unwrap();
    let asked = |run: &str| crate::standing::asked(&db, run).unwrap().unwrap();
    assert_ne!(asked("r1"), asked("r2"));
    assert_ne!(asked("r1"), asked("mine"));
}

#[test]
fn what_other_ais_may_start_does_not_come_with_a_backup() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("orchevia.db");
    let one = workflow("a", "Notes", json!([{"name":"topic"}]), vec![echo()]);
    {
        let db = SqliteDb::open(&path).unwrap();
        save(&db, &one);
        switch(&db, "a", true).unwrap();
        allowed(&db, &one, "x", &[]);
    }
    let elsewhere = dir.path().join("other").join("orchevia.db");
    std::fs::create_dir_all(elsewhere.parent().unwrap()).unwrap();
    SqliteDb::open(&elsewhere).unwrap();
    crate::backup::prepare(&elsewhere, &path, "1.2.0").unwrap();
    crate::backup::confirm(&elsewhere).unwrap();
    assert!(crate::backup::on_start(&elsewhere, "1.2.0").is_empty());
    let db = SqliteDb::open(&elsewhere).unwrap();
    let all = overview(&db).unwrap();
    assert_eq!(all.tools.len(), 1);
    assert!(!all.tools[0].on);
    assert_eq!(all.today, 0);
}
