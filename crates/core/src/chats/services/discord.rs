//! Discord: a bot that the person makes for their own server. New messages come
//! over a connection that this computer opens and keeps, so no public address
//! is needed. After a pause it reads what came meanwhile.
//! https://docs.discord.com/developers

use super::{Attached, Collected, Later, Looking, Target};
use crate::business::{Company, Trouble};
use crate::chats::line::{words, Ask, Content, Line, Part, Said};
use crate::chats::{ChatFile, From, Letter};
use crate::web_request::Arrived;
use chrono::{DateTime, Duration as Span, Utc};
use futures_util::{SinkExt, StreamExt};
use serde_json::{json, Value};
use std::time::Duration;
use tokio_tungstenite::tungstenite::{protocol::frame::coding::CloseCode, Message as Frame};

/// Messages in servers and in private, with their text.
const WANTS: u64 = (1 << 0) | (1 << 9) | (1 << 12) | (1 << 15);
/// The text only where somebody names the bot, and in private.
const WANTS_LESS: u64 = WANTS & !(1 << 15);
const MAX_FRAME: usize = 8 * 1024 * 1024;
/// How many messages Discord gives at once.
const PAGE: usize = if cfg!(test) { 2 } else { 100 };
/// How many full pages one look reads. The rest comes with the next one.
const PAGES: usize = if cfg!(test) { 2 } else { 10 };

fn signed(line: &Line, ask: Ask) -> Ask {
    ask.header("authorization", format!("Bot {}", line.key))
        .header(
            "user-agent",
            concat!(
                "DiscordBot (https://orchevia.dev, ",
                env!("CARGO_PKG_VERSION"),
                ")"
            ),
        )
}

async fn ask(line: &Line, ask: Ask) -> Result<Value, Trouble> {
    let said = line.ask(signed(line, ask)).await?;
    if said.good() {
        return Ok(said.value);
    }
    Err(no(line, &said))
}

fn no(line: &Line, said: &Said) -> Trouble {
    let meaning = match said.text("/code").as_str() {
        "50007" => "This person takes no messages from the bot. They have to allow direct messages from the server, or write first.",
        "50001" => "The bot cannot see this Discord channel. Give it access in the settings of the channel.",
        "50013" => "The bot may not write in this Discord channel. Allow “Send Messages” for it there.",
        "10003" => "This Discord channel is not there any more.",
        "40005" => "This file is too large for Discord.",
        "20028" | "20016" => "Discord gets too many messages right now. Try again in a few minutes.",
        _ => return line.no(said, &said.text("/message")),
    };
    Trouble {
        status: said.status,
        arrived: said.arrived,
        ..line.trouble(meaning)
    }
}

pub(super) async fn who(line: &Line) -> Result<Company, Trouble> {
    let me = ask(line, Ask::get("/users/@me")).await?;
    Ok(Company {
        id: words(&me, "/id"),
        name: words(&me, "/username"),
    })
}

/// Learn who we are. It changes nothing when that is known.
async fn learn_us(line: &Line, state: &mut Value) -> Result<(), Trouble> {
    if state["us"].is_null() {
        let us = who(line).await?;
        state["us"] = json!({ "id": us.id, "name": us.name });
    }
    Ok(())
}

/// The numbers of Discord grow with time.
fn is_later(a: &str, b: &str) -> bool {
    (a.len(), a) > (b.len(), b)
}

/// The number that Discord would give to something of this moment.
fn number_at(at: DateTime<Utc>) -> String {
    let since_2015 = at.timestamp_millis() - 1_420_070_400_000;
    (since_2015.max(0) << 22).to_string()
}

/// What came while there was no connection: in each channel that has a newer
/// message than the last one that was read, and in the private ones.
pub(super) async fn catch_up(line: &Line, looking: Looking<'_>) -> Result<Collected, Trouble> {
    let Looking { db, state, .. } = looking;
    let since = Utc::now() - Span::days(60);
    let private = db
        .direct_channels(&line.app.id, &line.account, since)
        .map_err(|error| Trouble::here(error.to_string()))?;
    let mut ids = Vec::new();
    for (channel, last) in private {
        if state["at"][&channel].is_null() {
            state["at"][&channel] = last.into();
        }
        ids.push(channel);
    }
    state["private"] = json!(ids);
    read_missed(line, state).await
}

