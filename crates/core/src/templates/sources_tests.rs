//! The same invoices from a table and from every app that can take its place,
//! against the made-up apps of the business tests.

use super::*;
use crate::actions::Kind;
use crate::business::tests::apps::{self, rows};
use crate::business::tests::sign_in_to_sage;
use crate::business::tests::stand_in::Stand;
use crate::business::{catalog, connect};
use crate::db::RunStatus;
use crate::plain_steps_tests::Bench;
use crate::sending_tests::lines;
use crate::templates::{builtin_templates, instantiate};
use crate::workflow::{NodeKind, Workflow};
use serde_json::{json, Value};
use std::collections::HashMap;

const DAY: &str = "2026-12-14T09:00:00Z";
const APPS: [&str; 8] = [
    "odoo",
    "pennylane",
    "billit",
    "lexware",
    "sevdesk",
    "moneybird",
    "sage",
    "holded",
];

fn reminders() -> Template {
    let all = builtin_templates();
    let found = all.into_iter().find(|one| one.id == "payment-reminders");
    found.unwrap()
}

fn from_app(app: &str) -> Workflow {
    let chosen = ChosenSource {
        app: app.into(),
        account: "Books".into(),
    };
    let template = reminders().taken_from(&chosen).unwrap();
    let made = instantiate(&template, &HashMap::new(), true).unwrap();
    assert!(made.setup_needed.is_empty(), "{:?}", made.setup_needed);
    made.workflow
}

/// An invoice as every app has it, in its own words.
#[derive(Clone)]
struct Invoice {
    number: String,
    customer: usize,
    /// In cents, so that no app gets a rounded one.
    total: u32,
    open: u32,
    currency: &'static str,
    due: Option<&'static str>,
}

const CUSTOMERS: [(&str, &str); 4] = [
    ("Ada Lind", "ada@example.test"),
    ("Blue Harbor", "office@blue-harbor.example"),
    ("Pine Studio", "hello@pine-studio.example"),
    ("Lea Moreau", ""),
];

fn invoice(number: &str, customer: usize, total: u32, due: Option<&'static str>) -> Invoice {
    Invoice {
        number: number.into(),
        customer,
        total,
        open: total,
        currency: "EUR",
        due,
    }
}

/// One of each kind, and many that are not late, so that no app gives them all
/// on one page.
fn all(more: usize) -> Vec<Invoice> {
    let mut all = vec![
        invoice("INV-204", 0, 125_050, Some("2026-11-20")),
        Invoice {
            open: 0,
            ..invoice("INV-205", 1, 48_000, Some("2026-12-01"))
        },
        invoice("INV-206", 1, 8_640, Some("2026-12-10")),
        invoice("INV-207", 2, 32_000, None),
        Invoice {
            open: 4_000,
            ..invoice("INV-208", 3, 9_900, Some("2026-12-01"))
        },
        Invoice {
            currency: "USD",
            ..invoice("INV-209", 0, 7_500, Some("2026-11-14"))
        },
    ];
    all.extend((0..more).map(|n| invoice(&format!("LATER-{n}"), 1, 1_000, Some("2027-01-10"))));
    all
}

fn money(cents: u32) -> String {
    format!("{}.{:02}", cents / 100, cents % 100)
}

fn number(cents: u32) -> Value {
    json!(f64::from(cents) / 100.0)
}

/// The day 30 days earlier, for the app that has only the days to pay.
fn before(due: Option<&str>) -> String {
    let due: chrono::NaiveDate = due.unwrap_or("2026-12-31").parse().unwrap();
    (due - chrono::Days::new(30)).to_string()
}

/// Makes a row of an app: its number, the invoice, and the name and address of
/// the customer.
type MakeRow<'a> = &'a dyn Fn(usize, &Invoice, (&str, &str)) -> Value;

