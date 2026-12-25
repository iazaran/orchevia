//! Looks at what is on this computer: names of files, one table, the runs of
//! workflows, questions to AI programs, and a process that somebody typed.
//! They only read, and each says when it stopped before the end.

use super::catalog::{file_shape, words_of, Catalog};
use super::group::{day_in, groups, pattern_of, Group, Item};
use super::rhythm::{often, rhythm, Rhythm};
use super::{
    many, said, Answers, By, Empty, Evidence, Found, Harvest, Now, ProcessStep, Seen, Shape,
    Source, Task, CANCELLED, DAYS, LEAST_DAYS, LEAST_TIMES, MOST_STEPS, MOST_TASKS, MOST_TEXT,
};
use crate::benefit::{Ended, Reader};
use crate::db::{DbError, SqliteDb, StoredRun, StoredWorkflow};
use crate::record_table::Table;
use crate::values::{date, day_order_of, DayOrder, Style};
use crate::watch::{scan_some, FoundFile, ScanProblem};
use chrono::{DateTime, Datelike, Duration, NaiveDate, Timelike, Utc};
use std::collections::{BTreeMap, HashMap, HashSet};
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};

/// Files that one look sorts.
const MOST_FILES: usize = 20_000;
/// Cells of a column that tell whether it holds dates.
const SAMPLE: usize = 200;
/// The share of empty cells from which a column is named, in percent.
const EMPTY_SHARE: usize = 10;
const MOST_EMPTY: usize = 3;
/// The share of corrected results from which they are work, in percent.
const CORRECTED_SHARE: u32 = 20;
/// Hours of waiting that a person would notice.
const LONG_WAIT: i64 = 8;
/// Minutes around the usual time of the day.
const SAME_TIME: i64 = 90;

/// How many days a look covered: from the first day with something, at most
/// [`DAYS`].
pub(super) fn covered(first: Option<NaiveDate>, now: Now) -> u32 {
    let Some(first) = first else { return 0 };
    let days = (now.today() - first.max(now.floor())).num_days() + 1;
    u32::try_from(days.max(1)).unwrap_or(1).min(DAYS)
}

/// The counts of work that happened on these days.
pub(super) fn seen(days: &[NaiveDate], window: u32, now: Now) -> Seen {
    let (low, high) = often(days, window, now.today());
    let last = days.iter().max().copied();
    let quiet = last.map_or(0, |last| (now.today() - last).num_days().max(0));
    Seen {
        count: many(days.len()),
        window,
        days: many(days.iter().collect::<HashSet<_>>().len()),
        low,
        high,
        rhythm: rhythm(days),
        quiet: u32::try_from(quiet).unwrap_or(u32::MAX),
        ..Seen::default()
    }
}

pub(super) fn repeats(days: &[NaiveDate]) -> bool {
    days.len() >= LEAST_TIMES && days.iter().collect::<HashSet<_>>().len() >= LEAST_DAYS
}

pub(super) fn task(source: Source, shape: Shape, title: String) -> Task {
    Task {
        source,
        shape,
        // Somebody else may have written it, and it can end up in a goal.
        title: crate::watch::plain_line(&title, 120),
        topic: None,
        seen: None,
        workflow_id: None,
        steps: Vec::new(),
        answers: Answers::default(),
        tried_at: None,
        followed: None,
    }
}

/// The largest first, and not more than a person wants to read.
pub(super) fn largest(mut found: Vec<Found>) -> Vec<Found> {
    let count = |one: &Found| one.task.seen.as_ref().map_or(0, |seen| seen.count);
    found.sort_by(|a, b| (count(b).cmp(&count(a))).then_with(|| a.key.cmp(&b.key)));
    found.truncate(MOST_TASKS);
    found
}

// -- A folder --------------------------------------------------------------------------

