use super::*;

const SHARED: &str = include_str!("../../../src/test/values.json");

fn shared() -> serde_json::Value {
    serde_json::from_str(SHARED).expect("the shared cases")
}

fn kind(value: &serde_json::Value) -> Kind {
    serde_json::from_value(value.clone()).expect("a kind")
}

fn style(value: &serde_json::Value) -> Style {
    Style {
        decimals: serde_json::from_value(value["decimals"].clone()).unwrap_or_default(),
        dates: serde_json::from_value(value["dates"].clone()).unwrap_or_default(),
    }
}

#[test]
fn values_match_the_shared_cases() {
    let cases = shared();
    let cases = cases["reads"].as_array().expect("cases").clone();
    assert!(cases.len() > 80);
    for case in cases {
        let text = case[1].as_str().expect("a text");
        let found = read(kind(&case[0]), text, style(&case[2]));
        match case[4].as_str() {
            None => {
                let found = found.unwrap_or_else(|unclear| panic!("{case}: {unclear:?}"));
                let said = found.map(|value| value.to_string());
                assert_eq!(said.as_deref(), case[3].as_str(), "{case}");
            }
            Some(why) => {
                let unclear = found.expect_err(&case.to_string());
                assert_eq!(unclear.why, why);
                let may: Vec<String> = serde_json::from_value(case[5].clone()).unwrap_or_default();
                assert_eq!(unclear.may, may, "{case}");
            }
        }
    }
}

#[test]
fn what_a_value_can_mean_is_clear_when_it_is_chosen() {
    let cases = shared();
    for case in cases["reads"].as_array().expect("cases") {
        for may in case[5].as_array().into_iter().flatten() {
            let text = may.as_str().expect("a text");
            let found = read(kind(&case[0]), text, Style::default());
            assert!(matches!(found, Ok(Some(_))), "{case}: {text}");
        }
    }
}

#[test]
fn the_currency_is_kept_apart() {
    for case in shared()["money"].as_array().expect("cases") {
        let text = case[0].as_str().expect("a text");
        let money = amount(text, Style::default())
            .expect("clear")
            .expect("there");
        assert_eq!(serde_json::json!(money.currencies), case[1], "{text}");
    }
}

#[test]
fn the_same_value_in_other_words_is_the_same() {
    for case in shared()["same"].as_array().expect("cases") {
        let one = |at: usize| {
            read(
                kind(&case[0]),
                case[at].as_str().expect("a text"),
                Style::default(),
            )
            .expect("clear")
            .expect("there")
        };
        let (a, b) = (one(1), one(2));
        assert_eq!(a.same(&b), case[3] == true, "{case}");
        assert_eq!(a.key() == b.key(), case[3] == true, "{case}");
    }
}

#[test]
fn values_beside_it_tell_how_a_source_writes() {
    for case in shared()["hints"].as_array().expect("cases") {
        let text = case[0].as_str().expect("a text");
        assert_eq!(
            serde_json::json!([text, decimals_of(text), day_order_of(text)]),
            *case
        );
    }
}

#[test]
fn sums_are_exact() {
    for case in shared()["sums"].as_array().expect("cases") {
        let numbers = case[0].as_array().expect("numbers").iter();
        let sum = numbers
            .map(|one| Decimal::plain(one.as_str().expect("a text")).expect("a number"))
            .reduce(|a, b| a.plus(b).expect("not too long"))
            .expect("a sum");
        assert_eq!(Some(sum.to_string().as_str()), case[1].as_str());
    }
    assert_eq!(Decimal::plain("1,5"), None);
    assert_eq!(Decimal::plain("1."), None);
    assert_eq!(Decimal::plain("1234567890123456789012345"), None);
    let number = Decimal::plain("1250.50").expect("a number");
    assert_eq!(number.with_comma(), "1250,50");
}

#[test]
fn products_and_shares_are_exact_until_they_are_rounded() {
    let of = |text: &str| Decimal::plain(text).expect("a number");
    let says = |number: Option<Decimal>| number.expect("not too long").to_string();
    assert_eq!(says(of("0.1").minus(of("0.30"))), "-0.20");
    assert_eq!(says(of("3.5").times(of("62.00"))), "217.000");
    assert_eq!(says(of("1").over(of("3"))), "0.3333333333");
    assert_eq!(says(of("-2").over(of("3"))), "-0.6666666667");
    assert_eq!(of("1").over(of("0.00")), None);
    let large = of("999999999999999999999999");
    assert_eq!(large.times(large), None);
    // A half goes away from zero.
    for (text, places, rounded) in [
        ("137.8125", 2, "137.81"),
        ("0.125", 2, "0.13"),
        ("-0.125", 2, "-0.13"),
        ("0.5", 0, "1"),
        ("-0.4", 0, "0"),
        ("7.1", 2, "7.1"),
    ] {
        assert_eq!(of(text).rounded(places).to_string(), rounded, "{text}");
    }
    assert_eq!(of("5").with_places(2).to_string(), "5.00");
    assert!(of("-0.00").is_zero() && !of("-0.00").is_negative());
    assert_eq!(of("-7.25").abs(), of("7.25"));
}

#[test]
fn money_in_a_sentence_has_two_decimals() {
    for (text, says) in [
        ("1900", "1,900.00"),
        ("1234567.5", "1,234,567.50"),
        ("-1000.00", "-1,000.00"),
        ("999.999", "999.999"),
        ("0", "0.00"),
    ] {
        assert_eq!(Decimal::plain(text).expect("a number").as_money(), says);
    }
}
