use super::*;
use crate::engine::{CancellationRegistry, Engine};
use crate::process::test_support::{in_script, pwd};
use crate::run_controls::{RecoveryChoice, RunOptions};
use crate::workflow::CURRENT_SCHEMA_VERSION;
use serde_json::json;

/// A copy that starts from the newest state on the server.
#[path = "worktree_fresh_tests.rs"]
mod fresh;
/// The list of copies that runs left on this computer.
#[path = "worktree_left_tests.rs"]
mod left;

struct Bench {
    project: tempfile::TempDir,
    workspace: tempfile::TempDir,
    db: Arc<SqliteDb>,
    engine: Engine,
}

fn sh(dir: &Path, script: &str) -> String {
    let out = crate::process::test_support::program("sh", &["-c", script])
        .current_dir(dir)
        .output()
        .unwrap();
    assert!(
        out.status.success(),
        "{script}: {}",
        String::from_utf8_lossy(&out.stderr)
    );
    String::from_utf8_lossy(&out.stdout).trim().to_string()
}

impl Bench {
    /// A repository with one commit and one personal change nobody committed.
    fn new() -> Self {
        let bench = Self::bare();
        sh(
            bench.project.path(),
            "git init -q -b main && git config user.email t@example.com && git config user.name T \
             && git config core.autocrlf false && mkdir app && echo one > a.txt && echo two > app/b.txt && printf '.env\\nnode_modules/\\n' > .gitignore \
             && git add . && git commit -qm init && echo personal > a.txt",
        );
        bench
    }

    fn bare() -> Self {
        let db = Arc::new(SqliteDb::open_in_memory().unwrap());
        let workspace = tempfile::tempdir().unwrap();
        db.set_setting(
            crate::workspace::WORKSPACE_ROOT_SETTING,
            workspace.path().to_str().unwrap(),
        )
        .unwrap();
        Self {
            project: tempfile::tempdir().unwrap(),
            engine: Engine::new(Arc::clone(&db), CancellationRegistry::default()),
            workspace,
            db,
        }
    }

    fn dir(&self) -> String {
        crate::paths::real(self.project.path())
            .unwrap()
            .to_string_lossy()
            .into_owned()
    }

    /// Start, the given steps one after another, end.
    fn workflow(&self, steps: &[(&str, &str, serde_json::Value)]) -> Workflow {
        let mut nodes = vec![json!({"id":"start","type":"start","position":{"x":0,"y":0}})];
        let mut edges = vec![];
        let mut last = "start".to_string();
        for (i, (id, kind, config)) in steps
            .iter()
            .cloned()
            .chain([("end", "end", json!({}))])
            .enumerate()
        {
            nodes.push(json!({"id":id,"type":kind,"position":{"x":0,"y":i},"config":config}));
            edges.push(json!({"id":format!("e{i}"),"source":last,"target":id}));
            last = id.to_string();
        }
        let workflow: Workflow = serde_json::from_value(json!({
            "id":"tickets","name":"Tickets","schemaVersion":CURRENT_SCHEMA_VERSION,
            "defaults":{"repoDir":self.dir(),"worktree":true},
            "inputs":[{"name":"ticket"}],
            "nodes":nodes,"edges":edges
        }))
        .unwrap();
        self.db.upsert_workflow(&workflow).unwrap();
        workflow
    }

    async fn run(&self, workflow: &Workflow, id: &str) {
        let inputs = HashMap::from([(
            "ticket".to_string(),
            "https://example.test/browse/DEMO-42".to_string(),
        )]);
        self.engine.start_run(workflow, id, &inputs).unwrap();
        self.engine.execute(workflow.clone(), id.into()).await;
    }

    fn worktree(&self, id: &str) -> RunWorktree {
        self.db
            .get_run(id)
            .unwrap()
            .unwrap()
            .execution
            .worktree
            .unwrap()
    }

    fn status(&self, id: &str) -> RunStatus {
        self.db.get_run(id).unwrap().unwrap().status
    }

    fn stdout(&self, run: &str, step: &str) -> String {
        self.db
            .list_node_results(run)
            .unwrap()
            .into_iter()
            .rfind(|r| r.node_id == step)
            .unwrap()
            .stdout
            .trim()
            .to_string()
    }

    fn errors(&self, run: &str) -> String {
        self.db
            .list_node_results(run)
            .unwrap()
            .into_iter()
            .filter_map(|r| r.error)
            .collect::<Vec<_>>()
            .join("\n")
    }

    /// The person's checkout is exactly as they left it.
    fn assert_project_untouched(&self) {
        assert_eq!(
            sh(
                self.project.path(),
                "git branch --show-current; cat a.txt; git status --porcelain"
            ),
            "main\npersonal\n M a.txt"
        );
    }
}

