//! Every app of the list against a made-up one on this computer that behaves
//! as its documentation says: pages, wrong keys, pauses, refusals, and answers
//! that get lost after the work was done.

pub(crate) mod apps;
pub(crate) mod stand_in;

use super::catalog::{FileFrom, PagesBy};
use super::fill::names_in;
use super::*;
use crate::db::SqliteDb;
use serde_json::json;
use stand_in::{busy, says, Stand, Trick};
use std::collections::BTreeSet;
use std::sync::{Arc, Mutex};

/// An app that is connected to its stand-in.
struct Bench {
    db: Arc<SqliteDb>,
    app: &'static App,
    stand: Stand,
}

impl Bench {
    fn new(app_id: &str, stand: Stand, path: &str) -> Self {
        Self::with(app_id, stand, path, &[], None, "good-key")
    }

    fn with(
        app_id: &str,
        stand: Stand,
        path: &str,
        settings: &[(&str, &str)],
        company: Option<(&str, &str)>,
        key: &str,
    ) -> Self {
        let db = Arc::new(SqliteDb::open_in_memory().unwrap());
        let name = format!("Test {}", stand.port);
        connect(
            &db,
            app_id,
            &name,
            &format!("{}{path}", stand.url()),
            settings,
            company,
            key,
        );
        Self {
            db,
            app: app(app_id).unwrap(),
            stand,
        }
    }

    fn name(&self) -> String {
        format!("Test {}", self.stand.port)
    }

    fn door(&self) -> Door<'_> {
        Door::open(&self.db, self.app, &self.name()).unwrap()
    }

    fn deed(&self, id: &str) -> &'static Deed {
        self.app.action(id).unwrap()
    }

    fn given(&self, id: &str, fields: Value) -> Given {
        let fields = fields.as_object().unwrap().iter();
        let texts = fields
            .map(|(name, value)| (name.clone(), fill::text_of(value)))
            .collect();
        let mut given = fields::read(self.deed(id), &texts).unwrap();
        given.scope.set("mark", "ORC-0123456789".into());
        given
    }

    async fn run(&self, id: &str, fields: Value) -> Result<Done, Trouble> {
        let mut given = self.given(id, fields);
        let door = self.door();
        door.resolve(self.deed(id), &mut given).await?;
        door.run(self.deed(id), &given, None).await
    }

    async fn no(&self, id: &str, fields: Value) -> String {
        self.run(id, fields).await.unwrap_err().message
    }

    /// Look again after a try that began a moment ago.
    async fn look(&self, id: &str, fields: Value) -> Seen {
        let mut given = self.given(id, fields);
        let door = self.door();
        door.resolve(self.deed(id), &mut given).await.unwrap();
        let since = chrono::Utc::now();
        door.find_again(self.deed(id), &given.scope, since)
            .await
            .unwrap()
    }
}

fn value(record: &Record, name: &str) -> Value {
    let found = record.iter().find(|(one, _)| one == name);
    found.map_or(Value::Null, |(_, value)| value.clone())
}

fn there(seen: Seen) -> String {
    match seen {
        Seen::There { id, .. } => id,
        other => panic!("{other:?}"),
    }
}

// -- The list itself -----------------------------------------------------------------------

#[test]
fn the_list_of_apps_can_be_read_and_every_name_in_it_exists() {
    let list: catalog::Catalog =
        serde_json::from_str(include_str!("../../../../../src/lib/business-apps.json")).unwrap();
    assert!(list.apps.len() >= 15);
    let mut seen = BTreeSet::new();
    for app in &list.apps {
        assert!(seen.insert(app.id.clone()), "{} is there twice", app.id);
        assert!(app.docs.starts_with("https://"), "{}", app.id);
        assert!(app.base.starts_with("https://"), "{}", app.id);
        assert!(!app.says.is_empty());
        if app.is_own() {
            assert!(app.hosts.is_empty() && app.sign_in.kind == SignInKind::None);
            continue;
        }
        let own_host = app.settings.iter().any(|one| one.name == "address");
        assert_eq!(app.hosts.is_empty(), own_host, "{}", app.id);
        if app.sign_in.kind == SignInKind::Microsoft {
            assert!(!app.sign_in.scopes.is_empty() && !app.sign_in.allows.is_empty());
        } else {
            assert!(app.sign_in.steps.len() >= 2 && !app.sign_in.key_label.is_empty());
        }
        let settings: Vec<String> = (app.settings.iter())
            .map(|one| format!("settings.{}", one.name))
            .collect();
        let mut ids = BTreeSet::new();
        for deed in &app.actions {
            let place = format!("{} {}", app.id, deed.id);
            assert!(ids.insert(&deed.id), "{place} is there twice");
            assert!(!deed.needs.is_empty() && !deed.help.is_empty(), "{place}");
            // Whoever changes something says what helps after a lost answer.
            assert_eq!(deed.reads, deed.again.is_none(), "{place}");
            assert!(deed.reads || deed.list.is_none(), "{place}");
            check_fields(&place, app, &deed.fields);
            let mut known: Vec<String> = deed.fields.iter().map(|one| one.name.clone()).collect();
            known.extend(settings.clone());
            known.extend(
                [
                    "mark",
                    "today",
                    "now",
                    "file.size",
                    "file.hash",
                    "connection.company",
                ]
                .map(String::from),
            );
            for lines in &deed.fields {
                known.extend(lines.columns.iter().map(|one| format!("line.{}", one.name)));
            }
            for first in &deed.first {
                check_request(&place, &first.request, &known);
                known.push(format!("first.{}", first.name));
            }
            // Messages go their own way (`chats/services.rs`).
            assert_eq!(app.has_messages(), deed.request.path.is_null(), "{place}");
            check_request(&place, &deed.request, &known);
            if let Some(also) = &deed.also {
                let with = app.action(&also.with).unwrap();
                assert!(with.hidden && with.reads && with.list.is_some(), "{place}");
                assert!(with.field("ids").is_some(), "{place}");
            }
            if let Some(Again::Find { request, .. }) = &deed.again {
                check_request(&place, request, &known);
            }
            for name in &deed.one_of {
                assert!(deed.field(name).is_some(), "{place} {name}");
            }
            for name in deed.results.keys() {
                assert!(
                    list.values.iter().any(|one| one.name == *name),
                    "{place} {name}"
                );
            }
            if let Some(file) = &deed.file {
                assert!(deed.reads && deed.field("folder").is_some(), "{place}");
                let link = matches!(file.save, FileFrom::Link | FileFrom::Base64);
                assert_eq!(link, !file.at.all().is_empty(), "{place}");
            }
            if let Some(pages) = deed.pages.as_ref().or(app.pages.as_ref()) {
                assert!(
                    pages.by == PagesBy::Link || !pages.send.is_empty(),
                    "{place}"
                );
            }
        }
        if app.has_messages() {
            check_messages(app);
        }
        let shown = app.actions.iter().filter(|one| !one.hidden).count();
        assert!((2..=8).contains(&shown), "{} has {shown}", app.id);
    }
}

#[test]
fn a_try_with_a_real_account_is_data_of_an_app_or_an_action() {
    let text = include_str!("../../../../../src/lib/business-apps.json");
    let list: catalog::Catalog = serde_json::from_str(text).unwrap();
    for app in &list.apps {
        let own = app.actions.iter().map(|deed| &deed.tested);
        for tested in own.chain([&app.tested]).flatten() {
            let day = chrono::NaiveDate::parse_from_str(&tested.on, "%Y-%m-%d");
            assert!(
                day.is_ok() && !tested.account.trim().is_empty(),
                "{}",
                app.id
            );
        }
    }

    // One made-up entry of each kind does not take the list away.
    let mut raw: Value = serde_json::from_str(text).unwrap();
    let tested = json!({ "on": "2027-02-01", "account": "a free trial" });
    raw["apps"][0]["tested"] = tested.clone();
    raw["apps"][1]["actions"][0]["tested"] = tested;
    let list: catalog::Catalog = serde_json::from_value(raw).unwrap();
    assert!(list.apps[0].tested.is_some() && list.apps[1].tested.is_none());
    assert_eq!(
        list.apps[1].actions[0].tested.as_ref().unwrap().account,
        "a free trial"
    );
}

/// Every service for messages has the same two actions, and one for templates
/// where the service wants them.
fn check_messages(app: &App) {
    let service = crate::chats::Service::of(&app.id).unwrap();
    assert!(app.action("send-message").is_some() && app.action("list-conversations").is_some());
    let templates = app.id.starts_with("whatsapp");
    assert_eq!(
        app.action("send-template").is_some(),
        templates,
        "{}",
        app.id
    );
    let takes_files = app.action("send-message").unwrap().field("file").is_some();
    assert_eq!(takes_files, service.largest_file() > 0, "{}", app.id);
}

fn check_fields(place: &str, app: &App, fields: &[catalog::Field]) {
    for field in fields {
        let place = format!("{place} {}", field.name);
        assert!(
            !field.label.is_empty() && !field.example.is_empty(),
            "{place}"
        );
        // Every example can stand in its field.
        assert_eq!(fields::problem(field, &field.example), None, "{place}");
        if !field.default.is_empty() && field.default != "{today}" {
            assert_eq!(fields::problem(field, &field.default), None, "{place}");
        }
        assert_eq!(
            field.kind == Kind::Choice,
            !field.choices.is_empty(),
            "{place}"
        );
        assert_eq!(
            field.kind == Kind::Lines,
            !field.columns.is_empty(),
            "{place}"
        );
        if let Some(finds) = &field.finds {
            let with = app.action(&finds.with).unwrap();
            assert!(with.reads && with.results.contains_key("id"), "{place}");
            assert!(
                finds.by.is_empty() || with.field(&finds.by).is_some(),
                "{place}"
            );
        }
        check_fields(&place, app, &field.columns);
    }
}

