//! What was suggested beside what the person did. Mirrored by
//! `src/lib/alongside-judge.ts`; `src/test/alongside.json` holds both to it.
//!
//! Two things are the same only when that can be seen: the same words in the
//! same kind of place. Whatever cannot be compared is called unclear, with the
//! reason, and never the same.

use super::{
    ActKind, Compare, Deed, DeedKind, Did, How, Item, ItemState, Observation, Suggested, Suggestion,
};
use crate::examples::{text_changes, Change, Part};
use chrono::{DateTime, Duration, Utc};
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Verdict {
    /// The suggestion is not there yet.
    Preparing,
    /// The person still has time to do something.
    Waiting,
    /// Several things that the person did could belong to it.
    Asks,
    /// Only the person can say what they did.
    Open,
    Same,
    Different,
    /// The person did something, and nothing was suggested.
    Omission,
    /// Something was suggested, and the person did nothing.
    FalseAlarm,
    /// It cannot be compared.
    Unclear,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Judged {
    pub verdict: Verdict,
    /// Why, when the verdict alone does not say it.
    #[serde(skip_serializing_if = "String::is_empty")]
    pub why: String,
    /// `then` is what the person did, `now` what was suggested.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub changes: Vec<Change>,
    /// Until when the person has time.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub until: Option<DateTime<Utc>>,
}

impl Judged {
    fn new(verdict: Verdict, why: &str) -> Self {
        Self {
            verdict,
            why: why.into(),
            changes: Vec::new(),
            until: None,
        }
    }
}

impl Compare {
    pub fn is_empty(&self) -> bool {
        self.sent.is_none() && self.folder.is_none() && self.table.is_none()
    }

    /// Whether what the person does instead of such a step can be seen.
    pub(crate) fn sees(&self, kind: ActKind) -> bool {
        match kind {
            ActKind::Mail => self.sent.is_some(),
            ActKind::File => self.folder.is_some(),
            ActKind::Row => self.table.is_some(),
            ActKind::App | ActKind::Message | ActKind::Other | ActKind::Result => false,
        }
    }
}

pub(crate) const NOTHING_BOTH: &str = "Nothing was suggested, and you did nothing.";
const BY_TIME: &str = "Nothing of yours was found in the time that you set.";
const LOOSE: &str = "Something new is there that belongs to no item yet. Was it for this one?";
const SEVERAL: &str = "More than one thing that you did could belong to this item.";
const ONE_MAY: &str = "This could be what you did for this item, but it is not certain.";
const UNSEEN: &str = "Nobody can see here whether you did this too:";
const SAID_OTHER: &str = "You said that you did it differently.";

/// What becomes of an item at this moment.
pub(crate) fn judge(item: &Item, seen: &Observation, now: DateTime<Utc>) -> Judged {
    let nothing = match (&item.state, &item.suggestion) {
        (ItemState::Failed, _) => return Judged::new(Verdict::Unclear, &item.problem),
        (ItemState::Ready, Some(suggestion)) => suggestion.is_nothing(),
        _ => return Judged::new(Verdict::Preparing, ""),
    };
    let Some(did) = &item.did else {
        return undone(item, seen, nothing, now);
    };
    if did.same {
        return Judged::new(Verdict::Same, "");
    }
    match (nothing, did.deeds.is_empty()) {
        (true, true) => Judged::new(Verdict::Same, NOTHING_BOTH),
        (true, false) => Judged {
            changes: did.deeds.iter().map(only_done).collect(),
            ..Judged::new(Verdict::Omission, "")
        },
        (false, true) => Judged::new(Verdict::FalseAlarm, ""),
        (false, false) => both(item, did, seen, now),
    }
}

/// Nobody knows yet what the person did.
fn undone(item: &Item, seen: &Observation, nothing: bool, now: DateTime<Utc>) -> Judged {
    match item.may.len() {
        0 => {}
        1 => return Judged::new(Verdict::Asks, ONE_MAY),
        _ => return Judged::new(Verdict::Asks, SEVERAL),
    }
    let compare = &seen.plan.compare;
    let until = item.at + Duration::hours(i64::from(seen.plan.wait_hours));
    let waits = Judged {
        until: Some(until),
        ..Judged::new(Verdict::Waiting, "")
    };
    // What the person does elsewhere, nobody sees. It must not count as
    // nothing.
    let suggestion = item.suggestion.as_ref();
    let planned = || seen.acts.iter().copied();
    let suggested = suggestion.map(|one| one.acts.iter().map(|act| act.kind));
    let all_seen = match suggested {
        Some(mut kinds) if !nothing => {
            kinds.all(|kind| compare.sees(kind))
                && suggestion.is_some_and(|one| one.untested.is_empty())
        }
        _ => planned().all(|kind| compare.sees(kind)),
    };
    if compare.is_empty() || !all_seen {
        return if now < until && !compare.is_empty() {
            waits
        } else {
            Judged::new(Verdict::Open, "")
        };
    }
    // A look after that time has to say so.
    if now < until || seen.compared_at.is_none_or(|at| at < until) {
        return waits;
    }
    let loose = |deed: &&Deed| deed.at >= item.at && !item.not.contains(&deed.id);
    if seen.loose.iter().any(|deed| loose(&deed)) {
        return Judged::new(Verdict::Asks, LOOSE);
    }
    match nothing {
        true => Judged::new(Verdict::Same, NOTHING_BOTH),
        false => Judged::new(Verdict::FalseAlarm, BY_TIME),
    }
}

fn only_done(deed: &Deed) -> Change {
    let whole = if deed.text.trim().is_empty() {
        &deed.what
    } else {
        &deed.text
    };
    Change {
        part: Part::Action,
        name: deed.what.clone(),
        then: Some(whole.clone()),
        now: None,
    }
}

fn only_suggested(act: &Suggested) -> Change {
    let whole = if act.text.trim().is_empty() {
        &act.what
    } else {
        &act.text
    };
    Change {
        part: Part::Action,
        name: act.what.clone(),
        then: None,
        now: Some(whole.clone()),
    }
}

fn both(item: &Item, did: &Did, seen: &Observation, now: DateTime<Utc>) -> Judged {
    let empty = Vec::new();
    let suggestion = item.suggestion.as_ref();
    let acts = suggestion.map_or(&empty, |one| &one.acts);
    let mut changes = Vec::new();
    let mut unclear = Vec::new();
    if let Some(told) = did.deeds.iter().find(|deed| deed.kind == DeedKind::Told) {
        // They said that it is another one, whatever the words are.
        if !told.text.trim().is_empty() {
            let texts = || acts.iter().filter(|act| !act.text.trim().is_empty());
            let near = texts().max_by_key(|act| shared(&act.text, &told.text));
            changes = match near {
                Some(act) => text_changes(Part::Action, "", &told.text, &act.text),
                None => vec![only_done(told)],
            };
        }
        return Judged {
            changes,
            ..Judged::new(Verdict::Different, SAID_OTHER)
        };
    }
    let mut left = joined(&did.deeds);
    let until = item.at + Duration::hours(i64::from(seen.plan.wait_hours));
    let over = now >= until && seen.compared_at.is_some_and(|at| at >= until);
    let (mut waits, mut elsewhere) = (false, false);
    for act in acts {
        let fits = |deed: &Deed| fits(act.kind, deed.kind);
        // A file is first of all the one with the same name.
        let named = |deed: &Deed| fits(deed) && name_in(&deed.place) == name_in(&act.place);
        let at = (left.iter().position(named)).or_else(|| left.iter().position(fits));
        let Some(deed) = at.map(|at| left.remove(at)) else {
            match seen.plan.compare.sees(act.kind) {
                true if over => changes.push(only_suggested(act)),
                true => waits = true,
                false => {
                    unclear.push(format!("{UNSEEN} {}", act.what));
                    elsewhere |= act.kind == ActKind::Other;
                }
            }
            continue;
        };
        match deed.kind {
            DeedKind::Row => rows(act, &deed, &mut changes),
            DeedKind::File => file(act, &deed, &mut changes, &mut unclear),
            _ => mail(act, &deed, &mut changes, &mut unclear),
        }
    }
    if elsewhere {
        // A program or a web request can be the way in which it does this.
        unclear.extend(left.iter().map(|deed| deed.what.clone()));
    } else {
        changes.extend(left.iter().map(only_done));
    }
    for step in suggestion.iter().flat_map(|one| &one.untested) {
        unclear.push(format!("“{}”: {}", step.step, step.why));
    }
    if waits && changes.is_empty() {
        // The rest may still come.
        return Judged {
            until: Some(until),
            ..Judged::new(Verdict::Waiting, "")
        };
    }
    let why = unclear.join("\n");
    let verdict = match (changes.is_empty(), unclear.is_empty()) {
        (false, _) => Verdict::Different,
        (true, false) => Verdict::Unclear,
        (true, true) => Verdict::Same,
    };
    Judged {
        changes,
        ..Judged::new(verdict, &why)
    }
}

/// Rows of one table are one thing, however many there are.
fn joined(deeds: &[Deed]) -> Vec<Deed> {
    let mut all: Vec<Deed> = Vec::new();
    for deed in deeds {
        let split = |one: &Deed| {
            one.text
                .split_once('\n')
                .filter(|_| one.kind == DeedKind::Row)
                .map(|(head, rows)| (head.to_string(), rows.to_string()))
        };
        let Some((head, rows)) = split(deed) else {
            all.push(deed.clone());
            continue;
        };
        let same = |one: &&mut Deed| split(one).is_some_and(|(other, _)| other == head);
        match all.iter_mut().find(same) {
            Some(one) => one.text = format!("{}\n{rows}", one.text),
            None => all.push(deed.clone()),
        }
    }
    all
}

fn fits(act: ActKind, deed: DeedKind) -> bool {
    match deed {
        DeedKind::Mail => !matches!(act, ActKind::File | ActKind::Row | ActKind::Other),
        DeedKind::File => matches!(act, ActKind::File | ActKind::Result),
        DeedKind::Row => act == ActKind::Row,
        DeedKind::Told => true,
    }
}

/// How many words both have, to find the text that is meant.
fn shared(one: &str, other: &str) -> usize {
    let words: std::collections::HashSet<String> =
        other.split_whitespace().map(str::to_lowercase).collect();
    let seen = one.split_whitespace().map(str::to_lowercase);
    seen.filter(|word| words.contains(word)).count()
}

pub(crate) fn name_in(path: &str) -> &str {
    path.rsplit(['/', '\\']).next().unwrap_or(path)
}

// -- Mails ---------------------------------------------------------------------

/// The lines with which mail programs begin what was written before.
const EARLIER: &[&str] = &[
    "-----original message-----",
    "-----ursprüngliche nachricht-----",
    "-----message d'origine-----",
    "-----oorspronkelijk bericht-----",
    "-----mensaje original-----",
    "________________________________",
];
/// `From: Ada`, and what follows it in such a block.
const FROM: &[&str] = &["from:", "von:", "de:", "de :", "van:"];
const SENT: &[&str] = &[
    "sent:",
    "date:",
    "gesendet:",
    "datum:",
    "envoyé:",
    "envoyé :",
    "date :",
    "verzonden:",
    "enviado:",
    "enviado el:",
    "fecha:",
];
/// `On 3 March at 10:00, Ada wrote:`. Dutch puts the name after the word.
const WROTE: &[&str] = &[
    " wrote",
    " schrieb",
    " a écrit",
    " schreef",
    " escribió",
    " geschreven",
];
const WROTE_AT: &[&str] = &["on ", "am ", "le ", "op ", "el "];

/// What the person wrote themselves, without the mail that they answer and
/// without their signature.
pub(crate) fn own_words(text: &str) -> String {
    let lines: Vec<&str> = text.lines().collect();
    let low: Vec<String> = lines
        .iter()
        .map(|line| line.trim().to_lowercase().replace('’', "'"))
        .collect();
    let begins = |line: &str, all: &[&str]| all.iter().any(|one| line.starts_with(one));
    let wrote = |line: &str| {
        begins(line, WROTE_AT)
            && line.ends_with(':')
            && line.contains(|c: char| c.is_ascii_digit())
            && WROTE.iter().any(|one| line.contains(one))
    };
    let cut = low.iter().enumerate().position(|(at, line)| {
        let next = low.get(at + 1).map_or("", String::as_str);
        // Mail programs break a long line.
        let wrote = wrote(line) || wrote(&format!("{line} {next}"));
        let head = begins(line, FROM) && low[at + 1..].iter().take(3).any(|one| begins(one, SENT));
        lines[at].trim_end() == "--" || EARLIER.contains(&line.as_str()) || wrote || head
    });
    let own = lines[..cut.unwrap_or(lines.len())]
        .iter()
        .filter(|line| !line.trim_start().starts_with('>'));
    own.copied()
        .collect::<Vec<_>>()
        .join("\n")
        .trim()
        .to_string()
}

/// Without line breaks and spaces, which mail programs set as they like.
pub(crate) fn same_words(one: &str, other: &str) -> bool {
    let words = |text: &str| text.split_whitespace().collect::<Vec<_>>().join(" ");
    words(one) == words(other)
}

/// The values of a call, such as `body: Dear Ada, …`.
fn values_of(text: &str) -> Vec<String> {
    let mut values: Vec<String> = Vec::new();
    for line in text.lines() {
        let named = line.split_once(": ").filter(|(name, _)| {
            !name.is_empty()
                && name
                    .chars()
                    .all(|c| c.is_alphanumeric() || c == '_' || c == '-')
        });
        match (named, values.last_mut()) {
            (Some((_, value)), _) => values.push(value.to_string()),
            (None, Some(last)) => {
                last.push('\n');
                last.push_str(line);
            }
            (None, None) => values.push(line.to_string()),
        }
    }
    values
}

fn addresses_in(text: &str) -> Vec<&str> {
    text.split(|c: char| c.is_whitespace() || ",;:<>()[]\"'".contains(c))
        .map(|one| one.trim_matches('.'))
        .filter(|one| {
            one.split_once('@')
                .is_some_and(|(a, b)| !a.is_empty() && !b.is_empty())
        })
        .collect()
}

fn mail(act: &Suggested, deed: &Deed, changes: &mut Vec<Change>, unclear: &mut Vec<String>) {
    let theirs = own_words(&deed.text);
    let (mut suggested, mut to) = (act.text.clone(), act.place.clone());
    if act.kind == ActKind::App {
        // Which of the values is the text, only the words can say.
        let mut values = values_of(&act.text);
        let text = |at: &usize| (shared(&values[*at], &theirs), values[*at].len());
        if let Some(at) = (0..values.len()).max_by_key(text) {
            suggested = values.remove(at);
        }
        let others = values.iter().flat_map(|value| addresses_in(value));
        to = others.collect::<Vec<_>>().join(", ");
    }
    if !deed.unread.is_empty() {
        unclear.push(deed.unread.clone());
    } else if !same_words(&theirs, &suggested) {
        changes.extend(text_changes(Part::Action, "", &theirs, &suggested));
    }
    // Where it is known, a mail to somebody else is another act.
    let wanted = addresses_in(&to);
    let reached = addresses_in(&deed.place);
    let same = |one: &&str| reached.iter().any(|other| other.eq_ignore_ascii_case(one));
    if !wanted.is_empty() && !reached.is_empty() && !wanted.iter().any(same) {
        changes.push(Change {
            part: Part::Action,
            name: "To".into(),
            then: Some(deed.place.clone()),
            now: Some(to),
        });
    }
}

// -- Files ---------------------------------------------------------------------

fn file(act: &Suggested, deed: &Deed, changes: &mut Vec<Change>, unclear: &mut Vec<String>) {
    let (theirs, suggested) = (name_in(&deed.place), name_in(&act.place));
    if !act.adds && !suggested.is_empty() && theirs != suggested {
        changes.push(Change {
            part: Part::Action,
            name: "File name".into(),
            then: Some(theirs.into()),
            now: Some(suggested.into()),
        });
    }
    if !deed.unread.is_empty() {
        unclear.push(deed.unread.clone());
        return;
    }
    // A step that adds to a file suggests only its own part.
    let there = act.adds && !act.text.trim().is_empty() && {
        let flat = |text: &str| text.split_whitespace().collect::<Vec<_>>().join(" ");
        flat(&deed.text).contains(&flat(&act.text))
    };
    if !there {
        changes.extend(text_changes(Part::Action, "", &deed.text, &act.text));
    }
}

// -- Tables --------------------------------------------------------------------

/// The rows of a small table, each with the names of its columns.
pub(crate) fn table_of(text: &str) -> (Vec<String>, Vec<Vec<String>>) {
    let mut rows = crate::data::cells_of(text, crate::data::cell_sign(text));
    rows.retain(|row| row.iter().any(|cell| !cell.trim().is_empty()));
    if rows.is_empty() {
        return (Vec::new(), rows);
    }
    let head = rows.remove(0);
    (head, rows)
}

/// Whether two cells say the same. `1.250,00 €` and `1250 EUR` do; a value
/// that can mean two things is only the same as itself.
pub(crate) fn same_cell(one: &str, other: &str) -> bool {
    use crate::values::{alike, amount, date, Style};
    if alike(one) == alike(other) {
        return true;
    }
    let style = Style::default();
    if let (Ok(Some(a)), Ok(Some(b))) = (date(one, style), date(other, style)) {
        return a == b;
    }
    if let (Ok(Some(a)), Ok(Some(b))) = (amount(one, style), amount(other, style)) {
        // The same number of another currency is another amount.
        let agree = a.currencies.is_empty()
            || b.currencies.is_empty()
            || (a.currencies.len() == 1 && a.currencies == b.currencies);
        return a.amount == b.amount && agree;
    }
    false
}

/// The number of cells that say the same, in columns with the same name.
fn common(names: &[String], row: &[String], others: &[String], other: &[String]) -> usize {
    let cells = names
        .iter()
        .zip(row)
        .filter(|(_, cell)| !cell.trim().is_empty());
    cells
        .filter(|(name, cell)| {
            let there = cell_of(others, other, name);
            there.is_some_and(|there| same_cell(cell, there))
        })
        .count()
}

fn cell_of<'a>(names: &[String], row: &'a [String], name: &str) -> Option<&'a str> {
    let key = crate::data::column_key(name);
    let at = (names.iter()).position(|one| crate::data::column_key(one) == key)?;
    row.get(at).map(|cell| cell.trim())
}

