//! The newer watcher kinds, checked with a fake `gh`, temporary folders and
//! given times. Nothing here uses the network or the real database.

use crate::db::{RunStatus, SqliteDb};
use crate::github::GH_BIN_TEST_LOCK;
use crate::process::test_support::PermissionsExt;
use crate::schedule::{Watcher, WatcherKind};
use crate::scheduler::{
    validate_dispatch_inputs, validate_watcher_workflow, RunStarter, Scheduler,
};
use crate::watch::*;
use crate::workflow::{sample_workflow, Workflow};
use chrono::{DateTime, Duration, Utc};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

type Inputs = HashMap<String, String>;

/// Records runs in the database like the app does, without running a step.
pub(crate) struct Starter {
    db: Arc<SqliteDb>,
    started: Mutex<Vec<Inputs>>,
    refuse: Mutex<bool>,
}

impl RunStarter for Starter {
    fn start_event_run(
        &self,
        id: &str,
        inputs: &Inputs,
        event: &crate::run_controls::StartEvent,
    ) -> Result<String, String> {
        let run = self.start_workflow_run(id, inputs)?;
        self.db.note_event(&run, &event.id);
        Ok(run)
    }

    fn start_workflow_run(&self, workflow_id: &str, inputs: &Inputs) -> Result<String, String> {
        if *self.refuse.lock().expect("refuse") {
            return Err("fixture start refused".into());
        }
        let workflow = self
            .db
            .get_workflow(workflow_id)
            .expect("read")
            .expect("workflow")
            .definition;
        validate_dispatch_inputs(&self.db, &workflow, inputs)?;
        let mut started = self.started.lock().expect("started");
        let id = format!("run-{}", started.len() + 1);
        self.db.create_run(&id, workflow_id, inputs).expect("run");
        self.db
            .finish_run(&id, RunStatus::Running)
            .expect("running");
        started.push(inputs.clone());
        Ok(id)
    }
}

pub(crate) struct Bench {
    pub(crate) dir: tempfile::TempDir,
    pub(crate) db: Arc<SqliteDb>,
    starter: Arc<Starter>,
}

impl Bench {
    /// A workflow whose command reads `input`, and an enabled watcher.
    pub(crate) fn new(kind: WatcherKind, input: &str, edit: impl FnOnce(&mut Watcher)) -> Self {
        let dir = tempfile::tempdir().expect("dir");
        std::fs::create_dir(dir.path().join("watched")).expect("folder");
        let db = Arc::new(SqliteDb::open_in_memory().expect("db"));
        db.upsert_workflow(&workflow_reading(input))
            .expect("workflow");
        let mut watcher: Watcher = serde_json::from_value(serde_json::json!({
            "id": "w", "name": "Watch", "workflowId": "wf", "kind": kind, "enabled": true,
            "repoDir": dir.path().join("watched"), "checkIntervalSecs": kind.min_interval_secs()
        }))
        .expect("watcher");
        edit(&mut watcher);
        db.upsert_watcher(&watcher).expect("watcher");
        let starter = Arc::new(Starter {
            db: Arc::clone(&db),
            started: Mutex::new(Vec::new()),
            refuse: Mutex::new(false),
        });
        Self { dir, db, starter }
    }

    /// One due check, by a scheduler that knows nothing but the database, as
    /// after a restart. Returns what the watcher card says.
    pub(crate) async fn check(&self) -> String {
        self.check_with(Arc::clone(&self.starter) as _).await
    }

    /// The disk stamps files with the real time, so a check uses it too and
    /// the check before it is moved back instead.
    async fn check_with(&self, starter: Arc<dyn RunStarter>) -> String {
        let now = Utc::now();
        let mut due = self.watcher();
        if due.last_checked_at.is_some() {
            due.last_checked_at = Some(now - Duration::hours(1));
            self.db.upsert_watcher(&due).expect("due");
        }
        Scheduler::new(Arc::clone(&self.db))
            .tick_once(&starter, now)
            .await;
        self.watcher().last_result.unwrap_or_default()
    }

    /// Finish a run and move it into the past, as if it ended an hour ago.
    pub(crate) fn finished_long_ago(&self, run: &str) {
        self.finish(run);
        self.db.move_run_back(run, Duration::hours(1));
    }

    pub(crate) fn watcher(&self) -> Watcher {
        self.db.get_watcher("w").expect("read").expect("watcher")
    }

    pub(crate) fn save(&self, edit: impl FnOnce(&mut Watcher)) {
        let previous = self.watcher();
        let mut next = previous.clone();
        edit(&mut next);
        next.prepare_save(Some(&previous));
        self.db.upsert_watcher(&next).expect("save");
    }

    pub(crate) fn started(&self) -> Vec<Inputs> {
        self.starter.started.lock().expect("started").clone()
    }

    pub(crate) fn values(&self, name: &str) -> Vec<String> {
        self.started()
            .iter()
            .map(|inputs| inputs.get(name).cloned().unwrap_or_default())
            .collect()
    }

    pub(crate) fn finish(&self, run: &str) {
        self.db
            .finish_run(run, RunStatus::Succeeded)
            .expect("finish");
    }

    pub(crate) fn refuse(&self, refuse: bool) {
        *self.starter.refuse.lock().expect("refuse") = refuse;
    }

    pub(crate) fn inbox(&self) -> Vec<String> {
        self.db
            .list_notifications(50, false)
            .expect("inbox")
            .into_iter()
            .map(|entry| entry.body)
            .collect()
    }

    fn path(&self, name: &str) -> PathBuf {
        self.dir.path().join("watched").join(name)
    }

    /// Write a file that changed long before any run of the test.
    fn drop_file(&self, name: &str, text: &str) {
        write_old(&self.path(name), text);
    }

    /// The fake `gh` prints the file named after the request, or fails when
    /// there is none.
    fn github(&self) {
        let script = self.dir.path().join("gh");
        std::fs::write(
            &script,
            r#"#!/bin/sh
here="$(dirname "$0")"
echo "$*" >> "$here/calls"
case "$*" in
  "auth status"*) echo 'Logged in to github.com account alice (keyring)'; exit 0 ;;
  *"issue list --state all"*) file=newest ;;
  *"issue list --state open"*) file=issues ;;
  *"pr list"*"--author @me"*) file=prs ;;
  *"git/ref/heads/"*) file=head ;;
  *check-runs*) file=checks-$(echo "$*" | sed 's/.*commits\/\([0-9a-f]*\)\/.*/\1/') ;;
  *statuses*) exit 0 ;;
  *) exit 1 ;;
esac
[ -f "$here/$file" ] || { echo 'HTTP 404: Not Found' >&2; exit 1; }
cat "$here/$file"
"#,
        )
        .expect("script");
        std::fs::set_permissions(&script, std::fs::Permissions::from_mode(0o755)).expect("chmod");
        std::env::set_var("ORCHEVIA_GH_BIN", &script);
    }

    fn answer(&self, file: &str, text: &str) {
        std::fs::write(self.dir.path().join(file), text).expect("answer");
    }

    fn checks(&self, sha: &str, conclusions: &[&str]) {
        let lines: Vec<String> = conclusions
            .iter()
            .enumerate()
            .map(|(i, conclusion)| {
                let status = if conclusion.is_empty() {
                    "in_progress"
                } else {
                    "completed"
                };
                format!(r#"{{"name":"check {i}","status":"{status}","conclusion":"{conclusion}","html_url":""}}"#)
            })
            .collect();
        self.answer(&format!("checks-{sha}"), &lines.join("\n"));
    }

    fn calls(&self) -> String {
        std::fs::read_to_string(self.dir.path().join("calls")).unwrap_or_default()
    }
}

