//! Monthly budget for AI steps (v1.1.0).
//!
//! It counts the dollar amounts that the CLIs report for steps of this
//! calendar month (UTC, like the Usage page). Providers with a monthly plan or
//! free use in Usage → Your plans cost nothing extra per step, so they do not
//! count. It tells the person at 80 and 100 percent. It never stops a run that
//! has started; each run has its own spend limit for that.

use chrono::{DateTime, Datelike, Utc};
use rusqlite::{params, Connection};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::sync::Mutex;

use crate::db::{DbResult, SqliteDb};
use crate::notify::NotifyEvent;

pub const SETTING: &str = "usage.budget";
/// The month and the highest level the person was told about: `2026-12:80`.
const TOLD: &str = "usage.budgetTold";
/// See [`Deleted`].
const DELETED: &str = "usage.budgetDeleted";
/// Two runs can end at the same moment: one of them tells.
static TELLING: Mutex<()> = Mutex::new(());
const MAX_USD: f64 = 100_000.0;
pub(crate) const WARN_PERCENT: u32 = 80;

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Budget {
    pub monthly_usd: f64,
    /// Schedules and watchers start no AI work once it is used up.
    pub hold_automations: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BudgetStatus {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub budget: Option<Budget>,
    /// `2026-12`.
    pub month: String,
    pub spent_usd: f64,
    /// Attempts of counted providers that reported no amount.
    pub unknown_attempts: u32,
}

/// An empty text means no budget.
pub fn parse(value: &str) -> Result<Option<Budget>, String> {
    if value.trim().is_empty() {
        return Ok(None);
    }
    let budget: Budget = serde_json::from_str(value)
        .map_err(|_| "A budget has a monthly amount and one choice.".to_string())?;
    if !budget.monthly_usd.is_finite() || !(0.01..=MAX_USD).contains(&budget.monthly_usd) {
        return Err("Enter a monthly budget from 0.01 to 100000 USD.".into());
    }
    Ok(Some(budget))
}

fn stored(db: &SqliteDb) -> Option<Budget> {
    let value = db.get_setting(SETTING).ok().flatten()?;
    parse(&value).ok().flatten()
}

fn month(now: DateTime<Utc>) -> String {
    format!("{:04}-{:02}", now.year(), now.month())
}

/// Providers whose steps have no price of their own.
pub(crate) fn covered(db: &SqliteDb) -> Vec<String> {
    let plans = db.get_setting("usage.plans").ok().flatten();
    let plans: serde_json::Map<String, serde_json::Value> = plans
        .and_then(|text| serde_json::from_str(&text).ok())
        .unwrap_or_default();
    plans
        .into_iter()
        .filter(|(_, plan)| matches!(plan["billing"].as_str(), Some("subscription" | "free")))
        .map(|(provider, _)| provider)
        .collect()
}

/// What the attempts of one provider cost, and how many reported no amount.
#[derive(Debug, Clone, Copy, Default, PartialEq, Serialize, Deserialize)]
struct Spent {
    usd: f64,
    unknown: u32,
}
type ByProvider = BTreeMap<String, Spent>;

/// This month's attempts in the runs that `filter` selects.
fn collect(conn: &Connection, now: DateTime<Utc>, filter: &str, id: &str) -> DbResult<ByProvider> {
    let start = format!("{}-01T00:00:00", month(now));
    let mut stmt = conn.prepare_cached(&format!(
        "SELECT n.status, n.structured_json FROM runs r
         JOIN node_results n ON n.run_id = r.id
         WHERE (r.finished_at IS NULL OR r.finished_at >= ?1
                OR r.status IN ('pending', 'running', 'paused'))
           AND n.started_at >= ?1 AND n.structured_json LIKE '%\"agentUsage\"%' AND {filter}"
    ))?;
    let mut rows = stmt.query(params![start, id])?;
    let mut all = ByProvider::new();
    while let Some(row) = rows.next()? {
        let (status, json): (String, String) = (row.get(0)?, row.get(1)?);
        if status == "running" || !crate::run_controls::is_dispatched_record(&status, &json) {
            continue;
        }
        let meta: serde_json::Value = serde_json::from_str(&json).unwrap_or_default();
        let usage = &meta["agentUsage"];
        let provider = match usage["adapter"].as_str() {
            Some("custom") | None => usage["planProvider"].as_str().unwrap_or_default(),
            Some(adapter) => adapter,
        };
        let spent = all.entry(provider.to_string()).or_default();
        match usage["reported_cost_usd"]
            .as_f64()
            .filter(|n| n.is_finite() && *n >= 0.0)
        {
            Some(cost) => spent.usd += cost,
            None => spent.unknown += 1,
        }
    }
    Ok(all)
}

/// What deleted runs cost this month, so that tidying up does not make room
/// for more.
#[derive(Debug, Default, Serialize, Deserialize)]
struct Deleted {
    month: String,
    providers: ByProvider,
}

fn deleted(conn: &Connection, now: DateTime<Utc>) -> Deleted {
    conn.query_row(
        "SELECT value FROM settings WHERE key = ?1",
        [DELETED],
        |row| row.get::<_, String>(0),
    )
    .ok()
    .and_then(|text| serde_json::from_str::<Deleted>(&text).ok())
    .filter(|deleted| deleted.month == month(now))
    .unwrap_or_else(|| Deleted {
        month: month(now),
        providers: ByProvider::new(),
    })
}

/// Which runs are about to be deleted, with those that their steps started.
#[derive(Debug, Clone, Copy)]
pub enum Leaving<'a> {
    Run(&'a str),
    /// All runs of a workflow.
    Workflow(&'a str),
    /// All that ended and that no open run recovers.
    Finished,
}

/// Call before runs are deleted, in the same transaction.
pub(crate) fn remember_deleted(
    conn: &Connection,
    leaving: &Leaving<'_>,
    now: DateTime<Utc>,
) -> DbResult<()> {
    let (first, id) = match leaving {
        Leaving::Run(id) => ("id = ?2".to_string(), *id),
        Leaving::Workflow(id) => ("workflow_id = ?2".to_string(), *id),
        Leaving::Finished => (format!("{} AND ?2 = ''", crate::db::finished_runs()), ""),
    };
    // The runs that their steps started go with them.
    let filter = format!(
        "r.id IN (WITH RECURSIVE gone(id) AS (
           SELECT id FROM runs WHERE {first}
           UNION SELECT c.id FROM runs c JOIN gone ON c.parent_run_id = gone.id)
         SELECT id FROM gone)"
    );
    let leaving = collect(conn, now, &filter, id)?;
    if leaving.is_empty() {
        return Ok(());
    }
    let mut total = deleted(conn, now);
    for (provider, spent) in leaving {
        let sum = total.providers.entry(provider).or_default();
        sum.usd += spent.usd;
        sum.unknown += spent.unknown;
    }
    conn.execute(
        "INSERT INTO settings(key, value) VALUES(?1, ?2)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value",
        params![DELETED, serde_json::to_string(&total)?],
    )?;
    Ok(())
}

