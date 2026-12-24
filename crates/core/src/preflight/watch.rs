//! Look at the workflows that start by themselves before they do (v1.2.0).
//!
//! Once after Orchevia opened, then in the hour before each planned start, and
//! about every hour for watchers. It only reads settings and files: no
//! program is started, no connection is opened, and nobody outside of this
//! computer hears of it. When something would stop a start, there is one item
//! in the Inbox for that schedule or watcher. The same problem is not told
//! twice, and the item says so when the problem is gone.

use super::{check, Depth, Finding, StartedBy};
use crate::db::SqliteDb;
use crate::schedule::{Schedule, Watcher};
use chrono::{DateTime, Duration, Utc};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::sync::Arc;

pub const KIND: &str = "start-check";
const SETTING: &str = "preflight.told";
/// A start this close gets looked at.
const BEFORE: Duration = Duration::minutes(60);
/// How long an answer is good for.
const SCHEDULE_AGAIN: Duration = Duration::minutes(25);
const WATCHER_AGAIN: Duration = Duration::minutes(60);
/// The person may be fixing it right now.
const TOLD_AGAIN: Duration = Duration::minutes(5);

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Automation {
    Schedule,
    Watcher,
}

/// A problem that is in the Inbox and not solved yet.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Warning {
    pub notification_id: i64,
    pub automation: Automation,
    pub automation_id: String,
    pub workflow_id: String,
    /// Tells a new problem from one that the person knows.
    problems: Vec<String>,
    name: String,
    title: String,
    body: String,
}

/// What is in danger, for the pages that show it.
pub fn warnings(db: &SqliteDb) -> Result<Vec<Warning>, String> {
    let saved = db.get_setting(SETTING).map_err(|error| error.to_string())?;
    Ok(saved
        .and_then(|text| serde_json::from_str(&text).ok())
        .unwrap_or_default())
}

/// A schedule or a watcher that is on.
enum On {
    Schedule(Box<Schedule>),
    Watcher(Box<Watcher>),
}

impl On {
    fn key(&self) -> (Automation, String) {
        match self {
            Self::Schedule(one) => (Automation::Schedule, one.id.clone()),
            Self::Watcher(one) => (Automation::Watcher, one.id.clone()),
        }
    }

    fn name(&self) -> &str {
        match self {
            Self::Schedule(one) => &one.name,
            Self::Watcher(one) => &one.name,
        }
    }

    fn workflow_id(&self) -> &str {
        match self {
            Self::Schedule(one) => &one.workflow_id,
            Self::Watcher(one) => &one.workflow_id,
        }
    }

    fn by(&self) -> StartedBy<'_> {
        match self {
            Self::Schedule(one) => StartedBy::Schedule(one),
            Self::Watcher(one) => StartedBy::Watcher(one),
        }
    }

    fn next(&self) -> Option<DateTime<Utc>> {
        match self {
            Self::Schedule(one) => one.next_run_at,
            Self::Watcher(_) => None,
        }
    }
}

/// What was looked at since Orchevia opened, and when.
#[derive(Default)]
pub struct Rounds {
    seen: HashMap<(Automation, String), DateTime<Utc>>,
}

impl Rounds {
    /// Look at everything that is due for it. Call it about every minute.
    pub fn round(&mut self, db: &SqliteDb, now: DateTime<Utc>) -> Result<(), String> {
        let text = |error: crate::db::DbError| error.to_string();
        let schedules = db.list_schedules().map_err(text)?.into_iter();
        let watchers = db.list_watchers().map_err(text)?.into_iter();
        let on: Vec<On> = (schedules
            // One that is over has no next start.
            .filter(|one| one.enabled && one.next_run_at.is_some())
            .map(|one| On::Schedule(Box::new(one))))
        .chain(
            watchers
                .filter(|one| one.enabled)
                .map(|one| On::Watcher(Box::new(one))),
        )
        .collect();
        self.seen
            .retain(|key, _| on.iter().any(|one| &one.key() == key));

        let before = warnings(db)?;
        let mut after: Vec<Warning> = Vec::new();
        for told in &before {
            // It was turned off or removed, so no start is in danger.
            if !on.iter().any(|one| one.key() == key_of(told)) {
                let title = format!("“{}” does not start by itself any more", told.name);
                settle(
                    db,
                    told,
                    &title,
                    "It is over, turned off or removed, so no start is in danger.",
                )?;
            }
        }
        // What was told is written down even when another one fails, so that
        // nothing is told twice.
        let mut failed = None;
        for one in &on {
            let key = one.key();
            let told = before.iter().find(|told| key_of(told) == key);
            if !self.due(one, told.is_some(), now) {
                after.extend(told.cloned());
                continue;
            }
            self.seen.insert(key, now);
            match look(db, one, told) {
                Ok(warning) => after.extend(warning),
                Err(problem) => {
                    after.extend(told.cloned());
                    failed = Some(problem);
                }
            }
        }
        if after != before {
            let text = serde_json::to_string(&after).map_err(|error| error.to_string())?;
            db.set_setting(SETTING, &text)
                .map_err(|error| error.to_string())?;
        }
        failed.map_or(Ok(()), Err)
    }

