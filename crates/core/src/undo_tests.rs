//! Runs really change files here, and get them put back.

use super::*;
use crate::engine::{CancellationRegistry, Engine};
use crate::run_controls::RunOptions;
use crate::workflow::Workflow;
use serde_json::json;
use std::sync::Arc;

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
        let session = begin(&self.db, run, "step", &self.path("")).unwrap();
        work();
        drop(session);
    }

    fn list(&self, run: &str) -> Vec<(String, ChangeKind, FileState)> {
        listed(&changes(&self.db, run).unwrap())
    }

    /// The person ticks these files in the list as it is now.
    fn chosen(&self, run: &str, names: &[&str]) -> Vec<ChosenFile> {
        let list = changes(&self.db, run).unwrap().files;
        let files = list.into_iter();
        files
            .filter(|file| names.contains(&file.rel_path.as_str()))
            .map(|file| ChosenFile {
                path: file.path,
                seen: file.seen,
            })
            .collect()
    }

    fn back(&self, run: &str, names: &[&str], again: bool) -> RunChanges {
        put_back(&self.db, run, &self.chosen(run, names), again).unwrap()
    }

    /// Everything in the folder, also what is only there for a moment.
    fn names(&self) -> Vec<String> {
        let entries = std::fs::read_dir(self.work()).unwrap();
        let mut names: Vec<String> = entries
            .map(|entry| entry.unwrap().file_name().into_string().unwrap())
            .collect();
        names.sort();
        names
    }
}

fn listed(changes: &RunChanges) -> Vec<(String, ChangeKind, FileState)> {
    let files = changes.files.iter();
    files
        .map(|file| (file.rel_path.clone(), file.kind, file.state))
        .collect()
}

use ChangeKind::{Changed, Deleted, New};
use FileState::{Later, NoCopy, Own, Ready, Undone};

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

    // After a change to a file that was put back, "again" would lose it. The
    // version from before comes beside it instead.
    b.back("two", &["text.txt"], false);
    b.write("text.txt", "mine, later");
    for (name, count) in [("text (kept).txt", 1), ("text (kept 2).txt", 2)] {
        let done = b.back("two", &["text.txt"], true);
        assert!(done.problems.is_empty(), "{:?}", done.problems);
        assert_eq!(done.saved, [name]);
        assert_eq!(b.read(name).as_deref(), Some("second step"));
        assert_eq!(b.names().len(), 1 + count);
    }
    assert_eq!(b.read("text.txt").as_deref(), Some("mine, later"));
    assert_eq!(b.list("two"), [is("text.txt", Changed, Own)]);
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
    let other = ChosenFile {
        path: text(&outside.join("sub/a.txt")).unwrap(),
        seen: String::new(),
    };
    let done = put_back(&b.db, "r", &[other], false).unwrap();
    assert!(done.problems.is_empty());
    assert!(outside.join("sub/a.txt").exists());
}

#[test]
fn a_crash_in_the_middle_of_a_step_leaves_a_way_back() {
    let b = Bench::new();
    b.run("r", RunOptions::default());
    b.write("text.txt", "old");
    let mut session = begin(&b.db, "r", "step", &b.path("")).unwrap();
    b.write("text.txt", "half done");
    // As long as its process lives, nobody else speaks for it.
    assert_eq!(b.list("r"), []);
    // The process is gone: nobody ends the step.
    session.held = None;
    std::mem::forget(session);
    // A program that another test starts right now holds the lock with us for a
    // moment, until it is itself.
    let until = std::time::Instant::now() + std::time::Duration::from_secs(5);
    while b.list("r").is_empty() && std::time::Instant::now() < until {
        std::thread::sleep(std::time::Duration::from_millis(20));
    }
    assert_eq!(b.list("r"), [is("text.txt", Changed, Later)]);
    assert!(Store::of(&b.db).unwrap().open_steps().unwrap().is_empty());
    b.back("r", &["text.txt"], false);
    assert_eq!(b.read("text.txt").as_deref(), Some("old"));
}

#[test]
fn another_run_in_the_folder_is_waited_for() {
    let b = Bench::new();
    b.run("r", RunOptions::default());
    b.run("other", RunOptions::default());
    b.step("r", || b.write("text.txt", "x"));
    let first = begin(&b.db, "other", "step", &b.path("")).unwrap();
    let second = begin(&b.db, "r", "step", &b.path("")).unwrap();
    let done = b.back("r", &["text.txt"], false);
    assert_eq!(done.problems.len(), 1);
    b.write("text.txt", "both");
    drop(first);
    // Nobody can tell which of the two it was.
    assert_eq!(b.list("other"), [is("text.txt", Changed, Later)]);
    drop(second);
    assert_eq!(b.list("r"), [is("text.txt", New, Later)]);

    // A folder in the folder counts as well.
    b.write("docs/a.txt", "a");
    let whole = begin(&b.db, "r", "step", &b.path("")).unwrap();
    let part = begin(&b.db, "other", "step", &b.path("docs")).unwrap();
    b.write("docs/a.txt", "b");
    drop(part);
    let list = b.list("other");
    assert!(list.contains(&is("docs/a.txt", Changed, Later)), "{list:?}");
    let done = b.back("other", &["docs/a.txt"], false);
    assert_eq!(done.problems.len(), 1);
    drop(whole);
    assert!(b.list("r").contains(&is("docs/a.txt", Changed, Later)));
}

#[test]
fn steps_of_one_run_at_the_same_time_are_one_change() {
    let b = Bench::new();
    b.run("r", RunOptions::default());
    b.write("docs/a.txt", "one");
    let whole = begin(&b.db, "r", "step", &b.path("")).unwrap();
    b.write("docs/a.txt", "two");
    let part = begin(&b.db, "r", "step", &b.path("docs")).unwrap();
    b.write("docs/a.txt", "three");
    drop(part);
    drop(whole);
    assert_eq!(b.list("r"), [is("docs/a.txt", Changed, Ready)]);
    b.back("r", &["docs/a.txt"], false);
    assert_eq!(b.read("docs/a.txt").as_deref(), Some("one"));
}

