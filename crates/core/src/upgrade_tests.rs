//! Databases that older versions wrote (`fixtures/databases`), opened by this
//! one: nothing is lost, the work goes on, and an interrupted start does no harm.
//! 1.1.0 and 1.1.1 have the same tables.

use super::*;
use crate::engine::{CancellationRegistry, Engine};
use crate::ownership::{open_for_app, Process};
use crate::{backup, keys, updates};
use std::path::PathBuf;
use std::time::Duration;

const V1_0_2: &str = include_str!("fixtures/databases/1.0.2.sql");
const V1_1_1: &str = include_str!("fixtures/databases/1.1.1.sql");

/// Every released version with other tables or another way to say its name.
fn older() -> [(&'static str, String); 3] {
    [
        ("1.0.2", V1_0_2.to_string()),
        ("1.1.0", V1_1_1.replace("'1.1.1'", "'1.1.0'")),
        ("1.1.1", V1_1_1.to_string()),
    ]
}

/// The database of a person, with their files in a folder that exists here.
fn write(folder: &Path, sql: &str) -> PathBuf {
    let files = folder.join("files");
    std::fs::create_dir_all(&files).unwrap();
    let name = serde_json::to_string(&files.to_string_lossy()).unwrap();
    let path = folder.join("orchevia.db");
    let conn = Connection::open(&path).unwrap();
    conn.pragma_update(None, "journal_mode", "WAL").unwrap();
    // The rows are in the order of the tables, not of what they refer to.
    conn.pragma_update(None, "foreign_keys", "OFF").unwrap();
    conn.execute_batch(&sql.replace("{{folder}}", &name[1..name.len() - 1]))
        .unwrap();
    path
}

/// The app as it starts.
fn start(path: &Path) -> Arc<SqliteDb> {
    // A program that another test starts holds the lock for a moment.
    let process = Arc::new(Process::app(path, Duration::from_secs(10)).unwrap());
    let version = updates::current_version();
    let (db, notes) = open_for_app(path, Some(process), version, Duration::ZERO).unwrap();
    assert_eq!(notes, Vec::<String>::new());
    Arc::new(db)
}

/// Every table with its rows, and every index, as text.
fn contents(db: &SqliteDb) -> Vec<String> {
    let conn = db.connection().unwrap();
    let mut objects = conn
        .prepare("SELECT type, name, coalesce(sql, '') FROM sqlite_master ORDER BY name")
        .unwrap();
    let objects: Vec<(String, String, String)> = objects
        .query_map([], |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)))
        .unwrap()
        .collect::<Result<_, _>>()
        .unwrap();
    let mut all = Vec::new();
    for (kind, name, sql) in objects {
        all.push(format!("{name}: {sql}"));
        if kind != "table" {
            continue;
        }
        let mut rows = conn.prepare(&format!("SELECT * FROM \"{name}\"")).unwrap();
        let columns = rows.column_count();
        let rows = rows
            .query_map([], |row| {
                let values: Result<Vec<String>, _> = (0..columns)
                    .map(|i| row.get_ref(i).map(|value| format!("{value:?}")))
                    .collect();
                Ok(format!("{name}: {}", values?.join(" | ")))
            })
            .unwrap();
        all.extend(rows.map(Result::unwrap));
    }
    all
}

