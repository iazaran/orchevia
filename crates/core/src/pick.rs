//! Picking values out of a text by fixed rules (v1.2.0): what stands after a
//! word, between two signs, or in a part of a line. No script and no AI.
//!
//! Nothing is guessed. A value that is missing, that is there twice or that is
//! not what it should be is named in `problems`, and a condition can stop
//! there. `src/lib/pick.ts` is the TypeScript twin; `src/test/pick.json` pins
//! both.

use crate::claims::Shown;
use crate::data::{look_up, Value};
use crate::values::{self, DayOrder, Decimal, Decimals, Money, Style};
use serde::{Deserialize, Serialize};
use std::collections::HashSet;

pub const MAX_VALUES: usize = 30;
/// Where a condition finds what is wrong. Empty when all values are clear.
pub const PROBLEMS: &str = "problems";
/// The text that an item of a list was.
pub const TEXT: &str = "text";
const MAX_VALUE: usize = 2_000;
const MAX_MORE: usize = 14;

/// The values that a step picks out of a text.
#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Picks {
    pub values: Vec<Pick>,
    /// How the texts write their amounts and dates, when somebody knows it.
    #[serde(skip_serializing_if = "is_default")]
    pub decimals: Decimals,
    #[serde(skip_serializing_if = "is_default")]
    pub dates: DayOrder,
    /// The words that such a text has besides its values. With this list,
    /// everything else in a text is a problem.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub usual: Option<Vec<String>>,
    /// The step fails when something is missing or not clear, so nothing
    /// after it goes on with half a text.
    #[serde(skip_serializing_if = "is_default")]
    pub strict: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Pick {
    pub name: String,
    pub from: Place,
    #[serde(skip_serializing_if = "is_default")]
    pub shape: Shape,
    #[serde(skip_serializing_if = "is_default")]
    pub write: Writing,
    /// Everything that it can be. Another value is a problem.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub known: Vec<String>,
    /// It may be missing.
    #[serde(skip_serializing_if = "is_default")]
    pub optional: bool,
    /// The person chose this field in their own table. When it is not there
    /// any more, that is a problem, also when the value may be missing.
    #[serde(skip_serializing_if = "is_default")]
    pub expected: bool,
    /// Words in front of the value, only when there is one: `, room `.
    #[serde(skip_serializing_if = "String::is_empty")]
    pub lead: String,
}

/// Where a value stands. Numbers count from 1, and from the end below zero.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", tag = "place")]
pub enum Place {
    /// After a word or a label: `Check-in: 15:00`.
    After {
        text: String,
    },
    /// One of the parts between commas or other signs.
    Part {
        number: i32,
        #[serde(default = "comma", skip_serializing_if = "is_comma")]
        by: String,
        #[serde(default = "one", skip_serializing_if = "is_one")]
        line: i32,
    },
    /// Between two texts of one line. An empty one is the end of the line.
    Between {
        #[serde(default, skip_serializing_if = "String::is_empty")]
        after: String,
        #[serde(default, skip_serializing_if = "String::is_empty")]
        before: String,
    },
    Word {
        number: i32,
        #[serde(default = "one", skip_serializing_if = "is_one")]
        line: i32,
    },
    Line {
        number: i32,
    },
    /// A field of an item, such as `customer.name`.
    Field {
        path: String,
    },
    /// The whole text.
    All,
}

impl Default for Place {
    fn default() -> Self {
        Self::After {
            text: String::new(),
        }
    }
}

/// What a value has to be.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Shape {
    #[default]
    Text,
    Number,
    /// An amount with its currency, when it names one: `1250.50 EUR`.
    Money,
    /// The currency of the amounts beside it.
    Currency,
    /// With or without a year.
    Date,
    Time,
    /// Whether something is done, as `yes` or `no`: nothing there is a no, a
    /// date or a tick is a yes. `known` has more words that mean a yes.
    Done,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Writing {
    #[default]
    AsIs,
    /// The first letter large.
    Capital,
    Small,
    Large,
    /// `1250.50`, `2026-12-10` and `15:00`, whatever the text writes.
    Plain,
}

