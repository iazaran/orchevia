//! Real runs, and what their evidence says. The AIs are small programs that
//! print an answer, the shop and its orders are invented, and nothing leaves
//! this computer.

use super::*;
use crate::plain_steps_tests::{step, Bench};
use crate::process::test_support::PermissionsExt;
use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use std::sync::Arc;

const WORKS: &str = "The change works. I read the code and the ticket.";
/// The second reviewer sees the boundary.
const FLAGS: &str = "The ticket says free shipping on orders of 100 or more.

```finding
severity: P1
title: Orders of exactly 100 pay for shipping
file: shipping.py
line_start: 2
explanation: The code has `total > 100`, so 100 is left out.
```

Proposed test: an order of exactly 100 ships for free.";

/// A shop in a repository, with AIs and a test program that do as told.
struct Shop {
    bench: Bench,
    dir: tempfile::TempDir,
}

fn at_step(id: &str, kind: &str, label: &str, config: Value) -> Value {
    let mut node = step(id, kind, config);
    node["label"] = label.into();
    node["position"] = json!({"x": 0, "y": 0});
    node
}

/// Lines between steps: "a>b" or "a>b:label".
fn wired(nodes: Vec<Value>, lines: &[&str]) -> Workflow {
    let mut all = vec![at_step("start", "start", "Start", json!({}))];
    all.extend(nodes);
    all.push(at_step("end", "end", "End", json!({})));
    let edges: Vec<Value> = (lines.iter().enumerate())
        .map(|(index, line)| {
            let (way, label) = line.split_once(':').unwrap_or((line, ""));
            let (from, to) = way.split_once('>').unwrap();
            let mut edge = json!({"id": format!("e{index}"), "source": from, "target": to});
            if !label.is_empty() {
                edge["label"] = label.into();
            }
            edge
        })
        .collect();
    serde_json::from_value(json!({
        "schemaVersion": 6, "id": "shop", "name": "Check a change",
        "inputs": [{"name": "list", "default": ""}],
        "nodes": all, "edges": edges,
    }))
    .unwrap()
}

fn program(path: &Path, text: &str) {
    std::fs::write(path, text).unwrap();
    std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o700)).unwrap();
}

impl Shop {
    fn new() -> Self {
        let dir = tempfile::tempdir().unwrap();
        // The files before a run are kept beside a database on the disk.
        let db = SqliteDb::open(&dir.path().join("data").join("orchevia.db")).unwrap();
        let root = dir.path().join("work").to_string_lossy().into_owned();
        db.set_setting(crate::workspace::WORKSPACE_ROOT_SETTING, &root)
            .unwrap();
        let shop = Self {
            bench: Bench {
                db: Arc::new(db),
                cancel: crate::engine::CancellationRegistry::default(),
            },
            dir,
        };
        std::fs::create_dir(shop.repo()).unwrap();
        shop.git(&["init", "-q", "-b", "main"]);
        shop.git(&["config", "user.email", "shop@example.com"]);
        shop.git(&["config", "user.name", "Shop"]);
        shop.write("shipping.py", "def free(total):\n    return total > 100\n");
        shop.git(&["add", "."]);
        shop.git(&["commit", "-qm", "Free shipping"]);
        shop
    }

    fn repo(&self) -> PathBuf {
        self.dir.path().join("shop")
    }

    fn git(&self, args: &[&str]) -> String {
        crate::git::git(self.repo().to_str().unwrap(), args, 10).unwrap()
    }

    fn write(&self, name: &str, text: &str) {
        std::fs::write(self.repo().join(name), text).unwrap();
    }