/// Everything the person had. `restored`: a backup comes back with its schedules
/// and watchers off, so that two computers never do the same work.
fn expect_everything(db: &SqliteDb, restored: bool) {
    let mut names: Vec<String> = db
        .list_workflows()
        .unwrap()
        .into_iter()
        .map(|workflow| workflow.name)
        .collect();
    names.sort();
    assert_eq!(names, ["Read the news", "Weekly report"]);
    let report = db.get_workflow("wf-report").unwrap().unwrap().definition;
    assert_eq!((report.nodes.len(), report.edges.len()), (5, 4));
    assert_eq!(report.inputs[0].default.as_deref(), Some("this week"));

    let done = db.get_run("run-done").unwrap().unwrap();
    assert_eq!(done.status, RunStatus::Succeeded);
    let rows = db.list_node_results("run-done").unwrap();
    let said: Vec<(&str, &str)> = rows
        .iter()
        .filter(|row| !row.stdout.is_empty())
        .map(|row| (row.node_id.as_str(), row.stdout.trim()))
        .collect();
    let expected = [
        ("write", "Report for week 7"),
        ("gate", "Good"),
        ("send", "Sent"),
    ];
    assert_eq!(said, expected);
    let run = db.get_run_workflow("run-done").unwrap();
    assert_eq!(run.map(|workflow| workflow.nodes.len()), Some(5));

    let monday = db.get_schedule("schedule-monday").unwrap().unwrap();
    assert_eq!((monday.enabled, monday.trusted), (!restored, true));
    assert_eq!(monday.inputs["week"], "last week");
    assert_eq!(monday.missed_policy, crate::schedule::MissedPolicy::RunOnce);
    assert!(monday.next_run_at.is_some());
    assert!(!db.get_schedule("schedule-off").unwrap().unwrap().enabled);
    let watcher = db.get_watcher("watcher-reviews").unwrap().unwrap();
    assert_eq!(watcher.enabled, !restored);
    assert_eq!(watcher.last_head_sha.as_deref(), Some("abc123"));
    assert_eq!(watcher.repo_dir, "/home/person/project");

    let profile = db.get_agent_profile("profile-writer").unwrap().unwrap();
    assert_eq!(profile.model.as_deref(), Some("sonnet"));
    assert_eq!(profile.effort.as_deref(), Some("high"));
    let server = db.get_mcp_server("server-notes").unwrap().unwrap();
    assert_eq!(server.args, ["--read-only"]);
    let prefs = db.get_notification_prefs().unwrap();
    assert!(!prefs.on_failure && prefs.on_scheduled_success);
    let setting = db.get_setting("sample.setting").unwrap();
    assert_eq!(setting.as_deref(), Some("kept"));
    assert_eq!(db.list_preferences().unwrap()[0].value, "Simple English");
    let templates = db.list_user_templates().unwrap();
    assert_eq!(templates[0].name, "My report");
    assert_eq!(templates[0].workflow.nodes.len(), 5);
    let memory = db.find_memory_by_name("Reports").unwrap().unwrap();
    let notes = db.list_memory_entries(&memory.id).unwrap();
    assert!(notes.iter().any(|note| note.text == "Readers want numbers"));
    assert_eq!(db.list_generations(5).unwrap()[0].goal, "A weekly report");
    let folders = db.list_known_folders(5).unwrap();
    assert!(folders.contains(&"/home/person/project".to_string()));
    let inbox = db.list_notifications(50, false).unwrap();
    assert!(inbox
        .iter()
        .any(|entry| entry.title == "Weekly report waits"));
}

/// The step that the killed program had begun, and the run that waits.
async fn expect_work_goes_on(db: &Arc<SqliteDb>) {
    let killed = db.get_run("run-killed").unwrap().unwrap();
    assert_eq!(killed.status, RunStatus::Failed);
    let rows = db.list_node_results("run-killed").unwrap();
    let step = rows.iter().find(|row| row.node_id == "write").unwrap();
    assert_eq!(step.stdout, "Half of the report");
    let said = step.error.as_deref().unwrap_or_default();
    assert!(
        said.contains("closed while this step was in progress"),
        "{said}"
    );

    let engine = Engine::new(Arc::clone(db), CancellationRegistry::default());
    let report = db.get_workflow("wf-report").unwrap().unwrap().definition;
    let waits = db.get_run("run-waits").unwrap().unwrap();
    assert_eq!(waits.status, RunStatus::Paused);
    let gate = db.pending_approval_id("run-waits").unwrap();
    assert!(gate.is_some());
    engine
        .approve_run_with_approval("run-waits", true, None, gate, report.clone())
        .await
        .unwrap();
    let ended = db.get_run("run-waits").unwrap().unwrap();
    assert_eq!(ended.status, RunStatus::Succeeded);
    let rows = db.list_node_results("run-waits").unwrap();
    let times = |step: &str| {
        let done = |row: &&StoredNodeResult| row.node_id == step && row.status == "succeeded";
        rows.iter().filter(done).count()
    };
    assert_eq!((times("write"), times("send")), (1, 1));

    engine
        .start_run(&report, "run-new", &HashMap::new())
        .unwrap();
    engine.execute(report, "run-new".into()).await;
    let new = db.get_run("run-new").unwrap().unwrap();
    assert_eq!(new.status, RunStatus::Paused);
}

#[tokio::test]
async fn a_database_of_an_older_version_keeps_everything_and_the_work_goes_on() {
    for (version, sql) in older() {
        let dir = tempfile::tempdir().unwrap();
        let path = write(dir.path(), &sql);
        let db = start(&path);
        expect_everything(&db, false);
        expect_work_goes_on(&db).await;
        expect_everything(&db, false);
        // The way back: a copy from before this version touched the file.
        let copies: Vec<PathBuf> = std::fs::read_dir(backup::folder(&path))
            .unwrap()
            .map(|entry| entry.unwrap().path())
            .collect();
        assert_eq!(copies.len(), 1, "{version}");
        let copy = Connection::open(&copies[0]).unwrap();
        let old: i64 = copy
            .query_row("SELECT count(*) FROM runs", [], |row| row.get(0))
            .unwrap();
        assert_eq!(old, 3, "{version}");
        assert!(!has_column(&copy, "runs", "owner").unwrap() || version != "1.0.2");
    }
}

