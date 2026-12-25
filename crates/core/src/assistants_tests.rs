use super::*;
use crate::plain_steps_tests::Bench;
use crate::schedule::{Schedule, Watcher};
use serde_json::json;

const PLACE: &str = "We are Harbor House in Porto.";

/// An AI that is there and that no test asks.
fn writer(bench: &Bench) {
    let profile: crate::agents::AgentProfile = serde_json::from_value(json!({
        "id": "writer", "name": "Writer", "adapter": "claude", "executable": "/bin/true",
        "permissionLevel": "cliSettings",
    }))
    .unwrap();
    bench.db.upsert_agent_profile(&profile).unwrap();
}

/// An assistant with these jobs.
async fn set(bench: &Bench, id: &str, jobs: &[&str]) -> AssistantView {
    writer(bench);
    let plan = SetUp {
        id: id.into(),
        jobs: jobs.iter().map(|job| (*job).to_string()).collect(),
        business: Business {
            about: PLACE.into(),
            facts: BTreeMap::from([("sign".into(), "Kind regards, Ana".into())]),
            folder: String::new(),
        },
        extra: "Dogs may stay.".into(),
        profile: "writer".into(),
    };
    set_up(&bench.engine(), &plan).await.unwrap()
}

fn schedule(id: &str, workflow_id: &str, enabled: bool) -> Schedule {
    serde_json::from_value(json!({
        "id": id, "name": id, "workflowId": workflow_id, "enabled": enabled, "trusted": true,
        "kind": {"kind": "daily", "hour": 7, "minute": 0}, "inputs": {},
    }))
    .unwrap()
}

#[test]
fn the_catalog_fits_the_templates() {
    let catalog = catalog();
    assert_eq!(catalog.assistants.len(), 7);
    let facts: HashSet<&String> = catalog.facts.iter().map(|fact| &fact.id).collect();
    let mut names = HashSet::new();
    for kind in &catalog.assistants {
        assert!((3..=5).contains(&kind.jobs.len()), "{}", kind.id);
        assert!((1..=2).contains(&kind.jobs.iter().filter(|job| job.on).count()));
        assert!(!kind.never.is_empty() && !kind.limits.is_empty());
        assert!(
            kind.asks.iter().all(|fact| facts.contains(fact)),
            "{}",
            kind.id
        );
        for job in &kind.jobs {
            assert!(names.insert(&job.name), "two jobs are called {}", job.name);
            let template = template(&job.template).unwrap_or_else(|| panic!("{}", job.template));
            for (input, what) in &job.knows {
                let declared = &template.workflow.inputs;
                assert!(
                    declared.iter().any(|one| one.name == *input),
                    "{} {input}",
                    job.id
                );
                assert!(what == "about" || what == "files" || facts.contains(what));
            }
            for part in parts(&template.workflow) {
                for label in labels(template, &part.input).values() {
                    assert!(catalog.columns.contains_key(label), "{} {label}", job.id);
                }
            }
            if let Some(feed) = &job.feeds {
                assert!(kind.job(&feed.job).is_some());
            }
        }
    }
    let task = task_workflow(&catalog.assistants[0], "writer", "Compare these", &[]);
    let problems = crate::workflow::validate_workflow(&task);
    assert!(problems.is_empty(), "{problems:?}");
}

/// Nobody is scored, ranked, recommended or refused by a program.
#[test]
fn recruitment_never_judges_a_person() {
    let kind = kind("recruitment").unwrap();
    for job in &kind.jobs {
        let template = template(&job.template).unwrap();
        for node in &template.workflow.nodes {
            for change in node.config.data.iter().flat_map(|data| &data.changes) {
                assert!(!matches!(change, DataOp::Sort { .. }), "{}", job.id);
            }
            let fields = node
                .config
                .file
                .iter()
                .filter_map(|work| work.records.as_ref());
            for field in fields.flat_map(|records| &records.fields) {
                let name = field.name.to_lowercase();
                for word in [
                    "score", "rank", "rating", "fit", "age", "gender", "origin", "birth", "photo",
                ] {
                    assert!(
                        !name.split(' ').any(|part| part == word),
                        "{} {name}",
                        job.id
                    );
                }
            }
            let Some(prompt) = &node.config.prompt else {
                continue;
            };
            let prompt = prompt.to_lowercase();
            assert!(
                ["no points", "never judge", "nothing about age"]
                    .iter()
                    .any(|says| prompt.contains(says)),
                "{}: {prompt}",
                job.id
            );
            assert!(!node.config.checks.is_empty(), "{}", job.id);
        }
    }
}

