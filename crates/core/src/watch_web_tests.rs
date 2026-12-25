//! Feeds, pages, mails and other workflows, against small servers on this
//! computer.

use super::*;
use crate::mailbox::tests::{Server, INVOICE};
use crate::watch_poll::tests::{workflow_reading, Bench};
use std::io::{Read, Write};
use std::sync::Mutex;

type Hook = Box<dyn FnOnce() + Send>;

/// A web site that shows what it is told to.
#[derive(Clone)]
pub(crate) struct Site {
    pub address: String,
    shows: Arc<Mutex<String>>,
    asked: Arc<Mutex<usize>>,
    /// Done once, while somebody waits for the page.
    when: Arc<Mutex<Option<Hook>>>,
}

impl Site {
    pub fn new(shows: String) -> Self {
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let site = Self {
            address: format!("http://{}/", listener.local_addr().unwrap()),
            shows: Arc::new(Mutex::new(shows)),
            asked: Arc::default(),
            when: Arc::default(),
        };
        let own = site.clone();
        std::thread::spawn(move || {
            for mut stream in listener.incoming().flatten() {
                let _ = stream.read(&mut [0u8; 4096]);
                *own.asked.lock().unwrap() += 1;
                let hook = own.when.lock().unwrap().take();
                if let Some(hook) = hook {
                    hook();
                }
                let body = own.shows.lock().unwrap().clone();
                let kind = if body.starts_with("<rss") {
                    "application/rss+xml"
                } else {
                    "text/html"
                };
                let head = format!(
                    "HTTP/1.1 200 OK\r\nConnection: close\r\nContent-Type: {kind}\r\nContent-Length: {}\r\n\r\n",
                    body.len()
                );
                let _ = stream.write_all((head + &body).as_bytes());
            }
        });
        site
    }

    pub fn show(&self, text: String) {
        *self.shows.lock().unwrap() = text;
    }

    fn asked(&self) -> usize {
        *self.asked.lock().unwrap()
    }
}

/// Entries with the newest first, each from its own hour.
pub(crate) fn feed(titles: &[&str]) -> String {
    let items: String = titles
        .iter()
        .enumerate()
        .map(|(at, title)| {
            let date = (Utc::now() - chrono::Duration::hours(at as i64)).to_rfc2822();
            format!(
                "<item><title>{title}</title><link>https://a.example/{}?utm_source=rss</link><pubDate>{date}</pubDate><description>About {title}</description></item>",
                title.replace(' ', "-")
            )
        })
        .collect();
    format!("<rss version=\"2.0\"><channel><title>News</title>{items}</channel></rss>")
}

fn page(lines: &[&str]) -> String {
    format!("<html><body><p>{}</p></body></html>", lines.join("</p><p>"))
}

/// Any watcher that looks at a site.
fn on(site: &Site) -> impl FnOnce(&mut Watcher) + '_ {
    |watcher| {
        watcher.address = Some(site.address.clone());
        watcher.repo_dir.clear();
    }
}

#[tokio::test]
async fn a_new_entry_starts_one_run_and_never_a_second() {
    let site = Site::new(feed(&["Two", "One"]));
    let bench = Bench::new(WatcherKind::NewEntry, "entryTitle", on(&site));
    assert!(bench.check().await.contains("2 entries already known"));
    assert!(bench.started().is_empty());
    site.show(feed(&["Four", "Three", "Two", "One"]));
    let said = bench.check().await;
    // One run at a time, the oldest first.
    assert_eq!(bench.values("entryTitle"), ["Three"], "{said}");
    assert!(bench.watcher().more, "{said}");
    let first = &bench.started()[0];
    assert_eq!(first["entryUrl"], "https://a.example/Three");
    assert_eq!(first["entryText"], "About Three");
    assert!(!first.contains_key("repoDir"));
    bench.finished_long_ago("run-1");
    bench.check().await;
    assert_eq!(bench.values("entryTitle"), ["Three", "Four"]);
    bench.finished_long_ago("run-2");
    assert!(bench.check().await.contains("no new entries"));
    assert_eq!(bench.started().len(), 2);
    assert!(!bench.watcher().more);
}

