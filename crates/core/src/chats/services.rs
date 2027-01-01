//! The services that bring and take messages. Each has its own file; here is
//! what they have in common.

mod discord;
mod receiver;
mod slack;
mod teams;
mod telegram;
mod twilio;
mod whatsapp;

pub(crate) use discord::live;
pub(super) use receiver::address as receiver_address;

use super::line::Line;
use super::{ChatFile, Letter, Place};
use crate::business::{Company, Trouble};
use crate::web_request::Arrived;
use chrono::{DateTime, Duration, Utc};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::VecDeque;
use std::sync::{Mutex, PoisonError};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum Service {
    Slack,
    Telegram,
    Discord,
    /// Straight from Meta.
    WhatsApp,
    /// WhatsApp by way of Twilio.
    Twilio,
    Teams,
}

impl Service {
    pub const ALL: [Self; 6] = [
        Self::Slack,
        Self::Telegram,
        Self::Discord,
        Self::WhatsApp,
        Self::Twilio,
        Self::Teams,
    ];

    /// Its id in the list of apps.
    pub fn id(self) -> &'static str {
        match self {
            Self::Slack => "slack",
            Self::Telegram => "telegram",
            Self::Discord => "discord",
            Self::WhatsApp => "whatsapp",
            Self::Twilio => "whatsapp-twilio",
            Self::Teams => "teams",
        }
    }

    pub fn of(app: &str) -> Option<Self> {
        Self::ALL.into_iter().find(|one| one.id() == app.trim())
    }

    /// Its messages only go to a public address, so the person has a receiver.
    pub fn needs_receiver(self) -> bool {
        matches!(self, Self::WhatsApp | Self::Teams)
    }

    /// The letters that one message can have.
    fn longest(self) -> usize {
        match self {
            Self::Slack => 3_900,
            Self::Telegram | Self::WhatsApp => 4_000,
            Self::Discord => 1_950,
            Self::Twilio => 1_550,
            Self::Teams => 20_000,
        }
    }

    /// The largest file that it takes, in megabytes. 0: it takes none.
    pub(crate) fn largest_file(self) -> u64 {
        match self {
            Self::Slack | Self::Telegram => 50,
            Self::Discord => 10,
            Self::WhatsApp => 16,
            Self::Twilio | Self::Teams => 0,
        }
    }
}

/// Where a message goes.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub(crate) struct Target {
    pub channel: String,
    /// The message that began the conversation in a channel.
    pub root: String,
    pub direct: bool,
    /// The message that this one answers.
    pub answers: String,
    pub meta: Value,
}

impl Target {
    pub fn of(place: &Place) -> Self {
        Self {
            channel: place.channel.clone(),
            root: place.root.clone(),
            direct: place.direct,
            answers: (place.last_in.as_ref()).map_or_else(String::new, |(id, _)| id.clone()),
            meta: place.meta.clone(),
        }
    }
}

/// A file that goes out.
#[derive(Debug, Clone)]
pub(crate) struct Attached {
    pub name: String,
    pub bytes: Vec<u8>,
}

/// What happened to a message after it was written.
#[derive(Debug, Clone)]
pub(crate) enum Later {
    /// The whole message as it is now, with the same `id`: its text, its files
    /// and whether it names the bot. `at` is still the moment of the first one.
    Changed(Box<Letter>),
    /// Somebody took it back. Both as in its [`Letter`].
    // `collect.rs` reads them as soon as it cancels what waits.
    #[allow(dead_code)]
    Deleted { channel: String, id: String },
}

/// What a look at a service brought.
#[derive(Debug, Default)]
pub(crate) struct Collected {
    pub letters: Vec<Letter>,
    /// In the order in which it happened, and always after `letters`.
    pub later: Vec<Later>,
    /// Messages of ours that did not arrive in the end, and why.
    pub failed: Vec<(String, String)>,
    /// There is more, so look again at once.
    pub more: bool,
}

/// Who the key belongs to there. Shows that it works.
pub(crate) async fn who(line: &Line) -> Result<Company, Trouble> {
    match line.service {
        Service::Slack => slack::who(line).await,
        Service::Telegram => telegram::who(line).await,
        Service::Discord => discord::who(line).await,
        Service::WhatsApp => whatsapp::who(line).await,
        Service::Twilio => twilio::who(line).await,
        Service::Teams => teams::who(line).await,
    }
}

