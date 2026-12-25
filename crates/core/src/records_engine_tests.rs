//! Records in a table in real runs: what is on the disk afterwards, what waits
//! for a person, and that a row is never written twice. All data is invented.

use crate::actions::{Kind, State as LineState, Which};
use crate::db::RunStatus;
use crate::exact::{exact_in, Reviewed};
use crate::plain_steps_tests::{flow, step, Bench};
use crate::record_review::{check, decide, review, waiting, Decision, Do, Entered, Review, State};
use crate::records::Outcome;
use crate::workflow::Workflow;
use serde_json::{json, Value};
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

const HEAD: &str = "Source,Supplier,Number,Currency,Amount,Date";

fn fields() -> Value {
    json!([
        {"name": "Source", "type": "source"},
        {"name": "Supplier", "type": "text", "key": true},
        {"name": "Number", "type": "text", "key": true},
        {"name": "Currency", "type": "currency", "required": true},
        {"name": "Amount", "type": "amount", "required": true},
        {"name": "Date", "type": "date", "required": true},
    ])
}

fn keep(path: &Path) -> Value {
    step(
        "keep",
        "file",
        json!({"file": {"action": "record", "path": path, "text": "{{input.list}}",
            "records": {"fields": fields()}}}),
    )
}

/// C1 to C6: a new one, its copy, another supplier, a missing total, German
/// numbers and a revised invoice.
const SIX: &str = r#"I read six mails:
```json
[
 {"source": "harbor-7.pdf", "supplier": "Blue Harbor", "number": "INV-7", "amount": "EUR 120.00", "date": "2026-12-10"},
 {"source": "Fwd harbor.pdf", "supplier": "Blue Harbor", "number": "INV-7", "amount": "EUR 120.00", "date": "2026-12-10"},
 {"source": "pine-7.pdf", "supplier": "Pine Studio", "number": "INV-7", "amount": "EUR 120.00", "date": "2026-12-10"},
 {"source": "harbor-8.pdf", "supplier": "Blue Harbor", "number": "INV-8", "currency": "EUR", "amount": "", "date": "2026-12-11"},
 {"source": "pine-9.pdf", "supplier": "Pine Studio", "number": "INV-9", "amount": "EUR 1.250,50", "date": "2026-12-12"},
 {"source": "harbor-7b.pdf", "supplier": "Blue Harbor", "number": "INV-7", "amount": "EUR 135.00", "date": "2026-12-10", "note": "revised"}
]
```
Two of them look odd."#;

const THREE: &str = "harbor-7.pdf,Blue Harbor,INV-7,EUR,120.00,2026-12-10
pine-7.pdf,Pine Studio,INV-7,EUR,120.00,2026-12-10
pine-9.pdf,Pine Studio,INV-9,EUR,1250.50,2026-12-12
";

struct Desk {
    bench: Bench,
    _dir: tempfile::TempDir,
    table: PathBuf,
    wf: Workflow,
}

impl Desk {
    fn new() -> Self {
        Self::with("Invoices.csv", None)
    }

    fn with(name: &str, content: Option<&[u8]>) -> Self {
        let dir = tempfile::tempdir().unwrap();
        let table = crate::paths::real(dir.path()).unwrap().join(name);
        if let Some(content) = content {
            std::fs::write(&table, content).unwrap();
        }
        Self {
            bench: Bench::new(),
            wf: flow("table", vec![keep(&table)]),
            table,
            _dir: dir,
        }
    }

    async fn run(&self, run: &str, list: &str) -> Value {
        let status = self.bench.run(&self.wf, run, list, json!({})).await;
        let row = self.bench.row(run, "keep");
        assert_eq!(status, RunStatus::Succeeded, "{:?}", row.error);
        serde_json::from_str(&row.stdout).unwrap()
    }

    fn text(&self) -> String {
        let text = std::fs::read_to_string(&self.table).unwrap();
        text.trim_start_matches('\u{feff}').to_string()
    }

    fn place(&self) -> String {
        crate::paths::with_slashes(&self.table)
    }

    fn review(&self) -> Review {
        review(&self.bench.db, &self.place()).unwrap()
    }

    /// The waiting entry that came from this file.
    fn entry(&self, source: &str) -> Entered {
        let entries = self.review().entries;
        let found = entries
            .into_iter()
            .find(|one| one.came.iter().any(|part| part.text == source));
        found.unwrap_or_else(|| panic!("{source} does not wait"))
    }

    fn act(&self, one: &Entered, act: Do, values: &[(&str, &str)]) -> Option<String> {
        let decision = decision(one, act, values);
        let mut done = decide(&self.bench.db, &[decision]).unwrap();
        done.remove(0).problem
    }

    fn lines(&self) -> Vec<(String, LineState)> {
        let all = self.bench.db.list_outside_actions(&Which::default());
        let mut all = all.unwrap();
        all.reverse();
        assert!(all.iter().all(|line| line.kind == Kind::File));
        all.into_iter()
            .map(|line| (line.title, line.state))
            .collect()
    }
}

fn decision(one: &Entered, act: Do, values: &[(&str, &str)]) -> Decision {
    Decision {
        id: one.id,
        revision: one.revision,
        act,
        values: typed(values),
        seen: one.seen.clone(),
    }
}

fn typed(values: &[(&str, &str)]) -> BTreeMap<String, String> {
    let own = |(name, text): &(&str, &str)| ((*name).to_string(), (*text).to_string());
    values.iter().map(own).collect()
}