/// The app with these invoices, connected under the name `Books`.
async fn connected(bench: &Bench, app: &str, invoices: &[Invoice]) -> Stand {
    let each = |make: MakeRow| -> Vec<Value> {
        let all = invoices.iter().enumerate();
        all.map(|(at, one)| make(at + 1, one, CUSTOMERS[one.customer]))
            .collect()
    };
    let none = || rows(Vec::new());
    let mut settings: &[(&str, &str)] = &[];
    let mut company = None;
    let (stand, path) = match app {
        "odoo" => {
            company = Some(("1", "My Company"));
            let moves = each(&|id, one, (customer, _)| {
                let paid = match (one.open, one.open == one.total) {
                    (0, _) => "paid",
                    (_, true) => "not_paid",
                    _ => "partial",
                };
                json!({"id": id, "name": one.number, "move_type": "out_invoice", "state": "posted",
                    "payment_state": paid, "partner_id": [one.customer + 1, customer],
                    "invoice_date": "2026-11-01", "invoice_date_due": one.due.map_or(json!(false), Value::from),
                    "amount_total": number(one.total), "amount_residual": number(one.open),
                    "currency_id": [1, one.currency], "ref": false})
            });
            (apps::odoo(&rows(moves), &none()), "")
        }
        "pennylane" => {
            company = Some(("55", "Boulangerie SARL"));
            let customers = CUSTOMERS.iter().enumerate().map(|(at, (name, email))| {
                let emails: Vec<&str> =
                    [*email].into_iter().filter(|one| !one.is_empty()).collect();
                json!({"id": at + 1, "name": name, "emails": emails})
            });
            let customers = rows(customers.collect());
            let invoices = each(&|id, one, _| {
                json!({"id": id, "invoice_number": one.number, "label": "Pain", "draft": false,
                    "customer": {"id": one.customer + 1}, "date": "2026-11-01", "deadline": one.due,
                    "paid": one.open == 0, "amount": money(one.total), "currency_amount": money(one.total),
                    "remaining_amount_with_tax": money(one.open), "currency": one.currency, "status": "late"})
            });
            (
                apps::pennylane(&rows(invoices), &customers),
                "/api/external/v2",
            )
        }
        "billit" => {
            company = Some(("20", "Second BV"));
            // Billit leaves the paid ones out itself.
            let mut open = invoices.to_vec();
            open.retain(|one| one.open > 0);
            let orders = open.iter().enumerate().map(|(at, one)| {
                let (customer, email) = CUSTOMERS[one.customer];
                json!({"OrderID": at + 1, "OrderNumber": one.number, "OrderDate": "2026-11-01T00:00:00",
                    "CounterParty": {"PartyID": one.customer + 1, "DisplayName": customer, "Email": email},
                    "ExpiryDate": one.due.map(|day| format!("{day}T00:00:00")), "Currency": one.currency,
                    "TotalIncl": number(one.total), "ToPay": number(one.open), "OrderStatus": "Sent"})
            });
            (apps::billit(&rows(orders.collect())), "")
        }
        "lexware" => {
            let vouchers = each(&|id, one, (customer, _)| {
                json!({"id": format!("v{id}"), "voucherType": "invoice", "voucherNumber": one.number,
                    "voucherDate": "2026-11-01T00:00:00.000+01:00", "paid": one.open == 0,
                    "dueDate": one.due.map(|day| format!("{day}T00:00:00.000+01:00")),
                    "contactId": format!("c{}", one.customer), "contactName": customer,
                    "totalAmount": number(one.total), "openAmount": number(one.open), "currency": one.currency})
            });
            // Its status `open` has no paid ones.
            let mut vouchers = vouchers;
            vouchers.retain(|one| one["paid"] == false);
            (apps::lexware(vouchers, &none()), "")
        }
        "sevdesk" => {
            let invoices = each(&|id, one, (customer, _)| {
                let status = match (one.open, one.open == one.total) {
                    (0, _) => "1000",
                    (_, true) => "200",
                    _ => "750",
                };
                json!({"id": id.to_string(), "invoiceNumber": one.number, "header": "Rechnung",
                    "contact": {"id": one.customer.to_string(), "objectName": "Contact", "name": customer},
                    "invoiceDate": format!("{}T00:00:00+01:00", before(one.due)),
                    "timeToPay": one.due.map(|_| "30"), "sumGross": money(one.total),
                    "currency": one.currency, "status": status})
            });
            (apps::sevdesk(&none(), invoices), "/api/v1")
        }
        "moneybird" => {
            company = Some(("123", "Winkel"));
            let mut open = invoices.to_vec();
            open.retain(|one| one.open > 0);
            let invoices = open.iter().enumerate().map(|(at, one)| {
                let (customer, email) = CUSTOMERS[one.customer];
                json!({"id": (at + 1).to_string(), "invoice_id": one.number, "invoice_date": "2026-11-01",
                    "contact": {"id": one.customer.to_string(), "company_name": customer, "email": email},
                    "due_date": one.due, "total_price_incl_tax": money(one.total),
                    "total_unpaid": money(one.open), "currency": one.currency, "state": "open"})
            });
            (apps::moneybird(&rows(invoices.collect())), "/api/v2")
        }
        "sage" => {
            settings = &[("client", "client-1")];
            company = Some(("b1", "Baker Ltd"));
            let invoices = each(&|id, one, (customer, email)| {
                json!({"id": format!("{id:032x}"), "invoice_number": one.number, "date": "2026-11-01",
                    "contact_name": customer, "contact": {"id": one.customer.to_string(), "email": email},
                    "due_date": one.due, "total_amount": money(one.total), "outstanding_amount": money(one.open),
                    "currency": {"id": one.currency}, "status": {"id": "UNPAID", "displayed_as": "Unpaid"}})
            });
            (apps::sage(&rows(invoices)), "")
        }
        "holded" => {
            // Its status `outstanding` has no paid ones.
            let mut open = invoices.to_vec();
            open.retain(|one| one.open > 0);
            let invoices = open.iter().enumerate().map(|(at, one)| {
                json!({"id": format!("h{at}"), "document_number": one.number, "date": "2026-11-01",
                    "contact_name": CUSTOMERS[one.customer].0, "contact_id": "c1", "due_date": one.due,
                    "total": number(one.total), "payments_pending": number(one.open),
                    "currency": one.currency.to_lowercase(), "status": "outstanding"})
            });
            (apps::holded(invoices.collect()), "/api/v2")
        }
        other => panic!("{other}"),
    };
    let base = format!("{}{path}", stand.url());
    connect(
        &bench.db, app, "Books", &base, settings, company, "good-key",
    );
    if app == "sage" {
        sign_in_to_sage(&bench.db, "Books", "code-1").await.unwrap();
        crate::business::choose_company(&bench.db, "sage", "Books", "b1")
            .await
            .unwrap();
    }
    stand
}

