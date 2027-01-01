//! From a message to the answer: what starts a workflow, what a person sees
//! before it goes out, and that nobody gets the same answer twice.

use super::*;
use crate::actions::State as Done;
use crate::business::tests::stand_in::Trick;
use crate::db::RunStatus;
use crate::exact::{Edit, FieldEdit};
use crate::plain_steps_tests::{flow, step, Bench};
use crate::schedule::{ChatFrom, ChatRule, Watcher, WatcherKind};
use crate::sending_tests::{approve, asked, gate, go_on, lines};
use crate::watch_poll::tests::Bench as Watch;
use crate::workflow::Workflow;
use std::collections::HashMap;
use std::time::Duration as Wait;

// -- A watcher ---------------------------------------------------------------------------

fn rule(from: ChatFrom) -> ChatRule {
    ChatRule {
        app: "telegram".into(),
        account: "Shop".into(),
        from,
        ..ChatRule::default()
    }
}

fn watching(from: ChatFrom) -> Watch {
    Watch::new(WatcherKind::NewMessage, "chatText", |watcher| {
        watcher.chat = Some(rule(from));
        watcher.repo_dir = String::new();
    })
}

/// A check after the person stopped writing for a moment.
async fn settled(bench: &Watch) -> String {
    tokio::time::sleep(Wait::from_millis(350)).await;
    bench.check().await
}

fn comes(bench: &Watch, letter: &Letter) -> String {
    bench
        .db
        .keep_letter("telegram", "Shop", letter)
        .unwrap()
        .chat
}

#[tokio::test]
async fn messages_of_one_person_start_one_run_with_their_history() {
    let bench = watching(ChatFrom::Mentions);
    assert!(bench.check().await.contains("no new messages"));
    let chat = comes(&bench, &letter("1", "Hello"));
    comes(&bench, &letter("2", "Is my cake ready?"));
    let waits = bench.check().await;
    assert!(
        bench.started().is_empty(),
        "the person still writes: {waits}"
    );
    settled(&bench).await;
    let runs = bench.started();
    assert_eq!(runs.len(), 1);
    assert_eq!(runs[0]["chatText"], "Hello\nIs my cake ready?");
    assert_eq!(
        (runs[0]["chatId"].as_str(), runs[0]["chatApp"].as_str()),
        (chat.as_str(), "Telegram")
    );
    assert_eq!(runs[0]["chatFrom"], "Anna Peeters");
    assert_eq!(runs[0]["chatHistory"], "(this is the first message)");
    assert_eq!(runs[0]["chatFiles"], "[]");

    // While a run works on it, the next message waits. Somebody else does not.
    comes(&bench, &letter("3", "And a bread"));
    let mut other = letter("9", "Are you open?");
    (other.channel, other.person, other.name) = ("8".into(), "8".into(), "Bert".into());
    comes(&bench, &other);
    settled(&bench).await;
    assert_eq!(bench.values("chatFrom"), ["Anna Peeters", "Bert"]);
    bench.finish("run-1");
    settled(&bench).await;
    let runs = bench.started();
    assert_eq!(runs.len(), 3);
    assert_eq!(runs[2]["chatText"], "And a bread");
    assert!(runs[2]["chatHistory"].contains("Is my cake ready?"));
    settled(&bench).await;
    assert_eq!(bench.started().len(), 3, "each message counts once");
}

#[tokio::test]
async fn only_the_messages_that_a_watcher_asks_for_start_it() {
    let in_channel = |id: &str, text: &str, named: bool| {
        let mut one = super::in_channel(id, id, text);
        one.mentioned = named;
        one
    };
    for (from, expected) in [
        (ChatFrom::Direct, vec!["private"]),
        (ChatFrom::Mentions, vec!["private", "for the bot"]),
        (
            ChatFrom::All,
            vec!["private", "for everybody", "for the bot"],
        ),
    ] {
        let bench = watching(from);
        bench.check().await;
        comes(&bench, &letter("1", "private"));
        comes(&bench, &in_channel("2", "for everybody", false));
        comes(&bench, &in_channel("3", "for the bot", true));
        settled(&bench).await;
        // Two at the same time. The next one follows when one is done.
        bench.finish("run-1");
        settled(&bench).await;
        assert_eq!(bench.values("chatText"), expected);
        assert!(
            !bench.db.messages_wait("telegram", "Shop").unwrap(),
            "the others stay as they are"
        );
    }
    // One channel, and only with a word.
    let bench = Watch::new(WatcherKind::NewMessage, "chatText", |watcher| {
        watcher.chat = Some(ChatRule {
            channel: Some("C1".into()),
            channel_name: Some("#orders".into()),
            ..rule(ChatFrom::All)
        });
        watcher.words = Some("order, refund".into());
        watcher.repo_dir = String::new();
    });
    bench.check().await;
    comes(&bench, &letter("1", "order in private"));
    comes(&bench, &in_channel("2", "Good morning", false));
    comes(&bench, &in_channel("3", "Where is my ORDER?", false));
    settled(&bench).await;
    assert_eq!(bench.values("chatText"), ["Where is my ORDER?"]);
    // What follows in that conversation needs no word.
    bench.finish("run-1");
    let mut next = in_channel("3", "It is number 42", false);
    (next.id, next.answers) = ("4".into(), "3".into());
    comes(&bench, &next);
    settled(&bench).await;
    assert_eq!(bench.values("chatText")[1], "It is number 42");
}