#[tokio::test]
async fn six_invoices_become_three_rows_one_duplicate_and_two_to_look_at() {
    let desk = Desk::new();
    let result = desk.run("r1", SIX).await;
    assert_eq!(desk.text(), format!("{HEAD}\n{THREE}"));
    assert_eq!(
        result["summary"],
        "3 added, 1 was already there, 2 need a look."
    );
    assert_eq!(
        (
            &result["added"],
            &result["alreadyThere"],
            &result["toReview"]
        ),
        (&json!(3), &json!(1), &json!(2))
    );
    // C5: the currency is apart, and the amount exact.
    assert_eq!(
        result["records"][2],
        json!({"Source": "pine-9.pdf", "Supplier": "Pine Studio", "Number": "INV-9",
            "Currency": "EUR", "Amount": "1250.50", "Date": "2026-12-12"})
    );
    // Together EUR 1,490.50, counted in cents.
    let cents: i64 = (desk.text().lines().skip(1))
        .map(|line| line.split(',').nth(4).unwrap().replace('.', ""))
        .map(|cents| cents.parse::<i64>().unwrap())
        .sum();
    assert_eq!(cents, 149_050);

    let review = desk.review();
    assert_eq!((review.rows, review.entries.len()), (3, 2));
    // C4 has no total, and no zero.
    let missing = &review.entries[0];
    assert_eq!(missing.outcome, Outcome::Incomplete);
    assert_eq!(missing.title, "Blue Harbor · INV-8");
    assert_eq!(missing.problems[0].why, "“Amount” is missing.");
    assert_eq!(missing.can, [Do::Skip]);
    assert_eq!(
        (missing.values[4].text.as_str(), missing.values[4].clear),
        ("", false)
    );
    // C6 shows what is different, with both rows.
    let revised = &review.entries[1];
    assert_eq!(revised.outcome, Outcome::Revised);
    let one = &revised.differences[0];
    assert_eq!(
        (one.field.as_str(), one.old.as_str(), one.new.as_str()),
        ("Amount", "120.00", "135.00")
    );
    assert_eq!(revised.differences.len(), 1);
    assert_eq!(
        revised.old_row.as_deref(),
        Some("harbor-7.pdf,Blue Harbor,INV-7,EUR,120.00,2026-12-10")
    );
    assert_eq!(
        revised.new_row.as_deref(),
        Some("harbor-7b.pdf,Blue Harbor,INV-7,EUR,135.00,2026-12-10")
    );
    assert_eq!(revised.can, [Do::Replace, Do::Keep]);

    let done = LineState::Confirmed;
    assert_eq!(
        desk.lines(),
        [
            ("Blue Harbor · INV-7".to_string(), done),
            ("Pine Studio · INV-7".to_string(), done),
            ("Pine Studio · INV-9".to_string(), done)
        ]
    );
    let told = desk.bench.db.list_notifications(9, false).unwrap();
    assert_eq!(told[0].title, "2 entries for “Invoices.csv” need a look");
    assert_eq!(
        told[0].body,
        "3 added, 1 was already there. Decide in the Inbox about the rest."
    );
    assert_eq!(waiting(&desk.bench.db).unwrap()[0].count, 2);
}

#[tokio::test]
async fn the_same_mails_again_add_nothing_and_ask_nothing_twice() {
    let desk = Desk::new();
    desk.run("r1", SIX).await;
    let before = std::fs::read(&desk.table).unwrap();
    let again = desk.run("r2", SIX).await;
    assert_eq!(again["summary"], "4 were already there, 2 need a look.");
    assert_eq!(std::fs::read(&desk.table).unwrap(), before);
    assert_eq!(desk.review().entries.len(), 2);
    assert_eq!(desk.bench.db.list_notifications(9, false).unwrap().len(), 1);

    // What the person decided stays decided.
    let missing = desk.entry("harbor-8.pdf");
    assert_eq!(desk.act(&missing, Do::Skip, &[]), None);
    let revised = desk.entry("harbor-7b.pdf");
    assert_eq!(desk.act(&revised, Do::Keep, &[]), None);
    let third = desk.run("r3", SIX).await;
    assert_eq!(
        third["summary"],
        "4 were already there, 2 left out as you decided before."
    );
    assert_eq!(std::fs::read(&desk.table).unwrap(), before);
    assert!(waiting(&desk.bench.db).unwrap().is_empty());
}

/// The table of "Check E-invoices from a Folder", as the workflow has it.
#[tokio::test]
async fn the_table_of_e_invoices_knows_two_companies_with_one_name_apart() {
    let old = "Date,Kind,Supplier,Number,Amount,Currency,Due,Order,Supplier VAT,Account,File\n\
        2026-11-02,Invoice,Harbor Foods,41,99.00,EUR,,,,,old.xml\n";
    let mut desk = Desk::with("Invoices.csv", Some(old.as_bytes()));
    let mut keep = crate::templates::builtin_templates()
        .into_iter()
        .find(|one| one.id == "invoice-check")
        .and_then(|one| one.workflow.nodes.into_iter().find(|one| one.id == "keep"))
        .unwrap();
    let work = keep.config.file.as_mut().unwrap();
    work.path = desk.place();
    work.text = Some("{{input.list}}".into());
    desk.wf = flow("table", vec![serde_json::to_value(&keep).unwrap()]);
    let bill = |supplier: &str, vat: &str, number: &str, amount: &str| {
        json!({"file": "a.xml", "date": "2026-11-02", "supplier": supplier, "supplierVat": vat,
            "number": number, "amount": amount, "currency": "EUR"})
    };
    let list = json!([
        bill("Blue Harbor", "BE0123456749", "7", "120.00"),
        // Another company with the same name and the same number.
        bill("Blue Harbor", "BE0654321022", "7", "80.00"),
        // The first one, with its name written in another way.
        bill("Blue Harbor BV", "BE 0123.456.749", "7", "120.00"),
        // A row of before, which has no VAT number.
        bill("Harbor Foods", "BE0999999922", "41", "99.00"),
    ])
    .to_string();
    let first = desk.run("r1", &list).await;
    // The other name and the new VAT number are for the person to see.
    assert_eq!(first["summary"], "2 added, 2 need a look.");
    let added = "2026-11-02,,Blue Harbor,7,120.00,EUR,,,BE0123456749,,a.xml\n\
        2026-11-02,,Blue Harbor,7,80.00,EUR,,,BE0654321022,,a.xml\n";
    assert_eq!(desk.text(), format!("{old}{added}"));
    let again = desk.run("r2", &list).await;
    assert_eq!(again["summary"], "2 were already there, 2 need a look.");
    assert_eq!(desk.text(), format!("{old}{added}"));
    assert_eq!(desk.review().entries.len(), 2);
}