#[tokio::test]
async fn what_waits_does_not_ask_the_site_again() {
    let site = Site::new(feed(&["One"]));
    let bench = Bench::new(WatcherKind::NewEntry, "entryTitle", on(&site));
    bench.check().await;
    site.show(feed(&["Three", "Two", "One"]));
    bench.check().await;
    let asked = site.asked();
    assert_eq!(bench.watcher().interval_secs(), 30);
    // Still busy, then free: the site was read a moment ago.
    bench.check().await;
    bench.finished_long_ago("run-1");
    bench.check().await;
    assert_eq!(bench.values("entryTitle"), ["Two", "Three"]);
    assert_eq!(site.asked(), asked);
    assert_eq!(bench.watcher().interval_secs(), 300);
}

#[tokio::test]
async fn words_and_lists_of_entries() {
    let site = Site::new(feed(&["One"]));
    let bench = Bench::new(WatcherKind::NewEntry, "entries", |watcher| {
        on(&site)(watcher);
        watcher.words = Some("rust, café".into());
    });
    bench.check().await;
    site.show(feed(&["Le CAFÉ", "Other", "Rust 2", "One"]));
    bench.check().await;
    let all: serde_json::Value = serde_json::from_str(&bench.started()[0]["entries"]).unwrap();
    assert_eq!(all.as_array().unwrap().len(), 2);
    assert_eq!(all[0]["title"], "Rust 2");
    assert_eq!(all[1]["url"], "https://a.example/Le-CAF%C3%89");
}

#[tokio::test]
async fn the_newest_entry_can_start_a_run_at_once() {
    let site = Site::new(feed(&["Two", "One"]));
    let bench = Bench::new(WatcherKind::NewEntry, "entryTitle", |watcher| {
        on(&site)(watcher);
        watcher.start_with_newest = true;
    });
    bench.check().await;
    assert_eq!(bench.values("entryTitle"), ["Two"]);
    // Only the first check does so.
    assert!(!bench.watcher().start_with_newest);
}

#[tokio::test]
async fn an_old_entry_with_a_new_name_is_not_news() {
    let entry = |id: &str, days: i64| {
        let date = (Utc::now() - chrono::Duration::days(days)).to_rfc2822();
        format!("<rss version=\"2.0\"><channel><item><title>One</title><guid>{id}</guid><pubDate>{date}</pubDate></item></channel></rss>")
    };
    let site = Site::new(entry("a", 30));
    let bench = Bench::new(WatcherKind::NewEntry, "entryTitle", on(&site));
    bench.check().await;
    site.show(entry("b", 30));
    bench.check().await;
    assert!(bench.started().is_empty());
    site.show(entry("c", 0));
    bench.check().await;
    assert_eq!(bench.started().len(), 1);
}

#[tokio::test]
async fn a_link_into_the_own_network_is_left_out() {
    let entry = Entry {
        title: "Router".into(),
        link: "http://192.168.1.1/reboot".into(),
        ..Entry::default()
    };
    assert_eq!(found(&entry, false).url, "");
    assert_eq!(found(&entry, true).url, "http://192.168.1.1/reboot");
}

#[tokio::test]
async fn new_text_on_a_page_starts_a_run() {
    let site = Site::new(page(&["Rooms", "Room 1: 80 euros"]));
    let bench = Bench::new(WatcherKind::PageChanged, "pageChanges", on(&site));
    assert!(bench.check().await.contains("2 lines of text"));
    assert!(bench.check().await.contains("no new text"));
    site.show(page(&["Rooms", "Room 1: 70 euros"]));
    bench.check().await;
    assert_eq!(bench.values("pageChanges"), ["Room 1: 70 euros"]);
    assert_eq!(bench.started()[0]["pageUrl"], site.address);
    bench.finished_long_ago("run-1");
    // Something that went away is nothing to read.
    site.show(page(&["Rooms"]));
    assert!(bench.check().await.contains("no new text"));
    // An error page for a moment is not news, and the way back is not either.
    site.show(page(&["Out of order"]));
    assert!(bench.check().await.contains("completely different"));
    site.show(page(&["Rooms"]));
    bench.check().await;
    assert_eq!(bench.started().len(), 1);
    // Two errors in a row are two errors, not one new page.
    site.show(page(&["Out of order"]));
    bench.check().await;
    site.show(page(&["Too many visitors"]));
    assert!(bench.check().await.contains("completely different"));
    site.show(page(&["Rooms"]));
    bench.check().await;
    assert_eq!(bench.started().len(), 1);
    // A new page that stays is news.
    site.show(page(&["Welcome to the new site", "Visitor 1"]));
    bench.check().await;
    site.show(page(&["Welcome to the new site", "Visitor 2"]));
    bench.check().await;
    assert_eq!(bench.started().len(), 2);
}

