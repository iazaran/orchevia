//! Steps with a ready action of a business app in whole runs, against apps
//! that these tests play themselves: what is asked before, what is written
//! down, and that a lost answer never makes a second invoice.

use crate::actions::{Kind, Proof, State};
use crate::business::connect;
use crate::business::tests::apps::{self, Office};
use crate::business::tests::stand_in::{says, Stand, Trick};
use crate::db::RunStatus;
use crate::exact::{Edit, FieldEdit, Found};
use crate::plain_steps_tests::{flow, step, Bench};
use crate::sending_tests::{approve, asked, found, gate, go_on, lines};
use crate::workflow::{NodeConfig, Workflow};
use serde_json::{json, Value};
use std::sync::{Arc, Mutex};

const V2: &str = "/api/external/v2";
const INVOICE: &str = "POST /api/external/v2/customer_invoices";
const SARL: Option<(&str, &str)> = Some(("55", "Boulangerie SARL"));

pub(crate) type Rows = Arc<Mutex<Vec<Value>>>;

/// A Pennylane with 25 open invoices and one customer.
pub(crate) fn pennylane(bench: &Bench) -> (Stand, Rows) {
    let invoices = apps::rows(apps::pennylane_invoices(25));
    let customers = apps::rows(vec![
        json!({"id": 12, "name": "Boulangerie Martin", "emails": ["a@example.com"]}),
    ]);
    let stand = apps::pennylane(&invoices, &customers);
    let base = format!("{}{V2}", stand.url());
    connect(
        &bench.db,
        "pennylane",
        "Books",
        &base,
        &[],
        SARL,
        "good-key",
    );
    (stand, invoices)
}

pub(crate) fn act(id: &str, app: &str, action: &str, fields: Value) -> Value {
    step(
        id,
        "http",
        json!({"appAction": {"app": app, "action": action, "account": "Books", "fields": fields}}),
    )
}

pub(crate) fn draft(customer: &str) -> Value {
    act(
        "make",
        "pennylane",
        "create-invoice-draft",
        json!({
            "customer": customer, "date": "2026-12-24", "due": "2027-01-23",
            "lines": "[{\"description\": \"Pain {{input.list}}\", \"quantity\": \"2\", \"price\": \"90\", \"vat\": \"20 %\"}]",
        }),
    )
}

fn about(bench: &Bench, run: &str, node: &str) -> Value {
    serde_json::from_str(&bench.row(run, node).structured_json).unwrap()
}

fn problem(bench: &Bench, run: &str, node: &str) -> String {
    bench.row(run, node).error.unwrap_or_default()
}

/// Everything that went wrong in a run.
fn problems(bench: &Bench, run: &str) -> String {
    let rows = bench.db.list_node_results(run).unwrap();
    let all = rows.into_iter().map(|row| (row.node_id, row.error));
    format!("{:?}", all.collect::<Vec<_>>())
}

#[tokio::test]
async fn a_list_goes_into_a_list_step_a_table_and_a_message() {
    let bench = Bench::new();
    let _app = pennylane(&bench);
    let dir = tempfile::tempdir().unwrap();
    let table = crate::paths::real(dir.path()).unwrap().join("Open.csv");
    let wf = flow(
        "open",
        vec![
            act(
                "find",
                "pennylane",
                "list-unpaid-invoices",
                json!({"most": "5"}),
            ),
            step(
                "pick",
                "data",
                json!({"data": {"source": "{{node.find.output}}", "changes": [
                    {"op": "keep", "field": "number", "test": "isNot", "value": "F-2026-2"},
                    {"op": "fields", "fields": [
                        {"from": "title"}, {"from": "number"}, {"from": "open"}, {"from": "due"}]}
                ]}}),
            ),
            step(
                "keep",
                "file",
                json!({"file": {"action": "record", "path": table, "text": "{{node.pick.output}}",
                    "records": {"fields": [
                        {"name": "Title", "type": "text"},
                        {"name": "Number", "type": "text", "key": true},
                        {"name": "Open", "type": "amount"},
                        {"name": "Due", "type": "date"}]}}}),
            ),
            step(
                "tell",
                "message",
                json!({"subject": "{{node.find.count}} open invoices", "message": "{{node.find.text}}", "sendTo": "inbox"}),
            ),
        ],
    );
    let status = bench.run(&wf, "one", "", json!({})).await;
    let failed = bench.db.list_node_results("one").unwrap();
    assert_eq!(status, RunStatus::Succeeded, "{failed:?}");
    let row = bench.row("one", "find");
    assert!(row
        .stderr
        .contains("Pennylane has more. These are the first 5."));
    let text = std::fs::read_to_string(&table).unwrap();
    let text: Vec<&str> = text.trim_start_matches('\u{feff}').lines().collect();
    assert_eq!(text.len(), 5, "{text:?}");
    let first = format!("F-2026-1,120.00,{}", apps::today_plus(-3));
    assert!(text[1].ends_with(&first), "{text:?}");
    let note = bench.db.list_notifications(10, false).unwrap().remove(0);
    assert_eq!(note.title, "5 open invoices");
    assert!(note.body.contains("Still to pay: 120.00"), "{}", note.body);
    assert!(
        note.body.ends_with("There are more in the app."),
        "{}",
        note.body
    );
    // Reading leaves no line in the record.
    assert!(lines(&bench).iter().all(|line| line.kind == Kind::File));

    // Every run finds the same entries, and the table keeps each once.
    bench.run(&wf, "two", "", json!({})).await;
    let again = std::fs::read_to_string(&table).unwrap();
    assert_eq!(again.lines().count(), 5);
}

