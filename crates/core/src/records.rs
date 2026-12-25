//! Records in a table (v1.2.0): what an entry says, and whether it is new,
//! already there, changed, incomplete, unclear or unusual.
//!
//! Only this decides what may go into a table by itself. Nothing here writes:
//! `record_table.rs` knows the file, `record_review.rs` the entries that wait
//! for a person. `src/lib/records.ts` is the TypeScript twin;
//! `src/test/records.json` pins both.

use crate::data::{column_key, no_formula, Value as Json};
use crate::einvoice::{of_supplier, OfSupplier};
use crate::record_table::Table;
use crate::values::{self, DayOrder, Decimal, Decimals, Kind, Style, Unclear, Value};
use chrono::NaiveDate;
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashMap};
use std::path::Path;

pub const MAX_FIELDS: usize = 50;
pub const MAX_ENTRIES: usize = 1_000;
/// Places in a text where JSON could begin and did not.
const MAX_TRIES: usize = 200;
/// Stands before a number of JSON, whose point is always in front of decimals.
/// No text has this sign: it belongs to no script.
pub(crate) const NUMBER: &str = "\u{e0ce}";

// -- Settings --------------------------------------------------------------------

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum FieldType {
    #[default]
    Text,
    Whole,
    Amount,
    Currency,
    Date,
    YesNo,
    /// Where the entry comes from: a file, a mail or a link. It is never
    /// compared, so a copy from elsewhere is still the same record.
    Source,
}

impl FieldType {
    fn kind(self) -> Kind {
        match self {
            Self::Text | Self::Source => Kind::Text,
            Self::Whole => Kind::Whole,
            Self::Amount => Kind::Amount,
            Self::Currency => Kind::Currency,
            Self::Date => Kind::Date,
            Self::YesNo => Kind::YesNo,
        }
    }

    fn has_limits(self) -> bool {
        matches!(self, Self::Whole | Self::Amount | Self::Date)
    }
}

/// A column of the table.
#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RecordField {
    #[serde(default)]
    pub name: String,
    #[serde(default, rename = "type")]
    pub kind: FieldType,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub required: bool,
    /// Together with the other keys it tells one record from another.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub key: bool,
    /// Less than this is unusual, and so is an earlier day.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub min: Option<String>,
    /// The same for more, or a later day. `today` is the day of the run, also
    /// in the other languages of the app.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub max: Option<String>,
}

impl RecordField {
    /// Whether this column has the name or the VAT number of a supplier.
    pub(crate) fn says(&self, what: OfSupplier) -> bool {
        self.kind == FieldType::Text && of_supplier(&self.name) == Some(what)
    }
}

/// What a File step keeps in its table. Mirrored by `RecordWork` in
/// `src/lib/records.ts`.
#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RecordWork {
    #[serde(default)]
    pub fields: Vec<RecordField>,
    /// How the source writes its amounts. Unknown: an unclear one waits.
    #[serde(default, skip_serializing_if = "is_default")]
    pub decimals: Decimals,
    #[serde(default, skip_serializing_if = "is_default")]
    pub dates: DayOrder,
    /// Also new entries wait for the person.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub ask: bool,
}

fn is_default<T: Default + PartialEq>(value: &T) -> bool {
    *value == T::default()
}

impl RecordWork {
    fn style(&self) -> Style {
        Style {
            decimals: self.decimals,
            dates: self.dates,
        }
    }

    pub fn names(&self) -> Vec<String> {
        let name = |field: &RecordField| field.name.trim().to_string();
        self.fields.iter().map(name).collect()
    }
}

/// A limit as it is typed.
enum Limit {
    Number(Decimal),
    Day(NaiveDate),
}

/// The day of the run, in each language of the app. Mirrors `TODAY`.
const TODAY: [&str; 5] = ["today", "aujourd'hui", "vandaag", "heute", "hoy"];

fn limit(kind: FieldType, text: &str, today: NaiveDate) -> Option<Limit> {
    let text = text.trim();
    if kind != FieldType::Date {
        return Decimal::plain(text).map(Limit::Number);
    }
    if TODAY.contains(&text.to_lowercase().replace('’', "'").as_str()) {
        return Some(Limit::Day(today));
    }
    let day = NaiveDate::parse_from_str(text, "%Y-%m-%d").ok()?;
    (day.to_string() == text).then_some(Limit::Day(day))
}

fn typed(limit: Option<&String>) -> Option<&str> {
    limit
        .map(|text| text.trim())
        .filter(|text| !text.is_empty())
}

/// What is wrong with the settings. Mirrors `recordProblems`.
pub fn problems(work: &RecordWork) -> Vec<String> {
    let mut found = Vec::new();
    if work.fields.is_empty() {
        found.push("Add the fields of a record, such as Supplier, Number and Amount.".to_string());
        return found;
    }
    if work.fields.len() > MAX_FIELDS {
        found.push(format!("Use at most {MAX_FIELDS} fields."));
    }
    let mut known: Vec<String> = Vec::new();
    for field in &work.fields {
        let name = field.name.trim();
        let key = column_key(name);
        if key.is_empty() || name.contains(['\n', '\r']) {
            found.push("Give each field a name with letters or digits, on one line.".into());
            continue;
        }
        if known.contains(&key) {
            found.push(format!("Two fields have the name “{name}”."));
        }
        known.push(key);
        if field.key && field.kind == FieldType::Source {
            found.push(format!(
                "“{name}” says where an entry comes from, so it cannot tell records apart."
            ));
        }
        if !field.kind.has_limits() {
            continue;
        }
        let day = NaiveDate::default();
        for text in [&field.min, &field.max] {
            let Some(text) = typed(text.as_ref()) else {
                continue;
            };
            if limit(field.kind, text, day).is_none() {
                found.push(if field.kind == FieldType::Date {
                    format!("The limit “{text}” of “{name}” is not a date. Write it such as 2026-12-31, or today.")
                } else {
                    format!("The limit “{text}” of “{name}” is not a number. Write it such as 10000 or 99.50.")
                });
            }
        }
    }
    if !work.fields.iter().any(|field| field.key) {
        found.push(
            "Choose which fields together tell one record from another, such as Supplier and Number."
                .into(),
        );
    }
    found.dedup();
    found
}