pub(crate) fn workflow_reading(input: &str) -> Workflow {
    let mut workflow = sample_workflow();
    workflow.id = "wf".into();
    workflow.nodes[1].config.args = vec![format!("{{{{input.{input}}}}}")];
    workflow
}

/// File times are set back an hour. The status time cannot be set, so tests
/// about runs give the run its own times instead.
fn write_old(path: &Path, text: &str) {
    std::fs::create_dir_all(path.parent().expect("parent")).expect("folder");
    std::fs::write(path, text).expect("write");
    let file = std::fs::File::options()
        .append(true)
        .open(path)
        .expect("open");
    let hash = text.len() as u64;
    file.set_modified(std::time::SystemTime::now() - std::time::Duration::from_secs(3600 + hash))
        .expect("time");
}

fn sha(letter: char) -> String {
    std::iter::repeat_n(letter, 40).collect()
}

// -- Folder ----------------------------------------------------------------------

#[tokio::test]
async fn a_folder_check_starts_one_run_for_each_settled_new_file() {
    let bench = Bench::new(WatcherKind::FolderChanged, "filePath", |_| {});
    bench.drop_file("old.pdf", "old");
    assert!(bench.check().await.contains("1 file already known"));
    assert_eq!(bench.check().await, "quiet: no new files");

    bench.drop_file("a b (1).pdf", "one");
    assert!(bench.check().await.contains("stay the same"));
    assert!(bench.started().is_empty(), "a new file waits for one check");
    bench.check().await;
    let path = crate::paths::with_slashes(&bench.path("a b (1).pdf"));
    assert_eq!(bench.values("filePath"), [path]);
    assert_eq!(bench.started()[0]["watcherKind"], "FolderChanged");
    assert_eq!(bench.started()[0]["repoDir"], bench.watcher().repo_dir);

    bench.finish("run-1");
    for _ in 0..3 {
        bench.check().await;
    }
    assert_eq!(
        bench.started().len(),
        1,
        "an unchanged file never runs again"
    );
    assert!(bench.inbox().is_empty());
}

#[tokio::test]
async fn a_file_that_is_still_written_waits_until_it_stops_changing() {
    let bench = Bench::new(WatcherKind::FolderChanged, "filePath", |_| {});
    bench.check().await;
    for text in ["", "1", "12", "123"] {
        bench.drop_file("download.zip", text);
        bench.check().await;
        assert!(bench.started().is_empty(), "still growing: {text}");
    }
    bench.check().await;
    assert_eq!(bench.started().len(), 1);
}

#[tokio::test]
async fn a_changed_file_starts_a_run_and_a_removed_one_does_not() {
    let bench = Bench::new(WatcherKind::FolderChanged, "filePath", |_| {});
    bench.drop_file("a.txt", "one");
    bench.drop_file("b.txt", "one");
    bench.check().await;
    bench.drop_file("a.txt", "changed");
    std::fs::remove_file(bench.path("b.txt")).expect("remove");
    bench.check().await;
    bench.check().await;
    assert_eq!(bench.started().len(), 1);
    assert!(bench.values("filePath")[0].ends_with("/a.txt"));
}

#[tokio::test]
async fn files_run_one_after_the_other_and_a_list_runs_once() {
    let bench = Bench::new(WatcherKind::FolderChanged, "filePath", |_| {});
    bench.check().await;
    bench.drop_file("a.txt", "a");
    bench.drop_file("b.txt", "b");
    bench.check().await;
    assert!(bench.check().await.contains("1 more waiting"));
    assert!(bench.check().await.starts_with("deferred: 1 waiting"));
    assert_eq!(bench.started().len(), 1, "the first run is still open");
    bench.finish("run-1");
    bench.check().await;
    let names = bench.values("filePath");
    assert_eq!(names.len(), 2);
    assert!(names[0].ends_with("/a.txt") && names[1].ends_with("/b.txt"));

    let bench = Bench::new(WatcherKind::FolderChanged, "topic", |_| {});
    bench.check().await;
    bench.drop_file("a.txt", "a");
    bench.drop_file("b, c.txt", "b");
    bench.check().await;
    bench.check().await;
    assert_eq!(bench.started().len(), 1);
    let paths: Vec<String> =
        serde_json::from_str(&bench.values("filePaths")[0]).expect("a JSON list");
    assert_eq!(paths.len(), 2);
    assert!(paths[1].ends_with("/b, c.txt"));
}

#[tokio::test]
async fn files_the_run_writes_do_not_start_another_run() {
    let bench = Bench::new(WatcherKind::FolderChanged, "filePath", |_| {});
    bench.check().await;
    bench.drop_file("in.txt", "in");
    bench.check().await;
    bench.drop_file("later.txt", "waits already");
    bench.check().await;
    assert_eq!(bench.started().len(), 1);

    // The run changes its own file, writes a new one, and copies one that
    // keeps an older time. One check sees it at work, the next after it ended.
    std::fs::write(bench.path("in.txt"), "in, edited").expect("edit");
    std::fs::write(bench.path("out.txt"), "out").expect("write");
    bench.check().await;
    bench.drop_file("copied.txt", "an older time");
    bench.finish("run-1");
    bench.check().await;
    assert!(bench.values("filePath")[1].ends_with("/later.txt"));
    bench.finish("run-2");
    let result = bench.check().await;
    for _ in 0..3 {
        bench.check().await;
    }
    assert_eq!(bench.started().len(), 2, "only the file that waited before");
    assert_eq!(result, "quiet: no new files");
}

#[tokio::test]
async fn files_that_arrive_during_a_run_are_named_on_the_card() {
    let bench = Bench::new(WatcherKind::FolderChanged, "filePath", |_| {});
    bench.check().await;
    bench.drop_file("in.txt", "in");
    bench.check().await;
    bench.check().await;
    std::fs::write(bench.path("out.txt"), "out").expect("write");
    bench.finish("run-1");
    let result = bench.check().await;
    assert!(result.contains("1 file changed while the workflow was working"));
    assert!(result.ends_with("out.txt"), "{result}");
}

#[tokio::test]
async fn a_file_that_arrives_while_the_run_waits_for_a_person_is_not_lost() {
    let bench = Bench::new(WatcherKind::FolderChanged, "filePath", |_| {});
    bench.check().await;
    bench.drop_file("one.txt", "one");
    bench.check().await;
    bench.check().await;
    // It paused for an approval an hour ago; the file comes during the night.
    bench
        .db
        .finish_run("run-1", RunStatus::Paused)
        .expect("pause");
    bench.db.move_run_back("run-1", Duration::hours(1));
    std::fs::write(bench.path("two.txt"), "two").expect("write");
    bench.check().await;
    assert!(bench.check().await.contains("waiting"));
    assert_eq!(bench.started().len(), 1);
    bench.finish("run-1");
    bench.check().await;
    assert!(bench.values("filePath")[1].ends_with("/two.txt"));
}

