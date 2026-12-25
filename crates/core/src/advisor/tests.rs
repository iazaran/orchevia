//! Looks at invented places, and what stays of them.

use super::*;
use crate::advisor::catalog::Catalog;
use crate::invented::{at, paid, same, workflow, Past};
use serde_json::{json, Value};
use std::path::Path;
use std::time::SystemTime;

const SHARED: &str = concat!(env!("CARGO_MANIFEST_DIR"), "/../../src/test/advisor.json");

fn shared() -> Value {
    serde_json::from_str(&std::fs::read_to_string(SHARED).unwrap()).unwrap()
}

fn read_as<T: serde::de::DeserializeOwned>(value: &Value) -> T {
    serde_json::from_value(value.clone()).unwrap_or_else(|error| panic!("{error}: {value}"))
}

/// Christmas Eve of 2026, a Thursday, in a place without a time difference.
fn now() -> Now {
    Now {
        utc: at("2026-12-24T12:00:00Z"),
        local: |at| at.naive_utc(),
    }
}

fn database() -> SqliteDb {
    SqliteDb::open_in_memory().unwrap()
}

struct Dir(PathBuf);

impl Dir {
    fn new() -> Self {
        let dir = std::env::temp_dir().join(format!("orchevia-advisor-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        Self(dir)
    }

    /// A file with this text that was changed on this day.
    fn file(&self, name: &str, text: &str, day: &str) {
        let path = self.0.join(name);
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(&path, text).unwrap();
        let changed: SystemTime = at(&format!("{day}T08:30:00Z")).into();
        let file = std::fs::File::options().write(true).open(&path).unwrap();
        file.set_modified(changed).unwrap();
    }

    fn path(&self, name: &str) -> String {
        self.0.join(name).to_str().unwrap().to_string()
    }

    /// Every file with its text and its times, but for the time of reading.
    fn everything(&self) -> Vec<(PathBuf, Vec<u8>, SystemTime)> {
        fn into(dir: &Path, all: &mut Vec<(PathBuf, Vec<u8>, SystemTime)>) {
            for entry in std::fs::read_dir(dir).unwrap().flatten() {
                let path = entry.path();
                if path.is_dir() {
                    into(&path, all);
                    continue;
                }
                let changed = entry.metadata().unwrap().modified().unwrap();
                all.push((path.clone(), std::fs::read(&path).unwrap(), changed));
            }
        }
        let mut all = Vec::new();
        into(&self.0, &mut all);
        all.sort();
        all
    }
}

impl Drop for Dir {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

async fn look(db: &SqliteDb, place: Value, keep: bool) -> Result<Looked, String> {
    let place: Place = serde_json::from_value(place).unwrap();
    look_at(db, place, keep, &AtomicBool::new(false), now(), None).await
}

fn task_named<'a>(state: &'a State, title: &str) -> &'a Shown {
    (state.tasks.iter())
        .find(|one| one.task.title.to_lowercase().contains(title))
        .unwrap_or_else(|| {
            let titles: Vec<_> = state.tasks.iter().map(|one| &one.task.title).collect();
            panic!("{title} is not in {titles:?}")
        })
}

const MONDAYS: [&str; 8] = [
    "2026-11-02",
    "2026-11-09",
    "2026-11-16",
    "2026-11-23",
    "2026-11-30",
    "2026-12-07",
    "2026-12-14",
    "2026-12-21",
];

fn office() -> Dir {
    let dir = Dir::new();
    for (index, day) in MONDAYS.iter().enumerate() {
        let name = format!("in/Invoice {} Mill.pdf", 100 + index);
        dir.file(&name, "%PDF secret-amount", day);
    }
    dir.file("a.txt", "one", "2026-12-01");
    dir.file("holiday.jpg", "two", "2026-12-02");
    // Parts of a program are no work of an office.
    for day in MONDAYS {
        dir.file(&format!("code/part-{day}.rs"), "fn main() {}", day);
    }
    dir
}

#[tokio::test]
async fn a_folder_is_read_by_its_names_alone() {
    let (db, dir) = (database(), office());
    let before = dir.everything();
    let looked = look(
        &db,
        json!({"source": "folder", "path": dir.path("")}),
        false,
    )
    .await
    .unwrap();
    assert_eq!(dir.everything(), before);
    assert_eq!((looked.look.counted, looked.look.window), (18, 53));
    let [task] = looked.state.tasks.as_slice() else {
        panic!("{:?}", looked.state.tasks);
    };
    assert_eq!(task.task.title, "Invoice … Mill.pdf");
    assert_eq!(task.task.topic.as_deref(), Some("invoice"));
    let seen = task.task.seen.as_ref().unwrap();
    assert_eq!((seen.count, seen.days, seen.quiet), (8, 8, 3));
    assert_eq!(seen.rhythm, Rhythm::Weekly { day: 1 });
    // The answer has the evidence, but nothing kept it.
    let lines = &looked.evidence[&task.id];
    assert_eq!(
        (lines.len(), lines[0].text.as_str()),
        (8, "in/Invoice 107 Mill.pdf")
    );
    assert!(!task.has_evidence && db.advisor_evidence(&task.id).unwrap().is_empty());
    let kept = everything_kept(&db);
    for word in ["107", "secret-amount", dir.0.to_str().unwrap(), "holiday"] {
        assert!(!kept.contains(word), "{word}: {kept}");
    }
}

fn everything_kept(db: &SqliteDb) -> String {
    let conn = db.connection().unwrap();
    let mut rows = conn
        .prepare("SELECT part || id || data FROM advisor")
        .unwrap();
    let rows = rows.query_map([], |row| row.get::<_, String>(0)).unwrap();
    rows.map(Result::unwrap).collect::<Vec<_>>().join("\n")
}

#[tokio::test]
async fn a_folder_that_was_copied_goes_by_the_days_in_its_names() {
    let (db, dir) = (database(), Dir::new());
    for day in MONDAYS {
        dir.file(&format!("Report {day}.docx"), "x", "2026-12-23");
    }
    let looked = look(&db, json!({"source": "folder", "path": dir.path("")}), true)
        .await
        .unwrap();
    let task = task_named(&looked.state, "report");
    let seen = task.task.seen.as_ref().unwrap();
    assert!(seen.by_name && task.has_evidence);
    assert_eq!((seen.count, seen.days, seen.window), (8, 8, 53));
    assert_eq!(db.advisor_evidence(&task.id).unwrap().len(), 8);
}

#[tokio::test]
async fn a_place_that_is_not_there_and_a_stopped_look_leave_nothing() {
    let (db, dir) = (database(), office());
    for (place, says) in [
        (
            json!({"source": "folder", "path": dir.path("none")}),
            "not there",
        ),
        (json!({"source": "folder", "path": "here"}), "full path"),
        (
            json!({"source": "table", "path": dir.path("none.csv")}),
            "not there",
        ),
        (
            json!({"source": "table", "path": dir.path("a.txt")}),
            ".csv or .tsv",
        ),
        (
            json!({"source": "process", "title": " ", "steps": []}),
            "a name",
        ),
        (
            json!({"source": "process", "title": "Orders", "steps": []}),
            "one step",
        ),
    ] {
        let error = look(&db, place.clone(), true).await.unwrap_err();
        assert!(error.contains(says), "{place}: {error}");
    }
    let place = Place::Folder { path: dir.path("") };
    let stopped = AtomicBool::new(true);
    let error = look_at(&db, place, true, &stopped, now(), None).await;
    assert_eq!(error.unwrap_err(), CANCELLED);
    assert_eq!(everything_kept(&db), "");
    // A place without anything that repeats is a result too.
    let quiet = Dir::new();
    let looked = look(
        &db,
        json!({"source": "folder", "path": quiet.path("")}),
        true,
    )
    .await
    .unwrap();
    assert_eq!((looked.look.counted, looked.look.window), (0, 0));
    assert!(looked.state.tasks.is_empty() && looked.state.questions.is_empty());
}

#[tokio::test]
async fn a_table_is_counted_but_no_cell_is_kept() {
    let (db, dir) = (database(), Dir::new());
    let mut rows = String::from("Date;Customer;Phone;Notes\n");
    for (index, day) in MONDAYS.iter().enumerate() {
        let day = NaiveDate::parse_from_str(day, "%Y-%m-%d").unwrap();
        for _ in 0..3 {
            let phone = if index % 2 == 0 { "" } else { "555" };
            rows += &format!("{};Lina Example;{phone};\n", day.format("%d.%m.%Y"));
        }
    }
    dir.file("Orders 2026.csv", &rows, "2026-12-21");
    let before = dir.everything();
    let place = json!({"source": "table", "path": dir.path("Orders 2026.csv")});
    let looked = look(&db, place, true).await.unwrap();
    assert_eq!(dir.everything(), before);
    let task = &looked.state.tasks[0];
    let seen = task.task.seen.as_ref().unwrap();
    assert_eq!((seen.rows, seen.count, seen.days), (Some(24), 24, 8));
    assert_eq!(seen.rhythm, Rhythm::Weekly { day: 1 });
    // A column that nobody uses is no gap.
    let phone = Empty {
        column: "Phone".into(),
        count: 12,
    };
    assert_eq!(seen.empty, [phone]);
    assert_eq!(task.task.topic.as_deref(), Some("order"));
    assert!(!everything_kept(&db).contains("Lina"));

    // Without a date nobody can tell how often a row comes.
    dir.file(
        "stock.csv",
        "Item,Count\nNail,3\nScrew,4\nBolt,\n",
        "2026-12-21",
    );
    let place = json!({"source": "table", "path": dir.path("stock.csv")});
    let looked = look(&db, place, false).await.unwrap();
    let task = task_named(&looked.state, "stock");
    assert_eq!(task.opportunity.times, None);
    assert_eq!(task.opportunity.verdict, Verdict::Maybe);
    let asked = looked.state.questions.iter();
    assert!(asked
        .clone()
        .any(|one| one.task == task.id && one.what == Unknown::Times));
    dir.file("empty.csv", "Item,Count\n", "2026-12-21");
    let place = json!({"source": "table", "path": dir.path("empty.csv")});
    assert!(look(&db, place, false)
        .await
        .unwrap_err()
        .contains("no rows"));
}

fn runs_of(db: &SqliteDb) {
    let wf = |id: &str| {
        let nodes = json!([{"id": "write", "type": "agent"}, {"id": "ok", "type": "approval"}]);
        workflow(id, nodes, json!([["write", "ok"]]))
    };
    let (report, letters, orders) = (wf("report"), wf("letters"), wf("orders"));
    for (index, day) in MONDAYS.iter().enumerate() {
        let began = at(&format!("{day}T08:0{index}:00Z"));
        let line = [("write", "succeeded", 0, 60_000, paid(0.1))];
        Past::of(db, &report).run(&format!("r-{index}"), "succeeded", began, &line);
        // Refused each second time, on other days at other times.
        let began = began + Duration::hours(31 * (7 - index as i64));
        let ok = if index % 2 == 0 {
            "approved"
        } else {
            "rejected"
        };
        let lines = [
            ("write", "succeeded", 0, 60_000, paid(0.1)),
            ("ok", "paused", 60_000, 60_000, json!({})),
            (
                "ok",
                ok,
                60_000 + 20 * 3_600_000,
                60_000 + 20 * 3_600_000,
                json!({}),
            ),
        ];
        Past::of(db, &letters).run(&format!("l-{index}"), "succeeded", began, &lines);
    }
    // Twice is no habit.
    for day in &MONDAYS[..2] {
        let line = [("write", "succeeded", 0, 60_000, paid(0.1))];
        let began = at(&format!("{day}T10:00:00Z"));
        Past::of(db, &orders).run(&format!("o-{day}"), "succeeded", began, &line);
    }
}

#[tokio::test]
async fn runs_show_what_is_started_corrected_and_left_waiting() {
    let db = database();
    runs_of(&db);
    let looked = look(&db, json!({"source": "runs"}), true).await.unwrap();
    assert_eq!(looked.look.counted, 18);
    let found: Vec<(Shape, &str)> = (looked.state.tasks.iter())
        .map(|one| (one.task.shape, one.task.title.as_str()))
        .collect();
    assert_eq!(found.len(), 3, "{found:?}");
    for wanted in [
        (Shape::Started, "report"),
        (Shape::Corrected, "letters"),
        (Shape::Waiting, "letters"),
    ] {
        assert!(found.contains(&wanted), "{wanted:?} {found:?}");
    }
    let of = |shape: Shape| {
        let one = looked
            .state
            .tasks
            .iter()
            .find(|one| one.task.shape == shape);
        one.unwrap()
    };
    let waiting = of(Shape::Waiting);
    assert_eq!(waiting.task.seen.as_ref().unwrap().hours, Some(20));
    assert_eq!(waiting.opportunity.month, None);
    assert_eq!(waiting.opportunity.verdict, Verdict::Maybe);
    let corrected = of(Shape::Corrected).task.seen.clone().unwrap();
    assert_eq!((corrected.count, corrected.of), (4, Some(8)));
    let started = of(Shape::Started);
    let next: Vec<NextKind> = started
        .opportunity
        .next
        .iter()
        .map(|one| one.kind)
        .collect();
    assert!(next.contains(&NextKind::Schedule), "{next:?}");
    // Own runs that were measured take the place of an assumption.
    assert_eq!(looked.state.measured.unwrap().pieces, 18);
}

#[tokio::test]
async fn what_another_ai_starts_like_a_clock_is_no_habit_of_the_person() {
    let db = database();
    runs_of(&db);
    let by = json!({"app": "Claude Desktop", "start": "s"}).to_string();
    let sql = "UPDATE runs SET execution_json = json_set(execution_json, '$.startedBy', json(?1))
        WHERE id LIKE 'r-%'";
    let changed = db.connection().unwrap().execute(sql, [by]).unwrap();
    assert_eq!(changed, MONDAYS.len());
    let looked = look(&db, json!({"source": "runs"}), true).await.unwrap();
    let tasks = &looked.state.tasks;
    assert!(tasks.iter().all(|one| one.task.shape != Shape::Started));
}

#[tokio::test]
async fn questions_to_an_ai_come_from_the_search_that_is_there() {
    let (db, home) = (database(), Dir::new());
    for day in ["2026-12-01", "2026-12-08", "2026-12-15"] {
        let line = json!({
            "type": "user", "timestamp": format!("{day}T09:00:00Z"), "cwd": "/tmp/shop",
            "sessionId": format!("s-{day}"), "uuid": format!("u-{day}"),
            "message": {"role": "user", "content": format!("Write the weekly sales report for https://shop.example/{day}")},
        });
        let name = format!(".claude/projects/-tmp-shop/{day}.jsonl");
        home.file(&name, &format!("{line}\n"), day);
    }
    let before = home.everything();
    let stop = AtomicBool::new(false);
    let looked = look_at(&db, Place::Ai, false, &stop, now(), Some(home.0.clone()))
        .await
        .unwrap();
    assert_eq!(home.everything(), before);
    let task = &looked.state.tasks[0];
    assert_eq!(task.task.shape, Shape::Asked);
    assert_eq!(task.task.title, "Write the weekly sales report for …");
    assert_eq!(task.task.topic.as_deref(), Some("report"));
    assert!(!everything_kept(&db).contains("shop.example"));
}

fn mail(from: &str, subject: &str, id: &str, more: &str) -> String {
    format!("From: {from}\nTo: me@example.com\nMessage-ID: <{id}>\n{more}Subject: {subject}\n\nsecret words of the mail")
}

#[tokio::test]
async fn a_mailbox_is_read_without_a_trace() {
    let db = database();
    let (server, mailbox) = crate::mailbox::tests::Server::start(&db, "advisor");
    let days = [
        "2026-12-01",
        "2026-12-03",
        "2026-12-08",
        "2026-12-10",
        "2026-12-15",
    ];
    for (index, day) in days.iter().enumerate() {
        let uid = index as u32 + 1;
        let subject = format!("Question about my booking {}", 40 + index);
        let from = [
            "Lina Example <lina@example.com>",
            "Jules <jules@example.org>",
        ][index % 2];
        server.add(uid, &mail(from, &subject, &format!("m{uid}@x"), ""));
        server.at(false, uid, &format!("{day} 09:00"));
    }
    server.add(
        9,
        &mail(
            "Old <old@example.com>",
            "Question about booking 1",
            "m9@x",
            "",
        ),
    );
    server.at(false, 9, "2026-01-02 09:00");
    // Two were answered within a day, and one later.
    for (uid, to, time) in [
        (1, "m1@x", "2026-12-01 12:00"),
        (2, "m2@x", "2026-12-04 08:00"),
        (3, "m3@x", "2026-12-12 08:00"),
    ] {
        let more = format!("In-Reply-To: <{to}>\n");
        let subject = "Re: Question about my booking";
        server.send(
            uid,
            &mail("me@example.com", subject, &format!("s{uid}@x"), &more),
        );
        server.at(true, uid, time);
    }
    let place = json!({"source": "mail", "mailbox": mailbox, "sent": "Sent"});
    let looked = look(&db, place, false).await.unwrap();
    let [task] = looked.state.tasks.as_slice() else {
        panic!("{:?}", looked.state.tasks);
    };
    let seen = task.task.seen.as_ref().unwrap();
    assert_eq!(task.task.shape, Shape::Answers);
    assert_eq!(task.task.topic.as_deref(), Some("booking"));
    assert_eq!((seen.count, seen.others), (5, 2));
    assert_eq!((seen.answered, seen.soon), (Some(3), Some(2)));
    let lines = &looked.evidence[&task.id];
    assert_eq!(lines[0].at, "2026-12-15T09:00");
    assert_eq!(lines[0].who, "Lina Example (lina@example.com)");
    // Counts stay, and neither a name nor a mail.
    let kept = everything_kept(&db);
    for word in ["Lina", "jules", "44", "example.com", "secret"] {
        assert!(!kept.contains(word), "{word}: {kept}");
    }
    // Nothing that marks a mail as read, changes it or asks for its words.
    let asked = server.asked.lock().unwrap().join("\n");
    for word in ["SELECT", "STORE", "APPEND", "COPY", "BODY[", "BODY.PEEK[]"] {
        assert!(!asked.contains(word), "{word}: {asked}");
    }

    // Without the folder of sent mails nobody can tell when.
    server.answered.lock().unwrap().extend([1, 2]);
    let place = json!({"source": "mail", "mailbox": mailbox});
    let looked = look(&db, place, true).await.unwrap();
    let seen = looked.state.tasks[0].task.seen.clone().unwrap();
    assert_eq!((seen.answered, seen.soon), (Some(2), None));
    assert_eq!(looked.state.tasks.len(), 1);
    assert_eq!(looked.state.looks.len(), 1);
}

#[tokio::test]
async fn an_outlook_mailbox_is_only_read_too() {
    let db = database();
    let microsoft = crate::outlook::tests::Microsoft::start();
    let account = microsoft.connect(&db);
    microsoft.add_sent_mails();
    let day = 24 * 3_600;
    for (index, ago) in [2, 9, 16, 23].into_iter().enumerate() {
        let id = microsoft.mail("F-inbox=", &format!("Invoice {index} of May"), ago * day);
        microsoft.change_mail(&id, |mail| {
            mail["conversationId"] = format!("T{index}").into();
            mail["hasAttachments"] = true.into();
        });
        if index < 2 {
            let sent = microsoft.mail("sentitems", "Re: Invoice", ago * day - 3_600);
            microsoft.change_mail(&sent, |mail| {
                mail["conversationId"] = format!("T{index}").into();
            });
        }
    }
    let place = Place::Mail {
        mailbox: Box::new(Mailbox {
            account,
            ..Mailbox::default()
        }),
        sent: String::new(),
    };
    let stop = AtomicBool::new(false);
    // The stand-in counts from the time of this computer.
    let looked = look_at(&db, place, false, &stop, Now::real(), None)
        .await
        .unwrap();
    let task = &looked.state.tasks[0];
    let seen = task.task.seen.as_ref().unwrap();
    assert_eq!(
        (seen.count, seen.answered, seen.soon),
        (4, Some(2), Some(2))
    );
    assert_eq!(seen.attached, Some(4));
    assert_eq!(task.task.topic.as_deref(), Some("invoice"));
    assert!(microsoft.methods().iter().all(|method| method == "GET"));
}

#[tokio::test]
async fn answers_stay_when_somebody_looks_again() {
    let (db, dir) = (database(), office());
    let place = json!({"source": "folder", "path": dir.path("")});
    let looked = look(&db, place.clone(), true).await.unwrap();
    let id = looked.state.tasks[0].id.clone();
    let change =
        |change: Value| db.change_advisor(serde_json::from_value(change).unwrap(), now().utc);
    let answers = |minutes: u32| json!({"minutes": minutes, "same": "same", "who": "me", "unknown": ["minutes", "times"]});
    // At most 29 minutes a month: three months do not give back the 90 minutes.
    change(json!({"kind": "answers", "task": id, "answers": answers(12)})).unwrap();
    let state = state_at(&db, now().utc).unwrap();
    let found = &state.tasks[0].opportunity;
    assert_eq!(found.month, Some(Span { low: 11, high: 29 }));
    assert_eq!(found.against, [Against::PaidBackLate]);
    assert_eq!(found.verdict, Verdict::Maybe);

    change(json!({"kind": "answers", "task": id, "answers": answers(20)})).unwrap();
    let state = state_at(&db, now().utc).unwrap();
    let task = &state.tasks[0];
    assert_eq!(task.task.answers.unknown, [Unknown::Times]);
    assert_eq!(task.opportunity.minutes.from, Origin::You);
    assert_eq!(task.opportunity.verdict, Verdict::Try);
    assert!(state.questions.is_empty(), "{:?}", state.questions);
    assert_eq!(state.total.count, 1);
    let again = look(&db, place, false).await.unwrap();
    assert_eq!(again.state.tasks[0].task.answers, task.task.answers);
    // This time the person did not want the list.
    assert!(db.advisor_evidence(&id).unwrap().is_empty());

    for wrong in [
        json!({"kind": "answers", "task": id, "answers": {"minutes": 0}}),
        json!({"kind": "answers", "task": id, "answers": {"times": {"count": 0, "per": "day"}}}),
        json!({"kind": "answers", "task": "folder-none", "answers": {}}),
        json!({"kind": "follow", "task": id, "workflowId": "none"}),
    ] {
        assert!(change(wrong.clone()).is_err(), "{wrong}");
    }
    change(json!({"kind": "answers", "task": id, "answers": {"leave": true}})).unwrap();
    let state = state_at(&db, now().utc).unwrap();
    assert_eq!(state.tasks[0].opportunity.verdict, Verdict::Leave);
    change(json!({"kind": "remove", "task": id})).unwrap();
    assert!(state_at(&db, now().utc).unwrap().tasks.is_empty());
}

#[tokio::test]
async fn a_followed_workflow_shows_when_the_estimate_was_wrong() {
    let (db, dir) = (database(), office());
    let place = json!({"source": "folder", "path": dir.path("")});
    let looked = look(&db, place.clone(), false).await.unwrap();
    let id = looked.state.tasks[0].id.clone();
    let begun = at("2026-12-24T12:00:00Z");
    let change = |change: Value, now: DateTime<Utc>| {
        db.change_advisor(serde_json::from_value(change).unwrap(), now)
            .unwrap();
    };
    change(
        json!({"kind": "answers", "task": id, "answers": {"minutes": 30}}),
        begun,
    );
    change(
        json!({"kind": "tried", "task": id}),
        at("2026-01-01T00:00:00Z"),
    );
    let wf = workflow(
        "filing",
        json!([{"id": "file", "type": "agent"}]),
        json!([]),
    );
    db.upsert_workflow(&wf).unwrap();
    // A workflow that was made after the next step is offered, not assumed.
    let state = state_at(&db, begun).unwrap();
    assert_eq!(state.tasks[0].maybe.as_ref().unwrap().workflow_id, "filing");
    assert!(state.tasks[0].following.is_none());
    change(
        json!({"kind": "follow", "task": id, "workflowId": "filing"}),
        begun,
    );
    let after = |days: i64| state_at(&db, begun + Duration::days(days)).unwrap();
    let following = |state: &State| state.tasks[0].following.clone().unwrap();
    assert_eq!(following(&after(3)).compared.outcome, Outcome::Early);
    for index in 0..6_i64 {
        let line = [("file", "succeeded", 0, 60_000, paid(0.0))];
        let began = begun + Duration::days(1 + index * 4);
        Past::of(&db, &wf).run(&format!("f-{index}"), "succeeded", began, &line);
    }
    let state = after(30);
    let one = following(&state);
    assert_eq!((one.since.finished, one.since.days), (6, 30));
    assert_eq!(one.name.as_deref(), Some("filing"));
    let estimate = state.tasks[0]
        .task
        .followed
        .as_ref()
        .unwrap()
        .estimate
        .unwrap();
    // 6 times 30 minutes without anybody looking is more than was expected.
    assert!(
        one.compared.month.unwrap() > estimate.high,
        "{one:?} {estimate:?}"
    );
    assert_eq!(one.compared.outcome, Outcome::More);
    // It is counted there now, not once more as something that could be.
    assert_eq!(state.total.count, 0);
    // A new look does not take it away, even when the files are gone.
    std::fs::remove_dir_all(dir.0.join("in")).unwrap();
    let looked = look(&db, place, false).await.unwrap();
    assert_eq!(looked.state.tasks.len(), 1);
    db.delete_workflow("filing").unwrap();
    assert_eq!(following(&after(31)).name, None);
    change(json!({"kind": "unfollow", "task": id}), begun);
    assert!(after(31).tasks[0].following.is_none());
}

#[tokio::test]
async fn forgetting_leaves_nothing_in_any_file() {
    let dir = Dir::new();
    let place = Dir::new();
    for day in MONDAYS {
        place.file(&format!("Zebrafinch {day}.pdf"), "x", day);
    }
    let path = dir.0.join("app.db");
    let db = SqliteDb::open(&path).unwrap();
    let folder = json!({"source": "folder", "path": place.path("")});
    look(&db, folder, true).await.unwrap();
    let numbers = serde_json::to_value(Numbers::default()).unwrap();
    let change = json!({"kind": "numbers", "numbers": numbers});
    db.change_advisor(serde_json::from_value(change).unwrap(), now().utc)
        .unwrap();
    let holds = || {
        let files = dir.everything();
        let has = |bytes: &[u8]| bytes.windows(10).any(|part| part == b"Zebrafinch");
        files.iter().any(|(_, bytes, _)| has(bytes))
    };
    assert!(holds());

    // No copy that somebody saves holds any of it.
    let elsewhere = Dir::new();
    let copy = elsewhere.0.join("copy.orchevia-backup");
    crate::backup::save(&path, &copy, "1.2.0").unwrap();
    let bytes = std::fs::read(&copy).unwrap();
    assert!(!bytes.windows(10).any(|part| part == b"Zebrafinch"));
    std::fs::remove_file(&copy).unwrap();

    db.forget_advisor().unwrap();
    let state = state(&db).unwrap();
    assert!(state.tasks.is_empty() && state.looks.is_empty() && !state.own_numbers);
    assert_eq!(everything_kept(&db), "");
    assert!(!holds());
}

#[test]
fn assumptions_are_the_persons_own() {
    let db = database();
    let change = |numbers: Value| {
        let change = json!({"kind": "numbers", "numbers": numbers});
        db.change_advisor(serde_json::from_value(change).unwrap(), now().utc)
    };
    let mut numbers = serde_json::to_value(Numbers::default()).unwrap();
    numbers["byAi"] = json!({"low": 10, "high": 20});
    change(numbers.clone()).unwrap();
    let kept = state(&db).unwrap();
    assert!(kept.own_numbers);
    assert_eq!(kept.numbers.by_ai, Range { low: 10, high: 20 });
    for wrong in [
        json!({"low": 30, "high": 20}),
        json!({"low": 0, "high": 100}),
    ] {
        numbers["byAi"] = wrong;
        assert!(change(numbers.clone()).is_err());
    }
    change(Value::Null).unwrap();
    let kept = state(&db).unwrap();
    assert!(!kept.own_numbers && kept.numbers == Numbers::default());
}

/// `src/lib/advisor.test.ts` checks the same cases.
#[test]
fn the_same_answers_give_the_same_numbers_in_both() {
    let file = shared();
    assert_eq!(
        file["numbers"],
        serde_json::to_value(Numbers::default()).unwrap()
    );
    let check = |at: &str, found: Value| same(&found, file.pointer(at).unwrap(), at);
    let measured =
        |value: &Value| -> Option<Measured> { (!value.is_null()).then(|| read_as(value)) };
    let assessed = |case: &Value| {
        let known = &case["known"];
        let (all, own) = (measured(&known["measured"]), measured(&known["own"]));
        let numbers = &known["numbers"];
        assess(
            &read_as(&case["task"]),
            &Known {
                numbers: if numbers.is_null() {
                    Numbers::default()
                } else {
                    read_as(numbers)
                },
                measured: all.as_ref(),
                own: own.as_ref(),
                by_hand: known["byHand"].as_u64().map(|minutes| minutes as u32),
                look_minutes: known["lookMinutes"].as_f64(),
                elsewhere: known["elsewhere"] == true,
            },
        )
    };
    let cases = file["assess"].as_array().unwrap();
    let mut all: Vec<(String, Task, Opportunity)> = Vec::new();
    for (index, case) in cases.iter().enumerate() {
        let found = assessed(case);
        check(
            &format!("/assess/{index}/gives"),
            serde_json::to_value(&found).unwrap(),
        );
        all.push((
            case["name"].as_str().unwrap().into(),
            read_as(&case["task"]),
            found,
        ));
    }
    let asked = questions(
        all.iter()
            .map(|(id, task, found)| (id.as_str(), task, found)),
    );
    check("/questions", serde_json::to_value(asked).unwrap());
    let sum = total(all.iter().map(|(_, task, found)| (task, found)));
    check("/total", serde_json::to_value(sum).unwrap());
    for (index, case) in file["compare"].as_array().unwrap().iter().enumerate() {
        let estimate = (!case["estimate"].is_null()).then(|| read_as(&case["estimate"]));
        let found = compare(estimate, &read_as(&case["since"]));
        check(
            &format!("/compare/{index}/gives"),
            serde_json::to_value(found).unwrap(),
        );
    }
    for (index, case) in file["split"].as_array().unwrap().iter().enumerate() {
        let found = split(case["text"].as_str().unwrap()).unwrap();
        check(
            &format!("/split/{index}/gives"),
            serde_json::to_value(found).unwrap(),
        );
    }
    for (index, case) in file["topics"].as_array().unwrap().iter().enumerate() {
        let words = catalog::words_of(case["text"].as_str().unwrap());
        check(
            &format!("/topics/{index}/gives"),
            json!(Catalog::get().topic_of(&words)),
        );
    }
}
