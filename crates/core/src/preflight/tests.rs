//! The check against real folders, programs and small servers of this
//! computer. Nothing here uses the network.

use super::*;
use crate::plain_steps_tests::{flow, serve, step, Bench};
use serde_json::{json, Value};
use std::net::TcpListener;

fn by_hand() -> HashMap<String, String> {
    HashMap::new()
}

fn quiet(db: &SqliteDb, workflow: &Workflow) -> Report {
    check(db, workflow, StartedBy::Person(&by_hand()), Depth::Quiet)
}

/// What a click finds out, from everybody that the check named.
async fn asked(db: &SqliteDb, workflow: &Workflow) -> Vec<Finding> {
    let hand = by_hand();
    let by = StartedBy::Person(&hand);
    let seen = check(db, workflow, by, Depth::Quiet).contacts;
    assert_eq!(contacts(db, workflow, by, &[]), []);
    connect::connect(contacts(db, workflow, by, &seen))
        .await
        .unwrap()
}

/// Code and severity of everything that asks for something.
fn codes(report: &Report) -> Vec<(&'static str, Severity)> {
    let wrong = report.findings.iter().filter(|one| one.fix.is_some());
    wrong.map(|one| (one.code, one.severity)).collect()
}

fn schedule(workflow: &Workflow, inputs: Value) -> Schedule {
    serde_json::from_value(json!({
        "id": "s", "name": "Every night", "workflowId": workflow.id, "inputs": inputs,
        "kind": {"kind": "daily", "hour": 3, "minute": 0}, "enabled": true, "trusted": true,
    }))
    .unwrap()
}

fn file(config: Value) -> Value {
    step("file", "file", json!({ "file": config }))
}

/// A program that says when somebody started it.
#[cfg(unix)]
fn program(folder: &Path, name: &str) -> PathBuf {
    use std::os::unix::fs::PermissionsExt;
    let path = folder.join(name);
    let text = format!(
        "#!/bin/sh\necho \"$@\" >> '{}/started'\necho 1.2.3\n",
        folder.display()
    );
    std::fs::write(&path, text).unwrap();
    std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o755)).unwrap();
    path
}

fn ai(db: &SqliteDb, more: Value) -> String {
    let mut profile = json!({
        "id": "ai", "name": "Writer", "adapter": "claude", "permissionLevel": "cliSettings",
    });
    for (name, value) in more.as_object().unwrap() {
        profile[name] = value.clone();
    }
    let profile: AgentProfile = serde_json::from_value(profile).unwrap();
    db.upsert_agent_profile(&profile).unwrap();
    profile.id
}

fn asks_ai(more: Value) -> Value {
    let mut config = json!({"agentProfileId": "ai", "prompt": "Write"});
    for (name, value) in more.as_object().unwrap() {
        config[name] = value.clone();
    }
    step("write", "agent", config)
}

#[test]
fn a_workflow_that_has_what_it_needs_is_ready() {
    let bench = Bench::new();
    let dir = tempfile::tempdir().unwrap();
    std::fs::write(dir.path().join("a.txt"), "a").unwrap();
    let wf = flow(
        "w",
        vec![
            step(
                "read",
                "file",
                json!({"file": {"action": "read", "path": dir.path().join("a.txt")}}),
            ),
            step(
                "save",
                "file",
                json!({"file": {"action": "save", "path": dir.path().join("new/b.txt"), "text": "b"}}),
            ),
        ],
    );
    let report = quiet(&bench.db, &wf);
    assert_eq!(codes(&report), [], "{report:?}");
    assert_eq!(report.findings.len(), 2, "{report:?}");
    // The folder of the new file is made by the run, not by the check.
    assert!(!dir.path().join("new").exists());
}

#[test]
fn a_folder_or_file_that_is_missing_stops_the_step() {
    let bench = Bench::new();
    let dir = tempfile::tempdir().unwrap();
    let gone = dir.path().join("gone");
    let wf = flow("w", vec![file(json!({"action": "list", "path": gone}))]);
    let report = quiet(&bench.db, &wf);
    assert_eq!(codes(&report), [("file-missing", Severity::Stops)]);
    let found = &report.findings[0];
    assert!(found.problem.contains("is not there"), "{found:?}");
    assert_eq!(found.node_id.as_deref(), Some("file"));
    assert_eq!(found.place, Place::Step);

    // A path inside of a working folder that is gone names the folder.
    let mut wf = flow("w", vec![file(json!({"action": "read", "path": "a.txt"}))]);
    wf.nodes[1].config.working_dir = Some(gone.display().to_string());
    assert_eq!(
        codes(&quiet(&bench.db, &wf)),
        [("folder-missing", Severity::Stops)]
    );

    // A file where a folder should be.
    std::fs::write(&gone, "x").unwrap();
    let wf = flow("w", vec![file(json!({"action": "list", "path": gone}))]);
    assert_eq!(
        codes(&quiet(&bench.db, &wf)),
        [("file-wrong-kind", Severity::Stops)]
    );
}

#[test]
fn a_table_that_lacks_a_column_is_named_before() {
    let bench = Bench::new();
    let dir = tempfile::tempdir().unwrap();
    let table = dir.path().join("Invoices.csv");
    let fields = json!([{"name": "Number", "type": "text", "key": true}, {"name": "Amount", "type": "amount"}]);
    let keep =
        json!({"action": "record", "path": table, "text": "[]", "records": {"fields": fields}});
    let wf = flow("w", vec![file(keep)]);
    assert_eq!(codes(&quiet(&bench.db, &wf)), []);
    std::fs::write(&table, "Number,Amount\n").unwrap();
    assert_eq!(codes(&quiet(&bench.db, &wf)), []);
    std::fs::write(&table, "Number,Day\n").unwrap();
    let report = quiet(&bench.db, &wf);
    assert_eq!(codes(&report), [("table-does-not-fit", Severity::Stops)]);
    let found = &report.findings[0];
    assert!(found.problem.contains("Amount"), "{found:?}");
    let fix = found.fix.as_deref().unwrap_or_default();
    assert!(fix.starts_with("Add the missing ones"), "{found:?}");
}

