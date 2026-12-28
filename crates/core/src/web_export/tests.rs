//! A made-up website, for the way through it. `scripts/fixtures/website-export`
//! is the one for the real window.

use super::follow::Site;
use super::*;
use std::collections::HashMap;
use std::time::Instant;

const SHOP: &str = "https://shop.example.com";
const PACE: Pace = Pace {
    look: Duration::from_millis(1),
    quiet: Duration::from_millis(3),
    gone: Duration::from_millis(25),
    most: Duration::from_millis(120),
};

#[derive(Clone, Default)]
struct Page {
    things: Vec<Thing>,
    lists: Vec<RawList>,
    sign_in: bool,
    /// Only for a window that can be seen.
    shy: bool,
}

/// `goes`: where a press leads, by the name of the thing.
struct Shop {
    pages: HashMap<String, Page>,
    goes: HashMap<String, String>,
    export: WebsiteExport,
    address: String,
    visit: u32,
    changes: u64,
    since: Instant,
    seen: bool,
    turned_away: Option<String>,
    pressed: Vec<String>,
    /// Something on every page always moves.
    restless: bool,
    views: u64,
    /// Where a press only hides or shows something, by the name of the thing.
    hides: HashMap<String, String>,
    /// What the list of choices says.
    status: String,
    /// The website sets the list of choices back.
    forgetful: bool,
    /// Pressing the thing with this name does that.
    undoes: String,
    /// On this page, so many questions for things get no answer.
    silent: (String, u32),
}

fn at(path: &str) -> String {
    format!("{SHOP}{path}")
}

fn link(name: &str, path: &str) -> Thing {
    Thing {
        target: Target {
            tag: "a".into(),
            name: name.into(),
            page: page_of(&at(path)),
            ..Target::default()
        },
        href: at(path),
        ..Thing::default()
    }
}

fn select() -> Thing {
    Thing {
        target: Target {
            tag: "select".into(),
            name: "Status".into(),
            ..Target::default()
        },
        ..Thing::default()
    }
}

const HEAD: [&str; 4] = ["Order", "Customer", "Date", "Amount"];

fn orders(headers: &[&str], from: u32, to: u32) -> RawList {
    let row = |n: u32| {
        vec![
            n.to_string(),
            format!("Customer {n}"),
            format!("2026-12-{:02}", n % 28 + 1),
            format!("€ {n}.50"),
        ]
    };
    RawList {
        name: "Orders".into(),
        headers: headers.iter().map(|name| name.to_string()).collect(),
        rows: (from..=to).map(row).collect(),
        total: (to + 1 - from) as usize,
        ..RawList::default()
    }
}

pub(super) fn export() -> WebsiteExport {
    let mut columns = table_of(&orders(&HEAD, 1, 3)).columns();
    columns[1].read = false;
    columns[3].name = "Price".into();
    WebsiteExport {
        id: "3f2504e0-4f89-11d3-9a0c-0305e82c3301".into(),
        name: "Open orders".into(),
        start: at("/home"),
        lands: at("/home"),
        pages: vec![at("/home"), at("/orders")],
        steps: vec![
            WebsiteStep {
                act: Act::Press,
                target: link("Orders", "/orders").target,
                to: at("/orders"),
                new_page: true,
                effect: Effect::Page,
                forgets: false,
                stays: false,
            },
            WebsiteStep {
                act: Act::Choose {
                    text: "Open".into(),
                },
                target: select().target,
                to: at("/orders"),
                new_page: false,
                effect: Effect::Page,
                forgets: false,
                stays: false,
            },
        ],
        list: WebsiteList {
            name: "Orders".into(),
            ..WebsiteList::default()
        },
        columns,
        next: Some(Target {
            tag: "a".into(),
            name: "Next".into(),
            ..Target::default()
        }),
        max_pages: 5,
        max_rows: 100,
        ..WebsiteExport::default()
    }
}

