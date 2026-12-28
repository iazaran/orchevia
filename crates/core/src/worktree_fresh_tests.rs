use super::super::newest::fetch;
#[cfg(unix)]
use super::super::newest::Missing;
use super::*;

/// The project of [`Bench`] with a server that is one commit ahead of it.
struct Served {
    bench: Bench,
    /// Holds the server, and `other`: the checkout of somebody else.
    folder: tempfile::TempDir,
}

impl Served {
    fn new() -> Self {
        let bench = Bench::new();
        let folder = tempfile::tempdir().unwrap();
        let server = in_script(folder.path().join("server"));
        sh(
            bench.project.path(),
            &format!(
                "git clone -q --bare . {server} && git remote add origin {server} && git fetch -q"
            ),
        );
        sh(
            folder.path(),
            "git clone -q server other && cd other && git config user.email o@example.com \
             && git config user.name O && git config core.autocrlf false",
        );
        let served = Self { bench, folder };
        served.push("main", "newer");
        served
    }

    /// Somebody else pushes a file with this name to the branch.
    fn push(&self, branch: &str, file: &str) -> String {
        sh(
            &self.folder.path().join("other"),
            &format!(
                "git checkout -q {branch} 2>/dev/null || git checkout -qb {branch}; \
                 echo {file} > {file}.txt && git add . && git commit -qm {file} \
                 && git push -q origin {branch} && git rev-parse HEAD"
            ),
        )
    }

    fn workflow(&self, script: &str, defaults: serde_json::Value) -> Workflow {
        let (kind, config) = command(script);
        let mut wf = self.bench.workflow(&[("work", kind, config)]);
        let own = wf.defaults.as_mut().unwrap();
        own.worktree_fresh = true;
        own.branch = defaults["branch"].as_str().map(String::from);
        wf
    }

    /// The branches, the checkout, the files and the settings of the person.
    fn state(&self) -> String {
        sh(
            self.bench.project.path(),
            "git for-each-ref refs/heads refs/tags; git symbolic-ref HEAD; git status --porcelain; \
             cat a.txt; git stash list; git config --local --list; ls; cat .git/FETCH_HEAD",
        )
    }
}

const LOOK: &str = "ls | LC_ALL=C sort; git rev-parse HEAD; git branch --show-current";

#[tokio::test]
async fn a_copy_starts_from_what_the_server_has_now() {
    let s = Served::new();
    let before = s.state();
    let newest = sh(&s.folder.path().join("other"), "git rev-parse HEAD");
    s.bench.run(&s.workflow(LOOK, json!({})), "newest").await;
    let errors = s.bench.errors("newest");
    assert_eq!(s.bench.status("newest"), RunStatus::Succeeded, "{errors}");
    // On no branch, as every copy: the project may be on `main` itself.
    assert_eq!(
        s.bench.stdout("newest", "work"),
        format!("a.txt\napp\nnewer.txt\n{newest}")
    );
    assert_eq!(s.state(), before);
    s.bench.assert_project_untouched();
    // Nothing was made there, so the folder is gone again.
    assert!(s.bench.worktree("newest").removed.is_some());

    // Without the choice, it is the last commit that the person has.
    let mut wf = s.workflow("ls | LC_ALL=C sort", json!({}));
    wf.defaults.as_mut().unwrap().worktree_fresh = false;
    s.bench.run(&wf, "mine").await;
    assert_eq!(s.bench.stdout("mine", "work"), "a.txt\napp");
    assert!(!serde_json::to_string(&wf).unwrap().contains("Fresh"));
}

#[tokio::test]
async fn it_starts_from_the_chosen_branch_unless_a_step_makes_that_one() {
    let s = Served::new();
    let there = s.push("release", "fixed");
    let before = s.state();
    let wf = s.workflow(LOOK, json!({"branch": " release "}));
    s.bench.run(&wf, "chosen").await;
    let errors = s.bench.errors("chosen");
    assert_eq!(s.bench.status("chosen"), RunStatus::Succeeded, "{errors}");
    assert!(s.bench.stdout("chosen", "work").contains("fixed.txt"));
    assert!(s.bench.stdout("chosen", "work").ends_with(&there));
    // No own branch with this name was made for the person.
    assert_eq!(s.state(), before);

    // A branch that nobody pushed is no reason to start somewhere else.
    let wf = s.workflow("true", json!({"branch": "demo-42"}));
    s.bench.run(&wf, "absent").await;
    assert_eq!(s.bench.status("absent"), RunStatus::Failed);
    let errors = s.bench.errors("absent");
    assert!(errors.contains("has no branch “demo-42”"), "{errors}");

    // The branch that the workflow makes starts from the main one.
    let mut wf = s.bench.workflow(&[
        (
            "make",
            "git",
            json!({"gitOp": {"op": "branchCreate", "name": ""}}),
        ),
        ("work", "command", command(LOOK).1),
    ]);
    let defaults = wf.defaults.as_mut().unwrap();
    defaults.worktree_fresh = true;
    defaults.branch = Some("demo-42".into());
    s.bench.run(&wf, "made").await;
    let errors = s.bench.errors("made");
    assert_eq!(s.bench.status("made"), RunStatus::Succeeded, "{errors}");
    let seen = s.bench.stdout("made", "work");
    assert!(seen.contains("newer.txt"), "{seen}");
    assert!(!seen.contains("fixed.txt"), "{seen}");
    assert!(seen.ends_with("demo-42"), "{seen}");
}

