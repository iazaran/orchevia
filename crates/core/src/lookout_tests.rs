//! Looks at real folders and at a small site on this computer, with the real
//! scheduler and the real engine behind the automations. Each check uses a new
//! scheduler, as after a restart.

use super::*;
use crate::engine::{CancellationRegistry, Engine};
use crate::run_controls::StartEvent;
use crate::scheduler::RunStarter;
use crate::watch_web::tests::{feed, Site as WebSite};
use std::collections::BTreeMap;
use std::path::PathBuf;

/// Starts runs like the app does.
struct Starter {
    db: Arc<SqliteDb>,
    started: Mutex<Vec<(Workflow, String)>>,
}

impl RunStarter for Starter {
    fn start_workflow_run(&self, _: &str, _: &HashMap<String, String>) -> Result<String, String> {
        Err("Only events start runs here.".into())
    }

    fn start_event_run(
        &self,
        id: &str,
        inputs: &HashMap<String, String>,
        event: &StartEvent,
    ) -> Result<String, String> {
        let workflow = self.db.get_workflow(id).unwrap().unwrap().definition;
        crate::scheduler::validate_dispatch_inputs(&self.db, &workflow, inputs)?;
        let run = format!("run-{}", uuid::Uuid::new_v4().simple());
        engine(&self.db)
            .start_for_event(&workflow, &run, inputs, event)
            .map_err(|e| e.to_string())?;
        self.started.lock().unwrap().push((workflow, run.clone()));
        Ok(run)
    }
}

fn engine(db: &Arc<SqliteDb>) -> Engine {
    Engine::new(Arc::clone(db), CancellationRegistry::default())
}

struct App {
    dir: tempfile::TempDir,
    db: Arc<SqliteDb>,
    folder: PathBuf,
}

impl App {
    fn new() -> Self {
        Self::with_folder("Downloads")
    }

    fn with_folder(name: &str) -> Self {
        let dir = tempfile::tempdir().unwrap();
        let folder = dir.path().join(name);
        std::fs::create_dir(&folder).unwrap();
        let db = Arc::new(SqliteDb::open(&dir.path().join("orchevia.db")).unwrap());
        Self { dir, db, folder }
    }

    /// Close Orchevia and open it again.
    fn restart(&mut self) {
        self.db = Arc::new(SqliteDb::open_in_memory().unwrap());
        self.db = Arc::new(SqliteDb::open(&self.dir.path().join("orchevia.db")).unwrap());
    }

    fn write(&self, name: &str, text: &str) {
        let path = self.folder.join(name);
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(path, text).unwrap();
    }

    fn place(&self) -> String {
        self.folder.to_string_lossy().into_owned()
    }

    async fn look(&self) -> Looked {
        look(&self.db, PlaceKind::Folder, &self.place())
            .await
            .unwrap()
    }

    async fn repeat(&self) -> String {
        let made = repeat(&self.db, PlaceKind::Folder, &self.place()).await;
        made.unwrap().watcher_id
    }

    fn watcher(&self, id: &str) -> Watcher {
        self.db.get_watcher(id).unwrap().unwrap()
    }

    /// As the switch in Automations does it.
    fn pause(&self, id: &str) {
        let before = self.watcher(id);
        let mut next = before.clone();
        next.enabled = false;
        next.prepare_save(Some(&before));
        self.db.upsert_watcher(&next).unwrap();
    }

    /// Two checks, a minute apart for the watchers, and their runs.
    async fn wait(&self) {
        for _ in 0..2 {
            for watcher in self.db.list_watchers().unwrap() {
                if let Some(last) = watcher.last_checked_at {
                    let due = Watcher {
                        last_checked_at: Some(last - chrono::Duration::hours(1)),
                        ..watcher.clone()
                    };
                    self.db.upsert_watcher(&due).unwrap();
                }
            }
            self.check().await;
        }
    }

    /// One check of what is due now, and its runs to the end.
    async fn check(&self) {
        let starter = Arc::new(Starter {
            db: Arc::clone(&self.db),
            started: Mutex::default(),
        });
        let object: Arc<dyn RunStarter> = Arc::clone(&starter) as _;
        Scheduler::new(Arc::clone(&self.db))
            .tick_once(&object, Utc::now())
            .await;
        let started = std::mem::take(&mut *starter.started.lock().unwrap());
        for (workflow, run) in started {
            engine(&self.db).execute(workflow, run).await;
        }
    }