fn shop() -> Shop {
    let mut pages = HashMap::new();
    let page = |things: Vec<Thing>, lists: Vec<RawList>| Page {
        things,
        lists,
        ..Page::default()
    };
    let menu = || vec![link("Home", "/home"), link("Orders", "/orders")];
    let with = |more: Vec<Thing>| [menu(), more].concat();
    pages.insert("/home".into(), page(menu(), vec![]));
    pages.insert(
        "/orders".into(),
        page(with(vec![select()]), vec![orders(&HEAD, 1, 3)]),
    );
    let next = |n: u32| link("Next", &format!("/orders?open&page={n}"));
    pages.insert(
        "/orders?open".into(),
        page(with(vec![select(), next(2)]), vec![orders(&HEAD, 1, 10)]),
    );
    pages.insert(
        "/orders?open&page=2".into(),
        page(with(vec![select(), next(3)]), vec![orders(&HEAD, 11, 20)]),
    );
    pages.insert(
        "/orders?open&page=3".into(),
        page(with(vec![select()]), vec![orders(&HEAD, 21, 23)]),
    );
    pages.insert(
        "/login".into(),
        Page {
            sign_in: true,
            ..Page::default()
        },
    );
    Shop {
        pages,
        goes: HashMap::from([("Status".to_string(), "/orders?open".to_string())]),
        export: export(),
        address: "about:blank".into(),
        visit: 0,
        changes: 0,
        since: Instant::now(),
        seen: false,
        turned_away: None,
        pressed: Vec::new(),
        restless: false,
        views: 0,
        hides: HashMap::new(),
        status: "All".into(),
        forgetful: false,
        undoes: String::new(),
        silent: (String::new(), 0),
    }
}

impl Shop {
    fn page(&mut self, path: &str) -> &mut Page {
        self.pages.get_mut(path).unwrap()
    }

    fn list(&mut self) -> &mut RawList {
        &mut self.page("/orders?open").lists[0]
    }

    fn here(&self) -> Page {
        let path = self.address.strip_prefix(SHOP).unwrap_or("");
        self.pages.get(path).cloned().unwrap_or_default()
    }

    /// The same rule as the window has.
    fn go(&mut self, address: &str, new: bool) {
        let list = self.export.steps.last().map(|step| step.to.as_str());
        if !may_open(
            &self.export.pages,
            list.or(Some(&self.export.lands)),
            address,
        ) {
            self.turned_away = Some(address.to_string());
            return;
        }
        self.address = address.to_string();
        self.since = Instant::now();
        if new {
            self.visit += 1;
            self.changes = 0;
        } else {
            self.changes += 1;
        }
    }

    async fn read(&mut self) -> Result<Reading, Stop> {
        let export = self.export.clone();
        repeat(self, &export, PACE).await
    }

    async fn stops(&mut self) -> (Why, String) {
        let stop = self.read().await.unwrap_err();
        (stop.why, stop.message)
    }
}

impl Site for Shop {
    async fn open(&mut self, address: &str) -> Result<(), Stop> {
        self.go(address, true);
        Ok(())
    }

    async fn look(&mut self) -> Result<Look, Stop> {
        Ok(Look {
            visit: self.visit.to_string(),
            address: self.address.clone(),
            ready: true,
            quiet: if self.restless {
                Duration::ZERO
            } else {
                self.since.elapsed()
            },
            changes: self.changes,
            views: self.views,
            sign_in: self.here().sign_in,
            turned_away: self.turned_away.clone(),
        })
    }

    async fn things(&mut self, like: &Target) -> Result<Option<Vec<Thing>>, Stop> {
        if self.address == at(&self.silent.0) && self.silent.1 > 0 {
            self.silent.1 -= 1;
            return Ok(None);
        }
        let mut things = self.here().things;
        things.retain(|thing| like.tag.is_empty() || thing.target.tag == like.tag);
        for thing in &mut things {
            if thing.target.tag == "select" {
                thing.holds = Some(self.status.clone());
            }
        }
        Ok(Some(things))
    }

    async fn press(&mut self, at: usize, act: &Act) -> Result<bool, Stop> {
        let tag = if *act == Act::Press { "a" } else { "select" };
        let like = Target {
            tag: tag.into(),
            ..Target::default()
        };
        let thing = self.things(&like).await?.unwrap().remove(at);
        let name = &thing.target.name;
        self.pressed.push(name.clone());
        self.turned_away = None;
        if let Act::Choose { text } = act {
            self.status.clone_from(text);
        }
        if let Some(path) = self.goes.get(name).cloned() {
            self.go(&format!("{SHOP}{path}"), thing.target.tag == "a");
        } else if let Some(path) = self.hides.get(name) {
            self.address = format!("{SHOP}{path}");
            self.views += 1;
            self.since = Instant::now();
        } else if !thing.href.is_empty() {
            // The button of the filter does what the list of choices says.
            let filter = if name == "Apply" && self.status == "Open" {
                "?open"
            } else {
                ""
            };
            self.go(&format!("{}{filter}", thing.href), true);
        }
        if self.forgetful || self.undoes == *name {
            self.status = "All".into();
        }
        Ok(true)
    }

