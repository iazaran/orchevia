//! Puts values into the requests of the list of apps. A text such as `{name}`
//! alone becomes the value itself, with its kind; inside other words it becomes
//! text. What has no value is left out, with everything that only it was for.

use serde_json::{Map, Value};
use std::collections::HashMap;

/// The values by name: `name`, `settings.address`, `first.site`, `line.price`.
#[derive(Debug, Clone, Default)]
pub struct Scope(HashMap<String, Value>);

impl Scope {
    pub fn set(&mut self, name: impl Into<String>, value: Value) {
        self.0.insert(name.into(), value);
    }

    /// Take over the values of another one.
    pub fn extend(&mut self, other: &Self) {
        for (name, value) in &other.0 {
            self.0.insert(name.clone(), value.clone());
        }
    }

    pub fn get(&self, name: &str) -> &Value {
        self.0.get(name).unwrap_or(&Value::Null)
    }

    /// There, and not a no.
    fn says_yes(&self, name: &str) -> bool {
        !is_empty(self.get(name)) && *self.get(name) != Value::Bool(false)
    }

    pub fn wants(&self, names: &Value) -> bool {
        match names {
            Value::String(name) => name.is_empty() || self.says_yes(name),
            Value::Array(names) => (names.iter())
                .filter_map(Value::as_str)
                .any(|name| self.says_yes(name)),
            _ => false,
        }
    }
}

pub fn is_empty(value: &Value) -> bool {
    match value {
        Value::Null => true,
        Value::String(text) => text.trim().is_empty(),
        Value::Array(all) => all.is_empty(),
        _ => false,
    }
}

/// A value as a text without quotes.
pub fn text_of(value: &Value) -> String {
    match value {
        Value::String(text) => text.clone(),
        Value::Null => String::new(),
        other => other.to_string(),
    }
}

/// The parts of a text: words, and the names between braces.
fn parts(text: &str) -> Vec<(bool, &str)> {
    let mut found = Vec::new();
    let mut rest = text;
    while let Some((before, after)) = rest.split_once('{') {
        let Some((name, behind)) = after.split_once('}') else {
            break;
        };
        found.push((false, before));
        found.push((true, name));
        rest = behind;
    }
    found.push((false, rest));
    found.retain(|(named, part)| *named || !part.is_empty());
    found
}

/// Every name that a request uses, with its filter.
pub fn names_in(value: &Value, found: &mut Vec<String>) {
    match value {
        Value::String(text) => found.extend(
            (parts(text).into_iter())
                .filter(|(named, _)| *named)
                .map(|(_, name)| name.to_string()),
        ),
        Value::Array(all) => all.iter().for_each(|one| names_in(one, found)),
        Value::Object(all) => {
            for (key, one) in all {
                match (key.as_str(), one) {
                    ("$if", Value::String(name)) => found.push(name.clone()),
                    ("$if", Value::Array(names)) => {
                        found.extend(names.iter().filter_map(Value::as_str).map(String::from));
                    }
                    ("$each" | "$cells", Value::String(name)) => found.push(name.clone()),
                    ("columns", Value::String(name)) if all.contains_key("$cells") => {
                        found.push(format!("first.{name}"));
                    }
                    ("$join", _) => {}
                    _ => names_in(one, found),
                }
            }
        }
        _ => {}
    }
}

fn segments(text: &str) -> String {
    let parts: Vec<String> = text
        .split(['/', '\\'])
        .map(str::trim)
        .filter(|part| !part.is_empty() && *part != ".")
        .map(crate::web_request::percent)
        .collect();
    parts.join("/")
}

fn html(text: &str) -> String {
    let safe = text
        .replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;");
    safe.lines().collect::<Vec<_>>().join("<br>")
}

/// The clock of this computer, from a text such as `2026-12-28T14:00:00`.
fn local_time(text: &str) -> Option<chrono::DateTime<chrono::Local>> {
    let naive = chrono::NaiveDateTime::parse_from_str(text, "%Y-%m-%dT%H:%M:%S").ok()?;
    naive.and_local_timezone(chrono::Local).earliest()
}

