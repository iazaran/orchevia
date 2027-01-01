//! The made-up examples of the templates: where they come from, and that they
//! give the same for everybody who tests them.

use super::*;
use crate::agents::AgentProfile;
use crate::db::RunStatus;
use crate::exact::Reviewed;
use crate::examples::{Allowed, Example, Outcome, Verdict};
use crate::language::{Language, SETTING};
use crate::plain_steps_tests::Bench;
use crate::templates::instantiate;
use serde_json::json;
use std::os::unix::fs::PermissionsExt;
use std::path::Path;

#[path = "business_samples.rs"]
mod business;

/// The day of the examples, so that they never depend on today.
const DAY: &str = "2026-12-14T09:00:00Z";

#[derive(Default)]
struct Case {
    name: &'static str,
    inputs: Vec<(&'static str, &'static str)>,
    /// What the AI answers when these words are in its question.
    answers: Vec<(&'static str, &'static str)>,
    /// The change of a pull request.
    diff: &'static str,
    /// Tables that the person chose, by their names.
    files: Vec<(&'static str, &'static str)>,
}

const SHIPPING: &str = "diff --git a/shipping.py b/shipping.py
--- a/shipping.py
+++ b/shipping.py
@@ -1,4 +1,4 @@
 def shipping(total):
     \"\"\"Orders of 100 or more ship for free.\"\"\"
-    return 0 if total > 150 else 7.5
+    return 0 if total > 100 else 7.5
";
const CORRECTED: &str = "diff --git a/shipping.py b/shipping.py
--- a/shipping.py
+++ b/shipping.py
@@ -1,4 +1,4 @@
 def shipping(total):
     \"\"\"Orders of 100 or more ship for free.\"\"\"
-    return 0 if total > 150 else 7.5
+    return 0 if total >= 100 else 7.5
";
const FAST: &str = "Report each problem as a ```finding block";
const DEEP: &str = "Deep review of pull request";

fn reviews() -> Vec<Case> {
    let number = vec![("prNumber", "42")];
    vec![
        Case {
            name: "Two reviewers disagree about orders of exactly 100",
            inputs: number.clone(),
            answers: vec![
                (DEEP, "```finding\nseverity: P1\nfile: shipping.py\nline: 3\ntitle: Orders of exactly 100 still pay for shipping\nexplanation: The text above says that orders of 100 or more ship for free, but `total > 100` leaves out 100. 99 pays, 100 pays, 101 is free.\nfix: Use `total >= 100` and test 99, 100 and 101.\n```"),
                (FAST, "I found nothing to report. The new limit is 100, as the text says."),
            ],
            diff: SHIPPING,
            ..Case::default()
        },
        Case {
            name: "The corrected change has nothing to report",
            inputs: number.clone(),
            answers: vec![
                (DEEP, "I found nothing to report. 99 pays for shipping, 100 and 101 are free, as the text says."),
                (FAST, "I found nothing to report."),
            ],
            diff: CORRECTED,
            ..Case::default()
        },
        Case {
            name: "Only a small remark, so no comment",
            inputs: number,
            answers: vec![
                (DEEP, "```finding\nseverity: P3\nfile: shipping.py\nline: 3\ntitle: The price of shipping has no name\nexplanation: 7.5 stands in the middle of the line.\nfix: Give it a name at the top of the file.\n```"),
                (FAST, "I found nothing to report."),
            ],
            diff: CORRECTED,
            ..Case::default()
        },
    ]
}

/// C1 to C6: a new one, its copy, another supplier with the same number, a
/// missing total, German numbers and a revised invoice.
const SIX: &str = r#"[
 {"date": "2026-12-10", "supplier": "Blue Harbor", "number": "INV-7", "amount": "120.00", "currency": "EUR", "due": "2027-01-10", "file": "harbor-7.pdf"},
 {"date": "2026-12-10", "supplier": "Blue Harbor", "number": "INV-7", "amount": "120.00", "currency": "EUR", "due": "2027-01-10", "file": "harbor-7 (forwarded).pdf"},
 {"date": "2026-12-10", "supplier": "Pine Studio", "number": "INV-7", "amount": "120.00", "currency": "EUR", "due": "", "file": "pine-7.pdf"},
 {"date": "2026-12-11", "supplier": "Blue Harbor", "number": "INV-8", "amount": "", "currency": "EUR", "due": "", "file": "harbor-8.pdf"},
 {"date": "2026-12-12", "supplier": "Pine Studio", "number": "INV-9", "amount": "1.250,50", "currency": "EUR", "due": "", "file": "pine-9.pdf"},
 {"date": "2026-12-10", "supplier": "Blue Harbor", "number": "INV-7", "amount": "135.00", "currency": "EUR", "due": "2027-01-10", "file": "harbor-7 (revised).pdf"}
]"#;