fn check_request(place: &str, request: &catalog::Request, known: &[String]) {
    let mut names = Vec::new();
    names_in(&request.path, &mut names);
    for one in (request.query.values())
        .chain(request.headers.values())
        .chain(&request.body)
    {
        names_in(one, &mut names);
    }
    for one in request.form.iter().flat_map(BTreeMap::values) {
        names_in(one, &mut names);
    }
    for name in names {
        let bare = name.split('|').next().unwrap().to_string();
        assert!(known.contains(&bare), "{place} uses {name}");
    }
}

#[test]
fn nothing_in_the_list_sends_books_or_pays() {
    for app in &catalog().apps {
        for deed in &app.actions {
            let text = serde_json::to_string(&deed.request.path).unwrap();
            for word in [
                "finalize",
                "send",
                "validate",
                "action_post",
                "pay",
                "refund",
                "charge",
            ] {
                assert!(!text.contains(word), "{} {} {text}", app.id, deed.id);
            }
        }
    }
}

// -- Settings of a step ----------------------------------------------------------------------

#[test]
fn a_step_says_what_is_missing() {
    let mut action = AppAction {
        app: "odoo".into(),
        action: "create-invoice-draft".into(),
        ..AppAction::default()
    };
    let texts = |action: &AppAction| {
        let all = problems(action).into_iter();
        all.map(|(hint, text)| format!("{}{text}", if hint { "? " } else { "" }))
            .collect::<Vec<_>>()
    };
    assert_eq!(
        texts(&action),
        [
            "? Choose the connection to Odoo before you run this.",
            "Fill in “Customer”.",
            "Fill in “Lines”."
        ]
    );
    action.account = "Shop".into();
    action.fields = BTreeMap::from([
        ("customer".into(), "{{node.a.output}}".into()),
        ("date".into(), "03/04/2026".into()),
        ("lines".into(), "{{node.b.output}}".into()),
        ("colour".into(), "red".into()),
    ]);
    let found = texts(&action);
    assert_eq!(found.len(), 2, "{found:?}");
    assert!(found[0].contains("no field “colour”"));
    assert!(found[1].starts_with("Invoice date: "));
    assert!(action.changes() && !action.saves());
    assert_eq!(action.title(), "Create a draft invoice in Odoo");
    assert_eq!(action.gives(), ["id", "text"]);

    action.app = "from-the-future".into();
    assert!(texts(&action)[0].contains("update Orchevia first"));
    assert!(action.changes(), "an unknown action counts as changing");
    // Actions that only fill fields are not for steps.
    let hidden = AppAction {
        app: "sage".into(),
        action: "list-taxes".into(),
        ..AppAction::default()
    };
    assert!(hidden.known().is_none());
}

// -- Odoo ----------------------------------------------------------------------------------------

const OLD: &[(&str, &str)] = &[
    ("address", "shop.example.com"),
    ("version", "old"),
    ("database", "shop"),
    ("user", "emma@example.com"),
];

#[tokio::test]
async fn odoo_works_the_same_in_new_and_old_versions() {
    for old in [false, true] {
        let moves = apps::rows(apps::odoo_invoices(450));
        let partners = apps::rows(vec![
            json!({"id": 7, "name": "Bakery Janssens", "email": "info@example.com", "vat": false}),
            json!({"id": 8, "name": "Bakery Janssens and Son", "email": false}),
        ]);
        let stand = apps::odoo(&moves, &partners);
        let settings = if old { OLD } else { &OLD[..1] };
        let one = Some(("1", "My Company"));
        let bench = Bench::with("odoo", stand, "", settings, one, "good-key");
        assert_eq!(bench.door().check().await.unwrap()[0].name, "My Company");
        bench.door().same_company().await.unwrap();

        // More than one page, and the end is known.
        let done = bench
            .run("list-unpaid-invoices", json!({"most": 1000}))
            .await
            .unwrap();
        assert_eq!((done.records.len(), done.more), (450, false));
        let first = &done.records[0];
        assert_eq!(value(first, "customer"), json!("Bakery Janssens"));
        assert_eq!(value(first, "total"), json!("121.00"));
        assert_eq!(value(first, "open"), json!("121.50"));
        assert_eq!(value(first, "reference"), json!(""));
        let done = bench
            .run("list-unpaid-invoices", json!({"overdue": "yes"}))
            .await
            .unwrap();
        assert_eq!((done.records.len(), done.more), (100, true));

        // A name becomes the number of the only customer with exactly this name.
        let invoice = json!({"customer": "bakery janssens", "reference": "PO-1",
            "lines": [{"description": "Bread", "quantity": "2", "price": "9.50"}]});
        let made = bench
            .run("create-invoice-draft", invoice.clone())
            .await
            .unwrap();
        assert_eq!(value(&made.records[0], "id"), json!(550));
        let kept = moves.lock().unwrap().last().unwrap().clone();
        assert_eq!(kept["partner_id"], json!(7));
        assert_eq!(kept["ref"], json!("PO-1"));
        assert_eq!(kept["state"], json!("draft"));
        assert_eq!(
            kept["invoice_line_ids"],
            json!([[0, 0, {"name": "Bread", "quantity": 2, "price_unit": 9.5}]])
        );

        // The answer is lost after the work was done.
        assert_eq!(
            there(bench.look("create-invoice-draft", invoice.clone()).await),
            "550"
        );
        let mut other = invoice.clone();
        other["reference"] = "PO-2".into();
        assert_eq!(
            bench.look("create-invoice-draft", other.clone()).await,
            Seen::NotThere
        );
        if !old {
            let part = "account.move/create";
            bench.stand.trick(part, Trick::DoAndHangUp);
            let lost = bench
                .run("create-invoice-draft", other.clone())
                .await
                .unwrap_err();
            assert_eq!(lost.arrived, crate::web_request::Arrived::Maybe);
            assert_eq!(
                there(bench.look("create-invoice-draft", other).await),
                "551"
            );
        }

        let problem = bench
            .no(
                "create-invoice-draft",
                json!({"customer": "Bakery", "lines": "[{\"description\":\"A\",\"price\":\"1\"}]"}),
            )
            .await;
        assert!(
            problem.contains("no customer with exactly the name “Bakery”"),
            "{problem}"
        );
        assert!(problem.contains("“Bakery Janssens”"), "{problem}");
        let problem = bench
            .no(
                "create-invoice-draft",
                json!({"customer": "7", "lines": "[{\"description\":\"wrong\",\"price\":\"1\"}]"}),
            )
            .await;
        assert_eq!(problem, "Odoo refused this: The line is not valid.");

        let bad = Bench::with(
            "odoo",
            bench.stand.clone(),
            "",
            settings,
            one,
            "bad-key-that-is-long",
        );
        let problem = bad.no("find-customer", json!({"name": "x"})).await;
        assert!(problem.contains("Odoo does not accept"), "{problem}");
        assert!(!problem.contains("bad-key-that-is-long"));
    }
}

#[tokio::test]
async fn a_key_that_now_opens_another_company_changes_nothing() {
    let (moves, partners) = (apps::rows(vec![]), apps::rows(vec![]));
    let stand = apps::odoo(&moves, &partners);
    let bench = Bench::with(
        "odoo",
        stand,
        "",
        &OLD[..1],
        Some(("9", "Old Company")),
        "good-key",
    );
    let problem = bench.door().same_company().await.unwrap_err().message;
    assert!(
        problem.contains("was made for Old Company, but its key now opens My Company"),
        "{problem}"
    );
    // The person looks at it and agrees.
    let saved = check(&bench.db, "odoo", &bench.name()).await.unwrap();
    assert_eq!(saved.connection.company.unwrap().name, "My Company");
    bench.door().same_company().await.unwrap();
}

// -- Pennylane -------------------------------------------------------------------------------------

const PENNYLANE: &str = "/api/external/v2";

#[tokio::test]
async fn each_invoice_of_pennylane_gets_its_own_customer() {
    let mut invoices = apps::pennylane_invoices(130);
    for (at, one) in invoices.iter_mut().enumerate() {
        one["paid"] = json!(false);
        one["customer"]["id"] = json!(at + 1);
    }
    let customers = (1..=130).map(|id| json!({"id": id, "name": format!("Client {id}")}));
    let customers = apps::rows(customers.collect());
    let stand = apps::pennylane(&apps::rows(invoices), &customers);
    let bench = Bench::new("pennylane", stand, PENNYLANE);
    let done = bench.run("list-unpaid-invoices", json!({"most": 500}));
    let done = done.await.unwrap();
    assert_eq!((done.records.len(), done.more), (130, false));
    for (at, record) in done.records.iter().enumerate() {
        assert_eq!(
            value(record, "customer"),
            json!(format!("Client {}", at + 1))
        );
    }
}

