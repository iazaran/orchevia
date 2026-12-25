//! The columns of a list: their names, what kind of values they hold, and
//! whether the list on the page is still the one that was shown.

use super::{shown, ListKind, Stop, WebsiteColumn, WebsiteExport, Why, MAX_LABEL};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ColumnKind {
    #[default]
    Text,
    Number,
    Amount,
    Date,
    /// Nothing in it yet.
    Empty,
}

impl ColumnKind {
    fn name(self) -> &'static str {
        match self {
            Self::Text => "texts",
            Self::Number => "numbers",
            Self::Amount => "amounts",
            Self::Date => "dates",
            Self::Empty => "nothing",
        }
    }
}

/// A list as it is on the page. The page is not trusted: nothing here says
/// more than what a person could read there.
#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct RawList {
    pub kind: ListKind,
    pub name: String,
    pub shape: String,
    /// The names of the columns. Empty when the page marks none.
    pub headers: Vec<String>,
    pub rows: Vec<Vec<String>>,
    /// All rows, also those that were not read, and those that the page itself
    /// says it has.
    pub total: usize,
    /// The one that the person pointed at.
    pub this: bool,
}

/// A list with a name for every column and the same number of cells in each row.
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct Table {
    pub sources: Vec<String>,
    pub rows: Vec<Vec<String>>,
    /// Rows with another number of cells, such as a total.
    pub odd: usize,
    /// How many rows the page says that it has.
    pub total: usize,
}

const MONTHS: &[&str] = &[
    "jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec",
    // German, French, Spanish, Dutch and Italian where they differ
    "mär", "mai", "okt", "dez", "fév", "fev", "avr", "juin", "juil", "aoû", "aou", "déc", "ene",
    "abr", "ago", "dic", "mrt", "mei", "gen", "mag", "giu", "lug", "set", "ott",
];
const DAYS: &[&str] = &[
    "today",
    "yesterday",
    "heute",
    "gestern",
    "aujourd'hui",
    "hier",
    "hoy",
    "ayer",
    "vandaag",
    "gisteren",
    "oggi",
    "ieri",
];
const CURRENCIES: &[&str] = &[
    "eur", "usd", "gbp", "chf", "cad", "aud", "jpy", "cny", "inr", "sek", "nok", "dkk", "pln",
    "czk", "huf", "ron", "bgn", "try", "amd", "brl", "mxn", "zar", "kr", "zł", "kč", "lei", "fr",
];

/// A cell that says that there is nothing.
fn blank(cell: &str) -> bool {
    let cell = cell.trim();
    cell.is_empty()
        || cell.eq_ignore_ascii_case("n/a")
        || cell.chars().all(|c| "-–—?.…".contains(c))
}

fn is_number(cell: &str) -> bool {
    let cell = cell.trim().trim_end_matches('%').trim_end();
    let bare = cell.trim_start_matches(['-', '+', '−']).trim_start();
    let groups = |c: char| ".,' \u{a0}\u{202f}’".contains(c);
    let digits = bare.chars().filter(char::is_ascii_digit).count();
    // A phone number or an IBAN is no quantity.
    (1..=15).contains(&digits)
        && bare.starts_with(|c: char| c.is_ascii_digit() || c == '.' || c == ',')
        && bare.chars().all(|c| c.is_ascii_digit() || groups(c))
}

fn is_amount(cell: &str) -> bool {
    let cell = cell.trim().to_lowercase();
    let is_sign = |c: char| "€$£¥₹₽₺₩₴₪֏฿".contains(c);
    let without: String = cell.chars().filter(|c| !is_sign(*c)).collect();
    if without.len() < cell.len() {
        // `R$ 5` and `US$ 5`
        let bare = without.trim_matches(|c: char| c.is_alphabetic() || c.is_whitespace());
        return is_number(bare);
    }
    CURRENCIES.iter().any(|code| {
        let bare = cell
            .strip_prefix(code)
            .or_else(|| cell.strip_suffix(code))
            .or_else(|| cell.strip_suffix('.').and_then(|c| c.strip_suffix(code)));
        bare.is_some_and(is_number)
    })
}

pub(super) fn is_date(cell: &str) -> bool {
    let cell = cell.trim().to_lowercase();
    if cell.chars().count() > 40 {
        return false;
    }
    if DAYS.iter().any(|day| cell.starts_with(day)) {
        return true;
    }
    let parts: Vec<&str> = cell
        .split(|c: char| !c.is_alphanumeric())
        .filter(|part| !part.is_empty())
        .collect();
    let numbers: Vec<u32> = parts.iter().filter_map(|part| part.parse().ok()).collect();
    let month = parts.iter().any(|part| {
        part.chars().next().is_some_and(char::is_alphabetic)
            && part.chars().count() <= 10
            && MONTHS.iter().any(|name| part.starts_with(name))
    });
    let named = month && !numbers.is_empty() && numbers.iter().any(|n| (1..=31).contains(n));
    if named {
        return true;
    }
    // `2026-12-24`, `24/12/2026`, `24.12.26 14:30`, `2026-12-24T14:30:00Z`
    let date = cell.split(['t', ' ']).next().unwrap_or("");
    let Some(sign) = date.chars().find(|c| !c.is_ascii_digit()) else {
        return false;
    };
    let cells: Vec<Option<u32>> = date
        .trim_end_matches([',', sign])
        .split(sign)
        .map(|part| part.parse().ok())
        .collect();
    let day = |n: u32| (1..=31).contains(&n);
    match (sign, cells.as_slice()) {
        ('-' | '/' | '.', [Some(a), Some(b), Some(c)]) => {
            (*a >= 1000 && day(*b) && day(*c)) || (day(*a) && day(*b) && (*c >= 1000 || *c < 100))
        }
        _ => false,
    }
}

fn kind_of_cell(cell: &str) -> ColumnKind {
    if is_date(cell) {
        ColumnKind::Date
    } else if is_amount(cell) {
        ColumnKind::Amount
    } else if is_number(cell) {
        ColumnKind::Number
    } else {
        ColumnKind::Text
    }
}

/// What nearly all values of a column are.
pub fn kind_of<'a>(cells: impl Iterator<Item = &'a str>) -> ColumnKind {
    let mut count: HashMap<&'static str, (ColumnKind, usize)> = HashMap::new();
    let mut all = 0;
    for cell in cells.filter(|cell| !blank(cell)) {
        let kind = kind_of_cell(cell);
        count.entry(kind.name()).or_insert((kind, 0)).1 += 1;
        all += 1;
    }
    if all == 0 {
        return ColumnKind::Empty;
    }
    let of = |kind: ColumnKind| count.get(kind.name()).map_or(0, |(_, count)| *count);
    // `€ 12` and a bare `0` are both amounts.
    let amounts = of(ColumnKind::Amount);
    let most = |found: usize| found * 5 >= all * 4;
    if most(of(ColumnKind::Date)) {
        ColumnKind::Date
    } else if most(of(ColumnKind::Number)) {
        ColumnKind::Number
    } else if amounts > 0 && most(amounts + of(ColumnKind::Number)) {
        ColumnKind::Amount
    } else {
        ColumnKind::Text
    }
}

pub(super) fn tidy(text: &str) -> String {
    let words: Vec<&str> = text.split_whitespace().collect();
    words.join(" ")
}

/// Whether the first row names the columns, on a page that does not say so.
fn first_row_names(rows: &[Vec<String>]) -> bool {
    let Some((first, rest)) = rows.split_first() else {
        return false;
    };
    let texts = first
        .iter()
        .all(|cell| !blank(cell) && kind_of_cell(cell) == ColumnKind::Text);
    let other = |at: usize| {
        let cells = rest
            .iter()
            .filter_map(|row| row.get(at).map(String::as_str));
        !matches!(kind_of(cells), ColumnKind::Text | ColumnKind::Empty)
    };
    texts && !rest.is_empty() && (0..first.len()).any(other)
}

