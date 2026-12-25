//! The File step that keeps records in a table (v1.2.0).
//!
//! `records.rs` says what an entry is beside the table. This decides what the
//! step does with it: write it, leave it, or let a person look.

use super::*;
use crate::actions::{Action, End, Intent, Kind, Start, State as LineState};
use crate::data::Value as Json;
use crate::examples::Answer;
use crate::file_step::{Done, FileWork, Place};
use crate::record_review::{self, Before, Keeper, State};
use crate::record_table::Table;
use crate::records::{Case, Counts, Entry, Judged, Outcome, RecordWork, Sheet, Typed};
use chrono::{DateTime, Utc};
use std::path::{Path, PathBuf};

/// Where the numbers of such a step are kept, for the app and for the values
/// that later steps use.
const KEPT: &str = "recordsKept";
const STORES: &str = "stores";

const TABLE_SINCE: &str =
    "Its table was changed since that run, so nobody can tell what it would have done then.";
const TABLE_SHARED: &str = "Another step of the workflow writes in the same table, so nobody can tell what this one would have done then.";

const LOST: &str = "The amounts name their currency, and the table has no field for it, so it is not kept. Add a field of the type currency to the step.";

/// The step, with what outlives its task.
#[derive(Clone)]
pub(super) struct Step {
    run_id: String,
    workflow_id: String,
    workflow_name: String,
    node_id: String,
    /// The rows that a person said yes to.
    approved: Option<String>,
}

impl Step {
    pub fn of(task: &TaskInput) -> Self {
        Self {
            run_id: task.run_id.clone(),
            workflow_id: task.workflow_id.clone(),
            workflow_name: task.workflow_name.clone(),
            node_id: task.node.id.clone(),
            approved: (task.approved.as_ref()).map(|one| one.action.revision.clone()),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Fate {
    /// An earlier try of this step wrote it.
    Written,
    Write,
    There,
    Wait,
    /// The person decided about the very same entry before, or said that an
    /// earlier try already added it.
    Left,
}

/// A row for the record.
fn intent(sheet: &Sheet<'_>, one: &Judged, place: &str) -> Intent {
    Intent {
        part: one.key.clone(),
        target: place.into(),
        title: sheet.title(&one.values),
        content: sheet.new_line(&one.values),
        ..Intent::default()
    }
}

/// What a table did not have at the time of an example, for a test on past work
/// whose step is another one now.
#[derive(Default)]
struct Since {
    at: Option<DateTime<Utc>>,
    /// The day that such a test takes for today.
    day: Option<chrono::NaiveDate>,
    /// The rows that came from this app since then, also after a person looked
    /// at them.
    rows: Vec<String>,
}

impl Since {
    /// Or why nobody can tell any more what the table held then.
    fn of(db: &SqliteDb, task: &TaskInput, place: &str) -> Result<Self, &'static str> {
        let Some(trial) = &task.execution.trial else {
            return Ok(Self::default());
        };
        let run = trial.from_run.as_deref();
        let lines = db.lines_since(place, run, trial.at);
        let lines = lines.map_err(|_| TABLE_SINCE)?;
        // The step saw rows that a test does not write.
        let example = db.example(&trial.example_id).ok().flatten();
        let mut answers = example.iter().flat_map(|example| &example.answers);
        let writers = Writers::of(db, &lines);
        if is_written_before(db, task, place)
            || answers.any(|one| writers.are_in(&one.result.structured["nested"]))
        {
            return Err(TABLE_SHARED);
        }
        Ok(Self {
            at: Some(trial.at),
            day: Some(trial.date()),
            rows: Self::rows(db, trial, place, lines).ok_or(TABLE_SINCE)?,
        })
    }

    fn rows(
        db: &SqliteDb,
        trial: &crate::examples::TrialRun,
        place: &str,
        lines: Vec<Action>,
    ) -> Option<Vec<String>> {
        if let Some(run) = trial.from_run.as_deref() {
            let is_there = db.get_run(run).ok()?.is_some();
            let example = db.example(&trial.example_id).ok().flatten()?;
            let kept = example.answers.iter();
            let kept = kept.filter_map(|one| noted(&one.result.structured));
            // An answer of a test does not name its table.
            let kept = kept.filter(|kept| {
                kept["place"] == place || (!is_there && kept["place"].as_str() == Some(""))
            });
            let count = |kept: serde_json::Value, name: &str| kept[name].as_u64().unwrap_or(0);
            let (added, waited) = kept.fold((0, 0), |(added, waited), one| {
                let more = count(one.clone(), "added");
                (added + more, waited + count(one, "toReview"))
            });
            let own = lines.iter().filter(|line| line.run_id == run).count() as u64;
            // The lines of a run go with it.
            if own < added || (!is_there && waited > 0) {
                return None;
            }
        }
        if db.replaced_since(place, trial.at).ok()? {
            return None;
        }
        let mut rows = Vec::new();
        for line in lines {
            match line.state {
                LineState::Confirmed => rows.push(line.content),
                LineState::Failed => {}
                LineState::Pending | LineState::Uncertain | LineState::Again => return None,
            }
        }
        Some(rows)
    }
}

/// The table of a step in a test on past work, to see who else writes in it.
struct Shared<'a> {
    db: &'a SqliteDb,
    task: &'a TaskInput,
    workflow: Workflow,
    vars: HashMap<String, String>,
    here: &'a str,
    /// What the run of then called it, maybe on another computer.
    then: &'a str,
    /// Of what went into it since the run of then.
    writers: Writers<'a>,
}

impl<'a> Shared<'a> {
    fn of(
        db: &'a SqliteDb,
        task: &'a TaskInput,
        (here, then): (&'a str, &'a str),
        lines: &'a [Action],
    ) -> Option<Self> {
        Some(Self {
            workflow: db.get_run_workflow(&task.run_id).ok().flatten()?,
            vars: rehearse::vars_of(db, task).unwrap_or_default(),
            db,
            task,
            here,
            then,
            writers: Writers::of(db, lines),
        })
    }