/// Names, sizes and dates. No file is opened.
pub(super) fn folder(path: &str, now: Now, cancel: &AtomicBool) -> Result<Harvest, String> {
    let path = path.trim();
    if !Path::new(path).is_absolute() {
        return Err("Choose a folder with its full path.".into());
    }
    let stopped = || cancel.load(Ordering::SeqCst);
    let (files, problem) =
        scan_some(path, None, MOST_FILES, &stopped).map_err(|problem| match problem {
            ScanProblem::Unreadable(error) => format!("This folder cannot be read: {error}"),
            _ => "This folder is not there.".to_string(),
        })?;
    if stopped() {
        return Err(CANCELLED.into());
    }
    let changed = |file: &FoundFile| -> Option<DateTime<Utc>> {
        file.changed.first().copied().flatten().map(Into::into)
    };
    let days: Vec<Option<NaiveDate>> = (files.iter())
        .map(|file| changed(file).map(|at| now.day(at)))
        .collect();
    let first = days.iter().flatten().min().copied();
    let limited = problem.is_some();
    let window = covered(first, now);

    // Only files that people make for their work.
    let of_work: Vec<(usize, Shape, Item)> = (files.iter().enumerate())
        .filter_map(|(at, file)| {
            let name = file.path.rsplit('/').next().unwrap_or(&file.path);
            let (text, ending) = name.rsplit_once('.')?;
            let ending = ending.to_lowercase();
            let shape = file_shape(&ending)?;
            let text = text.to_string();
            Some((at, shape, Item { text, ending }))
        })
        .collect();
    let items: Vec<Item> = of_work.iter().map(|(_, _, item)| item.clone()).collect();
    let mut found = Vec::new();
    for group in groups(&items, &HashSet::new()) {
        let Some(one) = files_of(&group, &of_work, &files, &days, window, now, limited) else {
            continue;
        };
        found.push(one);
    }
    Ok(Harvest {
        counted: files.len(),
        window,
        limited,
        found: largest(found),
    })
}

fn files_of(
    group: &Group,
    of_work: &[(usize, Shape, Item)],
    files: &[FoundFile],
    days: &[Option<NaiveDate>],
    window: u32,
    now: Now,
    limited: bool,
) -> Option<Found> {
    let (floor, today) = (now.floor(), now.today());
    let members: Vec<&(usize, Shape, Item)> = group
        .items
        .iter()
        .filter_map(|at| of_work.get(*at))
        .collect();
    let shape = members.first()?.1;
    let changed: Vec<Option<NaiveDate>> = members
        .iter()
        .map(|(at, ..)| days.get(*at).copied().flatten())
        .collect();
    // A copy or a download puts all files on one day. Then their names know
    // better, if every one of them has a day.
    let named: Vec<Option<NaiveDate>> = members
        .iter()
        .map(|(_, _, item)| day_in(&item.text))
        .collect();
    let several = |days: &[Option<NaiveDate>]| days.iter().flatten().collect::<HashSet<_>>().len();
    let by_name = named.iter().all(Option::is_some) && several(&named) > several(&changed);
    let own = if by_name { named } else { changed };
    let mut lines: Vec<(NaiveDate, &FoundFile)> = (members.iter().zip(own))
        .filter_map(|((at, ..), day)| Some((day?, files.get(*at)?)))
        .filter(|(day, _)| (floor..=today).contains(day))
        .collect();
    lines.sort_by(|a, b| b.0.cmp(&a.0).then_with(|| a.1.path.cmp(&b.1.path)));
    let own: Vec<NaiveDate> = lines.iter().map(|(day, _)| *day).collect();
    if !repeats(&own) {
        return None;
    }
    // Days from names reach back as far as they say.
    let window = match by_name {
        true => window.max(covered(own.iter().min().copied(), now)),
        false => window,
    };
    let mut task = task(Source::Folder, shape, group.title.clone());
    task.topic.clone_from(&group.topic);
    task.seen = Some(Seen {
        others: many(group.others),
        by_name,
        limited,
        ..seen(&own, window, now)
    });
    let evidence = lines.iter().map(|(day, file)| Evidence {
        at: day.to_string(),
        text: said(&file.path, 200),
        ..Evidence::default()
    });
    Some(Found {
        key: group.key.clone(),
        task,
        evidence: evidence.collect(),
    })
}

// -- A table ---------------------------------------------------------------------------

