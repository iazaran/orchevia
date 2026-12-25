//! Rehearsals through the engine: what really happens and what is only shown.

use crate::agents::AgentProfile;
use crate::db::{RunStatus, SqliteDb, StoredNodeResult, StoredRun};
use crate::engine::{CancellationRegistry, Engine};
use crate::run_controls::RunOptions;
use crate::workflow::Workflow;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::os::unix::fs::PermissionsExt;
use std::sync::Arc;

struct Bench {
    dir: tempfile::TempDir,
    db: Arc<SqliteDb>,
}

impl Bench {
    fn new() -> Self {
        Self {
            dir: tempfile::tempdir().expect("dir"),
            db: Arc::new(SqliteDb::open_in_memory().expect("db")),
        }
    }

    fn folder(&self) -> String {
        self.dir.path().to_string_lossy().into_owned()
    }

    fn workflow(&self, id: &str, steps: Vec<Value>) -> Workflow {
        let mut nodes = vec![json!({"id": "start", "type": "start", "config": {}})];
        nodes.extend(steps);
        nodes.push(json!({"id": "end", "type": "end", "config": {}}));
        for node in &mut nodes {
            node["position"] = json!({"x": 0, "y": 0});
        }
        let edges: Vec<Value> = nodes
            .windows(2)
            .enumerate()
            .map(|(i, pair)| json!({"id": format!("e{i}"), "source": pair[0]["id"], "target": pair[1]["id"]}))
            .collect();
        let workflow: Workflow = serde_json::from_value(json!({
            "schemaVersion": crate::CURRENT_SCHEMA_VERSION, "id": id, "name": id,
            "defaults": {"repoDir": self.folder()},
            "nodes": nodes, "edges": edges,
        }))
        .expect("workflow");
        self.db.upsert_workflow(&workflow).expect("saved");
        workflow
    }

    async fn rehearse(&self, workflow: &Workflow) -> StoredRun {
        let options = RunOptions {
            rehearsal: true,
            ..RunOptions::default()
        };
        let engine = Engine::new(Arc::clone(&self.db), CancellationRegistry::default());
        engine
            .start_run_with_options(workflow, "r", &HashMap::new(), &options)
            .expect("start");
        engine.execute(workflow.clone(), "r".into()).await;
        self.db.get_run("r").expect("read").expect("run")
    }

    fn row(&self, run: &str, step: &str) -> StoredNodeResult {
        let rows = self.db.list_node_results(run).expect("rows");
        rows.into_iter()
            .rev()
            .find(|row| row.node_id == step)
            .unwrap_or_else(|| panic!("no result of {step}"))
    }

    fn would(&self, step: &str) -> Value {
        let about: Value =
            serde_json::from_str(&self.row("r", step).structured_json).expect("json");
        about["rehearsed"].clone()
    }

    /// An AI tool that writes down how it was called and what it was asked.
    fn ai(&self, adapter: &str) -> AgentProfile {
        // `can_only_read` knows this name of a folder in tests.
        let programs = self.dir.path().join("stand-in");
        std::fs::create_dir_all(&programs).expect("programs");
        let cli = programs.join(adapter);
        let folder = self.folder();
        let answer = json!({"type": "result", "is_error": false, "result": "An idea"});
        std::fs::write(
            &cli,
            format!("#!/bin/sh\necho \"$@\" > '{folder}/{adapter}.args'\ncat > '{folder}/{adapter}.prompt'\necho '{answer}'\n"),
        )
        .expect("cli");
        std::fs::set_permissions(&cli, std::fs::Permissions::from_mode(0o755)).expect("mode");
        let profile: AgentProfile = serde_json::from_value(json!({
            "id": adapter, "name": adapter, "adapter": adapter, "executable": cli,
            "permissionLevel": if adapter == "claude" { "fullAccess" } else { "cliSettings" },
        }))
        .expect("profile");
        self.db.upsert_agent_profile(&profile).expect("saved");
        profile
    }

    fn file(&self, name: &str) -> String {
        std::fs::read_to_string(self.dir.path().join(name)).unwrap_or_default()
    }
}

