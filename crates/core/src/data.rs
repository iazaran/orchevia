//! The **Change data** step (v1.2.0): take a list or a table from an earlier
//! step and pick, filter, sort, count or rewrite it. No script and no AI.
//!
//! Everything here is plain data in, plain data out. The engine renders the
//! run's variables and keeps what "only new items" has seen (`db.rs`).
//! `src/lib/data-change.ts` is the TypeScript twin behind the live preview;
//! `src/test/data-change.json` pins both.

use crate::answer_language::forms;
use crate::language::Language;
use crate::rows::MAX_DECIMALS;
use crate::values::Money;
use serde::de::{MapAccess, SeqAccess, Visitor};
use serde::ser::{SerializeMap, SerializeSeq};
use serde::{Deserialize, Deserializer, Serialize, Serializer};
use std::cmp::Ordering;
use std::collections::{HashMap, HashSet};
use std::fmt;

/// More changes than this belong in two steps.
pub const MAX_CHANGES: usize = 20;
const MAX_ITEMS: usize = 100_000;
/// What a step keeps of its result, in characters. Checked while the text is
/// written: a few long templates or many columns could fill the memory.
pub const MAX_RESULT: usize = 200_000;
/// Why a recovery cannot go on with a list of new items.
pub const HANDLED_SINCE: &str = "Another run handled some of these items since, or they are too old. Start the workflow again to get those that are left.";
const TOO_LONG: &str = "The result is too long for a step. Keep fewer items or fields, for example with 'Keep the first few'.";

/// What a Change data step does.
#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct DataChange {
    /// Where the data comes from (a `{{…}}` template).
    pub source: String,
    #[serde(skip_serializing_if = "ReadAs::is_auto")]
    pub read: ReadAs,
    pub changes: Vec<DataOp>,
    #[serde(skip_serializing_if = "WriteAs::is_auto")]
    pub write: WriteAs,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ReadAs {
    /// JSON when it looks like JSON, else one item for each line.
    #[default]
    Auto,
    Json,
    Csv,
    Lines,
    /// The whole text as it is.
    Text,
}