/// Which of the others belongs to each one: those with the most in common
/// first, and none with less than `least`.
fn pairs(
    many: usize,
    others: usize,
    least: usize,
    common: impl Fn(usize, usize) -> usize,
) -> Vec<Option<usize>> {
    let mut all: Vec<(usize, usize, usize)> = (0..many)
        .flat_map(|one| (0..others).map(move |other| (one, other)))
        .map(|(one, other)| (common(one, other), one, other))
        .filter(|(count, ..)| *count >= least)
        .collect();
    all.sort_by_key(|(count, one, other)| (std::cmp::Reverse(*count), *one, *other));
    let mut found = vec![None; many];
    for (_, one, other) in all {
        if found[one].is_none() && !found.contains(&Some(other)) {
            found[one] = Some(other);
        }
    }
    found
}

/// The person was quicker than the suggestion, so their row was in the table
/// when it was prepared. It would have been suggested all the same.
pub(crate) fn was_quicker(suggestion: &mut Suggestion, deed: &Deed) {
    let (own_names, own) = table_of(&deed.text);
    for known in &mut suggestion.known {
        let (names, rows) = table_of(&known.text);
        let sign = crate::data::cell_sign(&known.text);
        let is_theirs = |row: &Vec<String>| {
            let filled = row.iter().filter(|cell| !cell.trim().is_empty()).count();
            let same = |theirs: &Vec<String>| common(&names, row, &own_names, theirs) == filled;
            filled > 0 && own.iter().any(same)
        };
        let (theirs, others): (Vec<_>, Vec<_>) = rows.into_iter().partition(is_theirs);
        if theirs.is_empty() {
            continue;
        }
        let lines = |rows: &[Vec<String>]| {
            let rows = rows.iter().map(|row| crate::data::csv_line(row, sign));
            rows.collect::<Vec<_>>().join("\n")
        };
        let head = crate::data::csv_line(&names, sign);
        let same = |act: &&mut Suggested| act.kind == ActKind::Row && act.node_id == known.node_id;
        match suggestion.acts.iter_mut().find(same) {
            Some(act) => act.text = format!("{}\n{}", act.text, lines(&theirs)),
            None => suggestion.acts.push(Suggested {
                text: format!("{head}\n{}", lines(&theirs)),
                ..known.clone()
            }),
        }
        known.text = format!("{head}\n{}", lines(&others));
        for act in suggestion
            .acts
            .iter_mut()
            .filter(|act| act.node_id == known.node_id)
        {
            act.what = add_rows(table_of(&act.text).1.len(), &act.place);
        }
    }
    (suggestion.known).retain(|known| !table_of(&known.text).1.is_empty());
}