#[tokio::test]
async fn set_up_starts_nothing_and_turns_nothing_on() {
    let bench = Bench::new();
    for kind in &catalog().assistants {
        let all: Vec<&str> = kind.jobs.iter().map(|job| job.id.as_str()).collect();
        let seen = set(&bench, &kind.id, &all).await;
        assert_eq!(seen.jobs.len(), all.len());
        assert!(seen
            .jobs
            .iter()
            .all(|job| job.state == JobState::NotStarted && !job.knows_less));
        assert!(seen.waiting.is_empty() && seen.runs.is_empty() && !seen.paused);
        for job in &seen.jobs {
            let saved = bench.db.get_workflow(&job.workflow_id).unwrap().unwrap();
            let text = serde_json::to_string(&saved.definition).unwrap();
            assert!(
                !text.contains(PLACE),
                "a workflow has what the business told"
            );
        }
    }
    assert!(bench.db.list_all_runs().unwrap().is_empty());
    assert!(bench.db.list_schedules().unwrap().is_empty());
    assert!(bench.db.list_watchers().unwrap().is_empty());
    // Once more changes nothing.
    let before = bench.db.list_workflows().unwrap().len();
    set(&bench, "sales", &["request-table"]).await;
    assert_eq!(bench.db.list_workflows().unwrap().len(), before);
}

#[test]
fn a_job_has_names_in_the_language_of_the_person() {
    let kind = kind("bookkeeping").unwrap();
    let job = (kind.jobs.iter())
        .find(|job| job.id == "mail-invoices")
        .unwrap();
    let english = workflow_for(kind, job, "writer").unwrap();
    let mut german = english.clone();
    crate::your_words::in_your_words(&mut german, crate::language::Language::German);
    let labels = |workflow: &Workflow| -> Vec<Option<String>> {
        workflow
            .nodes
            .iter()
            .map(|node| node.label.clone())
            .collect()
    };
    assert!(labels(&english).contains(&Some("Read the invoice".into())));
    assert!(labels(&german).contains(&Some("Die Rechnung lesen".into())));
    for (one, other) in english.nodes.iter().zip(&german.nodes) {
        assert_eq!(one.config.prompt, other.config.prompt);
        assert_eq!(one.id, other.id);
    }
    let ids = |workflow: &Workflow| -> Vec<String> {
        workflow
            .inputs
            .iter()
            .map(|input| input.name.clone())
            .collect()
    };
    assert_eq!(ids(&english), ids(&german));
}

#[tokio::test]
async fn an_assistant_needs_an_ai_only_for_jobs_that_ask_one() {
    let bench = Bench::new();
    let engine = bench.engine();
    let mut plan = SetUp {
        id: "deliveries".into(),
        jobs: vec!["low-stock".into()],
        ..SetUp::default()
    };
    writer(&bench);
    // Whoever was never asked for an AI has chosen none for a later task.
    plan.profile = "writer".into();
    let seen = set_up(&engine, &plan).await.unwrap();
    assert!(!seen.jobs[0].asks_ai);
    assert_eq!(seen.profile, "");
    assert!(task(&bench.db, "deliveries", "Write to them", &[]).is_err());
    plan.profile = String::new();
    plan.jobs.push("delay-message".into());
    let refused = set_up(&engine, &plan).await.unwrap_err();
    assert_eq!(refused, "Choose the AI that does these jobs.");
    assert_eq!(bench.db.list_workflows().unwrap().len(), 1);
    plan.jobs = vec!["cook".into()];
    assert!(set_up(&engine, &plan).await.is_err());
    plan.business.folder = "/not/there".into();
    assert!(set_up(&engine, &plan)
        .await
        .unwrap_err()
        .contains("not there"));
}