#[tokio::test]
async fn one_thing_gives_its_values_by_name_and_several_do_not() {
    let bench = Bench::new();
    let (stand, _) = pennylane(&bench);
    let find = |name: &str| {
        act(
            "find",
            "pennylane",
            "find-customer",
            json!({ "name": name }),
        )
    };
    let tell =
        json!({"message": "{{node.find.name}} has number {{node.find.id}}", "sendTo": "inbox"});
    let wf = flow("one", vec![find("Boul"), step("tell", "message", tell)]);
    let status = bench.run(&wf, "one", "", json!({})).await;
    assert_eq!(status, RunStatus::Succeeded, "{}", problems(&bench, "one"));
    let note = bench.db.list_notifications(10, false).unwrap().remove(0);
    assert_eq!(note.body, "Boulangerie Martin has number 12");

    // Nobody is found, so there is no name to go on with.
    let mut wf = wf;
    wf.nodes[1] = serde_json::from_value({
        let mut node = find("Nobody");
        node["position"] = json!({"x": 0, "y": 0});
        node
    })
    .unwrap();
    assert_eq!(
        bench.run(&wf, "two", "", json!({})).await,
        RunStatus::Failed
    );
    assert_eq!(bench.row("two", "find").stdout, "[]");
    assert!(problem(&bench, "two", "tell").contains("node.find.name"));
    assert_eq!(about(&bench, "two", "find")["app"]["values"]["count"], 0);

    // The app says no, in words for people.
    stand.trick(
        "customers",
        Trick::Answer(says(403, json!({"error": "forbidden"}))),
    );
    bench.run(&wf, "three", "", json!({})).await;
    let said = problem(&bench, "three", "find");
    assert!(said.contains("is not allowed to do this"), "{said}");
    assert!(!said.contains("good-key"));
}

#[tokio::test]
async fn an_exact_approval_shows_the_company_and_every_field() {
    let bench = Bench::new();
    let (stand, invoices) = pennylane(&bench);
    let wf = flow("ask", vec![gate(), draft("Boulangerie Martin")]);
    bench.run(&wf, "one", "blanc", json!({})).await;
    let (_, exact) = asked(&bench, "one");
    assert_eq!(exact.blocked, None);
    let planned = &exact.actions[0];
    assert_eq!(planned.does, "Create a draft invoice in Pennylane");
    assert_eq!(planned.target, "Pennylane, Boulangerie SARL");
    assert_eq!(planned.account, "the connection “Books”");
    let shown: Vec<String> = (planned.fields.iter())
        .map(|field| format!("{}={}", field.name, field.value))
        .collect();
    assert_eq!(
        shown,
        [
            "Customer=Boulangerie Martin",
            "Invoice date=2026-12-24",
            "Due date=2027-01-23",
            "Line 1, Description=Pain blanc",
            "Line 1, Quantity=2",
            "Line 1, Price without tax, for one, in EUR=90",
            "Line 1, Unit=piece",
            "Line 1, VAT=20 % (France)",
        ]
    );
    assert!(planned
        .limits
        .iter()
        .any(|one| one == "Customer: “Boulangerie Martin” is number 12 in Pennylane."));
    // Looking changes nothing.
    assert!(!stand.asked().iter().any(|one| one.method == "POST"));

    let edit = |name: &str, value: &str| {
        vec![Edit {
            node_id: "make".into(),
            fields: Some(vec![FieldEdit {
                name: name.into(),
                value: value.into(),
                at: None,
            }]),
            ..Edit::default()
        }]
    };
    // A value that the app cannot take is refused before the yes counts.
    let (id, exact) = asked(&bench, "one");
    let reviewed = crate::exact::Reviewed {
        seen: exact.seen,
        edits: edit("Line 1, Price without tax, for one, in EUR", "ninety"),
        allow: Vec::new(),
    };
    let refused =
        bench
            .engine()
            .claim_approval("one", true, None, Some(id), Some(&reviewed), wf.clone());
    assert!(refused
        .err()
        .unwrap()
        .to_string()
        .contains("Price without tax"));

    approve(
        &bench,
        &wf,
        "one",
        edit("Line 1, Price without tax, for one, in EUR", "95.50"),
    )
    .await;
    assert_eq!(
        bench.row("one", "make").status,
        "succeeded",
        "{}",
        problem(&bench, "one", "make")
    );
    assert_eq!(invoices.lock().unwrap().len(), 26);
    let made = invoices.lock().unwrap()[25].clone();
    assert_eq!(
        made["invoice_lines"][0]["raw_currency_unit_price"],
        json!("95.5")
    );
    assert_eq!(made["invoice_lines"][0]["label"], json!("Pain blanc"));
    let line = lines(&bench).remove(0);
    assert_eq!(
        (line.kind, line.state, line.proof),
        (Kind::Web, State::Confirmed, Proof::Answer)
    );
    assert_eq!(
        line.external_id,
        about(&bench, "one", "make")["app"]["values"]["id"].to_string()
    );
    assert!(line
        .content
        .contains("Line 1, Price without tax, for one, in EUR: 95.5"));
}

