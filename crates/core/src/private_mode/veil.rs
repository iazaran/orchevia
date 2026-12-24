//! Neutral words in the place of private ones, and the way back.
//!
//! While a text is put together, a hidden value is one single letter that no
//! text uses (a private letter of Unicode). So nothing that shortens or marks a
//! text can cut a stand-in in two. Only the finished text gets the words that
//! an AI sees, such as "Person 1".

use super::stand_ins::{self, Hit};
use super::store;
use super::Privacy;
use crate::db::SqliteDb;
use crate::private_text::{find_only, merged, Found, Kind, Known};
use sha2::{Digest, Sha256};
use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::sync::{Arc, Mutex, MutexGuard, OnceLock, PoisonError, Weak};

/// The letters for hidden values: the 15th plane of Unicode.
const FIRST: u32 = 0xF_0000;
const MOST: usize = 0xFFFD;
/// The letters for texts that must stay as they are: the 16th plane.
const FIRST_KEPT: u32 = 0x10_0000;
/// How many texts are remembered as read, so that a step that is tried again
/// does not read them again.
const MOST_READ: usize = 2_000;

/// One value that an AI got a stand-in for.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) struct Entry {
    pub kind: Kind,
    pub number: u32,
    /// As it was written when it was first hidden. Empty for a password that
    /// an earlier start of Orchevia hid: those are not saved.
    pub value: String,
    /// The text itself said "Person 2". It is nobody's name.
    pub literal: bool,
}

impl Entry {
    pub fn label(&self) -> String {
        format!("{} {}", self.kind.one(), self.number)
    }

    fn key(&self) -> String {
        match self.literal {
            true => format!("\u{1}{}", self.value),
            false => key_of(self.kind, &self.value),
        }
    }
}

/// What makes two values the same.
fn key_of(kind: Kind, value: &str) -> String {
    match kind {
        Kind::Secret => value.to_string(),
        // Its dots and colons say which one it is.
        Kind::IpAddress => {
            let plain = value.trim().to_lowercase();
            let read = plain.parse::<std::net::IpAddr>();
            read.map_or(plain, |address| address.to_string())
        }
        Kind::Iban | Kind::Card | Kind::NationalNumber | Kind::VatNumber | Kind::Phone => value
            .chars()
            .filter(|c| c.is_alphanumeric() || matches!(c, '+' | ':'))
            .flat_map(char::to_lowercase)
            .collect(),
        _ => {
            let words: Vec<&str> = value.split_whitespace().collect();
            words.join(" ").to_lowercase()
        }
    }
}

#[derive(Default)]
struct State {
    /// Everything that was found in a text of the run so far.
    known: Known,
    /// The same for passwords, which are found inside of words too.
    secrets: BTreeSet<String>,
    read: HashMap<[u8; 32], Arc<[Found]>>,
    entries: Vec<Entry>,
    by_key: HashMap<(Kind, String), usize>,
    numbers: HashMap<Kind, u32>,
    kept: Vec<String>,
}

impl State {
    fn notice(&mut self, kind: Kind, value: &str) {
        match kind {
            Kind::Person => self.known.add_person(value),
            Kind::Secret => {
                if value.chars().count() >= 4 {
                    self.secrets.insert(value.to_string());
                }
            }
            Kind::OwnWord => {}
            kind => self.known.add(value, kind, false),
        }
    }

    fn add(&mut self, entry: Entry) -> usize {
        let most = self.numbers.entry(entry.kind).or_default();
        *most = entry.number.max(*most);
        let index = self.entries.len();
        if !entry.value.is_empty() {
            self.by_key.insert((entry.kind, entry.key()), index);
            if !entry.literal {
                self.notice(entry.kind, &entry.value);
            }
        }
        self.entries.push(entry);
        index
    }
}

/// The hidden values of one run, with all the runs it started.
pub(super) struct Shared {
    /// Where they are saved. A draft of an AI has none.
    run: Option<(Arc<SqliteDb>, String)>,
    state: Mutex<State>,
}

impl Shared {
    fn lock(&self) -> MutexGuard<'_, State> {
        locked(&self.state)
    }
}

type Open = HashMap<(usize, String), Weak<Shared>>;

