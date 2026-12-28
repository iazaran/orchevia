//! Reading single values that people and documents write: amounts, whole
//! numbers, currencies, dates, yes or no (v1.2.0).
//!
//! Nothing is guessed. A value is read, missing, or [`Unclear`] with the reason
//! in plain words and everything that it can mean. Amounts are exact decimals.
//! `src/lib/values.ts` is the TypeScript twin; `src/test/values.json` pins both.
//!
//! The way in: [`read`] for a value of any [`Kind`], or [`amount`], [`whole`],
//! [`currency`], [`date`] and [`yes_no`] for one of them. [`Value::same`] tells
//! whether two values say the same.

use chrono::{Datelike, NaiveDate};
use serde::{Deserialize, Serialize};
use std::cmp::Ordering;
use std::fmt;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Kind {
    #[default]
    Text,
    /// A whole number.
    Whole,
    Amount,
    /// The short name of a currency, such as EUR.
    Currency,
    Date,
    YesNo,
}

/// The sign in front of the decimals.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Decimals {
    /// Nobody said, so `1,250` is unclear.
    #[default]
    Unknown,
    /// `1.250,50`
    Comma,
    /// `1,250.50`
    Point,
}

/// What stands first in a date such as `03/04/2026`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum DayOrder {
    #[default]
    Unknown,
    DayFirst,
    MonthFirst,
}

/// What is known about the way in which the source writes its values.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct Style {
    pub decimals: Decimals,
    pub dates: DayOrder,
}

/// Why a value cannot be read, for a person.
#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Unclear {
    pub why: String,
    /// Everything that it can mean, each as [`Value`] writes it.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub may: Vec<String>,
}

impl Unclear {
    fn new(why: String) -> Self {
        Self {
            why,
            may: Vec::new(),
        }
    }
}

/// `Ok(None)`: there is no value. It is never taken for zero.
pub type Found<T> = Result<Option<T>, Unclear>;

// -- Decimals --------------------------------------------------------------------

/// An exact decimal number that keeps the decimals it was written with.
/// `1.5` and `1.50` are equal.
#[derive(Debug, Clone, Copy)]
pub struct Decimal {
    units: i128,
    /// How many of its digits stand behind the point.
    places: u32,
}

/// More digits than an amount of anybody has.
const MAX_DIGITS: usize = 24;
const MAX_PLACES: usize = 10;

impl Decimal {
    /// From its digits before and behind the point.
    fn of(negative: bool, whole: &str, part: &str) -> Option<Self> {
        let digits = format!("{whole}{part}");
        let plain = digits.bytes().all(|b| b.is_ascii_digit());
        if !plain || digits.is_empty() || digits.len() > MAX_DIGITS || part.len() > MAX_PLACES {
            return None;
        }
        let units: i128 = digits.parse().ok()?;
        Some(Self {
            units: if negative { -units } else { units },
            places: u32::try_from(part.len()).ok()?,
        })
    }

    /// A number as programs write it, such as `-1250.50`.
    pub fn plain(text: &str) -> Option<Self> {
        let text = text.trim();
        let digits = text.strip_prefix('-').unwrap_or(text);
        let (whole, part) = match digits.split_once('.') {
            Some((_, "")) => return None,
            Some(parts) => parts,
            None => (digits, ""),
        };
        if whole.is_empty() {
            return None;
        }
        Self::of(digits.len() < text.len(), whole, part)
    }

    fn at_places(self, places: u32) -> Option<i128> {
        let more = 10_i128.checked_pow(places.checked_sub(self.places)?)?;
        self.units.checked_mul(more)
    }

    /// The exact sum. `None`: it has too many digits.
    pub fn plus(self, other: Self) -> Option<Self> {
        let places = self.places.max(other.places);
        let units = self
            .at_places(places)?
            .checked_add(other.at_places(places)?)?;
        Some(Self { units, places })
    }

    /// The exact difference. `None`: it has too many digits.
    pub fn minus(self, other: Self) -> Option<Self> {
        self.plus(Self {
            units: other.units.checked_neg()?,
            places: other.places,
        })
    }

    /// The product. What stands behind its tenth decimal is rounded.
    pub fn times(self, other: Self) -> Option<Self> {
        let product = Self {
            units: self.units.checked_mul(other.units)?,
            places: self.places + other.places,
        };
        product.within_limits()
    }

    /// The quotient, rounded behind its tenth decimal. `None`: nothing can be
    /// divided by zero.
    pub fn over(self, other: Self) -> Option<Self> {
        let places = MAX_PLACES as u32;
        let up = 10_i128.checked_pow((places + other.places).checked_sub(self.places)?)?;
        let units = divided(self.units.checked_mul(up)?, other.units)?;
        Self { units, places }.within_limits()
    }

