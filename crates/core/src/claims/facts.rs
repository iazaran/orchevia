//! Puts the values of a text into sentences: what each one is about, for
//! whom, and whether the text says it, denies it or leaves it open.

use super::read::{stem, Base, Bound, Kind, Marks, Text, Value, Worth, LEADS};
use super::words::{Hit, Words};

/// A part of a sentence, or a cell of a table. Ends are not included.
#[derive(Debug, Clone, Copy)]
pub(super) struct Clause {
    pub from: usize,
    pub to: usize,
    /// The words above a column, or the key that a group of values has.
    pub header: Option<(usize, usize)>,
}

#[derive(Debug, Clone, Default)]
pub(super) struct Sentence {
    pub from: usize,
    pub to: usize,
    pub question: bool,
    pub clauses: Vec<Clause>,
    /// The table that this is a row of.
    pub table: Option<usize>,
    /// The sentence with a colon at its end that stands above.
    heading: Option<usize>,
    /// Directly after the sentence before, in the same paragraph.
    pub follows: bool,
    /// The person whose booking or order this is about.
    pub who: Option<usize>,
    /// That person was named in an earlier paragraph.
    pub far: bool,
    /// Grants what was asked: "that is fine".
    pub agrees: bool,
    /// Ends with a colon: it speaks about the lines below.
    opens: bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) struct Person {
    pub words: Vec<String>,
    pub shown: String,
    /// From a label or a list, and not only from a greeting.
    pub firm: bool,
}

#[derive(Debug, Clone)]
pub(super) struct Fact {
    pub base: Base,
    pub value: Value,
    /// The first and the last token.
    pub from: usize,
    pub to: usize,
    pub sentence: usize,
    pub clause: usize,
    pub about: Vec<&'static str>,
    /// Words that no list knows: "free welcome drink".
    pub words: Vec<String>,
    pub bound: Bound,
    pub approx: bool,
    /// "yes", "no", or why the text is not sure.
    pub stance: &'static str,
    /// The text confirms or guarantees it.
    pub promised: bool,
    pub per: Vec<String>,
    /// Whether tax is part of a price, when the text says it.
    pub tax: Option<bool>,
    /// Limits of a promise: "until 5 May".
    pub limits: Vec<String>,
    /// The text calls it a price.
    pub marked: bool,
    /// Stands in the part of the sentence that is only a condition.
    pub condition: bool,
    /// The sentence after it takes something back.
    limited_after: bool,
}

pub(super) struct Reading {
    pub text: Text,
    pub sentences: Vec<Sentence>,
    pub people: Vec<Person>,
    pub facts: Vec<Fact>,
    pub tables: usize,
}

/// A line that stands in a table: where its cells are divided.
struct Table {
    first: usize,
    last: usize,
    sign: char,
    header: bool,
    /// Two cells in a line: a name and its value, and not a row for each person.
    pairs: bool,
}

/// A sentence with more parts than this is read in pieces, so that a very
/// long line stays fast.
const MOST_CLAUSES: usize = 64;

/// What people write with a minus and mean without it: "Paid: -50 EUR".
const TURNED: [&str; 4] = ["payment", "deposit", "refund", "discount"];
const PRICED: [&str; 6] = ["total", "deposit", "fee", "shipping", "tax", "refund"];

impl Reading {
    pub fn new(text: &str) -> Reading {
        let mut text = Text::read(text);
        let lines = lines(&text);
        let tables = if text.json {
            Vec::new()
        } else {
            tables(&mut text, &lines)
        };
        let values = text.values();
        let mut inside = vec![false; text.tokens.len()];
        for worth in &values {
            for part in &mut inside[worth.from + 1..=worth.to] {
                *part = true;
            }
        }
        let mut reading = Reading {
            text,
            sentences: Vec::new(),
            people: Vec::new(),
            facts: Vec::new(),
            tables: tables.len(),
        };
        if reading.text.json {
            reading.objects(&inside);
        } else {
            reading.prose(&lines, &tables, &inside);
        }
        reading.find_facts(values);
        reading
    }

    // --- sentences

    fn prose(&mut self, lines: &[(usize, usize)], tables: &[Table], inside: &[bool]) {
        let mut heading: Option<(usize, bool)> = None;
        let mut person: Option<(usize, bool)> = None;
        let mut line = 0;
        while line < lines.len() {
            let (from, to) = lines[line];
            let broken = from > 0 && self.text.tokens[from - 1].sign == '¶';
            if broken {
                heading = None;
                person = person.map(|(who, _)| (who, true));
            }
            if let Some((index, table)) = tables
                .iter()
                .enumerate()
                .find(|(_, table)| table.first == line)
            {
                self.table(index, table, lines);
                line = table.last + 1;
                (heading, person) = (None, None);
                continue;
            }
            let bullet = self.text.sign(from) == Some('•');
            let from = if bullet { from + 1 } else { from };
            if let Some((_, bullets)) = heading {
                if bullets && !bullet {
                    heading = None;
                }
            }
            let begin = self.sentences.len();
            for (index, (start, end, question)) in
                self.split(from, to, inside).into_iter().enumerate()
            {
                let clauses = self.clauses(start, end, inside);
                let named = self.person_in(start, end);
                if let Some(who) = named {
                    self.people.push(who);
                    person = Some((self.people.len() - 1, false));
                }
                self.push(Sentence {
                    from: start,
                    to: end,
                    question,
                    clauses,
                    heading: heading.map(|(heading, _)| heading),
                    follows: index > 0 || (!broken && line > 0),
                    who: person.map(|(who, _)| who),
                    far: person.is_some_and(|(_, far)| far),
                    ..Sentence::default()
                });
            }
            let opens = self.sentences.len() == begin + 1
                && to > from
                && self.text.sign(to - 1) == Some(':');
            if opens {
                self.sentences[begin].opens = true;
                let next = lines.get(line + 1);
                let bullets = next.is_some_and(|(next, _)| self.text.sign(*next) == Some('•'));
                heading = Some((begin, bullets));
            } else if heading.is_some_and(|(_, bullets)| !bullets) {
                heading = None;
            }
            line += 1;
        }
    }

    fn push(&mut self, sentence: Sentence) {
        if sentence.clauses.len() <= MOST_CLAUSES {
            self.sentences.push(sentence);
            return;
        }
        let parts = sentence.clauses.chunks(MOST_CLAUSES).count();
        for (index, clauses) in sentence.clauses.chunks(MOST_CLAUSES).enumerate() {
            let mut part = sentence.clone();
            if index > 0 {
                part.from = clauses[0].from;
            }
            if index + 1 < parts {
                part.to = clauses[clauses.len() - 1].to;
            }
            part.clauses = clauses.to_vec();
            self.sentences.push(part);
        }
    }