    /// An AI that gives these answers, one after another. A line that starts
    /// with `$` is a command that it runs and reports first.
    fn ai(&self, id: &str, label: &str, answers: &[&str]) -> Value {
        let cli = self.dir.path().join(format!("ai-{id}"));
        for (index, answer) in answers.iter().enumerate() {
            let mut lines = Vec::new();
            let mut words = Vec::new();
            for line in answer.lines() {
                let Some(told) = line.strip_prefix("$ ") else {
                    words.push(line);
                    continue;
                };
                let (command, fails) = match told.strip_suffix(" # fails") {
                    Some(command) => (command, true),
                    None => (told, false),
                };
                let use_id = format!("t{}", lines.len());
                lines.push(json!({"type": "assistant", "message": {"content": [
                    {"type": "tool_use", "id": use_id, "name": "Bash", "input": {"command": command}}]}}));
                lines.push(json!({"type": "user", "message": {"content": [
                    {"type": "tool_result", "tool_use_id": use_id, "is_error": fails, "content": "done"}]}}));
            }
            lines.push(
                json!({"type": "result", "is_error": false, "result": words.join("\n"),
                "usage": {"input_tokens": 1, "output_tokens": 1}}),
            );
            let text: Vec<String> = lines.iter().map(Value::to_string).collect();
            let place = format!("{}.{}", cli.display(), index + 1);
            std::fs::write(place, text.join("\n") + "\n").unwrap();
        }
        program(
            &cli,
            "#!/bin/sh\ncat > /dev/null\nn=$(cat \"$0.count\" 2>/dev/null || echo 0)\nn=$((n+1))\necho $n > \"$0.count\"\nwhile [ ! -e \"$0.$n\" ]; do n=$((n-1)); done\ncat \"$0.$n\"\n",
        );
        let profile = serde_json::from_value(json!({
            "id": id, "name": id, "adapter": "claude", "extraArgs": [], "executable": cli,
            "workingDirMode": "node", "defaultTimeoutSecs": 60, "permissionLevel": "fullAccess"
        }));
        self.bench
            .db
            .upsert_agent_profile(&profile.unwrap())
            .unwrap();
        at_step(
            id,
            "agent",
            label,
            json!({"agentProfileId": id, "prompt": "Look at the change.", "workingDir": self.repo()}),
        )
    }

    /// A `pytest` that does what this script says.
    fn tests(&self, script: &str) -> Value {
        let tool = self.dir.path().join("pytest");
        program(&tool, &format!("#!/bin/sh\n{script}\n"));
        at_step(
            "tests",
            "command",
            "Run the tests",
            json!({"executable": tool, "args": ["-q"], "workingDir": self.repo()}),
        )
    }

    async fn run(&self, wf: &Workflow) -> Evidence {
        self.run_as(wf, "run", json!({})).await
    }

    async fn run_as(&self, wf: &Workflow, run: &str, options: Value) -> Evidence {
        self.bench.run(wf, run, "", options).await;
        self.look(run)
    }

    fn look(&self, run: &str) -> Evidence {
        of_run(&self.bench.db, run).unwrap()
    }
}

fn severe(steps: &[&str]) -> Value {
    let clauses: Vec<Value> = (steps.iter())
        .map(|step| json!({"left": format!("node.{step}.severity"), "op": "equals", "right": "P1"}))
        .collect();
    json!({"condition": {"logic": "or", "clauses": clauses}})
}

fn open(evidence: &Evidence, kind: OpenKind) -> Vec<&Open> {
    (evidence.open.iter())
        .filter(|one| one.kind == kind)
        .collect()
}

fn check<'a>(evidence: &'a Evidence, node: &str) -> &'a Check {
    (evidence.checks.iter().rev())
        .find(|check| check.node_id == node)
        .unwrap_or_else(|| panic!("no check of {node}: {:#?}", evidence.checks))
}

impl Shop {
    /// Two reviewers, the tests, and a way that follows the second reviewer.
    fn review(&self, tests: Value) -> Workflow {
        wired(
            vec![
                self.ai("one", "Reviewer 1", &[WORKS]),
                self.ai("two", "Reviewer 2", &[FLAGS]),
                tests,
                at_step("serious", "condition", "Serious?", severe(&["one", "two"])),
                at_step(
                    "ask",
                    "command",
                    "Write the list",
                    json!({"executable": "true"}),
                ),
            ],
            &[
                "start>one",
                "one>two",
                "two>tests",
                "tests>serious",
                "tests>serious:failure",
                "serious>ask:true",
                "serious>end:false",
                "ask>end",
            ],
        )
    }
}

