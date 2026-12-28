//! A made-up Microsoft on this computer: the sign-in, the tokens and the mail
//! API, with real HTTP. Nothing here reaches the real one.

use super::drafts::open_draft;
use super::*;
use crate::db::RunStatus;
use crate::plain_steps_tests::{flow, step};
use crate::schedule::{Watcher, WatcherKind};
use crate::watch_poll::tests::Bench;
use serde_json::json;
use sha2::{Digest, Sha256};
use std::collections::{HashSet, VecDeque};
use std::io::{Read, Write};

// -- The credential store ----------------------------------------------------------------

#[derive(Default)]
struct Memory {
    kept: Mutex<HashMap<String, String>>,
    /// Mailboxes for which the store is locked.
    locked: Mutex<Vec<String>>,
}

impl Vault for Memory {
    fn read(&self, name: &str) -> Result<Option<String>, String> {
        Ok(self.kept.lock().unwrap().get(name).cloned())
    }
    fn write(&self, name: &str, secret: &str) -> Result<(), String> {
        if self.locked.lock().unwrap().iter().any(|one| one == name) {
            return Err("locked".into());
        }
        let mut kept = self.kept.lock().unwrap();
        kept.insert(name.into(), secret.into());
        Ok(())
    }
    fn remove(&self, name: &str) -> Result<(), String> {
        self.kept.lock().unwrap().remove(name);
        Ok(())
    }
}

/// Tests share one store in memory; each uses mailboxes of its own.
fn memory() -> &'static Arc<Memory> {
    static MEMORY: std::sync::OnceLock<Arc<Memory>> = std::sync::OnceLock::new();
    MEMORY.get_or_init(Arc::default)
}

pub(super) fn use_memory() {
    static ONCE: std::sync::Once = std::sync::Once::new();
    ONCE.call_once(|| set_vault(Arc::clone(memory()) as _));
}

fn kept(account: &str) -> Option<String> {
    memory().kept.lock().unwrap().get(account).cloned()
}

// -- Microsoft --------------------------------------------------------------------------

static SERVICES: Mutex<Option<HashMap<String, u16>>> = Mutex::new(None);

pub(super) fn service_of(client_id: &str) -> Option<Service> {
    let services = SERVICES.lock().unwrap();
    let port = services.as_ref()?.get(client_id)?;
    Some(Service {
        sign_in: format!("http://127.0.0.1:{port}"),
        mail: format!("http://127.0.0.1:{port}/v1.0"),
    })
}

/// A connected account whose Microsoft is at `port`, for the tests of the apps.
pub(crate) fn connect_for_apps(db: &SqliteDb, port: u16, address: &str, more: &[&str]) {
    let client = uuid::Uuid::new_v4().to_string();
    (SERVICES.lock().unwrap())
        .get_or_insert_with(HashMap::new)
        .insert(client.clone(), port);
    use_memory();
    let id = format!("outlook-{client}");
    vault().unwrap().write(&id, "renewal-0").unwrap();
    change(db, |all| {
        all.push(Account {
            id,
            name: "Emma".into(),
            address: address.into(),
            connected_at: Utc::now(),
            personal: false,
            problem: String::new(),
            more: more.iter().map(|one| one.to_string()).collect(),
            app: App {
                client_id: client,
                tenant: String::new(),
            },
        });
    })
    .unwrap();
}

#[derive(Clone, Debug)]
struct Asked {
    method: String,
    /// With the values as they were meant.
    path: String,
    prefer: String,
    body: String,
}

/// What goes wrong with the next request that fits.
enum Trick {
    Answer(u16, &'static str, Value),
    /// Do it, and break the connection off before the answer.
    DoAndHangUp,
    /// Do it, and answer with an error.
    DoAndFail(u16),
    /// Do something else first, then go on as usual.
    First(Box<dyn FnOnce(&mut World) + Send>),
}

struct Code {
    challenge: String,
    nonce: String,
    back: String,
}

#[derive(Default)]
struct World {
    client: String,
    me: Value,
    folders: Vec<Value>,
    mails: Vec<Value>,
    codes: HashMap<String, Code>,
    renewals: Vec<String>,
    passes: Vec<String>,
    /// How long a pass lasts.
    lasts: u64,
    scope: Option<String>,
    given: usize,
    asked: Vec<Asked>,
    tricks: VecDeque<(&'static str, Trick)>,
    /// Requests at the same time, and the most of them.
    now: usize,
    most: usize,
}

#[derive(Clone)]
pub(crate) struct Microsoft {
    world: Arc<Mutex<World>>,
    pub(crate) client: String,
}

fn decode(text: &str) -> String {
    let text = text.replace('+', "%20");
    let mut bytes = Vec::new();
    let mut rest = text.as_bytes();
    while let Some((&first, after)) = rest.split_first() {
        if first == b'%' {
            let hex = std::str::from_utf8(&after[..2]).unwrap();
            bytes.push(u8::from_str_radix(hex, 16).unwrap());
            rest = &after[2..];
        } else {
            bytes.push(first);
            rest = after;
        }
    }
    String::from_utf8(bytes).unwrap()
}

fn fields(text: &str) -> HashMap<String, String> {
    text.split('&')
        .filter_map(|part| part.split_once('='))
        .map(|(name, value)| (decode(name), decode(value)))
        .collect()
}

fn b64(bytes: &[u8]) -> String {
    crate::web_request::base64(bytes)
        .trim_end_matches('=')
        .replace('+', "-")
        .replace('/', "_")
}

impl Microsoft {
    pub(crate) fn start() -> Self {
        let client = uuid::Uuid::new_v4().to_string();
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        SERVICES
            .lock()
            .unwrap()
            .get_or_insert_with(HashMap::new)
            .insert(client.clone(), port);
        let world = World {
            client: client.clone(),
            me: json!({"id": uuid::Uuid::new_v4().to_string(), "displayName": "Ada Example", "mail": "ada@example.com"}),
            folders: vec![
                json!({"id": "F-inbox=", "displayName": "Inbox", "childFolderCount": 1}),
                json!({"id": "F-orders=", "displayName": "Orders", "childFolderCount": 0, "in": "F-inbox="}),
                json!({"id": "F-drafts=", "displayName": "Drafts", "childFolderCount": 0}),
            ],
            lasts: 3_600,
            ..World::default()
        };
        let this = Self {
            world: Arc::new(Mutex::new(world)),
            client,
        };
        let own = this.clone();
        std::thread::spawn(move || {
            for stream in listener.incoming().flatten() {
                let own = own.clone();
                std::thread::spawn(move || own.serve(stream));
            }
        });
        this
    }

    fn world(&self) -> std::sync::MutexGuard<'_, World> {
        self.world.lock().unwrap()
    }

    /// A mailbox that is connected already.
    pub(crate) fn connect(&self, db: &SqliteDb) -> String {
        let me = self.world().me["id"].as_str().unwrap().to_string();
        let id = format!("outlook-{}", &me.replace('-', "")[..16]);
        self.world().renewals.push("R-first".into());
        use_memory();
        memory().write(&id, "R-first").unwrap();
        let account = Account {
            id: id.clone(),
            name: "Ada Example".into(),
            address: "ada@example.com".into(),
            connected_at: Utc::now(),
            personal: false,
            problem: String::new(),
            more: Vec::new(),
            app: App {
                client_id: self.client.clone(),
                tenant: String::new(),
            },
        };
        change(db, |all| all.push(account)).unwrap();
        id
    }

    fn trick(&self, on: &'static str, trick: Trick) {
        self.world().tricks.push_back((on, trick));
    }

    /// Put a mail into a folder. `ago` seconds before now it arrived.
    pub(crate) fn mail(&self, folder: &str, subject: &str, ago: i64) -> String {
        let mut world = self.world();
        let number = world.mails.len() + 1;
        let id = format!("AAkALg{number}-_=");
        let at = Utc::now() - chrono::Duration::seconds(ago);
        let at = at.to_rfc3339_opts(chrono::SecondsFormat::Secs, true);
        world.mails.push(json!({
            "id": id, "conversationId": format!("AAQkT{number}="), "folder": folder,
            "receivedDateTime": at, "createdDateTime": at, "isDraft": false,
            "subject": subject, "hasAttachments": false,
            "from": {"emailAddress": {"name": "Ben", "address": "ben@example.org"}},
            "toRecipients": [
                {"emailAddress": {"name": "Ada", "address": "ada@example.com"}},
                {"emailAddress": {"name": "Eve", "address": "eve@example.org"}},
            ],
            "body": {"contentType": "text", "content": format!("About {subject}")},
        }));
        id
    }

