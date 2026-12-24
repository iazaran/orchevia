//! Real runs as pieces of work, from what the engine wrote down.

use super::{Ended, Piece};
use crate::claims::{Report, Verdict};
use crate::data::DataOp;
use crate::db::{DbResult, RunStatus, SqliteDb};
use crate::exact::Exact;
use crate::feedback::SATISFIED;
use crate::workflow::{Node, NodeKind, Workflow};
use chrono::{DateTime, Utc};
use rusqlite::params;
use serde_json::Value;
use std::collections::{HashMap, HashSet};
use std::rc::Rc;

struct Run {
    id: String,
    workflow_id: String,
    status: RunStatus,
    started_at: DateTime<Utc>,
    finished_at: Option<DateTime<Utc>>,
    parent: Option<String>,
    recovered: Option<String>,
}

/// What a report needs to know about a step.
#[derive(Default)]
struct Step {
    is_ai: bool,
    is_approval: bool,
    /// It lets only new items through.
    is_new: bool,
    /// What a check of facts lets pass.
    pass: Vec<Verdict>,
}

struct Row {
    node_id: String,
    status: String,
    about: Value,
    exact: Option<Exact>,
    /// It gave out nothing.
    empty: bool,
}

/// The real runs of this computer. Practice and tests are none of them.
pub(crate) struct Reader<'a> {
    db: &'a SqliteDb,
    runs: Vec<Run>,
    /// Providers whose steps have no price of their own.
    covered: Vec<String>,
}

type Steps = HashMap<String, Step>;

fn time(text: Option<String>) -> Option<DateTime<Utc>> {
    text?.parse().ok()
}

fn step_of(node: &Node) -> Step {
    let data = node.config.data.as_ref();
    Step {
        is_ai: node.kind == NodeKind::Agent,
        is_approval: node.kind == NodeKind::Approval,
        is_new: data.is_some_and(|data| {
            (data.changes.iter()).any(|change| matches!(change, DataOp::New { .. }))
        }),
        pass: (data.and_then(|data| data.check()))
            .map(|check| check.pass.clone())
            .unwrap_or_default(),
    }
}

/// Runs that go on with each other are one piece of work: the first run of
/// each. The run before can be gone, or may not count.
fn same_piece<'a>(
    runs: impl IntoIterator<Item = (&'a str, Option<&'a str>)>,
) -> HashMap<&'a str, &'a str> {
    let before: HashMap<&str, Option<&str>> = runs.into_iter().collect();
    (before.keys())
        .map(|id| {
            let mut first = *id;
            let mut seen = HashSet::from([first]);
            while let Some(Some(earlier)) = before.get(first) {
                if !before.contains_key(earlier) || !seen.insert(earlier) {
                    break;
                }
                first = earlier;
            }
            (*id, first)
        })
        .collect()
}