#[test]
fn e_invoices_are_looked_for_in_files_folders_and_requests() {
    let bench = Bench::new();
    let dir = tempfile::tempdir().unwrap();
    let one = dir.path().join("one.xml");
    let send = |path: &Path| {
        let http = json!({"url": "http://127.0.0.1:9/send", "method": "post", "invoice": path,
            "body": {"type": "text", "text": "{{invoice.xml}}"}});
        step("send", "http", json!({ "http": http }))
    };
    let missing = [("file-missing", Severity::Stops)];
    let read = |path: &Path| file(json!({"action": "invoice", "path": path}));
    assert_eq!(
        codes(&quiet(&bench.db, &flow("w", vec![read(&one)]))),
        missing
    );
    assert_eq!(
        codes(&quiet(&bench.db, &flow("w", vec![send(&one)]))),
        missing
    );
    std::fs::write(&one, "<Invoice/>").unwrap();
    for step in [read(&one), read(dir.path()), send(&one)] {
        assert_eq!(codes(&quiet(&bench.db, &flow("w", vec![step]))), []);
    }
    // The files that a watcher just found.
    let wf = flow("w", vec![read(Path::new("{{input.list}}"))]);
    let found = HashMap::from([("list".to_string(), json!([one]).to_string())]);
    let by = StartedBy::Person(&found);
    assert_eq!(codes(&check(&bench.db, &wf, by, Depth::Quiet)), []);
}

#[test]
fn the_connection_and_the_file_of_an_app_action_are_looked_at() {
    let bench = Bench::new();
    let dir = tempfile::tempdir().unwrap();
    let gone = dir.path().join("report.pdf");
    let act = |app: &str, action: &str, fields: Value| {
        let action = json!({"app": app, "action": action, "account": "Shop", "fields": fields});
        step("act", "http", json!({ "appAction": action }))
    };
    let find = flow(
        "w",
        vec![act("odoo", "find-customer", json!({"name": "Ann"}))],
    );
    let report = quiet(&bench.db, &find);
    let missing = ("app-connection-missing", Severity::Stops);
    assert_eq!(codes(&report), [missing]);
    assert!(report.contacts.is_empty(), "{:?}", report.contacts);
    let of_one = &report.findings[0];
    assert!(of_one.problem.contains("“Shop” to Odoo"), "{of_one:?}");
    assert_eq!((of_one.kind, of_one.place), (Kind::App, Place::Step));

    let address = [("address", "shop.example.com")];
    let company = Some(("1", "Shop"));
    crate::business::connect(&bench.db, "odoo", "Shop", "", &address, company, "a-key");
    let report = quiet(&bench.db, &find);
    assert_eq!(codes(&report), []);
    assert_eq!(report.contacts, ["shop.example.com"]);

    // The file that goes to an app, also when its connection is missing.
    let save = act("onedrive", "save-file", json!({"file": gone}));
    let report = quiet(&bench.db, &flow("w", vec![save]));
    let wrong = codes(&report);
    assert!(
        wrong.contains(&("file-missing", Severity::Stops)),
        "{wrong:?}"
    );
    assert!(wrong.contains(&missing), "{wrong:?}");
}

#[test]
fn a_step_that_is_not_finished_is_named_and_nothing_else_of_it() {
    let bench = Bench::new();
    let open = json!({"unfinished": "Choose the app again.", "file": {
        "action": "read", "path": "/not/there.txt"}});
    let report = quiet(&bench.db, &flow("w", vec![step("open", "file", open)]));
    assert_eq!(codes(&report), [("step-unfinished", Severity::Stops)]);
    let problem = &report.findings[0].problem;
    assert_eq!(problem, "This step is not finished. Choose the app again.");
}

#[test]
fn the_sources_of_a_fact_check_are_looked_at_too() {
    let bench = Bench::new();
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("bookings.csv");
    let check = json!({"op": "check", "sources": [
        {"name": "Bookings", "from": "file", "text": path},
        {"name": "Mails", "from": "mail", "text": "Noor"}]});
    let check = json!({"data": {"source": "Welcome, Noor.", "changes": [check]}});
    let wf = flow("w", vec![step("check", "data", check)]);
    let missing = ("file-missing", Severity::Stops);
    let mailbox = ("source-mailbox-missing", Severity::Stops);
    assert_eq!(codes(&quiet(&bench.db, &wf)), [missing, mailbox]);
    std::fs::write(&path, "Confirmed, Noor\n").unwrap();
    assert_eq!(codes(&quiet(&bench.db, &wf)), [mailbox]);
}

#[test]
fn what_an_earlier_step_can_make_only_may_stop_it() {
    let bench = Bench::new();
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("made.txt");
    let command = step(
        "make",
        "command",
        json!({"executable": "git", "workingDir": dir.path()}),
    );
    let wf = flow(
        "w",
        vec![command, file(json!({"action": "read", "path": path}))],
    );
    let report = quiet(&bench.db, &wf);
    assert_eq!(codes(&report), [("file-missing", Severity::MayStop)]);

    // Also when the workflow has a way on for the failure.
    let mut wf = flow("w", vec![file(json!({"action": "read", "path": path}))]);
    let on: crate::workflow::Edge = serde_json::from_value(
        json!({"id": "on", "source": "file", "target": "end", "label": "failure"}),
    )
    .unwrap();
    wf.edges.push(on);
    let report = quiet(&bench.db, &wf);
    assert_eq!(codes(&report), [("file-missing", Severity::MayStop)]);
}

#[cfg(unix)]
#[test]
fn a_folder_that_may_not_be_read_or_written_is_named() {
    use std::os::unix::fs::PermissionsExt;
    let bench = Bench::new();
    let dir = tempfile::tempdir().unwrap();
    let closed = dir.path().join("closed");
    std::fs::create_dir(&closed).unwrap();
    let allow = |mode| {
        std::fs::set_permissions(&closed, std::fs::Permissions::from_mode(mode)).unwrap();
    };
    allow(0o500);
    // The administrator may do everything.
    if disk::may_write(&closed) {
        return;
    }
    let save = json!({"action": "save", "path": closed.join("new/a.txt"), "text": "a"});
    let report = quiet(&bench.db, &flow("w", vec![file(save.clone())]));
    assert_eq!(codes(&report), [("folder-not-writable", Severity::Stops)]);
    assert!(report.findings[0].problem.contains("closed"));

    allow(0o000);
    let list = flow("w", vec![file(json!({"action": "list", "path": closed}))]);
    let report = quiet(&bench.db, &list);
    assert_eq!(codes(&report), [("file-not-readable", Severity::Stops)]);

    allow(0o700);
    let report = quiet(&bench.db, &flow("w", vec![file(save)]));
    assert_eq!(codes(&report), []);
}

