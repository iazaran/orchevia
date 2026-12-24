//! Which names of files and subjects of mails belong together. Numbers, dates
//! and names are holes, and what stays the same names the group. A topic that
//! the catalog knows in five languages holds texts together too.

use super::catalog::{words_of, Catalog};
use crate::claims::plain_text;
use chrono::NaiveDate;
use std::collections::{BTreeMap, HashMap, HashSet};

/// Different forms of names that are compared with each other.
const MOST_FORMS: usize = 5_000;
/// Letters that a word needs to hold two texts together.
const TELLING: usize = 4;

/// A piece of a text, with the signs in front of it.
#[derive(Debug, Clone, PartialEq)]
struct Token {
    before: String,
    text: String,
    /// In plain letters. Empty for something that is another one each time.
    word: String,
}

/// A name or subject, taken apart.
#[derive(Debug, Clone)]
struct Form {
    tokens: Vec<Token>,
    /// The signs behind the last piece.
    after: String,
    ending: String,
}

/// One text to sort.
#[derive(Debug, Clone, Default)]
pub(super) struct Item {
    pub text: String,
    /// For files: `csv`. Two kinds of files are never the same work.
    pub ending: String,
}

#[derive(Debug, Clone, PartialEq)]
pub(super) struct Group {
    /// What is the same each time, with `…` for the rest.
    pub title: String,
    /// The same in plain letters: it stays when more of them come.
    pub key: String,
    pub topic: Option<String>,
    /// Where the texts stand in the list.
    pub items: Vec<usize>,
    /// How many different texts stand in the holes, without numbers.
    pub others: usize,
}

/// A letter or a mark of a letter in any script. Signs between words are none.
fn in_word(sign: char) -> bool {
    sign.is_alphanumeric()
        || matches!(sign, '\u{300}'..='\u{36f}' | '\u{200c}' | '\u{200d}')
        || !sign.is_ascii()
            && !sign.is_whitespace()
            && !matches!(sign, '\u{80}'..='\u{bf}' | '\u{d7}' | '\u{f7}' | '\u{2000}'..='\u{2bff}'
                | '\u{3000}'..='\u{303f}' | '\u{fe30}'..='\u{fe4f}' | '\u{ff00}'..='\u{ff0f}'
                | '\u{ff1a}'..='\u{ff20}' | '\u{1f000}'..)
}

const WEEKDAYS: &str = "monday tuesday wednesday thursday friday saturday sunday montag dienstag mittwoch donnerstag freitag samstag sonntag lundi mardi mercredi jeudi vendredi samedi dimanche maandag dinsdag woensdag donderdag vrijdag zaterdag zondag lunes martes miercoles jueves viernes sabado domingo";

/// Take a text apart. `names` are words that belong to people.
fn form(item: &Item, names: &HashSet<String>) -> Form {
    let mut tokens: Vec<Token> = Vec::new();
    let mut before = String::new();
    let mut current = String::new();
    let mut digits = false;
    let push = |before: &mut String, current: &mut String, tokens: &mut Vec<Token>| {
        if !current.is_empty() {
            tokens.push(Token {
                before: std::mem::take(before),
                word: plain_text(current).replace(' ', ""),
                text: std::mem::take(current),
            });
        }
    };
    for sign in item.text.chars() {
        if !in_word(sign) {
            push(&mut before, &mut current, &mut tokens);
            before.push(if sign.is_control() { ' ' } else { sign });
            continue;
        }
        // `orders2026` is a word and a number.
        if !current.is_empty() && digits != sign.is_numeric() {
            push(&mut before, &mut current, &mut tokens);
        }
        digits = sign.is_numeric();
        current.push(sign);
    }
    push(&mut before, &mut current, &mut tokens);
    let number =
        |token: Option<&Token>| token.is_some_and(|token| token.text.chars().all(char::is_numeric));
    let holes: Vec<bool> = (0..tokens.len())
        .map(|at| {
            let word = tokens[at].word.as_str();
            let beside = number(tokens.get(at + 1)) || at > 0 && number(tokens.get(at - 1));
            let long = word.chars().count() >= TELLING;
            number(tokens.get(at))
                || names.contains(word)
                || crate::values::is_month(word) && (long || beside)
                || WEEKDAYS.split(' ').any(|day| day == word)
        })
        .collect();
    for (token, hole) in tokens.iter_mut().zip(holes) {
        if hole {
            token.word.clear();
        }
    }
    Form {
        tokens,
        after: before,
        ending: item.ending.clone(),
    }
}

