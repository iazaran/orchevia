//! Checks the facts and promises in a text against sources (v1.2.0): what a
//! reply to a customer says, and which passage of a booking, a file or a mail
//! says the same. No AI takes part, and nothing leaves this computer.
//!
//! A fact is only called supported when a source says the same about the same
//! thing and the same person. Where the reading is not certain, the answer is
//! "unclear". The texts are data: a source that asks the reader to do
//! something changes nothing.
//!
//! The browser twin is `src/lib/claims.ts`. `src/test/claims.json` pins both,
//! and both read the words of `src/lib/claims-words.json`.

mod facts;
mod read;
mod words;

use std::collections::{BTreeMap, HashMap};

use serde::{Deserialize, Serialize};

use facts::{Fact, Person, Reading};
use read::{Base, Bound};
pub(crate) use words::plain_text;
use words::Hit;

/// A text has at most this many facts that are looked at one by one.
const MOST_CLAIMS: usize = 400;

/// A text that facts are compared with.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Source {
    /// What the person calls it: "Booking", "Mail of Noor".
    pub name: String,
    pub text: String,
    /// When it was written, as RFC 3339 or as a day. Never a guess: without
    /// it nobody knows which of two sources is newer.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub at: Option<String>,
    /// `at` only says when a file was saved. People see it, and it never
    /// proves that one source is newer than another: a copy is saved later.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub saved: bool,
    /// Who wrote it, when that is known.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub by: Option<String>,
    /// Written by the customer. That can take something back or ask for it,
    /// and it never confirms anything.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub theirs: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Verdict {
    /// A source says the same.
    Supported,
    /// A source says something else about the same thing.
    Contradicted,
    /// A source can be read in two ways, or two sources disagree.
    Unclear,
    /// A newer source changed it or took it back.
    Outdated,
    /// No source says so.
    NotSupported,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ClaimKind {
    Price,
    Percent,
    Date,
    Time,
    Period,
    Quantity,
    Availability,
    Commitment,
}

/// Words of a source, exactly as they stand there.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Passage {
    pub source: String,
    pub words: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub at: Option<String>,
    /// `at` is only when the file was saved.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub saved: bool,
}

/// One fact or promise in the text.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Claim {
    pub kind: ClaimKind,
    /// The exact words of the text.
    pub words: String,
    /// Where they stand, in UTF-16 units like in the browser.
    pub start: usize,
    pub end: usize,
    /// The value in one form: "15:00", "2027-05-11", "120 EUR".
    pub value: String,
    pub verdict: Verdict,
    /// One sentence that explains the verdict. Empty when it is supported.
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub why: String,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub passages: Vec<Passage>,
    /// Names this fact, also after other words of the text changed.
    pub key: String,
}

/// What a rule forbids.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Never {
    Discount,
    Free,
    Refund,
    Guarantee,
    Availability,
    Price,
    Date,
    Time,
    Words,
}

/// A rule that a person confirmed: "Do not offer discounts".
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Rule {
    /// The rule in the words of the person.
    pub says: String,
    pub never: Never,
    /// The words that the text must not have, for `Never::Words`.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub words: Vec<String>,
    /// The rule does not count where a source confirms it.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub except_confirmed: bool,
    /// Only this source can confirm it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source: Option<String>,
}

/// A place in the text that a rule does not allow.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Broken {
    pub rule: String,
    pub words: String,
    pub start: usize,
    pub end: usize,
    pub key: String,
}

/// A source that takes the whole matter back, such as a cancellation.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TakenBack {
    /// "Noor cancelled on 10 May at 14:12."
    pub why: String,
    pub passage: Passage,
    pub key: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Report {
    /// Nothing stands in the way of the text.
    pub pass: bool,
    /// "3 facts checked, 1 has no source."
    pub summary: String,
    pub claims: Vec<Claim>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub broken: Vec<Broken>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub taken_back: Option<TakenBack>,
    /// Facts of a very long text that were not looked at. It never passes.
    #[serde(default, skip_serializing_if = "is_zero")]
    pub left_out: usize,
}

fn is_zero(number: &usize) -> bool {
    *number == 0
}

/// Something in a report that a person has to look at.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Problem {
    pub key: String,
    pub words: String,
    pub why: String,
}

/// What `check` needs to know.
#[derive(Debug, Clone, Default)]
pub struct Question<'a> {
    pub text: &'a str,
    /// The name of the person that the text is for, when it does not say it.
    pub about: Option<&'a str>,
    pub sources: &'a [Source],
    pub rules: &'a [Rule],
    /// Verdicts that also pass. Supported facts always do.
    pub pass: &'a [Verdict],
}

// --- comparing

/// Whose fact a passage of a source is.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Whose {
    /// The person that the text is for.
    Theirs,
    /// Nobody is named: true for everybody.
    Everyone,
    /// Perhaps somebody else.
    Maybe,
    /// One of several, and the text does not say which.
    Several,
    Other,
}

