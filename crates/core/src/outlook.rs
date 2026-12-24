//! Outlook and Microsoft 365 (v1.2.0): a mailbox that the person connects by
//! signing in at Microsoft. Orchevia reads new mails there and writes reply
//! drafts. It never sends, moves, deletes or marks anything.
//!
//! The person signs in on Microsoft's own page in their browser
//! (`outlook/sign_in.rs`), so Orchevia never sees a password. What Microsoft
//! gives back lives only in the credential store of this computer. The
//! database lists the name and the address of each mailbox.
//!
//! Rules of Microsoft that this follows, from learn.microsoft.com (December
//! 2026): a public client with PKCE and no secret, `http://localhost` with any
//! port, a refresh token that is replaced with each use, `429` with
//! `Retry-After`.

mod beside;
/// Open for the record of actions: `create_reply_draft`, `find_reply_draft`
/// and `open_draft`.
pub(crate) mod drafts;
mod heads;
mod mails;
pub(crate) mod sign_in;
mod watch;

pub(crate) use beside::{new_mails, sent_mails, SENT};
pub(crate) use drafts::{create_reply_draft, find_reply_draft, mail_to_answer, Answered, MAX_TEXT};
pub use drafts::{draft_of_run, Draft, DraftNow, DraftState, Found, ReplyDraft};
pub(crate) use heads::heads_since;
pub(crate) use mails::Reading;
pub use mails::{folders, Folder};
pub use sign_in::{begin, begin_with, cancel, finish};
pub(crate) use watch::{look, HOST};

use crate::db::SqliteDb;
use crate::keys::Vault;
use chrono::{DateTime, Utc};
use reqwest::Method;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, AtomicU16, Ordering};
use std::sync::{Arc, Mutex, PoisonError, RwLock};
use std::time::{Duration, Instant};

const ACCOUNTS: &str = "outlook.accounts";
const APP: &str = "outlook.app";
const MAX_ACCOUNTS: usize = 10;
/// What the person agrees to. `Mail.ReadWrite` is the least that lets a program
/// write a draft; there is none for drafts alone.
const SCOPES: &str = "openid profile offline_access https://graph.microsoft.com/User.Read https://graph.microsoft.com/Mail.ReadWrite";
/// The same with what a step in another app of Microsoft needs.
fn scopes(more: &[String]) -> String {
    let mut all = SCOPES.to_string();
    for one in more {
        all.push_str(" https://graph.microsoft.com/");
        all.push_str(one);
    }
    all
}
/// Ids that stay the same when a mail is moved to another folder.
const STEADY_IDS: &str = "IdType=\"ImmutableId\"";
const AS_TEXT: &str = "IdType=\"ImmutableId\", outlook.body-content-type=\"text\"";

/// One request.
const PATIENCE: Duration = Duration::from_secs(30);
/// How long one request waits in all when Microsoft asks for a pause.
const MAX_PAUSE: Duration = Duration::from_secs(if cfg!(test) { 2 } else { 30 });
/// The pause before a second look after an error of the server.
const BREATH: Duration = Duration::from_millis(if cfg!(test) { 20 } else { 1_500 });
/// An access that ends so soon is renewed first.
const SPARE: Duration = Duration::from_secs(120);
const MAX_JSON: usize = 16 * 1024 * 1024;

/// The person signs in again and everything goes on. Shown with the mailbox.
const SIGN_IN_AGAIN: &str =
    "Microsoft asks you to sign in again. Open Settings under Apps and choose “Sign in again”.";
const NOT_CONNECTED: &str = "This mailbox is not connected on this computer. Connect it in Settings under Apps, or choose another one.";
const NO_APP: &str = "This version of Orchevia cannot sign in to Microsoft yet.";

// -- What can go wrong ---------------------------------------------------------------

/// Why something at Microsoft did not work. Whoever writes needs to know
/// whether it happened all the same.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Problem {
    /// Microsoft said no, or never got the request: nothing happened.
    Refused(String),
    /// The person has to sign in again first. Nothing happened.
    SignedOut(String),
    /// The request went out and no clear answer came back. It may have
    /// happened, so nobody repeats it without a look.
    Unknown(String),
}

