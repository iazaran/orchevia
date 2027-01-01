//! Slack: an app that the business makes for its own workspace, with one key.
//! The computer reads the conversations that the bot is in, so no public
//! address is needed and nothing is lost while the computer is off.
//! https://docs.slack.dev/apis/web-api/

use super::{at_seconds, Attached, Collected, Looking, Target};
use crate::business::{Company, Trouble};
use crate::chats::line::{words, Ask, Content, Line, Said};
use crate::chats::{ChatFile, From, Letter};
use crate::web_request::Arrived;
use chrono::{DateTime, Duration, Utc};
use serde_json::{json, Map, Value};

/// How many conversations one look reads. Slack allows at least 50 such
/// questions in a minute, and a look comes every five seconds.
const AT_ONCE: usize = if cfg!(test) { 50 } else { 3 };
/// How often it asks which conversations there are.
const LIST_EVERY: i64 = if cfg!(test) { 0 } else { 45 };
/// How many messages of one place one look takes. The rest comes with the next.
const AT_MOST: usize = if cfg!(test) { 4 } else { 1_000 };
/// Whoever answers in a thread after this long begins a new conversation.
const THREAD_DAYS: i64 = 3;

fn signed(line: &Line, ask: Ask) -> Ask {
    ask.header("authorization", format!("Bearer {}", line.key))
}

/// Slack says no with a good status.
async fn ask(line: &Line, ask: Ask) -> Result<Value, Trouble> {
    let said = line.ask(signed(line, ask)).await?;
    if said.good() && said.value["ok"] == true {
        return Ok(said.value);
    }
    Err(no(line, &said))
}

fn no(line: &Line, said: &Said) -> Trouble {
    let code = said.text("/error");
    let plain = |text: String| Trouble {
        status: said.status,
        // The answer is a clear no, also with the status 200.
        arrived: if code.is_empty() {
            said.arrived
        } else {
            Arrived::No
        },
        ..line.trouble(text)
    };
    match code.as_str() {
        "invalid_auth" | "not_authed" | "token_revoked" | "token_expired" | "account_inactive"
        | "not_allowed_token_type" => line.key_refused(""),
        "missing_scope" => plain(format!(
            "The Slack app may not do this yet: it needs the permission “{}”. Add it at api.slack.com/apps under OAuth & Permissions, then install the app again.",
            said.text("/needed")
        )),
        "not_in_channel" | "channel_not_found" => plain(
            "The bot is not in this Slack channel. Write “/invite” and its name there.".into(),
        ),
        "is_archived" => plain("This Slack channel is archived.".into()),
        "messages_tab_disabled" | "cannot_dm_bot" => plain(
            "Nobody can write to this Slack app directly yet. Turn on the Messages tab at api.slack.com/apps under App Home.".into(),
        ),
        "restricted_action" | "restricted_action_read_only_channel" => {
            plain("The bot may not write in this Slack channel.".into())
        }
        "ratelimited" => plain("Slack gets too many messages right now. Try again in a few minutes.".into()),
        "" => line.no(said, ""),
        code => plain(format!("Slack refused this: {}.", code.replace('_', " "))),
    }
}

pub(super) async fn who(line: &Line) -> Result<Company, Trouble> {
    let me = ask(line, Ask::post("/auth.test", Content::None).harmless()).await?;
    if words(&me, "/bot_id").is_empty() {
        return Err(Trouble {
            status: 401,
            ..line.trouble(
                "This is the key of a person. Copy the Bot User OAuth Token. It starts with xoxb-.",
            )
        });
    }
    Ok(Company {
        // One workspace can have several bots, and each is another sender.
        id: format!("{}/{}", words(&me, "/team_id"), words(&me, "/bot_id")),
        name: words(&me, "/team"),
    })
}

/// A moment as Slack writes it.
fn stamp(at: DateTime<Utc>) -> String {
    format!("{}.000000", at.timestamp())
}

/// Two of Slack's numbers in the order of time.
fn later<'a>(a: &'a str, b: &'a str) -> &'a str {
    let value = |text: &str| {
        let (whole, part) = text.split_once('.').unwrap_or((text, "0"));
        (
            whole.parse::<i64>().unwrap_or(0),
            part.parse::<i64>().unwrap_or(0),
        )
    };
    if value(a) >= value(b) {
        a
    } else {
        b
    }
}