#[tokio::test]
async fn pennylane_lists_drafts_files_and_finds_again() {
    let invoices = apps::rows(apps::pennylane_invoices(250));
    let customers = apps::rows(vec![
        json!({"id": 12, "name": "Boulangerie Martin", "emails": ["a@example.com"]}),
    ]);
    let bench = Bench::new(
        "pennylane",
        apps::pennylane(&invoices, &customers),
        PENNYLANE,
    );
    assert_eq!(bench.door().check().await.unwrap()[0].id, "55");

    // Every tenth is paid, and Orchevia leaves those out itself.
    let done = bench
        .run(
            "list-unpaid-invoices",
            json!({"overdue": "yes", "most": 500}),
        )
        .await
        .unwrap();
    assert_eq!((done.records.len(), done.more), (225, false));
    assert_eq!(value(&done.records[0], "open"), json!("120.00"));
    // An invoice has only the number of its customer. The rest is asked once.
    assert_eq!(
        value(&done.records[0], "customer"),
        json!("Boulangerie Martin")
    );
    assert_eq!(value(&done.records[224], "email"), json!("a@example.com"));
    let asked = bench.stand.asked();
    let asked = asked.iter().filter(|one| one.path.ends_with("/customers"));
    assert_eq!(asked.count(), 1);
    // A token that may not read customers still lists the invoices.
    bench.stand.trick(
        "customers",
        Trick::Answer(says(403, json!({"error": "Forbidden", "status": 403}))),
    );
    let done = bench.run("list-unpaid-invoices", json!({})).await.unwrap();
    assert_eq!((done.records.len(), done.more), (100, true));
    assert_eq!(value(&done.records[0], "customer"), json!(""));
    assert_eq!(
        note_of(bench.app, &done),
        "Pennylane did not give the names of the customers. Allow the token to read customers too.\nPennylane has more. These are the first 100."
    );

    // The app asks for a pause, and once it does not say how long.
    bench.stand.trick("customers", Trick::Answer(busy("1")));
    bench.stand.trick("customers", Trick::Answer(busy("")));
    let done = bench
        .run("find-customer", json!({"name": "Boul"}))
        .await
        .unwrap();
    assert_eq!(value(&done.records[0], "email"), json!("a@example.com"));
    // A pause that is too long ends the step with a plain sentence.
    bench.stand.trick("customers", Trick::Answer(busy("600")));
    let problem = bench.no("find-customer", json!({"name": "Boul"})).await;
    assert!(problem.contains("too many requests right now"), "{problem}");
    // Reading is repeated after an error of the app.
    bench.stand.trick("customers", Trick::HangUp);
    bench
        .stand
        .trick("customers", Trick::Answer(says(502, json!({}))));
    assert_eq!(
        bench
            .run("find-customer", json!({"name": "Boul"}))
            .await
            .unwrap()
            .records
            .len(),
        1
    );

    let invoice = json!({"customer": "Boulangerie Martin", "date": "2026-12-24", "due": "2027-01-23",
        "lines": [{"description": "Pain", "quantity": 2, "price": "90", "vat": "20 %"}]});
    bench.stand.trick(
        "POST /api/external/v2/customer_invoices",
        Trick::DoAndHangUp,
    );
    let lost = bench
        .run("create-invoice-draft", invoice.clone())
        .await
        .unwrap_err();
    assert_eq!(lost.arrived, crate::web_request::Arrived::Maybe);
    assert_eq!(
        there(bench.look("create-invoice-draft", invoice.clone()).await),
        "1150"
    );
    let kept = invoices.lock().unwrap().last().unwrap().clone();
    assert_eq!(kept["external_reference"], json!("ORC-0123456789"));
    assert_eq!(
        kept["invoice_lines"][0],
        json!({"label": "Pain", "quantity": 2,
        "raw_currency_unit_price": "90", "unit": "piece", "vat_rate": "FR_200"})
    );

    let done = bench
        .run("get-invoice-file", json!({"invoice": "7"}))
        .await
        .unwrap();
    let file = done.file.unwrap();
    assert_eq!(file.name, "7.pdf");
    assert_eq!(file.bytes, b"%PDF-1.7 invoice\0");
    let problem = bench
        .no("get-invoice-file", json!({"invoice": "1150"}))
        .await;
    assert!(
        problem.contains("has no file for this invoice yet"),
        "{problem}"
    );
    let problem = bench
        .no("get-invoice-file", json!({"invoice": "9999"}))
        .await;
    assert_eq!(
        problem,
        "Pennylane did not find this. Pennylane says: Not found"
    );

    // A key that may only read says so, and where to change it.
    let reader = Bench::with(
        "pennylane",
        bench.stand.clone(),
        PENNYLANE,
        &[],
        None,
        "read-only",
    );
    let trouble = reader
        .run("create-invoice-draft", invoice)
        .await
        .unwrap_err();
    assert_eq!(trouble.arrived, crate::web_request::Arrived::No);
    let problem = trouble.message;
    assert!(problem.contains("is not allowed to do this: create a draft invoice. The token may read and write customer invoices."), "{problem}");
    assert!(
        problem.contains("In Pennylane: Open Management"),
        "{problem}"
    );
    assert!(problem.contains("Missing scope"), "{problem}");
}

// -- Billit --------------------------------------------------------------------------------------------

#[tokio::test]
async fn billit_needs_a_company_and_never_makes_an_invoice_twice() {
    let orders = apps::rows(stand_in::many(260, |n| {
        json!({"OrderID": n, "OrderNumber": format!("2026-{n}"), "CounterParty": {"DisplayName": "Bakery", "PartyID": 77},
            "OrderDate": "2026-12-01T00:00:00", "ExpiryDate": "2026-12-31T00:00:00", "TotalIncl": 121.0, "ToPay": 121.0,
            "Currency": "EUR", "OrderStatus": "ToPay"})
    }));
    let stand = apps::billit(&orders);
    let bench = Bench::new("billit", stand.clone(), "");
    // Two companies, so nobody guesses.
    let problem = Door::open(&bench.db, bench.app, &bench.name())
        .err()
        .unwrap();
    assert!(problem.contains("Choose the company"), "{problem}");
    let saved = check(&bench.db, "billit", &bench.name()).await.unwrap();
    assert_eq!(saved.companies.len(), 2);
    let chosen = choose_company(&bench.db, "billit", &bench.name(), "20")
        .await
        .unwrap();
    assert_eq!(chosen.company.unwrap().name, "Second BV");

    let done = bench
        .run("list-unpaid-invoices", json!({"most": 1000}))
        .await
        .unwrap();
    assert_eq!((done.records.len(), done.more), (260, false));
    assert_eq!(value(&done.records[0], "date"), json!("2026-12-01"));

    let invoice = json!({"customer": "Bakery Janssens", "number": "2026-0042", "due": "2027-01-23",
        "lines": [{"description": "Bread", "price": "90", "vat": "21%"}]});
    bench.stand.trick("POST /v1/orders", Trick::DoAndHangUp);
    assert!(bench.run("create-invoice", invoice.clone()).await.is_err());
    // The same key again: Billit answers with the invoice that is there.
    let done = bench.run("create-invoice", invoice).await.unwrap();
    assert_eq!(value(&done.records[0], "id"), json!(760));
    assert_eq!(orders.lock().unwrap().len(), 261);
    assert_eq!(orders.lock().unwrap()[260]["CustomerID"], json!(77));

    let file = bench
        .run("get-invoice-file", json!({"invoice": "5"}))
        .await
        .unwrap()
        .file
        .unwrap();
    assert_eq!(
        (file.name.as_str(), file.bytes.as_slice()),
        ("2026-5.pdf", &b"%PDF-1.7\0"[..])
    );
    let problem = bench.no("get-invoice-file", json!({"invoice": "6"})).await;
    assert_eq!(problem, "Billit has no PDF for this invoice.");

    let wrong = Bench::with(
        "billit",
        stand,
        "",
        &[],
        Some(("10", "First BV")),
        "good-key",
    );
    let problem = wrong.no("list-unpaid-invoices", json!({})).await;
    assert!(
        problem.contains("not allowed") && problem.contains("Choose a company."),
        "{problem}"
    );
}

// -- Lexware, sevdesk, Moneybird, Holded ------------------------------------------------------------------

#[tokio::test]
async fn lexware_reads_pages_makes_drafts_and_never_finishes_one() {
    let invoices = apps::rows(vec![]);
    let bench = Bench::new(
        "lexware",
        apps::lexware(apps::lexware_vouchers(620), &invoices),
        "",
    );
    let done = bench
        .run("list-unpaid-invoices", json!({"most": 1000}))
        .await
        .unwrap();
    assert_eq!((done.records.len(), done.more), (620, false));
    assert_eq!(value(&done.records[0], "due"), json!("2026-12-15"));
    assert_eq!(value(&done.records[0], "total"), json!("119.90"));
    let done = bench
        .run("list-unpaid-invoices", json!({"overdue": "yes", "most": 5}))
        .await
        .unwrap();
    assert_eq!((done.records.len(), done.more), (5, true));
    assert_eq!(value(&done.records[0], "state"), json!("overdue"));

    let invoice = json!({"customer": "Bäckerei Sonne", "date": "2026-12-24",
        "lines": [{"description": "Beratung", "price": "90", "vat": "19"}]});
    let done = bench
        .run("create-invoice-draft", invoice.clone())
        .await
        .unwrap();
    assert!(value(&done.records[0], "id")
        .as_str()
        .unwrap()
        .starts_with("e9066f04"));
    let kept = invoices.lock().unwrap()[0].clone();
    assert!(kept["voucherDate"]
        .as_str()
        .unwrap()
        .starts_with("2026-12-24T00:00:00.000"));
    assert_eq!(
        kept["lineItems"][0]["unitPrice"],
        json!({"currency": "EUR", "netAmount": 90, "taxRatePercentage": 19})
    );
    // Lexware offers no way to find it again, so a person has to look.
    assert_eq!(
        bench.look("create-invoice-draft", invoice).await,
        Seen::Unsure(String::new())
    );

    let wrong = json!({"customer": "Bäckerei Sonne", "lines": [{"description": "A", "price": "1", "vat": "3"}]});
    let problem = bench.no("create-invoice-draft", wrong).await;
    assert_eq!(problem, "Lexware Office refused this: Validation failed.");
    let done = bench
        .run(
            "add-customer",
            json!({"name": "Muster GmbH", "city": "Köln"}),
        )
        .await
        .unwrap();
    assert_eq!(done.records.len(), 1);
    let id = "e9066f04-8cc7-4616-93f8-ac9ecc8479c8";
    let file = bench
        .run("get-invoice-file", json!({"invoice": id}))
        .await
        .unwrap()
        .file
        .unwrap();
    assert_eq!(file.name, format!("{id}.pdf"));
}

