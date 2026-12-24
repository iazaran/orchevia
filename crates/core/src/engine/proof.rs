//! Notes in which state the files were that a check ran on or an AI looked
//! at, so that the evidence of the run can tell later whether they changed
//! (`evidence/folder.rs`).

use super::*;
use crate::evidence::folder::{state_of, State, Tested, KEY};

async fn state_in(dir: String) -> Option<State> {
    tokio::task::spawn_blocking(move || state_of(&dir))
        .await
        .ok()
        .flatten()
}

/// The last result of the step, after it did its work.
fn last(db: &SqliteDb, task: &TaskInput) -> Option<StoredNodeResult> {
    let rows = db.list_node_results(&task.run_id).ok()?;
    rows.into_iter().rfind(|row| row.node_id == task.node.id)
}

/// A step still counts when this cannot be written down.
fn note(db: &SqliteDb, row: &StoredNodeResult, tested: &Tested) {
    if let Ok(tested) = serde_json::to_value(tested) {
        let _ = db.merge_result_metadata(row.id, KEY, &tested);
    }
}

/// Run a command. For one that checks something, the files before and after.
pub(super) async fn around_command<F>(
    db: &Arc<SqliteDb>,
    task: &TaskInput,
    command: &str,
    work: F,
) -> TaskOutcome
where
    F: std::future::Future<Output = TaskOutcome>,
{
    let workflow = db.get_run_workflow(&task.run_id).ok().flatten();
    let checks =
        workflow.is_some_and(|workflow| crate::evidence::is_check(&workflow, &task.node, command));
    let folder = command_working_dir(task).filter(|_| checks && !practises(task));
    let before = match folder {
        Some(folder) => state_in(folder.to_string()).await,
        None => None,
    };
    let outcome = work.await;
    if let (Some(before), Some(row)) = (before, last(db, task)) {
        let after = state_in(before.folder.clone()).await;
        let after = after.filter(|after| *after != before);
        note(db, &row, &Tested { before, after });
    }
    outcome
}

/// The files as an AI step left them: what it says is about these.
pub(super) async fn after_ai(db: &Arc<SqliteDb>, task: &TaskInput) {
    if practises(task) {
        return;
    }
    let Some(row) = last(db, task) else {
        return;
    };
    let about: serde_json::Value = serde_json::from_str(&row.structured_json).unwrap_or_default();
    // Other AIs look at the answer next, and its result takes this over.
    let draft = crate::second_opinion::part_of(&about) == Some(crate::second_opinion::ANSWER);
    if row.status != "succeeded" && !draft {
        return;
    }
    let Some(folder) = about["outputFolder"].as_str() else {
        return;
    };
    // The result of an earlier run was about the files of then.
    if about.get("reusedFrom").is_some() || about["stored"] == true {
        return;
    }
    if let Some(before) = state_in(folder.to_string()).await {
        let after = None;
        note(db, &row, &Tested { before, after });
    }
}

fn practises(task: &TaskInput) -> bool {
    task.execution.options.practice() || task.execution.trial.is_some()
}
