//! Private texts in a text (v1.2.0): mail addresses, bank accounts, numbers of
//! people, passwords, and names as far as rules can tell.
//!
//! This reads the text on this computer with fixed rules. No AI looks at it.
//! **Rules cannot find everything.** A name in the middle of a sentence, a
//! nickname, or an address in an unusual form looks like any other word. That
//! is why a person can list words of their own, and why nothing here may be
//! shown as a promise.
//!
//! The words and patterns are in `src/lib/private-words.json`, which the
//! browser twin (`src/lib/private-text.ts`) reads too. `src/test/private-text.json`
//! pins both.

use regex::Regex;
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashMap, HashSet};
use std::sync::{Arc, Mutex, OnceLock, PoisonError};
use std::time::{Duration, Instant};

/// What was found. The order says what wins when two rules find the same place.
/// Mirrored by `PrivateKind` in `src/lib/private-text.ts`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Kind {
    /// One of the words that the person listed.
    OwnWord,
    Secret,
    Iban,
    Card,
    NationalNumber,
    VatNumber,
    BirthDate,
    Mail,
    Phone,
    IpAddress,
    Address,
    Person,
}

pub const KINDS: [Kind; 12] = [
    Kind::OwnWord,
    Kind::Person,
    Kind::Mail,
    Kind::Phone,
    Kind::Address,
    Kind::Iban,
    Kind::Card,
    Kind::NationalNumber,
    Kind::VatNumber,
    Kind::BirthDate,
    Kind::Secret,
    Kind::IpAddress,
];

/// One place in a text, in bytes.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Found {
    pub kind: Kind,
    pub start: usize,
    pub end: usize,
}

/// The words of one kind, in the file and in the interface.
#[derive(Debug, Clone, Deserialize)]
pub(crate) struct Named {
    pub id: Kind,
    /// "Mail addresses"
    pub name: String,
    /// "Mail address", of which the first one is called "Mail address 1".
    pub one: String,
    /// How an AI may write that in its answer, for one and for several.
    pub forms: String,
    pub many: String,
}