/// The list with a name for each column.
pub fn table_of(raw: &RawList) -> Table {
    let mut rows: Vec<Vec<String>> = raw
        .rows
        .iter()
        .map(|row| row.iter().map(|cell| tidy(cell)).collect())
        .collect();
    let mut headers: Vec<String> = raw.headers.iter().map(|name| tidy(name)).collect();
    if headers.is_empty() {
        if raw.kind == ListKind::Table && first_row_names(&rows) {
            headers = rows.remove(0);
        } else {
            // As many as most rows have.
            let mut counts: HashMap<usize, usize> = HashMap::new();
            for row in &rows {
                *counts.entry(row.len()).or_default() += 1;
            }
            let usual = counts.into_iter().max_by_key(|(len, count)| (*count, *len));
            headers = vec![String::new(); usual.map_or(0, |(len, _)| len)];
        }
    }
    let mut seen: HashMap<String, usize> = HashMap::new();
    let sources: Vec<String> = headers
        .iter()
        .enumerate()
        .map(|(at, name)| {
            if name.is_empty() {
                return format!("#{}", at + 1);
            }
            let count = seen.entry(name.clone()).or_default();
            *count += 1;
            if *count == 1 {
                name.clone()
            } else {
                format!("{name} #{count}")
            }
        })
        .collect();
    let before = rows.len();
    rows.retain(|row| row.len() == sources.len() && row.iter().any(|cell| !cell.is_empty()));
    let odd = before - rows.len();
    Table {
        sources,
        rows,
        odd,
        total: raw.total,
    }
}

impl Table {
    pub(super) fn kind(&self, at: usize) -> ColumnKind {
        kind_of(
            self.rows
                .iter()
                .filter_map(|row| row.get(at).map(String::as_str)),
        )
    }

    /// The same word in every row, under no name: a button such as "Open".
    fn is_buttons(&self, at: usize) -> bool {
        let first = self.rows.first().and_then(|row| row.get(at));
        self.sources[at].starts_with('#')
            && self.rows.len() > 1
            && self.rows.iter().all(|row| row.get(at) == first)
    }

    /// The columns as a person sees them the first time. `Column 3` needs a name.
    pub(super) fn columns(&self) -> Vec<WebsiteColumn> {
        let names = suggested(&self.sources);
        let columns = self.sources.iter().enumerate().map(|(at, source)| {
            let kind = self.kind(at);
            WebsiteColumn {
                source: source.clone(),
                name: names[at].clone(),
                kind,
                read: kind != ColumnKind::Empty && !self.is_buttons(at),
            }
        });
        columns.collect()
    }
}

/// A name for each column. In a list of blocks, only the code of the page has
/// words for its parts: `li>span.unit-price` is a unit price.
fn suggested(sources: &[String]) -> Vec<String> {
    let mut names: Vec<String> = Vec::new();
    for (at, source) in sources.iter().enumerate() {
        let part = source.rsplit('>').next().unwrap_or("");
        let words = part.split(" #").next().unwrap_or("");
        let name = if source.starts_with('#') {
            String::new()
        } else if !source.contains('>') {
            source.chars().take(60).collect()
        } else if let Some((_, class)) = words.split_once('.') {
            let text = tidy(&class.replace(['-', '_'], " "));
            let mut letters = text.chars();
            let first = letters.next().map(|c| c.to_uppercase().to_string());
            first.map_or(String::new(), |first| first + letters.as_str())
        } else if words.starts_with('h') && words.len() == 2 {
            "Title".into()
        } else {
            String::new()
        };
        let taken = names.iter().any(|other| other.eq_ignore_ascii_case(&name));
        names.push(if name.is_empty() || taken {
            format!("Column {}", at + 1)
        } else {
            name
        });
    }
    names
}

/// The chosen columns that this list does not have.
pub(super) fn missing<'a>(export: &'a WebsiteExport, sources: &[String]) -> Vec<&'a WebsiteColumn> {
    export
        .columns
        .iter()
        .filter(|column| column.read && !sources.contains(&column.source))
        .collect()
}

/// How a message names a column: as the page does, or as the person did.
fn label(column: &WebsiteColumn) -> String {
    let nameless = column.source.starts_with('#') || column.source.contains('>');
    shown(if nameless {
        &column.name
    } else {
        &column.source
    })
}

fn listed(names: &[String]) -> String {
    match names {
        [] => String::new(),
        [one] => one.clone(),
        [front @ .., last] => format!("{} and {last}", front.join(", ")),
    }
}

/// Where the chosen columns are on this page, or what is different.
pub(super) fn compare(export: &WebsiteExport, table: &Table) -> Result<Vec<usize>, Stop> {
    let changed = |message: String| Stop::new(Why::Changed, message);
    let gone = missing(export, &table.sources);
    if !gone.is_empty() {
        let new = new_columns(export, table);
        let new: Vec<String> = new.iter().map(|name| shown(name)).collect();
        let names: Vec<String> = gone.iter().map(|column| label(column)).collect();
        let mut text = if names.len() == 1 {
            format!("The column {} is no longer on the page.", names[0])
        } else {
            format!("The columns {} are no longer on the page.", listed(&names))
        };
        if new.len() == 1 {
            text.push_str(&format!(
                " There is a new one called {}. Perhaps it got a new name.",
                new[0]
            ));
        } else if !new.is_empty() {
            text.push_str(&format!(" New ones are called {}.", listed(&new)));
        }
        return Err(changed(text));
    }
    let mut places = Vec::new();
    for column in export.columns.iter().filter(|column| column.read) {
        let Some(at) = table.sources.iter().position(|s| *s == column.source) else {
            continue;
        };
        let now = table.kind(at);
        if other_content(column.kind, now, table.rows.len()) {
            return Err(changed(format!(
                "The column {} had {} when you showed it. Now it has {}.",
                label(column),
                column.kind.name(),
                now.name(),
            )));
        }
        places.push(at);
    }
    // Without names, the number of columns is all that says it is the same list.
    let nameless = export.columns.iter().all(|c| c.source.starts_with('#'));
    if nameless && table.sources.len() != export.columns.len() {
        return Err(changed(format!(
            "The list had {} columns when you showed it. Now it has {}, and they have no names, so Orchevia cannot tell which is which.",
            export.columns.len(),
            table.sources.len()
        )));
    }
    Ok(places)
}

/// Whether a column now holds something else. A list of the day may be short,
/// and a number can be part of any text, so only clear differences count.
fn other_content(shown: ColumnKind, now: ColumnKind, rows: usize) -> bool {
    use ColumnKind::{Amount, Date, Empty, Number, Text};
    match (shown, now) {
        (_, Empty) | (Empty, _) | (Text, Text | Number) | (Date, Date) => false,
        (Text, Amount | Date) => rows >= 3,
        (Number | Amount, Number | Amount) => false,
        (Number | Amount, Date | Text) | (Date, Number | Amount | Text) => true,
    }
}

/// Names of columns that were not there when the list was shown.
pub(super) fn new_columns(export: &WebsiteExport, table: &Table) -> Vec<String> {
    table
        .sources
        .iter()
        .filter(|source| !source.starts_with('#') && !source.contains('>'))
        .filter(|source| {
            !export
                .columns
                .iter()
                .any(|column| column.source == **source)
        })
        .cloned()
        .collect()
}

/// The name of a list as it is stored: its caption or the heading above it.
pub(super) fn heading(list: &RawList) -> String {
    tidy(&list.name).chars().take(MAX_LABEL).collect()
}

/// The months in a heading, also shortened. In English, German, French, Spanish,
/// Dutch, Italian and Portuguese.
const MONTH_WORDS: &str = "january february march april may june july august september october
november december jan feb mar apr jun jul aug sep sept oct nov dec
januar jänner februar märz mai juni juli oktober dezember mär okt dez
janvier février mars avril juin juillet août septembre octobre novembre décembre janv févr avr
juil déc
enero febrero marzo abril mayo junio julio agosto septiembre octubre noviembre diciembre ene abr
ago dic
januari februari maart mei augustus mrt
gennaio febbraio aprile maggio giugno luglio settembre ottobre dicembre giu lug ott
janeiro fevereiro março maio junho julho setembro outubro novembro dezembro";

