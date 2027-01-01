//! What a step and a person do in conversations: answer, send, hand over, read.
//! The step is the app step (`engine/business_step.rs`), so approvals, tries
//! and the record of what was sent are those of every app.

use super::line::Line;
use super::services::{self, Attached, Target};
use super::{ChatFile, Direction, Place, Service, State, MOST_AN_HOUR};
use crate::business::fields::Shown;
use crate::business::{text_of, App, AppAction, Deed, Done, Door, Given, Record, Trouble};
use crate::db::SqliteDb;
use chrono::{Duration, Utc};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

/// The conversation of examples and rehearsals. Nothing is ever sent to it.
pub(crate) const EXAMPLE: &str = "example";
const GOES: &str = "goes";

/// Where a message goes, found out before anybody says yes to it.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub(crate) struct Goes {
    /// The id and the name of the service.
    pub app: String,
    pub service: String,
    /// The name of the connection.
    pub account: String,
    /// The conversation, when there is one.
    pub chat: String,
    /// The person or the channel.
    pub name: String,
    target: Target,
}

impl Goes {
    fn of(place: &Place) -> Self {
        let app = crate::business::app(&place.app);
        Self {
            app: place.app.clone(),
            service: app.map_or_else(|| place.app.clone(), |app| app.name.clone()),
            account: place.account.clone(),
            chat: place.chat.clone(),
            name: name_of(place),
            target: Target::of(place),
        }
    }

    /// What a step found out before.
    pub fn in_scope(given: &Given) -> Option<Self> {
        serde_json::from_value(given.scope.get(GOES).clone()).ok()
    }

    /// “Telegram, Anna Peeters”
    pub fn words(&self) -> String {
        if self.name.is_empty() {
            self.service.clone()
        } else {
            format!("{}, {}", self.service, self.name)
        }
    }
}

/// “Anna Peeters in #orders”
fn name_of(place: &Place) -> String {
    match (place.name.is_empty(), place.title.is_empty()) {
        (_, true) => place.name.clone(),
        (true, false) => place.title.clone(),
        (false, false) => format!("{} in {}", place.name, place.title),
    }
}

/// What an action does, for the approval and the record.
pub(crate) fn does(deed: &Deed, goes: &Goes) -> String {
    let (name, service) = (&goes.name, &goes.service);
    match deed.id.as_str() {
        "answer" => format!("Answer {name} on {service}"),
        "hand-over" => format!("Hand the conversation with {name} over to a person"),
        _ => format!("{} to {name} on {service}", deed.name),
    }
}

/// Take the lines out that say nothing to a person: the number of the
/// conversation, and the words about the AI, which stand in the message.
pub(crate) fn hide(action: &AppAction, given: &mut Given) -> Vec<Shown> {
    if !action.known().is_some_and(|(app, _)| app.is_own()) {
        return Vec::new();
    }
    let all = std::mem::take(&mut given.shown).into_iter();
    let (hidden, shown) =
        all.partition(|one| matches!(one.field.as_str(), "conversation" | "notice"));
    given.shown = shown;
    hidden
}

/// “Anna Peeters on Telegram”
pub(super) fn named(name: &str, service: &str) -> String {
    if name.is_empty() {
        format!("A message on {service}")
    } else {
        format!("{name} on {service}")
    }
}

/// “New message from Anna Peeters on Telegram”
pub(super) fn arrived(name: &str, service: &str) -> String {
    if name.is_empty() {
        format!("New message on {service}")
    } else {
        format!("New message from {name} on {service}")
    }
}

/// The beginning of a message, for a notification.
pub(super) fn first_words(text: &str) -> String {
    match crate::watch::plain_line(text, 160) {
        line if line.is_empty() => "A file".into(),
        line => line,
    }
}

fn broken(error: impl std::fmt::Display) -> Trouble {
    Trouble::here(error.to_string())
}

/// Why nobody answered what came while the computer was off.
pub(super) const TOO_OLD: &str =
    "It came while Orchevia was off and is more than a day old, so no workflow answers it.";