/// Learn which conversations the bot is in. A new one is read from a little
/// before the last time that somebody asked.
async fn learn_rooms(line: &Line, state: &mut Value, first: bool) -> Result<(), Trouble> {
    let now = Utc::now();
    let listed = state["listed"].as_i64().unwrap_or(0);
    if now.timestamp() - listed < LIST_EVERY && !first {
        return Ok(());
    }
    let begin = if first {
        now - Duration::minutes(2)
    } else {
        DateTime::from_timestamp(listed, 0).unwrap_or(now) - Duration::minutes(2)
    };
    let known = state["rooms"].as_object().cloned().unwrap_or_default();
    let mut rooms = Map::new();
    let mut cursor = String::new();
    loop {
        let question = Ask::get("/users.conversations")
            .with("types", "im,mpim,public_channel,private_channel")
            .with("exclude_archived", "true")
            .with("limit", "200")
            .with("cursor", cursor.clone());
        let page = ask(line, question).await?;
        for room in page["channels"].as_array().into_iter().flatten() {
            let id = words(room, "/id");
            let mut one = known
                .get(&id)
                .cloned()
                .unwrap_or_else(|| json!({ "at": stamp(begin), "direct": room["is_im"] == true }));
            one["name"] = words(room, "/name").into();
            rooms.insert(id, one);
        }
        cursor = words(&page, "/response_metadata/next_cursor");
        if cursor.is_empty() || rooms.len() >= 1_000 {
            break;
        }
    }
    state["rooms"] = Value::Object(rooms);
    state["listed"] = now.timestamp().into();
    Ok(())
}

pub(super) async fn collect(line: &Line, looking: Looking<'_>) -> Result<Collected, Trouble> {
    let Looking { db, state, first } = looking;
    if state["us"].is_null() {
        let me = ask(line, Ask::post("/auth.test", Content::None).harmless()).await?;
        state["us"] = json!({ "user": me["user_id"], "bot": me["bot_id"] });
    }
    learn_rooms(line, state, first).await?;
    // A conversation in a thread is not in the list of a channel.
    let since = Utc::now() - Duration::days(THREAD_DAYS);
    let threads = db
        .active_roots(line.app.id.as_str(), &line.account, since)
        .map_err(|error| Trouble::here(error.to_string()))?;
    let mut places: Vec<(i64, String, Option<String>)> = Vec::new();
    for (id, room) in state["rooms"].as_object().into_iter().flatten() {
        places.push((due(room), id.clone(), None));
    }
    for (channel, root) in threads {
        let key = format!("{channel}/{root}");
        places.push((due(&state["threads"][&key]), channel, Some(root)));
    }
    places.sort_by_key(|(due, _, _)| *due);
    let now = Utc::now().timestamp();
    let mut found = Collected::default();
    for (due, channel, root) in places.into_iter().take(AT_ONCE) {
        if due > now {
            break;
        }
        let (letters, more) = match read(line, state, &channel, root.as_deref()).await {
            Ok(found) => found,
            // It was removed from there, or the thread is gone. The others stay.
            Err(trouble) if trouble.arrived == Arrived::No && trouble.status == 200 => {
                note_read(state, &channel, root.as_deref(), None);
                continue;
            }
            Err(trouble) => return Err(trouble),
        };
        found.letters.extend(letters);
        found.more |= more;
    }
    Ok(found)
}

/// When a place is read next: soon after something happened, less often later.
fn due(room: &Value) -> i64 {
    if !room["rest"].is_null() {
        return 0;
    }
    let read = room["read"].as_i64().unwrap_or(0);
    let heard = room["heard"].as_i64().unwrap_or(0);
    let gap = match read - heard {
        _ if heard == 0 => 15,
        0..=900 => 4,
        901..=86_400 => 10,
        _ => 30,
    };
    if cfg!(test) {
        read
    } else {
        read + gap
    }
}