#[tokio::test]
async fn one_change_reaches_every_job_and_runs_keep_what_they_used() {
    let bench = Bench::new();
    let desk = set(&bench, "front-desk", &["guest-replies", "review-answers"]).await;
    let care = set(&bench, "customer-care", &["customer-replies"]).await;
    let workflow = |id: &str| bench.db.get_workflow(id).unwrap().unwrap().definition;
    let about = |id: &str| {
        let filled = filled(&bench.db, &workflow(id), &HashMap::new()).unwrap();
        filled.get("about").cloned().unwrap_or_default()
    };
    let told = "We are Harbor House in Porto.\n\nHow you sign: Kind regards, Ana\n\nDogs may stay.";
    for job in desk.jobs.iter().chain(&care.jobs) {
        assert_eq!(about(&job.workflow_id), told);
    }

    let review = workflow(&desk.jobs[1].workflow_id);
    let inputs = HashMap::from([("review".to_string(), "Nice house.".to_string())]);
    let engine = bench.engine();
    engine.start_run(&review, "first", &inputs).unwrap();
    let done = bench.db.finish_run("first", RunStatus::Succeeded);
    done.unwrap();
    let business = Business {
        about: "We moved to Ghent.".into(),
        ..Business::default()
    };
    save_knowledge(&bench.db, &business, Some("customer-care"), "").unwrap();
    engine.start_run(&review, "second", &inputs).unwrap();
    let kept = |run: &str| bench.db.get_run(run).unwrap().unwrap().inputs["about"].clone();
    assert_eq!(kept("first"), told);
    assert_eq!(kept("second"), "We moved to Ghent.\n\nDogs may stay.");
    assert_eq!(about(&care.jobs[0].workflow_id), "We moved to Ghent.");

    // What the person writes for one run counts for that run.
    let own = HashMap::from([("about".to_string(), "Only today.".to_string())]);
    let filled = filled(&bench.db, &review, &own).unwrap();
    assert_eq!(filled["about"], "Only today.");
}

#[tokio::test]
async fn a_deleted_workflow_leaves_the_page_whole() {
    let bench = Bench::new();
    let seen = set(&bench, "sales", &["request-table", "open-answers"]).await;
    bench.db.delete_workflow(&seen.jobs[0].workflow_id).unwrap();
    let now = list(&bench.db).unwrap();
    assert_eq!(now.list.len(), 1);
    assert_eq!(now.list[0].jobs.len(), 1);
    assert_eq!(now.list[0].jobs[0].job, "open-answers");
    // It can be set up again.
    let again = set(&bench, "sales", &["request-table"]).await;
    assert_eq!(again.jobs.len(), 2);
    assert_ne!(again.jobs[0].workflow_id, seen.jobs[0].workflow_id);

    // An input that the person took away is said and breaks nothing.
    let id = &again.jobs[0].workflow_id;
    let mut workflow = bench.db.get_workflow(id).unwrap().unwrap().definition;
    workflow.inputs.retain(|input| input.name != "about");
    bench.db.upsert_workflow(&workflow).unwrap();
    assert!(list(&bench.db).unwrap().list[0].jobs[0].knows_less);
}

#[tokio::test]
async fn pausing_stops_everything_and_going_on_brings_back_only_what_was_on() {
    let bench = Bench::new();
    let seen = set(
        &bench,
        "deliveries",
        &["low-stock", "late-deliveries", "delivery-notes"],
    )
    .await;
    let folder = tempfile::tempdir().unwrap();
    let table = folder.path().join("stock.csv");
    std::fs::write(&table, "Item,Stock,Minimum\nSoap,1,2\n").unwrap();
    for job in &seen.jobs[..2] {
        let mut workflow = bench
            .db
            .get_workflow(&job.workflow_id)
            .unwrap()
            .unwrap()
            .definition;
        workflow.inputs[0].default = Some(table.to_string_lossy().into_owned());
        bench.db.upsert_workflow(&workflow).unwrap();
    }
    bench
        .db
        .upsert_schedule(&schedule("on", &seen.jobs[0].workflow_id, true))
        .unwrap();
    bench
        .db
        .upsert_schedule(&schedule("off", &seen.jobs[1].workflow_id, false))
        .unwrap();
    let watcher: Watcher = serde_json::from_value(json!({
        "id": "folder", "name": "folder", "workflowId": seen.jobs[2].workflow_id,
        "kind": "folderChanged", "repoDir": folder.path(), "intervalSecs": 60,
        "enabled": true, "trusted": true, "inputs": {},
    }))
    .unwrap();
    bench.db.upsert_watcher(&watcher).unwrap();
    // One of somebody else.
    set(&bench, "office", &["ends-soon"]).await;
    let other = list(&bench.db).unwrap().list[0].jobs[0].workflow_id.clone();
    bench
        .db
        .upsert_schedule(&schedule("other", &other, true))
        .unwrap();

    let states = |view: &AssistantView| view.jobs.iter().map(|job| job.state).collect::<Vec<_>>();
    let before = &list(&bench.db).unwrap().list[1];
    assert_eq!(
        states(before),
        [JobState::Repeats, JobState::Paused, JobState::Repeats]
    );
    assert!(!before.paused);

    let engine = bench.engine();
    let paused = pause(&engine, "deliveries", true).unwrap();
    assert!(paused.assistant.paused);
    assert_eq!(states(&paused.assistant), [JobState::Paused; 3]);
    let on = || {
        let schedules = bench.db.list_schedules().unwrap().into_iter();
        let watchers = bench.db.list_watchers().unwrap().into_iter();
        let mut on: Vec<String> = (schedules.filter(|one| one.enabled).map(|one| one.id))
            .chain(watchers.filter(|one| one.enabled).map(|one| one.id))
            .collect();
        on.sort();
        on
    };
    assert_eq!(on(), ["other"]);
    let back = pause(&engine, "deliveries", false).unwrap();
    assert!(
        !back.assistant.paused && back.notes.is_empty(),
        "{:?}",
        back.notes
    );
    assert_eq!(on(), ["folder", "on", "other"]);
}

