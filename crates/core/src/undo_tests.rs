//! Runs really change files here, and get them put back.

use super::*;
use crate::engine::{CancellationRegistry, Engine};
use crate::run_controls::RunOptions;
use crate::workflow::Workflow;
use serde_json::json;

struct Bench {
    dir: tempfile::TempDir,
    db: Arc<SqliteDb>,
}

impl Bench {
    fn new() -> Self {
        let dir = tempfile::tempdir().unwrap();
        std::fs::create_dir(dir.path().join("work")).unwrap();
        let db = SqliteDb::open(&dir.path().join("data").join("orchevia.db")).unwrap();
        Self {
            dir,
            db: Arc::new(db),
        }
    }

    fn work(&self) -> PathBuf {
        crate::paths::real(self.dir.path().join("work")).unwrap()
    }

    fn path(&self, name: &str) -> String {
        let path = self.work().join(name);
        text(&path).unwrap()
    }

    fn write(&self, name: &str, text: &str) {
        let path = self.path(name);
        std::fs::create_dir_all(Path::new(&path).parent().unwrap()).unwrap();
        std::fs::write(path, text).unwrap();
    }

    fn read(&self, name: &str) -> Option<String> {
        std::fs::read_to_string(self.path(name)).ok()
    }

    /// A run that has ended, as far as the database knows.
    fn run(&self, id: &str, options: RunOptions) {
        let workflow: Workflow = serde_json::from_value(json!({
            "schemaVersion": crate::CURRENT_SCHEMA_VERSION, "id": "w", "name": "W",
            "nodes": [
                {"id": "start", "type": "start", "config": {}, "position": {"x": 0, "y": 0}},
                {"id": "end", "type": "end", "config": {}, "position": {"x": 0, "y": 0}}],
            "edges": [{"id": "e", "source": "start", "target": "end"}],
        }))
        .unwrap();
        self.db.upsert_workflow(&workflow).unwrap();
        Engine::new(Arc::clone(&self.db), CancellationRegistry::default())
            .start_run_with_options(&workflow, id, &HashMap::new(), &options)
            .unwrap();
        self.db.finish_run(id, RunStatus::Succeeded).unwrap();
    }

    /// One step of a run that works in the folder.
    fn step(&self, run: &str, work: impl FnOnce()) {
        let session = begin(&self.db, run, &self.path("")).unwrap();
        work();
        drop(session);
    }

    fn list(&self, run: &str) -> Vec<(String, ChangeKind, FileState)> {
        listed(&changes(&self.db, run).unwrap())
    }

    fn back(&self, run: &str, names: &[&str], again: bool) -> RunChanges {
        let paths: Vec<String> = names.iter().map(|name| self.path(name)).collect();
        put_back(&self.db, run, &paths, again).unwrap()
    }
}

fn listed(changes: &RunChanges) -> Vec<(String, ChangeKind, FileState)> {
    let files = changes.files.iter();
    files
        .map(|file| (file.rel_path.clone(), file.kind, file.state))
        .collect()
}

use ChangeKind::{Changed, Deleted, New};
use FileState::{Later, NoCopy, Ready, Undone};

fn is(name: &str, kind: ChangeKind, state: FileState) -> (String, ChangeKind, FileState) {
    (name.into(), kind, state)
}

#[test]
fn files_come_back_and_can_be_changed_again() {
    let b = Bench::new();
    b.run("r", RunOptions::default());
    b.write("same.txt", "same");
    b.write("text.txt", "old");
    b.write("docs/gone.txt", "gone");
    b.step("r", || {
        b.write("text.txt", "new text");
        std::fs::remove_file(b.path("docs/gone.txt")).unwrap();
        b.write("out/deep/made.txt", "made");
        // Only its time changed.
        b.write("same.txt", "same");
    });
    let after = [
        is("docs/gone.txt", Deleted, Ready),
        is("out/deep/made.txt", New, Ready),
        is("text.txt", Changed, Ready),
    ];
    assert_eq!(b.list("r"), after);

    let all = ["docs/gone.txt", "out/deep/made.txt", "text.txt"];
    let done = b.back("r", &all, false);
    assert!(done.problems.is_empty(), "{:?}", done.problems);
    assert!(listed(&done).iter().all(|(_, _, state)| *state == Undone));
    assert_eq!(b.read("text.txt").as_deref(), Some("old"));
    assert_eq!(b.read("docs/gone.txt").as_deref(), Some("gone"));
    // The folders that the run made go too.
    assert!(!b.work().join("out").exists());

    let done = b.back("r", &all, true);
    assert!(done.problems.is_empty(), "{:?}", done.problems);
    assert_eq!(listed(&done), after);
    assert_eq!(b.read("text.txt").as_deref(), Some("new text"));
    assert_eq!(b.read("out/deep/made.txt").as_deref(), Some("made"));
    assert!(b.read("docs/gone.txt").is_none());
}