    /// Whether the step with this result put rows into it, or can have done so.
    fn has(&self, id: &str, about: &serde_json::Value) -> bool {
        if about["nested"].is_object() {
            return self.writers.are_in(&about["nested"]);
        }
        let kept = noted(about);
        let of_kept = |name: &str| {
            kept.as_ref()
                .map_or(&serde_json::Value::Null, |kept| &kept[name])
        };
        if *of_kept("added") == 0 {
            return false;
        }
        let known = [of_kept("place"), &about["file"]["wrote"]];
        let mut known = known.into_iter().filter_map(|place| place.as_str());
        if let Some(known) = known.find(|place| !place.is_empty()) {
            return known == self.here || known == self.then;
        }
        let Some(node) = self.workflow.nodes.iter().find(|node| node.id == id) else {
            return kept.is_some();
        };
        let writes = |node: &Node| node.config.file.as_ref().is_some_and(FileWork::writes);
        // Its workflow is another one now, and a test does not start it.
        if node.kind == NodeKind::Workflow {
            let first = self.db.first_run(&self.task.run_id);
            let below = first.and_then(|first| self.db.nested_definitions(&first));
            return below.map_or(true, |below| {
                below.values().any(|one| one.nodes.iter().any(writes))
            });
        }
        let place = || steps::file_place(self.db, &self.task.for_node(node), &self.vars);
        node.kind == NodeKind::File
            && writes(node)
            && place()
                .and_then(|(place, _)| crate::file_step::table_of(&place))
                .map_or(true, |path| crate::paths::with_slashes(&path) == self.here)
    }
}

/// Whether a step before this one in a test on past work writes in the table.
/// The test only says so, and the table does not have those rows.
fn is_written_before(db: &SqliteDb, task: &TaskInput, place: &str) -> bool {
    let rows = db.list_node_results(&task.run_id);
    let (Ok(rows), Some(table)) = (rows, Shared::of(db, task, (place, ""), &[])) else {
        return true;
    };
    let mut rows = (rows.iter()).map(|row| (row, about_of(row)));
    rows.any(|(row, about)| is_done(&row.status, &about) && table.has(&row.node_id, &about))
}

/// Whether a step got as far as its table. A list of workflows can fail after the
/// first of them wrote there.
fn is_done(status: &str, about: &serde_json::Value) -> bool {
    status == "succeeded" || about["nested"].is_object()
}

fn about_of(row: &StoredNodeResult) -> serde_json::Value {
    serde_json::from_str(&row.structured_json).unwrap_or_default()
}

/// Why the saved answer of a step says nothing about its table now: it stands
/// only after the same steps that write there, with the same entries and in
/// the same order. So does a failure: the step may find the table right now.
pub(super) fn is_after_others(
    db: &SqliteDb,
    task: &TaskInput,
    answers: &[Answer],
    found: &Answer,
) -> Option<&'static str> {
    let kept = noted(&found.result.structured);
    if kept.is_none()
        && !(found.result.status == "failed" && crate::file_step::keeps_records(&task.node))
    {
        return None;
    }
    let kept = kept.unwrap_or_default();
    let then = kept["place"].as_str().unwrap_or("");
    let vars = rehearse::vars_of(db, task).unwrap_or_default();
    let here = steps::file_place(db, task, &vars)
        .and_then(|(place, _)| crate::file_step::table_of(&place))
        .map(|path| crate::paths::with_slashes(&path))
        .unwrap_or_default();
    let trial = task.execution.trial.as_ref()?;
    let rows = db.list_node_results(&task.run_id);
    let lines = db.lines_since(&here, trial.from_run.as_deref(), trial.at);
    let lines = lines.unwrap_or_default();
    let table = Shared::of(db, task, (&here, then), &lines);
    let (Ok(rows), Some(table)) = (rows, table) else {
        return Some(TABLE_SHARED);
    };
    // The questions of a file belong to another computer.
    let portable = trial.portable;
    let now: Vec<String> = (rows.iter())
        .map(|row| (row, about_of(row)))
        .filter(|(row, about)| is_done(&row.status, about) && table.has(&row.node_id, about))
        .map(|(row, about)| match portable {
            true => row.node_id.clone(),
            false => about["asked"].as_str().unwrap_or("").to_string(),
        })
        .collect();
    let before = (answers.iter())
        .take_while(|one| !std::ptr::eq(*one, found))
        .filter(|one| is_done(&one.result.status, &one.result.structured))
        .map(|one| (one, if portable { &one.node_id } else { &one.asked }));
    let before = before.filter(|(one, name)| {
        let about = &one.result.structured;
        let nothing = noted(about).is_some_and(|kept| kept["added"] == 0);
        table.has(&one.node_id, about) || (!nothing && now.contains(name))
    });
    let same = before.map(|(_, name)| name).eq(now.iter());
    (!same).then_some(TABLE_SHARED)
}

