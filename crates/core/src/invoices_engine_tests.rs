//! E-invoices in real runs: what a step says about them, what goes into the
//! table, and what a new one looks like on the disk. All data is invented.

use crate::actions::{Kind, State, Which};
use crate::db::RunStatus;
use crate::einvoice::{self, tests as samples};
use crate::exact::{exact_in, Reviewed};
use crate::file_step::{listed, problems, referenced, FileWork};
use crate::plain_steps_tests::{flow, step, Bench};
use crate::records::Outcome;
use serde_json::{json, Value};
use std::path::{Path, PathBuf};

struct Desk {
    bench: Bench,
    _dir: tempfile::TempDir,
    root: PathBuf,
}

impl Desk {
    fn new() -> Self {
        let dir = tempfile::tempdir().unwrap();
        Self {
            bench: Bench::new(),
            root: crate::paths::real(dir.path()).unwrap(),
            _dir: dir,
        }
    }

    fn put(&self, name: &str, content: impl AsRef<[u8]>) -> PathBuf {
        let path = self.root.join(name);
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(&path, content).unwrap();
        path
    }

    async fn run(&self, run: &str, steps: Vec<Value>, list: &str, options: Value) -> RunStatus {
        let wf = flow(run, steps);
        let errors: Vec<_> = (crate::workflow::validate_workflow(&wf).into_iter())
            .filter(|issue| issue.severity == crate::workflow::ValidationSeverity::Error)
            .collect();
        assert!(errors.is_empty(), "{errors:?}");
        self.bench.run(&wf, run, list, options).await
    }

    fn text(&self, run: &str, node: &str) -> String {
        let row = self.bench.row(run, node);
        assert_eq!(row.status, "succeeded", "{:?}", row.error);
        row.stdout
    }
}

fn check(path: impl AsRef<Path>, more: Value) -> Value {
    let mut work = json!({"action": "invoice", "path": path.as_ref()});
    for (name, value) in more.as_object().unwrap() {
        work[name] = value.clone();
    }
    step("check", "file", json!({ "file": work }))
}

fn keep(table: &Path) -> Value {
    step(
        "keep",
        "file",
        json!({"file": {"action": "record", "path": table, "text": "{{node.check.output}}",
        "records": {"fields": [
            {"name": "Supplier", "type": "text", "key": true},
            {"name": "Number", "type": "text", "key": true},
            {"name": "Date", "type": "date", "required": true},
            {"name": "Amount", "type": "amount", "required": true},
            {"name": "Currency", "type": "currency", "required": true},
            {"name": "Account", "type": "text"},
            {"name": "File", "type": "source"},
        ]}}}),
    )
}

fn tell(message: &str) -> Value {
    step(
        "tell",
        "message",
        json!({"message": message, "sendTo": "inbox"}),
    )
}

