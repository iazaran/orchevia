//! The language of the texts that the core itself sends to people: alerts,
//! notifications of the system, the tray and the pages it shows in a browser.
//!
//! Inside, every text is plain English, also in the database. It is translated
//! once, at the moment it leaves, with the same lists and the same rules as the
//! pages of the app (`src/lib/language.ts`; `src/test/language.json` holds
//! examples for both). A text without a translation stays English.
use std::cmp::Reverse;
use std::collections::HashMap;
use std::io::Read;
use std::sync::atomic::{AtomicU8, Ordering};
use std::sync::OnceLock;

mod reasons;
pub use reasons::forms as forms_of_reason;

/// `de`, or `system:de` on a computer that speaks German.
pub const SETTING: &str = "ui.language";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Language {
    English,
    French,
    Dutch,
    German,
    Spanish,
}

const ALL: [Language; 5] = [
    Language::English,
    Language::French,
    Language::Dutch,
    Language::German,
    Language::Spanish,
];

static NOW: AtomicU8 = AtomicU8::new(0);

/// Send texts in this language from now on.
pub fn configure(language: Language) {
    NOW.store(language as u8, Ordering::Relaxed);
}

/// The language that the app speaks now.
pub fn now() -> Language {
    ALL.get(usize::from(NOW.load(Ordering::Relaxed)))
        .copied()
        .unwrap_or(Language::English)
}

/// A text of the app in the language of the person. Never for texts of people.
pub fn say(text: &str) -> String {
    now().say(text)
}

impl Language {
    pub fn code(self) -> &'static str {
        match self {
            Self::English => "en",
            Self::French => "fr",
            Self::Dutch => "nl",
            Self::German => "de",
            Self::Spanish => "es",
        }
    }

    pub fn parse(setting: &str) -> Result<Self, String> {
        let code = setting.strip_prefix("system:").unwrap_or(setting);
        ALL.into_iter()
            .find(|language| language.code() == code)
            .ok_or_else(|| "Orchevia does not speak this language.".to_string())
    }

    /// What the person chose. English until the app was open once.
    pub fn of(db: &crate::db::SqliteDb) -> Self {
        db.get_setting(SETTING)
            .ok()
            .flatten()
            .and_then(|setting| Self::parse(&setting).ok())
            .unwrap_or(Self::English)
    }

    pub fn say(self, text: &str) -> String {
        match self.words() {
            Some(words) => words.shown(text),
            None => text.to_string(),
        }
    }

    /// The translation of a whole text of the app, and of nothing less.
    pub fn whole(self, text: &str) -> Option<String> {
        let words = self.words()?;
        words
            .exact
            .get(text)
            .cloned()
            .or_else(|| words.with_its_steps(text))
    }

    fn words(self) -> Option<&'static Words> {
        static LISTS: [OnceLock<Words>; 4] = [const { OnceLock::new() }; 4];
        let (list, packed): (_, &[u8]) = match self {
            Self::English => return None,
            Self::French => (
                &LISTS[0],
                include_bytes!(concat!(env!("OUT_DIR"), "/fr.json.gz")),
            ),
            Self::Dutch => (
                &LISTS[1],
                include_bytes!(concat!(env!("OUT_DIR"), "/nl.json.gz")),
            ),
            Self::German => (
                &LISTS[2],
                include_bytes!(concat!(env!("OUT_DIR"), "/de.json.gz")),
            ),
            Self::Spanish => (
                &LISTS[3],
                include_bytes!(concat!(env!("OUT_DIR"), "/es.json.gz")),
            ),
        };
        Some(list.get_or_init(|| {
            let names = include_bytes!(concat!(env!("OUT_DIR"), "/names.json.gz"));
            Words::new(unpacked(packed), &unpacked(names))
        }))
    }
}

fn unpacked<T: serde::de::DeserializeOwned>(packed: &[u8]) -> HashMap<String, T> {
    let mut text = String::new();
    let read = flate2::read::GzDecoder::new(packed).read_to_string(&mut text);
    read.ok()
        .and_then(|_| serde_json::from_str(&text).ok())
        .unwrap_or_default()
}

/// Longer texts are results and logs, not messages.
const LONGEST: usize = 3000;
/// Fewer fixed letters than this fit too much: only numbers, or a value in another
/// message. A sentence that stands by itself can be of a person.
const WEAK: usize = 5;
const DEEPEST: usize = 3;
/// One message has at most so many sentences.
const MOST_SENTENCES: usize = 4;
const OPENING: [char; 7] = ['“', '‘', '„', '«', '"', '\'', '`'];
const CLOSING: [char; 7] = ['”', '’', '“', '»', '"', '\'', '`'];