/// The runs that wrote these lines, with those that started them.
struct Writers<'a> {
    db: &'a SqliteDb,
    lines: &'a [Action],
    /// Only looked up when a step started other workflows.
    runs: std::cell::OnceCell<HashSet<String>>,
}

impl<'a> Writers<'a> {
    fn of(db: &'a SqliteDb, lines: &'a [Action]) -> Self {
        let runs = std::cell::OnceCell::new();
        Self { db, lines, runs }
    }

    fn runs(&self) -> &HashSet<String> {
        self.runs.get_or_init(|| {
            let mut runs = HashSet::new();
            for line in self.lines {
                let mut next = Some(line.run_id.clone());
                while let Some(run) = next.filter(|run| !runs.contains(run)) {
                    next = self.db.run_above(&run);
                    runs.insert(run);
                }
            }
            runs
        })
    }

    /// Whether they are among the workflows that a step started. A run that is gone took
    /// with it what it did, so it can have written there too.
    fn are_in(&self, nested: &serde_json::Value) -> bool {
        if nested.is_null() {
            return false;
        }
        let Ok(progress) = serde_json::from_value::<crate::nested::Progress>(nested.clone()) else {
            return true;
        };
        // What was taken over from an earlier run was in the table before this one.
        let own = progress.results.iter().filter(|one| !one.reused);
        (own.filter_map(|one| one.run_id.as_deref()))
            .any(|run| self.runs().contains(run) || !matches!(self.db.get_run(run), Ok(Some(_))))
    }
}