#[test]
fn a_list_that_is_out_of_date_touches_nothing() {
    let b = Bench::new();
    b.run("r", RunOptions::default());
    b.write("text.txt", "old");
    b.step("r", || {
        b.write("text.txt", "by the run");
        b.write("new.txt", "by the run");
    });
    let ticked = b.chosen("r", &["text.txt", "new.txt"]);
    b.write("text.txt", "mine, after the list was made");
    b.write("new.txt", "mine too, after the list was made");
    let done = put_back(&b.db, "r", &ticked, false).unwrap();
    assert_eq!(done.problems.len(), 2);
    assert_eq!(
        b.read("text.txt").as_deref(),
        Some("mine, after the list was made")
    );
    assert!(b.read("new.txt").is_some());
    // The new list says so, and then it is the person's choice.
    assert_eq!(
        listed(&done),
        [is("new.txt", New, Later), is("text.txt", Changed, Later)]
    );
    assert!(b
        .back("r", &["text.txt", "new.txt"], false)
        .problems
        .is_empty());
}

#[test]
fn work_after_an_undo_is_never_undone_again() {
    let b = Bench::new();
    b.run("r", RunOptions::default());
    b.write("text.txt", "old");
    b.step("r", || b.write("text.txt", "by the run"));
    b.back("r", &["text.txt"], false);
    b.write("text.txt", "mine since then");
    assert_eq!(b.list("r"), [is("text.txt", Changed, Own)]);
    b.back("r", &["text.txt"], false);
    assert_eq!(b.read("text.txt").as_deref(), Some("mine since then"));
    // The work of the run is still kept.
    tidy(&b.db).unwrap();
    b.write("text.txt", "old");
    b.back("r", &["text.txt"], true);
    assert_eq!(b.read("text.txt").as_deref(), Some("by the run"));
}

#[test]
fn a_name_that_is_only_written_in_another_way_is_one_file() {
    let b = Bench::new();
    b.run("r", RunOptions::default());
    b.write("ReadMe.md", "old");
    b.write("Docs/a.txt", "a");
    b.step("r", || {
        std::fs::rename(b.path("ReadMe.md"), b.path("README.md")).unwrap();
        b.write("README.md", "new");
        std::fs::rename(b.path("Docs"), b.path("docs")).unwrap();
    });
    let after = [
        is("README.md", Changed, Ready),
        is("docs/a.txt", Changed, Ready),
    ];
    assert_eq!(b.list("r"), after);
    b.step("r", || b.write("README.md", "newer"));
    let all = ["README.md", "docs/a.txt"];
    let done = b.back("r", &all, false);
    assert!(done.problems.is_empty(), "{:?}", done.problems);
    // Some disks take `Docs` and `docs` for one folder.
    let one = b.work().join("DOCS").exists();
    assert_eq!(b.names(), ["Docs", "ReadMe.md"]);
    assert_eq!(b.read("ReadMe.md").as_deref(), Some("old"));
    assert!(listed(&done).iter().all(|(_, _, state)| *state == Undone));
    b.back("r", &all, true);
    let both = ["Docs", "README.md", "docs"];
    assert_eq!(b.names(), both[usize::from(one)..]);
    assert_eq!(b.read("README.md").as_deref(), Some("newer"));
    assert_eq!(b.list("r"), after);

    // Under its first name again, nothing is left to undo.
    b.run("two", RunOptions::default());
    b.step("two", || {
        std::fs::rename(b.path("README.md"), b.path("Readme.md")).unwrap();
    });
    b.step("two", || {
        std::fs::rename(b.path("Readme.md"), b.path("README.md")).unwrap();
    });
    assert_eq!(b.list("two"), []);
}

#[test]
fn what_was_never_looked_at_is_not_called_new() {
    let b = Bench::new();
    b.run("r", RunOptions::default());
    b.write("cache/CACHEDIR.TAG", "");
    b.write("cache/mine.txt", "mine");
    b.write("notes/a.txt", "a");
    b.step("r", || {
        std::fs::remove_file(b.path("cache/CACHEDIR.TAG")).unwrap();
        b.write("notes/CACHEDIR.TAG", "");
    });
    // Neither new nor deleted: only the looks are different.
    assert_eq!(b.list("r"), []);
}

#[cfg(unix)]
#[test]
fn a_folder_that_cannot_be_read_for_a_while_is_left_alone() {
    use std::os::unix::fs::PermissionsExt;
    let b = Bench::new();
    b.run("r", RunOptions::default());
    b.write("private/mine.txt", "mine");
    let may = |mode| {
        let mode = std::fs::Permissions::from_mode(mode);
        std::fs::set_permissions(b.path("private"), mode).unwrap();
    };
    may(0o000);
    if std::fs::read_dir(b.path("private")).is_ok() {
        // This person may read everything.
        return may(0o700);
    }
    b.step("r", || may(0o700));
    let list = changes(&b.db, "r").unwrap();
    assert!(list.files.is_empty() && list.partial);
    b.step("r", || may(0o000));
    assert_eq!(b.list("r"), []);
    may(0o700);
}

#[test]
fn a_file_and_a_folder_can_change_places() {
    let b = Bench::new();
    b.run("r", RunOptions::default());
    b.write("a", "a file");
    b.write("b/inside.txt", "in a folder");
    b.step("r", || {
        std::fs::remove_file(b.path("a")).unwrap();
        b.write("a/inside.txt", "in a folder now");
        std::fs::remove_dir_all(b.path("b")).unwrap();
        b.write("b", "a file now");
    });
    let all = ["a", "a/inside.txt", "b", "b/inside.txt"];
    let done = b.back("r", &all, false);
    assert!(done.problems.is_empty(), "{:?}", done.problems);
    assert_eq!(b.read("a").as_deref(), Some("a file"));
    assert_eq!(b.read("b/inside.txt").as_deref(), Some("in a folder"));
    let done = b.back("r", &all, true);
    assert!(done.problems.is_empty(), "{:?}", done.problems);
    assert_eq!(b.read("a/inside.txt").as_deref(), Some("in a folder now"));
    assert_eq!(b.read("b").as_deref(), Some("a file now"));
}

#[cfg(unix)]
#[test]
fn only_folders_that_the_run_made_go_and_never_through_a_link() {
    use std::os::unix::fs::symlink;
    let b = Bench::new();
    b.run("r", RunOptions::default());
    let outside = b.dir.path().join("outside");
    std::fs::create_dir_all(outside.join("empty")).unwrap();
    b.step("r", || {
        b.write("made/empty/a.txt", "a");
        b.write("made/b.txt", "b");
        b.write("other/c.txt", "c");
    });
    // Somebody put another folder in its place.
    std::fs::remove_dir_all(b.path("made")).unwrap();
    symlink(&outside, b.path("made")).unwrap();
    b.back("r", &["other/c.txt"], false);
    assert!(outside.join("empty").is_dir());
    assert_eq!(b.names(), ["made"]);
}