#[test]
fn opening_an_upgraded_database_again_changes_nothing() {
    for (version, sql) in older() {
        let dir = tempfile::tempdir().unwrap();
        let path = write(dir.path(), &sql);
        let db = start(&path);
        let first = contents(&db);
        drop(db);
        let db = start(&path);
        assert_eq!(first, contents(&db), "{version}");
        // The columns are those of a database that is new with this version.
        let columns = |db: &SqliteDb| -> Vec<String> {
            let conn = db.connection().unwrap();
            let mut all = conn
                .prepare(
                    "SELECT t.name || '.' || c.name || ' ' || c.type || c.\"notnull\"
                     FROM sqlite_master t, pragma_table_info(t.name) c
                     WHERE t.type = 'table' ORDER BY 1",
                )
                .unwrap();
            let rows = all.query_map([], |row| row.get(0)).unwrap();
            rows.collect::<Result<_, _>>().unwrap()
        };
        let new = SqliteDb::open_in_memory().unwrap();
        assert_eq!(columns(&db), columns(&new), "{version}");
    }
}

/// The disk is full, or the computer stops, at any point of the first start.
#[test]
fn an_interrupted_first_start_is_finished_by_the_next_one() {
    let tables = |db: &SqliteDb| -> Vec<String> {
        let all = contents(db).into_iter();
        all.filter(|line| line.contains(": CREATE ")).collect()
    };
    let mut stopped = 0;
    for (version, sql) in [("1.0.2", V1_0_2), ("1.1.1", V1_1_1)] {
        let dir = tempfile::tempdir().unwrap();
        let whole = tables(&SqliteDb::open(&write(dir.path(), sql)).unwrap());
        for room in (0..).step_by(4) {
            let dir = tempfile::tempdir().unwrap();
            let path = write(dir.path(), sql);
            let conn = Connection::open(&path).unwrap();
            let pages: i64 = conn
                .query_row("PRAGMA page_count", [], |row| row.get(0))
                .unwrap();
            let most = format!("PRAGMA max_page_count = {}", pages + room);
            conn.query_row(&most, [], |_| Ok(())).unwrap();
            if SqliteDb::with(conn).is_ok() {
                break;
            }
            stopped += 1;
            let db = start(&path);
            expect_everything(&db, false);
            assert_eq!(tables(&db), whole, "{version} with room for {room} pages");
        }
    }
    assert!(stopped > 5, "only {stopped} starts were interrupted");
}

/// `source` becomes the data of another person's computer.
fn restore(source: &Path, folder: &Path) -> Arc<SqliteDb> {
    std::fs::create_dir_all(folder).unwrap();
    let path = folder.join("orchevia.db");
    drop(start(&path));
    backup::prepare(&path, source, updates::current_version()).unwrap();
    backup::confirm(&path).unwrap();
    start(&path)
}

#[tokio::test]
async fn a_backup_of_an_older_version_comes_back_complete() {
    for (version, sql) in older() {
        let dir = tempfile::tempdir().unwrap();
        let file = write(&dir.path().join("old"), &sql);
        if version != "1.0.2" {
            // As these versions mark the file that they save. 1.0.2 had no
            // backups, but a copy of its database can be chosen too.
            let conn = Connection::open(&file).unwrap();
            for (key, value) in [
                ("backup.version", version),
                ("backup.createdAt", "2026-01-05T10:00:00Z"),
            ] {
                conn.execute("INSERT INTO settings VALUES (?1, ?2)", [key, value])
                    .unwrap();
            }
        }
        let db = restore(&file, &dir.path().join("new"));
        expect_everything(&db, true);
        expect_work_goes_on(&db).await;
    }
}

#[tokio::test]
async fn a_backup_made_now_comes_back_complete_in_another_place() {
    let dir = tempfile::tempdir().unwrap();
    let path = write(&dir.path().join("one"), V1_1_1);
    let db = start(&path);
    // The value of a key is in the credential store of the first computer.
    let key = r#"[{"name":"NEWS_KEY","hosts":["api.example.com"],"ending":"7f3a","updatedAt":"2026-01-05T09:00:00Z"}]"#;
    db.set_setting("keys.list", key).unwrap();
    // Folders and names of another system stay as they are.
    let mut news = db.get_workflow("wf-news").unwrap().unwrap().definition;
    news.nodes[1].config.working_dir = Some(r"C:\Users\Zoë\Müller & Co\日本".into());
    db.upsert_workflow(&news).unwrap();

    let file = dir.path().join("Sicherung für März 日本.orchevia-backup");
    backup::save(&path, &file, updates::current_version()).unwrap();
    let other = restore(&file, &dir.path().join("Ordner mit Leerzeichen é"));
    expect_everything(&other, true);
    let names = keys::list(&other).unwrap();
    assert_eq!((names.len(), names[0].name.as_str()), (1, "NEWS_KEY"));
    assert_eq!(names[0].hosts, ["api.example.com"]);
    let news = other.get_workflow("wf-news").unwrap().unwrap().definition;
    assert_eq!(
        news.nodes[1].config.working_dir.as_deref(),
        Some(r"C:\Users\Zoë\Müller & Co\日本")
    );
    assert_eq!(other.list_workflow_versions("wf-news").unwrap().len(), 1);
    expect_work_goes_on(&other).await;
}
