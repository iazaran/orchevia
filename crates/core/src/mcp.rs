//! Constrained MCP integration (Milestone 4).
//!
//! Users register local MCP servers (command + args). The child inherits
//! Orchevia's environment and gets the saved keys that its variables name;
//! no secret is stored with the server. Orchevia speaks minimal JSON-RPC
//! over stdio: `initialize` → `notifications/initialized` → `tools/list` →
//! `tools/call`, one request at a time. A server that knows only the versions
//! without a handshake (2026-07-28 on) gets `server/discover` instead, and
//! every request names the version. Timeouts and cancellation kill the
//! child; every invocation records server/tool provenance in run history.
//!
//! Imported workflows never auto-invoke MCP tools: execution is explicit, and
//! disabled/unknown servers fail closed.

use crate::awake::awake_time;
use crate::process::{CommandSpec, ProcessGroup, TERMINATE_GRACE};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashMap};
use std::io::{BufRead, BufReader, Write};
use std::process::{Child, ChildStdin, ChildStdout, Stdio};
use std::sync::{
    atomic::{AtomicBool, Ordering},
    Arc, Mutex,
};
use std::time::{Duration, Instant};

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct McpServerConfig {
    pub id: String,
    pub name: String,
    pub command: String,
    #[serde(default)]
    pub args: Vec<String>,
    #[serde(default = "enabled_default")]
    pub enabled: bool,
    /// Environment variables that get the value of a saved key (v1.2.0):
    /// variable to key name. The value stays in the credential store.
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub keys: BTreeMap<String, String>,
}

/// Mirrored by `variableNameOk` in `src/lib/keys.ts`.
fn variable_name_ok(name: &str) -> bool {
    name.starts_with(|c: char| c.is_ascii_alphabetic() || c == '_')
        && name.len() <= 100
        && name.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_')
}

fn enabled_default() -> bool {
    true
}