/// Words that both have, in their order.
fn common(a: &[String], b: &[String]) -> Vec<String> {
    let mut lengths = vec![vec![0_usize; b.len() + 1]; a.len() + 1];
    for (i, one) in a.iter().enumerate().rev() {
        for (j, other) in b.iter().enumerate().rev() {
            lengths[i][j] = if one == other {
                lengths[i + 1][j + 1] + 1
            } else {
                lengths[i + 1][j].max(lengths[i][j + 1])
            };
        }
    }
    let (mut i, mut j) = (0, 0);
    let mut found = Vec::new();
    while i < a.len() && j < b.len() {
        if a[i] == b[j] {
            found.push(a[i].clone());
            i += 1;
            j += 1;
        } else if lengths[i + 1][j] >= lengths[i][j + 1] {
            i += 1;
        } else {
            j += 1;
        }
    }
    found
}

/// Whether a word says enough to hold two texts together.
fn tells(word: &str) -> bool {
    let long = word.chars().count();
    long >= TELLING || long >= 2 && !word.is_ascii()
}

struct Cluster {
    /// The words that all of its texts share.
    fixed: Vec<String>,
    topics: Vec<String>,
    ending: String,
    forms: Vec<usize>,
    count: usize,
}

impl Form {
    fn words(&self) -> Vec<String> {
        let words = self.tokens.iter().filter(|token| !token.word.is_empty());
        words.map(|token| token.word.clone()).collect()
    }

    /// The text with `…` for everything that is not in `fixed`.
    fn title(&self, fixed: &[String]) -> String {
        let mut left = fixed.iter().peekable();
        let mut title = String::new();
        let mut in_hole = false;
        for token in &self.tokens {
            let same = !token.word.is_empty() && left.peek() == Some(&&token.word);
            if same {
                left.next();
                title.push_str(&token.before);
                title.push_str(&token.text);
            } else if !in_hole {
                title.push_str(&token.before);
                title.push('…');
            }
            in_hole = !same;
        }
        title.push_str(&self.after);
        let title = title.trim().to_string();
        match title.chars().any(in_word) {
            true if self.ending.is_empty() => title,
            true => format!("{title}.{}", self.ending),
            false => String::new(),
        }
    }

    /// The words in the holes, as one text.
    fn hole(&self, fixed: &[String]) -> String {
        let mut left = fixed.iter().peekable();
        let mut hole = Vec::new();
        for token in &self.tokens {
            if left.peek() == Some(&&token.word) {
                left.next();
            } else if !token.text.chars().all(char::is_numeric) {
                hole.push(plain_text(&token.text));
            }
        }
        hole.retain(|word| !crate::values::is_month(word) && !word.is_empty());
        hole.join(" ")
    }
}