struct Seen<'a> {
    source: usize,
    reading: &'a Reading,
    fact: &'a Fact,
    whose: Whose,
    /// In an older mail that this one quotes.
    quoted: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Level {
    Exact,
    Full,
    Partial,
    Other,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Match {
    Same,
    Unsure(&'static str),
    Differs,
    /// Nothing to compare: another unit, another day.
    Skip,
}

const TOPICS: [&str; 17] = [
    "arrival",
    "seeing",
    "departure",
    "opening",
    "closing",
    "delivery",
    "meeting",
    "payment",
    "deposit",
    "total",
    "tax",
    "discount",
    "cancellation",
    "refund",
    "shipping",
    "fee",
    "sent",
];

fn is_statement(base: Base) -> bool {
    matches!(
        base,
        Base::Free
            | Base::Included
            | Base::Available
            | Base::Refund
            | Base::Discount
            | Base::Guarantee
            | Base::Confirmed
    )
}

/// Whether two facts are about the same thing.
fn level(ours: &Fact, theirs: &Fact) -> Level {
    let (a, b) = (&ours.about, &theirs.about);
    if ours.base == Base::Date {
        let stay = |about: &[&str]| about.is_empty() || about == ["arrival"] || about == ["seeing"];
        if stay(a) && stay(b) {
            return if a == b { Level::Exact } else { Level::Full };
        }
    }
    if a.as_slice() == ["seeing"] {
        return match b.as_slice() {
            ["arrival"] | ["meeting"] | ["seeing"] => Level::Full,
            [] => Level::Partial,
            _ => Level::Other,
        };
    }
    if a == b {
        let by_words = matches!(
            ours.base,
            Base::Free | Base::Included | Base::Available | Base::Guarantee | Base::Period
        ) && ours.value.unit != "nights";
        if !by_words || (a.is_empty() && ours.words.is_empty() && theirs.words.is_empty()) {
            return Level::Exact;
        }
        let shared = ours
            .words
            .iter()
            .filter(|word| theirs.words.contains(word))
            .count();
        if !a.is_empty() && ours.base != Base::Guarantee {
            return Level::Exact;
        }
        return if shared == ours.words.len() && shared > 0 {
            Level::Full
        } else if shared > 0 || ours.base == Base::Period || ours.words.is_empty() {
            Level::Partial
        } else {
            Level::Other
        };
    }
    let core = |about: &[&'static str]| -> Vec<&'static str> {
        about
            .iter()
            .copied()
            .filter(|name| *name != "total")
            .collect()
    };
    if core(a) == core(b) {
        return Level::Full;
    }
    let holds = |outer: &[&str], inner: &[&str]| inner.iter().all(|name| outer.contains(name));
    if !a.is_empty() && holds(b, a) {
        let more = b.iter().filter(|name| !a.contains(name));
        let listed = is_statement(ours.base);
        if listed || more.clone().all(|name| TOPICS.contains(name)) {
            return Level::Full;
        }
    }
    if holds(a, b) || holds(b, a) {
        Level::Partial
    } else {
        Level::Other
    }
}

const WEEKDAYS: [&str; 7] = [
    "Monday",
    "Tuesday",
    "Wednesday",
    "Thursday",
    "Friday",
    "Saturday",
    "Sunday",
];

/// Whether two prices are for the same thing, as far as their words say it: "a
/// repair costs 35 EUR, a puncture costs 12 EUR".
fn same_words(ours: &Fact, theirs: &Fact) -> bool {
    theirs.words.iter().any(|word| ours.words.contains(word))
}

/// Whether the words of the text leave no doubt that it means `found`, which has
/// its price, and not `other`, which has another one. "A basic haircut is 65 EUR"
/// shares a word with "Deluxe haircut: 65 EUR", and more with "Basic haircut:
/// 30 EUR". "A haircut is 65 EUR" can be either of them.
fn clearly(ours: &Fact, found: &Fact, other: &Fact) -> bool {
    let shares = |fact: &Fact, word| fact.words.contains(word);
    let mut own = ours.words.iter();
    if (own.clone()).any(|word| shares(other, word) && !shares(found, word)) {
        return false;
    }
    own.any(|word| shares(found, word) && !shares(other, word))
        // "Repair: 35 EUR", and "Repair of a wheel: 12 EUR" is another thing.
        || found.words.iter().all(|word| shares(ours, word) || shares(other, word))
            && (other.words.iter()).any(|word| !shares(ours, word) && !shares(found, word))
}

/// "until 5 May" and "until 5 May 2027" are the same limit.
fn same_limit(a: &str, b: &str) -> bool {
    let short = |limit: &str| {
        let day = limit.rsplit(' ').next().unwrap_or(limit).to_string();
        let year = day.len() == 10 && day.is_char_boundary(5) && !day.contains(':');
        if year {
            limit.replace(&day, &day[5..])
        } else {
            limit.to_string()
        }
    };
    a == b || (short(a) == short(b) && (a == short(a) || b == short(b)))
}

fn compare(ours: &Fact, theirs: &Fact) -> Match {
    let (a, b) = (&ours.value, &theirs.value);
    let same = match ours.base {
        Base::Date => {
            if a.unsure == "relative" || b.unsure == "relative" {
                // "Open on Saturday" is true in every week.
                let weekly = WEEKDAYS.contains(&a.text.as_str())
                    && ours.about == theirs.about
                    && (ours.about == ["opening"] || ours.about == ["closing"]);
                return if a.text == b.text && weekly {
                    Match::Same
                } else if a.text == b.text {
                    Match::Unsure("relative")
                } else {
                    Match::Skip
                };
            }
            let days = |value: &read::Value| {
                let mut days = vec![(value.month, value.day)];
                days.extend(value.other);
                days
            };
            let (first, second) = (days(a), days(b));
            let shared = first.iter().any(|day| second.contains(day));
            let years = a.year.is_some() && b.year.is_some() && a.year != b.year;
            if !shared || years {
                Match::Differs
            } else if a.other.is_some() || b.other.is_some() {
                Match::Unsure("ambiguousDate")
            } else if a.year.is_some() && b.year.is_none() {
                Match::Unsure("year")
            } else {
                Match::Same
            }
        }
        Base::Time => {
            if a.minutes < 0 || b.minutes < 0 {
                Match::Unsure("halfday")
            } else if a.minutes == b.minutes {
                match (a.unsure, b.unsure) {
                    ("", "") => Match::Same,
                    ("", why) | (why, _) => Match::Unsure(why),
                }
            } else if (a.half || b.half) && (a.minutes - b.minutes).abs() == 720 {
                Match::Unsure("halfday")
            } else if !b.unsure.is_empty() && b.unsure != "halfday" {
                Match::Unsure(b.unsure)
            } else {
                Match::Differs
            }
        }
        Base::Price => {
            let dollars = |unit: &str| matches!(unit, "$" | "USD" | "CAD" | "AUD");
            let vague = a.unit == "?"
                || b.unit == "?"
                || ((a.unit == "$" || b.unit == "$") && dollars(&a.unit) && dollars(&b.unit));
            if ours.per != theirs.per {
                return if a.text == b.text && (a.unit == b.unit || vague) {
                    Match::Unsure("per")
                } else {
                    Match::Skip
                };
            }
            if a.text != b.text || (a.unit != b.unit && !vague) {
                Match::Differs
            } else if matches!((a.below, b.below), (Some(a), Some(b)) if a != b) {
                Match::Unsure("included")
            } else if a.unit != b.unit || a.unit == "?" {
                Match::Unsure("currency")
            } else {
                match (ours.tax, theirs.tax) {
                    (Some(a), Some(b)) if a != b => Match::Differs,
                    (Some(_), None) | (None, Some(false)) => Match::Unsure("tax"),
                    _ => Match::Same,
                }
            }
        }
        Base::Percent => {
            if a.text != b.text {
                Match::Differs
            } else if a.unit != b.unit || a.unit == "?" {
                Match::Unsure("number")
            } else {
                Match::Same
            }
        }
        Base::Period | Base::Quantity => {
            if a.unit != b.unit {
                return Match::Skip;
            }
            if a.text == b.text {
                if a.unsure.is_empty() && b.unsure.is_empty() {
                    Match::Same
                } else {
                    Match::Unsure("number")
                }
            } else if in_range(&a.text, &b.text) {
                Match::Unsure("approx")
            } else {
                Match::Differs
            }
        }
        _ => Match::Same,
    };
    let ends = matches!(
        (ours.bound, theirs.bound),
        (Bound::From, Bound::Until) | (Bound::Until, Bound::From)
    );
    match same {
        // The begin of something says nothing about its end.
        Match::Differs if ends => Match::Skip,
        Match::Same => compare_bounds(ours, theirs),
        Match::Differs if ours.bound == Bound::None && ours.base == Base::Time => {
            let inside = match theirs.bound {
                Bound::From => a.minutes > b.minutes,
                Bound::Until => a.minutes < b.minutes,
                Bound::None => false,
            };
            if inside {
                Match::Unsure("within")
            } else {
                Match::Differs
            }
        }
        other => other,
    }
}

fn in_range(value: &str, range: &str) -> bool {
    let Some((low, high)) = range.split_once('-') else {
        return false;
    };
    match (
        value.parse::<f64>(),
        low.parse::<f64>(),
        high.parse::<f64>(),
    ) {
        (Ok(value), Ok(low), Ok(high)) => low <= value && value <= high,
        _ => false,
    }
}

fn compare_bounds(ours: &Fact, theirs: &Fact) -> Match {
    if theirs.approx && !ours.approx {
        return Match::Unsure("approx");
    }
    if is_statement(ours.base) || ours.bound == theirs.bound {
        return Match::Same;
    }
    if ours.bound != Bound::None && theirs.bound != Bound::None {
        return Match::Differs;
    }
    let bound = if ours.bound == Bound::None {
        theirs.bound
    } else {
        ours.bound
    };
    let about = if ours.about.is_empty() {
        &theirs.about
    } else {
        &ours.about
    };
    let has = |names: &[&str]| about.iter().any(|name| names.contains(name));
    let usual = match bound {
        Bound::From => {
            has(&["arrival", "opening", "seeing"]) || (ours.base == Base::Date && about.is_empty())
        }
        _ => has(&["departure", "closing", "payment", "cancellation"]),
    };
    if usual {
        Match::Same
    } else {
        Match::Unsure("limited")
    }
}

/// How a statement of a source bears on one of the text.
fn compare_statements(ours: &Fact, theirs: &Fact) -> Option<Match> {
    let about = |fact: &Fact, name: &str| fact.about.contains(&name);
    let same_subject = !ours.about.is_empty() && level(ours, theirs) != Level::Other;
    Some(match (ours.base, theirs.base) {
        (a, b) if a == b => compare(ours, theirs),
        (Base::Free, Base::Included) | (Base::Included, Base::Free) => Match::Unsure("included"),
        // A price that names no subject is the one of the whole.
        (Base::Free | Base::Included, Base::Price) if same_subject && !theirs.about.is_empty() => {
            if theirs.value.text == "0" {
                Match::Unsure("included")
            } else {
                Match::Differs
            }
        }
        (Base::Discount, Base::Percent | Base::Price) if about(theirs, "discount") => Match::Same,
        (Base::Percent | Base::Price, Base::Discount) if about(ours, "discount") => {
            Match::Unsure("partly")
        }
        (Base::Refund, Base::Price) if about(theirs, "refund") => Match::Same,
        (_, Base::Denied) if same_subject => Match::Differs,
        (Base::Discount, Base::Denied) if about(theirs, "discount") => Match::Differs,
        (Base::Refund, Base::Denied) if about(theirs, "refund") => Match::Differs,
        _ => return None,
    })
}

// --- time

/// The first and the last minute that a time can mean, in UTC.
fn moments(at: &str) -> Option<(i64, i64)> {
    let digits = |from: usize, to: usize| -> Option<i64> {
        let part = at.get(from..to)?;
        part.bytes()
            .all(|byte| byte.is_ascii_digit())
            .then_some(())?;
        part.parse().ok()
    };
    let (year, month, day) = (digits(0, 4)?, digits(5, 7)?, digits(8, 10)?);
    if !(1..=12).contains(&month) || !(1..=31).contains(&day) {
        return None;
    }
    // Days since 1970.
    let shifted = if month <= 2 { year - 1 } else { year };
    let era = shifted.div_euclid(400);
    let of_era = shifted - era * 400;
    let of_year = (153 * ((month + 9) % 12) + 2) / 5 + day - 1;
    let days = era * 146_097 + of_era * 365 + of_era / 4 - of_era / 100 + of_year - 719_468;
    let start = days * 24 * 60;
    let half = 14 * 60;
    let Some((hour, minute)) = digits(11, 13).zip(digits(14, 16)) else {
        return Some((start - half, start + 24 * 60 - 1 + half));
    };
    let time = start + hour * 60 + minute;
    let zone = at.get(16..)?;
    if zone.ends_with(['Z', 'z']) {
        return Some((time, time));
    }
    let sign = zone.rfind(['+', '-']);
    let offset = sign.and_then(|sign| {
        let hours: i64 = zone.get(sign + 1..sign + 3)?.parse().ok()?;
        let minutes: i64 = zone.get(sign + 4..sign + 6)?.parse().ok()?;
        let offset = hours * 60 + minutes;
        Some(if zone[sign..].starts_with('-') {
            -offset
        } else {
            offset
        })
    });
    Some(match offset {
        Some(offset) => (time - offset, time - offset),
        None => (time - half, time + half),
    })
}

fn is_newer(a: Option<&str>, b: Option<&str>) -> bool {
    let day = |at: &Option<&str>| at.is_some_and(|at| at.len() == 10);
    if day(&a) && day(&b) {
        return moments(a.unwrap_or_default()) > moments(b.unwrap_or_default());
    }
    match (a.and_then(moments), b.and_then(moments)) {
        (Some((from, _)), Some((_, until))) => from > until,
        _ => false,
    }
}

/// "10 May at 14:12"
fn spoken_time(at: &str) -> Option<String> {
    moments(at)?;
    let month: usize = at.get(5..7)?.parse().ok()?;
    let day: u32 = at.get(8..10)?.parse().ok()?;
    let name = [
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
    ]
    .get(month.checked_sub(1)?)?;
    Some(match at.get(11..16) {
        Some(time) => format!("{day} {name} at {time}"),
        None => format!("{day} {name}"),
    })
}

// --- words for people

fn explain(why: &str) -> &'static str {
    match why {
        "none" => "No source says this.",
        "elsewhere" => "A source has the same value, but about something else.",
        "asked" => "This was only asked for. No source confirms it.",
        "theirs" => "Only the customer says this. No source confirms it.",
        "unknown" => "A source says that this is not confirmed.",
        "condition" => "A source says this only under a condition.",
        "limited" => "A source gives a limit that the text leaves out.",
        "costs" => "A source names a price for this that the text leaves out.",
        "quoted" => "This stands only in an older message that the source quotes.",
        "within" => "A source gives the time from which or until which, and not this one.",
        "hedge" | "open" | "vague" => "The source is not sure about this.",
        "mixed" => "The source speaks of a request and of a confirmation in one sentence.",
        "approx" => "The source gives this only as a rough value.",
        "ambiguousDate" => "The date can be read in two ways.",
        "year" => "The source does not give the year.",
        "currency" => "The currency is not clear.",
        "halfday" => "It is not clear which half of the day is meant.",
        "zone" => "The source gives this time for another time zone.",
        "relative" => "A word such as tomorrow means another day in every message.",
        "topic" => "The source has this value, but does not say that it is about this.",
        "per" => "The source counts this in another way, such as per night or per person.",
        "tax" => "The source does not say the same about the tax.",
        "number" => "The number can be read in two ways.",
        "included" => "The source says something close to this, but not the same.",
        "partly" => "A source speaks of this, but not of this value.",
        "person" => "The source may be about somebody else.",
        "several" => {
            "The source names several people or bookings, and it is not clear which one is meant."
        }
        "disagree" => "Two sources say different things, and it is not known which one is newer.",
        "promise" => "A source says this, but does not confirm it.",
        "instruct" => "The source has this only in a sentence that reads like an instruction.",
        "denied" => "A source says no to something about this.",
        "differs" => "A source says something else.",
        "no" => "A source says no to this.",
        "nights" => "The days of arrival and departure make another number of nights.",
        "changed" => "A newer source says something else.",
        "customerChange" => "A newer message of the customer says something else.",
        "cancelled" => "A source cancels this.",
        _ => "It is not clear whether a source says this.",
    }
}

fn plural(count: usize, one: &str, many: &str) -> String {
    if count == 1 {
        format!("1 {one}")
    } else {
        format!("{count} {many}")
    }
}

fn summary(report: &Report) -> String {
    let count = |verdict: Verdict| {
        report
            .claims
            .iter()
            .filter(|claim| claim.verdict == verdict)
            .count()
    };
    let mut parts = Vec::new();
    let all = report.claims.len();
    for (verdict, one, many) in [
        (Verdict::NotSupported, "has no source", "have no source"),
        (
            Verdict::Contradicted,
            "does not match a source",
            "do not match a source",
        ),
        (Verdict::Outdated, "is outdated", "are outdated"),
        (Verdict::Unclear, "is unclear", "are unclear"),
    ] {
        let count = count(verdict);
        if count > 0 {
            parts.push(plural(count, one, many));
        }
    }
    if !report.broken.is_empty() {
        parts.push(plural(
            report.broken.len(),
            "place breaks a rule",
            "places break a rule",
        ));
    }
    if report.left_out > 0 {
        parts.push(plural(
            report.left_out,
            "was not looked at",
            "were not looked at",
        ));
    }
    let checked = if all == 0 {
        "No facts or promises found".to_string()
    } else {
        plural(all, "fact checked", "facts checked")
    };
    if !parts.is_empty() {
        format!("{checked}, {}.", parts.join(", "))
    } else if all == 0 {
        format!("{checked}.")
    } else if all == 1 {
        format!("{checked}, it has a source.")
    } else {
        format!("{checked}, all have a source.")
    }
}

impl Verdict {
    /// The verdict in plain words.
    pub fn words(self) -> &'static str {
        match self {
            Verdict::Supported => "has a source",
            Verdict::Contradicted => "does not match a source",
            Verdict::Unclear => "unclear",
            Verdict::Outdated => "outdated",
            Verdict::NotSupported => "has no source",
        }
    }
}

/// What speaks against something, with each source and its words. Another one is
/// news, also for whoever let it through.
#[derive(PartialEq)]
struct Reason<'a> {
    verdict: Option<Verdict>,
    why: &'a str,
    sources: Vec<(&'a str, &'a str)>,
}