/// Why a test on past work cannot tell what the table held then, if it cannot.
pub(super) fn unknown_table(
    db: &SqliteDb,
    task: &TaskInput,
    place: &Place,
) -> Option<&'static str> {
    // What is wrong with the table itself is said when it is read.
    let path = crate::file_step::table_of(place).ok()?;
    let since = match Since::of(db, task, &crate::paths::with_slashes(&path)) {
        Ok(since) => since,
        Err(why) => return Some(why),
    };
    let work = task.node.config.file.as_ref();
    let names = work.and_then(|work| work.records.as_ref().map(RecordWork::names));
    let mut table = Table::read(&path, &names.unwrap_or_default()).ok()?;
    (!table.leave_out(&since.rows)).then_some(TABLE_SINCE)
}

/// The entries beside the table as it is at this moment.
struct Looked<'w> {
    sheet: Sheet<'w>,
    judged: Vec<Judged>,
    typed: Vec<Typed>,
    fates: Vec<Fate>,
}

fn look<'w>(
    db: &SqliteDb,
    step: &Step,
    path: &Path,
    work: &'w RecordWork,
    entries: &[Entry],
    since: &Since,
) -> Result<Looked<'w>, String> {
    let read = |error: DbError| error.to_string();
    let mut table = Table::read(path, &work.names())?;
    if !table.leave_out(&since.rows) {
        return Err("The table was changed at this moment. Try it again.".into());
    }
    let sheet = Sheet::of(table, path, work)?;
    let place = crate::paths::with_slashes(path);
    let before = db.decided_records(&place, work, entries, since.at);
    let before = before.map_err(read)?;
    // What a person typed for the same entry still counts.
    let typed: Vec<Typed> = (before.iter())
        .map(|before| match before {
            Some(Before {
                state: State::Added | State::Same | State::Replaced,
                typed,
            }) => typed.clone(),
            _ => Typed::new(),
        })
        .collect();
    let cases: Vec<Case<'_>> = (entries.iter().zip(&typed))
        .map(|(entry, typed)| Case {
            entry,
            typed,
            accepted: false,
        })
        .collect();
    let today = || chrono::Local::now().date_naive();
    let judged = sheet.judge(&cases, since.day.unwrap_or_else(today));
    let lines = db.sent_before(&step.run_id, &step.node_id).map_err(read)?;
    let mut ours: HashSet<&str> = (lines.iter())
        .filter(|line| line.target == place)
        .map(|line| line.part.as_str())
        .collect();
    // The person can know a row that is not here any more, or that was moved.
    let is_done = |one: &Judged| {
        let mut same = lines.iter().filter(|line| line.part == one.key);
        same.any(|line| {
            crate::actions::said_done(db, line, Kind::File, &intent(&sheet, one, &place))
        })
    };
    let done: Vec<bool> = judged.iter().map(is_done).collect();
    let mut fates: Vec<Fate> = Vec::with_capacity(judged.len());
    let mut waits = HashSet::new();
    for (at, one) in judged.iter().enumerate() {
        let state = before[at].as_ref().map(|before| before.state);
        let left = state == Some(State::Skipped);
        let fate = match (one.outcome, one.twin) {
            (Outcome::Duplicate, Some(twin)) if fates[twin] == Fate::Write => Fate::There,
            (Outcome::Duplicate, None) if ours.remove(one.key.as_str()) => Fate::Written,
            (Outcome::Duplicate, None) => Fate::There,
            (Outcome::Duplicate, Some(twin)) if done[twin] => Fate::Left,
            _ if left || done[at] => Fate::Left,
            (Outcome::Revised, _) if state == Some(State::Kept) => Fate::Left,
            (Outcome::Ready, _) if !work.ask && typed[at].is_empty() => Fate::Write,
            // The same words twice are one question.
            _ if !waits.insert(record_review::digest_of(work, &entries[at])) => Fate::There,
            _ => Fate::Wait,
        };
        fates.push(fate);
    }
    Ok(Looked {
        sheet,
        judged,
        typed,
        fates,
    })
}

