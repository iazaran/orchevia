use super::*;
use crate::private_mode::MayLeave;

const MAIL: &str = "From: Jan Peeters <jan.peeters@example.com>\nHello, please pay BE71 0961 2345 6769. Regards, Jan";

fn hides() -> Privacy {
    Privacy {
        may_leave: MayLeave::Hide,
        ..Privacy::default()
    }
}

fn veil() -> Veil {
    Veil::alone(&SqliteDb::open_in_memory().unwrap(), &hides())
}

/// The text as an AI gets it.
fn sent(veil: &Veil, text: &str) -> String {
    veil.learn(text);
    veil.finish(&veil.cover(text).unwrap()).unwrap()
}

fn left(veil: &Veil) -> Vec<String> {
    let left = veil.left_over();
    locked(&veil.left).clear();
    left
}

#[test]
fn a_value_has_one_stand_in_in_all_texts() {
    let veil = veil();
    let mail = sent(&veil, MAIL);
    for value in ["Jan", "Peeters", "example.com", "0961"] {
        assert!(!mail.contains(value), "{mail}");
    }
    assert!(mail.contains("From: Person 1 <Mail address 1>"), "{mail}");
    assert!(mail.contains("IBAN 1"), "{mail}");
    // The same account in another form, and a second one.
    let more = sent(&veil, "BE71096123456769 and DE89 3704 0044 0532 0130 00");
    assert_eq!(more, "IBAN 1 and IBAN 2");
    assert_eq!(veil.restore(&mail), MAIL);
    assert_eq!(
        veil.counts(),
        BTreeMap::from([(Kind::Person, 2), (Kind::Mail, 1), (Kind::Iban, 2)])
    );
}

/// Without its dots `10.1.23.4` reads like `10.12.3.4`.
#[test]
fn two_addresses_of_computers_are_never_one() {
    let veil = veil();
    let text = "From 10.1.23.4 to 10.12.3.4, and back to 10.1.23.4";
    let hidden = sent(&veil, text);
    assert_eq!(
        hidden,
        "From IP address 1 to IP address 2, and back to IP address 1"
    );
    assert_eq!(veil.restore(&hidden), text);
    // Two ways to write the same address.
    let same = sent(&veil, "2001:db8:0:0:0:0:0:1 or 2001:DB8::1");
    assert_eq!(same, "IP address 3 or IP address 3");
    // Some programs read 010 as 8.
    let zero = sent(&veil, "10.0.0.010, 10.0.0.8, 10.0.0.10 and 10.0.0.010");
    assert_eq!(
        zero,
        "IP address 4, IP address 5, IP address 6 and IP address 4"
    );
}

#[test]
fn an_answer_may_change_a_stand_in_a_little() {
    let veil = veil();
    sent(
        &veil,
        "From: Jan Peeters <a@example.com>\nFrom: Eva Maes <b@example.com>",
    );
    for (answer, whole) in [
        ("Dear person 1,", "Dear Jan Peeters,"),
        ("PERSON 1's bill", "Jan Peeters's bill"),
        ("Cher Personne 1", "Cher Jan Peeters"),
        ("Persoon 2 en Persoon 1", "Eva Maes en Jan Peeters"),
        ("**Person 1**", "**Jan Peeters**"),
        ("Persons 1 and 2", "Jan Peeters and Eva Maes"),
        ("Personen 1 und 2", "Jan Peeters und Eva Maes"),
        ("E-Mail-Adresse 2", "b@example.com"),
        ("mail_address_1", "a@example.com"),
        ("Person\u{a0}1", "Jan Peeters"),
        (
            "https://x.example/?q=Person%201",
            "https://x.example/?q=Jan%20Peeters",
        ),
    ] {
        assert_eq!(veil.restore(answer), whole);
        assert_eq!(left(&veil), Vec::<String>::new(), "{answer}");
    }
    // Not certain, so it stays and is told.
    for answer in ["Person 3", "Person 1.5", "Person 12"] {
        assert_eq!(veil.restore(answer), answer);
        assert_eq!(left(&veil), [answer]);
    }
    // "2" can be another person or two of something.
    assert_eq!(veil.restore("Person 1 and 2"), "Jan Peeters and 2");
    assert_eq!(left(&veil), ["Person 1 and 2"]);
    // An ordinary sentence about people is none.
    assert_eq!(veil.restore("1 person 2 nights"), "1 person 2 nights");
}

#[test]
fn words_that_look_like_a_stand_in_keep_their_place() {
    let veil = veil();
    let text = "Room for Person 1 and Person 2.\nFrom: Jan Peeters";
    let sent = sent(&veil, text);
    assert!(!sent.contains("Jan"));
    // Jan got a number that the text does not use itself.
    assert!(sent.contains("From: Person 3"), "{sent}");
    assert_eq!(veil.restore(&sent), text);
    assert_eq!(veil.counts(), BTreeMap::from([(Kind::Person, 1)]));
}