/// As in `mock-records.test.ts`.
#[tokio::test]
async fn a_vat_number_is_one_decision_however_it_is_written() {
    let mut desk = Desk::with("Bills.csv", None);
    let keep = json!({"file": {"action": "record", "path": desk.place(), "text": "{{input.list}}",
    "records": {"fields": [
        {"name": "Supplier VAT", "type": "text", "key": true},
        {"name": "Number", "type": "text", "key": true},
        {"name": "Amount", "type": "amount", "required": true},
    ]}}});
    desk.wf = flow("table", vec![step("keep", "file", keep)]);
    let list = |vat: &str, number: &str, amount: &str| {
        json!([{"Supplier VAT": vat, "Number": number, "Amount": amount}]).to_string()
    };
    let first = desk.run("r1", &list("BE0777712346", "7", "120.00")).await;
    assert_eq!(first["summary"], "1 added.");
    let before = desk.text();
    assert!(before.ends_with("\nBE0777712346,7,120.00\n"), "{before}");
    let again = desk
        .run("r2", &list("BE 0777.712.346", "7", "120.00"))
        .await;
    assert_eq!(again["summary"], "1 was already there.");
    assert_eq!(desk.text(), before);

    // The decision of the person is about the same entry, too.
    let open = desk.run("r3", &list("BE0777712346", "8", "")).await;
    assert_eq!(open["summary"], "1 needs a look.");
    assert_eq!(desk.act(&desk.review().entries[0], Do::Skip, &[]), None);
    let same = desk.run("r4", &list("be 0777-712-346", "8", "")).await;
    assert_eq!(same["summary"], "1 left out as you decided before.");
    for (run, number) in [("r5", "A-1"), ("r6", "A1")] {
        let other = desk.run(run, &list("BE0777712346", number, "")).await;
        assert_eq!(other["summary"], "1 needs a look.");
    }
}

#[tokio::test]
async fn a_decision_about_a_text_is_none_about_a_number_with_the_same_digits() {
    let desk = Desk::new();
    let list = |amount: &str| {
        format!(
            r#"[{{"source": "a.pdf", "supplier": "A", "number": "1", "currency": "EUR", "amount": {amount}, "date": "2026-12-10"}}]"#
        )
    };
    desk.run("r1", &list("\"1.250\"")).await;
    let first = desk.entry("a.pdf");
    assert_eq!(desk.act(&first, Do::Skip, &[]), None);
    let same = desk.run("r2", &list("\"1.250\"")).await;
    assert_eq!(same["summary"], "1 left out as you decided before.");
    let other = desk.run("r3", &list("1.250")).await;
    assert_eq!(other["summary"], "1 needs a look.");
    // One that can only mean one thing is the same either way.
    let clear = |amount: &str| list(amount).replace("\"1\"", "\"2\"");
    desk.run("r4", &clear("null")).await;
    let missing = |one: &&Entered| one.came.iter().any(|part| part.text == "2");
    let waits = desk.review().entries;
    let missing = waits.iter().find(missing).unwrap();
    assert_eq!(desk.act(missing, Do::Skip, &[]), None);
    let twice = format!("[{}, {}]", clear("7.5"), clear("\"7.5\"")).replace(['[', ']'], "");
    let twice = desk.run("r5", &format!("[{twice}]")).await;
    assert_eq!(twice["summary"], "1 added, 1 was already there.");
}

#[tokio::test]
async fn a_correction_adds_one_row_and_leaves_the_others_as_they_are() {
    let dir = tempfile::tempdir().unwrap();
    let file = dir.path().join("orchevia.db");
    let mut desk = Desk::new();
    let open = || std::sync::Arc::new(crate::db::SqliteDb::open(&file).unwrap());
    desk.bench.db = open();
    desk.run("r1", SIX).await;

    // The app was closed in between.
    desk.bench.db = open();
    let other = desk.entry("harbor-7b.pdf");
    let missing = desk.entry("harbor-8.pdf");
    let seen = check(&desk.bench.db, missing.id, &typed(&[("Amount", "88,40")])).unwrap();
    assert!(seen.others.is_empty());
    assert_eq!(seen.entry.outcome, Outcome::Ready);
    let row = "harbor-8.pdf,Blue Harbor,INV-8,EUR,88.40,2026-12-11";
    assert_eq!(seen.entry.new_row.as_deref(), Some(row));
    assert_eq!(desk.act(&seen.entry, Do::Add, &[("Amount", "88,40")]), None);
    assert_eq!(desk.text(), format!("{HEAD}\n{THREE}{row}\n"));
    assert_eq!(desk.review().entries, [other]);
    let settled = &desk.review().settled[0];
    assert_eq!(
        (settled.title.as_str(), settled.state),
        ("Blue Harbor · INV-8", State::Added)
    );
    assert_eq!(desk.lines().len(), 4);

    // The mail comes again: the total that the person typed still counts.
    let again = desk.run("r2", SIX).await;
    assert_eq!(again["summary"], "5 were already there, 1 needs a look.");
    assert_eq!(desk.text(), format!("{HEAD}\n{THREE}{row}\n"));
}

#[tokio::test]
async fn a_new_row_takes_the_place_of_the_old_one_only_after_a_yes() {
    let dir = tempfile::tempdir().unwrap();
    let mut desk = Desk::new();
    let db = crate::db::SqliteDb::open(&dir.path().join("orchevia.db")).unwrap();
    desk.bench.db = std::sync::Arc::new(db);
    desk.run("r1", SIX).await;
    let revised = desk.entry("harbor-7b.pdf");
    assert_eq!(desk.act(&revised, Do::Replace, &[]), None);
    let after = THREE.replace(
        "harbor-7.pdf,Blue Harbor,INV-7,EUR,120.00",
        "harbor-7b.pdf,Blue Harbor,INV-7,EUR,135.00",
    );
    assert_eq!(desk.text(), format!("{HEAD}\n{after}"));
    // The person can put the table back as it was.
    let changes = crate::undo::changes(&desk.bench.db, "r1").unwrap();
    assert_eq!(changes.files.len(), 1, "{changes:?}");
}