    async fn lists(&mut self, rows: usize) -> Result<Option<Vec<RawList>>, Stop> {
        let page = self.here();
        if page.shy && !self.seen {
            return Ok(Some(Vec::new()));
        }
        let mut lists = page.lists;
        for list in &mut lists {
            list.rows.truncate(rows);
        }
        Ok(Some(lists))
    }

    async fn show(&mut self) -> Result<bool, Stop> {
        let hidden = !self.seen;
        self.seen = true;
        Ok(hidden)
    }
}

#[tokio::test]
async fn it_goes_through_all_pages_and_reads_only_the_chosen_columns() {
    let mut shop = shop();
    let reading = shop.read().await.unwrap();
    assert_eq!(reading.columns, ["Order", "Date", "Price"]);
    assert_eq!((reading.rows.len(), reading.pages), (23, 3));
    assert_eq!(reading.rows[22], ["23", "2026-12-24", "€ 23.50"]);
    assert!(reading.notes.is_empty(), "{:?}", reading.notes);
    assert_eq!(shop.pressed, ["Orders", "Status", "Next", "Next"]);
    // Nobody had to see the window for it.
    assert!(!shop.seen);
}

#[tokio::test]
async fn it_stops_at_the_limits_and_says_so() {
    let mut shop = shop();
    shop.export.max_pages = 2;
    let reading = shop.read().await.unwrap();
    assert_eq!((reading.rows.len(), reading.pages), (20, 2));
    assert!(reading.notes[0].contains("after 2 pages"));
    shop.export.max_pages = 5;
    shop.export.max_rows = 12;
    let reading = shop.read().await.unwrap();
    assert_eq!(reading.rows.len(), 12);
    assert!(reading.notes[0].contains("after 12 rows"));
    // Exactly as many as there are is no limit that cut something.
    shop.export.max_rows = 23;
    assert!(shop.read().await.unwrap().notes.is_empty());
}

#[tokio::test]
async fn a_changed_list_gives_no_result() {
    let mut renamed = shop();
    renamed.list().headers[3] = "Total".into();
    let (why, message) = renamed.stops().await;
    assert_eq!(why, Why::Changed);
    assert!(
        message.contains("“Amount”") && message.contains("“Total”"),
        "{message}"
    );
    // What a person sees is no reason to show the window.
    assert!(!renamed.seen);

    let mut swapped = shop();
    for row in &mut swapped.list().rows {
        row.swap(2, 3);
    }
    let (why, message) = swapped.stops().await;
    assert_eq!(why, Why::Changed);
    assert!(message.contains("had dates"), "{message}");

    let mut twice = shop();
    let same = twice.list().clone();
    twice.page("/orders?open").lists.push(same);
    assert_eq!(twice.stops().await.0, Why::Unclear);

    let mut gone = shop();
    gone.page("/orders?open").lists.clear();
    let (why, message) = gone.stops().await;
    assert_eq!(
        (why, message.as_str()),
        (Why::Changed, "The table is not on the page.")
    );
}

#[tokio::test]
async fn a_change_on_a_later_page_gives_no_result_either() {
    let mut shop = shop();
    shop.page("/orders?open&page=2").lists[0].headers[0] = "Number".into();
    assert_eq!(shop.stops().await.0, Why::Changed);
}

#[tokio::test]
async fn new_columns_and_another_order_are_told_or_fine() {
    let mut shop = shop();
    for path in ["/orders?open", "/orders?open&page=2", "/orders?open&page=3"] {
        let list = &mut shop.page(path).lists[0];
        list.headers.insert(0, "Channel".into());
        for row in &mut list.rows {
            row.insert(0, "Web".into());
        }
    }
    let reading = shop.read().await.unwrap();
    assert_eq!(reading.rows[0], ["1", "2026-12-02", "€ 1.50"]);
    assert!(reading.notes[0].contains("Channel"), "{:?}", reading.notes);
}

#[tokio::test]
async fn a_missing_step_or_two_that_fit_stop_it() {
    let mut missing = shop();
    missing.page("/home").things.remove(1);
    let (why, message) = missing.stops().await;
    assert_eq!(why, Why::Changed);
    assert_eq!(message, "“Orders” is not on the page any more.");

    let mut twice = shop();
    twice.page("/orders").things.push(select());
    let (why, message) = twice.stops().await;
    assert_eq!(why, Why::Unclear);
    assert!(message.contains("2 times"), "{message}");

    // The same link twice is one thing.
    let mut menu = shop();
    menu.page("/home").things.push(link("Orders", "/orders"));
    assert!(menu.read().await.is_ok());
}

