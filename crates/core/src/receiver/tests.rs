//! A made-up Cloudflare on this computer. It answers as the documentation says,
//! and as the real one answered to a made-up token on 1 January 2027. The
//! script itself is tested in `receiver/receiver.test.mjs`.

use super::*;
use crate::business::tests::stand_in::{says, Asked, Says, Stand, Trick};
use std::collections::BTreeMap;
use std::sync::{Arc, Mutex};

/// The same examples as in `receiver/receiver.test.mjs`.
const KEY: &str = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
const DOOR: &str = "5183b90a1c81f63ccda1a1ca9d81be0f";
const VERIFY: &str = "40652f516c144ba2787637d504027bd0";
const TOKEN: &str = "cfut_made-up-token-of-a-test";

#[derive(Default)]
struct World {
    /// Id and name.
    accounts: Vec<(String, &'static str)>,
    workers: Option<String>,
    /// What is in each Worker, and its key if it is a receiver.
    scripts: BTreeMap<String, (String, String)>,
    public: Vec<String>,
    /// How often a receiver does not answer yet.
    not_yet: usize,
    taken_names: usize,
}

fn fine(result: Value) -> Says {
    says(
        200,
        json!({ "success": true, "errors": [], "messages": [], "result": result }),
    )
}

fn refuses(status: u16, code: i64, message: &str) -> Says {
    let errors = json!([{ "code": code, "message": message }]);
    says(
        status,
        json!({ "success": false, "errors": errors, "messages": [], "result": null }),
    )
}

fn nothing(status: u16) -> Says {
    Says {
        status,
        ..Says::default()
    }
}

/// What is at Cloudflare after an upload.
fn uploaded(key: &str) -> String {
    format!("{SCRIPT}{}\n", owner(key))
}

/// The parts of an upload: name, kind, content.
fn parts(asked: &Asked) -> Vec<(String, String, String)> {
    let edge = asked
        .h("content-type")
        .strip_prefix("multipart/form-data; boundary=");
    let edge = format!("--{}", edge.unwrap());
    let body = String::from_utf8(asked.body.clone()).unwrap();
    let body = body.strip_suffix(&format!("{edge}--\r\n")).unwrap();
    let read = |part: &str| {
        let (head, content) = part.split_once("\r\n\r\n").unwrap();
        let after = |mark: &str| head.split_once(mark).unwrap().1.to_string();
        let name = after("name=\"").split('"').next().unwrap().to_string();
        let kind = after("Content-Type: ");
        (name, kind, content.strip_suffix("\r\n").unwrap().into())
    };
    body.split(&format!("{edge}\r\n"))
        .skip(1)
        .map(read)
        .collect()
}

impl World {
    fn answer(&mut self, asked: &Asked) -> Says {
        if let Some(rest) = asked.path.strip_prefix("/worker/") {
            return self.worker(asked, rest);
        }
        let path: Vec<&str> = asked.path.split('/').skip(1).collect();
        if asked.h("authorization") != format!("Bearer {TOKEN}") {
            return refuses(403, 9109, "Invalid access token");
        }
        match (asked.method.as_str(), &path[..]) {
            ("GET", ["accounts"]) => fine(
                (self.accounts.iter())
                    .map(|(id, name)| json!({ "id": id, "name": name }))
                    .collect(),
            ),
            (_, ["accounts", id, rest @ ..]) if *id == self.accounts[0].0 => {
                self.account(asked, rest)
            }
            _ => refuses(404, 7003, "No route for the URI"),
        }
    }