#[tokio::test]
async fn a_save_that_broke_off_after_one_row_goes_on_from_the_table() {
    let desk = Desk::new();
    desk.run("r1", SIX).await;
    // As if the computer went off after the first row was in the file: the
    // step is not over, and nobody knows what became of the rows.
    let first = THREE.lines().next().unwrap();
    std::fs::write(&desk.table, format!("{HEAD}\n{first}\n")).unwrap();
    {
        let conn = desk.bench.db.connection().unwrap();
        conn.execute("UPDATE outside_actions SET state = 'pending'", [])
            .unwrap();
        conn.execute("DELETE FROM node_results WHERE node_id != 'start'", [])
            .unwrap();
        conn.execute("DELETE FROM record_entries", []).unwrap();
        conn.execute("UPDATE runs SET status = 'failed'", [])
            .unwrap();
    }
    let engine = desk.bench.engine();
    engine.go_on("r1", "r2", false, None, "r2").unwrap();
    let workflow = desk.bench.db.get_run_workflow("r2").unwrap().unwrap();
    engine.execute(workflow, "r2".into()).await;
    let row = desk.bench.row("r2", "keep");
    assert_eq!(row.status, "succeeded", "{:?}", row.error);
    assert_eq!(desk.text(), format!("{HEAD}\n{THREE}"));
    let result: Value = serde_json::from_str(&row.stdout).unwrap();
    assert_eq!(
        result["summary"],
        "3 added, 1 was already there, 2 need a look."
    );
    let states: Vec<LineState> = desk.lines().into_iter().map(|(_, state)| state).collect();
    use LineState::{Confirmed, Failed};
    assert_eq!(states, [Confirmed, Failed, Failed, Confirmed, Confirmed]);
    assert_eq!(desk.review().entries.len(), 2);
}

#[tokio::test]
async fn a_row_that_the_person_saw_is_not_written_beside_the_others() {
    let desk = Desk::new();
    desk.run("r1", SIX).await;
    // The step broke off. The person looked, found the first row, and moved it
    // to the table of last month. The others are not there.
    std::fs::write(&desk.table, format!("{HEAD}\n")).unwrap();
    {
        let conn = desk.bench.db.connection().unwrap();
        conn.execute("UPDATE outside_actions SET state = 'uncertain'", [])
            .unwrap();
        conn.execute("DELETE FROM node_results WHERE node_id != 'start'", [])
            .unwrap();
        conn.execute("DELETE FROM record_entries", []).unwrap();
        conn.execute("UPDATE runs SET status = 'failed'", [])
            .unwrap();
    }
    let lines = desk.bench.db.list_outside_actions(&Which::default());
    let first = lines.unwrap().into_iter().min_by_key(|line| line.id);
    let first = first.unwrap().id;
    desk.bench.db.settle_outside_action(first, true).unwrap();
    let engine = desk.bench.engine();
    engine.go_on("r1", "r2", false, None, "r2").unwrap();
    let workflow = desk.bench.db.get_run_workflow("r2").unwrap().unwrap();
    engine.execute(workflow, "r2".into()).await;
    let row = desk.bench.row("r2", "keep");
    assert_eq!(row.status, "succeeded", "{:?}", row.error);
    let others: Vec<&str> = THREE.lines().skip(1).collect();
    assert_eq!(desk.text(), format!("{HEAD}\n{}\n", others.join("\n")));
    let result: Value = serde_json::from_str(&row.stdout).unwrap();
    // Another mail has the same invoice as the first row.
    assert_eq!(
        (&result["added"], &result["decidedBefore"]),
        (&json!(2), &json!(2))
    );
}

#[tokio::test]
async fn a_decision_that_broke_off_is_never_written_twice() {
    let desk = Desk::new();
    desk.run("r1", SIX).await;
    let missing = desk.entry("harbor-8.pdf");
    let seen = check(&desk.bench.db, missing.id, &typed(&[("Amount", "88.40")])).unwrap();
    assert_eq!(desk.act(&seen.entry, Do::Add, &[("Amount", "88.40")]), None);
    let whole = desk.text();
    let back = |line: &str| {
        let conn = desk.bench.db.connection().unwrap();
        conn.execute(
            "UPDATE record_entries SET state = 'waiting', line = 'x', decided_at = '' WHERE id = ?1",
            [missing.id],
        )
        .unwrap();
        conn.execute(
            "UPDATE outside_actions SET state = 'pending' WHERE title LIKE ?1",
            [line],
        )
        .unwrap();
    };
    // The row was written, and then the app was gone.
    back("%INV-8");
    assert_eq!(desk.review().entries.len(), 1);
    assert_eq!(desk.text(), whole);
    assert_eq!(desk.lines().pop().unwrap().1, LineState::Confirmed);
    // The app was gone just before the row was written.
    back("%INV-8");
    std::fs::write(&desk.table, format!("{HEAD}\n{THREE}")).unwrap();
    let again = desk.entry("harbor-8.pdf");
    assert_eq!(again.outcome, Outcome::Ready);
    assert_eq!(desk.lines().pop().unwrap().1, LineState::Failed);
    assert_eq!(desk.act(&again, Do::Add, &[]), None);
    assert_eq!(desk.text(), whole);
}

