//! WhatsApp Business straight from Meta. Messages come by way of the receiver
//! of the person (`receiver.rs`), answers go out from this computer.
//! https://developers.facebook.com/documentation/business-messaging/whatsapp

use super::{at_seconds, kind_of, Attached, Collected, Target};
use crate::business::{Company, Trouble};
use crate::chats::line::{words, Ask, Content, Line, Part, Said};
use crate::chats::{ChatFile, From, Letter};
use serde_json::{json, Value};

fn signed(line: &Line, ask: Ask) -> Ask {
    ask.header("authorization", format!("Bearer {}", line.key))
}

async fn ask(line: &Line, ask: Ask) -> Result<Value, Trouble> {
    let said = line.ask(signed(line, ask)).await?;
    if said.good() && said.value.get("error").is_none() {
        return Ok(said.value);
    }
    Err(no(line, &said))
}

/// What the numbers of Meta mean for a person.
pub(super) fn meaning(code: &str) -> Option<&'static str> {
    Some(match code {
        "131047" | "63016" => "The customer wrote more than 24 hours ago, so WhatsApp takes only a message that Meta approved as a template.",
        "131026" | "63024" => "This number cannot get the message: it has no WhatsApp, an old version, or did not accept the terms.",
        "131030" => "With the test number of Meta you can only write to numbers that you added in the Meta app first.",
        "131042" => "WhatsApp needs a way to pay before it sends more messages. Add one in the WhatsApp Manager of Meta.",
        "131049" | "130472" => "Meta held this message back so that people do not get too many. Try again tomorrow, or wait until the customer writes.",
        "131056" | "130429" | "80007" | "4" | "63018" => "WhatsApp gets too many messages right now. Try again in a few minutes.",
        "131031" | "368" => "Meta restricted this WhatsApp account. Look at the reason in the WhatsApp Manager.",
        "133010" => "This number is not registered with WhatsApp yet. Finish its setup in the Meta app.",
        "132000" | "132012" => "The values do not fit the template. Count the places like {{1}} in it.",
        "132001" => "There is no approved template with this name in this language.",
        "63015" => "With the WhatsApp Sandbox of Twilio, people first have to send the join code. It ends after three days.",
        "21610" => "This person asked to get no more messages (STOP).",
        _ => return None,
    })
}

fn no(line: &Line, said: &Said) -> Trouble {
    let code = said.text("/error/code");
    if code == "190" {
        return line.key_refused(
            " The key that Meta shows at first ends after a few hours. One of a system user stays.",
        );
    }
    if let Some(meaning) = meaning(&code) {
        return Trouble {
            status: said.status,
            arrived: said.arrived,
            ..line.trouble(meaning)
        };
    }
    let details = said.text("/error/error_data/details");
    let words = if details.is_empty() {
        said.text("/error/message")
    } else {
        details
    };
    line.no(said, &words)
}

fn number(line: &Line) -> String {
    let digits = line.setting("number").bytes();
    digits.filter(u8::is_ascii_digit).map(char::from).collect()
}

/// Without the app secret nobody can tell who wrote a message.
pub(super) fn needs_secret(line: &Line) -> Result<(), Trouble> {
    if line.second.is_empty() {
        return Err(line.trouble(format!(
            "The app secret of the connection “{}” is missing. Without it Orchevia cannot tell whether a message really comes from Meta, so it takes none. Copy it from the Meta app under App settings and Basic, and save it in Settings under Apps.",
            line.account
        )));
    }
    Ok(())
}

/// Meta says no to a proof that was made with the secret of another app. Every
/// other answer says nothing about the secret.
async fn secret_fits(line: &Line) -> Result<(), Trouble> {
    let key = aws_lc_rs::hmac::Key::new(aws_lc_rs::hmac::HMAC_SHA256, line.second.as_bytes());
    let proof = aws_lc_rs::hmac::sign(&key, line.key.as_bytes());
    let proof: String = (proof.as_ref().iter())
        .map(|byte| format!("{byte:02x}"))
        .collect();
    let question = Ask::get(format!("/{}", number(line)))
        .with("fields", "id")
        .with("appsecret_proof", proof);
    let said = line.ask(signed(line, question)).await?;
    if !said.good() && said.text("/error/message").contains("appsecret_proof") {
        return Err(line.trouble("This app secret and this access token are not of the same Meta app. Copy the app secret of the app that the token was made for. It stands under App settings and Basic."));
    }
    Ok(())
}