fn is_default<T: Default + PartialEq>(value: &T) -> bool {
    *value == T::default()
}
fn comma() -> String {
    ",".into()
}
fn is_comma(text: &str) -> bool {
    text == ","
}
fn one() -> i32 {
    1
}
fn is_one(number: &i32) -> bool {
    *number == 1
}

// -- Signs -----------------------------------------------------------------------

/// Words with a point behind them that end no sentence.
const SHORT: [&str; 28] = [
    "dr", "mr", "mrs", "ms", "mme", "mlle", "prof", "st", "ste", "nr", "str", "tel", "inc", "ltd",
    "jr", "sr", "ca", "bd", "av", "dhr", "mevr", "hr", "fr", "approx", "sra", "srta", "dra",
    "avda",
];

fn small(sign: char) -> String {
    sign.to_lowercase().to_string()
}

/// The word that ends in front of a place.
fn word_before(chars: &[char], at: usize) -> String {
    let start = chars[..at]
        .iter()
        .rposition(|c| !c.is_alphabetic())
        .map_or(0, |before| before + 1);
    chars[start..at].iter().map(|c| small(*c)).collect()
}

/// The word that starts at a place.
fn word_from(chars: &[char], at: usize) -> String {
    let rest = chars.get(at..).unwrap_or(&[]);
    let word = rest.iter().take_while(|c| c.is_alphabetic());
    word.map(|c| small(*c)).collect()
}

fn is_digit(chars: &[char], at: Option<usize>) -> bool {
    at.and_then(|at| chars.get(at))
        .is_some_and(char::is_ascii_digit)
}

/// The first place from here on that is no space.
fn after_spaces(chars: &[char], mut at: usize) -> usize {
    while chars.get(at).is_some_and(|c| c.is_whitespace()) {
        at += 1;
    }
    at
}

/// A comma that separates: not that of `1.250,50` or of `December 10, 2026`.
fn separates(chars: &[char], at: usize) -> bool {
    if is_digit(chars, at.checked_sub(1)) && is_digit(chars, Some(at + 1)) {
        return false;
    }
    let next = after_spaces(chars, at + 1);
    let year = (next..next + 4).all(|place| is_digit(chars, Some(place)))
        && !is_digit(chars, Some(next + 4));
    if !year || !is_digit(chars, at.checked_sub(1)) {
        return true;
    }
    // Over the day and the space in front of it.
    let day = chars[..at].iter().rposition(|c| !c.is_ascii_digit());
    let month = day.map(|space| word_before(chars, space));
    !month.is_some_and(|word| values::is_month(&word))
}

/// Whether a `.`, `!` or `?` ends a sentence.
fn ends(chars: &[char], at: usize) -> bool {
    if chars.get(at + 1).is_some_and(|c| !c.is_whitespace()) {
        return false;
    }
    let next = after_spaces(chars, at + 1);
    if chars.get(at) == Some(&'.') {
        let before = word_before(chars, at);
        let initial = before.chars().count() == 1;
        if initial || SHORT.contains(&before.as_str()) {
            return false;
        }
        // `8. Mai`
        if is_digit(chars, at.checked_sub(1)) && values::is_month(&word_from(chars, next)) {
            return false;
        }
    }
    !chars.get(next).is_some_and(|c| c.is_lowercase())
}

/// Without spaces, quotes and the stars of Markdown around it.
fn tidy(text: &str) -> String {
    let around =
        |c: char| c.is_whitespace() || matches!(c, '*' | '"' | '“' | '”' | '„' | '«' | '»');
    text.trim_matches(around).to_string()
}

/// A value that stands in a sentence or a list goes as far as this.
fn cut(chars: &[char]) -> String {
    let stops = |at: usize| match chars.get(at) {
        Some(';' | '|' | '\t') => true,
        Some(',') => separates(chars, at),
        Some('.' | '!' | '?') => ends(chars, at),
        _ => false,
    };
    let end = (0..chars.len()).find(|at| stops(*at));
    let end = end.unwrap_or(chars.len());
    tidy(&chars[..end].iter().collect::<String>())
}