/// `Add 2 rows to /home/ada/orders.csv`
pub(crate) fn add_rows(count: usize, place: &str) -> String {
    match count {
        1 => format!("Add 1 row to {place}"),
        many => format!("Add {many} rows to {place}"),
    }
}

/// The suggested rows beside those of the person.
struct Rows {
    names: Vec<String>,
    suggested: Vec<Vec<String>>,
    own_names: Vec<String>,
    own: Vec<Vec<String>>,
    /// The row of the person for each suggested one.
    pairs: Vec<Option<usize>>,
}

impl Rows {
    fn new(act: &Suggested, deed: &Deed) -> Self {
        let (own_names, own) = table_of(&deed.text);
        let (names, suggested) = table_of(&act.text);
        let pairs = pairs(suggested.len(), own.len(), 0, |one, other| {
            common(&names, &suggested[one], &own_names, &own[other])
        });
        Self {
            names,
            suggested,
            own_names,
            own,
            pairs,
        }
    }

    /// The rows of the person that nobody suggested.
    fn more(&self) -> impl Iterator<Item = &Vec<String>> {
        let own = self.own.iter().enumerate();
        own.filter(|(at, _)| !self.pairs.contains(&Some(*at)))
            .map(|(_, row)| row)
    }
}

fn rows(act: &Suggested, deed: &Deed, changes: &mut Vec<Change>) {
    let all = Rows::new(act, deed);
    let some = |text: &str| (!text.is_empty()).then(|| text.to_string());
    for (row, pair) in all.suggested.iter().zip(&all.pairs) {
        let Some(theirs) = pair.map(|at| &all.own[at]) else {
            changes.push(Change {
                part: Part::Action,
                name: add_rows(1, &act.place),
                then: None,
                now: Some(row.join(" · ")),
            });
            continue;
        };
        for (at, name) in all.names.iter().enumerate() {
            let now = row.get(at).map_or("", |cell| cell.trim());
            let then = cell_of(&all.own_names, theirs, name).unwrap_or("");
            if !same_cell(then, now) {
                changes.push(Change {
                    part: Part::Action,
                    name: name.clone(),
                    then: some(then),
                    now: some(now),
                });
            }
        }
        for (at, name) in all.own_names.iter().enumerate() {
            let then = theirs.get(at).map_or("", |cell| cell.trim());
            if cell_of(&all.names, &all.names, name).is_none() && !then.is_empty() {
                changes.push(Change {
                    part: Part::Action,
                    name: name.clone(),
                    then: some(then),
                    now: None,
                });
            }
        }
    }
    changes.extend(all.more().map(|row| Change {
        part: Part::Action,
        name: deed.what.clone(),
        then: Some(row.join(" · ")),
        now: None,
    }));
}