/// The days of the week, in the same languages.
const DAY_WORDS: &str =
    "monday tuesday wednesday thursday friday saturday sunday mon tue wed thu fri sat sun
montag dienstag mittwoch donnerstag freitag samstag sonntag
lundi mardi mercredi jeudi vendredi samedi dimanche
lunes martes miércoles jueves viernes sábado domingo
maandag dinsdag woensdag donderdag vrijdag zaterdag zondag
lunedì martedì mercoledì giovedì venerdì sabato domenica";

/// `12`, `1.204`, `24/12/2026` and `14:30`, and also `24th`, `1er` and `9h30`.
fn is_count(word: &str) -> bool {
    let letters: String = word.chars().filter(|c| c.is_alphabetic()).collect();
    let around = ["", "st", "nd", "rd", "th", "er", "e", "h", "am", "pm"];
    word.starts_with(|c: char| c.is_ascii_digit())
        && around.contains(&letters.to_lowercase().as_str())
}

fn is_date_word(word: &str) -> bool {
    is_one_of(MONTH_WORDS, word) || is_one_of(DAY_WORDS, word)
}

/// A number directly after one of these says which one it is: `Account 123`. Only
/// one of each, as `Orders 12` counts them. In the five languages of the app.
const NAMING: &str = "account customer client project order contract invoice quote supplier vendor
member case ticket policy branch store card iban visa mastercard
konto kontos kunde projekt auftrag bestellung vertrag rechnung angebot lieferant mitglied mandant akte
filiale karte
compte projet commande contrat facture fournisseur dossier adhérent magasin agence carte
rekening klant cliënt bestelling opdracht factuur offerte leverancier lid polis winkel filiaal kaart
cuenta cliente proyecto pedido contrato factura presupuesto proveedor socio expediente póliza
tienda sucursal tarjeta
no nr n nº num núm number numéro numero número nummer id ref réf reference référence referenz
referentie referencia";

/// `ending in` and the like, between such a word and its number.
const ENDING: &str = "ending ends end
endung endet endend endziffer endziffern
terminant termine finissant finit
eindigend eindigt
terminada terminado termina acabada acabado acaba";
/// These say it only right after such a word: `Account is 1234`.
const LAST: &str = "last is letzte letzten ist derniers est laatste últimos últimas es";
const JOINING: &str = "in on with the by digits four
mit auf der den die lautet ziffern vier
se par en avec les dont sont chiffres quatre
op met de cijfers vier
con los las por dígitos cifras cuatro";

/// What a list has many of. A number before one of these counts them.
const COUNTED: &str = "entry entries item items result results row rows record records hit hits
eintrag einträge ergebnis ergebnisse treffer zeile zeilen datensatz datensätze
entrée entrées résultat résultats ligne lignes élément éléments
resultaat resultaten regel regels rij rijen vermelding vermeldingen
entrada entradas resultado resultados fila filas registro registros elemento elementos
total gesamt totaal insgesamt";

fn is_one_of(words: &str, word: &str) -> bool {
    let word = word.to_lowercase();
    words.split_whitespace().any(|one| one == word)
}

/// `Kundennummer`, `Konto-Nr.`, `klantnr.` and `Girokonto` are such words too.
fn is_naming(word: &str) -> bool {
    let word = word.to_lowercase();
    let last = word.rsplit(['-', '/', '.']).next().unwrap_or(&word);
    let ends = ["nummer", "nr", "konto", "rekening", "karte"];
    ends.iter().any(|end| last.ends_with(end)) || is_one_of(NAMING, last)
}

/// `14:30`, `24/12/2026`, `24.12.26` and `2026-12-24`.
fn is_moment(word: &str) -> bool {
    let parts: Option<Vec<u32>> = (word.split(['/', '.', '-']))
        .map(|part| part.parse().ok())
        .collect();
    let day = |day: u32, month: u32| (1..=31).contains(&day) && (1..=31).contains(&month);
    word.contains(':')
        || match parts.as_deref() {
            Some([1900..=2199, month, date]) => day(*date, *month),
            Some([date, month, 0..=99 | 1900..=2199]) => day(*date, *month),
            _ => false,
        }
}

/// What websites put in the place of a digit.
const MASKS: &str = "·•*∙●⋅○■▪‧･＊";

/// How often this sign stands here, also with spaces between, and how many
/// characters that takes.
fn repeated(rest: &[char]) -> (usize, usize) {
    let same = |c: char| {
        rest.first()
            .is_some_and(|sign| c.eq_ignore_ascii_case(sign))
    };
    let run = rest.iter().take_while(|c| same(**c) || c.is_whitespace());
    let run = &rest[..run.count()];
    let last = run.iter().rposition(|c| same(*c)).unwrap_or(0);
    (run.iter().filter(|c| same(**c)).count(), last + 1)
}

/// `Order 1…10 of 23` as `Order 1–10 of 23`.
fn paged(heading: &str) -> String {
    let chars: Vec<char> = heading.chars().collect();
    let (mut out, mut at) = (String::new(), 0);
    while let Some(&sign) = chars.get(at) {
        let (times, len) = repeated(&chars[at..]);
        let is_dots = sign == '…' || (sign == '.' && times > 1);
        if is_dots && is_page(&out, &chars[at + len..]) {
            out.push('–');
            at += len;
        } else {
            out.push(sign);
            at += 1;
        }
    }
    out
}

/// Whether a website hides digits in this heading: `•••• 1234`, `* * * * 1234`,
/// `•1234`, `1234****5678`, `VISAxx1234`, `x 1234`, `1234…`, `... 1234` and `••••`.
fn hides_digits(heading: &str) -> bool {
    let chars: Vec<char> = heading.chars().collect();
    let is_digit = |c: Option<&char>| c.is_some_and(char::is_ascii_digit);
    let is_letter = |c: Option<&char>| c.is_some_and(|c| c.is_alphabetic());
    (0..chars.len()).any(|at| {
        let (times, len) = repeated(&chars[at..]);
        let before = at.checked_sub(1).and_then(|at| chars.get(at));
        let after = &chars[at + len..];
        let number = after.iter().skip_while(|c| c.is_whitespace());
        let digits = number.take_while(|c| c.is_ascii_digit()).count();
        match chars[at] {
            // `Orders · 12` has a sign between two words.
            sign if MASKS.contains(sign) => {
                let count = if sign == '·' { 3 } else { 0 };
                times > 1 || digits > count || is_digit(before) || is_digit(after.first())
            }
            '…' => true,
            '.' | '#' | '_' | '×' => times > 1,
            'x' | 'X' => {
                // `Maxx` and `XXL` hide nothing.
                let is_word = is_letter(before) || is_letter(after.first());
                let is_beside = digits > 0 || is_digit(before);
                let is_one = is_digit(after.first()) || (digits > 0 && !is_letter(before));
                times > 2 || is_one || (times > 1 && (is_beside || !is_word))
            }
            sign => times > 2 && !sign.is_alphanumeric() && !sign.is_whitespace(),
        }
    })
}