#[tokio::test]
async fn sevdesk_lists_and_adds() {
    let contacts = apps::rows(stand_in::many(
        450,
        |n| json!({"id": n.to_string(), "name": if n == 440 { "Muster GmbH".into() } else { format!("Firma {n}") }, "customerNumber": n.to_string()}),
    ));
    let bench = Bench::new(
        "sevdesk",
        apps::sevdesk(&contacts, apps::sevdesk_invoices(3)),
        "/api/v1",
    );
    assert!(bench.door().check().await.unwrap().is_empty());
    // sevdesk cannot search for a name, so all pages are read.
    let done = bench
        .run("list-contacts", json!({"name": "muster"}))
        .await
        .unwrap();
    assert_eq!((done.records.len(), done.more), (1, false));
    assert_eq!(value(&done.records[0], "id"), json!("440"));
    let done = bench
        .run("add-customer", json!({"name": "Neue GmbH"}))
        .await
        .unwrap();
    assert_eq!(value(&done.records[0], "id"), json!("451"));
    let done = bench.run("list-unpaid-invoices", json!({})).await.unwrap();
    assert_eq!(value(&done.records[0], "total"), json!("119.00"));
    assert_eq!(value(&done.records[0], "customer"), json!("Muster GmbH"));
    // The day of the invoice and the days to pay. Without them nobody guesses.
    assert_eq!(value(&done.records[0], "due"), json!("2026-12-15"));
    assert_eq!(value(&done.records[1], "due"), json!(""));
    let file = bench
        .run("get-invoice-file", json!({"invoice": "1"}))
        .await
        .unwrap()
        .file
        .unwrap();
    assert_eq!(file.name, "RE-1.pdf");
}

#[tokio::test]
async fn moneybird_keeps_companies_apart_and_makes_a_draft_once() {
    let invoices = apps::rows(stand_in::many(3, |n| {
        json!({"id": n.to_string(), "invoice_id": format!("2026-{n}"), "contact": {"id": "9001", "company_name": "Bakkerij De Molen"},
            "due_date": if n == 1 { "2020-01-01" } else { "2999-01-01" }, "total_unpaid": "12.1", "state": "open"})
    }));
    let stand = apps::moneybird(&invoices);
    let shop = Some(("123", "Winkel"));
    let bench = Bench::with("moneybird", stand.clone(), "/api/v2", &[], shop, "good-key");
    let done = bench
        .run("list-unpaid-invoices", json!({"overdue": "yes"}))
        .await
        .unwrap();
    assert_eq!(done.records.len(), 1);
    assert_eq!(value(&done.records[0], "open"), json!("12.10"));

    let invoice = json!({"customer": "Bakkerij De Molen",
        "lines": [{"description": "Brood", "quantity": "2", "price": "90", "vat": "21"}, {"description": "Taart", "price": "9", "vat": "9% btw"}]});
    bench
        .stand
        .trick("POST /api/v2/123/sales_invoices", Trick::DoAndHangUp);
    assert!(bench
        .run("create-invoice-draft", invoice.clone())
        .await
        .is_err());
    let done = bench.run("create-invoice-draft", invoice).await.unwrap();
    assert_eq!(done.note, "");
    assert_eq!(value(&done.records[0], "state"), json!("draft"));
    assert_eq!(invoices.lock().unwrap().len(), 4);
    let kept = invoices.lock().unwrap()[3].clone();
    assert_eq!(
        kept["details_attributes"],
        json!([
        {"description": "Brood", "amount": "2", "price": 90, "tax_rate_id": "397000000000000021"},
        {"description": "Taart", "amount": "1", "price": 9, "tax_rate_id": "397000000000000009"}])
    );

    let problem = bench
        .no(
            "create-invoice-draft",
            json!({"customer": "9001", "lines": [{"description": "x", "price": "1", "vat": "19"}]}),
        )
        .await;
    assert!(
        problem.contains("no VAT rate with exactly the name “19”"),
        "{problem}"
    );
    let file = bench
        .run("get-invoice-file", json!({"invoice": "5"}))
        .await
        .unwrap()
        .file
        .unwrap();
    assert_eq!((file.name.as_str(), file.bytes.len()), ("5.pdf", 19));

    let other = Bench::with(
        "moneybird",
        stand,
        "/api/v2",
        &[],
        Some(("456", "Holding")),
        "good-key",
    );
    let problem = other.no("list-unpaid-invoices", json!({})).await;
    assert!(problem.contains("did not find this"), "{problem}");
}

#[tokio::test]
async fn holded_lists_searches_and_says_why_not() {
    let bench = Bench::new(
        "holded",
        apps::holded(apps::holded_invoices(130)),
        "/api/v2",
    );
    let done = bench.run("list-unpaid-invoices", json!({})).await.unwrap();
    assert_eq!((done.records.len(), done.more), (100, true));
    assert_eq!(value(&done.records[0], "currency"), json!("EUR"));
    assert_eq!(value(&done.records[0], "total"), json!("121.00"));
    let done = bench
        .run("find-contact", json!({"name": "Pana"}))
        .await
        .unwrap();
    assert_eq!(value(&done.records[0], "vat"), json!("ESB12345678"));
    let done = bench
        .run("add-customer", json!({"name": "Sol"}))
        .await
        .unwrap();
    assert_eq!(value(&done.records[0], "id"), json!("c2"));
    let problem = bench
        .no("add-customer", json!({"name": "Sol", "vat": "wrong"}))
        .await;
    assert_eq!(problem, "Holded refused this: vat_number is not valid");
}

// -- Sage -----------------------------------------------------------------------------------------------

/// The person signs in at the made-up Sage and the browser comes back.
async fn come_back(link: &str, code: &str) -> u16 {
    let url = reqwest::Url::parse(link).unwrap();
    let query: std::collections::HashMap<_, _> = url.query_pairs().into_owned().collect();
    assert_eq!(query["code_challenge_method"], "S256");
    let back = format!(
        "{}?code={code}&country=gb&state={}",
        query["redirect_uri"], query["state"]
    );
    reqwest::get(back).await.unwrap().status().as_u16()
}

/// Sign in to the made-up Sage under this name.
pub(crate) async fn sign_in_to_sage(
    db: &std::sync::Arc<SqliteDb>,
    name: &str,
    code: &str,
) -> Result<Option<Saved>, String> {
    let new = NewConnection {
        app: "sage".into(),
        name: name.into(),
        settings: BTreeMap::from([("client".into(), "client-1".into())]),
        key: None,
        second: None,
    };
    let (connection, secret) = connections::prepare(db, app("sage").unwrap(), &new).unwrap();
    // A free port, so that tests do not wait for each other.
    let port = std::net::TcpListener::bind("127.0.0.1:0")
        .unwrap()
        .local_addr()
        .unwrap()
        .port();
    // Only one sign-in goes on at a time.
    static ONE: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());
    let _one = ONE.lock().await;
    let link = sage::start(db, connection, secret, port).await.unwrap();
    let (_, done) = tokio::join!(come_back(&link, code), sage::finish());
    done
}

#[tokio::test]
async fn sage_is_signed_in_to_and_renewed() {
    let invoices = apps::rows(vec![]);
    let bench = Bench::with(
        "sage",
        apps::sage(&invoices),
        "",
        &[("client", "client-1")],
        None,
        "good-key",
    );
    let name = bench.name();
    let sign_in = async |code: &'static str| sign_in_to_sage(&bench.db, &name, code).await;
    let problem = sign_in("wrong").await.unwrap_err();
    assert!(problem.contains("sign in again"), "{problem}");
    let saved = sign_in("code-1").await.unwrap().unwrap();
    assert_eq!(saved.companies.len(), 2);
    choose_company(&bench.db, "sage", &bench.name(), "b1")
        .await
        .unwrap();

    let invoice = json!({"customer": "Baker and Sons", "account": "4000",
        "lines": [{"description": "Bread", "price": "90", "vat": "20"}]});
    // The access ended in the meantime, and Sage says so once.
    bench.stand.trick(
        "GET /contacts",
        Trick::Answer(says(401, json!({"error": "invalid_token"}))),
    );
    let done = bench
        .run("create-invoice-draft", invoice.clone())
        .await
        .unwrap();
    assert_eq!(done.note, "");
    let kept = invoices.lock().unwrap()[0].clone();
    assert_eq!(kept["reference"], json!("ORC-0123456789"));
    assert_eq!(
        kept["invoice_lines"][0]["tax_rate_id"],
        json!("GB_STANDARD")
    );
    assert_eq!(
        kept["invoice_lines"][0]["ledger_account_id"],
        json!(format!("{:032x}", 40))
    );
    assert_eq!(
        there(bench.look("create-invoice-draft", invoice.clone()).await),
        format!("{:032x}", 100)
    );
    // What Sage does not find can still come up in its search later.
    let mut other = invoice.clone();
    other["reference"] = "PO-9".into();
    assert_eq!(
        bench.look("create-invoice-draft", other).await,
        Seen::Unsure(String::new())
    );
    let mut wrong = invoice;
    wrong["lines"][0]["description"] = "wrong".into();
    assert_eq!(
        bench.no("create-invoice-draft", wrong).await,
        "Sage Accounting refused this: The description is not right."
    );

    remove(&bench.db, "sage", &bench.name()).await.unwrap();
    assert!(list(&bench.db).unwrap().is_empty());
}

// -- Shops and customers -------------------------------------------------------------------------------------

