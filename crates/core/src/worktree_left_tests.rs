use super::super::left_behind::{list, look_at, remove, LeftBehind, LookedAt};
use super::*;
use crate::process::test_support::symlink;
use std::time::{Duration, SystemTime};

/// A finished run with this work in its copy.
async fn left(b: &Bench, id: &str, script: &str) -> PathBuf {
    let (kind, config) = command(script);
    let wf = b.workflow(&[("work", kind, config)]);
    b.run(&wf, id).await;
    PathBuf::from(b.worktree(id).path)
}

fn item(b: &Bench, path: &Path) -> Option<LeftBehind> {
    let all = list(&b.db).unwrap();
    all.into_iter().find(|one| Path::new(&one.path) == path)
}

fn look_now(b: &Bench, path: &Path) -> LookedAt {
    look_at(&b.db, path.to_str().unwrap()).unwrap()
}

fn take_away(b: &Bench, path: &Path) -> Result<WorktreeRemoval, String> {
    remove(&b.db, path.to_str().unwrap())
}

/// As if nobody did anything there for two days.
fn long_ago(copy: &Path) {
    let admin = admin_dir(copy).unwrap();
    let then = SystemTime::now() - Duration::from_secs(48 * 60 * 60);
    for name in [OWNER_FILE, "HEAD", "index", "logs/HEAD"] {
        let file = std::fs::File::options().write(true).open(admin.join(name));
        file.unwrap().set_modified(then).unwrap();
    }
}

const SAVE: &str = "git checkout -qb saved && git add . && git commit -qm Saved";

#[tokio::test]
async fn a_copy_goes_only_after_git_has_all_of_the_work() {
    let b = Bench::new();
    assert_eq!(list(&b.db).unwrap(), []);
    let copy = left(&b, "run-one", "echo more >> a.txt").await;
    let found = item(&b, &copy).unwrap();
    assert_eq!(found.run_id.as_deref(), Some("run-one"));
    assert_eq!(found.workflow.as_deref(), Some("Tickets"));
    assert_eq!(found.repo, b.dir());
    assert!(found.made_at.is_some() && found.stays.is_none());
    let looked = look_now(&b, &copy);
    let reason = looked.stays.unwrap();
    assert!(reason.contains("not committed: a.txt"), "{reason}");
    assert!(looked.whole && looked.bytes > 0);
    let answer = take_away(&b, &copy).unwrap();
    assert!(!answer.removed && answer.reason == Some(reason));
    assert!(copy.is_dir());

    sh(&copy, SAVE);
    assert_eq!(look_now(&b, &copy).stays, None);
    assert!(take_away(&b, &copy).unwrap().removed);
    assert!(!copy.exists());
    assert_eq!(list(&b.db).unwrap(), []);
    // The run knows it, and the work is still on its branch.
    let removed = b.worktree("run-one").removed.unwrap();
    assert_eq!(removed.branch.as_deref(), Some("saved"));
    assert_eq!(
        sh(
            b.project.path(),
            "git show saved:a.txt; git worktree list | wc -l"
        )
        .replace(' ', ""),
        "one\nmore\n1"
    );
    b.assert_project_untouched();
    assert!(take_away(&b, &copy).unwrap_err().contains("not there"));
}

#[tokio::test]
async fn each_reason_to_keep_a_copy_keeps_it() {
    let b = Bench::new();
    for (id, script, reason) in [
        ("new", "echo new > new.txt", "not committed: new.txt"),
        ("ignored", "echo KEY=1 > .env", "Git ignores"),
        (
            "loose",
            "echo more >> a.txt; git commit -qam Loose",
            "not on any branch",
        ),
        ("locked", "git worktree lock \"$PWD\"", "locked it in Git."),
        (
            "reason",
            "git worktree lock --reason 'On a USB stick' \"$PWD\"",
            "locked it in Git: On a USB stick.",
        ),
        ("failed", "exit 1", "failed and can still go on there"),
    ] {
        let copy = left(&b, id, script).await;
        let stays = look_now(&b, &copy).stays.unwrap_or_default();
        assert!(stays.contains(reason), "{id}: {stays}");
        let answer = take_away(&b, &copy).unwrap();
        assert!(!answer.removed && answer.ignored.is_empty(), "{answer:?}");
        assert_eq!(answer.reason, Some(stays), "{id}");
        assert!(copy.is_dir(), "{id}");
    }

    // It waits for a person, and then it is still going.
    let wf = b.workflow(&[("ok", "approval", json!({"message": "Go on?"}))]);
    b.run(&wf, "waits").await;
    let copy = PathBuf::from(b.worktree("waits").path);
    let stays = |copy: &Path| item(&b, copy).unwrap().stays.unwrap_or_default();
    assert!(stays(&copy).contains("waits for you"));
    assert!(!take_away(&b, &copy).unwrap().removed);
    let set = "UPDATE runs SET status = 'running' WHERE id = 'waits'";
    b.db.connection().unwrap().execute(set, []).unwrap();
    assert!(stays(&copy).contains("still works in it"));
    assert!(!take_away(&b, &copy).unwrap().removed);
    assert!(copy.is_dir());

    // Without the project, nothing tells whose folder this is.
    let copy = left(&b, "moved", "echo more >> a.txt").await;
    let away = tempfile::tempdir().unwrap();
    std::fs::rename(b.project.path().join(".git"), away.path().join("git")).unwrap();
    assert!(stays(&copy).contains("cannot tell"));
    assert!(!take_away(&b, &copy).unwrap().removed);
    assert!(copy.join("a.txt").is_file());
    // So Orchevia does not look through it or show it either.
    let looked = look_now(&b, &copy);
    assert_eq!((looked.bytes, looked.whole), (0, false));
    let opened = super::super::left_behind::open(&b.db, copy.to_str().unwrap());
    assert!(opened.unwrap_err().contains("cannot tell"));
}