/// What stays of a heading that hides digits. Any number in it can say whose list
/// it is, so only a clear end can change: `(12)`, and after a sign that hides no
/// digit `May 2026`, `12 entries` and `11–20 of 23`.
fn beside_hidden(heading: &str, exact: bool) -> &str {
    let is_word = |text: &str| {
        let last = text.split_whitespace().next_back().unwrap_or_default();
        last.ends_with(char::is_alphanumeric) && !last.to_lowercase().ends_with('x')
    };
    let mut left = heading.trim_end();
    if let Some((before, count)) = left.strip_suffix(')').and_then(|all| all.rsplit_once('(')) {
        let is_short = (1..=3).contains(&count.len());
        if is_short && count.chars().all(|c| c.is_ascii_digit()) && is_word(before) {
            left = before.trim_end();
        }
    }
    let ends = [" – ", " — ", " - ", " | ", ": ", ", "];
    let end = ends
        .iter()
        .filter_map(|sign| Some((left.rfind(sign)?, sign.len())));
    let Some((at, len)) = end.max().filter(|_| !exact) else {
        return left;
    };
    let words: Vec<&str> = left[at + len..].split_whitespace().collect();
    let is_digits = |text: &str| !text.is_empty() && text.chars().all(|c| c.is_ascii_digit());
    let is_number = |text: &str| text.split([',', '.']).all(is_digits);
    let changes = match words[..] {
        [month, year] if is_one_of(MONTH_WORDS, month) => {
            matches!(year.parse::<u32>(), Ok(1900..=2199))
        }
        [count, what] => is_number(count) && is_one_of(COUNTED, what),
        [page, of, all] if is_between(of) => page
            .split_once(['–', '-'])
            .is_some_and(|(from, to)| is_range(from, to, all)),
        _ => false,
    };
    if changes && is_word(&left[..at]) {
        left[..at].trim_end()
    } else {
        left
    }
}

/// `11…20 of 23`, with what stands before and after the dots. Only real pages
/// count: they begin where one before them ended.
fn is_page(before: &str, after: &[char]) -> bool {
    let after: String = after.iter().collect();
    let words: Vec<&str> = after.split_whitespace().take(3).collect();
    let [to, of, all] = words[..] else {
        return false;
    };
    let from = before.trim_end();
    let from = from.rsplit(|c: char| !c.is_ascii_digit()).next();
    let from = from.unwrap_or_default();
    // `1234… 1 of 1` is a hidden number and a page, and so is `4111 01…`.
    let is_even = before.ends_with(char::is_whitespace) == after.starts_with(char::is_whitespace);
    let rest = &before.trim_end()[..before.trim_end().len() - from.len()];
    let is_alone = !rest.trim_end().ends_with(|c: char| c.is_ascii_digit());
    let all = all.trim_end_matches([')', ',', ':']);
    is_even && is_alone && is_one_of("of von sur de van", of) && is_range(from, to, all)
}

/// Whether these are a page of a list: `1`, `10` and `23`.
fn is_range(from: &str, to: &str, all: &str) -> bool {
    let number = |text: &str| match text.starts_with('0') {
        true => None,
        false => text.parse::<u64>().ok(),
    };
    let (Some(from), Some(to), Some(all)) = (number(from), number(to), number(all)) else {
        return false;
    };
    let size = to.saturating_add(1).saturating_sub(from);
    (1..=500).contains(&size) && to <= all && ((from - 1) % size == 0 || to == all)
}

/// `1 of 23`, `1 bis 10`.
fn is_between(word: &str) -> bool {
    let words = "of to von bis sur à de a van tot";
    is_one_of(words, word)
}

/// The words of a heading, each with what stands between it and the one before.
fn words_of(heading: &str) -> Vec<(&str, &str)> {
    let is_break = |c: char| c.is_whitespace() || "()[]–—|·".contains(c);
    let (mut words, mut from, mut done) = (Vec::new(), 0, 0);
    for piece in heading.split_inclusive(is_break) {
        let cut = piece.trim_start_matches(|c: char| !c.is_alphanumeric());
        let start = from + piece.len() - cut.len();
        let word = cut.trim_end_matches(|c: char| !c.is_alphanumeric());
        from += piece.len();
        if !word.is_empty() {
            words.push((&heading[done..start], word));
            done = start + word.len();
        }
    }
    words
}

/// Whether the word at this place belongs to a word like `Account`, with
/// nothing but `ending in` and the like between them. A year can do so too:
/// some accounts end in 2026.
fn is_told(words: &[(&str, &str)], at: usize) -> bool {
    let near = |c: char| c.is_whitespace() || ".:°'\"“”„«»*•…-–—".contains(c);
    let gap = words[at].0;
    let Some(before) = at.checked_sub(1) else {
        return false;
    };
    let last = words[before].1;
    if !gap.chars().all(near) {
        return false;
    }
    if is_naming(last) {
        // `Account: 12 entries` counts them.
        let next = words
            .get(at + 1)
            .is_some_and(|(_, next)| is_one_of(COUNTED, next));
        return !(next && gap.contains([':', '-', '–', '—']));
    }
    // The parts of one number: `BE68 5390 0754`.
    if last.contains(|c: char| c.is_ascii_digit()) {
        return gap.chars().all(char::is_whitespace) && is_told(words, before);
    }
    let start = words[..at].iter().rposition(|(_, word)| is_naming(word));
    let between = &words[start.map_or(0, |start| start + 1)..at];
    let is_end = |word: &str| is_one_of(ENDING, word) || is_one_of(LAST, word);
    let joins = |(gap, word): &(&str, &str)| {
        !gap.contains(['|', '·']) && (is_end(word) || is_one_of(JOINING, word))
    };
    if start.is_some() && between.iter().all(joins) {
        return between.iter().any(|(_, word)| is_end(word));
    }
    // `Account Personal ending in 1234` and `Family Giro ending in 1234`, but not
    // `Account orders of the last 30`.
    let tail = between.iter().rposition(|word| !joins(word));
    (between[tail.map_or(0, |tail| tail + 1)..].iter()).any(|(_, word)| is_one_of(ENDING, word))
}

/// Whether the number at this place is the name of something, such as the 123 of
/// `Account 123 orders` and the 1234 of `Account ending in 1234`. Tomorrow it
/// is still the same, or it is another list.
fn is_name(words: &[(&str, &str)], at: usize) -> bool {
    let (gap, word) = words[at];
    if gap.contains(['#', '№']) {
        return true;
    }
    if !is_told(words, at) || is_moment(word) {
        return false;
    }
    let number = |word: &str| {
        let last = word.rsplit('-').next().unwrap_or(word);
        let digits: String = last.chars().filter(char::is_ascii_digit).collect();
        digits.parse::<u64>().unwrap_or(u64::MAX)
    };
    let own = number(word);
    let next = |more: usize| words.get(at + more).copied();
    // `Order 24 December`, but not `Customer 24, December 2026`.
    let is_day =
        own <= 31 && next(1).is_some_and(|(gap, word)| !gap.contains(',') && is_date_word(word));
    // `Order 1 of 23` and `Order 1–10 of 23` are pages. A year is no count.
    let goes_to = |word: &str| {
        is_count(word) && !(1900..=2199).contains(&number(word)) && number(word) >= own
    };
    let is_part = match (next(1), next(2)) {
        (Some((_, word)), Some((_, end))) if is_between(word) => goes_to(end),
        (Some((gap, end)), _) => ["–", "—"].contains(&gap) && goes_to(end),
        _ => false,
    };
    !is_day && !is_part
}

/// A heading without what changes by itself: `Orders (12)`, `Orders 1–10 of
/// 23` and `Orders of 24 December 2026` are the same one tomorrow.
fn lasting(heading: &str) -> Vec<&str> {
    let words = words_of(heading);
    // `Orders you may cancel` has no date.
    let dated = words.iter().any(|(_, word)| is_count(word));
    let changes = |at: usize| match words[at].1 {
        word if is_count(word) => !is_name(&words, at),
        word => dated && is_date_word(word),
    };
    let left = (0..words.len()).filter(|at| !changes(*at));
    left.map(|at| words[at].1).collect()
}

/// `Invoices 2026 (12)` without the number in brackets, which only counts.
fn uncounted(heading: &str) -> String {
    let mut left = String::new();
    let mut rest = heading;
    while let Some((before, after)) = rest.split_once('(') {
        left.push_str(before);
        rest = match after.split_once(')') {
            Some((inside, after)) if inside.split_whitespace().all(is_count) => after,
            _ => {
                left.push('(');
                after
            }
        };
    }
    left.push_str(rest);
    tidy(&left)
}