#[tokio::test]
async fn a_restless_page_says_so_once() {
    let site = Site::new(page(&["Clock", "0"]));
    let bench = Bench::new(WatcherKind::PageChanged, "pageChanges", on(&site));
    bench.check().await;
    for minute in 1..8 {
        site.show(page(&["Clock", &format!("Now {minute}")]));
        bench.check().await;
        bench.finished_long_ago(&format!("run-{}", bench.started().len()));
    }
    let told = bench.inbox();
    let told = told.iter().filter(|text| text.contains("add words"));
    assert_eq!(told.count(), 1);
    // With words, only what holds one of them counts.
    bench.save(|watcher| watcher.words = Some("sold out".into()));
    bench.check().await;
    let before = bench.started().len();
    site.show(page(&["Clock", "Now 9"]));
    bench.check().await;
    assert_eq!(bench.started().len(), before);
    site.show(page(&["Clock", "Now 10", "Sold out!"]));
    bench.check().await;
    assert_eq!(bench.values("pageChanges").last().unwrap(), "Sold out!");
}

fn mail_bench(name: &str, input: &str, folder: bool) -> (Server, Bench) {
    let db = crate::db::SqliteDb::open_in_memory().unwrap();
    let (server, mailbox) = Server::start(&db, name);
    let bench = Bench::new(WatcherKind::NewMail, input, |watcher| {
        watcher.mailbox = Some(mailbox);
        if !folder {
            watcher.repo_dir.clear();
        }
    });
    (server, bench)
}

#[tokio::test]
async fn a_new_mail_starts_a_run_with_its_files() {
    let (server, bench) = mail_bench("invoices", "mailFiles", true);
    server.add(4, "From: old@example.com\nSubject: Old\n\nOld");
    assert!(bench.check().await.contains("first check done"));
    server.add(5, INVOICE);
    let said = bench.check().await;
    let run = &bench.started()[0];
    assert_eq!(
        run["mailFrom"], "Anna Example (anna@shop.example)",
        "{said}"
    );
    assert_eq!(run["mailSubject"], "Invoice 17 – café");
    // What looks like a variable is not one.
    assert!(run["mailText"].starts_with("Hello,\nplease pay { {input.all}"));
    let files: Vec<String> = serde_json::from_str(&run["mailFiles"]).unwrap();
    assert_eq!(files.len(), 1);
    assert!(files[0].ends_with("watched/invoice 17.pdf"), "{files:?}");
    assert_eq!(std::fs::read(&files[0]).unwrap(), b"PDF");
    assert!(bench
        .inbox()
        .iter()
        .any(|text| text.contains("look.pdf.exe")));
    bench.finished_long_ago("run-1");
    assert!(bench.check().await.contains("no new mails"));
    assert_eq!(bench.started().len(), 1);
}

#[tokio::test]
async fn mails_wait_for_their_turn_and_words_choose() {
    let (server, bench) = mail_bench("turns", "mailSubject", false);
    bench.save(|watcher| watcher.words = Some("order, ben@".into()));
    bench.check().await;
    server.add(1, "From: a@example.com\nSubject: Order 1\n\n");
    server.add(2, "From: a@example.com\nSubject: Hello\n\nmy order");
    server.add(3, "From: Ben <ben@example.com>\nSubject:\n\nx");
    bench.check().await;
    assert_eq!(bench.values("mailSubject"), ["Order 1"]);
    assert_eq!(bench.started()[0]["mailText"], "(no text)");
    assert_eq!(bench.started()[0]["mailFiles"], "[]");
    assert!(bench.watcher().more);
    bench.finished_long_ago("run-1");
    bench.check().await;
    assert_eq!(bench.values("mailSubject"), ["Order 1", "(no subject)"]);
}