/// The names of the columns, and how many cells are dates or empty.
pub(super) fn table(path: &str, now: Now) -> Result<Harvest, String> {
    let path = path.trim();
    if !Path::new(path).is_absolute() {
        return Err("Choose a table with its full path.".into());
    }
    let table = Table::read(Path::new(path), &[])?;
    if !table.exists {
        return Err("This table is not there.".into());
    }
    if table.len() == 0 {
        return Err("This table has no rows yet.".into());
    }
    let rows = table.len();
    let columns = 0..table.columns.len();
    // The first column that nearly always holds a date says when a row came.
    let dates = columns.clone().find_map(|column| days_of(&table, column));
    let floor = now.floor();
    let recent: Vec<NaiveDate> = (dates.iter().flatten().copied())
        .filter(|day| (floor..=now.today()).contains(day))
        .collect();
    let first = dates.iter().flatten().min().copied();
    let window = covered(first, now);
    let mut empty: Vec<Empty> = columns
        .filter(|column| !table.columns[*column].trim().is_empty())
        .filter_map(|column| {
            let none = (0..rows).filter(|row| table.cell(*row, column).trim().is_empty());
            let count = none.count();
            // An unused column is no gap, and a few empty cells are none.
            let gap = count < rows && count > 0 && count * 100 >= rows * EMPTY_SHARE;
            gap.then(|| Empty {
                column: said(&table.columns[column], 60),
                count: many(count),
            })
        })
        .collect();
    empty.sort_by_key(|one| std::cmp::Reverse(one.count));
    empty.truncate(MOST_EMPTY);

    let name = crate::record_table::name_of(Path::new(path));
    let title = pattern_of(&name);
    let words = words_of(&name);
    let mut task = task(Source::Table, Shape::Rows, title);
    task.topic = Catalog::get().topic_of(&words).map(str::to_string);
    task.seen = Some(Seen {
        rows: Some(many(rows)),
        empty,
        // Without a date nobody can tell how often a row comes.
        ..match dates.is_some() {
            true => seen(&recent, window, now),
            false => Seen::default(),
        }
    });
    let mut weeks: BTreeMap<NaiveDate, usize> = BTreeMap::new();
    for day in &recent {
        let monday = *day - Duration::days(i64::from(day.weekday().num_days_from_monday()));
        *weeks.entry(monday).or_default() += 1;
    }
    let evidence = weeks.iter().rev().map(|(monday, count)| Evidence {
        at: monday.to_string(),
        text: count.to_string(),
        ..Evidence::default()
    });
    Ok(Harvest {
        counted: rows,
        window: if dates.is_some() { window } else { 0 },
        limited: false,
        found: vec![Found {
            key: "rows".into(),
            evidence: evidence.collect(),
            task,
        }],
    })
}

/// The days in a column, if nearly all of its cells are dates.
fn days_of(table: &Table, column: usize) -> Option<Vec<NaiveDate>> {
    let cells = || {
        (0..table.len())
            .map(move |row| table.cell(row, column).trim())
            .filter(|cell| !cell.is_empty())
    };
    let order = cells()
        .map(day_order_of)
        .find(|order| *order != DayOrder::Unknown);
    let style = Style {
        dates: order.unwrap_or_default(),
        ..Style::default()
    };
    let day = |cell: &str| date(cell, style).ok().flatten();
    let (mut looked, mut read) = (0, 0);
    for cell in cells().take(SAMPLE) {
        looked += 1;
        read += usize::from(day(cell).is_some());
    }
    (looked > 0 && read * 100 >= looked * 80).then(|| cells().filter_map(day).collect())
}

// -- Runs of workflows -----------------------------------------------------------------

/// Not by an automation, by another run or another AI, or once more after a
/// failure.
fn by_hand(run: &StoredRun) -> bool {
    let about = &run.execution;
    !about.options.practice()
        && about.trial.is_none()
        && about.alongside.is_none()
        && about.nested.is_none()
        && about.recovered_from.is_none()
        && about.started_by.is_none()
        && !run.id.starts_with("run-sched")
        && !run.inputs.contains_key("automationKind")
}

/// What the person starts, corrects and lets wait. The texts of the runs are
/// not read.
pub(super) fn runs(db: &SqliteDb, now: Now) -> Result<Harvest, String> {
    let failed = |error: DbError| error.to_string();
    let from = now.utc - Duration::days(i64::from(DAYS));
    let workflows = db.list_workflows().map_err(failed)?;
    let automated: HashSet<String> = (db.list_schedules().map_err(failed)?.into_iter())
        .map(|one| one.workflow_id)
        .chain((db.list_watchers().map_err(failed)?.into_iter()).map(|one| one.workflow_id))
        .collect();
    let reader = Reader::new(db).map_err(failed)?;
    let pieces = reader.pieces(from, now.utc, &[]).map_err(failed)?;
    let window = covered(
        pieces.iter().map(|piece| now.day(piece.started_at)).min(),
        now,
    );
    let mut waits = waits(db, from).map_err(failed)?;
    let mut found = Vec::new();
    for workflow in &workflows {
        if !automated.contains(&workflow.id) {
            found.extend(started(db, workflow, from, window, now)?);
        }
        let own = pieces
            .iter()
            .filter(|piece| piece.workflow_id == workflow.id);
        let ended: Vec<_> = own
            .filter(|piece| {
                matches!(
                    piece.ended,
                    Ended::Finished | Ended::Declined | Ended::Failed
                )
            })
            .collect();
        let corrected: Vec<DateTime<Utc>> = (ended.iter())
            .filter(|piece| piece.corrected())
            .map(|piece| piece.started_at)
            .collect();
        let enough = many(corrected.len()) * 100 >= many(ended.len()) * CORRECTED_SHARE;
        if enough {
            let about = Seen {
                of: Some(many(ended.len())),
                ..Seen::default()
            };
            found.extend(of_workflow(
                workflow,
                Shape::Corrected,
                &corrected,
                window,
                now,
                about,
            ));
        }
        let mut waited = waits.remove(&workflow.id).unwrap_or_default();
        waited.sort_by_key(|(_, hours)| *hours);
        let usual = waited.get(waited.len() / 2).map_or(0, |(_, hours)| *hours);
        if usual >= LONG_WAIT {
            let at: Vec<DateTime<Utc>> = waited.iter().map(|(at, _)| *at).collect();
            let about = Seen {
                hours: u32::try_from(usual).ok(),
                ..Seen::default()
            };
            found.extend(of_workflow(
                workflow,
                Shape::Waiting,
                &at,
                window,
                now,
                about,
            ));
        }
    }
    Ok(Harvest {
        counted: pieces.len(),
        window,
        limited: false,
        found: largest(found),
    })
}