    fn account(&mut self, asked: &Asked, path: &[&str]) -> Says {
        match (asked.method.as_str(), path) {
            ("GET", ["workers", "subdomain"]) => match &self.workers {
                Some(name) => fine(json!({ "subdomain": name })),
                None => refuses(404, 10007, "There is no subdomain"),
            },
            ("PUT", ["workers", "subdomain"]) => {
                if self.taken_names > 0 {
                    self.taken_names -= 1;
                    return refuses(409, 10031, "Subdomain is unavailable");
                }
                let name = asked.json()["subdomain"].as_str().unwrap().to_string();
                self.workers = Some(name.clone());
                fine(json!({ "subdomain": name }))
            }
            ("GET", ["workers", "scripts"]) => {
                fine(self.scripts.keys().map(|id| json!({ "id": id })).collect())
            }
            ("GET", ["workers", "scripts", name, "content", "v2"]) => Says {
                status: 200,
                body: self.scripts[*name].0.clone().into_bytes(),
                ..Says::default()
            },
            ("PUT", ["workers", "scripts", name]) => {
                let parts = parts(asked);
                let [(one, settings_kind, settings), (two, script_kind, script)] = &parts[..]
                else {
                    panic!("{parts:?}")
                };
                assert_eq!(one, "metadata");
                assert_eq!(settings_kind, "application/json");
                assert_eq!(script_kind, "application/javascript+module");
                let settings: Value = serde_json::from_str(settings).unwrap();
                assert_eq!(settings["main_module"], two.as_str());
                let secret = settings["bindings"][1]["text"].as_str().unwrap();
                let new = (script.clone(), secret.to_string());
                self.scripts.insert(name.to_string(), new);
                fine(json!({ "id": name }))
            }
            ("POST", ["workers", "scripts", name, "subdomain"]) => {
                assert_eq!(
                    asked.json(),
                    json!({ "enabled": true, "previews_enabled": false })
                );
                self.public.push(name.to_string());
                fine(asked.json())
            }
            _ => refuses(404, 7003, "No route for the URI"),
        }
    }

    /// `receiver.js` in short.
    fn worker(&mut self, asked: &Asked, rest: &str) -> Says {
        let (name, question) = rest.split_once('/').unwrap();
        let (name, account) = name.split_once('.').unwrap();
        let known = self.scripts.get(name);
        let here = self.workers.as_deref() == Some(account);
        let Some((_, key)) =
            known.filter(|_| here && question == "check" && self.public.iter().any(|n| n == name))
        else {
            return Says {
                status: 404,
                body: b"error code: 1042".to_vec(),
                ..Says::default()
            };
        };
        if self.not_yet > 0 {
            self.not_yet -= 1;
            return nothing(522);
        }
        if asked.h("authorization") != format!("Bearer {key}") {
            return nothing(401);
        }
        says(200, json!({ "ok": true, "version": 1, "waiting": 0 }))
    }
}

struct Bench {
    world: Arc<Mutex<World>>,
    stand: Stand,
    places: Places,
}

impl Bench {
    /// An account with one person, a name for its Workers and nothing else.
    fn new() -> Self {
        let world = Arc::new(Mutex::new(World {
            accounts: vec![(
                uuid::Uuid::new_v4().simple().to_string(),
                "Emma@example.com's Account",
            )],
            workers: Some("emma".into()),
            ..World::default()
        }));
        let inner = Arc::clone(&world);
        let stand = Stand::start(move |asked| inner.lock().unwrap().answer(asked));
        let places = Places {
            api: stand.url(),
            worker: format!("{}/worker/{{name}}.{{account}}", stand.url()),
        };
        Self {
            world,
            stand,
            places,
        }
    }

    fn world(&self) -> std::sync::MutexGuard<'_, World> {
        self.world.lock().unwrap()
    }

    /// A Worker that is there already.
    fn has(&self, name: &str, script: &str, key: &str) {
        let mut world = self.world();
        world
            .scripts
            .insert(name.into(), (script.into(), key.into()));
        world.public.push(name.into());
    }

    async fn set_up(&self, known: Option<&str>) -> Result<Made, String> {
        set_up_at(&self.places, TOKEN, known).await
    }

    /// Nothing secret is in it.
    async fn fails(&self, known: Option<&str>) -> String {
        let error = self.set_up(known).await.unwrap_err();
        assert!(!error.contains(TOKEN) && !error.contains(KEY), "{error}");
        error
    }

    fn address(&self, name: &str, account: &str) -> String {
        self.places.worker(name, account)
    }