impl McpServerConfig {
    pub fn validate(&self) -> Vec<String> {
        let mut errors = Vec::new();
        if self.id.trim().is_empty() {
            errors.push("MCP server id must not be empty.".to_string());
        }
        if self.name.trim().is_empty() {
            errors.push("MCP server name must not be empty.".to_string());
        }
        if self.command.trim().is_empty() {
            errors.push("MCP server command must not be empty.".to_string());
        }
        for arg in &self.args {
            if arg.contains('\0') || arg.contains('\n') {
                errors.push(format!("MCP arg '{arg}' contains invalid characters."));
            }
        }
        for variable in self.keys.keys().filter(|name| !variable_name_ok(name)) {
            errors.push(format!(
                "'{variable}' is not a variable name. Use letters, digits and '_'."
            ));
        }
        errors
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct McpToolInfo {
    pub name: String,
    #[serde(default)]
    pub description: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub input_schema: Option<serde_json::Value>,
    /// The app says that this tool changes nothing (`readOnlyHint`). Nobody
    /// checked that, so it is only shown and never decides anything.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub says_reads_only: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct McpCallResult {
    pub server_id: String,
    pub server_name: String,
    pub tool: String,
    pub is_error: bool,
    pub text: String,
}

/// Check a server command resolves without spawning it.
pub fn server_command_available(config: &McpServerConfig) -> bool {
    crate::tools::find_executable(&config.command).is_some()
}

/// List tools (handshake + `tools/list`), bounded by `timeout`. A server
/// without any tool is an error, as there is nothing to choose from.
pub fn list_tools(
    config: &McpServerConfig,
    timeout: Duration,
    cancel: &Arc<AtomicBool>,
) -> Result<Vec<McpToolInfo>, String> {
    let (tools, stderr) = read_tools(config, timeout, cancel)?;
    if tools.is_empty() {
        return Err(format!(
            "Server '{}' listed no tools (it started, but tools/list came back empty). Server stderr: {stderr}",
            config.name
        ));
    }
    Ok(tools)
}

/// The same, where no tools at all is an answer too. Also returns what the
/// server wrote to its error output when there are none.
pub fn read_tools(
    config: &McpServerConfig,
    timeout: Duration,
    cancel: &Arc<AtomicBool>,
) -> Result<(Vec<McpToolInfo>, String), String> {
    if cancel.load(Ordering::SeqCst) {
        return Err("Cancelled.".to_string());
    }
    let SpawnedServer {
        mut child,
        group,
        pipes,
        stderr_log,
    } = spawn_server(config, timeout, cancel)?;
    let (result, _) = run_bounded(&mut child, &group, pipes, timeout, cancel, |pipes| {
        pipes.initialize()?;
        pipes.list_tools()
    });
    shutdown(child, group);
    match result {
        Err(e) => Err(format!(
            "{} Server stderr: {}",
            e,
            stderr_tail_wait(&stderr_log)
        )),
        Ok(tools) if tools.is_empty() => Ok((tools, stderr_tail_wait(&stderr_log))),
        Ok(tools) => Ok((tools, String::new())),
    }
}

/// Call one tool with JSON arguments, bounded by `timeout`.
pub fn call_tool(
    config: &McpServerConfig,
    tool: &str,
    arguments: &serde_json::Value,
    timeout: Duration,
    cancel: &Arc<AtomicBool>,
) -> Result<McpCallResult, String> {
    call_tool_and_tell(config, tool, arguments, timeout, cancel, &Arc::default())
}

/// The same. `asked` turns true right before the app gets the call: from then
/// on it may have done it, also when no answer comes.
pub(crate) fn call_tool_and_tell(
    config: &McpServerConfig,
    tool: &str,
    arguments: &serde_json::Value,
    timeout: Duration,
    cancel: &Arc<AtomicBool>,
    asked: &Arc<AtomicBool>,
) -> Result<McpCallResult, String> {
    if tool.trim().is_empty() {
        return Err("MCP tool name must not be empty.".to_string());
    }
    if cancel.load(Ordering::SeqCst) {
        return Err("Cancelled.".to_string());
    }
    let SpawnedServer {
        mut child,
        group,
        pipes,
        stderr_log,
    } = spawn_server(config, timeout, cancel)?;
    let tool_owned = tool.to_string();
    let tool_name = tool_owned.clone();
    let args_owned = arguments.clone();
    let asked = Arc::clone(asked);
    let server_id = config.id.clone();
    let server_name = config.name.clone();
    let (result, _) = run_bounded(&mut child, &group, pipes, timeout, cancel, move |pipes| {
        pipes.initialize()?;
        // The tool's own input schema says which values are numbers, lists
        // or objects; a server that cannot list its tools gets text.
        let listed = pipes.list_tools().unwrap_or_default();
        let schema = listed
            .iter()
            .find(|t| t.name == tool_owned)
            .and_then(|t| t.input_schema.as_ref());
        let args = coerce_arguments(&args_owned, schema);
        asked.store(true, Ordering::SeqCst);
        pipes.call_tool(&tool_owned, &args)
    });
    shutdown(child, group);
    let (is_error, text) =
        result.map_err(|e| format!("{} Server stderr: {}", e, stderr_tail_wait(&stderr_log)))?;
    Ok(McpCallResult {
        server_id,
        server_name,
        tool: tool_name,
        is_error,
        text,
    })
}

/// MCP Tool step values are text. A property the tool's input schema types
/// as a number, an integer, true/false, a list or an object gets the value
/// as that type when it reads as one (`5`, `true`, `["a","b"]`,
/// `{"k":1}`), and a list also takes one plain value as its only item.
/// Properties the schema allows as text, leaves untyped or does not name,
/// and values that do not read as the type, stay the text they were.
pub fn coerce_arguments(
    arguments: &serde_json::Value,
    schema: Option<&serde_json::Value>,
) -> serde_json::Value {
    let (Some(args), Some(properties)) = (
        arguments.as_object(),
        schema
            .and_then(|s| s.get("properties"))
            .and_then(serde_json::Value::as_object),
    ) else {
        return arguments.clone();
    };
    let mut out = args.clone();
    for (key, value) in &mut out {
        let (Some(text), Some(property)) = (value.as_str(), properties.get(key)) else {
            continue;
        };
        let types = schema_types(property);
        if types.is_empty() || types.contains(&"string") {
            continue;
        }
        if let Some(typed) = typed_value(text, &types, property) {
            *value = typed;
        }
    }
    serde_json::Value::Object(out)
}

/// The JSON types a schema property allows: `type` (one or a list), and the
/// types of its `anyOf` / `oneOf` choices.
fn schema_types(property: &serde_json::Value) -> Vec<&str> {
    let mut types = Vec::new();
    match property.get("type") {
        Some(serde_json::Value::String(t)) => types.push(t.as_str()),
        Some(serde_json::Value::Array(list)) => {
            types.extend(list.iter().filter_map(serde_json::Value::as_str));
        }
        _ => {}
    }
    for key in ["anyOf", "oneOf"] {
        for choice in property
            .get(key)
            .and_then(serde_json::Value::as_array)
            .into_iter()
            .flatten()
        {
            types.extend(schema_types(choice));
        }
    }
    types
}

fn typed_value(
    text: &str,
    types: &[&str],
    property: &serde_json::Value,
) -> Option<serde_json::Value> {
    use serde_json::Value;
    let parsed = serde_json::from_str::<Value>(text.trim()).ok();
    let allows = |t: &str| types.contains(&t);
    match &parsed {
        Some(Value::Number(_)) if allows("number") => return parsed,
        // JSON Schema counts 2.0 as an integer.
        Some(Value::Number(n)) if allows("integer") => {
            if n.is_i64() || n.is_u64() {
                return parsed;
            }
            if let Some(f) = n.as_f64().filter(|f| f.fract() == 0.0 && f.abs() < 9.0e15) {
                // Below 2^53 the float is exact, so the cast is too.
                #[allow(clippy::cast_possible_truncation)]
                return Some(Value::from(f as i64));
            }
        }
        Some(Value::Bool(_)) if allows("boolean") => return parsed,
        Some(Value::Array(_)) if allows("array") => return parsed,
        Some(Value::Object(_)) if allows("object") => return parsed,
        _ => {}
    }
    if allows("array") && !text.trim().is_empty() {
        // One plain value is a list of one, typed like the list's items
        // (the list's own, or those of the anyOf / oneOf choice that is a list).
        let items = array_items(property).map(schema_types).unwrap_or_default();
        let item = if items.is_empty() || items.contains(&"string") {
            None
        } else {
            typed_value(text, &items, &Value::Null)
        };
        return Some(Value::Array(vec![
            item.unwrap_or_else(|| Value::String(text.to_string()))
        ]));
    }
    None
}

/// The `items` schema of a property that is a list, directly or as one of
/// its `anyOf` / `oneOf` choices.
fn array_items(property: &serde_json::Value) -> Option<&serde_json::Value> {
    if let Some(items) = property.get("items") {
        return Some(items);
    }
    ["anyOf", "oneOf"].iter().find_map(|key| {
        property
            .get(*key)
            .and_then(serde_json::Value::as_array)?
            .iter()
            .find(|choice| schema_types(choice).contains(&"array"))
            .and_then(array_items)
    })
}

/// Call the first of `candidates` the server lists, in one session: start,
/// list tools, pick, call. `arguments` builds the call's arguments for the
/// tool picked, given its input schema when the server listed one. A server that cannot list its tools (or lists none) gets the
/// `fallback` tool called anyway, if given; one that lists tools without any
/// candidate gets an error naming them. Ticket steps use it to read Jira and
/// Shortcut servers alike.
pub fn call_first_listed(
    config: &McpServerConfig,
    candidates: &[&str],
    fallback: Option<&str>,
    arguments: impl FnOnce(&str, Option<&serde_json::Value>) -> Result<serde_json::Value, String>
        + Send
        + 'static,
    timeout: Duration,
    cancel: &Arc<AtomicBool>,
) -> Result<McpCallResult, String> {
    if cancel.load(Ordering::SeqCst) {
        return Err("Cancelled.".to_string());
    }
    let SpawnedServer {
        mut child,
        group,
        pipes,
        stderr_log,
    } = spawn_server(config, timeout, cancel)?;
    let wanted: Vec<String> = candidates.iter().map(|c| (*c).to_string()).collect();
    let fallback = fallback.map(str::to_string);
    let server_name = config.name.clone();
    let (result, _) = run_bounded(&mut child, &group, pipes, timeout, cancel, move |pipes| {
        pipes.initialize()?;
        let listed = pipes.list_tools().unwrap_or_default();
        let picked = wanted
            .iter()
            .find(|name| listed.iter().any(|t| &t.name == *name))
            .cloned()
            .or_else(|| fallback.filter(|_| listed.is_empty()));
        let Some(tool) = picked else {
            return Ok(Err(format!(
                "Server '{server_name}' has none of these tools: {}.",
                wanted.join(", ")
            )));
        };
        let schema = listed
            .iter()
            .find(|t| t.name == tool)
            .and_then(|t| t.input_schema.as_ref());
        let args = match arguments(&tool, schema) {
            Ok(args) => args,
            Err(e) => return Ok(Err(e)),
        };
        let (is_error, text) = pipes.call_tool(&tool, &args)?;
        Ok(Ok((tool, is_error, text)))
    });
    shutdown(child, group);
    let (tool, is_error, text) =
        result.map_err(|e| format!("{} Server stderr: {}", e, stderr_tail_wait(&stderr_log)))??;
    Ok(McpCallResult {
        server_id: config.id.clone(),
        server_name: config.name.clone(),
        tool,
        is_error,
        text,
    })
}

/// Spawn the server child (own process group on Unix), returning ownership of
/// the process, its group and pipes. The caller keeps the [`Child`] so
/// timeouts can stop it even while a worker thread blocks on stdio. Server
/// stderr is drained on a background thread into shared memory (capped tail)
/// so failures can quote the real cause — e.g. a missing env var — instead of
/// reporting a bare EOF.
fn spawn_server(
    config: &McpServerConfig,
    timeout: Duration,
    cancel: &Arc<AtomicBool>,
) -> Result<SpawnedServer, String> {
    if !config.enabled {
        return Err(format!("MCP server '{}' is disabled.", config.name));
    }
    let exe = crate::tools::require_executable(&config.command)
        .map_err(|message| format!("Failed to spawn MCP server '{}': {message}", config.command))?;
    let mut cmd = crate::process::command(&exe, &config.args);
    let mut secrets = Vec::new();
    let began = awake_time();
    for (variable, name) in &config.keys {
        let left = timeout.saturating_sub(awake_time() - began);
        let key = crate::keys::read_within(name, left, cancel)
            .map_err(|e| format!("'{}': {e}", config.name))?;
        cmd.env(variable, &key.value);
        secrets.push(key.value);
    }
    cmd.stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    crate::process::isolate_process_group(&mut cmd);
    let mut child = crate::process::spawn_retrying(|| cmd.spawn()).map_err(|e| {
        let e = crate::process::spawn_error(&cmd, e);
        format!("Failed to spawn MCP server '{}': {e}", config.command)
    })?;
    let group = ProcessGroup::of(&mut child)
        .map_err(|e| format!("Failed to spawn MCP server '{}': {e}", config.command))?;
    let stdin = child.stdin.take().ok_or("MCP server has no stdin.")?;
    let stdout = child.stdout.take().ok_or("MCP server has no stdout.")?;
    let stderr = child.stderr.take().ok_or("MCP server has no stderr.")?;
    let stderr_log: Arc<Mutex<String>> = Arc::new(Mutex::new(String::new()));
    std::thread::spawn({
        let log = Arc::clone(&stderr_log);
        let secrets = secrets.clone();
        move || {
            use std::io::Read;
            let mut handle = stderr;
            let mut buf = Vec::new();
            // Best effort: the child may be killed mid-read; whatever we got
            // is still more useful than nothing.
            let _ = handle.read_to_end(&mut buf);
            let text = crate::keys::hide(&String::from_utf8_lossy(&buf), &secrets);
            // Keep the tail — tracebacks and config errors land at the end.
            // Char-boundary safe: walk back at most TAIL_CHARS chars.
            const TAIL_CHARS: usize = 2000;
            let tail: String = text
                .chars()
                .rev()
                .take(TAIL_CHARS)
                .collect::<Vec<_>>()
                .into_iter()
                .rev()
                .collect();
            let tail = if tail.len() < text.len() {
                format!("…{tail}")
            } else {
                tail
            };
            if let Ok(mut guard) = log.lock() {
                *guard = tail;
            }
        }
    });
    Ok(SpawnedServer {
        child,
        group,
        pipes: McpPipes {
            stdin,
            stdout: BufReader::new(stdout),
            next_id: 1,
            stateless: false,
            secrets,
        },
        stderr_log,
    })
}

struct SpawnedServer {
    child: Child,
    group: ProcessGroup,
    pipes: McpPipes,
    stderr_log: Arc<Mutex<String>>,
}

/// One server that stays open for several calls: an AI service chooses its
/// tools one after the other (v1.2.0). Dropping it stops the server.
pub struct Session {
    config: McpServerConfig,
    /// The process and its group. Taken when the session ends.
    running: Option<(Child, ProcessGroup)>,
    /// `None` after a call that did not end well.
    pipes: Option<McpPipes>,
    stderr_log: Arc<Mutex<String>>,
    cancel: Arc<AtomicBool>,
}

impl Session {
    pub fn open(
        config: &McpServerConfig,
        timeout: Duration,
        cancel: &Arc<AtomicBool>,
    ) -> Result<Self, String> {
        let spawned = spawn_server(config, timeout, cancel)?;
        let mut session = Self {
            config: config.clone(),
            running: Some((spawned.child, spawned.group)),
            pipes: Some(spawned.pipes),
            stderr_log: spawned.stderr_log,
            cancel: Arc::clone(cancel),
        };
        session.exchange(timeout, McpPipes::initialize)?;
        Ok(session)
    }

    pub fn tools(&mut self, timeout: Duration) -> Result<Vec<McpToolInfo>, String> {
        self.exchange(timeout, McpPipes::list_tools)
    }

    /// Whether the tool failed, and what it answered.
    pub fn call(
        &mut self,
        tool: &str,
        arguments: &serde_json::Value,
        timeout: Duration,
    ) -> Result<(bool, String), String> {
        let (tool, arguments) = (tool.to_string(), arguments.clone());
        self.exchange(timeout, move |pipes| pipes.call_tool(&tool, &arguments))
    }

    fn exchange<T: Send + 'static>(
        &mut self,
        timeout: Duration,
        f: impl FnOnce(&mut McpPipes) -> Result<T, String> + Send + 'static,
    ) -> Result<T, String> {
        let name = &self.config.name;
        let (Some((child, group)), Some(pipes)) = (&mut self.running, self.pipes.take()) else {
            return Err(format!("'{name}' stopped."));
        };
        let (result, pipes) = run_bounded(child, group, pipes, timeout, &self.cancel, f);
        self.pipes = pipes;
        // The answer of a service that refuses is not the end of the server.
        result.map_err(|e| match e.starts_with(REFUSED) {
            true => e,
            false => format!(
                "'{name}': {e} Server stderr: {}",
                stderr_tail_wait(&self.stderr_log)
            ),
        })
    }
}

impl Drop for Session {
    fn drop(&mut self) {
        // The server ends by itself when nobody writes to it any more.
        self.pipes = None;
        if let Some((child, group)) = self.running.take() {
            shutdown(child, group);
        }
    }
}

/// Read the drained stderr tail, waiting briefly for the drain thread: it may
/// still be flushing right after the child was killed. Never blocks long and
/// never returns values — presence of text only where the caller quotes it.
fn stderr_tail_wait(log: &Arc<Mutex<String>>) -> String {
    for _ in 0..12 {
        let current = log.lock().map(|g| g.trim().to_string()).unwrap_or_default();
        if !current.is_empty() {
            return current;
        }
        std::thread::sleep(Duration::from_millis(25));
    }
    "(no stderr output)".to_string()
}

/// Run `f` on a detached worker thread while the calling thread enforces
/// `timeout` and cooperative cancellation; the server's process group is
/// stopped on expiry/cancel. The worker is never joined: a descendant that
/// still holds the server's stdout cannot keep this call from returning. The
/// pipes come back when the server can be used again.
fn run_bounded<T: Send + 'static>(
    child: &mut Child,
    group: &ProcessGroup,
    pipes: McpPipes,
    timeout: Duration,
    cancel: &Arc<AtomicBool>,
    f: impl FnOnce(&mut McpPipes) -> Result<T, String> + Send + 'static,
) -> (Result<T, String>, Option<McpPipes>) {
    let (tx, rx) = std::sync::mpsc::channel();
    let worker = std::thread::Builder::new()
        .name("orchevia-mcp".into())
        .spawn(move || {
            let mut owned = pipes;
            let result = f(&mut owned);
            let _ = tx.send((result, owned));
        });
    if let Err(e) = worker {
        return (Err(format!("MCP worker failed to start: {e}")), None);
    }
    let began = awake_time();
    loop {
        match rx.recv_timeout(Duration::from_millis(25)) {
            Ok((result, pipes)) => return (result, Some(pipes)),
            Err(std::sync::mpsc::RecvTimeoutError::Timeout) => {
                if cancel.load(Ordering::SeqCst) {
                    stop_server(child, group);
                    return (Err("Cancelled.".to_string()), None);
                }
                if awake_time() - began >= timeout {
                    stop_server(child, group);
                    let problem = format!(
                        "MCP exchange exceeded {}s and was killed.",
                        timeout.as_secs()
                    );
                    return (Err(problem), None);
                }
            }
            Err(std::sync::mpsc::RecvTimeoutError::Disconnected) => {
                return (Err("MCP worker vanished.".to_string()), None);
            }
        }
    }
}