/// The values of a run, the same ones for all steps that work at once.
fn shared(db: &Arc<SqliteDb>, first_run: &str) -> Result<Arc<Shared>, String> {
    static OPEN: OnceLock<Mutex<Open>> = OnceLock::new();
    let mut open = OPEN
        .get_or_init(Mutex::default)
        .lock()
        .unwrap_or_else(PoisonError::into_inner);
    // An open entry keeps its database, so no other one has this address.
    let key = (Arc::as_ptr(db) as usize, first_run.to_string());
    if let Some(shared) = open.get(&key).and_then(Weak::upgrade) {
        return Ok(shared);
    }
    let mut state = State::default();
    for entry in store::entries(db, first_run).map_err(|e| e.to_string())? {
        state.add(entry);
    }
    let shared = Arc::new(Shared {
        run: Some((Arc::clone(db), first_run.to_string())),
        state: Mutex::new(state),
    });
    open.retain(|_, one| one.strong_count() > 0);
    open.insert(key, Arc::downgrade(&shared));
    Ok(shared)
}

/// Hides private texts from one AI and puts them back into its answers.
#[derive(Clone)]
pub(crate) struct Veil {
    shared: Arc<Shared>,
    own: Arc<[String]>,
    shown: Arc<[Kind]>,
    /// The values whose stand-ins this AI got.
    used: Arc<Mutex<BTreeSet<char>>>,
    /// Stand-ins in its answers that nobody can replace for certain, as it
    /// wrote them.
    left: Arc<Mutex<BTreeSet<String>>>,
}

fn locked<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(PoisonError::into_inner)
}

/// How a value has to be written where it goes.
#[derive(Clone, Copy, PartialEq, Eq)]
enum Shape {
    Text,
    Json,
    Csv,
}

impl Veil {
    /// For a step of a run. The same value keeps its stand-in in all its steps.
    pub fn of_run(db: &Arc<SqliteDb>, run_id: &str, privacy: &Privacy) -> Result<Self, String> {
        let first = db.first_run(run_id).map_err(|e| e.to_string())?;
        Ok(Self::new(db, shared(db, &first)?, privacy))
    }

    fn new(db: &SqliteDb, shared: Arc<Shared>, privacy: &Privacy) -> Self {
        Self {
            shared,
            own: super::own_words(db).into(),
            shown: privacy.shown.clone().into(),
            used: Arc::default(),
            left: Arc::default(),
        }
    }

    /// For one question outside of a run. Nothing of it is saved.
    pub fn alone(db: &SqliteDb, privacy: &Privacy) -> Self {
        let shared = Shared {
            run: None,
            state: Mutex::default(),
        };
        Self::new(db, Arc::new(shared), privacy)
    }

    fn found(&self, state: &mut State, text: &str) -> Arc<[Found]> {
        let mut hash = Sha256::new();
        for word in self.own.iter() {
            hash.update(word.as_bytes());
            hash.update([0]);
        }
        for kind in self.shown.iter() {
            hash.update(kind.name().as_bytes());
        }
        hash.update([1]);
        hash.update(text.as_bytes());
        let key: [u8; 32] = hash.finalize().into();
        if let Some(found) = state.read.get(&key) {
            return Arc::clone(found);
        }
        let found: Arc<[Found]> =
            find_only(text, &self.own, |kind| !self.shown.contains(&kind)).into();
        if state.read.len() >= MOST_READ {
            state.read.clear();
        }
        state.read.insert(key, Arc::clone(&found));
        found
    }

    /// Read a text for what it holds, so that a name which only this one gives
    /// away is hidden in all the others too. Nothing gets a number yet.
    pub fn learn(&self, text: &str) {
        let text = clean(text);
        let mut state = self.shared.lock();
        for one in self.found(&mut state, &text).iter() {
            state.notice(one.kind, &text[one.start..one.end]);
        }
    }

    /// The text with a letter in the place of each private value.
    pub fn cover(&self, text: &str) -> Result<String, String> {
        Ok(self.cover_rest(&clean(text))?.0)
    }