fn spent(db: &SqliteDb, now: DateTime<Utc>) -> DbResult<(f64, u32)> {
    let covered = covered(db);
    let conn = db.connection()?;
    let (mut usd, mut unknown) = (0.0, 0);
    for (provider, spent) in collect(&conn, now, "?2 = ''", "")?
        .into_iter()
        .chain(deleted(&conn, now).providers)
    {
        if !covered.contains(&provider) {
            usd += spent.usd;
            unknown += spent.unknown;
        }
    }
    Ok((usd, unknown))
}

pub fn status(db: &SqliteDb, now: DateTime<Utc>) -> DbResult<BudgetStatus> {
    let (spent_usd, unknown_attempts) = spent(db, now)?;
    Ok(BudgetStatus {
        budget: stored(db),
        month: month(now),
        spent_usd,
        unknown_attempts,
    })
}

/// Call when a run stops. Tells the person once per level and month.
pub fn check(db: &SqliteDb, now: DateTime<Utc>) {
    let Some(budget) = stored(db) else { return };
    let _one = TELLING
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner);
    let Ok((spent_usd, _)) = spent(db, now) else {
        return;
    };
    let level = if spent_usd >= budget.monthly_usd {
        100
    } else if spent_usd * 100.0 >= budget.monthly_usd * f64::from(WARN_PERCENT) {
        WARN_PERCENT
    } else {
        return;
    };
    let this_month = month(now);
    let told: u32 = db
        .get_setting(TOLD)
        .ok()
        .flatten()
        .and_then(|value| {
            let (month, level) = value.split_once(':')?;
            (month == this_month).then(|| level.parse().ok())?
        })
        .unwrap_or(0);
    if told >= level
        || db
            .set_setting(TOLD, &format!("{this_month}:{level}"))
            .is_err()
    {
        return;
    }
    crate::notify::emit_event(
        db,
        &NotifyEvent::Budget {
            reached: level == 100,
            spent_usd,
            monthly_usd: budget.monthly_usd,
            holds: budget.hold_automations,
        },
    );
}