#[derive(Debug, Deserialize)]
struct Rule {
    kind: Kind,
    find: String,
    #[serde(default)]
    check: String,
    /// Its value may end in the middle of a word.
    #[serde(default)]
    open: bool,
    /// The group is only for the check: the whole match is the value.
    #[serde(default)]
    whole: bool,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Listed {
    kinds: Vec<Named>,
    parts: BTreeMap<String, String>,
    lists: BTreeMap<String, String>,
    as_written: String,
    not_names: String,
    rules: Vec<Rule>,
    iban_lengths: String,
    bsn_words: String,
    joins: String,
    ordinary_after: String,
    no_secrets: String,
}

struct Words {
    kinds: Vec<Named>,
    rules: Vec<(Rule, Regex)>,
    /// Words after a greeting that are nobody's name, and those in names that
    /// say nothing alone.
    not_names: HashSet<String>,
    titles: HashSet<String>,
    name_fields: HashSet<String>,
    ibans: HashMap<String, usize>,
    bsn: Vec<String>,
    joins: Vec<String>,
    ordinary_after: HashSet<String>,
    no_secrets: HashSet<String>,
}

fn list(text: &str) -> impl Iterator<Item = &str> {
    text.split(", ").filter(|word| !word.is_empty())
}

/// A word of a list as a pattern: each of its words with a small or a large
/// first letter, or all of it in capitals. One that has a capital in the list
/// is only found so.
fn ways(word: &str, small: bool, space: &str) -> String {
    let escaped = |text: &str| {
        let plain = regex::escape(text).replace('\'', "['’]");
        plain.replace(' ', &format!("{space}+"))
    };
    if word.chars().any(char::is_uppercase) {
        return escaped(word);
    }
    let parts: Vec<String> = word
        .split(' ')
        .map(|part| {
            let Some(first) = part.chars().next().filter(|c| c.is_alphabetic()) else {
                return escaped(part);
            };
            let rest = escaped(&part[first.len_utf8()..]);
            let large: String = first.to_uppercase().collect();
            match small {
                true => format!("[{first}{large}]{rest}"),
                false => format!("{large}{rest}"),
            }
        })
        .collect();
    format!(
        "{}|{}",
        parts.join(&format!("{space}+")),
        escaped(&word.to_uppercase())
    )
}

/// The words of a list as one choice of a pattern, the longest first.
fn choice(words: &str, small: bool, as_written: bool, space: &str) -> String {
    let mut all: Vec<&str> = list(words).collect();
    all.sort_by_key(|word| (std::cmp::Reverse(word.chars().count()), *word));
    let one = |word: &&str| match as_written {
        true => regex::escape(word),
        false => ways(word, small, space),
    };
    all.iter().map(one).collect::<Vec<_>>().join("|")
}

impl Listed {
    fn pattern(&self, find: &str) -> String {
        let space = self.parts.get("s").map_or(" ", String::as_str);
        let mut text = find.to_string();
        // Parts hold other parts, and never themselves.
        for _ in 0..8 {
            let Some(start) = text.find("<<") else {
                break;
            };
            let mut next = text[..start].to_string();
            let mut rest = &text[start..];
            while let Some((before, after)) = rest.split_once("<<") {
                let Some((name, after)) = after.split_once(">>") else {
                    break;
                };
                next.push_str(before);
                let (name, small) = match name.strip_prefix('^') {
                    Some(name) => (name, false),
                    None => (name, true),
                };
                if let Some(part) = self.parts.get(name) {
                    next.push_str(part);
                } else if let Some(words) = self.lists.get(name) {
                    let as_written = list(&self.as_written).any(|one| one == name);
                    next.push_str(&choice(words, small, as_written, space));
                }
                rest = after;
            }
            next.push_str(rest);
            text = next;
        }
        text
    }
}

fn words() -> &'static Words {
    static WORDS: OnceLock<Words> = OnceLock::new();
    WORDS.get_or_init(|| {
        // Both are checked by tests.
        let listed: Option<Listed> =
            serde_json::from_str(include_str!("../../../src/lib/private-words.json")).ok();
        let Some(listed) = listed else {
            return Words {
                kinds: Vec::new(),
                rules: Vec::new(),
                not_names: HashSet::new(),
                titles: HashSet::new(),
                name_fields: HashSet::new(),
                ibans: HashMap::new(),
                bsn: Vec::new(),
                joins: Vec::new(),
                ordinary_after: HashSet::new(),
                no_secrets: HashSet::new(),
            };
        };
        let patterns: Vec<String> = (listed.rules.iter())
            .map(|rule| listed.pattern(&rule.find))
            .collect();
        let all = |text: &str| list(text).map(str::to_string).collect::<Vec<_>>();
        let mut not_names: HashSet<String> = all(&listed.not_names).into_iter().collect();
        let parts = |name: &str| -> HashSet<String> {
            let words = listed.lists.get(name).map(String::as_str);
            list(words.unwrap_or_default())
                .flat_map(|word| word.split(' ').map(plain))
                .collect()
        };
        let titles = parts("salutation");
        not_names.extend(titles.iter().cloned().chain(parts("particle")));
        Words {
            not_names,
            titles,
            name_fields: listed
                .lists
                .get("nameField")
                .map(|words| all(words).into_iter().collect())
                .unwrap_or_default(),
            ibans: (listed.iban_lengths.split(' '))
                .filter_map(|one| Some((one.get(..2)?.to_string(), one.get(2..)?.parse().ok()?)))
                .collect(),
            bsn: all(&listed.bsn_words),
            joins: all(&listed.joins),
            ordinary_after: all(&listed.ordinary_after).into_iter().collect(),
            no_secrets: all(&listed.no_secrets).into_iter().collect(),
            kinds: listed.kinds,
            rules: (listed.rules.into_iter().zip(patterns))
                .filter_map(|(rule, find)| {
                    let find = regex::RegexBuilder::new(&find)
                        .multi_line(true)
                        .size_limit(1 << 26)
                        .build();
                    Some((rule, find.ok()?))
                })
                .collect(),
        }
    })
}

pub(crate) fn named() -> &'static [Named] {
    &words().kinds
}

/// Words between two of a list: "Person 1 and 2".
pub(crate) fn joins() -> &'static [String] {
    &words().joins
}

/// Whether a stand-in after this word is an ordinary word: "per person 2 euros".
pub(crate) fn ordinary_after(word: &str) -> bool {
    words().ordinary_after.contains(&word.to_lowercase())
}

impl Kind {
    fn words(self) -> Option<&'static Named> {
        named().iter().find(|one| one.id == self)
    }

    /// "Mail addresses", for the settings.
    pub fn name(self) -> &'static str {
        self.words().map_or("", |one| &one.name)
    }

    /// "Mail address", for one stand-in.
    pub fn one(self) -> &'static str {
        self.words().map_or("Hidden", |one| &one.one)
    }
}

/// How long the same copies of the patterns are used.
const COPIES_LAST: Duration = Duration::from_secs(30);

/// Copies of the patterns to search with. A pattern keeps memory for every thread
/// that ever used it, some megabytes for a long one, and only gives it back
/// when it goes. A copy for each search would make short texts slow.
fn patterns() -> Arc<[Regex]> {
    static COPIES: Mutex<Option<(Instant, Arc<[Regex]>)>> = Mutex::new(None);
    let mut copies = COPIES.lock().unwrap_or_else(PoisonError::into_inner);
    if let Some((since, all)) = copies.as_ref() {
        if since.elapsed() < COPIES_LAST {
            return Arc::clone(all);
        }
    }
    let rules = words().rules.iter();
    let all: Arc<[Regex]> = rules.map(|(_, pattern)| pattern.clone()).collect();
    *copies = Some((Instant::now(), Arc::clone(&all)));
    all
}

