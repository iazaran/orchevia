//! Whole runs of the steps at the end of a change: push the branch, ask for a
//! review, wait for it, and answer its conversations. The server is a folder,
//! and these tests play GitHub themselves.

use crate::actions::{Kind, State};
use crate::db::RunStatus;
use crate::exact::Edit;
use crate::plain_steps_tests::{flow, step, Bench};
use crate::sending_tests::{approve, asked, gate, go_on, lines};
use crate::workflow::Workflow;
use serde_json::{json, Value};
use std::os::unix::fs::PermissionsExt;
use std::path::PathBuf;
use std::sync::{MutexGuard, PoisonError};

/// GitHub with one pull request. What it knows is in `state`. `withhold` names
/// an action whose answer gets lost, and each part of `then` is news that
/// arrives before the next look at the pull request.
const GITHUB: &str = r#"#!/usr/bin/env python3
import datetime, json, os, sys
here = os.path.dirname(os.path.abspath(__file__))
def path(name): return os.path.join(here, name)
args = sys.argv[1:]
with open(path("calls"), "a") as log: log.write(json.dumps(args) + "\n")
state = json.load(open(path("state")))
def save():
    with open(path("state"), "w") as out: json.dump(state, out)
def say(value): print(value if isinstance(value, str) else json.dumps(value))
def fail(text): sys.stderr.write(text + "\n"); sys.exit(1)
def lost(what):
    if state.get("withhold") == what:
        state["withhold"] = ""; save(); fail("Post: i/o timeout")
fields = [args[i + 1].split("=", 1) for i, one in enumerate(args) if one in ("-f", "-F")]
given = dict(fields)
query = given.get("query", "")
url = f"https://github.com/acme/shop/pull/{state['number']}"
def pull():
    return {"number": state["number"], "title": "Free shipping", "state": state["state"],
        "author": {"login": state["author"]}, "headRefName": "fix", "baseRefName": "main",
        "headRefOid": state["head"], "url": url, "isDraft": False,
        "headRepositoryOwner": {"login": state.get("from", "acme")},
        "reviewRequests": [], "labels": []}
if args[:2] == ["auth", "status"]:
    say(f"Logged in to github.com account {state['me']} (keyring)")
elif args[:2] == ["pr", "view"]:
    if state["then"]: state.update(state["then"].pop(0)); save()
    say(pull())
elif args[:2] == ["pr", "list"]:
    if state.get("away"):
        state["away"] -= 1; save(); fail("error connecting to api.github.com")
    say([pull()] if args[args.index("--head") + 1] == "fix" else [])
elif args[:2] == ["repo", "view"]:
    say({"nameWithOwner": "acme/shop", "owner": {"login": "acme"}, "name": "shop"})
elif args[:2] == ["api", "graphql"] and "mutation" in query:
    if "addPullRequestReviewThreadReply" in query:
        for one in state["threads"]:
            if one["id"] == given["id"]:
                answers = one.setdefault("answers", [])
                link = one["link"] + f"-{len(answers) + 1}"
                answers.append({"body": given["body"], "url": link})
                save(); lost("answer"); say({"url": link})
    elif "resolveReviewThread" in query:
        for one in state["threads"]:
            if one["id"] == given["id"]: one["solved"] = True
        save(); lost("solve"); say({"solved": True})
elif args[:2] == ["api", "graphql"]:
    if "reviewThreads" in query:
        size, start = 20, int(given.get("after", "0"))
        end = start + size
        say({"next": str(end) if end < len(state["threads"]) else None})
        for one in state["threads"][start:end]:
            after = "0" if one.get("later") else None
            say({"after": after, **{key: one[key] for key in ("id", "solved", "file", "line", "who", "link", "text")}})
    elif "reviews(" in query:
        for one in state["reviews"]:
            say({"at": "2026-01-01T00:00:00Z", "onlyAnswers": False, **one})
    elif "PullRequestReviewThread{comments(first:100,after:$after)" in query:
        at = int(given["after"])
        for one in state["threads"]:
            if one["id"] == given["id"]:
                say({"next": str(at + 1) if at + 1 < len(one["later"]) else None})
                say({"text": one["later"][at]})
    elif "isResolved" in query:
        for one in state["threads"]:
            if one["id"] == given["id"]: say({"solved": one["solved"]})
    elif "viewerDidAuthor" in query:
        for one in state["threads"]:
            if one["id"] == given["id"]:
                answers = one.get("answers", [])
                if "--paginate" not in args: answers = answers[:100]
                for answer in answers: say(answer)
elif args[0] == "api" and "POST" in args:
    names = [value for name, value in fields if name == "reviewers[]"]
    teams = [value for name, value in fields if name == "team_reviewers[]"]
    if any(one in state["outside"] for one in names):
        fail("gh: Reviews may only be requested from collaborators. (HTTP 422)")
    state["asked"] += names + ["/" + one for one in teams]
    save(); lost("ask"); say(url)
elif args[0] == "api":
    where = next(one for one in args[1:] if "/" in one)
    name = where.split("/")[-1]
    if where.endswith("/requested_reviewers"):
        for one in state["asked"]: say({"name": one})
    elif "/check-runs" in where:
        for one in state["checks"]: say({"html_url": "", **one})
    elif "/statuses" in where: pass
    elif where.startswith("users/"):
        if name not in state["people"]: fail("gh: Not Found (HTTP 404)")
    elif where.startswith("orgs/"):
        if name not in state["teams"]: fail("gh: Not Found (HTTP 404)")
    elif "/collaborators/" in where:
        if name in state["outside"]: fail("gh: Not Found (HTTP 404)")
    else: fail("gh: Not Found (HTTP 404)")
else:
    fail("unexpected: " + " ".join(args))
"#;

/// A project with a server and one pull request, 42, of the branch `fix`.
struct Shop {
    dir: tempfile::TempDir,
    bench: Bench,
    _alone: MutexGuard<'static, ()>,
}

