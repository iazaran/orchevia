//! What a person asks an AI again and again (v1.2.0), so that a workflow can
//! take it over.
//!
//! Runs only when the person asks for it. It reads the questions they typed
//! into Claude Code, Codex and Gemini CLI on this computer, or an export of
//! their ChatGPT or Claude chats, and compares the words. No AI is asked,
//! nothing is stored and nothing leaves this computer.

use crate::work_signals::{at_seconds, content_text, typed, Prompt, SignalSource, READERS};
use chrono::{DateTime, Duration, Local, Utc};
use regex::Regex;
use serde::de::{DeserializeSeed, SeqAccess, Visitor};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::cell::Cell;
use std::collections::{HashMap, HashSet};
use std::io::{BufReader, Read};
use std::ops::Range;
use std::path::Path;
use std::sync::OnceLock;

/// Asked at least so often, on at least so many days.
const MIN_TIMES: usize = 3;
const MIN_DAYS: usize = 2;
/// Two questions are the same work when they share this part of their words.
const SAME: f64 = 0.6;
const MAX_WORDS: usize = 40;
const MAX_REPEATS: usize = 12;
const MAX_TIMES: usize = 400;
/// The newest questions of an export that are compared.
const MAX_ASKED: usize = 20_000;
/// Work that ended long before the newest question is not repeated any more.
const RECENT_DAYS: i64 = 120;
/// The same question again within this time is another try.
const SAME_TRY_MINUTES: i64 = 30;
/// Room for years of chats. A small archive that grows without end stops here.
const MAX_EXPORT_BYTES: u64 = 4 * 1024 * 1024 * 1024;
/// One chat is read as a whole.
const MAX_CHAT_BYTES: usize = 48 * 1024 * 1024;
const MAX_CHARS: usize = 4000;
/// Groups that one question is compared with. The first ones share its rarest
/// words.
const MAX_COMPARED: usize = 2000;
const MAX_LAST_CHARS: usize = 200;
/// An instruction with a longer text below or above it.
const MAX_INSTRUCTION_BYTES: usize = 300;
const MIN_MATERIAL_BYTES: usize = 200;

/// A part of the question that is another one each time.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Changing {
    /// The name of the input: `link`, `file`, `text`, `number`, `date`, `mail`.
    pub name: String,
    pub kind: String,
    /// What it was the last time.
    pub last: String,
    /// `last` is only a part of it, or a secret in it is left out.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub cut: bool,
}

/// Something the person asked several times.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Repeat {
    /// Stays the same between two searches, so that it can be hidden.
    pub id: String,
    /// The instruction as it was asked the last time.
    pub text: String,
    /// The same with `{{input.…}}` for what changes.
    pub prompt: String,
    /// The question was longer: only its beginning is here.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub cut: bool,
    pub changing: Vec<Changing>,
    /// When it was asked, oldest first.
    pub at: Vec<DateTime<Utc>>,
    pub days: u32,
    /// The names of the programs or services.
    pub apps: Vec<String>,
    /// The folder it was nearly always asked in.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub folder: Option<String>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RepeatedWork {
    pub sources: Vec<SignalSource>,
    pub repeats: Vec<Repeat>,
}

/// Look at the AI programs of this computer.
pub fn find() -> Result<RepeatedWork, String> {
    let home = crate::workspace::home_dir()
        .ok_or_else(|| "Orchevia could not find your home folder.".to_string())?;
    Ok(find_in(&home))
}

/// [`find`] in a given home folder (tests use a temporary one).
pub fn find_in(home: &Path) -> RepeatedWork {
    let mut sources = Vec::new();
    let mut asked = Vec::new();
    for (id, name, read) in READERS {
        let harvest = read(home);
        sources.push(source(id, name, harvest.found, harvest.prompts.len()));
        asked.extend(harvest.prompts.into_iter().map(|prompt| (name, prompt)));
    }
    RepeatedWork {
        sources,
        repeats: repeats(asked),
    }
}