// -- Their version ----------------------------------------------------------------

/// What the person did, as what is expected of the workflow from now on.
pub(crate) fn expected(item: &Item) -> crate::examples::Outcome {
    use crate::examples::{Act, Outcome};
    let empty = Vec::new();
    let suggestion = item.suggestion.as_ref();
    let acts = suggestion.map_or(&empty, |one| &one.acts);
    let text = suggestion.map_or("", |one| one.text.as_str());
    let as_suggested = |act: &Suggested| {
        act.example.clone().unwrap_or_else(|| Act {
            node_id: act.node_id.clone(),
            step: act.step.clone(),
            what: act.what.clone(),
            text: act.text.clone(),
            ..Act::default()
        })
    };
    // The end of a workflow without outside steps is its only act.
    let is_result = |act: &Suggested| act.kind == ActKind::Result;
    let whole = |actions: Vec<Act>, text: String| Outcome {
        text,
        actions,
        ..Outcome::default()
    };
    let told = suggestion.map_or(&empty, |one| &one.told);
    if item.did.as_ref().is_some_and(|did| did.same) {
        let real = acts.iter().filter(|act| !is_result(act)).chain(told);
        return whole(real.map(as_suggested).collect(), text.into());
    }
    let mut left = item
        .did
        .as_ref()
        .map_or_else(Vec::new, |did| joined(&did.deeds));
    // The news about an item stays only when it was right that something, or
    // that nothing, was done.
    let told = if acts.is_empty() == left.is_empty() {
        told
    } else {
        &empty
    };
    let mut news: Vec<Act> = told.iter().map(as_suggested).collect();
    let mut actions = Vec::new();
    let mut end = text.to_string();
    for act in acts {
        let at = left.iter().position(|deed| fits(act.kind, deed.kind));
        let Some(deed) = at.map(|at| left.remove(at)) else {
            continue;
        };
        let theirs = match deed.kind {
            _ if !deed.unread.is_empty() => act.text.clone(),
            DeedKind::Mail => own_words(&deed.text),
            DeedKind::Row => their_rows(act, &deed),
            DeedKind::File if act.adds => act.text.clone(),
            DeedKind::File | DeedKind::Told => deed.text.clone(),
        };
        // A run ends with the words that it sent.
        if is_result(act) || same_words(&end, &act.text) {
            end.clone_from(&theirs);
        }
        for one in &mut news {
            if same_words(&one.text, &act.text) {
                one.text.clone_from(&theirs);
            }
        }
        if is_result(act) {
            continue;
        }
        let mut kept = as_suggested(act);
        let (old, new) = (name_in(&act.place), name_in(&deed.place));
        if deed.kind == DeedKind::File && !old.is_empty() && !act.adds {
            kept.what = kept.what.replace(old, new);
        }
        if kept.text != theirs {
            // Those are the values of the text before.
            kept.stored = None;
        }
        kept.text = theirs;
        actions.push(kept);
    }
    actions.extend(news);
    actions.extend(left.into_iter().map(|deed| Act {
        step: String::new(),
        node_id: String::new(),
        text: match deed.kind {
            // The part of a long text that is kept is not what they wrote.
            _ if !deed.unread.is_empty() => String::new(),
            DeedKind::Mail => own_words(&deed.text),
            _ => deed.text,
        },
        what: deed.what,
        ..Act::default()
    }));
    whole(actions, end)
}