impl Problem {
    pub fn text(&self) -> &str {
        match self {
            Self::Refused(text) | Self::SignedOut(text) | Self::Unknown(text) => text,
        }
    }
}

impl std::fmt::Display for Problem {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(self.text())
    }
}

impl From<Problem> for String {
    fn from(problem: Problem) -> Self {
        problem.text().to_string()
    }
}

/// Something on this computer went wrong before a request.
fn here(error: impl ToString) -> Problem {
    Problem::Refused(error.to_string())
}

// -- The registration at Microsoft -------------------------------------------------------

/// The number that Microsoft gave this app, from the build. It is public: it
/// says who asks, and opens nothing by itself.
fn built_in() -> Option<&'static str> {
    option_env!("ORCHEVIA_MICROSOFT_CLIENT_ID")
        .map(str::trim)
        .filter(|id| is_number(id))
}

/// `00001111-aaaa-2222-bbbb-3333cccc4444`
fn is_number(id: &str) -> bool {
    id.len() == 36 && uuid::Uuid::try_parse(id).is_ok()
}

/// The registration that a company made itself (**Advanced**).
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct App {
    pub client_id: String,
    /// Only for a registration that takes the accounts of one company.
    pub tenant: String,
}

impl App {
    /// Mirrors `outlookAppProblem` in `src/lib/outlook.ts`.
    fn problem(&self) -> Option<&'static str> {
        if self.client_id.is_empty() {
            return (!self.tenant.is_empty()).then_some("Enter the application ID too.");
        }
        if !is_number(&self.client_id) {
            return Some("The application ID looks like 00001111-aaaa-2222-bbbb-3333cccc4444.");
        }
        let named = self.tenant.contains('.')
            && !self.tenant.starts_with('*')
            && crate::keys::clean_host(&self.tenant).is_ok_and(|host| host == self.tenant);
        (!self.tenant.is_empty() && !is_number(&self.tenant) && !named)
            .then_some("The directory ID looks like 00001111-aaaa-2222-bbbb-3333cccc4444, or like example.com.")
    }
}

/// Whether signing in is possible, for the interface.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Setup {
    pub can_sign_in: bool,
    pub built_in: bool,
    pub own: App,
}

pub fn setup(db: &SqliteDb) -> Result<Setup, String> {
    let own = own_app(db)?;
    Ok(Setup {
        can_sign_in: built_in().is_some() || !own.client_id.is_empty(),
        built_in: built_in().is_some(),
        own,
    })
}

fn own_app(db: &SqliteDb) -> Result<App, String> {
    let text = db.get_setting(APP).map_err(|e| e.to_string())?;
    let app: App = text
        .and_then(|text| serde_json::from_str(&text).ok())
        .unwrap_or_default();
    Ok(if app.problem().is_none() {
        app
    } else {
        App::default()
    })
}

/// Keep the registration of a company, or forget it when both are empty.
/// Mailboxes that are connected stay with the one that they signed in with.
pub fn save_app(db: &SqliteDb, app: App) -> Result<Setup, String> {
    let app = App {
        client_id: app.client_id.trim().to_ascii_lowercase(),
        tenant: app.tenant.trim().to_ascii_lowercase(),
    };
    if let Some(problem) = app.problem() {
        return Err(problem.into());
    }
    let text = serde_json::to_string(&app).map_err(|e| e.to_string())?;
    db.set_setting(APP, &text).map_err(|e| e.to_string())?;
    setup(db)
}

fn app(db: &SqliteDb) -> Result<App, String> {
    let own = own_app(db)?;
    if !own.client_id.is_empty() {
        return Ok(own);
    }
    built_in()
        .map(|id| App {
            client_id: id.to_string(),
            tenant: String::new(),
        })
        .ok_or_else(|| NO_APP.into())
}

