//! A step goes on with the second choice of its AI, in real runs, with
//! programs and a small web server that stand in for the AIs.

use crate::db::{RunStatus, SqliteDb, StoredNodeResult};
use crate::evidence::of_run;
use crate::no_answer::{stood_in, Why};
use crate::plain_steps_tests::{flow, serve, step, Bench};
use crate::private_mode::set_own;
use crate::run_controls::{count_agent_attempts, RunOptions};
use crate::workflow::Workflow;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::os::unix::fs::PermissionsExt;
use std::sync::Arc;
use std::time::Duration;

const TASK: &str = "Write the menu of Monday.";
const MENU: &str = "Soup and bread.";
const LIMIT: &str = "Claude AI usage limit reached|1798128000";

/// A program that does one thing after the other, one for each start. The last
/// one stays.
struct Program {
    dir: tempfile::TempDir,
}

/// What Claude Code prints at its end.
fn ends(text: &str, failed: bool) -> String {
    let line = json!({"type": "result", "is_error": failed, "total_cost_usd": 0.5, "result": text});
    format!("echo '{line}'\nexit {}", i32::from(failed))
}

fn says(text: &str) -> String {
    ends(text, false)
}

fn fails(text: &str) -> String {
    ends(text, true)
}

/// One event of a program before its end.
fn then(event: &Value, end: &str) -> String {
    format!("echo '{event}'\n{end}")
}

fn uses(tool: &str) -> Value {
    json!({"type": "assistant", "message": {"content": [
        {"type": "tool_use", "id": "t1", "name": tool, "input": {"file_path": "menu.txt"}}]}})
}

impl Program {
    fn new(db: &SqliteDb, id: &str, adapter: &str, more: Value, does: &[String]) -> Self {
        let dir = tempfile::tempdir().unwrap();
        // `can_only_read` knows this name of a folder in tests.
        let programs = dir.path().join("stand-in");
        std::fs::create_dir_all(&programs).unwrap();
        for (index, what) in does.iter().enumerate() {
            std::fs::write(dir.path().join(format!("does{}", index + 1)), what).unwrap();
        }
        let cli = programs.join(if adapter == "custom" { "tool" } else { adapter });
        let (at, last) = (dir.path().to_string_lossy().into_owned(), does.len());
        let script = format!(
            "#!/bin/sh\nn=1\nwhile [ -e '{at}'/asked$n ]; do n=$((n+1)); done\n\
             cat > '{at}'/asked$n\nprintf '%s\\n' \"$@\" > '{at}'/args$n\n\
             [ $n -gt {last} ] && n={last}\nat='{at}'\n. '{at}'/does$n\n"
        );
        std::fs::write(&cli, script).unwrap();
        std::fs::set_permissions(&cli, std::fs::Permissions::from_mode(0o755)).unwrap();
        let mut more = more;
        more["executable"] = json!(cli);
        save(db, id, adapter, more);
        Self { dir }
    }

    /// Claude Code, with this second choice.
    fn claude(db: &SqliteDb, id: &str, second: Option<&str>, does: &[String]) -> Self {
        Self::new(db, id, "claude", json!({ "secondChoice": second }), does)
    }

    fn asked(&self) -> Vec<String> {
        (1..)
            .map_while(|n| std::fs::read_to_string(self.dir.path().join(format!("asked{n}"))).ok())
            .collect()
    }

    fn args(&self) -> String {
        std::fs::read_to_string(self.dir.path().join("args1")).unwrap()
    }

    fn go(&self) {
        std::fs::write(self.dir.path().join("go"), "").unwrap();
    }
}

/// Save an AI whose name is its id with a large first letter.
fn save(db: &SqliteDb, id: &str, adapter: &str, more: Value) {
    let mut name = id.to_string();
    name[..1].make_ascii_uppercase();
    let mut profile = json!({
        "id": id, "name": name, "adapter": adapter, "permissionLevel": "cliSettings",
    });
    for (key, value) in more.as_object().unwrap() {
        if !value.is_null() {
            profile[key] = value.clone();
        }
    }
    let profile = serde_json::from_value(profile).unwrap();
    db.upsert_agent_profile(&profile).unwrap();
}

/// An AI service at this address, with this second choice.
fn service(db: &SqliteDb, id: &str, address: &str, more: Value) {
    let mut all = json!({
        "model": "tiny",
        "connection": {"service": "ollama", "address": address},
    });
    for (key, value) in more.as_object().unwrap() {
        all[key] = value.clone();
    }
    save(db, id, "direct", all);
}

/// One AI step that asks `first`, and a message with its answer.
fn menu(db: &SqliteDb, more: Value) -> Workflow {
    let mut config = json!({ "agentProfileId": "first", "prompt": TASK });
    for (key, value) in more.as_object().unwrap() {
        config[key] = value.clone();
    }
    let tell = json!({"subject": "Menu", "message": "{{node.think.output}}", "sendTo": "inbox"});
    let workflow = flow(
        "w",
        vec![
            step("think", "agent", config),
            step("tell", "message", tell),
        ],
    );
    assert_eq!(crate::workflow::validate_workflow(&workflow), []);
    db.upsert_workflow(&workflow).unwrap();
    workflow
}

async fn go(bench: &Bench, workflow: &Workflow, options: Value) -> RunStatus {
    bench.run(workflow, "r1", "", options).await
}

fn rows(db: &SqliteDb, run: &str) -> Vec<StoredNodeResult> {
    let rows = db.list_node_results(run).unwrap();
    rows.into_iter()
        .filter(|row| row.node_id == "think")
        .collect()
}

fn about(row: &StoredNodeResult) -> Value {
    serde_json::from_str(&row.structured_json).unwrap()
}

fn statuses(db: &SqliteDb, run: &str) -> Vec<String> {
    rows(db, run).into_iter().map(|row| row.status).collect()
}

fn error(db: &SqliteDb, run: &str) -> String {
    rows(db, run).pop().unwrap().error.unwrap_or_default()
}

/// The step was done by `second` after `first` gave up for this reason.
fn went_on(db: &SqliteDb, why: Why, says: &str) {
    let rows = rows(db, "r1");
    let (last, before) = rows.split_last().unwrap();
    assert_eq!(
        (last.status.as_str(), last.stdout.as_str()),
        ("succeeded", MENU),
        "{rows:#?}"
    );
    let mark = stood_in(&about(last)).unwrap();
    assert_eq!(
        (mark.why, mark.first.id.as_str(), mark.by.name.as_str()),
        (why, "first", "Second")
    );
    let first = before.last().unwrap();
    assert_eq!(first.status, "retrying");
    let wanted = format!("{says}, so the step goes on with Second.");
    assert_eq!(first.error.as_deref(), Some(wanted.as_str()));
    assert_eq!(about(first)["noAnswer"]["next"]["id"], "second");
}

/// The first AI failed and nobody else was asked.
fn stayed(db: &SqliteDb, second: &Program, what: &str) {
    let rows = rows(db, "r1");
    let last = rows.last().unwrap();
    assert_ne!(last.status, "succeeded", "{what}: {last:#?}");
    assert!(about(last)["noAnswer"]["next"].is_null(), "{what}");
    assert_eq!(second.asked().len(), 0, "{what}");
}

