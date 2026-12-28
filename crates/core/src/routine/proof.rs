//! Goes through the made-up examples of a file, on any computer.
//!
//! It works in a new database in memory: nothing of this computer is in it, so
//! no AI, no key, no app and no memory can be used, and nothing stays behind.
//! Every step that sends, changes, reads or asks takes its answer from the
//! file, or counts as not tested (`engine/trial.rs`). The author's computer
//! and the one that opens the file do the same, so their results compare.

use super::{Count, How, Routine, Sample, StepTest};
use crate::db::SqliteDb;
use crate::engine::trial::Tested;
use crate::engine::{CancellationRegistry, Engine};
use crate::examples::{self, Answer, Case, Example, Outcome, Verdict};
use crate::run_controls::FixtureResult;
use crate::workflow::{NodeKind, Workflow};
use chrono::{DateTime, NaiveDate, Utc};
use serde::Serialize;
use std::sync::Arc;

/// What came out of the examples. Mirrors `RoutineProof` in
/// `src/lib/routine.ts`.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Proof {
    pub cases: Vec<Case>,
    pub count: Count,
    pub steps: Vec<StepTest>,
}

/// The middle of a day in UTC. Together with the zone 0 it is that day
/// everywhere.
pub(crate) fn noon(day: &str) -> Option<DateTime<Utc>> {
    let day = NaiveDate::parse_from_str(day, "%Y-%m-%d").ok()?;
    Some(day.and_hms_opt(12, 0, 0)?.and_utc())
}

/// Places of one computer, and what they are called everywhere.
pub(crate) struct Places(Vec<(String, String)>);

impl Places {
    pub(crate) fn new(places: &[(&str, &str)]) -> Self {
        let mut all = Vec::new();
        for (place, word) in places {
            let place = place.trim_end_matches(['/', '\\']);
            if place.is_empty() {
                continue;
            }
            // As it is, with slashes, and inside a JSON text.
            let forms = [
                place.to_string(),
                place.replace('\\', "/"),
                place.replace('\\', r"\\"),
            ];
            for form in forms {
                if !all.iter().any(|(known, _)| *known == form) {
                    all.push((form, (*word).to_string()));
                }
            }
        }
        // A folder in another one is the more exact name.
        all.sort_by_key(|(place, _)| std::cmp::Reverse(place.len()));
        Self(all)
    }

    /// The home folder here, and the folder that a run works in.
    pub(crate) fn here(folder: Option<&str>) -> Self {
        let home = crate::workspace::home_dir();
        let home = home.map(|home| home.to_string_lossy().into_owned());
        Self::new(&[
            (folder.unwrap_or(""), RUN_FOLDER),
            (home.as_deref().unwrap_or(""), "~"),
        ])
    }

    /// The text as it is on every computer: with these names for places, with
    /// `/` after them, and with one kind of line end.
    pub(crate) fn plain(&self, text: &str) -> String {
        let text = text.replace("\r\n", "\n");
        let mut out = String::new();
        let mut rest = text.as_str();
        let mut last: Option<char> = None;
        while let Some(letter) = rest.chars().next() {
            let starts = last.is_none_or(|c| !(c.is_alphanumeric() || matches!(c, '/' | '\\')));
            let found = (self.0.iter())
                .filter(|_| starts)
                .find_map(|(place, word)| Some((word, ends(cut(rest, place)?)?)));
            if let Some((word, after)) = found {
                out.push_str(word);
                let end = after
                    .find(|c: char| c.is_whitespace() || "\"'`”’<>|".contains(c))
                    .unwrap_or(after.len());
                let tail = after[..end].replace(r"\\", "/").replace('\\', "/");
                out.push_str(&tail);
                last = tail.chars().next_back().or(Some('~'));
                rest = &after[end..];
            } else {
                out.push(letter);
                last = Some(letter);
                rest = &rest[letter.len_utf8()..];
            }
        }
        out
    }

    pub(crate) fn outcome(&self, mut outcome: Outcome) -> Outcome {
        outcome.text = self.plain(&outcome.text);
        outcome.problem = self.plain(&outcome.problem);
        for act in &mut outcome.actions {
            act.what = self.plain(&act.what);
            act.text = self.plain(&act.text);
            // The project, the folder and the key are those of one computer.
            act.to = None;
            act.stored = None;
        }
        outcome
    }
}