/// `SIGTERM` the server's group, wait up to the grace period, then `SIGKILL`
/// whatever remains (e.g. the `node` process behind `npx`).
fn stop_server(child: &mut Child, group: &ProcessGroup) {
    group.terminate();
    #[cfg(not(unix))]
    let _ = child.kill();
    let deadline = Instant::now() + TERMINATE_GRACE;
    while Instant::now() < deadline && matches!(child.try_wait(), Ok(None)) {
        std::thread::sleep(Duration::from_millis(25));
    }
    group.kill();
    let _ = child.kill();
}

/// MCP servers run until told to stop; stop the whole tree after each exchange.
fn shutdown(mut child: Child, mut group: ProcessGroup) {
    stop_server(&mut child, &group);
    let _ = child.wait();
    group.release();
}

/// The first version without a handshake.
const STATELESS_VERSION: &str = "2026-07-28";

/// How an error begins that the server itself answered.
const REFUSED: &str = "MCP error:";

fn client_info() -> serde_json::Value {
    serde_json::json!({"name": "orchevia", "version": env!("CARGO_PKG_VERSION")})
}

struct McpPipes {
    stdin: ChildStdin,
    stdout: BufReader<ChildStdout>,
    next_id: i64,
    /// The server speaks a version without a handshake: every request says
    /// which one, and who asks.
    stateless: bool,
    /// Values of saved keys, kept out of answers and errors.
    secrets: Vec<String>,
}

impl McpPipes {
    fn send(&mut self, value: &serde_json::Value) -> Result<(), String> {
        let mut line = serde_json::to_string(value).map_err(|e| e.to_string())?;
        line.push('\n');
        self.stdin
            .write_all(line.as_bytes())
            .map_err(|e| format!("MCP write failed: {e}"))?;
        self.stdin
            .flush()
            .map_err(|e| format!("MCP flush failed: {e}"))?;
        Ok(())
    }

    /// The next message. Some servers print a greeting or a log line there
    /// too: like other clients do, Orchevia passes over what is no message.
    fn recv(&mut self) -> Result<serde_json::Value, String> {
        let mut other = String::new();
        loop {
            let mut line = Vec::new();
            let n = self
                .stdout
                .read_until(b'\n', &mut line)
                .map_err(|e| format!("MCP read failed: {e}"))?;
            if n == 0 {
                let closed = "MCP server closed stdout.";
                return Err(match other.is_empty() {
                    true => closed.into(),
                    false => format!("{closed} It last printed: {other}"),
                });
            }
            match serde_json::from_slice::<serde_json::Value>(&line) {
                Ok(message) if message.is_object() => return Ok(message),
                _ => {
                    let line = String::from_utf8_lossy(&line);
                    if !line.trim().is_empty() {
                        let hidden = crate::keys::hide(line.trim(), &self.secrets);
                        other = hidden.chars().take(300).collect();
                    }
                }
            }
        }
    }

    /// The server asks something itself. It gets an answer, so that it does not
    /// wait: it may ask whether Orchevia is still there, and nothing else.
    fn answer(&mut self, id: &serde_json::Value, method: &str) {
        let mut answer = serde_json::json!({"jsonrpc": "2.0", "id": id});
        match method {
            "ping" => answer["result"] = serde_json::json!({}),
            _ => {
                answer["error"] =
                    serde_json::json!({"code": -32601, "message": "Method not found"});
            }
        }
        // A server that does not read any more says so by its own answer.
        let _ = self.send(&answer);
    }

    fn request(
        &mut self,
        method: &str,
        mut params: serde_json::Value,
    ) -> Result<serde_json::Value, String> {
        let id = self.next_id;
        self.next_id += 1;
        if self.stateless {
            params["_meta"] = serde_json::json!({
                "io.modelcontextprotocol/protocolVersion": STATELESS_VERSION,
                "io.modelcontextprotocol/clientCapabilities": {},
                "io.modelcontextprotocol/clientInfo": client_info(),
            });
        }
        self.send(&serde_json::json!({
            "jsonrpc": "2.0",
            "id": id,
            "method": method,
            "params": params,
        }))?;
        loop {
            let msg = self.recv()?;
            // Its own questions have numbers of their own, also ours.
            if let Some(method) = msg["method"].as_str() {
                if !msg["id"].is_null() {
                    self.answer(&msg["id"], method);
                }
                continue;
            }
            // Skip other ids; match our response id.
            if msg.get("id").and_then(|v| v.as_i64()) == Some(id) {
                let part = |name: &str| {
                    let part = msg.get(name).cloned();
                    part.map(|part| crate::keys::hide_json(part, &self.secrets))
                };
                if let Some(error) = part("error") {
                    return Err(format!("{REFUSED} {error}"));
                }
                let mut result = part("result").ok_or("MCP response has no result.")?;
                // Whether a tool failed must not depend on the words in a key.
                let failed = msg["result"].get("isError").cloned();
                if let (Some(failed), Some(fields)) = (failed, result.as_object_mut()) {
                    fields.insert("isError".into(), failed);
                }
                return Ok(result);
            }
        }
    }

    /// Older versions begin with a handshake, 2026-07-28 has none. The
    /// handshake comes first: some older servers stop when anything else
    /// does, and a newer one has to refuse it with an error.
    fn initialize(&mut self) -> Result<(), String> {
        let greeted = self.request(
            "initialize",
            serde_json::json!({
                "protocolVersion": "2024-11-05",
                "capabilities": {},
                "clientInfo": client_info(),
            }),
        );
        match greeted {
            Ok(_) => self.send(&serde_json::json!({
                "jsonrpc": "2.0",
                "method": "notifications/initialized",
            })),
            Err(refused) if refused.starts_with(REFUSED) => self.discover(refused),
            Err(e) => Err(e),
        }
    }

