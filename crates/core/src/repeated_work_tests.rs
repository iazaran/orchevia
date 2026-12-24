use super::*;
use chrono::TimeZone;

fn at(day: u32, hour: u32) -> DateTime<Utc> {
    Utc.with_ymd_and_hms(2026, 12, day, hour, 0, 0).unwrap()
}

fn ask(text: &str, day: u32) -> (&'static str, Prompt) {
    let prompt = Prompt {
        text: text.into(),
        cut: false,
        at: Some(at(day, 9)),
        opens: true,
        folder: None,
    };
    ("ChatGPT", prompt)
}

const LETTER: &str = "Dear team, thank you for the lovely stay in your hotel last week. \
    We enjoyed the breakfast and the quiet room a lot, but the shower was cold on two days, \
    and nobody at the desk could tell us why. We would like to hear from you what happened.";

#[test]
fn the_same_work_in_other_words_is_found_once() {
    let found = repeats(vec![
        ask("Write the weekly sales report for my shop", 1),
        ask("please write the weekly sales report for the shop", 8),
        ask("Write my weekly sales report, for my shop", 15),
        ask("What is the capital of Peru", 2),
        ask("Plan a birthday party for my daughter", 3),
    ]);
    assert_eq!(found.len(), 1, "{found:#?}");
    let one = &found[0];
    assert_eq!((one.at.len(), one.days), (3, 3));
    assert_eq!(one.text, "Write my weekly sales report, for my shop");
    assert_eq!(one.prompt, one.text);
    assert!(one.changing.is_empty());
    assert_eq!(one.apps, ["ChatGPT"]);
}

#[test]
fn what_changes_becomes_an_input() {
    let found = repeats(vec![
        ask("Sum up https://a.example/1 in 5 points for \"Anna\"", 1),
        ask("Sum up https://a.example/2 in 5 points for \"Ben\"", 2),
        ask("Sum up https://a.example/3 in 5 points for \"Cleo\"", 3),
    ]);
    let one = &found[0];
    assert_eq!(
        one.prompt,
        "Sum up {{input.link}} in 5 points for \"{{input.text}}\""
    );
    let last: Vec<&str> = one.changing.iter().map(|c| c.last.as_str()).collect();
    assert_eq!(last, ["https://a.example/3", "Cleo"]);
    // The prompt works as the prompt of a step.
    let vars = HashMap::from([
        ("input.link".to_string(), "L".to_string()),
        ("input.text".to_string(), "T".to_string()),
    ]);
    let (text, missing) = crate::prompt::render_prompt(&one.prompt, &vars);
    assert_eq!(text, "Sum up L in 5 points for \"T\"");
    assert!(missing.is_empty());
}

#[test]
fn a_letter_below_or_above_the_instruction_is_an_input() {
    let other = LETTER
        .replace("shower", "heating")
        .replace("hotel", "house");
    let third = LETTER.replace("breakfast", "garden");
    for (one, two, three) in [
        (
            format!("Write a kind reply to this mail:\n\n{LETTER}"),
            format!("Write a kind reply to this mail: {other}"),
            format!("write a kind reply to this mail:\n{third}"),
        ),
        (
            format!("{LETTER}\n\nWrite a kind reply to this mail"),
            format!("{other}\nWrite a kind reply to this mail"),
            format!("{third}\nWrite a kind reply to this mail"),
        ),
    ] {
        let found = repeats(vec![ask(&one, 1), ask(&two, 2), ask(&three, 3)]);
        assert_eq!(found.len(), 1);
        assert!(found[0].prompt.contains("{{input.text}}"), "{found:#?}");
        assert!(!found[0].prompt.contains("shower"));
        assert!(!found[0].text.contains("shower"));
        assert_eq!(found[0].changing.len(), 1);
    }
    // The same long text each time is part of the instruction.
    let own = format!("Answer like my office does:\n{LETTER}");
    let found = repeats(vec![ask(&own, 1), ask(&own, 2), ask(&own, 3)]);
    assert!(found[0].changing.is_empty());
    assert!(found[0].prompt.contains("shower"));
}

