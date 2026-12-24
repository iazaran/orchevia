//! Workflows that other AIs may start (v1.2.0): Claude Desktop, Codex, Cursor
//! and others, through `orchevia mcp` (`terminal/for_ais.rs`).
//!
//! The person switches each workflow on, on this computer. Nothing else does:
//! the switch is not part of a workflow, so it never comes with a file, a
//! template or a backup. It goes off by itself when the workflow can send or
//! change something new, and when nothing of it may leave this computer.
//!
//! Each start is written down before it happens, with everything that limits
//! it checked in one transaction: the switch, how many there were today, how
//! many are at work, and whether the same start is at work already. The run is
//! made in one transaction with its start ([`bind`]), so no other way leads
//! around the switch, and no start is ever without the run that it has.

pub mod mark;
pub mod names;

use crate::db::{DbError, DbResult, SqliteDb, StoredWorkflow};
use crate::outside::Origins;
use crate::private_mode::{self, Privacy};
use crate::reach::{self, Group, Names, Reach, Wrong};
use crate::workflow::Workflow;
use chrono::{DateTime, Local, NaiveTime, TimeZone, Utc};
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::{BTreeMap, HashMap};

/// Neither comes back with a backup: what another AI may do is decided on
/// each computer.
pub(crate) const TABLES: &str = "CREATE TABLE IF NOT EXISTS other_ai_tools (
   workflow_id TEXT PRIMARY KEY REFERENCES workflows(id) ON DELETE CASCADE,
   tool TEXT NOT NULL UNIQUE,
   named_for TEXT NOT NULL,
   reach TEXT NOT NULL,
   since TEXT NOT NULL
 );
 CREATE TABLE IF NOT EXISTS other_ai_starts (
   id TEXT PRIMARY KEY,
   workflow_id TEXT NOT NULL,
   app TEXT NOT NULL,
   inputs TEXT NOT NULL,
   run_id TEXT NOT NULL DEFAULT '',
   at INTEGER NOT NULL,
   heard INTEGER NOT NULL DEFAULT 0
 );
 CREATE INDEX IF NOT EXISTS other_ai_starts_run ON other_ai_starts(run_id);";

/// How many runs all other AIs together may start in a day.
const PER_DAY_SETTING: &str = "otherAis.perDay";
pub const PER_DAY: u32 = 20;
pub const MOST_PER_DAY: u32 = 500;
/// How many of those runs work at the same time.
pub const AT_ONCE: u32 = 2;
/// Runs inside each other, with the first one.
pub const LEVELS: usize = 3;
/// A start that has no run after this time never gets one.
const STARTS_WITHIN_MS: i64 = 120_000;
/// How long the same start gives the run that ended before its app heard so.
const UNHEARD: chrono::TimeDelta = chrono::TimeDelta::minutes(10);
/// How long a start is remembered.
const KEPT_MS: i64 = 90 * 24 * 3_600_000;
/// The kind of its messages in the Inbox.
pub const KIND: &str = "other-ais";

/// Another AI started the run. Mirrors `StartedByAi` in
/// `src/lib/other-ais.ts`.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StartedBy {
    /// What it calls itself. Nobody checks that.
    pub app: String,
    /// The row that allowed the start.
    pub start: String,
    /// The inputs that it filled in. The person did not choose these.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub given: Vec<String>,
    /// The runs that it works for itself.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub inside: Vec<String>,
}

/// One workflow in Settings. Mirrors `AiTool` in `src/lib/other-ais.ts`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Tool {
    pub workflow_id: String,
    pub on: bool,
    /// What other AIs call it, while it is on.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub tool: Option<String>,
    pub reach: Reach,
    /// Why it cannot be switched on.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub why_not: Option<String>,
    /// Personal data is hidden in what the other AI gets.
    pub hides: bool,
}

/// Mirrors `OtherAis` in `src/lib/other-ais.ts`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Overview {
    pub tools: Vec<Tool>,
    pub per_day: u32,
    /// How many starts there were today.
    pub today: u32,
    pub program: Program,
}

/// What another app has to start. Mirrors `AiProgram` in `src/lib/other-ais.ts`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Program {
    /// Without a path that is text there is nothing to copy.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub path: Option<String>,
    pub system: &'static str,
    /// Why the path will be another one soon.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub moves: Option<String>,
}

impl Program {
    fn here() -> Self {
        Self {
            path: crate::login_start::program_path(),
            system: crate::desktop::platform(),
            moves: crate::login_start::stays_here().err(),
        }
    }
}