    fn uploads(&self) -> usize {
        let asked = self.stand.asked();
        let is_upload = |one: &&Asked| one.h("content-type").starts_with("multipart/");
        asked.iter().filter(is_upload).count()
    }
}

#[test]
fn the_words_are_the_same_as_in_the_script() {
    assert_eq!(word("door", KEY), DOOR);
    assert_eq!(verify_word(KEY), VERIFY);
    assert_eq!(verify_word(&format!(" {KEY}\n")), VERIFY);
    assert_eq!(
        inbound_address(
            "https://orchevia-receiver.emma.workers.dev/",
            KEY,
            "whatsapp"
        ),
        format!("https://orchevia-receiver.emma.workers.dev/in/{DOOR}/whatsapp")
    );
    assert!(SCRIPT.starts_with(MARK));
    let (one, other) = (new_key(), new_key());
    assert!(is_key(&one) && one.len() == 64 && one != other);
}

/// The app runs them as commands, on any thread.
#[test]
fn they_can_run_in_the_background() {
    fn fits<T: Send>(_: T) {}
    fits(set_up(TOKEN, None));
    fits(take("", KEY, "whatsapp", 0));
    fits(check("", KEY));
}

#[test]
fn the_link_asks_for_two_permissions_only() {
    let link = reqwest::Url::parse(TOKEN_LINK).unwrap();
    assert_eq!(link.host_str(), Some("dash.cloudflare.com"));
    let parts: BTreeMap<String, String> = link.query_pairs().into_owned().collect();
    let keys: Value = serde_json::from_str(&parts["permissionGroupKeys"]).unwrap();
    assert_eq!(
        keys,
        json!([
            { "key": "workers_scripts", "type": "edit" },
            { "key": "account_settings", "type": "read" }
        ])
    );
    assert_eq!(parts["accountId"], "*");
    assert_eq!(parts["zoneId"], "all");
    assert_eq!(parts["name"], "Orchevia receiver");
}

#[tokio::test]
async fn a_first_receiver() {
    let bench = Bench::new();
    bench.world().not_yet = 3;
    let made = bench.set_up(None).await.unwrap();
    assert_eq!(made.address, bench.address(NAME, "emma"));
    assert!(is_key(&made.key));
    assert!(!format!("{made:?}").contains(&made.key));

    let world = bench.world();
    let (script, key) = &world.scripts[NAME];
    assert_eq!(*script, uploaded(&made.key));
    assert!(!script.contains(&made.key));
    assert_eq!(*key, made.key);
    assert_eq!(world.public, [NAME]);
    drop(world);
    let asked = bench.stand.asked();
    let upload = asked.iter().find(|one| one.method == "PUT").unwrap();
    let settings: Value = serde_json::from_str(&parts(upload)[0].2).unwrap();
    assert_eq!(
        settings,
        json!({
            "main_module": "receiver.js",
            "compatibility_date": "2026-12-01",
            "bindings": [
                { "type": "durable_object_namespace", "name": "BOX", "class_name": "Box" },
                { "type": "secret_text", "name": "KEY", "text": made.key },
            ],
            "exports": { "Box": { "type": "durable-object", "storage": "sqlite" } },
            "observability": { "enabled": false },
        })
    );
}

#[tokio::test]
async fn an_update_keeps_the_addresses() {
    let bench = Bench::new();
    bench.has(NAME, "export default {}", "");
    bench.has("orchevia-receiver-2", "// orchevia-receiver: old", KEY);
    let made = bench.set_up(Some(&format!("{KEY}\n"))).await.unwrap();
    assert_eq!(made.key, KEY);
    assert_eq!(made.address, bench.address("orchevia-receiver-2", "emma"));
    let world = bench.world();
    assert_eq!(world.scripts.len(), 2);
    assert_eq!(world.scripts[NAME].0, "export default {}");
    assert_eq!(world.scripts["orchevia-receiver-2"].0, uploaded(KEY));
}