/// Lines with something in them.
fn lines(text: &str) -> Vec<Vec<char>> {
    let lines = text.lines().map(str::trim);
    let full = lines.filter(|line| !line.is_empty());
    full.map(|line| line.chars().collect()).collect()
}

/// `1` is the first one and `-1` the last one.
fn at<T>(all: &[T], number: i32) -> Option<&T> {
    let place = usize::try_from(number.unsigned_abs())
        .ok()?
        .checked_sub(1)?;
    if number < 0 {
        all.iter().rev().nth(place)
    } else {
        all.get(place)
    }
}

// -- Finding ---------------------------------------------------------------------

/// What stands after a label. One with a colon counts more than the same word
/// in a sentence.
fn after(text: &str, label: &str) -> Vec<String> {
    let label: Vec<char> = label.trim().chars().collect();
    let lines = lines(text);
    let (mut signed, mut plain) = (Vec::new(), Vec::new());
    if label.is_empty() {
        return plain;
    }
    let joined = |a: Option<&char>, b: Option<&char>| {
        a.is_some_and(|c| c.is_alphanumeric()) && b.is_some_and(|c| c.is_alphanumeric())
    };
    for (row, line) in lines.iter().enumerate() {
        let mut from = 0;
        while from + label.len() <= line.len() {
            let end = from + label.len();
            let same = (label.iter().zip(&line[from..end])).all(|(a, b)| small(*a) == small(*b));
            let before = from.checked_sub(1).and_then(|at| line.get(at));
            let inside = joined(before, line.get(from)) || joined(line.get(end - 1), line.get(end));
            if !same || inside {
                from += 1;
                continue;
            }
            from = end;
            let mut start = end;
            while line
                .get(start)
                .is_some_and(|c| c.is_whitespace() || *c == '*')
            {
                start += 1;
            }
            let sign = matches!(line.get(start), Some(':' | '=' | '：'));
            let dash = matches!(line.get(start), Some('-' | '–' | '—'))
                && line.get(start + 1).is_some_and(|c| c.is_whitespace());
            if sign || dash {
                start += 1;
            }
            let rest = line.get(start..).unwrap_or(&[]);
            let found = match lines.get(row + 1) {
                // The value of `Check-in:` can stand in the next line.
                Some(next) if rest.iter().all(|c| c.is_whitespace() || *c == '*') => cut(next),
                _ => cut(rest),
            };
            if !found.is_empty() {
                if sign { &mut signed } else { &mut plain }.push(found);
            }
        }
    }
    if signed.is_empty() {
        plain
    } else {
        signed
    }
}

/// The words of a line, without the signs around them. `15:00`, `1.250,50`
/// and `ada@example.com` are one word each, and `fix(cart):` is two.
fn words(line: &[char]) -> Vec<String> {
    let near = |at: usize, is: &dyn Fn(char) -> bool| {
        let before = at.checked_sub(1).and_then(|at| line.get(at));
        let next = line.get(at + 1);
        before.is_some_and(|c| is(*c)) && next.is_some_and(|c| is(*c))
    };
    let inside = |at: usize, sign: char| match sign {
        '-' | '_' | '\'' | '’' | '@' | '&' | '+' | '%' | '€' | '$' | '£' => true,
        '.' | '/' => near(at, &char::is_alphanumeric),
        ':' | ',' => near(at, &|c| c.is_ascii_digit()),
        sign => sign.is_alphanumeric(),
    };
    let mut found = Vec::new();
    let mut word = String::new();
    for (at, sign) in line.iter().enumerate() {
        if inside(at, *sign) {
            word.push(*sign);
        } else {
            found.push(std::mem::take(&mut word));
        }
    }
    found.push(word);
    found.retain(|word| word.contains(char::is_alphanumeric));
    found
}

