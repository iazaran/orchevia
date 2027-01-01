//! The words that the check of facts knows, in English, French, Dutch, German
//! and Spanish. They are in one file that the browser twin reads too.

use std::collections::{BTreeMap, HashMap, HashSet};
use std::sync::OnceLock;

use serde::Deserialize;

type Groups = BTreeMap<String, BTreeMap<String, String>>;

#[derive(Debug, Default, Deserialize)]
struct Listed {
    #[serde(default)]
    topics: Groups,
    #[serde(default)]
    backs: Groups,
    #[serde(default)]
    things: Groups,
    #[serde(default)]
    signs: Groups,
    #[serde(default)]
    units: Groups,
    #[serde(default)]
    currencies: Groups,
    #[serde(default)]
    months: Vec<String>,
    #[serde(default)]
    weekdays: Vec<String>,
    #[serde(default)]
    days: Vec<String>,
    #[serde(default)]
    numbers: Vec<String>,
    #[serde(default)]
    languages: BTreeMap<String, String>,
    #[serde(default)]
    ignored: String,
    #[serde(default)]
    kinds: String,
    #[serde(default)]
    small: String,
    #[serde(default)]
    folds: BTreeMap<String, String>,
    #[serde(default)]
    joins: String,
    #[serde(default)]
    steps: String,
}

/// One phrase of the list.
#[derive(Debug)]
struct Phrase {
    words: Vec<String>,
    /// The last word stands for every word that begins so.
    open: bool,
    /// Counts only in a text of this language.
    only: Option<String>,
    name: String,
}

/// Phrases of one kind, found by their first word.
#[derive(Debug, Default)]
pub(super) struct Phrases {
    exact: HashMap<String, Vec<Phrase>>,
    /// Phrases whose first word is open, by its first three letters.
    begins: HashMap<String, Vec<Phrase>>,
}

/// Where a phrase stands: the first and the last word of it, and its name.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) struct Hit {
    pub from: usize,
    pub to: usize,
    pub name: &'static str,
}

fn first_letters(word: &str) -> String {
    word.chars().take(3).collect()
}

impl Phrases {
    fn new(groups: Groups) -> Phrases {
        let mut phrases = Phrases::default();
        for (name, languages) in groups {
            for (language, list) in languages {
                for text in list.split(", ").filter(|text| !text.is_empty()) {
                    let only = text.ends_with('!').then(|| language.clone());
                    let text = text.trim_end_matches('!');
                    let open = text.ends_with('*');
                    let words: Vec<String> = text
                        .trim_end_matches('*')
                        .split(' ')
                        .map(str::to_string)
                        .collect();
                    let Some(first) = words.first().cloned() else {
                        continue;
                    };
                    let single = words.len() == 1;
                    let phrase = Phrase {
                        words,
                        open,
                        only,
                        name: name.clone(),
                    };
                    if open && single {
                        phrases
                            .begins
                            .entry(first_letters(&first))
                            .or_default()
                            .push(phrase);
                    } else {
                        phrases.exact.entry(first).or_default().push(phrase);
                    }
                }
            }
        }
        phrases
    }

    /// The longest phrases that begin at `at`. Several names can have one.
    pub fn at(
        &'static self,
        words: &[Option<&str>],
        at: usize,
        language: Option<&str>,
        found: &mut Vec<Hit>,
    ) -> usize {
        let Some(Some(first)) = words.get(at) else {
            return 0;
        };
        let known = self.exact.get(*first).into_iter().flatten();
        let begun = self.begins.get(&first_letters(first)).into_iter().flatten();
        let mut longest = 0;
        let begin = found.len();
        for phrase in known.chain(begun) {
            let length = phrase.words.len();
            if length < longest || at + length > words.len() {
                continue;
            }
            if let (Some(only), Some(language)) = (&phrase.only, language) {
                if only != language {
                    continue;
                }
            }
            let fits = phrase.words.iter().enumerate().all(|(index, word)| {
                let Some(given) = words[at + index] else {
                    return false;
                };
                if phrase.open && index + 1 == length {
                    given.starts_with(word.as_str())
                } else {
                    given == word
                }
            });
            if !fits {
                continue;
            }
            if length > longest {
                found.truncate(begin);
                longest = length;
            }
            let hit = Hit {
                from: at,
                to: at + length - 1,
                name: &phrase.name,
            };
            if !found[begin..].contains(&hit) {
                found.push(hit);
            }
        }
        longest
    }
}