fn invoices() -> Vec<Case> {
    let find = "Find the invoices and receipts";
    vec![
        Case {
            name: "Six invoices: one twice, one without a total, one revised",
            inputs: vec![
                ("mailFrom", "Marta Lind <marta@blue-harbor.example>"),
                ("mailSubject", "Invoices of December"),
                ("mailText", "Hello, here are the invoices of this month. One of them is a corrected one. Marta"),
                ("mailFiles", "[\"harbor-7.pdf\", \"harbor-7 (forwarded).pdf\", \"pine-7.pdf\", \"harbor-8.pdf\", \"pine-9.pdf\", \"harbor-7 (revised).pdf\"]"),
            ],
            answers: vec![(find, SIX)],
            diff: "",
            ..Case::default()
        },
        Case {
            name: "A day that can mean two days",
            inputs: vec![
                ("mailFrom", "Olive Press <office@olive-press.example>"),
                ("mailSubject", "Invoice 2026-31"),
                ("mailText", "Invoice 2026-31 of 03/04/2026: 86.40 EUR. Thank you for your order."),
                ("mailFiles", "[]"),
            ],
            answers: vec![(find, r#"[{"date": "03/04/2026", "supplier": "Olive Press", "number": "2026-31", "amount": "86.40", "currency": "EUR", "due": "", "file": ""}]"#)],
            diff: "",
            ..Case::default()
        },
        Case {
            name: "A mail without an invoice",
            inputs: vec![
                ("mailFrom", "Pine Studio <hello@pine-studio.example>"),
                ("mailSubject", "Our invoice address changes"),
                ("mailText", "From January on, please write to our new address: Mill Lane 4."),
                ("mailFiles", "[]"),
            ],
            answers: vec![(find, "[]")],
            diff: "",
            ..Case::default()
        },
    ]
}

const HOUSE: &str = "We are Harbor House, a small hotel in Porto. Check-in is from 3 pm to 11 pm. Check-out is until 11 am. Parking is free in front of the house. Breakfast costs 9 EUR per person. I sign with Ana.";

fn replies() -> Vec<Case> {
    let (sort, write) = (
        "answer with one word only",
        "Write a reply to the mail below",
    );
    vec![
        Case {
            name: "A question that your facts answer",
            inputs: vec![
                ("mailFrom", "Noor Haddad <noor@example.test>"),
                ("mailSubject", "Parking and late arrival"),
                ("mailText", "Hello, is parking free at your place, and how late can we check in? Noor"),
                ("about", HOUSE),
            ],
            answers: vec![
                (sort, "REPLY"),
                (write, "Dear Noor,\n\nThank you for your message. Parking is free in front of the house, and you can check in until 11 pm.\n\nKind regards,\nAna"),
            ],
            diff: "",
            ..Case::default()
        },
        Case {
            name: "A discount that nobody confirmed",
            inputs: vec![
                ("mailFrom", "Tom Becker <tom@example.test>"),
                ("mailSubject", "Family rooms in May"),
                ("mailText", "Hi, we are two adults and three children. Is there a discount for families? Tom"),
                ("about", HOUSE),
            ],
            answers: vec![
                (sort, "REPLY"),
                (write, "Dear Tom,\n\nHow nice that you want to come with your family. Families get 20% off, and parking is free.\n\nKind regards,\nAna"),
            ],
            diff: "",
            ..Case::default()
        },
        Case {
            name: "A cancelled booking and a refund that nobody confirmed",
            inputs: vec![
                ("mailFrom", "Lea Moreau <lea@example.test>"),
                ("mailSubject", "Please cancel my booking"),
                ("mailText", "Bonjour, I have to cancel my stay from 9 to 11 January. Do I get my money back? Lea Moreau"),
                ("about", HOUSE),
            ],
            answers: vec![
                (sort, "URGENT"),
                (write, "Dear Lea,\n\nWe are sorry that you cannot come. You will get a full refund within 5 days.\n\nKind regards,\nAna"),
            ],
            diff: "",
            ..Case::default()
        },
        Case {
            name: "A price that your facts do not have",
            inputs: vec![
                ("mailFrom", "Ines Duarte <ines@example.test>"),
                ("mailSubject", "A room with a view"),
                ("mailText", "Hello, what does a room with a view of the sea cost, and do you have breakfast? Ines"),
                ("about", HOUSE),
            ],
            answers: vec![
                (sort, "REPLY"),
                (write, "Dear Ines,\n\nA room with a view of the sea costs 95 EUR a night. Breakfast costs 9 EUR per person.\n\nKind regards,\nAna"),
            ],
            diff: "",
            ..Case::default()
        },
        Case {
            name: "A newsletter that needs no answer",
            inputs: vec![
                ("mailFrom", "Hotel News <news@hotel-news.example>"),
                ("mailSubject", "Ten ideas for your breakfast room"),
                ("mailText", "This week: fresh bread, better coffee and quieter chairs."),
                ("about", HOUSE),
            ],
            answers: vec![(sort, "NOTHING")],
            diff: "",
            ..Case::default()
        },
    ]
}

fn cases(template: &str) -> Vec<Case> {
    match template {
        "review-pr" => reviews(),
        "mail-invoices" => invoices(),
        "mail-replies" => replies(),
        other => business::cases(other),
    }
}

/// The templates with made-up examples.
fn with_samples() -> Vec<&'static str> {
    let first = ["review-pr", "mail-invoices", "mail-replies"];
    first.into_iter().chain(business::WITH_SAMPLES).collect()
}

fn script(path: &Path, text: &str) {
    std::fs::create_dir_all(path.parent().unwrap()).unwrap();
    std::fs::write(path, text).unwrap();
    std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o755)).unwrap();
}

