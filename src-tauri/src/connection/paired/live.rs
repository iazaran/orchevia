//! A short-lived path for refreshes only. Each frame is still checked against
//! desktop grants, then decrypted with keys distinct from durable requests.
//! The relay also sends plain hints here (`pace::Hint`). They carry no
//! authority: a hint only makes this computer check in sooner.
use super::super::{
    pace::{self, Beat, Hint, Pulse},
    Connector,
};
use super::*;
use futures_util::{future::BoxFuture, FutureExt, SinkExt, StreamExt};
use tokio::task::JoinSet;
use tokio_tungstenite::{
    connect_async_with_config,
    tungstenite::{client::IntoClientRequest, protocol::WebSocketConfig, Message as Frame},
};

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Incoming {
    from: String,
    recipient: String,
    id: String,
    #[serde(rename = "box")]
    ciphertext: String,
}

fn passive_commands() -> &'static [String] {
    static LIST: OnceLock<Vec<String>> = OnceLock::new();
    LIST.get_or_init(|| {
        serde_json::from_str(include_str!("../../../../src/lib/live-reads.json"))
            .unwrap_or_default()
    })
}

fn permitted(cmd: &str) -> bool {
    class(cmd) == Ok("read") && passive_commands().iter().any(|name| name == cmd)
}

/// A page can be newer than this app and ask for something that the app does not
/// know yet. That is no damaged message, so the answer says what to do about it.
fn known(cmd: &str) -> Result<()> {
    class(cmd)?;
    if permitted(cmd) {
        Ok(())
    } else {
        Err("Update Orchevia on the selected computer to use this action.".into())
    }
}

async fn refresh(app: &tauri::AppHandle, access: &Access, request: Request) -> Result<Value> {
    let now = Utc::now().timestamp_millis();
    known(&request.cmd)?;
    if !access.multi
        || !access.full
        || authorize(access, &request, now)? != "read"
        || request.expires > now + 120_000
        || request.base.as_ref().is_some_and(|v| !v.is_string())
        || request.after.is_some()
    {
        return Err(INVALID.into());
    }
    access.check(&*app.state::<AppState>().connector.inner.lock().await)?;
    let value = trimmed(
        access,
        &request.cmd,
        dispatch::dispatch(app, &request.cmd, &request.args, empty_channel()).await?,
    );
    let rev = revision(&request.cmd, &value)?;
    // Only the encrypted payload contains the fingerprint. A matched result
    // is scoped to this grant, query and socket by the browser.
    let stamp = digest(&(&request.cmd, &request.args, &value, &rev))?;
    if request.base.as_ref().and_then(Value::as_str) == Some(&stamp) {
        return Ok(json!({"unchanged":true}));
    }
    Ok(json!({"value":value,"revision":rev,"stamp":stamp}))
}

fn prepare_tls() {
    // The dependency tree includes both ring and aws-lc. rustls cannot
    // auto-select when both are built. Respect a preinstalled provider.
    if rustls::crypto::CryptoProvider::get_default().is_none() {
        let _ = rustls::crypto::aws_lc_rs::default_provider().install_default();
    }
}

/// Runs one decrypted refresh and returns its plain result.
type Refresh = Arc<dyn Fn(Access, Request) -> BoxFuture<'static, Result<Value>> + Send + Sync>;

