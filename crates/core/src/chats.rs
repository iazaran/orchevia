//! Messages that people write to a business on Slack, WhatsApp, Telegram,
//! Discord or Microsoft Teams, and the answers to them (v1.5.0).
//!
//! The connections are those of the business apps (`business.rs`), a message
//! starts a workflow through a watcher (`schedule.rs`), and an answer goes out
//! through the app step, so approvals, retries and the record of what was sent
//! are the same as everywhere. What is new is here: one table with every
//! conversation, which is also its history, and the part that collects the
//! messages (`collect.rs`). That part knows no window: it gets the database and
//! a bell.

pub(crate) mod act;
pub mod collect;
pub(crate) mod line;
mod services;
pub mod setup;
#[cfg(test)]
mod tests;
mod watch;

pub(crate) use watch::{chat_folder, folder_of_all, is_chat_folder};

pub use services::{Room, Service};

use crate::business::{Company, Trouble};

use crate::db::{DbResult, SqliteDb};
use chrono::{DateTime, Duration, SecondsFormat, Utc};
use rusqlite::{params, Connection, OptionalExtension, Row};
use serde::{Deserialize, Serialize};
use serde_json::Value;

pub(crate) const TABLES: &str = "CREATE TABLE IF NOT EXISTS chats (
   id TEXT PRIMARY KEY,
   app TEXT NOT NULL,
   account TEXT NOT NULL,
   channel TEXT NOT NULL,
   root TEXT NOT NULL DEFAULT '',
   direct INTEGER NOT NULL DEFAULT 1,
   person TEXT NOT NULL DEFAULT '',
   name TEXT NOT NULL DEFAULT '',
   title TEXT NOT NULL DEFAULT '',
   meta TEXT NOT NULL DEFAULT '{}',
   state TEXT NOT NULL DEFAULT 'open',
   reason TEXT NOT NULL DEFAULT '',
   seen INTEGER NOT NULL DEFAULT 0,
   watcher TEXT NOT NULL DEFAULT '',
   told INTEGER NOT NULL DEFAULT 0,
   created_at TEXT NOT NULL,
   last_at TEXT NOT NULL,
   UNIQUE (app, account, channel, root)
 );
 CREATE TABLE IF NOT EXISTS chat_messages (
   id INTEGER PRIMARY KEY AUTOINCREMENT,
   chat_id TEXT NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
   outside_id TEXT NOT NULL,
   way TEXT NOT NULL,
   sender TEXT NOT NULL DEFAULT '',
   text TEXT NOT NULL DEFAULT '',
   files TEXT NOT NULL DEFAULT '[]',
   mentioned INTEGER NOT NULL DEFAULT 0,
   at TEXT NOT NULL,
   kept_at TEXT NOT NULL,
   taken TEXT NOT NULL DEFAULT '',
   run_id TEXT,
   parts TEXT NOT NULL DEFAULT '[]',
   UNIQUE (chat_id, outside_id)
 );
 CREATE INDEX IF NOT EXISTS chat_messages_waiting ON chat_messages(chat_id) WHERE taken = '';
 CREATE INDEX IF NOT EXISTS chat_messages_outside ON chat_messages(outside_id);
 CREATE TABLE IF NOT EXISTS chat_lines (
   app TEXT NOT NULL,
   account TEXT NOT NULL,
   state TEXT NOT NULL DEFAULT '{}',
   problem TEXT NOT NULL DEFAULT '',
   looked_at TEXT,
   PRIMARY KEY (app, account)
 );
 CREATE TABLE IF NOT EXISTS chat_gone (
   mark TEXT PRIMARY KEY,
   at TEXT NOT NULL
 );
 CREATE TABLE IF NOT EXISTS chat_sending (
   mark TEXT PRIMARY KEY,
   chat_id TEXT NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
   text TEXT NOT NULL
 );";

/// Longer messages are cut. No service here allows more than 40,000 letters.
const MAX_TEXT: usize = 20_000;
const MAX_FILES: usize = 20;
/// How long a message stays, and a conversation after its last one.
const KEEP_DAYS: i64 = 180;
/// How long a service can bring the message of a deleted conversation again.
const GONE_DAYS: i64 = 30;
/// An older message is for a person: an automatic answer would come out of
/// nowhere.
pub(crate) const OLD_AFTER: i64 = 24;
/// Automatic answers to one conversation within an hour. More of them means
/// that two programs write to each other.
pub(crate) const MOST_AN_HOUR: usize = 12;
/// How many conversations a page can ask for, and how many messages of one.
const MOST_CHATS: usize = 5_000;
const MOST_MESSAGES: usize = 10_000;
/// How many letters of the history a workflow gets.
const MAX_HISTORY: usize = 6_000;

/// Who answers.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum State {
    /// A workflow may answer.
    #[default]
    Open,
    /// A person took it over. Nothing starts until they give it back.
    Person,
}

impl State {
    fn word(self) -> &'static str {
        match self {
            Self::Open => "open",
            Self::Person => "person",
        }
    }

    fn of(word: &str) -> Self {
        match word {
            "person" => Self::Person,
            _ => Self::Open,
        }
    }
}

/// Which way a message went.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Direction {
    In,
    Out,
    /// Only for the person, such as why a conversation was handed over.
    Note,
}

impl Direction {
    fn word(self) -> &'static str {
        match self {
            Self::In => "in",
            Self::Out => "out",
            Self::Note => "note",
        }
    }

    fn of(word: &str) -> Self {
        match word {
            "in" => Self::In,
            "out" => Self::Out,
            _ => Self::Note,
        }
    }
}

/// A file that came with a message.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct ChatFile {
    pub name: String,
    #[serde(skip_serializing_if = "String::is_empty")]
    pub kind: String,
    #[serde(skip_serializing_if = "is_zero")]
    pub size: u64,
    /// What the service needs to give it out: a number or an address.
    #[serde(skip_serializing_if = "String::is_empty")]
    pub from: String,
    /// Where it is on this computer.
    #[serde(skip_serializing_if = "String::is_empty")]
    pub path: String,
}

fn is_zero(size: &u64) -> bool {
    *size == 0
}

/// One conversation, as the list shows it.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Chat {
    pub id: String,
    /// The id of the app, such as `telegram`.
    pub app: String,
    /// The name of the connection.
    pub account: String,
    /// The customer.
    pub name: String,
    /// The channel or group. Empty for a private conversation.
    pub title: String,
    pub direct: bool,
    pub state: State,
    /// Why a person has to answer.
    #[serde(skip_serializing_if = "String::is_empty")]
    pub reason: String,
    pub last_at: DateTime<Utc>,
    pub last_text: String,
    pub last_way: Direction,
    /// Messages that came since the person looked.
    pub unread: u32,
    /// The number of its newest message, so that a page knows when to read it
    /// again.
    pub newest: i64,
    /// A person has to answer and has not done so yet. What a workflow sent in
    /// the meantime is no answer, and neither is having looked at it.
    pub needs_you: bool,
    /// The run that works on it now.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub run_id: Option<String>,
    /// That run waits for a yes of the person.
    pub waits: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Message {
    pub id: i64,
    pub way: Direction,
    pub sender: String,
    pub text: String,
    pub files: Vec<ChatFile>,
    pub at: DateTime<Utc>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub run_id: Option<String>,
}