    /// What the automation told in the Inbox, the oldest first.
    fn told(&self) -> Vec<String> {
        let mut inbox = self.db.list_notifications(100, false).unwrap();
        inbox.reverse();
        let messages = inbox.into_iter().filter(|entry| entry.kind == "message");
        messages.map(|entry| entry.body).collect()
    }

    /// Everything else that the Inbox says, such as a failure.
    fn complaints(&self) -> Vec<String> {
        let inbox = self.db.list_notifications(100, false).unwrap();
        let others = inbox
            .into_iter()
            .filter(|entry| !["message", "success"].contains(&entry.kind.as_str()));
        others
            .map(|entry| format!("{}: {}", entry.title, entry.body))
            .collect()
    }

    /// Content and time of every file.
    fn originals(&self) -> BTreeMap<PathBuf, (Vec<u8>, std::time::SystemTime)> {
        let mut all = BTreeMap::new();
        for entry in std::fs::read_dir(&self.folder).unwrap().flatten() {
            let meta = entry.metadata().unwrap();
            if meta.is_file() {
                let content = std::fs::read(entry.path()).unwrap();
                all.insert(entry.path(), (content, meta.modified().unwrap()));
            }
        }
        all
    }
}

fn names(items: &[Seen]) -> Vec<&str> {
    let mut names: Vec<&str> = items.iter().map(|item| item.name.as_str()).collect();
    names.sort_unstable();
    names
}

fn lines(told: &str) -> Vec<&str> {
    let mut lines: Vec<&str> = told.lines().collect();
    lines.sort_unstable();
    lines
}

// -- Field tests A1 to A3 --------------------------------------------------------

#[tokio::test]
async fn a1_new_names_in_an_empty_folder_are_shown_and_the_files_stay_as_they_are() {
    let app = App::new();
    let first = app.look().await;
    assert_eq!((first.total, first.since), (0, None));
    assert_eq!(first.name, "Downloads");
    app.write("menu.txt", "Soup 4,50\n");
    app.write("Gäste.csv", "name;nights\nAna;2\n");
    let before = app.originals();
    let second = app.look().await;
    assert_eq!(names(&second.fresh), ["Gäste.csv", "menu.txt"]);
    assert_eq!(second.fresh_count, 2);
    assert_eq!(second.since, Some(first.at));
    assert!(second.fresh.iter().all(|file| !file.new_version));
    let menu = second.fresh.iter().find(|file| file.name == "menu.txt");
    assert_eq!(menu.unwrap().size, Some(10));
    assert_eq!(app.originals(), before);
    // Nothing else came into being.
    assert!(app.db.list_workflows().unwrap().is_empty());
    assert!(app.db.list_watchers().unwrap().is_empty());
}

#[tokio::test]
async fn a2_only_what_is_new_since_the_last_look_is_new() {
    let mut app = App::new();
    app.look().await;
    app.write("menu.txt", "Soup");
    app.write("Gäste.csv", "Ana");
    let second = app.look().await;
    let third = app.look().await;
    assert!(third.fresh.is_empty());
    assert_eq!((third.since, third.total), (Some(second.at), 2));
    // What was new before stays in sight.
    let before = third.before.unwrap();
    assert_eq!((before.at, before.count), (second.at, 2));
    app.write("plan.txt", "Monday");
    app.restart();
    let fourth = app.look().await;
    assert_eq!(names(&fourth.fresh), ["plan.txt"]);
    assert_eq!(fourth.total, 3);
    app.restart();
    assert!(app.look().await.fresh.is_empty());
}

#[tokio::test]
async fn a3_what_came_in_a_pause_is_shown_and_told_once_if_wanted() {
    let mut app = App::new();
    app.look().await;
    app.write("menu.txt", "Soup");
    let id = app.repeat().await;
    app.wait().await;
    assert_eq!(app.told(), ["menu.txt"]);

    app.pause(&id);
    app.write("notes.txt", "Call Bo");
    app.restart();
    app.wait().await;
    assert_eq!(app.told().len(), 1, "a pause is a pause");

    // Looking at it decides nothing.
    for _ in 0..2 {
        let paused = app.look().await;
        assert_eq!(names(&paused.fresh), ["notes.txt"]);
        assert!(!paused.repeat.unwrap().enabled);
    }
    let missed = missed(&app.db, &id).await.unwrap();
    assert_eq!((missed.count, missed.problem), (1, None));
    assert_eq!(names(&missed.items), ["notes.txt"]);

    let mut old = app.db.get_watcher(&id).unwrap().unwrap();
    old.name.push_str(" (old)");
    assert!(resume_if_unchanged(&app.db, &id, true, Some(&old))
        .await
        .is_err());
    assert!(!app.db.get_watcher(&id).unwrap().unwrap().enabled);
    let twice = tokio::join!(resume(&app.db, &id, true), resume(&app.db, &id, true));
    assert!(twice.0.unwrap().enabled && twice.1.unwrap().enabled);
    // It is due at once.
    tokio::time::sleep(JUST_NOW).await;
    app.check().await;
    app.wait().await;
    app.restart();
    app.wait().await;
    assert_eq!(app.told(), ["menu.txt", "notes.txt"]);
    assert!(app.look().await.fresh.is_empty());
    assert_eq!(app.complaints(), [""; 0]);
}