/// An AI that answers by the words of its question.
fn stand_in(bench: &Bench, dir: &Path) {
    let cli = dir.join("stand-in/claude");
    script(
        &cli,
        r#"#!/usr/bin/env python3
import json, os, sys
asked = sys.stdin.read()
here = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
for words, answer in json.load(open(os.path.join(here, "answers.json"))):
    if words in asked:
        print(json.dumps({"type": "result", "is_error": False, "result": answer}))
        sys.exit(0)
sys.stderr.write("Nobody told me what to say to this.\n")
sys.exit(1)
"#,
    );
    let profile: AgentProfile = serde_json::from_value(json!({
        "id": "writer", "name": "Writer", "adapter": "claude", "executable": cli,
        "permissionLevel": "cliSettings",
    }))
    .unwrap();
    bench.db.upsert_agent_profile(&profile).unwrap();
}

const GITHUB: &str = r#"#!/usr/bin/env python3
import json, os, sys
here = os.path.dirname(os.path.abspath(__file__))
args = sys.argv[1:]
if args[:2] == ["pr", "diff"]:
    sys.stdout.write(open(os.path.join(here, "diff")).read())
elif args[:2] == ["pr", "view"]:
    print(json.dumps({"number": 42, "title": "Free shipping from 100", "state": "OPEN",
        "author": {"login": "ana"}, "headRefName": "shipping", "baseRefName": "main",
        "headRefOid": "a" * 40, "url": "https://github.com/acme/shop/pull/42",
        "isDraft": False, "reviewRequests": [], "labels": [], "reviews": [], "comments": [],
        "files": [{"path": "shipping.py", "additions": 1, "deletions": 1}]}))
elif args[:2] == ["auth", "status"]:
    print("Logged in to github.com account reviewer (keyring)")
elif args[:2] == ["pr", "comment"]:
    print("https://github.com/acme/shop/pull/42#issuecomment-1")
else:
    sys.stderr.write("HTTP 404: Not Found\n"); sys.exit(1)
"#;

/// The template as somebody uses it, with one AI for every step.
fn used(bench: &Bench, id: &str) -> Workflow {
    let templates = builtin_templates();
    let template = templates.iter().find(|one| one.id == id).unwrap();
    let nodes = template.workflow.nodes.iter();
    let roles = nodes
        .filter_map(|node| node.config.agent_role.clone())
        .map(|role| (role, "writer".to_string()))
        .collect();
    let workflow = instantiate(template, &roles, true).unwrap().workflow;
    bench.db.upsert_workflow(&workflow).unwrap();
    workflow
}