#[tokio::test]
async fn two_watchers_on_one_connection_never_answer_the_same_message() {
    let bench = watching(ChatFrom::All);
    let mut second = bench.watcher();
    second.id = "refunds".into();
    second.words = Some("refund".into());
    bench.db.upsert_watcher(&second).unwrap();
    bench.check().await;
    comes(&bench, &letter("1", "I want a refund"));
    settled(&bench).await;
    settled(&bench).await;
    assert_eq!(bench.started().len(), 1);
    let state = bench
        .db
        .get_watcher("refunds")
        .unwrap()
        .unwrap()
        .last_result
        .unwrap();
    assert!(
        state.contains("run-1"),
        "the one that asks for more gets it: {state}"
    );
}

#[tokio::test]
async fn what_follows_is_for_the_automation_that_answered() {
    let bench = watching(ChatFrom::All);
    let mut second = bench.watcher();
    second.id = "refunds".into();
    second.words = Some("refund".into());
    bench.db.upsert_watcher(&second).unwrap();
    bench.check().await;
    let last = |id: &str| {
        let one = bench.db.get_watcher(id).unwrap().unwrap();
        one.last_result.unwrap_or_default()
    };
    let run = |number: usize| format!("run-{number}");
    let own = bench.watcher().id;
    for (number, text, whose) in [
        (1, "When are you open?", own.as_str()),
        (2, "Thanks", own.as_str()),
        (3, "I want a refund", "refunds"),
        (4, "Number 42", "refunds"),
    ] {
        comes(&bench, &letter(&number.to_string(), text));
        settled(&bench).await;
        assert_eq!(bench.started().len(), number, "{text}");
        assert!(
            last(whose).contains(&run(number)),
            "{text}: {}",
            last(whose)
        );
        bench.finish(&run(number));
    }
}

#[tokio::test]
async fn what_no_workflow_can_read_whole_is_for_a_person() {
    let bench = watching(ChatFrom::All);
    bench.check().await;
    for number in 0..6 {
        comes(&bench, &letter(&number.to_string(), &"a ".repeat(2_000)));
    }
    settled(&bench).await;
    assert!(bench.started().is_empty());
    let chat = bench.db.list_chats(5).unwrap().remove(0);
    assert!(chat.needs_you && chat.reason.contains("too long for a workflow"));
    assert!(!bench.db.messages_wait("telegram", "Shop").unwrap());

    // An order of yesterday with something new after it is for a person too.
    let key = crate::scheduler::watcher_setting_key(&bench.watcher(), "state");
    let since = json!({ "since": Utc::now() - Duration::days(5) });
    bench.db.set_setting(&key, &since.to_string()).unwrap();
    let mut old = letter("20", "Send 12 breads to my shop");
    (old.channel, old.at) = ("8".into(), Utc::now() - Duration::hours(30));
    comes(&bench, &old);
    let mut new = letter("21", "Hello?");
    new.channel = "8".into();
    comes(&bench, &new);
    settled(&bench).await;
    assert!(bench.started().is_empty());
    let list = bench.db.list_chats(5).unwrap();
    assert!(list.iter().all(|chat| chat.needs_you), "{list:?}");
}

#[tokio::test]
async fn one_customer_who_cannot_be_answered_holds_nobody_up() {
    let bench = watching(ChatFrom::All);
    bench.check().await;
    let mut first = letter("1", "Here it is");
    // A file, and no connection that could fetch it.
    first.files = vec![ChatFile {
        name: "Sam's receipt.pdf".into(),
        from: "F".into(),
        ..ChatFile::default()
    }];
    first.at = Utc::now() - Duration::seconds(5);
    comes(&bench, &first);
    let mut second = letter("2", "Are you open?");
    (second.channel, second.name) = ("8".into(), "Bert".into());
    comes(&bench, &second);
    settled(&bench).await;
    assert_eq!(bench.values("chatFrom"), ["Bert"]);
    assert!(bench.db.messages_wait("telegram", "Shop").unwrap());
}

#[tokio::test]
async fn a_clock_that_was_ahead_loses_no_message() {
    let bench = watching(ChatFrom::All);
    bench.check().await;
    let key = crate::scheduler::watcher_setting_key(&bench.watcher(), "state");
    let ahead = json!({ "since": Utc::now() + Duration::hours(1) });
    bench.db.set_setting(&key, &ahead.to_string()).unwrap();
    comes(&bench, &letter("1", "Hello"));
    let later = "UPDATE chat_messages SET kept_at = ?1";
    let later =
        (bench.db.connection().unwrap()).execute(later, [stamp(Utc::now() + Duration::hours(1))]);
    assert_eq!(later.unwrap(), 1);
    settled(&bench).await;
    assert_eq!(bench.values("chatText"), ["Hello"]);
}