/// Tools write the one and a step may have written the other.
#[tokio::test]
async fn an_ignored_file_that_no_tool_is_known_to_write_keeps_a_copy() {
    let b = Bench::new();
    let copy = left(&b, "run-one", "echo more >> a.txt").await;
    std::fs::write(copy.join(".gitignore"), "build/\ndist/\n").unwrap();
    sh(&copy, SAVE);
    for folder in ["build", "dist"] {
        std::fs::create_dir(copy.join(folder)).unwrap();
    }
    for name in ["build/main.o", "dist/index.html", "dist/manifest.json"] {
        std::fs::write(copy.join(name), "x").unwrap();
    }
    assert_eq!(look_now(&b, &copy).stays, None);
    let only = copy.join("build/only-copy.json");
    std::fs::write(&only, "{}").unwrap();
    let stays = look_now(&b, &copy).stays.unwrap_or_default();
    assert!(stays.contains("exist only there: build/"), "{stays}");
    assert!(!take_away(&b, &copy).unwrap().removed);
    assert!(only.is_file());
    std::fs::remove_file(only).unwrap();
    assert!(take_away(&b, &copy).unwrap().removed);
}

/// Git refuses to remove such a folder, and Orchevia never forces it.
#[tokio::test]
async fn a_copy_with_submodules_stays_and_says_what_to_do() {
    let b = Bench::new();
    let library = tempfile::tempdir().unwrap();
    sh(
        library.path(),
        "git init -q -b main && git config user.email t@example.com && git config user.name T \
         && echo code > lib.txt && git add . && git commit -qm Library",
    );
    let from = in_script(library.path());
    let files = "git -c protocol.file.allow=always submodule";
    sh(
        b.project.path(),
        &format!("{files} --quiet add {from} lib && git commit -qm Submodule -- .gitmodules lib"),
    );
    // Its folder is empty in a copy, and then the copy goes.
    let copy = left(&b, "empty", "test ! -e lib/lib.txt").await;
    assert!(!copy.exists());

    let fetch = format!("{files} --quiet update --init && test -e lib/lib.txt");
    let copy = left(&b, "fetched", &fetch).await;
    let kept = b.worktree("fetched").kept.unwrap();
    assert!(kept.starts_with("It has submodules"), "{kept}");
    assert_eq!(look_now(&b, &copy).stays.as_deref(), Some(kept.as_str()));
    let answer = take_away(&b, &copy).unwrap();
    assert_eq!((answer.removed, answer.reason), (false, Some(kept)));
    assert!(copy.join("lib/lib.txt").is_file());
    // Work in it comes first.
    std::fs::write(copy.join("lib/lib.txt"), "mine").unwrap();
    let stays = look_now(&b, &copy).stays.unwrap();
    assert!(stays.contains("not committed: lib"), "{stays}");
    std::fs::remove_dir_all(&copy).unwrap();
    assert_eq!(item(&b, &copy), None);
}

/// Git's list of the files is longer than what one answer keeps.
#[tokio::test]
async fn a_hidden_change_is_found_in_a_project_with_many_files() {
    let b = Bench::new();
    let name = "n".repeat(100);
    let script = format!(
        "mkdir many; i=1000; while [ $i -lt 4000 ]; do : > many/{name}$i.txt; i=$((i+1)); done; \
         git checkout -qb many; git add many; git commit -qm Many; \
         git update-index --skip-worktree many/{name}3999.txt; echo secret > many/{name}3999.txt"
    );
    let copy = left(&b, "run-one", &script).await;
    let stays = look_now(&b, &copy).stays.unwrap_or_default();
    assert!(stays.contains("3999.txt"), "{stays}");
    assert!(!take_away(&b, &copy).unwrap().removed);
    // Without the change it goes, however many files there are.
    std::fs::write(copy.join(format!("many/{name}3999.txt")), "").unwrap();
    assert!(take_away(&b, &copy).unwrap().removed);
    assert!(!copy.exists());
}

