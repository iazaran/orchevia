//! What to tell the person when the database cannot be opened, so that they see
//! a reason and a way on instead of an app that does not start.

use std::path::Path;

use rusqlite::ErrorCode;
use serde::Serialize;

use crate::backup::{automatic_copies, AutomaticCopy};
use crate::db::DbError;

/// Mirrors `StartProblemKind` in `src/lib/start-problem.ts`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum StartProblemKind {
    /// The file is not a whole database any more.
    Damaged,
    /// The disk is full.
    NoSpace,
    /// This account may not read or change the file or its folder.
    NoAccess,
    /// Another program holds the file.
    InUse,
    Other,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StartProblem {
    pub kind: StartProblemKind,
    /// The words of the system, for a report.
    pub detail: String,
    pub version: String,
    pub database: String,
    pub copies: Vec<AutomaticCopy>,
}

impl StartProblem {
    pub fn new(db_path: &Path, error: &DbError, version: &str) -> Self {
        Self {
            kind: kind_of(error),
            detail: error.to_string(),
            version: version.to_string(),
            database: db_path.to_string_lossy().into_owned(),
            copies: automatic_copies(db_path),
        }
    }
}

fn kind_of(error: &DbError) -> StartProblemKind {
    let DbError::Sqlite(error) = error else {
        return match error {
            // The folder of the database could not be made.
            DbError::Io(_) => StartProblemKind::NoAccess,
            _ => StartProblemKind::Other,
        };
    };
    match error.sqlite_error_code() {
        Some(ErrorCode::DatabaseCorrupt | ErrorCode::NotADatabase) => StartProblemKind::Damaged,
        Some(ErrorCode::DiskFull) => StartProblemKind::NoSpace,
        Some(ErrorCode::CannotOpen | ErrorCode::PermissionDenied | ErrorCode::ReadOnly) => {
            StartProblemKind::NoAccess
        }
        Some(ErrorCode::DatabaseBusy | ErrorCode::DatabaseLocked) => StartProblemKind::InUse,
        _ => StartProblemKind::Other,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::backup;
    use crate::db::SqliteDb;
    use crate::workflow::sample_workflow;

    fn problem(path: &Path) -> StartProblem {
        let error = SqliteDb::open(path).err().unwrap();
        StartProblem::new(path, &error, "1.2.0")
    }

    #[test]
    fn a_damaged_file_goes_back_to_the_automatic_copy() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("orchevia.db");
        let db = SqliteDb::open(&path).unwrap();
        db.upsert_workflow(&sample_workflow()).unwrap();
        backup::remember_version(&db, "1.1.1");
        drop(db);
        // The update keeps a copy, and then something writes over the file.
        assert_eq!(backup::on_start(&path, "1.2.0"), Vec::<String>::new());
        std::fs::write(
            &path,
            "not a database, but long enough to look at".repeat(40),
        )
        .unwrap();

        let found = problem(&path);
        assert_eq!(found.kind, StartProblemKind::Damaged);
        assert_eq!(found.copies.len(), 1);
        assert!(!found.copies[0].before_restore);
        let age = chrono::Utc::now() - found.copies[0].made_at;
        assert!((-1..60).contains(&age.num_seconds()), "{age}");

        let copy = &found.copies[0].name;
        let summary = backup::prepare_automatic(&path, copy, "1.2.0").unwrap();
        assert_eq!(summary.workflows, 1);
        backup::confirm(&path).unwrap();
        assert_eq!(backup::on_start(&path, "1.2.0"), Vec::<String>::new());
        assert_eq!(
            SqliteDb::open(&path)
                .unwrap()
                .list_workflows()
                .unwrap()
                .len(),
            1
        );
        // The damaged file is kept too.
        let copies = backup::automatic_copies(&path);
        assert_eq!(copies.iter().filter(|copy| copy.before_restore).count(), 1);
    }

    #[test]
    fn only_a_copy_from_the_list_can_be_chosen_by_name() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("orchevia.db");
        drop(SqliteDb::open(&path).unwrap());
        std::fs::create_dir(backup::folder(&path)).unwrap();
        for name in [
            "../orchevia.db",
            "",
            "before-update-20260101-000000-abcdef.db",
        ] {
            let refused = backup::prepare_automatic(&path, name, "1.2.0");
            assert!(
                refused.unwrap_err().contains("not there any more"),
                "{name}"
            );
        }
    }

    #[test]
    fn an_empty_start_keeps_the_damaged_file() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("orchevia.db");
        let damaged = "damaged ".repeat(200);
        std::fs::write(&path, &damaged).unwrap();
        assert_eq!(problem(&path).kind, StartProblemKind::Damaged);

        let kept = backup::start_empty(&path).unwrap();
        assert!(!path.exists());
        assert_eq!(std::fs::read_to_string(&kept).unwrap(), damaged);
        for _ in 0..4 {
            assert_eq!(backup::on_start(&path, "1.2.0"), Vec::<String>::new());
            assert!(SqliteDb::open(&path)
                .unwrap()
                .list_workflows()
                .unwrap()
                .is_empty());
        }
        assert!(kept.exists());
        assert!(backup::automatic_copies(&path).is_empty());
    }

    #[test]
    fn a_full_disk_and_a_file_in_use_are_told_apart() {
        let sqlite = |code| {
            DbError::Sqlite(rusqlite::Error::SqliteFailure(
                rusqlite::ffi::Error::new(code),
                None,
            ))
        };
        assert_eq!(
            kind_of(&sqlite(rusqlite::ffi::SQLITE_FULL)),
            StartProblemKind::NoSpace
        );
        assert_eq!(
            kind_of(&sqlite(rusqlite::ffi::SQLITE_BUSY)),
            StartProblemKind::InUse
        );
        assert_eq!(
            kind_of(&sqlite(rusqlite::ffi::SQLITE_ERROR)),
            StartProblemKind::Other
        );
        assert_eq!(
            kind_of(&DbError::NotFound("x".into())),
            StartProblemKind::Other
        );
    }

    #[test]
    fn a_folder_that_cannot_be_used_is_no_access() {
        let dir = tempfile::tempdir().unwrap();
        // A folder where the file should be, and a file where the folder should be.
        assert_eq!(problem(dir.path()).kind, StartProblemKind::NoAccess);
        let file = dir.path().join("file");
        std::fs::write(&file, "").unwrap();
        assert_eq!(
            problem(&file.join("orchevia.db")).kind,
            StartProblemKind::NoAccess
        );
    }

    #[test]
    fn the_window_gets_the_names_it_expects() {
        let problem = StartProblem {
            kind: StartProblemKind::NoSpace,
            detail: "disk full".into(),
            version: "1.2.0".into(),
            database: "/data/orchevia.db".into(),
            copies: vec![AutomaticCopy {
                name: "before-update-20260105-090000-abcdef.db".into(),
                made_at: "2026-01-05T09:00:00Z".parse().unwrap(),
                before_restore: false,
            }],
        };
        assert_eq!(
            serde_json::to_value(problem).unwrap(),
            serde_json::json!({
                "kind": "noSpace", "detail": "disk full", "version": "1.2.0",
                "database": "/data/orchevia.db",
                "copies": [{
                    "name": "before-update-20260105-090000-abcdef.db",
                    "madeAt": "2026-01-05T09:00:00Z", "beforeRestore": false,
                }],
            })
        );
    }
}