fn command(script: &str) -> (&'static str, serde_json::Value) {
    ("command", json!({"executable":"sh","args":["-c",script]}))
}

const COMMIT: &str = "pwd; git checkout -qb demo-42 && echo work >> a.txt && git commit -qam Work";

#[tokio::test]
async fn a_run_works_in_its_own_checkout_and_removes_it_once_git_has_the_work() {
    let b = Bench::new();
    let (kind, config) = command(COMMIT);
    let wf = b.workflow(&[("work", kind, config)]);
    b.run(&wf, "run-one").await;
    assert_eq!(
        b.status("run-one"),
        RunStatus::Succeeded,
        "{}",
        b.errors("run-one")
    );
    let worktree = b.worktree("run-one");
    assert_eq!(b.stdout("run-one", "work"), pwd(&worktree.path));
    let parent = crate::paths::real(b.workspace.path()).unwrap().join(PARENT);
    assert!(Path::new(&worktree.path).starts_with(parent));
    assert!(
        Path::new(&worktree.path).ends_with("DEMO-42-runone"),
        "{}",
        worktree.path
    );
    b.assert_project_untouched();
    // Committed on a branch, so the folder is gone and the work is not.
    assert!(!Path::new(&worktree.path).exists());
    let removed = worktree.removed.unwrap();
    assert_eq!(removed.branch.as_deref(), Some("demo-42"));
    assert_eq!(
        removed.commit,
        Some(sh(b.project.path(), "git rev-parse demo-42"))
    );
    assert_eq!(
        sh(
            b.project.path(),
            "git show demo-42:a.txt; git worktree list | wc -l"
        ),
        "one\nwork\n1"
    );
    let files = crate::outputs::list_run_files(&b.db, "run-one").unwrap();
    assert!(files.files.is_empty() && files.missing.is_empty() && files.folders.is_empty());
    // The saved workflow and the run's snapshot stay portable.
    let snapshot = b.db.get_run_snapshot("run-one").unwrap().unwrap();
    assert_eq!(snapshot, wf);
}

#[tokio::test]
async fn without_the_setting_or_in_a_dry_run_nothing_changes() {
    let b = Bench::new();
    let (kind, config) = command("pwd");
    let mut wf = b.workflow(&[("work", kind, config)]);
    let dry = RunOptions {
        dry_run: true,
        ..RunOptions::default()
    };
    b.engine
        .start_run_with_options(&wf, "dry", &HashMap::new(), &dry)
        .unwrap();
    b.engine.execute(wf.clone(), "dry".into()).await;
    wf.defaults.as_mut().unwrap().worktree = false;
    b.run(&wf, "plain").await;
    assert_eq!(b.stdout("plain", "work"), pwd(b.dir()));
    for run in ["dry", "plain"] {
        let run = b.db.get_run(run).unwrap().unwrap();
        assert!(run.execution.worktree.is_none());
    }
    assert!(!b.workspace.path().join(PARENT).exists());
    // Older versions never see the field while it is off.
    let saved = serde_json::to_string(&wf).unwrap();
    assert!(!saved.contains("worktree"), "{saved}");
}

#[tokio::test]
async fn work_that_git_does_not_have_keeps_the_worktree() {
    let b = Bench::new();
    let cases = [
        (
            "changed",
            "echo more >> a.txt; echo new > new.txt",
            "not committed: a.txt, new.txt",
        ),
        (
            "loose",
            "echo more >> a.txt; git commit -qam Loose",
            "not on any branch",
        ),
        (
            "left",
            "echo more >> a.txt; git commit -qam Loose; git checkout -qb other HEAD~1",
            "not on any branch",
        ),
        (
            "ignored",
            "echo KEY=1 > .env; mkdir -p node_modules/x; touch node_modules/x/y",
            "ignores, so they exist only there: .env.",
        ),
        (
            "hidden",
            "git update-index --assume-unchanged a.txt; echo secret >> a.txt",
            "not committed: a.txt",
        ),
        (
            "skipped",
            "git update-index --skip-worktree a.txt; echo secret >> a.txt",
            "not committed: a.txt",
        ),
        (
            "reset",
            "echo more >> a.txt; git commit -qam Loose; git reset -q --hard HEAD~1",
            "not on any branch",
        ),
        (
            "report",
            "echo build/ > .git-x; git config core.excludesFile $PWD/.git-x; echo .git-x >> .git-x; \
             mkdir -p build/out; echo code > build/out/app.js; echo mine > build/out/report.md",
            "ignores, so they exist only there: .git-x, build/.",
        ),
        (
            "unknown",
            "rm $(git rev-parse --git-dir)/logs/HEAD; git config core.logAllRefUpdates false",
            "Git keeps no log here",
        ),
    ];
    for (id, script, reason) in cases {
        // A Git setting that hides new files must not hide them here.
        let script = format!("git config status.showUntrackedFiles no; {script}");
        let (kind, config) = command(&script);
        let wf = b.workflow(&[("work", kind, config)]);
        b.run(&wf, id).await;
        assert_eq!(b.status(id), RunStatus::Succeeded, "{id}: {}", b.errors(id));
        let worktree = b.worktree(id);
        assert!(worktree.removed.is_none(), "{id}");
        let kept = worktree.kept.unwrap();
        assert!(kept.contains(reason), "{id}: {kept}");
        assert!(Path::new(&worktree.path).is_dir(), "{id}");
        // Asking again changes nothing, even with ignored files given up.
        if !["ignored", "report", "unknown"].contains(&id) {
            let answer = remove_for_run(&b.db, id, true).unwrap();
            assert!(!answer.removed && answer.ignored.is_empty(), "{answer:?}");
            assert!(Path::new(&worktree.path).is_dir(), "{id}");
        }
    }
    let asked = remove_for_run(&b.db, "ignored", false).unwrap();
    assert_eq!((asked.removed, asked.ignored), (false, vec![".env".into()]));
    assert!(remove_for_run(&b.db, "ignored", true).unwrap().removed);
    assert!(!Path::new(&b.worktree("ignored").path).exists());

    let changed = b.worktree("changed").path;
    sh(
        Path::new(&changed),
        "git checkout -qb saved && git add . && git commit -qm Saved",
    );
    assert!(remove_for_run(&b.db, "changed", false).unwrap().removed);
    assert!(remove_for_run(&b.db, "changed", false).is_err());
    b.assert_project_untouched();
}

