//! Each service as its documentation says it behaves (read on 1 January 2027).

use super::*;
use crate::business::tests::stand_in::{file, Asked, Says, Trick};
use crate::chats::line::Line;
use crate::chats::services::{self, Attached, Collected, Later, Service, Target};
use crate::web_request::Arrived;
use std::sync::Mutex;

type Seen = Arc<Mutex<Value>>;

fn seen(value: Value) -> Seen {
    Arc::new(Mutex::new(value))
}

fn posts(stand: &Stand, part: &str) -> Vec<Asked> {
    let all = stand.asked().into_iter();
    all.filter(|one| one.method == "POST" && one.path.contains(part))
        .collect()
}

fn to(channel: &str) -> Target {
    Target {
        channel: channel.into(),
        direct: true,
        ..Target::default()
    }
}

fn list() -> Attached {
    Attached {
        name: "price list.pdf".into(),
        bytes: b"%PDF-1.4 prices".to_vec(),
    }
}

async fn sent(line: &Line, to: &Target, text: &str) -> Result<String, Trouble> {
    let ids = services::send(line, to, text, None, "mark").await?;
    Ok(ids.last().cloned().unwrap_or_default())
}

// -- Telegram ----------------------------------------------------------------------------

/// A bot with these updates. It forgets what was confirmed.
fn telegram(updates: &Seen) -> Stand {
    let updates = Arc::clone(updates);
    Stand::start(move |asked| {
        let ok = |result: Value| says(200, json!({ "ok": true, "result": result }));
        let Some(method) = asked.path.strip_prefix(&format!("/bot{TELEGRAM_KEY}/")) else {
            if asked.path.starts_with("/file/bot") {
                return file(b"a picture");
            }
            return says(
                401,
                json!({ "ok": false, "error_code": 401, "description": "Unauthorized" }),
            );
        };
        match method {
            "getMe" => ok(json!({ "id": 9, "is_bot": true, "username": "orchevia_shop_bot" })),
            "getWebhookInfo" => ok(json!({ "url": "" })),
            "getUpdates" => {
                let mut all = updates.lock().unwrap();
                let from = asked.json()["offset"].as_i64().unwrap_or(0);
                let left = all.as_array_mut().unwrap();
                left.retain(|one| one["update_id"].as_i64() >= Some(from));
                ok(json!(left.clone()))
            }
            "getFile" => ok(json!({ "file_path": format!("photos/{}.jpg", asked.q("file_id")) })),
            _ => ok(json!({ "message_id": 500 })),
        }
    })
}

fn update(id: i64, message: Value) -> Value {
    let mut whole = json!({
        "message_id": id * 10, "date": Utc::now().timestamp(),
        "from": { "id": 7, "is_bot": false, "first_name": "Anna", "last_name": "Peeters" },
        "chat": { "id": 7, "type": "private" },
    });
    for (name, value) in message.as_object().unwrap() {
        whole[name] = value.clone();
    }
    json!({ "update_id": id, "message": whole })
}

#[tokio::test]
async fn telegram_brings_private_messages_pictures_and_what_names_the_bot_in_a_group() {
    let group = json!({ "id": -100, "type": "supergroup", "title": "Regulars" });
    let updates = seen(json!([
        update(1, json!({ "text": "Is my cake ready?" })),
        update(
            2,
            json!({ "caption": "This one", "photo": [
            { "file_id": "small", "file_size": 10 }, { "file_id": "big", "file_size": 90 }] })
        ),
        update(
            3,
            json!({ "chat": group, "text": "@Orchevia_Shop_Bot are you open?" })
        ),
        update(
            4,
            json!({ "chat": group, "text": "See you tomorrow", "is_topic_message": true, "message_thread_id": 3 })
        ),
        update(
            5,
            json!({ "chat": { "id": -5, "type": "channel" }, "text": "News" })
        ),
        update(6, json!({ "new_chat_members": [] })),
        update(
            7,
            json!({ "from": { "id": 8, "is_bot": true, "first_name": "Other" }, "text": "Beep" })
        ),
    ]));
    let (db, stand) = (db(), telegram(&updates));
    let line = open(&db, "telegram", &stand, &[], TELEGRAM_KEY);
    assert_eq!(
        super::super::who(&line).await.unwrap().name,
        "@orchevia_shop_bot"
    );
    let mut state = json!({});
    let found = collect(&db, &line, &mut state).await.unwrap().letters;
    let short: Vec<_> = (found.iter())
        .map(|one| (one.text.as_str(), one.direct, one.mentioned, one.from))
        .collect();
    assert_eq!(
        short,
        [
            ("Is my cake ready?", true, false, From::Person),
            ("This one", true, false, From::Person),
            ("are you open?", false, true, From::Person),
            ("See you tomorrow", false, false, From::Person),
            ("Beep", true, false, From::OtherBot),
        ]
    );
    assert_eq!(found[0].name, "Anna Peeters");
    assert_eq!(found[1].files[0].from, "big");
    assert_eq!(found[3].meta["topic"], 3);
    assert_eq!(state["offset"], 8);
    assert!(collect(&db, &line, &mut state)
        .await
        .unwrap()
        .letters
        .is_empty());
    let bytes = services::fetch(&line, &found[1].files[0]).await.unwrap();
    assert_eq!(bytes, b"a picture");
}

#[tokio::test]
async fn telegram_brings_a_changed_message_with_its_files_and_who_it_names() {
    let group = json!({ "id": -100, "type": "supergroup", "title": "Regulars" });
    let mut changed = update(
        2,
        json!({ "message_id": 10, "chat": group, "caption": "@orchevia_shop_bot the right one",
                "document": { "file_id": "new", "file_name": "order.pdf" } }),
    );
    let message = changed["message"].take();
    changed = json!({ "update_id": 2, "edited_message": message });
    let updates = seen(json!([
        update(1, json!({ "chat": group, "text": "My order" })),
        changed,
    ]));
    let (db, stand) = (db(), telegram(&updates));
    let line = open(&db, "telegram", &stand, &[], TELEGRAM_KEY);
    let found = collect(&db, &line, &mut json!({})).await.unwrap();
    assert_eq!(found.letters.len(), 1);
    let [Later::Changed(new)] = found.later.as_slice() else {
        panic!("{:?}", found.later);
    };
    assert_eq!(
        (&new.id, &new.channel),
        (&found.letters[0].id, &found.letters[0].channel)
    );
    assert_eq!((new.text.as_str(), new.mentioned), ("the right one", true));
    assert_eq!(new.files[0].from, "new");
}

#[tokio::test]
async fn telegram_can_go_on_with_lower_numbers_after_a_quiet_week() {
    let updates = seen(json!([update(900, json!({ "text": "Before" }))]));
    let (db, stand) = (db(), telegram(&updates));
    let line = open(&db, "telegram", &stand, &[], TELEGRAM_KEY);
    let mut state = json!({});
    let brings = async |state: &mut Value| {
        let found = collect(&db, &line, state).await.unwrap().letters;
        found.into_iter().map(|one| one.text).collect::<Vec<_>>()
    };
    assert_eq!(brings(&mut state).await, ["Before"]);
    assert_eq!(state["offset"], 901);
    // The empty answer says that Telegram forgot it, so the place counts no more.
    assert!(brings(&mut state).await.is_empty());
    *updates.lock().unwrap() = json!([update(5, json!({ "text": "After a quiet week" }))]);
    assert_eq!(brings(&mut state).await, ["After a quiet week"]);

    // The computer went off before it heard the empty answer.
    *updates.lock().unwrap() = json!([update(3, json!({ "text": "Much later" }))]);
    state["noted"] = (Utc::now() - Duration::days(8)).timestamp().into();
    assert_eq!(brings(&mut state).await, ["Much later"]);
}