#[tokio::test]
async fn reviewers_who_disagree_are_shown_with_the_value_that_nobody_tested() {
    let shop = Shop::new();
    // The tests know 99 and 101, but not the boundary.
    let tests = shop.tests(
        "echo 'test_free[99] ok'; echo 'test_free[101] ok'; echo '===== 2 passed in 0.03s ====='",
    );
    let found = shop.run(&shop.review(tests)).await;
    assert_eq!(found.status, RunStatus::Succeeded, "{:#?}", found.open);
    let [one] = &found.disagreements[..] else {
        panic!("{:#?}", found.disagreements);
    };
    assert!(!one.only_level && !one.settled);
    assert_eq!(one.file.as_deref(), Some("shipping.py"));
    assert_eq!(one.line, Some(2));
    let sides: Vec<_> = (one.sides.iter())
        .map(|side| (side.step.as_str(), side.good, side.words.as_str()))
        .collect();
    assert_eq!(
        sides,
        [
            ("Reviewer 1", Some(true), "The change works."),
            (
                "Reviewer 2",
                Some(false),
                "Orders of exactly 100 pay for shipping"
            ),
        ]
    );
    let on = one.went_on.as_ref().unwrap();
    assert_eq!((on.step.as_str(), on.answer), ("Serious?", true));
    assert_eq!(on.with, ["Reviewer 2"]);
    assert_eq!(on.next.as_deref(), Some("Write the list"));
    // Nobody tested 100, and the proposed test is no test.
    assert_eq!(one.tested, []);
    assert_eq!(
        one.proposals,
        ["Proposed test: an order of exactly 100 ships for free."]
    );
    let tests = check(&found, "tests");
    assert_eq!(tests.outcome, Outcome::Passed);
    assert_eq!(tests.exit_code, Some(0));
    assert_eq!(tests.tests.map(|tests| tests.passed), Some(2));
    assert_eq!(open(&found, OpenKind::Disagreement).len(), 1);
    // Two checks ran: the tests, and the step that chose the way.
    assert_eq!((found.counts.ran, found.counts.failed), (2, 0));
    assert!(check(&found, "serious").reads_ai);
}

#[tokio::test]
async fn a_failing_value_counts_when_a_step_really_tested_it() {
    let shop = Shop::new();
    let tests = shop.tests("echo 'FAILED test_shipping.py::test_free[100] - assert False'; echo '===== 1 failed, 2 passed in 0.03s ====='; exit 1");
    let found = shop.run(&shop.review(tests)).await;
    let one = &found.disagreements[0];
    let [tested] = &one.tested[..] else {
        panic!("{one:#?}");
    };
    assert_eq!(tested.value, "100");
    assert_eq!(tested.outcome, Outcome::Failed);
    assert_eq!(tested.step, "Run the tests");
    assert!(tested.line.contains("test_free[100]"));
    // The test exists now, so it is no longer only proposed.
    assert_eq!(one.proposals, Vec::<String>::new());
    let tests = check(&found, "tests");
    assert_eq!((tests.outcome, tests.exit_code), (Outcome::Failed, Some(1)));
    assert_eq!(found.counts.failed, 1);
    assert_eq!(open(&found, OpenKind::CheckFailed).len(), 1);
}

#[tokio::test]
async fn an_ai_that_says_the_tests_pass_proves_nothing() {
    let shop = Shop::new();
    let says = "I fixed it. All tests pass.";
    let alone = wired(
        vec![shop.ai("fix", "Fix it", &[says])],
        &["start>fix", "fix>end"],
    );
    let found = shop.run_as(&alone, "alone", json!({})).await;
    assert_eq!(found.checks, []);
    assert_eq!(found.counts.ran, 0);
    let claim = &found.statements[0].claims[0];
    assert_eq!(claim.words, "All tests pass.");
    assert_eq!(claim.beside, Vec::<String>::new());
    assert_eq!(open(&found, OpenKind::Claim)[0].words, "All tests pass.");

    // Its program really ran them, and they failed.
    let told = format!("$ cargo test\n$ pytest -q # fails\n$ ls\n{says}");
    let ran = wired(
        vec![shop.ai("ran", "Fix it", &[&told])],
        &["start>ran", "ran>end"],
    );
    let found = shop.run_as(&ran, "ran", json!({})).await;
    let seen: Vec<_> = (found.checks.iter())
        .map(|check| (check.what.as_str(), check.outcome, check.by_ai))
        .collect();
    assert_eq!(
        seen,
        [
            ("cargo test", Outcome::Passed, true),
            ("pytest -q", Outcome::Failed, true)
        ]
    );
    let claim = &found.statements[0].claims[0];
    assert_eq!(claim.beside.len(), 2);
    assert_eq!(open(&found, OpenKind::Claim), Vec::<&Open>::new());
    assert_eq!(open(&found, OpenKind::CheckFailed).len(), 1);
}