#[tokio::test]
async fn a_mail_that_the_workflow_sent_starts_nothing() {
    let (server, bench) = mail_bench("own", "mailText", false);
    bench.check().await;
    // Sent to oneself by hand, long before any run.
    server.add(1, "From: me@example.com\nSubject: Note\n\nHi");
    bench.check().await;
    assert_eq!(bench.started().len(), 1);
}

#[tokio::test]
async fn a_mailbox_that_counts_again_starts_nothing_old() {
    let (server, bench) = mail_bench("again", "mailText", false);
    server.add(8, "From: a@example.com\nSubject: A\n\nA");
    bench.check().await;
    *server.mails.lock().unwrap() = Vec::new();
    server.add(1, "From: a@example.com\nSubject: A\n\nA");
    server
        .validity
        .store(8, std::sync::atomic::Ordering::SeqCst);
    bench.check().await;
    assert!(bench.started().is_empty());
    server.add(2, "From: a@example.com\nSubject: B\n\nB");
    bench.check().await;
    assert_eq!(bench.values("mailText"), ["B"]);
}

#[tokio::test]
async fn a_run_that_cannot_start_leaves_no_files_and_keeps_the_mail() {
    let (server, bench) = mail_bench("refuse", "mailText", true);
    bench.check().await;
    server.add(1, INVOICE);
    bench.refuse(true);
    let said = bench.check().await;
    assert!(said.contains("refused"), "{said}");
    let left = std::fs::read_dir(bench.dir.path().join("watched")).unwrap();
    assert_eq!(left.count(), 0);
    bench.refuse(false);
    bench.check().await;
    assert_eq!(bench.started().len(), 1);
}

/// Change the watcher from outside, as a person does while it looks.
fn change(bench: &Bench, edit: impl FnOnce(&mut Watcher) + Send + 'static) -> Hook {
    let db = Arc::clone(&bench.db);
    Box::new(move || {
        let previous = db.get_watcher("w").unwrap().unwrap();
        let mut next = previous.clone();
        edit(&mut next);
        next.prepare_save(Some(&previous));
        db.upsert_watcher(&next).unwrap();
    })
}

#[tokio::test]
async fn a_new_name_during_the_first_look_starts_nothing_twice() {
    let site = Site::new(feed(&["Two", "One"]));
    let bench = Bench::new(WatcherKind::NewEntry, "entryTitle", |watcher| {
        on(&site)(watcher);
        watcher.start_with_newest = true;
    });
    *site.when.lock().unwrap() = Some(change(&bench, |watcher| watcher.name = "Better".into()));
    bench.check().await;
    assert_eq!(bench.values("entryTitle"), ["Two"]);
    assert_eq!(bench.watcher().name, "Better");
    assert!(!bench.watcher().start_with_newest);
    bench.finished_long_ago("run-1");
    let said = bench.check().await;
    assert!(said.contains("no new entries"), "{said}");
    assert_eq!(bench.started().len(), 1);
}

#[tokio::test]
async fn a_mailbox_that_changed_meanwhile_starts_nothing() {
    let (server, bench) = mail_bench("moved", "mailText", true);
    bench.check().await;
    server.add(1, INVOICE);
    *server.when.lock().unwrap() = Some((
        "BODY.PEEK[])",
        change(&bench, |watcher| {
            watcher.mailbox.as_mut().unwrap().folder = "Other".into();
        }),
    ));
    bench.check().await;
    assert!(server.when.lock().unwrap().is_none(), "the mail was read");
    assert!(bench.started().is_empty());
    let left = std::fs::read_dir(bench.dir.path().join("watched")).unwrap();
    assert_eq!(left.count(), 0);
}

/// Only what comes during the pause is no news. What was found before it and
/// had no free place yet still gets its run.
#[tokio::test]
async fn an_entry_that_waited_before_a_pause_still_starts_a_run() {
    let site = Site::new(feed(&["One"]));
    let bench = Bench::new(WatcherKind::NewEntry, "entryTitle", on(&site));
    bench.check().await;
    site.show(feed(&["Two", "One"]));
    bench.refuse(true);
    bench.check().await;
    bench.refuse(false);
    bench.save(|watcher| watcher.enabled = false);
    // The site takes the one that waits away, and brings it back later.
    site.show(feed(&["Three", "One"]));
    bench.save(|watcher| watcher.enabled = true);
    bench.check().await;
    bench.check().await;
    assert_eq!(bench.values("entryTitle"), ["Two"]);
    bench.finished_long_ago("run-1");
    site.show(feed(&["Two", "Three", "One"]));
    bench.check().await;
    assert_eq!(bench.values("entryTitle"), ["Two"]);
}

