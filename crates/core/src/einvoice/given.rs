//! What a person gives beside an invoice: what was ordered or delivered, or the
//! data of a new invoice. It is JSON, or a table whose first line has the
//! names.

use crate::data::{column_key, Value as Json};
use crate::records::NUMBER;
use crate::values::{self, quoted, DayOrder, Decimal, Decimals, Money, Style};
use chrono::NaiveDate;

/// More than an order or an invoice has.
pub(super) const MAX_ROWS: usize = 5000;

/// The names of a currency, also behind the name of its amount.
pub(super) const CURRENCY: &str = "currency currencycode";

/// One value.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) struct Word {
    /// Its name as the person wrote it.
    pub name: String,
    pub text: String,
    is_number: bool,
    /// The currency that stands in a field of its own. The one that is closest to
    /// the name of the amount goes first.
    beside: Vec<Beside>,
}

/// `USD` in the field `priceCurrency`.
#[derive(Debug, Clone, PartialEq, Eq)]
struct Beside {
    key: String,
    name: String,
    text: String,
    /// For this value alone, as `vatCurrency` is for `vat`. The one of a whole
    /// line, or of `vatAmount`, is not.
    is_own: bool,
}

/// One entry, with the lists that it holds.
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub(super) struct Row {
    words: Vec<(String, Word)>,
    lists: Vec<List>,
    /// The names that have no value here.
    empty: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct List {
    key: String,
    /// Its name as the person wrote it.
    name: String,
    rows: Vec<Row>,
}

impl List {
    fn is_called(&self, names: &str) -> bool {
        names.split(' ').any(|name| name == self.key)
    }

    /// The same entries, whatever the list is called.
    fn is_same(&self, other: &Self) -> bool {
        self.rows.len() == other.rows.len()
            && (self.rows.iter().zip(&other.rows)).all(|(a, b)| a.is_same(b))
    }
}

/// Which names of columns count.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum Names {
    #[default]
    English,
    /// Also `Klant` and `Factura`.
    InEveryLanguage,
}

impl Names {
    /// Only a workflow with a language of the results knows the other names. One
    /// from before reads exactly what it always read.
    pub fn for_results(has_language: bool) -> Self {
        match has_language {
            true => Self::InEveryLanguage,
            false => Self::English,
        }
    }

    pub(super) fn english(self, key: String) -> String {
        match self {
            Self::English => key,
            Self::InEveryLanguage => super::names::english(key),
        }
    }

    pub(super) fn unit(self, word: &str) -> &str {
        match self {
            Self::English => word,
            Self::InEveryLanguage => super::names::unit(word),
        }
    }
}

impl Row {
    fn put(&mut self, names: Names, before: &str, name: &str, value: Json) {
        // `customer.address.city` is the city of the customer.
        let own = names.english(column_key(name));
        let key = if own == "address" {
            before.to_string()
        } else {
            format!("{before}{own}")
        };
        match value {
            Json::Record(fields) => {
                for (name, value) in fields {
                    self.put(names, &key, &name, value);
                }
            }
            Json::List(items) => {
                let rows = items.into_iter().filter_map(|item| row_of(names, item));
                // An empty one is there too: beside a filled one for the same,
                // nobody knows which one counts.
                let name = name.trim().to_string();
                let rows = rows.collect();
                self.lists.push(List { key, name, rows });
            }
            value => {
                let text = value.text();
                let (is_number, text) = text
                    .strip_prefix(NUMBER)
                    .map_or((false, text.as_str()), |rest| (true, rest));
                let text = text.trim().to_string();
                if text.is_empty() {
                    self.empty.push(key);
                } else {
                    let name = name.trim().to_string();
                    let word = Word {
                        name,
                        text,
                        is_number,
                        beside: Vec::new(),
                    };
                    self.words.push((key, word));
                }
            }
        }
    }

    /// Puts each currency beside the amounts that it is for: `priceCurrency`
    /// for `price`. In a line or a charge, `currency` is for all of its amounts.
    /// `is_part`: the row is one of these. The currency of a whole order or
    /// invoice is a value of its own.
    fn put_currencies(&mut self, is_part: bool) {
        let mut all: Vec<(String, Beside)> = Vec::new();
        for (key, word) in &self.words {
            // The longer name first: `currencycode` also ends in no other one.
            let of = (CURRENCY.split(' ')).find_map(|end| key.strip_suffix(end));
            let Some(of) = of.filter(|of| is_part || !of.is_empty()) else {
                continue;
            };
            let short = ["amount", "value", "costs"]
                .iter()
                .find_map(|end| of.strip_suffix(end))
                .filter(|short| !short.is_empty());
            let beside = Beside {
                key: key.clone(),
                name: word.name.clone(),
                text: word.text.clone(),
                is_own: false,
            };
            all.push((short.unwrap_or(of).to_string(), beside));
        }
        let keys: Vec<String> = self.words.iter().map(|(key, _)| key.clone()).collect();
        let has_amount = |of: &str| {
            let ends = ["amount", "value", "costs", "total"];
            let is_one = |key: &String| {
                let end = key.strip_prefix(of);
                end.is_some_and(|end| ends.contains(&end))
            };
            keys.iter().any(is_one)
        };
        for (key, word) in &mut self.words {
            let mut own: Vec<&(String, Beside)> = (all.iter())
                .filter(|(of, beside)| key.starts_with(of) && *key != beside.key)
                .collect();
            own.sort_by_key(|(of, _)| std::cmp::Reverse(of.len()));
            let own = own.into_iter().map(|(of, beside)| Beside {
                is_own: of == key && !has_amount(of),
                ..beside.clone()
            });
            word.beside = own.collect();
        }
    }