impl ReadAs {
    pub(crate) fn is_auto(&self) -> bool {
        *self == Self::Auto
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum WriteAs {
    /// Text and plain lines stay as they are; everything else becomes JSON.
    #[default]
    Auto,
    Csv,
    /// A Markdown table, for messages, reports and AI steps.
    Table,
    Lines,
}

impl WriteAs {
    fn is_auto(&self) -> bool {
        *self == Self::Auto
    }
}

/// One change, applied to the result of the one before it.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", tag = "op")]
pub enum DataOp {
    /// Go on with one part of the data: `items` or `data.results[0].name`.
    Take {
        path: String,
    },
    /// Keep the items that fit.
    Keep {
        #[serde(default)]
        field: String,
        test: DataTest,
        /// A `{{…}}` template.
        #[serde(default, skip_serializing_if = "String::is_empty")]
        value: String,
        /// `is` and `isNot` compare the texts, so 007 is not 7.
        #[serde(default, skip_serializing_if = "std::ops::Not::not")]
        exact: bool,
    },
    /// Keep only these fields, in this order, under new names if given.
    Fields {
        fields: Vec<FieldPick>,
    },
    Sort {
        #[serde(default)]
        field: String,
        #[serde(default, skip_serializing_if = "std::ops::Not::not")]
        descending: bool,
    },
    First {
        count: u32,
    },
    /// The first of all items with the same value.
    Unique {
        #[serde(default)]
        field: String,
    },
    /// Items that no earlier run of this step has let through.
    New {
        #[serde(default)]
        field: String,
    },
    /// One number, or one for each value of `by`.
    Total {
        what: Total,
        #[serde(default)]
        field: String,
        #[serde(default, skip_serializing_if = "String::is_empty")]
        by: String,
        /// Only for a sum: exact, and written with this many decimals.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        places: Option<u32>,
    },
    /// A new field with the days until a date, or since it (`rows.rs`).
    Days {
        field: String,
        to: String,
        #[serde(default, skip_serializing_if = "std::ops::Not::not")]
        since: bool,
    },
    /// A new field with a number out of two others.
    Calc {
        to: String,
        left: String,
        how: crate::rows::How,
        right: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        places: Option<u32>,
    },
    /// Find for each item the entry of another list that belongs to it.
    Match(crate::rows::Match),
    /// Pick values out of a text, or out of the text of each item
    /// (`pick.rs`).
    Pick(crate::pick::Picks),
    /// Write each item with a text such as `- {{item.title}}`, one per line.
    Text {
        template: String,
        /// What to write when there is no item.
        #[serde(default, skip_serializing_if = "String::is_empty")]
        empty: String,
        /// Fields with a date or a number that the text shows as people write
        /// them in the language of the results (`answer_language/forms.rs`).
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        local: Vec<String>,
    },
    /// Compare the facts and promises in a text with sources. The result is
    /// `PASS` or `FAIL` (`fact_check.rs`).
    Check(crate::fact_check::FactCheck),
}

impl DataOp {
    /// It only chooses items, or their order.
    fn keeps_fields(&self) -> bool {
        matches!(
            self,
            Self::Keep { .. }
                | Self::Sort { .. }
                | Self::First { .. }
                | Self::Unique { .. }
                | Self::New { .. }
        )
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct FieldPick {
    pub from: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub to: String,
}

impl FieldPick {
    /// The name that it has afterwards.
    pub(crate) fn name(&self) -> &str {
        match self.to.trim() {
            "" => self.from.trim(),
            name => name,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum DataTest {
    Is,
    IsNot,
    Contains,
    NotContains,
    Greater,
    Less,
    AtLeast,
    AtMost,
    Empty,
    NotEmpty,
}

impl DataTest {
    /// Whether it compares with a value.
    pub fn needs_value(self) -> bool {
        !matches!(self, Self::Empty | Self::NotEmpty)
    }

    fn compares_size(self) -> bool {
        matches!(
            self,
            Self::Greater | Self::Less | Self::AtLeast | Self::AtMost
        )
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Total {
    Count,
    Sum,
    Average,
    Smallest,
    Largest,
}

impl Total {
    fn name(self) -> &'static str {
        match self {
            Self::Count => "count",
            Self::Sum => "sum",
            Self::Average => "average",
            Self::Smallest => "smallest",
            Self::Largest => "largest",
        }
    }
}

// -- Values --------------------------------------------------------------------

/// JSON that keeps the order of its fields: columns stay where they were.
#[derive(Debug, Clone, PartialEq)]
pub enum Value {
    Null,
    Bool(bool),
    Number(serde_json::Number),
    Text(String),
    List(Vec<Value>),
    Record(Vec<(String, Value)>),
}

impl<'de> Deserialize<'de> for Value {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        struct Read;
        impl<'de> Visitor<'de> for Read {
            type Value = Value;
            fn expecting(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
                f.write_str("JSON")
            }
            fn visit_unit<E>(self) -> Result<Value, E> {
                Ok(Value::Null)
            }
            fn visit_bool<E>(self, v: bool) -> Result<Value, E> {
                Ok(Value::Bool(v))
            }
            fn visit_i64<E>(self, v: i64) -> Result<Value, E> {
                Ok(Value::Number(v.into()))
            }
            fn visit_u64<E>(self, v: u64) -> Result<Value, E> {
                Ok(Value::Number(v.into()))
            }
            fn visit_f64<E>(self, v: f64) -> Result<Value, E> {
                Ok(number(v))
            }
            fn visit_str<E>(self, v: &str) -> Result<Value, E> {
                Ok(Value::Text(v.to_string()))
            }
            fn visit_string<E>(self, v: String) -> Result<Value, E> {
                Ok(Value::Text(v))
            }
            fn visit_seq<A: SeqAccess<'de>>(self, mut seq: A) -> Result<Value, A::Error> {
                let mut list = Vec::new();
                while let Some(item) = seq.next_element()? {
                    list.push(item);
                }
                Ok(Value::List(list))
            }
            fn visit_map<A: MapAccess<'de>>(self, mut map: A) -> Result<Value, A::Error> {
                let mut fields: Vec<(String, Value)> = Vec::new();
                let mut places: HashMap<String, usize> = HashMap::new();
                while let Some((key, value)) = map.next_entry::<String, Value>()? {
                    // Like every JSON reader: the last of two equal names wins.
                    match places.get(&key).and_then(|at| fields.get_mut(*at)) {
                        Some(field) => field.1 = value,
                        None => {
                            places.insert(key.clone(), fields.len());
                            fields.push((key, value));
                        }
                    }
                }
                Ok(Value::Record(fields))
            }
        }
        deserializer.deserialize_any(Read)
    }
}

impl Serialize for Value {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        match self {
            Self::Null => serializer.serialize_unit(),
            Self::Bool(v) => serializer.serialize_bool(*v),
            Self::Number(v) => v.serialize(serializer),
            Self::Text(v) => serializer.serialize_str(v),
            Self::List(items) => {
                let mut list = serializer.serialize_seq(Some(items.len()))?;
                for item in items {
                    list.serialize_element(item)?;
                }
                list.end()
            }
            Self::Record(fields) => {
                let mut map = serializer.serialize_map(Some(fields.len()))?;
                for (key, value) in fields {
                    map.serialize_entry(key, value)?;
                }
                map.end()
            }
        }
    }
}

/// A whole number has no `.0`, as in the preview.
fn number(value: f64) -> Value {
    const SAFE: f64 = 9_007_199_254_740_992.0;
    if value.fract() == 0.0 && value.abs() < SAFE {
        return Value::Number((value as i64).into());
    }
    serde_json::Number::from_f64(value).map_or(Value::Null, Value::Number)
}

/// Sums of prices end in …0000001 without this.
fn tidy(value: f64) -> f64 {
    let scaled = value * 1e10;
    if scaled.abs() < 9e15 {
        scaled.round() / 1e10
    } else {
        value
    }
}

impl Value {
    /// As a person reads it: text without quotes, nothing for an empty value.
    pub fn text(&self) -> String {
        match self {
            Self::Null => String::new(),
            Self::Bool(v) => v.to_string(),
            Self::Number(v) => v.to_string(),
            Self::Text(v) => v.clone(),
            _ => serde_json::to_string(self).unwrap_or_default(),
        }
    }

    fn is_empty(&self) -> bool {
        match self {
            Self::Null => true,
            Self::Text(v) => v.trim().is_empty(),
            Self::List(v) => v.is_empty(),
            Self::Record(v) => v.is_empty(),
            _ => false,
        }
    }

    /// Numbers are often text: a CSV table and many services write them so.
    fn as_number(&self) -> Option<f64> {
        match self {
            Self::Number(v) => v.as_f64(),
            Self::Text(v) => text_number(v),
            _ => None,
        }
    }

    fn field(&self, name: &str) -> Option<&Value> {
        match self {
            Self::Record(fields) => fields.iter().find(|(key, _)| key == name).map(|(_, v)| v),
            _ => None,
        }
    }
}

/// Plain decimal numbers only, so an id such as `1e5` or `0x10` stays text.
fn text_number(text: &str) -> Option<f64> {
    let text = text.trim();
    let digits = text.strip_prefix('-').unwrap_or(text);
    let (whole, part) = digits.split_once('.').unwrap_or((digits, "0"));
    let plain = |part: &str| !part.is_empty() && part.bytes().all(|b| b.is_ascii_digit());
    (plain(whole) && plain(part))
        .then(|| text.parse::<f64>().ok())
        .flatten()
}

/// The parts of `data.items[0].name`.
/// `["Invoice no."]`: one name as it is, for one that has signs of a path.
fn whole_name(path: &str) -> Option<String> {
    let name = path.trim().strip_prefix('[')?.strip_suffix(']')?;
    serde_json::from_str(name).ok()
}

fn path_parts(path: &str) -> Result<Vec<String>, String> {
    let bad = || {
        format!(
            "'{path}' is not a path. Write field names with dots, such as 'data.items[0].name'."
        )
    };
    if let Some(name) = whole_name(path) {
        return Ok(vec![name]);
    }
    let mut parts = Vec::new();
    for piece in path.trim().split('.') {
        let mut rest = piece;
        let name_end = rest.find('[').unwrap_or(rest.len());
        let name = rest.get(..name_end).unwrap_or("").trim();
        if name.is_empty() && name_end == rest.len() {
            return Err(bad());
        }
        if !name.is_empty() {
            parts.push(name.to_string());
        }
        rest = rest.get(name_end..).unwrap_or("");
        while !rest.is_empty() {
            let end = rest.find(']').ok_or_else(bad)?;
            let index = rest.get(1..end).unwrap_or("");
            if index.is_empty() || !index.bytes().all(|b| b.is_ascii_digit()) {
                return Err(bad());
            }
            parts.push(index.to_string());
            rest = rest.get(end + 1..).unwrap_or("");
            if !rest.is_empty() && !rest.starts_with('[') {
                return Err(bad());
            }
        }
    }
    Ok(parts)
}

/// A field of an item. An empty path is the item itself, and a name that has
/// dots of its own (a column `unit.price`) is found as it is.
pub fn look_up<'a>(value: &'a Value, path: &str) -> Result<Option<&'a Value>, String> {
    let path = path.trim();
    if path.is_empty() {
        return Ok(Some(value));
    }
    if let Some(found) = value.field(path) {
        return Ok(Some(found));
    }
    let mut at = value;
    for part in path_parts(path)? {
        let next = match at {
            Value::List(items) => part.parse::<usize>().ok().and_then(|i| items.get(i)),
            _ => at.field(&part),
        };
        match next {
            Some(value) => at = value,
            None => return Ok(None),
        }
    }
    Ok(Some(at))
}

const MAX_FIELDS: usize = 100;
const MAX_FIELD_TEXT: usize = 65_536;

/// The single values of a result that is one JSON object, by their paths, for
/// `{{node.step.output.path}}`. The first of two equal names counts. Mirrored
/// by `resultFields`.
pub(crate) fn fields_of(text: &str) -> Vec<(String, String)> {
    let text = text.trim();
    let text = match text.strip_prefix("```") {
        Some(_) => fenced(text).unwrap_or_default().trim(),
        None => text,
    };
    if !text.starts_with('{') || text.chars().count() > MAX_FIELD_TEXT {
        return Vec::new();
    }
    let mut found: Vec<(String, String)> = Vec::new();
    if let Ok(Value::Record(fields)) = serde_json::from_str(text) {
        add_fields("", &fields, 1, &mut found);
    }
    found
}

fn add_fields(
    above: &str,
    fields: &[(String, Value)],
    depth: u8,
    found: &mut Vec<(String, String)>,
) {
    for (name, value) in fields {
        let name = name.trim();
        let name = match above {
            "" => name.to_string(),
            above => format!("{above}.{name}"),
        };
        let usable = !name.is_empty()
            && !name.contains(['{', '}', '\n', '\r'])
            && !found.iter().any(|(known, _)| *known == name);
        if !usable || found.len() >= MAX_FIELDS {
            continue;
        }
        found.push((name.clone(), value.text()));
        if let (Value::Record(inner), true) = (value, depth < 3) {
            add_fields(&name, inner, depth + 1, found);
        }
    }
}

/// Why a path cannot be used. An empty one is fine.
pub fn path_problem(path: &str) -> Option<String> {
    (!path.trim().is_empty())
        .then(|| path_parts(path).err())
        .flatten()
}

// -- Reading and writing ---------------------------------------------------------

/// The text inside the first ``` fence. AI steps often write JSON that way.
pub(crate) fn fenced(text: &str) -> Option<&str> {
    let start = text.find("```")? + 3;
    let body = text.get(start..)?;
    let body = body.get(body.find('\n')? + 1..)?;
    body.get(..body.find("```")?)
}

/// The text begins with JSON whose end is missing: it is not whole itself, or
/// the ``` fence around it never closes.
fn is_half_json(text: &str) -> bool {
    let inside = text
        .split_once("```")
        .and_then(|(_, rest)| rest.split_once('\n'))
        .map(|(_, body)| body.trim_start())
        .filter(|body| !body.contains("```"));
    [Some(text), inside]
        .into_iter()
        .flatten()
        .any(|text| text.starts_with(['{', '[']))
}

/// The data, and whether it was plain text with one item for each line.
/// `is_shown`: its rows are only written for people.
fn read(text: &str, how: ReadAs, is_shown: bool) -> Result<(Value, bool), String> {
    if how == ReadAs::Csv && !is_shown {
        is_whole(text)?;
    }
    let text = text.trim_start_matches('\u{feff}').trim();
    match how {
        ReadAs::Csv => Ok((read_csv(text), false)),
        ReadAs::Lines => Ok((read_lines(text), true)),
        ReadAs::Text => Ok((Value::Text(text.to_string()), false)),
        ReadAs::Json | ReadAs::Auto => {
            if let Ok(value) = serde_json::from_str::<Value>(text) {
                return Ok((value, false));
            }
            if let Some(value) = fenced(text).and_then(|t| serde_json::from_str(t.trim()).ok()) {
                return Ok((value, false));
            }
            if how == ReadAs::Json || is_half_json(text) {
                return Err(
                    "The data is not complete JSON. It may have been cut off: ask the step before for fewer items."
                        .into(),
                );
            }
            Ok((read_lines(text), true))
        }
    }
}

fn read_lines(text: &str) -> Value {
    Value::List(
        text.lines()
            .map(str::trim)
            .filter(|line| !line.is_empty())
            .map(|line| Value::Text(line.to_string()))
            .collect(),
    )
}

/// The sign between the cells of the first line. Commas, semicolons and tabs
/// all work: spreadsheets in many countries write semicolons.
pub(crate) fn cell_sign(text: &str) -> char {
    let bare = first_line(text);
    let count = |c: char| bare.matches(c).count();
    let mut split = ',';
    for other in [';', '\t'] {
        if count(other) > count(split) {
            split = other;
        }
    }
    split
}

/// The first line without what is in quotes: a name there may hold any sign.
fn first_line(text: &str) -> String {
    let mut inside = false;
    let head: String = text
        .chars()
        .take_while(|c| {
            inside ^= *c == '"';
            inside || *c != '\n'
        })
        .collect();
    head.split('"').step_by(2).collect()
}

/// Where a table begins, and the sign between its cells. A first line with only
/// `sep=;` tells Excel the sign.
fn table_start(text: &str) -> (&str, char) {
    let (first, rest) = text.split_once('\n').unwrap_or((text, ""));
    let mut signs = first.trim_end_matches('\r').chars();
    let word: String = signs.by_ref().take(4).collect();
    match (signs.next(), signs.next()) {
        (Some(sign @ (',' | ';' | '\t' | '|')), None) if word.eq_ignore_ascii_case("sep=") => {
            (rest, sign)
        }
        _ => (text, cell_sign(text)),
    }
}

/// Why nobody can tell which value of a table is which.
fn is_whole(text: &str) -> Result<(), String> {
    let text = text.trim_start_matches('\u{feff}').trim_end();
    let (table, sign) = table_start(text.trim_start());
    let (rows, open) = split_cells(table, sign);
    if let Some(at) = open {
        // The table is the end of the text, below empty lines and `sep=;`.
        let above = text.get(..text.len() - table.len()).unwrap_or("");
        let line = above.matches('\n').count() + at + 1;
        return Err(format!(
            "A quotation mark in line {line} of the table is never closed, so nobody can tell where its rows end. Correct the table first."
        ));
    }
    let mut rows = rows.into_iter().filter(has_content);
    let names = rows.next().map_or(0, |names| names.len());
    // In a list with one column, no value can stand under another name.
    let is_moved =
        |row: &Cells| names > 1 && row.iter().skip(names).any(|cell| !cell.trim().is_empty());
    match rows.find(is_moved) {
        None => Ok(()),
        Some(row) => Err(format!(
            "The line {} has more cells than the first line has names. If a cell has a comma or a semicolon in it, put quotation marks around that cell.",
            crate::values::quoted(&csv_line(&row, sign))
        )),
    }
}

/// The rows of a table that are not empty, the first line too.
pub(crate) fn cells_of(text: &str, split: char) -> Vec<Vec<String>> {
    split_cells(text, split).0
}

/// [`cells_of`], and the line, counted from 0, with a quotation mark that is never
/// closed.
fn split_cells(text: &str, split: char) -> (Vec<Cells>, Option<usize>) {
    let mut rows: Vec<Vec<String>> = vec![Vec::new()];
    let mut cell = String::new();
    let mut quoted = false;
    let (mut line, mut opened) = (0, 0);
    let mut chars = text.chars().peekable();
    let end_cell = |rows: &mut Vec<Vec<String>>, cell: &mut String| {
        if let Some(row) = rows.last_mut() {
            row.push(std::mem::take(cell));
        }
    };
    while let Some(c) = chars.next() {
        line += usize::from(c == '\n');
        if quoted {
            match c {
                '"' if chars.peek() == Some(&'"') => {
                    chars.next();
                    cell.push('"');
                }
                '"' => quoted = false,
                _ => cell.push(c),
            }
        } else if c == '"' && cell.is_empty() {
            quoted = true;
            opened = line;
        } else if c == split {
            end_cell(&mut rows, &mut cell);
        } else if c == '\n' {
            end_cell(&mut rows, &mut cell);
            rows.push(Vec::new());
        } else if c != '\r' {
            cell.push(c);
        }
    }
    end_cell(&mut rows, &mut cell);
    // An empty line is no row. One with empty cells is.
    rows.retain(|row| row.len() > 1 || row.iter().any(|cell| !cell.trim().is_empty()));
    (rows, quoted.then_some(opened))
}

fn has_content(row: &Cells) -> bool {
    row.iter().any(|cell| !cell.trim().is_empty())
}

/// The names of the columns, which the first line has, and the other rows.
pub(crate) fn table_of(text: &str) -> (Vec<String>, Vec<Vec<String>>) {
    let (text, sign) = table_start(text.trim_start_matches('\u{feff}').trim());
    let mut rows = cells_of(text, sign).into_iter().filter(has_content);
    let names = (rows.next().unwrap_or_default().into_iter().enumerate())
        .map(|(i, name)| match name.trim() {
            "" => format!("column{}", i + 1),
            name => name.to_string(),
        })
        .collect();
    (apart(names), rows.collect())
}

/// Two columns with one name get numbers: `Price (1)` and `Price (2)`. Nobody
/// can tell which of them `Price` would be.
fn apart(names: Vec<String>) -> Vec<String> {
    let mut times: HashMap<String, usize> = HashMap::new();
    for name in &names {
        *times.entry(name.clone()).or_default() += 1;
    }
    let mut taken: HashSet<String> = times.keys().cloned().collect();
    let twice = |name: &String| times.get(name).is_some_and(|times| *times > 1);
    let mut own = |name: &String| {
        let free = (1..).map(|number| format!("{name} ({number})"));
        let mut free = free.skip_while(|name| taken.contains(name));
        let name = free.next().unwrap_or_else(|| name.clone());
        taken.insert(name.clone());
        name
    };
    (names.iter())
        .map(|name| if twice(name) { own(name) } else { name.clone() })
        .collect()
}

/// The name that a path in quotes stands for: `["Invoice no."]`.
pub(crate) fn plain_path(path: &str) -> String {
    let quoted = path
        .strip_prefix('[')
        .and_then(|rest| rest.strip_suffix(']'));
    quoted
        .and_then(|name| serde_json::from_str(name).ok())
        .unwrap_or_else(|| path.to_string())
}

/// The names of a table that has no rows, as a row with empty cells.
fn names_alone(text: &str, how: ReadAs, value: &Value) -> Option<Value> {
    let empty = matches!(value, Value::List(items) if items.is_empty());
    if how != ReadAs::Csv || !empty {
        return None;
    }
    let (names, _) = table_of(text);
    let cells = names.into_iter();
    let cells: Vec<_> = cells
        .map(|name| (name, Value::Text(String::new())))
        .collect();
    (!cells.is_empty()).then_some(Value::Record(cells))
}

fn read_csv(text: &str) -> Value {
    let (names, rows) = table_of(text);
    Value::List(
        (rows.into_iter())
            .map(|row| {
                let mut cells = row.into_iter();
                let mut cell = || Value::Text(cells.next().unwrap_or_default());
                let fields = names.iter().map(|name| (name.clone(), cell()));
                Value::Record(fields.collect())
            })
            .collect(),
    )
}

/// Column names in the order they first appear, and one row for each item.
fn table(value: &Value) -> Result<(Vec<String>, Vec<Vec<String>>), String> {
    let one;
    let items = match value {
        Value::List(items) => items,
        other => {
            one = vec![other.clone()];
            &one
        }
    };
    let mut names: Vec<String> = Vec::new();
    let mut known: HashSet<&str> = HashSet::new();
    for item in items {
        match item {
            Value::Record(fields) => {
                for (key, _) in fields {
                    if known.insert(key) {
                        names.push(key.clone());
                    }
                }
            }
            _ => {
                if known.insert("value") {
                    names.push("value".into());
                }
            }
        }
    }
    // Every cell is at least the sign after it.
    if names.len().saturating_mul(items.len()) > MAX_RESULT {
        return Err(TOO_LONG.into());
    }
    let rows = items
        .iter()
        .map(|item| {
            let own: HashMap<&str, &Value> = match item {
                Value::Record(fields) => fields.iter().map(|(k, v)| (k.as_str(), v)).collect(),
                other => HashMap::from([("value", other)]),
            };
            let cell = |name: &String| own.get(name.as_str()).map(|v| v.text());
            names.iter().map(|n| cell(n).unwrap_or_default()).collect()
        })
        .collect();
    Ok((names, rows))
}

fn write(value: &Value, how: WriteAs) -> Result<String, String> {
    Ok(match how {
        WriteAs::Auto => match value {
            Value::List(_) | Value::Record(_) => {
                serde_json::to_string_pretty(value).unwrap_or_default()
            }
            other => other.text(),
        },
        WriteAs::Lines => match value {
            Value::List(items) => items
                .iter()
                .map(|item| item.text().replace(['\r', '\n'], " "))
                .collect::<Vec<_>>()
                .join("\n"),
            other => other.text(),
        },
        WriteAs::Csv => {
            let (names, rows) = table(value)?;
            std::iter::once(&names)
                .chain(&rows)
                .map(|row| csv_line(row, ','))
                .collect::<Vec<_>>()
                .join("\n")
        }
        WriteAs::Table => {
            let (names, rows) = table(value)?;
            if names.is_empty() {
                return Ok(String::new());
            }
            let line = |row: &Vec<String>| {
                let cells: Vec<String> = row
                    .iter()
                    .map(|cell| {
                        cell.replace("\r\n", " ")
                            .replace(['\r', '\n'], " ")
                            .replace('|', "\\|")
                    })
                    .collect();
                format!("| {} |", cells.join(" | "))
            };
            let mut lines = vec![line(&names), format!("|{}", " --- |".repeat(names.len()))];
            lines.extend(rows.iter().map(line));
            lines.join("\n")
        }
    })
}

pub(crate) fn csv_line(row: &[String], sign: char) -> String {
    let cell = |text: &String| {
        if text.contains([sign, '"', '\n', '\r']) {
            format!("\"{}\"", text.replace('"', "\"\""))
        } else {
            text.clone()
        }
    };
    row.iter()
        .map(cell)
        .collect::<Vec<_>>()
        .join(&sign.to_string())
}

/// A table with commas, its names first.
pub(crate) fn csv_text(names: &[String], rows: &[Vec<String>]) -> String {
    let all = std::iter::once(names).chain(rows.iter().map(Vec::as_slice));
    let lines: Vec<String> = all.map(|row| csv_line(row, ',')).collect();
    lines.join("\n")
}

// -- Tables in files -------------------------------------------------------------

/// New lines for a table in a file.
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub(crate) struct NewRows {
    /// With the names of the columns first when the table has none yet.
    pub lines: String,
    pub count: usize,
    /// Fields that no column of the table has.
    pub left_out: Vec<String>,
}

/// A spreadsheet works out a cell that starts like a formula, so a text of
/// others gets a sign in front that makes it a text. A number stays one, such
/// as `-12.50` or `+32 470 12 34`, but `+1-2` is a sum.
pub(crate) fn no_formula(cell: String) -> String {
    let cell = no_formula_inside(&cell);
    let text = cell.trim_start();
    let formula = cell.starts_with(['\t', '\r'])
        || match text.chars().next() {
            Some('=' | '@' | '＝' | '＠') => true,
            Some(sign @ ('+' | '-' | '＋' | '－')) => text[sign.len_utf8()..]
                .chars()
                .any(|c| !c.is_ascii_digit() && !" .,%€$£".contains(c)),
            _ => false,
        };
    if formula {
        format!("'{cell}")
    } else {
        cell
    }
}

/// A program that splits the lines at another sign would find a cell in the
/// middle of this one: `x;=1+1` in a table with commas. A space makes it a text
/// there too.
fn no_formula_inside(cell: &str) -> String {
    let mut safe = String::with_capacity(cell.len());
    for (at, c) in cell.char_indices() {
        safe.push(c);
        let mut rest = cell[at + c.len_utf8()..].chars();
        let starts = matches!(
            rest.next(),
            Some('=' | '+' | '-' | '@' | '＝' | '＋' | '－' | '＠')
        );
        if matches!(c, ',' | ';' | '\t' | '\n' | '\r') && starts && rest.next().is_some() {
            safe.push(' ');
        }
    }
    safe
}

/// "Invoice number", `invoice_number` and `invoiceNumber` are one column.
pub(crate) fn column_key(name: &str) -> String {
    name.chars()
        .filter(|c| c.is_alphanumeric())
        .flat_map(char::to_lowercase)
        .collect()
}

/// One row of a table.
type Cells = Vec<String>;

/// What a text holds as a table: the names of its columns, when it says them,
/// and its rows. `own`: the sign between the cells of the table that they are
/// for, which also counts when a line has more of another one: `Milk;0,90`.
fn as_table(text: &str, own: Option<char>) -> Result<(Option<Cells>, Vec<Cells>), String> {
    let text = text.trim_start_matches('\u{feff}').trim();
    let inner = fenced(text).map_or(text, str::trim);
    let json = [text, inner]
        .into_iter()
        .find_map(|text| serde_json::from_str::<Value>(text).ok());
    if let Some(value) = json.filter(|v| matches!(v, Value::List(_) | Value::Record(_))) {
        let (names, rows) = table(&value)?;
        return Ok((Some(names), rows));
    }
    if is_half_json(text) {
        return Err("The data is not complete JSON. It may have been cut off.".into());
    }
    let sign = own
        .filter(|sign| first_line(inner).contains(*sign))
        .unwrap_or_else(|| cell_sign(inner));
    Ok((None, cells_of(inner, sign)))
}

/// Rows for the end of a table that starts with `head`. The text is JSON, or
/// lines as in a CSV file. `guard`: it is not all the person's own.
pub(crate) fn rows_for(head: &str, text: &str, sign: char, guard: bool) -> Result<NewRows, String> {
    let head = head.trim_start_matches('\u{feff}');
    let clean = |cell: String| if guard { no_formula(cell) } else { cell };
    let is_empty = head.trim().is_empty();
    // The names stand below a `sep=;` for Excel.
    let (head, own) = table_start(head.trim_start());
    let own = if sign == '\t' || is_empty { sign } else { own };
    let is_new = head.trim().is_empty();
    let (names, mut rows) = as_table(text, (sign == '\t' || !is_empty).then_some(own))?;
    if names.is_none() {
        rows.retain(has_content);
    }
    if is_new {
        let rows: Vec<Vec<String>> = (names.into_iter().chain(rows))
            .map(|row| row.into_iter().map(clean).collect())
            .collect();
        let lines: Vec<String> = rows.iter().map(|row| csv_line(row, own)).collect();
        return Ok(NewRows {
            lines: lines.join("\n"),
            // The first line names the columns.
            count: rows.len().saturating_sub(1),
            left_out: Vec::new(),
        });
    }
    let sign = own;
    let columns = cells_of(head, sign)
        .into_iter()
        .find(has_content)
        .unwrap_or_default();
    let keys: Vec<String> = columns.iter().map(|name| column_key(name)).collect();
    let mut left_out = Vec::new();
    let rows: Vec<Vec<String>> = match names {
        None => {
            // The names again, as an AI often writes them.
            let again = |row: &Vec<String>| {
                row.len() > 1
                    && row
                        .iter()
                        .map(|cell| column_key(cell))
                        .eq(keys.iter().cloned())
            };
            let skip = usize::from(rows.first().is_some_and(again));
            rows.into_iter().skip(skip).collect()
        }
        Some(names) => {
            let mut places: Vec<Option<usize>> = names
                .iter()
                .map(|name| {
                    let key = column_key(name);
                    let same = columns
                        .iter()
                        .position(|column| column.trim() == name.trim());
                    same.or_else(|| {
                        keys.iter()
                            .position(|known| *known == key && !key.is_empty())
                    })
                })
                .collect();
            // A plain list has no names of its own.
            if names == ["value"] && places == [None] {
                places = vec![Some(0)];
            }
            for (at, place) in places.iter().enumerate() {
                let same = place.and_then(|place| {
                    let before = places[..at].iter().position(|p| *p == Some(place))?;
                    Some((before, place))
                });
                if let Some((before, place)) = same {
                    return Err(format!(
                        "The fields {} and {} both belong to the column {}. Leave one of them out.",
                        names[before], names[at], columns[place]
                    ));
                }
            }
            if !names.is_empty() && places.iter().all(Option::is_none) {
                return Err(format!(
                    "The table has none of these fields: {}. Its columns are {}.",
                    names.join(", "),
                    columns.join(", ")
                ));
            }
            left_out.extend(
                (names.iter().zip(&places))
                    .filter(|(_, place)| place.is_none())
                    .map(|(name, _)| name.clone()),
            );
            rows.into_iter()
                .map(|row| {
                    let mut cells = vec![String::new(); columns.len()];
                    for (cell, place) in row.into_iter().zip(&places) {
                        if let Some(at) = place {
                            cells[*at] = cell;
                        }
                    }
                    cells
                })
                .collect()
        }
    };
    let lines: Vec<String> = rows
        .into_iter()
        .map(|row| {
            let cells: Vec<_> = row.into_iter().map(clean).collect();
            csv_line(&cells, sign)
        })
        .collect();
    Ok(NewRows {
        count: lines.len(),
        lines: lines.join("\n"),
        left_out,
    })
}

/// A text as the content of a new table file. JSON becomes a table.
pub(crate) fn table_file(text: &str, sign: char, guard: bool) -> Result<String, String> {
    let own = (sign == '\t').then_some(sign);
    let (names, rows) = as_table(text, own)?;
    if names.is_some() {
        return rows_for("", text, sign, guard).map(|new| new.lines);
    }
    if !guard {
        return Ok(text.trim().to_string());
    }
    // Written again cell by cell, as the program that opens it splits them.
    let sign = own.unwrap_or_else(|| cell_sign(text));
    let lines: Vec<String> = rows
        .into_iter()
        .map(|row| {
            let cells: Vec<_> = row.into_iter().map(no_formula).collect();
            csv_line(&cells, sign)
        })
        .collect();
    Ok(lines.join("\n"))
}

// -- Changing --------------------------------------------------------------------

/// What came out of a step.
#[derive(Debug, Clone, PartialEq, Default)]
pub struct Changed {
    pub text: String,
    /// Items that came in and went out; absent for a single value.
    pub items_in: Option<usize>,
    pub items_out: Option<usize>,
    /// The items of "only new items" that this step handled, to remember.
    pub fresh: Vec<String>,
}

impl DataChange {
    /// It writes the rows for people, and neither compares nor works out a value.
    fn only_shows(&self) -> bool {
        let orders = |op: &DataOp| {
            matches!(
                op,
                DataOp::Fields { .. } | DataOp::Sort { .. } | DataOp::First { .. }
            )
        };
        match self.changes.split_last() {
            Some((DataOp::Text { .. }, before)) => before.iter().all(orders),
            _ => self.write == WriteAs::Table && self.changes.iter().all(orders),
        }
    }

    /// The settings of a step that checks facts.
    pub fn check(&self) -> Option<&crate::fact_check::FactCheck> {
        self.changes.iter().find_map(|op| match op {
            DataOp::Check(check) => Some(check),
            _ => None,
        })
    }
}

/// The text that a step checks: the source as it is, or a part of it.
pub fn checked_text(change: &DataChange, vars: &HashMap<String, String>) -> Result<String, String> {
    let source = crate::prompt::render_prompt_strict(&change.source, vars)?;
    let (_, before) = change.changes.split_last().ok_or("Nothing is checked.")?;
    if before.is_empty() {
        return Ok(source);
    }
    let parts = DataChange {
        source: change.source.clone(),
        read: change.read,
        changes: before.to_vec(),
        write: WriteAs::Auto,
    };
    Ok(run(&parts, vars, &|_| false)?.text)
}

/// The result of a check, exactly as a condition reads it.
pub(crate) fn verdict(report: &crate::claims::Report) -> &'static str {
    if report.pass {
        "PASS"
    } else {
        "FAIL"
    }
}

/// [`run_in`] for a workflow that does not say in which language it writes.
pub fn run(
    change: &DataChange,
    vars: &HashMap<String, String>,
    seen: &dyn Fn(&str) -> bool,
) -> Result<Changed, String> {
    run_in(change, vars, seen, None)
}

/// Apply every change. `vars` are the run's variables and `seen` says whether
/// an earlier run let an item through already. What Orchevia itself writes for
/// people is in the `language` of the results, plain English without one. Only
/// with one, a column can have its name in another language.
pub fn run_in(
    change: &DataChange,
    vars: &HashMap<String, String>,
    seen: &dyn Fn(&str) -> bool,
    language: Option<Language>,
) -> Result<Changed, String> {
    if let Some(check) = change.check() {
        let evidence = crate::fact_check::of_texts(check, vars)?;
        let report = evidence.check(&checked_text(change, vars)?);
        return Ok(Changed {
            text: verdict(&report).into(),
            ..Changed::default()
        });
    }
    let source = crate::prompt::render_prompt_strict(&change.source, vars)?;
    let (mut value, lines) = read(&source, change.read, change.only_shows())?;
    let count = |value: &Value| match value {
        Value::List(items) => Some(items.len()),
        _ => None,
    };
    if count(&value).is_some_and(|n| n > MAX_ITEMS) {
        return Err(format!(
            "A step can change up to {MAX_ITEMS} items at once."
        ));
    }
    let mut items_in = count(&value);
    let mut items_out = items_in;
    let mut handled = Handled {
        seen,
        keys: None,
        done: Vec::new(),
        language,
    };
    let mut head = names_alone(&source, change.read, &value);
    let mut own: Vec<String> = Vec::new();
    for (index, op) in change.changes.iter().enumerate() {
        let named = |problem: String| format!("Change {}: {problem}", index + 1);
        if let (Some(head), DataOp::Pick(picks)) = (&head, op) {
            crate::pick::check_names(head, picks, language.is_some()).map_err(named)?;
        }
        // After another change the fields can have other names.
        head = head.filter(|_| op.keeps_fields());
        if let (Some(language), DataOp::Text { .. }) = (language, op) {
            say_own(&mut value, &own, language);
        }
        own = own_after(op, matches!(value, Value::List(_)), own);
        value = apply(value, op, vars, &mut handled).map_err(named)?;
        // The list often sits inside of what a service answers.
        if items_in.is_none() {
            items_in = count(&value);
        }
        // Items written as one text are still that many items.
        if !matches!(op, DataOp::Text { .. }) {
            items_out = count(&value);
        }
    }
    if let Some(language) = language {
        say_own(&mut value, &own, language);
    }
    // Plain lines stay plain lines, for people and for the next step.
    let texts = matches!(&value, Value::List(items) if items.iter().all(|item| matches!(item, Value::Text(_))));
    let how = match change.write {
        WriteAs::Auto if lines && texts => WriteAs::Lines,
        how => how,
    };
    let text = write(&value, how)?;
    if text.chars().count() > MAX_RESULT {
        return Err(TOO_LONG.into());
    }
    handled.settle();
    Ok(Changed {
        text,
        items_in,
        items_out,
        fresh: handled.done,
    })
}

/// The fields with sentences that this step itself wrote, after one more change.
/// The changes compare them in plain English, whatever the language of the
/// results is. An empty name is the whole value.
fn own_after(op: &DataOp, is_list: bool, mut own: Vec<String>) -> Vec<String> {
    let mut put = |name: &str, is_own: bool| {
        own.retain(|known| known != name);
        if is_own {
            own.push(name.to_string());
        }
    };
    match op {
        DataOp::Pick(picks) => {
            for pick in &picks.values {
                put(pick.name.trim(), false);
            }
            put(crate::pick::PROBLEMS, true);
        }
        DataOp::Match(how) => {
            for field in &how.take {
                put(field.name(), false);
            }
            put(crate::rows::WHY, true);
        }
        DataOp::Days { to, .. } | DataOp::Calc { to, .. } => put(to.trim(), false),
        DataOp::Fields { fields } => {
            let mut now: Vec<String> = Vec::new();
            for field in fields {
                now.retain(|name| name != field.name());
                if is_one_of(&own, &field.from) {
                    now.push(field.name().to_string());
                }
            }
            return now;
        }
        DataOp::Take { path } => {
            let parts = path_parts(path).unwrap_or_default();
            // In a list, the number of the item comes first.
            return match parts.get(usize::from(is_list)..).unwrap_or_default() {
                [] => own,
                [name] if own.contains(name) => vec![String::new()],
                _ => Vec::new(),
            };
        }
        DataOp::Total { by, .. } => own.retain(|name| !name.is_empty() && name == by.trim()),
        DataOp::Text { .. } | DataOp::Check(_) => own.clear(),
        DataOp::Keep { .. }
        | DataOp::Sort { .. }
        | DataOp::First { .. }
        | DataOp::Unique { .. }
        | DataOp::New { .. } => {}
    }
    own
}

/// Whether a path is one of these fields of an item.
fn is_one_of(names: &[String], path: &str) -> bool {
    let is_name = |name: &String| name == path.trim();
    names.iter().any(is_name)
        || matches!(path_parts(path).as_deref(), Ok([name]) if names.contains(name))
}

/// Write these fields of each item for people. An empty name is a whole text.
fn say_own(value: &mut Value, own: &[String], language: Language) {
    if own.is_empty() {
        return;
    }
    match value {
        Value::List(items) => {
            for item in items {
                say_own(item, own, language);
            }
        }
        Value::Record(fields) => {
            for (name, value) in fields {
                if let (true, Value::Text(text)) = (own.contains(name), value) {
                    *text = language.say(text);
                }
            }
        }
        Value::Text(text) if own.iter().any(String::is_empty) => *text = language.say(text),
        _ => {}
    }
}

fn list(value: Value) -> Result<Vec<Value>, String> {
    let inside = match value {
        Value::List(items) => return Ok(items),
        // Nothing found is an empty list, not a mistake.
        Value::Null => return Ok(Vec::new()),
        Value::Record(fields) => fields
            .iter()
            .find(|(_, v)| matches!(v, Value::List(_)))
            .map(|(key, _)| key.clone()),
        _ => None,
    };
    Err(match inside {
        Some(name) => format!(
            "this needs a list, but the data is one record. Its list is in '{name}': add 'Take a part' with '{name}' before."
        ),
        None => "this needs a list, but the data is a single value.".into(),
    })
}

/// What "only new items" let through, as the keys of the items that are still
/// in the list. An item that 'Keep the first few' or a filter leaves out was not
/// handled, so the next run gets it again.
struct Handled<'a> {
    seen: &'a dyn Fn(&str) -> bool,
    /// For each item its own and those of its duplicates, while the list still
    /// has the same items.
    keys: Option<Vec<Vec<String>>>,
    /// Those that no longer follow the list.
    done: Vec<String>,
    language: Option<Language>,
}

