//! "Person 1" in the answer of an AI, found again even when the AI wrote it a
//! little differently. Only what is unmistakable counts.

use crate::private_text::{joins, named, ordinary_after, Kind};
use regex::Regex;
use std::sync::OnceLock;

/// A longer number is no stand-in.
const MOST_DIGITS: usize = 5;

/// One stand-in, or a list of them, in bytes.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) struct Hit {
    pub kind: Kind,
    pub start: usize,
    pub end: usize,
    /// The number and where it stands. For a list the first one starts at the
    /// word before it.
    pub numbers: Vec<(u32, usize, usize)>,
    /// Looks like a stand-in but could be something else: "Person 1.5".
    pub unclear: bool,
    /// Written for a web address: "Person%201".
    pub encoded: bool,
    /// "Person 1 and 2": the second number, which may be another person, and
    /// where it ends.
    pub next: Option<(u32, usize)>,
}

struct Form {
    kind: Kind,
    many: bool,
    text: String,
}

struct Words {
    forms: Vec<Form>,
    find: Option<Regex>,
    more: Option<Regex>,
}

fn words() -> &'static Words {
    static WORDS: OnceLock<Words> = OnceLock::new();
    WORDS.get_or_init(|| {
        let mut forms: Vec<Form> = Vec::new();
        for one in named() {
            for (list, many) in [(&one.forms, false), (&one.many, true)] {
                forms.extend(list.split(", ").map(|text| Form {
                    kind: one.id,
                    many,
                    text: text.to_string(),
                }));
            }
        }
        // "mail addresses" before "mail address".
        forms.sort_by_key(|form| std::cmp::Reverse(form.text.len()));
        let space = "(?:%20|[ \\t\u{a0}\u{202f}_-])";
        let choice: Vec<String> = forms
            .iter()
            .map(|form| {
                let parts = form.text.split([' ', '-']).map(regex::escape);
                format!("({})", parts.collect::<Vec<_>>().join(&format!("{space}?")))
            })
            .collect();
        let join: Vec<String> = joins().iter().map(|word| regex::escape(word)).collect();
        Words {
            find: Regex::new(&format!(
                "(?i)(?:{})({space}{{0,2}})([0-9]+)",
                choice.join("|")
            ))
            .ok(),
            more: Regex::new(&format!(
                "(?i)^(?:[ \\t\u{a0}]*[,&][ \\t\u{a0}]*(?:(?:{0})[ \\t\u{a0}]+)?|[ \\t\u{a0}]+(?:{0})[ \\t\u{a0}]+)([0-9]+)",
                join.join("|")
            ))
            .ok(),
            forms,
        }
    })
}

fn number(digits: &str) -> Option<u32> {
    let fits = digits.len() <= MOST_DIGITS && !digits.starts_with('0');
    fits.then(|| digits.parse().ok()).flatten()
}

/// Whether a number goes on after `at`, so it is another one: 1.5, 1-3, 1a.
/// In a `table` a comma begins the next field.
fn goes_on(text: &str, at: usize, table: bool) -> bool {
    let mut rest = text[at..].chars();
    match rest.next() {
        Some(c) if c.is_alphanumeric() => {
            // "Person 1s Rechnung"
            !(c == 's' && !rest.next().is_some_and(char::is_alphanumeric))
        }
        Some(',') if table => false,
        Some('.' | ',' | ':' | '/' | '-' | '–' | '_') => {
            rest.next().is_some_and(|c| c.is_ascii_digit())
        }
        // The text was cut here, maybe in the middle of the number.
        Some('…') => true,
        Some('\n') => rest.next() == Some('…'),
        _ => false,
    }
}

/// "Person 1.5" as a whole, for one that is not clear.
pub(super) fn whole<'a>(text: &'a str, hit: &Hit) -> &'a str {
    let mut end = hit.end;
    while goes_on(text, end, false) {
        let Some(next) = text[end..].chars().next() else {
            break;
        };
        end += next.len_utf8();
        let more = text[end..].chars().take_while(|c| c.is_alphanumeric());
        end += more.map(char::len_utf8).sum::<usize>();
    }
    &text[hit.start..end]
}

/// "1 person 2 nights", "per person 2 euros"
fn is_ordinary(text: &str, start: usize) -> bool {
    let before = &text[..start];
    let trimmed = before.trim_end_matches([' ', '\t', '\u{a0}']);
    if trimmed.len() == before.len() {
        return false;
    }
    let word: String = trimmed
        .chars()
        .rev()
        .take_while(|c| c.is_alphanumeric())
        .collect::<Vec<_>>()
        .into_iter()
        .rev()
        .collect();
    !word.is_empty() && (word.chars().all(|c| c.is_ascii_digit()) || ordinary_after(&word))
}

/// Every stand-in of a text, also those that could be something else.
pub(super) fn find(text: &str) -> Vec<Hit> {
    find_in(text, false)
}

/// The same in a text or in a `table` with commas.
pub(super) fn find_in(text: &str, table: bool) -> Vec<Hit> {
    let words = words();
    let (Some(pattern), Some(more)) = (&words.find, &words.more) else {
        return Vec::new();
    };
    let mut hits = Vec::new();
    let mut at = 0;
    while let Some(found) = pattern.captures_at(text, at) {
        let Some(whole) = found.get(0) else {
            break;
        };
        at = whole.end();
        let form = words
            .forms
            .iter()
            .enumerate()
            .find(|(index, _)| found.get(index + 1).is_some());
        let last = words.forms.len();
        let (Some((_, form)), Some(space), Some(digits)) =
            (form, found.get(last + 1), found.get(last + 2))
        else {
            continue;
        };
        let start = whole.start();
        let mut before = text[..start].chars().rev();
        let within = match before.next() {
            // "_Person 1_" is one, "my_person_1" is a name in a program.
            Some('_') => before.next().is_some_and(char::is_alphanumeric),
            before => before.is_some_and(char::is_alphanumeric),
        };
        // "%20Person%201" is not within a word.
        if within && !text[..start].ends_with("%20") {
            continue;
        }
        let mut hit = Hit {
            kind: form.kind,
            start,
            end: digits.end(),
            numbers: Vec::new(),
            unclear: is_ordinary(text, start) || (form.many && space.is_empty()),
            encoded: whole.as_str().contains("%20"),
            next: None,
        };
        match number(digits.as_str()) {
            Some(number) => hit.numbers.push((number, start, digits.end())),
            None => hit.unclear = true,
        }
        // "Persons 1, 2 and 3". After "Person 1" another number is something else.
        while !table && !hit.unclear && !goes_on(text, hit.end, table) {
            let Some(next) = more
                .captures(&text[hit.end..])
                .and_then(|found| found.get(1))
            else {
                break;
            };
            let (from, to) = (hit.end + next.start(), hit.end + next.end());
            let Some(number) = number(next.as_str()).filter(|_| !goes_on(text, to, table)) else {
                hit.unclear |= form.many;
                break;
            };
            if !form.many {
                let between = &text[hit.end..from];
                hit.next = (between.contains(char::is_alphabetic)).then_some((number, to));
                break;
            }
            hit.numbers.push((number, from, to));
            hit.end = to;
        }
        hit.unclear |= goes_on(text, hit.end, table) || (form.many && hit.numbers.len() < 2);
        at = hit.end;
        hits.push(hit);
    }
    hits
}