/// A workflow that the person starts by hand with a rhythm, at about the same
/// time, and always with the same answers.
fn started(
    db: &SqliteDb,
    workflow: &StoredWorkflow,
    from: DateTime<Utc>,
    window: u32,
    now: Now,
) -> Result<Option<Found>, String> {
    let runs = db
        .list_workflow_runs(&workflow.id, 1_000)
        .map_err(|error| error.to_string())?;
    let own: Vec<&StoredRun> = (runs.iter())
        .filter(|run| run.started_at >= from && by_hand(run))
        .collect();
    let answers: HashSet<BTreeMap<&String, &String>> =
        own.iter().map(|run| run.inputs.iter().collect()).collect();
    let mut clock: Vec<i64> = (own.iter())
        .map(|run| {
            let at = (now.local)(run.started_at);
            i64::from(at.hour() * 60 + at.minute())
        })
        .collect();
    clock.sort_unstable();
    let usual = clock.get(clock.len() / 2).copied().unwrap_or(0);
    let near = clock.iter().filter(|at| (**at - usual).abs() <= SAME_TIME);
    if answers.len() != 1 || near.count() * 10 < own.len() * 7 {
        return Ok(None);
    }
    let at: Vec<DateTime<Utc>> = own.iter().map(|run| run.started_at).collect();
    let found = of_workflow(workflow, Shape::Started, &at, window, now, Seen::default());
    Ok(found.filter(|one| {
        let seen = one.task.seen.as_ref();
        seen.is_some_and(|seen| !matches!(seen.rhythm, Rhythm::Few | Rhythm::Irregular))
    }))
}

fn of_workflow(
    workflow: &StoredWorkflow,
    shape: Shape,
    at: &[DateTime<Utc>],
    window: u32,
    now: Now,
    about: Seen,
) -> Option<Found> {
    let days: Vec<NaiveDate> = at.iter().map(|at| now.day(*at)).collect();
    if !repeats(&days) {
        return None;
    }
    let mut task = task(Source::Runs, shape, workflow.name.clone());
    task.workflow_id = Some(workflow.id.clone());
    let counted = seen(&days, window, now);
    task.seen = Some(Seen {
        of: about.of,
        hours: about.hours,
        ..counted
    });
    let mut newest = at.to_vec();
    newest.sort_unstable_by(|a, b| b.cmp(a));
    let evidence = newest.iter().map(|at| Evidence {
        at: now.shown(*at),
        text: workflow.name.clone(),
        ..Evidence::default()
    });
    Some(Found {
        key: format!("{}|{}", shape.name(), workflow.id),
        task,
        evidence: evidence.collect(),
    })
}

type Waits = HashMap<String, Vec<(DateTime<Utc>, i64)>>;