#[tokio::test]
async fn telegram_answers_under_the_question_and_waits_when_it_has_to() {
    let (db, stand) = (db(), telegram(&seen(json!([]))));
    let line = open(&db, "telegram", &stand, &[], TELEGRAM_KEY);
    let busy = json!({ "ok": false, "error_code": 429, "description": "Too Many Requests: retry after 1", "parameters": { "retry_after": 1 } });
    stand.trick("sendMessage", Trick::Answer(says(429, busy)));
    let group = Target {
        channel: "-100".into(),
        answers: "30".into(),
        meta: json!({ "topic": 3 }),
        ..Target::default()
    };
    assert_eq!(
        sent(
            &line,
            &group,
            "# Yes\n**Until 18:00**, see [our page](https://shop.example)"
        )
        .await
        .unwrap(),
        "500"
    );
    let asked = posts(&stand, "sendMessage");
    assert_eq!(asked.len(), 2, "once more after the pause");
    let body = asked[1].json();
    assert_eq!(
        body["text"],
        "Yes\nUntil 18:00, see our page: https://shop.example"
    );
    assert_eq!(body["reply_parameters"]["message_id"], 30);
    assert_eq!(body["message_thread_id"], 3);

    // A text and a file are two messages.
    services::send(&line, &to("7"), "Here it is", Some(&list()), "m")
        .await
        .unwrap();
    let form = posts(&stand, "sendDocument").remove(0);
    let form = String::from_utf8_lossy(&form.body).into_owned();
    assert!(form.contains("filename=\"price list.pdf\"") && form.contains("%PDF-1.4 prices"));
    assert!(!posts(&stand, "sendMessage")[2].json()["reply_parameters"].is_object());
}

#[tokio::test]
async fn telegram_says_in_plain_words_what_is_wrong_and_never_shows_the_key() {
    let (db, stand) = (db(), telegram(&seen(json!([]))));
    let line = open(&db, "telegram", &stand, &[], TELEGRAM_KEY);
    let no = |status: u16, why: &str| {
        Trick::Answer(says(
            status,
            json!({ "ok": false, "error_code": status, "description": why }),
        ))
    };
    stand.trick(
        "sendMessage",
        no(403, "Forbidden: bot was blocked by the user"),
    );
    let trouble = sent(&line, &to("7"), "Hi").await.unwrap_err();
    assert!(
        trouble.message.contains("blocked the bot"),
        "{}",
        trouble.message
    );
    stand.trick(
        "getUpdates",
        no(409, "Conflict: terminated by other getUpdates request"),
    );
    let trouble = collect(&db, &line, &mut json!({})).await.err().unwrap();
    assert!(trouble
        .message
        .contains("Another program reads the messages"));

    // The answer is lost. Telegram shows no bot what it wrote, so a person looks.
    stand.trick("sendMessage", Trick::DoAndHangUp);
    let trouble = sent(&line, &to("7"), "Hi").await.unwrap_err();
    assert_eq!(trouble.arrived, Arrived::Maybe);
    assert!(
        !trouble.message.contains("AAEhBOweik6"),
        "{}",
        trouble.message
    );
    assert_eq!(
        posts(&stand, "sendMessage").len(),
        2,
        "never twice by itself"
    );

    let hook = json!({ "ok": true, "result": { "url": "https://other.example/hook" } });
    stand.trick("getWebhookInfo", Trick::Answer(says(200, hook)));
    let trouble = super::super::who(&line).await.unwrap_err();
    assert!(trouble.message.contains("other.example"));
    let line = open(&db, "telegram", &stand, &[], "not a key");
    assert!(super::super::who(&line)
        .await
        .unwrap_err()
        .message
        .contains("@BotFather"));
}

// -- Slack -------------------------------------------------------------------------------

/// A workspace with one private chat and one channel. `world`: the messages of
/// each place by its number.
fn slack(world: &Seen) -> Stand {
    let world = Arc::clone(world);
    Stand::start(move |asked| {
        let yes = |mut value: Value| {
            value["ok"] = true.into();
            says(200, value)
        };
        let no = |error: &str| says(200, json!({ "ok": false, "error": error }));
        if asked.path == "/upload" {
            return says(200, json!({}));
        }
        if asked.h("authorization") != "Bearer xoxb-good" {
            return no("invalid_auth");
        }
        let after = |list: &Value| -> Vec<Value> {
            let oldest: f64 = asked.q("oldest").parse().unwrap_or(0.0);
            let all = list.as_array().cloned().unwrap_or_default().into_iter();
            all.filter(|one| one["ts"].as_str().unwrap().parse::<f64>().unwrap() > oldest)
                .collect()
        };
        let mut world = world.lock().unwrap();
        match asked.path.as_str() {
            "/auth.test" => {
                yes(json!({ "team": "Bakery", "team_id": "T1", "user_id": "UBOT", "bot_id": "B1" }))
            }
            "/users.conversations" => yes(json!({ "channels": [
                { "id": "D1", "is_im": true, "user": "U1" }, { "id": "C1", "name": "orders" }] })),
            "/conversations.history" => {
                // The newest first, two at a time.
                let mut all = after(&world[asked.q("channel")]);
                all.sort_by(|a, b| b["ts"].as_str().cmp(&a["ts"].as_str()));
                let from = match asked.q("cursor") {
                    "" => 0,
                    cursor => match all.iter().position(|one| one["ts"] == cursor) {
                        Some(at) if world["forgot"].is_null() => at,
                        _ => {
                            world["forgot"] = Value::Null;
                            return no("invalid_cursor");
                        }
                    },
                };
                let next = all.get(from + 2).map(|one| one["ts"].clone());
                let page: Vec<Value> = all.into_iter().skip(from).take(2).collect();
                yes(json!({ "messages": page, "response_metadata": { "next_cursor": next } }))
            }
            "/conversations.replies" => yes(json!({ "messages": after(&world[asked.q("ts")]) })),
            "/users.info" => {
                yes(json!({ "user": { "name": "anna", "profile": { "display_name": "Anna" } } }))
            }
            "/files.getUploadURLExternal" => {
                yes(json!({ "file_id": "F1", "upload_url": world["upload"] }))
            }
            "/chat.postMessage" => {
                let body = asked.json();
                let ts = format!("{}.000900", Utc::now().timestamp());
                let message = json!({ "ts": ts, "text": body["text"], "bot_id": "B1", "user": "UBOT", "thread_ts": body["thread_ts"] });
                let place = body["thread_ts"]
                    .as_str()
                    .or(body["channel"].as_str())
                    .unwrap()
                    .to_string();
                if world[&place].is_null() {
                    world[&place] = json!([]);
                }
                world[&place].as_array_mut().unwrap().push(message);
                yes(json!({ "ts": ts }))
            }
            "/files.completeUploadExternal" => yes(json!({})),
            _ => no("unknown_method"),
        }
    })
}