/// Whether both headings are the same one. `exact`: another list of the page
/// differed only in its numbers, so they say which one it is: `Invoices 2025`.
fn same_heading(shown: &str, now: &str, exact: bool) -> bool {
    let (one, two) = (paged(shown), paged(now));
    let is_same = if hides_digits(&one) || hides_digits(&two) {
        beside_hidden(&one, exact) == beside_hidden(&two, exact)
    } else if exact {
        uncounted(&one) == uncounted(&two)
    } else {
        lasting(&one) == lasting(&two)
    };
    !shown.is_empty() && !now.is_empty() && (shown == now || is_same)
}

/// Whether another list of the page has this heading with other numbers.
pub(super) fn only_numbers_differ(shown: &str, lists: &[RawList]) -> bool {
    lists
        .iter()
        .map(heading)
        .any(|other| same_heading(shown, &other, false) && !same_heading(shown, &other, true))
}

fn all_lists(export: &WebsiteExport, lists: &[RawList]) -> Vec<(usize, Table)> {
    let same_kind =
        |list: &RawList| list.kind == export.list.kind && list.shape == export.list.shape;
    let lists = lists.iter().enumerate().filter(|(_, list)| same_kind(list));
    lists.map(|(at, list)| (at, table_of(list))).collect()
}

/// How many lists of the page have the columns of the one that was shown.
pub(super) fn alike(export: &WebsiteExport, lists: &[RawList]) -> usize {
    let lists = all_lists(export, lists);
    let fits = lists
        .iter()
        .filter(|(_, table)| missing(export, &table.sources).is_empty());
    fits.count()
}