#[tokio::test]
async fn each_known_reason_goes_on_with_the_second_ai() {
    let codex = |event: Value| then(&event, "exit 1");
    let turn = |message: &str| codex(json!({"type": "turn.failed", "error": {"message": message}}));
    let cases = [
        (
            "claude",
            fails(LIMIT),
            Why::PlanLimit,
            "First reached its limit",
        ),
        (
            "claude",
            fails("Credit balance is too low"),
            Why::NoCredit,
            "First has no credit left",
        ),
        (
            "claude",
            fails("Not logged in · Please run /login"),
            Why::SignedOut,
            "First is signed out",
        ),
        (
            "claude",
            fails("Invalid API key · Fix external API key"),
            Why::NoKey,
            "First has no key that works",
        ),
        (
            "claude",
            fails("Repeated 529 Overloaded errors"),
            Why::Busy,
            "First is too busy or has a problem of its own",
        ),
        (
            "claude",
            fails("Unable to connect to API (ConnectionRefused)"),
            Why::Unreachable,
            "First cannot be reached",
        ),
        // Before the first event the program only writes a line.
        (
            "claude",
            "echo 'Your session has expired. Please run /login' >&2\nexit 1".into(),
            Why::SignedOut,
            "First is signed out",
        ),
        (
            "codex",
            turn("You have hit your usage limit. Try again at 5 PM."),
            Why::PlanLimit,
            "First reached its limit",
        ),
        (
            "codex",
            codex(json!({"type": "error", "message": "The model is not supported here."})),
            Why::NoModel,
            "First cannot use its model",
        ),
        (
            "gemini",
            "echo '[API Error: You have exhausted your capacity on this model.]' >&2\nexit 1"
                .into(),
            Why::PlanLimit,
            "First reached its limit",
        ),
    ];
    for (adapter, does, why, sentence) in cases {
        let bench = Bench::new();
        let second = json!({ "secondChoice": "second" });
        let first = Program::new(&bench.db, "first", adapter, second, &[does]);
        let second = Program::claude(&bench.db, "second", None, &[says(MENU)]);
        let workflow = menu(&bench.db, json!({}));
        let ended = go(&bench, &workflow, json!({})).await;
        assert_eq!(ended, RunStatus::Succeeded, "{adapter} {why:?}");
        went_on(&bench.db, why, sentence);
        assert_eq!(first.asked().len(), 1);
        // It gets the same text, and nothing about the first one.
        assert!(second.asked()[0].contains(TASK));
        assert!(!second.asked()[0].contains("First"));
        assert_eq!(bench.row("r1", "tell").stdout, MENU);
        let all = bench.db.list_node_results("r1").unwrap();
        assert_eq!(count_agent_attempts(&workflow, &all), 2);
    }
}

#[tokio::test]
async fn an_ai_service_goes_on_with_the_second_ai() {
    let now = "\r\nRetry-After: 0";
    let cases = [
        (
            "401 Unauthorized",
            1,
            Some((Why::NoKey, "First has no key that works")),
        ),
        (
            "402 Payment Required",
            1,
            Some((Why::NoCredit, "First has no credit left")),
        ),
        (
            "404 Not Found",
            1,
            Some((Why::NoModel, "First cannot use its model")),
        ),
        (
            "429 Too Many Requests",
            5,
            Some((Why::Busy, "First is too busy or has a problem of its own")),
        ),
        (
            "503 Service Unavailable",
            5,
            Some((Why::Busy, "First is too busy or has a problem of its own")),
        ),
        // Its words are the reason, and another AI gets the same.
        ("400 Bad Request", 1, None),
    ];
    for (status, times, found) in cases {
        let bench = Bench::new();
        let status = format!("{status}{now}");
        let answers = vec![(status.as_str(), "{\"error\":{\"message\":\"No.\"}}"); times];
        let (base, served) = serve(&answers);
        service(
            &bench.db,
            "first",
            &base,
            json!({ "secondChoice": "second" }),
        );
        let second = Program::claude(&bench.db, "second", None, &[says(MENU)]);
        let workflow = menu(&bench.db, json!({}));
        let ended = go(&bench, &workflow, json!({})).await;
        assert_eq!(served.join().unwrap().len(), times);
        match found {
            Some((why, sentence)) => {
                assert_eq!(ended, RunStatus::Succeeded, "{status}");
                went_on(&bench.db, why, sentence);
            }
            None => {
                assert_eq!(ended, RunStatus::Failed, "{status}");
                stayed(&bench.db, &second, &status);
            }
        }
    }

    // Nothing listens there, and here nobody saved the key.
    for (more, why, sentence) in [
        (json!({}), Why::Unreachable, "First cannot be reached"),
        (
            json!({"connection": {"service": "openai", "key": "work"}}),
            Why::NoKey,
            "First has no key that works",
        ),
    ] {
        let bench = Bench::new();
        let mut more = more;
        more["secondChoice"] = json!("second");
        service(&bench.db, "first", "http://127.0.0.1:9/v1", more);
        let _second = Program::claude(&bench.db, "second", None, &[says(MENU)]);
        let workflow = menu(&bench.db, json!({}));
        assert_eq!(go(&bench, &workflow, json!({})).await, RunStatus::Succeeded);
        went_on(&bench.db, why, sentence);
    }
}

#[tokio::test]
async fn the_second_ai_may_read_what_was_chosen_for_the_run() {
    let bench = Bench::new();
    let gone = json!({"executable": "/nowhere/codex", "secondChoice": "second"});
    save(&bench.db, "first", "codex", gone);
    let second = Program::claude(&bench.db, "second", None, &[says(MENU)]);
    let file = crate::paths::real(second.dir.path())
        .unwrap()
        .join("guests.txt");
    std::fs::write(&file, "Ann").unwrap();
    let mut workflow = menu(&bench.db, json!({}));
    let input = json!({"name": "list", "label": "Guests", "kind": "file", "required": true});
    workflow.inputs = vec![serde_json::from_value(input).unwrap()];
    bench.db.upsert_workflow(&workflow).unwrap();
    let chosen = file.display().to_string();
    let done = bench.run(&workflow, "r1", &chosen, json!({}));
    assert_eq!(done.await, RunStatus::Succeeded);
    let rule = format!("Read(/{})", file.display());
    assert!(second.args().contains(&rule), "{}", second.args());
}

#[tokio::test]
async fn a_program_that_is_not_here_does_not_stop_the_start() {
    let bench = Bench::new();
    let gone = json!({"executable": "/nowhere/claude", "secondChoice": "second"});
    save(&bench.db, "first", "claude", gone);
    let _second = Program::claude(&bench.db, "second", None, &[says(MENU)]);
    let workflow = menu(&bench.db, json!({}));
    assert_eq!(go(&bench, &workflow, json!({})).await, RunStatus::Succeeded);
    went_on(
        &bench.db,
        Why::NotInstalled,
        "First is not installed on this computer",
    );
    // Nobody was asked the first time.
    let all = bench.db.list_node_results("r1").unwrap();
    assert_eq!(count_agent_attempts(&workflow, &all), 1);

    // With neither of them the run does not begin.
    save(
        &bench.db,
        "second",
        "claude",
        json!({"executable": "/nowhere/claude"}),
    );
    let refused = bench.engine().start_run_with_options(
        &workflow,
        "r2",
        &HashMap::new(),
        &RunOptions::default(),
    );
    let refused = refused.unwrap_err().to_string();
    assert!(refused.contains("The AI 'First' needs"), "{refused}");
}