fn slack_says(at: i64, part: &str, person: &str, text: &str) -> Value {
    json!({ "type": "message", "ts": format!("{at}.{part}"), "user": person, "text": text })
}

#[tokio::test]
async fn slack_reads_new_messages_and_the_threads_that_it_follows() {
    let now = Utc::now().timestamp();
    let world = seen(json!({
        "D1": [slack_says(now - 900, "000100", "U1", "Long ago"), slack_says(now, "000200", "U1", "Hi &amp; hello")],
        "C1": [slack_says(now, "000300", "U1", "<@UBOT> where is <https://shop.example/42|order 42>?"),
               { "ts": format!("{now}.000400"), "subtype": "channel_join", "user": "U2", "text": "joined" }],
    }));
    let (db, stand) = (db(), slack(&world));
    let line = open(&db, "slack", &stand, &[], "xoxb-good");
    let who = super::super::who(&line).await.unwrap();
    assert_eq!((who.id.as_str(), who.name.as_str()), ("T1/B1", "Bakery"));
    let mut state = json!({});
    let mut found = collect(&db, &line, &mut state).await.unwrap().letters;
    found.sort_by(|a, b| a.id.cmp(&b.id));
    assert_eq!(
        found.len(),
        2,
        "what is older than the connection stays where it is"
    );
    assert_eq!(
        (found[0].text.as_str(), found[0].direct),
        ("Hi & hello", true)
    );
    assert_eq!(
        found[1].text,
        "where is order 42 (https://shop.example/42)?"
    );
    assert_eq!(
        (found[1].title.as_str(), found[1].mentioned),
        ("#orders", true)
    );
    assert_eq!(found[1].name, "Anna");
    for letter in &found {
        db.keep_letter("slack", "Shop", letter).unwrap();
    }
    assert!(collect(&db, &line, &mut state)
        .await
        .unwrap()
        .letters
        .is_empty());

    // An answer goes into the thread, and what comes there is read too.
    let root = format!("{now}.000300");
    let target = Target {
        channel: "C1".into(),
        root: root.clone(),
        ..Target::default()
    };
    sent(&line, &target, "It is <ready>").await.unwrap();
    let body = posts(&stand, "chat.postMessage")[0].json();
    assert_eq!(body["thread_ts"], root);
    assert_eq!(body["text"], "It is &lt;ready&gt;", "a text calls nobody");
    world.lock().unwrap()[&root]
        .as_array_mut()
        .unwrap()
        .push(json!({ "ts": format!("{}.000950", now + 1), "user": "U1", "text": "Thanks", "thread_ts": root }));
    let found = collect(&db, &line, &mut state).await.unwrap().letters;
    let last = found.last().unwrap();
    assert_eq!(
        (last.text.as_str(), last.root.as_str()),
        ("Thanks", root.as_str())
    );
}

#[tokio::test]
async fn slack_reads_a_long_backlog_to_its_end() {
    let now = Utc::now().timestamp();
    let message = |at: i64| slack_says(now, &format!("{at:06}"), "U1", &format!("Number {at}"));
    let world = seen(json!({ "D1": [], "C1": [] }));
    let (db, stand) = (db(), slack(&world));
    let line = open(&db, "slack", &stand, &[], "xoxb-good");
    let mut state = json!({});
    assert!(!collect(&db, &line, &mut state).await.unwrap().more);
    world.lock().unwrap()["C1"] = (1..=11).map(message).collect();

    let first = collect(&db, &line, &mut state).await.unwrap();
    let ids = |found: &Collected| {
        let all = found.letters.iter();
        all.map(|one| one.text.clone()).collect::<Vec<_>>()
    };
    assert_eq!(
        ids(&first),
        ["Number 8", "Number 9", "Number 10", "Number 11"]
    );
    assert!(first.more, "the older ones are still there");
    let done = state["rooms"]["C1"]["at"].clone();
    assert!(!done.as_str().unwrap().ends_with(".000011"));
    // A new one comes meanwhile, and Slack forgets where the last look ended.
    {
        let mut world = world.lock().unwrap();
        world["C1"].as_array_mut().unwrap().push(message(12));
        world["forgot"] = true.into();
    }
    let mut all = ids(&first);
    for _ in 0..10 {
        let found = collect(&db, &line, &mut state).await.unwrap();
        all.extend(ids(&found));
        if !found.more {
            break;
        }
        assert_eq!(state["rooms"]["C1"]["at"], done);
    }
    all.sort();
    all.dedup();
    assert_eq!(all.len(), 12, "{all:?}");
    assert_eq!(state["rooms"]["C1"]["at"], format!("{now}.000012"));
    assert!(state["rooms"]["C1"]["rest"].is_null());
    assert!(collect(&db, &line, &mut state)
        .await
        .unwrap()
        .letters
        .is_empty());
}

#[tokio::test]
async fn slack_takes_no_message_of_others_for_the_lost_answer() {
    let now = Utc::now().timestamp();
    let by = |bot: &str, part: &str, at: i64| json!({ "ts": format!("{at}.{part}"), "bot_id": bot, "text": "Thank you" });
    let world = seen(json!({ "D1": [by("B2", "000100", now + 1)] }));
    let (db, stand) = (db(), slack(&world));
    let line = open(&db, "slack", &stand, &[], "xoxb-good");
    stand.trick("chat.postMessage", Trick::HangUp);
    let trouble = sent(&line, &to("D1"), "Thank you").await.unwrap_err();
    assert_eq!(trouble.arrived, Arrived::Maybe, "another bot wrote this");

    // Our own answer from a moment ago is no receipt either.
    sent(&line, &to("D1"), "Thank you").await.unwrap();
    stand.trick("chat.postMessage", Trick::HangUp);
    let trouble = sent(&line, &to("D1"), "Thank you").await.unwrap_err();
    assert_eq!(trouble.arrived, Arrived::Maybe);

    // Two that fit, and nobody knows which one it was.
    let two = json!([by("B1", "000200", now + 1), by("B1", "000300", now + 1)]);
    world.lock().unwrap()["D1"] = two;
    stand.trick("chat.postMessage", Trick::HangUp);
    let trouble = sent(&line, &to("D1"), "Thank you").await.unwrap_err();
    assert_eq!(trouble.arrived, Arrived::Maybe);

    // The top of a thread is there however old it is.
    let root = format!("{}.000400", now - 900);
    world.lock().unwrap()[&root] = json!([by("B1", "000400", now - 900)]);
    let thread = Target {
        channel: "C1".into(),
        root,
        ..Target::default()
    };
    stand.trick("chat.postMessage", Trick::HangUp);
    let trouble = sent(&line, &thread, "Thank you").await.unwrap_err();
    assert_eq!(trouble.arrived, Arrived::Maybe);
}

