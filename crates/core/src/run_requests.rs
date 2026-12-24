//! A command in a terminal asks the open app to start a run.
//!
//! The request is a row in the database that both have open, so there is no
//! socket to protect and nothing that listens. A request the app did not take
//! in time is withdrawn or expires: it never starts later by surprise.

use std::collections::HashMap;
use std::time::Duration;

use chrono::{DateTime, Utc};
use rusqlite::{params, OptionalExtension};
use serde::{Deserialize, Serialize};

use crate::db::{DbResult, SqliteDb, StoredWorkflow};
use crate::project_files::{FileRun, Helpers};
use crate::workflow::Workflow;

/// Raised when an older app could misread a request. An app that does not know
/// that another AI asks would run it as one of the person.
const VERSION: u32 = 1;
const FROM_AN_AI: u32 = 2;

pub(crate) const TABLE: &str = "CREATE TABLE IF NOT EXISTS run_requests (
   id TEXT PRIMARY KEY,
   body TEXT NOT NULL,
   expires_at INTEGER NOT NULL,
   status TEXT NOT NULL DEFAULT 'waiting',
   answer TEXT NOT NULL DEFAULT ''
 );";

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", tag = "kind")]
pub enum RunTarget {
    /// A workflow of this Orchevia, in the version that the command read. The
    /// inputs were filled in for that version.
    #[serde(rename_all = "camelCase")]
    Saved {
        id: String,
        updated_at: DateTime<Utc>,
    },
    /// The content of a workflow file, as the command read and checked it.
    /// `code` stands for it together with the files that its steps run.
    File {
        path: String,
        text: String,
        #[serde(default)]
        code: String,
    },
}

impl RunTarget {
    /// The workflow to run. The process that runs it asks for it, so a file
    /// is checked where it counts: only approved content gets through.
    pub fn workflow(&self, db: &SqliteDb) -> Result<Workflow, String> {
        let failed = |e: crate::db::DbError| e.to_string();
        match self {
            Self::Saved { id, updated_at } => chosen_version(
                db.get_workflow(id)
                    .map_err(failed)?
                    .ok_or("This workflow is no longer in Orchevia.")?,
                Some(*updated_at),
            ),
            Self::File { path, text, code } => {
                let helpers = Helpers::of(db).map_err(failed)?;
                let run = FileRun::new(path.into(), text.clone(), &helpers)?;
                if run.code() != *code {
                    return Err("A file that this workflow runs changed just before the start. Run the command again.".into());
                }
                if !run.is_approved(db).map_err(failed)? {
                    return Err("This workflow file is not trusted yet.".into());
                }
                run.register(db).map_err(failed)?;
                Ok(run.workflow)
            }
        }
    }
}