fn parts(line: &[char], by: &str) -> Vec<String> {
    if by != "," {
        let line: String = line.iter().collect();
        return line.split(by).map(tidy).collect();
    }
    let mut found = Vec::new();
    let mut start = 0;
    for place in 0..line.len() {
        if line[place] == ',' && separates(line, place) {
            found.push(cut(&line[start..place]));
            start = place + 1;
        }
    }
    found.push(cut(&line[start..]));
    found
}

/// In the first line that has both.
fn between(text: &str, after: &str, before: &str) -> Option<String> {
    text.lines().map(str::trim).find_map(|line| {
        let start = line.find(after)? + after.len();
        let rest = line.get(start..)?;
        let end = if before.is_empty() {
            rest.len()
        } else {
            rest.find(before)?
        };
        rest.get(..end).map(tidy)
    })
}

/// The field that has to be there and is not. An empty one is there.
fn gone<'a>(item: &Item<'_>, pick: &'a Pick) -> Result<Option<&'a str>, String> {
    let Place::Field { path } = &pick.from else {
        return Ok(None);
    };
    let gone = (pick.expected || !pick.optional)
        && look_up(item.value, path)?.is_none()
        && item.also_called(path).next().is_none();
    Ok(gone.then_some(path.as_str()))
}

fn says_gone(pick: &Pick, path: &str) -> String {
    format!(
        "{} is missing: nothing here is called {}.",
        values::quoted(&pick.name),
        values::quoted(&crate::data::plain_path(path))
    )
}

/// The columns that a table without rows does not have. No row can say so.
pub(crate) fn check_names(head: &Value, picks: &Picks, by_other_names: bool) -> Result<(), String> {
    let item = Item {
        value: head,
        by_other_names,
    };
    let mut problems = Vec::new();
    for pick in &picks.values {
        if let Some(path) = gone(&item, pick)? {
            problems.push(says_gone(pick, path));
        }
    }
    match problems.is_empty() {
        true => Ok(()),
        false => Err(problems.join(" ")),
    }
}

/// Another column that fits and says something else than the one that the
/// settings name: that one is empty, or it says that nothing is done yet.
/// Nobody can tell which one counts.
fn elsewhere(item: &Item<'_>, pick: &Pick, style: Style) -> Result<Option<String>, String> {
    let Place::Field { path } = &pick.from else {
        return Ok(None);
    };
    let Some(own) = look_up(item.value, path)?.map(Found::of) else {
        return Ok(None);
    };
    let is_empty = own.text.is_empty();
    let says = |found: &Found| settle(pick, std::slice::from_ref(found), style);
    let is_yes = |found: &Found| says(found).as_deref() == Ok("yes");
    let mut others = (item.also_called(path))
        .map(|(name, value)| (name, Found::of(value)))
        .filter(|(_, found)| !found.text.is_empty());
    let other = if pick.shape != Shape::Done {
        others.find(|_| is_empty)
    } else if says(&own).as_deref() == Ok("no") {
        // An empty cell already says no. Another word than that does not.
        let differ: Vec<_> = others
            .filter(|(_, found)| is_yes(found) || (is_empty && says(found).as_deref() != Ok("no")))
            .collect();
        let yes = differ.iter().find(|(_, found)| is_yes(found));
        yes.or(differ.first()).cloned()
    } else {
        None
    };
    let name = values::quoted(&pick.name);
    Ok(other.map(|(column, found)| {
        let shown = values::quoted(&found.text);
        if is_empty {
            let own = values::quoted(&crate::data::plain_path(path));
            let column = values::quoted(column);
            format!("{name} is not clear: {own} is empty, and {column} is {shown}.")
        } else {
            let own = values::quoted(&own.text);
            format!("{name} is there more than once: {own} and {shown}.")
        }
    }))
}