/// Every private text that the rules find, in the order of the text. No two
/// of them overlap. `own_words` are found in any case, as whole words.
///
/// Rules cannot find everything, so an empty answer does not mean that a text
/// holds nothing private.
pub fn find(text: &str, own_words: &[String]) -> Vec<Found> {
    find_only(text, own_words, |_| true)
}

/// The same, only for some kinds.
pub fn find_only(text: &str, own_words: &[String], wanted: impl Fn(Kind) -> bool) -> Vec<Found> {
    let mut found = Vec::new();
    if text.trim().is_empty() {
        return found;
    }
    if wanted(Kind::OwnWord) {
        let mut own = Known::default();
        for word in own_words {
            own.add(word, Kind::OwnWord, false);
        }
        own.spots(text, &mut found);
    }
    let numbers = Numbers::of(text);
    numbers.find(text, &wanted, &mut found);
    for ((rule, _), pattern) in words().rules.iter().zip(patterns().iter()) {
        if wanted(rule.kind) {
            by_rule(text, rule, pattern, &mut found);
        }
    }
    if wanted(Kind::Person) {
        columns(text, &mut found);
        // The same person further on, also with only a part of the name.
        let mut people = Known::default();
        for one in found.iter().filter(|one| one.kind == Kind::Person) {
            people.add_person(&text[one.start..one.end]);
        }
        people.spots(text, &mut found);
    }
    merged(found)
}

/// Overlapping places become one, of the kind that says most.
pub(crate) fn merged(mut found: Vec<Found>) -> Vec<Found> {
    found.sort_by_key(|one| (one.start, std::cmp::Reverse(one.end), one.kind));
    let mut all: Vec<(Found, usize)> = Vec::new();
    for one in found {
        let length = one.end - one.start;
        match all.last_mut() {
            Some((last, longest)) if one.start < last.end => {
                let more = length > *longest || (length == *longest && one.kind < last.kind);
                if (more && last.kind != Kind::Secret) || one.kind == Kind::Secret {
                    last.kind = one.kind;
                    *longest = length;
                }
                last.end = last.end.max(one.end);
            }
            _ => all.push((one, length)),
        }
    }
    all.into_iter().map(|(one, _)| one).collect()
}

fn is_word(letter: char) -> bool {
    letter.is_alphanumeric()
}

fn before(text: &str, at: usize) -> Option<char> {
    text[..at].chars().next_back()
}

fn after(text: &str, at: usize) -> Option<char> {
    text[at..].chars().next()
}

/// Whether no word goes on over this place.
fn begins(text: &str, at: usize) -> bool {
    !(before(text, at).is_some_and(is_word) && after(text, at).is_some_and(is_word))
}

/// The end without the beginning of a word that goes on.
fn whole_words(text: &str, start: usize, end: usize) -> usize {
    if begins(text, end) {
        return end;
    }
    let value = &text[start..end];
    let last = value.rfind(char::is_whitespace).unwrap_or(0);
    start + value[..last].trim_end_matches(|c: char| !is_word(c)).len()
}

fn by_rule(text: &str, rule: &Rule, pattern: &Regex, found: &mut Vec<Found>) {
    let mut at = 0;
    while at <= text.len() {
        let Some(hit) = pattern.captures_at(text, at) else {
            return;
        };
        let Some(whole) = hit.get(0) else {
            return;
        };
        if !begins(text, whole.start()) {
            // Every other start in the same word is one in its middle too.
            at = whole.start()
                + (text[whole.start()..].chars())
                    .take_while(|letter| is_word(*letter))
                    .map(char::len_utf8)
                    .sum::<usize>();
            continue;
        }
        let group = hit.get(1).unwrap_or(whole);
        let value = if rule.whole { whole } else { group };
        let place = (value.start(), value.end());
        let checked = check(text, &rule.check, place, group.as_str(), found);
        let good = checked
            .map(|(start, end)| match rule.kind {
                // "London NW" of "London NW1 6XE"
                Kind::Address if !rule.open => (start, whole_words(text, start, end)),
                _ => (start, end),
            })
            .filter(|(start, end)| {
                start < end && (rule.open || (begins(text, *start) && begins(text, *end)))
            });
        if let Some((start, end)) = good {
            found.push(Found {
                kind: rule.kind,
                start,
                end,
            });
            at = end.max(whole.start() + 1);
        } else if group.start() > whole.start() {
            // "Frau Dr. Beispiel": what follows can begin in the value.
            at = group.start();
        } else {
            at = whole.end();
        }
        if at <= whole.start() {
            at = whole.start() + 1;
        }
        while at < text.len() && !text.is_char_boundary(at) {
            at += 1;
        }
        if whole.is_empty() && at >= text.len() {
            return;
        }
    }
}