struct Pattern {
    /// The fixed texts between the numbers.
    parts: Vec<String>,
    /// Letters that are fixed. The pattern with the most of them wins.
    weight: usize,
    text: String,
    /// The numbers that hold a name of a person or a file.
    names: Vec<usize>,
}

struct Words {
    exact: HashMap<String, String>,
    patterns: Vec<Pattern>,
}

impl Words {
    fn new(exact: HashMap<String, String>, names: &HashMap<String, Vec<usize>>) -> Self {
        let mut patterns: Vec<Pattern> = exact
            .iter()
            .filter(|(message, _)| !has_tag(message))
            .filter_map(|(message, text)| {
                let parts: Vec<String> = cut(message)
                    .into_iter()
                    .filter_map(|piece| match piece {
                        Piece::Fixed(fixed) => Some(fixed.to_string()),
                        Piece::Number(_) => None,
                    })
                    .collect();
                let letters = |part: &String| part.chars().filter(|c| c.is_alphanumeric()).count();
                let weight = parts.iter().map(letters).sum();
                (parts.len() > 1 && weight > 0).then(|| Pattern {
                    parts,
                    weight,
                    text: text.clone(),
                    names: names.get(message).cloned().unwrap_or_default(),
                })
            })
            .collect();
        // The best first, and always in the same order. `{0} is missing.` with its
        // full stop goes before `{0} is missing`.
        patterns.sort_by_cached_key(|one| {
            let fixed: usize = one.parts.iter().map(|part| part.chars().count()).sum();
            (Reverse((one.weight, fixed)), one.parts.clone())
        });
        Self { exact, patterns }
    }

    /// The steps of a new workflow have new ids, so `Late: {{node.x1.output}}` is
    /// the text with `{{node.late.output}}` in it.
    fn with_its_steps(&self, text: &str) -> Option<String> {
        if !text.contains(STEP) {
            return None;
        }
        let (asked, steps) = without_steps(text);
        self.exact.iter().find_map(|(message, translation)| {
            if !message.contains(STEP) {
                return None;
            }
            let (one, own) = without_steps(message);
            let id = |step: &str| {
                let at = own.iter().position(|one| *one == step);
                at.and_then(|at| steps.get(at))
                    .map_or_else(|| step.to_string(), |step| (*step).to_string())
            };
            (one == asked).then(|| each_step(translation, id))
        })
    }

    fn shown(&self, text: &str) -> String {
        let bare = within(text);
        if bare.is_empty() {
            return text.to_string();
        }
        match self.look(bare, 0, true) {
            Some(found) => text.replacen(bare, &found, 1),
            None => text.to_string(),
        }
    }

    fn look(&self, text: &str, depth: usize, alone: bool) -> Option<String> {
        if let Some(exact) = self.exact.get(text) {
            return Some(exact.clone());
        }
        // `1 needs a look.` is a message with a full stop, not one about `a look.`.
        let bare = text.strip_suffix('.');
        if let Some(exact) = bare.and_then(|bare| self.exact.get(bare)) {
            return Some(format!("{exact}."));
        }
        if text.chars().count() > LONGEST || !text.chars().any(char::is_alphabetic) {
            return None;
        }
        // `A failed. B failed` is two messages, not one about `A failed. B`.
        let best = self.best_fit(text, alone);
        if best
            .as_ref()
            .is_none_or(|(_, parts)| parts.iter().any(is_several))
        {
            if let Some(pieces) = self.in_pieces(text, depth, best.is_none()) {
                return Some(pieces);
            }
        }
        match best {
            Some((pattern, parts)) => Some(self.filled(pattern, &parts, depth)),
            // The end of a list of messages has a full stop of its own.
            None => self
                .look(bare?, depth, alone)
                .map(|inner| format!("{inner}.")),
        }
    }

