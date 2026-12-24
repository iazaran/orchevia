//! "Hide personal data first", offered once: before the first run that would
//! send a bank account to an AI outside this computer, or after it when nobody
//! could see it before. Never again after the second one.

use crate::db::{DbResult, SqliteDb};
use crate::private_text::{find_only, Kind};
use crate::workflow::{NodeKind, Workflow};
use rusqlite::{params, OptionalExtension};
use std::collections::{BTreeSet, HashMap};

/// Fewer names are in every mail.
const MANY_NAMES: usize = 5;
const TELLING: [Kind; 4] = [Kind::Iban, Kind::Card, Kind::NationalNumber, Kind::Person];

/// What a text holds that is worth the offer.
fn telling(text: &str) -> Vec<Kind> {
    let found = find_only(text, &[], |kind| TELLING.contains(&kind));
    TELLING
        .into_iter()
        .filter(|kind| {
            let values: BTreeSet<&str> = found
                .iter()
                .filter(|one| one.kind == *kind)
                .map(|one| &text[one.start..one.end])
                .collect();
            values.len() >= if *kind == Kind::Person { MANY_NAMES } else { 1 }
        })
        .collect()
}

/// "Bank accounts (IBAN) and names of people"
fn names(kinds: &[Kind]) -> String {
    let mut names: Vec<String> = kinds.iter().map(|kind| kind.name().to_string()).collect();
    for name in names.iter_mut().skip(1) {
        // "IP addresses" and "VAT numbers" keep their capitals.
        let is_short_form = name.chars().nth(1).is_some_and(char::is_uppercase);
        if let Some(first) = name.get_mut(0..1).filter(|_| !is_short_form) {
            first.make_ascii_lowercase();
        }
    }
    match names.split_last() {
        Some((last, rest)) if !rest.is_empty() => format!("{} and {last}", rest.join(", ")),
        _ => names.concat(),
    }
}

/// How many runs of a workflow sent such values, and what the last one sent.
struct Sent {
    runs: u32,
    last_run: String,
    what: String,
    to: String,
}

fn sent(db: &SqliteDb, workflow_id: &str) -> DbResult<Option<Sent>> {
    let conn = db.connection()?;
    let sent = conn
        .query_row(
            "SELECT runs, last_run, what, recipient FROM private_sent WHERE workflow_id = ?1",
            [workflow_id],
            |row| {
                Ok(Sent {
                    runs: row.get(0)?,
                    last_run: row.get(1)?,
                    what: row.get(2)?,
                    to: row.get(3)?,
                })
            },
        )
        .optional()?;
    Ok(sent)
}

/// A run sends this text as it is to an AI outside. Only what kind of values
/// it holds is kept.
pub(crate) fn note(db: &SqliteDb, run_id: &str, to: &str, text: &str) {
    let _ = keep(db, run_id, to, text);
}

fn keep(db: &SqliteDb, run_id: &str, to: &str, text: &str) -> DbResult<()> {
    let first = db.first_run(run_id)?;
    let Some(run) = db.get_run(&first)? else {
        return Ok(());
    };
    let before = sent(db, &run.workflow_id)?;
    if before
        .as_ref()
        .is_some_and(|sent| sent.runs > 1 || sent.last_run == first)
    {
        return Ok(());
    }
    let kinds = telling(text);
    if kinds.is_empty() {
        return Ok(());
    }
    db.connection()?.execute(
        "INSERT INTO private_sent (workflow_id, runs, last_run, what, recipient)
         VALUES (?1, 1, ?2, ?3, ?4)
         ON CONFLICT(workflow_id) DO UPDATE SET runs = runs + 1, last_run = excluded.last_run,
           what = excluded.what, recipient = excluded.recipient",
        params![run.workflow_id, first, names(&kinds), to],
    )?;
    Ok(())
}

/// The line of the offer. `None`: the person made a choice, there is nothing
/// to hide, or it was offered before.
pub(crate) fn line(
    db: &SqliteDb,
    workflow: &Workflow,
    inputs: &HashMap<String, String>,
) -> Option<String> {
    if super::own(workflow).is_some() || super::for_all(db).may_leave != super::MayLeave::Everything
    {
        return None;
    }
    let sent = sent(db, &workflow.id).ok()?;
    if sent.as_ref().is_some_and(|sent| sent.runs > 1) {
        return None;
    }
    let steps = workflow.nodes.iter();
    let now = steps
        .filter(|node| node.kind == NodeKind::Agent)
        .find_map(|node| {
            let (preview, _) =
                crate::engine::preview(db, workflow, &node.id, inputs, false).ok()?;
            let kinds = telling(&preview.text);
            (!preview.to.here && !kinds.is_empty()).then(|| (names(&kinds), preview.to.name))
        });
    match (sent, now) {
        (None, Some((what, to))) => Some(format!("{what} go to {to} as they are.")),
        (Some(sent), None) => Some(format!(
            "{} went to {} as they are in the last run.",
            sent.what, sent.to
        )),
        _ => None,
    }
}