#[tokio::test]
async fn removing_keeps_the_workflows_or_takes_them_away() {
    let bench = Bench::new();
    let engine = bench.engine();
    let seen = set(&bench, "front-desk", &["guest-replies"]).await;
    let id = seen.jobs[0].workflow_id.clone();
    remove(&engine, "front-desk", true).await.unwrap();
    assert!(list(&bench.db).unwrap().list.is_empty());
    let kept = bench.db.get_workflow(&id).unwrap().unwrap().definition;
    let about = kept
        .inputs
        .iter()
        .find(|input| input.name == "about")
        .unwrap();
    assert!(about.default.as_ref().unwrap().contains(PLACE));
    // What the business told stays for the others.
    assert_eq!(bench.db.business().unwrap().about, PLACE);

    let seen = set(&bench, "sales", &["request-table"]).await;
    remove(&engine, "sales", false).await.unwrap();
    assert!(bench
        .db
        .get_workflow(&seen.jobs[0].workflow_id)
        .unwrap()
        .is_none());
    assert!(bench.db.get_workflow(&id).unwrap().is_some());
}

#[tokio::test]
async fn an_assistant_that_cannot_go_loses_nothing() {
    let bench = Bench::new();
    let engine = bench.engine();
    let seen = set(
        &bench,
        "bookkeeping",
        &["payment-reminders", "payments-match"],
    )
    .await;
    let ids: Vec<String> = (seen.jobs.iter())
        .map(|job| job.workflow_id.clone())
        .collect();
    let folder = tempfile::tempdir().unwrap();
    let table = folder.path().join("table.csv");
    std::fs::write(&table, "Invoice\n").unwrap();
    let table = table.to_string_lossy().into_owned();
    // The first job has a comparison beside the person, the second a run that
    // is not over.
    let plan: crate::alongside::Plan = serde_json::from_value(json!({
        "workflowId": ids[0], "days": 7, "waitHours": 24, "maxAttempts": 5,
        "paste": "words", "inputs": {"table": table},
    }))
    .unwrap();
    let terms = engine.alongside_terms(plan).unwrap();
    assert!(terms.problems.is_empty(), "{:?}", terms.problems);
    let began = engine.start_alongside(terms.plan, &terms.fingerprint, true);
    let glance = began.await.unwrap();
    let second = bench.db.get_workflow(&ids[1]).unwrap().unwrap().definition;
    let inputs = ["table", "payments"].map(|name| (name.to_string(), table.clone()));
    engine
        .start_run(&second, "open", &HashMap::from(inputs))
        .unwrap();
    bench.db.finish_run("open", RunStatus::Paused).unwrap();

    let refused = remove(&engine, "bookkeeping", false).await.unwrap_err();
    assert!(refused.contains("running or paused runs"), "{refused}");
    let kept = bench.db.list_alongside().unwrap();
    assert_eq!(kept.len(), 1);
    assert_eq!(kept[0].observation.id, glance.observation.id);
    assert_eq!(list(&bench.db).unwrap().list[0].jobs.len(), 2);

    bench.db.finish_run("open", RunStatus::Cancelled).unwrap();
    remove(&engine, "bookkeeping", false).await.unwrap();
    assert!(bench.db.list_alongside().unwrap().is_empty());
    assert!(bench.db.list_workflows().unwrap().is_empty());
}