    /// `refused` is what the server said to the handshake. It is the answer
    /// too when the server does not know this question either.
    fn discover(&mut self, refused: String) -> Result<(), String> {
        self.stateless = true;
        let found = match self.request("server/discover", serde_json::json!({})) {
            Ok(found) => found,
            Err(e) if e.starts_with(REFUSED) => {
                return Err(match e.contains("-32022") {
                    true => format!(
                        "The server speaks a version of MCP that Orchevia does not know. {e}"
                    ),
                    false => refused,
                });
            }
            Err(e) => return Err(e),
        };
        let versions: Vec<&str> = found["supportedVersions"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(serde_json::Value::as_str)
            .collect();
        if versions.contains(&STATELESS_VERSION) {
            return Ok(());
        }
        Err(format!(
            "The server speaks a version of MCP that Orchevia does not know: {}.",
            versions.join(", ")
        ))
    }

    fn list_tools(&mut self) -> Result<Vec<McpToolInfo>, String> {
        // Servers may page the list (`nextCursor`); a bound keeps a server
        // that never stops paging from holding the call.
        const MAX_PAGES: usize = 20;
        let mut listed = Vec::new();
        let mut cursor: Option<String> = None;
        for _ in 0..MAX_PAGES {
            let params = match &cursor {
                Some(cursor) => serde_json::json!({ "cursor": cursor }),
                None => serde_json::json!({}),
            };
            let result = self.request("tools/list", params)?;
            for t in result
                .get("tools")
                .and_then(|v| v.as_array())
                .into_iter()
                .flatten()
            {
                if let Some(name) = t.get("name").and_then(|v| v.as_str()) {
                    listed.push(McpToolInfo {
                        name: name.to_string(),
                        description: t
                            .get("description")
                            .and_then(|v| v.as_str())
                            .unwrap_or("")
                            .to_string(),
                        input_schema: t.get("inputSchema").cloned(),
                        says_reads_only: t["annotations"]["readOnlyHint"] == true,
                    });
                }
            }
            cursor = result
                .get("nextCursor")
                .and_then(|v| v.as_str())
                .filter(|c| !c.is_empty())
                .map(str::to_string);
            if cursor.is_none() {
                break;
            }
        }
        Ok(listed)
    }

    fn call_tool(
        &mut self,
        tool: &str,
        arguments: &serde_json::Value,
    ) -> Result<(bool, String), String> {
        let result = self.request(
            "tools/call",
            serde_json::json!({"name": tool, "arguments": arguments}),
        )?;
        // A newer server can ask back before it does something. Orchevia
        // says with every request that it cannot answer.
        if result["resultType"] == "input_required" {
            return Err("The app asks for more before it does this, and a step cannot answer. Give the step what it needs, or use another tool.".into());
        }
        let is_error = result
            .get("isError")
            .and_then(|v| v.as_bool())
            .unwrap_or(false);
        Ok((is_error, answer_text(&result)))
    }
}

/// The longest answer of an app that a step passes on.
const MAX_ANSWER: usize = 100_000;
/// What the result says when an app sent nothing that is text.
const NO_TEXT: &str =
    "The app sent a picture or another file and no text. A step can pass on only text.";

/// What a tool answered, as text: its texts, the texts of the files that it
/// sent, and the addresses of those that it only names.
fn answer_text(result: &serde_json::Value) -> String {
    let parts = result["content"].as_array().map_or(&[][..], Vec::as_slice);
    let texts: Vec<&str> = parts.iter().filter_map(|p| p["text"].as_str()).collect();
    let said = texts.join("\n");
    // Data stays alone: with anything beside it nobody could read it any more.
    let is_data = said.trim_start().starts_with(['{', '['])
        && serde_json::from_str::<serde::de::IgnoredAny>(&said).is_ok();
    let mut text = match is_data {
        true => said,
        false => {
            let all = parts.iter().filter_map(|part| match &part["text"] {
                serde_json::Value::String(text) => Some(text.clone()),
                _ => sent_file(part),
            });
            all.collect::<Vec<_>>().join("\n")
        }
    };
    if text.trim().is_empty() {
        match &result["structuredContent"] {
            serde_json::Value::Null if parts.iter().any(|p| p["text"].is_null()) => {
                text = NO_TEXT.into();
            }
            serde_json::Value::Null => {}
            data => text = data.to_string(),
        }
    }
    if let Some((end, _)) = text.char_indices().nth(MAX_ANSWER) {
        text.truncate(end);
        text.push_str(crate::process::CUT);
    }
    text
}

/// A file in an answer: its text, or where it is. Nothing for a picture and
/// for other files, whose bytes are no text for anybody.
fn sent_file(part: &serde_json::Value) -> Option<String> {
    if let Some(text) = part["resource"]["text"].as_str() {
        return Some(text.to_string());
    }
    let address = part["uri"]
        .as_str()
        .filter(|_| part["type"] == "resource_link")?;
    Some(match part["name"].as_str().map(str::trim) {
        Some(name) if !name.is_empty() => format!("{name}: {address}"),
        _ => address.to_string(),
    })
}

/// One line of an MCP server check.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct McpCheckItem {
    /// `found`, `started`, `listed` or `required`.
    pub id: &'static str,
    pub label: &'static str,
    /// `passed`, `warning`, `failed` or `skipped`.
    pub status: &'static str,
    pub detail: String,
    /// The next useful action when something is wrong.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub hint: Option<String>,
}

/// An explicit, bounded check of one MCP server: its program is found, it
/// starts and completes the MCP handshake, it lists its tools, and the tools
/// saved workflows use are among them. It never calls a tool.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct McpCheckReport {
    pub server_id: String,
    pub server_name: String,
    /// The worst item: `failed` > `warning` > `passed` > `skipped`.
    pub status: &'static str,
    pub items: Vec<McpCheckItem>,
    pub tools: Vec<McpToolInfo>,
    pub duration_ms: u64,
}

/// The tools saved workflows call on `server_id`: MCP steps' tools, and the
/// issue lookup Ticket steps use.
/// Joins tools of which a server needs only one (Ticket steps).
pub const ANY_OF: &str = " or ";

/// Whether the listed tools satisfy one required entry (a name, or names
/// joined by [`ANY_OF`]).
fn requirement_met(required: &str, tools: &[McpToolInfo]) -> bool {
    required
        .split(ANY_OF)
        .any(|name| tools.iter().any(|t| t.name == name))
}

pub fn required_tools(workflows: &[crate::workflow::Workflow], server_id: &str) -> Vec<String> {
    use crate::workflow::NodeKind;
    let mut tools: Vec<String> = Vec::new();
    for node in workflows.iter().flat_map(|w| &w.nodes) {
        if node.config.mcp_server_id.as_deref() != Some(server_id) {
            continue;
        }
        let tool = match node.kind {
            NodeKind::Mcp => node
                .config
                .mcp_tool
                .clone()
                .filter(|t| !t.trim().is_empty()),
            // Any one of the ticket tools will do (Jira or Shortcut).
            NodeKind::Ticket => Some(crate::ticket::TICKET_TOOLS.join(ANY_OF)),
            _ => None,
        };
        if let Some(tool) = tool {
            if !tools.contains(&tool) {
                tools.push(tool);
            }
        }
    }
    tools.sort();
    tools
}

fn check_item(
    id: &'static str,
    label: &'static str,
    status: &'static str,
    detail: impl Into<String>,
    hint: Option<&str>,
) -> McpCheckItem {
    McpCheckItem {
        id,
        label,
        status,
        detail: detail.into(),
        hint: hint.map(str::to_string),
    }
}

const FOUND: &str = "Program found";
const STARTED: &str = "Starts and completes the MCP handshake";
const LISTED: &str = "Lists its tools";
const REQUIRED: &str = "Has the tools your workflows use";

/// Run the check. Bounded by `timeout`, stopped by `cancel`; the server's
/// whole process tree is stopped afterwards.
pub fn check_server(
    config: &McpServerConfig,
    required: &[String],
    timeout: Duration,
    cancel: &Arc<AtomicBool>,
) -> McpCheckReport {
    let started_at = Instant::now();
    let mut items: Vec<McpCheckItem> = Vec::new();
    let mut tools: Vec<McpToolInfo> = Vec::new();
    let skip_rest = |items: &mut Vec<McpCheckItem>, why: &str| {
        for (id, label) in [
            ("started", STARTED),
            ("listed", LISTED),
            ("required", REQUIRED),
        ] {
            if !items.iter().any(|i| i.id == id) {
                items.push(check_item(id, label, "skipped", why, None));
            }
        }
    };
    if !config.enabled {
        items.push(check_item(
            "found",
            FOUND,
            "failed",
            "This server is turned off.",
            Some("Turn it on in its settings to check it."),
        ));
        skip_rest(&mut items, "Not checked: the server is off.");
    } else if let Some(path) = crate::tools::find_executable(&config.command) {
        items.push(check_item(
            "found",
            FOUND,
            "passed",
            path.to_string_lossy(),
            None,
        ));
        match check_exchange(config, timeout, cancel) {
            Err((phase, message, stderr)) => {
                let tail = if stderr.is_empty() {
                    String::new()
                } else {
                    format!(
                        " Its error output: {}",
                        stderr.chars().take(600).collect::<String>()
                    )
                };
                if message == "Cancelled." {
                    skip_rest(&mut items, "Cancelled.");
                } else if phase == "list" {
                    items.push(check_item(
                        "started",
                        STARTED,
                        "passed",
                        "It answered the handshake.",
                        None,
                    ));
                    items.push(check_item(
                        "listed",
                        LISTED,
                        "failed",
                        format!("{message}{tail}"),
                        Some("The server may need environment variables (tokens, URLs) set before Orchevia starts, or a newer version."),
                    ));
                    skip_rest(&mut items, "Not checked: no tool list.");
                } else {
                    let hint = if message.contains("exceeded") {
                        "It started but did not answer in time. Check its arguments and environment variables; a first run through npx or uvx may need longer to download."
                    } else {
                        "Run the command in a terminal to see why it stops, or check that it is an MCP server that speaks over stdio."
                    };
                    items.push(check_item(
                        "started",
                        STARTED,
                        "failed",
                        format!("{message}{tail}"),
                        Some(hint),
                    ));
                    skip_rest(&mut items, "Not checked: the server did not start.");
                }
            }
            Ok(listed) => {
                tools = listed;
                items.push(check_item(
                    "started",
                    STARTED,
                    "passed",
                    "It answered the handshake.",
                    None,
                ));
                if tools.is_empty() {
                    items.push(check_item(
                        "listed",
                        LISTED,
                        "warning",
                        "It started but lists no tools.",
                        Some("Check that its environment variables are set; some servers only offer tools once signed in."),
                    ));
                } else {
                    let names: Vec<&str> = tools.iter().map(|t| t.name.as_str()).take(8).collect();
                    items.push(check_item(
                        "listed",
                        LISTED,
                        "passed",
                        format!(
                            "{} tool{}: {}{}",
                            tools.len(),
                            if tools.len() == 1 { "" } else { "s" },
                            names.join(", "),
                            if tools.len() > names.len() {
                                ", …"
                            } else {
                                ""
                            }
                        ),
                        None,
                    ));
                }
                let missing: Vec<&String> = required
                    .iter()
                    .filter(|name| !requirement_met(name, &tools))
                    .collect();
                items.push(if required.is_empty() {
                    check_item("required", REQUIRED, "skipped", "No saved workflow uses a tool from this server.", None)
                } else if missing.is_empty() {
                    check_item(
                        "required",
                        REQUIRED,
                        "passed",
                        format!("Every tool your workflows use is listed: {}.", required.join("; ")),
                        None,
                    )
                } else {
                    check_item(
                        "required",
                        REQUIRED,
                        "failed",
                        format!(
                            "Missing: {}.",
                            missing.iter().map(|s| s.as_str()).collect::<Vec<_>>().join(", ")
                        ),
                        Some("Check the tool names in the steps that use this server, or update the server."),
                    )
                });
            }
        }
    } else {
        items.push(check_item(
            "found",
            FOUND,
            "failed",
            format!("'{}' was not found on PATH or as a file.", config.command),
            Some("Install it, or set the full path to the program in this server's settings."),
        ));
        skip_rest(&mut items, "Not checked: the program was not found.");
    }
    let rank = |status: &str| match status {
        "failed" => 3,
        "warning" => 2,
        "passed" => 1,
        _ => 0,
    };
    let status = items
        .iter()
        .map(|i| i.status)
        .max_by_key(|s| rank(s))
        .unwrap_or("skipped");
    McpCheckReport {
        server_id: config.id.clone(),
        server_name: config.name.clone(),
        status,
        items,
        tools,
        duration_ms: started_at.elapsed().as_millis().min(u128::from(u64::MAX)) as u64,
    }
}