/// A conversation with its messages.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Opened {
    pub chat: Chat,
    pub messages: Vec<Message>,
    /// There are older ones than these.
    pub more: bool,
    /// Why an answer cannot go out now, such as the 24 hours of WhatsApp.
    #[serde(skip_serializing_if = "String::is_empty")]
    pub closed: String,
}

/// What a service needs to answer in a conversation.
#[derive(Debug, Clone, PartialEq)]
pub(crate) struct Place {
    pub chat: String,
    pub app: String,
    pub account: String,
    pub channel: String,
    pub root: String,
    pub direct: bool,
    pub person: String,
    pub name: String,
    pub title: String,
    pub meta: Value,
    pub state: State,
    /// The last message of the customer in the service, and when it came.
    pub last_in: Option<(String, DateTime<Utc>)>,
}

/// A message as a service gave it.
#[derive(Debug, Clone, PartialEq)]
pub(crate) struct Letter {
    /// Its number in the service. No other one in this channel has it.
    pub id: String,
    pub channel: String,
    pub title: String,
    pub direct: bool,
    /// The message that the service itself puts it under.
    pub root: String,
    /// The message that it answers.
    pub answers: String,
    pub person: String,
    pub name: String,
    /// It is for the bot: it has its name in it.
    pub mentioned: bool,
    pub text: String,
    pub files: Vec<ChatFile>,
    pub at: DateTime<Utc>,
    pub from: From,
    /// What an answer needs besides the channel.
    pub meta: Value,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub(crate) enum From {
    #[default]
    Person,
    /// Our own bot, or the business itself from another program.
    Us,
    OtherBot,
}

impl Default for Letter {
    fn default() -> Self {
        Self {
            id: String::new(),
            channel: String::new(),
            title: String::new(),
            direct: true,
            root: String::new(),
            answers: String::new(),
            person: String::new(),
            name: String::new(),
            mentioned: false,
            text: String::new(),
            files: Vec::new(),
            at: Utc::now(),
            from: From::Person,
            meta: Value::Null,
        }
    }
}

/// What became of a message that came.
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub(crate) struct Kept {
    pub chat: String,
    pub new: bool,
    /// It can start a workflow.
    pub waits: bool,
    /// A person answers in this conversation, and has to hear about it.
    pub tell: bool,
}

/// A conversation with messages that no workflow has taken.
#[derive(Debug, Clone, PartialEq)]
pub(crate) struct Waiting {
    pub chat: String,
    pub direct: bool,
    pub name: String,
    pub title: String,
    pub channel: String,
    pub messages: Vec<WaitingMessage>,
}

#[derive(Debug, Clone, PartialEq)]
pub(crate) struct WaitingMessage {
    pub id: i64,
    pub text: String,
    pub files: Vec<ChatFile>,
    pub mentioned: bool,
    pub at: DateTime<Utc>,
    pub kept_at: DateTime<Utc>,
}

/// How the collecting goes for one connection.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LineInfo {
    pub app: String,
    pub account: String,
    #[serde(skip_serializing_if = "String::is_empty")]
    pub problem: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub looked_at: Option<DateTime<Utc>>,
}

/// Whose bot or number a key opens. Shows that it works.
pub(crate) async fn who(line: &line::Line) -> Result<Company, Trouble> {
    let mut found = services::who(line).await?;
    found.name = crate::watch::plain_line(&found.name, 200);
    Ok(found)
}

/// A line in the Inbox of the person, and a notification where they want one.
pub(crate) fn tell(db: &SqliteDb, title: &str, body: &str, run_id: Option<&str>) {
    let _ = db.push_notification("chat", title, body, run_id);
    if db.get_notification_prefs().unwrap_or_default().on_approval {
        crate::notify::announce(db, "chat", title, body, run_id);
    }
}

/// Answer by hand. The conversation then belongs to the person until they give
/// it back.
pub async fn answer(
    db: &SqliteDb,
    chat: &str,
    text: &str,
    file: Option<&std::path::Path>,
) -> Result<(), String> {
    act::by_hand(db, chat, text, file).await
}

/// The file at this place of a message, fetched when it is not here yet.
pub async fn file(
    db: &SqliteDb,
    chat: &str,
    message: i64,
    place: usize,
) -> Result<std::path::PathBuf, String> {
    let gone = "This file is not there any more.";
    let words = |error: crate::db::DbError| error.to_string();
    let opened = db.open_chat(chat, MOST_MESSAGES);
    let opened = opened.map_err(words)?.ok_or(gone)?;
    let found = opened.messages.into_iter().find(|one| one.id == message);
    let mut files = found.map(|one| one.files).unwrap_or_default();
    let file = files.get_mut(place).ok_or(gone)?;
    let app = crate::business::app(&opened.chat.app).ok_or("Orchevia does not know this app.")?;
    if let Err(why) = crate::mailbox::takes(&file.name, 0) {
        return Err(format!(
            "Orchevia does not save {why}. Look at it in {}.",
            app.name
        ));
    }
    if file.path.is_empty() || !std::path::Path::new(&file.path).is_file() {
        let line = crate::business::line(db, app, &opened.chat.account)?;
        let folder = crate::workspace::root(db)
            .map(|root| chat_folder(&root, chat))
            .ok_or("There is no folder for the files of messages. Choose a workspace folder in Settings.")?;
        file.path.clear();
        watch::bring(&line, file, &folder).await;
        if file.path.is_empty() {
            return Err(format!(
                "{} did not give this file. Look for it there.",
                app.name
            ));
        }
    }
    let path = std::path::PathBuf::from(&file.path);
    db.file_is_here(message, &files).map_err(words)?;
    Ok(path)
}

/// The channels of a connection, for the choice in a watcher: those of the
/// service, and those of which a message came.
pub async fn rooms(db: &SqliteDb, app: &str, account: &str) -> Result<Vec<Room>, String> {
    let app = crate::business::app(app).ok_or("Orchevia does not know this app.")?;
    let line = crate::business::line(db, app, account)?;
    let mut found = services::rooms(&line)
        .await
        .map_err(|trouble| trouble.message)?;
    let known = db
        .known_rooms(&app.id, account)
        .map_err(|e| e.to_string())?;
    for room in known {
        if !found.iter().any(|one| one.id == room.id) {
            found.push(room);
        }
    }
    found.sort_by_key(|room| room.name.to_lowercase());
    Ok(found)
}

/// Always with three digits, so that two times compare like their texts.
fn stamp(at: DateTime<Utc>) -> String {
    at.to_rfc3339_opts(SecondsFormat::Millis, true)
}

fn time(text: &str) -> DateTime<Utc> {
    DateTime::parse_from_rfc3339(text).map_or_else(|_| Utc::now(), |at| at.with_timezone(&Utc))
}

