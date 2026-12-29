//! Helps a person to make up an example from a real one: the same work with
//! other names, numbers and addresses. The person changes and reads every
//! value; the app only finds them and puts the new ones everywhere.

use super::arrive::fit_example;
use super::private;
use super::proof::Places;
use crate::db::SqliteDb;
use crate::engine::Engine;
use crate::examples::Example;
use crate::redact::{self, Kind};
use crate::workflow::Workflow;
use serde::{Deserialize, Serialize};
use serde_json::Value;

/// A value of the real example and the one that takes its place. Mirrors
/// `MadeUpWord` in `src/lib/routine.ts`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Word {
    pub kind: Kind,
    pub value: String,
    pub word: String,
}

const PEOPLE: &[&str] = &[
    "Noor Haddad",
    "Jonas Weber",
    "Mia Rossi",
    "Kofi Mensah",
    "Aiko Tanaka",
    "Lena Peeters",
    "Diego Ramos",
    "Sana Malik",
];

/// Something that nobody has, for the value with this number.
fn invented(kind: Kind, number: usize) -> String {
    let person = PEOPLE[number % PEOPLE.len()];
    let more = match number / PEOPLE.len() {
        0 => String::new(),
        round => format!(" {}", round + 1),
    };
    match kind {
        Kind::Person => format!("{person}{more}"),
        Kind::Mail => {
            let own = person.to_lowercase().replace(' ', ".");
            format!("{own}{}@example.com", more.trim())
        }
        Kind::Phone => format!("+1 555 010 {:04}", number + 1),
        Kind::Amount => format!("€{}", 100 + 10 * (number + 1)),
        Kind::Folder => format!("~/Example-{}", number + 1),
        Kind::Host => format!("host{}.example.com", number + 1),
        Kind::Link => format!("https://example.com/{}", number + 1),
        Kind::Secret => format!("made-up-{}", number + 1),
        Kind::Account => format!("EX-{:04}", number + 1),
    }
}

// Keep text echoed from inputs and answers consistent with the expected
// outcome. Use the same path names as the portable example and its proof.
fn portable(mut example: Example, project: Option<&str>) -> Example {
    let places = Places::here(project);
    for value in example.inputs.values_mut() {
        *value = places.plain(value);
    }
    for answer in &mut example.answers {
        answer.result.stdout = places.plain(&answer.result.stdout);
        answer.result.stderr = places.plain(&answer.result.stderr);
        answer.problem = places.plain(&answer.problem);
        private::each_text(&mut answer.result.structured, &|text| places.plain(text));
    }
    example.expected = places.outcome(example.expected);
    example
}

/// The texts of an example, one under the other.
fn texts(example: &Example) -> String {
    let mut all: Vec<&str> = example.inputs.values().map(String::as_str).collect();
    fn fields<'a>(value: &'a Value, all: &mut Vec<&'a str>) {
        match value {
            Value::String(s) => all.push(s),
            Value::Object(map) => map.values().for_each(|v| fields(v, all)),
            Value::Array(items) => items.iter().for_each(|v| fields(v, all)),
            _ => {}
        }
    }
    for answer in &example.answers {
        all.push(&answer.result.stdout);
        all.push(&answer.result.stderr);
        all.push(&answer.problem);
        fields(&answer.result.structured, &mut all);
    }
    all.push(&example.expected.text);
    all.push(&example.expected.problem);
    for act in &example.expected.actions {
        all.extend([act.what.as_str(), act.text.as_str()]);
    }
    all.push(&example.name);
    all.join("\n\n")
}

fn real(db: &SqliteDb, id: &str) -> Result<Example, String> {
    let example = db.example(id).map_err(|error| error.to_string())?;
    let example = example.ok_or("This example was deleted.")?;
    if example.from_n8n.is_some() {
        return Err(
            "This example compares with n8n. Choose one from a run of this workflow.".into(),
        );
    }
    Ok(example)
}