#[derive(Debug, Default)]
pub(super) struct Words {
    pub topics: Phrases,
    /// How an amount goes back to somebody.
    pub backs: Phrases,
    pub things: Phrases,
    pub signs: Phrases,
    pub units: Phrases,
    pub currencies: Phrases,
    months: HashMap<String, usize>,
    weekdays: HashMap<String, usize>,
    /// Words such as "tomorrow".
    pub days: Phrases,
    numbers: HashMap<String, usize>,
    languages: Vec<(String, HashSet<String>)>,
    ignored: HashSet<String>,
    kinds: HashSet<String>,
    small: HashSet<String>,
    folds: HashMap<char, String>,
    joins: HashSet<String>,
    steps: HashSet<String>,
}

fn numbered(lists: &[String], first: usize) -> HashMap<String, usize> {
    let mut numbers = HashMap::new();
    for (index, list) in lists.iter().enumerate() {
        for word in list.split(", ") {
            numbers.insert(word.to_string(), index + first);
        }
    }
    numbers
}

impl Words {
    pub fn get() -> &'static Words {
        static WORDS: OnceLock<Words> = OnceLock::new();
        WORDS.get_or_init(|| {
            // Checked by a test. Without words nothing is found, and a text
            // in which nothing was found is never called checked.
            let listed: Listed =
                serde_json::from_str(include_str!("../../../../src/lib/claims-words.json"))
                    .unwrap_or_default();
            let mut folds = HashMap::new();
            for (plain, letters) in &listed.folds {
                for letter in letters.chars() {
                    folds.insert(letter, plain.clone());
                }
            }
            let days: Groups = listed
                .days
                .iter()
                .enumerate()
                .map(|(index, list)| {
                    let name = ["today", "tomorrow", "the day after tomorrow"]
                        .get(index)
                        .unwrap_or(&"another day");
                    (
                        name.to_string(),
                        BTreeMap::from([("en".to_string(), list.clone())]),
                    )
                })
                .collect();
            Words {
                topics: Phrases::new(listed.topics),
                backs: Phrases::new(listed.backs),
                things: Phrases::new(listed.things),
                signs: Phrases::new(listed.signs),
                units: Phrases::new(listed.units),
                currencies: Phrases::new(listed.currencies),
                months: numbered(&listed.months, 1),
                weekdays: numbered(&listed.weekdays, 0),
                days: Phrases::new(days),
                numbers: numbered(&listed.numbers, 1),
                languages: listed
                    .languages
                    .into_iter()
                    .map(|(name, list)| (name, list.split(", ").map(str::to_string).collect()))
                    .collect(),
                ignored: listed.ignored.split(", ").map(str::to_string).collect(),
                kinds: listed.kinds.split(", ").map(str::to_string).collect(),
                small: listed.small.split(", ").map(str::to_string).collect(),
                folds,
                joins: listed.joins.split(", ").map(str::to_string).collect(),
                steps: listed.steps.split(", ").map(str::to_string).collect(),
            }
        })
    }

    /// 1 to 12.
    pub fn month(&self, word: &str) -> Option<u32> {
        self.months.get(word).map(|month| *month as u32)
    }

    /// 0 is Monday.
    pub fn weekday(&self, word: &str) -> Option<usize> {
        self.weekdays.get(word).copied()
    }

    pub fn number(&self, word: &str) -> Option<usize> {
        self.numbers.get(word).copied()
    }

    pub fn ignores(&self, word: &str) -> bool {
        self.ignored.contains(word)
    }

    /// Whether a word can tell the price of one thing from that of another:
    /// "double", "men" and "XL", but not "the" or "please".
    pub fn tells_apart(&self, word: &str) -> bool {
        word.chars().count() > 1
            && !self.small.contains(word)
            && (!self.ignores(word) || self.kinds.contains(word))
    }

    /// A line that ends with this word goes on in the next one.
    pub fn joins(&self, word: &str) -> bool {
        self.joins.contains(word)
    }

    /// A small word between "until" or "around" and the value.
    pub fn steps_over(&self, word: &str) -> bool {
        self.steps.contains(word)
    }

    /// The language with the most small words of its own, if one has more
    /// than every other. One word is not enough to tell.
    pub fn language<'a>(
        &'static self,
        words: impl Iterator<Item = &'a str>,
    ) -> Option<&'static str> {
        let mut counts = vec![0usize; self.languages.len()];
        for word in words {
            for (index, (_, known)) in self.languages.iter().enumerate() {
                if known.contains(word) {
                    counts[index] += 1;
                }
            }
        }
        let most = counts.iter().copied().max().unwrap_or(0);
        let leading: Vec<usize> = (0..counts.len())
            .filter(|index| counts[*index] == most)
            .collect();
        match leading.as_slice() {
            [only] if most > 1 => self.languages.get(*only).map(|(name, _)| name.as_str()),
            _ => None,
        }
    }

    /// The letter in its plain form: small and without an accent.
    pub fn plain(&self, letter: char, to: &mut String) {
        for small in letter.to_lowercase() {
            match self.folds.get(&small) {
                Some(plain) => to.push_str(plain),
                // The marks that a letter can carry on their own.
                None if ('\u{300}'..='\u{36f}').contains(&small) => {}
                None => to.push(small),
            }
        }
    }
}