#[tokio::test]
async fn what_is_on_a_branch_or_made_by_tools_does_not_keep_the_worktree() {
    let b = Bench::new();
    let cases = [
        // The branch's own log still has what it was before.
        (
            "amended",
            "git checkout -qb demo; echo more >> a.txt; git commit -qam One; \
             echo again >> a.txt; git commit -qa --amend -m Two; git reset -q --hard HEAD~1",
        ),
        // Told not to compare, but nothing changed; and a sparse checkout.
        (
            "same",
            "git update-index --assume-unchanged a.txt; git update-index --skip-worktree app/b.txt; rm app/b.txt",
        ),
        (
            "built",
            "printf 'build/\\ntarget/\\nvendor/\\n' >> $(git rev-parse --git-common-dir)/info/exclude; \
             mkdir -p build/js target/debug vendor/x build/node_modules/y; \
             echo code > build/js/app.js; echo MIT > build/js/app.js.LICENSE.txt; echo docs > build/node_modules/y/README.md; \
             touch target/CACHEDIR.TAG vendor/autoload.php vendor/x/test.zip target/debug/app.exe; echo out > target/debug/out.txt; \
             mkdir -p target/debug/build/lib/out; touch target/debug/build/lib/out/source.tar.gz; echo docs > vendor/x/README.md",
        ),
    ];
    for (id, script) in cases {
        let (kind, config) = command(script);
        let wf = b.workflow(&[("work", kind, config)]);
        b.run(&wf, id).await;
        assert_eq!(b.status(id), RunStatus::Succeeded, "{id}: {}", b.errors(id));
        let worktree = b.worktree(id);
        assert!(worktree.removed.is_some(), "{id}: {:?}", worktree.kept);
        assert!(!Path::new(&worktree.path).exists(), "{id}");
    }
}

#[tokio::test]
async fn a_finished_package_in_an_output_folder_keeps_the_worktree() {
    let b = Bench::new();
    for (id, file) in [
        ("zipped", "dist/app-1.2.0.zip"),
        ("film", "build/demo.MP4"),
        ("licensed", "dist/license-tool.zip"),
        ("bundled", "target/release/bundle/deb/app.deb"),
    ] {
        let (kind, config) = command(&format!(
            "printf 'dist/\\nbuild/\\ntarget/\\n' >> $(git rev-parse --git-common-dir)/info/exclude; \
             mkdir -p dist build target/release/bundle/deb; touch target/CACHEDIR.TAG; \
             echo made > '{file}'; echo code > dist/app.js"
        ));
        let wf = b.workflow(&[("work", kind, config)]);
        b.run(&wf, id).await;
        assert_eq!(b.status(id), RunStatus::Succeeded, "{id}: {}", b.errors(id));
        let worktree = b.worktree(id);
        assert!(worktree.removed.is_none(), "{id}");
        let folder = file.split('/').next().unwrap();
        let kept = worktree.kept.unwrap_or_default();
        assert!(kept.contains(folder), "{kept}");
        assert!(Path::new(&worktree.path).join(file).is_file(), "{id}");
    }
}

