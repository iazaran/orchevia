//! A small relay on this computer, for tests of what the desktop sends and
//! when. It answers the device routes and can open the live socket.
use super::super::*;
use futures_util::{FutureExt, SinkExt, StreamExt};
use orchevia_core::db::RunStatus;
use std::{cell::Cell, collections::BTreeMap, sync::Mutex as Lock};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::{TcpListener, TcpStream},
    sync::mpsc::{unbounded_channel, UnboundedSender},
};
use tokio_tungstenite::tungstenite::{
    handshake::server::{Request, Response},
    Message,
};

thread_local! {
    // Every test runs on its own thread, so each can have its own relay.
    static ORIGIN: Cell<Option<&'static str>> = const { Cell::new(None) };
}
pub(in crate::connection) fn origin() -> Option<&'static str> {
    ORIGIN.with(Cell::get)
}
pub(in crate::connection) fn use_origin(url: String) {
    ORIGIN.with(|c| c.set(Some(Box::leak(url.into_boxed_str()))));
}

/// Take a request, but never answer it.
const HANG: u16 = 0;
#[derive(Default)]
struct Shared {
    requests: Vec<String>,
    /// Status codes to answer instead, by route.
    refusals: BTreeMap<String, u16>,
    /// How far this computer's clock is ahead of the relay's, in
    /// milliseconds. Sends the relay's time in the `Date` header.
    ahead: Option<i64>,
    drafts: BTreeMap<String, Value>,
    /// Store the next draft, but lose the answer.
    lose_answer: bool,
    /// Encrypted reports by link id.
    reports: BTreeMap<String, String>,
    /// What the web lets this computer share, if not everything.
    allowed: Option<Scope>,
    appearance: Value,
    /// Time before each answer.
    delay: Duration,
    /// Send one byte of an answer each second, and no more than this many.
    slow: Option<usize>,
    /// Address and protocols of each live connection.
    handshakes: Vec<(String, String)>,
    socket: Option<UnboundedSender<Message>>,
    pings: u32,
    /// Stop answering `ping`, like a network that went away.
    silent: bool,
    /// What this computer sent to browsers over the live connection.
    answers: Vec<String>,
}
#[derive(Clone, Default)]
pub(in crate::connection) struct Relay(Arc<Lock<Shared>>);
impl Relay {
    pub async fn start() -> Self {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        use_origin(format!("http://{}", listener.local_addr().unwrap()));
        let relay = Self::default();
        let server = relay.clone();
        tokio::spawn(async move {
            while let Ok((stream, _)) = listener.accept().await {
                tokio::spawn(server.clone().serve(stream));
            }
        });
        relay
    }
    /// Requests since the last call, by route.
    pub fn take(&self) -> Vec<String> {
        std::mem::take(&mut self.0.lock().unwrap().requests)
    }
    pub fn refuse(&self, route: &str, status: u16) {
        self.0.lock().unwrap().refusals.insert(route.into(), status);
    }
    pub fn recover(&self) {
        self.0.lock().unwrap().refusals.clear();
    }
    pub fn reports(&self) -> BTreeMap<String, String> {
        self.0.lock().unwrap().reports.clone()
    }
    fn allow(&self, allowed: Scope) {
        self.0.lock().unwrap().allowed = Some(allowed);
    }
    pub fn set_ahead(&self, ahead: i64) {
        self.0.lock().unwrap().ahead = Some(ahead);
    }
    fn say(&self, text: &str) {
        let shared = self.0.lock().unwrap();
        let socket = shared.socket.as_ref().expect("no live socket");
        socket.send(Message::text(text)).unwrap();
    }
    fn hang_up(&self) {
        self.0.lock().unwrap().socket = None;
    }
    async fn serve(self, mut stream: TcpStream) {
        let mut head = [0; 64];
        while stream.peek(&mut head).await.unwrap_or(0) < head.len() {
            tokio::task::yield_now().await;
        }
        if head.starts_with(b"GET ") {
            return self.live(stream).await;
        }
        let mut data = vec![];
        let end = loop {
            if let Some(at) = data.windows(4).position(|w| w == b"\r\n\r\n") {
                break at + 4;
            }
            let mut chunk = [0; 4096];
            let count = stream.read(&mut chunk).await.unwrap();
            assert!(count > 0, "incomplete request");
            data.extend_from_slice(&chunk[..count]);
        };
        let head = String::from_utf8(data[..end].to_vec()).unwrap();
        let length: usize = head
            .lines()
            .find_map(|l| {
                l.to_lowercase()
                    .strip_prefix("content-length: ")?
                    .parse()
                    .ok()
            })
            .unwrap_or(0);
        while data.len() < end + length {
            let mut chunk = [0; 4096];
            let count = stream.read(&mut chunk).await.unwrap();
            data.extend_from_slice(&chunk[..count]);
        }
        let route = head.split(' ').nth(1).unwrap().rsplit('/').next().unwrap();
        let body = serde_json::from_slice(&data[end..]).unwrap();
        let ahead = self.0.lock().unwrap().ahead;
        let now = Utc::now() - chrono::Duration::milliseconds(ahead.unwrap_or(0));
        let date = ahead.map_or(String::new(), |_| {
            now.format("Date: %a, %d %b %Y %H:%M:%S GMT\r\n")
                .to_string()
        });
        let (status, answer) = self.answer(route, body, now.timestamp_millis());
        if status == HANG {
            return std::future::pending().await;
        }
        let (delay, slow) = {
            let shared = self.0.lock().unwrap();
            (shared.delay, shared.slow)
        };
        tokio::time::sleep(delay).await;
        let head = format!(
            "HTTP/1.1 {status} Test\r\nContent-Type: application/json\r\n{date}Content-Length: {}\r\nConnection: close\r\n\r\n",
            answer.len()
        );
        let Some(most) = slow else {
            let _ = stream.write_all((head + &answer).as_bytes()).await;
            return;
        };
        stream.write_all(head.as_bytes()).await.unwrap();
        for byte in answer.as_bytes().chunks(1).take(most) {
            tokio::time::sleep(Duration::from_secs(1)).await;
            let _ = stream.write_all(byte).await;
        }
        if most < answer.len() {
            std::future::pending::<()>().await;
        }
    }
    fn answer(&self, route: &str, body: Value, now: i64) -> (u16, String) {
        let mut shared = self.0.lock().unwrap();
        shared.requests.push(route.to_owned());
        if let Some(status) = shared.refusals.get(route) {
            return (*status, "{}".into());
        }
        let answer = match route {
            "policy" => json!({
                "allowed": shared.allowed.unwrap_or(Scope::ALL), "controls": true, "accountBrowsers": true,
                "appearance": shared.appearance,
            }),
            "appearance" => {
                shared.appearance = json!({
                    "theme": body["theme"], "collapsed": body["collapsed"],
                    "revision": body["revision"].as_u64().unwrap() + 1,
                });
                shared.appearance.clone()
            }
            "drafts" => {
                let id = body["draft"]["id"].as_str().unwrap().to_owned();
                let stored = shared.drafts.get(&id).cloned();
                if let Some(current) = stored.filter(|d| {
                    d["revision"] != body["draft"]["baseRevision"]
                        && d["graph"] != body["draft"]["graph"]
                }) {
                    return (409, json!({ "current": current }).to_string());
                }
                let draft = json!({
                    "id": id, "revision": body["draft"]["baseRevision"].as_u64().unwrap() + 1,
                    "updatedAt": 1, "deleted": false, "graph": body["draft"]["graph"],
                });
                shared.drafts.insert(id, draft.clone());
                if std::mem::take(&mut shared.lose_answer) {
                    return (502, "{}".into());
                }
                draft
            }
            "sync" => json!({
                "drafts": shared.drafts.values().collect::<Vec<_>>(), "requests": [],
            }),
            "mail" => json!({"messages": []}),
            "withdraw" => json!({"ok": true}),
            "share-report" => {
                let id = body["id"].as_str().unwrap().to_owned();
                shared
                    .reports
                    .insert(id, body["data"].as_str().unwrap().into());
                json!({"expires": now + body["days"].as_i64().unwrap() * 86_400_000})
            }
            "unshare-report" => {
                shared.reports.remove(body["id"].as_str().unwrap());
                json!({"ok": true})
            }
            "start" => json!({"id": "pc", "code": "abcdef012345", "expires": now + 300_000}),
            other => panic!("unexpected route {other}"),
        };
        (200, answer.to_string())
    }
    #[allow(clippy::result_large_err)] // The handshake callback's own type.
    async fn live(self, stream: TcpStream) {
        let relay = self.clone();
        let accept = move |request: &Request, mut response: Response| {
            let protocols = request.headers()["Sec-WebSocket-Protocol"]
                .to_str()
                .unwrap()
                .to_owned();
            relay
                .0
                .lock()
                .unwrap()
                .handshakes
                .push((request.uri().to_string(), protocols));
            response.headers_mut().insert(
                "Sec-WebSocket-Protocol",
                "orchevia.live.v1".parse().unwrap(),
            );
            Ok(response)
        };
        let mut socket = tokio_tungstenite::accept_hdr_async(stream, accept)
            .await
            .unwrap();
        let (sender, mut messages) = unbounded_channel();
        self.0.lock().unwrap().socket = Some(sender);
        loop {
            tokio::select! {
                message = messages.recv() => match message {
                    Some(message) => socket.send(message).await.unwrap(),
                    None => return drop(socket.close(None).await),
                },
                received = socket.next() => match received {
                    Some(Ok(Message::Text(text))) if text.as_str() == "ping" => {
                        let answer = {
                            let mut shared = self.0.lock().unwrap();
                            shared.pings += 1;
                            !shared.silent
                        };
                        if answer {
                            socket.send(Message::text("pong")).await.unwrap();
                        }
                    }
                    Some(Ok(Message::Text(text))) => {
                        self.0.lock().unwrap().answers.push(text.to_string());
                    }
                    Some(Ok(_)) => {}
                    _ => return,
                },
            }
        }
    }
}