#[tokio::test]
async fn a3_who_starts_from_now_hears_only_what_comes_later() {
    let mut app = App::new();
    app.look().await;
    let id = app.repeat().await;
    app.wait().await;
    app.pause(&id);
    app.write("notes.txt", "Call Bo");
    app.restart();
    assert!(resume(&app.db, &id, false).await.unwrap().enabled);
    app.wait().await;
    app.write("later.txt", "Later");
    app.wait().await;
    assert_eq!(app.told(), ["later.txt"]);
    assert!(app.look().await.fresh.is_empty());
}

// -- Never twice --------------------------------------------------------------------

#[tokio::test]
async fn two_looks_at_the_same_time_show_a_file_once() {
    let app = App::new();
    app.look().await;
    app.write("plan.txt", "Monday");
    let (one, two) = tokio::join!(app.look(), app.look());
    assert_eq!(one.fresh_count + two.fresh_count, 1);
    // The one that came second still says what the first one showed.
    let second = if one.fresh_count == 0 { one } else { two };
    assert_eq!(names(&second.before.unwrap().items), ["plan.txt"]);
}

#[tokio::test]
async fn a_double_click_makes_one_automation() {
    let app = App::new();
    assert!(repeat(&app.db, PlaceKind::Folder, &app.place())
        .await
        .is_err());
    app.look().await;
    let (one, two) = tokio::join!(app.repeat(), app.repeat());
    assert_eq!(one, two);
    assert_eq!(app.db.list_watchers().unwrap().len(), 1);
    let workflows = app.db.list_workflows().unwrap();
    assert_eq!(workflows.len(), 1);
    assert_eq!(workflows[0].definition.name, "New in Downloads");
    // A slash at the end is the same folder.
    let place = format!("{}/", app.place());
    let again = repeat(&app.db, PlaceKind::Folder, &place).await.unwrap();
    assert_eq!(again.watcher_id, one);
}

#[tokio::test]
async fn a_look_and_the_inbox_never_say_the_same() {
    let app = App::new();
    app.look().await;
    app.write("before.txt", "It came before the automation");
    let id = app.repeat().await;
    let shown = app.look().await;
    assert_eq!(names(&shown.fresh), ["before.txt"]);
    app.wait().await;
    assert_eq!(app.told(), [""; 0], "the window showed it");

    app.write("inbox.txt", "Nobody looks");
    app.wait().await;
    assert_eq!(app.told(), ["inbox.txt"]);
    assert!(app.look().await.fresh.is_empty());

    // Also when the automation is gone.
    app.db.delete_watcher(&id).unwrap();
    let after = app.look().await;
    assert!(after.fresh.is_empty() && after.repeat.is_none());
    app.write("alone.txt", "New");
    assert_eq!(names(&app.look().await.fresh), ["alone.txt"]);
}

#[tokio::test]
async fn deleting_the_workflow_keeps_what_was_told() {
    let app = App::new();
    app.look().await;
    app.repeat().await;
    app.write("inbox.txt", "New");
    app.wait().await;
    let workflow = app.db.list_workflows().unwrap()[0].id.clone();
    app.db.delete_workflow(&workflow).unwrap();
    assert!(app.db.list_watchers().unwrap().is_empty());
    assert!(app.look().await.fresh.is_empty());
}

#[tokio::test]
async fn what_came_while_orchevia_was_closed_is_told_at_the_next_start() {
    let mut app = App::new();
    app.look().await;
    app.repeat().await;
    app.wait().await;
    app.write("night.txt", "Late");
    app.restart();
    app.wait().await;
    app.restart();
    app.wait().await;
    assert_eq!(app.told(), ["night.txt"]);
}

