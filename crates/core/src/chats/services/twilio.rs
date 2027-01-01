//! WhatsApp by way of Twilio. The computer reads the list of messages, so no
//! public address is needed. https://www.twilio.com/docs/messaging/api

use super::{Collected, Looking, Target};
use crate::business::{Company, Trouble};
use crate::chats::line::{words, Ask, Content, Line, Said};
use crate::chats::{ChatFile, From, Letter};
use chrono::{DateTime, Duration, Utc};
use serde_json::{json, Value};

/// How many messages are remembered, so that none counts twice.
const KNOWN: usize = 400;

fn signed(line: &Line, ask: Ask) -> Ask {
    let user = match line.setting("keySid") {
        "" => line.setting("sid"),
        key => key,
    };
    let pair = crate::web_request::base64(format!("{user}:{}", line.key).as_bytes());
    ask.header("authorization", format!("Basic {pair}"))
}

fn path(line: &Line, rest: &str) -> String {
    format!(
        "/2010-04-01/Accounts/{}/{rest}",
        crate::web_request::percent(line.setting("sid"))
    )
}

fn phone(number: &str) -> String {
    let digits: String = number.chars().filter(char::is_ascii_digit).collect();
    format!("whatsapp:+{digits}")
}

async fn ask(line: &Line, ask: Ask) -> Result<Value, Trouble> {
    let said = line.ask(signed(line, ask)).await?;
    if said.good() {
        return Ok(said.value);
    }
    Err(no(line, &said))
}

fn no(line: &Line, said: &Said) -> Trouble {
    let code = said.text("/code");
    if matches!(code.as_str(), "20003" | "20404") || said.status == 401 {
        return line.key_refused(" Check the Account SID too.");
    }
    if let Some(meaning) = super::whatsapp::meaning(&code) {
        return Trouble {
            status: said.status,
            arrived: said.arrived,
            ..line.trouble(meaning)
        };
    }
    line.no(said, &said.text("/message"))
}

pub(super) async fn who(line: &Line) -> Result<Company, Trouble> {
    let question = Ask::get(path(line, "Messages.json"))
        .with("To", phone(line.setting("number")))
        .with("PageSize", "1");
    ask(line, question).await?;
    let number = phone(line.setting("number")).replace("whatsapp:", "");
    Ok(Company {
        // One account can have several numbers, and each is another sender.
        id: format!("{}/{number}", line.setting("sid")),
        name: number,
    })
}

fn time(message: &Value) -> DateTime<Utc> {
    let places = ["/date_sent", "/date_created"];
    places
        .iter()
        .find_map(|place| DateTime::parse_from_rfc2822(&words(message, place)).ok())
        .map_or_else(Utc::now, |at| at.with_timezone(&Utc))
}

pub(super) async fn collect(line: &Line, looking: Looking<'_>) -> Result<Collected, Trouble> {
    let Looking { state, first, .. } = looking;
    let now = Utc::now();
    let last = state["at"]
        .as_i64()
        .and_then(|at| DateTime::from_timestamp(at, 0));
    // Twilio sorts by whole days, and a message can arrive a little late.
    let since = (last.unwrap_or(now) - Duration::minutes(30)).max(now - Duration::days(7));
    let mut known: Vec<String> = (state["known"].as_array().into_iter().flatten())
        .filter_map(|one| one.as_str().map(String::from))
        .collect();
    let mut next = None;
    let mut found = Collected::default();
    for _ in 0..20 {
        let question = match next.take() {
            Some(next) => Ask::get(next),
            None => Ask::get(path(line, "Messages.json"))
                .with("To", phone(line.setting("number")))
                .with("DateSent>", since.format("%Y-%m-%d").to_string())
                .with("PageSize", "100"),
        };
        let page = ask(line, question).await?;
        let messages = page["messages"].as_array().cloned().unwrap_or_default();
        // The newest is first. A page without anything new is the last one.
        let mut news = false;
        for message in &messages {
            let id = words(message, "/sid");
            if !words(message, "/direction").starts_with("inbound") || known.contains(&id) {
                continue;
            }
            news = true;
            known.push(id);
            found.letters.push(letter(line, message).await?);
        }
        let more = words(&page, "/next_page_uri");
        if more.is_empty() || !news || first {
            break;
        }
        next = Some(more);
    }
    found.letters.sort_by_key(|letter| letter.at);
    let extra = known.len().saturating_sub(KNOWN);
    known.drain(..extra);
    state["known"] = json!(known);
    state["at"] = now.timestamp().into();
    Ok(found)
}