#[tokio::test]
async fn what_is_some_kind_of_answer_asks_nobody_else() {
    let limit = || fails(LIMIT);
    let refused = json!({"type": "result", "is_error": false, "result": LIMIT,
        "permission_denials": [{"tool_name": "Write", "tool_use_id": "t", "tool_input": {}}]});
    let turns =
        json!({"type": "result", "subtype": "error_max_turns", "is_error": true, "result": LIMIT});
    let changed = json!({"type": "item.completed", "item": {"id": "i", "type": "file_change",
        "status": "completed", "changes": [{"path": "menu.txt", "kind": "update"}]}});
    let failed =
        json!({"type": "turn.failed", "error": {"message": "You have hit your usage limit."}});
    let filtered = json!({"type": "turn.failed", "error": {"message":
        "stream disconnected before completion: Incomplete response returned, reason: content_filter"}});
    let cases = [
        (
            "it used a tool",
            "claude",
            then(&uses("Write"), &limit()),
            json!({}),
        ),
        (
            "a subagent used one",
            "claude",
            then(
                &{
                    let mut event = uses("Bash");
                    event["parent_tool_use_id"] = json!("t0");
                    event
                },
                &limit(),
            ),
            json!({}),
        ),
        (
            "a tool answered whose call is not in the report",
            "claude",
            then(
                &json!({"type": "user", "message": {"content": [
                    {"type": "tool_result", "tool_use_id": "t1", "content": "Written."}]}}),
                &limit(),
            ),
            json!({}),
        ),
        (
            "a subagent said something",
            "claude",
            then(
                &json!({"type": "assistant", "parent_tool_use_id": "t0", "message": {"content": [
                    {"type": "text", "text": "I am at work."}]}}),
                &limit(),
            ),
            json!({}),
        ),
        (
            "a part of its report is lost",
            "claude",
            format!("head -c 4300000 /dev/zero | tr '\\0' a\necho\n{}", limit()),
            json!({}),
        ),
        (
            "half an event",
            "claude",
            format!("echo '{{\"type\": \"assist'\n{}", limit()),
            json!({}),
        ),
        (
            "the other half of an event",
            "claude",
            format!(
                "echo 'name\": \"Bash\", \"input\": {{}}}}]}}}}'\n{}",
                limit()
            ),
            json!({}),
        ),
        (
            "it changed a file",
            "codex",
            then(&changed, &then(&failed, "exit 1")),
            json!({}),
        ),
        ("a refusal", "codex", then(&filtered, "exit 1"), json!({})),
        (
            "it may not do that",
            "claude",
            then(&refused, "exit 0"),
            json!({}),
        ),
        (
            "its own limit of turns",
            "claude",
            then(&turns, "exit 1"),
            json!({}),
        ),
        (
            "another error",
            "claude",
            fails("The file is not there."),
            json!({}),
        ),
        ("no reason at all", "claude", "exit 3".into(), json!({})),
        (
            "its last event is missing",
            "claude",
            then(
                &json!({"type": "system"}),
                "echo 'usage limit reached' >&2\nexit 1",
            ),
            json!({}),
        ),
        (
            "it took too long",
            "claude",
            then(&json!({"type": "error", "message": LIMIT}), "sleep 20"),
            json!({"timeoutSecs": 1}),
        ),
        (
            "a check stopped it",
            "claude",
            says("usage limit reached"),
            json!({"checks": [
            {"says": "Say soup.", "test": {"kind": "with", "words": ["soup"]}}]}),
        ),
        (
            "it had written something",
            "gemini",
            "echo 'I began.'\necho 'usage limit reached' >&2\nexit 1".into(),
            json!({}),
        ),
        (
            "nobody sees what it sent",
            "gemini",
            "echo 'usage limit reached' >&2\nexit 1".into(),
            json!({"publishes": true}),
        ),
    ];
    for (what, adapter, does, config) in cases {
        let bench = Bench::new();
        let second = json!({ "secondChoice": "second" });
        let _first = Program::new(&bench.db, "first", adapter, second, &[does]);
        let second = Program::claude(&bench.db, "second", None, &[says(MENU)]);
        let workflow = menu(&bench.db, config);
        assert_ne!(
            go(&bench, &workflow, json!({})).await,
            RunStatus::Succeeded,
            "{what}"
        );
        stayed(&bench.db, &second, what);
        let told = error(&bench.db, "r1");
        assert!(!told.contains("Second"), "{what}: {told}");
    }
}

#[tokio::test]
async fn without_a_second_choice_everything_stays_as_it_was() {
    let bench = Bench::new();
    let first = Program::claude(&bench.db, "first", None, &[fails(LIMIT)]);
    let retry = json!({"retry": {"maxAttempts": 2, "delayMs": 0}});
    let workflow = menu(&bench.db, retry);
    assert_eq!(go(&bench, &workflow, json!({})).await, RunStatus::Failed);
    assert_eq!(first.asked().len(), 2);
    assert_eq!(statuses(&bench.db, "r1"), ["retrying", "failed"]);
    assert_eq!(error(&bench.db, "r1"), "Command exited with status 1.");
    // The help after a failure reads this.
    let last = rows(&bench.db, "r1").pop().unwrap();
    assert_eq!(about(&last)["noAnswer"], json!({"why": "planLimit"}));
}

#[tokio::test]
async fn files_that_a_silent_program_changed_count_as_work() {
    const CHANGED: &str = "First had already changed files.";
    const UNSEEN: &str = "Nobody can see whether First had already done something.";
    let writes = "echo soup > menu.txt\n";
    for (adapter, does, args, keeps, because) in [
        ("gemini", writes, "", true, CHANGED),
        // Also when nothing is kept to put the files back.
        ("gemini", writes, "", false, CHANGED),
        ("gemini", "rm offer.txt\n", "", false, CHANGED),
        ("gemini", "", "", true, ""),
        ("gemini", "", "", false, ""),
        // It could have worked anywhere.
        ("gemini", "", "--yolo", true, UNSEEN),
        ("custom", "", "", true, UNSEEN),
        // This one names each tool that it uses.
        ("opencode", "", "--auto", true, ""),
        (
            "opencode",
            "echo '$ git push' >&2\n",
            "--auto",
            true,
            "nothing",
        ),
    ] {
        // What a step changed is kept beside the database.
        let kept = tempfile::tempdir().unwrap();
        let bench = Bench {
            db: Arc::new(SqliteDb::open(&kept.path().join("orchevia.db")).unwrap()),
            ..Bench::new()
        };
        if !keeps {
            bench.db.set_setting(crate::undo::SETTING, "0").unwrap();
        }
        let folder = tempfile::tempdir().unwrap();
        std::fs::write(folder.path().join("offer.txt"), "old").unwrap();
        let script = format!("{does}echo 'usage limit reached' >&2\nexit 1");
        let args: Vec<&str> = args.split_whitespace().collect();
        let more = json!({ "secondChoice": "second", "extraArgs": args });
        let _first = Program::new(&bench.db, "first", adapter, more, &[script]);
        let second = Program::claude(&bench.db, "second", None, &[says(MENU)]);
        let workflow = menu(&bench.db, json!({ "workingDir": folder.path() }));
        go(&bench, &workflow, json!({})).await;
        let what = format!("{adapter} {does} {args:?} {keeps}");
        assert_eq!(second.asked().is_empty(), !because.is_empty(), "{what}");
        if because.starts_with(char::is_uppercase) {
            let told = error(&bench.db, "r1");
            let wanted =
                format!("First reached its limit. Second was not asked instead. {because}");
            assert_eq!(told, wanted, "{what}");
        }
    }
}