fn digits(text: &str) -> Vec<u32> {
    text.chars().filter_map(|c| c.to_digit(10)).collect()
}

fn number(digits: &[u32]) -> u64 {
    digits
        .iter()
        .fold(0, |sum, digit| sum * 10 + u64::from(*digit))
}

/// Whether a number starts like a date: 24-12-2026 14:30.
fn looks_like_a_date(text: &str) -> bool {
    let parts: Vec<&str> = text
        .split(|c: char| !c.is_ascii_digit())
        .filter(|part| !part.is_empty())
        .collect();
    let [day, month, year, ..] = parts.as_slice() else {
        return false;
    };
    let is = |part: &str, most: u32| part.len() <= 2 && part.parse().is_ok_and(|n: u32| n <= most);
    is(day, 31)
        && is(month, 12)
        && year.len() == 4
        && (year.starts_with("19") || year.starts_with("20"))
}

fn a_year(text: &str) -> bool {
    text.len() == 4 && (text.starts_with("19") || text.starts_with("20"))
}

/// The place of the value, when it really is one.
fn check(
    text: &str,
    check: &str,
    (start, end): (usize, usize),
    group: &str,
    found: &[Found],
) -> Option<(usize, usize)> {
    let value = &text[start..end];
    let all = Some((start, end));
    let count = |least: usize, most: usize| (least..=most).contains(&digits(value).len());
    let goes_on = || {
        let mut next = text[end..].chars();
        matches!(next.next(), Some(':' | '.' | ','))
            && next.next().is_some_and(|c| c.is_ascii_digit())
    };
    match check {
        "" => all,
        "secret" | "code" => {
            let plain = value.to_lowercase();
            let mut letters = value.chars();
            let first = letters.next()?;
            let good = !letters.all(|letter| letter == first)
                && !value.starts_with(['{', '<', '$'])
                && !words().no_secrets.contains(&plain)
                && (check == "secret" || value.chars().any(|c| c.is_ascii_digit()));
            let shorter = value.trim_end_matches(['.', ')', '*', '_', '`']);
            good.then_some((start, start + shorter.len()))
        }
        "opaque" => {
            let is_commit = |part: &str| {
                matches!(part.len(), 40 | 64)
                    && part.chars().all(|c| matches!(c, '0'..='9' | 'a'..='f'))
            };
            let good = value.split(['-', '_']).any(|part| {
                part.len() >= 24
                    && !is_commit(part)
                    && part.chars().any(|c| c.is_ascii_digit())
                    && part.chars().any(|c| c.is_ascii_alphabetic())
            });
            good.then_some((start, end))
        }
        "mail" => {
            let last = value.rsplit('.').next().unwrap_or_default().to_lowercase();
            let is_file = ["png", "jpg", "jpeg", "gif", "svg", "webp"].contains(&last.as_str());
            let good = last.chars().count() >= 2
                && last.chars().all(char::is_alphabetic)
                && !is_file
                && !value.starts_with("git@");
            good.then_some((start, end))
        }
        "phone" => (count(8, 15) && !goes_on()).then_some((start, end)),
        "homePhone" => {
            // The middle of a longer number begins with 0 as well.
            let mut earlier = text[..start].chars().rev();
            let within = matches!(earlier.next(), Some('.' | '-' | '/'))
                && earlier.next().is_some_and(|c| c.is_ascii_digit());
            (count(9, 12) && !within && !goes_on() && !looks_like_a_date(value))
                .then_some((start, end))
        }
        // Spain writes its numbers without a 0 in front.
        "phone9" => (count(9, 9) && !goes_on()).then_some((start, end)),
        "phoneNamed" => (count(6, 15) && !looks_like_a_date(value)).then_some((start, end)),
        "nir" => {
            let plain: String = value.chars().filter(char::is_ascii_alphanumeric).collect();
            // The two halves of Corsica have a letter.
            let plain = plain.replace("2A", "19").replace("2B", "18");
            let digits = digits(&plain);
            let month = number(digits.get(3..5)?);
            let good = digits.len() == 15
                && (matches!(month, 1..=12 | 20..=42 | 50..=99))
                && 97 - number(&digits[..13]) % 97 == number(&digits[13..]);
            good.then_some((start, end))
        }
        // The number of an identity card in Spain, or of a foreigner there.
        "dni" => {
            let first = match value.chars().next()? {
                'Y' => "1",
                'Z' => "2",
                _ => "",
            };
            let number = number(&digits(&format!("{first}{value}")));
            let letter = b"TRWAGMYFPDXBNJZSQVHLCKE".get((number % 23) as usize)?;
            value.ends_with(char::from(*letter)).then_some((start, end))
        }
        // The number of a company in Spain. Its last place is a digit or the
        // letter for that digit.
        "cif" => {
            let mut plain = value.chars().filter(char::is_ascii_alphanumeric).skip(1);
            let body: Vec<u32> = plain
                .by_ref()
                .take(7)
                .filter_map(|c| c.to_digit(10))
                .collect();
            let sum: u32 = (body.iter().enumerate())
                .map(|(place, digit)| match place % 2 {
                    0 => digit * 2 / 10 + digit * 2 % 10,
                    _ => *digit,
                })
                .sum();
            let last = (10 - sum % 10) % 10;
            let letter = b"JABCDEFGHI".get(last as usize).copied().map(char::from);
            let given = plain.next()?;
            (body.len() == 7 && (given.to_digit(10) == Some(last) || Some(given) == letter))
                .then_some((start, end))
        }
        "belgianCompany" => {
            let digits = digits(value);
            let named = value.starts_with("BE");
            let good = matches!(digits.len(), 9 | 10)
                && (named || (digits.len() == 10 && value.matches('.').count() == 2))
                && {
                    let last = digits.len() - 2;
                    97 - number(&digits[..last]) % 97 == number(&digits[last..])
                };
            good.then_some((start, end))
        }
        // Spring 2026 is not a street.
        "street" => (!a_year(group.trim())).then_some((start, end)),
        "townLine" => {
            let line = text[..start].trim_end_matches([' ', '\t', '\u{a0}']);
            let line = line.strip_suffix('\n')?;
            let line = line.trim_end_matches(['\r', ' ', ',', '\t']);
            (found.iter())
                .any(|one| one.kind == Kind::Address && one.end == line.len())
                .then_some((start, end))
        }
        "line" => {
            let value = value.trim_end_matches([' ', '\t', '\r', '*', '_', '\'', ',', '\u{a0}']);
            let good = !value.contains('@')
                && !value.contains("//")
                && !value.starts_with(['{', '[', '$'])
                && value.chars().any(char::is_alphabetic);
            good.then_some((start, start + value.len()))
        }
        "ipv4" => {
            let parts: Vec<u32> = value.split('.').filter_map(|p| p.parse().ok()).collect();
            let good = parts.len() == 4
                && parts.iter().all(|part| *part <= 255)
                && !matches!(parts[0], 0 | 127)
                && !goes_on();
            good.then_some((start, end))
        }
        "ipv6" => {
            let groups = value.split(':').filter(|part| !part.is_empty()).count();
            let gaps = value.matches("::").count();
            let good = value.chars().any(|c| c.is_ascii_digit())
                && !value.contains(":::")
                && match gaps {
                    0 => groups == 8 && !value.starts_with(':') && !value.ends_with(':'),
                    1 => (2..=7).contains(&groups),
                    _ => false,
                };
            good.then_some((start, end))
        }
        "person" | "greeted" => {
            a_name(text, start, end, check == "greeted").filter(|(from, to)| {
                !in_a_name_field(text, start) || is_written_big(&text[*from..*to])
            })
        }
        _ => None,
    }
}