    fn within_limits(self) -> Option<Self> {
        let short = self.rounded(MAX_PLACES as u32);
        let largest = 10_i128.checked_pow(28)?;
        (short.units.checked_abs()? < largest).then_some(short)
    }

    /// With at most this many decimals. A half goes away from zero, as in every
    /// till.
    pub fn rounded(self, places: u32) -> Self {
        let Some(less) = self.places.checked_sub(places).filter(|less| *less > 0) else {
            return self;
        };
        let units = 10_i128
            .checked_pow(less)
            .and_then(|by| divided(self.units, by))
            .unwrap_or_default();
        Self { units, places }
    }

    /// With exactly this many decimals: `5` is `5.00`.
    pub fn with_places(self, places: u32) -> Self {
        let short = self.rounded(places);
        let units = short.at_places(places);
        units.map_or(short, |units| Self { units, places })
    }

    /// `1.234` gets one more zero: in a later step it would be a text again, and
    /// nobody could tell it from the 1234 of a table that writes points between
    /// thousands.
    pub fn unmistaken(self) -> Self {
        let whole = self.units.unsigned_abs() / 1000;
        if self.places == 3 && (1..1000).contains(&whole) {
            self.with_places(4)
        } else {
            self
        }
    }

    /// How many decimals it was written with.
    pub fn places(self) -> u32 {
        self.places
    }

    pub fn zero() -> Self {
        Self::whole_number(0)
    }

    pub fn whole_number(number: i64) -> Self {
        Self {
            units: i128::from(number),
            places: 0,
        }
    }

    pub fn is_zero(self) -> bool {
        self.units == 0
    }

    pub fn is_negative(self) -> bool {
        self.units < 0
    }

    pub fn abs(self) -> Self {
        Self {
            units: self.units.saturating_abs(),
            places: self.places,
        }
    }

    /// Money in a sentence: `1,900.00`. Digits beyond the cents stay.
    pub fn as_money(self) -> String {
        let text = self.with_places(self.places.max(2)).to_string();
        let (sign, digits) = text
            .strip_prefix('-')
            .map_or(("", &*text), |rest| ("-", rest));
        let (whole, part) = digits.split_once('.').unwrap_or((digits, "00"));
        let mut all = String::from(sign);
        for (at, digit) in whole.chars().enumerate() {
            if at > 0 && (whole.len() - at).is_multiple_of(3) {
                all.push(',');
            }
            all.push(digit);
        }
        format!("{all}.{part}")
    }

    /// Without decimals, when there is nothing behind the point.
    fn as_whole(self) -> Option<Self> {
        let one = 10_i128.checked_pow(self.places)?;
        (self.units % one == 0).then_some(Self {
            units: self.units / one,
            places: 0,
        })
    }

    /// The same with a comma, for a table that writes its amounts so.
    pub fn with_comma(self) -> String {
        self.to_string().replace('.', ",")
    }
}

/// Rounded to the nearest whole, a half away from zero.
fn divided(units: i128, by: i128) -> Option<i128> {
    let (whole, rest) = (units.checked_div(by)?, units.checked_rem(by)?);
    let up = rest.checked_abs()?.checked_mul(2)? >= by.checked_abs()?;
    let away = if (units < 0) == (by < 0) { 1 } else { -1 };
    whole.checked_add(if up { away } else { 0 })
}

impl Ord for Decimal {
    fn cmp(&self, other: &Self) -> Ordering {
        let places = self.places.max(other.places);
        // Both fit: at most 24 digits and 10 more.
        match (self.at_places(places), other.at_places(places)) {
            (Some(a), Some(b)) => a.cmp(&b),
            _ => self.units.cmp(&other.units),
        }
    }
}

impl PartialOrd for Decimal {
    fn partial_cmp(&self, other: &Self) -> Option<Ordering> {
        Some(self.cmp(other))
    }
}

impl PartialEq for Decimal {
    fn eq(&self, other: &Self) -> bool {
        self.cmp(other) == Ordering::Equal
    }
}

impl Eq for Decimal {}

impl fmt::Display for Decimal {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        let places = self.places as usize;
        let digits = format!("{:0>1$}", self.units.unsigned_abs(), places + 1);
        let (whole, part) = digits.split_at(digits.len() - places);
        let sign = if self.units < 0 { "-" } else { "" };
        if part.is_empty() {
            write!(f, "{sign}{whole}")
        } else {
            write!(f, "{sign}{whole}.{part}")
        }
    }
}

// -- Values ----------------------------------------------------------------------

/// A value that was read. Its text is the same whatever the source wrote:
/// `1250.50`, `2026-12-10`, `EUR`, `yes`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Value {
    Text(String),
    Whole(Decimal),
    Amount(Decimal),
    Currency(String),
    Date(NaiveDate),
    YesNo(bool),
}

