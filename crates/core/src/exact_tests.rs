use super::*;
use chrono::TimeZone;

fn decide(exact: Exact, reviewed: Option<&Reviewed>, now: DateTime<Utc>) -> Result<Exact, String> {
    super::decide(exact, reviewed, now, &|_| None)
}

fn time(hour: u32) -> DateTime<Utc> {
    Utc.with_ymd_and_hms(2026, 5, 4, hour, 0, 0).unwrap()
}

fn comment() -> Planned {
    Planned {
        node_id: "post".into(),
        step: "Post the comment".into(),
        target: "Pull request 42 of acme/shop".into(),
        place: "acme/shop#42".into(),
        account: "reviewer".into(),
        content: "Orders of 100 do not get free shipping.".into(),
        revision: "aaaaaaaaaa".into(),
        standing: "open".into(),
        ..Planned::new(Kind::Comment)
    }
}

fn asked(action: Planned) -> Exact {
    Exact {
        actions: vec![action],
        ..Exact::default()
    }
    .named()
}

fn yes(exact: &Exact, edits: Vec<Edit>) -> Reviewed {
    Reviewed {
        seen: exact.seen.clone(),
        edits,
        allow: Vec::new(),
    }
}

fn words(text: &str) -> Vec<Edit> {
    vec![Edit {
        node_id: "post".into(),
        content: Some(text.into()),
        ..Edit::default()
    }]
}

#[test]
fn a_yes_keeps_the_words_of_the_person() {
    let exact = asked(comment());
    let kept = decide(exact.clone(), Some(&yes(&exact, words("Better."))), time(9)).unwrap();
    assert_eq!(kept.actions[0].content, "Better.");
    assert!(kept.actions[0].edited);
    assert_eq!(kept.actions[0].made(), exact.actions[0].made());
    assert_eq!(kept.decided_at, Some(time(9)));
    // The same words are no change.
    let same = words(&exact.actions[0].content);
    let kept = decide(exact.clone(), Some(&yes(&exact, same)), time(9)).unwrap();
    assert!(!kept.actions[0].edited);
}

#[test]
fn a_yes_counts_only_for_what_the_person_saw() {
    let exact = asked(comment());
    let other = asked(Planned {
        content: "Another text.".into(),
        ..comment()
    });
    let refused = |reviewed: Option<&Reviewed>| decide(exact.clone(), reviewed, time(9));
    assert!(refused(None).unwrap_err().contains("Update Orchevia here"));
    assert!(refused(Some(&yes(&other, Vec::new())))
        .unwrap_err()
        .contains("changed since"));
    let foreign = vec![Edit {
        node_id: "push".into(),
        ..Edit::default()
    }];
    assert!(refused(Some(&yes(&exact, foreign))).is_err());
    let blocked = Exact {
        blocked: Some("A new commit.".into()),
        ..asked(comment())
    }
    .named();
    let answer = decide(blocked.clone(), Some(&yes(&blocked, Vec::new())), time(9));
    assert_eq!(answer.unwrap_err(), "A new commit.");
}