#[test]
fn values_keep_their_form_in_json_and_in_tables() {
    let veil = Veil {
        own: Arc::from(["Say \"Hi\", Ltd".to_string()]),
        ..veil()
    };
    let hidden = sent(&veil, "For Say \"Hi\", Ltd");
    assert_eq!(hidden, "For Hidden word 1");
    assert_eq!(
        veil.restore("{\"to\": \"Hidden word 1\"}"),
        "{\"to\": \"Say \\\"Hi\\\", Ltd\"}"
    );
    assert_eq!(
        veil.restore("```csv\nname,sum\nHidden word 1,5\n```\nHidden word 1.5"),
        "```csv\nname,sum\n\"Say \"\"Hi\"\", Ltd\",5\n```\nHidden word 1.5"
    );
    assert_eq!(
        veil.restore_file("out.csv", "Hidden word 1,5"),
        "\"Say \"\"Hi\"\", Ltd\",5"
    );
    let mut value = serde_json::json!({"files": [{"path": "Hidden word 1.txt"}]});
    veil.restore_json(&mut value);
    assert_eq!(value["files"][0]["path"], "Say \"Hi\", Ltd.txt");
}

#[test]
fn an_ai_can_change_a_part_of_a_text_that_it_saw_with_stand_ins() {
    let veil = veil();
    let text = "From: Jan Peeters\nIBAN: BE71 0961 2345 6769\nSum: 10\n";
    let seen = sent(&veil, text);
    let old = seen.lines().nth(1).unwrap();
    let new = format!("{old} (checked by Person 1)");
    assert_eq!(
        veil.replace(text, old, &new, false).unwrap(),
        "From: Jan Peeters\nIBAN: BE71 0961 2345 6769 (checked by Jan Peeters)\nSum: 10\n"
    );
    assert_eq!(veil.replace(text, "nothing", "x", false), Err(0));
    assert_eq!(veil.replace(text, "", "x", false), Err(0));
    assert_eq!(veil.replace("a a", "a", "b", false), Err(2));
    assert_eq!(veil.replace("a a", "a", "b", true).unwrap(), "b b");
}

#[test]
fn a_kind_that_is_turned_off_stays() {
    let db = SqliteDb::open_in_memory().unwrap();
    let privacy = Privacy {
        shown: vec![Kind::Mail],
        ..hides()
    };
    let veil = Veil::alone(&db, &privacy);
    let sent = sent(&veil, "From: Jan Peeters <info@example.com>");
    assert_eq!(sent, "From: Person 1 <info@example.com>");
}

#[test]
fn letters_of_this_module_in_a_text_never_become_a_value() {
    let veil = veil();
    sent(&veil, "From: Jan Peeters");
    let forged = char::from_u32(FIRST).unwrap();
    assert_eq!(sent(&veil, &format!("a{forged}b")), "a\u{fffd}b");
}

#[test]
fn the_note_names_parts_of_a_name_and_says_nothing_without_any() {
    let veil = veil();
    veil.learn(MAIL);
    let covered = veil.cover(MAIL).unwrap();
    let note = veil.written(&veil.note(&covered));
    assert!(note.contains("## Hidden values"), "{note}");
    assert!(
        note.contains("Person 2 is a part of the name Person 1."),
        "{note}"
    );
    assert!(!note.contains("Jan"));
    assert_eq!(veil.note("nothing here"), "");
}

#[test]
fn a_value_is_the_same_in_every_step_of_a_run_and_after_a_restart() {
    let db = Arc::new(SqliteDb::open_in_memory().unwrap());
    let workflow = crate::plain_steps_tests::flow("w", vec![]);
    db.upsert_workflow(&workflow).unwrap();
    for run in ["r1", "r2"] {
        db.create_run(run, "w", &HashMap::new()).unwrap();
    }
    let hide = |run: &str, text: &str| {
        let veil = Veil::of_run(&db, run, &hides()).unwrap();
        sent(&veil, text)
    };
    assert_eq!(hide("r1", "From: Jan Peeters"), "From: Person 1");
    assert_eq!(hide("r1", "From: Eva Maes"), "From: Person 2");
    // Nobody holds the values any more: they come from the database.
    assert_eq!(hide("r1", "From: Jan Peeters"), "From: Person 1");
    assert_eq!(hide("r1", "password: hunter2-long"), "password: Secret 1");
    assert_eq!(hide("r2", "From: Eva Maes"), "From: Person 1");

    let kept = db.hidden_values("r1").unwrap();
    let labels: Vec<_> = kept
        .iter()
        .map(|one| (one.label.as_str(), one.value.as_deref()))
        .collect();
    assert_eq!(
        labels,
        [
            ("Person 1", Some("Jan Peeters")),
            ("Person 2", Some("Eva Maes")),
            // A password is never saved.
            ("Secret 1", None),
        ]
    );
    // It gets a new number then, and the old one is told as left over.
    assert_eq!(hide("r1", "password: hunter2-long"), "password: Secret 2");
    let veil = Veil::of_run(&db, "r1", &hides()).unwrap();
    assert_eq!(veil.restore("Secret 1"), "Secret 1");
    assert_eq!(veil.left_over(), ["Secret 1"]);
}