#[test]
fn runs_at_the_same_time_lose_no_rows() {
    let desk = Desk::new();
    let one = |run: usize| {
        // Each has one of its own and one that all have.
        let list = json!([
            {"supplier": "Pine Studio", "number": format!("P-{run}"), "amount": "EUR 1.10", "date": "2026-12-01"},
            {"supplier": "Blue Harbor", "number": "B-1", "amount": "EUR 2.20", "date": "2026-12-01"},
        ]);
        let name = format!("r{run}");
        let list = list.to_string();
        // Several workflows can keep one table.
        let wf = flow(&format!("table-{run}"), vec![keep(&desk.table)]);
        let work = desk.bench.run(&wf, &name, &list, json!({}));
        let runtime = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap();
        assert_eq!(runtime.block_on(work), RunStatus::Succeeded);
        let result = desk.bench.row(&name, "keep").stdout;
        let result: Value = serde_json::from_str(&result).unwrap();
        result["added"].as_u64().unwrap()
    };
    let added: u64 = std::thread::scope(|scope| {
        let runs: Vec<_> = (0..6).map(|run| scope.spawn(move || one(run))).collect();
        runs.into_iter().map(|run| run.join().unwrap()).sum()
    });
    let mut rows: Vec<String> = desk.text().lines().skip(1).map(str::to_string).collect();
    rows.sort();
    assert_eq!((added, rows.len()), (7, 7), "{rows:?}");
    assert_eq!(rows[0], ",Blue Harbor,B-1,EUR,2.20,2026-12-01");
}

#[tokio::test]
async fn a_table_that_was_edited_after_the_look_is_looked_at_again() {
    let desk = Desk::new();
    desk.run("r1", SIX).await;
    let revised = desk.entry("harbor-7b.pdf");
    // Somebody corrects the old row by hand and adds a note.
    let edited = desk.text().replace("INV-7,EUR,120.00", "INV-7,EUR,125.00");
    std::fs::write(&desk.table, &edited).unwrap();
    let problem = desk.act(&revised, Do::Replace, &[]).unwrap();
    assert!(problem.contains("Look at it again"), "{problem}");
    assert_eq!(desk.text(), edited);
    let now = desk.entry("harbor-7b.pdf");
    assert_eq!(now.differences[0].old, "125.00");
    assert_eq!(desk.act(&now, Do::Replace, &[]), None);
    assert!(desk
        .text()
        .contains("harbor-7b.pdf,Blue Harbor,INV-7,EUR,135.00"));

    // The row of an entry that waits was typed into the table by hand.
    let missing = desk.entry("harbor-8.pdf");
    let row = "by hand,Blue Harbor,INV-8,EUR,9.00,2026-12-11";
    std::fs::write(&desk.table, format!("{}{row}\n", desk.text())).unwrap();
    let seen = check(&desk.bench.db, missing.id, &typed(&[("Amount", "9")])).unwrap();
    assert_eq!(seen.entry.outcome, Outcome::Duplicate);
    assert_eq!(seen.entry.can, [Do::Keep, Do::Save]);
}

#[tokio::test]
async fn two_devices_decide_and_only_the_first_counts() {
    let desk = Desk::new();
    desk.run("r1", SIX).await;
    let revised = desk.entry("harbor-7b.pdf");
    assert_eq!(desk.act(&revised, Do::Keep, &[]), None);
    let table = desk.text();
    let second = desk.act(&revised, Do::Replace, &[]).unwrap();
    assert_eq!(
        second,
        "Somebody decided about this entry already: the old row stays."
    );
    assert_eq!(desk.text(), table);
    // Both at the very same time.
    let missing = desk.entry("harbor-8.pdf");
    let seen = check(&desk.bench.db, missing.id, &typed(&[("Amount", "5")])).unwrap();
    let problems: Vec<Option<String>> = std::thread::scope(|scope| {
        let ask = || desk.act(&seen.entry, Do::Add, &[("Amount", "5")]);
        let both = [scope.spawn(ask), scope.spawn(ask)];
        both.map(|one| one.join().unwrap()).into()
    });
    assert_eq!(problems.iter().filter(|one| one.is_none()).count(), 1);
    assert_eq!(desk.text().matches("INV-8").count(), 1);
}

#[tokio::test]
async fn a_correction_shows_what_it_does_to_the_others() {
    let desk = Desk::new();
    let list = json!([
        {"source": "a.pdf", "supplier": "Blue Harbor", "number": "", "amount": "EUR 5", "date": "2026-12-01"},
        {"source": "b.pdf", "supplier": "Blue Harbor", "number": "", "amount": "EUR 5", "date": "2026-12-01"},
    ]);
    desk.run("r1", &list.to_string()).await;
    assert!(!desk.table.exists(), "nothing is clear, so no table");
    let number = [("Number", "INV-1")];
    let b = desk.entry("b.pdf");
    let saved = check(&desk.bench.db, b.id, &typed(&number)).unwrap();
    assert_eq!(desk.act(&saved.entry, Do::Save, &number), None);
    assert_eq!(desk.entry("b.pdf").outcome, Outcome::Ready);
    let a = desk.entry("a.pdf");
    let seen = check(&desk.bench.db, a.id, &typed(&number)).unwrap();
    assert_eq!(seen.others.len(), 1);
    assert_eq!(seen.others[0].title, "Blue Harbor · INV-1");
    assert_eq!(
        (seen.others[0].before, seen.others[0].after),
        (Outcome::Ready, Outcome::Duplicate)
    );
    assert_eq!(desk.act(&seen.entry, Do::Add, &number), None);
    let b = desk.entry("b.pdf");
    assert_eq!(
        (b.outcome, b.can.as_slice()),
        (Outcome::Duplicate, &[Do::Keep][..])
    );
    assert_eq!(
        desk.text(),
        format!("{HEAD}\na.pdf,Blue Harbor,INV-1,EUR,5,2026-12-01\n")
    );
}