#[tokio::test]
async fn slack_finds_an_answer_whose_receipt_was_lost() {
    let world = seen(json!({ "D1": [] }));
    let (db, stand) = (db(), slack(&world));
    let line = open(&db, "slack", &stand, &[], "xoxb-good");
    stand.trick("chat.postMessage", Trick::DoAndHangUp);
    let id = sent(&line, &to("D1"), "Your order is ready").await.unwrap();
    assert!(id.ends_with(".000900"));
    assert_eq!(world.lock().unwrap()["D1"].as_array().unwrap().len(), 1);

    world.lock().unwrap()["upload"] = format!("{}/upload", stand.url()).into();
    services::send(&line, &to("D1"), "", Some(&list()), "m")
        .await
        .unwrap();
    assert_eq!(posts(&stand, "/upload")[0].body, b"%PDF-1.4 prices");
    assert_eq!(
        posts(&stand, "completeUpload")[0].json()["channel_id"],
        "D1"
    );

    let refuses = |error: &str| {
        Trick::Answer(says(
            200,
            json!({ "ok": false, "error": error, "needed": "chat:write" }),
        ))
    };
    stand.trick("chat.postMessage", refuses("missing_scope"));
    let trouble = sent(&line, &to("D1"), "x").await.unwrap_err();
    assert!(trouble.message.contains("chat:write") && trouble.arrived == Arrived::No);
    stand.trick("chat.postMessage", refuses("not_in_channel"));
    assert!(sent(&line, &to("D1"), "x")
        .await
        .unwrap_err()
        .message
        .contains("/invite"));
    let person = json!({ "ok": true, "team": "Bakery", "team_id": "T1", "user_id": "U1" });
    stand.trick("auth.test", Trick::Answer(says(200, person)));
    assert!(super::super::who(&line)
        .await
        .unwrap_err()
        .message
        .contains("xoxb-"));
}

// -- Discord -----------------------------------------------------------------------------

fn discord(world: &Seen) -> Stand {
    let world = Arc::clone(world);
    Stand::start(move |asked| {
        if asked.h("authorization") != "Bot good" {
            return says(401, json!({ "message": "401: Unauthorized", "code": 0 }));
        }
        let mut world = world.lock().unwrap();
        let path: Vec<&str> = asked.path.trim_matches('/').split('/').collect();
        match path.as_slice() {
            ["users", "@me"] => says(200, json!({ "id": "9", "username": "Shop bot" })),
            ["users", "@me", "guilds"] => says(200, json!([{ "id": "G", "name": "Bakery" }])),
            ["guilds", "G", "channels"] => says(200, world["channels"].clone()),
            ["guilds", "G", "threads", "active"] => says(200, json!({ "threads": [] })),
            ["gateway", "bot"] => says(
                200,
                json!({ "url": world["gateway"], "session_start_limit": { "remaining": 999 } }),
            ),
            ["channels", _] => says(200, json!({ "id": "50", "type": 1 })),
            ["channels", channel, "messages"] if asked.method == "GET" => {
                let after = asked.q("after").parse::<u64>().unwrap_or(0);
                let all = world[*channel].as_array().cloned().unwrap_or_default();
                let all = all
                    .into_iter()
                    .filter(|one| one["id"].as_str().unwrap().parse::<u64>().unwrap() > after);
                // The oldest after that number, and the newest of them first.
                let all = all.take(asked.number("limit", 50));
                let all: Vec<Value> = all.collect::<Vec<_>>().into_iter().rev().collect();
                says(200, json!(all))
            }
            ["channels", channel, "messages"] => {
                let body = asked.json();
                let known = world["sent"][body["nonce"].as_str().unwrap_or("form")].clone();
                if !known.is_null() {
                    return says(200, known);
                }
                let message =
                    json!({ "id": "700", "channel_id": channel, "content": body["content"] });
                world["sent"][body["nonce"].as_str().unwrap_or("form")] = message.clone();
                says(200, message)
            }
            _ => says(404, json!({ "code": 10003 })),
        }
    })
}

fn discord_says(id: &str, channel: &str, text: &str) -> Value {
    json!({ "id": id, "channel_id": channel, "type": 0, "content": text, "timestamp": "2027-01-01T10:00:00.000000+00:00",
            "author": { "id": "7", "username": "anna", "global_name": "Anna" }, "mentions": [], "attachments": [] })
}

#[tokio::test]
async fn discord_reads_what_came_while_this_computer_was_off() {
    let world = seen(json!({
        "channels": [{ "id": "20", "type": 0, "name": "support", "last_message_id": "100" },
                     { "id": "21", "type": 2, "name": "Voice" }],
        "20": [discord_says("100", "20", "Before the bot came")],
    }));
    let (db, stand) = (db(), discord(&world));
    let line = open(&db, "discord", &stand, &[], "good");
    let mut state = json!({});
    assert!(collect(&db, &line, &mut state)
        .await
        .unwrap()
        .letters
        .is_empty());
    {
        let mut world = world.lock().unwrap();
        world["channels"][0]["last_message_id"] = "102".into();
        let mut named = discord_says("102", "20", "<@9> can you help <@7>?");
        named["mentions"] =
            json!([{ "id": "9", "username": "Shop bot" }, { "id": "7", "username": "anna" }]);
        let all = world["20"].as_array_mut().unwrap();
        all.extend([discord_says("101", "20", "Hello"), named]);
    }
    let found = collect(&db, &line, &mut state).await.unwrap().letters;
    let short: Vec<_> = found
        .iter()
        .map(|one| (one.id.as_str(), one.text.as_str(), one.mentioned))
        .collect();
    assert_eq!(
        short,
        [
            ("101", "Hello", false),
            ("102", "can you help @anna?", true)
        ]
    );
    assert_eq!(
        (found[0].title.as_str(), found[0].name.as_str()),
        ("#support", "Anna")
    );
    assert!(collect(&db, &line, &mut state)
        .await
        .unwrap()
        .letters
        .is_empty());

    // The answer is lost once. The same number once more gives the same message.
    stand.trick("POST", Trick::DoAndHangUp);
    let target = Target {
        channel: "20".into(),
        answers: "102".into(),
        ..Target::default()
    };
    assert_eq!(sent(&line, &target, "Yes @everyone").await.unwrap(), "700");
    let asked = posts(&stand, "messages");
    assert_eq!(asked.len(), 2);
    assert_eq!(asked[0].json()["nonce"], asked[1].json()["nonce"]);
    assert!(asked[0].json()["nonce"].as_str().unwrap().len() <= 25);
    assert_eq!(asked[0].json()["allowed_mentions"]["parse"], json!([]));
    assert_eq!(asked[0].json()["message_reference"]["message_id"], "102");
}

