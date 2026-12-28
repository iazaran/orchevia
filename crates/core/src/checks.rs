//! Checks that a person made from a correction (v1.2.0): "Do not offer a
//! discount that is not confirmed". They stand on an AI step. The AI is told
//! all of them, and Orchevia tests its answer against those that a fixed rule
//! can test. An answer that breaks one is written once more. When it still
//! breaks one, the step stops and the person decides.
//!
//! No AI takes part in the test. The browser twin is `src/lib/checks.ts`, and
//! `src/test/checks.json` pins both.

use std::collections::HashMap;

use serde::{Deserialize, Serialize};

use crate::claims::{Never, Question, Rule, Source, Verdict};
use crate::workflow::{Node, NodeKind};

/// Checks that one step can have.
pub const MOST_CHECKS: usize = 20;
/// The longest sentence of a check, in characters.
pub const MAX_SAYS: usize = 300;
/// Words that one check looks for, and the longest of them in characters.
pub const MOST_WORDS: usize = 20;
pub const MAX_WORDS: usize = 200;
/// Letters around a find that the person reads with it.
const AROUND: usize = 40;

/// How Orchevia tests a check.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum Test {
    /// Not at all: the AI is only told.
    Told,
    /// None of these words may be in the answer.
    Without { words: Vec<String> },
    /// All of these words have to be in it.
    With { words: Vec<String> },
    /// It has at most so many words.
    AtMost { count: u32 },
    /// It begins with one of these.
    Starts { words: Vec<String> },
    /// It ends with one of these.
    Ends { words: Vec<String> },
    /// It promises nothing of this kind, except when one of these texts
    /// confirms it. Each is a template of the step, such as
    /// `{{node.booking.output}}`.
    Promise {
        never: Never,
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        confirmed_by: Vec<String>,
    },
}

/// One check of a step. Mirrored by `Check` in `src/lib/checks.ts`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Check {
    /// The rule in the words of the person. The AI reads it.
    pub says: String,
    pub test: Test,
    /// It does not count when the texts that the step works from have one of
    /// these words.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub unless: Vec<String>,
    /// The person turned it off. It stays to be turned on again.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub off: bool,
}

/// A check that an answer does not keep.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Broken {
    /// The rule in the words of the person.
    pub says: String,
    /// What is wrong, as a sentence.
    pub why: String,
}

/// The texts that a step works from.
#[derive(Debug, Clone, Default)]
pub struct Given {
    /// The values of the run by their names, such as `input.mail`.
    pub vars: HashMap<String, String>,
    /// The names that the task of the step uses.
    pub used: Vec<String>,
    /// Where the words of a mail are.
    pub mails: crate::theirs::Theirs,
}

impl Given {
    /// What the task of a step reads, and the rules of its workflow.
    pub fn of(
        node: &Node,
        rules: Option<&str>,
        vars: HashMap<String, String>,
        mails: crate::theirs::Theirs,
    ) -> Self {
        let config = &node.config;
        let mut used = crate::prompt::referenced_variables(config.prompt.as_deref().unwrap_or(""));
        used.extend(
            rules
                .into_iter()
                .flat_map(crate::prompt::referenced_variables),
        );
        let context = config.context_refs.iter();
        used.extend(context.map(|id| format!("node.{id}.output")));
        Self { vars, used, mails }
    }

    fn says(&self, word: &str) -> bool {
        let texts = self.used.iter().filter_map(|name| self.vars.get(name));
        texts.into_iter().any(|text| find(text, word).is_some())
    }

    fn sources(&self, templates: &[String]) -> Vec<Source> {
        templates
            .iter()
            .map(|template| Source {
                name: template.clone(),
                text: crate::prompt::render_prompt_lenient(template, &self.vars),
                // Anybody can write a mail, so it confirms nothing.
                theirs: self.mails.has(template),
                ..Source::default()
            })
            .collect()
    }
}

/// The checks of a step that are on.
pub fn on(node: &Node) -> Vec<&Check> {
    let checks = node.config.checks.iter().filter(|check| !check.off);
    checks.filter(|_| node.kind == NodeKind::Agent).collect()
}

/// Whether a fixed rule tests this check.
pub fn is_tested(check: &Check) -> bool {
    check.test != Test::Told
}

// -- Reading -----------------------------------------------------------------

/// One letter in the form that is compared. Curly quotes are straight ones,
/// and every space is the same.
pub(crate) fn plain(letter: char) -> char {
    match letter {
        '\u{2018}' | '\u{2019}' | '\u{201b}' => '\'',
        '\u{201c}' | '\u{201d}' | '\u{201e}' | '\u{00ab}' | '\u{00bb}' => '"',
        _ if letter.is_whitespace() => ' ',
        _ => letter,
    }
}