/// Where Microsoft is. Only tests put something else here.
#[derive(Debug, Clone, PartialEq, Eq)]
struct Service {
    sign_in: String,
    mail: String,
}

fn service(client_id: &str) -> Service {
    #[cfg(test)]
    if let Some(service) = tests::service_of(client_id) {
        return service;
    }
    let _ = client_id;
    Service {
        sign_in: "https://login.microsoftonline.com".into(),
        mail: "https://graph.microsoft.com/v1.0".into(),
    }
}

// -- Connected mailboxes -----------------------------------------------------------------

/// A connected mailbox as it is kept. Nothing here opens it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Account {
    /// The same each time this person signs in, so steps and automations go on
    /// after a mailbox was disconnected and connected again.
    pub id: String,
    pub name: String,
    pub address: String,
    pub connected_at: DateTime<Utc>,
    /// Outlook.com, Hotmail and Live, not one of a company or a school.
    #[serde(default)]
    pub personal: bool,
    /// What the person has to do before it works again.
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub problem: String,
    /// What the person allowed besides mail, such as `Files.ReadWrite`.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub more: Vec<String>,
    #[serde(default)]
    app: App,
}

/// What the interface shows of a mailbox.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AccountInfo {
    pub id: String,
    pub name: String,
    pub address: String,
    pub connected_at: DateTime<Utc>,
    pub personal: bool,
    #[serde(skip_serializing_if = "String::is_empty")]
    pub problem: String,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub more: Vec<String>,
}

impl From<Account> for AccountInfo {
    fn from(account: Account) -> Self {
        Self {
            id: account.id,
            name: account.name,
            address: account.address,
            connected_at: account.connected_at,
            personal: account.personal,
            problem: account.problem,
            more: account.more,
        }
    }
}

fn parse(text: Option<&str>) -> Vec<Account> {
    text.and_then(|text| serde_json::from_str(text).ok())
        .unwrap_or_default()
}

fn accounts(db: &SqliteDb) -> Result<Vec<Account>, String> {
    let text = db.get_setting(ACCOUNTS).map_err(|e| e.to_string())?;
    Ok(parse(text.as_deref()))
}

pub fn list(db: &SqliteDb) -> Result<Vec<AccountInfo>, String> {
    Ok(accounts(db)?.into_iter().map(Into::into).collect())
}

fn change<R>(db: &SqliteDb, by: impl FnOnce(&mut Vec<Account>) -> R) -> Result<R, String> {
    db.change_setting(ACCOUNTS, |text| {
        let mut all = parse(text);
        let result = by(&mut all);
        (serde_json::to_string(&all).unwrap_or_default(), result)
    })
    .map_err(|e| e.to_string())
}

fn find(db: &SqliteDb, id: &str) -> Result<Account, Problem> {
    let id = id.trim();
    accounts(db)
        .map_err(here)?
        .into_iter()
        .find(|account| account.id == id)
        .ok_or_else(|| Problem::SignedOut(NOT_CONNECTED.into()))
}

/// How the person knows a mailbox: its address.
pub(crate) fn account_name(db: &SqliteDb, id: &str) -> Option<String> {
    find(db, id).ok().map(|account| account.address)
}

/// Which mailboxes there are, for an approval that goes on by itself: with
/// other ones it asks again.
pub(crate) fn rights(db: &SqliteDb) -> Value {
    let all = accounts(db).unwrap_or_default();
    all.iter()
        .map(|account| serde_json::json!([account.id, account.address]))
        .collect()
}

/// Note what the person has to do, or that all is well again.
fn note(db: &SqliteDb, id: &str, problem: &str) {
    let known = accounts(db).unwrap_or_default();
    if known
        .iter()
        .any(|one| one.id == id && one.problem != problem)
    {
        let _ = change(db, |all| {
            for account in all.iter_mut().filter(|account| account.id == id) {
                account.problem = problem.to_string();
            }
        });
    }
}