/// A connected computer with Full workspace for signed-in browsers.
pub(in crate::connection) async fn connected(db: &SqliteDb) -> Connector {
    let connector = Connector::default();
    let mut session = connector.inner.lock().await;
    let secret = Arc::new(reports::generate().unwrap());
    let data = connected::State {
        device_id: "pc".into(),
        account: "owner@example.test".into(),
        browser_id: Some(browser::verification(&secret, "pc").unwrap()),
        account_access: Some("grant".into()),
        allowed: Some(Scope::ALL),
        automatic: Some(Automatic {
            scope: Scope::ALL,
            only: None,
        }),
        since: 1,
        ..Default::default()
    };
    session.update(db, data).unwrap();
    session.browser = Some(secret);
    session.roster = Some(Arc::new(members::Roster::new("grant".into())));
    session.active = Some(Arc::new("token".into()));
    session.controls_available = true;
    session.account_browsers = true;
    drop(session);
    connector
}

pub(in crate::connection) fn sample(db: &SqliteDb) -> orchevia_core::Workflow {
    let graph: connected::Graph = serde_json::from_str(include_str!(
        "../../../../crates/core/src/connected/decision.json"
    ))
    .unwrap();
    let workflow = graph.local_copy().unwrap();
    db.upsert_workflow(&workflow).unwrap();
    workflow
}