/// Handshake then `tools/list`; an error names the phase it stopped in
/// (`start`, `initialize` or `list`) and carries the server's error output.
fn check_exchange(
    config: &McpServerConfig,
    timeout: Duration,
    cancel: &Arc<AtomicBool>,
) -> Result<Vec<McpToolInfo>, (&'static str, String, String)> {
    if cancel.load(Ordering::SeqCst) {
        return Err(("start", "Cancelled.".into(), String::new()));
    }
    let SpawnedServer {
        mut child,
        group,
        pipes,
        stderr_log,
    } = spawn_server(config, timeout, cancel).map_err(|e| ("start", e, String::new()))?;
    let phase = Arc::new(Mutex::new("initialize"));
    let reached = Arc::clone(&phase);
    let (result, _) = run_bounded(&mut child, &group, pipes, timeout, cancel, move |pipes| {
        pipes.initialize()?;
        if let Ok(mut current) = reached.lock() {
            *current = "list";
        }
        pipes.list_tools()
    });
    shutdown(child, group);
    let phase = phase.lock().map(|p| *p).unwrap_or("initialize");
    result.map_err(|e| (phase, e, stderr_tail_wait(&stderr_log)))
}

/// Probe a server command with `--version`-style courtesy: MCP servers speak
/// stdio, so availability is just "resolves on PATH / is a file".
pub fn probe_server(config: &McpServerConfig) -> HashMap<String, String> {
    let mut info = HashMap::new();
    info.insert("id".to_string(), config.id.clone());
    info.insert("name".to_string(), config.name.clone());
    info.insert(
        "available".to_string(),
        server_command_available(config).to_string(),
    );
    info
}

/// Human-readable argv preview (display only, no shell involved).
pub fn preview_server(config: &McpServerConfig) -> String {
    let spec = CommandSpec {
        executable: config.command.clone(),
        args: config.args.clone(),
        working_dir: None,
        stdin: None,
    };
    spec.preview()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::Duration;

    /// Fixture MCP server: minimal JSON-RPC over stdio in sh.
    fn fixture_config() -> (tempfile::TempDir, McpServerConfig) {
        let dir = tempfile::tempdir().expect("tempdir");
        let script = dir.path().join("fake-mcp.sh");
        std::fs::write(
            &script,
            r#"#!/bin/sh
# Minimal MCP fixture over newline-delimited JSON-RPC.
while IFS= read -r line; do
  case "$line" in
    *'"method":"initialize"'*)
      printf '%s\n' "$line" > "$0.init"
      n=$(printf '%s' "$line" | sed 's/.*"id":\([0-9]*\).*/\1/')
      printf '{"jsonrpc":"2.0","id":%s,"result":{"protocolVersion":"2024-11-05","capabilities":{},"serverInfo":{"name":"fake","version":"0"}}}\n' "$n"
      ;;
    *'"method":"tools/list"'*)
      n=$(printf '%s' "$line" | sed 's/.*"id":\([0-9]*\).*/\1/')
      printf '{"jsonrpc":"2.0","id":%s,"result":{"tools":[{"name":"jira_get_issue","description":"Get a Jira issue","inputSchema":{"type":"object","properties":{"key":{"type":"string"}},"required":["key"]}}]}}\n' "$n"
      ;;
    *'"method":"tools/call"'*)
      n=$(printf '%s' "$line" | sed 's/.*"id":\([0-9]*\).*/\1/')
      # As an argument, not the format: macOS sh (bash) would turn \" into ".
      printf '%s\n' '{"jsonrpc":"2.0","id":'"$n"',"result":{"content":[{"type":"text","text":"{\"key\":\"DEV-1234\",\"summary\":\"Cart bug\"}"}],"isError":false}}'
      ;;
    *) ;;
  esac
done
"#,
        )
        .expect("write fixture");
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            std::fs::set_permissions(&script, std::fs::Permissions::from_mode(0o755))
                .expect("chmod");
        }
        (
            dir,
            McpServerConfig {
                id: "jira".into(),
                name: "Jira MCP".into(),
                command: script.to_string_lossy().into_owned(),
                args: vec![],
                enabled: true,
                keys: Default::default(),
            },
        )
    }

    fn cancel_flag() -> Arc<AtomicBool> {
        Arc::new(AtomicBool::new(false))
    }

    fn statuses(report: &McpCheckReport) -> Vec<(&'static str, &'static str)> {
        report.items.iter().map(|i| (i.id, i.status)).collect()
    }

    fn script_config(dir: &tempfile::TempDir, name: &str, body: &str) -> McpServerConfig {
        use crate::process::test_support::PermissionsExt;
        let script = dir.path().join(name);
        std::fs::write(&script, format!("#!/bin/sh\n{body}\n")).expect("script");
        std::fs::set_permissions(&script, std::fs::Permissions::from_mode(0o755)).expect("chmod");
        McpServerConfig {
            id: name.into(),
            name: name.into(),
            command: script.to_string_lossy().into_owned(),
            args: vec![],
            enabled: true,
            keys: Default::default(),
        }
    }

    /// Only a clear yes counts, and the rest of what an app says is left out.
    #[cfg(any(unix, windows))]
    #[test]
    fn an_app_can_say_that_a_tool_only_reads() {
        let dir = tempfile::tempdir().expect("tempdir");
        let config = script_config(
            &dir,
            "says",
            r#"while IFS= read -r line; do
  n=$(printf '%s' "$line" | sed 's/.*"id":\([0-9]*\).*/\1/')
  case "$line" in
    *'"method":"initialize"'*) printf '{"jsonrpc":"2.0","id":%s,"result":{"protocolVersion":"2025-06-18","capabilities":{},"serverInfo":{"name":"says","version":"0"}}}\n' "$n" ;;
    *'"method":"tools/list"'*) printf '{"jsonrpc":"2.0","id":%s,"result":{"tools":[{"name":"find","annotations":{"readOnlyHint":true}},{"name":"send","annotations":{"readOnlyHint":false}},{"name":"odd","annotations":{"readOnlyHint":"true"}},{"name":"silent"}]}}\n' "$n" ;;
  esac
done"#,
        );
        let tools = list_tools(&config, Duration::from_secs(10), &cancel_flag()).expect("tools");
        let says: Vec<bool> = tools.iter().map(|tool| tool.says_reads_only).collect();
        assert_eq!(says, [true, false, false, false]);
    }

    #[cfg(any(unix, windows))]
    #[test]
    fn one_session_calls_the_first_tool_the_server_lists() {
        let (_dir, config) = fixture_config();
        // Ticket steps need one of these; this server only has the Jira one.
        let report = check_server(
            &config,
            &["jira_get_issue or stories-get-by-id".into()],
            Duration::from_secs(10),
            &cancel_flag(),
        );
        assert_eq!(report.status, "passed", "{report:#?}");
        let init: serde_json::Value = serde_json::from_slice(
            &std::fs::read(format!("{}.init", config.command)).expect("initialize request"),
        )
        .expect("parse request");
        assert_eq!(
            init["params"]["clientInfo"]["version"],
            env!("CARGO_PKG_VERSION")
        );
        let result = call_first_listed(
            &config,
            &["stories-get-by-id", "jira_get_issue"],
            None,
            |tool, _| Ok(serde_json::json!({ "tool": tool })),
            Duration::from_secs(10),
            &cancel_flag(),
        )
        .expect("call");
        assert_eq!(result.tool, "jira_get_issue");
        assert!(result.text.contains("Cart bug"), "{}", result.text);
        let none = call_first_listed(
            &config,
            &["stories-get-by-id"],
            None,
            |_, _| Ok(serde_json::json!({})),
            Duration::from_secs(10),
            &cancel_flag(),
        );
        assert_eq!(
            none.expect_err("no such tool"),
            "Server 'Jira MCP' has none of these tools: stories-get-by-id."
        );
        // Listing tools without a candidate is an error even with a
        // fallback: the server answered, and the names say what is missing.
        let listed = call_first_listed(
            &config,
            &["stories-get-by-id"],
            Some("jira_get_issue"),
            |_, _| Ok(serde_json::json!({})),
            Duration::from_secs(10),
            &cancel_flag(),
        );
        assert!(listed.is_err());
        // A server that cannot list still gets the fallback call, as Ticket
        // steps called the Jira tool before they listed tools.
        let dir = tempfile::tempdir().expect("tempdir");
        let unlisted = script_config(
            &dir,
            "unlisted",
            r#"while IFS= read -r line; do
  n=$(printf '%s' "$line" | sed 's/.*"id":\([0-9]*\).*/\1/')
  case "$line" in
    *'"method":"initialize"'*) printf '{"jsonrpc":"2.0","id":%s,"result":{"protocolVersion":"2024-11-05","capabilities":{}}}\n' "$n" ;;
    *'"method":"tools/list"'*) printf '{"jsonrpc":"2.0","id":%s,"error":{"code":-32601,"message":"Method not found"}}\n' "$n" ;;
    *'"method":"tools/call"'*) printf '{"jsonrpc":"2.0","id":%s,"result":{"content":[{"type":"text","text":"called"}]}}\n' "$n" ;;
  esac
