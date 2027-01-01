//! Conversations, against services that these tests play themselves. Nothing
//! here reaches a real one.

mod flow;
mod services;

use super::services::Looking;
use super::*;
use crate::business::tests::stand_in::{says, Stand};
use serde_json::json;
use std::sync::Arc;

pub(super) const TELEGRAM_KEY: &str = "123456789:AAEhBOweik6ad9r_QXMENQjcrGbqCr4K-bc";

pub(super) fn db() -> Arc<SqliteDb> {
    Arc::new(SqliteDb::open_in_memory().unwrap())
}

/// Connect an app to its stand-in and open the connection.
pub(super) fn open(
    db: &SqliteDb,
    app: &str,
    stand: &Stand,
    settings: &[(&str, &str)],
    secret: &str,
) -> line::Line {
    crate::business::connect(db, app, "Shop", &stand.url(), settings, None, secret);
    crate::business::line(db, crate::business::app(app).unwrap(), "Shop").unwrap()
}

/// One look at a service, with what it brought.
pub(super) async fn collect(
    db: &SqliteDb,
    line: &line::Line,
    state: &mut Value,
) -> Result<super::services::Collected, Trouble> {
    let first = state.as_object().is_none_or(serde_json::Map::is_empty);
    super::services::collect(line, Looking { db, state, first }).await
}

pub(super) fn letter(id: &str, text: &str) -> Letter {
    Letter {
        id: id.into(),
        channel: "7".into(),
        person: "7".into(),
        name: "Anna Peeters".into(),
        text: text.into(),
        ..Letter::default()
    }
}

fn in_channel(id: &str, person: &str, text: &str) -> Letter {
    Letter {
        channel: "C1".into(),
        title: "#orders".into(),
        direct: false,
        person: person.into(),
        name: person.into(),
        ..letter(id, text)
    }
}

fn keep(db: &SqliteDb, letter: &Letter) -> Kept {
    db.keep_letter("telegram", "Shop", letter).unwrap()
}

fn texts(opened: &Opened) -> Vec<(Direction, &str)> {
    let all = opened.messages.iter();
    all.map(|one| (one.way, one.text.as_str())).collect()
}

// -- What is kept ------------------------------------------------------------------------

#[test]
fn a_private_chat_is_one_conversation_and_keeps_each_message_once() {
    let db = db();
    let first = keep(&db, &letter("1", "Hello"));
    assert!(first.new && first.waits && !first.tell);
    let again = keep(&db, &letter("1", "Hello"));
    assert!(!again.new && !again.waits);
    assert_eq!(again.chat, first.chat);
    // A change before anything began with it counts.
    keep(&db, &letter("1", "Hello, is my cake ready?"));
    assert_eq!(keep(&db, &letter("2", "It is for today")).chat, first.chat);

    let waiting = db.waiting_chats("telegram", "Shop").unwrap();
    assert_eq!(waiting.len(), 1);
    let all: Vec<&str> = (waiting[0].messages.iter())
        .map(|one| one.text.as_str())
        .collect();
    assert_eq!(all, ["Hello, is my cake ready?", "It is for today"]);

    let ids: Vec<i64> = waiting[0].messages.iter().map(|one| one.id).collect();
    assert_eq!(db.take_messages(&ids, "", "start:x").unwrap(), 2);
    // Nobody takes the same ones a second time.
    assert_eq!(db.take_messages(&ids, "", "start:y").unwrap(), 0);
    keep(&db, &letter("1", "Changed too late"));
    let opened = db.open_chat(&first.chat, 50).unwrap().unwrap();
    assert_eq!(opened.messages[0].text, "Hello, is my cake ready?");
    assert!(is_chat_id(&first.chat) && !is_chat_id("../c") && !is_chat_id("c12"));
}