#[tokio::test]
async fn every_try_of_a_silent_program_has_to_leave_the_files_alone() {
    let limit = || "echo 'usage limit reached' >&2\nexit 1".to_string();
    let busy = |does: &str| format!("{does}echo '503 Service Unavailable' >&2\nexit 1");
    for (first, asked) in [
        (vec![busy(""), limit()], 1),
        (vec![busy("echo soup > menu.txt\n"), limit()], 0),
        (vec![busy("rm offer.txt\n"), limit()], 0),
    ] {
        let bench = Bench::new();
        let folder = tempfile::tempdir().unwrap();
        std::fs::write(folder.path().join("offer.txt"), "old").unwrap();
        let more = json!({ "secondChoice": "second" });
        let _first = Program::new(&bench.db, "first", "gemini", more, &first);
        let second = Program::claude(&bench.db, "second", None, &[says(MENU)]);
        let config = json!({
            "workingDir": folder.path(), "retry": {"maxAttempts": 2, "delayMs": 0},
        });
        let workflow = menu(&bench.db, config);
        go(&bench, &workflow, json!({})).await;
        assert_eq!(second.asked().len(), asked, "{first:?}");
    }
}

#[tokio::test]
async fn work_before_a_pause_counts_also_with_other_settings() {
    let busy = "echo soup > menu.txt\necho '503 Service Unavailable' >&2\nexit 1";
    for (chosen, because) in [
        (Some("second"), "First had already changed files."),
        // Nobody looked, because there was no second one yet.
        (
            None,
            "Nobody can see whether First had already done something.",
        ),
    ] {
        let bench = Bench::new();
        let folder = tempfile::tempdir().unwrap();
        // It only prints its answer, so nobody hears what it did.
        let more = json!({"secondChoice": chosen, "extraArgs": ["--output-format", "text"]});
        let does = [busy.to_string(), fails(LIMIT)];
        let first = Program::new(&bench.db, "first", "claude", more, &does);
        let second = Program::claude(&bench.db, "second", None, &[says(MENU)]);
        let config = json!({
            "workingDir": folder.path(), "retry": {"maxAttempts": 2, "delayMs": 0},
        });
        let workflow = menu(&bench.db, config);
        let ended = go(&bench, &workflow, json!({"maxAgentAttempts": 1})).await;
        assert_eq!(ended, RunStatus::Paused, "{:#?}", rows(&bench.db, "r1"));
        // While the run waits, it becomes one that says what it does.
        let mut profile = bench.db.get_agent_profile("first").unwrap().unwrap();
        profile.extra_args.clear();
        profile.second_choice = Some("second".into());
        bench.db.upsert_agent_profile(&profile).unwrap();
        let execution = bench.db.get_run("r1").unwrap().unwrap().execution;
        let engine = bench.engine();
        let pause = execution.usage_pause.unwrap().id;
        let run = engine.continue_usage_run("r1", pause, Some(10));
        run.await.unwrap();
        assert_eq!((first.asked().len(), second.asked().len()), (2, 0));
        let told = error(&bench.db, "r1");
        assert!(told.ends_with(because), "{told}");
    }
}

#[tokio::test]
async fn an_answer_that_broke_a_check_was_an_answer() {
    let bench = Bench::new();
    let answers = [says("Bread."), fails(LIMIT)];
    let first = Program::claude(&bench.db, "first", Some("second"), &answers);
    let second = Program::claude(&bench.db, "second", None, &[says(MENU)]);
    let soup = json!([{"says": "Say soup.", "test": {"kind": "with", "words": ["soup"]}}]);
    let workflow = menu(&bench.db, json!({ "checks": soup }));
    assert_eq!(go(&bench, &workflow, json!({})).await, RunStatus::Failed);
    assert_eq!((first.asked().len(), second.asked().len()), (2, 0));
    assert!(!error(&bench.db, "r1").contains("Second"));
}

#[tokio::test]
async fn the_second_ai_waits_when_the_first_one_used_up_what_the_run_may_cost() {
    let bench = Bench::new();
    let first = Program::claude(&bench.db, "first", Some("second"), &[fails(LIMIT)]);
    let second = Program::claude(&bench.db, "second", None, &[says(MENU)]);
    let workflow = menu(&bench.db, json!({}));
    let ended = go(&bench, &workflow, json!({"spendLimitUsd": 0.5})).await;
    assert_eq!(ended, RunStatus::Paused);
    assert_eq!((first.asked().len(), second.asked().len()), (1, 0));
    let execution = bench.db.get_run("r1").unwrap().unwrap().execution;
    let pause = execution.spend_pause.unwrap().id;
    let engine = bench.engine();
    engine
        .continue_spend_run("r1", pause, Some(5.0))
        .await
        .unwrap();
    // The first one is not asked again.
    assert_eq!((first.asked().len(), second.asked().len()), (1, 1));
    went_on(&bench.db, Why::PlanLimit, "First reached its limit");
}

#[tokio::test]
async fn no_try_begins_after_the_run_cost_what_it_may() {
    let twice = json!({"retry": {"maxAttempts": 2, "delayMs": 0}});
    // Only one AI, and the second one of two.
    for (chosen, seconds) in [(None, 0), (Some("second"), 1)] {
        let bench = Bench::new();
        let first = Program::claude(&bench.db, "first", chosen, &[fails(LIMIT)]);
        let broken = [fails("API Error: 529 Overloaded"), says(MENU)];
        let second = Program::claude(&bench.db, "second", None, &broken);
        let workflow = menu(&bench.db, twice.clone());
        // Each try costs 0.5.
        let limit = if chosen.is_some() { 1.0 } else { 0.5 };
        let ended = go(&bench, &workflow, json!({ "spendLimitUsd": limit })).await;
        assert_eq!(ended, RunStatus::Paused, "{:#?}", rows(&bench.db, "r1"));
        assert_eq!((first.asked().len(), second.asked().len()), (1, seconds));
        let execution = bench.db.get_run("r1").unwrap().unwrap().execution;
        let pause = execution.spend_pause.unwrap().id;
        let engine = bench.engine();
        engine
            .continue_spend_run("r1", pause, Some(5.0))
            .await
            .unwrap();
        let after = (first.asked().len(), second.asked().len());
        assert_eq!(after, if chosen.is_some() { (1, 2) } else { (2, 0) });
    }
}

#[tokio::test]
async fn the_one_who_wrote_the_answer_gets_no_text_that_may_not_leave_any_more() {
    let sse = |text: &str| {
        let piece = json!({"choices": [{"delta": {"content": text}, "finish_reason": "stop"}]});
        format!("data: {piece}\n\ndata: [DONE]\n\n")
    };
    let against = "```orchevia-opinion\n{\"points\": [{\"says\": \"disagrees\", \"words\": \"Soup and bread.\", \"why\": \"It is not Monday.\", \"quote\": \"the menu of Monday\"}]}\n```";
    let bench = Bench::new();
    let second = json!({ "secondChoice": "second" });
    service(&bench.db, "first", "http://127.0.0.1:9/v1", second);
    let (wrote, _served) = serve(&[("200 OK", &sse(MENU))]);
    service(&bench.db, "second", &wrote, json!({}));
    let (looked, asked) = serve(&[("200 OK", &sse(against))]);
    service(&bench.db, "third", &looked, json!({}));
    let mut workflow = menu(&bench.db, json!({"secondOpinion": {"by": ["third"]}}));
    let local = json!({ "mayLeave": "local" });
    set_own(&mut workflow, serde_json::from_value(local).unwrap());
    let ended = go(&bench, &workflow, json!({"maxAgentAttempts": 2})).await;
    assert_eq!(ended, RunStatus::Paused, "{:#?}", rows(&bench.db, "r1"));
    // While the run waits, its writer becomes one that works somewhere else.
    let outside = Program::claude(&bench.db, "second", None, &[says("Never.")]);
    let execution = bench.db.get_run("r1").unwrap().unwrap().execution;
    let engine = bench.engine();
    let pause = execution.usage_pause.unwrap().id;
    let run = engine.continue_usage_run("r1", pause, Some(10));
    run.await.unwrap();
    assert!(asked.join().unwrap()[0].contains("Soup and bread."));
    assert_eq!(outside.asked(), [""; 0]);
    let all = rows(&bench.db, "r1");
    let found = all
        .iter()
        .rev()
        .find_map(|row| crate::second_opinion::opinions_in(&about(row)));
    let told = found.unwrap().not_used;
    assert!(
        told.contains("'Second' may not get the texts of this step any more."),
        "{told}"
    );
}