/// Run it on the day of the examples, and give what the Inbox gets.
async fn told(bench: &Bench, workflow: &Workflow, run: &str, given: &[(&str, &str)]) -> String {
    let dir = tempfile::tempdir().unwrap();
    let mut workflow = workflow.clone();
    let defaults = workflow.defaults.get_or_insert_with(Default::default);
    defaults.repo_dir = Some(dir.path().to_string_lossy().into_owned());
    for (name, text) in given {
        std::fs::write(dir.path().join(name), text).unwrap();
    }
    bench.db.upsert_workflow(&workflow).unwrap();
    let inputs = HashMap::from([("table".to_string(), "Table.csv".to_string())]);
    let engine = bench.engine();
    engine.start_run(&workflow, run, &inputs).unwrap();
    {
        let db = bench.db.connection().unwrap();
        let on_that_day = "UPDATE runs SET started_at = ?1";
        db.execute(on_that_day, [DAY]).unwrap();
    }
    engine.execute(workflow.clone(), run.into()).await;
    let results = bench.db.list_node_results(run).unwrap();
    let status = bench.db.get_run(run).unwrap().unwrap().status;
    assert_eq!(status, RunStatus::Succeeded, "{results:#?}");
    let told = bench.db.list_notifications(100, false).unwrap();
    let told = told.iter().find(|one| one.run_id.as_deref() == Some(run));
    let text = told.unwrap().body.clone();
    // Where the list was saved is another folder in each run.
    text.split_once("\n\n").unwrap().1.to_string()
}

const TABLE: &str = "Invoice,Customer,Email,Amount,Due,Paid
INV-204,Ada Lind,ada@example.test,1250.50 EUR,2026-11-20,
INV-205,Blue Harbor,office@blue-harbor.example,480.00 EUR,2026-12-01,yes
INV-206,Blue Harbor,office@blue-harbor.example,86.40 EUR,2026-12-10,
INV-207,Pine Studio,hello@pine-studio.example,320.00 EUR,,
INV-208,Lea Moreau,,40.00 EUR,2026-12-01,
INV-209,Ada Lind,ada@example.test,75.00 USD,2026-11-14,
";

/// One line for each reminder: who gets it, for which invoice and how much.
fn reminded(text: &str) -> Vec<String> {
    let drafts = text.split("What needs a look:").next().unwrap();
    let start = |line: &str| line.starts_with("To: ") || line.starts_with("INV-");
    drafts
        .lines()
        .filter(|line| start(line))
        .map(Into::into)
        .collect()
}