#[tokio::test]
async fn a_file_that_arrives_after_the_run_starts_the_next_one() {
    let bench = Bench::new(WatcherKind::FolderChanged, "filePath", |_| {});
    bench.check().await;
    bench.drop_file("one.txt", "one");
    bench.check().await;
    bench.check().await;
    bench.finished_long_ago("run-1");
    bench.check().await;
    // Also the same file, saved again by the person.
    for (name, text) in [("two.txt", "two"), ("one.txt", "new text")] {
        std::fs::write(bench.path(name), text).expect("write");
        bench.check().await;
        bench.check().await;
        let runs = bench.started().len();
        assert!(bench.values("filePath")[runs - 1].ends_with(name));
        bench.finished_long_ago(&format!("run-{runs}"));
        bench.check().await;
    }
    assert_eq!(bench.started().len(), 3);
}

#[tokio::test]
async fn a_deleted_run_still_accounts_for_its_files() {
    let bench = Bench::new(WatcherKind::FolderChanged, "filePath", |_| {});
    bench.check().await;
    bench.drop_file("in.txt", "in");
    bench.check().await;
    bench.check().await;
    std::fs::write(bench.path("out.txt"), "out").expect("write");
    bench.finish("run-1");
    assert!(bench.db.delete_run("run-1").expect("delete"));
    for _ in 0..3 {
        bench.check().await;
    }
    assert_eq!(bench.started().len(), 1);
}

#[tokio::test]
async fn a_failed_check_between_does_not_hide_whose_files_they_are() {
    let bench = Bench::new(WatcherKind::FolderChanged, "filePath", |_| {});
    bench.check().await;
    bench.drop_file("in.txt", "in");
    bench.check().await;
    bench.check().await;
    std::fs::write(bench.path("out.txt"), "out").expect("write");
    bench.finish("run-1");
    let away = bench.dir.path().join("away");
    std::fs::rename(bench.dir.path().join("watched"), &away).expect("unplug");
    assert!(bench.check().await.starts_with("error: Folder not found"));
    std::fs::rename(&away, bench.dir.path().join("watched")).expect("plug in");
    for _ in 0..3 {
        bench.check().await;
    }
    assert_eq!(
        bench.started().len(),
        1,
        "a disk that comes back is not news"
    );
}

#[tokio::test]
async fn a_refused_start_tries_the_same_file_again() {
    let bench = Bench::new(WatcherKind::FolderChanged, "filePath", |_| {});
    bench.check().await;
    bench.drop_file("a.txt", "a");
    bench.check().await;
    *bench.starter.refuse.lock().expect("refuse") = true;
    assert!(bench.check().await.starts_with("error: fixture"));
    bench.check().await;
    assert_eq!(bench.inbox().len(), 1, "one notice for the same error");
    *bench.starter.refuse.lock().expect("refuse") = false;
    bench.check().await;
    assert_eq!(bench.started().len(), 1);
}

/// The event is written down before the start: whatever happens after it, a
/// restart never starts it again.
#[tokio::test]
async fn a_crash_right_after_the_start_never_repeats_the_event() {
    struct Crash(Arc<SqliteDb>);
    impl RunStarter for Crash {
        fn start_workflow_run(&self, _: &str, _: &Inputs) -> Result<String, String> {
            let key = crate::scheduler::watcher_setting_key(
                &self.0.get_watcher("w").expect("read").expect("watcher"),
                "state",
            );
            let raw = self.0.get_setting(&key).expect("read").expect("state");
            let state: FolderState = serde_json::from_str(&raw).expect("state");
            assert!(state.waiting.is_empty() && state.seen.contains_key("a.txt"));
            Ok("run-1".into())
        }
    }
    let bench = Bench::new(WatcherKind::FolderChanged, "filePath", |_| {});
    bench.check().await;
    bench.drop_file("a.txt", "a");
    bench.check().await;
    let crash: Arc<dyn RunStarter> = Arc::new(Crash(Arc::clone(&bench.db)));
    assert!(bench.check_with(crash).await.contains("a.txt"));
    bench.check().await;
    assert!(bench.started().is_empty());
}

/// Pausing in the moment of a start is no failure, and the file still waits.
#[tokio::test]
async fn pausing_a_watcher_while_it_starts_a_run_is_quiet() {
    struct Pauses(Arc<SqliteDb>);
    impl RunStarter for Pauses {
        fn start_workflow_run(&self, id: &str, inputs: &Inputs) -> Result<String, String> {
            let mut watcher = self.0.get_watcher("w").expect("read").expect("watcher");
            watcher.enabled = false;
            self.0.upsert_watcher(&watcher).expect("pause");
            let workflow = self.0.get_workflow(id).expect("read").expect("workflow");
            validate_dispatch_inputs(&self.0, &workflow.definition, inputs)?;
            Ok("run-1".into())
        }
    }
    let bench = Bench::new(WatcherKind::FolderChanged, "filePath", |_| {});
    bench.check().await;
    bench.drop_file("a.txt", "a");
    bench.check().await;
    let pauses: Arc<dyn RunStarter> = Arc::new(Pauses(Arc::clone(&bench.db)));
    let said = bench.check_with(pauses).await;
    assert!(!said.starts_with("error"), "{said}");
    assert!(bench.inbox().is_empty(), "{:?}", bench.inbox());
    assert!(!bench.watcher().enabled);
    bench.save(|watcher| watcher.enabled = true);
    // The first check notes what is there, the next one starts what waited.
    bench.check().await;
    assert!(bench.started().is_empty());
    bench.check().await;
    bench.finished_long_ago("run-1");
    bench.check().await;
    assert_eq!(bench.started().len(), 1);
}

/// Pause a watcher and turn it on again, as the app saves it.
fn pause_and_resume(bench: &Bench) {
    bench.save(|watcher| watcher.enabled = false);
    bench.save(|watcher| watcher.enabled = true);
    assert_eq!(bench.watcher().last_checked_at, None);
}

/// Only what comes during the pause is no news. What was found before it and
/// had no free place yet still gets its run.
#[tokio::test]
async fn a_file_that_waited_before_a_pause_still_starts_a_run() {
    let bench = Bench::new(WatcherKind::FolderChanged, "filePath", |_| {});
    bench.drop_file("known.txt", "1");
    bench.check().await;
    for name in ["a.txt", "b.txt", "gone.txt"] {
        bench.drop_file(name, "1");
    }
    bench.drop_file("known.txt", "2, and longer");
    bench.check().await;
    bench.refuse(true);
    bench.check().await;
    bench.refuse(false);
    bench.save(|watcher| watcher.enabled = false);
    std::fs::remove_file(bench.path("gone.txt")).expect("remove");
    bench.drop_file("during.txt", "1");
    bench.save(|watcher| watcher.enabled = true);
    // One check notes what is there, and then each run ends before the next.
    let mut ended = 0;
    for _ in 0..8 {
        bench.check().await;
        if bench.started().len() > ended {
            ended += 1;
            bench.finished_long_ago(&format!("run-{ended}"));
        }
    }
    let mut names: Vec<String> = (bench.values("filePath").iter())
        .filter_map(|path| path.rsplit('/').next().map(str::to_string))
        .collect();
    names.sort();
    assert_eq!(names, ["a.txt", "b.txt", "known.txt"]);
}

