use super::*;
use serde_json::{json, Value};

const CASES: &str = include_str!("../../../src/test/claims.json");

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Case {
    name: String,
    text: String,
    about: Option<String>,
    #[serde(default)]
    sources: Vec<Source>,
    #[serde(default)]
    rules: Vec<Rule>,
    pass: bool,
    summary: String,
    claims: Vec<String>,
    #[serde(default)]
    broken: Vec<String>,
    taken_back: Option<String>,
}

fn name(value: impl Serialize) -> String {
    match json!(value) {
        Value::String(name) => name,
        other => other.to_string(),
    }
}

fn line(claim: &Claim) -> String {
    let passages: Vec<String> = claim
        .passages
        .iter()
        .map(|passage| format!("{}: {}", passage.source, passage.words))
        .collect();
    format!(
        "{} | {} | {} | {} | {} | {}",
        name(claim.verdict),
        name(claim.kind),
        claim.value,
        claim.words,
        claim.why,
        passages.join(" + ")
    )
}

fn in_units(text: &str, start: usize, end: usize) -> String {
    let units: Vec<u16> = text.encode_utf16().collect();
    String::from_utf16(&units[start..end]).unwrap()
}

#[test]
fn the_shared_cases() {
    let file: Value = serde_json::from_str(CASES).unwrap();
    let mut wrong = 0;
    for case in file["cases"].as_array().unwrap() {
        let case: Case = serde_json::from_value(case.clone()).unwrap();
        let report = check(&Question {
            text: &case.text,
            about: case.about.as_deref(),
            sources: &case.sources,
            rules: &case.rules,
            pass: &[],
        });
        for claim in &report.claims {
            assert_eq!(in_units(&case.text, claim.start, claim.end), claim.words);
            for passage in &claim.passages {
                assert!(
                    case.sources
                        .iter()
                        .any(|source| source.name == passage.source
                            && source.text.contains(&passage.words)),
                    "{}: {}",
                    case.name,
                    passage.words
                );
            }
        }
        let claims: Vec<String> = report.claims.iter().map(line).collect();
        let broken: Vec<String> = report
            .broken
            .iter()
            .map(|broken| format!("{} | {}", broken.words, broken.rule))
            .collect();
        let back = report.taken_back.as_ref().map(|back| {
            format!(
                "{} | {}: {}",
                back.why, back.passage.source, back.passage.words
            )
        });
        let same = report.pass == case.pass
            && report.summary == case.summary
            && claims == case.claims
            && broken == case.broken
            && back == case.taken_back;
        if !same {
            wrong += 1;
            let mut found = json!({
                "name": case.name, "pass": report.pass, "summary": report.summary, "claims": claims,
            });
            if !broken.is_empty() {
                found["broken"] = json!(broken);
            }
            if let Some(back) = back {
                found["takenBack"] = json!(back);
            }
            println!("another result: {found}");
        }
    }
    assert_eq!(wrong, 0, "cases with another result");
}

fn long_text(length: usize) -> String {
    let mut text = String::new();
    let mut number = 0;
    while text.len() < length {
        number += 1;
        let day = number % 28 + 1;
        text.push_str(&format!(
            "Guest {number}: arrival on {day} May 2027, check-in from 1{}:00, 2 adults, \
             {} EUR per night. Breakfast is included, parking costs 12 EUR per night. \
             20 % discount only if the stay is longer than 7 nights.\n",
            number % 10,
            80 + number % 50,
        ));
    }
    text
}

#[test]
fn long_texts_stay_fast() {
    let text = long_text(200_000);
    let commas = "11 May, 15:00, ".repeat(14_000);
    let nested = format!("{}{}", "[".repeat(100), "]".repeat(100));
    let words = "word ".repeat(40_000);
    let one = "a".repeat(200_000);
    let digits = "1.".repeat(100_000);
    let dashes = "- ".repeat(100_000);
    let table = "Noor,11 May,15:00\n".repeat(11_000);
    for (name, draft, source) in [
        ("long both", text.as_str(), text.as_str()),
        ("commas", commas.as_str(), commas.as_str()),
        ("table", table.as_str(), table.as_str()),
        ("nested", nested.as_str(), nested.as_str()),
        ("words", words.as_str(), text.as_str()),
        ("one word", one.as_str(), one.as_str()),
        ("digits", digits.as_str(), digits.as_str()),
        ("dashes", dashes.as_str(), dashes.as_str()),
    ] {
        let begin = std::time::Instant::now();
        let source = Source {
            name: "House".into(),
            text: source.into(),
            ..Source::default()
        };
        let report = check(&Question {
            text: draft,
            sources: &[source],
            ..Question::default()
        });
        // What was not looked at never passes.
        assert!(!report.pass || report.left_out == 0, "{name}");
        let took = begin.elapsed();
        assert!(took.as_secs() < 20, "{name} took {took:?}");
    }
}