    /// Divides a line at its points, question marks and semicolons.
    fn split(&self, from: usize, to: usize, inside: &[bool]) -> Vec<(usize, usize, bool)> {
        let mut found = Vec::new();
        let mut start = from;
        for (at, inside) in inside.iter().enumerate().take(to).skip(from) {
            let Some(sign) = self.text.sign(at) else {
                continue;
            };
            let ends = match sign {
                '!' | '?' | ';' => true,
                '.' => !inside && self.ends(at, to),
                _ => false,
            };
            if ends {
                if at > start {
                    found.push((start, at, sign == '?'));
                }
                start = at + 1;
            }
        }
        if to > start {
            found.push((start, to, false));
        }
        found
    }

    /// Whether a point is the end of a sentence.
    fn ends(&self, at: usize, to: usize) -> bool {
        if at + 1 >= to {
            return true;
        }
        let next = &self.text.tokens[at + 1];
        if next.glued && next.kind != Kind::Sign {
            return false;
        }
        let Some(before) = at.checked_sub(1).map(|before| &self.text.tokens[before]) else {
            return true;
        };
        if before.kind != Kind::Word {
            return true;
        }
        let short = self.text.signs.at(at - 1, "short").is_some()
            || (before.text.chars().count() == 1 && !matches!(before.text.as_str(), "m" | "h"));
        !short
    }

    fn clauses(&self, from: usize, to: usize, inside: &[bool]) -> Vec<Clause> {
        let mut found = Vec::new();
        let mut start = from;
        let mut push = |start: usize, end: usize| {
            if end > start {
                found.push(Clause {
                    from: start,
                    to: end,
                    header: None,
                });
            }
        };
        for at in from..to {
            if inside[at] {
                continue;
            }
            match self.text.sign(at) {
                Some(',' | '(' | ')' | '|' | '\t') => {
                    push(start, at);
                    start = at + 1;
                }
                Some('-') => {
                    let spaced = !self.text.tokens[at].glued
                        && self.text.tokens.get(at + 1).is_some_and(|next| !next.glued);
                    let range = inside.get(at + 1) == Some(&true)
                        || (at > 0 && self.text.tokens[at - 1].kind == Kind::Number);
                    if spaced && !range {
                        push(start, at);
                        start = at + 1;
                    }
                }
                None if self.text.signs.at(at, "but").is_some() => {
                    push(start, at);
                    start = at + 1;
                }
                None if at > start && self.divides(start, at, to) => {
                    push(start, at);
                    start = at + 1;
                }
                _ => {}
            }
        }
        push(start, to);
        found
    }

    /// "and" between two statements, and not between two words of one.
    fn divides(&self, from: usize, at: usize, to: usize) -> bool {
        let signs = &self.text.signs;
        if signs.at(at, "and").is_none() && signs.at(at, "or").is_none() {
            return false;
        }
        let next = self.text.tokens.get(at + 1);
        if next.is_none_or(|next| next.kind != Kind::Word) {
            return false;
        }
        let said = |from: usize, to: usize| {
            self.text.tokens[from..to]
                .iter()
                .any(|token| token.kind == Kind::Number)
                || [
                    "free",
                    "included",
                    "excluded",
                    "available",
                    "soldOut",
                    "cancel",
                    "not",
                ]
                .iter()
                .any(|name| signs.has(from, to, name))
        };
        // Up to the next comma is far enough.
        let end = (at + 1..to)
            .find(|at| self.text.sign(*at) == Some(','))
            .unwrap_or(to);
        let named = !self.text.topics.within(at + 1, end).is_empty()
            || !self.text.things.within(at + 1, end).is_empty();
        said(from, at) && named && said(at + 1, end)
    }

    fn table(&mut self, index: usize, table: &Table, lines: &[(usize, usize)]) {
        let cells = |line: usize| {
            let (from, to) = lines[line];
            let mut cells = Vec::new();
            let mut start = from;
            for at in from..to {
                let token = &self.text.tokens[at];
                if token.kind == Kind::Sign && token.sign == table.sign && self.text.hard[at] {
                    cells.push((start, at));
                    start = at + 1;
                }
            }
            cells.push((start, to));
            cells
        };
        let header = table.header.then(|| cells(table.first));
        let names = header.as_ref().and_then(|header| {
            header
                .iter()
                .position(|(from, to)| self.text.signs.has(*from, *to, "nameLabel"))
        });
        let first = if table.header {
            table.first + 1
        } else {
            table.first
        };
        let mut rows = Vec::new();
        for (line, (from, to)) in lines.iter().enumerate().take(table.last + 1).skip(first) {
            let (from, to) = (*from, *to);
            let filled = self.text.tokens[from..to]
                .iter()
                .any(|token| token.kind != Kind::Sign);
            if !filled {
                continue;
            }
            let row: Vec<Clause> = cells(line)
                .into_iter()
                .enumerate()
                .map(|(column, (from, to))| Clause {
                    from,
                    to,
                    header: header
                        .as_ref()
                        .and_then(|header| header.get(column))
                        .copied(),
                })
                .collect();
            let who = names
                .and_then(|column| row.get(column))
                .and_then(|cell| self.name_at(cell.from, cell.to, true));
            rows.push((from, to, row, who));
        }
        let mut person = None;
        for (from, to, clauses, who) in rows {
            if table.pairs {
                let cells: Vec<&Clause> =
                    clauses.iter().filter(|cell| cell.to > cell.from).collect();
                if let [name, value] = cells.as_slice() {
                    let labelled = self.text.signs.has(name.from, name.to, "nameLabel");
                    if let Some(mut who) = labelled
                        .then(|| self.name_at(value.from, value.to, true))
                        .flatten()
                    {
                        who.firm = true;
                        self.people.push(who);
                        person = Some(self.people.len() - 1);
                    }
                }
                self.sentences.push(Sentence {
                    from,
                    to,
                    clauses,
                    who: person,
                    ..Sentence::default()
                });
                continue;
            }
            let who = who.map(|mut who| {
                who.firm = true;
                self.people.push(who);
                self.people.len() - 1
            });
            self.sentences.push(Sentence {
                from,
                to,
                clauses,
                table: Some(index),
                who,
                ..Sentence::default()
            });
        }
    }