// -- Entries ---------------------------------------------------------------------

/// One value of an entry as it came.
#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Part {
    pub name: String,
    pub text: String,
    /// A list or a record stood there, and `text` is its JSON.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub several: bool,
    /// It was a number of JSON, and no text.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub number: bool,
}

/// An entry as it came from the step before, also with the values that the
/// table has no column for.
pub type Entry = Vec<Part>;

/// The values that a person typed instead, by the name of the field.
pub type Typed = BTreeMap<String, String>;

/// A list of sentences in an entry with this name says what a person should
/// look at before the entry goes into the table.
pub(crate) const TO_CHECK: &str = "toCheck";
/// More of them would hide each other.
const MAX_TO_CHECK: usize = 50;

const CUT_OFF: &str = "The entries are not complete JSON. They may have been cut off: ask the step before for fewer at once.";
const TOO_MANY: &str = "The text has so many other brackets that entries could be missed. Give the step only the entries.";

/// The end of the JSON that begins at `start`, when its brackets close.
fn end_of_json(text: &str, start: usize) -> Option<usize> {
    let (mut depth, mut inside, mut escaped) = (0_usize, false, false);
    for (at, b) in text.bytes().enumerate().skip(start) {
        if inside {
            match b {
                _ if escaped => escaped = false,
                b'\\' => escaped = true,
                b'"' => inside = false,
                _ => {}
            }
            continue;
        }
        match b {
            b'"' => inside = true,
            b'{' | b'[' => depth += 1,
            b'}' | b']' => {
                depth = depth.saturating_sub(1);
                if depth == 0 {
                    return Some(at + 1);
                }
            }
            _ => {}
        }
    }
    None
}

/// The same JSON with its numbers as texts: `1.250` stays what it is, and no
/// amount goes through a binary number. `mark` stands before each of them.
fn numbers_as_text(json: &str, mark: &str) -> String {
    let mut all = String::with_capacity(json.len() + 64);
    let (mut inside, mut escaped, mut in_number) = (false, false, false);
    for c in json.chars() {
        let is_number =
            !inside && (c.is_ascii_digit() || (in_number && ".+-eE".contains(c)) || c == '-');
        if is_number != in_number {
            all.push('"');
            if is_number {
                all.push_str(mark);
            }
            in_number = is_number;
        }
        all.push(c);
        if inside {
            match c {
                _ if escaped => escaped = false,
                '\\' => escaped = true,
                '"' => inside = false,
                _ => {}
            }
        } else if c == '"' {
            inside = true;
        }
    }
    if in_number {
        all.push('"');
    }
    all
}

fn parsed(json: &str, mark: &str) -> Option<Json> {
    // The numbers are checked first: `"1.2.3"` would pass as a text.
    is_json(json)
        .then(|| serde_json::from_str(&numbers_as_text(json, mark)).ok())
        .flatten()
}

/// Whether this looks like the beginning of records, and not like brackets in a
/// sentence.
fn is_like_records(rest: &str) -> bool {
    let mut signs = rest.chars().filter(|c| !c.is_whitespace());
    match (signs.next(), signs.next()) {
        (Some('{'), Some('"')) => true,
        (Some('['), Some('{')) => matches!(signs.next(), Some('"' | '}')),
        _ => false,
    }
}

/// Every list of records and every record in the text, also inside of a fenced
/// block or between sentences. A number is a text that starts with `mark`.
pub(crate) fn json_in(text: &str, mark: &str) -> Result<Vec<Json>, String> {
    let mut found = Vec::new();
    let (mut from, mut tries) = (0, 0);
    while let Some(start) = text[from..].find(['{', '[']).map(|at| from + at) {
        if tries >= MAX_TRIES {
            let mut rest = text[start..].match_indices(['{', '[']);
            if rest.any(|(at, _)| is_like_records(&text[start + at..])) {
                return Err(TOO_MANY.into());
            }
            break;
        }
        let end = end_of_json(text, start);
        let value = end.and_then(|end| parsed(&text[start..end], mark));
        let is_record = |one: &Json| matches!(one, Json::Record(_));
        match (value, end) {
            (Some(Json::List(items)), Some(end))
                if items.is_empty() || items.iter().any(is_record) =>
            {
                if let Some(odd) = items.iter().position(|one| !is_record(one)) {
                    return Err(format!(
                        "Item {} of the list is not an entry with names and values.",
                        odd + 1
                    ));
                }
                found.push(Json::List(items));
                from = end;
            }
            (Some(Json::Record(fields)), Some(end)) => {
                found.push(Json::Record(fields));
                from = end;
            }
            (None, _) if is_like_records(&text[start..]) => return Err(CUT_OFF.into()),
            _ => {
                from = start + 1;
                tries += 1;
            }
        }
    }
    Ok(found)
}

/// Where the cells of a table are that stand in quotes. A cell can have several
/// lines. A quotation mark in a sentence begins none: behind the second one
/// comes the next cell or the next row.
fn quoted_cells(text: &str) -> Vec<std::ops::Range<usize>> {
    let sign = crate::data::cell_sign(text);
    let mut found = Vec::new();
    let mut from = 0;
    while let Some(next) = text[from..].find('"') {
        let start = from + next;
        from = start + 1;
        let before = text[..start].chars().next_back();
        if before.is_some_and(|c| c != sign && c != '\n') {
            continue;
        }
        let mut at = from;
        while let Some(next) = text[at..].find('"') {
            at += next + 1;
            if text[at..].starts_with('"') {
                at += 1;
                continue;
            }
            if text[at..].is_empty() || text[at..].starts_with([sign, '\r', '\n']) {
                found.push(start..at);
                from = at;
            }
            break;
        }
    }
    found
}