#[tokio::test]
async fn a_folder_that_links_elsewhere_is_not_used_or_removed() {
    let b = Bench::new();
    let (kind, config) = command("true");
    let wf = b.workflow(&[("work", kind, config)]);
    b.run(&wf, "first").await;
    let made = b.worktree("first").path;
    let parent = Path::new(&made).parent().unwrap();
    // The last worktree took its empty parent with it.
    assert!(!parent.exists());
    let elsewhere = tempfile::tempdir().unwrap();
    crate::process::test_support::symlink(elsewhere.path(), parent).unwrap();
    let error = b
        .engine
        .start_run(&wf, "second", &HashMap::new())
        .unwrap_err()
        .to_string();
    assert!(error.contains("is a link to"), "{error}");
    assert!(elsewhere.path().is_dir());
    // The folder for all worktrees may be on another disk.
    // On Windows a link to a folder goes like a folder.
    if cfg!(windows) {
        std::fs::remove_dir(parent).unwrap();
    } else {
        std::fs::remove_file(parent).unwrap();
    }
    let all = b.workspace.path().join(PARENT);
    std::fs::remove_dir(&all).unwrap();
    crate::process::test_support::symlink(elsewhere.path(), &all).unwrap();
    b.run(&wf, "third").await;
    assert_eq!(b.status("third"), RunStatus::Succeeded);
    assert!(b.worktree("third").removed.is_some());
    assert!(elsewhere.path().is_dir());
}

#[tokio::test]
async fn runs_of_one_ticket_never_share_a_folder() {
    let b = Bench::new();
    let (kind, config) = command("echo $PPID >> a.txt; pwd");
    let wf = b.workflow(&[("work", kind, config)]);
    b.run(&wf, "run-aaaaaa").await;
    b.run(&wf, "run-bbbbbb").await;
    // The same end of a run id takes another name instead of the folder.
    b.run(&wf, "run-2-aaaaaa").await;
    let paths: std::collections::HashSet<String> = ["run-aaaaaa", "run-bbbbbb", "run-2-aaaaaa"]
        .iter()
        .map(|id| b.stdout(id, "work"))
        .collect();
    assert_eq!(paths.len(), 3, "{paths:?}");
    b.assert_project_untouched();
}

#[tokio::test]
async fn an_approval_after_a_restart_continues_in_the_same_worktree() {
    let b = Bench::new();
    let (kind, write) = command("echo more >> a.txt; pwd");
    let (_, read) = command("cat a.txt; pwd");
    let wf = b.workflow(&[
        ("write", kind, write),
        ("ok", "approval", json!({"message":"Go on?"})),
        ("read", kind, read),
    ]);
    b.run(&wf, "run-wait").await;
    assert_eq!(b.status("run-wait"), RunStatus::Paused);
    let path = b.worktree("run-wait").path;
    // A run that waits is never tidied away.
    release_unfinished(&b.db);
    assert!(remove_for_run(&b.db, "run-wait", true).is_err());
    let restarted = Engine::new(Arc::clone(&b.db), CancellationRegistry::default());
    restarted
        .approve_run("run-wait", true, None, wf.clone())
        .await
        .unwrap();
    assert_eq!(b.status("run-wait"), RunStatus::Succeeded);
    assert_eq!(
        b.stdout("run-wait", "read"),
        format!("one\nmore\n{}", pwd(&path))
    );

    // The folder went away, or another checkout took its place, meanwhile.
    for (id, replace) in [("run-gone", false), ("run-swap", true)] {
        b.run(&wf, id).await;
        let path = b.worktree(id).path;
        std::fs::remove_dir_all(&path).unwrap();
        if replace {
            let clone = format!("git clone -q . '{path}'");
            sh(b.project.path(), &clone);
        }
        b.engine
            .approve_run(id, true, None, wf.clone())
            .await
            .unwrap();
        assert_eq!(b.status(id), RunStatus::Failed, "{id}");
        assert!(
            b.errors(id).contains("missing or was replaced"),
            "{}",
            b.errors(id)
        );
        assert!(!b
            .db
            .list_node_results(id)
            .unwrap()
            .iter()
            .any(|r| r.node_id == "read"));
        assert_eq!(Path::new(&path).exists(), replace);
    }
    b.assert_project_untouched();
}

