//! The result a run ends with, for reports outside the app's own window.

use crate::db::StoredNodeResult;
use crate::workflow::Workflow;

/// Stands before every report of a dry run, in the app or outside it
/// (`DRY_RUN_NOTE` in `run-report.ts`; `src/test/final-result.json` pins both).
pub const DRY_RUN_NOTE: &str = "**Dry run. These results are simulated.**";

/// The same for a rehearsal (`REHEARSAL_NOTE`).
pub const REHEARSAL_NOTE: &str = "**Rehearsal. Nothing was sent or changed.**";

/// The text of a report that leaves the app, marked with the note of its run.
pub fn shared_text(text: &str, note: Option<&str>) -> String {
    match note {
        Some(note) if !text.trim().is_empty() => format!("{note}\n\n{text}"),
        _ => text.to_string(),
    }
}

/// Mirrors reportResult in src/lib/run-report.ts. Only the final selected
/// result is eligible. Error streams and tool events are never attached.
pub fn report<'a>(w: &Workflow, rows: &'a [StoredNodeResult]) -> Option<&'a str> {
    ends(w, rows)
        .find(|r| !crate::rehearsal::has_no_answer(r))
        .map(|r| r.stdout.as_str())
}

/// The row that the run ended with, also when a rehearsal does not know its
/// answer.
pub(crate) fn end<'a>(w: &Workflow, rows: &'a [StoredNodeResult]) -> Option<&'a StoredNodeResult> {
    ends(w, rows).next()
}

/// The results with words of the steps that lead to the end, the last one first.
fn ends<'a>(
    w: &Workflow,
    rows: &'a [StoredNodeResult],
) -> impl Iterator<Item = &'a StoredNodeResult> {
    let finals: std::collections::HashSet<String> = (crate::nested::final_steps(w).into_iter())
        .map(str::to_string)
        .collect();
    rows.iter().rev().filter(move |r| {
        r.status == "succeeded" && !r.stdout.trim().is_empty() && finals.contains(&r.node_id)
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::{NewNodeResult, RunStatus, SqliteDb};
    use std::collections::HashMap;

    #[test]
    fn a_dry_run_says_so_like_the_app() {
        let fixture: serde_json::Value =
            serde_json::from_str(include_str!("../../../src/test/final-result.json")).unwrap();
        assert_eq!(fixture["dryRunNote"], DRY_RUN_NOTE);
        assert_eq!(fixture["rehearsalNote"], REHEARSAL_NOTE);
        let mut options = crate::run_controls::RunOptions::default();
        assert_eq!(shared_text("Done.", options.note()), "Done.");
        options.rehearsal = true;
        assert_eq!(
            shared_text("Done.", options.note()),
            format!("{REHEARSAL_NOTE}\n\nDone.")
        );
        options.dry_run = true;
        assert_eq!(
            shared_text("Done.", options.note()),
            format!("{DRY_RUN_NOTE}\n\nDone.")
        );
        assert_eq!(shared_text(" \n", options.note()), " \n");
    }

    #[test]
    fn the_end_is_the_same_one_as_in_the_app() {
        let fixture: serde_json::Value =
            serde_json::from_str(include_str!("../../../src/test/final-result.json")).unwrap();
        let workflow: Workflow = serde_json::from_value(fixture["workflow"].clone()).unwrap();
        for (number, case) in fixture["ends"].as_array().unwrap().iter().enumerate() {
            let db = SqliteDb::open_in_memory().unwrap();
            db.upsert_workflow(&workflow).unwrap();
            db.create_run_with_workflow("r", &workflow, &HashMap::new())
                .unwrap();
            for row in case["rows"].as_array().unwrap() {
                let text = |name: &str| row[name].as_str().unwrap();
                db.record_node_result(NewNodeResult {
                    stdout: text("stdout"),
                    ..NewNodeResult::simple("r", text("nodeId"), text("status"), Some(0), None)
                })
                .unwrap();
            }
            let rows = db.list_node_results("r").unwrap();
            let end = end(&workflow, &rows).map(|end| end.id);
            let at = rows.iter().position(|row| Some(row.id) == end);
            let wanted = case["end"].as_u64().map(|at| at as usize);
            assert_eq!(at, wanted, "{number}: {}", case["name"]);
        }
    }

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