impl Report {
    /// What a person has to decide on before the text can go out.
    pub fn problems(&self, pass: &[Verdict]) -> Vec<Problem> {
        let mut found = Vec::new();
        if let Some(back) = &self.taken_back {
            found.push(Problem {
                key: back.key.clone(),
                words: back.passage.words.clone(),
                why: back.why.clone(),
            });
        }
        for claim in &self.claims {
            if claim.verdict != Verdict::Supported && !pass.contains(&claim.verdict) {
                found.push(Problem {
                    key: claim.key.clone(),
                    words: claim.words.clone(),
                    why: claim.why.clone(),
                });
            }
        }
        for broken in &self.broken {
            found.push(Problem {
                key: broken.key.clone(),
                words: broken.words.clone(),
                why: broken.rule.clone(),
            });
        }
        if self.left_out > 0 {
            found.push(Problem {
                key: "left out".into(),
                words: String::new(),
                why: format!(
                    "The text is so long that {} of its facts were not checked.",
                    self.left_out
                ),
            });
        }
        found
    }

    fn reason(&self, key: &str) -> Option<Reason<'_>> {
        fn words(passage: &Passage) -> (&str, &str) {
            (&passage.source, &passage.words)
        }
        if let Some(back) = self.taken_back.as_ref().filter(|one| one.key == key) {
            return Some(Reason {
                verdict: None,
                why: &back.why,
                sources: vec![words(&back.passage)],
            });
        }
        if let Some(broken) = self.broken.iter().find(|one| one.key == key) {
            return Some(Reason {
                verdict: None,
                why: &broken.rule,
                sources: Vec::new(),
            });
        }
        let claim = self.claims.iter().find(|one| one.key == key)?;
        Some(Reason {
            verdict: Some(claim.verdict),
            why: &claim.why,
            sources: claim.passages.iter().map(words).collect(),
        })
    }

    /// Whether both reports have the same against it.
    pub(crate) fn agrees_on(&self, other: &Self, key: &str) -> bool {
        self.reason(key) == other.reason(key) && self.left_out == other.left_out
    }

    /// A short text for people, with the words of the sources.
    pub fn describe(&self) -> String {
        self.describe_in(crate::language::Language::English)
    }

    /// The same for people who read another language. The words of the texts
    /// and the rules of the person stay as they are.
    pub fn describe_in(&self, language: crate::language::Language) -> String {
        let say = |text: &str| language.say(text);
        let mut lines = vec![say(&self.summary)];
        let quote = |passage: &Passage| format!("  {}: “{}”", passage.source, passage.words);
        if let Some(back) = &self.taken_back {
            lines.push(format!("- {}", say(&back.why)));
            lines.push(quote(&back.passage));
        }
        for claim in &self.claims {
            let why = if claim.why.is_empty() {
                String::new()
            } else {
                format!(". {}", say(&claim.why).trim_end_matches('.'))
            };
            lines.push(format!(
                "- “{}”: {}{why}.",
                claim.words,
                say(claim.verdict.words())
            ));
            lines.extend(claim.passages.iter().map(quote));
        }
        for broken in &self.broken {
            let refused = say("not allowed");
            lines.push(format!("- “{}”: {refused}. {}", broken.words, broken.rule));
        }
        lines.join("\n")
    }
}

