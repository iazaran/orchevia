use super::*;

fn talk(service: &str) -> Talk {
    let service = super::super::service(service).unwrap();
    let mut talk = Talk::new(service, "claude-opus-5-6", "Be brief.".into(), "Hello");
    talk.tools = vec![Tool {
        name: "Read".into(),
        about: "Read a file".into(),
        schema: json!({"type": "object", "properties": {}}),
    }];
    talk
}

fn read(protocol: Protocol, events: &[Value]) -> Reader {
    let mut reader = Reader::new(protocol);
    for event in events {
        reader.event(event).unwrap();
    }
    reader
}

fn line(service: &str) -> Line {
    Line {
        acts: false,
        client: reqwest::Client::new(),
        address: "https://ai.example.com/v1".into(),
        key: Some("sk-secret-123456".into()),
        hosts: Vec::new(),
        service: super::super::service(service).unwrap(),
    }
}

#[test]
fn chat_usage_keeps_the_total_price_when_the_service_breaks_it_down() {
    for (details, price) in [
        (
            json!({"cost":{"total_cost":0.012,"input_tokens_cost":0.004}}),
            Some(0.012),
        ),
        (json!({"estimated_cost":0.001}), Some(0.001)),
        (json!({"cost":0.2,"estimated_cost":0.4}), Some(0.2)),
        (json!({"cost":{"total_cost":-1}}), None),
    ] {
        let mut usage = details;
        usage["prompt_tokens"] = json!(8);
        usage["completion_tokens"] = json!(2);
        let reader = read(Protocol::Chat, &[json!({"choices":[],"usage":usage})]);
        assert_eq!(reader.so_far().unwrap().used.cost, price);
    }
}

#[test]
fn a_stream_is_read_in_any_pieces() {
    let text = "event: a\r\ndata: {\"n\":\r\ndata: 1}\r\n\r\n: ping\n\ndata: {\"n\":2}\n\ndata: [DONE]\n\ndata: {\"n\":3}";
    for size in [1, 3, 7, text.len()] {
        let mut lines = Lines::default();
        let mut events = Vec::new();
        for chunk in text.as_bytes().chunks(size) {
            events.extend(lines.read(chunk));
        }
        events.extend(lines.rest());
        assert_eq!(
            events,
            [
                Piece::Event(json!({"n": 1})),
                Piece::Event(json!({"n": 2})),
                Piece::End,
                Piece::Event(json!({"n": 3}))
            ],
            "{size}"
        );
    }
    // A service that does not stream sends one plain answer.
    let mut lines = Lines::default();
    assert!(lines.read(b"{\"choices\":\n []}").is_empty());
    assert_eq!(lines.rest(), Some(Piece::Event(json!({"choices": []}))));
    // A part that got lost on the way is noticed.
    let mut lines = Lines::default();
    assert_eq!(lines.read(b"data: {\"n\":\n\n"), [Piece::Damaged]);
}

#[test]
fn only_a_whole_answer_counts_as_one() {
    let messages = |stop: Value| {
        talk("anthropic").keep(read(
            Protocol::Messages,
            &[
                json!({"type": "message_start", "message": {"model": "m", "usage": {"input_tokens": 1}}}),
                json!({"type": "content_block_start", "index": 0, "content_block": {"type": "text", "text": "Hi"}}),
                json!({"type": "message_delta", "delta": {"stop_reason": stop}}),
                json!({"type": "message_stop"}),
            ],
        ))
    };
    assert_eq!(messages("end_turn".into()).stop, Stop::Done);
    assert_eq!(messages(Value::Null).stop, Stop::Odd(String::new()));
    let odd = "schema_enforcement_failed";
    assert_eq!(messages(odd.into()).stop, Stop::Odd(odd.into()));
    let responses = |kind: &str, why: &str| {
        let item = json!({"type": "message", "content": [{"type": "output_text", "text": "Hi"}]});
        let event = json!({"type": kind, "response": {"output": [item], "incomplete_details": {"reason": why}}});
        talk("openai")
            .keep(read(Protocol::Responses, &[event]))
            .stop
    };
    assert_eq!(responses("response.completed", ""), Stop::Done);
    assert_eq!(responses("response.incomplete", "x"), Stop::Odd("x".into()));
    let cut = responses("response.incomplete", "max_output_tokens");
    assert_eq!(cut, Stop::Cut);
    let chat = |stop: &str| {
        let event = json!({"choices": [{"delta": {"content": "Hi"}, "finish_reason": stop}]});
        talk("ollama").keep(read(Protocol::Chat, &[event])).stop
    };
    assert_eq!(chat("stop"), Stop::Done);
    assert_eq!(chat("error"), Stop::Odd("error".into()));
    // Some services send an empty reason with every part.
    let event = json!({"choices": [{"delta": {"content": "Hi"}, "finish_reason": ""}]});
    assert!(!read(Protocol::Chat, &[event]).ended);
}