/// Whether a line of a notification is of the app. The others are what a
/// customer wrote or an AI said about it, and stay as they are.
pub(crate) fn is_ours(line: &str) -> bool {
    line.starts_with("New message ")
        || line.starts_with("An answer did not arrive: ")
        || line.ends_with(" waits for you")
        || line.ends_with(" wait for you")
        || line.ends_with(
            " automatic answers within an hour. Two programs may be writing to each other.",
        )
        || line.ends_with(" did not get the answer")
        || ["Handed over to you", "A file", TOO_OLD].contains(&line)
}

/// Find out where it goes. Returns what the place of an approval is made of.
pub(crate) async fn resolve(
    door: &Door<'_>,
    deed: &Deed,
    given: &mut Given,
) -> Result<Vec<(String, String)>, Trouble> {
    let (db, text) = (door.db(), |name: &str| text_of(given.scope.get(name)));
    let goes = match deed.id.as_str() {
        "answer" | "hand-over" | "read-conversation" => {
            let id = text("conversation");
            if id == EXAMPLE {
                Goes {
                    service: "Conversations".into(),
                    chat: id,
                    name: "an example".into(),
                    ..Goes::default()
                }
            } else {
                let place = db.chat_place(&id).map_err(broken)?.ok_or_else(|| {
                    Trouble::here("This conversation is not on this computer. Start the workflow with “A message arrives”, or choose one that you find under Conversations.")
                })?;
                if deed.id == "answer" {
                    may_answer(db, &place, &door.run)?;
                    let notice = text("notice");
                    if !notice.trim().is_empty() && !db.answered_before(&id).map_err(broken)? {
                        say_first(given, notice.trim());
                    }
                }
                Goes::of(&place)
            }
        }
        "send-message" | "send-template" => {
            let line = door.line().ok_or("This app has no messages.".to_string())?;
            let free = deed.id == "send-message";
            goes_to(db, &line, &text("to"), free).await?
        }
        _ => return Ok(Vec::new()),
    };
    if let Some(service) = Service::of(&goes.app) {
        fits(service, &goes.service, given)?;
    }
    let to = if goes.chat.is_empty() {
        goes.target.channel.clone()
    } else {
        goes.chat.clone()
    };
    given.scope.set(GOES, json!(goes));
    Ok(vec![(String::new(), to)])
}

/// The first automatic answer begins with who writes.
fn say_first(given: &mut Given, notice: &str) {
    let text = text_of(given.scope.get("text"));
    if text.trim_start().starts_with(notice) {
        return;
    }
    let whole = format!("{notice}\n\n{}", text.trim());
    for shown in &mut given.shown {
        if shown.field == "text" {
            shown.text.clone_from(&whole);
        }
    }
    given.scope.set("text", whole.into());
}

/// Whether a service takes the file of the step.
fn fits(service: Service, name: &str, given: &Given) -> Result<(), Trouble> {
    let Some(size) = given.scope.get("file.size").as_u64() else {
        return Ok(());
    };
    let most = service.largest_file();
    if most == 0 {
        return Err(Trouble::here(format!(
            "{name} takes no files from a program. Put the file online and write its address into the message."
        )));
    }
    if size > most * 1_000_000 {
        return Err(Trouble::here(format!(
            "The file is larger than the {most} MB that {name} takes from a program."
        )));
    }
    Ok(())
}

/// Whether a workflow may answer in a conversation now.
fn may_answer(db: &SqliteDb, place: &Place, run: &str) -> Result<(), Trouble> {
    if let Some(problem) = services::closed(place) {
        return Err(Trouble::here(problem));
    }
    let own = || db.handed_over_by(&place.chat, run).map_err(broken);
    if place.state == State::Person && !own()? {
        return Err(Trouble::here(format!(
            "You answer {} yourself now, so the workflow sent nothing. Give it back under Conversations first if it should.",
            name_of(place)
        )));
    }
    let hour = Utc::now() - Duration::hours(1);
    if db.answers_since(&place.chat, hour).map_err(broken)? >= MOST_AN_HOUR {
        return Err(Trouble::here(format!(
            "{} got {MOST_AN_HOUR} automatic answers within an hour, so nothing more was sent. Two programs may be writing to each other. Look at it under Conversations.",
            name_of(place)
        )));
    }
    Ok(())
}