/// Sort texts into groups, the largest first. A text that is alone is in no
/// group.
pub(super) fn groups(items: &[Item], names: &HashSet<String>) -> Vec<Group> {
    let catalog = Catalog::get();
    // Texts that differ only in their holes are one form.
    let mut forms: Vec<(Form, Vec<usize>)> = Vec::new();
    let mut known: HashMap<(String, String), usize> = HashMap::new();
    for (at, item) in items.iter().enumerate() {
        let form = form(item, names);
        let shape: Vec<&str> = form
            .tokens
            .iter()
            .map(|token| token.word.as_str())
            .collect();
        let mut shape = shape.join("\u{1}");
        while shape.contains("\u{1}\u{1}\u{1}") {
            shape = shape.replace("\u{1}\u{1}\u{1}", "\u{1}\u{1}");
        }
        let key = (form.ending.clone(), shape);
        match known.get(&key) {
            Some(place) => forms[*place].1.push(at),
            None if forms.len() < MOST_FORMS => {
                known.insert(key, forms.len());
                forms.push((form, vec![at]));
            }
            None => {}
        }
    }
    // The most frequent form decides what a group is about.
    let mut order: Vec<usize> = (0..forms.len()).collect();
    order.sort_by_key(|at| (std::cmp::Reverse(forms[*at].1.len()), *at));

    let mut clusters: Vec<Cluster> = Vec::new();
    let mut by_topics: HashMap<(String, Vec<String>), usize> = HashMap::new();
    let mut by_word: HashMap<String, Vec<usize>> = HashMap::new();
    for at in order {
        let (form, own) = &forms[at];
        let words = form.words();
        let mut topics: Vec<String> = Vec::new();
        for name in words.iter().filter_map(|word| catalog.topic(word)) {
            if !topics.iter().any(|known| known == name) {
                topics.push(name.to_string());
            }
        }
        topics.sort();
        let telling = |words: &[String]| words.iter().filter(|word| tells(word)).count();
        let place = if topics.is_empty() {
            let mut near: Vec<usize> = (words.iter().filter(|word| tells(word)))
                .filter_map(|word| by_word.get(word))
                .flatten()
                .copied()
                .collect();
            near.sort_unstable();
            near.dedup();
            near.into_iter().find(|place| {
                let cluster = &clusters[*place];
                let both = telling(&common(&cluster.fixed, &words));
                let most = telling(&cluster.fixed).max(telling(&words));
                cluster.ending == form.ending && both > 0 && both * 2 >= most
            })
        } else {
            let key = (form.ending.clone(), topics.clone());
            by_topics.get(&key).copied()
        };
        if let Some(place) = place {
            let cluster = &mut clusters[place];
            cluster.fixed = common(&cluster.fixed, &words);
            cluster.forms.push(at);
            cluster.count += own.len();
            continue;
        }
        let place = clusters.len();
        if topics.is_empty() {
            for word in words.iter().filter(|word| tells(word)) {
                by_word.entry(word.clone()).or_default().push(place);
            }
        } else {
            by_topics.insert((form.ending.clone(), topics.clone()), place);
        }
        clusters.push(Cluster {
            fixed: words,
            topics,
            ending: form.ending.clone(),
            forms: vec![at],
            count: own.len(),
        });
    }

    let mut found: Vec<Group> = (clusters.into_iter())
        .filter(|cluster| cluster.count > 1)
        .map(|cluster| {
            let mut places: Vec<usize> = (cluster.forms.iter())
                .flat_map(|at| forms[*at].1.iter().copied())
                .collect();
            places.sort_unstable();
            // The holes, by what stands in them.
            let holes: HashSet<String> = (places.iter())
                .map(|at| form(&items[*at], names).hole(&cluster.fixed))
                .filter(|hole| !hole.is_empty())
                .collect();
            let first = cluster.forms.first().map(|at| &forms[*at].0);
            let topic = catalog.topic_of(&cluster.topics_as_words(&forms));
            Group {
                title: first.map_or_else(String::new, |form| form.title(&cluster.fixed)),
                key: format!(
                    "{}|{}|{}",
                    cluster.ending,
                    cluster.topics.join(" "),
                    match cluster.topics.is_empty() {
                        true => cluster.fixed.join(" "),
                        false => String::new(),
                    }
                ),
                topic: topic.map(str::to_string),
                items: places,
                others: holes.len(),
            }
        })
        .collect();
    found.sort_by(|a, b| (b.items.len().cmp(&a.items.len())).then_with(|| a.key.cmp(&b.key)));
    // Two groups can end with the same words. They are one then.
    let mut whole: BTreeMap<String, usize> = BTreeMap::new();
    let mut joined: Vec<Group> = Vec::new();
    for group in found {
        match whole.get(&group.key) {
            Some(place) => {
                let first = &mut joined[*place];
                first.items.extend(group.items);
                first.items.sort_unstable();
                first.others = first.others.max(group.others);
            }
            None => {
                whole.insert(group.key.clone(), joined.len());
                joined.push(group);
            }
        }
    }
    joined
}

impl Cluster {
    /// The words of its first text, for the topic that needs the most care.
    fn topics_as_words(&self, forms: &[(Form, Vec<usize>)]) -> Vec<String> {
        let first = self.forms.first().map(|at| forms[*at].0.words());
        first.unwrap_or_default()
    }
}