#[tokio::test]
async fn what_came_before_or_too_long_ago_gets_no_answer() {
    let bench = watching(ChatFrom::All);
    let at = |id: &str, hours: i64| {
        let mut one = letter(id, "Hello");
        (one.channel, one.at) = (id.into(), Utc::now() - Duration::hours(hours));
        one
    };
    comes(&bench, &at("1", 2));
    settled(&bench).await;
    assert!(
        bench.started().is_empty(),
        "it came before the automation was turned on"
    );

    // Turned off for a while: what came meanwhile is the past too.
    bench.save(|watcher| watcher.enabled = false);
    comes(&bench, &at("2", 1));
    bench.save(|watcher| watcher.enabled = true);
    settled(&bench).await;
    assert!(bench.started().is_empty());

    // The computer was off for two days.
    let key = crate::scheduler::watcher_setting_key(&bench.watcher(), "state");
    let since = json!({ "since": Utc::now() - Duration::days(5) });
    bench.db.set_setting(&key, &since.to_string()).unwrap();
    comes(&bench, &at("3", 48));
    comes(&bench, &at("4", 20));
    settled(&bench).await;
    assert_eq!(
        bench.started().len(),
        1,
        "a message of this day is answered"
    );
    let inbox = bench.db.list_notifications(10, false).unwrap();
    let note = inbox
        .iter()
        .find(|one| one.title == "A message waits for you");
    assert!(note.unwrap().body.contains("more than a day old"));
    let waiting = bench.db.list_chats(10).unwrap();
    let waiting: Vec<_> = waiting.iter().filter(|one| one.needs_you).collect();
    assert_eq!(waiting.len(), 1, "only the one that is too old");
    assert!(waiting[0].reason.contains("more than a day old"));
}

#[tokio::test]
async fn a_start_that_was_cut_off_is_neither_lost_nor_done_twice() {
    let bench = watching(ChatFrom::All);
    bench.check().await;
    comes(&bench, &letter("1", "Hello"));
    bench.refuse(true);
    settled(&bench).await;
    assert!(bench.started().is_empty());
    bench.refuse(false);
    settled(&bench).await;
    assert_eq!(bench.started().len(), 1);

    // The app ended after the run began, before it was written down.
    let forget = |to: &str| {
        let sql = "UPDATE chat_messages SET taken = ?1, run_id = NULL";
        bench.db.connection().unwrap().execute(sql, [to]).unwrap();
    };
    bench.finish("run-1");
    bench.db.note_event("run-1", "event-1");
    forget("start:event-1");
    settled(&bench).await;
    assert_eq!(bench.started().len(), 1);
    // It ended before the run began.
    forget("start:event-2");
    settled(&bench).await;
    assert_eq!(bench.started().len(), 2);
}

#[tokio::test]
async fn two_programs_that_write_to_each_other_are_stopped() {
    let bench = watching(ChatFrom::All);
    bench.check().await;
    let chat = comes(&bench, &letter("1", "Hello"));
    for number in 0..MOST_AN_HOUR {
        let id = format!("out{number}");
        bench
            .db
            .keep_answer(&chat, Direction::Out, (&id, "", "Hi"), &[], Some("r"))
            .unwrap();
    }
    settled(&bench).await;
    assert!(bench.started().is_empty());
    let list = bench.db.list_chats(5).unwrap();
    assert_eq!(list[0].state, State::Person);
    assert!(list[0].reason.contains("writing to each other"));
    let inbox = bench.db.list_notifications(5, false).unwrap();
    assert!(inbox
        .iter()
        .any(|one| one.title == "Anna Peeters on Telegram waits for you"));
}

#[tokio::test]
async fn a_problem_of_the_connection_shows_at_the_watcher() {
    let bench = watching(ChatFrom::All);
    bench.check().await;
    bench
        .db
        .note_line("telegram", "Shop", Err("The bot was deleted."))
        .unwrap();
    assert!(bench.check().await.contains("The bot was deleted."));
    bench
        .db
        .note_line("telegram", "Shop", Ok(&json!({})))
        .unwrap();
    assert!(bench.check().await.contains("no new messages"));
}

// -- The connection itself ---------------------------------------------------------------

/// A Telegram with one customer, that keeps what the bot wrote.
fn telegram(updates: &[(i64, &str)]) -> (Stand, Arc<std::sync::Mutex<Vec<Value>>>) {
    let updates: Vec<Value> = (updates.iter())
        .map(|(id, text)| json!({ "update_id": id, "message": {
            "message_id": id, "date": Utc::now().timestamp(), "text": text,
            "from": { "id": 7, "first_name": "Anna" }, "chat": { "id": 7, "type": "private" },
            "document": if *id == 2 { json!({ "file_id": "F", "file_name": "../../Sam's $order.txt" }) } else { Value::Null },
        }}))
        .collect();
    let wrote = Arc::new(std::sync::Mutex::new(Vec::new()));
    let kept = Arc::clone(&wrote);
    let stand = Stand::start(move |asked| {
        let ok = |result: Value| says(200, json!({ "ok": true, "result": result }));
        match asked.path.rsplit('/').next().unwrap() {
            "getMe" => ok(json!({ "id": 9, "username": "shop_bot" })),
            "getWebhookInfo" => ok(json!({ "url": "" })),
            "getUpdates" => {
                let from = asked.json()["offset"].as_i64().unwrap_or(0);
                let left = updates
                    .iter()
                    .filter(|one| one["update_id"].as_i64() >= Some(from));
                ok(json!(left.collect::<Vec<_>>()))
            }
            "getFile" => ok(json!({ "file_path": "order.txt" })),
            "order.txt" => crate::business::tests::stand_in::file(b"12 breads"),
            "sendMessage" => {
                let mut wrote = kept.lock().unwrap();
                wrote.push(asked.json());
                ok(json!({ "message_id": 900 + wrote.len() }))
            }
            _ => says(404, json!({ "ok": false })),
        }
    });
    (stand, wrote)
}