/// Whether a list or a record of JSON has lines for itself. In the cell of a
/// table something else stands beside it, or quotation marks are around it.
fn has_own_json(text: &str) -> bool {
    let cells = quoted_cells(text);
    let mut from = 0;
    for line in text.split_inclusive('\n') {
        let start = from + (line.len() - line.trim_start().len());
        from += line.len();
        let is_in_cell = cells.iter().any(|cell| cell.contains(&start));
        if is_in_cell || !text[start..].starts_with(['{', '[']) {
            continue;
        }
        let is_own = match end_of_json(text, start) {
            None => is_like_records(&text[start..]),
            Some(end) => {
                let rest = text[end..].split('\n').next().unwrap_or_default();
                rest.trim().is_empty() && is_json(&text[start..end])
            }
        };
        if is_own {
            return true;
        }
    }
    false
}

fn is_json(text: &str) -> bool {
    serde_json::from_str::<serde::de::IgnoredAny>(text).is_ok()
}

/// Whether entries begin in the first line of a text. Then it has no names.
fn starts_json(text: &str) -> bool {
    let line = text.lines().next().unwrap_or_default();
    line.match_indices(['{', '[']).any(|(at, sign)| {
        let after = text[at + sign.len()..].trim_start();
        is_like_records(&text[at..]) || (sign == "[" && after.starts_with(']'))
    })
}

fn is_empty_list(value: &Json) -> bool {
    *value == Json::List(Vec::new())
}

/// Whether the only JSON of a table are empty brackets in some of its cells.
pub(crate) fn is_only_cells(text: &str, json: &[Json]) -> bool {
    let inner = crate::data::fenced(text).map_or(text, str::trim);
    json.iter().all(is_empty_list) && !starts_json(inner) && !has_own_json(inner)
}

/// How much a text looks like a table with the names of the fields first.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Header {
    /// The first line has no name of a field, or JSON begins there.
    None,
    /// It has some of them. A sentence can have that too.
    Some,
    /// It has every name that tells records apart.
    Whole,
}

fn header_of(work: &RecordWork, text: &str) -> Header {
    let line = text.lines().next().unwrap_or_default();
    let names = crate::data::cells_of(line, crate::data::cell_sign(line));
    let names: Vec<String> = names.concat().iter().map(|name| column_key(name)).collect();
    let has = |field: &RecordField| names.contains(&column_key(&field.name));
    if starts_json(text) || !work.fields.iter().any(has) {
        Header::None
    } else if work.fields.iter().filter(|field| field.key).all(has) {
        Header::Whole
    } else {
        Header::Some
    }
}

/// The JSON of a text that holds entries. Empty: read it as a table. Brackets
/// in a cell are no entries: `A,[]` would lose every row.
fn json_entries(work: &RecordWork, text: &str) -> Result<Vec<Json>, String> {
    let inner = crate::data::fenced(text).map_or(text, str::trim);
    let header = header_of(work, inner);
    let is_table = |header: Header| header != Header::None && !has_own_json(inner);
    let json = match json_in(text, NUMBER) {
        Err(_) if header == Header::Whole && is_table(header) => return Ok(Vec::new()),
        found => found?,
    };
    let known = |one: &Json| {
        let entries = records_of(work, one.clone());
        let mut parts = entries.iter().flatten();
        parts.any(|part| is_field(work, &part.name))
    };
    let is_other = match header {
        Header::None => false,
        Header::Some => json.iter().all(is_empty_list),
        Header::Whole => !json.iter().any(known),
    };
    Ok(if is_other && is_table(header) {
        Vec::new()
    } else {
        json
    })
}

fn part((name, value): (String, Json)) -> Part {
    let several = match &value {
        Json::List(items) => !items.is_empty(),
        Json::Record(fields) => !fields.is_empty(),
        _ => false,
    };
    let text = match &value {
        Json::List(_) | Json::Record(_) if !several => String::new(),
        value => value.text(),
    };
    let number = !several && text.starts_with(NUMBER);
    Part {
        name,
        text: if number || several {
            text.replace(NUMBER, "")
        } else {
            text
        },
        several,
        number,
    }
}

fn is_field(work: &RecordWork, name: &str) -> bool {
    let key = column_key(name);
    !key.is_empty()
        && work
            .fields
            .iter()
            .any(|field| column_key(&field.name) == key)
}

/// The entries of one JSON value. `{"invoices": […]}` holds a list.
fn records_of(work: &RecordWork, value: Json) -> Vec<Entry> {
    let entry = |value: Json| match value {
        Json::Record(fields) => fields.into_iter().map(part).collect(),
        _ => Entry::new(),
    };
    match value {
        Json::List(items) => items.into_iter().map(entry).collect(),
        Json::Record(fields) => {
            let is_list = |value: &Json| {
                matches!(value, Json::List(items)
                    if items.iter().all(|one| matches!(one, Json::Record(_))))
            };
            let known = fields.iter().any(|(name, _)| is_field(work, name));
            let mut lists = fields.iter().filter(|(_, value)| is_list(value));
            match (known, lists.next(), lists.next()) {
                (false, Some((_, list)), None) => records_of(work, list.clone()),
                _ => vec![entry(Json::Record(fields))],
            }
        }
        _ => Vec::new(),
    }
}