/// Which list of the page is the one that was shown. One with a heading is only
/// ever the one with this heading. Without one, exactly the same columns tell
/// when another list has them too, now or on the day it was shown.
pub(super) fn which_list(export: &WebsiteExport, lists: &[RawList]) -> Result<usize, Stop> {
    let what = match export.list.kind {
        ListKind::Table => "table",
        ListKind::Cards => "list",
    };
    let name = &export.list.name;
    let has_name = |at: usize| same_heading(name, &heading(&lists[at]), export.list.exact_name);
    let tables = all_lists(export, lists);
    let fits: Vec<&(usize, Table)> = tables
        .iter()
        .filter(|(_, table)| missing(export, &table.sources).is_empty())
        .collect();
    let mut left = fits.clone();
    if !name.is_empty() {
        left.retain(|(at, _)| has_name(*at));
        // The very same heading before one that only counts differently.
        if left.iter().any(|(at, _)| heading(&lists[*at]) == *name) {
            left.retain(|(at, _)| heading(&lists[*at]) == *name);
        }
    }
    let bare = name.is_empty() && (left.len() > 1 || export.list.has_double);
    if bare {
        // It had no heading, so one with a heading is another one.
        left.retain(|(at, _)| heading(&lists[*at]).is_empty());
    }
    if left.len() > 1 || bare {
        let columns = || export.columns.iter().map(|column| &column.source);
        left.retain(|(_, table)| table.sources.iter().eq(columns()));
    }
    // The one with the name can still be there, with other columns.
    if !name.is_empty() && !fits.iter().any(|(at, _)| has_name(*at)) {
        let own = tables.iter().find(|(at, _)| has_name(*at));
        if let Some(stop) = own.and_then(|(_, table)| compare(export, table).err()) {
            return Err(stop);
        }
    }
    let unclear = |message: String| Err(Stop::new(Why::Unclear, message));
    match (left.as_slice(), fits.len()) {
        ([(at, _)], _) => Ok(*at),
        ([], 1) => {
            let own = if name.is_empty() {
                format!("The {what}")
            } else {
                format!("The {what} {}", shown(name))
            };
            Err(Stop::new(
                Why::Changed,
                format!("{own} is not on the page. Another one has the same columns, and Orchevia does not read that one in its place."),
            ))
        }
        ([], count @ 2..) if !name.is_empty() => unclear(format!(
            "The page has {count} {what}s with these columns now, and none of them is called {}. Orchevia cannot tell which one you want.",
            shown(name)
        )),
        (left, count @ 1..) => unclear(format!(
            "The page has {} of these {what}s now, and they look the same. Orchevia cannot tell which one you want.",
            if left.is_empty() { count } else { left.len() }
        )),
        // The nearest one says best what is different.
        (_, 0) => {
            let nearest = tables.iter().max_by_key(|(at, table)| {
                let known = export.columns.iter().filter(|c| table.sources.contains(&c.source));
                (known.count(), has_name(*at))
            });
            let near = nearest.filter(|(at, table)| {
                tables.len() == 1
                    || has_name(*at)
                    || export.columns.iter().any(|c| table.sources.contains(&c.source))
            });
            Err(near
                .and_then(|(_, table)| compare(export, table).err())
                .unwrap_or_else(|| {
                    // A table without rows still has its head. Blocks do not.
                    let empty = match export.list.kind {
                        ListKind::Table => "",
                        ListKind::Cards => " It can be empty now, or the website changed.",
                    };
                    Stop::new(Why::Changed, format!("The {what} is not on the page.{empty}"))
                }))
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn kind(cells: &[&str]) -> ColumnKind {
        kind_of(cells.iter().copied())
    }

    #[test]
    fn values_say_what_a_column_holds() {
        use ColumnKind::*;
        for (cells, expected) in [
            (&["1", "2.500", "1 200,5", "-3", "12 %"][..], Number),
            (&["€ 12.50", "€ 0", "1.234,00 €", "-"], Amount),
            (&["12.50 EUR", "USD 3", "0"], Amount),
            (&["US$ 5", "R$ 7,00"], Amount),
            (&["2026-12-24", "2026-12-24T10:00:00Z"], Date),
            (&["24/12/2026", "1/2/26"], Date),
            (&["24.12.2026 14:30", "Heute"], Date),
            (
                &["24 Dec 2026", "Dec 3, 2026", "3. März 2026", "4 août 2026"],
                Date,
            ),
            (&["Ada Moss", "Ben"], Text),
            (&["A-12", "17"], Text),
            (&["Paid", "Open"], Text),
            (&["+32 470 12 34 56 78 90 11"], Text),
            (&["192.168.1.1.5"], Number),
            (&["", "–", "n/a"], Empty),
            (&[], Empty),
            (&["Marc 5", "Decker"], Text),
        ] {
            assert_eq!(kind(cells), expected, "{cells:?}");
        }
    }

    fn raw(headers: &[&str], rows: &[&[&str]]) -> RawList {
        RawList {
            headers: headers.iter().map(|h| h.to_string()).collect(),
            rows: rows
                .iter()
                .map(|row| row.iter().map(|cell| cell.to_string()).collect())
                .collect(),
            total: rows.len(),
            ..RawList::default()
        }
    }

    #[test]
    fn every_column_gets_a_name_of_its_own() {
        let table = table_of(&raw(
            &["Name", "Total", "Total", ""],
            &[
                &["a", "1", "2", "x"],
                &["Sum: 3"],
                &["", "", "", ""],
                &["b ", " 1\n2", "", ""],
            ],
        ));
        assert_eq!(table.sources, ["Name", "Total", "Total #2", "#4"]);
        assert_eq!(table.rows, [["a", "1", "2", "x"], ["b", "1 2", "", ""]]);
        assert_eq!(table.odd, 2);
        // A first row that names what is below it.
        let table = table_of(&raw(
            &[],
            &[&["Item", "Price"], &["Lamp", "€ 3"], &["Cup", "€ 1"]],
        ));
        assert_eq!(table.sources, ["Item", "Price"]);
        assert_eq!(table.rows.len(), 2);
        let table = table_of(&raw(&[], &[&["Lamp", "red"], &["Cup", "blue"]]));
        assert_eq!(table.sources, ["#1", "#2"]);
        assert_eq!(table_of(&RawList::default()), Table::default());
    }

    fn export(list: &RawList) -> WebsiteExport {
        WebsiteExport {
            columns: table_of(list).columns(),
            list: super::super::WebsiteList {
                name: list.name.clone(),
                ..Default::default()
            },
            ..WebsiteExport::default()
        }
    }

    const HEAD: &[&str] = &["Order", "Customer", "Date", "Amount"];
    const ROWS: &[&[&str]] = &[
        &["1", "Ada", "2026-12-01", "€ 3"],
        &["2", "Ben", "2026-12-02", "€ 4"],
        &["3", "Cleo", "2026-12-03", "€ 5"],
    ];

    fn difference(shown: &RawList, now: &RawList) -> String {
        let export = export(shown);
        let found = which_list(&export, std::slice::from_ref(now));
        match found.and_then(|_| compare(&export, &table_of(now)).map(|_| ())) {
            Ok(()) => String::new(),
            Err(stop) => {
                assert_eq!(stop.why, Why::Changed);
                stop.message
            }
        }
    }

    #[test]
    fn a_renamed_missing_or_swapped_column_is_found() {
        let shown = raw(HEAD, ROWS);
        assert_eq!(difference(&shown, &shown), "");
        assert_eq!(
            difference(&shown, &raw(&["Order", "Customer", "Date", "Total"], ROWS)),
            "The column “Amount” is no longer on the page. There is a new one called “Total”. Perhaps it got a new name."
        );
        assert_eq!(
            difference(&shown, &raw(&["Order", "Customer"], &[&["1", "Ada"]])),
            "The columns “Date” and “Amount” are no longer on the page."
        );
        let swapped: Vec<Vec<&str>> = ROWS.iter().map(|r| vec![r[0], r[1], r[3], r[2]]).collect();
        let swapped: Vec<&[&str]> = swapped.iter().map(Vec::as_slice).collect();
        assert_eq!(
            difference(&shown, &raw(HEAD, &swapped)),
            "The column “Date” had dates when you showed it. Now it has amounts."
        );
        // Whole columns in another order, a new one, and a day without orders.
        let moved: Vec<Vec<&str>> = ROWS
            .iter()
            .map(|r| vec![r[3], "x", r[0], r[1], r[2]])
            .collect();
        let moved: Vec<&[&str]> = moved.iter().map(Vec::as_slice).collect();
        let other = raw(&["Amount", "Channel", "Order", "Customer", "Date"], &moved);
        assert_eq!(difference(&shown, &other), "");
        assert_eq!(new_columns(&export(&shown), &table_of(&other)), ["Channel"]);
        assert_eq!(
            compare(&export(&shown), &table_of(&other)).unwrap(),
            [2, 3, 4, 0]
        );
        assert_eq!(difference(&shown, &raw(HEAD, &[])), "");
    }

    #[test]
    fn a_column_that_nobody_chose_may_change() {
        let shown = raw(HEAD, ROWS);
        let mut export = export(&shown);
        export.columns[3].read = false;
        let now = table_of(&raw(&["Order", "Customer", "Date", "Total"], ROWS));
        assert_eq!(compare(&export, &now).unwrap(), [0, 1, 2]);
    }

    #[test]
    fn two_lists_that_look_the_same_are_never_guessed() {
        let mut shown = raw(HEAD, ROWS);
        shown.name = "Orders".into();
        let export = export(&shown);
        let mut other = shown.clone();
        let both = [shown.clone(), other.clone()];
        assert_eq!(which_list(&export, &both).unwrap_err().why, Why::Unclear);
        // Another heading or other columns tell them apart.
        other.name = "Archive".into();
        assert_eq!(which_list(&export, &[other.clone(), shown.clone()]), Ok(1));
        assert_eq!(
            which_list(&export, &[raw(&["A"], &[&["1"]]), shown.clone()]),
            Ok(1)
        );
        let gone = which_list(&export, &[raw(&["A"], &[&["1"]]), raw(&["B"], &[&["1"]])]);
        assert_eq!(gone.unwrap_err().message, "The table is not on the page.");
        assert_eq!(
            which_list(&export, &[]).unwrap_err().message,
            "The table is not on the page."
        );
    }

    /// The same list with one more column.
    fn wider(list: &RawList, name: &str) -> RawList {
        let mut wider = list.clone();
        wider.headers.push(name.into());
        for row in &mut wider.rows {
            row.push("€ 1".into());
        }
        wider
    }

    #[test]
    fn a_new_column_never_leads_to_another_table() {
        let named = |name: &str| RawList {
            name: name.into(),
            ..raw(HEAD, ROWS)
        };
        let (open, closed) = (named("Open orders"), named("Closed orders"));
        let shown = export(&open);
        assert_eq!(which_list(&shown, &[closed.clone(), open.clone()]), Ok(1));
        // Only the other table still has exactly the same columns.
        let open = wider(&open, "Tax");
        assert_eq!(which_list(&shown, &[closed.clone(), open.clone()]), Ok(1));
        // A count behind the name is still the same name.
        let counted = RawList {
            name: "Open orders (3)".into(),
            ..open.clone()
        };
        assert_eq!(which_list(&shown, &[closed.clone(), counted]), Ok(1));
        // With another heading too, nothing says any more which one it is.
        let renamed = RawList {
            name: "To do".into(),
            ..open.clone()
        };
        let stop = which_list(&shown, &[closed.clone(), renamed]).unwrap_err();
        assert_eq!(stop.why, Why::Unclear);
        assert!(stop.message.contains("“Open orders”"), "{}", stop.message);
        // The columns decide between two with the same heading.
        let both = [open.clone(), named("Open orders")];
        assert_eq!(which_list(&shown, &both), Ok(1));

        // A table without a heading: the columns point to one that has another.
        let bare = named("");
        let shown = export(&bare);
        assert_eq!(which_list(&shown, &[closed.clone(), bare.clone()]), Ok(1));
        let stop = which_list(&shown, &[closed, wider(&bare, "Tax")]).unwrap_err();
        assert_eq!(stop.why, Why::Unclear);
    }

    #[test]
    fn a_changed_table_is_not_replaced_by_a_new_one() {
        let named = |name: &str, head: &[&str]| RawList {
            name: name.into(),
            ..raw(head, ROWS)
        };
        let shown = export(&named("Open orders", HEAD));
        let mut head = HEAD.to_vec();
        head[1] = "Client";
        let lists = [named("Closed orders", HEAD), named("Open orders", &head)];
        let stop = which_list(&shown, &lists).unwrap_err();
        assert_eq!(stop.why, Why::Changed);
        assert!(stop.message.contains("Client"), "{}", stop.message);
        // Only another one has these columns now. It is never read in its place.
        for left in [&lists[..1], &[named("", HEAD)]] {
            let stop = which_list(&shown, left).unwrap_err();
            assert_eq!(stop.why, Why::Changed);
            let says = "“Open orders” is not on the page";
            assert!(stop.message.contains(says), "{}", stop.message);
        }
    }

    /// Two lists of the page with one name and other months: then the month says
    /// which one it is, and hidden digits stay as strict as ever.
    #[test]
    fn a_month_can_name_a_list_beside_hidden_digits() {
        let same = |shown: &str, now: &str| same_heading(shown, now, true);
        assert!(same(
            "•••• 1234 – May 2026 (12)",
            "•••• 1234 – May 2026 (7)"
        ));
        assert!(!same("•••• 1234 – May 2026", "•••• 1234 – June 2026"));
        for (shown, now) in [
            ("**** (1234) – May 2026", "**** (5678) – May 2026"),
            ("**** (123) – May 2026", "**** (456) – May 2026"),
            ("**** (123)", "**** (456)"),
        ] {
            assert!(!same(shown, now), "{shown} and {now}");
            assert!(!same_heading(shown, now, false), "{shown} and {now}");
        }
    }

    #[test]
    fn a_heading_is_the_same_with_another_count_or_date() {
        let named = |name: &str| RawList {
            name: name.into(),
            ..raw(HEAD, ROWS)
        };
        let found = |shown: &str, now: &str| which_list(&export(&named(shown)), &[named(now)]);
        for (shown, now) in [
            ("Orders (12)", "Orders (7)"),
            ("Orders (12)", "Orders"),
            ("12 orders", "1.204 orders"),
            ("Orders 1–10 of 23", "Orders 11–20 of 24"),
            ("Orders of 2026-12-24", "Orders of 2027-01-02"),
            ("Orders on 24/12/2026, 14:30", "Orders on 2/1/2027, 9:05"),
            ("Orders of 24 December 2026", "Orders of 2 January 2027"),
            (
                "Orders of December 24th, 2026",
                "Orders of January 2nd, 2027",
            ),
            (
                "Bestellungen vom 24. Dezember 2026",
                "Bestellungen vom 1. März 2027",
            ),
            ("December 2026", "January 2027"),
            ("Thursday 24 December: orders", "Friday 25 December: orders"),
            // Also next to a word that a number can name.
            ("12 open invoices", "9 open invoices"),
            ("Orders 12", "Orders 7"),
            ("Orders: 12", "Orders: 7"),
            ("Customer (12)", "Customer (7)"),
            ("Customer | 12", "Customer | 7"),
            ("Order 24 December 2026", "Order 2 January 2027"),
            ("Order 24/12/2026", "Order 02/01/2027"),
            ("Order 2026-12-24, 14:30", "Order 2027-01-02, 9:05"),
            ("Order 1 of 23", "Order 2 of 24"),
            ("Order 1–10 of 23", "Order 11–20 of 24"),
            ("Order 1…10 of 23", "Order 11…20 of 24"),
            ("Orders 1 ... 10 of 23", "Orders 21 ... 24 of 24"),
            ("Order 1-10 of 23", "Order 11-20 of 24"),
            ("Kunden 12", "Kunden 7"),
            ("Customer (1204)", "Customer (1310)"),
            // What stands directly before or after it says what it counts.
            ("Customer list: 1204 entries", "Customer list: 1310 entries"),
            ("Customer list 1204", "Customer list 1310"),
            ("Customer: 1204 entries", "Customer: 1310 entries"),
            ("Account overview – 2024", "Account overview – 2025"),
            ("Account with 1204 results", "Account with 1310 results"),
            ("Kundenliste: 1204 Einträge", "Kundenliste: 1310 Einträge"),
            ("Konto Umsätze: 1204 Treffer", "Konto Umsätze: 1310 Treffer"),
            ("Compte client : 1204 lignes", "Compte client : 1310 lignes"),
            (
                "Rekening overzicht: 1204 regels",
                "Rekening overzicht: 1310 regels",
            ),
            ("Cuenta resumen: 1204 filas", "Cuenta resumen: 1310 filas"),
            (
                "Customer list: 1,204 entries",
                "Customer list: 1,310 entries",
            ),
            ("Order overview 2026", "Order overview 2027"),
            ("Order overview 12/2026", "Order overview 1/2027"),
            ("Order list 1 of 1204", "Order list 2 of 1310"),
            (
                "Order list 1001–1050 of 2300",
                "Order list 1051–1100 of 2310",
            ),
            // The name stays, and the count beside it changes.
            ("Account 5678 – 1204 orders", "Account 5678 – 1310 orders"),
            ("Account 5678: 1204 orders", "Account 5678: 1310 orders"),
            (
                "Account ending in 5678 (1204)",
                "Account ending in 5678 (1310)",
            ),
            ("Account 123 orders (12)", "Account 123 orders (7)"),
            ("Account 123: 12 orders", "Account 123: 7 orders"),
            (
                "Account orders, last 12 entries",
                "Account orders, last 7 entries",
            ),
            (
                "Account Personal •••• 1234 (12)",
                "Account Personal •••• 1234 (7)",
            ),
            ("Orders · 12", "Orders · 7"),
            ("Size XXL (12)", "Size XXL (7)"),
            ("Exxon orders 12", "Exxon orders 7"),
            // Beside hidden digits, only a clear end can change.
            ("Card •••• 1234: 12 entries", "Card •••• 1234: 7 entries"),
            ("•••• 1234 – 11–20 of 23", "•••• 1234 – 21–24 of 24"),
            ("•••• 1234 – 1…10 of 23", "•••• 1234 – 11…20 of 24"),
            ("•••• 1234 – May 2026 (12)", "•••• 1234 – June 2026 (7)"),
            ("Project 7, December 2026", "Project 7, January 2027"),
            ("Orders of customer #12 (3)", "Orders of customer #12 (4)"),
        ] {
            assert_eq!(found(shown, now), Ok(0), "{shown} and {now}");
        }
        for (shown, now) in [
            ("Orders (12)", "Closed orders (12)"),
            ("Open orders", "Orders"),
            ("Orders", "Orders to pay"),
            ("Orders of December 2026", "Invoices of December 2026"),
            ("Orders", "12"),
            ("Orders", ""),
            // These only begin like the name of a month.
            ("Settled orders (12)", "Orders (12)"),
            ("Orders you may cancel", "Orders you cancel"),
            // The number says whose list it is.
            ("Account 123 orders", "Account 456 orders"),
            ("Account 123 orders (12)", "Account 456 orders (12)"),
            ("Account 123 orders", "Account orders"),
            ("Orders (customer 123)", "Orders (customer 456)"),
            ("Customer: 123", "Customer: 456"),
            ("Customer 24, December 2026", "Customer 25, December 2026"),
            ("Account 123 – 200 orders", "Account 456 – 500 orders"),
            ("Order 2026-0417", "Order 2026-0499"),
            ("Account no. 12 orders", "Account no. 13 orders"),
            ("Orders #12", "Orders #13"),
            ("Orders # 12", "Orders # 13"),
            ("Konto-Nr. 12", "Konto-Nr. 13"),
            ("Kundennummer 12", "Kundennummer 13"),
            ("Rechnungen für Kunde 12", "Rechnungen für Kunde 13"),
            ("Commandes du client 12", "Commandes du client 13"),
            ("Compte n° 12", "Compte n° 13"),
            ("Bestellingen van klant 12", "Bestellingen van klant 13"),
            ("Pedidos del cliente 12", "Pedidos del cliente 13"),
            ("Cuenta núm. 12", "Cuenta núm. 13"),
            // Small words in between do not change that, and a year can be the
            // number of an account.
            ("Account ending in 2024", "Account ending in 2025"),
            ("Account (ending in 2024)", "Account (ending in 2025)"),
            ("Account ending in 12", "Account ending in 13"),
            ("Account ···· 2024", "Account ···· 2025"),
            ("Account XXXX 2024", "Account XXXX 2025"),
            ("Account number: 2024", "Account number: 2025"),
            ("Account - 2024", "Account - 2025"),
            ("Contract no. 2024", "Contract no. 2025"),
            ("Visa card ending in 2024", "Visa card ending in 2025"),
            ("IBAN BE68 5390 2024 7034", "IBAN BE68 5390 2025 7034"),
            (
                "Konto mit den letzten Ziffern 2024",
                "Konto mit den letzten Ziffern 2025",
            ),
            ("Kreditkarte endet auf 2024", "Kreditkarte endet auf 2025"),
            ("Carte se terminant par 2024", "Carte se terminant par 2025"),
            (
                "Kaart met laatste cijfers 2024",
                "Kaart met laatste cijfers 2025",
            ),
            ("Tarjeta terminada en 2024", "Tarjeta terminada en 2025"),
            // In doubt it stops.
            ("Account 2024 entries", "Account 2025 entries"),
            (
                "Transactions for account ending in 1234",
                "Transactions for account ending in 5678",
            ),
            (
                "Orders (account ending in 1234)",
                "Orders (account ending in 5678)",
            ),
            (
                "Customer 12, account ending in 1234",
                "Customer 12, account ending in 5678",
            ),
            ("Account •••• 1234", "Account •••• 5678"),
            // Whatever stands before the hidden digits.
            ("Account Personal •••• 1234", "Account Personal •••• 5678"),
            ("•••• 1234 Transactions", "•••• 5678 Transactions"),
            ("xxxx 1234 Transactions", "xxxx 5678 Transactions"),
            (
                "•••• 0012 – May 2026 Transactions",
                "•••• 0013 – May 2026 Transactions",
            ),
            ("Card xxxx 0012 May 2026", "Card xxxx 0013 May 2026"),
            ("Transactions • • • • 1234", "Transactions • • • • 5678"),
            ("Transactions x x x x 1234", "Transactions x x x x 5678"),
            ("Transactions ...1234", "Transactions ...5678"),
            ("Transactions …1234 (12)", "Transactions …5678 (12)"),
            ("Transactions 1234…5678", "Transactions 1234…9012"),
            ("Transactions 1234...5678", "Transactions 1234...9012"),
            ("Transactions 1234****5678", "Transactions 1234****9012"),
            ("Transactions 1234 ****", "Transactions 5678 ****"),
            ("Transactions (1234…5678)", "Transactions (1234…9012)"),
            ("Transactions 1234 … 5678", "Transactions 1234 … 9012"),
            ("Transactions 1234 ... 5678", "Transactions 1234 ... 9012"),
            ("Transactions . . . 1234", "Transactions . . . 5678"),
            ("Transactions 1234 . . .", "Transactions 5678 . . ."),
            ("Transactions 1234…", "Transactions 5678…"),
            ("Transactions 1234… 1 of 1", "Transactions 5678… 1 of 1"),
            ("Transactions 4111 22…", "Transactions 5555 22…"),
            (
                "Transactions 4111 00… 1 of 1",
                "Transactions 5555 00… 1 of 1",
            ),
            ("Transactions 4111 01…1 of 1", "Transactions 5555 01…1 of 1"),
            (
                "Transactions 4111 22XX XXXX 1234",
                "Transactions 5555 22XX XXXX 1234",
            ),
            (
                "Transactions 12-24-56 •••• 1234",
                "Transactions 20-11-31 •••• 1234",
            ),
            (
                "Transactions 1234 to •••• 5678",
                "Transactions 4321 to •••• 5678",
            ),
            ("Transactions •1234", "Transactions •5678"),
            ("Transactions 1234·5678", "Transactions 1234·9012"),
            ("Transactions **** (1234)", "Transactions **** (5678)"),
            ("Transactions **** (123)", "Transactions **** (456)"),
            ("Transactions … 1234", "Transactions … 5678"),
            ("Transactions ••••", "Transactions 5678"),
            ("Transactions xxxx", "Transactions 5678"),
            ("Transactions …", "Transactions 5678"),
            ("Card: ...1234 Total", "Card: ...5678 Total"),
            ("Giro x 1234", "Giro x 5678"),
            ("Giro x 123", "Giro x 456"),
            ("Transfers 1234 to VISAx5678", "Transfers 4321 to VISAx5678"),
            ("Visa • 1234 Total", "Visa • 5678 Total"),
            ("Checking • 123", "Checking • 456"),
            ("Visa · 1234 Total", "Visa · 5678 Total"),
            ("Giro ????1234", "Giro ????5678"),
            (
                "Transfers 1234 to VISAxxxx5678",
                "Transfers 4321 to VISAxxxx5678",
            ),
            (
                "Transfers 1234 to VISAxx 5678",
                "Transfers 4321 to VISAxx 5678",
            ),
            (
                "Shifts •••• 1234 – Monday 2026",
                "Shifts •••• 1234 – Tuesday 2026",
            ),
            ("Transactions XX 1234", "Transactions XX 5678"),
            ("Transactions XX (123)", "Transactions XX (456)"),
            ("Family Giro • 1234", "Family Giro • 5678"),
            ("Transactions ####1234", "Transactions ####5678"),
            (
                "Transfers from 1234 to 4111 22** **** 9876",
                "Transfers from 1234 to 5555 22** **** 9876",
            ),
            (
                "Transfers: 1234 to •••• 5678",
                "Transfers: 4321 to •••• 5678",
            ),
            // Once too often is better than the list of another account.
            ("Card •••• 1234: 12 orders", "Card •••• 1234: 7 orders"),
            ("Family Giro ending in 1234", "Family Giro ending in 5678"),
            (
                "Transactions 4111 22 33 xxxx",
                "Transactions 5555 22 33 xxxx",
            ),
            (
                "Transactions 1234 . . . 5678",
                "Transactions 1234 . . . 9012",
            ),
            (
                "Transfers 1234…5678 to 9876…5432",
                "Transfers 1234…6789 to 9876…5432",
            ),
            ("Umsätze 1234…5678 von 9876", "Umsätze 1234…6789 von 9876"),
            ("Transactions ••••–1234", "Transactions ••••–5678"),
            ("Transactions xxxx: 1234", "Transactions xxxx: 5678"),
            ("Family Giro **** 1234", "Family Giro **** 5678"),
            ("Family Giro xxxx 1234", "Family Giro xxxx 5678"),
            (
                "Account Personal ending in 1234",
                "Account Personal ending in 5678",
            ),
            ("Account BE68 5390 0754 7034", "Account BE68 5390 0754 7035"),
            ("Umsätze für Girokonto 1234", "Umsätze für Girokonto 5678"),
            (
                "Umsätze des Kontos mit Endziffern 1234",
                "Umsätze des Kontos mit Endziffern 5678",
            ),
            (
                "Compte se terminant par 1234",
                "Compte se terminant par 5678",
            ),
            ("Rekening eindigend op 1234", "Rekening eindigend op 5678"),
            (
                "Spaarrekening eindigend op 1234",
                "Spaarrekening eindigend op 5678",
            ),
            ("Cuenta terminada en 1234", "Cuenta terminada en 5678"),
        ] {
            let stop = found(shown, now).unwrap_err();
            assert_eq!(stop.why, Why::Changed, "{shown} and {now}");
            assert!(stop.message.contains(shown), "{}", stop.message);
        }
        // A very long one is stored in a shorter form.
        let long = "Orders and what else there is ".repeat(20);
        let mut shown = export(&named(&long));
        shown.list.name = tidy(&long).chars().take(200).collect();
        assert_eq!(which_list(&shown, &[named(&long)]), Ok(0));
        // The very same heading comes before one with another number.
        let shown = export(&named("Invoices 2026"));
        let years = [named("Invoices 2025"), named("Invoices 2026")];
        assert_eq!(which_list(&shown, &years), Ok(1));
        let later = [named("Invoices 2027"), named("Invoices 2028")];
        assert_eq!(which_list(&shown, &later).unwrap_err().why, Why::Unclear);
    }

    #[test]
    fn parts_of_a_block_get_a_name_from_the_page() {
        let sources = [
            "li>h2",
            "li>div>span.unit-price",
            "li>p",
            "li>p #2",
            "li>em.unit_price",
            "#6",
        ];
        assert_eq!(
            suggested(&sources.map(String::from)),
            [
                "Title",
                "Unit price",
                "Column 3",
                "Column 4",
                "Column 5",
                "Column 6"
            ]
        );
    }

    #[test]
    fn a_column_of_buttons_is_not_read_unless_the_person_wants_it() {
        let rows = |cells: [&str; 3]| cells.map(String::from).to_vec();
        let table = table_of(&RawList {
            headers: rows(["Order", "", "Paid"]),
            rows: vec![rows(["1", "Open", "yes"]), rows(["2", "Open", "yes"])],
            ..RawList::default()
        });
        let read: Vec<bool> = table.columns().iter().map(|column| column.read).collect();
        assert_eq!(read, [true, false, true]);
    }

    #[test]
    fn a_list_without_names_must_keep_its_columns() {
        let shown = raw(&[], &[&["Lamp", "red"], &["Cup", "blue"]]);
        assert_eq!(difference(&shown, &raw(&[], &[&["Bowl", "white"]])), "");
        assert!(difference(&shown, &raw(&[], &[&["Bowl", "white", "big"]]))
            .contains("cannot tell which is which"));
    }
}
