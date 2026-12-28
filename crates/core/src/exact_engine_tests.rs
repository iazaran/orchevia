//! Whole runs with an approval that shows the exact words, against a GitHub
//! that these tests play themselves: the free shipping example with revision A
//! (`> 100`) and revision B (`>= 100`).

use crate::actions::{State, Which};
use crate::db::{RunStatus, SqliteDb};
use crate::engine::{CancellationRegistry, Engine, EngineError};
use crate::exact::{exact_in, Edit, Exact, Found, Reviewed};
use crate::run_controls::RunOptions;
use crate::sending_tests::found;
use crate::workflow::Workflow;
use std::collections::HashMap;
use std::os::unix::fs::PermissionsExt;
use std::path::PathBuf;
use std::sync::{Arc, MutexGuard, PoisonError};

const A: &str = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const B: &str = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
const DRAFT: &str = "Orders of 100 do not get free shipping.";
const EDITED: &str = "Free shipping should include orders of exactly 100.";

/// A GitHub with one pull request. `withhold` keeps the answer to a comment
/// back, `refuse` says no, and `down` does not answer at all.
const GITHUB: &str = r#"#!/usr/bin/env python3
import datetime, json, os, sys
here = os.path.dirname(os.path.abspath(__file__))
def path(name): return os.path.join(here, name)
def read(name, other=""):
    return open(path(name)).read().strip() if os.path.exists(path(name)) else other
args = sys.argv[1:]
with open(path("calls"), "a") as log: log.write(json.dumps(args) + "\n")
if os.path.exists(path("down")):
    sys.stderr.write("Post: i/o timeout\n"); sys.exit(1)
comments = json.loads(read("comments", "[]"))
me = read("me", "reviewer")
for one in comments: one["viewerDidAuthor"] = one["author"]["login"] == me
if args[:2] == ["auth", "status"]:
    print(f"Logged in to github.com account {me} (keyring)")
elif args[:2] == ["pr", "view"]:
    print(json.dumps({
        "number": int(args[2]), "title": "Free shipping", "state": read("state", "OPEN"),
        "author": {"login": "ana"}, "headRefName": "shipping", "baseRefName": "main",
        "headRefOid": read("head"), "url": "https://github.com/acme/shop/pull/" + args[2],
        "isDraft": False, "reviewRequests": [], "labels": [],
        "files": [{"path": "shipping.py", "additions": 1, "deletions": 1}],
        "comments": comments}))