#[tokio::test]
async fn all_that_are_ready_go_into_the_table_together() {
    let mut desk = Desk::new();
    let mut ask = keep(&desk.table);
    ask["config"]["file"]["records"]["ask"] = json!(true);
    desk.wf = flow("ask", vec![ask]);
    let result = desk.run("r1", SIX).await;
    assert_eq!(result["summary"], "6 need a look.");
    assert!(!desk.table.exists());
    let entries = desk.review().entries;
    let outcomes: Vec<Outcome> = entries.iter().map(|one| one.outcome).collect();
    use Outcome::{Duplicate, Incomplete, Ready, Revised};
    assert_eq!(
        outcomes,
        [Ready, Duplicate, Ready, Incomplete, Ready, Revised]
    );
    assert_eq!(entries[1].twin, Some(entries[0].id));
    let ready: Vec<Decision> = (entries.iter())
        .filter(|one| one.can.contains(&Do::Add))
        .map(|one| decision(one, Do::Add, &[]))
        .collect();
    assert_eq!(ready.len(), 3);
    let done = decide(&desk.bench.db, &ready).unwrap();
    assert!(done.iter().all(|one| one.problem.is_none()), "{done:?}");
    assert_eq!(desk.text(), format!("{HEAD}\n{THREE}"));
    assert_eq!(desk.review().entries.len(), 3);
    // One skipped by mistake comes back.
    let copy = desk.entry("Fwd harbor.pdf");
    assert_eq!(desk.act(&copy, Do::Keep, &[]), None);
    let settled = desk.review().settled;
    let back = Decision {
        id: copy.id,
        revision: settled[0].revision,
        act: Do::Reopen,
        values: BTreeMap::new(),
        seen: String::new(),
    };
    assert_eq!(decide(&desk.bench.db, &[back]).unwrap()[0].problem, None);
    assert_eq!(desk.entry("Fwd harbor.pdf").id, copy.id);
}

/// Two runs, one press: each run can be taken back without the other.
#[tokio::test]
async fn rows_of_two_runs_that_are_added_together_are_taken_back_apart() {
    use crate::undo::{changes, put_back, ChosenFile, FileState};
    let dir = tempfile::tempdir().unwrap();
    let old = format!("{HEAD}\nold.pdf,Old Mill,INV-1,EUR,9.00,2026-12-01\n");
    let mut desk = Desk::with("Invoices.csv", Some(old.as_bytes()));
    let db = crate::db::SqliteDb::open(&dir.path().join("orchevia.db")).unwrap();
    desk.bench.db = std::sync::Arc::new(db);
    let mut ask = keep(&desk.table);
    ask["config"]["file"]["records"]["ask"] = json!(true);
    desk.wf = flow("ask", vec![ask]);
    let invoice = |number: &str| {
        json!([{"Source": format!("{number}.pdf"), "Supplier": "Blue Harbor", "Number": number,
            "Currency": "EUR", "Amount": "5.00", "Date": "2026-12-02"}])
        .to_string()
    };
    desk.run("r1", &invoice("A-1")).await;
    desk.run("r2", &invoice("B-2")).await;
    let row = |number: &str| format!("{number}.pdf,Blue Harbor,{number},EUR,5.00,2026-12-02\n");
    let both: Vec<Decision> = (desk.review().entries.iter())
        .map(|one| decision(one, Do::Add, &[]))
        .collect();
    let done = decide(&desk.bench.db, &both).unwrap();
    assert!(done.iter().all(|one| one.problem.is_none()), "{done:?}");
    assert_eq!(desk.text(), format!("{old}{}{}", row("A-1"), row("B-2")));

    let files = |run: &str| changes(&desk.bench.db, run).unwrap().files;
    let back = |run: &str| {
        let chosen: Vec<ChosenFile> = (files(run).into_iter())
            .map(|file| ChosenFile {
                path: file.path,
                seen: file.seen,
            })
            .collect();
        put_back(&desk.bench.db, run, &chosen, false).unwrap()
    };
    // The first run says that another one has rows in the table after it. Going
    // back to the table before the first one would take these too.
    let first = files("r1").remove(0);
    assert_eq!(first.state, FileState::Later);
    let other = first.other.unwrap();
    assert_eq!((other.run_id.as_str(), other.is_later), ("r2", true));
    assert_eq!(files("r2")[0].state, FileState::Ready);
    assert_eq!(files("r2")[0].other, None);
    let kept = back("r1");
    assert_eq!(
        kept.problems[0].problem,
        "Another run changed it after this one, and that would be lost. Undo that run first."
    );
    assert_eq!(desk.text(), format!("{old}{}{}", row("A-1"), row("B-2")));
    back("r2");
    assert_eq!(desk.text(), format!("{old}{}", row("A-1")));
    assert_eq!(files("r1")[0].state, FileState::Ready);
    back("r1");
    assert_eq!(desk.text(), old);
}

#[tokio::test]
async fn a_table_from_excel_keeps_every_byte_that_is_not_new() {
    let old = "\u{feff}Notiz;Lieferant;Nummer;Währung;Betrag;Datum\r\n\"gut; bezahlt\";Müller GmbH;M-1;EUR;1.250,50;03.12.2026\r\n;Bäckerei Groß;7;EUR; 12,00 ;04.12.2026\r\n";
    let mut desk = Desk::with("Rechnungen März.csv", Some(old.as_bytes()));
    let mut work = keep(&desk.table);
    work["config"]["file"]["records"] = json!({"fields": [
        {"name": "Lieferant", "type": "text", "key": true},
        {"name": "Nummer", "type": "text", "key": true},
        {"name": "Betrag", "type": "amount", "required": true},
        {"name": "Währung", "type": "currency", "required": true},
        {"name": "Datum", "type": "date"},
    ]});
    desk.wf = flow("german", vec![work]);
    let list = json!([
        {"lieferant": "MÜLLER GmbH", "nummer": "M-1", "betrag": "1250,50 €", "datum": "3.12.2026"},
        {"lieferant": "شركة الميناء", "nummer": "=2+3", "betrag": "7,90 €", "datum": "2026-12-05"},
        {"lieferant": "蓝港", "nummer": "九", "betrag": "EUR 1.000,00", "datum": "5. Dezember 2026"},
    ]);
    let result = desk.run("r1", &list.to_string()).await;
    assert_eq!(result["summary"], "2 added, 1 was already there.");
    let new = ";شركة الميناء;'=2+3;EUR;7,90;2026-12-05\r\n;蓝港;九;EUR;1000,00;2026-12-05\r\n";
    let now = std::fs::read_to_string(&desk.table).unwrap();
    assert_eq!(now, format!("{old}{new}"));
    let again = desk.run("r2", &list.to_string()).await;
    assert_eq!(again["summary"], "3 were already there.");
}