impl Drop for Shop {
    fn drop(&mut self) {
        std::env::remove_var("ORCHEVIA_GH_BIN");
    }
}

impl Shop {
    fn new() -> Self {
        let alone = crate::github::GH_BIN_TEST_LOCK
            .lock()
            .unwrap_or_else(PoisonError::into_inner);
        let dir = tempfile::tempdir().unwrap();
        let script = dir.path().join("gh");
        std::fs::write(&script, GITHUB).unwrap();
        std::fs::set_permissions(&script, std::fs::Permissions::from_mode(0o755)).unwrap();
        std::env::set_var("ORCHEVIA_GH_BIN", &script);
        std::fs::create_dir_all(dir.path().join("acme/shop.git")).unwrap();
        std::fs::create_dir(dir.path().join("work")).unwrap();
        let shop = Self {
            dir,
            bench: Bench::new(),
            _alone: alone,
        };
        let server = shop.path("acme/shop.git");
        crate::git::git(&server, &["init", "-q", "--bare", "-b", "main"], 10).unwrap();
        shop.git(&["init", "-q", "-b", "main"]);
        shop.git(&["config", "user.email", "me@example.com"]);
        shop.git(&["config", "user.name", "Me"]);
        shop.git(&["remote", "add", "origin", &server]);
        shop.commit("first");
        shop.git(&["push", "-q", "origin", "main"]);
        shop.git(&["checkout", "-q", "-b", "fix"]);
        shop.commit("Count from 100");
        let state = json!({
            "me": "robin", "author": "ana", "number": 42, "state": "OPEN", "head": shop.head(),
            "people": ["ana", "bob", "carla", "robin", "coderabbitai"], "outside": [],
            "teams": ["platform"], "asked": [], "reviews": [], "threads": [], "checks": [],
            "then": [],
        });
        std::fs::write(shop.file("state"), state.to_string()).unwrap();
        shop
    }

    fn file(&self, name: &str) -> PathBuf {
        self.dir.path().join(name)
    }

    fn path(&self, name: &str) -> String {
        self.file(name).to_string_lossy().into_owned()
    }

    fn git(&self, args: &[&str]) -> String {
        let out = crate::git::git(&self.path("work"), args, 20).unwrap();
        out.trim().to_string()
    }

    fn commit(&self, words: &str) {
        self.git(&["commit", "-q", "--allow-empty", "-m", words]);
    }

    fn head(&self) -> String {
        self.git(&["rev-parse", "HEAD"])
    }

    /// The commit of a branch on the server.
    fn on_server(&self, branch: &str) -> String {
        let name = format!("refs/heads/{branch}");
        let args = ["for-each-ref", "--format=%(objectname)", &name];
        let found = crate::git::git(&self.path("acme/shop.git"), &args, 10).unwrap();
        found.trim().to_string()
    }

    fn state(&self) -> Value {
        serde_json::from_str(&std::fs::read_to_string(self.file("state")).unwrap()).unwrap()
    }

    fn say(&self, news: Value) {
        let mut state = self.state();
        for (name, value) in news.as_object().unwrap() {
            state[name] = value.clone();
        }
        std::fs::write(self.file("state"), state.to_string()).unwrap();
    }

    /// The calls that change something on GitHub.
    fn changes(&self) -> usize {
        let calls = std::fs::read_to_string(self.file("calls")).unwrap_or_default();
        let changes = |line: &&str| line.contains("mutation(") || line.contains("\"POST\"");
        calls.lines().filter(changes).count()
    }

    /// How often somebody looked for the pull request of a branch.
    fn looks(&self) -> usize {
        let calls = std::fs::read_to_string(self.file("calls")).unwrap_or_default();
        calls.matches("[\"pr\", \"list\"").count()
    }

    fn flow(&self, steps: Vec<Value>) -> Workflow {
        let mut wf = serde_json::to_value(flow("ship", steps)).unwrap();
        wf["defaults"]["repoDir"] = json!(self.file("work"));
        serde_json::from_value(wf).unwrap()
    }

    async fn run(&self, wf: &Workflow, run: &str) -> RunStatus {
        self.bench.run(wf, run, "", json!({})).await
    }

    fn output(&self, run: &str, node: &str) -> String {
        self.bench.row(run, node).stdout
    }

    fn problem(&self, run: &str, node: &str) -> String {
        self.bench.row(run, node).error.unwrap_or_default()
    }
}

fn on_github(id: &str, op: Value) -> Value {
    step(id, "github", json!({"githubOp": op, "timeoutSecs": 20}))
}

fn push() -> Value {
    on_github("push", json!({"op": "pushBranch"}))
}

fn ask(who: &str, again: bool) -> Value {
    let op = json!({"op": "askReview", "number": 0, "reviewers": who, "again": again});
    on_github("ask", op)
}

fn wait(who: &str, go_on: bool, secs: u64) -> Value {
    let op = json!({"op": "waitReview", "number": 0, "reviewer": who, "goOn": go_on});
    step(
        "wait",
        "github",
        json!({"githubOp": op, "timeoutSecs": secs}),
    )
}

fn answer(answers: &str) -> Value {
    let op = json!({
        "op": "answerConversations", "number": 42, "answers": answers, "markSolved": true,
    });
    on_github("answer", op)
}

fn echo(id: &str, text: &str) -> Value {
    step(id, "command", json!({"executable": "echo", "args": [text]}))
}

fn review(who: &str, state: &str, commit: &str) -> Value {
    json!({"who": who, "state": state, "commit": commit})
}

fn thread(number: usize, solved: bool) -> Value {
    json!({
        "id": format!("T{number}"), "solved": solved, "file": "src/cart.ts", "line": number,
        "who": "coderabbitai", "text": format!("Point {number}"),
        "link": format!("https://github.com/acme/shop/pull/42#discussion_r{number}"),
    })
}

// -- Push --------------------------------------------------------------------