/// A time that can say which of two it is, when the clock shows it twice.
fn exact_time(text: &str) -> Option<chrono::DateTime<chrono::Utc>> {
    if let Ok(exact) = chrono::DateTime::parse_from_rfc3339(text) {
        return Some(exact.to_utc());
    }
    let naive = chrono::NaiveDateTime::parse_from_str(text, UTC).ok()?;
    let here = naive.and_local_timezone(chrono::Local).single()?;
    Some(here.to_utc())
}

/// The first and the last moment of a day on the clock of this computer.
fn moment(day: &str, last: bool) -> Option<chrono::DateTime<chrono::Local>> {
    local_time(&format!(
        "{day}T{}",
        if last { "23:59:59" } else { "00:00:00" }
    ))
}

const UTC: &str = "%Y-%m-%dT%H:%M:%S";

fn through(filter: &str, value: &Value) -> Result<Value, String> {
    let text = text_of(value);
    let day = |last: bool| {
        moment(&text, last).ok_or_else(|| format!("“{text}” is not a day on this computer."))
    };
    let made = match filter {
        "text" => text,
        "lower" => text.to_lowercase(),
        "html" => html(&text),
        "path" => segments(&text),
        // A folder in front of a name, or nothing.
        "folder" => match segments(&text) {
            folder if folder.is_empty() => folder,
            folder => format!("{folder}/"),
        },
        "site" => {
            let text = crate::workflow::percent_decode(&text).unwrap_or(text);
            let bare = text
                .split_once("://")
                .map_or(text.as_str(), |(_, rest)| rest);
            let bare = bare.split(['?', '#']).next().unwrap_or("");
            let (host, path) = bare.split_once('/').unwrap_or((bare, ""));
            // Only the name of the site counts, not a page or a library in it.
            let names: Vec<&str> = path.split('/').filter(|part| !part.is_empty()).collect();
            let host = crate::keys::clean_host(host)?;
            match names.as_slice() {
                [] => host,
                [first, name, ..] => {
                    format!("{host}:/{}/{}", segments(first), segments(name))
                }
                [one] => format!("{host}:/{}", segments(one)),
            }
        }
        "start" => format!("{text}T00:00:00"),
        "dayStart" => day(false)?
            .to_utc()
            .format("%Y-%m-%dT%H:%M:%SZ")
            .to_string(),
        "dayEnd" => day(true)?.to_utc().format("%Y-%m-%dT%H:%M:%SZ").to_string(),
        "unix" => day(false)?.timestamp().to_string(),
        "stamp" => day(false)?.format("%Y-%m-%dT%H:%M:%S%.3f%:z").to_string(),
        "utc" => exact_time(&text)
            .ok_or_else(|| format!("“{text}” is not a time on this computer."))?
            .format(UTC)
            .to_string(),
        other => return Err(format!("The list of apps uses an unknown word: {other}.")),
    };
    Ok(Value::String(made))
}

/// The value of `name` or `name|filter`. `None` when it is empty.
pub fn named(name: &str, scope: &Scope) -> Result<Option<Value>, String> {
    // As an earlier try sent it, wherever this computer is now.
    if let Some(sent) = scope.0.get(name).filter(|_| name.contains('|')) {
        return Ok(Some(sent.clone()));
    }
    let (name, filter) = name.split_once('|').unwrap_or((name, ""));
    let value = scope.get(name);
    if is_empty(value) {
        return Ok(None);
    }
    if filter.is_empty() {
        return Ok(Some(value.clone()));
    }
    through(filter, value).map(Some)
}

fn fill_text(text: &str, scope: &Scope) -> Result<Option<Value>, String> {
    let parts = parts(text);
    if let [(true, name)] = parts.as_slice() {
        return named(name, scope);
    }
    let mut out = String::new();
    for (is_name, part) in parts {
        if !is_name {
            out.push_str(part);
            continue;
        }
        let Some(value) = named(part, scope)? else {
            return Ok(None);
        };
        out.push_str(&text_of(&value));
    }
    Ok(Some(Value::String(out)))
}