impl Handled<'_> {
    fn follow(&mut self, picked: &[usize]) {
        if let Some(keys) = &mut self.keys {
            let mut taken = |at: &usize| keys.get_mut(*at).map(std::mem::take);
            *keys = picked.iter().filter_map(&mut taken).collect();
        }
    }

    /// A duplicate is handled with the item that stays for it.
    fn join(&mut self, duplicate: usize, stays: usize) {
        if let Some(keys) = &mut self.keys {
            let more = keys.get_mut(duplicate).map(std::mem::take);
            if let Some(own) = keys.get_mut(stays) {
                own.extend(more.into_iter().flatten());
            }
        }
    }

    /// The data is no longer this list of items.
    fn settle(&mut self) {
        self.done
            .extend(self.keys.take().into_iter().flatten().flatten());
    }
}

/// The places of the items that a change keeps, in their new order.
fn pick(
    items: &[Value],
    op: &DataOp,
    vars: &HashMap<String, String>,
    handled: &mut Handled<'_>,
) -> Result<Vec<usize>, String> {
    let all = || items.iter().enumerate();
    let picked = match op {
        DataOp::Keep {
            field,
            test,
            value,
            exact,
        } => {
            let wanted = if test.needs_value() {
                crate::prompt::render_prompt_strict(value, vars)?
            } else {
                String::new()
            };
            let wanted = match test.compares_size() {
                true => size_to_compare(wanted, field, items)?,
                false => wanted,
            };
            let wanted = crate::language::forms_of_reason(&wanted, handled.language);
            let mut kept = Vec::new();
            for (at, item) in all() {
                let found = look_up(item, field)?.unwrap_or(&Value::Null);
                if passes(found, *test, &wanted, *exact) {
                    kept.push(at);
                }
            }
            kept
        }
        DataOp::Sort { field, descending } => {
            let mut keyed = Vec::new();
            for (at, item) in all() {
                keyed.push((look_up(item, field)?.cloned().unwrap_or(Value::Null), at));
            }
            let numbers = keyed
                .iter()
                .all(|(key, _)| key.is_empty() || key.as_number().is_some());
            keyed.sort_by(|(a, _), (b, _)| {
                // Items without a value come last, in both directions.
                match (a.is_empty(), b.is_empty()) {
                    (true, true) => return Ordering::Equal,
                    (true, false) => return Ordering::Greater,
                    (false, true) => return Ordering::Less,
                    _ => {}
                }
                let order = if numbers {
                    a.as_number()
                        .partial_cmp(&b.as_number())
                        .unwrap_or(Ordering::Equal)
                } else {
                    a.text().to_lowercase().cmp(&b.text().to_lowercase())
                };
                if *descending {
                    order.reverse()
                } else {
                    order
                }
            });
            keyed.into_iter().map(|(_, at)| at).collect()
        }
        DataOp::First { count } => (0..items.len().min(*count as usize)).collect(),
        DataOp::Unique { field } | DataOp::New { field } => {
            let new = matches!(op, DataOp::New { .. });
            let mut known: HashMap<String, usize> = HashMap::new();
            let mut kept = Vec::new();
            let mut keys = Vec::new();
            for (at, item) in all() {
                let key = key_of(item, field)?;
                if new && (handled.seen)(&key) {
                    continue;
                }
                if let Some(stays) = known.get(&key) {
                    if !new {
                        handled.join(at, *stays);
                    }
                    continue;
                }
                kept.push(at);
                keys.push(vec![key.clone()]);
                known.insert(key, at);
            }
            if new {
                handled.settle();
                handled.keys = Some(keys);
                return Ok(kept);
            }
            kept
        }
        _ => all().map(|(at, _)| at).collect(),
    };
    handled.follow(&picked);
    Ok(picked)
}