/// Read what is newer than `at` says, channel by channel. Discord gives the
/// oldest of it first, so `at` can move with every page. `looked`: until then
/// nothing was missed.
async fn read_missed(line: &Line, state: &mut Value) -> Result<Collected, Trouble> {
    learn_us(line, state).await?;
    let now = Utc::now();
    let looked = (state["looked"].as_i64())
        .and_then(DateTime::from_timestamp_millis)
        // The clock of this computer can be a little wrong.
        .map(|at| number_at(at - Span::minutes(2)));
    let mut places: Vec<(String, String)> = Vec::new();
    let guilds = ask(line, Ask::get("/users/@me/guilds").with("limit", "200")).await?;
    for guild in guilds.as_array().into_iter().flatten().take(20) {
        let id = words(guild, "/id");
        let mut channels = ask(line, Ask::get(format!("/guilds/{id}/channels"))).await?;
        let threads = ask(line, Ask::get(format!("/guilds/{id}/threads/active"))).await;
        let threads = threads.unwrap_or_default();
        let threads = threads["threads"].as_array().cloned().unwrap_or_default();
        let all = channels
            .as_array_mut()
            .map(std::mem::take)
            .unwrap_or_default();
        for channel in all.iter().chain(&threads) {
            if matches!(channel["type"].as_u64(), Some(0 | 5 | 10 | 11 | 12)) {
                places.push((words(channel, "/id"), words(channel, "/last_message_id")));
                note_channel(state, channel);
            }
        }
    }
    for channel in state["private"].as_array().into_iter().flatten() {
        // Nobody says whether there is something newer, so it is read.
        places.push((words(channel, ""), String::from("~")));
    }
    let mut found = Collected::default();
    let mut full = 0;
    for (channel, newest) in places {
        if state["at"][&channel].is_null() {
            // All of an empty channel is new one day. What another one has is
            // the past at the first look, and later on up to the last look.
            let at = match &looked {
                _ if newest.is_empty() => "0",
                Some(looked) => looked,
                None => &newest,
            };
            state["at"][&channel] = at.into();
        }
        loop {
            let read = words(state, &format!("/at/{channel}"));
            if newest != "~" && !is_later(&newest, &read) {
                break;
            }
            let question = Ask::get(format!("/channels/{channel}/messages"))
                .with("after", read.clone())
                .with("limit", PAGE.to_string());
            let messages = match ask(line, question).await {
                Ok(messages) => messages,
                // A channel that the bot may see and not read.
                Err(trouble) if matches!(trouble.status, 403 | 404) => break,
                Err(trouble) => return Err(trouble),
            };
            let mut messages = messages.as_array().cloned().unwrap_or_default();
            messages.sort_by_cached_key(|one| {
                let id = words(one, "/id");
                (id.len(), id)
            });
            for message in &messages {
                found.letters.extend(letter(line, state, message).await);
            }
            let last = messages.last().map(|one| words(one, "/id"));
            let Some(last) = last.filter(|last| is_later(last, &read)) else {
                break;
            };
            state["at"][&channel] = last.into();
            if messages.len() < PAGE {
                break;
            }
            full += 1;
            if full >= PAGES {
                found.more = true;
                return Ok(found);
            }
        }
    }
    state["looked"] = now.timestamp_millis().into();
    Ok(found)
}

/// The channels of its servers that take messages.
pub(super) async fn rooms(line: &Line) -> Result<Vec<super::Room>, Trouble> {
    let mut rooms = Vec::new();
    let guilds = ask(line, Ask::get("/users/@me/guilds").with("limit", "200")).await?;
    for guild in guilds.as_array().into_iter().flatten().take(20) {
        let path = format!("/guilds/{}/channels", words(guild, "/id"));
        let channels = ask(line, Ask::get(path)).await?;
        let channels = channels.as_array().into_iter().flatten();
        let writable = channels.filter(|one| matches!(one["type"].as_u64(), Some(0 | 5)));
        rooms.extend(writable.map(|one| super::Room {
            id: words(one, "/id"),
            name: format!("#{}", words(one, "/name")),
        }));
    }
    Ok(rooms)
}

fn note_channel(state: &mut Value, channel: &Value) {
    let id = words(channel, "/id");
    state["channels"][&id] = json!({
        "name": channel["name"], "type": channel["type"],
    });
}