#[tokio::test]
async fn a_page_that_repeats_stops_it() {
    let mut shop = shop();
    shop.page("/orders?open&page=2").lists[0] = orders(&HEAD, 1, 10);
    let (why, message) = shop.stops().await;
    assert_eq!(why, Why::Changed);
    assert!(message.contains("same rows again"), "{message}");

    // Back to an earlier page, after another one.
    let mut circle = self::shop();
    circle.page("/orders?open&page=3").lists[0] = orders(&HEAD, 1, 10);
    let (_, message) = circle.stops().await;
    assert!(message.contains("a second time"), "{message}");
}

#[tokio::test]
async fn a_sign_in_or_another_address_stops_it() {
    // It leads there itself.
    let mut away = shop();
    away.goes.insert("Orders".into(), "/login".into());
    assert_eq!(
        away.stops().await,
        (Why::SignIn, "The website asks you to sign in again.".into())
    );
    // It asks on the page of the list.
    let mut here = shop();
    here.page("/orders").sign_in = true;
    here.page("/orders").things.clear();
    assert_eq!(here.stops().await.0, Why::SignIn);

    let mut moved = shop();
    moved.goes.insert("Orders".into(), "/home".into());
    let (why, message) = moved.stops().await;
    assert_eq!(why, Why::Changed);
    assert_eq!(
        message,
        "The website opened https://shop.example.com/home instead of https://shop.example.com/orders. Its addresses changed."
    );
    let mut other = shop();
    other.goes.insert("Orders".into(), "/start/new".into());
    let (why, message) = other.stops().await;
    assert_eq!(why, Why::Changed);
    assert!(
        message.contains("/start/new, which was not part"),
        "{message}"
    );
}

#[tokio::test]
async fn nothing_that_changes_something_is_ever_pressed() {
    let mut shop = shop();
    // The link has its name and its page, and now it downloads or sends.
    for change in [
        (|thing: &mut Thing| thing.sends = "post".into()) as fn(&mut Thing),
        |thing| thing.download = true,
        |thing| thing.secret = true,
    ] {
        shop.page("/home").things[1] = link("Orders", "/orders");
        change(&mut shop.page("/home").things[1]);
        assert_eq!(shop.stops().await.0, Why::Refused);
        assert!(shop.pressed.is_empty());
    }
    // A stored step that somebody else wrote.
    let mut export = export();
    export.steps[0].target.name = "Delete all".into();
    let stop = repeat(&mut self::shop(), &export, PACE).await.unwrap_err();
    assert!(
        stop.message.contains("changes something"),
        "{}",
        stop.message
    );
}

#[tokio::test]
async fn a_list_that_waits_for_a_visible_window_gets_one() {
    let mut shop = shop();
    shop.page("/orders?open").shy = true;
    let reading = shop.read().await.unwrap();
    assert_eq!(reading.rows.len(), 23);
    assert!(shop.seen);
    assert!(
        reading.notes[0].contains("can be seen"),
        "{:?}",
        reading.notes
    );
}

#[tokio::test]
async fn a_day_without_rows_is_an_empty_table() {
    let mut shop = shop();
    let empty = &mut shop.page("/orders?open");
    empty.lists[0].rows.clear();
    empty.lists[0].total = 0;
    empty.things.pop();
    let reading = shop.read().await.unwrap();
    assert_eq!((reading.rows.len(), reading.pages), (0, 1));
    assert!(reading.notes.is_empty(), "{:?}", reading.notes);
    assert_eq!(reading.text(Shape::Csv), "Order,Date,Price");
    assert_eq!(reading.text(Shape::Json), "[]");
}

#[test]
fn a_result_is_a_table_or_a_list_of_things() {
    let reading = Reading {
        columns: vec!["Name".into(), "Note".into()],
        rows: vec![
            vec!["=HYPERLINK(\"x\")".into(), "a, b".into()],
            vec!["Ben".into(), "two\nlines".into()],
        ],
        ..Reading::default()
    };
    assert_eq!(
        reading.text(Shape::Csv),
        "Name,Note\n\"=HYPERLINK(\"\"x\"\")\",\"a, b\"\nBen,\"two\nlines\""
    );
    // As a file for a spreadsheet, it is no formula.
    assert!(!reading.file().contains("\n\"=") && !reading.file().contains("\n="));
    let json: serde_json::Value = serde_json::from_str(&reading.text(Shape::Json)).unwrap();
    assert_eq!(json[0]["Name"], "=HYPERLINK(\"x\")");
    assert_eq!(json[1]["Note"], "two\nlines");
    let reading = Reading {
        columns: vec!["Z".into(), "A".into()],
        rows: vec![vec!["1".into(), "2".into()]],
        ..Reading::default()
    };
    // In the order of the columns, not of the alphabet.
    assert_eq!(
        reading.text(Shape::Json),
        "[\n  {\n    \"Z\": \"1\",\n    \"A\": \"2\"\n  }\n]"
    );
}