#[tokio::test]
async fn a_server_that_does_not_answer_stops_the_run_before_its_first_step() {
    let s = Served::new();
    let marker = s.folder.path().join("started");
    let wf = s.workflow(&format!("touch {}", in_script(&marker)), json!({}));
    let gone = s.folder.path().join("gone");
    std::fs::rename(s.folder.path().join("server"), &gone).unwrap();
    let before = s.state();
    s.bench.run(&wf, "cut").await;
    assert_eq!(s.bench.status("cut"), RunStatus::Failed);
    let errors = s.bench.errors("cut");
    assert!(
        errors.contains("could not get the newest state from the server (origin)")
            && errors.contains("stopped before its first step"),
        "{errors}"
    );
    assert!(!marker.exists());
    let worktree = s.bench.worktree("cut");
    assert!(!worktree.created && !Path::new(&worktree.path).exists());
    assert_eq!(s.state(), before);
    s.bench.assert_project_untouched();

    // It goes on once the server is there again.
    std::fs::rename(gone, s.folder.path().join("server")).unwrap();
    let engine = &s.bench.engine;
    let plan = engine.preview_recovery("cut").unwrap();
    let steps = plan.nodes.iter();
    let choices = steps.map(|step| (step.node_id.clone(), RecoveryChoice::Replay));
    let again = engine
        .recover_run("cut", "again", &choices.collect(), &plan.fingerprint, "ask")
        .unwrap();
    s.bench.engine.execute(wf, again.clone()).await;
    let errors = s.bench.errors(&again);
    assert_eq!(s.bench.status(&again), RunStatus::Succeeded, "{errors}");
    assert!(marker.exists());
}

#[tokio::test]
async fn without_a_server_or_a_project_the_start_is_refused() {
    let b = Bench::new();
    let (kind, config) = command("true");
    let mut wf = b.workflow(&[("work", kind, config)]);
    wf.defaults.as_mut().unwrap().worktree_fresh = true;
    let refused = |wf: &Workflow, id: &str| {
        let start = b.engine.start_run(wf, id, &HashMap::new());
        start.unwrap_err().to_string()
    };
    let said = refused(&wf, "none");
    assert!(said.contains("has no server"), "{said}");
    let found = |wf: &Workflow| {
        let hand = HashMap::new();
        let by = crate::preflight::StartedBy::Person(&hand);
        let report = crate::preflight::check(&b.db, wf, by, crate::preflight::Depth::Programs);
        let mut found = report.findings.into_iter();
        found.find(|one| one.code == "copy-no-server")
    };
    let finding = found(&wf).unwrap();
    assert!(finding.problem.contains("has no server"), "{finding:?}");
    // Two servers, and nothing says which one counts.
    sh(
        b.project.path(),
        "git remote add one ../one; git remote add two ../two",
    );
    let said = refused(&wf, "two");
    assert!(said.contains("several servers (one, two)"), "{said}");
    sh(b.project.path(), "git config branch.main.remote two");
    wf.defaults.as_mut().unwrap().branch = Some("main".into());
    assert!(found(&wf).is_none());
    // No folder at all: such a run would work somewhere else without a word.
    wf.defaults.as_mut().unwrap().repo_dir = None;
    let said = refused(&wf, "nowhere");
    assert!(said.contains("has no project folder"), "{said}");
    assert!(!b.workspace.path().join(PARENT).exists());
}