/// The disk is full at the last moment.
fn fails(bench: &Bench, what: &str) {
    let sql = format!(
        "CREATE TRIGGER full BEFORE {what} BEGIN SELECT RAISE(ABORT, 'the disk is full'); END"
    );
    bench.db.connection().unwrap().execute_batch(&sql).unwrap();
}

#[tokio::test]
async fn an_assistant_goes_whole_or_stays_whole() {
    for keep in [true, false] {
        let bench = Bench::new();
        let engine = bench.engine();
        let seen = set(&bench, "front-desk", &["guest-replies", "review-answers"]).await;
        let workflows = || {
            let all = bench.db.list_workflows().unwrap().into_iter();
            let mut all: Vec<_> = all.map(|one| (one.id, one.definition)).collect();
            all.sort_by(|a, b| a.0.cmp(&b.0));
            all
        };
        let before = workflows();
        assert_eq!(before.len(), 2);
        fails(&bench, "DELETE ON assistants");
        let refused = remove(&engine, "front-desk", keep).await.unwrap_err();
        assert!(refused.contains("the disk is full"), "{refused}");
        assert!(workflows() == before, "keep: {keep}");
        assert_eq!(list(&bench.db).unwrap().list, [seen], "keep: {keep}");
        let again = "DROP TRIGGER full";
        bench.db.connection().unwrap().execute_batch(again).unwrap();
        remove(&engine, "front-desk", keep).await.unwrap();
        assert!(list(&bench.db).unwrap().list.is_empty());
        assert_eq!(workflows().len(), if keep { 2 } else { 0 });
        assert!(workflows() != before);
    }
}

#[tokio::test]
async fn an_assistant_is_set_up_whole_or_not_at_all() {
    let bench = Bench::new();
    let plan: SetUp = serde_json::from_value(json!({
        "id": "deliveries", "jobs": ["low-stock"], "business": {"about": PLACE},
    }))
    .unwrap();
    fails(&bench, "INSERT ON assistant_jobs");
    let refused = set_up(&bench.engine(), &plan).await.unwrap_err();
    assert!(refused.contains("the disk is full"), "{refused}");
    assert!(bench.db.list_workflows().unwrap().is_empty());
    assert!(list(&bench.db).unwrap().list.is_empty());
    assert_eq!(bench.db.business().unwrap().about, "");
}

#[tokio::test]
async fn what_waits_for_the_person_stays_however_many_runs_follow() {
    let bench = Bench::new();
    let seen = set(&bench, "deliveries", &["low-stock"]).await;
    let id = seen.jobs[0].workflow_id.clone();
    let workflow = bench.db.get_workflow(&id).unwrap().unwrap().definition;
    let folder = tempfile::tempdir().unwrap();
    let table = folder.path().join("stock.csv");
    std::fs::write(&table, "Product\n").unwrap();
    let inputs = HashMap::from([("table".into(), table.to_string_lossy().into_owned())]);
    let start = |run: &str, rehearsal: bool| {
        let options = crate::run_controls::RunOptions {
            rehearsal,
            ..Default::default()
        };
        let started = (bench.engine()).start_run_with_options(&workflow, run, &inputs, &options);
        started.unwrap();
        bench.db.finish_run(run, RunStatus::Succeeded).unwrap();
    };
    start("asks", false);
    for (name, rehearsal) in [("practice", true), ("real", false)] {
        // Two open runs never share a folder, so it waits from here on.
        bench.db.finish_run("asks", RunStatus::Succeeded).unwrap();
        for number in 0..9 {
            start(&format!("{name}-{number}"), rehearsal);
        }
        bench.db.finish_run("asks", RunStatus::Paused).unwrap();
        let seen = &list(&bench.db).unwrap().list[0];
        let waiting: Vec<&str> = seen.waiting.iter().map(|one| one.id.as_str()).collect();
        assert_eq!(waiting, ["asks"], "after {name}");
        assert_eq!(seen.jobs[0].state, JobState::NeedsYou);
        assert!(seen
            .runs
            .iter()
            .all(|run| !run.run_id.starts_with("practice")));
    }
    assert_eq!(list(&bench.db).unwrap().list[0].runs.len(), SHOWN_RUNS);
}

