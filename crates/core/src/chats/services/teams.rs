//! Microsoft Teams: a bot that the person makes in the Developer Portal, without
//! an Azure subscription. Messages come by way of the receiver of the person,
//! answers go out from this computer.
//! https://learn.microsoft.com/azure/bot-service/rest-api/

use super::Target;
use crate::business::{Company, Trouble};
use crate::chats::line::{words, Ask, Content, Line, Said};
use crate::chats::{ChatFile, From, Letter};
use chrono::{DateTime, Utc};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::sync::{Mutex, PoisonError};
use std::time::{Duration, Instant};

const SIGN_IN: &str = "https://login.microsoftonline.com";
const KEYS: &str = "https://login.botframework.com/v1/.well-known/keys";
const ISSUER: &str = "https://api.botframework.com";
/// A clock can be wrong by this much.
const TOLERANCE: i64 = 300;
const KEYS_FOR: Duration = Duration::from_secs(20 * 3_600);

/// What opens the way to answer, for the hour that Microsoft gives it.
static TOKENS: Mutex<Option<HashMap<String, (String, Instant)>>> = Mutex::new(None);
static PUBLIC_KEYS: Mutex<Option<(Value, Instant)>> = Mutex::new(None);

fn at(line: &Line, address: &str) -> String {
    if cfg!(test) {
        let path = reqwest::Url::parse(address).map(|url| url.path().to_string());
        return format!("{}{}", line.base, path.unwrap_or_default());
    }
    address.to_string()
}

fn bot(line: &Line) -> String {
    line.setting("bot").to_lowercase()
}

async fn token(line: &Line) -> Result<String, Trouble> {
    let name = crate::standing::digest(&json!([bot(line), line.key, line.base]));
    {
        let tokens = TOKENS.lock().unwrap_or_else(PoisonError::into_inner);
        let known = tokens.as_ref().and_then(|all| all.get(&name));
        if let Some((token, _)) = known.filter(|(_, until)| *until > Instant::now()) {
            return Ok(token.clone());
        }
    }
    // A bot of the portal belongs to Microsoft's own place. One that an admin
    // made can belong to the organisation.
    let mut places = vec!["botframework.com"];
    places.extend(Some(line.setting("tenant")).filter(|one| !one.is_empty()));
    let mut last = None;
    for place in places {
        let form = vec![
            ("grant_type".to_string(), "client_credentials".to_string()),
            ("client_id".into(), bot(line)),
            ("client_secret".into(), line.key.clone()),
            ("scope".into(), format!("{ISSUER}/.default")),
        ];
        let place = crate::web_request::percent(place);
        let address = at(line, &format!("{SIGN_IN}/{place}/oauth2/v2.0/token"));
        let said = line
            .ask(Ask::post(address, Content::Form(form)).harmless())
            .await?;
        let token = said.text("/access_token");
        if said.good() && !token.is_empty() {
            let lasts = said.value["expires_in"].as_u64().unwrap_or(3_600);
            let until = Instant::now() + Duration::from_secs(lasts.saturating_sub(300));
            let mut tokens = TOKENS.lock().unwrap_or_else(PoisonError::into_inner);
            let tokens = tokens.get_or_insert_with(HashMap::new);
            tokens.insert(name, (token.clone(), until));
            return Ok(token);
        }
        last = Some(said);
    }
    let said = last.ok_or_else(|| line.trouble("Microsoft did not answer."))?;
    let why = said.text("/error_description");
    if why.contains("AADSTS7000222") {
        return Err(line.key_refused(" The client secret of the bot has ended."));
    }
    if matches!(said.status, 400 | 401) {
        return Err(line.key_refused(" Check the bot ID too."));
    }
    Err(line.no(&said, &why))
}

pub(super) async fn who(line: &Line) -> Result<Company, Trouble> {
    token(line).await?;
    let id = bot(line);
    Ok(Company {
        name: format!("Bot {}", id.split('-').next().unwrap_or_default()),
        id,
    })
}

// -- What comes ----------------------------------------------------------------------

fn part(text: &str) -> Option<Vec<u8>> {
    crate::outlook::sign_in::from_base64url(text)
}