/// What the person wrote under “To”: a conversation, a name, a channel, or a
/// number of the service.
async fn goes_to(db: &SqliteDb, line: &Line, to: &str, free: bool) -> Result<Goes, Trouble> {
    let (app, account, to) = (line.app.id.as_str(), line.account.as_str(), to.trim());
    let service = line.app.name.clone();
    let place = match db.chat_place(to).map_err(broken)? {
        Some(place) if place.app == app && place.account == account => Some(place),
        _ => {
            let found = db.chats_called(app, account, to).map_err(broken)?;
            match found.as_slice() {
                [] => None,
                [only] => db.chat_place(only).map_err(broken)?,
                _ => {
                    return Err(line.trouble(format!(
                        "Several people are called “{to}” in {service}. Write the number of the chat in place of the name."
                    )))
                }
            }
        }
    };
    let place = match place {
        Some(place) => Some(place),
        None => {
            let channel = services::number_of(line, to).await?;
            let known = match &channel {
                Some((id, _)) => db.direct_chat(app, account, id).map_err(broken)?,
                None => None,
            };
            match (known, channel) {
                (Some(place), _) => Some(place),
                (None, Some((channel, name))) => {
                    if free && services::only_answers(line.service) {
                        return Err(line.trouble(services::CLOSED));
                    }
                    return Ok(Goes {
                        app: app.into(),
                        service,
                        account: account.into(),
                        chat: String::new(),
                        name,
                        target: Target {
                            direct: !services::is_room(line.service, &channel),
                            channel,
                            ..Target::default()
                        },
                    });
                }
                (None, None) => None,
            }
        }
    };
    let place = place.ok_or_else(|| {
        line.trouble(format!(
            "{service} has no “{to}” that Orchevia knows. {}",
            services::who_can_get(line.service)
        ))
    })?;
    if let Some(problem) = services::closed(&place).filter(|_| free) {
        return Err(line.trouble(problem));
    }
    Ok(Goes::of(&place))
}

fn attached(given: &Given, file: Option<&[u8]>) -> Option<Attached> {
    file.map(|bytes| Attached {
        name: text_of(given.scope.get("file.name")),
        bytes: bytes.to_vec(),
    })
}

fn one(record: Vec<(&str, Value)>) -> Record {
    let filled = record.into_iter().filter(|(_, value)| *value != "");
    filled
        .map(|(name, value)| (name.to_string(), value))
        .collect()
}