/// Look at an export of chats: the ZIP file of ChatGPT or Claude, or the
/// `conversations.json` in it.
pub fn find_in_export(path: &Path) -> Result<RepeatedWork, String> {
    const UNREADABLE: &str = "This file cannot be read.";
    const NONE: &str = "There are no chats in this file. Choose the ZIP file that ChatGPT or Claude sent you, or the conversations.json in it.";
    const NOT_WHOLE: &str =
        "This file cannot be read to its end. A chat in it is too large, or the file is damaged.";
    let why = |e: serde_json::Error| if e.is_io() { NOT_WHOLE } else { NONE };
    let file = std::fs::File::open(path).map_err(|_| UNREADABLE)?;
    let mut asked = Export::default();
    let zipped = path
        .extension()
        .is_some_and(|end| end.eq_ignore_ascii_case("zip"));
    if zipped {
        let mut archive = zip::ZipArchive::new(BufReader::new(file)).map_err(|_| UNREADABLE)?;
        let mut left = MAX_EXPORT_BYTES;
        for index in 0..archive.len() {
            let Ok(entry) = archive.by_index(index) else {
                continue;
            };
            let chats = entry.name().is_ok_and(|name| {
                let name = name.rsplit('/').next().unwrap_or_default();
                name.starts_with("conversations") && name.ends_with(".json")
            });
            if !chats {
                continue;
            }
            left = left.saturating_sub(entry.size());
            if left == 0 {
                return Err("This export is too large.".into());
            }
            let size = entry.size();
            read_chats(entry.take(size), &mut asked).map_err(why)?;
        }
    } else {
        read_chats(file.take(MAX_EXPORT_BYTES), &mut asked).map_err(why)?;
    }
    if asked.newest.is_empty() {
        return Err(NONE.into());
    }
    let sources = [("chatgpt", "ChatGPT"), ("claude-chats", "Claude")]
        .into_iter()
        .filter_map(|(id, name)| Some(source(id, name, true, *asked.count.get(name)?)))
        .collect();
    asked.keep_newest();
    Ok(RepeatedWork {
        sources,
        repeats: repeats(asked.newest),
    })
}

fn source(id: &str, name: &str, found: bool, items: usize) -> SignalSource {
    SignalSource {
        id: id.into(),
        name: name.into(),
        found,
        items: u32::try_from(items).unwrap_or(u32::MAX),
    }
}

type Asked = Vec<(&'static str, Prompt)>;

/// The questions of an export: how many there are, and the newest of them.
#[derive(Default)]
struct Export {
    newest: Asked,
    count: HashMap<&'static str, usize>,
}

impl Export {
    fn add(&mut self, app: &'static str, prompts: Vec<Prompt>) {
        if prompts.is_empty() {
            return;
        }
        *self.count.entry(app).or_default() += prompts.len();
        self.newest
            .extend(prompts.into_iter().map(|prompt| (app, prompt)));
        if self.newest.len() > 2 * MAX_ASKED {
            self.keep_newest();
        }
    }

    fn keep_newest(&mut self) {
        self.newest
            .sort_by_key(|(_, prompt)| std::cmp::Reverse(prompt.at));
        self.newest.truncate(MAX_ASKED);
    }
}

/// Stops when more is read than `left`.
struct Limited<'a, R> {
    from: R,
    left: &'a Cell<usize>,
}

impl<R: Read> Read for Limited<'_, R> {
    fn read(&mut self, into: &mut [u8]) -> std::io::Result<usize> {
        let read = self.from.read(into)?;
        let left = self.left.get().checked_sub(read);
        self.left
            .set(left.ok_or_else(|| std::io::Error::other("A chat is too large."))?);
        Ok(read)
    }
}