#[test]
fn an_undo_that_was_cut_off_is_finished_or_taken_back() {
    let b = Bench::new();
    let store = Store::of(&b.db).unwrap();
    b.write("text.txt", "old");
    let aside = |id: &str, end: &str| beside(Path::new(&b.path("text.txt")), id, end);
    // How far it came, and what is there afterwards.
    for (run, moved, placed) in [("a", false, false), ("b", true, false), ("c", true, true)] {
        b.write("text.txt", "old");
        b.run(run, RunOptions::default());
        b.step(run, || b.write("text.txt", "by the run"));
        let mut record = store.record(run).unwrap().unwrap();
        let path = b.path("text.txt");
        let mut budget = Budget::new(MAX_WORK, u64::MAX);
        let (was, _) = store.keep(Path::new(&path), &mut budget, true).unwrap();
        let change = record.changes.get_mut(&path).unwrap();
        change.trying = Some(Trying {
            id: run.into(),
            was: Some(was),
            again: false,
        });
        store.write(&store.run_path(run), &record).unwrap();
        std::fs::write(aside(run, "new"), "ol").unwrap();
        if moved {
            std::fs::rename(&path, aside(run, "old")).unwrap();
        }
        if placed {
            std::fs::remove_file(aside(run, "new")).unwrap();
            let before = store.record(run).unwrap().unwrap().changes[&path]
                .before
                .clone();
            make(&store, &before.unwrap(), Path::new(&path)).unwrap();
        }
        let state = if placed { Undone } else { Ready };
        assert_eq!(b.list(run), [is("text.txt", Changed, state)], "{run}");
        assert_eq!(b.names(), ["text.txt"], "{run}");
        let done = b.back(run, &["text.txt"], placed);
        assert!(done.problems.is_empty(), "{:?}", done.problems);
    }
    assert_eq!(b.read("text.txt").as_deref(), Some("by the run"));
}

/// Files that the person put back until Orchevia ended in the middle.
fn cut_off(b: &Bench, run: &str) -> (PathBuf, Trying) {
    b.write("text.txt", "old");
    b.run(run, RunOptions::default());
    b.step(run, || b.write("text.txt", "by the run"));
    b.write("text.txt", "mine");
    let store = Store::of(&b.db).unwrap();
    let mut record = store.record(run).unwrap().unwrap();
    let path = b.path("text.txt");
    let mut budget = Budget::new(MAX_WORK, u64::MAX);
    let (was, _) = store.keep(Path::new(&path), &mut budget, true).unwrap();
    let trying = Trying {
        id: run.into(),
        was: Some(was),
        again: false,
    };
    record.changes.get_mut(&path).unwrap().trying = Some(trying.clone());
    store.write(&store.run_path(run), &record).unwrap();
    (path.into(), trying)
}

#[test]
fn what_was_there_is_kept_when_nobody_can_tell_how_an_undo_ended() {
    let b = Bench::new();
    // The old version was there already, and the person went on with it.
    cut_off(&b, "a");
    b.write("text.txt", "old, and more");
    assert_eq!(b.list("a"), [is("text.txt", Changed, Own)]);
    tidy(&b.db).unwrap();
    assert_eq!(b.back("a", &["text.txt"], true).saved, ["text (kept).txt"]);
    assert_eq!(b.read("text (kept).txt").as_deref(), Some("mine"));
    assert_eq!(b.read("text.txt").as_deref(), Some("old, and more"));

    // It was put aside, and somebody wrote a new one at its place.
    let (path, trying) = cut_off(&b, "b");
    std::fs::rename(&path, beside(&path, &trying.id, "old")).unwrap();
    b.write("text.txt", "written meanwhile");
    assert_eq!(b.list("b"), [is("text.txt", Changed, Own)]);
    assert_eq!(
        b.back("b", &["text.txt"], true).saved,
        ["text (kept 2).txt"]
    );
    assert_eq!(b.read("text (kept 2).txt").as_deref(), Some("mine"));
    assert_eq!(b.read("text.txt").as_deref(), Some("written meanwhile"));

    // It never began.
    cut_off(&b, "c");
    assert_eq!(b.list("c"), [is("text.txt", Changed, Later)]);
}

#[cfg(unix)]
#[test]
fn a_cut_off_undo_never_goes_through_a_link() {
    let b = Bench::new();
    b.write("docs/a.txt", "old");
    b.run("r", RunOptions::default());
    b.step("r", || b.write("docs/a.txt", "by the run"));
    let store = Store::of(&b.db).unwrap();
    let mut record = store.record("r").unwrap().unwrap();
    let change = record.changes.values_mut().next().unwrap();
    change.trying = Some(Trying {
        id: "x".into(),
        was: change.after.clone(),
        again: false,
    });
    store.write(&store.run_path("r"), &record).unwrap();
    let outside = b.dir.path().join("outside");
    std::fs::rename(b.path("docs"), &outside).unwrap();
    std::os::unix::fs::symlink(&outside, b.path("docs")).unwrap();
    std::fs::rename(outside.join("a.txt"), outside.join(".orchevia-x.old")).unwrap();
    b.list("r");
    assert!(!outside.join("a.txt").exists());
    // In its own place again, it is taken back.
    std::fs::remove_file(b.path("docs")).unwrap();
    std::fs::rename(&outside, b.path("docs")).unwrap();
    assert_eq!(b.list("r"), [is("docs/a.txt", Changed, Ready)]);
    assert_eq!(b.read("docs/a.txt").as_deref(), Some("by the run"));
}

/// Some programs write to a file and give it its old time again.
/// Some programs give a file its old times again.
#[test]
fn another_text_with_the_same_times_is_newer_work() {
    let b = Bench::new();
    b.run("r", RunOptions::default());
    b.write("text.txt", "old");
    b.step("r", || b.write("text.txt", "by the run"));
    let path = PathBuf::from(b.path("text.txt"));
    let time = std::time::SystemTime::now() - std::time::Duration::from_secs(3600);
    let write = |text: &str| {
        let mut file = File::options().write(true).open(&path).unwrap();
        file.write_all(text.as_bytes()).unwrap();
        file.set_modified(time).unwrap();
    };
    write("by the run");
    let ticked = b.chosen("r", &["text.txt"]);
    write("by me, now");
    let done = put_back(&b.db, "r", &ticked, false).unwrap();
    assert_eq!(done.problems.len(), 1);
    assert_eq!(b.read("text.txt").as_deref(), Some("by me, now"));
    assert_eq!(listed(&done), [is("text.txt", Changed, Later)]);
}

