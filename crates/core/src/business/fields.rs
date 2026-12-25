//! Reads what a person or an earlier step wrote into the fields of an action.
//! A value that can mean two things is refused, never guessed.

use super::catalog::{Deed, Field, Ids, Kind};
use super::fill::{number, text_of, Scope};
use crate::values::{self, Style};
use serde_json::{Map, Value};
use std::collections::{BTreeMap, HashMap};

/// The field that every list has besides its own.
pub const MOST: &str = "most";
pub const USUAL_MOST: usize = 100;
pub const HIGHEST_MOST: usize = 1000;
const MAX_LINES: usize = 200;
const MAX_TEXT: usize = 50_000;

/// One value as a person sees it, and where it belongs.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Shown {
    pub field: String,
    /// The line and the column in it, for a list.
    pub at: Option<(usize, String)>,
    pub label: String,
    pub text: String,
}

/// What a step was given, read and checked.
#[derive(Debug, Clone, Default)]
pub struct Given {
    pub scope: Scope,
    /// Every field that has a value, in the order of the form.
    pub shown: Vec<Shown>,
    pub most: usize,
}

/// The texts of the fields with the values of earlier steps in them.
pub type Texts = BTreeMap<String, String>;

/// JSON that the form wrote, not a value that is JSON by chance.
fn is_json(template: &str) -> bool {
    let text = template.trim_start();
    text.starts_with('[') || text.starts_with('{') && !text.starts_with("{{")
}

/// Put the values of earlier steps into the fields.
pub fn render(
    action: &Deed,
    fields: &Texts,
    vars: &HashMap<String, String>,
) -> Result<Texts, String> {
    let mut out = Texts::new();
    for (name, template) in fields {
        let rows = action
            .field(name)
            .is_some_and(|field| matches!(field.kind, Kind::Lines | Kind::Pairs));
        let text = if rows && is_json(template) {
            crate::web_request::json_body(template, vars)
        } else {
            crate::prompt::render_prompt_strict(template, vars)
        };
        let label = action
            .field(name)
            .map_or(name.as_str(), |field| &field.label);
        out.insert(name.clone(), text.map_err(|why| format!("{label}: {why}"))?);
    }
    Ok(out)
}

pub fn today() -> String {
    chrono::Local::now().format("%Y-%m-%d").to_string()
}

/// A default can be the day of today.
fn or_default(text: &str, field: &Field) -> String {
    if text.trim().is_empty() {
        field.default.replace("{today}", &today())
    } else {
        text.to_string()
    }
}

/// Read one field and note what it says.
fn read_one(field: &Field, texts: &Texts, given: &mut Given) -> Result<(), String> {
    let text = or_default(texts.get(&field.name).map_or("", String::as_str), field);
    let value = match field.kind {
        Kind::Lines => lines(field, &text, &mut given.shown)?,
        Kind::Pairs => pairs(field, &text, &mut given.shown)?,
        _ => {
            let value = one(field, &text)?;
            if let Some(value) = &value {
                given.shown.push(Shown {
                    field: field.name.clone(),
                    at: None,
                    label: field.label.clone(),
                    text: seen(field, value),
                });
            }
            value
        }
    };
    let value = value.unwrap_or(Value::Null);
    given.scope.set(field.name.clone(), value);
    Ok(())
}

/// Why a text cannot stand in a field, if it cannot.
pub fn problem(field: &Field, text: &str) -> Option<String> {
    let texts = Texts::from([(field.name.clone(), text.to_string())]);
    read_one(field, &texts, &mut Given::default()).err()
}

/// The same for a value as an approval names it: “Line 2, Price”.
pub(crate) fn problem_at(action: &Deed, label: &str, text: &str) -> Option<String> {
    let whole = action.fields.iter().find(|field| field.label == label);
    if let Some(field) = whole {
        return problem(field, text);
    }
    let (_, column) = label.strip_prefix("Line ")?.split_once(", ")?;
    let mut columns = action.fields.iter().flat_map(|field| &field.columns);
    let column = columns.find(|field| field.label == column)?;
    one(column, text).err()
}