    /// The pattern with the most fixed letters that this text has, and what stands
    /// in its numbers.
    fn best_fit<'a>(&self, text: &'a str, alone: bool) -> Option<(&Pattern, Vec<&'a str>)> {
        let numbers = |part: &&str| {
            !part.is_empty()
                && part
                    .chars()
                    .all(|c| c.is_ascii_digit() || c.is_whitespace() || ".,:".contains(c))
        };
        self.patterns.iter().find_map(|one| {
            let found = fits(&one.parts, one.weight >= WEAK, text)?;
            let mut around = one.parts.iter().zip(one.parts.iter().skip(1)).zip(&found);
            if around.any(|((before, after), part)| {
                is_one_word(before, part) || is_one_word(part, after)
            }) {
                return None;
            }
            // `{0} steps` counts, so it says nothing about “Dance steps”.
            let counts = matches!(&one.parts[..], [first, word]
            if first.is_empty()
                && word.strip_prefix(' ').is_some_and(|word| {
                    !word.is_empty() && word.chars().all(char::is_lowercase)
                }));
            let strong = !counts && (one.weight >= WEAK || !alone);
            (strong || found.iter().all(numbers)).then_some((one, found))
        })
    }

    /// One message that has several sentences itself.
    fn look_whole(&self, text: &str, depth: usize) -> Option<String> {
        if let Some(exact) = self.exact.get(text) {
            return Some(exact.clone());
        }
        let (pattern, parts) = self.best_fit(text, true)?;
        (!parts.iter().any(is_several)).then(|| self.filled(pattern, &parts, depth))
    }

    /// The translation of this pattern with what stood in the text.
    fn filled(&self, pattern: &Pattern, parts: &[&str], depth: usize) -> String {
        let mut out = String::new();
        for piece in cut(&pattern.text) {
            match piece {
                Piece::Fixed(fixed) => out.push_str(fixed),
                Piece::Number(at) => {
                    let part = parts.get(at).copied().unwrap_or_default();
                    // Names that people gave stand in quotes, or the list knows them.
                    let before = pattern.parts.get(at).map_or("", |one| one.trim_end());
                    let after = pattern.parts.get(at + 1).map_or("", |one| one.trim_start());
                    let quoted = before.ends_with(OPENING) && after.starts_with(CLOSING);
                    let alone = part.strip_prefix('“').and_then(|one| one.strip_suffix('”'));
                    let quoted = quoted || alone.is_some_and(|one| !one.contains(['“', '”']));
                    let given = quoted || pattern.names.contains(&at);
                    let look = |text: &str| self.look(text, depth + 1, false);
                    // `X is not clear: “Y” is missing.` has the full stop of both messages.
                    let with_stop = || {
                        let stop = after.starts_with('.');
                        let whole = stop.then(|| look(&format!("{part}."))).flatten()?;
                        whole.strip_suffix('.').map(String::from)
                    };
                    let known = (!given && depth < DEEPEST)
                        .then(|| with_stop().or_else(|| look(part)))
                        .flatten();
                    out.push_str(known.as_deref().unwrap_or(part));
                }
            }
        }
        out
    }

    /// Several messages in one text: lines, sentences, parts with a dot between, lists.
    fn in_pieces(&self, text: &str, depth: usize, partly: bool) -> Option<String> {
        if depth >= DEEPEST {
            return None;
        }
        let pieces = sentences(text);
        if pieces.len() > 1 {
            return self.every_piece(&pieces, depth, partly, MOST_SENTENCES);
        }
        // A list only when every word of it is known. Else it can be a sentence.
        let list: Vec<&str> = text.split(", ").collect();
        let last = list.len() - 1;
        let list: Vec<(&str, &str)> = list
            .into_iter()
            .enumerate()
            .map(|(at, one)| (one, if at < last { ", " } else { "" }))
            .collect();
        (last > 0)
            .then(|| self.every_piece(&list, depth, false, 1))
            .flatten()
    }

    /// The pieces, each with what stands after it. `most`: so many of them can be
    /// one message, such as `It is not over yet. This is known so far.`
    fn every_piece(
        &self,
        pieces: &[(&str, &str)],
        depth: usize,
        partly: bool,
        most: usize,
    ) -> Option<String> {
        let mut some = false;
        let mut out = String::new();
        let mut left = pieces;
        while let Some(((first, after), rest)) = left.split_first() {
            let several = (2..=most.min(left.len())).rev().find_map(|count| {
                let (run, _) = left.split_at(count);
                let (last, before) = run.split_last()?;
                let mut text: String = before.iter().flat_map(|(one, end)| [*one, *end]).collect();
                text.push_str(last.0);
                let found = self.look_whole(&text, depth + 1)?;
                Some((count, found, last.1))
            });
            if let Some((count, found, after)) = several {
                some = true;
                out.push_str(&found);
                out.push_str(after);
                left = &left[count..];
                continue;
            }
            let found = if first.chars().any(char::is_alphabetic) {
                self.look(first, depth + 1, true)
            } else {
                Some((*first).to_string())
            };
            match found {
                Some(found) => {
                    some |= found != *first;
                    out.push_str(&found);
                }
                None if partly => out.push_str(first),
                None => return None,
            }
            out.push_str(after);
            left = rest;
        }
        some.then_some(out)
    }
}