/// Run a case for real with the stand-ins, and keep it as an example of the
/// template.
async fn sample(template: &str, case: &Case, github: &Path) -> Sample {
    let bench = Bench::new();
    let dir = tempfile::tempdir().unwrap();
    stand_in(&bench, dir.path());
    let answers = serde_json::to_string(&case.answers).unwrap();
    std::fs::write(dir.path().join("answers.json"), answers).unwrap();
    std::fs::write(github.join("diff"), case.diff).unwrap();
    let folder = dir.path().join("work");
    std::fs::create_dir(&folder).unwrap();
    let git = |args: &[&str]| crate::git::git(folder.to_str().unwrap(), args, 10).unwrap();
    git(&["init", "-q", "-b", "main"]);
    git(&["remote", "add", "origin", "git@github.com:acme/shop.git"]);

    for (name, text) in &case.files {
        std::fs::write(folder.join(name), text).unwrap();
    }

    let mut workflow = used(&bench, template);
    let defaults = workflow.defaults.get_or_insert_with(Default::default);
    defaults.repo_dir = Some(folder.to_string_lossy().into_owned());
    bench.db.upsert_workflow(&workflow).unwrap();
    let inputs: HashMap<String, String> = (case.inputs.iter())
        .map(|(name, value)| ((*name).to_string(), (*value).to_string()))
        .collect();
    let engine = bench.engine();
    engine.start_run(&workflow, "once", &inputs).unwrap();
    bench
        .db
        .connection()
        .unwrap()
        .execute("UPDATE runs SET started_at = ?1", [DAY])
        .unwrap();
    engine.execute(workflow.clone(), "once".into()).await;
    let status = || bench.db.get_run("once").unwrap().unwrap().status;
    if status() == RunStatus::Paused {
        let rows = bench.db.list_node_results("once").unwrap();
        let asked = rows
            .iter()
            .rev()
            .find(|row| row.status == "paused")
            .unwrap();
        let exact = crate::exact::exact_in(&asked.structured_json).unwrap();
        // Somebody looked at what no source says, and knows that it is right.
        let allow = (exact.actions.iter())
            .flat_map(|action| {
                let open = action.checks.iter().flat_map(|check| {
                    let of_check = |one| (check.node_id.clone(), one);
                    check.open().into_iter().map(of_check)
                });
                open.map(|(check, one)| crate::fact_check::Allow {
                    node_id: action.node_id.clone(),
                    check,
                    key: one.key,
                    note: "I know that this is right.".into(),
                })
            })
            .collect();
        let yes = Reviewed {
            seen: exact.seen,
            edits: Vec::new(),
            allow,
        };
        let next = engine
            .claim_approval(
                "once",
                true,
                None,
                Some(asked.id),
                Some(&yes),
                workflow.clone(),
            )
            .unwrap();
        engine.execute(next.unwrap(), "once".into()).await;
    }
    let rows = bench.db.list_node_results("once").unwrap();
    assert_eq!(status(), RunStatus::Succeeded, "{}: {rows:#?}", case.name);

    let mut example = engine.keep_example("once").unwrap();
    example.name = case.name.into();
    example.at = DAY.parse().unwrap();
    example.zone = Some(0);
    example.invented = true;
    let example = bench.db.save_example(example).unwrap();
    // The same as in a file for others, with the steps of the template.
    let mut sample = crate::routine::pack::sample(&engine, &workflow, &workflow, &example)
        .await
        .unwrap();
    let templates = builtin_templates();
    let template = templates.iter().find(|one| one.id == template).unwrap();
    let steps: HashMap<&str, &str> = (template.workflow.nodes.iter())
        .zip(&workflow.nodes)
        .map(|(old, new)| (&*new.id, &*old.id))
        .collect();
    for answer in &mut sample.answers {
        answer.step = steps[&*answer.step].into();
    }
    for act in &mut sample.expected.actions {
        act.node_id = steps[&*act.node_id].into();
    }
    sample
}

/// What a job of rules says about these tables.
async fn said(template: &str, files: &[(&'static str, &'static str)]) -> String {
    let case = Case {
        name: "made up",
        files: files.to_vec(),
        inputs: match template {
            "payments-match" => vec![("table", "Table.csv"), ("payments", "Bank.csv")],
            _ => vec![("table", "Table.csv")],
        },
        ..Case::default()
    };
    let nowhere = tempfile::tempdir().unwrap();
    let made = sample(template, &case, nowhere.path()).await;
    let said = made.expected.actions.iter().map(|act| act.text.clone());
    said.collect::<Vec<_>>().join("\n")
}

fn part<'a>(text: &'a str, from: &str, to: &str) -> &'a str {
    let rest = text.split_once(from).unwrap().1;
    rest.split_once(to).unwrap().0.trim()
}