#[test]
fn a_version_that_looks_the_same_from_outside_is_never_removed() {
    let b = Bench::new();
    b.run("r", RunOptions::default());
    b.write("text.txt", "old");
    b.step("r", || b.write("text.txt", "by the run"));
    let (store, path) = (Store::of(&b.db).unwrap(), PathBuf::from(b.path("text.txt")));
    let time = std::time::SystemTime::now() - std::time::Duration::from_secs(3600);
    let write = |text: &str| {
        let mut file = File::options().write(true).open(&path).unwrap();
        file.write_all(text.as_bytes()).unwrap();
        file.set_modified(time).unwrap();
    };
    write("by the run");
    let mut budget = Budget::new(MAX_WORK, u64::MAX);
    let (mut was, _) = store.keep(&path, &mut budget, true).unwrap();
    was.fresh = false;
    write("by me, now");
    assert!(!still(&path, &was));
    let record = store.record("r").unwrap().unwrap();
    let swap = Swap {
        path: b.path("text.txt"),
        rel_path: "text.txt".into(),
        folder: place_of(&record, &b.path("text.txt")).unwrap().0,
        here: path.clone(),
        to: path.clone(),
        id: "one".into(),
        was: Some(was),
        target: record.changes[&b.path("text.txt")].before.clone(),
    };
    assert!(matches!(swap.run(&store), Err(Failed::Undone(_))));
    assert_eq!(b.read("text.txt").as_deref(), Some("by me, now"));
    assert_eq!(b.names(), ["text.txt"]);
}

#[test]
fn a_file_that_could_not_be_removed_goes_later() {
    let b = Bench::new();
    b.run("r", RunOptions::default());
    b.write("text.txt", "old");
    b.step("r", || b.write("text.txt", "by the run"));
    b.back("r", &["text.txt"], false);
    let store = Store::of(&b.db).unwrap();
    let mut record = store.record("r").unwrap().unwrap();
    for (name, text) in [("ours", "by the run"), ("not-ours-any-more", "other")] {
        let path = beside(Path::new(&b.path("text.txt")), name, "old");
        std::fs::write(&path, "by the run").unwrap();
        let mut budget = Budget::new(MAX_WORK, u64::MAX);
        let (was, _) = store.keep(&path, &mut budget, true).unwrap();
        if text != "by the run" {
            std::fs::write(&path, text).unwrap();
        }
        record.aside.insert(path, was);
    }
    store.write(&store.run_path("r"), &record).unwrap();
    assert_eq!(b.list("r"), [is("text.txt", Changed, Undone)]);
    let left = b.names();
    assert_eq!(left, [".orchevia-not-ours-any-more.old", "text.txt"]);
    assert!(store.record("r").unwrap().unwrap().aside.is_empty());
}

#[cfg(unix)]
#[test]
fn what_cannot_be_read_for_a_while_deletes_no_copies() {
    use std::os::unix::fs::PermissionsExt;
    let b = Bench::new();
    b.run("r", RunOptions::default());
    b.write("text.txt", "old");
    b.step("r", || b.write("text.txt", "by the run"));
    let store = Store::of(&b.db).unwrap();
    let place = store.run_path("r");
    let may = |mode| std::fs::set_permissions(&place, std::fs::Permissions::from_mode(mode));
    may(0o000).unwrap();
    if std::fs::read(&place).is_ok() {
        return; // The administrator reads everything.
    }
    assert!(tidy(&b.db).is_err());
    assert!(changes(&b.db, "r").is_err());
    may(0o600).unwrap();
    assert_eq!(b.list("r"), [is("text.txt", Changed, Ready)]);
    // A damaged one names copies that nobody knows about.
    let whole = std::fs::read(&place).unwrap();
    std::fs::write(&place, "{").unwrap();
    assert!(tidy(&b.db).is_err());
    std::fs::write(&place, whole).unwrap();
    b.back("r", &["text.txt"], false);
    assert_eq!(b.read("text.txt").as_deref(), Some("old"));
}

#[test]
fn a_damaged_record_moves_nothing_outside_its_folder() {
    let b = Bench::new();
    let (path, trying) = cut_off(&b, "r");
    let store = Store::of(&b.db).unwrap();
    let whole = store.record("r").unwrap().unwrap();
    let path = text(&path).unwrap();
    let far = text(&b.dir.path().join("far.txt")).unwrap();
    std::fs::write(&far, "mine").unwrap();
    let up = b.path("sub/../../far.txt");
    let damage: [&dyn Fn(&mut Record); 5] = [
        &|record| record.changes.get_mut(&path).unwrap().name_was = Some(far.clone()),
        &|record| record.changes.get_mut(&path).unwrap().name_was = Some(up.clone()),
        &|record| {
            let trying = Some(Trying {
                id: "../../far".into(),
                ..trying.clone()
            });
            record.changes.get_mut(&path).unwrap().trying = trying;
        },
        &|record| {
            let entry = trying.was.clone().unwrap();
            record.aside.insert(PathBuf::from(&far), entry);
        },
        &|record| {
            let entry = trying.was.clone().unwrap();
            record.aside.insert(PathBuf::from(&path), entry);
        },
    ];
    for change in damage {
        let mut record: Record =
            serde_json::from_value(serde_json::to_value(&whole).unwrap()).unwrap();
        change(&mut record);
        store.write(&store.run_path("r"), &record).unwrap();
        assert!(changes(&b.db, "r").is_err());
        assert!(tidy(&b.db).is_err());
        assert_eq!(std::fs::read_to_string(&far).unwrap(), "mine");
        assert_eq!(b.read("text.txt").as_deref(), Some("mine"));
    }
    store.write(&store.run_path("r"), &whole).unwrap();
    assert_eq!(b.list("r").len(), 1);
}

/// Another run may have rows in the table, and what it did cannot be read.
#[test]
fn nothing_goes_back_when_nobody_knows_what_another_run_changed() {
    let b = Bench::new();
    b.write("table.csv", "old\n");
    b.write("own.txt", "old");
    for (run, table) in [("a", "old\na\n"), ("b", "old\na\nb\n")] {
        b.run(run, RunOptions::default());
        b.step(run, || {
            b.write("table.csv", table);
            if run == "a" {
                b.write("own.txt", "a");
            }
        });
    }
    let table = || {
        let files = changes(&b.db, "a").unwrap().files;
        let table = files.into_iter().find(|file| file.rel_path == "table.csv");
        table.unwrap()
    };
    assert_eq!(table().state, Later);
    assert_eq!(table().other.unwrap().run_id, "b");
    assert!(!table().unread);

    let store = Store::of(&b.db).unwrap();
    let place = store.run_path("b");
    let whole = std::fs::read(&place).unwrap();
    std::fs::write(&place, "{\"run\": ").unwrap();
    assert!(table().unread && table().other.is_none());
    let told = b.back("a", &["table.csv", "own.txt"], false).problems;
    assert_eq!(told.len(), 1, "{told:?}");
    assert_eq!(told[0].rel_path, "table.csv");
    assert!(told[0].problem.contains("cannot be read"), "{told:?}");
    assert_eq!(b.read("table.csv").as_deref(), Some("old\na\nb\n"));
    // A file that is as this run left it holds no work of another one.
    assert_eq!(b.read("own.txt").as_deref(), Some("old"));

    // Damaged long before this run, so it says nothing about later rows.
    let file = std::fs::File::options().write(true).open(&place).unwrap();
    let long_ago = std::time::SystemTime::now() - std::time::Duration::from_secs(3600);
    file.set_modified(long_ago).unwrap();
    assert!(!table().unread);
    std::fs::write(&place, whole).unwrap();
    assert_eq!(table().other.unwrap().run_id, "b");
}