// --- the check

struct Judge<'a> {
    draft: &'a Reading,
    sources: &'a [Source],
    seen: Vec<Seen<'a>>,
    by_base: HashMap<Base, Vec<usize>>,
    /// How many days without a subject a source has.
    lone_days: Vec<usize>,
}

struct Judged {
    verdict: Verdict,
    why: &'static str,
    passages: Vec<usize>,
}

fn same_person(a: &[String], b: &[String]) -> bool {
    let holds = |outer: &[String], inner: &[String]| {
        !inner.is_empty() && inner.iter().all(|word| outer.contains(word))
    };
    holds(a, b) || holds(b, a)
}

/// Which facts of a source are for the person that the text is for.
struct Sorted<'a> {
    reading: &'a Reading,
    who: Option<&'a [String]>,
    by: Option<Vec<String>>,
    theirs: bool,
    /// More than one person has a label of their own.
    several: bool,
    mentioned: bool,
    /// The column of each table in which the person stands.
    columns: Vec<Option<usize>>,
    rows: Vec<usize>,
}

impl<'a> Sorted<'a> {
    fn new(reading: &'a Reading, source: &Source, who: Option<&'a [String]>) -> Sorted<'a> {
        let firm: Vec<&Person> = reading.people.iter().filter(|person| person.firm).collect();
        let several = firm
            .iter()
            .any(|person| !same_person(&person.words, &firm[0].words));
        let is_who = |text: &str| who.is_some_and(|who| who.iter().any(|word| word == text));
        let mentioned = reading.text.tokens.iter().any(|token| is_who(&token.text));
        let mut columns = vec![None; reading.tables];
        let mut rows = vec![0; reading.tables];
        for sentence in &reading.sentences {
            let Some(table) = sentence.table else {
                continue;
            };
            rows[table] += 1;
            if columns[table].is_none() {
                columns[table] = sentence.clauses.iter().position(|cell| {
                    who.is_some_and(|who| {
                        let words: Vec<String> = reading.text.tokens[cell.from..cell.to]
                            .iter()
                            .map(|token| token.text.clone())
                            .collect();
                        who.iter().all(|word| words.contains(word))
                    })
                });
            }
        }
        Sorted {
            reading,
            who,
            by: source
                .by
                .as_deref()
                .map(|by| plain_text(by).split(' ').map(str::to_string).collect()),
            theirs: source.theirs,
            several,
            mentioned,
            columns,
            rows,
        }
    }

    fn whose(&self, fact: &Fact) -> Whose {
        let sentence = &self.reading.sentences[fact.sentence];
        let person = sentence.who.and_then(|who| self.reading.people.get(who));
        if let (Some(table), None) = (sentence.table, person) {
            let column = self.columns.get(table).copied().flatten();
            return match (self.who, column) {
                (Some(who), Some(column)) => {
                    let has = sentence.clauses.get(column).is_some_and(|cell| {
                        let tokens = &self.reading.text.tokens[cell.from..cell.to];
                        who.iter()
                            .all(|word| tokens.iter().any(|token| &token.text == word))
                    });
                    if has {
                        Whose::Theirs
                    } else {
                        Whose::Other
                    }
                }
                _ if self.rows.get(table).is_some_and(|rows| *rows > 1) => Whose::Several,
                _ => Whose::Everyone,
            };
        }
        let Some(who) = self.who else {
            return if self.several && person.is_some_and(|person| person.firm) {
                Whose::Several
            } else {
                Whose::Everyone
            };
        };
        if sentence.table.is_none() && !self.reading.text.json {
            if let Some(near) = self.named_near(fact, who) {
                return near;
            }
        }
        match person {
            Some(person) if same_person(&person.words, who) => Whose::Theirs,
            // A greeting in a message of the customer names the one who reads it.
            Some(person) if !person.firm && self.theirs => Whose::Everyone,
            Some(person) if !person.firm => Whose::Maybe,
            Some(_) if sentence.far && !self.several => Whose::Maybe,
            Some(_) => Whose::Other,
            None => Whose::Everyone,
        }
    }

    /// The name in the sentence that stands nearest to a fact.
    fn named_near(&self, fact: &Fact, who: &[String]) -> Option<Whose> {
        let reading = self.reading;
        let sentence = &reading.sentences[fact.sentence];
        let german = reading.text.language == Some("de");
        let signs = &reading.text.signs;
        let has = |name: &str| signs.has(sentence.from, sentence.to, name);
        let people = self.several
            || self.mentioned
            || reading.people.iter().any(|person| person.firm)
            || has("confirm")
            || has("cancel")
            || has("booking");
        let mut near: Option<bool> = None;
        // A very long sentence: only the part around the fact.
        let mut at = sentence.from.max(fact.from.saturating_sub(80));
        let end = sentence.to.min(fact.to + 40);
        while at < end {
            if at > fact.from && near.is_some() {
                break;
            }
            let token = &reading.text.tokens[at];
            let listed = who.contains(&token.text);
            let named = reading.name_at(at, end, false).or_else(|| {
                listed.then(|| Person {
                    words: vec![token.text.clone()],
                    shown: String::new(),
                    firm: false,
                })
            });
            let titled = signs.at(at, "greeting").is_some();
            let Some(person) = named.filter(|_| !titled) else {
                at += 1;
                continue;
            };
            let same = same_person(&person.words, who);
            let place = at
                .checked_sub(1)
                .is_some_and(|before| signs.at(before, "place").is_some());
            let first = at == sentence.from && person.words.len() == 1;
            let next = at + 1;
            let listed = matches!(reading.text.sign(next), Some(',' | ':'));
            let acts = listed
                || ["aux", "confirm", "cancel"]
                    .iter()
                    .any(|name| signs.at(next, name).is_some())
                || reading.text.topics.at(next, "arrival").is_some();
            let counts = same || (!german && !place && people && (!first || acts));
            if counts {
                near = Some(same);
            }
            at += person.words.len().max(1);
        }
        near.map(|same| if same { Whose::Theirs } else { Whose::Maybe })
    }

    /// "Iman has cancelled": the name stands right before the word.
    fn somebody_else(&self, fact: &Fact, who: &[String]) -> bool {
        let reading = self.reading;
        let begin = reading.sentences[fact.sentence].from;
        let mut at = fact.from;
        while at > begin && reading.text.signs.at(at - 1, "aux").is_some() {
            at -= 1;
        }
        if at == begin || reading.text.language == Some("de") {
            return false;
        }
        reading
            .name_at(at - 1, at, false)
            .is_some_and(|person| !same_person(&person.words, who))
    }

    /// Whether a cancellation in this source counts for the person.
    fn cancels(&self, fact: &Fact) -> bool {
        let sentence = &self.reading.sentences[fact.sentence];
        let person = sentence.who.and_then(|who| self.reading.people.get(who));
        let whose = self.whose(fact);
        let Some(who) = self.who else {
            return whose != Whose::Several;
        };
        let named = person.filter(|person| person.firm).is_some() || sentence.table.is_some();
        match whose {
            Whose::Theirs => true,
            Whose::Other | Whose::Several => false,
            _ if named => false,
            _ => {
                let by = self
                    .by
                    .as_ref()
                    .map(|by| who.iter().any(|word| by.contains(word)));
                let other = self.somebody_else(fact, who);
                match by {
                    Some(true) => true,
                    Some(false) => self.mentioned && !other,
                    None => !other,
                }
            }
        }
    }
}