    /// The value with one of these names. Two that differ are an error.
    pub fn get(&self, names: &str) -> Result<Option<&Word>, String> {
        let mut found: Option<&Word> = None;
        for (key, word) in &self.words {
            if !names.split(' ').any(|name| name == key) {
                continue;
            }
            match found {
                Some(before) if !before.is_same(word) => {
                    return Err(two_values(before, word));
                }
                Some(_) => {}
                None => found = Some(word),
            }
        }
        Ok(found)
    }

    pub fn has(&self, names: &str) -> bool {
        (self.words.iter()).any(|(key, _)| names.split(' ').any(|name| name == key))
    }

    /// Whether there is a place for it, also when that is empty.
    pub fn has_place(&self, names: &str) -> bool {
        self.has(names) || (self.empty.iter()).any(|key| names.split(' ').any(|name| name == key))
    }

    /// The entries of the list with one of these names. [`Self::one_list`] has
    /// told before when there are two.
    pub fn list(&self, names: &str) -> &[Self] {
        let mut lists = self.lists.iter();
        let first = lists.find(|list| list.is_called(names));
        first.map_or(&[], |list| &list.rows)
    }

    /// Two lists for the same, such as `lines` and `lignes`, that differ are an
    /// error: nobody knows which one counts, or whether it is both.
    pub fn one_list(&self, names: &str) -> Result<(), String> {
        let mut all = self.lists.iter().filter(|list| list.is_called(names));
        let Some(first) = all.next() else {
            return Ok(());
        };
        match all.find(|other| !other.is_same(first)) {
            None => Ok(()),
            Some(other) if values::alike(&other.name) == values::alike(&first.name) => {
                Err(format!(
                    "The list {} is there twice, and the two are not the same.",
                    quoted(&first.name)
                ))
            }
            Some(other) => Err(format!(
                "{} and {} are two lists for the same, and they differ. Give only one of them.",
                quoted(&first.name),
                quoted(&other.name)
            )),
        }
    }

    /// Whether both say the same, whatever their names look like. The number
    /// `1.250` and the text `"1.250"` do not: see [`Word::is_same`]. An empty
    /// list in an entry says nothing.
    fn is_same(&self, other: &Self) -> bool {
        let words = |row: &Self| {
            let mut all: Vec<(String, Word)> = row.words.clone();
            all.sort_by_cached_key(|(key, word)| (key.clone(), values::alike(&word.text)));
            all
        };
        let lists = |row: &Self| {
            let mut all: Vec<List> = row.lists.clone();
            all.retain(|list| !list.rows.is_empty());
            all.sort_by(|a, b| a.key.cmp(&b.key));
            all
        };
        let (own, others) = (lists(self), lists(other));
        self.words.len() == other.words.len()
            && own.len() == others.len()
            && (words(self).iter().zip(&words(other)))
                .all(|((key, a), (other, b))| key == other && a.is_same(b))
            && (own.iter().zip(&others)).all(|(a, b)| a.key == b.key && a.is_same(b))
    }

    /// The names that none of these lists has, for a sentence.
    pub fn unknown<'a>(&'a self, known: &'a [&str]) -> impl Iterator<Item = &'a str> {
        let is_known = |key: &str| {
            let mut all = known.iter().flat_map(|names| names.split(' '));
            all.any(|name| name == key)
        };
        let is_beside = move |own: &str| {
            let mut all = self.words.iter();
            all.any(|(key, word)| is_known(key) && word.beside.iter().any(|one| one.key == own))
        };
        (self.words.iter())
            .filter(move |(key, _)| !is_known(key) && !is_beside(key))
            .map(|(_, word)| word.name.as_str())
    }
}

pub(super) fn two_values(a: &Word, b: &Word) -> String {
    two((&a.name, &a.said()), (&b.name, &b.said()))
}