impl Looked<'_> {
    fn with(&self, fate: impl Fn(Fate) -> bool) -> impl Iterator<Item = &Judged> {
        let all = self.judged.iter().zip(&self.fates);
        all.filter(move |(_, one)| fate(**one)).map(|(one, _)| one)
    }

    fn added(&self) -> impl Iterator<Item = &Judged> {
        self.with(|fate| matches!(fate, Fate::Write | Fate::Written))
    }

    fn rows(&self) -> Vec<String> {
        let line = |one: &Judged| self.sheet.new_line(&one.values);
        self.added().map(line).collect()
    }

    /// The values of the new rows, and then of the entries that wait. The
    /// numbers alone do not say that a day or an amount was read in another way.
    fn stores(&self, entries: &[Entry]) -> String {
        let words = |all: &[Fate]| -> Vec<String> {
            (self.judged.iter().zip(entries).zip(&self.fates))
                .filter(|(_, fate)| all.contains(fate))
                .map(|((one, entry), _)| self.sheet.in_words(entry, &one.values))
                .collect()
        };
        let mut lines = words(&[Fate::Write, Fate::Written]);
        lines.extend(words(&[Fate::Wait]));
        lines.join("\n")
    }

    /// What a yes stands for: these rows, and no others.
    fn revision(&self) -> String {
        let rows = self.rows();
        crate::actions::digest(&rows.iter().map(String::as_str).collect::<Vec<_>>())
    }

    fn counts(&self) -> Counts {
        let count = |fate: Fate| self.with(move |one| one == fate).count();
        Counts {
            added: self.added().count(),
            already_there: count(Fate::There),
            to_review: count(Fate::Wait),
            decided_before: count(Fate::Left),
        }
    }
}

/// What the step would do, for a rehearsal and for an exact approval.
pub(super) struct Preview {
    pub does: String,
    pub path: PathBuf,
    /// The names of the columns and the rows to add.
    pub content: String,
    pub revision: String,
    /// What a person should know besides.
    pub notes: Vec<String>,
    /// What the step would tell about it.
    pub kept: serde_json::Value,
}

impl Preview {
    /// In words, for a rehearsal.
    pub fn words(&self) -> (String, String) {
        let path = crate::paths::with_slashes(&self.path);
        let notes = self.notes.join("\n");
        let parts = [self.content.as_str(), &notes];
        let text: Vec<&str> = parts.into_iter().filter(|part| !part.is_empty()).collect();
        (format!("{} {path}", self.does), text.join("\n\n"))
    }
}

pub(super) fn preview(
    db: &SqliteDb,
    task: &TaskInput,
    place: &Place,
    text: &str,
    work: &FileWork,
) -> Result<Preview, String> {
    let work = work.records.clone().unwrap_or_default();
    let entries = crate::records::entries(&work, text)?;
    let path = crate::file_step::table_of(place)?;
    let since = Since::of(db, task, &crate::paths::with_slashes(&path))?;
    let looked = look(db, &Step::of(task), &path, &work, &entries, &since)?;
    let rows = looked.rows();
    let counts = looked.counts();
    let mut notes = Vec::new();
    if !looked.sheet.table.exists {
        notes.push("The table is not there yet. The step makes it with these columns.".into());
    }
    let others = Counts { added: 0, ..counts };
    if others != Counts::default() {
        notes.push(format!("Not added: {}", others.sentence()));
    }
    let mut content = Vec::new();
    if !rows.is_empty() {
        content.push(looked.sheet.table.head());
        content.extend(rows);
    }
    Ok(Preview {
        does: match counts.added {
            0 => "Add no row to".into(),
            1 => "Add 1 row to".into(),
            many => format!("Add {many} rows to"),
        },
        path,
        content: content.join("\n"),
        revision: looked.revision(),
        notes,
        // Nothing waits after a rehearsal, so there is no table to look at.
        kept: about(&counts, "", &looked.stores(&entries)),
    })
}