#[tokio::test]
async fn a_new_branch_is_pushed_and_belongs_to_the_one_on_the_server() {
    let shop = Shop::new();
    // Git gives a branch that is made from the server's main one that place.
    shop.git(&["config", "branch.fix.remote", "origin"]);
    shop.git(&["config", "branch.fix.merge", "refs/heads/main"]);
    shop.commit("Say it in the cart");
    let wf = shop.flow(vec![push()]);
    assert_eq!(shop.run(&wf, "one").await, RunStatus::Succeeded);
    assert_eq!(shop.on_server("fix"), shop.head());
    assert_eq!(shop.git(&["config", "branch.fix.merge"]), "refs/heads/fix");
    let output = shop.output("one", "push");
    assert!(
        output.contains("2 commits of fix pushed to origin"),
        "{output}"
    );
    let all = lines(&shop.bench);
    assert_eq!((all.len(), all[0].kind), (1, Kind::PullRequest));
    assert_eq!(all[0].state, State::Confirmed);
    assert_eq!(all[0].target, "Branch fix of acme/shop");

    // The same once more has nothing to send, and the run goes on.
    assert_eq!(shop.run(&wf, "two").await, RunStatus::Succeeded);
    let output = shop.output("two", "push");
    assert!(output.contains("Nothing new to push"), "{output}");
    assert_eq!(lines(&shop.bench).len(), 1);
}

#[tokio::test]
async fn a_push_stops_before_it_loses_or_forgets_something() {
    let shop = Shop::new();
    let wf = shop.flow(vec![push()]);
    let stops = |run: &'static str| {
        let (shop, wf) = (&shop, &wf);
        async move {
            assert_eq!(shop.run(wf, run).await, RunStatus::Failed, "{run}");
            shop.problem(run, "push")
        }
    };
    let file = shop.file("work/new.txt");
    std::fs::write(&file, "x").unwrap();
    let problem = stops("files").await;
    assert!(
        problem.contains("not in a commit yet: new.txt"),
        "{problem}"
    );
    std::fs::remove_file(file).unwrap();

    // Somebody else pushed to the branch.
    let own = shop.head();
    shop.commit("Somebody else");
    shop.git(&["push", "-q", "origin", "fix"]);
    let theirs = shop.head();
    shop.git(&["reset", "-q", "--hard", &own]);
    shop.commit("Mine");
    let problem = stops("newer").await;
    assert!(
        problem.contains("commits that this folder does not have"),
        "{problem}"
    );
    assert_eq!(shop.on_server("fix"), theirs);

    shop.git(&["checkout", "-q", "-b", "empty", "main"]);
    let problem = stops("empty").await;
    assert!(problem.contains("no commits of its own"), "{problem}");
    shop.git(&["checkout", "-q", "--detach"]);
    let problem = stops("detached").await;
    assert!(problem.contains("not on a branch"), "{problem}");
    assert!(lines(&shop.bench).is_empty(), "nothing was sent");
}

#[tokio::test]
async fn the_main_branch_is_only_pushed_when_the_step_allows_it() {
    let shop = Shop::new();
    shop.git(&["checkout", "-q", "main"]);
    shop.commit("Straight to main");
    let before = shop.on_server("main");
    let wf = shop.flow(vec![push()]);
    assert_eq!(shop.run(&wf, "one").await, RunStatus::Failed);
    let problem = shop.problem("one", "push");
    assert!(
        problem.contains("the main branch of the project"),
        "{problem}"
    );
    assert_eq!(shop.on_server("main"), before);
    let op = json!({"op": "pushBranch", "allowMain": true});
    let wf = shop.flow(vec![on_github("push", op)]);
    assert_eq!(shop.run(&wf, "two").await, RunStatus::Succeeded);
    assert_eq!(shop.on_server("main"), shop.head());
}

/// Git can push to several addresses at once, and the approval names one place.
#[tokio::test]
async fn a_push_goes_to_the_one_place_that_was_shown() {
    let shop = Shop::new();
    let fork = shop.path("ana/shop.git");
    shop.git(&["clone", "-q", "--bare", &shop.path("acme/shop.git"), &fork]);
    shop.git(&["remote", "add", "own", &fork]);
    shop.git(&["config", "remote.pushDefault", "own"]);
    let wf = shop.flow(vec![gate(), push()]);
    assert_eq!(shop.run(&wf, "one").await, RunStatus::Paused);
    let (_, exact) = asked(&shop.bench, "one");
    assert_eq!(exact.actions[0].target, "Branch fix of ana/shop");
    // Another place than the one of the yes.
    shop.git(&["config", "remote.pushDefault", "origin"]);
    approve(&shop.bench, &wf, "one", Vec::new()).await;
    assert_eq!(shop.on_server("fix"), "");

    shop.git(&["remote", "set-url", "--add", "--push", "origin", &fork]);
    let both = shop.path("acme/shop.git");
    shop.git(&["remote", "set-url", "--add", "--push", "origin", &both]);
    let wf = shop.flow(vec![push()]);
    assert_eq!(shop.run(&wf, "two").await, RunStatus::Failed);
    let problem = shop.problem("two", "push");
    assert!(problem.contains("several addresses at once"), "{problem}");
    assert_eq!(shop.on_server("fix"), "");
}

/// The computer stopped before it knew how something ended.
fn broke_off(bench: &Bench, sql: &str) {
    let conn = bench.db.connection().unwrap();
    conn.execute_batch(sql).unwrap();
}

#[tokio::test]
async fn a_push_whose_answer_was_lost_is_not_nothing_to_push() {
    let shop = Shop::new();
    let wf = shop.flow(vec![
        push(),
        step("later", "command", json!({"executable": "false"})),
    ]);
    assert_eq!(shop.run(&wf, "one").await, RunStatus::Failed);
    broke_off(
        &shop.bench,
        "UPDATE node_results SET status = 'failed', error = 'Interrupted' WHERE node_id = 'push';
         UPDATE outside_actions SET state = 'uncertain';",
    );
    go_on(&shop.bench, "one", "two").await;
    let row = shop.bench.row("two", "push");
    assert_eq!(row.status, "succeeded", "{:?}", row.error);
    assert_eq!(lines(&shop.bench).len(), 1);
    assert_eq!(lines(&shop.bench)[0].state, State::Confirmed);
}

