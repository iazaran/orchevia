//! The result a run ends with, for reports outside the app's own window.

use std::collections::{HashMap, HashSet};

use crate::db::StoredNodeResult;
use crate::workflow::{NodeKind, Workflow};

/// Mirrors reportResult in src/lib/run-report.ts. Only the final selected
/// result is eligible. Error streams and tool events are never attached.
pub fn report<'a>(w: &Workflow, rows: &'a [StoredNodeResult]) -> Option<&'a str> {
    let routing = |k| {
        matches!(
            k,
            NodeKind::Start | NodeKind::Condition | NodeKind::Approval | NodeKind::End
        )
    };
    let nodes: HashMap<_, _> = w.nodes.iter().map(|n| (n.id.as_str(), n.kind)).collect();
    let mut queue: Vec<_> = w
        .nodes
        .iter()
        .filter(|n| n.kind == NodeKind::End)
        .map(|n| n.id.as_str())
        .collect();
    let mut seen = HashSet::new();
    let mut finals = HashSet::new();
    while let Some(target) = queue.pop() {
        if !seen.insert(target) {
            continue;
        }
        for e in w.edges.iter().filter(|e| e.target == target) {
            if let Some(&kind) = nodes.get(e.source.as_str()) {
                if routing(kind) {
                    queue.push(&e.source);
                } else {
                    finals.insert(e.source.as_str());
                }
            }
        }
    }
    for r in rows.iter().rev() {
        let Some(&kind) = nodes.get(r.node_id.as_str()) else {
            continue;
        };
        if routing(kind)
            || r.node_id.starts_with("__")
            || r.stdout.trim().is_empty()
            || r.status != "succeeded"
        {
            continue;
        }
        if finals.contains(r.node_id.as_str()) {
            return Some(&r.stdout);
        }
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::{NewNodeResult, RunStatus, SqliteDb};

    #[test]
    fn the_report_is_the_last_result_that_leads_to_the_end() {
        let workflow: Workflow = serde_json::from_value(serde_json::json!({
            "schemaVersion": crate::CURRENT_SCHEMA_VERSION, "id": "w", "name": "W",
            "nodes": [
                {"id":"s","type":"start","position":{"x":0,"y":0},"config":{}},
                {"id":"a","type":"command","position":{"x":0,"y":0},"config":{"executable":"true"}},
                {"id":"b","type":"command","position":{"x":0,"y":0},"config":{"executable":"true"}},
                {"id":"ok","type":"approval","position":{"x":0,"y":0},"config":{}},
                {"id":"e","type":"end","position":{"x":0,"y":0},"config":{}}
            ],
            "edges": [
                {"id":"1","source":"s","target":"a"},{"id":"2","source":"a","target":"b"},
                {"id":"3","source":"b","target":"ok"},{"id":"4","source":"ok","target":"e"}
            ]
        }))
        .unwrap();
        let db = SqliteDb::open_in_memory().unwrap();
        db.upsert_workflow(&workflow).unwrap();
        db.create_run_with_workflow("r", &workflow, &HashMap::new())
            .unwrap();
        let add = |node, status, stdout| {
            db.record_node_result(NewNodeResult {
                stdout,
                ..NewNodeResult::simple("r", node, status, Some(0), None)
            })
            .unwrap();
        };
        add("a", "succeeded", "first");
        assert_eq!(report(&workflow, &db.list_node_results("r").unwrap()), None);
        add("b", "succeeded", "second");
        add("ok", "approved", "a note");
        db.finish_run("r", RunStatus::Succeeded).unwrap();
        assert_eq!(
            report(&workflow, &db.list_node_results("r").unwrap()),
            Some("second")
        );
    }
}