#[tokio::test]
async fn woocommerce_lists_orders_and_changes_a_status() {
    let orders = apps::rows(apps::woo_orders(205));
    let settings = [("address", "shop.example.com"), ("user", "ck_1")];
    let bench = Bench::with(
        "woocommerce",
        apps::woocommerce(&orders),
        "/wp-json/wc/v3",
        &settings,
        None,
        "good-key",
    );
    let done = bench
        .run("list-orders", json!({"since": "2026-12-20", "most": 205}))
        .await
        .unwrap();
    assert_eq!((done.records.len(), done.more), (205, false));
    assert_eq!(value(&done.records[0], "date"), json!("2026-12-22"));
    assert!(bench.stand.asked()[0]
        .q("after")
        .starts_with("2026-12-20T00:00:00"));
    let done = bench
        .run(
            "set-order-status",
            json!({"order": "701", "status": "Done"}),
        )
        .await
        .unwrap();
    assert_eq!(value(&done.records[0], "state"), json!("completed"));
    let problem = bench
        .no("set-order-status", json!({"order": "1", "status": "Done"}))
        .await;
    assert!(
        problem.contains("did not find this. WooCommerce says: Invalid ID."),
        "{problem}"
    );
    let done = bench
        .run(
            "add-order-note",
            json!({"order": "701", "text": "Sent.\nToday."}),
        )
        .await
        .unwrap();
    assert_eq!(value(&done.records[0], "id"), json!(281));
}

#[tokio::test]
async fn stripe_reads_invoices_and_adds_a_customer_once() {
    let customers = apps::rows(vec![]);
    let bench = Bench::new("stripe", apps::stripe(&customers), "");
    let done = bench
        .run("list-invoices", json!({"status": "Open", "most": 1000}))
        .await
        .unwrap();
    assert_eq!((done.records.len(), done.more), (150, false));
    assert_eq!(value(&done.records[0], "total"), json!("121.05"));
    // Nobody guesses where the decimals of a yen are.
    assert_eq!(value(&done.records[1], "total"), json!(""));
    let new = json!({"name": "Emma", "email": "emma+1@example.com"});
    bench.stand.trick("POST", Trick::DoAndHangUp);
    assert!(bench.run("add-customer", new.clone()).await.is_err());
    bench.run("add-customer", new).await.unwrap();
    assert_eq!(customers.lock().unwrap().len(), 1);
    let done = bench
        .run("find-customer", json!({"email": "emma+1@example.com"}))
        .await
        .unwrap();
    assert_eq!(value(&done.records[0], "id"), json!("cus_1"));
    let bad = Bench::with(
        "stripe",
        bench.stand.clone(),
        "",
        &[],
        None,
        "rk_bad_0123456789",
    );
    let problem = bad.no("list-invoices", json!({})).await;
    assert!(
        problem.contains("does not accept the key") && !problem.contains("0123456789"),
        "{problem}"
    );
}

#[tokio::test]
async fn hubspot_searches_and_finds_a_contact_again() {
    let contacts = apps::rows(vec![]);
    let bench = Bench::new("hubspot", apps::hubspot(&contacts), "");
    let new = json!({"email": "Emma@example.com", "lastName": "Janssens"});
    bench
        .stand
        .trick("POST /crm/objects/2026-09/contacts", Trick::DoAndHangUp);
    let lost = bench.run("add-contact", new.clone()).await.unwrap_err();
    assert_eq!(lost.arrived, crate::web_request::Arrived::Maybe);
    assert_eq!(there(bench.look("add-contact", new.clone()).await), "1");
    assert_eq!(
        bench
            .look("add-contact", json!({"email": "new@example.com"}))
            .await,
        Seen::Unsure(String::new())
    );
    let problem = bench.no("add-contact", new).await;
    assert_eq!(
        problem,
        "HubSpot refused this: Contact already exists. Existing ID: 1"
    );
    contacts.lock().unwrap().extend(stand_in::many(
        230,
        |n| json!({"id": (n + 10).to_string(), "properties": {"dealname": format!("Deal {n}")}}),
    ));
    // Searching is a POST that changes nothing, so it is repeated.
    bench.stand.trick("deals/search", Trick::HangUp);
    let done = bench
        .run("list-deals", json!({"most": 1000}))
        .await
        .unwrap();
    assert_eq!((done.records.len(), done.more), (231, false));
    let done = bench
        .run("add-note", json!({"contact": "1", "text": "a < b\nc"}))
        .await
        .unwrap();
    assert_eq!(value(&done.records[0], "id"), json!("88"));
    let note = bench.stand.asked().last().unwrap().json();
    assert_eq!(note["properties"]["hs_note_body"], json!("a &lt; b<br>c"));
}

#[tokio::test]
async fn task_apps_only_read_and_follow_opaque_cursors() {
    for id in ["asana", "todoist"] {
        let bench = Bench::new(id, apps::task_lists(), "");
        for action in &bench.app.actions {
            assert!(
                action.reads && matches!(action.request.method, crate::web_request::Method::Get)
            );
            assert!(action.first.is_empty() && action.also.is_none());
        }
        let asana = id == "asana";
        let project = if asana {
            let spaces = bench.run("list-workspaces", json!({})).await.unwrap();
            assert_eq!(value(&spaces.records[0], "id"), "1001");
            json!({"workspace":"1001"})
        } else {
            assert!(bench
                .run("list-tasks", json!({}))
                .await
                .unwrap()
                .records
                .is_empty());
            json!({})
        };
        let projects = bench.run("list-projects", project).await.unwrap();
        let fields = json!({"project":value(&projects.records[0], "id")});
        let sections = bench.run("list-sections", fields.clone()).await.unwrap();
        assert_eq!((sections.records.len(), sections.more), (2, false));
        assert_eq!(value(&sections.records[0], "name"), "Packing");
        assert_eq!(value(&sections.records[1], "name"), "Shipping");
        let section = value(&sections.records[0], "id");
        let section_tasks = bench
            .run("list-section-tasks", json!({"section":section}))
            .await
            .unwrap();
        assert_eq!(
            (section_tasks.records.len(), section_tasks.more),
            (2, false)
        );
        assert_eq!(value(&section_tasks.records[0], "title"), "Pack");
        assert_eq!(value(&section_tasks.records[1], "title"), "Ship");
        if asana {
            assert_eq!(value(&section_tasks.records[0], "state"), "open");
            assert_eq!(value(&section_tasks.records[1], "state"), "completed");
        }
        for id in ["list-sections", "list-section-tasks"] {
            assert!(fields::read(bench.deed(id), &Default::default()).is_err());
        }
        let tasks = bench.run("list-tasks", fields.clone()).await.unwrap();
        assert_eq!((tasks.records.len(), tasks.more), (2, false));
        let (a, b) = (&tasks.records[0], &tasks.records[1]);
        assert_eq!(value(a, "due"), "2026-12-31");
        assert_eq!(value(b, "due"), "2027-01-02");
        assert_eq!(value(b, "dueAt"), "2027-01-03T01:00:00Z");
        if asana {
            assert_eq!(value(a, "person"), "Emma");
            assert_eq!(value(a, "state"), "open");
            assert_eq!(value(b, "state"), "completed");
        } else {
            assert_eq!(value(a, "title"), "Ship");
            assert_eq!(value(a, "importance"), "P1");
            assert_eq!(value(b, "importance"), "P4");
        }
        let mut limited = fields.clone();
        limited["most"] = json!(1);
        assert!(bench.run("list-tasks", limited).await.unwrap().more);
        bench.stand.trick("tasks", Trick::Answer(busy("600")));
        assert!(bench
            .no("list-tasks", fields.clone())
            .await
            .contains("too many requests"));
        let bad = Bench::with(id, bench.stand.clone(), "", &[], None, "other-key");
        let error = bad.no("list-tasks", fields).await;
        assert!(!error.contains("other-key"));
    }
}

#[tokio::test]
async fn pipedrive_lists_adds_and_moves() {
    let settings = [("address", "my-company.pipedrive.com")];
    let bench = Bench::with(
        "pipedrive",
        apps::pipedrive(),
        "",
        &settings,
        None,
        "good-key",
    );
    let done = bench.run("list-deals", json!({"most": 500})).await.unwrap();
    assert_eq!((done.records.len(), done.more), (120, false));
    let done = bench
        .run("find-person", json!({"name": "Emma"}))
        .await
        .unwrap();
    assert_eq!(value(&done.records[0], "id"), json!(87));
    assert_eq!(value(&done.records[0], "email"), json!("emma@example.com"));
    let done = bench
        .run(
            "add-deal",
            json!({"title": "Website", "amount": "1500", "currency": "€"}),
        )
        .await
        .unwrap();
    assert_eq!(value(&done.records[0], "id"), json!(512));
    let problem = bench.no("add-deal", json!({"title": "wrong"})).await;
    assert_eq!(problem, "Pipedrive refused this: Validation failed");
    let done = bench
        .run("move-deal", json!({"deal": "512", "status": "Won"}))
        .await
        .unwrap();
    assert_eq!(value(&done.records[0], "state"), json!("won"));
}

// -- Microsoft ---------------------------------------------------------------------------------------------

fn microsoft(app_id: &str, office: &Arc<Mutex<apps::Office>>, more: &[&str]) -> (Bench, String) {
    let stand = apps::office(office);
    let bench = Bench {
        db: Arc::new(SqliteDb::open_in_memory().unwrap()),
        app: app(app_id).unwrap(),
        stand,
    };
    let address = bench.name();
    crate::outlook::tests::connect_for_apps(&bench.db, bench.stand.port, &address, more);
    (bench, address)
}

/// The AI that drafts learns the ids of the apps, and nothing else about them.
#[test]
fn an_account_of_microsoft_counts_only_for_the_apps_that_it_allows() {
    let office = Arc::new(Mutex::new(apps::Office::default()));
    let (bench, _) = microsoft("excel", &office, &["Files.ReadWrite"]);
    assert_eq!(connected_apps(&bench.db), ["excel", "onedrive"]);
    connect(&bench.db, "stripe", "Our shop", "x", &[], None, "good-key");
    assert_eq!(connected_apps(&bench.db), ["excel", "onedrive", "stripe"]);
}