#[test]
fn a_path_with_a_value_of_the_run_is_only_known_then() {
    let bench = Bench::new();
    let dir = tempfile::tempdir().unwrap();
    let path = format!("{}/{{{{input.list}}}}.txt", dir.path().display());
    let wf = flow("w", vec![file(json!({"action": "read", "path": path}))]);
    // The form has a value for it already.
    let known = HashMap::from([("list".to_string(), "march".to_string())]);
    let report = check(&bench.db, &wf, StartedBy::Person(&known), Depth::Quiet);
    assert_eq!(codes(&report), [("file-missing", Severity::Stops)]);
    assert!(report.findings[0].problem.contains("march.txt"));

    let path = format!("{}/{{{{node.get.output}}}}", dir.path().display());
    let read = file(json!({"action": "read", "path": path}));
    let get = step(
        "get",
        "data",
        json!({"data": {"source": "{{input.list}}", "steps": []}}),
    );
    let report = quiet(&bench.db, &flow("w", vec![get, read]));
    let later: Vec<_> = codes(&report)
        .into_iter()
        .filter(|(code, _)| *code == "path-known-later")
        .collect();
    assert_eq!(later, [("path-known-later", Severity::Fine)], "{report:?}");
}

#[test]
fn programs_and_scripts_that_are_not_there_are_named() {
    let bench = Bench::new();
    let dir = tempfile::tempdir().unwrap();
    let folder = dir.path();
    let command = |config: Value| flow("w", vec![step("do", "command", config)]);
    let report = quiet(
        &bench.db,
        &command(json!({"executable": "orchevia-no-such-program", "workingDir": folder})),
    );
    assert_eq!(codes(&report), [("program-missing", Severity::Stops)]);
    assert!(report.findings[0]
        .problem
        .contains("orchevia-no-such-program"));

    let script = json!({"executable": "git", "scriptFile": "tidy.sh", "workingDir": folder});
    let report = quiet(&bench.db, &command(script.clone()));
    assert_eq!(codes(&report), [("file-missing", Severity::Stops)]);
    std::fs::write(folder.join("tidy.sh"), "echo").unwrap();
    assert_eq!(codes(&quiet(&bench.db, &command(script))), []);
}

#[test]
fn a_git_step_needs_a_folder_of_a_project() {
    let bench = Bench::new();
    let dir = tempfile::tempdir().unwrap();
    let op = json!({"gitOp": {"op": "status"}, "workingDir": dir.path()});
    let wf = flow("w", vec![step("look", "git", op)]);
    let report = quiet(&bench.db, &wf);
    assert_eq!(
        codes(&report),
        [("folder-not-git", Severity::Stops)],
        "{report:?}"
    );
    std::fs::create_dir(dir.path().join(".git")).unwrap();
    std::fs::write(dir.path().join(".git/HEAD"), "ref: refs/heads/main\n").unwrap();
    assert_eq!(codes(&quiet(&bench.db, &wf)), []);
}

/// `check_start` decides. What it refuses must never look ready here.
#[test]
fn what_cannot_start_is_always_in_the_list() {
    let bench = Bench::new();
    let db = &bench.db;
    let dir = tempfile::tempdir().unwrap();
    ai(
        db,
        json!({"executable": "/nowhere/claude", "workingDir": dir.path()}),
    );
    let off: crate::mcp::McpServerConfig = serde_json::from_value(
        json!({"id": "off", "name": "Calendar", "command": "git", "enabled": false}),
    )
    .unwrap();
    db.upsert_mcp_server(&off).unwrap();
    let steps = [
        ("program-missing", asks_ai(json!({}))),
        ("ai-not-chosen", asks_ai(json!({"agentRole": "Writer"}))),
        ("ai-missing", asks_ai(json!({"agentProfileId": "gone"}))),
        (
            "app-off",
            step(
                "app",
                "mcp",
                json!({"mcpServerId": "off", "mcpTool": "list"}),
            ),
        ),
        (
            "app-missing",
            step(
                "app",
                "mcp",
                json!({"mcpServerId": "gone", "mcpTool": "list"}),
            ),
        ),
        (
            "key-missing",
            step(
                "get",
                "http",
                json!({"http": {
            "url": "https://api.example.com/x", "auth": {"type": "bearer", "key": "gone"}}}),
            ),
        ),
        (
            "message-service-missing",
            step(
                "tell",
                "message",
                json!({"message": "Hi", "sendTo": "gone"}),
            ),
        ),
        (
            "step-incomplete",
            step("tell", "message", json!({"message": ""})),
        ),
    ];
    for (code, one) in steps {
        let wf = flow("w", vec![one]);
        let start =
            bench
                .engine()
                .start_run(&wf, code, &HashMap::from([("list".into(), "a".into())]));
        assert!(start.is_err(), "{code} starts");
        let report = quiet(db, &wf);
        assert!(
            report.stops().any(|found| found.code == code),
            "{code}: {report:?}"
        );
        for found in &report.findings {
            assert!(found.problem.ends_with(['.', '?']), "{found:?}");
            assert!(
                found.fix.as_ref().is_none_or(|fix| fix.ends_with('.')),
                "{found:?}"
            );
        }
    }
}

#[test]
fn an_ai_that_may_too_little_is_named_before_it_fails() {
    let direct = |files: &str| {
        serde_json::from_value::<AgentProfile>(json!({
            "id": "d", "name": "Local", "adapter": "direct", "model": "m",
            "connection": {"service": "ollama", "files": files},
        }))
        .unwrap()
    };
    let writes = ["Write".to_string()];
    let text = not_allowed(&direct("read"), &writes).unwrap();
    assert!(text.contains("may only read them"), "{text}");
    assert_eq!(not_allowed(&direct("write"), &writes), None);

    let claude = |level: &str, tools: &[&str]| {
        serde_json::from_value::<AgentProfile>(json!({
            "id": "c", "name": "C", "adapter": "claude",
            "permissionLevel": level, "allowedTools": tools,
        }))
        .unwrap()
    };
    assert!(not_allowed(&claude("allowedTools", &["Read"]), &writes).is_some());
    assert_eq!(
        not_allowed(&claude("allowedTools", &["Write"]), &writes),
        None
    );
    assert_eq!(not_allowed(&claude("fullAccess", &[]), &writes), None);
    let run = ["Bash(git status)".to_string()];
    assert_eq!(
        not_allowed(&claude("allowedTools", &["Bash(git *)"]), &run),
        None
    );
    assert!(not_allowed(&claude("allowedTools", &["Bash(gh *)"]), &run).is_some());
    assert_eq!(
        not_allowed(&claude("allowedTools", &["Bash(*)"]), &run),
        None
    );
}