#[tokio::test]
async fn a_recovery_continues_in_the_failed_runs_worktree() {
    let b = Bench::new();
    let flag = b.workspace.path().join("fixed");
    let (kind, write) = command(COMMIT);
    let (_, check) = command(&format!("test -f {} && pwd", in_script(&flag)));
    let wf = b.workflow(&[("write", kind, write), ("check", kind, check)]);
    b.run(&wf, "run-first").await;
    assert_eq!(b.status("run-first"), RunStatus::Failed);
    let path = b.worktree("run-first").path;
    release_unfinished(&b.db);
    assert!(Path::new(&path).is_dir(), "a failed run can be recovered");

    std::fs::write(&flag, "").unwrap();
    let recover = |id: &str, request: &str| {
        let plan = b.engine.preview_recovery("run-first").unwrap();
        let choices = HashMap::from([
            ("write".to_string(), RecoveryChoice::Reuse),
            ("check".to_string(), RecoveryChoice::Replay),
        ]);
        b.engine
            .recover_run("run-first", id, &choices, &plan.fingerprint, request)
    };
    assert_eq!(recover("run-again", "r1").unwrap(), "run-again");
    // The same request again returns its run; another one has to wait.
    assert_eq!(recover("run-other", "r1").unwrap(), "run-again");
    let busy = recover("run-other", "r2").unwrap_err().to_string();
    assert!(busy.contains("still works in the worktree"), "{busy}");
    assert!(remove_for_run(&b.db, "run-first", true).is_err());
    b.engine.execute(wf.clone(), "run-again".into()).await;
    assert_eq!(
        b.status("run-again"),
        RunStatus::Succeeded,
        "{}",
        b.errors("run-again")
    );
    assert_eq!(b.stdout("run-again", "check"), pwd(&path));
    // Its end cleans up for both, and the failed run knows.
    assert!(!Path::new(&path).exists());
    assert!(b.worktree("run-first").removed.is_some());
    let gone = recover("run-late", "r3").unwrap_err().to_string();
    assert!(gone.contains("was removed"), "{gone}");
    b.assert_project_untouched();
}

#[tokio::test]
async fn a_changed_workflow_goes_on_only_where_its_run_began() {
    let b = Bench::new();
    let (kind, write) = command("echo work > new.txt");
    let (_, check) = command("cat new.txt && false");
    let own = b.workflow(&[("write", kind, write), ("check", kind, check)]);
    let mut plain = own.clone();
    plain.defaults.as_mut().unwrap().worktree = false;
    b.db.upsert_workflow(&plain).unwrap();
    b.run(&plain, "run-plain").await;
    assert_eq!(b.status("run-plain"), RunStatus::Failed);

    // Its files are in the project, not in a new checkout.
    b.db.upsert_workflow(&own).unwrap();
    let error = b
        .engine
        .go_on("run-plain", "run-own", true, None, "run-own");
    let error = error.unwrap_err().to_string();
    assert!(error.contains("Start a new run instead"), "{error}");
    assert!(b.db.get_run("run-own").unwrap().is_none());
    let same = b
        .engine
        .go_on("run-plain", "run-same", false, None, "run-same");
    assert_eq!(same.unwrap(), "run-same");

    // The other way round it goes on in its own checkout.
    b.run(&own, "run-first").await;
    b.db.upsert_workflow(&plain).unwrap();
    b.engine
        .go_on("run-first", "run-next", true, None, "run-next")
        .unwrap();
    assert_eq!(b.worktree("run-next").path, b.worktree("run-first").path);
}

#[tokio::test]
async fn an_interrupted_run_keeps_its_worktree_for_recovery() {
    let b = Bench::new();
    let (kind, config) = command("pwd; echo more >> a.txt");
    let wf = b.workflow(&[("work", kind, config)]);
    b.engine.start_run(&wf, "run-cut", &HashMap::new()).unwrap();
    // Closed while the first step was running, right after the checkout.
    let mut execution = b.db.get_run("run-cut").unwrap().unwrap().execution;
    enter(
        &b.db,
        "run-cut",
        &wf,
        &mut execution,
        &Arc::new(AtomicBool::new(false)),
    )
    .await
    .unwrap()
    .unwrap();
    // It did not even get to note that the folder is there.
    execution.worktree.as_mut().unwrap().created = false;
    b.db.connection()
        .unwrap()
        .execute(
            "UPDATE runs SET execution_json = ?1 WHERE id = 'run-cut'",
            [serde_json::to_string(&execution).unwrap()],
        )
        .unwrap();
    b.db.close_runs_without_process(|_| false).unwrap();
    release_unfinished(&b.db);
    let path = b.worktree("run-cut").path;
    assert!(Path::new(&path).is_dir());
    let plan = b.engine.preview_recovery("run-cut").unwrap();
    let choices = plan
        .nodes
        .iter()
        .map(|n| (n.node_id.clone(), RecoveryChoice::Replay))
        .collect();
    b.engine
        .recover_run("run-cut", "run-new", &choices, &plan.fingerprint, "r")
        .unwrap();
    b.engine.execute(wf, "run-new".into()).await;
    assert_eq!(b.stdout("run-new", "work"), pwd(&path));
}