// -- Files ----------------------------------------------------------------------------

#[cfg(unix)]
#[tokio::test]
async fn any_name_is_shown_and_told_whole() {
    let app = App::with_folder("Bob's R&D $5");
    app.look().await;
    app.repeat().await;
    let odd = [
        "it's $5 & more; `x`.txt",
        "報告 2026.pdf",
        "رسالة.docx",
        "a (1)*?.txt",
        "deep/er/été.txt",
    ];
    for name in odd {
        app.write(name, "text");
    }
    app.write("{{input.secret}}.txt", "text");
    app.write("two\nlines.txt", "text");
    app.wait().await;
    let told = app.told();
    assert_eq!(told.len(), 1, "{told:?} {:?}", app.complaints());
    let told = lines(&told[0]);
    for name in odd {
        assert!(told.contains(&name), "{name} is not in {told:?}");
    }
    assert!(told.contains(&"{ {input.secret} }.txt"), "{told:?}");
    assert!(told.contains(&"two_lines.txt"), "{told:?}");
    assert_eq!(app.complaints(), [""; 0]);
    let shown = app.look().await;
    assert!(names(&shown.items).contains(&"{{input.secret}}.txt"));
}

#[tokio::test]
async fn a_changed_file_is_a_new_version_and_hidden_ones_are_left_out() {
    let mut app = App::new();
    app.write("menu.txt", "Soup");
    app.look().await;
    app.write("menu.txt", "Soup and bread");
    app.write(".hidden", "x");
    app.write("film.mp4.part", "x");
    app.write("node_modules/a.js", "x");
    let shown = app.look().await;
    assert_eq!(names(&shown.fresh), ["menu.txt"]);
    assert!(shown.fresh[0].new_version);
    app.repeat().await;
    app.write("menu.txt", "Soup, bread and wine");
    app.write("new.txt", "x");
    app.wait().await;
    assert_eq!(app.told().len(), 1);
    assert_eq!(lines(&app.told()[0]), ["menu.txt (new version)", "new.txt"]);
    // A file that is gone is no news, and neither is its return.
    let menu = app.folder.join("menu.txt");
    let away = app.dir.path().join("away.txt");
    std::fs::rename(&menu, &away).unwrap();
    app.wait().await;
    assert_eq!(app.look().await.total, 1);
    std::fs::rename(&away, &menu).unwrap();
    app.restart();
    app.wait().await;
    assert_eq!(app.told().len(), 1);
}

#[tokio::test]
async fn a_file_that_is_still_written_counts_when_it_is_done() {
    let app = App::new();
    app.look().await;
    app.write("done.txt", "done");
    let path = app.folder.join("film.mp4");
    let stop = Arc::new(std::sync::atomic::AtomicBool::new(false));
    let writes = {
        let stop = Arc::clone(&stop);
        app.write("film.mp4", "0");
        std::thread::spawn(move || {
            let mut text = String::new();
            while !stop.load(std::sync::atomic::Ordering::SeqCst) {
                text.push('x');
                std::fs::write(&path, &text).unwrap();
                std::thread::sleep(Duration::from_millis(50));
            }
        })
    };
    let during = app.look().await;
    stop.store(true, std::sync::atomic::Ordering::SeqCst);
    writes.join().unwrap();
    assert_eq!(names(&during.fresh), ["done.txt"]);
    assert_eq!(during.writing, ["film.mp4"]);
    let after = app.look().await;
    assert_eq!(names(&after.fresh), ["film.mp4"]);
    assert!(!after.fresh[0].new_version && after.writing.is_empty());
}

#[tokio::test]
async fn an_empty_file_counts_and_its_content_is_not_told_as_another_one() {
    let app = App::new();
    app.look().await;
    app.write("seen.txt", "");
    assert_eq!(names(&app.look().await.fresh), ["seen.txt"]);
    let id = app.repeat().await;
    app.pause(&id);
    app.write("empty.txt", "");
    assert_eq!(missed(&app.db, &id).await.unwrap().count, 1);
    tokio::time::sleep(JUST_NOW).await;
    resume(&app.db, &id, true).await.unwrap();
    app.check().await;
    assert_eq!(app.told(), ["empty.txt"]);
    app.write("empty.txt", "Now it has words");
    app.wait().await;
    assert_eq!(app.told().len(), 1);
}