#[tokio::test]
async fn the_collector_brings_messages_and_rings_the_bell() {
    let bench = watching(ChatFrom::All);
    bench.check().await;
    let (stand, _) = telegram(&[(1, "Hello"), (2, "My order")]);
    open(&bench.db, "telegram", &stand, &[], TELEGRAM_KEY);
    let rang = Arc::new(tokio::sync::Notify::new());
    let bell = Arc::clone(&rang);
    let task = tokio::spawn(collect::keep_collecting(
        Arc::clone(&bench.db),
        Arc::new(move || bell.notify_one()),
    ));
    tokio::time::timeout(Wait::from_secs(20), rang.notified())
        .await
        .unwrap();
    bench.check().await;
    let runs = bench.started();
    assert_eq!(runs.len(), 1);
    assert_eq!(runs[0]["chatText"], "Hello\nMy order");
    let files: Vec<String> = serde_json::from_str(&runs[0]["chatFiles"]).unwrap();
    assert_eq!(std::fs::read(&files[0]).unwrap(), b"12 breads");
    assert!(
        files[0].contains(&format!("/Conversations/{}/Sam", runs[0]["chatId"])),
        "only its name, without what a command would read: {files:?}"
    );
    let info = bench.db.chat_lines().unwrap();
    assert!(info[0].problem.is_empty() && info[0].looked_at.is_some());
    task.abort();
}

// -- The answer --------------------------------------------------------------------------

fn act(id: &str, action: &str, mut fields: Value) -> Value {
    if fields["conversation"].is_null() && action != "list-conversations" {
        fields["conversation"] = "{{input.chatId}}".into();
    }
    step(
        id,
        "http",
        json!({ "appAction": { "app": "conversations", "action": action, "fields": fields } }),
    )
}

const NOTICE: &str = "You are writing with our AI assistant.";

fn answer(text: &str) -> Value {
    act("reply", "answer", json!({ "text": text, "notice": NOTICE }))
}

struct Shop {
    bench: Bench,
    stand: Stand,
    wrote: Arc<std::sync::Mutex<Vec<Value>>>,
    chat: String,
}

fn shop() -> Shop {
    let bench = Bench::new();
    let (stand, wrote) = telegram(&[]);
    open(&bench.db, "telegram", &stand, &[], TELEGRAM_KEY);
    let chat = bench
        .db
        .keep_letter("telegram", "Shop", &letter("1", "Is my cake ready?"))
        .unwrap()
        .chat;
    Shop {
        bench,
        stand,
        wrote,
        chat,
    }
}

#[test]
fn a_notice_for_others_says_nothing_about_the_customer() {
    let (title, body) = crate::notify::leaving(
        "chat",
        "New message from Anna on Telegram",
        "My card is lost",
    );
    assert_eq!(title, "A conversation waits for you");
    assert_eq!(body, "Look under Conversations in Orchevia.");
    let other = crate::notify::leaving("runFailed", "It failed", "Why");
    assert_eq!(other, ("It failed".into(), "Why".into()));
}

/// The workflow asks for the conversation, as every one with these steps does.
fn with_chat(wf: &Workflow) -> Workflow {
    let mut wf = wf.clone();
    if !wf.inputs.iter().any(|one| one.name == "chatId") {
        wf.inputs
            .push(serde_json::from_value(json!({ "name": "chatId" })).unwrap());
    }
    wf
}

impl Shop {
    async fn run_in(&self, wf: &Workflow, run: &str, chat: &str) -> RunStatus {
        let wf = &with_chat(wf);
        self.bench.db.upsert_workflow(wf).unwrap();
        let inputs = HashMap::from([("chatId".to_string(), chat.to_string())]);
        let engine = self.bench.engine();
        engine
            .start_run_with_options(
                wf,
                run,
                &inputs,
                &serde_json::from_value(json!({})).unwrap(),
            )
            .unwrap();
        engine.execute(wf.clone(), run.into()).await;
        self.bench.db.get_run(run).unwrap().unwrap().status
    }

    async fn run(&self, wf: &Workflow, run: &str) -> RunStatus {
        self.run_in(wf, run, &self.chat).await
    }

    fn texts(&self) -> Vec<String> {
        let wrote = self.wrote.lock().unwrap();
        wrote
            .iter()
            .map(|one| one["text"].as_str().unwrap().to_string())
            .collect()
    }

    fn problem(&self, run: &str, node: &str) -> String {
        self.bench.row(run, node).error.unwrap_or_default()
    }
}