async fn letter(line: &Line, state: &mut Value, message: &Value) -> Option<Letter> {
    // 0 is a message, 19 an answer to one. The others say that somebody came.
    if !matches!(message["type"].as_u64(), Some(0 | 19)) {
        return None;
    }
    let channel = words(message, "/channel_id");
    if state["channels"][&channel].is_null() {
        let known = ask(line, Ask::get(format!("/channels/{channel}"))).await;
        note_channel(state, &known.unwrap_or_else(|_| json!({ "id": channel })));
    }
    let room = &state["channels"][&channel];
    let kind = room["type"].as_u64().unwrap_or(0);
    let direct = kind == 1;
    let us = words(state, "/us/id");
    let author = &message["author"];
    let person = words(author, "/id");
    let from = if person == us {
        From::Us
    } else if author["bot"] == true || message.get("webhook_id").is_some() {
        From::OtherBot
    } else {
        From::Person
    };
    let mut text = words(message, "/content");
    let mut mentioned = false;
    for one in message["mentions"].as_array().into_iter().flatten() {
        let id = words(one, "/id");
        let name = if id == us {
            mentioned = true;
            String::new()
        } else {
            format!("@{}", shown(one))
        };
        text = text.replace(&format!("<@{id}>"), &name);
        text = text.replace(&format!("<@!{id}>"), &name);
    }
    let files: Vec<ChatFile> = (message["attachments"].as_array().into_iter().flatten())
        .map(|file| ChatFile {
            name: words(file, "/filename"),
            kind: words(file, "/content_type"),
            size: file["size"].as_u64().unwrap_or(0),
            from: words(file, "/url"),
            path: String::new(),
        })
        .collect();
    if text.trim().is_empty() && files.is_empty() && !mentioned {
        return None;
    }
    let name = words(room, "/name");
    let at = DateTime::parse_from_rfc3339(&words(message, "/timestamp"));
    Some(Letter {
        id: words(message, "/id"),
        title: if direct || name.is_empty() {
            String::new()
        } else {
            format!("#{name}")
        },
        direct,
        // A thread of Discord is a channel of its own.
        root: if matches!(kind, 10..=12) {
            channel.clone()
        } else {
            String::new()
        },
        answers: words(message, "/message_reference/message_id"),
        channel,
        person,
        name: shown(author),
        mentioned,
        text: text.trim().to_string(),
        files,
        at: at.map_or_else(|_| Utc::now(), |at| at.with_timezone(&Utc)),
        from,
        meta: Value::Null,
    })
}

fn shown(person: &Value) -> String {
    let places = ["/global_name", "/username"];
    let mut names = places.iter().map(|place| words(person, place));
    names.find(|name| !name.is_empty()).unwrap_or_default()
}

pub(super) async fn fetch(line: &Line, file: &ChatFile) -> Result<Vec<u8>, Trouble> {
    // The address opens by itself for a day, so no key goes there.
    let question = Ask {
        file: true,
        open: true,
        ..Ask::get(&file.from)
    };
    let said = line.ask(question).await?;
    if !said.good() {
        return Err(line.trouble("Discord does not give out this file any more."));
    }
    Ok(said.bytes)
}

/// 25 signs at most. Discord sends a message with the same ones only once.
fn nonce(mark: &str) -> String {
    use sha2::{Digest, Sha256};
    let digest = Sha256::digest(mark.as_bytes());
    digest
        .iter()
        .take(12)
        .map(|byte| format!("{byte:02x}"))
        .collect()
}

fn body(to: &Target, text: &str, mark: &str) -> Value {
    let mut body = json!({
        "content": text,
        // A text never calls everybody.
        "allowed_mentions": { "parse": [] },
        "nonce": nonce(mark),
        "enforce_nonce": true,
        // No preview of links.
        "flags": 4,
    });
    if !to.direct && !to.answers.is_empty() {
        body["message_reference"] =
            json!({ "message_id": to.answers, "fail_if_not_exists": false });
    }
    body
}

pub(super) async fn send(
    line: &Line,
    to: &Target,
    text: &str,
    mark: &str,
) -> Result<String, Trouble> {
    let question = || {
        Ask::post(
            format!("/channels/{}/messages", to.channel),
            Content::Json(body(to, text, mark)),
        )
    };
    let sent = match ask(line, question()).await {
        // The same nonce once more gives the message that is there already.
        Err(trouble) if trouble.arrived == Arrived::Maybe && !trouble.cancelled => {
            line.rest(Duration::from_millis(if cfg!(test) { 1 } else { 1_500 }))
                .await?;
            ask(line, question()).await?
        }
        sent => sent?,
    };
    Ok(words(&sent, "/id"))
}

pub(super) async fn send_file(
    line: &Line,
    to: &Target,
    file: &Attached,
    mark: &str,
) -> Result<String, Trouble> {
    let parts = vec![
        Part::text("payload_json", body(to, "", mark).to_string()),
        Part::file("files[0]", file),
    ];
    let path = format!("/channels/{}/messages", to.channel);
    let sent = ask(line, Ask::post(path, Content::Parts(parts))).await?;
    Ok(words(&sent, "/id"))
}