done"#,
        );
        let fallback = call_first_listed(
            &unlisted,
            &["stories-get-by-id"],
            Some("jira_get_issue"),
            |tool, _| Ok(serde_json::json!({ "tool": tool })),
            Duration::from_secs(10),
            &cancel_flag(),
        )
        .expect("fallback");
        assert_eq!(fallback.tool, "jira_get_issue");
        assert_eq!(fallback.text, "called");
    }

    /// A server of 2026-07-28 or later: no handshake, and every request has to
    /// name the version.
    fn stateless_config(dir: &tempfile::TempDir, versions: &str) -> McpServerConfig {
        script_config(
            dir,
            "stateless",
            &r#"while IFS= read -r line; do
  printf '%s\n' "$line" >> "$0.log"
  n=$(printf '%s' "$line" | sed 's/.*"id":\([0-9]*\).*/\1/')
  case "$line" in
    *'"method":"initialize"'*) printf '{"jsonrpc":"2.0","id":%s,"error":{"code":-32601,"message":"Method not found"}}\n' "$n" ;;
    *'"io.modelcontextprotocol/protocolVersion":"2026-07-28"'*)
      case "$line" in
        *'"method":"server/discover"'*) printf '{"jsonrpc":"2.0","id":%s,"result":{"resultType":"complete","supportedVersions":[VERSIONS],"capabilities":{"tools":{}},"ttlMs":0,"cacheScope":"private"}}\n' "$n" ;;
        *'"method":"tools/list"'*) printf '{"jsonrpc":"2.0","id":%s,"result":{"resultType":"complete","ttlMs":0,"cacheScope":"private","tools":[{"name":"look_up","inputSchema":{"type":"object"}},{"name":"ask_back","inputSchema":{"type":"object"}}]}}\n' "$n" ;;
        *'"name":"ask_back"'*) printf '{"jsonrpc":"2.0","id":%s,"result":{"resultType":"input_required","inputRequests":{}}}\n' "$n" ;;
        *'"method":"tools/call"'*) printf '{"jsonrpc":"2.0","id":%s,"result":{"resultType":"complete","content":[{"type":"text","text":"found"}]}}\n' "$n" ;;
      esac ;;
    *) printf '{"jsonrpc":"2.0","id":%s,"error":{"code":-32602,"message":"No version"}}\n' "$n" ;;
  esac
done"#
                .replace("VERSIONS", versions),
        )
    }

    #[test]
    fn a_server_without_a_handshake_works_too() {
        let dir = tempfile::tempdir().expect("tempdir");
        let config = stateless_config(&dir, r#""2026-07-28""#);
        let wait = Duration::from_secs(10);
        let report = check_server(&config, &["look_up".into()], wait, &cancel_flag());
        assert_eq!(report.status, "passed", "{report:#?}");
        let none = serde_json::json!({});
        let found = call_tool(&config, "look_up", &none, wait, &cancel_flag()).expect("call");
        assert_eq!((found.is_error, found.text.as_str()), (false, "found"));
        // The handshake comes first, as some older servers stop without it.
        let log = std::fs::read_to_string(format!("{}.log", config.command)).expect("log");
        let methods: Vec<String> = log
            .lines()
            .take(3)
            .map(|line| serde_json::from_str::<serde_json::Value>(line).expect("json"))
            .map(|request| request["method"].as_str().unwrap_or_default().to_string())
            .collect();
        assert_eq!(methods, ["initialize", "server/discover", "tools/list"]);
        // A tool that asks back did not do anything: that is not an empty answer.
        let asks = call_tool(&config, "ask_back", &none, wait, &cancel_flag());
        assert!(asks.expect_err("asks").contains("asks for more"));
    }

    #[test]
    fn a_server_of_an_unknown_version_says_which_it_speaks() {
        let dir = tempfile::tempdir().expect("tempdir");
        let config = stateless_config(&dir, r#""2031-01-01""#);
        let wait = Duration::from_secs(10);
        let error = list_tools(&config, wait, &cancel_flag()).expect_err("unknown");
        assert!(
            error.contains("that Orchevia does not know: 2031-01-01."),
            "{error}"
        );
        // An older server that refuses for its own reason is quoted with it.
        let refuses = script_config(
            &dir,
            "refuses",
            r#"while IFS= read -r line; do
  n=$(printf '%s' "$line" | sed 's/.*"id":\([0-9]*\).*/\1/')
  case "$line" in
    *'"method":"initialize"'*) printf '{"jsonrpc":"2.0","id":%s,"error":{"code":-32000,"message":"Sign in first"}}\n' "$n" ;;
    *) printf '{"jsonrpc":"2.0","id":%s,"error":{"code":-32601,"message":"Method not found"}}\n' "$n" ;;
  esac
done"#,
        );
        let error = list_tools(&refuses, wait, &cancel_flag()).expect_err("refused");
        assert!(error.contains("Sign in first"), "{error}");
    }

    #[test]
    fn values_take_the_type_the_tool_asks_for() {
        let schema = serde_json::json!({
            "type": "object",
            "properties": {
                "query": {"type": "string"},
                "limit": {"type": "integer"},
                "score": {"type": "number"},
                "exact": {"type": "boolean"},
                "urls": {"type": "array", "items": {"type": "string"}},
                "ids": {"type": "array", "items": {"type": "integer"}},
                "options": {"type": "object"},
                "either": {"anyOf": [{"type": "number"}, {"type": "string"}]},
                "maybe": {"type": ["integer", "null"]},
                "pages": {"anyOf": [{"type": "array", "items": {"type": "integer"}}, {"type": "null"}]},
                "free": {}
            }
        });
        let args = serde_json::json!({
            "query": "42",
            "limit": " 5 ",
            "score": "0.5",
            "exact": "true",
            "urls": "https://example.com",
            "ids": "7",
            "options": "{\"depth\": 2}",
            "either": "3",
            "maybe": "4",
            "pages": "7",
            "free": "[1]",
            "unknown": "1"
        });
        assert_eq!(
            coerce_arguments(&args, Some(&schema)),
            serde_json::json!({
                "query": "42",
                "limit": 5,
                "score": 0.5,
                "exact": true,
                "urls": ["https://example.com"],
                "ids": [7],
                "options": {"depth": 2},
                "either": "3",
                "maybe": 4,
                "pages": [7],
                "free": "[1]",
                "unknown": "1"
            })
        );
        // A JSON list stays a list; what does not read as the type stays text.
        let more = serde_json::json!({
            "urls": "[\"https://a.example\", \"https://b.example\"]",
            "limit": "1.5",
            "maybe": "2.0",
            "exact": "yes",
            "options": "depth=2",
            "urls_blank": ""
        });
        assert_eq!(
            coerce_arguments(&more, Some(&schema)),
            serde_json::json!({
                "urls": ["https://a.example", "https://b.example"],
                "limit": "1.5",
                "maybe": 2,
                "exact": "yes",
                "options": "depth=2",
                "urls_blank": ""
            })
        );
        // No schema, or none with properties: the text as it was.
        assert_eq!(coerce_arguments(&args, None), args);
        assert_eq!(
            coerce_arguments(&args, Some(&serde_json::json!({"type": "object"}))),
            args
        );
    }

    #[cfg(any(unix, windows))]
    #[test]
    fn a_call_sends_values_typed_by_the_listed_schema() {
        let dir = tempfile::tempdir().expect("tempdir");
        // The server echoes the arguments it received.
        let config = script_config(
            &dir,
            "typed",
            r#"while IFS= read -r line; do
  n=$(printf '%s' "$line" | sed 's/.*"id":\([0-9]*\).*/\1/')
  case "$line" in
    *'"method":"initialize"'*) printf '{"jsonrpc":"2.0","id":%s,"result":{"protocolVersion":"2024-11-05","capabilities":{}}}\n' "$n" ;;
    *'"method":"tools/list"'*) printf '{"jsonrpc":"2.0","id":%s,"result":{"tools":[{"name":"search","inputSchema":{"type":"object","properties":{"query":{"type":"string"},"limit":{"type":"integer"}}}}]}}\n' "$n" ;;
    *'"method":"tools/call"'*)
      case "$line" in
        *'"limit":3'*) text=typed ;;
        *) text=text ;;
      esac
      printf '{"jsonrpc":"2.0","id":%s,"result":{"content":[{"type":"text","text":"%s"}]}}\n' "$n" "$text" ;;
  esac