#[tokio::test]
async fn a_failure_that_a_later_try_repaired_is_still_told() {
    let shop = Shop::new();
    let mut tests = shop.tests("[ -e \"$0.once\" ] || { touch \"$0.once\"; echo 'assert free(100)'; exit 1; }; echo '===== 3 passed in 0.03s ====='");
    tests["config"]["retry"] = json!({"maxAttempts": 2, "delayMs": 1});
    let wf = wired(vec![tests], &["start>tests", "tests>end"]);
    let found = shop.run(&wf).await;
    let [first, second] = &found.checks[..] else {
        panic!("{:#?}", found.checks);
    };
    assert_eq!(first.outcome, Outcome::Failed);
    assert_eq!(first.detail, "assert free(100)");
    assert_eq!(first.repaired_at.as_ref(), Some(&second.at));
    assert_eq!(second.outcome, Outcome::Passed);
    let counts = found.counts;
    assert_eq!((counts.ran, counts.failed, counts.repaired), (1, 0, 1));
    assert_eq!(found.open, []);
}

#[tokio::test]
async fn a_runner_that_counts_failures_failed_also_with_exit_code_0() {
    let shop = Shop::new();
    let tests = shop.tests("echo '===== 1 failed, 2 passed in 0.03s ====='");
    let wf = wired(vec![tests], &["start>tests", "tests>end"]);
    let found = shop.run(&wf).await;
    assert_eq!(found.status, RunStatus::Succeeded);
    let tests = check(&found, "tests");
    assert_eq!((tests.outcome, tests.exit_code), (Outcome::Failed, Some(0)));
}

#[tokio::test]
async fn checks_that_did_not_run_say_why() {
    let shop = Shop::new();
    let mut lint = shop.tests("exit 0");
    lint["id"] = "lint".into();
    let mut late = shop.tests("exit 0");
    late["id"] = "late".into();
    let wf = wired(
        vec![
            shop.ai("one", "Reviewer", &[WORKS]),
            at_step("serious", "condition", "Serious?", severe(&["one"])),
            lint,
            at_step("stop", "command", "Prepare", json!({"executable": "false"})),
            late,
        ],
        &[
            "start>one",
            "one>serious",
            "serious>lint:true",
            "serious>stop:false",
            "stop>late",
            "lint>end",
            "late>end",
        ],
    );
    let found = shop.run(&wf).await;
    assert_eq!(found.status, RunStatus::Failed);
    let lint = check(&found, "lint");
    assert_eq!(
        (lint.outcome, lint.skipped),
        (Outcome::Skipped, Some(Skipped::OtherWay))
    );
    let late = check(&found, "late");
    assert_eq!(
        (late.outcome, late.skipped),
        (Outcome::Skipped, Some(Skipped::NotReached))
    );
    assert_eq!(found.counts.skipped, 2);
    // The way that was not taken is no open thing, the check after it is.
    let skipped = open(&found, OpenKind::CheckSkipped);
    assert_eq!(skipped.len(), 1, "{skipped:#?}");
    let steps = open(&found, OpenKind::Step);
    assert_eq!(steps.len(), 1, "{steps:#?}");
}

#[tokio::test]
async fn practice_never_looks_like_a_result() {
    let shop = Shop::new();
    let tests = shop.tests("echo '===== 2 passed in 0.03s ====='");
    let wf = shop.review(tests);
    let sample = |text: &str| json!([{"status": "succeeded", "stdout": text}]);
    let samples = json!({
        "one": sample(WORKS), "two": sample(FLAGS),
        "tests": sample("===== 2 passed in 0.03s ====="), "ask": sample("done"),
    });
    let options = json!({"dryRun": true, "fixtures": samples});
    let dry = shop.run_as(&wf, "dry", options).await;
    assert_eq!(dry.status, RunStatus::Succeeded);
    assert_eq!(dry.practice, Some(Practice::DryRun));
    assert_eq!(dry.counts.ran, 0, "{:#?}", dry.checks);
    let tests = check(&dry, "tests");
    assert_eq!(
        (tests.outcome, tests.skipped),
        (Outcome::Skipped, Some(Skipped::Sample))
    );
    assert_eq!((dry.statements, dry.disagreements), (vec![], vec![]));
    // A sample that is missing is no failed check either.
    let empty = shop.run_as(&wf, "empty", json!({"dryRun": true})).await;
    assert_eq!((empty.counts.ran, empty.counts.failed), (0, 0));
    let shown = shop.run_as(&wf, "shown", json!({"rehearsal": true})).await;
    assert_eq!(shown.practice, Some(Practice::Rehearsal));
    let tests = check(&shown, "tests");
    assert_eq!(tests.skipped, Some(Skipped::OnlyShown), "{tests:#?}");
}