#[tokio::test]
async fn a_folder_that_cannot_be_read_says_so_and_forgets_nothing() {
    let app = App::new();
    app.write("menu.txt", "Soup");
    app.look().await;
    let away = app.dir.path().join("stick");
    std::fs::rename(&app.folder, &away).unwrap();
    let place = app.place();
    let problem = look(&app.db, PlaceKind::Folder, &place).await.unwrap_err();
    assert!(problem.contains("cannot find the folder"), "{problem}");
    std::fs::rename(&away, &app.folder).unwrap();
    app.write("new.txt", "x");
    assert_eq!(names(&app.look().await.fresh), ["new.txt"]);

    for wrong in ["", "Downloads", "../x"] {
        let problem = look(&app.db, PlaceKind::Folder, wrong).await.unwrap_err();
        assert!(problem.starts_with("Choose a folder"), "{problem}");
    }

    // The automation catches up too.
    let id = app.repeat().await;
    app.pause(&id);
    std::fs::rename(&app.folder, &away).unwrap();
    let gone = missed(&app.db, &id).await.unwrap();
    assert!(gone.count == 0 && gone.problem.is_some());
    resume(&app.db, &id, true).await.unwrap();
    app.wait().await;
    std::fs::rename(&away, &app.folder).unwrap();
    app.write("back.txt", "x");
    app.wait().await;
    assert_eq!(app.told(), ["back.txt"]);
}

#[cfg(unix)]
#[tokio::test]
async fn a_folder_without_permission_and_a_huge_one_are_explained() {
    use std::os::unix::fs::PermissionsExt;
    let app = App::new();
    let allow = |mode| {
        std::fs::set_permissions(&app.folder, std::fs::Permissions::from_mode(mode)).unwrap();
    };
    allow(0o000);
    // Whoever runs the tests as the administrator may read everything.
    if std::fs::read_dir(&app.folder).is_err() {
        let problem = look(&app.db, PlaceKind::Folder, &app.place()).await;
        let problem = problem.unwrap_err();
        assert!(problem.contains("may not look into"), "{problem}");
    }
    allow(0o755);
    for number in 0..=MAX_WATCHED {
        std::fs::write(app.folder.join(format!("{number}.txt")), "x").unwrap();
    }
    let problem = look(&app.db, PlaceKind::Folder, &app.place()).await;
    let problem = problem.unwrap_err();
    assert!(problem.contains("more than 5000 files"), "{problem}");
    std::fs::remove_file(app.folder.join("0.txt")).unwrap();
    let shown = app.look().await;
    assert_eq!((shown.total, shown.items.len()), (MAX_WATCHED, MAX_SHOWN));
}

#[test]
fn a_long_list_fits_into_one_message() {
    let names: Vec<String> = (0..1000).map(|n| format!("photo {n}.jpg")).collect();
    let files: Vec<(&str, bool)> = names.iter().map(|name| (name.as_str(), false)).collect();
    let text = names_text(&files);
    assert!(text.chars().count() < 3_100, "{}", text.len());
    let shown = text.lines().count() - 1;
    assert!(text.ends_with(&format!("\nAnd {} more.", 1000 - shown)));
    assert!(crate::watch::safe_event_value("fileNames", &text));
}

// -- Headlines ---------------------------------------------------------------------------

async fn headlines(app: &App, site: &WebSite) -> Result<Looked, String> {
    look(&app.db, PlaceKind::Feed, &site.address).await
}