/// `"name": "…"` in JSON, which is just as often the name of a thing.
fn in_a_name_field(text: &str, start: usize) -> bool {
    let key = text[..start].strip_suffix('"').map(str::trim_end);
    key.and_then(|key| key.strip_suffix(':'))
        .is_some_and(|key| key.trim_end().ends_with("\"name\""))
}

/// "Jan Peeters" and "Eva van den Berg", but not "House rules".
fn is_written_big(name: &str) -> bool {
    let words: Vec<&str> = name.split_whitespace().collect();
    let big = |word: &str| word.chars().any(char::is_uppercase);
    words.last().is_some_and(|word| big(word))
        && words
            .iter()
            .all(|word| big(word) || word.chars().count() <= 3)
}

/// `Peeters-Jansen` in small letters, without what stands around it.
fn plain(word: &str) -> String {
    word.trim_matches(|c: char| !c.is_alphanumeric())
        .to_lowercase()
}

/// The words of a text with their places.
fn split(text: &str) -> impl Iterator<Item = (usize, &str)> {
    let start = text.as_ptr() as usize;
    text.split(|c: char| c.is_whitespace())
        .filter(|word| !word.is_empty())
        .map(move |word| (word.as_ptr() as usize - start, word))
}

/// What of this place is a name: without "Mr" before it and "Team" after it.
fn a_name(text: &str, start: usize, end: usize, greeted: bool) -> Option<(usize, usize)> {
    let value = &text[start..end];
    let mut parts: Vec<(usize, &str)> = split(value).collect();
    // "Name: Jan Peeters Phone: 0475 12 34 56", but not "Dear Mr Peeters:"
    if !greeted && text[end..].trim_start().starts_with([':', '=']) {
        parts.pop();
    }
    // "Guest: Anna Peeters. She arrives late."
    let ends = parts.iter().position(|(_, word)| {
        word.ends_with('.')
            && word.chars().filter(|c| c.is_alphabetic()).count() >= 3
            && !words().titles.contains(&plain(word))
    });
    if let Some(last) = ends {
        parts.truncate(last + 1);
    }
    let known = &words().not_names;
    let says_nothing = |word: &str| {
        let plain = plain(word);
        plain.is_empty() || known.contains(&plain)
    };
    let small = |word: &str| !word.chars().any(char::is_uppercase);
    let first = (parts.iter()).position(|(_, word)| {
        // "van der Berg" keeps its small words.
        !says_nothing(word) || (small(word) && !parts.iter().all(|(_, word)| says_nothing(word)))
    })?;
    let last = parts.iter().rposition(|(_, word)| !says_nothing(word))?;
    if first > last || last - first >= 5 {
        return None;
    }
    let named = &parts[first..=last];
    if !named
        .iter()
        .any(|(_, word)| word.chars().filter(|c| c.is_alphabetic()).count() >= 2)
    {
        return None;
    }
    let from = named.first()?.0;
    let (at, word) = named.last()?;
    let name =
        value[from..at + word.len()].trim_matches(|c: char| !c.is_alphanumeric() && c != '.');
    let from = from + value[from..].find(name)?;
    // The dot of an initial stays, the one of a sentence does not.
    let ends_short = name
        .rsplit([' ', '.'])
        .nth(1)
        .is_some_and(|part| part.chars().count() == 1);
    let name = if ends_short {
        name
    } else {
        name.trim_end_matches('.')
    };
    Some((start + from, start + from + name.len()))
}