#[tokio::test]
async fn what_changed_after_the_list_was_made_counts() {
    let b = Bench::new();
    let copy = left(&b, "run-one", "echo more >> a.txt").await;
    sh(&copy, SAVE);
    assert_eq!(item(&b, &copy).unwrap().stays, None);
    assert_eq!(look_now(&b, &copy).stays, None);
    std::fs::write(copy.join("later.txt"), "x").unwrap();
    let answer = take_away(&b, &copy).unwrap();
    assert!(!answer.removed);
    assert!(answer.reason.unwrap().contains("later.txt"));
    assert_eq!(std::fs::read(copy.join("later.txt")).unwrap(), b"x");
}

#[tokio::test]
async fn a_copy_without_its_run_is_known_by_its_mark() {
    let b = Bench::new();
    let copy = left(&b, "run-one", "echo more >> a.txt").await;
    assert!(b.db.delete_run("run-one").unwrap());
    let found = item(&b, &copy).unwrap();
    assert_eq!((found.run_id, found.workflow), (None, None));
    assert_eq!(found.repo, b.dir());
    // Another Orchevia may be at work there.
    assert!(found.stays.unwrap().contains("last 24 hours"));
    assert!(!take_away(&b, &copy).unwrap().removed);
    long_ago(&copy);
    assert_eq!(item(&b, &copy).unwrap().stays, None);
    assert!(look_now(&b, &copy).stays.unwrap().contains("a.txt"));
    assert!(!take_away(&b, &copy).unwrap().removed);
    sh(&copy, SAVE);
    long_ago(&copy);
    // The workspace folder is another one now. A run remembers the old one.
    left(&b, "run-two", "echo more >> a.txt").await;
    let other = tempfile::tempdir().unwrap();
    let setting = crate::workspace::WORKSPACE_ROOT_SETTING;
    let other = other.path().to_str().unwrap();
    b.db.set_setting(setting, other).unwrap();
    assert!(take_away(&b, &copy).unwrap().removed);
    assert!(!copy.exists());
    b.assert_project_untouched();
}

#[tokio::test]
async fn a_folder_that_only_looks_like_a_copy_is_not_on_the_list() {
    let b = Bench::new();
    let copy = left(&b, "run-one", "echo more >> a.txt").await;
    let project = copy.parent().unwrap();
    // The right name and place, and even a mark where Orchevia puts none.
    let named = project.join("DEMO-42-runtwo");
    std::fs::create_dir_all(&named).unwrap();
    std::fs::write(named.join(OWNER_FILE), "run-one").unwrap();
    // A worktree that the person made there.
    let own = project.join("DEMO-43-mine");
    let add = format!("git worktree add -q --detach {}", in_script(&own));
    sh(b.project.path(), &add);
    // A copy of the copy: Git's record is that of the first.
    let twin = project.join("DEMO-44-twin");
    sh(
        project,
        &format!("cp -R {} {}", in_script(&copy), in_script(&twin)),
    );
    // A link to it.
    let link = project.join("DEMO-45-link");
    symlink(&copy, &link).unwrap();
    let listed: Vec<_> = list(&b.db).unwrap();
    assert_eq!(listed.len(), 1, "{listed:?}");
    sh(&copy, SAVE);
    for folder in [&named, &own, &twin, &link, &b.project.path().to_path_buf()] {
        assert!(take_away(&b, folder).is_err(), "{}", folder.display());
        assert!(look_at(&b.db, folder.to_str().unwrap()).is_err());
        assert!(folder.is_dir());
    }
    assert!(take_away(&b, &copy).unwrap().removed);
    assert!(named.is_dir() && own.is_dir() && twin.is_dir());
}

#[tokio::test]
async fn a_link_in_a_copy_never_leads_out_of_it() {
    let b = Bench::new();
    let outside = tempfile::tempdir().unwrap();
    let large = outside.path().join("mine.txt");
    std::fs::write(&large, vec![b'x'; 5_000_000]).unwrap();
    let copy = left(&b, "run-one", "echo more >> a.txt").await;
    // One that Git has, and one in a folder that tools make again.
    symlink(outside.path(), copy.join("link")).unwrap();
    std::fs::create_dir(copy.join("node_modules")).unwrap();
    symlink(outside.path(), copy.join("node_modules/link")).unwrap();
    sh(&copy, SAVE);
    let looked = look_now(&b, &copy);
    assert_eq!(looked.stays, None);
    assert!(looked.whole && looked.bytes < 1_000_000, "{looked:?}");
    assert!(take_away(&b, &copy).unwrap().removed);
    assert!(!copy.exists());
    assert_eq!(std::fs::metadata(large).unwrap().len(), 5_000_000);
}