/// The letters of a text in small letters, with the place of each in `text`.
/// Several spaces count as one.
fn letters(text: &[char]) -> (Vec<char>, Vec<usize>) {
    let (mut found, mut places) = (Vec::new(), Vec::new());
    for (at, letter) in text.iter().enumerate() {
        let letter = plain(*letter);
        if letter == ' ' && found.last().is_none_or(|last| *last == ' ') {
            continue;
        }
        for small in letter.to_lowercase() {
            found.push(small);
            places.push(at);
        }
    }
    (found, places)
}

fn is_word(letter: Option<&char>) -> bool {
    letter.is_some_and(|letter| letter.is_alphanumeric())
}

/// Where `word` stands in `text` as whole words, as letters of `text`.
fn find(text: &str, word: &str) -> Option<(usize, usize)> {
    let text: Vec<char> = text.chars().collect();
    let word: Vec<char> = word.trim().chars().collect();
    let ((text, places), (word, _)) = (letters(&text), letters(&word));
    if word.is_empty() {
        return None;
    }
    (0..text.len().saturating_sub(word.len() - 1)).find_map(|at| {
        let end = at + word.len();
        let fits = text[at..end] == word[..]
            && !(at > 0 && is_word(word.first()) && is_word(text.get(at - 1)))
            && !(is_word(word.last()) && is_word(text.get(end)));
        fits.then(|| (places[at], places[end - 1] + 1))
    })
}

/// The find with some words around it, so that the person sees the place.
fn around(text: &str, (from, to): (usize, usize)) -> String {
    let text: Vec<char> = text.chars().collect();
    let edge = |letter: &char| *letter == '\n';
    let line = text[..from].iter().rposition(edge).map_or(0, |at| at + 1);
    let end = (text[to..].iter().position(edge)).map_or(text.len(), |at| to + at);
    let mut start = from.saturating_sub(AROUND).max(line);
    // Whole words only.
    while start > line && start < from && !text[start - 1].is_whitespace() {
        start += 1;
    }
    let mut stop = (to + AROUND).min(end);
    while stop < end && stop > to && !text[stop].is_whitespace() {
        stop -= 1;
    }
    let words: String = text[start..stop].iter().collect();
    let more = |yes: bool| if yes { "…" } else { "" };
    format!("{}{}{}", more(start > line), words.trim(), more(stop < end))
}

fn count_words(text: &str) -> usize {
    let words = text.split_whitespace();
    words
        .filter(|word| word.chars().any(char::is_alphanumeric))
        .count()
}

/// Marks of Markdown and spaces that stand around the words of an answer.
fn is_mark(letter: char) -> bool {
    letter.is_whitespace() || matches!(letter, '#' | '*' | '_' | '>' | '`')
}

/// Whether a text begins with a word (or ends with it, when both are turned).
fn begins(text: &[char], word: &[char]) -> bool {
    !word.is_empty()
        && text.starts_with(word)
        && !(is_word(word.last()) && is_word(text.get(word.len())))
}

fn first_letters(text: &str) -> Vec<char> {
    let text = text.trim().trim_start_matches(is_mark);
    letters(&text.chars().collect::<Vec<char>>()).0
}

fn last_letters(text: &str) -> Vec<char> {
    let text = text.trim().trim_end_matches(is_mark);
    let mut found = letters(&text.chars().collect::<Vec<char>>()).0;
    found.reverse();
    found
}

/// `“a”, “b” or “c”`.
fn any_of(words: &[String]) -> String {
    let words: Vec<String> = words
        .iter()
        .map(|word| format!("“{}”", word.trim()))
        .collect();
    match words.split_last() {
        Some((last, before)) if !before.is_empty() => format!("{} or {last}", before.join(", ")),
        _ => words.concat(),
    }
}

const EVERY: [Verdict; 5] = [
    Verdict::Supported,
    Verdict::Contradicted,
    Verdict::Unclear,
    Verdict::Outdated,
    Verdict::NotSupported,
];