    fn due(&self, one: &On, told: bool, now: DateTime<Utc>) -> bool {
        let Some(seen) = self.seen.get(&one.key()) else {
            return true;
        };
        let since = now - *seen;
        // The clock of the computer was set back.
        if since < Duration::zero() {
            return true;
        }
        if told {
            return since >= TOLD_AGAIN;
        }
        match one {
            On::Watcher(_) => since >= WATCHER_AGAIN,
            On::Schedule(schedule) => {
                let soon = (schedule.next_run_at).is_some_and(|next| next - now <= BEFORE);
                soon && since >= SCHEDULE_AGAIN
            }
        }
    }
}

fn key_of(told: &Warning) -> (Automation, String) {
    (told.automation, told.automation_id.clone())
}

fn look(db: &SqliteDb, one: &On, told: Option<&Warning>) -> Result<Option<Warning>, String> {
    let workflow = db
        .get_workflow(one.workflow_id())
        .map_err(|error| error.to_string())?;
    let Some(workflow) = workflow else {
        return Ok(told.cloned());
    };
    let report = check(db, &workflow.definition, one.by(), Depth::Quiet);
    let stops: Vec<&Finding> = report
        .stops()
        // The budget has an item of its own.
        .filter(|finding| finding.code != "budget-used")
        .collect();
    tell(db, one, &stops, told)
}

/// Nothing is written when nothing changed.
fn tell(
    db: &SqliteDb,
    one: &On,
    stops: &[&Finding],
    told: Option<&Warning>,
) -> Result<Option<Warning>, String> {
    let Some(first) = stops.first() else {
        if let Some(told) = told {
            let title = format!("Solved: “{}” is ready again", one.name());
            settle(
                db,
                told,
                &title,
                "Nothing stops its next start, as far as Orchevia can see.",
            )?;
        }
        return Ok(None);
    };
    let (automation, automation_id) = one.key();
    let title = match automation {
        Automation::Schedule => format!("“{}” has a problem before its next start", one.name()),
        Automation::Watcher => format!("“{}” cannot start its workflow", one.name()),
    };
    let body = body(one.next(), first, stops.len() - 1);
    let mut problems: Vec<String> = stops.iter().map(|finding| identity(finding)).collect();
    problems.sort();
    problems.dedup();

    let known = told.filter(|told| problems.iter().all(|one| told.problems.contains(one)));
    let text = |error: crate::db::DbError| error.to_string();
    let notification_id = if let Some(told) = known {
        if (&told.title, &told.body) != (&title, &body) {
            db.rewrite_notification((told.notification_id, KIND), &title, &body, false)
                .map_err(text)?;
        }
        told.notification_id
    } else {
        // Something new is wrong: it belongs on top of the Inbox, unread.
        let id = db
            .push_notification(KIND, &title, &body, None)
            .map_err(text)?;
        if let Some(told) = told {
            db.delete_notification(told.notification_id, KIND)
                .map_err(text)?;
        }
        id
    };
    Ok(Some(Warning {
        notification_id,
        automation,
        automation_id,
        workflow_id: one.workflow_id().to_string(),
        problems,
        name: one.name().to_string(),
        title,
        body,
    }))
}

fn settle(db: &SqliteDb, told: &Warning, title: &str, why: &str) -> Result<(), String> {
    db.rewrite_notification((told.notification_id, KIND), title, why, true)
        .map_err(|error| error.to_string())
}

/// The words can change, such as the room that is left on a disk.
fn identity(finding: &Finding) -> String {
    let part = |text: &Option<String>| text.clone().unwrap_or_default();
    format!(
        "{}/{}/{}",
        finding.code,
        part(&finding.workflow_id),
        part(&finding.node_id)
    )
}

fn body(next: Option<DateTime<Utc>>, first: &Finding, more: usize) -> String {
    let mut lines = Vec::new();
    if let Some(next) = next {
        let next = next.with_timezone(&chrono::Local);
        lines.push(format!("Next start: {}.", next.format("%A %-d %B, %H:%M")));
    }
    let fix = first.fix.as_deref().unwrap_or("");
    lines.push(match &first.step {
        Some(step) => format!("Step “{step}”: {} {fix}", first.problem),
        None => format!("{} {fix}", first.problem),
    });
    match more {
        0 => {}
        1 => lines.push("One more thing would stop it.".into()),
        more => lines.push(format!("{more} more things would stop it.")),
    }
    lines.join("\n")
}

/// Runs for as long as the app is open. It has its own loop: a folder on a
/// network drive that hangs must not hold up the schedules.
pub async fn keep_watch(db: Arc<SqliteDb>) {
    let mut rounds = Rounds::default();
    let mut every = tokio::time::interval(std::time::Duration::from_secs(60));
    every.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
    loop {
        every.tick().await;
        let db = Arc::clone(&db);
        let round = tokio::task::spawn_blocking(move || {
            // The next round tries again.
            let _ = rounds.round(&db, Utc::now());
            rounds
        });
        match round.await {
            Ok(back) => rounds = back,
            Err(_) => return,
        }
    }
}