#[test]
fn small_talk_tries_and_old_work_are_left_out() {
    let inside = |text: &str| {
        let mut asked: Asked = (1..6).map(|day| ask(text, day)).collect();
        for (_, prompt) in &mut asked {
            prompt.opens = false;
        }
        repeats(asked).len()
    };
    // Only means something in its conversation.
    assert_eq!(inside("now commit and push to the branch"), 0);
    // A whole task does without one.
    assert_eq!(
        inside("Check my inbox, list open invoices and write a reminder for each customer"),
        1
    );
    let same = |days: [u32; 3]| repeats(days.map(|d| ask("Plan the menu of the week", d)).into());
    assert_eq!(same([1, 1, 1]).len(), 0, "three tries in one hour");
    assert_eq!(same([1, 1, 2]).len(), 0, "twice");
    assert_eq!(same([1, 2, 3]).len(), 1);
    assert_eq!(
        repeats((1..5).map(|day| ask("ok, please continue", day)).collect()).len(),
        0
    );
    let mut old: Asked = (1..5)
        .map(|day| ask("Plan the menu of the week", day))
        .collect();
    let mut later = ask("Something else entirely today", 1);
    later.1.at = Some(at(1, 9) + Duration::days(200));
    old.push(later);
    assert!(repeats(old).is_empty());
}

#[test]
fn keys_and_braces_do_not_reach_the_prompt() {
    let text = |n: u32| {
        format!("Load the shop orders with token=sk-ant-api03-abcdefghijklmnopqrstuvwxyz{n} into {{{{sheet}}}}")
    };
    let found = repeats(vec![ask(&text(1), 1), ask(&text(1), 2), ask(&text(1), 3)]);
    let one = &found[0];
    assert!(!one.prompt.contains("abcdefghijklmnop"), "{}", one.prompt);
    assert!(!one.text.contains("abcdefghijklmnop"), "{}", one.text);
    let (text, missing) = crate::prompt::render_prompt(&one.prompt, &HashMap::new());
    assert!(text.ends_with("{{sheet}}") && missing.is_empty(), "{text}");
}

#[test]
fn work_in_a_language_without_spaces_is_found() {
    let found = repeats(vec![
        ask("请帮我写今天的销售日报", 1),
        ask("请帮我写今天的销售日报。", 2),
        ask("帮我写今天的销售日报", 3),
        ask("北京的天气怎么样", 3),
    ]);
    assert_eq!(found.len(), 1);
    assert_eq!(found[0].at.len(), 3);
}