/// `value` with everything filled in. `None`: nothing is left of it.
pub fn fill(value: &Value, scope: &Scope) -> Result<Option<Value>, String> {
    match value {
        Value::String(text) => fill_text(text, scope),
        Value::Array(all) => {
            let mut out = Vec::new();
            for one in all {
                out.extend(fill(one, scope)?);
            }
            Ok((!out.is_empty() || all.is_empty()).then_some(Value::Array(out)))
        }
        Value::Object(all) => fill_object(all, scope),
        other => Ok(Some(other.clone())),
    }
}

fn fill_object(all: &Map<String, Value>, scope: &Scope) -> Result<Option<Value>, String> {
    if let Some(names) = all.get("$if") {
        let way = if scope.wants(names) { "then" } else { "else" };
        return all.get(way).map_or(Ok(None), |way| fill(way, scope));
    }
    if let Some(Value::Array(ways)) = all.get("$or") {
        for way in ways {
            if let found @ Some(_) = fill(way, scope)? {
                return Ok(found);
            }
        }
        return Ok(None);
    }
    if let Some(inside) = all.get("$json") {
        let filled = fill(inside, scope)?;
        return Ok(filled.map(|value| Value::String(value.to_string())));
    }
    if let (Some(between), Some(of)) = (all.get("$join"), all.get("of")) {
        let Some(Value::Array(found)) = fill(of, scope)? else {
            return Ok(None);
        };
        let texts: Vec<String> = found.iter().map(text_of).collect();
        return Ok(Some(Value::String(texts.join(&text_of(between)))));
    }
    if let (Some(Value::String(name)), Some(item)) = (all.get("$each"), all.get("as")) {
        let mut out = Vec::new();
        for row in scope.get(name).as_array().into_iter().flatten() {
            let mut inner = scope.clone();
            for (column, value) in row.as_object().into_iter().flatten() {
                inner.set(format!("line.{column}"), value.clone());
            }
            out.extend(fill(item, &inner)?);
        }
        return Ok((!out.is_empty()).then_some(Value::Array(out)));
    }
    if let (Some(Value::String(name)), Some(Value::String(columns))) =
        (all.get("$cells"), all.get("columns"))
    {
        return cells(scope.get(name), scope.get(&format!("first.{columns}"))).map(Some);
    }
    let mut out = Map::new();
    let mut left_out = false;
    for (name, one) in all {
        match fill(one, scope)? {
            Some(value) => {
                out.insert(name.clone(), value);
            }
            None => left_out = true,
        }
    }
    Ok((!out.is_empty() || !left_out).then_some(Value::Object(out)))
}

/// Values with names as the cells of a table, in the order of its columns.
fn cells(rows: &Value, columns: &Value) -> Result<Value, String> {
    let columns: Vec<String> = (columns.as_array().into_iter().flatten())
        .map(text_of)
        .collect();
    let mut out = Vec::new();
    let one = std::slice::from_ref(rows);
    for row in rows.as_array().map_or(one, Vec::as_slice) {
        let row = row.as_object().ok_or("The values are not a row.")?;
        let mut cells = vec![Value::String(String::new()); columns.len()];
        for (name, value) in row {
            let key = crate::values::alike(name);
            let at = columns
                .iter()
                .position(|column| crate::values::alike(column) == key);
            let cell = at.and_then(|at| cells.get_mut(at)).ok_or_else(|| {
                format!(
                    "The table has no column “{name}”. Its columns are: {}.",
                    columns.join(", ")
                )
            })?;
            *cell = cell_of(value);
        }
        out.push(Value::Array(cells));
    }
    Ok(Value::Array(out))
}

/// A number stays one, and no text becomes a formula.
fn cell_of(value: &Value) -> Value {
    let text = text_of(value);
    let plain = text.trim();
    let digits = plain.trim_start_matches('-');
    let kept_as_text = digits.len() > 1 && digits.starts_with('0') && !digits.starts_with("0.")
        || digits.len() > 15;
    if !kept_as_text && crate::values::Decimal::plain(plain).is_some() {
        if let Some(number) = number(plain) {
            return number;
        }
    }
    Value::String(crate::data::no_formula(text))
}