/// Some sites leave an entry out for a while.
#[tokio::test]
async fn an_entry_that_comes_back_after_a_pause_is_no_news() {
    let site = Site::new(feed(&["One"]));
    let bench = Bench::new(WatcherKind::NewEntry, "entryTitle", on(&site));
    bench.check().await;
    site.show(feed(&["Two", "One"]));
    bench.check().await;
    assert_eq!(bench.values("entryTitle"), ["Two"]);
    bench.finished_long_ago("run-1");
    bench.check().await;
    bench.save(|watcher| watcher.enabled = false);
    site.show(feed(&["One"]));
    bench.save(|watcher| watcher.enabled = true);
    bench.check().await;
    site.show(feed(&["Three", "Two", "One"]));
    bench.check().await;
    bench.finished_long_ago("run-2");
    bench.check().await;
    assert_eq!(bench.values("entryTitle"), ["Two", "Three"]);
}

#[tokio::test]
async fn the_newest_one_starts_once_when_a_pause_comes_after_a_refusal() {
    let site = Site::new(feed(&["Two", "One"]));
    let bench = Bench::new(WatcherKind::NewEntry, "entryTitle", |watcher| {
        on(&site)(watcher);
        watcher.start_with_newest = true;
    });
    bench.refuse(true);
    bench.check().await;
    bench.refuse(false);
    bench.save(|watcher| watcher.enabled = false);
    bench.save(|watcher| watcher.enabled = true);
    bench.check().await;
    bench.check().await;
    assert_eq!(bench.started().len(), 1);
    bench.finished_long_ago("run-1");
    bench.check().await;
    bench.check().await;
    assert_eq!(bench.values("entryTitle"), ["Two"]);
}

#[tokio::test]
async fn an_event_survives_the_end_of_the_app() {
    let site = Site::new(feed(&["One"]));
    let bench = Bench::new(WatcherKind::NewEntry, "entryTitle", on(&site));
    bench.check().await;
    site.show(feed(&["Two", "One"]));
    bench.refuse(true);
    bench.check().await;
    let key = |name| crate::scheduler::watcher_setting_key(&bench.watcher(), name);
    let read = |name| -> serde_json::Value {
        serde_json::from_str(&bench.db.get_setting(&key(name)).unwrap().unwrap()).unwrap()
    };
    // The app ended after it wrote down that the entry is handled.
    let before = read("state");
    assert_eq!(before["waiting"].as_array().unwrap().len(), 1);
    let mut claimed = before.clone();
    claimed["waiting"] = serde_json::json!([]);
    let end = |id: &str| {
        let dispatch = serde_json::json!({"id": id, "before": before});
        bench
            .db
            .set_setting(&key("state"), &claimed.to_string())
            .unwrap();
        bench
            .db
            .set_setting(&key("dispatch"), &dispatch.to_string())
            .unwrap();
    };
    end("event-1");
    bench.refuse(false);
    bench.check().await;
    assert_eq!(bench.values("entryTitle"), ["Two"]);
    assert_eq!(bench.db.get_setting(&key("dispatch")).unwrap(), None);
    // The same, but its run had begun. It is found however many came after it.
    end("event-1");
    bench.db.note_event("run-1", "event-1");
    bench.db.finish_run("run-1", RunStatus::Succeeded).unwrap();
    for later in 0..120 {
        let (id, workflow) = (format!("later-{later}"), bench.watcher().workflow_id);
        bench
            .db
            .create_run(&id, &workflow, &Default::default())
            .unwrap();
        bench.db.finish_run(&id, RunStatus::Succeeded).unwrap();
    }
    bench.check().await;
    bench.check().await;
    assert_eq!(bench.started().len(), 1);
    // Also when somebody deleted the run before the next check.
    end("event-1");
    assert!(bench.db.delete_run("run-1").unwrap());
    bench.db.clear_finished_runs().unwrap();
    bench.check().await;
    bench.check().await;
    assert_eq!(bench.started().len(), 1);
    // The run that is there was for an earlier event with the same words.
    end("event-2");
    bench.check().await;
    assert_eq!(bench.started().len(), 2);
}