impl fmt::Display for Value {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Text(text) | Self::Currency(text) => f.write_str(text),
            Self::Whole(number) | Self::Amount(number) => number.fmt(f),
            Self::Date(day) => write!(f, "{}", day.format("%Y-%m-%d")),
            Self::YesNo(yes) => f.write_str(if *yes { "yes" } else { "no" }),
        }
    }
}

impl Value {
    /// Whether both say the same: `120` and `120.00`, `Blue Harbor` and
    /// `blue  harbor`.
    pub fn same(&self, other: &Self) -> bool {
        match (self, other) {
            (Self::Text(a), Self::Text(b)) => alike(a) == alike(b),
            _ => self == other,
        }
    }

    /// The same for two values that say the same.
    pub fn key(&self) -> String {
        match self {
            Self::Text(text) => alike(text),
            Self::Whole(number) | Self::Amount(number) => {
                let text = number.to_string();
                if text.contains('.') {
                    let short = text.trim_end_matches('0').trim_end_matches('.');
                    short.to_string()
                } else {
                    text
                }
            }
            other => other.to_string(),
        }
    }
}

/// A text without what the eye does not see: capital letters, the way in which
/// an `ü` is stored, spaces and hidden signs.
pub fn alike(text: &str) -> String {
    let seen: String = text.chars().filter(|c| !hidden(*c)).collect();
    let composed = icu_normalizer::ComposingNormalizerBorrowed::new_nfc().normalize(&seen);
    one_line(&composed.to_lowercase())
}

/// Signs that change nothing that is read. Line breaks and tabs are spaces.
fn hidden(c: char) -> bool {
    crate::watch::invisible(c) && !c.is_whitespace() && c != '\u{2028}' && c != '\u{2029}'
}

fn one_line(text: &str) -> String {
    text.split_whitespace().collect::<Vec<_>>().join(" ")
}

/// The signs of a value as they are on every keyboard: digits of other
/// scripts, spaces that do not break, minus signs and apostrophes.
fn plain_signs(text: &str) -> String {
    let same: String = text
        .chars()
        .filter(|c| !hidden(*c))
        .map(|c| match c {
            '\u{660}'..='\u{669}' => digit(c, 0x660),
            '\u{6f0}'..='\u{6f9}' => digit(c, 0x6f0),
            '\u{ff10}'..='\u{ff19}' => digit(c, 0xff10),
            '٫' | '，' => ',',
            '٬' | '’' | '‘' | 'ʼ' | '´' | '`' => '\'',
            '．' => '.',
            '−' | '–' | '—' | '‐' | '‑' | '－' => '-',
            '／' => '/',
            c => c,
        })
        .collect();
    one_line(&same)
}

fn digit(c: char, zero: u32) -> char {
    char::from_digit(u32::from(c).wrapping_sub(zero), 10).unwrap_or(c)
}

const MAX_SHOWN: usize = 60;

/// A value as a person reads it in a sentence.
pub(crate) fn quoted(text: &str) -> String {
    let line = one_line(text);
    if line.chars().count() > MAX_SHOWN {
        let short: String = line.chars().take(MAX_SHOWN).collect();
        format!("“{short}…”")
    } else {
        format!("“{line}”")
    }
}

/// What people and AI write where there is nothing.
fn is_nothing(text: &str) -> bool {
    matches!(text, "" | "-" | "--" | "?") || text.eq_ignore_ascii_case("n/a")
}

/// The same where no name can stand: somebody can be called Null.
fn is_no_value(text: &str) -> bool {
    is_nothing(text)
        || ["null", "none", "unknown"]
            .iter()
            .any(|word| text.eq_ignore_ascii_case(word))
}

/// Read a value of any kind. An amount comes without its currency, see
/// [`amount`].
pub fn read(kind: Kind, text: &str, style: Style) -> Found<Value> {
    Ok(match kind {
        Kind::Text => {
            let line = one_line(text);
            (!is_nothing(&plain_signs(&line))).then_some(Value::Text(line))
        }
        Kind::Whole => whole(text, style)?.map(Value::Whole),
        Kind::Amount => amount(text, style)?.map(|money| Value::Amount(money.amount)),
        Kind::Currency => currency(text)?.map(Value::Currency),
        Kind::Date => date(text, style)?.map(Value::Date),
        Kind::YesNo => yes_no(text)?.map(Value::YesNo),
    })
}

// -- Amounts ---------------------------------------------------------------------

/// An amount, with the currency kept apart.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Money {
    pub amount: Decimal,
    /// What the text says about the currency. `€` and `EUR` are one, `$` can be
    /// several, and often there is none.
    pub currencies: Vec<&'static str>,
}

impl Money {
    /// Whether it can be in this currency. Without one beside it, it can.
    pub fn is_in(&self, currency: &str) -> bool {
        self.currencies.is_empty() || self.currencies.contains(&currency)
    }
}