#[tokio::test]
async fn a_person_sees_who_gets_which_answer_before_it_goes_out() {
    let shop = shop();
    let wf = flow("ask", vec![gate(), answer("Yes, until 18:00.")]);
    shop.run(&wf, "one").await;
    let (_, exact) = asked(&shop.bench, "one");
    assert_eq!(exact.blocked, None);
    let planned = &exact.actions[0];
    assert_eq!(planned.does, "Answer Anna Peeters on Telegram");
    assert_eq!(planned.target, "Telegram, Anna Peeters");
    assert_eq!(planned.account, "the connection “Shop”");
    let shown: Vec<(&str, &str)> = (planned.fields.iter())
        .map(|field| (field.name.as_str(), field.value.as_str()))
        .collect();
    let whole = format!("{NOTICE}\n\nYes, until 18:00.");
    assert_eq!(
        shown,
        [("Message", whole.as_str())],
        "no numbers that say nothing"
    );
    assert!(shop.texts().is_empty());

    let edit = Edit {
        node_id: "reply".into(),
        fields: Some(vec![FieldEdit {
            name: "Message".into(),
            value: "Yes, Anna, until 18:00.".into(),
            at: None,
        }]),
        ..Edit::default()
    };
    approve(&shop.bench, &with_chat(&wf), "one", vec![edit]).await;
    assert_eq!(
        shop.texts(),
        ["Yes, Anna, until 18:00."],
        "{}",
        shop.problem("one", "reply")
    );
    assert_eq!(shop.wrote.lock().unwrap()[0]["chat_id"], "7");
    let opened = shop.bench.db.open_chat(&shop.chat, 10).unwrap().unwrap();
    let last = opened.messages.last().unwrap();
    assert_eq!(
        (last.way, last.run_id.as_deref()),
        (Direction::Out, Some("one"))
    );
    let line = lines(&shop.bench).remove(0);
    assert_eq!(
        (line.state, line.external_id.as_str()),
        (Done::Confirmed, "901")
    );
    assert_eq!(
        (line.target.as_str(), line.account.as_str()),
        ("Telegram, Anna Peeters", "the connection “Shop”")
    );
}

#[tokio::test]
async fn only_the_first_automatic_answer_says_that_it_is_an_ai() {
    let shop = shop();
    let wf = flow("auto", vec![answer("Yes.")]);
    assert_eq!(
        shop.run(&wf, "one").await,
        RunStatus::Succeeded,
        "{}",
        shop.problem("one", "reply")
    );
    shop.run(&wf, "two").await;
    assert_eq!(shop.texts(), [format!("{NOTICE}\n\nYes."), "Yes.".into()]);
}

#[tokio::test]
async fn a_word_without_the_notice_does_not_count_as_telling() {
    let shop = shop();
    let closed = act("closed", "answer", json!({ "text": "We are closed now." }));
    shop.run(&flow("closed", vec![closed]), "one").await;
    shop.run(&flow("auto", vec![answer("Yes.")]), "two").await;
    assert_eq!(shop.texts()[1], format!("{NOTICE}\n\nYes."));
    // Approved with the words, so they are told now.
    let other = Shop {
        chat: {
            let mut one = letter("2", "Hi");
            one.channel = "8".into();
            let db = &shop.bench.db;
            db.keep_letter("telegram", "Shop", &one).unwrap().chat
        },
        ..shop
    };
    let wf = flow("ask", vec![gate(), answer("Yes.")]);
    other.run(&wf, "three").await;
    approve(&other.bench, &with_chat(&wf), "three", vec![]).await;
    other.run(&flow("auto", vec![answer("No.")]), "four").await;
    let texts = other.texts();
    assert_eq!(texts[2..], [format!("{NOTICE}\n\nYes."), "No.".into()]);
}

#[tokio::test]
async fn a_lost_receipt_is_for_the_person_and_nothing_goes_out_twice() {
    let shop = shop();
    let mut reply = answer("Yes.");
    reply["config"]["retry"] = json!({ "maxAttempts": 3, "delayMs": 0 });
    let wf = flow("lost", vec![reply]);
    shop.stand.trick("sendMessage", Trick::DoAndHangUp);
    assert_eq!(shop.run(&wf, "one").await, RunStatus::Failed);
    assert_eq!(shop.texts().len(), 1);
    assert_eq!(lines(&shop.bench)[0].state, Done::Uncertain);
    go_on(&shop.bench, "one", "two").await;
    assert_eq!(shop.texts().len(), 1, "somebody has to look first");
}