/// The entries that a text holds: JSON, also with text around it, or lines as in
/// a CSV file with the names first.
pub fn entries(work: &RecordWork, text: &str) -> Result<Vec<Entry>, String> {
    let text = text.trim_start_matches('\u{feff}').trim();
    if text.is_empty() {
        return Ok(Vec::new());
    }
    let json = json_entries(work, text)?;
    let names = || {
        let names: Vec<String> = work.names().into_iter().take(8).collect();
        names.join(", ")
    };
    let found = if json.is_empty() {
        let inner = crate::data::fenced(text).map_or(text, str::trim);
        let sign = crate::data::cell_sign(inner);
        let mut rows = crate::data::cells_of(inner, sign)
            .into_iter()
            .filter(|row| row.iter().any(|cell| !cell.trim().is_empty()));
        let columns = rows.next().unwrap_or_default();
        if !columns.iter().any(|name| is_field(work, name)) {
            return Err(format!(
                "The text holds no entries. It must be JSON, or a table whose first line has the names of the fields: {}.",
                names()
            ));
        }
        let entry = |row: Vec<String>| {
            // With more cells than names, nobody knows which value is which.
            let more = row.iter().skip(columns.len());
            if more.clone().any(|cell| !cell.trim().is_empty()) {
                return vec![Part {
                    name: "Line".into(),
                    text: crate::data::csv_line(&row, sign),
                    ..Part::default()
                }];
            }
            let cell = |(name, text): (&String, String)| Part {
                name: name.trim().to_string(),
                text,
                ..Part::default()
            };
            columns.iter().zip(row).map(cell).collect()
        };
        rows.map(entry).collect()
    } else {
        let found: Vec<Entry> = json
            .into_iter()
            .flat_map(|value| records_of(work, value))
            .collect();
        let known = |entry: &Entry| entry.iter().any(|part| is_field(work, &part.name));
        if !found.is_empty() && !found.iter().any(known) {
            return Err(format!(
                "The entries have none of the fields of this table: {}.",
                names()
            ));
        }
        found
    };
    if found.len() > MAX_ENTRIES {
        return Err(format!(
            "A step can keep up to {MAX_ENTRIES} entries at once. There are {}.",
            found.len()
        ));
    }
    Ok(found)
}

// -- What an entry says ------------------------------------------------------------

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Outcome {
    /// New, and nothing speaks against it.
    Ready,
    /// The table has it with the same values.
    Duplicate,
    /// The table has it with other values.
    Revised,
    /// A required value is missing.
    Incomplete,
    /// A value can mean several things, or cannot be read.
    Unclear,
    /// A value is outside of the limits that the person set.
    Unusual,
}

/// Why an entry waits, about one of its fields.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Problem {
    pub field: String,
    /// `incomplete`, `unclear` or `unusual`.
    pub what: Outcome,
    pub why: String,
    /// Everything that the value can mean.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub may: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Difference {
    pub field: String,
    pub old: String,
    pub new: String,
}

/// The values of an entry in the order of the fields, and what is wrong.
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct Said {
    pub values: Vec<Option<Value>>,
    pub problems: Vec<Problem>,
}

