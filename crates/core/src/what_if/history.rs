//! What the real runs on this computer say about the steps of a workflow.
//! Practice runs never count. Tests on past work count for one thing only: how
//! long another AI took for a step and what it cost.

use super::chance::Tally;
use crate::db::{DbResult, SqliteDb};
use crate::workflow::{Node, NodeKind, Workflow};
use chrono::{DateTime, Utc};
use rusqlite::params;
use serde_json::Value;
use std::collections::{BTreeMap, HashMap, HashSet};
use std::rc::Rc;

/// The newest runs that are looked at, and how old they may be.
pub(crate) const MOST_RUNS: usize = 300;
pub(crate) const MOST_DAYS: i64 = 180;

/// How the attempts of a step went.
#[derive(Debug, Clone, Default, PartialEq)]
pub(crate) struct Attempts {
    /// In milliseconds: those that worked, and those that failed.
    pub took: Vec<f64>,
    pub took_failed: Vec<f64>,
    /// How often the first attempt failed, and how often one after a failure.
    pub first: Tally,
    pub again: Tally,
    /// What each attempt cost, and how many did not say it.
    pub costs: Vec<f64>,
    pub unknown_costs: usize,
    pub runs: HashSet<usize>,
}

impl Attempts {
    fn add(&mut self, run: usize, row: &Row, failed: bool, first: bool, before: f64) {
        self.runs.insert(run);
        let took = row.duration_ms + before;
        if failed {
            self.took_failed.push(took);
        } else {
            self.took.push(took);
        }
        if first {
            self.first.count(failed);
        } else {
            self.again.count(failed);
        }
    }

    fn pay(&mut self, cost: Option<f64>) {
        match cost {
            Some(cost) => self.costs.push(cost),
            None => self.unknown_costs += 1,
        }
    }
}

/// What was seen of one step.
#[derive(Debug, Clone, Default)]
pub(crate) struct Seen {
    /// The runs that came to it, newest first, as places in [`History::ids`].
    pub runs: Vec<usize>,
    /// Those in which its settings were different from now.
    pub older: usize,
    pub own: Attempts,
    /// With another AI than now: in real runs, and in tests.
    pub others: BTreeMap<String, Attempts>,
    pub tests: BTreeMap<String, Attempts>,
    /// How often a condition said yes: the first time in a run, and later.
    pub yes: Tally,
    pub yes_again: Tally,
    /// How often it asked a person. An approval can go on by itself.
    pub asked: Tally,
    /// How long the person took to decide or to answer, in milliseconds.
    pub waits: Vec<f64>,
    pub rejected: Tally,
    /// How many items a list had.
    pub items: Vec<f64>,
}

#[derive(Debug, Clone, Default)]
pub(crate) struct History {
    pub ids: Vec<String>,
    pub finished: usize,
    pub failed: usize,
    pub stopped: usize,
    pub open: usize,
    /// When the pieces of work came in: runs that no other run started and
    /// that do not go on with an earlier one.
    pub starts: Vec<DateTime<Utc>>,
    pub first: Option<DateTime<Utc>>,
    pub steps: HashMap<String, Seen>,
    /// How often a run stopped at a limit, and how long it stood there.
    pub limits: Tally,
    pub limit_waits: Vec<f64>,
}

struct Run {
    status: String,
    started_at: Option<DateTime<Utc>>,
    piece: bool,
    tested: bool,
    definition: Option<Rc<Definition>>,
}

/// What a run's own copy of the workflow said about each step.
type Definition = HashMap<String, Node>;

struct Row {
    node_id: String,
    status: String,
    started_at: Option<DateTime<Utc>>,
    finished_at: Option<DateTime<Utc>>,
    duration_ms: f64,
    cost: Option<f64>,
    branch: Option<bool>,
    by_itself: bool,
    items: Option<f64>,
    talk: bool,
    /// The part of this row when other AIs check the answer.
    part: Option<String>,
    /// The AI that did it in the place of the one that the step names.
    by: Option<String>,
}

/// What a row says about itself, without its texts.
const ABOUT: &str = "json_extract(n.structured_json, '$.branch', '$.reusedFrom.runId',
    '$.simulated', '$.notDispatched', '$.agentUsage.reported_cost_usd',
    '$.stored', '$.sent', '$.secondOpinion.part', '$.standsIn.by.id',
    '$.noAnswer.next.id')";