/// A workflow that is switched on, for the list of an AI.
#[derive(Debug, Clone)]
pub(crate) struct Open {
    pub tool: String,
    pub workflow: StoredWorkflow,
}

/// What a workflow uses that is saved here. `exact` is for a comparison.
fn names_for(db: &SqliteDb, workflow: &Workflow, exact: bool) -> DbResult<Names> {
    let named = |id: String, name: String| match exact {
        true => (id.clone(), id),
        false => (id, name),
    };
    let below = crate::nested::below(db, workflow);
    let services = std::iter::once(workflow)
        .chain(below.values())
        .flat_map(|one| &one.nodes)
        .filter_map(|node| Some(node.config.send_to.as_deref()?.trim().to_string()))
        .filter_map(|id| {
            let name = crate::notify::service_name(db, &id)?;
            Some(named(id, name))
        })
        .collect();
    let apps = db.list_mcp_servers()?.into_iter();
    Ok(Names {
        apps: apps.map(|app| named(app.id, app.name)).collect(),
        services,
        ais: db.list_effective_agent_profiles()?,
        below,
        exact,
    })
}

/// What a workflow can touch, with those that it runs and by the names that
/// the person knows.
pub fn reach_of(db: &SqliteDb, workflow: &Workflow) -> DbResult<Reach> {
    Ok(reach::of(workflow, &names_for(db, workflow, false)?))
}

/// What it can send and change, to compare with a later version.
fn deeds(db: &SqliteDb, workflow: &Workflow) -> DbResult<Reach> {
    let mut found = reach::of(workflow, &names_for(db, workflow, true)?);
    found.touches.retain(|touch| can_do(touch.group));
    found.keys.clear();
    Ok(found)
}

fn can_do(group: Group) -> bool {
    matches!(group, Group::Sends | Group::Changes)
}

/// What a workflow and all that it runs let out. The result of the first can
/// hold what the others found.
pub(crate) fn privacy(db: &SqliteDb, workflow: &Workflow) -> Privacy {
    let below = crate::nested::below(db, workflow);
    below
        .values()
        .fold(private_mode::of(db, workflow), |all, one| {
            all.and(private_mode::of(db, one))
        })
}

/// Why no other AI can start this workflow. `None` when one could.
fn why_not(db: &SqliteDb, workflow: &Workflow) -> Option<String> {
    if privacy(db, workflow).is_local() {
        return Some("Nothing of this workflow may leave this computer, and its result would go to the other AI. Change that in the settings of the workflow first.".into());
    }
    let given = workflow.inputs.iter().map(|input| input.name.clone());
    let origins = Origins::of_ai(workflow, &given.collect::<Vec<_>>());
    let step = (workflow.nodes.iter()).find(|node| origins.check_script(node).is_err())?;
    Some(format!(
        "The step “{}” puts an answer from the start into a script, where it could run as a command. Another AI could write anything there. Put the answer after the script, as an argument of its own.",
        reach::step_name(step)
    ))
}

fn digest(value: &serde_json::Value) -> String {
    let digest = Sha256::digest(value.to_string().as_bytes());
    digest.iter().map(|byte| format!("{byte:02x}")).collect()
}

fn text(error: impl std::fmt::Display) -> String {
    error.to_string()
}

/// The start of today on this computer.
fn midnight(now: DateTime<Utc>) -> i64 {
    let today = now.with_timezone(&Local).date_naive();
    let start = Local.from_local_datetime(&today.and_time(NaiveTime::MIN));
    // Some places skip midnight when they change the clock.
    let start = start.earliest().map(|start| start.timestamp_millis());
    start.unwrap_or_else(|| now.timestamp_millis() - 24 * 3_600_000)
}

fn today(conn: &Connection, now: DateTime<Utc>) -> rusqlite::Result<u32> {
    // A start whose process ended before its run began is none.
    conn.query_row(
        "SELECT count(*) FROM other_ai_starts WHERE at >= ?1 AND (run_id <> '' OR at > ?2)",
        [midnight(now), now.timestamp_millis() - STARTS_WITHIN_MS],
        |row| row.get(0),
    )
}

pub fn per_day(db: &SqliteDb) -> u32 {
    let saved = db.get_setting(PER_DAY_SETTING).ok().flatten();
    saved
        .and_then(|value| value.parse().ok())
        .filter(|times| (1..=MOST_PER_DAY).contains(times))
        .unwrap_or(PER_DAY)
}

