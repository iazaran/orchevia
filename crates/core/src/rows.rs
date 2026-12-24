//! What a Change data step works out for the rows of a table (v1.2.0): the days
//! until a date, a number out of two others, and the entry of another list that
//! belongs to a row. No script and no AI.
//!
//! Nothing is guessed: a value that is missing or not clear gives no number,
//! and a row that fits more than one entry says so. `src/lib/rows.ts` is the
//! TypeScript twin; `src/test/data-change.json` pins both.

use crate::data::{look_up, FieldPick, ReadAs, Value};
use crate::pick::{PROBLEMS, TEXT};
use crate::values::{alike, quoted, Decimal, Money};
use chrono::NaiveDate;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;

/// `sure`, `unclear` or `none`, for each row that was compared.
pub const MATCH: &str = "match";
/// Why it is not sure. Empty when it is.
pub const WHY: &str = "why";
pub const MAX_DECIMALS: u32 = 6;
pub const MAX_PAIRS: usize = 5;
/// Two lists of two thousand rows each.
const MAX_COMPARED: usize = 4_000_000;
const MAX_NAMED: usize = 3;
/// A shorter number stands in every second text by chance.
const MIN_INSIDE: usize = 3;

/// What two numbers of one row give.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum How {
    Plus,
    Minus,
    Times,
}

/// When two fields fit.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Fit {
    /// The same text, whatever its capital letters and spaces.
    #[default]
    Same,
    /// The same number, `1250.5` and `1250.50`, in the same currency.
    Amount,
    /// The own value stands inside of the other one.
    Inside,
    /// The own value has the other one inside of it.
    Has,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Pair {
    pub own: String,
    pub other: String,
    #[serde(default, skip_serializing_if = "is_same")]
    pub how: Fit,
}

fn is_same(how: &Fit) -> bool {
    *how == Fit::Same
}

/// The other list, and what has to fit.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Match {
    /// A `{{…}}` template.
    pub with: String,
    #[serde(default, skip_serializing_if = "ReadAs::is_auto")]
    pub read: ReadAs,
    pub pairs: Vec<Pair>,
    /// Fields of the entry that a row gets when it is sure.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub take: Vec<FieldPick>,
}

/// The fields of an item. A plain text becomes the field `text`.
fn fields_of(item: Value) -> Vec<(String, Value)> {
    match item {
        Value::Record(fields) => fields,
        other => vec![(TEXT.to_string(), other)],
    }
}

fn put(fields: &mut Vec<(String, Value)>, name: &str, value: Value) {
    match fields.iter_mut().find(|(key, _)| key == name) {
        Some(field) => field.1 = value,
        None => fields.push((name.to_string(), value)),
    }
}

/// An item with one more field.
pub fn with_field(item: Value, name: &str, value: Value) -> Value {
    let mut fields = fields_of(item);
    put(&mut fields, name.trim(), value);
    Value::Record(fields)
}

fn day(text: &str) -> Option<NaiveDate> {
    let text = text.trim();
    let plain = text.len() == 10 && text.bytes().all(|b| b.is_ascii_digit() || b == b'-');
    plain
        .then(|| NaiveDate::parse_from_str(text, "%Y-%m-%d").ok())
        .flatten()
}

/// The days from the day of the run until a date, or since it. Nothing when it
/// is no date such as `2026-12-24`.
pub fn days(item: &Value, field: &str, today: &str, since: bool) -> Result<Value, String> {
    let now = day(today).ok_or("the day of the run is not known.")?;
    let found = look_up(item, field)?.map(Value::text).unwrap_or_default();
    Ok(day(&found).map_or(Value::Text(String::new()), |date| {
        let until = (date - now).num_days();
        Value::Number((if since { -until } else { until }).into())
    }))
}