async fn public_keys(line: &Line, new: bool) -> Result<Value, Trouble> {
    {
        let known = PUBLIC_KEYS.lock().unwrap_or_else(PoisonError::into_inner);
        if let Some((keys, _)) = (known.as_ref()).filter(|(_, at)| !new && at.elapsed() < KEYS_FOR)
        {
            return Ok(keys.clone());
        }
    }
    let said = line.ask(Ask::get(at(line, KEYS))).await?;
    if !said.good() || !said.value["keys"].is_array() {
        return Err(Trouble {
            again: true,
            ..line.no(&said, "")
        });
    }
    let mut known = PUBLIC_KEYS.lock().unwrap_or_else(PoisonError::into_inner);
    *known = Some((said.value.clone(), Instant::now()));
    Ok(said.value)
}

/// Whether Microsoft signed this delivery for our bot. `came`: when the
/// receiver got it, because this computer can take it much later.
pub(super) async fn is_from_microsoft(
    line: &Line,
    body: &Value,
    authorization: &str,
    came: i64,
) -> Result<bool, Trouble> {
    let Some(token) = authorization.strip_prefix("Bearer ") else {
        return Ok(false);
    };
    let parts: Vec<&str> = token.split('.').collect();
    let [head, claims, signature] = parts.as_slice() else {
        return Ok(false);
    };
    let read = |text: &str| -> Value {
        part(text)
            .and_then(|bytes| serde_json::from_slice(&bytes).ok())
            .unwrap_or_default()
    };
    let (header, said) = (read(head), read(claims));
    let came = came / 1_000;
    let time = |name: &str| said[name].as_i64();
    let fits = header["alg"] == "RS256"
        && said["iss"] == ISSUER
        && words(&said, "/aud").to_lowercase() == bot(line)
        && time("exp").is_some_and(|at| at + TOLERANCE >= came)
        && time("nbf").is_none_or(|at| at - TOLERANCE <= came);
    // A key of Microsoft also signs for other channels than Teams.
    let service = |text: String| text.trim_end_matches('/').to_lowercase();
    let signed_for = service(words(&said, "/serviceurl"));
    let is_teams = body["channelId"] == "msteams"
        && !signed_for.is_empty()
        && signed_for == service(words(body, "/serviceUrl"))
        && !tenant(body).is_empty();
    if !fits || !is_teams {
        return Ok(false);
    }
    let Some(signature) = part(signature) else {
        return Ok(false);
    };
    let kid = words(&header, "/kid");
    let find = |keys: &Value| {
        let all = keys["keys"].as_array().into_iter().flatten();
        all.clone().find(|key| words(key, "/kid") == kid).cloned()
    };
    let mut key = find(&public_keys(line, false).await?);
    if key.is_none() {
        // Microsoft changes its keys now and then.
        key = find(&public_keys(line, true).await?);
    }
    let Some(key) = key else {
        return Ok(false);
    };
    let meant = key["endorsements"]
        .as_array()
        .is_some_and(|all| all.iter().any(|one| one == "msteams"));
    let (Some(n), Some(e)) = (part(&words(&key, "/n")), part(&words(&key, "/e"))) else {
        return Ok(false);
    };
    let key = aws_lc_rs::signature::RsaPublicKeyComponents { n, e };
    let signed = format!("{head}.{claims}");
    let rule = &aws_lc_rs::signature::RSA_PKCS1_2048_8192_SHA256;
    Ok(meant && key.verify(rule, signed.as_bytes(), &signature).is_ok())
}

/// The organisation that a message comes from.
fn tenant(body: &Value) -> String {
    let tenant = words(body, "/channelData/tenant/id");
    tenant.trim().to_lowercase()
}