    pub(crate) fn change_mail(&self, id: &str, by: impl FnOnce(&mut Value)) {
        let mut world = self.world();
        by(world
            .mails
            .iter_mut()
            .find(|mail| mail["id"] == id)
            .unwrap());
    }

    fn drafts(&self) -> Vec<Value> {
        let world = self.world();
        let drafts = world.mails.iter().filter(|mail| mail["isDraft"] == true);
        drafts.cloned().collect()
    }

    /// The folder with sent mails, by the name that Microsoft has for it.
    pub(crate) fn add_sent_mails(&self) {
        let sent = json!({"id": "sentitems", "displayName": "Sent Items", "childFolderCount": 0});
        self.world().folders.push(sent);
    }

    /// How everything was asked that was asked of the mailbox so far.
    pub(crate) fn methods(&self) -> Vec<String> {
        let world = self.world();
        let mails = world
            .asked
            .iter()
            .filter(|asked| asked.path.contains("/me/"));
        mails.map(|asked| asked.method.clone()).collect()
    }

    fn asked(&self, part: &str) -> Vec<Asked> {
        let world = self.world();
        let found = world.asked.iter().filter(|asked| asked.path.contains(part));
        found.cloned().collect()
    }

    /// The person signs in on the page of the link: Microsoft sends the
    /// browser back. Returns what the browser asks for there.
    fn agree(&self, link: &str) -> String {
        let (address, query) = link.split_once('?').unwrap();
        assert!(address.ends_with("/common/oauth2/v2.0/authorize"), "{link}");
        let form = fields(query);
        assert_eq!(form["client_id"], self.client);
        assert_eq!(form["response_type"], "code");
        assert_eq!(form["code_challenge_method"], "S256");
        assert!(form["scope"].contains("offline_access"));
        assert!(!link.contains("secret") && !form.contains_key("code_verifier"));
        let mut world = self.world();
        world.given += 1;
        let code = format!("C-{}", world.given);
        world.codes.insert(
            code.clone(),
            Code {
                challenge: form["code_challenge"].clone(),
                nonce: form["nonce"].clone(),
                back: form["redirect_uri"].clone(),
            },
        );
        format!(
            "{}/?code={code}&state={}&session_state=x",
            form["redirect_uri"], form["state"]
        )
    }

    fn serve(&self, mut stream: std::net::TcpStream) {
        let mut raw = Vec::new();
        let mut part = [0u8; 8192];
        let (head, mut body) = loop {
            let count = stream.read(&mut part).unwrap_or(0);
            if count == 0 {
                return;
            }
            raw.extend_from_slice(&part[..count]);
            if let Some(at) = raw.windows(4).position(|end| end == b"\r\n\r\n") {
                let head = String::from_utf8(raw[..at].to_vec()).unwrap();
                break (head, raw[at + 4..].to_vec());
            }
        };
        let header = |name: &str| {
            let line = head
                .lines()
                .find(|line| line.to_ascii_lowercase().starts_with(&format!("{name}:")));
            line.and_then(|line| line.split_once(':'))
                .map(|(_, value)| value.trim().to_string())
                .unwrap_or_default()
        };
        let length: usize = header("content-length").parse().unwrap_or(0);
        while body.len() < length {
            let count = stream.read(&mut part).unwrap();
            body.extend_from_slice(&part[..count]);
        }
        let mut words = head.split(' ');
        let (method, target) = (words.next().unwrap(), words.next().unwrap());
        let asked = Asked {
            method: method.into(),
            path: target.to_string(),
            prefer: header("prefer"),
            body: String::from_utf8(body).unwrap(),
        };
        self.world().now += 1;
        // Long enough for two at the same time to meet.
        std::thread::sleep(Duration::from_millis(5));
        let answer = self.answer(&asked, &header("authorization"));
        {
            let mut world = self.world();
            world.most = world.most.max(world.now);
            world.now -= 1;
        }
        let Some((status, more, bytes)) = answer else {
            return;
        };
        let head = format!(
            "HTTP/1.1 {status} X\r\nConnection: close\r\nDate: {}\r\nContent-Length: {}\r\n{more}\r\n",
            Utc::now().format("%a, %d %b %Y %H:%M:%S GMT"),
            bytes.len()
        );
        let _ = stream.write_all(head.as_bytes());
        let _ = stream.write_all(&bytes);
    }

    fn answer(&self, asked: &Asked, pass: &str) -> Option<(u16, &'static str, Vec<u8>)> {
        let mut world = self.world();
        world.asked.push(Asked {
            path: decode(&asked.path),
            ..asked.clone()
        });
        let line = format!("{} {}", asked.method, asked.path);
        let at = world.tricks.iter().position(|(on, _)| line.contains(on));
        let trick = at
            .and_then(|at| world.tricks.remove(at))
            .map(|(_, trick)| trick);
        let bytes = |value: Value| value.to_string().into_bytes();
        match trick {
            Some(Trick::Answer(status, more, value)) => return Some((status, more, bytes(value))),
            Some(Trick::DoAndHangUp) => {
                world.act(asked, pass);
                return None;
            }
            Some(Trick::DoAndFail(status)) => {
                world.act(asked, pass);
                return Some((status, "", bytes(json!({}))));
            }
            Some(Trick::First(first)) => first(&mut world),
            None => {}
        }
        let (status, answer) = world.act(asked, pass);
        let bytes = match answer {
            Value::String(text) => text.into_bytes(),
            value => bytes(value),
        };
        Some((status, "", bytes))
    }
}

fn no(status: u16, code: &str) -> (u16, Value) {
    (
        status,
        json!({"error": {"code": code, "message": format!("{code}.")}}),
    )
}

impl World {
    fn act(&mut self, asked: &Asked, pass: &str) -> (u16, Value) {
        if asked.path.ends_with("/oauth2/v2.0/token") {
            return self.token(&fields(&asked.body));
        }
        let known = pass
            .strip_prefix("Bearer ")
            .is_some_and(|pass| self.passes.iter().any(|one| one == pass));
        if !known {
            return no(401, "InvalidAuthenticationToken");
        }
        let (path, query) = asked.path.split_once('?').unwrap_or((&asked.path, ""));
        let query = fields(query);
        let path = decode(path.strip_prefix("/v1.0").unwrap());
        let parts: Vec<&str> = path.trim_matches('/').split('/').collect();
        let post = asked.method == "POST";
        match parts.as_slice() {
            ["me"] => (200, self.me.clone()),
            ["me", "mailFolders"] => (200, self.folders_in(None)),
            ["me", "mailFolders", "inbox"] => (200, json!({"id": "F-inbox="})),
            ["me", "mailFolders", id, "childFolders"] => (200, self.folders_in(Some(id))),
            ["me", "mailFolders", id, "messages"] => {
                let id = if *id == "inbox" { "F-inbox=" } else { id };
                if !self.folders.iter().any(|folder| folder["id"] == id) {
                    return no(404, "ErrorItemNotFound");
                }
                let mails = self.mails.iter().filter(|mail| mail["folder"] == id);
                let mails = mails.cloned().collect();
                (200, self.page(asked, &path, &query, mails))
            }
            ["me", "messages"] => {
                let filter = &query["$filter"];
                let thread = filter
                    .strip_prefix("conversationId eq '")
                    .and_then(|rest| rest.strip_suffix('\''))
                    .unwrap();
                let mails = self
                    .mails
                    .iter()
                    .filter(|mail| mail["conversationId"] == thread);
                let mails = mails.cloned().collect();
                (200, self.page(asked, &path, &query, mails))
            }
            ["me", "messages", id, rest @ ..] => {
                let Some(mail) = self.mails.iter().find(|mail| mail["id"] == **id).cloned() else {
                    return no(404, "ErrorItemNotFound");
                };
                match rest {
                    [] if !post => (200, mail),
                    ["attachments"] => (200, json!({"value": mail["files"]})),
                    ["attachments", file] => {
                        let files = mail["files"].as_array().unwrap();
                        let file = files.iter().find(|one| one["id"] == **file).unwrap();
                        (200, file.clone())
                    }
                    ["attachments", file, "$value"] => {
                        let files = mail["files"].as_array().unwrap();
                        let file = files.iter().find(|one| one["id"] == **file).unwrap();
                        (200, file["bytes"].clone())
                    }
                    ["createReply"] if post => self.reply(&mail, false, &asked.body),
                    ["createReplyAll"] if post => self.reply(&mail, true, &asked.body),
                    _ => no(400, "BadRequest"),
                }
            }
            _ => no(400, "BadRequest"),
        }
    }