#[test]
fn what_somebody_changed_afterwards_is_told_and_never_lost() {
    let b = Bench::new();
    b.run("r", RunOptions::default());
    b.write("text.txt", "old");
    b.step("r", || b.write("text.txt", "by the run"));
    b.write("text.txt", "by me");
    assert_eq!(b.list("r"), [is("text.txt", Changed, Later)]);
    b.back("r", &["text.txt"], false);
    assert_eq!(b.read("text.txt").as_deref(), Some("old"));
    // My own words come back, not those of the run.
    b.back("r", &["text.txt"], true);
    assert_eq!(b.read("text.txt").as_deref(), Some("by me"));

    // Between two steps counts as well.
    b.write("text.txt", "old");
    b.run("two", RunOptions::default());
    b.step("two", || b.write("text.txt", "first step"));
    b.write("text.txt", "by me");
    b.step("two", || b.write("text.txt", "second step"));
    assert_eq!(b.list("two"), [is("text.txt", Changed, Later)]);

    // After a change to a file that was put back, "again" would lose it.
    b.back("two", &["text.txt"], false);
    b.write("text.txt", "mine, later");
    let done = b.back("two", &["text.txt"], true);
    assert_eq!(done.problems.len(), 1);
    assert_eq!(b.read("text.txt").as_deref(), Some("mine, later"));
}

#[test]
fn several_steps_count_as_one_change() {
    let b = Bench::new();
    b.run("r", RunOptions::default());
    b.write("text.txt", "one");
    b.step("r", || {
        b.write("text.txt", "two");
        b.write("notes.tmp", "for a while");
    });
    b.step("r", || {
        b.write("text.txt", "three");
        std::fs::remove_file(b.path("notes.tmp")).unwrap();
    });
    assert_eq!(b.list("r"), [is("text.txt", Changed, Ready)]);
    b.back("r", &["text.txt"], false);
    assert_eq!(b.read("text.txt").as_deref(), Some("one"));
    // Back by its own work, there is nothing to put back.
    b.run("none", RunOptions::default());
    b.step("none", || b.write("text.txt", "x"));
    b.step("none", || b.write("text.txt", "one"));
    assert_eq!(b.list("none"), []);
}

#[test]
fn folders_of_tools_and_large_files_are_not_copied() {
    let b = Bench::new();
    b.run("r", RunOptions::default());
    b.write("cache/CACHEDIR.TAG", "");
    b.write("app/Cargo.toml", "");
    b.write("large.bin", "");
    let large = std::fs::File::options()
        .write(true)
        .open(b.path("large.bin"))
        .unwrap();
    large.set_len(MAX_FILE + 1).unwrap();
    b.step("r", || {
        b.write("node_modules/a/index.js", "x");
        b.write("cache/a", "x");
        b.write("app/target/a", "x");
        b.write("target/goals.txt", "x");
        b.write(".git/index", "x");
        large.set_len(MAX_FILE + 2).unwrap();
        b.write(".env", "KEY=1");
    });
    assert_eq!(
        b.list("r"),
        [
            is(".env", New, Ready),
            is("large.bin", Changed, NoCopy),
            is("target/goals.txt", New, Ready)
        ]
    );
    let done = b.back("r", &["large.bin", ".env"], false);
    assert_eq!(done.problems.len(), 1);
    assert_eq!(done.problems[0].rel_path, "large.bin");
    assert_eq!(
        std::fs::metadata(b.path("large.bin")).unwrap().len(),
        MAX_FILE + 2
    );
    assert!(b.read(".env").is_none());
}