/// A changed budget counts from the start: the person hears of it again.
pub fn forget_told(db: &SqliteDb) {
    let _ = db.set_setting(TOLD, "");
}

/// Whether a schedule or watcher has to wait with this workflow now. A
/// workflow without AI steps, its own or in the workflows it runs, never has to.
pub fn holds(db: &SqliteDb, workflow_id: &str, now: DateTime<Utc>) -> bool {
    if !stored(db).is_some_and(|budget| budget.hold_automations) {
        return false;
    }
    let workflow = db.get_workflow(workflow_id).ok().flatten();
    let uses_ai = workflow.is_some_and(|stored| {
        let below = crate::nested::below(db, &stored.definition);
        let mut nodes = std::iter::once(&stored.definition)
            .chain(below.values())
            .flat_map(|workflow| &workflow.nodes);
        nodes.any(|node| node.kind == crate::workflow::NodeKind::Agent)
    });
    uses_ai
        && status(db, now).is_ok_and(|status| {
            let budget = status.budget;
            budget.is_some_and(|budget| status.spent_usd >= budget.monthly_usd)
        })
}

pub const HELD: &str = "the monthly AI budget is used up";

#[cfg(test)]
mod tests {
    use super::*;
    use crate::workflow::sample_workflow;

    fn at(text: &str) -> DateTime<Utc> {
        text.parse().unwrap()
    }

    fn attempt(db: &SqliteDb, run: &str, started: &str, status: &str, meta: serde_json::Value) {
        let conn = db.connection().unwrap();
        conn.execute(
            "INSERT OR IGNORE INTO runs(id, workflow_id, status, started_at)
             VALUES(?1, (SELECT id FROM workflows LIMIT 1), 'succeeded', ?2)",
            [run, started],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO node_results(run_id, node_id, status, structured_json, started_at)
             VALUES(?1, 'a', ?2, ?3, ?4)",
            [run, status, &meta.to_string(), started],
        )
        .unwrap();
    }

    fn cost(adapter: &str, usd: f64) -> serde_json::Value {
        serde_json::json!({"agentUsage": {"adapter": adapter, "reported_cost_usd": usd}})
    }

    fn database() -> SqliteDb {
        let db = SqliteDb::open_in_memory().unwrap();
        db.upsert_workflow(&sample_workflow()).unwrap();
        db
    }

    #[test]
    fn counts_only_what_this_month_really_cost() {
        let db = database();
        let now = at("2026-12-22T10:00:00Z");
        let day = "2026-12-05T10:00:00+00:00";
        attempt(&db, "r1", day, "succeeded", cost("claude", 2.5));
        attempt(&db, "r1", day, "failed", cost("claude", 0.5));
        attempt(
            &db,
            "r2",
            "2026-11-30T23:59:59+00:00",
            "succeeded",
            cost("claude", 9.0),
        );
        attempt(&db, "r1", day, "succeeded", cost("codex", 4.0));
        let mut reused = cost("claude", 7.0);
        reused["reusedFrom"] = "earlier".into();
        attempt(&db, "r1", day, "succeeded", reused);
        let mut simulated = cost("claude", 7.0);
        simulated["simulated"] = true.into();
        attempt(&db, "r1", day, "succeeded", simulated);
        let unknown = serde_json::json!({"agentUsage": {"adapter": "gemini"}});
        attempt(&db, "r1", day, "succeeded", unknown);

        let before = status(&db, now).unwrap();
        assert_eq!((before.spent_usd, before.unknown_attempts), (7.0, 1));
        // A plan with a monthly price is paid already.
        db.set_setting(
            "usage.plans",
            r#"{"codex":{"billing":"subscription","monthlyUsd":20},"gemini":{"billing":"free"},"claude":{"billing":"api"}}"#,
        )
        .unwrap();
        let after = status(&db, now).unwrap();
        assert_eq!((after.spent_usd, after.unknown_attempts), (3.0, 0));
        assert_eq!(after.month, "2026-12");
        assert_eq!(
            status(&db, at("2027-01-01T00:00:00Z")).unwrap().spent_usd,
            0.0
        );
    }