pub(crate) async fn run(
    door: &Door<'_>,
    deed: &Deed,
    given: &Given,
    file: Option<&[u8]>,
) -> Result<Done, Trouble> {
    let db = door.db();
    let text = |name: &str| text_of(given.scope.get(name));
    let goes = Goes::in_scope(given);
    let goes = || {
        goes.clone()
            .ok_or_else(|| Trouble::here("It is not known where this goes."))
    };
    let single = |record| Done {
        records: vec![one(record)],
        ..Done::default()
    };
    match deed.id.as_str() {
        "answer" | "send-message" | "send-template" => {
            let goes = goes()?;
            if goes.chat == EXAMPLE {
                let mut done = single(vec![
                    ("name", goes.name.into()),
                    ("conversation", goes.chat.into()),
                ]);
                done.note = "This is the conversation of an example, so nothing was sent.".into();
                return Ok(done);
            }
            let mut line = match door.line() {
                Some(line) => line,
                None => {
                    let app = crate::business::app(&goes.app).ok_or("This app is not known.".to_string())?;
                    crate::business::line(db, app, &goes.account)?
                }
            };
            line.cancel = std::sync::Arc::clone(&door.cancel);
            let attached = attached(given, file);
            let (message, id) = if deed.id == "send-template" {
                let values: Vec<String> = (text("values").lines().map(str::trim))
                    .filter(|value| !value.is_empty())
                    .map(String::from)
                    .collect();
                let named = (text("template"), text("language"));
                let id = services::send_template(&line, &goes.target, (&named.0, &named.1), &values).await?;
                (format!("[{}] {}", named.0, values.join(", ")).trim().to_string(), id)
            } else {
                let message = text("text");
                let mark = crate::standing::digest(&json!([door.run, goes.target.channel, goes.chat, message]));
                let sent = services::send(&line, &goes.target, &message, attached.as_ref(), &mark);
                let id = sent.await?;
                (message, id)
            };
            let files: Vec<ChatFile> = (attached.iter())
                .map(|file| ChatFile {
                    name: file.name.clone(),
                    size: file.bytes.len() as u64,
                    ..ChatFile::default()
                })
                .collect();
            // It went out. Whatever happens here, it must not go out again.
            let chat = if goes.chat.is_empty() {
                db.begin_chat(&line.app.id, &line.account, (&goes.target, &goes.name), &id)
                    .unwrap_or_default()
            } else {
                goes.chat.clone()
            };
            let kept = (id.as_str(), "", message.as_str());
            let run = Some(door.run.as_str()).filter(|run| !run.is_empty());
            if let Err(error) = db.keep_answer(&chat, Direction::Out, kept, &files, run) {
                eprintln!("[messages] an answer could not be noted: {error}");
            }
            Ok(single(vec![
                ("id", id.into()),
                ("name", goes.name.into()),
                ("conversation", chat.into()),
            ]))
        }
        "hand-over" => {
            let goes = goes()?;
            let reason = text("reason");
            if goes.chat != EXAMPLE {
                hand_over(db, &goes.chat, &goes.words(), &reason, &door.run).map_err(Trouble::here)?;
            }
            Ok(single(vec![
                ("name", goes.name.into()),
                ("conversation", goes.chat.into()),
            ]))
        }
        "read-conversation" => {
            let chat = goes()?.chat;
            let opened = db.open_chat(&chat, given.most).map_err(broken)?;
            let (messages, more) = opened.map_or((Vec::new(), false), |one| (one.messages, one.more));
            let messages = messages.into_iter().filter(|one| one.way != Direction::Note);
            Ok(Done {
                records: messages
                    .map(|message| {
                        let who = match message.way {
                            Direction::In => message.sender,
                            _ => "We".into(),
                        };
                        one(vec![
                            ("name", who.into()),
                            ("date", day(message.at).into()),
                            ("message", message.text.into()),
                        ])
                    })
                    .collect(),
                list: true,
                more,
                ..Done::default()
            })
        }
        "list-conversations" => {
            let wanted = text("state");
            let fits = |chat: &super::Chat| {
                let here = match door.line() {
                    Some(line) => chat.app == line.app.id && chat.account == line.account,
                    None => true,
                };
                here && match wanted.as_str() {
                    "person" => chat.state == State::Person,
                    "open" => chat.state == State::Open,
                    _ => true,
                }
            };
            let mut chats = db.list_chats(500).map_err(broken)?;
            chats.retain(fits);
            let more = chats.len() > given.most;
            chats.truncate(given.most);
            Ok(Done {
                records: chats
                    .into_iter()
                    .map(|chat| {
                        let app = crate::business::app(&chat.app);
                        let name = match (chat.name.is_empty(), chat.title.is_empty()) {
                            (false, false) => format!("{} in {}", chat.name, chat.title),
                            (true, _) => chat.title,
                            _ => chat.name,
                        };
                        one(vec![
                            ("name", name.into()),
                            ("kind", app.map_or("", |app| app.name.as_str()).into()),
                            ("date", day(chat.last_at).into()),
                            ("state", if chat.state == State::Person { "waits for a person" } else { "open" }.into()),
                            ("message", chat.last_text.into()),
                            ("conversation", chat.id.into()),
                        ])
                    })
                    .collect(),
                list: true,
                more,
                ..Done::default()
            })
        }
        _ => Err(Trouble::here(
            "This version of Orchevia does not know this action. Update Orchevia, or choose the action again.",
        )),
    }
}

/// In the time of this computer, as lists show a moment.
fn day(at: chrono::DateTime<Utc>) -> String {
    let local = at.with_timezone(&chrono::Local);
    local.format("%Y-%m-%d %H:%M").to_string()
}