#[tokio::test]
async fn a_folder_of_invoices_fills_the_table_and_the_rest_waits_for_a_person() {
    let desk = Desk::new();
    let wrong = samples::changed(
        samples::UBL,
        &[
            (">984.86<", ">985.86<"),
            ("<cbc:ID>2026-0417</cbc:ID>", "<cbc:ID>2026-0418</cbc:ID>"),
        ],
    );
    let good = desk.put("in/a.xml", samples::UBL);
    desk.put("in/b.xml", &wrong);
    desk.put("in/scan.pdf", "%PDF-1.4\n1 0 obj\n<<>>\nendobj\n%%EOF");
    desk.put("in/photo.png", b"\x89PNG");
    let pdf = samples::pdf_with(&[("factur-x.xml", samples::FACTUR_X.as_bytes())]);
    desk.put("in/fr.pdf", pdf);
    let table = desk.root.join("Invoices.csv");
    let steps = || {
        vec![
            check(desk.root.join("in"), json!({})),
            keep(&table),
            tell("{{node.check.summary}} {{node.check.problems}}\n{{node.check.details}}\n{{node.keep.summary}}"),
        ]
    };
    let status = desk.run("r1", steps(), "", json!({})).await;
    assert_eq!(status, RunStatus::Succeeded);
    let text = std::fs::read_to_string(&table).unwrap();
    assert_eq!(text.lines().count(), 3, "{text}");
    let shown = crate::paths::with_slashes(&good);
    assert!(
        text.contains(&format!(
            "Molenbos Print BV,2026-0417,2026-12-01,984.86,EUR,BE21001234567803,{shown}\n"
        )),
        "{text}"
    );
    assert!(text.contains("FA-2026-311"), "{text}");
    let told = desk.bench.db.list_notifications(9, false).unwrap();
    let body = &told[0].body;
    assert!(
        body.starts_with("4 files: 2 are good, 1 is wrong, 1 could not be read as an e-invoice. "),
        "{body}"
    );
    assert!(body.contains("(BR-CO-15)"), "{body}");
    assert!(body.contains("scan.pdf\n- "), "{body}");
    assert!(body.ends_with("2 added, 2 need a look."), "{body}");
    // The person sees first what the invoice says about itself.
    let place = crate::paths::with_slashes(&table);
    let review = crate::record_review::review(&desk.bench.db, &place).unwrap();
    let whys: Vec<(Outcome, String)> = (review.entries.iter())
        .map(|one| (one.outcome, one.problems[0].why.clone()))
        .collect();
    assert!(
        whys.iter()
            .any(|(what, why)| *what == Outcome::Unusual && why.contains("(BR-CO-15)")),
        "{whys:?}"
    );
    assert!(
        whys.iter()
            .any(|(what, why)| *what == Outcome::Incomplete && why.contains("PDF")),
        "{whys:?}"
    );
    // What the approvals look at later.
    let about: Value =
        serde_json::from_str(&desk.bench.row("r1", "check").structured_json).unwrap();
    assert_eq!(about["sources"].as_array().unwrap().len(), 4);

    // What is certain about the run names the check, and that it found something.
    let found = crate::evidence::of_run(&desk.bench.db, "r1").unwrap();
    let one = &found.checks[0];
    assert_eq!(one.kind, crate::evidence::CheckKind::Invoices);
    assert_eq!(one.outcome, crate::evidence::Outcome::Failed);
    assert!(
        one.detail.starts_with("4 files: 2 are good"),
        "{}",
        one.detail
    );

    // The same folder again adds nothing and asks nothing twice.
    let status = desk.run("r2", steps(), "", json!({})).await;
    assert_eq!(status, RunStatus::Succeeded);
    assert_eq!(std::fs::read_to_string(&table).unwrap(), text);
    let review = crate::record_review::review(&desk.bench.db, &place).unwrap();
    assert_eq!(review.entries.len(), 2);
}

#[tokio::test]
async fn what_a_person_reads_about_invoices_is_in_their_language() {
    use crate::language::{Language, SETTING};
    let desk = Desk::new();
    desk.bench.db.set_setting(SETTING, "nl").unwrap();
    let wrong = samples::changed(samples::UBL, &[(">984.86<", ">985.86<")]);
    desk.put("in/a.xml", samples::FACTUR_X);
    desk.put("in/b.xml", &wrong);
    let steps = vec![
        check(desk.root.join("in"), json!({})),
        tell("{{node.check.summary}} {{node.check.problems}}\n{{node.check.details}}"),
    ];
    let mut wf = flow("r1", steps);
    let body = |run: &str| {
        let told = desk.bench.db.list_notifications(9, false).unwrap();
        (desk.text(run, "check"), told[0].body.clone())
    };
    // A workflow without the setting stays as it was.
    desk.bench.run(&wf, "old", "", json!({})).await;
    let (data, before) = body("old");
    assert!(
        before.starts_with("2 files: 1 is good, 1 is wrong. "),
        "{before}"
    );
    wf.defaults = Some(crate::answer_language::automatic());
    desk.bench.run(&wf, "new", "", json!({})).await;
    let (same, after) = body("new");
    assert!(
        after.starts_with(&Language::Dutch.say("2 files: 1 is good, 1 is wrong.")),
        "{after}"
    );
    assert!(after.starts_with("2 bestanden: "), "{after}");
    // The number of the rule, the names and the count are the same.
    for part in ["(BR-CO-15)", "2026-0417", "Molenbos Print BV", "985.86"] {
        assert!(before.contains(part) && after.contains(part), "{after}");
    }
    // What the next steps read does not change.
    assert_eq!(data, same);
}