#[tokio::test]
async fn a_payment_is_sure_only_for_a_clear_invoice_in_the_same_currency() {
    let table = "Invoice,Customer,Amount,Paid\nINV-123,Ada Lind,EUR 100,\nINV-124,Tom Becker,EUR 100,disputed\nINV-125,Lea Moreau,EUR 80,\nINV-126,Noor Haddad,EUR 60,\n";
    let bank = "Date,Amount,Description\n2026-12-10,USD 100,INV-123\n2026-12-10,EUR 100,INV-124\n2026-12-11,EUR 80,INV-125\n2026-12-11,60,INV-126\n";
    let text = said(
        "payments-match",
        &[("Table.csv", table), ("Bank.csv", bank)],
    )
    .await;
    let sure = part(&text, "Sure:", "Look at these yourself:");
    // The app speaks English here, so its dates and amounts are written so.
    assert_eq!(
        sure, "- 11 December 2026, 80 EUR: INV-125, Lea Moreau",
        "{text}"
    );
    let look = part(&text, "Look at these yourself:", "No open invoice");
    assert!(
        look.contains("100 USD, “INV-123”. Only a part fits"),
        "{look}"
    );
    assert!(
        look.contains("“INV-124” fits, but it is not clear itself"),
        "{look}"
    );
    assert!(
        look.contains("“INV-126” fits, but it is not clear whether"),
        "{look}"
    );
}

#[tokio::test]
async fn a_renamed_column_makes_no_reminder_for_a_paid_invoice() {
    let table = "Invoice,Customer,Email,Amount,Due,Settled\nINV-1,Ada Lind,ada@example.test,75.00 EUR,2026-01-05,yes\n";
    let text = said("payment-reminders", &[("Table.csv", table)]).await;
    assert!(text.contains("No invoice is late."), "{text}");
    assert!(
        text.contains("INV-1 Ada Lind: “paid” is missing: nothing here is called “Paid”."),
        "{text}"
    );
}

/// Nobody gets a reminder to pay a credit note, and the result says that it was
/// left out.
#[tokio::test]
async fn a_credit_note_gets_no_reminder() {
    let table = "Invoice;Customer;Email;Amount;Due;Paid\nINV-1;Ada Lind;ada@example.test;75,00 EUR;2026-01-05;\nCN-2;Tom Becker;tom@example.test;-121,00 EUR;2026-01-05;\nINV-3;Blue Harbor;;0,00;2026-01-05;\nCN-4;Tom Becker;tom@example.test;-5,00 EUR;2099-01-05;\n";
    let text = said("payment-reminders", &[("Table.csv", table)]).await;
    assert!(text.contains("Late: 1\n"), "{text}");
    assert!(
        text.contains("(a credit note or an amount of zero): 2\n"),
        "{text}"
    );
    assert!(text.contains("INV-1: 75.00 EUR, "), "{text}");
    for gone in ["CN-2", "INV-3", "CN-4"] {
        assert!(!text.contains(gone), "{gone}: {text}");
    }
}

/// `1.234` can be 1234. In front of a customer it would be 1,000 times too small.
#[tokio::test]
async fn a_reminder_never_shows_an_amount_that_can_mean_two_things() {
    let table = "Invoice,Customer,Email,Amount,Due,Paid\nINV-1,Ada Lind,ada@example.test,1.234,2026-01-05,\nINV-2,Tom Becker,tom@example.test,\"1.234,50\",2026-01-05,\n";
    let text = said("payment-reminders", &[("Table.csv", table)]).await;
    let drafts = part(&text, "Late:", "What needs a look:");
    assert!(!drafts.contains("INV-1"), "{text}");
    assert!(drafts.contains("INV-2: 1,234.50, "), "{text}");
    let look = text.split_once("What needs a look:").unwrap().1;
    assert!(
        look.contains("INV-1 Ada Lind: “amount” is not clear"),
        "{text}"
    );
}