    /// The same for a text in which some values are covered already, with
    /// what stood in each place, in the order of the text.
    fn cover_rest(&self, text: &str) -> Result<(String, Vec<(char, String)>), String> {
        let mut state = self.shared.lock();
        let mut found = self.found(&mut state, text).to_vec();
        for one in &found {
            state.notice(one.kind, &text[one.start..one.end]);
        }
        let mut again = Vec::new();
        state.known.spots(text, &mut again);
        for secret in &state.secrets {
            again.extend(text.match_indices(secret.as_str()).map(|(start, _)| Found {
                kind: Kind::Secret,
                start,
                end: start + secret.len(),
            }));
        }
        found.extend(
            again
                .into_iter()
                .filter(|one| !self.shown.contains(&one.kind)),
        );
        let found = merged(found);
        // What the text itself calls "Person 2" must not come back as a name.
        let own: Vec<Hit> = stand_ins::find(text)
            .into_iter()
            .filter(|hit| !hit.unclear && !self.shown.contains(&hit.kind))
            .collect();
        let mut places: Vec<(Kind, usize, usize, bool)> = found
            .iter()
            .map(|one| (one.kind, one.start, one.end, false))
            .collect();
        for hit in own {
            let next = places.partition_point(|(_, start, _, _)| *start < hit.start);
            let free = |at: Option<&(Kind, usize, usize, bool)>| {
                at.is_none_or(|(_, start, end, _)| *start >= hit.end || *end <= hit.start)
            };
            if free(next.checked_sub(1).and_then(|at| places.get(at))) && free(places.get(next)) {
                places.insert(next, (hit.kind, hit.start, hit.end, true));
            }
        }
        let mut covered = String::with_capacity(text.len());
        let mut stood = Vec::new();
        let mut at = 0;
        for (kind, start, end, literal) in places {
            pass(&state, &text[at..start], &mut covered, &mut stood);
            at = end;
            let here = &text[start..end];
            // Something hidden already, alone.
            if !here.contains(char::is_alphanumeric) {
                pass(&state, here, &mut covered, &mut stood);
                continue;
            }
            let value = raw(&state, here);
            let letter = self.letter(&mut state, kind, &value, literal)?;
            covered.push(letter);
            stood.push((letter, value));
        }
        pass(&state, &text[at..], &mut covered, &mut stood);
        Ok((covered, stood))
    }

    /// Cover what became visible only when the texts were put together.
    pub fn cover_whole(&self, text: &str) -> Result<String, String> {
        Ok(self.cover_rest(text)?.0)
    }

    /// The letter of a value, with a new number when it had none.
    fn letter(
        &self,
        state: &mut State,
        kind: Kind,
        value: &str,
        literal: bool,
    ) -> Result<char, String> {
        let mut entry = Entry {
            kind,
            number: 0,
            value: value.to_string(),
            literal,
        };
        let index = match state.by_key.get(&(kind, entry.key())) {
            Some(index) => *index,
            None => {
                entry.number = state.numbers.get(&kind).copied().unwrap_or(0) + 1;
                if state.entries.len() >= MOST {
                    return Err(
                        "This run holds too many private texts to hide them all. Split its work into smaller parts."
                            .into(),
                    );
                }
                if let Some((db, run)) = &self.shared.run {
                    store::add(db, run, &entry).map_err(|error| {
                        format!("What was hidden could not be saved, so nothing was sent: {error}")
                    })?;
                }
                state.add(entry)
            }
        };
        u32::try_from(index)
            .ok()
            .and_then(|index| char::from_u32(FIRST + index))
            .ok_or_else(|| "This text could not be hidden.".to_string())
    }

    /// A letter for a text that has to reach the AI as it is, such as the path
    /// of a file that its program opens.
    pub fn keep(&self, text: &str) -> String {
        let mut state = self.shared.lock();
        let index = match state.kept.iter().position(|one| one == text) {
            Some(index) => index,
            None if state.kept.len() >= MOST => return text.to_string(),
            None => {
                state.kept.push(text.to_string());
                state.kept.len() - 1
            }
        };
        u32::try_from(index)
            .ok()
            .and_then(|index| char::from_u32(FIRST_KEPT + index))
            .map_or_else(|| text.to_string(), String::from)
    }

    /// The finished text as the AI gets it: "Person 1".
    pub fn written(&self, covered: &str) -> String {
        let state = self.shared.lock();
        let hidden = covered.chars().filter(|c| entry_of(&state, *c).is_some());
        locked(&self.used).extend(hidden);
        wording(&state, covered)
    }

    /// [`Self::written`] for a text that does not leave yet.
    pub fn preview(&self, covered: &str) -> String {
        wording(&self.shared.lock(), covered)
    }

    /// [`Self::cover_whole`] and [`Self::written`] at once, for the last step
    /// before a text leaves.
    pub fn finish(&self, text: &str) -> Result<String, String> {
        Ok(self.written(&self.cover_whole(text)?))
    }