/// What a look needs besides the connection.
pub(crate) struct Looking<'a> {
    pub db: &'a crate::db::SqliteDb,
    /// How far it read. Kept when everything that came is kept.
    pub state: &'a mut Value,
    /// It never read before: what is there is the past.
    pub first: bool,
}

/// Ask a service for what is new.
pub(crate) async fn collect(line: &Line, looking: Looking<'_>) -> Result<Collected, Trouble> {
    match line.service {
        Service::Slack => slack::collect(line, looking).await,
        Service::Telegram => telegram::collect(line, looking).await,
        Service::Discord => discord::catch_up(line, looking).await,
        Service::Twilio => twilio::collect(line, looking).await,
        Service::WhatsApp | Service::Teams => receiver::collect(line, looking).await,
    }
}

/// How long to wait before the next look. `sharing`: how many connections ask
/// the same receiver. Together they ask it at most every two seconds, which is
/// 43,200 times a day. Cloudflare gives 100,000 requests for free, and the rest
/// is for what arrives.
pub(crate) fn gap(service: Service, sharing: usize) -> std::time::Duration {
    std::time::Duration::from_secs(match service {
        // It waits at Telegram itself.
        Service::Telegram => 0,
        Service::Slack => 5,
        Service::WhatsApp | Service::Teams => (2 * sharing as u64).max(6),
        Service::Twilio => 12,
        Service::Discord => 300,
    })
}

/// The file of a message, as bytes.
pub(crate) async fn fetch(line: &Line, file: &ChatFile) -> Result<Vec<u8>, Trouble> {
    match line.service {
        Service::Slack => slack::fetch(line, file).await,
        Service::Telegram => telegram::fetch(line, file).await,
        Service::Discord => discord::fetch(line, file).await,
        Service::WhatsApp => whatsapp::fetch(line, file).await,
        Service::Twilio => twilio::fetch(line, file).await,
        Service::Teams => teams::fetch(line, file).await,
    }
}

/// Send a text and a file, and give back the number of each message: a long text
/// goes out as several. `mark`: the same for every try of one answer, and no
/// other answer has it.
pub(crate) async fn send(
    line: &Line,
    to: &Target,
    text: &str,
    file: Option<&Attached>,
    mark: &str,
) -> Result<Vec<String>, Trouble> {
    let began = Utc::now();
    let pieces = pieces(&styled(line.service, text), line.service.longest());
    let mut ids = Vec::new();
    let count = pieces.len() + usize::from(file.is_some());
    for number in 0..count {
        let mark = format!("{mark}{number}");
        let rest = super::line::turn(
            &format!("{}\0{}\0{}", line.app.id, line.account, to.channel),
            std::time::Duration::from_millis(1_100),
        );
        line.rest(rest).await?;
        let sent = match (pieces.get(number), file) {
            (Some(text), _) => one_text(line, to, text, &mark, began).await,
            (None, Some(file)) => one_file(line, to, file, &mark).await,
            (None, None) => break,
        };
        ids.push(sent.map_err(|trouble| {
            if number == 0 || trouble.arrived == Arrived::Maybe {
                return trouble;
            }
            Trouble {
                message: format!(
                    "Part {} of {count} did not go out. The ones before it did. {}",
                    number + 1,
                    trouble.message
                ),
                arrived: Arrived::Yes,
                again: false,
                ..trouble
            }
        })?);
    }
    Ok(ids)
}

/// The messages that are known to be there, so that none of them passes for the
/// receipt of another one with the same words.
static ARRIVED: Mutex<VecDeque<String>> = Mutex::new(VecDeque::new());
const MOST_ARRIVED: usize = 500;

fn arrived(all: &mut VecDeque<String>, name: String) {
    if all.len() >= MOST_ARRIVED {
        all.pop_front();
    }
    all.push_back(name);
}

fn place_of(line: &Line, to: &Target, id: &str) -> String {
    [&line.base, &line.account, &to.channel, id].join("\0")
}