#[tokio::test]
async fn new_headlines_are_shown_and_told_once() {
    let site = WebSite::new(feed(&["Two", "One"]));
    let mut app = App::new();
    let first = headlines(&app, &site).await.unwrap();
    assert_eq!((first.total, first.fresh_count, first.since), (2, 0, None));
    assert_eq!(first.name, "127.0.0.1");
    assert_eq!(first.items[0].name, "Two");
    assert_eq!(
        first.items[0].link.as_deref(),
        Some("https://a.example/Two")
    );
    assert!(first.items[0].date.is_some());
    site.show(feed(&["Three", "Two", "One"]));
    let second = headlines(&app, &site).await.unwrap();
    assert_eq!(names(&second.fresh), ["Three"]);
    assert!(headlines(&app, &site).await.unwrap().fresh.is_empty());

    let made = repeat(&app.db, PlaceKind::Feed, &site.address).await;
    let id = made.unwrap().watcher_id;
    site.show(feed(&["Five", "Four", "Three", "Two", "One"]));
    app.wait().await;
    let news = "Five\nhttps://a.example/Five\n\nFour\nhttps://a.example/Four";
    assert_eq!(app.told(), [news], "{:?}", app.complaints());

    app.pause(&id);
    site.show(feed(&["Six", "Five", "Four", "Three", "Two", "One"]));
    app.restart();
    app.wait().await;
    let paused = headlines(&app, &site).await.unwrap();
    assert_eq!(names(&paused.fresh), ["Six"]);
    let came = missed(&app.db, &id).await.unwrap();
    assert_eq!(names(&came.items), ["Six"]);
    resume(&app.db, &id, true).await.unwrap();
    app.check().await;
    app.wait().await;
    assert_eq!(app.told()[1..], ["Six\nhttps://a.example/Six"]);

    app.pause(&id);
    site.show(feed(&["Seven", "Six", "Five"]));
    // The app ended between putting this aside and looking again.
    let watcher = app.db.get_watcher(&id).unwrap().unwrap();
    let kept =
        serde_json::json!({"waiting": [{"title": "Aside", "url": "https://a.example/Aside"}]});
    let key = crate::scheduler::watcher_setting_key(&watcher, "kept");
    app.db.set_setting(&key, &kept.to_string()).unwrap();
    resume(&app.db, &id, false).await.unwrap();
    app.wait().await;
    app.wait().await;
    assert_eq!(app.told().len(), 2, "{:?}", app.told());
    assert!(headlines(&app, &site).await.unwrap().fresh.is_empty());
}

#[tokio::test]
async fn a_feed_without_dates_and_a_broken_one() {
    let entry = |name: &str| {
        format!("<item><title>{name}</title><link>https://a.example/{name}</link></item>")
    };
    let rss = |names: &[&str]| {
        let items: String = names.iter().map(|name| entry(name)).collect();
        format!("<rss version=\"2.0\"><channel>{items}</channel></rss>")
    };
    let site = WebSite::new(rss(&["B", "A"]));
    let app = App::new();
    let first = headlines(&app, &site).await.unwrap();
    assert!(first.items.iter().all(|item| item.date.is_none()));
    assert_eq!(first.items[0].name, "B", "the order of the site");

    site.show("<html><body><p>Down for repairs</p></body></html>".into());
    let problem = headlines(&app, &site).await.unwrap_err();
    assert!(!problem.is_empty());
    site.show("<rss version=\"2.0\"><channel><item><title>cut".into());
    let _ = headlines(&app, &site).await;

    site.show(rss(&["C", "B", "A"]));
    let later = headlines(&app, &site).await.unwrap();
    assert_eq!(names(&later.fresh), ["C"], "a bad day forgets nothing");

    // Nobody answers there.
    let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let address = format!("http://{}/", listener.local_addr().unwrap());
    drop(listener);
    assert!(look(&app.db, PlaceKind::Feed, &address).await.is_err());
    for wrong in ["", "news", "ftp://a.example", "https://a b"] {
        let problem = look(&app.db, PlaceKind::Feed, wrong).await.unwrap_err();
        assert!(problem.starts_with("Write the address"), "{problem}");
    }
}

#[tokio::test]
async fn a_paused_site_that_does_not_answer_is_caught_up_later() {
    let site = WebSite::new(feed(&["One"]));
    let app = App::new();
    headlines(&app, &site).await.unwrap();
    let made = repeat(&app.db, PlaceKind::Feed, &site.address).await;
    let id = made.unwrap().watcher_id;
    app.wait().await;
    app.pause(&id);
    site.show("<html></html>".into());
    let came = missed(&app.db, &id).await.unwrap();
    assert!(came.problem.is_some() && came.count == 0);
    // "Start from now" waits for the first look that works.
    resume(&app.db, &id, false).await.unwrap();
    app.wait().await;
    site.show(feed(&["Two", "One"]));
    app.wait().await;
    assert_eq!(app.told(), [""; 0]);
    site.show(feed(&["Three", "Two", "One"]));
    app.wait().await;
    assert_eq!(app.told(), ["Three\nhttps://a.example/Three"]);
}

// -- What the person made of it -------------------------------------------------------------