#[tokio::test]
async fn a_server_that_says_no_leaves_no_doubt() {
    let shop = Shop::new();
    let hook = shop.file("acme/shop.git/hooks/pre-receive");
    std::fs::create_dir_all(hook.parent().unwrap()).unwrap();
    std::fs::write(
        &hook,
        "#!/bin/sh\necho 'This branch is protected'\nexit 1\n",
    )
    .unwrap();
    std::fs::set_permissions(&hook, std::fs::Permissions::from_mode(0o755)).unwrap();
    let wf = shop.flow(vec![push()]);
    assert_eq!(shop.run(&wf, "one").await, RunStatus::Failed);
    let problem = shop.problem("one", "push");
    assert!(problem.contains("This branch is protected"), "{problem}");
    assert_eq!(lines(&shop.bench)[0].state, State::Failed);
}

/// The person reads the commits, and a commit after that is news.
#[tokio::test]
async fn an_approval_shows_the_commits_and_is_only_for_those() {
    let shop = Shop::new();
    let wf = shop.flow(vec![gate(), push(), ask("bob", false)]);
    assert_eq!(shop.run(&wf, "one").await, RunStatus::Paused);
    let (_, exact) = asked(&shop.bench, "one");
    assert_eq!(exact.blocked, None);
    let shown = &exact.actions[0];
    assert_eq!(shown.does, "Push the branch fix");
    assert!(shown.content.ends_with("Count from 100"), "{shown:?}");
    assert!(!shown.editable);
    assert_eq!(exact.actions[1].content, "bob");
    shop.commit("One more");
    approve(&shop.bench, &wf, "one", Vec::new()).await;
    assert_eq!(shop.on_server("fix"), "");
    let (_, exact) = asked(&shop.bench, "one");
    let notice = exact.notice.unwrap_or_default();
    assert!(notice.contains("has a new commit"), "{notice}");
}

#[tokio::test]
async fn what_the_run_pushed_itself_is_no_news_for_the_next_step() {
    let shop = Shop::new();
    let mut state = shop.state();
    shop.say(json!({"head": shop.git(&["rev-parse", "main"])}));
    let wf = shop.flow(vec![gate(), push(), ask("bob", false)]);
    assert_eq!(shop.run(&wf, "one").await, RunStatus::Paused);
    // The pull request shows the commit as soon as the server has it.
    state["head"] = json!(shop.head());
    std::fs::write(shop.file("after"), state.to_string()).unwrap();
    let hook = shop.file("acme/shop.git/hooks/post-receive");
    std::fs::create_dir_all(hook.parent().unwrap()).unwrap();
    let copy = format!(
        "#!/bin/sh\ncp '{}' '{}'\n",
        shop.path("after"),
        shop.path("state")
    );
    std::fs::write(&hook, copy).unwrap();
    std::fs::set_permissions(&hook, std::fs::Permissions::from_mode(0o755)).unwrap();
    approve(&shop.bench, &wf, "one", Vec::new()).await;
    let problem = shop.problem("one", "ask");
    assert_eq!(shop.state()["asked"], json!(["bob"]), "{problem}");
}

// -- Ask for a review --------------------------------------------------------

#[tokio::test]
async fn only_those_who_can_still_say_something_new_are_asked() {
    let shop = Shop::new();
    let head = shop.head();
    shop.say(json!({"asked": ["/platform"], "reviews": [
        review("bob", "APPROVED", &head),
        review("carla", "CHANGES_REQUESTED", "0ld"),
        {"who": "robin", "state": "COMMENTED", "commit": "0ld", "onlyAnswers": true},
    ]}));
    let who = "ana, @bob, carla, robin, acme/platform";
    let wf = shop.flow(vec![ask(who, false)]);
    assert_eq!(shop.run(&wf, "one").await, RunStatus::Succeeded);
    assert_eq!(shop.state()["asked"], json!(["/platform", "robin"]));
    let output = shop.output("one", "ask");
    for line in [
        "Asked for a review: robin.",
        "Not asked: ana. This person opened the pull request.",
        "Not asked: bob. The newest commit is approved already.",
        "Not asked: carla. There is a review of an older commit already.",
        "Not asked: acme/platform. The request from before is still open.",
    ] {
        assert!(output.contains(line), "{line} is missing in {output}");
    }
    // Those who looked at an older commit, when the person wants that.
    let wf = shop.flow(vec![ask(who, true)]);
    assert_eq!(shop.run(&wf, "two").await, RunStatus::Succeeded);
    assert_eq!(
        shop.state()["asked"],
        json!(["/platform", "robin", "carla"])
    );
    // Now everybody is asked, and that is fine.
    assert_eq!(shop.run(&wf, "three").await, RunStatus::Succeeded);
    let output = shop.output("three", "ask");
    assert!(output.contains("Nobody was asked now."), "{output}");
    assert_eq!(shop.changes(), 2);
}

#[tokio::test]
async fn a_name_that_does_not_exist_stops_before_anybody_is_asked() {
    let shop = Shop::new();
    for (who, why) in [
        ("bob, karla", "nobody with the name “karla”"),
        ("bob, acme/desing", "no team “acme/desing”"),
        ("other/platform", "does not belong to acme"),
    ] {
        let wf = shop.flow(vec![ask(who, false)]);
        assert_eq!(shop.run(&wf, who).await, RunStatus::Failed);
        let problem = shop.problem(who, "ask");
        assert!(problem.contains(why), "{problem}");
    }
    assert_eq!(shop.changes(), 0);
    assert!(lines(&shop.bench).is_empty());
    // Known, but without access to the project.
    shop.say(json!({"outside": ["carla"]}));
    let wf = shop.flow(vec![ask("bob, carla", false)]);
    assert_eq!(shop.run(&wf, "outside").await, RunStatus::Failed);
    let problem = shop.problem("outside", "ask");
    assert!(problem.contains("carla may not review here"), "{problem}");
    assert_eq!(lines(&shop.bench)[0].state, State::Failed);
}

