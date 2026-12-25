//! What an import from another program kept, and what the person still has to
//! do (v1.2.0). The app writes the report when it reads the file
//! (`src/lib/import-report.ts`); it stays with the workflow until that one is
//! deleted. Every text in it comes from the file: it is only shown.

use crate::db::{DbError, DbResult, SqliteDb};
use chrono::Utc;
use rusqlite::{params, OptionalExtension};
use serde::{Deserialize, Serialize};

pub(crate) const TABLE: &str = "CREATE TABLE IF NOT EXISTS workflow_imports (
   workflow_id TEXT PRIMARY KEY REFERENCES workflows(id) ON DELETE CASCADE,
   report TEXT NOT NULL,
   updated_at TEXT NOT NULL
 );";

/// The only form so far. A later one gets another number.
const VERSION: u32 = 1;
const MAX_BYTES: usize = 2_000_000;
const MAX_LINES: usize = 2_000;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum LineResult {
    Same,
    Different,
    /// The person has to choose a key, an account, an app or an AI again.
    Connect,
    Unsupported,
}

/// One node, or one setting of the whole workflow.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportLine {
    pub id: String,
    /// `node` or `workflow`.
    pub part: String,
    pub name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub kind: Option<String>,
    /// The steps that it became.
    #[serde(default)]
    pub steps: Vec<String>,
    pub result: LineResult,
    #[serde(default)]
    pub notes: Vec<String>,
    /// How its output compares with the one of the step. Only the app reads it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub gives: Option<serde_json::Value>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub apart: Option<String>,
    /// The person has dealt with it.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub done: bool,
}

/// Mirrors `ImportReport` in `src/lib/import-report.ts`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportReport {
    pub version: u32,
    /// The program that the file comes from.
    pub source: String,
    pub name: String,
    pub at: String,
    pub lines: Vec<ImportLine>,
    /// How it started there. These are proposals: nothing here starts a run.
    #[serde(default)]
    pub starts: Vec<serde_json::Value>,
    #[serde(default)]
    pub inputs: Vec<serde_json::Value>,
}

impl SqliteDb {
    /// The report of an imported workflow. One that this version cannot read is
    /// none, so that the workflow still opens.
    pub fn import_report(&self, workflow_id: &str) -> DbResult<Option<ImportReport>> {
        let text: Option<String> = self
            .connection()?
            .query_row(
                "SELECT report FROM workflow_imports WHERE workflow_id = ?1",
                [workflow_id],
                |row| row.get(0),
            )
            .optional()?;
        Ok(text
            .and_then(|text| serde_json::from_str::<ImportReport>(&text).ok())
            .filter(|report| report.version == VERSION))
    }

    pub fn save_import_report(&self, workflow_id: &str, report: &ImportReport) -> DbResult<()> {
        let refuse = |problem: &str| Err(DbError::Refused(problem.into()));
        if report.version != VERSION {
            return refuse("This report comes from a newer Orchevia. Update this one first.");
        }
        let text = serde_json::to_string(report)?;
        if report.lines.len() > MAX_LINES || text.len() > MAX_BYTES {
            return refuse("The report of this import is too long to keep.");
        }
        if self.get_workflow(workflow_id)?.is_none() {
            return refuse("This workflow was deleted.");
        }
        self.connection()?.execute(
            "INSERT INTO workflow_imports (workflow_id, report, updated_at)
             VALUES (?1, ?2, ?3)
             ON CONFLICT(workflow_id) DO UPDATE SET report = excluded.report,
                                                    updated_at = excluded.updated_at",
            params![workflow_id, text, Utc::now().to_rfc3339()],
        )?;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::workflow::Workflow;
    use serde_json::json;

    fn report() -> ImportReport {
        serde_json::from_value(json!({
            "version": 1, "source": "n8n", "name": "Orders", "at": "2026-12-24T09:00:00.000Z",
            "lines": [
                { "id": "n1", "part": "node", "name": "Slack", "kind": "Slack",
                  "steps": ["slack"], "result": "connect",
                  "notes": ["Choose who gets this message."],
                  "gives": { "as": "text", "fields": ["message.text"], "chat": "slack" } },
                { "id": "w2", "part": "workflow", "name": "Static data", "steps": [],
                  "result": "unsupported", "notes": [] }
            ],
            "starts": [{ "line": "n1", "start": { "by": "event", "kind": "newMail" } }],
            "inputs": [{ "input": "id", "node": "Webhook", "field": "body.id" }]
        }))
        .unwrap()
    }

    fn with_workflow() -> (SqliteDb, Workflow) {
        let db = SqliteDb::open_in_memory().unwrap();
        let workflow = Workflow::new("wf-1", "Orders");
        db.upsert_workflow(&workflow).unwrap();
        (db, workflow)
    }

    #[test]
    fn a_report_stays_with_its_workflow_and_goes_with_it() {
        let (db, workflow) = with_workflow();
        assert_eq!(db.import_report(&workflow.id).unwrap(), None);
        let mut kept = report();
        db.save_import_report(&workflow.id, &kept).unwrap();
        assert_eq!(db.import_report(&workflow.id).unwrap(), Some(kept.clone()));
        kept.lines[0].done = true;
        db.save_import_report(&workflow.id, &kept).unwrap();
        assert!(db.import_report(&workflow.id).unwrap().unwrap().lines[0].done);
        db.delete_workflow(&workflow.id).unwrap();
        assert_eq!(db.import_report(&workflow.id).unwrap(), None);
    }

    #[test]
    fn a_report_that_does_not_fit_is_refused_with_a_reason() {
        let (db, workflow) = with_workflow();
        let gone = db.save_import_report("wf-other", &report()).unwrap_err();
        assert_eq!(gone.to_string(), "This workflow was deleted.");
        let mut newer = report();
        newer.version = 2;
        let error = db.save_import_report(&workflow.id, &newer).unwrap_err();
        assert!(error.to_string().contains("newer Orchevia"), "{error}");
        let mut long = report();
        long.lines[0].notes = vec!["x".repeat(MAX_BYTES)];
        let error = db.save_import_report(&workflow.id, &long).unwrap_err();
        assert!(error.to_string().contains("too long to keep"), "{error}");
        assert_eq!(db.import_report(&workflow.id).unwrap(), None);
    }

    #[test]
    fn a_report_that_nobody_can_read_does_not_break_the_workflow() {
        let (db, workflow) = with_workflow();
        for text in [
            "",
            "[]",
            r#"{"version":9,"source":"n8n","name":"","at":"","lines":[]}"#,
        ] {
            db.connection()
                .unwrap()
                .execute(
                    "INSERT OR REPLACE INTO workflow_imports VALUES (?1, ?2, '')",
                    [workflow.id.as_str(), text],
                )
                .unwrap();
            assert_eq!(db.import_report(&workflow.id).unwrap(), None, "{text}");
        }
    }
}