/// The short names of ISO 4217. Mirrored by `CURRENCIES` in `values.ts`.
const CURRENCIES: &str = "AED AFN ALL AMD ANG AOA ARS AUD AWG AZN BAM BBD BDT BGN BHD BIF BMD BND BOB BRL BSD BTN BWP BYN BZD CAD CDF CHF CLP CNY COP CRC CUP CVE CZK DJF DKK DOP DZD EGP ERN ETB EUR FJD FKP GBP GEL GHS GIP GMD GNF GTQ GYD HKD HNL HTG HUF IDR ILS INR IQD IRR ISK JMD JOD JPY KES KGS KHR KMF KPW KRW KWD KYD KZT LAK LBP LKR LRD LSL LYD MAD MDL MGA MKD MMK MNT MOP MRU MUR MVR MWK MXN MYR MZN NAD NGN NIO NOK NPR NZD OMR PAB PEN PGK PHP PKR PLN PYG QAR RON RSD RUB RWF SAR SBD SCR SDG SEK SGD SHP SLE SOS SRD SSP STN SYP SZL THB TJS TMT TND TOP TRY TTD TWD TZS UAH UGX USD UYU UZS VED VES VND VUV WST XAF XCD XCG XOF XPF YER ZAR ZMW ZWG";

/// Signs and words, with every currency that they can mean.
const SIGNS: &[(&str, &str)] = &[
    ("€", "EUR"),
    ("euro", "EUR"),
    ("euros", "EUR"),
    ("£", "GBP"),
    ("$", "USD CAD AUD NZD SGD HKD MXN"),
    ("us$", "USD"),
    ("ca$", "CAD"),
    ("c$", "CAD"),
    ("au$", "AUD"),
    ("a$", "AUD"),
    ("nz$", "NZD"),
    ("s$", "SGD"),
    ("hk$", "HKD"),
    ("r$", "BRL"),
    ("¥", "JPY CNY"),
    ("￥", "JPY CNY"),
    ("元", "CNY TWD"),
    ("円", "JPY"),
    ("kr", "SEK NOK DKK ISK"),
    ("kr.", "SEK NOK DKK ISK"),
    ("fr", "CHF"),
    ("fr.", "CHF"),
    ("sfr", "CHF"),
    ("sfr.", "CHF"),
    ("zł", "PLN"),
    ("kč", "CZK"),
    ("ft", "HUF"),
    ("₹", "INR"),
    ("₺", "TRY"),
    ("₽", "RUB"),
    ("₴", "UAH"),
    ("₪", "ILS"),
    ("₩", "KRW"),
    ("₫", "VND"),
    ("₸", "KZT"),
    ("₾", "GEL"),
    ("₼", "AZN"),
    ("֏", "AMD"),
    ("₦", "NGN"),
    ("₱", "PHP"),
    ("฿", "THB"),
];

impl Money {
    /// In one fixed form, such as `1250.50 EUR`. A sign that can mean several
    /// currencies stays: `7 $`.
    pub fn plain(&self) -> String {
        match shown_currency(&self.currencies) {
            name if name.is_empty() => self.amount.to_string(),
            name => format!("{} {name}", self.amount),
        }
    }

    /// Read what [`Self::plain`] writes, and plain numbers. Nothing else, so
    /// that `2 cup` never becomes an amount.
    pub fn of_plain(text: &str) -> Option<Self> {
        let text = text.trim();
        let (number, name) = text.split_once(' ').unwrap_or((text, ""));
        let currencies = currencies(name);
        (shown_currency(&currencies) == name).then_some(())?;
        Some(Self {
            amount: Decimal::plain(number)?,
            currencies,
        })
    }
}

/// The short name of a currency, or the sign that can mean these.
pub(crate) fn shown_currency(may: &[&str]) -> String {
    if let [one] = may {
        return (*one).to_string();
    }
    let same = |names: &str| names.split(' ').eq(may.iter().copied());
    let sign = SIGNS.iter().find(|(_, names)| same(names));
    sign.map_or_else(String::new, |(sign, _)| (*sign).to_string())
}

/// Every currency that a short name, a sign or a word can mean.
pub(crate) fn currencies(text: &str) -> Vec<&'static str> {
    let low = text.trim().to_lowercase();
    if let Some((_, names)) = SIGNS.iter().find(|(sign, _)| *sign == low) {
        return names.split(' ').collect();
    }
    CURRENCIES
        .split(' ')
        .filter(|name| name.to_lowercase() == low)
        .collect()
}

/// Every currency that a text can mean. Empty: it says none.
pub(crate) fn currencies_in(text: &str) -> Result<Vec<&'static str>, Unclear> {
    let line = plain_signs(text);
    if is_no_value(&line) {
        return Ok(Vec::new());
    }
    let found = currencies(&line);
    if found.is_empty() {
        return Err(Unclear::new(format!(
            "{} is not a currency that Orchevia knows. Write its short name, such as EUR.",
            quoted(text)
        )));
    }
    Ok(found)
}