    fn token(&mut self, form: &HashMap<String, String>) -> (u16, Value) {
        let no = |error: &str| {
            let about = format!("AADSTS70000: {error}. Trace ID: 1");
            (400, json!({"error": error, "error_description": about}))
        };
        assert!(!form.contains_key("client_secret"));
        if form["client_id"] != self.client {
            return no("unauthorized_client");
        }
        let mut nonce = Value::Null;
        match form["grant_type"].as_str() {
            "authorization_code" => {
                let Some(code) = self.codes.remove(&form["code"]) else {
                    return no("invalid_grant");
                };
                let proof = b64(&Sha256::digest(form["code_verifier"].as_bytes()));
                if proof != code.challenge || code.back != form["redirect_uri"] {
                    return no("invalid_grant");
                }
                nonce = code.nonce.into();
            }
            "refresh_token" => {
                if !self.renewals.contains(&form["refresh_token"]) {
                    return no("invalid_grant");
                }
            }
            _ => return no("unsupported_grant_type"),
        }
        self.given += 1;
        let (pass, renewal) = (format!("P-{}", self.given), format!("R-{}", self.given));
        self.passes = vec![pass.clone()];
        self.renewals.push(renewal.clone());
        let claims = json!({"aud": self.client, "nonce": nonce, "tid": "t"}).to_string();
        let id_token = format!("e30.{}.x", b64(claims.as_bytes()));
        let scope = self
            .scope
            .clone()
            .unwrap_or("openid User.Read Mail.ReadWrite".into());
        (
            200,
            json!({
                "token_type": "Bearer", "expires_in": self.lasts, "scope": scope,
                "access_token": pass, "refresh_token": renewal, "id_token": id_token,
            }),
        )
    }

    fn folders_in(&self, above: Option<&str>) -> Value {
        let list = self
            .folders
            .iter()
            .filter(|one| one["in"].as_str() == above);
        json!({"value": list.collect::<Vec<_>>()})
    }

    /// The rules of the real one for a filter with an order.
    fn page(
        &self,
        asked: &Asked,
        path: &str,
        query: &HashMap<String, String>,
        mut mails: Vec<Value>,
    ) -> Value {
        let at = |mail: &Value| mail["receivedDateTime"].as_str().unwrap().to_string();
        let filter = query.get("$filter").map_or("", String::as_str);
        if let Some(floor) = filter.strip_prefix("receivedDateTime ge ") {
            mails.retain(|mail| at(mail).as_str() >= floor);
        }
        match query.get("$orderby").map(String::as_str) {
            Some("receivedDateTime desc") => mails.sort_by_key(|mail| std::cmp::Reverse(at(mail))),
            Some("receivedDateTime asc") => mails.sort_by_key(at),
            other => assert_eq!(other, None),
        }
        let top: usize = query["$top"].parse().unwrap();
        let skip: usize = query.get("$skip").map_or(0, |skip| skip.parse().unwrap());
        let more = mails.len() > skip + top;
        let mails: Vec<Value> = mails.into_iter().skip(skip).take(top).collect();
        let mut page = json!({"value": mails});
        if more {
            let port = SERVICES.lock().unwrap().as_ref().unwrap()[&self.client];
            let (_, first) = asked.path.split_once('?').unwrap();
            let first = first.split("&$skip=").next().unwrap();
            page["@odata.nextLink"] = format!(
                "http://127.0.0.1:{port}/v1.0{}?{first}&$skip={}",
                path.replace('=', "%3D"),
                skip + top
            )
            .into();
        }
        page
    }

    fn reply(&mut self, mail: &Value, all: bool, body: &str) -> (u16, Value) {
        let body: Value = serde_json::from_str(body).unwrap();
        assert!(body["comment"].is_null());
        let at = Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Secs, true);
        let number = self.mails.len() + 1;
        let id = format!("AAkALgD{number}");
        // Exchange writes line ends of its own.
        let text = body["message"]["body"]["content"].as_str().unwrap();
        let text = format!("{}\r\n", text.replace('\n', "\r\n"));
        let mut to = vec![mail["from"].clone()];
        if all {
            to.push(mail["toRecipients"][1].clone());
        }
        let draft = json!({
            "id": id, "conversationId": mail["conversationId"], "folder": "F-drafts=",
            "receivedDateTime": at, "createdDateTime": at, "isDraft": true,
            "subject": format!("RE: {}", mail["subject"].as_str().unwrap()),
            "from": {"emailAddress": {"address": self.me["mail"]}},
            "toRecipients": to,
            "ccRecipients": if all { mail["ccRecipients"].clone() } else { json!([]) },
            "body": {"contentType": body["message"]["body"]["contentType"], "content": text},
            "webLink": format!("https://outlook.example/?ItemID={number}"),
        });
        self.mails.push(draft.clone());
        (201, draft)
    }
}

/// Microsoft, a database and a connected mailbox.
fn connected() -> (Microsoft, Arc<SqliteDb>, String) {
    let there = Microsoft::start();
    let db = Arc::new(SqliteDb::open_in_memory().unwrap());
    let account = there.connect(&db);
    (there, db, account)
}

static GO: AtomicBool = AtomicBool::new(false);

// -- Signing in --------------------------------------------------------------------------

/// Only one sign-in goes on at a time, also between tests.
static ONE_SIGN_IN: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

/// What a browser gets there: the status and the page.
async fn visit(address: impl AsRef<str>) -> (u16, String) {
    let answer = reqwest::get(address.as_ref()).await.unwrap();
    assert_eq!(answer.headers()["cache-control"], "no-store");
    (answer.status().as_u16(), answer.text().await.unwrap())
}

fn with_app(there: &Microsoft) -> Arc<SqliteDb> {
    let db = Arc::new(SqliteDb::open_in_memory().unwrap());
    let app = App {
        client_id: there.client.to_uppercase(),
        tenant: String::new(),
    };
    assert!(save_app(&db, app).unwrap().can_sign_in);
    db
}

#[tokio::test]
async fn a_person_signs_in_and_no_secret_reaches_the_database() {
    let _one = ONE_SIGN_IN.lock().await;
    let there = Microsoft::start();
    let db = with_app(&there);
    let link = begin(&db, None).await.unwrap();
    assert!(link.contains("prompt=select_account"));
    let back = there.agree(&link);
    assert!(back.starts_with("http://localhost:"), "{back}");
    let (page, done) = tokio::join!(visit(&back), finish());
    assert_eq!(page.0, 200);
    assert!(page.1.contains("You can close this tab"), "{}", page.1);
    let account = done.unwrap().unwrap();
    assert_eq!(
        (account.name.as_str(), account.address.as_str()),
        ("Ada Example", "ada@example.com")
    );
    assert_eq!(list(&db).unwrap(), std::slice::from_ref(&account));
    let stored = db.get_setting(ACCOUNTS).unwrap().unwrap();
    let renewal = kept(&account.id).unwrap();
    assert!(renewal.starts_with("R-"));
    assert!(
        !stored.contains(&renewal) && !stored.contains("P-"),
        "{stored}"
    );
    // The page is gone, and the code does nothing a second time.
    assert!(reqwest::get(&back).await.is_err());
    // The same person again is the same mailbox.
    let back = there.agree(&begin(&db, None).await.unwrap());
    let (_, done) = tokio::join!(visit(&back), finish());
    assert_eq!(done.unwrap().unwrap().id, account.id);
    assert_eq!(list(&db).unwrap().len(), 1);
}