/// Read an entry strictly. What a person typed stands for what came.
pub fn read_entry(work: &RecordWork, entry: &Entry, typed: &Typed, today: NaiveDate) -> Said {
    let style = work.style();
    let mut said = Said {
        problems: to_check(work, entry),
        ..Said::default()
    };
    // What the amounts say about their currency.
    let mut signs: Vec<(String, String, Vec<&'static str>)> = Vec::new();
    for field in &work.fields {
        let name = field.name.trim();
        let mut problem = |what: Outcome, unclear: Unclear| {
            said.problems.push(Problem {
                field: name.to_string(),
                what,
                why: unclear.why,
                may: unclear.may,
            });
        };
        let (text, is_number) = match text_for(field, entry, typed) {
            Ok(found) => found,
            Err(why) => {
                problem(
                    Outcome::Unclear,
                    Unclear {
                        why,
                        may: Vec::new(),
                    },
                );
                said.values.push(None);
                continue;
            }
        };
        // The way of the source is about texts. `1.250` as a number of JSON is
        // 1.25, and an AI that copied it can mean a thousand: the person says it.
        let style = Style {
            decimals: match style.decimals {
                Decimals::Comma if is_number => Decimals::Unknown,
                decimals => decimals,
            },
            ..style
        };
        let found = values::read(field.kind.kind(), &text, style);
        if field.kind == FieldType::Amount {
            if let Ok(Some(money)) = values::amount(&text, style) {
                if !money.currencies.is_empty() {
                    signs.push((name.to_string(), text.clone(), money.currencies));
                }
            }
        }
        match found {
            Ok(value) => said.values.push(value),
            Err(unclear) => {
                problem(Outcome::Unclear, unclear);
                said.values.push(None);
            }
        }
    }
    apart(work, &signs, &mut said);
    for (field, value) in work.fields.iter().zip(&said.values) {
        let name = field.name.trim();
        let needed = (field.required || field.key) && !said_about(&said.problems, name);
        let found = match value {
            None => needed.then(|| (Outcome::Incomplete, format!("“{name}” is missing."))),
            Some(value) => outside_limits(field, value, today).map(|why| (Outcome::Unusual, why)),
        };
        if let Some((what, why)) = found {
            said.problems.push(Problem {
                field: name.to_string(),
                what,
                why,
                may: Vec::new(),
            });
        }
    }
    said
}

/// What the step before wants a person to look at. A field of the table with
/// this name is a value like any other.
fn to_check(work: &RecordWork, entry: &Entry) -> Vec<Problem> {
    if is_field(work, TO_CHECK) {
        return Vec::new();
    }
    let lists = entry
        .iter()
        .filter(|part| part.several && part.name == TO_CHECK);
    lists
        .filter_map(|part| serde_json::from_str::<Vec<String>>(&part.text).ok())
        .flatten()
        .filter(|why| !why.trim().is_empty())
        .take(MAX_TO_CHECK)
        .map(|why| Problem {
            field: String::new(),
            what: Outcome::Unusual,
            why: why.trim().to_string(),
            may: Vec::new(),
        })
        .collect()
}

fn said_about(problems: &[Problem], field: &str) -> bool {
    problems.iter().any(|one| one.field == field)
}

/// The one text of an entry for a field, and whether it was a number of JSON.
fn text_for(field: &RecordField, entry: &Entry, typed: &Typed) -> Result<(String, bool), String> {
    let name = field.name.trim();
    if let Some(text) = typed.get(name) {
        return Ok((text.clone(), false));
    }
    let key = column_key(name);
    let mut texts: Vec<&Part> = Vec::new();
    // The same digits as a text do not say what the number means.
    let mut is_number = false;
    for part in entry.iter().filter(|part| column_key(&part.name) == key) {
        let known = |one: &Part| one.text.trim() == part.text.trim();
        if !part.text.trim().is_empty() {
            is_number |= part.number;
            if !texts.iter().any(|one| known(one)) {
                texts.push(part);
            }
        }
    }
    match texts.as_slice() {
        [] => Ok((String::new(), false)),
        [one] if one.several => Err(format!("“{name}” holds more than one value.")),
        [one] => Ok((one.text.clone(), is_number)),
        [a, b, ..] => Err(format!(
            "“{name}” is there twice: {} and {}.",
            values::quoted(&a.text),
            values::quoted(&b.text)
        )),
    }
}

/// The currency that stands beside an amount belongs into the field for it.
fn apart(work: &RecordWork, signs: &[(String, String, Vec<&'static str>)], said: &mut Said) {
    let mut fields =
        (work.fields.iter().enumerate()).filter(|(_, field)| field.kind == FieldType::Currency);
    let (Some((at, field)), None) = (fields.next(), fields.next()) else {
        return;
    };
    let name = field.name.trim();
    if said_about(&said.problems, name) {
        return;
    }
    let given = match &said.values[at] {
        Some(Value::Currency(name)) => Some(name.clone()),
        _ => None,
    };
    let mut may: Option<Vec<&str>> = given.as_deref().map(|name| vec![name]);
    let mut problem = |why: String, may: Vec<String>| {
        said.problems.push(Problem {
            field: name.to_string(),
            what: Outcome::Unclear,
            why,
            may,
        });
    };
    let mut before = given.as_ref().map(|text| (name.to_string(), text.clone()));
    for (amount, text, names) in signs {
        let both: Vec<&str> = match &may {
            Some(known) => (names.iter().copied())
                .filter(|name| known.contains(name))
                .collect(),
            None => names.clone(),
        };
        if both.is_empty() {
            let (first, says) = before.unwrap_or_default();
            problem(
                format!(
                    "The currencies do not fit: “{first}” is {}, and “{amount}” is {}.",
                    values::quoted(&says),
                    values::quoted(text)
                ),
                Vec::new(),
            );
            said.values[at] = None;
            return;
        }
        may = Some(both);
        before.get_or_insert_with(|| (amount.clone(), text.clone()));
    }
    match may.as_deref() {
        Some([one]) => said.values[at] = Some(Value::Currency((*one).to_string())),
        Some(several) => {
            let text = signs.first().map_or("", |(_, text, _)| text);
            let unclear = values::several_currencies(text, several);
            problem(unclear.why, unclear.may);
        }
        None => {}
    }
}

fn outside_limits(field: &RecordField, value: &Value, today: NaiveDate) -> Option<String> {
    let of = |text: &Option<String>| limit(field.kind, typed(text.as_ref())?, today);
    let (min, max) = (of(&field.min), of(&field.max));
    let how = match (value, &min, &max) {
        (Value::Whole(number) | Value::Amount(number), Some(Limit::Number(min)), _)
            if number < min =>
        {
            format!("less than {min}")
        }
        (Value::Whole(number) | Value::Amount(number), _, Some(Limit::Number(max)))
            if number > max =>
        {
            format!("more than {max}")
        }
        (Value::Date(day), Some(Limit::Day(min)), _) if day < min => format!("before {min}"),
        (Value::Date(day), _, Some(Limit::Day(max))) if day > max => format!("after {max}"),
        _ => return None,
    };
    let name = field.name.trim();
    Some(format!(
        "“{name}” is {value}. That is {how}, the limit that you set."
    ))
}

// -- Beside the table --------------------------------------------------------------

/// An entry beside the table and beside the entries before it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Judged {
    pub outcome: Outcome,
    pub values: Vec<Option<Value>>,
    pub problems: Vec<Problem>,
    /// The rows of the table that have this record.
    pub rows: Vec<usize>,
    /// An entry before it that is about to be added and has this record.
    pub twin: Option<usize>,
    pub differences: Vec<Difference>,
    /// The same for every entry about the same record. Empty: a part of the
    /// key is missing.
    pub key: String,
}

/// What people call a record: the values that tell it from others.
pub fn title_of(work: &RecordWork, values: &[Option<Value>]) -> String {
    let parts: Vec<String> = (work.fields.iter().zip(values))
        .filter(|(field, _)| field.key)
        .filter_map(|(_, value)| value.as_ref().map(ToString::to_string))
        .collect();
    parts.join(" · ")
}

/// What an entry had for a field as it came. For one that cannot be read.
pub(crate) fn came(entry: &Entry, field: &str) -> Option<String> {
    let key = column_key(field);
    let mut found = entry.iter().filter(|part| column_key(&part.name) == key);
    let part = found.find(|part| !part.text.trim().is_empty())?;
    Some(part.text.clone())
}

/// Whether an amount names its currency and no field of the table takes it.
pub(crate) fn loses_currency(work: &RecordWork, entries: &[Entry]) -> bool {
    let has = |kind: FieldType| work.fields.iter().filter(move |field| field.kind == kind);
    let names = |text: &str| {
        let money = values::amount(text, work.style()).ok().flatten();
        money.is_some_and(|money| !money.currencies.is_empty())
    };
    has(FieldType::Currency).next().is_none()
        && has(FieldType::Amount).any(|field| {
            (entries.iter()).any(|entry| came(entry, &field.name).is_some_and(|text| names(&text)))
        })
}

/// Why an entry was not added, for a later step.
pub(crate) fn why_it_waits(one: &Judged) -> String {
    if !one.problems.is_empty() {
        let whys: Vec<&str> = one.problems.iter().map(|one| one.why.as_str()).collect();
        return whys.join(" ");
    }
    match one.outcome {
        Outcome::Revised => {
            let names: Vec<String> = (one.differences.iter())
                .map(|one| format!("“{}”", one.field))
                .collect();
            format!(
                "The table has this record already, with something else in {}.",
                names.join(", ")
            )
        }
        Outcome::Duplicate => "Another entry that waits says the same.".into(),
        _ => "It waits for your yes.".into(),
    }
}

/// The table of a step at one moment, with the place of each field.
pub(crate) struct Sheet<'a> {
    pub table: Table,
    work: &'a RecordWork,
    /// The column of each field.
    columns: Vec<usize>,
    /// How each of these columns writes its values.
    styles: Vec<Style>,
    /// The field with the VAT number of a supplier. Its spaces, signs and country
    /// letters make no difference, also when it is a key.
    vat: Option<usize>,
    /// The key that says who the supplier is: its VAT number, or its name when the
    /// VAT number stands beside it.
    supplier: Option<usize>,
    /// By what tells them apart besides the supplier.
    by_rest: HashMap<String, Vec<(usize, Who)>>,
    /// Rows with a key that can mean several things.
    unsure: Vec<(usize, Who)>,
}

/// A VAT number without its spaces and signs, or nothing.
pub(crate) fn plain_vat(text: &str) -> String {
    let vat = crate::einvoice::model::plain_account(text);
    if vat.contains(|c: char| c.is_ascii_digit()) {
        vat
    } else {
        String::new()
    }
}

/// `BE0777712346` is also written without its country.
fn is_same_vat(a: &str, b: &str) -> bool {
    let short = |vat: &str| {
        let (country, number) = vat.split_at_checked(2)?;
        (country.bytes().all(|one| one.is_ascii_uppercase())).then(|| number.to_string())
    };
    let is_same = match (short(a), short(b)) {
        (Some(a), None) => a == b,
        (None, Some(b)) => a == b,
        _ => a == b,
    };
    is_same && !a.is_empty()
}

/// What tells one record from another.
#[derive(Debug, Clone, Default)]
struct Who {
    /// All of it as one text.
    key: String,
    /// The keys without the supplier.
    rest: String,
    /// The key that says who the supplier is.
    supplier: String,
    vat: String,
}

/// Where a new record stands, its values, and what tells it from others.
type Written = (usize, Vec<Option<Value>>, Who);

impl Who {
    /// Two companies can have the same name and send the same number, so their VAT
    /// numbers decide when both are known. A row without one is found by the name.
    fn is_same(&self, other: &Self) -> bool {
        self.rest == other.rest && self.is_same_supplier(other)
    }

    fn is_same_supplier(&self, other: &Self) -> bool {
        if self.vat.is_empty() || other.vat.is_empty() {
            self.supplier == other.supplier
        } else {
            self.has_vat_of(other)
        }
    }

    fn has_vat_of(&self, other: &Self) -> bool {
        is_same_vat(&self.vat, &other.vat)
    }

    /// Those that are the same record. One with the same VAT number goes before one
    /// that only has the name.
    fn among<'w, T>(&self, all: impl Iterator<Item = (T, &'w Self)>) -> Vec<T> {
        let same: Vec<(T, bool)> = (all.filter(|(_, who)| self.is_same(who)))
            .map(|(one, who)| (one, self.has_vat_of(who)))
            .collect();
        let is_sure = same.iter().any(|(_, has_vat)| *has_vat);
        (same.into_iter())
            .filter(|(_, has_vat)| *has_vat || !is_sure)
            .map(|(one, _)| one)
            .collect()
    }
}