pub fn currency(text: &str) -> Found<String> {
    match currencies_in(text)?.as_slice() {
        [] => Ok(None),
        [one] => Ok(Some((*one).to_string())),
        several => Err(several_currencies(text, several)),
    }
}

pub(crate) fn several_currencies(sign: &str, may: &[&str]) -> Unclear {
    Unclear {
        why: format!(
            "{} can mean several currencies. Write the short name, such as {}.",
            quoted(sign),
            may.first().copied().unwrap_or("EUR")
        ),
        may: may.iter().map(|name| (*name).to_string()).collect(),
    }
}

/// The digits of a number with the signs between them: what they can mean.
/// Empty: it is no number.
fn numbers(body: &str, negative: bool, decimals: Decimals) -> Vec<Decimal> {
    let of = |whole: &str, part: &str| -> Vec<Decimal> {
        let digits: String = whole.chars().filter(char::is_ascii_digit).collect();
        Decimal::of(negative, &digits, part).into_iter().collect()
    };
    let signs: Vec<(usize, char)> = body
        .char_indices()
        .filter(|(_, c)| !c.is_ascii_digit())
        .collect();
    if signs
        .iter()
        .any(|(_, c)| !matches!(c, '.' | ',' | '\'' | ' '))
    {
        return Vec::new();
    }
    let Some((at, last)) = signs.last().copied() else {
        return of(body, "");
    };
    let (whole, part) = (&body[..at], &body[at + 1..]);
    let others: Vec<char> = signs[..signs.len() - 1].iter().map(|(_, c)| *c).collect();
    let one_sign = |of: char| others.iter().all(|c| *c == of);
    let as_groups = |sign: char| {
        if one_sign(sign) && in_groups(body, sign) {
            of(body, "")
        } else {
            Vec::new()
        }
    };
    if last == ' ' || last == '\'' {
        return as_groups(last);
    }
    // `1.250,50`, `1 250,50`, `1'250.50`: only the last sign can stand in front
    // of decimals.
    if let Some(first) = others.first().copied() {
        if first == last {
            return as_groups(last);
        }
        return if one_sign(first) && in_groups(whole, first) {
            of(whole, part)
        } else {
            Vec::new()
        };
    }
    let mut found = Vec::new();
    let is_decimal = match decimals {
        Decimals::Comma => last == ',',
        Decimals::Point => last == '.',
        Decimals::Unknown => true,
    };
    let is_group = in_groups(body, last);
    if is_group && (decimals == Decimals::Unknown || !is_decimal) {
        found.extend(of(body, ""));
    }
    if !is_group || is_decimal {
        found.extend(of(if whole.is_empty() { "0" } else { whole }, part));
    }
    found
}

/// Whether a sign stands between groups of digits, as in `1,250,000`. In India
/// the groups before the last one have two digits.
fn in_groups(text: &str, sign: char) -> bool {
    let groups: Vec<&str> = text.split(sign).collect();
    let [first, middle @ .., last] = groups.as_slice() else {
        return false;
    };
    let digits = |part: &&str| part.bytes().all(|b| b.is_ascii_digit());
    let threes = middle.iter().all(|part| part.len() == 3) && (1..=3).contains(&first.len());
    let twos = !middle.is_empty()
        && middle.iter().all(|part| part.len() == 2)
        && (1..=2).contains(&first.len());
    groups.iter().all(digits) && last.len() == 3 && !first.starts_with('0') && (threes || twos)
}

/// The parts of a text that holds one number.
struct Parts {
    negative: bool,
    body: String,
    /// What stands around it.
    around: Vec<String>,
}

fn parts(line: &str) -> Option<Parts> {
    let is_digit = |c: char| c.is_ascii_digit();
    let start = line.find(is_digit)?;
    let end = line.rfind(is_digit)? + 1;
    // `.50`
    let start = match line[..start].chars().last() {
        Some(sign @ ('.' | ',')) if start == 1 || line[..start - 1].ends_with([' ', '-']) => {
            start - sign.len_utf8()
        }
        _ => start,
    };
    let (mut before, body, mut after) = (
        line[..start].trim().to_string(),
        line[start..end].to_string(),
        line[end..].trim().to_string(),
    );
    // `120,-` and `120.--` are whole amounts.
    let mut signs = 0;
    if after.starts_with([',', '.']) {
        let rest = after[1..].trim_start_matches('-');
        if rest.len() + 1 < after.len() {
            after = rest.trim().to_string();
        }
    } else if let Some(rest) = line[end..].strip_prefix('-') {
        // `120,00-`
        after = rest.trim().to_string();
        signs += 1;
    }
    for sign in ['-', '+'] {
        let at_start = before
            .strip_prefix(sign)
            .map(|rest| rest.trim().to_string());
        let found = at_start.or_else(|| {
            before
                .strip_suffix(sign)
                .map(|rest| rest.trim().to_string())
        });
        if let Some(rest) = found {
            before = rest;
            signs += if sign == '-' { 1 } else { 10 };
        }
    }
    // A second sign says that nobody knows what is meant.
    matches!(signs, 0 | 1 | 10).then(|| Parts {
        negative: signs == 1,
        body,
        around: [before, after]
            .into_iter()
            .filter(|part| !part.is_empty())
            .collect(),
    })
}