/// The cells below a heading such as "Guest" in a list of a spreadsheet.
fn columns(text: &str, found: &mut Vec<Found>) {
    let mut lines = text.split_inclusive('\n').scan(0, |at, line| {
        let start = *at;
        *at += line.len();
        Some((start, line.trim_end_matches(['\n', '\r'])))
    });
    // The heading can stand below some words of the workflow.
    while let Some((_, heading)) = lines.next() {
        for sign in [';', '\t', '|', ','] {
            let count = heading.matches(sign).count();
            if count == 0 {
                continue;
            }
            let fields: Vec<usize> = (heading.split(sign).enumerate())
                .filter(|(_, cell)| {
                    let cell = cell.trim().trim_matches(['"', '*', '\'']).to_lowercase();
                    words().name_fields.contains(cell.trim())
                })
                .map(|(index, _)| index)
                .collect();
            if fields.is_empty() {
                continue;
            }
            for (at, line) in lines.by_ref() {
                // Only the same number of cells is a row of this list.
                if line.matches(sign).count() != count {
                    if line.trim().is_empty() {
                        break;
                    }
                    continue;
                }
                let mut start = at;
                for (index, cell) in line.split(sign).enumerate() {
                    let trimmed = cell.trim_matches(|c: char| !c.is_alphabetic() && c != '.');
                    let holds_name = fields.contains(&index)
                        && trimmed.chars().filter(|c| c.is_alphabetic()).count() >= 2
                        && !trimmed.chars().any(|c| c.is_ascii_digit());
                    if holds_name {
                        let from = start + cell.find(trimmed).unwrap_or(0);
                        if let Some((start, end)) = a_name(text, from, from + trimmed.len(), false)
                        {
                            found.push(Found {
                                kind: Kind::Person,
                                start,
                                end,
                            });
                        }
                    }
                    start += cell.len() + sign.len_utf8();
                }
            }
            break;
        }
    }
}

/// Groups of digits, for numbers that people write with spaces or dots.
struct Numbers {
    groups: Vec<(usize, usize)>,
}

impl Numbers {
    fn of(text: &str) -> Self {
        let mut groups = Vec::new();
        let mut start = None;
        for (at, letter) in text.char_indices() {
            match (letter.is_ascii_digit(), start) {
                (true, None) => start = Some(at),
                (false, Some(from)) => {
                    groups.push((from, at));
                    start = None;
                }
                _ => {}
            }
        }
        if let Some(from) = start {
            groups.push((from, text.len()));
        }
        Self { groups }
    }