#[test]
fn rules_cover_each_other_as_in_the_page() {
    let shared: Value =
        serde_json::from_str(include_str!("../../../../src/test/permission-rules.json")).unwrap();
    for case in shared["covers"].as_array().unwrap() {
        let (granted, asked) = (case["granted"].as_str(), case["asked"].as_str());
        assert_eq!(
            super::covers(granted.unwrap(), asked.unwrap()),
            case["yes"] == true,
            "{case}"
        );
    }
}

#[test]
fn a_key_must_be_allowed_for_the_host_and_its_value_is_never_read() {
    let bench = Bench::new();
    let db = &bench.db;
    let saved = json!([{"name": "news", "hosts": ["api.example.com"], "ending": "1234", "updatedAt": Utc::now()}]);
    // Only the list. There is no such key in the credential store, so a check
    // that reads the value would say that it is missing.
    db.set_setting("keys.list", &saved.to_string()).unwrap();
    let get = |url: &str| {
        let http = json!({"http": {"url": url, "auth": {"type": "bearer", "key": "news"}}});
        flow("w", vec![step("get", "http", http)])
    };
    assert_eq!(codes(&quiet(db, &get("https://api.example.com/a?q=1"))), []);
    let report = quiet(db, &get("https://other.example.com/a"));
    assert_eq!(codes(&report), [("key-not-allowed", Severity::Stops)]);
    let report = quiet(db, &get("http://api.example.com/a"));
    assert_eq!(codes(&report), [("key-not-safe", Severity::Stops)]);
    let text = serde_json::to_string(&report).unwrap();
    assert!(!text.contains("1234"), "{text}");
}

#[test]
fn a_variable_that_is_not_there_is_named_once_and_never_its_value() {
    let bench = Bench::new();
    // Cargo sets the first one for each test.
    let script = "set -eu\n: \"${CARGO_MANIFEST_DIR:?}\" \"${ORDER_TEST_KEY_THAT_IS_NOT_SET:?}\"\nx=\"$ORDER_TEST_KEY_THAT_IS_NOT_SET\"; echo \"${ORDER_TEST_URL:-$x}\"";
    let run = |id: &str| {
        step(
            id,
            "command",
            json!({"executable": "bash", "args": ["-c", script]}),
        )
    };
    let report = quiet(&bench.db, &flow("w", vec![run("read"), run("send")]));
    let wrong: Vec<&Finding> = report
        .findings
        .iter()
        .filter(|one| one.fix.is_some())
        .collect();
    let [one] = wrong[..] else {
        panic!("{report:?}");
    };
    assert_eq!(
        (one.code, one.severity),
        ("variable-missing", Severity::MayStop)
    );
    assert_eq!(one.also_in, ["send"]);
    assert!(
        one.problem.contains("“ORDER_TEST_KEY_THAT_IS_NOT_SET”"),
        "{one:?}"
    );
    let text = serde_json::to_string(&report).unwrap();
    assert!(!text.contains(env!("CARGO_MANIFEST_DIR")), "{text}");
}

#[test]
fn an_app_whose_tool_was_gone_may_stop_it() {
    let bench = Bench::new();
    let db = &bench.db;
    let server: crate::mcp::McpServerConfig = serde_json::from_value(
        json!({"id": "cal", "name": "Calendar", "command": "git", "keys": {"TOKEN": "cal-key"}}),
    )
    .unwrap();
    db.upsert_mcp_server(&server).unwrap();
    let wf = flow(
        "w",
        vec![step(
            "app",
            "mcp",
            json!({"mcpServerId": "cal", "mcpTool": "list_events"}),
        )],
    );
    assert_eq!(
        codes(&quiet(db, &wf)),
        [("app-key-missing", Severity::Stops)]
    );

    let saved = json!([{"name": "cal-key", "updatedAt": Utc::now()}]);
    db.set_setting("keys.list", &saved.to_string()).unwrap();
    assert_eq!(codes(&quiet(db, &wf)), []);
    let tool = |name: &str| crate::draft_context::KnownTool {
        name: name.into(),
        ..Default::default()
    };
    db.remember_mcp_tools(&server, &[tool("add_event")], Utc::now())
        .unwrap();
    assert_eq!(
        codes(&quiet(db, &wf)),
        [("app-tool-unknown", Severity::MayStop)]
    );
    db.remember_mcp_tools(&server, &[tool("list_events")], Utc::now())
        .unwrap();
    assert_eq!(codes(&quiet(db, &wf)), []);
}

#[test]
fn a_tool_that_changed_names_the_app_the_tool_and_the_field() {
    let bench = Bench::new();
    let db = &bench.db;
    let server: crate::mcp::McpServerConfig =
        serde_json::from_value(json!({"id": "cal", "name": "Calendar", "command": "git"})).unwrap();
    db.upsert_mcp_server(&server).unwrap();
    let app = |args: Value| {
        let config = json!({"mcpServerId": "cal", "mcpTool": "add_event", "mcpArgs": args});
        flow("w", vec![step("app", "mcp", config)])
    };
    let wrong = |wf: &Workflow| -> Vec<(&str, String)> {
        let found = quiet(db, wf).findings.into_iter();
        let wrong = found.filter(|one| one.fix.is_some());
        wrong
            .map(|one| {
                assert_eq!((one.severity, one.place), (Severity::MayStop, Place::Step));
                (one.code, one.problem)
            })
            .collect()
    };
    let old = app(json!({"title": "Lunch", "when": "noon"}));
    // Nobody looked at the app yet.
    assert_eq!(wrong(&old), []);
    let tools: Vec<crate::mcp::McpToolInfo> = serde_json::from_value(json!([{
        "name": "add_event",
        "description": "Add an event.",
        "inputSchema": {
            "properties": {"title": {"type": "string"}, "day": {"type": "string"}},
            "required": ["title", "day"],
            "additionalProperties": false
        }
    }]))
    .unwrap();
    let known = crate::draft_context::known_tools(&tools);
    db.remember_mcp_tools(&server, &known, Utc::now()).unwrap();
    assert_eq!(
        wrong(&old),
        [
            (
                "app-field-missing",
                "The tool “add_event” of the app “Calendar” needs the field “day”, and the step does not fill it in.".into()
            ),
            (
                "app-field-unknown",
                "The tool “add_event” of the app “Calendar” does not know the field “when” that the step fills in.".into()
            ),
        ]
    );
    assert_eq!(wrong(&app(json!({"title": "Lunch", "day": ""}))), []);
}

