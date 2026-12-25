//! The same drafts in the five languages, which the checks must judge alike.
//! `src/lib/drafts.test.ts` reads the same file.

use crate::checks::{broken, Check, Given};
use crate::claims::{check, Question, Source};
use serde_json::{json, Value};
use std::collections::HashMap;

fn shared() -> Value {
    serde_json::from_str(include_str!("../../../src/test/drafts.json")).unwrap()
}

fn text(value: &Value) -> &str {
    value.as_str().expect("a text")
}

/// What the fact check says about a draft, without the words of the draft.
fn facts(draft: &str, source: &str) -> Value {
    let sources = [Source {
        name: "Booking".into(),
        text: source.into(),
        ..Source::default()
    }];
    let report = check(&Question {
        text: draft,
        about: None,
        sources: &sources,
        rules: &[],
        pass: &[],
    });
    let line = |claim: &crate::claims::Claim| {
        let (verdict, kind) = (json!(claim.verdict), json!(claim.kind));
        format!("{} {} {}", text(&verdict), text(&kind), claim.value)
    };
    json!(report.claims.iter().map(line).collect::<Vec<_>>())
}

fn breaks(never: &str, answer: &str, booking: &str) -> usize {
    let rule: Check = serde_json::from_value(json!({
        "says": "My rule",
        "test": {"kind": "promise", "never": never, "confirmedBy": ["{{input.booking}}"]},
    }))
    .unwrap();
    let given = Given {
        vars: HashMap::from([("input.booking".to_string(), booking.to_string())]),
        used: vec!["input.booking".into()],
        ..Given::default()
    };
    broken(&[&rule], answer, &given).len()
}

#[test]
fn a_draft_has_the_same_facts_whatever_language_it_and_the_booking_have() {
    let shared = shared();
    let drafts = shared["drafts"].as_array().unwrap();
    assert_eq!(drafts.len(), 5);
    for draft in drafts {
        for other in drafts {
            for part in ["right", "wrong", "today"] {
                assert_eq!(
                    facts(text(&draft[part]), text(&other["source"])),
                    shared[part],
                    "{} beside {}: {part}",
                    draft["language"],
                    other["language"]
                );
            }
        }
    }
}

#[test]
fn a_promise_breaks_a_rule_until_something_confirms_it() {
    let shared = shared();
    let drafts = shared["drafts"].as_array().unwrap();
    let by_all = shared["confirmedByAll"].as_array().unwrap();
    for draft in drafts {
        for (never, promise) in draft["promises"].as_object().unwrap() {
            let about = format!("{never}: {promise}");
            assert_eq!(breaks(never, text(promise), ""), 1, "{about}");
            assert_eq!(breaks(never, text(&draft["harmless"]), ""), 0, "{about}");
            for other in drafts {
                if other == draft || by_all.contains(&json!(never)) {
                    let confirmed = text(&other["promises"][never]);
                    let left = breaks(never, text(promise), confirmed);
                    assert_eq!(left, 0, "{about}, confirmed by {confirmed}");
                }
            }
        }
    }
}

#[test]
fn money_that_goes_back_is_a_refund_and_money_set_aside_is_none() {
    let shared = shared();
    let all = shared["refunds"].as_object().unwrap();
    assert_eq!(all.len(), 5);
    for (language, texts) in all {
        for (part, wanted) in [("told", 1), ("none", 0)] {
            for one in texts[part].as_array().unwrap() {
                let found = breaks("refund", text(one), "");
                assert_eq!(found, wanted, "{language}: {one}");
            }
        }
    }
}

#[test]
fn private_words_are_found_in_each_language() {
    let shared = shared();
    for draft in shared["drafts"].as_array().unwrap() {
        let personal = text(&draft["personal"]);
        let found: Vec<Value> = (crate::private_text::find(personal, &[]).iter())
            .map(|one| json!([one.kind, &personal[one.start..one.end]]))
            .collect();
        assert_eq!(json!(found), shared["personal"], "{}", draft["language"]);
        assert!(crate::private_text::find(text(&draft["harmless"]), &[]).is_empty());
    }
}