#[tokio::test]
async fn excel_rows_follow_the_columns() {
    let office = Arc::new(Mutex::new(apps::Office::default()));
    office.lock().unwrap().rows = stand_in::many(450, |n| json!([format!("Customer {n}"), n]));
    let (bench, _) = microsoft("excel", &office, &["Files.ReadWrite"]);
    let table = |more: Value| {
        let mut all = json!({"file": "Documents/Orders.xlsx", "table": "Table1"});
        all.as_object_mut()
            .unwrap()
            .extend(more.as_object().unwrap().clone());
        all
    };
    let done = bench
        .run("read-rows", table(json!({"most": 1000})))
        .await
        .unwrap();
    assert_eq!((done.records.len(), done.more), (450, false));
    assert_eq!(
        done.records[0],
        [
            ("Customer".to_string(), json!("Customer 1")),
            ("Amount".into(), json!(1))
        ]
    );
    // The pass ended in the meantime, so it is renewed once.
    bench.stand.trick(
        "/rows",
        Trick::Answer(says(
            401,
            json!({"error": {"code": "x", "message": "expired"}}),
        )),
    );
    bench
        .run(
            "add-row",
            table(json!({"values": "{\"amount\": \"12.50\", \"Customer\": \"=1+1\"}"})),
        )
        .await
        .unwrap();
    assert_eq!(
        office.lock().unwrap().rows.last().unwrap(),
        &json!(["'=1+1", 12.5])
    );
    let problem = bench
        .no("add-row", table(json!({"values": "{\"Price\": \"1\"}"})))
        .await;
    assert!(
        problem.contains("no column “Price”. Its columns are: Customer, Amount"),
        "{problem}"
    );
}

#[tokio::test]
async fn files_go_to_onedrive_and_sharepoint_and_come_back() {
    for (app_id, site) in [
        ("onedrive", None),
        (
            "sharepoint",
            Some("https://contoso.sharepoint.com/sites/finance"),
        ),
    ] {
        let office = Arc::new(Mutex::new(apps::Office::default()));
        for n in 1..=5 {
            let name = format!("Invoices/{n} a.pdf");
            office
                .lock()
                .unwrap()
                .files
                .insert(name, b"%PDF\0".to_vec());
        }
        let scopes: Vec<&str> = app(app_id)
            .unwrap()
            .sign_in
            .scopes
            .iter()
            .map(String::as_str)
            .collect();
        let (bench, address) = microsoft(app_id, &office, &scopes);
        let with = |mut fields: Value| {
            if let Some(site) = site {
                fields["site"] = site.into();
            }
            fields
        };
        let done = bench
            .run("list-files", with(json!({"folder": "Invoices"})))
            .await
            .unwrap();
        assert_eq!((done.records.len(), done.more), (5, false), "{app_id}");
        let file = bench
            .run("get-file", with(json!({"file": "Invoices/1 a.pdf"})))
            .await
            .unwrap()
            .file
            .unwrap();
        assert_eq!(
            (file.name.as_str(), file.bytes.as_slice()),
            ("1 a.pdf", &b"%PDF\0"[..])
        );

        let save = with(
            json!({"file": "/tmp/new.pdf", "folder": "Invoices", "name": format!("{app_id}.pdf")}),
        );
        let mut given = bench.given("save-file", save.clone());
        given.scope.set("file.size", 3.into());
        let hash = quick_xor_hash(b"new");
        given.scope.set("file.hash", hash.into());
        let door = bench.door();
        let deed = bench.deed("save-file");
        bench.stand.trick("PUT", Trick::DoAndHangUp);
        assert!(door.run(deed, &given, Some(b"new")).await.is_err());
        let seen = door
            .find_again(deed, &given.scope, chrono::Utc::now())
            .await
            .unwrap();
        assert!(there(seen).ends_with(&format!("{app_id}.pdf")));
        // The usual choice never replaces a file.
        let problem = door
            .run(deed, &given, Some(b"other"))
            .await
            .unwrap_err()
            .message;
        assert!(problem.contains("already exists"), "{problem}");
        given.scope.set("name", "else.pdf".into());
        let seen = door
            .find_again(deed, &given.scope, chrono::Utc::now())
            .await
            .unwrap();
        assert_eq!(seen, Seen::NotThere);

        // Without the permission, the step says where to give it.
        let (closed, _) = microsoft(app_id, &office, &[]);
        let problem = missing(&closed.db, closed.app, &closed.name(), true).unwrap();
        assert!(problem.contains("Sign in to allow it"), "{problem}");
        assert!(missing(&bench.db, bench.app, &address, true).is_none());
    }
}

#[test]
fn a_hash_of_microsoft_is_known() {
    // Known values of its own algorithm.
    assert_eq!(apps::quick_xor_hash(b""), "AAAAAAAAAAAAAAAAAAAAAAAAAAA=");
    assert_eq!(apps::quick_xor_hash(b"J"), "SgAAAAAAAAAAAAAAAQAAAAAAAAA=");
    assert_eq!(
        apps::quick_xor_hash(&[0xb5, 0xb4]),
        "taAFAAAAAAAAAAAAAgAAAAAAAAA="
    );
    let long: Vec<u8> = (0..1000u32).map(|n| (n * n % 251) as u8).collect();
    for length in [0, 1, 2, 19, 20, 21, 160, 999, 1000] {
        let bytes = &long[..length];
        assert_eq!(
            quick_xor_hash(bytes),
            apps::quick_xor_hash(bytes),
            "{length}"
        );
    }
}

/// A file with the same name and length is not yet the one that was sent.
#[tokio::test]
async fn a_file_is_only_there_with_its_own_content() {
    for (app_id, site) in [
        ("onedrive", None),
        (
            "sharepoint",
            Some("https://contoso.sharepoint.com/sites/finance"),
        ),
    ] {
        let office = Arc::new(Mutex::new(apps::Office::default()));
        let scopes = &app(app_id).unwrap().sign_in.scopes;
        let scopes: Vec<&str> = scopes.iter().map(String::as_str).collect();
        let (bench, _) = microsoft(app_id, &office, &scopes);
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("new.pdf");
        std::fs::write(&path, b"%PDF new").unwrap();
        let mut fields =
            json!({"file": path, "folder": "Invoices", "name": "a.pdf", "there": "replace"});
        if let Some(site) = site {
            fields["site"] = site.into();
        }
        let mut given = bench.given("save-file", fields);
        given.scope.set("file.size", 8.into());
        given
            .scope
            .set("file.hash", apps::quick_xor_hash(b"%PDF new").into());
        let (door, deed) = (bench.door(), bench.deed("save-file"));
        let long_ago = "2026-12-01T08:00:00Z";
        for (content, changed, no_hashes, expected) in [
            // Somebody saved it a moment ago, perhaps over the new one.
            (b"%PDF old", "", false, "unsure"),
            // It is from before, so the new one never came.
            (b"%PDF old", long_ago, false, "not there"),
            (b"%PDF new", "", false, "there"),
            (b"%PDF new", long_ago, false, "there"),
            (b"%PDF new", "", true, "unsure"),
        ] {
            {
                let mut office = office.lock().unwrap();
                office
                    .files
                    .insert("Invoices/a.pdf".into(), content.to_vec());
                office.changed = changed.into();
                office.no_hashes = no_hashes;
            }
            let seen = door.find_again(deed, &given.scope, chrono::Utc::now());
            let seen = match seen.await.unwrap() {
                Seen::There { .. } => "there",
                Seen::NotThere => "not there",
                Seen::Unsure(_) => "unsure",
            };
            assert_eq!(
                seen,
                expected,
                "{app_id} {changed} {no_hashes} {}",
                String::from_utf8_lossy(content)
            );
        }
    }
}

/// A search that did not see everything never says that nothing is there.
#[tokio::test]
async fn a_search_that_is_not_complete_says_so() {
    let office = Arc::new(Mutex::new(apps::Office::default()));
    let (bench, _) = microsoft("todo", &office, &["Tasks.ReadWrite"]);
    let task = json!({"list": "Shop", "title": "Buy flour"});
    let fill = |count: usize| {
        let mut office = office.lock().unwrap();
        office.tasks = (0..count)
            .map(|n| {
                json!({"id": format!("old-{n}"), "title": format!("Old {n}"),
                "createdDateTime": "2026-12-01T08:00:00Z"})
            })
            .collect();
    };
    fill(200);
    bench.run("add-task", task.clone()).await.unwrap();
    assert_eq!(
        there(bench.look("add-task", task.clone()).await),
        "task-200"
    );
    fill(1200);
    bench.run("add-task", task.clone()).await.unwrap();
    let seen = bench.look("add-task", task.clone()).await;
    assert!(matches!(seen, Seen::Unsure(_)), "{seen:?}");
    fill(3);
    assert_eq!(bench.look("add-task", task.clone()).await, Seen::NotThere);
    // An answer without its list says nothing.
    let tasks = "GET /v1.0/me/todo/lists/LIST=2/tasks";
    bench
        .stand
        .trick(tasks, Trick::Answer(says(200, json!({}))));
    let seen = bench.look("add-task", task.clone()).await;
    assert!(matches!(seen, Seen::Unsure(_)), "{seen:?}");
    // A page can be empty although more pages come.
    let more = format!(
        "{}/v1.0/me/todo/lists/LIST=2/tasks?skiptoken=0",
        bench.stand.url()
    );
    fill(0);
    bench.run("add-task", task.clone()).await.unwrap();
    let empty = says(200, json!({"value": [], "@odata.nextLink": more}));
    bench.stand.trick(tasks, Trick::Answer(empty));
    assert_eq!(there(bench.look("add-task", task).await), "task-0");
}