/// Read every field of an action.
pub fn read(action: &Deed, texts: &Texts) -> Result<Given, String> {
    let mut given = Given {
        most: most(texts.get(MOST).map_or("", String::as_str))?,
        ..Given::default()
    };
    given.scope.set("today", today().into());
    given.scope.set(
        "now",
        chrono::Utc::now()
            .format("%Y-%m-%dT%H:%M:%SZ")
            .to_string()
            .into(),
    );
    for field in &action.fields {
        read_one(field, texts, &mut given)?;
    }
    let none = |name: &String| given.scope.get(name).is_null();
    if !action.one_of.is_empty() && action.one_of.iter().all(none) {
        let labels: Vec<String> = (action.one_of.iter())
            .filter_map(|name| action.field(name))
            .map(|field| format!("“{}”", field.label))
            .collect();
        return Err(format!(
            "Fill in at least one of these: {}.",
            labels.join(", ")
        ));
    }
    Ok(given)
}

/// The texts again, after a person changed some of what they saw.
pub fn back(shown: &[Shown], most: usize) -> Texts {
    let mut texts = Texts::new();
    let mut rows: BTreeMap<&str, Vec<Map<String, Value>>> = BTreeMap::new();
    for one in shown {
        match &one.at {
            None => {
                texts.insert(one.field.clone(), one.text.clone());
            }
            Some((line, column)) => {
                let rows = rows.entry(&one.field).or_default();
                while rows.len() <= *line {
                    rows.push(Map::new());
                }
                if let Some(row) = rows.get_mut(*line) {
                    row.insert(column.clone(), one.text.clone().into());
                }
            }
        }
    }
    for (field, rows) in rows {
        let rows: Vec<Value> = rows.into_iter().map(Value::Object).collect();
        texts.insert(field.to_string(), Value::Array(rows).to_string());
    }
    texts.insert(MOST.to_string(), most.to_string());
    texts
}

fn most(text: &str) -> Result<usize, String> {
    if text.trim().is_empty() {
        return Ok(USUAL_MOST);
    }
    let number = text.trim().parse::<usize>().ok();
    number
        .filter(|most| (1..=HIGHEST_MOST).contains(most))
        .ok_or_else(|| format!("How many at most: write a number from 1 to {HIGHEST_MOST}."))
}

/// The value as the person knows it.
fn seen(field: &Field, value: &Value) -> String {
    match (field.kind, value) {
        (Kind::YesNo, Value::Bool(yes)) => if *yes { "Yes" } else { "No" }.into(),
        (Kind::Choice, _) => {
            let text = text_of(value);
            let choice = field.choices.iter().find(|choice| choice.value == text);
            choice.map_or(text, |choice| choice.label.clone())
        }
        (Kind::Time, _) => {
            let text = text_of(value).replacen('T', " ", 1);
            // `2026-11-01 01:30:00-05:00` stays whole.
            let short = text.strip_suffix(":00").filter(|short| short.len() == 16);
            short.map(String::from).unwrap_or(text)
        }
        _ => text_of(value),
    }
}