#[tokio::test]
async fn the_same_entry_twice_in_a_list_is_one_entry() {
    let site = Site::new(feed(&["One"]));
    let bench = Bench::new(WatcherKind::NewEntry, "entries", on(&site));
    bench.check().await;
    site.show(feed(&["Two", "Two", "One"]));
    bench.check().await;
    let all: serde_json::Value = serde_json::from_str(&bench.started()[0]["entries"]).unwrap();
    assert_eq!(all.as_array().unwrap().len(), 1);
}

#[tokio::test]
async fn a_flood_of_entries_is_told_and_the_newest_count() {
    let site = Site::new(feed(&["Old"]));
    let bench = Bench::new(WatcherKind::NewEntry, "entryTitle", on(&site));
    bench.check().await;
    let many: Vec<String> = (0..30).map(|number| format!("Entry {number}")).collect();
    let titles: Vec<&str> = many.iter().map(String::as_str).collect();
    site.show(feed(&titles));
    bench.check().await;
    // The newest twenty, the oldest of these first.
    assert_eq!(bench.values("entryTitle"), ["Entry 19"]);
    assert!(bench
        .inbox()
        .iter()
        .any(|text| text.contains("30 new entries at once")));
}

#[test]
fn a_long_list_of_entries_stays_a_list() {
    let all: Vec<Found> = (0..15)
        .map(|number| Found {
            title: format!("Entry {number}"),
            url: format!("https://a.example/{}", "x".repeat(1_800)),
            text: "{{{ }}}".repeat(100),
            ..Found::default()
        })
        .collect();
    let mut left = &all[..];
    let mut seen = 0;
    while !left.is_empty() {
        let (text, taken) = listed(left).unwrap();
        assert!(crate::watch::safe_event_value("entries", &text));
        let list: Vec<serde_json::Value> = serde_json::from_str(&text).unwrap();
        assert_eq!(list.len(), taken);
        assert_eq!(list[0]["title"], format!("Entry {seen}"));
        seen += taken;
        left = &left[taken..];
    }
    assert_eq!(seen, 15);
}

#[test]
fn much_new_text_of_a_page_becomes_several_runs() {
    let line = "word ".repeat(1_500);
    let lines = vec![line.as_str(); 8];
    let mut parts = Vec::new();
    assert!(add_lines(&mut parts, &lines, MAX_PARTS));
    assert_eq!(parts.len(), 4);
    for part in &parts {
        assert!(crate::watch::safe_event_value("pageChanges", part));
    }
    // What does not fit any more is told.
    assert!(!add_lines(&mut parts, &lines, MAX_PARTS));
    assert_eq!(parts.len(), MAX_PARTS);
}

#[tokio::test]
async fn many_mails_wait_on_the_server() {
    let (server, bench) = mail_bench("many", "mailSubject", false);
    bench.check().await;
    for number in 1..=260 {
        server.add(
            number,
            &format!("From: a@example.com\nSubject: Mail {number}\n\nx"),
        );
    }
    bench.check().await;
    let state: MailState = Scheduler::new(Arc::clone(&bench.db))
        .watch_state(&bench.watcher())
        .unwrap()
        .unwrap();
    assert!(
        state.behind && state.waiting.len() <= MAX_QUEUE,
        "{}",
        state.waiting.len()
    );
    // None of them is skipped.
    assert_eq!(state.last, 100);
    assert_eq!(state.waiting[0].subject, "Mail 2");
    assert_eq!(bench.values("mailSubject"), ["Mail 1"]);
    bench.finished_long_ago("run-1");
    bench.check().await;
    assert_eq!(bench.values("mailSubject"), ["Mail 1", "Mail 2"]);
}

