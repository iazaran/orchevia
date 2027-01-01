//! Conversations, against services that these tests play themselves. Nothing
//! here reaches a real one.

mod flow;
mod services;

use super::services::Looking;
use super::*;
use crate::business::tests::stand_in::{says, Stand};
use serde_json::json;
use std::sync::Arc;

// Made up, and not in the form of a real one: GitHub reports those.
pub(super) const TELEGRAM_KEY: &str = "123456789:AAE-not-a-real-key-only-for-tests";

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
fn a_person_who_answers_keeps_the_conversation_until_they_give_it_back() {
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

    // It is theirs until they give it back, also long after their last word.
    db.keep_answer(&chat, Direction::Out, ("4", "", "Here it is"), &[], None)
        .unwrap();
    let old = stamp(Utc::now() - Duration::hours(70));
    db.connection()
        .unwrap()
        .execute("UPDATE chat_messages SET at = ?1", [old])
        .unwrap();
    assert!(!keep(&db, &letter("5", "New question")).waits);
    assert_eq!(db.list_chats(10).unwrap()[0].state, State::Person);
    db.set_chat_state(&chat, State::Open, "").unwrap();
    assert!(keep(&db, &letter("6", "One more")).waits);
}

#[test]
fn a_message_that_changes_or_goes_before_anything_began_counts_as_it_is_now() {
    let db = db();
    let file = |from: &str| ChatFile {
        name: "order.pdf".into(),
        from: from.into(),
        ..ChatFile::default()
    };
    let mut first = letter("1", "Order");
    first.files = vec![file("A")];
    let chat = keep(&db, &first).chat;
    let waiting = || db.waiting_chats("telegram", "Shop").unwrap();
    let before = waiting()[0].messages[0].clone();
    db.file_is_here(
        before.id,
        &[ChatFile {
            path: "/x/order.pdf".into(),
            ..file("A")
        }],
    )
    .unwrap();
    // The same one a second time keeps what was fetched.
    keep(&db, &first);
    assert_eq!(waiting()[0].messages[0].files[0].path, "/x/order.pdf");
    std::thread::sleep(std::time::Duration::from_millis(5));
    first.files = vec![file("B")];
    first.mentioned = true;
    keep(&db, &first);
    let now = waiting()[0].messages[0].clone();
    assert_eq!(
        (now.files[0].from.as_str(), now.files[0].path.as_str()),
        ("B", "")
    );
    assert!(now.mentioned && now.kept_at > before.kept_at);

    // A change can come by itself. Something that is not here stays away.
    first.text = "Order of today".into();
    assert!(db.change_letter("telegram", "Shop", &first).unwrap());
    assert!(!db.change_letter("telegram", "Shop", &first).unwrap());
    assert_eq!(waiting()[0].messages[0].text, "Order of today");
    let unknown = letter("77", "From last year");
    assert!(!db.change_letter("telegram", "Shop", &unknown).unwrap());
    assert_eq!(waiting()[0].messages.len(), 1);
    // A person who answers sees it as it is now, and nothing starts.
    let mut other = letter("50", "My number is 12");
    other.channel = "8".into();
    let theirs = keep(&db, &other).chat;
    db.set_chat_state(&theirs, State::Person, "").unwrap();
    other.text = "My number is 21".into();
    assert!(!db.change_letter("telegram", "Shop", &other).unwrap());
    let opened = db.open_chat(&theirs, 5).unwrap().unwrap();
    assert_eq!(texts(&opened), [(Direction::In, "My number is 21")]);

    // Taken back before anything began, and after it.
    keep(&db, &letter("2", "Never mind"));
    assert!(db.drop_letter("telegram", "Shop", "7", "2").unwrap());
    assert_eq!(waiting()[0].messages.len(), 1);
    db.take_messages(&[now.id], "", "start:x").unwrap();
    assert!(!db.drop_letter("telegram", "Shop", "7", "1").unwrap());
    assert_eq!(db.open_chat(&chat, 5).unwrap().unwrap().messages.len(), 1);
}

#[test]
fn a_deleted_conversation_does_not_begin_again_with_an_old_message() {
    let db = db();
    let first = keep(&db, &letter("1", "Hello")).chat;
    assert!(db.delete_chat(&first).unwrap());
    assert_eq!(keep(&db, &letter("1", "Hello")), Kept::default());
    assert!(db.list_chats(5).unwrap().is_empty());
    let kept: String = (db.connection().unwrap())
        .query_row("SELECT group_concat(mark) FROM chat_gone", [], |row| {
            row.get(0)
        })
        .unwrap();
    assert!(!kept.contains("Shop") && !kept.contains("Hello"), "{kept}");
    // Something new does, also in a channel where the same number means another.
    assert!(keep(&db, &letter("2", "Hello again")).waits);
    let mut other = letter("1", "Good morning");
    other.channel = "8".into();
    assert!(keep(&db, &other).waits);
    db.delete_old_chats(Utc::now() + Duration::days(31))
        .unwrap();
    assert!(keep(&db, &letter("1", "Hello")).waits);
}