    fn find(&self, text: &str, wanted: &impl Fn(Kind) -> bool, found: &mut Vec<Found>) {
        let lower = text.to_lowercase();
        let says_bsn = words().bsn.iter().any(|word| lower.contains(word.as_str()));
        let mut done = 0;
        for (index, (start, _)) in self.groups.iter().enumerate() {
            if wanted(Kind::Iban) {
                if let Some((start, end)) = iban(text, *start) {
                    found.push(Found {
                        kind: Kind::Iban,
                        start,
                        end,
                    });
                }
            }
            let attached = before(text, *start).is_some_and(|c| is_word(c) || c == '+');
            if *start < done || attached {
                continue;
            }
            let mut length = 0;
            let mut longest: Option<(Kind, usize)> = None;
            for next in index..self.groups.len().min(index + 10) {
                let (from, to) = self.groups[next];
                if next > index {
                    let between = &text[self.groups[next - 1].1..from];
                    if between.chars().count() != 1
                        || !between.contains([' ', '.', '-', '/', '\u{a0}', '\u{202f}'])
                    {
                        break;
                    }
                }
                length += to - from;
                if length > 19 {
                    break;
                }
                if after(text, to).is_some_and(is_word) {
                    continue;
                }
                let value = digits(&text[*start..to]);
                let spaced = !text[*start..to].contains(['.', '/']);
                let kind = if wanted(Kind::Card) && spaced && is_card(&value) {
                    Kind::Card
                } else if wanted(Kind::NationalNumber)
                    && (is_belgian(&value)
                        || (is_german(&value) && spaced)
                        || (says_bsn && is_dutch(&value)))
                {
                    Kind::NationalNumber
                } else {
                    continue;
                };
                longest = Some((kind, to));
            }
            if let Some((kind, end)) = longest {
                found.push(Found {
                    kind,
                    start: *start,
                    end,
                });
                done = end;
            }
        }
    }
}

/// A bank account whose country and check digits stand around this place.
fn iban(text: &str, first_digit: usize) -> Option<(usize, usize)> {
    let start = first_digit.checked_sub(2)?;
    let country = text.get(start..first_digit)?.to_ascii_uppercase();
    let length = *words().ibans.get(&country)?;
    if before(text, start).is_some_and(is_word) {
        return None;
    }
    let mut plain = String::new();
    let mut end = start;
    let mut gap = false;
    for (at, letter) in text[start..].char_indices() {
        if letter.is_ascii_alphanumeric() {
            plain.push(letter.to_ascii_uppercase());
            end = start + at + 1;
            gap = false;
        } else if gap || !matches!(letter, ' ' | '-' | '\u{a0}' | '\u{202f}') || plain.len() < 4 {
            break;
        } else {
            gap = true;
        }
        if plain.len() == length {
            break;
        }
    }
    let rest = &text[end..];
    if plain.len() < length {
        // The end of an excerpt cut it off. What is left still says a lot.
        let cut = rest.is_empty() || rest.starts_with(['…']) || rest.starts_with("...");
        let mostly = plain.chars().filter(char::is_ascii_digit).count() + 4 >= plain.len();
        return (cut && plain.len() >= 10 && mostly).then_some((start, end));
    }
    if rest.chars().next().is_some_and(is_word) {
        return None;
    }
    let mut rest = 0;
    for letter in plain[4..].chars().chain(plain[..4].chars()) {
        let value = letter.to_digit(36)?;
        rest = (rest * if value > 9 { 100 } else { 10 } + value) % 97;
    }
    (rest == 1).then_some((start, end))
}

fn is_card(digits: &[u32]) -> bool {
    let start = number(digits.get(..2).unwrap_or_default());
    let known = match digits.len() {
        14 => matches!(start, 30 | 36 | 38 | 39),
        15 => matches!(start, 34 | 37),
        16 => matches!(start, 22..=27 | 35 | 40..=65),
        19 => matches!(start, 40..=49 | 60..=65),
        _ => false,
    };
    // Every second digit from the right counts double.
    let sum: u32 = digits
        .iter()
        .rev()
        .enumerate()
        .map(|(at, digit)| match (at % 2, digit * 2) {
            (0, _) => *digit,
            (_, twice) if twice > 9 => twice - 9,
            (_, twice) => twice,
        })
        .sum();
    known && sum.is_multiple_of(10)
}

/// Rijksregisternummer, also of somebody born after 1999 or without a full
/// birth date.
fn is_belgian(digits: &[u32]) -> bool {
    if digits.len() != 11 {
        return false;
    }
    let (month, day) = (number(&digits[2..4]) % 20, number(&digits[4..6]));
    let (base, last) = (number(&digits[..9]), number(&digits[9..]));
    month <= 12
        && day <= 31
        && base > 0
        && [base, 2_000_000_000 + base]
            .iter()
            .any(|base| 97 - base % 97 == last)
}

/// Burgerservicenummer. One in eleven numbers of nine digits passes, so the
/// text has to name it.
fn is_dutch(digits: &[u32]) -> bool {
    if digits.len() != 9 || number(digits) == 0 {
        return false;
    }
    let sum: i64 = digits
        .iter()
        .zip([9, 8, 7, 6, 5, 4, 3, 2, -1])
        .map(|(digit, weight)| i64::from(*digit) * weight)
        .sum();
    sum % 11 == 0
}

/// Steuerliche Identifikationsnummer: one digit of the first ten stands there
/// two or three times, and the last one is a check.
fn is_german(digits: &[u32]) -> bool {
    if digits.len() != 11 || digits[0] == 0 {
        return false;
    }
    let mut times = [0; 10];
    for digit in &digits[..10] {
        times[*digit as usize] += 1;
    }
    let mut more: Vec<i32> = times.into_iter().filter(|count| *count > 1).collect();
    if more.pop().is_none_or(|count| count > 3) || !more.is_empty() {
        return false;
    }
    let mut product = 10;
    for digit in &digits[..10] {
        let sum = match (digit + product) % 10 {
            0 => 10,
            sum => sum,
        };
        product = sum * 2 % 11;
    }
    digits[10] == (11 - product) % 10
}