#[test]
fn a_service_that_is_off_or_failed_is_named_without_a_test_message() {
    let bench = Bench::new();
    let db = &bench.db;
    let service = |enabled: bool, error: Value| {
        let list = json!([{"id": "team", "kind": "slack", "name": "Team", "enabled": enabled, "lastError": error}]);
        db.set_setting(crate::notify::SERVICES_SETTING, &list.to_string())
            .unwrap();
    };
    let wf = flow(
        "w",
        vec![step(
            "tell",
            "message",
            json!({"message": "Hi", "sendTo": "team"}),
        )],
    );
    service(false, Value::Null);
    assert_eq!(
        codes(&quiet(db, &wf)),
        [("message-service-off", Severity::Stops)]
    );
    service(true, json!("refused"));
    assert_eq!(
        codes(&quiet(db, &wf)),
        [("message-service-failed", Severity::MayStop)]
    );
    service(true, Value::Null);
    assert_eq!(codes(&quiet(db, &wf)), []);
}

#[test]
fn an_automation_with_an_empty_field_is_caught_and_a_form_marks_it_itself() {
    let bench = Bench::new();
    let mut wf = flow(
        "w",
        vec![step(
            "tell",
            "message",
            json!({"message": "{{input.list}}"}),
        )],
    );
    wf.inputs = serde_json::from_value(json!([
        {"name": "list", "label": "Shopping list", "required": true},
        {"name": "size", "type": "select", "options": ["small", "large"], "default": "small"},
    ]))
    .unwrap();
    assert_eq!(codes(&quiet(&bench.db, &wf)), []);
    let by = |inputs: Value| {
        let schedule = schedule(&wf, inputs);
        let by = StartedBy::Schedule(&schedule);
        codes(&check(&bench.db, &wf, by, Depth::Quiet))
    };
    assert_eq!(by(json!({})), [("input-required", Severity::Stops)]);
    assert_eq!(by(json!({"list": "milk"})), []);
    assert_eq!(
        by(json!({"list": "milk", "size": "huge"})),
        [("input-invalid", Severity::Stops)]
    );
}

#[test]
fn a_watcher_brings_its_own_values_and_names_what_it_looks_at() {
    let bench = Bench::new();
    let dir = tempfile::tempdir().unwrap();
    let mut wf = flow(
        "w",
        vec![file(json!({"action": "read", "path": "{{input.file}}"}))],
    );
    wf.inputs = serde_json::from_value(json!([
        {"name": "file", "type": "file", "required": true},
        {"name": "changedFiles"},
    ]))
    .unwrap();
    bench.db.upsert_workflow(&wf).unwrap();
    let watcher = |folder: &Path| -> Watcher {
        serde_json::from_value(json!({
            "id": "f", "name": "New files", "workflowId": "w", "kind": "folderChanged",
            "repoDir": folder, "enabled": true, "checkIntervalSecs": 60,
        }))
        .unwrap()
    };
    let gone = watcher(&dir.path().join("gone"));
    let report = check(&bench.db, &wf, StartedBy::Watcher(&gone), Depth::Quiet);
    let stops: Vec<_> = report.stops().map(|one| (one.code, one.place)).collect();
    assert!(
        stops.contains(&("folder-missing", Place::Automation)),
        "{report:?}"
    );
}

#[test]
fn it_says_that_a_run_at_night_waits_for_the_person() {
    let bench = Bench::new();
    let wf = flow(
        "w",
        vec![step("ok", "approval", json!({"message": "Go on?"}))],
    );
    assert_eq!(codes(&quiet(&bench.db, &wf)), []);
    let one = schedule(&wf, json!({}));
    let report = check(&bench.db, &wf, StartedBy::Schedule(&one), Depth::Quiet);
    assert_eq!(codes(&report), [("waits-for-approval", Severity::Fine)]);
    assert_eq!(report.stops().count(), 0);
}

#[test]
#[cfg(unix)]
fn the_ais_that_check_an_answer_are_looked_at_too() {
    let bench = Bench::new();
    let dir = tempfile::tempdir().unwrap();
    // `can_only_read` knows this name of a folder in tests.
    let programs = dir.path().join("stand-in");
    std::fs::create_dir(&programs).unwrap();
    let cli = program(&programs, "claude");
    ai(&bench.db, json!({ "executable": cli }));
    let by = |ids: &[&str], open: &str| {
        flow(
            "w",
            vec![asks_ai(
                json!({"secondOpinion": {"by": ids, "whenOpen": open}}),
            )],
        )
    };
    let about = |report: &Report| -> Vec<(&'static str, Severity)> {
        let mut all = codes(report);
        all.retain(|(code, _)| *code != "ai-sign-in-unknown");
        all
    };
    // Gone, or a program that nobody can hold to only answering.
    let report = quiet(&bench.db, &by(&["nobody"], "ask"));
    assert_eq!(about(&report), [("ai-missing", Severity::Stops)]);
    ai(
        &bench.db,
        json!({"id": "custom", "name": "Script", "adapter": "custom", "executable": cli}),
    );
    let report = quiet(&bench.db, &by(&["custom"], "ask"));
    assert_eq!(about(&report), [("ai-not-suitable", Severity::Stops)]);
    let found = report.findings.iter().find(|one| one.fix.is_some());
    let found = found.unwrap();
    assert!(found.problem.contains("Script"), "{found:?}");

    // The same AI, model or provider is allowed, and said before the run.
    ai(
        &bench.db,
        json!({"id": "other", "name": "Other", "executable": cli, "model": "opus"}),
    );
    let report = quiet(&bench.db, &by(&["ai", "other"], "ask"));
    assert_eq!(
        about(&report),
        [
            ("same-ai", Severity::Fine),
            ("same-ai-provider", Severity::Fine)
        ]
    );
    let words: Vec<&str> = (report.findings.iter())
        .map(|one| one.problem.as_str())
        .collect();
    assert!(
        words.contains(&"“Other” checks the answer and comes from the same provider as the one that writes it. They can make the same mistakes."),
        "{words:?}"
    );

    // Whoever starts it by hand is there to decide.
    let wf = by(&["other"], "ask");
    let one = schedule(&wf, json!({}));
    let at_night = |wf: &Workflow| check(&bench.db, wf, StartedBy::Schedule(&one), Depth::Quiet);
    let waits = ("waits-for-opinions", Severity::Fine);
    assert!(about(&at_night(&wf)).contains(&waits));
    assert!(!about(&quiet(&bench.db, &wf)).contains(&waits));
    assert!(!about(&at_night(&by(&["other"], "goOn"))).contains(&waits));
}