const BETWEEN: &str = "\u{1f}";

/// An entry with what a person did about it so far.
#[derive(Debug, Clone, Copy)]
pub(crate) struct Case<'e> {
    pub entry: &'e Entry,
    pub typed: &'e Typed,
    /// The person takes it as it is, also when it is unusual or changes a row.
    /// It counts as written for those after it.
    pub accepted: bool,
}

/// A value among the others that tell records apart. The table can hold it with
/// the sign that keeps a spreadsheet from working it out.
fn key_part(value: &Value) -> String {
    match value {
        Value::Text(text) => values::alike(&no_formula(text.clone())),
        value => value.key(),
    }
}

impl RecordWork {
    /// Why this table cannot take the records, before anything is written.
    pub(crate) fn misfit(&self, path: &Path) -> Option<String> {
        let names = self.names();
        let table = Table::read(path, &names);
        let columns = table.and_then(|table| {
            table.columns_of(&names, &crate::record_table::name_of(path))?;
            Ok(())
        });
        let problem = columns.err()?;
        Some(
            problem
                .trim_end_matches(" Nothing was written.")
                .to_string(),
        )
    }
}

impl<'a> Sheet<'a> {
    pub fn open(path: &Path, work: &'a RecordWork) -> Result<Self, String> {
        Self::of(Table::read(path, &work.names())?, path, work)
    }

    pub fn of(table: Table, path: &Path, work: &'a RecordWork) -> Result<Self, String> {
        let names = work.names();
        let columns = table.columns_of(&names, &crate::record_table::name_of(path))?;
        let styles = (work.fields.iter().zip(&columns))
            .map(|(field, column)| {
                let cells = (0..table.len()).map(|row| table.cell(row, *column));
                style_of(field.kind, cells)
            })
            .collect();
        let column = |is_key: bool, what: OfSupplier| {
            (work.fields.iter()).position(|field| field.key == is_key && field.says(what))
        };
        let vat_key = column(true, OfSupplier::Vat);
        let vat = vat_key.or_else(|| column(false, OfSupplier::Vat));
        let name = || column(true, OfSupplier::Name).filter(|_| vat.is_some());
        let supplier = vat_key.or_else(name);
        let mut sheet = Self {
            table,
            work,
            columns,
            styles,
            vat,
            supplier,
            by_rest: HashMap::new(),
            unsure: Vec::new(),
        };
        for row in 0..sheet.table.len() {
            let mut unsure = false;
            let who = sheet.who(|at| {
                let kind = work.fields[at].kind.kind();
                values::read(kind, sheet.cell(row, at), sheet.styles[at]).unwrap_or_else(|_| {
                    unsure = true;
                    None
                })
            });
            if unsure {
                sheet.unsure.push((row, who));
            } else {
                let rows = sheet.by_rest.entry(who.rest.clone()).or_default();
                rows.push((row, who));
            }
        }
        Ok(sheet)
    }