/// The amounts of an item get the currency that a field beside them names.
fn name_currency(picked: &mut [(&Pick, String)], problems: &mut Vec<String>) {
    let named =
        |(pick, value): &&(&Pick, String)| pick.shape == Shape::Currency && !value.is_empty();
    let mut all = picked.iter().filter(named);
    let (Some((beside, name)), None) = (all.next(), all.next()) else {
        return;
    };
    let (beside, name) = (values::quoted(&beside.name), name.clone());
    let may = values::currencies(&name);
    for (pick, value) in picked.iter_mut() {
        if pick.shape != Shape::Money || pick.write != Writing::Plain {
            continue;
        }
        let Some(mut money) = values::Money::of_plain(value) else {
            continue;
        };
        if money.currencies.is_empty() {
            money.currencies.clone_from(&may);
        } else {
            money.currencies.retain(|one| may.contains(one));
        }
        if money.currencies.is_empty() && !may.is_empty() {
            problems.push(format!(
                "{} and {beside} name two currencies: {} and {}.",
                values::quoted(&pick.name),
                values::quoted(value),
                values::quoted(&name)
            ));
        } else {
            *value = money.plain();
        }
    }
}

/// What the values are taken from.
struct Item<'a> {
    value: &'a Value,
    /// Whether a column counts under its name in another language too. Only a
    /// workflow with a language of the results reads them.
    by_other_names: bool,
}

impl<'a> Item<'a> {
    /// The other fields that can be the one that a template calls `wanted`:
    /// the column `Klant` for `Customer`.
    fn also_called<'b>(&self, wanted: &'b str) -> impl Iterator<Item = (&'a str, &'a Value)> + 'b
    where
        'a: 'b,
    {
        let fields = match self.value {
            Value::Record(fields) if self.by_other_names => fields.as_slice(),
            _ => &[],
        };
        (fields.iter())
            .filter(move |(name, _)| {
                name.trim() != wanted.trim() && crate::column_names::is_same(wanted, name)
            })
            .map(|(name, value)| (name.as_str(), value))
    }
}

/// What stands in a place.
#[derive(Clone)]
struct Found {
    text: String,
    /// A number in JSON. Its point is one of decimals, whatever the texts beside
    /// it mean with a point.
    is_number: bool,
}

impl Found {
    fn of(value: &Value) -> Self {
        Self {
            text: value.text().trim().to_string(),
            is_number: matches!(value, Value::Number(_)),
        }
    }

    fn amount(&self, style: Style) -> values::Found<Money> {
        if !self.is_number {
            return values::amount(&self.text, style);
        }
        Ok(Decimal::plain(&self.text).map(|amount| Money {
            amount,
            currencies: Vec::new(),
        }))
    }
}

/// Everything that can be the value.
fn find(item: &Item<'_>, place: &Place) -> Result<Vec<Found>, String> {
    let text = item.value.text();
    let whole = Found::of(item.value);
    let one = |text: String| Found {
        is_number: whole.is_number && text == whole.text,
        text,
    };
    let found = match place {
        Place::After { text: label } => {
            return Ok(after(&text, label).into_iter().map(one).collect());
        }
        Place::Part { number, by, line } => {
            let lines = lines(&text);
            at(&lines, *line).and_then(|line| at(&parts(line, by), *number).cloned())
        }
        Place::Between { after, before } => between(&text, after, before),
        Place::Word { number, line } => {
            let lines = lines(&text);
            at(&lines, *line).and_then(|line| at(&words(line), *number).cloned())
        }
        Place::Line { number } => {
            at(&lines(&text), *number).map(|line| tidy(&line.iter().collect::<String>()))
        }
        Place::Field { path } => {
            let own = look_up(item.value, path)?.map(Found::of);
            let found = own.map_or_else(
                // Two that differ are not clear.
                || {
                    let others = item.also_called(path);
                    others.map(|(_, value)| Found::of(value)).collect()
                },
                |own| vec![own],
            );
            return Ok(found
                .into_iter()
                .filter(|one| !one.text.is_empty())
                .collect());
        }
        Place::All => Some(text.trim().to_string()),
    };
    let found = found.filter(|text| !text.is_empty());
    Ok(found.into_iter().map(one).collect())
}