    /// The groups of a JSON text. A name in a group is for the whole group.
    fn objects(&mut self, inside: &[bool]) {
        // For every open group: its name, and the group around it.
        let mut groups: Vec<(Option<usize>, Option<usize>)> = Vec::new();
        let mut open: Vec<Option<usize>> = Vec::new();
        let mut keys: Vec<Option<(usize, usize)>> = Vec::new();
        let mut belongs: Vec<Option<usize>> = Vec::new();
        let mut start = 0;
        let length = self.text.tokens.len();
        for at in 0..=length {
            let sign = self.text.sign(at);
            let ends = at == length
                || self.text.tokens[at].kind == Kind::Break
                || (matches!(sign, Some('{' | '}' | '[' | ']')) && !inside[at]);
            if !ends {
                continue;
            }
            let group = open.last().copied().flatten();
            let mut key = None;
            if at > start {
                let header = keys.last().copied().flatten();
                for (from, to, question) in self.split(start, at, inside) {
                    let mut clauses = self.clauses(from, to, inside);
                    for clause in &mut clauses {
                        clause.header = header;
                    }
                    if self.text.sign(at - 1) == Some(':') {
                        key = clauses.last().map(|clause| (clause.from, clause.to));
                    }
                    self.push(Sentence {
                        from,
                        to,
                        question,
                        clauses,
                        follows: from > start,
                        ..Sentence::default()
                    });
                    belongs.resize(self.sentences.len(), group);
                }
                if let (Some(group), Some(who)) = (group, self.person_in(start, at)) {
                    if who.firm && groups[group].0.is_none() {
                        self.people.push(who);
                        groups[group].0 = Some(self.people.len() - 1);
                    }
                }
            }
            match sign {
                Some('{') => {
                    groups.push((None, group));
                    open.push(Some(groups.len() - 1));
                    keys.push(key);
                }
                Some('[') => {
                    open.push(group);
                    keys.push(key);
                }
                Some('}' | ']') => {
                    open.pop();
                    keys.pop();
                }
                _ => {}
            }
            start = at + 1;
        }
        for (sentence, group) in self.sentences.iter_mut().zip(belongs) {
            let mut group = group;
            while let Some(index) = group {
                let (who, parent) = groups[index];
                if who.is_some() {
                    sentence.who = who;
                    break;
                }
                group = parent;
            }
        }
    }

    // --- names

    /// Whether a word is one that the lists know, and so no name.
    fn known(&self, at: usize) -> bool {
        let words = Words::get();
        let Some(word) = self.text.word(at) else {
            return true;
        };
        let sign = self.text.signs.within(at, at + 1).iter().any(|hit| {
            !matches!(
                hit.name,
                "short" | "and" | "or" | "to" | "per" | "at" | "aux"
            )
        });
        sign || self.text.topics.any_at(at).is_some()
            || self.text.things.any_at(at).is_some()
            || self.text.units.any_at(at).is_some()
            || self.text.money.any_at(at).is_some()
            || words.month(word).is_some()
            || words.weekday(word).is_some()
            || words.ignores(word)
    }

    /// The name that begins here. `any` takes small letters as well, as in
    /// a list.
    pub fn name_at(&self, from: usize, to: usize, any: bool) -> Option<Person> {
        let mut words = Vec::new();
        let (mut first, mut last) = (None, from);
        let mut at = from;
        while at < to && words.len() < 4 {
            let Some(token) = self.text.token(at) else {
                break;
            };
            if token.kind == Kind::Sign && token.sign == '.' && !words.is_empty() && at + 1 < to {
                at += 1;
                continue;
            }
            if token.kind != Kind::Word {
                break;
            }
            let title = self.text.signs.at(at, "greeting").is_some() && words.is_empty();
            if title {
                at += 1;
                continue;
            }
            let small = matches!(
                token.text.as_str(),
                "van" | "de" | "der" | "den" | "von" | "el" | "al" | "bin" | "da" | "di" | "ter"
            );
            let next_big = self.text.token(at + 1).is_some_and(|next| next.big);
            let joins = small && next_big && !words.is_empty();
            let names = (token.big || any) && (!self.known(at) || (joins && at > from));
            if !names && !joins {
                break;
            }
            words.push(token.text.clone());
            first.get_or_insert(token.start);
            last = token.end;
            at += 1;
        }
        let first = first?;
        let long = words.iter().any(|word| word.chars().count() > 1);
        long.then(|| Person {
            words,
            shown: self.text.chars[first..last].iter().collect(),
            firm: false,
        })
    }

    /// The person that a sentence names with a label or a greeting.
    fn person_in(&self, from: usize, to: usize) -> Option<Person> {
        let signs = &self.text.signs;
        for hit in signs.within(from, to) {
            let next = hit.to + 1;
            let colon = matches!(self.text.sign(next), Some(':' | '='));
            let after = if colon { next + 1 } else { next };
            let mut found = match hit.name {
                "nameLabel" => {
                    let first = hit.from == from
                        || hit
                            .from
                            .checked_sub(1)
                            .is_some_and(|before| self.text.sign(before).is_some());
                    if !first {
                        continue;
                    }
                    self.name_at(after, to, colon)
                }
                "nameLead" => self.name_at(after, to, false),
                _ => continue,
            };
            if let Some(person) = found.as_mut() {
                person.firm = true;
                return found;
            }
        }
        // "Dear Noor", "Welcome, Noor"
        let greeting = signs.at(from, "greeting")?;
        let mut at = greeting.to + 1;
        while at < to {
            if let Some(more) = signs.at(at, "greeting") {
                at = more.to + 1;
            } else if self.text.sign(at) == Some(',') {
                at += 1;
            } else {
                break;
            }
        }
        self.name_at(at, to, false)
    }

    // --- facts

    fn find_facts(&mut self, values: Vec<Worth>) {
        let mut values = values.into_iter().peekable();
        let mut last_value_sentence: Option<usize> = None;
        for index in 0..self.sentences.len() {
            let sentence = self.sentences[index].clone();
            let mut facts: Vec<Fact> = Vec::new();
            for (clause_index, clause) in sentence.clauses.iter().enumerate() {
                let mut own = Vec::new();
                while let Some(worth) = values.next_if(|worth| worth.from < clause.to) {
                    if worth.from >= clause.from {
                        own.extend(self.fact_of(worth, index, clause_index, clause));
                    }
                }
                self.said(index, clause_index, clause, &mut own);
                self.assign(index, clause_index, clause, &mut own);
                facts.append(&mut own);
            }
            while values.next_if(|worth| worth.from < sentence.to).is_some() {}
            self.inherit(&sentence, &mut facts, last_value_sentence);
            self.weigh(index, &mut facts);
            if sentence.opens {
                facts.retain(|fact| !fact.value.text.is_empty() || !fact.about.is_empty());
            }
            if !facts.is_empty() {
                last_value_sentence = Some(index);
            }
            self.sentences[index].agrees = self.agrees(&sentence);
            self.facts.append(&mut facts);
        }
        self.look_ahead();
    }

    fn agrees(&self, sentence: &Sentence) -> bool {
        let signs = &self.text.signs;
        let has = |name| signs.has(sentence.from, sentence.to, name);
        (has("agree") || has("confirm") || has("guarantee")) && !has("not") && !has("none")
    }

    fn header_has(&self, clause: &Clause, marks: &Marks, name: &str) -> bool {
        clause
            .header
            .is_some_and(|(from, to)| marks.has(from, to, name))
    }

