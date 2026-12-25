//! Approvals that learn (v1.2.0).
//!
//! Who says yes to the same question again and again stops reading it. After
//! some approvals in a row Orchevia offers to go on by itself the next times,
//! and then asks again, so that somebody still looks now and then.
//!
//! It holds for one approval of one workflow, with the same values at the start
//! and the same rights as when the person decided. It ends early when any of
//! that is not as it was, and when a run that went on by itself went wrong, was
//! cancelled, or had its files put back.

use crate::db::{DbResult, SqliteDb};
use crate::workflow::{NodeKind, Position, Workflow};
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::{BTreeMap, BTreeSet};

/// Approvals in a row, without a note, before it is offered.
pub const ASKED: usize = 3;
/// How often it goes on by itself before it asks again.
pub const TIMES: u32 = 10;
/// The setting that holds them. Never part of a restored backup: what one
/// computer may do alone is decided there.
pub const SETTING: &str = "approvals.standing";
/// Older decisions than these say nothing about a habit.
const LOOK_BACK: usize = 20;

/// Why it asks again before the person said so.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Ended {
    /// It went on as often as agreed.
    Used,
    /// The workflow, or one that it runs, is not as it was.
    Changed,
    /// An AI, a key or an app that it uses is not as it was.
    More,
    /// A run that went on by itself failed or was cancelled, or its files were
    /// put back.
    Wrong,
    /// The person wants to be asked. Not said again: they know.
    Stopped,
}

/// What a yes stands for. Kept with the question, so that a later look at an
/// old yes needs nothing but its row.
#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Asked {
    /// The workflow as it began, with those that it can run and the values
    /// that somebody chose for this start.
    does: String,
    /// The rights of its AI steps, its apps, and the keys that it uses. Never a
    /// value of a key.
    with: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Entry {
    workflow_id: String,
    node_id: String,
    asked: Asked,
    /// The yes that it rests on. One yes is enough for one time.
    #[serde(default)]
    by: i64,
    left: u32,
    since: DateTime<Utc>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    ended: Option<Ended>,
}

/// An approval that goes on by itself for now.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Standing {
    pub node_id: String,
    /// How often it still does.
    pub left: u32,
    pub since: DateTime<Utc>,
}

/// What the person did before with the approval that waits.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Habit {
    pub node_id: String,
    /// Approved in a row, without a note, with the workflow as it is.
    pub in_a_row: usize,
    /// Whether saying yes now is enough to let it go on by itself.
    pub offered: bool,
    pub times: u32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ended: Option<Ended>,
}

/// One decision of a person.
pub(crate) struct Decision {
    pub id: i64,
    pub run_id: String,
    pub approved: bool,
    pub note: String,
    pub asked: Option<Asked>,
}

pub(crate) fn plain(workflow: &Workflow) -> serde_json::Value {
    let mut workflow = workflow.clone();
    for node in &mut workflow.nodes {
        node.position = Position::default();
        node.label = None;
    }
    let name = std::mem::take(&mut workflow.name);
    let mut value = serde_json::to_value(&workflow).unwrap_or_default();
    // A step can write the name into what it sends.
    if value.to_string().contains("workflow.name") {
        value["name"] = name.into();
    }
    value
}

pub(crate) fn digest(value: &serde_json::Value) -> String {
    let digest = Sha256::digest(value.to_string().as_bytes());
    digest.iter().map(|byte| format!("{byte:02x}")).collect()
}

/// Who gets the messages of the steps, by the `send_to` of the step.
type Receivers = BTreeMap<String, String>;

/// An approval that went on by itself, as its row keeps it.
#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Passed {
    pub standing: Standing,
    /// As hashes. A message goes to nobody else after it.
    #[serde(default)]
    receivers: Receivers,
}

/// What a yes in this run stands for. `None` when the run is not there.
pub(crate) fn asked(db: &SqliteDb, run_id: &str) -> DbResult<Option<Asked>> {
    Ok(asked_now(db, run_id)?.map(|(asked, _)| asked))
}