fn note_read(state: &mut Value, channel: &str, root: Option<&str>, newest: Option<&str>) {
    let now = Utc::now().timestamp();
    let place = match root {
        Some(root) => &mut state["threads"][format!("{channel}/{root}")],
        None => &mut state["rooms"][channel],
    };
    place["read"] = now.into();
    place["rest"] = Value::Null;
    if let Some(newest) = newest {
        place["at"] = newest.into();
        place["heard"] = now.into();
    }
}

/// What is new in one place, and whether there is more. Slack gives the newest
/// first. So `at`, up to where everything was read, moves only after the last
/// page. Until then `rest` says where to go on.
async fn read(
    line: &Line,
    state: &mut Value,
    channel: &str,
    root: Option<&str>,
) -> Result<(Vec<Letter>, bool), Trouble> {
    let place = match root {
        Some(root) => state["threads"][format!("{channel}/{root}")].clone(),
        None => state["rooms"][channel].clone(),
    };
    let after = words(&place, "/at");
    let mut messages: Vec<Value> = Vec::new();
    let mut cursor = words(&place, "/rest/cursor");
    let mut newest = Some(words(&place, "/rest/newest")).filter(|ts| !ts.is_empty());
    let mut anew = false;
    loop {
        let question = match root {
            Some(root) => Ask::get("/conversations.replies").with("ts", root),
            None => Ask::get("/conversations.history"),
        };
        let question = question
            .with("channel", channel)
            .with(
                "oldest",
                if after.is_empty() {
                    root.unwrap_or("0")
                } else {
                    &after
                },
            )
            .with("limit", "100")
            .with("cursor", cursor.clone());
        let page = match ask(line, question).await {
            Ok(page) => page,
            // Slack forgot the page where the last look ended. Each message is
            // kept only once, so it can begin anew.
            Err(trouble)
                if !cursor.is_empty()
                    && !anew
                    && trouble.arrived == Arrived::No
                    && trouble.status == 200 =>
            {
                anew = true;
                cursor.clear();
                messages.clear();
                continue;
            }
            Err(trouble) => return Err(trouble),
        };
        messages.extend(page["messages"].as_array().cloned().unwrap_or_default());
        cursor = words(&page, "/response_metadata/next_cursor");
        if cursor.is_empty() || messages.len() >= AT_MOST {
            break;
        }
    }
    messages.sort_by_key(|a| words(a, "/ts"));
    let mut letters = Vec::new();
    for message in &messages {
        let ts = words(message, "/ts");
        // The message at the top of a thread comes with every look.
        if ts.is_empty() || ts == after || root == Some(ts.as_str()) {
            continue;
        }
        newest = Some(later(newest.as_deref().unwrap_or(&ts), &ts).to_string());
        if let Some(letter) = letter(line, state, channel, message).await? {
            letters.push(letter);
        }
    }
    if cursor.is_empty() {
        note_read(state, channel, root, newest.as_deref());
        return Ok((letters, false));
    }
    let rest = json!({ "cursor": cursor, "newest": newest });
    match root {
        Some(root) => state["threads"][format!("{channel}/{root}")]["rest"] = rest,
        None => state["rooms"][channel]["rest"] = rest,
    }
    Ok((letters, true))
}