#[test]
fn a_channel_has_a_conversation_for_each_question() {
    let db = db();
    let anna = keep(&db, &in_channel("1", "Anna", "Where is my order?"));
    let bert = keep(&db, &in_channel("2", "Bert", "Are you open?"));
    assert_ne!(anna.chat, bert.chat);
    // An answer to it, and everything in its thread, belongs to it.
    let mut more = in_channel("3", "Anna", "Number 42");
    more.answers = "1".into();
    assert_eq!(keep(&db, &more).chat, anna.chat);
    let mut thread = in_channel("4", "Bert", "I know where it is");
    thread.root = "1".into();
    let other = keep(&db, &thread);
    assert_eq!(other.chat, anna.chat);
    assert!(
        other.new && !other.waits,
        "somebody else talks to the customer"
    );
    thread.id = "5".into();
    thread.mentioned = true;
    assert!(keep(&db, &thread).waits, "unless they ask the bot");
    let place = db.chat_place(&anna.chat).unwrap().unwrap();
    assert_eq!((place.channel.as_str(), place.root.as_str()), ("C1", "1"));
    assert_eq!(place.name, "Anna");
}

#[test]
fn bots_and_our_own_messages_start_nothing() {
    let db = db();
    let mut ours = letter("1", "Good morning");
    ours.from = From::Us;
    assert_eq!(
        keep(&db, &ours),
        Kept::default(),
        "the business wrote first"
    );
    let chat = keep(&db, &letter("2", "Hello")).chat;
    let mut bot = letter("3", "I am a bot");
    bot.from = From::OtherBot;
    assert!(!keep(&db, &bot).waits);
    ours.id = "4".into();
    let kept = keep(&db, &ours);
    assert!(kept.new && !kept.waits);
    // The service shows our answer before the run wrote it down.
    db.keep_answer(
        &chat,
        Direction::Out,
        ("4", "", "Good morning"),
        &[],
        Some("r1"),
    )
    .unwrap();
    let opened = db.open_chat(&chat, 50).unwrap().unwrap();
    assert_eq!(opened.messages.len(), 3);
    let ours = opened.messages.iter().find(|one| one.way == Direction::Out);
    assert_eq!(ours.unwrap().run_id.as_deref(), Some("r1"));
}

#[test]
fn a_person_who_answers_keeps_the_conversation_for_a_day() {
    let db = db();
    let chat = keep(&db, &letter("1", "I want my money back")).chat;
    assert!(db
        .set_chat_state(&chat, State::Person, "Wants a refund")
        .unwrap());
    assert!(
        !db.messages_wait("telegram", "Shop").unwrap(),
        "what waited is for the person"
    );
    db.chat_seen(&chat).unwrap();
    let second = keep(&db, &letter("2", "Hello?"));
    assert!(!second.waits && second.tell);
    assert!(
        !keep(&db, &letter("3", "Are you there?")).tell,
        "one notice until somebody looks"
    );
    let list = db.list_chats(10).unwrap();
    assert_eq!((list[0].unread, list[0].state), (2, State::Person));
    assert_eq!(list[0].reason, "Wants a refund");

    // Nobody answered, so a day changes nothing.
    let later = |id: &str, hours: i64| {
        let mut one = letter(id, "New question");
        one.at = Utc::now() + Duration::hours(hours);
        one
    };
    let back_by = |hours: i64| {
        let at = stamp(Utc::now() - Duration::hours(hours));
        db.connection()
            .unwrap()
            .execute("UPDATE chat_messages SET at = ?1", [at])
            .unwrap();
    };
    back_by(30);
    assert!(!keep(&db, &later("4", 0)).waits);
    db.keep_answer(&chat, Direction::Out, ("5", "", "Here it is"), &[], None)
        .unwrap();
    assert!(!keep(&db, &later("6", 0)).waits);
    back_by(30);
    // The last word was the one of the customer.
    assert!(!keep(&db, &later("7", 0)).waits);
    db.keep_answer(&chat, Direction::Out, ("8", "", "Done"), &[], None)
        .unwrap();
    back_by(25);
    assert!(keep(&db, &later("9", 0)).waits);
    assert_eq!(db.list_chats(10).unwrap()[0].state, State::Open);
}