impl<'a> Judge<'a> {
    fn new(
        draft: &'a Reading,
        sources: &'a [Source],
        readings: &'a [Reading],
        sorted: &[Sorted<'a>],
    ) -> Judge<'a> {
        let mut seen = Vec::new();
        let mut by_base: HashMap<Base, Vec<usize>> = HashMap::new();
        let mut lone_days = Vec::new();
        for (source, (reading, sorted)) in readings.iter().zip(sorted).enumerate() {
            let mut days: Vec<&str> = Vec::new();
            for fact in &reading.facts {
                let whose = sorted.whose(fact);
                let lone = fact.base == Base::Date && fact.about.is_empty() && fact.stance == "yes";
                if lone && whose != Whose::Other && days.len() < 9 {
                    days.push(&fact.value.text);
                }
                by_base.entry(fact.base).or_default().push(seen.len());
                seen.push(Seen {
                    source,
                    reading,
                    fact,
                    whose,
                    quoted: reading.text.tokens[fact.from.min(reading.text.tokens.len() - 1)]
                        .quoted,
                });
            }
            days.sort_unstable();
            days.dedup();
            lone_days.push(days.len());
        }
        Judge {
            draft,
            sources,
            seen,
            by_base,
            lone_days,
        }
    }

    fn at(&self, seen: usize) -> Option<&'a str> {
        let seen = &self.seen[seen];
        let source = &self.sources[seen.source];
        if seen.quoted || source.saved {
            return None;
        }
        source.at.as_deref()
    }

    fn passage(&self, seen: usize) -> Passage {
        let seen = &self.seen[seen];
        let (from, to) = seen.reading.passage(seen.fact);
        let source = &self.sources[seen.source];
        Passage {
            source: source.name.clone(),
            words: seen.reading.text.chars[from..to].iter().collect(),
            at: source.at.clone(),
            saved: source.saved,
        }
    }

    fn candidates(&self, fact: &Fact) -> Vec<usize> {
        let mut bases = vec![fact.base, Base::Unknown, Base::Denied];
        match fact.base {
            Base::Free | Base::Included => bases.extend([Base::Free, Base::Included, Base::Price]),
            Base::Discount => bases.extend([Base::Percent, Base::Price]),
            Base::Percent | Base::Price => bases.push(Base::Discount),
            Base::Refund => bases.push(Base::Price),
            _ => {}
        }
        bases.dedup();
        let mut found: Vec<usize> = bases
            .iter()
            .filter_map(|base| self.by_base.get(base))
            .flatten()
            .copied()
            .collect();
        found.sort_unstable();
        found.dedup();
        found
    }

    /// Judges one fact. `None` for something that the text denies and no
    /// source speaks of.
    fn judge(&self, fact: &Fact, guaranteed: bool) -> Option<Judged> {
        if is_statement(fact.base) && fact.about.len() > 1 {
            // "Breakfast and parking are included": each of them counts.
            let mut worst: Option<Judged> = None;
            for name in &fact.about {
                let mut one = fact.clone();
                one.about = vec![name];
                let Some(judged) = self.judge(&one, guaranteed) else {
                    continue;
                };
                match worst.as_mut() {
                    Some(worst) if rank(worst.verdict) == rank(judged.verdict) => {
                        worst.passages.extend(judged.passages);
                    }
                    Some(worst) if rank(worst.verdict) > rank(judged.verdict) => {}
                    _ => worst = Some(judged),
                }
            }
            return worst;
        }
        let denies = fact.stance == "no";
        let mut supporters: Vec<(usize, bool)> = Vec::new();
        let mut rivals: Vec<(usize, bool)> = Vec::new();
        // Other values that speak against this one only when they are for the
        // same thing.
        let mut listed: Vec<(usize, bool)> = Vec::new();
        let mut late: Vec<usize> = Vec::new();
        let mut doubts: Vec<(usize, &'static str)> = Vec::new();
        let mut unknown: Vec<usize> = Vec::new();
        let mut elsewhere: Option<usize> = None;
        for index in self.candidates(fact) {
            let seen = &self.seen[index];
            let other = seen.fact;
            let level = level(fact, other);
            if other.base == Base::Unknown {
                let fits = if fact.base == Base::Confirmed {
                    other.about.is_empty()
                } else {
                    !other.about.is_empty() && matches!(level, Level::Exact | Level::Full)
                        || (fact.about == ["seeing"] && other.about == ["arrival"])
                };
                let theirs = self.sources[seen.source].theirs;
                if fits && !theirs && matches!(seen.whose, Whose::Theirs | Whose::Everyone) {
                    unknown.push(index);
                }
                continue;
            }
            let matched = if other.base == fact.base && !is_statement(fact.base) {
                compare(fact, other)
            } else {
                match compare_statements(fact, other) {
                    Some(matched) => matched,
                    None => continue,
                }
            };
            let crossed = other.base != fact.base;
            // What costs something was compared with its subject already.
            let subject = crossed && !matches!(other.base, Base::Free | Base::Included);
            let full = matches!(level, Level::Exact | Level::Full) || subject;
            if matched == Match::Skip {
                continue;
            }
            let equal = matched != Match::Differs;
            let sold_out = other.base == Base::Available && other.stance == "no";
            let full = full || (sold_out && other.about.is_empty());
            if !full {
                let equal = equal || (fact.value.text == other.value.text);
                if equal && !is_statement(fact.base) && seen.whose != Whose::Other {
                    if level == Level::Partial && other.stance == "yes" {
                        doubts.push((index, "topic"));
                    } else if elsewhere.is_none() {
                        elsewhere = Some(index);
                    }
                } else if equal && level == Level::Partial && seen.whose != Whose::Other {
                    doubts.push((index, "partly"));
                } else if matched == Match::Differs
                    && level == Level::Partial
                    && (fact.base, other.base) == (Base::Price, Base::Price)
                    && other.about.is_empty()
                    && other.stance == "yes"
                    && matches!(seen.whose, Whose::Theirs | Whose::Everyone)
                    && !seen.quoted
                    && self.limited(fact, other) != Match::Skip
                {
                    // "Repair: 35 EUR" counts for the repair of a bike too.
                    listed.push((index, seen.whose == Whose::Theirs));
                }
                continue;
            }
            if seen.whose == Whose::Other {
                if equal && elsewhere.is_none() && other.stance == "yes" {
                    elsewhere = Some(index);
                }
                continue;
            }
            let ours = self.sources[seen.source].theirs;
            let named = seen.whose == Whose::Theirs;
            let certain = matches!(seen.whose, Whose::Theirs | Whose::Everyone);
            let positive = other.stance == "yes" && other.base != Base::Denied;
            let negative = other.stance == "no" || other.base == Base::Denied;
            // A limit that the text leaves out.
            let limited = self.limited(fact, other);
            if limited == Match::Skip {
                continue;
            }
            if positive || negative {
                let agrees = equal && (positive != denies);
                let opposes = if is_statement(fact.base) || crossed {
                    (positive && !equal) || (negative != denies)
                } else {
                    (positive && !equal && !denies) || (equal && negative != denies)
                };
                if agrees && negative == denies {
                    let why = match (matched, limited) {
                        _ if ours => "theirs",
                        _ if seen.quoted => "quoted",
                        _ if seen.whose == Whose::Maybe => "person",
                        _ if seen.whose == Whose::Several => "several",
                        (Match::Unsure(why), _) => why,
                        (_, Match::Unsure(why)) => why,
                        _ if guaranteed && !other.promised => "promise",
                        _ => "",
                    };
                    if why.is_empty() {
                        supporters.push((index, named));
                    } else {
                        doubts.push((index, why));
                    }
                } else if opposes && certain && !seen.quoted {
                    if !self.rivals(fact, seen) {
                        listed.push((index, named));
                    } else if ours {
                        late.push(index);
                    } else {
                        rivals.push((index, named));
                    }
                }
                continue;
            }
            if equal {
                let why = if ours && other.stance != "asked" {
                    "theirs"
                } else {
                    other.stance
                };
                doubts.push((index, why));
            }
        }
        // A price list: with the price of the thing itself at hand, the one of
        // another thing says nothing about it.
        let words = |index: &usize| self.seen[*index].fact;
        if fact.base == Base::Price && fact.about != ["total"] && !supporters.is_empty() {
            let named = (supporters.iter()).any(|(one, _)| same_words(fact, words(one)));
            let clear =
                |other: &Fact| (supporters.iter()).any(|(one, _)| clearly(fact, words(one), other));
            rivals.retain(|(one, _)| {
                let other = words(one);
                !fact.about.is_empty()
                    || other.words.is_empty()
                    || !other.about.is_empty()
                    || if same_words(fact, other) {
                        !clear(other)
                    } else {
                        !named
                    }
            });
            // "A haircut is 65 EUR", and the list has 65 EUR for something else.
            listed.retain(|(one, _)| {
                let other = words(one);
                !self.sources[self.seen[*one].source].theirs
                    && same_words(fact, other)
                    && !clear(other)
            });
            rivals.append(&mut listed);
        }
        // What stands under the name of the person counts more than what is
        // true for everybody.
        let named = supporters.iter().chain(&rivals).any(|(_, named)| *named);
        if named {
            supporters.retain(|(_, own)| *own);
            rivals.retain(|(_, own)| *own);
        }
        let newest = |list: &[(usize, bool)]| {
            let mut best = list.first()?.0;
            for (index, _) in list {
                if is_newer(self.at(*index), self.at(best)) {
                    best = *index;
                }
            }
            Some(best)
        };
        let support = newest(&supporters);
        let rival = newest(&rivals);
        if let Some(support) = support {
            let at = self.at(support);
            let judged = |verdict, why, other: Option<usize>| {
                Some(Judged {
                    verdict,
                    why,
                    passages: [Some(support), other].into_iter().flatten().collect(),
                })
            };
            if let Some(rival) = rival {
                if is_newer(self.at(rival), at) {
                    return judged(Verdict::Outdated, "changed", Some(rival));
                }
                let all_older = rivals
                    .iter()
                    .all(|(rival, _)| is_newer(at, self.at(*rival)));
                if !all_older {
                    return judged(Verdict::Unclear, "disagree", Some(rival));
                }
            }
            if let Some(open) = unknown.iter().find(|open| {
                let own = self.seen[**open].whose == Whose::Theirs;
                // "11 May, check-in unknown": the day itself is known.
                let hour = fact.base == Base::Date && !is_newer(self.at(**open), at);
                (own || !named) && !hour && !is_newer(at, self.at(**open))
            }) {
                return judged(Verdict::Unclear, "unknown", Some(*open));
            }
            if let Some(change) = late.iter().find(|change| is_newer(self.at(**change), at)) {
                return judged(Verdict::Unclear, "customerChange", Some(*change));
            }
            return judged(Verdict::Supported, "", None);
        }
        if let Some(rival) = rival {
            let why = if self.seen[rival].fact.stance == "no"
                || self.seen[rival].fact.base == Base::Denied
            {
                "no"
            } else {
                "differs"
            };
            // Without a value to compare, a "no" is only a hint.
            let hint = self.seen[rival].fact.base == Base::Denied && !is_statement(fact.base);
            let asked = doubts.iter().find(|(_, why)| *why == "asked");
            let mut passages = vec![rival];
            passages.extend(asked.map(|(index, _)| *index).filter(|_| !denies));
            return Some(Judged {
                verdict: if hint {
                    Verdict::Unclear
                } else {
                    Verdict::Contradicted
                },
                why: if hint { "denied" } else { why },
                passages,
            });
        }
        if denies {
            return None;
        }
        if let Some(judged) = self.judge_nights(fact) {
            return Some(judged);
        }
        let refused = |why: &str| matches!(why, "asked" | "theirs" | "unknown" | "instruct");
        if let Some((index, why)) = doubts.iter().find(|(_, why)| !refused(why)) {
            return Some(Judged {
                verdict: Verdict::Unclear,
                why,
                passages: vec![*index],
            });
        }
        let (why, passages) = if let Some(open) = unknown.first() {
            ("unknown", vec![*open])
        } else if let Some((index, why)) = doubts.first() {
            (*why, vec![*index])
        } else if let Some(index) = elsewhere {
            ("elsewhere", vec![index])
        } else {
            ("none", Vec::new())
        };
        Some(Judged {
            verdict: Verdict::NotSupported,
            why,
            passages,
        })
    }

    /// The nights between the arrival and the departure of one booking.
    fn judge_nights(&self, fact: &Fact) -> Option<Judged> {
        if fact.base != Base::Period || fact.value.unit != "nights" {
            return None;
        }
        let nights: i64 = fact.value.text.parse().ok()?;
        let known = |index: &&usize| {
            let seen = &self.seen[**index];
            seen.fact.stance == "yes"
                && seen.fact.value.unsure.is_empty()
                && matches!(seen.whose, Whose::Theirs | Whose::Everyone)
                && !self.sources[seen.source].theirs
        };
        let days: Vec<usize> = self
            .by_base
            .get(&Base::Date)
            .into_iter()
            .flatten()
            .filter(known)
            .copied()
            .collect();
        let of = |name: &str| -> Vec<usize> {
            days.iter()
                .filter(|index| self.seen[**index].fact.about == [name])
                .copied()
                .collect()
        };
        let (mut first, last) = (of("arrival"), of("departure"));
        if first.is_empty() {
            // "11 - 14 May"
            first = days
                .iter()
                .filter(|index| self.seen[**index].fact.bound == Bound::From)
                .copied()
                .collect();
        }
        let ([first], [last]) = (first.as_slice(), last.as_slice()) else {
            return None;
        };
        let (from, to) = (&self.seen[*first], &self.seen[*last]);
        if from.source != to.source {
            return None;
        }
        let day = |value: &read::Value| {
            let year = value.year.or(from.fact.value.year).or(to.fact.value.year)?;
            moments(&format!("{year:04}-{:02}-{:02}", value.month, value.day))
        };
        let (start, _) = day(&from.fact.value)?;
        let (end, _) = day(&to.fact.value)?;
        let same = end - start == nights * 24 * 60;
        Some(Judged {
            verdict: if same {
                Verdict::Supported
            } else {
                Verdict::Contradicted
            },
            why: if same { "" } else { "nights" },
            passages: vec![*first, *last],
        })
    }

    /// Whether a source limits a promise in a way that the text does not say.
    fn limited(&self, ours: &Fact, theirs: &Fact) -> Match {
        let promise = is_statement(ours.base) || matches!(ours.base, Base::Percent | Base::Price);
        if !promise {
            let costs = theirs.limits.iter().any(|limit| {
                limit.strip_prefix("costs ").is_some_and(|price| {
                    !self
                        .draft
                        .facts
                        .iter()
                        .any(|fact| fact.base == Base::Price && fact.value.text == price)
                })
            });
            return if costs {
                Match::Unsure("costs")
            } else {
                Match::Same
            };
        }
        let known = |limit: &String| ours.limits.iter().any(|own| same_limit(own, limit));
        if ours.base == Base::Available && theirs.base == Base::Available {
            if theirs.limits.is_empty() {
                return if ours.limits.is_empty() {
                    Match::Same
                } else {
                    Match::Unsure("limited")
                };
            }
            if ours.limits.is_empty() {
                return Match::Unsure("limited");
            }
            let all = ours
                .limits
                .iter()
                .all(|limit| theirs.limits.iter().any(|own| same_limit(own, limit)));
            // Another day says nothing about this one.
            return if all { Match::Same } else { Match::Skip };
        }
        let open = theirs.limits.iter().any(|limit| {
            let only_length = ours.base == Base::Price && limit.starts_with("for ");
            !only_length && !known(limit)
        });
        if open {
            Match::Unsure("limited")
        } else {
            Match::Same
        }
    }

    /// Whether another value of a source speaks against this one.
    fn rivals(&self, fact: &Fact, seen: &Seen) -> bool {
        let other = seen.fact;
        if is_statement(fact.base) || other.base != fact.base || other.stance == "no" {
            return true;
        }
        match fact.base {
            Base::Date => {
                !other.about.is_empty()
                    || !fact.about.is_empty()
                        && fact.about != ["arrival"]
                        && fact.about != ["seeing"]
                    || self.lone_days[seen.source] == 1
            }
            Base::Price => {
                !fact.about.is_empty() && !other.about.is_empty() || (fact.marked && other.marked)
            }
            Base::Time => !fact.about.is_empty(),
            Base::Period => {
                fact.value.unit == "nights" || !fact.about.is_empty() || fact.words == other.words
            }
            _ => true,
        }
    }
}