#[tokio::test]
async fn a_workflow_is_silent_when_a_person_answers() {
    let shop = shop();
    shop.bench
        .db
        .set_chat_state(&shop.chat, State::Person, "")
        .unwrap();
    let wf = flow("auto", vec![answer("Yes.")]);
    assert_eq!(shop.run(&wf, "one").await, RunStatus::Failed);
    assert!(shop
        .problem("one", "reply")
        .contains("You answer Anna Peeters yourself now"));
    assert!(shop.texts().is_empty());

    shop.bench
        .db
        .set_chat_state(&shop.chat, State::Open, "")
        .unwrap();
    let wf = flow(
        "hand",
        vec![
            act("over", "hand-over", json!({ "reason": "Wants a refund" })),
            answer("A colleague answers you soon."),
        ],
    );
    assert_eq!(
        shop.run(&wf, "two").await,
        RunStatus::Succeeded,
        "{}",
        shop.problem("two", "reply")
    );
    let list = shop.bench.db.list_chats(5).unwrap();
    assert_eq!(
        (list[0].state, list[0].reason.as_str()),
        (State::Person, "Wants a refund")
    );
    assert_eq!(shop.texts().len(), 1);
    let note = shop
        .bench
        .db
        .list_notifications(5, false)
        .unwrap()
        .remove(0);
    assert_eq!(
        (note.title.as_str(), note.body.as_str()),
        ("Telegram, Anna Peeters waits for you", "Wants a refund")
    );
    // The next run has no such permission.
    assert_eq!(
        shop.run(&flow("auto", vec![answer("Yes.")]), "three").await,
        RunStatus::Failed
    );
}

#[tokio::test]
async fn no_other_way_of_sending_gets_around_a_person() {
    let shop = shop();
    let send = json!({ "app": "telegram", "action": "send-message", "account": "Shop",
        "fields": { "to": "Anna Peeters", "text": "Ready!" } });
    let wf = flow(
        "new",
        vec![step("new", "http", json!({ "appAction": send }))],
    );
    let db = &shop.bench.db;
    db.set_chat_state(&shop.chat, State::Person, "").unwrap();
    assert_eq!(shop.run(&wf, "one").await, RunStatus::Failed);
    assert!(shop
        .problem("one", "new")
        .contains("You answer Anna Peeters yourself now"));
    db.set_chat_state(&shop.chat, State::Open, "").unwrap();
    for number in 0..MOST_AN_HOUR {
        let id = format!("out{number}");
        db.keep_answer(&shop.chat, Direction::Out, (&id, "", "Hi"), &[], Some("r"))
            .unwrap();
    }
    assert_eq!(shop.run(&wf, "two").await, RunStatus::Failed);
    assert!(shop
        .problem("two", "new")
        .contains("automatic answers within an hour"));
    assert!(shop.texts().is_empty());
}

#[tokio::test]
async fn a_person_who_answers_learns_that_a_workflow_was_quicker() {
    let shop = shop();
    let db = &shop.bench.db;
    let alone = act::alone(&shop.chat);
    let automatic = alone.lock().await;
    let by_hand = super::super::answer(db, &shop.chat, "I will call you.", None);
    let meanwhile = async {
        // It takes the conversation over, and waits for the answer that is on
        // its way.
        while db.list_chats(5).unwrap()[0].state == State::Open {
            tokio::time::sleep(Wait::from_millis(5)).await;
        }
        db.keep_answer(
            &shop.chat,
            Direction::Out,
            ("9", "", "Yes."),
            &[],
            Some("r"),
        )
        .unwrap();
        drop(automatic);
    };
    let (said, ()) = tokio::join!(by_hand, meanwhile);
    assert!(said
        .unwrap_err()
        .contains("A workflow answered in this moment"));
    assert!(shop.texts().is_empty());
}

#[tokio::test]
async fn two_files_with_the_same_words_are_two_messages() {
    let shop = shop();
    let stand = Stand::start(|asked| match asked.path.rsplit('/').next().unwrap() {
        "messages" => says(
            200,
            json!({ "id": "700", "channel_id": "123456789012345678" }),
        ),
        "@me" => says(200, json!({ "id": "9", "username": "shop" })),
        _ => says(404, json!({})),
    });
    open(&shop.bench.db, "discord", &stand, &[], "key");
    let send = |id: &str| {
        step(
            id,
            "http",
            json!({ "appAction": { "app": "discord", "action": "send-message", "account": "Shop",
                "fields": { "to": "123456789012345678", "text": "Here it is" } } }),
        )
    };
    let wf = flow("both", vec![send("one"), send("two")]);
    assert_eq!(
        shop.run(&wf, "one").await,
        RunStatus::Succeeded,
        "{}",
        shop.problem("one", "one")
    );
    let asked = stand.asked();
    let marks: Vec<Value> = (asked.iter())
        .filter(|one| one.method == "POST")
        .map(|one| one.json()["nonce"].clone())
        .collect();
    assert_eq!(marks.len(), 2);
    assert_ne!(marks[0], marks[1]);
}