#[test]
fn a_schedule_that_may_not_do_what_its_workflow_does_is_named() {
    let bench = Bench::new();
    let dir = tempfile::tempdir().unwrap();
    let save = json!({"action": "save", "path": dir.path().join("a.txt"), "text": "a"});
    let wf = flow("w", vec![file(save)]);
    let mut one = schedule(&wf, json!({}));
    let by = |one: &Schedule| {
        codes(&check(
            &bench.db,
            &wf,
            StartedBy::Schedule(one),
            Depth::Quiet,
        ))
    };
    assert_eq!(by(&one), []);
    one.trusted = false;
    assert_eq!(by(&one), [("start-not-allowed", Severity::Stops)]);
}

#[test]
fn steps_of_a_workflow_below_count_too() {
    let bench = Bench::new();
    let dir = tempfile::tempdir().unwrap();
    let mut below = flow(
        "below",
        vec![file(
            json!({"action": "list", "path": dir.path().join("gone")}),
        )],
    );
    below.name = "Collect".into();
    bench.db.upsert_workflow(&below).unwrap();
    let run = step(
        "run",
        "workflow",
        json!({"workflowId": "below", "workflowInputs": {"list": "a"}}),
    );
    let report = quiet(&bench.db, &flow("w", vec![run]));
    assert_eq!(
        codes(&report),
        [("file-missing", Severity::Stops)],
        "{report:?}"
    );
    let found = &report.findings[0];
    assert_eq!(found.workflow_id.as_deref(), Some("below"));
    assert_eq!(found.workflow.as_deref(), Some("Collect"));
}

#[test]
fn one_folder_for_all_steps_is_one_problem() {
    let bench = Bench::new();
    let dir = tempfile::tempdir().unwrap();
    let command = |id: &str| step(id, "command", json!({"executable": "git"}));
    let mut wf = flow("w", vec![command("one"), command("two"), command("three")]);
    let gone = dir.path().join("gone");
    wf.defaults = serde_json::from_value(json!({ "repoDir": gone })).unwrap();
    let report = quiet(&bench.db, &wf);
    assert_eq!(codes(&report), [("folder-missing", Severity::Stops)]);
    assert_eq!(report.findings[0].place, Place::Workflow);
    assert_eq!(report.findings[0].also_in, ["two", "three"]);
}

#[test]
fn a_used_up_budget_stops_only_what_starts_by_itself() {
    let bench = Bench::new();
    let db = &bench.db;
    ai(db, json!({"executable": "git"}));
    let wf = flow("w", vec![asks_ai(json!({}))]);
    db.upsert_workflow(&wf).unwrap();
    let spent = json!({"agentUsage": {"adapter": "claude", "reported_cost_usd": 12.0}});
    let now = Utc::now().to_rfc3339();
    {
        let conn = db.connection().unwrap();
        conn.execute(
            "INSERT INTO runs(id, workflow_id, status, started_at) VALUES('r', 'w', 'succeeded', ?1)",
            [&now],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO node_results(run_id, node_id, status, structured_json, started_at)
             VALUES('r', 'write', 'succeeded', ?1, ?2)",
            [&spent.to_string(), &now],
        )
        .unwrap();
    }
    let budget = json!({"monthlyUsd": 10.0, "holdAutomations": true});
    db.set_setting(crate::budget::SETTING, &budget.to_string())
        .unwrap();
    let limit = |report: &Report| {
        let mut found = codes(report).into_iter();
        found.find(|(code, _)| *code == "budget-used")
    };
    assert_eq!(
        limit(&quiet(db, &wf)),
        Some(("budget-used", Severity::Fine))
    );
    let one = schedule(&wf, json!({}));
    let report = check(db, &wf, StartedBy::Schedule(&one), Depth::Quiet);
    assert_eq!(limit(&report), Some(("budget-used", Severity::Stops)));
}

#[cfg(unix)]
/// Everything below a folder, with the time of its last change.
fn picture(folder: &Path) -> Vec<(PathBuf, Option<std::time::SystemTime>)> {
    let mut found = Vec::new();
    for entry in std::fs::read_dir(folder).unwrap().flatten() {
        let path = entry.path();
        let changed = entry.metadata().unwrap().modified().ok();
        if path.is_dir() {
            found.extend(picture(&path));
        }
        found.push((path, changed));
    }
    found.sort();
    found
}