/// The one message that can be the lost one. `Err`: several can, so nobody
/// knows.
fn the_lost_one(line: &Line, to: &Target, mut found: Vec<String>) -> Result<Option<String>, ()> {
    let mut all = ARRIVED.lock().unwrap_or_else(PoisonError::into_inner);
    found.retain(|id| !all.contains(&place_of(line, to, id)));
    if found.len() > 1 {
        return Err(());
    }
    let found = found.pop();
    if let Some(id) = &found {
        arrived(&mut all, place_of(line, to, id));
    }
    Ok(found)
}

async fn one_text(
    line: &Line,
    to: &Target,
    text: &str,
    mark: &str,
    began: DateTime<Utc>,
) -> Result<String, Trouble> {
    let sent = match line.service {
        Service::Slack => slack::send(line, to, text).await,
        Service::Telegram => telegram::send(line, to, text).await,
        Service::Discord => discord::send(line, to, text, mark).await,
        Service::WhatsApp => whatsapp::send(line, to, text).await,
        Service::Twilio => twilio::send(line, to, text).await,
        Service::Teams => teams::send(line, to, text).await,
    };
    let trouble = match sent {
        Ok(id) => {
            let mut all = ARRIVED.lock().unwrap_or_else(PoisonError::into_inner);
            arrived(&mut all, place_of(line, to, &id));
            return Ok(id);
        }
        Err(trouble) => trouble,
    };
    if trouble.arrived != Arrived::Maybe || trouble.cancelled {
        return Err(trouble);
    }
    // Nobody knows whether it is there, so look.
    for pause in [0u64, 2, 6] {
        let pause = std::time::Duration::from_secs(if cfg!(test) { 0 } else { pause });
        line.rest(pause).await?;
        let found = match line.service {
            Service::Slack => slack::find(line, to, text, began).await,
            Service::Discord => discord::find(line, to, text, began).await,
            Service::Twilio => twilio::find(line, to, text, began).await,
            // These show no bot what it wrote.
            Service::Telegram | Service::WhatsApp | Service::Teams => return Err(trouble),
        };
        // A service can take a moment to show a new message, so look again.
        let Ok(found) = found else {
            continue;
        };
        match the_lost_one(line, to, found) {
            Ok(Some(id)) => return Ok(id),
            Ok(None) => {}
            Err(()) => return Err(trouble),
        }
    }
    Err(trouble)
}

async fn one_file(
    line: &Line,
    to: &Target,
    file: &Attached,
    mark: &str,
) -> Result<String, Trouble> {
    match line.service {
        Service::Slack => slack::send_file(line, to, file).await,
        Service::Telegram => telegram::send_file(line, to, file).await,
        Service::Discord => discord::send_file(line, to, file, mark).await,
        Service::WhatsApp => whatsapp::send_file(line, to, file).await,
        Service::Twilio | Service::Teams => Err(line.trouble(format!(
            "{} takes no files from a program. Put the file online and write its address into the answer.",
            line.app.name
        ))),
    }
}

/// Send a message that Meta approved before.
pub(crate) async fn send_template(
    line: &Line,
    to: &Target,
    (name, language): (&str, &str),
    values: &[String],
) -> Result<String, Trouble> {
    match line.service {
        Service::WhatsApp => whatsapp::send_template(line, to, (name, language), values).await,
        Service::Twilio => twilio::send_template(line, to, name, values).await,
        _ => Err(line.trouble(format!("{} has no such templates.", line.app.name))),
    }
}

// -- Who gets it -------------------------------------------------------------------------

/// A channel that the bot can use.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Room {
    pub id: String,
    pub name: String,
}

pub(crate) async fn rooms(line: &Line) -> Result<Vec<Room>, Trouble> {
    match line.service {
        Service::Slack => slack::rooms(line).await,
        Service::Discord => discord::rooms(line).await,
        _ => Ok(Vec::new()),
    }
}