/// Signs that nobody sees: the direction of the text, a possible hyphen.
pub(super) fn unseen(sign: char) -> bool {
    matches!(sign, '\u{ad}' | '\u{200b}'..='\u{200f}' | '\u{202a}'..='\u{202e}'
        | '\u{2060}'..='\u{2069}' | '\u{feff}')
}

/// A text in plain letters, words with one space between.
pub(crate) fn plain_text(text: &str) -> String {
    let words = Words::get();
    let mut plain = String::new();
    for letter in text.chars() {
        if unseen(letter) {
            continue;
        }
        if letter.is_alphanumeric() || ('\u{300}'..='\u{36f}').contains(&letter) {
            words.plain(letter, &mut plain);
        } else if !plain.is_empty() && !plain.ends_with(' ') {
            plain.push(' ');
        }
    }
    plain.trim_end().to_string()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_list_can_be_read_and_every_open_word_is_long_enough() {
        let listed: Listed =
            serde_json::from_str(include_str!("../../../../src/lib/claims-words.json")).unwrap();
        assert_eq!(listed.months.len(), 12);
        assert_eq!(listed.weekdays.len(), 7);
        for groups in [
            &listed.topics,
            &listed.backs,
            &listed.things,
            &listed.signs,
            &listed.units,
            &listed.currencies,
        ] {
            for (name, languages) in groups {
                for list in languages.values() {
                    for text in list.split(", ") {
                        assert_eq!(text.trim_matches(['*', '!']), plain_text(text), "{name}");
                        let first = text.split(' ').next().unwrap();
                        if first.ends_with('*') {
                            assert!(first.chars().count() > 3, "{name}: {text}");
                        }
                    }
                }
            }
        }
    }

    #[test]
    fn letters_lose_their_accents() {
        assert_eq!(
            plain_text("Früh\u{ad}stück à l’hôtel, Straße"),
            "fruhstuck a l hotel strasse"
        );
    }
}