pub(super) async fn who(line: &Line) -> Result<Company, Trouble> {
    needs_secret(line)?;
    let question =
        Ask::get(format!("/{}", number(line))).with("fields", "display_phone_number,verified_name");
    let me = ask(line, question).await?;
    let (name, phone) = (
        words(&me, "/verified_name"),
        words(&me, "/display_phone_number"),
    );
    if phone.is_empty() {
        return Err(line.trouble("This is no phone number ID. It stands in the Meta app under WhatsApp and API Setup, below the number."));
    }
    secret_fits(line).await?;
    // Meta brings the messages of an account only to apps that asked for them.
    // Asking once more changes nothing.
    let business: String = (line.setting("business").chars())
        .filter(char::is_ascii_digit)
        .collect();
    if !business.is_empty() {
        let path = format!("/{business}/subscribed_apps");
        ask(line, Ask::post(path, Content::None).harmless()).await?;
    }
    Ok(Company {
        id: number(line),
        name: if name.is_empty() {
            phone
        } else {
            format!("{name}, {phone}")
        },
    })
}

/// Whether Meta signed these bytes.
pub(super) fn is_signed(line: &Line, body: &str, signature: &str) -> bool {
    if line.second.is_empty() {
        return false;
    }
    let Some(given) = signature.strip_prefix("sha256=").and_then(from_hex) else {
        return false;
    };
    let key = aws_lc_rs::hmac::Key::new(aws_lc_rs::hmac::HMAC_SHA256, line.second.as_bytes());
    aws_lc_rs::hmac::verify(&key, body.as_bytes(), &given).is_ok()
}

fn from_hex(text: &str) -> Option<Vec<u8>> {
    let pairs = text.as_bytes().chunks(2);
    pairs
        .map(|pair| {
            let pair = std::str::from_utf8(pair)
                .ok()
                .filter(|pair| pair.len() == 2)?;
            u8::from_str_radix(pair, 16).ok()
        })
        .collect()
}

/// What one delivery of Meta holds.
pub(super) fn read(line: &Line, body: &Value, found: &mut Collected) {
    let entries = body["entry"].as_array().into_iter().flatten();
    for change in entries.flat_map(|one| one["changes"].as_array().into_iter().flatten()) {
        let value = &change["value"];
        // One address can get the messages of several numbers.
        if words(value, "/metadata/phone_number_id") != number(line) {
            continue;
        }
        let contacts = value["contacts"].as_array().cloned().unwrap_or_default();
        for message in value["messages"].as_array().into_iter().flatten() {
            found
                .letters
                .extend(letter(message, &contacts, From::Person));
        }
        // What the business wrote in the WhatsApp app on its phone.
        for message in value["message_echoes"].as_array().into_iter().flatten() {
            found.letters.extend(letter(message, &contacts, From::Us));
        }
        for status in value["statuses"].as_array().into_iter().flatten() {
            if status["status"] != "failed" {
                continue;
            }
            let error = &status["errors"][0];
            let code = words(error, "/code");
            let why = meaning(&code).map_or_else(
                || {
                    [words(error, "/error_data/details"), words(error, "/title")]
                        .into_iter()
                        .find(|one| !one.is_empty())
                        .unwrap_or_default()
                },
                String::from,
            );
            found.failed.push((words(status, "/id"), why));
        }
    }
}

