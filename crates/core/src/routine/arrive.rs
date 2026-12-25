//! Adds the workflow of a file to those of this computer.
//!
//! It arrives with nothing on: no AI, app, service or key is chosen, no
//! approval goes on by itself, nothing repeats and nothing runs. What the file
//! says about itself, such as “this step only reads”, does not count here.

use super::{pack, proof, Opened};
use crate::db::{SqliteDb, StoredWorkflow};
use crate::engine::Engine;
use crate::examples;
use crate::reach;
use crate::workflow::{NodeKind, Workflow};

/// The workflow without what a file cannot decide for this computer, and what
/// that was.
pub(crate) fn tamed(mut workflow: Workflow) -> (Workflow, Vec<String>) {
    let mut notes = Vec::new();
    if let Some(defaults) = &mut workflow.defaults {
        // Another workflow here can have a memory with the same name.
        if defaults.memory.take().is_some() {
            notes.push("It starts without a memory.".to_string());
        }
    }
    // It can be stricter than the person here, never less strict.
    crate::private_mode::keep_choice(&mut workflow, None);
    for node in &mut workflow.nodes {
        let name = reach::step_name(node);
        if node.config.only_reads == Some(true) && !reach::seen_to_read(node) {
            notes.push(format!(
                "The author says that the step “{name}” only reads. Orchevia cannot see that, so a rehearsal here only shows it."
            ));
        }
        node.config.only_reads = None;
        if node.config.stays_local.take() == Some(true) {
            notes.push(format!(
                "The author says that the step “{name}” stays on this computer. Orchevia cannot see that, so it counts as one that leaves it."
            ));
        }
        if node.config.publishes == Some(false) {
            node.config.publishes = None;
        }
        let config = &mut node.config;
        if config.second_opinion.take().is_some() {
            notes.push(format!(
                "The author lets another AI check the answer of the step “{name}”. Choose one of yours in the step for that."
            ));
        }
        // The person chooses the connection, also when a name is the same here.
        if let Some(action) = &mut config.app_action {
            action.account.clear();
        }
        if node.kind == NodeKind::Agent {
            config.agent_profile_id = None;
            let role = config
                .agent_role
                .take()
                .filter(|role| !role.trim().is_empty());
            config.agent_role = Some(role.unwrap_or_else(|| "generalPurpose".into()));
        }
    }
    (workflow, notes)
}

/// Whether something of this computer has this id. Then the file would choose
/// it without a question.
fn known_here(db: &SqliteDb, workflow: &Workflow) -> Vec<String> {
    let mut found = Vec::new();
    for node in &workflow.nodes {
        let config = &node.config;
        if let Some(id) = &config.mcp_server_id {
            if db.get_mcp_server(id).ok().flatten().is_some() {
                found.push(id.clone());
            }
        }
        if let Some(id) = config.send_to.as_deref().map(str::trim) {
            if !matches!(id, "" | "inbox") && crate::notify::has_service(db, id) {
                found.push(id.into());
            }
        }
        if let Some(draft) = &config.draft {
            if crate::outlook::account_name(db, draft.account.trim()).is_some() {
                found.push(draft.account.trim().into());
            }
        }
        if let Some(website) = &config.website {
            if db
                .website_export(&website.export_id)
                .ok()
                .flatten()
                .is_some()
            {
                found.push(website.export_id.clone());
            }
        }
    }
    found
}

/// The name of a key that is not here. A key has a short name of plain letters.
fn key_to_choose(name: &str) -> String {
    let start: String = name.chars().take(29).collect();
    format!("{start}-not-chosen")
}

/// Names that belong to nothing here, so that the person chooses.
fn unconnected(db: &SqliteDb, workflow: &mut Workflow) {
    let keys = crate::keys::list(db).unwrap_or_default();
    let known = known_here(db, workflow);
    let change = |id: &mut String| {
        if known.iter().any(|one| one == id.trim()) {
            *id = format!("{} (not chosen yet)", id.trim());
        }
    };
    for node in &mut workflow.nodes {
        let config = &mut node.config;
        config.mcp_server_id.as_mut().map(change);
        config.send_to.as_mut().map(change);
        if let Some(draft) = &mut config.draft {
            change(&mut draft.account);
        }
        if let Some(website) = &mut config.website {
            change(&mut website.export_id);
        }
        let auth = config.http.as_mut().and_then(|http| http.auth.as_mut());
        if let Some(key) = auth.map(|auth| auth.key_mut()) {
            if keys.iter().any(|known| known.name == key.trim()) {
                *key = key_to_choose(key.trim());
            }
        }
    }
}

/// Add the workflow of a file, with its examples. Nothing of it runs.
pub async fn add(engine: &Engine, file: &str) -> Result<StoredWorkflow, String> {
    let opened: Opened = super::open(file)?;
    let db = engine.db();
    let mut workflow = opened.workflow;
    workflow.id = format!("wf-{}", uuid::Uuid::new_v4().simple());
    workflow.name = workflow.name.trim().to_string();
    unconnected(db, &mut workflow);
    let say = |error: crate::db::DbError| error.to_string();
    let stored = db.upsert_workflow(&workflow).map_err(say)?;
    let done = async {
        db.keep_routine_file(&workflow.id, file).map_err(say)?;
        for sample in &opened.routine.examples {
            let id = format!("example-{}", uuid::Uuid::new_v4().simple());
            let Some(example) = proof::example(sample, &id, &workflow.id) else {
                continue;
            };
            db.save_example(example).map_err(say)?;
            fit_example(engine, &workflow, &id).await?;
        }
        Ok::<(), String>(())
    }
    .await;
    if let Err(problem) = done {
        // A part of it would look like the whole.
        db.delete_workflow(&workflow.id).map_err(say)?;
        return Err(problem);
    }
    Ok(stored)
}

/// Make an example of a file one of this computer: its answers belong to the
/// questions that the steps ask here, and places have their names of here. A
/// result that is not the one of the author stays the one of the author.
pub(crate) async fn fit_example(
    engine: &Engine,
    workflow: &Workflow,
    id: &str,
) -> Result<(), String> {
    let say = |error: crate::db::DbError| error.to_string();
    let db = engine.db();
    let Some(mut example) = db.example(id).map_err(say)? else {
        return Ok(());
    };
    // What cannot even start keeps what the file says.
    let Ok(gone) = engine.go_free(workflow, &example, true).await else {
        return Ok(());
    };
    let here = proof::Places::here(gone.folder.as_deref());
    // A service or an app that is not chosen yet has another name here.
    let expected = pack::neutral_outcome(workflow, &here, &example.expected);
    let mut now = pack::neutral_outcome(workflow, &here, &gone.outcome);
    now.untested = gone.outcome.untested.clone();
    let changes = examples::changes(&expected, &now);
    if examples::verdict(&now, &changes, &gone.broken) == examples::Verdict::Same {
        example.expected = gone.outcome;
    }
    example.answers = gone.answers;
    db.save_example(example).map_err(say)?;
    Ok(())
}