#[tokio::test]
async fn a_customer_that_is_another_one_now_is_asked_about_again() {
    let bench = Bench::new();
    let invoices = apps::rows(vec![]);
    let customers = apps::rows(vec![json!({"id": 12, "name": "Martin", "emails": []})]);
    let stand = apps::pennylane(&invoices, &customers);
    let base = format!("{}{V2}", stand.url());
    connect(
        &bench.db,
        "pennylane",
        "Books",
        &base,
        &[],
        SARL,
        "good-key",
    );
    let wf = flow("ask", vec![gate(), draft("Martin")]);
    bench.run(&wf, "one", "x", json!({})).await;
    customers.lock().unwrap()[0]["id"] = json!(13);
    approve(&bench, &wf, "one", Vec::new()).await;
    assert!(invoices.lock().unwrap().is_empty());
    let (_, exact) = asked(&bench, "one");
    assert!(exact.notice.unwrap().contains("was changed after your yes"));
    approve(&bench, &wf, "one", Vec::new()).await;
    assert_eq!(invoices.lock().unwrap().len(), 1);
}

#[tokio::test]
async fn a_lost_answer_never_makes_a_second_invoice() {
    let bench = Bench::new();
    let (stand, invoices) = pennylane(&bench);
    let wf = flow("make", vec![draft("Boulangerie Martin")]);
    // The answer is lost, and the step finds the invoice itself.
    stand.trick(INVOICE, Trick::DoAndHangUp);
    let status = bench.run(&wf, "one", "a", json!({})).await;
    assert_eq!(status, RunStatus::Succeeded, "{}", problems(&bench, "one"));
    assert_eq!(invoices.lock().unwrap().len(), 26);
    assert!(bench
        .row("one", "make")
        .stderr
        .contains("it is there, once"));
    assert_eq!(lines(&bench)[0].proof, Proof::Found);
    assert_eq!(
        about(&bench, "one", "make")["app"]["values"]["id"],
        json!(925)
    );

    // The app is gone for longer. The next run looks before it does anything.
    stand.trick(INVOICE, Trick::DoAndHangUp);
    for _ in 0..12 {
        stand.trick(
            "GET /api/external/v2/customer_invoices",
            Trick::Answer(says(503, json!({}))),
        );
    }
    let status = bench.run(&wf, "two", "b", json!({})).await;
    assert_eq!(status, RunStatus::Failed);
    let said = problem(&bench, "two", "make");
    assert!(
        said.contains("It is not known whether it was done."),
        "{said}"
    );
    assert!(
        said.contains("looks in Pennylane before it does it again"),
        "{said}"
    );
    assert_eq!(lines(&bench)[0].state, State::Uncertain);
    stand.forget_tricks();
    assert_eq!(go_on(&bench, "two", "three").await, RunStatus::Succeeded);
    assert_eq!(invoices.lock().unwrap().len(), 27);
    assert!(bench.row("three", "make").stderr.contains("not done again"));
    assert_eq!(
        about(&bench, "three", "make")["app"]["values"]["id"],
        json!(926)
    );

    // It never arrived: the step looks, sees that, and a new try makes it once.
    stand.trick(INVOICE, Trick::HangUp);
    let status = bench.run(&wf, "four", "c", json!({})).await;
    assert_eq!(status, RunStatus::Failed);
    let said = problem(&bench, "four", "make");
    assert!(
        said.contains("Orchevia looked in Pennylane, and it is not there."),
        "{said}"
    );
    assert_eq!(go_on(&bench, "four", "five").await, RunStatus::Succeeded);
    assert_eq!(invoices.lock().unwrap().len(), 28);
}