#[tokio::test]
async fn a_receiver_that_was_deleted_comes_back_at_its_address() {
    let bench = Bench::new();
    let made = bench.set_up(Some(KEY)).await.unwrap();
    assert_eq!(made.key, KEY);
    assert_eq!(made.address, bench.address(NAME, "emma"));
}

#[tokio::test]
async fn one_that_does_not_answer_is_repaired() {
    // Somebody changed its key at Cloudflare and closed its address.
    let bench = Bench::new();
    bench.has(NAME, &uploaded(KEY), "changed");
    bench.world().public.clear();
    let made = bench.set_up(Some(KEY)).await.unwrap();
    assert_eq!(made.address, bench.address(NAME, "emma"));
    assert_eq!(bench.world().scripts.len(), 1);
}

#[tokio::test]
async fn nothing_of_others_is_replaced() {
    // Another Worker with this name, also when this computer had a receiver.
    for known in [None, Some(KEY)] {
        let bench = Bench::new();
        bench.has(NAME, "export default { fetch() {} }", "");
        let made = bench.set_up(known).await.unwrap();
        assert_eq!(made.address, bench.address("orchevia-receiver-2", "emma"));
        assert_eq!(
            bench.world().scripts[NAME].0,
            "export default { fetch() {} }"
        );
    }
    // The receiver of another computer goes on working.
    for known in [None, Some(KEY)] {
        let bench = Bench::new();
        bench.has(NAME, SCRIPT, &"f".repeat(64));
        let made = bench.set_up(known).await.unwrap();
        assert_eq!(made.address, bench.address("orchevia-receiver-2", "emma"));
        assert_eq!(bench.world().scripts[NAME].1, "f".repeat(64));
    }
    // Also when it does not answer, so that nobody can ask it.
    let bench = Bench::new();
    let other = "f".repeat(64);
    bench.has(NAME, &uploaded(&other), &other);
    bench.world().public.clear();
    let made = bench.set_up(Some(KEY)).await.unwrap();
    assert_eq!(made.address, bench.address("orchevia-receiver-2", "emma"));
    assert_eq!(bench.world().scripts[NAME].1, other);

    // All names are taken.
    let bench = Bench::new();
    for number in 2..=MOST_NAMES {
        bench.has(&format!("{NAME}-{number}"), "x", "");
    }
    bench.has(NAME, "x", "");
    let error = bench.fails(None).await;
    assert!(
        error.starts_with("There are already 9 receivers"),
        "{error}"
    );
    assert_eq!(bench.uploads(), 0);
}

#[tokio::test]
async fn a_new_account_gets_a_neutral_name() {
    let bench = Bench::new();
    bench.world().workers = None;
    bench.world().taken_names = 1;
    let made = bench.set_up(None).await.unwrap();
    let name = bench.world().workers.clone().unwrap();
    let letters = name.strip_prefix("receiver-").unwrap();
    assert!(letters.len() == 8 && letters.bytes().all(|b| b.is_ascii_lowercase()));
    assert_eq!(made.address, bench.address(NAME, &name));

    // The name of an account that has one never changes, whatever is wrong.
    for odd in [
        fine(json!({ "subdomain": "bäckerei" })),
        fine(json!({ "subdomain": "" })),
        refuses(404, 7003, "No route for the URI"),
    ] {
        let bench = Bench::new();
        bench
            .stand
            .trick("GET", Trick::Answer(fine(json!([{ "id": "a1" }]))));
        bench.stand.trick("/workers/subdomain", Trick::Answer(odd));
        bench.fails(None).await;
        assert!(bench.stand.asked().iter().all(|one| one.method == "GET"));
    }

    // Some other reason than a name that is taken.
    let bench = Bench::new();
    bench.world().workers = None;
    let no = refuses(400, 10099, "You need to verify your email address");
    bench.stand.trick("PUT", Trick::Answer(no));
    assert_eq!(
        bench.fails(None).await,
        "Cloudflare refused this (error 400). Cloudflare says: You need to verify your email address"
    );
    assert_eq!(bench.uploads(), 0);
}