/// Whatever column says that an invoice is paid, its customer gets no reminder.
#[tokio::test]
async fn an_invoice_that_is_paid_in_any_column_never_gets_a_reminder() {
    // For each invoice: `Paid`, `Status`, `Betaald`, and what happens to it.
    let rows = [
        ("", "No", "Yes", "look"),
        ("", "open", "ja", "look"),
        ("No", "", "Yes", "look"),
        ("no", "bezahlt", "", "look"),
        ("", "betaald", "", "look"),
        ("", "payé", "", "look"),
        ("", "bezahlt", "", "look"),
        ("", "pagado", "", "look"),
        ("", "Cancelled", "", "look"),
        ("", "pagado", "no", "look"),
        ("Yes", "open", "", "nothing"),
        ("", "No", "", "reminder"),
        ("", "open", "nee", "reminder"),
        ("", "impayé", "", "reminder"),
        ("no", "offen", "no", "reminder"),
        ("", "", "", "reminder"),
    ];
    let line = |at: usize, cells: &str| {
        format!("INV-{at}A,Ada Lind,ada@example.test,EUR 10,2026-01-05,{cells}\n")
    };
    let mut table = "Invoice,Customer,Email,Amount,Due,Paid,Status,Betaald\n".to_string();
    for (at, (paid, status, betaald, _)) in rows.iter().enumerate() {
        table.push_str(&line(at, &format!("{paid},{status},{betaald}")));
    }
    let check = |text: &str, at: usize, wanted: &str| {
        let number = format!("INV-{at}A");
        let drafts = text.split_once("What needs a look:").unwrap().0;
        let look = part(text, "What needs a look:", "Read each one");
        let found = match (drafts.contains(&number), look.contains(&number)) {
            (true, false) => "reminder",
            (false, true) => "look",
            (false, false) => "nothing",
            (true, true) => "both",
        };
        assert_eq!(found, wanted, "{number}: {text}");
    };
    let text = said("payment-reminders", &[("Table.csv", table.leak())]).await;
    for (at, (.., wanted)) in rows.iter().enumerate() {
        check(&text, at, wanted);
    }
    // A table that has no column `Paid`.
    let rows = [
        ("No", "Yes", "look"),
        ("open", "nee", "reminder"),
        ("pagado", "", "nothing"),
        ("payé", "ja", "nothing"),
        ("Cancelled", "nee", "look"),
    ];
    let mut table = "Invoice,Customer,Email,Amount,Due,Status,Betaald\n".to_string();
    for (at, (status, betaald, _)) in rows.iter().enumerate() {
        table.push_str(&line(at, &format!("{status},{betaald}")));
    }
    let text = said("payment-reminders", &[("Table.csv", table.leak())]).await;
    for (at, (.., wanted)) in rows.iter().enumerate() {
        check(&text, at, wanted);
    }
}

/// The reasons of a list step are for people and in their language. Steps that
/// need them compare `match`, or ask whether there is one at all. And a text for
/// people has only amounts and dates that somebody read for sure.
#[test]
fn no_template_compares_a_reason_or_writes_an_amount_that_nobody_read() {
    use crate::data::{DataOp, DataTest};
    use crate::pick::{Shape, Writing};
    let mut picked = 0;
    for template in crate::templates::builtin_templates() {
        for node in &template.workflow.nodes {
            let Some(data) = &node.config.data else {
                continue;
            };
            let at = format!("{}, {}", template.id, node.id);
            for op in &data.changes {
                match op {
                    DataOp::Keep { field, test, .. } if ["why", "problems"].contains(&&**field) => {
                        let asks = matches!(test, DataTest::Empty | DataTest::NotEmpty);
                        assert!(asks, "{at} compares “{field}”");
                    }
                    DataOp::Match(found) => {
                        let mut names =
                            found.pairs.iter().flat_map(|pair| [&pair.own, &pair.other]);
                        assert!(
                            !names.any(|name| name == "why" || name == "problems"),
                            "{at}"
                        );
                    }
                    DataOp::Pick(picks) => {
                        for pick in &picks.values {
                            let is_read =
                                matches!(pick.shape, Shape::Number | Shape::Money | Shape::Date);
                            picked += usize::from(is_read);
                            assert!(
                                !is_read || pick.write == Writing::Plain,
                                "{at}: {}",
                                pick.name
                            );
                        }
                    }
                    _ => {}
                }
            }
        }
    }
    assert!(picked > 10);
}

/// Writes the examples again after a change of a template.
#[tokio::test]
#[ignore = "writes src/lib/template-samples.json"]
// One test at a time names the stand-in for `gh`.
#[allow(clippy::await_holding_lock)]
async fn write_template_samples() {
    let _alone = crate::github::gh_bin_test_lock();
    // No step may reach the real GitHub. Orchevia looks up the places of
    // programs once, so this stand-in comes first and stays there.
    let github = tempfile::tempdir().unwrap();
    let gh = github.path().join("gh");
    script(&gh, GITHUB);
    std::env::set_var("ORCHEVIA_GH_BIN", &gh);
    let path = std::env::var_os("PATH").unwrap_or_default();
    let first = std::iter::once(github.path().to_path_buf());
    let places = first.chain(std::env::split_paths(&path));
    std::env::set_var("PATH", std::env::join_paths(places).unwrap());
    let mut all: BTreeMap<&str, Vec<Sample>> = BTreeMap::new();
    for template in with_samples() {
        for case in cases(template) {
            let made = sample(template, &case, github.path()).await;
            all.entry(template).or_default().push(made);
        }
    }
    std::env::remove_var("ORCHEVIA_GH_BIN");
    let path = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../src/lib/template-samples.json");
    let text = serde_json::to_string_pretty(&all).unwrap();
    std::fs::write(path, format!("{text}\n")).unwrap();
}