/// Read a list of chats one by one: an export can be larger than the memory.
fn read_chats(from: impl Read, asked: &mut Export) -> Result<(), serde_json::Error> {
    struct Chats<'a>(&'a mut Export, &'a Cell<usize>);
    impl<'de> DeserializeSeed<'de> for Chats<'_> {
        type Value = ();
        fn deserialize<D: serde::Deserializer<'de>>(self, from: D) -> Result<(), D::Error> {
            from.deserialize_seq(self)
        }
    }
    impl<'de> Visitor<'de> for Chats<'_> {
        type Value = ();
        fn expecting(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
            f.write_str("a list of chats")
        }
        fn visit_seq<A: SeqAccess<'de>>(self, mut list: A) -> Result<(), A::Error> {
            while let Some(chat) = list.next_element::<Value>()? {
                read_chat(&chat, self.0);
                self.1.set(MAX_CHAT_BYTES);
            }
            Ok(())
        }
    }
    let left = Cell::new(MAX_CHAT_BYTES);
    let from = BufReader::new(Limited { from, left: &left });
    Chats(asked, &left).deserialize(&mut serde_json::Deserializer::from_reader(from))
}

/// The questions of one chat of an export.
fn read_chat(chat: &Value, asked: &mut Export) {
    let mut found: Vec<Prompt> = Vec::new();
    let mut add = |text: Option<String>, at: Option<DateTime<Utc>>| {
        if let Some(text) = text.filter(|text| typed(text)) {
            let text = text.trim();
            found.push(Prompt {
                text: text.chars().take(MAX_CHARS).collect(),
                cut: text.chars().nth(MAX_CHARS).is_some(),
                at,
                ..Prompt::default()
            });
        }
    };
    let app = if let Some(messages) = chat["mapping"].as_object() {
        for message in messages.values().map(|node| &node["message"]) {
            let hidden = message["metadata"]["is_visually_hidden_from_conversation"] == true;
            let kind = message["content"]["content_type"].as_str();
            // The custom instructions are a message too.
            let said = matches!(kind, Some("text" | "multimodal_text"));
            if message["author"]["role"] != "user" || hidden || !said {
                continue;
            }
            let parts = message["content"]["parts"].as_array();
            let text = parts.map(|parts| {
                let texts: Vec<&str> = parts.iter().filter_map(Value::as_str).collect();
                texts.join("\n")
            });
            add(text, message["create_time"].as_f64().and_then(at_seconds));
        }
        "ChatGPT"
    } else if let Some(messages) = chat["chat_messages"].as_array() {
        for message in messages.iter().filter(|m| m["sender"] == "human") {
            let text = message["text"].as_str().filter(|text| !text.is_empty());
            let text = text.map(str::to_string);
            let at = message["created_at"].as_str();
            add(
                text.or_else(|| content_text(&message["content"])),
                at.and_then(|at| DateTime::parse_from_rfc3339(at).ok())
                    .map(DateTime::into),
            );
        }
        "Claude"
    } else {
        return;
    };
    // The messages of ChatGPT are in no order.
    found.sort_by_key(|prompt| prompt.at);
    if let Some(first) = found.first_mut() {
        first.opens = true;
    }
    asked.add(app, found);
}

/// Words that say nothing about the work itself.
const COMMON: &[&str] = &[
    "about",
    "again",
    "all",
    "also",
    "am",
    "an",
    "and",
    "any",
    "are",
    "as",
    "ask",
    "at",
    "be",
    "below",
    "but",
    "by",
    "can",
    "continue",
    "could",
    "do",
    "does",
    "done",
    "else",
    "fix",
    "follow",
    "following",
    "for",
    "from",
    "get",
    "give",
    "go",
    "good",
    "great",
    "hello",
    "help",
    "here",
    "hey",
    "hi",
    "how",
    "if",
    "in",
    "into",
    "is",
    "issue",
    "it",
    "just",
    "know",
    "let",
    "like",
    "make",
    "me",
    "more",
    "my",
    "need",
    "new",
    "next",
    "no",
    "not",
    "now",
    "of",
    "ok",
    "okay",
    "on",
    "one",
    "only",
    "or",
    "our",
    "out",
    "please",
    "problem",
    "proceed",
    "should",
    "so",
    "some",
    "sure",
    "task",
    "text",
    "thank",
    "thanks",
    "that",
    "the",
    "them",
    "then",
    "there",
    "these",
    "they",
    "thing",
    "this",
    "those",
    "to",
    "too",
    "try",
    "us",
    "use",
    "want",
    "was",
    "we",
    "well",
    "what",
    "when",
    "which",
    "will",
    "with",
    "work",
    "would",
    "yes",
    "you",
    "your",
];