#[tokio::test]
async fn a_wrong_token() {
    let bench = Bench::new();
    for (token, start) in [
        ("  ", "Paste the token"),
        ("Bearer something", "This is not a token"),
        ("tökén", "This is not a token"),
        (
            "cfut_of-somebody-else",
            "Cloudflare does not accept this token",
        ),
    ] {
        let error = set_up_at(&bench.places, token, None).await.unwrap_err();
        assert!(error.starts_with(start), "{error}");
    }
    // What the real one says to something that is no token.
    let no = refuses(400, 6003, "Invalid request headers");
    bench.stand.trick("GET /accounts", Trick::Answer(no));
    let error = bench.fails(None).await;
    assert!(error.starts_with("Cloudflare does not accept this token"));
}

#[tokio::test]
async fn a_token_without_a_permission() {
    let bench = Bench::new();
    for step in ["/workers/subdomain", "/workers/scripts", "PUT", "POST"] {
        let no = refuses(403, 10000, &format!("Authentication error {TOKEN}"));
        bench.stand.trick(step, Trick::Answer(no));
        let error = bench.set_up(None).await.unwrap_err();
        assert_eq!(
            error,
            "This token is not allowed to make the receiver. Make a new token with the link, and leave its two permissions as they are. Cloudflare says: Authentication error •••",
            "{step}"
        );
    }
    bench.world().accounts.clear();
    let error = bench.fails(None).await;
    assert!(error.starts_with("This token opens no Cloudflare account"));
}

#[tokio::test]
async fn a_token_for_two_accounts() {
    let bench = Bench::new();
    bench.world().accounts.push(("b2".into(), "Bakery"));
    let error = bench.fails(None).await;
    assert!(
        error.starts_with("This token opens several Cloudflare accounts: “Emma@example.com’s Account”, “Bakery”. Make the token for one account"),
        "{error}"
    );
    assert_eq!(bench.uploads(), 0);
}

#[tokio::test]
async fn cloudflare_has_a_bad_day() {
    let bench = Bench::new();
    for (says, start) in [
        (
            refuses(429, 10429, "Slow down"),
            "Cloudflare gets too many requests",
        ),
        (
            refuses(500, 10013, "Unknown"),
            "Cloudflare has a problem right now (error 500)",
        ),
        (
            nothing(502),
            "Cloudflare has a problem right now (error 502)",
        ),
        (nothing(200), "The answer of Cloudflare cannot be read."),
    ] {
        bench.stand.trick("GET /accounts", Trick::Answer(says));
        let error = bench.fails(None).await;
        assert!(error.starts_with(start), "{error}");
    }
    bench.stand.trick("PUT", Trick::HangUp);
    let error = bench.fails(None).await;
    assert!(error.starts_with("The connection to 127.0.0.1"), "{error}");
}

#[tokio::test]
async fn a_second_try_goes_on_with_the_same_receiver() {
    let bench = Bench::new();
    bench.world().not_yet = usize::MAX;
    let error = bench.fails(None).await;
    assert!(
        error.starts_with("The receiver is at Cloudflare now, but it does not answer yet."),
        "{error}"
    );
    let first = bench.world().scripts[NAME].1.clone();
    bench.world().not_yet = 0;
    let made = bench.set_up(None).await.unwrap();
    assert_eq!(made.key, first);
    assert_eq!(made.address, bench.address(NAME, "emma"));
    assert_eq!(bench.world().scripts.len(), 1);
}

// -- Taking letters ---------------------------------------------------------------------------

/// A receiver with three letters of one source, at most two at once.
fn full() -> Stand {
    let mut letters: Vec<i64> = vec![11, 12, 13];
    Stand::start(move |asked| {
        if asked.h("authorization") != format!("Bearer {KEY}") {
            return nothing(401);
        }
        if asked.path == "/check" {
            return says(
                200,
                json!({ "ok": true, "version": 1, "waiting": letters.len() }),
            );
        }
        assert_eq!(asked.path, "/take");
        assert_eq!(asked.q("source"), "whatsapp");
        assert_eq!(asked.q("limit"), "100");
        let after: i64 = asked.q("after").parse().unwrap();
        letters.retain(|id| *id > after);
        let some: Vec<Value> = (letters.iter().take(2))
            .map(|id| {
                json!({
                    "id": id,
                    "at": 1_798_761_600_000_i64,
                    "headers": { "x-hub-signature-256": "sha256=abc" },
                    "body": format!("{{\"n\":{id},\"text\":\"Grüße 👋\"}}"),
                })
            })
            .collect();
        says(200, json!({ "letters": some, "more": letters.len() > 2 }))
    })
}

