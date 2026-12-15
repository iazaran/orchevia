//! Outbound-only transport for the optional paired workspace. Device keys
//! stay in the native process and OS vault. No endpoint comes from the UI.
use chrono::Utc;
use orchevia_core::{
    connected::{self, Draft, Incoming, Result, Selection},
    db::SqliteDb,
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::sync::Arc;
use std::time::Duration;
use tokio::sync::Mutex;
use uuid::Uuid;

#[derive(Deserialize)]
#[serde(
    tag = "type",
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
pub enum Action {
    Status,
    OpenSignIn,
    Start { name: String },
    Confirm { account: String },
    Disconnect,
    Pause,
    Resume,
    Sync,
    Share { selection: Selection },
    Unshare { workflow_id: String },
    Import { draft: Draft },
}
#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct View {
    endpoint: Option<String>,
    connected: bool,
    code: Option<String>,
    expires: Option<i64>,
    claim: Option<String>,
    workspace: connected::State,
    issue: Option<String>,
    imported: Option<String>,
}
#[derive(Default)]
pub struct Connector {
    inner: Mutex<Session>,
    poll: Mutex<()>,
}
#[derive(Default)]
struct Session {
    data: Option<connected::State>,
    active: Option<Arc<String>>,
    pending: Option<Offer>,
    issue: Option<String>,
    challenge: Option<(String, i64)>,
    generation: u64,
}
struct Offer {
    key: Arc<String>,
    offer: Invitation,
    claim: Option<String>,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Invitation {
    id: String,
    code: String,
    expires: i64,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Status {
    id: String,
    account: Option<String>,
    confirmed: bool,
}

fn allowed_origin(origin: &str, dev: bool) -> bool {
    let Ok(url) = reqwest::Url::parse(origin) else {
        return false;
    };
    (url.scheme() == "https"
        && url.origin().ascii_serialization() == origin
        && url.host_str().is_some())
        || (dev && origin == "http://127.0.0.1:8787")
}
fn origin() -> Option<&'static str> {
    if !cfg!(any(target_os = "linux", target_os = "macos")) {
        return None;
    }
    option_env!("ORCHEVIA_WORKSPACE_ORIGIN")
        .filter(|url| allowed_origin(url, cfg!(debug_assertions)))
}
fn new_id() -> String {
    Uuid::new_v4().to_string()
}
fn keychain(id: &str) -> Result<keyring::Entry> {
    #[cfg(not(any(target_os = "linux", target_os = "macos")))]
    {
        let _ = id;
        Err("Secure storage is unavailable on this platform.".into())
    }
    #[cfg(any(target_os = "linux", target_os = "macos"))]
    {
        // A test or alternate build must never send a credential issued for
        // another service, even if both use this installation's SQLite file.
        let host = origin().ok_or("This build has no workspace service configured.")?;
        keyring::Entry::new(
            "dev.orchevia.app.workspace",
            &connected::digest(&(host, id))?,
        )
        .map_err(|_| "Secure storage is unavailable.".to_string())
    }
}
async fn store(id: String, key: Option<Arc<String>>) -> Result<()> {
    tauri::async_runtime::spawn_blocking(move || {
        let entry = keychain(&id)?;
        let r = match key {
            Some(k) => entry.set_password(&k),
            None => entry.delete_credential(),
        };
        r.map_err(|_| "Could not update the OS credential store.".to_owned())
    })
    .await
    .map_err(|_| "Credential store unavailable.")?
}
async fn load(id: String) -> Result<Arc<String>> {
    tauri::async_runtime::spawn_blocking(move || {
        let key = keychain(&id)?
            .get_password()
            .map_err(|_| "Unlock your OS credential store or pair again.")?;
        Ok(Arc::new(key))
    })
    .await
    .map_err(|_| "Credential store unavailable.")?
}
const DRAFT_REFUSED: &str = "The service declined this draft. Review it and share again.";
const REVOKED: &str = "Pairing expired or access revoked. Connect again.";
async fn post<T: serde::de::DeserializeOwned>(key: &str, path: &str, body: Value) -> Result<T> {
    let base = origin().ok_or("This build has no workspace service configured.")?;
    let client = reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(Duration::from_secs(10))
        .build()
        .map_err(|_| "Network unavailable.")?;
    let response = client
        .post(format!("{base}/api/device/{path}"))
        .bearer_auth(key)
        .header("content-type", "application/json")
        .body(serde_json::to_vec(&body).map_err(|_| "Could not prepare request.")?)
        .send()
        .await
        .map_err(|_| "Cannot reach the service. Local work is saved.")?;
    match response.status().as_u16() {
        200 => (),
        401 => return Err(REVOKED.into()),
        409 if path == "drafts" => {
            let value: Value = read_json(response).await.map_err(|_| DRAFT_REFUSED)?;
            return serde_json::from_value(value["current"].clone())
                .map_err(|_| DRAFT_REFUSED.into());
        }
        400 | 403 | 404 | 413 | 415 | 422 if path == "drafts" => return Err(DRAFT_REFUSED.into()),
        429 => return Err("Too many requests. Try again later.".into()),
        _ => return Err("The service declined this request.".into()),
    }
    match read_json(response).await {
        Err(error) if path == "drafts" && (error == TOO_LARGE || error == INVALID_BODY) => {
            Err(DRAFT_REFUSED.into())
        }
        result => result,
    }
}
const TOO_LARGE: &str = "Workspace response is too large.";
const INVALID_BODY: &str = "Invalid workspace response.";
async fn read_json<T: serde::de::DeserializeOwned>(mut response: reqwest::Response) -> Result<T> {
    let mut data = Vec::new();
    while let Some(chunk) = response
        .chunk()
        .await
        .map_err(|_| "Interrupted response.")?
    {
        if data.len() + chunk.len() > 2 * 1024 * 1024 {
            return Err(TOO_LARGE.into());
        }
        data.extend_from_slice(&chunk);
    }
    serde_json::from_slice(&data).map_err(|_| INVALID_BODY.into())
}
impl Session {
    fn poll_delay(&self) -> Duration {
        let seconds = if self.pending.is_some() || self.active.is_none() {
            3
        } else if self.data.as_ref().is_some_and(|d| {
            d.links
                .iter()
                .any(|l| l.grant.can_check || l.grant.can_watch)
        }) {
            5
        } else {
            20
        };
        Duration::from_secs(seconds)
    }
    fn read(&mut self, db: &SqliteDb) -> Result<connected::State> {
        if self.data.is_none() {
            self.data = Some(connected::State::load(db)?)
        }
        self.data
            .clone()
            .ok_or_else(|| "Local workspace unavailable.".into())
    }
    fn update(&mut self, db: &SqliteDb, data: connected::State) -> Result<()> {
        data.save(db)?;
        self.data = Some(data);
        self.generation = self.generation.wrapping_add(1);
        self.challenge = None;
        self.issue = None;
        Ok(())
    }
    fn stop(&mut self) {
        self.active = None;
        self.challenge = None;
        self.pending = None;
        self.generation = self.generation.wrapping_add(1);
        if let Some(state) = &mut self.data {
            state.pause_checks();
        }
    }
}
impl Connector {
    async fn view(&self, db: &SqliteDb, imported: Option<String>) -> Result<View> {
        let mut local = self.inner.lock().await;
        if local
            .pending
            .as_ref()
            .is_some_and(|p| p.offer.expires <= Utc::now().timestamp_millis())
        {
            local.stop();
            local.issue = Some(REVOKED.into())
        }
        let workspace = local.read(db)?;
        let offer = local.pending.as_ref();
        Ok(View {
            endpoint: origin().map(str::to_owned),
            connected: local.active.is_some(),
            code: offer.map(|p| p.offer.code.clone()),
            expires: offer.map(|p| p.offer.expires),
            claim: offer.and_then(|p| p.claim.clone()),
            workspace,
            issue: local.issue.clone(),
            imported,
        })
    }
    pub async fn act(&self, db: &SqliteDb, action: Action) -> Result<View> {
        let mut imported = None;
        let now = Utc::now().timestamp_millis();
        {
            let mut local = self.inner.lock().await;
            let mut workspace = match local.read(db) {
                Ok(state) => state,
                Err(_) if matches!(action, Action::Disconnect) => connected::State {
                    device_id: connected::State::device_id_for_cleanup(db).unwrap_or_default(),
                    ..Default::default()
                },
                Err(error) => return Err(error),
            };
            match action {
                Action::Status => (),
                Action::OpenSignIn => {
                    drop(local);
                    let service =
                        origin().ok_or("This build has no workspace service configured.")?;
                    orchevia_core::desktop::open_web_link(&format!("{service}/login"))?;
                }
                Action::Start { name } => {
                    if !cfg!(any(target_os = "linux", target_os = "macos")) {
                        return Err("Secure storage is unavailable on this platform.".into());
                    }
                    if !connected::safe_text(&name, 48) || !workspace.device_id.is_empty() {
                        return Err(
                            "Choose a short computer name and disconnect any existing pairing."
                                .into(),
                        );
                    }
                    local.stop();
                    let generation = local.generation;
                    drop(local);
                    let key = Arc::new(format!(
                        "{}{}",
                        Uuid::new_v4().simple(),
                        Uuid::new_v4().simple()
                    ));
                    let offer: Invitation = post(&key, "start", json!({"v":1,"name":name})).await?;
                    if !connected::identifier(&offer.id)
                        || offer.code.len() != 12
                        || !offer.code.bytes().all(|c| c.is_ascii_hexdigit())
                        || offer.expires <= now
                        || offer.expires > now + 310_000
                    {
                        return Err("Invalid pairing code.".into());
                    }
                    let mut l = self.inner.lock().await;
                    if l.generation == generation {
                        l.pending = Some(Offer {
                            key,
                            offer,
                            claim: None,
                        });
                        l.issue = None;
                    }
                }
                Action::Confirm { account } => {
                    let p = local
                        .pending
                        .as_ref()
                        .filter(|o| o.claim.as_ref() == Some(&account) && o.offer.expires > now)
                        .ok_or("Check the pairing code again.")?;
                    let id = p.offer.id.clone();
                    let key = p.key.clone();
                    // Consume the offer before waiting for I/O. A second
                    // confirmation must not overwrite an existing vault item.
                    local.pending = None;
                    local.generation = local.generation.wrapping_add(1);
                    let generation = local.generation;
                    drop(local);
                    // A timeout can occur after the relay commits confirmation.
                    // Install the key first, then undo both sides on every error.
                    let result = async {
                        store(id.clone(), Some(key.clone())).await?;
                        let _: Value =
                            post(&key, "confirm", json!({"v":1,"account":account})).await?;
                        let mut l = self.inner.lock().await;
                        if generation != l.generation {
                            return Err("Pairing changed.".to_owned());
                        }
                        l.update(
                            db,
                            connected::State {
                                device_id: id.clone(),
                                account,
                                ..Default::default()
                            },
                        )?;
                        l.active = Some(key.clone());
                        Ok(())
                    }
                    .await;
                    if let Err(error) = result {
                        let _ = store(id, None).await;
                        let _ = post::<Value>(&key, "disconnect", json!({"v":1})).await;
                        return Err(error);
                    }
                }
                Action::Disconnect => {
                    let key = local
                        .active
                        .clone()
                        .or_else(|| local.pending.as_ref().map(|p| p.key.clone()));
                    local.stop();
                    local.update(db, connected::State::default())?;
                    drop(local);
                    let id = workspace.device_id;
                    tauri::async_runtime::spawn(async move {
                        let key = if key.is_none() && !id.is_empty() {
                            load(id.clone()).await.ok()
                        } else {
                            key
                        };
                        if !id.is_empty() {
                            let _ = store(id, None).await;
                        }
                        if let Some(k) = key {
                            let _ = post::<Value>(&k, "disconnect", json!({"v":1})).await;
                        }
                    });
                }
                Action::Pause => local.stop(),
                Action::Resume => {
                    if workspace.device_id.is_empty() {
                        return Err("Connect this computer first.".into());
                    }
                    let generation = local.generation;
                    drop(local);
                    let key = load(workspace.device_id.clone()).await?;
                    let status: Status = post(&key, "status", json!({"v":1})).await?;
                    if !status.confirmed
                        || status.id != workspace.device_id
                        || status.account.as_ref() != Some(&workspace.account)
                    {
                        return Err(REVOKED.into());
                    }
                    let mut l = self.inner.lock().await;
                    if generation == l.generation {
                        l.stop();
                        l.active = Some(key);
                        l.issue = None;
                    }
                }
                Action::Share { selection } => {
                    workspace.queue(db, selection, now)?;
                    local.update(db, workspace)?;
                }
                Action::Unshare { workflow_id } => {
                    workspace.links.retain(|l| l.local_id != workflow_id);
                    local.update(db, workspace)?;
                }
                Action::Import { draft } => {
                    imported = Some(workspace.import(db, &draft)?);
                }
                Action::Sync => {
                    drop(local);
                    self.tick(db).await;
                }
            }
        }
        self.view(db, imported).await
    }
    pub async fn tick(&self, db: &SqliteDb) {
        let Ok(_poll) = self.poll.try_lock() else {
            return;
        };
        let (generation, key, offer) = {
            let s = self.inner.lock().await;
            (
                s.generation,
                s.active.clone(),
                s.pending
                    .as_ref()
                    .map(|o| (o.offer.id.clone(), o.key.clone(), o.offer.expires)),
            )
        };
        let result = if let Some((id, key, expires)) = offer {
            if expires <= Utc::now().timestamp_millis() {
                Err(REVOKED.to_string())
            } else {
                match post::<Status>(&key, "status", json!({"v":1})).await {
                    Ok(status) if status.id == id && !status.confirmed => {
                        let mut l = self.inner.lock().await;
                        if let Some(p) = l.pending.as_mut().filter(|p| p.offer.id == id) {
                            p.claim = status.account.filter(|a| connected::safe_text(a, 254));
                        }
                        Ok(None)
                    }
                    Ok(_) => Err(REVOKED.to_string()),
                    Err(e) => Err(e),
                }
            }
        } else if let Some(key) = key {
            self.exchange(db, generation, key).await
        } else {
            return;
        };
        let mut local = self.inner.lock().await;
        if local.generation == generation {
            match result {
                Ok(issue) => local.issue = issue,
                Err(e) => {
                    local.challenge = None;
                    if e == REVOKED {
                        local.stop()
                    }
                    local.issue = Some(e)
                }
            }
        }
    }

