//! A date and a number as people write them in a language. Only a value that
//! has one meaning gets another form: `2027-03-03`, `1234.50` and `1234.50 EUR`,
//! also a sum in more than one currency. Everything else stays as it is, such as
//! `03/04/2027` and `1.234`, which is 1234 in a table from Berlin. The browser
//! twin is `src/lib/local-form.ts`; `src/test/local-form.json` pins both.

use crate::language::Language;
use chrono::{Datelike as _, NaiveDate};

const MONTHS: [(Language, [&str; 12]); 5] = [
    (
        Language::English,
        [
            "January",
            "February",
            "March",
            "April",
            "May",
            "June",
            "July",
            "August",
            "September",
            "October",
            "November",
            "December",
        ],
    ),
    (
        Language::French,
        [
            "janvier",
            "février",
            "mars",
            "avril",
            "mai",
            "juin",
            "juillet",
            "août",
            "septembre",
            "octobre",
            "novembre",
            "décembre",
        ],
    ),
    (
        Language::Dutch,
        [
            "januari",
            "februari",
            "maart",
            "april",
            "mei",
            "juni",
            "juli",
            "augustus",
            "september",
            "oktober",
            "november",
            "december",
        ],
    ),
    (
        Language::German,
        [
            "Januar",
            "Februar",
            "März",
            "April",
            "Mai",
            "Juni",
            "Juli",
            "August",
            "September",
            "Oktober",
            "November",
            "Dezember",
        ],
    ),
    (
        Language::Spanish,
        [
            "enero",
            "febrero",
            "marzo",
            "abril",
            "mayo",
            "junio",
            "julio",
            "agosto",
            "septiembre",
            "octubre",
            "noviembre",
            "diciembre",
        ],
    ),
];

/// The value as people write it, or as it is.
pub fn local(text: &str, language: Language) -> String {
    let bare = text.trim();
    let sum = || -> Option<Vec<String>> {
        let parts = bare.split(" + ");
        parts.map(|part| amount(part, language)).collect()
    };
    date(bare, language)
        .or_else(|| Some(sum()?.join(" + ")))
        .unwrap_or_else(|| text.to_string())
}

/// A number, alone or with its currency behind it: `EUR` or `$`.
fn amount(text: &str, language: Language) -> Option<String> {
    let Some((value, currency)) = text.split_once(' ') else {
        return number(text, language);
    };
    let code = currency.len() == 3 && currency.bytes().all(|sign| sign.is_ascii_uppercase());
    let sign = matches!(currency, "$" | "€" | "£" | "¥");
    let value = (code || sign).then(|| number(value, language))??;
    Some(format!("{value} {currency}"))
}

fn date(text: &str, language: Language) -> Option<String> {
    let plain = text.len() == 10
        && text.bytes().enumerate().all(|(at, sign)| match at {
            4 | 7 => sign == b'-',
            _ => sign.is_ascii_digit(),
        });
    let day = plain.then(|| NaiveDate::parse_from_str(text, "%Y-%m-%d").ok())??;
    let (_, months) = MONTHS.iter().find(|(one, _)| *one == language)?;
    let month = months.get(day.month0() as usize)?;
    let (number, year) = (day.day(), &text[..4]);
    Some(match language {
        Language::French if number == 1 => format!("1er {month} {year}"),
        Language::German => format!("{number}. {month} {year}"),
        Language::Spanish => format!("{number} de {month} de {year}"),
        _ => format!("{number} {month} {year}"),
    })
}

fn number(text: &str, language: Language) -> Option<String> {
    let (minus, rest) = match text.strip_prefix('-') {
        Some(rest) => ("-", rest),
        None => ("", text),
    };
    let (whole, part) = match rest.split_once('.') {
        Some((whole, part)) => (whole, Some(part)),
        None => (rest, None),
    };
    let digits = |text: &str| !text.is_empty() && text.bytes().all(|sign| sign.is_ascii_digit());
    // `007` is a name and no amount.
    let odd = whole.len() > 1 && whole.starts_with('0');
    if odd || !digits(whole) || !part.is_none_or(digits) {
        return None;
    }
    let part = match part {
        // `1.234`: the point can stand between thousands.
        Some(part) if part.len() == 3 && whole.len() <= 3 && whole != "0" => return None,
        // `Decimal::unmistaken` put the last zero there.
        Some(part) if part.len() == 4 && whole.len() <= 3 && whole != "0" => {
            Some(part.strip_suffix('0').unwrap_or(part))
        }
        part => part,
    };
    let (group, point) = match language {
        Language::English => (',', '.'),
        // It keeps the number on one line.
        Language::French => ('\u{a0}', ','),
        _ => ('.', ','),
    };
    let mut out = String::from(minus);
    for (at, sign) in whole.chars().enumerate() {
        if at > 0 && (whole.len() - at) % 3 == 0 {
            out.push(group);
        }
        out.push(sign);
    }
    if let Some(part) = part {
        out.push(point);
        out.push_str(part);
    }
    Some(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn dates_and_numbers_match_the_shared_cases() {
        let text = include_str!("../../../../src/test/local-form.json");
        let cases: serde_json::Value = serde_json::from_str(text).unwrap();
        for case in cases["values"].as_array().unwrap() {
            for (code, wanted) in case["shown"].as_object().unwrap() {
                let language = Language::parse(code).unwrap();
                let value = case["value"].as_str().unwrap();
                assert_eq!(local(value, language), wanted.as_str().unwrap(), "{code}");
            }
        }
        for value in cases["same"].as_array().unwrap() {
            for (language, _) in MONTHS {
                let value = value.as_str().unwrap();
                assert_eq!(local(value, language), value, "{}", language.code());
            }
        }
    }

    /// What Orchevia writes, its own check of facts reads with the same value.
    #[test]
    fn a_fact_check_reads_them_as_the_same_value() {
        for (language, months) in MONTHS {
            for month in 1..=months.len() {
                let day = format!("2027-{month:02}-13");
                let sources = [crate::claims::Source {
                    name: "Table".into(),
                    text: format!("Day: {day}. Sum: 1234.50 EUR"),
                    ..crate::claims::Source::default()
                }];
                let draft = format!(
                    "{}. {} EUR",
                    local(&day, language),
                    local("1234.50", language)
                );
                let report = crate::claims::check(&crate::claims::Question {
                    text: &draft,
                    about: None,
                    sources: &sources,
                    rules: &[],
                    pass: &[],
                });
                assert!(
                    report.pass && report.claims.len() == 2,
                    "{draft}: {report:?}"
                );
            }
        }
    }
}