#[tokio::test]
async fn a_name_is_only_taken_when_every_entry_was_seen() {
    let partners = |others: usize| {
        let mut all: Vec<Value> = (0..others)
            .map(|n| json!({"id": n + 10, "name": format!("Bakery Janssens {n}")}))
            .collect();
        all.push(json!({"id": 7, "name": "Bakery Janssens"}));
        all.push(json!({"id": 8, "name": "Bakery Janssens"}));
        apps::rows(all)
    };
    for (others, problem) in [
        (3, "is there 2 times"),
        // The second one is behind the end of what is read.
        (999, "Write the number of the right one"),
        (1500, "Write the number of the right one"),
    ] {
        let stand = apps::odoo(&apps::rows(vec![]), &partners(others));
        let one = Some(("1", "My Company"));
        let bench = Bench::with("odoo", stand, "", &OLD[..1], one, "good-key");
        let lines = "[{\"description\": \"Bread\", \"price\": \"3\"}]";
        let invoice = json!({"customer": "Bakery Janssens", "lines": lines});
        let said = bench.no("create-invoice-draft", invoice).await;
        assert!(said.contains(problem), "{others}: {said}");
        assert!(!said.contains("999 times"), "{said}");
        // Its number is always clear.
        let mut given = bench.given(
            "create-invoice-draft",
            json!({"customer": "8", "lines": lines}),
        );
        let deed = bench.deed("create-invoice-draft");
        bench.door().resolve(deed, &mut given).await.unwrap();
        assert_eq!(given.scope.get("customer"), &json!(8));
    }
}

#[tokio::test]
async fn appointments_and_tasks_are_made_once() {
    let office = Arc::new(Mutex::new(apps::Office::default()));
    let (bench, _) = microsoft("calendar", &office, &["Calendars.ReadWrite"]);
    let event = json!({"title": "Call", "start": "2026-12-28 14:00", "end": "2026-12-28 14:30"});
    assert_eq!(bench.look("add-event", event.clone()).await, Seen::NotThere);
    bench
        .stand
        .trick("POST /v1.0/me/events", Trick::DoAndHangUp);
    assert!(bench.run("add-event", event.clone()).await.is_err());
    assert_eq!(there(bench.look("add-event", event).await), "event-0");
    let done = bench
        .run(
            "list-events",
            json!({"from": "2026-12-28", "until": "2026-12-28"}),
        )
        .await
        .unwrap();
    // The time comes back on the clock of this computer.
    assert_eq!(value(&done.records[0], "start"), json!("2026-12-28 14:00"));

    let (bench, _) = microsoft("todo", &office, &["Tasks.ReadWrite"]);
    let task = json!({"list": "Shop", "title": "Buy flour", "due": "2026-12-31"});
    bench.run("add-task", task.clone()).await.unwrap();
    assert_eq!(there(bench.look("add-task", task).await), "task-0");
    let done = bench
        .run("list-tasks", json!({"list": "shop"}))
        .await
        .unwrap();
    assert_eq!(value(&done.records[0], "due"), json!("2026-12-31"));
    let problem = bench.no("list-tasks", json!({"list": "Garden"})).await;
    assert!(
        problem.contains("no list with exactly the name “Garden”. It has “Tasks”, “Shop”."),
        "{problem}"
    );
}

// -- Connections ------------------------------------------------------------------------------------------------

#[tokio::test]
async fn a_connection_is_checked_before_it_is_kept_and_its_key_stays_out_of_the_database() {
    let bench = Bench::new(
        "holded",
        apps::holded(apps::holded_invoices(130)),
        "/api/v2",
    );
    let again = |key: &str| NewConnection {
        app: "holded".into(),
        name: bench.name(),
        settings: BTreeMap::new(),
        key: Some(key.into()),
        second: None,
    };
    let problem = save(&bench.db, again("wrong-key-0123456789"))
        .await
        .unwrap_err();
    assert!(
        problem.contains("does not accept this")
            && problem.contains("copied all of it")
            && problem.contains("Invalid token"),
        "{problem}"
    );
    let saved = save(&bench.db, again("good-key")).await.unwrap();
    assert!(saved.connection.checked_at.is_some());
    let kept = bench.db.get_setting("apps.connections").unwrap().unwrap();
    assert!(!kept.contains("good-key"), "{kept}");
    assert_eq!(crate::keys::list(&bench.db).unwrap().len(), 1);
    assert_eq!(
        crate::keys::list(&bench.db).unwrap()[0].hosts,
        ["api.holded.com"]
    );

    let tried = try_it(
        &bench.db,
        &AppAction {
            app: "holded".into(),
            action: "find-contact".into(),
            account: bench.name(),
            fields: BTreeMap::from([("name".into(), "{{node.a.output}}".into())]),
        },
        &HashMap::from([("node.a.output".into(), "Pana".into())]),
    )
    .await
    .unwrap();
    assert_eq!(tried.count, 1);
    assert_eq!(tried.values["name"], json!("Panadería Sol"));
    let add = AppAction {
        app: "holded".into(),
        action: "add-customer".into(),
        account: bench.name(),
        fields: BTreeMap::from([("name".into(), "x".into())]),
    };
    let before = bench.stand.asked().len();
    let problem = try_it(&bench.db, &add, &HashMap::new()).await.unwrap_err();
    assert!(problem.contains("Use Rehearse instead"), "{problem}");
    assert_eq!(bench.stand.asked().len(), before);

    remove(&bench.db, "holded", &bench.name()).await.unwrap();
    assert!(crate::keys::list(&bench.db).unwrap().is_empty());
    assert!(list(&bench.db).unwrap().is_empty());
}

/// What the person does while an app takes its time to answer counts more than
/// the answer.
#[tokio::test]
async fn a_look_never_brings_a_connection_back() {
    const PLACE: &str = "apps.connections";
    let db = Arc::new(SqliteDb::open_in_memory().unwrap());
    // What is in the list when the answer goes out.
    let meanwhile: Arc<Mutex<Option<String>>> = Arc::default();
    let company = Arc::new(Mutex::new(55));
    let stand = {
        let (db, meanwhile, company) = (
            Arc::clone(&db),
            Arc::clone(&meanwhile),
            Arc::clone(&company),
        );
        Stand::start(move |_| {
            if let Some(list) = meanwhile.lock().unwrap().take() {
                db.set_setting(PLACE, &list).unwrap();
            }
            let id = *company.lock().unwrap();
            says(
                200,
                json!({"company": {"id": id, "name": format!("Number {id}")}}),
            )
        })
    };
    let name = format!("Test {}", stand.port);
    let sarl = Some(("55", "Number 55"));
    connect(&db, "pennylane", &name, &stand.url(), &[], sarl, "good-key");
    let before = db.get_setting(PLACE).unwrap().unwrap();
    let kept =
        || -> Value { serde_json::from_str(&db.get_setting(PLACE).unwrap().unwrap()).unwrap() };

    // Removed meanwhile.
    *meanwhile.lock().unwrap() = Some("[]".into());
    let problem = check(&db, "pennylane", &name).await.unwrap_err();
    assert!(problem.contains("removed or changed"), "{problem}");
    assert_eq!(kept(), json!([]));
    db.set_setting(PLACE, &before).unwrap();
    *meanwhile.lock().unwrap() = Some("[]".into());
    let chosen = choose_company(&db, "pennylane", &name, "55").await;
    assert!(chosen.unwrap_err().contains("removed or changed"));
    assert_eq!(kept(), json!([]));

    // Another key or company meanwhile.
    for (field, value) in [
        ("key", json!("another-key")),
        ("company", json!({"id": "56", "name": "Another"})),
    ] {
        let mut now: Value = serde_json::from_str(&before).unwrap();
        now[0][field] = value;
        db.set_setting(PLACE, &before).unwrap();
        *meanwhile.lock().unwrap() = Some(now.to_string());
        assert!(check(&db, "pennylane", &name).await.is_err(), "{field}");
        assert_eq!(kept(), now, "{field}");
    }

    // Nothing happened meanwhile.
    db.set_setting(PLACE, &before).unwrap();
    let saved = check(&db, "pennylane", &name).await.unwrap();
    assert!(saved.connection.checked_at.is_some());
    assert_eq!(saved.connection.company.unwrap().id, "55");
    // The same look twice at once is no change.
    let (one, two) = tokio::join!(
        check(&db, "pennylane", &name),
        check(&db, "pennylane", &name)
    );
    assert!(one.is_ok() && two.is_ok());
}

/// Run this test once more in a program of its own with the clock of New York.
#[cfg(unix)]
#[test]
fn a_time_that_the_clock_shows_twice_is_never_guessed() {
    const ZONE: &str = "ORCHEVIA_TEST_ZONE";
    if std::env::var_os(ZONE).is_none() {
        let again = std::process::Command::new(std::env::current_exe().unwrap())
            .args([
                "--exact",
                "business::tests::a_time_that_the_clock_shows_twice_is_never_guessed",
            ])
            .env("TZ", "America/New_York")
            .env(ZONE, "1")
            .output()
            .unwrap();
        let said = String::from_utf8_lossy(&again.stdout).into_owned();
        assert!(again.status.success(), "{said}");
        assert!(said.contains("1 passed"), "{said}");
        return;
    }
    let deed = app("calendar").unwrap().action("add-event").unwrap();
    let read = |start: &str| {
        let texts = [
            ("title", "Call"),
            ("start", start),
            ("end", "2026-11-01 05:00"),
        ];
        let texts = texts.map(|(name, text)| (name.to_string(), text.to_string()));
        fields::read(deed, &texts.into_iter().collect())
    };
    let utc = |given: &Given| fill::fill(&json!("{start|utc}"), &given.scope).unwrap();
    for (start, expected) in [
        ("2026-11-01T01:30:00-04:00", "2026-11-01T05:30:00"),
        ("2026-11-01T01:30:00-05:00", "2026-11-01T06:30:00"),
        ("2026-11-01T06:30:00Z", "2026-11-01T06:30:00"),
        ("2026-11-01 00:30", "2026-11-01T04:30:00"),
        ("2026-11-01 02:30", "2026-11-01T07:30:00"),
        ("2026-12-28T14:00:00+01:00", "2026-12-28T13:00:00"),
    ] {
        let given = read(start).unwrap();
        assert_eq!(utc(&given), Some(json!(expected)), "{start}");
        // What the approval shows is read as the same moment.
        let again = fields::read(deed, &fields::back(&given.shown, given.most)).unwrap();
        assert_eq!(utc(&again), Some(json!(expected)), "{start}");
    }
    let problem = read("2026-11-01 01:30").unwrap_err();
    assert!(problem.contains("twice"), "{problem}");
    for offered in ["2026-11-01 01:30:00-04:00", "2026-11-01 01:30:00-05:00"] {
        assert!(problem.contains(offered), "{problem}");
        assert!(read(offered).is_ok());
    }
    assert!(read("2026-03-08 02:30").unwrap_err().contains("skips"));
}