/// Every item of a list, or the one record, with a change.
fn each(value: Value, change: impl Fn(Value) -> Result<Value, String>) -> Result<Value, String> {
    match value {
        Value::Record(_) => change(value),
        other => (list(other)?.into_iter().map(change))
            .collect::<Result<_, _>>()
            .map(Value::List),
    }
}

fn apply(
    value: Value,
    op: &DataOp,
    vars: &HashMap<String, String>,
    handled: &mut Handled<'_>,
) -> Result<Value, String> {
    if let (DataOp::Take { path }, Value::List(_)) = (op, &value) {
        // One item of the list: the others were not handled.
        let first = path_parts(path)?.into_iter().next();
        if let Some(at) = first.and_then(|part| part.parse().ok()) {
            handled.follow(&[at]);
        }
    }
    if matches!(
        op,
        DataOp::Take { .. } | DataOp::Total { .. } | DataOp::Text { .. }
    ) {
        handled.settle();
    }
    match op {
        DataOp::Take { path } => match look_up(&value, path)? {
            Some(part) => Ok(part.clone()),
            None => Err(match &value {
                Value::Record(fields) if !fields.is_empty() => {
                    let names: Vec<_> = fields.iter().take(8).map(|(k, _)| k.as_str()).collect();
                    format!("there is no '{path}'. The data has: {}.", names.join(", "))
                }
                _ => format!("there is no '{path}' in the data."),
            }),
        },
        DataOp::Fields { fields } => {
            let pick = |item: &Value| -> Result<Value, String> {
                let mut picked: Vec<(String, Value)> = Vec::new();
                for field in fields {
                    let found = look_up(item, &field.from)?.cloned().unwrap_or(Value::Null);
                    let name = field.name();
                    match picked.iter_mut().find(|(key, _)| key == name) {
                        Some(field) => field.1 = found,
                        None => picked.push((name.to_string(), found)),
                    }
                }
                Ok(Value::Record(picked))
            };
            match value {
                Value::Record(_) => pick(&value),
                other => list(other)?
                    .iter()
                    .map(pick)
                    .collect::<Result<_, _>>()
                    .map(Value::List),
            }
        }
        DataOp::Pick(picks) => match value {
            Value::List(items) => items
                .iter()
                .map(|item| crate::pick::of(item, picks, true, handled.language.is_some()))
                .collect::<Result<_, _>>()
                .map(Value::List),
            one => crate::pick::of(&one, picks, false, handled.language.is_some()),
        },
        DataOp::Keep { .. }
        | DataOp::Sort { .. }
        | DataOp::First { .. }
        | DataOp::Unique { .. }
        | DataOp::New { .. } => {
            let items = list(value)?;
            let picked = pick(&items, op, vars, handled)?;
            let mut items: Vec<Option<Value>> = items.into_iter().map(Some).collect();
            let mut take = |at: &usize| items.get_mut(*at).and_then(Option::take);
            Ok(Value::List(picked.iter().filter_map(&mut take).collect()))
        }
        DataOp::Days { field, to, since } => {
            let today = vars.get("run.date").map_or("", String::as_str);
            each(value, |item| {
                let days = crate::rows::days(&item, field, today, *since)?;
                Ok(crate::rows::with_field(item, to, days))
            })
        }
        DataOp::Calc {
            to,
            left,
            how,
            right,
            places,
        } => each(value, |item| {
            let number = crate::rows::calc(&item, left, *how, right, *places)?;
            Ok(crate::rows::with_field(item, to, number))
        }),
        DataOp::Match(how) => {
            let source = crate::prompt::render_prompt_strict(&how.with, vars)?;
            let others = list(read(&source, how.read, false)?.0)?;
            if others.len() > MAX_ITEMS {
                return Err(format!("a list can have up to {MAX_ITEMS} items."));
            }
            crate::rows::matched(list(value)?, &others, how).map(Value::List)
        }
        DataOp::Total {
            what,
            field,
            by,
            places,
        } => {
            let total = |items: &[Value]| match places {
                Some(places) if *what == Total::Sum => crate::rows::sum(items, field, *places),
                _ => total(*what, field, items),
            };
            let items = list(value)?;
            if by.trim().is_empty() {
                return total(&items);
            }
            let mut groups: Vec<(Value, Vec<Value>)> = Vec::new();
            let mut places: HashMap<String, usize> = HashMap::new();
            for item in items {
                let group = look_up(&item, by)?.cloned().unwrap_or(Value::Null);
                let at = *places.entry(group.text()).or_insert(groups.len());
                match groups.get_mut(at) {
                    Some((_, items)) => items.push(item),
                    None => groups.push((group, vec![item])),
                }
            }
            groups
                .into_iter()
                .map(|(group, items)| {
                    // `count` for each `count` needs two names.
                    let name = Some(what.name()).filter(|name| *name != by.trim());
                    Ok(Value::Record(vec![
                        (by.trim().to_string(), group),
                        (name.unwrap_or("total").to_string(), total(&items)?),
                    ]))
                })
                .collect::<Result<_, _>>()
                .map(Value::List)
        }
        DataOp::Text {
            template,
            empty,
            local,
        } => {
            // `item` is the whole one, in a list of plain values.
            let for_people = |path: &str| {
                let name = if path.is_empty() { "item" } else { path };
                local.iter().any(|field| field.trim() == name)
            };
            if matches!(&value, Value::List(items) if items.is_empty()) || value == Value::Null {
                return crate::prompt::render_prompt_strict(empty, vars).map(Value::Text);
            }
            let names: Vec<String> = crate::prompt::referenced_variables(template)
                .into_iter()
                .filter(|name| is_item_reference(name))
                .collect();
            let mut own = vars.clone();
            let mut length = 0;
            let mut write = |(index, item): (usize, &Value)| -> Result<String, String> {
                for name in &names {
                    if name == ITEM_NUMBER {
                        own.insert(name.clone(), (index + 1).to_string());
                        continue;
                    }
                    let path = name.strip_prefix("item").unwrap_or("");
                    let path = path.strip_prefix('.').unwrap_or(path);
                    let found = look_up(item, path)?;
                    let text = found.map(Value::text).unwrap_or_default();
                    let text = match (handled.language, found) {
                        // The point of a number in JSON is always one of decimals.
                        (Some(language), Some(Value::Number(_))) if for_people(path) => {
                            let number = crate::values::Decimal::plain(&text);
                            let clear = number.map(|one| one.unmistaken().to_string());
                            forms::local(&clear.unwrap_or(text), language)
                        }
                        (Some(language), _) if for_people(path) => forms::local(&text, language),
                        _ => text,
                    };
                    own.insert(name.clone(), text);
                }
                let line = crate::prompt::render_prompt_strict(template, &own)?;
                length += line.chars().count() + 1;
                // The last line has no line break after it.
                if length > MAX_RESULT + 1 {
                    return Err(TOO_LONG.into());
                }
                Ok(line)
            };
            match value {
                Value::Record(_) | Value::Text(_) | Value::Number(_) => {
                    write((0, &value)).map(Value::Text)
                }
                other => Ok(Value::Text(
                    list(other)?
                        .iter()
                        .enumerate()
                        .map(write)
                        .collect::<Result<Vec<_>, _>>()?
                        .join("\n"),
                )),
            }
        }
        // `run` does it with the whole text.
        DataOp::Check(_) => Err("check the facts last.".into()),
    }
}