/// What the folder is called that a workflow without one works in.
const RUN_FOLDER: &str = "the folder of the run";

/// What comes after `place` in a text that starts with it. Windows does not
/// mind large and small letters.
fn cut<'a>(text: &'a str, place: &str) -> Option<&'a str> {
    if crate::reach::drive_of(&format!("{place}/")).is_none() {
        return text.strip_prefix(place);
    }
    let start = text.get(..place.len())?;
    start
        .eq_ignore_ascii_case(place)
        .then(|| &text[place.len()..])
}

/// `/home/ana` is not the start of `/home/anabel` or of `/home/ana.old`.
fn ends(after: &str) -> Option<&str> {
    let mut letters = after.chars();
    let goes_on = match letters.next() {
        Some('.') => letters.next().is_some_and(char::is_alphanumeric),
        Some(c) => c.is_alphanumeric() || matches!(c, '_' | '-'),
        None => false,
    };
    (!goes_on).then_some(after)
}

/// An example of the file as one that a test can go through.
pub(crate) fn example(sample: &Sample, id: &str, workflow_id: &str) -> Option<Example> {
    let answers = sample.answers.iter().map(|one| Answer {
        node_id: one.step.clone(),
        asked: String::new(),
        result: FixtureResult {
            status: if one.failed { "failed" } else { "succeeded" }.into(),
            stdout: one.text.clone(),
            stderr: String::new(),
            exit_code: one.exit_code,
            structured: one.more.clone(),
        },
        fresh: one.fresh,
        target: None,
        problem: String::new(),
    });
    Some(Example {
        id: id.into(),
        workflow_id: workflow_id.into(),
        name: sample.name.clone(),
        inputs: sample.inputs.clone(),
        at: noon(&sample.day)?,
        zone: Some(0),
        language: sample.language.clone(),
        answers: answers.collect(),
        stored: Vec::new(),
        memory: None,
        expected: sample.expected.clone(),
        from_n8n: None,
        apart: false,
        invented: true,
        enabled: true,
        note: String::new(),
        run_id: None,
        created_at: Utc::now(),
        updated_at: Utc::now(),
    })
}

/// Services of the file, so that a message names them like the file does.
fn services(workflow: &Workflow) -> String {
    let named = super::fit::names(workflow).services;
    let list: Vec<_> = named
        .iter()
        .map(|(id, name)| serde_json::json!({ "id": id, "name": name }))
        .collect();
    serde_json::json!(list).to_string()
}

/// An engine with this workflow alone. Its database is in memory, so nothing of
/// what it does stays.
pub(crate) fn apart(workflow: &Workflow) -> Result<Engine, String> {
    let say = |error: crate::db::DbError| error.to_string();
    let db = Arc::new(SqliteDb::open_in_memory().map_err(say)?);
    let root = crate::workspace::home_dir().unwrap_or_default();
    let root = root.join("Orchevia").to_string_lossy().into_owned();
    db.set_setting(crate::workspace::WORKSPACE_ROOT_SETTING, &root)
        .map_err(say)?;
    db.set_setting(crate::notify::SERVICES_SETTING, &services(workflow))
        .map_err(say)?;
    db.upsert_workflow(workflow).map_err(say)?;
    Ok(Engine::new(db, CancellationRegistry::default()))
}

/// Try the workflow of a file on its examples. Nothing is sent, changed, read
/// or asked.
pub async fn go(workflow: &Workflow, routine: &Routine) -> Result<Proof, String> {
    if let Some(problem) = super::cannot_travel(workflow) {
        return Err(problem);
    }
    let engine = apart(workflow)?;
    let mut cases = Vec::new();
    let mut tested: Vec<(String, Tested)> = Vec::new();
    for (index, sample) in routine.examples.iter().enumerate() {
        let id = format!("example-{}", index + 1);
        let Some(example) = example(sample, &id, &workflow.id) else {
            return Err(format!(
                "The day of the example “{}” is not a date.",
                sample.name
            ));
        };
        let mut case = Case::of(&example);
        let saved = engine.db().save_example(example.clone());
        saved.map_err(|error| error.to_string())?;
        match engine.go_free(workflow, &example, true).await {
            Err(problem) => case = case.failed(&crate::engine::plainly(problem)),
            Ok(gone) => {
                let places = Places::here(gone.folder.as_deref());
                let outcome = places.outcome(gone.outcome);
                case.changes = examples::changes(&sample.expected, &outcome);
                case.broken = gone.broken;
                case.verdict = Some(examples::verdict(&outcome, &case.changes, &case.broken));
                case.stored = (gone.answers.iter())
                    .map(|one| one.node_id.clone())
                    .collect();
                case.now = Some(outcome);
                tested.extend(gone.tested);
            }
        }
        cases.push(case);
    }
    Ok(Proof {
        count: count(&cases),
        steps: steps(workflow, &tested),
        cases,
    })
}

