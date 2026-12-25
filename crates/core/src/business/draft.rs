//! What an AI that drafts a workflow learns about the apps in the request.

use super::catalog::{catalog, App, Deed, Field};

/// So that a long list of names cannot fill the prompt.
const MOST_APPS: usize = 4;

/// The request names the app: "odoo", "excel", "microsoft".
fn named(app: &App, words: &[String]) -> bool {
    app.name
        .to_lowercase()
        .split_whitespace()
        .next()
        .is_some_and(|name| words.iter().any(|word| word == name))
}

fn field(one: &Field, needed: bool) -> String {
    let star = if needed || one.required { "*" } else { "" };
    let choices: Vec<_> = one.choices.iter().map(|one| one.value.as_str()).collect();
    let columns: Vec<_> = (one.columns.iter())
        .map(|column| field(column, false))
        .collect();
    let more = if !columns.is_empty() {
        format!(" (a JSON list of objects with {})", columns.join(", "))
    } else if !choices.is_empty() {
        format!(" (one of {})", choices.join(", "))
    } else {
        let kind = serde_json::to_value(one.kind).unwrap_or_default();
        format!(" ({}, {})", one.label, kind.as_str().unwrap_or("text"))
    };
    format!("{}{star}{more}", one.name)
}

fn line(deed: &Deed) -> String {
    let fields: Vec<_> = (deed.fields.iter())
        .map(|one| field(one, deed.one_of.contains(&one.name)))
        .collect();
    let gives: Vec<_> = deed.gives().iter().map(|one| one.name.clone()).collect();
    format!(
        "      \"{}\": {}{}. Fields: {}. Gives: {}{}\n",
        deed.id,
        deed.name,
        if deed.reads { "" } else { ", a change" },
        if fields.is_empty() {
            "none".into()
        } else {
            fields.join("; ")
        },
        if deed.list.is_some() {
            "a list with "
        } else {
            ""
        },
        gives.join(", "),
    )
}

/// The ready actions of the apps that the request names. Empty without one.
pub fn actions_for(goal: &str) -> String {
    let words: Vec<String> = goal
        .to_lowercase()
        .split(|c: char| !c.is_alphanumeric())
        .filter(|word| !word.is_empty())
        .map(Into::into)
        .collect();
    let apps: Vec<_> = (catalog().apps.iter())
        .filter(|app| named(app, &words))
        .take(MOST_APPS)
        .collect();
    if apps.is_empty() {
        return String::new();
    }
    let mut out = String::from(
        r#"  - The request names apps with ready actions. Use such an action instead of a web address, an MCP Tool or an Agent step when it fits. Type "http" with config "appAction" {"app":"<app>","action":"<action>","account":"","fields":{"<field>":"<text>"}} and without "http". Leave "account" empty: the person chooses the connection. Every value is text and can hold variables. A field for a list takes that JSON as text, or the output of a step that gives such a list. Fields with * are needed; at least one when several of them search. Never make up a customer, an amount, a price or a VAT rate: declare an input or use an earlier result. A list is a JSON list for "forEach", "data", "record" and "message"; when exactly one thing is found, {{node.<key>.<name>}} holds each value that it gives.
"#,
    );
    for app in apps {
        out.push_str(&format!("    {}, app \"{}\":\n", app.name, app.id));
        for deed in app.actions.iter().filter(|deed| !deed.hidden) {
            out.push_str(&line(deed));
        }
    }
    out
}