#[tokio::test]
async fn a_folder_without_git_is_used_as_it_is_and_says_so() {
    let b = Bench::bare();
    let (kind, config) = command("pwd");
    let wf = b.workflow(&[("work", kind, config)]);
    b.run(&wf, "run-plain").await;
    assert_eq!(b.status("run-plain"), RunStatus::Succeeded);
    assert_eq!(b.stdout("run-plain", "work"), pwd(b.dir()));
    let worktree = b.worktree("run-plain");
    assert!(worktree.path.is_empty());
    let note = worktree.note.unwrap();
    assert!(note.contains("is not a Git repository"), "{note}");
    assert!(remove_for_run(&b.db, "run-plain", true).is_err());

    // A repository that cannot give a worktree refuses the run instead of
    // working on the person's checkout.
    sh(b.project.path(), "git init -q");
    let error = b
        .engine
        .start_run(&wf, "run-empty", &HashMap::new())
        .unwrap_err()
        .to_string();
    assert!(error.contains("has no commit yet"), "{error}");
}

#[tokio::test]
async fn a_start_that_cannot_be_isolated_is_refused() {
    let b = Bench::new();
    let profile = |mode: &str| -> AgentProfile {
        serde_json::from_value(json!({
            "id":"p","name":"Fixed","adapter":"custom","executable":"true","extraArgs":[],
            "workingDirMode":mode,"workingDir":b.dir(),"defaultTimeoutSecs":60
        }))
        .unwrap()
    };
    let wf = b.workflow(&[("ai", "agent", json!({"agentProfileId":"p","prompt":"Hi"}))]);
    for mode in ["profile", "inherit"] {
        b.db.upsert_agent_profile(&profile(mode)).unwrap();
        let error = plan(&b.db, &wf, "run-x", &HashMap::new()).unwrap_err();
        assert!(
            error.contains("'Fixed' uses a folder of its own"),
            "{error}"
        );
    }
    b.db.upsert_agent_profile(&profile("node")).unwrap();
    assert!(plan(&b.db, &wf, "run-x", &HashMap::new())
        .unwrap()
        .unwrap()
        .isolated());
    // An agent that works somewhere else keeps its folder.
    let mut elsewhere = wf.clone();
    elsewhere.nodes[1].config.working_dir = Some(b.workspace.path().to_string_lossy().into_owned());
    b.db.upsert_agent_profile(&profile("inherit")).unwrap();
    assert!(plan(&b.db, &elsewhere, "run-x", &HashMap::new()).is_ok());

    b.db.set_setting(
        crate::workspace::WORKSPACE_ROOT_SETTING,
        b.project.path().join("files").to_str().unwrap(),
    )
    .unwrap();
    let error = plan(&b.db, &elsewhere, "run-x", &HashMap::new()).unwrap_err();
    assert!(error.contains("inside a Git repository"), "{error}");
}

/// It would work on the person's own checkout.
#[tokio::test]
async fn a_second_choice_with_a_folder_of_its_own_is_not_asked() {
    let b = Bench::new();
    for (id, program, more) in [
        ("p", "/nowhere/ai", json!({"secondChoice": "s"})),
        (
            "s",
            "true",
            json!({"workingDirMode": "profile", "workingDir": b.dir()}),
        ),
    ] {
        let mut profile = json!({"id": id, "name": id, "adapter": "custom", "executable": program});
        for (key, value) in more.as_object().unwrap() {
            profile[key] = value.clone();
        }
        let profile: AgentProfile = serde_json::from_value(profile).unwrap();
        b.db.upsert_agent_profile(&profile).unwrap();
    }
    let wf = b.workflow(&[("ai", "agent", json!({"agentProfileId":"p","prompt":"Hi"}))]);
    b.run(&wf, "r").await;
    assert_eq!(b.status("r"), RunStatus::Failed);
    let errors = b.errors("r");
    assert!(
        errors.contains("s was not asked instead. AI agent 's' uses a folder of its own"),
        "{errors}"
    );
    b.assert_project_untouched();
}

/// A letter that is saved elsewhere first says nothing about the project.
#[tokio::test]
async fn the_folder_of_a_file_step_is_not_the_project() {
    let b = Bench::new();
    let (kind, config) = command("pwd");
    let mut wf = b.workflow(&[("work", kind, config)]);
    let project = wf.defaults.as_mut().unwrap().repo_dir.take();
    let work = (wf.nodes.iter().position(|node| node.id == "work")).unwrap();
    wf.nodes[work].config.working_dir = project;
    let mut letter = wf.nodes[work].clone();
    letter.id = "letter".into();
    letter.kind = NodeKind::File;
    letter.config = serde_json::from_value(serde_json::json!({
        "workingDir": b.workspace.path(),
        "file": {"action": "save", "path": "letter.md", "text": "Dear"},
    }))
    .unwrap();
    wf.nodes.insert(0, letter);
    let planned = plan(&b.db, &wf, "run-x", &HashMap::new()).unwrap();
    assert_eq!(planned.map(|one| one.repo), Some(b.dir()));
}