/// The number of a service, when the person wrote one, with a name for it. It
/// is looked at before any name: everybody gives themselves their own.
pub(crate) fn number_in(line: &Line, to: &str) -> Option<(String, String)> {
    let digits: String = to.chars().filter(char::is_ascii_digit).collect();
    let is_number = digits.len() == to.len() && !digits.is_empty();
    let same = |id: &str| Some((id.to_string(), to.to_string()));
    match line.service {
        Service::Slack => {
            let is_id = to.len() >= 9
                && to.starts_with(['C', 'G', 'D', 'U', 'W'])
                && (to.chars()).all(|c| c.is_ascii_uppercase() || c.is_ascii_digit());
            if is_id {
                same(to)
            } else {
                None
            }
        }
        Service::Discord if is_number && digits.len() >= 15 => same(to),
        Service::Discord | Service::Teams => None,
        Service::Telegram => {
            let bare = to.strip_prefix('-').unwrap_or(to);
            let is_id = !bare.is_empty() && bare.bytes().all(|byte| byte.is_ascii_digit());
            let is_name = to.len() > 4 && to.starts_with('@') && !to.contains(' ');
            (is_id || is_name).then(|| (to.to_string(), to.to_string()))
        }
        Service::WhatsApp | Service::Twilio => {
            let is_phone = (7..=15).contains(&digits.len())
                && to
                    .chars()
                    .all(|c| c.is_ascii_digit() || " +-().".contains(c));
            let plus = if line.service == Service::Twilio {
                "+"
            } else {
                ""
            };
            is_phone.then(|| (format!("{plus}{digits}"), format!("+{digits}")))
        }
    }
}

/// The channel with this name, at a service that has some.
pub(crate) async fn room_of(line: &Line, to: &str) -> Result<Option<(String, String)>, Trouble> {
    match line.service {
        Service::Slack | Service::Discord => room_called(line, to).await,
        _ => Ok(None),
    }
}

async fn room_called(line: &Line, name: &str) -> Result<Option<(String, String)>, Trouble> {
    let wanted = name.trim_start_matches('#').to_lowercase();
    let found = rooms(line).await?;
    let mut all = found.into_iter();
    let fits = |room: &Room| room.name.trim_start_matches('#').to_lowercase() == wanted;
    Ok(all.find(fits).map(|room| (room.id, room.name)))
}

/// Whether a number is one of a channel, not of a person.
pub(crate) fn is_room(service: Service, id: &str) -> bool {
    match service {
        Service::Slack => id.starts_with(['C', 'G']),
        Service::Telegram => id.starts_with(['-', '@']),
        Service::Discord | Service::Teams => true,
        Service::WhatsApp | Service::Twilio => false,
    }
}

/// The customer has to write first.
pub(crate) fn only_answers(service: Service) -> bool {
    matches!(service, Service::WhatsApp | Service::Twilio)
}

pub(crate) const CLOSED: &str = "WhatsApp lets a business write freely only within 24 hours after the last message of the customer. Now only a message that Meta approved as a template can go out.";

pub(crate) fn who_can_get(service: Service) -> &'static str {
    match service {
        Service::Slack => "Write the name of a channel that the bot is in, or of somebody who wrote to it before.",
        Service::Discord => "Write the name of a channel that the bot can see, or of somebody who wrote to it before.",
        Service::Telegram => "Write the name of somebody who wrote to the bot before, or the number of the chat.",
        Service::WhatsApp | Service::Twilio => "Write a phone number with the code of the country.",
        Service::Teams => "A bot can only write where somebody wrote to it before.",
    }
}

/// Why no answer can go out in a conversation now.
pub(crate) fn closed(place: &Place) -> Option<String> {
    let service = Service::of(&place.app)?;
    if !only_answers(service) {
        return None;
    }
    let last = place.last_in.as_ref().map(|(_, at)| *at);
    // A minute for the way, so that an answer does not come too late.
    let open = last.is_some_and(|at| Utc::now() - at < Duration::hours(24) - Duration::minutes(1));
    (!open).then(|| CLOSED.to_string())
}

// -- Texts -----------------------------------------------------------------------------