    /// The values that this AI got stand-ins for so far.
    pub fn hidden(&self) -> Vec<super::Hidden> {
        let state = self.shared.lock();
        locked(&self.used)
            .iter()
            .filter_map(|one| entry_of(&state, *one))
            .filter(|entry| !entry.literal)
            .map(super::Hidden::of)
            .collect()
    }

    /// How many of each kind.
    pub fn counts(&self) -> BTreeMap<Kind, usize> {
        let mut counts = BTreeMap::new();
        for one in self.hidden() {
            *counts.entry(one.kind).or_default() += 1;
        }
        counts
    }

    pub fn left_over(&self) -> Vec<String> {
        locked(&self.left).iter().cloned().collect()
    }

    /// Say that a stand-in stayed somewhere else than in the answer.
    pub fn leave(&self, what: String) {
        locked(&self.left).insert(what);
    }

    /// What the AI has to know about the stand-ins of its text. Empty without
    /// any.
    pub fn note(&self, covered: &str) -> String {
        let state = self.shared.lock();
        let letters: BTreeSet<char> = covered.chars().collect();
        let entries: Vec<&Entry> = letters
            .iter()
            .filter_map(|one| entry_of(&state, *one))
            .collect();
        let Some(first) = entries.first() else {
            return String::new();
        };
        let mut note = format!(
            "\n\n## Hidden values\nSome names, numbers and other private values were replaced by \
             stand-ins such as \"{}\". Use a stand-in exactly as it is written wherever you would \
             use its value, also in another language. Do not guess what it stands for and do not \
             mention that something was hidden.",
            first.label()
        );
        let people = || entries.iter().filter(|one| one.kind == Kind::Person);
        let parts: Vec<String> = people()
            .filter_map(|part| {
                let words = |text: &str| -> Vec<String> {
                    text.split(|c: char| !c.is_alphanumeric() && c != '-')
                        .filter(|word| !word.is_empty())
                        .map(str::to_lowercase)
                        .collect()
                };
                let own = words(&part.value);
                let mut whole = people().filter(|other| {
                    let other = words(&other.value);
                    other.len() > own.len() && own.iter().all(|word| other.contains(word))
                });
                let first = whole.next()?;
                // With two of them nobody can say who is meant.
                whole.next().is_none().then(|| {
                    format!(
                        "\n{} is a part of the name {}.",
                        part.label(),
                        first.label()
                    )
                })
            })
            .collect();
        note.push_str(&parts.concat());
        note
    }

    // -- The way back --------------------------------------------------------

    /// The answer of an AI with the real values in it.
    pub fn restore(&self, text: &str) -> String {
        let mut parts = Vec::new();
        let mut at = 0;
        for (start, end, shape) in shapes(text) {
            parts.push((at, start, Shape::Text));
            parts.push((start, end, shape));
            at = end;
        }
        parts.push((at, text.len(), Shape::Text));
        self.restored(text, &parts)
    }

    /// The same for the content of a file. A table with commas needs quotes
    /// around some values.
    pub fn restore_file(&self, path: &str, text: &str) -> String {
        match path.to_ascii_lowercase().ends_with(".csv") {
            true => self.restored(text, &[(0, text.len(), Shape::Csv)]),
            false => self.restore(text),
        }
    }

    fn restored(&self, text: &str, parts: &[(usize, usize, Shape)]) -> String {
        let state = self.shared.lock();
        let mut out = String::with_capacity(text.len());
        let mut left = locked(&self.left);
        for (from, to, shape) in parts {
            put_back(&state, &text[*from..*to], *shape, &mut out, &mut left);
        }
        out
    }

    /// The same for every text in a value.
    pub fn restore_json(&self, value: &mut serde_json::Value) {
        match value {
            serde_json::Value::String(text) => *text = self.restore(text),
            serde_json::Value::Array(all) => all.iter_mut().for_each(|one| self.restore_json(one)),
            serde_json::Value::Object(fields) => {
                fields.values_mut().for_each(|one| self.restore_json(one));
            }
            _ => {}
        }
    }

    /// Whether a text holds stand-ins of this run.
    pub fn holds_stand_ins(&self, text: &str) -> bool {
        self.recover(text) != clean(text)
    }

