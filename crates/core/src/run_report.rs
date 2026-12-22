//! The result a run ends with, for reports outside the app's own window.

use crate::db::StoredNodeResult;
use crate::workflow::Workflow;

/// Mirrors reportResult in src/lib/run-report.ts. Only the final selected
/// result is eligible. Error streams and tool events are never attached.
pub fn report<'a>(w: &Workflow, rows: &'a [StoredNodeResult]) -> Option<&'a str> {
    let finals = crate::nested::final_steps(w);
    rows.iter()
        .rev()
        .find(|r| {
            r.status == "succeeded"
                && !r.stdout.trim().is_empty()
                && finals.contains(r.node_id.as_str())
        })
        .map(|r| r.stdout.as_str())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::{NewNodeResult, RunStatus, SqliteDb};
    use std::collections::HashMap;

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