/// The rows that a step is for, for a comparison with those that a person
/// added themselves. They may have been quicker than the step.
pub(super) struct Wanted {
    pub path: PathBuf,
    pub head: String,
    /// Those that it would add or ask about.
    pub rows: Vec<String>,
    /// Those that the table has already.
    pub there: Vec<String>,
}

pub(super) fn wanted(
    db: &SqliteDb,
    task: &TaskInput,
    place: &Place,
    text: &str,
    work: &FileWork,
) -> Result<Wanted, String> {
    let work = work.records.clone().unwrap_or_default();
    let entries = crate::records::entries(&work, text)?;
    let path = crate::file_step::table_of(place)?;
    let now = Since::default();
    let looked = look(db, &Step::of(task), &path, &work, &entries, &now)?;
    let lines = |all: &[Fate]| -> Vec<String> {
        let some = looked.with(|fate| all.contains(&fate));
        some.filter(|one| one.twin.is_none())
            .map(|one| looked.sheet.new_line(&one.values))
            .collect()
    };
    Ok(Wanted {
        head: looked.sheet.table.head(),
        rows: lines(&[Fate::Write, Fate::Written, Fate::Wait]),
        there: lines(&[Fate::There]),
        path,
    })
}

/// Write the new entries, and let a person look at those that are not clear.
pub(super) fn keep(
    sending: &sending::Sending,
    step: &Step,
    place: &Place,
    text: &str,
    work: &FileWork,
) -> Result<Done, String> {
    let db = &sending.db;
    let work = work.records.clone().unwrap_or_default();
    let entries = crate::records::entries(&work, text)?;
    let path = crate::file_step::table_of(place)?;
    let name = crate::record_table::name_of(&path);
    record_review::recover(db, &path)?;
    let _alone = record_review::alone(db, &path)?;
    for _ in 0..record_review::MAX_TRIES {
        let looked = look(db, step, &path, &work, &entries, &Since::default())?;
        if (step.approved.as_ref()).is_some_and(|approved| *approved != looked.revision()) {
            return Err(format!(
                "“{name}” was changed since your yes, so nothing was written. Go on with the run to look at the rows again."
            ));
        }
        if !write(sending, step, &path, &looked)? {
            // Somebody changed the table at this very moment.
            continue;
        }
        let counts = looked.counts();
        let waiting: Vec<(&Entry, &Typed)> = (looked.fates.iter().enumerate())
            .filter(|(_, fate)| **fate == Fate::Wait)
            .map(|(at, _)| (&entries[at], &looked.typed[at]))
            .collect();
        let keeper = Keeper {
            run_id: &step.run_id,
            workflow_id: &step.workflow_id,
            workflow_name: &step.workflow_name,
            node_id: &step.node_id,
            step: sending.step(),
        };
        let shown = crate::paths::with_slashes(&path);
        let new = db
            .keep_records(keeper, &shown, &work, &waiting)
            .map_err(|error| error.to_string())?;
        if new > 0 {
            let title = if new == 1 {
                format!("1 entry for “{name}” needs a look")
            } else {
                format!("{new} entries for “{name}” need a look")
            };
            let _ =
                crate::notify::show(db, "records", &title, &counts.notice(), Some(&step.run_id));
        }
        let (text, mut note) = result(&work, &name, &looked, &entries);
        if note.is_empty() && crate::records::loses_currency(&work, &entries) {
            note = LOST.into();
        }
        return Ok(Done {
            text,
            note,
            wrote: (counts.added > 0).then_some(path),
            rows: Some(counts.added),
            kept: Some(about(&counts, &shown, &looked.stores(&entries))),
        });
    }
    Err(record_review::BUSY.into())
}