// -- Shapes ----------------------------------------------------------------------

/// The value in one form. `Err`: it is something else, or nobody can tell what.
fn plain(shape: Shape, found: &Found, style: Style) -> Result<Option<String>, String> {
    let text = found.text.as_str();
    let shown = crate::claims::only_value(text);
    match shape {
        Shape::Text => Ok(None),
        Shape::Number => match found.amount(style) {
            Ok(Some(money)) => Ok(Some(money.amount.unmistaken().to_string())),
            Err(unclear) if !unclear.may.is_empty() => Err(unclear.why),
            _ => Err(String::new()),
        },
        Shape::Money => match found.amount(style) {
            Ok(Some(mut money)) => {
                money.amount = money.amount.unmistaken();
                Ok(Some(money.plain()))
            }
            Err(unclear) if !unclear.may.is_empty() => Err(unclear.why),
            _ => Err(String::new()),
        },
        Shape::Currency => match values::currencies(text).as_slice() {
            [] => Err(String::new()),
            may => Ok(Some(values::shown_currency(may))),
        },
        Shape::Date => match values::date(text, style) {
            Ok(Some(day)) => Ok(Some(day.to_string())),
            Err(unclear) if !unclear.may.is_empty() => Err(unclear.why),
            _ if matches!(shown, Some(Shown::Day)) => {
                Err(format!("{} has no year.", values::quoted(text)))
            }
            _ => Err(String::new()),
        },
        Shape::Time => match shown {
            Some(Shown::Time(clock)) => Ok(Some(clock)),
            _ => Err(String::new()),
        },
        Shape::Done => match values::done(text, style) {
            Some(done) => Ok(Some(if done { "yes" } else { "no" }.into())),
            None => Err(String::new()),
        },
    }
}

fn written(pick: &Pick, found: &Found, style: Style) -> Result<String, String> {
    let text = found.text.as_str();
    if pick.shape == Shape::Done {
        let same = |word: &String| values::alike(word) == values::alike(text);
        if pick.known.iter().any(same) {
            return Ok("yes".into());
        }
        return plain(pick.shape, found, style).map(Option::unwrap_or_default);
    }
    let form = plain(pick.shape, found, style);
    if pick.shape != Shape::Text && form.as_ref().is_err_and(String::is_empty) {
        return Err(String::new());
    }
    let mut signs = text.chars();
    Ok(match pick.write {
        Writing::AsIs => text.to_string(),
        Writing::Small => text.to_lowercase(),
        Writing::Large => text.to_uppercase(),
        Writing::Capital => match signs.next() {
            Some(first) => first.to_uppercase().chain(signs).collect(),
            None => String::new(),
        },
        Writing::Plain => form?.unwrap_or_else(|| text.to_string()),
    })
}

/// The value, or what is wrong with it.
fn settle(pick: &Pick, found: &[Found], style: Style) -> Result<String, String> {
    let name = values::quoted(&pick.name);
    let mut fits: Vec<(String, String)> = Vec::new();
    let mut odd: Option<String> = None;
    for one in found {
        match written(pick, one, style) {
            Ok(value) => {
                let key = values::alike(&value);
                if !fits.iter().any(|(known, _)| *known == key) {
                    fits.push((key, value));
                }
            }
            Err(why) if why.is_empty() => {
                let text = values::quoted(&one.text);
                odd.get_or_insert(format!("{name} is not clear: {text}."));
            }
            Err(why) => {
                odd.get_or_insert(format!("{name} is not clear: {why}"));
            }
        }
    }
    match (fits.as_slice(), odd) {
        ([], Some(problem)) => Err(problem),
        ([], None) if pick.shape == Shape::Done => Ok("no".into()),
        ([], None) if pick.optional => Ok(String::new()),
        ([], None) => Err(format!("{name} is missing.")),
        // Of two columns, both count. In a text, a name can stand there by chance.
        ([(_, value)], Some(problem))
            if matches!(pick.from, Place::Field { .. })
                && !(pick.shape == Shape::Done && value == "yes") =>
        {
            Err(problem)
        }
        ([(key, value)], _) => {
            if pick.known.is_empty() || pick.shape == Shape::Done {
                return Ok(value.clone());
            }
            // As the settings write it: a condition compares every sign.
            let same = |known: &&String| values::alike(known) == *key;
            let known = pick.known.iter().find(same).cloned();
            known.ok_or_else(|| format!("{name} has a new value: {}.", values::quoted(value)))
        }
        ([(_, a), (_, b), ..], _) => Err(format!(
            "{name} is there more than once: {} and {}.",
            values::quoted(a),
            values::quoted(b)
        )),
    }
}