    /// Turns a value into a fact, with the help of the clause around it.
    fn fact_of(
        &self,
        worth: Worth,
        sentence: usize,
        clause_index: usize,
        clause: &Clause,
    ) -> Option<Fact> {
        let text = &self.text;
        let has_topic = |name: &str| {
            text.topics.has(clause.from, clause.to, name)
                || self.header_has(clause, &text.topics, name)
        };
        let mut worth = worth;
        let priced = text.signs.has(clause.from, clause.to, "price")
            || self.header_has(clause, &text.signs, "price")
            || PRICED.iter().any(|name| has_topic(name));
        if worth.base == Base::Bare {
            let led = self.led_by_price(&worth, clause);
            if has_topic("discount") {
                worth.base = Base::Percent;
                worth.value.unit = "?".into();
            } else if led {
                worth.base = Base::Price;
                worth.value.unit = "?".into();
            } else {
                let unit = self.unit_around(&worth, clause)?;
                worth.base = if text.units.any_at(clause.from).is_some() || clause.header.is_some()
                {
                    Base::Quantity
                } else {
                    return None;
                };
                if matches!(
                    unit,
                    "nights" | "days" | "weeks" | "months" | "hours" | "minutes"
                ) {
                    worth.base = Base::Period;
                }
                worth.value.unit = unit.to_string();
            }
        }
        if worth.loose {
            let speaks = !text.topics.within(clause.from, clause.to).is_empty()
                || ["promise", "guarantee", "confirm", "agree", "available"]
                    .iter()
                    .any(|name| text.signs.has(clause.from, clause.to, name));
            if !speaks {
                return None;
            }
        }
        if worth.base == Base::Price && worth.per.is_empty() {
            let (from, to) = clause.header.unwrap_or((clause.from, worth.from));
            for (from, to) in [(from, to), (clause.from, worth.from)] {
                for hit in text.signs.within(from, to) {
                    let unit = text.units.any_at(hit.to + 1).filter(|_| hit.name == "per");
                    // "a night" says so only right after the price.
                    if let Some(unit) = unit.filter(|_| text.word(hit.from) != Some("a")) {
                        worth.per = vec![unit.name.to_string()];
                    }
                }
            }
        }
        let off = text.signs.at(worth.to + 1, "off").is_some() || worth.minus;
        let reduced = off && matches!(worth.base, Base::Percent | Base::Price);
        if worth.base == Base::Price && !reduced && !TURNED.iter().any(|name| has_topic(name)) {
            worth.value.below = Some(worth.below);
        }
        Some(Fact {
            base: worth.base,
            value: worth.value,
            from: worth.from,
            to: worth.to,
            sentence,
            clause: clause_index,
            about: if reduced {
                vec!["discount"]
            } else {
                Vec::new()
            },
            words: Vec::new(),
            bound: worth.bound,
            approx: worth.approx,
            stance: if worth.strict { "strict" } else { "yes" },
            promised: false,
            per: worth.per,
            tax: None,
            limits: Vec::new(),
            marked: priced || worth.minus,
            condition: false,
            limited_after: false,
        })
    }

    /// "Price: 120", "The total is 240"
    fn led_by_price(&self, worth: &Worth, clause: &Clause) -> bool {
        let text = &self.text;
        if clause.header.is_some()
            && (self.header_has(clause, &text.signs, "price")
                || PRICED
                    .iter()
                    .any(|name| self.header_has(clause, &text.topics, name)))
        {
            return true;
        }
        let mut at = worth.from;
        while at > clause.from {
            let before = at - 1;
            let step = matches!(text.sign(before), Some(':' | '='))
                || text.word(before).is_some_and(|word| LEADS.contains(&word));
            if !step {
                break;
            }
            at = before;
        }
        text.signs.before(at, "price").is_some()
            || PRICED
                .iter()
                .any(|name| text.topics.before(at, name).is_some())
    }