/// One plain value. `None`: the field is empty and may be.
pub fn one(field: &Field, text: &str) -> Result<Option<Value>, String> {
    let label = &field.label;
    let text = text.trim();
    if text.is_empty() {
        return if field.required {
            Err(format!("{label}: this field is empty."))
        } else {
            Ok(None)
        };
    }
    if text.chars().count() > MAX_TEXT {
        return Err(format!("{label}: the text is too long."));
    }
    let single = |text: &str| {
        if text.lines().nth(1).is_some() {
            return Err(format!("{label}: write it on one line."));
        }
        Ok(text.to_string())
    };
    let unclear = |problem: values::Unclear| format!("{label}: {}", problem.why);
    let nothing = || format!("{label}: “{text}” is no value.");
    let value = match field.kind {
        Kind::Long => Value::String(text.into()),
        Kind::Text | Kind::File | Kind::Folder => single(text)?.into(),
        Kind::Email => email(label, text)?.into(),
        Kind::Amount => {
            let money = values::amount(text, Style::default())
                .map_err(unclear)?
                .ok_or_else(nothing)?;
            let euro = label.contains("EUR") && money.currencies.contains(&"EUR");
            if !money.currencies.is_empty() && !euro {
                return Err(format!(
                    "{label}: write the amount without a currency. The app uses its own."
                ));
            }
            decimal(money.amount).ok_or_else(nothing)?
        }
        Kind::Number | Kind::Percent => {
            let bare = match field.kind {
                Kind::Percent => text.trim_end_matches('%').trim_end(),
                _ => text,
            };
            let money = values::amount(bare, Style::default())
                .map_err(unclear)?
                .filter(|money| money.currencies.is_empty())
                .ok_or_else(nothing)?;
            decimal(money.amount).ok_or_else(nothing)?
        }
        Kind::Whole => {
            let whole = values::whole(text, Style::default()).map_err(unclear)?;
            decimal(whole.ok_or_else(nothing)?).ok_or_else(nothing)?
        }
        Kind::Date => {
            let day = values::date(text, Style::default()).map_err(unclear)?;
            let day = day.ok_or_else(nothing)?;
            day.format("%Y-%m-%d").to_string().into()
        }
        Kind::Time => time(label, text)?.into(),
        Kind::YesNo => {
            let yes = values::yes_no(text).map_err(unclear)?;
            Value::Bool(yes.ok_or_else(nothing)?)
        }
        Kind::Choice => choice(field, text)?.into(),
        Kind::Country => {
            let code = text.to_uppercase();
            if code.len() != 2 || !code.bytes().all(|b| b.is_ascii_uppercase()) {
                return Err(format!(
                    "{label}: write two letters, such as BE, not “{text}”."
                ));
            }
            code.into()
        }
        Kind::Currency => {
            let code = values::currency(text).map_err(unclear)?;
            code.ok_or_else(nothing)?.into()
        }
        Kind::Host => host(field, text)?.into(),
        Kind::Site => {
            let text = single(text)?;
            let bare = text
                .split_once("://")
                .map_or(text.as_str(), |(_, rest)| rest);
            let host = bare.split('/').next().unwrap_or("");
            if !host.contains('.') {
                return Err(format!("{label}: “{text}” is not the address of a site."));
            }
            text.into()
        }
        Kind::Lines | Kind::Pairs => return Err(format!("{label}: this is a list.")),
    };
    Ok(Some(value))
}

fn decimal(amount: values::Decimal) -> Option<Value> {
    number(&amount.to_string())
}

fn email(label: &str, text: &str) -> Result<String, String> {
    let (name, host) = text.split_once('@').unwrap_or(("", ""));
    let odd = |c: char| c.is_whitespace() || c.is_control() || "<>,;\"()".contains(c);
    if name.is_empty() || !host.contains('.') || host.contains('@') || text.contains(odd) {
        return Err(format!("{label}: “{text}” is not one email address."));
    }
    Ok(text.to_string())
}

fn host(field: &Field, text: &str) -> Result<String, String> {
    let label = &field.label;
    let host = crate::keys::clean_host(text).map_err(|why| format!("{label}: {why}"))?;
    let under = &field.under;
    if !under.is_empty() && !host.ends_with(&format!(".{under}")) {
        return Err(format!("{label}: the address must end with .{under}."));
    }
    Ok(host)
}

fn choice(field: &Field, text: &str) -> Result<String, String> {
    let key = values::alike(text);
    let same = |one: &str| values::alike(one) == key;
    let found = field.choices.iter().find(|choice| {
        same(&choice.value) || same(&choice.label) || choice.also.iter().any(|one| same(one))
    });
    found.map(|choice| choice.value.clone()).ok_or_else(|| {
        let all: Vec<&str> = field.choices.iter().map(|one| one.label.as_str()).collect();
        format!(
            "{}: “{text}” is not one of these: {}.",
            field.label,
            all.join(", ")
        )
    })
}