#[tokio::test]
async fn people_are_not_asked_twice_after_a_lost_answer() {
    let shop = Shop::new();
    shop.say(json!({"withhold": "ask"}));
    let wf = shop.flow(vec![ask("bob, carla", false)]);
    assert_eq!(shop.run(&wf, "one").await, RunStatus::Succeeded);
    assert_eq!(shop.state()["asked"], json!(["bob", "carla"]));
    assert_eq!(shop.changes(), 1);
    assert_eq!(lines(&shop.bench)[0].state, State::Confirmed);
}

#[tokio::test]
async fn the_person_can_change_who_is_asked() {
    let shop = Shop::new();
    let wf = shop.flow(vec![gate(), ask("bob", false)]);
    assert_eq!(shop.run(&wf, "one").await, RunStatus::Paused);
    let edit = Edit {
        node_id: "ask".into(),
        content: Some("carla".into()),
        ..Edit::default()
    };
    approve(&shop.bench, &wf, "one", vec![edit]).await;
    let problem = shop.problem("one", "ask");
    assert_eq!(shop.state()["asked"], json!(["carla"]), "{problem}");
}

#[tokio::test]
async fn the_pull_request_of_a_stranger_is_never_the_own_one() {
    let shop = Shop::new();
    shop.say(json!({"from": "stranger", "head": "0ther"}));
    let mut own = ask("bob", false);
    own["config"]["githubOp"]["number"] = json!(0);
    let wf = shop.flow(vec![own]);
    assert_eq!(shop.run(&wf, "one").await, RunStatus::Failed);
    let problem = shop.problem("one", "ask");
    assert!(
        problem.contains("no open pull request of the branch fix"),
        "{problem}"
    );
    // GitHub can be a moment behind with the commit of the own one.
    shop.say(json!({"from": "Acme"}));
    assert_eq!(shop.run(&wf, "two").await, RunStatus::Succeeded);
    // A fork with exactly these commits, from which the folder came.
    shop.say(json!({"from": "stranger", "head": shop.head(), "asked": []}));
    assert_eq!(shop.run(&wf, "three").await, RunStatus::Succeeded);
}

#[tokio::test]
async fn nobody_is_asked_again_about_the_commit_that_they_reviewed() {
    let shop = Shop::new();
    let head = shop.head();
    shop.say(json!({"reviews": [
        review("bob", "COMMENTED", &head),
        review("carla", "CHANGES_REQUESTED", &head),
    ]}));
    let wf = shop.flow(vec![ask("bob, carla", true)]);
    assert_eq!(shop.run(&wf, "one").await, RunStatus::Succeeded);
    let output = shop.output("one", "ask");
    let why = "Not asked: carla. There is a review of the newest commit already.";
    assert!(output.contains(why), "{output}");
    assert_eq!(shop.changes(), 0);
}

// -- Wait for a review -------------------------------------------------------

fn values(shop: &Shop, run: &str) -> (String, u64, Value) {
    let row = shop.bench.row(run, "wait");
    let about: Value = serde_json::from_str(&row.structured_json).unwrap();
    let review = &about["review"];
    let decision = review["decision"].as_str().unwrap_or("").to_string();
    let open = review["open"].as_u64().unwrap_or(99);
    (decision, open, review["conversations"].clone())
}

#[tokio::test]
async fn a_review_of_the_newest_commit_ends_the_wait_and_gives_every_open_conversation() {
    let shop = Shop::new();
    let head = shop.head();
    let threads: Vec<Value> = (1..=45).map(|n| thread(n, n % 9 == 0)).collect();
    let old = review("coderabbitai", "APPROVED", "0ld");
    shop.say(json!({
        "threads": threads,
        "reviews": [old],
        "checks": [{"name": "CodeRabbit", "status": "in_progress", "conclusion": null, "app": "coderabbitai"}],
        "then": [
            {},
            // A review while the bot is still at work is not all of it.
            {"reviews": [old, review("coderabbitai", "COMMENTED", &head)]},
            {"checks": [{"name": "CodeRabbit", "status": "completed", "conclusion": "success", "app": "coderabbitai"}],
             "reviews": [old, review("coderabbitai", "CHANGES_REQUESTED", &head)]},
        ],
    }));
    let wf = shop.flow(vec![
        wait("coderabbitai[bot]", false, 20),
        echo("many", "{{node.wait.decision}} {{node.wait.open}}"),
        echo("all", "{{node.wait.conversations}}"),
    ]);
    let status = shop.run(&wf, "one").await;
    assert_eq!(
        status,
        RunStatus::Succeeded,
        "{}",
        shop.problem("one", "wait")
    );
    assert_eq!(shop.output("one", "many").trim(), "changesAsked 40");
    let (_, _, all) = values(&shop, "one");
    assert_eq!(all.as_array().unwrap().len(), 40);
    assert_eq!(
        all[0],
        json!({
            "id": "T1", "file": "src/cart.ts", "line": 1, "who": "coderabbitai",
            "text": "Point 1", "link": "https://github.com/acme/shop/pull/42#discussion_r1",
        })
    );
    // That is what "for each" makes of it.
    let items = crate::nested::list_items(&shop.output("one", "all")).unwrap();
    assert_eq!(items.len(), 40);
    assert!(items[39].contains("Point 44"), "{}", items[39]);
    assert_eq!(shop.changes(), 0);
}

