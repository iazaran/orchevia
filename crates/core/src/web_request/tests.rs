use super::*;
use std::io::{Read, Write};
use std::net::TcpListener;

const PARITY: &str = include_str!("../../../../src/test/web-request.json");

#[derive(Deserialize)]
struct Fixture {
    vars: HashMap<String, String>,
    addresses: Vec<(WebRequest, String)>,
    bodies: Vec<(String, Option<String>)>,
    problems: Vec<(WebRequest, Vec<(bool, String)>)>,
}

#[test]
fn addresses_bodies_and_problems_match_the_shared_fixture() {
    let fixture: Fixture = serde_json::from_str(PARITY).unwrap();
    for (request, expected) in &fixture.addresses {
        assert_eq!(&address(request, &fixture.vars).unwrap(), expected);
    }
    for (template, expected) in &fixture.bodies {
        let body = json_body(template, &fixture.vars);
        assert_eq!(
            body.as_ref().ok(),
            expected.as_ref(),
            "{template}: {body:?}"
        );
    }
    for (request, expected) in &fixture.problems {
        assert_eq!(&problems(request), expected);
    }
}

#[test]
fn a_missing_value_is_named_and_nothing_is_sent() {
    let request = WebRequest {
        url: "https://example.com/{{input.gone}}".into(),
        ..Default::default()
    };
    assert!(address(&request, &HashMap::new())
        .unwrap_err()
        .contains("input.gone"));
    assert!(json_body(r#"{"a":"{{input.gone}}"}"#, &HashMap::new())
        .unwrap_err()
        .contains("input.gone"));
}

#[test]
fn base64_matches_known_values() {
    for (plain, coded) in [
        ("", ""),
        ("a", "YQ=="),
        ("ab", "YWI="),
        ("a:bc", "YTpiYw=="),
    ] {
        assert_eq!(base64(plain.as_bytes()), coded);
        assert_eq!(from_base64(coded).unwrap(), plain.as_bytes());
    }
}

/// Answers one request after another and hands over what it was sent.
fn serve(answers: Vec<String>) -> (String, std::thread::JoinHandle<Vec<String>>) {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let base = format!("http://{}", listener.local_addr().unwrap());
    let served = std::thread::spawn(move || {
        let mut seen = Vec::new();
        for answer in answers {
            let (mut stream, _) = listener.accept().unwrap();
            let mut text = Vec::new();
            let mut buffer = [0u8; 4096];
            loop {
                let count = stream.read(&mut buffer).unwrap();
                text.extend_from_slice(&buffer[..count]);
                let so_far = String::from_utf8_lossy(&text).to_string();
                let Some((head, body)) = so_far.split_once("\r\n\r\n") else {
                    continue;
                };
                let wanted: usize = head
                    .lines()
                    .find_map(|l| {
                        l.to_lowercase()
                            .strip_prefix("content-length: ")?
                            .parse()
                            .ok()
                    })
                    .unwrap_or(0);
                if body.len() >= wanted || count == 0 {
                    break;
                }
            }
            seen.push(String::from_utf8_lossy(&text).to_string());
            stream.write_all(answer.as_bytes()).unwrap();
        }
        seen
    });
    (base, served)
}

fn answer(status: &str, headers: &str, body: &str) -> String {
    format!(
        "HTTP/1.1 {status}\r\nConnection: close\r\nContent-Length: {}\r\n{headers}\r\n{body}",
        body.len()
    )
}

async fn go(request: &WebRequest, tries: u32) -> Result<Answer, Failed> {
    let vars = HashMap::from([("input.q".to_string(), "a b&c".to_string())]);
    let flag = Arc::new(AtomicBool::new(false));
    let limit = Duration::from_secs(10);
    send(
        request,
        &vars,
        limit,
        tries,
        |_| Duration::ZERO,
        &flag,
        Reach {
            typed: true,
            ..Reach::default()
        },
        None,
    )
    .await
}

fn key(name: &str, value: &str, host: &str) {
    let db = crate::db::SqliteDb::open_in_memory().unwrap();
    crate::keys::save(&db, name, Some(value), &[host.to_string()]).unwrap();
}

#[tokio::test]
async fn sends_a_signed_form_and_hides_the_key_in_the_answer() {
    key("web-form", "secret-token-123", "127.0.0.1");
    let (base, served) = serve(vec![answer(
        "200 OK",
        "Content-Type: application/json\r\n",
        r#"{"you":"sent secret-token-123"}"#,
    )]);
    let request = WebRequest {
        method: Method::Post,
        url: format!("{base}/items"),
        query: vec![Pair {
            name: "q".into(),
            value: "{{input.q}}".into(),
        }],
        body: Some(Body::Form {
            fields: vec![Pair {
                name: "text".into(),
                value: "{{input.q}}".into(),
            }],
        }),
        auth: Some(Auth::Bearer {
            key: "web-form".into(),
        }),
        ..Default::default()
    };
    let got = go(&request, 1).await.unwrap();
    assert_eq!(got.text, r#"{"you":"sent •••"}"#);
    assert_eq!((got.status, got.cut), (200, false));
    let sent = served.join().unwrap().remove(0);
    assert!(sent.starts_with("POST /items?q=a%20b%26c HTTP/1.1"));
    assert!(sent.contains("authorization: Bearer secret-token-123"));
    assert!(sent.contains("application/x-www-form-urlencoded"));
    assert!(sent.ends_with("text=a%20b%26c"));
}

#[tokio::test]
async fn a_header_can_have_a_word_before_the_key() {
    key("web-bot", "secret-token-654", "127.0.0.1");
    let (url, served) = serve(vec![answer("200 OK", "", "Bot secret-token-654")]);
    let request = WebRequest {
        url,
        auth: Some(Auth::Header {
            key: "web-bot".into(),
            name: "Authorization".into(),
            prefix: " Bot ".into(),
        }),
        ..Default::default()
    };
    assert_eq!(go(&request, 1).await.unwrap().text, "Bot •••");
    let sent = served.join().unwrap().remove(0);
    assert!(sent.contains("authorization: Bot secret-token-654\r\n"));
}

#[tokio::test]
async fn a_key_never_goes_to_another_host_or_over_plain_http() {
    key("web-host", "secret-token-456", "api.example.com");
    let mut request = WebRequest {
        url: "https://evil.example.net/".into(),
        auth: Some(Auth::Header {
            key: "web-host".into(),
            name: "X-Api-Key".into(),
            prefix: String::new(),
        }),
        ..Default::default()
    };
    let error = go(&request, 1).await.unwrap_err().message;
    assert!(error.contains("may not go to evil.example.net"), "{error}");
    request.url = "http://api.example.com/".into();
    let error = go(&request, 1).await.unwrap_err().message;
    assert!(error.contains("https://"), "{error}");
    request.url = "https://user:pass@api.example.com/".into();
    let error = go(&request, 1).await.unwrap_err().message;
    assert!(error.contains("Leave the user name"), "{error}");
}

#[tokio::test]
async fn a_redirect_does_not_carry_a_key_to_another_host() {
    key("web-move", "secret-token-789", "127.0.0.1");
    let (base, served) = serve(vec![answer(
        "302 Found",
        "Location: http://localhost:9/taken\r\n",
        "",
    )]);
    let mut request = WebRequest {
        url: base,
        auth: Some(Auth::Query {
            key: "web-move".into(),
            name: "api_key".into(),
        }),
        ..Default::default()
    };
    let error = go(&request, 3).await.unwrap_err().message;
    assert!(error.contains("sent the request on"), "{error}");
    assert!(!error.contains("secret-token"), "{error}");
    assert_eq!(served.join().unwrap().len(), 1);
    // Somebody typed the key into a header instead of choosing it.
    let (base, served) = serve(vec![answer(
        "307 Temporary Redirect",
        "Location: http://localhost:9/taken\r\n",
        "",
    )]);
    request.url = base;
    request.auth = None;
    request.headers = serde_json::from_value(serde_json::json!([
        {"name": "X-Api-Key", "value": "typed-token-456"}
    ]))
    .unwrap();
    let error = go(&request, 3).await.unwrap_err().message;
    assert!(error.contains("sent the request on"), "{error}");
    assert_eq!(served.join().unwrap().len(), 1);
    request.headers.clear();
    // Without a key it is an ordinary redirect.
    let (end, last) = serve(vec![answer("200 OK", "", "here")]);
    let (base, first) = serve(vec![answer(
        "302 Found",
        &format!("Location: {end}/b\r\n"),
        "",
    )]);
    request.url = base;
    assert_eq!(go(&request, 1).await.unwrap().text, "here");
    first.join().unwrap();
    last.join().unwrap();
}

#[tokio::test]
async fn a_signed_request_follows_the_same_site_and_is_sent_once() {
    key("web-same", "secret-token-321", "127.0.0.1");
    let (base, served) = serve(vec![
        answer("302 Found", "Location: /b\r\n", ""),
        answer(
            "429 Too Many Requests",
            "",
            r#"{"key":"secret\u002dtoken-321","n":1}"#,
        ),
    ]);
    let request = WebRequest {
        method: Method::Post,
        url: format!("{base}/a?note=private"),
        body: Some(Body::Text { text: "hi".into() }),
        auth: Some(Auth::Bearer {
            key: "web-same".into(),
        }),
        ..Default::default()
    };
    // The first page may have done the work, so the start is not repeated.
    let failed = go(&request, 3).await.unwrap_err();
    assert!(
        failed.message.contains(r#"{"key":"•••","n":1}"#),
        "{failed:?}"
    );
    let sent = served.join().unwrap();
    assert_eq!(sent.len(), 2);
    assert!(sent[1].starts_with("GET /b "));
    assert!(sent[1].contains("authorization: Bearer secret-token-321"));
    // The next page does not learn what was in the first address.
    assert!(!sent[1].to_lowercase().contains("referer"), "{}", sent[1]);
}

#[tokio::test]
async fn after_a_redirect_nobody_says_that_the_first_service_did_nothing() {
    let on = |to: &str| answer("303 See Other", &format!("Location: {to}\r\n"), "");
    let ends = [
        answer("404 Not Found", "", "no such page"),
        answer("429 Too Many Requests", "", ""),
    ];
    for end in ends {
        for (method, arrived) in [(Method::Post, Arrived::Maybe), (Method::Get, Arrived::No)] {
            let (base, served) = serve(vec![on("/done"), end.clone()]);
            let request = WebRequest {
                method,
                url: format!("{base}/orders"),
                ..Default::default()
            };
            let failed = go(&request, 1).await.unwrap_err();
            assert_eq!(failed.arrived, arrived, "{method:?} {}", failed.message);
            served.join().unwrap();
        }
    }
    // A redirect that is not followed says as little.
    let (base, served) = serve(vec![on("http://10.255.255.1/done")]);
    let request = WebRequest {
        method: Method::Post,
        url: format!("{base}/orders"),
        ..Default::default()
    };
    let vars = HashMap::new();
    let flag = Arc::new(AtomicBool::new(false));
    let reach = Reach {
        typed: true,
        only_here: true,
        ..Reach::default()
    };
    let limit = Duration::from_secs(10);
    let wait = |_| Duration::ZERO;
    let failed = send(&request, &vars, limit, 1, wait, &flag, reach, None);
    let failed = failed.await.unwrap_err();
    assert_eq!(failed.arrived, Arrived::Maybe, "{}", failed.message);
    served.join().unwrap();
    // Without a redirect the answer is about the request itself.
    let (base, served) = serve(vec![answer("404 Not Found", "", "")]);
    let request = WebRequest {
        method: Method::Post,
        url: base,
        ..Default::default()
    };
    assert_eq!(go(&request, 1).await.unwrap_err().arrived, Arrived::No);
    served.join().unwrap();
}

#[tokio::test]
async fn tries_again_only_when_that_can_help_and_is_safe() {
    // Too many requests: this one was not looked at.
    let wait = answer("429 Too Many Requests", "Retry-After: 0\r\n", "later");
    let (url, served) = serve(vec![wait, answer("200 OK", "", "done")]);
    let mut request = WebRequest {
        method: Method::Post,
        url,
        ..Default::default()
    };
    let got = go(&request, 3).await.unwrap();
    assert_eq!((got.text.as_str(), got.tries), ("done", 2));
    served.join().unwrap();
    let busy = || answer("503 Service Unavailable", "Retry-After: 0\r\n", "later");
    let (url, served) = serve(vec![busy()]);
    request.url = url;
    assert!(go(&request, 3).await.is_err());
    served.join().unwrap();
    let (url, served) = serve(vec![busy(), answer("200 OK", "", "done")]);
    let look = WebRequest {
        url,
        ..Default::default()
    };
    assert_eq!(go(&look, 3).await.unwrap().tries, 2);
    served.join().unwrap();
    // The service may have done the work before it failed.
    let (url, served) = serve(vec![answer("500 Internal Server Error", "", "")]);
    request.url = url;
    let failed = go(&request, 3).await.unwrap_err();
    assert_eq!(
        failed.message,
        "127.0.0.1 answered 500 Internal Server Error."
    );
    assert_eq!(failed.answer.unwrap().tries, 1);
    served.join().unwrap();
    let (url, served) = serve(vec![answer("404 Not Found", "", "no such item")]);
    request.url = url;
    request.method = Method::Get;
    let failed = go(&request, 3).await.unwrap_err();
    assert_eq!(
        failed.message,
        "127.0.0.1 answered 404 Not Found: no such item"
    );
    served.join().unwrap();
    let (url, served) = serve(vec![answer("401 Unauthorized", "", "")]);
    request.url = url;
    let failed = go(&request, 1).await.unwrap_err();
    assert!(failed.message.contains("choose one under Sign in"));
    served.join().unwrap();
}

#[tokio::test]
async fn long_answers_are_cut_and_files_are_refused() {
    let long = "x".repeat(MAX_ANSWER + 5);
    let (url, _served) = serve(vec![answer("200 OK", "", &long)]);
    let mut request = WebRequest {
        url,
        ..Default::default()
    };
    let got = go(&request, 1).await.unwrap();
    assert_eq!((got.text.len(), got.cut), (MAX_ANSWER, true));
    let (url, served) = serve(vec![answer(
        "200 OK",
        "Content-Type: image/png\r\n",
        "\0\0",
    )]);
    request.url = url;
    let error = go(&request, 1).await.unwrap_err().message;
    assert_eq!(
        error,
        "127.0.0.1 answered with a file (image/png), not with text."
    );
    served.join().unwrap();
}

#[tokio::test]
async fn a_cancelled_run_stops_waiting_for_an_answer() {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let request = WebRequest {
        url: format!("http://{}", listener.local_addr().unwrap()),
        ..Default::default()
    };
    let flag = Arc::new(AtomicBool::new(false));
    let stop = Arc::clone(&flag);
    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_millis(200));
        stop.store(true, Ordering::SeqCst);
    });
    let started = std::time::Instant::now();
    let limit = Duration::from_secs(30);
    let vars = HashMap::new();
    let reach = Reach {
        typed: true,
        ..Reach::default()
    };
    let failed = send(
        &request,
        &vars,
        limit,
        1,
        |_| Duration::ZERO,
        &flag,
        reach,
        None,
    )
    .await;
    assert!(failed.unwrap_err().cancelled);
    assert!(started.elapsed() < Duration::from_secs(5));
}

