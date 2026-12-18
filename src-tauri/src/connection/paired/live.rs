//! A short-lived path for refreshes only. Each frame is still checked against
//! desktop grants, then decrypted with keys distinct from durable requests.
use super::*;
use futures_util::{SinkExt, StreamExt};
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

fn permitted(cmd: &str) -> bool {
    matches!(
        cmd,
        "list_runs"
            | "list_active_runs"
            | "get_run"
            | "get_run_results"
            | "get_run_workflow"
            | "get_run_findings"
            | "list_run_files"
            | "list_run_feedback"
            | "list_workflows"
            | "get_workflow"
            | "list_agent_profiles"
            | "list_adapters"
            | "list_known_folders"
            | "get_setting"
            | "list_templates"
            | "list_preferences"
            | "list_generations"
            | "list_notifications"
            | "get_notification_prefs"
            | "list_schedules"
            | "list_watchers"
            | "list_mcp_servers"
            | "workspace_root"
    ) && class(cmd) == Ok("read")
}

async fn refresh(app: &tauri::AppHandle, access: &Access, request: Request) -> Result<Value> {
    let now = Utc::now().timestamp_millis();
    if !access.multi
        || !access.full
        || !permitted(&request.cmd)
        || authorize(access, &request, now)? != "read"
        || request.expires > now + 45_000
        || request.base.is_some()
        || request.after.is_some()
    {
        return Err(INVALID.into());
    }
    access.check(&*app.state::<AppState>().connector.inner.lock().await)?;
    let value = dispatch::dispatch(app, &request.cmd, &request.args, empty_channel()).await?;
    let rev = revision(&request.cmd, &value)?;
    Ok(json!({"value":value,"revision":rev}))
}

async fn stream(app: &tauri::AppHandle, root: &Access, wake: &mpsc::Sender<()>) -> Result<()> {
    let state = app.state::<AppState>();
    let url = origin().ok_or(LOCKED)?.replacen("http", "ws", 1);
    let mut request = format!("{url}/api/device/live")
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
    {
        let mut session = state.connector.inner.lock().await;
        root.check(&session)?;
        session.live = Some(root.grant.clone());
    }
    let mut seen = HashMap::new();
    let mut heartbeat = tokio::time::interval(Duration::from_secs(20));
    let mut check = tokio::time::interval(Duration::from_secs(1));
    let mut pong = std::time::Instant::now();
    loop {
        let inbound = tokio::select! {
            _ = check.tick() => {
                root.check(&*state.connector.inner.lock().await)?;
                if pong.elapsed() > Duration::from_secs(45) {
                    return Err(INVALID.into());
                }
                continue;
            },
            _ = heartbeat.tick() => None,
            frame = socket.next() => Some(frame.ok_or(INVALID)?.map_err(|_| INVALID)?),
        };
        let frame = match inbound {
            None => Frame::Ping(Default::default()),
            Some(Frame::Text(text)) => {
                if text == "wake" {
                    let _ = wake.try_send(());
                    continue;
                }
                let packet: Incoming = serde_json::from_str(&text).map_err(|_| INVALID)?;
                if !connected::identifier(&packet.from) {
                    return Err(INVALID.into());
                }
                let Some(access) = root.channel(
                    &*state.connector.inner.lock().await,
                    Some(&packet.recipient),
                ) else {
                    continue;
                };
                let message = Message {
                    id: packet.id,
                    ciphertext: packet.ciphertext,
                    recipient: Some(packet.recipient),
                };
                let channel = format!("{}.{}", nonce, packet.from);
                let Ok(request) = access.open_at(&message, &format!("peek.{channel}")) else {
                    continue;
                };
                let now = Utc::now().timestamp_millis();
                seen.retain(|_, expires| *expires > now);
                if seen.len() >= 4096
                    || request.expires <= now
                    || request.expires > now + 45_000
                    || seen
                        .insert(
                            (access.browser.clone(), message.id.clone()),
                            request.expires,
                        )
                        .is_some()
                {
                    continue;
                }
                let reply = refresh(app, &access, request)
                    .await
                    .unwrap_or_else(|error| json!({"error":error}));
                access.check(&*state.connector.inner.lock().await)?;
                let mut sealed =
                    access.seal_at(&message.id, &reply, &format!("view.{channel}"), false)?;
                if sealed["box"].as_str().is_some_and(|b| b.len() > 2_390_000) {
                    sealed = access.seal_at(
                        &message.id,
                        &json!({"large":true}),
                        &format!("view.{channel}"),
                        false,
                    )?;
                }
                let result = json!({"id":message.id,"box":sealed["box"],"to":packet.from});
                Frame::Text(result.to_string().into())
            }
            Some(Frame::Pong(_)) => {
                pong = std::time::Instant::now();
                continue;
            }
            Some(Frame::Ping(data)) => Frame::Pong(data),
            _ => return Err(INVALID.into()),
        };
        tokio::time::timeout(Duration::from_secs(5), socket.send(frame))
            .await
            .map_err(|_| INVALID)?
            .map_err(|_| INVALID)?;
    }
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
        let _ = stream(&app, &root, &wake).await;
        let was_live = state.connector.inner.lock().await.live.take().is_some();
        let _ = wake.try_send(());
        if was_live {
            retry = 2;
        }
        let jitter = u64::from(uuid::Uuid::new_v4().as_bytes()[0]) * 5;
        tokio::time::sleep(Duration::from_millis(1000 * retry + jitter)).await;
        retry = (retry * 2).min(60);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn only_passive_queries_can_use_the_ephemeral_transport() {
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
        }
    }
}