/// A decimal text as a number that a program reads.
pub fn number(plain: &str) -> Option<Value> {
    if let Ok(whole) = plain.parse::<i64>() {
        return Some(whole.into());
    }
    let number: f64 = plain.parse().ok()?;
    serde_json::Number::from_f64(number).map(Value::Number)
}

/// The path of an address: a value in it never adds a step or a question.
pub fn fill_path(value: &Value, scope: &Scope) -> Result<String, String> {
    if let Value::Object(all) = value {
        let way = all.get("$if").is_some_and(|names| scope.wants(names));
        let way = all.get(if way { "then" } else { "else" });
        return way.map_or(Err("The list of apps has no address here.".into()), |way| {
            fill_path(way, scope)
        });
    }
    let text = value.as_str().unwrap_or("");
    let mut out = String::new();
    for (is_name, part) in parts(text) {
        if !is_name {
            out.push_str(part);
            continue;
        }
        let value = named(part, scope)?.map(|value| text_of(&value));
        // These filters write the path themselves.
        let raw = ["|path", "|folder", "|site"]
            .iter()
            .any(|end| part.ends_with(end));
        match value {
            Some(value) if raw => out.push_str(&value),
            Some(value) => {
                let safe = crate::web_request::percent(value.trim());
                if safe == "." || safe == ".." {
                    return Err(format!("“{value}” cannot stand in an address."));
                }
                out.push_str(&safe);
            }
            None => {}
        }
    }
    Ok(out)
}

// -- Reading an answer -------------------------------------------------------------

/// Everything at a place such as `items/*/name`. `*` is each one of a list, `.`
/// the value itself. A step into a list by a name takes its first one.
pub fn look<'a>(value: &'a Value, path: &str) -> Vec<&'a Value> {
    let mut found = vec![value];
    for step in path
        .split('/')
        .filter(|step| !step.is_empty() && *step != ".")
    {
        found = (found.into_iter())
            .flat_map(|one| -> Vec<&'a Value> {
                match (one, step) {
                    (Value::Array(all), "*") => all.iter().collect(),
                    (Value::Object(all), "*") => all.values().collect(),
                    (Value::Array(all), step) => match step.parse::<usize>() {
                        Ok(at) => all.get(at).into_iter().collect(),
                        Err(_) => all
                            .first()
                            .and_then(|one| one.get(step))
                            .into_iter()
                            .collect(),
                    },
                    (Value::Object(all), step) => all.get(step).into_iter().collect(),
                    _ => Vec::new(),
                }
            })
            .collect();
    }
    found
}

/// The one value at a place; nothing is `null`.
pub fn at<'a>(value: &'a Value, path: &str) -> &'a Value {
    look(value, path).into_iter().next().unwrap_or(&Value::Null)
}

/// The first of several places that has a plain value.
pub fn first_at(value: &Value, places: &[String]) -> Value {
    for place in places {
        let (path, filter) = place.split_once('|').unwrap_or((place, ""));
        // `.` is for an answer that is only the number.
        let found = at(value, path);
        // Airtable field names depend on the table. Keep them with their values.
        if filter == "json" && found.is_object() {
            return Value::String(found.to_string());
        }
        if is_empty(found) || matches!(found, Value::Object(_) | Value::Array(_)) {
            continue;
        }
        return shown(found, filter, value);
    }
    Value::Null
}

/// Currencies whose smallest part is a hundredth. For others nobody guesses.
const IN_CENTS: &str = "EUR USD GBP CHF CAD AUD NZD SEK NOK DKK PLN CZK RON BGN";