#[tokio::test]
async fn a_new_bank_account_waits_although_everything_else_fits() {
    let desk = Desk::new();
    let table = desk.root.join("Invoices.csv");
    let steps = |file: &Path| {
        let earlier = json!({"invoice": {"earlier": table}});
        vec![check(file, earlier), keep(&table)]
    };
    // There is no table yet.
    let first = desk.put("a.xml", samples::UBL);
    let status = desk.run("r1", steps(&first), "", json!({})).await;
    assert_eq!(status, RunStatus::Succeeded);
    let after = std::fs::read_to_string(&table).unwrap();
    assert_eq!(after.lines().count(), 2);
    let next = samples::changed(
        samples::UBL,
        &[
            ("<cbc:ID>2026-0417</cbc:ID>", "<cbc:ID>2026-0420</cbc:ID>"),
            ("2026-12-01", "2026-12-05"),
            ("BE21001234567803", "BE74735009876507"),
        ],
    );
    let next = desk.put("b.xml", next);
    let status = desk.run("r2", steps(&next), "", json!({})).await;
    assert_eq!(status, RunStatus::Succeeded);
    assert_eq!(std::fs::read_to_string(&table).unwrap(), after);
    let place = crate::paths::with_slashes(&table);
    let review = crate::record_review::review(&desk.bench.db, &place).unwrap();
    assert_eq!(review.entries.len(), 1);
    let why = &review.entries[0].problems[0].why;
    assert!(why.contains("The bank account is new."), "{why}");
    // A table that is none is told instead of passed over.
    std::fs::write(&table, b"\0\0").unwrap();
    let status = desk.run("r3", steps(&next), "", json!({})).await;
    assert_eq!(status, RunStatus::Failed);
    let error = desk.bench.row("r3", "check").error.unwrap();
    assert!(error.contains("“Invoices.csv” is not a table"), "{error}");
}

#[tokio::test]
async fn the_files_of_a_trigger_are_read_one_after_another() {
    let desk = Desk::new();
    let one = desk.put("mail/a.XML", samples::CREDIT);
    let photo = desk.put("mail/photo.png", b"\x89PNG");
    let gone = desk.root.join("mail/gone.pdf");
    let list = json!([one, photo, gone]).to_string();
    let steps = || vec![check("{{input.list}}", json!({}))];
    let status = desk.run("r1", steps(), &list, json!({})).await;
    assert_eq!(status, RunStatus::Succeeded);
    let row = desk.bench.row("r1", "check");
    assert_eq!(row.stderr, "Left out 1 file that is neither XML nor PDF.");
    let json: Value = serde_json::from_str(&row.stdout).unwrap();
    assert_eq!(json["invoices"][0]["kind"], "credit note");
    assert_eq!(json["invoices"][1]["result"], "unread");
    let why = json["invoices"][1]["problems"].as_str().unwrap();
    assert!(why.contains("There is no 'gone.pdf'"), "{why}");
    // A mail without a file is no mistake.
    let status = desk.run("r2", steps(), "[]", json!({})).await;
    assert_eq!(status, RunStatus::Succeeded);
    // A single file that is not there is one.
    let status = desk
        .run("r3", steps(), &gone.to_string_lossy(), json!({}))
        .await;
    assert_eq!(status, RunStatus::Failed);
    // The list of a step before works too.
    let list = step(
        "files",
        "file",
        json!({"file": {"action": "list", "path": desk.root.join("mail")}}),
    );
    let steps = vec![list, check("{{node.files.output}}", json!({}))];
    let status = desk.run("r4", steps, "", json!({})).await;
    assert_eq!(status, RunStatus::Succeeded);
    assert!(desk.text("r4", "check").contains("credit note"));
}

/// A good invoice says nothing about another one that is wrong.
#[tokio::test]
async fn a_good_invoice_never_repairs_another_one() {
    let desk = Desk::new();
    let wrong = samples::changed(samples::UBL, &[(">984.86<", ">985.86<")]);
    let other = samples::changed(
        samples::UBL,
        &[("<cbc:ID>2026-0417</cbc:ID>", "<cbc:ID>2026-0418</cbc:ID>")],
    );
    let one = desk.put("a.xml", &wrong);
    let mut second = check(desk.put("b.xml", &other), json!({}));
    second["id"] = "second".into();
    let steps = vec![check(&one, json!({})), second, tell("done")];
    desk.run("r1", steps, "", json!({})).await;
    let db = &desk.bench.db;
    let counts = || {
        let proof = crate::evidence::of_run(db, "r1").unwrap();
        (proof.counts.failed, proof.counts.repaired)
    };
    assert_eq!(counts(), (1, 0), "two steps");
    // The same step comes to another invoice in the next round of a loop.
    let again = |row: &crate::db::StoredNodeResult| {
        db.record_node_result(crate::db::NewNodeResult {
            stdout: &row.stdout,
            structured_json: &row.structured_json,
            ..crate::db::NewNodeResult::simple("r1", "check", "succeeded", None, None)
        })
        .unwrap();
    };
    again(&desk.bench.row("r1", "second"));
    assert_eq!(counts(), (1, 0), "two rounds");
    // The same invoice in a new file.
    let mended = desk.put("a-new.xml", samples::UBL);
    let steps = vec![check(&mended, json!({})), tell("done")];
    desk.run("r2", steps, "", json!({})).await;
    again(&desk.bench.row("r2", "check"));
    assert_eq!(counts(), (0, 1), "mended");
}