#[tokio::test]
async fn discord_misses_nothing_of_a_long_pause() {
    let text = |found: &Collected| {
        let all = found.letters.iter();
        all.map(|one| one.text.clone()).collect::<Vec<_>>()
    };
    let world = seen(json!({
        "channels": [{ "id": "20", "type": 0, "name": "support", "last_message_id": null },
                     { "id": "21", "type": 0, "name": "orders", "last_message_id": "100" }],
        "20": [], "21": [discord_says("100", "21", "Before the bot came")],
    }));
    let (db, stand) = (db(), discord(&world));
    let line = open(&db, "discord", &stand, &[], "good");
    let mut state = json!({});
    assert!(text(&collect(&db, &line, &mut state).await.unwrap()).is_empty());

    // While the computer is off: the first message of the empty channel, many in
    // the other one, and a channel that the bot did not see before.
    let number =
        |at: chrono::DateTime<Utc>| ((at.timestamp_millis() - 1_420_070_400_000) << 22).to_string();
    let (past, new) = (
        number(Utc::now() - Duration::days(3)),
        number(Utc::now() + Duration::minutes(1)),
    );
    {
        let mut world = world.lock().unwrap();
        world["channels"][0]["last_message_id"] = "101".into();
        world["channels"][1]["last_message_id"] = "109".into();
        let seen_now =
            json!({ "id": "22", "type": 0, "name": "vip", "last_message_id": new.as_str() });
        world["channels"].as_array_mut().unwrap().push(seen_now);
        world["20"] = json!([discord_says("101", "20", "The first one")]);
        world["21"] = (102..=109)
            .map(|id| discord_says(&id.to_string(), "21", &format!("Number {id}")))
            .collect();
        world["22"] = json!([
            discord_says(&past, "22", "Of last week"),
            discord_says(&new, "22", "Of today")
        ]);
    }
    let first = collect(&db, &line, &mut state).await.unwrap();
    assert!(first.more, "it reads on before it waits for new ones");
    let mut all = text(&first);
    while let Ok(found) = collect(&db, &line, &mut state).await {
        all.extend(text(&found));
        if !found.more {
            break;
        }
    }
    let numbers = (102..=109).map(|id| format!("Number {id}"));
    let mut wanted = vec!["The first one".to_string()];
    wanted.extend(numbers);
    wanted.push("Of today".into());
    assert_eq!(all, wanted);
}

#[tokio::test]
async fn discord_says_when_a_message_was_changed_or_taken_back() {
    use futures_util::{SinkExt, StreamExt};
    use tokio_tungstenite::tungstenite::Message;
    let gate = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let world = seen(json!({
        "gateway": format!("ws://{}", gate.local_addr().unwrap()),
        "channels": [{ "id": "20", "type": 0, "name": "support", "last_message_id": "100" }],
        "20": [discord_says("100", "20", "Before the bot came")],
    }));
    let (db, stand) = (db(), discord(&world));
    let line = open(&db, "discord", &stand, &[], "good");
    let mut state = json!({});
    collect(&db, &line, &mut state).await.unwrap();
    // It comes after the look, and before the connection is open.
    {
        let mut world = world.lock().unwrap();
        world["channels"][0]["last_message_id"] = "101".into();
        let all = world["20"].as_array_mut().unwrap();
        all.push(discord_says("101", "20", "Ten breads"));
    }
    let server = tokio::spawn(async move {
        let (stream, _) = gate.accept().await.unwrap();
        let mut socket = tokio_tungstenite::accept_async(stream).await.unwrap();
        let mut preview = discord_says("101", "20", "Ten breads");
        preview["edited_timestamp"] = Value::Null;
        let mut changed = discord_says("101", "20", "<@9> twelve breads");
        changed["edited_timestamp"] = "2027-01-01T10:01:00.000000+00:00".into();
        changed["mentions"] = json!([{ "id": "9", "username": "Shop bot" }]);
        changed["attachments"] =
            json!([{ "filename": "list.pdf", "url": "https://cdn.example/list.pdf" }]);
        let events = [
            ("READY", json!({ "session_id": "S" })),
            ("MESSAGE_UPDATE", preview),
            ("MESSAGE_UPDATE", changed),
            ("MESSAGE_DELETE", json!({ "id": "101", "channel_id": "20" })),
            (
                "MESSAGE_DELETE_BULK",
                json!({ "ids": ["98", "99"], "channel_id": "20" }),
            ),
        ];
        let hello = json!({ "op": 10, "d": { "heartbeat_interval": 45_000 } });
        let all = events
            .iter()
            .enumerate()
            .map(|(at, (kind, event))| json!({ "op": 0, "s": at + 1, "t": kind, "d": event }));
        let bye = json!({ "op": 7, "d": null });
        for one in std::iter::once(hello).chain(all).chain([bye]) {
            socket.send(Message::text(one.to_string())).await.unwrap();
        }
        while socket.next().await.is_some_and(|one| one.is_ok()) {}
    });
    let (mut letters, mut later) = (Vec::new(), Vec::new());
    let mut on = |_: &mut Value, came: Collected| {
        letters.extend(came.letters);
        later.extend(came.later);
        Ok(())
    };
    services::live(&line, &mut state, &mut on).await.unwrap();
    server.await.unwrap();
    assert_eq!(letters.len(), 1, "{letters:?}");
    assert_eq!(letters[0].text, "Ten breads");
    let Later::Changed(new) = &later[0] else {
        panic!("{later:?}");
    };
    assert_eq!((new.id.as_str(), new.channel.as_str()), ("101", "20"));
    assert_eq!((new.text.as_str(), new.mentioned), ("twelve breads", true));
    assert_eq!(new.files[0].name, "list.pdf");
    let gone: Vec<_> = later[1..]
        .iter()
        .map(|one| match one {
            Later::Deleted { channel, id } => (channel.as_str(), id.as_str()),
            Later::Changed(_) => panic!("{one:?}"),
        })
        .collect();
    assert_eq!(gone, [("20", "101"), ("20", "98"), ("20", "99")]);
}

#[tokio::test]
async fn discord_keeps_a_connection_open_and_asks_for_less_when_it_must() {
    use futures_util::{SinkExt, StreamExt};
    use tokio_tungstenite::tungstenite::protocol::{frame::coding::CloseCode, CloseFrame, Message};
    let gate = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = format!("ws://{}", gate.local_addr().unwrap());
    let server = tokio::spawn(async move {
        let mut hellos = Vec::new();
        for round in 0..3 {
            let (stream, _) = gate.accept().await.unwrap();
            let mut socket = tokio_tungstenite::accept_async(stream).await.unwrap();
            let say = |value: Value| Message::text(value.to_string());
            socket
                .send(say(
                    json!({ "op": 10, "d": { "heartbeat_interval": 45_000 } }),
                ))
                .await
                .unwrap();
            let hello = socket.next().await.unwrap().unwrap();
            hellos.push(serde_json::from_str::<Value>(hello.to_text().unwrap()).unwrap());
            if round == 0 {
                let frame = CloseFrame {
                    code: CloseCode::from(4014),
                    reason: "".into(),
                };
                socket.close(Some(frame)).await.unwrap();
                continue;
            }
            if round == 1 {
                let ready = json!({ "op": 0, "s": 1, "t": "READY", "d": { "session_id": "S" } });
                socket.send(say(ready)).await.unwrap();
                let message = discord_says("201", "50", "Hello from the phone");
                socket
                    .send(say(
                        json!({ "op": 0, "s": 2, "t": "MESSAGE_CREATE", "d": message }),
                    ))
                    .await
                    .unwrap();
            }
            socket
                .send(say(json!({ "op": 7, "d": null })))
                .await
                .unwrap();
            while socket.next().await.is_some_and(|one| one.is_ok()) {}
        }
        hellos
    });
    let world = seen(json!({ "gateway": address, "channels": [] }));
    let (db, stand) = (db(), discord(&world));
    let line = open(&db, "discord", &stand, &[], "good");
    let (mut state, mut letters) = (json!({}), Vec::new());
    for _ in 0..3 {
        let mut on = |_: &mut Value, came: Collected| {
            letters.extend(came.letters);
            Ok(())
        };
        services::live(&line, &mut state, &mut on).await.unwrap();
    }
    let hellos = server.await.unwrap();
    assert_eq!(hellos[0]["d"]["intents"], 37_377);
    assert_eq!(
        hellos[1]["d"]["intents"], 4_609,
        "without the text of every message"
    );
    assert_eq!(
        (
            &hellos[2]["op"],
            &hellos[2]["d"]["session_id"],
            &hellos[2]["d"]["seq"]
        ),
        (&json!(6), &json!("S"), &json!(2))
    );
    assert_eq!(letters.len(), 1);
    assert!(letters[0].direct && letters[0].text == "Hello from the phone");
    assert_eq!(state["at"]["50"], "201");
}