#[tokio::test]
async fn a_wrong_word_is_refused_and_the_right_one_still_works() {
    let _one = ONE_SIGN_IN.lock().await;
    let there = Microsoft::start();
    let db = with_app(&there);
    let back = there.agree(&begin(&db, None).await.unwrap());
    let (address, query) = back.split_once("/?").unwrap();
    let state = fields(query)["state"].clone();
    for wrong in [
        format!("{address}/?code=C-1&state=guessed"),
        format!("{address}/?code=C-1"),
        format!("{address}/?error=access_denied"),
        format!("{address}/?code=C-1&state={state}&state={state}"),
        format!("{address}/?state={state}"),
    ] {
        let (status, page) = visit(&wrong).await;
        assert_eq!(status, 400, "{wrong}");
        assert!(!page.contains("guessed"));
    }
    assert_eq!(visit(format!("{address}/favicon.ico")).await.0, 404);
    assert!(there.asked("/token").is_empty(), "no code was used");
    let (_, done) = tokio::join!(visit(&back), finish());
    assert!(done.unwrap().is_some());
}

#[tokio::test]
async fn an_answer_for_another_sign_in_connects_nothing() {
    let _one = ONE_SIGN_IN.lock().await;
    let there = Microsoft::start();
    let db = with_app(&there);
    for spoil in ["nonce", "challenge"] {
        let back = there.agree(&begin(&db, None).await.unwrap());
        for code in there.world().codes.values_mut() {
            let field = match spoil {
                "nonce" => &mut code.nonce,
                _ => &mut code.challenge,
            };
            *field = "another".into();
        }
        let (page, done) = tokio::join!(visit(&back), finish());
        assert!(page.1.contains("That did not work"));
        assert!(done.unwrap_err().contains("Start it again"), "{spoil}");
    }
    assert!(list(&db).unwrap().is_empty());
}

#[tokio::test]
async fn cancelling_closes_the_page_and_connects_nothing() {
    let _one = ONE_SIGN_IN.lock().await;
    let there = Microsoft::start();
    let db = with_app(&there);
    let back = there.agree(&begin(&db, None).await.unwrap());
    let waiting = tokio::spawn(finish());
    tokio::time::sleep(Duration::from_millis(20)).await;
    cancel();
    assert_eq!(waiting.await.unwrap(), Ok(None));
    assert!(reqwest::get(&back).await.is_err());
    assert!(finish().await.is_err());
    // A new sign-in ends the one before.
    let old = there.agree(&begin(&db, None).await.unwrap());
    let new = there.agree(&begin(&db, None).await.unwrap());
    let (_, done) = tokio::join!(visit(&new), finish());
    assert!(done.unwrap().is_some());
    assert!(reqwest::get(&old).await.is_err());
}

#[tokio::test]
async fn what_microsoft_refuses_is_said_in_plain_words() {
    let _one = ONE_SIGN_IN.lock().await;
    let there = Microsoft::start();
    let db = with_app(&there);
    for (query, words) in [
        (
            "error=access_denied&error_description=AADSTS65004",
            "You did not allow it",
        ),
        (
            "error=access_denied&error_description=AADSTS90094",
            "Ask your administrator",
        ),
        ("error=consent_required", "Ask your administrator"),
        ("error=temporarily_unavailable", "too busy"),
        ("error=other&error_description=%3Cb%3EOdd%3C/b%3E", "Odd"),
    ] {
        let back = there.agree(&begin(&db, None).await.unwrap());
        let (address, given) = back.split_once("/?").unwrap();
        let state = fields(given)["state"].clone();
        let (page, done) =
            tokio::join!(visit(format!("{address}/?{query}&state={state}")), finish());
        assert!(!page.1.contains("Odd"));
        let said = done.unwrap_err();
        assert!(said.contains(words) && !said.contains('<'), "{said}");
    }
    // The person took a permission away on the page.
    there.world().scope = Some("openid User.Read".into());
    let back = there.agree(&begin(&db, None).await.unwrap());
    let (_, done) = tokio::join!(visit(&back), finish());
    assert!(done.unwrap_err().contains("permission"));
    there.world().scope = None;
    there.trick(
        "mailFolders/inbox",
        Trick::Answer(
            404,
            "",
            json!({"error": {"code": "MailboxNotEnabledForRESTAPI"}}),
        ),
    );
    let back = there.agree(&begin(&db, None).await.unwrap());
    let (_, done) = tokio::join!(visit(&back), finish());
    assert!(done.unwrap_err().contains("no mailbox"));
    assert!(list(&db).unwrap().is_empty());
}

#[tokio::test]
async fn signing_in_again_takes_the_same_account_only() {
    let _one = ONE_SIGN_IN.lock().await;
    let there = Microsoft::start();
    let db = with_app(&there);
    let back = there.agree(&begin(&db, None).await.unwrap());
    let (_, done) = tokio::join!(visit(&back), finish());
    let account = done.unwrap().unwrap();
    note(&db, &account.id, SIGN_IN_AGAIN);
    let link = begin(&db, Some(&account.id)).await.unwrap();
    assert!(link.contains("login_hint=ada%40example.com"), "{link}");
    let me = there.world().me.clone();
    there.world().me =
        json!({"id": "other", "displayName": "", "userPrincipalName": "eve@example.org"});
    let (_, done) = tokio::join!(visit(there.agree(&link)), finish());
    let said = done.unwrap_err();
    assert!(
        said.contains("eve@example.org") && said.contains("ada@example.com"),
        "{said}"
    );
    assert_eq!(list(&db).unwrap()[0].problem, SIGN_IN_AGAIN);
    there.world().me = me;
    let back = there.agree(&begin(&db, Some(&account.id)).await.unwrap());
    let (_, done) = tokio::join!(visit(&back), finish());
    assert_eq!(done.unwrap().unwrap().problem, "");
    assert_eq!(list(&db).unwrap().len(), 1);
    assert!(begin(&db, Some("outlook-gone")).await.is_err());
}

#[tokio::test]
async fn a_build_without_a_registration_says_so() {
    // A start ends the sign-in of another test.
    let _one = ONE_SIGN_IN.lock().await;
    let db = Arc::new(SqliteDb::open_in_memory().unwrap());
    if built_in().is_none() {
        assert!(!setup(&db).unwrap().can_sign_in);
        assert_eq!(begin(&db, None).await.unwrap_err(), NO_APP);
    }
    let app = |client: &str, tenant: &str| App {
        client_id: client.into(),
        tenant: tenant.into(),
    };
    let id = "00001111-aaaa-2222-bbbb-3333cccc4444";
    for wrong in [
        app("my app", ""),
        app(&id.replace('-', ""), ""),
        app("", "example.com"),
        app(id, "a/b.c"),
        app(id, "common"),
    ] {
        assert!(save_app(&db, wrong).is_err());
    }
    for right in [app(id, ""), app(id, id), app(id, " Example.com ")] {
        assert!(save_app(&db, right).unwrap().can_sign_in);
    }
    assert_eq!(setup(&db).unwrap().own.tenant, "example.com");
    assert_eq!(save_app(&db, app("", "")).unwrap().own, App::default());
}

// -- Staying signed in ---------------------------------------------------------------------

#[tokio::test]
async fn a_pass_is_renewed_once_and_the_new_renewal_is_kept() {
    let (there, db, account) = connected();
    there.mail("F-inbox=", "One", 60);
    // Many at the same time get one pass.
    let checks = (0..6).map(|_| check(&db, &account));
    let mut set = Vec::new();
    for one in checks {
        set.push(one);
    }
    let mut set = set.into_iter();
    let (a, b, c) = (
        set.next().unwrap(),
        set.next().unwrap(),
        set.next().unwrap(),
    );
    let done = tokio::join!(a, b, c);
    assert!(done.0.is_ok() && done.1.is_ok() && done.2.is_ok());
    assert_eq!(there.asked("/token").len(), 1);
    let first = kept(&account).unwrap();
    assert_ne!(first, "R-first");
    // One that Microsoft does not take any more is replaced at once.
    there.world().passes.clear();
    check(&db, &account).await.unwrap();
    assert_eq!(there.asked("/token").len(), 2);
    assert_ne!(kept(&account).unwrap(), first);
    // One that ends soon is not used.
    there.world().lasts = 60;
    there.world().passes.clear();
    check(&db, &account).await.unwrap();
    check(&db, &account).await.unwrap();
    assert_eq!(there.asked("/token").len(), 4);
    assert!(there
        .asked("/me")
        .iter()
        .all(|asked| asked.prefer.contains("ImmutableId")));
}