/// Counts the items: 1, 2, 3…
const ITEM_NUMBER: &str = "itemIndex";

/// `{{item}}` or `{{item.title}}` in the text of a change.
pub fn is_item_reference(name: &str) -> bool {
    name == "item" || name == ITEM_NUMBER || name.starts_with("item.")
}

/// What makes an item the same as another one.
fn key_of(item: &Value, field: &str) -> Result<String, String> {
    Ok(look_up(item, field)?.map(Value::text).unwrap_or_default())
}

/// Words for days, as in `7 days`.
const DAYS: &[&str] = &[
    "day", "days", "dag", "dagen", "tag", "tage", "tagen", "jour", "jours", "día", "días", "dia",
    "dias",
];

/// Two amounts beside each other: `90.00 EUR` and `100 EUR`, or only `100`. Two
/// currencies have no order.
fn compare_amounts(found: &Money, wanted: &Money) -> Option<Ordering> {
    let same = wanted.currencies.is_empty() || found.currencies == wanted.currencies;
    same.then(|| found.amount.cmp(&wanted.amount))
}

/// What a size is compared with: the number in `7 days`. Numbers beside something
/// that is no number would leave out every item without a word, so that is an
/// error.
fn size_to_compare(wanted: String, field: &str, items: &[Value]) -> Result<String, String> {
    if text_number(&wanted).is_some() {
        return Ok(wanted);
    }
    let (mut has_number, mut has_text, mut in_currency) = (false, false, false);
    for item in items {
        let found = look_up(item, field)?.map(Value::text).unwrap_or_default();
        if found.trim().is_empty() {
            continue;
        }
        match Money::of_plain(&found) {
            Some(money) => {
                has_number = true;
                in_currency |= !money.currencies.is_empty();
            }
            None => has_text = true,
        }
    }
    // Texts such as dates are compared as texts.
    if !has_number {
        return Ok(wanted);
    }
    let text = wanted.trim();
    let word = text.trim_start_matches(|c: char| c.is_ascii_digit());
    let number = text.strip_suffix(word).unwrap_or("");
    if !number.is_empty() && DAYS.contains(&&*word.trim().to_lowercase()) {
        return Ok(number.to_string());
    }
    if has_text || (in_currency && Money::of_plain(&wanted).is_some()) {
        return Ok(wanted);
    }
    if text.is_empty() {
        return Err("there is no number to compare with. Write one, such as 7.".into());
    }
    Err(format!(
        "{} is not a number. Write only the number, such as 7.",
        crate::values::quoted(text)
    ))
}