#[tokio::test]
async fn a_project_folder_inside_the_repository_maps_to_the_same_folder() {
    let b = Bench::new();
    let (kind, config) = command("pwd; cat b.txt");
    let mut wf = b.workflow(&[("work", kind, config)]);
    let outside = b.workspace.path().to_string_lossy().into_owned();
    wf.defaults.as_mut().unwrap().repo_dir = Some(format!("{}/app", b.dir()));
    b.run(&wf, "run-sub").await;
    assert_eq!(
        b.stdout("run-sub", "work"),
        format!("{}/app\ntwo", pwd(b.worktree("run-sub").path))
    );
    let worktree = RunWorktree {
        repo: b.dir(),
        path: "/w".into(),
        ..RunWorktree::default()
    };
    wf.nodes[1].config.script_file = Some(format!("{}/app/b.txt", b.dir()));
    wf.nodes[2].config.working_dir = Some(outside.clone());
    let bound = bind(&wf, Some(&worktree));
    let moved = |path: PathBuf| Some(path.to_string_lossy().into_owned());
    let app = Path::new("/w").join("app");
    assert_eq!(bound.defaults.unwrap().repo_dir, moved(app.clone()));
    assert_eq!(bound.nodes[1].config.script_file, moved(app.join("b.txt")));
    assert_eq!(bound.nodes[2].config.working_dir, Some(outside));

    std::fs::create_dir(b.project.path().join("draft")).unwrap();
    std::fs::write(b.project.path().join("draft/x"), "").unwrap();
    wf.nodes[1].config.script_file = None;
    wf.defaults.as_mut().unwrap().repo_dir = Some(format!("{}/draft", b.dir()));
    b.run(&wf, "run-draft").await;
    assert_eq!(b.status("run-draft"), RunStatus::Failed);
    assert!(
        b.errors("run-draft")
            .contains("'draft' is not in the last commit"),
        "{}",
        b.errors("run-draft")
    );
}

#[tokio::test]
async fn a_file_step_works_in_the_copy_also_with_a_whole_path() {
    let bench = Bench::new();
    let file = |config: serde_json::Value| json!({"file": config});
    let whole = format!("{}/app", bench.dir().replace('\\', "/"));
    let wf = bench.workflow(&[
        (
            "read",
            "file",
            file(json!({"path": format!("{whole}/b.txt")})),
        ),
        (
            "add",
            "file",
            file(json!({"action": "add", "path": format!("{whole}/b.txt"), "text": "three"})),
        ),
        (
            "near",
            "file",
            file(json!({"action": "save", "path": "new.txt", "text": "x"})),
        ),
        ("back", "file", file(json!({"path": "{{node.add.output}}"}))),
    ]);
    bench.run(&wf, "r1").await;
    assert_eq!(
        bench.status("r1"),
        RunStatus::Succeeded,
        "{}",
        bench.errors("r1")
    );
    let copy = bench.worktree("r1").path.replace('\\', "/");
    assert_eq!(bench.stdout("r1", "read"), "two");
    assert_eq!(bench.stdout("r1", "add"), format!("{copy}/app/b.txt"));
    assert_eq!(bench.stdout("r1", "near"), format!("{copy}/new.txt"));
    assert_eq!(
        bench.stdout("r1", "back").replace("\r\n", "\n"),
        "two\nthree"
    );
    bench.assert_project_untouched();

    // A link in the project that leads elsewhere is only a name that is taken.
    #[cfg(unix)]
    {
        let elsewhere = tempfile::tempdir().unwrap();
        let link = bench.project.path().join("report.md");
        std::fs::write(elsewhere.path().join("report.md"), "theirs").unwrap();
        std::os::unix::fs::symlink(elsewhere.path().join("report.md"), &link).unwrap();
        let save = json!({"action": "save", "path": link, "text": "mine"});
        let wf = bench.workflow(&[("save", "file", file(save))]);
        bench.run(&wf, "linked").await;
        let copy = bench.worktree("linked").path;
        assert_eq!(bench.stdout("linked", "save"), format!("{copy}/report.md"));
        assert_eq!(std::fs::read_to_string(&link).unwrap(), "theirs");
        std::fs::remove_file(&link).unwrap();
        bench.assert_project_untouched();
        links_in_the_project_never_lead_a_file_out_of_the_copy(&bench).await;
        bench.assert_project_untouched();
    }

    // What Git does not have is not in the copy. The step says so.
    std::fs::write(bench.project.path().join(".env"), "KEY=1").unwrap();
    let path = format!("{}/.env", bench.dir().replace('\\', "/"));
    let wf = bench.workflow(&[("read", "file", file(json!({"path": path})))]);
    bench.run(&wf, "r2").await;
    let problem = bench.errors("r2");
    assert!(problem.contains("not in the run's own copy"), "{problem}");
}