/// The approval looks in the app first. What is there is not asked about, and
/// an app that knows the request does it only once.
#[tokio::test]
async fn an_approval_says_what_the_app_knows_about_an_earlier_try() {
    let bench = Bench::new();
    let (stand, invoices) = pennylane(&bench);
    let wf = flow("make", vec![gate(), draft("Boulangerie Martin")]);
    let cannot_look = || {
        for _ in 0..12 {
            stand.trick(
                "GET /api/external/v2/customer_invoices",
                Trick::Answer(says(503, json!({}))),
            );
        }
    };
    for (run, next, arrives) in [("one", "two", true), ("three", "four", false)] {
        let before = invoices.lock().unwrap().len();
        bench.run(&wf, run, run, json!({})).await;
        let trick = if arrives {
            Trick::DoAndHangUp
        } else {
            Trick::HangUp
        };
        stand.trick(INVOICE, trick);
        cannot_look();
        approve(&bench, &wf, run, Vec::new()).await;
        assert_eq!(lines(&bench)[0].state, State::Uncertain);
        stand.forget_tricks();
        let status = go_on(&bench, run, next).await;
        if arrives {
            assert_eq!(status, RunStatus::Succeeded);
            assert_eq!(bench.row(next, "gate").status, "approved");
        } else {
            assert_eq!(status, RunStatus::Paused);
            assert_eq!(found(&asked(&bench, next).1), [Found::NotThere]);
            approve(&bench, &wf, next, Vec::new()).await;
        }
        assert_eq!(invoices.lock().unwrap().len(), before + 1, "{run}");
    }

    let (stand, customers, mut wf) = stripe(&bench);
    let add = serde_json::to_value(&wf.nodes[1]).unwrap();
    wf = flow("add", vec![gate(), add]);
    bench.run(&wf, "s1", "", json!({})).await;
    for _ in 0..6 {
        stand.trick("POST", Trick::DoAndHangUp);
    }
    approve(&bench, &wf, "s1", Vec::new()).await;
    stand.forget_tricks();
    assert_eq!(go_on(&bench, "s1", "s2").await, RunStatus::Paused);
    assert_eq!(found(&asked(&bench, "s2").1), [Found::Harmless]);
    approve(&bench, &wf, "s2", Vec::new()).await;
    assert_eq!(customers.lock().unwrap().len(), 1);
}

#[tokio::test]
async fn an_app_that_knows_the_key_gets_the_same_request_again() {
    let bench = Bench::new();
    let orders = apps::rows(vec![]);
    let stand = apps::billit(&orders);
    connect(
        &bench.db,
        "billit",
        "Books",
        &stand.url(),
        &[],
        Some(("20", "Second BV")),
        "good-key",
    );
    let make = json!({"customer": "Bakery Janssens", "number": "2026-0042", "date": "2026-12-24", "due": "2027-01-23",
        "lines": "[{\"description\": \"Bread\", \"price\": \"90\", \"vat\": \"21%\"}]"});
    let wf = flow("bill", vec![act("make", "billit", "create-invoice", make)]);
    // All tries of the first run lose their answer.
    for _ in 0..3 {
        stand.trick("POST /v1/orders", Trick::DoAndHangUp);
    }
    assert_eq!(
        bench.run(&wf, "one", "", json!({})).await,
        RunStatus::Failed
    );
    let said = problem(&bench, "one", "make");
    assert!(said.contains("so Billit does it only once"), "{said}");
    assert_eq!(go_on(&bench, "one", "two").await, RunStatus::Succeeded);
    assert_eq!(orders.lock().unwrap().len(), 1);
    // Another run is another invoice.
    assert_eq!(
        bench.run(&wf, "three", "", json!({})).await,
        RunStatus::Succeeded
    );
    assert_eq!(orders.lock().unwrap().len(), 2);
}

#[tokio::test]
async fn a_clear_no_says_nothing_about_the_try_before_it() {
    let bench = Bench::new();
    let customers = apps::rows(vec![]);
    let stand = apps::stripe(&customers);
    let connect = |stand: &Stand| {
        connect(
            &bench.db,
            "stripe",
            "Books",
            &stand.url(),
            &[],
            None,
            "good-key",
        );
    };
    connect(&stand);
    let mut add = act(
        "make",
        "stripe",
        "add-customer",
        json!({"name": "Emma", "email": "emma@example.com"}),
    );
    add["config"]["retry"] = json!({"maxAttempts": 3, "delayMs": 0});
    let wf = flow("add", vec![add]);
    // The first request arrived. Stripe still works on it, so it turns the
    // same key away for as long as this step tries.
    let busy = json!({"error": {"type": "idempotency_error", "message": "There is currently another in-progress request using this key."}});
    stand.trick("POST", Trick::DoAndHangUp);
    for _ in 0..12 {
        stand.trick("POST", Trick::Answer(says(409, busy.clone())));
    }
    let status = bench.run(&wf, "one", "", json!({})).await;
    assert_eq!(status, RunStatus::Failed);
    assert_eq!(lines(&bench)[0].state, State::Uncertain);
    stand.forget_tricks();
    assert_eq!(go_on(&bench, "one", "two").await, RunStatus::Succeeded);
    assert_eq!(customers.lock().unwrap().len(), 1);
    let key = |one: &crate::business::tests::stand_in::Asked| one.h("idempotency-key").to_string();
    let keys: std::collections::HashSet<_> = (stand.asked().iter())
        .filter(|one| one.method == "POST")
        .map(key)
        .collect();
    assert_eq!(keys.len(), 1, "one thing has one key");
}