/// One number out of two fields, exact. Nothing when one of them is none, and
/// nothing for two currencies. An amount keeps its currency: `2 × 10 EUR`.
pub fn calc(
    item: &Value,
    left: &str,
    how: How,
    right: &str,
    places: Option<u32>,
) -> Result<Value, String> {
    let number = |path: &str| -> Result<Option<Money>, String> {
        Ok(look_up(item, path)?.and_then(|value| Money::of_plain(&value.text())))
    };
    let nothing = || Ok(Value::Text(String::new()));
    let (Some(a), Some(b)) = (number(left)?, number(right)?) else {
        return nothing();
    };
    let same = match how {
        How::Plus | How::Minus => a.currencies == b.currencies,
        How::Times => a.currencies.is_empty() || b.currencies.is_empty(),
    };
    if !same {
        return nothing();
    }
    let currencies = match a.currencies.is_empty() {
        true => b.currencies,
        false => a.currencies,
    };
    let found = match how {
        How::Plus => a.amount.plus(b.amount),
        How::Minus => a.amount.minus(b.amount),
        How::Times => a.amount.times(b.amount),
    };
    let amount = found.ok_or("a number has too many digits.")?;
    Ok(Value::Text(written(Money { amount, currencies }, places)))
}

/// With this many decimals, or as many as it has.
fn written(money: Money, places: Option<u32>) -> String {
    let amount = places.map_or(money.amount, |places| money.amount.with_places(places));
    Money { amount, ..money }.plain()
}

/// The exact sum of a field. A value that is no number is an error. Each
/// currency has its own sum: `25.00 EUR + 30.00 USD`.
pub fn sum(items: &[Value], field: &str, places: u32) -> Result<Value, String> {
    let mut all: Vec<Money> = Vec::new();
    for item in items {
        let text = look_up(item, field)?.map(Value::text).unwrap_or_default();
        if text.trim().is_empty() {
            continue;
        }
        let shown: String = text.chars().take(40).collect();
        let money = Money::of_plain(&text).ok_or(format!("'{shown}' is not a number."))?;
        match (all.iter_mut()).find(|one| one.currencies == money.currencies) {
            Some(one) => {
                let sum = one.amount.plus(money.amount);
                one.amount = sum.ok_or("a number has too many digits.")?;
            }
            None => all.push(money),
        }
    }
    if all.is_empty() {
        all.push(Money {
            amount: Decimal::zero(),
            currencies: Vec::new(),
        });
    }
    let each: Vec<String> = (all.into_iter())
        .map(|money| written(money, Some(places)))
        .collect();
    Ok(Value::Text(each.join(" + ")))
}

// -- Another list ----------------------------------------------------------------

/// A value as it is compared.
struct Side {
    text: String,
    money: Option<Money>,
}

impl Side {
    fn of(item: &Value, path: &str) -> Result<Self, String> {
        let text = look_up(item, path)?.map(Value::text).unwrap_or_default();
        Ok(Self {
            money: Money::of_plain(&text),
            text: alike(&text),
        })
    }
}