const TYPES: &str = "json_type(n.structured_json, '$.standing') IS NOT NULL,
    json_type(n.structured_json, '$.rehearsed') IS NOT NULL,
    json_type(n.structured_json, '$.feedbackCheck') IS NOT NULL,
    json_array_length(n.structured_json, '$.nested.items')";

fn time(text: Option<String>) -> Option<DateTime<Utc>> {
    text?.parse().ok()
}

fn runs_of(
    db: &SqliteDb,
    workflow_id: &str,
    now: DateTime<Utc>,
) -> DbResult<(Vec<String>, Vec<Run>)> {
    let since = now - chrono::Duration::days(MOST_DAYS);
    let conn = db.connection()?;
    // The tests stand beside the runs, so that many of them hide none.
    let mut found = conn.prepare(
        "SELECT * FROM (SELECT id, status, started_at, parent_run_id IS NULL
                  AND json_extract(execution_json, '$.recoveredFrom') IS NULL,
                0, workflow_definition
         FROM runs WHERE workflow_id = ?1 AND trial_id IS NULL AND json_valid(execution_json)
              AND NOT COALESCE(json_extract(execution_json, '$.options.dryRun'), 0)
              AND NOT COALESCE(json_extract(execution_json, '$.options.rehearsal'), 0)
         ORDER BY started_at DESC, id LIMIT ?2)
         UNION ALL
         SELECT * FROM (SELECT id, status, started_at, 0, 1, workflow_definition
         FROM runs WHERE workflow_id = ?1 AND trial_id IS NOT NULL
         ORDER BY started_at DESC, id LIMIT ?2)",
    )?;
    let rows = found.query_map(params![workflow_id, MOST_RUNS as i64], |row| {
        Ok((
            row.get::<_, String>(0)?,
            row.get::<_, String>(1)?,
            row.get::<_, Option<String>>(2)?,
            row.get::<_, bool>(3)?,
            row.get::<_, bool>(4)?,
            row.get::<_, Option<String>>(5)?,
        ))
    })?;
    // Most runs have the same copy of the workflow: read it once.
    let mut read: HashMap<String, Option<Rc<Definition>>> = HashMap::new();
    let (mut ids, mut runs) = (Vec::new(), Vec::new());
    for row in rows {
        let (id, status, started_at, piece, tested, definition) = row?;
        let started_at = time(started_at);
        if started_at.is_none_or(|at| at < since) {
            continue;
        }
        let definition = definition.and_then(|text| {
            read.entry(text)
                .or_insert_with_key(|text| {
                    let workflow: Workflow = serde_json::from_str(text).ok()?;
                    let nodes = workflow.nodes.into_iter();
                    Some(Rc::new(nodes.map(|node| (node.id.clone(), node)).collect()))
                })
                .clone()
        });
        ids.push(id);
        runs.push(Run {
            status,
            started_at,
            piece,
            tested,
            definition,
        });
    }
    Ok((ids, runs))
}

fn rows_of(db: &SqliteDb, ids: &[String]) -> DbResult<Vec<Vec<Row>>> {
    let conn = db.connection()?;
    let mut found = conn.prepare(&format!(
        "SELECT n.node_id, n.status, n.started_at, n.finished_at, n.duration_ms, {ABOUT}, {TYPES}
         FROM node_results n WHERE n.run_id = ?1 AND json_valid(n.structured_json) ORDER BY n.id"
    ))?;
    let mut all = Vec::with_capacity(ids.len());
    for id in ids {
        let rows = found.query_map([id], |row| {
            let about: String = row.get(5)?;
            let about: Value = serde_json::from_str(&about).unwrap_or_default();
            let practice = about[2] == true || about[2] == 1 || row.get::<_, bool>(7)?;
            let part = about[7].as_str().map(str::to_string);
            // A reused, simulated or stored answer says nothing about now. The
            // end of a check asks no AI itself, but it ends a real question.
            let real = about[1].is_null()
                && !practice
                && (part.is_some() || (about[3] != true && about[3] != 1))
                && about[5] != true
                && about[5] != 1
                // An AI that did not answer says nothing about its work.
                && about[9].is_null();
            let (started_at, finished_at) = (time(row.get(2)?), time(row.get(3)?));
            let measured = row.get::<_, Option<f64>>(4)?.filter(|ms| *ms > 0.0);
            let one = Row {
                node_id: row.get(0)?,
                status: row.get(1)?,
                started_at,
                finished_at,
                duration_ms: measured
                    .or_else(|| apart(started_at, finished_at))
                    .unwrap_or(0.0),
                cost: (about[4].as_f64()).filter(|cost| cost.is_finite() && *cost >= 0.0),
                branch: match about[0].as_str() {
                    Some("true") => Some(true),
                    Some("false") => Some(false),
                    _ => None,
                },
                by_itself: row.get::<_, bool>(6)? || about[6] == true || about[6] == 1,
                talk: row.get(8)?,
                part,
                by: about[8].as_str().map(str::to_string),
                items: row.get(9)?,
            };
            Ok(real.then_some(one))
        })?;
        all.push(
            rows.filter_map(Result::transpose)
                .collect::<Result<_, _>>()?,
        );
    }
    Ok(all)
}