/// From the moment a step of a real run asked, to the answer of the person,
/// in whole hours, by workflow.
fn waits(db: &SqliteDb, from: DateTime<Utc>) -> crate::db::DbResult<Waits> {
    let conn = db.connection()?;
    let mut query = conn.prepare(
        "SELECT runs.workflow_id, n.run_id, n.node_id, n.status, n.started_at
         FROM node_results n JOIN runs ON runs.id = n.run_id
         WHERE n.status IN ('paused', 'approved', 'rejected') AND runs.trial_id IS NULL
           AND NOT (json_valid(runs.execution_json) AND (
                COALESCE(json_extract(runs.execution_json, '$.options.dryRun'), 0)
                OR COALESCE(json_extract(runs.execution_json, '$.options.rehearsal'), 0)))
         ORDER BY n.id",
    )?;
    let rows = query.query_map([], |row| {
        let text = |at: usize| row.get::<_, String>(at);
        Ok((text(0)?, text(1)?, text(2)?, text(3)?, text(4)?))
    })?;
    let mut asked: HashMap<(String, String), DateTime<Utc>> = HashMap::new();
    let mut waits = Waits::new();
    for row in rows {
        let (workflow, run, node, status, at) = row?;
        let Ok(at) = at.parse::<DateTime<Utc>>() else {
            continue;
        };
        if status == "paused" {
            // The first question counts: a second look changes nothing.
            asked.entry((run, node)).or_insert(at);
        } else if let Some(since) = asked.remove(&(run, node)) {
            if since >= from {
                let hours = at.signed_duration_since(since).num_hours();
                waits.entry(workflow).or_default().push((since, hours));
            }
        }
    }
    Ok(waits)
}

// -- Questions to an AI ----------------------------------------------------------------

/// What the person asks an AI again and again, as `repeated_work.rs` finds it.
pub(super) fn asked(home: &Path, now: Now) -> Harvest {
    let work = crate::repeated_work::find_in(home);
    let floor = now.floor();
    let days = |at: &[DateTime<Utc>]| -> Vec<NaiveDate> {
        let days = at.iter().map(|at| now.day(*at));
        days.filter(|day| (floor..=now.today()).contains(day))
            .collect()
    };
    let all: Vec<Vec<NaiveDate>> = work.repeats.iter().map(|one| days(&one.at)).collect();
    let window = covered(all.iter().flatten().min().copied(), now);
    let mut found = Vec::new();
    for (repeat, days) in work.repeats.iter().zip(&all) {
        if !repeats(days) {
            continue;
        }
        let mut task = task(Source::Ai, Shape::Asked, without_inputs(&repeat.prompt));
        task.topic = Catalog::get()
            .topic_of(&words_of(&repeat.text))
            .map(str::to_string);
        task.seen = Some(seen(days, window, now));
        let evidence = repeat.at.iter().rev().map(|at| Evidence {
            at: now.shown(*at),
            text: said(&repeat.text, 160),
            who: repeat.apps.join(", "),
            ..Evidence::default()
        });
        found.push(Found {
            key: repeat.id.clone(),
            task,
            evidence: evidence.collect(),
        });
    }
    let counted = work.sources.iter().map(|source| source.items as usize);
    Harvest {
        counted: counted.sum(),
        window,
        limited: false,
        found: largest(found),
    }
}

/// `Summarize {{input.link}} for me` as `Summarize … for me`.
fn without_inputs(prompt: &str) -> String {
    let mut text = String::new();
    let mut rest = prompt;
    while let Some((before, behind)) = rest.split_once("{{input.") {
        text.push_str(before);
        text.push('…');
        rest = behind.split_once("}}").map_or("", |(_, rest)| rest);
    }
    text + rest
}

// -- A described process ---------------------------------------------------------------

/// The steps as the person left them. Nothing is counted.
pub(super) fn process(title: &str, steps: &[ProcessStep]) -> Result<Harvest, String> {
    let title = said(title, 120);
    if title.is_empty() {
        return Err("Give the process a name.".into());
    }
    let steps: Vec<ProcessStep> = (steps.iter())
        .filter(|step| !step.text.trim().is_empty())
        .map(|step| {
            let person = step.by == Some(By::Person);
            ProcessStep {
                text: said(&step.text, MOST_TEXT),
                by: step.by,
                why: step.why.filter(|_| person),
                help: step.help.filter(|help| person && *help != By::Person),
            }
        })
        .collect();
    if steps.is_empty() {
        return Err("Write down at least one step.".into());
    }
    if steps.len() > MOST_STEPS {
        return Err(format!("A process can have up to {MOST_STEPS} steps."));
    }
    let mut task = task(Source::Process, Shape::Process, String::new());
    task.topic = Catalog::get()
        .topic_of(&words_of(&title))
        .map(str::to_string);
    let counted = steps.len();
    task.title = title;
    task.steps = steps;
    Ok(Harvest {
        counted,
        window: 0,
        limited: false,
        found: vec![Found {
            key: "process".into(),
            task,
            evidence: Vec::new(),
        }],
    })
}
