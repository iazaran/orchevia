//! What a run that goes on after a failure can count on.
//!
//! A run that goes on takes finished work from the run before it, one step at a
//! time. When it stops early itself, it did not get to all of that. The next one
//! still finds it here: work that is done is never forgotten, because it would
//! be done, sent or published a second time.

use crate::db::{RunStatus, SqliteDb, StoredNodeResult, StoredRun};
use crate::engine::EngineError;
use crate::nested::{progress_of, ItemResult, Progress};
use crate::run_controls::{self, RecoveryChoice};
use crate::workflow::{Node, NodeKind, Workflow};
use std::collections::{BTreeMap, HashMap, HashSet};

/// The results of a run, with those that it was to take from the runs before it
/// and did not get to.
#[derive(Default)]
pub(crate) struct History {
    pub rows: Vec<StoredNodeResult>,
    /// The steps that succeeded at least once, whatever became of it.
    pub worked: HashSet<String>,
}

pub(crate) fn history(db: &SqliteDb, run_id: &str) -> Result<History, EngineError> {
    look_back(db, run_id, &mut HashSet::from([run_id.to_string()]))
}

fn is_done(row: &StoredNodeResult) -> bool {
    matches!(row.status.as_str(), "succeeded" | "approved")
}

fn look_back(
    db: &SqliteDb,
    run_id: &str,
    seen: &mut HashSet<String>,
) -> Result<History, EngineError> {
    let mut rows = db.list_node_results(run_id)?;
    let current = run_controls::current_results(&rows);
    let mut worked: HashSet<String> = (current.iter())
        .filter(|row| row.status == "succeeded")
        .map(|row| row.node_id.clone())
        .collect();
    let run = db.get_run(run_id)?;
    let source = run
        .as_ref()
        .and_then(|r| r.execution.recovered_from.clone());
    let (Some(run), Some(source)) = (run, source.filter(|id| seen.insert(id.clone()))) else {
        return Ok(History { rows, worked });
    };
    let before = look_back(db, &source, seen)?;
    let corrected = run_controls::corrected_steps(&rows);
    let choices = &run.execution.recovery_choices;
    let mut found = Vec::new();
    let of = |rows: &[StoredNodeResult], id: &str| -> Vec<StoredNodeResult> {
        rows.iter().filter(|r| r.node_id == id).cloned().collect()
    };

    // Results that it was to use again, and answers of the person.
    let mut kept: HashMap<String, Vec<StoredNodeResult>> = HashMap::new();
    for row in db.recovery_results(run_id)? {
        kept.entry(row.node_id.clone()).or_default().push(row);
    }
    let mut kept: Vec<_> = kept.into_iter().collect();
    kept.sort_by(|a, b| a.0.cmp(&b.0));
    for (step, results) in kept {
        let own = of(&current, &step);
        if corrected.contains(&step) || own.last().is_some_and(|row| !is_done(row)) {
            continue;
        }
        let used = own.iter().filter(|row| is_done(row)).count();
        found.extend(results.into_iter().skip(used));
    }

    // The items of a list that were done, or stopped half way.
    let workflow = db.get_run_snapshot(run_id)?;
    let steps = workflow.iter().flat_map(crate::nested::steps);
    for step in steps.map(|(node, _)| node.id.as_str()) {
        if choices.get(step) == Some(&RecoveryChoice::Reuse)
            || corrected.contains(step)
            || works_on_new_results(workflow.as_ref(), choices, &rows, step)
        {
            continue;
        }
        let earlier = of(&run_controls::current_results(&before.rows), step);
        let Some(last) = earlier.last() else {
            continue;
        };
        // The person chose to do all of it again, unless its files are gone.
        if last.status == "succeeded"
            && !crate::undo::undone_steps(db, &source)
                .map_err(EngineError::Validation)?
                .contains(step)
        {
            continue;
        }
        let own = of(&current, step);
        let Some(mine) = own.last() else {
            found.extend(earlier);
            continue;
        };
        if own.len() != earlier.len() {
            continue;
        }
        if let (Some(old), Some(progress)) = (progress_of(last), progress_of(mine)) {
            if let Some(progress) = with_earlier(progress, old) {
                let id = mine.id;
                for row in rows.iter_mut().filter(|row| row.id == id) {
                    put_progress(row, &progress);
                }
            }
        }
    }
    // What it was to do again and did not get to.
    let own: HashSet<&str> = rows.iter().map(|row| row.node_id.as_str()).collect();
    let not_yet = choices.iter().filter(|(id, choice)| {
        **choice != RecoveryChoice::Reuse
            && !own.contains(id.as_str())
            && before.worked.contains(*id)
    });
    worked.extend(not_yet.map(|(id, _)| id.clone()));
    let done = found.iter().filter(|row| row.status == "succeeded");
    worked.extend(done.map(|row| row.node_id.clone()));
    rows.extend(found);
    Ok(History { rows, worked })
}

