//! Invented past runs for tests: a real test database with rows as the engine
//! writes them.

use crate::db::SqliteDb;
use crate::run_controls::RunExecution;
use crate::workflow::Workflow;
use chrono::{DateTime, Duration, Utc};
use rusqlite::params;
use serde_json::{json, Value};
use std::collections::HashMap;

/// A row of a run: the step, how it ended, and from when to when in
/// milliseconds after the start of the run.
pub(crate) type Line<'a> = (&'a str, &'a str, i64, i64, Value);

pub(crate) fn at(text: &str) -> DateTime<Utc> {
    text.parse().unwrap()
}

pub(crate) fn workflow(id: &str, nodes: Value, edges: Value) -> Workflow {
    let nodes: Vec<Value> = (nodes.as_array().unwrap().iter())
        .map(|node| {
            let mut node = node.clone();
            node["position"] = json!({"x": 0, "y": 0});
            if node["config"].is_null() {
                node["config"] = json!({});
            }
            node
        })
        .collect();
    let edges: Vec<Value> = (edges.as_array().unwrap().iter())
        .map(|edge| {
            let (source, target) = (&edge[0], &edge[1]);
            let id = format!("{}-{}", source.as_str().unwrap(), target.as_str().unwrap());
            let mut one = json!({"id": id, "source": source, "target": target});
            if let Some(label) = edge[2].as_str() {
                one["id"] = json!(format!("{id}-{label}"));
                one["label"] = json!(label);
            }
            one
        })
        .collect();
    serde_json::from_value(json!({
        "schemaVersion": 6, "id": id, "name": id, "nodes": nodes, "edges": edges,
    }))
    .unwrap()
}

pub(crate) struct Past<'a> {
    pub db: &'a SqliteDb,
    pub workflow: &'a Workflow,
    pub execution: RunExecution,
}

impl<'a> Past<'a> {
    pub fn of(db: &'a SqliteDb, workflow: &'a Workflow) -> Self {
        if db.get_workflow(&workflow.id).unwrap().is_none() {
            db.upsert_workflow(workflow).unwrap();
        }
        Self {
            db,
            workflow,
            execution: RunExecution::default(),
        }
    }

    pub fn with(mut self, execution: RunExecution) -> Self {
        self.execution = execution;
        self
    }

    pub fn run(&self, id: &str, status: &str, began: DateTime<Utc>, lines: &[Line]) {
        (self.db)
            .create_run_with_execution(id, self.workflow, &HashMap::new(), &self.execution)
            .unwrap();
        let time = |ms: i64| (began + Duration::milliseconds(ms)).to_rfc3339();
        let conn = self.db.connection().unwrap();
        let end = lines.iter().map(|line| line.3).max().unwrap_or(0);
        let over = !matches!(status, "running");
        conn.execute(
            "UPDATE runs SET status = ?2, started_at = ?3, finished_at = ?4 WHERE id = ?1",
            params![id, status, time(0), over.then(|| time(end))],
        )
        .unwrap();
        for (node, status, from, to, about) in lines {
            conn.execute(
                "INSERT INTO node_results (run_id, node_id, status, started_at, finished_at, duration_ms, structured_json)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
                params![id, node, status, time(*from), time(*to), to - from, about.to_string()],
            )
            .unwrap();
        }
    }
}

/// What an AI step says about its cost.
pub(crate) fn paid(usd: f64) -> Value {
    json!({"agentUsage": {"adapter": "claude", "reported_cost_usd": usd}})
}

/// The same shape with the same numbers, but for the last digits.
#[track_caller]
pub(crate) fn same(found: &Value, wanted: &Value, path: &str) {
    match (found, wanted) {
        (Value::Number(a), Value::Number(b)) => {
            let (a, b) = (a.as_f64().unwrap(), b.as_f64().unwrap());
            assert!(
                (a - b).abs() <= 1e-6 * a.abs().max(b.abs()).max(1e-6),
                "{path}: {a} {b}"
            );
        }
        (Value::Object(a), Value::Object(b)) => {
            let keys = |map: &serde_json::Map<String, Value>| -> Vec<String> {
                map.keys().cloned().collect()
            };
            assert_eq!(keys(a), keys(b), "{path}");
            for (key, value) in a {
                same(value, &b[key], &format!("{path}.{key}"));
            }
        }
        (Value::Array(a), Value::Array(b)) => {
            assert_eq!(a.len(), b.len(), "{path}");
            for (index, value) in a.iter().enumerate() {
                same(value, &b[index], &format!("{path}[{index}]"));
            }
        }
        _ => assert_eq!(found, wanted, "{path}"),
    }
}