#[test]
fn the_history_of_the_programs_is_read() {
    let home = tempfile::tempdir().unwrap();
    let write = |path: &str, text: String| {
        let path = home.path().join(path);
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(path, text).unwrap();
    };
    let folder = home.path().to_string_lossy().into_owned();
    let line = |day: u32, text: &str, more: &str| {
        let text = serde_json::json!(text);
        let folder = serde_json::json!(folder);
        format!(
            r#"{{"type":"user","timestamp":"2026-12-0{day}T08:00:00Z","cwd":{folder},{more}"message":{{"role":"user","content":{text}}}}}"#
        )
    };
    let report = "Write the weekly sales report";
    write(
        ".claude/projects/a/1.jsonl",
        format!("{}\n{}", line(1, report, ""), line(1, "thanks a lot", "")),
    );
    // A continued conversation holds the lines of the one before.
    write(
        ".claude/projects/a/2.jsonl",
        format!(
            "{}\n{}",
            line(1, report, ""),
            line(2, "And now for France", "")
        ),
    );
    // A long one: its first question is far above the end that is read.
    let filler = format!(
        "{{\"type\":\"assistant\",\"text\":\"{}\"}}\n",
        "x".repeat(1000)
    );
    write(
        ".claude/projects/a/3.jsonl",
        format!("{}\n{}", line(3, report, ""), filler.repeat(1500)),
    );
    // Nobody typed these.
    write(
        ".claude/projects/a/4.jsonl",
        [
            line(4, report, r#""turnOrigin":"scheduled","#),
            line(5, report, r#""isCompactSummary":true,"#),
        ]
        .join("\n"),
    );
    write(
        ".codex/sessions/2026/12/06/rollout-1.jsonl",
        [
            r#"{"type":"session_meta","payload":{"cwd":"/gone"}}"#.to_string(),
            r##"{"timestamp":"2026-12-06T08:00:00Z","type":"response_item","payload":{"type":"message","role":"user","content":[{"type":"input_text","text":"# AGENTS.md instructions for /gone"}]}}"##.into(),
            r#"{"timestamp":"2026-12-06T08:00:01Z","type":"response_item","payload":{"type":"message","role":"user","content":[{"type":"input_text","text":"write a weekly sales report"}]}}"#.into(),
        ]
        .join("\n"),
    );
    write(
        ".codex/sessions/2026/12/07/rollout-2.jsonl",
        [
            r#"{"type":"session_meta","payload":{"cwd":"/gone","source":{"subagent":{"other":"guardian"}}}}"#,
            r#"{"timestamp":"2026-12-07T08:00:01Z","type":"event_msg","payload":{"type":"user_message","message":"write a weekly sales report"}}"#,
        ]
        .join("\n"),
    );
    let found = find_in(home.path());
    assert_eq!(found.sources.len(), 3);
    assert!(!found.sources[2].found);
    assert_eq!(found.repeats.len(), 1, "{found:#?}");
    let one = &found.repeats[0];
    assert_eq!(one.at.len(), 3);
    assert_eq!(one.apps, ["Claude Code", "Codex"]);
    // Asked in another folder too.
    assert_eq!(one.folder, None);
}

#[test]
fn what_is_only_a_part_says_so() {
    let long = |n: usize| "a very long letter about the hotel ".repeat(100 + n);
    let ask_cut = |text: String, day| {
        let (app, mut prompt) = ask(&text, day);
        prompt.text = text.chars().take(MAX_CHARS).collect();
        prompt.cut = prompt.text.len() < text.len();
        (app, prompt)
    };
    let letter = |n: usize| format!("Translate this to French:\n{}", long(n));
    let found = repeats((1..4).map(|n| ask_cut(letter(n), n as u32)).collect());
    let one = &found[0];
    assert!(one.changing[0].cut && !one.cut, "{one:#?}");
    assert_eq!(one.changing[0].last.chars().count(), MAX_LAST_CHARS);
    // The question itself goes on.
    let question = format!("{} Compare hotels in Lyon now", long(20).replace('\n', " "));
    let found = repeats((1..4).map(|n| ask_cut(question.clone(), n)).collect());
    assert!(found[0].cut);
    // Short ones are whole.
    let links = |n: u32| {
        ask(
            &format!("Sum up the article https://a.example/{n} in German"),
            n,
        )
    };
    let found = repeats((1..4).map(links).collect());
    assert!(!found[0].cut && !found[0].changing[0].cut);
}

#[test]
fn one_huge_chat_does_not_fill_the_memory() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("conversations.json");
    let mut text = String::from("[[");
    text.push_str(&"0,".repeat(MAX_CHAT_BYTES / 2 + 10_000));
    text.push_str("0]]");
    std::fs::write(&path, text).unwrap();
    let error = find_in_export(&path).unwrap_err();
    assert!(error.contains("too large"), "{error}");
}

#[test]
fn only_the_newest_questions_of_an_export_are_kept() {
    let mut export = Export::default();
    for n in 0..5 {
        let day = |i: u32| ask("Write a post about our rooms", 1 + (n + i) % 20).1;
        export.add("Claude", (0..10_000).map(day).collect());
    }
    assert!(export.newest.len() <= 2 * MAX_ASKED);
    export.keep_newest();
    assert_eq!(export.newest.len(), MAX_ASKED);
    assert_eq!(export.count["Claude"], 50_000);
    assert_eq!(export.newest[0].1.at, Some(at(20, 9)));
}

fn exported() -> (String, String) {
    let chat = |n: u32, text: &str| {
        serde_json::json!({"title": "t", "mapping": {
            "b": {"message": {"author": {"role": "assistant"}, "create_time": 1_796_000_002.5,
                "content": {"content_type": "text", "parts": ["Here it is"]}}},
            "a": {"message": {"author": {"role": "user"},
                "create_time": 1_796_000_000.5 + f64::from(n) * 86_400.0,
                "content": {"content_type": "text", "parts": [text]}}},
            "c": {"message": {"author": {"role": "user"}, "create_time": null,
                "content": {"content_type": "user_editable_context", "parts": ["I run a hotel"]}}},
            "root": {"message": null},
        }})
    };
    let chatgpt = serde_json::json!([
        chat(0, "Write a post about our rooms"),
        chat(1, "Write a post about our rooms"),
        chat(2, "write a post about our rooms!"),
    ]);
    let claude = |day: u32| {
        serde_json::json!({"name": "n", "chat_messages": [
            {"sender": "human", "text": "", "created_at": format!("2026-12-0{day}T10:00:00.5Z"),
                "content": [{"type": "text", "text": "Answer this review of a guest"}]},
            {"sender": "assistant", "text": "Sure", "created_at": "2026-12-01T10:00:09Z"},
        ]})
    };
    let claude = serde_json::json!([claude(1), claude(2), claude(3)]);
    (chatgpt.to_string(), claude.to_string())
}

#[test]
fn an_export_of_chats_is_read() {
    let dir = tempfile::tempdir().unwrap();
    let (chatgpt, claude) = exported();
    let plain = dir.path().join("conversations.json");
    std::fs::write(&plain, &claude).unwrap();
    let found = find_in_export(&plain).unwrap();
    assert_eq!(found.sources[0].name, "Claude");
    assert_eq!(found.repeats[0].text, "Answer this review of a guest");

    let zipped = dir.path().join("Export.ZIP");
    let mut zip = zip::ZipWriter::new(std::fs::File::create(&zipped).unwrap());
    let stored = zip::write::SimpleFileOptions::default();
    for (name, text) in [
        ("user.json", "{}"),
        ("export/conversations-000.json", chatgpt.as_str()),
    ] {
        zip.start_file(name, stored).unwrap();
        std::io::Write::write_all(&mut zip, text.as_bytes()).unwrap();
    }
    zip.finish().unwrap();
    let found = find_in_export(&zipped).unwrap();
    assert_eq!(found.sources[0].items, 3, "{found:#?}");
    assert_eq!(found.repeats[0].text, "write a post about our rooms!");

    for (name, text) in [("a.json", "{}"), ("b.json", "[]"), ("c.zip", "no zip")] {
        let path = dir.path().join(name);
        std::fs::write(&path, text).unwrap();
        assert!(find_in_export(&path).is_err(), "{name}");
    }
}

#[test]
fn many_questions_are_compared_fast() {
    let started = std::time::Instant::now();
    let asked: Asked = (0..10_000u32)
        .map(|n| {
            let text = format!("Tell topic{} apart from subject{} quickly", n, n / 7);
            ask(&text, 1 + n % 20)
        })
        .collect();
    repeats(asked);
    // Many that share a few words, but never enough.
    let alike: Asked = (0..10_000u32)
        .map(|n| {
            let words: Vec<String> = (0..12)
                .map(|i| format!("w{}", (n * 7 + i * i * 31) % 97))
                .collect();
            ask(&words.join(" "), 1 + n % 20)
        })
        .collect();
    repeats(alike);
    assert!(started.elapsed() < std::time::Duration::from_secs(20));
}

/// `cargo test look_at_this_computer -- --ignored --nocapture` shows counts
/// only, never a text.
#[test]
#[ignore = "reads the histories of this computer"]
fn look_at_this_computer() {
    let started = std::time::Instant::now();
    let found = find_in(Path::new(&std::env::var("HOME").unwrap()));
    println!("{:?} in {:?}", found.sources, started.elapsed());
    for one in &found.repeats {
        println!(
            "{} times on {} days, {} letters, {} inputs, {:?}",
            one.at.len(),
            one.days,
            one.text.len(),
            one.changing.len(),
            one.apps
        );
    }
}