#[test]
fn changed_words_must_still_fit() {
    let tried = |action: Planned, edits: Vec<Edit>| {
        let exact = asked(action);
        decide(exact.clone(), Some(&yes(&exact, edits)), time(9))
    };
    assert!(tried(comment(), words(" \n")).is_err());
    let small = Planned {
        most: Some(5),
        ..comment()
    };
    assert!(tried(small, words("123456")).unwrap_err().contains("5"));
    let json = Planned {
        json: true,
        content: r#"{"a":1}"#.into(),
        ..comment()
    };
    assert!(tried(json.clone(), words(r#"{"a":2"#)).is_err());
    assert!(tried(json, words(r#"{"a":2}"#)).is_ok());
    let fixed = Planned {
        editable: false,
        ..comment()
    };
    assert!(tried(fixed.clone(), words("Other.")).is_err());
    assert!(tried(fixed, Vec::new()).is_ok());
    let app = Planned {
        content: String::new(),
        fields: vec![Field {
            name: "text".into(),
            value: "Hello".into(),
        }],
        ..comment()
    };
    let set = |name: &str| {
        vec![Edit {
            node_id: "post".into(),
            fields: Some(vec![FieldEdit {
                name: name.into(),
                value: "Hi".into(),
                at: None,
            }]),
            ..Edit::default()
        }]
    };
    let kept = tried(app.clone(), set("text")).unwrap();
    assert_eq!(kept.actions[0].words(), "text: Hi");
    assert!(tried(app, set("channel")).is_err());
}

#[test]
fn a_yes_is_over_when_anything_important_is_different() {
    let approved = Approved {
        approval: "gate".into(),
        row: 4,
        at: time(9),
        action: comment(),
        sources: Vec::new(),
    };
    let check = |now: Planned, sources: &[Checked], at| no_longer(&approved, &now, sources, at);
    assert_eq!(check(comment(), &[], time(10)), None);
    // Other words of the step do not matter: the approved ones are sent.
    let other = Planned {
        content: "New words of an AI.".into(),
        ..comment()
    };
    assert_eq!(check(other, &[], time(10)), None);
    let day = time(9) + Duration::hours(VALID_HOURS);
    assert_eq!(check(comment(), &[], day), None);
    assert!(check(comment(), &[], day + Duration::minutes(1)).is_some());
    // A clock that was set back does not make a yes last longer.
    assert!(check(comment(), &[], time(7)).is_some());
    for changed in [
        Planned {
            revision: "bbbbbbbbbb".into(),
            ..comment()
        },
        Planned {
            standing: "merged".into(),
            ..comment()
        },
        Planned {
            account: "somebody".into(),
            ..comment()
        },
        Planned {
            place: "acme/shop#43".into(),
            ..comment()
        },
    ] {
        assert!(
            check(changed.clone(), &[], time(10)).is_some(),
            "{changed:?}"
        );
    }
    let file = |now: Option<&str>| Checked {
        source: Source {
            kind: SourceKind::File,
            name: "prices.csv".into(),
            place: "/data/prices.csv".into(),
            version: "3:x".into(),
        },
        node_id: "read".into(),
        step: "Read the prices".into(),
        now: now.map(str::to_string),
    };
    assert_eq!(check(comment(), &[file(Some("3:x"))], time(10)), None);
    // Nobody could look, so this alone says nothing.
    assert_eq!(check(comment(), &[file(None)], time(10)), None);
    let changed = check(comment(), &[file(Some("4:y"))], time(10));
    assert_eq!(
        changed.unwrap(),
        "prices.csv was changed since it was read."
    );
    let gone = check(comment(), &[file(Some(""))], time(10));
    assert_eq!(gone.unwrap(), "prices.csv is not there any more.");
}

#[test]
fn a_file_is_known_by_what_is_in_it() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("Gäste.csv");
    assert!(file_source(&path).is_none());
    std::fs::write(&path, "a,b").unwrap();
    let first = file_source(&path).unwrap();
    assert_eq!(first.name, "Gäste.csv");
    std::fs::write(&path, "a,b").unwrap();
    assert_eq!(file_source(&path).unwrap(), first);
    std::fs::write(&path, "a,c").unwrap();
    assert_ne!(file_source(&path).unwrap().version, first.version);
    assert_eq!(fingerprint(dir.path()), "");
}

#[test]
fn two_values_with_one_name_are_told_apart_by_their_place() {
    let field = |name: &str, value: &str| Field {
        name: name.into(),
        value: value.into(),
    };
    let form = Planned {
        content: String::new(),
        fields: vec![
            field("tag", "red"),
            field("tag", "blue"),
            field("note", "x"),
        ],
        ..comment()
    };
    let tried = |edit: serde_json::Value| {
        let exact = asked(form.clone());
        let edit = serde_json::json!({"nodeId": "post", "fields": [edit]});
        let edits = vec![serde_json::from_value(edit).unwrap()];
        decide(exact.clone(), Some(&yes(&exact, edits)), time(9))
    };
    let kept = tried(serde_json::json!({"name": "tag", "value": "green", "at": 1})).unwrap();
    assert_eq!(kept.actions[0].words(), "tag: red\ntag: green\nnote: x");
    // An older page names only the value.
    let refused = tried(serde_json::json!({"name": "tag", "value": "green"})).unwrap_err();
    assert!(refused.contains("more than one value “tag”"), "{refused}");
    let kept = tried(serde_json::json!({"name": "note", "value": "y"})).unwrap();
    assert_eq!(kept.actions[0].fields[2].value, "y");
    for (name, at) in [("tag", 2), ("note", 7)] {
        let refused = tried(serde_json::json!({"name": name, "value": "y", "at": at}));
        assert!(refused.unwrap_err().contains("changed since"), "{name}");
    }
}