/// Two names with what they say.
pub(super) fn two((a, says): (&str, &str), (b, other): (&str, &str)) -> String {
    let (says, other) = (quoted(says), quoted(other));
    if values::alike(a) == values::alike(b) {
        format!("“{a}” is there twice: {says} and {other}.")
    } else {
        format!("“{a}” is {says}, and “{b}” is {other}. Give only one of them.")
    }
}

fn row_of(names: Names, value: Json) -> Option<Row> {
    let Json::Record(fields) = value else {
        return None;
    };
    let mut row = Row::default();
    for (name, value) in fields {
        row.put(names, "", &name, value);
    }
    row.put_currencies(true);
    Some(row)
}

/// The entries of a text. `lines`: the names of a list that belongs to an entry
/// and is not itself a list of entries.
pub(super) fn rows(text: &str, lines: &str, names: Names) -> Result<Vec<Row>, String> {
    let text = text.trim_start_matches('\u{feff}').trim();
    if text.is_empty() {
        return Ok(Vec::new());
    }
    let mut json = crate::records::json_in(text, NUMBER)?;
    if crate::records::is_only_cells(text, &json) {
        json.clear();
    }
    let mut all = Vec::new();
    if json.is_empty() {
        let inner = crate::data::fenced(text).map_or(text, str::trim);
        let sign = crate::data::cell_sign(inner);
        let mut table = crate::data::cells_of(inner, sign)
            .into_iter()
            .filter(|row| row.iter().any(|cell| !cell.trim().is_empty()));
        let columns = table.next().unwrap_or_default();
        for cells in table {
            let more = cells.iter().skip(columns.len());
            if more.clone().any(|cell| !cell.trim().is_empty()) {
                return Err(format!(
                    "The line {} has more cells than the first line has names. If a cell has a comma or a semicolon in it, put quotation marks around that cell.",
                    quoted(&crate::data::csv_line(&cells, sign))
                ));
            }
            let mut row = Row::default();
            for (name, cell) in columns.iter().zip(cells) {
                row.put(names, "", name, Json::Text(cell));
            }
            all.push(row);
        }
    }
    for value in json {
        match value {
            Json::List(items) => {
                all.extend(items.into_iter().filter_map(|item| row_of(names, item)));
            }
            value => {
                let Some(row) = row_of(names, value) else {
                    continue;
                };
                // `{"orders": […]}` holds a list of entries.
                let mut filled = row.lists.iter().filter(|list| !list.rows.is_empty());
                let is_list = row.words.is_empty()
                    && filled.next().is_some_and(|list| !list.is_called(lines))
                    && filled.next().is_none();
                if is_list {
                    all.extend(row.lists.into_iter().flat_map(|list| list.rows));
                } else {
                    all.push(row);
                }
            }
        }
    }
    let has_list = |row: &Row| row.lists.iter().any(|list| !list.rows.is_empty());
    all.retain(|row| !row.words.is_empty() || has_list(row));
    all.iter().try_for_each(|row| row.one_list(lines))?;
    for row in &mut all {
        row.put_currencies(false);
    }
    if all.len() > MAX_ROWS {
        return Err(format!(
            "These are {} entries. Up to {MAX_ROWS} can be used at once.",
            all.len()
        ));
    }
    Ok(all)
}

/// How the texts of these entries write their numbers and days. Texts that
/// contradict each other say nothing.
pub(super) fn style_of(rows: &[Row], amounts: &[&str], days: &[&str]) -> Style {
    let mut style = Style::default();
    let (mut mixed_numbers, mut mixed_days) = (false, false);
    let is_in = |all: &[&str], key: &str| {
        all.iter()
            .any(|names| names.split(' ').any(|name| name == key))
    };
    let mut open: Vec<&Row> = rows.iter().collect();
    while let Some(row) = open.pop() {
        open.extend(row.lists.iter().flat_map(|list| &list.rows));
        for (key, word) in row.words.iter().filter(|(_, word)| !word.is_number) {
            if is_in(amounts, key) {
                let sign = values::decimals_of(&word.text);
                if sign != Decimals::Unknown {
                    mixed_numbers |= style.decimals != Decimals::Unknown && style.decimals != sign;
                    style.decimals = sign;
                }
            } else if is_in(days, key) {
                let order = values::day_order_of(&word.text);
                if order != DayOrder::Unknown {
                    mixed_days |= style.dates != DayOrder::Unknown && style.dates != order;
                    style.dates = order;
                }
            }
        }
    }
    if mixed_numbers {
        style.decimals = Decimals::Unknown;
    }
    if mixed_days {
        style.dates = DayOrder::Unknown;
    }
    style
}