    async fn exchange(
        &self,
        db: &SqliteDb,
        generation: u64,
        key: Arc<String>,
    ) -> Result<Option<String>> {
        let now = Utc::now().timestamp_millis();
        let (mut data, previous) = {
            let mut l = self.inner.lock().await;
            if generation != l.generation {
                return Ok(None);
            }
            (l.read(db)?, l.challenge.take())
        };
        let nonce = new_id();
        let mut payload = data.outgoing(db, now, &nonce)?;
        let mut issue = None;
        if let Some((link, out)) = data.pending() {
            let id = link.grant.id.clone();
            if self.inner.lock().await.generation != generation {
                return Ok(None);
            }
            let saved = post::<Draft>(&key, "drafts", out).await;
            let mut l = self.inner.lock().await;
            if l.generation != generation {
                return Ok(None);
            }
            match saved {
                Ok(draft) => {
                    if let Err(error) = data.accept_saved(&id, draft) {
                        data.suspend_upload(&id);
                        issue = Some(error);
                    }
                }
                Err(error) if error == DRAFT_REFUSED => {
                    data.suspend_upload(&id);
                    issue = Some(error);
                }
                Err(error) => return Err(error),
            }
            data.save(db)?;
            l.data = Some(data.clone());
            payload = data.outgoing(db, Utc::now().timestamp_millis(), &nonce)?;
        }
        let incoming: Incoming = post(&key, "sync", payload).await?;
        let mut l = self.inner.lock().await;
        if generation != l.generation {
            return Ok(None);
        }
        let end = Utc::now().timestamp_millis();
        let live = previous.filter(|(_, sent)| (0..=45_000).contains(&(end - sent)));
        data.receive(db, incoming, live.as_ref().map(|(s, _)| s.as_str()), end)?;
        data.save(db)?;
        l.data = Some(data);
        l.challenge = Some((nonce, now));
        // A refused outline is a local warning. The sync itself succeeded,
        // so unrelated checks must retain their fresh challenge.
        Ok(issue)
    }
    pub async fn run(self: Arc<Self>, db: Arc<SqliteDb>) {
        loop {
            let delay = self.inner.lock().await.poll_delay();
            tokio::time::sleep(delay).await;
            self.tick(&db).await
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use orchevia_core::db::{NewNodeResult, RunStatus};

    #[test]
    fn sign_in_action_accepts_the_settings_payload() {
        let action: Action = serde_json::from_str(r#"{"type":"openSignIn"}"#).unwrap();
        assert!(matches!(action, Action::OpenSignIn));
    }

    #[test]
    fn progress_alone_enables_the_five_second_poll() {
        let db = SqliteDb::open_in_memory().unwrap();
        let graph: connected::Graph = serde_json::from_str(include_str!(
            "../../crates/core/src/connected/decision.json"
        ))
        .unwrap();
        let w = graph.local_copy().unwrap();
        db.upsert_workflow(&w).unwrap();
        let mut session = Session {
            active: Some(Arc::default()),
            ..Default::default()
        };
        assert_eq!(session.poll_delay(), Duration::from_secs(20));
        let mut state = connected::State {
            device_id: "computer".into(),
            ..Default::default()
        };
        let selection = Selection {
            workflow_id: w.id.clone(),
            fingerprint: connected::preview(&db, &w.id).unwrap().fingerprint,
            can_edit: false,
            can_watch: true,
            can_check: false,
            keep_both: false,
        };
        state
            .queue(&db, selection, Utc::now().timestamp_millis())
            .unwrap();
        session.update(&db, state).unwrap();
        assert_eq!(session.poll_delay(), Duration::from_secs(5));
        session.stop();
        assert!(session.active.is_none());
        assert_eq!(session.poll_delay(), Duration::from_secs(3));
    }

    #[test]
    fn only_exact_build_origins() {
        assert!(allowed_origin("https://app.example.test", false));
        for value in [
            "http://app.example.test",
            "http://127.0.0.1:8787",
            "https://name@app.example.test",
            "https://app.example.test/private",
            "https://app.example.test?token",
        ] {
            assert!(!allowed_origin(value, false));
        }
        assert!(allowed_origin("http://127.0.0.1:8787", true));
    }
    // Exercise the real native HTTP client and the loopback fixture. No OS
    // credential is written and no other service can be selected for this test.
    #[tokio::test]
    #[ignore = "requires a fresh local v1 relay on 127.0.0.1:8787"]
    async fn local_workspace_round_trip() {
        const ORIGIN: &str = "http://127.0.0.1:8787";
        assert_eq!(origin(), Some(ORIGIN));
        let db = SqliteDb::open_in_memory().unwrap();
        let local = Connector::default();
        let name = "Loopback tester".to_owned();
        let invite = local.act(&db, Action::Start { name }).await.unwrap();
        let client = reqwest::Client::builder()
            .redirect(reqwest::redirect::Policy::none())
            .build()
            .unwrap();
        let info: Value = read_json(
            client
                .get(format!("{ORIGIN}/api/session"))
                .send()
                .await
                .unwrap(),
        )
        .await
        .unwrap();
        assert_eq!(info["user"]["email"], "tester@localhost.invalid");
        let browser = |path: &str, body: Option<Value>| {
            let url = format!("{ORIGIN}/api/{path}");
            match body {
                Some(b) => client
                    .post(url)
                    .header("content-type", "application/json")
                    .body(b.to_string()),
                None => client.get(url),
            }
            .header("origin", ORIGIN)
            .header("X-Orchevia-Account", info["accountKey"].as_str().unwrap())
        };
        browser("pair", Some(json!({"code":invite.code.unwrap()})))
            .send()
            .await
            .unwrap()
            .error_for_status()
            .unwrap();
        local.tick(&db).await;
        let account = local.view(&db, None).await.unwrap().claim.unwrap();
        assert_eq!(account, "tester@localhost.invalid");
        let offer = local.inner.lock().await.pending.take().unwrap();
        let key = offer.key;
        let _: Value = post(&key, "confirm", json!({"v":1,"account":account}))
            .await
            .unwrap();
        {
            let mut s = local.inner.lock().await;
            s.update(
                &db,
                connected::State {
                    device_id: offer.offer.id,
                    account,
                    ..Default::default()
                },
            )
            .unwrap();
            s.active = Some(key.clone());
        }
        let graph: connected::Graph = serde_json::from_str(include_str!(
            "../../crates/core/src/connected/decision.json"
        ))
        .unwrap();
        let w = graph.local_copy().unwrap();
        db.upsert_workflow(&w).unwrap();
        let selection = Selection {
            workflow_id: w.id.clone(),
            fingerprint: connected::preview(&db, &w.id).unwrap().fingerprint,
            can_edit: true,
            can_watch: true,
            can_check: true,
            keep_both: false,
        };
        local.act(&db, Action::Share { selection }).await.unwrap();
        let sync = local.act(&db, Action::Sync).await.unwrap();
        assert!(sync.issue.is_none(), "{:?}", sync.issue);
        let id = &sync.workspace.links[0].grant.id;
        browser(
            "check",
            Some(json!({"draftId":id,"revision":1,"inputs":{"backup":"No"}})),
        )
        .send()
        .await
        .unwrap()
        .error_for_status()
        .unwrap();
        // Insert the same live row the engine updates. No workflow or CLI runs.
        let run = db
            .create_run("private-run", &w.id, &Default::default())
            .unwrap();
        let node = &w.nodes[1].id;
        let step = db.start_node_result(&run.id, node, 1).unwrap();
        db.update_node_output(step, "private stream", "private error")
            .unwrap();
        local.tick(&db).await;
        local.tick(&db).await;
        let status: Value = read_json(browser("workspace", None).send().await.unwrap())
            .await
            .unwrap();
        assert_eq!(status["requests"][0]["result"], "Confirm backup first");
        let active = &status["runs"][0];
        assert_eq!(active["name"], w.name);
        assert_eq!(active["status"], "running");
        assert_eq!(active["startedAt"], run.started_at.timestamp_millis());
        assert!(active["finishedAt"].is_null());
        assert!(active["id"].is_string());
        assert_eq!(active["steps"][0]["label"], "Step 2");
        assert_eq!(active["steps"][0]["status"], "running");
        assert!(!active.to_string().contains("private"));

        db.finish_node_result(
            step,
            NewNodeResult {
                duration_ms: 123,
                stdout: "private result",
                ..NewNodeResult::simple(&run.id, node, "succeeded", Some(0), None)
            },
        )
        .unwrap();
        db.finish_run(&run.id, RunStatus::Succeeded).unwrap();
        local.tick(&db).await;
        let next: Value = read_json(browser("workspace", None).send().await.unwrap())
            .await
            .unwrap();
        assert_eq!(next["runs"].as_array().unwrap().len(), 1);
        let done = &next["runs"][0];
        assert_eq!(done["id"], active["id"]);
        assert_eq!(done["status"], "succeeded");
        assert!(done["finishedAt"].is_number());
        assert_eq!(
            done["steps"],
            json!([{"label":"Step 2","status":"succeeded","durationMs":123}])
        );
        assert!(!done.to_string().contains("private"));

        local.act(&db, Action::Pause).await.unwrap();
        let mut edited = json!(graph);
        edited["name"] = json!("While offline");
        browser(
            "drafts",
            Some(json!({"id":id,"baseRevision":1,"graph":edited,"deleted":false})),
        )
        .send()
        .await
        .unwrap()
        .error_for_status()
        .unwrap();
        assert!(!local.view(&db, None).await.unwrap().connected);
        local.inner.lock().await.active = Some(key.clone());
        let view = local.act(&db, Action::Sync).await.unwrap();
        let _: Value = post(&key, "disconnect", json!({"v":1})).await.unwrap();
        assert!(view.workspace.links[0].conflict);
        let draft = view
            .workspace
            .drafts
            .into_iter()
            .find(|d| d.id == *id)
            .unwrap();
        assert_eq!(draft.revision, 2);
        let imported = local.act(&db, Action::Import { draft }).await.unwrap();
        assert_ne!(imported.imported.unwrap(), w.id);
        assert_eq!(db.get_workflow(&w.id).unwrap().unwrap().definition, w);
        local.tick(&db).await;
        assert!(!local.view(&db, None).await.unwrap().connected);
    }
}