#[test]
fn a_stored_export_is_checked_like_a_new_one() {
    assert_eq!(check(&export()), Ok(()));
    let broken = |change: fn(&mut WebsiteExport)| {
        let mut export = export();
        change(&mut export);
        check(&export).unwrap_err()
    };
    for change in [
        (|e| e.id = "../../x".into()) as fn(&mut WebsiteExport),
        |e| e.id = "3F2504E0-4F89-11D3-9A0C-0305E82C3301".into(),
        |e| e.start = "file:///etc/passwd".into(),
        |e| e.start = "http://shop.example.com/home".into(),
        |e| e.start.push_str("?token=abc"),
        |e| e.pages.push("https://other.example/".into()),
        |e| e.pages.push("https://shop.example.com/x?y=1".into()),
        |e| e.steps[0].to = "https://other.example/".into(),
        |e| e.lands = "https://other.example/".into(),
        |e| e.sign_in_sites.push("http://login.example".into()),
        |e| e.max_pages = 51,
        |e| e.max_rows = 0,
        |e| e.columns.clear(),
        |e| e.name = " ".into(),
        |e| e.next = Some(Target::default()),
        |e| e.next = Some(link("Delete", "/orders").target),
        |e| e.list.name = "a\u{7}".into(),
    ] {
        assert!(!broken(change).is_empty());
    }
}

#[test]
fn the_same_thing_is_found_by_its_name() {
    let things = [
        link("Orders (12)", "/orders"),
        link("Order history", "/history"),
        link("Orders", "/archive"),
    ];
    let mut target = link("Orders (3)", "/orders").target;
    assert_eq!(pick(&target, &things), Way::One(0));
    target.page = None;
    assert_eq!(pick(&target, &things), Way::Many(2));
    target.name = "Orders".into();
    assert_eq!(pick(&target, &things), Way::One(2));
    target.name = "Reports".into();
    assert_eq!(pick(&target, &things), Way::Missing);
    target.name = "Orders".into();
    target.tag = "button".into();
    assert_eq!(pick(&target, &things), Way::Missing);
}

#[test]
fn saved_exports_survive_and_keep_their_names_apart() {
    let db = crate::db::SqliteDb::open_in_memory().unwrap();
    let first = export();
    db.save_website_export(&first).unwrap();
    let mut second = export();
    second.id = "3f2504e0-4f89-11d3-9a0c-0305e82c3302".into();
    second.name = "open ORDERS ".trim().into();
    assert!(db
        .save_website_export(&second)
        .unwrap_err()
        .contains("already an export"));
    second.name = "Customers".into();
    db.save_website_export(&second).unwrap();
    assert_eq!(db.website_exports().unwrap().len(), 2);
    assert!(db.rename_website_export(&second.id, "Open orders").is_err());
    db.rename_website_export(&second.id, " Clients ").unwrap();
    let saved = db.website_export(&second.id).unwrap().unwrap();
    assert_eq!(saved.export.name, "Clients");

    let info = saved.info();
    assert_eq!(
        (info.site.as_str(), info.steps.len()),
        ("shop.example.com", 2)
    );
    assert_eq!(info.columns, ["Order", "Date", "Price"]);
    assert_eq!(info.steps[1], "Choose “Open” in “Status”");

    let last = LastRead::of(&Err(Stop::new(Why::SignIn, "Sign in again.")));
    db.remember_website_read(&second.id, &last).unwrap();
    let saved = db.website_export(&second.id).unwrap().unwrap();
    assert_eq!(saved.last, Some(last));
    // Showing it again starts over.
    db.save_website_export(&saved.export).unwrap();
    assert_eq!(db.website_export(&second.id).unwrap().unwrap().last, None);

    db.delete_website_export(&second.id).unwrap();
    assert_eq!(db.website_export(&second.id).unwrap(), None);
    let stop = db.website_export_for(&second.id, "Clients").unwrap_err();
    assert!(stop
        .message
        .contains("“Clients” is not saved on this computer"));
    assert!(db.website_export_for("..", "").is_err());
    assert_eq!(db.website_export_for(&first.id, "").unwrap(), first);
}