pub(super) fn read(state: &mut Value, line: &Line, body: &Value) -> Option<Letter> {
    if body["type"] != "message" {
        return None;
    }
    // Only the own organisation: the one that the person named, or the first.
    let tenant = tenant(body);
    let ours = match line.setting("tenant") {
        "" => words(state, "/tenant"),
        named => named.to_lowercase(),
    };
    if ours.is_empty() {
        state["tenant"] = tenant.into();
    } else if ours != tenant {
        return None;
    }
    let person = words(body, "/from/id");
    let conversation = words(body, "/conversation/id");
    let (channel, root) = match conversation.split_once(";messageid=") {
        Some((channel, root)) => (channel.to_string(), root.to_string()),
        None => (conversation.clone(), String::new()),
    };
    let kind = words(body, "/conversation/conversationType");
    let mut text = words(body, "/text");
    let (us, mut mentioned) = (words(body, "/recipient/id"), false);
    for one in body["entities"].as_array().into_iter().flatten() {
        if one["type"] == "mention" && words(one, "/mentioned/id") == us {
            mentioned = true;
            text = text.replace(&words(one, "/text"), "");
        }
    }
    let files: Vec<ChatFile> = (body["attachments"].as_array().into_iter().flatten())
        .filter(|one| !words(one, "/name").is_empty())
        .map(|one| ChatFile {
            name: words(one, "/name"),
            kind: words(one, "/content/fileType"),
            ..ChatFile::default()
        })
        .collect();
    let text = text.replace("&nbsp;", " ").trim().to_string();
    if text.is_empty() && files.is_empty() && !mentioned {
        return None;
    }
    let at = DateTime::parse_from_rfc3339(&words(body, "/timestamp"));
    Some(Letter {
        id: words(body, "/id"),
        title: words(body, "/channelData/channel/name"),
        direct: kind == "personal",
        // A group chat has no threads, so it is one conversation.
        root: if kind == "groupChat" {
            "group".into()
        } else {
            root
        },
        channel,
        from: if person.starts_with("28:") {
            From::OtherBot
        } else {
            From::Person
        },
        person,
        name: words(body, "/from/name"),
        mentioned,
        text,
        files,
        at: at.map_or_else(|_| Utc::now(), |at| at.with_timezone(&Utc)),
        meta: json!({ "service": words(body, "/serviceUrl"), "conversation": conversation }),
        answers: String::new(),
    })
}

pub(super) async fn fetch(line: &Line, _file: &ChatFile) -> Result<Vec<u8>, Trouble> {
    Err(line.trouble("Teams gives no files to a bot with a client secret. Open the file in Teams."))
}

// -- What goes out ---------------------------------------------------------------------

fn no(line: &Line, said: &Said) -> Trouble {
    let code = ["/error/code", "/errorCode"]
        .iter()
        .map(|place| said.text(place))
        .find(|code| !code.is_empty())
        .unwrap_or_default();
    let meaning = match code.as_str() {
        "ConversationBlockedByUser" => "This person blocked the bot in Teams.",
        "BotNotInConversationRoster" | "ForbiddenOperationException" => {
            "The bot is not in this Teams conversation any more. Add it there again."
        }
        "BotDisabledByAdmin" => "An admin of your organisation turned this bot off.",
        "ConversationNotFound" => "This Teams conversation is not there any more.",
        "MessageSizeTooBig" => "This message is too long for Teams.",
        _ => return line.no(said, &said.text("/error/message")),
    };
    Trouble {
        status: said.status,
        arrived: said.arrived,
        ..line.trouble(meaning)
    }
}

pub(super) async fn send(line: &Line, to: &Target, text: &str) -> Result<String, Trouble> {
    let service = words(&to.meta, "/service");
    if service.is_empty() {
        return Err(
            line.trouble("In Teams a bot can only answer where somebody wrote to it first.")
        );
    }
    let conversation = match words(&to.meta, "/conversation") {
        conversation if conversation.is_empty() => to.channel.clone(),
        conversation => conversation,
    };
    let conversation = crate::web_request::percent(&conversation);
    let address = format!(
        "{}/v3/conversations/{conversation}/activities",
        service.trim_end_matches('/')
    );
    let body = json!({ "type": "message", "textFormat": "markdown", "text": text });
    let token = token(line).await?;
    let question =
        Ask::post(address, Content::Json(body)).header("authorization", format!("Bearer {token}"));
    let said = line.ask(question).await?;
    if !said.good() {
        return Err(no(line, &said));
    }
    Ok(said.text("/id"))
}
