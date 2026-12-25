//! The real program as another AI starts it: `orchevia mcp`, over pipes, in a
//! home of its own. No window, no network and no password store.

use std::io::{BufRead, BufReader, Read, Write};
use std::path::PathBuf;
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::mpsc::{channel, Receiver};
use std::time::Duration;

use orchevia_core::db::SqliteDb;
use orchevia_core::other_ais;
use orchevia_core::workflow::Workflow;
use orchevia_core::workflow_history::Change;
use serde_json::{json, Value};

const SOON: Duration = Duration::from_secs(60);
const META: &str = "io.modelcontextprotocol/";

/// A folder for one test, gone at its end.
struct Home(PathBuf);

impl Home {
    fn new() -> Self {
        let name = format!("orchevia-pipe-{}", uuid::Uuid::new_v4().simple());
        let home = std::env::temp_dir().join(name);
        std::fs::create_dir_all(&home).unwrap();
        Self(home)
    }

    fn data(&self) -> PathBuf {
        let base = if cfg!(target_os = "macos") {
            self.0.join("Library/Application Support")
        } else {
            self.0.join("data")
        };
        base.join("dev.orchevia.app")
    }

    fn db(&self) -> SqliteDb {
        std::fs::create_dir_all(self.data()).unwrap();
        SqliteDb::open(&self.data().join("orchevia.db")).unwrap()
    }

    /// Two workflows, of which other AIs may start one.
    fn with_workflows(&self) {
        let db = self.db();
        for (id, name) in [("say", "Say it"), ("other", "Private numbers")] {
            db.save_workflow_version(&says_topic(id, name), None, Change::default())
                .unwrap();
        }
        other_ais::switch(&db, "say", true).unwrap();
    }

    fn program(&self) -> Command {
        let mut command = Command::new(env!("CARGO_BIN_EXE_orchevia"));
        command
            .env("HOME", &self.0)
            .env("USERPROFILE", &self.0)
            .env("APPDATA", self.0.join("data"))
            .env("XDG_DATA_HOME", self.0.join("data"))
            .env("XDG_CONFIG_HOME", self.0.join("config"))
            .env("XDG_RUNTIME_DIR", &self.0)
            // The password store of this computer is not for a test.
            .env("DBUS_SESSION_BUS_ADDRESS", "unix:path=/nowhere/bus")
            // Nothing here needs a display.
            .env_remove("DISPLAY")
            .env_remove("WAYLAND_DISPLAY")
            .env_remove("ORCHEVIA_RUN")
            .current_dir(&self.0);
        command
    }
}

impl Drop for Home {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

/// One step writes a text with the topic in it, without any program.
fn says_topic(id: &str, name: &str) -> Workflow {
    serde_json::from_value(json!({
        "schemaVersion": 6, "id": id, "name": name,
        "inputs": [{"name": "topic", "required": true}],
        "nodes": [
            {"id": "start", "type": "start", "config": {}},
            {"id": "say", "type": "data", "label": "Say", "config": {"data": {
                "source": "x", "changes": [{"op": "text", "template": "about-{{input.topic}}"}]}}},
            {"id": "end", "type": "end", "config": {}},
        ],
        "edges": [
            {"id": "a", "source": "start", "target": "say"},
            {"id": "b", "source": "say", "target": "end"},
        ],
    }))
    .unwrap()
}

struct Server {
    child: Child,
    input: Option<ChildStdin>,
    lines: Receiver<String>,
}

impl Server {
    fn start(home: &Home) -> Self {
        let mut child = home
            .program()
            .arg("mcp")
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .unwrap();
        let input = child.stdin.take();
        let output = BufReader::new(child.stdout.take().unwrap());
        let (send, lines) = channel();
        std::thread::spawn(move || {
            for line in output.lines() {
                let _ = send.send(line.unwrap());
            }
        });
        Self {
            child,
            input,
            lines,
        }
    }

    fn say(&mut self, message: &Value) {
        writeln!(self.input.as_mut().unwrap(), "{message}").unwrap();
    }

    /// Every line of the output is a message: nothing else may go there.
    fn hear(&self) -> Value {
        let line = self.lines.recv_timeout(SOON).unwrap();
        let message: Value =
            serde_json::from_str(&line).unwrap_or_else(|e| panic!("{e} in the output: {line}"));
        assert_eq!(message["jsonrpc"], "2.0", "{line}");
        message
    }

    fn ask(&mut self, id: i64, method: &str, params: Value) -> Value {
        self.say(&json!({"jsonrpc": "2.0", "id": id, "method": method, "params": params}));
        loop {
            let message = self.hear();
            if message["id"] == id {
                return message;
            }
        }
    }