/// Two messages or more, or a list.
fn is_several(part: &&str) -> bool {
    sentences(part).len() > 1 || part.contains(", ")
}

enum Piece<'a> {
    Fixed(&'a str),
    Number(usize),
}

/// `Saved {0} files.` as fixed texts with numbers between, a text at both ends.
fn cut(message: &str) -> Vec<Piece<'_>> {
    let mut out = Vec::new();
    let mut from = 0;
    let mut at = 0;
    while let Some(found) = message[at..].find('{') {
        let open = at + found;
        let digits = message[open + 1..]
            .bytes()
            .take_while(u8::is_ascii_digit)
            .count();
        let close = open + 1 + digits;
        let number = message[open + 1..close].parse().ok();
        at = open + 1;
        if let Some(number) = number.filter(|_| message[close..].starts_with('}')) {
            out.push(Piece::Fixed(&message[from..open]));
            out.push(Piece::Number(number));
            from = close + 1;
            at = from;
        }
    }
    out.push(Piece::Fixed(&message[from..]));
    out
}

/// `<1>` and `<2/>` stand for elements of a page.
fn has_tag(message: &str) -> bool {
    message.split('<').skip(1).any(|rest| {
        let digits = rest.bytes().take_while(u8::is_ascii_digit).count();
        digits > 0 && (rest[digits..].starts_with('>') || rest[digits..].starts_with("/>"))
    })
}

/// What stands in the numbers of a pattern, or `None` when it does not fit. Only a
/// `strong` one can cut a name in two.
fn fits<'a>(parts: &[String], strong: bool, text: &'a str) -> Option<Vec<&'a str>> {
    let (first, rest) = parts.split_first()?;
    let (last, middle) = rest.split_last()?;
    let mut left = text
        .strip_prefix(first.as_str())?
        .strip_suffix(last.as_str())?;
    let mut out = Vec::new();
    for part in middle {
        // The words of a name do not count: “Only what is new” is empty.
        let whole = left
            .match_indices(part.as_str())
            .map(|(at, _)| at)
            .find(|at| !is_within_name(&left[..*at]));
        let cut = || strong.then(|| left.find(part.as_str()));
        let at = whole.or_else(|| cut().flatten())?;
        out.push(&left[..at]);
        left = &left[at + part.len()..];
    }
    out.push(left);
    Some(out)
}

/// Whether a text ends within a name in quotes or within brackets, such as
/// `Result of “Only what` and `Notes (date`.
fn is_within_name(text: &str) -> bool {
    let differ =
        |open: char, close: char| text.matches(open).count() != text.matches(close).count();
    differ('“', '”') || differ('(', ')')
}

/// `column{0}` is about `column2`, and not about `columns`.
fn is_one_word(before: &str, after: &str) -> bool {
    before.ends_with(char::is_alphabetic) && after.starts_with(char::is_alphabetic)
}

const STEP: &str = "{{node.";

/// The text with another name for each of its steps.
fn each_step(text: &str, mut name: impl FnMut(&str) -> String) -> String {
    let mut pieces = text.split(STEP);
    let mut out = pieces.next().unwrap_or_default().to_string();
    for piece in pieces {
        let end = piece.find(['{', '}', '.']).unwrap_or(piece.len());
        out.push_str(STEP);
        out.push_str(&name(&piece[..end]));
        out.push_str(&piece[end..]);
    }
    out
}

/// The text with `0`, `1` and so on for the steps in it, and what they are called.
fn without_steps(text: &str) -> (String, Vec<String>) {
    let mut steps: Vec<String> = Vec::new();
    let bare = each_step(text, |step| {
        let known = steps.iter().position(|one| one == step);
        let at = known.unwrap_or_else(|| {
            steps.push(step.to_string());
            steps.len() - 1
        });
        at.to_string()
    });
    (bare, steps)
}