#[tokio::test]
async fn it_reads_and_thinks_but_sends_and_changes_nothing() {
    let bench = Bench::new();
    bench.ai("claude");
    let folder = bench.folder();
    std::fs::write(bench.dir.path().join("notes.txt"), "Two orders").expect("notes");
    let notes = format!("{folder}/notes.txt");
    let workflow = bench.workflow(
        "w",
        vec![
            json!({"id": "read", "type": "command", "config": {"executable": "cat", "args": [notes]}}),
            json!({"id": "think", "type": "agent",
                "config": {"agentProfileId": "claude", "prompt": "Sum up {{node.read}}"}}),
            json!({"id": "write", "label": "Write it", "type": "command",
                "config": {"executable": "sh", "args": ["-c", "echo x > made", "sh", "{{node.think}}"]}}),
            json!({"id": "ok", "type": "approval", "config": {"message": "Send {{node.think}}?"}}),
            json!({"id": "pause", "type": "wait", "config": {"waitSecs": 3600}}),
            json!({"id": "post", "label": "Post it", "type": "http", "config": {"http": {
                "method": "post", "url": "https://nowhere.invalid/posts",
                "auth": {"type": "bearer", "key": "Not saved"},
                "body": {"type": "json", "text": "{\"text\": \"{{node.think}}\"}"}}}}),
            json!({"id": "pick", "type": "data", "config": {"data": {"source": "{{node.post}}", "changes": [{"op": "first", "count": 1}]}}}),
            json!({"id": "tell", "type": "message", "config":
                {"subject": "News", "message": "{{node.think}} {{node.post}}", "sendTo": "gone"}}),
        ],
    );
    let run = bench.rehearse(&workflow).await;
    let rows = bench.db.list_node_results("r").expect("rows");
    assert_eq!(run.status, RunStatus::Succeeded, "{rows:#?}");

    // Really done.
    assert_eq!(bench.row("r", "read").stdout, "Two orders");
    assert_eq!(bench.row("r", "think").stdout.trim(), "An idea");
    let args = bench.file("claude.args");
    assert!(
        args.contains("--tools Read,Glob,Grep,WebSearch,WebFetch"),
        "{args}"
    );
    assert!(!args.contains("bypassPermissions"), "{args}");
    let prompt = bench.file("claude.prompt");
    assert!(prompt.contains("Sum up Two orders"), "{prompt}");
    assert!(prompt.contains("This is a rehearsal"), "{prompt}");

    // Only shown.
    assert!(!bench.dir.path().join("made").exists());
    assert_eq!(bench.would("write")["reason"], "changes");
    let command = bench.would("write")["text"].to_string();
    assert!(
        command.contains("echo x > made") && command.contains("An idea"),
        "{command}"
    );
    assert_eq!(bench.would("ok")["text"], "Send An idea?");
    assert_eq!(bench.row("r", "ok").status, "approved");
    assert_eq!(bench.would("pause")["what"], "Wait 1 hour");
    assert_eq!(
        bench.would("post")["what"],
        "POST https://nowhere.invalid/posts"
    );
    assert_eq!(bench.would("post")["text"], "{\"text\": \"An idea\"}");
    assert_eq!(bench.would("pick")["reason"], "depends");
    assert_eq!(bench.would("tell")["reason"], "sends");
    assert_eq!(
        bench.would("tell")["text"],
        "An idea (Only a real run knows the answer of “Post it”.)"
    );
    assert!(bench
        .db
        .list_notifications(10, false)
        .expect("inbox")
        .is_empty());
}

#[tokio::test]
async fn a_git_step_takes_the_branch_of_the_workflow_when_it_has_none() {
    let cases: Value =
        serde_json::from_str(include_str!("../../../src/test/rehearsal.json")).unwrap();
    for case in cases["branches"].as_array().unwrap() {
        let bench = Bench::new();
        let step = json!({"id": "git", "type": "git", "config": {"gitOp": case["gitOp"]}});
        let mut workflow = bench.workflow("w", vec![step]);
        let defaults = json!({"repoDir": bench.folder(), "branch": case["branch"]});
        workflow.defaults = serde_json::from_value(defaults).unwrap();
        bench.db.upsert_workflow(&workflow).unwrap();
        bench.rehearse(&workflow).await;
        assert_eq!(bench.would("git")["what"], case["what"], "{}", case["name"]);
    }
}