#[tokio::test]
async fn another_bot_never_gets_the_conversations_of_the_first() {
    let db = db();
    let other_key = TELEGRAM_KEY.replace("123456789", "987654321");
    let other = other_key.clone();
    let stand = Stand::start(move |asked| {
        let id = if asked.path.contains(&other) { 10 } else { 9 };
        let ok = |result: Value| says(200, json!({ "ok": true, "result": result }));
        match asked.path.rsplit('/').next().unwrap() {
            "getMe" => ok(json!({ "id": id, "username": format!("bot{id}") })),
            _ => ok(json!({ "url": "" })),
        }
    });
    open(&db, "telegram", &stand, &[], TELEGRAM_KEY);
    let save = |key: &str| {
        crate::business::save(
            &db,
            crate::business::NewConnection {
                app: "telegram".into(),
                name: "Shop".into(),
                settings: std::collections::BTreeMap::new(),
                key: Some(key.into()),
                second: None,
            },
        )
    };
    save(TELEGRAM_KEY).await.unwrap();
    // Nobody wrote yet, so nothing can be mixed.
    db.note_line("telegram", "Shop", Ok(&json!({ "offset": 5 })))
        .unwrap();
    save(&other_key).await.unwrap();
    assert_eq!(db.line_state("telegram", "Shop").unwrap(), json!({}));
    save(TELEGRAM_KEY).await.unwrap();
    keep(&db, &letter("1", "Hello"));
    let problem = save(&other_key).await.unwrap_err();
    assert!(problem.contains("“Shop” belongs to @bot9"), "{problem}");
    save(TELEGRAM_KEY).await.unwrap();
}

#[tokio::test]
async fn an_answer_by_hand_is_noted_before_it_goes_out() {
    let shop = shop();
    let db = &shop.bench.db;
    let say = || super::super::answer(db, &shop.chat, "I will call you.", None);
    // Nobody knows whether it arrived, and no workflow answers meanwhile.
    shop.stand.trick("sendMessage", Trick::DoAndHangUp);
    assert!(say().await.unwrap_err().contains("It is not known"));
    let opened = db.open_chat(&shop.chat, 9).unwrap().unwrap();
    let last = opened.messages.last().unwrap();
    assert_eq!(last.way, Direction::Note);
    assert_eq!(
        last.text,
        "It is not known whether this answer arrived: “I will call you.”"
    );
    assert!(opened.chat.needs_you && opened.chat.state == State::Person);
    assert!(!db.messages_wait("telegram", "Shop").unwrap());
    // The app ended in the middle of another one.
    db.begin_sending("m", &shop.chat, "Until tomorrow").unwrap();
    act::after_a_stop(db);
    act::after_a_stop(db);
    let opened = db.open_chat(&shop.chat, 9).unwrap().unwrap();
    let unsure = texts(&opened)
        .iter()
        .filter(|(_, text)| text.contains("Until tomorrow"))
        .count();
    assert_eq!(unsure, 1);
    say().await.unwrap();
    assert!(db.cut_off_sendings().unwrap().is_empty());
    assert!(!db.list_chats(5).unwrap()[0].needs_you);
}

#[tokio::test]
async fn an_answer_by_hand_takes_the_conversation_over() {
    let shop = shop();
    super::super::answer(&shop.bench.db, &shop.chat, "I will call you.", None)
        .await
        .unwrap();
    assert_eq!(shop.texts(), ["I will call you."]);
    let list = shop.bench.db.list_chats(5).unwrap();
    assert_eq!((list[0].state, list[0].unread), (State::Person, 0));
    let empty = super::super::answer(&shop.bench.db, &shop.chat, "  ", None).await;
    assert_eq!(empty.unwrap_err(), "Write an answer first.");
}

#[tokio::test]
async fn whatsapp_gets_no_free_text_after_a_day() {
    let shop = shop();
    let db = &shop.bench.db;
    crate::business::connect(
        db,
        "whatsapp",
        "Shop",
        &shop.stand.url(),
        &[("number", "555")],
        None,
        "good",
    );
    let mut old = letter("1", "Hello");
    old.at = Utc::now() - Duration::hours(25);
    let chat = db.keep_letter("whatsapp", "Shop", &old).unwrap().chat;
    let status = shop
        .run_in(&flow("auto", vec![answer("Yes.")]), "one", &chat)
        .await;
    assert_eq!(status, RunStatus::Failed);
    assert!(shop.problem("one", "reply").contains("within 24 hours"));
    assert!(db
        .open_chat(&chat, 5)
        .unwrap()
        .unwrap()
        .closed
        .contains("within 24 hours"));
    let new = step(
        "new",
        "http",
        json!({ "appAction": { "app": "whatsapp", "action": "send-message", "account": "Shop",
        "fields": { "to": "+32 470 12 34 56", "text": "Hello" } } }),
    );
    shop.run(&flow("new", vec![new]), "two").await;
    assert!(shop
        .problem("two", "new")
        .contains("approved as a template"));
}