#[tokio::test]
async fn a_locked_store_does_not_lose_the_renewal() {
    let (there, db, account) = connected();
    there.world().lasts = 60;
    memory().locked.lock().unwrap().push(account.clone());
    check(&db, &account).await.unwrap();
    assert_eq!(kept(&account).unwrap(), "R-first");
    // The old one is not needed: the new one is in memory.
    there.world().renewals.retain(|one| one != "R-first");
    check(&db, &account).await.unwrap();
    memory()
        .locked
        .lock()
        .unwrap()
        .retain(|one| *one != account);
    check(&db, &account).await.unwrap();
    let last = there.world().renewals.last().cloned();
    assert_eq!(kept(&account), last);
}

#[tokio::test]
async fn a_revoked_access_asks_to_sign_in_again() {
    let (there, db, account) = connected();
    there.world().renewals.clear();
    let said = check(&db, &account).await.unwrap_err();
    assert_eq!(said, SIGN_IN_AGAIN);
    assert_eq!(list(&db).unwrap()[0].problem, SIGN_IN_AGAIN);
    let problem = create_reply_draft(&db, &account, "AAkALg1", "Hi", false, &GO).await;
    assert!(matches!(problem, Err(Problem::SignedOut(_))), "{problem:?}");
    // Nothing starts, and the step says why.
    let wf = flow("w", vec![reply_step(&account)]);
    let bench = crate::plain_steps_tests::Bench {
        db: Arc::clone(&db),
        cancel: Default::default(),
    };
    db.upsert_workflow(&wf).unwrap();
    let refused = bench.engine().start_run(&wf, "r", &HashMap::new());
    assert!(refused.unwrap_err().to_string().contains("sign in again"));
    // Too busy is not signed out.
    there.world().renewals.push("R-first".into());
    there.trick("/token", Trick::Answer(503, "", json!({})));
    assert!(check(&db, &account).await.unwrap_err().contains("too busy"));
    check(&db, &account).await.unwrap();
    assert_eq!(list(&db).unwrap()[0].problem, "");
}

#[tokio::test]
async fn disconnecting_deletes_what_opens_the_mailbox() {
    let (there, db, account) = connected();
    check(&db, &account).await.unwrap();
    disconnect(&db, &account).await.unwrap();
    assert_eq!(kept(&account), None);
    assert!(list(&db).unwrap().is_empty());
    let asked = there.asked("").len();
    assert_eq!(check(&db, &account).await.unwrap_err(), NOT_CONNECTED);
    assert_eq!(there.asked("").len(), asked, "nothing was asked");
}

// -- Reading -------------------------------------------------------------------------------

#[tokio::test]
async fn folders_have_the_names_of_the_ones_above() {
    let (_there, db, account) = connected();
    let found = folders(&db, &account).await.unwrap();
    let found: Vec<_> = found.iter().map(|f| (&*f.id, &*f.name)).collect();
    assert_eq!(
        found,
        [
            ("", "Inbox"),
            ("F-drafts=", "Drafts"),
            ("F-orders=", "Inbox / Orders")
        ]
    );
}

fn bench(input: &str, edit: impl FnOnce(&mut Watcher)) -> (Microsoft, Bench) {
    let there = Microsoft::start();
    let bench = Bench::new(WatcherKind::NewMail, input, |watcher| {
        watcher.repo_dir.clear();
        watcher.mailbox.get_or_insert_default().account = "outlook-soon".into();
        edit(watcher);
    });
    let account = there.connect(&bench.db);
    bench.save(|watcher| watcher.mailbox.as_mut().unwrap().account = account);
    (there, bench)
}

#[tokio::test]
async fn each_new_mail_starts_one_run_with_its_ids() {
    let (there, bench) = bench("mailId", |_| {});
    there.mail("F-inbox=", "Old", 300);
    let said = bench.check().await;
    assert!(said.contains("first check done"), "{said}");
    assert!(bench.check().await.contains("no new mails"));
    let id = there.mail("F-inbox=", "New {{input.all}}", 10);
    there.mail("F-orders=", "Elsewhere", 5);
    let said = bench.check().await;
    let run = &bench.started()[0];
    assert_eq!(run["mailId"], id, "{said}");
    assert_eq!(run["mailThread"], "AAQkT2=");
    assert_eq!(run["mailAccount"], bench.watcher().mailbox.unwrap().account);
    assert_eq!(run["mailFrom"], "Ben (ben@example.org)");
    assert_eq!(run["mailSubject"], "New { {input.all} }");
    assert_eq!(run["mailText"], "About New { {input.all} }");
    bench.finished_long_ago("run-1");
    assert!(bench.check().await.contains("no new mails"));
    assert_eq!(bench.started().len(), 1);
    // It only reads.
    let world = there.world();
    assert!(world
        .asked
        .iter()
        .all(|one| one.method == "GET" || one.path.contains("/token")));
    let read = world
        .asked
        .iter()
        .find(|one| one.path.contains(&format!("messages/{id}")));
    assert!(read
        .unwrap()
        .prefer
        .contains("outlook.body-content-type=\"text\""));
}

#[tokio::test]
async fn a_mail_that_shows_up_late_is_told_once() {
    let (there, bench) = bench("mailSubject", |_| {});
    there.mail("F-inbox=", "Old", 3_000);
    bench.check().await;
    there.mail("F-inbox=", "Second", 10);
    bench.check().await;
    // It arrived before the one that was told already, in another data center.
    there.mail("F-inbox=", "First", 90);
    let same = there.mail("F-inbox=", "Third", 10);
    for run in 1..=3 {
        bench.finished_long_ago(&format!("run-{run}"));
        bench.check().await;
    }
    assert_eq!(bench.values("mailSubject"), ["Second", "First", "Third"]);
    // Read, moved away and moved back: still the same mail.
    there.change_mail(&same, |mail| mail["isRead"] = true.into());
    assert!(bench.check().await.contains("no new mails"));
    assert_eq!(bench.started().len(), 3);
}

#[tokio::test]
async fn many_mails_after_a_long_break_are_all_told_even_when_one_is_deleted_meanwhile() {
    let (there, bench) = bench("mailSubject", |watcher| {
        watcher.words = Some("order".into())
    });
    there.mail("F-inbox=", "Old", 9 * 86_400);
    bench.check().await;
    // Several days, with some in the same second.
    let mut orders = Vec::new();
    for number in 0..340 {
        let order = number % 9 == 0;
        let subject = format!("{} {number}", if order { "Order" } else { "News" });
        there.mail("F-inbox=", &subject, 8 * 86_400 - (number / 7) * 6_000);
        orders.extend(order.then_some(subject));
    }
    // While the next page is read, a mail of the first one disappears.
    there.trick("receivedDateTime", Trick::First(Box::new(|_| {})));
    there.trick(
        "receivedDateTime",
        Trick::First(Box::new(|world| {
            world.mails.retain(|mail| mail["subject"] != "News 3");
            // By its number, the next page would begin after this one.
            assert_eq!(world.mails[99]["subject"], "Order 99");
        })),
    );
    for run in 1..=orders.len() {
        bench.check().await;
        bench.finished_long_ago(&format!("run-{run}"));
    }
    assert!(bench.check().await.contains("no new mails"));
    assert_eq!(bench.values("mailSubject"), orders);
}

#[tokio::test]
async fn a_pause_that_microsoft_asks_for_is_kept() {
    let (there, bench) = bench("mailSubject", |_| {});
    bench.check().await;
    there.mail("F-inbox=", "New", 1);
    let busy = || json!({"error": {"code": "ApplicationThrottled", "message": "x"}});
    // A short one is waited for.
    there.trick(
        "receivedDateTime",
        Trick::Answer(429, "Retry-After: 1\r\n", busy()),
    );
    let began = Instant::now();
    bench.check().await;
    assert!(began.elapsed() >= Duration::from_secs(1));
    assert_eq!(bench.started().len(), 1);
    bench.finished_long_ago("run-1");
    // A long one is no trouble, and nobody asks before it ends.
    there.trick(
        "receivedDateTime",
        Trick::Answer(429, "Retry-After: 600\r\n", busy()),
    );
    let said = bench.check().await;
    assert!(
        said.starts_with("quiet: Microsoft asks for a pause. It looks again in 1"),
        "{said}"
    );
    let asked = there.asked("").len();
    assert!(bench.check().await.starts_with("quiet"));
    assert_eq!(there.asked("").len(), asked);
    assert!(bench.inbox().is_empty(), "{:?}", bench.inbox());
}