#[tokio::test]
async fn letters_come_until_this_computer_has_them() {
    let stand = full();
    let address = format!("{}/", stand.url());
    let next = |after| take(&address, KEY, "whatsapp", after);
    let first = next(0).await.unwrap();
    assert!(first.more);
    assert_eq!(first.letters.len(), 2);
    assert_eq!(first.letters[0].id, 11);
    assert_eq!(first.letters[0].at, 1_798_761_600_000);
    assert_eq!(first.letters[0].body, "{\"n\":11,\"text\":\"Grüße 👋\"}");
    assert_eq!(
        first.letters[0].headers["x-hub-signature-256"],
        "sha256=abc"
    );
    assert_eq!(next(-5).await.unwrap(), first);
    assert_eq!(check(&address, KEY).await, Ok(3));

    let rest = next(12).await.unwrap();
    assert!(!rest.more);
    assert_eq!(rest.letters.len(), 1);
    assert_eq!(check(&address, KEY).await, Ok(1));
    let none = next(13).await.unwrap();
    assert!(none.letters.is_empty() && !none.more);
}

#[tokio::test]
async fn what_can_go_wrong_with_a_receiver() {
    let stand = full();
    let wrong = "f".repeat(64);
    let error = take(&stand.url(), &wrong, "whatsapp", 0).await.unwrap_err();
    assert!(
        error.starts_with("The receiver does not accept the key of this computer."),
        "{error}"
    );
    assert!(check(&stand.url(), &wrong).await.is_err());

    let page = |status, text: &str| Says {
        status,
        body: text.into(),
        ..Says::default()
    };
    for (answer, start) in [
        (
            page(404, "error code: 1042"),
            "The receiver is not there any more.",
        ),
        (
            page(429, ""),
            "The free requests of your Cloudflare account are used up for today.",
        ),
        (
            page(403, "error code: 1027"),
            "The free requests of your Cloudflare account are used up for today.",
        ),
        (page(503, ""), "The receiver cannot work right now."),
        (
            page(500, "error code: 1101"),
            "The receiver has a problem right now (error 500).",
        ),
        (
            page(302, ""),
            "Something else answered at the address of the receiver.",
        ),
        (
            page(200, "<html>Welcome to the hotel</html>"),
            "Something else answered at the address of the receiver.",
        ),
    ] {
        stand.trick("/take", Trick::Answer(answer.clone()));
        stand.trick("/check", Trick::Answer(answer));
        let one = take(&stand.url(), KEY, "whatsapp", 0).await.unwrap_err();
        let other = check(&stand.url(), KEY).await.unwrap_err();
        assert!(one.starts_with(start), "{one}");
        assert_eq!(one, other);
    }
    // Nothing was forgotten in all of this.
    assert_eq!(check(&stand.url(), KEY).await, Ok(3));

    // Nobody listens there.
    let port = {
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        listener.local_addr().unwrap().port()
    };
    let nobody = format!("http://127.0.0.1:{port}");
    let error = take(&nobody, KEY, "whatsapp", 0).await.unwrap_err();
    assert!(error.contains("cannot be reached"), "{error}");
    for (address, key) in [("not an address", KEY), (nobody.as_str(), "a\nb")] {
        let error = take(address, key, "whatsapp", 0).await.unwrap_err();
        assert!(error.starts_with("The address or the key of the receiver is not valid."));
    }
    // The key never goes over an open line.
    let error = check("http://receiver.example", KEY).await.unwrap_err();
    assert!(
        error.contains("https://") && !error.contains(KEY),
        "{error}"
    );
}