async fn stream(
    connector: &Connector,
    root: &Access,
    wake: &mpsc::Sender<()>,
    refresh: &Refresh,
    ping: Duration,
) -> Result<()> {
    prepare_tls();
    let url = origin().ok_or(LOCKED)?.replacen("http", "ws", 1);
    // `idle=1` offers to check in rarely while this socket is open. Older
    // relays ignore it and never announce a period.
    let mut request = format!("{url}/api/device/live?idle=1")
        .into_client_request()
        .map_err(|_| INVALID)?;
    let nonce = uuid::Uuid::new_v4().to_string();
    let protocols = format!("orchevia.live.v1, {}.{}.{}", root.device, root.grant, nonce);
    request.headers_mut().insert(
        "Sec-WebSocket-Protocol",
        protocols.parse().map_err(|_| INVALID)?,
    );
    request.headers_mut().insert(
        "Authorization",
        format!("Bearer {}", root.token)
            .parse()
            .map_err(|_| INVALID)?,
    );
    let config = WebSocketConfig::default()
        .max_message_size(Some(70000))
        .max_frame_size(Some(70000));
    // connect_async performs one handshake. Never follow a redirect with the bearer.
    let (mut socket, response) = tokio::time::timeout(
        Duration::from_secs(8),
        connect_async_with_config(request, Some(config), true),
    )
    .await
    .map_err(|_| INVALID)?
    .map_err(|_| INVALID)?;
    if response
        .headers()
        .get("Sec-WebSocket-Protocol")
        .and_then(|v| v.to_str().ok())
        != Some("orchevia.live.v1")
    {
        return Err(INVALID.into());
    }
    connector.live_opened(root).await?;
    let mut seen = HashMap::new();
    // Every read is a task of its own. Polled by this loop, a read could get the
    // session while the loop waits for the session too: neither would continue.
    let mut work: JoinSet<Option<(Access, Frame)>> = JoinSet::new();
    let mut heartbeat = tokio::time::interval(Duration::from_secs(20));
    let mut check = tokio::time::interval(Duration::from_secs(1));
    let mut pong = Instant::now();
    let mut pulse = Pulse::new(ping, Instant::now(), Utc::now().timestamp_millis());
    loop {
        let frame = tokio::select! {
            Some(result) = work.join_next(), if !work.is_empty() => {
                let Ok(Some((access,frame))) = result else {continue};
                if access.check(&*connector.inner.lock().await).is_err() {continue;}
                Some(frame)
            },
            _ = check.tick() => {
                root.check(&*connector.inner.lock().await)?;
                if !pulse.active() && pong.elapsed() > Duration::from_secs(45) {
                    return Err(INVALID.into());
                }
                match pulse.check(Instant::now(), Utc::now().timestamp_millis()) {
                    Beat::Quiet => continue,
                    Beat::Ping => Some(Frame::text("ping")),
                    Beat::Dead => return Err(INVALID.into()),
                }
            },
            // An idle socket sends `ping` instead, which the relay answers
            // without waking up.
            _ = heartbeat.tick(), if !pulse.active() => None,
            // Backpressure rather than discarding an authenticated refresh
            // during simultaneous tab startup. Each read has a four-second timeout.
            inbound = socket.next(), if work.len() < 32 => {
                let inbound = inbound.ok_or(INVALID)?.map_err(|_|INVALID)?;
                pulse.heard();
                match inbound {
                    Frame::Text(text) => {
                        match Hint::parse(&text) {
                            Some(Hint::Wake) => { let _ = wake.try_send(()); continue; }
                            Some(hint) => {
                                if matches!(hint, Hint::Idle(_)) { pulse.announced(Instant::now()); }
                                connector.live_hint(hint).await;
                                continue;
                            }
                            None => {}
                        }
                        // Skip `pong` and messages only a newer version knows.
                        let Ok(packet) = serde_json::from_str::<Incoming>(&text) else {continue};
                        if !connected::identifier(&packet.from) {continue;}
                        let Some(access) = root.channel(&*connector.inner.lock().await,Some(&packet.recipient)) else {continue};
                        if let Some(job)=query(refresh,access,packet,&nonce,&mut seen) {work.spawn(job);}
                        continue;
                    }
                    Frame::Pong(_) => {pong=Instant::now();continue;}
                    Frame::Ping(data) => Some(Frame::Pong(data)),
                    _=> return Err(INVALID.into()),
                }
            }
        }.unwrap_or_else(||Frame::Ping(Default::default()));

        tokio::time::timeout(Duration::from_secs(12), socket.send(frame))
            .await
            .map_err(|_| INVALID)?
            .map_err(|_| INVALID)?;
    }
}

// The bounded set ends with this particular socket. A slow disk
// read cannot block the ping loop or another member's pending refresh.
fn query(
    refresh: &Refresh,
    access: Access,
    packet: Incoming,
    nonce: &str,
    seen: &mut HashMap<(String, String), i64>,
) -> Option<BoxFuture<'static, Option<(Access, Frame)>>> {
    let message = Message {
        id: packet.id,
        ciphertext: packet.ciphertext,
        recipient: Some(packet.recipient),
    };
    let channel = format!("{}.{}", nonce, packet.from);
    let request = access.open_at(&message, &format!("peek.{channel}")).ok()?;
    let now = Utc::now().timestamp_millis();
    seen.retain(|_, expires| *expires > now);
    if seen.len() >= 4096
        || request.expires <= now
        || request.expires > now + 120_000
        || seen
            .insert(
                (access.browser.clone(), message.id.clone()),
                request.expires,
            )
            .is_some()
    {
        return None;
    }
    let refresh = refresh.clone();
    Some(
        async move {
            let reply = match tokio::time::timeout(
                Duration::from_secs(4),
                refresh(access.clone(), request),
            )
            .await
            {
                Ok(Ok(result)) => result,
                Ok(Err(error)) => json!({"error":error}),
                Err(_) => json!({"large":true}),
            };
            let direction = format!("view.{channel}");
            let mut sealed = access
                .seal_at(&message.id, &reply, &direction, false)
                .ok()?;
            if sealed["box"].as_str().is_some_and(|b| b.len() > 1_200_000) {
                sealed = access
                    .seal_at(&message.id, &json!({"large":true}), &direction, false)
                    .ok()?;
            }
            let result = json!({"id":message.id,"box":sealed["box"],"to":packet.from});
            Some((access, Frame::Text(result.to_string().into())))
        }
        .boxed(),
    )
}

