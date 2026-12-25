//! The File step that keeps records in a table (v1.2.0).
//!
//! `records.rs` says what an entry is beside the table. This decides what the
//! step does with it: write it, leave it, or let a person look.

use super::*;
use crate::actions::{Action, End, Intent, Kind, Start, State as LineState};
use crate::data::Value as Json;
use crate::file_step::{Done, FileWork, Place};
use crate::record_review::{self, Before, Keeper, State};
use crate::record_table::Table;
use crate::records::{Case, Counts, Entry, Judged, Outcome, RecordWork, Sheet, Typed};
use chrono::{DateTime, Utc};
use std::path::{Path, PathBuf};

/// Where the numbers of such a step are kept, for the app and for the values
/// that later steps use.
const KEPT: &str = "recordsKept";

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
    /// The rows that came from this app since then, also after a person looked
    /// at them.
    rows: Vec<String>,
}

impl Since {
    /// `None`: nobody can tell any more what the table held then.
    fn of(db: &SqliteDb, task: &TaskInput, place: &str) -> Option<Self> {
        let Some(trial) = &task.execution.trial else {
            return Some(Self::default());
        };
        let run = trial.from_run.as_deref();
        let lines = db.lines_since(place, run, trial.at).ok()?;
        if let Some(run) = run {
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
        Some(Self {
            at: Some(trial.at),
            rows,
        })
    }
}

/// Whether a test on past work can tell what the table held then.
pub(super) fn knows_table(db: &SqliteDb, task: &TaskInput, place: &Place) -> bool {
    // What is wrong with the table itself is said when it is read.
    let Ok(path) = crate::file_step::table_of(place) else {
        return true;
    };
    let since = Since::of(db, task, &crate::paths::with_slashes(&path));
    let work = task.node.config.file.as_ref();
    let names = work.and_then(|work| work.records.as_ref().map(RecordWork::names));
    let table = Table::read(&path, &names.unwrap_or_default());
    since.is_some_and(|since| table.map_or(true, |mut table| table.leave_out(&since.rows)))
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
    let judged = sheet.judge(&cases, chrono::Local::now().date_naive());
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
    let since = Since::of(db, task, &crate::paths::with_slashes(&path)).unwrap_or_default();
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
        kept: about(&counts, ""),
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
            kept: Some(about(&counts, &shown)),
        });
    }
    Err(record_review::BUSY.into())
}

fn about(counts: &Counts, place: &str) -> serde_json::Value {
    let mut about = serde_json::to_value(counts).unwrap_or_default();
    about["summary"] = serde_json::json!(counts.sentence());
    about["place"] = serde_json::json!(place);
    about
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
    note(about, self::about(&counts, ""));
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