/// Confirming a shared version takes a moment. An undo or another device may
/// have saved something else since the person chose Run.
pub fn chosen_version(
    stored: StoredWorkflow,
    updated_at: Option<DateTime<Utc>>,
) -> Result<Workflow, String> {
    if updated_at.is_some_and(|chosen| chosen != stored.updated_at) {
        return Err(
            "This workflow changed just before the start. Check it, then run it again.".into(),
        );
    }
    Ok(stored.definition)
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RunRequest {
    pub target: RunTarget,
    #[serde(default)]
    pub inputs: HashMap<String, String>,
    /// Another AI asks (v1.2.0).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub started_by: Option<crate::other_ais::StartedBy>,
}

#[derive(Serialize, Deserialize)]
struct Body {
    version: u32,
    request: serde_json::Value,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum RequestState {
    Waiting,
    /// The app is starting the run.
    Taken,
    /// The id of the run.
    Started(String),
    /// Why it did not start.
    Refused(String),
    Gone,
}

fn now() -> i64 {
    Utc::now().timestamp_millis()
}

impl SqliteDb {
    /// Ask for a run. The app has `patience` to take the request.
    pub fn ask_for_run(&self, request: &RunRequest, patience: Duration) -> DbResult<String> {
        let id = uuid::Uuid::new_v4().simple().to_string();
        let body = serde_json::to_string(&Body {
            version: match request.started_by {
                Some(_) => FROM_AN_AI,
                None => VERSION,
            },
            request: serde_json::to_value(request)?,
        })?;
        let conn = self.connection()?;
        // Left by a command that was stopped before it could tidy up.
        conn.execute(
            "DELETE FROM run_requests WHERE expires_at < ?1",
            [now() - 3_600_000],
        )?;
        conn.execute(
            "INSERT INTO run_requests (id, body, expires_at) VALUES (?1, ?2, ?3)",
            params![id, body, now() + patience.as_millis() as i64],
        )?;
        Ok(id)
    }

    pub fn run_request_state(&self, id: &str) -> DbResult<RequestState> {
        let row: Option<(String, String)> = self
            .connection()?
            .query_row(
                "SELECT status, answer FROM run_requests WHERE id = ?1",
                [id],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .optional()?;
        Ok(match row {
            None => RequestState::Gone,
            Some((status, answer)) => match status.as_str() {
                "waiting" => RequestState::Waiting,
                "started" => RequestState::Started(answer),
                "refused" => RequestState::Refused(answer),
                _ => RequestState::Taken,
            },
        })
    }

    /// Take a request back. `false` when the app has taken it already.
    pub fn withdraw_run_request(&self, id: &str) -> DbResult<bool> {
        Ok(self.connection()?.execute(
            "DELETE FROM run_requests WHERE id = ?1 AND status = 'waiting'",
            [id],
        )? > 0)
    }

    /// Forget an answered request. Its inputs are in the run.
    pub fn forget_run_request(&self, id: &str) -> DbResult<()> {
        self.connection()?
            .execute("DELETE FROM run_requests WHERE id = ?1", [id])?;
        Ok(())
    }

    /// The next request for the app, which must answer it. An error is the
    /// answer to a request that this version cannot read.
    pub fn take_run_request(&self) -> DbResult<Option<(String, Result<RunRequest, String>)>> {
        let taken: Option<(String, String)> = self
            .connection()?
            .query_row(
                "UPDATE run_requests SET status = 'taken' WHERE id = (
                   SELECT id FROM run_requests WHERE status = 'waiting' AND expires_at > ?1
                   ORDER BY rowid LIMIT 1
                 ) RETURNING id, body",
                [now()],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .optional()?;
        Ok(taken.map(|(id, body)| {
            let request = serde_json::from_str::<Body>(&body)
                .ok()
                .filter(|body| [VERSION, FROM_AN_AI].contains(&body.version))
                .and_then(|body| serde_json::from_value(body.request).ok())
                .ok_or_else(|| {
                    "The open Orchevia is another version than this command. Restart Orchevia, then try again."
                        .to_string()
                });
            (id, request)
        }))
    }

    /// Tell the command the id of its run, or why there is none.
    pub fn answer_run_request(&self, id: &str, answer: &Result<String, String>) -> DbResult<()> {
        let (status, text) = match answer {
            Ok(run_id) => ("started", run_id),
            Err(reason) => ("refused", reason),
        };
        self.connection()?.execute(
            "UPDATE run_requests SET status = ?1, answer = ?2, body = '' WHERE id = ?3",
            params![status, text, id],
        )?;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const SOON: Duration = Duration::from_secs(10);

    fn request() -> RunRequest {
        RunRequest {
            target: RunTarget::Saved {
                id: "w".into(),
                updated_at: DateTime::UNIX_EPOCH,
            },
            inputs: HashMap::from([("name".into(), "value".into())]),
            started_by: None,
        }
    }

    #[test]
    fn a_request_is_taken_once_and_answered() {
        let db = SqliteDb::open_in_memory().unwrap();
        assert!(db.take_run_request().unwrap().is_none());
        let id = db.ask_for_run(&request(), SOON).unwrap();
        assert_eq!(db.run_request_state(&id).unwrap(), RequestState::Waiting);
        let (taken, body) = db.take_run_request().unwrap().unwrap();
        assert_eq!((taken.as_str(), body), (id.as_str(), Ok(request())));
        assert!(db.take_run_request().unwrap().is_none());
        assert_eq!(db.run_request_state(&id).unwrap(), RequestState::Taken);
        assert!(!db.withdraw_run_request(&id).unwrap());
        db.answer_run_request(&id, &Ok("run-1".into())).unwrap();
        assert_eq!(
            db.run_request_state(&id).unwrap(),
            RequestState::Started("run-1".into())
        );
        db.forget_run_request(&id).unwrap();
        assert_eq!(db.run_request_state(&id).unwrap(), RequestState::Gone);
    }

    #[test]
    fn a_workflow_that_changed_since_the_request_does_not_run() {
        let db = SqliteDb::open_in_memory().unwrap();
        let mut workflow = crate::workflow::sample_workflow();
        let seen = db.upsert_workflow(&workflow).unwrap();
        let target = RunTarget::Saved {
            id: seen.id,
            updated_at: seen.updated_at,
        };
        // As it arrives in the app.
        let sent = serde_json::to_string(&target).unwrap();
        assert!(sent.contains("updatedAt"), "{sent}");
        let target: RunTarget = serde_json::from_str(&sent).unwrap();
        assert_eq!(target.workflow(&db).unwrap(), workflow);
        workflow.name = "Changed".into();
        db.upsert_workflow(&workflow).unwrap();
        let refused = target.workflow(&db).unwrap_err();
        assert!(refused.contains("changed just before"), "{refused}");
    }

    #[test]
    fn withdrawn_and_late_requests_never_start() {
        let db = SqliteDb::open_in_memory().unwrap();
        let id = db.ask_for_run(&request(), SOON).unwrap();
        assert!(db.withdraw_run_request(&id).unwrap());
        db.ask_for_run(&request(), Duration::ZERO).unwrap();
        assert!(db.take_run_request().unwrap().is_none());
    }

    #[test]
    fn an_older_app_does_not_take_a_request_of_another_ai_for_one_of_the_person() {
        let db = SqliteDb::open_in_memory().unwrap();
        let mut asked = request();
        let body = |db: &SqliteDb| -> String {
            let conn = db.connection().unwrap();
            conn.query_row(
                "SELECT body FROM run_requests ORDER BY rowid DESC",
                [],
                |row| row.get(0),
            )
            .unwrap()
        };
        db.ask_for_run(&asked, SOON).unwrap();
        // As before, so that an app of 1.1 takes what a person asks for.
        assert!(body(&db).starts_with("{\"version\":1,"));
        assert!(!body(&db).contains("startedBy"));
        db.take_run_request().unwrap();
        asked.started_by = Some(crate::other_ais::StartedBy {
            app: "Claude Desktop".into(),
            ..Default::default()
        });
        db.ask_for_run(&asked, SOON).unwrap();
        assert!(body(&db).starts_with("{\"version\":2,"));
        let (_, taken) = db.take_run_request().unwrap().unwrap();
        assert_eq!(taken, Ok(asked));
    }

    #[test]
    fn a_request_of_a_newer_command_is_refused_with_advice() {
        let db = SqliteDb::open_in_memory().unwrap();
        let id = db.ask_for_run(&request(), SOON).unwrap();
        db.connection()
            .unwrap()
            .execute(
                "UPDATE run_requests SET body = replace(body, '\"version\":1', '\"version\":3')",
                [],
            )
            .unwrap();
        let (_, body) = db.take_run_request().unwrap().unwrap();
        let reason = body.unwrap_err();
        assert!(reason.contains("Restart Orchevia"));
        db.answer_run_request(&id, &Err(reason.clone())).unwrap();
        assert_eq!(
            db.run_request_state(&id).unwrap(),
            RequestState::Refused(reason)
        );
    }
}