/// The items with what is known of them from the run before, when that says
/// more. `None` when it does not, or when they are other items.
fn with_earlier(mut now: Progress, old: Progress) -> Option<Progress> {
    if now.workflow_id != old.workflow_id || now.items != old.items {
        return None;
    }
    let mut more = false;
    for (index, result) in old.results.into_iter().enumerate() {
        match now.results.get_mut(index) {
            // It could not go on there, so nothing changed for it.
            Some(known) if known.run_id.is_none() && result.run_id.is_some() => *known = result,
            Some(_) => continue,
            None => now.results.push(result),
        }
        more = true;
    }
    more.then_some(now)
}

fn put_progress(row: &mut StoredNodeResult, progress: &Progress) {
    if let Ok(mut about) = serde_json::from_str::<serde_json::Value>(&row.structured_json) {
        about["nested"] = serde_json::json!(progress);
        row.structured_json = about.to_string();
    }
}

/// Whether a step before this one ran again in a recovery, or a feedback
/// correction changed its work. The values may be the same while the files are
/// not, so an old "PASS" says nothing about them. A step on a branch that this
/// run did not take changed nothing.
pub(crate) fn works_on_new_results(
    workflow: Option<&Workflow>,
    choices: &HashMap<String, RecoveryChoice>,
    rows: &[StoredNodeResult],
    step: &str,
) -> bool {
    if run_controls::corrected_steps(rows).contains(step) {
        return true;
    }
    let again: HashSet<String> = rows
        .iter()
        .filter(|row| row.status != "skipped" && row.node_id != step)
        .filter(|row| choices.get(&row.node_id) == Some(&RecoveryChoice::Replay))
        .map(|row| row.node_id.clone())
        .collect();
    if again.is_empty() {
        return false;
    }
    workflow
        .is_none_or(|workflow| run_controls::downstream_closure(workflow, &again).contains(step))
}

/// What a run that goes on does with the run that an item had before.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Way {
    /// It is finished.
    Keep,
    /// It stopped, and goes on there.
    GoOn,
    /// It starts from its first step.
    Afresh,
}

pub(crate) fn way_of(db: &SqliteDb, run: &StoredRun) -> Result<Way, EngineError> {
    Ok(match run.status {
        // Without its files, a finished item is not finished any more.
        RunStatus::Succeeded
            if crate::undo::undone_steps(db, &run.id)
                .map_err(EngineError::Validation)?
                .is_empty() =>
        {
            Way::Keep
        }
        RunStatus::Failed if !history(db, &run.id)?.rows.is_empty() => Way::GoOn,
        _ => Way::Afresh,
    })
}

/// Whether an item can get other values than its run did, although all steps
/// before it kept their results. In doubt it does.
pub(crate) fn gets_other_values(
    db: &SqliteDb,
    run: &StoredRun,
    (now, target): (&Workflow, Option<&Workflow>),
    step: &str,
) -> Result<bool, EngineError> {
    let parent = run.execution.nested.as_ref();
    let before = match parent {
        Some(origin) => db.get_run_snapshot(&origin.parent_run_id)?,
        None => None,
    };
    let (Some(before), Some(target), Some(then)) = (before, target, db.get_run_snapshot(&run.id)?)
    else {
        return Ok(true);
    };
    let of = |workflow: &Workflow| {
        let node = workflow.nodes.iter().find(|node| node.id == step)?;
        let inputs = node.config.workflow_inputs.clone().unwrap_or_default();
        Some((node.config.for_each.clone(), inputs))
    };
    let Some((list, inputs)) = of(now) else {
        return Ok(true);
    };
    let mut names: Vec<String> = (inputs.values().chain(list.as_ref()))
        .flat_map(|text| crate::prompt::referenced_variables(text))
        .collect();
    if of(&before) != Some((list, inputs)) || then.id != target.id || then.inputs != target.inputs {
        return Ok(true);
    }
    // A list is worked on again, so what it is made of counts too.
    let lists = |workflow: &Workflow| -> BTreeMap<String, String> {
        (workflow.nodes.iter())
            .filter(|node| node.kind == NodeKind::Data)
            .filter(|node| {
                let from = HashSet::from([node.id.clone()]);
                run_controls::downstream_closure(workflow, &from).contains(step)
            })
            .map(|node| {
                let config = serde_json::to_string(&node.config).unwrap_or_default();
                (node.id.clone(), config)
            })
            .collect()
    };
    let made = lists(now);
    if made != lists(&before) {
        return Ok(true);
    }
    names.extend((made.values()).flat_map(|config| crate::prompt::referenced_variables(config)));
    // So does the answer of a condition that one of the values names.
    let mut answers: Vec<&Node> = (now.nodes.iter())
        .filter(|node| node.kind == NodeKind::Condition)
        .collect();
    while let Some(at) = answers.iter().position(|node| {
        // `{{node.check}}` is short for `{{node.check.output}}`.
        let own = format!("node.{}", node.id);
        (names.iter())
            .filter_map(|name| name.strip_prefix(&own))
            .any(|rest| rest.is_empty() || rest.starts_with('.'))
    }) {
        let node = answers.swap_remove(at);
        let then = before.nodes.iter().find(|one| one.id == node.id);
        if then.is_none_or(|then| then.config != node.config) {
            return Ok(true);
        }
        let clauses = node.config.condition.iter().flat_map(|one| &one.clauses);
        for clause in clauses {
            names.push(clause.left.trim().to_string());
            names.extend(crate::prompt::referenced_variables(&clause.right));
        }
    }
    // `{{run.id}}` is another one in every run.
    Ok(names.iter().any(|name| {
        name.starts_with("run.")
            || (name == "workflow.name" && before.name != now.name)
            || (name.starts_with("input.") && before.inputs != now.inputs)
    }))
}