/// An AI writes Markdown. Each service shows only its own part of it.
fn styled(service: Service, text: &str) -> String {
    let text = text.replace("\r\n", "\n");
    if matches!(service, Service::Discord | Service::Teams) {
        return text.trim().to_string();
    }
    let mut lines = Vec::new();
    let mut code = false;
    for line in text.lines() {
        if line.trim_start().starts_with("```") {
            code = !code;
            lines.push(line.to_string());
            continue;
        }
        if code {
            lines.push(line.to_string());
            continue;
        }
        let bare = line.trim_start_matches('#');
        let heading =
            bare.len() < line.len() && line.len() - bare.len() <= 6 && bare.starts_with(' ');
        let line = if heading { bare.trim() } else { line };
        lines.push(links(&bold(line, service)));
    }
    lines.join("\n").trim().to_string()
}

/// `**word**` as the service writes it.
fn bold(line: &str, service: Service) -> String {
    let parts: Vec<&str> = line.split("**").collect();
    // A pair that is not closed is no Markdown.
    if parts.len() < 3 || parts.len().is_multiple_of(2) {
        return line.to_string();
    }
    let mark = if service == Service::Telegram {
        ""
    } else {
        "*"
    };
    parts.join(mark)
}

/// `[our prices](https://…)` as words with the address after them.
fn links(line: &str) -> String {
    let mut out = String::new();
    let mut rest = line;
    while let Some(start) = rest.find('[') {
        let found = rest[start..].find("](").and_then(|middle| {
            let words = &rest[start + 1..start + middle];
            let address = &rest[start + middle + 2..];
            let end = address.find(')')?;
            let address = &address[..end];
            let is_link = address.starts_with("https://") || address.starts_with("http://");
            (is_link && !words.contains('[') && !address.contains(' ')).then_some((
                words,
                address,
                start + middle + 2 + end + 1,
            ))
        });
        let Some((words, address, after)) = found else {
            out.push_str(&rest[..=start]);
            rest = &rest[start + 1..];
            continue;
        };
        out.push_str(&rest[..start]);
        if words == address || words.is_empty() {
            out.push_str(address);
        } else {
            out.push_str(&format!("{words}: {address}"));
        }
        rest = &rest[after..];
    }
    out.push_str(rest);
    out
}

/// A long text in pieces that end at a paragraph, a line or a word.
pub(super) fn pieces(text: &str, most: usize) -> Vec<String> {
    let mut rest = text.trim();
    let mut out = Vec::new();
    while let Some((end, _)) = rest.char_indices().nth(most) {
        let piece = &rest[..end];
        let half = piece.len() / 2;
        let cut = ["\n\n", "\n", ". ", " "]
            .iter()
            .filter_map(|sign| piece.rfind(sign).map(|at| at + sign.trim_end().len()))
            .find(|at| *at > half)
            .unwrap_or(end);
        out.push(rest[..cut].trim_end().to_string());
        rest = rest[cut..].trim_start();
    }
    if !rest.is_empty() {
        out.push(rest.to_string());
    }
    out
}

/// What a file is by the end of its name.
pub(super) fn kind_of(name: &str) -> &'static str {
    let end = name.rsplit_once('.').map_or("", |(_, end)| end);
    match end.to_ascii_lowercase().as_str() {
        "pdf" => "application/pdf",
        "jpg" | "jpeg" => "image/jpeg",
        "png" => "image/png",
        "gif" => "image/gif",
        "webp" => "image/webp",
        "txt" | "md" | "log" => "text/plain",
        "csv" => "text/csv",
        "doc" => "application/msword",
        "docx" => "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        "xls" => "application/vnd.ms-excel",
        "xlsx" => "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "ppt" => "application/vnd.ms-powerpoint",
        "pptx" => "application/vnd.openxmlformats-officedocument.presentationml.presentation",
        "mp3" => "audio/mpeg",
        "m4a" => "audio/mp4",
        "ogg" => "audio/ogg",
        "mp4" => "video/mp4",
        _ => "application/octet-stream",
    }
}

/// The moment of a time in seconds, as services write it.
pub(super) fn at_seconds(text: &str) -> DateTime<Utc> {
    let seconds = text.split('.').next().unwrap_or_default();
    (seconds.parse().ok())
        .and_then(|seconds| DateTime::from_timestamp(seconds, 0))
        .unwrap_or_else(Utc::now)
}