/// Nobody but a person answers from now on, without a notice of its own.
pub(super) fn leave_to_person(db: &SqliteDb, chat: &str, reason: &str) -> Result<(), String> {
    let text = |error: crate::db::DbError| error.to_string();
    if db
        .set_chat_state(chat, State::Person, reason)
        .map_err(text)?
    {
        db.keep_answer(chat, Direction::Note, ("", "", reason), &[], None)
            .map_err(text)?;
    }
    Ok(())
}

/// Nobody but a person answers from now on, and the person hears about it.
pub(super) fn hand_over(
    db: &SqliteDb,
    chat: &str,
    who: &str,
    reason: &str,
    run: &str,
) -> Result<(), String> {
    let changed = db
        .set_chat_state(chat, State::Person, reason)
        .map_err(|error| error.to_string())?;
    if !changed {
        return Ok(());
    }
    let note = (
        "",
        "",
        if reason.trim().is_empty() {
            "Handed over to you"
        } else {
            reason
        },
    );
    let run = Some(run).filter(|run| !run.is_empty());
    db.keep_answer(chat, Direction::Note, note, &[], run)
        .map_err(|error| error.to_string())?;
    super::tell(db, &format!("{who} waits for you"), note.2, run);
    Ok(())
}

// -- By hand ----------------------------------------------------------------------------

/// A person answers from the Inbox. From then on the conversation is theirs.
pub(super) async fn by_hand(
    db: &SqliteDb,
    chat: &str,
    text: &str,
    file: Option<&std::path::Path>,
) -> Result<(), String> {
    let place = db
        .chat_place(chat)
        .map_err(|error| error.to_string())?
        .ok_or("This conversation is not there any more.")?;
    if let Some(problem) = services::closed(&place) {
        return Err(problem);
    }
    if text.trim().is_empty() && file.is_none() {
        return Err("Write an answer first.".into());
    }
    let app = app_of(&place)?;
    let line = crate::business::line(db, app, &place.account)?;
    let attached = match file {
        Some(path) => Some(read(path, line.service, &app.name)?),
        None => None,
    };
    let mark = uuid::Uuid::new_v4().simple().to_string();
    let target = Target::of(&place);
    let sent = services::send(&line, &target, text, attached.as_ref(), &mark);
    let id = sent.await.map_err(|trouble| match trouble.arrived {
        crate::web_request::Arrived::Maybe => format!(
            "{} It is not known whether the answer arrived. Look in {} before you send it again.",
            trouble.message, app.name
        ),
        _ => trouble.message,
    })?;
    let files: Vec<ChatFile> = (attached.iter())
        .map(|one| ChatFile {
            name: one.name.clone(),
            size: one.bytes.len() as u64,
            path: file.map_or_else(String::new, crate::paths::with_slashes),
            ..ChatFile::default()
        })
        .collect();
    db.keep_answer(chat, Direction::Out, (&id, "", text), &files, None)
        .and_then(|()| db.set_chat_state(chat, State::Person, ""))
        .and_then(|_| db.chat_seen(chat))
        .map_err(|error| format!("The answer went out, but it could not be noted: {error}"))
}

fn app_of(place: &Place) -> Result<&'static App, String> {
    crate::business::app(&place.app)
        .ok_or_else(|| "This version of Orchevia does not know this service.".into())
}

fn read(path: &std::path::Path, service: Service, name: &str) -> Result<Attached, String> {
    let cannot = |error: std::io::Error| format!("The file cannot be read: {error}");
    let about = std::fs::metadata(path).map_err(cannot)?;
    let mut given = Given::default();
    given.scope.set("file.size", about.len().into());
    fits(service, name, &given).map_err(|trouble| trouble.message)?;
    if !about.is_file() || about.len() == 0 {
        return Err("This is no file, or it is empty.".into());
    }
    Ok(Attached {
        name: path
            .file_name()
            .map_or_else(String::new, |name| name.to_string_lossy().into_owned()),
        bytes: std::fs::read(path).map_err(cannot)?,
    })
}