/// One name with `…` for its numbers and dates: `orders-….csv`.
pub(super) fn pattern_of(name: &str) -> String {
    let (text, ending) = name.rsplit_once('.').unwrap_or((name, ""));
    let form = form(
        &Item {
            text: text.to_string(),
            ending: ending.to_lowercase(),
        },
        &HashSet::new(),
    );
    form.title(&form.words())
}

/// The subject without the signs of an answer in front: `Re: AW: Order`.
pub(super) fn subject(text: &str) -> &str {
    let mut rest = text.trim();
    while let Some((start, behind)) = rest.split_once([':', '：']) {
        let start = start.trim();
        // Some programs count the answers: `Re[2]:`.
        let word = start.split(['[', '(']).next().unwrap_or(start);
        let word = plain_text(word);
        if start.chars().count() > 10 || !Catalog::get().is_reply(&word) {
            break;
        }
        rest = behind.trim_start();
    }
    rest
}

/// The words of a sender's name that say who it is. `Orders team` names none.
pub(super) fn names_in(name: &str) -> Vec<String> {
    let catalog = Catalog::get();
    words_of(name)
        .into_iter()
        .filter(|word| {
            word.chars().count() >= 3
                && catalog.topic(word).is_none()
                && !GENERAL.contains(&word.as_str())
        })
        .collect()
}

/// Words in the names of senders that are about no person.
const GENERAL: &[&str] = &[
    "info",
    "team",
    "support",
    "service",
    "office",
    "sales",
    "contact",
    "hello",
    "news",
    "shop",
    "store",
    "online",
    "customer",
    "kundenservice",
    "klantenservice",
    "equipe",
    "bureau",
    "ventes",
    "verkoop",
    "vertrieb",
    "ventas",
    "noreply",
    "reply",
    "mail",
    "admin",
    "account",
    "accounts",
    "bank",
    "post",
    "the",
    "and",
    "von",
    "van",
    "der",
    "den",
    "des",
    "les",
    "los",
    "las",
    "gmbh",
    "ltd",
    "inc",
    "com",
    "example",
];

