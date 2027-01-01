//! Telegram: a bot that the person makes with @BotFather. The computer asks for
//! news and Telegram answers as soon as there is something, so no public
//! address is needed. https://core.telegram.org/bots/api

use super::{at_seconds, Attached, Collected, Later, Looking, Target};
use crate::business::{Company, Trouble};
use crate::chats::line::{words, Ask, Content, Line, Part, Said};
use crate::chats::{ChatFile, From, Letter};
use chrono::Utc;
use serde_json::{json, Value};
use std::time::Duration;

/// How long Telegram holds a question until there is an answer.
const HOLD: u64 = if cfg!(test) { 0 } else { 25 };

fn path(line: &Line, method: &str) -> Result<String, Trouble> {
    // The key is a part of the address, so nothing else may be in it.
    let fits = line.key.split_once(':').is_some_and(|(id, rest)| {
        !id.is_empty()
            && id.bytes().all(|b| b.is_ascii_digit())
            && rest.len() >= 20
            && rest
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b"-_".contains(&b))
    });
    if !fits {
        return Err(Trouble {
            status: 401,
            ..line.trouble("This is no key of a Telegram bot. @BotFather sends it, and it looks like 123456789:AAE…")
        });
    }
    Ok(format!("/bot{}/{method}", line.key))
}

async fn ask(line: &Line, ask: Ask) -> Result<Value, Trouble> {
    let said = line.ask(ask).await?;
    if said.good() && said.value["ok"] == true {
        return Ok(said.value["result"].clone());
    }
    Err(no(line, &said))
}

fn no(line: &Line, said: &Said) -> Trouble {
    let why = said.text("/description");
    let low = why.to_lowercase();
    let plain = |text: &str| Trouble {
        status: said.status,
        arrived: said.arrived,
        ..line.trouble(text)
    };
    if said.status == 409 {
        return plain("Another program reads the messages of this bot at the same time, and Telegram gives them to only one. Close it, or make a bot of its own for Orchevia with @BotFather.");
    }
    if low.contains("bot was blocked") || low.contains("user is deactivated") {
        return plain(
            "This person blocked the bot or left Telegram, so nothing can be sent to them.",
        );
    }
    if low.contains("bot was kicked") || low.contains("not a member") {
        return plain("The bot is not in this group any more. Add it again in Telegram.");
    }
    if low.contains("can't initiate conversation") {
        return plain("A Telegram bot can only write to people who wrote to it first.");
    }
    if said.status == 404 && why == "Not Found" {
        return line.key_refused("");
    }
    line.no(said, &why)
}

pub(super) async fn who(line: &Line) -> Result<Company, Trouble> {
    let me = ask(line, Ask::get(path(line, "getMe")?)).await?;
    let hook = ask(line, Ask::get(path(line, "getWebhookInfo")?)).await?;
    let address = words(&hook, "/url");
    if !address.is_empty() {
        let host = reqwest::Url::parse(&address).ok();
        let host = host.and_then(|url| url.host_str().map(String::from));
        return Err(line.trouble(format!(
            "The messages of this bot already go to another program ({}), and Telegram gives them to only one. Make a bot of its own for Orchevia with @BotFather.",
            host.unwrap_or_default()
        )));
    }
    Ok(Company {
        id: words(&me, "/id"),
        name: format!("@{}", words(&me, "/username")),
    })
}

pub(super) async fn collect(line: &Line, looking: Looking<'_>) -> Result<Collected, Trouble> {
    let state = looking.state;
    if state["us"].is_null() {
        let us = who(line).await?;
        state["us"] = json!({ "id": us.id, "name": us.name });
    }
    // Telegram keeps what waits for a day, and after a quiet week it can go on
    // with lower numbers. An old place would then skip what is new.
    let now = Utc::now().timestamp();
    let noted = state["noted"].as_i64().unwrap_or(0);
    let offset = state["offset"]
        .as_i64()
        .filter(|_| now - noted < 24 * 3_600)
        .unwrap_or(0);
    let hold = if looking.first { 0 } else { HOLD };
    let question = Ask {
        waits: Duration::from_secs(hold),
        ..Ask::post(
            path(line, "getUpdates")?,
            Content::Json(json!({
                "offset": offset, "timeout": hold, "limit": 100,
                "allowed_updates": ["message", "edited_message"],
            })),
        )
        .harmless()
    };
    let updates = ask(line, question).await?;
    let updates = updates.as_array().cloned().unwrap_or_default();
    let us = (words(state, "/us/id"), words(state, "/us/name"));
    let mut found = Collected {
        more: updates.len() == 100,
        ..Collected::default()
    };
    for update in &updates {
        if let Some(id) = update["update_id"].as_i64() {
            // Telegram forgets everything before this with the next question.
            state["offset"] = (id + 1).into();
        }
        let read = |kind: &str| letter(update.get(kind)?, (&us.0, &us.1));
        found.letters.extend(read("message"));
        found
            .later
            .extend(read("edited_message").map(Box::new).map(Later::Changed));
    }
    if updates.is_empty() {
        // Nothing waits, so the next question needs no place.
        state["offset"] = 0.into();
    }
    state["noted"] = now.into();
    Ok(found)
}