    /// Replace a part of a real text by what an AI wants there. It saw the
    /// text with stand-ins, so both of its texts are read like that. `None`
    /// when the part is not there exactly once, with how often it is.
    pub fn replace(&self, content: &str, old: &str, new: &str, all: bool) -> Result<String, usize> {
        let Ok((covered, stood)) = self.cover_rest(&clean(content)) else {
            return Err(0);
        };
        let (old, new) = (self.recover(old), self.recover(new));
        let count = match old.is_empty() {
            true => 0,
            false => covered.matches(old.as_str()).count(),
        };
        if count == 0 || (count > 1 && !all) {
            return Err(count);
        }
        let state = self.shared.lock();
        let mut stood = stood.into_iter();
        let mut text = String::with_capacity(content.len());
        let mut at = 0;
        for (start, part) in covered.match_indices(old.as_str()) {
            for letter in covered[at..start].chars() {
                put(&state, letter, &mut stood, &mut text);
            }
            // A value keeps the form that it had in this place.
            let mut here: HashMap<char, String> = HashMap::new();
            for letter in part.chars().filter(|one| entry_of(&state, *one).is_some()) {
                if let Some((_, value)) = stood.next() {
                    here.entry(letter).or_insert(value);
                }
            }
            for letter in new.chars() {
                match (here.get(&letter), entry_of(&state, letter)) {
                    (Some(value), _) => text.push_str(value),
                    (None, Some(entry)) => text.push_str(&entry.value),
                    (None, None) => text.push(letter),
                }
            }
            at = start + part.len();
        }
        for letter in covered[at..].chars() {
            put(&state, letter, &mut stood, &mut text);
        }
        Ok(text)
    }

    /// A text of an AI with letters instead of its stand-ins, for one that
    /// goes back to it.
    pub fn recover(&self, text: &str) -> String {
        let state = self.shared.lock();
        let text = clean(text);
        let mut covered = String::new();
        let mut at = 0;
        for hit in stand_ins::find(&text) {
            let [(number, _, _)] = hit.numbers.as_slice() else {
                continue;
            };
            let known = index_of(&state, hit.kind, *number).filter(|_| !hit.unclear);
            let letter = known
                .and_then(|index| u32::try_from(index).ok())
                .and_then(|index| char::from_u32(FIRST + index));
            if let Some(letter) = letter {
                covered.push_str(&text[at..hit.start]);
                covered.push(letter);
                at = hit.end;
            }
        }
        covered.push_str(&text[at..]);
        covered
    }
}

/// A covered text with "Person 1" for its letters.
fn wording(state: &State, covered: &str) -> String {
    let mut text = String::with_capacity(covered.len());
    let mut letters = covered.chars().peekable();
    while let Some(letter) = letters.next() {
        if let Some(entry) = entry_of(state, letter) {
            // "Person 1" and "2 nights" must not become "Person 12".
            if text.chars().next_back().is_some_and(char::is_alphanumeric) {
                text.push(' ');
            }
            text.push_str(&entry.label());
            if letters.peek().is_some_and(|next| next.is_alphanumeric()) {
                text.push(' ');
            }
        } else if let Some(kept) = kept_of(state, letter) {
            text.push_str(kept);
        } else {
            text.push(letter);
        }
    }
    text
}

/// Take over a part as it is, and note what its letters stand for.
fn pass(state: &State, part: &str, covered: &mut String, stood: &mut Vec<(char, String)>) {
    covered.push_str(part);
    for letter in part.chars() {
        if let Some(entry) = entry_of(state, letter) {
            stood.push((letter, entry.value.clone()));
        }
    }
}

fn put(
    state: &State,
    letter: char,
    stood: &mut impl Iterator<Item = (char, String)>,
    text: &mut String,
) {
    match entry_of(state, letter) {
        Some(entry) => match stood.next() {
            Some((_, value)) => text.push_str(&value),
            None => text.push_str(&entry.value),
        },
        None => text.push(letter),
    }
}

/// A text without the letters that this module uses itself.
pub(crate) fn clean(text: &str) -> String {
    text.chars()
        .map(|c| match u32::from(c) >= FIRST {
            true => '\u{fffd}',
            false => c,
        })
        .collect()
}

fn entry_of(state: &State, letter: char) -> Option<&Entry> {
    let code = u32::from(letter);
    if !(FIRST..FIRST_KEPT).contains(&code) {
        return None;
    }
    state.entries.get(usize::try_from(code - FIRST).ok()?)
}

fn kept_of(state: &State, letter: char) -> Option<&str> {
    let code = u32::from(letter).checked_sub(FIRST_KEPT)?;
    let kept = state.kept.get(usize::try_from(code).ok()?)?;
    Some(kept)
}