fn asked_now(db: &SqliteDb, run_id: &str) -> DbResult<Option<(Asked, Receivers)>> {
    let (Some(run), Some(workflow)) = (db.get_run(run_id)?, db.get_run_snapshot(run_id)?) else {
        return Ok(None);
    };
    // A run that another one started works with what that one began with.
    let kept = db.nested_definitions(&db.first_run(run_id)?)?;
    let below = crate::nested::reached(&workflow, &kept);
    let all = || std::iter::once(&workflow).chain(below.values());
    // What an event brings is different every time. What a person, a schedule
    // or the workflow above chose is not: it can say where something goes.
    let mut inputs: BTreeMap<&str, &str> = (run.inputs.iter())
        .map(|(name, value)| (name.as_str(), value.as_str()))
        .collect();
    let mut start = serde_json::Value::Null;
    let mut above = None;
    if let Some(origin) = &run.execution.nested {
        inputs.retain(|name, _| !origin.outside.contains_key(*name));
        // What comes after the answer is also up to the workflow above.
        above = asked_now(db, &origin.parent_run_id)?;
        let does = above.as_ref().map(|(above, _)| above.does.as_str());
        start = serde_json::json!([origin.node_id, does]);
    } else if let Some(event) = &run.execution.event {
        // As it was then: the watcher can look for something else by now.
        inputs.retain(|name, _| !event.brought.iter().any(|one| one == name));
        start = event.scope.as_str().into();
    } else if run.execution.started_by.is_some() {
        // Nobody was there who chose this start, so no habit covers it: every
        // run of another AI is one of its own.
        start = serde_json::json!(["another AI", run.id]);
    }
    let does = serde_json::json!([all().map(plain).collect::<Vec<_>>(), inputs, start]);
    let rights = rights(db, all())?;
    let (above, mut receivers) = above.map_or((None, Receivers::new()), |(above, receivers)| {
        (Some(above.with), receivers)
    });
    receivers.extend(
        (rights.iter())
            .filter_map(|(name, who)| Some((name.strip_prefix(TO)?.to_string(), digest(who)))),
    );
    let asked = Asked {
        does: digest(&does),
        with: digest(&serde_json::json!([rights, above])),
    };
    Ok(Some((asked, receivers)))
}

/// Who may get a message of a run.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum MayGet {
    /// Whoever the step names. The person said yes to every approval.
    Named,
    /// Only these, since an approval of this run went on by itself: the id of
    /// each service with the name of its address.
    These(Vec<(String, String)>),
    /// Somebody else would get it than at that approval.
    Changed,
}

/// Whether a message goes to those who got it when approvals of this run went
/// on by themselves. A yes of the person counts only for its own approval: it
/// can belong to another way of the run.
pub(crate) fn may_get(db: &SqliteDb, run_id: &str, to: &str) -> DbResult<MayGet> {
    let mut then: Vec<String> = (db.all_yes(run_id)?.iter())
        .filter_map(|about| serde_json::from_str::<Passed>(about).ok())
        .filter_map(|mut passed| passed.receivers.remove(to))
        .collect();
    then.dedup();
    if then.is_empty() {
        return Ok(MayGet::Named);
    }
    let now = receivers(db, to)?;
    let digest = digest(&now);
    if then.iter().any(|then| *then != digest) {
        return Ok(MayGet::Changed);
    }
    let text = |one: &serde_json::Value, name: &str| one[name].as_str().unwrap_or("").to_string();
    let all = now.as_array().into_iter().flatten();
    Ok(MayGet::These(
        all.map(|one| (text(one, "id"), text(one, "addressId")))
            .collect(),
    ))
}

/// A name for everybody that gets a message to `to` now. It changes when a
/// service or an address does.
pub(crate) fn place_of(db: &SqliteDb, to: &str) -> DbResult<String> {
    Ok(digest(&receivers(db, to)?))
}