/// A workflow with one of everything that could be asked, started or written.
#[cfg(unix)]
fn busy(db: &SqliteDb, folder: &Path, server: &str) -> Workflow {
    let cli = program(folder, "claude");
    ai(
        db,
        json!({"executable": cli, "permissionLevel": "fullAccess"}),
    );
    let local: AgentProfile = serde_json::from_value(json!({
        "id": "local", "name": "Local", "adapter": "direct", "model": "m",
        "connection": {"service": "ollama", "address": format!("{server}/v1")},
    }))
    .unwrap();
    db.upsert_agent_profile(&local).unwrap();
    let app: crate::mcp::McpServerConfig = serde_json::from_value(
        json!({"id": "app", "name": "App", "command": program(folder, "app")}),
    )
    .unwrap();
    db.upsert_mcp_server(&app).unwrap();
    let list = json!([{"id": "team", "kind": "slack", "name": "Team", "enabled": true}]);
    db.set_setting(crate::notify::SERVICES_SETTING, &list.to_string())
        .unwrap();
    let mut wf = flow(
        "busy",
        vec![
            step(
                "get",
                "http",
                json!({"http": {"url": format!("{server}/secret-path?q=private")}}),
            ),
            asks_ai(json!({"workingDir": folder})),
            step(
                "ask",
                "agent",
                json!({"agentProfileId": "local", "prompt": "x", "workingDir": folder}),
            ),
            step(
                "app",
                "mcp",
                json!({"mcpServerId": "app", "mcpTool": "list"}),
            ),
            step(
                "do",
                "command",
                json!({"executable": program(folder, "own"), "workingDir": folder}),
            ),
            step(
                "save",
                "file",
                json!({"file": {"action": "save", "path": folder.join("new/a.txt"), "text": "a"}}),
            ),
            step(
                "tell",
                "message",
                json!({"message": "Hi", "sendTo": "team"}),
            ),
        ],
    );
    wf.name = "Busy".into();
    db.upsert_workflow(&wf).unwrap();
    wf
}

#[cfg(unix)]
#[test]
fn the_quiet_check_sends_starts_and_writes_nothing() {
    let dir = tempfile::tempdir().unwrap();
    let work = dir.path().join("work");
    std::fs::create_dir(&work).unwrap();
    let file = dir.path().join("orchevia.db");
    let db = SqliteDb::open(&file).unwrap();
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    listener.set_nonblocking(true).unwrap();
    let server = format!("http://{}", listener.local_addr().unwrap());
    let wf = busy(&db, &work, &server);
    let mut night = schedule(&wf, json!({}));
    night.next_run_at = Some(Utc::now() + chrono::Duration::minutes(30));
    db.upsert_schedule(&night).unwrap();
    let beside = rusqlite::Connection::open(&file).unwrap();
    let version = || -> i64 {
        beside
            .query_row("PRAGMA data_version", [], |row| row.get(0))
            .unwrap()
    };
    let (before, first) = (picture(&work), version());

    let report = quiet(&db, &wf);
    assert_eq!(report.stops().count(), 0, "{report:?}");
    watch::Rounds::default().round(&db, Utc::now()).unwrap();

    assert_eq!(picture(&work), before);
    assert_eq!(version(), first, "something was saved");
    let nobody = listener.accept().unwrap_err();
    assert_eq!(nobody.kind(), std::io::ErrorKind::WouldBlock);
    assert_eq!(db.list_notifications(10, false).unwrap().len(), 0);
    // It said whom a click would ask, without the path or the question.
    assert_eq!(report.contacts.len(), 2, "{:?}", report.contacts);
    let text = serde_json::to_string(&report).unwrap();
    assert!(
        !text.contains("secret-path") && !text.contains("private"),
        "{text}"
    );
}

#[cfg(unix)]
#[test]
fn the_longer_check_only_asks_known_programs_for_their_version() {
    let bench = Bench::new();
    let dir = tempfile::tempdir().unwrap();
    let wf = busy(&bench.db, dir.path(), "http://127.0.0.1:9");
    let report = check(
        &bench.db,
        &wf,
        StartedBy::Person(&by_hand()),
        Depth::Programs,
    );
    assert_eq!(report.stops().count(), 0, "{report:?}");
    // A command and an app do their work when they start, so they do not.
    let started = std::fs::read_to_string(dir.path().join("started")).unwrap_or_default();
    assert!(started.lines().all(|line| line == "--version"), "{started}");
}

#[cfg(unix)]
#[tokio::test]
async fn a_click_asks_only_whether_the_hosts_answer() {
    let bench = Bench::new();
    let (server, seen) = serve(&[("401 Unauthorized", "")]);
    let http = json!({"http": {"url": format!("{server}/secret-path?q=private")}});
    let wf = flow("w", vec![step("get", "http", http)]);
    let found = asked(&bench.db, &wf).await;
    let seen = seen.join().unwrap();
    assert!(seen[0].starts_with("HEAD / HTTP/1.1"), "{}", seen[0]);
    assert!(!seen[0].contains("secret-path") && !seen[0].contains("private"));
    // It refused, and that is an answer.
    assert_eq!((found.len(), found[0].severity), (1, Severity::Fine));
    assert!(found[0].problem.ends_with("answers."), "{found:?}");
}

#[tokio::test]
async fn a_host_that_is_down_is_named() {
    let bench = Bench::new();
    let port = {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        listener.local_addr().unwrap().port()
    };
    let http = json!({"http": {"url": format!("http://127.0.0.1:{port}/x")}});
    let wf = flow("w", vec![step("get", "http", http)]);
    let found = asked(&bench.db, &wf).await;
    assert_eq!(
        (found[0].code, found[0].severity),
        ("site-unreachable", Severity::MayStop)
    );
    assert_eq!(found[0].node_id.as_deref(), Some("get"));
    assert!(found[0].problem.contains("does not answer"), "{found:?}");
}