#[tokio::test]
async fn two_columns_with_one_name_are_told_apart() {
    let folder = tempfile::tempdir().unwrap();
    let table = folder.path().join("prices.csv");
    std::fs::write(&table, "Product,Price,Price\nTea,10,90\n").unwrap();
    let look = look_at_table(&table.to_string_lossy()).unwrap();
    let shown: Vec<(&str, &str)> = (look.iter())
        .map(|one| (one.name.as_str(), one.first[0].as_str()))
        .collect();
    assert_eq!(
        shown,
        [("Product", "Tea"), ("Price (1)", "10"), ("Price (2)", "90")]
    );
}

#[tokio::test]
async fn the_columns_of_the_person_are_chosen_once() {
    let bench = Bench::new();
    let seen = set(&bench, "bookkeeping", &["payment-reminders"]).await;
    let workflow_id = seen.jobs[0].workflow_id.clone();
    let folder = tempfile::tempdir().unwrap();
    let table = folder.path().join("Rechnungen.csv");
    std::fs::write(
        &table,
        "Rechnung Nr.;Kunde;Betrag [EUR];Fällig am;Bezahlt;Notiz\nR-1;Ada Lind;1.250,50;13.11.2026;;x\nR-2;Tom Becker;86,40;03.12.2026;ja;\n",
    )
    .unwrap();
    let path = table.to_string_lossy().into_owned();
    let look = look_at_table(&path).unwrap();
    assert_eq!(look[0].name, "Rechnung Nr.");
    assert_eq!(look[1].first, ["Ada Lind", "Tom Becker"]);
    assert_eq!(look[2].decimals, Decimals::Comma);

    let mut chosen = Chosen {
        workflow_id: workflow_id.clone(),
        input: "table".into(),
        path,
        columns: BTreeMap::new(),
        decimals: Decimals::Comma,
        dates: DayOrder::DayFirst,
    };
    let refused = choose_table(&bench.db, &chosen).unwrap_err();
    assert_eq!(refused, "Choose the column for “Invoice”.");
    for (value, column) in [
        ("invoice", "Rechnung Nr."),
        ("customer", "Kunde"),
        ("amount", "Betrag [EUR]"),
        ("due", "Fällig am"),
        ("paid", "Kunde"),
    ] {
        chosen.columns.insert(value.into(), column.into());
    }
    assert!(choose_table(&bench.db, &chosen)
        .unwrap_err()
        .contains("twice"));
    chosen.columns.insert("paid".into(), "Bezahlt".into());
    choose_table(&bench.db, &chosen).unwrap();

    let view = &list(&bench.db).unwrap().list[0].jobs[0].tables[0];
    let columns: Vec<(&str, &str)> = (view.columns.iter())
        .map(|one| (one.label.as_str(), one.column.as_str()))
        .collect();
    assert_eq!(columns[0], ("Invoice", "Rechnung Nr."));
    assert_eq!(columns[2], ("Email", ""));
    assert_eq!(columns[3], ("Amount", "Betrag [EUR]"));
    // What the person chose has to be there in every later export.
    let stored = bench.db.get_workflow(&workflow_id).unwrap().unwrap();
    let part = &parts(&stored.definition)[0];
    let expected: Vec<&str> = (picks(&stored.definition.nodes[part.pick]).unwrap().values)
        .iter()
        .filter(|pick| pick.expected)
        .map(|pick| pick.name.as_str())
        .collect();
    assert_eq!(expected, ["invoice", "customer", "amount", "due", "paid"]);

    // The job reads the table of the person now.
    let engine = bench.engine();
    let workflow = bench
        .db
        .get_workflow(&workflow_id)
        .unwrap()
        .unwrap()
        .definition;
    let problems = crate::workflow::validate_workflow(&workflow);
    assert!(problems.is_empty(), "{problems:?}");
    engine.start_run(&workflow, "r", &HashMap::new()).unwrap();
    engine.execute(workflow.clone(), "r".into()).await;
    let run = bench.db.get_run("r").unwrap().unwrap();
    assert_eq!(run.status, RunStatus::Succeeded);
    let said = bench.db.list_notifications(10, false).unwrap();
    let said = format!("{said:?}");
    assert!(
        said.contains("R-1: 1,250.50, ") && said.contains("Kind regards, Ana"),
        "{said}"
    );
    assert!(!said.contains("R-2"));

    // The made-up examples still show what it does.
    for example in bench.db.examples_of(&workflow_id).unwrap() {
        let gone = engine.go_free(&workflow, &example, false).await.unwrap();
        assert!(gone.outcome.untested.is_empty(), "{}", example.name);
        assert_eq!(
            gone.outcome.actions, example.expected.actions,
            "{}",
            example.name
        );
    }
}