/// Who gets the messages of a step: the service that it names, or all that are
/// switched on, also browsers. Not the name that the person gave a service, or
/// whether the last message arrived.
fn receivers(db: &SqliteDb, to: &str) -> DbResult<serde_json::Value> {
    let mut found = Vec::new();
    if to == "inbox" {
        return Ok(found.into());
    }
    for setting in [
        crate::notify::SERVICES_SETTING,
        crate::notify::BROWSERS_SETTING,
    ] {
        let Some(text) = db.get_setting(setting)? else {
            continue;
        };
        let Ok(list) = serde_json::from_str::<Vec<serde_json::Value>>(&text) else {
            found.push(text.into());
            continue;
        };
        for mut one in list {
            if one["enabled"] == false || (!to.is_empty() && one["id"] != to) {
                continue;
            }
            if let Some(fields) = one.as_object_mut() {
                fields.retain(|name, _| !matches!(name.as_str(), "name" | "lastError"));
            }
            found.push(one);
        }
    }
    Ok(found.into())
}

/// The id and the address of everybody that gets a message to `to` now.
pub(crate) fn addresses(db: &SqliteDb, to: &str) -> DbResult<Vec<(String, String)>> {
    let found = receivers(db, to)?;
    let text = |one: &serde_json::Value, name: &str| one[name].as_str().unwrap_or("").to_string();
    let all = found.as_array().into_iter().flatten();
    Ok(all
        .map(|one| (text(one, "id"), text(one, "addressId")))
        .filter(|(id, _)| !id.is_empty())
        .collect())
}

/// In front of a `send_to` in the list of [`rights`].
const TO: &str = "to ";

/// Everything beside the workflows that decides what their steps may do and as
/// whom.
pub(crate) fn rights<'a>(
    db: &SqliteDb,
    workflows: impl Iterator<Item = &'a Workflow>,
) -> DbResult<BTreeMap<String, serde_json::Value>> {
    let profiles = db.list_effective_agent_profiles()?;
    let servers = db.list_mcp_servers()?;
    let (mut found, mut keys, mut apps) = (BTreeMap::new(), BTreeSet::new(), BTreeSet::new());
    for node in workflows.flat_map(|workflow| &workflow.nodes) {
        let config = &node.config;
        let checkers = config.second_opinion.iter().flat_map(|one| &one.by);
        // The second choice of its AI can do the step in its place.
        let asked = crate::no_answer::with_seconds(&config.agent_profile_id, &profiles);
        for id in asked.into_iter().chain(checkers) {
            let profile = profiles.iter().find(|profile| profile.id == *id);
            if let Some(connection) = profile.and_then(|one| one.connection.as_ref()) {
                keys.extend(connection.key.clone());
                apps.extend(connection.apps.iter().cloned());
            }
            found.insert(format!("ai {id}"), serde_json::to_value(profile)?);
        }
        apps.extend(config.mcp_server_id.clone());
        if let Some(auth) = config.http.as_ref().and_then(|http| http.auth.as_ref()) {
            keys.insert(auth.key().trim().to_string());
        }
        if let Some(action) = &config.app_action {
            found.insert("business".into(), crate::business::rights(db));
            let key = action.known().map(|(app, _)| app);
            keys.extend(key.and_then(|app| crate::business::key_of(db, app, &action.account)));
        }
        if node.kind == NodeKind::Message && config.draft.is_some() {
            found.insert("mailboxes".into(), crate::outlook::rights(db));
        } else if node.kind == NodeKind::Message {
            let to = config.send_to.as_deref().unwrap_or("").trim();
            found.insert(format!("{TO}{to}"), receivers(db, to)?);
        }
    }
    for id in apps {
        let server = servers.iter().find(|server| server.id == id);
        keys.extend(server.iter().flat_map(|one| one.keys.values().cloned()));
        found.insert(format!("app {id}"), serde_json::to_value(server)?);
    }
    // A list that cannot be read is another one than before.
    let mut known = crate::keys::list(db).unwrap_or_default();
    known.retain(|key| keys.contains(&key.name));
    found.insert("keys".into(), serde_json::to_value(known)?);
    Ok(found)
}

fn read(value: Option<&str>) -> Vec<Entry> {
    value
        .and_then(|value| serde_json::from_str(value).ok())
        .unwrap_or_default()
}

/// Change the list, without another program in between.
fn change<R>(db: &SqliteDb, by: impl FnOnce(&mut Vec<Entry>) -> R) -> DbResult<R> {
    db.change_setting(SETTING, |value| {
        let mut list = read(value);
        let result = by(&mut list);
        (serde_json::to_string(&list).unwrap_or_default(), result)
    })
}