/// Run the sync loop's checks over a span of time, starting at the last sync,
/// without waiting for it. Returns the requests the relay received.
async fn pass_time(connector: &Connector, db: &SqliteDb, relay: &Relay, span: u64) -> Vec<String> {
    relay.take();
    let last = connector
        .inner
        .lock()
        .await
        .accepted
        .as_ref()
        .map(|a| (a.at, a.clock));
    let (start, clock) = last.unwrap_or_else(|| (std::time::Instant::now(), wall()));
    let mut passed = Duration::ZERO;
    let mut sent = vec![];
    while passed < Duration::from_secs(span) {
        let (now, clock) = (start + passed, clock + passed.as_millis() as i64);
        if connector.inner.lock().await.due(db, now, clock) {
            connector.tick(db).await;
            sent.append(&mut relay.take());
            if let Some(last) = &mut connector.inner.lock().await.accepted {
                (last.at, last.clock) = (now, clock);
            }
        }
        passed += connector.inner.lock().await.poll_delay();
    }
    sent
}
fn wall() -> i64 {
    Utc::now().timestamp_millis()
}
fn count(requests: &[String], route: &str) -> usize {
    requests.iter().filter(|r| *r == route).count()
}
async fn open(connector: &Connector, idle: Option<&str>) {
    let mut session = connector.inner.lock().await;
    session.live = Some("grant".into());
    session.idle = None;
    drop(session);
    if let Some(text) = idle {
        let hint = pace::Hint::parse(text).unwrap();
        connector.live_hint(hint).await;
    }
}
/// Sync until nothing new is left to send.
async fn settle(connector: &Connector, db: &SqliteDb) {
    for _ in 0..5 {
        if !connector
            .inner
            .lock()
            .await
            .due(db, std::time::Instant::now(), wall())
        {
            return;
        }
        connector.tick(db).await;
    }
    panic!("an unchanged computer keeps syncing");
}

#[tokio::test]
async fn an_unchanged_computer_syncs_once_per_announced_idle_period() {
    let relay = Relay::start().await;
    let db = SqliteDb::open_in_memory().unwrap();
    sample(&db);
    let connector = connected(&db).await;
    connector.tick(&db).await;
    assert_eq!(connector.inner.lock().await.issue, None);

    // A network that blocks the socket is no reason to ask all the time. With a
    // relay that never announces a period, every check contacts it as in 1.0.2.
    connector.inner.lock().await.stirred = None;
    settle(&connector, &db).await;
    let sent = pass_time(&connector, &db, &relay, 3600).await;
    assert!((85..=120).contains(&count(&sent, "sync")), "{sent:?}");
    assert_eq!(count(&sent, "policy"), count(&sent, "sync"));
    open(&connector, None).await;
    let sent = pass_time(&connector, &db, &relay, 3600).await;
    assert_eq!((count(&sent, "policy"), count(&sent, "sync")), (240, 240));

    open(&connector, Some("idle:300")).await;
    settle(&connector, &db).await;
    let sent = pass_time(&connector, &db, &relay, 299).await;
    assert_eq!(sent, Vec::<String>::new());
    let view = connector.view(&db, None).await.unwrap();
    assert!(view.up_to_date_at.unwrap() >= view.workspace.last_sync.unwrap());
    let sent = pass_time(&connector, &db, &relay, 3600).await;
    assert!((9..=12).contains(&count(&sent, "sync")), "{sent:?}");
    assert_eq!(count(&sent, "policy"), count(&sent, "sync"));
    assert_eq!(sent.len(), 2 * count(&sent, "sync"));
    connector
        .live_hint(pace::Hint::parse("idle:600").unwrap())
        .await;
    let sent = pass_time(&connector, &db, &relay, 7200).await;
    assert!((9..=12).contains(&count(&sent, "sync")), "{sent:?}");

    // Losing the socket restores the pace without one: a check here every five
    // seconds, and the relay is asked when there is something to say. A new
    // socket has to announce the period again.
    assert!(connector.live_closed().await);
    assert_eq!(
        connector.inner.lock().await.poll_delay(),
        Duration::from_secs(5)
    );
    let sent = pass_time(&connector, &db, &relay, 60).await;
    assert!((1..=4).contains(&count(&sent, "sync")), "{sent:?}");
    open(&connector, None).await;
    let sent = pass_time(&connector, &db, &relay, 60).await;
    assert_eq!(count(&sent, "sync"), 4);
}

#[tokio::test]
async fn a_local_change_or_hint_syncs_at_the_next_check_and_only_once() {
    let relay = Relay::start().await;
    let db = SqliteDb::open_in_memory().unwrap();
    let mut workflow = sample(&db);
    let connector = connected(&db).await;
    connector.tick(&db).await;
    open(&connector, Some("idle:300")).await;
    settle(&connector, &db).await;
    let quiet = Vec::<String>::new();
    assert_eq!(pass_time(&connector, &db, &relay, 120).await, quiet);

    // A saved edit uploads its outline once.
    workflow.name = "Renamed locally".into();
    db.upsert_workflow(&workflow).unwrap();
    let sent = pass_time(&connector, &db, &relay, 120).await;
    assert_eq!(sent, ["policy", "drafts", "sync"]);

    // So does a change the web only learns through the policy request.
    db.set_setting("ui.theme", "light").unwrap();
    let sent = pass_time(&connector, &db, &relay, 120).await;
    assert_eq!(sent, ["policy", "appearance", "sync"]);

    // A run is a change when it starts, and again when it ends.
    db.create_run("run", &workflow.id, &Default::default())
        .unwrap();
    let sent = pass_time(&connector, &db, &relay, 120).await;
    assert_eq!(sent, ["policy", "sync"]);
    db.finish_run("run", RunStatus::Succeeded).unwrap();
    let sent = pass_time(&connector, &db, &relay, 120).await;
    assert_eq!(sent, ["policy", "sync"]);

    // Several edits between two checks are one sync, never one each.
    for name in ["One", "Two", "Three"] {
        workflow.name = name.into();
        db.upsert_workflow(&workflow).unwrap();
    }
    let sent = pass_time(&connector, &db, &relay, 120).await;
    assert_eq!(count(&sent, "sync"), 1, "{sent:?}");

    connector.live_hint(pace::Hint::Sync).await;
    let sent = pass_time(&connector, &db, &relay, 120).await;
    assert_eq!(sent, ["policy", "sync"]);
}