/// What is wrong with an answer, or `None` when it keeps the check.
fn wrong(check: &Check, answer: &str, given: &Given) -> Option<String> {
    let says = |at| format!("It says “{}”.", around(answer, at));
    match &check.test {
        Test::Told => None,
        Test::Without { words } => words.iter().find_map(|word| find(answer, word)).map(says),
        Test::With { words } => {
            let missing = words.iter().find(|word| find(answer, word).is_none())?;
            Some(format!("“{}” is missing.", missing.trim()))
        }
        Test::AtMost { count } => {
            let has = count_words(answer);
            (has > *count as usize).then(|| format!("It has {has} words, and {count} are allowed."))
        }
        Test::Starts { words } => {
            let text = first_letters(answer);
            let fits = |word: &String| begins(&text, &first_letters(word));
            (!words.iter().any(fits)).then(|| format!("It does not start with {}.", any_of(words)))
        }
        Test::Ends { words } => {
            let text = last_letters(answer);
            let fits = |word: &String| begins(&text, &last_letters(word));
            (!words.iter().any(fits)).then(|| format!("It does not end with {}.", any_of(words)))
        }
        Test::Promise {
            never,
            confirmed_by,
        } => {
            let rule = Rule {
                says: check.says.clone(),
                never: *never,
                words: Vec::new(),
                except_confirmed: !confirmed_by.is_empty(),
                source: None,
            };
            let report = crate::claims::check(&Question {
                text: answer,
                about: None,
                sources: &given.sources(confirmed_by),
                rules: &[rule],
                pass: &EVERY,
            });
            let found = report.broken.first()?;
            let place = find(answer, &found.words);
            let words = place.map_or_else(|| found.words.clone(), |at| around(answer, at));
            Some(match confirmed_by.is_empty() {
                true => format!("It says “{words}”."),
                false => format!("It says “{words}”, and nothing confirms it."),
            })
        }
    }
}

/// The checks that an answer does not keep.
pub fn broken(checks: &[&Check], answer: &str, given: &Given) -> Vec<Broken> {
    checks
        .iter()
        .filter(|check| !check.unless.iter().any(|word| given.says(word)))
        .filter_map(|check| {
            let why = wrong(check, answer, given)?;
            let says = check.says.trim().to_string();
            Some(Broken { says, why })
        })
        .collect()
}

// -- Words -------------------------------------------------------------------

/// What an AI is told, at the end of its task. Empty without a check.
pub(crate) fn section(checks: &[&Check]) -> String {
    if checks.is_empty() {
        return String::new();
    }
    let mut out = String::from(
        "\n\n## Rules from earlier corrections\n\nThe person corrected earlier results of this \
step. Keep all of these rules in your answer:\n",
    );
    for check in checks {
        out.push_str(&format!("- {}", check.says.trim()));
        if !check.unless.is_empty() {
            let words = any_of(&check.unless);
            out.push_str(&format!(
                " (This does not count when the texts you work from say {words}.)"
            ));
        }
        out.push('\n');
    }
    out
}

/// What the AI is told when its answer broke a check.
pub(crate) fn again(broken: &[Broken], answer: &str) -> String {
    let mut out = String::from(
        "\n\n## Your last answer broke a rule\n\nThe work of this step is done. Do not do any of it \
again, and do not change anything. Only write the complete answer again. Change what \
breaks the rules below and keep everything else as it is. Do not write about the rules.\n",
    );
    for one in broken {
        out.push_str(&format!("- Rule: {}\n  Problem: {}\n", one.says, one.why));
    }
    out.push_str("\nYour last answer:\n\n");
    out.push_str(answer.trim());
    out.push('\n');
    out
}

/// Why a step stopped.
pub(crate) fn stopped(broken: &[Broken]) -> String {
    let Some(first) = broken.first() else {
        return String::new();
    };
    let more = match broken.len() - 1 {
        0 => String::new(),
        1 => " Another check is broken too.".into(),
        more => format!(" {more} other checks are broken too."),
    };
    format!(
        "Your check “{}” stopped it. {}{more}",
        first.says, first.why
    )
}

// -- Settings ----------------------------------------------------------------

/// What is wrong with the checks of a step. Mirrored by `checksProblems`.
pub(crate) fn problems(node: &Node) -> Vec<String> {
    let checks = &node.config.checks;
    let mut found = Vec::new();
    if checks.is_empty() {
        return found;
    }
    if node.kind != NodeKind::Agent {
        found.push("Only a step with an AI can have checks.".to_string());
        return found;
    }
    if checks.len() > MOST_CHECKS {
        found.push(format!("A step can have at most {MOST_CHECKS} checks."));
    }
    for check in checks {
        let says = check.says.trim();
        if says.is_empty() {
            found.push("Write every check in your own words.".to_string());
            continue;
        }
        if says.chars().count() > MAX_SAYS {
            found.push(format!(
                "A check has at most {MAX_SAYS} characters. Make it shorter."
            ));
            continue;
        }
        let short: String = says.chars().take(60).collect();
        let words = match &check.test {
            Test::Without { words }
            | Test::With { words }
            | Test::Starts { words }
            | Test::Ends { words } => Some(words),
            _ => None,
        };
        if words.is_some_and(|words| words.is_empty()) {
            found.push(format!("Write the words that “{short}” looks for."));
        }
        let all = words.into_iter().flatten().chain(&check.unless);
        if all.clone().any(|word| word.trim().is_empty()) {
            found.push(format!("The check “{short}” has an empty word."));
        }
        if all.clone().any(|word| word.chars().count() > MAX_WORDS)
            || words.is_some_and(|words| words.len() > MOST_WORDS)
            || check.unless.len() > MOST_WORDS
        {
            found.push(format!(
                "The check “{short}” looks for too much. Use at most {MOST_WORDS} words or short sentences."
            ));
        }
        match &check.test {
            Test::AtMost { count: 0 } => {
                found.push(format!("Write how many words “{short}” allows."));
            }
            Test::Promise {
                never: Never::Words,
                ..
            } => found.push(format!("Choose what “{short}” does not allow.")),
            Test::Promise { confirmed_by, .. } if confirmed_by.len() > MOST_WORDS => {
                found.push(format!("“{short}” names too many texts that confirm it."));
            }
            _ => {}
        }
    }
    found
}