/// Look whether the mailbox can be read now.
pub async fn check(db: &SqliteDb, id: &str) -> Result<AccountInfo, String> {
    let mailbox = Mailbox::open(db, id)?;
    mailbox
        .get("/me/mailFolders/inbox?$select=id", STEADY_IDS)
        .await?;
    Ok(find(db, id)?.into())
}

/// Forget a mailbox. What opens it goes first: it must not stay behind unseen.
/// Microsoft keeps the permission until the person removes it there.
pub async fn disconnect(db: &SqliteDb, id: &str) -> Result<(), String> {
    let slot = slot(id);
    let mut held = slot.lock().await;
    let name = id.to_string();
    apart(move || vault()?.remove(&name)).await?;
    *held = None;
    change(db, |all| all.retain(|account| account.id != id))
}

// -- What opens a mailbox ------------------------------------------------------------------

static VAULT: RwLock<Option<Arc<dyn Vault>>> = RwLock::new(None);

/// The credential store. The app sets it at the start (`src-tauri/src/outlook.rs`).
pub fn set_vault(vault: Arc<dyn Vault>) {
    *VAULT.write().unwrap_or_else(PoisonError::into_inner) = Some(vault);
}

pub(crate) fn vault() -> Result<Arc<dyn Vault>, String> {
    #[cfg(test)]
    tests::use_memory();
    VAULT
        .read()
        .unwrap_or_else(PoisonError::into_inner)
        .clone()
        .ok_or_else(|| "The credential store of this computer is not available.".into())
}

/// The store can wait for the person to unlock it.
pub(crate) async fn apart<T: Send + 'static>(
    work: impl FnOnce() -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    match tokio::time::timeout(Duration::from_secs(60), tokio::task::spawn_blocking(work)).await {
        Ok(Ok(done)) => done,
        _ => Err(crate::keys::NO_ANSWER.into()),
    }
}

/// What Microsoft gave: `access` opens the mailbox for about an hour and stays
/// in memory. `renewal` gets the next one and is kept in the credential store.
#[derive(Clone)]
struct Pass {
    access: String,
    until: Instant,
    renewal: String,
    /// The store did not take the newest renewal yet.
    unsaved: bool,
}

type Slot = Arc<tokio::sync::Mutex<Option<Pass>>>;
static PASSES: Mutex<Option<HashMap<String, Slot>>> = Mutex::new(None);

/// The place of a mailbox. Whoever holds it renews; the others wait and then
/// use the same.
fn slot(id: &str) -> Slot {
    let mut passes = PASSES.lock().unwrap_or_else(PoisonError::into_inner);
    let passes = passes.get_or_insert_with(HashMap::new);
    Arc::clone(passes.entry(id.to_string()).or_default())
}

/// The pass of a mailbox, renewed when it ends or when `refused` is the one
/// that Microsoft just did not take.
async fn pass(db: &SqliteDb, account: &Account, refused: Option<&str>) -> Result<String, Problem> {
    let mut held = slot(&account.id).lock_owned().await;
    if let Some(pass) = held.as_ref() {
        if pass.until > Instant::now() + SPARE && refused != Some(pass.access.as_str()) {
            return Ok(pass.access.clone());
        }
    }
    let one = account.clone();
    // It goes on when nobody waits any more: the new renewal must be kept.
    let renewed = tokio::spawn(async move {
        let renewal = match held.as_ref() {
            Some(pass) => pass.renewal.clone(),
            None => {
                let id = one.id.clone();
                apart(move || vault()?.read(&id))
                    .await
                    .map_err(here)?
                    .ok_or_else(|| Problem::SignedOut(SIGN_IN_AGAIN.into()))?
            }
        };
        let scopes = scopes(&one.more);
        let form = [
            ("client_id", one.app.client_id.as_str()),
            ("grant_type", "refresh_token"),
            ("refresh_token", renewal.as_str()),
            ("scope", &scopes),
        ];
        let granted = ask_for_pass(&one.app, &form).await?;
        let changed = granted.renewal.as_ref().is_some_and(|new| *new != renewal);
        let unsaved = changed || held.as_ref().is_some_and(|pass| pass.unsaved);
        let mut new = Pass {
            access: granted.access,
            until: granted.until,
            renewal: granted.renewal.unwrap_or(renewal),
            unsaved,
        };
        if new.unsaved {
            // The one before still works at Microsoft, so a store that is
            // locked right now stops nothing. The next renewal tries again.
            new.unsaved = keep(&one.id, &new.renewal).await.is_err();
        }
        let access = new.access.clone();
        *held = Some(new);
        Ok(access)
    });
    let renewed = renewed
        .await
        .unwrap_or_else(|_| Err(Problem::Refused("The sign-in could not be renewed.".into())));
    match &renewed {
        Ok(_) => note(db, &account.id, ""),
        Err(Problem::SignedOut(text)) => note(db, &account.id, text),
        Err(_) => {}
    }
    renewed
}