#[test]
fn an_answer_of_the_messages_form_keeps_every_block_as_it_came() {
    let mut talk = talk("anthropic");
    let reader = read(
        Protocol::Messages,
        &[
            json!({"type": "message_start", "message": {"model": "claude-opus-5-6",
                "usage": {"input_tokens": 9, "cache_read_input_tokens": 100, "cache_creation_input_tokens": 20, "output_tokens": 1}}}),
            json!({"type": "content_block_start", "index": 0, "content_block": {"type": "thinking", "thinking": "", "signature": ""}}),
            json!({"type": "content_block_delta", "index": 0, "delta": {"type": "signature_delta", "signature": "abc"}}),
            json!({"type": "content_block_start", "index": 1, "content_block": {"type": "text", "text": ""}}),
            json!({"type": "content_block_delta", "index": 1, "delta": {"type": "text_delta", "text": "Let me "}}),
            json!({"type": "content_block_delta", "index": 1, "delta": {"type": "text_delta", "text": "look."}}),
            json!({"type": "content_block_start", "index": 2, "content_block": {"type": "tool_use", "id": "t1", "name": "Read", "input": {}}}),
            json!({"type": "content_block_delta", "index": 2, "delta": {"type": "input_json_delta", "partial_json": "{\"file_"}}),
            json!({"type": "content_block_delta", "index": 2, "delta": {"type": "input_json_delta", "partial_json": "path\":\"a\"}"}}),
            json!({"type": "message_delta", "delta": {"stop_reason": "tool_use"}, "usage": {"output_tokens": 30, "server_tool_use": {"web_search_requests": 2}}}),
            json!({"type": "message_stop"}),
        ],
    );
    assert!(reader.ended);
    let turn = talk.keep(reader);
    assert_eq!(turn.stop, Stop::Tools);
    assert_eq!(turn.text, "Let me look.");
    assert_eq!(turn.calls[0].input, Ok(json!({"file_path": "a"})));
    let used = turn.used;
    assert_eq!(
        (
            used.input,
            used.read,
            used.created,
            used.output,
            used.searches
        ),
        (9, 100, 20, 30, 2)
    );
    talk.answer(vec![Output {
        id: "t1".into(),
        text: "content".into(),
        media: Some(Media {
            kind: "application/pdf".into(),
            data: "QQ==".into(),
        }),
        ..Output::default()
    }]);
    let body = talk.body();
    // What it thought goes back unchanged, or the service refuses it.
    assert_eq!(
        body["messages"][1]["content"][0],
        json!({"type": "thinking", "thinking": "", "signature": "abc"})
    );
    assert_eq!(
        body["messages"][1]["content"][2]["input"],
        json!({"file_path": "a"})
    );
    let result = &body["messages"][2]["content"][0];
    assert_eq!(result["tool_use_id"], "t1");
    assert_eq!(result["content"][1]["type"], "document");
    assert_eq!(body["fallbacks"], "default");
    assert_eq!(body["tools"][0]["eager_input_streaming"], true);
    assert!(body.get("temperature").is_none());
}

#[test]
fn a_broken_tool_input_never_runs() {
    let mut talk = talk("anthropic");
    let turn = talk.keep(read(
        Protocol::Messages,
        &[
            json!({"type": "content_block_start", "index": 0, "content_block": {"type": "tool_use", "id": "t1", "name": "Read", "input": {}}}),
            json!({"type": "content_block_delta", "index": 0, "delta": {"type": "input_json_delta", "partial_json": "{\"file"}}),
            json!({"type": "message_delta", "delta": {"stop_reason": "tool_use"}}),
            json!({"type": "message_stop"}),
        ],
    ));
    assert_eq!(turn.calls[0].input, Err("{\"file".into()));
}