fn shown(found: &Value, filter: &str, whole: &Value) -> Value {
    let text = text_of(found);
    let made = match filter {
        "upper" => text.to_uppercase(),
        // A fixed Todoist time is UTC. Calculate its calendar day in the
        // task's zone. Full-day dates and floating times already use that day.
        "todoistDay" => {
            let zone = at(whole, "due/timezone")
                .as_str()
                .and_then(|name| name.parse::<chrono_tz::Tz>().ok());
            let instant = chrono::DateTime::parse_from_rfc3339(&text).ok();
            instant.zip(zone).map_or(text, |(instant, zone)| {
                instant.with_timezone(&zone).date_naive().to_string()
            })
        }
        // Todoist numbers the highest priority 4 in its API, P1 in its app.
        "todoistPriority" => match found.as_u64() {
            Some(n @ 1..=4) => format!("P{}", 5 - n),
            _ => String::new(),
        },
        "taskState" => match found.as_bool() {
            Some(true) => "completed".into(),
            Some(false) => "open".into(),
            None => String::new(),
        },
        "local" => {
            // Some apps leave the zone out and mean UTC.
            let bare: String = text.chars().take(19).collect();
            chrono::DateTime::parse_from_rfc3339(&text)
                .map(|time| time.to_utc())
                .or_else(|_| {
                    chrono::NaiveDateTime::parse_from_str(&bare, UTC).map(|time| time.and_utc())
                })
                .map_or(text, |time| {
                    let time = time.with_timezone(&chrono::Local);
                    time.format("%Y-%m-%d %H:%M").to_string()
                })
        }
        "unixDay" => found
            .as_i64()
            .and_then(|seconds| chrono::DateTime::from_timestamp(seconds, 0))
            .map_or(String::new(), |time| {
                let time = time.with_timezone(&chrono::Local);
                time.format("%Y-%m-%d").to_string()
            }),
        // The app gives a day and how many days later something is due.
        later if later.starts_with("plusDays:") => {
            let days = text_of(at(whole, later.trim_start_matches("plusDays:")));
            let day: String = text.chars().take(10).collect();
            let day = chrono::NaiveDate::parse_from_str(&day, "%Y-%m-%d").ok();
            let due = (day.zip(days.trim().parse().ok()))
                .and_then(|(day, days)| day.checked_add_days(chrono::Days::new(days)));
            due.map_or(String::new(), |due| due.to_string())
        }
        "cents" => {
            let currency = text_of(at(whole, "currency")).to_uppercase();
            let known = IN_CENTS.split(' ').any(|one| one == currency);
            match found.as_i64().filter(|_| known) {
                Some(cents) => format!(
                    "{}{}.{:02}",
                    if cents < 0 { "-" } else { "" },
                    cents.unsigned_abs() / 100,
                    cents.unsigned_abs() % 100
                ),
                None => String::new(),
            }
        }
        _ => return found.clone(),
    };
    Value::String(made)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn scope(values: Value) -> Scope {
        let mut scope = Scope::default();
        for (name, value) in values.as_object().unwrap() {
            scope.set(name.clone(), value.clone());
        }
        scope
    }

    #[test]
    fn todoist_days_keep_floating_dates_and_use_the_tasks_own_zone() {
        let day = |date: &str, timezone: Option<&str>| {
            let task = json!({"due":{"date":date,"timezone":timezone}});
            first_at(&task, &["due/date|todoistDay".to_string()])
        };
        assert_eq!(day("2026-12-31", None), "2026-12-31");
        assert_eq!(
            day("2026-12-31T23:30:00.000000", None),
            "2026-12-31T23:30:00.000000"
        );
        assert_eq!(
            day("2026-12-31T23:30:00.000000Z", Some("Europe/Paris")),
            "2027-01-01"
        );
        assert_eq!(
            day("2026-07-01T04:30:00Z", Some("America/New_York")),
            "2026-07-01"
        );
    }

    #[test]
    fn values_keep_their_kind_and_empty_ones_leave_no_trace() {
        let scope = scope(json!({
            "name": "Bakery \"Sun\"", "count": 2, "done": false, "empty": "",
            "lines": [{"text": "A", "price": 1.5}, {"text": "B", "price": null}],
        }));
        let made = fill(
            &json!({
                "name": "{name}",
                "count": "{count}",
                "label": "No. {count}",
                "gone": "{empty}",
                "alsoGone": "x {empty}",
                "inside": {"deep": {"gone": "{empty}"}},
                "kept": {},
                "list": ["{empty}"],
                "some": ["{empty}", "{count}"],
                "done": "{done}",
                "if": {"$if": "done", "then": 1, "else": 2},
                "either": {"$if": ["empty", "name"], "then": "yes"},
                "or": {"$or": ["{empty}", "{name}"]},
                "rows": {"$each": "lines", "as": [0, 0, {"t": "{line.text}", "p": "{line.price}"}]},
                "filter": {"$join": " and ", "of": ["a", {"$if": "empty", "then": "b"}, "c {count}"]},
                "json": {"$json": [{"v": "{name}"}]},
            }),
            &scope,
        );
        assert_eq!(
            made.unwrap().unwrap(),
            json!({
                "name": "Bakery \"Sun\"", "count": 2, "label": "No. 2", "kept": {}, "some": [2],
                "done": false, "if": 2, "either": "yes", "or": "Bakery \"Sun\"",
                "rows": [[0, 0, {"t": "A", "p": 1.5}], [0, 0, {"t": "B"}]],
                "filter": "a and c 2",
                "json": "[{\"v\":\"Bakery \\\"Sun\\\"\"}]",
            })
        );
    }

    #[test]
    fn a_value_never_leaves_its_place_in_an_address() {
        let scope = scope(json!({
            "id": "1/../2?x=1", "folder": "/Invoices/2026 A/", "name": "a#b.pdf", "none": "", "up": "..",
            "site": "https://contoso.sharepoint.com/sites/Team One/Shared%20Documents/x.aspx?a=1",
        }));
        let path = |text: &str| fill_path(&json!(text), &scope).unwrap();
        assert_eq!(
            path("/invoices/{id}/pdf"),
            "/invoices/1%2F..%2F2%3Fx%3D1/pdf"
        );
        assert_eq!(
            path("/root:/{folder|folder}{name|path}:/content"),
            "/root:/Invoices/2026%20A/a%23b.pdf:/content"
        );
        assert_eq!(path("/root:/{none|folder}{name|path}"), "/root:/a%23b.pdf");
        assert_eq!(
            path("/sites/{site|site}"),
            "/sites/contoso.sharepoint.com:/sites/Team%20One"
        );
        assert!(fill_path(&json!("/x/{up}"), &scope).is_err());
    }

    #[test]
    fn cells_follow_the_columns_and_never_become_formulas() {
        let columns = json!(["Customer", "Amount", "Zip"]);
        let rows = json!([{"amount": "120.50", "customer": "=HYPERLINK(\"x\")", "Zip": "01234"}]);
        assert_eq!(
            cells(&rows, &columns).unwrap(),
            json!([["'=HYPERLINK(\"x\")", 120.5, "01234"]])
        );
        let problem = cells(&json!([{"Price": "1"}]), &columns).unwrap_err();
        assert!(problem.contains("no column “Price”"), "{problem}");
        assert!(problem.contains("Customer, Amount, Zip"), "{problem}");
    }

    #[test]
    fn an_answer_is_read_by_its_places() {
        let answer = json!({"items": [{"a": {"b": 1}}, {"a": {"b": 2}}], "@odata.nextLink": "x",
            "currency": "eur", "cents": -1205, "time": "2026-12-28T13:00:00.0000000"});
        assert_eq!(look(&answer, "items/*/a/b"), [&json!(1), &json!(2)]);
        assert_eq!(at(&answer, "items/1/a/b"), &json!(2));
        assert_eq!(at(&answer, "items/a/b"), &json!(1));
        assert_eq!(at(&answer, "@odata.nextLink"), &json!("x"));
        assert_eq!(at(&answer, "no/thing"), &Value::Null);
        let first = |places: &[&str]| {
            let places: Vec<String> = places.iter().map(|one| one.to_string()).collect();
            first_at(&answer, &places)
        };
        assert_eq!(first(&["none", "items", "currency|upper"]), json!("EUR"));
        assert_eq!(first(&["cents|cents"]), json!("-12.05"));
        assert_eq!(first_at(&json!(42), &["0".into(), ".".into()]), json!(42));
        assert_eq!(first_at(&json!([7]), &["0".into(), ".".into()]), json!(7));
        let yen = json!({"currency": "jpy", "cents": 1200});
        assert_eq!(first_at(&yen, &["cents|cents".into()]), json!(""));
    }
}