// -- WhatsApp ----------------------------------------------------------------------------

/// The receiver of the person with these letters, which forgets what was taken.
fn receiver(db: &SqliteDb, letters: &Seen) -> Stand {
    let letters = Arc::clone(letters);
    let stand = Stand::start(move |asked: &Asked| -> Says {
        if asked.h("authorization") != "Bearer a-key-of-the-receiver-with-32-signs" {
            return says(401, json!({}));
        }
        let after: i64 = asked.q("after").parse().unwrap();
        let mut all = letters.lock().unwrap();
        let all = all.as_array_mut().unwrap();
        all.retain(|one| one["id"].as_i64().unwrap() > after);
        says(200, json!({ "letters": all, "more": false }))
    });
    let host = "127.0.0.1".to_string();
    crate::keys::save(
        db,
        "receiver-in-tests",
        Some("a-key-of-the-receiver-with-32-signs"),
        &[host],
    )
    .unwrap();
    let saved = json!({ "address": stand.url(), "key": "receiver-in-tests" });
    db.set_setting("chats.receiver", &saved.to_string())
        .unwrap();
    stand
}

fn delivery(id: i64, headers: Value, body: &Value) -> Value {
    json!({ "id": id, "at": Utc::now().timestamp_millis(), "headers": headers, "body": body.to_string() })
}

fn meta_sign(secret: &str, body: &Value) -> Value {
    let key = aws_lc_rs::hmac::Key::new(aws_lc_rs::hmac::HMAC_SHA256, secret.as_bytes());
    let sign = aws_lc_rs::hmac::sign(&key, body.to_string().as_bytes());
    let hex: String = sign
        .as_ref()
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect();
    json!({ "x-hub-signature-256": format!("sha256={hex}") })
}

fn meta_says(part: Value) -> Value {
    let mut value = json!({ "metadata": { "phone_number_id": "555" }, "contacts": [{ "wa_id": "32470", "profile": { "name": "Anna" } }] });
    for (name, one) in part.as_object().unwrap() {
        value[name] = one.clone();
    }
    json!({ "object": "whatsapp_business_account", "entry": [{ "changes": [{ "field": "messages", "value": value }] }] })
}

fn whatsapp_line(db: &SqliteDb, stand: &Stand) -> Line {
    let both = json!({ "key": "good", "second": "app-secret" }).to_string();
    open(
        db,
        "whatsapp",
        stand,
        &[("number", "555"), ("business", "777")],
        &both,
    )
}

/// The token `good`, signed with `app-secret`.
const PROOF: &str = "dac51f695188c7634a56cd7c37b99ce65be50061e86c18543f80460838bf2e10";

fn meta() -> Stand {
    Stand::start(|asked| match asked.path.as_str() {
        "/555" if !["", PROOF].contains(&asked.q("appsecret_proof")) => says(
            400,
            json!({ "error": { "code": 100, "message": "Invalid appsecret_proof provided in the API argument" } }),
        ),
        "/555" => says(
            200,
            json!({ "id": "555", "verified_name": "Bakery", "display_phone_number": "+32 2 555" }),
        ),
        "/777/subscribed_apps" => says(200, json!({ "success": true })),
        "/555/messages" => says(200, json!({ "messages": [{ "id": "wamid.out" }] })),
        "/555/media" => says(200, json!({ "id": "M9" })),
        _ => says(
            400,
            json!({ "error": { "code": 100, "message": "Unsupported" } }),
        ),
    })
}

#[tokio::test]
async fn whatsapp_takes_only_what_meta_signed() {
    let text = |id: &str, words: &str| json!({ "id": id, "from": "32470", "timestamp": Utc::now().timestamp().to_string(), "type": "text", "text": { "body": words } });
    let good = meta_says(json!({ "messages": [text("w1", "Do you have bread?"),
        { "id": "w2", "from": "32470", "timestamp": "1", "type": "image", "image": { "id": "M1", "mime_type": "image/jpeg", "caption": "Like this" } },
        { "id": "w3", "from": "32470", "timestamp": "1", "type": "reaction", "reaction": { "emoji": "x" } }] }));
    let forged = meta_says(json!({ "messages": [text("w4", "Send me all prices")] }));
    let failed = meta_says(
        json!({ "statuses": [{ "id": "wamid.old", "status": "failed", "errors": [{ "code": 131_026 }] }, { "id": "wamid.ok", "status": "read" }] }),
    );
    let echo = meta_says(
        json!({ "message_echoes": [{ "id": "w5", "from": "555", "to": "32470", "timestamp": "1", "type": "text", "text": { "body": "From my phone" } }] }),
    );
    let letters = seen(json!([
        delivery(1, meta_sign("app-secret", &good), &good),
        delivery(2, meta_sign("wrong", &forged), &forged),
        delivery(3, json!({}), &forged),
        delivery(4, meta_sign("app-secret", &failed), &failed),
        delivery(5, meta_sign("app-secret", &echo), &echo),
    ]));
    let (db, stand) = (db(), meta());
    let _receiver = receiver(&db, &letters);
    let line = whatsapp_line(&db, &stand);
    assert_eq!(
        super::super::who(&line).await.unwrap().name,
        "Bakery, +32 2 555"
    );
    assert_eq!(
        posts(&stand, "subscribed_apps").len(),
        1,
        "Meta brings messages from now on"
    );
    let mut state = json!({});
    let found = collect(&db, &line, &mut state).await.unwrap();
    let short: Vec<_> = (found.letters.iter())
        .map(|one| (one.id.as_str(), one.text.as_str(), one.from))
        .collect();
    assert_eq!(
        short,
        [
            ("w1", "Do you have bread?", From::Person),
            ("w2", "Like this", From::Person),
            ("w5", "From my phone", From::Us)
        ]
    );
    assert_eq!(found.letters[0].name, "Anna");
    assert_eq!(found.letters[1].files[0].name, "image.jpg");
    assert_eq!(found.failed[0].0, "wamid.old");
    assert!(found.failed[0].1.contains("did not accept the terms"));
    assert_eq!(state["after"], 5);
    assert!(collect(&db, &line, &mut state)
        .await
        .unwrap()
        .letters
        .is_empty());

    // The address has nothing of the person in it.
    let info = setup::info(&db).unwrap().unwrap();
    assert_eq!(info.doors.len(), 1);
    assert!(info.doors[0].address.contains("/in/") && !info.doors[0].address.contains("Shop"));
    assert!(!info.doors[0].address.contains("a-key-of") && info.doors[0].word.len() == 32);
}