/// The last word of a long conversation can be the one that counts.
#[tokio::test]
async fn a_long_conversation_has_its_later_answers_too() {
    let shop = Shop::new();
    let mut long = thread(1, false);
    long["later"] = json!(["bob: Is this still so?", "ana: Leave it as it is."]);
    // One that has no room for more is not read further, and neither is a solved one.
    let mut full = thread(2, false);
    full["text"] = json!("x".repeat(4000));
    let mut solved = thread(3, true);
    for one in [&mut full, &mut solved] {
        one["later"] = json!(["bob: too late"]);
    }
    let reviews = [review("bob", "CHANGES_REQUESTED", &shop.head())];
    shop.say(json!({"threads": [long, full, solved], "reviews": reviews}));
    let wf = shop.flow(vec![wait("bob", false, 20)]);
    let status = shop.run(&wf, "one").await;
    assert_eq!(
        status,
        RunStatus::Succeeded,
        "{}",
        shop.problem("one", "wait")
    );
    let (_, open, all) = values(&shop, "one");
    assert_eq!(open, 2);
    assert_eq!(
        all[0]["text"],
        "Point 1\n\nbob: Is this still so?\n\nana: Leave it as it is."
    );
    assert!(!all[1]["text"].as_str().unwrap().contains("too late"));
    let calls = std::fs::read_to_string(shop.file("calls")).unwrap();
    assert_eq!(
        calls
            .matches("after:$after){pageInfo{hasNextPage endCursor} nodes{author{login} body}")
            .count(),
        2
    );
}

#[tokio::test]
async fn a_bot_that_is_done_and_wrote_nothing_found_nothing() {
    let check = |conclusion: &str, says: &str| {
        json!([{"name": "CodeRabbit", "status": "completed", "conclusion": conclusion,
                "app": "coderabbitai", "says": says}])
    };
    let shop = Shop::new();
    shop.say(json!({"checks": check("success", "Finished")}));
    let wf = shop.flow(vec![wait("coderabbitai", false, 20)]);
    assert_eq!(shop.run(&wf, "fine").await, RunStatus::Succeeded);
    assert_eq!(values(&shop, "fine").0, "none");
    let output = shop.output("fine", "wait");
    assert!(output.contains("success, Finished"), "{output}");

    // It gave up, so nobody has to wait for it, and nobody may think it is fine.
    shop.say(json!({"checks": check("neutral", "Too many reviews today")}));
    assert_eq!(shop.run(&wf, "tired").await, RunStatus::Failed);
    let problem = shop.problem("tired", "wait");
    assert!(problem.contains("Too many reviews today"), "{problem}");
    let wf = shop.flow(vec![wait("coderabbitai", true, 20)]);
    assert_eq!(shop.run(&wf, "goes on").await, RunStatus::Succeeded);
    assert_eq!(values(&shop, "goes on").0, "notYet");

    // Some bots are a job of GitHub Actions with their name.
    shop.say(json!({"checks": [
        {"name": "tests", "status": "in_progress", "conclusion": null, "app": "github-actions"},
        {"name": "coderabbitai", "status": "completed", "conclusion": "success", "app": "github-actions"},
    ]}));
    assert_eq!(shop.run(&wf, "job").await, RunStatus::Succeeded);
    assert_eq!(values(&shop, "job").0, "none");
}

/// One look at a check is no proof, and neither are two at different commits.
#[tokio::test]
async fn a_result_counts_for_one_and_the_same_commit() {
    let check = |conclusion: &str| {
        json!([{"name": "CodeRabbit", "status": "completed", "conclusion": conclusion,
                "app": "coderabbitai"}])
    };
    let shop = Shop::new();
    let head = shop.head();
    shop.say(json!({"checks": check("skipped"), "then": [
        {},
        {"checks": check("success")},
        {"reviews": [review("coderabbitai", "CHANGES_REQUESTED", &head)]},
    ]}));
    let wf = shop.flow(vec![wait("coderabbitai", false, 20)]);
    assert_eq!(shop.run(&wf, "checks").await, RunStatus::Succeeded);
    assert_eq!(values(&shop, "checks").0, "changesAsked");

    // A commit comes while the reviews of the one before it are read.
    shop.commit("Another one");
    let newer = shop.head();
    shop.git(&["push", "-q", "origin", "fix"]);
    shop.git(&["reset", "-q", "--hard", &head]);
    shop.say(
        json!({"checks": [], "head": head, "reviews": [review("bob", "APPROVED", &head)],
        "then": [{}, {"head": newer}, {}, {"reviews": [review("bob", "COMMENTED", &newer)]}]}),
    );
    let wf = shop.flow(vec![wait("bob", false, 20)]);
    let status = shop.run(&wf, "moved").await;
    let problem = shop.problem("moved", "wait");
    assert_eq!(status, RunStatus::Succeeded, "{problem}");
    assert_eq!(values(&shop, "moved").0, "commented");
}

#[tokio::test]
async fn the_end_of_the_time_is_a_failure_or_a_result_as_the_person_chose() {
    let shop = Shop::new();
    shop.say(json!({
        "reviews": [
            review("bob", "APPROVED", "0ld"),
            {"who": "bob", "state": "COMMENTED", "commit": shop.head(), "onlyAnswers": true},
            review("ana", "COMMENTED", &shop.head()),
        ],
        "threads": [thread(1, false)],
    }));
    let wf = shop.flow(vec![wait("", false, 1)]);
    assert_eq!(shop.run(&wf, "stops").await, RunStatus::Failed);
    let problem = shop.problem("stops", "wait");
    assert!(
        problem.contains("The time for the review is over"),
        "{problem}"
    );
    assert_eq!(values(&shop, "stops").1, 1);

    let in_time = json!({"logic": "and", "clauses": [
        {"left": "node.wait.decision", "op": "notEquals", "right": "notYet"}]});
    let mut wf = serde_json::to_value(shop.flow(vec![
        wait("bob", true, 1),
        step("in time", "condition", json!({"condition": in_time})),
        echo("go", "on"),
    ]))
    .unwrap();
    // The condition leads to the end when there is no review.
    wf["edges"][2]["label"] = json!("true");
    let edges = wf["edges"].as_array_mut().unwrap();
    edges.push(json!({"id": "no", "source": "in time", "target": "end", "label": "false"}));
    let wf: Workflow = serde_json::from_value(wf).unwrap();
    let status = shop.run(&wf, "goes on").await;
    assert_eq!(
        status,
        RunStatus::Succeeded,
        "{}",
        shop.problem("goes on", "wait")
    );
    let rows = shop.bench.db.list_node_results("goes on").unwrap();
    let went = |row: &crate::db::StoredNodeResult| row.node_id == "go" && row.status == "succeeded";
    assert!(!rows.iter().any(went));
    assert_eq!(values(&shop, "goes on").0, "notYet");
}