#[tokio::test]
async fn an_app_that_cannot_be_asked_leaves_it_to_the_person() {
    let bench = Bench::new();
    let invoices = apps::rows(vec![]);
    let stand = apps::lexware(vec![], &invoices);
    connect(
        &bench.db,
        "lexware",
        "Books",
        &stand.url(),
        &[],
        None,
        "good-key",
    );
    let make = json!({"customer": "Bäckerei Sonne", "date": "2026-12-24",
        "lines": "[{\"description\": \"Beratung\", \"price\": \"90\", \"vat\": \"19\"}]"});
    let wf = flow(
        "bill",
        vec![act("make", "lexware", "create-invoice-draft", make)],
    );
    stand.trick("POST /v1/invoices", Trick::DoAndHangUp);
    assert_eq!(
        bench.run(&wf, "one", "", json!({})).await,
        RunStatus::Failed
    );
    let said = problem(&bench, "one", "make");
    assert!(
        said.contains("Look at the drafts in Lexware Office first."),
        "{said}"
    );
    assert_eq!(go_on(&bench, "one", "two").await, RunStatus::Failed);
    let said = problem(&bench, "two", "make");
    assert!(said.contains("under Sent and changed"), "{said}");
    assert_eq!(invoices.lock().unwrap().len(), 1);
    // The person looked, and it is there.
    bench
        .db
        .settle_outside_action(lines(&bench)[0].id, true)
        .unwrap();
    assert_eq!(go_on(&bench, "two", "three").await, RunStatus::Succeeded);
    assert_eq!(invoices.lock().unwrap().len(), 1);
}

#[tokio::test]
async fn a_rehearsal_reads_and_holds_back_what_changes_something() {
    let bench = Bench::new();
    let (stand, invoices) = pennylane(&bench);
    let wf = flow(
        "practice",
        vec![
            act(
                "find",
                "pennylane",
                "find-customer",
                json!({"name": "Boul"}),
            ),
            draft("{{node.find.name}}"),
            step(
                "tell",
                "message",
                json!({"message": "Number {{node.make.id}}", "sendTo": "inbox"}),
            ),
        ],
    );
    let status = bench.run(&wf, "one", "x", json!({"rehearsal": true})).await;
    assert_eq!(status, RunStatus::Succeeded, "{}", problems(&bench, "one"));
    assert!(bench
        .row("one", "find")
        .stdout
        .contains("Boulangerie Martin"));
    let shown = &about(&bench, "one", "make")["rehearsed"];
    assert_eq!(shown["reason"], "changes");
    assert_eq!(
        shown["what"],
        "Create a draft invoice in Pennylane, with the connection “Books”"
    );
    assert!(shown["text"]
        .as_str()
        .unwrap()
        .contains("Customer: Boulangerie Martin"));
    // The number exists only after a real run.
    let told = about(&bench, "one", "tell")["rehearsed"]["text"].to_string();
    assert!(told.contains("Only a real run knows"), "{told}");
    assert_eq!(invoices.lock().unwrap().len(), 25);
    assert!(!stand.asked().iter().any(|one| one.method == "POST"));
    assert!(lines(&bench).is_empty());

    // A customer that nobody knows stops a rehearsal as it would a real run.
    let wf = flow("wrong", vec![draft("Nobody")]);
    let status = bench.run(&wf, "two", "x", json!({"rehearsal": true})).await;
    assert_eq!(status, RunStatus::Failed);
    let said = problem(&bench, "two", "make");
    assert!(
        said.contains("no customer with exactly the name “Nobody”"),
        "{said}"
    );
}

#[tokio::test]
async fn a_file_of_an_app_is_saved_once_and_stays_in_its_folder() {
    let bench = Bench::new();
    let (stand, _) = pennylane(&bench);
    let dir = tempfile::tempdir().unwrap();
    let folder = crate::paths::real(dir.path()).unwrap().join("Invoices");
    let get = json!({"invoice": "7", "folder": folder});
    let wf = flow(
        "files",
        vec![
            act("get", "pennylane", "get-invoice-file", get),
            step(
                "tell",
                "message",
                json!({"message": "{{node.get.file}}", "sendTo": "inbox"}),
            ),
        ],
    );
    // A name of the app never leads to another folder.
    let odd = json!({"invoice_number": "F-7", "filename": "../../7.pdf",
        "public_file_url": "/file/2026-7.pdf"});
    stand.trick("customer_invoices/7", Trick::Answer(says(200, odd)));
    let status = bench.run(&wf, "one", "", json!({})).await;
    assert_eq!(status, RunStatus::Succeeded, "{}", problems(&bench, "one"));
    let saved = about(&bench, "one", "get")["file"]["wrote"]
        .as_str()
        .unwrap()
        .to_string();
    let saved = std::path::PathBuf::from(saved);
    assert_eq!(saved.parent().unwrap(), folder);
    assert!(std::fs::read(&saved).unwrap().starts_with(b"%PDF"));
    let note = bench.db.list_notifications(10, false).unwrap().remove(0);
    assert_eq!(note.body, crate::paths::with_slashes(&saved));
    let line = lines(&bench).remove(0);
    assert_eq!((line.kind, line.state), (Kind::File, State::Confirmed));
    let files = crate::outputs::list_run_files(&bench.db, "one").unwrap();
    assert_eq!(files.files.len(), 1);

    // The same file again is there already; another one gets a number.
    let count = || std::fs::read_dir(&folder).unwrap().count();
    bench.run(&wf, "two", "", json!({})).await;
    let first = count();
    bench.run(&wf, "three", "", json!({})).await;
    assert_eq!(count(), first);
    let status = bench.run(&wf, "four", "", json!({"rehearsal": true})).await;
    assert_eq!(status, RunStatus::Succeeded);
    assert_eq!(
        about(&bench, "four", "get")["rehearsed"]["reason"],
        "changes"
    );
    assert_eq!(count(), first);
}