/// What is left of a message of a deleted conversation: enough to know it
/// again, and nothing that says who wrote what.
fn gone_mark(app: &str, account: &str, channel: &str, id: &str) -> String {
    crate::standing::digest(&serde_json::json!([app, account, channel, id]))
}

/// The same files as the service gave them, wherever they are here.
fn same_files(one: &[ChatFile], other: &[&ChatFile]) -> bool {
    let named = |file: &ChatFile| (file.name.clone(), file.from.clone(), file.size);
    one.len() == other.len()
        && (one.iter().zip(other)).all(|(one, other)| named(one) == named(other))
}

fn files_of(text: &str) -> Vec<ChatFile> {
    serde_json::from_str(text).unwrap_or_default()
}

/// Without letters that nobody sees, and not longer than what is kept.
fn clean(text: &str, most: usize) -> String {
    let keeps = |c: &char| matches!(c, '\n' | '\t') || !c.is_control();
    let text: String = text.replace("\r\n", "\n").chars().filter(keeps).collect();
    match text.char_indices().nth(most) {
        Some((end, _)) => format!("{}…", text[..end].trim_end()),
        None => text.trim().to_string(),
    }
}

fn new_id() -> String {
    let id = uuid::Uuid::new_v4().simple().to_string();
    format!("c{}", &id[..20])
}

/// Whether this is the number of a conversation, and so a safe name of a folder.
pub(crate) fn is_chat_id(id: &str) -> bool {
    id.len() == 21 && id.starts_with('c') && id.bytes().skip(1).all(|byte| byte.is_ascii_hexdigit())
}

const CHAT: &str = "SELECT c.id, c.app, c.account, c.name, c.title, c.direct, c.state, c.reason, c.last_at,
   coalesce((SELECT m.text FROM chat_messages m WHERE m.chat_id = c.id AND m.way <> 'note' ORDER BY m.at DESC, m.id DESC LIMIT 1), ''),
   coalesce((SELECT m.way FROM chat_messages m WHERE m.chat_id = c.id AND m.way <> 'note' ORDER BY m.at DESC, m.id DESC LIMIT 1), 'in'),
   (SELECT count(*) FROM chat_messages m WHERE m.chat_id = c.id AND m.way = 'in' AND m.id > c.seen),
   (c.state = 'person' AND coalesce((SELECT m.way FROM chat_messages m WHERE m.chat_id = c.id AND (m.way <> 'out' OR m.run_id IS NULL) ORDER BY m.at DESC, m.id DESC LIMIT 1), 'in') <> 'out') AS needs_you,
   coalesce((SELECT max(m.id) FROM chat_messages m WHERE m.chat_id = c.id), 0)
   FROM chats c";

fn chat_of(row: &Row<'_>) -> rusqlite::Result<Chat> {
    let text: String = row.get(9)?;
    Ok(Chat {
        id: row.get(0)?,
        app: row.get(1)?,
        account: row.get(2)?,
        name: row.get(3)?,
        title: row.get(4)?,
        direct: row.get(5)?,
        state: State::of(&row.get::<_, String>(6)?),
        reason: row.get(7)?,
        last_at: time(&row.get::<_, String>(8)?),
        last_text: clean(&text, 200),
        last_way: Direction::of(&row.get::<_, String>(10)?),
        unread: row.get(11)?,
        needs_you: row.get(12)?,
        newest: row.get(13)?,
        run_id: None,
        waits: false,
    })
}

/// The conversation that a message belongs to, by its channel and the message
/// that began it. A private channel is one conversation.
fn home_of(conn: &Connection, line: (&str, &str), letter: &Letter) -> rusqlite::Result<String> {
    if letter.direct {
        return Ok(String::new());
    }
    if !letter.root.is_empty() {
        return Ok(letter.root.clone());
    }
    if !letter.answers.is_empty() {
        let known = conn
            .query_row(
                "SELECT c.root FROM chat_messages m JOIN chats c ON c.id = m.chat_id
                 WHERE m.outside_id = ?1 AND c.app = ?2 AND c.account = ?3 AND c.channel = ?4",
                params![letter.answers, line.0, line.1, letter.channel],
                |row| row.get(0),
            )
            .optional()?;
        if let Some(root) = known {
            return Ok(root);
        }
    }
    Ok(letter.id.clone())
}

/// The customer changed a message. That counts as long as no workflow began
/// with it, and they can change it again in the next seconds.
fn change(conn: &Connection, chat: &str, letter: &Letter, now: DateTime<Utc>) -> DbResult<bool> {
    let before: Option<(String, String, bool, String)> = conn
        .query_row(
            "SELECT text, files, mentioned, taken FROM chat_messages
             WHERE chat_id = ?1 AND outside_id = ?2 AND way = 'in' AND taken IN ('', 'person')",
            [chat, &letter.id],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)),
        )
        .optional()?;
    let Some((had, had_files, mentioned, taken)) = before else {
        return Ok(false);
    };
    let text = clean(&letter.text, MAX_TEXT);
    let files: Vec<&ChatFile> = letter.files.iter().take(MAX_FILES).collect();
    if had == text && mentioned == letter.mentioned && same_files(&files_of(&had_files), &files) {
        return Ok(false);
    }
    conn.execute(
        "UPDATE chat_messages SET text = ?3, files = ?4, mentioned = ?5, kept_at = ?6
         WHERE chat_id = ?1 AND outside_id = ?2",
        params![
            chat,
            letter.id,
            text,
            serde_json::to_string(&files)?,
            letter.mentioned,
            stamp(now)
        ],
    )?;
    Ok(taken.is_empty())
}