/// A number that nobody can take for another one: `1.255` could be a thousand.
fn clear(number: Decimal) -> String {
    let mut text = Value::Amount(number).key();
    if decimals_of(&text) == Decimals::Unknown && text.contains('.') {
        text.push('0');
    }
    text
}

fn number_problem(text: &str, found: &[Decimal]) -> Unclear {
    let may: Vec<String> = found.iter().map(|one| clear(*one)).collect();
    Unclear {
        why: format!("{} can mean {}.", quoted(text), may.join(" or ")),
        may,
    }
}

pub fn amount(text: &str, style: Style) -> Found<Money> {
    let line = plain_signs(text);
    if is_no_value(&line) {
        return Ok(None);
    }
    let not_one = || Unclear::new(format!("{} is not an amount.", quoted(text)));
    let Parts {
        negative,
        body,
        around,
    } = parts(&line).ok_or_else(not_one)?;
    let mut names: Option<Vec<&'static str>> = None;
    for part in &around {
        let mut may = currencies(part);
        if may.is_empty() {
            return Err(not_one());
        }
        // `$ 100 USD`
        if let Some(known) = &names {
            may.retain(|name| known.contains(name));
            if may.is_empty() {
                return Err(Unclear::new(format!(
                    "{} names two currencies.",
                    quoted(text)
                )));
            }
        }
        names = Some(may);
    }
    match numbers(&body, negative, style.decimals).as_slice() {
        [] => Err(not_one()),
        [amount] => Ok(Some(Money {
            amount: *amount,
            currencies: names.unwrap_or_default(),
        })),
        several => Err(number_problem(text, several)),
    }
}

pub fn whole(text: &str, style: Style) -> Found<Decimal> {
    let line = plain_signs(text);
    if is_no_value(&line) {
        return Ok(None);
    }
    let not_one = || Unclear::new(format!("{} is not a whole number.", quoted(text)));
    let found = parts(&line)
        .filter(|parts| parts.around.is_empty())
        .ok_or_else(not_one)?;
    let numbers: Vec<Decimal> = numbers(&found.body, found.negative, style.decimals)
        .into_iter()
        .filter_map(Decimal::as_whole)
        .collect();
    match numbers.as_slice() {
        [] => Err(not_one()),
        [one] => Ok(Some(*one)),
        several => Err(number_problem(text, several)),
    }
}

/// What the way in which this amount is written tells about others beside it:
/// `1.250,50` has a comma in front of its decimals.
pub fn decimals_of(text: &str) -> Decimals {
    let line = plain_signs(text);
    let Some(found) = parts(&line) else {
        return Decimals::Unknown;
    };
    let read = numbers(&found.body, false, Decimals::Unknown);
    let [one] = read.as_slice() else {
        return Decimals::Unknown;
    };
    let last = found.body.chars().rfind(|c| !c.is_ascii_digit());
    match last {
        Some(',') if one.places > 0 => Decimals::Comma,
        Some('.') if one.places > 0 => Decimals::Point,
        // `1.250.000` has points between its groups.
        Some('.') => Decimals::Comma,
        Some(',') => Decimals::Point,
        _ => Decimals::Unknown,
    }
}

// -- Dates -----------------------------------------------------------------------

const MONTHS: [&str; 12] = [
    "january jan januar janvier januari enero ene gennaio gen janv",
    "february feb februar février fevrier février févr fevr februari febrero febbraio",
    "march mar märz maerz mär mrz mars maart mrt marzo",
    "april apr avril avr abril abr aprile",
    "may mai mei mayo maggio mag",
    "june jun juni juin junio giugno giu",
    "july jul juli juillet juil julio luglio lug",
    "august aug août aout augustus agosto ago",
    "september sep sept septembre septiembre setiembre settembre set",
    "october oct oktober okt octobre octubre ottobre ott",
    "november nov novembre noviembre",
    "december dec dezember dez décembre decembre déc diciembre dic dicembre",
];

const MONTH_NAMES: [&str; 12] = [
    "January",
    "February",
    "March",
    "April",
    "May",
    "June",
    "July",
    "August",
    "September",
    "October",
    "November",
    "December",
];