async fn letter(line: &Line, message: &Value) -> Result<Letter, Trouble> {
    let (id, from) = (words(message, "/sid"), words(message, "/from"));
    let number = from.trim_start_matches("whatsapp:").to_string();
    let mut files = Vec::new();
    if words(message, "/num_media").parse::<u32>().unwrap_or(0) > 0 {
        let list = ask(
            line,
            Ask::get(path(line, &format!("Messages/{id}/Media.json"))),
        )
        .await?;
        for one in list["media_list"].as_array().into_iter().flatten() {
            let kind = words(one, "/content_type");
            let end = kind.rsplit('/').next().unwrap_or("bin").to_string();
            files.push(ChatFile {
                name: format!("file.{}", if end == "jpeg" { "jpg" } else { &end }),
                kind,
                size: 0,
                from: path(line, &format!("Messages/{id}/Media/{}", words(one, "/sid"))),
                path: String::new(),
            });
        }
    }
    Ok(Letter {
        id,
        channel: number.clone(),
        direct: true,
        person: number.clone(),
        // Twilio shows no name in its list.
        name: number,
        text: words(message, "/body"),
        files,
        at: time(message),
        from: From::Person,
        ..Letter::default()
    })
}

pub(super) async fn fetch(line: &Line, file: &ChatFile) -> Result<Vec<u8>, Trouble> {
    let question = Ask {
        file: true,
        ..Ask::get(&file.from)
    };
    let mut said = line.ask(signed(line, question)).await?;
    if (300..400).contains(&said.status) {
        // The file waits at another address for a short time. No key goes there.
        let place = said.headers.get(reqwest::header::LOCATION);
        let place = place.and_then(|place| place.to_str().ok()).unwrap_or("");
        said = line
            .ask(Ask {
                file: true,
                open: true,
                ..Ask::get(place)
            })
            .await?;
    }
    if !said.good() {
        return Err(no(line, &said));
    }
    Ok(said.bytes)
}

async fn message(
    line: &Line,
    to: &Target,
    mut form: Vec<(String, String)>,
) -> Result<String, Trouble> {
    form.push(("From".into(), phone(line.setting("number"))));
    form.push(("To".into(), phone(&to.channel)));
    let sent = ask(
        line,
        Ask::post(path(line, "Messages.json"), Content::Form(form)),
    )
    .await?;
    Ok(words(&sent, "/sid"))
}

pub(super) async fn send(line: &Line, to: &Target, text: &str) -> Result<String, Trouble> {
    message(line, to, vec![("Body".into(), text.into())]).await
}

/// A message that Meta approved before, by its number at Twilio.
pub(crate) async fn send_template(
    line: &Line,
    to: &Target,
    name: &str,
    values: &[String],
) -> Result<String, Trouble> {
    let values: serde_json::Map<String, Value> = (values.iter().enumerate())
        .map(|(at, value)| ((at + 1).to_string(), value.clone().into()))
        .collect();
    let mut form = vec![("ContentSid".to_string(), name.to_string())];
    if !values.is_empty() {
        form.push(("ContentVariables".into(), Value::Object(values).to_string()));
    }
    message(line, to, form).await
}

/// The messages with this text that are there since then.
pub(super) async fn find(
    line: &Line,
    to: &Target,
    text: &str,
    since: DateTime<Utc>,
) -> Result<Vec<String>, Trouble> {
    let question = Ask::get(path(line, "Messages.json"))
        .with("From", phone(line.setting("number")))
        .with("To", phone(&to.channel))
        .with("PageSize", "20");
    let page = ask(line, question).await?;
    let fits =
        |one: &&Value| words(one, "/body") == text && time(one) >= since - Duration::seconds(5);
    let found = (page["messages"].as_array().into_iter().flatten()).filter(fits);
    Ok(found.map(|one| words(one, "/sid")).collect())
}