impl<'a> Reader<'a> {
    pub fn new(db: &'a SqliteDb) -> DbResult<Self> {
        let covered = crate::budget::covered(db);
        let conn = db.connection()?;
        let mut found = conn.prepare(
            "SELECT id, workflow_id, status, started_at, finished_at, parent_run_id,
                    CASE WHEN json_valid(execution_json)
                         THEN json_extract(execution_json, '$.recoveredFrom') END
             FROM runs WHERE trial_id IS NULL
              AND NOT (json_valid(execution_json) AND (
                   COALESCE(json_extract(execution_json, '$.options.dryRun'), 0)
                   OR COALESCE(json_extract(execution_json, '$.options.rehearsal'), 0)))
             ORDER BY started_at, rowid",
        )?;
        let rows = found.query_map([], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, String>(2)?,
                row.get::<_, Option<String>>(3)?,
                row.get::<_, Option<String>>(4)?,
                row.get::<_, Option<String>>(5)?,
                row.get::<_, Option<String>>(6)?,
            ))
        })?;
        let mut runs = Vec::new();
        for row in rows {
            let (id, workflow_id, status, started_at, finished_at, parent, recovered) = row?;
            // An unreadable start belongs to no period.
            let Some(started_at) = time(started_at) else {
                continue;
            };
            runs.push(Run {
                id,
                workflow_id,
                status: RunStatus::parse_status(&status),
                started_at,
                finished_at: time(finished_at),
                parent,
                recovered,
            });
        }
        drop(found);
        drop(conn);
        Ok(Self { db, runs, covered })
    }

    /// The pieces of work that began in a period, oldest first.
    pub fn pieces(
        &self,
        from: DateTime<Utc>,
        to: DateTime<Utc>,
        workflow_ids: &[String],
    ) -> DbResult<Vec<Piece>> {
        let top = || self.runs.iter().filter(|run| run.parent.is_none());
        let first = same_piece(top().map(|run| (&*run.id, run.recovered.as_deref())));
        let mut below: HashMap<&str, Vec<&Run>> = HashMap::new();
        for run in &self.runs {
            if let Some(parent) = &run.parent {
                below.entry(parent).or_default().push(run);
            }
        }
        let mut together: HashMap<&str, Vec<&Run>> = HashMap::new();
        for run in top() {
            let id = first.get(&*run.id).copied().unwrap_or(&run.id);
            together.entry(id).or_default().push(run);
        }
        let mut read = Definitions::default();
        let mut pieces = Vec::new();
        for run in top() {
            let Some(own) = together.get(&*run.id) else {
                continue;
            };
            let chosen = workflow_ids.is_empty() || workflow_ids.contains(&run.workflow_id);
            if !chosen || run.started_at < from || run.started_at >= to {
                continue;
            }
            pieces.push(self.piece(own, &below, &mut read)?);
        }
        Ok(pieces)
    }

    fn piece(
        &self,
        own: &[&Run],
        below: &HashMap<&str, Vec<&Run>>,
        read: &mut Definitions,
    ) -> DbResult<Piece> {
        let (Some(first), Some(last)) = (own.first(), own.last()) else {
            return Ok(Piece::default());
        };
        let mut piece = Piece {
            run_id: last.id.clone(),
            earlier: (own.iter().rev().skip(1).rev())
                .map(|run| run.id.clone())
                .collect(),
            workflow_id: first.workflow_id.clone(),
            started_at: first.started_at,
            finished_at: last.finished_at,
            ended: match last.status {
                RunStatus::Succeeded => Ended::Finished,
                RunStatus::Failed => Ended::Failed,
                RunStatus::Cancelled => Ended::Stopped,
                _ => Ended::Open,
            },
            ..Piece::default()
        };
        // The same fact in two rounds of a draft is one.
        let mut facts: HashSet<(String, String)> = HashSet::new();
        for run in own {
            let mut seen: HashSet<&str> = HashSet::new();
            let mut next: Vec<&Run> = vec![run];
            while let Some(one) = next.pop() {
                if !seen.insert(&one.id) {
                    continue;
                }
                next.extend(below.get(&*one.id).into_iter().flatten().copied());
                let steps = read.of(self.db, &one.id)?;
                let rows = self.rows(&one.id)?;
                self.count(&mut piece, &mut facts, &one.id, &steps, &rows)?;
                if one.id == last.id && piece.ended == Ended::Finished {
                    piece.ended = how_it_ended(&steps, &rows);
                }
            }
        }
        let all = u32::try_from(facts.len()).unwrap_or(u32::MAX);
        piece.facts = all.saturating_sub(piece.let_through);
        Ok(piece)
    }

    fn rows(&self, run_id: &str) -> DbResult<Vec<Row>> {
        let conn = self.db.connection()?;
        let mut found = conn.prepare_cached(
            "SELECT node_id, status, trim(substr(stdout, 1, 40), char(9, 10, 13, 32)) IN ('', '[]'),
                    json_extract(structured_json, '$.simulated', '$.notDispatched', '$.stored',
                                 '$.sent', '$.agentUsage', '$.recordsKept', '$.facts.report'),
                    json_type(structured_json, '$.reusedFrom') IS NOT NULL,
                    json_type(structured_json, '$.rehearsed') IS NOT NULL,
                    json_type(structured_json, '$.standing') = 'object',
                    CASE WHEN status IN ('approved', 'rejected')
                         THEN json_extract(structured_json, '$.exact') END
             FROM node_results WHERE run_id = ?1 AND json_valid(structured_json) ORDER BY id",
        )?;
        let rows = found.query_map([run_id], |row| {
            let about: String = row.get(3)?;
            let about: Value = serde_json::from_str(&about).unwrap_or_default();
            let yes = |at: usize| about[at] == true || about[at] == 1;
            // An answer that came from an earlier run counts there.
            let real = !yes(0) && !yes(1) && !row.get::<_, bool>(4)? && !row.get::<_, bool>(5)?;
            // Nobody was asked.
            let by_itself = yes(3) || row.get::<_, Option<bool>>(6)?.unwrap_or(false);
            let exact: Option<String> = row.get(7)?;
            let one = Row {
                node_id: row.get(0)?,
                status: if by_itself {
                    "byItself".into()
                } else {
                    row.get(1)?
                },
                empty: row.get(2)?,
                exact: exact.and_then(|text| serde_json::from_str(&text).ok()),
                about,
            };
            Ok(real.then_some(one))
        })?;
        Ok(rows
            .filter_map(Result::transpose)
            .collect::<Result<_, _>>()?)
    }

    fn pay(&self, piece: &mut Piece, row: &Row, is_ai: bool) {
        let usage = &row.about[4];
        let tried = matches!(
            &*row.status,
            "succeeded" | "failed" | "retrying" | "cancelled" | "checked" | "asking"
        );
        let stored = row.about[2] == true || row.about[2] == 1;
        if !tried || stored || !(is_ai || usage.is_object()) {
            return;
        }
        let provider = match usage["adapter"].as_str() {
            Some("custom") | None => usage["planProvider"].as_str().unwrap_or_default(),
            Some(adapter) => adapter,
        };
        if self.covered.iter().any(|covered| covered == provider) {
            piece.on_plan += 1;
            return;
        }
        match (usage["reported_cost_usd"].as_f64()).filter(|usd| usd.is_finite() && *usd >= 0.0) {
            Some(usd) => piece.cost_usd += usd,
            None => piece.unknown_costs += 1,
        }
    }

    fn count(
        &self,
        piece: &mut Piece,
        facts: &mut HashSet<(String, String)>,
        run_id: &str,
        steps: &Steps,
        rows: &[Row],
    ) -> DbResult<()> {
        let nothing = Step::default();
        let many = |value: &Value| {
            let count = value.as_u64().unwrap_or_default();
            u32::try_from(count).unwrap_or(u32::MAX)
        };
        let mut tried: HashSet<&str> = HashSet::new();
        let mut twice = false;
        for row in rows {
            let step = steps.get(&row.node_id).unwrap_or(&nothing);
            twice |= !tried.insert(&row.node_id);
            self.pay(piece, row, step.is_ai);
            let kept = &row.about[5];
            piece.duplicates += many(&kept["alreadyThere"]);
            piece.looks += many(&kept["toReview"]);
            if let Ok(report) = serde_json::from_value::<Report>(row.about[6].clone()) {
                let problems = report.problems(&step.pass).into_iter();
                facts.extend(problems.map(|problem| (row.node_id.clone(), problem.key)));
            }
            match &*row.status {
                "approved" | "rejected" => {
                    piece.looks += 1;
                    piece.rejected += u32::from(row.status == "rejected");
                    let actions = row.exact.iter().flat_map(|exact| &exact.actions);
                    for action in actions {
                        piece.reworded += u32::from(action.edited);
                        let allowed = action.checks.iter().map(|check| check.allowed.len());
                        let allowed = u32::try_from(allowed.sum::<usize>()).unwrap_or(u32::MAX);
                        piece.let_through += allowed;
                    }
                }
                crate::questions::ANSWERED => piece.looks += 1,
                _ => {}
            }
        }
        let asked = self.corrections(run_id)?;
        piece.looks += asked.0;
        piece.corrections += asked.1;
        // Only a step with a second result can have repaired something.
        if twice {
            let repaired = crate::evidence::repaired(self.db, run_id)?;
            piece.repaired += u32::try_from(repaired).unwrap_or(u32::MAX);
        }
        Ok(())
    }

    /// What people said about the result of a run, and how much of that asked
    /// for a change.
    fn corrections(&self, run_id: &str) -> DbResult<(u32, u32)> {
        let conn = self.db.connection()?;
        let mut found = conn.prepare_cached(
            "SELECT COUNT(*), COALESCE(SUM(status <> ?2), 0) FROM run_feedback
             WHERE run_id = ?1 AND carried_from IS NULL",
        )?;
        Ok(found.query_row(params![run_id, SATISFIED], |row| {
            Ok((row.get(0)?, row.get(1)?))
        })?)
    }

    /// The name that a workflow has now, or had in a run.
    pub fn name_of(&self, workflow_id: &str, run_id: Option<&str>) -> String {
        let now = self.db.get_workflow(workflow_id).ok().flatten();
        let then = || Some(self.db.get_run_workflow(run_id?).ok()??.name);
        now.map(|workflow| workflow.name)
            .or_else(then)
            .unwrap_or_else(|| workflow_id.to_string())
    }

    /// How many versions of the workflow these runs used. Moving a step on the
    /// page makes no other version.
    pub fn versions(&self, pieces: &[Piece]) -> DbResult<usize> {
        let mut seen = HashSet::new();
        for piece in pieces {
            if let Some(workflow) = self.db.get_run_workflow(&piece.run_id)? {
                let steps: Vec<_> = (workflow.nodes.iter())
                    .map(|node| (&node.id, node.kind, &node.config))
                    .collect();
                let ways: Vec<_> = (workflow.edges.iter())
                    .map(|edge| (&edge.source, &edge.target, &edge.label))
                    .collect();
                seen.insert(serde_json::to_string(&(steps, ways))?);
            }
        }
        Ok(seen.len())
    }
}