/// Words that a written date can have around its parts.
const FILLERS: &str = "le den der of the de del am on monday tuesday wednesday thursday friday saturday sunday montag dienstag mittwoch donnerstag freitag samstag sonntag lundi mardi mercredi jeudi vendredi samedi dimanche maandag dinsdag woensdag donderdag vrijdag zaterdag zondag el lunes martes miércoles miercoles jueves viernes sábado sabado domingo";

/// Whether a word in small letters is a month in one of the languages above.
pub(crate) fn is_month(word: &str) -> bool {
    month(word).is_some()
}

fn month(word: &str) -> Option<u32> {
    let at = MONTHS
        .iter()
        .position(|names| names.split(' ').any(|name| name == word))?;
    u32::try_from(at + 1).ok()
}

fn day_of(year: u32, month: u32, day: u32) -> Option<NaiveDate> {
    (1800..=2199)
        .contains(&year)
        .then(|| NaiveDate::from_ymd_opt(i32::try_from(year).ok()?, month, day))
        .flatten()
}

/// `10 December 2026`
fn in_words(day: NaiveDate) -> String {
    let month = MONTH_NAMES.get(day.month0() as usize).unwrap_or(&"");
    format!("{} {month} {}", day.day(), day.year())
}

/// A date in the parts that it is written with.
struct Written {
    /// Every day that the numbers can mean, in the order of [`DayOrder`].
    may: Vec<NaiveDate>,
    short_year: bool,
}

/// The time behind a date changes nothing.
fn without_time(line: &str) -> &str {
    let is_time = |rest: &str| {
        let (hour, rest) = rest.split_once(':').unwrap_or(("", ""));
        (1..=2).contains(&hour.len())
            && hour.bytes().all(|b| b.is_ascii_digit())
            && rest.starts_with(|c: char| c.is_ascii_digit())
    };
    let found = line
        .match_indices(['T', ' '])
        .find(|(at, _)| is_time(&line[at + 1..]));
    match found {
        Some((at, _)) => line[..at].trim_end_matches(','),
        None => line,
    }
}

fn number(text: &str) -> Option<u32> {
    let plain = !text.is_empty() && text.len() <= 4 && text.bytes().all(|b| b.is_ascii_digit());
    plain.then(|| text.parse().ok()).flatten()
}

fn written(line: &str, order: DayOrder) -> Option<Written> {
    let line = without_time(line);
    let year_of = |text: &str| -> Option<(u32, bool)> {
        let year = number(text)?;
        match text.len() {
            4 => Some((year, false)),
            2 => Some((2000 + year, true)),
            _ => None,
        }
    };
    let short = |text: &str| number(text).filter(|_| text.len() <= 2);
    if line.len() == 8 && line.bytes().all(|b| b.is_ascii_digit()) {
        let day = day_of(
            number(&line[..4])?,
            number(&line[4..6])?,
            number(&line[6..])?,
        )?;
        return Some(Written {
            may: vec![day],
            short_year: false,
        });
    }
    if let Some((year, rest)) = line.split_once('年') {
        let (month, day) = rest.split_once('月')?;
        let day = day.trim().trim_end_matches(['日', '号']);
        let day = day_of(number(year.trim())?, short(month.trim())?, short(day)?)?;
        return Some(Written {
            may: vec![day],
            short_year: false,
        });
    }
    for sign in ['.', '/', '-'] {
        let numbers: Vec<&str> = line.split(sign).map(str::trim).collect();
        let [a, b, c] = numbers.as_slice() else {
            continue;
        };
        if ![a, b, c].iter().all(|part| number(part).is_some()) {
            continue;
        }
        if a.len() == 4 {
            let day = day_of(number(a)?, short(b)?, short(c)?)?;
            return Some(Written {
                may: vec![day],
                short_year: false,
            });
        }
        let (a, b) = (short(a)?, short(b)?);
        let (year, short_year) = year_of(c)?;
        let (day_first, month_first) = (day_of(year, b, a), day_of(year, a, b));
        let mut may: Vec<NaiveDate> = match (sign, order) {
            // Nobody writes the month first with points.
            ('.', _) => day_first.into_iter().collect(),
            (_, DayOrder::DayFirst) if day_first.is_some() => day_first.into_iter().collect(),
            (_, DayOrder::MonthFirst) if month_first.is_some() => month_first.into_iter().collect(),
            _ => day_first.into_iter().chain(month_first).collect(),
        };
        may.dedup();
        return (!may.is_empty()).then_some(Written { may, short_year });
    }
    // `10. Dezember 2026`, `December 10th, 2026`, `le 1er décembre 2026`.
    let low = line.to_lowercase();
    let words: Vec<&str> = low
        .split([' ', ',', '.', '-', '/'])
        .filter(|word| !word.is_empty() && !FILLERS.split(' ').any(|filler| filler == *word))
        .collect();
    let [a, b, c] = words.as_slice() else {
        return None;
    };
    let day = |word: &str| {
        let digits = word.trim_end_matches(|c: char| !c.is_ascii_digit());
        let end = &word[digits.len()..];
        short(digits).filter(|_| matches!(end, "" | "st" | "nd" | "rd" | "th" | "er" | "e" | "º"))
    };
    let (name, date, year) = if let Some(name) = month(b) {
        if a.len() == 4 {
            (name, day(c)?, a)
        } else {
            (name, day(a)?, c)
        }
    } else {
        (month(a)?, day(b)?, c)
    };
    let (year, short_year) = year_of(year)?;
    Some(Written {
        may: vec![day_of(year, name, date)?],
        short_year,
    })
}