/// The values of an example that look like those of somebody, with a made-up
/// one for each.
pub fn words(db: &SqliteDb, id: &str) -> Result<Vec<Word>, String> {
    words_with(db, id, &private::known_here())
}

pub(crate) fn words_with(
    db: &SqliteDb,
    id: &str,
    known: &private::Known,
) -> Result<Vec<Word>, String> {
    let example = real(db, id)?;
    let home = crate::workspace::home_dir();
    let home = home.map(|home| crate::paths::with_slashes(&home));
    let known: Vec<(Kind, &str)> = (known.iter())
        .map(|(kind, value)| (*kind, value.as_str()))
        .chain(home.iter().map(|home| (Kind::Folder, home.as_str())))
        .collect();
    let workflow = db.get_workflow(&example.workflow_id);
    let workflow = workflow.map_err(|error| error.to_string())?;
    let workflow = workflow.map(|stored| stored.definition);
    let project = workflow
        .as_ref()
        .and_then(|w| w.defaults.as_ref())
        .and_then(|d| d.repo_dir.as_deref())
        .filter(|s| !s.trim().is_empty());
    // Match proof's portable paths before discovering sample values. A part
    // of the home or project folder may itself look like a value to replace.
    let example = portable(example, project);
    let text = texts(&example);
    let own = Own::of(db, workflow.as_ref(), project);
    let mut counts = std::collections::HashMap::<Kind, usize>::new();
    let mut words: Vec<Word> = (redact::values(&text, &known).into_iter())
        .filter(|one| !own.has(one.kind, &one.value))
        .map(|one| {
            let number = counts.entry(one.kind).or_default();
            *number += 1;
            Word {
                kind: one.kind,
                word: invented(one.kind, *number - 1),
                value: one.value,
            }
        })
        .collect();
    let whole = words.clone();
    for one in words.iter_mut().filter(|one| one.kind == Kind::Person) {
        if let Some(word) = part_of(&one.value, &whole) {
            one.word = word;
        }
    }
    Ok(words)
}

/// What each run of the workflow has, whatever its values are. Another word for
/// it in the example alone would make the example wrong. The export looks for
/// it in the whole file and changes it everywhere.
struct Own {
    text: String,
    places: Places,
    folders: Vec<String>,
}

impl Own {
    fn of(db: &SqliteDb, workflow: Option<&Workflow>, project: Option<&str>) -> Self {
        let places = Places::here(project);
        let mut value = serde_json::to_value(workflow).unwrap_or_default();
        let all = std::cell::RefCell::new(String::new());
        private::each_text(&mut value, &|text| {
            let mut all = all.borrow_mut();
            all.push_str(&places.plain(text));
            all.push('\n');
            String::new()
        });
        let root = crate::workspace::root(db);
        let folders = root.iter().map(|root| crate::paths::with_slashes(root));
        let named = workflow.map(|workflow| private::folders_of(workflow, &[]));
        Self {
            text: all.into_inner(),
            folders: folders
                .chain(named.unwrap_or_default())
                .map(|folder| places.plain(&folder))
                .collect(),
            places,
        }
    }

    fn has(&self, kind: Kind, value: &str) -> bool {
        let value = self.places.plain(value);
        if kind == Kind::Folder {
            // The home folder has the same name in every file.
            let below = |folder: &String| {
                let rest = value.strip_prefix(folder.as_str());
                rest.is_some_and(|rest| rest.is_empty() || rest.starts_with('/'))
            };
            if value == "~" || self.folders.iter().any(below) {
                return true;
            }
        }
        let inside = |c: Option<char>| c.is_some_and(|c| c.is_alphanumeric() || c == '_');
        self.text.match_indices(&value).any(|(at, _)| {
            !inside(self.text[..at].chars().next_back())
                && !inside(self.text[at + value.len()..].chars().next())
        })
    }
}