#[test]
fn a_damaged_step_at_work_keeps_every_copy() {
    let b = Bench::new();
    b.run("r", RunOptions::default());
    b.write("text.txt", "old");
    let mut session = begin(&b.db, "r", "step", &b.path("")).unwrap();
    b.write("text.txt", "by the run");
    // Orchevia ends here.
    let store = session.store.clone();
    let (json, look) = (
        store.open_path(&session.id, "json"),
        store.open_path(&session.id, "look"),
    );
    session.held = None;
    std::mem::forget(session);
    for path in [json, look] {
        let whole = std::fs::read(&path).unwrap();
        std::fs::write(&path, "{").unwrap();
        assert!(tidy(&b.db).is_err());
        assert!(path.is_file());
        std::fs::write(&path, whole).unwrap();
    }
    assert_eq!(b.list("r"), [is("text.txt", Changed, Later)]);
    b.back("r", &["text.txt"], false);
    assert_eq!(b.read("text.txt").as_deref(), Some("old"));
}

#[test]
fn an_undo_that_was_cut_off_is_settled_before_the_run_goes_on() {
    let b = Bench::new();
    let (path, trying) = cut_off(&b, "r");
    // The old version was at its place, and only the note about it is missing.
    let store = Store::of(&b.db).unwrap();
    let record = store.record("r").unwrap().unwrap();
    let before = record.changes[&text(&path).unwrap()].before.clone();
    std::fs::rename(&path, beside(&path, &trying.id, "old")).unwrap();
    make(&store, &before.unwrap(), &path).unwrap();
    let steps = undone_steps(&b.db, "r").unwrap();
    assert_eq!(steps.into_iter().collect::<Vec<_>>(), ["step"]);
}

#[cfg(unix)]
#[test]
fn a_file_that_cannot_be_read_is_told() {
    use std::os::unix::fs::PermissionsExt;
    let b = Bench::new();
    b.run("r", RunOptions::default());
    b.write("sub/text.txt", "old");
    b.step("r", || b.write("sub/text.txt", "by the run"));
    let may = |mode| {
        let mode = std::fs::Permissions::from_mode(mode);
        std::fs::set_permissions(b.path("sub"), mode).unwrap();
    };
    may(0o000);
    let blind = std::fs::read_dir(b.path("sub")).is_err();
    let found = changes(&b.db, "r").unwrap();
    may(0o700);
    if blind {
        assert!(found.files.is_empty());
        assert_eq!(found.problems.len(), 1);
        assert_eq!(found.problems[0].rel_path, "sub/text.txt");
    }
}

#[test]
fn a_file_that_is_written_to_all_the_time_has_no_copy() {
    let b = Bench::new();
    b.run("r", RunOptions::default());
    b.write("log.txt", &"x".repeat(3_000_000));
    b.write("text.txt", "old");
    let (stop, path) = (
        Arc::new(std::sync::atomic::AtomicBool::new(false)),
        b.path("log.txt"),
    );
    let writer = std::thread::spawn({
        let stop = Arc::clone(&stop);
        move || {
            let mut file = std::fs::OpenOptions::new().append(true).open(path).unwrap();
            while !stop.load(std::sync::atomic::Ordering::SeqCst) {
                file.write_all(b"more").unwrap();
            }
        }
    });
    b.step("r", || b.write("text.txt", "new"));
    stop.store(true, std::sync::atomic::Ordering::SeqCst);
    writer.join().unwrap();
    assert_eq!(
        b.list("r"),
        [
            is("log.txt", Changed, NoCopy),
            is("text.txt", Changed, Ready)
        ]
    );
}

#[test]
fn the_steps_whose_files_went_back_are_known() {
    let b = Bench::new();
    b.run("r", RunOptions::default());
    let by = |step: &str, name: &str| {
        let session = begin(&b.db, "r", step, &b.path("")).unwrap();
        b.write(name, step);
        drop(session);
    };
    by("one", "a.txt");
    by("two", "a.txt");
    by("three", "b.txt");
    let undone = || {
        undone_steps(&b.db, "r")
            .unwrap()
            .into_iter()
            .collect::<Vec<_>>()
    };
    assert!(undone().is_empty());
    b.back("r", &["b.txt"], false);
    assert_eq!(undone(), ["three"]);
    b.back("r", &["a.txt"], false);
    assert_eq!(undone(), ["one", "three", "two"]);
    b.back("r", &["a.txt", "b.txt"], true);
    assert!(undone().is_empty());
}

#[test]
fn a_change_at_the_last_moment_wins() {
    let b = Bench::new();
    b.run("r", RunOptions::default());
    b.write("text.txt", "old");
    b.step("r", || b.write("text.txt", "by the run"));
    let store = Store::of(&b.db).unwrap();
    let path = PathBuf::from(b.path("text.txt"));
    let mut budget = Budget::new(MAX_WORK, u64::MAX);
    let (was, _) = store.keep(&path, &mut budget, true).unwrap();
    let before = store.record("r").unwrap().unwrap().changes[&b.path("text.txt")]
        .before
        .clone();
    let swap = |was: Option<Entry>| Swap {
        path: b.path("text.txt"),
        rel_path: "text.txt".into(),
        folder: b.path("").trim_end_matches('/').into(),
        here: path.clone(),
        to: path.clone(),
        id: "x".into(),
        was,
        target: before.clone(),
    };
    b.write("text.txt", "mine");
    assert!(swap(Some(was)).run(&store).is_err());
    assert_eq!(b.read("text.txt").as_deref(), Some("mine"));
    // It was not there a moment ago.
    assert!(swap(None).run(&store).is_err());
    assert_eq!(b.read("text.txt").as_deref(), Some("mine"));
    assert_eq!(b.names(), ["text.txt"]);
}