/// How often the person approved in a row, newest first, when the yes stood for
/// the same.
fn in_a_row(db: &SqliteDb, workflow_id: &str, node_id: &str, asked: &Asked) -> DbResult<usize> {
    let decisions = db.approval_decisions(workflow_id, node_id, LOOK_BACK)?;
    let same = |one: &&Decision| {
        one.approved && one.note.trim().is_empty() && one.asked.as_ref() == Some(asked)
    };
    Ok(decisions.iter().take_while(same).count())
}

/// The mark that a question and its answer have.
pub(crate) fn asked_in(metadata: &str) -> Option<Asked> {
    let about: serde_json::Value = serde_json::from_str(metadata).ok()?;
    serde_json::from_value(about.get("asked")?.clone()).ok()
}

/// Whether an approval went on by itself. Nobody looked, so a run that goes on
/// after a failure asks. An exact approval can have the same name further
/// inside: a pull request is "standing: open" there.
pub(crate) fn by_itself(row: &crate::db::StoredNodeResult) -> bool {
    serde_json::from_str::<serde_json::Value>(&row.structured_json)
        .is_ok_and(|about| about["standing"].is_object())
}

/// What to offer with the approval that a run waits for. `None` when it waits
/// for none, or only practises.
pub fn habit(db: &SqliteDb, run_id: &str) -> DbResult<Option<Habit>> {
    let Some(run) = db.get_run(run_id)? else {
        return Ok(None);
    };
    let waits = db.list_node_results(run_id)?.pop();
    let Some(row) = waits.filter(|row| row.status == "paused") else {
        return Ok(None);
    };
    if run.execution.options.practice() {
        return Ok(None);
    }
    let in_a_row = match asked_in(&row.structured_json) {
        Some(asked) => in_a_row(db, &run.workflow_id, &row.node_id, &asked)?,
        None => 0,
    };
    let ended = read(db.get_setting(SETTING)?.as_deref())
        .into_iter()
        .find(|one| one.workflow_id == run.workflow_id && one.node_id == row.node_id)
        .and_then(|one| one.ended)
        .filter(|ended| *ended != Ended::Stopped);
    Ok(Some(Habit {
        node_id: row.node_id,
        in_a_row,
        offered: in_a_row + 1 >= ASKED,
        times: TIMES,
        ended,
    }))
}

/// The person approved in this run and lets the same approval go on by itself
/// the next times.
pub fn let_pass(db: &SqliteDb, run_id: &str, node_id: &str) -> Result<Standing, String> {
    const NOT_YET: &str = "Approve it a few times in a row first.";
    let failed = |e: crate::db::DbError| e.to_string();
    let run = db.get_run(run_id).map_err(failed)?.ok_or(NOT_YET)?;
    let newest = db
        .approval_decisions(&run.workflow_id, node_id, 1)
        .map_err(failed)?;
    // Only what the person has just decided, in this run.
    let newest = newest.into_iter().next().filter(|one| one.run_id == run_id);
    let newest = newest.ok_or(NOT_YET)?;
    let asked = newest.asked.ok_or(NOT_YET)?;
    if in_a_row(db, &run.workflow_id, node_id, &asked).map_err(failed)? < ASKED {
        return Err(NOT_YET.into());
    }
    let used = read(db.get_setting(SETTING).map_err(failed)?.as_deref());
    if used.iter().any(|one| {
        one.workflow_id == run.workflow_id && one.node_id == node_id && one.by == newest.id
    }) {
        return Err("This yes was used already. Approve it once more first.".into());
    }
    let entry = Entry {
        workflow_id: run.workflow_id.clone(),
        node_id: node_id.to_string(),
        asked,
        by: newest.id,
        left: TIMES,
        since: Utc::now(),
        ended: None,
    };
    let standing = Standing {
        node_id: entry.node_id.clone(),
        left: entry.left,
        since: entry.since,
    };
    let known: BTreeSet<String> = (db.list_workflows().map_err(failed)?)
        .into_iter()
        .map(|workflow| workflow.id)
        .collect();
    change(db, |list| {
        // What belonged to deleted workflows goes with them.
        list.retain(|one| {
            known.contains(&one.workflow_id)
                && !(one.workflow_id == entry.workflow_id && one.node_id == entry.node_id)
        });
        list.push(entry);
    })
    .map_err(failed)?;
    Ok(standing)
}