pub(super) async fn listen(app: tauri::AppHandle, wake: mpsc::Sender<()>) {
    let state = app.state::<AppState>();
    let mut retry = 2;
    loop {
        let root = Access::current(&*state.connector.inner.lock().await);
        let Some(root) = root.filter(|a| a.multi && a.full) else {
            retry = 2;
            tokio::time::sleep(Duration::from_secs(1)).await;
            continue;
        };
        let started = Instant::now();
        let reader = app.clone();
        let read: Refresh = Arc::new(move |access, request| {
            let app = reader.clone();
            async move { refresh(&app, &access, request).await }.boxed()
        });
        let _ = stream(&state.connector, &root, &wake, &read, pace::PING).await;
        let was_live = state.connector.live_closed().await;
        if was_live {
            let _ = wake.try_send(());
        }
        if was_live && started.elapsed() >= Duration::from_secs(60) {
            retry = 2;
        }
        let jitter = u64::from(uuid::Uuid::new_v4().as_bytes()[0]) * 5;
        tokio::time::sleep(Duration::from_millis(1000 * retry + jitter)).await;
        retry = (retry * 2).min(60);
    }
}

/// One live connection without the app around it. `answer` replaces what the
/// commands do.
#[cfg(test)]
pub(in crate::connection) async fn connect(
    connector: &Connector,
    wake: &mpsc::Sender<()>,
    ping: Duration,
    answer: impl Fn() -> BoxFuture<'static, Result<Value>> + Send + Sync + 'static,
) -> Result<()> {
    let root = Access::current(&*connector.inner.lock().await).ok_or(LOCKED)?;
    let refresh: Refresh = Arc::new(move |_, _| answer());
    let result = stream(connector, &root, wake, &refresh, ping).await;
    connector.live_closed().await;
    result
}

/// What a browser sends to read something over the connection `nonce`.
#[cfg(test)]
pub(in crate::connection) async fn question(
    connector: &Connector,
    browser: &str,
    nonce: &str,
    id: &str,
) -> String {
    let session = connector.inner.lock().await;
    let root = Access::current(&session).unwrap();
    let access = root.channel(&session, Some(browser)).unwrap();
    let expires = Utc::now().timestamp_millis() + 40_000;
    let request = json!({"cmd":"list_runs","args":{},"expires":expires});
    let sealed = access
        .seal_at(id, &request, &format!("peek.{nonce}.tab"), false)
        .unwrap();
    json!({"from":"tab","recipient":browser,"id":id,"box":sealed["box"]}).to_string()
}

#[cfg(test)]
mod tests {
    use super::*;
    #[tokio::test]
    #[ignore = "checks the public staging HTTPS endpoint without an account or credentials"]
    async fn staging_tls_upgrade() {
        prepare_tls();
        let result = tokio::time::timeout(
            Duration::from_secs(15),
            connect_async_with_config("wss://staging.orchevia.dev/api/device/live", None, true),
        )
        .await
        .unwrap();
        // An unauthenticated upgrade must reach HTTP over validated TLS and fail closed.
        let err = result.expect_err("anonymous desktop access");
        assert!(
            matches!(&err,tokio_tungstenite::tungstenite::Error::Http(r) if r.status().is_client_error()),
            "unexpected TLS or handshake error: {err}"
        );
    }
    #[test]
    fn only_passive_queries_can_use_the_ephemeral_transport() {
        for cmd in passive_commands() {
            assert!(permitted(cmd), "unsafe refresh: {cmd}");
        }
        assert!(permitted("list_runs") && permitted("get_run_results"));
        for cmd in [
            "save_workflow",
            "run_workflow",
            "github_state",
            "inspect_agent_executable",
            "read_run_file",
            "mark_notification_read",
            "run_form",
            "start_form",
            "unknown",
        ] {
            assert!(!permitted(cmd), "{cmd}");
            // The page shows from these words that the app is older than the page.
            let answer = known(cmd).expect_err(cmd);
            assert!(
                answer == "This action requires the desktop app."
                    || answer.starts_with("Update Orchevia on the selected computer"),
                "{cmd}: {answer}"
            );
        }
        assert_eq!(known("list_runs"), Ok(()));
    }
}