pub fn set_per_day(db: &SqliteDb, times: u32) -> Result<Overview, String> {
    if !(1..=MOST_PER_DAY).contains(&times) {
        return Err(format!("Enter a number from 1 to {MOST_PER_DAY}."));
    }
    db.set_setting(PER_DAY_SETTING, &times.to_string())
        .map_err(text)?;
    overview(db)
}

fn switched_on(db: &SqliteDb) -> DbResult<BTreeMap<String, (String, String, String)>> {
    let conn = db.connection()?;
    let mut rows =
        conn.prepare("SELECT workflow_id, tool, named_for, reach FROM other_ai_tools")?;
    let rows = rows.query_map([], |row| {
        Ok((row.get(0)?, (row.get(1)?, row.get(2)?, row.get(3)?)))
    })?;
    Ok(rows.collect::<rusqlite::Result<_>>()?)
}

/// Every saved workflow, and which of them other AIs can start.
pub fn overview(db: &SqliteDb) -> Result<Overview, String> {
    settle(db).map_err(text)?;
    let on = switched_on(db).map_err(text)?;
    let mut tools = Vec::new();
    for stored in db.list_workflows().map_err(text)? {
        let workflow = &stored.definition;
        let tool = on.get(&stored.id).map(|(tool, _, _)| tool.clone());
        tools.push(Tool {
            on: tool.is_some(),
            tool,
            reach: reach_of(db, workflow).map_err(text)?,
            why_not: why_not(db, workflow),
            hides: privacy(db, workflow).hides(),
            workflow_id: stored.id,
        });
    }
    let conn = db.connection().map_err(text)?;
    let today = today(&conn, Utc::now()).map_err(text)?;
    drop(conn);
    Ok(Overview {
        tools,
        per_day: per_day(db),
        today,
        program: Program::here(),
    })
}

/// Let other AIs start a workflow, or no longer. What it can send and change
/// now is what the person agrees to.
pub fn switch(db: &SqliteDb, workflow_id: &str, on: bool) -> Result<Overview, String> {
    if !on {
        switch_off(db, workflow_id).map_err(text)?;
        return overview(db);
    }
    let all = db.list_workflows().map_err(text)?;
    let stored = all.into_iter().find(|one| one.id == workflow_id);
    let workflow = stored
        .ok_or("This workflow is no longer in Orchevia.")?
        .definition;
    if let Some(problem) = why_not(db, &workflow) {
        return Err(problem);
    }
    let deeds = serde_json::to_string(&deeds(db, &workflow).map_err(text)?).map_err(text)?;
    let name = shown_name(db, &workflow);
    let mut conn = db.connection().map_err(text)?;
    let tx = conn.transaction().map_err(text)?;
    let tool = free_name(&tx, &workflow, &name).map_err(text)?;
    tx.execute(
        "INSERT INTO other_ai_tools (workflow_id, tool, named_for, reach, since)
         VALUES (?1, ?2, ?3, ?4, ?5)
         ON CONFLICT(workflow_id) DO UPDATE SET reach = excluded.reach",
        params![
            workflow_id,
            tool,
            workflow.name,
            deeds,
            Utc::now().to_rfc3339()
        ],
    )
    .map_err(text)?;
    tx.commit().map_err(text)?;
    drop(conn);
    overview(db)
}

/// The name of a workflow as another AI may read it.
fn shown_name(db: &SqliteDb, workflow: &Workflow) -> String {
    let privacy = privacy(db, workflow);
    if !privacy.hides() {
        return workflow.name.clone();
    }
    let veil = private_mode::Veil::alone(db, &privacy);
    veil.finish(&workflow.name).unwrap_or_default()
}

fn free_name(conn: &Connection, workflow: &Workflow, name: &str) -> rusqlite::Result<String> {
    let mut others = conn.prepare("SELECT tool FROM other_ai_tools WHERE workflow_id <> ?1")?;
    let others = others.query_map([&workflow.id], |row| row.get::<_, String>(0))?;
    let others = others.collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(names::tool_name(name, &workflow.id, &|name| {
        others.iter().any(|other| other == name)
    }))
}

/// Whether it was on.
fn switch_off(db: &SqliteDb, workflow_id: &str) -> DbResult<bool> {
    let conn = db.connection()?;
    let gone = conn.execute(
        "DELETE FROM other_ai_tools WHERE workflow_id = ?1",
        [workflow_id],
    )?;
    Ok(gone > 0)
}