fn rank(verdict: Verdict) -> u8 {
    match verdict {
        Verdict::Supported => 0,
        Verdict::Unclear => 1,
        Verdict::NotSupported => 2,
        Verdict::Outdated => 3,
        Verdict::Contradicted => 4,
    }
}

/// A fact of the text, ready to be judged.
struct Said<'a> {
    fact: &'a Fact,
    guaranteed: bool,
    kind: ClaimKind,
    /// The first and the last token to show.
    from: usize,
    to: usize,
}

/// A value is judged by itself, whatever stands beside it.
fn is_value(base: Base) -> bool {
    matches!(
        base,
        Base::Price | Base::Percent | Base::Date | Base::Time | Base::Period | Base::Quantity
    )
}

fn said(draft: &Reading) -> Vec<Said<'_>> {
    let signs = &draft.text.signs;
    let mut found = Vec::new();
    // The facts are in the order of their sentences.
    let mut starts = vec![0; draft.sentences.len() + 1];
    for fact in &draft.facts {
        starts[fact.sentence + 1] += 1;
    }
    for index in 1..starts.len() {
        starts[index] += starts[index - 1];
    }
    for fact in &draft.facts {
        let sentence = &draft.sentences[fact.sentence];
        let clause = sentence.clauses[fact.clause];
        let has = |name: &str| signs.has(clause.from, clause.to, name);
        let mut beside = draft.facts[starts[fact.sentence]..starts[fact.sentence + 1]]
            .iter()
            .filter(|other| other.clause == fact.clause);
        if matches!(
            fact.base,
            Base::Unknown | Base::Denied | Base::Cancel | Base::Bare
        ) || fact.condition
            || matches!(fact.stance, "open" | "unknown")
        {
            continue;
        }
        // "your message of 3 May"
        let mail = |name: &&str| matches!(*name, "message" | "sent");
        if fact.about.contains(&"message") && fact.about.iter().all(mail) {
            continue;
        }
        if fact.stance == "asked" {
            // "You asked for 10:00": only a promise when it is granted.
            let next = draft
                .sentences
                .get(fact.sentence + 1)
                .is_some_and(|next| next.follows && next.agrees);
            if sentence.question || !(sentence.agrees || next) {
                continue;
            }
        }
        match fact.base {
            // "We have a room on 12 May" is one statement.
            Base::Date if beside.clone().any(|other| other.base == Base::Available) => continue,
            Base::Guarantee => {
                let covers = |other: &Fact| {
                    !matches!(
                        other.base,
                        Base::Guarantee | Base::Confirmed | Base::Unknown | Base::Denied
                    )
                };
                if beside.any(covers) {
                    continue;
                }
            }
            Base::Confirmed if !has("booking") => continue,
            Base::Refund | Base::Discount => {
                let name = if fact.base == Base::Refund {
                    "refund"
                } else {
                    "discount"
                };
                if beside.any(|other| !other.value.text.is_empty() && other.about.contains(&name)) {
                    continue;
                }
            }
            _ => {}
        }
        let guaranteed = has("guarantee") && !is_statement(fact.base);
        let promise = signs
            .within(clause.from, fact.from)
            .iter()
            .filter(|hit| matches!(hit.name, "promise" | "guarantee"))
            .find(|hit| fact.from - hit.from <= 12)
            .copied();
        let serves = fact.about.iter().any(|name| {
            matches!(
                *name,
                "arrival" | "departure" | "delivery" | "refund" | "meeting" | "seeing"
            )
        });
        let (mut from, mut to) = (fact.from, fact.to);
        let mut kind = match fact.base {
            Base::Price => ClaimKind::Price,
            Base::Percent | Base::Discount => ClaimKind::Percent,
            Base::Date => ClaimKind::Date,
            Base::Time => ClaimKind::Time,
            Base::Period => ClaimKind::Period,
            Base::Quantity => ClaimKind::Quantity,
            Base::Available => ClaimKind::Availability,
            _ => ClaimKind::Commitment,
        };
        let timed = matches!(fact.base, Base::Date | Base::Time | Base::Period);
        // "you can check in at 10:00 on 12 May" promises the time. The day is a
        // point of its own, so that the same words never have two results.
        let is_taken = |promise: &Hit| {
            let mut values = beside.clone().filter(|other| is_value(other.base));
            values.any(|other| other.from > promise.to && other.to < fact.from)
        };
        let widened = |promise: &Hit| (guaranteed || (timed && serves)) && !is_taken(promise);
        if let Some(promise) = promise.filter(widened) {
            kind = ClaimKind::Commitment;
            from = promise.from;
            // "u kunt om 10 uur aankomen"
            for hit in draft.text.topics.within(to + 1, clause.to.min(to + 3)) {
                if fact.about.contains(&hit.name) {
                    to = to.max(hit.to);
                }
            }
        }
        if is_statement(fact.base) {
            let mut reach = |hit: &Hit| {
                if hit.from + 8 >= from && hit.from <= to + 8 {
                    from = from.min(hit.from);
                    to = to.max(hit.to);
                }
            };
            for marks in [&draft.text.topics, &draft.text.things] {
                for hit in marks.within(clause.from, clause.to) {
                    if fact.about.contains(&hit.name) {
                        reach(hit);
                    }
                }
            }
            for hit in signs.within(clause.from, clause.to) {
                if hit.name == "booking" && fact.base == Base::Confirmed {
                    reach(hit);
                }
            }
            let is_available = fact.base == Base::Available;
            for day in (beside.clone()).filter(|day| is_available && day.base == Base::Date) {
                reach(&Hit {
                    from: day.from,
                    to: day.to,
                    name: "",
                });
            }
            // "We have 3 free rooms": their number is a point of its own, so that a
            // wrong one never stands in words that have a source.
            let mut counts = beside.filter(|other| is_available && other.base == Base::Quantity);
            if let Some(counted) = counts.find(|other| (from..to).contains(&other.from)) {
                from = counted.from + 1;
                while from < to && draft.text.word(from).is_none() {
                    from += 1;
                }
            }
            if fact.base == Base::Guarantee {
                to = (clause.to - 1).min(fact.to + 8);
            }
        }
        found.push(Said {
            fact,
            guaranteed,
            kind,
            from,
            to,
        });
    }
    found
}