/// A day with a time on the clock of this computer. When the clock is set back,
/// it shows an hour twice: only then the text says which of the two it is.
fn time(label: &str, text: &str) -> Result<String, String> {
    use chrono::LocalResult;
    const KEPT: &str = "%Y-%m-%dT%H:%M:%S";
    const EXACT: &str = "%Y-%m-%dT%H:%M:%S%:z";
    if let Ok(exact) = chrono::DateTime::parse_from_rfc3339(&text.replacen(' ', "T", 1)) {
        let here = exact.with_timezone(&chrono::Local);
        let twice = here.naive_local().and_local_timezone(chrono::Local);
        let kept = match twice {
            LocalResult::Ambiguous(..) => EXACT,
            _ => KEPT,
        };
        return Ok(here.format(kept).to_string());
    }
    let spaced = text.replacen('T', " ", 1);
    let (day, hour) = spaced
        .trim()
        .rsplit_once(' ')
        .ok_or_else(|| format!("{label}: write the day and the time, such as 2026-12-28 14:00."))?;
    let hour = ["%H:%M", "%H:%M:%S"]
        .iter()
        .find_map(|format| chrono::NaiveTime::parse_from_str(hour, format).ok())
        .ok_or_else(|| format!("{label}: “{hour}” is not a time such as 14:00."))?;
    let day = values::date(day, Style::default())
        .map_err(|problem| format!("{label}: {}", problem.why))?
        .ok_or_else(|| format!("{label}: the day is missing."))?;
    let time = day.and_time(hour);
    match time.and_local_timezone(chrono::Local) {
        LocalResult::Single(_) => Ok(time.format(KEPT).to_string()),
        LocalResult::None => Err(format!("{label}: the clock skips this time on that day.")),
        LocalResult::Ambiguous(first, second) => {
            let shown = |one: chrono::DateTime<chrono::Local>| {
                one.format(EXACT).to_string().replacen('T', " ", 1)
            };
            Err(format!(
                "{label}: the clock shows this time twice on that day, because it is set back. Write {} for the first one or {} for the second one.",
                shown(first),
                shown(second)
            ))
        }
    }
}

fn json(label: &str, text: &str) -> Result<Value, String> {
    let bare = crate::data::fenced(text).unwrap_or(text).trim();
    serde_json::from_str(bare).map_err(|_| {
        format!(
            "{label}: this is not a list that can be read. Use the output of a list or table step."
        )
    })
}

/// The rows of a list. The columns can be named as in the form or as people
/// see them: "description" or "Description".
fn lines(field: &Field, text: &str, shown: &mut Vec<Shown>) -> Result<Option<Value>, String> {
    let label = &field.label;
    if text.trim().is_empty() {
        return if field.required {
            Err(format!("{label}: at least one line is needed."))
        } else {
            Ok(None)
        };
    }
    let rows = match json(label, text)? {
        Value::Array(rows) => rows,
        row @ Value::Object(_) => vec![row],
        _ => return Err(format!("{label}: this is not a list of lines.")),
    };
    if rows.len() > MAX_LINES {
        return Err(format!("{label}: there are more than {MAX_LINES} lines."));
    }
    let mut out = Vec::new();
    for row in &rows {
        let row = (row.as_object())
            .ok_or_else(|| format!("{label}: every line needs values with names."))?;
        if row.values().all(|value| text_of(value).trim().is_empty()) {
            continue;
        }
        let line = out.len();
        let mut read = Map::new();
        for column in &field.columns {
            let keys = [&column.name, &column.label].map(|name| crate::data::column_key(name));
            let given = row
                .iter()
                .find(|(name, _)| keys.contains(&crate::data::column_key(name)))
                .map_or(String::new(), |(_, value)| text_of(value));
            let value = one(column, &or_default(&given, column))
                .map_err(|why| format!("{label}, line {}: {why}", line + 1))?;
            if let Some(value) = value {
                shown.push(Shown {
                    field: field.name.clone(),
                    at: Some((line, column.name.clone())),
                    label: format!("Line {}, {}", line + 1, column.label),
                    text: seen(column, &value),
                });
                read.insert(column.name.clone(), value);
            }
        }
        out.push(Value::Object(read));
    }
    if out.is_empty() && field.required {
        return Err(format!("{label}: at least one line is needed."));
    }
    Ok((!out.is_empty()).then_some(Value::Array(out)))
}