/// Compare every workflow that is on with what the person agreed to, and
/// switch off what does more by now. The Inbox says why.
pub fn settle(db: &SqliteDb) -> DbResult<()> {
    for (id, (_, named_for, agreed)) in switched_on(db)? {
        let Some(stored) = db.get_workflow(&id)? else {
            continue;
        };
        let workflow = stored.definition;
        if let Some(reason) = grown(db, &workflow, &agreed)? {
            // Only one of several processes tells it.
            if switch_off(db, &id)? {
                db.push_notification(
                    KIND,
                    &format!("Other AIs can no longer start “{}”", workflow.name),
                    &reason,
                    None,
                )?;
            }
            continue;
        }
        if workflow.name != named_for {
            let name = shown_name(db, &workflow);
            let mut conn = db.connection()?;
            let tx = conn.transaction()?;
            let tool = free_name(&tx, &workflow, &name)?;
            tx.execute(
                "UPDATE other_ai_tools SET tool = ?1, named_for = ?2 WHERE workflow_id = ?3",
                [&tool, &workflow.name, &id],
            )?;
            tx.commit()?;
        }
    }
    Ok(())
}

/// Why the person has to agree again.
fn grown(db: &SqliteDb, workflow: &Workflow, agreed: &str) -> DbResult<Option<String>> {
    const AGAIN: &str = "To allow it again, open Settings, Apps, and switch it on there.";
    if let Some(reason) = why_not(db, workflow) {
        return Ok(Some(format!("{reason} {AGAIN}")));
    }
    // A row that cannot be read allowed nothing.
    let agreed: Reach = serde_json::from_str(agreed).unwrap_or_default();
    let now = deeds(db, workflow)?;
    let names = names_for(db, workflow, false)?;
    let known = |place: &str| {
        let name = names.apps.get(place).or_else(|| names.services.get(place));
        name.map_or_else(|| reach::readable(workflow, place), Clone::clone)
    };
    let mut more = Vec::new();
    for one in reach::differences(&now, &agreed) {
        let deed = format!("{} {}", one.what, known(&one.place));
        let deed = deed.trim();
        match one.wrong {
            Wrong::NotSaid => more.push(deed.to_string()),
            Wrong::NoQuestion => more.push(format!("{deed}, without your yes before it")),
            Wrong::OnlySaid => {}
        }
    }
    if more.is_empty() {
        return Ok(None);
    }
    Ok(Some(format!(
        "The workflow changed. New since you allowed it: {}. {AGAIN}",
        more.join("; ")
    )))
}

/// The workflows that are on, by the name of their tool.
pub(crate) fn open(db: &SqliteDb) -> DbResult<Vec<Open>> {
    settle(db)?;
    let mut found = Vec::new();
    for (id, (tool, _, _)) in switched_on(db)? {
        if let Some(workflow) = db.get_workflow(&id)? {
            found.push(Open { tool, workflow });
        }
    }
    found.sort_by(|a, b| a.tool.cmp(&b.tool));
    Ok(found)
}

/// What came of asking for a start.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum Claim {
    New(StartedBy),
    /// The same start is at work already, or it ended and nobody told the app:
    /// the id of its row.
    Same(String),
}

/// What another AI asks for.
pub(crate) struct Wish<'a> {
    pub workflow: &'a Workflow,
    /// With the defaults, as a run gets them.
    pub inputs: &'a HashMap<String, String>,
    pub given: Vec<String>,
    pub app: &'a str,
    /// The runs that it works for itself.
    pub inside: Vec<String>,
}