#[tokio::test]
async fn a_file_goes_to_onedrive_and_a_changed_one_is_asked_about() {
    let bench = Bench::new();
    let office = Arc::new(Mutex::new(Office::default()));
    let stand = apps::office(&office);
    crate::outlook::tests::connect_for_apps(&bench.db, stand.port, "Books", &["Files.ReadWrite"]);
    let dir = tempfile::tempdir().unwrap();
    let file = dir.path().join("Report.pdf");
    std::fs::write(&file, b"%PDF first").unwrap();
    let send = json!({"file": file, "folder": "Reports"});
    let wf = flow(
        "up",
        vec![gate(), act("send", "onedrive", "save-file", send)],
    );
    bench.run(&wf, "one", "", json!({})).await;
    std::fs::write(&file, b"%PDF second").unwrap();
    approve(&bench, &wf, "one", Vec::new()).await;
    let (_, exact) = asked(&bench, "one");
    assert!(exact
        .notice
        .unwrap()
        .contains("was changed since you looked at it"));
    assert!(office.lock().unwrap().files.is_empty());
    approve(&bench, &wf, "one", Vec::new()).await;
    let row = bench.row("one", "send");
    assert_eq!(row.status, "succeeded", "{:?}", row.error);
    let files = office.lock().unwrap().files.clone();
    assert_eq!(files.get("Reports/Report.pdf").unwrap(), b"%PDF second");

    // Without the permission, the run does not start its work.
    let bench = Bench::new();
    crate::outlook::tests::connect_for_apps(&bench.db, stand.port, "Books", &[]);
    let missing = crate::engine::missing_setup(&bench.db, &wf.nodes[2]).unwrap();
    assert_eq!(missing.0, "app-connection-missing");
    assert!(missing.1.contains("Sign in to allow it"), "{}", missing.1);
}

#[tokio::test]
async fn a_wrong_company_changes_nothing() {
    let bench = Bench::new();
    let (moves, partners) = (apps::rows(vec![]), apps::rows(vec![]));
    let stand = apps::odoo(&moves, &partners);
    let old = Some(("9", "Old Company"));
    let address = [("address", "shop.example.com")];
    connect(
        &bench.db,
        "odoo",
        "Books",
        &stand.url(),
        &address,
        old,
        "good-key",
    );
    let add = json!({"name": "New customer"});
    let wf = flow("add", vec![act("add", "odoo", "add-customer", add)]);
    assert_eq!(
        bench.run(&wf, "one", "", json!({})).await,
        RunStatus::Failed
    );
    let said = problem(&bench, "one", "add");
    assert!(said.contains("was made for Old Company"), "{said}");
    assert!(partners.lock().unwrap().is_empty());
    assert!(lines(&bench).is_empty());
}

#[tokio::test]
async fn a_dry_run_reads_the_values_of_its_sample() {
    let bench = Bench::new();
    let wf = flow(
        "dry",
        vec![
            act("find", "pennylane", "find-customer", json!({"name": "x"})),
            step(
                "pick",
                "data",
                json!({"data": {"source": "[\"{{node.find.name}}\"]", "changes": [{"op": "first", "count": 1}]}}),
            ),
        ],
    );
    let options = json!({"dryRun": true, "fixtures": {"find": [
        {"status": "succeeded", "stdout": "[{\"id\": 1, \"name\": \"Sample\"}]"}]}});
    let status = bench.run(&wf, "one", "", options).await;
    assert_eq!(status, RunStatus::Succeeded, "{}", problems(&bench, "one"));
    assert!(bench.row("one", "pick").stdout.contains("Sample"));
}