#[test]
fn both_languages_find_the_same_problems() {
    let shared: serde_json::Value =
        serde_json::from_str(include_str!("../../../../src/test/web-export.json")).unwrap();
    for case in shared["exports"].as_array().unwrap() {
        let columns: Vec<WebsiteColumn> = serde_json::from_value(case["columns"].clone()).unwrap();
        let number = |name: &str| case[name].as_u64().unwrap() as u32;
        let name = case["name"].as_str().unwrap();
        let found = problems(name, &columns, number("maxPages"), number("maxRows"));
        assert_eq!(serde_json::json!(found), case["problems"], "{name}");
    }
    for case in shared["steps"].as_array().unwrap() {
        let chosen: WebsiteUse = serde_json::from_value(case["website"].clone()).unwrap();
        let found = step_problems(&chosen, case["alsoWeb"] == true);
        assert_eq!(serde_json::json!(found), case["problems"]);
    }
}

#[test]
fn a_backup_takes_the_exports_along() {
    let folder = tempfile::tempdir().unwrap();
    let file = folder.path().join("orchevia.sqlite3");
    let db = crate::db::SqliteDb::open(&file).unwrap();
    db.save_website_export(&export()).unwrap();
    let elsewhere = tempfile::tempdir().unwrap();
    let copy = elsewhere.path().join("copy.db");
    crate::backup::save(&file, &copy, "1.2.0").unwrap();
    let copy = crate::db::SqliteDb::open(&copy).unwrap();
    assert_eq!(copy.website_exports().unwrap()[0].export, export());
}

#[tokio::test]
async fn a_first_page_without_its_button_says_so() {
    // The website calls it “Older” now.
    let mut shop = shop();
    let button = |shop: &mut Shop, change: fn(&mut Thing)| {
        let things = &mut shop.page("/orders?open").things;
        change(things.last_mut().unwrap());
    };
    button(&mut shop, |next| {
        *next = link("Older", "/orders?open&page=2")
    });
    let reading = shop.read().await.unwrap();
    assert_eq!((reading.rows.len(), reading.pages), (10, 1));
    assert_eq!(
        reading.notes,
        ["There was no “Next” on the page, so it read only one page. If the list has more, show it again."]
    );
    // On a day with one page it cannot be pressed.
    button(&mut shop, |next| {
        *next = link("Next", "/orders?open&page=2");
        next.disabled = true;
    });
    let reading = shop.read().await.unwrap();
    assert_eq!((reading.pages, reading.notes.len()), (1, 0));
}

#[tokio::test]
async fn a_list_that_shows_only_a_part_says_so() {
    let mut shop = shop();
    shop.export.next = None;
    shop.list().total = 23;
    let reading = shop.read().await.unwrap();
    assert_eq!(reading.rows.len(), 10);
    assert!(reading.notes[0].contains("has 23 rows, and it showed only 10"));
}

#[tokio::test]
async fn a_page_that_never_rests_is_read_when_the_list_stays_the_same() {
    let mut shop = shop();
    shop.restless = true;
    let reading = shop.read().await.unwrap();
    assert_eq!(reading.rows.len(), 23);
}

#[tokio::test]
async fn a_page_that_does_not_answer_is_never_the_last_one() {
    // While Orchevia looks for "Next" on the first page.
    let mut shop = shop();
    shop.silent = ("/orders?open".into(), 3);
    assert_eq!(shop.read().await.unwrap().rows.len(), 23);
    shop.silent = ("/orders?open".into(), u32::MAX);
    assert_eq!(shop.stops().await, (Why::Failed, NO_ANSWER.into()));
    // And while it looks for the way to the list.
    shop.silent = ("/home".into(), u32::MAX);
    assert_eq!(shop.stops().await, (Why::Failed, NO_ANSWER.into()));
}

/// A person does this step while showing.
async fn show_step(showing: &mut Showing, shop: &mut Shop, thing: &Thing, act: Act) {
    let things = shop.things(&thing.target).await.unwrap().unwrap();
    let (at, target) = showing.check(thing, &act, &things).unwrap();
    let before = shop.look().await.unwrap();
    assert!(shop.press(at, &act).await.unwrap());
    let after = after_step(shop, PACE, &before, &target, &act)
        .await
        .unwrap();
    showing.done(target, act, &after);
}