/// Ask for one start. The error is for the other AI.
pub(crate) fn claim(db: &SqliteDb, wish: Wish<'_>) -> Result<Claim, String> {
    let id = wish.workflow.id.as_str();
    let above = mark::look_up(db, &wish.inside)?;
    let runs = crate::nested::below(db, wish.workflow);
    if above.workflows.contains(id) || runs.keys().any(|id| above.workflows.contains(id)) {
        return Err(format!(
            "“{}” is at work above you: you work for a run of it, or of a workflow that it would run. It cannot run inside itself. Nothing was started.",
            wish.workflow.name
        ));
    }
    if above.levels >= LEVELS {
        return Err(format!(
            "You work inside {} runs that started each other. More than {LEVELS} are not allowed. Nothing was started.",
            above.levels
        ));
    }
    let most = per_day(db);
    let inputs: BTreeMap<_, _> = wish.inputs.iter().collect();
    let inputs = digest(&serde_json::json!(inputs));
    let now = Utc::now();
    let at = now.timestamp_millis();
    let mut conn = db.connection().map_err(text)?;
    let tx = conn.transaction().map_err(text)?;
    if !is_on(&tx, id).map_err(text)? {
        return Err(NOT_ON.into());
    }
    tx.execute(
        "DELETE FROM other_ai_starts WHERE at < ?1 OR (run_id = '' AND at < ?2)",
        [at - KEPT_MS, at - STARTS_WITHIN_MS],
    )
    .map_err(text)?;
    let same: Option<String> = tx
        .query_row(
            "SELECT s.id FROM other_ai_starts s LEFT JOIN runs r ON r.id = s.run_id
             WHERE s.workflow_id = ?1 AND s.app = ?2 AND s.inputs = ?3
               AND (s.run_id = '' OR r.status IN ('pending', 'running', 'paused')
                 OR (s.heard = 0 AND r.finished_at > ?4))
             ORDER BY s.at DESC LIMIT 1",
            [id, wish.app, &inputs, &(now - UNHEARD).to_rfc3339()],
            |row| row.get(0),
        )
        .optional()
        .map_err(text)?;
    if let Some(same) = same {
        return Ok(Claim::Same(same));
    }
    // A run that waits for the person does nothing meanwhile.
    let at_work: u32 = tx
        .query_row(
            "SELECT count(*) FROM other_ai_starts s LEFT JOIN runs r ON r.id = s.run_id
             WHERE s.run_id = '' OR r.status IN ('pending', 'running')",
            [],
            |row| row.get(0),
        )
        .map_err(text)?;
    if at_work >= AT_ONCE {
        return Err(format!(
            "Orchevia works on {AT_ONCE} runs for other AIs already. Nothing was started. Try again when one of them has ended."
        ));
    }
    if today(&tx, now).map_err(text)? >= most {
        return Err(format!(
            "Other AIs started {most} runs today, and the person allows no more in a day. Nothing was started. The person can change this in Orchevia, in Settings, Apps."
        ));
    }
    let start = uuid::Uuid::new_v4().simple().to_string();
    tx.execute(
        "INSERT INTO other_ai_starts (id, workflow_id, app, inputs, at) VALUES (?1, ?2, ?3, ?4, ?5)",
        params![start, id, wish.app, inputs, at],
    )
    .map_err(text)?;
    tx.commit().map_err(text)?;
    Ok(Claim::New(StartedBy {
        app: wish.app.into(),
        start,
        given: wish.given,
        inside: wish.inside,
    }))
}

const NOT_ON: &str = "The person has not switched this workflow on for other AIs, or no longer. Nothing was started. They can change that in Orchevia, in Settings, Apps.";

fn is_on(conn: &Connection, workflow_id: &str) -> rusqlite::Result<bool> {
    conn.query_row(
        "SELECT EXISTS (SELECT 1 FROM other_ai_tools WHERE workflow_id = ?1)",
        [workflow_id],
        |row| row.get(0),
    )
}

/// Take a start back that did not lead to a run.
pub(crate) fn take_back(db: &SqliteDb, start: &str) {
    let gone = db.connection().and_then(|conn| {
        let sql = "DELETE FROM other_ai_starts WHERE id = ?1
           AND NOT EXISTS (SELECT 1 FROM runs WHERE runs.id = other_ai_starts.run_id)";
        Ok(conn.execute(sql, [start])?)
    });
    if let Err(e) = gone {
        eprintln!("[other AIs] {e}");
    }
}

/// The last look, in the transaction that makes the run: the workflow is on,
/// and this start is the one that was allowed, once and a moment ago.
pub(crate) fn bind(
    conn: &Connection,
    workflow_id: &str,
    run_id: &str,
    by: &StartedBy,
) -> DbResult<()> {
    let since = Utc::now().timestamp_millis() - STARTS_WITHIN_MS;
    let bound = conn.execute(
        "UPDATE other_ai_starts SET run_id = ?1
         WHERE id = ?2 AND workflow_id = ?3 AND run_id = '' AND at > ?4
           AND EXISTS (SELECT 1 FROM other_ai_tools WHERE workflow_id = ?3)",
        params![run_id, by.start, workflow_id, since],
    )?;
    if bound > 0 {
        return Ok(());
    }
    let why = match is_on(conn, workflow_id)? {
        true => TOO_LATE,
        false => NOT_ON,
    };
    Err(DbError::Refused(why.into()))
}

const TOO_LATE: &str =
    "This start took too long, so it no longer counts. The workflow can be started again.";