#[cfg(unix)]
#[test]
fn modes_and_links_come_back_and_nothing_is_written_through_a_link() {
    use std::os::unix::fs::{symlink, PermissionsExt};
    let b = Bench::new();
    b.run("r", RunOptions::default());
    let outside = b.dir.path().join("outside");
    std::fs::create_dir(&outside).unwrap();
    b.write("run.sh", "#!/bin/sh");
    b.write("sub/a.txt", "a");
    std::fs::set_permissions(b.path("run.sh"), std::fs::Permissions::from_mode(0o750)).unwrap();
    symlink("run.sh", b.path("link")).unwrap();
    b.step("r", || {
        b.write("run.sh", "#!/bin/zsh");
        std::fs::set_permissions(b.path("run.sh"), std::fs::Permissions::from_mode(0o600)).unwrap();
        std::fs::remove_file(b.path("link")).unwrap();
        b.write("link", "a file");
        b.write("sub/a.txt", "b");
    });
    b.back("r", &["run.sh", "link"], false);
    let mode = std::fs::metadata(b.path("run.sh")).unwrap().permissions();
    assert_eq!(mode.mode() & 0o777, 0o750);
    assert_eq!(
        std::fs::read_link(b.path("link")).unwrap(),
        Path::new("run.sh")
    );
    // Somebody replaced the folder by a link to another place.
    std::fs::rename(b.path("sub"), outside.join("sub")).unwrap();
    symlink(outside.join("sub"), b.path("sub")).unwrap();
    let done = b.back("r", &["sub/a.txt"], false);
    assert_eq!(done.problems.len(), 1);
    assert_eq!(
        std::fs::read_to_string(outside.join("sub/a.txt")).unwrap(),
        "b"
    );
    // A path that the run never touched is not accepted.
    let other = text(&outside.join("sub/a.txt")).unwrap();
    let done = put_back(&b.db, "r", &[other], false).unwrap();
    assert!(done.problems.is_empty());
    assert!(outside.join("sub/a.txt").exists());
}

#[test]
fn a_crash_in_the_middle_of_a_step_leaves_a_way_back() {
    let b = Bench::new();
    b.run("r", RunOptions::default());
    b.write("text.txt", "old");
    let session = begin(&b.db, "r", &b.path("")).unwrap();
    b.write("text.txt", "half done");
    // The process is gone: nobody ends the step.
    working().as_mut().unwrap().remove(&session.folder);
    std::mem::forget(session);
    assert_eq!(b.list("r"), [is("text.txt", Changed, Later)]);
    b.back("r", &["text.txt"], false);
    assert_eq!(b.read("text.txt").as_deref(), Some("old"));
}

#[test]
fn another_run_in_the_folder_is_waited_for() {
    let b = Bench::new();
    b.run("r", RunOptions::default());
    b.run("other", RunOptions::default());
    b.step("r", || b.write("text.txt", "x"));
    let first = begin(&b.db, "other", &b.path("")).unwrap();
    let second = begin(&b.db, "r", &b.path("")).unwrap();
    let done = b.back("r", &["text.txt"], false);
    assert_eq!(done.problems.len(), 1);
    b.write("text.txt", "both");
    drop(first);
    assert!(b.list("other").is_empty());
    drop(second);
    // Nobody can tell which of the two it was.
    assert_eq!(b.list("other"), [is("text.txt", Changed, Later)]);
    assert_eq!(b.list("r"), [is("text.txt", New, Later)]);
}

#[test]
fn a_run_that_changes_the_branch_is_told_apart() {
    let b = Bench::new();
    b.run("r", RunOptions::default());
    b.write(".git/HEAD", "ref: refs/heads/main");
    b.write("text.txt", "main");
    b.step("r", || {
        b.write(".git/HEAD", "ref: refs/heads/other");
        b.write("text.txt", "other");
    });
    let changes = changes(&b.db, "r").unwrap();
    assert!(changes.branch_moved);
    assert_eq!(listed(&changes), [is("text.txt", Changed, Later)]);
}

#[test]
fn practice_runs_whole_disks_and_a_switch_that_is_off_copy_nothing() {
    let b = Bench::new();
    b.run("r", RunOptions::default());
    b.run(
        "practice",
        RunOptions {
            rehearsal: true,
            ..RunOptions::default()
        },
    );
    assert!(begin(&b.db, "practice", &b.path("")).is_none());
    assert!(begin(&b.db, "r", "/").is_none());
    let home = crate::paths::home().unwrap();
    assert!(begin(&b.db, "r", home.to_str().unwrap()).is_none());
    // Orchevia's own data is in there.
    assert!(begin(&b.db, "r", b.dir.path().to_str().unwrap()).is_none());
    assert!(changes(&b.db, "r").unwrap().files.is_empty());

    b.step("r", || b.write("text.txt", "x"));
    assert!(tidy(&b.db).unwrap() == 0 && b.list("r").len() == 1);
    b.db.set_setting(SETTING, "0").unwrap();
    assert!(begin(&b.db, "r", &b.path("")).is_none());
    tidy(&b.db).unwrap();
    assert!(b.list("r").is_empty());
}