#[tokio::test]
async fn what_a_person_types_for_a_connection_is_checked() {
    let db = SqliteDb::open_in_memory().unwrap();
    let new = |app: &str, name: &str, settings: &[(&str, &str)]| NewConnection {
        app: app.into(),
        name: name.into(),
        settings: settings
            .iter()
            .map(|(a, b)| (a.to_string(), b.to_string()))
            .collect(),
        key: Some("key".into()),
        second: None,
    };
    let no = async |new: NewConnection| save(&db, new).await.unwrap_err();
    assert!(no(new("odoo", "", &[]))
        .await
        .contains("Give the connection a name"));
    assert!(no(new("odoo", "A", &[]))
        .await
        .contains("Address of your Odoo: this field is empty"));
    let old = [("address", "a.example.com"), ("version", "14 to 18")];
    assert!(no(new("odoo", "A", &old))
        .await
        .contains("needs the database"));
    let odd = [("address", "pipedrive.com.example.net")];
    assert!(no(new("pipedrive", "A", &odd))
        .await
        .contains("must end with .pipedrive.com"));
    assert!(no(new("excel", "A", &[])).await.contains("by signing in"));
    let mut without = new("holded", "A", &[]);
    without.key = None;
    assert!(no(without).await.contains("Paste the API token"));
}

#[test]
fn results_are_a_list_or_one_thing() {
    let record = vec![
        ("id".to_string(), json!(4)),
        ("name".into(), json!("A \"b\"")),
    ];
    let mut done = Done {
        records: vec![record.clone()],
        ..Done::default()
    };
    assert_eq!(output(&done), "{\"id\": 4, \"name\": \"A \\\"b\\\"\"}");
    let shop = app("moneybird").unwrap();
    let deed = shop.action("find-contact").unwrap();
    let named = |done: &Done| Value::Object(named_values(shop, deed, done));
    assert_eq!(
        named(&done),
        json!({"id": 4, "name": "A \"b\"", "text": "Name: A \"b\""})
    );
    done.list = true;
    assert_eq!(named(&done)["count"], json!(1));
    done.records.push(record);
    let read: Value = serde_json::from_str(&output(&done)).unwrap();
    assert_eq!(read[1]["name"], json!("A \"b\""));
    // With several, nobody guesses which one is meant.
    done.more = true;
    let text = "Name: A \"b\"\nName: A \"b\"\nThere are more in the app.";
    let note = "Moneybird has more. These are the first 2.";
    assert_eq!(
        named(&done),
        json!({"count": 2, "note": note, "text": text})
    );
    done.more = false;
    done.records.clear();
    assert_eq!(output(&done), "[]");
    assert_eq!(named(&done)["note"], json!(""));
    assert_eq!(named(&done)["text"], json!("Nothing found."));
}

/// The same cases as `src/lib/business-apps.test.ts`.
#[test]
fn the_interface_reads_actions_in_the_same_way() {
    let cases: Value =
        serde_json::from_str(include_str!("../../../../../src/test/business-apps.json")).unwrap();
    let action = |case: &Value| -> AppAction { serde_json::from_value(case.clone()).unwrap() };
    for case in cases["actions"].as_array().unwrap() {
        let action = action(&case["action"]);
        assert_eq!(case["title"], action.title());
        assert_eq!(case["changes"], action.changes(), "{}", action.title());
        assert_eq!(case["saves"], action.saves(), "{}", action.title());
        assert_eq!(case["gives"], json!(action.gives()), "{}", action.title());
    }
    for case in cases["problems"].as_array().unwrap() {
        assert_eq!(case["says"], json!(problems(&action(&case["action"]))));
    }
    for case in cases["fields"].as_array().unwrap() {
        let deed = app(case["app"].as_str().unwrap()).unwrap();
        let deed = deed.action(case["action"].as_str().unwrap()).unwrap();
        let texts = serde_json::from_value(case["fields"].clone()).unwrap();
        match fields::read(deed, &texts) {
            Ok(given) => {
                let shown: Vec<_> = (given.shown.iter())
                    .map(|one| json!([one.label, one.text]))
                    .collect();
                assert_eq!(case["shown"], json!(shown), "{case}");
            }
            Err(problem) => assert_eq!(case["problem"], problem, "{case}"),
        }
    }
}

#[tokio::test]
async fn six_read_only_connections_use_their_own_headers_paths_and_result_fields() {
    for (id, header, key, first, action, fields, second, column, expected) in [
        (
            "github",
            "authorization",
            "Bearer good-key",
            "/user/repos",
            "list-pulls",
            json!({"owner":"shop","repo":"cart"}),
            "/repos/shop/cart/pulls",
            "person",
            "Sam",
        ),
        (
            "gitlab",
            "private-token",
            "good-key",
            "/api/v4/projects",
            "list-merges",
            json!({"project":"23"}),
            "/api/v4/projects/23/merge_requests",
            "title",
            "Fix receipt",
        ),
        (
            "clickup",
            "authorization",
            "good-key",
            "/api/v2/team",
            "list-tasks",
            json!({"list":"7"}),
            "/api/v2/list/7/task",
            "state",
            "in progress",
        ),
        (
            "airtable",
            "authorization",
            "Bearer good-key",
            "/v0/meta/bases",
            "list-records",
            json!({"base":"app1","table":"tbl2"}),
            "/v0/app1/tbl2",
            "description",
            r#"{"Product":"Tea"}"#,
        ),
        (
            "brevo",
            "api-key",
            "good-key",
            "/v3/contacts/lists",
            "list-contacts",
            json!({}),
            "/v3/contacts",
            "email",
            "sam@example.test",
        ),
        (
            "clockify",
            "x-api-key",
            "good-key",
            "/api/v1/workspaces",
            "list-projects",
            json!({"workspace":"27"}),
            "/api/v1/workspaces/27/projects",
            "customer",
            "Harbor",
        ),
    ] {
        let server = Stand::start(move |r| {
            if r.method != "GET" || r.h(header) != key {
                return says(401, json!({}));
            }
            let reply = match r.path.as_str() {
                "/user/repos" => json!([{"id":1,"full_name":"shop/cart"}]),
                "/repos/shop/cart/pulls" if r.q("state") == "open" => {
                    json!([{"id":2,"number":4,"user":{"login":"Sam"}}])
                }
                "/api/v4/projects" if r.q("membership") == "true" => {
                    json!([{"id":23,"name":"Shop"}])
                }
                "/api/v4/projects/23/merge_requests" if r.q("state") == "opened" => {
                    json!([{"iid":6,"title":"Fix receipt"}])
                }
                "/api/v2/team" => json!({"teams":[{"id":"99","name":"Office"}]}),
                "/api/v2/team/99/space" => json!({"spaces":[{"id":"12","name":"Support"}]}),
                "/api/v2/list/7/task" => {
                    json!({"tasks":[{"id":"1","name":"Delivery","status":{"status":"in progress"}}],"last_page":true})
                }
                "/v0/meta/bases" => json!({"bases":[{"id":"app1","name":"Shop"}]}),
                "/v0/meta/bases/app1/tables" => json!({"tables":[{"id":"tbl2","name":"Orders"}]}),
                "/v0/app1/tbl2" if r.q("offset").is_empty() => {
                    json!({"records":[],"offset":"token/2+"})
                }
                "/v0/app1/tbl2" if r.q("offset") == "token/2+" => {
                    json!({"records":[{"id":"r2","fields":{"Product":"Tea"}}]})
                }
                "/v3/contacts/lists" => json!({"lists":[{"id":4,"name":"Visitors"}]}),
                "/v3/contacts" => json!({"contacts":[{"id":9,"email":"sam@example.test"}]}),
                "/api/v1/workspaces" => json!([{"id":"27","name":"Work"}]),
                "/api/v1/workspaces/27/projects" => json!([{"id":"29","clientName":"Harbor"}]),
                _ => return says(400, json!({})),
            };
            says(200, reply)
        });
        let bench = Bench::new(id, server, "");
        bench.door().check().await.unwrap();
        assert_eq!(bench.stand.asked()[0].path, first);
        let found = bench.run(action, fields).await.unwrap();
        assert_eq!(value(&found.records[0], column), expected, "{id}");
        assert_eq!(bench.stand.asked().last().unwrap().path, second);
        if id == "clickup" || id == "airtable" {
            let (action, fields, want) = if id == "clickup" {
                ("list-spaces", json!({"workspace":"99"}), "Support")
            } else {
                ("list-tables", json!({"base":"app1"}), "Orders")
            };
            let found = bench.run(action, fields).await.unwrap();
            assert_eq!(value(&found.records[0], "name"), want);
        }
        for deed in &bench.app.actions {
            assert!(deed.reads && matches!(deed.request.method, crate::web_request::Method::Get));
        }
        bench
            .stand
            .trick(first, Trick::Answer(says(401, json!({}))));
        assert_eq!(bench.door().check().await.unwrap_err().status, 401);
    }
}