#[tokio::test]
async fn work_that_needs_fresh_syncs_keeps_the_usual_pace() {
    let _relay = Relay::start().await;
    let db = SqliteDb::open_in_memory().unwrap();
    sample(&db);
    let connector = connected(&db).await;
    connector.tick(&db).await;
    open(&connector, Some("idle:600")).await;
    settle(&connector, &db).await;
    let (now, clock) = (std::time::Instant::now(), wall());

    // A shared check runs only with a challenge from the last seconds.
    let mut session = connector.inner.lock().await;
    let quiet = session.data.clone().unwrap();
    let mut data = quiet.clone();
    data.links[0].grant.can_check = true;
    session.data = Some(data);
    drop(session);
    for _ in 0..3 {
        connector.tick(&db).await;
        assert!(connector.inner.lock().await.due(&db, now, clock));
    }

    // So do limited remote controls, and a browser waiting to be confirmed.
    let mut session = connector.inner.lock().await;
    session.data = Some(quiet);
    drop(session);
    settle(&connector, &db).await;
    let mut session = connector.inner.lock().await;
    let mut data = session.data.clone().unwrap();
    let id = data.links[0].local_id.clone();
    data.starts.insert(id, (String::new(), String::new()));
    // Not next to full access: there the level of the browser decides.
    let quiet = session.data.replace(data.clone());
    assert!(!session.due(&db, now, clock));
    data.account_access = None;
    data.workspace_access = None;
    session.data = Some(data);
    assert!(session.due(&db, now, clock));
    session.data = quiet;
    assert!(!session.due(&db, now, clock));
    session.pending = Some(Offer {
        key: Arc::default(),
        offer: Invitation {
            id: "next".into(),
            code: "ABCDEF012345".into(),
            expires: i64::MAX,
        },
        claim: None,
        private: None,
        browser: None,
        controls: false,
    });
    assert!(session.due(&db, now, clock));
    assert_eq!(session.poll_delay(), Duration::from_secs(3));
}

