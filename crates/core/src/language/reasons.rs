//! The reasons that a list step gives, such as “Nothing fits.”. They are
//! written in the language of the results, so a later step reads “Niets past.”.
//! A comparison with a reason knows it in every language of the app, whatever
//! the person wrote. `src/lib/reasons.ts` is the TypeScript twin, and
//! `src/test/reasons.json` pins both.

use super::{cut, fits, sentences, Language, Piece, ALL, DEEPEST, LONGEST};
use std::cmp::Reverse;
use std::sync::OnceLock;

/// In plain English. Those that say the most come first.
fn reasons() -> &'static [String] {
    static REASONS: OnceLock<Vec<String>> = OnceLock::new();
    REASONS.get_or_init(|| {
        let file: serde_json::Value =
            serde_json::from_str(include_str!("../../../../src/lib/reasons.json"))
                .unwrap_or_default();
        let all = file["reasons"].as_array().into_iter().flatten();
        let mut all: Vec<String> = all
            .filter_map(|one| one.as_str().map(String::from))
            .collect();
        all.sort_by_key(|reason| Reverse(fixed(reason)));
        all
    })
}

/// How many signs of a message are always the same.
fn fixed(message: &str) -> usize {
    let signs = |piece: Piece<'_>| match piece {
        Piece::Fixed(text) => text.chars().count(),
        Piece::Number(_) => 0,
    };
    cut(message).into_iter().map(signs).sum()
}

fn told(reason: &str, language: Language) -> String {
    let whole = language.whole(reason);
    whole.unwrap_or_else(|| reason.to_string())
}

/// `Only a part fits` of `Only a part fits: {0}.`. The names behind it are
/// others for each row.
fn beginning(message: &str) -> Option<&str> {
    let [Piece::Fixed(first), Piece::Number(_), Piece::Fixed("" | ".")] = cut(message)[..] else {
        return None;
    };
    let first = first.trim_end().strip_suffix(':')?.trim_end();
    (!first.is_empty()).then_some(first)
}

/// The English of a text that is one of the reasons in this language, or
/// several of them.
fn in_english(text: &str, language: Language, depth: usize) -> Option<String> {
    if depth > DEEPEST {
        return None;
    }
    let pieces = sentences(text);
    if pieces.len() > 1 {
        let each = pieces.iter().map(|(piece, between)| {
            let english = in_english(piece, language, depth + 1)?;
            Some(english + between)
        });
        if let Some(all) = each.collect::<Option<Vec<String>>>() {
            return Some(all.concat());
        }
    }
    reasons().iter().find_map(|reason| {
        let own = told(reason, language);
        if own == text {
            return Some(reason.clone());
        }
        let (mut parts, mut numbers) = (Vec::new(), Vec::new());
        for piece in cut(&own) {
            match piece {
                Piece::Fixed(fixed) => parts.push(fixed.to_string()),
                Piece::Number(at) => numbers.push(at),
            }
        }
        let found = fits(&parts, true, text).filter(|_| !numbers.is_empty())?;
        let mut english = String::new();
        for piece in cut(reason) {
            match piece {
                Piece::Fixed(fixed) => english.push_str(fixed),
                Piece::Number(at) => {
                    let place = numbers.iter().position(|number| *number == at)?;
                    let inner = found.get(place)?;
                    // The full stop at the end is also the one of the reason in it.
                    let with_stop = || {
                        parts.get(place + 1).filter(|next| next.starts_with('.'))?;
                        let whole = in_english(&format!("{inner}."), language, depth + 1)?;
                        whole.strip_suffix('.').map(String::from)
                    };
                    let known = with_stop().or_else(|| in_english(inner, language, depth + 1));
                    english.push_str(known.as_deref().unwrap_or(inner));
                }
            }
        }
        Some(english)
    })
}

/// A text to compare with, and the same as a step says it in the `language` of
/// the results and in plain English, when it is one of its reasons. Without a
/// language, every reason is English already.
pub fn forms(wanted: &str, language: Option<Language>) -> Vec<String> {
    let mut all = vec![wanted.to_string()];
    let text = wanted.trim();
    let Some(language) = language else {
        return all;
    };
    // No reason is a single word.
    if !text.contains(' ') || text.chars().count() > LONGEST {
        return all;
    }
    let start = text.trim_end_matches(|c: char| c == ':' || c.is_whitespace());
    let is_start = |reason: &&String, one: Language| {
        beginning(&told(reason, one)).is_some_and(|known| known == start)
    };
    let languages = || [Language::English, language].into_iter();
    for one in languages().chain(ALL) {
        if let Some(reason) = reasons().iter().find(|reason| is_start(reason, one)) {
            for one in languages() {
                all.extend(beginning(&told(reason, one)).map(String::from));
            }
            return all;
        }
    }
    // The words of the other languages are only read for a whole sentence.
    let others = ALL.into_iter().filter(|_| text.ends_with('.'));
    if let Some(english) = languages()
        .chain(others)
        .find_map(|one| in_english(text, one, 0))
    {
        all.push(language.say(&english));
        all.push(english);
    }
    all
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::conditions::{eval_condition_in, parse_condition};
    use std::collections::HashMap;

    #[derive(serde::Deserialize)]
    struct Case {
        name: String,
        text: String,
        condition: String,
        language: Option<String>,
        is: bool,
        /// The browser copy has only the words of the languages that it uses.
        #[serde(rename = "rustOnly", default)]
        _rust_only: bool,
    }

    #[test]
    fn a_reason_is_compared_in_every_language() {
        let file: serde_json::Value =
            serde_json::from_str(include_str!("../../../../src/test/reasons.json")).unwrap();
        let cases: Vec<Case> = serde_json::from_value(file["cases"].clone()).unwrap();
        assert!(cases.len() > 10);
        for case in cases {
            let condition = parse_condition(&format!("node.list.output {}", case.condition));
            let vars = HashMap::from([("node.list.output".to_string(), case.text)]);
            let language = case.language.map(|code| Language::parse(&code).unwrap());
            assert_eq!(
                eval_condition_in(&condition.unwrap(), &vars, language),
                Ok(case.is),
                "{}",
                case.name
            );
        }
    }

    #[test]
    fn every_reason_is_found_again_in_every_language() {
        for language in ALL {
            // Without a translation yet, it stays English.
            let is_there = |reason: &&String| {
                language == Language::English || language.whole(reason).is_some()
            };
            for reason in reasons().iter().filter(is_there) {
                let mut english = reason.clone();
                for (at, name) in ["“a b”", "“c”", "“d”", "“e”"].iter().enumerate()
                {
                    let quoted = format!("“{{{at}}}”");
                    english = english.replace(&quoted, name);
                    english = english.replace(&format!("{{{at}}}"), name);
                }
                // What stands at the end of these is a reason itself.
                if reason.ends_with('}') {
                    english.push_str(" is missing.");
                }
                // As a step writes it.
                let text = language.say(&english);
                let found = in_english(&text, language, 0);
                assert_eq!(found.as_deref(), Some(english.as_str()), "{language:?}");
                let dutch = forms(&text, Some(Language::Dutch));
                assert!(dutch.contains(&Language::Dutch.say(&english)), "{dutch:?}");
            }
        }
    }
}