/// A covered text as it was.
fn raw(state: &State, covered: &str) -> String {
    let mut text = String::new();
    for letter in covered.chars() {
        match (entry_of(state, letter), kept_of(state, letter)) {
            (Some(entry), _) => text.push_str(&entry.value),
            (None, Some(kept)) => text.push_str(kept),
            (None, None) => text.push(letter),
        }
    }
    text
}

fn index_of(state: &State, kind: Kind, number: u32) -> Option<usize> {
    let mut entries = state.entries.iter();
    entries.position(|one| one.kind == kind && one.number == number && !one.value.is_empty())
}

/// The parts of an answer in which a value has to be written in another way:
/// JSON, and tables with commas.
fn shapes(text: &str) -> Vec<(usize, usize, Shape)> {
    let mut found = Vec::new();
    let mut fence: Option<bool> = None;
    let mut begin = 0;
    let mut at = 0;
    for line in text.split_inclusive('\n') {
        let start = at;
        at += line.len();
        if start < begin {
            continue;
        }
        let trimmed = line.trim();
        if let Some(name) = trimmed.strip_prefix("```") {
            match fence.take() {
                Some(true) => found.push((begin, start, Shape::Csv)),
                Some(false) => {}
                None => fence = Some(name.trim().eq_ignore_ascii_case("csv")),
            }
            begin = at;
            continue;
        }
        if fence == Some(true) || !trimmed.starts_with(['{', '[', '"']) {
            continue;
        }
        let from = start + (line.len() - line.trim_start().len());
        let mut values =
            serde_json::Deserializer::from_str(&text[from..]).into_iter::<serde::de::IgnoredAny>();
        if values.next().is_some_and(|one| one.is_ok()) {
            let end = from + values.byte_offset();
            found.push((from, end, Shape::Json));
            begin = end;
        }
    }
    found
}

fn put_back(
    state: &State,
    text: &str,
    shape: Shape,
    out: &mut String,
    left: &mut BTreeSet<String>,
) {
    let mut at = 0;
    for hit in stand_ins::find_in(text, shape == Shape::Csv) {
        let values: Option<Vec<&Entry>> = hit
            .numbers
            .iter()
            .map(|(number, _, _)| {
                index_of(state, hit.kind, *number).and_then(|index| state.entries.get(index))
            })
            .collect();
        let Some(values) = values.filter(|_| !hit.unclear) else {
            // Worth a word only when this run hides something of the kind.
            let real = |one: &Entry| one.kind == hit.kind && !one.literal;
            if state.entries.iter().any(real) {
                left.insert(stand_ins::whole(text, &hit).to_string());
            }
            continue;
        };
        for ((_, start, end), entry) in hit.numbers.iter().zip(values) {
            out.push_str(&text[at..*start]);
            let place = (&text[..*start], &text[*end..]);
            let shown = match hit.encoded {
                true => percent(&entry.value),
                false => shaped(&entry.value, shape, place),
            };
            out.push_str(&shown);
            at = *end;
        }
        if let Some((number, end)) = hit.next {
            if index_of(state, hit.kind, number).is_some() {
                left.insert(text[hit.start..end].to_string());
            }
        }
    }
    out.push_str(&text[at..]);
}

fn shaped(value: &str, shape: Shape, (before, after): (&str, &str)) -> String {
    match shape {
        Shape::Text => value.to_string(),
        Shape::Json => {
            let quoted = serde_json::Value::from(value).to_string();
            quoted[1..quoted.len() - 1].to_string()
        }
        Shape::Csv => {
            let splits = |c: char| matches!(c, ',' | ';' | '\t' | '\n' | '\r');
            let alone = before.chars().next_back().is_none_or(splits)
                && after.chars().next().is_none_or(splits);
            let quoted = value.replace('"', "\"\"");
            match value.contains(|c: char| splits(c) || c == '"') {
                true if alone => format!("\"{quoted}\""),
                _ => quoted,
            }
        }
    }
}

/// A value as a part of a web address.
fn percent(value: &str) -> String {
    let mut text = String::new();
    for byte in value.bytes() {
        if byte.is_ascii_alphanumeric() || b"-._~@".contains(&byte) {
            text.push(char::from(byte));
        } else {
            text.push_str(&format!("%{byte:02X}"));
        }
    }
    text
}

#[cfg(test)]
#[path = "veil_tests.rs"]
mod tests;