/// The values of one item, as the fields of a record. `by_other_names`: a
/// column can also have its name in another language.
pub fn of(
    item: &Value,
    picks: &Picks,
    in_list: bool,
    by_other_names: bool,
) -> Result<Value, String> {
    let style = Style {
        decimals: picks.decimals,
        dates: picks.dates,
    };
    let mut fields = match item {
        Value::Record(fields) => fields.clone(),
        text if in_list => vec![(TEXT.to_string(), text.clone())],
        _ => Vec::new(),
    };
    let mut put = |name: &str, value: String| {
        let value = Value::Text(value);
        match fields.iter_mut().find(|(key, _)| key == name) {
            Some(field) => field.1 = value,
            None => fields.push((name.to_string(), value)),
        }
    };
    let mut problems = Vec::new();
    let mut known: HashSet<String> = HashSet::new();
    let mut picked: Vec<(&Pick, String)> = Vec::new();
    let from = Item {
        value: item,
        by_other_names,
    };
    for pick in &picks.values {
        if let Some(path) = gone(&from, pick)? {
            // A column that has another name now says nothing about its values.
            problems.push(says_gone(pick, path));
            picked.push((pick, String::new()));
            continue;
        }
        if let Some(problem) = elsewhere(&from, pick, style)? {
            problems.push(problem);
            picked.push((pick, String::new()));
            continue;
        }
        let found = find(&from, &pick.from)?;
        for one in &found {
            let words = words_of(&one.text);
            known.extend(words.iter().map(|word| values::alike(word)));
        }
        let value = settle(pick, &found, style).unwrap_or_else(|problem| {
            problems.push(problem);
            String::new()
        });
        picked.push((pick, value));
    }
    name_currency(&mut picked, &mut problems);
    for (pick, value) in picked {
        let value = match value.as_str() {
            "" => value,
            _ => format!("{}{value}", pick.lead),
        };
        put(pick.name.trim(), value.chars().take(MAX_VALUE).collect());
    }
    if let (Some(usual), false) = (&picks.usual, matches!(item, Value::Record(_))) {
        known.extend(usual.iter().map(|word| values::alike(word)));
        if let Some(more) = more_than(&item.text(), &known) {
            problems.push(format!(
                "There is more in the text: {}.",
                values::quoted(&more)
            ));
        }
    }
    let problems = problems.join(" ");
    if picks.strict && !problems.is_empty() {
        return Err(problems);
    }
    put(PROBLEMS, problems);
    Ok(Value::Record(fields))
}

fn words_of(text: &str) -> Vec<String> {
    words(&text.chars().collect::<Vec<_>>())
}

/// The first words in a row that nobody expects.
fn more_than(text: &str, known: &HashSet<String>) -> Option<String> {
    let words = words_of(text);
    let new = |word: &&String| !known.contains(&values::alike(word));
    let more: Vec<&str> = words
        .iter()
        .skip_while(|word| !new(word))
        .take_while(new)
        .take(MAX_MORE)
        .map(String::as_str)
        .collect();
    (!more.is_empty()).then(|| more.join(" "))
}