#[tokio::test]
async fn files_words_and_another_folder() {
    let (there, bench) = bench("mailFiles", |watcher| {
        watcher.words = Some("order".into());
        watcher.start_with_newest = true;
    });
    let folder = bench.dir.path().join("watched");
    bench.save(|watcher| {
        watcher.repo_dir = folder.to_string_lossy().into();
        watcher.mailbox.as_mut().unwrap().folder = "F-orders=".into();
    });
    let id = there.mail("F-orders=", "Order 1", 50);
    there.mail("F-orders=", "Hello", 40);
    let attached = |id: &str, kind: &str, name: &str| json!({"@odata.type": format!("#microsoft.graph.{kind}"), "id": id, "name": name, "size": 3, "isInline": false, "bytes": "PDF"});
    let mut logo = attached("A4=", "fileAttachment", "logo.png");
    logo["isInline"] = true.into();
    logo["contentType"] = "image/png".into();
    logo["contentId"] = "logo@1".into();
    there.change_mail(&id, |mail| {
        mail["hasAttachments"] = true.into();
        mail["body"] =
            json!({"contentType": "html", "content": "<p>Hello</p><img src='cid:logo@1'><script>x()</script>"});
        mail["files"] = json!([
            attached("A1=", "fileAttachment", "../bill.pdf"),
            attached("A2=", "fileAttachment", "run.exe"),
            attached("A3=", "referenceAttachment", "shared.docx"),
            logo,
            attached("A5=", "itemAttachment", "Other mail"),
            attached("A6=", "fileAttachment", "secret.pdf"),
        ]);
    });
    there.trick("A6%3D/", Trick::Answer(403, "", json!({})));
    let said = bench.check().await;
    let run = &bench.started()[0];
    let files: Vec<String> = serde_json::from_str(&run["mailFiles"]).unwrap();
    assert_eq!(files.len(), 2, "{said} {files:?}");
    assert!(files[0].ends_with("watched/bill.pdf") && files[1].ends_with("Other mail.eml"));
    assert_eq!(std::fs::read(&files[0]).unwrap(), b"PDF");
    assert_eq!(run["mailText"], "Hello");
    let told = bench.inbox().join("\n");
    assert!(
        told.contains("run.exe") && told.contains("shared.docx (it is only a link"),
        "{told}"
    );
    // The folder is deleted.
    bench.finished_long_ago("run-1");
    there.world().folders.retain(|one| one["id"] != "F-orders=");
    assert!(bench
        .check()
        .await
        .contains("folder of this mailbox is gone"));
}

#[tokio::test]
async fn a_photo_of_a_phone_is_a_file_of_the_mail() {
    let (there, bench) = bench("mailFiles", |watcher| watcher.start_with_newest = true);
    let folder = bench.dir.path().join("watched");
    bench.save(|watcher| watcher.repo_dir = folder.to_string_lossy().into());
    // Microsoft says that such a mail has no attachments.
    let photo = |name: &str, id: &str| json!({"@odata.type": "#microsoft.graph.fileAttachment", "id": format!("{id}="), "name": name, "contentType": "image/jpeg", "size": 3, "isInline": true, "contentId": id, "bytes": "PDF"});
    let id = there.mail("F-inbox=", "Receipt", 50);
    there.change_mail(&id, |mail| {
        mail["body"] = json!({"contentType": "html", "content": "<img src='cid:B1'>"});
        mail["files"] = json!([photo("IMG_1.jpg", "A1"), photo("logo.jpg", "B1")]);
    });
    let said = bench.check().await;
    let run = &bench.started()[0];
    let files: Vec<String> = serde_json::from_str(&run["mailFiles"]).unwrap();
    assert_eq!(files.len(), 1, "{said} {files:?}");
    assert!(files[0].ends_with("watched/IMG_1.jpg"));
}

#[tokio::test]
async fn a_refused_start_and_a_revoked_access_keep_the_mail() {
    let (there, bench) = bench("mailSubject", |_| {});
    bench.check().await;
    there.mail("F-inbox=", "New", 1);
    bench.refuse(true);
    assert!(bench.check().await.contains("refused"));
    bench.refuse(false);
    there.world().renewals.clear();
    there.world().passes.clear();
    assert!(bench.check().await.contains("sign in again"));
    let account = bench.watcher().mailbox.unwrap().account;
    there.world().renewals.push(kept(&account).unwrap());
    bench.check().await;
    assert_eq!(bench.values("mailSubject"), ["New"]);
}

#[tokio::test]
async fn trying_it_shows_the_newest_mails_and_starts_nothing() {
    let (there, bench) = bench("mailSubject", |_| {});
    for number in 1..=4 {
        there.mail("F-inbox=", &format!("M{number}"), 100 - number);
    }
    let look = crate::watch_web::look(&bench.db, &bench.watcher())
        .await
        .unwrap();
    assert_eq!(look.text, "Signed in.");
    assert_eq!(look.items[0], "Ben (ben@example.org): M4");
    assert_eq!(look.items.len(), 3);
    assert!(bench.started().is_empty());
}

#[test]
fn every_id_is_safe_in_a_workflow() {
    let cases = shared();
    for id in cases["ids"].as_array().unwrap() {
        let id = id.as_str().unwrap();
        assert!(is_id(id));
        for name in ["mailId", "mailThread", "mailAccount"] {
            assert!(crate::watch::safe_event_value(name, id), "{id}");
        }
    }
    for id in cases["badIds"].as_array().unwrap() {
        assert!(!is_id(id.as_str().unwrap()), "{id}");
    }
    // Words of a mail may hold this, its ids may not.
    for (name, safe) in [("mailText", true), ("mailId", false), ("mailThread", false)] {
        assert_eq!(crate::watch::safe_event_value(name, "a; b"), safe, "{name}");
    }
}

/// The interface reads the same cases (`outlook.test.ts`).
fn shared() -> Value {
    serde_json::from_str(include_str!("../../../../src/test/outlook.json")).unwrap()
}

#[test]
fn the_interface_and_the_core_say_the_same_problems() {
    let cases = shared();
    for case in cases["apps"].as_array().unwrap() {
        let app: App = serde_json::from_value(case[0].clone()).unwrap();
        assert_eq!(app.problem(), case[1].as_str(), "{case}");
    }
    for case in cases["drafts"].as_array().unwrap() {
        let config: crate::workflow::NodeConfig = serde_json::from_value(case[0].clone()).unwrap();
        let said = config.draft.as_ref().unwrap().problems(&config);
        assert_eq!(serde_json::json!(said), case[1], "{case}");
    }
}

// -- Drafts --------------------------------------------------------------------------------

/// Umlauts, emoji, right-to-left, and what looks like HTML or a variable.
const TEXT: &str =
    "Grüße aus Köln 🙂👩‍💻\n\nمرحبا، شكراً لك. שלום\n\n<b>5 &lt; 6</b> & \"so\" {{not.a.variable}}";

#[tokio::test]
async fn a_draft_lands_in_the_thread_with_its_text_as_it_is() {
    let (there, db, account) = connected();
    there.mail("F-inbox=", "Other", 60);
    let id = there.mail("F-inbox=", "Question", 50);
    let thread = mail_to_answer(&db, &account, &id).await.unwrap().thread;
    let draft = create_reply_draft(&db, &account, &id, TEXT, false, &GO)
        .await
        .unwrap();
    assert_eq!(
        (draft.thread.as_str(), thread.as_str()),
        ("AAQkT2=", "AAQkT2=")
    );
    assert_eq!(draft.to, ["ben@example.org"]);
    assert_eq!(draft.subject, "RE: Question");
    assert!(draft.link.starts_with("https://outlook.example/"));
    let sent = &there.asked("createReply")[0];
    let body: Value = serde_json::from_str(&sent.body).unwrap();
    assert_eq!(
        body,
        json!({"message": {"body": {"contentType": "text", "content": TEXT}}})
    );
    // Reopened: waiting, changed, sent, gone.
    let now = async || open_draft(&db, &account, &draft.id, TEXT).await.unwrap();
    assert_eq!(now().await.state, DraftState::Waiting);
    there.change_mail(&draft.id, |mail| mail["body"]["content"] = "Mine".into());
    assert_eq!(now().await.state, DraftState::Changed);
    there.change_mail(&draft.id, |mail| mail["isDraft"] = false.into());
    assert_eq!(now().await.state, DraftState::Sent);
    there.world().mails.pop();
    assert_eq!(
        now().await,
        DraftNow {
            state: DraftState::Gone,
            draft: None
        }
    );
    let all = create_reply_draft(&db, &account, &id, "Hi", true, &GO)
        .await
        .unwrap();
    assert_eq!(all.to, ["ben@example.org", "eve@example.org"]);
    // Never anything that sends.
    assert!(there.asked("send").is_empty());
}