#[test]
fn who_needs_a_person_stands_first_until_an_answer_by_hand() {
    let db = db();
    // A time to come is never kept, so the first message is the earlier one.
    let mut first = letter("1", "I want my money back");
    first.at = Utc::now() - Duration::minutes(10);
    let anna = keep(&db, &first).chat;
    let mut other = letter("2", "Are you open?");
    other.channel = "ben".into();
    let ben = keep(&db, &other).chat;
    let needs = || {
        let list = db.list_chats(10).unwrap();
        list.into_iter()
            .map(|one| (one.id, one.needs_you))
            .collect::<Vec<_>>()
    };
    assert_eq!(needs(), [(ben.clone(), false), (anna.clone(), false)]);
    db.set_chat_state(&anna, State::Person, "Wants a refund")
        .unwrap();
    assert_eq!(needs(), [(anna.clone(), true), (ben.clone(), false)]);
    // To look at it is no answer, and a word of a workflow is none either.
    db.chat_seen(&anna).unwrap();
    db.keep_answer(
        &anna,
        Direction::Out,
        ("3", "", "A colleague answers you."),
        &[],
        Some("run-1"),
    )
    .unwrap();
    assert!(needs()[0].1);
    db.keep_answer(&anna, Direction::Out, ("4", "", "Here it is."), &[], None)
        .unwrap();
    assert!(needs().iter().all(|(_, needs)| !needs));
    keep(&db, &letter("5", "Thank you, one more question"));
    assert!(needs().contains(&(anna, true)));
}

#[test]
fn the_history_says_who_wrote_what_and_ends_before_the_question() {
    let db = db();
    let chat = keep(&db, &letter("1", "Are you open on Sunday?")).chat;
    db.keep_answer(
        &chat,
        Direction::Out,
        ("2", "", "Yes, until 13:00."),
        &[],
        Some("r"),
    )
    .unwrap();
    db.keep_answer(&chat, Direction::Note, ("", "", "Only for me"), &[], None)
        .unwrap();
    keep(&db, &letter("3", "And on Monday?"));
    let last = db.open_chat(&chat, 1).unwrap().unwrap();
    assert!(last.more);
    let history = db.chat_history(&chat, Some(last.messages[0].id)).unwrap();
    assert!(
        history.contains("Anna Peeters: Are you open on Sunday?"),
        "{history}"
    );
    assert!(history.contains("Yes, until 13:00."));
    assert!(!history.contains("Only for me") && !history.contains("Monday"));
    let opened = db.open_chat(&chat, 50).unwrap().unwrap();
    assert_eq!(texts(&opened)[2], (Direction::Note, "Only for me"));
}

#[test]
fn old_conversations_and_those_of_a_removed_connection_go() {
    let db = db();
    let chat = keep(&db, &letter("1", "Hello")).chat;
    assert_eq!(
        db.delete_old_chats(Utc::now() + Duration::days(10))
            .unwrap(),
        0
    );
    assert_eq!(
        db.delete_old_chats(Utc::now() + Duration::days(181))
            .unwrap(),
        1
    );
    assert_eq!(db.open_chat(&chat, 5).unwrap(), None);
    keep(&db, &letter("1", "Hello"));
    db.note_line("telegram", "Shop", Ok(&json!({ "offset": 5 })))
        .unwrap();
    db.delete_chats_of("telegram", "Shop").unwrap();
    assert!(db.list_chats(10).unwrap().is_empty());
    assert_eq!(db.line_state("telegram", "Shop").unwrap(), json!({}));
}

#[test]
fn texts_are_cut_where_a_service_ends_them() {
    use super::services::pieces;
    let long = format!("{}\n\n{}", "a ".repeat(60).trim(), "b ".repeat(60).trim());
    let found = pieces(&long, 150);
    assert_eq!(found.len(), 2);
    assert!(found[0].ends_with('a') && found[1].starts_with('b'));
    let letters = "é".repeat(4_001);
    let found = pieces(&letters, 4_000);
    assert_eq!(
        found.iter().map(|one| one.chars().count()).sum::<usize>(),
        4_001
    );
}