    /// "Persons: 2", or a column "Nights".
    fn unit_around(&self, worth: &Worth, clause: &Clause) -> Option<&'static str> {
        let units = &self.text.units;
        if let Some((from, to)) = clause.header {
            if let Some(hit) = units.within(from, to).first() {
                return Some(hit.name);
            }
        }
        let colon = worth.from.checked_sub(1)?;
        if colon <= clause.from || !matches!(self.text.sign(colon), Some(':' | '=')) {
            return None;
        }
        let hit = units.within(clause.from, colon).last().copied()?;
        (hit.to + 1 == colon).then_some(hit.name)
    }

    fn fact(&self, base: Base, hit: &Hit, sentence: usize, clause: usize) -> Fact {
        Fact {
            base,
            value: Value::default(),
            from: hit.from,
            to: hit.to,
            sentence,
            clause,
            about: Vec::new(),
            words: Vec::new(),
            bound: Bound::None,
            approx: false,
            stance: "yes",
            promised: false,
            per: Vec::new(),
            tax: None,
            limits: Vec::new(),
            marked: false,
            condition: false,
            limited_after: false,
        }
    }

    /// Statements without a value: free, included, available, cancelled.
    fn said(&self, sentence: usize, index: usize, clause: &Clause, facts: &mut Vec<Fact>) {
        let text = &self.text;
        let ranges = [Some((clause.from, clause.to)), clause.header];
        let whole = &self.sentences[sentence];
        let heading = whole
            .heading
            .and_then(|heading| self.sentences.get(heading))
            .map(|heading| (heading.from, heading.to));
        let empty = clause.to <= clause.from;
        let mut found: Vec<Fact> = Vec::new();
        let taxed = facts.iter().any(|fact| fact.base == Base::Price)
            && text.topics.has(clause.from, clause.to, "tax");
        for (at, range) in ranges.into_iter().chain([heading]).enumerate() {
            let Some((from, to)) = range else { continue };
            let own = at == 0;
            for hit in text.signs.within(from, to) {
                let (base, stance) = match hit.name {
                    "free" => (Base::Free, "yes"),
                    "included" if !taxed => (Base::Included, "yes"),
                    "excluded" if !taxed => (Base::Included, "no"),
                    "available" => (Base::Available, "yes"),
                    "soldOut" => (Base::Available, "no"),
                    "final" => (Base::Refund, "no"),
                    "guarantee" if own => (Base::Guarantee, "yes"),
                    "confirm" if own => (Base::Confirmed, "yes"),
                    "unknown" if own => (Base::Unknown, "yes"),
                    "have" if own && self.has_room(hit, clause) => (Base::Available, "yes"),
                    _ => continue,
                };
                let mut fact = self.fact(base, hit, sentence, index);
                fact.stance = stance;
                if !own {
                    // Words above count for what stands below them.
                    if empty {
                        continue;
                    }
                    (fact.from, fact.to) = (clause.from, clause.to - 1);
                }
                let twice = found.iter().any(|other: &Fact| other.base == base);
                if !twice {
                    found.push(fact);
                }
            }
        }
        if empty {
            // An empty cell: the list does not know it.
            if let Some((from, _)) = clause.header {
                let at = clause.from.min(text.tokens.len().saturating_sub(1));
                let hit = Hit {
                    from: at.min(from.max(at)),
                    to: at,
                    name: "unknown",
                };
                found.push(self.fact(Base::Unknown, &hit, sentence, index));
            }
        }
        for hit in text.topics.within(clause.from, clause.to) {
            let base = match hit.name {
                "refund" => Base::Refund,
                "discount" => Base::Discount,
                _ => continue,
            };
            let told = found.iter().any(|fact| fact.base == base)
                || (base == Base::Discount
                    && facts
                        .iter()
                        .any(|fact| matches!(fact.base, Base::Percent | Base::Price)));
            if !told {
                let mut fact = self.fact(base, hit, sentence, index);
                let sure = text.signs.has(clause.from, clause.to, "refunded")
                    || ["promise", "guarantee", "confirm", "have"]
                        .iter()
                        .any(|name| text.signs.has(clause.from, clause.to, name));
                if base == Base::Refund && !sure {
                    fact.stance = "vague";
                }
                found.push(fact);
            }
        }
        if let Some(fact) = self.cancelled(sentence, index, clause) {
            found.push(fact);
        }
        facts.append(&mut found);
        facts.sort_by_key(|fact| fact.from);
    }

    /// "We have a room": only for what somebody can take or book.
    fn has_room(&self, have: &Hit, clause: &Clause) -> bool {
        let next = have.to + 1;
        let end = clause.to.min(next + 6);
        self.text.things.within(next, end).iter().any(|hit| {
            matches!(
                hit.name,
                "room" | "table" | "ticket" | "parking" | "cot" | "bike" | "upgrade"
            )
        })
    }

    /// Somebody takes a booking back. A condition of the house does not.
    fn cancelled(&self, index: usize, number: usize, clause: &Clause) -> Option<Fact> {
        let signs = &self.text.signs;
        let sentence = &self.sentences[index];
        let within = |name| signs.has(clause.from, clause.to, name);
        let around = |name| signs.has(sentence.from, sentence.to, name);
        let verb = signs
            .within(clause.from, clause.to)
            .iter()
            .find(|hit| hit.name == "cancel")
            .copied();
        let noun = signs
            .within(clause.from, clause.to)
            .iter()
            .find(|hit| hit.name == "cancelNoun")
            .copied();
        let hit = match (verb, noun) {
            (Some(hit), _) => hit,
            (None, Some(hit)) => {
                let short = clause.to - clause.from <= 3 && !around("until");
                if !within("booking") && !short {
                    return None;
                }
                hit
            }
            _ => return None,
        };
        let no = within("not") || within("none");
        let policy = within("policy") || within("free") || within("until");
        let other = within("elsewhere") && !within("booking");
        let asks = sentence.question && !around("wantsCancel");
        let open = around("condition") || around("open") || around("hedge") || around("instruct");
        if no || policy || other || asks || open {
            return None;
        }
        Some(self.fact(Base::Cancel, &hit, index, number))
    }

    /// Gives every word about a subject to the nearest fact of its clause.
    fn assign(&self, sentence: usize, index: usize, clause: &Clause, facts: &mut Vec<Fact>) {
        let text = &self.text;
        let mut hits: Vec<Hit> = text.topics.within(clause.from, clause.to).to_vec();
        hits.extend_from_slice(text.things.within(clause.from, clause.to));
        hits.sort_by_key(|hit| hit.from);
        let none: Vec<usize> = text
            .signs
            .within(clause.from, clause.to)
            .iter()
            .filter(|hit| hit.name == "none")
            .map(|hit| hit.to)
            .collect();
        let mut denied: Vec<Hit> = Vec::new();
        let taxed = facts.iter().any(|fact| fact.base == Base::Price);
        for hit in hits {
            // "without breakfast", "no early check-in"
            let refused = none.iter().any(|at| hit.from > *at && hit.from - at <= 3);
            let nearest = facts
                .iter()
                .enumerate()
                .filter(|(_, fact)| takes(fact))
                .map(|(index, fact)| {
                    let inside = hit.from >= fact.from && hit.to <= fact.to;
                    let far = if inside {
                        0
                    } else if hit.from > fact.to {
                        2 * (hit.from - fact.to) + 1
                    } else {
                        2 * fact.from.saturating_sub(hit.to)
                    };
                    (far, index)
                })
                .min();
            if refused {
                let owned = nearest.is_some_and(|(_, index)| {
                    let fact = &facts[index];
                    fact.from > hit.to && (fact.from - hit.to <= 3 || fact.value.text.is_empty())
                        || (fact.from <= hit.from && fact.value.text.is_empty())
                });
                if !owned {
                    denied.push(hit);
                    continue;
                }
            }
            if hit.name == "tax" && taxed {
                let has = |name| text.signs.has(clause.from, clause.to, name);
                let without = has("excluded") || none.iter().any(|at| *at < hit.from);
                let with = has("included") || self.with_tax(&hit);
                if with || without {
                    for fact in facts.iter_mut().filter(|fact| fact.base == Base::Price) {
                        fact.tax = Some(!without);
                    }
                    continue;
                }
            }
            if let Some((_, index)) = nearest {
                facts[index].about.push(hit.name);
            }
        }
        // A fact without a subject shares the one of its neighbour. In "EUR 90,
        // breakfast included" the price is not the one of the breakfast.
        let given = |fact: &Fact| matches!(fact.base, Base::Free | Base::Included);
        let known: Vec<(usize, bool, Vec<&'static str>)> = facts
            .iter()
            .filter(|fact| takes(fact) && !fact.about.is_empty())
            .map(|fact| (fact.from, given(fact), fact.about.clone()))
            .collect();
        for fact in facts.iter_mut().filter(|fact| takes(fact)) {
            if fact.about.is_empty() {
                let priced = fact.base == Base::Price;
                let others = known.iter().filter(|(_, given, _)| !(priced && *given));
                let near = others.min_by_key(|(from, _, _)| {
                    let before = *from < fact.from;
                    (!before, from.abs_diff(fact.from))
                });
                if let Some((_, _, about)) = near {
                    fact.about = about.clone();
                }
            }
        }
        for hit in denied {
            let mut fact = self.fact(Base::Denied, &hit, sentence, index);
            fact.about.push(hit.name);
            facts.push(fact);
        }
    }

    fn with_tax(&self, tax: &Hit) -> bool {
        let before = tax.from.checked_sub(1).and_then(|at| self.text.word(at));
        matches!(
            before,
            Some("with" | "ttc" | "incl" | "inkl" | "met" | "mit" | "avec" | "con")
        )
    }

    /// What a fact is about when its own clause does not say it.
    fn inherit(&self, sentence: &Sentence, facts: &mut [Fact], before: Option<usize>) {
        let text = &self.text;
        let named = |from: usize, to: usize| -> Vec<&'static str> {
            let mut names: Vec<&'static str> = Vec::new();
            for hit in text.topics.within(from, to) {
                names.push(hit.name);
            }
            for hit in text.things.within(from, to) {
                names.push(hit.name);
            }
            names
        };
        let full: Vec<bool> = (0..sentence.clauses.len())
            .map(|index| facts.iter().any(|fact| fact.clause == index && takes(fact)))
            .collect();
        // "Cancelled, Noor, 11 May" is no date of a cancellation policy.
        let status: Vec<bool> = (0..sentence.clauses.len())
            .map(|index| {
                facts
                    .iter()
                    .any(|fact| fact.clause == index && fact.base == Base::Cancel)
            })
            .collect();
        let label = sentence.clauses.first().and_then(|clause| {
            let colon = (clause.from..clause.to.min(clause.from + 6))
                .find(|at| text.sign(*at) == Some(':'))?;
            Some(named(clause.from, colon)).filter(|names| !names.is_empty())
        });
        let index = facts.first().map(|fact| fact.sentence).unwrap_or(0);
        for fact in facts.iter_mut().filter(|fact| takes(fact)) {
            let clause = sentence.clauses[fact.clause];
            if fact.about.is_empty() {
                if let Some((from, to)) = clause.header {
                    fact.about = named(from, to);
                }
            }
            if fact.about.is_empty() && sentence.table.is_some() && clause.header.is_none() {
                // | Check-in | 15:00 |
                let left = fact.clause.checked_sub(1).filter(|left| !full[*left]);
                if let Some(cell) = left.and_then(|left| sentence.clauses.get(left)) {
                    fact.about = named(cell.from, cell.to);
                }
            }
            if fact.about.is_empty() && sentence.table.is_none() {
                for far in 1..=6 {
                    let near = [fact.clause.checked_sub(far), Some(fact.clause + far)];
                    let found = near.into_iter().flatten().find_map(|index| {
                        let other = sentence.clauses.get(index)?;
                        let names = named(other.from, other.to);
                        (!full[index] && !status[index] && !names.is_empty()).then_some(names)
                    });
                    if let Some(names) = found {
                        fact.about = names;
                        break;
                    }
                }
                if fact.about.is_empty() && fact.clause > 0 {
                    fact.about = label.clone().unwrap_or_default();
                }
            }
            if fact.about.is_empty() {
                let above = sentence.heading.or_else(|| {
                    let last = index.checked_sub(1).filter(|_| sentence.follows)?;
                    let fits = before != Some(last) && sentence.table.is_none();
                    fits.then_some(last)
                });
                if let Some(above) = above.and_then(|above| self.sentences.get(above)) {
                    let mut names = named(above.from, above.to);
                    // "Thank you for your message." is about nothing below.
                    names.retain(|name| !matches!(*name, "message" | "sent"));
                    if above.table.is_none() && (names.len() == 1 || sentence.heading.is_some()) {
                        fact.about = names;
                    }
                }
            }
            tidy(fact);
        }
    }

    /// Whether the text says a fact, denies it or leaves it open.
    fn weigh(&self, index: usize, facts: &mut [Fact]) {
        let signs = &self.text.signs;
        let sentence = &self.sentences[index];
        let list = sentence.table.is_some() || self.text.json;
        let around = |name| signs.has(sentence.from, sentence.to, name);
        let heading = sentence
            .heading
            .and_then(|heading| self.sentences.get(heading));
        let above = |name| heading.is_some_and(|above| signs.has(above.from, above.to, name));
        let asks = sentence.question || around("ask") || above("ask");
        let approved = around("approved") && !sentence.question;
        // What a part without a fact of its own says counts for the others.
        let wide = |name: &str| {
            sentence.clauses.iter().enumerate().any(|(at, clause)| {
                let has = signs.has(clause.from, clause.to, name);
                let own = facts.iter().any(|fact| {
                    fact.clause == at && !matches!(fact.base, Base::Unknown | Base::Confirmed)
                }) || !self.text.topics.within(clause.from, clause.to).is_empty()
                    || !self.text.things.within(clause.from, clause.to).is_empty();
                has && !own && !(list && self.labelled(clause))
            })
        };
        let unknown = wide("unknown") || above("unknown");
        // "for children only"
        let last = sentence.to.saturating_sub(1);
        let only = signs.at(last, "onlyLast").is_some();
        let condition = if list {
            wide("condition") || only
        } else {
            around("condition") || above("condition") || only
        };
        let confirmed = around("confirm") || above("confirm");
        let guaranteed = around("guarantee");
        let words: Vec<Vec<String>> = sentence
            .clauses
            .iter()
            .map(|clause| self.content(clause))
            .collect();
        let bases: Vec<(usize, Base)> = facts.iter().map(|fact| (fact.clause, fact.base)).collect();
        let limits: Vec<(usize, String)> = facts
            .iter()
            .filter_map(|fact| Some((fact.clause, limit(fact)?)))
            .collect();
        let costs: Vec<(usize, String)> = facts
            .iter()
            .filter(|fact| fact.base == Base::Price && fact.marked && fact.stance != "no")
            .map(|fact| (fact.clause, format!("costs {}", fact.value.text)))
            .collect();
        let dates: Vec<(usize, String)> = facts
            .iter()
            .filter(|fact| fact.base == Base::Date)
            .map(|fact| (fact.from, fact.value.text.clone()))
            .collect();
        for fact in facts.iter_mut() {
            let clause = sentence.clauses[fact.clause];
            let within = |name: &str| signs.has(clause.from, clause.to, name);
            let strict = fact.stance == "strict";
            if strict {
                fact.stance = "yes";
            }
            let hidden = within("condition")
                && signs
                    .within(clause.from, clause.to)
                    .iter()
                    .any(|hit| hit.name == "condition" && hit.from < fact.from);
            fact.condition = hidden;
            let no = self.refused(fact, &clause);
            if no && strict && fact.bound != Bound::None {
                // "not before 15:00" means from 15:00.
                fact.bound = match fact.bound {
                    Bound::Until => Bound::From,
                    _ => Bound::Until,
                };
            } else if no {
                fact.stance = match (fact.base, fact.stance) {
                    (Base::Confirmed | Base::Guarantee, _) => "unknown",
                    (Base::Unknown, _) => "yes",
                    (_, "no") => "no",
                    _ => "no",
                };
            }
            let open = if around("instruct") {
                "instruct"
            } else if around("open") && !sentence.question {
                "open"
            } else if asks {
                if approved {
                    "mixed"
                } else {
                    "asked"
                }
            } else if (within("unknown") || unknown) && fact.base != Base::Unknown {
                "unknown"
            } else if condition || within("condition") {
                "condition"
            } else if around("hedge") || above("hedge") {
                "hedge"
            } else {
                fact.stance
            };
            fact.stance = open;
            fact.promised = confirmed || guaranteed;
            if fact.base == Base::Price {
                fact.words = self.priced(sentence, &bases, fact.clause);
            } else if !matches!(fact.base, Base::Date | Base::Time) {
                fact.words = words[fact.clause].clone();
            }
            if fact.base == Base::Available {
                fact.limits = dates.iter().map(|(_, date)| date.clone()).collect();
            } else if limit(fact).is_none() {
                fact.limits = limits
                    .iter()
                    .filter(|(clause, _)| *clause == fact.clause)
                    .map(|(_, limit)| limit.clone())
                    .collect();
            }
            if fact.base == Base::Time {
                // "Early check-in at 10:00 costs 20 EUR"
                let named = costs.iter().filter(|(clause, _)| *clause == fact.clause);
                fact.limits.extend(named.map(|(_, cost)| cost.clone()));
            }
            fact.limits.sort();
            fact.limits.dedup();
        }
    }

    /// "phone: unknown" says nothing about the other cells.
    fn labelled(&self, clause: &Clause) -> bool {
        if clause.header.is_some_and(|(from, to)| {
            !self.text.signs.has(from, to, "status") && !self.text.signs.has(from, to, "booking")
        }) {
            return true;
        }
        let colon = (clause.from..clause.to).find(|at| self.text.sign(*at) == Some(':'));
        colon.is_some_and(|colon| {
            !self.text.signs.has(clause.from, colon, "status")
                && !self.text.signs.has(clause.from, colon, "booking")
        })
    }

    fn refused(&self, fact: &Fact, clause: &Clause) -> bool {
        let signs = &self.text.signs;
        if signs.has(clause.from, clause.to, "not") {
            return true;
        }
        let value = !fact.value.text.is_empty();
        let zero = fact.value.text == "0"
            || (fact.base == Base::Available
                && (clause.from..clause.to).any(|at| {
                    self.text
                        .token(at)
                        .is_some_and(|token| token.kind == Kind::Number && token.text == "0")
                }));
        if zero && matches!(fact.base, Base::Percent | Base::Available) {
            return true;
        }
        signs
            .within(clause.from, clause.to)
            .iter()
            .filter(|hit| hit.name == "none")
            .any(|hit| {
                if fact.base == Base::Available {
                    return true;
                }
                if fact.from < hit.from {
                    // "discount: none"
                    return !value && matches!(fact.base, Base::Discount | Base::Refund);
                }
                let between = self.text.topics.within(hit.to + 1, fact.from).first();
                fact.from - hit.to <= 2
                    || between.is_some_and(|topic| {
                        topic.from - hit.to <= 2 && fact.about.contains(&topic.name)
                    })
            })
    }

    /// Words that say what a promise is about when no list knows them.
    fn content(&self, clause: &Clause) -> Vec<String> {
        let words = Words::get();
        let counts = |word: &str| word.chars().count() >= 4 && !words.ignores(word);
        self.words_of(clause.from, clause.to, counts)
    }

    /// What a price is for: the words beside it, and those before it up to the
    /// price of another thing, as in "Basic haircut — 30 EUR".
    fn priced(&self, sentence: &Sentence, facts: &[(usize, Base)], at: usize) -> Vec<String> {
        let words_of = |from: usize, to: usize| {
            let counts = |word: &str| Words::get().tells_apart(word);
            self.words_of(from, to, counts)
        };
        let of = |clause: &Clause| words_of(clause.from, clause.to);
        let has_price = |at: usize| facts.contains(&(at, Base::Price));
        let (before, after) = sentence.clauses.split_at(at);
        let Some((own, after)) = after.split_first() else {
            return Vec::new();
        };
        let mut found = of(own);
        found.extend(
            own.header
                .into_iter()
                .flat_map(|(from, to)| words_of(from, to)),
        );
        for (index, clause) in before.iter().enumerate().rev() {
            if !has_price(index) {
                found.extend(of(clause));
            } else if sentence.table.is_none() {
                break;
            }
        }
        if found.is_empty() && !after.is_empty() && !has_price(at + 1) {
            found.extend(of(&after[0]));
        }
        let heading = sentence.heading.and_then(|above| self.sentences.get(above));
        found.extend(
            heading
                .into_iter()
                .flat_map(|above| words_of(above.from, above.to)),
        );
        found.sort_unstable();
        found.dedup();
        found
    }

    fn words_of(&self, from: usize, to: usize, counts: impl Fn(&str) -> bool) -> Vec<String> {
        let text = &self.text;
        let words = Words::get();
        let mut found = Vec::new();
        let mut covered = from;
        for at in from..to {
            for marks in [
                &text.topics,
                &text.things,
                &text.signs,
                &text.units,
                &text.money,
            ] {
                for hit in marks.within(at, at + 1) {
                    covered = covered.max(hit.to + 1);
                }
            }
            if at < covered {
                continue;
            }
            let Some(word) = text.word(at) else { continue };
            let small = !counts(word)
                || words.month(word).is_some()
                || words.weekday(word).is_some()
                || words.number(word).is_some();
            if !small && found.len() < 12 {
                found.push(stem(word));
            }
        }
        found
    }

    /// "Arrival at 10:00. This is not confirmed yet."
    fn look_ahead(&mut self) {
        let mut limits: Vec<(usize, &'static str)> = Vec::new();
        let mut with_facts = vec![false; self.sentences.len()];
        for fact in &self.facts {
            if !matches!(fact.base, Base::Unknown | Base::Guarantee | Base::Confirmed) {
                with_facts[fact.sentence] = true;
            }
        }
        for (index, sentence) in self.sentences.iter().enumerate().skip(1) {
            let named = !self
                .text
                .topics
                .within(sentence.from, sentence.to)
                .is_empty()
                || !self
                    .text
                    .things
                    .within(sentence.from, sentence.to)
                    .is_empty();
            if !sentence.follows || with_facts[index] || named || sentence.table.is_some() {
                continue;
            }
            let signs = &self.text.signs;
            let has = |name| signs.has(sentence.from, sentence.to, name);
            let first = signs.has(sentence.from, sentence.from + 2, "condition");
            let unsure = has("unknown") || (has("not") && (has("confirm") || has("guarantee")));
            if unsure {
                limits.push((index - 1, "unknown"));
            } else if first {
                limits.push((index - 1, "condition"));
            }
        }
        for (sentence, stance) in limits {
            for fact in &mut self.facts {
                if fact.sentence == sentence && fact.stance == "yes" && fact.base != Base::Cancel {
                    fact.stance = stance;
                    fact.limited_after = true;
                }
            }
        }
    }

    /// The characters of a sentence around a fact, at most about 300.
    pub fn passage(&self, fact: &Fact) -> (usize, usize) {
        let sentence = &self.sentences[fact.sentence];
        let tokens = &self.text.tokens;
        let last = tokens.len().saturating_sub(1);
        // An empty cell has no words of its own.
        let last = last.min(sentence.to.saturating_sub(1));
        let (mut from, mut to) = (fact.from.min(last), fact.to.min(last));
        let end = match self.sentences.get(fact.sentence + 1) {
            Some(next) if fact.limited_after => next.to.saturating_sub(1),
            _ => last,
        };
        let start = tokens[from].start;
        // "Included:" above a list belongs to what it says.
        let above = sentence.heading.map(|heading| self.sentences[heading].from);
        let begin = above
            .filter(|above| start - tokens[*above].start <= 150)
            .unwrap_or(sentence.from)
            .min(from);
        while from > begin && start - tokens[from - 1].start <= 150 {
            from -= 1;
        }
        let first = tokens[from].start;
        while to < end && tokens[to + 1].end - first <= 300 {
            to += 1;
        }
        // The point at the end belongs to it.
        let closes = to == end
            && to + 1 < tokens.len()
            && tokens[to + 1].kind == Kind::Sign
            && matches!(tokens[to + 1].sign, '.' | '!' | '?');
        let to = if closes { to + 1 } else { to };
        let (mut start, mut end) = (tokens[from].start, tokens[to].end);
        let quote = |at: Option<usize>| at.and_then(|at| self.text.chars.get(at)) == Some(&'"');
        if self.text.json && quote(start.checked_sub(1)) {
            start -= 1;
        }
        if self.text.json && quote(Some(end)) {
            end += 1;
        }
        (start, end)
    }
}

