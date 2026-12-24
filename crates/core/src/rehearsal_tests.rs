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
        let cli = self.dir.path().join(adapter);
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
