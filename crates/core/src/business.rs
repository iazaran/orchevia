//! Ready actions for business apps (v1.2.0): "Create a draft invoice in Odoo"
//! instead of an address and a body. What an app can do is data
//! (`src/lib/business-apps.json`); this turns it into requests.
//!
//! A step keeps only which app, which action, which connection and what is in
//! the fields. The way to the app never comes from a workflow, so a workflow
//! from somebody else cannot send a key to another place.

mod calls;
pub mod catalog;
mod connections;
mod draft;
pub mod fields;
mod fill;
mod sage;
#[cfg(test)]
pub(crate) mod tests;

pub use calls::{quick_xor_hash, values_to_keep, Done, Door, Got, Record, Seen, Trouble, MAX_FILE};
pub use catalog::{app, catalog, Again, App, Deed, Kind, SignInKind};
#[cfg(test)]
pub(crate) use connections::connect;
pub use connections::{
    check, choose_company, connected_apps, find, list, missing, remove, save, Company,
    ConnectionInfo, NewConnection, Saved,
};
pub(crate) use connections::{host_of, key_of, line, lines, rights};
pub(crate) use draft::every_line;
pub use draft::{actions_for, AppActions, MOST_LIKELY};
pub use fields::Given;
pub(crate) use fill::{text_of, Scope};
pub use sage::{
    begin as begin_sign_in, callback, cancel as cancel_sign_in, finish as finish_sign_in,
};

use crate::db::SqliteDb;
use fields::MOST;
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use std::collections::{BTreeMap, HashMap};

/// What a web step does in a business app.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct AppAction {
    /// Such as `odoo`.
    pub app: String,
    /// Such as `create-invoice-draft`.
    pub action: String,
    /// The name of the connection. For Microsoft, the address of the account.
    pub account: String,
    /// What is in the fields, with values of earlier steps. The lines of an
    /// invoice are JSON.
    pub fields: BTreeMap<String, String>,
}

const MAX_FIELD: usize = 50_000;
/// How many records a list has.
const COUNT: &str = "count";
/// What to know about a list, such as that the app has more. Often empty.
pub(crate) const NOTE: &str = "note";
/// The result as lines that a person reads, for a message.
pub(crate) const TEXT: &str = "text";
const MAX_TEXT: usize = 20_000;

/// What an action does with messages (`chats.rs`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Talk {
    /// A customer gets something.
    Sends,
    /// The person answers from now on. That stays on this computer.
    HandsOver,
    /// Conversations that are on this computer.
    Reads,
}

impl AppAction {
    pub fn known(&self) -> Option<(&'static App, &'static Deed)> {
        let app = app(&self.app)?;
        Some((app, app.action(&self.action).filter(|one| !one.hidden)?))
    }

    /// It changes something in the app. Unknown actions count as changing.
    pub fn changes(&self) -> bool {
        self.known().is_none_or(|(_, deed)| !deed.reads)
    }

    /// It puts a file on this computer.
    pub fn saves(&self) -> bool {
        self.known().is_some_and(|(_, deed)| deed.saves())
    }

    /// What it does with messages, if it works with them.
    pub(crate) fn talk(&self) -> Option<Talk> {
        let (app, deed) = self.known()?;
        (app.is_own() || app.has_messages()).then_some(match deed.id.as_str() {
            _ if deed.reads => Talk::Reads,
            "hand-over" => Talk::HandsOver,
            _ => Talk::Sends,
        })
    }

    /// "Create a draft invoice in Odoo"
    pub fn title(&self) -> String {
        match self.known() {
            Some((app, deed)) if app.is_own() => deed.name.clone(),
            Some((app, deed)) => format!("{} in {}", deed.name, app.name),
            None => "An action in an app".into(),
        }
    }

    pub fn templates(&self) -> impl Iterator<Item = &str> {
        self.fields.values().map(String::as_str)
    }

    /// The names after `node.<id>.` that later steps can use.
    pub fn gives(&self) -> Vec<String> {
        let Some((_, deed)) = self.known() else {
            return Vec::new();
        };
        let mut names: Vec<String> = deed.gives().iter().map(|one| one.name.clone()).collect();
        if deed.list.is_some() {
            names.extend([COUNT.into(), NOTE.into()]);
        }
        names.push(TEXT.into());
        names
    }
}

/// Every name that a result can have.
pub(crate) fn value_names() -> impl Iterator<Item = &'static str> {
    let names = catalog().values.iter().map(|one| one.name.as_str());
    names.chain([COUNT, NOTE, TEXT])
}