/// Facts that a word about a subject can belong to.
fn takes(fact: &Fact) -> bool {
    !matches!(
        fact.base,
        Base::Cancel | Base::Confirmed | Base::Guarantee | Base::Denied
    )
}

/// How a fact limits another one: "until 5 May", "from 3 nights".
fn limit(fact: &Fact) -> Option<String> {
    let bound = match fact.bound {
        Bound::None if fact.base == Base::Period => "for",
        Bound::None => return None,
        Bound::From => "from",
        Bound::Until => "until",
    };
    let value = match fact.base {
        Base::Date | Base::Time => fact.value.text.clone(),
        Base::Period | Base::Quantity => format!("{} {}", fact.value.text, fact.value.unit),
        _ => return None,
    };
    Some(format!("{bound} {value}"))
}

/// Leaves out what says nothing more about a fact.
fn tidy(fact: &mut Fact) {
    let about = &mut fact.about;
    about.sort_unstable();
    about.dedup();
    let has = |about: &[&str], names: &[&str]| about.iter().any(|name| names.contains(name));
    let stay = ["arrival", "departure"];
    let mut drop: Vec<&str> = Vec::new();
    if about.len() > 1 {
        drop.push("seeing");
    }
    if has(about, &["arrival", "departure", "delivery", "meeting"]) {
        drop.extend(["opening", "closing"]);
    }
    if has(about, &stay) {
        drop.push("reception");
    }
    if has(about, &["shipping"]) {
        drop.extend(["delivery", "fee"]);
    }
    let promise = matches!(
        fact.base,
        Base::Available | Base::Free | Base::Included | Base::Unknown
    );
    if !promise {
        drop.push("room");
    }
    match fact.base {
        Base::Price => {
            drop.push("payment");
            if has(about, &["deposit", "refund", "discount", "shipping", "tax"]) {
                drop.extend(["total", "fee"]);
            }
        }
        Base::Refund => drop.push("refund"),
        Base::Discount => drop.push("discount"),
        Base::Quantity | Base::Bare => {
            drop.extend([
                "arrival",
                "departure",
                "payment",
                "total",
                "table",
                "ticket",
            ]);
        }
        Base::Period if fact.value.unit == "nights" => {
            drop.extend(["arrival", "departure", "payment", "total"]);
        }
        Base::Free | Base::Included | Base::Available => {
            drop.extend(["payment", "total", "opening", "closing"]);
        }
        Base::Date if has(about, &stay) || about.as_slice() == ["breakfast"] => {
            drop.push("breakfast");
        }
        _ => {}
    }
    about.retain(|name| !drop.contains(name));
    // The end of a stay is the departure.
    let whole = about.is_empty() || about.as_slice() == ["arrival"];
    if fact.base == Base::Date && fact.bound == Bound::Until && whole {
        *about = vec!["departure"];
    }
}