#[tokio::test]
async fn a_change_after_the_tests_makes_them_outdated() {
    let shop = Shop::new();
    let tests = shop.tests("echo '===== 2 passed in 0.03s ====='");
    let wf = wired(
        vec![shop.ai("one", "Reviewer", &[WORKS]), tests],
        &["start>one", "one>tests", "tests>end"],
    );
    let first = shop.git(&["rev-parse", "HEAD"]).trim().to_string();
    let found = shop.run(&wf).await;
    let tests = check(&found, "tests");
    assert_eq!(tests.ran_on.as_ref().unwrap().commit, first);
    assert_eq!(tests.changed, None);
    assert_eq!(found.counts.outdated, 0);
    assert_eq!(found.open, []);

    shop.write("shipping.py", "def free(total):\n    return total >= 100\n");
    shop.git(&["commit", "-qam", "Include 100"]);
    let second = shop.git(&["rev-parse", "HEAD"]).trim().to_string();
    let found = shop.look("run");
    let changed = check(&found, "tests").changed.clone().unwrap();
    assert_eq!(changed.names, ["shipping.py"]);
    assert_eq!(changed.revision, second);
    assert!(changed.at.is_some());
    // What the reviewer said was about the older version too.
    assert!(found.statements[0].changed.is_some());
    assert_eq!(found.counts.outdated, 2);
    let [open_change] = open(&found, OpenKind::Changed)[..] else {
        panic!("{:#?}", found.open);
    };
    assert_eq!(open_change.note, "shipping.py");
    // A browser that may only look learns that, and not which file it is.
    let shown = found.only_named(&shop.bench.db).unwrap();
    let text = serde_json::to_string(&shown).unwrap();
    assert!(!text.contains("\"shipping.py\""), "{text}");
    assert_eq!((shown.counts.outdated, shown.hidden), (2, 0));
}

#[tokio::test]
async fn a_browser_that_may_only_look_sees_no_files_that_no_step_named() {
    let shop = Shop::new();
    let folder = shop.repo();
    let write = |id: &str, name: &str, folder: &Path| {
        let config = json!({"file": {"action": "save", "path": folder.join(name), "text": "x"}});
        at_step(id, "file", id, config)
    };
    let tests = shop.tests("echo secret > private.txt");
    let wf = wired(
        vec![write("one", "report.md", &folder), tests],
        &["start>one", "one>tests", "tests>end"],
    );
    let found = shop.run(&wf).await;
    let files = |found: &Evidence| -> Vec<String> {
        let files = (found.about.iter()).filter(|one| one.kind == SubjectKind::File);
        files.map(|one| one.name.clone()).collect()
    };
    assert_eq!(files(&found), ["private.txt", "report.md"]);
    let shown = found.only_named(&shop.bench.db).unwrap();
    assert_eq!((files(&shown), shown.hidden), (vec!["report.md".into()], 1));
}

#[tokio::test]
async fn files_and_commits_of_a_run_are_named_with_their_version() {
    let shop = Shop::new();
    let note = shop.repo().join("note.txt");
    let op = |op: Value| json!({"gitOp": op, "workingDir": shop.repo()});
    let wf = wired(
        vec![
            at_step(
                "write",
                "file",
                "Write the note",
                json!({"file": {"action": "save", "path": note, "text": "Hello"}}),
            ),
            at_step(
                "stage",
                "git",
                "Stage",
                op(json!({"op": "stage", "paths": ["note.txt"]})),
            ),
            at_step(
                "commit",
                "git",
                "Commit",
                op(json!({"op": "commit", "message": "Add a note"})),
            ),
        ],
        &["start>write", "write>stage", "stage>commit", "commit>end"],
    );
    let found = shop.run(&wf).await;
    assert_eq!(found.status, RunStatus::Succeeded, "{:#?}", found.open);
    let of = |kind: SubjectKind, found: &Evidence| -> Subject {
        let all: Vec<_> = (found.about.iter())
            .filter(|one| one.kind == kind)
            .collect();
        assert_eq!(all.len(), 1, "{all:#?}");
        all[0].clone()
    };
    let file = of(SubjectKind::File, &found);
    assert_eq!((file.how, file.size), (How::New, Some(6)));
    assert_eq!(file.version, crate::actions::digest_bytes(b"Hello\n"));
    assert_eq!(file.now, Now::Same);
    let commit = of(SubjectKind::Commit, &found);
    let head = shop.git(&["rev-parse", "HEAD"]);
    assert_eq!(commit.version, head.trim());
    assert_eq!(
        (commit.name.as_str(), commit.now),
        ("Add a note", Now::Same)
    );

    std::fs::write(&note, "Hello again").unwrap();
    let file = of(SubjectKind::File, &shop.look("run"));
    assert_eq!(file.now, Now::Changed);
    assert!(file.changed.unwrap().at.is_some());
    std::fs::remove_file(&note).unwrap();
    let file = of(SubjectKind::File, &shop.look("run"));
    assert!(file.changed.unwrap().gone);
}