/// Whether starting this run again would do something a second time, also in
/// the runs that it started and that failed.
pub(crate) fn did_something(db: &SqliteDb, run_id: &str) -> Result<bool, EngineError> {
    did_something_in(db, run_id, 0)
}

fn did_something_in(db: &SqliteDb, run_id: &str, depth: usize) -> Result<bool, EngineError> {
    let Some(workflow) = db.get_run_snapshot(run_id)? else {
        return Ok(true);
    };
    if depth > crate::nested::MAX_DEPTH {
        return Ok(true);
    }
    let past = history(db, run_id)?;
    if (workflow.nodes.iter()).any(|node| past.worked.contains(&node.id) && leaves_a_mark(node)) {
        return Ok(true);
    }
    for item in (past.rows.iter())
        .filter_map(progress_of)
        .flat_map(|progress| progress.results)
    {
        let did = match item.run_id.as_deref() {
            Some(id) => did_something_in(db, id, depth + 1)?,
            None => item.status == "succeeded",
        };
        if did {
            return Ok(true);
        }
    }
    Ok(false)
}

/// Whether a step can change or send something, however it calls itself.
fn leaves_a_mark(node: &Node) -> bool {
    let mut plain = node.clone();
    plain.config.only_reads = None;
    matches!(node.kind, NodeKind::Workflow | NodeKind::Agent)
        || (run_controls::effectful(node.kind)
            && (crate::workflow::publishes(node)
                || crate::rehearsal::shown(&plain, None).is_some()))
}

/// A step that a run does again although it worked.
pub(crate) fn step_of(above: &str, name: &str, node: &Node) -> run_controls::Again {
    let label = node.label.as_deref().unwrap_or(&node.id);
    run_controls::Again {
        id: format!("{above}{}", node.id),
        name: format!("{name}{label}"),
    }
}

/// How the steps of an item are called: its own step, and which item of it.
pub(crate) fn item_of(
    step: &run_controls::Again,
    progress: &Progress,
    index: usize,
) -> (String, String) {
    let number = index + 1;
    let which = match progress.items {
        Some(_) => format!(", item {number}"),
        None => String::new(),
    };
    (
        format!("{}[{number}]/", step.id),
        format!("{}{which}: ", step.name),
    )
}

/// Every step of an item that worked, when the item starts from its first step.
pub(crate) fn all_of(
    db: &SqliteDb,
    item: &ItemResult,
    (above, name): (String, String),
    depth: usize,
) -> Result<Vec<run_controls::Again>, EngineError> {
    let Some(run_id) = item.run_id.as_deref() else {
        return Ok(Vec::new());
    };
    let Some(workflow) = db.get_run_snapshot(run_id)? else {
        // Its run was deleted. It worked, and nobody knows more.
        let one = run_controls::Again {
            id: above.trim_end_matches('/').to_string(),
            name: name.trim_end_matches(": ").to_string(),
        };
        return Ok((item.status == "succeeded")
            .then_some(one)
            .into_iter()
            .collect());
    };
    let past = history(db, run_id)?;
    let rows = run_controls::current_results(&past.rows);
    let mut found = Vec::new();
    for node in (workflow.nodes.iter()).filter(|node| run_controls::effectful(node.kind)) {
        let step = step_of(&above, &name, node);
        if past.worked.contains(&node.id) {
            found.push(step);
            continue;
        }
        let last = rows.iter().rfind(|row| row.node_id == node.id);
        let Some(progress) = last.and_then(progress_of) else {
            continue;
        };
        if depth > crate::nested::MAX_DEPTH {
            continue;
        }
        for (index, item) in progress.results.iter().enumerate() {
            let names = item_of(&step, &progress, index);
            found.extend(all_of(db, item, names, depth + 1)?);
        }
    }
    Ok(found)
}