fn lines(text: &Text) -> Vec<(usize, usize)> {
    let mut lines = Vec::new();
    let mut start = 0;
    for (at, token) in text.tokens.iter().enumerate() {
        if token.kind == Kind::Break {
            if at > start {
                lines.push((start, at));
            }
            start = at + 1;
        }
    }
    if text.tokens.len() > start {
        lines.push((start, text.tokens.len()));
    }
    lines
}

fn tables(text: &mut Text, lines: &[(usize, usize)]) -> Vec<Table> {
    let mut found = Vec::new();
    let mut line = 0;
    while line < lines.len() {
        let table = ['|', '\t', ';', ',']
            .into_iter()
            .find_map(|sign| table_from(text, lines, line, sign));
        let Some(table) = table else {
            line += 1;
            continue;
        };
        for (from, to) in &lines[table.first..=table.last] {
            for at in *from..*to {
                let token = &text.tokens[at];
                text.hard[at] = token.kind == Kind::Sign && token.sign == table.sign;
            }
        }
        line = table.last + 1;
        found.push(table);
    }
    found
}

fn table_from(text: &Text, lines: &[(usize, usize)], first: usize, sign: char) -> Option<Table> {
    let count = |line: usize| {
        let (from, to) = lines[line];
        text.tokens[from..to]
            .iter()
            .filter(|token| token.kind == Kind::Sign && token.sign == sign)
            .count()
    };
    let least = if matches!(sign, '|' | '\t') { 1 } else { 2 };
    let cells = count(first);
    if cells < least || cells >= MOST_CLAUSES {
        return None;
    }
    let ended = |line: usize| {
        let last = &text.tokens[lines[line].1 - 1];
        last.kind == Kind::Sign && matches!(last.sign, '.' | '!' | '?')
    };
    let long = |line: usize| lines[line].1 - lines[line].0 > (cells + 1) * 12;
    let fits = |line: usize| {
        let close = line == first || text.tokens[lines[line].0 - 1].sign != '¶';
        close && count(line) == cells && (least == 1 || (!ended(line) && !long(line)))
    };
    let mut last = first;
    if !fits(first) {
        return None;
    }
    while last + 1 < lines.len() && fits(last + 1) {
        last += 1;
    }
    if last == first {
        return None;
    }
    let numbers = |line: usize| {
        let (from, to) = lines[line];
        text.tokens[from..to]
            .iter()
            .any(|token| token.kind == Kind::Number)
    };
    let (from, to) = lines[first];
    let states = ["confirm", "cancel", "unknown"]
        .iter()
        .any(|name| text.signs.has(from, to, name));
    let header = !numbers(first) && (first + 1..=last).any(numbers) && !states;
    let filled = |line: usize| {
        let (from, to) = lines[line];
        let mut cells = vec![false];
        for token in &text.tokens[from..to] {
            if token.kind == Kind::Sign && token.sign == sign {
                cells.push(false);
            } else if let Some(cell) = cells.last_mut() {
                *cell |= token.kind != Kind::Sign;
            }
        }
        cells.iter().filter(|cell| **cell).count()
    };
    let named = |line: usize| {
        let (from, _) = lines[line];
        let to = from + 4;
        !text.topics.within(from, to).is_empty()
            || !text.things.within(from, to).is_empty()
            || text.signs.has(from, to, "nameLabel")
    };
    let pairs = (first..=last).all(|line| filled(line) <= 2) && (first..=last).any(named);
    Some(Table {
        first,
        last,
        sign,
        header: header && !pairs,
        pairs,
    })
}
