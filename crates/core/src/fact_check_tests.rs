use super::*;
use crate::actions::Kind;
use crate::exact::{Field, Planned};
use std::time::{Duration, SystemTime};

#[test]
fn the_words_that_go_out_are_read_like_in_the_browser() {
    #[derive(Deserialize)]
    struct Fixture {
        outgoing: Vec<Case>,
    }
    #[derive(Deserialize)]
    struct Case {
        name: String,
        action: Action,
        text: String,
    }
    #[derive(Deserialize)]
    struct Action {
        title: Option<String>,
        content: String,
        #[serde(default)]
        fields: Vec<Field>,
        #[serde(default)]
        json: bool,
    }
    let fixture = include_str!("../../../src/test/fact-check.json");
    let fixture: Fixture = serde_json::from_str(fixture).unwrap();
    for case in fixture.outgoing {
        let action = Planned {
            title: case.action.title,
            content: case.action.content,
            fields: case.action.fields,
            json: case.action.json,
            ..Planned::new(Kind::Message)
        };
        assert_eq!(action.outgoing(), case.text, "{}", case.name);
    }
}

fn folder_source() -> FactSource {
    FactSource {
        name: "Notes".into(),
        from: SourceFrom::Folder,
        ..FactSource::default()
    }
}

#[test]
fn a_folder_gives_the_files_that_name_the_person() {
    let dir = tempfile::tempdir().unwrap();
    let say = |name: &str, text: &str, age: u64| {
        let path = dir.path().join(name);
        std::fs::write(&path, text).unwrap();
        let file = std::fs::File::options().write(true).open(&path).unwrap();
        file.set_modified(SystemTime::now() - Duration::from_secs(age))
            .unwrap();
    };
    say("old.txt", "Noor asked for a cot.", 100);
    say("new.md", "Confirmed: نور, 11 May (Noor)", 10);
    say("Noor.csv", "room,12", 50);
    say("iman.txt", "Iman, 12 May", 5);
    say("noor.png", "not a text", 1);
    say(".noor.txt", "hidden", 1);
    std::fs::write(dir.path().join("noor.html"), [0u8, 159, 146, 150]).unwrap();
    say(
        "mail.eml",
        "From: Noor <noor@example.test>\r\nSubject: Room\r\nDate: Mon, 10 May 2027 14:12:00 +0200\r\n\r\nConfirmed, 20 % discount.\r\n",
        20,
    );
    let (found, notes) = of_folder(dir.path(), &folder_source(), "Noor Haddad").unwrap();
    let names: Vec<&str> = found.iter().map(|one| one.name.as_str()).collect();
    let wanted = [
        "Notes: new.md",
        "Notes: mail.eml",
        "Notes: Noor.csv",
        "Notes: old.txt",
    ];
    assert_eq!(names, wanted);
    assert!(found[0].saved && !found[0].theirs);
    // Anybody can write a mail: it has its own time, and it confirms nothing.
    assert_eq!(found[1].at.as_deref(), Some("2027-05-10T14:12:00+02:00"));
    assert!(found[1].theirs && !found[1].saved);
    assert_eq!(found[1].by.as_deref(), Some("Noor (noor@example.test)"));
    assert_eq!(notes, ["noor.html could not be read."]);
    assert_eq!(
        of_folder(dir.path(), &folder_source(), "نور")
            .unwrap()
            .0
            .len(),
        1
    );
    let gone = of_folder(&dir.path().join("gone"), &folder_source(), "Noor");
    assert!(gone
        .unwrap_err()
        .starts_with("The source 'Notes' cannot be read:"));
}

#[cfg(unix)]
#[test]
fn a_link_in_a_folder_is_not_followed() {
    let dir = tempfile::tempdir().unwrap();
    let other = tempfile::tempdir().unwrap();
    std::fs::write(other.path().join("secret.txt"), "Noor, 20 % discount").unwrap();
    let link = dir.path().join("noor.txt");
    std::os::unix::fs::symlink(other.path().join("secret.txt"), link).unwrap();
    let (found, _) = of_folder(dir.path(), &folder_source(), "Noor").unwrap();
    assert!(found.is_empty());
}

#[test]
fn a_full_folder_says_what_was_left_out() {
    let dir = tempfile::tempdir().unwrap();
    for number in 0..MOST_FOUND + 1 {
        std::fs::write(dir.path().join(format!("{number}.txt")), "Noor").unwrap();
    }
    let (found, notes) = of_folder(dir.path(), &folder_source(), "Noor").unwrap();
    assert_eq!(found.len(), MOST_FOUND);
    assert_eq!(
        notes,
        ["More than 40 files of 'Notes' name “Noor”. Only the newest were compared."]
    );
}

#[test]
fn a_rule_can_name_a_folder_as_the_only_source() {
    let source = |name: &str| Source {
        name: name.into(),
        text: "Confirmed, Lina, 15 May, 20 % discount confirmed".into(),
        ..Source::default()
    };
    let report = |name: &str| {
        let evidence = Evidence {
            sources: vec![source(name)],
            rules: vec![Rule {
                says: "No discounts".into(),
                never: Never::Discount,
                words: Vec::new(),
                except_confirmed: true,
                source: Some("Bookings".into()),
            }],
            ..Evidence::default()
        };
        evidence.check("Dear Lina, you get 20 % off.")
    };
    assert!(report("Bookings").pass);
    assert!(report("Bookings: lina.txt").pass);
    assert!(!report("Bookings old").pass);
    assert!(!report("Mails").pass);
}

#[test]
fn settings_keep_their_shape() {
    let raw = serde_json::json!({
        "about": "{{input.guest}}",
        "sources": [
            {"name": "Booking", "from": "text", "text": "{{node.a.output}}", "at": "2027-05-01", "theirs": true},
            {"name": "Mails", "from": "mail"}
        ],
        "rules": [{"says": "No discounts", "never": "discount", "exceptConfirmed": true}],
        "pass": ["unclear"]
    });
    let check: FactCheck = serde_json::from_value(raw.clone()).unwrap();
    assert_eq!(serde_json::to_value(&check).unwrap(), raw);
    assert_eq!(problems(&check), Vec::<String>::new());
    let names: Vec<&str> = templates(&check)
        .into_iter()
        .filter(|one| one.contains("{{"))
        .collect();
    assert_eq!(names, ["{{node.a.output}}", "{{input.guest}}"]);
}

#[test]
fn one_sentence_says_why_a_text_is_not_ready() {
    let evidence = Evidence {
        sources: vec![Source {
            name: "Booking".into(),
            text: "Confirmed, Noor, 11 May, check-in 15:00".into(),
            ..Source::default()
        }],
        ..Evidence::default()
    };
    let why = |text: &str| {
        let report = evidence.check(text);
        why_not(&report, &report.problems(&[]))
    };
    assert_eq!(why("Welcome, Noor. Check-in starts at 15:00."), None);
    let one = why("Welcome, Noor. Check-in starts at 14:00.").unwrap();
    assert_eq!(one.why, "“14:00”: A source says something else.");
    assert_eq!(
        one.passage.unwrap().words,
        "Confirmed, Noor, 11 May, check-in 15:00"
    );
    let two = why("Welcome, Noor. Check-in starts at 14:00. You get 20 % off.").unwrap();
    assert!(two.why.ends_with(" One more is open."), "{}", two.why);
}