fn letter(message: &Value, (us, our_name): (&str, &str)) -> Option<Letter> {
    let chat = &message["chat"];
    let kind = chat["type"].as_str()?;
    if kind == "channel" {
        return None;
    }
    let from = &message["from"];
    let person = words(from, "/id");
    let text = [&message["text"], &message["caption"]];
    let text = text.iter().find_map(|one| one.as_str()).unwrap_or_default();
    let files = files(message);
    let mut text = text.to_string();
    if let Some(place) = message.get("location") {
        text = format!(
            "{text}\n[Location: {}, {}]",
            place["latitude"], place["longitude"]
        );
    }
    if let Some(card) = message.get("contact") {
        let name = [words(card, "/first_name"), words(card, "/last_name")].join(" ");
        text = format!(
            "{text}\n[Contact: {}, {}]",
            name.trim(),
            words(card, "/phone_number")
        );
    }
    if text.trim().is_empty() && files.is_empty() {
        // Somebody came or left, or a sticker.
        return None;
    }
    let named = text.to_lowercase().contains(&our_name.to_lowercase());
    let answered = &message["reply_to_message"];
    let to_us = words(answered, "/from/id") == us;
    if named {
        text = without(&text, our_name);
    }
    let topic = if message["is_topic_message"] == true {
        message["message_thread_id"].clone()
    } else {
        Value::Null
    };
    let name = [words(from, "/first_name"), words(from, "/last_name")].join(" ");
    Some(Letter {
        id: words(message, "/message_id"),
        channel: words(chat, "/id"),
        title: words(chat, "/title"),
        direct: kind == "private",
        root: String::new(),
        answers: words(answered, "/message_id"),
        from: if person == us {
            From::Us
        } else if from["is_bot"] == true || person.is_empty() {
            From::OtherBot
        } else {
            From::Person
        },
        person,
        name: name.trim().to_string(),
        mentioned: named || to_us,
        text,
        files,
        at: at_seconds(&words(message, "/date")),
        meta: json!({ "topic": topic }),
    })
}

/// The text without the name of the bot, in whatever letters somebody wrote it.
fn without(text: &str, name: &str) -> String {
    let words = text.split(' ');
    let rest: Vec<&str> = words
        .filter(|word| {
            !word
                .trim_end_matches([',', ':', '!', '?', '.'])
                .eq_ignore_ascii_case(name)
        })
        .collect();
    rest.join(" ").trim().to_string()
}

fn files(message: &Value) -> Vec<ChatFile> {
    let one = |value: &Value, name: &str| {
        let own = words(value, "/file_name");
        ChatFile {
            name: if own.is_empty() { name.into() } else { own },
            kind: words(value, "/mime_type"),
            size: value["file_size"].as_u64().unwrap_or(0),
            from: words(value, "/file_id"),
            path: String::new(),
        }
    };
    let mut found = Vec::new();
    // The same picture in several sizes, the largest at the end.
    if let Some(largest) = message["photo"].as_array().and_then(|all| all.last()) {
        found.push(one(largest, "photo.jpg"));
    }
    for (part, name) in [
        ("document", "document"),
        ("voice", "voice.ogg"),
        ("audio", "audio.mp3"),
        ("video", "video.mp4"),
        ("video_note", "video.mp4"),
    ] {
        if let Some(value) = message.get(part) {
            found.push(one(value, name));
        }
    }
    found.retain(|file| !file.from.is_empty());
    found
}

pub(super) async fn fetch(line: &Line, file: &ChatFile) -> Result<Vec<u8>, Trouble> {
    let found = ask(
        line,
        Ask::get(path(line, "getFile")?).with("file_id", &file.from),
    )
    .await?;
    let place = words(&found, "/file_path");
    if place.is_empty() || place.contains("..") {
        return Err(line.trouble("Telegram does not give out this file any more."));
    }
    let said = line
        .ask(Ask {
            file: true,
            ..Ask::get(format!("/file{}", path(line, &place)?))
        })
        .await?;
    if !said.good() {
        return Err(no(line, &said));
    }
    Ok(said.bytes)
}

/// Groups get the answer under the message that it is for.
fn answers(to: &Target) -> Option<Value> {
    let id: i64 = to.answers.parse().ok().filter(|_| !to.direct)?;
    Some(json!({ "message_id": id, "allow_sending_without_reply": true }))
}

pub(super) async fn send(line: &Line, to: &Target, text: &str) -> Result<String, Trouble> {
    let mut body = json!({
        "chat_id": to.channel,
        "text": text,
        "link_preview_options": { "is_disabled": true },
    });
    if let Some(answers) = answers(to) {
        body["reply_parameters"] = answers;
    }
    if !to.meta["topic"].is_null() {
        body["message_thread_id"] = to.meta["topic"].clone();
    }
    let sent = ask(
        line,
        Ask::post(path(line, "sendMessage")?, Content::Json(body)),
    )
    .await?;
    Ok(words(&sent, "/message_id"))
}

pub(super) async fn send_file(
    line: &Line,
    to: &Target,
    file: &Attached,
) -> Result<String, Trouble> {
    let mut parts = vec![Part::text("chat_id", &to.channel)];
    if let Some(answers) = answers(to) {
        parts.push(Part::text("reply_parameters", answers.to_string()));
    }
    if !to.meta["topic"].is_null() {
        parts.push(Part::text(
            "message_thread_id",
            to.meta["topic"].to_string(),
        ));
    }
    parts.push(Part::file("document", file));
    let sent = ask(
        line,
        Ask::post(path(line, "sendDocument")?, Content::Parts(parts)),
    )
    .await?;
    Ok(words(&sent, "/message_id"))
}