/// Wait until the relay or the connector reaches a state.
async fn until(what: &str, mut done: impl FnMut() -> bool) {
    for _ in 0..1000 {
        if done() {
            return;
        }
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    panic!("waited too long for {what}");
}
type LiveTask = tokio::task::JoinHandle<Result<()>>;
/// Open the live socket. Returns its task and the signal for new mail.
async fn go_live(
    connector: &Arc<Connector>,
    relay: &Relay,
    ping: Duration,
) -> (LiveTask, tokio::sync::mpsc::Receiver<()>) {
    let (wake, mail) = tokio::sync::mpsc::channel(1);
    let (local, url) = (connector.clone(), origin().unwrap().to_owned());
    let task = tokio::spawn(async move {
        use_origin(url);
        let refuse = || async { Err("Not here.".to_owned()) }.boxed();
        paired::live::connect(&local, &wake, ping, refuse).await
    });
    let relay = relay.clone();
    until("a live socket", || relay.0.lock().unwrap().socket.is_some()).await;
    (task, mail)
}
async fn channel(connector: &Connector) -> Channel {
    connector.inner.lock().await.channel()
}
async fn until_channel(connector: &Connector, expected: Channel) {
    for _ in 0..1000 {
        if channel(connector).await == expected {
            return;
        }
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    panic!("the socket never became {expected:?}");
}

#[tokio::test]
async fn the_live_socket_announces_idle_support_and_follows_hints() {
    let relay = Relay::start().await;
    let db = SqliteDb::open_in_memory().unwrap();
    let connector = Arc::new(connected(&db).await);
    connector.tick(&db).await;
    let minute = Duration::from_secs(60);
    let (task, mut mail) = go_live(&connector, &relay, minute).await;
    until_channel(&connector, Channel::Open).await;
    let (address, protocols) = relay.0.lock().unwrap().handshakes[0].clone();
    assert_eq!(address, "/api/device/live?idle=1");
    let parts: Vec<_> = protocols.split(", ").collect();
    assert_eq!(parts.len(), 2);
    assert_eq!(parts[0], "orchevia.live.v1");
    assert!(parts[1].starts_with("pc.grant."), "{protocols}");

    // Junk leaves the socket open and changes nothing. `wake` arrives after
    // it, so all of it was read.
    for text in ["idle:abc", "idle:", "later", "{}", "pong", "wake"] {
        relay.say(text);
    }
    mail.recv().await.unwrap();
    assert_eq!(channel(&connector).await, Channel::Open);
    assert!(!connector.inner.lock().await.changed);

    for (text, seconds) in [("idle:0", 60), ("idle:99999999", 900), ("idle:600", 600)] {
        relay.say(text);
        until_channel(&connector, Channel::Idle(Duration::from_secs(seconds))).await;
    }
    settle(&connector, &db).await;
    relay.say("sync");
    let nudged = tokio::time::timeout(Duration::from_secs(5), connector.nudge.notified()).await;
    assert!(nudged.is_ok());
    until("the change to be noticed", || {
        connector.inner.try_lock().is_ok_and(|s| s.changed)
    })
    .await;
    assert!(mail.try_recv().is_err(), "`sync` is not about mail");
    settle(&connector, &db).await;

    // A lost socket ends the long rest at once, without a new announcement
    // after the next connection.
    relay.hang_up();
    assert!(task.await.unwrap().is_err());
    assert_eq!(channel(&connector).await, Channel::Closed);
    let (now, clock) = (std::time::Instant::now(), wall());
    let later = (now + Duration::from_secs(40), clock + 40_000);
    assert!(connector.inner.lock().await.due(&db, later.0, later.1));
    let (task, _mail) = go_live(&connector, &relay, minute).await;
    until_channel(&connector, Channel::Open).await;
    assert!(connector.inner.lock().await.due(&db, now, clock));
    task.abort();
}

#[tokio::test]
async fn the_sync_loop_answers_a_hint_within_seconds_and_then_rests() {
    let relay = Relay::start().await;
    let db = Arc::new(SqliteDb::open_in_memory().unwrap());
    let connector = Arc::new(connected(&db).await);
    connector.tick(&db).await;
    let (socket, _mail) = go_live(&connector, &relay, pace::PING).await;
    relay.say("idle:600");
    until_channel(&connector, Channel::Idle(Duration::from_secs(600))).await;
    let (local, store, url) = (connector.clone(), db.clone(), origin().unwrap().to_owned());
    let syncing = tokio::spawn(async move {
        use_origin(url);
        local.run(store).await;
    });
    let synced = |relay: &Relay| count(&relay.0.lock().unwrap().requests, "sync");
    // Let the first round finish, then expect silence.
    tokio::time::sleep(Duration::from_secs(4)).await;
    relay.take();
    tokio::time::sleep(Duration::from_secs(2)).await;
    assert_eq!(relay.take(), Vec::<String>::new());
    // Hints in a burst become one sync, long before the 15 second check.
    for _ in 0..5 {
        relay.say("sync");
    }
    until("a sync", || synced(&relay) > 0).await;
    tokio::time::sleep(Duration::from_secs(4)).await;
    assert_eq!(relay.take(), ["policy", "sync"]);
    // Losing the socket after a long rest syncs at once too.
    if let Some(last) = &mut connector.inner.lock().await.accepted {
        last.at -= Duration::from_secs(60);
        last.clock -= 60_000;
    }
    relay.hang_up();
    until("a sync", || synced(&relay) > 0).await;
    syncing.abort();
    assert!(socket.await.unwrap().is_err());
}

#[tokio::test]
async fn a_read_that_waits_for_the_session_does_not_stop_the_connection() {
    let relay = Relay::start().await;
    let db = SqliteDb::open_in_memory().unwrap();
    let connector = Arc::new(connected(&db).await);
    let secret = reports::generate().unwrap();
    let roster = members::Roster::new("grant".into()).with("phone", secret);
    connector.inner.lock().await.roster = Some(Arc::new(roster));
    // The read starts, and asks for the session only when the test says so.
    let (started, mut start) = unbounded_channel();
    let go = Arc::new(tokio::sync::Notify::new());
    let (wake, _mail) = tokio::sync::mpsc::channel(1);
    let (local, url) = (connector.clone(), origin().unwrap().to_owned());
    let (reader, held) = (connector.clone(), go.clone());
    let task = tokio::spawn(async move {
        use_origin(url);
        let read = move || {
            let (reader, held, started) = (reader.clone(), held.clone(), started.clone());
            async move {
                started.send(()).unwrap();
                held.notified().await;
                Ok(json!(reader.inner.lock().await.generation))
            }
            .boxed()
        };
        paired::live::connect(&local, &wake, Duration::from_secs(60), read).await
    });
    let server = relay.clone();
    until("a live socket", move || {
        server.0.lock().unwrap().socket.is_some()
    })
    .await;
    until_channel(&connector, Channel::Open).await;
    let (_, protocols) = relay.0.lock().unwrap().handshakes[0].clone();
    let nonce = protocols.rsplit('.').next().unwrap().to_owned();
    relay.say(&paired::live::question(&connector, "phone", &nonce, "read").await);
    start.recv().await.unwrap();

    // A sync holds the session. First the read waits for it, then the
    // connection's own check, which runs every second.
    let session = connector.inner.lock().await;
    go.notify_one();
    tokio::time::sleep(Duration::from_millis(1500)).await;
    drop(session);
    let free = tokio::time::timeout(Duration::from_secs(3), connector.inner.lock()).await;
    assert!(free.is_ok(), "nobody can use the session any more");
    drop(free);
    until("the answer", || !relay.0.lock().unwrap().answers.is_empty()).await;
    assert!(!task.is_finished());
    task.abort();
}

#[tokio::test]
async fn an_idle_socket_without_a_pong_is_closed() {
    let relay = Relay::start().await;
    let db = SqliteDb::open_in_memory().unwrap();
    let connector = Arc::new(connected(&db).await);
    let second = Duration::from_secs(1);
    let pings = |relay: &Relay| relay.0.lock().unwrap().pings;

    // An older relay never announces a period, so it never gets a `ping`.
    let (task, _mail) = go_live(&connector, &relay, second).await;
    tokio::time::sleep(3 * second).await;
    assert_eq!(pings(&relay), 0);
    assert!(!task.is_finished());

    // Answered pings keep the socket.
    relay.say("idle:600");
    let server = relay.clone();
    until("three pings", move || pings(&server) >= 3).await;
    assert!(!task.is_finished());

    // A relay that no longer answers is gone within one more period.
    relay.0.lock().unwrap().silent = true;
    let ended = tokio::time::timeout(5 * second, task).await;
    assert!(ended.expect("still open").unwrap().is_err());
    assert_eq!(channel(&connector).await, Channel::Closed);
}

#[tokio::test]
async fn an_unreachable_relay_is_asked_less_often_until_it_answers() {
    let relay = Relay::start().await;
    let db = SqliteDb::open_in_memory().unwrap();
    let connector = connected(&db).await;
    connector.tick(&db).await;
    let mut waits = vec![];
    for status in [500, 500, 500, 500, 500, 429, 429] {
        relay.refuse("sync", status);
        connector.tick(&db).await;
        waits.push(connector.inner.lock().await.poll_delay().as_secs());
    }
    assert_eq!(waits, [10, 20, 40, 60, 60, 300, 300]);
    relay.recover();
    connector.tick(&db).await;
    assert_eq!(connector.inner.lock().await.poll_delay().as_secs(), 5);
}

#[tokio::test]
async fn hints_do_not_shorten_a_break_that_the_relay_asked_for() {
    let relay = Relay::start().await;
    let db = SqliteDb::open_in_memory().unwrap();
    let id = sample(&db).id;
    let connector = connected(&db).await;
    open(&connector, Some("idle:600")).await;
    settle(&connector, &db).await;
    relay.refuse("sync", 429);
    connector
        .live_hint(pace::Hint::parse("sync").unwrap())
        .await;
    for _ in 0..7 {
        connector.tick(&db).await;
    }
    relay.take();
    // A local run starts without asking. More hints and a new live socket
    // arrive during the break.
    connector.before_start(&db, &id).await.unwrap();
    assert_eq!(relay.take(), Vec::<String>::new());
    connector
        .live_hint(pace::Hint::parse("sync").unwrap())
        .await;
    open(&connector, Some("idle:600")).await;
    let (now, clock) = (std::time::Instant::now(), wall());
    let mut session = connector.inner.lock().await;
    assert!(!session.due(&db, now, clock));
    assert!(!session.due(&db, now + Duration::from_secs(290), clock + 290_000));
    assert!(session.due(&db, now + Duration::from_secs(301), clock + 301_000));
    drop(session);
    // An answer ends the break.
    relay.recover();
    connector.tick(&db).await;
    connector
        .live_hint(pace::Hint::parse("sync").unwrap())
        .await;
    let mut session = connector.inner.lock().await;
    assert!(session.due(&db, std::time::Instant::now(), wall()));
}

#[tokio::test]
async fn withdrawn_access_ends_at_once_even_when_the_sync_fails() {
    let relay = Relay::start().await;
    let db = SqliteDb::open_in_memory().unwrap();
    sample(&db);
    let connector = connected(&db).await;
    connector.tick(&db).await;
    let stored = || connected::State::load(&db).unwrap();
    assert!(stored().account_access.is_some());
    let allowed = Scope {
        preferences: false,
        ..Scope::ALL
    };
    relay.allow(allowed);
    relay.refuse("sync", 500);
    connector.tick(&db).await;
    let mut session = connector.inner.lock().await;
    assert_eq!(session.read(&db).unwrap().account_access, None);
    assert!(session.roster.is_none());
    assert!(session.active.is_some(), "still connected");
    assert!(session.due(&db, std::time::Instant::now(), wall()));
    drop(session);
    assert_eq!(stored().account_access, None);
    // Limited sharing continues.
    relay.recover();
    relay.take();
    connector.tick(&db).await;
    assert_eq!(relay.take().last().unwrap(), "sync");
    assert_eq!(stored().allowed, Some(allowed));
    assert_eq!(connector.inner.lock().await.issue, None);
}

#[tokio::test]
async fn withdrawn_access_ends_during_another_action_but_not_after_a_new_pairing() {
    let relay = Relay::start().await;
    let db = SqliteDb::open_in_memory().unwrap();
    sample(&db);
    let connector = connected(&db).await;
    connector.tick(&db).await;
    relay.allow(Scope::NONE);
    relay.0.lock().unwrap().delay = Duration::from_millis(200);
    let meanwhile = |key: Option<Arc<String>>| {
        let connector = &connector;
        async move {
            tokio::time::sleep(Duration::from_millis(50)).await;
            let mut session = connector.inner.lock().await;
            session.generation += 1;
            if key.is_some() {
                session.active = key;
            }
        }
    };
    let shares = || async {
        let mut session = connector.inner.lock().await;
        session.read(&db).unwrap().account_access.is_some()
    };
    // An answer for the previous pairing says nothing about this one.
    let previous = connector.inner.lock().await.active.clone();
    tokio::join!(
        connector.tick(&db),
        meanwhile(Some(Arc::new("new".repeat(20))))
    );
    assert!(shares().await);
    connector.inner.lock().await.active = previous;
    tokio::join!(connector.tick(&db), meanwhile(None));
    assert!(!shares().await);
    let session = connector.inner.lock().await;
    assert!(session.controls.is_none() && !session.controls_available);
    assert!(session.active.is_some(), "still connected");
}

#[tokio::test]
async fn a_break_holds_for_waiting_runs_other_failures_and_appearance() {
    let relay = Relay::start().await;
    let db = SqliteDb::open_in_memory().unwrap();
    let id = sample(&db).id;
    let connector = connected(&db).await;
    connector.tick(&db).await;
    // A run that waits for the sync which starts the break does not ask again.
    relay.refuse("policy", 429);
    relay.0.lock().unwrap().delay = Duration::from_millis(200);
    relay.take();
    let (_, started) = tokio::join!(connector.tick(&db), async {
        tokio::time::sleep(Duration::from_millis(50)).await;
        connector.before_start(&db, &id).await
    });
    started.unwrap();
    assert_eq!(relay.take(), ["policy"]);
    relay.0.lock().unwrap().delay = Duration::ZERO;

    // A run from a browser still asks. Its failure keeps the break.
    relay.refuse("policy", 500);
    let until = connector.inner.lock().await.paused_until;
    assert!(connector.before_remote_start(&db, &id).await.is_err());
    let session = connector.inner.lock().await;
    assert_eq!(session.paused_until, until);
    assert!(session.limited);
    drop(session);

    // Refusing the appearance counts as well, and ends that sync.
    relay.recover();
    connector.inner.lock().await.paused_until = None;
    connector.tick(&db).await;
    assert_eq!(connector.inner.lock().await.paused_until, None);
    db.set_setting("ui.theme", "light").unwrap();
    relay.refuse("appearance", 429);
    relay.take();
    connector.tick(&db).await;
    assert_eq!(relay.take(), ["policy", "appearance"]);
    assert!(connector.inner.lock().await.paused_until.is_some());
}

#[tokio::test]
async fn only_a_request_from_the_person_opens_a_declined_prompt_again() {
    let _relay = Relay::start().await;
    let db = SqliteDb::open_in_memory().unwrap();
    let connector = connected(&db).await;
    let sync = |text: &str| serde_json::from_str::<Action>(text).unwrap();
    for (action, declined) in [
        (r#"{"type":"sync"}"#, true),
        (r#"{"type":"sync","unlock":false}"#, true),
        (r#"{"type":"sync","unlock":true}"#, false),
    ] {
        connector.inner.lock().await.declined = true;
        connector.act(&db, sync(action)).await.unwrap();
        assert_eq!(connector.inner.lock().await.declined, declined, "{action}");
    }
}

#[tokio::test]
async fn a_wrong_clock_is_explained_when_pairing_and_after_a_sync() {
    let relay = Relay::start().await;
    let db = SqliteDb::open_in_memory().unwrap();
    let start = || Action::Start {
        name: "Desk".into(),
    };
    for (ahead, text) in [
        (400_000, "about 7 minutes ahead"),
        (-3_600_000, "about 1 hour behind"),
    ] {
        relay.set_ahead(ahead);
        let error = Connector::default().act(&db, start()).await.err().unwrap();
        assert!(error.contains(text), "{error}");
        assert!(error.contains("automatic date and time"), "{error}");
    }
    relay.set_ahead(20_000);
    let view = Connector::default().act(&db, start()).await.unwrap();
    assert_eq!(view.code.as_deref(), Some("abcdef012345"));

    let connector = connected(&db).await;
    connector.tick(&db).await;
    assert_eq!(connector.inner.lock().await.issue, None);
    relay.set_ahead(-120_000);
    connector.tick(&db).await;
    let issue = connector.inner.lock().await.issue.clone().unwrap();
    assert!(issue.contains("about 2 minutes behind"), "{issue}");

    // Correcting the clock syncs at once instead of after the idle period,
    // and so does waking from sleep.
    open(&connector, Some("idle:600")).await;
    settle(&connector, &db).await;
    let (now, clock) = (std::time::Instant::now(), wall());
    let mut session = connector.inner.lock().await;
    assert!(!session.due(&db, now, clock));
    assert!(session.due(&db, now, clock + 120_000));
    drop(session);
    relay.set_ahead(0);
    connector.tick(&db).await;
    assert_eq!(connector.inner.lock().await.issue, None);
}

#[tokio::test]
async fn a_local_run_does_not_need_the_relay_but_a_known_conflict_stops_it() {
    let relay = Relay::start().await;
    let db = SqliteDb::open_in_memory().unwrap();
    let id = sample(&db).id;
    let connector = connected(&db).await;
    connector.tick(&db).await;
    let link = connector.inner.lock().await.read(&db).unwrap().links[0].clone();
    assert!(link.grant.can_edit && !link.suspended);
    let refused = |result: Result<()>| result.unwrap_err();
    connector.before_start(&db, &id).await.unwrap();
    connector.before_remote_start(&db, &id).await.unwrap();

    // The relay fails, refuses further requests or never answers.
    for status in [500, 429, HANG] {
        relay.refuse("sync", status);
        let started = std::time::Instant::now();
        connector.before_start(&db, &id).await.unwrap();
        assert!(started.elapsed() < Duration::from_secs(6), "{status}");
        let error = refused(connector.before_remote_start(&db, &id).await);
        assert!(error.contains("Cannot confirm"), "{error}");
        connector.inner.lock().await.paused_until = None;
    }
    // An interrupted sync is due again.
    assert!(connector.inner.lock().await.changed);
    relay.recover();

    // A newer online version that waits for review stops the run, with the
    // relay and without it.
    let shared = connector.inner.lock().await.read(&db).unwrap();
    let mut conflict = shared.clone();
    conflict.links[0].conflict = true;
    connector.inner.lock().await.update(&db, conflict).unwrap();
    for status in [None, Some(500)] {
        if let Some(status) = status {
            relay.refuse("sync", status);
        }
        let error = refused(connector.before_start(&db, &id).await);
        assert_eq!(refused(super::super::may_run_offline(&db, &id)), error);
        assert!(error.contains("conflicting workflow versions"), "{error}");
        assert!(connector.before_remote_start(&db, &id).await.is_err());
    }
    // Other workflows are not affected.
    connector.before_start(&db, "other").await.unwrap();
    super::super::may_run_offline(&db, "other").unwrap();

    // The conflict is recorded while the check waits for an answer that
    // never comes.
    connector
        .inner
        .lock()
        .await
        .update(&db, shared.clone())
        .unwrap();
    relay.refuse("sync", HANG);
    let (checked, ()) = tokio::join!(connector.before_start(&db, &id), async {
        tokio::time::sleep(Duration::from_millis(300)).await;
        let mut conflict = shared.clone();
        conflict.links[0].conflict = true;
        connector.inner.lock().await.update(&db, conflict).unwrap();
    });
    let error = refused(checked);
    assert!(error.contains("conflicting workflow versions"), "{error}");
    relay.recover();

    // Access was revoked on the web, or the credential store is locked.
    connector.inner.lock().await.update(&db, shared).unwrap();
    relay.refuse("policy", 401);
    connector.before_start(&db, &id).await.unwrap();
    assert!(connector.inner.lock().await.active.is_none());
    connector.before_start(&db, &id).await.unwrap();
    assert!(connector.before_remote_start(&db, &id).await.is_err());

    // Something else holds the session, such as an open system prompt.
    let session = connector.inner.lock().await;
    connector.before_start(&db, &id).await.unwrap();
    drop(session);
}

#[tokio::test]
async fn an_edit_after_a_lost_answer_is_no_conflict() {
    let relay = Relay::start().await;
    let db = SqliteDb::open_in_memory().unwrap();
    let mut workflow = sample(&db);
    let connector = connected(&db).await;
    connector.tick(&db).await;
    let link = |connector: &Session| connector.data.as_ref().unwrap().links[0].clone();
    let before = link(&*connector.inner.lock().await);

    // The service stores this one, but the network drops before it says so.
    let mut save = |name: &str| {
        workflow.name = name.into();
        db.upsert_workflow(&workflow).unwrap();
    };
    save("First edit");
    relay.0.lock().unwrap().lose_answer = true;
    connector.tick(&db).await;
    save("Second edit");
    connector.tick(&db).await;
    let after = link(&*connector.inner.lock().await);
    assert!(!after.conflict && !after.suspended, "{after:?}");
    connector.tick(&db).await;
    let after = link(&*connector.inner.lock().await);
    assert_eq!(after.grant.revision, before.grant.revision + 2);
    assert!(!after.pending && !after.conflict);
    let online = relay.0.lock().unwrap().drafts[&after.grant.id].clone();
    assert_eq!(online["graph"]["name"], "Second edit");

    // Somebody else's version is still a conflict, also when the answer to an
    // upload got lost.
    save("Third edit");
    relay.0.lock().unwrap().lose_answer = true;
    connector.tick(&db).await;
    let stored = |relay: &Relay| {
        let mut shared = relay.0.lock().unwrap();
        let draft = shared.drafts.get_mut(&after.grant.id).unwrap();
        draft["graph"]["name"] = json!("From the web");
    };
    stored(&relay);
    save("Fourth edit");
    connector.tick(&db).await;
    assert!(link(&*connector.inner.lock().await).conflict);
}

#[tokio::test]
async fn a_new_workflow_has_one_online_copy_after_a_lost_answer() {
    let relay = Relay::start().await;
    let db = SqliteDb::open_in_memory().unwrap();
    let mut workflow = sample(&db);
    let connector = connected(&db).await;
    connector.tick(&db).await;
    let online = || relay.0.lock().unwrap().drafts.len();
    let before = online();
    workflow.id = "new".into();
    db.upsert_workflow(&workflow).unwrap();
    relay.0.lock().unwrap().lose_answer = true;
    connector.tick(&db).await;
    assert_eq!(online(), before + 1);
    // Closing the app now loses nothing either.
    let session = connector.inner.lock().await;
    let kept = session.data.as_ref().unwrap().links.clone();
    drop(session);
    let link = kept.iter().find(|l| l.local_id == "new").unwrap();
    assert!(relay.0.lock().unwrap().drafts.contains_key(&link.grant.id));
    let saved = orchevia_core::connected::State::load(&db).unwrap();
    assert!(saved.links.iter().any(|l| l.grant.id == link.grant.id));
    connector.tick(&db).await;
    connector.tick(&db).await;
    assert_eq!(online(), before + 1);
    let session = connector.inner.lock().await;
    let links = &session.data.as_ref().unwrap().links;
    let after = links.iter().find(|l| l.local_id == "new").unwrap();
    assert!(!after.pending && !after.conflict, "{after:?}");
    assert_eq!((&after.grant.id, after.grant.revision), (&link.grant.id, 1));
}

#[test]
fn a_large_reply_gets_time_on_a_slow_line() {
    assert_eq!(patience(200), Duration::from_secs(10));
    assert_eq!(patience(900_000), Duration::from_secs(46));
}
/// The question for new mail is short. Its answer can be the longest of all.
#[tokio::test]
async fn a_large_answer_to_a_short_question_gets_time_on_a_slow_line() {
    let relay = Relay::start().await;
    relay.0.lock().unwrap().slow = Some(usize::MAX);
    let since = std::time::Instant::now();
    let answer = post::<Value>("key", "mail", json!({"v": 1})).await;
    assert!(since.elapsed() > patience(0));
    assert_eq!(answer, Ok(json!({"messages": []})));
}
#[tokio::test]
async fn an_answer_that_stops_half_way_is_given_up() {
    let relay = Relay::start().await;
    relay.0.lock().unwrap().slow = Some(2);
    let since = std::time::Instant::now();
    let answer = post::<Value>("key", "mail", json!({"v": 1})).await;
    assert_eq!(answer, Err(INTERRUPTED.into()));
    assert!(since.elapsed() < Duration::from_secs(30));
}

#[tokio::test]
async fn a_computer_that_shares_only_outlines_rests_while_nothing_changes() {
    let relay = Relay::start().await;
    let db = SqliteDb::open_in_memory().unwrap();
    let workflow = sample(&db);
    let connector = connected(&db).await;
    {
        let mut session = connector.inner.lock().await;
        let mut data = session.read(&db).unwrap();
        data.account_access = None;
        session.update(&db, data).unwrap();
    }
    // The answer to its own upload counts as news from the web.
    let quiet = || async {
        for _ in 0..4 {
            connector.tick(&db).await;
        }
        connector.inner.lock().await.stirred = None;
    };
    quiet().await;
    settle(&connector, &db).await;
    // It asked every five seconds before, which is 720 times.
    let hour = count(&pass_time(&connector, &db, &relay, 3600).await, "sync");
    assert!((85..=120).contains(&hour), "{hour}");
    // A change here leaves at the next check, not after the break.
    db.upsert_workflow(&orchevia_core::Workflow {
        name: "Renamed".into(),
        ..workflow
    })
    .unwrap();
    assert!(connector
        .inner
        .lock()
        .await
        .due(&db, std::time::Instant::now(), wall()));
    quiet().await;
    // Someone at work on the web gets quick answers for a while.
    connector.inner.lock().await.stirred = Some(std::time::Instant::now());
    let minute = count(&pass_time(&connector, &db, &relay, 60).await, "sync");
    assert!(minute >= 10, "{minute}");
}