/// The same cases as in `mock-evidence.test.ts`.
#[tokio::test]
async fn a_file_says_nothing_about_which_invoice_was_in_it() {
    let desk = Desk::new();
    let shared: Value = serde_json::from_str(SHARED).unwrap();
    let file = desk.put("a.xml", samples::UBL);
    for (at, case) in shared["mended"].as_array().unwrap().iter().enumerate() {
        let run = format!("r{at}");
        desk.run(&run, vec![check(&file, json!({}))], "", json!({}))
            .await;
        let seen = |part: &str, result: &str, problems: usize| {
            let mut one = case[part].clone();
            one["result"] = result.into();
            let about = json!({"invoicesChecked": {"summary": "x", "problems": problems}});
            (desk.bench.db)
                .record_node_result(crate::db::NewNodeResult {
                    stdout: &json!({"invoices": [one]}).to_string(),
                    structured_json: &about.to_string(),
                    ..crate::db::NewNodeResult::simple(&run, "check", "succeeded", None, None)
                })
                .unwrap();
        };
        seen("first", "wrong", 1);
        seen("later", "good", 0);
        let counts = crate::evidence::of_run(&desk.bench.db, &run)
            .unwrap()
            .counts;
        let expected = if case["same"] == true { (0, 1) } else { (1, 0) };
        assert_eq!(
            (counts.failed, counts.repaired),
            expected,
            "{}",
            case["name"]
        );
    }
}

#[tokio::test]
async fn an_invoice_is_compared_with_the_order_of_a_step_before() {
    let desk = Desk::new();
    let file = desk.put("a.xml", samples::UBL);
    let order = desk.put(
        "orders.csv",
        "Order;Supplier;Net;Currency\nPO-2026-87;Other BV;5,00;EUR\nPO-2026-88;Molenbos Print BV;800,00;EUR\n",
    );
    let read = step(
        "order",
        "file",
        json!({"file": {"action": "read", "path": order}}),
    );
    let compare = json!({"text": "{{node.order.output}}", "invoice": {"rules": "peppol"}});
    let steps = vec![
        read,
        check(&file, compare),
        tell("{{node.check.problems}}: {{node.check.details}}"),
    ];
    let status = desk.run("r1", steps, "", json!({})).await;
    assert_eq!(status, RunStatus::Succeeded);
    let body = &desk.bench.db.list_notifications(9, false).unwrap()[0].body;
    assert!(
        body.starts_with("1: Invoice 2026-0417 from Molenbos Print BV (a.xml)\n- "),
        "{body}"
    );
    assert!(body.contains("836.25") && body.contains("800"), "{body}");
}

pub(crate) const NEW: &str = r#"{"number": "2027-001", "date": "2027-01-04", "due": "2027-02-03", "order": "PO-9",
  "customer": {"name": "Atelier Noord BV", "vat": "BE0777712346", "peppol": "0208:0777712346",
    "address": {"street": "Kaai 7", "postcode": "2000", "city": "Antwerpen", "country": "BE"}},
  "lines": [{"name": "Design", "quantity": 2, "unit": "hours", "price": 50, "vatRate": 21}]}"#;

pub(crate) fn make(path: &Path) -> Value {
    step(
        "make",
        "file",
        json!({"file": {"action": "makeInvoice", "path": path, "text": "{{input.list}}",
        "invoice": {"own": {
            "supplier": "Molenbos Print BV", "supplierVat": "BE0123456749",
            "supplierStreet": "Molenbosstraat 12", "supplierPostcode": "9000",
            "supplierCity": "Gent", "supplierCountry": "BE",
            "supplierPeppol": "0208:0123456749",
            "account": "BE21 0012 3456 7803", "currency": "EUR",
        }}}}),
    )
}