#[test]
fn a_declined_question_can_be_answered_by_another_model() {
    let mut talk = talk("anthropic");
    let turn = talk.keep(read(
        Protocol::Messages,
        &[
            json!({"type": "content_block_start", "index": 0, "content_block": {"type": "tool_use", "id": "t1", "name": "Read", "input": {}}}),
            json!({"type": "content_block_start", "index": 1, "content_block": {"type": "fallback", "to": {"model": "claude-opus-4-8"}}}),
            json!({"type": "content_block_start", "index": 2, "content_block": {"type": "text", "text": "Here."}}),
            json!({"type": "message_delta", "delta": {"stop_reason": "end_turn"}}),
            json!({"type": "message_stop"}),
        ],
    ));
    assert_eq!((turn.stop, turn.calls.len()), (Stop::Done, 0));
    assert_eq!(turn.model, "claude-opus-4-8");
    let turn = talk.keep(read(
        Protocol::Messages,
        &[json!({"type": "message_delta", "delta": {"stop_reason": "refusal", "stop_details": {"category": "cyber"}}})],
    ));
    assert_eq!(turn.stop, Stop::Refused("cyber".into()));
}

#[test]
fn an_answer_of_the_responses_form_is_read() {
    let mut talk = talk("openai");
    let items = json!([
        {"type": "reasoning", "id": "r1", "encrypted_content": "x"},
        {"type": "web_search_call", "action": {"query": "weather"}},
        {"type": "message", "role": "assistant", "content": [{"type": "output_text", "text": "Hi"}]},
        {"type": "function_call", "call_id": "f1", "name": "Read", "arguments": "{\"file_path\":\"a\"}"}
    ]);
    let turn = talk.keep(read(
        Protocol::Responses,
        &[json!({"type": "response.completed", "response": {"model": "gpt", "output": items,
            "usage": {"input_tokens": 50, "output_tokens": 7, "input_tokens_details": {"cached_tokens": 40}}}})],
    ));
    assert_eq!((turn.stop, turn.text.as_str()), (Stop::Tools, "Hi"));
    assert_eq!(turn.searches, ["weather"]);
    assert_eq!(
        (turn.used.input, turn.used.read, turn.used.output),
        (10, 40, 7)
    );
    talk.answer(vec![Output {
        id: "f1".into(),
        text: "ok".into(),
        ..Output::default()
    }]);
    let body = talk.body();
    assert_eq!(body["store"], false);
    assert_eq!(body["input"].as_array().unwrap().len(), 6);
    assert_eq!(
        body["input"][5],
        json!({"type": "function_call_output", "call_id": "f1", "output": "ok"})
    );
    // Some accounts do not get what a model thought.
    assert!(talk.adapt("Encrypted content is not supported with this model."));
    let body = talk.body();
    assert!(body.get("include").is_none());
    assert_eq!(body["input"].as_array().unwrap().len(), 5);
}

#[test]
fn calls_of_the_chat_form_are_told_apart() {
    let mut talk = talk("google");
    let turn = talk.keep(read(
        Protocol::Chat,
        &[
            // Every call at the same place, each with its own id.
            json!({"choices": [{"delta": {"tool_calls": [{"index": 0, "id": "a", "function": {"name": "Read", "arguments": "{}"}}]}}]}),
            json!({"choices": [{"delta": {"tool_calls": [{"index": 0, "id": "b", "function": {"name": "Glob", "arguments": "{\"pattern\":\"*\"}"}}]}}]}),
            json!({"choices": [{"delta": {}, "finish_reason": "stop"}]}),
        ],
    ));
    assert_eq!(turn.stop, Stop::Tools);
    let names: Vec<_> = turn
        .calls
        .iter()
        .map(|call| (call.id.as_str(), call.name.as_str()))
        .collect();
    assert_eq!(names, [("a", "Read"), ("b", "Glob")]);
    // An answer that was cut leaves no call that nobody answers.
    let mut talk = self::talk("ollama");
    let turn = talk.keep(read(
        Protocol::Chat,
        &[json!({"choices": [{"delta": {"tool_calls": [{"index": 0, "id": "a", "function": {"name": "Read", "arguments": "{\"fi"}}]}, "finish_reason": "length"}]})],
    ));
    assert_eq!(turn.stop, Stop::Cut);
    assert!(talk.body()["messages"][2].get("tool_calls").is_none());
}

#[test]
fn thoughts_in_the_text_of_a_small_model_are_not_the_answer() {
    assert_eq!(without_thoughts("<think>\nHm.\n</think>\n\nYes"), "Yes");
    assert_eq!(without_thoughts("Say <think> here"), "Say <think> here");
    assert_eq!(without_thoughts("<think>never ends"), "<think>never ends");
}

#[test]
fn a_question_is_asked_again_in_a_way_the_service_takes() {
    let mut talk = talk("anthropic");
    assert!(talk.adapt("max_tokens: 64000 > 8192, which is the maximum allowed number"));
    assert_eq!(talk.body()["max_tokens"], 8192);
    assert!(!talk.adapt("max_tokens: 64000 > 8192, which is the maximum allowed number"));
    let mut talk = self::talk("ollama");
    assert!(talk.adapt("Unknown field stream_options"));
    assert!(talk.body().get("stream_options").is_none());
    assert!(!talk.adapt("Unknown field stream_options"));
}