/// A run that reached its end did not always do a piece of work.
fn how_it_ended(steps: &Steps, rows: &[Row]) -> Ended {
    let last: HashMap<&str, &Row> = rows.iter().map(|row| (&*row.node_id, row)).collect();
    let of = |wanted: fn(&Step) -> bool| {
        let last = last.iter();
        last.filter(move |(id, _)| steps.get(**id).is_some_and(wanted))
            .map(|(_, row)| *row)
            .collect::<Vec<_>>()
    };
    if (of(|step| step.is_approval).iter()).any(|row| row.status == "rejected") {
        return Ended::Declined;
    }
    let new: Vec<&Row> = (of(|step| step.is_new).into_iter())
        .filter(|row| row.status == "succeeded")
        .collect();
    if !new.is_empty() && new.iter().all(|row| row.empty) {
        return Ended::Nothing;
    }
    Ended::Finished
}

/// Most runs have the same copy of the workflow: read it once.
#[derive(Default)]
struct Definitions {
    read: HashMap<String, Rc<Steps>>,
}

impl Definitions {
    fn of(&mut self, db: &SqliteDb, run_id: &str) -> DbResult<Rc<Steps>> {
        let text: Option<String> = {
            let conn = db.connection()?;
            let mut found = conn.prepare_cached(
                "SELECT COALESCE(r.workflow_definition, w.definition) FROM runs r
                 LEFT JOIN workflows w ON w.id = r.workflow_id WHERE r.id = ?1",
            )?;
            found.query_row([run_id], |row| row.get(0))?
        };
        let steps = self.read.entry(text.unwrap_or_default());
        Ok(Rc::clone(steps.or_insert_with_key(|text| {
            let workflow = serde_json::from_str::<Workflow>(text).ok();
            let nodes = workflow.into_iter().flat_map(|workflow| workflow.nodes);
            Rc::new(
                nodes
                    .map(|node| (node.id.clone(), step_of(&node)))
                    .collect(),
            )
        })))
    }
}