#[tokio::test]
#[allow(clippy::await_holding_lock)]
async fn an_issue_that_waited_before_a_pause_still_starts_a_run() {
    let _guard = GH_BIN_TEST_LOCK.lock().expect("lock");
    let bench = Bench::new(WatcherKind::NewIssue, "issueNumber", |_| {});
    bench.github();
    let old = Utc::now() - Duration::days(1);
    bench.answer("newest", r#"[{"number":7}]"#);
    bench.check().await;
    let issues = |numbers: &[u64]| {
        let all: Vec<String> = (numbers.iter())
            .map(|number| issue(*number, "bob", old))
            .collect();
        bench.answer("issues", &format!("[{}]", all.join(",")));
    };
    issues(&[9, 8]);
    assert!(bench.check().await.contains("1 more waiting"));
    bench.finish("run-1");
    bench.save(|watcher| watcher.enabled = false);
    issues(&[10, 9, 8]);
    bench.answer("newest", r#"[{"number":10}]"#);
    bench.save(|watcher| watcher.enabled = true);
    for _ in 0..3 {
        bench.check().await;
    }
    assert_eq!(bench.values("issueNumber"), ["8", "9"]);
    std::env::remove_var("ORCHEVIA_GH_BIN");
}

#[tokio::test]
#[allow(clippy::await_holding_lock)]
async fn a_failure_that_waited_before_a_pause_still_starts_a_run() {
    let _guard = GH_BIN_TEST_LOCK.lock().expect("lock");
    let bench = Bench::new(WatcherKind::ChecksFailed, "branch", |w| {
        w.branch = Some("main".into());
    });
    bench.github();
    let (a, b) = (sha('a'), sha('b'));
    bench.answer("head", &a);
    bench.checks(&a, &["success"]);
    bench.check().await;
    bench.answer("head", &b);
    bench.checks(&b, &["failure"]);
    bench.refuse(true);
    bench.check().await;
    bench.refuse(false);
    pause_and_resume(&bench);
    bench.check().await;
    bench.check().await;
    bench.finished_long_ago("run-1");
    bench.check().await;
    assert_eq!(bench.values("headSha"), std::slice::from_ref(&b));
    // One check failed and the others still ran when the pause began.
    let c = sha('c');
    bench.answer("head", &c);
    bench.checks(&c, &["failure", ""]);
    assert!(bench.check().await.contains("waiting for the other checks"));
    pause_and_resume(&bench);
    bench.check().await;
    bench.checks(&c, &["failure", "success"]);
    bench.check().await;
    bench.finished_long_ago("run-2");
    bench.check().await;
    assert_eq!(bench.values("headSha"), [b, c]);
    std::env::remove_var("ORCHEVIA_GH_BIN");
}

/// The same file can have had its run while the watcher looked for more.
#[tokio::test]
async fn what_waited_is_forgotten_when_the_watcher_looks_for_something_else() {
    let bench = Bench::new(WatcherKind::FolderChanged, "filePath", |_| {});
    bench.check().await;
    bench.drop_file("a.txt", "a");
    bench.check().await;
    bench.refuse(true);
    bench.check().await;
    bench.refuse(false);
    bench.save(|watcher| watcher.pattern = Some("*.txt".into()));
    bench.check().await;
    bench.save(|watcher| watcher.pattern = None);
    for _ in 0..3 {
        bench.check().await;
    }
    assert!(bench.started().is_empty());
    // Also when it never looked for the other thing.
    bench.drop_file("b.txt", "b");
    bench.check().await;
    bench.refuse(true);
    bench.check().await;
    bench.refuse(false);
    bench.save(|watcher| watcher.enabled = false);
    bench.save(|watcher| watcher.pattern = Some("*.pdf".into()));
    bench.save(|watcher| watcher.pattern = None);
    bench.save(|watcher| watcher.enabled = true);
    for _ in 0..3 {
        bench.check().await;
    }
    assert!(bench.started().is_empty(), "{:?}", bench.started());
    let left = (bench.db.settings_below("watcher.w.scope.")).expect("read");
    assert!(
        left.iter().all(|(key, _)| !key.contains("*.txt")),
        "{left:?}"
    );
}

/// Whatever happens between the last look and the first line of its run.
#[tokio::test]
async fn a_run_begins_only_while_its_watcher_still_looks_for_that() {
    use crate::engine::{CancellationRegistry, Engine};
    /// The person changes the watcher after the last look at its inputs.
    struct Late(Arc<SqliteDb>, fn(&mut Watcher));
    impl RunStarter for Late {
        fn start_workflow_run(&self, _: &str, _: &Inputs) -> Result<String, String> {
            Err("Only events start runs here.".into())
        }
        fn start_event_run(
            &self,
            id: &str,
            inputs: &Inputs,
            event: &crate::run_controls::StartEvent,
        ) -> Result<String, String> {
            let workflow = self.0.get_workflow(id).expect("read").expect("workflow");
            let workflow = workflow.definition;
            validate_dispatch_inputs(&self.0, &workflow, inputs)?;
            let before = self.0.get_watcher("w").expect("read").expect("watcher");
            let mut next = before.clone();
            self.1(&mut next);
            next.prepare_save(Some(&before));
            self.0.upsert_watcher(&next).expect("save");
            Engine::new(Arc::clone(&self.0), CancellationRegistry::default())
                .start_for_event(&workflow, "run-1", inputs, event)
                .map_err(|e| e.to_string())?;
            Ok("run-1".into())
        }
    }
    type Edit = fn(&mut Watcher);
    let edits: [(Edit, bool); 3] = [
        (|watcher| watcher.enabled = false, false),
        (|watcher| watcher.pattern = Some("*.pdf".into()), false),
        (|watcher| watcher.name = "Another name".into(), true),
    ];
    for (edit, begins) in edits {
        let bench = Bench::new(WatcherKind::FolderChanged, "filePath", |_| {});
        bench.check().await;
        bench.drop_file("a.txt", "a");
        bench.check().await;
        let late: Arc<dyn RunStarter> = Arc::new(Late(Arc::clone(&bench.db), edit));
        bench.check_with(late).await;
        assert_eq!(bench.db.get_run("run-1").expect("read").is_some(), begins);
        assert!(bench.inbox().is_empty(), "{:?}", bench.inbox());
    }
}

#[test]
fn a_find_has_a_short_name_for_a_message() {
    let named = |kind: &str, name: &str, value: &str| {
        found(&Inputs::from([
            ("watcherKind".to_string(), kind.to_string()),
            (name.to_string(), value.to_string()),
        ]))
    };
    for (name, value, wanted) in [
        ("mailSubject", "Is there\nparking?", "Is there, parking？"),
        (
            "fileNames",
            "a.txt\nb.txt (new version)",
            "a.txt, b.txt (new version)",
        ),
        (
            "filePath",
            "/home/ada/Scans/März 'neu'.pdf",
            "März ’neu’.pdf",
        ),
        (
            "pageUrl",
            "https://example.org/prices",
            "https://example.org/prices",
        ),
        (
            "filePaths",
            r#"["/in/a.pdf","/in/sub/b.pdf"]"#,
            "a.pdf, b.pdf",
        ),
        (
            "entries",
            r#"[{"title":"One","url":"https://example.org/1"},{"title":"Two"}]"#,
            "One, Two",
        ),
        (
            "entryList",
            "Two\nhttps://example.org/2\n\nOne\nhttps://example.org/1",
            "Two, One",
        ),
        ("mailFrom", "lina@example.org", "lina@example.org"),
    ] {
        assert_eq!(named("x", name, value).as_deref(), Some(wanted), "{name}");
    }
    assert_eq!(named("x", "mailSubject", " "), None);
    assert_eq!(
        found(&Inputs::from([("mailSubject".into(), "Hi".into())])),
        None
    );
}

#[tokio::test]
async fn unsafe_file_names_are_refused_visibly_and_once() {
    let bench = Bench::new(WatcherKind::FolderChanged, "filePath", |_| {});
    bench.check().await;
    for name in [
        "$(touch x).txt",
        "a;b.txt",
        "it's.txt",
        "{{input.key}}.txt",
        "x --force.txt",
    ] {
        bench.drop_file(name, "x");
    }
    for _ in 0..3 {
        bench.check().await;
    }
    assert!(bench.started().is_empty());
    let inbox = bench.inbox();
    assert_eq!(inbox.len(), 1, "{inbox:?}");
    assert!(inbox[0].contains("5 file names have") && inbox[0].contains("a;b.txt"));
}

/// A workflow that asks for a file, with a step of an AI that asks before it reads.
fn asks_for_files(bench: &Bench, input: &str, kind: &str) {
    let profile: crate::agents::AgentProfile = serde_json::from_value(serde_json::json!({
        "id": "reader", "name": "Reader", "adapter": "claude", "extraArgs": [],
        "workingDirMode": "node", "defaultTimeoutSecs": 60
    }))
    .expect("profile");
    bench.db.upsert_agent_profile(&profile).expect("profile");
    let mut workflow = workflow_reading(input);
    workflow.inputs.push(crate::workflow::WorkflowInput {
        name: input.into(),
        kind: Some(kind.into()),
        ..Default::default()
    });
    let mut step = workflow.nodes[1].clone();
    step.id = "reads".into();
    step.kind = crate::workflow::NodeKind::Agent;
    step.config.agent_profile_id = Some(profile.id);
    workflow.nodes.push(step);
    bench.db.upsert_workflow(&workflow).expect("workflow");
}

#[tokio::test]
async fn a_name_that_no_run_takes_never_holds_up_the_files_behind_it() {
    // Windows has no names with a space at the end.
    let names: &[&str] = if cfg!(unix) {
        &["a.txt ", "a [1].txt"]
    } else {
        &["a [1].txt"]
    };
    for (input, kind) in [("filePath", "file"), ("filePaths", "files")] {
        for name in names {
            let bench = Bench::new(WatcherKind::FolderChanged, input, |_| {});
            asks_for_files(&bench, input, kind);
            bench.check().await;
            bench.drop_file(name, "x");
            bench.drop_file("b.txt", "x");
            for _ in 0..4 {
                bench.check().await;
            }
            let started = bench.values(input);
            assert_eq!(started.len(), 1, "{name:?}: {started:?}");
            assert!(started[0].contains("/b.txt") && !started[0].contains("/a"));
            // Told once, and again when there is something new in it.
            let inbox = bench.inbox();
            assert_eq!(inbox.len(), 1, "{inbox:?}");
            assert!(
                inbox[0].contains(&format!("The name “{name}”")),
                "{inbox:?}"
            );
        }
    }
}

#[cfg(unix)]
#[tokio::test]
async fn files_with_names_too_long_for_one_run_come_in_several() {
    let bench = Bench::new(WatcherKind::FolderChanged, "filePaths", |_| {});
    asks_for_files(&bench, "filePaths", "files");
    bench.check().await;
    // Each path has 1,000 characters, which one file may have.
    let mut deep = "d".repeat(200) + "/";
    deep = deep.repeat(4);
    let short = bench.path("").to_string_lossy().len() + deep.len() + "/000.txt".len();
    deep.push_str(&"e".repeat(1_000 - short));
    for number in 100..200 {
        bench.drop_file(&format!("{deep}/{number}.txt"), "x");
    }
    for _ in 0..2 {
        bench.check().await;
    }
    let started = bench.values("filePaths");
    assert_eq!(started.len(), 1, "{:?}", bench.inbox());
    // How many depends on where the system keeps its temporary files.
    assert!((1..100).contains(&started[0].matches(".txt").count()));
    assert!(bench.inbox().is_empty());
}

#[tokio::test]
async fn several_names_that_no_run_takes_are_told_together() {
    let bench = Bench::new(WatcherKind::FolderChanged, "filePath", |_| {});
    asks_for_files(&bench, "filePath", "file");
    bench.check().await;
    for number in 1..=4 {
        bench.drop_file(&format!("a [{number}].txt"), "x");
    }
    for _ in 0..3 {
        bench.check().await;
    }
    assert!(bench.started().is_empty());
    let inbox = bench.inbox();
    assert_eq!(inbox.len(), 1, "{inbox:?}");
    assert!(
        inbox[0].contains("4 files were left out") && inbox[0].contains("“a [3].txt”, …"),
        "{inbox:?}"
    );
}

#[tokio::test]
async fn a_burst_of_files_is_bounded_and_reported() {
    let bench = Bench::new(WatcherKind::FolderChanged, "filePath", |_| {});
    bench.check().await;
    for i in 0..MAX_WAITING + 5 {
        bench.drop_file(&format!("{i:03}.txt"), "x");
    }
    bench.check().await;
    let inbox = bench.inbox();
    assert_eq!(inbox.len(), 1);
    assert!(
        inbox[0].contains("5 files were left out") || inbox[0].contains("5 were left out"),
        "{inbox:?}"
    );

    // A workflow that takes a list gets them in parts, and none is left out.
    let bench = Bench::new(WatcherKind::FolderChanged, "topic", |_| {});
    bench.check().await;
    for i in 0..MAX_WAITING + 5 {
        bench.drop_file(&format!("{i:03}.txt"), "x");
    }
    bench.check().await;
    bench.check().await;
    bench.finish("run-1");
    bench.check().await;
    let sizes: Vec<usize> = bench
        .values("filePaths")
        .iter()
        .map(|raw| {
            serde_json::from_str::<Vec<String>>(raw)
                .expect("list")
                .len()
        })
        .collect();
    assert_eq!(sizes, [MAX_WAITING, 5]);
    assert!(bench.inbox().is_empty());
}

#[tokio::test]
async fn resuming_or_pointing_elsewhere_records_first_again() {
    let bench = Bench::new(WatcherKind::FolderChanged, "filePath", |_| {});
    bench.check().await;
    bench.save(|w| w.enabled = false);
    bench.drop_file("while-paused.txt", "x");
    bench.check().await;
    bench.save(|w| w.enabled = true);
    assert!(bench.check().await.contains("1 file already known"));
    bench.save(|w| w.pattern = Some("*.pdf".into()));
    bench.drop_file("before.pdf", "x");
    assert!(bench.check().await.contains("1 file already known"));
    // A new name or interval keeps what is known.
    bench.save(|w| w.name = "Renamed".into());
    bench.drop_file("after.pdf", "x");
    bench.drop_file("after.txt", "x");
    bench.check().await;
    bench.check().await;
    assert_eq!(bench.started().len(), 1);
    assert!(bench.values("filePath")[0].ends_with("/after.pdf"));
}

#[test]
fn the_folder_walk_skips_hidden_tools_links_and_unfinished_downloads() {
    let dir = tempfile::tempdir().expect("dir");
    let root = dir.path().join("watched");
    for name in [
        "a.txt",
        "sub/b.txt",
        ".hidden",
        ".cache/x.txt",
        ".git/config",
        "node_modules/m.js",
        "movie.mp4.crdownload",
        "movie.mp4.part",
        "movie.download/movie.mp4",
        "1/2/3/4/5/6/7/8/9/deep.txt",
    ] {
        write_old(&root.join(name), "x");
    }
    write_old(&dir.path().join("outside/secret.txt"), "x");
    crate::process::test_support::symlink(dir.path().join("outside"), root.join("link"))
        .expect("link");
    crate::process::test_support::symlink(
        dir.path().join("outside/secret.txt"),
        root.join("l.txt"),
    )
    .expect("link");
    let scan = |pattern| -> Vec<String> {
        scan_folder(&root.to_string_lossy(), pattern)
            .expect("scan")
            .into_iter()
            .map(|file| file.path)
            .collect()
    };
    assert_eq!(scan(None), ["a.txt", "sub/b.txt"]);
    assert_eq!(scan(Some("B.*")), ["sub/b.txt"]);
}

/// Pure, with given times: the modification and the status time each count,
/// from two seconds before the run until two seconds after it.
#[test]
fn a_file_belongs_to_the_run_that_was_working_when_it_changed() {
    let start: DateTime<Utc> = "2026-03-04T10:00:00Z".parse().expect("time");
    let end = start + Duration::minutes(5);
    let at = |seconds: i64| Some((start + Duration::seconds(seconds)).into());
    let started = |changed, span: WorkSpan| {
        let file = FoundFile {
            path: "a.txt".into(),
            stamp: "1:1".into(),
            empty: false,
            changed,
        };
        let mut state = FolderState::default();
        state.review("/in", std::slice::from_ref(&file), &[span], 100, Gets::Path);
        state.review("/in", &[file], &[span], 100, Gets::Path);
        !state.settled().is_empty()
    };
    let done = (start, Some(end));
    assert!(started([at(-3), at(-3)], done), "before");
    assert!(!started([at(-1), at(-1)], done), "clock difference");
    assert!(!started([at(60), at(60)], done), "during");
    assert!(
        !started([at(-9000), at(60)], done),
        "copied with an older time"
    );
    assert!(!started([at(60), at(9000)], done), "renamed later");
    assert!(started([at(303), at(303)], done), "after");
    assert!(
        !started([at(9000), at(9000)], (start, None)),
        "still working"
    );
}

#[test]
fn a_folder_watcher_needs_no_repository_or_github() {
    let bench = Bench::new(WatcherKind::FolderChanged, "filePath", |_| {});
    let mut workflow = workflow_reading("filePath");
    workflow.nodes[1].config.working_dir = Some("/somewhere/else".into());
    bench.db.upsert_workflow(&workflow).expect("workflow");
    validate_watcher_workflow(&bench.db, &bench.watcher()).expect("valid");
}

// -- Failed checks -----------------------------------------------------------------

#[tokio::test]
#[allow(clippy::await_holding_lock)]
async fn a_failed_branch_starts_one_run_for_each_commit() {
    let _guard = GH_BIN_TEST_LOCK.lock().expect("lock");
    let bench = Bench::new(WatcherKind::ChecksFailed, "branch", |w| {
        w.branch = Some("feat/x#1".into());
    });
    bench.github();
    let (a, b, c) = (sha('a'), sha('b'), sha('c'));
    bench.answer("head", &a);
    bench.checks(&a, &["failure"]);
    assert!(bench.check().await.contains("1 failure already known"));
    bench.check().await;
    assert!(bench.started().is_empty(), "the first check only records");
    assert!(bench.calls().contains("git/ref/heads/feat/x%231"));

    // The rest of the checks may still fail: wait for them, one check at most.
    bench.answer("head", &b);
    bench.checks(&b, &["failure", ""]);
    assert!(bench.check().await.contains("waiting for the other checks"));
    bench.checks(&b, &["failure", "timed_out", "success"]);
    bench.check().await;
    let started = bench.started();
    assert_eq!(started.len(), 1);
    assert_eq!(started[0]["branch"], "feat/x#1");
    assert_eq!(started[0]["headSha"], b);
    assert_eq!(started[0]["failedCount"], "2");
    assert!(!started[0].contains_key("prNumber"));
    bench.finish("run-1");
    bench.check().await;
    assert_eq!(bench.started().len(), 1, "the same commit never runs again");

    bench.answer("head", &c);
    bench.checks(&c, &["failure", ""]);
    bench.check().await;
    bench.check().await;
    assert_eq!(
        bench.started().len(),
        2,
        "a check that never ends hides nothing"
    );
    // Going back to an earlier commit is not a new failure either.
    bench.finish("run-2");
    for earlier in [&b, &a] {
        bench.answer("head", earlier);
        bench.checks(earlier, &["failure"]);
        bench.check().await;
    }
    assert_eq!(bench.started().len(), 2);
    std::env::remove_var("ORCHEVIA_GH_BIN");
}

#[tokio::test]
#[allow(clippy::await_holding_lock)]
async fn own_prs_are_followed_one_by_one() {
    let _guard = GH_BIN_TEST_LOCK.lock().expect("lock");
    let bench = Bench::new(WatcherKind::ChecksFailed, "prNumber", |_| {});
    bench.github();
    let (a, b, c) = (sha('a'), sha('b'), sha('c'));
    let pr = |number: u64, branch: &str, sha: &str| {
        format!(
            r#"{{"number":{number},"author":{{"login":"alice"}},"headRefName":"{branch}","headRefOid":"{sha}"}}"#
        )
    };
    bench.answer("prs", &format!("[{}]", pr(1, "one", &a)));
    bench.checks(&a, &["success"]);
    bench.check().await;
    bench.answer(
        "prs",
        &format!(
            "[{},{},{}]",
            pr(1, "one", &a),
            pr(2, "two", &b),
            pr(3, "$(id)", &c)
        ),
    );
    bench.checks(&b, &["failure"]);
    bench.checks(&c, &["failure"]);
    bench.check().await;
    bench.finish("run-1");
    bench.check().await;
    let started = bench.started();
    assert_eq!(started.len(), 1);
    assert_eq!(started[0]["prNumber"], "2");
    assert_eq!(started[0]["prHeadSha"], b);
    assert_eq!(started[0]["branch"], "two");
    let inbox = bench.inbox();
    assert_eq!(inbox.len(), 1, "the unsafe branch name is reported once");
    assert!(inbox[0].contains("#3"));

    // A PR that closes while its checks run leaves nothing to wait for.
    let d = sha('d');
    bench.answer("prs", &format!("[{}]", pr(4, "four", &d)));
    bench.checks(&d, &["failure", ""]);
    assert!(bench.check().await.contains("waiting for the other checks"));
    bench.answer("prs", "[]");
    assert_eq!(bench.check().await, "quiet: no new failed checks");
    std::env::remove_var("ORCHEVIA_GH_BIN");
}

#[tokio::test]
#[allow(clippy::await_holding_lock)]
async fn runs_that_never_fix_the_checks_stop_after_three() {
    let _guard = GH_BIN_TEST_LOCK.lock().expect("lock");
    let bench = Bench::new(WatcherKind::ChecksFailed, "branch", |w| {
        w.branch = Some("main".into());
    });
    bench.github();
    bench.answer("head", &sha('0'));
    bench.checks(&sha('0'), &["success"]);
    bench.check().await;
    for (i, letter) in ['1', '2', '3', '4', '5'].into_iter().enumerate() {
        bench.answer("head", &sha(letter));
        bench.checks(&sha(letter), &["failure"]);
        bench.check().await;
        if i < 3 {
            bench.finish(&format!("run-{}", i + 1));
        }
    }
    assert_eq!(bench.started().len(), MAX_CHECK_RUNS as usize);
    assert_eq!(bench.inbox().len(), 1, "said once");
    bench.answer("head", &sha('6'));
    bench.checks(&sha('6'), &["success"]);
    bench.check().await;
    bench.answer("head", &sha('7'));
    bench.checks(&sha('7'), &["failure"]);
    bench.check().await;
    assert_eq!(bench.started().len(), 4, "passing checks start over");
    std::env::remove_var("ORCHEVIA_GH_BIN");
}

#[tokio::test]
#[allow(clippy::await_holding_lock)]
async fn a_missing_branch_is_a_clear_error() {
    let _guard = GH_BIN_TEST_LOCK.lock().expect("lock");
    let bench = Bench::new(WatcherKind::ChecksFailed, "branch", |w| {
        w.branch = Some("gone".into());
    });
    bench.github();
    assert_eq!(
        bench.check().await,
        "error: Branch 'gone' was not found in this repository on GitHub."
    );
    // The first check that works is the one that only records.
    bench.answer("head", &sha('a'));
    bench.checks(&sha('a'), &["failure"]);
    bench.check().await;
    bench.check().await;
    assert!(bench.started().is_empty());
    std::env::remove_var("ORCHEVIA_GH_BIN");
}

// -- New issues ----------------------------------------------------------------------

fn issue(number: u64, author: &str, created: DateTime<Utc>) -> String {
    format!(
        r#"{{"number":{number},"url":"https://github.com/o/r/issues/{number}","author":{{"login":"{author}"}},"createdAt":"{}"}}"#,
        created.to_rfc3339()
    )
}

#[tokio::test]
#[allow(clippy::await_holding_lock)]
async fn each_new_issue_starts_one_run_oldest_first() {
    let _guard = GH_BIN_TEST_LOCK.lock().expect("lock");
    let bench = Bench::new(WatcherKind::NewIssue, "issueNumber", |w| {
        w.label = Some("bug".into());
    });
    bench.github();
    let old = Utc::now() - Duration::days(1);
    bench.answer("newest", r#"[{"number":7}]"#);
    bench.check().await;
    // An older issue that gets the label now is not a new issue.
    bench.answer(
        "issues",
        &format!(
            "[{},{},{}]",
            issue(9, "bob", old),
            issue(8, "bob", old),
            issue(3, "bob", old)
        ),
    );
    assert!(bench.check().await.contains("1 more waiting"));
    bench.finish("run-1");
    bench.check().await;
    bench.finish("run-2");
    bench.check().await;
    assert_eq!(bench.values("issueNumber"), ["8", "9"]);
    assert_eq!(
        bench.values("issueUrl")[0],
        "https://github.com/o/r/issues/8"
    );
    assert!(bench.calls().contains("--label bug"));
    std::env::remove_var("ORCHEVIA_GH_BIN");
}

#[tokio::test]
#[allow(clippy::await_holding_lock)]
async fn an_issue_the_run_opens_does_not_start_another_run() {
    let _guard = GH_BIN_TEST_LOCK.lock().expect("lock");
    let bench = Bench::new(WatcherKind::NewIssue, "issueNumber", |_| {});
    bench.github();
    bench.answer("newest", "[]");
    bench.check().await;
    let old = Utc::now() - Duration::days(1);
    bench.answer("issues", &format!("[{}]", issue(1, "alice", old)));
    bench.check().await;
    assert_eq!(bench.started().len(), 1, "an own issue is an issue too");
    let during = Utc::now();
    bench.answer(
        "issues",
        &format!(
            "[{},{}]",
            issue(2, "Alice", during),
            issue(3, "bob", during)
        ),
    );
    bench.finish("run-1");
    bench.check().await;
    bench.finish("run-2");
    assert!(bench.check().await.starts_with("quiet"));
    assert_eq!(bench.values("issueNumber"), ["1", "3"]);
    // A label can bring back an issue that a run opened long ago.
    bench.db.move_run_back("run-1", Duration::hours(5));
    let long_ago = Utc::now() - Duration::hours(5);
    let list = format!(
        "[{},{}]",
        issue(4, "alice", long_ago),
        issue(5, "bob", long_ago)
    );
    bench.answer("issues", &list);
    bench.check().await;
    assert_eq!(bench.values("issueNumber"), ["1", "3", "5"]);
    std::env::remove_var("ORCHEVIA_GH_BIN");
}

#[tokio::test]
#[allow(clippy::await_holding_lock)]
async fn an_issue_address_that_is_not_one_is_refused() {
    let _guard = GH_BIN_TEST_LOCK.lock().expect("lock");
    let bench = Bench::new(WatcherKind::NewIssue, "issueNumber", |_| {});
    bench.github();
    bench.answer("newest", "[]");
    bench.check().await;
    bench.answer(
        "issues",
        r#"[{"number":1,"url":"https://github.com/o/$(id)/issues/1","author":{"login":"bob"},"createdAt":""}]"#,
    );
    assert!(bench
        .check()
        .await
        .starts_with("error: GitHub gave no usable address"));
    assert!(bench.started().is_empty());
    std::env::remove_var("ORCHEVIA_GH_BIN");
}

// -- Rules shared by all --------------------------------------------------------------

#[test]
fn dispatch_refuses_unsafe_or_missing_details() {
    let bench = Bench::new(WatcherKind::FolderChanged, "filePath", |_| {});
    let workflow = workflow_reading("filePath");
    let inputs = |path: &str| -> Inputs {
        [
            ("automationKind", "watcher"),
            ("automationId", "w"),
            ("automationTrigger", "watcher"),
            ("watcherKind", "FolderChanged"),
            ("repoDir", &bench.watcher().repo_dir),
            ("filePath", path),
        ]
        .into_iter()
        .map(|(key, value)| (key.to_string(), value.to_string()))
        .collect()
    };
    validate_dispatch_inputs(&bench.db, &workflow, &inputs("/tmp/a.txt")).expect("safe");
    assert!(validate_dispatch_inputs(&bench.db, &workflow, &inputs("/tmp/$(id)")).is_err());
    let mut missing = inputs("/tmp/a.txt");
    missing.remove("filePath");
    assert!(validate_dispatch_inputs(&bench.db, &workflow, &missing).is_err());
}

#[test]
fn deleting_a_watcher_or_its_workflow_forgets_what_it_knew() {
    for by_workflow in [false, true] {
        let bench = Bench::new(WatcherKind::FolderChanged, "filePath", |_| {});
        let key = crate::scheduler::watcher_setting_key(&bench.watcher(), "state");
        bench.db.set_setting(&key, "{}").expect("state");
        bench
            .db
            .set_setting("watcher.w2.other", "1")
            .expect("other");
        if by_workflow {
            assert!(bench.db.delete_workflow("wf").expect("delete"));
        } else {
            assert!(bench.db.delete_watcher("w").expect("delete"));
        }
        assert_eq!(bench.db.get_setting(&key).expect("read"), None);
        assert!(bench
            .db
            .get_setting("watcher.w2.other")
            .expect("read")
            .is_some());
    }
}

#[test]
fn saving_keeps_only_the_details_the_kind_uses() {
    let mut watcher = Bench::new(WatcherKind::NewIssue, "issueNumber", |_| {}).watcher();
    watcher.branch = Some("main".into());
    watcher.label = Some(" bug ".into());
    watcher.pattern = Some(" ".into());
    watcher.pr_number = Some(3);
    watcher.prepare_save(None);
    assert_eq!(watcher.label.as_deref(), Some("bug"));
    assert_eq!(
        (watcher.branch, watcher.pattern, watcher.pr_number),
        (None, None, None)
    );
}

#[test]
fn watchers_saved_by_older_versions_read_and_write_the_same() {
    let raw = r#"{"id":"w","name":"W","workflowId":"wf","kind":"prUpdated","repoDir":"/r","prNumber":7,"enabled":true,"checkIntervalSecs":900}"#;
    let watcher: Watcher = serde_json::from_str(raw).expect("read");
    assert_eq!(serde_json::to_string(&watcher).expect("write"), raw);
    assert_eq!(
        crate::scheduler::watcher_setting_key(&watcher, "shas"),
        r#"watcher.w.scope.(PrUpdated, "/r", "wf", Some(7)).shas"#
    );
}

#[test]
fn checks_come_as_often_as_the_kind_allows() {
    let mut watcher = Bench::new(WatcherKind::FolderChanged, "filePath", |_| {}).watcher();
    let now: DateTime<Utc> = "2026-03-04T10:00:00Z".parse().expect("time");
    watcher.last_checked_at = Some(now);
    assert!(!watcher.poll_due(now + Duration::seconds(29)));
    assert!(watcher.poll_due(now + Duration::seconds(30)));
    assert_eq!(
        crate::scheduler::next_wait_for(&[], std::slice::from_ref(&watcher), now).as_secs(),
        30
    );
    watcher.kind = WatcherKind::NewIssue;
    assert!(!watcher.poll_due(now + Duration::seconds(299)));
    assert!(watcher.poll_due(now + Duration::seconds(300)));
}

/// `src/lib/watch.test.ts` and `scheduler.test.ts` read the same cases.
#[test]
fn shared_watcher_rules_match_the_interface() {
    #[derive(serde::Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct Cases {
        safe: Vec<String>,
        unsafe_values: Vec<String>,
        branches: Vec<String>,
        bad_branches: Vec<String>,
        bad_labels: Vec<String>,
        bad_patterns: Vec<(String, String)>,
        matches: Vec<(String, String, bool)>,
        watchers: Vec<(serde_json::Value, Vec<String>)>,
        texts: Vec<(String, String)>,
        links: Vec<(String, bool)>,
        words: Vec<(String, String, bool)>,
        bad_words: Vec<(String, String)>,
        addresses: Vec<String>,
        bad_addresses: Vec<String>,
    }
    let cases: Cases =
        serde_json::from_str(include_str!("../../../src/test/watchers.json")).expect("fixture");
    for value in cases.safe {
        assert!(safe_value(&value), "{value:?}");
    }
    for value in cases.unsafe_values {
        assert!(!safe_value(&value), "{value:?}");
    }
    for branch in cases.branches {
        assert_eq!(branch_problem(&branch), None, "{branch:?}");
    }
    for branch in cases.bad_branches {
        assert!(branch_problem(&branch).is_some(), "{branch:?}");
    }
    for label in cases.bad_labels {
        assert!(label_problem(&label).is_some(), "{label:?}");
    }
    for (pattern, message) in cases.bad_patterns {
        assert_eq!(pattern_problem(&pattern), Some(message.as_str()));
    }
    for (name, pattern, expected) in cases.matches {
        assert_eq!(pattern_problem(&pattern), None, "{pattern:?}");
        assert_eq!(
            name_matches(&name, &pattern),
            expected,
            "{name:?} {pattern:?}"
        );
    }
    for (text, wanted) in cases.texts {
        assert_eq!(outside_text(&text), wanted);
        assert!(safe_event_value("mailText", &wanted));
    }
    for (link, safe) in cases.links {
        assert_eq!(safe_event_value("entryUrl", &link), safe, "{link}");
    }
    for (text, words, found) in cases.words {
        assert_eq!(words_problem(&words), None);
        assert_eq!(mentions(&text, Some(&words)), found, "{text} {words}");
    }
    for (words, message) in cases.bad_words {
        assert_eq!(words_problem(&words), Some(message.as_str()));
    }
    for address in cases.addresses {
        assert_eq!(address_problem(&address), None, "{address}");
    }
    for address in cases.bad_addresses {
        assert!(address_problem(&address).is_some(), "{address}");
    }
    for (mut raw, errors) in cases.watchers {
        // The cases have full paths of Linux and macOS.
        if let Some(folder) = raw["repoDir"].as_str().filter(|dir| dir.starts_with('/')) {
            raw["repoDir"] = crate::process::test_support::full(folder).into();
        }
        let watcher: Watcher = serde_json::from_value(raw.clone()).expect("watcher");
        assert_eq!(watcher.validate(), errors, "{raw}");
    }
}

// -- Texts of others ----------------------------------------------------------------

#[test]
fn links_of_others_are_safe_in_every_place() {
    for (given, wanted) in [
        (
            "https://a.example/x?utm_source=feed&id=1&fbclid=2#top",
            Some("https://a.example/x?id=1#top"),
        ),
        (
            "https://a.example/?utm_source=x",
            Some("https://a.example/"),
        ),
        (
            "https://a.example/$(id)`x`;'\"|",
            Some("https://a.example/%24(id)%60x%60%3B%27%22%7C"),
        ),
        (
            "https://a.example/é b",
            Some("https://a.example/%C3%A9%20b"),
        ),
        ("javascript:alert(1)", None),
        ("file:///etc/passwd", None),
        ("https://user:pass@a.example/", None),
        ("", None),
    ] {
        let safe = safe_link(given);
        assert_eq!(safe.as_deref(), wanted, "{given}");
        if let Some(safe) = safe {
            assert_eq!(safe_link(&safe).as_deref(), Some(safe.as_str()));
            assert!(safe_event_value("entryUrl", &safe), "{safe}");
        }
    }
    assert!(!safe_event_value("entryUrl", "https://a.example/$x"));
}

#[test]
fn outside_text_keeps_its_words_and_lines() {
    let text = outside_text(" Costs $5 & \"more\"\r\n\r\nDone\u{202e}\u{0} {{input.key}} \n");
    assert_eq!(text, "Costs $5 & \"more\"\n\nDone   { {input.key} }");
    assert_eq!(outside_text(&text), text);
    assert!(safe_event_value("mailText", &text) && !safe_event_value("branch", &text));
    assert!(!safe_event_value("mailText", "a {{b}}"));
    let long = "é".repeat(MAX_OUTSIDE_TEXT + 5);
    assert!(safe_event_value("mailText", &outside_text(&long)));
}