/// The entries as the step got them, as the person would have wanted them:
/// with their values, without what they did not add, and with what they added.
fn their_rows(act: &Suggested, deed: &Deed) -> String {
    let all = Rows::new(act, deed);
    let got = act.example.as_ref().map_or("", |one| one.text.as_str());
    let Ok(mut whole) = serde_json::from_str::<serde_json::Value>(got.trim()) else {
        return their_lines(act, &all);
    };
    let entries = entries_in(&mut whole);
    let cells: Vec<(Vec<String>, Vec<String>)> = (entries.iter())
        .map(|entry| {
            entry
                .iter()
                .map(|(name, value)| (name.clone(), value_text(value)))
                .unzip()
        })
        .collect();
    // An entry that is no suggested row was in the table already.
    let which = pairs(cells.len(), all.suggested.len(), 1, |one, other| {
        let (names, row) = &cells[one];
        common(names, row, &all.names, &all.suggested[other])
    });
    for ((entry, row), (_, cells)) in entries.into_iter().zip(which).zip(&cells) {
        let Some(row) = row else { continue };
        let Some(theirs) = all.pairs[row].map(|at| &all.own[at]) else {
            entry.clear();
            continue;
        };
        for ((name, value), now) in entry.iter_mut().zip(cells) {
            let then = cell_of(&all.own_names, theirs, name);
            if let Some(then) = then.filter(|then| !same_cell(then, now)) {
                *value = then.into();
            }
        }
    }
    let more = all.more().map(|row| {
        let cells = all
            .own_names
            .iter()
            .zip(row)
            .filter(|(_, cell)| !cell.trim().is_empty());
        cells
            .map(|(name, cell)| (name.clone(), cell.trim().into()))
            .collect::<Entry>()
            .into()
    });
    with_more(whole, more.collect()).to_string()
}

