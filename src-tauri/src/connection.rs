//! Outbound-only transport for the optional paired workspace. Device keys
//! stay in the native process and OS vault. No endpoint comes from the UI.
mod browser;
mod clock;
mod controls;
mod dispatch;
mod leaving;
mod members;
mod pace;
pub(crate) mod paired;
#[cfg(any(windows, test))]
pub(crate) mod pieces;
mod reports;
mod setup;
pub(crate) mod share;
use chrono::Utc;
use controls::Controls;
use members::Level;
use orchevia_core::{
    connected::{self, Appearance, Automatic, Draft, Incoming, Result, Scope, Selection},
    db::SqliteDb,
};
use pace::Channel;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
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
    Start {
        name: String,
    },
    PairBrowser,
    CancelBrowser,
    Confirm {
        account: String,
        browser_id: String,
        #[serde(default)]
        starts: Vec<controls::Choice>,
        #[serde(default)]
        reports: bool,
        automatic: Option<Automatic>,
    },
    Configure {
        automatic: Automatic,
        expected_device: Option<String>,
    },
    BrowserAccess {
        device: String,
        browser: String,
        full: bool,
        enabled: bool,
        /// What the browser from the pairing may do with a full grant. Every
        /// other browser waits until the person approves it.
        #[serde(default = "members::full")]
        level: Level,
    },
    /// Approve a browser that waits, or change what it may do.
    AllowBrowser {
        grant: String,
        id: String,
        level: Level,
        /// The code on the screen when the person decided.
        code: String,
    },
    RevokeBrowser {
        grant: String,
        id: String,
    },
    AcceptBrowsers {
        grant: String,
        enabled: bool,
    },
    StartAccess {
        device: String,
        choice: controls::Choice,
        enabled: bool,
    },
    Arm {
        grants: Vec<String>,
    },
    Disarm,
    Reports {
        device: String,
        enabled: bool,
    },
    Backup {
        workflow_ids: Vec<String>,
    },
    Restore {
        code: String,
    },
    Disconnect,
    Pause,
    Resume,
    #[serde(skip)]
    AutoResume(u64),
    Sync {
        /// The person asked for this sync or for access that needs a key, so
        /// a declined credential prompt may open again.
        #[serde(default)]
        unlock: bool,
    },
    Share {
        selection: Selection,
        #[serde(default)]
        follow: bool,
    },
    Follow {
        workflow_id: String,
    },
    Unshare {
        workflow_id: String,
    },
    RejectVersion {
        draft: Draft,
        fingerprint: String,
    },
    DeleteDraft {
        draft: Draft,
    },
    ApplyVersion {
        draft: Draft,
        fingerprint: String,
        latest: u32,
        restore: bool,
    },
    Import {
        draft: Draft,
    },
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
    verification: Option<String>,
    recovery_key: Option<String>,
    backup_unconfirmed: bool,
    control_until: Option<i64>,
    controls_available: bool,
    account_browsers: bool,
    members: Option<Value>,
    /// The relay has everything as of this moment. Later than the last sync
    /// when nothing changed since.
    up_to_date_at: Option<i64>,
    /// The credential store's prompt was closed, so nothing retries by itself.
    credentials_declined: bool,
}
#[derive(Default)]
pub struct Connector {
    runtime: Option<(crate::commands::EngineStarter, Arc<tokio::sync::Notify>)>,
    inner: Mutex<Session>,
    poll: Mutex<()>,
    pairing: Mutex<()>,
    enrollment: Mutex<()>,
    /// Wakes the sync loop early: the relay sent a hint or the socket closed.
    nudge: tokio::sync::Notify,
    leaving: leaving::Leaving,
}
/// How often a computer without a socket checks in while nothing changes. The
/// web calls it offline after a minute.
const CALM: Duration = Duration::from_secs(30);
/// After something arrived from the web, more may follow for this long.
const STIRRED: Duration = Duration::from_secs(120);
/// What is known about a workflow right before it runs.
enum Version {
    /// Not editable on the web, or sharing is paused.
    Private,
    /// The relay just answered, and any newer version arrived with it.
    Confirmed(connected::State),
    /// The relay could not be asked. This is the last known state.
    Unconfirmed(connected::State),
}
/// Remove the browser access that this policy no longer allows. Tells whether
/// there was any.
fn restrict(data: &mut connected::State, allowed: Scope) -> bool {
    let mut lost = false;
    if allowed != Scope::ALL {
        lost |= data.workspace_access.take().is_some();
        lost |= data.account_access.take().is_some();
    }
    if !allowed.runs || !allowed.workflows {
        lost |= data.input_access.take().is_some();
    }
    lost
}
fn settled(state: &connected::State, id: &str) -> Result<()> {
    if state.needs_comparison(id) {
        return Err(
            "Resolve the conflicting workflow versions in Connected devices before running.".into(),
        );
    }
    Ok(())
}
/// Whether the workflow is shared so that its versions have to agree here.
fn is_shared(state: &connected::State, id: &str) -> bool {
    !state.paused
        && !state.allowed.is_some_and(|a| !a.workflows)
        && state
            .links
            .iter()
            .any(|l| l.local_id == id && l.grant.can_edit && !l.suspended)
}
/// [`Connector::before_start`] for a command without the app: only a conflict
/// that this computer already knows stops the run.
pub(crate) fn may_run_offline(db: &SqliteDb, id: &str) -> Result<()> {
    if origin().is_none() {
        return Ok(());
    }
    let state = connected::State::load(db)?;
    if is_shared(&state, id) {
        settled(&state, id)?;
    }
    Ok(())
}
/// What the relay last accepted, to tell whether anything new needs sending.
struct Accepted {
    basis: String,
    at: std::time::Instant,
    /// The time of day at the same moment, in Unix milliseconds.
    clock: i64,
    random: f64,
}
#[derive(Default)]
struct Session {
    /// The grant of the open live socket, and the idle period it announced.
    live: Option<String>,
    idle: Option<Duration>,
    /// The relay said something changed since the last sync started.
    changed: bool,
    accepted: Option<Accepted>,
    /// When something last arrived from the web.
    stirred: Option<std::time::Instant>,
    /// When a local check last found nothing to send, in Unix milliseconds.
    up_to_date_at: Option<i64>,
    failures: u32,
    limited: bool,
    /// The relay refuses requests for now. Hints do not shorten this break.
    paused_until: Option<std::time::Instant>,
    /// The person closed the credential store's prompt. Do not open it again
    /// until they ask to reconnect or sync.
    declined: bool,
    browser: Option<Arc<String>>,
    roster: Option<Arc<members::Roster>>,
    roster_load: Option<tokio::sync::oneshot::Receiver<Result<members::Roster>>>,
    retry_keys: Option<std::time::Instant>,
    browser_load: Option<tokio::sync::oneshot::Receiver<Result<Arc<String>>>>,
    reports: reports::Reports,
    controls: Option<Controls>,
    controls_available: bool,
    account_browsers: bool,
    data: Option<connected::State>,
    active: Option<Arc<String>>,
    pending: Option<Offer>,
    issue: Option<String>,
    challenge: Option<(String, i64)>,
    /// Uploads without an answer, by draft: a digest of the revision and the
    /// outline of each. The service may have stored one of them.
    unanswered: HashMap<String, HashSet<String>>,
    generation: u64,
}
struct Offer {
    key: Arc<String>,
    offer: Invitation,
    claim: Option<String>,
    private: Option<ring::agreement::EphemeralPrivateKey>,
    browser: Option<browser::Pairing>,
    controls: bool,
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
struct Policy {
    allowed: Scope,
    appearance: Option<Appearance>,
    #[serde(default, rename = "accountBrowsers")]
    account_browsers: bool,
    #[serde(default)]
    controls: bool,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Status {
    id: String,
    account: Option<String>,
    confirmed: bool,
    #[serde(default, rename = "browserKey")]
    browser_key: Option<String>,
    #[serde(default)]
    controls: bool,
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
    #[cfg(test)]
    if let Some(url) = tests::relay::origin() {
        return Some(url);
    }
    if !cfg!(any(target_os = "linux", target_os = "macos", windows)) {
        return None;
    }
    option_env!("ORCHEVIA_WORKSPACE_ORIGIN")
        .filter(|url| allowed_origin(url, cfg!(debug_assertions)))
}
fn new_id() -> String {
    Uuid::new_v4().to_string()
}
fn keychain(id: &str) -> Result<keyring::Entry> {
    #[cfg(not(any(target_os = "linux", target_os = "macos", windows)))]
    {
        let _ = id;
        Err("Secure storage is unavailable on this platform.".into())
    }
    #[cfg(any(target_os = "linux", target_os = "macos", windows))]
    {
        #[cfg(test)]
        if std::env::var("ORCHEVIA_TEST_VAULT").as_deref() != Ok("isolated") {
            return Err("Tests never open the credential store of this computer.".into());
        }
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
/// Whether the person closed or refused the credential store's prompt. Asking
/// again without them would only reopen it. A store that is not ready yet, for
/// example right after sign-in, is a different error and worth a retry.
fn declined(error: &keyring::Error) -> bool {
    use keyring::Error::{NoStorageAccess, PlatformFailure};
    let (NoStorageAccess(cause) | PlatformFailure(cause)) = error else {
        return false;
    };
    declined_cause(&format!("{cause:?}"))
}
/// `keyring` hides the platform error, so read its debug form: the name of a
/// Secret Service error on Linux, or a Security framework status on macOS.
fn declined_cause(cause: &str) -> bool {
    const CANCELLED: &str = "-128";
    const REFUSED: &str = "-25293";
    let status = cause
        .strip_prefix("Error { code: ")
        .and_then(|rest| rest.split([',', ' ']).next());
    matches!(cause, "Prompt" | "Locked") || status == Some(CANCELLED) || status == Some(REFUSED)
}
/// A closed prompt during something the person just asked for.
fn try_again(error: String) -> String {
    if error == DECLINED {
        return "Your OS credential store stayed locked because its prompt was closed. Try again and unlock it.".into();
    }
    error
}
#[cfg(windows)]
struct Credentials;
#[cfg(windows)]
impl Credentials {
    fn entry(name: &str) -> keyring::Result<keyring::Entry> {
        keychain(name).map_err(|error| keyring::Error::NoStorageAccess(error.into()))
    }
}
#[cfg(windows)]
impl pieces::Entries for Credentials {
    fn read(&self, name: &str) -> keyring::Result<Vec<u8>> {
        Self::entry(name)?.get_secret()
    }
    fn write(&self, name: &str, value: &[u8]) -> keyring::Result<()> {
        Self::entry(name)?.set_secret(value)
    }
    fn delete(&self, name: &str) -> keyring::Result<()> {
        Self::entry(name)?.delete_credential()
    }
}
async fn store(id: String, key: Option<Arc<String>>) -> Result<()> {
    tauri::async_runtime::spawn_blocking(move || {
        let entry = keychain(&id)?;
        #[cfg(windows)]
        let r = {
            drop(entry);
            match key {
                Some(k) => pieces::put(&Credentials, &id, &k),
                // Nobody asks again later, so a passing failure gets a second try.
                None => {
                    pieces::delete(&Credentials, &id).or_else(|_| pieces::delete(&Credentials, &id))
                }
            }
        };
        #[cfg(not(windows))]
        let r = match key {
            Some(k) => entry.set_password(&k),
            None => entry.delete_credential(),
        };
        r.map_err(|error| {
            let text = "Could not update the OS credential store.";
            if declined(&error) { DECLINED } else { text }.to_owned()
        })
    })
    .await
    .map_err(|_| "Credential store unavailable.")?
}
fn forget_full(device: &str, grant: &str) {
    let id = format!("full:{device}:{grant}");
    tauri::async_runtime::spawn(async move {
        let _ = store(id, None).await;
    });
}
async fn load(id: String) -> Result<Arc<String>> {
    tauri::async_runtime::spawn_blocking(move || {
        let entry = keychain(&id)?;
        #[cfg(windows)]
        let key = {
            drop(entry);
            pieces::get(&Credentials, &id)
        };
        #[cfg(not(windows))]
        let key = entry.get_password();
        let key = key.map_err(|error| {
            let text = "Unlock your OS credential store or pair again.";
            if declined(&error) {
                DECLINED
            } else {
                text
            }
        })?;
        Ok(Arc::new(key))
    })
    .await
    .map_err(|_| "Credential store unavailable.")?
}
const FULL_BACKUP: &str = "Remove an older setup copy in web Settings before creating another.";
const MISSING: &str = "The remembered draft no longer exists.";
const UNCONFIRMED: &str = "The service did not confirm the setup copy.";
const DRAFT_REFUSED: &str = "The service declined this draft. Review it and share again.";
const REVOKED: &str = "Pairing expired or access revoked. Connect again.";
const DECLINED: &str = "Your OS credential store stayed locked because its prompt was closed. Local work continues. Choose Reconnect or Sync now to unlock it.";
const LIMITED: &str = "Too many requests. Try again later.";
/// Hints that arrive close together become one more sync.
const HINT_GAP: Duration = Duration::from_secs(2);
/// One client for every relay request, so check-ins reuse an open connection
/// instead of repeating the TLS handshake.
fn client() -> Result<reqwest::Client> {
    static CLIENT: std::sync::OnceLock<reqwest::Client> = std::sync::OnceLock::new();
    if let Some(client) = CLIENT.get() {
        return Ok(client.clone());
    }
    let client = reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(Duration::from_secs(10))
        // Drop a quiet connection before routers and sleeping computers do.
        .pool_idle_timeout(Duration::from_secs(30))
        .build()
        .map_err(|_| "Network unavailable.")?;
    Ok(CLIENT.get_or_init(|| client).clone())
}
/// How long this many bytes may take. A large reply needs its time on a slow
/// line: when it fails, it is sent again, and later replies wait behind it.
fn patience(bytes: usize) -> Duration {
    Duration::from_secs(10 + bytes as u64 / 25_000)
}
/// The longest answer that is read. A short question can have one.
const LONGEST: usize = 2 * 1024 * 1024;
/// Between two pieces of an answer. A slow line goes on, a dead one does not.
const QUIET: Duration = Duration::from_secs(10);
async fn post<T: serde::de::DeserializeOwned>(key: &str, path: &str, body: Value) -> Result<T> {
    let base = origin().ok_or("This build has no workspace service configured.")?;
    let body = serde_json::to_vec(&body).map_err(|_| "Could not prepare request.")?;
    let sent = Utc::now().timestamp_millis();
    let begins = patience(body.len());
    let request = client()?
        .post(format!("{base}/api/device/{path}"))
        .bearer_auth(key)
        .timeout(begins + patience(LONGEST))
        .header("content-type", "application/json")
        .body(body);
    let response = match tokio::time::timeout(begins, request.send()).await {
        Ok(Ok(response)) => response,
        Ok(Err(error)) if clock::broke_connection(&error) => {
            return Err("Cannot connect securely with the date and time of this computer. Turn on automatic date and time. Local work is saved.".into())
        }
        _ if path == "backup" => return Err(UNCONFIRMED.into()),
        _ => return Err("Cannot reach the service. Local work is saved.".into()),
    };
    clock::observe(sent, &response);
    match response.status().as_u16() {
        200 => (),
        401 => return Err(REVOKED.into()),
        409 if path == "drafts" => {
            let value: Value = read_json(response).await.map_err(|_| DRAFT_REFUSED)?;
            if value.get("current") == Some(&Value::Null) {
                return Err(MISSING.into());
            }
            return serde_json::from_value(value["current"].clone())
                .map_err(|_| DRAFT_REFUSED.into());
        }
        403 if path == "drafts" => {
            return Err("Workflow sync paused on the web. Refresh permissions.".into())
        }
        400 | 404 | 413 | 415 | 422 if path == "drafts" => return Err(DRAFT_REFUSED.into()),
        409 if path == "backup" => return Err(FULL_BACKUP.into()),
        409 if path == "confirm" => {
            let asks = read_json::<Value>(response).await;
            if asks.is_ok_and(|v| v["code"] == "compare") {
                return Err(ANSWER_PHONE.into());
            }
            return Err("The pairing code expired. Create a new one.".into());
        }
        status @ (404 | 409 | 413) if [share::CREATE, share::DELETE].contains(&path) => {
            return Err(share::refusal(status).into())
        }
        429 if path == "mail" => {
            if read_json::<Value>(response)
                .await
                .is_ok_and(|v| v["code"] == "transfer_limit")
            {
                return Err(TOO_LARGE.into());
            }
            return Err(LIMITED.into());
        }
        429 => return Err(LIMITED.into()),
        500..=599 if path == "backup" => return Err(UNCONFIRMED.into()),
        _ => return Err("The service declined this request.".into()),
    }
    match read_json(response).await {
        Err(_) if path == "backup" => Err(UNCONFIRMED.into()),
        Err(error) if path == "drafts" && (error == TOO_LARGE || error == INVALID_BODY) => {
            Err(DRAFT_REFUSED.into())
        }
        result => result,
    }
}
const ANSWER_PHONE: &str =
    "First answer on the phone: choose “Yes, they match” there. Then confirm here.";
const TOO_LARGE: &str = "Workspace response is too large.";
const INVALID_BODY: &str = "Invalid workspace response.";
const INTERRUPTED: &str = "Interrupted response.";
pub(crate) async fn read_json<T: serde::de::DeserializeOwned>(
    mut response: reqwest::Response,
) -> Result<T> {
    let mut data = Vec::new();
    while let Some(chunk) = tokio::time::timeout(QUIET, response.chunk())
        .await
        .map_err(|_| INTERRUPTED)?
        .map_err(|_| INTERRUPTED)?
    {
        if data.len() + chunk.len() > LONGEST {
            return Err(TOO_LARGE.into());
        }
        data.extend_from_slice(&chunk);
    }
    serde_json::from_slice(&data).map_err(|_| INVALID_BODY.into())
}
impl Session {
    fn should_resume(&mut self, db: &SqliteDb) -> bool {
        self.pending.is_none()
            && self.active.is_none()
            && !self.declined
            && self.issue.as_deref() != Some(REVOKED)
            && self
                .read(db)
                .is_ok_and(|s| !s.device_id.is_empty() && !s.paused)
    }
    fn channel(&self) -> Channel {
        let open = self.live.is_some()
            && self
                .data
                .as_ref()
                .is_some_and(|d| d.account_access == self.live);
        match self.idle {
            _ if !open => Channel::Closed,
            None => Channel::Open,
            Some(period) => Channel::Idle(period),
        }
    }
    /// How often to check for something to send. While the relay sends hints,
    /// `due` keeps most of these checks on this computer.
    fn poll_delay(&self) -> Duration {
        let seconds = if self.pending.is_some() || self.active.is_none() {
            return Duration::from_secs(3);
        } else if self.channel() != Channel::Closed {
            // Active Full workspace readers get immediate encrypted responses.
            // Keep a slower heartbeat for outlines, policy and offline recovery.
            15
        } else if self.data.as_ref().is_some_and(|d| {
            d.sync_scope().is_some()
                || d.links
                    .iter()
                    .any(|l| l.grant.can_check || l.grant.can_watch)
        }) {
            5
        } else {
            20
        };
        pace::retry(
            Duration::from_secs(seconds),
            self.failures,
            self.limited,
            Duration::from_secs(60),
        )
    }
    fn on_break(&self, now: std::time::Instant) -> bool {
        self.paused_until.is_some_and(|until| now < until)
    }
    /// Whether to contact the relay now. A computer that shares only outlines
    /// and progress has no socket, and some networks block it. Then it asks
    /// less often while nothing happens on either side: all computers share
    /// what the relay can answer in a day. A socket without an announced
    /// period leaves the pace to the checks.
    fn due(&mut self, db: &SqliteDb, now: std::time::Instant, clock: i64) -> bool {
        if self.on_break(now) {
            return false;
        }
        let recent = self
            .stirred
            .is_some_and(|at| now.saturating_duration_since(at) < STIRRED);
        let period = match self.channel() {
            Channel::Idle(period) => period,
            Channel::Closed if !recent => CALM,
            _ => return true,
        };
        if self.pending.is_some() || self.active.is_none() || self.changed || self.failures > 0 {
            return true;
        }
        let Ok((basis, fresh)) = self.next_sync(db) else {
            return true;
        };
        let unchanged = !fresh
            && self.accepted.as_ref().is_some_and(|last| {
                let passed = now.saturating_duration_since(last.at);
                // They differ after sleep, or when someone corrects the clock.
                let drift = clock - last.clock - passed.as_millis() as i64;
                last.basis == basis
                    && drift.abs() < 5_000
                    && passed < pace::spread(period, last.random)
            });
        if unchanged {
            self.up_to_date_at = Some(Utc::now().timestamp_millis());
        }
        !unchanged
    }
    /// Prepare the next sync without sending or saving anything. Returns its
    /// basis and whether it relies on a fresh challenge or upload.
    fn next_sync(&mut self, db: &SqliteDb) -> Result<(String, bool)> {
        let mut data = self.read(db)?;
        let payload = data.outgoing(db, Utc::now().timestamp_millis(), "")?;
        self.refresh_keys(&data);
        let fresh = data.pending().is_some()
            || data.links.iter().any(|l| l.grant.can_check)
            || self.controls.as_ref().map_or(
                self.controls_available
                    && !data.starts.is_empty()
                    && !paired::grant(&data).is_some_and(|(_, full)| full),
                |c| c.offers(db, &data, &payload),
            );
        Ok((self.basis(db, &data, &payload)?, fresh))
    }
    /// Identifies what a sync tells the relay. It leaves out what changes on
    /// its own: the nonce, the controls challenge and a sealed report's bytes.
    fn basis(&self, db: &SqliteDb, data: &connected::State, payload: &Value) -> Result<String> {
        let mut payload = payload.clone();
        payload["nonce"] = Value::Null;
        let appearance = data
            .sync_scope()
            .is_some_and(|s| s.preferences)
            .then(|| Appearance::from_local(db, 0))
            .transpose()?;
        connected::digest(&(
            payload,
            appearance,
            (&data.browser_id, self.browser.is_some()),
            (paired::grant(data), self.roster.is_some()),
            (data.reports, &data.report_salt),
            self.controls.as_ref().and_then(|c| c.receipt.as_ref()),
        ))
    }
    fn read(&mut self, db: &SqliteDb) -> Result<connected::State> {
        if self.data.is_none() {
            self.data = Some(connected::State::load(db)?)
        }
        self.data
            .clone()
            .ok_or_else(|| "Local workspace unavailable.".into())
    }
    fn update(&mut self, db: &SqliteDb, mut data: connected::State) -> Result<()> {
        controls::prune(db, &mut data);
        self.save_state(db, data)?;
        self.controls = None;
        Ok(())
    }
    fn save_state(&mut self, db: &SqliteDb, data: connected::State) -> Result<()> {
        // Report sharing is independent of remote execution authority.
        data.save(db)?;
        if let Some(previous) = &self.data {
            if let Some(old) = &previous.account_access {
                if Some(old) != data.account_access.as_ref() {
                    forget_full(&previous.device_id, old);
                }
            }
        }
        if data.account_access.is_none() {
            self.roster = None;
            self.roster_load = None;
        }
        self.data = Some(data);
        self.generation = self.generation.wrapping_add(1);
        self.challenge = None;
        self.issue = None;
        Ok(())
    }
    fn trust_browser(
        &mut self,
        db: &SqliteDb,
        mut state: connected::State,
        replacing: bool,
        tag: String,
        secret: Arc<String>,
    ) -> Result<()> {
        if replacing {
            // The vault could have been waiting on a user prompt across
            // multiple successful syncs. Retain those acknowledgements.
            let current = self.read(db)?;
            if current.device_id != state.device_id
                || current.account != state.account
                || self.active.is_none()
            {
                return Err(REVOKED.into());
            }
            state = current;
        }
        state.workspace_access = None;
        state.account_access = None;
        state.input_access = None;
        state.browser_id = Some(tag);
        state.report_salt = state.reports.then(new_id);
        self.update(db, state)?;
        self.browser_load = None;
        self.reports = Default::default();
        self.browser = Some(secret);
        Ok(())
    }
    fn finish_browser_load(&mut self, data: &connected::State) {
        let Some(load) = self.browser_load.as_mut() else {
            return;
        };
        use tokio::sync::oneshot::error::TryRecvError;
        match load.try_recv() {
            Err(TryRecvError::Empty) => return,
            Ok(Ok(secret))
                if self.active.is_some()
                    && data.browser_id.as_ref().is_some_and(|tag| {
                        browser::verification(&secret, &data.device_id).as_ref() == Ok(tag)
                    }) =>
            {
                self.browser = Some(secret)
            }
            Ok(Err(error)) => self.declined |= error == DECLINED,
            _ => (),
        }
        self.browser_load = None;
    }
    // Never hold a sync open for a credential-store prompt. Keep at most
    // one read in flight per key, scoped to this session and grant.
    fn refresh_keys(&mut self, data: &connected::State) {
        self.finish_browser_load(data);
        if let Some(rx) = self.roster_load.as_mut() {
            match rx.try_recv() {
                Err(tokio::sync::oneshot::error::TryRecvError::Empty) => (),
                result => {
                    self.roster_load = None;
                    match result {
                        Ok(Ok(roster))
                            if Some(&roster.grant) == data.account_access.as_ref()
                                && self.active.is_some() =>
                        {
                            self.roster = Some(Arc::new(roster));
                        }
                        Ok(Err(error)) => self.declined |= error == DECLINED,
                        _ => (),
                    }
                }
            }
        }
        if self.active.is_none()
            || self.declined
            || self
                .retry_keys
                .is_some_and(|t| t > std::time::Instant::now())
        {
            return;
        }
        if let Some(tag) = data
            .browser_id
            .as_ref()
            .filter(|_| self.browser.is_none() && self.browser_load.is_none())
        {
            let key = format!("browser:{}:{tag}", data.device_id);
            let (tx, rx) = tokio::sync::oneshot::channel();
            self.browser_load = Some(rx);
            tokio::spawn(async move {
                let _ = tx.send(load(key).await);
            });
        }
        if let Some(grant) = data
            .account_access
            .clone()
            .filter(|_| self.roster.is_none() && self.roster_load.is_none())
        {
            self.roster_load = Some(members::Roster::load_async(data.device_id.clone(), grant));
        }
        self.retry_keys = Some(std::time::Instant::now() + Duration::from_secs(30));
    }
    fn stop(&mut self) {
        self.changed = false;
        self.accepted = None;
        self.stirred = None;
        self.up_to_date_at = None;
        self.failures = 0;
        self.limited = false;
        self.paused_until = None;
        self.roster_load = None;
        self.retry_keys = None;
        self.account_browsers = false;
        self.browser_load = None;
        self.browser = None;
        self.roster = None;
        self.reports = Default::default();
        self.controls = None;
        self.controls_available = false;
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
    pub fn with_runtime(
        starter: crate::commands::EngineStarter,
        wake: Arc<tokio::sync::Notify>,
    ) -> Self {
        Self {
            runtime: Some((starter, wake)),
            ..Default::default()
        }
    }
    async fn view(&self, db: &SqliteDb, imported: Option<String>) -> Result<View> {
        let mut local = self.inner.lock().await;
        if local
            .pending
            .as_ref()
            .is_some_and(|p| p.offer.expires <= Utc::now().timestamp_millis())
        {
            local.pending = None;
            local.issue = Some("Pairing expired. Request a new code.".into())
        }
        let mut workspace = local.read(db)?;
        // The stored revision may predate an offline change. Do not present
        // it as a fresh remote update to the UI while the upload is pending.
        if let Some(last) = &workspace.appearance {
            if Appearance::from_local(db, last.revision).as_ref() != Ok(last) {
                workspace.appearance = None;
            }
        }
        let offer = local.pending.as_ref();
        Ok(View {
            endpoint: origin().map(str::to_owned),
            connected: local.active.is_some(),
            code: offer.map(|p| p.offer.code.clone()),
            expires: offer.map(|p| p.offer.expires),
            claim: offer.and_then(|p| p.claim.clone()),
            members: local
                .roster
                .as_deref()
                .filter(|r| Some(&r.grant) == workspace.account_access.as_ref())
                .map(|r| {
                    let mut view = r.view(&workspace.device_id);
                    let seen = db.browsers_seen().unwrap_or_default();
                    for browser in view["browsers"].as_array_mut().into_iter().flatten() {
                        let at = browser["id"].as_str().and_then(|id| seen.get(id));
                        browser["seen"] = json!(at);
                    }
                    view
                }),
            workspace,
            issue: local.issue.clone(),
            imported,
            verification: offer.and_then(|p| p.browser.as_ref().map(|b| b.id.clone())),
            recovery_key: None,
            backup_unconfirmed: false,
            control_until: local
                .controls
                .as_ref()
                .map(|c| c.expires)
                .filter(|v| *v > Utc::now().timestamp_millis()),
            controls_available: offer.map_or(local.controls_available, |p| p.controls),
            account_browsers: local.account_browsers,
            up_to_date_at: local.up_to_date_at,
            credentials_declined: local.declined,
        })
    }
    pub async fn act(&self, db: &SqliteDb, action: Action) -> Result<View> {
        // Serialize decisions with sync, but release the session lock during
        // the network request so pause and disconnect can still take effect.
        let _review = if matches!(
            action,
            Action::ApplyVersion { .. } | Action::RejectVersion { .. } | Action::DeleteDraft { .. }
        ) {
            Some(self.poll.lock().await)
        } else {
            None
        };
        if matches!(action, Action::ApplyVersion { .. }) {
            // Accept changes the workflow that schedules run. Refresh the
            // online head first, then apply_version rechecks both snapshots.
            // Sync rotates the challenge even within a single clock tick.
            let before = self.inner.lock().await.challenge.clone();
            self.poll_once(db).await;
            let local = self.inner.lock().await;
            if local.challenge.is_none() || before == local.challenge {
                return Err(local
                    .issue
                    .clone()
                    .unwrap_or_else(|| "Reconnect before applying a version.".into()));
            }
        }
        let mut imported = None;
        let _pairing = if matches!(action, Action::Confirm { .. }) {
            Some(self.pairing.lock().await)
        } else {
            None
        };
        let _roster = if matches!(
            action,
            Action::RevokeBrowser { .. }
                | Action::AllowBrowser { .. }
                | Action::AcceptBrowsers { .. }
                | Action::BrowserAccess {
                    full: true,
                    enabled: true,
                    ..
                }
        ) {
            Some(self.enrollment.lock().await)
        } else {
            None
        };
        let mut recovery_key = None;
        let mut backup_unconfirmed = false;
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
                Action::Backup { workflow_ids } => {
                    let key = local
                        .active
                        .clone()
                        .ok_or("Resume sharing before creating a copy.")?;
                    let generation = local.generation;
                    let snapshot = connected::Setup::capture(db, &workflow_ids)?;
                    let (id, data, code) = setup::seal(&snapshot, &workspace.account)?;
                    drop(local);
                    let upload =
                        post::<Value>(&key, "backup", json!({"v":1,"id":id,"data":data})).await;
                    if self.inner.lock().await.generation != generation {
                        return Err(
                            "Pairing changed. Check your encrypted copies in web Settings.".into(),
                        );
                    }
                    match upload {
                        Ok(_) => (),
                        Err(e) if e == UNCONFIRMED => backup_unconfirmed = true,
                        Err(e) => return Err(e),
                    }
                    recovery_key = Some(code);
                }
                Action::Restore { code } => {
                    let key = local
                        .active
                        .clone()
                        .ok_or("Resume sharing before restoring.")?;
                    let generation = local.generation;
                    let id = code
                        .split_once('.')
                        .map(|(id, _)| id)
                        .filter(|id| Uuid::parse_str(id).is_ok())
                        .ok_or("Check your recovery key.")?;
                    drop(local);
                    let saved: Value = post(&key, "restore", json!({"v":1,"id":id})).await?;
                    let mut l = self.inner.lock().await;
                    if l.generation != generation {
                        return Err("Pairing changed.".into());
                    }
                    let mut current = l.read(db)?;
                    let copy = setup::open(
                        saved["data"].as_str().ok_or("Invalid setup.")?,
                        &current.account,
                        &code,
                    )?;
                    copy.restore(db, &mut current, &connected::digest(&code)?)?;
                    l.data = Some(current);
                    l.controls = None;
                    l.challenge = None;
                    l.generation = l.generation.wrapping_add(1);
                }
                Action::RevokeBrowser { ref grant, .. }
                | Action::AllowBrowser { ref grant, .. }
                | Action::AcceptBrowsers { ref grant, .. } => {
                    let mut roster = local
                        .roster
                        .as_deref()
                        .filter(|r| {
                            &r.grant == grant && workspace.account_access.as_ref() == Some(grant)
                        })
                        .ok_or("Full workspace access changed.")?
                        .clone();
                    let device = &workspace.device_id;
                    let mut answered = None;
                    let (id, change, detail) = match &action {
                        Action::RevokeBrowser { id, .. } => {
                            let waited = roster.key(id).is_some() && roster.level(id).is_none();
                            answered = roster.code(id, device).filter(|_| waited);
                            let name = roster.title(id);
                            roster.revoke(id)?;
                            let change = if waited { "declined" } else { "revoked" };
                            ((id.as_str(), name), change, "")
                        }
                        Action::AllowBrowser {
                            id, level, code, ..
                        } => {
                            // The list may have changed under the pointer.
                            if roster.code(id, device).as_ref() != Some(code) {
                                return Err(
                                    "This browser is no longer waiting. Check the list again."
                                        .into(),
                                );
                            }
                            let waited = roster.level(id).is_none();
                            answered = waited.then(|| code.clone());
                            roster.allow(id, *level)?;
                            let change = if waited { "approved" } else { "changed" };
                            ((id.as_str(), roster.title(id)), change, level.label())
                        }
                        Action::AcceptBrowsers { enabled, .. } => {
                            roster.accepting = *enabled;
                            let change = if *enabled { "resumed" } else { "paused" };
                            (("", "All browsers".into()), change, "")
                        }
                        _ => return Err(INVALID_BODY.into()),
                    };
                    let _ = db.log_browser_activity(
                        now,
                        (id.0, &id.1),
                        &format!("access.{change}"),
                        detail,
                        true,
                    );
                    if let Some(code) = answered {
                        paired::answered(db, &code);
                    }
                    // Serialize the vault write with admission. Invalidate the
                    // old in-memory authority before any more work can start.
                    let roster = Arc::new(roster);
                    local.roster = Some(roster.clone());
                    drop(local);
                    if roster.save(&workspace.device_id).await.is_err() {
                        let mut session = self.inner.lock().await;
                        let mut current = session.read(db)?;
                        if current.account_access.as_ref() == Some(grant) {
                            current.account_access = None;
                            session.update(db, current)?;
                        }
                        return Err(
                            "Could not save browser permissions. Full workspace was turned off."
                                .into(),
                        );
                    }
                }
                Action::BrowserAccess {
                    device,
                    browser,
                    full,
                    enabled,
                    level,
                } => {
                    if workspace.device_id != device
                        || workspace.browser_id.as_ref() != Some(&browser)
                        || (enabled
                            && (local.active.is_none()
                                || local.browser.is_none()
                                || !local.controls_available
                                || self.runtime.is_none()
                                || (full
                                    && (!local.account_browsers
                                        || workspace.allowed != Some(Scope::ALL)))))
                    {
                        return Err(
                            "Connect the paired browser and check sync permissions first.".into(),
                        );
                    }
                    if full && enabled {
                        let mut roster = members::Roster::new(new_id());
                        roster.paired = level;
                        let generation = local.generation;
                        drop(local);
                        roster.save(&device).await.map_err(try_again)?;
                        let mut session = self.inner.lock().await;
                        if session.generation != generation
                            || !session.controls_available
                            || !session.account_browsers
                        {
                            forget_full(&device, &roster.grant);
                            return Err("Connection changed. Review access again.".into());
                        }
                        let mut current = session.read(db)?;
                        if current.allowed != Some(Scope::ALL) || current.account_access.is_some() {
                            forget_full(&device, &roster.grant);
                            return Err("Full workspace access changed.".into());
                        }
                        current.workspace_access = None;
                        current.account_access = Some(roster.grant.clone());
                        // The level says now what a browser may start. The
                        // choices for limited sharing rest until this ends.
                        session.controls = None;
                        session.update(db, current)?;
                        session.roster = Some(Arc::new(roster));
                    } else {
                        if full {
                            workspace.workspace_access = None;
                            if workspace.account_access.take().is_some() {
                                let _ = db.log_browser_activity(
                                    now,
                                    ("", "All browsers"),
                                    "access.revoked",
                                    "",
                                    true,
                                );
                            }
                        } else {
                            workspace.input_access = enabled.then(new_id);
                        }
                        local.update(db, workspace)?;
                    }
                }
                Action::StartAccess {
                    device,
                    choice,
                    enabled,
                } => {
                    if device.is_empty() || device != workspace.device_id {
                        return Err("Pairing changed.".into());
                    }
                    if enabled {
                        if local.active.is_none()
                            || local.browser.is_none()
                            || !local.controls_available
                            || self.runtime.is_none()
                        {
                            return Err("Connect this browser and enable remote runs first.".into());
                        }
                        controls::allow_start(db, &mut workspace, &choice)?;
                    } else {
                        workspace.starts.remove(&choice.workflow_id);
                    }
                    local.save_state(db, workspace)?;
                    // Outstanding signed requests must not survive a grant change.
                    if let Some(c) = &mut local.controls {
                        c.invalidate(now);
                    }
                }
                Action::Arm { grants } => {
                    if local.active.is_none() || !local.controls_available || self.runtime.is_none()
                    {
                        return Err("Connect and sync before allowing controls.".into());
                    }
                    let secret = local.browser.as_deref().ok_or("Pair a browser first.")?;
                    let controls = Controls::arm(db, &workspace, &grants, now, secret)?;
                    local.controls = Some(controls);
                    local.generation = local.generation.wrapping_add(1);
                }
                Action::Reports { device, enabled } => {
                    if device != workspace.device_id
                        || device.is_empty()
                        || (enabled && local.active.is_none())
                    {
                        return Err("Reconnect this computer first.".into());
                    }
                    if enabled && local.browser.is_none() {
                        return Err("Pair a browser first.".into());
                    }
                    workspace.reports = enabled;
                    if enabled {
                        workspace.report_salt.get_or_insert_with(new_id);
                    } else {
                        workspace.report_salt = None;
                    }
                    local.save_state(db, workspace)?;
                    local.reports = Default::default();
                    if !enabled {
                        drop(local);
                        let _ = store(format!("reports:{device}"), None).await;
                    }
                }
                Action::Disarm => {
                    local.controls = None;
                    local.generation = local.generation.wrapping_add(1);
                }
                Action::OpenSignIn => {
                    drop(local);
                    let service =
                        origin().ok_or("This build has no workspace service configured.")?;
                    orchevia_core::desktop::open_web_link(&format!("{service}/login"))?;
                }
                Action::CancelBrowser => {
                    if workspace.device_id.is_empty() {
                        return Err("No paired computer.".into());
                    }
                    local.pending = None;
                    local.generation = local.generation.wrapping_add(1);
                }
                Action::PairBrowser | Action::Start { .. } => {
                    if !cfg!(any(target_os = "linux", target_os = "macos", windows)) {
                        return Err("Secure storage is unavailable on this platform.".into());
                    }
                    let (private, public) = browser::offer()?;
                    let (key, path, body) = if let Action::Start { name } = action {
                        if !connected::safe_text(&name, 48) || !workspace.device_id.is_empty() {
                            return Err(
                                "Choose a short computer name and disconnect any existing pairing."
                                    .into(),
                            );
                        }
                        local.stop();
                        (
                            Arc::new(format!(
                                "{}{}",
                                Uuid::new_v4().simple(),
                                Uuid::new_v4().simple()
                            )),
                            "start",
                            json!({"v":1,"name":name,"desktopKey":public}),
                        )
                    } else {
                        let key = local
                            .active
                            .clone()
                            .ok_or("Reconnect this computer first.")?;
                        local.pending = None;
                        local.generation = local.generation.wrapping_add(1);
                        (key, "browser", json!({"v":1,"desktopKey":public}))
                    };
                    let generation = local.generation;
                    drop(local);
                    let offer: Invitation = post(&key, path, body).await?;
                    if !workspace.device_id.is_empty() && offer.id != workspace.device_id {
                        return Err(INVALID_BODY.into());
                    }
                    if !connected::identifier(&offer.id)
                        || offer.code.len() != 12
                        || !offer.code.bytes().all(|c| c.is_ascii_hexdigit())
                        || offer.expires <= now
                        || offer.expires > now + 310_000
                    {
                        // The code itself lasts five minutes on the relay's clock.
                        let ahead = clock::ahead();
                        let wrong = !(-9_000..285_000).contains(&ahead);
                        return Err(if wrong {
                            format!("The clock on this computer is {}, so the pairing code cannot be used. Turn on automatic date and time, then try again.", clock::describe(ahead))
                        } else {
                            "Invalid pairing code.".into()
                        });
                    }
                    let mut l = self.inner.lock().await;
                    if l.generation == generation {
                        l.pending = Some(Offer {
                            key,
                            offer,
                            claim: None,
                            private: Some(private),
                            browser: None,
                            controls: false,
                        });
                        l.issue = None;
                    }
                }
                Action::Confirm {
                    account,
                    automatic,
                    browser_id,
                    starts,
                    reports,
                } => {
                    let p = local
                        .pending
                        .as_ref()
                        .filter(|o| o.claim.as_ref() == Some(&account) && o.offer.expires > now)
                        .ok_or("Check the pairing code again.")?;
                    let verified = p
                        .browser
                        .as_ref()
                        .filter(|b| b.id == browser_id)
                        .ok_or("Compare the verification numbers again.")?;
                    let secret = Arc::new(verified.secret.clone());
                    let id = p.offer.id.clone();
                    let key = p.key.clone();
                    let replacing = !workspace.device_id.is_empty();
                    let previous = workspace.browser_id.clone();
                    if replacing {
                        if workspace.device_id != id || workspace.account != account {
                            return Err(REVOKED.into());
                        }
                    } else {
                        workspace.device_id = id.clone();
                        workspace.account = account.clone();
                        if let Some(options) = automatic {
                            workspace.configure(db, options, now)?;
                        }
                        if !starts.is_empty() && (!p.controls || self.runtime.is_none()) {
                            return Err("Remote runs are unavailable.".into());
                        }
                        for choice in starts {
                            controls::allow_start(db, &mut workspace, &choice)?;
                        }
                        workspace.reports = reports;
                    }
                    let vault = format!("browser:{id}:{browser_id}");
                    let offer = local.pending.take();
                    local.generation = local.generation.wrapping_add(1);
                    let generation = local.generation;
                    drop(local);
                    let result = async {
                        store(vault.clone(), Some(secret.clone())).await?;
                        if !replacing {
                            store(id.clone(), Some(key.clone())).await?;
                            let _: Value =
                                post(&key, "confirm", json!({"v":1,"account":account})).await?;
                        }
                        let mut l = self.inner.lock().await;
                        if generation != l.generation {
                            return Err("Pairing changed.".to_string());
                        }
                        l.trust_browser(db, workspace, replacing, browser_id, secret)?;
                        l.active = Some(key.clone());
                        l.declined = false;
                        Ok(())
                    }
                    .await;
                    if let Err(error) = result {
                        let _ = store(vault, None).await;
                        if !replacing {
                            let _ = store(id, None).await;
                            let mut local = self.inner.lock().await;
                            if error == ANSWER_PHONE
                                && generation == local.generation
                                && local.pending.is_none()
                            {
                                // Nothing was decided yet: ask again here.
                                local.pending = offer;
                                return Err(error);
                            }
                            drop(local);
                            let _ = post::<Value>(&key, "disconnect", json!({"v":1})).await;
                        }
                        return Err(try_again(error));
                    }
                    if replacing {
                        let old = previous.map_or_else(
                            || format!("reports:{id}"),
                            |old| format!("browser:{id}:{old}"),
                        );
                        let _ = store(old, None).await;
                    }
                }
                Action::Disconnect => {
                    let (stored, pending) = (local.active.clone(), local.pending.take());
                    let id = std::mem::take(&mut workspace.device_id);
                    if !id.is_empty() {
                        let links = db.shared_reports(&id, now).map_or(0, |links| links.len());
                        self.leaving.add(db, &id, stored, links, now);
                    }
                    local.stop();
                    local.update(db, connected::State::default())?;
                    drop(local);
                    let tag = workspace.browser_id;
                    tauri::async_runtime::spawn(async move {
                        if !id.is_empty() {
                            if let Some(tag) = tag {
                                let _ = store(format!("browser:{id}:{tag}"), None).await;
                            }
                            let _ = store(format!("reports:{id}"), None).await;
                        }
                        // A pairing that nobody confirmed is not stored.
                        if let Some(key) = pending.map(|p| p.key) {
                            let _ = post::<Value>(&key, "disconnect", json!({"v":1})).await;
                        }
                    });
                    self.nudge.notify_one();
                }
                Action::Pause => {
                    let key = local.active.clone();
                    let previous = paired::grant(&workspace).map(|(id, _)| id.to_owned());
                    local.stop();
                    workspace.pause_checks();
                    workspace.workspace_access = None;
                    workspace.account_access = None;
                    workspace.input_access = None;
                    workspace.paused = true;
                    local.update(db, workspace)?;
                    drop(local);
                    if let (Some(key), Some(grant)) = (key, previous) {
                        // Pause stops heartbeats. Explicitly withdraw this
                        // epoch so other browsers can lock immediately.
                        let _ = post::<Value>(&key, "withdraw", json!({"v":1,"grant":grant})).await;
                    }
                }
                Action::Configure {
                    automatic,
                    expected_device,
                } => {
                    if expected_device
                        .as_ref()
                        .is_some_and(|id| id != &workspace.device_id)
                    {
                        return Err("Pairing changed. Review the current computer.".into());
                    }
                    workspace.configure(db, automatic, now)?;
                    local.update(db, workspace)?;
                }
                Action::AutoResume(expected)
                    if expected != local.generation || !local.should_resume(db) => {}
                Action::AutoResume(_) | Action::Resume => {
                    // This is an explicit request, or nothing was declined.
                    local.declined = false;
                    if workspace.device_id.is_empty() {
                        return Err("Connect this computer first.".into());
                    }
                    if workspace.paused {
                        // Remember the intent even if the network or vault is
                        // unavailable during this explicit resume.
                        workspace.paused = false;
                        local.update(db, workspace.clone())?;
                    }
                    let generation = local.generation;
                    drop(local);
                    let key = match load(workspace.device_id.clone()).await {
                        Ok(key) => key,
                        Err(error) => {
                            self.vault_failed(generation, &error).await;
                            return Err(error);
                        }
                    };
                    let status: Status = post(&key, "status", json!({"v":1})).await?;
                    if !status.confirmed
                        || status.id != workspace.device_id
                        || status.account.as_ref() != Some(&workspace.account)
                    {
                        return Err(REVOKED.into());
                    }
                    // Keep a slow vault prompt alive across ordinary sync.
                    // The receiver belongs to this session only and is
                    // dropped on disconnect, pause or browser replacement.
                    // Start both vault reads before the first heartbeat. A
                    // normal restart must never publish a transient lock.
                    let mut roster_load = workspace.account_access.as_ref().map(|grant| {
                        members::Roster::load_async(workspace.device_id.clone(), grant.clone())
                    });
                    let mut pending = None;
                    let mut browser = None;
                    let mut declined = false;
                    if let Some(tag) = &workspace.browser_id {
                        let vault = format!("browser:{}:{tag}", workspace.device_id);
                        let (tx, mut rx) = tokio::sync::oneshot::channel();
                        tokio::spawn(async move {
                            let _ = tx.send(load(vault).await);
                        });
                        match tokio::time::timeout(Duration::from_secs(3), &mut rx).await {
                            Err(_) => pending = Some(rx),
                            Ok(Ok(Ok(secret)))
                                if browser::verification(&secret, &workspace.device_id)
                                    .as_ref()
                                    == Ok(tag) =>
                            {
                                browser = Some(secret)
                            }
                            Ok(Ok(Err(error))) => declined |= error == DECLINED,
                            _ => (),
                        }
                    }
                    let mut roster = None;
                    if let Some(rx) = roster_load.as_mut() {
                        if let Ok(result) = tokio::time::timeout(Duration::from_secs(3), rx).await {
                            match result {
                                Ok(Ok(saved)) => roster = Some(Arc::new(saved)),
                                Ok(Err(error)) => declined |= error == DECLINED,
                                Err(_) => (),
                            }
                            roster_load = None;
                        }
                    }
                    let mut l = self.inner.lock().await;
                    if generation == l.generation {
                        l.stop();
                        l.roster = roster;
                        l.roster_load = roster_load;
                        l.browser = browser;
                        l.browser_load = pending;
                        workspace.pause_checks();
                        workspace.paused = false;
                        l.update(db, workspace)?;
                        l.active = Some(key);
                        l.declined = declined;
                        l.issue = None;
                    }
                }
                Action::Share { selection, follow } => {
                    workspace.share_version(db, selection, now, follow)?;
                    local.update(db, workspace)?;
                }
                Action::Follow { workflow_id } => {
                    let mut options = workspace
                        .automatic
                        .clone()
                        .ok_or("Set up automatic sync first.")?;
                    if let Some(only) = &mut options.only {
                        if !only.contains(&workflow_id) {
                            only.push(workflow_id.clone());
                        }
                    }
                    workspace.followed.remove(&workflow_id);
                    workspace.exceptions.retain(|id| id != &workflow_id);
                    workspace.automatic = Some(options);
                    workspace.since = now;
                    if let Some(link) = workspace
                        .links
                        .iter_mut()
                        .find(|l| l.local_id == workflow_id && !l.conflict)
                    {
                        link.suspended = false;
                        link.grant.can_check = false;
                    }
                    local.update(db, workspace)?;
                }
                Action::Unshare { workflow_id } => {
                    workspace.exclude(&workflow_id);
                    workspace.links.retain(|l| l.local_id != workflow_id);
                    local.update(db, workspace)?;
                }
                Action::RejectVersion { .. } | Action::DeleteDraft { .. } => {
                    let (draft, fingerprint) = match &action {
                        Action::RejectVersion { draft, fingerprint } => {
                            (draft, Some(fingerprint.as_str()))
                        }
                        Action::DeleteDraft { draft } => (draft, None),
                        _ => return Err("Check the current draft and sharing permissions.".into()),
                    };
                    let key = local
                        .active
                        .clone()
                        .ok_or("Reconnect before applying a version.")?;
                    let body = workspace.rejection(db, draft, fingerprint)?;
                    let generation = local.generation;
                    drop(local);
                    let saved = post::<Draft>(&key, "drafts", body).await?;
                    let mut local = self.inner.lock().await;
                    if local.active.as_ref() != Some(&key) {
                        return Err(
                            "The connection changed. Sync to confirm the online version.".into(),
                        );
                    }
                    if local.generation != generation {
                        // Another link may have changed during the request.
                        // Validate against the live state and never undo that change.
                        workspace = local.read(db)?;
                    }
                    local.changed = true;
                    self.nudge.notify_one();
                    workspace.rejected(db, draft, fingerprint, saved)?;
                    local.update(db, workspace)?;
                    local.unanswered.remove(&draft.id);
                }
                Action::ApplyVersion {
                    draft,
                    fingerprint,
                    latest,
                    restore,
                } => {
                    if local.active.is_none() {
                        return Err("Reconnect before applying a version.".into());
                    }
                    workspace.apply_version(db, &draft, &fingerprint, latest, restore)?;
                    local.update(db, workspace)?;
                }
                Action::Import { draft } => {
                    let id = workspace.import(db, &draft)?;
                    workspace.exclude(&id);
                    local.update(db, workspace)?;
                    imported = Some(id);
                }
                Action::Sync { unlock } => {
                    if unlock && std::mem::take(&mut local.declined) {
                        local.retry_keys = None;
                    }
                    drop(local);
                    self.tick(db).await;
                }
            }
        }
        let mut view = self.view(db, imported).await?;
        view.recovery_key = recovery_key;
        view.backup_unconfirmed = backup_unconfirmed;
        Ok(view)
    }
    /// Remember a closed credential prompt for this session.
    async fn vault_failed(&self, generation: u64, error: &str) {
        let mut session = self.inner.lock().await;
        if error == DECLINED && session.generation == generation {
            session.declined = true;
            session.issue = Some(DECLINED.into());
        }
    }
    pub async fn after_save(&self, db: &SqliteDb) {
        let mut session = self.inner.lock().await;
        if let Ok(mut state) = session.read(db) {
            let count = state.starts.len();
            controls::prune(db, &mut state);
            if count != state.starts.len() && session.save_state(db, state.clone()).is_err() {
                session.stop();
                session.issue = Some(
                    "Cannot save permission changes. Reconnect after checking storage.".into(),
                );
            }
            if let Some(c) = &mut session.controls {
                c.revoke_changed(db, &state);
            }
        }
    }
    /// Before a run started on this computer. Local work never waits for the
    /// relay: when it cannot confirm the latest version, the saved version
    /// runs. Only a conflict that is already known stops the run.
    pub async fn before_start(&self, db: &SqliteDb, id: &str) -> Result<()> {
        match self.shared_version(db, id, false).await? {
            Version::Private => Ok(()),
            Version::Confirmed(state) | Version::Unconfirmed(state) => settled(&state, id),
        }
    }
    /// Before a run started from a browser. Its user may be looking at a newer
    /// version than this computer has, so the relay must confirm it first.
    async fn before_remote_start(&self, db: &SqliteDb, id: &str) -> Result<()> {
        match self.shared_version(db, id, true).await? {
            Version::Private => Ok(()),
            Version::Confirmed(state) => settled(&state, id),
            Version::Unconfirmed(_) => Err("Cannot confirm the latest version. Retry or pause sharing to run the saved local version.".into()),
        }
    }
    /// Sync once if this workflow can also be edited on the web. Without
    /// `needed`, a break that the relay asked for covers this check too.
    async fn shared_version(&self, db: &SqliteDb, id: &str, needed: bool) -> Result<Version> {
        if origin().is_none() {
            return Ok(Version::Private);
        }
        // Another action may hold the session while it waits for something.
        let session = tokio::time::timeout(Duration::from_secs(1), self.inner.lock()).await;
        let (state, reachable, failing) = match session {
            Ok(mut s) => (
                s.read(db)?,
                s.active.is_some() && (needed || !s.on_break(std::time::Instant::now())),
                s.failures > 0,
            ),
            Err(_) => (connected::State::load(db)?, false, false),
        };
        if !is_shared(&state, id) {
            return Ok(Version::Private);
        }
        if !reachable {
            return Ok(Version::Unconfirmed(state));
        }
        // Do not hold up every run while the relay is known to be away.
        let limit = Duration::from_secs(if failing { 1 } else { 5 });
        let synced = tokio::time::timeout(limit, async {
            let _poll = self.poll.lock().await;
            let previous = {
                let mut session = self.inner.lock().await;
                let state = session.read(db)?;
                // The sync that this one waited for may have started a break.
                if !needed && session.on_break(std::time::Instant::now()) {
                    return Ok((false, state));
                }
                state.last_sync
            };
            self.poll_once(db).await;
            let state = self.inner.lock().await.read(db)?;
            Ok::<_, String>((previous != state.last_sync, state))
        })
        .await;
        match synced {
            Ok(Ok((true, state))) => Ok(Version::Confirmed(state)),
            Ok(Ok((false, state))) => Ok(Version::Unconfirmed(state)),
            Ok(Err(error)) => Err(error),
            Err(_) => {
                // The sync stopped halfway. It may have used up a hint, or
                // have recorded a conflict before it stopped.
                Ok(Version::Unconfirmed(match self.inner.try_lock() {
                    Ok(mut session) => {
                        session.changed = true;
                        session.read(db)?
                    }
                    Err(_) => connected::State::load(db)?,
                }))
            }
        }
    }
    pub async fn tick(&self, db: &SqliteDb) {
        let Ok(_poll) = self.poll.try_lock() else {
            return;
        };
        self.poll_once(db).await;
    }
    async fn poll_once(&self, db: &SqliteDb) {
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
        if offer.is_none() && key.is_none() {
            return;
        }
        let result = if let Some((id, key, expires)) = offer {
            if expires <= Utc::now().timestamp_millis() {
                let mut local = self.inner.lock().await;
                if local.generation == generation {
                    local.pending = None;
                }
                Err("Pairing expired. Request a new code.".into())
            } else {
                match post::<Status>(&key, "status", json!({"v":1,"browser":true})).await {
                    Ok(status) if status.id == id => {
                        let mut l = self.inner.lock().await;
                        if l.generation != generation {
                            return;
                        }
                        let replacing = l.active.is_some();
                        if status.confirmed != replacing {
                            Err(REVOKED.into())
                        } else if let Some(p) = l.pending.as_mut().filter(|p| p.offer.id == id) {
                            p.controls = status.controls;
                            if let (Some(point), Some(account)) = (
                                status.browser_key,
                                status.account.filter(|a| connected::safe_text(a, 254)),
                            ) {
                                if let Some(private) = p.private.take() {
                                    match browser::pair(private, &point, &id) {
                                        Ok(browser) => {
                                            p.browser = Some(browser);
                                            p.claim = Some(account);
                                            Ok(None)
                                        }
                                        Err(e) => Err(e),
                                    }
                                } else {
                                    Ok(None)
                                }
                            } else {
                                Ok(None)
                            }
                        } else {
                            Ok(None)
                        }
                    }
                    Ok(_) => Err(REVOKED.into()),
                    Err(e) => Err(e),
                }
            }
        } else {
            Ok(None)
        };
        // A browser replacement offer must not stall normal sync.
        let result = match (result, key) {
            (Ok(_), Some(key)) => self.exchange(db, generation, key).await,
            (result, _) => result,
        };
        let mut local = self.inner.lock().await;
        if local.generation == generation {
            match result {
                Ok(issue) => {
                    local.failures = 0;
                    local.limited = false;
                    local.paused_until = None;
                    local.issue = issue
                }
                Err(e) => {
                    local.challenge = None;
                    local.failures = local.failures.saturating_add(1);
                    let now = std::time::Instant::now();
                    if e == LIMITED {
                        local.limited = true;
                        local.paused_until = Some(now + local.poll_delay());
                    } else if !local.on_break(now) {
                        // Another failure does not shorten a break.
                        local.limited = false;
                        local.paused_until = None;
                    }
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
            // A hint that arrives from here on asks for another sync.
            l.changed = false;
            (l.read(db)?, l.challenge.take())
        };
        let mut issue = None;
        let mut complete = true;
        if let Some(scope) = data
            .sync_scope()
            .or_else(|| data.browser_id.as_ref().map(|_| Scope::NONE))
        {
            let preferences = scope.preferences;
            let policy: Policy = post(
                &key,
                "policy",
                json!({"v":1,"preferences":preferences,"accountBrowsers":true}),
            )
            .await?;
            {
                let mut session = self.inner.lock().await;
                // After another action on this computer, only what this answer
                // withdraws still counts. After a new pairing, nothing does.
                let current = session.generation == generation;
                if !current
                    && !session
                        .active
                        .as_ref()
                        .is_some_and(|active| Arc::ptr_eq(active, &key))
                {
                    return Ok(None);
                }
                let controls = policy.controls && policy.allowed.runs && policy.allowed.workflows;
                if current {
                    session.account_browsers = policy.account_browsers;
                    session.controls_available = controls;
                }
                if !controls {
                    session.controls_available = false;
                    session.controls = None;
                }
                // Withdrawn access ends now, also when the rest of this sync
                // fails. The next check continues with what is left.
                let mut left = session.read(db)?;
                if restrict(&mut left, policy.allowed) {
                    left.allowed = Some(policy.allowed);
                    if !policy.allowed.workflows {
                        left.pause_checks();
                    }
                    if session.update(db, left).is_err() {
                        session.stop();
                        return Err(
                            "Cannot save permission changes. Reconnect after checking storage."
                                .into(),
                        );
                    }
                    session.changed = true;
                    self.nudge.notify_one();
                    return Ok(None);
                }
                if !current {
                    return Ok(None);
                }
            }
            if data.allowed.is_some_and(|prior| !prior.runs) && policy.allowed.runs {
                for link in &mut data.links {
                    link.shared_at = now;
                }
                data.since = now;
            }
            restrict(&mut data, policy.allowed);
            data.allowed = Some(policy.allowed);
            if !policy.allowed.workflows {
                data.pause_checks();
            }
            if preferences && policy.allowed.preferences {
                if let Err(error) = self
                    .sync_appearance(db, generation, &key, &mut data, policy.appearance)
                    .await
                {
                    if error == REVOKED || error == LIMITED {
                        return Err(error);
                    }
                    issue = Some(format!("Appearance sync delayed. {error}"));
                    complete = false;
                }
            }
        }
        let nonce = new_id();
        let mut payload = data.outgoing(db, now, &nonce)?;
        if let Some((link, out)) = data.pending() {
            let id = link.grant.id.clone();
            let upload = connected::digest(&(link.grant.revision.saturating_add(1), &link.graph))?;
            {
                let mut l = self.inner.lock().await;
                if l.generation != generation {
                    return Ok(None);
                }
                l.unanswered.entry(id.clone()).or_default().insert(upload);
                // A new online copy keeps its id when this answer gets lost.
                // Another id would leave a second copy there.
                if link.grant.revision == 0 {
                    data.save(db)?;
                    l.data = Some(data.clone());
                }
            }
            let saved = post::<Draft>(&key, "drafts", out).await;
            let mut l = self.inner.lock().await;
            if l.generation != generation {
                return Ok(None);
            }
            let earlier = match &saved {
                Ok(draft) => {
                    let stored = connected::digest(&(draft.revision, &draft.graph))?;
                    let sent = l.unanswered.remove(&id);
                    sent.is_some_and(|sent| sent.contains(&stored))
                }
                Err(_) => false,
            };
            match saved {
                Ok(draft) if draft.deleted && draft.id == id && data.retry_missing_pointer(&id) => {
                }
                Err(error) if error == MISSING && data.retry_missing_pointer(&id) => (),
                Ok(draft) if earlier && data.continue_from(&id, &draft) => (),
                Ok(draft) => {
                    if let Err(error) = data.accept_saved(&id, draft) {
                        data.suspend_upload(&id);
                        issue = Some(error);
                    }
                }
                Err(error) if error == DRAFT_REFUSED || error == MISSING => {
                    data.suspend_upload(&id);
                    issue = Some(error);
                }
                Err(error) => return Err(error),
            }
            data.save(db)?;
            l.data = Some(data.clone());
            payload = data.outgoing(db, Utc::now().timestamp_millis(), &nonce)?;
        }
        let basis;
        {
            let mut session = self.inner.lock().await;
            if session.generation != generation {
                return Ok(None);
            }
            controls::prune(db, &mut data);
            if session.controls.as_ref().is_some_and(|c| c.expired(now)) {
                session.controls = None;
            }
            session.refresh_keys(&data);
            basis = session.basis(db, &data, &payload)?;
            if let Some(id) = &data.browser_id {
                payload["browserId"] = json!(id);
                if session.browser.is_none() {
                    payload["browserLocked"] = json!(true);
                    issue = Some(if session.declined { DECLINED } else {
                        "Unlock your OS credential store. Browser access retries automatically without changing your permissions."
                    }.into());
                }
            }
            if let Some(secret) = session
                .browser
                .clone()
                .filter(|_| data.browser_id.is_some())
            {
                if session.controls_available && self.runtime.is_some() {
                    let access = paired::grant(&data);
                    if data.account_access.is_some() && !session.account_browsers {
                        issue = Some("Signed-in browsers need an updated workspace service. Other sync remains available.".into());
                    } else if let Some((grant, full)) = access {
                        let multi = data.account_access.is_some();
                        payload["access"] =
                            json!({"version": if multi {2} else {1},"grant":grant,"full":full});
                        if multi && session.roster.is_none() {
                            payload["workspaceLocked"] = json!(true);
                            issue = Some(if session.declined { DECLINED } else {
                                "Unlock the OS credential store for Full workspace. Browser permissions retry automatically."
                            }.into());
                        }
                    }
                    // Starts from limited sharing do not count next to a
                    // browser whose level may be View only.
                    if access.is_some_and(|(_, full)| full) {
                        session.controls = None;
                    } else if session.controls.is_none() && !data.starts.is_empty() {
                        session.controls = Some(Controls::paired(&data, &secret, now)?);
                    }
                    if let Some(c) = session.controls.as_mut() {
                        c.offer(db, &data, &mut payload, now)?;
                    }
                }
                if let Some(salt) = data
                    .report_salt
                    .as_ref()
                    .filter(|_| data.reports && data.allowed.map_or(true, |s| s.runs))
                {
                    payload["reportSalt"] = json!(salt);
                    if session.reports.key.is_none() {
                        session.reports.key = Some(Arc::new(browser::report_key(
                            &secret,
                            &data.device_id,
                            salt,
                        )?));
                    }
                    if let Err(error) = session.reports.attach(db, &data, &mut payload) {
                        issue = Some(error);
                        complete = false;
                    }
                }
            }
        }
        let mut response: Value = post(&key, "sync", payload.clone()).await?;
        let order = response
            .as_object_mut()
            .and_then(|map| map.remove("order"))
            .map(serde_json::from_value::<controls::Order>)
            .transpose()
            .map_err(|_| INVALID_BODY)?;
        let incoming: Incoming = serde_json::from_value(response).map_err(|_| INVALID_BODY)?;
        let mut stirred = order.is_some() || !incoming.requests.is_empty();
        let mut l = self.inner.lock().await;
        if generation != l.generation {
            return Ok(None);
        }
        let end = Utc::now().timestamp_millis();
        let live = previous.filter(|(_, sent)| (0..=45_000).contains(&(end - sent)));
        let versions = |data: &connected::State| -> Vec<_> {
            let versions = data.drafts.iter().map(|d| (d.id.clone(), d.revision));
            versions.collect()
        };
        let before = versions(&data);
        data.receive(db, incoming, live.as_ref().map(|(s, _)| s.as_str()), end)?;
        stirred |= versions(&data) != before;
        controls::prune(db, &mut data);
        data.save(db)?;
        if let Some(c) = &mut l.controls {
            c.revoke_changed(db, &data);
        }
        if let (Some(c), Some(order), Some(runtime)) = (&mut l.controls, order, &self.runtime) {
            c.apply(runtime, &data, &payload, order, end);
        }
        if data.account_access.is_none() {
            if let Some(old) = l.data.as_ref().and_then(|d| d.account_access.as_ref()) {
                forget_full(&data.device_id, old);
            }
            l.roster = None;
            l.roster_load = None;
        }
        l.data = Some(data);
        if stirred {
            l.stirred = Some(std::time::Instant::now());
        }
        l.challenge = Some((nonce, now));
        l.accepted = complete.then(|| Accepted {
            basis,
            at: std::time::Instant::now(),
            clock: end,
            random: pace::random(),
        });
        // A refused outline is a local warning. The sync itself succeeded,
        // so unrelated checks must retain their fresh challenge.
        Ok(issue.or_else(|| clock::warning(clock::ahead())))
    }
    async fn sync_appearance(
        &self,
        db: &SqliteDb,
        generation: u64,
        key: &str,
        data: &mut connected::State,
        remote: Option<Appearance>,
    ) -> Result<()> {
        let revision = data.appearance.as_ref().map_or(0, |v| v.revision);
        let local = Appearance::from_local(db, revision)?;
        if let Some(remote) = remote {
            if remote.revision < revision {
                return Err("The account revision moved backwards. Turn appearance sync off and back on to reset it.".into());
            }
            if remote.revision != revision {
                let session = self.inner.lock().await;
                if session.generation == generation {
                    remote.apply(db)?;
                    data.appearance = Some(remote);
                }
                return Ok(());
            }
            if data.appearance.as_ref() == Some(&local) {
                return Ok(());
            }
        }
        let saved: Appearance = post(
            key,
            "appearance",
            json!({"v":1,"theme":local.theme,"collapsed":local.collapsed,"revision":revision}),
        )
        .await?;
        if saved.revision != revision.saturating_add(1)
            || saved.theme != local.theme
            || saved.collapsed != local.collapsed
        {
            return Err(INVALID_BODY.into());
        }
        data.appearance = Some(saved);
        Ok(())
    }

    pub async fn run(self: Arc<Self>, db: Arc<SqliteDb>) {
        if origin().is_none() {
            return;
        }
        let mut retry = Duration::from_secs(3);
        loop {
            self.finish_leaving(&db).await;
            let resume = {
                let mut s = self.inner.lock().await;
                s.should_resume(&db).then_some(s.generation)
            };
            if let Some(generation) = resume {
                if let Err(error) = self.act(&db, Action::AutoResume(generation)).await {
                    {
                        let mut s = self.inner.lock().await;
                        if s.generation == generation {
                            s.issue = Some(error);
                        }
                    }
                    tokio::time::sleep(retry).await;
                    retry = (retry * 2).min(Duration::from_secs(60));
                    continue;
                }
            }
            retry = Duration::from_secs(3);
            let started = std::time::Instant::now();
            let clock = Utc::now().timestamp_millis();
            if self.inner.lock().await.due(&db, started, clock) {
                self.tick(&db).await;
            }
            let delay = self.inner.lock().await.poll_delay();
            tokio::select! {
                () = tokio::time::sleep(delay) => (),
                () = self.nudge.notified() => {
                    tokio::time::sleep(HINT_GAP.saturating_sub(started.elapsed())).await;
                }
            }
        }
    }
    /// The live socket is open. It has not announced an idle period yet.
    async fn live_opened(&self, root: &paired::Access) -> Result<()> {
        let mut session = self.inner.lock().await;
        root.check(&session)?;
        session.live = Some(root.grant.clone());
        session.idle = None;
        // The relay answers again, so do not wait for the next slow retry.
        if std::mem::take(&mut session.failures) > 0 {
            self.nudge.notify_one();
        }
        Ok(())
    }
    /// The relay sent `sync` or `idle:<seconds>` on the open socket.
    async fn live_hint(&self, hint: pace::Hint) {
        let mut session = self.inner.lock().await;
        match hint {
            pace::Hint::Sync => session.changed = true,
            pace::Hint::Idle(period) => {
                // A hint may have been lost while the socket was closed.
                session.changed |= session.idle.replace(period).is_none();
            }
            pace::Hint::Wake => return,
        }
        drop(session);
        self.nudge.notify_one();
    }
    /// Return to the pace without a socket at once. Tells whether it was open.
    async fn live_closed(&self) -> bool {
        let mut session = self.inner.lock().await;
        session.idle = None;
        let was_open = session.live.take().is_some();
        drop(session);
        if was_open {
            self.nudge.notify_one();
        }
        was_open
    }
}

#[cfg(test)]
mod tests {
    pub(super) mod relay;
    use super::*;
    use orchevia_core::db::{NewNodeResult, RunStatus};

    #[tokio::test]
    async fn legacy_pairing_reconnects_but_explicit_pause_and_revocation_win() {
        let db = SqliteDb::open_in_memory().unwrap();
        let connector = Connector::default();
        let state = connected::State {
            device_id: "old-pair".into(),
            ..Default::default()
        };
        state.save(&db).unwrap();
        let mut s = connector.inner.lock().await;
        assert!(s.should_resume(&db));
        assert_eq!(s.read(&db).unwrap().sync_scope(), None);
        let generation = s.generation;
        drop(s);
        assert!(connector
            .act(
                &db,
                Action::Configure {
                    automatic: Automatic {
                        scope: Scope::ALL,
                        only: None
                    },
                    expected_device: Some("wrong".into())
                }
            )
            .await
            .is_err());
        connector.act(&db, Action::Pause).await.unwrap();
        assert!(
            !connector
                .act(&db, Action::AutoResume(generation))
                .await
                .unwrap()
                .connected
        );
        assert!(!Session::default().should_resume(&db));
        state.save(&db).unwrap();
        let mut revoked = Session {
            issue: Some(REVOKED.into()),
            ..Default::default()
        };
        assert!(!revoked.should_resume(&db));
        connected::State::default().save(&db).unwrap();
        assert!(!Session::default().should_resume(&db));
    }

    #[tokio::test]
    async fn transient_resume_errors_retry_without_reapplying_stale_preferences() {
        let db = SqliteDb::open_in_memory().unwrap();
        let connector = Connector::default();
        let mut local = connector.inner.lock().await;
        let data = connected::State {
            device_id: "pc".into(),
            automatic: Some(Automatic {
                scope: Scope::ALL,
                only: None,
            }),
            appearance: Some(Appearance {
                revision: 4,
                theme: "dark".into(),
                collapsed: false,
            }),
            ..Default::default()
        };
        local.update(&db, data).unwrap();
        local.issue = Some("Offline".into());
        assert!(local.should_resume(&db));
        local.issue = Some(REVOKED.into());
        assert!(!local.should_resume(&db));
        local.issue = None;
        local.active = Some(Arc::new("local".into()));
        assert!(!local.should_resume(&db));
        drop(local);
        db.set_setting("ui.theme", "light").unwrap();
        assert!(connector
            .view(&db, None)
            .await
            .unwrap()
            .workspace
            .appearance
            .is_none());
        let mut local = connector.inner.lock().await;
        local.stop();
        local.data.as_mut().unwrap().paused = true;
        assert!(!local.should_resume(&db));
    }

    #[test]
    fn a_closed_credential_prompt_differs_from_a_store_that_is_not_ready() {
        // The debug forms of dbus-secret-service 4 and security-framework 3.
        for cause in [
            "Prompt",
            "Locked",
            "Error { code: -128, message: \"User canceled the operation.\" }",
            "Error { code: -25293 }",
        ] {
            assert!(declined_cause(cause), "{cause}");
        }
        for cause in [
            "Unavailable",
            "NoResult",
            "Dbus(D-Bus error: The name org.freedesktop.secrets was not provided by any .service files (org.freedesktop.DBus.Error.ServiceUnknown))",
            "Error { code: -25291, message: \"No keychain is available.\" }",
            "Error { code: -25308, message: \"User interaction is not allowed.\" }",
            "Error { code: -1280 }",
        ] {
            assert!(!declined_cause(cause), "{cause}");
        }
        assert!(!declined(&keyring::Error::NoEntry));
        assert!(!declined(&keyring::Error::PlatformFailure(
            "Prompt service failed".into()
        )));
    }

    #[tokio::test]
    async fn a_closed_credential_prompt_waits_for_the_user() {
        let db = SqliteDb::open_in_memory().unwrap();
        let connector = Connector::default();
        let secret = reports::generate().unwrap();
        let state = connected::State {
            device_id: "pc".into(),
            browser_id: Some(browser::verification(&secret, "pc").unwrap()),
            account_access: Some("grant".into()),
            ..Default::default()
        };
        state.save(&db).unwrap();
        let mut session = connector.inner.lock().await;
        assert!(session.should_resume(&db));
        let generation = session.generation;
        drop(session);

        // A store that is not ready yet is tried again without asking.
        connector.vault_failed(generation, "Not ready.").await;
        assert!(connector.inner.lock().await.should_resume(&db));
        connector.vault_failed(generation, DECLINED).await;
        assert!(!connector.inner.lock().await.should_resume(&db));
        connector
            .act(&db, Action::AutoResume(generation))
            .await
            .unwrap();
        let view = connector.act(&db, Action::Status).await.unwrap();
        assert!(view.credentials_declined && !view.connected);
        assert_eq!(view.issue.as_deref(), Some(DECLINED));
        // Reconnect asks once more. No service is configured in this test.
        assert!(connector.act(&db, Action::Resume).await.is_err());
        assert!(connector.inner.lock().await.should_resume(&db));

        // The same holds for the browser and Full workspace keys of a
        // connected computer.
        let mut session = connector.inner.lock().await;
        session.active = Some(Arc::new("token".into()));
        let (tx, rx) = tokio::sync::oneshot::channel();
        session.browser_load = Some(rx);
        tx.send(Err(DECLINED.into())).unwrap();
        session.refresh_keys(&state);
        assert!(session.declined);
        assert!(session.browser_load.is_none() && session.roster_load.is_none());
        session.declined = false;
        let (tx, rx) = tokio::sync::oneshot::channel();
        session.roster_load = Some(rx);
        assert!(tx.send(Err(DECLINED.into())).is_ok());
        session.refresh_keys(&state);
        assert!(session.declined);
        assert!(session.browser_load.is_none() && session.roster_load.is_none());
        drop(session);
        connector
            .act(&db, Action::Sync { unlock: true })
            .await
            .unwrap();
        let mut session = connector.inner.lock().await;
        assert!(!session.declined);
        session.refresh_keys(&state);
        assert!(session.browser_load.is_some() && session.roster_load.is_some());
    }

    #[tokio::test]
    async fn restored_roster_must_match_the_active_grant_and_drops_on_stop() {
        let state = connected::State {
            device_id: "pc".into(),
            account_access: Some("new".into()),
            ..Default::default()
        };
        let mut session = Session {
            active: Some(Arc::new("token".into())),
            retry_keys: Some(std::time::Instant::now() + Duration::from_secs(30)),
            ..Default::default()
        };
        for grant in ["old", "new"] {
            let (tx, rx) = tokio::sync::oneshot::channel();
            session.roster_load = Some(rx);
            session.refresh_keys(&state);
            assert!(session.roster.is_none());
            assert!(tx.send(Ok(members::Roster::new(grant.into()))).is_ok());
            session.refresh_keys(&state);
            assert_eq!(session.roster.is_some(), grant == "new");
        }
        session.stop();
        assert!(session.roster.is_none() && session.roster_load.is_none());
        assert!(!session.account_browsers);
    }

    #[tokio::test]
    async fn idle_ticks_preserve_issues_and_a_delayed_browser_key_is_scoped_to_one_session() {
        let db = SqliteDb::open_in_memory().unwrap();
        let connector = Connector::default();
        connector.inner.lock().await.issue = Some(REVOKED.into());
        connector.tick(&db).await;
        assert_eq!(connector.inner.lock().await.issue.as_deref(), Some(REVOKED));
        let secret = Arc::new(reports::generate().unwrap());
        let mut state = connected::State {
            device_id: "pc".into(),
            account: "owner".into(),
            browser_id: Some(browser::verification(&secret, "pc").unwrap()),
            ..Default::default()
        };
        let (tx, rx) = tokio::sync::oneshot::channel();
        let mut session = Session {
            browser_load: Some(rx),
            active: Some(Arc::new("device".into())),
            ..Default::default()
        };
        session.finish_browser_load(&state);
        assert!(session.browser.is_none() && session.browser_load.is_some());
        tx.send(Ok(secret.clone())).unwrap();
        session.finish_browser_load(&state);
        assert_eq!(session.browser, Some(secret.clone()));
        let (tx, rx) = tokio::sync::oneshot::channel();
        session.browser_load = Some(rx);
        let before = state.clone();
        state.applied = 9;
        state.last_sync = Some(100);
        session.data = Some(state);
        session
            .trust_browser(&db, before, true, "new".into(), Arc::new("new key".into()))
            .unwrap();
        assert!(tx.send(Ok(secret)).is_err());
        let saved = connected::State::load(&db).unwrap();
        assert_eq!(saved.applied, 9);
        assert_eq!(saved.last_sync, Some(100));
        assert_eq!(saved.browser_id.as_deref(), Some("new"));
    }

    #[test]
    fn sign_in_action_accepts_the_settings_payload() {
        let action: Action = serde_json::from_str(r#"{"type":"openSignIn"}"#).unwrap();
        assert!(matches!(action, Action::OpenSignIn));
    }

    #[tokio::test]
    async fn including_a_workflow_replaces_its_individual_override() {
        let db = SqliteDb::open_in_memory().unwrap();
        let graph: connected::Graph = serde_json::from_str(include_str!(
            "../../crates/core/src/connected/decision.json"
        ))
        .unwrap();
        let w = graph.local_copy().unwrap();
        db.upsert_workflow(&w).unwrap();
        let mut state = connected::State {
            device_id: "computer".into(),
            automatic: Some(Automatic {
                scope: Scope {
                    runs: true,
                    ..Scope::NONE
                },
                only: None,
            }),
            ..Default::default()
        };
        let selection = Selection {
            workflow_id: w.id.clone(),
            fingerprint: connected::preview(&db, &w.id).unwrap().fingerprint,
            can_edit: true,
            can_watch: true,
            can_check: false,
            keep_both: false,
        };
        state.share_version(&db, selection, 1, true).unwrap();
        assert!(state.followed.contains_key(&w.id));
        state.save(&db).unwrap();
        let mut data = Connector::default()
            .act(&db, Action::Follow { workflow_id: w.id })
            .await
            .unwrap()
            .workspace;
        let payload = data.outgoing(&db, 2, "heartbeat").unwrap();
        assert!(data.followed.is_empty());
        assert_eq!(payload["shares"][0]["canEdit"], false);
        assert_eq!(payload["shares"][0]["canWatch"], true);
        assert!(data.pending().is_none());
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
            "https://app.example.test/",
            "https://app.example.test?token",
        ] {
            assert!(!allowed_origin(value, false));
        }
        assert!(allowed_origin("http://127.0.0.1:8787", true));
    }
    // Opt in only with an isolated Secret Service, disposable home and local Worker.
    #[cfg(target_os = "linux")]
    #[tokio::test]
    #[ignore = "requires a disposable Linux keyring and the loopback Worker"]
    async fn isolated_vault_and_workflow() {
        use orchevia_core::{engine::Engine, Workflow};
        const URL: &str = "http://127.0.0.1:8787";
        assert_eq!(origin(), Some(URL));
        assert_eq!(
            std::env::var("ORCHEVIA_TEST_VAULT").as_deref(),
            Ok("isolated")
        );
        let folder = std::env::temp_dir().join(Uuid::new_v4().to_string());
        std::fs::create_dir(&folder).unwrap();
        let path = folder.join("test.db");
        let db = SqliteDb::open(&path).unwrap();
        let local = Connector::default();
        let client = reqwest::Client::builder()
            .redirect(reqwest::redirect::Policy::none())
            .build()
            .unwrap();
        let session: Value = read_json(
            client
                .get(format!("{URL}/api/session"))
                .send()
                .await
                .unwrap(),
        )
        .await
        .unwrap();
        assert_eq!(session["user"]["email"], "tester@localhost.invalid");
        let browser = |route: &str, body: Option<Value>| {
            let url = format!("{URL}/api/{route}");
            match body {
                Some(b) => client
                    .post(url)
                    .header("content-type", "application/json")
                    .body(b.to_string()),
                None => client.get(url),
            }
            .header("origin", URL)
            .header(
                "X-Orchevia-Account",
                session["accountKey"].as_str().unwrap(),
            )
        };
        let offer = local
            .act(
                &db,
                Action::Start {
                    name: "Private Linux fixture".into(),
                },
            )
            .await
            .unwrap();
        browser(
            "pair",
            Some(json!({"code":offer.code.unwrap(),"browserKey":browser::offer().unwrap().1})),
        )
        .send()
        .await
        .unwrap()
        .error_for_status()
        .unwrap();
        local.tick(&db).await;
        let claim = local.view(&db, None).await.unwrap().claim.unwrap();
        assert_eq!(claim, "tester@localhost.invalid");
        let browser_id = local.view(&db, None).await.unwrap().verification.unwrap();
        let linked = local
            .act(
                &db,
                Action::Confirm {
                    browser_id,
                    starts: vec![],
                    reports: false,
                    account: claim,
                    automatic: None,
                },
            )
            .await
            .unwrap();
        assert!(linked.connected);
        let device = linked.workspace.device_id;
        assert!(load(device.clone()).await.is_ok());
        let workflow=Workflow::from_json(&json!({
            "schemaVersion":6,"id":"vault-check","name":"Private approval sample",
            "nodes":[{"id":"start","type":"start"},
            {"id":"test","type":"command","label":"Try twice","config":{
               "workingDir":folder,"executable":"/bin/sh","args":["-c","if [ ! -e once ]; then touch once; exit 1; fi; echo local-only-output"],
               "retry":{"maxAttempts":2,"delayMs":0}}},
            {"id":"approve","type":"approval","label":"Review","config":{"message":"Continue?"}},
            {"id":"end","type":"end"}],
            "edges":[{"id":"a","source":"start","target":"test"},{"id":"b","source":"test","target":"approve"},{"id":"c","source":"approve","target":"end"}]
        }).to_string()).unwrap();
        db.upsert_workflow(&workflow).unwrap();
        let select = |db: &SqliteDb, can_edit: bool| Action::Share {
            follow: false,
            selection: Selection {
                workflow_id: workflow.id.clone(),
                fingerprint: connected::preview(db, &workflow.id).unwrap().fingerprint,
                can_edit,
                can_watch: true,
                can_check: false,
                keep_both: false,
            },
        };
        local.act(&db, select(&db, true)).await.unwrap();
        local.tick(&db).await;
        let db = Arc::new(db);
        let engine = Engine::new(db.clone(), Default::default());
        engine
            .start_run(&workflow, "retry", &Default::default())
            .unwrap();
        engine.execute(workflow.clone(), "retry".into()).await;
        assert_eq!(
            db.get_run("retry").unwrap().unwrap().status,
            RunStatus::Paused
        );
        assert!(db
            .list_node_results("retry")
            .unwrap()
            .iter()
            .any(|r| r.status == "retrying"));
        local.tick(&db).await;
        let state: Value = read_json(browser("workspace", None).send().await.unwrap())
            .await
            .unwrap();
        assert_eq!(state["runs"][0]["status"], "paused");
        assert!(!state.to_string().contains("local-only-output"));
        assert!(state["runs"][0]["steps"]
            .as_array()
            .unwrap()
            .iter()
            .any(|s| s["status"] == "retrying"));
        let remote_id = state["runs"][0]["id"].clone();
        drop(engine);
        drop(local);
        drop(db);
        let db = Arc::new(SqliteDb::open(&path).unwrap());
        let local = Arc::new(Connector::default());
        assert!(!local.view(&db, None).await.unwrap().connected);
        let last_sync = local.view(&db, None).await.unwrap().workspace.last_sync;
        let task = tokio::spawn(local.clone().run(db.clone()));
        for _ in 0..100 {
            if local.view(&db, None).await.unwrap().workspace.last_sync > last_sync {
                break;
            }
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
        let resumed = local.view(&db, None).await.unwrap();
        assert!(resumed.connected && resumed.workspace.last_sync > last_sync);
        task.abort();
        let _ = task.await;
        let saved = db.get_workflow(&workflow.id).unwrap().unwrap().definition;
        assert_eq!(saved, workflow);
        let engine = Engine::new(db.clone(), Default::default());
        engine
            .approve_run("retry", true, None, saved)
            .await
            .unwrap();
        local.tick(&db).await;
        let state: Value = read_json(browser("workspace", None).send().await.unwrap())
            .await
            .unwrap();
        assert_eq!(state["runs"][0]["id"], remote_id);
        assert_eq!(state["runs"][0]["status"], "succeeded");
        assert!(state["runs"][0].get("reportId").is_none());
        let reporting = |enabled| Action::Reports {
            device: device.clone(),
            enabled,
        };
        let salt = local
            .act(&db, reporting(true))
            .await
            .unwrap()
            .workspace
            .report_salt
            .unwrap();
        local.tick(&db).await;
        let report_key = local.inner.lock().await.reports.key.clone().unwrap();
        let revealed: Value = read_json(browser("workspace", None).send().await.unwrap())
            .await
            .unwrap();
        assert!(revealed["runs"][0].get("encryptedReport").is_none());
        let query =
            json!({"device":device,"run":remote_id,"reportId":revealed["runs"][0]["reportId"]});
        let ciphertext: String =
            read_json(browser("report", Some(query.clone())).send().await.unwrap())
                .await
                .unwrap();
        assert!(ciphertext.len() > 38);
        assert!(!ciphertext.contains("local-only-output"));
        assert!(!revealed.to_string().contains(report_key.as_str()));
        assert!(!revealed.to_string().contains("local-only-output"));
        assert_eq!(
            local
                .act(&db, reporting(true))
                .await
                .unwrap()
                .workspace
                .report_salt,
            Some(salt)
        );
        local.act(&db, Action::Pause).await.unwrap();
        assert!(local.act(&db, reporting(true)).await.is_err());
        let off = local.act(&db, reporting(false)).await.unwrap();
        assert!(!off.workspace.reports && off.workspace.paused);
        local.act(&db, Action::Resume).await.unwrap();
        local.tick(&db).await;
        let hidden: Value = read_json(browser("workspace", None).send().await.unwrap())
            .await
            .unwrap();
        assert!(hidden["runs"][0].get("reportId").is_none());
        assert_eq!(
            browser("report", Some(query))
                .send()
                .await
                .unwrap()
                .status(),
            404
        );
        local.act(&db, select(&db, false)).await.unwrap();
        local.tick(&db).await;
        engine
            .start_run(&workflow, "cancel", &Default::default())
            .unwrap();
        engine.execute(workflow.clone(), "cancel".into()).await;
        assert!(engine.cancel_run("cancel").unwrap());
        local.tick(&db).await;
        let state: Value = read_json(browser("workspace", None).send().await.unwrap())
            .await
            .unwrap();
        assert_eq!(state["runs"][0]["status"], "cancelled");
        assert!(!state["runs"][0].to_string().contains("Try twice"));
        browser("disconnect", Some(json!({"deviceId":device})))
            .send()
            .await
            .unwrap()
            .error_for_status()
            .unwrap();
        local.tick(&db).await;
        assert!(!local.view(&db, None).await.unwrap().connected);
        local.act(&db, Action::Disconnect).await.unwrap();
        for _ in 0..30 {
            if load(device.clone()).await.is_err() {
                break;
            }
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
        assert!(load(device).await.is_err());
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
        browser(
            "pair",
            Some(json!({"code":invite.code.unwrap(),"browserKey":browser::offer().unwrap().1})),
        )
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
        local
            .act(
                &db,
                Action::Share {
                    selection,
                    follow: false,
                },
            )
            .await
            .unwrap();
        let sync = local.act(&db, Action::Sync { unlock: true }).await.unwrap();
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
        let offset = &active["steps"][0]["offsetMs"];
        assert!(offset.is_u64());
        assert_eq!(
            done["steps"],
            json!([{"label":"Step 2","status":"succeeded","durationMs":123,"offsetMs":offset}])
        );
        assert!(!done.to_string().contains("private"));

        // An individual progress follow must not hide the existing
        // one-version grant or strand it when web restrictions change.
        let other = graph.local_copy().unwrap();
        db.upsert_workflow(&other).unwrap();
        local
            .act(
                &db,
                Action::Share {
                    selection: Selection {
                        workflow_id: other.id.clone(),
                        fingerprint: connected::preview(&db, &other.id).unwrap().fingerprint,
                        can_edit: false,
                        can_watch: true,
                        can_check: false,
                        keep_both: false,
                    },
                    follow: true,
                },
            )
            .await
            .unwrap();
        local.tick(&db).await;
        let mixed: Value = read_json(browser("workspace", None).send().await.unwrap())
            .await
            .unwrap();
        let device = &mixed["device"];
        assert_eq!(device["scope"]["workflows"], true);
        assert_eq!(device["shares"].as_array().unwrap().len(), 2);
        // The browser preserves the scope's field order when sending
        // the previous value for the service's conditional update.
        #[derive(serde::Serialize)]
        #[serde(rename_all = "camelCase")]
        struct Permissions<'a> {
            device_id: &'a Value,
            previous: Scope,
            allowed: Scope,
        }
        let original: Scope = serde_json::from_value(device["allowed"].clone()).unwrap();
        let restricted = Scope {
            workflows: false,
            ..original
        };
        let permissions = |previous, allowed| {
            let update = Permissions {
                device_id: &device["id"],
                previous,
                allowed,
            };
            browser("permissions", Some(Value::Null)).body(serde_json::to_vec(&update).unwrap())
        };
        permissions(original, restricted)
            .send()
            .await
            .unwrap()
            .error_for_status()
            .unwrap();
        local.tick(&db).await;
        local
            .act(
                &db,
                Action::Unshare {
                    workflow_id: other.id,
                },
            )
            .await
            .unwrap();
        let paused = local.act(&db, Action::Sync { unlock: true }).await.unwrap();
        assert!(!paused.workspace.allowed.unwrap().workflows);
        permissions(restricted, original)
            .send()
            .await
            .unwrap()
            .error_for_status()
            .unwrap();
        let resumed = local.act(&db, Action::Sync { unlock: true }).await.unwrap();
        assert!(resumed.workspace.allowed.unwrap().workflows);
        let after: Value = read_json(browser("workspace", None).send().await.unwrap())
            .await
            .unwrap();
        assert_eq!(after["device"]["shares"][0]["canEdit"], true);
        assert_eq!(after["device"]["shares"][0]["id"], *id);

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
        // Simulate an unlocked vault without using the system key store.
        {
            let mut session = local.inner.lock().await;
            let mut state = session.read(&db).unwrap();
            state.paused = false;
            session.update(&db, state).unwrap();
            session.active = Some(key.clone());
        }
        let view = local.act(&db, Action::Sync { unlock: true }).await.unwrap();
        assert!(view.workspace.links[0].conflict);
        let draft = view
            .workspace
            .drafts
            .into_iter()
            .find(|d| d.id == *id)
            .unwrap();
        assert_eq!(draft.revision, 2);
        let imported = local
            .act(
                &db,
                Action::Import {
                    draft: draft.clone(),
                },
            )
            .await
            .unwrap();
        assert_ne!(imported.imported.unwrap(), w.id);
        let reject = |draft| Action::RejectVersion {
            draft,
            fingerprint: view.workspace.links[0].fingerprint.clone(),
        };
        let rejected = local.act(&db, reject(draft.clone())).await.unwrap();
        assert_eq!(rejected.workspace.links[0].grant.revision, 3);
        assert!(!rejected.workspace.links[0].conflict);
        assert_eq!(db.get_workflow(&w.id).unwrap().unwrap().definition, w);
        let later = local.act(&db, Action::Sync { unlock: true }).await.unwrap();
        assert_eq!(
            later
                .workspace
                .drafts
                .iter()
                .find(|d| &d.id == id)
                .unwrap()
                .graph,
            sync.workspace.links[0].graph
        );
        for rev in [3, 4] {
            let mut changed = json!(graph);
            changed["name"] = json!(format!("Web version {}", rev + 1));
            browser(
                "drafts",
                Some(json!({"id":id,"baseRevision":rev,"graph":changed,"deleted":false})),
            )
            .send()
            .await
            .unwrap()
            .error_for_status()
            .unwrap();
            if rev == 3 {
                local.tick(&db).await;
            }
        }
        let stale = local
            .view(&db, None)
            .await
            .unwrap()
            .workspace
            .drafts
            .into_iter()
            .find(|d| &d.id == id)
            .unwrap();
        assert_eq!(stale.revision, 4);
        assert!(local.act(&db, reject(stale)).await.is_err());
        local.tick(&db).await;
        let newest = local
            .view(&db, None)
            .await
            .unwrap()
            .workspace
            .drafts
            .into_iter()
            .find(|d| &d.id == id)
            .unwrap();
        assert_eq!(newest.revision, 5);
        local
            .act(
                &db,
                Action::ApplyVersion {
                    draft: newest.clone(),
                    fingerprint: view.workspace.links[0].fingerprint.clone(),
                    latest: 5,
                    restore: false,
                },
            )
            .await
            .unwrap();
        assert_eq!(
            db.get_workflow(&w.id).unwrap().unwrap().name,
            "Web version 5"
        );
        assert!(local
            .act(
                &db,
                Action::DeleteDraft {
                    draft: newest.clone()
                }
            )
            .await
            .is_err());
        local
            .act(
                &db,
                Action::Unshare {
                    workflow_id: w.id.clone(),
                },
            )
            .await
            .unwrap();
        local
            .act(&db, Action::DeleteDraft { draft: newest })
            .await
            .unwrap();
        local.tick(&db).await;
        assert!(!local
            .view(&db, None)
            .await
            .unwrap()
            .workspace
            .drafts
            .iter()
            .any(|d| &d.id == id));
        assert_eq!(
            db.get_workflow(&w.id).unwrap().unwrap().name,
            "Web version 5"
        );
        let _: Value = post(&key, "disconnect", json!({"v":1})).await.unwrap();
        local.tick(&db).await;
        assert!(!local.view(&db, None).await.unwrap().connected);
    }
    #[tokio::test]
    #[ignore = "requires the local Worker on 127.0.0.1:8787, synthetic account only"]
    async fn automatic_workspace_round_trip() {
        use orchevia_core::{db::SqliteDb, engine::CancellationRegistry, Workflow};
        use ring::hmac;
        const URL: &str = "http://127.0.0.1:8787";
        assert_eq!(origin(), Some(URL));
        let client = reqwest::Client::builder()
            .redirect(reqwest::redirect::Policy::none())
            .build()
            .unwrap();
        let session: Value = read_json(
            client
                .get(format!("{URL}/api/session"))
                .send()
                .await
                .unwrap(),
        )
        .await
        .unwrap();
        assert_eq!(session["user"]["email"], "tester@localhost.invalid");
        let browser = |route: &str, body: Option<Value>| {
            let url = format!("{URL}/api/{route}");
            match body {
                Some(v) => client
                    .post(url)
                    .header("content-type", "application/json")
                    .body(v.to_string()),
                None => client.get(url),
            }
            .header("origin", URL)
            .header(
                "X-Orchevia-Account",
                session["accountKey"].as_str().unwrap(),
            )
        };
        let db = Arc::new(SqliteDb::open_in_memory().unwrap());
        let starter = crate::commands::EngineStarter {
            db: db.clone(),
            cancel: CancellationRegistry::default(),
        };
        let local = Connector::with_runtime(starter, Arc::default());
        let workflow=Workflow::from_json(&json!({"schemaVersion":6,"id":"daily","name":"Morning",
          "nodes":[{"id":"a","type":"start"},{"id":"b","type":"approval","label":"Confirm draft","config":{"message":"private details"}},{"id":"c","type":"end"}],
          "edges":[{"id":"ab","source":"a","target":"b"},{"id":"bc","source":"b","target":"c"}]}).to_string()).unwrap();
        db.upsert_workflow(&workflow).unwrap();
        db.upsert_schedule(&serde_json::from_value(json!({"id":"daily-job","workflowId":"daily","name":"Morning prep","enabled":true,"kind":{"kind":"daily","hour":8,"minute":0}})).unwrap()).unwrap();
        let mut keys = Vec::new();
        let other = Connector::default();
        let second = SqliteDb::open_in_memory().unwrap();
        db.set_setting("ui.theme", "dark").unwrap();
        for (pc, storage) in [(&local, db.as_ref()), (&other, &second)] {
            let invite = pc
                .act(
                    storage,
                    Action::Start {
                        name: "Test PC".into(),
                    },
                )
                .await
                .unwrap();
            let (client_secret, client_point) = browser::offer().unwrap();
            let response: Value = read_json(
                browser(
                    "pair",
                    Some(json!({"code":invite.code.unwrap(),"browserKey":client_point})),
                )
                .send()
                .await
                .unwrap()
                .error_for_status()
                .unwrap(),
            )
            .await
            .unwrap();
            let client_pair = browser::pair(
                client_secret,
                response["desktopKey"].as_str().unwrap(),
                response["id"].as_str().unwrap(),
            )
            .unwrap();
            pc.tick(storage).await;
            let offer = pc.inner.lock().await.pending.take().unwrap();
            let paired = offer.browser.unwrap();
            assert_eq!(client_pair.id, paired.id);
            let account = offer.claim.unwrap();
            let _: Value = post(&offer.key, "confirm", json!({"v":1,"account":account}))
                .await
                .unwrap();
            let mut state = connected::State {
                device_id: offer.offer.id,
                browser_id: Some(paired.id),
                account,
                ..Default::default()
            };
            state
                .configure(
                    storage,
                    Automatic {
                        scope: Scope::ALL,
                        only: None,
                    },
                    Utc::now().timestamp_millis(),
                )
                .unwrap();
            keys.push(offer.key.clone());
            let mut l = pc.inner.lock().await;
            l.update(storage, state).unwrap();
            l.active = Some(offer.key);
            l.browser = Some(Arc::new(paired.secret));
            drop(l);
            pc.tick(storage).await;
            let status = pc.view(storage, None).await.unwrap();
            assert!(status.issue.is_none(), "{:?}", status.issue);
            assert!(status.controls_available);
        }
        assert_eq!(
            second.get_setting("ui.theme").unwrap().as_deref(),
            Some("dark")
        );
        let status = local.view(&db, None).await.unwrap();
        let grant = &status.workspace.links[0].grant;
        let device = &status.workspace.device_id;
        assert!(other
            .view(&second, None)
            .await
            .unwrap()
            .workspace
            .drafts
            .iter()
            .any(|d| d.id == grant.id));
        local
            .act(
                &db,
                Action::Arm {
                    grants: vec![format!("{}.{}", grant.id, grant.revision)],
                },
            )
            .await
            .unwrap();
        let secret = local.inner.lock().await.browser.clone().unwrap();
        let key = browser::derive(&secret, device, "manage").unwrap();
        local.tick(&db).await;
        let state: Value = read_json(browser("workspace", None).send().await.unwrap())
            .await
            .unwrap();
        assert!(
            !state.to_string().contains("private details")
                && !state.to_string().contains(secret.as_str())
        );
        let computer = state["computers"]
            .as_array()
            .unwrap()
            .iter()
            .find(|c| c["device"]["id"] == *device)
            .unwrap();
        let schedule = &computer["device"]["schedules"][0];
        let target = schedule["id"].as_str().unwrap();
        let version = schedule["version"].as_str().unwrap();
        let challenge = computer["device"]["controls"]["challenge"]
            .as_str()
            .unwrap();
        let message = format!("orchevia-v1.{device}.{challenge}.pause.{target}.{version}");
        let signature = hmac::sign(&hmac::Key::new(hmac::HMAC_SHA256, &key), message.as_bytes())
            .as_ref()
            .iter()
            .map(|b| format!("{b:02x}"))
            .collect::<String>();
        let order = json!({"deviceId":device,"challenge":challenge,"action":"pause","target":target,"version":version,"signature":signature});
        browser("control", Some(order.clone()))
            .send()
            .await
            .unwrap()
            .error_for_status()
            .unwrap();
        local.tick(&db).await;
        assert!(!db.get_schedule("daily-job").unwrap().unwrap().enabled);
        local.tick(&db).await;
        assert_eq!(
            browser("control", Some(order))
                .send()
                .await
                .unwrap()
                .status(),
            409
        );
        let code = local
            .act(
                &db,
                Action::Backup {
                    workflow_ids: vec!["daily".into()],
                },
            )
            .await
            .unwrap()
            .recovery_key
            .unwrap();
        let id = code.split_once('.').unwrap().0.to_string();
        other.act(&second, Action::Restore { code }).await.unwrap();
        assert!(!second.list_schedules().unwrap()[0].enabled);
        assert_eq!(
            second.list_workflows().unwrap()[0].definition.nodes[1]
                .config
                .message
                .as_deref(),
            Some("private details")
        );
        browser("delete-setup", Some(json!({"id":id})))
            .send()
            .await
            .unwrap()
            .error_for_status()
            .unwrap();
        for key in keys {
            let _: Value = post(&key, "disconnect", json!({"v":1})).await.unwrap();
        }
    }
}
