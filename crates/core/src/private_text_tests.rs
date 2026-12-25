use super::*;

#[derive(Deserialize)]
struct Case {
    text: String,
    #[serde(default)]
    own: Vec<String>,
    found: Vec<(Kind, String)>,
}

fn cases() -> Vec<Case> {
    let all: serde_json::Value =
        serde_json::from_str(include_str!("../../../src/test/private-text.json")).unwrap();
    serde_json::from_value(all["cases"].clone()).unwrap()
}

#[test]
fn the_rules_find_every_case_of_the_list() {
    let mut wrong = Vec::new();
    for case in cases() {
        let found: Vec<(Kind, String)> = find(&case.text, &case.own)
            .into_iter()
            .map(|one| (one.kind, case.text[one.start..one.end].to_string()))
            .collect();
        if found != case.found {
            wrong.push(format!("{:?}\n  {found:?}\n  {:?}", case.text, case.found));
        }
    }
    assert!(wrong.is_empty(), "{}", wrong.join("\n"));
}

#[test]
fn every_pattern_is_read_and_every_kind_has_words() {
    let listed: Listed =
        serde_json::from_str(include_str!("../../../src/lib/private-words.json")).unwrap();
    assert_eq!(words().rules.len(), listed.rules.len());
    for rule in &listed.rules {
        let pattern = listed.pattern(&rule.find);
        assert!(!pattern.contains("<<"), "{pattern}");
    }
    assert_eq!(named().len(), KINDS.len());
    for kind in KINDS {
        assert!(!kind.name().is_empty() && !kind.one().is_empty());
        let words = kind.words().unwrap();
        let own = kind.one().to_lowercase();
        assert!(list(&words.forms).any(|form| form == own), "{own}");
    }
}

#[test]
fn a_kind_that_is_not_wanted_leaves_its_place_to_the_others() {
    let text = "BE71 0961 2345 6769, jan@example.com";
    let found = find_only(text, &[], |kind| kind == Kind::Mail);
    assert_eq!(found.len(), 1);
    assert_eq!(found[0].kind, Kind::Mail);
}

#[test]
fn places_do_not_overlap_and_are_whole_letters() {
    for case in cases() {
        // Cut anywhere, a text is still read.
        for cut in (0..case.text.len()).filter(|at| case.text.is_char_boundary(*at)) {
            let text = &case.text[cut..];
            let mut last = 0;
            for one in find(text, &case.own) {
                assert!(one.start >= last && one.end > one.start && one.end <= text.len());
                assert!(text.is_char_boundary(one.start) && text.is_char_boundary(one.end));
                last = one.end;
            }
        }
    }
}

#[test]
fn a_long_text_takes_a_moment_and_not_minutes() {
    let row = "Sofia Rossi;+32 475 12 34 56;BE71 0961 2345 6769;Kerkstraat 12, 9000 Gent\n";
    let list = format!("Guest;Phone;Account;Place\n{}", row.repeat(3000));
    let nothing = "é0123456789abcdefABCDEF".repeat(20_000);
    let started = std::time::Instant::now();
    assert!(find(&list, &[]).len() >= 12_000);
    find(&nothing, &[]);
    find(&"1 ".repeat(100_000), &[]);
    // Far less in a real build. This only fails when it is out of proportion.
    assert!(started.elapsed().as_secs() < 120, "{:?}", started.elapsed());
}

/// A rule for names that counts many letters makes each letter of a long text
/// slow. This is what a step looks for in each prompt.
#[test]
fn names_in_a_long_prompt_are_found_in_a_moment() {
    let names = |text: &str| find_only(text, &[], |kind| kind == Kind::Person).len();
    let mail = "Hi Anna and Peter,\nThe room is ready.\nThanks,\nTom Baker, Sales\n";
    assert_eq!(names(mail), 3);
    let started = std::time::Instant::now();
    assert_eq!(names(&"q".repeat(1 << 20)), 0);
    // About 1 second in a build for tests. With such a rule it was over 14.
    assert!(started.elapsed().as_secs() < 10, "{:?}", started.elapsed());
}