/// What opens the files, the calendar and the tasks of a connected account.
pub(crate) struct WayIn {
    pub base: String,
    pub pass: String,
}

/// The way in for an app of Microsoft. `refused` is the pass that Microsoft
/// just did not take.
pub(crate) async fn way_in(
    db: &SqliteDb,
    id: &str,
    refused: Option<&str>,
) -> Result<WayIn, Problem> {
    let account = find(db, id)?;
    Ok(WayIn {
        base: service(&account.app.client_id).mail,
        pass: pass(db, &account, refused).await?,
    })
}

async fn keep(id: &str, renewal: &str) -> Result<(), String> {
    let (id, renewal) = (id.to_string(), renewal.to_string());
    apart(move || vault()?.write(&id, &renewal)).await
}

struct Granted {
    access: String,
    until: Instant,
    renewal: Option<String>,
    id_token: Option<String>,
    scope: Option<String>,
}

/// Ask Microsoft for a pass. Nothing in a mailbox happens here, so no answer is
/// not a doubt.
async fn ask_for_pass(app: &App, form: &[(&str, &str)]) -> Result<Granted, Problem> {
    let tenant = if app.tenant.is_empty() {
        "common"
    } else {
        &app.tenant
    };
    let address = format!(
        "{}/{tenant}/oauth2/v2.0/token",
        service(&app.client_id).sign_in
    );
    let secrets: Vec<String> = form
        .iter()
        .filter(|(name, _)| matches!(*name, "refresh_token" | "code" | "code_verifier"))
        .map(|(_, value)| value.to_string())
        .collect();
    let call = Call {
        method: Method::POST,
        address: &address,
        pass: None,
        prefer: "",
        body: Some(("application/x-www-form-urlencoded", form_text(form))),
        limit: MAX_JSON,
    };
    let answer = send(&client()?, &call)
        .await
        .map_err(|lost| Problem::Refused(lost.text))?;
    let value: Value = serde_json::from_slice(&answer.bytes).unwrap_or_default();
    let text = |name: &str| value[name].as_str().map(str::to_string);
    if answer.status == 200 {
        let lasts = value["expires_in"]
            .as_u64()
            .or_else(|| value["expires_in"].as_str()?.parse().ok())
            .unwrap_or(3_600);
        return Ok(Granted {
            access: text("access_token")
                .filter(|pass| !pass.is_empty())
                .ok_or_else(|| here("Microsoft's answer to the sign-in is not complete."))?,
            until: Instant::now() + Duration::from_secs(lasts.min(86_400)),
            renewal: text("refresh_token").filter(|pass| !pass.is_empty()),
            id_token: text("id_token"),
            scope: text("scope"),
        });
    }
    let error = text("error").unwrap_or_default();
    let about = text("error_description").unwrap_or_default();
    Err(match error.as_str() {
        "invalid_grant" | "interaction_required" | "consent_required" | "login_required" => {
            Problem::SignedOut(SIGN_IN_AGAIN.into())
        }
        "invalid_client" | "unauthorized_client" | "invalid_request" | "invalid_scope" => {
            Problem::Refused(format!(
                "Microsoft does not accept this registration of the app: {}",
                said(&about, &secrets)
            ))
        }
        _ if answer.status == 429 || answer.status >= 500 => Problem::Refused(
            "Microsoft is too busy to sign in right now. Try again in a few minutes.".into(),
        ),
        _ => Problem::Refused(format!(
            "Microsoft refused the sign-in: {}",
            said(&about, &secrets)
        )),
    })
}