#[tokio::test]
async fn an_ai_program_that_cannot_only_read_is_not_started() {
    let bench = Bench::new();
    bench.ai("gemini");
    let ask = json!({"id": "ask", "type": "agent",
        "config": {"agentProfileId": "gemini", "prompt": "Tidy up"}});
    let run = bench.rehearse(&bench.workflow("w", vec![ask])).await;
    assert_eq!(run.status, RunStatus::Succeeded);
    assert_eq!(bench.would("ask")["reason"], "program");
    assert_eq!(bench.would("ask")["text"], "Tidy up");
    assert_eq!(bench.file("gemini.args"), "");
    assert_eq!(run.execution.consumed_agent_attempts, 0);
}

#[tokio::test]
async fn the_workflows_it_runs_are_rehearsed_too() {
    let bench = Bench::new();
    let write = json!({"id": "write", "type": "command",
        "config": {"executable": "touch", "args": ["made"]}});
    bench.workflow("child", vec![write]);
    let call = json!({"id": "call", "type": "workflow", "config": {"workflowId": "child"}});
    let run = bench.rehearse(&bench.workflow("top", vec![call])).await;
    assert_eq!(run.status, RunStatus::Succeeded);
    assert!(!bench.dir.path().join("made").exists());
    let below = bench.db.list_all_runs().expect("runs");
    let child = below
        .iter()
        .find(|r| r.workflow_id == "child")
        .expect("child");
    assert!(child.execution.options.rehearsal);
    assert!(bench
        .row(&child.id, "write")
        .structured_json
        .contains("\"changes\""));
}

#[tokio::test]
async fn it_takes_no_new_items_and_makes_no_memory() {
    let bench = Bench::new();
    let news = json!({"id": "news", "type": "data", "config": {"data": {
        "source": "[\"a\", \"b\"]", "changes": [{"op": "new"}]}}});
    let mut workflow = bench.workflow("w", vec![news]);
    workflow.defaults.as_mut().expect("defaults").memory = Some("Diary".into());
    bench.db.upsert_workflow(&workflow).expect("saved");
    let run = bench.rehearse(&workflow).await;
    let row = bench.row("r", "news");
    assert_eq!(run.status, RunStatus::Succeeded, "{row:?}");
    assert!(row.stdout.contains('a'), "{row:?}");
    assert!(bench
        .db
        .seen_items("w", "news", "other")
        .expect("seen")
        .is_empty());
    assert!(bench.db.list_memories().expect("memories").is_empty());
}

#[tokio::test]
async fn what_would_fail_fails_and_both_kinds_of_tests_exclude_each_other() {
    let bench = Bench::new();
    let empty = json!({"id": "tell", "type": "message", "config": {"message": "{{node.quiet}}"}});
    let quiet = json!({"id": "quiet", "type": "command",
        "config": {"executable": "sh", "args": ["-c", "true"], "onlyReads": true}});
    let workflow = bench.workflow("w", vec![quiet, empty]);
    let run = bench.rehearse(&workflow).await;
    assert_eq!(run.status, RunStatus::Failed);
    let both = RunOptions {
        rehearsal: true,
        dry_run: true,
        ..RunOptions::default()
    };
    assert!(both.validate(&workflow).is_err());
}

#[tokio::test]
async fn values_that_turn_reading_into_something_else_are_noticed() {
    let bench = Bench::new();
    let folder = bench.folder();
    let mut workflow = bench.workflow(
        "w",
        vec![
            json!({"id": "words", "type": "command",
                "config": {"executable": "echo", "args": [format!("--output={folder}/made")]}}),
            json!({"id": "diff", "type": "command",
                "config": {"executable": "git", "args": ["log", "{{node.words}}"]}}),
            json!({"id": "look", "type": "http",
                "config": {"http": {"method": "get", "url": "https://nowhere.invalid/{{input.what}}"}}}),
        ],
    );
    workflow.inputs = serde_json::from_value(json!([{"name": "what", "default": "sendMessage"}]))
        .expect("inputs");
    bench.db.upsert_workflow(&workflow).expect("saved");
    let run = bench.rehearse(&workflow).await;
    assert_eq!(run.status, RunStatus::Succeeded);
    assert_eq!(bench.would("diff")["reason"], "changes");
    assert_eq!(bench.would("look")["reason"], "sends");
    assert!(!bench.dir.path().join("made").exists());
}