/// `stores`: the values, to compare them with those of a test on past work.
fn about(counts: &Counts, place: &str, stores: &str) -> serde_json::Value {
    let mut about = serde_json::to_value(counts).unwrap_or_default();
    about["summary"] = serde_json::json!(counts.sentence());
    about["place"] = serde_json::json!(place);
    if !stores.is_empty() {
        about[STORES] = serde_json::json!(stores);
    }
    about
}

/// What became of the entries, in words and with their values.
pub(super) fn did(kept: &serde_json::Value) -> String {
    let parts = [&kept["summary"], &kept[STORES]].map(|part| part.as_str().unwrap_or(""));
    let parts: Vec<&str> = parts.into_iter().filter(|part| !part.is_empty()).collect();
    parts.join("\n\n")
}

/// Leave the values out, for an example that goes to somebody else.
pub(super) fn forget_values(about: &mut serde_json::Value) {
    if let Some(kept) = about.get_mut(KEPT).and_then(|kept| kept.as_object_mut()) {
        kept.remove(STORES);
    }
}

/// Put it with what the app knows about a result.
pub(super) fn note(about: &mut serde_json::Value, kept: serde_json::Value) {
    about[KEPT] = kept;
}

/// What [`note`] put there.
pub(super) fn noted(about: &serde_json::Value) -> Option<serde_json::Value> {
    about.get(KEPT).filter(|kept| kept.is_object()).cloned()
}

/// The same for a sample result in a dry run.
pub(super) fn note_sample(node: &Node, stdout: &str, about: &mut serde_json::Value) {
    if !crate::file_step::keeps_records(node) {
        return;
    }
    let sample: serde_json::Value = serde_json::from_str(stdout.trim()).unwrap_or_default();
    let number = |name: &str| {
        let number = sample.get(name).and_then(serde_json::Value::as_u64);
        usize::try_from(number.unwrap_or(0)).unwrap_or(0)
    };
    let counts = Counts {
        added: number("added"),
        already_there: number("alreadyThere"),
        to_review: number("toReview"),
        decided_before: number("decidedBefore"),
    };
    note(about, self::about(&counts, "", ""));
}

/// `node.X.summary`, `node.X.added` and `node.X.toReview`.
pub(super) fn values_of(structured_json: &str) -> Vec<(&'static str, String)> {
    if !structured_json.contains(KEPT) {
        return Vec::new();
    }
    let about: serde_json::Value = serde_json::from_str(structured_json).unwrap_or_default();
    let Some(kept) = about.get(KEPT) else {
        return Vec::new();
    };
    crate::file_step::RECORD_VALUES
        .iter()
        .filter_map(|name| {
            let text = match kept.get(*name)? {
                serde_json::Value::String(text) => text.clone(),
                value => value.to_string(),
            };
            Some((*name, text))
        })
        .collect()
}