/// Whether a run may work now. One that another AI started gives its place to
/// others while it waits for the person, so it takes one again before it goes
/// on. The runs that its steps started work in its place.
pub(crate) fn may_work(db: &SqliteDb, run_id: &str) -> DbResult<bool> {
    let mut conn = db.connection()?;
    let first: Option<(String, String)> = conn
        .query_row(
            "WITH RECURSIVE above(id, parent) AS (
               SELECT id, parent_run_id FROM runs WHERE id = ?1
               UNION SELECT r.id, r.parent_run_id FROM runs r JOIN above a ON r.id = a.parent)
             SELECT s.id, s.run_id FROM other_ai_starts s JOIN above a ON a.id = s.run_id LIMIT 1",
            [run_id],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .optional()?;
    let Some((start, first)) = first else {
        return Ok(true);
    };
    let tx = conn.transaction()?;
    let at_work: u32 = tx.query_row(
        "SELECT count(*) FROM other_ai_starts s LEFT JOIN runs r ON r.id = s.run_id
         WHERE s.id <> ?1 AND ((s.run_id = '' AND s.at > ?2)
           OR (r.status IN ('pending', 'running')
             AND json_extract(r.execution_json, '$.waitsForPlace') IS NULL))",
        params![start, Utc::now().timestamp_millis() - STARTS_WITHIN_MS],
        |row| row.get(0),
    )?;
    let free = at_work < AT_ONCE;
    tx.execute(
        match free {
            true => {
                "UPDATE runs SET execution_json = json_remove(execution_json, '$.waitsForPlace')
                 WHERE id = ?1 AND json_extract(execution_json, '$.waitsForPlace') IS NOT NULL"
            }
            false => {
                "UPDATE runs SET execution_json = json_set(execution_json, '$.waitsForPlace', json('true'))
                 WHERE id = ?1 AND json_extract(execution_json, '$.waitsForPlace') IS NULL"
            }
        },
        [&first],
    )?;
    tx.commit()?;
    Ok(free)
}

/// The app heard how the run ended. The same start is a new one from now on.
pub(crate) fn heard(db: &SqliteDb, run_id: &str) {
    let sql = "UPDATE other_ai_starts SET heard = 1 WHERE run_id = ?1 AND run_id <> ''";
    let done = db
        .connection()
        .and_then(|conn| Ok(conn.execute(sql, [run_id])?));
    if let Err(e) = done {
        eprintln!("[other AIs] {e}");
    }
}

/// Whether an app may ask about a start: it is its own, and the workflow is
/// still on. `None`: it led to no run, so nothing was started.
pub(crate) fn may_ask(db: &SqliteDb, start: &str, app: &str) -> DbResult<Option<bool>> {
    let found = db.connection()?.query_row(
        "SELECT s.app = ?2 AND EXISTS (SELECT 1 FROM other_ai_tools t WHERE t.workflow_id = s.workflow_id)
         FROM other_ai_starts s WHERE s.id = ?1",
        [start, app],
        |row| row.get(0),
    );
    Ok(found.optional()?)
}

pub(crate) const NO_START: &str =
    "This start did not lead to a run, so nothing was started. The workflow can be started again.";

/// The run of a start. `Ok(None)` while there is none yet, and an error when
/// there will never be one.
pub(crate) fn run_of(db: &SqliteDb, start: &str) -> Result<Option<String>, String> {
    let conn = db.connection().map_err(text)?;
    let run: Option<String> = conn
        .query_row(
            "SELECT run_id FROM other_ai_starts WHERE id = ?1 AND (run_id <> '' OR at > ?2)",
            params![start, Utc::now().timestamp_millis() - STARTS_WITHIN_MS],
            |row| row.get(0),
        )
        .optional()
        .map_err(text)?;
    let run = run.ok_or(NO_START)?;
    Ok(Some(run).filter(|run| !run.is_empty()))
}

/// Whether an app may hear about a run: it started the run itself, and the
/// workflow is still on.
pub(crate) fn may_see(db: &SqliteDb, run_id: &str, app: &str) -> DbResult<bool> {
    Ok(!run_id.is_empty()
        && db.connection()?.query_row(
            "SELECT EXISTS (SELECT 1 FROM other_ai_starts s
               JOIN other_ai_tools t ON t.workflow_id = s.workflow_id
               JOIN runs r ON r.id = s.run_id
             WHERE s.run_id = ?1 AND s.app = ?2)",
            [run_id, app],
            |row| row.get(0),
        )?)
}

#[cfg(test)]
#[path = "other_ais_tests.rs"]
mod tests;