/// Values with names that only the person knows, one row or several.
fn pairs(field: &Field, text: &str, shown: &mut Vec<Shown>) -> Result<Option<Value>, String> {
    let label = &field.label;
    if text.trim().is_empty() {
        return if field.required {
            Err(format!("{label}: at least one value is needed."))
        } else {
            Ok(None)
        };
    }
    let rows = match json(label, text)? {
        Value::Array(rows) => rows,
        row => vec![row],
    };
    if rows.len() > MAX_LINES {
        return Err(format!("{label}: there are more than {MAX_LINES} rows."));
    }
    let several = rows.len() > 1;
    let mut out = Vec::new();
    for (line, row) in rows.iter().enumerate() {
        let row = (row.as_object())
            .ok_or_else(|| format!("{label}: every value needs the name of its column."))?;
        let mut read = Map::new();
        for (name, value) in row {
            if matches!(value, Value::Object(_) | Value::Array(_)) {
                return Err(format!("{label}: “{name}” holds a list, not one value."));
            }
            let text = text_of(value);
            if name.trim().is_empty() || text.trim().is_empty() {
                continue;
            }
            shown.push(Shown {
                field: field.name.clone(),
                at: Some((line, name.clone())),
                label: if several {
                    format!("Row {}, {name}", line + 1)
                } else {
                    name.clone()
                },
                text: text.clone(),
            });
            read.insert(name.clone(), text.into());
        }
        if !read.is_empty() {
            out.push(Value::Object(read));
        }
    }
    if out.is_empty() && field.required {
        return Err(format!("{label}: at least one value is needed."));
    }
    Ok((!out.is_empty()).then_some(Value::Array(out)))
}

impl Ids {
    /// Whether a text is a number of the app and not a name.
    pub fn is(self, text: &str) -> bool {
        let text = text.trim();
        let digits = !text.is_empty() && text.bytes().all(|b| b.is_ascii_digit());
        let bare: String = text.chars().filter(|c| *c != '-').collect();
        let hex = bare.len() == 32 && bare.bytes().all(|b| b.is_ascii_hexdigit());
        match self {
            Self::Number => digits,
            Self::Uuid => hex && text.len() == 36,
            Self::Hex => hex,
            Self::Code => {
                let sign = |b: u8| b.is_ascii_uppercase() || b.is_ascii_digit() || b == b'_';
                text.contains('_') && text.bytes().all(sign)
            }
            Self::Long => {
                let sign = |b: u8| b.is_ascii_alphanumeric() || b"-_=".contains(&b);
                digits && text.len() >= 10 || text.len() >= 30 && text.bytes().all(sign)
            }
        }
    }