pub fn date(text: &str, style: Style) -> Found<NaiveDate> {
    let line = plain_signs(text);
    if is_no_value(&line) {
        return Ok(None);
    }
    let Some(Written { may, short_year }) = written(&line, style.dates) else {
        return Err(Unclear::new(format!(
            "{} is not a date that Orchevia can read. Write it such as 2026-12-31.",
            quoted(text)
        )));
    };
    match may.as_slice() {
        [one] if !short_year => Ok(Some(*one)),
        several => {
            let names: Vec<String> = several.iter().map(|day| in_words(*day)).collect();
            Err(Unclear {
                why: if short_year {
                    format!("The year of {} has only two digits.", quoted(text))
                } else {
                    format!("{} can mean {}.", quoted(text), names.join(" or "))
                },
                may: several.iter().map(NaiveDate::to_string).collect(),
            })
        }
    }
}

/// What the way in which this date is written tells about others beside it:
/// in `25/12/2026` the day stands first.
pub fn day_order_of(text: &str) -> DayOrder {
    let line = plain_signs(text);
    let first = |order| written(&line, order).filter(|one| !one.short_year);
    let found = (first(DayOrder::DayFirst), first(DayOrder::MonthFirst));
    let (Some(a), Some(b)) = found else {
        return DayOrder::Unknown;
    };
    let mut numbers = without_time(&line).split(['/', '-']).map(number);
    let (Some(Some(x)), Some(Some(y))) = (numbers.next(), numbers.next()) else {
        return DayOrder::Unknown;
    };
    if a.may != b.may || x > 31 {
        DayOrder::Unknown
    } else if x > 12 {
        DayOrder::DayFirst
    } else if y > 12 {
        DayOrder::MonthFirst
    } else {
        DayOrder::Unknown
    }
}

pub fn yes_no(text: &str) -> Found<bool> {
    let line = plain_signs(text).to_lowercase();
    if is_no_value(&line) {
        return Ok(None);
    }
    match line.as_str() {
        "yes" | "y" | "true" | "1" | "ja" | "oui" | "si" | "sí" | "sì" | "waar" | "wahr"
        | "vrai" | "verdadero" => Ok(Some(true)),
        "no" | "n" | "false" | "0" | "nein" | "nee" | "non" | "onwaar" | "falsch" | "faux"
        | "falso" => Ok(Some(false)),
        _ => Err(Unclear {
            why: format!("{} is neither yes nor no.", quoted(text)),
            may: vec!["yes".into(), "no".into()],
        }),
    }
}

/// Words for something that still has to happen.
const OPEN: [&str; 32] = [
    "open",
    "unpaid",
    "outstanding",
    "pending",
    "waiting",
    "overdue",
    "late",
    "not yet",
    "openstaand",
    "onbetaald",
    "wachtend",
    "te laat",
    "nog niet",
    "ouvert",
    "ouverte",
    "impayé",
    "impayée",
    "en attente",
    "en retard",
    "pas encore",
    "offen",
    "unbezahlt",
    "ausstehend",
    "überfällig",
    "wartend",
    "noch nicht",
    "abierto",
    "abierta",
    "pendiente",
    "impagado",
    "impagada",
    "todavía no",
];

/// Whether something is done: a yes, a tick or the date on which it was. `None`:
/// the text says something else.
pub fn done(text: &str, style: Style) -> Option<bool> {
    let line = plain_signs(text).to_lowercase();
    if is_no_value(&line) || OPEN.contains(&line.as_str()) {
        return Some(false);
    }
    if matches!(line.as_str(), "x" | "✓" | "✔" | "✔\u{fe0f}" | "✅" | "ok") {
        return Some(true);
    }
    if let Ok(Some(answer)) = yes_no(text) {
        return Some(answer);
    }
    match date(text, style) {
        Ok(Some(_)) => Some(true),
        Err(unclear) if !unclear.may.is_empty() => Some(true),
        _ => None,
    }
}

#[cfg(test)]
#[path = "values_tests.rs"]
mod tests;
