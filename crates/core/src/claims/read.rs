//! Reads a text into tokens and finds the values in it: dates, times, prices,
//! percentages, periods and quantities, written the way people write them in
//! English, French, Dutch, German and Spanish.

use super::words::{unseen, Hit, Phrases, Words};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum Kind {
    Word,
    Number,
    Sign,
    /// The end of a line, or of a paragraph with the sign `¶`.
    Break,
    /// An address of a page or a mailbox: never read as words or numbers.
    Address,
}

#[derive(Debug, Clone)]
pub(super) struct Token {
    pub kind: Kind,
    /// Plain letters, or digits.
    pub text: String,
    pub sign: char,
    /// Places are counted in characters.
    pub start: usize,
    pub end: usize,
    /// Begins with a capital letter, or its script has none.
    pub big: bool,
    /// Nothing stands between this one and the one before.
    pub glued: bool,
    /// In an older message that this one quotes.
    pub quoted: bool,
}

/// So many tokens away, a word says nothing about an amount any more.
const MOST_BACK: usize = 24;

/// Phrases of one kind in a text, in their order.
#[derive(Debug, Default)]
pub(super) struct Marks {
    hits: Vec<Hit>,
    /// For every token, the first hit that begins there or later.
    starts: Vec<usize>,
}

impl Marks {
    fn find(phrases: &'static Phrases, words: &[Option<&str>], language: Option<&str>) -> Marks {
        let mut hits = Vec::new();
        let mut starts = Vec::with_capacity(words.len() + 1);
        let mut end = 0;
        for at in 0..words.len() {
            let begin = hits.len();
            starts.push(begin);
            let length = phrases.at(words, at, language, &mut hits);
            // "not confirmed" says nothing about "confirmed".
            if at + length <= end {
                hits.truncate(begin);
            } else {
                end = at + length;
            }
        }
        starts.push(hits.len());
        Marks { hits, starts }
    }

    /// Other hits in the place of these, in any order.
    fn replace(&mut self, mut hits: Vec<Hit>) {
        hits.sort_by_key(|hit| hit.from);
        for (at, start) in self.starts.iter_mut().enumerate() {
            *start = hits.partition_point(|hit| hit.from < at);
        }
        self.hits = hits;
    }

    /// The hits that begin in these tokens.
    pub fn within(&self, from: usize, to: usize) -> &[Hit] {
        let last = self.starts.len().saturating_sub(1);
        let (from, to) = (from.min(last), to.min(last));
        match (self.starts.get(from), self.starts.get(to)) {
            (Some(first), Some(end)) if first <= end => &self.hits[*first..*end],
            _ => &[],
        }
    }

    pub fn at(&self, at: usize, name: &str) -> Option<Hit> {
        self.within(at, at + 1)
            .iter()
            .find(|hit| hit.name == name)
            .copied()
    }

    pub fn any_at(&self, at: usize) -> Option<Hit> {
        self.within(at, at + 1).first().copied()
    }

    /// The hit that ends right before this token.
    pub fn before(&self, at: usize, name: &str) -> Option<Hit> {
        self.within(at.saturating_sub(6), at)
            .iter()
            .find(|hit| hit.name == name && hit.to + 1 == at)
            .copied()
    }