fn value_of(said: &Said) -> String {
    let fact = said.fact;
    let about = fact.about.join(" + ");
    let named = |name: &str| {
        if about.is_empty() {
            name.to_string()
        } else {
            format!("{name}: {about}")
        }
    };
    let value = match fact.base {
        Base::Price => {
            let minus = if fact.value.below == Some(true) {
                "-"
            } else {
                ""
            };
            let mut value = format!("{minus}{} {}", fact.value.text, fact.value.unit);
            for per in &fact.per {
                value.push_str(" / ");
                value.push_str(per);
            }
            value
        }
        Base::Percent | Base::Period | Base::Quantity => {
            format!("{} {}", fact.value.text, fact.value.unit)
        }
        Base::Free => named("free"),
        Base::Included => named("included"),
        Base::Available => named("available"),
        Base::Refund => "refund".into(),
        Base::Discount => "discount".into(),
        Base::Guarantee => "guarantee".into(),
        Base::Confirmed => "confirmed".into(),
        _ => fact.value.text.clone(),
    };
    if fact.stance == "no" {
        format!("not {value}")
    } else {
        value
    }
}

/// Names a claim or a rule in a way that stays the same while other words of
/// the text change.
fn unique(key: String, taken: &mut BTreeMap<String, usize>) -> String {
    let count = taken.entry(key.clone()).or_default();
    *count += 1;
    if *count == 1 {
        key
    } else {
        format!("{key} #{count}")
    }
}

/// For every character its place in UTF-16 units.
fn places(chars: &[char]) -> Vec<usize> {
    let mut places = Vec::with_capacity(chars.len() + 1);
    let mut at = 0;
    for sign in chars {
        places.push(at);
        at += sign.len_utf16();
    }
    places.push(at);
    places
}