#[tokio::test]
async fn a_condition_nobody_can_answer_takes_the_way_that_leads_on() {
    let bench = Bench::new();
    let mut workflow = bench.workflow(
        "w",
        vec![
            json!({"id": "post", "type": "http", "config": {"http": {
                "method": "post", "url": "https://nowhere.invalid/posts"}}}),
            json!({"id": "fine", "type": "condition", "config": {"condition": {
                "logic": "and", "clauses": [{"left": "node.post.output", "op": "equals", "right": "ok"}]}}}),
            json!({"id": "say", "type": "command", "config": {"executable": "echo", "args": ["done"]}}),
        ],
    );
    for node in &mut workflow.nodes {
        node.config.max_visits = Some(3);
    }
    for edge in &mut workflow.edges {
        if edge.source == "fine" {
            edge.label = Some("true".into());
        }
    }
    let again: crate::workflow::Edge = serde_json::from_value(
        json!({"id": "again", "source": "fine", "target": "post", "label": "false"}),
    )
    .expect("edge");
    workflow.edges.push(again);
    bench.db.upsert_workflow(&workflow).expect("saved");
    let run = bench.rehearse(&workflow).await;
    let rows = bench.db.list_node_results("r").expect("rows");
    assert_eq!(run.status, RunStatus::Succeeded, "{rows:#?}");
    assert_eq!(bench.row("r", "fine").stdout, "true");
    assert_eq!(bench.would("fine")["reason"], "depends");
    assert_eq!(bench.row("r", "say").stdout.trim(), "done");
}

#[tokio::test]
async fn what_a_workflow_below_does_not_know_is_unknown_above_too() {
    let bench = Bench::new();
    let write = json!({"id": "write", "type": "command",
        "config": {"executable": "touch", "args": ["made"]}});
    bench.workflow("child", vec![write]);
    let call = json!({"id": "call", "type": "workflow", "config": {"workflowId": "child"}});
    let use_it = json!({"id": "use", "type": "command",
        "config": {"executable": "echo", "args": ["{{node.call}}"]}});
    let top = bench.workflow("top", vec![call, use_it]);
    let run = bench.rehearse(&top).await;
    assert_eq!(run.status, RunStatus::Succeeded);
    let row = bench.row("r", "call");
    assert!(crate::rehearsal::has_no_answer(&row), "{row:?}");
    let progress = crate::nested::progress_of(&row).expect("progress");
    assert_eq!(progress.results[0].held_back, 1);
    assert_eq!(bench.would("use")["reason"], "depends");
}

#[tokio::test]
async fn a_step_that_is_only_shown_needs_nothing_and_leaves_nothing() {
    let bench = Bench::new();
    bench.ai("claude");
    bench.ai("gemini");
    let root = bench.dir.path().join("work");
    bench
        .db
        .set_setting(
            crate::workspace::WORKSPACE_ROOT_SETTING,
            &root.to_string_lossy(),
        )
        .expect("root");
    let ask = |id: &str| {
        json!({"id": id, "type": "agent",
        "config": {"agentProfileId": id, "prompt": "Hi"}})
    };
    let script = json!({"id": "script", "type": "command", "config": {"scriptFile": "/gone/x.sh"}});
    let mut workflow = bench.workflow("w", vec![ask("claude"), script, ask("gemini")]);
    workflow.defaults = None;
    // The one attempt goes to the AI that is really asked.
    workflow.limits = serde_json::from_value(json!({"maxAgentAttempts": 1})).expect("limits");
    bench.db.upsert_workflow(&workflow).expect("saved");
    let run = bench.rehearse(&workflow).await;
    let rows = bench.db.list_node_results("r").expect("rows");
    assert_eq!(run.status, RunStatus::Succeeded, "{rows:#?}");
    assert_eq!(bench.would("gemini")["reason"], "program");
    let folder = run.execution.workspace.expect("folder");
    assert!(!std::path::Path::new(&folder).exists());
    // An empty folder that was there before is the person's.
    std::fs::create_dir_all(&folder).expect("folder");
    bench.db.delete_run("r").expect("deleted");
    bench.rehearse(&workflow).await;
    assert!(std::path::Path::new(&folder).exists());
}