    pub fn has(&self, from: usize, to: usize, name: &str) -> bool {
        self.within(from, to).iter().any(|hit| hit.name == name)
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub(super) enum Base {
    Price,
    Percent,
    Date,
    Time,
    Period,
    Quantity,
    /// A number that nothing explains, until the clause around it does.
    Bare,
    Available,
    Free,
    Included,
    Refund,
    Discount,
    Guarantee,
    Confirmed,
    Cancel,
    /// The source says that something is not known.
    Unknown,
    /// The source says no to something, without a value.
    Denied,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub(super) enum Bound {
    #[default]
    None,
    From,
    Until,
}

/// A value in one form, whatever way it was written.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub(super) struct Value {
    /// "120", "15:00", "3-5", "tomorrow".
    pub text: String,
    /// "EUR", "%", "nights". "?" when the text does not say it.
    pub unit: String,
    pub year: Option<i64>,
    pub month: u32,
    pub day: u32,
    /// The other way to read 03/04: month and day.
    pub other: Option<(u32, u32)>,
    pub minutes: i64,
    /// Could also be twelve hours later.
    pub half: bool,
    /// Why this cannot be read for sure.
    pub unsure: &'static str,
    /// Whether an amount is below zero. `None`: the words say what its sign means,
    /// as in "paid: -50 EUR".
    pub below: Option<bool>,
}

/// Words right before a value: "the balance is 50 EUR".
pub(super) const LEADS: &[&str] = &[
    "is", "are", "of", "est", "de", "van", "ist", "von", "sind", "be", "es", "son",
];

#[derive(Debug, Clone)]
pub(super) struct Worth {
    pub base: Base,
    pub value: Value,
    pub from: usize,
    pub to: usize,
    pub per: Vec<String>,
    pub bound: Bound,
    pub approx: bool,
    /// "at 10": a time only where the words around it speak of one.
    pub loose: bool,
    /// "-20 %".
    pub minus: bool,
    /// "Balance: -50 EUR".
    pub below: bool,
    /// The bound was "before", which "not" turns around.
    pub strict: bool,
}

impl Worth {
    fn new(base: Base, value: Value, from: usize, to: usize) -> Worth {
        Worth {
            base,
            value,
            from,
            to,
            per: Vec::new(),
            bound: Bound::None,
            approx: false,
            loose: false,
            minus: false,
            below: false,
            strict: false,
        }
    }
}

pub(super) struct Text {
    pub chars: Vec<char>,
    pub tokens: Vec<Token>,
    pub language: Option<&'static str>,
    /// The text is JSON, such as the result of an earlier step.
    pub json: bool,
    pub topics: Marks,
    pub things: Marks,
    pub signs: Marks,
    pub units: Marks,
    pub money: Marks,
    days: Marks,
    /// Signs between the cells of a table: a value never crosses them.
    pub hard: Vec<bool>,
    /// Whether 03/04 means 3 April here, when the text shows it.
    day_first: Option<bool>,
}

/// Whether a line goes on in the next one, as in a mail with lines of one
/// length. Rows of a table never do.
fn joined_line(tokens: &[Token], line: &[char], rest: &[char]) -> bool {
    let Some(&next) = rest.first() else {
        return false;
    };
    let length = line.len();
    let count = |line: &[char], sign: char| {
        let signs = line.iter().take_while(|other| **other != '\n');
        signs.filter(|other| **other == sign).count()
    };
    let commas = count(line, ',');
    let row = count(line, '|') + count(line, '\t') > 0
        || count(line, ';') > 1
        || (commas > 1 && commas == count(&rest[..rest.len().min(2000)], ','));
    if row {
        return false;
    }
    let Some(last) = tokens.last() else {
        return false;
    };
    if last.kind == Kind::Break {
        return false;
    }
    let goes_on = last.kind == Kind::Word && Words::get().joins(&last.text);
    let small = next.is_alphabetic() && next.is_lowercase();
    if goes_on && (small || digit(next).is_some()) {
        return true;
    }
    let ended = last.kind == Kind::Sign && matches!(last.sign, '.' | '!' | '?' | ':' | ';' | '|');
    small && length >= 56 && !ended
}

/// The end of a page or mail address that begins here.
fn address(chars: &[char], at: usize) -> Option<usize> {
    let limit = chars.len().min(at + 2000);
    let run = &chars[at..limit];
    let is = |text: &str| run.len() >= text.len() && text.chars().zip(run).all(|(a, b)| a == *b);
    let stops = |sign: &char| sign.is_whitespace() || matches!(sign, '<' | '>' | '"' | '|');
    if is("http://") || is("https://") || is("www.") {
        let end = run.iter().position(stops).unwrap_or(run.len());
        return Some(at + trimmed(&run[..end]));
    }
    let end = run
        .iter()
        .position(|sign| stops(sign) || matches!(sign, ',' | ';' | '(' | ')' | ':'))
        .unwrap_or(run.len());
    let sign = run[..end].iter().position(|sign| *sign == '@')?;
    (sign > 0 && run[sign..end].contains(&'.')).then(|| at + trimmed(&run[..end]))
}

fn trimmed(run: &[char]) -> usize {
    let mut end = run.len();
    while end > 1 && matches!(run[end - 1], '.' | ',' | ';' | ':' | '!' | '?' | ')') {
        end -= 1;
    }
    end
}

fn digit(sign: char) -> Option<char> {
    let zero = match sign {
        '0'..='9' => return Some(sign),
        '\u{660}'..='\u{669}' => 0x660,
        '\u{6f0}'..='\u{6f9}' => 0x6f0,
        '\u{ff10}'..='\u{ff19}' => 0xff10,
        _ => return None,
    };
    char::from_digit(sign as u32 - zero, 10)
}

fn tokens(chars: &[char], json: bool) -> Vec<Token> {
    let words = Words::get();
    let mut tokens: Vec<Token> = Vec::new();
    let (mut at, mut line) = (0, 0);
    let (mut glued, mut quoted, mut begins) = (false, false, true);
    let token = |kind, text, sign, start, end, big, glued, quoted| Token {
        kind,
        text,
        sign,
        start,
        end,
        big,
        glued,
        quoted,
    };
    while let Some(&sign) = chars.get(at) {
        let escaped = json && sign == '\\';
        if (sign == '\n' && !json) || (escaped && chars.get(at + 1) == Some(&'n')) {
            let start = at;
            let mut lines = 0;
            let mut end = at;
            loop {
                match chars.get(end) {
                    Some('\n') => (lines, end) = (lines + 1, end + 1),
                    Some('\\') if json && chars.get(end + 1) == Some(&'n') => {
                        (lines, end) = (lines + 1, end + 2);
                    }
                    Some(space) if space.is_whitespace() && *space != '\t' => end += 1,
                    Some(hidden) if unseen(*hidden) => end += 1,
                    _ => break,
                }
            }
            if lines > 1 || !joined_line(&tokens, &chars[line..start], &chars[end..]) {
                let mark = if lines > 1 { '¶' } else { '\n' };
                tokens.push(token(
                    Kind::Break,
                    String::new(),
                    mark,
                    start,
                    end,
                    false,
                    false,
                    false,
                ));
            }
            (at, line) = (end, end);
            (glued, quoted, begins) = (false, false, true);
            continue;
        }
        if escaped {
            at += 2;
            glued = false;
            continue;
        }
        if sign.is_whitespace() && sign != '\t' {
            glued = false;
            at += 1;
            continue;
        }
        if unseen(sign)
            || matches!(
                sign,
                '\'' | '’' | '‘' | 'ʼ' | '`' | '´' | '\u{300}'..='\u{36f}'
            )
        {
            at += 1;
            continue;
        }
        if begins && sign == '>' {
            quoted = true;
            at += 1;
            continue;
        }
        let first = begins;
        begins = false;
        let fresh = at == 0
            || chars[at - 1].is_whitespace()
            || matches!(chars[at - 1], '<' | '>' | '"' | '|' | ',' | ';' | '(' | ':');
        if fresh {
            if let Some(end) = address(chars, at) {
                tokens.push(token(
                    Kind::Address,
                    String::new(),
                    ' ',
                    at,
                    end,
                    false,
                    glued,
                    quoted,
                ));
                (at, glued) = (end, true);
                continue;
            }
        }
        if digit(sign).is_some() {
            let start = at;
            let mut text = String::new();
            while let Some(&sign) = chars.get(at) {
                match digit(sign) {
                    Some(digit) => text.push(digit),
                    None if unseen(sign) => {}
                    None => break,
                }
                at += 1;
            }
            tokens.push(token(
                Kind::Number,
                text,
                ' ',
                start,
                at,
                false,
                glued,
                quoted,
            ));
            glued = true;
            continue;
        }
        if sign.is_alphabetic() {
            let start = at;
            let big = !sign.is_lowercase();
            let mut text = String::new();
            let mut small = false;
            while let Some(&letter) = chars.get(at) {
                let mark = ('\u{300}'..='\u{36f}').contains(&letter);
                if letter.is_alphabetic() || mark {
                    if small && letter.is_uppercase() {
                        break;
                    }
                    small = letter.is_lowercase();
                    words.plain(letter, &mut text);
                } else if !unseen(letter) {
                    break;
                }
                at += 1;
            }
            tokens.push(token(Kind::Word, text, ' ', start, at, big, glued, quoted));
            glued = true;
            continue;
        }
        if matches!(sign, '"' | '“' | '”' | '„' | '«' | '»' | '_') {
            glued = false;
            at += 1;
            continue;
        }
        let plain = match sign {
            '–' | '—' | '−' | '‐' | '‑' => '-',
            '，' | '،' => ',',
            '：' => ':',
            '؟' | '？' => '?',
            '؛' => ';',
            '。' => '.',
            '•' | '·' | '▪' | '◦' => '•',
            other => other,
        };
        let next = chars.get(at + 1).copied();
        if plain == '-' && !first {
            // "check-in" is read like "check in".
            let letters = at > 0
                && chars[at - 1].is_alphabetic()
                && next.is_some_and(|next| next.is_alphabetic());
            if letters {
                glued = false;
                at += 1;
                continue;
            }
        }
        let spaced = next.is_none_or(char::is_whitespace);
        let mark = if first && spaced && matches!(plain, '-' | '*' | '+') {
            '•'
        } else {
            plain
        };
        tokens.push(token(
            Kind::Sign,
            String::new(),
            mark,
            at,
            at + 1,
            false,
            glued,
            quoted,
        ));
        at += 1;
        glued = true;
    }
    tokens
}

/// An amount as people write it.
struct Amount {
    last: usize,
    text: String,
    /// 1.234 can be one thousand or a little more than one.
    unsure: bool,
}

fn plain_amount(whole: &str, rest: &str) -> String {
    let whole = whole.trim_start_matches('0');
    let whole = if whole.is_empty() { "0" } else { whole };
    let rest = rest.trim_end_matches('0');
    if rest.is_empty() {
        whole.to_string()
    } else {
        format!("{whole}.{rest}")
    }
}

/// More groups of digits than this are a list or a code, and no amount.
const MOST_GROUPS: usize = 8;

const PERIODS: [&str; 8] = [
    "nights",
    "days",
    "working days",
    "weeks",
    "months",
    "years",
    "hours",
    "minutes",
];

/// A word without the ending that makes it plural.
pub(super) fn stem(word: &str) -> String {
    let mut stem = word;
    for ending in ["en", "s", "n", "e"] {
        if let Some(short) = stem.strip_suffix(ending) {
            if short.chars().count() >= 4 {
                stem = short;
                break;
            }
        }
    }
    stem.to_string()
}

fn small(text: &str) -> Option<u32> {
    if text.len() > 2 {
        return None;
    }
    text.parse().ok()
}

pub(super) fn clock(minutes: i64) -> String {
    format!("{:02}:{:02}", minutes / 60, minutes % 60)
}

fn day_text(year: Option<i64>, month: u32, day: u32) -> String {
    match year {
        Some(year) => format!("{year:04}-{month:02}-{day:02}"),
        None => format!("{month:02}-{day:02}"),
    }
}

impl Text {
    pub fn read(text: &str) -> Text {
        let words = Words::get();
        let chars: Vec<char> = text.chars().collect();
        let begin = text.trim_start();
        let json = (begin.starts_with('{') || begin.starts_with('['))
            && serde_json::from_str::<serde::de::IgnoredAny>(text).is_ok();
        let tokens = tokens(&chars, json);
        let language = words.language(
            tokens
                .iter()
                .filter(|token| token.kind == Kind::Word)
                .map(|token| token.text.as_str()),
        );
        let plain: Vec<Option<&str>> = tokens
            .iter()
            .map(|token| (token.kind == Kind::Word).then_some(token.text.as_str()))
            .collect();
        let find = |phrases| Marks::find(phrases, &plain, language);
        let (topics, things, signs) =
            (find(&words.topics), find(&words.things), find(&words.signs));
        let (units, money, days) = (
            find(&words.units),
            find(&words.currencies),
            find(&words.days),
        );
        let backs = find(&words.backs);
        let hard = vec![false; tokens.len()];
        let mut read = Text {
            chars,
            tokens,
            language,
            json,
            topics,
            things,
            signs,
            units,
            money,
            days,
            hard,
            day_first: None,
        };
        read.day_first = read.order();
        read.money_back(&backs);
        read
    }

    /// Whether a sentence, or a cell, ends at this token.
    fn ends(&self, at: usize) -> bool {
        let Some(token) = self.token(at) else {
            return true;
        };
        // Not the sign inside `40.50`.
        token.kind == Kind::Sign
            && ".!?;:|\t".contains(token.sign)
            && self.after(at, &['.', ':']).is_none()
    }

    /// An amount of money goes back in many ways: `40 € zurück`, `EUR 40 terug`,
    /// `nous vous rendons 40 €`. Setting it aside (`wir legen 40 € zurück`) is
    /// none.
    fn money_back(&mut self, backs: &Marks) {
        let all: Vec<Hit> = (backs.hits.iter())
            .filter(|hit| matches!(hit.name, "back" | "returns"))
            .copied()
            .collect();
        if all.is_empty() {
            return;
        }
        let mut prices = self.values();
        prices.retain(|one| one.base == Base::Price);
        let (mut gone, mut added): (Vec<Hit>, Vec<Hit>) = (Vec::new(), Vec::new());
        for hit in all {
            let mut from = hit.from;
            while from > 0 && hit.from - from < MOST_BACK && !self.ends(from - 1) {
                from -= 1;
            }
            let mut to = hit.to + 1;
            while to < self.tokens.len() && to - hit.to < MOST_BACK && !self.ends(to) {
                to += 1;
            }
            // The amount before the word, and else the one behind it.
            let mut inside = prices.iter().filter(|one| one.from >= from && one.to < to);
            let before = inside.clone().rfind(|one| one.to < hit.from);
            let price = before.or_else(|| inside.next());
            let mut is_back = hit.name == "returns";
            if hit.name == "back" {
                // The verb stands before the word, or right behind it.
                let behind = backs.within(hit.to + 1, hit.to + 2);
                let verb = (behind.iter().chain(backs.within(from, hit.from)))
                    .rfind(|one| matches!(one.name, "gives" | "keeps"))
                    .map(|one| one.name);
                if verb == Some("keeps") {
                    let aside = self.topics.within(from, hit.from).iter();
                    gone.extend(aside.filter(|one| one.name == "refund" && one.to == hit.to));
                    continue;
                }
                // `Wir zahlen Ihnen 40 € gern zurück`: the word closes the part.
                let next = self.word(hit.to + 1);
                let closes = next.is_none_or(|next| Words::get().joins(next));
                let comma = |from: usize| (from..hit.from).any(|at| self.sign(at) == Some(','));
                is_back = before.is_some_and(|price| {
                    price.to + 1 == hit.from
                        || (verb == Some("gives") && closes && !comma(price.to + 1))
                });
            }
            let Some(price) = price.filter(|_| is_back) else {
                continue;
            };
            let known = (self.topics.within(from, hit.to + 1).iter())
                .any(|one| one.name == "refund" && one.to >= hit.from);
            if !known {
                added.push(Hit {
                    from: price.from.min(hit.from),
                    to: price.to.max(hit.to),
                    name: "refund",
                });
            }
        }
        if gone.is_empty() && added.is_empty() {
            return;
        }
        let mut hits: Vec<Hit> = (self.topics.hits.iter())
            .filter(|hit| !gone.contains(hit))
            .copied()
            .collect();
        hits.append(&mut added);
        self.topics.replace(hits);
    }

    pub fn token(&self, at: usize) -> Option<&Token> {
        let token = self.tokens.get(at)?;
        (token.kind != Kind::Break && !self.hard[at]).then_some(token)
    }

    pub fn word(&self, at: usize) -> Option<&str> {
        let token = self.token(at)?;
        (token.kind == Kind::Word).then_some(token.text.as_str())
    }

    pub fn sign(&self, at: usize) -> Option<char> {
        let token = self.token(at)?;
        (token.kind == Kind::Sign).then_some(token.sign)
    }

    fn digits(&self, at: usize) -> Option<&str> {
        let token = self.token(at)?;
        (token.kind == Kind::Number).then_some(token.text.as_str())
    }

    fn glued(&self, at: usize) -> bool {
        self.token(at).is_some_and(|token| token.glued)
    }

    /// Digits directly after a sign that is glued to both sides.
    fn after(&self, at: usize, signs: &[char]) -> Option<(char, &str)> {
        let sign = self.sign(at)?;
        if !signs.contains(&sign) || !self.glued(at) || !self.glued(at + 1) {
            return None;
        }
        Some((sign, self.digits(at + 1)?))
    }

    /// How this text writes days and months with numbers.
    fn order(&self) -> Option<bool> {
        if matches!(self.language, Some("fr" | "nl" | "de" | "es")) {
            return Some(true);
        }
        let (mut day, mut month) = (false, false);
        for at in 0..self.tokens.len() {
            let Some(first) = self.digits(at).and_then(small) else {
                continue;
            };
            let Some((sign, second)) = self.after(at + 1, &['/', '-']) else {
                continue;
            };
            if self.after(at + 3, &[sign]).is_none() {
                continue;
            }
            let Some(second) = small(second) else {
                continue;
            };
            day |= (13..=31).contains(&first) && (1..=12).contains(&second);
            month |= (13..=31).contains(&second) && (1..=12).contains(&first);
        }
        match (day, month) {
            (true, false) => Some(true),
            (false, true) => Some(false),
            _ => None,
        }
    }

    fn amount(&self, at: usize) -> Option<Amount> {
        let first = self.digits(at)?;
        let mut groups = vec![first];
        let mut signs = Vec::new();
        let mut last = at;
        while let Some((sign, digits)) = self.after(last + 1, &['.', ',']) {
            signs.push(sign);
            groups.push(digits);
            last += 2;
            if groups.len() > MOST_GROUPS {
                return None;
            }
        }
        let thousands = |groups: &[&str]| {
            (1..=3).contains(&groups[0].len())
                && !groups[0].starts_with('0')
                && groups[1..].iter().all(|group| group.len() == 3)
        };
        if signs.is_empty() {
            // 1 234,50 € and 1'234
            let mut end = at;
            let mut more = vec![first];
            while let Some(digits) = self.digits(end + 1).filter(|digits| digits.len() == 3) {
                let between = self.tokens[end + 1].start - self.tokens[end].end;
                if between != 1 {
                    break;
                }
                more.push(digits);
                end += 1;
                if more.len() > MOST_GROUPS {
                    return None;
                }
            }
            if end > at && thousands(&more) {
                let space = self.chars[self.tokens[at].end];
                let cents = self.after(end + 1, &[',', '.']);
                let after = if cents.is_some() { end + 3 } else { end + 1 };
                if space != ' ' || self.currency(after).is_some() {
                    let rest = cents.map(|(_, cents)| cents).unwrap_or_default();
                    return Some(Amount {
                        last: after - 1,
                        text: plain_amount(&more.concat(), rest),
                        unsure: false,
                    });
                }
            }
            return Some(Amount {
                last,
                text: plain_amount(first, ""),
                unsure: false,
            });
        }
        let whole = &groups[..groups.len() - 1];
        let rest = groups[groups.len() - 1];
        let same = signs.iter().all(|sign| *sign == signs[0]);
        if same && thousands(&groups) {
            return Some(Amount {
                last,
                text: plain_amount(&groups.concat(), ""),
                unsure: signs.len() == 1,
            });
        }
        let before = &signs[..signs.len() - 1];
        let good = signs.len() == 1
            || (before.iter().all(|sign| *sign == signs[0])
                && signs[signs.len() - 1] != signs[0]
                && thousands(whole));
        Some(Amount {
            last,
            text: if good {
                plain_amount(&whole.concat(), rest)
            } else {
                String::new()
            },
            unsure: false,
        })
    }

    /// The currency that begins here, and the last token of it.
    fn currency(&self, at: usize) -> Option<(String, usize)> {
        let unit = match self.sign(at) {
            Some('€') => "EUR",
            Some('£') => "GBP",
            Some('$') => "$",
            Some('¥') => "JPY",
            _ => {
                let hit = self.money.any_at(at).filter(|hit| hit.name != "%")?;
                self.word(at)?;
                return Some((hit.name.to_string(), hit.to));
            }
        };
        Some((unit.to_string(), at))
    }

    /// The currency that ends right before this token.
    fn currency_before(&self, at: usize) -> Option<(String, usize)> {
        let before = at.checked_sub(1)?;
        let (unit, last) = self.currency(before)?;
        if last != before {
            return None;
        }
        let american = before
            .checked_sub(1)
            .filter(|_| unit == "$" && self.glued(before))
            .and_then(|at| self.word(at).map(|word| (word, at)));
        match american {
            Some(("us", at)) => Some(("USD".into(), at)),
            _ => Some((unit, before)),
        }
    }

    fn percent(&self, at: usize) -> Option<usize> {
        if self.sign(at) == Some('%') {
            return Some(at);
        }
        self.word(at)?;
        self.money.at(at, "%").map(|hit| hit.to)
    }

    fn day_of(&self, sign: char, first: u32, second: u32) -> Option<Value> {
        let day = |day: u32, month: u32| (1..=31).contains(&day) && (1..=12).contains(&month);
        let (as_day, as_month) = (day(first, second), day(second, first));
        let value = |month, day, other| Value {
            month,
            day,
            other,
            unsure: if other.is_some() { "ambiguousDate" } else { "" },
            ..Value::default()
        };
        match (as_day, as_month) {
            (true, true) if first != second && sign != '.' => match self.day_first {
                Some(true) => Some(value(second, first, None)),
                Some(false) => Some(value(first, second, None)),
                None => Some(value(second, first, Some((first, second)))),
            },
            (true, _) => Some(value(second, first, None)),
            (false, true) if sign != '.' => Some(value(first, second, None)),
            _ => None,
        }
    }

    fn worth_of_day(&self, mut value: Value, year: Option<i64>, from: usize, to: usize) -> Worth {
        value.year = year;
        value.text = day_text(year, value.month, value.day);
        if let Some((month, day)) = value.other {
            value.text = format!("{} / {}", value.text, day_text(year, month, day));
        }
        Worth::new(Base::Date, value, from, to)
    }

    fn year(&self, at: usize) -> Option<i64> {
        let digits = self.digits(at).filter(|digits| digits.len() == 4)?;
        let year: i64 = digits.parse().ok()?;
        (1900..=2199).contains(&year).then_some(year)
    }

    fn date(&self, at: usize) -> Option<Worth> {
        let first = self.digits(at)?;
        if first.len() == 4 {
            let year = self.year(at)?;
            let (sign, month) = self.after(at + 1, &['-', '/', '.'])?;
            let (_, day) = self.after(at + 3, &[sign])?;
            let (month, day) = (small(month)?, small(day)?);
            if !(1..=12).contains(&month) || !(1..=31).contains(&day) {
                return None;
            }
            let value = Value {
                month,
                day,
                ..Value::default()
            };
            return Some(self.worth_of_day(value, Some(year), at, at + 4));
        }
        let day = small(first).filter(|day| (1..=31).contains(day))?;
        if let Some((sign, second)) = self.after(at + 1, &['.', '/', '-']) {
            let second = small(second)?;
            if let Some((_, year)) = self.after(at + 3, &[sign]) {
                if self.after(at + 5, &['.', '/', '-']).is_some() {
                    return None;
                }
                let year = match year.len() {
                    4 => self.year(at + 4)?,
                    2 => 2000 + i64::from(small(year)?),
                    _ => return None,
                };
                let value = self.day_of(sign, day, second)?;
                return Some(self.worth_of_day(value, Some(year), at, at + 4));
            }
            let closed = self.sign(at + 3) == Some(sign) && self.glued(at + 3);
            if sign == '.' {
                // 11.05. with its last point; without it this can be a price.
                if !closed {
                    return None;
                }
                let value = self.day_of(sign, day, second)?;
                return Some(self.worth_of_day(value, None, at, at + 3));
            }
            if sign == '-' || closed || (day == 24 && second == 7) {
                return None;
            }
            let long = first.starts_with('0') || day >= 10 || second >= 10;
            let led = at > 0
                && self
                    .word(at - 1)
                    .is_some_and(|word| Words::get().steps_over(word));
            if !long && !led {
                return None;
            }
            let value = self.day_of(sign, day, second)?;
            return Some(self.worth_of_day(value, None, at, at + 2));
        }
        // 11 May, 11th of May, 1er mai, 11. Mai
        let mut next = self.past_day(at);
        if matches!(self.word(next), Some("of" | "de" | "du")) {
            next += 1;
        }
        let month = Words::get().month(self.word(next)?)?;
        let (year, to) = self.year_after(next);
        let value = Value {
            month,
            day,
            ..Value::default()
        };
        Some(self.worth_of_day(value, year, at, to))
    }

    /// The token after a day: past "th", "er" and the point of "11.".
    fn past_day(&self, at: usize) -> usize {
        let mut next = at + 1;
        let ending = matches!(
            self.word(next),
            Some("th" | "st" | "nd" | "rd" | "er" | "e" | "ste")
        );
        if ending && self.glued(next) {
            next += 1;
        }
        if self.sign(next) == Some('.') && self.glued(next) {
            next += 1;
        }
        next
    }

    fn year_after(&self, month: usize) -> (Option<i64>, usize) {
        for skip in 1..=3 {
            if let Some(year) = self.year(month + skip) {
                return (Some(year), month + skip);
            }
            if !matches!(self.sign(month + skip), Some('.' | ',')) {
                break;
            }
        }
        (None, month)
    }

    /// May 11, 2027
    fn month_first(&self, at: usize) -> Option<Worth> {
        let month = Words::get().month(self.word(at)?)?;
        let day = small(self.digits(at + 1)?).filter(|day| (1..=31).contains(day))?;
        let next = self.past_day(at + 1);
        let end = next - 1;
        let value_goes_on = self.after(at + 2, &[':', '.', ',']).is_some()
            || self.percent(at + 2).is_some()
            || self.currency(at + 2).is_some()
            || self.units.any_at(at + 2).is_some()
            || self
                .word(at + 2)
                .is_some_and(|word| Words::get().month(word).is_some());
        if value_goes_on {
            return None;
        }
        let to = if self.sign(end) == Some('.') {
            end - 1
        } else {
            end
        };
        let (year, last) = self.year_after(to);
        let value = Value {
            month,
            day,
            ..Value::default()
        };
        Some(self.worth_of_day(value, year, at, last))
    }

    /// "am" or "pm" here, and the last token of it.
    fn half_day(&self, at: usize) -> Option<(bool, usize)> {
        let word = self.word(at)?;
        if word == "pm" || (word == "am" && self.language != Some("de")) {
            return Some((word == "pm", at));
        }
        let dotted = matches!(word, "a" | "p")
            && self.sign(at + 1) == Some('.')
            && self.glued(at + 1)
            && self.word(at + 2) == Some("m")
            && self.glued(at + 2);
        if !dotted {
            return None;
        }
        let closed = self.sign(at + 3) == Some('.') && self.glued(at + 3);
        Some((word == "p", if closed { at + 3 } else { at + 2 }))
    }

    /// "in the afternoon" or "de la tarde" for this hour, and the last token of it.
    fn part_of_day(&self, at: usize, hour: i64) -> Option<(bool, usize)> {
        if let Some(early) = self.signs.at(at, "early") {
            return Some((false, early.to));
        }
        if let Some(late) = self.signs.at(at, "late") {
            return Some((true, late.to));
        }
        // Two at night is after midnight, and ten is before it.
        let night = self.signs.at(at, "night")?;
        Some((hour >= 6, night.to))
    }

    fn hour_word(&self, at: usize) -> Option<usize> {
        if self.word(at)? == "h" {
            return Some(at);
        }
        self.signs.at(at, "hour").map(|hit| hit.to)
    }

    fn time(&self, at: usize) -> Option<Worth> {
        let first = self.digits(at)?;
        let hour = i64::from(small(first).filter(|hour| *hour <= 24)?);
        let mut minute = 0;
        let mut to = at;
        let mut clear = false;
        let mut zone = false;
        let mut half = (1..=12).contains(&hour) && !first.starts_with('0');
        let minutes = |digits: &str| {
            small(digits)
                .filter(|minute| digits.len() == 2 && *minute < 60)
                .map(i64::from)
        };
        if let Some(minute_of) = self
            .after(at + 1, &[':'])
            .and_then(|(_, digits)| minutes(digits))
        {
            (minute, to, clear) = (minute_of, at + 2, true);
            while let Some((_, digits)) = self.after(to + 1, &[':', '.']) {
                if digits.len() == 1 || to > at + 6 {
                    break;
                }
                to += 2;
            }
            if self.word(to + 1) == Some("z") && self.glued(to + 1) {
                (zone, to) = (true, to + 1);
            } else if let Some((_, hours)) = self.after(to + 1, &['+', '-']) {
                // 2027-05-11T15:00+02:00, and not 15:00-20:00.
                let zoned = at > 0 && self.word(at - 1) == Some("t") && self.glued(at);
                if zoned && hours.len() == 2 && self.after(to + 3, &[':']).is_some() {
                    to += 4;
                    half = false;
                }
            }
        } else if let Some(minute_of) = self
            .after(at + 1, &['.'])
            .and_then(|(_, digits)| minutes(digits))
        {
            // 15.00 uur, um 15.00
            let led = self.signs.before(at, "at").is_some();
            let priced = self.currency(at + 3).is_some() || self.percent(at + 3).is_some();
            let marked = self.hour_word(at + 3).is_some() || self.half_day(at + 3).is_some();
            if !marked && (!led || priced) {
                return None;
            }
            (minute, to, clear) = (minute_of, at + 2, true);
        }
        if let Some((late, last)) = self.half_day(to + 1) {
            if hour > 12 {
                return None;
            }
            let hour = hour % 12 + if late { 12 } else { 0 };
            return Some(self.worth_of_time(hour * 60 + minute, false, zone, at, last));
        }
        if let Some(last) = self.hour_word(to + 1) {
            if !clear
                && self.signs.before(at, "within").is_some()
                && self.word(at - 1) != Some("de")
            {
                return None;
            }
            to = last;
            if !clear {
                let glued = self.word(last) == Some("h") && self.glued(last + 1);
                let digits = self.digits(last + 1).and_then(minutes);
                let counts = self.units.any_at(last + 2).is_some();
                if let Some(minute_of) = digits.filter(|_| glued || !counts) {
                    (minute, to) = (minute_of, last + 1);
                }
            }
            clear = true;
        }
        // Twelve is noon for one and midnight for another, so it stays open.
        let part = if half && hour != 12 {
            self.part_of_day(to + 1, hour)
        } else {
            None
        };
        if let Some((late, last)) = part {
            let led = |name: &str| self.signs.before(at, name).is_some();
            if clear || led("at") || led("to") {
                let hour = hour + if late { 12 } else { 0 };
                return Some(self.worth_of_time(hour * 60 + minute, false, zone, at, last));
            }
        }
        clear.then(|| self.worth_of_time(hour * 60 + minute, half, zone, at, to))
    }

    fn worth_of_time(&self, minutes: i64, half: bool, zone: bool, from: usize, to: usize) -> Worth {
        let minutes = minutes % (24 * 60);
        let value = Value {
            text: clock(minutes),
            minutes,
            half,
            unsure: if zone { "zone" } else { "" },
            ..Value::default()
        };
        Worth::new(Base::Time, value, from, to)
    }

    /// The token after "-", "to" or "and" that leads to the end of a range.
    fn joined(&self, at: usize, paired: bool) -> Option<usize> {
        if self.sign(at) == Some('-') {
            return Some(at + 1);
        }
        self.word(at)?;
        let hit = self.signs.at(at, "to")?;
        let and = self.signs.at(at, "and").is_some();
        (!and || paired).then_some(hit.to + 1)
    }

    /// The first part of "11 to 14 May", "15-18 Uhr" or "3-5 days".
    fn open_range(&self, at: usize, paired: bool) -> Option<Worth> {
        let first = self.digits(at)?;
        let number = small(first)?;
        let past = self.past_day(at);
        if let Some(date) = self.joined(past, paired).and_then(|next| self.date(next)) {
            if (1..=31).contains(&number) && date.value.other.is_none() {
                let value = Value {
                    month: date.value.month,
                    day: number,
                    ..Value::default()
                };
                return Some(self.worth_of_day(value, date.value.year, at, at));
            }
        }
        let next = self.joined(at + 1, paired)?;
        let time = self.time(next)?;
        let hour = i64::from(number);
        if hour > 24 {
            return None;
        }
        let said = self.digits(next).and_then(small).unwrap_or(24);
        let late = time.value.minutes >= 12 * 60 && (said < 12 || self.half_day(time.to).is_some());
        let twelve = time.value.minutes / 60 % 12;
        let hour = if late && hour < 12 && hour < if twelve == 0 { 12 } else { twelve } {
            hour + 12
        } else {
            hour
        };
        Some(self.worth_of_time(hour * 60, time.value.half, false, at, at))
    }

    fn price(&self, at: usize) -> Option<Worth> {
        let amount = self.amount(at).filter(|amount| !amount.text.is_empty())?;
        let mut to = amount.last;
        // 120,-
        if self.sign(to + 1) == Some(',') && self.sign(to + 2) == Some('-') && self.glued(to + 2) {
            to += 2;
        }
        let (unit, from, to) = if let Some((unit, last)) = self.currency(to + 1) {
            (unit, at, last)
        } else if let Some((unit, first)) = self.currency_before(at) {
            (unit, first, to)
        } else {
            return None;
        };
        let value = Value {
            text: amount.text,
            unit,
            ..Value::default()
        };
        let mut worth = Worth::new(Base::Price, value, from, to);
        worth.below = self.is_below(from);
        self.add_per(&mut worth);
        Some(worth)
    }

    /// "per person and night" after a price.
    fn add_per(&self, worth: &mut Worth) {
        let mut at = worth.to + 1;
        loop {
            let led = if self.sign(at) == Some('/') {
                at + 1
            } else if let Some(hit) = self.signs.at(at, "per") {
                hit.to + 1
            } else if !worth.per.is_empty() && self.signs.at(at, "and").is_some() {
                at + 1
            } else {
                at
            };
            let hit = self.units.any_at(led).filter(|_| self.word(led).is_some());
            match hit {
                Some(hit) if led > at => {
                    worth.per.push(hit.name.to_string());
                    worth.to = hit.to;
                    at = hit.to + 1;
                }
                _ => break,
            }
        }
        if worth.per.is_empty() && self.word(at) == Some("each") {
            worth.per.push("each".into());
            worth.to = at;
        }
        worth.per.sort();
        worth.per.dedup();
    }

    fn counted(&self, unit: &str, text: String, unsure: bool, from: usize, to: usize) -> Worth {
        let base = if PERIODS.contains(&unit) {
            Base::Period
        } else {
            Base::Quantity
        };
        let value = Value {
            text,
            unit: unit.to_string(),
            unsure: if unsure { "number" } else { "" },
            ..Value::default()
        };
        Worth::new(base, value, from, to)
    }

    /// Whether this is an amount below zero: "Balance: -50", "is -€50". The dash of
    /// a list, of a range or between two words is none.
    fn is_below(&self, from: usize) -> bool {
        let (Some(dash), Some(before)) = (from.checked_sub(1), from.checked_sub(2)) else {
            return false;
        };
        if self.sign(dash) != Some('-') || !self.glued(from) {
            return false;
        }
        match self.sign(before) {
            Some(':' | '=' | '|') => true,
            Some(',' | ';') => self.glued(dash),
            Some(_) => false,
            None => {
                self.word(before).is_some_and(|word| LEADS.contains(&word)) && !self.glued(dash)
            }
        }
    }

    /// "free" or "available", which can stand between a number and its noun.
    fn is_offered(&self, at: usize) -> bool {
        let all = self.signs.within(at, at + 1);
        let is_one = |hit: &Hit| matches!(hit.name, "free" | "available");
        !all.is_empty() && all.iter().all(is_one)
    }

    /// The unit that begins here, past one word such as "double" or "free".
    fn unit(&self, at: usize) -> Option<(String, usize)> {
        for skip in 0..2 {
            let word = self.word(at + skip)?;
            if let Some(hit) = self.units.any_at(at + skip) {
                return Some((hit.name.to_string(), hit.to));
            }
            let is_sign = self.signs.any_at(at + skip).is_some();
            let plain = (!is_sign || self.is_offered(at + skip))
                && self.topics.any_at(at + skip).is_none()
                && Words::get().month(word).is_none()
                && word.len() > 2;
            if !plain || self.glued(at + skip) {
                return None;
            }
        }
        None
    }

    fn period(&self, at: usize) -> Option<Worth> {
        let amount = self.amount(at).filter(|amount| !amount.text.is_empty())?;
        let mut next = amount.last + 1;
        let mut text = amount.text;
        if let Some(second) = self.joined(next, false) {
            if let Some(second) = self.amount(second).filter(|amount| !amount.text.is_empty()) {
                if self.unit(second.last + 1).is_some() || self.hour_word(second.last + 1).is_some()
                {
                    text = format!("{text}-{}", second.text);
                    next = second.last + 1;
                }
            }
        }
        if let Some((unit, to)) = self.unit(next) {
            return Some(self.counted(&unit, text, amount.unsure, at, to));
        }
        // "within 24 h" is no time of the day.
        let to = self.hour_word(next)?;
        Some(self.counted("hours", text, amount.unsure, at, to))
    }

    /// "two nights"
    fn in_words(&self, at: usize) -> Option<Worth> {
        let word = self.word(at)?;
        let number = Words::get().number(word)?;
        let (unit, to) = self.unit(at + 1)?;
        // "ein Zimmer" is mostly "a room".
        if number == 1 && word != "one" && unit != "nights" {
            return None;
        }
        Some(self.counted(&unit, number.to_string(), false, at, to))
    }

    /// The word before says that the number is a name: "room 20".
    fn is_a_name(&self, at: usize) -> bool {
        let Some(before) = at.checked_sub(1) else {
            return false;
        };
        if self.glued(at) && self.word(before).is_some() {
            return true;
        }
        match self.sign(before) {
            Some('#') => return true,
            Some('.') if self.signs.before(before, "id").is_some() => return true,
            _ => {}
        }
        self.signs.before(at, "id").is_some()
    }

    fn thing(&self, at: usize) -> Option<Worth> {
        let amount = self.amount(at).filter(|amount| !amount.text.is_empty())?;
        let mut next = amount.last + 1;
        // "5 available seats"
        if self.is_offered(next) && self.things.any_at(next + 1).is_some() {
            next += 1;
        }
        let word = self.word(next)?;
        if self.glued(next) || amount.text.len() > 4 {
            return None;
        }
        if let Some(hit) = self.things.any_at(next) {
            return Some(self.counted(hit.name, amount.text, amount.unsure, at, hit.to));
        }
        let token = self.token(next)?;
        let known = self.signs.any_at(next).is_some()
            || self.topics.any_at(next).is_some()
            || Words::get().ignores(word)
            || Words::get().month(word).is_some()
            || Words::get().weekday(word).is_some();
        let named = token.big && self.language != Some("de");
        if known || named || word.chars().count() < 4 {
            return None;
        }
        Some(self.counted(&stem(word), amount.text, amount.unsure, at, next))
    }

    fn worth(&self, at: usize, paired: bool) -> Option<Worth> {
        let token = self.token(at)?;
        match token.kind {
            Kind::Number => {
                let id = self.is_a_name(at);
                let date_before = at > 1
                    && self.word(at - 1) == Some("t")
                    && self.tokens[at - 2].kind == Kind::Number;
                if id && self.glued(at) && self.word(at - 1).is_some() && !date_before {
                    return None;
                }
                if let Some(found) = self
                    .date(at)
                    .or_else(|| self.time(at))
                    .or_else(|| self.open_range(at, paired))
                {
                    return Some(found);
                }
                let amount = self.amount(at)?;
                if let Some(to) = self.percent(amount.last + 1) {
                    if amount.text.is_empty() {
                        return None;
                    }
                    let value = Value {
                        text: amount.text,
                        unit: "%".into(),
                        ..Value::default()
                    };
                    let mut worth = Worth::new(Base::Percent, value, at, to);
                    if at > 0 && self.sign(at - 1) == Some('-') && self.glued(at) {
                        worth.minus = at < 2 || self.tokens[at - 2].kind != Kind::Number;
                    }
                    return Some(worth);
                }
                if let Some(price) = self.price(at) {
                    return Some(price);
                }
                if id {
                    return None;
                }
                if let Some(found) = self.period(at).or_else(|| self.loose(at)) {
                    return Some(found);
                }
                if let Some(found) = self.thing(at) {
                    return Some(found);
                }
                let value = Value {
                    text: amount.text,
                    ..Value::default()
                };
                if value.text.is_empty() {
                    return None;
                }
                let mut bare = Worth::new(Base::Bare, value, at, amount.last);
                bare.below = self.is_below(at);
                Some(bare)
            }
            Kind::Word => self.worth_in_words(at),
            _ => None,
        }
    }

    fn worth_in_words(&self, at: usize) -> Option<Worth> {
        if let Some(found) = self.month_first(at).or_else(|| self.in_words(at)) {
            return Some(found);
        }
        for (name, minutes) in [("noon", 12 * 60), ("midnight", 0)] {
            if let Some(hit) = self.signs.at(at, name) {
                return Some(self.worth_of_time(minutes, false, false, at, hit.to));
            }
        }
        if let Some(hit) = self.signs.at(at, "half") {
            let next = hit.to + 1;
            let hour = self
                .digits(next)
                .and_then(small)
                .filter(|hour| (1..=12).contains(hour))
                .or_else(|| {
                    self.word(next)
                        .and_then(|word| Words::get().number(word).map(|n| n as u32))
                });
            let hour = hour.filter(|_| self.unit(next + 1).is_none())?;
            let value = Value {
                text: format!("half {hour}"),
                minutes: -1,
                unsure: "halfday",
                ..Value::default()
            };
            let to = self.hour_word(next + 1).unwrap_or(next);
            return Some(Worth::new(Base::Time, value, at, to));
        }
        let day = Words::get().weekday(self.word(at)?).map(|day| {
            let name = [
                "Monday",
                "Tuesday",
                "Wednesday",
                "Thursday",
                "Friday",
                "Saturday",
                "Sunday",
            ]
            .get(day)
            .unwrap_or(&"");
            (name.to_string(), at)
        });
        let morning = self.signs.within(at.saturating_sub(3), at + 1);
        if morning
            .iter()
            .any(|hit| hit.name == "morning" && hit.to >= at)
        {
            return None;
        }
        let (text, to) = day.or_else(|| {
            self.days
                .any_at(at)
                .map(|hit| (hit.name.to_string(), hit.to))
        })?;
        let value = Value {
            text,
            unsure: "relative",
            ..Value::default()
        };
        let mut worth = Worth::new(Base::Date, value, at, to);
        worth.loose = true;
        Some(worth)
    }

    /// "at 10"
    fn loose(&self, at: usize) -> Option<Worth> {
        let hour = small(self.digits(at)?).filter(|hour| (1..=24).contains(hour))?;
        self.signs.before(at, "at")?;
        let ended = match self.token(at + 1) {
            None => true,
            Some(token) => match token.kind {
                Kind::Word => !token.big && self.things.any_at(at + 1).is_none(),
                Kind::Sign => !token.glued || !matches!(token.sign, '/' | '-' | '%'),
                _ => false,
            },
        };
        if !ended || self.after(at + 1, &['.', ',', ':', '/', '-']).is_some() {
            return None;
        }
        let mut worth = self.worth_of_time(i64::from(hour) * 60, hour <= 12, false, at, at);
        worth.loose = true;
        worth.value.unsure = "halfday";
        Some(worth)
    }

    /// The words before a value: "until", "from", "around".
    fn lead(&self, worth: &mut Worth) {
        let mut at = worth.from;
        for _ in 0..5 {
            let Some(before) = at.checked_sub(1).and_then(|before| self.word(before)) else {
                break;
            };
            if let Some(hit) = self.signs.before(at, "approx") {
                worth.approx = true;
                at = hit.from;
                continue;
            }
            // "voor 11 mei" is "for 11 May" as well.
            let vague = matches!(before, "van" | "von" | "vom" | "de" | "du")
                || (worth.base == Base::Date && matches!(before, "voor" | "des" | "from"));
            let mut bound = None;
            for (name, found) in [
                ("from", Bound::From),
                ("until", Bound::Until),
                ("after", Bound::From),
            ] {
                if let Some(hit) = self.signs.before(at, name).filter(|_| !vague) {
                    bound.get_or_insert((hit, found));
                }
            }
            if let Some((hit, found)) = bound {
                worth.bound = found;
                worth.strict = matches!(
                    self.word(hit.from),
                    Some(
                        "before"
                            | "avant"
                            | "voor"
                            | "vor"
                            | "until"
                            | "till"
                            | "after"
                            | "apres"
                            | "na"
                            | "nach"
                    )
                );
                break;
            }
            let small = Words::get().steps_over(before) || Words::get().weekday(before).is_some();
            if !small {
                break;
            }
            at -= 1;
        }
        if worth.bound == Bound::None {
            for (name, bound) in [("until", Bound::Until), ("from", Bound::From)] {
                let after = self.signs.at(worth.to + 1, name);
                if let Some(hit) = after.filter(|hit| {
                    matches!(
                        self.word(hit.to),
                        Some("latest" | "tard" | "uiterlijk" | "spatestens" | "onwards")
                    )
                }) {
                    if self.digits(hit.to + 1).is_none() {
                        worth.bound = bound;
                    }
                }
            }
        }
        if self.signs.at(worth.to + 1, "approx").is_some() {
            let next = self.signs.at(worth.to + 1, "approx").map(|hit| hit.to + 1);
            worth.approx |= next.is_some_and(|next| self.digits(next).is_none());
        }
    }

    /// Every value in the text, in its order.
    pub fn values(&self) -> Vec<Worth> {
        let mut found: Vec<Worth> = Vec::new();
        let mut at = 0;
        while at < self.tokens.len() {
            let paired = self.signs.before(at, "from").is_some();
            let Some(mut worth) = self.worth(at, paired) else {
                at += 1;
                continue;
            };
            self.lead(&mut worth);
            let next = worth.to + 1;
            if let Some(last) = found.last_mut() {
                let weekday = last.base == Base::Date
                    && last.loose
                    && worth.base == Base::Date
                    && worth.from <= last.to + 2;
                if weekday {
                    // "Friday 11 May" is one date.
                    if !worth.loose {
                        worth.bound = if worth.bound == Bound::None {
                            last.bound
                        } else {
                            worth.bound
                        };
                    }
                    found.pop();
                } else if last.base == worth.base
                    && matches!(worth.base, Base::Date | Base::Time)
                    && last.to + 1 < worth.from.max(1)
                {
                    let from = last.to + 1;
                    let from = if self.sign(from) == Some('.') {
                        from + 1
                    } else {
                        from
                    };
                    let paired = last.bound == Bound::From;
                    if self
                        .joined(from, paired)
                        .is_some_and(|next| next + 2 >= worth.from)
                    {
                        last.bound = Bound::From;
                        worth.bound = Bound::Until;
                        worth.strict = false;
                        if last.value.year.is_none() && last.value.other.is_none() {
                            if let Some(year) = worth.value.year {
                                last.value.year = Some(year);
                                last.value.text =
                                    day_text(Some(year), last.value.month, last.value.day);
                            }
                        }
                    }
                }
            }
            found.push(worth);
            at = next;
        }
        found
    }
}