#[tokio::test]
async fn the_newest_mail_is_found_across_gaps() {
    let (server, bench) = mail_bench("gaps", "mailSubject", false);
    server.add(3, "From: a@example.com\nSubject: First order\n\nx");
    server.add(45, "From: a@example.com\nSubject: Second order\n\nx");
    server.add(90, "From: a@example.com\nSubject: Hello\n\nx");
    bench.save(|watcher| {
        watcher.words = Some("order".into());
        watcher.start_with_newest = true;
    });
    bench.check().await;
    assert_eq!(bench.values("mailSubject"), ["Second order"]);
    // The later one is known, and does not come up again.
    bench.finished_long_ago("run-1");
    bench.check().await;
    assert_eq!(bench.started().len(), 1);
}

#[tokio::test]
async fn mails_that_cause_the_next_one_slow_down() {
    let (server, bench) = mail_bench("circle", "mailText", false);
    bench.check().await;
    *server.date.lock().unwrap() = Utc::now().format("%d-%b-%Y %H:%M:%S +0000").to_string();
    for number in 1..=30_u32 {
        server.add(number, "From: robot@example.com\nSubject: Done\n\nx");
        bench.check().await;
        let runs = bench.started().len();
        bench.finish(&format!("run-{runs}"));
    }
    let runs = bench.started().len();
    assert!((MAX_IN_A_ROW..=MAX_IN_A_ROW + 1).contains(&runs), "{runs}");
    let told = bench.inbox();
    let told = told.iter().filter(|text| text.contains("times in a row"));
    assert_eq!(told.count(), 1);
}

// -- Other workflows ---------------------------------------------------------------

fn add_workflow(bench: &Bench, id: &str) {
    let mut workflow = workflow_reading("x");
    workflow.id = id.into();
    workflow.name = format!("Workflow {id}");
    bench.db.upsert_workflow(&workflow).unwrap();
}

fn add_run(bench: &Bench, id: &str, workflow: &str, inputs: &[(&str, &str)], end: RunStatus) {
    let inputs = inputs
        .iter()
        .map(|(name, value)| (name.to_string(), value.to_string()))
        .collect();
    bench.db.create_run(id, workflow, &inputs).unwrap();
    bench.db.finish_run(id, end).unwrap();
}

#[tokio::test]
async fn a_failed_workflow_starts_another_one_once() {
    let bench = Bench::new(WatcherKind::WorkflowFailed, "endedResult", |w| {
        w.repo_dir.clear();
    });
    add_workflow(&bench, "a");
    add_run(&bench, "old", "a", &[], RunStatus::Failed);
    bench.check().await;
    add_run(&bench, "fine", "a", &[], RunStatus::Succeeded);
    add_run(&bench, "own", "wf", &[], RunStatus::Failed);
    assert!(bench.check().await.contains("nothing new"));
    add_run(&bench, "bad", "a", &[], RunStatus::Failed);
    bench.check().await;
    let run = &bench.started()[0];
    assert_eq!(run["endedRunId"], "bad");
    assert_eq!(run["endedWorkflow"], "Workflow a");
    bench.finished_long_ago("run-1");
    bench.check().await;
    assert_eq!(bench.started().len(), 1);
}

#[tokio::test]
async fn a_long_run_is_seen_when_it_ends() {
    let bench = Bench::new(WatcherKind::WorkflowFailed, "endedRunId", |w| {
        w.repo_dir.clear();
    });
    add_workflow(&bench, "a");
    let inputs = HashMap::new();
    bench.db.create_run("long", "a", &inputs).unwrap();
    bench.db.move_run_back("long", chrono::Duration::days(3));
    bench.check().await;
    // Hundreds of others begin and end before it does.
    for number in 0..450 {
        add_run(
            &bench,
            &format!("r{number}"),
            "a",
            &[],
            RunStatus::Succeeded,
        );
    }
    bench.db.finish_run("long", RunStatus::Failed).unwrap();
    bench.check().await;
    assert_eq!(bench.values("endedRunId"), ["long"]);
}