/// The words that say what a question is about, without the parts that
/// change by their nature.
fn words(text: &str, marks: &[Mark]) -> Vec<String> {
    let mut plain = String::with_capacity(text.len());
    let mut from = 0;
    for mark in marks {
        plain.push_str(&text[from..mark.range.start]);
        plain.push(' ');
        from = mark.range.end;
    }
    plain.push_str(&text[from..]);
    let mut found: Vec<String> = Vec::new();
    let mut add = |word: String| {
        if found.len() < MAX_WORDS && !found.contains(&word) {
            found.push(word);
        }
    };
    for word in plain
        .to_lowercase()
        .split(|c: char| !c.is_alphanumeric())
        .filter(|word| !word.is_empty())
    {
        // Languages that write without spaces: two letters say as much as a word.
        if word.chars().any(unspaced) {
            let letters: Vec<char> = word.chars().collect();
            for pair in letters.windows(2) {
                add(pair.iter().collect());
            }
        } else if word.chars().count() >= 2 && !COMMON.contains(&word) {
            let one = word
                .strip_suffix('s')
                .filter(|one| one.len() > 3 && !one.ends_with('s'));
            add(one.unwrap_or(word).to_string());
        }
    }
    found
}

fn unspaced(c: char) -> bool {
    matches!(c, '\u{0E00}'..='\u{0E7F}' | '\u{3040}'..='\u{30FF}' | '\u{3400}'..='\u{9FFF}')
}

/// A part of a question that is usually another one the next time.
#[derive(Debug, Clone, PartialEq)]
struct Mark {
    kind: &'static str,
    range: Range<usize>,
}

fn marks_of(text: &str) -> Vec<Mark> {
    static FIND: OnceLock<Option<Regex>> = OnceLock::new();
    const KINDS: [&str; 6] = ["link", "mail", "text", "file", "date", "number"];
    let find = FIND.get_or_init(|| {
        Regex::new(concat!(
            r#"(?P<link>https?://[^\s"'<>)\]]+)"#,
            r"|(?P<mail>[\w.+-]+@[\w-]+\.[\w.-]*\w)",
            r#"|(?P<text>"[^"\n]{2,300}"|“[^”\n]{2,300}”|«[^»\n]{2,300}»)"#,
            r#"|(?P<file>(?:~/|\.{1,2}/|/|[A-Za-z]:\\)[^\s"'<>|,;]*\w|@?[\w-][\w./-]*\.(?i:pdf|docx?|xlsx?|csv|txt|md|png|jpe?g|mp[34]|mov|wav|pptx?|json|html?)\b)"#,
            r"|(?P<date>\d{4}-\d{2}-\d{2}|\d{1,2}[./]\d{1,2}[./]\d{2,4})",
            r"|(?P<number>#?\d[\d.,]*\d|#?\d)",
        ))
        .ok()
    });
    let Some(find) = find else {
        return Vec::new();
    };
    let (instruction, material) = parts(text);
    let mut marks = Vec::new();
    let mut from = instruction.start;
    while let Some(found) = find.captures_at(&text[..instruction.end], from) {
        let hit = KINDS
            .iter()
            .find_map(|kind| found.name(kind).map(|m| (*kind, m.range())));
        let Some((kind, range)) = hit else { break };
        // `and/or` is no file, and `v2` is no number.
        let inside = text[..range.start]
            .chars()
            .next_back()
            .is_some_and(char::is_alphanumeric);
        if inside {
            let first = text[range.start..].chars().next().map_or(1, char::len_utf8);
            from = range.start + first;
            continue;
        }
        from = range.end;
        marks.push(Mark { kind, range });
    }
    marks.extend(material.map(|range| Mark {
        kind: "text",
        range,
    }));
    marks.sort_by_key(|mark| mark.range.start);
    marks
}