fn value_text(value: &serde_json::Value) -> String {
    match value {
        serde_json::Value::String(text) => text.clone(),
        serde_json::Value::Null => String::new(),
        other => other.to_string(),
    }
}

/// Without the entries that are empty now, and with these ones.
fn with_more(mut whole: serde_json::Value, more: Vec<serde_json::Value>) -> serde_json::Value {
    use serde_json::Value;
    let full = |one: &Value| one.as_object().is_none_or(|one| !one.is_empty());
    let mut more = Some(more);
    let lists: Vec<&mut Vec<Value>> = match &mut whole {
        Value::Array(all) => vec![all],
        Value::Object(one) => one.values_mut().filter_map(Value::as_array_mut).collect(),
        _ => Vec::new(),
    };
    for list in lists {
        list.retain(full);
        list.extend(more.take().unwrap_or_default());
    }
    match more.filter(|more| !more.is_empty()) {
        Some(more) => std::iter::once(whole).chain(more).collect(),
        None => whole,
    }
}

fn their_lines(act: &Suggested, all: &Rows) -> String {
    let sign = crate::data::cell_sign(&act.text);
    let line = |theirs: &Vec<String>, mine: Option<&Vec<String>>| {
        let cells: Vec<String> = (all.names.iter().enumerate())
            .map(|(at, name)| {
                let mine = mine.and_then(|row| row.get(at)).map_or("", String::as_str);
                let then = cell_of(&all.own_names, theirs, name).unwrap_or("");
                let cell = if same_cell(then, mine) { mine } else { then };
                cell.to_string()
            })
            .collect();
        crate::data::csv_line(&cells, sign)
    };
    let paired = all.suggested.iter().zip(&all.pairs);
    let paired = paired.filter_map(|(row, at)| at.map(|at| line(&all.own[at], Some(row))));
    std::iter::once(crate::data::csv_line(&all.names, sign))
        .chain(paired)
        .chain(all.more().map(|row| line(row, None)))
        .collect::<Vec<_>>()
        .join("\n")
}

type Entry = serde_json::Map<String, serde_json::Value>;

/// The entries of an answer: one, a list, or a list with a name.
fn entries_in(whole: &mut serde_json::Value) -> Vec<&mut Entry> {
    use serde_json::Value;
    let lists = |one: &Entry| one.values().any(Value::is_array);
    match whole {
        Value::Array(all) => all.iter_mut().filter_map(Value::as_object_mut).collect(),
        Value::Object(one) => {
            if !lists(one) {
                return vec![one];
            }
            let all = one.values_mut().filter_map(Value::as_array_mut);
            all.flatten().filter_map(Value::as_object_mut).collect()
        }
        _ => Vec::new(),
    }
}

/// Told by the person themselves, in one tap.
pub(crate) fn said(same: bool, text: Option<&str>, now: DateTime<Utc>) -> Did {
    let deed = text.map(|text| Deed {
        id: super::new_id("deed"),
        kind: DeedKind::Told,
        what: "What you did".into(),
        text: text.trim().to_string(),
        at: now,
        ..Deed::default()
    });
    Did {
        how: How::Said,
        same,
        deeds: deed.into_iter().collect(),
        at: now,
    }
}