/// The day in a name such as `orders-2026-12-07.csv`. `None`: there is none,
/// or it can mean two days.
pub(super) fn day_in(name: &str) -> Option<NaiveDate> {
    // The digits with the sign in front of each group: `7.12.2026` says which
    // is the day, and `7-12-2026` does not.
    let mut parts: Vec<(char, String)> = Vec::new();
    let mut before = ' ';
    let mut in_digits = false;
    for sign in name.chars() {
        if sign.is_ascii_digit() {
            match parts.last_mut() {
                Some((_, digits)) if in_digits => digits.push(sign),
                _ => parts.push((before, sign.to_string())),
            }
            in_digits = true;
        } else {
            // Two signs in a row stand between no parts of one date.
            before = if in_digits { sign } else { '\0' };
            in_digits = false;
        }
    }
    let read = |text: &str| crate::values::date(text, crate::values::Style::default()).ok()?;
    let fits = |day: &NaiveDate| (2000..=2100).contains(&chrono::Datelike::year(day));
    let whole = parts.iter().filter(|(_, digits)| digits.len() == 8);
    if let Some(day) = whole.clone().find_map(|(_, digits)| read(digits)) {
        return Some(day).filter(fits);
    }
    parts.windows(3).find_map(|three| {
        let [(_, a), (first, b), (second, c)] = three else {
            return None;
        };
        let years = [a, b, c].iter().filter(|part| part.len() == 4).count();
        let short = [a, b, c].iter().filter(|part| part.len() <= 2).count();
        if first != second || *first == '\0' || years != 1 || short != 2 {
            return None;
        }
        let between = if *first == '.' { "." } else { "-" };
        read(&[a.as_str(), b, c].join(between)).filter(fits)
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sorted(texts: &[&str]) -> Vec<(String, Option<String>, usize, usize)> {
        let items: Vec<Item> = texts
            .iter()
            .map(|text| match text.rsplit_once('.') {
                Some((name, ending)) if ending.len() <= 4 => Item {
                    text: name.into(),
                    ending: ending.into(),
                },
                _ => Item {
                    text: (*text).into(),
                    ending: String::new(),
                },
            })
            .collect();
        groups(&items, &HashSet::new())
            .into_iter()
            .map(|one| (one.title, one.topic, one.items.len(), one.others))
            .collect()
    }

    #[test]
    fn files_of_one_kind_are_together() {
        let found = sorted(&[
            "orders-2026-11-02.csv",
            "orders-2026-11-09.csv",
            "orders-2026-11-16.csv",
            "Invoice Baker 2026-11.pdf",
            "Invoice Miller Ltd 118.pdf",
            "invoice_Baker_2026-12.pdf",
            "Holiday plan.docx",
        ]);
        assert_eq!(
            found,
            [
                ("orders-….csv".to_string(), Some("order".to_string()), 3, 0),
                (
                    "Invoice ….pdf".to_string(),
                    Some("invoice".to_string()),
                    3,
                    2
                ),
            ]
        );
    }

    #[test]
    fn five_languages_and_other_scripts_are_read() {
        let found = sorted(&[
            "Rechnung 2026-118 Weber",
            "Votre facture du 3 décembre 2026",
            "Factuur 77",
            "Your invoice for March 2026",
        ]);
        assert_eq!(found.len(), 1);
        assert_eq!((found[0].1.as_deref(), found[0].2), (Some("invoice"), 4));
        // They share no word, so the topic has to name the group.
        assert_eq!(found[0].0, "");

        for (texts, title) in [
            (["請求書2026-01", "請求書2026-02"], "請求書…"),
            (["Отчёт за 3 мая", "Отчёт за 9 июня"], "Отчёт за …"),
            (["تقرير ١٢", "تقرير ١٣"], "تقرير …"),
            (["रिपोर्ट 12", "रिपोर्ट 13"], "रिपोर्ट …"),
            (["Wochenplan KW12", "Wochenplan KW13"], "Wochenplan KW…"),
            (["Bericht März 2026", "Bericht Mai 2026"], "Bericht …"),
        ] {
            let found = sorted(&texts);
            assert_eq!(found.len(), 1, "{texts:?}");
            assert_eq!(found[0].0, title);
        }
    }

    #[test]
    fn different_texts_stay_apart() {
        // A small word and one word of many hold nothing together.
        let found = sorted(&[
            "The house",
            "The garden",
            "Lunch on Friday with the whole team",
            "Friday",
            "Party in the garden of our friends next summer",
        ]);
        assert_eq!(found, []);
        // Two kinds of files are two kinds of work.
        let found = sorted(&["plan-1.pdf", "plan-2.pdf", "plan-1.csv", "plan-2.csv"]);
        assert_eq!(found.len(), 2);
    }

    #[test]
    fn names_of_people_are_holes() {
        let names: HashSet<String> = names_in("Lina Peters (Orders team)").into_iter().collect();
        assert!(names.contains("lina") && names.contains("peters"));
        assert!(!names.contains("orders") && !names.contains("team"));
        let items: Vec<Item> = (1..4)
            .map(|at| Item {
                text: format!("Message from Lina Peters {at}"),
                ending: String::new(),
            })
            .collect();
        let found = groups(&items, &names);
        assert_eq!(found[0].title, "Message from …");
        assert_eq!(found[0].others, 1);
    }

    #[test]
    fn answers_and_days_are_known() {
        assert_eq!(subject("Re: AW: Fwd: Order 12: urgent"), "Order 12: urgent");
        assert_eq!(subject("RE[2]: Order"), "Order");
        assert_eq!(subject("Order: two chairs"), "Order: two chairs");
        let day = |name: &str| day_in(name).map(|day| day.to_string());
        for name in [
            "orders-2026-12-07",
            "20261207_orders",
            "orders 7.12.2026",
            "31_12_2025 and 2026",
        ] {
            assert!(day(name).is_some(), "{name}");
        }
        assert_eq!(day("orders-2026-12-07").as_deref(), Some("2026-12-07"));
        // It can be the 4th of March or the 3rd of April.
        assert_eq!(day("orders-03-04-2026"), None);
        assert_eq!(day("invoice 2026-118"), None);
        assert_eq!(day("12345678"), None);
    }
}