elif args[:2] == ["pr", "comment"]:
    if os.path.exists(path("refuse")):
        sys.stderr.write("HTTP 403: Resource not accessible\n"); sys.exit(1)
    number = len(comments) + 1
    url = f"https://github.com/acme/shop/pull/{args[2]}#issuecomment-{number}"
    comments.append({
        "id": f"IC_{number}", "author": {"login": me}, "viewerDidAuthor": True, "url": url,
        "body": args[args.index("--body") + 1],
        "createdAt": datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")})
    if os.path.exists(path("corrected")): comments[-1]["body"] = read("corrected")
    with open(path("comments"), "w") as out: out.write(json.dumps(comments))
    if os.path.exists(path("withhold")):
        if read("withhold") == "down": open(path("down"), "w").close()
        sys.stderr.write("Post: i/o timeout\n"); sys.exit(1)
    print(url)
elif args[:2] == ["pr", "create"]:
    if os.path.exists(path("withhold")):
        sys.stderr.write("Post: i/o timeout\n"); sys.exit(1)
    print("https://github.com/acme/shop/pull/8")
elif args[:2] == ["pr", "list"]:
    print(read("pulls", "[]"))
elif args[:2] == ["repo", "view"]:
    print(json.dumps({"nameWithOwner": "acme/shop", "owner": {"login": "acme"}, "name": "shop"}))
elif args[:2] == ["workflow", "run"]:
    jobs = json.loads(read("jobs", "[]"))
    number = 900 + len(jobs)
    jobs.append({"databaseId": number,
        "url": f"https://github.com/acme/shop/actions/runs/{number}", "createdAt":
        datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")})
    if os.path.exists(path("beside")): jobs.append({**jobs[-1], "databaseId": number + 50})
    with open(path("jobs"), "w") as out: out.write(json.dumps(jobs))
    if os.path.exists(path("withhold")):
        if read("withhold") == "down": open(path("down"), "w").close()
        sys.stderr.write("Post: i/o timeout\n"); sys.exit(1)
    if not os.path.exists(path("older")): print(jobs[-1]["url"])
elif args[:2] == ["run", "list"]:
    newest = json.loads(read("jobs", "[]"))[::-1]
    print(json.dumps(newest[:int(args[args.index("--limit") + 1])]))
elif args[:2] == ["run", "view"]:
    print(json.dumps({"status": "completed", "conclusion": "success", "jobs": [],
        "url": "https://github.com/acme/shop/actions/runs/" + args[2]}))
else:
    sys.stderr.write("HTTP 404: Not Found\n"); sys.exit(1)
"#;

struct Bench {
    dir: tempfile::TempDir,
    db: Arc<SqliteDb>,
    workflow: Workflow,
    _alone: MutexGuard<'static, ()>,
}

impl Drop for Bench {
    fn drop(&mut self) {
        std::env::remove_var("ORCHEVIA_GH_BIN");
    }
}

impl Bench {
    fn new() -> Self {
        let alone = crate::github::GH_BIN_TEST_LOCK
            .lock()
            .unwrap_or_else(PoisonError::into_inner);
        let dir = tempfile::tempdir().unwrap();
        let script = dir.path().join("gh");
        std::fs::write(&script, GITHUB).unwrap();
        std::fs::set_permissions(&script, std::fs::Permissions::from_mode(0o755)).unwrap();
        std::env::set_var("ORCHEVIA_GH_BIN", &script);
        let repo = dir.path().join("shop");
        std::fs::create_dir(&repo).unwrap();
        let git = |args: &[&str]| crate::git::git(repo.to_str().unwrap(), args, 10).unwrap();
        git(&["init", "-q", "-b", "main"]);
        git(&["remote", "add", "origin", "git@github.com:acme/shop.git"]);
        let workflow = serde_json::from_value(serde_json::json!({
            "schemaVersion": 6, "id": "review", "name": "Check a pull request",
            "defaults": { "repoDir": repo },
            "nodes": [
                { "id": "start", "type": "start" },
                { "id": "files", "type": "github", "config": {
                    "githubOp": { "op": "prFiles", "number": 42 } } },
                { "id": "review", "type": "command", "label": "Review", "config": {
                    "executable": "echo", "args": [DRAFT] } },
                { "id": "gate", "type": "approval", "config": {
                    "message": "Post this?", "exact": true } },
                { "id": "post", "type": "github", "label": "Post the comment", "config": {
                    "githubOp": { "op": "postComment", "number": 42,
                                  "body": "{{node.review.output}}" } } },
                { "id": "end", "type": "end" }
            ],
            "edges": [
                { "id": "1", "source": "start", "target": "files" },
                { "id": "2", "source": "files", "target": "review" },
                { "id": "3", "source": "review", "target": "gate" },
                { "id": "4", "source": "gate", "target": "post" },
                { "id": "5", "source": "post", "target": "end" }
            ]
        }))
        .unwrap();
        let db = Arc::new(SqliteDb::open_in_memory().unwrap());
        db.upsert_workflow(&workflow).unwrap();
        let bench = Self {
            dir,
            db,
            workflow,
            _alone: alone,
        };
        bench.say("head", A);
        bench
    }

    fn file(&self, name: &str) -> PathBuf {
        self.dir.path().join(name)
    }

    fn say(&self, name: &str, text: &str) {
        std::fs::write(self.file(name), text).unwrap();
    }

    fn unsay(&self, name: &str) {
        std::fs::remove_file(self.file(name)).unwrap();
    }

    fn engine(&self) -> Engine {
        Engine::new(Arc::clone(&self.db), CancellationRegistry::default())
    }

    async fn start(&self, run: &str) {
        self.start_as(run, RunOptions::default()).await;
    }

    async fn start_as(&self, run: &str, options: RunOptions) {
        let engine = self.engine();
        engine
            .start_run_with_options(&self.workflow, run, &HashMap::new(), &options)
            .unwrap();
        engine.execute(self.workflow.clone(), run.into()).await;
    }

    fn status(&self, run: &str) -> RunStatus {
        self.db.get_run(run).unwrap().unwrap().status
    }

    fn asked(&self, run: &str) -> (i64, Exact) {
        let rows = self.db.list_node_results(run).unwrap();
        let row = rows.iter().rev().find(|row| row.status == "paused");
        let row = row.expect("it asks");
        (row.id, exact_in(&row.structured_json).expect("exactly"))
    }

    async fn decide(
        &self,
        run: &str,
        approval: i64,
        approved: bool,
        reviewed: Option<Reviewed>,
    ) -> Result<(), EngineError> {
        let engine = self.engine();
        let next = engine.claim_approval(
            run,
            approved,
            None,
            Some(approval),
            reviewed.as_ref(),
            self.workflow.clone(),
        )?;
        if let Some(workflow) = next {
            engine.execute(workflow, run.into()).await;
        }
        Ok(())
    }

    async fn approve(&self, run: &str) {
        let (id, exact) = self.asked(run);
        let reviewed = Reviewed {
            seen: exact.seen,
            edits: Vec::new(),
            allow: Vec::new(),
        };
        self.decide(run, id, true, Some(reviewed)).await.unwrap();
    }

    /// Nobody can tell what became of the earlier try. A yes would not help, so
    /// it is not taken yet.
    async fn doubt(&self, run: &str) -> crate::exact::Earlier {
        let (id, exact) = self.asked(run);
        assert_eq!(found(&exact), [Found::NobodyKnows]);
        let reviewed = Reviewed {
            seen: exact.seen.clone(),
            edits: Vec::new(),
            allow: Vec::new(),
        };
        let refused = self.decide(run, id, true, Some(reviewed)).await;
        assert!(refused.unwrap_err().to_string().contains("Nobody can tell"));
        assert_eq!(self.status(run), RunStatus::Paused);
        exact.actions[0].earlier[0].clone()
    }

    fn comments(&self) -> Vec<String> {
        let text = std::fs::read_to_string(self.file("comments")).unwrap_or_else(|_| "[]".into());
        let all: Vec<serde_json::Value> = serde_json::from_str(&text).unwrap();
        all.iter()
            .map(|one| one["body"].as_str().unwrap().to_string())
            .collect()
    }

    fn problem(&self, run: &str, node: &str) -> String {
        let rows = self.db.list_node_results(run).unwrap();
        let row = rows.into_iter().rev().find(|row| row.node_id == node);
        row.and_then(|row| row.error).unwrap_or_default()
    }

    /// Go on with a failed run, as the button does.
    async fn go_on(&self, from: &str, to: &str) {
        let engine = self.engine();
        engine.go_on(from, to, false, None, to).unwrap();
        let workflow = self.db.get_run_workflow(to).unwrap().unwrap();
        engine.execute(workflow, to.into()).await;
    }
}

/// A pull request as GitHub lists it, made now.
fn pull(number: u64, head: &str, more: serde_json::Value) -> serde_json::Value {
    let mut one = serde_json::json!({
        "number": number, "url": format!("https://github.com/acme/shop/pull/{number}"),
        "createdAt": chrono::Utc::now().to_rfc3339(),
        "headRefName": head, "baseRefName": "main", "headRepositoryOwner": {"login": "acme"},
        "author": {"login": "reviewer"}, "title": "Fix the cart", "body": "It adds up now.",
        "state": "OPEN", "headRefOid": A, "isDraft": false,
    });
    for (key, value) in more.as_object().unwrap() {
        one[key] = value.clone();
    }
    one
}

#[tokio::test]
async fn the_pull_request_of_somebody_else_is_not_ours() {
    let json = |value| serde_json::to_string::<serde_json::Value>(&value).unwrap();
    let other = |more: serde_json::Value| pull(9, "fix", more);
    let ours = pull(8, "fix", serde_json::json!({}));
    let cases = [
        // Nothing of ours is there, so the first try did nothing.
        ("nothing", serde_json::json!([]), State::Failed),
        ("ours", serde_json::json!([ours]), State::Confirmed),
        (
            "ours and another base",
            serde_json::json!([other(serde_json::json!({"baseRefName": "develop"})), ours]),
            State::Confirmed,
        ),
        (
            "the branch of a fork",
            serde_json::json!([other(serde_json::json!({
                "headRepositoryOwner": {"login": "bob"}, "author": {"login": "bob"},
                "baseRefName": "develop", "title": "Something else",
            }))]),
            State::Failed,
        ),
        (
            "the same branch with other words",
            serde_json::json!([other(serde_json::json!({"title": "Fix"}))]),
            State::Uncertain,
        ),
        (
            "somebody else was faster",
            serde_json::json!([other(serde_json::json!({"author": {"login": "bob"}}))]),
            State::Uncertain,
        ),
    ];
    for (name, mut listed, expected) in cases {
        let mut bench = Bench::new();
        // The wait for the turn of this test can be longer than a minute.
        for one in listed.as_array_mut().unwrap() {
            one["createdAt"] = serde_json::json!(chrono::Utc::now().to_rfc3339());
        }
        let post = bench.workflow.nodes.iter_mut().find(|n| n.id == "post");
        post.unwrap().config = serde_json::from_value(serde_json::json!({
            "githubOp": {"op": "createPr", "title": "Fix the cart", "body": "It adds up now.",
                         "base": "main", "head": "fix"},
        }))
        .unwrap();
        bench.db.upsert_workflow(&bench.workflow).unwrap();
        bench.say("pulls", &json(listed));
        bench.say("withhold", "once");
        bench.start("one").await;
        bench.approve("one").await;
        let line = bench.db.list_outside_actions(&Which::default()).unwrap();
        assert_eq!(line[0].state, expected, "{name} {}", line[0].problem);
        if expected == State::Confirmed {
            assert_eq!(line[0].external_id, "8", "{name}");
        }
    }
}

#[tokio::test]
async fn a_job_for_another_branch_is_another_job() {
    let mut bench = Bench::new();
    let set = |bench: &mut Bench, branch: &str| {
        let post = bench.workflow.nodes.iter_mut().find(|n| n.id == "post");
        post.unwrap().config = serde_json::from_value(serde_json::json!({
            "githubOp": {"op": "runWorkflow", "workflow": "release.yml", "ref": branch},
            "timeoutSecs": 30,
        }))
        .unwrap();
        bench.db.upsert_workflow(&bench.workflow).unwrap();
    };
    set(&mut bench, "staging");
    bench.start("one").await;
    let (_, exact) = bench.asked("one");
    assert!(exact.actions[0].target.contains("staging"), "{exact:?}");
    bench.approve("one").await;
    assert_eq!(bench.status("one"), RunStatus::Succeeded);
    {
        let conn = bench.db.connection().unwrap();
        conn.execute_batch(
            "UPDATE runs SET status = 'failed' WHERE id = 'one';
             UPDATE node_results SET status = 'failed', error = 'Interrupted'
             WHERE run_id = 'one' AND node_id = 'post';",
        )
        .unwrap();
    }
    set(&mut bench, "production");
    let engine = bench.engine();
    engine.go_on("one", "two", true, None, "two").unwrap();
    let workflow = bench.db.get_run_workflow("two").unwrap().unwrap();
    engine.execute(workflow, "two".into()).await;
    // The person sees both, and their yes is for the second one.
    let (_, exact) = bench.asked("two");
    let action = &exact.actions[0];
    assert!(!action.done);
    assert!(action.target.contains("production"), "{}", action.target);
    assert!(
        action.limits.iter().any(|one| one.contains("staging")),
        "{:?}",
        action.limits
    );
    bench.approve("two").await;
    assert_eq!(
        bench.status("two"),
        RunStatus::Succeeded,
        "{}",
        bench.problem("two", "post")
    );
    let calls = std::fs::read_to_string(bench.file("calls")).unwrap();
    let started = calls
        .lines()
        .filter(|line| line.contains(r#""workflow", "run""#));
    assert_eq!(started.count(), 2);
}

impl Bench {
    /// The project has a commit, and the pull request is about that one.
    fn with_a_commit(&self) -> String {
        let repo = self.file("shop").to_string_lossy().into_owned();
        let git = |args: &[&str]| crate::git::git(&repo, args, 10).unwrap();
        git(&["config", "user.email", "me@example.com"]);
        git(&["config", "user.name", "Me"]);
        git(&["commit", "-q", "--allow-empty", "-m", "first"]);
        self.say("head", crate::git::head_sha(&repo).unwrap().trim());
        repo
    }

    /// Put these steps in the place of the review, one after another.
    fn steps(&mut self, steps: serde_json::Value, in_a_copy: bool) {
        let mut wf = serde_json::to_value(&self.workflow).unwrap();
        wf["defaults"]["worktree"] = in_a_copy.into();
        let nodes = wf["nodes"].as_array_mut().unwrap();
        nodes.retain(|node| node["id"] != "review");
        let mut order = vec!["start".to_string(), "files".into()];
        for mut step in steps.as_array().unwrap().clone() {
            step["position"] = serde_json::json!({"x": 0, "y": 0});
            order.push(step["id"].as_str().unwrap().into());
            nodes.push(step);
        }
        order.extend(["gate".into(), "post".into(), "end".into()]);
        let edges = order.windows(2).enumerate();
        wf["edges"] = edges
            .map(|(at, pair)| {
                serde_json::json!({"id": format!("e{at}"), "source": pair[0], "target": pair[1]})
            })
            .collect();
        self.workflow = serde_json::from_value(wf).unwrap();
        self.db.upsert_workflow(&self.workflow).unwrap();
    }
}

fn shell(id: &str, script: &str) -> serde_json::Value {
    serde_json::json!({"id": id, "type": "command",
        "config": {"executable": "sh", "args": ["-c", script]}})
}

/// Only a commit that this run made itself is no news.
#[tokio::test]
async fn a_commit_is_only_ours_with_a_proof() {
    for (name, in_a_copy, is_news) in [
        // The person and the run share the folder and the address.
        ("a program in the folder of the person", false, true),
        ("a Git step in the folder of the person", false, false),
        ("a program in the run's own copy", true, false),
    ] {
        let mut bench = Bench::new();
        bench.with_a_commit();
        let head = bench.file("head");
        let tell = format!("git rev-parse HEAD > '{}'", head.display());
        let commit = "git commit -q --allow-empty -m next";
        let steps = if name.starts_with("a Git step") {
            serde_json::json!([
                shell("write", "echo more > more.txt && git add more.txt"),
                {"id": "save", "type": "git", "config": {"gitOp": {"op": "commit", "message": "next"}}},
                shell("review", &format!("{tell}; echo Fine.")),
            ])
        } else {
            serde_json::json!([shell(
                "review",
                &format!("{commit} && {tell} && echo Fine.")
            )])
        };
        bench.steps(steps, in_a_copy);
        bench.start("one").await;
        let (_, exact) = bench.asked("one");
        assert_eq!(
            exact.blocked.is_some(),
            is_news,
            "{name} {:?}",
            exact.blocked
        );
    }
}

/// The run's own copy of the project is no proof either: the person can work
/// there while the run waits.
#[tokio::test]
async fn a_change_while_no_step_was_at_work_is_news_also_in_the_own_copy() {
    // The clock of the files can be a few milliseconds behind.
    let (tick, second) = (Some(10), Some(1_000));
    for (by_the_run, earlier, is_news) in [
        (true, None, false),
        (true, tick, false),
        (true, second, true),
        (false, None, true),
    ] {
        let mut bench = Bench::new();
        let repo = bench.with_a_commit();
        std::fs::write(bench.file("shop").join("prices.txt"), "Room 100").unwrap();
        for args in [&["add", "."][..], &["commit", "-qm", "prices"]] {
            crate::git::git(&repo, args, 10).unwrap();
        }
        bench.say("head", crate::git::head_sha(&repo).unwrap().trim());
        let change = if by_the_run {
            "echo 'Room 120' > prices.txt"
        } else {
            "echo more > other.txt"
        };
        let read = serde_json::json!({"action": "read", "path": "prices.txt"});
        bench.steps(
            serde_json::json!([
                {"id": "read", "type": "file", "config": {"file": read}},
                shell("change", change),
                {"id": "wait", "type": "approval", "config": {"message": "Go on?"}},
                shell("review", "echo Fine."),
            ]),
            true,
        );
        bench.start("one").await;
        let run = bench.db.get_run("one").unwrap().unwrap();
        let copy = run.execution.worktree.unwrap().path;
        let file = std::path::Path::new(&copy).join("prices.txt");
        if !by_the_run {
            // Nobody writes in the very moment in which a step ends, or answers
            // in the moment of writing. The clock of the files is a little
            // behind, so it would look like the work of a step.
            let moment = std::time::Duration::from_millis(100);
            tokio::time::sleep(moment).await;
            std::fs::write(&file, "Room 150").unwrap();
            tokio::time::sleep(moment).await;
        }
        let rows = bench.db.list_node_results("one").unwrap();
        if let Some(earlier) = earlier {
            let mut all = rows.iter().filter(|row| row.node_id == "change");
            let began = all.next_back().unwrap().started_at;
            let time = began - chrono::Duration::milliseconds(earlier);
            let file = std::fs::File::options().write(true).open(&file).unwrap();
            file.set_modified(time.into()).unwrap();
        }
        // The first approval is about nothing in particular.
        let waits = rows.iter().rev().find(|row| row.status == "paused");
        let waits = waits.unwrap().id;
        bench.decide("one", waits, true, None).await.unwrap();
        let (_, exact) = bench.asked("one");
        let changed = exact.sources.iter().any(crate::exact::Checked::changed);
        assert_eq!(changed, is_news, "{earlier:?} {:?}", exact.sources);
    }
}

fn edit(content: &str) -> Vec<Edit> {
    vec![Edit {
        node_id: "post".into(),
        content: Some(content.into()),
        ..Edit::default()
    }]
}

#[tokio::test]
async fn only_the_words_that_the_person_approved_are_posted() {
    let bench = Bench::new();
    bench.start("one").await;
    let (id, exact) = bench.asked("one");
    assert_eq!(exact.blocked, None);
    let action = &exact.actions[0];
    assert_eq!(action.does, "Comment on pull request 42");
    assert_eq!(action.target, "Pull request 42 of acme/shop");
    assert_eq!(action.account, "reviewer");
    assert_eq!(action.content, DRAFT);
    assert_eq!(action.revision, A);
    assert_eq!(action.standing, "open");
    assert_eq!(exact.sources.len(), 1);
    assert!(!exact.sources[0].changed());

    let rows = |node: &str| {
        let rows = bench.db.list_node_results("one").unwrap();
        rows.iter().filter(|row| row.node_id == node).count()
    };
    let asked_before = rows("review");
    let reviewed = Reviewed {
        seen: exact.seen,
        edits: edit(EDITED),
        allow: Vec::new(),
    };
    bench.decide("one", id, true, Some(reviewed)).await.unwrap();
    assert_eq!(bench.status("one"), RunStatus::Succeeded);
    assert_eq!(bench.comments(), [EDITED]);
    // Nothing before the approval ran again for the other words.
    assert_eq!(rows("review"), asked_before);

    let lines = bench.db.list_outside_actions(&Which::default()).unwrap();
    assert_eq!(lines.len(), 1);
    assert_eq!(lines[0].state, State::Confirmed);
    assert_eq!(lines[0].external_id, "1");
    assert_eq!(lines[0].revision, A);
    assert_eq!(lines[0].content, EDITED);
    assert!(lines[0].approval_id.is_some());
}

#[tokio::test]
async fn a_no_posts_nothing() {
    let bench = Bench::new();
    bench.start("one").await;
    let (id, _) = bench.asked("one");
    bench.decide("one", id, false, None).await.unwrap();
    assert_eq!(bench.status("one"), RunStatus::Failed);
    assert!(bench.comments().is_empty());
    assert!(bench
        .db
        .list_outside_actions(&Which::default())
        .unwrap()
        .is_empty());
}

#[tokio::test]
async fn a_new_commit_after_the_yes_stops_the_comment_and_is_checked_first() {
    let bench = Bench::new();
    bench.start("one").await;
    // The person looked at A, and B arrives before the yes.
    bench.say("head", B);
    bench.approve("one").await;
    assert!(bench.comments().is_empty());
    assert_eq!(bench.status("one"), RunStatus::Paused);
    let (id, exact) = bench.asked("one");
    let notice = exact.notice.clone().unwrap();
    assert!(notice.contains("aaaaaaa is now bbbbbbb"), "{notice}");
    assert!(exact.blocked.is_some());
    // The older review cannot be posted any more.
    let reviewed = Reviewed {
        seen: exact.seen.clone(),
        edits: Vec::new(),
        allow: Vec::new(),
    };
    let refused = bench.decide("one", id, true, Some(reviewed)).await;
    assert!(refused.unwrap_err().to_string().contains("new commit"));

    let again = exact.again.unwrap();
    assert_eq!(again.steps, ["files", "Review"]);
    let engine = bench.engine();
    let workflow = engine.check_new_version("one", id).unwrap();
    engine.execute(workflow, "one".into()).await;
    let (_, exact) = bench.asked("one");
    assert_eq!(exact.blocked, None);
    assert_eq!(exact.actions[0].revision, B);
    bench.approve("one").await;
    assert_eq!(bench.status("one"), RunStatus::Succeeded);
    assert_eq!(bench.comments(), [DRAFT]);
}

#[tokio::test]
async fn looking_again_sees_the_new_commit_before_the_yes() {
    let bench = Bench::new();
    bench.start("one").await;
    let (id, before) = bench.asked("one");
    bench.say("head", B);
    let now = bench.engine().look_again("one", id).unwrap();
    assert!(now.blocked.unwrap().contains("new commit"));
    // The page that still shows the first version cannot decide.
    let reviewed = Reviewed {
        seen: before.seen,
        edits: Vec::new(),
        allow: Vec::new(),
    };
    let refused = bench.decide("one", id, true, Some(reviewed)).await;
    assert!(refused.unwrap_err().to_string().contains("changed since"));
    assert_eq!(bench.status("one"), RunStatus::Paused);
    assert!(bench.comments().is_empty());
}

#[tokio::test]
async fn a_lost_answer_never_makes_a_second_comment() {
    let bench = Bench::new();
    bench.start("one").await;
    // GitHub takes the comment, and its answer is lost. Orchevia finds it.
    bench.say("withhold", "once");
    bench.approve("one").await;
    assert_eq!(bench.status("one"), RunStatus::Succeeded);
    assert_eq!(bench.comments(), [DRAFT]);
    let line = &bench.db.list_outside_actions(&Which::default()).unwrap()[0];
    assert_eq!(line.proof, crate::actions::Proof::Found);
    assert_eq!(line.external_id, "1");
}

#[tokio::test]
async fn a_run_that_goes_on_after_a_lost_answer_finds_the_comment() {
    let bench = Bench::new();
    bench.start("one").await;
    // The comment arrives, and from then on GitHub cannot be reached.
    bench.say("withhold", "down");
    let (id, exact) = bench.asked("one");
    let reviewed = Reviewed {
        seen: exact.seen,
        edits: edit(EDITED),
        allow: Vec::new(),
    };
    bench.decide("one", id, true, Some(reviewed)).await.unwrap();
    assert_eq!(bench.status("one"), RunStatus::Failed);
    let open = Which {
        uncertain: true,
        ..Which::default()
    };
    assert_eq!(bench.db.list_outside_actions(&open).unwrap().len(), 1);

    bench.unsay("down");
    bench.unsay("withhold");
    bench.go_on("one", "two").await;
    // It is there with the words of the first try. So there is nothing to ask,
    // and nothing is posted again.
    assert_eq!(bench.status("two"), RunStatus::Succeeded);
    let rows = bench.db.list_node_results("two").unwrap();
    assert!(rows.iter().all(|row| row.status != "paused"));
    let row = rows.iter().find(|row| row.node_id == "gate").unwrap();
    let exact = exact_in(&row.structured_json).unwrap();
    assert_eq!(exact.actions[0].content, EDITED);
    assert_eq!(found(&exact), [Found::There]);
    assert!(exact.actions[0].earlier[0].url.ends_with("#issuecomment-1"));
    assert_eq!(bench.comments(), [EDITED]);
    assert!(bench.db.list_outside_actions(&open).unwrap().is_empty());
}

/// The answer got lost, and the comment did not arrive. The approval says so,
/// and the step looks once more after the yes.
#[tokio::test]
async fn an_approval_says_that_an_earlier_try_did_not_arrive() {
    for arrives_late in [false, true] {
        let bench = Bench::new();
        bench.start("one").await;
        bench.say("withhold", "down");
        bench.approve("one").await;
        let late = std::fs::read_to_string(bench.file("comments")).unwrap();
        for name in ["down", "withhold", "comments"] {
            bench.unsay(name);
        }
        bench.go_on("one", "two").await;
        let (id, exact) = bench.asked("two");
        assert_eq!(found(&exact), [Found::NotThere]);
        assert!(!exact.actions[0].done);
        // Another look finds the same, and the line stays open until the yes.
        let again = bench.engine().look_again("two", id).unwrap();
        assert_eq!(again.seen, exact.seen);
        if arrives_late {
            bench.say("comments", &late);
        }
        bench.approve("two").await;
        assert_eq!(bench.status("two"), RunStatus::Succeeded);
        assert_eq!(bench.comments(), [DRAFT], "late: {arrives_late}");
    }
}

/// Nobody can look from another account. The approval asks for the word of the
/// person, and then it knows.
#[tokio::test]
async fn an_approval_takes_the_word_of_the_person_about_an_earlier_try() {
    for is_there in [true, false] {
        let bench = Bench::new();
        bench.start("one").await;
        bench.say("withhold", "down");
        bench.approve("one").await;
        bench.unsay("down");
        bench.unsay("withhold");
        bench.say("me", "somebody");
        bench.go_on("one", "two").await;
        let (id, exact) = bench.asked("two");
        assert_eq!(found(&exact), [Found::NobodyKnows]);
        let doubt = &exact.actions[0].earlier[0];
        assert!(doubt.why.contains("reviewer") && doubt.why.contains("somebody"));
        bench
            .db
            .settle_outside_action(doubt.line, is_there)
            .unwrap();
        let now = bench.engine().look_again("two", id).unwrap();
        assert!(now.actions[0].earlier.is_empty());
        assert_eq!(now.actions[0].done, is_there);
        bench.approve("two").await;
        assert_eq!(bench.status("two"), RunStatus::Succeeded);
        assert_eq!(bench.comments().len(), if is_there { 1 } else { 2 });
    }
}

/// The comment arrived, and the person corrected it on GitHub before the run
/// went on. It has other words now, so only they can tell.
#[tokio::test]
async fn a_comment_that_was_changed_since_is_a_doubt_and_not_posted_again() {
    for looks_at_once in [true, false] {
        let bench = Bench::new();
        bench.start("one").await;
        bench.say("withhold", if looks_at_once { "once" } else { "down" });
        if looks_at_once {
            bench.say("corrected", "Corrected by hand.");
        }
        bench.approve("one").await;
        assert_eq!(bench.status("one"), RunStatus::Failed);
        for name in ["down", "withhold", "corrected"] {
            let _ = std::fs::remove_file(bench.file(name));
        }
        let text = std::fs::read_to_string(bench.file("comments")).unwrap();
        bench.say("comments", &text.replace(DRAFT, "Corrected by hand."));
        bench.go_on("one", "two").await;
        let doubt = bench.doubt("two").await;
        assert!(doubt.why.contains("other words"), "{}", doubt.why);
        assert!(doubt.url.ends_with("#issuecomment-1"), "{}", doubt.url);
        assert_eq!(bench.comments(), ["Corrected by hand."]);
        bench.db.settle_outside_action(doubt.line, true).unwrap();
        let (id, _) = bench.asked("two");
        bench.engine().look_again("two", id).unwrap();
        bench.approve("two").await;
        assert_eq!(bench.status("two"), RunStatus::Succeeded);
        assert_eq!(bench.comments(), ["Corrected by hand."]);
        let line = bench.db.outside_action(doubt.line).unwrap().unwrap();
        assert_eq!(line.external_id, "1");
    }
}

/// With more than one newer comment, nobody can say either which one it is.
#[tokio::test]
async fn several_newer_comments_are_a_doubt_without_a_link() {
    let bench = Bench::new();
    bench.start("one").await;
    bench.say("withhold", "down");
    bench.approve("one").await;
    bench.unsay("down");
    bench.unsay("withhold");
    let at = chrono::Utc::now().to_rfc3339();
    let comments: Vec<_> = (1..3)
        .map(|number| {
            serde_json::json!({ "id": format!("IC_{number}"), "author": { "login": "reviewer" },
                "url": format!("https://github.com/acme/shop/pull/42#issuecomment-{number}"),
                "body": format!("Remark {number}."), "createdAt": at })
        })
        .collect();
    bench.say("comments", &serde_json::to_string(&comments).unwrap());
    bench.go_on("one", "two").await;
    let doubt = bench.doubt("two").await;
    assert!(doubt.why.contains("2 newer comments"), "{}", doubt.why);
    assert_eq!(doubt.url, "");
    assert_eq!(bench.comments().len(), 2);
}

/// The clocks of two computers differ, so also a comment from a little before the
/// try can be the one. When a newer one has other words, that is no proof.
#[tokio::test]
async fn a_comment_from_before_the_try_is_no_proof_beside_a_changed_one() {
    let comment = |number: u64, body: &str, seconds: i64| {
        let at = chrono::Utc::now() - chrono::Duration::seconds(seconds);
        serde_json::json!({ "id": format!("IC_{number}"), "author": { "login": "reviewer" },
            "url": format!("https://github.com/acme/shop/pull/42#issuecomment-{number}"),
            "body": body, "createdAt": at.to_rfc3339() })
    };
    let listed = |all: &[serde_json::Value]| serde_json::to_string(all).unwrap();
    for (name, is_doubt) in [
        ("before, and a newer one with other words", true),
        ("the same, seen by the step itself", true),
        // GitHub only tells whole seconds, so nobody knows which came first.
        ("before, in the second of the try, and a newer one", true),
        ("only the one from before", false),
        ("only the one from before, in the second of the try", false),
        (
            "the one of the step, and a newer one with other words",
            false,
        ),
    ] {
        let bench = Bench::new();
        bench.start("one").await;
        bench.say("comments", &listed(&[comment(1, DRAFT, 30)]));
        let at_once = name.starts_with("the same");
        bench.say("withhold", if at_once { "once" } else { "down" });
        if at_once {
            bench.say("corrected", "Corrected by hand.");
        } else if name.starts_with("the one") {
            bench.unsay("comments");
        }
        bench.approve("one").await;
        assert_eq!(bench.status("one"), RunStatus::Failed, "{name}");
        for file in ["down", "withhold", "corrected"] {
            let _ = std::fs::remove_file(bench.file(file));
        }
        if name.starts_with("before") {
            // The comment of the step did not arrive.
            let all = [comment(1, DRAFT, 30), comment(2, "Thank you.", 0)];
            bench.say("comments", &listed(&all));
        } else if name.starts_with("only") {
            bench.say("comments", &listed(&[comment(1, DRAFT, 30)]));
        } else if name.starts_with("the one") {
            let text = std::fs::read_to_string(bench.file("comments")).unwrap();
            let mut all: Vec<serde_json::Value> = serde_json::from_str(&text).unwrap();
            all.push(comment(2, "Thank you.", 0));
            bench.say("comments", &listed(&all));
        }
        let tried = bench.db.list_outside_actions(&Which::default()).unwrap()[0].created_at;
        let at = |seconds: i64| {
            let at = tried + chrono::Duration::seconds(seconds);
            at.to_rfc3339_opts(chrono::SecondsFormat::Secs, true)
        };
        let made = match name {
            _ if name.contains("in the second") => Some([at(0), at(1)]),
            _ if name.starts_with("the one") => Some([at(1), at(2)]),
            _ => None,
        };
        if let Some(made) = made {
            let text = std::fs::read_to_string(bench.file("comments")).unwrap();
            let mut all: Vec<serde_json::Value> = serde_json::from_str(&text).unwrap();
            for (one, at) in all.iter_mut().zip(made) {
                one["createdAt"] = at.into();
            }
            bench.say("comments", &listed(&all));
        }
        let before = bench.comments();
        bench.go_on("one", "two").await;
        if is_doubt {
            let doubt = bench.doubt("two").await;
            assert!(
                doubt.url.ends_with("#issuecomment-2"),
                "{name}: {}",
                doubt.url
            );
        } else {
            assert_eq!(bench.status("two"), RunStatus::Succeeded, "{name}");
            let line = &bench.db.list_outside_actions(&Which::default()).unwrap()[0];
            assert_eq!(line.external_id, "1", "{name}");
        }
        assert_eq!(bench.comments(), before, "{name}");
    }
}

/// Comments of somebody else, older ones, and those that another run posted say
/// nothing about this try.
#[tokio::test]
async fn comments_that_belong_to_something_else_are_no_doubt() {
    let comment = |number: u64, author: &str, minutes: i64| {
        let at = chrono::Utc::now() - chrono::Duration::minutes(minutes);
        serde_json::json!({ "id": format!("IC_{number}"), "author": { "login": author },
            "url": format!("https://github.com/acme/shop/pull/42#issuecomment-{number}"),
            "body": "Something else.", "createdAt": at.to_rfc3339() })
    };
    // The other run posts other words, or the very same ones.
    for edits in [edit(EDITED), Vec::new()] {
        let bench = Bench::new();
        bench.start("zero").await;
        let (id, exact) = bench.asked("zero");
        let reviewed = Reviewed {
            seen: exact.seen,
            edits,
            allow: Vec::new(),
        };
        bench
            .decide("zero", id, true, Some(reviewed))
            .await
            .unwrap();
        assert_eq!(bench.status("zero"), RunStatus::Succeeded);
        let text = std::fs::read_to_string(bench.file("comments")).unwrap();
        let mut all: Vec<serde_json::Value> = serde_json::from_str(&text).unwrap();
        all.push(comment(20, "reviewer", 180));
        all.push(comment(21, "ana", 0));
        let others = serde_json::to_string(&all).unwrap();
        bench.say("comments", &others);

        bench.start("one").await;
        bench.say("withhold", "down");
        bench.approve("one").await;
        bench.unsay("down");
        bench.unsay("withhold");
        // This one did not arrive.
        bench.say("comments", &others);
        bench.go_on("one", "two").await;
        let (_, exact) = bench.asked("two");
        let earlier = &exact.actions[0].earlier;
        assert_eq!(found(&exact), [Found::NotThere], "{earlier:?}");
        bench.approve("two").await;
        assert_eq!(bench.status("two"), RunStatus::Succeeded);
        assert_eq!(bench.comments().len(), all.len() + 1);
    }
}

/// The person changed the words, and only then said that it is there already.
/// The change is about nothing any more, and the run goes on.
#[tokio::test]
async fn a_change_of_something_that_is_done_is_left_out() {
    let bench = Bench::new();
    bench.start("one").await;
    bench.say("withhold", "down");
    bench.approve("one").await;
    bench.unsay("down");
    bench.unsay("withhold");
    bench.say("me", "somebody");
    bench.go_on("one", "two").await;
    let doubt = bench.doubt("two").await;
    bench.db.settle_outside_action(doubt.line, true).unwrap();
    let (id, _) = bench.asked("two");
    let now = bench.engine().look_again("two", id).unwrap();
    assert!(now.actions[0].done);
    let late = |node: &str| Reviewed {
        seen: now.seen.clone(),
        edits: vec![Edit {
            node_id: node.into(),
            content: Some(EDITED.into()),
            ..Edit::default()
        }],
        allow: vec![crate::fact_check::Allow {
            node_id: node.into(),
            check: String::new(),
            key: "100".into(),
            note: "It is fine.".into(),
        }],
    };
    // A step that is not in this approval is still a mistake.
    let refused = bench.decide("two", id, true, Some(late("other"))).await;
    assert!(refused.unwrap_err().to_string().contains("belongs to no"));
    bench
        .decide("two", id, true, Some(late("post")))
        .await
        .unwrap();
    assert_eq!(bench.status("two"), RunStatus::Succeeded);
    assert_eq!(bench.comments(), [DRAFT]);
}

/// One thing is there, and another one still needs a yes.
#[tokio::test]
async fn an_approval_only_asks_for_what_is_not_there() {
    let mut bench = Bench::new();
    let note = bench.file("shop").join("note.txt");
    let step = serde_json::json!({ "id": "note", "type": "file", "label": "Keep a note",
        "config": { "file": { "action": "save", "path": note, "text": "Posted." } } });
    bench
        .workflow
        .nodes
        .push(serde_json::from_value(step).unwrap());
    let last = bench.workflow.edges.iter_mut().find(|edge| edge.id == "5");
    last.unwrap().target = "note".into();
    let edge = serde_json::json!({ "id": "6", "source": "note", "target": "end" });
    bench
        .workflow
        .edges
        .push(serde_json::from_value(edge).unwrap());
    bench.db.upsert_workflow(&bench.workflow).unwrap();
    bench.start("one").await;
    bench.say("withhold", "down");
    bench.approve("one").await;
    bench.unsay("down");
    bench.unsay("withhold");
    bench.go_on("one", "two").await;
    let (id, exact) = bench.asked("two");
    let done: Vec<bool> = exact.actions.iter().map(|one| one.done).collect();
    assert_eq!(done, [true, false]);
    assert_eq!(found(&exact), [Found::There]);
    // It still says that after another look, although the line is closed now.
    let again = bench.engine().look_again("two", id).unwrap();
    assert_eq!(found(&again), [Found::There]);
    assert!(!note.exists());
    bench.approve("two").await;
    assert_eq!(bench.status("two"), RunStatus::Succeeded);
    assert_eq!(bench.comments(), [DRAFT]);
    assert_eq!(std::fs::read_to_string(&note).unwrap().trim(), "Posted.");
}

/// The first try wrote as somebody else, so this account cannot say whether
/// the comment is there.
#[tokio::test]
async fn another_account_cannot_say_what_the_first_one_did() {
    let bench = Bench::new();
    bench.start("one").await;
    bench.say("withhold", "down");
    bench.approve("one").await;
    assert_eq!(bench.status("one"), RunStatus::Failed);
    bench.unsay("down");
    bench.unsay("withhold");
    bench.say("me", "somebody");
    bench.go_on("one", "two").await;
    let said = bench.doubt("two").await.why;
    assert!(
        said.contains("reviewer") && said.contains("somebody"),
        "{said}"
    );
    assert_eq!(bench.comments(), [DRAFT]);
    // With the first account it finds it, so there is nothing to ask.
    bench.unsay("me");
    bench.go_on("one", "three").await;
    assert_eq!(bench.status("three"), RunStatus::Succeeded);
    assert_eq!(bench.comments(), [DRAFT]);
}

#[tokio::test]
async fn a_no_of_github_is_no_doubt() {
    let bench = Bench::new();
    bench.start("one").await;
    bench.say("refuse", "");
    bench.approve("one").await;
    assert_eq!(bench.status("one"), RunStatus::Failed);
    assert!(bench.problem("one", "post").contains("403"));
    let line = &bench.db.list_outside_actions(&Which::default()).unwrap()[0];
    assert_eq!(line.state, State::Failed);
    bench.unsay("refuse");
    bench.go_on("one", "two").await;
    bench.approve("two").await;
    assert_eq!(bench.comments(), [DRAFT]);
}

#[tokio::test]
async fn two_devices_decide_once() {
    let bench = Bench::new();
    bench.start("one").await;
    let (id, exact) = bench.asked("one");
    let phone = Reviewed {
        seen: exact.seen.clone(),
        edits: edit(EDITED),
        allow: Vec::new(),
    };
    let desk = Reviewed {
        seen: exact.seen,
        edits: Vec::new(),
        allow: Vec::new(),
    };
    let (first, second) = tokio::join!(
        bench.decide("one", id, true, Some(phone)),
        bench.decide("one", id, true, Some(desk))
    );
    assert!(first.is_ok() != second.is_ok(), "{first:?} {second:?}");
    assert_eq!(bench.comments().len(), 1);
    // The same answer once more changes nothing.
    assert!(bench.decide("one", id, true, None).await.is_err());
    assert_eq!(bench.comments().len(), 1);
}

#[tokio::test]
async fn an_older_page_cannot_say_yes_to_words_that_it_does_not_show() {
    let bench = Bench::new();
    bench.start("one").await;
    let (id, _) = bench.asked("one");
    let refused = bench.decide("one", id, true, None).await.unwrap_err();
    assert!(refused.to_string().contains("Update Orchevia here"));
    assert_eq!(bench.status("one"), RunStatus::Paused);
    assert!(bench.comments().is_empty());
}

#[tokio::test]
async fn another_account_or_a_closed_pull_request_asks_again() {
    for (name, text, expected) in [
        ("me", "somebody", "somebody"),
        ("state", "MERGED", "merged"),
    ] {
        let bench = Bench::new();
        bench.start("one").await;
        bench.say(name, text);
        bench.approve("one").await;
        assert!(bench.comments().is_empty(), "{name}");
        let notice = bench.asked("one").1.notice.unwrap();
        assert!(notice.contains(expected), "{notice}");
        // The person sees the new state, and their yes counts for that.
        bench.approve("one").await;
        assert_eq!(bench.comments(), [DRAFT], "{name}");
    }
}

#[tokio::test]
async fn a_rehearsal_still_goes_through_without_asking() {
    let bench = Bench::new();
    let options = RunOptions {
        rehearsal: true,
        ..RunOptions::default()
    };
    bench.start_as("one", options).await;
    assert_eq!(bench.status("one"), RunStatus::Succeeded);
    assert!(bench.comments().is_empty());
}

/// What is certain about a run (`evidence.rs`).
#[tokio::test]
async fn the_evidence_of_a_review_names_the_commit_the_words_and_the_comment() {
    use crate::evidence::{look_online, of_run, DecisionKind, Now, OpenKind, SubjectKind};
    let bench = Bench::new();
    bench.start("one").await;
    let waits = of_run(&bench.db, "one").unwrap();
    assert!(waits.open.iter().any(|one| one.kind == OpenKind::Approval));
    let (id, exact) = bench.asked("one");
    let reviewed = Reviewed {
        seen: exact.seen,
        edits: edit(EDITED),
        allow: Vec::new(),
    };
    let phone = bench.decide("one", id, true, Some(reviewed));
    crate::decided_from::browser("Phone".into(), phone)
        .await
        .unwrap();

    let calls = || std::fs::read_to_string(bench.file("calls")).unwrap();
    let before = calls();
    let found = of_run(&bench.db, "one").unwrap();
    assert_eq!(calls(), before, "a look at this computer asks no service");
    let pull = |found: &crate::evidence::Evidence| {
        let one = (found.about.iter()).find(|one| one.kind == SubjectKind::PullRequest);
        one.cloned().unwrap()
    };
    assert_eq!(
        (pull(&found).version.as_str(), pull(&found).now),
        (A, Now::NotAsked)
    );
    assert!(found.can_ask);
    let comment = (found.about.iter()).find(|one| one.kind == SubjectKind::Comment);
    let sent = &found.outside[0];
    assert_eq!(comment.unwrap().external_id, sent.external_id);
    assert!(sent.url.ends_with("#issuecomment-1"), "{}", sent.url);
    let [decision] = &found.decisions[..] else {
        panic!("{:#?}", found.decisions);
    };
    assert_eq!(decision.kind, DecisionKind::Approved);
    assert_eq!(decision.changed_words.len(), 1);
    let device = decision.device.clone().unwrap();
    assert_eq!(device.browser.as_deref(), Some("Phone"));
    assert_eq!(found.open, []);

    // Only the button asks GitHub, and the answer stays.
    let same = look_online(&bench.db, "one").unwrap();
    assert_eq!(pull(&same).now, Now::Same);
    bench.say("head", B);
    assert_eq!(pull(&of_run(&bench.db, "one").unwrap()).now, Now::Same);
    let changed = pull(&look_online(&bench.db, "one").unwrap());
    assert_eq!(changed.now, Now::Changed);
    assert_eq!(changed.changed.unwrap().revision, B);
    // Without an answer the last one stays, with its time.
    bench.say("down", "");
    let down = look_online(&bench.db, "one").unwrap();
    assert!(!down.ask_problem.is_empty());
    assert_eq!(pull(&down).now, Now::Changed);
    assert_eq!(pull(&down).asked_at, changed.asked_at);
}

fn releases(bench: &mut Bench) {
    let post = bench.workflow.nodes.iter_mut().find(|n| n.id == "post");
    post.unwrap().config = serde_json::from_value(serde_json::json!({
        "githubOp": { "op": "runWorkflow", "workflow": "release.yml", "gitRef": "main",
                      "inputs": { "track": "internal" } },
        "timeoutSecs": 30,
    }))
    .unwrap();
    bench.db.upsert_workflow(&bench.workflow).unwrap();
}

fn jobs(bench: &Bench) -> Vec<serde_json::Value> {
    let text = std::fs::read_to_string(bench.file("jobs")).unwrap_or_else(|_| "[]".into());
    serde_json::from_str(&text).unwrap()
}

/// How often the step started its job on GitHub.
fn starts(bench: &Bench) -> usize {
    let calls = std::fs::read_to_string(bench.file("calls")).unwrap();
    let all = calls.lines();
    all.filter(|line| line.contains(r#""workflow", "run""#))
        .count()
}

#[tokio::test]
async fn a_job_on_github_starts_once_also_when_its_answer_is_lost() {
    let mut bench = Bench::new();
    releases(&mut bench);
    // GitHub starts it, and then nobody hears from it.
    bench.say("withhold", "down");
    bench.start("one").await;
    let (_, exact) = bench.asked("one");
    assert_eq!(exact.actions[0].does, "Start release.yml on GitHub");
    assert_eq!(exact.actions[0].fields[0].value, "internal");
    bench.approve("one").await;
    assert_eq!(
        (bench.status("one"), starts(&bench)),
        (RunStatus::Failed, 1)
    );
    let line = || {
        let all = bench.db.list_outside_actions(&Which::default()).unwrap();
        assert_eq!(all.len(), 1);
        all.into_iter().next().unwrap()
    };
    assert_eq!(line().state, State::Uncertain);

    // Later it is there again. A job of the same person on the same branch may
    // be this one, and nothing proves it. The person sees which one.
    bench.unsay("withhold");
    bench.unsay("down");
    bench.go_on("one", "two").await;
    let doubt = bench.doubt("two").await;
    assert!(doubt.url.contains("actions/runs/900"), "{doubt:?}");
    assert_eq!(starts(&bench), 1);
    let candidate = line();
    assert_eq!(
        (candidate.state, candidate.external_id.as_str()),
        (State::Uncertain, "900")
    );
    bench.db.settle_outside_action(doubt.line, true).unwrap();
    bench.go_on("one", "three").await;
    let why = bench.problem("three", "post");
    assert_eq!(
        (bench.status("three"), starts(&bench)),
        (RunStatus::Succeeded, 1),
        "{why}"
    );
}

/// An older program or server does not say which job it started. Then the one
/// that was not there before is it, unless there are several.
#[tokio::test]
async fn a_job_without_a_name_is_the_only_new_one() {
    for others in [false, true] {
        let mut bench = Bench::new();
        releases(&mut bench);
        bench.say("older", "");
        // One of somebody else, from the same second.
        let at = chrono::Utc::now().to_rfc3339();
        let old = serde_json::json!({"databaseId": 899, "createdAt": at,
            "url": "https://github.com/acme/shop/actions/runs/899"});
        bench.say("jobs", &serde_json::json!([old]).to_string());
        if others {
            bench.say("beside", "");
        }
        bench.start("one").await;
        bench.approve("one").await;
        assert_eq!(starts(&bench), 1);
        let line = bench.db.list_outside_actions(&Which::default()).unwrap();
        assert_eq!(
            line[0].state,
            State::Confirmed,
            "it said that it started it"
        );
        if others {
            let why = bench.problem("one", "post");
            assert!(line[0].external_id.is_empty(), "{line:?}");
            assert_eq!(bench.status("one"), RunStatus::Failed, "{why}");
        } else {
            assert_eq!(line[0].external_id, "901");
            assert_eq!(bench.status("one"), RunStatus::Succeeded);
        }
    }
}

/// A list that is not whole never says that the job is not there.
#[tokio::test]
async fn a_job_that_a_list_leaves_out_is_not_started_again() {
    for name in ["behind ten others", "without a time", "without an id"] {
        let mut bench = Bench::new();
        releases(&mut bench);
        bench.say("withhold", "down");
        bench.start("one").await;
        bench.approve("one").await;
        assert_eq!(starts(&bench), 1, "{name}");
        bench.unsay("withhold");
        bench.unsay("down");
        let mut all = jobs(&bench);
        match name {
            "without a time" => all[0]["createdAt"] = serde_json::Value::Null,
            "without an id" => all[0]["databaseId"] = serde_json::Value::Null,
            _ => {
                // Other runs of the workflow started these since.
                let conn = bench.db.connection().unwrap();
                for id in 901..=912 {
                    let mut one = all[0].clone();
                    one["databaseId"] = id.into();
                    all.push(one);
                    conn.execute(
                        "INSERT INTO outside_actions (run_id, node_id, visit, kind, target, digest,
                           state, external_id, created_at, updated_at)
                         SELECT run_id, 'other', visit, kind, target, digest, 'confirmed', ?1,
                           created_at, updated_at FROM outside_actions WHERE node_id = 'post'",
                        [id.to_string()],
                    )
                    .unwrap();
                }
            }
        }
        bench.say("jobs", &serde_json::json!(all).to_string());
        bench.go_on("one", "two").await;
        bench.doubt("two").await;
        assert_eq!(starts(&bench), 1, "{name}");
    }
}

/// What comes out of the only example, without asking anybody.
async fn tried(engine: &Engine, now: &Workflow) -> crate::examples::Case {
    tried_with(engine, now, crate::examples::Allowed::default()).await
}

async fn tried_with(
    engine: &Engine,
    now: &Workflow,
    allowed: crate::examples::Allowed,
) -> crate::examples::Case {
    let trial = engine.new_trial(None, now, &[], allowed, None).unwrap();
    let trial = engine.run_trial(&trial).await.unwrap();
    trial.cases.into_iter().next().unwrap()
}

/// A confirmation of then says nothing about another branch or another project.
#[tokio::test]
async fn a_test_on_past_work_tells_another_branch_and_another_project() {
    let mut bench = Bench::new();
    let job = |git_ref: &str| {
        serde_json::from_value(serde_json::json!({
            "githubOp": { "op": "runWorkflow", "workflow": "deploy.yml", "ref": git_ref,
                          "inputs": { "track": "internal" } },
            "timeoutSecs": 30,
        }))
        .unwrap()
    };
    let own = ["start", "post", "end"];
    let edge = |id: &str, source: &str, target: &str| {
        let edge = serde_json::json!({ "id": id, "source": source, "target": target });
        serde_json::from_value::<crate::workflow::Edge>(edge).unwrap()
    };
    let workflow = &mut bench.workflow;
    workflow
        .nodes
        .retain(|node| own.contains(&node.id.as_str()));
    workflow.edges = vec![edge("1", "start", "post"), edge("2", "post", "end")];
    workflow.nodes[1].config = job("staging");
    bench.db.upsert_workflow(&bench.workflow).unwrap();
    bench.start("one").await;
    let problem = bench.problem("one", "post");
    assert_eq!(bench.status("one"), RunStatus::Succeeded, "{problem}");
    let engine = bench.engine();
    engine.keep_example("one").unwrap();
    let calls = || std::fs::read_to_string(bench.file("calls")).unwrap();
    let before = calls();
    use crate::examples::Verdict;
    let same = tried(&engine, &bench.workflow).await;
    assert_eq!(same.verdict, Some(Verdict::Same), "{same:#?}");

    let mut now = bench.workflow.clone();
    now.nodes[1].config = job("production");
    let other = tried(&engine, &now).await;
    assert_eq!(other.verdict, Some(Verdict::Different), "{other:#?}");
    let told = |case: &crate::examples::Case, text: &str| {
        let sides = (case.changes.iter()).filter_map(|one| one.now.as_deref());
        sides.into_iter().any(|now| now.contains(text))
    };
    assert!(told(&other, "on production"), "{other:#?}");
    // The place of the job of then is no answer for this one.
    let then = &same.now.as_ref().unwrap().text;
    assert!(then.contains("/actions/runs/900"), "{then}");
    assert!(!other
        .now
        .as_ref()
        .unwrap()
        .text
        .contains("/actions/runs/900"));

    // The same words in the folder of another project.
    let bank = bench.file("bank");
    std::fs::create_dir(&bank).unwrap();
    let git = |args: &[&str]| crate::git::git(bank.to_str().unwrap(), args, 10).unwrap();
    git(&["init", "-q", "-b", "main"]);
    git(&["remote", "add", "origin", "git@github.com:acme/bank.git"]);
    let mut now = bench.workflow.clone();
    now.defaults.as_mut().unwrap().repo_dir = Some(bank.to_string_lossy().into_owned());
    let other = tried(&engine, &now).await;
    assert_eq!(other.verdict, Some(Verdict::Different), "{other:#?}");
    // Nobody allowed the test to look into it, so it names the folder only.
    let folder = crate::paths::with_slashes(&bank);
    assert!(told(&other, &folder), "{other:#?}");
    assert!(!told(&other, "acme/bank"), "{other:#?}");
    let read = crate::examples::Allowed {
        read: true,
        ..Default::default()
    };
    let other = tried_with(&engine, &now, read).await;
    assert_eq!(other.verdict, Some(Verdict::Different), "{other:#?}");
    assert!(told(&other, "acme/bank"), "{other:#?}");
    assert_eq!(calls(), before);
}