#[test]
fn a_workflow_says_what_its_actions_do() {
    let config = |action: &str| -> NodeConfig {
        serde_json::from_value(json!({"appAction": {"app": "pennylane", "action": action, "account": "Books",
            "fields": {"name": "x", "invoice": "1", "folder": "~/Invoices", "customer": "x", "lines": "[]"}}}))
        .unwrap()
    };
    let risks = |action: &str| {
        let wf = flow(
            "w",
            vec![step(
                "a",
                "http",
                serde_json::to_value(config(action)).unwrap(),
            )],
        );
        let risks = crate::trust::workflow_risks(&wf);
        (
            risks.contains(&crate::trust::RiskCategory::RemoteWrite),
            risks.contains(&crate::trust::RiskCategory::LocalWrite),
        )
    };
    assert_eq!(risks("find-customer"), (false, false));
    assert_eq!(risks("create-invoice-draft"), (true, false));
    assert_eq!(risks("get-invoice-file"), (false, true));
    // Marking the step does not change what the action does.
    let mut wf = flow(
        "w",
        vec![step(
            "a",
            "http",
            serde_json::to_value(config("create-invoice-draft")).unwrap(),
        )],
    );
    wf.nodes[1].config.only_reads = Some(true);
    assert!(crate::rehearsal::shown(&wf.nodes[1], None).is_some());
    assert!(crate::workflow::publishes(&wf.nodes[1]));
}

#[test]
fn the_check_of_a_workflow_knows_actions_and_their_results() {
    let codes = |steps: Vec<Value>| {
        let wf: Workflow = flow("w", steps);
        let found = crate::workflow::validate_workflow(&wf);
        found
            .into_iter()
            .map(|one| (one.code, one.message))
            .collect::<Vec<_>>()
    };
    let find = act("find", "pennylane", "find-customer", json!({"name": "x"}));
    let tell = |text: &str| {
        step(
            "tell",
            "message",
            json!({"message": text, "sendTo": "inbox"}),
        )
    };
    assert_eq!(
        codes(vec![
            find.clone(),
            tell("{{node.find.name}} {{node.find.count}} {{node.find.text}}")
        ]),
        []
    );
    let found = codes(vec![find.clone(), tell("{{node.find.open}}")]);
    assert_eq!(found[0].0, "step-variable-unknown");
    let mut both = find.clone();
    both["config"]["http"] = json!({"url": "https://example.com"});
    assert_eq!(codes(vec![both])[0].0, "http-invalid");
    let mut wrong = find.clone();
    wrong["type"] = json!("data");
    assert!(codes(vec![wrong])
        .iter()
        .any(|one| one.0 == "step-settings-misplaced"));
    let newer = act("find", "pennylane", "from-the-future", json!({}));
    assert!(codes(vec![newer])[0].1.contains("update Orchevia first"));
    let mut open = find;
    open["config"]["appAction"]["account"] = json!("");
    assert_eq!(codes(vec![open])[0].0, "app-connection-missing");
}

/// So much time went by since everything in the record.
fn hours_later(bench: &Bench, hours: i64) {
    let conn = bench.db.connection().unwrap();
    for line in {
        let mut all = conn
            .prepare("SELECT id, created_at, updated_at FROM outside_actions")
            .unwrap();
        let rows = all.query_map([], |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)));
        rows.unwrap()
            .collect::<Result<Vec<(i64, String, String)>, _>>()
            .unwrap()
    } {
        let before = |time: &str| {
            let time = chrono::DateTime::parse_from_rfc3339(time).unwrap();
            (time - chrono::Duration::hours(hours)).to_rfc3339()
        };
        conn.execute(
            "UPDATE outside_actions SET created_at = ?2, updated_at = ?3 WHERE id = ?1",
            rusqlite::params![line.0, before(&line.1), before(&line.2)],
        )
        .unwrap();
    }
}

fn stripe(bench: &Bench) -> (Stand, Rows, Workflow) {
    let customers = apps::rows(vec![]);
    let stand = apps::stripe(&customers);
    let url = stand.url();
    connect(&bench.db, "stripe", "Books", &url, &[], None, "good-key");
    let fields = json!({"name": "Emma", "email": "emma@example.com"});
    let wf = flow("add", vec![act("make", "stripe", "add-customer", fields)]);
    (stand, customers, wf)
}

fn posts(stand: &Stand) -> usize {
    let asked = stand.asked();
    asked.iter().filter(|one| one.method == "POST").count()
}

#[tokio::test]
async fn a_key_is_only_trusted_from_its_first_use_on() {
    let bench = Bench::new();
    let (stand, customers, wf) = stripe(&bench);
    let lost = || {
        for _ in 0..6 {
            stand.trick("POST", Trick::DoAndHangUp);
        }
    };
    lost();
    assert_eq!(
        bench.run(&wf, "one", "", json!({})).await,
        RunStatus::Failed
    );
    hours_later(&bench, 22);
    // Stripe still knows the key, so the same request is no second customer.
    stand.forget_tricks();
    lost();
    let before = posts(&stand);
    assert_eq!(go_on(&bench, "one", "two").await, RunStatus::Failed);
    assert!(posts(&stand) > before);
    // Now the key is 44 hours old, whatever became of the try in between.
    hours_later(&bench, 22);
    stand.forget_tricks();
    let before = posts(&stand);
    assert_eq!(go_on(&bench, "two", "three").await, RunStatus::Failed);
    assert_eq!(posts(&stand), before);
    let said = problem(&bench, "three", "make");
    assert!(said.contains("under Sent and changed"), "{said}");
    assert_eq!(customers.lock().unwrap().len(), 1);
}

