//! What became of the earlier tries of a step, for an approval that asks again
//! (v1.2.0).
//!
//! The answer of a service can get lost. When the run goes on, the approval
//! comes before the step does anything, so it looks first. The person reads
//! whether the thing is there, and what their yes does then. What is there is
//! not asked about any more.
//!
//! Only what is there for sure closes its line in the record. One that is not
//! there can still arrive, so its line stays open, and the step looks once more
//! right before it sends.

use super::*;
use crate::actions::{still_open, Action, End, Intent, Kind, Look, Proof, State};
use crate::exact::{Earlier, Found, Planned};
use crate::file_step::Way;
use std::path::Path;

/// The tries of this step whose answer got lost, newest first, with what a look
/// says now. It asks the service only when there is one.
pub(super) fn tries(db: &Arc<SqliteDb>, task: &TaskInput, planned: &Planned) -> Vec<Earlier> {
    // A table says itself which rows it has.
    if crate::file_step::keeps_records(&task.node) {
        return Vec::new();
    }
    let intents = exact::with_files(db, task, planned);
    let says = |line: &Action| intents.iter().any(|one| line.says(planned.kind, one));
    let lines = db.sent_before(&task.run_id, &planned.node_id);
    let (mut open, mut found) = (Vec::new(), Vec::new());
    for line in lines.unwrap_or_default() {
        // Somebody who gets it no more.
        if !intents.iter().any(|one| one.part == line.part) {
            continue;
        }
        match line.state {
            State::Pending | State::Uncertain => open.push(line),
            State::Confirmed if line.proof == Proof::Found && says(&line) => found.push(line),
            _ => {}
        }
    }
    let looks = look_at(db, task, planned, (&intents, &open));
    let mut all: Vec<Earlier> = Vec::new();
    let several = intents.len() > 1;
    let mut tell = |line: &Action, found, why: String, url: String| {
        let one = Earlier {
            line: line.id,
            found,
            target: if several {
                line.target.clone()
            } else {
                String::new()
            },
            why,
            url,
        };
        let same = |other: &Earlier| {
            (other.found, &other.target, &other.url) == (one.found, &one.target, &one.url)
        };
        // Each doubt needs its own word. The rest is told once.
        if found == Found::NobodyKnows || !all.iter().any(same) {
            all.push(one);
        }
    };
    for line in &open {
        let look = looks.get(&line.id).cloned().unwrap_or(Look::Unknown);
        match look {
            _ if line.state == State::Pending => {
                tell(line, Found::AtWork, String::new(), String::new());
            }
            Look::There { id, url } => {
                tell(line, Found::There, String::new(), url.clone());
                // A file can be gone again until the step comes to it.
                if planned.kind != Kind::File {
                    let end = End::Confirmed {
                        proof: Proof::Found,
                        id,
                        url,
                    };
                    let _ = db.close_action(line.id, &end);
                }
            }
            Look::NotThere => tell(line, Found::NotThere, String::new(), String::new()),
            Look::Harmless | Look::Chosen => {
                tell(line, Found::Harmless, String::new(), String::new());
            }
            Look::Unknown => tell(line, Found::NobodyKnows, String::new(), line.url.clone()),
            Look::Unsure { why, id, url } => {
                // The word of the person is about this one, so the line names it.
                let end = End::Uncertain {
                    problem: still_open(line, &why),
                    id,
                    url: url.clone(),
                };
                let _ = db.close_action(line.id, &end);
                tell(line, Found::NobodyKnows, why, url);
            }
        }
    }
    for line in &found {
        tell(line, Found::There, String::new(), line.url.clone());
    }
    all
}

/// The same looks that the step takes right before it sends. A line without one
/// is one that nobody can look for.
fn look_at(
    db: &Arc<SqliteDb>,
    task: &TaskInput,
    planned: &Planned,
    (intents, lines): (&[Intent], &[Action]),
) -> HashMap<i64, Look> {
    if lines.is_empty() {
        return HashMap::new();
    }
    let config = &task.node.config;
    let says = |line: &Action| intents.iter().any(|one| line.says(planned.kind, one));
    let each = |look: &dyn Fn(&Action) -> Look| {
        let looks = lines.iter().map(|line| (line.id, look(line)));
        Ok(looks.collect::<HashMap<_, _>>())
    };
    let looks = match (task.node.kind, &config.draft, &config.app_action) {
        (NodeKind::GitHub, ..) => sending::look_on_github(db, task, planned, lines),
        (NodeKind::Message, Some(draft), _) => reply_draft::look(db, task, draft),
        (NodeKind::Http, _, Some(_)) if planned.kind == Kind::File => {
            each(&business_step::look_for_file)
        }
        (NodeKind::Http, _, Some(action)) => business_step::look(db, task, action, planned),
        (NodeKind::Http, ..) => {
            // The same change once more leaves everything as it is.
            let repeats = (config.http.as_ref()).is_some_and(|one| one.method.repeatable());
            each(&|line| harmless(repeats && says(line)))
        }
        (NodeKind::File, ..) => {
            let work = config.file.clone().unwrap_or_default();
            let guard = crate::file_step::needs_care(&work, &task.origins);
            each(&|line| {
                if line.lost_its_place() {
                    return Look::Unknown;
                }
                let text = says(line).then_some(planned.content.as_str());
                in_file(line, (work.replace, guard), text).0
            })
        }
        (NodeKind::Command, ..) => {
            let push = sending::push_now(db, task);
            each(&|line| sending::push_again(push.as_ref(), line, says(line)))
        }
        _ => Ok(HashMap::new()),
    };
    looks.unwrap_or_else(|why: String| {
        let unsure = |line: &Action| (line.id, Look::unsure(why.clone()));
        lines.iter().map(unsure).collect()
    })
}

fn harmless(is_so: bool) -> Look {
    if is_so {
        Look::Harmless
    } else {
        Look::Unknown
    }
}

/// The file that a line names, when its end was written down.
pub(super) fn saved_as(line: &Action) -> Option<&Path> {
    (!line.url.is_empty()).then(|| Path::new(&line.url))
}

/// Where the text of a line can be. `replaces`: the step puts it over the file
/// that is there.
pub(super) fn way(line: &Action, replaces: bool) -> Way<'_> {
    match line.revision.parse() {
        Ok(before) => Way::AtEnd(before),
        Err(_) if replaces => Way::Over,
        Err(_) => Way::New(saved_as(line)),
    }
}

/// What a file says about an earlier try to write it, and which file has it.
/// `text` is what the step writes now, when that try was about the same, and
/// `guard` whether nothing in it may become a formula.
pub(super) fn in_file(
    line: &Action,
    (replaces, guard): (bool, bool),
    text: Option<&str>,
) -> (Look, Option<std::path::PathBuf>) {
    let text = match text {
        Some(text) => text,
        // A line keeps only the beginning of a very long text.
        None if line.whole() => &line.content,
        None => {
            let why = "The record has only the beginning of that text.";
            return (Look::unsure(why), None);
        }
    };
    let place = Path::new(&line.target);
    match crate::file_step::is_there(place, way(line, replaces), text, guard) {
        Some(Some(path)) => {
            let url = crate::paths::with_slashes(&path);
            let id = String::new();
            (Look::There { id, url }, Some(path))
        }
        Some(None) => (Look::NotThere, None),
        None => (Look::Unknown, None),
    }
}