#[test]
fn a_person_reads_what_is_wrong_and_never_the_key() {
    let line = line("openai");
    let explain = |status, text: &str| line.explain(status, text, "gpt");
    let error = |text: &str| json!({"error": {"message": text}}).to_string();
    assert!(
        explain(401, &error("Incorrect key sk-secret-123456")).contains("did not accept the key")
    );
    assert!(!explain(401, &error("Incorrect key sk-secret-123456")).contains("secret"));
    assert!(explain(
        429,
        r#"{"error":{"message":"x","code":"insufficient_quota"}}"#
    )
    .contains("no credit left"));
    assert!(explain(
        403,
        r#"{"error":{"message":"Request blocked by policy","code":"content_filter"}}"#
    )
    .contains("declined this task"));
    assert!(explain(429, &error("insufficient_quota: add credit")).contains("no credit left"));
    assert!(explain(404, "").contains("does not know the model 'gpt'"));
    assert!(explain(
        400,
        &error("This model does not support tools: function calling")
    )
    .contains("cannot use tools"));
    assert!(
        explain(400, &error("maximum context length is 8192 tokens"))
            .contains("longer than this model can read")
    );
    assert!(explain(503, "<html><h1>Down</h1></html>").contains("problem of its own"));
    // Hidden before it is cut: half of a key is too much as well.
    let long = format!("{}sk-secret-123456", "a ".repeat(147));
    assert!(!explain(400, &error(&long)).contains("sk-"));
}

#[test]
fn the_code_of_an_error_counts_before_its_number() {
    let line = line("openai");
    let with = |code: &str| {
        json!({"error": {"message": "Request blocked by policy", "code": code}}).to_string()
    };
    for (status, text, why) in [
        (403, with("content_filter"), None),
        (400, with("content_policy_violation"), None),
        (429, with("insufficient_quota"), Some(Why::NoCredit)),
        (400, with("context_length_exceeded"), None),
        (401, with("context_length_exceeded"), None),
        (400, with("invalid_api_key"), Some(Why::NoKey)),
        (403, with("model_not_found"), Some(Why::NoModel)),
        (400, with("model_not_found"), Some(Why::NoModel)),
        (429, with("rate_limit_exceeded"), Some(Why::Busy)),
        (400, with("rate_limit_exceeded"), Some(Why::Busy)),
        (
            400,
            json!({"error": {"message": "No.", "innererror": {"code": "ResponsibleAIPolicyViolation"}}})
                .to_string(),
            None,
        ),
        (
            400,
            json!([{"error": {"message": "No.", "status": "API_KEY_INVALID"}}]).to_string(),
            Some(Why::NoKey),
        ),
        (403, "Forbidden".into(), Some(Why::NoModel)),
    ] {
        assert_eq!(line.no_answer(status, &text), why, "{status} {text}");
    }
}