/// The examples are right however the person writes amounts and dates.
#[tokio::test]
async fn examples_say_the_same_with_every_way_to_write_dates() {
    let bench = Bench::new();
    let engine = bench.engine();
    for kind in &catalog().assistants {
        let all: Vec<&str> = kind.jobs.iter().map(|job| job.id.as_str()).collect();
        for job in set(&bench, &kind.id, &all).await.jobs {
            let workflow = bench.db.get_workflow(&job.workflow_id).unwrap().unwrap();
            let free = crate::examples::Allowed::default();
            let trial = engine.new_trial(None, &workflow.definition, &[], free, None);
            let trial = engine.run_trial(&trial.unwrap()).await.unwrap();
            assert!(trial.cases.len() >= 2, "{}", job.name);
            for case in &trial.cases {
                let same = Some(crate::examples::Verdict::Same);
                assert_eq!(case.verdict, same, "{}: {case:#?}", job.name);
                assert!(case.asked.is_empty(), "{}", job.name);
            }
            for (decimals, dates) in [
                (Decimals::Comma, DayOrder::DayFirst),
                (Decimals::Point, DayOrder::MonthFirst),
            ] {
                let mut workflow = workflow.definition.clone();
                for part in parts(&workflow) {
                    let picks = picks_mut(&mut workflow.nodes[part.pick]).unwrap();
                    (picks.decimals, picks.dates) = (decimals, dates);
                }
                for example in bench.db.examples_of(&job.workflow_id).unwrap() {
                    let gone = engine.go_free(&workflow, &example, true).await.unwrap();
                    assert_eq!(
                        gone.outcome.actions, example.expected.actions,
                        "{}: {} {decimals:?}",
                        job.name, example.name
                    );
                }
            }
        }
    }
}

#[tokio::test]
async fn in_a_dutch_app_the_jobs_are_dutch_and_their_examples_still_pass() {
    use crate::language::{Language, SETTING};
    let bench = Bench::new();
    bench.db.set_setting(SETTING, "nl").unwrap();
    let engine = bench.engine();
    let mut named = 0;
    for kind in &catalog().assistants {
        let all: Vec<&str> = kind.jobs.iter().map(|job| job.id.as_str()).collect();
        for job in set(&bench, &kind.id, &all).await.jobs {
            let workflow = bench.db.get_workflow(&job.workflow_id).unwrap().unwrap();
            let workflow = workflow.definition;
            let wanted = kind.job(&job.job).unwrap();
            assert_eq!(workflow.name, Language::Dutch.say(&wanted.name));
            let english = &template(&wanted.template).unwrap().workflow.nodes;
            for (step, before) in workflow.nodes.iter().zip(english) {
                named += usize::from(step.label != before.label);
            }
            let examples = bench.db.examples_of(&job.workflow_id).unwrap();
            assert!(examples.len() >= 2, "{}", job.name);
            for example in &examples {
                assert_eq!(example.language.as_deref(), Some("nl"));
            }
            let free = crate::examples::Allowed::default();
            let trial = engine.new_trial(None, &workflow, &[], free, None);
            let trial = engine.run_trial(&trial.unwrap()).await.unwrap();
            for case in &trial.cases {
                let same = Some(crate::examples::Verdict::Same);
                assert_eq!(case.verdict, same, "{}: {case:#?}", job.name);
            }
        }
    }
    assert!(named > 50, "{named} steps have a Dutch name");
}