    /// What tells a record with these values from another.
    fn who(&self, mut value: impl FnMut(usize) -> Option<Value>) -> Who {
        let mut who = Who::default();
        let mut key = Vec::new();
        let mut rest = Vec::new();
        if let Some(vat) = self.vat.filter(|_| self.supplier.is_some()) {
            who.vat = value(vat).map_or_else(String::new, |vat| plain_vat(&vat.to_string()));
        }
        for at in self.keys() {
            let part = if self.vat == Some(at) && !who.vat.is_empty() {
                who.vat.clone()
            } else {
                value(at).as_ref().map_or_else(String::new, key_part)
            };
            if self.supplier == Some(at) {
                who.supplier.clone_from(&part);
            } else {
                rest.push(part.clone());
            }
            key.push(part);
        }
        if self.vat != self.supplier && !who.vat.is_empty() {
            key.push(who.vat.clone());
        }
        who.key = key.join(BETWEEN);
        who.rest = rest.join(BETWEEN);
        who
    }

    fn keys(&self) -> Vec<usize> {
        (0..self.work.fields.len())
            .filter(|at| self.work.fields[*at].key)
            .collect()
    }

    fn cell(&self, row: usize, field: usize) -> &str {
        self.table.cell(row, self.columns[field])
    }

    /// A value as this table writes it.
    fn written(&self, field: usize, value: &Value) -> String {
        match value {
            Value::Amount(number) if self.styles[field].decimals == Decimals::Comma => {
                number.with_comma()
            }
            value => value.to_string(),
        }
    }

    /// Whether a cell says the same as a value. An unclear cell says it when it
    /// can mean it: nothing is added a second time because of that.
    fn says(&self, row: usize, field: usize, value: &Value, unsure: bool) -> bool {
        let cell = self.cell(row, field);
        let written = self.written(field, value);
        let same = values::alike(cell);
        if same == values::alike(&written) || same == values::alike(&no_formula(written)) {
            return true;
        }
        if self.vat == Some(field) && is_same_vat(&plain_vat(cell), &plain_vat(&value.to_string()))
        {
            return true;
        }
        match values::read(
            self.work.fields[field].kind.kind(),
            cell,
            self.styles[field],
        ) {
            Ok(found) => found.is_some_and(|found| found.same(value)),
            Err(unclear) => unsure && unclear.may.iter().any(|one| *one == value.to_string()),
        }
    }

    /// What is different between an entry and one before it.
    fn beside(&self, old: &[Option<Value>], new: &[Option<Value>]) -> Vec<Difference> {
        let plain = |value: &Value| plain_vat(&value.to_string());
        (self.work.fields.iter().zip(old.iter().zip(new)).enumerate())
            .filter(|(_, (field, _))| field.kind != FieldType::Source)
            .filter_map(|(at, (field, (old, new)))| {
                let new = new.as_ref()?;
                let same = old.as_ref().is_some_and(|old| {
                    old.same(new) || (self.vat == Some(at) && is_same_vat(&plain(old), &plain(new)))
                });
                (!same).then(|| Difference {
                    field: field.name.trim().to_string(),
                    old: old.as_ref().map_or_else(String::new, ToString::to_string),
                    new: new.to_string(),
                })
            })
            .collect()
    }

    /// What people call this record.
    pub fn title(&self, values: &[Option<Value>]) -> String {
        title_of(self.work, values)
    }

    /// Whether the table has the record with this key.
    pub fn has(&self, key: &str) -> bool {
        let mut all = self.by_rest.values().flatten();
        all.any(|(_, who)| who.key == key)
    }

    /// The rows with these values in the fields that tell records apart.
    fn rows_of(&self, who: &Who, values: &[Option<Value>]) -> Vec<usize> {
        let rows = self.by_rest.get(&who.rest).into_iter().flatten();
        let mut rows = who.among(rows.map(|(row, other)| (*row, other)));
        let unsure = self.unsure.iter().filter(|(row, other)| {
            self.keys().iter().all(|at| {
                if self.supplier == Some(*at) {
                    return who.is_same_supplier(other);
                }
                let value = values[*at].as_ref();
                value.is_some_and(|value| self.says(*row, *at, value, true))
            })
        });
        rows.extend(unsure.map(|(row, _)| *row));
        rows.sort_unstable();
        rows
    }

    /// What is different in a row. A value that the entry does not have takes
    /// nothing away.
    fn differences(&self, row: usize, values: &[Option<Value>]) -> Vec<Difference> {
        (self.work.fields.iter().zip(values).enumerate())
            .filter(|(_, (field, _))| field.kind != FieldType::Source)
            .filter_map(|(at, (field, value))| {
                let value = value.as_ref()?;
                (!self.says(row, at, value, false)).then(|| Difference {
                    field: field.name.trim().to_string(),
                    old: self.cell(row, at).trim().to_string(),
                    new: self.written(at, value),
                })
            })
            .collect()
    }