/// The instruction of a question, and the longer text it was about:
/// "Translate this to French:" and a letter.
fn parts(text: &str) -> (Range<usize>, Option<Range<usize>>) {
    let whole = 0..text.len();
    let says = |part: &str| part.split_whitespace().count() >= 2 || part.chars().any(unspaced);
    let short = |part: &str| part.trim().len() <= MAX_INSTRUCTION_BYTES && says(part);
    let long = |part: &str, other: &str| {
        part.trim().len() >= MIN_MATERIAL_BYTES && part.len() >= 2 * other.len()
    };
    let trimmed = |range: Range<usize>| {
        let part = &text[range.clone()];
        let start = range.start + (part.len() - part.trim_start().len());
        start..start + part.trim().len()
    };
    let breaks = text.char_indices().filter_map(|(at, c)| {
        let next = text[at + c.len_utf8()..].chars().next();
        (c == '\n' || (matches!(c, ':' | '：') && next.is_none_or(char::is_whitespace)))
            .then_some(at + c.len_utf8())
    });
    for at in breaks.take_while(|at| *at <= MAX_INSTRUCTION_BYTES) {
        let (head, rest) = text.split_at(at);
        if short(head) && long(rest, head) {
            return (0..at, Some(trimmed(at..text.len())));
        }
    }
    if let Some(at) = text.rfind('\n') {
        let (rest, tail) = text.split_at(at);
        if short(tail) && long(rest, tail) {
            return (at..text.len(), Some(trimmed(0..at)));
        }
    }
    (whole, None)
}