#[tokio::test]
async fn a_currency_without_a_field_is_told() {
    let mut desk = Desk::new();
    let mut work = keep(&desk.table);
    work["config"]["file"]["records"] = json!({"fields": [
        {"name": "Number", "type": "text", "key": true},
        {"name": "Amount", "type": "amount"},
    ]});
    desk.wf = flow("plain", vec![work]);
    desk.run("r1", r#"[{"number": "1", "amount": 5}]"#).await;
    assert_eq!(desk.bench.row("r1", "keep").stderr, "");
    desk.run("r2", r#"[{"number": "2", "amount": "5 €"}]"#)
        .await;
    let note = desk.bench.row("r2", "keep").stderr;
    assert!(note.contains("type currency"), "{note}");
}

#[tokio::test]
async fn a_table_that_does_not_fit_stays_as_it_is() {
    let old = "Supplier,Number,Total\nBlue Harbor,INV-1,5\n";
    let desk = Desk::with("Invoices.csv", Some(old.as_bytes()));
    let status = desk.bench.run(&desk.wf, "r1", SIX, json!({})).await;
    assert_eq!(status, RunStatus::Failed);
    let problem = desk.bench.row("r1", "keep").error.unwrap();
    assert!(
        problem.contains("no column for “Source”, “Currency”, “Amount”, “Date”"),
        "{problem}"
    );
    assert_eq!(desk.text(), old);
    assert!(desk.lines().is_empty());
}

#[cfg(unix)]
#[tokio::test]
async fn a_table_that_cannot_be_saved_fails_and_the_next_try_adds_each_row_once() {
    use std::os::unix::fs::PermissionsExt;
    let desk = Desk::with("Invoices.csv", Some(format!("{HEAD}\n").as_bytes()));
    let allow = |mode: u32| {
        std::fs::set_permissions(&desk.table, std::fs::Permissions::from_mode(mode)).unwrap();
    };
    allow(0o444);
    let status = desk.bench.run(&desk.wf, "r1", SIX, json!({})).await;
    assert_eq!(status, RunStatus::Failed);
    assert_eq!(desk.text(), format!("{HEAD}\n"));
    assert!(desk
        .lines()
        .iter()
        .all(|(_, state)| *state == LineState::Failed));
    assert!(waiting(&desk.bench.db).unwrap().is_empty());
    allow(0o644);
    let engine = desk.bench.engine();
    engine.go_on("r1", "r2", false, None, "r2").unwrap();
    let workflow = desk.bench.db.get_run_workflow("r2").unwrap().unwrap();
    engine.execute(workflow, "r2".into()).await;
    assert_eq!(desk.text(), format!("{HEAD}\n{THREE}"));
}

#[tokio::test]
async fn a_folder_that_is_gone_leaves_the_entries_and_only_lets_skip() {
    let desk = Desk::new();
    desk.run("r1", SIX).await;
    let missing = desk.entry("harbor-8.pdf");
    let folder = desk.table.parent().unwrap();
    let away = folder.with_extension("away");
    std::fs::rename(folder, &away).unwrap();
    let review = desk.review();
    let problem = review.problem.unwrap();
    assert!(problem.contains("is not there now"), "{problem}");
    assert_eq!(review.entries.len(), 2);
    assert!(desk.act(&missing, Do::Add, &[("Amount", "5")]).is_some());
    assert_eq!(desk.act(&missing, Do::Skip, &[]), None);
    std::fs::rename(&away, folder).unwrap();
    assert_eq!(desk.review().entries.len(), 1);
    assert_eq!(desk.text(), format!("{HEAD}\n{THREE}"));
}

#[tokio::test]
async fn a_deleted_run_keeps_its_open_questions() {
    let desk = Desk::new();
    desk.run("r1", SIX).await;
    desk.bench.db.delete_run("r1").unwrap();
    let missing = desk.entry("harbor-8.pdf");
    let seen = check(&desk.bench.db, missing.id, &typed(&[("Amount", "5")])).unwrap();
    assert_eq!(desk.act(&seen.entry, Do::Add, &[("Amount", "5")]), None);
    assert_eq!(desk.text().matches("INV-8").count(), 1);
}

#[tokio::test]
async fn an_exact_approval_shows_the_rows_and_asks_again_when_they_change() {
    let mut desk = Desk::new();
    let gate = step("gate", "approval", json!({"message": "OK?", "exact": true}));
    desk.wf = flow("gate", vec![gate, keep(&desk.table)]);
    let status = desk.bench.run(&desk.wf, "r1", SIX, json!({})).await;
    assert_eq!(status, RunStatus::Paused);
    let asked = || {
        let row = desk.bench.row("r1", "gate");
        (row.id, exact_in(&row.structured_json).unwrap())
    };
    let approve = async || {
        let (id, exact) = asked();
        let reviewed = Reviewed {
            seen: exact.seen,
            ..Reviewed::default()
        };
        let engine = desk.bench.engine();
        let next = engine
            .claim_approval("r1", true, None, Some(id), Some(&reviewed), desk.wf.clone())
            .unwrap()
            .unwrap();
        engine.execute(next, "r1".into()).await;
        desk.bench.db.get_run("r1").unwrap().unwrap().status
    };
    let action = asked().1.actions.remove(0);
    assert_eq!(action.does, "Add 3 rows to");
    assert_eq!(action.content, format!("{HEAD}\n{}", THREE.trim_end()));
    assert!(!action.editable);
    assert_eq!(
        action.limits,
        [
            "The table is not there yet. The step makes it with these columns.",
            "Not added: 1 was already there, 2 need a look."
        ]
    );
    // Somebody adds one of them by hand after the question.
    let row = THREE.lines().nth(1).unwrap();
    std::fs::write(&desk.table, format!("{HEAD}\n{row}\n")).unwrap();
    assert_eq!(approve().await, RunStatus::Paused);
    assert_eq!(desk.text(), format!("{HEAD}\n{row}\n"));
    let (_, exact) = asked();
    assert_eq!(exact.actions[0].does, "Add 2 rows to");
    assert_eq!(approve().await, RunStatus::Succeeded);
    assert_eq!(desk.text().lines().count(), 4);
    assert_eq!(desk.text().matches("Pine Studio,INV-7").count(), 1);
}

#[tokio::test]
async fn a_rehearsal_says_what_it_would_add_and_writes_nothing() {
    let mut desk = Desk::new();
    let tell = step(
        "tell",
        "message",
        json!({"message": "{{node.keep.summary}}", "sendTo": "inbox"}),
    );
    desk.wf = flow("tell", vec![keep(&desk.table), tell]);
    let status = desk
        .bench
        .run(&desk.wf, "r1", SIX, json!({"rehearsal": true}))
        .await;
    // The message of a later step reads as in a real run.
    assert_eq!(
        desk.bench.row("r1", "tell").stdout,
        "3 added, 1 was already there, 2 need a look."
    );
    let row = desk.bench.row("r1", "keep");
    assert_eq!(status, RunStatus::Succeeded, "{:?}", row.error);
    assert!(!desk.table.exists());
    let said = format!("{} {}", row.stdout, row.structured_json);
    assert!(said.contains("Add 3 rows to"), "{said}");
    assert!(said.contains("INV-9,EUR,1250.50"), "{said}");
    assert!(said.contains("2 need a look"), "{said}");
    assert!(waiting(&desk.bench.db).unwrap().is_empty());
    assert!(desk.lines().is_empty());
}

#[tokio::test]
async fn later_steps_get_the_numbers_also_from_a_sample_result() {
    let mut desk = Desk::new();
    let tell = step(
        "tell",
        "message",
        json!({"message": "{{node.keep.summary}} New: {{node.keep.added}}, open: {{node.keep.toReview}}", "sendTo": "inbox"}),
    );
    desk.wf = flow("tell", vec![keep(&desk.table), tell]);
    desk.run("r1", SIX).await;
    let said = "3 added, 1 was already there, 2 need a look. New: 3, open: 2";
    let told = desk.bench.db.list_notifications(9, false).unwrap();
    assert!(told.iter().any(|one| one.body == said), "{told:?}");

    let sample = |id: &str, text: &str| {
        (
            id.to_string(),
            json!([{"status": "succeeded", "stdout": text}]),
        )
    };
    let fixtures: serde_json::Map<String, Value> = [
        sample("keep", r#"{"added": 1, "toReview": 0}"#),
        sample("tell", ""),
    ]
    .into_iter()
    .collect();
    let options = json!({"dryRun": true, "fixtures": fixtures});
    let status = desk.bench.run(&desk.wf, "r2", SIX, options).await;
    assert_eq!(status, RunStatus::Succeeded);
    let about = desk.bench.row("r2", "keep").structured_json;
    assert!(about.contains("1 added."), "{about}");
    assert_eq!(desk.text(), format!("{HEAD}\n{THREE}"));
}

/// The table has the rows by now, and the test still tells what the run told.
#[tokio::test]
async fn a_test_on_past_work_leaves_the_table_and_what_waits_alone() {
    let mut desk = Desk::new();
    let tell =
        json!({"subject": "Invoices", "message": "{{node.keep.summary}}", "sendTo": "inbox"});
    let steps = vec![keep(&desk.table), step("tell", "message", tell)];
    desk.wf = flow("table", steps);
    desk.run("real", SIX).await;
    let engine = desk.bench.engine();
    let example = engine.keep_example("real").unwrap();
    let said = &example.expected.actions[1].text;
    assert!(said.contains('3'), "{said}");
    let (table, waits) = (desk.text(), desk.review().entries.len());

    let free = crate::examples::Allowed::default();
    let trial = engine.new_trial(None, &desk.wf, &[], free, None).unwrap();
    let trial = engine.run_trial(&trial).await.unwrap();
    let case = &trial.cases[0];
    assert_eq!(
        case.verdict,
        Some(crate::examples::Verdict::Same),
        "{case:#?}"
    );
    assert_eq!(desk.text(), table);
    assert_eq!(desk.review().entries.len(), waits);
}

/// What is certain about a run (`evidence.rs`).
#[tokio::test]
async fn the_evidence_counts_the_rows_and_what_waits() {
    use crate::evidence::{of_run, CheckKind, DecisionKind, OpenKind, Rows};
    let desk = Desk::new();
    desk.run("r1", SIX).await;
    let found = of_run(&desk.bench.db, "r1").unwrap();
    let table = (found.about.iter()).find_map(|one| one.rows);
    let rows = Rows {
        added: 3,
        already: 1,
        waiting: 2,
    };
    assert_eq!(table, Some(rows));
    assert_eq!(found.checks[0].kind, CheckKind::Records);
    let waits = |found: &crate::evidence::Evidence| {
        let one = (found.open.iter()).find(|one| one.kind == OpenKind::Entries);
        one.and_then(|one| one.count)
    };
    assert_eq!(waits(&found), Some(2));
    let entry = desk.entry("harbor-8.pdf");
    assert_eq!(desk.act(&entry, Do::Skip, &[]), None);
    let found = of_run(&desk.bench.db, "r1").unwrap();
    assert_eq!(waits(&found), Some(1));
    let [decision] = &found.decisions[..] else {
        panic!("{:#?}", found.decisions);
    };
    assert_eq!(decision.kind, DecisionKind::Entries);
    assert_eq!((&*decision.result, decision.count), ("skipped", Some(1)));
    // On this computer.
    assert_eq!(decision.device.as_ref().unwrap().browser, None);
}