#[tokio::test]
async fn a_lost_answer_is_unknown_and_the_draft_is_found_once() {
    let (there, db, account) = connected();
    let id = there.mail("F-inbox=", "Question", 50);
    let answered = mail_to_answer(&db, &account, &id).await.unwrap();
    let thread = answered.thread.clone();
    let find = async |text: &str, since| {
        find_reply_draft(
            &db,
            &account,
            &answered,
            false,
            text,
            since,
            &HashSet::new(),
        )
        .await
        .unwrap()
    };
    let long_ago = Utc::now() - chrono::Duration::hours(1);
    assert_eq!(find(TEXT, long_ago).await, Found::Nowhere);
    for trick in [Trick::DoAndHangUp, Trick::DoAndFail(503)] {
        let began = Utc::now();
        let before = there.drafts().len();
        there.trick("POST /v1.0/me", trick);
        let lost = create_reply_draft(&db, &account, &id, TEXT, false, &GO).await;
        assert!(matches!(lost, Err(Problem::Unknown(_))), "{lost:?}");
        assert_eq!(there.drafts().len(), before + 1, "never written twice");
        let Found::Here(found) = find(TEXT, began).await else {
            panic!("the draft is there");
        };
        assert_eq!(found.thread, thread);
        // Another text, or one from before, is not it.
        assert!(matches!(find("Other", began).await, Found::CannotSay(_)));
        let later = Utc::now() + chrono::Duration::seconds(30);
        assert!(matches!(find(TEXT, later).await, Found::CannotSay(_)));
        there.world().mails.retain(|mail| mail["isDraft"] != true);
    }
    // Changed, sent or quoted meanwhile: nobody may take it for not written.
    let written = create_reply_draft(&db, &account, &id, TEXT, false, &GO).await;
    let written = written.unwrap().id;
    for (is_draft, content) in [
        (true, format!("{TEXT}\r\n\r\nFrom: Ben\r\nAbout Question")),
        (false, "Something else".to_string()),
    ] {
        there.change_mail(&written, |mail| {
            mail["isDraft"] = is_draft.into();
            mail["body"]["content"] = content.into();
        });
        assert!(matches!(find(TEXT, long_ago).await, Found::CannotSay(_)));
    }
    // What somebody else wrote there meanwhile is no draft of ours.
    there.change_mail(&written, |mail| {
        mail["from"]["emailAddress"]["address"] = "ben@example.org".into();
    });
    assert_eq!(find(TEXT, long_ago).await, Found::Nowhere);
    there.world().mails.retain(|mail| mail["id"] != written);
    // Lost before it was written: only later it is sure.
    there.trick("POST /v1.0/me", Trick::Answer(500, "", json!({})));
    let lost = create_reply_draft(&db, &account, &id, TEXT, false, &GO).await;
    assert!(matches!(lost, Err(Problem::Unknown(_))));
    assert!(matches!(find(TEXT, Utc::now()).await, Found::CannotSay(_)));
    assert_eq!(find(TEXT, long_ago).await, Found::Nowhere);
}

#[tokio::test]
async fn an_answer_of_somebody_else_is_not_the_draft() {
    let (there, db, account) = connected();
    let id = there.mail("F-inbox=", "Question", 50);
    let answered = mail_to_answer(&db, &account, &id).await.unwrap();
    let thread = answered.thread.clone();
    let long_ago = Utc::now() - chrono::Duration::hours(1);
    let find = async || {
        find_reply_draft(
            &db,
            &account,
            &answered,
            false,
            "Thank you",
            long_ago,
            &HashSet::new(),
        )
        .await
        .unwrap()
    };
    // Ben writes the same words into the same conversation.
    let answer = there.mail("F-inbox=", "RE: Question", 10);
    there.change_mail(&answer, |mail| {
        mail["conversationId"] = thread.clone().into();
        mail["body"]["content"] = "Thank you".into();
    });
    assert_eq!(find().await, Found::Nowhere);
    // A draft with these words for somebody else is not certain either.
    let draft = create_reply_draft(&db, &account, &id, "Thank you", false, &GO);
    let draft = draft.await.unwrap();
    there.change_mail(&draft.id, |mail| {
        mail["toRecipients"] = json!([{"emailAddress": {"address": "eve@example.org"}}]);
    });
    assert!(matches!(find().await, Found::CannotSay(_)));
    there.change_mail(&draft.id, |mail| {
        mail["toRecipients"] = json!([{"emailAddress": {"address": "Ben@example.org"}}]);
    });
    assert!(matches!(find().await, Found::Here(_)));
    // The person sent it meanwhile.
    there.change_mail(&draft.id, |mail| mail["isDraft"] = false.into());
    assert!(matches!(find().await, Found::Here(_)));
}

#[tokio::test]
async fn only_one_draft_with_the_same_words_people_and_time_is_ours() {
    let (there, db, account) = connected();
    let id = there.mail("F-inbox=", "Question", 50);
    there.change_mail(&id, |mail| {
        mail["ccRecipients"] = json!([{"emailAddress": {"address": "cleo@example.org"}}]);
    });
    let answered = mail_to_answer(&db, &account, &id).await.unwrap();
    let began = Utc::now() - chrono::Duration::hours(1);
    let none = HashSet::new();
    let find = async |all: bool| {
        let found = find_reply_draft(&db, &account, &answered, all, "Thank you", began, &none);
        found.await.unwrap()
    };
    let write = async |all: bool| {
        let draft = create_reply_draft(&db, &account, &id, "Thank you", all, &GO);
        draft.await.unwrap().id
    };
    let own = write(true).await;
    assert!(matches!(find(true).await, Found::Here(draft) if draft.id == own));
    // The person wrote the same to Ben alone. The step writes to everybody.
    there.world().mails.retain(|mail| mail["id"] != own);
    let other = write(false).await;
    assert!(matches!(find(true).await, Found::CannotSay(_)));
    assert!(matches!(find(false).await, Found::Here(_)));
    // Another title is another mail.
    there.change_mail(&other, |mail| mail["subject"] = "RE: Another".into());
    assert!(matches!(find(false).await, Found::CannotSay(_)));
    there.change_mail(&other, |mail| mail["subject"] = "AW: Question".into());
    assert!(matches!(find(false).await, Found::Here(_)));
    // Two of them: nobody can tell which one it is.
    let second = write(false).await;
    assert!(matches!(find(false).await, Found::CannotSay(_)));
    there.world().mails.retain(|mail| mail["id"] != second);
    // Without a time it can be older or newer.
    there.change_mail(&other, |mail| mail["createdDateTime"] = Value::Null);
    assert!(matches!(find(false).await, Found::CannotSay(_)));
}

#[tokio::test]
async fn a_search_that_ends_early_never_says_that_nothing_is_there() {
    let (there, db, account) = connected();
    let id = there.mail("F-inbox=", "Question", 50);
    let answered = mail_to_answer(&db, &account, &id).await.unwrap();
    let long_ago = Utc::now() - chrono::Duration::hours(1);
    let find = async || {
        let found = find_reply_draft(
            &db,
            &account,
            &answered,
            false,
            TEXT,
            long_ago,
            &HashSet::new(),
        )
        .await;
        found.unwrap()
    };
    assert_eq!(find().await, Found::Nowhere);
    let port = SERVICES.lock().unwrap().as_ref().unwrap()[&there.client];
    let more = format!("http://127.0.0.1:{port}/v1.0/me/messages?$top=50&$skip=50");
    for (status, second) in [(404, json!({})), (410, json!({})), (200, json!({}))] {
        let first = json!({"value": [], "@odata.nextLink": more});
        there.trick("GET /v1.0/me/messages", Trick::Answer(200, "", first));
        there.trick("GET /v1.0/me/messages", Trick::Answer(status, "", second));
        let found = find().await;
        assert!(matches!(found, Found::CannotSay(_)), "{status} {found:?}");
    }
    // Not even a first page.
    there.trick("GET /v1.0/me/messages", Trick::Answer(404, "", json!({})));
    assert!(matches!(find().await, Found::CannotSay(_)));
}