#[tokio::test]
async fn a_rehearsal_follows_no_address_that_acts() {
    let on = |to: &str| answer("302 Found", &format!("Location: {to}\r\n"), "");
    let (base, served) = serve(vec![
        on("/list"),
        answer("200 OK", "", "fine"),
        on("/orders/%64elete?id=1"),
    ]);
    let flag = Arc::new(AtomicBool::new(false));
    let read = |url: String| {
        let flag = Arc::clone(&flag);
        async move {
            let request = WebRequest {
                url,
                ..Default::default()
            };
            let reach = Reach {
                typed: true,
                only_reads: true,
                only_here: false,
            };
            let limit = Duration::from_secs(10);
            let vars = HashMap::new();
            send(
                &request,
                &vars,
                limit,
                1,
                |_| Duration::ZERO,
                &flag,
                reach,
                None,
            )
            .await
        }
    };
    assert_eq!(read(format!("{base}/a")).await.unwrap().text, "fine");
    let failed = read(format!("{base}/b")).await.unwrap_err();
    assert!(failed.message.contains("only reads"), "{}", failed.message);
    // Nothing is even asked at an address that acts.
    assert!(read(format!("{base}/send")).await.is_err());
    assert_eq!(served.join().unwrap().len(), 3);
}

#[tokio::test]
async fn a_page_is_read_as_text_and_a_site_as_its_newest_entries() {
    let page = "<html><head><link rel='alternate' type='application/rss+xml' href='/feed'></head><body><h1>Hello</h1><p>World</p><a href='/more'>More</a></body></html>";
    let feed = "<rss><channel><item><title>First</title><link>https://a.example/1</link></item></channel></rss>";
    let html = |body: &str| answer("200 OK", "Content-Type: text/html\r\n", body);
    let (base, served) = serve(vec![
        html(page),
        html(page),
        html(page),
        html(page),
        answer("200 OK", "Content-Type: text/xml\r\n", feed),
        html("<p>No feed</p>"),
    ]);
    let read = |keep| WebRequest {
        url: format!("{base}/blog"),
        keep,
        ..Default::default()
    };
    assert_eq!(
        go(&read(Keep::Text), 1).await.unwrap().text,
        "# Hello\n\nWorld\n\nMore"
    );
    let linked = go(&read(Keep::Links), 1).await.unwrap().text;
    assert!(linked.ends_with(&format!("More ({base}/more)")), "{linked}");
    assert_eq!(go(&read(Keep::Raw), 1).await.unwrap().text, page);
    let list = go(&read(Keep::Entries), 1).await.unwrap().text;
    let list: serde_json::Value = serde_json::from_str(&list).unwrap();
    assert_eq!(list[0]["title"], "First");
    let none = go(&read(Keep::Entries), 1).await.unwrap_err();
    assert!(none.message.contains("RSS"), "{}", none.message);
    let asked = served.join().unwrap();
    assert!(asked[4].starts_with("GET /feed "));
}