#[tokio::test]
async fn another_second_choice_does_not_end_a_conversation() {
    let bench = Bench::new();
    let id = "7f0c5c1e-8a1f-4c55-9a53-0a3a4f0a1c11";
    let question = "Before I write it:\n\n```orchevia-questions\n{\"questions\": [{\"question\": \"Which day?\"}]}\n```";
    let ends = |text: &str| {
        let line = json!({"type": "result", "is_error": false, "session_id": id, "result": text});
        line.to_string()
    };
    let does = ["one", "two"].map(|name| format!("cat \"$at\"/{name}"));
    let first = Program::claude(&bench.db, "first", Some("second"), &does);
    std::fs::write(first.dir.path().join("one"), ends(question)).unwrap();
    std::fs::write(first.dir.path().join("two"), ends(MENU)).unwrap();
    let _second = Program::claude(&bench.db, "second", None, &[says(MENU)]);
    let config = json!({"askQuestions": true, "sessionGroup": "menu"});
    let workflow = menu(&bench.db, config);
    assert_eq!(go(&bench, &workflow, json!({})).await, RunStatus::Paused);
    let mut profile = bench.db.get_agent_profile("first").unwrap().unwrap();
    profile.second_choice = None;
    bench.db.upsert_agent_profile(&profile).unwrap();
    let row = rows(&bench.db, "r1").pop().unwrap();
    let round = crate::questions::round_of(&row).unwrap();
    let answer = [crate::questions::Answer {
        id: round.items[0].id.clone(),
        choices: Vec::new(),
        text: "Monday".into(),
    }];
    let engine = bench.engine();
    let answered = engine.answer_questions("r1", row.id, &answer);
    answered.await.unwrap();
    let args = std::fs::read_to_string(first.dir.path().join("args2")).unwrap();
    assert!(args.contains(id), "{args}");
    assert_eq!(
        about(&rows(&bench.db, "r1").pop().unwrap())["agentSession"]["turn"],
        2
    );
}

#[tokio::test]
async fn retries_come_first_when_they_can_help_and_the_second_has_its_own() {
    let retry = || json!({"retry": {"maxAttempts": 2, "delayMs": 0}});
    let busy = || fails("API Error: 500 Internal server error");
    for (first, second, statuses_are) in [
        // Nobody asks twice at a limit.
        (
            vec![fails(LIMIT)],
            vec![says(MENU)],
            vec!["retrying", "succeeded"],
        ),
        (
            vec![busy()],
            vec![says(MENU)],
            vec!["retrying", "retrying", "succeeded"],
        ),
        (
            vec![busy(), says(MENU)],
            vec![],
            vec!["retrying", "succeeded"],
        ),
        (
            vec![fails(LIMIT)],
            vec![busy(), says(MENU)],
            vec!["retrying", "retrying", "succeeded"],
        ),
        // Also when the program could not even begin.
        (
            vec!["echo 'connect ECONNREFUSED 127.0.0.1:443' >&2\nexit 1".into()],
            vec![says(MENU)],
            vec!["retrying", "retrying", "succeeded"],
        ),
        // A try that did something counts for the whole step.
        (
            vec![then(&uses("Write"), &fails("It broke.")), fails(LIMIT)],
            vec![],
            vec!["retrying", "failed"],
        ),
        (
            vec![fails("It broke."), fails(LIMIT)],
            vec![says(MENU)],
            vec!["retrying", "retrying", "succeeded"],
        ),
    ] {
        let bench = Bench::new();
        let one = Program::claude(&bench.db, "first", Some("second"), &first);
        let never = second.is_empty();
        let second = if never { vec![says("Never.")] } else { second };
        let two = Program::claude(&bench.db, "second", None, &second);
        let workflow = menu(&bench.db, retry());
        go(&bench, &workflow, json!({})).await;
        assert_eq!(statuses(&bench.db, "r1"), statuses_are);
        assert_eq!(one.asked().len() + two.asked().len(), statuses_are.len());
        assert_eq!(two.asked().is_empty(), never);
    }

    // The second fails too: its reason counts, and nobody comes after it.
    let bench = Bench::new();
    let first = Program::claude(&bench.db, "first", Some("second"), &[fails(LIMIT)]);
    let second = Program::claude(&bench.db, "second", Some("third"), &[fails(LIMIT)]);
    let third = Program::claude(&bench.db, "third", Some("first"), &[says(MENU)]);
    let workflow = menu(&bench.db, retry());
    assert_eq!(go(&bench, &workflow, json!({})).await, RunStatus::Failed);
    assert_eq!(
        statuses(&bench.db, "r1"),
        ["retrying", "retrying", "failed"]
    );
    assert_eq!((first.asked().len(), second.asked().len()), (1, 2));
    assert_eq!(third.asked().len(), 0);
    let last = rows(&bench.db, "r1").pop().unwrap();
    assert_eq!(stood_in(&about(&last)).unwrap().by.id, "second");
}

#[tokio::test]
async fn both_count_for_the_limit_of_a_run_and_it_goes_on_with_the_second() {
    let bench = Bench::new();
    let first = Program::claude(&bench.db, "first", Some("second"), &[fails(LIMIT)]);
    let second = Program::claude(&bench.db, "second", None, &[says(MENU)]);
    let workflow = menu(&bench.db, json!({}));
    let ended = go(&bench, &workflow, json!({"maxAgentAttempts": 1})).await;
    assert_eq!(ended, RunStatus::Paused);
    assert_eq!((first.asked().len(), second.asked().len()), (1, 0));
    let execution = bench.db.get_run("r1").unwrap().unwrap().execution;
    let pause = execution.usage_pause.unwrap().id;
    let engine = bench.engine();
    let run = engine.continue_usage_run("r1", pause, Some(2));
    run.await.unwrap();
    // The first one is not asked again.
    assert_eq!((first.asked().len(), second.asked().len()), (1, 1));
    went_on(&bench.db, Why::PlanLimit, "First reached its limit");
}

#[tokio::test]
async fn questions_of_the_second_ai_come_back_to_it() {
    let bench = Bench::new();
    let question = "Before I write it:\n\n```orchevia-questions\n{\"questions\": [{\"question\": \"Which day?\"}]}\n```";
    let first = Program::claude(&bench.db, "first", Some("second"), &[fails(LIMIT)]);
    let second = Program::claude(
        &bench.db,
        "second",
        None,
        &["cat \"$at\"/question".into(), says(MENU)],
    );
    let line = json!({"type": "result", "is_error": false, "result": question});
    std::fs::write(second.dir.path().join("question"), line.to_string()).unwrap();
    let workflow = menu(&bench.db, json!({ "askQuestions": true }));
    assert_eq!(go(&bench, &workflow, json!({})).await, RunStatus::Paused);
    let row = rows(&bench.db, "r1").pop().unwrap();
    assert_eq!(row.status, "asking", "{row:#?}");
    let round = crate::questions::round_of(&row).unwrap();
    let answer = [crate::questions::Answer {
        id: round.items[0].id.clone(),
        choices: Vec::new(),
        text: "Monday".into(),
    }];
    let engine = bench.engine();
    let answered = engine.answer_questions("r1", row.id, &answer);
    answered.await.unwrap();
    assert_eq!((first.asked().len(), second.asked().len()), (1, 2));
    assert!(second.asked()[1].contains("Monday"));
    let last = rows(&bench.db, "r1").pop().unwrap();
    assert_eq!(last.stdout, MENU);
    assert!(stood_in(&about(&last)).is_some());
}

