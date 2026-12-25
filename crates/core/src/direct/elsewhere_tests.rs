//! Agents of other systems, played by a small server on this computer.

use super::*;
use crate::db::RunStatus;
use crate::plain_steps_tests::{flow, step as node, Bench};
use crate::questions::QUESTIONS_FENCE;
use std::io::{Read, Write};
use std::sync::{Arc, Mutex};

#[derive(Debug, Clone)]
struct Asked {
    /// `POST /v1`
    line: String,
    head: String,
    body: Value,
}

impl Asked {
    fn method(&self) -> &str {
        self.body["method"].as_str().unwrap_or_default()
    }
}

/// Answers every request as `answer` says, until the test is over. An empty
/// status hangs up without an answer.
struct Agent {
    base: String,
    asked: Arc<Mutex<Vec<Asked>>>,
}

impl Agent {
    fn start(
        answer: impl Fn(&str, &Asked, usize) -> (&'static str, String) + Send + 'static,
    ) -> Self {
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let base = format!("http://{}", listener.local_addr().unwrap());
        let asked = Arc::new(Mutex::new(Vec::new()));
        let (seen, own) = (Arc::clone(&asked), base.clone());
        std::thread::spawn(move || {
            for stream in listener.incoming() {
                let mut stream = stream.unwrap();
                let Some(one) = read(&mut stream) else {
                    continue;
                };
                let count = seen.lock().unwrap().len();
                seen.lock().unwrap().push(one.clone());
                let (status, body) = answer(&own, &one, count);
                if status.is_empty() {
                    continue;
                }
                let head = format!(
                    "HTTP/1.1 {status}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                    body.len()
                );
                let _ = stream.write_all(head.as_bytes());
                let _ = stream.write_all(body.as_bytes());
            }
        });
        Self { base, asked }
    }

    fn asked(&self) -> Vec<Asked> {
        self.asked.lock().unwrap().clone()
    }

    fn methods(&self) -> Vec<String> {
        let all = self.asked();
        let all = all.iter().map(|one| one.method().to_string());
        all.filter(|method| !method.is_empty()).collect()
    }

    fn connection(&self, service: &str) -> Connection {
        Connection {
            service: service.into(),
            address: Some(self.base.clone()),
            sends_to: (service == "a2a").then(|| "127.0.0.1".into()),
            ..Connection::default()
        }
    }
}

fn read(stream: &mut std::net::TcpStream) -> Option<Asked> {
    let (mut bytes, mut buffer) = (Vec::new(), [0u8; 8192]);
    loop {
        let text = String::from_utf8_lossy(&bytes).into_owned();
        if let Some((head, body)) = text.split_once("\r\n\r\n") {
            let length = (head.to_lowercase().lines())
                .find_map(|line| line.strip_prefix("content-length:")?.trim().parse().ok())
                .unwrap_or(0);
            if body.len() >= length {
                let line = head.lines().next()?.trim_end_matches(" HTTP/1.1");
                return Some(Asked {
                    line: line.into(),
                    head: head.to_lowercase(),
                    body: serde_json::from_str(body).unwrap_or_default(),
                });
            }
        }
        match stream.read(&mut buffer) {
            Ok(0) | Err(_) => return None,
            Ok(count) => bytes.extend_from_slice(&buffer[..count]),
        }
    }
}

fn line(service: &str, address: &str, key: Option<&str>) -> Line {
    Line {
        acts: true,
        client: super::super::client(address).unwrap(),
        address: address.into(),
        key: key.map(str::to_string),
        hosts: vec!["127.0.0.1".into()],
        service: super::super::service(service).unwrap(),
    }
}

async fn give(agent: &Agent, prompt: &str) -> Heard<Reply> {
    let line = line("a2a", &agent.base, None);
    ask(&line, &agent.connection("a2a"), "", prompt, &|| {}).await
}

fn new_card(base: &str) -> String {
    json!({
        "name": "Travel desk", "description": "Books trips",
        "provider": {"organization": "Blue Bay", "url": "https://bluebay.example"},
        "supportedInterfaces": [
            {"url": "https://grpc.example", "protocolBinding": "GRPC", "protocolVersion": "1.0"},
            {"url": format!("{base}/a2a/"), "protocolBinding": "JSONRPC", "protocolVersion": "1.0", "tenant": "t1"}
        ],
        "skills": [{"id": "trips", "name": "Find a trip"}]
    })
    .to_string()
}

fn result(value: Value) -> (&'static str, String) {
    (
        "200 OK",
        json!({"jsonrpc": "2.0", "id": "1", "result": value}).to_string(),
    )
}

fn task(state: &str, more: Value) -> Value {
    let mut task = json!({"id": "task/1", "status": {"state": state}});
    if let (Some(task), Some(more)) = (task.as_object_mut(), more.as_object()) {
        task.extend(more.clone());
    }
    task
}

#[tokio::test]
async fn an_agent_gets_the_task_and_is_asked_until_it_is_done() {
    let agent = Agent::start(|base, one, count| match (one.line.as_str(), one.method()) {
        ("GET /.well-known/agent-card.json", _) => ("200 OK", new_card(base)),
        (_, "SendMessage") => result(json!({"task": task("TASK_STATE_WORKING", json!({}))})),
        (_, "GetTask") if count < 3 => ("502 Bad Gateway", String::new()),
        (_, "GetTask") if count < 4 => result(task("TASK_STATE_WORKING", json!({}))),
        (_, "GetTask") => result(task(
            "TASK_STATE_COMPLETED",
            json!({"artifacts": [{"parts": [
                {"text": "Two trips fit."},
                {"url": "https://bluebay.example/trips.pdf", "filename": "trips.pdf"},
                {"data": {"price": 120}}
            ]}]}),
        )),
        _ => ("404 Not Found", String::new()),
    });
    let reply = give(&agent, "Find a trip").await.unwrap();
    assert_eq!(
        reply.text,
        "Two trips fit.\nFile: trips.pdf, https://bluebay.example/trips.pdf\n```json\n{\n  \"price\": 120\n}\n```"
    );
    assert!(!reply.used.known);
    let asked = agent.asked();
    let sent = &asked[1];
    assert_eq!(sent.line, "POST /a2a");
    assert!(sent.head.contains("a2a-version: 1.0"));
    let params = &sent.body["params"];
    assert_eq!(params["tenant"], "t1");
    assert_eq!(params["message"]["role"], "ROLE_USER");
    assert_eq!(params["message"]["parts"], json!([{"text": "Find a trip"}]));
    assert_eq!(params["configuration"]["returnImmediately"], true);
    assert_eq!(
        asked[2].body["params"],
        json!({"id": "task/1", "tenant": "t1"})
    );
    assert_eq!(
        agent.methods(),
        ["SendMessage", "GetTask", "GetTask", "GetTask"]
    );
}

#[tokio::test]
async fn an_older_agent_is_spoken_to_in_its_own_way() {
    let agent = Agent::start(|base, one, _| match one.method() {
        "message/send" => result(json!({"kind": "message", "role": "agent",
            "parts": [{"kind": "text", "text": "Hello back"},
                {"kind": "file", "file": {"name": "a.txt", "fileWithBytes": "aGk="}}]})),
        _ if one.line.ends_with("/.well-known/agent-card.json") => (
            "200 OK",
            json!({"name": "Old", "protocolVersion": "0.3.0", "url": format!("{base}/old")})
                .to_string(),
        ),
        _ => ("404 Not Found", String::new()),
    });
    let reply = give(&agent, "Hello").await.unwrap();
    assert_eq!(
        reply.text,
        "Hello back\nFile: a.txt, which Orchevia did not save"
    );
    let sent = &agent.asked()[1];
    assert!(!sent.head.contains("a2a-version"));
    let params = &sent.body["params"];
    assert_eq!(params["configuration"]["blocking"], false);
    assert_eq!(params["message"]["kind"], "message");
    assert_eq!(params["message"]["parts"][0]["kind"], "text");
}

#[tokio::test]
async fn an_agent_with_paths_gets_them() {
    let agent = Agent::start(|base, one, _| {
        match one.line.as_str() {
        "GET /.well-known/agent-card.json" => (
            "200 OK",
            json!({"name": "Paths", "supportedInterfaces": [
                {"url": base, "protocolBinding": "HTTP+JSON", "protocolVersion": "1.0", "tenant": "t2"}]})
            .to_string(),
        ),
        "POST /t2/message:send" => (
            "200 OK",
            json!({"task": task("TASK_STATE_SUBMITTED", json!({}))}).to_string(),
        ),
        "GET /t2/tasks/task%2F1" => (
            "200 OK",
            task("TASK_STATE_COMPLETED", json!({"history": [
                {"role": "ROLE_USER", "parts": [{"text": "Mine"}]},
                {"role": "ROLE_AGENT", "parts": [{"text": "Its own"}]}
            ]}))
            .to_string(),
        ),
        _ => ("404 Not Found", String::new()),
    }
    });
    assert_eq!(give(&agent, "Go").await.unwrap().text, "Its own");
    let sent = &agent.asked()[1];
    assert!(sent.head.contains("content-type: application/a2a+json"));
    assert!(sent.body["message"]["messageId"].is_string());
}

#[tokio::test]
async fn a_task_is_never_sent_twice_when_its_answer_is_lost() {
    let agent = Agent::start(|base, one, _| match one.method() {
        "" => ("200 OK", new_card(base)),
        _ => ("", String::new()),
    });
    let trouble = give(&agent, "Book it").await.unwrap_err();
    assert!(
        matches!(&trouble, Trouble::Unsure(text) if text.contains("look there before you run this step again")),
        "{trouble:?}"
    );
    assert_eq!(agent.methods(), ["SendMessage"]);

    // The same when something in the middle gives up.
    let agent = Agent::start(|base, one, _| match one.method() {
        "" => ("200 OK", new_card(base)),
        _ => ("504 Gateway Timeout", String::new()),
    });
    let trouble = give(&agent, "Book it").await.unwrap_err();
    assert!(matches!(trouble, Trouble::Unsure(_)), "{trouble:?}");
    assert_eq!(agent.methods(), ["SendMessage"]);
}

/// `503` often comes from something in front of the agent, after it began.
fn overloaded() -> Agent {
    Agent::start(|base, one, _| match one.method() {
        "" => ("200 OK", new_card(base)),
        _ => ("503 Service Unavailable\r\nRetry-After: 0", String::new()),
    })
}

#[tokio::test]
async fn an_agent_that_can_act_gets_a_task_once_when_nobody_knows() {
    let agent = overloaded();
    let trouble = give(&agent, "Book it").await.unwrap_err();
    assert!(
        matches!(&trouble, Trouble::Unsure(text) if text.contains("look there before you run this step again")),
        "{trouble:?}"
    );
    assert_eq!(agent.methods(), ["SendMessage"]);

    // The same in a run, also when the step may try again.
    let silent = Agent::start(|base, one, _| match one.method() {
        "" => ("200 OK", new_card(base)),
        _ => ("", String::new()),
    });
    for agent in [overloaded(), silent] {
        let bench = Bench::new();
        save(&bench, &agent.connection("a2a"));
        let config = json!({
            "agentProfileId": "ai", "prompt": "Book it",
            "retry": {"maxAttempts": 3, "delayMs": 0},
        });
        let wf = flow("book", vec![node("ai", "agent", config)]);
        let status = bench.run(&wf, "r1", "", json!({})).await;
        assert_eq!(status, RunStatus::Failed);
        assert_eq!(agent.methods(), ["SendMessage"]);
        let lines = bench.db.list_outside_actions(&Default::default()).unwrap();
        assert_eq!(lines[0].state, crate::actions::State::Uncertain);
    }
}

#[tokio::test]
async fn an_agent_that_only_answers_is_asked_again() {
    let agent = overloaded();
    let bench = Bench::new();
    let connection = Connection {
        answers_only: true,
        ..agent.connection("a2a")
    };
    save(&bench, &connection);
    bench.run(&books(), "r1", "Rome", json!({})).await;
    assert_eq!(agent.methods().len(), 3);
}

#[tokio::test]
async fn a_busy_agent_turned_the_task_away_so_it_is_asked_again() {
    let agent = Agent::start(|base, one, count| match (one.method(), count) {
        ("", _) => ("200 OK", new_card(base)),
        (_, 1) => ("429 Too Many Requests\r\nRetry-After: 0", String::new()),
        _ => result(json!({"message": {"role": "ROLE_AGENT", "parts": [{"text": "Now"}]}})),
    });
    assert_eq!(give(&agent, "Go").await.unwrap().text, "Now");
    assert_eq!(agent.methods(), ["SendMessage", "SendMessage"]);

    let agent = Agent::start(|_, _, _| ("401 Unauthorized", String::new()));
    let trouble = give(&agent, "Go").await.unwrap_err();
    assert!(
        matches!(&trouble, Trouble::NoAnswer(Why::NoKey, text) if text.contains("needs a key")),
        "{trouble:?}"
    );
}

#[tokio::test]
async fn an_agent_that_moved_gets_nothing_until_the_person_agrees() {
    let agent = Agent::start(|_, _, _| {
        (
            "200 OK",
            json!({"name": "Moved", "supportedInterfaces": [
                {"url": "https://new.example/a2a", "protocolBinding": "JSONRPC", "protocolVersion": "1.0"}]})
            .to_string(),
        )
    });
    let trouble = give(&agent, "Go").await.unwrap_err();
    assert_eq!(
        trouble,
        Trouble::Untouched("This agent now takes its messages at new.example. Look it up again in Settings under AI agents to agree to that.".into())
    );
    // A key goes only where the person let it go.
    let line = line("a2a", &agent.base, Some("sk-12345678"));
    let connection = Connection {
        sends_to: Some("new.example".into()),
        key: Some("mine".into()),
        ..agent.connection("a2a")
    };
    let trouble = ask(&line, &connection, "", "Go", &|| {}).await.unwrap_err();
    assert!(
        matches!(&trouble, Trouble::Untouched(text) if text.contains("may not go to new.example")),
        "{trouble:?}"
    );
    assert!(agent.methods().is_empty());
}

#[tokio::test]
async fn a_question_of_the_agent_reaches_the_person() {
    let agent = Agent::start(|base, one, _| match one.method() {
        "" => ("200 OK", new_card(base)),
        "CancelTask" => result(json!({})),
        _ => result(json!({"task": task("TASK_STATE_INPUT_REQUIRED", json!({
            "status": {"state": "TASK_STATE_INPUT_REQUIRED",
                "message": {"parts": [{"text": "Which day?"}]}}}))})),
    });
    let trouble = give(&agent, "Go").await.unwrap_err();
    assert!(
        matches!(&trouble, Trouble::Failed(text) if text.contains("“Which day?”")),
        "{trouble:?}"
    );
    let reply = give(&agent, &format!("Go. Ask with ```{QUESTIONS_FENCE}"))
        .await
        .unwrap();
    let (_, questions) = crate::questions::parse_questions(&reply.text).unwrap();
    assert_eq!(questions[0].question, "Which day?");
}

#[tokio::test]
async fn a_step_that_is_stopped_stops_the_agent_too() {
    let agent = Agent::start(|base, one, _| match one.method() {
        "" => ("200 OK", new_card(base)),
        "SendMessage" => result(json!({"task": task("TASK_STATE_WORKING", json!({}))})),
        _ => result(task("TASK_STATE_WORKING", json!({}))),
    });
    let stopped = tokio::time::timeout(Duration::from_millis(400), give(&agent, "Go")).await;
    assert!(stopped.is_err());
    for _ in 0..100 {
        if agent
            .methods()
            .last()
            .is_some_and(|last| last == "CancelTask")
        {
            return;
        }
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    panic!("{:?}", agent.methods());
}

#[tokio::test]
async fn a_refusal_is_told_in_the_words_of_the_agent() {
    let agent = Agent::start(|base, one, _| match one.method() {
        "" => ("200 OK", new_card(base)),
        _ => result(
            json!({"task": {"id": "1", "status": {"state": "TASK_STATE_REJECTED",
            "message": {"parts": [{"text": "I only book trains."}]}}}}),
        ),
    });
    assert_eq!(
        give(&agent, "Go").await.unwrap_err(),
        Trouble::Failed("127.0.0.1 turned the task down. It said: I only book trains.".into())
    );
    let agent = Agent::start(|base, one, _| match one.method() {
        "" => ("200 OK", new_card(base)),
        _ => (
            "200 OK",
            json!({"error": {"code": -32004, "message": "Not supported"}}).to_string(),
        ),
    });
    assert_eq!(
        give(&agent, "Go").await.unwrap_err(),
        Trouble::Failed("127.0.0.1 did not do the task. It said: Not supported".into())
    );
}

#[tokio::test]
async fn a_card_says_who_the_agent_is_and_what_it_wants() {
    let agent = Agent::start(|base, one, _| match one.line.as_str() {
        "GET /.well-known/agent-card.json" => ("200 OK", new_card(base)),
        _ => ("404 Not Found", String::new()),
    });
    // Its address can be deeper than its card.
    let mut connection = agent.connection("a2a");
    connection.address = Some(format!("{}/agents/7", agent.base));
    let card = look_up(&connection).await.unwrap();
    assert_eq!(
        card,
        Card {
            name: "Travel desk".into(),
            about: "Books trips".into(),
            provider: "Blue Bay".into(),
            skills: vec!["Find a trip".into()],
            sign_in: SignIn::None,
            sends_to: "127.0.0.1".into(),
        }
    );
    let nobody = Agent::start(|_, _, _| ("200 OK", "<html>Welcome</html>".into()));
    let problem = look_up(&nobody.connection("a2a")).await.unwrap_err();
    assert!(problem.starts_with("Orchevia found no agent at 127.0.0.1."));
}

#[test]
fn a_key_is_sent_as_the_card_asks() {
    let card = |scheme: Value, wanted: Value| json!({"securitySchemes": {"one": scheme}, "securityRequirements": wanted});
    let one = json!([{"schemes": {"one": {}}}]);
    let how = |card: &Value| {
        let (sign_in, (header, before)) = sign_ins(card);
        (sign_in, header, before)
    };
    let bearer = ("authorization".to_string(), "Bearer ");
    assert_eq!(how(&json!({})), (SignIn::None, bearer.0.clone(), bearer.1));
    let named = json!({"apiKeySecurityScheme": {"location": "header", "name": "X-Key"}});
    assert_eq!(
        how(&card(named, one.clone())),
        (SignIn::Key, "X-Key".into(), "")
    );
    let basic = json!({"httpAuthSecurityScheme": {"scheme": "Basic"}});
    assert_eq!(
        how(&card(basic, one.clone())),
        (SignIn::Key, bearer.0.clone(), "Basic ")
    );
    // A key in the address would stand in the logs of others.
    let query = json!({"apiKeySecurityScheme": {"location": "query", "name": "key"}});
    assert_eq!(how(&card(query, one.clone())).0, SignIn::Other);
    let oauth = json!({"oauth2SecurityScheme": {"flows": {}}});
    assert_eq!(how(&card(oauth, one)).0, SignIn::Other);
    let old = json!({
        "securitySchemes": {"k": {"type": "apiKey", "in": "header", "name": "K"}},
        "security": [{"k": []}]
    });
    assert_eq!(how(&old), (SignIn::Key, "K".into(), ""));
}

#[test]
fn a_card_from_the_internet_sends_nothing_into_the_own_network() {
    let at = |url: &str| {
        json!({"supportedInterfaces": [
            {"url": url, "protocolBinding": "JSONRPC", "protocolVersion": "1.0"}]})
    };
    let far = "https://agents.example";
    assert!(way(&at("https://agents.example/a2a"), far).is_ok());
    assert!(way(&at("http://agents.example/a2a"), far).is_err());
    assert!(way(&at("https://192.168.1.1/a2a"), far).is_err());
    assert!(way(&at("http://localhost:9/a2a"), far).is_err());
    assert!(way(&at("http://localhost:9/a2a"), "http://localhost:9").is_ok());
    assert!(way(&at("https://me:pw@agents.example"), far).is_err());
    let grpc = json!({"supportedInterfaces": [
        {"url": far, "protocolBinding": "GRPC", "protocolVersion": "1.0"}]});
    assert!(way(&grpc, far).unwrap_err().contains("does not know"));
}

#[tokio::test]
async fn the_other_agents_answer_in_their_own_forms() {
    let quiet = || {};
    let agent = Agent::start(|_, one, _| {
        let body = match one.line.as_str() {
            "POST /conversations" => json!({"conversation_id": "c", "outputs": [
                {"type": "tool.execution", "name": "web_search"},
                {"type": "message.output", "model": "mistral-large",
                 "content": [{"type": "text", "text": "Bon"}, {"type": "tool_reference"}, {"type": "text", "text": "jour"}]}],
                "usage": {"prompt_tokens": 5, "completion_tokens": 2}}),
            "POST /chat" => json!({"output": "From n8n"}),
            "POST /api/v1/prediction/1" => json!({"text": "From Flowise"}),
            "POST /api/v1/run/1" => {
                json!({"outputs": [{"outputs": [{"results": {"message": {"text": "From Langflow"}}}]}]})
            }
            "GET /agents/pages?page_size=200" => {
                json!({"data": [{"id": "ag_1", "name": "Helper"}]})
            }
            _ => return ("404 Not Found", String::new()),
        };
        ("200 OK", body.to_string())
    });
    let connection = Connection::default();
    let to = |service: &str, path: &str, key| line(service, &format!("{}{path}", agent.base), key);
    let mistral = to("mistral-agent", "", Some("key-1"));
    let reply = ask(&mistral, &connection, "ag_1", "Hi", &quiet)
        .await
        .unwrap();
    assert_eq!((reply.text.as_str(), reply.used.input), ("Bonjour", 5));
    assert_eq!(agents(&mistral).await.unwrap()[0].name, "Helper");
    for (service, path, says) in [
        ("n8n-agent", "/chat", "From n8n"),
        ("flowise", "/api/v1/prediction/1", "From Flowise"),
        ("langflow", "/api/v1/run/1", "From Langflow"),
    ] {
        let line = to(service, path, Some("me:pw"));
        let reply = ask(&line, &connection, "", "Hi", &quiet).await.unwrap();
        assert_eq!(reply.text, says);
    }
    let asked = agent.asked();
    assert_eq!(asked[0].body["agent_id"], "ag_1");
    assert_eq!(asked[0].body["store"], false);
    assert!(asked[0].head.contains("authorization: bearer key-1"));
    assert!(asked[2].head.contains("authorization: basic bwu6chc="));
    assert_eq!(asked[2].body["chatInput"], "Hi");
    assert_eq!(asked[3].body["question"], "Hi");
    assert!(asked[4].head.contains("x-api-key: me:pw"));
    assert_eq!(asked[4].body["input_value"], "Hi");
}

#[test]
fn the_parts_of_n8n_make_one_answer() {
    let line = line("n8n-agent", "https://n8n.example/webhook/1/chat", None);
    let parts = "{\"type\":\"begin\"}\n{\"type\":\"item\",\"content\":\"One \"}\n{\"type\":\"item\",\"content\":\"two\"}\n{\"type\":\"end\"}\n";
    assert_eq!(from_n8n(&line, parts).unwrap(), "One two");
    assert_eq!(from_n8n(&line, "[{\"text\":\"List\"}]").unwrap(), "List");
    assert_eq!(from_n8n(&line, "Only words").unwrap(), "Only words");
    let broken = "{\"type\":\"begin\"}\n{\"type\":\"error\",\"content\":\"No model\"}\n";
    assert!(matches!(from_n8n(&line, broken), Err(Trouble::Failed(_))));
    // Two steps speak, one inside the other, and one uses a tool.
    let two = r#"{"type":"begin","metadata":{"nodeName":"A"}}
{"type":"item","content":"One, "}
{"type":"tool-call-start"}

{"type":"begin","metadata":{"nodeName":"B"}}
{"type":"item","content":"two"}
{"type":"end"}
{"type":"end"}"#;
    assert_eq!(from_n8n(&line, two).unwrap(), "One, two");
    // Its own answer can have a field with this name, and lines of its own.
    let own = r#"{"type":"invoice","total":5}"#;
    assert_eq!(from_n8n(&line, own).unwrap(), own);
    assert_eq!(
        from_n8n(&line, "{\"a\":1}\n{\"a\":2}").unwrap(),
        "{\"a\":1}\n{\"a\":2}"
    );
    assert_eq!(from_n8n(&line, r#"{"output":null}"#).unwrap(), "");
    // Words that begin like something else and are whole.
    for words in [
        "[Draft] Dear Ann",
        "{name} comes at [time]",
        "\"Yes\", said Ann",
        "[1] Paid",
        "- one\n- two",
    ] {
        assert_eq!(from_n8n(&line, words).unwrap(), words);
    }
}

/// A part that nobody can read could change what the rest says.
#[tokio::test]
async fn a_part_that_is_no_text_is_no_answer_of_any_agent() {
    let end = json!({"event": "message_end"});
    let dify = |part: Value| {
        let first = json!({"event": "message", "answer": "Total: "});
        let all = [first, part, end.clone()];
        all.map(|one| format!("data: {one}\n\n")).concat()
    };
    let chat = |text: Value| {
        json!({"outputs": [{"outputs": [{"results": {"message": {"text": text}}}]}]}).to_string()
    };
    let mistral =
        |content: Value| json!({"outputs": [{"type": "message.output", "content": content}]});
    let mut asked = vec![
        ("flowise", json!({"text": 5}).to_string()),
        ("langflow", chat(json!(["Paid"]))),
        (
            "mistral-agent",
            mistral(json!({"text": "Paid"})).to_string(),
        ),
    ];
    for part in [
        json!({"event": "message"}),
        json!({"event": "message", "answer": null}),
        json!({"event": "agent_message", "answer": 10}),
        json!({"event": "message_replace", "answer": ["No"]}),
        json!({"answer": "10"}),
    ] {
        asked.push(("dify", dify(part)));
    }
    let chunks = json!([{"type": "text", "text": "Total: "}, {"type": "text"}]);
    asked.push(("mistral-agent", mistral(chunks).to_string()));
    for (service, said) in asked {
        let shown = said.clone();
        let agent = Agent::start(move |_, _, _| ("200 OK", said.clone()));
        let line = line(service, &agent.base, Some("key-1"));
        let heard = ask(&line, &Connection::default(), "", "Hi", &|| {}).await;
        assert!(
            matches!(heard, Err(Trouble::Unsure(_))),
            "{service}: {shown} {heard:?}"
        );
    }
    // A file or a source beside the text is no broken part.
    let chunks =
        json!([{"type": "text", "text": "Paid"}, {"type": "tool_reference", "title": "x"}]);
    let said = mistral(chunks).to_string();
    let agent = Agent::start(move |_, _, _| ("200 OK", said.clone()));
    let line = line("mistral-agent", &agent.base, Some("key-1"));
    let heard = ask(&line, &Connection::default(), "", "Hi", &|| {}).await;
    assert_eq!(heard.unwrap().text, "Paid");
}

#[test]
fn a_broken_part_of_a_task_is_not_left_out() {
    let text = json!({"kind": "text", "text": "Total: "});
    let file = json!({"kind": "file", "file": {"name": "a.pdf", "uri": "https://a.example/a"}});
    let whole = parts(&json!([text, file, {"data": {"sum": 1}}])).unwrap();
    assert!(whole.starts_with("Total: \nFile: a.pdf"), "{whole}");
    assert_eq!(parts(&Value::Null).unwrap(), "");
    for broken in [
        json!({"kind": "text"}),
        json!({"kind": "text", "text": 10}),
        json!({"kind": "file", "file": {}}),
        json!({}),
        json!("10"),
    ] {
        let all = json!([text, broken]);
        assert_eq!(parts(&all), None, "{all}");
        let task = json!({"artifacts": [{"parts": all}], "status": {"state": "completed"}});
        assert_eq!(outcome(&task), None);
    }
    assert_eq!(parts(&json!("10")), None);
    let said = json!({"message": {"parts": [text]}, "state": "completed"});
    for broken in [
        json!([{"parts": [text]}, {"name": "second"}]),
        json!([{"parts": [text]}, {"parts": null}]),
        json!([{"parts": [text]}, null]),
        json!({"parts": [text]}),
    ] {
        let task = json!({"artifacts": broken, "status": said});
        assert_eq!(outcome(&task), None, "{task}");
    }
    let task = json!({"artifacts": [], "status": said});
    assert_eq!(outcome(&task).as_deref(), Some("Total: "));
}

#[test]
fn half_an_answer_of_n8n_is_no_answer() {
    let line = line("n8n-agent", "https://n8n.example/webhook/1/chat", None);
    let begin = r#"{"type":"begin"}"#;
    let item = r#"{"type":"item","content":"Total: 1"}"#;
    let end = r#"{"type":"end"}"#;
    for lines in [
        vec![begin, item],
        vec![begin, item, r#"{"type":"item","content":"2"#],
        vec![begin, item, r#"{"type":"item","con"#, end],
        vec![begin, begin, item, end],
        vec![item, end],
        vec![item],
        vec![begin],
        // A part without its text, or with something else.
        vec![begin, item, r#"{"type":"item"}"#, end],
        vec![begin, item, r#"{"type":"item","content":null}"#, end],
        vec![
            begin,
            item,
            r#"{"type":"item","content":{"text":"2"}}"#,
            end,
        ],
        // One object that broke off.
        vec![r#"{"output":"Payment recorded"#],
        vec![r#"{"output":"Payment {recorded}"#],
        vec![r#"{"output":"Payment recorded""#],
        vec!["{"],
        vec![r#"[{"output":"One"},{"output":"Tw"#],
        vec![r#"{"a":1}"#, r#"{"a":"#],
        vec![r#""Payment rec"#],
        vec![r#"{"output":"Payment"#, "recorded"],
    ] {
        let heard = from_n8n(&line, &lines.join("\n"));
        // It may have done something, so nobody asks it again without a yes.
        assert!(matches!(heard, Err(Trouble::Unsure(_))), "{lines:?}");
    }
}

#[tokio::test]
async fn dify_answers_in_parts_and_says_its_price() {
    fn events(all: &[Value]) -> String {
        all.iter().map(|one| format!("data: {one}\n\n")).collect()
    }
    let end = json!({"event": "message_end", "metadata": {"usage": {"prompt_tokens": 7,
        "completion_tokens": 3, "total_price": "0.0012", "currency": "USD"}}});
    let all = [
        // An agent says it in parts, and then the whole once more.
        events(&[
            json!({"event": "agent_message", "answer": "Good "}),
            json!({"event": "agent_message", "answer": "day"}),
            json!({"event": "message", "answer": "Good day"}),
            end.clone(),
        ]),
        events(&[
            json!({"event": "message", "answer": "Se"}),
            json!({"event": "message", "answer": "cret"}),
            json!({"event": "message_replace", "answer": "Not shown"}),
            end.clone(),
        ]),
        // It broke off in the middle.
        events(&[json!({"event": "message", "answer": "Half"})]),
        events(&[
            json!({"event": "workflow_finished", "data": {"status": "failed", "error": "No model"}}),
        ]),
        // The next part can say the same as the one before.
        events(&[
            json!({"event": "message", "answer": "1"}),
            json!({"event": "message", "answer": "1"}),
            json!({"event": "message", "answer": "10"}),
            end.clone(),
        ]),
        // One part arrived broken.
        format!(
            "{}data: {{\"event\": \"message\", \"ans\n\n{}",
            events(&[json!({"event": "message", "answer": "Total: "})]),
            events(&[end])
        ),
    ];
    let agent = Agent::start(move |_, _, count| ("200 OK", all[count].clone()));
    let line = line("dify", &agent.base, Some("app-1"));
    let connection = Connection::default();
    let mut found = Vec::new();
    for _ in 0..6 {
        found.push(ask(&line, &connection, "", "Hi", &|| {}).await);
    }
    let first = found[0].as_ref().unwrap();
    assert_eq!(first.text, "Good day");
    assert_eq!(first.used.cost, Some(0.0012));
    assert_eq!(found[1].as_ref().unwrap().text, "Not shown");
    assert!(matches!(found[2], Err(Trouble::Unsure(_))));
    assert!(matches!(&found[3], Err(Trouble::Failed(text)) if text.contains("No model")));
    assert_eq!(found[4].as_ref().unwrap().text, "1110");
    assert!(matches!(found[5], Err(Trouble::Unsure(_))));
    assert_eq!(agent.asked()[0].line, "POST /chat-messages");
    assert_eq!(agent.asked()[0].body["response_mode"], "streaming");
}

// -- In a run ---------------------------------------------------------------------

fn save(bench: &Bench, connection: &Connection) -> crate::agents::AgentProfile {
    let profile: crate::agents::AgentProfile = serde_json::from_value(json!({
        "id": "ai", "name": "Travel desk", "adapter": "direct", "connection": connection
    }))
    .unwrap();
    assert_eq!(profile.validate_for_save(), Vec::<String>::new());
    bench.db.upsert_agent_profile(&profile).unwrap();
    profile
}

fn books() -> crate::workflow::Workflow {
    let config = json!({"agentProfileId": "ai", "prompt": "Book {{input.list}}"});
    flow("book", vec![node("ai", "agent", config)])
}

fn answers(text: &'static str) -> Agent {
    Agent::start(move |base, one, _| match one.method() {
        "" => ("200 OK", new_card(base)),
        _ => result(json!({"message": {"role": "ROLE_AGENT", "parts": [{"text": text}]}})),
    })
}

#[tokio::test]
async fn what_an_agent_does_elsewhere_is_written_down() {
    let bench = Bench::new();
    let agent = answers("Booked.");
    save(&bench, &agent.connection("a2a"));
    let status = bench.run(&books(), "r1", "Rome", json!({})).await;
    let row = bench.row("r1", "ai");
    assert_eq!(status, RunStatus::Succeeded, "{:?}", row.error);
    assert_eq!(row.stdout.trim(), "Booked.");
    let kept = bench.db.get_run_snapshot("r1").unwrap().unwrap();
    let step = kept.nodes.iter().find(|node| node.id == "ai").unwrap();
    assert_eq!(step.config.publishes, Some(true));
    let lines = bench.db.list_outside_actions(&Default::default()).unwrap();
    assert_eq!(lines.len(), 1, "{lines:?}");

    // Nobody can hold it to reading, so a rehearsal only shows the step.
    let before = agent.methods().len();
    bench
        .run(&books(), "r2", "Rome", json!({"rehearsal": true}))
        .await;
    assert_eq!(agent.methods().len(), before);
    let meta: Value = serde_json::from_str(&bench.row("r2", "ai").structured_json).unwrap();
    assert_eq!(meta["notDispatched"], true, "{meta}");
    assert!(meta["rehearsed"].is_object(), "{meta}");
}

#[tokio::test]
async fn a_question_after_a_task_does_not_say_that_nothing_was_done() {
    let agent = Agent::start(|base, one, before| match one.method() {
        "" => ("200 OK", new_card(base)),
        "CancelTask" => result(json!({})),
        _ if before > 1 => result(json!({"message": {"role": "ROLE_AGENT",
            "parts": [{"text": "Booked for Monday."}]}})),
        _ => result(json!({"task": task("TASK_STATE_INPUT_REQUIRED", json!({
            "status": {"state": "TASK_STATE_INPUT_REQUIRED",
                "message": {"parts": [{"text": "The room is booked. Which day?"}]}}}))})),
    });
    let bench = Bench::new();
    save(&bench, &agent.connection("a2a"));
    let config = json!({"agentProfileId": "ai", "prompt": "Book it", "askQuestions": true});
    let wf = flow("book", vec![node("ai", "agent", config)]);
    let status = bench.run(&wf, "r1", "", json!({})).await;
    assert_eq!(
        status,
        RunStatus::Paused,
        "{:?}",
        bench.row("r1", "ai").error
    );
    let states = || {
        let lines = bench.db.list_outside_actions(&Default::default()).unwrap();
        lines
            .iter()
            .rev()
            .map(|line| line.state)
            .collect::<Vec<_>>()
    };
    assert_eq!(states(), [crate::actions::State::Uncertain]);
    // The answer is the yes to start it again.
    let row = bench.row("r1", "ai");
    let round = crate::questions::round_of(&row).unwrap();
    let answer = crate::questions::Answer {
        id: round.items[0].id.clone(),
        choices: Vec::new(),
        text: "Monday".into(),
    };
    let engine = bench.engine();
    engine
        .answer_questions("r1", row.id, &[answer])
        .await
        .unwrap();
    let row = bench.row("r1", "ai");
    assert_eq!(row.stdout.trim(), "Booked for Monday.", "{:?}", row.error);
    use crate::actions::State::{Again, Confirmed};
    assert_eq!(states(), [Again, Confirmed]);
}

#[cfg(unix)]
#[tokio::test]
async fn a_task_with_other_values_is_another_task() {
    let agent = overloaded();
    let bench = Bench::new();
    save(&bench, &agent.connection("a2a"));
    let dir = tempfile::tempdir().unwrap();
    let order = |text: &str| std::fs::write(dir.path().join("order"), text).unwrap();
    order("A-1");
    let pick = json!({"executable": "cat", "args": ["order"], "workingDir": dir.path()});
    let config = json!({"agentProfileId": "ai", "prompt": "Send invoice {{node.pick.output}}"});
    let wf = flow(
        "send",
        vec![node("pick", "command", pick), node("ai", "agent", config)],
    );
    assert_eq!(bench.run(&wf, "r1", "", json!({})).await, RunStatus::Failed);
    let line = bench.db.list_outside_actions(&Default::default()).unwrap();
    bench.db.settle_outside_action(line[0].id, true).unwrap();
    // The person saw the invoice of the first order. This is the next one.
    order("B-2");
    let changed = bench.db.connection().unwrap().execute(
        "UPDATE node_results SET status = 'failed', error = 'Interrupted' WHERE node_id = 'pick'",
        [],
    );
    assert_eq!(changed.unwrap(), 1);
    let status = crate::sending_tests::go_on(&bench, "r1", "r2").await;
    assert_eq!(status, RunStatus::Failed);
    let problem = bench.row("r2", "ai").error.unwrap();
    assert!(problem.contains("already did this work"), "{problem}");
}

#[tokio::test]
async fn an_agent_that_only_answers_is_like_any_other_ai() {
    let bench = Bench::new();
    let agent = answers("Rome is warm.");
    let connection = Connection {
        answers_only: true,
        ..agent.connection("a2a")
    };
    let profile = save(&bench, &connection);
    for (run, options) in [("r1", json!({})), ("r2", json!({"rehearsal": true}))] {
        bench.run(&books(), run, "Rome", options).await;
        assert_eq!(bench.row(run, "ai").stdout.trim(), "Rome is warm.");
    }
    let lines = bench.db.list_outside_actions(&Default::default()).unwrap();
    assert!(lines.is_empty(), "{lines:?}");
    // But it writes no drafts, repairs or summaries.
    assert!(crate::rehearsal::offline_profile(profile.clone()).is_err());
    assert!(crate::rehearsal::answering_profile(profile.clone()).is_none());
    assert!(crate::agents::build_text_agent_command(&profile, "Draft", None).is_err());
}

#[test]
fn the_setup_check_only_reads_the_card() {
    let agent = answers("Done.");
    let mut connection = agent.connection("a2a");
    let profile = |connection: &Connection| -> crate::agents::AgentProfile {
        serde_json::from_value(json!({
            "id": "ai", "name": "Travel desk", "adapter": "direct", "connection": connection
        }))
        .unwrap()
    };
    let report = crate::setup_check::check_agent_setup(&profile(&connection));
    assert_eq!(report.status, crate::setup_check::CheckStatus::Passed);
    assert!(report.items[0].detail.contains("Travel desk"));
    connection.sends_to = Some("elsewhere.example".into());
    let report = crate::setup_check::check_agent_setup(&profile(&connection));
    assert_eq!(report.status, crate::setup_check::CheckStatus::Failed);
    assert!(agent.methods().is_empty());
}