#[tokio::test]
async fn more_failures_than_one_page_are_all_seen_once() {
    let bench = Bench::new(WatcherKind::WorkflowFailed, "endedRunId", |w| {
        w.repo_dir.clear();
    });
    add_workflow(&bench, "a");
    bench.check().await;
    for number in 0..RUNS_PAGE + 20 {
        add_run(
            &bench,
            &format!("r{number:03}"),
            "a",
            &[],
            RunStatus::Failed,
        );
    }
    let state = || -> RunState {
        Scheduler::new(Arc::clone(&bench.db))
            .watch_state(&bench.watcher())
            .unwrap()
            .unwrap()
    };
    let mut seen = Vec::new();
    for _ in 0..6 {
        bench.check().await;
        let mut state = state();
        seen.append(&mut state.waiting);
        let key = crate::scheduler::watcher_setting_key(&bench.watcher(), "state");
        let raw = serde_json::to_string(&state).unwrap();
        bench.db.set_setting(&key, &raw).unwrap();
        let runs = bench.started().len();
        bench.finish(&format!("run-{runs}"));
    }
    seen.extend(bench.values("endedRunId"));
    let all = seen.len();
    seen.sort();
    seen.dedup();
    assert_eq!((all, seen.len()), (RUNS_PAGE + 20, RUNS_PAGE + 20));
}

#[tokio::test]
async fn many_failures_before_the_first_check_are_no_news() {
    let bench = Bench::new(WatcherKind::WorkflowFailed, "endedRunId", |w| {
        w.repo_dir.clear();
    });
    add_workflow(&bench, "a");
    for number in 0..RUNS_PAGE + 20 {
        add_run(&bench, &format!("r{number}"), "a", &[], RunStatus::Failed);
    }
    bench.check().await;
    assert!(bench.check().await.contains("nothing new"));
    assert!(bench.started().is_empty());
}

#[tokio::test]
async fn one_workflow_after_another_never_goes_in_circles() {
    let bench = Bench::new(WatcherKind::WorkflowFinished, "endedResult", |w| {
        w.repo_dir.clear();
        w.after_workflow = Some("b".into());
    });
    add_workflow(&bench, "a");
    add_workflow(&bench, "b");
    bench.check().await;
    add_run(&bench, "other", "a", &[], RunStatus::Succeeded);
    // `wf` ran, `a` ran after it, and `b` after that one.
    add_run(&bench, "first", "wf", &[], RunStatus::Succeeded);
    add_run(
        &bench,
        "second",
        "a",
        &[("endedRunId", "first")],
        RunStatus::Succeeded,
    );
    add_run(
        &bench,
        "third",
        "b",
        &[("endedRunId", "second")],
        RunStatus::Succeeded,
    );
    bench.check().await;
    assert!(bench.started().is_empty());
    add_run(&bench, "by-hand", "b", &[], RunStatus::Succeeded);
    bench.check().await;
    assert_eq!(bench.values("endedRunId"), ["by-hand"]);
}

// -- Before it is saved ---------------------------------------------------------------

#[tokio::test]
async fn a_person_sees_first_what_a_watcher_sees() {
    let site = Site::new(feed(&["Two", "One"]));
    let bench = Bench::new(WatcherKind::NewEntry, "entryTitle", on(&site));
    let (db, mut watcher) = (Arc::clone(&bench.db), bench.watcher());
    let seen = look(&db, &watcher).await.unwrap();
    assert_eq!(
        (seen.text.as_str(), seen.items.len()),
        ("Found 2 entries.", 2)
    );
    watcher.words = Some("two".into());
    let seen = look(&db, &watcher).await.unwrap();
    assert_eq!(seen.text, "Found 2 entries, 1 with your words.");
    assert_eq!(seen.items, ["Two"]);
    watcher.address = Some("a.example".into());
    assert!(look(&db, &watcher).await.unwrap_err().contains("https://"));

    let (server, bench) = mail_bench("look", "mailText", false);
    server.add(1, INVOICE);
    let seen = look(&bench.db, &bench.watcher()).await.unwrap();
    assert_eq!(seen.text, "Signed in.");
    assert_eq!(
        seen.items,
        ["Anna Example (anna@shop.example): Invoice 17 – café"]
    );
    assert!(bench.started().is_empty());
}

#[test]
fn a_known_entry_stays_known_while_the_site_shows_it() {
    let mut known: Vec<String> = (0..5).map(|n| n.to_string()).collect();
    remember(&mut known, ["9", "2", "9"].map(String::from).into_iter(), 4);
    assert_eq!(known, ["9", "2", "0", "1"]);
    remember(&mut known, (0..6).map(|n| format!("n{n}")), 4);
    assert_eq!(known.len(), 6);
}