/// `forms`: the text to compare with, and the other ways to write a reason of a
/// step before.
fn passes(found: &Value, test: DataTest, forms: &[String], exact: bool) -> bool {
    let wanted = forms.first().map_or("", String::as_str);
    let has = |value: &Value| {
        let text = value.text();
        forms.iter().any(|one| match value {
            Value::List(items) => items.iter().any(|item| item.text() == *one),
            _ => text.contains(one),
        })
    };
    let order = || match (found.as_number(), text_number(wanted)) {
        (Some(a), Some(b)) => a.partial_cmp(&b),
        (a, b) => match (Money::of_plain(&found.text()), Money::of_plain(wanted)) {
            (Some(found), Some(wanted)) => compare_amounts(&found, &wanted),
            // Dates such as 2026-12-24 compare as text. A number and a word do not.
            _ if a.is_none() && b.is_none() && !found.is_empty() => {
                Some(found.text().as_str().cmp(wanted))
            }
            _ => None,
        },
    };
    let same = || match (found.as_number(), text_number(wanted)) {
        (Some(a), Some(b)) if !exact => a == b,
        _ => forms.contains(&found.text()),
    };
    match test {
        DataTest::Is => same(),
        DataTest::IsNot => !same(),
        DataTest::Contains => has(found),
        DataTest::NotContains => !has(found),
        DataTest::Greater => order() == Some(Ordering::Greater),
        DataTest::Less => order() == Some(Ordering::Less),
        DataTest::AtLeast => order().is_some_and(Ordering::is_ge),
        DataTest::AtMost => order().is_some_and(Ordering::is_le),
        DataTest::Empty => found.is_empty(),
        DataTest::NotEmpty => !found.is_empty(),
    }
}