/// Put the questions that ask for the same work together.
fn repeats(asked: Asked) -> Vec<Repeat> {
    struct One {
        app: &'static str,
        prompt: Prompt,
        at: DateTime<Utc>,
        marks: Vec<Mark>,
        /// The places of its words in the list of all words, in that order.
        words: Vec<usize>,
    }
    let mut all: Vec<(One, Vec<String>)> = asked
        .into_iter()
        .filter_map(|(app, prompt)| {
            let at = prompt.at?;
            let marks = marks_of(&prompt.text);
            let words = words(&prompt.text, &marks);
            // "Translate this:" and a letter needs one word, others two.
            let material = parts(&prompt.text).1.is_some();
            let enough = words.len() >= if material { 1 } else { 2 };
            let one = One {
                app,
                prompt,
                at,
                marks,
                words: Vec::new(),
            };
            enough.then_some((one, words))
        })
        .collect();
    all.sort_by_key(|(one, _)| one.at);
    let Some(newest) = all.last().map(|(one, _)| one.at) else {
        return Vec::new();
    };
    // Rare words first: two questions that share enough words also share one
    // of the first few, so only those are looked up.
    let mut known: HashMap<String, usize> = HashMap::new();
    for word in all.iter().flat_map(|(_, words)| words) {
        *known.entry(word.clone()).or_default() += 1;
    }
    let mut rare: Vec<(usize, String)> = known.into_iter().map(|(w, n)| (n, w)).collect();
    rare.sort_unstable();
    let place: HashMap<&str, usize> = rare
        .iter()
        .enumerate()
        .map(|(place, (_, word))| (word.as_str(), place))
        .collect();
    let all: Vec<One> = all
        .into_iter()
        .map(|(mut one, words)| {
            one.words = words
                .iter()
                .filter_map(|word| place.get(word.as_str()).copied())
                .collect();
            one.words.sort_unstable();
            one
        })
        .collect();
    let mut groups: Vec<Vec<usize>> = Vec::new();
    let mut by_word: HashMap<usize, Vec<usize>> = HashMap::new();
    for (index, one) in all.iter().enumerate() {
        let size = one.words.len();
        // At least this many words have to be the same ones.
        let shared = (SAME * size as f64).ceil() as usize;
        let looked_up = &one.words[..(size + 1).saturating_sub(shared.max(1))];
        let mut tried = HashSet::new();
        let mut best: Option<(f64, usize)> = None;
        let near = looked_up.iter().filter_map(|word| by_word.get(word));
        for group in near.flatten() {
            if tried.len() >= MAX_COMPARED {
                break;
            }
            if !tried.insert(*group) {
                continue;
            }
            let first = &all[groups[*group][0]].words;
            let same = in_both(first, &one.words);
            let alike = same as f64 / (first.len() + size - same) as f64;
            if alike >= SAME && best.is_none_or(|(most, _)| alike > most) {
                best = Some((alike, *group));
            }
        }
        if let Some((_, group)) = best {
            groups[group].push(index);
        } else {
            for word in looked_up {
                by_word.entry(*word).or_default().push(groups.len());
            }
            groups.push(vec![index]);
        }
    }
    let day = |at: DateTime<Utc>| at.with_timezone(&Local).date_naive();
    let mut found: Vec<Repeat> = groups
        .into_iter()
        .filter_map(|group| {
            let ones: Vec<&One> = group.iter().map(|index| &all[*index]).collect();
            let (first, last) = (ones.first()?, ones.last()?);
            // Asked again at once is another try, not another time.
            let mut at: Vec<DateTime<Utc>> = Vec::new();
            for one in &ones {
                let again =
                    |last: &DateTime<Utc>| one.at - *last < Duration::minutes(SAME_TRY_MINUTES);
                if !at.last().is_some_and(again) {
                    at.push(one.at);
                }
            }
            let days: HashSet<_> = at.iter().map(|at| day(*at)).collect();
            // "Now commit and push" only means something in its conversation.
            let opens = ones.iter().filter(|one| one.prompt.opens).count();
            let alone = opens * 2 >= ones.len() || first.words.len() >= 6;
            let old = newest - last.at > Duration::days(RECENT_DAYS);
            if at.len() < MIN_TIMES || days.len() < MIN_DAYS || !alone || old {
                return None;
            }
            let others: Vec<(&str, &[Mark])> = ones[..ones.len() - 1]
                .iter()
                .map(|one| (one.prompt.text.as_str(), one.marks.as_slice()))
                .collect();
            let (prompt, mut changing) = template(&last.prompt.text, &last.marks, &others);
            // The end is gone: of the longer text at the end, or of the question.
            let mut cut = last.prompt.cut;
            let end = last
                .marks
                .last()
                .filter(|m| m.range.end == last.prompt.text.len());
            if let (true, Some(mark)) = (cut, end) {
                let value = &last.prompt.text[mark.range.clone()];
                let part = changing
                    .iter_mut()
                    .find(|part| part.kind == mark.kind && value.starts_with(part.last.as_str()));
                if let Some(part) = part {
                    part.cut = true;
                    cut = false;
                }
            }
            let mut apps: Vec<String> = Vec::new();
            for one in &ones {
                if !apps.iter().any(|app| app == one.app) {
                    apps.push(one.app.to_string());
                }
            }
            let folder = last.prompt.folder.clone().filter(|folder| {
                let there = |one: &&&One| one.prompt.folder.as_ref() == Some(folder);
                let most = ones.iter().filter(there).count() * 5 >= ones.len() * 4;
                // A look at another computer would sign the person in there.
                most && !crate::paths::is_elsewhere(folder) && crate::paths::is_folder(folder)
            });
            let mut words: Vec<&str> = first.words.iter().map(|w| rare[*w].1.as_str()).collect();
            words.sort_unstable();
            let id = Sha256::digest(words.join(" ").as_bytes());
            let id = id.iter().take(8).map(|b| format!("{b:02x}")).collect();
            let instruction = parts(&last.prompt.text).0;
            let said = last.prompt.text[instruction].trim();
            Some(Repeat {
                id,
                text: crate::run_memory::scrub_secrets(said),
                prompt,
                cut,
                changing,
                days: u32::try_from(days.len()).unwrap_or(u32::MAX),
                at: at.split_off(at.len().saturating_sub(MAX_TIMES)),
                apps,
                folder,
            })
        })
        .collect();
    found.sort_by_key(|one| {
        std::cmp::Reverse((one.days as usize * 2 + one.at.len(), one.at.last().copied()))
    });
    found.truncate(MAX_REPEATS);
    found
}