/// A showing on the page with all orders, and the same website once more.
async fn showing_of(shop: &mut Shop, steps: &[(Thing, Act)]) -> (Showing, Vec<Effect>) {
    let mut showing = Showing::new(&shop.export.id, SHOP, None, false).unwrap();
    let first = showing.begin(&at("/orders")).unwrap();
    shop.go(&first, true);
    let look = shop.look().await.unwrap();
    showing.may_open(&first);
    showing.began(&Settled {
        look,
        new_page: true,
        effect: Some(Effect::Page),
        forgets: false,
    });
    for (thing, act) in steps {
        show_step(&mut showing, shop, thing, act.clone()).await;
    }
    showing.point_at_list();
    let mut lists = shop.lists(10).await.unwrap().unwrap();
    lists[0].this = true;
    let mut things = shop.things(&Target::default()).await.unwrap().unwrap();
    // The person says that nothing leads to a next page.
    things.retain(|thing| thing.target.name != "Next");
    showing.choose(&lists, &things).unwrap();
    let export = showing
        .finish(&Draft {
            name: "Open orders".into(),
            columns: table_of(&lists[0]).columns(),
            max_pages: 5,
            max_rows: 100,
            dropped: Vec::new(),
        })
        .unwrap();
    // It is stored as text and read again.
    let stored = serde_json::to_string(&export).unwrap();
    shop.export = serde_json::from_str(&stored).unwrap();
    assert_eq!(shop.export, export);
    let effects = export.steps.iter().map(|step| step.effect).collect();
    shop.status = "All".into();
    shop.pressed.clear();
    (showing, effects)
}

fn choose_open() -> (Thing, Act) {
    let text = "Open".into();
    (select(), Act::Choose { text })
}

/// The list of choices does nothing until somebody presses "Apply".
fn shop_with_a_button() -> Shop {
    let mut shop = shop();
    shop.goes.clear();
    shop.page("/orders").things.push(link("Apply", "/orders"));
    shop
}

#[tokio::test]
async fn a_choice_that_waits_for_a_button_is_kept_and_done_again() {
    let mut shop = shop_with_a_button();
    let steps = [choose_open(), (link("Apply", "/orders"), Act::Press)];
    let (showing, effects) = showing_of(&mut shop, &steps).await;
    assert_eq!(showing.view().steps.len(), 2, "{:?}", showing.view());
    assert_eq!(effects, [Effect::Field, Effect::Page]);
    let reading = shop.read().await.unwrap();
    assert_eq!(shop.pressed, ["Status", "Apply"]);
    // The 10 open orders of the first page, and not all orders.
    assert_eq!(reading.rows.len(), 10);

    // The website sets the choice back before the button is pressed.
    shop.forgetful = true;
    shop.status = "All".into();
    shop.pressed.clear();
    let (why, message) = shop.stops().await;
    assert_eq!(why, Why::Changed);
    assert!(message.contains("“Status” went back"), "{message}");
    assert_eq!(shop.pressed, ["Status"]);
}

#[tokio::test]
async fn a_choice_that_the_website_took_back_gives_no_result() {
    const BACK: &str = "“Status” went back";
    // Another page comes, or only the rows change. Both can come without it.
    let mut other_page = shop();
    other_page.forgetful = true;
    let mut hidden = shop();
    hidden.goes.clear();
    hidden.hides.insert("Status".into(), "/orders?open".into());
    hidden.export.steps[1].effect = Effect::View;
    assert_eq!(hidden.read().await.unwrap().rows.len(), 23);
    hidden.forgetful = true;
    for mut shop in [other_page, hidden] {
        let (why, message) = shop.stops().await;
        assert_eq!(why, Why::Changed);
        assert!(message.contains(BACK), "{message}");
    }
    // Without the list of choices on the page there is nothing to compare.
    let mut gone = shop();
    gone.forgetful = true;
    for path in ["/orders?open", "/orders?open&page=2", "/orders?open&page=3"] {
        let things = &mut gone.page(path).things;
        things.retain(|thing| thing.target.tag != "select");
    }
    assert_eq!(gone.read().await.unwrap().rows.len(), 23);
}