fn total(what: Total, field: &str, items: &[Value]) -> Result<Value, String> {
    if what == Total::Count {
        return Ok(Value::Number(items.len().into()));
    }
    let mut numbers = Vec::new();
    for item in items {
        let found = look_up(item, field)?.unwrap_or(&Value::Null);
        if found.is_empty() {
            continue;
        }
        numbers.push(found.as_number().ok_or_else(|| {
            let shown: String = found.text().chars().take(40).collect();
            format!("'{shown}' is not a number.")
        })?);
    }
    if numbers.is_empty() {
        return Ok(if what == Total::Sum {
            number(0.0)
        } else {
            Value::Null
        });
    }
    let sum: f64 = numbers.iter().sum();
    Ok(number(tidy(match what {
        Total::Average => sum / numbers.len() as f64,
        Total::Smallest => numbers.iter().copied().fold(f64::INFINITY, f64::min),
        Total::Largest => numbers.iter().copied().fold(f64::NEG_INFINITY, f64::max),
        Total::Sum | Total::Count => sum,
    })))
}

/// What is wrong with the settings, for validation. Mirrored by
/// `dataChangeProblems` in `data-change.ts`; the messages are the same.
pub fn problems(change: &DataChange) -> Vec<String> {
    let mut found = Vec::new();
    // A text as it is can be the text that a step writes.
    let writes = change.write != WriteAs::Auto || change.read == ReadAs::Text;
    if change.changes.is_empty() && !writes {
        found.push("Add at least one change, or choose how to write the result.".to_string());
    }
    if change.changes.len() > MAX_CHANGES {
        found.push(format!("Use at most {MAX_CHANGES} changes in one step."));
    }
    for (index, op) in change.changes.iter().enumerate() {
        let mut say = |text: String| found.push(format!("Change {}: {text}", index + 1));
        let paths: Vec<&str> = match op {
            DataOp::Take { path } => {
                if path.trim().is_empty() {
                    say("write which part to take, such as 'items'.".into());
                }
                vec![path]
            }
            DataOp::Keep {
                field, test, value, ..
            } => {
                if test.needs_value() && value.is_empty() {
                    say("enter the value to compare with.".into());
                }
                vec![field]
            }
            DataOp::Fields { fields } => {
                if fields.is_empty() || fields.iter().any(|f| f.from.trim().is_empty()) {
                    say("name each field to keep.".into());
                }
                fields.iter().map(|f| f.from.as_str()).collect()
            }
            DataOp::First { count } => {
                if *count == 0 {
                    say("keep at least one item.".into());
                }
                vec![]
            }
            DataOp::Sort { field, .. } | DataOp::Unique { field } | DataOp::New { field } => {
                vec![field]
            }
            DataOp::Days { field, to, .. } => {
                if field.trim().is_empty() {
                    say("choose the field with the date.".into());
                }
                crate::rows::name_problem(to).into_iter().for_each(&mut say);
                vec![field]
            }
            DataOp::Calc {
                to,
                left,
                right,
                places,
                ..
            } => {
                if left.trim().is_empty() || right.trim().is_empty() {
                    say("choose both numbers.".into());
                }
                crate::rows::name_problem(to).into_iter().for_each(&mut say);
                if places.is_some_and(|places| places > MAX_DECIMALS) {
                    say(format!("use at most {MAX_DECIMALS} decimals."));
                }
                vec![left, right]
            }
            DataOp::Match(how) => {
                crate::rows::problems(how).into_iter().for_each(&mut say);
                let pairs = how.pairs.iter();
                let pairs = pairs.flat_map(|pair| [pair.own.as_str(), &pair.other]);
                pairs
                    .chain(how.take.iter().map(|field| field.from.as_str()))
                    .collect()
            }
            DataOp::Total {
                what,
                field,
                by,
                places,
            } => {
                if places.is_some_and(|places| places > MAX_DECIMALS) {
                    say(format!("use at most {MAX_DECIMALS} decimals."));
                }
                if *what == Total::Count {
                    vec![by]
                } else {
                    vec![field, by]
                }
            }
            DataOp::Text {
                template, local, ..
            } => {
                if template.trim().is_empty() {
                    say("write the text for each item.".into());
                }
                local.iter().map(String::as_str).collect()
            }
            DataOp::Pick(picks) => {
                for problem in crate::pick::problems(picks) {
                    say(problem);
                }
                vec![]
            }
            DataOp::Check(check) => {
                for problem in crate::fact_check::problems(check) {
                    say(problem);
                }
                let (before, after) = change.changes.split_at(index);
                if after.len() > 1 {
                    say("check the facts last.".into());
                }
                if !(before.iter()).all(|op| matches!(op, DataOp::Take { .. })) {
                    say("only 'Take a part' can stand before it.".into());
                }
                if change.write != WriteAs::Auto {
                    say("its result is PASS or FAIL, so it cannot be written another way.".into());
                }
                vec![]
            }
        };
        for problem in paths.into_iter().filter_map(path_problem) {
            say(problem);
        }
    }
    let new = |op: &&DataOp| matches!(op, DataOp::New { .. });
    if change.changes.iter().filter(new).count() > 1 {
        found.push("Use 'Keep only new items' once in a step.".into());
    }
    found
}