#[tokio::test]
async fn a_disagreement_that_a_later_round_solved_is_settled() {
    let shop = Shop::new();
    let mut nodes = vec![
        shop.ai("one", "Reviewer 1", &[WORKS]),
        shop.ai("two", "Reviewer 2", &[FLAGS, "No issues found."]),
        at_step("serious", "condition", "Serious?", severe(&["two"])),
        shop.ai("fix", "Fix it", &["I changed the limit to 100 or more."]),
    ];
    for node in &mut nodes {
        node["config"]["maxVisits"] = 3.into();
    }
    let wf = wired(
        nodes,
        &[
            "start>one",
            "one>two",
            "two>serious",
            "serious>fix:true",
            "serious>end:false",
            "fix>one",
        ],
    );
    let found = shop.run(&wf).await;
    assert_eq!(found.status, RunStatus::Succeeded, "{:#?}", found.open);
    let [one] = &found.disagreements[..] else {
        panic!("{:#?}", found.disagreements);
    };
    assert!(one.settled);
    assert_eq!(one.went_on.as_ref().unwrap().with, ["Reviewer 2"]);
    assert_eq!(found.open, []);
}

#[tokio::test]
async fn the_same_place_with_another_level_is_shown() {
    let shop = Shop::new();
    let minor = FLAGS.replace("P1", "P3");
    let wf = wired(
        vec![
            shop.ai("one", "Reviewer 1", &[&minor]),
            shop.ai("two", "Reviewer 2", &[FLAGS]),
        ],
        &["start>one", "one>two", "two>end"],
    );
    let found = shop.run(&wf).await;
    let level = (found.disagreements.iter())
        .find(|one| one.only_level)
        .unwrap();
    assert_eq!(
        (level.file.as_deref(), level.line),
        (Some("shipping.py"), Some(2))
    );
    let levels: Vec<_> = level
        .sides
        .iter()
        .map(|side| side.severity.as_deref())
        .collect();
    assert_eq!(levels, [Some("P3"), Some("P1")]);
}

#[tokio::test]
async fn a_run_inside_a_run_is_told_with_its_name() {
    let shop = Shop::new();
    let tests = shop.tests("echo '===== 1 failed in 0.03s ====='; exit 1");
    let mut inner = wired(vec![tests], &["start>tests", "tests>end"]);
    inner.id = "inner".into();
    inner.name = "Test it".into();
    shop.bench.db.upsert_workflow(&inner).unwrap();
    let outer = wired(
        vec![at_step(
            "call",
            "workflow",
            "Test the shop",
            json!({"workflowId": "inner"}),
        )],
        &["start>call", "call>end"],
    );
    let found = shop.run(&outer).await;
    assert_eq!(found.status, RunStatus::Failed);
    let tests = check(&found, "tests");
    assert_eq!(tests.step, "Test it: Run the tests");
    assert_eq!(tests.outcome, Outcome::Failed);
}

#[test]
fn a_run_that_is_gone_says_so() {
    let bench = Bench::new();
    let problem = of_run(&bench.db, "nothing").unwrap_err();
    assert_eq!(problem, "This run is not there any more.");
}

/// The page and its tests read the same example as this.
#[test]
fn the_page_reads_exactly_these_names() {
    let text = include_str!("../../../../src/test/evidence.json");
    let shown: Value = serde_json::from_str(text).unwrap();
    let read: Evidence = serde_json::from_value(shown.clone()).unwrap();
    let written = serde_json::to_value(&read).unwrap();
    for (name, value) in shown.as_object().unwrap() {
        assert_eq!(value, &written[name], "{name}");
    }
    assert_eq!(shown, written);

    // Its numbers are the ones that its lines give. The page says how many lines the
    // list has besides them (`firstLine` in evidence.ts).
    let mut again = read.clone();
    again.finish();
    assert_eq!(again.counts, read.counts);
    let besides = (read.checks.iter())
        .filter(|one| one.superseded || (one.earlier && one.outcome != Outcome::Skipped))
        .count();
    let Counts { ran, skipped, .. } = read.counts;
    assert_eq!(read.checks.len(), ran + skipped + besides);
}