/// Whether a run that went on by itself went wrong since then.
fn went_wrong(db: &SqliteDb, entry: &Entry) -> DbResult<bool> {
    let since = serde_json::to_value(entry.since).unwrap_or_default();
    let since = since.as_str().unwrap_or("");
    let runs = db.runs_that_passed(&entry.workflow_id, &entry.node_id, since)?;
    Ok(runs.iter().any(|(id, status)| {
        status == "failed"
            || status == "cancelled"
            || !crate::undo::undone_steps(db, id).is_ok_and(|steps| steps.is_empty())
    }))
}

/// Before runs leave the history: what went wrong in them still counts.
pub(crate) fn remember(db: &SqliteDb) -> DbResult<()> {
    let mut wrong = Vec::new();
    for entry in read(db.get_setting(SETTING)?.as_deref()) {
        if entry.ended.is_none() && went_wrong(db, &entry)? {
            wrong.push((entry.workflow_id, entry.node_id, entry.since));
        }
    }
    if wrong.is_empty() {
        return Ok(());
    }
    change(db, |list| {
        for one in list.iter_mut().filter(|one| one.ended.is_none()) {
            let id = (one.workflow_id.clone(), one.node_id.clone(), one.since);
            if wrong.contains(&id) {
                one.ended = Some(Ended::Wrong);
            }
        }
    })
}

/// Whether a run may go on without asking, which uses one of the times. Any
/// doubt means that the person is asked. Also gives what a yes stands for now.
pub(crate) fn pass(
    db: &SqliteDb,
    run_id: &str,
    node_id: &str,
) -> DbResult<(Option<Passed>, Option<Asked>)> {
    let (Some(run), Some((now, receivers))) = (db.get_run(run_id)?, asked_now(db, run_id)?) else {
        return Ok((None, None));
    };
    let mine = |one: &Entry| one.workflow_id == run.workflow_id && one.node_id == node_id;
    let Some(entry) = read(db.get_setting(SETTING)?.as_deref())
        .into_iter()
        .find(|one| mine(one) && one.ended.is_none())
    else {
        return Ok((None, Some(now)));
    };
    let ended = if now.does != entry.asked.does {
        Some(Ended::Changed)
    } else if now.with != entry.asked.with {
        Some(Ended::More)
    } else if went_wrong(db, &entry)? {
        Some(Ended::Wrong)
    } else {
        None
    };
    let standing = change(db, |list| {
        // Another run can have used the last time since.
        let one = list
            .iter_mut()
            .find(|one| mine(one) && one.ended.is_none() && one.since == entry.since)?;
        if ended.is_some() || one.left == 0 {
            one.ended = ended.or(Some(Ended::Used));
            return None;
        }
        one.left -= 1;
        let standing = Standing {
            node_id: one.node_id.clone(),
            left: one.left,
            since: one.since,
        };
        if one.left == 0 {
            one.ended = Some(Ended::Used);
        }
        Some(standing)
    })?;
    let passed = standing.map(|standing| Passed {
        standing,
        receivers,
    });
    Ok((passed, Some(now)))
}

/// Ask from now on, as before. The yes that it rested on is used up.
pub fn ask_again(db: &SqliteDb, workflow_id: &str, node_id: &str) -> DbResult<()> {
    change(db, |list| {
        for one in list {
            if one.workflow_id == workflow_id && one.node_id == node_id {
                one.ended = Some(Ended::Stopped);
            }
        }
    })
}

/// The approvals of a workflow that go on by themselves for now.
pub fn standing(db: &SqliteDb, workflow_id: &str) -> DbResult<Vec<Standing>> {
    Ok(read(db.get_setting(SETTING)?.as_deref())
        .into_iter()
        .filter(|one| one.workflow_id == workflow_id && one.ended.is_none())
        .map(|one| Standing {
            node_id: one.node_id,
            left: one.left,
            since: one.since,
        })
        .collect())
}