/// `false`: the table is not the one that was read any more.
fn write(
    sending: &sending::Sending,
    step: &Step,
    path: &Path,
    looked: &Looked<'_>,
) -> Result<bool, String> {
    let shown = crate::paths::with_slashes(path);
    let writes: Vec<&Judged> = looked.with(|fate| fate == Fate::Write).collect();
    let open = |line: &Action| {
        line.target == shown && matches!(line.state, LineState::Pending | LineState::Uncertain)
    };
    let lines =
        (sending.db.sent_before(&step.run_id, &step.node_id)).map_err(|error| error.to_string())?;
    // An earlier try broke off. The table says what became of its rows.
    for line in lines.iter().filter(|line| open(line)) {
        let end = if looked.sheet.has(&line.part) {
            End::found(shown.clone())
        } else {
            End::not_there()
        };
        sending.end(line.id, &end);
    }
    if writes.is_empty() {
        return Ok(true);
    }
    let name = crate::record_table::name_of(path);
    let rows: Vec<String> = (writes.iter())
        .map(|one| looked.sheet.new_line(&one.values))
        .collect();
    let content = looked.sheet.table.with(&rows, &[], &name)?;
    crate::file_step::make_folder(path)?;
    let mut begun: Vec<i64> = Vec::with_capacity(writes.len());
    // Why these rows are not written now.
    let mut stop = None;
    for one in &writes {
        match sending.begin_row(intent(&looked.sheet, one, &shown)) {
            Ok(Start::Go(id)) => begun.push(id),
            // Somebody said so at this very moment, and the content has the row.
            Ok(Start::Done(_)) => stop = Some(Ok(false)),
            Ok(Start::Ask(why)) | Err(why) => stop = Some(Err(why)),
        }
        if stop.is_some() {
            break;
        }
    }
    let done = match stop {
        Some(stop) => stop,
        None => {
            // The person can put the table back later (`undo.rs`).
            let follow = |file: &Path| {
                crate::undo::begin_file(&sending.db, &step.run_id, &step.node_id, file)
            };
            looked.sheet.table.replace_with(path, &content, follow)
        }
    };
    let end = match &done {
        Ok(true) => End::answered("", shown),
        Ok(false) => End::refused("The table was changed at that moment, so it was read again."),
        Err(problem) => End::refused(problem),
    };
    for id in begun {
        sending.end(id, &end);
    }
    done
}

/// What later steps get: the numbers, a sentence, the new records and those
/// that wait.
fn result(
    work: &RecordWork,
    name: &str,
    looked: &Looked<'_>,
    entries: &[Entry],
) -> (String, String) {
    let counts = looked.counts();
    let number = |count: usize| Json::Number(serde_json::Number::from(count));
    let text = |text: String| Json::Text(text);
    let names = work.names();
    let values = |at: usize, one: &Judged| {
        let value = |(field, value): (&String, &Option<crate::values::Value>)| {
            let came = || crate::records::came(&entries[at], field);
            let text = |value: &crate::values::Value| match value {
                crate::values::Value::Amount(amount) => amount.unmistaken().to_string(),
                value => value.to_string(),
            };
            let told = value.as_ref().map(text).or_else(came);
            (field.clone(), told.map_or(Json::Null, Json::Text))
        };
        Json::Record(names.iter().zip(&one.values).map(value).collect())
    };
    let mut fields = vec![
        ("summary".to_string(), text(counts.sentence())),
        ("table".to_string(), text(name.to_string())),
        ("added".to_string(), number(counts.added)),
        ("alreadyThere".to_string(), number(counts.already_there)),
        ("toReview".to_string(), number(counts.to_review)),
        ("decidedBefore".to_string(), number(counts.decided_before)),
    ];
    let short = Json::Record(fields.clone());
    let mut records = Vec::new();
    let mut review = Vec::new();
    for (at, (one, fate)) in looked.judged.iter().zip(&looked.fates).enumerate() {
        match fate {
            Fate::Write | Fate::Written => records.push(values(at, one)),
            Fate::Wait => review.push(Json::Record(vec![
                ("values".into(), values(at, one)),
                ("why".into(), text(crate::records::why_it_waits(one))),
            ])),
            Fate::There | Fate::Left => {}
        }
    }
    fields.push(("records".to_string(), Json::List(records)));
    fields.push(("review".to_string(), Json::List(review)));
    let pretty = |value: &Json| serde_json::to_string_pretty(value).unwrap_or_default();
    let all = pretty(&Json::Record(fields));
    if all.chars().count() <= MAX_STREAM_CHARS {
        return (all, String::new());
    }
    (
        pretty(&short),
        "The records are too many to pass on, so later steps only get the numbers. The table has them all."
            .into(),
    )
}