    /// Judge entries one after another. One that is ready counts as added for
    /// those after it.
    pub fn judge(&self, cases: &[Case<'_>], today: NaiveDate) -> Vec<Judged> {
        // Where each new record stands, and its values.
        let mut written: HashMap<String, Vec<Written>> = HashMap::new();
        let mut all: Vec<Judged> = Vec::with_capacity(cases.len());
        for case in cases {
            let Said { values, problems } = read_entry(self.work, case.entry, case.typed, today);
            let keys = self.keys();
            let whole = keys.iter().all(|at| values[*at].is_some());
            let who = if whole {
                self.who(|at| values[at].clone())
            } else {
                Who::default()
            };
            let rows = if whole {
                self.rows_of(&who, &values)
            } else {
                Vec::new()
            };
            let before = written.get(&who.rest).filter(|_| whole);
            let before = before.into_iter().flatten();
            let twin = who.among(before.map(|one| (one, &one.2))).pop();
            let mut differences = Vec::new();
            if let Some((_, old, _)) = twin {
                differences = self.beside(old, &values);
            } else if !rows.is_empty() {
                let mut found = rows.iter().map(|row| self.differences(*row, &values));
                let last = found.next_back().unwrap_or_default();
                differences = found.find(Vec::is_empty).unwrap_or(last);
            }
            let is_there = twin.is_some() || !rows.is_empty();
            let has = |what: Outcome| problems.iter().any(|problem| problem.what == what);
            let outcome = if has(Outcome::Unclear) {
                Outcome::Unclear
            } else if has(Outcome::Incomplete) {
                Outcome::Incomplete
            } else if is_there && differences.is_empty() {
                Outcome::Duplicate
            } else if is_there {
                Outcome::Revised
            } else if has(Outcome::Unusual) {
                Outcome::Unusual
            } else {
                Outcome::Ready
            };
            let twin = twin.map(|(at, ..)| *at);
            let counts = outcome == Outcome::Ready
                || (case.accepted && matches!(outcome, Outcome::Unusual | Outcome::Revised));
            if counts {
                let mut stands = values.clone();
                // A changed row keeps what the entry does not say.
                if let Some(row) = rows.last().filter(|_| outcome == Outcome::Revised) {
                    for (at, value) in stands.iter_mut().enumerate().filter(|(_, v)| v.is_none()) {
                        let kind = self.work.fields[at].kind.kind();
                        let cell = values::read(kind, self.cell(*row, at), self.styles[at]);
                        *value = cell.unwrap_or_default();
                    }
                }
                // It knows what the row knows.
                let now = self.who(|at| stands[at].clone());
                let same = written.entry(now.rest.clone()).or_default();
                same.retain(|(at, ..)| Some(*at) != twin);
                same.push((all.len(), stands, now));
            }
            all.push(Judged {
                outcome,
                values,
                problems,
                rows,
                twin,
                differences,
                key: who.key,
            });
        }
        all
    }

    /// The line that adds these values to the table.
    pub fn new_line(&self, values: &[Option<Value>]) -> String {
        let mut cells = vec![String::new(); self.table.columns.len()];
        for (at, value) in values.iter().enumerate() {
            if let Some(value) = value {
                cells[self.columns[at]] = self.written(at, value);
            }
        }
        self.table.line(&cells)
    }

    /// The values of an entry as this table writes them, with their names. One
    /// that cannot be read stands there as it came.
    pub fn in_words(&self, entry: &Entry, values: &[Option<Value>]) -> String {
        let parts: Vec<String> = (self.work.fields.iter().zip(values).enumerate())
            .filter_map(|(at, (field, value))| {
                let written = value.as_ref().map(|value| self.written(at, value));
                let text = written.or_else(|| came(entry, &field.name))?;
                Some(format!("{}: {text}", field.name.trim()))
            })
            .collect();
        parts.join(" · ")
    }

    /// A row of the table with the values of an entry that are different.
    pub fn changed_line(&self, row: usize, values: &[Option<Value>]) -> String {
        let cells: Vec<(usize, String)> = (values.iter().enumerate())
            .filter_map(|(at, value)| {
                let value = value.as_ref()?;
                (!self.says(row, at, value, false))
                    .then(|| (self.columns[at], self.written(at, value)))
            })
            .collect();
        self.table.changed_line(row, &cells)
    }
}

/// How the cells of a column write their values, when all of them agree.
fn style_of<'c>(kind: FieldType, cells: impl Iterator<Item = &'c str>) -> Style {
    let mut style = Style::default();
    let (mut mixed_numbers, mut mixed_dates) = (false, false);
    if !kind.has_limits() {
        return style;
    }
    for cell in cells {
        if kind == FieldType::Date {
            let order = values::day_order_of(cell);
            if order != DayOrder::Unknown {
                mixed_dates |= style.dates != DayOrder::Unknown && style.dates != order;
                style.dates = order;
            }
        } else {
            let sign = values::decimals_of(cell);
            if sign != Decimals::Unknown {
                mixed_numbers |= style.decimals != Decimals::Unknown && style.decimals != sign;
                style.decimals = sign;
            }
        }
    }
    if mixed_numbers || mixed_dates {
        return Style::default();
    }
    style
}

// -- What came out -----------------------------------------------------------------

/// What became of the entries of a step.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Counts {
    pub added: usize,
    pub already_there: usize,
    pub to_review: usize,
    /// The person decided about the very same entry before.
    #[serde(default)]
    pub decided_before: usize,
}

impl Counts {
    /// One sentence for a person. Mirrors `countsText`.
    pub fn sentence(&self) -> String {
        let mut parts = Vec::new();
        if self.added > 0 {
            parts.push(format!("{} added", self.added));
        }
        match self.already_there {
            0 => {}
            1 => parts.push("1 was already there".into()),
            many => parts.push(format!("{many} were already there")),
        }
        match self.to_review {
            0 => {}
            1 => parts.push("1 needs a look".into()),
            many => parts.push(format!("{many} need a look")),
        }
        match self.decided_before {
            0 => {}
            many => parts.push(format!("{many} left out as you decided before")),
        }
        if parts.is_empty() {
            return "There were no entries, so nothing was added.".into();
        }
        format!("{}.", parts.join(", "))
    }

    /// Below the title of the notice, which says how many need a look. Mirrors
    /// `noticeText`.
    pub fn notice(&self) -> String {
        let others = Self {
            to_review: 0,
            ..*self
        };
        if others == Self::default() {
            return "Decide in the Inbox what becomes of them.".into();
        }
        format!("{} Decide in the Inbox about the rest.", others.sentence())
    }
}

#[cfg(test)]
#[path = "records_tests.rs"]
mod tests;