/// What such a value is called, as in `APP_VALUES` of the interface.
pub(crate) fn value_label(name: &str) -> Option<&'static str> {
    match name {
        COUNT => Some("How many it found"),
        NOTE => Some("What is missing in the list, if something is"),
        TEXT => Some("The result as a text to read"),
        _ => (catalog().values.iter())
            .find(|one| one.name == name)
            .map(|one| one.label.as_str()),
    }
}

/// Why this action cannot be saved, or what to look at. The first value says
/// whether it is only a hint. Mirrors `appActionProblems` in
/// `src/lib/business-apps.ts`.
pub fn problems(action: &AppAction) -> Vec<(bool, String)> {
    let Some(app) = app(&action.app) else {
        return vec![(
            false,
            "Choose an app. If this workflow comes from a newer Orchevia, update Orchevia first."
                .into(),
        )];
    };
    let Some((_, deed)) = action.known() else {
        return vec![(
            false,
            format!(
                "Choose what to do in {}. If this workflow comes from a newer Orchevia, update Orchevia first.",
                app.name
            ),
        )];
    };
    let mut out = Vec::new();
    if app.is_own() {
        // It has no connection: the conversation says which one it is.
    } else if action.account.trim().is_empty() {
        out.push((
            true,
            format!("Choose the connection to {} before you run this.", app.name),
        ));
    } else if action.account.contains("{{") {
        out.push((
            false,
            "The connection must be chosen in the step. It cannot come from another step.".into(),
        ));
    }
    let of_list = |name: &str| name == MOST && deed.list.is_some();
    for (name, text) in &action.fields {
        if deed.field(name).is_none() && !of_list(name) {
            out.push((
                false,
                format!("“{}” has no field “{name}”. Remove it.", deed.name),
            ));
        } else if text.chars().count() > MAX_FIELD {
            out.push((false, format!("The field “{name}” is too long.")));
        }
    }
    for field in &deed.fields {
        let text = action
            .fields
            .get(&field.name)
            .map_or("", |text| text.trim());
        let text = if text.is_empty() {
            &field.default
        } else {
            text
        };
        if text.is_empty() {
            if field.required {
                out.push((false, format!("Fill in “{}”.", field.label)));
            }
        } else if !text.contains("{{") && !text.contains("{today}") {
            // Values of other steps are read when the step runs.
            out.extend(fields::problem(field, text).map(|problem| (false, problem)));
        }
    }
    let none = |name: &String| {
        action
            .fields
            .get(name)
            .is_none_or(|text| text.trim().is_empty())
    };
    if !deed.one_of.is_empty() && deed.one_of.iter().all(none) {
        let labels: Vec<String> = (deed.one_of.iter())
            .filter_map(|name| deed.field(name))
            .map(|field| format!("“{}”", field.label))
            .collect();
        out.push((
            false,
            format!("Fill in at least one of these: {}.", labels.join(", ")),
        ));
    }
    out
}

/// Every permission that an app of Microsoft in the list asks for.
pub(crate) fn microsoft_scopes() -> Vec<&'static str> {
    let mut all: Vec<&str> = (catalog().apps.iter())
        .flat_map(|app| app.sign_in.scopes.iter().map(String::as_str))
        .collect();
    all.sort_unstable();
    all.dedup();
    all
}

/// The records of an action as the next step reads them: a list, or one thing.
pub fn output(done: &Done) -> String {
    let one = |record: &Record| {
        let parts: Vec<String> = record
            .iter()
            .map(|(name, value)| format!("{}: {value}", Value::from(name.as_str())))
            .collect();
        format!("{{{}}}", parts.join(", "))
    };
    if done.list {
        let rows: Vec<String> = done.records.iter().map(one).collect();
        if rows.is_empty() {
            return "[]".into();
        }
        return format!("[\n  {}\n]", rows.join(",\n  "));
    }
    done.records.first().map_or("{}".into(), one)
}

/// The result as lines for people: `Customer: Bakery Janssens, Total: 121.00`.
pub fn as_text(done: &Done) -> String {
    let label = |name: &str| {
        let known = catalog().values.iter().find(|one| one.name == name);
        known.map_or(name.to_string(), |one| one.label.clone())
    };
    let one = |record: &Record, between: &str| {
        let parts: Vec<String> = (record.iter())
            .filter(|(name, value)| name != "id" && !fill::is_empty(value))
            .map(|(name, value)| format!("{}: {}", label(name), fill::text_of(value)))
            .collect();
        parts.join(between)
    };
    if !done.list {
        return done
            .records
            .first()
            .map_or(String::new(), |record| one(record, "\n"));
    }
    if done.records.is_empty() {
        return "Nothing found.".into();
    }
    let mut lines = Vec::new();
    let mut length = 0;
    for record in &done.records {
        let line = one(record, ", ");
        length += line.chars().count() + 1;
        if length > MAX_TEXT {
            lines.push(format!("And {} more.", done.records.len() - lines.len()));
            return lines.join("\n");
        }
        lines.push(line);
    }
    if done.more {
        lines.push("There are more in the app.".into());
    }
    lines.join("\n")
}