#[tokio::test]
async fn only_what_was_rehearsed_runs_for_real() {
    let bench = Bench::new();
    let say = |words: &str| {
        json!({"id": "say", "type": "command",
            "config": {"executable": "echo", "args": [words]}})
    };
    let below = bench.workflow("below", vec![say("hi")]);
    bench.db.upsert_workflow(&below).expect("saved");
    let step = json!({"id": "go", "type": "workflow", "config": {"workflowId": "below"}});
    let top = bench.workflow("w", vec![step]);
    bench.db.upsert_workflow(&top).expect("saved");
    bench.rehearse(&top).await;
    let engine = Engine::new(Arc::clone(&bench.db), CancellationRegistry::default());
    let start = |rehearsal: &str, workflow: &Workflow, id: &str| {
        let options = RunOptions::default();
        engine.start_rehearsed(workflow, id, &HashMap::new(), &options, rehearsal)
    };
    start("r", &top, "one").expect("the same");
    // Saved again without a change.
    bench.db.upsert_workflow(&below).expect("saved");
    start("r", &top, "two").expect("still the same");
    let mut other = top.clone();
    other.name = "Another".into();
    assert!(start("r", &other, "three").is_err());
    assert!(start("gone", &top, "four").is_err());
    let changed = bench.workflow("below", vec![say("something else")]);
    bench.db.upsert_workflow(&changed).expect("saved");
    assert!(start("r", &top, "five").is_err());
    assert!(bench.db.get_run("five").expect("read").is_none());
}

#[tokio::test]
async fn it_tells_nobody_and_a_stopped_one_is_not_remembered() {
    let bench = Bench::new();
    let profile = bench.ai("claude");
    let question = json!({"type": "result", "is_error": false, "result":
        "```orchevia-questions\n{\"questions\":[{\"id\":\"a\",\"header\":\"A\",\"question\":\"Which?\"}]}\n```"});
    std::fs::write(
        profile.executable.expect("cli"),
        format!("#!/bin/sh\ncat > /dev/null\ncat <<'END'\n{question}\nEND\n"),
    )
    .expect("cli");
    let ask = json!({"id": "ask", "type": "agent",
        "config": {"agentProfileId": "claude", "prompt": "Hi", "askQuestions": true}});
    let mut workflow = bench.workflow("w", vec![ask]);
    workflow.defaults.as_mut().expect("defaults").memory = Some("Diary".into());
    bench.db.upsert_workflow(&workflow).expect("saved");
    let diary = bench.db.ensure_memory("Diary").expect("memory");
    let run = bench.rehearse(&workflow).await;
    assert_eq!(run.status, RunStatus::Paused, "{:?}", bench.row("r", "ask"));
    assert!(run.execution.memory.is_some());
    assert!(bench
        .db
        .list_notifications(10, false)
        .expect("inbox")
        .is_empty());
    bench
        .db
        .finish_run("r", RunStatus::Failed)
        .expect("stopped");
    crate::run_memory::record_interrupted_run(&bench.db, "r").expect("looked at");
    assert!(bench
        .db
        .list_memory_entries(&diary.id)
        .expect("entries")
        .is_empty());
}

#[tokio::test]
async fn feedback_is_checked_by_an_ai_that_only_reads() {
    let bench = Bench::new();
    bench.ai("claude");
    let ask = json!({"id": "ask", "type": "agent",
        "config": {"agentProfileId": "claude", "prompt": "Hi"}});
    let workflow = bench.workflow("w", vec![ask]);
    let options = RunOptions {
        rehearsal: true,
        ..RunOptions::default()
    };
    let engine = Engine::new(Arc::clone(&bench.db), CancellationRegistry::default());
    engine
        .start_run_with_options(&workflow, "r", &HashMap::new(), &options)
        .expect("start");
    for (step, text) in [("start", ""), ("ask", "An idea")] {
        bench
            .db
            .record_node_result(crate::db::NewNodeResult {
                stdout: text,
                ..crate::db::NewNodeResult::simple("r", step, "succeeded", Some(0), None)
            })
            .expect("row");
    }
    engine
        .submit_feedback("r", "ask", None, "Shorter, please.")
        .expect("feedback");
    engine.execute(workflow, "r".into()).await;
    let args = bench.file("claude.args");
    assert!(args.contains("--safe-mode"), "{args}");
    assert!(!args.contains("bypassPermissions"), "{args}");
    let prompt = bench.file("claude.prompt");
    assert!(prompt.contains("This is a rehearsal"), "{prompt}");
}