#[tokio::test]
async fn a_wait_that_leads_to_nothing_ends_at_once() {
    let shop = Shop::new();
    for (who, news, why) in [
        ("karla", json!({}), "nobody with the name “karla”"),
        ("ana", json!({}), "nobody can review their own"),
        ("bob", json!({"state": "MERGED"}), "is merged"),
    ] {
        shop.say(news);
        let wf = shop.flow(vec![wait(who, true, 20)]);
        assert_eq!(shop.run(&wf, who).await, RunStatus::Failed);
        let problem = shop.problem(who, "wait");
        assert!(problem.contains(why), "{problem}");
    }
}

/// The network is away while the step looks for the pull request.
#[tokio::test]
async fn a_wait_finds_its_pull_request_after_a_break_of_the_network() {
    let shop = Shop::new();
    let reviews = json!([review("bob", "APPROVED", &shop.head())]);
    shop.say(json!({"reviews": reviews, "away": 3}));
    let wf = shop.flow(vec![wait("bob", false, 20)]);
    let status = shop.run(&wf, "back").await;
    assert_eq!(
        status,
        RunStatus::Succeeded,
        "{}",
        shop.problem("back", "wait")
    );
    assert_eq!(values(&shop, "back").0, "approved");
    // It does not come back.
    shop.say(json!({"away": 1000}));
    assert_eq!(shop.run(&wf, "gone").await, RunStatus::Failed);
    assert!(shop.problem("gone", "wait").contains("error connecting"));
    // That there is none is an answer.
    shop.git(&["checkout", "-q", "-b", "other"]);
    shop.say(json!({"away": 0}));
    let before = shop.looks();
    assert_eq!(shop.run(&wf, "none").await, RunStatus::Failed);
    assert!(shop.problem("none", "wait").contains("no open pull"));
    assert_eq!(shop.looks(), before + 1);
}

// -- Answer conversations ----------------------------------------------------

#[tokio::test]
async fn each_conversation_gets_its_answer_once_also_after_a_lost_one() {
    let shop = Shop::new();
    shop.say(json!({
        "threads": [thread(1, false), thread(2, false), thread(3, true), thread(4, false)],
        "withhold": "answer",
    }));
    let answers = json!([
        {"id": "T1", "answer": "Fixed.", "solved": true},
        {"id": "T2", "answer": "This is on purpose.", "solved": false},
        {"id": "T3", "answer": "Fixed.", "solved": true},
        {"id": "T4"},
    ]);
    let wf = shop.flow(vec![answer(&answers.to_string())]);
    let status = shop.run(&wf, "one").await;
    assert_eq!(
        status,
        RunStatus::Succeeded,
        "{}",
        shop.problem("one", "answer")
    );
    let threads = shop.state()["threads"].clone();
    let written = |at: usize| threads[at]["answers"].as_array().map_or(0, Vec::len);
    assert_eq!(
        [written(0), written(1), written(2), written(3)],
        [1, 1, 0, 0]
    );
    assert_eq!(threads[0]["solved"], true);
    assert_eq!(threads[1]["solved"], false);
    let output = shop.output("one", "answer");
    for line in [
        "2 answered, 1 marked as solved",
        "src/cart.ts, line 3: solved already",
        "src/cart.ts, line 4: no answer was given",
    ] {
        assert!(output.contains(line), "{line} is missing in {output}");
    }
    let all = lines(&shop.bench);
    assert_eq!(all.len(), 3);
    assert!(
        all.iter().all(|one| one.state == State::Confirmed),
        "{all:?}"
    );

    // Another run with the same answers finds them there.
    let before = shop.changes();
    shop.run(&wf, "two").await;
    assert_eq!(shop.changes(), before);
    let output = shop.output("two", "answer");
    for line in [
        "0 answered, 0 marked as solved",
        "src/cart.ts, line 2: this answer was there already.",
    ] {
        assert!(output.contains(line), "{line} is missing in {output}");
    }
}

#[tokio::test]
async fn an_answer_is_found_however_long_the_conversation_is() {
    let shop = Shop::new();
    let mut long = thread(1, false);
    let said = |words: String| json!({"body": words, "url": "https://github.com/acme/shop"});
    let mut said: Vec<Value> = (0..120).map(|at| said(format!("Answer {at}."))).collect();
    for at in [0, 110] {
        said[at]["body"] = json!(format!("Fixed in {at}."));
    }
    long["answers"] = json!(said);
    shop.say(json!({"threads": [long]}));
    for (run, at) in [("one", 0), ("two", 110)] {
        let answers = json!([{"id": "T1", "answer": format!("Fixed in {at}."), "solved": false}]);
        let wf = shop.flow(vec![answer(&answers.to_string())]);
        assert_eq!(shop.run(&wf, run).await, RunStatus::Succeeded);
    }
    assert_eq!(shop.changes(), 0);

    // An answer that is there does not count, but the mark is new.
    let answers = json!([{"id": "T1", "answer": "Fixed in 0.", "solved": true}]);
    let wf = shop.flow(vec![answer(&answers.to_string())]);
    assert_eq!(shop.run(&wf, "three").await, RunStatus::Succeeded);
    let output = shop.output("three", "answer");
    for line in [
        "0 answered, 1 marked as solved",
        "this answer was there already, now it is marked as solved.",
    ] {
        assert!(output.contains(line), "{line} is missing in {output}");
    }
}