#[test]
fn an_answer_in_several_messages_is_one_and_each_can_fail() {
    let db = db();
    let chat = keep(&db, &letter("1", "Tell me everything")).chat;
    let ours = |id: &str| Letter {
        from: From::Us,
        ..letter(id, "a part")
    };
    // The service brought the first part before the answer was noted.
    keep(&db, &ours("2"));
    db.keep_answer(&chat, Direction::Out, ("4", "", "All"), &[], Some("r"))
        .unwrap();
    db.keep_parts(&chat, "4", &["2".into(), "3".into(), "4".into()])
        .unwrap();
    keep(&db, &ours("3"));
    let opened = db.open_chat(&chat, 9).unwrap().unwrap();
    assert_eq!(
        texts(&opened),
        [
            (Direction::In, "Tell me everything"),
            (Direction::Out, "All")
        ]
    );
    for id in ["2", "3", "4"] {
        let found = db.chat_of_answer("telegram", "Shop", id).unwrap();
        assert_eq!(found, Some((chat.clone(), "4".into())));
    }
    assert_eq!(db.chat_of_answer("telegram", "Shop", "5").unwrap(), None);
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
fn everybody_can_be_found_and_listed_however_many_wrote() {
    let db = db();
    let write = |channel: usize, minutes: i64, text: &str| {
        let mut one = letter(&format!("{channel}-{minutes}"), text);
        one.channel = channel.to_string();
        one.name = format!("Guest {channel:03}");
        one.at = Utc::now() - Duration::minutes(minutes);
        keep(&db, &one).chat
    };
    let first = write(0, 9_000, "Ist die ÜBERGABE schon fertig?");
    for channel in 1..=620 {
        write(channel, 8_000 - channel as i64, "Hello");
    }
    write(0, 8_999, "Danke");
    assert_eq!(db.list_chats(200).unwrap().len(), 200);
    assert_eq!(db.list_chats(700).unwrap().len(), 621);
    // By a name, by a word of an older message, and by the service.
    let ids = |words: &str, most| {
        let found = db.find_chats(words, most).unwrap();
        found.into_iter().map(|one| one.id).collect::<Vec<_>>()
    };
    for words in [" guest 000 ", "übergabe"] {
        assert_eq!(ids(words, 200), std::slice::from_ref(&first), "{words}");
    }
    assert_eq!(ids("TELEGRAM", 10).len(), 10);
    assert_eq!(ids("", 700).len(), 621);
    assert!(ids("100%", 200).is_empty());
}

#[test]
fn a_long_conversation_says_that_there_is_more() {
    let db = db();
    let chat = keep(&db, &letter("0", "Hello")).chat;
    for number in 1..=1_100 {
        db.keep_answer(
            &chat,
            Direction::Out,
            (&number.to_string(), "", "Yes"),
            &[],
            None,
        )
        .unwrap();
    }
    let read = |most| {
        let opened = db.open_chat(&chat, most).unwrap().unwrap();
        (opened.messages.len(), opened.more)
    };
    assert_eq!(read(1_000), (1_000, true));
    assert_eq!(read(1_100), (1_100, true));
    assert_eq!(read(1_101), (1_101, false));
}

#[test]
fn only_what_the_page_showed_counts_as_seen() {
    let db = db();
    let chat = keep(&db, &letter("1", "Hello")).chat;
    let shown = db.open_chat(&chat, 50).unwrap().unwrap();
    // It arrives after the page was read, and before the page says so.
    keep(&db, &letter("2", "One more thing"));
    db.chat_seen_to(&chat, shown.messages[0].id).unwrap();
    let now = || db.list_chats(10).unwrap().remove(0);
    assert_eq!(now().unread, 1);
    assert!(now().newest > shown.chat.newest);
    db.chat_seen_to(&chat, now().newest).unwrap();
    assert_eq!(now().unread, 0);
    // A late word about an older one changes nothing, and nobody can see ahead.
    db.chat_seen_to(&chat, shown.messages[0].id).unwrap();
    assert_eq!(now().unread, 0);
    db.chat_seen_to(&chat, i64::MAX).unwrap();
    keep(&db, &letter("3", "And another"));
    assert_eq!(now().unread, 1);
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
    // A customer of many years keeps the conversation, not every message.
    let mut new = letter("2", "Hello again");
    let days = |days: i64| stamp(Utc::now() + Duration::days(days));
    new.at = Utc::now();
    keep(&db, &new);
    let later = "UPDATE chat_messages SET at = ?1 WHERE outside_id = '2'";
    db.connection()
        .unwrap()
        .execute(later, [days(100)])
        .unwrap();
    let last = "UPDATE chats SET last_at = ?1";
    db.connection().unwrap().execute(last, [days(100)]).unwrap();
    assert_eq!(
        db.delete_old_chats(Utc::now() + Duration::days(181))
            .unwrap(),
        0
    );
    let opened = db.open_chat(&chat, 5).unwrap().unwrap();
    assert_eq!(texts(&opened), [(Direction::In, "Hello again")]);
    assert_eq!(
        db.delete_old_chats(Utc::now() + Duration::days(281))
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