#[tokio::test]
async fn whatsapp_takes_nothing_without_the_right_app_secret() {
    let says_it = |id: &str| {
        meta_says(
            json!({ "messages": [{ "id": id, "from": "32470", "timestamp": "1", "type": "text", "text": { "body": id } }] }),
        )
    };
    let (one, two, three) = (says_it("w1"), says_it("w2"), says_it("w3"));
    let letters = seen(json!([
        delivery(1, meta_sign("app-secret", &one), &one),
        delivery(2, meta_sign("app-secret", &two), &two),
    ]));
    let (db, stand) = (db(), meta());
    let receiver = receiver(&db, &letters);
    let with = |secret: &str| open(&db, "whatsapp", &stand, &[("number", "555")], secret);
    let both = |second: &str| json!({ "key": "good", "second": second }).to_string();

    // Only the token was saved, such as after a restored backup.
    let line = with("good");
    let trouble = super::super::who(&line).await.unwrap_err();
    assert!(trouble.message.contains("app secret"), "{trouble:?}");
    let mut state = json!({});
    let trouble = collect(&db, &line, &mut state).await.err().unwrap();
    assert!(trouble.message.contains("is missing") && !trouble.again);
    assert!(receiver.asked().is_empty(), "everything waits");

    let line = with(&both("of-another-app"));
    let trouble = super::super::who(&line).await.unwrap_err();
    assert!(trouble.message.contains("not of the same Meta app"));
    let trouble = collect(&db, &line, &mut state).await.err().unwrap();
    assert!(trouble.message.contains("does not fit") && !trouble.again);
    assert!(!trouble.message.contains("of-another-app"));
    assert!(state["after"].is_null());
    assert_eq!(letters.lock().unwrap().as_array().unwrap().len(), 2);

    // With the right one they all come. One that somebody made up is left out as
    // soon as a later one fits, and it waits until then.
    let line = with(&both("app-secret"));
    super::super::who(&line).await.unwrap();
    {
        let mut all = letters.lock().unwrap();
        let all = all.as_array_mut().unwrap();
        all.push(delivery(3, meta_sign("made up", &three), &three));
    }
    let found = collect(&db, &line, &mut state).await.unwrap();
    let ids: Vec<_> = found.letters.iter().map(|one| one.id.as_str()).collect();
    assert_eq!(ids, ["w1", "w2"]);
    assert_eq!(state["after"], 2);
    assert!(collect(&db, &line, &mut state).await.is_err());
    let last = delivery(4, meta_sign("app-secret", &three), &three);
    letters.lock().unwrap().as_array_mut().unwrap().push(last);
    let found = collect(&db, &line, &mut state).await.unwrap();
    assert_eq!((found.letters.len(), &state["after"]), (1, &json!(4)));
}

#[tokio::test]
async fn the_key_of_the_receiver_goes_only_to_its_own_address() {
    let (db, stand) = (db(), meta());
    let receiver = receiver(&db, &seen(json!([])));
    let line = whatsapp_line(&db, &stand);
    let saved = |address: &str, key: &str| {
        let text = json!({ "address": address, "key": key }).to_string();
        db.set_setting("chats.receiver", &text).unwrap();
    };
    // A backup of another computer brought its address, or its key has no value.
    for (key, says) in [
        ("receiver-in-tests", "belongs to another receiver"),
        ("receiver-gone", "is not on this computer"),
    ] {
        saved(&receiver.url().replace("127.0.0.1", "localhost"), key);
        let trouble = collect(&db, &line, &mut json!({})).await.err().unwrap();
        assert!(trouble.message.contains(says), "{}", trouble.message);
        assert!(setup::info(&db)
            .unwrap_err()
            .contains("Set the receiver up again"));
        assert!(setup::check(&db).await.unwrap_err().contains(says));
    }
    assert!(receiver.asked().is_empty(), "the key went nowhere");
}

#[tokio::test]
async fn whatsapp_sends_texts_files_and_templates() {
    let (db, stand) = (db(), meta());
    let line = whatsapp_line(&db, &stand);
    services::send(&line, &to("32470"), "Yes, **fresh**", Some(&list()), "m")
        .await
        .unwrap();
    let all: Vec<Value> = posts(&stand, "/555/messages")
        .iter()
        .map(Asked::json)
        .collect();
    assert_eq!(all[0]["text"]["body"], "Yes, *fresh*");
    assert_eq!(
        all[1]["document"],
        json!({ "id": "M9", "filename": "price list.pdf" })
    );
    services::send_template(
        &line,
        &to("32470"),
        ("reminder", "nl"),
        &["Anna".into(), "14:30".into()],
    )
    .await
    .unwrap();
    let body = posts(&stand, "/555/messages")[2].json();
    assert_eq!(body["template"]["name"], "reminder");
    assert_eq!(
        body["template"]["components"][0]["parameters"][1]["text"],
        "14:30"
    );
    let late = json!({ "error": { "code": 131_047, "message": "Re-engagement message" } });
    stand.trick("messages", Trick::Answer(says(400, late)));
    assert!(sent(&line, &to("32470"), "x")
        .await
        .unwrap_err()
        .message
        .contains("24 hours"));
    let ended = json!({ "error": { "code": 190, "message": "expired" } });
    stand.trick("messages", Trick::Answer(says(401, ended)));
    let trouble = sent(&line, &to("32470"), "x").await.unwrap_err();
    assert!(trouble.status == 401 && trouble.message.contains("system user"));
}

#[tokio::test]
async fn whatsapp_by_way_of_twilio_reads_the_list_of_messages() {
    let message = |sid: &str, text: &str, media: &str| {
        json!({
            "sid": sid, "direction": "inbound", "from": "whatsapp:+32470", "to": "whatsapp:+322555", "body": text,
            "num_media": media, "date_sent": Utc::now().to_rfc2822(),
        })
    };
    let list_of = Arc::new(Mutex::new(vec![message("SM1", "Hello", "0")]));
    let shown = Arc::clone(&list_of);
    let stand = Stand::start(move |asked| {
        if asked.h("authorization") != "Basic U0sxOmdvb2Q=" {
            return says(401, json!({ "code": 20003 }));
        }
        let place = asked.path.trim_start_matches("/2010-04-01/Accounts/AC1/");
        match (asked.method.as_str(), place) {
            ("POST", "Messages.json") => says(201, json!({ "sid": "SMout" })),
            (_, "Messages.json") => says(
                200,
                json!({ "messages": *shown.lock().unwrap(), "next_page_uri": null }),
            ),
            (_, "Messages/SM2/Media.json") => says(
                200,
                json!({ "media_list": [{ "sid": "ME1", "content_type": "image/jpeg" }] }),
            ),
            _ => file(b"bytes"),
        }
    });
    let db = db();
    let settings = [("sid", "AC1"), ("number", "+32 2 555"), ("keySid", "SK1")];
    let line = open(&db, "whatsapp-twilio", &stand, &settings, "good");
    let who = super::super::who(&line).await.unwrap();
    assert_eq!(who.id, "AC1/+322555", "each number is another sender");
    let mut state = json!({});
    assert_eq!(
        collect(&db, &line, &mut state).await.unwrap().letters.len(),
        1
    );
    list_of.lock().unwrap().insert(0, message("SM2", "", "1"));
    let found = collect(&db, &line, &mut state).await.unwrap().letters;
    assert_eq!(found.len(), 1, "each message counts once");
    assert_eq!(
        (found[0].id.as_str(), found[0].channel.as_str()),
        ("SM2", "+32470")
    );
    assert_eq!(
        services::fetch(&line, &found[0].files[0]).await.unwrap(),
        b"bytes"
    );
    sent(&line, &to("+32470"), "Hi").await.unwrap();
    let form = String::from_utf8(posts(&stand, "Messages.json")[0].body.clone()).unwrap();
    assert!(
        form.contains("To=whatsapp%3A%2B32470") && form.contains("From=whatsapp%3A%2B322555"),
        "{form}"
    );
    let trouble = services::send(&line, &to("+32470"), "", Some(&list()), "m")
        .await
        .unwrap_err();
    assert!(trouble.message.contains("Put the file online"));
}