/// The step fails with the reason of the first and why the second is not asked.
async fn not_asked(
    bench: &Bench,
    workflow: &Workflow,
    options: Value,
    reason: &str,
    because: &str,
) {
    assert_eq!(go(bench, workflow, options).await, RunStatus::Failed);
    let row = rows(&bench.db, "r1").pop().unwrap();
    let wanted = format!("{reason}. Second was not asked instead. {because}");
    let told = row.error.clone().unwrap();
    assert!(told.starts_with(&wanted), "{told}");
    assert_eq!(about(&row)["noAnswer"]["notAsked"]["id"], "second");
}

#[tokio::test]
async fn nothing_leaves_this_computer_for_a_second_choice() {
    let bench = Bench::new();
    service(
        &bench.db,
        "first",
        "http://127.0.0.1:9/v1",
        json!({ "secondChoice": "second" }),
    );
    let second = Program::claude(&bench.db, "second", None, &[says(MENU)]);
    let mut workflow = menu(&bench.db, json!({}));
    let local = json!({ "mayLeave": "local" });
    set_own(&mut workflow, serde_json::from_value(local).unwrap());
    not_asked(&bench, &workflow, json!({}), "First cannot be reached", "").await;
    assert_eq!(second.asked().len(), 0);

    // One on this computer is asked.
    let bench = Bench::new();
    let body = "data: {\"choices\": [{\"delta\": {\"content\": \"Soup and bread.\"}, \"finish_reason\": \"stop\"}]}\n\ndata: [DONE]\n\n";
    let (base, served) = serve(&[("200 OK", body)]);
    service(
        &bench.db,
        "first",
        "http://127.0.0.1:9/v1",
        json!({ "secondChoice": "second" }),
    );
    service(&bench.db, "second", &base, json!({}));
    assert_eq!(go(&bench, &workflow, json!({})).await, RunStatus::Succeeded);
    went_on(&bench.db, Why::Unreachable, "First cannot be reached");
    assert!(served.join().unwrap()[0].contains(TASK));
}

#[tokio::test]
async fn private_words_are_hidden_from_the_second_ai_too() {
    let bench = Bench::new();
    let _first = Program::claude(&bench.db, "first", Some("second"), &[fails(LIMIT)]);
    // The first one opens files by itself, which the workflow allows.
    let second = Program::claude(&bench.db, "second", None, &[says("Dear Person 1")]);
    let mut workflow = menu(
        &bench.db,
        json!({"prompt": "Write to jan.peeters@example.com."}),
    );
    let hide = json!({ "mayLeave": "hide", "openFiles": true });
    set_own(&mut workflow, serde_json::from_value(hide).unwrap());
    assert_eq!(go(&bench, &workflow, json!({})).await, RunStatus::Succeeded);
    assert_eq!(second.asked().len(), 1);
    assert!(
        !second.asked()[0].contains("peeters"),
        "{}",
        second.asked()[0]
    );
}

#[tokio::test]
async fn a_second_one_that_cannot_do_this_step_is_named_with_the_reason() {
    // It works in its own system.
    let bench = Bench::new();
    let _first = Program::claude(&bench.db, "first", Some("second"), &[fails(LIMIT)]);
    let agent = json!({"connection": {"service": "a2a", "address": "http://127.0.0.1:9/",
        "sendsTo": "127.0.0.1"}});
    service(&bench.db, "second", "", agent);
    let workflow = menu(&bench.db, json!({}));
    let acts = "It works in its own system and could change things there.";
    not_asked(
        &bench,
        &workflow,
        json!({}),
        "First reached its limit",
        acts,
    )
    .await;

    // It is not here.
    let bench = Bench::new();
    let _first = Program::claude(&bench.db, "first", Some("second"), &[fails(LIMIT)]);
    save(
        &bench.db,
        "second",
        "claude",
        json!({"executable": "/nowhere/claude"}),
    );
    let gone = "The AI 'Second' needs '/nowhere/claude'";
    not_asked(
        &bench,
        &workflow,
        json!({}),
        "First reached its limit",
        gone,
    )
    .await;

    // It does not know the conversation of the group.
    let bench = Bench::new();
    let _first = Program::claude(&bench.db, "first", Some("second"), &[fails(LIMIT)]);
    let second = Program::claude(&bench.db, "second", None, &[says(MENU)]);
    let workflow = menu(&bench.db, json!({ "sessionGroup": "menu" }));
    let group = "This step goes on with a conversation that only the first AI knows.";
    not_asked(
        &bench,
        &workflow,
        json!({}),
        "First reached its limit",
        group,
    )
    .await;
    assert_eq!(second.asked().len(), 0);
}

#[tokio::test]
async fn an_agent_of_another_system_has_no_second_choice() {
    let bench = Bench::new();
    let agent = json!({"secondChoice": "second", "connection": {"service": "a2a",
        "address": "http://127.0.0.1:9/", "sendsTo": "127.0.0.1"}});
    service(&bench.db, "first", "", agent);
    let second = Program::claude(&bench.db, "second", None, &[says(MENU)]);
    let workflow = menu(&bench.db, json!({ "publishes": true }));
    assert_eq!(go(&bench, &workflow, json!({})).await, RunStatus::Failed);
    stayed(&bench.db, &second, "it can act");

    // One that only answers is like any other AI.
    let bench = Bench::new();
    let agent = json!({"secondChoice": "second", "connection": {"service": "a2a",
        "address": "http://127.0.0.1:9/", "sendsTo": "127.0.0.1", "answersOnly": true}});
    service(&bench.db, "first", "", agent);
    let _second = Program::claude(&bench.db, "second", None, &[says(MENU)]);
    let workflow = menu(&bench.db, json!({}));
    assert_eq!(go(&bench, &workflow, json!({})).await, RunStatus::Succeeded);
    went_on(&bench.db, Why::Unreachable, "First cannot be reached");
}

#[tokio::test]
async fn a_rehearsal_holds_the_second_ai_to_reading_and_a_dry_run_asks_nobody() {
    let bench = Bench::new();
    let first = Program::claude(&bench.db, "first", Some("second"), &[fails(LIMIT)]);
    let second = Program::claude(&bench.db, "second", None, &[says(MENU)]);
    let workflow = menu(&bench.db, json!({}));
    assert_eq!(
        go(&bench, &workflow, json!({"rehearsal": true})).await,
        RunStatus::Succeeded
    );
    went_on(&bench.db, Why::PlanLimit, "First reached its limit");
    let args = second.args();
    assert!(args.contains("--tools") && !args.contains("Bash"), "{args}");

    let sample = |text: &str| json!([{"status": "failed", "stdout": text}]);
    let options = json!({"dryRun": true, "fixtures": {"think": sample(LIMIT)}});
    bench.run(&workflow, "r2", "", options).await;
    assert_eq!((first.asked().len(), second.asked().len()), (1, 1));

    // A program that cannot be held to reading only shows the step.
    let bench = Bench::new();
    let _first = Program::claude(&bench.db, "first", Some("second"), &[fails(LIMIT)]);
    let second = Program::new(
        &bench.db,
        "second",
        "gemini",
        json!({}),
        &["echo Soup".into()],
    );
    go(&bench, &workflow, json!({"rehearsal": true})).await;
    assert_eq!(second.asked().len(), 0);
    let last = rows(&bench.db, "r1").pop().unwrap();
    assert!(about(&last)["rehearsed"].is_object(), "{last:#?}");
}