#[cfg(unix)]
async fn links_in_the_project_never_lead_a_file_out_of_the_copy(bench: &Bench) {
    let elsewhere = tempfile::tempdir().unwrap();
    std::fs::write(elsewhere.path().join("in.txt"), "read me").unwrap();
    let project = bench.project.path();
    let one = |action: &str, path: &str| {
        let work = json!({"action": action, "path": path, "text": "mine"});
        bench.workflow(&[("file", "file", json!({"file": work}))])
    };
    let whole = |path: &str| project.join(path).to_string_lossy().into_owned();

    // Git does not have the first link, so the copy gets a folder of its own.
    std::os::unix::fs::symlink(elsewhere.path(), project.join("reports")).unwrap();
    bench
        .run(&one("save", &whole("reports/new.md")), "folder")
        .await;
    let copy = bench.worktree("folder").path;
    assert_eq!(
        bench.stdout("folder", "file"),
        format!("{copy}/reports/new.md")
    );
    // What is only read may come through it.
    bench
        .run(&one("read", &whole("reports/in.txt")), "from")
        .await;
    assert_eq!(bench.stdout("from", "file"), "read me");

    // Git has the link too, so it is in the copy as well.
    std::os::unix::fs::symlink("app", project.join("same")).unwrap();
    sh(project, "git add reports same && git commit -qm links");
    for (run, path) in [
        ("tracked", whole("reports/new.md")),
        ("near", "reports/new.md".to_string()),
        ("around", "app/../reports/deep/new.md".to_string()),
        // The first folder is not there yet.
        ("unmade", "made/../reports/new.md".to_string()),
    ] {
        bench.run(&one("save", &path), run).await;
        let problem = bench.errors(run);
        assert!(problem.contains("leads out"), "{run}: {problem}");
    }
    assert_eq!(std::fs::read_dir(elsewhere.path()).unwrap().count(), 1);
    bench
        .run(&one("save", &whole("same/new.md")), "inside")
        .await;
    let copy = bench.worktree("inside").path;
    assert_eq!(bench.stdout("inside", "file"), format!("{copy}/app/new.md"));
    sh(project, "git reset -q HEAD~1 && rm reports same");
}

#[tokio::test]
async fn cancelling_a_waiting_run_and_deleting_runs_tidy_up_safely() {
    let b = Bench::new();
    let waits = |script: &str| {
        let (kind, config) = command(script);
        b.workflow(&[
            ("work", kind, config),
            ("ok", "approval", json!({"message":"Go on?"})),
        ])
    };
    b.run(&waits("true"), "run-clean").await;
    let path = b.worktree("run-clean").path;
    assert!(Path::new(&path).is_dir());
    assert!(b.engine.cancel_run("run-clean").unwrap());
    for _ in 0..200 {
        if b.worktree("run-clean").removed.is_some() {
            break;
        }
        tokio::time::sleep(std::time::Duration::from_millis(25)).await;
    }
    assert!(!Path::new(&path).exists());

    // A failed run leaves the history: only a folder with nothing to lose goes.
    for (id, script, stays) in [
        ("run-fail-a", "exit 1", false),
        ("run-fail-b", "echo x >> a.txt; exit 1", true),
    ] {
        b.run(&waits(script), id).await;
        assert_eq!(b.status(id), RunStatus::Failed);
        let path = b.worktree(id).path;
        assert!(Path::new(&path).is_dir());
        release_deleted(&b.db, Leaving::Run(id));
        assert_eq!(Path::new(&path).exists(), stays, "{id}");
    }
    let kept = b.worktree("run-fail-b").path;
    release_deleted(&b.db, Leaving::Finished);
    assert!(Path::new(&kept).is_dir());
}

#[test]
fn folder_names_come_from_the_ticket_or_the_workflow() {
    let wf: Workflow = serde_json::from_value(json!({
        "id":"w","name":"Fix: a ../bug / now","schemaVersion":CURRENT_SCHEMA_VERSION,
        "nodes":[],"edges":[]
    }))
    .unwrap();
    let key = |value: &str| ticket(&wf, &HashMap::from([("ticket".into(), value.into())]));
    assert_eq!(key("demo-42").as_deref(), Some("DEMO-42"));
    assert_eq!(key("sc-123").as_deref(), Some("SC-123"));
    for text in ["../DEMO-42", "Fix the cart", "", "A-1/../../x"] {
        assert_eq!(key(text), None, "{text}");
    }
    assert_eq!(slug(&wf.name, 40), "Fix-a-..-bug-now");
    assert_eq!(slug("...", 40), "");
}