async fn letter(
    line: &Line,
    state: &mut Value,
    channel: &str,
    message: &Value,
) -> Result<Option<Letter>, Trouble> {
    let kind = words(message, "/subtype");
    if !matches!(
        kind.as_str(),
        "" | "file_share" | "thread_broadcast" | "bot_message"
    ) {
        return Ok(None);
    }
    let (us, bot) = (words(state, "/us/user"), words(state, "/us/bot"));
    let person = words(message, "/user");
    let by = words(message, "/bot_id");
    let from = if person == us || (!by.is_empty() && by == bot) {
        From::Us
    } else if !by.is_empty() || person.is_empty() {
        From::OtherBot
    } else {
        From::Person
    };
    let raw = words(message, "/text");
    let ours = format!("<@{us}>");
    let mentioned = raw.contains(&ours);
    let name = match from {
        From::Person => name_of(line, state, &person).await,
        _ => String::new(),
    };
    let text = read_text(line, state, &raw.replace(&ours, "")).await;
    let files: Vec<ChatFile> = (message["files"].as_array().into_iter().flatten())
        .map(|file| ChatFile {
            name: words(file, "/name"),
            kind: words(file, "/mimetype"),
            size: file["size"].as_u64().unwrap_or(0),
            from: words(file, "/url_private_download"),
            path: String::new(),
        })
        .collect();
    if text.trim().is_empty() && files.is_empty() && !mentioned {
        return Ok(None);
    }
    let room = &state["rooms"][channel];
    let direct = room["direct"] == true;
    let (ts, thread) = (words(message, "/ts"), words(message, "/thread_ts"));
    let in_thread = !thread.is_empty() && thread != ts;
    Ok(Some(Letter {
        at: at_seconds(&ts),
        channel: channel.to_string(),
        title: match words(room, "/name") {
            name if direct || name.is_empty() => String::new(),
            name => format!("#{name}"),
        },
        direct,
        root: if in_thread && !direct {
            thread.clone()
        } else {
            String::new()
        },
        answers: String::new(),
        person,
        name,
        mentioned,
        text,
        files,
        from,
        // In a private conversation somebody can open a thread as well.
        meta: json!({ "thread": if in_thread { thread } else { String::new() } }),
        id: ts,
    }))
}

/// The name of somebody, asked once. Without the permission it stays empty.
async fn name_of(line: &Line, state: &mut Value, person: &str) -> String {
    if let Some(name) = state["names"][person].as_str() {
        return name.to_string();
    }
    let found = ask(line, Ask::get("/users.info").with("user", person)).await;
    let Ok(found) = found else {
        return String::new();
    };
    let places = [
        "/user/profile/display_name",
        "/user/real_name",
        "/user/name",
    ];
    let name = places
        .iter()
        .map(|place| words(&found, place))
        .find(|name| !name.trim().is_empty())
        .unwrap_or_default();
    if state["names"]
        .as_object()
        .is_some_and(|all| all.len() > 500)
    {
        state["names"] = json!({});
    }
    state["names"][person] = name.clone().into();
    name
}

/// `<@U1> see <https://a.example|our page>` as a person reads it.
async fn read_text(line: &Line, state: &mut Value, text: &str) -> String {
    let mut out = String::new();
    let mut rest = text;
    while let Some((before, after)) = rest.split_once('<') {
        out.push_str(before);
        let Some((mark, after)) = after.split_once('>') else {
            rest = after;
            break;
        };
        let (place, label) = mark.split_once('|').unwrap_or((mark, ""));
        if let Some(person) = place.strip_prefix('@') {
            let name = match label {
                "" => name_of(line, state, person).await,
                label => label.to_string(),
            };
            out.push_str(&format!(
                "@{}",
                if name.is_empty() { "somebody" } else { &name }
            ));
        } else if place.starts_with('#') {
            out.push_str(&format!("#{label}"));
        } else if let Some(word) = place.strip_prefix('!') {
            out.push_str(&format!("@{}", if label.is_empty() { word } else { label }));
        } else if label.is_empty() || place.ends_with(label) {
            out.push_str(place.strip_prefix("mailto:").unwrap_or(place));
        } else {
            out.push_str(&format!("{label} ({place})"));
        }
        rest = after;
    }
    out.push_str(rest);
    out.replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&amp;", "&")
        .trim()
        .to_string()
}

/// The channels that the bot is in.
pub(super) async fn rooms(line: &Line) -> Result<Vec<super::Room>, Trouble> {
    let mut rooms = Vec::new();
    let mut cursor = String::new();
    loop {
        let question = Ask::get("/users.conversations")
            .with("types", "public_channel,private_channel")
            .with("exclude_archived", "true")
            .with("limit", "200")
            .with("cursor", cursor);
        let page = ask(line, question).await?;
        let found = page["channels"].as_array().into_iter().flatten();
        rooms.extend(found.map(|room| super::Room {
            id: words(room, "/id"),
            name: format!("#{}", words(room, "/name")),
        }));
        cursor = words(&page, "/response_metadata/next_cursor");
        if cursor.is_empty() || rooms.len() >= 1_000 {
            return Ok(rooms);
        }
    }
}