fn form_text(form: &[(&str, &str)]) -> String {
    let parts: Vec<String> = form
        .iter()
        .map(|(name, value)| format!("{name}={}", crate::web_request::percent(value)))
        .collect();
    parts.join("&")
}

/// The first line of what Microsoft says, without numbers for its support and
/// without anything secret.
fn said(text: &str, secrets: &[String]) -> String {
    let text = crate::keys::hide(text, secrets);
    let line = text.lines().next().unwrap_or("").trim();
    let line = line.split(" Trace ID:").next().unwrap_or(line);
    match crate::watch::plain_line(line, 300) {
        line if line.is_empty() => "it gave no reason.".into(),
        line => line,
    }
}

// -- Requests -------------------------------------------------------------------------------

fn client() -> Result<reqwest::Client, Problem> {
    reqwest::Client::builder()
        .timeout(PATIENCE)
        .connect_timeout(Duration::from_secs(15))
        // A pass goes only to the address it is for.
        .redirect(reqwest::redirect::Policy::none())
        .https_only(!cfg!(test))
        .referer(false)
        .user_agent(concat!("Orchevia/", env!("CARGO_PKG_VERSION")))
        .build()
        .map_err(|_| here("The request could not be prepared."))
}

struct Call<'a> {
    method: Method,
    address: &'a str,
    pass: Option<&'a str>,
    prefer: &'a str,
    body: Option<(&'static str, String)>,
    limit: usize,
}

struct Answer {
    status: u16,
    /// The clock of Microsoft.
    date: Option<DateTime<Utc>>,
    pause: Option<Duration>,
    bytes: Vec<u8>,
}

struct Lost {
    text: String,
    /// The request never went out.
    unsent: bool,
}

async fn send(client: &reqwest::Client, call: &Call<'_>) -> Result<Answer, Lost> {
    let lost = |error: reqwest::Error| Lost {
        unsent: error.is_connect() || error.is_builder(),
        text: if error.is_timeout() {
            "Microsoft did not answer in time.".into()
        } else if error.is_connect() {
            "Microsoft cannot be reached. Check the internet connection.".into()
        } else {
            "The connection to Microsoft broke off.".into()
        },
    };
    let mut request = client.request(call.method.clone(), call.address);
    if let Some(pass) = call.pass {
        request = request.bearer_auth(pass);
    }
    if !call.prefer.is_empty() {
        request = request.header("Prefer", call.prefer);
    }
    if let Some((kind, body)) = &call.body {
        request = request
            .header(reqwest::header::CONTENT_TYPE, *kind)
            .body(body.clone());
    }
    let mut response = request.send().await.map_err(lost)?;
    let header = |name| {
        let value = response.headers().get(name);
        value.and_then(|v: &reqwest::header::HeaderValue| v.to_str().ok())
    };
    let date = header(reqwest::header::DATE)
        .and_then(|text| DateTime::parse_from_rfc2822(text).ok())
        .map(|date| date.with_timezone(&Utc));
    let pause = header(reqwest::header::RETRY_AFTER)
        .and_then(|text| text.trim().parse().ok())
        .map(Duration::from_secs);
    let status = response.status().as_u16();
    let mut bytes = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(lost)? {
        if bytes.len() + chunk.len() > call.limit {
            return Err(Lost {
                text: "Microsoft sent more than Orchevia reads.".into(),
                unsent: false,
            });
        }
        bytes.extend_from_slice(&chunk);
    }
    Ok(Answer {
        status,
        date,
        pause,
        bytes,
    })
}