fn letter(message: &Value, contacts: &[Value], from: From) -> Option<Letter> {
    let kind = words(message, "/type");
    // Somebody wrote from it, or the business wrote to it.
    let person = [
        words(message, if from == From::Us { "/to" } else { "/from" }),
        words(message, "/from_user_id"),
    ];
    let person = person.into_iter().find(|one| !one.is_empty())?;
    let body = &message[kind.as_str()];
    let mut files = Vec::new();
    let text = match kind.as_str() {
        "text" => words(message, "/text/body"),
        "button" => words(message, "/button/text"),
        "interactive" => [
            "/interactive/button_reply/title",
            "/interactive/list_reply/title",
        ]
        .iter()
        .map(|place| words(message, place))
        .find(|text| !text.is_empty())
        .unwrap_or_default(),
        "image" | "document" | "audio" | "video" | "sticker" => {
            let kind_of_file = words(body, "/mime_type");
            let end = match kind_of_file.split(';').next().unwrap_or_default() {
                "image/jpeg" => "jpg",
                "image/png" => "png",
                "image/webp" => "webp",
                "audio/ogg" => "ogg",
                "audio/mpeg" => "mp3",
                "video/mp4" => "mp4",
                _ => "bin",
            };
            let name = words(body, "/filename");
            files.push(ChatFile {
                name: if name.is_empty() {
                    format!("{kind}.{end}")
                } else {
                    name
                },
                kind: kind_of_file,
                size: 0,
                from: words(body, "/id"),
                path: String::new(),
            });
            words(body, "/caption")
        }
        "location" => format!(
            "[Location: {}, {}{}]",
            body["latitude"],
            body["longitude"],
            match words(body, "/name") {
                name if name.is_empty() => name,
                name => format!(", {name}"),
            }
        ),
        "contacts" => format!(
            "[Contact: {}, {}]",
            words(body, "/0/name/formatted_name"),
            words(body, "/0/phones/0/phone")
        ),
        "order" => "[An order from the catalog of WhatsApp]".into(),
        // A smiley under a message, or something that WhatsApp cannot pass on.
        _ => return None,
    };
    let of_them = |one: &&Value| {
        words(one, "/wa_id") == person || words(one, "/user_id") == person || contacts.len() == 1
    };
    let name = contacts.iter().find(of_them);
    let name = name.map_or_else(String::new, |one| words(one, "/profile/name"));
    Some(Letter {
        id: words(message, "/id"),
        channel: person.clone(),
        direct: true,
        answers: words(message, "/context/id"),
        name: if name.is_empty() && from == From::Person {
            format!("+{person}")
        } else {
            name
        },
        person,
        text,
        files,
        at: at_seconds(&words(message, "/timestamp")),
        from,
        ..Letter::default()
    })
}

pub(super) async fn fetch(line: &Line, file: &ChatFile) -> Result<Vec<u8>, Trouble> {
    let place = ask(line, Ask::get(format!("/{}", file.from))).await?;
    // Its address is good for five minutes.
    let question = Ask {
        file: true,
        ..Ask::get(words(&place, "/url"))
    };
    let said = line.ask(signed(line, question)).await?;
    if !said.good() {
        return Err(no(line, &said));
    }
    Ok(said.bytes)
}

async fn message(line: &Line, to: &Target, kind: &str, part: Value) -> Result<String, Trouble> {
    let body = json!({
        "messaging_product": "whatsapp", "recipient_type": "individual",
        "to": to.channel, "type": kind, kind: part,
    });
    let path = format!("/{}/messages", number(line));
    let sent = ask(line, Ask::post(path, Content::Json(body))).await?;
    Ok(words(&sent, "/messages/0/id"))
}

pub(super) async fn send(line: &Line, to: &Target, text: &str) -> Result<String, Trouble> {
    message(
        line,
        to,
        "text",
        json!({ "body": text, "preview_url": false }),
    )
    .await
}

/// A message that Meta approved before. It can go out at any time, and costs.
pub(crate) async fn send_template(
    line: &Line,
    to: &Target,
    (name, language): (&str, &str),
    values: &[String],
) -> Result<String, Trouble> {
    let mut template = json!({ "name": name, "language": { "code": language } });
    if !values.is_empty() {
        let values: Vec<Value> = (values.iter())
            .map(|value| json!({ "type": "text", "text": value }))
            .collect();
        template["components"] = json!([{ "type": "body", "parameters": values }]);
    }
    message(line, to, "template", template).await
}

pub(super) async fn send_file(
    line: &Line,
    to: &Target,
    file: &Attached,
) -> Result<String, Trouble> {
    let kind = kind_of(&file.name);
    let parts = vec![
        Part::text("messaging_product", "whatsapp"),
        Part::text("type", kind),
        Part::file("file", file),
    ];
    let upload = Ask::post(format!("/{}/media", number(line)), Content::Parts(parts)).harmless();
    let place = ask(line, upload).await?;
    let id = words(&place, "/id");
    if matches!(kind, "image/jpeg" | "image/png") && file.bytes.len() < 5_000_000 {
        return message(line, to, "image", json!({ "id": id })).await;
    }
    message(
        line,
        to,
        "document",
        json!({ "id": id, "filename": file.name }),
    )
    .await
}