/// A number that is not in the sources must never be called supported.
#[test]
fn a_changed_number_is_never_supported() {
    let file: Value = serde_json::from_str(CASES).unwrap();
    let digits = regex::Regex::new(r"\d+").unwrap();
    let mut tried = 0;
    for case in file["cases"].as_array().unwrap() {
        let case: Case = serde_json::from_value(case.clone()).unwrap();
        let ask = |text: &str| {
            check(&Question {
                text,
                about: case.about.as_deref(),
                sources: &case.sources,
                ..Question::default()
            })
        };
        let units: Vec<u16> = case.text.encode_utf16().collect();
        for claim in ask(&case.text).claims {
            let Some(number) = digits.find(&claim.words) else {
                continue;
            };
            if claim.verdict != Verdict::Supported {
                continue;
            }
            let other: u32 = number.as_str().parse::<u32>().unwrap() + 1;
            let mut words = claim.words.clone();
            words.replace_range(number.range(), &other.to_string());
            let text = format!(
                "{}{words}{}",
                String::from_utf16(&units[..claim.start]).unwrap(),
                String::from_utf16(&units[claim.end..]).unwrap()
            );
            tried += 1;
            for changed in ask(&text).claims {
                assert!(
                    changed.start != claim.start || changed.verdict != Verdict::Supported,
                    "{}: {} is supported by {:?}",
                    case.name,
                    changed.words,
                    changed.passages
                );
            }
        }
    }
    assert!(tried > 60, "{tried}");
}

#[test]
fn a_time_is_only_newer_when_that_is_certain() {
    let newer = |a: &str, b: &str| is_newer(Some(a), Some(b));
    assert!(newer("2027-05-10T14:12:00+02:00", "2027-05-10T12:11:00Z"));
    assert!(!newer("2027-05-10T14:12:00+02:00", "2027-05-10T12:12:00Z"));
    assert!(newer("2027-05-11", "2027-05-10"));
    assert!(!newer("2027-05-10", "2027-05-10"));
    // A day without a time can end after this moment.
    assert!(!newer("2027-05-10", "2027-05-10T09:00:00Z"));
    assert!(newer("2027-05-12", "2027-05-10T09:00:00Z"));
    // Nobody knows the zones of these two.
    assert!(!newer("2027-05-10T14:12:00", "2027-05-10T09:00:00"));
    assert!(newer("2028-03-01T00:00:00Z", "2028-02-29T23:59:00Z"));
    assert!(!is_newer(Some("2027-05-10"), None));
    assert!(!newer("today", "yesterday"));
    assert_eq!(
        spoken_time("2027-05-10T14:12:00+02:00").unwrap(),
        "10 May at 14:12"
    );
    assert_eq!(spoken_time("2027-05-10").unwrap(), "10 May");
    assert_eq!(spoken_time("soon"), None);
}

#[test]
fn a_report_for_people_quotes_the_sources() {
    let sources = [
        Source {
            name: "Booking".into(),
            text: "Confirmed, Iman, 12 May, check-in unknown".into(),
            ..Source::default()
        },
        Source {
            name: "Mail".into(),
            text: "I have to cancel.".into(),
            at: Some("2027-05-10T14:12:00+02:00".into()),
            by: Some("Iman".into()),
            theirs: true,
            ..Source::default()
        },
    ];
    let question = Question {
        text: "Dear Iman, you can arrive at 10:00.",
        sources: &sources[..1],
        ..Question::default()
    };
    let report = check(&question);
    assert_eq!(
        report.describe(),
        "1 fact checked, 1 has no source.\n\
         - “you can arrive at 10:00”: has no source. A source says that this is not confirmed.\n  \
         Booking: “Confirmed, Iman, 12 May, check-in unknown”"
    );
    let problems = report.problems(&[]);
    assert_eq!(problems.len(), 1);
    assert_eq!(problems[0].words, "you can arrive at 10:00");
    // The key stays while other words change.
    let other = check(&Question {
        text: "Dear Iman, thank you. As you wish, you can arrive at 10:00. Until then.",
        ..question.clone()
    });
    assert_eq!(other.problems(&[])[0].key, problems[0].key);
    // A person can let a verdict pass.
    let pass = [Verdict::NotSupported];
    assert!(
        check(&Question {
            pass: &pass,
            ..question.clone()
        })
        .pass
    );
    // A cancellation is never let through that way.
    let back = check(&Question {
        pass: &pass,
        sources: &sources,
        ..question
    });
    assert!(!back.pass);
    assert_eq!(
        back.taken_back.unwrap().why,
        "Iman cancelled on 10 May at 14:12."
    );
}

#[test]
fn the_names_in_json_are_the_ones_of_the_browser() {
    let report = check(&Question {
        text: "The price is 100 EUR.",
        ..Question::default()
    });
    assert_eq!(
        json!(report),
        json!({
            "pass": false,
            "summary": "1 fact checked, 1 has no source.",
            "claims": [{
                "kind": "price", "words": "100 EUR", "start": 13, "end": 20,
                "value": "100 EUR", "verdict": "notSupported",
                "why": "No source says this.", "key": "100 EUR ()",
            }],
        })
    );
    assert_eq!(find("The price is 100 EUR.")[0].value, "100 EUR");
}
