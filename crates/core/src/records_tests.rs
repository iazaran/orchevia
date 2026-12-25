//! What an entry says beside a table. The engine itself is in
//! `records_engine_tests.rs`.

use super::*;
use serde_json::{json, Value as Any};

fn shared() -> Any {
    serde_json::from_str(include_str!("../../../src/test/records.json")).expect("the shared cases")
}

/// The settings of a case: those of all with its own on top.
fn work_of(shared: &Any, case: &Any) -> RecordWork {
    let mut work = shared["work"].clone();
    for (name, value) in case["work"].as_object().into_iter().flatten() {
        work[name] = value.clone();
    }
    serde_json::from_value(work).expect("settings")
}

struct Seen {
    judged: Vec<Judged>,
    after: Option<String>,
    changed: Vec<String>,
}

fn look(work: &RecordWork, case: &Any, today: NaiveDate) -> Result<Seen, String> {
    let dir = tempfile::tempdir().expect("a folder");
    let path = dir.path().join("table.csv");
    if let Some(file) = case["file"].as_str() {
        std::fs::write(&path, file).expect("the table");
    }
    let entries = entries(work, case["text"].as_str().expect("a text"))?;
    let typed: Vec<Typed> = serde_json::from_value(case["typed"].clone()).unwrap_or_default();
    let nothing = Typed::new();
    let sheet = Sheet::open(&path, work)?;
    let list: Vec<Case<'_>> = (entries.iter().enumerate())
        .map(|(at, entry)| Case {
            entry,
            typed: typed.get(at).unwrap_or(&nothing),
            accepted: false,
        })
        .collect();
    let judged = sheet.judge(&list, today);
    let lines: Vec<String> = (judged.iter())
        .filter(|one| one.outcome == Outcome::Ready)
        .map(|one| sheet.new_line(&one.values))
        .collect();
    let content = sheet.table.with(&lines, &[], "table.csv")?;
    let after = (!lines.is_empty()).then(|| {
        assert!(sheet
            .table
            .replace_with(&path, &content, |_| ())
            .expect("saved"));
        std::fs::read_to_string(&path).expect("the table")
    });
    let changed = (case["changed"].as_array().into_iter().flatten())
        .map(|one| {
            let one = &judged[one[0].as_u64().expect("a number") as usize];
            sheet.changed_line(one.rows[0], &one.values)
        })
        .collect();
    Ok(Seen {
        judged,
        after,
        changed,
    })
}

#[test]
fn the_columns_of_a_supplier_are_known_in_each_language_of_the_app() {
    let shared = shared();
    for (kind, expected) in [
        ("name", Some(OfSupplier::Name)),
        ("vat", Some(OfSupplier::Vat)),
        ("others", None),
    ] {
        let all = shared["supplierColumns"][kind].as_array().expect("names");
        for name in all.iter().filter_map(Any::as_str) {
            assert_eq!(of_supplier(name), expected, "{name}");
        }
    }
}

#[test]
fn a_limit_can_say_today_in_each_language_of_the_app() {
    let shared = shared();
    let today = serde_json::from_value(shared["today"].clone()).expect("a day");
    for word in shared["todayWords"].as_array().expect("words") {
        let fields = json!([
            {"name": "Number", "type": "text", "key": true},
            {"name": "Date", "type": "date", "max": word},
        ]);
        let case = json!({
            "work": {"fields": fields},
            "text": r#"[{"number": "1", "date": "2026-12-24"}, {"number": "2", "date": "2026-12-25"}]"#,
        });
        let work = work_of(&shared, &case);
        assert_eq!(problems(&work), Vec::<String>::new(), "{word}");
        let seen = look(&work, &case, today).expect("entries");
        let outcomes: Vec<Outcome> = seen.judged.iter().map(|one| one.outcome).collect();
        assert_eq!(outcomes, [Outcome::Ready, Outcome::Unusual], "{word}");
    }
}