#[test]
fn a_damaged_copy_is_never_put_back() {
    let b = Bench::new();
    b.run("r", RunOptions::default());
    b.write("text.txt", "old");
    b.step("r", || b.write("text.txt", "by the run"));
    let store = Store::of(&b.db).unwrap();
    let before = store.record("r").unwrap().unwrap().changes[&b.path("text.txt")]
        .before
        .clone();
    std::fs::write(store.copy_path(&before.unwrap().hash.unwrap()), "").unwrap();
    let done = b.back("r", &["text.txt"], false);
    assert_eq!(done.problems.len(), 1);
    assert_eq!(b.read("text.txt").as_deref(), Some("by the run"));
    assert_eq!(b.names(), ["text.txt"]);
}

#[cfg(unix)]
#[test]
fn a_pipe_in_the_folder_holds_nothing_up() {
    let b = Bench::new();
    b.run("r", RunOptions::default());
    let pipe = |name: &str| {
        let made = std::process::Command::new("mkfifo")
            .arg(b.path(name))
            .status();
        assert!(made.unwrap().success());
    };
    pipe(".git");
    pipe("pipe");
    b.step("r", || b.write("text.txt", "x"));
    assert_eq!(b.list("r"), [is("text.txt", New, Ready)]);
    std::fs::remove_file(b.path(".git")).unwrap();
    std::fs::create_dir(b.path(".git")).unwrap();
    pipe(".git/HEAD");
    b.step("r", || {
        std::fs::remove_file(b.path("pipe")).unwrap();
        b.write("pipe", "a file now");
    });
    // Nobody can make the pipe again, so its file is not called new.
    assert_eq!(b.list("r"), [is("text.txt", New, Ready)]);
}