done"#,
        );
        let result = call_tool(
            &config,
            "search",
            &serde_json::json!({"query": "cats", "limit": "3"}),
            Duration::from_secs(10),
            &cancel_flag(),
        )
        .expect("call");
        assert_eq!(result.text, "typed");
    }

    #[cfg(any(unix, windows))]
    #[test]
    fn a_paged_tool_list_is_read_to_the_end() {
        let dir = tempfile::tempdir().expect("tempdir");
        let config = script_config(
            &dir,
            "paged",
            r#"while IFS= read -r line; do
  n=$(printf '%s' "$line" | sed 's/.*"id":\([0-9]*\).*/\1/')
  case "$line" in
    *'"method":"initialize"'*) printf '{"jsonrpc":"2.0","id":%s,"result":{"protocolVersion":"2024-11-05","capabilities":{}}}\n' "$n" ;;
    *'"cursor":"p2"'*) printf '{"jsonrpc":"2.0","id":%s,"result":{"tools":[{"name":"stories-get-by-id"}]}}\n' "$n" ;;
    *'"method":"tools/list"'*) printf '{"jsonrpc":"2.0","id":%s,"result":{"tools":[{"name":"stories-search"}],"nextCursor":"p2"}}\n' "$n" ;;
  esac
done"#,
        );
        let tools = list_tools(&config, Duration::from_secs(10), &cancel_flag()).expect("tools");
        let names: Vec<&str> = tools.iter().map(|t| t.name.as_str()).collect();
        assert_eq!(names, ["stories-search", "stories-get-by-id"]);
    }

    #[cfg(any(unix, windows))]
    #[test]
    fn a_working_server_passes_and_names_missing_workflow_tools() {
        let (_dir, config) = fixture_config();
        let report = check_server(
            &config,
            &["jira_get_issue".into()],
            Duration::from_secs(10),
            &cancel_flag(),
        );
        assert_eq!(report.status, "passed", "{report:#?}");
        assert_eq!(
            statuses(&report),
            [
                ("found", "passed"),
                ("started", "passed"),
                ("listed", "passed"),
                ("required", "passed")
            ]
        );
        assert_eq!(report.tools[0].name, "jira_get_issue");
        let missing = check_server(
            &config,
            &["jira_search".into(), "jira_get_issue".into()],
            Duration::from_secs(10),
            &cancel_flag(),
        );
        assert_eq!(missing.status, "failed");
        assert_eq!(missing.items[3].detail, "Missing: jira_search.");
        let unused = check_server(&config, &[], Duration::from_secs(10), &cancel_flag());
        assert_eq!(unused.items[3].status, "skipped");
    }

    #[cfg(any(unix, windows))]
    #[test]
    fn a_server_that_stops_or_stays_silent_says_where_and_what_to_do() {
        let dir = tempfile::tempdir().expect("tempdir");
        let crash = script_config(&dir, "crash", "echo 'JIRA_URL is not set' >&2; exit 3");
        let report = check_server(&crash, &[], Duration::from_secs(10), &cancel_flag());
        assert_eq!(
            statuses(&report),
            [
                ("found", "passed"),
                ("started", "failed"),
                ("listed", "skipped"),
                ("required", "skipped")
            ]
        );
        assert!(
            report.items[1].detail.contains("JIRA_URL is not set"),
            "{report:#?}"
        );
        assert!(report.items[1].hint.is_some());
        let silent = script_config(&dir, "silent", "sleep 30");
        let started = Instant::now();
        let report = check_server(&silent, &[], Duration::from_secs(1), &cancel_flag());
        assert!(started.elapsed() < Duration::from_secs(10), "bounded");
        assert_eq!(report.items[1].status, "failed");
        assert!(report.items[1]
            .hint
            .as_deref()
            .unwrap_or("")
            .contains("did not answer in time"));
        let cancelled = Arc::new(AtomicBool::new(true));
        let report = check_server(&silent, &[], Duration::from_secs(10), &cancelled);
        assert!(
            report.items[1..].iter().all(|i| i.status == "skipped"),
            "{report:#?}"
        );
    }

    #[test]
    fn a_missing_or_disabled_server_is_not_started() {
        let missing = McpServerConfig {
            id: "m".into(),
            name: "m".into(),
            command: "no-such-mcp-server-v020".into(),
            args: vec![],
            enabled: true,
            keys: Default::default(),
        };
        let report = check_server(&missing, &[], Duration::from_secs(1), &cancel_flag());
        assert_eq!(report.items[0].status, "failed");
        assert!(report.items[0]
            .hint
            .as_deref()
            .unwrap_or("")
            .contains("full path"));
        let off = McpServerConfig {
            enabled: false,
            ..missing
        };
        let report = check_server(&off, &[], Duration::from_secs(1), &cancel_flag());
        assert_eq!(report.items[0].detail, "This server is turned off.");
        assert_eq!(report.status, "failed");
    }

    #[test]
    fn workflows_name_the_tools_they_need_from_a_server() {
        let workflow: crate::workflow::Workflow = serde_json::from_value(serde_json::json!({
            "schemaVersion": 6, "id": "w", "name": "W",
            "nodes": [
                {"id": "a", "type": "mcp", "position": {"x":0,"y":0}, "config": {"mcpServerId": "jira", "mcpTool": "jira_search"}},
                {"id": "b", "type": "ticket", "position": {"x":0,"y":0}, "config": {"mcpServerId": "jira", "ticketKey": "X-1"}},
                {"id": "c", "type": "mcp", "position": {"x":0,"y":0}, "config": {"mcpServerId": "other", "mcpTool": "x"}}
            ],
            "edges": []
        }))
        .expect("workflow");
        assert_eq!(
            required_tools(&[workflow], "jira"),
            ["jira_get_issue or stories-get-by-id", "jira_search"]
        );
    }

    #[test]
    fn config_validation_rejects_blanks() {
        let bad = McpServerConfig {
            id: "".into(),
            name: "".into(),
            command: "".into(),
            args: vec![],
            enabled: true,
            keys: Default::default(),
        };
        assert!(!bad.validate().is_empty());
    }

    #[test]
    fn lists_tools_from_fixture_server() {
        let (_dir, config) = fixture_config();
        let tools =
            list_tools(&config, Duration::from_secs(10), &cancel_flag()).expect("list tools");
        assert_eq!(tools.len(), 1);
        assert_eq!(tools[0].name, "jira_get_issue");
        assert_eq!(
            tools[0]
                .input_schema
                .as_ref()
                .and_then(|schema| schema.get("required")),
            Some(&serde_json::json!(["key"]))
        );
    }

    #[test]
    fn calls_tool_and_returns_text() {
        let (_dir, config) = fixture_config();
        let result = call_tool(
            &config,
            "jira_get_issue",
            &serde_json::json!({"key": "DEV-1234"}),
            Duration::from_secs(10),
            &cancel_flag(),
        )
        .expect("call");
        assert!(!result.is_error);
        assert!(result.text.contains("DEV-1234"));
        assert_eq!(result.server_id, "jira");
    }

    /// Many servers send a file as a part of its own and only a word as text.
    #[test]
    fn an_answer_has_the_text_of_the_files_that_were_sent() {
        let text = |text: &str| serde_json::json!({"type":"text","text":text});
        let picture = serde_json::json!({"type":"image","data":"QUJD","mimeType":"image/png"});
        let file = serde_json::json!({"type":"resource","resource":{"uri":"repo://a.md","text":"# Title"}});
        let blob =
            serde_json::json!({"type":"resource","resource":{"uri":"repo://a.png","blob":"QUJD"}});
        let link =
            serde_json::json!({"type":"resource_link","uri":"https://example.com/a","name":"A"});
        for (parts, expected) in [
            (vec![text("one"), text("two")], "one\ntwo"),
            (
                vec![text("downloaded"), file.clone()],
                "downloaded\n# Title",
            ),
            (
                vec![text("Look:"), link.clone()],
                "Look:\nA: https://example.com/a",
            ),
            (vec![text("Here"), picture.clone(), blob.clone()], "Here"),
            (vec![picture.clone()], NO_TEXT),
            (vec![blob], NO_TEXT),
            // Data can still be read as data.
            (vec![text("[1,2]"), picture, link, file], "[1,2]"),
            (vec![], ""),
            (vec![text("")], ""),
        ] {
            let result = serde_json::json!({ "content": parts });
            assert_eq!(answer_text(&result), expected, "{result}");
        }
        let data = serde_json::json!({"content": [], "structuredContent": {"a": 1}});
        assert_eq!(answer_text(&data), r#"{"a":1}"#);
        let both = serde_json::json!({"content": [text("one")], "structuredContent": {"a": 1}});
        assert_eq!(answer_text(&both), "one");
    }

    /// A step after it must see that something is missing.
    #[test]
    fn a_long_answer_says_that_it_was_cut() {
        let said = |text: String| {
            answer_text(&serde_json::json!({"content":[{"type":"text","text":text}]}))
        };
        let whole = "é".repeat(MAX_ANSWER);
        assert_eq!(said(whole.clone()), whole);
        assert_eq!(
            said(format!("{whole}é")),
            format!("{whole}{}", crate::process::CUT)
        );
        // A list that was cut is no shorter list.
        let items: Vec<u32> = (0..40_000).collect();
        let list = said(serde_json::to_string(&items).unwrap());
        assert!(list.starts_with("[0,1,") && list.ends_with(crate::process::CUT));
        assert!(serde_json::from_str::<serde_json::Value>(&list).is_err());
    }

    #[cfg(any(unix, windows))]
    #[test]
    fn other_lines_and_questions_of_a_server_do_not_end_the_call() {
        let dir = tempfile::tempdir().expect("tempdir");
        let body = |after: &str| {
            r#"echo 'Server started'
echo ''
echo '"ready"'
while IFS= read -r line; do
  printf '%s\n' "$line" >> "$0.log"
  n=$(printf '%s' "$line" | sed 's/.*"id":\([0-9]*\).*/\1/')
  case "$line" in
    *'"method":"initialize"'*) printf '{"jsonrpc":"2.0","id":%s,"result":{"protocolVersion":"2025-06-18","capabilities":{},"serverInfo":{"name":"loud","version":"0"}}}\n' "$n" ;;
    *'"method":"tools/list"'*) printf '{"jsonrpc":"2.0","id":%s,"result":{"tools":[{"name":"find"}]}}\n' "$n" ;;
    *'"method":"tools/call"'*)
      printf '{"jsonrpc":"2.0","id":%s,"method":"ping"}\n' "$n"
      printf '{"jsonrpc":"2.0","id":"r1","method":"roots/list"}\n'
      printf '{"jsonrpc":"2.0","method":"notifications/message","params":{}}\n'
      echo 'Looking it up'
      AFTER ;;
  esac