#[test]
fn entries_are_judged_as_in_the_shared_cases() {
    let shared = shared();
    let today = serde_json::from_value(shared["today"].clone()).expect("a day");
    for case in shared["cases"].as_array().expect("cases") {
        let about = case["about"].as_str().expect("a name");
        let work = work_of(&shared, case);
        assert_eq!(problems(&work), Vec::<String>::new(), "{about}");
        let seen = match (look(&work, case, today), case["error"].as_str()) {
            (Ok(seen), None) => seen,
            (Err(error), Some(expected)) => {
                assert_eq!(error, expected, "{about}");
                continue;
            }
            (Ok(_), Some(expected)) => panic!("{about}: expected {expected}"),
            (Err(error), None) => panic!("{about}: {error}"),
        };
        let outcomes: Vec<Outcome> = seen.judged.iter().map(|one| one.outcome).collect();
        assert_eq!(json!(outcomes), case["outcomes"], "{about}");
        let list = |of: &dyn Fn(usize, &Judged) -> Vec<Any>| -> Any {
            let all = seen.judged.iter().enumerate();
            json!(all.flat_map(|(at, one)| of(at, one)).collect::<Vec<_>>())
        };
        let or_none = |name: &str| case.get(name).cloned().unwrap_or(json!([]));
        let found = list(&|at, one| {
            (one.problems.iter())
                .map(|one| json!([at, one.field, one.what, one.why]))
                .collect()
        });
        assert_eq!(found, or_none("problems"), "{about}");
        let found = list(&|at, one| {
            (one.differences.iter())
                .map(|one| json!([at, one.field, one.old, one.new]))
                .collect()
        });
        assert_eq!(found, or_none("differences"), "{about}");
        assert_eq!(seen.after.as_deref(), case["after"].as_str(), "{about}");
        let changed: Vec<&str> = (case["changed"].as_array().into_iter().flatten())
            .filter_map(|one| one[1].as_str())
            .collect();
        assert_eq!(seen.changed, changed, "{about}");
    }
}

#[test]
fn settings_that_cannot_work_are_named() {
    for case in shared()["problems"].as_array().expect("cases") {
        let work: RecordWork = serde_json::from_value(case[0].clone()).expect("settings");
        assert_eq!(json!(problems(&work)), case[1]);
    }
}

#[test]
fn one_sentence_says_what_came_out() {
    for case in shared()["sentences"].as_array().expect("cases") {
        let counts: Counts = serde_json::from_value(case[0].clone()).expect("counts");
        assert_eq!(Some(counts.sentence().as_str()), case[1].as_str());
    }
}

#[test]
fn numbers_keep_every_digit_that_was_written() {
    let work = RecordWork {
        fields: vec![RecordField {
            name: "Amount".into(),
            kind: FieldType::Amount,
            key: true,
            ..RecordField::default()
        }],
        ..RecordWork::default()
    };
    let text = r#"[{"Amount": 9007199254740993.10, "text \"1.5\" {": "-2"}, {"Amount": -0.10}]"#;
    let found = entries(&work, text).expect("entries");
    assert_eq!(found[0][0].text, "9007199254740993.10");
    assert_eq!(found[0][1].name, "text \"1.5\" {");
    assert_eq!(found[1][0].text, "-0.10");
}

#[test]
fn a_long_text_with_many_brackets_takes_no_time() {
    let work = RecordWork::default();
    let start = std::time::Instant::now();
    let _ = entries(&work, &"[ {".repeat(60_000));
    assert!(start.elapsed().as_secs() < 5);
}

fn only_id() -> RecordWork {
    RecordWork {
        fields: vec![RecordField {
            name: "ID".into(),
            key: true,
            ..RecordField::default()
        }],
        ..RecordWork::default()
    }
}

#[test]
fn a_long_list_of_json_lines_is_taken_whole() {
    let lines = |count: usize| -> String {
        let all = (0..count).map(|at| format!("{{\"ID\":\"n{at}\"}}"));
        all.collect::<Vec<_>>().join("\n")
    };
    let work = only_id();
    assert_eq!(entries(&work, &lines(201)).expect("entries").len(), 201);
    assert_eq!(entries(&work, &lines(1000)).expect("entries").len(), 1000);
    let error = entries(&work, &lines(1001)).expect_err("too many");
    assert!(error.ends_with("There are 1001."), "{error}");
}

#[test]
fn too_many_other_brackets_are_told() {
    let work = only_id();
    let odd = "[1] ".repeat(400);
    let one = "{\"ID\":\"A\"}";
    assert_eq!(
        entries(&work, &format!("{one} {odd} {{\"ID\":\"B\"}}")).expect_err("one is not read"),
        "The text has so many other brackets that entries could be missed. Give the step only the entries."
    );
    // Nothing more can come there.
    let found = entries(&work, &format!("{one} {odd}")).expect("entries");
    assert_eq!(found.len(), 1);
    let table = format!("ID,Note\n{}", format!("A,{odd}\n").repeat(3));
    assert_eq!(entries(&work, &table).expect("entries").len(), 3);
}