#[tokio::test]
async fn a_task_is_done_once_with_the_knowledge_and_the_limits() {
    let bench = Bench::new();
    let refused = task(&bench.db, "front-desk", "Write a sign", &[]).unwrap_err();
    assert_eq!(refused, "Set this assistant up first.");
    set(&bench, "front-desk", &["guest-replies"]).await;
    assert!(task(&bench.db, "front-desk", " ", &[]).is_err());
    let none = ["/not/there.pdf".to_string()];
    assert!(task(&bench.db, "front-desk", "Read this", &none).is_err());
    // Never the file next to it that has no space at its end.
    let dir = tempfile::tempdir().unwrap();
    let near = dir.path().join("letter.txt");
    std::fs::write(&near, "x").unwrap();
    let spaced = [format!("{} ", near.display())];
    let refused = task(&bench.db, "front-desk", "Read this", &spaced).unwrap_err();
    assert!(refused.starts_with("The name “letter.txt ” begins or ends"));

    let (workflow, inputs) =
        task(&bench.db, "front-desk", "Write a sign for the pool", &[]).unwrap();
    assert_eq!(workflow.name, "Front desk: Write a sign for the pool");
    let draft = workflow
        .nodes
        .iter()
        .find(|node| node.kind == NodeKind::Agent)
        .unwrap();
    assert!(draft
        .config
        .prompt
        .as_ref()
        .unwrap()
        .contains("Never confirm a booking"));
    assert_eq!(draft.config.checks.len(), 3);
    assert_eq!(bench.db.list_workflows().unwrap().len(), 1);
    bench.engine().start_run(&workflow, "t", &inputs).unwrap();
    let run = bench.db.get_run("t").unwrap().unwrap();
    assert!(run.inputs["about"].starts_with(PLACE));
    let seen = &list(&bench.db).unwrap().list[0];
    assert_eq!(seen.jobs.len(), 1);
    assert_eq!(seen.runs[0].name, workflow.name);

    // Removing does not add a task to the workflows, and its result stays.
    remove(&bench.engine(), "front-desk", true).await.unwrap();
    assert_eq!(bench.db.list_workflows().unwrap().len(), 1);
    set(&bench, "front-desk", &["arrivals"]).await;
    // No job of it asks an AI, so the person chooses one for the first task.
    let refused = task(&bench.db, "front-desk", "Again", &[]).unwrap_err();
    assert_eq!(refused, "Choose the AI that does these jobs.");
    set(&bench, "front-desk", &[]).await;
    let (workflow, inputs) = task(&bench.db, "front-desk", "Again", &[]).unwrap();
    bench.engine().start_run(&workflow, "u", &inputs).unwrap();
    bench.db.finish_run("u", RunStatus::Succeeded).unwrap();
    remove(&bench.engine(), "front-desk", false).await.unwrap();
    assert!(bench.db.get_run("u").unwrap().is_some());
}

#[tokio::test]
async fn the_texts_that_come_with_a_task_are_compared() {
    let bench = Bench::new();
    set(&bench, "sales", &["request-table"]).await;
    let folder = tempfile::tempdir().unwrap();
    std::fs::create_dir(folder.path().join("old")).unwrap();
    let files = ["prices.csv", "old/prices.csv", "photo.jpg"].map(|name| {
        let path = folder.path().join(name);
        std::fs::write(&path, "Item,Price\nLamp,20\n").unwrap();
        path.to_string_lossy().into_owned()
    });
    let (workflow, inputs) = task(&bench.db, "sales", "Compare these", &files).unwrap();
    let checks = workflow
        .nodes
        .iter()
        .filter_map(|node| node.config.data.as_ref())
        .flat_map(|data| &data.changes)
        .filter_map(|change| match change {
            DataOp::Check(check) => Some(&check.sources),
            _ => None,
        });
    let names: Vec<&str> = checks
        .flatten()
        .filter(|one| one.from == SourceFrom::File)
        .map(|one| one.name.as_str())
        .collect();
    assert_eq!(names, ["prices.csv", "prices.csv (2)"]);
    // The AI gets all of them.
    assert!(inputs["taskFiles"].contains("photo.jpg"));
    bench.engine().start_run(&workflow, "t", &inputs).unwrap();
}

#[tokio::test]
async fn sharing_a_workflow_leaves_the_knowledge_here() {
    let bench = Bench::new();
    let seen = set(&bench, "front-desk", &["guest-replies"]).await;
    let saved = bench
        .db
        .get_workflow(&seen.jobs[0].workflow_id)
        .unwrap()
        .unwrap();
    let file = crate::workflow_document::export_document(
        &saved.definition,
        &bench.db.list_agent_profiles().unwrap(),
    )
    .unwrap();
    assert!(!format!("{file:?}").contains("Harbor House in Porto"));
    let wish = crate::routine::pack::Wish {
        examples: Vec::new(),
        description: "Answers".into(),
        author: String::new(),
        license: String::new(),
        decisions: Vec::new(),
    };
    let routine = crate::routine::pack::make(&bench.engine(), &saved.definition, &wish)
        .await
        .unwrap();
    assert!(!format!("{routine:?}").contains("Harbor House in Porto"));
}