#[tokio::test]
async fn a_table_and_every_app_lead_to_the_same_reminders() {
    let bench = Bench::new();
    let table = instantiate(&reminders(), &HashMap::new(), true).unwrap();
    let from_table = told(&bench, &table.workflow, "table", &[("Table.csv", TABLE)]).await;
    let usual = [
        "To: ada@example.test",
        "INV-209: 75.00 USD, 14 November 2026",
        "To: ada@example.test",
        "INV-204: 1,250.50 EUR, 20 November 2026",
        "INV-208: 40.00 EUR, 1 December 2026",
    ];
    assert_eq!(reminded(&from_table), usual);

    for app in APPS {
        let bench = Bench::new();
        // More than one page of every app.
        let stand = connected(&bench, app, &all(270)).await;
        let workflow = from_app(app);
        assert!((workflow.nodes.iter()).all(|node| node.kind != NodeKind::Agent));
        let text = told(&bench, &workflow, "one", &[]).await;
        // The same day gives the same result.
        assert_eq!(text, told(&bench, &workflow, "two", &[]).await, "{app}");

        let gives_email = matches!(app, "pennylane" | "billit" | "moneybird" | "sage");
        let expected: Vec<&str> = (usual.into_iter())
            .filter(|line| gives_email || !line.starts_with("To: "))
            .collect();
        // Nobody can tell what their amounts in another currency are.
        let only_euro = matches!(app, "pennylane" | "sevdesk");
        let expected = match (only_euro, app) {
            (_, "sevdesk") => vec![expected[1]],
            (true, _) => expected[2..].to_vec(),
            (false, _) => expected,
        };
        assert_eq!(reminded(&text), expected, "{app}: {text}");
        let look = text.split_once("What needs a look:\n").unwrap().1;
        assert!(
            look.contains("- INV-207 Pine Studio: “due” is missing."),
            "{app}: {look}"
        );
        assert_eq!(look.contains("INV-209 Ada Lind"), only_euro, "{app}");
        // A paid one is nowhere, and neither is one that has time.
        assert!(!text.contains("INV-205") && !text.contains("INV-206"));
        assert!(!text.contains("LATER-") && !text.contains("has more"));
        // What the app does not say is said once, below the list.
        let whole = text.contains("sevdesk does not say what is still open");
        assert_eq!(whole, app == "sevdesk", "{app}");

        // It only reads there, and it only saves its own list here.
        for asked in stand.asked() {
            let reads = asked.method == "GET"
                || asked.path.ends_with("/search_read")
                || asked.path == "/token";
            assert!(reads, "{app}: {} {}", asked.method, asked.path);
        }
        assert!(stand.asked().len() > 2, "{app} gave all on one page");
        assert!(lines(&bench).iter().all(|line| line.kind == Kind::File));
    }
}

#[tokio::test]
async fn an_amount_without_its_currency_needs_a_look() {
    for app in APPS {
        let bench = Bench::new();
        let known = invoice("R-1", 0, 12_050, Some("2026-11-20"));
        let unknown = Invoice {
            currency: "",
            ..invoice("R-2", 1, 10_000, Some("2026-11-20"))
        };
        let _books = connected(&bench, app, &[known, unknown]).await;
        let text = told(&bench, &from_app(app), "r1", &[]).await;
        let (reminders, look) = text.split_once("What needs a look:").unwrap();
        assert!(
            reminders.contains("R-1") && !reminders.contains("R-2"),
            "{app}: {text}"
        );
        assert!(
            look.contains("R-2") && !look.contains("R-1"),
            "{app}: {text}"
        );
    }
}

#[tokio::test]
async fn a_list_that_is_not_whole_says_so_in_the_result() {
    for app in APPS {
        let bench = Bench::new();
        let _stand = connected(&bench, app, &all(400)).await;
        let text = told(&bench, &from_app(app), "one", &[]).await;
        let name = &catalog::app(app).unwrap().name;
        let says = format!("\n{name} has more. These are the first 300.\n");
        assert!(text.contains(&says), "{app}: {text}");
    }
}

#[test]
fn only_the_first_steps_differ_and_nothing_else_is_asked() {
    let template = reminders();
    let apps: Vec<&str> = (template.sources.iter()).map(|one| &*one.app).collect();
    // All apps that can list them, and no other.
    let can: Vec<&str> = (catalog::catalog().apps.iter())
        .filter(|app| app.action("list-unpaid-invoices").is_some())
        .map(|app| &*app.id)
        .collect();
    assert_eq!(apps, can);
    assert_eq!(apps, APPS);
    for source in &template.sources {
        let changed: Vec<&str> = source.nodes.iter().map(|node| &*node.id).collect();
        assert_eq!(changed, ["table", "rows", "save", "tell"], "{}", source.app);
        let workflow = from_app(&source.app);
        let asked: Vec<&str> = workflow.inputs.iter().map(|one| &*one.name).collect();
        assert_eq!(asked, ["days", "greeting", "words", "sign"]);
        let action = workflow.nodes[1].config.app_action.as_ref().unwrap();
        assert_eq!((&*action.app, &*action.account), (&*source.app, "Books"));
        assert!(!action.changes());
    }
    let other = ChosenSource {
        app: "stripe".into(),
        account: String::new(),
    };
    assert!(template.taken_from(&other).is_err());
}

#[test]
fn a_shared_template_has_no_choice_of_apps() {
    let text = crate::templates::export_developer_template(&reminders(), &[]).unwrap();
    assert!(!text.contains("list-unpaid-invoices"));
    let mut own = reminders();
    own.id = "mine".into();
    let back = crate::templates::import_template(&serde_json::to_string(&own).unwrap()).unwrap();
    assert!(back.sources.is_empty() && back.samples.is_empty());
}