/// What is missing in the settings. Mirrored by `pickProblems`.
pub fn problems(picks: &Picks) -> Vec<String> {
    let mut found = Vec::new();
    if picks.values.is_empty() {
        found.push("add at least one value.".to_string());
    }
    if picks.values.len() > MAX_VALUES {
        found.push(format!("pick at most {MAX_VALUES} values."));
    }
    let mut names: Vec<&str> = Vec::new();
    for pick in &picks.values {
        let name = pick.name.trim();
        if name.is_empty() {
            found.push("name each value.".into());
            continue;
        }
        let shown = values::quoted(name);
        if name == PROBLEMS || name == TEXT || names.contains(&name) {
            found.push(format!("the name {shown} is taken."));
        } else if name.contains(['.', '{', '}', '[', ']', '\n']) || name.chars().count() > 60 {
            found.push(format!(
                "{shown} cannot be a name. Use letters and numbers."
            ));
        }
        names.push(name);
        let nowhere = match &pick.from {
            Place::After { text } | Place::Field { path: text } => text.trim().is_empty(),
            Place::Part { number, by, line } => *number == 0 || *line == 0 || by.is_empty(),
            Place::Between { after, before } => after.is_empty() && before.is_empty(),
            Place::Word { number, line } => *number == 0 || *line == 0,
            Place::Line { number } => *number == 0,
            Place::All => false,
        };
        if nowhere {
            found.push(format!("say where {shown} stands."));
        }
        if let Place::Field { path } = &pick.from {
            found.extend(crate::data::path_problem(path));
        }
    }
    found
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::data::{fields_of, run, DataChange, DataOp, ReadAs};
    use std::collections::{BTreeMap, HashMap};

    #[derive(Deserialize)]
    struct Fixture {
        cases: Vec<Case>,
        fields: Vec<Fields>,
        problems: Vec<Wrong>,
    }
    #[derive(Deserialize)]
    struct Case {
        name: String,
        text: String,
        picks: Picks,
        values: BTreeMap<String, String>,
        problems: String,
    }
    #[derive(Deserialize)]
    struct Fields {
        name: String,
        text: String,
        found: BTreeMap<String, String>,
    }
    #[derive(Deserialize)]
    struct Wrong {
        name: String,
        picks: Picks,
        says: Vec<String>,
    }

    /// The same cases as in `src/lib/pick.test.ts`.
    #[test]
    fn both_sides_pick_the_same() {
        let fixture: Fixture =
            serde_json::from_str(include_str!("../../../src/test/pick.json")).unwrap();
        for case in fixture.cases {
            let Value::Record(found) =
                of(&Value::Text(case.text), &case.picks, false, false).expect(&case.name)
            else {
                panic!("{}", case.name)
            };
            let found: BTreeMap<_, _> = (found.into_iter())
                .map(|(name, value)| (name, value.text()))
                .collect();
            let mut wanted = case.values;
            wanted.insert(PROBLEMS.into(), case.problems);
            assert_eq!(found, wanted, "{}", case.name);
        }
        for case in fixture.fields {
            let found: BTreeMap<_, _> = fields_of(&case.text).into_iter().collect();
            assert_eq!(found, case.found, "{}", case.name);
        }
        for case in fixture.problems {
            assert_eq!(problems(&case.picks), case.says, "{}", case.name);
        }
    }

    #[test]
    fn it_picks_out_of_each_item_of_a_list() {
        let from = Place::Part {
            number: 2,
            by: ":".into(),
            line: 1,
        };
        let pick = Pick {
            name: "n".into(),
            from,
            ..Pick::default()
        };
        let change = DataChange {
            source: "a: 1\nb: 2".into(),
            read: ReadAs::Lines,
            changes: vec![DataOp::Pick(Picks {
                values: vec![pick],
                ..Picks::default()
            })],
            ..DataChange::default()
        };
        let found = run(&change, &HashMap::new(), &|_| false).unwrap();
        let found: serde_json::Value = serde_json::from_str(&found.text).unwrap();
        assert_eq!(
            found,
            serde_json::json!([
                {"text": "a: 1", "n": "1", "problems": ""},
                {"text": "b: 2", "n": "2", "problems": ""},
            ])
        );
    }
}