/// The pieces of a text with what stands between them.
fn sentences(text: &str) -> Vec<(&str, &str)> {
    let mut out = Vec::new();
    let mut from = 0;
    let mut skip = 0;
    for (at, sign) in text.char_indices() {
        if at < skip {
            continue;
        }
        let rest = &text[at..];
        let length = if sign == '·' && text[from..at].ends_with(' ') && rest.starts_with("· ") {
            // The space before it belongs to the sign.
            out.push((&text[from..at - 1], " · "));
            from = at + "· ".len();
            skip = from;
            continue;
        } else if sign.is_whitespace() {
            let space = rest.len() - rest.trim_start().len();
            let after = rest[space..].chars().next();
            let before = text[from..at].trim_end_matches(['"', '”', '’', ')']);
            let ends = text[from..at].len() - before.len() <= "”".len()
                && before.ends_with(['.', '!', '?', ':']);
            let begins = after.is_some_and(|c| {
                c.is_uppercase() || c.is_numeric() || ['“', '‘', '"', '\''].contains(&c)
            });
            if rest[..space].contains('\n') || (space == 1 && ends && begins) {
                space
            } else {
                0
            }
        } else {
            0
        };
        if length > 0 {
            out.push((&text[from..at], &text[at..at + length]));
            from = at + length;
            skip = from;
        }
    }
    out.push((&text[from..], ""));
    out
}

/// Spaces and signs around a text are no part of the message: `✓ Saved`.
fn within(text: &str) -> &str {
    let sign = |c: char| c.is_whitespace() || "·•→←↑↓✓✗×▸▾▶✦⧉⤢".contains(c);
    let mut start = text.trim_start_matches(sign);
    while let Some(rest) = start.strip_prefix("+ ") {
        start = rest.trim_start_matches(sign);
    }
    start.trim_end_matches(sign)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[derive(serde::Deserialize)]
    struct Cases {
        words: HashMap<String, String>,
        names: HashMap<String, Vec<usize>>,
        cases: Vec<(String, String)>,
    }

    #[test]
    fn a_text_reads_the_same_as_on_the_pages() {
        let Cases {
            words,
            names,
            cases,
        } = serde_json::from_str(include_str!("../../../src/test/language.json")).unwrap();
        let words = Words::new(words, &names);
        for (english, wanted) in cases {
            assert_eq!(words.shown(&english), wanted, "{english}");
        }
    }

    #[test]
    fn the_setting_is_a_language_or_the_one_of_the_computer() {
        assert_eq!(Language::parse("nl"), Ok(Language::Dutch));
        assert_eq!(Language::parse("system:es"), Ok(Language::Spanish));
        for wrong in [
            "",
            "system",
            "system:",
            "pt",
            "DE",
            "de-AT",
            "system:system:de",
        ] {
            assert!(Language::parse(wrong).is_err(), "{wrong}");
        }
        let db = crate::db::SqliteDb::open_in_memory().unwrap();
        assert_eq!(Language::of(&db), Language::English);
        db.set_setting(SETTING, "system:fr").unwrap();
        assert_eq!(Language::of(&db), Language::French);
        db.set_setting(SETTING, "nonsense").unwrap();
        assert_eq!(Language::of(&db), Language::English);
    }

    #[test]
    fn the_lists_are_packed_into_the_app() {
        for (language, title, body) in [
            (
                Language::French,
                "Un workflow a échoué",
                "«\u{202f}Home\u{202f}» a échoué.",
            ),
            (
                Language::Dutch,
                "Een workflow is mislukt",
                "‘Home’ is mislukt.",
            ),
            (
                Language::German,
                "Ein Workflow ist fehlgeschlagen",
                "„Home“ ist fehlgeschlagen.",
            ),
            (
                Language::Spanish,
                "Un flujo ha fallado",
                "«Home» ha fallado.",
            ),
        ] {
            assert_eq!(language.say("A workflow failed"), title);
            // The name of a workflow is no word of the app.
            assert_eq!(language.say("'Home' failed."), body);
        }
        let names: HashMap<String, Vec<usize>> =
            unpacked(include_bytes!(concat!(env!("OUT_DIR"), "/names.json.gz")));
        assert!(!names.is_empty());
    }

    #[test]
    fn english_stays_as_it_is() {
        assert_eq!(
            Language::English.say("A workflow failed"),
            "A workflow failed"
        );
    }
}