#[tokio::test]
async fn a_message_goes_to_somebody_by_name_and_to_nobody_by_chance() {
    let shop = shop();
    let to = |who: &str| {
        let action = json!({ "app": "telegram", "action": "send-message", "account": "Shop", "fields": { "to": who, "text": "Ready!" } });
        flow(
            "new",
            vec![step("new", "http", json!({ "appAction": action }))],
        )
    };
    assert_eq!(
        shop.run(&to("anna peeters"), "one").await,
        RunStatus::Succeeded,
        "{}",
        shop.problem("one", "new")
    );
    assert_eq!(shop.wrote.lock().unwrap()[0]["chat_id"], "7");
    shop.run(&to("Bert"), "two").await;
    assert!(shop
        .problem("two", "new")
        .contains("no “Bert” that Orchevia knows"));
    let mut other = letter("5", "Hi");
    other.channel = "12".into();
    shop.bench
        .db
        .keep_letter("telegram", "Shop", &other)
        .unwrap();
    shop.run(&to("Anna Peeters"), "three").await;
    assert!(shop
        .problem("three", "new")
        .contains("several chats called “Anna Peeters”"));
    // Somebody calls themselves like the number of another one.
    let mut trick = letter("6", "Hi");
    (trick.channel, trick.name) = ("13".into(), "-100123".into());
    shop.bench
        .db
        .keep_letter("telegram", "Shop", &trick)
        .unwrap();
    shop.run(&to("-100123"), "four").await;
    assert_eq!(shop.wrote.lock().unwrap()[1]["chat_id"], "-100123");
    assert_eq!(shop.texts().len(), 2);
    // Somebody answers what the workflow wrote into the group.
    let list = shop.bench.db.list_chats(10).unwrap();
    assert!(
        list.iter().all(|one| one.title != "-100123"),
        "nobody answered yet"
    );
}

#[tokio::test]
async fn each_conversation_has_its_own_folder_and_they_share_the_table() {
    let shop = shop();
    let db = &shop.bench.db;
    let mut other = letter("1", "Two breads");
    (other.channel, other.name) = ("8".into(), "Bert".into());
    let second = db.keep_letter("telegram", "Shop", &other).unwrap().chat;
    let record = |who: &str| {
        json!({ "file": { "action": "record", "path": "Requests.csv", "text": format!("[{{\"name\": \"{who}\"}}]"),
        "records": { "fields": [{ "name": "Name", "type": "text", "key": true }] } } })
    };
    let wf = |who: &str| {
        flow(
            "table",
            vec![
                step(
                    "own",
                    "file",
                    json!({ "file": { "action": "save", "path": "note.txt", "text": who } }),
                ),
                step("all", "file", record(who)),
            ],
        )
    };
    assert_eq!(
        shop.run(&wf("Anna"), "one").await,
        RunStatus::Succeeded,
        "{}",
        shop.problem("one", "all")
    );
    assert_eq!(
        shop.run_in(&wf("Bert"), "two", &second).await,
        RunStatus::Succeeded,
        "{}",
        shop.problem("two", "all")
    );
    let root = crate::workspace::root(db).unwrap();
    let folder = crate::workspace::workflow_folder(&root, "Morning news", "table");
    let read = |path: std::path::PathBuf| std::fs::read_to_string(path).unwrap();
    assert_eq!(
        read(chat_folder(&folder, &shop.chat).join("note.txt")).trim(),
        "Anna"
    );
    assert_eq!(
        read(chat_folder(&folder, &second).join("note.txt")).trim(),
        "Bert"
    );
    let table = read(folder.join("Requests.csv"));
    assert!(table.contains("Anna") && table.contains("Bert"), "{table}");
}

#[tokio::test]
async fn an_example_and_a_rehearsal_send_nothing() {
    let shop = shop();
    let wf = flow("auto", vec![answer("Yes.")]);
    assert_eq!(
        shop.run_in(&wf, "one", act::EXAMPLE).await,
        RunStatus::Succeeded
    );
    let rows = shop.bench.db.list_node_results("one").unwrap();
    let reply = rows.iter().find(|row| row.node_id == "reply").unwrap();
    assert!(reply.stderr.contains("the conversation of an example"));
    assert!(shop.texts().is_empty());
}

#[tokio::test]
async fn a_step_reads_a_conversation_and_the_list_of_them() {
    let shop = shop();
    let wf = flow(
        "read",
        vec![
            act("talk", "read-conversation", json!({})),
            act("all", "list-conversations", json!({ "state": "all" })),
        ],
    );
    assert_eq!(
        shop.run(&wf, "one").await,
        RunStatus::Succeeded,
        "{}",
        shop.problem("one", "all")
    );
    let talk: Value = serde_json::from_str(&shop.bench.row("one", "talk").stdout).unwrap();
    assert_eq!(
        (&talk[0]["name"], &talk[0]["message"]),
        (&json!("Anna Peeters"), &json!("Is my cake ready?"))
    );
    let all: Value = serde_json::from_str(&shop.bench.row("one", "all").stdout).unwrap();
    assert_eq!(
        (&all[0]["kind"], &all[0]["conversation"]),
        (&json!("Telegram"), &json!(shop.chat))
    );
}

#[test]
fn a_watcher_for_messages_says_what_is_missing() {
    let mut watcher: Watcher = serde_json::from_value(json!({
        "id": "w", "name": "Messages", "workflowId": "wf", "kind": "newMessage", "enabled": true, "repoDir": "",
    }))
    .unwrap();
    watcher.prepare_save(None);
    let problems = watcher.validate().join(" ");
    assert!(
        problems.contains("Choose where the messages come from."),
        "{problems}"
    );
    watcher.chat = Some(rule(ChatFrom::Mentions));
    watcher.prepare_save(None);
    assert_eq!(watcher.validate(), Vec::<String>::new());
    let text = serde_json::to_value(&watcher).unwrap();
    assert_eq!(
        text["chat"],
        json!({ "app": "telegram", "account": "Shop", "from": "mentions" })
    );
}