async fn tested(bench: &Bench, workflow: &Workflow) -> Vec<(Example, Outcome)> {
    let engine = bench.engine();
    let free = Allowed {
        ask: false,
        read: false,
        steps: None,
        ais: None,
    };
    let trial = engine.new_trial(None, workflow, &[], free, None).unwrap();
    let trial = engine.run_trial(&trial).await.unwrap();
    let mut found = Vec::new();
    for case in trial.cases {
        assert_eq!(case.verdict, Some(Verdict::Same), "{case:#?}");
        assert!(case.asked.is_empty(), "{case:#?}");
        let example = bench.db.example(&case.example_id).unwrap().unwrap();
        found.push((example, case.now.unwrap()));
    }
    found
}

#[tokio::test]
async fn the_examples_of_a_template_pass_on_a_computer_without_anything() {
    for template in with_samples() {
        let bench = Bench::new();
        // An AI that says no, so that nothing can depend on it.
        let dir = tempfile::tempdir().unwrap();
        stand_in(&bench, dir.path());
        std::fs::write(dir.path().join("answers.json"), "[]").unwrap();
        let workflow = used(&bench, template);
        let engine = bench.engine();
        let count = add(&engine, &workflow.id, template).await.unwrap();
        let wanted: Vec<_> = cases(template).iter().map(|one| one.name).collect();
        assert_eq!(count, wanted.len(), "write_template_samples was not run");
        let mut names: Vec<_> = of(template).iter().map(|one| &*one.name).collect();
        assert_eq!(names, wanted);
        let done = tested(&bench, &workflow).await;
        assert_eq!(done.len(), count);
        for (example, _) in &done {
            assert!(example.invented && example.enabled);
            names.retain(|name| *name != example.name);
        }
        assert!(names.is_empty(), "{names:?}");
        // Nothing was sent, and no run is left.
        assert!(bench.db.list_notifications(20, false).unwrap().is_empty());
    }
}

/// The way and the acts are the same. Only the words for the person differ.
#[tokio::test]
async fn the_examples_of_a_template_pass_in_every_language_of_the_app() {
    for template in with_samples() {
        let mut english: HashMap<String, Vec<Option<usize>>> = HashMap::new();
        for language in [
            Language::English,
            Language::French,
            Language::Dutch,
            Language::German,
            Language::Spanish,
        ] {
            let bench = Bench::new();
            let dir = tempfile::tempdir().unwrap();
            stand_in(&bench, dir.path());
            std::fs::write(dir.path().join("answers.json"), "[]").unwrap();
            let code = language.code();
            bench.db.set_setting(SETTING, code).unwrap();
            let mut workflow = used(&bench, template);
            crate::your_words::in_your_words(&mut workflow, language);
            bench.db.upsert_workflow(&workflow).unwrap();
            let count = add(&bench.engine(), &workflow.id, template).await.unwrap();
            assert_eq!(count, cases(template).len(), "{template} {code}");
            let done = tested(&bench, &workflow).await;
            for (example, outcome) in done {
                assert_eq!(example.language.as_deref(), Some(code));
                // Which steps sent or changed something.
                let steps = outcome.actions.iter();
                let steps = steps
                    .map(|act| {
                        let nodes = &mut workflow.nodes.iter();
                        nodes.position(|node| node.id == act.node_id)
                    })
                    .collect::<Vec<_>>();
                let about = format!("{template} {code}: {}", example.name);
                let before = english.entry(example.name).or_insert_with(|| steps.clone());
                assert_eq!(steps, *before, "{about}");
            }
        }
    }
}

fn outcome<'a>(all: &'a [(Example, Outcome)], start: &str) -> &'a Outcome {
    let found = all
        .iter()
        .find(|(example, _)| example.name.starts_with(start));
    &found.unwrap_or_else(|| panic!("{start}")).1
}

async fn of_template(template: &str) -> Vec<(Example, Outcome)> {
    let bench = Bench::new();
    let dir = tempfile::tempdir().unwrap();
    stand_in(&bench, dir.path());
    let workflow = used(&bench, template);
    add(&bench.engine(), &workflow.id, template).await.unwrap();
    tested(&bench, &workflow).await
}

#[tokio::test]
async fn the_review_shows_both_opinions_and_stays_quiet_without_a_real_problem() {
    let all = of_template("review-pr").await;
    let two = outcome(&all, "Two reviewers");
    assert_eq!(two.actions.len(), 1, "{two:#?}");
    let act = &two.actions[0];
    assert!(act.what.contains("42"), "{act:?}");
    assert!(act.text.contains("Orders of exactly 100"), "{act:?}");
    assert!(act.text.contains("I found nothing to report"), "{act:?}");
    for quiet in ["The corrected change", "Only a small remark"] {
        let quiet = outcome(&all, quiet);
        assert!(quiet.actions.is_empty(), "{quiet:#?}");
    }
}