#[tokio::test]
async fn a_look_takes_no_work_from_a_workflow_that_does_more() {
    let app = App::new();
    app.look().await;
    let id = app.repeat().await;
    app.write("told.txt", "x");
    app.wait().await;
    let mut workflow = app.db.list_workflows().unwrap()[0].definition.clone();
    let step = workflow
        .nodes
        .iter_mut()
        .find(|node| node.kind == NodeKind::Message)
        .unwrap();
    step.kind = NodeKind::Command;
    step.config = serde_json::from_value(serde_json::json!({
        "executable": "echo", "args": ["{{input.filePath}}"]
    }))
    .unwrap();
    app.db.upsert_workflow(&workflow).unwrap();
    // What a workflow writes itself while it works starts no other run.
    let told = app.db.list_workflow_runs(&workflow.id, 10).unwrap();
    app.db
        .move_run_back(&told[0].id, chrono::Duration::hours(1));
    app.write("work.txt", "x");
    let shown = app.look().await;
    assert_eq!(names(&shown.fresh), ["work.txt"], "told.txt was told");
    assert!(!shown.repeat.unwrap().only_tells);
    app.wait().await;
    let runs = app.db.list_workflow_runs(&workflow.id, 10).unwrap();
    assert_eq!(runs.len(), 2, "{:?}", app.watcher(&id).last_result);
    assert!(runs[0].inputs["filePath"].ends_with("/work.txt"));

    // Its pause asks the same question.
    app.db
        .move_run_back(&runs[0].id, chrono::Duration::hours(1));
    app.pause(&id);
    app.write("paused.txt", "x");
    assert_eq!(missed(&app.db, &id).await.unwrap().count, 1);
    tokio::time::sleep(JUST_NOW).await;
    resume(&app.db, &id, true).await.unwrap();
    app.check().await;
    let runs = app.db.list_workflow_runs(&workflow.id, 10).unwrap();
    assert_eq!(runs.len(), 3, "{:?}", app.watcher(&id).last_result);
}

/// A look leaves alone what an automation tells somebody else, or what it
/// chooses from first.
#[tokio::test]
async fn a_look_takes_nothing_from_an_automation_that_tells_others() {
    let everywhere = |workflow: &mut crate::workflow::Workflow| {
        for node in &mut workflow.nodes {
            node.config.send_to = None;
        }
    };
    let a_team = |workflow: &mut crate::workflow::Workflow| {
        for node in &mut workflow.nodes {
            if node.kind == NodeKind::Message {
                node.config.send_to = Some("team".into());
            }
        }
    };
    let with_a_question = |workflow: &mut crate::workflow::Workflow| {
        let id = |kind: NodeKind| {
            let found = workflow.nodes.iter().find(|node| node.kind == kind);
            found.unwrap().id.clone()
        };
        let (start, end) = (id(NodeKind::Start), id(NodeKind::End));
        let question = serde_json::json!({
            "id": "ask", "type": "condition", "label": "Is it about us?", "position": {"x": 0, "y": 0},
            "config": {"condition": {"logic": "and", "clauses": [
                {"left": "input.entryList", "op": "contains", "right": "Four"}
            ]}}
        });
        workflow
            .nodes
            .push(serde_json::from_value(question).unwrap());
        for edge in &mut workflow.edges {
            if edge.source == start {
                edge.source = "ask".into();
                edge.label = Some("true".into());
            }
        }
        let ways = serde_json::json!([
            {"id": "to-ask", "source": start, "target": "ask"},
            {"id": "no", "source": "ask", "target": end, "label": "false"}
        ]);
        workflow
            .edges
            .extend(serde_json::from_value::<Vec<crate::workflow::Edge>>(ways).unwrap());
    };
    let changes: [&dyn Fn(&mut crate::workflow::Workflow); 3] =
        [&everywhere, &a_team, &with_a_question];
    for change in changes {
        let site = WebSite::new(feed(&["One"]));
        let app = App::new();
        let services = r#"[{"id":"team","kind":"ntfy","enabled":false}]"#;
        app.db
            .set_setting(crate::notify::SERVICES_SETTING, services)
            .unwrap();
        headlines(&app, &site).await.unwrap();
        let made = repeat(&app.db, PlaceKind::Feed, &site.address).await;
        let id = made.unwrap().watcher_id;
        let mut workflow = app.db.list_workflows().unwrap()[0].definition.clone();
        change(&mut workflow);
        app.db.upsert_workflow(&workflow).unwrap();
        app.wait().await;

        site.show(feed(&["Two", "One"]));
        let shown = headlines(&app, &site).await.unwrap();
        assert_eq!(names(&shown.fresh), ["Two"]);
        assert!(!shown.repeat.unwrap().only_tells);
        app.wait().await;
        let runs = app.db.list_workflow_runs(&workflow.id, 10).unwrap();
        assert_eq!(runs.len(), 1, "{:?}", app.watcher(&id).last_result);
        assert!(runs[0].inputs["entryList"].starts_with("Two\n"));
    }
}