impl Word {
    /// The same value, also in the same currency.
    pub fn is_same(&self, other: &Self) -> bool {
        let currency = |word: &Self| word.currency().map(|own| own.map(|(names, _)| names));
        let is_same_text = values::alike(&self.text) == values::alike(&other.text);
        let is_same_value = match (self.is_number, other.is_number) {
            (false, false) => is_same_text,
            (true, true) => {
                is_same_text || Decimal::plain(&self.text) == Decimal::plain(&other.text)
            }
            // `"1.250"` can be 1250, and the number `1.250` cannot.
            _ => is_same_text && self.plainly() == other.plainly(),
        };
        is_same_value && currency(self) == currency(other)
    }

    /// The value with the currency that is for it alone.
    pub fn in_own_currency(&self) -> Option<String> {
        let beside = self.beside.iter().find(|beside| beside.is_own)?;
        Some(format!("{} {}", self.text, beside.text))
    }

    /// The number that this is, whoever wrote it.
    fn plainly(&self) -> Option<Decimal> {
        let money = self.figure(Style::default()).ok().flatten()?;
        Some(money.amount)
    }

    /// What the fields beside it say about its currency. All of them count, because
    /// nobody knows which one is right when they differ.
    fn currency(&self) -> Result<Option<(Vec<&'static str>, &Beside)>, String> {
        let mut found: Option<(Vec<&'static str>, &Beside)> = None;
        for beside in &self.beside {
            let own = values::currencies_in(&beside.text)
                .map_err(|unclear| format!("“{}”: {}", beside.name, unclear.why))?;
            if own.is_empty() {
                continue;
            }
            found = match found {
                None => Some((own, beside)),
                Some((mut names, first)) => {
                    names.retain(|one| own.contains(one));
                    if names.is_empty() {
                        return Err(two(
                            (&first.name, &first.text),
                            (&beside.name, &beside.text),
                        ));
                    }
                    Some((names, first))
                }
            };
        }
        Ok(found)
    }

    /// The text with its currency, for a sentence.
    pub fn said(&self) -> String {
        match self.beside.first() {
            Some(beside) if self.text.ends_with(|c: char| c.is_ascii_digit()) => {
                format!("{} {}", self.text, beside.text)
            }
            _ => self.text.clone(),
        }
    }

    /// An amount with its currency, also when that has a field of its own. The
    /// error is a whole sentence.
    pub fn money(&self, style: Style) -> Result<Option<Money>, String> {
        let Some(mut money) = self.figure(style)? else {
            return Ok(None);
        };
        let Some((own, beside)) = self.currency()? else {
            return Ok(Some(money));
        };
        if money.currencies.is_empty() {
            money.currencies = own;
        } else {
            money.currencies.retain(|one| own.contains(one));
            if money.currencies.is_empty() {
                return Err(two((&self.name, &self.text), (&beside.name, &beside.text)));
            }
        }
        Ok(Some(money))
    }

    /// A number as its own text says it.
    fn figure(&self, style: Style) -> Result<Option<Money>, String> {
        if self.is_number {
            let amount = Decimal::plain(&self.text)
                .ok_or_else(|| format!("{} is not an amount.", quoted(&self.text)))?;
            return Ok(Some(Money {
                amount,
                currencies: Vec::new(),
            }));
        }
        values::amount(&self.text, style)
            .map_err(|unclear| format!("“{}”: {}", self.name, unclear.why))
    }

    /// An amount of money in this currency, or without one beside it.
    pub fn money_in(
        &self,
        currency: Option<&str>,
        style: Style,
    ) -> Result<Option<Decimal>, String> {
        let Some(money) = self.money(style)? else {
            return Ok(None);
        };
        let Some(own) = currency.filter(|own| !money.is_in(own)) else {
            return Ok(Some(money.amount));
        };
        // What says so is the text of the amount, or the field beside it.
        let is_inside = (self.figure(style)?).is_some_and(|money| !money.is_in(own));
        let (name, text) = match self.beside.first() {
            Some(beside) if !is_inside => (&beside.name, &beside.text),
            _ => (&self.name, &self.text),
        };
        Err(format!(
            "“{name}” is {}, and the invoice is in {own}.",
            quoted(text)
        ))
    }

    /// A number that is no money, such as how many.
    pub fn number(&self, style: Style) -> Result<Option<Decimal>, String> {
        let Some(money) = self.figure(style)? else {
            return Ok(None);
        };
        if money.currencies.is_empty() {
            return Ok(Some(money.amount));
        }
        Err(format!(
            "“{}” is {}. That is an amount of money.",
            self.name,
            quoted(&self.text)
        ))
    }

    /// `21%` is `21`.
    pub fn without_percent(&self) -> Self {
        Self {
            text: self.text.trim_end_matches('%').trim().to_string(),
            ..self.clone()
        }
    }

    pub fn is_percent(&self) -> bool {
        self.text.ends_with('%')
    }

    pub fn day(&self, style: Style) -> Result<Option<NaiveDate>, String> {
        values::date(&self.text, style)
            .map_err(|unclear| format!("“{}”: {}", self.name, unclear.why))
    }
}