#[tokio::test]
async fn nothing_is_fetched_when_nothing_may_leave_this_computer() {
    let s = Served::new();
    let mut wf = s.workflow("true", json!({}));
    wf.nodes[1].config.stays_local = Some(true);
    wf.limits = serde_json::from_value(json!({"privacy": {"mayLeave": "local"}})).unwrap();
    let inputs = HashMap::new();
    let start = s.bench.engine.start_run(&wf, "local", &inputs);
    let said = start.unwrap_err().to_string();
    assert!(said.contains("newest state on the server"), "{said}");
    let by = crate::preflight::StartedBy::Person(&inputs);
    let quiet = crate::preflight::Depth::Quiet;
    let report = crate::preflight::check(&s.bench.db, &wf, by, quiet);
    let mut found = report.findings.iter();
    assert!(found.any(|one| one.code == "local-copy-from-server"));
    // Practice makes no copy.
    let practice = RunOptions {
        rehearsal: true,
        ..RunOptions::default()
    };
    let start = (s.bench.engine).start_run_with_options(&wf, "practice", &inputs, &practice);
    start.unwrap();
}

#[test]
fn a_remote_that_is_set_to_write_to_own_branches_does_not() {
    let s = Served::new();
    let dir = s.bench.dir();
    sh(
        s.bench.project.path(),
        "git config --replace-all remote.origin.fetch '+refs/heads/*:refs/heads/*'; \
         git config fetch.prune true; git checkout -qb own; echo own > own.txt; git add own.txt; \
         git commit -qm Own; git tag mine",
    );
    s.push("main", "newest");
    let there = s.push("own", "theirs");
    let before = s.state();
    let go = AtomicBool::new(false);
    assert_eq!(fetch(&dir, Some("own"), &go), Ok(there));
    assert!(fetch(&dir, None, &go).is_ok());
    assert_eq!(s.state(), before);
}

#[test]
fn two_runs_at_the_same_moment_both_get_it() {
    let s = Served::new();
    let dir = s.bench.dir();
    for round in 0..5 {
        let there = s.push("main", &format!("round{round}"));
        let all: Vec<_> = std::thread::scope(|scope| {
            let one = || scope.spawn(|| fetch(&dir, None, &AtomicBool::new(false)));
            let all: Vec<_> = (0..4).map(|_| one()).collect();
            all.into_iter().map(|one| one.join().unwrap()).collect()
        });
        assert!(all.iter().all(|one| one.as_ref() == Ok(&there)), "{all:?}");
    }
}

/// A program called `ssh` in place of the real one.
#[cfg(unix)]
fn with_ssh(s: &Served, script: &str) {
    use std::os::unix::fs::PermissionsExt;
    let ssh = s.folder.path().join("ssh");
    std::fs::write(&ssh, format!("#!/bin/sh\n{script}\n")).unwrap();
    std::fs::set_permissions(&ssh, std::fs::Permissions::from_mode(0o755)).unwrap();
    sh(
        s.bench.project.path(),
        &format!(
            "git config core.sshCommand '{} -i key'; git remote set-url origin ssh://example.test/app",
            ssh.display()
        ),
    );
}

#[cfg(unix)]
#[test]
fn git_never_asks_a_person_for_a_password() {
    if std::env::var_os("GIT_SSH_COMMAND").is_some() {
        return;
    }
    let s = Served::new();
    let said = s.folder.path().join("said");
    with_ssh(
        &s,
        &format!(
            "echo \"$@\" > {0}; env >> {0}; echo 'Permission denied.' >&2; exit 255",
            said.display()
        ),
    );
    let answer = fetch(&s.bench.dir(), None, &AtomicBool::new(false));
    let Err(Missing::Because(problem)) = answer else {
        panic!("{answer:?}");
    };
    assert!(problem.contains("Permission denied."), "{problem}");
    let said = std::fs::read_to_string(said).unwrap();
    let first = said.lines().next().unwrap();
    assert!(first.starts_with("-i key -oBatchMode=yes"), "{first}");
    for line in [
        "GIT_TERMINAL_PROMPT=0",
        "GIT_ASKPASS=",
        "SSH_ASKPASS_REQUIRE=never",
        "GCM_INTERACTIVE=never",
    ] {
        assert!(said.lines().any(|one| one == line), "{line}: {said}");
    }
}

#[cfg(unix)]
#[test]
fn a_run_that_is_stopped_does_not_wait_for_the_server() {
    if std::env::var_os("GIT_SSH_COMMAND").is_some() {
        return;
    }
    let s = Served::new();
    let asked = s.folder.path().join("asked");
    with_ssh(&s, &format!("touch {}; sleep 30", asked.display()));
    let dir = s.bench.dir();
    let stop = AtomicBool::new(false);
    let began = std::time::Instant::now();
    std::thread::scope(|scope| {
        let waits = scope.spawn(|| fetch(&dir, None, &stop));
        while !asked.exists() && began.elapsed().as_secs() < 20 {
            std::thread::sleep(std::time::Duration::from_millis(20));
        }
        stop.store(true, Ordering::SeqCst);
        assert_eq!(waits.join().unwrap(), Err(Missing::Cancelled));
    });
    assert!(began.elapsed().as_secs() < 25);
}