#[tokio::test]
async fn a_folder_with_an_odd_name_needs_a_workflow_that_only_reads_names() {
    let app = App::with_folder("it's");
    app.look().await;
    let id = app.repeat().await;
    let mut watcher = app.watcher(&id);
    let mut workflow = app.db.list_workflows().unwrap()[0].definition.clone();
    for node in &mut workflow.nodes {
        if node.kind == NodeKind::Message {
            node.config.message = Some("{{input.fileNames}} in {{input.repoDir}}".into());
        }
    }
    app.db.upsert_workflow(&workflow).unwrap();
    watcher.enabled = false;
    app.db.upsert_watcher(&watcher).unwrap();
    let problem = resume(&app.db, &id, true).await.unwrap_err();
    assert_eq!(problem, crate::schedule::UNSAFE_FOLDER);
}

#[tokio::test]
async fn other_kinds_start_from_now_as_before() {
    let app = App::new();
    app.look().await;
    app.repeat().await;
    let workflow = crate::plain_steps_tests::flow("page", Vec::new());
    app.db.upsert_workflow(&workflow).unwrap();
    let watcher: Watcher = serde_json::from_value(serde_json::json!({
        "id": "page", "name": "Page", "workflowId": workflow.id, "kind": "pageChanged",
        "repoDir": "", "address": "https://a.example/", "checkIntervalSecs": 900,
        "lastCheckedAt": "2026-12-01T00:00:00Z"
    }))
    .unwrap();
    app.db.upsert_watcher(&watcher).unwrap();
    assert_eq!(
        missed(&app.db, "page").await.unwrap(),
        Missed::default(),
        "nobody asks the site"
    );
    let next = resume(&app.db, "page", true).await.unwrap();
    assert!(next.enabled && next.last_checked_at.is_none());
    assert!(resume(&app.db, "gone", true).await.is_err());
}

/// A full path of a folder that is not there.
fn far(name: &str) -> String {
    let start = if cfg!(windows) { "C:/p" } else { "/p" };
    format!("{start}/{name}")
}

#[test]
fn places_of_the_same_moment_have_one_order() {
    let db = SqliteDb::open_in_memory().unwrap();
    let looked_at = Utc::now();
    for (kind, at) in [
        (PlaceKind::Folder, &*far("b")),
        (PlaceKind::Folder, &*far("a")),
        (PlaceKind::Feed, "https://example.com/feed"),
    ] {
        let row = Row {
            memory: Memory::default(),
            watcher_id: None,
            looked_at,
        };
        let conn = db.connection().unwrap();
        save_row(&conn, &Place::new(kind, at).unwrap(), &row).unwrap();
    }
    let all = list(&db).unwrap();
    let places: Vec<&str> = all.iter().map(|one| &*one.place).collect();
    assert_eq!(places, ["https://example.com/feed", &far("a"), &far("b")]);
}

#[tokio::test]
async fn places_are_listed_until_they_are_forgotten() {
    let app = App::new();
    let site = WebSite::new(feed(&["One"]));
    app.look().await;
    headlines(&app, &site).await.unwrap();
    app.repeat().await;
    let all = list(&app.db).unwrap();
    assert_eq!(all.len(), 2);
    assert_eq!(
        (all[0].kind, all[1].kind),
        (PlaceKind::Feed, PlaceKind::Folder)
    );
    assert!(all[0].repeat.is_none() && all[1].repeat.is_some());
    forget(&app.db, PlaceKind::Folder, &app.place())
        .await
        .unwrap();
    assert_eq!(list(&app.db).unwrap().len(), 1);
    // Its automation goes on, and a look finds it again.
    assert!(app.look().await.repeat.is_some());
    // Only the newest places without an automation stay.
    for number in 0..40 {
        let place = Place::new(PlaceKind::Folder, &far(&number.to_string())).unwrap();
        let row = Row {
            memory: Memory::default(),
            watcher_id: None,
            looked_at: Utc::now(),
        };
        store_row(&app.db, &place, &row).unwrap();
    }
    assert!(list(&app.db).unwrap().len() <= 31);
}