/// Whether a text has another one as whole words: `INV-20` is not in `INV-204`.
fn has(text: &str, inside: &str) -> bool {
    let signs = |c: &char| c.is_alphanumeric();
    if inside.chars().filter(signs).count() < MIN_INSIDE {
        return false;
    }
    let (starts, ends) = (inside.chars().next(), inside.chars().next_back());
    let joined = |a: Option<char>, b: Option<char>| {
        [a, b].iter().flatten().filter(|c| signs(c)).count() == 2
    };
    text.match_indices(inside).any(|(at, _)| {
        let before = text.get(..at).and_then(|part| part.chars().next_back());
        let after = text
            .get(at + inside.len()..)
            .and_then(|part| part.chars().next());
        !joined(before, starts) && !joined(ends, after)
    })
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Fits {
    Yes,
    No,
    /// The same number, and nobody can tell whether it is the same currency.
    Currency,
}

fn same_amount(own: &Side, other: &Side) -> Fits {
    let (Some(own), Some(other)) = (&own.money, &other.money) else {
        return Fits::No;
    };
    if own.amount != other.amount {
        return Fits::No;
    }
    let (a, b) = (&own.currencies, &other.currencies);
    if a == b {
        Fits::Yes
    } else if a.is_empty() || b.is_empty() || a.iter().any(|one| b.contains(one)) {
        Fits::Currency
    } else {
        Fits::No
    }
}

fn fits(how: Fit, own: &Side, other: &Side) -> Fits {
    let whether = |yes: bool| if yes { Fits::Yes } else { Fits::No };
    match how {
        Fit::Same => whether(!own.text.is_empty() && own.text == other.text),
        Fit::Amount => same_amount(own, other),
        Fit::Inside => whether(has(&other.text, &own.text)),
        Fit::Has => whether(has(&own.text, &other.text)),
    }
}

/// What a step before says is wrong with an entry, see `pick.rs`.
fn problems_of(item: &Value) -> String {
    let Value::Record(fields) = item else {
        return String::new();
    };
    let found = fields.iter().find(|(name, _)| name == PROBLEMS);
    found.map_or_else(String::new, |(_, value)| value.text().trim().to_string())
}

/// What a row found: the entries that fit, and those of which a part does.
#[derive(Default)]
struct Found {
    whole: Vec<usize>,
    /// Some of them only when the currency is the same.
    unsure: Vec<usize>,
    /// With the fields that fit.
    part: Vec<(usize, Vec<usize>)>,
}

/// Each row with `match`, `why` and, when it is sure, the fields of its entry.
pub fn matched(rows: Vec<Value>, others: &[Value], how: &Match) -> Result<Vec<Value>, String> {
    if rows.len().saturating_mul(others.len()) > MAX_COMPARED {
        return Err("the two lists are too long to compare. Keep fewer items before.".into());
    }
    let sides = |items: &[Value], path: fn(&Pair) -> &str| -> Result<Vec<Vec<Side>>, String> {
        let of = |item: &Value| {
            let each = how.pairs.iter().map(|pair| Side::of(item, path(pair)));
            each.collect::<Result<Vec<_>, _>>()
        };
        items.iter().map(of).collect()
    };
    let own = sides(&rows, |pair| &pair.own)?;
    let theirs = sides(others, |pair| &pair.other)?;
    let found: Vec<Found> = own.iter().map(|row| look(row, &theirs, how)).collect();
    // Who else is sure of the same entry.
    let mut taken: HashMap<usize, usize> = HashMap::new();
    for one in &found {
        if let [at] = one.whole.as_slice() {
            *taken.entry(*at).or_default() += 1;
        }
    }
    let shown = |at: usize| -> Result<String, String> {
        let name = (how.pairs.iter().find(|pair| pair.how != Fit::Amount)).or(how.pairs.first());
        let entry = others.get(at).unwrap_or(&Value::Null);
        let text = look_up(entry, name.map_or("", |pair| &pair.other))?.map(Value::text);
        Ok(quoted(&text.unwrap_or_default()))
    };
    let named = |all: &[String]| {
        let more = all.len().saturating_sub(MAX_NAMED);
        let first = all[..all.len() - more].join(", ");
        if more == 0 {
            first
        } else {
            format!("{first} and {more} more")
        }
    };
    let mut done = Vec::new();
    for (row, one) in rows.into_iter().zip(&found) {
        let mut entry = None;
        let own = problems_of(&row);
        let (says, why) = match (one.whole.as_slice(), one.part.as_slice()) {
            _ if !own.is_empty() => ("unclear", format!("This one is not clear itself: {own}")),
            ([at], _)
                if others
                    .get(*at)
                    .is_some_and(|one| !problems_of(one).is_empty()) =>
            {
                let theirs = others.get(*at).map(problems_of).unwrap_or_default();
                let name = shown(*at)?;
                let why = format!("{name} fits, but it is not clear itself: {theirs}");
                ("unclear", why)
            }
            ([at], _) if one.unsure.contains(at) => {
                let name = shown(*at)?;
                let why =
                    format!("{name} fits, but it is not clear whether the currency is the same.");
                ("unclear", why)
            }
            ([at], _) if taken.get(at) == Some(&1) => {
                entry = others.get(*at);
                ("sure", String::new())
            }
            ([at], _) => {
                let name = shown(*at)?;
                ("unclear", format!("Another row fits {name} too."))
            }
            ([], []) => ("none", "Nothing fits.".to_string()),
            ([], part) => {
                let each = part.iter().map(|(at, fit)| {
                    let fields = fit.iter().filter_map(|pair| how.pairs.get(*pair));
                    let fields: Vec<&str> = fields.map(|pair| pair.own.trim()).collect();
                    Ok(format!("{} ({})", shown(*at)?, fields.join(", ")))
                });
                let each: Vec<String> = each.collect::<Result<_, String>>()?;
                ("unclear", format!("Only a part fits: {}.", named(&each)))
            }
            (several, _) => {
                let each: Vec<String> = several
                    .iter()
                    .map(|at| shown(*at))
                    .collect::<Result<_, _>>()?;
                ("unclear", format!("More than one fits: {}.", named(&each)))
            }
        };
        let mut fields = fields_of(row);
        for field in &how.take {
            let value = entry.map(|entry| look_up(entry, &field.from)).transpose()?;
            let name = match field.to.trim() {
                "" => field.from.trim(),
                name => name,
            };
            let value = value.flatten().cloned();
            put(
                &mut fields,
                name,
                value.unwrap_or(Value::Text(String::new())),
            );
        }
        put(&mut fields, MATCH, Value::Text(says.into()));
        put(&mut fields, WHY, Value::Text(why));
        done.push(Value::Record(fields));
    }
    Ok(done)
}

fn look(row: &[Side], others: &[Vec<Side>], how: &Match) -> Found {
    let mut found = Found::default();
    for (at, other) in others.iter().enumerate() {
        let each: Vec<Fits> = (how.pairs.iter().zip(row.iter().zip(other)))
            .map(|(pair, (own, other))| fits(pair.how, own, other))
            .collect();
        let fit: Vec<usize> = (each.iter().enumerate())
            .filter(|(_, one)| **one != Fits::No)
            .map(|(pair, _)| pair)
            .collect();
        if fit.len() == how.pairs.len() {
            found.whole.push(at);
            if each.contains(&Fits::Currency) {
                found.unsure.push(at);
            }
        } else if !fit.is_empty() {
            found.part.push((at, fit));
        }
    }
    // The same amount says less than the same name.
    let words = |fit: &[usize]| {
        let named = |at: &&usize| how.pairs.get(**at).is_some_and(|p| p.how != Fit::Amount);
        fit.iter().filter(named).count()
    };
    found
        .part
        .sort_by_key(|(_, fit)| std::cmp::Reverse((words(fit), fit.len())));
    found
}

// -- Settings --------------------------------------------------------------------

/// Why a new field cannot have a name.
pub fn name_problem(name: &str) -> Option<String> {
    let name = name.trim();
    if name.is_empty() {
        return Some("name the new field.".into());
    }
    let odd = name.contains(['.', '{', '}', '[', ']', '\n']) || name.chars().count() > 60;
    odd.then(|| {
        format!(
            "{} cannot be a name. Use letters and numbers.",
            quoted(name)
        )
    })
}

/// What is missing in the settings. Mirrored by `matchProblems`.
pub fn problems(how: &Match) -> Vec<String> {
    let mut found = Vec::new();
    if how.with.trim().is_empty() {
        found.push("choose the other list.".to_string());
    }
    let open = |pair: &Pair| pair.own.trim().is_empty() || pair.other.trim().is_empty();
    if how.pairs.is_empty() || how.pairs.iter().any(open) {
        found.push("say which fields have to fit.".into());
    }
    if how.pairs.len() > MAX_PAIRS {
        found.push(format!("compare at most {MAX_PAIRS} fields."));
    }
    if how.take.iter().any(|field| field.from.trim().is_empty()) {
        found.push("name each field to take.".into());
    }
    found
}