#[tokio::test]
async fn a_run_that_goes_on_writes_only_what_is_missing() {
    let shop = Shop::new();
    shop.say(json!({"threads": [thread(1, false), thread(2, false)]}));
    let answers =
        json!([{"id": "T1", "answer": "Fixed.", "solved": true}, {"id": "T2", "answer": "Fixed."}]);
    let wf = shop.flow(vec![
        answer(&answers.to_string()),
        step("later", "command", json!({"executable": "false"})),
    ]);
    assert_eq!(shop.run(&wf, "one").await, RunStatus::Failed);
    let before = shop.changes();
    assert_eq!(before, 3);
    // The computer stopped before it knew about the last answer and the mark.
    broke_off(
        &shop.bench,
        "UPDATE node_results SET status = 'failed', error = 'Interrupted' WHERE node_id = 'answer';
         UPDATE outside_actions SET state = 'uncertain' WHERE part <> 'T1';",
    );
    go_on(&shop.bench, "one", "two").await;
    let row = shop.bench.row("two", "answer");
    assert_eq!(row.status, "succeeded", "{:?}", row.error);
    assert_eq!(shop.changes(), before);
    let all = lines(&shop.bench);
    assert!(
        all.iter().all(|one| one.state == State::Confirmed),
        "{all:?}"
    );
}

#[tokio::test]
async fn an_answer_to_something_else_stops_before_the_first_one() {
    let shop = Shop::new();
    shop.say(json!({"threads": [thread(1, false)]}));
    let answers = json!([{"id": "T1", "answer": "Fixed."}, {"id": "T9", "answer": "Fixed."}]);
    let wf = shop.flow(vec![answer(&answers.to_string())]);
    assert_eq!(shop.run(&wf, "one").await, RunStatus::Failed);
    let problem = shop.problem("one", "answer");
    assert!(
        problem.contains("no conversation with the id T9"),
        "{problem}"
    );

    // GitHub would keep the answer back together with the review of the person.
    shop.say(json!({"reviews": [review("robin", "PENDING", &shop.head())]}));
    let answers = json!([{"id": "T1", "answer": "Fixed."}]);
    let wf = shop.flow(vec![answer(&answers.to_string())]);
    assert_eq!(shop.run(&wf, "two").await, RunStatus::Failed);
    let problem = shop.problem("two", "answer");
    assert!(problem.contains("did not send it yet"), "{problem}");
    assert_eq!(shop.changes(), 0);
}

#[tokio::test]
async fn an_approval_shows_each_answer_with_its_place_and_keeps_the_changed_words() {
    let shop = Shop::new();
    shop.say(json!({"threads": [thread(1, false), thread(2, false)]}));
    let answers = json!([
        {"id": "T1", "answer": "Fixed.", "solved": true},
        {"id": "T2"},
        {"id": "T2b", "answer": "x"},
    ]);
    let mut list = answers.as_array().unwrap().clone();
    list.pop();
    let wf = shop.flow(vec![gate(), answer(&json!(list).to_string())]);
    assert_eq!(shop.run(&wf, "one").await, RunStatus::Paused);
    let (_, exact) = asked(&shop.bench, "one");
    let shown = &exact.actions[0];
    assert_eq!(shown.fields.len(), 1);
    let name = "src/cart.ts, line 1 (coderabbitai), then marked as solved";
    assert_eq!(shown.fields[0].name, name);
    let edit = Edit {
        node_id: "answer".into(),
        fields: Some(vec![crate::exact::FieldEdit {
            name: name.into(),
            value: "Fixed, thank you.".into(),
            at: Some(0),
        }]),
        ..Edit::default()
    };
    approve(&shop.bench, &wf, "one", vec![edit]).await;
    let thread = &shop.state()["threads"][0];
    let problem = shop.problem("one", "answer");
    assert_eq!(
        thread["answers"][0]["body"], "Fixed, thank you.",
        "{problem}"
    );
    assert_eq!(thread["solved"], true);
}

// -- All of them -------------------------------------------------------------

#[tokio::test]
async fn a_rehearsal_changes_nothing_and_does_not_wait() {
    let shop = Shop::new();
    shop.say(json!({"threads": [thread(1, false)]}));
    let answers = json!([{"id": "T1", "answer": "Fixed.", "solved": true}]);
    let wf = shop.flow(vec![
        push(),
        ask("bob", false),
        wait("bob", false, 600),
        answer(&answers.to_string()),
    ]);
    let options = json!({"rehearsal": true});
    let status = shop.bench.run(&wf, "one", "", options).await;
    assert_eq!(
        status,
        RunStatus::Succeeded,
        "{}",
        shop.problem("one", "wait")
    );
    assert_eq!(values(&shop, "one").0, "notYet");
    assert_eq!((shop.changes(), shop.on_server("fix")), (0, String::new()));
    assert!(lines(&shop.bench).is_empty());
    for (node, words) in [
        ("push", "Push the current branch"),
        ("ask", "bob"),
        ("answer", "Fixed."),
    ] {
        let row = shop.bench.row("one", node);
        let all = format!("{}{}", row.stdout, row.structured_json);
        assert!(all.contains(words), "{node}: {all}");
    }
}

#[tokio::test]
async fn the_steps_work_one_after_another() {
    let shop = Shop::new();
    shop.say(json!({
        "threads": [thread(1, false)],
        "reviews": [review("bob", "COMMENTED", &shop.head())],
    }));
    let answers = r#"[{"id": "T1", "answer": "{{node.wait.decision}}", "solved": true}]"#;
    let wf = shop.flow(vec![
        push(),
        ask("carla", false),
        wait("bob", false, 20),
        answer(answers),
    ]);
    let status = shop.run(&wf, "one").await;
    assert_eq!(
        status,
        RunStatus::Succeeded,
        "{}",
        shop.problem("one", "answer")
    );
    let state = shop.state();
    assert_eq!(state["threads"][0]["answers"][0]["body"], "commented");
    assert_eq!(state["asked"], json!(["carla"]));
}