#[tokio::test]
async fn a_clear_no_means_that_nothing_happened() {
    let (there, db, account) = connected();
    let id = there.mail("F-inbox=", "Question", 50);
    let write = async |mail: &str, text: &str, stop: bool| {
        create_reply_draft(&db, &account, mail, text, false, &AtomicBool::new(stop)).await
    };
    for (mail, text, stop) in [
        ("AAkGone", "Hi", false),
        ("../me", "Hi", false),
        (&id, " \n", false),
        (&id, &"x".repeat(MAX_TEXT + 1), false),
        (&id, "Hi", true),
    ] {
        let refused = write(mail, text, stop).await;
        assert!(matches!(refused, Err(Problem::Refused(_))), "{refused:?}");
    }
    there.trick(
        "createReply",
        Trick::Answer(
            403,
            "",
            json!({"error": {"code": "ErrorAccessDenied", "message": "No."}}),
        ),
    );
    let refused = write(&id, "Hi", false).await.unwrap_err();
    assert!(refused.text().contains("administrator"), "{refused}");
    assert!(there.drafts().is_empty());
    // After a pause, and after a new pass, it is written once.
    there.trick(
        "createReply",
        Trick::Answer(429, "Retry-After: 0\r\n", json!({})),
    );
    there.trick("createReply", Trick::Answer(401, "", json!({})));
    write(&id, "Hi", false).await.unwrap();
    assert_eq!(there.drafts().len(), 1);
    // Nobody is there at all.
    let gone = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let port = gone.local_addr().unwrap().port();
    drop(gone);
    let services = |port| {
        SERVICES
            .lock()
            .unwrap()
            .as_mut()
            .unwrap()
            .insert(there.client.clone(), port)
    };
    let real = services(port).unwrap();
    let refused = write(&id, "Hi", false).await;
    assert!(matches!(refused, Err(Problem::Refused(_))), "{refused:?}");
    services(real);
}

fn reply_step(account: &str) -> Value {
    step(
        "reply",
        "message",
        json!({
            "message": "{{input.list}}",
            "draft": {"account": account, "replyTo": "AAkALg1-_="},
        }),
    )
}

#[tokio::test]
async fn the_step_writes_a_draft_and_a_rehearsal_only_shows_it() {
    let (there, db, account) = connected();
    there.mail("F-inbox=", "Question", 50);
    let bench = crate::plain_steps_tests::Bench {
        db: Arc::clone(&db),
        cancel: Default::default(),
    };
    let wf = flow("w", vec![reply_step(&account)]);
    let status = bench.run(&wf, "r1", TEXT, json!({"rehearsal": true})).await;
    assert_eq!(
        status,
        RunStatus::Succeeded,
        "{:?}",
        bench.row("r1", "reply")
    );
    let about: Value = serde_json::from_str(&bench.row("r1", "reply").structured_json).unwrap();
    assert_eq!(
        about["rehearsed"],
        json!({
            "reason": "changes", "unknown": false, "text": TEXT,
            "what": "Write a draft of the reply into ada@example.com. Nothing is sent",
        })
    );
    assert!(there.asked("").is_empty(), "nothing was asked");

    let status = bench.run(&wf, "r2", TEXT, json!({})).await;
    let row = bench.row("r2", "reply");
    assert_eq!(status, RunStatus::Succeeded, "{row:?}");
    assert_eq!(row.stdout, TEXT);
    let about: Value = serde_json::from_str(&row.structured_json).unwrap();
    let draft = &about["message"]["draft"];
    assert_eq!(draft["account"], account);
    assert_eq!(draft["thread"], "AAQkT1=");
    assert!(draft["link"].as_str().unwrap().starts_with("https://"));
    assert!(draft["id"].is_string());
    let now = draft_of_run(&db, "r2", row.id).await.unwrap();
    assert_eq!(now.state, DraftState::Waiting);
    assert!(draft_of_run(&db, "r2", row.id + 100).await.is_err());

    // The answer gets lost: the step looks, and the draft is there once.
    there.trick("POST /v1.0/me", Trick::DoAndHangUp);
    let before = there.drafts().len();
    let status = bench.run(&wf, "r3", "Once", json!({})).await;
    let row = bench.row("r3", "reply");
    assert_eq!(status, RunStatus::Succeeded, "{row:?}");
    assert!(row.stderr.contains("the draft is there"));
    assert_eq!(there.drafts().len(), before + 1);

    // Nobody can say: it fails, says so and does not try again.
    there.trick("POST /v1.0/me", Trick::Answer(500, "", json!({})));
    let status = bench.run(&wf, "r4", "Never", json!({})).await;
    let row = bench.row("r4", "reply");
    assert_eq!(status, RunStatus::Failed);
    assert!(row.error.unwrap().contains("not known whether"));
    let about: Value = serde_json::from_str(&row.structured_json).unwrap();
    assert_eq!(about["message"]["draftUnknown"]["thread"], "AAQkT1=");
    assert_eq!(there.drafts().len(), before + 1);

    // Another mailbox, or none, stops the run before it starts.
    disconnect(&db, &account).await.unwrap();
    let refused = bench.engine().start_run(&wf, "r5", &HashMap::new());
    assert!(refused.unwrap_err().to_string().contains("not connected"));
}

#[tokio::test]
async fn a_draft_waits_for_the_exact_yes_and_is_never_written_twice() {
    use crate::actions::{Kind, Proof, State};
    use crate::sending_tests::{approve, asked, found, gate, go_on, lines};
    let (there, db, account) = connected();
    there.mail("F-inbox=", "Late arrival", 50);
    let bench = crate::plain_steps_tests::Bench {
        db: Arc::clone(&db),
        cancel: Default::default(),
    };
    let wf = flow("w", vec![gate(), reply_step(&account)]);
    let status = bench.run(&wf, "r1", TEXT, json!({})).await;
    assert_eq!(status, RunStatus::Paused);
    let (_, exact) = asked(&bench, "r1");
    let plan = &exact.actions[0];
    assert_eq!(plan.kind, Kind::Draft);
    assert_eq!(plan.content, TEXT);
    assert_eq!(plan.account, "ada@example.com");
    assert_eq!(
        plan.target,
        "Drafts of ada@example.com, as an answer to Ben <ben@example.org> on “Late arrival”"
    );
    assert!(plan.editable);
    assert!(there.drafts().is_empty(), "nothing before the yes");

    // The answer gets lost, and nobody can look afterwards either.
    let no = || Trick::Answer(403, "", json!({}));
    there.trick("createReply", Trick::DoAndHangUp);
    there.trick("messages?$top", no());
    there.trick("messages?$top", no());
    let words = crate::exact::Edit {
        node_id: "reply".into(),
        title: None,
        content: Some("Yes, until 22:00.".into()),
        fields: None,
    };
    approve(&bench, &wf, "r1", vec![words]).await;
    let row = bench.row("r1", "reply");
    assert_eq!(row.status, "failed", "{row:?}");
    assert_eq!(there.drafts().len(), 1);
    assert_eq!(lines(&bench)[0].state, State::Uncertain);

    // Going on finds it, so nothing is asked and nothing is written again.
    let status = go_on(&bench, "r1", "r2").await;
    assert_eq!(status, RunStatus::Succeeded);
    let passed = bench.row("r2", "gate");
    assert_eq!(passed.status, "approved");
    let exact = crate::exact::exact_in(&passed.structured_json).unwrap();
    assert_eq!(exact.actions[0].content, "Yes, until 22:00.");
    assert_eq!(found(&exact), [crate::exact::Found::There]);
    let row = bench.row("r2", "reply");
    assert_eq!(row.status, "succeeded", "{row:?}");
    assert!(row.stderr.contains("already did this"), "{}", row.stderr);
    assert_eq!(there.drafts().len(), 1);
    let line = &lines(&bench)[0];
    assert_eq!((line.state, line.proof), (State::Confirmed, Proof::Found));
    assert!(line.url.starts_with("https://"));
    let now = draft_of_run(&db, "r2", row.id).await.unwrap();
    assert_eq!(now.state, DraftState::Waiting);

    // The mail is gone before the yes: nothing to answer, so it cannot be prepared.
    there.world().mails.retain(|mail| mail["isDraft"] == true);
    bench.run(&wf, "r3", TEXT, json!({})).await;
    let (_, exact) = asked(&bench, "r3");
    assert!(exact.blocked.unwrap().contains("not in the mailbox"));
}