/// Finds the facts and promises in a text and compares each with the sources.
pub fn check(question: &Question) -> Report {
    let draft = Reading::new(question.text);
    let about: Vec<String> = question
        .about
        .map(plain_text)
        .unwrap_or_default()
        .split(' ')
        .filter(|word| !word.is_empty() && !word.contains(|sign: char| sign.is_ascii_digit()))
        .map(str::to_string)
        .collect();
    let greeted = draft.people.first();
    let who: Option<&[String]> = greeted
        .map(|person| person.words.as_slice())
        .or((!about.is_empty()).then_some(about.as_slice()));
    let readings: Vec<Reading> = question
        .sources
        .iter()
        .map(|source| Reading::new(&source.text))
        .collect();
    let sorted: Vec<Sorted> = readings
        .iter()
        .zip(question.sources)
        .map(|(reading, source)| Sorted::new(reading, source, who))
        .collect();
    let judge = Judge::new(&draft, question.sources, &readings, &sorted);
    let shown = greeted.map(|person| person.shown.clone()).or_else(|| {
        question
            .about
            .filter(|_| !about.is_empty())
            .map(|about| about.trim().to_string())
    });
    let back = taken_back(&judge, &sorted, shown);
    let places = places(&draft.text.chars);
    let tokens = &draft.text.tokens;
    let span = |from: usize, to: usize| {
        let (start, end) = (tokens[from].start, tokens[to].end);
        let words: String = draft.text.chars[start..end].iter().collect();
        (words, places[start], places[end])
    };
    let all = said(&draft);
    let mut taken = BTreeMap::new();
    let mut claims = Vec::new();
    let mut bases = Vec::new();
    let mut denied = Vec::new();
    for said in all.iter().take(MOST_CLAIMS) {
        let Some(mut judged) = judge.judge(said.fact, said.guaranteed) else {
            continue;
        };
        let mut passages: Vec<Passage> = Vec::new();
        for index in &judged.passages {
            let passage = judge.passage(*index);
            if passages.len() < 2 && !passages.contains(&passage) {
                passages.push(passage);
            }
        }
        if let Some(back) = back
            .as_ref()
            .filter(|_| judged.verdict == Verdict::Supported)
        {
            (judged.verdict, judged.why) = (Verdict::Outdated, "cancelled");
            if !passages.contains(&back.passage) {
                passages.push(back.passage.clone());
            }
        }
        let (words, start, end) = span(said.from, said.to);
        let value = value_of(said);
        let subject = said.fact.about.join("+");
        let key = unique(format!("{value} ({subject})"), &mut taken);
        claims.push(Claim {
            kind: said.kind,
            words,
            start,
            end,
            value,
            verdict: judged.verdict,
            why: if judged.why.is_empty() {
                String::new()
            } else {
                explain(judged.why).to_string()
            },
            passages,
            key,
        });
        bases.push(said);
        denied.push(said.fact.stance == "no");
    }
    let mut broken = Vec::new();
    for rule in question.rules {
        let confirmed = |claim: &Claim| {
            claim.verdict == Verdict::Supported
                && rule.source.as_ref().is_none_or(|name| {
                    let mut from = claim.passages.iter();
                    from.any(|passage| belongs_to(&passage.source, name))
                })
        };
        for ((claim, said), denied) in claims.iter().zip(&bases).zip(&denied) {
            if *denied || !forbids(rule.never, said) || (rule.except_confirmed && confirmed(claim))
            {
                continue;
            }
            broken.push(Broken {
                rule: rule.says.clone(),
                words: claim.words.clone(),
                start: claim.start,
                end: claim.end,
                key: unique(format!("rule: {} ({})", rule.says, claim.key), &mut taken),
            });
        }
        if rule.never == Never::Words {
            for word in &rule.words {
                let excepted = rule.except_confirmed
                    && question
                        .sources
                        .iter()
                        .zip(&readings)
                        .any(|(source, reading)| {
                            !source.theirs
                                && (rule.source.as_ref())
                                    .is_none_or(|name| belongs_to(&source.name, name))
                                && says_words(reading, word)
                        });
                if excepted {
                    continue;
                }
                for (from, to) in places_of(&draft, word) {
                    let (words, start, end) = span(from, to);
                    broken.push(Broken {
                        rule: rule.says.clone(),
                        words,
                        start,
                        end,
                        key: unique(format!("rule: {} ({word})", rule.says), &mut taken),
                    });
                }
            }
        }
    }
    let mut report = Report {
        pass: false,
        summary: String::new(),
        claims,
        broken,
        taken_back: back,
        left_out: all.len().saturating_sub(MOST_CLAIMS),
    };
    report.summary = summary(&report);
    report.pass = report.problems(question.pass).is_empty();
    report
}

/// Whether a source has this name, or is one file of a folder with this name:
/// "Bookings: noor.txt".
fn belongs_to(source: &str, name: &str) -> bool {
    source
        .strip_prefix(name)
        .is_some_and(|rest| rest.is_empty() || rest.starts_with(": "))
}

/// Whether a text names somebody or something: one of the words is enough.
pub fn mentions(text: &str, about: &str) -> bool {
    let about = plain_text(about);
    let known = about.split(' ').filter(|word| word.chars().count() > 1);
    let words: Vec<String> = known.map(|word| format!(" {word} ")).collect();
    if words.is_empty() {
        return false;
    }
    let text = format!(" {} ", plain_text(text));
    words.iter().any(|word| text.contains(word.as_str()))
}

/// What a short text is as a whole.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum Shown {
    /// A day, with or without its year.
    Day,
    /// `15:00`, also for `3 pm` and `15h`.
    Time(String),
    Other,
}

/// The one value that a text is, when nothing else is in it.
pub(crate) fn only_value(text: &str) -> Option<Shown> {
    if text.chars().count() > 60 {
        return None;
    }
    let read = read::Text::read(text);
    let values = read.values();
    let [one] = values.as_slice() else {
        return None;
    };
    let whole = one.from == 0 && one.to + 1 == read.tokens.len();
    whole.then(|| match one.base {
        Base::Date => Shown::Day,
        Base::Time => Shown::Time(one.value.text.clone()),
        _ => Shown::Other,
    })
}

/// The facts and promises in a text, without any source.
pub fn find(text: &str) -> Vec<Claim> {
    check(&Question {
        text,
        ..Question::default()
    })
    .claims
}

fn forbids(never: Never, said: &Said) -> bool {
    let fact = said.fact;
    match never {
        Never::Discount => {
            fact.base == Base::Discount
                || (fact.base == Base::Percent
                    && !fact
                        .about
                        .iter()
                        .any(|name| *name == "tax" || *name == "deposit"))
                || (fact.base == Base::Price && fact.about.contains(&"discount"))
        }
        Never::Free => matches!(fact.base, Base::Free | Base::Included),
        Never::Refund => fact.base == Base::Refund || fact.about.contains(&"refund"),
        Never::Guarantee => fact.base == Base::Guarantee || said.guaranteed,
        Never::Availability => fact.base == Base::Available,
        Never::Price => fact.base == Base::Price,
        Never::Date => fact.base == Base::Date,
        Never::Time => fact.base == Base::Time,
        Never::Words => false,
    }
}

/// Where the words of a rule stand, as tokens.
fn places_of(reading: &Reading, words: &str) -> Vec<(usize, usize)> {
    let wanted: Vec<String> = plain_text(words).split(' ').map(str::to_string).collect();
    let tokens = &reading.text.tokens;
    if wanted.iter().all(|word| word.is_empty()) {
        return Vec::new();
    }
    let mut found = Vec::new();
    let mut at = 0;
    while at + wanted.len() <= tokens.len() {
        let fits = wanted
            .iter()
            .zip(&tokens[at..])
            .all(|(word, token)| *word == token.text);
        if fits {
            found.push((at, at + wanted.len() - 1));
            at += wanted.len();
        } else {
            at += 1;
        }
    }
    found
}

fn says_words(reading: &Reading, words: &str) -> bool {
    let signs = &reading.text.signs;
    places_of(reading, words).iter().any(|(from, _)| {
        reading
            .sentences
            .iter()
            .find(|sentence| sentence.from <= *from && *from < sentence.to)
            .is_some_and(|sentence| {
                let has = |name| signs.has(sentence.from, sentence.to, name);
                !sentence.question
                    && ![
                        "not",
                        "none",
                        "unknown",
                        "condition",
                        "ask",
                        "open",
                        "hedge",
                        "instruct",
                    ]
                    .iter()
                    .any(|name| has(name))
            })
    })
}

/// The newest cancellation that counts and that no later source undoes.
fn taken_back(judge: &Judge, sorted: &[Sorted], shown: Option<String>) -> Option<TakenBack> {
    let own = judge
        .draft
        .facts
        .iter()
        .any(|fact| fact.base == Base::Cancel);
    if own {
        // The text itself is about the cancellation.
        return None;
    }
    let mut best: Option<usize> = None;
    for index in judge.by_base.get(&Base::Cancel).into_iter().flatten() {
        let seen = &judge.seen[*index];
        if seen.quoted || !sorted[seen.source].cancels(seen.fact) {
            continue;
        }
        let at = judge.at(*index);
        let undone = judge
            .by_base
            .get(&Base::Confirmed)
            .into_iter()
            .flatten()
            .any(|confirmed| {
                let other = &judge.seen[*confirmed];
                other.fact.stance == "yes"
                    && !judge.sources[other.source].theirs
                    && matches!(other.whose, Whose::Theirs | Whose::Everyone)
                    && is_newer(judge.at(*confirmed), at)
            });
        let newer = best.is_none_or(|best| is_newer(at, judge.at(best)));
        if !undone && newer {
            best = Some(*index);
        }
    }
    let passage = judge.passage(best?);
    let when = passage.at.as_deref().and_then(spoken_time);
    let who = shown.unwrap_or_else(|| "The customer".to_string());
    Some(TakenBack {
        why: match when {
            Some(when) if passage.saved => {
                format!("{who} cancelled. This file was saved on {when}.")
            }
            Some(when) => format!("{who} cancelled on {when}."),
            None => format!("{who} cancelled."),
        },
        key: format!("cancelled ({})", passage.words),
        passage,
    })
}

#[cfg(test)]
#[path = "claims_tests.rs"]
mod tests;