#[tokio::test]
async fn what_a_service_did_before_its_answer_broke_off_still_counts() {
    use std::io::{Read, Write};
    let start = json!({"type": "message_start", "message": {
        "model": "claude-opus-5-6", "usage": {"input_tokens": 700, "output_tokens": 2}}});
    let search = json!({"type": "content_block_start", "index": 0, "content_block":
        {"type": "server_tool_use", "id": "s1", "name": "web_search", "input": {}}});
    let query = json!({"type": "content_block_delta", "index": 0, "delta":
        {"type": "input_json_delta", "partial_json": "{\"query\": \"soup\"}"}});
    let text = json!({"type": "content_block_start", "index": 0, "content_block":
        {"type": "text", "text": "Soup."}});
    let used = json!({"type": "message_delta", "delta": {"stop_reason": "end_turn"},
        "usage": {"output_tokens": 5}});
    let stop = json!({"type": "message_stop"});
    let answers = [
        vec![&start, &search, &query],
        vec![&start, &text, &used, &stop],
    ];
    let bodies = answers.map(|events| {
        let events = events.iter().map(|event| format!("data: {event}\n\n"));
        events.collect::<String>()
    });
    let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let mut line = line("anthropic");
    line.address = format!("http://{}/v1", listener.local_addr().unwrap());
    let served = std::thread::spawn(move || {
        for body in bodies {
            let (mut stream, _) = listener.accept().unwrap();
            let _ = stream.read(&mut [0u8; 65536]).unwrap();
            let head = "HTTP/1.1 200 OK\r\nConnection: close\r\n\r\n";
            stream.write_all(head.as_bytes()).unwrap();
            stream.write_all(body.as_bytes()).unwrap();
        }
    });
    let mut talk = talk("anthropic");
    let turn = talk.ask(&line, &|| {}).await.unwrap();
    served.join().unwrap();
    assert_eq!((turn.text.as_str(), turn.used.output), ("Soup.", 5));
    let broken = talk.take_broken();
    assert_eq!(broken.len(), 1);
    assert_eq!(broken[0].searches, ["soup"]);
    let used = broken[0].used;
    assert_eq!((used.known, used.input, used.output), (true, 700, 2));
    assert!(talk.take_broken().is_empty());

    // OpenAI says it when it begins to look something up.
    let began = json!({"type": "response.output_item.added", "item": {"type": "web_search_call"}});
    let found = read(Protocol::Responses, &[began]).so_far().unwrap();
    assert_eq!(found.searches, [""]);
    assert!(!found.used.known);
    // It also says at the end of an answer that failed what it did.
    let failed = json!({"type": "response.failed", "response": {
        "model": "gpt", "error": {"code": "server_error", "message": "Down"},
        "output": [{"type": "web_search_call", "action": {"type": "search", "query": "soup"}}],
        "usage": {"input_tokens": 70, "output_tokens": 3}}});
    let mut reader = Reader::new(Protocol::Responses);
    assert_eq!(
        reader.event(&failed).unwrap_err()["error"]["message"],
        "Down"
    );
    let found = reader.so_far().unwrap();
    assert_eq!(found.searches, ["soup"]);
    let used = found.used;
    assert_eq!((used.known, used.input, used.output), (true, 70, 3));
    // It never forgets a search that it told before.
    let search = json!({"type": "response.output_item.done", "item":
        {"type": "web_search_call", "action": {"type": "search", "query": "bread"}}});
    let begun = json!({"type": "response.output_item.done", "item": {"type": "reasoning"}});
    let failed = json!({"type": "response.failed", "response": {
        "error": {"code": "server_error"}, "output": [{"type": "message", "content": []}]}});
    for told in [vec![search.clone(), begun], vec![search]] {
        let mut reader = read(Protocol::Responses, &told);
        reader.event(&failed).unwrap_err();
        assert_eq!(reader.so_far().unwrap().searches, ["bread"]);
    }
    // The numbers can stand beside an error.
    let failed = json!({"error": {"message": "Down"},
        "usage": {"prompt_tokens": 8, "completion_tokens": 2}});
    let mut reader = Reader::new(Protocol::Chat);
    reader.event(&failed).unwrap_err();
    assert_eq!(reader.so_far().unwrap().used.input, 8);
    // Less than before says nothing new.
    let counted = json!({"choices": [],
        "usage": {"prompt_tokens": 800, "completion_tokens": 100, "cost": 0.5}});
    for usage in [json!({}), json!({"prompt_tokens": 3})] {
        let mut reader = read(Protocol::Chat, std::slice::from_ref(&counted));
        let failed = json!({"error": {"message": "Down"}, "usage": usage});
        reader.event(&failed).unwrap_err();
        let used = reader.so_far().unwrap().used;
        assert_eq!((used.known, used.input, used.output), (true, 800, 100));
        assert_eq!(used.cost, Some(0.5));
    }
    // Numbers without a word are something too.
    let numbers = json!({"choices": [], "usage": {"prompt_tokens": 9, "completion_tokens": 1}});
    let found = read(Protocol::Chat, &[numbers]).so_far().unwrap();
    assert_eq!((found.used.known, found.used.input), (true, 9));
    // Nothing had begun.
    let created = json!({"type": "response.created", "response": {}});
    assert!(read(Protocol::Responses, &[created]).so_far().is_none());
}

#[test]
fn additional_services_stream_chat_and_receive_only_the_offered_tool() {
    for id in [
        "vercel",
        "deepinfra",
        "scaleway",
        "sambanova",
        "siliconflow",
    ] {
        let mut chat = talk(id);
        let body = chat.body();
        assert_eq!(body["messages"][1]["content"], "Hello", "{id}");
        assert_eq!(body["tools"][0]["function"]["name"], "Read", "{id}");
        assert_eq!(body["stream"], true);
        let reader = read(
            chat.service.protocol,
            &[
                json!({"choices":[{"delta":{"content":"Hello there"},"finish_reason":null}]}),
                json!({"choices":[{"delta":{},"finish_reason":"stop"}]}),
            ],
        );
        assert_eq!(chat.keep(reader).text, "Hello there", "{id}");
    }
}