    /// The number as the app wants it.
    pub fn value(self, text: &str) -> Value {
        let text = text.trim();
        match self {
            Self::Number => text
                .parse::<i64>()
                .map_or_else(|_| text.into(), Value::from),
            _ => text.into(),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::super::catalog::app;
    use super::*;
    use serde_json::json;

    fn texts(values: Value) -> Texts {
        let all = values.as_object().unwrap().iter();
        all.map(|(name, value)| (name.clone(), text_of(value)))
            .collect()
    }

    fn invoice() -> &'static Deed {
        app("odoo").unwrap().action("create-invoice-draft").unwrap()
    }

    #[test]
    fn values_of_earlier_steps_go_into_lines_as_text() {
        let vars = HashMap::from([
            (
                "node.a.output".to_string(),
                "Say \"hi\"\nand go".to_string(),
            ),
            (
                "node.b.output".to_string(),
                "[{\"Description\":\"A\",\"Price without tax, for one\":\"3\"}]".to_string(),
            ),
        ]);
        let fields = texts(json!({
            "customer": "7",
            "lines": "[{\"description\":\"{{node.a.output}}\",\"price\":\"9.50\"}]",
        }));
        let made = render(invoice(), &fields, &vars).unwrap();
        let given = read(invoice(), &made);
        // A line break cannot stand in a text of one line.
        assert!(given.unwrap_err().contains("line 1: Description"));

        let fields = texts(json!({"customer": "7", "lines": "{{node.b.output}}"}));
        let made = render(invoice(), &fields, &vars).unwrap();
        let given = read(invoice(), &made).unwrap();
        assert_eq!(
            given.scope.get("lines"),
            &json!([{"description": "A", "quantity": 1, "price": 3}])
        );
        let labels: Vec<_> = given.shown.iter().map(|one| one.label.as_str()).collect();
        assert_eq!(
            labels,
            [
                "Customer",
                "Line 1, Description",
                "Line 1, Quantity",
                "Line 1, Price without tax, for one"
            ]
        );
    }

    #[test]
    fn what_a_person_changed_is_read_again() {
        let given = read(
            invoice(),
            &texts(json!({"customer": "Bakery", "date": "24 December 2026",
                "lines": "[{\"description\":\"A\",\"price\":\"3\"},{\"description\":\"B\",\"price\":\"4.50\"}]"})),
        )
        .unwrap();
        let mut shown = given.shown.clone();
        let price = shown
            .iter_mut()
            .find(|one| one.label.starts_with("Line 2, Price"));
        price.unwrap().text = "5,25".into();
        let again = read(invoice(), &back(&shown, given.most)).unwrap();
        assert_eq!(again.scope.get("lines")[1]["price"], json!(5.25));
        assert_eq!(again.scope.get("date"), &json!("2026-12-24"));
        assert_eq!(again.scope.get("customer"), &json!("Bakery"));
    }

    #[test]
    fn unclear_values_are_never_guessed() {
        let problem = |field: &str, text: &str| {
            let mut all = texts(
                json!({"customer": "7", "lines": "[{\"description\":\"A\",\"price\":\"3\"}]"}),
            );
            all.insert(field.into(), text.into());
            read(invoice(), &all).unwrap_err()
        };
        assert!(problem("date", "03/04/2026").contains("can mean"));
        assert!(problem("customer", " ").contains("Customer: this field is empty"));
        assert!(problem("lines", "[]").contains("at least one line"));
        assert!(problem("lines", "three hours").contains("not a list"));
        let dollars = "[{\"description\":\"A\",\"price\":\"$ 3\"}]";
        assert!(problem("lines", dollars).contains("without a currency"));
        let thousand = "[{\"description\":\"A\",\"price\":\"1.234\"}]";
        assert!(problem("lines", thousand).contains("can mean"));
        assert!(problem("most", "5000").contains("from 1 to 1000"));
    }

    #[test]
    fn every_kind_of_field_is_read_strictly() {
        let field = |kind: Kind| Field {
            name: "x".into(),
            label: "X".into(),
            help: String::new(),
            kind,
            required: true,
            default: String::new(),
            example: String::new(),
            under: "pipedrive.com".into(),
            finds: None,
            choices: Vec::new(),
            columns: Vec::new(),
        };
        let ok = |kind: Kind, text: &str| one(&field(kind), text).unwrap().unwrap();
        let no = |kind: Kind, text: &str| one(&field(kind), text).unwrap_err();
        assert_eq!(
            ok(Kind::Time, "2026-12-28 14:00"),
            json!("2026-12-28T14:00:00")
        );
        assert!(no(Kind::Time, "2026-12-28").contains("day and the time"));
        assert_eq!(ok(Kind::Country, "be"), json!("BE"));
        assert!(no(Kind::Country, "Belgium").contains("two letters"));
        assert_eq!(ok(Kind::Percent, "5,5 %"), json!(5.5));
        assert_eq!(
            ok(Kind::Host, "https://my-company.pipedrive.com/deals"),
            json!("my-company.pipedrive.com")
        );
        assert!(no(Kind::Host, "pipedrive.com.example.net").contains("end with"));
        assert!(no(Kind::Email, "a@b.be, c@d.be").contains("one email"));
        assert_eq!(ok(Kind::Whole, "512"), json!(512));
        assert!(Ids::Number.is("4201") && !Ids::Number.is("Bakery 4201"));
        assert!(Ids::Code.is("GB_STANDARD") && !Ids::Code.is("STANDARD"));
        assert!(!Ids::Long.is("Einkaufslisteprivat"));
        assert!(Ids::Uuid.is("e9066f04-8cc7-4616-93f8-ac9ecc8479c8"));
    }
}