/// Texts that are known already, found again wherever they stand.
#[derive(Debug, Default, Clone)]
pub(crate) struct Known {
    /// By the first word in small letters.
    first: HashMap<String, Vec<KnownText>>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct KnownText {
    kind: Kind,
    /// In small letters.
    words: Vec<String>,
    /// As it is written, when only that counts: "Will" is not "will".
    exact: Option<String>,
}

/// The runs of letters and digits of a text.
fn tokens(text: &str) -> Vec<(usize, usize)> {
    let mut found = Vec::new();
    let mut start = None;
    for (at, letter) in text.char_indices() {
        match (is_word(letter), start) {
            (true, None) => start = Some(at),
            (false, Some(from)) => {
                found.push((from, at));
                start = None;
            }
            _ => {}
        }
    }
    if let Some(from) = start {
        found.push((from, text.len()));
    }
    found
}

impl Known {
    pub fn add(&mut self, text: &str, kind: Kind, exact: bool) {
        let text = text.trim();
        let words: Vec<String> = tokens(text)
            .into_iter()
            .map(|(from, to)| text[from..to].to_lowercase())
            .collect();
        // One letter would hide half of a text.
        let letters: usize = words.iter().map(|word| word.chars().count()).sum();
        let Some(first) = words.first().filter(|_| letters >= 2).cloned() else {
            return;
        };
        let known = KnownText {
            kind,
            words,
            exact: exact.then(|| text.to_string()),
        };
        let list = self.first.entry(first).or_default();
        if !list.contains(&known) {
            list.push(known);
            // The longest first.
            list.sort_by_key(|one| std::cmp::Reverse(one.words.len()));
        }
    }

    /// A whole name, and each part of it that is a name by itself.
    pub fn add_person(&mut self, name: &str) {
        self.add(name, Kind::Person, false);
        let parts: Vec<&str> = split(name).map(|(_, word)| word).collect();
        if parts.len() < 2 {
            return;
        }
        for part in parts {
            let part = part.trim_matches(|c: char| !c.is_alphanumeric());
            let says = part.chars().count() >= 3
                && part.chars().next().is_some_and(char::is_uppercase)
                && !words().not_names.contains(&part.to_lowercase());
            if says {
                self.add(part, Kind::Person, true);
            }
        }
    }

    pub fn is_empty(&self) -> bool {
        self.first.is_empty()
    }

    pub fn spots(&self, text: &str, found: &mut Vec<Found>) {
        if self.is_empty() {
            return;
        }
        let places = tokens(text);
        let mut index = 0;
        while index < places.len() {
            let hit = self.at(text, &places, index);
            if let Some((kind, count, end)) = hit {
                found.push(Found {
                    kind,
                    start: places[index].0,
                    end,
                });
                index += count;
            } else {
                index += 1;
            }
        }
    }

    fn at(
        &self,
        text: &str,
        places: &[(usize, usize)],
        index: usize,
    ) -> Option<(Kind, usize, usize)> {
        let (from, to) = places[index];
        let word = text[from..to].to_lowercase();
        // "Peters Rechnung" is about Peter.
        let owner = word
            .strip_suffix('s')
            .filter(|short| short.chars().count() >= 3);
        for word in std::iter::once(word.as_str()).chain(owner) {
            for known in self.first.get(word).into_iter().flatten() {
                let count = known.words.len();
                let Some(run) = places.get(index..index + count) else {
                    continue;
                };
                let last = count - 1;
                let same = run.iter().enumerate().all(|(at, (from, to))| {
                    let own = text[*from..*to].to_lowercase();
                    let near = at == 0 || {
                        let between = &text[run[at - 1].1..*from];
                        between.chars().count() <= 3
                            // The own words can have a comma themselves.
                            && (known.kind == Kind::OwnWord || !between.contains(['\n', ',', ';']))
                    };
                    let ends = at == last && own.strip_suffix('s') == Some(&known.words[at]);
                    near && (own == known.words[at] || ends)
                });
                if !same {
                    continue;
                }
                let (from, to) = run[last];
                let whole = text[from..to].to_lowercase() == known.words[last];
                let end = if whole { to } else { to - 1 };
                let start = run[0].0;
                let written = known.exact.as_ref();
                if written.is_none_or(|exact| {
                    let here = &text[start..end];
                    here == exact || *here == exact.to_uppercase()
                }) {
                    return Some((known.kind, count, end));
                }
            }
        }
        None
    }
}

#[cfg(test)]
#[path = "private_text_tests.rs"]
mod tests;