    /// The other app closes the pipe, and the program ends by itself.
    fn close(mut self) {
        drop(self.input.take());
        while let Ok(line) = self.lines.recv_timeout(SOON) {
            serde_json::from_str::<Value>(&line).unwrap_or_else(|e| panic!("{e}: {line}"));
        }
        let status = self.child.wait().unwrap();
        let mut said = String::new();
        let errors = self.child.stderr.take();
        errors.unwrap().read_to_string(&mut said).unwrap();
        assert!(status.success(), "{status}: {said}");
    }
}

impl Drop for Server {
    fn drop(&mut self) {
        let _ = self.child.kill();
    }
}

fn names(list: &Value) -> Vec<String> {
    let tools = list["result"]["tools"].as_array();
    let tools = tools.unwrap_or_else(|| panic!("{list}"));
    let name = |tool: &Value| tool["name"].as_str().unwrap().to_string();
    tools.iter().map(name).collect()
}

fn text(answer: &Value) -> &str {
    let text = answer["result"]["content"][0]["text"].as_str();
    text.unwrap_or_else(|| panic!("{answer}"))
}

/// What the run with this topic remembers about who started it.
fn started_by(home: &Home, topic: &str) -> Option<String> {
    let runs = home.db().list_runs(10).unwrap();
    let mut runs = runs.into_iter();
    let run = runs.find(|run| run.inputs.get("topic").is_some_and(|said| said == topic))?;
    Some(run.execution.started_by?.app)
}

#[test]
fn an_older_app_lists_and_starts_what_is_switched_on() {
    let home = Home::new();
    home.with_workflows();
    let mut server = Server::start(&home);
    let hello = server.ask(
        1,
        "initialize",
        json!({"protocolVersion": "2025-11-25", "capabilities": {},
            "clientInfo": {"name": "claude-ai", "version": "1"}}),
    );
    assert_eq!(hello["result"]["protocolVersion"], "2025-11-25", "{hello}");
    server.say(&json!({"jsonrpc": "2.0", "method": "notifications/initialized"}));
    let list = server.ask(2, "tools/list", json!({}));
    assert_eq!(names(&list), ["say_it", "orchevia_run_status"]);
    let call = json!({"name": "say_it", "arguments": {"topic": "otters"}});
    let answer = server.ask(3, "tools/call", call);
    assert!(text(&answer).contains("about-otters"), "{answer}");
    assert_ne!(answer["result"]["isError"], true, "{answer}");
    let call = json!({"name": "private_numbers", "arguments": {"topic": "otters"}});
    let refused = server.ask(4, "tools/call", call);
    assert!(
        refused["error"].is_object() || refused["result"]["isError"] == true,
        "{refused}"
    );
    server.close();
    let app = started_by(&home, "otters");
    assert_eq!(app.as_deref(), Some("Claude Desktop"));
    assert_eq!(home.db().list_runs(10).unwrap().len(), 1);
}

#[test]
fn a_newer_app_needs_no_handshake() {
    let home = Home::new();
    home.with_workflows();
    let mut server = Server::start(&home);
    let meta = |version: &str| {
        json!({
            format!("{META}protocolVersion"): version,
            format!("{META}clientCapabilities"): {},
            format!("{META}clientInfo"): {"name": "Test editor", "version": "1"},
        })
    };
    let now = meta("2026-07-28");
    let found = server.ask(1, "server/discover", json!({"_meta": now}));
    let versions = found["result"]["supportedVersions"].as_array();
    assert!(
        versions.is_some_and(|all| all.contains(&json!("2026-07-28"))),
        "{found}"
    );
    let list = server.ask(2, "tools/list", json!({"_meta": now}));
    assert_eq!(names(&list), ["say_it", "orchevia_run_status"]);
    let answer = server.ask(
        3,
        "tools/call",
        json!({"_meta": now, "name": "say_it", "arguments": {"topic": "beavers"}}),
    );
    assert!(text(&answer).contains("about-beavers"), "{answer}");
    let unknown = server.ask(4, "tools/list", json!({"_meta": meta("2031-01-01")}));
    assert_eq!(unknown["error"]["code"], -32022, "{unknown}");
    assert!(
        unknown["error"]["data"]["supported"].is_array(),
        "{unknown}"
    );
    server.close();
    let app = started_by(&home, "beavers");
    assert_eq!(app.as_deref(), Some("Test editor"));
}

#[test]
fn without_a_workspace_it_answers_and_offers_nothing() {
    let home = Home::new();
    let mut server = Server::start(&home);
    let hello = server.ask(
        1,
        "initialize",
        json!({"protocolVersion": "2025-06-18", "capabilities": {},
            "clientInfo": {"name": "codex-mcp-client", "version": "1"}}),
    );
    assert_eq!(hello["result"]["protocolVersion"], "2025-06-18", "{hello}");
    let list = server.ask(2, "tools/list", json!({}));
    assert_eq!(names(&list), ["orchevia_run_status"]);
    server.close();
}