#[tokio::test]
async fn a_no_to_a_later_try_begins_no_new_key_while_an_older_one_is_open() {
    let bench = Bench::new();
    let (stand, customers, wf) = stripe(&bench);
    for _ in 0..6 {
        stand.trick("POST", Trick::DoAndHangUp);
    }
    assert_eq!(
        bench.run(&wf, "one", "", json!({})).await,
        RunStatus::Failed
    );
    stand.forget_tricks();
    let no = json!({"error": {"type": "invalid_request_error", "message": "Not now."}});
    for _ in 0..6 {
        stand.trick("POST", Trick::Answer(says(400, no.clone())));
    }
    assert_eq!(go_on(&bench, "one", "two").await, RunStatus::Failed);
    stand.forget_tricks();
    go_on(&bench, "two", "three").await;
    assert_eq!(customers.lock().unwrap().len(), 1);
    let keys: std::collections::HashSet<String> = (stand.asked().iter())
        .filter(|one| one.method == "POST")
        .map(|one| one.h("idempotency-key").to_string())
        .collect();
    assert_eq!(keys.len(), 1, "one thing has one key");
}

#[tokio::test]
async fn an_empty_page_with_a_next_one_is_not_the_end() {
    let bench = Bench::new();
    let (stand, invoices) = pennylane(&bench);
    let wf = flow("make", vec![draft("Boulangerie Martin")]);
    let list = "GET /api/external/v2/customer_invoices";
    stand.trick(INVOICE, Trick::DoAndHangUp);
    for _ in 0..12 {
        stand.trick(list, Trick::Answer(says(503, json!({}))));
    }
    let status = bench.run(&wf, "one", "a", json!({})).await;
    assert_eq!(status, RunStatus::Failed);
    stand.forget_tricks();
    // A page can be empty while others follow it.
    let empty = json!({"items": [], "has_more": true, "next_cursor": "0"});
    stand.trick(list, Trick::Answer(says(200, empty)));
    let status = go_on(&bench, "one", "two").await;
    assert_eq!(status, RunStatus::Succeeded, "{}", problems(&bench, "two"));
    assert_eq!(invoices.lock().unwrap().len(), 26);
}

#[tokio::test]
async fn a_page_without_its_list_does_not_make_the_first_customer_the_only_one() {
    let bench = Bench::new();
    let (stand, invoices) = pennylane(&bench);
    let wf = flow("make", vec![draft("Boulangerie Martin")]);
    let list = "GET /api/external/v2/customers";
    let one = json!({"id": 12, "name": "Boulangerie Martin", "emails": ["a@example.com"]});
    let first = json!({"items": [one], "has_more": true, "next_cursor": "1"});
    stand.trick(list, Trick::Answer(says(200, first)));
    stand.trick(list, Trick::Answer(says(200, json!({}))));
    let status = bench.run(&wf, "one", "a", json!({})).await;
    assert_eq!(status, RunStatus::Failed);
    assert_eq!(invoices.lock().unwrap().len(), 25);
}

#[tokio::test]
async fn an_event_is_looked_for_at_the_time_of_the_first_try() {
    let bench = Bench::new();
    let world = Arc::new(Mutex::new(Office::default()));
    let stand = apps::office(&world);
    let may = ["Calendars.ReadWrite"];
    crate::outlook::tests::connect_for_apps(&bench.db, stand.port, "Books", &may);
    let dir = tempfile::tempdir().unwrap();
    let day = |day: &str| std::fs::write(dir.path().join("day"), day).unwrap();
    day("2027-01-04");
    let pick = json!({"executable": "cat", "args": ["day"], "workingDir": dir.path()});
    let add = json!({"title": "Tasting", "start": "{{node.pick.output}} 10:00",
        "end": "{{node.pick.output}} 11:00"});
    let wf = flow(
        "plan",
        vec![
            step("pick", "command", pick),
            act("add", "calendar", "add-event", add),
        ],
    );
    stand.trick("POST /v1.0/me/events", Trick::DoAndHangUp);
    for _ in 0..12 {
        stand.trick("calendarView", Trick::Answer(says(503, json!({}))));
    }
    let status = bench.run(&wf, "one", "", json!({})).await;
    assert_eq!(status, RunStatus::Failed, "{}", problems(&bench, "one"));
    assert_eq!(world.lock().unwrap().events.len(), 1);
    stand.forget_tricks();
    // The step before it comes to another day now.
    let changed = bench.db.connection().unwrap().execute(
        "UPDATE node_results SET status = 'failed', error = 'Interrupted' WHERE node_id = 'pick'",
        [],
    );
    assert_eq!(changed.unwrap(), 1);
    day("2027-01-05");
    assert_eq!(go_on(&bench, "one", "two").await, RunStatus::Failed);
    assert_eq!(world.lock().unwrap().events.len(), 1);
    // It found the event of the first day, and the person decides.
    let said = problem(&bench, "two", "add");
    assert!(said.contains("already did this with other words"), "{said}");
    assert_eq!(lines(&bench).pop().unwrap().proof, Proof::Found);
}