#[test]
fn copies_never_take_more_than_their_room() {
    let b = Bench::new();
    let store = Store::of(&b.db).unwrap();
    store.make().unwrap();
    b.write("a.txt", "0123456789");
    let path = PathBuf::from(b.path("a.txt"));
    let mut budget = Budget::new(MAX_WORK, 9);
    assert!(store.keep(&path, &mut budget, false).is_err());
    assert!(store.sizes().is_empty());
    let mut late = Budget::new(Duration::ZERO, 100);
    std::thread::sleep(Duration::from_millis(2));
    assert!(store.keep(&path, &mut late, false).is_err());
    // The same content takes no room again.
    let mut budget = Budget::new(MAX_WORK, 10);
    assert!(store.keep(&path, &mut budget, false).is_ok());
    let mut budget = Budget::new(MAX_WORK, 10);
    assert!(store.keep(&path, &mut budget, true).is_ok());
    assert_eq!(budget.bytes, 10);
    assert_eq!(store.sizes().len(), 1);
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
    assert!(begin(&b.db, "practice", "step", &b.path("")).is_none());
    assert!(begin(&b.db, "r", "step", "/").is_none());
    let home = crate::paths::home().unwrap();
    assert!(begin(&b.db, "r", "step", home.to_str().unwrap()).is_none());
    // Orchevia's own data is in there.
    assert!(begin(&b.db, "r", "step", b.dir.path().to_str().unwrap()).is_none());
    assert!(changes(&b.db, "r").unwrap().files.is_empty());

    b.step("r", || b.write("text.txt", "x"));
    assert!(tidy(&b.db).unwrap() == 0 && b.list("r").len() == 1);
    b.db.set_setting(SETTING, "0").unwrap();
    assert!(begin(&b.db, "r", "step", &b.path("")).is_none());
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
    // The last look goes with its run, also when it found no change.
    b.write("other/private.txt", "private");
    b.run("looked", RunOptions::default());
    let part = begin(&b.db, "looked", "step", &b.path("other")).unwrap();
    // Nothing goes while a step works.
    assert_eq!(tidy(&b.db).unwrap(), 3 + 6 + 10 + 7);
    drop(part);
    b.db.delete_run("looked").unwrap();
    assert_eq!(tidy(&b.db).unwrap(), 3 + 6 + 10);
    let mut old = store.record("old").unwrap().unwrap();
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

#[test]
fn runs_that_change_nothing_push_no_other_run_out() {
    let b = Bench::new();
    let store = Store::of(&b.db).unwrap();
    b.write("text.txt", "one");
    b.run("changed", RunOptions::default());
    b.step("changed", || b.write("text.txt", "two"));
    for number in 0..30 {
        let run = format!("watch-{number}");
        b.run(&run, RunOptions::default());
        b.step(&run, || ());
        assert!(store.record(&run).unwrap().is_none());
    }
    // More runs with changes than there were places for before.
    for number in 0..30 {
        let run = format!("other-{number}");
        b.run(&run, RunOptions::default());
        b.step(&run, || b.write("other.txt", &run));
    }
    tidy(&b.db).unwrap();
    assert_eq!(b.list("changed"), [is("text.txt", Changed, Ready)]);
    b.back("changed", &["text.txt"], false);
    assert_eq!(b.read("text.txt").as_deref(), Some("one"));
}

#[test]
fn only_the_days_and_the_room_end_an_undo_however_many_runs_there_are() {
    let many = 1_100;
    let b = Bench::new();
    let store = Store::of(&b.db).unwrap();
    b.write("text.txt", "one");
    b.run("first", RunOptions::default());
    b.step("first", || b.write("text.txt", "two"));
    b.run("later", RunOptions::default());
    b.step("later", || b.write("other.txt", "new"));
    let runs = format!(
        "WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < {many})
         INSERT INTO runs(id, workflow_id, status, started_at)
         SELECT 'many-' || i, 'w', 'succeeded', '2026-12-28T10:00:00+00:00' FROM n;"
    );
    b.db.connection().unwrap().execute_batch(&runs).unwrap();
    let mut record = store.record("later").unwrap().unwrap();
    for number in 1..=many {
        record.run = format!("many-{number}");
        let note = serde_json::to_vec(&record).unwrap();
        std::fs::write(store.run_path(&record.run), note).unwrap();
    }
    tidy(&b.db).unwrap();
    assert_eq!(b.list("first"), [is("text.txt", Changed, Ready)]);
    b.back("first", &["text.txt"], false);
    assert_eq!(b.read("text.txt").as_deref(), Some("one"));
}

#[test]
fn the_oldest_copies_go_when_there_is_no_room_and_never_the_own_work_of_a_run() {
    let b = Bench::new();
    let store = Store::of(&b.db).unwrap();
    let mut copies = Vec::new();
    for (number, run) in ["undone", "oldest", "middle", "newest"].iter().enumerate() {
        let name = format!("{run}.txt");
        b.write(&name, &format!("before {run}"));
        b.run(run, RunOptions::default());
        b.step(run, || b.write(&name, &format!("by {run}")));
        if number == 0 {
            b.back("undone", &["undone.txt"], false);
        }
        let record = store.record(run).unwrap().unwrap();
        let before = record.changes.values().next().unwrap().before.clone();
        copies.push(store.copy_path(&before.unwrap().hash.unwrap()));
    }
    // Two of these fit, with nothing else. No byte of them is on the disk.
    for copy in &copies[1..] {
        let file = std::fs::OpenOptions::new().write(true).open(copy).unwrap();
        file.set_len(KEEP_BYTES / 2 - 100_000).unwrap();
    }
    assert!(tidy(&b.db).unwrap() < KEEP_BYTES);
    let there = |run: &str| store.record(run).unwrap().is_some();
    assert_eq!(
        ["undone", "oldest", "middle", "newest"].map(there),
        [true, false, true, true]
    );
    assert_eq!(copies.iter().filter(|copy| copy.is_file()).count(), 3);
    // Without any room, only what a person put back stays.
    let file = std::fs::OpenOptions::new().write(true).open(&copies[3]);
    file.unwrap().set_len(KEEP_BYTES + 1).unwrap();
    tidy(&b.db).unwrap();
    assert_eq!(
        ["undone", "middle", "newest"].map(there),
        [true, false, false]
    );
    b.back("undone", &["undone.txt"], true);
    assert_eq!(b.read("undone.txt").as_deref(), Some("by undone"));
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

/// A step whose files the person put back as they were before is not done any
/// more, whatever the run says about it.
#[tokio::test]
async fn going_on_does_undone_steps_again() {
    let b = Bench::new();
    let step = |id: &str, script: &str| {
        json!({"id": id, "type": "command", "position": {"x": 0, "y": 0},
            "config": {"executable": "sh", "args": ["-c", script]}})
    };
    let workflow: Workflow = serde_json::from_value(json!({
        "schemaVersion": crate::CURRENT_SCHEMA_VERSION, "id": "w", "name": "W",
        "defaults": {"repoDir": b.path("")},
        "nodes": [
            {"id": "start", "type": "start", "config": {}, "position": {"x": 0, "y": 0}},
            step("one", "echo one > one.txt"),
            step("two", "echo two > two.txt"),
            step("last", "test -f ../fixed && cat one.txt two.txt > all.txt"),
            {"id": "end", "type": "end", "config": {}, "position": {"x": 0, "y": 0}}],
        "edges": [
            {"id": "a", "source": "start", "target": "two"},
            // Not at the same time: a file that appears then belongs to both.
            {"id": "b", "source": "two", "target": "one"},
            {"id": "c", "source": "one", "target": "last"},
            {"id": "e", "source": "last", "target": "end"}],
    }))
    .unwrap();
    b.db.upsert_workflow(&workflow).unwrap();
    let engine = Engine::new(Arc::clone(&b.db), CancellationRegistry::default());
    engine.start_run(&workflow, "r", &HashMap::new()).unwrap();
    engine.execute(workflow.clone(), "r".into()).await;
    assert_eq!(
        b.db.get_run("r").unwrap().unwrap().status,
        RunStatus::Failed
    );
    assert!(engine.ways_on("r").unwrap().again.is_empty());

    b.back("r", &["one.txt"], false);
    assert!(b.read("one.txt").is_none());
    let again = engine.ways_on("r").unwrap().again;
    assert_eq!((again.len(), again[0].id.as_str()), (1, "one"));
    std::fs::write(b.work().join("../fixed"), "").unwrap();
    let go_on = async |from: &str, id: &str| {
        engine.go_on(from, id, false, None, id).unwrap();
        engine.execute(workflow.clone(), id.into()).await;
        b.db.get_run(id).unwrap().unwrap().status
    };
    assert_eq!(go_on("r", "again").await, RunStatus::Succeeded);
    assert_eq!(b.read("all.txt").as_deref(), Some("one\ntwo\n"));
    // It was done by the run that went on, so nothing of it is missing there.
    assert!(undone_steps(&b.db, "again").unwrap().is_empty());
}

/// An item without its files starts again, with every step that worked.
#[tokio::test]
async fn going_on_tells_all_steps_of_an_item_without_its_files() {
    let b = Bench::new();
    let step = |id: &str, script: &str| {
        json!({"id": id, "type": "command", "position": {"x": 0, "y": 0},
            "config": {"executable": "sh", "args": ["-c", script]}})
    };
    let flow = |id: &str, steps: serde_json::Value| -> Workflow {
        let end =
            |id: &str| json!({"id": id, "type": id, "config": {}, "position": {"x": 0, "y": 0}});
        let mut nodes = vec![end("start")];
        nodes.extend(steps.as_array().unwrap().iter().cloned());
        nodes.push(end("end"));
        let edges: Vec<_> = (nodes.windows(2))
            .map(|two| json!({"id": two[0]["id"], "source": two[0]["id"], "target": two[1]["id"]}))
            .collect();
        let workflow: Workflow = serde_json::from_value(json!({
            "schemaVersion": crate::CURRENT_SCHEMA_VERSION, "id": id, "name": id,
            "defaults": {"repoDir": b.path("")}, "nodes": nodes, "edges": edges,
        }))
        .unwrap();
        b.db.upsert_workflow(&workflow).unwrap();
        workflow
    };
    let write = step("write", "echo one > one.txt");
    flow("child", json!([write, step("send", "echo sent >> ../log")]));
    let call = json!({"id": "call", "type": "workflow", "position": {"x": 0, "y": 0},
        "config": {"workflowId": "child"}});
    let top = flow("top", json!([call, step("last", "false")]));
    let engine = Engine::new(Arc::clone(&b.db), CancellationRegistry::default());
    engine.start_run(&top, "r", &HashMap::new()).unwrap();
    engine.execute(top.clone(), "r".into()).await;
    assert!(engine.ways_on("r").unwrap().again.is_empty());
    b.back("r", &["one.txt"], false);
    let again = engine.ways_on("r").unwrap().again;
    let ids: Vec<_> = again.iter().map(|step| step.id.as_str()).collect();
    assert_eq!(ids, ["call[1]/write", "call[1]/send"]);
    engine.go_on("r", "again", false, None, "again").unwrap();
    engine.execute(top, "again".into()).await;
    let log = std::fs::read_to_string(b.work().join("../log")).unwrap();
    assert_eq!(log, "sent\nsent\n");
}

#[test]
#[ignore = "measures a folder of this computer"]
fn how_long_a_look_takes() {
    let b = Bench::new();
    let store = Store::of(&b.db).unwrap();
    store.make().unwrap();
    let folder = PathBuf::from(std::env::var("ORCHEVIA_LOOK").unwrap());
    let at = Instant::now();
    let first = look(&folder, None, None, Some(&store));
    let took = at.elapsed();
    let at = Instant::now();
    look(&folder, None, Some(&first), Some(&store));
    println!(
        "{} files, whole {}: first {took:?}, later {:?}, {} bytes of notes",
        first.files.len(),
        first.whole,
        at.elapsed(),
        serde_json::to_vec(&first).unwrap().len()
    );
}

#[test]
fn a_file_that_was_not_read_is_no_unchanged_one_where_times_tell_little() {
    let read = |hash: Option<&str>| Entry {
        size: 1,
        times: [1, 1],
        mode: 0,
        id: 0,
        hash: hash.map(String::from),
        link: None,
        fresh: false,
    };
    let (known, unknown) = (read(Some("a")), read(None));
    assert!(known.untouched(&unknown) && known.untouched(&known));
    assert!(known.is_unsure(&unknown, false) && unknown.is_unsure(&unknown, false));
    assert!(!known.is_unsure(&known, false));
    // Unix has a time that no program can set.
    assert!(!unknown.is_unsure(&unknown, true));
    let link = Entry {
        link: Some("a".into()),
        ..read(None)
    };
    assert!(!link.is_unsure(&link, false));
    // A file that is gone, or was not there, leaves no doubt.
    let unsure = |a: Option<&Entry>, b: Option<&Entry>| super::is_unsure(a, b, false);
    assert!(unsure(Some(&known), Some(&unknown)));
    assert!(!unsure(Some(&known), Some(&known)));
    assert!(!unsure(Some(&unknown), None) && !unsure(None, None));
}

/// Whatever it takes to compare the files, the copies are kept.
#[test]
fn a_file_too_big_for_a_copy_takes_nothing_from_the_others() {
    let b = Bench::new();
    let store = Store::of(&b.db).unwrap();
    store.make().unwrap();
    b.write("small.txt", "small");
    let big = b.path("a-big.bin");
    std::fs::File::create(&big)
        .and_then(|file| file.set_len(MAX_FILE + 1))
        .unwrap();
    let look = look(&b.work(), None, None, Some(&store));
    assert!(look.whole);
    let small = look.files[&b.path("small.txt")].hash.clone().unwrap();
    assert!(store.copy_path(&small).is_file());
    // Elsewhere it is read, only to compare it later.
    assert_eq!(look.files[&big].hash.is_some(), !TIMES_TELL);
}

#[test]
fn a_glance_tells_work_from_what_reading_leaves_behind() {
    let bench = Bench::new();
    let folder = bench.path("");
    let git = |args: &[&str]| {
        let who = ["-c", "user.name=T", "-c", "user.email=t@example.com"];
        let all = [&who[..], args].concat();
        let done = std::process::Command::new("git")
            .args(all)
            .current_dir(&folder)
            .output()
            .unwrap();
        assert!(done.status.success(), "{args:?}: {done:?}");
    };
    git(&["init", "-q"]);
    bench.write("menu.txt", "Soup");
    bench.write(".gitignore", "node_modules\n");
    bench.write("node_modules/pan/index.js", "1");
    git(&["add", "menu.txt", ".gitignore"]);
    git(&["commit", "-q", "-m", "Menu"]);
    bench.write("menu.txt", "Bread");
    let after = |work: &dyn Fn()| {
        let before = Glance::of(&folder).unwrap();
        work();
        before.changed()
    };
    assert_eq!(after(&|| {}), Some(false));
    // Git writes down what it looked at.
    let reads = || {
        let index = File::options().append(true).open(bench.path(".git/index"));
        index.unwrap().set_modified(SystemTime::UNIX_EPOCH).unwrap();
        git(&["status", "--short"]);
        bench.write(".git/FETCH_HEAD", "");
    };
    assert_eq!(after(&reads), Some(false));
    assert_eq!(after(&|| git(&["add", "menu.txt"])), Some(true));
    assert_eq!(after(&|| git(&["commit", "-q", "-m", "Bread"])), Some(true));
    assert_eq!(after(&|| git(&["switch", "-q", "-c", "soup"])), Some(true));
    // Also a program that has nothing to do with the step writes there.
    assert_eq!(after(&|| git(&["tag", "one"])), None);
    let packages = || bench.write("node_modules/pan/index.js", "22");
    assert_eq!(after(&packages), None);
    let cache = || std::fs::create_dir(bench.path(".cache")).unwrap();
    assert_eq!(after(&cache), None);
    // A repository inside this one has its own list.
    bench.write("inside/plan.txt", "1");
    let inside = bench.path("inside");
    git(&["-C", &inside, "init", "-q"]);
    let staged = || git(&["-C", &inside, "add", "plan.txt"]);
    assert_eq!(after(&staged), None);
    // So does a copy of a project that keeps it somewhere else.
    git(&["-C", &inside, "commit", "-q", "-m", "Plan"]);
    let away = bench.dir.path().join("away");
    std::fs::rename(&inside, &away).unwrap();
    git(&[
        "-C",
        away.to_str().unwrap(),
        "worktree",
        "add",
        "-q",
        &inside,
    ]);
    bench.write("inside/plan.txt", "2");
    assert_eq!(after(&|| {}), Some(false));
    let staged = || git(&["-C", &inside, "add", "plan.txt"]);
    assert_eq!(after(&staged), None);
    assert_eq!(after(&|| bench.write("menu.txt", "Rice")), Some(true));

    // The other copy of a repository keeps this outside its folder.
    let copy = bench.dir.path().join("copy");
    let copy = copy.to_str().unwrap();
    git(&["worktree", "add", "-q", copy]);
    let before = Glance::of(copy).unwrap();
    assert_eq!(before.changed(), Some(false));
    // Git reads there too, and writes down what it looked at.
    let index = bench.path(".git/worktrees/copy/index");
    let index = File::options().append(true).open(index).unwrap();
    index.set_modified(SystemTime::UNIX_EPOCH).unwrap();
    git(&["-C", copy, "status", "--short"]);
    assert_eq!(before.changed(), Some(false));
    git(&["-C", copy, "commit", "-q", "--allow-empty", "-m", "Empty"]);
    assert_eq!(before.changed(), Some(true));
}