impl SqliteDb {
    /// Keep a message that came. The same one a second time changes nothing.
    pub(crate) fn keep_letter(&self, app: &str, account: &str, letter: &Letter) -> DbResult<Kept> {
        let mut conn = self.connection()?;
        let tx = conn.transaction()?;
        let deleted: bool = tx.query_row(
            "SELECT EXISTS (SELECT 1 FROM chat_gone WHERE mark = ?1)",
            [gone_mark(app, account, &letter.channel, &letter.id)],
            |row| row.get(0),
        )?;
        if deleted {
            return Ok(Kept::default());
        }
        let root = home_of(&tx, (app, account), letter)?;
        let known: Option<(String, String, String)> = tx
            .query_row(
                "SELECT id, person, state FROM chats
                 WHERE app = ?1 AND account = ?2 AND channel = ?3 AND root = ?4",
                params![app, account, letter.channel, root],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
            )
            .optional()?;
        let now = Utc::now();
        // A clock of a service can be ahead, and it must not hold anything up.
        let at = letter.at.min(now);
        let (chat, person, state) = match known {
            Some((chat, person, state)) => (chat, person, State::of(&state)),
            // What the business writes first is no question of a customer.
            None if letter.from != From::Person => return Ok(Kept::default()),
            None => {
                let chat = new_id();
                tx.execute(
                    "INSERT INTO chats (id, app, account, channel, root, direct, person, name, title, meta, created_at, last_at)
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12)",
                    params![
                        chat,
                        app,
                        account,
                        letter.channel,
                        root,
                        letter.direct,
                        letter.person,
                        clean(&letter.name, 200),
                        clean(&letter.title, 200),
                        letter.meta.to_string(),
                        stamp(now),
                        stamp(at)
                    ],
                )?;
                (chat, letter.person.clone(), State::Open)
            }
        };
        let customer = letter.from == From::Person && (letter.direct || letter.person == person);
        // A part of an answer that is here as a whole.
        let part = letter.from == From::Us
            && tx.query_row(
                "SELECT EXISTS (SELECT 1 FROM chat_messages m, json_each(m.parts) p
                                WHERE m.chat_id = ?1 AND p.value = ?2)",
                [&chat, &letter.id],
                |row| row.get(0),
            )?;
        if part {
            return Ok(Kept {
                chat,
                ..Kept::default()
            });
        }
        let taken = match letter.from {
            From::Us => "own",
            From::OtherBot => "bot",
            From::Person if state == State::Person => "person",
            From::Person if customer || letter.mentioned => "",
            // Somebody else in the same thread talks to the customer.
            From::Person => "other",
        };
        let way = if letter.from == From::Us {
            Direction::Out
        } else {
            Direction::In
        };
        let files: Vec<&ChatFile> = letter.files.iter().take(MAX_FILES).collect();
        let text = clean(&letter.text, MAX_TEXT);
        let new = tx.execute(
            "INSERT INTO chat_messages (chat_id, outside_id, way, sender, text, files, mentioned, at, kept_at, taken)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)
             ON CONFLICT (chat_id, outside_id) DO NOTHING",
            params![
                chat,
                letter.id,
                way.word(),
                clean(&letter.name, 200),
                text,
                serde_json::to_string(&files)?,
                letter.mentioned,
                stamp(at),
                stamp(now),
                taken
            ],
        )? > 0;
        if !new {
            change(&tx, &chat, letter, now)?;
        }
        if new {
            tx.execute(
                "UPDATE chats SET last_at = max(last_at, ?2) WHERE id = ?1",
                params![chat, stamp(at)],
            )?;
        }
        if customer {
            tx.execute(
                "UPDATE chats SET name = CASE ?2 WHEN '' THEN name ELSE ?2 END,
                                  title = CASE ?3 WHEN '' THEN title ELSE ?3 END,
                                  meta = CASE ?4 WHEN 'null' THEN meta ELSE ?4 END
                 WHERE id = ?1",
                params![
                    chat,
                    clean(&letter.name, 200),
                    clean(&letter.title, 200),
                    letter.meta.to_string()
                ],
            )?;
        }
        // One notice is enough until the person looks.
        let unseen: i64 = tx.query_row(
            "SELECT count(*) FROM chat_messages m JOIN chats c ON c.id = m.chat_id
             WHERE c.id = ?1 AND m.way = 'in' AND m.id > c.seen",
            [&chat],
            |row| row.get(0),
        )?;
        tx.commit()?;
        Ok(Kept {
            chat,
            new,
            waits: new && taken.is_empty(),
            tell: new && taken == "person" && unseen == 1,
        })
    }

    /// The customer changed a message. One that is not here stays away: it is
    /// from before, or its conversation was deleted. Returns whether it waits for
    /// a workflow.
    pub(crate) fn change_letter(
        &self,
        app: &str,
        account: &str,
        letter: &Letter,
    ) -> DbResult<bool> {
        let conn = self.connection()?;
        let chat: Option<String> = conn
            .query_row(
                "SELECT c.id FROM chat_messages m JOIN chats c ON c.id = m.chat_id
                 WHERE m.outside_id = ?4 AND c.app = ?1 AND c.account = ?2 AND c.channel = ?3",
                [app, account, &letter.channel, &letter.id],
                |row| row.get(0),
            )
            .optional()?;
        chat.map_or(Ok(false), |chat| change(&conn, &chat, letter, Utc::now()))
    }

    /// The customer took a message back. Nothing begins with it any more. What a
    /// workflow or a person has seen already stays.
    pub(crate) fn drop_letter(
        &self,
        app: &str,
        account: &str,
        channel: &str,
        id: &str,
    ) -> DbResult<bool> {
        Ok(self.connection()?.execute(
            "DELETE FROM chat_messages WHERE outside_id = ?4 AND taken = '' AND chat_id IN
               (SELECT id FROM chats WHERE app = ?1 AND account = ?2 AND channel = ?3)",
            [app, account, channel, id],
        )? > 0)
    }

    /// An answer went out as several messages. Each can come back from the
    /// service, and each can fail to arrive.
    pub(crate) fn keep_parts(&self, chat: &str, answer: &str, parts: &[String]) -> DbResult<()> {
        let mut conn = self.connection()?;
        let tx = conn.transaction()?;
        tx.execute(
            "UPDATE chat_messages SET parts = ?3 WHERE chat_id = ?1 AND outside_id = ?2",
            params![chat, answer, serde_json::to_string(parts)?],
        )?;
        for part in parts.iter().filter(|part| *part != answer) {
            tx.execute(
                "DELETE FROM chat_messages WHERE chat_id = ?1 AND outside_id = ?2 AND way = 'out'",
                [chat, part],
            )?;
        }
        tx.commit()?;
        Ok(())
    }

    /// An answer by hand is about to go out.
    pub(crate) fn begin_sending(&self, mark: &str, chat: &str, text: &str) -> DbResult<()> {
        self.connection()?.execute(
            "INSERT INTO chat_sending (mark, chat_id, text) VALUES (?1, ?2, ?3)",
            params![mark, chat, clean(text, MAX_TEXT)],
        )?;
        Ok(())
    }

    /// It is known what became of it.
    pub(crate) fn end_sending(&self, mark: &str) -> DbResult<()> {
        self.connection()?
            .execute("DELETE FROM chat_sending WHERE mark = ?1", [mark])?;
        Ok(())
    }

    /// The answers that were on their way when the app ended: the mark, the
    /// conversation and the text.
    pub(crate) fn cut_off_sendings(&self) -> DbResult<Vec<(String, String, String)>> {
        let conn = self.connection()?;
        let mut statement = conn.prepare("SELECT mark, chat_id, text FROM chat_sending")?;
        let rows = statement.query_map([], |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)))?;
        Ok(rows.collect::<Result<_, _>>()?)
    }

    /// Note an answer that went out, or a line that only the person sees.
    pub(crate) fn keep_answer(
        &self,
        chat: &str,
        way: Direction,
        (outside_id, sender, text): (&str, &str, &str),
        files: &[ChatFile],
        run_id: Option<&str>,
    ) -> DbResult<()> {
        let mut conn = self.connection()?;
        let tx = conn.transaction()?;
        let now = stamp(Utc::now());
        let own = match outside_id {
            "" => format!("orchevia-{}", uuid::Uuid::new_v4().simple()),
            id => id.to_string(),
        };
        // The service can bring our own message before this line is written.
        tx.execute(
            "INSERT INTO chat_messages (chat_id, outside_id, way, sender, text, files, at, kept_at, taken, run_id)
             SELECT id, ?2, ?3, ?4, ?5, ?6, ?7, ?7, 'own', ?8 FROM chats WHERE id = ?1
             ON CONFLICT (chat_id, outside_id) DO UPDATE SET sender = excluded.sender, run_id = excluded.run_id",
            params![
                chat,
                own,
                way.word(),
                sender,
                clean(text, MAX_TEXT),
                serde_json::to_string(files)?,
                now,
                run_id
            ],
        )?;
        tx.execute(
            "UPDATE chats SET last_at = max(last_at, ?2) WHERE id = ?1",
            params![chat, now],
        )?;
        tx.commit()?;
        Ok(())
    }

    pub(crate) fn chat_place(&self, id: &str) -> DbResult<Option<Place>> {
        let conn = self.connection()?;
        let place = conn
            .query_row(
                "SELECT id, app, account, channel, root, direct, person, name, title, meta, state FROM chats WHERE id = ?1",
                [id],
                |row| {
                    Ok(Place {
                        chat: row.get(0)?,
                        app: row.get(1)?,
                        account: row.get(2)?,
                        channel: row.get(3)?,
                        root: row.get(4)?,
                        direct: row.get(5)?,
                        person: row.get(6)?,
                        name: row.get(7)?,
                        title: row.get(8)?,
                        meta: serde_json::from_str(&row.get::<_, String>(9)?).unwrap_or_default(),
                        state: State::of(&row.get::<_, String>(10)?),
                        last_in: None,
                    })
                },
            )
            .optional()?;
        let Some(mut place) = place else {
            return Ok(None);
        };
        place.last_in = conn
            .query_row(
                "SELECT m.outside_id, m.at FROM chat_messages m
                 WHERE m.chat_id = ?1 AND m.way = 'in' AND m.taken NOT IN ('bot', 'other')
                 ORDER BY m.at DESC, m.id DESC LIMIT 1",
                [id],
                |row| Ok((row.get(0)?, time(&row.get::<_, String>(1)?))),
            )
            .optional()?;
        Ok(Some(place))
    }

    /// Note a message that began a conversation, and give back its number. It
    /// is in no list before somebody answers.
    pub(crate) fn begin_chat(
        &self,
        app: &str,
        account: &str,
        (to, name): (&services::Target, &str),
        message: &str,
    ) -> DbResult<String> {
        let root = if to.direct { "" } else { message };
        let (id, now) = (new_id(), stamp(Utc::now()));
        let (person, title) = if to.direct { (name, "") } else { ("", name) };
        let conn = self.connection()?;
        conn.execute(
            "INSERT INTO chats (id, app, account, channel, root, direct, name, title, created_at, last_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?9)
             ON CONFLICT (app, account, channel, root) DO NOTHING",
            params![id, app, account, to.channel, root, to.direct, clean(person, 200), clean(title, 200), now],
        )?;
        Ok(conn.query_row(
            "SELECT id FROM chats WHERE app = ?1 AND account = ?2 AND channel = ?3 AND root = ?4",
            [app, account, &to.channel, root],
            |row| row.get(0),
        )?)
    }

    /// The private conversation with somebody, by the number of the service.
    pub(crate) fn direct_chat(
        &self,
        app: &str,
        account: &str,
        channel: &str,
    ) -> DbResult<Option<Place>> {
        let id: Option<String> = self
            .connection()?
            .query_row(
                "SELECT id FROM chats WHERE app = ?1 AND account = ?2 AND channel = ?3 AND direct = 1",
                [app, account, channel],
                |row| row.get(0),
            )
            .optional()?;
        id.map_or(Ok(None), |id| self.chat_place(&id))
    }

    /// The private conversations with somebody of this name.
    pub(crate) fn chats_called(
        &self,
        app: &str,
        account: &str,
        name: &str,
    ) -> DbResult<Vec<String>> {
        let conn = self.connection()?;
        let mut statement = conn.prepare(
            "SELECT id, name FROM chats WHERE app = ?1 AND account = ?2 AND direct = 1 AND name <> '' ORDER BY last_at DESC",
        )?;
        let wanted = name.trim().to_lowercase();
        let rows = statement.query_map([app, account], |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
        })?;
        let all: Vec<(String, String)> = rows.collect::<Result<_, _>>()?;
        let same = |(_, name): &(String, String)| name.trim().to_lowercase() == wanted;
        Ok(all.into_iter().filter(same).map(|(id, _)| id).collect())
    }

    /// Whether a run gave this conversation to a person, so that it may still
    /// say so to the customer.
    pub(crate) fn handed_over_by(&self, chat: &str, run: &str) -> DbResult<bool> {
        Ok(self.connection()?.query_row(
            "SELECT EXISTS (SELECT 1 FROM chat_messages WHERE chat_id = ?1 AND way = 'note' AND run_id = ?2)",
            [chat, run],
            |row| row.get(0),
        )?)
    }

    /// The conversation that has a message of ours with this number, and the
    /// number of the whole answer that it is a part of.
    pub(crate) fn chat_of_answer(
        &self,
        app: &str,
        account: &str,
        id: &str,
    ) -> DbResult<Option<(String, String)>> {
        Ok(self
            .connection()?
            .query_row(
                "SELECT m.chat_id, m.outside_id FROM chat_messages m JOIN chats c ON c.id = m.chat_id
                 WHERE m.way = 'out' AND c.app = ?1 AND c.account = ?2
                   AND (m.outside_id = ?3 OR EXISTS (SELECT 1 FROM json_each(m.parts) p WHERE p.value = ?3))",
                [app, account, id],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .optional()?)
    }

    /// The conversations, the last one first. Those that wait for a person come
    /// before all others.
    pub fn list_chats(&self, most: usize) -> DbResult<Vec<Chat>> {
        self.chats_among(None, most)
    }

    /// Those with these words in the name, the channel, the service or any
    /// message, also when it is long ago.
    pub fn find_chats(&self, words: &str, most: usize) -> DbResult<Vec<Chat>> {
        let words = words.trim().to_lowercase();
        if words.is_empty() {
            return self.list_chats(most);
        }
        let fits = |text: &str| text.to_lowercase().contains(&words);
        let mut ids = std::collections::BTreeSet::new();
        {
            let conn = self.connection()?;
            let mut statement = conn.prepare("SELECT id, app, name, title FROM chats")?;
            let mut rows = statement.query([])?;
            while let Some(row) = rows.next()? {
                let app: String = row.get(1)?;
                let service = crate::business::app(&app).map_or("", |app| app.name.as_str());
                let (name, title): (String, String) = (row.get(2)?, row.get(3)?);
                if fits(&format!("{name} {title}")) || fits(service) {
                    ids.insert(row.get::<_, String>(0)?);
                }
            }
            // SQLite knows upper and lower case only of English letters.
            let mut statement = conn
                .prepare("SELECT chat_id, sender, text FROM chat_messages WHERE way <> 'note'")?;
            let mut rows = statement.query([])?;
            while let Some(row) = rows.next()? {
                let id: String = row.get(0)?;
                if !ids.contains(&id)
                    && (fits(&row.get::<_, String>(1)?) || fits(&row.get::<_, String>(2)?))
                {
                    ids.insert(id);
                }
            }
        }
        self.chats_among(Some(&serde_json::to_string(&ids)?), most)
    }

    /// The list, or what of it is in `ids`, a JSON list.
    fn chats_among(&self, ids: Option<&str>, most: usize) -> DbResult<Vec<Chat>> {
        let mut found: Vec<Chat> = {
            let conn = self.connection()?;
            let sql = format!(
                "{CHAT} WHERE (c.state = 'person' OR EXISTS (SELECT 1 FROM chat_messages m WHERE m.chat_id = c.id AND m.way = 'in'))
                 AND (?2 IS NULL OR c.id IN (SELECT value FROM json_each(?2)))
                 ORDER BY needs_you DESC, c.last_at DESC, c.id LIMIT ?1"
            );
            let mut statement = conn.prepare(&sql)?;
            let most = most.min(MOST_CHATS) as i64;
            let rows = statement.query_map(params![most, ids], chat_of)?;
            rows.collect::<Result<_, _>>()?
        };
        self.add_runs(&mut found)?;
        Ok(found)
    }

    fn add_runs(&self, chats: &mut [Chat]) -> DbResult<()> {
        let runs = self.list_active_runs()?;
        for chat in chats {
            let its = |run: &&crate::db::StoredRun| run.inputs.get("chatId") == Some(&chat.id);
            if let Some(run) = runs.iter().find(its) {
                chat.run_id = Some(run.id.clone());
                chat.waits = run.status == crate::db::RunStatus::Paused;
            }
        }
        Ok(())
    }

    /// One conversation with its newest `most` messages in their order.
    pub fn open_chat(&self, id: &str, most: usize) -> DbResult<Option<Opened>> {
        let most = most.clamp(1, MOST_MESSAGES);
        let (mut chat, mut messages) = {
            let conn = self.connection()?;
            let chat = conn
                .query_row(&format!("{CHAT} WHERE c.id = ?1"), [id], chat_of)
                .optional()?;
            let Some(chat) = chat else {
                return Ok(None);
            };
            (chat, messages_of(&conn, id, most + 1)?)
        };
        self.add_runs(std::slice::from_mut(&mut chat))?;
        let more = messages.len() > most;
        if more {
            messages.remove(0);
        }
        let place = self.chat_place(id)?;
        Ok(Some(Opened {
            chat,
            messages,
            more,
            closed: place
                .and_then(|place| services::closed(&place))
                .unwrap_or_default(),
        }))
    }

    /// The person looked at it.
    pub fn chat_seen(&self, id: &str) -> DbResult<()> {
        self.connection()?.execute(
            "UPDATE chats SET seen = coalesce((SELECT max(m.id) FROM chat_messages m WHERE m.chat_id = ?1), seen) WHERE id = ?1",
            [id],
        )?;
        Ok(())
    }

    /// The person saw the messages up to this one. One that came while the page
    /// was read stays new.
    pub fn chat_seen_to(&self, id: &str, message: i64) -> DbResult<()> {
        self.connection()?.execute(
            "UPDATE chats SET seen = max(seen, min(?2, coalesce((SELECT max(m.id) FROM chat_messages m WHERE m.chat_id = ?1), 0))) WHERE id = ?1",
            params![id, message],
        )?;
        Ok(())
    }

    /// Take a conversation over, or give it back. Returns whether it changed.
    /// What came while a person answered starts nothing afterwards.
    pub fn set_chat_state(&self, id: &str, state: State, reason: &str) -> DbResult<bool> {
        let mut conn = self.connection()?;
        let tx = conn.transaction()?;
        let changed = tx.execute(
            "UPDATE chats SET state = ?2, reason = ?3 WHERE id = ?1 AND (state <> ?2 OR reason <> ?3)",
            params![id, state.word(), clean(reason, 500)],
        )? > 0;
        tx.execute(
            "UPDATE chat_messages SET taken = 'person' WHERE chat_id = ?1 AND taken = ''",
            [id],
        )?;
        tx.commit()?;
        Ok(changed)
    }

    /// Delete a conversation. A service can bring one of its messages again, and
    /// that must not begin it anew.
    pub fn delete_chat(&self, id: &str) -> DbResult<bool> {
        let mut conn = self.connection()?;
        let tx = conn.transaction()?;
        let now = Utc::now();
        let since = stamp(now - Duration::days(GONE_DAYS));
        let marks: Vec<String> = {
            let mut statement = tx.prepare(
                "SELECT c.app, c.account, c.channel, m.outside_id
                 FROM chat_messages m JOIN chats c ON c.id = m.chat_id
                 WHERE c.id = ?1 AND m.way = 'in' AND m.kept_at >= ?2",
            )?;
            let rows = statement.query_map([id, &since], |row| {
                let text = |place: usize| row.get::<_, String>(place);
                Ok(gone_mark(&text(0)?, &text(1)?, &text(2)?, &text(3)?))
            })?;
            rows.collect::<Result<_, _>>()?
        };
        for mark in marks {
            tx.execute(
                "INSERT OR REPLACE INTO chat_gone (mark, at) VALUES (?1, ?2)",
                [mark, stamp(now)],
            )?;
        }
        let gone = tx.execute("DELETE FROM chats WHERE id = ?1", [id])? > 0;
        tx.commit()?;
        Ok(gone)
    }

    /// Whether this connection has conversations.
    pub(crate) fn has_chats(&self, app: &str, account: &str) -> DbResult<bool> {
        Ok(self.connection()?.query_row(
            "SELECT EXISTS (SELECT 1 FROM chats WHERE app = ?1 AND account = ?2)",
            [app, account],
            |row| row.get(0),
        )?)
    }

    /// The connection is gone, and its conversations go with it.
    pub(crate) fn delete_chats_of(&self, app: &str, account: &str) -> DbResult<()> {
        let conn = self.connection()?;
        conn.execute(
            "DELETE FROM chats WHERE app = ?1 AND account = ?2",
            [app, account],
        )?;
        conn.execute(
            "DELETE FROM chat_lines WHERE app = ?1 AND account = ?2",
            [app, account],
        )?;
        Ok(())
    }

    pub(crate) fn delete_old_chats(&self, now: DateTime<Utc>) -> DbResult<usize> {
        let conn = self.connection()?;
        let before = stamp(now - Duration::days(KEEP_DAYS));
        conn.execute("DELETE FROM chat_messages WHERE at < ?1", [&before])?;
        conn.execute(
            "DELETE FROM chat_gone WHERE at < ?1",
            [stamp(now - Duration::days(GONE_DAYS))],
        )?;
        Ok(conn.execute("DELETE FROM chats WHERE last_at < ?1", [&before])?)
    }

    // -- For the watchers ------------------------------------------------------------

    /// The conversations of a connection with messages that wait, the one that
    /// waits longest first.
    pub(crate) fn waiting_chats(&self, app: &str, account: &str) -> DbResult<Vec<Waiting>> {
        let conn = self.connection()?;
        let mut statement = conn.prepare(
            "SELECT c.id, c.direct, c.name, c.title, c.channel, m.id, m.text, m.files, m.mentioned, m.at, m.kept_at
             FROM chat_messages m JOIN chats c ON c.id = m.chat_id
             WHERE m.taken = '' AND c.app = ?1 AND c.account = ?2 ORDER BY m.at, m.id",
        )?;
        let mut rows = statement.query([app, account])?;
        let mut found: Vec<Waiting> = Vec::new();
        while let Some(row) = rows.next()? {
            let id: String = row.get(0)?;
            let message = WaitingMessage {
                id: row.get(5)?,
                text: row.get(6)?,
                files: files_of(&row.get::<_, String>(7)?),
                mentioned: row.get(8)?,
                at: time(&row.get::<_, String>(9)?),
                kept_at: time(&row.get::<_, String>(10)?),
            };
            match found.iter_mut().find(|one| one.chat == id) {
                Some(chat) => chat.messages.push(message),
                None => found.push(Waiting {
                    chat: id,
                    direct: row.get(1)?,
                    name: row.get(2)?,
                    title: row.get(3)?,
                    channel: row.get(4)?,
                    messages: vec![message],
                }),
            }
        }
        Ok(found)
    }

    /// Whether a message waits for a workflow.
    pub(crate) fn messages_wait(&self, app: &str, account: &str) -> DbResult<bool> {
        Ok(self.connection()?.query_row(
            "SELECT EXISTS (SELECT 1 FROM chat_messages m JOIN chats c ON c.id = m.chat_id
                            WHERE m.taken = '' AND c.app = ?1 AND c.account = ?2)",
            [app, account],
            |row| row.get(0),
        )?)
    }

    /// The watcher whose workflow worked in this conversation last. What
    /// follows is for it, without the words that began it.
    pub(crate) fn chat_watcher(&self, chat: &str) -> DbResult<String> {
        let found: Option<String> = self
            .connection()?
            .query_row("SELECT watcher FROM chats WHERE id = ?1", [chat], |row| {
                row.get(0)
            })
            .optional()?;
        Ok(found.unwrap_or_default())
    }

    pub(crate) fn note_watcher(&self, chat: &str, watcher: &str) -> DbResult<()> {
        self.connection()?.execute(
            "UPDATE chats SET watcher = ?2 WHERE id = ?1",
            [chat, watcher],
        )?;
        Ok(())
    }

    /// A line for the person that stands there once, however often it is told.
    pub(crate) fn note_once(&self, chat: &str, id: &str, text: &str) -> DbResult<bool> {
        let now = stamp(Utc::now());
        let new = self.connection()?.execute(
            "INSERT INTO chat_messages (chat_id, outside_id, way, text, at, kept_at, taken)
             VALUES (?1, ?2, 'note', ?3, ?4, ?4, 'own') ON CONFLICT (chat_id, outside_id) DO NOTHING",
            params![chat, id, clean(text, MAX_TEXT), now],
        )?;
        Ok(new > 0)
    }

    /// Say what became of messages that waited. With `from` only when they are
    /// still as they were.
    pub(crate) fn take_messages(&self, ids: &[i64], from: &str, to: &str) -> DbResult<usize> {
        let mut conn = self.connection()?;
        let tx = conn.transaction()?;
        let mut count = 0;
        for id in ids {
            count += tx.execute(
                "UPDATE chat_messages SET taken = ?3 WHERE id = ?1 AND taken = ?2",
                params![id, from, to],
            )?;
        }
        if count != ids.len() {
            return Ok(0);
        }
        tx.commit()?;
        Ok(count)
    }

    /// The messages whose run was about to begin when the app ended, by the
    /// number of that start.
    pub(crate) fn begun_messages(&self, app: &str, account: &str) -> DbResult<Vec<(i64, String)>> {
        let conn = self.connection()?;
        let mut statement = conn.prepare(
            "SELECT m.id, m.taken FROM chat_messages m JOIN chats c ON c.id = m.chat_id
             WHERE m.taken LIKE 'start:%' AND m.run_id IS NULL AND c.app = ?1 AND c.account = ?2",
        )?;
        let rows = statement.query_map([app, account], |row| Ok((row.get(0)?, row.get(1)?)))?;
        Ok(rows.collect::<Result<_, _>>()?)
    }

    pub(crate) fn message_run(&self, ids: &[i64], run_id: &str) -> DbResult<()> {
        let conn = self.connection()?;
        for id in ids {
            conn.execute(
                "UPDATE chat_messages SET run_id = ?2 WHERE id = ?1",
                params![id, run_id],
            )?;
        }
        Ok(())
    }

    /// How many answers a workflow sent to a conversation since then.
    pub(crate) fn answers_since(&self, chat: &str, since: DateTime<Utc>) -> DbResult<usize> {
        let count: i64 = self.connection()?.query_row(
            "SELECT count(*) FROM chat_messages WHERE chat_id = ?1 AND way = 'out' AND run_id IS NOT NULL AND at >= ?2",
            params![chat, stamp(since)],
            |row| row.get(0),
        )?;
        Ok(usize::try_from(count).unwrap_or_default())
    }

    /// When somebody, a workflow or a person, answered here the last time.
    pub(crate) fn last_answer(&self, chat: &str) -> DbResult<Option<DateTime<Utc>>> {
        let at: Option<String> = self.connection()?.query_row(
            "SELECT max(at) FROM chat_messages WHERE chat_id = ?1 AND way = 'out'",
            [chat],
            |row| row.get(0),
        )?;
        Ok(at.and_then(|at| DateTime::parse_from_rfc3339(&at).ok().map(|at| at.to_utc())))
    }

    /// Whether the customer was told that an AI answers.
    pub(crate) fn was_told(&self, chat: &str) -> DbResult<bool> {
        Ok(self.connection()?.query_row(
            "SELECT EXISTS (SELECT 1 FROM chats WHERE id = ?1 AND told = 1)",
            [chat],
            |row| row.get(0),
        )?)
    }

    pub(crate) fn note_told(&self, chat: &str) -> DbResult<()> {
        self.connection()?
            .execute("UPDATE chats SET told = 1 WHERE id = ?1", [chat])?;
        Ok(())
    }

    /// The last answer of a workflow here.
    pub(crate) fn last_automatic(&self, chat: &str) -> DbResult<Option<i64>> {
        Ok(self.connection()?.query_row(
            "SELECT max(id) FROM chat_messages WHERE chat_id = ?1 AND way = 'out' AND run_id IS NOT NULL",
            [chat],
            |row| row.get(0),
        )?)
    }

    /// What was said before the messages with these numbers, for an AI: who,
    /// when and what, the newest at the end.
    pub(crate) fn chat_history(&self, chat: &str, before: Option<i64>) -> DbResult<String> {
        let messages = messages_of(&*self.connection()?, chat, 60)?;
        let mut lines: Vec<String> = Vec::new();
        let mut length = 0;
        for message in messages.iter().rev() {
            if message.way == Direction::Note || before.is_some_and(|id| message.id >= id) {
                continue;
            }
            let who = match message.way {
                Direction::In if !message.sender.is_empty() => message.sender.as_str(),
                Direction::In => "Customer",
                _ => "We",
            };
            let mut line = format!(
                "{} {who}: {}",
                message.at.format("%Y-%m-%d %H:%M"),
                message.text
            );
            if !message.files.is_empty() {
                let names: Vec<&str> = message.files.iter().map(|one| one.name.as_str()).collect();
                line.push_str(&format!(" [{}]", names.join(", ")));
            }
            length += line.chars().count();
            if length > MAX_HISTORY && !lines.is_empty() {
                break;
            }
            lines.push(clean(&line, MAX_HISTORY));
        }
        lines.reverse();
        Ok(lines.join("\n"))
    }

    // -- For the part that collects ----------------------------------------------------

    /// What began the conversations of channels that somebody wrote in lately.
    pub(crate) fn active_roots(
        &self,
        app: &str,
        account: &str,
        since: DateTime<Utc>,
    ) -> DbResult<Vec<(String, String)>> {
        let conn = self.connection()?;
        let mut statement = conn.prepare(
            "SELECT channel, root FROM chats WHERE app = ?1 AND account = ?2 AND direct = 0 AND root <> '' AND last_at >= ?3
             ORDER BY last_at DESC LIMIT 60",
        )?;
        let rows = statement.query_map(params![app, account, stamp(since)], |row| {
            Ok((row.get(0)?, row.get(1)?))
        })?;
        Ok(rows.collect::<Result<_, _>>()?)
    }

    /// The private conversations since then, each with its last message.
    pub(crate) fn direct_channels(
        &self,
        app: &str,
        account: &str,
        since: DateTime<Utc>,
    ) -> DbResult<Vec<(String, String)>> {
        let conn = self.connection()?;
        let mut statement = conn.prepare(
            "SELECT c.channel, m.outside_id FROM chats c JOIN chat_messages m ON m.id =
               (SELECT id FROM chat_messages WHERE chat_id = c.id AND way = 'in' ORDER BY at DESC, id DESC LIMIT 1)
             WHERE c.app = ?1 AND c.account = ?2 AND c.direct = 1 AND c.last_at >= ?3 ORDER BY c.last_at DESC LIMIT 60",
        )?;
        let rows = statement.query_map(params![app, account, stamp(since)], |row| {
            Ok((row.get(0)?, row.get(1)?))
        })?;
        Ok(rows.collect::<Result<_, _>>()?)
    }

    pub(crate) fn known_rooms(&self, app: &str, account: &str) -> DbResult<Vec<Room>> {
        let conn = self.connection()?;
        let mut statement = conn.prepare(
            "SELECT channel, max(title) FROM chats WHERE app = ?1 AND account = ?2 AND direct = 0 AND title <> '' GROUP BY channel",
        )?;
        let rows = statement.query_map([app, account], |row| {
            Ok(Room {
                id: row.get(0)?,
                name: row.get(1)?,
            })
        })?;
        Ok(rows.collect::<Result<_, _>>()?)
    }

    /// Begin to read anew: the key now belongs to another bot.
    pub(crate) fn forget_line(&self, app: &str, account: &str) -> DbResult<()> {
        self.connection()?.execute(
            "DELETE FROM chat_lines WHERE app = ?1 AND account = ?2",
            [app, account],
        )?;
        Ok(())
    }

    pub(crate) fn line_state(&self, app: &str, account: &str) -> DbResult<Value> {
        let text: Option<String> = self
            .connection()?
            .query_row(
                "SELECT state FROM chat_lines WHERE app = ?1 AND account = ?2",
                [app, account],
                |row| row.get(0),
            )
            .optional()?;
        Ok(text
            .and_then(|text| serde_json::from_str(&text).ok())
            .unwrap_or_else(|| Value::Object(serde_json::Map::new())))
    }

    /// How far it read, or why it could not. A problem leaves the place where
    /// it was.
    pub(crate) fn note_line(
        &self,
        app: &str,
        account: &str,
        went: Result<&Value, &str>,
    ) -> DbResult<bool> {
        let conn = self.connection()?;
        let before: Option<String> = conn
            .query_row(
                "SELECT problem FROM chat_lines WHERE app = ?1 AND account = ?2",
                [app, account],
                |row| row.get(0),
            )
            .optional()?;
        let now = stamp(Utc::now());
        let problem = went.err().unwrap_or_default();
        match went {
            Ok(state) => conn.execute(
                "INSERT INTO chat_lines (app, account, state, looked_at) VALUES (?1, ?2, ?3, ?4)
                 ON CONFLICT (app, account) DO UPDATE SET state = ?3, problem = '', looked_at = ?4",
                params![app, account, state.to_string(), now],
            )?,
            Err(problem) => conn.execute(
                "INSERT INTO chat_lines (app, account, problem, looked_at) VALUES (?1, ?2, ?3, ?4)
                 ON CONFLICT (app, account) DO UPDATE SET problem = ?3, looked_at = ?4",
                params![app, account, problem, now],
            )?,
        };
        Ok(before.unwrap_or_default() != problem)
    }

    pub fn chat_lines(&self) -> DbResult<Vec<LineInfo>> {
        let conn = self.connection()?;
        let mut statement = conn.prepare(
            "SELECT app, account, problem, looked_at FROM chat_lines ORDER BY app, account",
        )?;
        let rows = statement.query_map([], |row| {
            Ok(LineInfo {
                app: row.get(0)?,
                account: row.get(1)?,
                problem: row.get(2)?,
                looked_at: row.get::<_, Option<String>>(3)?.map(|at| time(&at)),
            })
        })?;
        Ok(rows.collect::<Result<_, _>>()?)
    }

    pub(crate) fn file_is_here(&self, message: i64, files: &[ChatFile]) -> DbResult<()> {
        self.connection()?.execute(
            "UPDATE chat_messages SET files = ?2 WHERE id = ?1",
            params![message, serde_json::to_string(files)?],
        )?;
        Ok(())
    }
}

/// The newest `most` messages, in the order in which they were written.
fn messages_of(conn: &Connection, chat: &str, most: usize) -> DbResult<Vec<Message>> {
    let mut statement = conn.prepare(
        "SELECT id, way, sender, text, files, at, run_id FROM chat_messages
         WHERE chat_id = ?1 ORDER BY at DESC, id DESC LIMIT ?2",
    )?;
    let rows = statement.query_map(params![chat, most as i64], |row| {
        Ok(Message {
            id: row.get(0)?,
            way: Direction::of(&row.get::<_, String>(1)?),
            sender: row.get(2)?,
            text: row.get(3)?,
            files: files_of(&row.get::<_, String>(4)?),
            at: time(&row.get::<_, String>(5)?),
            run_id: row.get(6)?,
        })
    })?;
    let mut found: Vec<Message> = rows.collect::<Result<_, _>>()?;
    found.reverse();
    Ok(found)
}