#[cfg(test)]
mod tests {
    use super::*;

    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct Case {
        name: String,
        check: Check,
        #[serde(default)]
        given: HashMap<String, String>,
        answer: String,
        /// `None`: the answer keeps the check.
        #[serde(default)]
        why: Option<String>,
    }

    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct Shared {
        cases: Vec<Case>,
        section: String,
        again: String,
        stopped: Vec<String>,
        settings: Vec<(serde_json::Value, Vec<String>)>,
    }

    fn shared() -> Shared {
        serde_json::from_str(include_str!("../../../src/test/checks.json")).unwrap()
    }

    fn agent(config: serde_json::Value) -> Node {
        serde_json::from_value(serde_json::json!({
            "id": "write", "type": "agent", "position": {"x": 0, "y": 0}, "config": config,
        }))
        .unwrap()
    }

    #[test]
    fn answers_are_tested_like_in_the_browser() {
        for case in shared().cases {
            let given = Given {
                used: case.given.keys().cloned().collect(),
                vars: case.given,
                ..Given::default()
            };
            let found = broken(&[&case.check], &case.answer, &given);
            let why = found.first().map(|one| one.why.clone());
            assert_eq!(why, case.why, "{}", case.name);
        }
    }

    #[test]
    fn the_words_are_those_of_the_browser() {
        let shared = shared();
        let all: Vec<&Check> = shared.cases.iter().map(|case| &case.check).collect();
        assert_eq!(section(&all[..2]), shared.section);
        assert_eq!(section(&[]), "");
        let one = |says: &str| Broken {
            says: says.into(),
            why: "It says “20% off”.".into(),
        };
        let three = [one("No discounts."), one("Short."), one("Kind.")];
        assert_eq!(again(&three[..1], " Dear Lina \n"), shared.again);
        let stops: Vec<String> = (1..=3).map(|many| stopped(&three[..many])).collect();
        assert_eq!(stops, shared.stopped);
    }

    #[test]
    fn settings_are_explained_like_in_the_browser() {
        for (checks, expected) in shared().settings {
            let node = agent(serde_json::json!({ "prompt": "Write.", "checks": checks }));
            assert_eq!(problems(&node), expected, "{checks}");
        }
        let mut command = agent(serde_json::json!({
            "checks": [{"says": "Short.", "test": {"kind": "told"}}],
        }));
        command.kind = NodeKind::Command;
        assert_eq!(
            problems(&command),
            ["Only a step with an AI can have checks."]
        );
        assert!(on(&command).is_empty());
    }

    #[test]
    fn a_check_that_is_off_is_not_used() {
        let node = agent(serde_json::json!({ "checks": [
            {"says": "Short.", "test": {"kind": "atMost", "count": 5}, "off": true},
            {"says": "Kind.", "test": {"kind": "told"}},
        ]}));
        let used = on(&node);
        assert_eq!(used.len(), 1);
        assert!(!is_tested(used[0]));
    }

    #[test]
    fn a_step_reads_what_its_task_names() {
        let node = agent(serde_json::json!({
            "prompt": "Answer {{input.mail}}.", "contextRefs": ["booking"],
        }));
        let vars = [
            ("input.mail", "Hello"),
            ("input.other", "Lina"),
            ("node.booking.output", "20% confirmed"),
        ];
        let vars = vars.map(|(name, value)| (name.to_string(), value.to_string()));
        let given = Given::of(&node, None, HashMap::from(vars), Default::default());
        assert!(given.says("hello") && given.says("CONFIRMED"));
        assert!(!given.says("lina"));
    }
}