fn count(cases: &[Case]) -> Count {
    let of = |verdict| {
        cases
            .iter()
            .filter(|one| one.verdict == Some(verdict))
            .count()
    };
    Count {
        examples: cases.len(),
        same: of(Verdict::Same),
        different: of(Verdict::Different),
        broken: of(Verdict::Broken),
        untested: of(Verdict::Untested),
    }
}

/// How each step was tried, over all examples. The one that says least counts.
fn steps(workflow: &Workflow, tested: &[(String, Tested)]) -> Vec<StepTest> {
    let nodes = workflow.nodes.iter();
    nodes
        .filter(|node| !matches!(node.kind, NodeKind::Start | NodeKind::End))
        .map(|node| {
            let all = tested.iter().filter(|(id, _)| *id == node.id);
            let least = all.map(|(_, how)| how).max();
            let (how, why) = match least {
                None => (How::Not, "No example comes to this step."),
                Some(Tested::Not(why)) => (How::Not, why.as_str()),
                Some(Tested::Worked) => (How::Worked, ""),
                Some(Tested::Passed) => (How::Passed, ""),
                Some(Tested::Held) => (How::Held, ""),
                Some(Tested::Saved) => (How::Saved, ""),
                Some(Tested::Fresh) => (How::Fresh, ""),
            };
            StepTest {
                step: node.id.clone(),
                name: crate::reach::step_name(node),
                how,
                why: why.into(),
            }
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn places_have_the_same_name_on_every_computer() {
        let linux = Places::new(&[
            ("/home/ana/Orchevia/News (abc123)", RUN_FOLDER),
            ("/home/ana", "~"),
        ]);
        let windows = Places::new(&[
            (r"C:\Users\Ana\Orchevia\News (abc123)", RUN_FOLDER),
            (r"C:\Users\Ana", "~"),
        ]);
        for (one, other, wanted) in [
            (
                "Save the file /home/ana/Letters/Noor.md",
                "Save the file C:/Users/Ana/Letters/Noor.md",
                "Save the file ~/Letters/Noor.md",
            ),
            (
                "bash '/home/ana/a.sh' x",
                r"bash 'C:\Users\Ana\a.sh' x",
                "bash '~/a.sh' x",
            ),
            (
                "Add to /home/ana/Orchevia/News (abc123)/log.txt\nDone",
                "Add to c:/users/ana/Orchevia/News (abc123)/log.txt\r\nDone",
                "Add to the folder of the run/log.txt\nDone",
            ),
            (
                r#"{"path":"/home/ana/x"}"#,
                r#"{"path":"C:\\Users\\Ana\\x"}"#,
                r#"{"path":"~/x"}"#,
            ),
            ("In /home/ana.", r"In C:\Users\Ana.", "In ~."),
        ] {
            assert_eq!(linux.plain(one), wanted);
            assert_eq!(windows.plain(other), wanted);
        }
        for other in ["/home/anabel/x", "/home/ana.old/x", "/mnt/home/ana/x"] {
            assert_eq!(linux.plain(other), other);
        }
        assert_eq!(linux.plain("Ünï 東京 نور"), "Ünï 東京 نور");
    }

    #[test]
    fn a_day_is_the_same_everywhere() {
        let at = noon("2026-12-24").unwrap();
        assert_eq!(examples::day_in(at, Some(0)), "2026-12-24");
        for day in ["24-12-2026", "2026-13-01", "", "2026-02-30"] {
            assert_eq!(noon(day), None, "{day}");
        }
    }
}