/// What a person has to know about a result. A list that is not whole says so.
pub fn note_of(app: &App, done: &Done) -> String {
    if !done.more {
        return done.note.clone();
    }
    let more = format!(
        "{} has more. These are the first {}.",
        app.name,
        done.records.len()
    );
    format!("{}\n{more}", done.note).trim().to_string()
}

/// The values of a result by name, as far as the action promises them. A list
/// has them only when it has one thing: with several, nobody guesses which one
/// is meant.
pub fn named_values(app: &App, deed: &Deed, done: &Done) -> Map<String, Value> {
    let mut out = Map::new();
    if let [only] = done.records.as_slice() {
        let promised = |name: &str| deed.gives().iter().any(|one| one.name == name);
        out.extend(only.iter().filter(|(name, _)| promised(name)).cloned());
    }
    if done.list {
        out.insert(COUNT.into(), done.records.len().into());
        out.insert(NOTE.into(), note_of(app, done).into());
    }
    out.insert(TEXT.into(), as_text(done).into());
    out
}

/// The same for a sample result that a person wrote or an earlier run gave.
pub(crate) fn values_of_sample(action: &AppAction, text: &str) -> Map<String, Value> {
    let Some((app, deed)) = action.known() else {
        return Map::new();
    };
    let record = |value: Value| match value {
        Value::Object(map) => map.into_iter().collect(),
        value => vec![("value".to_string(), value)],
    };
    let records = match serde_json::from_str(text.trim()).unwrap_or_default() {
        Value::Null => Vec::new(),
        Value::Array(rows) => rows.into_iter().map(record).collect(),
        one => vec![record(one)],
    };
    let done = Done {
        records,
        list: deed.list.is_some(),
        ..Done::default()
    };
    named_values(app, deed, &done)
}

/// What a person sees when they try an action.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Tried {
    pub output: String,
    pub count: usize,
    pub more: bool,
    pub values: Map<String, Value>,
}

/// Run a reading action once, for "Try it". Nothing is saved.
pub async fn try_it(
    db: &SqliteDb,
    action: &AppAction,
    vars: &HashMap<String, String>,
) -> Result<Tried, String> {
    let (app, deed) = action
        .known()
        .ok_or("Choose an app and what to do in it.")?;
    if action.changes() || deed.saves() {
        return Err(
            "This changes something, so it is not tried from here. Use Rehearse instead: it shows what would happen."
                .into(),
        );
    }
    let mut given = read(deed, action, vars)?;
    given.most = given.most.min(20);
    let door = Door::open(db, app, &action.account)?;
    let done = async {
        door.resolve(deed, &mut given).await?;
        door.run(deed, &given, None).await
    };
    let done = done.await.map_err(|trouble: Trouble| trouble.message)?;
    Ok(Tried {
        output: output(&done),
        count: done.records.len(),
        more: done.more,
        values: named_values(app, deed, &done),
    })
}

/// The fields of a step with the values of earlier steps, read and checked.
pub fn read(
    deed: &Deed,
    action: &AppAction,
    vars: &HashMap<String, String>,
) -> Result<Given, String> {
    let mut texts = fields::render(deed, &action.fields, vars)?;
    // A run that goes on after midnight keeps its day.
    let day = vars.get("run.date").cloned().unwrap_or_else(fields::today);
    for field in &deed.fields {
        let text = texts.entry(field.name.clone()).or_default();
        if text.trim().is_empty() && field.default.contains("{today}") {
            *text = field.default.replace("{today}", &day);
        }
    }
    let mut given = fields::read(deed, &texts)?;
    given.scope.set("today", day.into());
    Ok(given)
}

/// What stays the same while a person looks at an exact approval: the app, the
/// action, and where it goes.
pub(crate) fn place_of(app: &App, deed: &Deed, goes_to: &[&str]) -> String {
    format!("{}|{}|{}", app.id, deed.id, goes_to.join("|"))
}

/// Why a value that a person changed in an exact approval cannot stand there.
/// `place` is the one of [`place_of`].
pub(crate) fn changed_problem(place: &str, label: &str, text: &str) -> Option<String> {
    let mut parts = place.split('|');
    let deed = app(parts.next()?)?.action(parts.next()?)?;
    fields::problem_at(deed, label, text)
}