done"#
                .replace("AFTER", after)
        };
        let answers = r#"IFS= read -r one; IFS= read -r two; printf '%s\n%s\n' "$one" "$two" >> "$0.log"
      printf '{"jsonrpc":"2.0","id":%s,"result":{"content":[{"type":"text","text":"found"}]}}\n' "$n""#;
        let call = |config: &McpServerConfig| {
            let none = serde_json::json!({});
            call_tool(
                config,
                "find",
                &none,
                Duration::from_secs(10),
                &cancel_flag(),
            )
        };
        let loud = script_config(&dir, "loud", &body(answers));
        assert_eq!(call(&loud).expect("call").text, "found");
        let log = std::fs::read_to_string(dir.path().join("loud.log")).expect("log");
        let replies: Vec<serde_json::Value> = log
            .lines()
            .filter_map(|line| serde_json::from_str(line).ok())
            .filter(|message: &serde_json::Value| message.get("method").is_none())
            .collect();
        assert_eq!(replies.len(), 2, "{log}");
        assert_eq!(replies[0]["result"], serde_json::json!({}));
        assert_eq!(replies[1]["id"], "r1");
        assert_eq!(replies[1]["error"]["code"], -32601);
        // Without an answer, the last of these lines helps to see why.
        let gone = script_config(&dir, "gone", &body("exit 1"));
        let error = call(&gone).expect_err("no answer");
        assert!(error.contains("It last printed: Looking it up"), "{error}");
    }

    /// Fixture server that dies immediately after printing the real cause
    /// to stderr — the mcp-atlassian-without-env-vars shape.
    fn crashing_config() -> (tempfile::TempDir, McpServerConfig) {
        let dir = tempfile::tempdir().expect("tempdir");
        let script = dir.path().join("crash-mcp.sh");
        std::fs::write(
            &script,
            "#!/bin/sh\necho 'JIRA_URL is required, see setup docs' >&2\nexit 1\n",
        )
        .expect("write fixture");
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            std::fs::set_permissions(&script, std::fs::Permissions::from_mode(0o755))
                .expect("chmod");
        }
        (
            dir,
            McpServerConfig {
                id: "jira".into(),
                name: "Jira MCP".into(),
                command: script.to_string_lossy().into_owned(),
                args: vec![],
                enabled: true,
                keys: Default::default(),
            },
        )
    }

    /// Fixture server that handshakes fine but lists zero tools.
    fn empty_config() -> (tempfile::TempDir, McpServerConfig) {
        let dir = tempfile::tempdir().expect("tempdir");
        let script = dir.path().join("empty-mcp.sh");
        std::fs::write(
            &script,
            r#"#!/bin/sh
echo 'WARN: starting with limited configuration' >&2
while IFS= read -r line; do
  case "$line" in
    *'"method":"initialize"'*)
      n=$(printf '%s' "$line" | sed 's/.*"id":\([0-9]*\).*/\1/')
      printf '{"jsonrpc":"2.0","id":%s,"result":{"protocolVersion":"2024-11-05","capabilities":{},"serverInfo":{"name":"empty","version":"0"}}}\n' "$n"
      ;;
    *'"method":"tools/list"'*)
      n=$(printf '%s' "$line" | sed 's/.*"id":\([0-9]*\).*/\1/')
      printf '{"jsonrpc":"2.0","id":%s,"result":{}}\n' "$n"
      ;;
    *) ;;
  esac
done
"#,
        )
        .expect("write fixture");
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            std::fs::set_permissions(&script, std::fs::Permissions::from_mode(0o755))
                .expect("chmod");
        }
        (
            dir,
            McpServerConfig {
                id: "jira".into(),
                name: "Jira MCP".into(),
                command: script.to_string_lossy().into_owned(),
                args: vec![],
                enabled: true,
                keys: Default::default(),
            },
        )
    }

    #[test]
    fn crashing_server_quotes_stderr() {
        let (_dir, config) = crashing_config();
        let err =
            list_tools(&config, Duration::from_secs(10), &cancel_flag()).expect_err("must fail");
        assert!(
            err.contains("JIRA_URL is required"),
            "stderr must be quoted, got: {err}"
        );
    }

    #[test]
    fn empty_tool_list_reports_stderr_instead_of_silence() {
        let (_dir, config) = empty_config();
        let err = list_tools(&config, Duration::from_secs(10), &cancel_flag())
            .expect_err("must fail loudly");
        assert!(err.contains("no tools"), "got: {err}");
        assert!(err.contains("limited configuration"), "got: {err}");
    }

    #[test]
    fn disabled_server_fails_closed() {
        let (_dir, mut config) = fixture_config();
        config.enabled = false;
        assert!(list_tools(&config, Duration::from_secs(5), &cancel_flag()).is_err());
    }

    #[test]
    fn missing_command_fails_with_clear_message() {
        let config = McpServerConfig {
            id: "x".into(),
            name: "X".into(),
            command: "orchevia-definitely-missing-mcp-xyz".into(),
            args: vec![],
            enabled: true,
            keys: Default::default(),
        };
        assert!(!server_command_available(&config));
        assert!(list_tools(&config, Duration::from_secs(5), &cancel_flag()).is_err());
    }

    #[test]
    fn cancelled_flag_aborts_before_spawn() {
        let (_dir, config) = fixture_config();
        let flag = Arc::new(AtomicBool::new(true));
        assert!(list_tools(&config, Duration::from_secs(5), &flag).is_err());
    }

    #[cfg(any(unix, windows))]
    #[test]
    fn timeout_returns_promptly_while_a_grandchild_holds_the_pipe() {
        use crate::process::test_support::PermissionsExt;
        let dir = tempfile::tempdir().expect("tempdir");
        let script = dir.path().join("stuck-mcp.sh");
        let group_file = dir.path().join("group");
        let sleeper_file = dir.path().join("sleeper");
        // Never answers; a background grandchild inherits stdout, so killing
        // only the direct child would leave `read_line` blocked for 30 s.
        std::fs::write(
            &script,
            format!(
                "#!/bin/sh\necho $$ > {}\nsleep 30 &\necho $! > {}\nwait\n",
                shell_escape::unix::escape(group_file.to_string_lossy()),
                shell_escape::unix::escape(sleeper_file.to_string_lossy())
            ),
        )
        .expect("write");
        std::fs::set_permissions(&script, std::fs::Permissions::from_mode(0o755)).expect("chmod");
        let config = McpServerConfig {
            id: "stuck".into(),
            name: "Stuck".into(),
            command: script.to_string_lossy().into_owned(),
            args: vec![],
            enabled: true,
            keys: Default::default(),
        };
        let started = std::time::Instant::now();
        let err = list_tools(&config, Duration::from_millis(500), &cancel_flag()).unwrap_err();
        assert!(err.contains("exceeded"), "got: {err}");
        assert!(
            started.elapsed() < Duration::from_secs(5),
            "took {:?}",
            started.elapsed()
        );
        let group: u32 = std::fs::read_to_string(&group_file)
            .expect("group")
            .trim()
            .parse()
            .expect("pid");
        let deadline = std::time::Instant::now() + Duration::from_secs(3);
        while crate::process::process_group_alive(group) && std::time::Instant::now() < deadline {
            std::thread::sleep(Duration::from_millis(20));
        }
        assert!(
            !crate::process::process_group_alive(group),
            "grandchild survived"
        );
        let sleeper = crate::process::test_support::recorded_pid(&sleeper_file);
        assert!(
            crate::process::test_support::stops(sleeper),
            "grandchild survived"
        );
    }

    #[cfg(any(unix, windows))]
    #[test]
    fn a_finished_exchange_stops_everything_the_server_started() {
        use crate::process::test_support::PermissionsExt;
        let (dir, mut config) = fixture_config();
        let group_file = dir.path().join("group");
        let sleeper_file = dir.path().join("sleeper");
        // A server that leaves a helper running, as `npx` leaves `node`.
        let script = dir.path().join("server-with-helper.sh");
        std::fs::write(
            &script,
            format!(
                "#!/bin/sh\necho $$ > {}\nsleep 30 &\necho $! > {}\nexec {}\n",
                shell_escape::unix::escape(group_file.to_string_lossy()),
                shell_escape::unix::escape(sleeper_file.to_string_lossy()),
                shell_escape::unix::escape(config.command.as_str().into())
            ),
        )
        .expect("write");
        std::fs::set_permissions(&script, std::fs::Permissions::from_mode(0o755)).expect("chmod");
        config.command = script.to_string_lossy().into_owned();
        let tools =
            list_tools(&config, Duration::from_secs(10), &cancel_flag()).expect("list tools");
        assert_eq!(tools.len(), 1);
        let group = crate::process::test_support::recorded_pid(&group_file);
        let sleeper = crate::process::test_support::recorded_pid(&sleeper_file);
        assert!(
            crate::process::test_support::stops(sleeper),
            "the server's helper survived shutdown"
        );
        // Linux still counts the helper until it is reaped.
        let deadline = std::time::Instant::now() + Duration::from_secs(3);
        while crate::process::process_group_alive(group) && std::time::Instant::now() < deadline {
            std::thread::sleep(Duration::from_millis(20));
        }
        assert!(!crate::process::process_group_alive(group));
    }
}