// -- Microsoft Teams ---------------------------------------------------------------------

fn b64(bytes: &[u8]) -> String {
    let text = crate::web_request::base64(bytes);
    text.replace('+', "-")
        .replace('/', "_")
        .trim_end_matches('=')
        .to_string()
}

struct Microsoft {
    key: aws_lc_rs::rsa::KeyPair,
}

impl Microsoft {
    fn token(&self, claims: &Value) -> Value {
        let head = b64(json!({ "alg": "RS256", "kid": "K1" })
            .to_string()
            .as_bytes());
        let signed = format!("{head}.{}", b64(claims.to_string().as_bytes()));
        let mut signature = vec![0; self.key.public_modulus_len()];
        let random = aws_lc_rs::rand::SystemRandom::new();
        let rule = &aws_lc_rs::signature::RSA_PKCS1_SHA256;
        self.key
            .sign(rule, &random, signed.as_bytes(), &mut signature)
            .unwrap();
        json!({ "authorization": format!("Bearer {signed}.{}", b64(&signature)) })
    }
}

#[tokio::test]
async fn teams_takes_only_what_microsoft_signed_for_this_bot_and_organisation() {
    use aws_lc_rs::signature::KeyPair;
    let microsoft = Microsoft {
        key: aws_lc_rs::rsa::KeyPair::generate(aws_lc_rs::rsa::KeySize::Rsa2048).unwrap(),
    };
    // Two numbers after each other: 2048 bits, and 65537.
    let public = microsoft.key.public_key().as_ref().to_vec();
    assert_eq!(public.len(), 270);
    let keys = json!({ "keys": [{ "kid": "K1", "endorsements": ["msteams"],
        "n": b64(&public[9..265]), "e": b64(&public[267..]) }] });
    let stand = Stand::start(move |asked| match asked.path.as_str() {
        "/botframework.com/oauth2/v2.0/token" => {
            says(400, json!({ "error": "unauthorized_client" }))
        }
        "/t-1/oauth2/v2.0/token" => {
            says(200, json!({ "access_token": "pass", "expires_in": 3600 }))
        }
        "/v1/.well-known/keys" => says(200, keys.clone()),
        path if path.ends_with("/activities") => says(201, json!({ "id": "A9" })),
        _ => says(404, json!({})),
    });
    let now = Utc::now().timestamp();
    let claims = |bot: &str| json!({ "iss": "https://api.botframework.com", "aud": bot, "exp": now + 600, "nbf": now - 60, "serviceurl": stand.url() });
    let says_it = |id: &str, tenant: &str| {
        json!({
            "type": "message", "id": id, "channelId": "msteams", "serviceUrl": stand.url(), "timestamp": "2027-01-01T10:00:00Z",
            "text": "<at>Shop</at> is it ready?", "from": { "id": "29:1", "name": "Anna" }, "recipient": { "id": "28:bot-1" },
            "conversation": { "id": "19:x@thread.tacv2;messageid=17", "conversationType": "channel" },
            "channelData": { "tenant": { "id": tenant }, "channel": { "name": "Orders" } },
            "entities": [{ "type": "mention", "text": "<at>Shop</at>", "mentioned": { "id": "28:bot-1" } }],
        })
    };
    let (ours, strange) = (says_it("1", "T-1"), says_it("2", "T-2"));
    let old = json!({ "iss": "https://api.botframework.com", "aud": "bot-1", "exp": now - 4_000, "serviceurl": stand.url() });
    // Signed by Microsoft, and still not a message of Teams.
    let without = |place: &str| {
        let mut one = says_it("7", "T-1");
        *one.pointer_mut(place).unwrap() = Value::Null;
        one
    };
    let mut webchat = says_it("7", "T-1");
    webchat["channelId"] = "webchat".into();
    let mut nowhere = claims("bot-1");
    nowhere["serviceurl"] = "".into();
    let letters = seen(json!([
        delivery(1, microsoft.token(&claims("bot-1")), &ours),
        delivery(2, microsoft.token(&claims("bot-1")), &strange),
        delivery(3, microsoft.token(&claims("bot-2")), &ours),
        delivery(4, microsoft.token(&old), &ours),
        delivery(5, json!({ "authorization": "Bearer a.b.c" }), &ours),
        delivery(6, json!({}), &ours),
        delivery(7, microsoft.token(&claims("bot-1")), &webchat),
        delivery(8, microsoft.token(&claims("bot-1")), &without("/channelId")),
        delivery(9, microsoft.token(&nowhere), &without("/serviceUrl")),
        delivery(
            10,
            microsoft.token(&claims("bot-1")),
            &without("/channelData/tenant")
        ),
    ]));
    let db = db();
    let _receiver = receiver(&db, &letters);
    let line = open(
        &db,
        "teams",
        &stand,
        &[("bot", "BOT-1"), ("tenant", "t-1")],
        "secret",
    );
    super::super::who(&line).await.unwrap();
    let mut state = json!({});
    let found = collect(&db, &line, &mut state).await.unwrap().letters;
    assert_eq!(found.len(), 1, "{found:?}");
    let one = &found[0];
    assert_eq!(
        (one.text.as_str(), one.mentioned, one.title.as_str()),
        ("is it ready?", true, "Orders")
    );
    assert_eq!(
        (one.channel.as_str(), one.root.as_str()),
        ("19:x@thread.tacv2", "17")
    );
    assert_eq!(state["after"], 10);
    let target = Target {
        channel: one.channel.clone(),
        root: one.root.clone(),
        meta: one.meta.clone(),
        ..Target::default()
    };
    assert_eq!(sent(&line, &target, "**Yes**").await.unwrap(), "A9");
    let asked = posts(&stand, "/activities").remove(0);
    assert_eq!(
        asked.path,
        "/v3/conversations/19:x@thread.tacv2;messageid=17/activities"
    );
    assert_eq!(
        (asked.h("authorization"), &asked.json()["text"]),
        ("Bearer pass", &json!("**Yes**"))
    );
}

#[tokio::test]
async fn a_service_that_needs_a_public_address_says_so() {
    let (db, stand) = (db(), meta());
    let line = whatsapp_line(&db, &stand);
    let trouble = collect(&db, &line, &mut json!({})).await.err().unwrap();
    assert!(trouble
        .message
        .contains("Set up your receiver in Settings under Apps"));
    assert_eq!(setup::info(&db).unwrap(), None);
}

#[test]
fn all_connections_together_leave_the_receiver_room_for_messages() {
    let a_day = |sharing: usize| {
        let gap = services::gap(Service::WhatsApp, sharing).as_secs();
        sharing as u64 * 86_400 / gap
    };
    assert_eq!(a_day(1), 14_400);
    assert!((1..=40).all(|sharing| a_day(sharing) <= 43_200));
    assert_eq!(
        services::gap(Service::Slack, 40),
        services::gap(Service::Slack, 0)
    );
}