#[test]
fn copies_go_with_the_run_and_with_time() {
    let b = Bench::new();
    let store = Store::of(&b.db).unwrap();
    b.write("text.txt", "one");
    for run in ["old", "deleted", "kept"] {
        b.run(run, RunOptions::default());
        b.step(run, || b.write("text.txt", &format!("by {run}")));
    }
    // "one" and what the first two wrote, each kept once.
    assert_eq!(tidy(&b.db).unwrap(), 3 + 6 + 10);
    let mut old = store.record("old").unwrap();
    old.at -= chrono::Duration::days(KEEP_DAYS + 1);
    store.write(&store.run_path("old"), &old).unwrap();
    b.db.delete_run("deleted").unwrap();
    // Only what the last run started from.
    assert_eq!(tidy(&b.db).unwrap(), 10);
    assert!(b.list("old").is_empty());
    b.back("kept", &["text.txt"], false);
    assert_eq!(b.read("text.txt").as_deref(), Some("by deleted"));
    // The run's own work is the only copy now.
    assert_eq!(tidy(&b.db).unwrap(), 10 + 7);
}

#[cfg(unix)]
#[tokio::test]
async fn real_steps_are_looked_at_also_in_the_workflows_they_run() {
    let b = Bench::new();
    b.write("text.txt", "old");
    let workflow = |id: &str, step: serde_json::Value| {
        let position = json!({"x": 0, "y": 0});
        let mut step = step;
        step["position"] = position.clone();
        let workflow: Workflow = serde_json::from_value(json!({
            "schemaVersion": crate::CURRENT_SCHEMA_VERSION, "id": id, "name": id,
            "defaults": {"repoDir": b.path("")},
            "nodes": [
                {"id": "start", "type": "start", "config": {}, "position": position},
                step,
                {"id": "end", "type": "end", "config": {}, "position": position}],
            "edges": [
                {"id": "a", "source": "start", "target": "step"},
                {"id": "b", "source": "step", "target": "end"}],
        }))
        .unwrap();
        b.db.upsert_workflow(&workflow).unwrap();
        workflow
    };
    workflow(
        "child",
        json!({"id": "step", "type": "command",
            "config": {"executable": "cp", "args": ["text.txt", "copy.txt"]}}),
    );
    let top = workflow(
        "top",
        json!({"id": "step", "type": "workflow", "config": {"workflowId": "child"}}),
    );
    let engine = Engine::new(Arc::clone(&b.db), CancellationRegistry::default());
    engine
        .start_run_with_options(&top, "r", &HashMap::new(), &RunOptions::default())
        .unwrap();
    engine.execute(top, "r".into()).await;
    let until = Instant::now() + Duration::from_secs(10);
    while b.db.get_run("r").unwrap().unwrap().status == RunStatus::Running
        || b.db.get_run("r").unwrap().unwrap().status == RunStatus::Paused
    {
        assert!(Instant::now() < until);
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    assert_eq!(b.list("r"), [is("copy.txt", New, Ready)]);
    b.back("r", &["copy.txt"], false);
    assert!(b.read("copy.txt").is_none());
}

#[test]
#[ignore = "measures a folder of this computer"]
fn how_long_a_look_takes() {
    let b = Bench::new();
    let store = Store::of(&b.db).unwrap();
    store.make().unwrap();
    let folder = PathBuf::from(std::env::var("ORCHEVIA_LOOK").unwrap());
    let at = Instant::now();
    let first = look(&folder, None, Some(&store));
    let took = at.elapsed();
    let at = Instant::now();
    look(&folder, Some(&first), Some(&store));
    println!(
        "{} files, whole {}: first {took:?}, later {:?}, {} bytes of notes",
        first.files.len(),
        first.whole,
        at.elapsed(),
        serde_json::to_vec(&first).unwrap().len()
    );
}