/// Mailboxes that Microsoft asked to leave alone until then.
static BUSY: Mutex<Option<HashMap<String, Instant>>> = Mutex::new(None);

/// How long still: `1 minute`.
pub(crate) fn busy(id: &str) -> Option<String> {
    let mut all = BUSY.lock().unwrap_or_else(PoisonError::into_inner);
    let all = all.get_or_insert_with(HashMap::new);
    all.retain(|_, until| *until > Instant::now());
    let left = all.get(id)?.saturating_duration_since(Instant::now());
    let minutes = left.as_secs() / 60 + 1;
    Some(crate::watch_poll::count(
        usize::try_from(minutes).unwrap_or(usize::MAX),
        "minute",
        "minutes",
    ))
}

fn leave_alone(id: &str, pause: Duration) {
    let mut all = BUSY.lock().unwrap_or_else(PoisonError::into_inner);
    let until = Instant::now() + pause.min(Duration::from_secs(3_600));
    all.get_or_insert_with(HashMap::new)
        .insert(id.to_string(), until);
}

/// A connected mailbox during one piece of work.
struct Mailbox<'a> {
    db: &'a SqliteDb,
    account: Account,
    client: reqwest::Client,
    base: String,
    /// The status of the last answer.
    last: AtomicU16,
}

impl<'a> Mailbox<'a> {
    fn open(db: &'a SqliteDb, id: &str) -> Result<Self, Problem> {
        let account = find(db, id)?;
        Ok(Self {
            db,
            base: service(&account.app.client_id).mail,
            client: client()?,
            last: AtomicU16::new(0),
            account,
        })
    }

    /// Whether the last request can never work, however often it is repeated.
    fn never(&self) -> bool {
        let status = self.last.load(Ordering::SeqCst);
        (400..500).contains(&status) && !matches!(status, 401 | 408 | 429)
    }

    /// `None` when it is not there (any more).
    async fn get(&self, path: &str, prefer: &str) -> Result<Option<Value>, Problem> {
        Ok(self
            .get_with_date(path, prefer)
            .await?
            .map(|(value, _)| value))
    }

    async fn get_with_date(
        &self,
        path: &str,
        prefer: &str,
    ) -> Result<Option<(Value, Option<DateTime<Utc>>)>, Problem> {
        let answer = self
            .ask(
                Method::GET,
                path,
                prefer,
                None,
                MAX_JSON,
                &AtomicBool::new(false),
            )
            .await?;
        let Some(answer) = answer else {
            return Ok(None);
        };
        let value = serde_json::from_slice(&answer.bytes)
            .map_err(|_| here("Microsoft's answer cannot be read."))?;
        Ok(Some((value, answer.date)))
    }

    async fn bytes(&self, path: &str, limit: usize) -> Result<Option<Vec<u8>>, Problem> {
        let answer = self
            .ask(
                Method::GET,
                path,
                STEADY_IDS,
                None,
                limit,
                &AtomicBool::new(false),
            )
            .await?;
        Ok(answer.map(|answer| answer.bytes))
    }