pub(super) async fn fetch(line: &Line, file: &ChatFile) -> Result<Vec<u8>, Trouble> {
    let question = Ask {
        file: true,
        ..Ask::get(&file.from)
    };
    let said = line.ask(signed(line, question)).await?;
    let kind = said.headers.get(reqwest::header::CONTENT_TYPE);
    let kind = kind.and_then(|kind| kind.to_str().ok()).unwrap_or("");
    // Without the permission Slack answers with its page to sign in.
    if !said.good() || (kind.starts_with("text/html") && !file.name.contains(".htm")) {
        return Err(line.trouble(
            "Slack does not give out this file. The app needs the permission “files:read”.",
        ));
    }
    Ok(said.bytes)
}

fn thread(to: &Target) -> String {
    if to.root.is_empty() {
        words(&to.meta, "/thread")
    } else {
        to.root.clone()
    }
}

/// Three signs mean something else to Slack, so nobody is called by a text.
fn escaped(text: &str) -> String {
    text.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
}

pub(super) async fn send(line: &Line, to: &Target, text: &str) -> Result<String, Trouble> {
    let mut body = json!({
        "channel": to.channel, "text": escaped(text),
        "unfurl_links": false, "unfurl_media": false,
    });
    let thread = thread(to);
    if !thread.is_empty() {
        body["thread_ts"] = thread.into();
    }
    let sent = ask(line, Ask::post("/chat.postMessage", Content::Json(body))).await?;
    Ok(words(&sent, "/ts"))
}

/// The messages with this text that our bot wrote there since then.
pub(super) async fn find(
    line: &Line,
    to: &Target,
    text: &str,
    since: DateTime<Utc>,
) -> Result<Vec<String>, Trouble> {
    let me = ask(line, Ask::post("/auth.test", Content::None).harmless()).await?;
    let bot = words(&me, "/bot_id");
    let (thread, since) = (thread(to), since - Duration::seconds(5));
    let question = if thread.is_empty() {
        Ask::get("/conversations.history")
    } else {
        Ask::get("/conversations.replies").with("ts", &thread)
    };
    let question = question
        .with("channel", &to.channel)
        .with("oldest", stamp(since))
        .with("limit", "100");
    let page = ask(line, question).await?;
    let wanted = escaped(text);
    let ours = |one: &&Value| {
        let (ts, by) = (words(one, "/ts"), words(one, "/bot_id"));
        // The message at the top of a thread comes too, however old it is.
        !bot.is_empty()
            && by == bot
            && ts != thread
            && at_seconds(&ts).timestamp() >= since.timestamp()
            && words(one, "/text") == wanted
    };
    let found = (page["messages"].as_array().into_iter().flatten()).filter(ours);
    Ok(found.map(|one| words(one, "/ts")).collect())
}

pub(super) async fn send_file(
    line: &Line,
    to: &Target,
    file: &Attached,
) -> Result<String, Trouble> {
    let form = vec![
        ("filename".to_string(), file.name.clone()),
        ("length".to_string(), file.bytes.len().to_string()),
    ];
    let place = ask(
        line,
        Ask::post("/files.getUploadURLExternal", Content::Form(form)).harmless(),
    )
    .await?;
    let (id, address) = (words(&place, "/file_id"), words(&place, "/upload_url"));
    let upload = Ask::post(address, Content::Raw(file.bytes.clone())).harmless();
    let said = line.ask(upload).await.map_err(|trouble| Trouble {
        // Nobody sees the file before the last step.
        arrived: Arrived::No,
        ..trouble
    })?;
    if !said.good() {
        return Err(Trouble {
            arrived: Arrived::No,
            ..line.no(&said, "")
        });
    }
    let mut body = json!({
        "files": [{ "id": id, "title": file.name }],
        "channel_id": to.channel,
    });
    let thread = thread(to);
    if !thread.is_empty() {
        body["thread_ts"] = thread.into();
    }
    ask(
        line,
        Ask::post("/files.completeUploadExternal", Content::Json(body)),
    )
    .await?;
    // Slack gives no number of the message, only the one of the file.
    Ok(id)
}