/// How many numbers two sorted lists share.
fn in_both(a: &[usize], b: &[usize]) -> usize {
    let (mut a, mut b) = (a.iter().peekable(), b.iter().peekable());
    let mut both = 0;
    while let (Some(x), Some(y)) = (a.peek(), b.peek()) {
        match x.cmp(y) {
            std::cmp::Ordering::Less => {
                a.next();
            }
            std::cmp::Ordering::Greater => {
                b.next();
            }
            std::cmp::Ordering::Equal => {
                both += 1;
                a.next();
                b.next();
            }
        }
    }
    both
}

/// The question with an input for each part that was another one before.
fn template(text: &str, marks: &[Mark], others: &[(&str, &[Mark])]) -> (String, Vec<Changing>) {
    let mut changing: Vec<Changing> = Vec::new();
    let mut out = String::with_capacity(text.len());
    // `{{` in a question is no input.
    let plain = |part: &str| crate::run_memory::scrub_secrets(part).replace("{{", "\\{{");
    let mut from = 0;
    for mark in marks {
        let value = &text[mark.range.clone()];
        let had = |(other, marks): &&(&str, &[Mark])| {
            marks
                .iter()
                .any(|m| m.kind == mark.kind && &other[m.range.clone()] == value)
        };
        // The same in most of them belongs to the instruction.
        if others.iter().filter(had).count() * 2 > others.len() {
            continue;
        }
        let known = changing
            .iter()
            .find(|one| one.kind == mark.kind && one.last == value)
            .map(|one| one.name.clone());
        let name = known.unwrap_or_else(|| {
            let before = changing.iter().filter(|one| one.kind == mark.kind).count();
            let name = match before {
                0 => mark.kind.to_string(),
                more => format!("{}{}", mark.kind, more + 1),
            };
            changing.push(Changing {
                name: name.clone(),
                kind: mark.kind.into(),
                last: value.to_string(),
                cut: false,
            });
            name
        });
        out.push_str(&plain(&text[from..mark.range.start]));
        // The quotes around a text stay.
        let quoted = value.starts_with(['"', '“', '«']) && mark.kind == "text";
        let first = value.chars().next().map_or(0, char::len_utf8);
        let last = value.chars().next_back().map_or(0, char::len_utf8);
        let (open, close) = if quoted {
            (&value[..first], &value[value.len() - last..])
        } else {
            ("", "")
        };
        out.push_str(&format!("{open}{{{{input.{name}}}}}{close}"));
        from = mark.range.end;
    }
    out.push_str(&plain(&text[from..]));
    for one in &mut changing {
        let inner = one.last.trim_matches(['"', '“', '”', '«', '»']);
        let last: String = crate::run_memory::scrub_secrets(inner)
            .chars()
            .take(MAX_LAST_CHARS)
            .collect();
        one.cut = last != inner;
        one.last = last;
    }
    (out, changing)
}

#[cfg(test)]
#[path = "repeated_work_tests.rs"]
mod tests;