async fn until(what: &str, ready: impl Fn() -> bool) {
    for _ in 0..400 {
        if ready() {
            return;
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    panic!("{what} did not come");
}

#[tokio::test]
async fn stopping_the_run_stops_the_second_ai() {
    let bench = Bench::new();
    let first = Program::claude(&bench.db, "first", Some("second"), &[fails(LIMIT)]);
    let holds = format!(
        "i=0; while [ ! -e \"$at\"/go ] && [ $i -lt 300 ]; do sleep 0.1; i=$((i+1)); done\n{}",
        says(MENU)
    );
    let second = Program::claude(&bench.db, "second", None, &[holds]);
    let workflow = menu(&bench.db, json!({}));
    let run = go(&bench, &workflow, json!({}));
    let stop = async {
        until("the second AI", || second.asked().len() == 1).await;
        // Who works now is known before it ends.
        let now = rows(&bench.db, "r1").pop().unwrap();
        assert_eq!(now.status, "running");
        assert_eq!(stood_in(&about(&now)).unwrap().by.id, "second");
        assert!(bench.engine().cancel_run("r1").unwrap());
    };
    let (ended, ()) = tokio::join!(run, stop);
    second.go();
    assert_eq!(ended, RunStatus::Cancelled);
    assert_eq!(statuses(&bench.db, "r1"), ["retrying", "cancelled"]);
    assert_eq!((first.asked().len(), second.asked().len()), (1, 1));
}

#[tokio::test]
async fn a_new_run_after_a_failure_asks_the_first_ai_again() {
    let bench = Bench::new();
    let first = Program::claude(
        &bench.db,
        "first",
        Some("second"),
        &[fails(LIMIT), says(MENU)],
    );
    let second = Program::claude(&bench.db, "second", None, &[fails("It broke.")]);
    let workflow = menu(&bench.db, json!({}));
    assert_eq!(go(&bench, &workflow, json!({})).await, RunStatus::Failed);
    let engine = bench.engine();
    engine.go_on("r1", "r2", false, None, "r2").unwrap();
    engine.execute(workflow, "r2".into()).await;
    assert_eq!((first.asked().len(), second.asked().len()), (2, 1));
    let last = rows(&bench.db, "r2").pop().unwrap();
    assert_eq!(
        (last.status.as_str(), last.stdout.as_str()),
        ("succeeded", MENU)
    );
    assert!(stood_in(&about(&last)).is_none());
}

#[tokio::test]
async fn an_answer_of_the_second_ai_is_checked_but_not_by_itself() {
    let fine = "I looked at it.\n\n```orchevia-opinion\n{\"points\": [{\"says\": \"agrees\", \"words\": \"Soup and bread.\", \"why\": \"It is Monday.\", \"quote\": \"the menu of Monday\"}]}\n```";
    let line = json!({"type": "result", "is_error": false, "result": fine}).to_string();
    let bench = Bench::new();
    let _first = Program::claude(&bench.db, "first", Some("second"), &[fails(LIMIT)]);
    let second = Program::claude(&bench.db, "second", None, &[says(MENU)]);
    let third = Program::claude(&bench.db, "third", None, &["cat \"$at\"/opinion".into()]);
    std::fs::write(third.dir.path().join("opinion"), format!("{line}\n")).unwrap();
    let workflow = menu(
        &bench.db,
        json!({"secondOpinion": {"by": ["second", "third"]}}),
    );
    assert_eq!(go(&bench, &workflow, json!({})).await, RunStatus::Succeeded);
    assert_eq!((second.asked().len(), third.asked().len()), (1, 1));
    let last = rows(&bench.db, "r1").pop().unwrap();
    let found = crate::second_opinion::opinions_in(&about(&last)).unwrap();
    assert_eq!(found.writer, "Second");
    use crate::second_opinion::State;
    assert_eq!(found.by[0].state, State::NoAnswer);
    assert!(found.by[0].problem.contains("wrote this answer itself"));
    assert_eq!(found.by[1].state, State::Checked, "{found:#?}");
    assert!(stood_in(&about(&last)).is_some());

    // An AI that checks has no second choice itself.
    let bench = Bench::new();
    let _first = Program::claude(&bench.db, "first", None, &[says(MENU)]);
    let _checks = Program::claude(&bench.db, "second", Some("third"), &[fails(LIMIT)]);
    let third = Program::claude(&bench.db, "third", None, &[says(MENU)]);
    let workflow = menu(&bench.db, json!({"secondOpinion": {"by": ["second"]}}));
    assert_eq!(go(&bench, &workflow, json!({})).await, RunStatus::Succeeded);
    assert_eq!(third.asked().len(), 0);
}

/// The run stopped while its answer was checked. A new one takes the answer over
/// as long as the AI that really wrote it is the same.
#[tokio::test]
async fn an_answer_is_taken_over_only_while_its_writer_is_the_same() {
    let fine = "I looked at it.\n\n```orchevia-opinion\n{\"points\": [{\"says\": \"agrees\", \"words\": \"Soup and bread.\", \"why\": \"It is Monday.\", \"quote\": \"the menu of Monday\"}]}\n```";
    let line = json!({"type": "result", "is_error": false, "result": fine}).to_string();
    for (change, asked) in [("nothing", 1), ("first", 1), ("second", 2), ("choice", 2)] {
        let bench = Bench::new();
        let _first = Program::claude(&bench.db, "first", Some("second"), &[fails(LIMIT)]);
        let second = Program::claude(&bench.db, "second", None, &[says(MENU)]);
        let other = Program::claude(&bench.db, "other", None, &[says(MENU)]);
        let third = Program::claude(&bench.db, "third", None, &["cat \"$at\"/opinion".into()]);
        std::fs::write(third.dir.path().join("opinion"), format!("{line}\n")).unwrap();
        let workflow = menu(&bench.db, json!({"secondOpinion": {"by": ["third"]}}));
        assert_eq!(go(&bench, &workflow, json!({})).await, RunStatus::Succeeded);
        let written = rows(&bench.db, "r1");
        let written = written.iter().find(|row| row.status == "checked").unwrap();
        {
            let conn = bench.db.connection().unwrap();
            conn.execute("DELETE FROM node_results WHERE id > ?1", [written.id])
                .unwrap();
            conn.execute("UPDATE runs SET status = 'failed'", [])
                .unwrap();
        }

        let save = |id: &str, edit: &dyn Fn(&mut crate::agents::AgentProfile)| {
            let mut profile = bench.db.get_agent_profile(id).unwrap().unwrap();
            edit(&mut profile);
            bench.db.upsert_agent_profile(&profile).unwrap();
        };
        match change {
            "first" => save("first", &|one| one.model = Some("large".into())),
            "second" => save("second", &|one| one.model = Some("large".into())),
            "choice" => save("first", &|one| one.second_choice = Some("other".into())),
            _ => {}
        }
        let engine = bench.engine();
        engine.go_on("r1", "r2", false, None, "r2").unwrap();
        engine.execute(workflow, "r2".into()).await;
        let calls = second.asked().len() + other.asked().len();
        assert_eq!(calls, asked, "{change}");
        let last = rows(&bench.db, "r2").pop().unwrap();
        assert_eq!(last.status, "succeeded", "{change}");
        let by = stood_in(&about(&last)).unwrap().by.id;
        let expected = if change == "choice" {
            "other"
        } else {
            "second"
        };
        assert_eq!(by, expected, "{change}");
    }
}

#[tokio::test]
async fn the_proof_page_the_costs_and_the_terminal_name_the_second_ai() {
    let bench = Bench::new();
    let _first = Program::claude(&bench.db, "first", Some("second"), &[fails(LIMIT)]);
    let _second = Program::claude(&bench.db, "second", None, &[says(MENU)]);
    let workflow = menu(&bench.db, json!({}));
    assert_eq!(go(&bench, &workflow, json!({})).await, RunStatus::Succeeded);

    let evidence = of_run(&bench.db, "r1").unwrap();
    let instead = &evidence.instead[..];
    assert_eq!(instead.len(), 1);
    assert_eq!(
        (
            instead[0].why,
            instead[0].first.as_str(),
            instead[0].by.as_str()
        ),
        (Why::PlanLimit, "First", "Second")
    );
    let lines = crate::terminal::summary::Progress::default().news(&bench.db, "r1", &workflow);
    let goes_on = "think: First reached its limit, so the step goes on with Second.";
    assert!(lines.iter().any(|line| line == goes_on), "{lines:?}");

    let used = crate::usage::usage_summary(&bench.db, &Default::default()).unwrap();
    let by = |id: &str| {
        let found = used
            .by_profile
            .iter()
            .find(|one| one.profile_id.as_deref() == Some(id));
        found.map_or(0, |one| one.agent_attempts)
    };
    assert_eq!((by("first"), by("second")), (1, 1));
}

#[tokio::test]
async fn the_check_before_a_start_says_who_does_the_step() {
    use crate::preflight::{Depth, Severity, StartedBy};
    let bench = Bench::new();
    let notes = |workflow: &Workflow| {
        let form = HashMap::new();
        let by = StartedBy::Person(&form);
        let report = crate::preflight::check(&bench.db, workflow, by, Depth::Quiet);
        let mut found = report.findings;
        found.retain(|one| one.code == "ai-second-choice" || one.severity == Severity::Stops);
        found
    };
    let gone = json!({"executable": "/nowhere/claude", "secondChoice": "second"});
    save(&bench.db, "first", "claude", gone);
    let _second = Program::claude(&bench.db, "second", None, &[says(MENU)]);
    let workflow = menu(&bench.db, json!({}));
    let found = notes(&workflow);
    assert_eq!(found.len(), 1, "{found:#?}");
    assert_eq!(found[0].severity, Severity::Fine);
    assert_eq!(
        found[0].problem,
        "First is not installed on this computer, so Second does this step."
    );

    // What may leave counts together with that of the workflow above it.
    let mut above = flow(
        "above",
        vec![step("below", "workflow", json!({ "workflowId": "w" }))],
    );
    let local = json!({ "mayLeave": "local" });
    set_own(&mut above, serde_json::from_value(local).unwrap());
    bench.db.upsert_workflow(&above).unwrap();
    let found = notes(&above);
    let said: Vec<&str> = found.iter().map(|one| one.problem.as_str()).collect();
    assert!(
        said.iter().any(|one| one.contains("was not found")),
        "{said:#?}"
    );
    assert!(
        !said.iter().any(|one| one.contains("so Second does")),
        "{said:#?}"
    );

    // Also when a workflow between them is the strict one.
    let steps = |id: &str| vec![step("below", "workflow", json!({ "workflowId": id }))];
    let mut between = flow("between", steps("w"));
    let local = json!({ "mayLeave": "local" });
    set_own(&mut between, serde_json::from_value(local).unwrap());
    bench.db.upsert_workflow(&between).unwrap();
    let top = flow("top", steps("between"));
    bench.db.upsert_workflow(&top).unwrap();
    let found = notes(&top);
    let said: Vec<&str> = found.iter().map(|one| one.problem.as_str()).collect();
    assert!(
        !said.iter().any(|one| one.contains("so Second does")),
        "{said:#?}"
    );
    let start = bench.engine().start_run(&top, "deep", &HashMap::new());
    let refused = start.unwrap_err().to_string();
    assert!(refused.contains("step 'think'"), "{refused}");
    assert!(refused.contains("outside this computer"), "{refused}");

    // And with that of the runs in its memory.
    let memory = bench.db.ensure_memory("Guests").unwrap();
    let local = serde_json::from_value(json!({ "mayLeave": "local" })).unwrap();
    bench.db.tighten_memory(&memory.id, &local).unwrap();
    let id = &memory.id;
    let noted = bench
        .db
        .add_memory_entry(id, None, "w", "succeeded", "Notes");
    noted.unwrap();
    let mut remembers = workflow.clone();
    remembers.defaults = Some(serde_json::from_value(json!({ "memory": "Guests" })).unwrap());
    let found = notes(&remembers);
    assert!(
        !found
            .iter()
            .any(|one| one.problem.contains("so Second does")),
        "{found:#?}"
    );

    // The second one cannot do this step, which is good to know before.
    let _first = Program::claude(&bench.db, "first", Some("second"), &[says(MENU)]);
    let workflow = menu(&bench.db, json!({ "sessionGroup": "menu" }));
    let found = notes(&workflow);
    assert_eq!(found.len(), 1, "{found:#?}");
    assert!(found[0]
        .problem
        .starts_with("If First does not answer, Second is not asked for this step."));
}

#[tokio::test]
async fn a_second_choice_counts_for_what_a_workflow_may_do() {
    let bench = Bench::new();
    let _first = Program::claude(&bench.db, "first", Some("second"), &[says(MENU)]);
    let full = json!({ "permissionLevel": "fullAccess" });
    let _second = Program::new(&bench.db, "second", "claude", full, &[says(MENU)]);
    let workflow = menu(&bench.db, json!({}));
    let rights = crate::standing::rights(&bench.db, std::iter::once(&workflow)).unwrap();
    assert!(rights.contains_key("ai second"), "{:?}", rights.keys());
    let profiles = bench.db.list_effective_agent_profiles().unwrap();
    let risks = crate::trust::workflow_risks_with_profiles(&workflow, &profiles);
    assert!(risks.contains(&crate::trust::RiskCategory::FullAccessAgent));

    // An approval that covers what comes after it looks at both.
    let answers = json!({"connection": {"service": "ollama", "address": "http://127.0.0.1:9/v1"}});
    service(&bench.db, "first", "http://127.0.0.1:9/v1", answers.clone());
    assert!(!crate::no_answer::may_change(&bench.db, &workflow.nodes[1]));
    let mut both = answers;
    both["secondChoice"] = json!("second");
    service(&bench.db, "first", "http://127.0.0.1:9/v1", both);
    assert!(!crate::no_answer::may_change(&bench.db, &workflow.nodes[1]));
    // Nobody can hold a program of the person's own to reading.
    save(&bench.db, "second", "custom", json!({"executable": "true"}));
    assert!(crate::no_answer::may_change(&bench.db, &workflow.nodes[1]));

    // Without the AI the choice is gone, and nothing else of the first changes.
    let before = bench.db.get_agent_profile("first").unwrap().unwrap();
    assert!(bench.db.delete_agent_profile("second").unwrap());
    let after = bench.db.get_agent_profile("first").unwrap().unwrap();
    assert_eq!(after.second_choice, None);
    let mut same = before;
    same.second_choice = None;
    assert_eq!(after, same);
}