#[tokio::test]
async fn a_new_invoice_is_saved_once_and_can_be_read_again() {
    let desk = Desk::new();
    let path = desk.root.join("out/2027-001.xml");
    let steps = || {
        let mut read = check("{{node.make.output}}", json!({}));
        read["config"]["file"]["invoice"] = json!({"rules": "peppol"});
        vec![make(&path), read, tell("{{node.make.summary}}")]
    };
    let status = desk.run("r1", steps(), NEW, json!({})).await;
    assert_eq!(status, RunStatus::Succeeded);
    assert_eq!(desk.text("r1", "make"), crate::paths::with_slashes(&path));
    let made: Value = serde_json::from_str(&desk.text("r1", "check")).unwrap();
    assert_eq!(made["invoices"][0]["result"], "good", "{made:#}");
    assert_eq!(made["invoices"][0]["amount"], "121.00");
    let body = &desk.bench.db.list_notifications(9, false).unwrap()[0].body;
    assert_eq!(body, "2027-001 to Atelier Noord BV, 121.00 EUR");
    let lines = desk.bench.db.list_outside_actions(&Which::default());
    let lines: Vec<_> = (lines.unwrap().into_iter())
        .filter(|line| line.kind == Kind::File)
        .collect();
    assert_eq!(lines.len(), 1);
    assert_eq!(lines[0].content, std::fs::read_to_string(&path).unwrap());

    // What is missing is said, and nothing is saved.
    let status = desk
        .run("r2", steps(), r#"{"number": "2027-002"}"#, json!({}))
        .await;
    assert_eq!(status, RunStatus::Failed);
    let error = desk.bench.row("r2", "make").error.unwrap();
    assert!(
        error.starts_with("The invoice was not made:\n- "),
        "{error}"
    );
    assert_eq!(
        std::fs::read_dir(path.parent().unwrap()).unwrap().count(),
        1
    );
}

#[tokio::test]
async fn a_rehearsal_shows_the_new_invoice_and_saves_nothing() {
    let desk = Desk::new();
    let path = desk.root.join("2027-001.xml");
    let steps = vec![make(&path), check("{{node.make.output}}", json!({}))];
    let status = desk.run("r1", steps, NEW, json!({"rehearsal": true})).await;
    assert_eq!(status, RunStatus::Succeeded);
    assert!(!path.exists());
    let about = desk.bench.row("r1", "make").structured_json;
    let about: Value = serde_json::from_str(&about).unwrap();
    let what = about["rehearsed"]["what"].as_str().unwrap();
    assert!(
        what.starts_with("Save the e-invoice “2027-001 to Atelier Noord BV, 121.00 EUR” as "),
        "{what}"
    );
    let text = about["rehearsed"]["text"].as_str().unwrap();
    assert!(text.contains("<cbc:ID>2027-001</cbc:ID>"), "{text}");
    // Nobody knows yet what the next step would read.
    let next = desk.bench.row("r1", "check").structured_json;
    assert!(next.contains("rehearsed"), "{next}");
}

#[tokio::test]
async fn an_exact_approval_shows_the_whole_invoice() {
    let desk = Desk::new();
    let path = desk.root.join("2027-001.xml");
    let gate = step("gate", "approval", json!({"message": "OK?", "exact": true}));
    let wf = flow("gate", vec![gate, make(&path)]);
    let status = desk.bench.run(&wf, "r1", NEW, json!({})).await;
    assert_eq!(status, RunStatus::Paused);
    let row = desk.bench.row("r1", "gate");
    let exact = exact_in(&row.structured_json).unwrap();
    let action = &exact.actions[0];
    assert!(!action.editable);
    assert_eq!(
        action.does,
        "Save the e-invoice “2027-001 to Atelier Noord BV, 121.00 EUR” as"
    );
    let engine = desk.bench.engine();
    let reviewed = Reviewed {
        seen: exact.seen.clone(),
        edits: Vec::new(),
        allow: Default::default(),
    };
    let next = engine
        .claim_approval("r1", true, None, Some(row.id), Some(&reviewed), wf.clone())
        .unwrap()
        .unwrap();
    engine.execute(next, "r1".into()).await;
    let run = desk.bench.db.get_run("r1").unwrap().unwrap();
    assert_eq!(run.status, RunStatus::Succeeded);
    assert_eq!(std::fs::read_to_string(&path).unwrap(), action.content);
}

#[tokio::test]
async fn a_sample_result_gives_the_same_words() {
    let desk = Desk::new();
    let shared: Value = serde_json::from_str(SHARED).unwrap();
    let sample = &shared["told"][2];
    let fixtures = json!({
        "check": [{"status": "succeeded", "stdout": sample["result"].to_string()}],
        "tell": [{"status": "succeeded", "stdout": ""}],
    });
    let steps = vec![
        check(desk.root.join("nothing.xml"), json!({})),
        tell("{{node.check.summary}}"),
    ];
    let options = json!({"dryRun": true, "fixtures": fixtures});
    let status = desk.run("r1", steps, "", options).await;
    assert_eq!(status, RunStatus::Succeeded);
    let about: Value =
        serde_json::from_str(&desk.bench.row("r1", "check").structured_json).unwrap();
    assert_eq!(about["invoicesChecked"], sample["told"]);
}

const SHARED: &str = include_str!("../../../src/test/invoice-step.json");

/// The same cases as in `invoice-step.test.ts`.
#[test]
fn both_sides_say_the_same_about_settings_and_results() {
    let shared: Value = serde_json::from_str(SHARED).unwrap();
    for pair in shared["settings"].as_array().unwrap() {
        let work: FileWork = serde_json::from_value(pair[0].clone()).unwrap();
        assert_eq!(json!(problems(&work)), pair[1], "{pair}");
    }
    for pair in shared["references"].as_array().unwrap() {
        let work: FileWork = serde_json::from_value(pair[0].clone()).unwrap();
        assert_eq!(json!(referenced(&work)), pair[1], "{pair}");
    }
    for case in shared["told"].as_array().unwrap() {
        let told = einvoice::told(&case["result"].to_string());
        assert_eq!(json!(told), case["told"]);
    }
    for pair in shared["lists"].as_array().unwrap() {
        assert_eq!(json!(listed(pair[0].as_str().unwrap())), pair[1], "{pair}");
    }
}

/// A stand-in for a service of the network. It answers each request with the
/// next text, or hangs up when that is empty, and keeps what it got.
fn service(
    answers: Vec<(&'static str, &'static str)>,
) -> (String, std::thread::JoinHandle<Vec<String>>) {
    use std::io::{BufRead, BufReader, Read, Write};
    let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let base = format!("http://{}", listener.local_addr().unwrap());
    let served = std::thread::spawn(move || {
        let mut seen = Vec::new();
        for (status, body) in answers {
            let (stream, _) = listener.accept().unwrap();
            let mut reader = BufReader::new(stream.try_clone().unwrap());
            let mut head = String::new();
            while !head.ends_with("\r\n\r\n") {
                assert!(reader.read_line(&mut head).unwrap() > 0);
            }
            let long = (head.to_lowercase().lines())
                .find_map(|line| line.strip_prefix("content-length: ")?.parse().ok())
                .unwrap_or(0);
            let mut sent = vec![0; long];
            reader.read_exact(&mut sent).unwrap();
            seen.push(head + &String::from_utf8(sent).unwrap());
            if !status.is_empty() {
                let long = body.len();
                let answer = format!("HTTP/1.1 {status}\r\nConnection: close\r\nContent-Type: application/json\r\nContent-Length: {long}\r\n\r\n{body}");
                (&stream).write_all(answer.as_bytes()).unwrap();
            }
        }
        seen
    });
    (base, served)
}

const PEPPOL: &str = "urn:cen.eu:en16931:2017#compliant#urn:fdc:peppol.eu:2017:poacc:billing:3.0";

fn send(desk: &Desk, base: &str, file: &Path, key: &str) -> Value {
    let host = "127.0.0.1".to_string();
    crate::keys::save(&desk.bench.db, key, Some("secret-of-the-service"), &[host]).unwrap();
    let content = json!({
        "sender": "{{invoice.sender}}", "recipient": "{{invoice.receiver}}",
        "processType": "{{invoice.process}}", "documentType": "{{invoice.documentType}}",
        "fileContent": "{{invoice.base64}}", "xml": "{{invoice.xml}}",
    });
    step(
        "send",
        "http",
        json!({"http": {
            "method": "post", "url": format!("{base}/message"), "invoice": file,
            "headers": [{"name": "Idempotency-Key", "value": "{{invoice.fingerprint}}"}],
            "body": {"type": "json", "text": content.to_string()},
            "auth": {"type": "header", "key": key, "name": "X-Api-Key"},
        }}),
    )
}

fn sent(desk: &Desk) -> Vec<crate::actions::Action> {
    let all = desk.bench.db.list_outside_actions(&Which::default());
    (all.unwrap().into_iter())
        .filter(|line| line.kind == Kind::Web)
        .collect()
}

#[tokio::test]
async fn an_e_invoice_is_checked_sent_and_never_sent_again() {
    let desk = Desk::new();
    let file = desk.put("2026-0417.xml", samples::UBL);
    let (base, served) = service(vec![("200 OK", r#"{"id":"msg-77","folder":"outbox"}"#)]);
    let steps = || {
        vec![
            send(&desk, &base, &file, "peppol-one"),
            tell("{{node.send.output}}"),
        ]
    };
    // A rehearsal shows it and sends nothing.
    let status = desk
        .run("r0", steps(), "", json!({"rehearsal": true}))
        .await;
    assert_eq!(status, RunStatus::Succeeded);
    let about: Value = serde_json::from_str(&desk.bench.row("r0", "send").structured_json).unwrap();
    let what = about["rehearsed"]["what"].as_str().unwrap();
    assert!(
        what.starts_with("Send the e-invoice 2026-0417 to "),
        "{what}"
    );

    let status = desk.run("r1", steps(), "", json!({})).await;
    assert_eq!(
        status,
        RunStatus::Succeeded,
        "{:?}",
        desk.bench.row("r1", "send")
    );
    let lines = sent(&desk);
    assert_eq!(lines.len(), 1);
    assert_eq!(
        (lines[0].state, &*lines[0].external_id),
        (State::Confirmed, "msg-77")
    );
    assert!(
        lines[0].title.starts_with("2026-0417 to "),
        "{}",
        lines[0].title
    );
    // The same file in another run: nothing goes out, and the answer stays.
    let status = desk.run("r2", steps(), "", json!({})).await;
    assert_eq!(status, RunStatus::Succeeded);
    assert_eq!(sent(&desk).len(), 1);
    let row = desk.bench.row("r2", "send");
    assert!(row.stdout.contains("msg-77"), "{}", row.stdout);
    assert!(row.stderr.contains("not done again"), "{}", row.stderr);

    let got = served.join().unwrap().remove(0);
    let (head, body) = got.split_once("\r\n\r\n").unwrap();
    assert!(head.contains("x-api-key: secret-of-the-service"), "{head}");
    assert!(
        head.contains(&format!("idempotency-key: {}", lines[0].revision)),
        "{head}"
    );
    let body: Value = serde_json::from_str(body).unwrap();
    assert_eq!(body["xml"], samples::UBL);
    let coded = crate::web_request::base64(samples::UBL.as_bytes());
    assert_eq!(body["fileContent"], json!(coded));
    assert_eq!(body["sender"], "0208:0123456749");
    assert_eq!(
        body["processType"],
        "cenbii-procid-ubl::urn:fdc:peppol.eu:2017:poacc:billing:01:1.0"
    );
    assert_eq!(
        body["documentType"],
        json!(format!("busdox-docid-qns::urn:oasis:names:specification:ubl:schema:xsd:Invoice-2::Invoice##{PEPPOL}::2.1"))
    );
    // The key is nowhere in what stays.
    assert!(!format!("{lines:?} {row:?}").contains("secret-of-the-service"));
}

#[tokio::test]
async fn an_invoice_that_breaks_a_rule_is_not_sent() {
    let desk = Desk::new();
    // Nobody listens there, so a request would say something else.
    let base = "http://127.0.0.1:9";
    let wrong = samples::changed(samples::UBL, &[(">984.86<", ">985.86<")]);
    let cases = [
        ("a.xml", wrong.as_str(), "(BR-CO-15)"),
        ("b.xml", samples::FACTUR_X, "Make it as a UBL file."),
        ("c.xml", "<html/>", "not an e-invoice"),
    ];
    for (name, content, why) in cases {
        let file = desk.put(name, content);
        let steps = vec![send(&desk, base, &file, "peppol-two")];
        let status = desk.run(name, steps, "", json!({})).await;
        assert_eq!(status, RunStatus::Failed);
        let error = desk.bench.row(name, "send").error.unwrap();
        assert!(error.contains(why), "{error}");
    }
    assert!(sent(&desk).is_empty());
}

#[tokio::test]
async fn an_e_invoice_with_a_lost_answer_is_not_sent_by_another_run_either() {
    let desk = Desk::new();
    let file = desk.put("a.xml", samples::UBL);
    let (base, served) = service(vec![("", ""), ("200 OK", r#"{"InboxItemID":42}"#)]);
    let steps = || vec![send(&desk, &base, &file, "peppol-three")];
    assert_eq!(
        desk.run("r1", steps(), "", json!({})).await,
        RunStatus::Failed
    );
    assert_eq!(sent(&desk)[0].state, State::Uncertain);
    assert_eq!(
        desk.run("r2", steps(), "", json!({})).await,
        RunStatus::Failed
    );
    let error = desk.bench.row("r2", "send").error.unwrap();
    assert!(
        error.contains("nobody can tell whether this already happened"),
        "{error}"
    );
    assert_eq!(sent(&desk).len(), 1);
    // The person looked: it is not there.
    let id = sent(&desk)[0].id;
    desk.bench
        .db
        .close_action(id, &crate::actions::End::not_there())
        .unwrap();
    let status = desk.run("r3", steps(), "", json!({})).await;
    assert_eq!(status, RunStatus::Succeeded);
    assert_eq!(sent(&desk)[0].external_id, "42");
    assert_eq!(served.join().unwrap().len(), 2);
}

#[tokio::test]
async fn an_approval_holds_for_this_file_only() {
    let desk = Desk::new();
    let file = desk.put("a.xml", samples::UBL);
    let (base, served) = service(vec![("200 OK", "{}")]);
    let gate = step("gate", "approval", json!({"message": "OK?", "exact": true}));
    let wf = flow("gate", vec![gate, send(&desk, &base, &file, "peppol-four")]);
    let engine = desk.bench.engine();
    let status = desk.bench.run(&wf, "r1", "", json!({})).await;
    assert_eq!(status, RunStatus::Paused);
    let approve = |row: &crate::db::StoredNodeResult| {
        let exact = exact_in(&row.structured_json).unwrap();
        let reviewed = Reviewed {
            seen: exact.seen,
            edits: Vec::new(),
            allow: Default::default(),
        };
        engine.claim_approval("r1", true, None, Some(row.id), Some(&reviewed), wf.clone())
    };
    let row = desk.bench.row("r1", "gate");
    let action = exact_in(&row.structured_json).unwrap().actions.remove(0);
    assert_eq!(action.does, "Send an e-invoice with a POST request");
    assert!(!action.editable);
    assert!(action.title.unwrap().starts_with("2026-0417 to "));
    // Another file under the same name while the approval waits.
    let other = samples::changed(
        samples::UBL,
        &[("<cbc:ID>2026-0417</cbc:ID>", "<cbc:ID>2026-0999</cbc:ID>")],
    );
    desk.put("a.xml", &other);
    let next = approve(&row).unwrap().unwrap();
    engine.execute(next, "r1".into()).await;
    let run = desk.bench.db.get_run("r1").unwrap().unwrap();
    assert_eq!(run.status, RunStatus::Paused);
    assert!(sent(&desk).is_empty());
    // It asks again, with the new number.
    let row = desk.bench.row("r1", "gate");
    let next = approve(&row).unwrap().unwrap();
    engine.execute(next, "r1".into()).await;
    let run = desk.bench.db.get_run("r1").unwrap().unwrap();
    assert_eq!(run.status, RunStatus::Succeeded);
    assert!(sent(&desk)[0].title.starts_with("2026-0999 to "));
    let got = served.join().unwrap();
    assert!(got[0].contains("2026-0999"));
}

/// One step sends two e-invoices, one after the other. Each keeps its answer.
#[tokio::test]
async fn an_invoice_that_was_sent_before_has_its_own_receipt() {
    let desk = Desk::new();
    let a = desk.put("a.xml", samples::UBL);
    let other = samples::changed(
        samples::UBL,
        &[("<cbc:ID>2026-0417</cbc:ID>", "<cbc:ID>2026-0418</cbc:ID>")],
    );
    let b = desk.put("b.xml", &other);
    let (base, served) = service(vec![
        ("200 OK", r#"{"id":"A123"}"#),
        ("200 OK", r#"{"id":"B456"}"#),
    ]);
    let once = |run: &'static str, file: &Path| {
        let steps = vec![send(&desk, &base, file, "peppol-loop")];
        async { desk.run(run, steps, "", json!({})).await }
    };
    let change = |sql: &str| {
        let conn = desk.bench.db.connection().unwrap();
        conn.execute_batch(sql).unwrap();
    };
    assert_eq!(once("r1", &a).await, RunStatus::Succeeded);
    assert_eq!(once("r2", &b).await, RunStatus::Succeeded);
    // As when both went through one step of one run.
    change(
        "UPDATE outside_actions SET run_id = 'r1', visit = 2 WHERE run_id = 'r2';
         UPDATE node_results SET run_id = 'r1' WHERE run_id = 'r2';",
    );
    assert_eq!(once("r3", &a).await, RunStatus::Succeeded);
    let row = desk.bench.row("r3", "send");
    assert!(row.stdout.contains("A123"), "{}", row.stdout);
    // An answer that nobody can match is not taken from another invoice.
    change(
        "UPDATE node_results SET structured_json = json_remove(structured_json, '$.sent', '$.doneBefore');",
    );
    assert_eq!(once("r4", &a).await, RunStatus::Succeeded);
    let row = desk.bench.row("r4", "send");
    assert!(!row.stdout.contains("B456"), "{}", row.stdout);
    assert!(
        row.stderr
            .contains("Its answer from then is not known here"),
        "{}",
        row.stderr
    );
    served.join().unwrap();
}