    /// One request and its answer. A request that only reads is repeated after
    /// an error of the server. One that writes is repeated only when Microsoft
    /// said that it did nothing.
    async fn ask(
        &self,
        method: Method,
        path: &str,
        prefer: &str,
        body: Option<&Value>,
        limit: usize,
        stop: &AtomicBool,
    ) -> Result<Option<Answer>, Problem> {
        let address = match path.strip_prefix('/') {
            Some(_) => format!("{}{path}", self.base),
            // The next page comes as a whole address.
            None if path.starts_with(&format!("{}/", self.base)) => path.to_string(),
            None => return Err(here("Microsoft named another address for the next page.")),
        };
        let writes = method != Method::GET;
        let mut waited = Duration::ZERO;
        let mut again = true;
        let mut refused: Option<String> = None;
        loop {
            if let Some(left) = busy(&self.account.id) {
                return Err(here(format!(
                    "Microsoft asks for a pause, because there were many requests to this mailbox. Try again in {left}."
                )));
            }
            let pass = pass(self.db, &self.account, refused.as_deref()).await?;
            if stop.load(Ordering::SeqCst) {
                return Err(here("Stopped before anything was written."));
            }
            let call = Call {
                method: method.clone(),
                address: &address,
                pass: Some(&pass),
                prefer,
                body: body.map(|body| ("application/json", body.to_string())),
                limit,
            };
            let answer = match send(&self.client, &call).await {
                Ok(answer) => answer,
                Err(lost) if writes && !lost.unsent => return Err(Problem::Unknown(lost.text)),
                Err(_) if !writes && again => {
                    again = false;
                    tokio::time::sleep(BREATH).await;
                    continue;
                }
                Err(lost) => return Err(Problem::Refused(lost.text)),
            };
            self.last.store(answer.status, Ordering::SeqCst);
            let (code, message) = reason(&answer.bytes, &pass);
            match answer.status {
                200..=299 => {
                    note(self.db, &self.account.id, "");
                    return Ok(Some(answer));
                }
                401 if refused.is_none() => refused = Some(pass),
                401 => {
                    note(self.db, &self.account.id, SIGN_IN_AGAIN);
                    return Err(Problem::SignedOut(SIGN_IN_AGAIN.into()));
                }
                429 => {
                    let pause = answer.pause.unwrap_or(Duration::from_secs(10));
                    waited += pause.max(BREATH);
                    if waited > MAX_PAUSE {
                        leave_alone(&self.account.id, pause);
                        continue;
                    }
                    let until = Instant::now() + pause.max(BREATH);
                    while Instant::now() < until && !stop.load(Ordering::SeqCst) {
                        let left = until.saturating_duration_since(Instant::now());
                        tokio::time::sleep(left.min(Duration::from_millis(200))).await;
                    }
                }
                // Nobody knows how far it came.
                408 | 500.. if writes => {
                    return Err(Problem::Unknown(format!(
                        "Microsoft answered with an error ({}) and did not say whether it did it.",
                        answer.status
                    )));
                }
                408 | 500.. if again => {
                    again = false;
                    let pause = answer.pause.unwrap_or(BREATH);
                    tokio::time::sleep(pause.clamp(BREATH, MAX_PAUSE)).await;
                }
                408 | 500.. => {
                    return Err(Problem::Refused(
                        "Microsoft has a problem right now. Try again in a few minutes.".into(),
                    ));
                }
                _ if code.starts_with("MailboxNot") => {
                    return Err(here("This account has no mailbox at Microsoft."));
                }
                404 | 410 => return Ok(None),
                403 => {
                    return Err(Problem::Refused(format!(
                        "Microsoft does not allow this for {}. At work or school, your administrator may have to allow Orchevia first. Microsoft says: {message}",
                        self.account.address
                    )));
                }
                _ => {
                    return Err(Problem::Refused(format!(
                        "Microsoft refused this: {message}"
                    )))
                }
            }
        }
    }
}

/// `{"error":{"code":"ErrorItemNotFound","message":"…"}}`
fn reason(bytes: &[u8], pass: &str) -> (String, String) {
    let value: Value = serde_json::from_slice(bytes).unwrap_or_default();
    let text = |name: &str| value["error"][name].as_str().unwrap_or("").to_string();
    (text("code"), said(&text("message"), &[pass.to_string()]))
}

/// An id as Microsoft makes them. Anything else never gets into a run or an
/// address.
pub(crate) fn is_id(text: &str) -> bool {
    !text.is_empty()
        && text.len() <= 1_000
        && !text.starts_with('-')
        // `..` would lead to another place of an address.
        && text.bytes().any(|b| b != b'.')
        && text
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"-_=+/.".contains(&b))
}

fn id_in(value: &Value, name: &str) -> Option<String> {
    let id = value[name].as_str()?;
    is_id(id).then(|| id.to_string())
}

#[cfg(test)]
#[path = "outlook/tests.rs"]
pub(crate) mod tests;