#[tokio::test]
async fn a_later_step_or_the_next_page_cannot_undo_a_choice_unseen() {
    let more = Thing {
        target: Target {
            tag: "a".into(),
            name: "All columns".into(),
            ..Target::default()
        },
        ..Thing::default()
    };
    let mut shop = shop();
    shop.goes
        .insert("All columns".into(), "/orders?open".into());
    shop.page("/orders?open").things.push(more.clone());
    showing_of(&mut shop, &[choose_open(), (more, Act::Press)]).await;
    shop.export.next = export().next;
    assert_eq!(shop.read().await.unwrap().rows.len(), 23);
    for press in ["All columns", "Next"] {
        shop.status = "All".into();
        shop.undoes = press.into();
        let (why, message) = shop.stops().await;
        assert_eq!(why, Why::Changed, "{press}");
        assert!(message.contains("“Status” went back"), "{message}");
    }
}

/// Some lists of choices only lead to another page and never keep the choice.
#[tokio::test]
async fn a_choice_that_never_stayed_is_no_problem() {
    let mut shop = shop();
    shop.forgetful = true;
    showing_of(&mut shop, &[choose_open()]).await;
    assert_eq!(shop.read().await.unwrap().rows.len(), 10);
}

#[tokio::test]
async fn a_filter_that_only_hides_rows_is_kept_and_has_to_hide_them_again() {
    let mut shop = shop();
    let only = Thing {
        target: Target {
            tag: "a".into(),
            name: "Only open".into(),
            ..Target::default()
        },
        ..Thing::default()
    };
    shop.page("/orders").things.push(only.clone());
    shop.hides.insert("Only open".into(), "/orders?open".into());
    let (_, effects) = showing_of(&mut shop, &[(only, Act::Press)]).await;
    assert_eq!(effects, [Effect::View]);
    assert_eq!(shop.read().await.unwrap().rows.len(), 10);
    // Now it does nothing any more.
    shop.hides.clear();
    let (why, message) = shop.stops().await;
    assert_eq!(why, Why::Changed);
    assert!(message.contains("Nothing happened"), "{message}");
}

#[tokio::test]
async fn what_comes_late_belongs_to_the_last_step() {
    let mut shop = shop_with_a_button();
    let quiet = Thing {
        target: Target {
            tag: "a".into(),
            name: "Slow".into(),
            ..Target::default()
        },
        ..Thing::default()
    };
    shop.page("/orders").things.push(quiet.clone());
    for (thing, act, kept) in [
        (select(), choose_open().1, 1),
        // Until then, it looks as if nothing happened.
        (quiet, Act::Press, 0),
    ] {
        let mut showing = Showing::new(&shop.export.id, SHOP, None, false).unwrap();
        showing.begin(&at("/orders")).unwrap();
        shop.go(&at("/orders"), true);
        show_step(&mut showing, &mut shop, &thing, act).await;
        assert_eq!(showing.view().steps.len(), kept);
        assert_eq!(showing.view().note.is_none(), kept == 1);
        showing.went_on(&shop.look().await.unwrap());
        assert_eq!(showing.view().steps.len(), kept);
        // The rows of a slow server come now.
        shop.go(&at("/orders?open"), false);
        showing.went_on(&shop.look().await.unwrap());
        assert_eq!(showing.view().steps.len(), 1);
        assert_eq!(showing.view().note, None);
        let all = format!("{showing:?}");
        assert!(all.contains("effect: Page"), "{all}");
        assert!(!all.contains("effect: Field"), "{all}");
    }
}

#[tokio::test]
async fn a_list_with_a_double_is_found_only_by_its_name() {
    let mut shop = shop();
    let mut closed = orders(&HEAD, 40, 42);
    closed.name = "Closed orders".into();
    let page = &mut shop.page("/orders").lists;
    page[0].name = "Open orders".into();
    page.push(closed);
    showing_of(&mut shop, &[]).await;
    assert!(shop.export.list.has_double);
    assert_eq!(shop.read().await.unwrap().rows.len(), 3);
    // Today there is no open order, and the website leaves the table out.
    shop.page("/orders").lists.remove(0);
    let (why, message) = shop.stops().await;
    assert_eq!(why, Why::Changed);
    assert!(
        message.contains("“Open orders” is not on the page"),
        "{message}"
    );
}

#[test]
fn an_export_from_before_still_waits_for_another_page() {
    let mut stored = serde_json::to_value(export()).unwrap();
    assert_eq!(stored["steps"][0].get("effect"), None);
    assert_eq!(stored["list"].get("hasDouble"), None);
    stored["steps"][0]
        .as_object_mut()
        .unwrap()
        .remove("newPage");
    let read: WebsiteExport = serde_json::from_value(stored).unwrap();
    assert_eq!(read.steps[0].effect, Effect::Page);
    assert!(!read.list.has_double);
}