/// The messages with this text that we wrote since then.
pub(super) async fn find(
    line: &Line,
    to: &Target,
    text: &str,
    since: DateTime<Utc>,
) -> Result<Vec<String>, Trouble> {
    let us = who(line).await?.id;
    let question = Ask::get(format!("/channels/{}/messages", to.channel)).with("limit", "50");
    let messages = ask(line, question).await?;
    let fits = |one: &&Value| {
        let at = DateTime::parse_from_rfc3339(&words(one, "/timestamp"));
        words(one, "/author/id") == us
            && words(one, "/content") == text
            && at.is_ok_and(|at| at >= since - Span::seconds(5))
    };
    let found = messages.as_array().into_iter().flatten().filter(fits);
    Ok(found.map(|one| words(one, "/id")).collect())
}

// -- The connection that stays open ----------------------------------------------------

/// Why a connection ended.
enum Ended {
    /// Go on with the same one.
    Resume,
    /// Begin a new one.
    Anew,
}

/// Keeps what came, and how far it read.
type On<'a> = dyn FnMut(&mut Value, Collected) -> Result<(), Trouble> + Send + 'a;

/// Wait for messages until the connection ends. `on` keeps each one.
pub(crate) async fn live(line: &Line, state: &mut Value, on: &mut On<'_>) -> Result<(), Trouble> {
    learn_us(line, state).await?;
    let gate = ask(line, Ask::get("/gateway/bot")).await?;
    let left = gate["session_start_limit"]["remaining"]
        .as_i64()
        .unwrap_or(1_000);
    if left < 20 {
        // Too many beginnings in a day, and Discord takes the key away.
        line.rest(Duration::from_secs(600)).await?;
    }
    let address = match words(state, "/live/address") {
        address if address.is_empty() => words(&gate, "/url"),
        address => address,
    };
    let ended = session(line, state, &address, on).await;
    match ended {
        Ok(Ended::Resume) => Ok(()),
        Ok(Ended::Anew) => {
            state["live"] = Value::Null;
            Ok(())
        }
        Err(trouble) => {
            state["live"] = Value::Null;
            Err(trouble)
        }
    }
}