#[tokio::test]
async fn six_invoices_become_three_rows_and_two_questions() {
    let all = of_template("mail-invoices").await;
    let six = outcome(&all, "Six invoices");
    let rows = &six.actions[0].text;
    for part in ["Blue Harbor", "Pine Studio", "1.250,50"] {
        assert!(rows.contains(part), "{rows}");
    }
    let told = &six.actions[1].text;
    assert!(told.contains("3 added"), "{told}");
    assert!(told.contains("1 was already there"), "{told}");
    assert!(told.contains("2 need a look"), "{told}");
    let day = outcome(&all, "A day that can mean");
    assert!(day
        .actions
        .iter()
        .any(|act| act.text.contains("needs a look")));
    let none = outcome(&all, "A mail without");
    assert!(none.actions.is_empty(), "{none:#?}");
}

#[tokio::test]
async fn a_draft_with_a_promise_that_nobody_confirmed_says_so() {
    let all = of_template("mail-replies").await;
    let fine = outcome(&all, "A question that your facts");
    assert_eq!(fine.actions.len(), 1, "{fine:#?}");
    assert!(fine.actions[0].what.contains("Draft for:"), "{fine:#?}");
    let discount = outcome(&all, "A discount");
    let act = &discount.actions[0];
    assert!(act.what.contains("Check this draft first"), "{act:?}");
    assert!(act.text.contains("“20%”: has no source"), "{act:?}");
    let price = &outcome(&all, "A price").actions[0];
    assert!(price.what.contains("Check this draft first"), "{price:?}");
    assert!(price.text.contains("95 EUR"), "{price:?}");
    let refund = outcome(&all, "A cancelled booking");
    assert_eq!(refund.actions.len(), 2, "{refund:#?}");
    assert!(refund.actions[0].what.contains("Urgent"), "{refund:#?}");
    assert!(
        refund.actions[1].text.contains("has no source"),
        "{refund:#?}"
    );
    let none = outcome(&all, "A newsletter");
    assert!(none.actions.is_empty(), "{none:#?}");
}

#[tokio::test]
async fn a_workflow_that_changed_since_gets_no_examples_of_the_template() {
    let bench = Bench::new();
    let dir = tempfile::tempdir().unwrap();
    stand_in(&bench, dir.path());
    let mut workflow = used(&bench, "review-pr");
    workflow.nodes.swap(1, 3);
    bench.db.upsert_workflow(&workflow).unwrap();
    let engine = bench.engine();
    let refused = add(&engine, &workflow.id, "review-pr").await.unwrap_err();
    assert!(refused.contains("not the one"), "{refused}");
    assert!(bench.db.examples_of(&workflow.id).unwrap().is_empty());
    assert_eq!(add(&engine, &workflow.id, "refactor").await, Ok(0));
}

#[tokio::test]
async fn the_first_example_can_be_tried_with_nothing_set_up() {
    let tried = try_first("payment-reminders", Language::English)
        .await
        .unwrap();
    assert_eq!(tried.day, "2026-12-14");
    assert_eq!(tried.results["count"], "2");
    let rows: Vec<&str> = tried.results["rows"].lines().collect();
    assert!(rows[0].starts_with("invoice,customer,email,amount,due"));
    let unclear = rows.iter().filter(|row| row.contains("is missing."));
    assert_eq!((rows.len(), unclear.count()), (5, 1));
    assert!(tried.results["drafts"].contains("Dear Ada Lind,"));
    // The same again, and in the language of the person.
    let again = try_first("payment-reminders", Language::English)
        .await
        .unwrap();
    assert_eq!(again.results, tried.results);
    let german = try_first("payment-reminders", Language::German)
        .await
        .unwrap();
    assert!(german.results["drafts"].contains("20. November 2026"));
    assert!(german.results["drafts"].contains("Hallo Ada Lind,"));
    assert!(german.results["drafts"].contains("Ihre Rechnung"));
    assert!(german.results["drafts"].contains("Viele Grüße"));
    assert!(!german.results["drafts"].contains("Our records show"));
    assert_eq!(german.results["count"], "2");
    // Nothing is written, not even the list that the workflow saves.
    let path = tried.results["save"].rsplit(' ').next().unwrap();
    assert!(!Path::new(path).exists());

    assert!(try_first("morning-news", Language::English).await.is_err());
    assert!(try_first("no-template", Language::English).await.is_err());
}