#[tokio::test]
async fn a_model_server_on_this_computer_must_run_and_know_the_model() {
    let bench = Bench::new();
    let local = |server: &str| {
        let profile: AgentProfile = serde_json::from_value(json!({
            "id": "ai", "name": "Local", "adapter": "direct", "model": "small",
            "connection": {"service": "ollama", "address": format!("{server}/v1")},
        }))
        .unwrap();
        bench.db.upsert_agent_profile(&profile).unwrap();
    };
    let wf = flow("w", vec![asks_ai(json!({}))]);

    local("http://127.0.0.1:9");
    let found = asked(&bench.db, &wf).await;
    assert_eq!(
        (found[0].code, found[0].severity),
        ("ai-service-unreachable", Severity::Stops)
    );

    let other = r#"{"data":[{"id":"large"}]}"#;
    let (server, seen) = serve(&[("200 OK", other)]);
    local(&server);
    let found = asked(&bench.db, &wf).await;
    assert_eq!(found[0].severity, Severity::MayStop, "{found:?}");
    assert!(found[0].problem.contains("“small”"), "{found:?}");
    // It asked for the list, and nothing of the workflow.
    let seen = seen.join().unwrap();
    assert!(seen[0].starts_with("GET /v1/models"), "{}", seen[0]);

    let (server, _) = serve(&[("200 OK", r#"{"data":[{"id":"small:latest"}]}"#)]);
    local(&server);
    let found = asked(&bench.db, &wf).await;
    assert_eq!(found[0].severity, Severity::Fine, "{found:?}");
}

// -- The quiet watch ----------------------------------------------------------

/// A schedule in the database whose workflow lists a folder.
fn nightly(db: &SqliteDb, folder: &Path) -> Schedule {
    let wf = flow("w", vec![file(json!({"action": "list", "path": folder}))]);
    db.upsert_workflow(&wf).unwrap();
    let mut one = schedule(&wf, json!({}));
    one.next_run_at = Some(Utc::now() + chrono::Duration::minutes(50));
    db.upsert_schedule(&one).unwrap();
    one
}

#[test]
fn a_problem_is_in_the_inbox_once_and_solved_when_it_is_gone() {
    let bench = Bench::new();
    let db = &bench.db;
    let dir = tempfile::tempdir().unwrap();
    let folder = dir.path().join("invoices");
    let one = nightly(db, &folder);
    let mut rounds = watch::Rounds::default();
    let now = Utc::now();
    let inbox = || db.list_notifications(10, false).unwrap();

    rounds.round(db, now).unwrap();
    let first = inbox();
    assert_eq!(first.len(), 1);
    assert_eq!(first[0].kind, watch::KIND);
    assert!(first[0].title.contains("Every night"), "{:?}", first[0]);
    assert!(first[0].body.contains("Next start: "), "{:?}", first[0]);
    assert!(first[0].body.contains("invoices"), "{:?}", first[0]);
    let told = watch::warnings(db).unwrap();
    assert_eq!(told.len(), 1);
    assert_eq!(
        (told[0].notification_id, told[0].automation_id.as_str()),
        (first[0].id, "s")
    );

    // Neither later nor after the app was opened again.
    db.mark_notification_read(first[0].id).unwrap();
    rounds
        .round(db, now + chrono::Duration::minutes(6))
        .unwrap();
    watch::Rounds::default().round(db, now).unwrap();
    assert_eq!(inbox().len(), 1);
    assert!(inbox()[0].read, "it was unread again");

    std::fs::create_dir(&folder).unwrap();
    rounds
        .round(db, now + chrono::Duration::minutes(12))
        .unwrap();
    let solved = inbox();
    assert_eq!(solved.len(), 1);
    assert!(
        solved[0].title.starts_with("Solved: ") && solved[0].read,
        "{solved:?}"
    );
    assert_eq!(watch::warnings(db).unwrap(), []);

    // When it comes back, that is news.
    std::fs::remove_dir(&folder).unwrap();
    rounds
        .round(db, now + chrono::Duration::minutes(40))
        .unwrap();
    assert_eq!(inbox().len(), 2);
    assert!(!inbox()[0].read);

    // Turned off: no start is in danger.
    let off = Schedule {
        enabled: false,
        ..one
    };
    db.upsert_schedule(&off).unwrap();
    rounds
        .round(db, now + chrono::Duration::minutes(41))
        .unwrap();
    assert_eq!(watch::warnings(db).unwrap(), []);
    assert!(inbox()[0].read, "{:?}", inbox()[0]);
}

#[test]
fn one_that_cannot_be_looked_at_does_not_make_another_one_repeat() {
    let bench = Bench::new();
    let db = &bench.db;
    let dir = tempfile::tempdir().unwrap();
    nightly(db, &dir.path().join("gone"));
    let broken = flow("broken", Vec::new());
    db.upsert_workflow(&broken).unwrap();
    for id in ["a", "z"] {
        let mut one = schedule(&broken, json!({}));
        one.id = id.into();
        one.next_run_at = Some(Utc::now() + chrono::Duration::minutes(50));
        db.upsert_schedule(&one).unwrap();
    }
    (db.connection().unwrap())
        .execute(
            "UPDATE workflows SET definition = '{' WHERE id = 'broken'",
            [],
        )
        .unwrap();
    for _ in 0..2 {
        assert!(watch::Rounds::default().round(db, Utc::now()).is_err());
        assert_eq!(db.list_notifications(10, false).unwrap().len(), 1);
        assert_eq!(watch::warnings(db).unwrap().len(), 1);
    }
}

#[test]
fn another_problem_takes_the_place_of_the_first_item() {
    let bench = Bench::new();
    let db = &bench.db;
    let dir = tempfile::tempdir().unwrap();
    let folder = dir.path().join("gone");
    nightly(db, &folder);
    let mut rounds = watch::Rounds::default();
    let now = Utc::now();
    rounds.round(db, now).unwrap();
    let first = db.list_notifications(10, false).unwrap()[0].id;
    db.mark_notification_read(first).unwrap();

    let tell = step(
        "tell",
        "message",
        json!({"message": "Hi", "sendTo": "gone"}),
    );
    let wf = flow(
        "w",
        vec![file(json!({"action": "list", "path": folder})), tell],
    );
    db.upsert_workflow(&wf).unwrap();
    rounds
        .round(db, now + chrono::Duration::minutes(6))
        .unwrap();
    let inbox = db.list_notifications(10, false).unwrap();
    assert_eq!(inbox.len(), 1, "{inbox:?}");
    assert!(inbox[0].id != first && !inbox[0].read);
    assert!(inbox[0].body.contains("One more thing"), "{:?}", inbox[0]);
}

#[test]
fn a_start_that_is_far_away_is_looked_at_an_hour_before() {
    let bench = Bench::new();
    let db = &bench.db;
    let dir = tempfile::tempdir().unwrap();
    let folder = dir.path().join("invoices");
    std::fs::create_dir(&folder).unwrap();
    let mut one = nightly(db, &folder);
    let now = Utc::now();
    one.next_run_at = Some(now + chrono::Duration::hours(8));
    db.upsert_schedule(&one).unwrap();
    let mut rounds = watch::Rounds::default();
    rounds.round(db, now).unwrap();
    std::fs::remove_dir(&folder).unwrap();
    rounds.round(db, now + chrono::Duration::hours(6)).unwrap();
    assert_eq!(db.list_notifications(10, false).unwrap().len(), 0);
    rounds
        .round(db, now + chrono::Duration::minutes(7 * 60 + 5))
        .unwrap();
    assert_eq!(db.list_notifications(10, false).unwrap().len(), 1);
}