async fn session(
    line: &Line,
    state: &mut Value,
    address: &str,
    on: &mut On<'_>,
) -> Result<Ended, Trouble> {
    let lost = |_| Trouble {
        again: true,
        ..line.trouble("The connection to Discord broke off.")
    };
    let url =
        reqwest::Url::parse(address).map_err(|_| line.trouble("Discord named no address."))?;
    let host = url.host_str().unwrap_or_default().to_string();
    let safe = url.scheme() == "wss" && crate::keys::may_go_to(&line.app.hosts, &host);
    if !safe && !cfg!(test) {
        return Err(line.trouble("Discord named an address that is not its own."));
    }
    let stream = crate::mailbox::open_stream(
        &host,
        url.port_or_known_default().unwrap_or(443),
        url.scheme() == "ws",
    );
    let stream = stream.await.map_err(|problem| Trouble {
        again: true,
        ..line.trouble(problem)
    })?;
    let config = tokio_tungstenite::tungstenite::protocol::WebSocketConfig::default()
        .max_message_size(Some(MAX_FRAME))
        .max_frame_size(Some(MAX_FRAME));
    let request = format!("{}/?v=10&encoding=json", address.trim_end_matches('/'));
    let opening = tokio_tungstenite::client_async_with_config(request, stream, Some(config));
    let opened = tokio::time::timeout(Duration::from_secs(20), opening).await;
    let (mut socket, _) = opened.map_err(|_| lost(()))?.map_err(|_| lost(()))?;

    let mut beat = tokio::time::interval(Duration::from_secs(3_600));
    beat.tick().await;
    let mut heard = true;
    loop {
        let frame = tokio::select! {
            frame = socket.next() => frame,
            _ = beat.tick() => {
                if !heard {
                    return Ok(Ended::Resume);
                }
                heard = false;
                let text = json!({ "op": 1, "d": state["live"]["seq"] }).to_string();
                socket.send(Frame::text(text)).await.map_err(|_| lost(()))?;
                continue;
            }
            () = crate::chats::line::told_to_stop(&line.cancel) => {
                let _ = socket.close(None).await;
                return Ok(Ended::Anew);
            }
        };
        let text = match frame {
            Some(Ok(Frame::Text(text))) => text,
            Some(Ok(Frame::Close(close))) => {
                return closed(line, state, close.map(|close| close.code));
            }
            Some(Ok(_)) => continue,
            Some(Err(_)) | None => return Ok(Ended::Resume),
        };
        let event: Value = serde_json::from_str(&text).unwrap_or_default();
        if let Some(seq) = event["s"].as_i64() {
            state["live"]["seq"] = seq.into();
        }
        match event["op"].as_u64() {
            Some(10) => {
                let every = event["d"]["heartbeat_interval"].as_u64().unwrap_or(41_250);
                let every = Duration::from_millis(every.clamp(1_000, 120_000));
                beat = tokio::time::interval_at(tokio::time::Instant::now() + every / 2, every);
                let hello = if state["live"]["session"].is_null() {
                    identify(line, state)
                } else {
                    json!({ "op": 6, "d": {
                        "token": line.key, "session_id": state["live"]["session"], "seq": state["live"]["seq"],
                    }})
                };
                socket
                    .send(Frame::text(hello.to_string()))
                    .await
                    .map_err(|_| lost(()))?;
            }
            Some(1) => {
                let text = json!({ "op": 1, "d": state["live"]["seq"] }).to_string();
                socket.send(Frame::text(text)).await.map_err(|_| lost(()))?;
            }
            Some(7) => return Ok(Ended::Resume),
            Some(9) => {
                line.rest(Duration::from_secs(if cfg!(test) { 0 } else { 3 }))
                    .await?;
                return Ok(if event["d"] == true {
                    Ended::Resume
                } else {
                    Ended::Anew
                });
            }
            Some(11) => heard = true,
            Some(0) => {
                match event["t"].as_str() {
                    Some("READY") => {
                        state["live"]["session"] = event["d"]["session_id"].clone();
                        state["live"]["address"] = event["d"]["resume_gateway_url"].clone();
                        // What came since the last look and before this moment.
                        loop {
                            let missed = read_missed(line, state).await?;
                            let more = missed.more;
                            on(state, missed)?;
                            if !more {
                                break;
                            }
                        }
                    }
                    Some(kind) => {
                        if let Some(came) = happened(line, state, kind, &event["d"]).await {
                            on(state, came)?;
                        }
                    }
                    None => {}
                }
            }
            _ => {}
        }
    }
}

/// What an event says about messages.
async fn happened(line: &Line, state: &mut Value, kind: &str, event: &Value) -> Option<Collected> {
    let mut came = Collected::default();
    let channel = words(event, "/channel_id");
    match kind {
        "MESSAGE_CREATE" => {
            let letter = letter(line, state, event).await;
            let id = words(event, "/id");
            if is_later(&id, &words(state, &format!("/at/{channel}"))) {
                state["at"][&channel] = id.into();
            }
            state["looked"] = Utc::now().timestamp_millis().into();
            came.letters.push(letter?);
        }
        // Discord also says this when it adds the preview of a link.
        "MESSAGE_UPDATE" if event["edited_timestamp"].is_string() => {
            let letter = letter(line, state, event).await?;
            came.later.push(Later::Changed(Box::new(letter)));
        }
        "MESSAGE_DELETE" | "MESSAGE_DELETE_BULK" => {
            let many = event["ids"].as_array().cloned().unwrap_or_default();
            let ids = many.iter().chain(event.get("id"));
            came.later.extend(ids.map(|id| Later::Deleted {
                channel: channel.clone(),
                id: words(id, ""),
            }));
        }
        _ => return None,
    }
    Some(came)
}

fn identify(line: &Line, state: &Value) -> Value {
    let wants = if state["less"] == true {
        WANTS_LESS
    } else {
        WANTS
    };
    json!({ "op": 2, "d": {
        "token": line.key, "intents": wants,
        "properties": { "os": std::env::consts::OS, "browser": "orchevia", "device": "orchevia" },
    }})
}

fn closed(line: &Line, state: &mut Value, code: Option<CloseCode>) -> Result<Ended, Trouble> {
    match code.map_or(0, u16::from) {
        4004 => Err(line.key_refused("")),
        // The person did not allow the text of all messages.
        4014 if state["less"] != true => {
            state["less"] = true.into();
            Ok(Ended::Anew)
        }
        4010..=4014 => Err(Trouble {
            status: 403,
            ..line.trouble("Discord does not let this bot connect. Look at its settings under discord.com/developers, and make it anew if nothing helps.")
        }),
        4007 | 4009 => Ok(Ended::Anew),
        _ => Ok(Ended::Resume),
    }
}