fn apart(from: Option<DateTime<Utc>>, to: Option<DateTime<Utc>>) -> Option<f64> {
    let ms = (to? - from?).num_milliseconds();
    Some(ms.max(0) as f64)
}

/// Where a visit of a step is.
#[derive(Default)]
struct Visit {
    count: u32,
    /// Attempts of this visit that ended.
    tried: u32,
    /// Work before the answer of a person, which the last attempt goes on with.
    before: f64,
    asked: bool,
    asked_at: Option<DateTime<Utc>>,
    /// What an answer and its check by other AIs cost so far.
    checked: Option<Option<f64>>,
}

fn same_settings(then: &Node, now: &Node) -> bool {
    then.kind == now.kind && then.config == now.config
}

impl History {
    pub fn read(db: &SqliteDb, workflow: &Workflow, now: DateTime<Utc>) -> DbResult<Self> {
        let (ids, runs) = runs_of(db, &workflow.id, now)?;
        let rows = rows_of(db, &ids)?;
        let mut history = Self {
            ids,
            ..Self::default()
        };
        let nodes: HashMap<&str, &Node> = (workflow.nodes.iter())
            .map(|node| (node.id.as_str(), node))
            .collect();
        for (index, (run, rows)) in runs.iter().zip(&rows).enumerate() {
            if !run.tested {
                history.count(run, rows);
            }
            history.steps_of(&nodes, index, run, rows);
        }
        Ok(history)
    }

    fn count(&mut self, run: &Run, rows: &[Row]) {
        match run.status.as_str() {
            "succeeded" => self.finished += 1,
            "failed" => self.failed += 1,
            "cancelled" => self.stopped += 1,
            _ => self.open += 1,
        }
        if let Some(at) = run.started_at {
            if run.piece {
                self.starts.push(at);
            }
            self.first = Some(self.first.map_or(at, |first| first.min(at)));
        }
        let mut since = None;
        let mut paused = false;
        for row in rows {
            match row.status.as_str() {
                "guardPaused" => {
                    since = row.finished_at;
                    paused = true;
                }
                "guardContinued" => self
                    .limit_waits
                    .extend(apart(since.take(), row.finished_at)),
                _ => {}
            }
        }
        self.limits.count(paused);
    }

    /// Runs that count: real ones, not tests.
    pub fn runs(&self) -> usize {
        self.finished + self.failed + self.stopped + self.open
    }

    fn steps_of(&mut self, nodes: &HashMap<&str, &Node>, index: usize, run: &Run, rows: &[Row]) {
        let mut visits: HashMap<&str, Visit> = HashMap::new();
        for row in rows.iter().filter(|row| !row.talk) {
            let Some(now) = nodes.get(row.node_id.as_str()) else {
                continue;
            };
            let then = (run.definition.as_ref()).and_then(|steps| steps.get(&row.node_id));
            // Another kind of step with the same id is another step.
            if then.is_some_and(|then| then.kind != now.kind) {
                continue;
            }
            let seen = self.steps.entry(row.node_id.clone()).or_default();
            let visit = visits.entry(row.node_id.as_str()).or_default();
            let ai = (row.by.clone())
                .or_else(|| then.and_then(|then| then.config.agent_profile_id.clone()))
                .filter(|id| now.config.agent_profile_id.as_ref() != Some(id));
            if run.tested {
                if now.kind != NodeKind::Agent {
                    continue;
                }
                let id = then.and_then(|then| then.config.agent_profile_id.clone());
                let Some(id) = id else { continue };
                let attempts = seen.tests.entry(id).or_default();
                attempt(attempts, visit, index, row);
                continue;
            }
            if matches!(row.status.as_str(), "skipped" | "cancelled" | "running") {
                continue;
            }
            if seen.runs.last() != Some(&index) {
                seen.runs.push(index);
                seen.older += usize::from(then.is_some_and(|then| !same_settings(then, now)));
            }
            if now.kind == NodeKind::Approval {
                seen.approval(visit, row);
                continue;
            }
            match row.status.as_str() {
                crate::questions::ASKING => {
                    visit.asked = true;
                    visit.asked_at = row.finished_at;
                }
                crate::questions::ANSWERED => {
                    let since = visit.asked_at.take();
                    seen.waits
                        .extend(apart(since, row.finished_at.or(row.started_at)));
                }
                "succeeded" | "failed" => {
                    if now.kind == NodeKind::Agent {
                        seen.asked.count(visit.asked);
                    }
                    if let Some(yes) = row.branch {
                        if visit.count == 0 {
                            seen.yes.count(yes);
                        } else {
                            seen.yes_again.count(yes);
                        }
                    }
                    seen.items.extend(row.items);
                }
                _ => {}
            }
            let attempts = match ai {
                Some(id) => seen.others.entry(id).or_default(),
                None => &mut seen.own,
            };
            if now.kind == NodeKind::Agent {
                attempt(attempts, visit, index, row);
            } else {
                ended(attempts, visit, index, row);
            }
        }
    }
}