/// “Ruben” is the first name of “Ruben Claes”, and so is the made-up one.
fn part_of(name: &str, all: &[Word]) -> Option<String> {
    let longer = all.iter().filter(|one| one.kind == Kind::Person);
    longer.filter(|one| one.value != name).find_map(|one| {
        let (old, new) = (one.value.split_whitespace(), one.word.split_whitespace());
        let last = old.clone().next_back() == Some(name);
        let first = old.clone().next() == Some(name);
        match (first, last) {
            (true, _) => new.clone().next().map(str::to_string),
            (_, true) => new.clone().last().map(str::to_string),
            _ => None,
        }
    })
}

/// A new example with the values that the person made up. The real one stays
/// as it is.
pub async fn make(
    engine: &Engine,
    id: &str,
    name: &str,
    words: &[Word],
) -> Result<Example, String> {
    let db = engine.db();
    let old = real(db, id)?;
    let say = |error: crate::db::DbError| error.to_string();
    let workflow = db.get_workflow(&old.workflow_id).map_err(say)?;
    let workflow = workflow.ok_or("This workflow was deleted.")?.definition;
    let mut words: Vec<(Kind, String, String)> = (words.iter())
        .filter(|one| !one.value.is_empty())
        .map(|one| (one.kind, one.value.clone(), one.word.clone()))
        .collect();
    words.sort_by_key(|(_, value, _)| std::cmp::Reverse(value.len()));
    let change = |text: &str| private::with_words(text, &words);
    // Only what later steps need of an answer, and only answers that still
    // belong to their questions.
    let gone = engine
        .go_free(&workflow, &old, false)
        .await
        .map_err(crate::engine::plainly)?;
    let mut new = portable(
        Example {
            id: format!("example-{}", uuid::Uuid::new_v4().simple()),
            name: name.trim().into(),
            invented: true,
            apart: false,
            run_id: None,
            memory: None,
            note: String::new(),
            answers: gone.answers,
            ..old
        },
        gone.folder.as_deref(),
    );
    for value in new.inputs.values_mut() {
        *value = change(value);
    }
    for answer in &mut new.answers {
        answer.asked.clear();
        answer.target = None;
        answer.problem = change(&answer.problem);
        answer.result.stdout = change(&answer.result.stdout);
        answer.result.stderr = change(&answer.result.stderr);
        private::each_text(&mut answer.result.structured, &change);
    }
    new.expected.text = change(&new.expected.text);
    new.expected.problem = change(&new.expected.problem);
    for act in &mut new.expected.actions {
        act.what = change(&act.what);
        act.text = change(&act.text);
    }
    let id = new.id.clone();
    db.save_example(new).map_err(say)?;
    if let Err(problem) = fit_example(engine, &workflow, &id).await {
        db.delete_example(&id).map_err(say)?;
        return Err(problem);
    }
    let made = db.example(&id).map_err(say)?;
    Ok(made.ok_or("This example was deleted.")?.short())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn echoed_locations_agree_with_the_expected_result() {
        let path = "/Work/Examples/Letters/hello.txt";
        let sample = portable(
            serde_json::from_value(json!({
                "id":"one", "workflowId":"work", "name":"test", "inputs":{"letter":path},
                "at":"2026-12-24T23:30:00Z", "zone":780, "invented":true,
                "answers":[{"nodeId":"read","asked":"","problem":path,
                    "result":{"status":"succeeded","stdout":path,"structured":{"file":path}}}],
                "expected":{"text":path},
            }))
            .unwrap(),
            Some("/Work/Examples"),
        );
        let text = &sample.expected.text;
        assert_eq!(text, "the folder of the run/Letters/hello.txt");
        assert_eq!(&sample.inputs["letter"], text);
        let answer = &sample.answers[0];
        assert_eq!(&answer.result.stdout, text);
        assert_eq!(&answer.problem, text);
        assert_eq!(
            answer.result.structured["file"].as_str(),
            Some(text.as_str())
        );
    }
}