/// Every template of a step that reads run variables, without `{{item…}}`.
pub fn referenced(change: &DataChange) -> Vec<String> {
    let mut names = crate::prompt::referenced_variables(&change.source);
    for op in &change.changes {
        match op {
            DataOp::Keep { value, test, .. } if test.needs_value() => {
                names.extend(crate::prompt::referenced_variables(value));
            }
            DataOp::Text {
                template, empty, ..
            } => {
                names.extend(
                    crate::prompt::referenced_variables(template)
                        .into_iter()
                        .filter(|name| !is_item_reference(name)),
                );
                names.extend(crate::prompt::referenced_variables(empty));
            }
            DataOp::Match(how) => names.extend(crate::prompt::referenced_variables(&how.with)),
            DataOp::Days { .. } => names.push("run.date".into()),
            DataOp::Check(check) => names.extend(
                crate::fact_check::templates(check)
                    .into_iter()
                    .flat_map(crate::prompt::referenced_variables),
            ),
            _ => {}
        }
    }
    names.sort();
    names.dedup();
    names
}

#[cfg(test)]
mod tests {
    use super::*;

    const PARITY: &str = include_str!("../../../src/test/data-change.json");

    #[derive(Deserialize)]
    struct Case {
        name: String,
        input: String,
        change: serde_json::Value,
        #[serde(default)]
        seen: Vec<String>,
        output: Option<String>,
        error: Option<String>,
        #[serde(default)]
        fresh: Option<Vec<String>>,
        #[serde(default)]
        items: Option<(Option<usize>, Option<usize>)>,
        /// The language of the results.
        language: Option<String>,
    }

    #[test]
    fn data_changes_match_the_shared_fixture() {
        #[derive(Deserialize)]
        struct Fixture {
            cases: Vec<Case>,
            problems: Vec<(serde_json::Value, Vec<String>)>,
        }
        let fixture: Fixture = serde_json::from_str(PARITY).unwrap();
        for case in fixture.cases {
            let mut value = case.change;
            value["source"] = "{{node.a.output}}".into();
            let change: DataChange = serde_json::from_value(value.clone()).unwrap();
            assert_eq!(problems(&change), Vec::<String>::new(), "{}", case.name);
            let vars = HashMap::from([
                ("node.a.output".to_string(), case.input),
                ("input.limit".to_string(), "10".to_string()),
                ("input.nothing".to_string(), String::new()),
                ("run.date".to_string(), "2026-12-14".to_string()),
                (
                    "input.payments".to_string(),
                    "day,sum,text\n2026-12-10,1250.50,Invoice INV-204\n2026-12-11,80,Thank you"
                        .to_string(),
                ),
                (
                    "input.mailText".to_string(),
                    "Booking confirmed, Noor, 20 % off".to_string(),
                ),
            ]);
            let language = (case.language).map(|code| Language::parse(&code).unwrap());
            let seen = |key: &str| case.seen.iter().any(|s| s == key);
            let got = run_in(&change, &vars, &seen, language);
            match (got, case.output, case.error) {
                (Ok(got), Some(output), None) => {
                    assert_eq!(got.text, output, "{}", case.name);
                    if let Some(fresh) = case.fresh {
                        assert_eq!(got.fresh, fresh, "{}", case.name);
                    }
                    if let Some(items) = case.items {
                        assert_eq!((got.items_in, got.items_out), items, "{}", case.name);
                    }
                }
                (Err(error), None, Some(expected)) => {
                    assert_eq!(error, expected, "{}", case.name);
                }
                (got, ..) => panic!("{}: {got:?}", case.name),
            }
        }
        for (value, expected) in fixture.problems {
            let change: DataChange = serde_json::from_value(value).unwrap();
            assert_eq!(problems(&change), expected);
        }
    }

    #[test]
    fn a_missing_variable_is_an_error_and_never_an_empty_list() {
        let change = DataChange {
            source: "{{node.gone.output}}".into(),
            ..Default::default()
        };
        assert!(run(&change, &HashMap::new(), &|_| false)
            .unwrap_err()
            .contains("node.gone.output"));
    }

    #[test]
    fn what_is_wrong_with_a_value_is_said_in_the_language_of_the_results() {
        let change: DataChange = serde_json::from_value(serde_json::json!({
            "source": "{{input.table}}",
            "read": "csv",
            "changes": [
                {"op": "pick", "values": [
                    {"name": "due", "from": {"place": "field", "path": "Due"}, "shape": "date"},
                    {"name": "sum", "from": {"place": "field", "path": "Sum"}, "shape": "number"},
                ]},
                {"op": "match", "with": "{{input.table}}", "read": "csv", "pairs": [
                    {"own": "due", "other": "Sum"},
                ]},
                {"op": "text", "template": "{{item.problems}} {{item.why}}"},
            ],
        }))
        .unwrap();
        let table = "Due,Sum\n,soon\n2026-12-01,5";
        let vars = HashMap::from([("input.table".to_string(), table.to_string())]);
        let shown = |language| run_in(&change, &vars, &|_| false, language).unwrap().text;
        assert_eq!(
            shown(None),
            "“due” is missing. “sum” is not clear: “soon”. This one is not clear itself: \
             “due” is missing. “sum” is not clear: “soon”.\n Nothing fits."
        );
        assert_eq!(shown(Some(Language::English)), shown(None));
        let dutch = shown(Some(Language::Dutch));
        assert!(dutch.starts_with("‘due’ ontbreekt."), "{dutch}");
        assert!(!dutch.contains("not clear"), "{dutch}");
    }

    #[test]
    fn references_leave_the_items_own_fields_out() {
        let change: DataChange = serde_json::from_value(serde_json::json!({
            "source": "{{node.a.output}}",
            "changes": [
                {"op": "keep", "field": "price", "test": "less", "value": "{{input.max}}"},
                {"op": "text", "template": "{{item.title}} for {{input.who}} {{item}}"}
            ]
        }))
        .unwrap();
        assert_eq!(
            referenced(&change),
            ["input.max", "input.who", "node.a.output"]
        );
    }
}