/// An attempt of an AI step, with what it cost. The answer, its check by other
/// AIs and a correction are one attempt.
fn attempt(attempts: &mut Attempts, visit: &mut Visit, run: usize, row: &Row) {
    match (row.status.as_str(), &row.part) {
        ("checked", Some(_)) => {
            visit.checked = Some(match visit.checked {
                None => row.cost,
                Some(before) => before.zip(row.cost).map(|(before, cost)| before + cost),
            });
            visit.before += row.duration_ms;
        }
        ("succeeded" | "failed", Some(_)) => match visit.checked.take() {
            Some(cost) => attempts.pay(cost),
            // All of it comes from an earlier run.
            None => {
                *visit = Visit {
                    count: visit.count + 1,
                    ..Visit::default()
                };
                return;
            }
        },
        (_, Some(_)) => {}
        ("succeeded" | "failed" | "retrying" | crate::questions::ASKING, None) => {
            attempts.pay(row.cost);
        }
        _ => {}
    }
    ended(attempts, visit, run, row);
}

fn ended(attempts: &mut Attempts, visit: &mut Visit, run: usize, row: &Row) {
    match row.status.as_str() {
        crate::questions::ASKING => visit.before += row.duration_ms,
        status @ ("succeeded" | "failed" | "retrying") => {
            let first = visit.tried == 0;
            attempts.add(run, row, status != "succeeded", first, visit.before);
            visit.tried += 1;
            visit.before = 0.0;
            if status != "retrying" {
                *visit = Visit {
                    count: visit.count + 1,
                    ..Visit::default()
                };
            }
        }
        _ => {}
    }
}

impl Seen {
    fn approval(&mut self, visit: &mut Visit, row: &Row) {
        match row.status.as_str() {
            // It may ask again before the person decides.
            "paused" => {
                visit.asked = true;
                visit.asked_at = visit.asked_at.or(row.started_at);
            }
            "approved" | "rejected" => {
                let by_person = !row.by_itself;
                self.asked.count(by_person);
                if by_person {
                    self.waits.extend(apart(visit.asked_at, row.finished_at));
                    self.rejected.count(row.status == "rejected");
                }
                *visit = Visit::default();
            }
            _ => {}
        }
    }

    /// What is known of the step with one AI: in real runs, then in tests.
    pub fn with_ai(&self, profile: Option<&str>, now: Option<&str>) -> (Attempts, usize, usize) {
        let real = if profile == now {
            Some(&self.own)
        } else {
            profile.and_then(|id| self.others.get(id))
        };
        let tests = profile.and_then(|id| self.tests.get(id));
        let mut all = real.cloned().unwrap_or_default();
        let counts = (all.runs.len(), tests.map_or(0, |tests| tests.runs.len()));
        if let Some(tests) = tests {
            all.took.extend(&tests.took);
            all.took_failed.extend(&tests.took_failed);
            all.costs.extend(&tests.costs);
            all.unknown_costs += tests.unknown_costs;
            all.first.yes += tests.first.yes;
            all.first.of += tests.first.of;
            all.again.yes += tests.again.yes;
            all.again.of += tests.again.of;
        }
        (all, counts.0, counts.1)
    }
}