    #[test]
    fn tells_once_for_each_level_and_again_next_month() {
        let db = database();
        let told = |db: &SqliteDb| db.list_notifications(10, false).unwrap().len();
        let now = at("2026-12-22T10:00:00Z");
        let day = "2026-12-05T10:00:00+00:00";
        attempt(&db, "r1", day, "succeeded", cost("claude", 8.0));
        check(&db, now);
        assert_eq!(told(&db), 0, "no budget is set");
        db.set_setting(SETTING, r#"{"monthlyUsd":10,"holdAutomations":true}"#)
            .unwrap();
        check(&db, now);
        check(&db, now);
        assert_eq!(told(&db), 1);
        attempt(&db, "r1", day, "succeeded", cost("claude", 2.0));
        check(&db, now);
        check(&db, now);
        assert_eq!(told(&db), 2);
        let newest = &db.list_notifications(1, false).unwrap()[0];
        assert_eq!(newest.title, "Monthly AI budget used up");
        assert!(newest.body.contains("USD 10.00"), "{}", newest.body);
        assert!(newest.body.contains("Schedules and watchers"));

        let january = at("2027-01-10T10:00:00Z");
        check(&db, january);
        assert_eq!(told(&db), 2);
        attempt(
            &db,
            "r3",
            "2027-01-09T10:00:00+00:00",
            "succeeded",
            cost("claude", 9.0),
        );
        check(&db, january);
        assert_eq!(told(&db), 3);
        forget_told(&db);
        check(&db, january);
        assert_eq!(told(&db), 4);
    }

    #[test]
    fn holds_only_automations_with_ai_steps() {
        let db = database();
        let now = at("2026-12-22T10:00:00Z");
        attempt(
            &db,
            "r1",
            "2026-12-05T10:00:00+00:00",
            "succeeded",
            cost("claude", 10.0),
        );
        let mut plain = sample_workflow();
        let mut with_ai = plain.clone();
        with_ai.id = "with-ai".into();
        with_ai.nodes[0].kind = crate::workflow::NodeKind::Agent;
        plain
            .nodes
            .retain(|node| node.kind != crate::workflow::NodeKind::Agent);
        db.upsert_workflow(&plain).unwrap();
        db.upsert_workflow(&with_ai).unwrap();
        // AI steps of a workflow that a step runs count as its own.
        let mut above = plain.clone();
        above.id = "above".into();
        above.nodes[0].kind = crate::workflow::NodeKind::Workflow;
        above.nodes[0].config.workflow_id = Some("with-ai".into());
        db.upsert_workflow(&above).unwrap();
        for (budget, held) in [
            (r#"{"monthlyUsd":10,"holdAutomations":true}"#, true),
            (r#"{"monthlyUsd":10,"holdAutomations":false}"#, false),
            (r#"{"monthlyUsd":11,"holdAutomations":true}"#, false),
            ("", false),
        ] {
            db.set_setting(SETTING, budget).unwrap();
            assert_eq!(holds(&db, "with-ai", now), held, "{budget}");
            assert_eq!(holds(&db, "above", now), held, "{budget}");
            assert!(!holds(&db, &plain.id, now));
        }
    }

    #[test]
    fn refuses_amounts_that_make_no_sense() {
        assert_eq!(parse(" ").unwrap(), None);
        assert!(parse(r#"{"monthlyUsd":25.5,"holdAutomations":false}"#).is_ok());
        for wrong in [
            "25",
            r#"{"monthlyUsd":0,"holdAutomations":false}"#,
            r#"{"monthlyUsd":-1,"holdAutomations":false}"#,
            r#"{"monthlyUsd":100001,"holdAutomations":false}"#,
            r#"{"monthlyUsd":5}"#,
            r#"{"monthlyUsd":5,"holdAutomations":true,"more":1}"#,
        ] {
            assert!(parse(wrong).is_err(), "{wrong}");
        }
    }

    #[test]
    fn deleting_history_makes_no_room_in_the_budget() {
        let db = database();
        let now = Utc::now();
        let today = now.to_rfc3339();
        for run in ["one", "two", "three"] {
            attempt(&db, run, &today, "succeeded", cost("claude", 2.0));
            let unknown = serde_json::json!({"agentUsage": {"adapter": "codex"}});
            attempt(&db, run, &today, "failed", unknown);
        }
        // Last month is over either way.
        let earlier = "2025-01-05T10:00:00+00:00";
        attempt(&db, "old", earlier, "succeeded", cost("claude", 50.0));
        let total = || {
            let status = status(&db, now).unwrap();
            (status.spent_usd, status.unknown_attempts)
        };
        assert_eq!(total(), (6.0, 3));
        assert!(db.delete_run("one").unwrap());
        assert_eq!(total(), (6.0, 3));
        db.clear_finished_runs().unwrap();
        assert_eq!(total(), (6.0, 3));
        attempt(&db, "four", &today, "succeeded", cost("claude", 1.0));
        let workflow = db.list_workflows().unwrap().remove(0);
        assert!(db.delete_workflow(&workflow.id).unwrap());
        assert_eq!(total(), (7.0, 3));
        // A plan chosen later still leaves its provider out.
        db.set_setting("usage.plans", r#"{"claude":{"billing":"free"}}"#)
            .unwrap();
        assert_eq!(total(), (0.0, 3));
        let next = now + chrono::Duration::days(40);
        assert_eq!(status(&db, next).unwrap().spent_usd, 0.0);
    }

    #[test]
    fn a_deleted_run_leaves_the_cost_of_the_runs_below_it() {
        let db = database();
        let now = Utc::now();
        let today = now.to_rfc3339();
        for run in ["top", "low", "lower", "other"] {
            attempt(&db, run, &today, "succeeded", cost("claude", 1.0));
        }
        let under = |run: &str, parent: &str| {
            db.connection()
                .unwrap()
                .execute(
                    "UPDATE runs SET parent_run_id = ?2 WHERE id = ?1",
                    [run, parent],
                )
                .unwrap();
        };
        under("low", "top");
        under("lower", "low");
        let spent = || status(&db, now).unwrap().spent_usd;
        assert_eq!(spent(), 4.0);
        assert!(db.delete_run("top").unwrap());
        assert_eq!(db.list_all_runs().unwrap().len(), 1);
        assert_eq!(spent(), 4.0);
        db.clear_finished_runs().unwrap();
        assert_eq!(spent(), 4.0);
    }

    #[test]
    fn counts_the_steps_of_a_run_that_started_months_ago() {
        let db = database();
        let now = at("2026-12-22T10:00:00Z");
        attempt(
            &db,
            "long",
            "2026-08-01T10:00:00+00:00",
            "succeeded",
            cost("claude", 1.0),
        );
        attempt(
            &db,
            "long",
            "2026-12-02T10:00:00+00:00",
            "succeeded",
            cost("claude", 3.0),
        );
        let finish = |status: &str, at: &str| {
            db.connection()
                .unwrap()
                .execute(
                    "UPDATE runs SET status = ?1, finished_at = ?2 WHERE id = 'long'",
                    [status, at],
                )
                .unwrap();
        };
        // Waiting since the autumn, then answered in December.
        finish("paused", "2026-09-01T10:00:00+00:00");
        assert_eq!(status(&db, now).unwrap().spent_usd, 3.0);
        finish("succeeded", "2026-12-02T11:00:00+00:00");
        assert_eq!(status(&db, now).unwrap().spent_usd, 3.0);
    }
}
