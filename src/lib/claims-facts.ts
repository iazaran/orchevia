/**
 * Puts the values of a text into sentences: what each one is about, for whom,
 * and whether the text says it, denies it or leaves it open. The twin of
 * `claims/facts.rs` in the core.
 */
import {
  LEADS,
  noValue,
  stem,
  Text,
  words as lists,
  type Base,
  type Bound,
  type Hit,
  type Marks,
  type Value,
  type Worth,
} from './claims-read';

/** A part of a sentence, or a cell of a table. Ends are not included. */
export interface Clause {
  from: number;
  to: number;
  /** The words above a column, or the key that a group of values has. */
  header: [number, number] | null;
}

export interface Sentence {
  from: number;
  to: number;
  question: boolean;
  clauses: Clause[];
  /** The table that this is a row of. */
  table: number | null;
  /** The sentence with a colon at its end that stands above. */
  heading: number | null;
  /** Directly after the sentence before, in the same paragraph. */
  follows: boolean;
  /** The person whose booking or order this is about. */
  who: number | null;
  /** That person was named in an earlier paragraph. */
  far: boolean;
  /** Grants what was asked: "that is fine". */
  agrees: boolean;
  /** Ends with a colon: it speaks about the lines below. */
  opens: boolean;
}

export interface Person {
  words: string[];
  shown: string;
  /** From a label or a list, and not only from a greeting. */
  firm: boolean;
}

/** Whether a word can tell the price of one thing from that of another: "double",
 * "men" and "XL", but not "the" or "please". */
const tellsApart = (word: string): boolean =>
  lengthOf(word) > 1 &&
  !lists.small.has(word) &&
  (!lists.ignored.has(word) || lists.kinds.has(word));

export interface Fact {
  base: Base;
  value: Value;
  /** The first and the last token. */
  from: number;
  to: number;
  sentence: number;
  clause: number;
  about: string[];
  /** Words that no list knows: "free welcome drink". */
  words: string[];
  bound: Bound;
  approx: boolean;
  /** "yes", "no", or why the text is not sure. */
  stance: string;
  /** The text confirms or guarantees it. */
  promised: boolean;
  per: string[];
  /** Whether tax is part of a price, when the text says it. */
  tax: boolean | null;
  /** Limits of a promise: "until 5 May". */
  limits: string[];
  /** The text calls it a price. */
  marked: boolean;
  /** Stands in the part of the sentence that is only a condition. */
  condition: boolean;
  /** The sentence after it takes something back. */
  limitedAfter: boolean;
}

/** A line that stands in a table: where its cells are divided. */
interface Table {
  first: number;
  last: number;
  sign: string;
  header: boolean;
  /** Two cells in a line: a name and its value, and not a row for each person. */
  pairs: boolean;
}

type Range = [number, number];

/** A sentence with more parts than this is read in pieces. */
const MOST_CLAUSES = 64;
/** What people write with a minus and mean without it: "Paid: -50 EUR". */
const TURNED = ['payment', 'deposit', 'refund', 'discount'];
const PRICED = ['total', 'deposit', 'fee', 'shipping', 'tax', 'refund'];

const lengthOf = (word: string): number => Array.from(word).length;
const sorted = (names: string[]): string[] => [...new Set(names)].sort();

const newSentence = (given: Partial<Sentence> & Range2): Sentence => ({
  question: false,
  clauses: [],
  table: null,
  heading: null,
  follows: false,
  who: null,
  far: false,
  agrees: false,
  opens: false,
  ...given,
});
interface Range2 {
  from: number;
  to: number;
}

export class Reading {
  text: Text;
  sentences: Sentence[] = [];
  people: Person[] = [];
  facts: Fact[] = [];
  tables: number;

  constructor(given: string) {
    const text = new Text(given);
    this.text = text;
    const lines = linesOf(text);
    const tables = text.json ? [] : tablesOf(text, lines);
    this.tables = tables.length;
    const values = text.values();
    const inside = text.tokens.map(() => false);
    for (const worth of values) inside.fill(true, worth.from + 1, worth.to + 1);
    if (text.json) this.objects(inside);
    else this.prose(lines, tables, inside);
    this.findFacts(values);
  }

  // --- sentences

  private prose(lines: Range[], tables: Table[], inside: boolean[]): void {
    let heading: [number, boolean] | null = null;
    let person: [number, boolean] | null = null;
    const starts = new Map(tables.map((table, index) => [table.first, index]));
    for (let line = 0; line < lines.length; line += 1) {
      const [first, to] = lines[line] ?? [0, 0];
      const broken = first > 0 && this.text.tokens[first - 1]?.sign === '¶';
      if (broken) {
        heading = null;
        if (person) person = [person[0], true];
      }
      const index = starts.get(line);
      const table = index === undefined ? undefined : tables[index];
      if (table && index !== undefined) {
        this.table(index, table, lines);
        line = table.last;
        heading = null;
        person = null;
        continue;
      }
      const bullet = this.text.sign(first) === '•';
      const from = bullet ? first + 1 : first;
      if (heading?.[1] && !bullet) heading = null;
      const begin = this.sentences.length;
      this.split(from, to, inside).forEach(([start, end, question], part) => {
        const clauses = this.clauses(start, end, inside);
        const named = this.personIn(start, end);
        if (named) {
          this.people.push(named);
          person = [this.people.length - 1, false];
        }
        this.push(
          newSentence({
            from: start,
            to: end,
            question,
            clauses,
            heading: heading ? heading[0] : null,
            follows: part > 0 || (!broken && line > 0),
            who: person ? person[0] : null,
            far: person ? person[1] : false,
          }),
        );
      });
      const opened = this.sentences[begin];
      const opens =
        this.sentences.length === begin + 1 &&
        to > from &&
        this.text.sign(to - 1) === ':';
      if (opens && opened) {
        opened.opens = true;
        const next = lines[line + 1];
        heading = [begin, next !== undefined && this.text.sign(next[0]) === '•'];
      } else if (heading && !heading[1]) {
        heading = null;
      }
    }
  }

  private push(sentence: Sentence): void {
    const all = sentence.clauses;
    if (all.length <= MOST_CLAUSES) {
      this.sentences.push(sentence);
      return;
    }
    for (let at = 0; at < all.length; at += MOST_CLAUSES) {
      const clauses = all.slice(at, at + MOST_CLAUSES);
      const part = { ...sentence, clauses };
      if (at > 0) part.from = clauses[0]?.from ?? part.from;
      if (at + MOST_CLAUSES < all.length) {
        part.to = clauses[clauses.length - 1]?.to ?? part.to;
      }
      this.sentences.push(part);
    }
  }

  /** Divides a line at its points, question marks and semicolons. */
  private split(
    from: number,
    to: number,
    inside: boolean[],
  ): [number, number, boolean][] {
    const found: [number, number, boolean][] = [];
    let start = from;
    for (let at = from; at < to; at += 1) {
      const sign = this.text.sign(at);
      if (sign === null) continue;
      const ends =
        '!?;'.includes(sign) || (sign === '.' && !inside[at] && this.ends(at, to));
      if (!ends) continue;
      if (at > start) found.push([start, at, sign === '?']);
      start = at + 1;
    }
    if (to > start) found.push([start, to, false]);
    return found;
  }

  /** Whether a point is the end of a sentence. */
  private ends(at: number, to: number): boolean {
    const next = this.text.tokens[at + 1];
    if (at + 1 >= to || !next) return true;
    if (next.glued && next.kind !== 'sign') return false;
    const before = this.text.tokens[at - 1];
    if (before?.kind !== 'word') return true;
    const short =
      this.text.signs.at(at - 1, 'short') !== undefined ||
      (lengthOf(before.text) === 1 && before.text !== 'm' && before.text !== 'h');
    return !short;
  }

  private clauses(from: number, to: number, inside: boolean[]): Clause[] {
    const found: Clause[] = [];
    let start = from;
    const push = (end: number): void => {
      if (end > start) found.push({ from: start, to: end, header: null });
      start = end + 1;
    };
    for (let at = from; at < to; at += 1) {
      if (inside[at]) continue;
      const sign = this.text.sign(at);
      if (sign !== null && ',()|\t'.includes(sign)) push(at);
      else if (sign === '-') {
        const spaced =
          !this.text.tokens[at]?.glued && this.text.tokens[at + 1]?.glued === false;
        const range =
          inside[at + 1] === true ||
          (at > 0 && this.text.tokens[at - 1]?.kind === 'number');
        if (spaced && !range) push(at);
      } else if (sign === null) {
        if (this.text.signs.at(at, 'but')) push(at);
        else if (at > start && this.divides(start, at, to)) push(at);
      }
    }
    if (to > start) found.push({ from: start, to, header: null });
    return found;
  }

  /** "and" between two statements, and not between two words of one. */
  private divides(from: number, at: number, to: number): boolean {
    const { signs, topics, things, tokens } = this.text;
    if (!signs.at(at, 'and') && !signs.at(at, 'or')) return false;
    if (tokens[at + 1]?.kind !== 'word') return false;
    const names = [
      'free',
      'included',
      'excluded',
      'available',
      'soldOut',
      'cancel',
      'not',
    ];
    const said = (begin: number, end: number): boolean => {
      for (let index = begin; index < end; index += 1) {
        if (tokens[index]?.kind === 'number') return true;
      }
      return names.some((name) => signs.has(begin, end, name));
    };
    // Up to the next comma is far enough.
    let end = at + 1;
    while (end < to && this.text.sign(end) !== ',') end += 1;
    const named =
      topics.within(at + 1, end).length > 0 || things.within(at + 1, end).length > 0;
    return said(from, at) && named && said(at + 1, end);
  }

  private table(index: number, table: Table, lines: Range[]): void {
    const { tokens, hard, signs } = this.text;
    const cellsOf = (line: number): Range[] => {
      const [from, to] = lines[line] ?? [0, 0];
      const cells: Range[] = [];
      let start = from;
      for (let at = from; at < to; at += 1) {
        const token = tokens[at];
        if (token?.kind === 'sign' && token.sign === table.sign && hard[at]) {
          cells.push([start, at]);
          start = at + 1;
        }
      }
      cells.push([start, to]);
      return cells;
    };
    const header = table.header ? cellsOf(table.first) : null;
    const names = header
      ? header.findIndex(([from, to]) => signs.has(from, to, 'nameLabel'))
      : -1;
    const rows: { from: number; to: number; clauses: Clause[]; who: Person | null }[] =
      [];
    for (let line = table.first + (header ? 1 : 0); line <= table.last; line += 1) {
      const [from, to] = lines[line] ?? [0, 0];
      if (!tokens.slice(from, to).some((token) => token.kind !== 'sign')) continue;
      const clauses = cellsOf(line).map(([start, end], column): Clause => ({
        from: start,
        to: end,
        header: header?.[column] ?? null,
      }));
      const cell = names < 0 ? undefined : clauses[names];
      const who = cell ? this.nameAt(cell.from, cell.to, true) : null;
      rows.push({ from, to, clauses, who });
    }
    const add = (who: Person): number => {
      this.people.push({ ...who, firm: true });
      return this.people.length - 1;
    };
    let person: number | null = null;
    for (const { from, to, clauses, who } of rows) {
      if (table.pairs) {
        const [name, value, more] = clauses.filter((cell) => cell.to > cell.from);
        if (name && value && !more && signs.has(name.from, name.to, 'nameLabel')) {
          const named = this.nameAt(value.from, value.to, true);
          if (named) person = add(named);
        }
        this.sentences.push(newSentence({ from, to, clauses, who: person }));
        continue;
      }
      this.sentences.push(
        newSentence({ from, to, clauses, table: index, who: who ? add(who) : null }),
      );
    }
  }

  /** The groups of a JSON text. A name in a group is for the whole group. */
  private objects(inside: boolean[]): void {
    const { tokens } = this.text;
    // For every open group: its name, and the group around it.
    const groups: { who: number | null; parent: number | null }[] = [];
    const open: (number | null)[] = [];
    const keys: (Range | null)[] = [];
    const belongs: (number | null)[] = [];
    let start = 0;
    for (let at = 0; at <= tokens.length; at += 1) {
      const sign = this.text.sign(at);
      const ends =
        at === tokens.length ||
        tokens[at]?.kind === 'break' ||
        (sign !== null && '{}[]'.includes(sign) && !inside[at]);
      if (!ends) continue;
      const group = open[open.length - 1] ?? null;
      let key: Range | null = null;
      if (at > start) {
        const header = keys[keys.length - 1] ?? null;
        for (const [from, to, question] of this.split(start, at, inside)) {
          const clauses = this.clauses(from, to, inside);
          for (const clause of clauses) clause.header = header;
          const last = clauses[clauses.length - 1];
          if (this.text.sign(at - 1) === ':') key = last ? [last.from, last.to] : null;
          this.push(newSentence({ from, to, question, clauses, follows: from > start }));
          while (belongs.length < this.sentences.length) belongs.push(group);
        }
        const owner = group === null ? undefined : groups[group];
        const who = owner ? this.personIn(start, at) : null;
        if (owner && who?.firm && owner.who === null) {
          this.people.push(who);
          owner.who = this.people.length - 1;
        }
      }
      if (sign === '{') {
        groups.push({ who: null, parent: group });
        open.push(groups.length - 1);
        keys.push(key);
      } else if (sign === '[') {
        open.push(group);
        keys.push(key);
      } else if (sign === '}' || sign === ']') {
        open.pop();
        keys.pop();
      }
      start = at + 1;
    }
    this.sentences.forEach((sentence, index) => {
      let group = belongs[index] ?? null;
      while (group !== null) {
        const found = groups[group];
        if (!found) break;
        if (found.who !== null) {
          sentence.who = found.who;
          break;
        }
        group = found.parent;
      }
    });
  }

  // --- names

  /** Whether a word is one that the lists know, and so no name. */
  private known(at: number): boolean {
    const word = this.text.word(at);
    if (word === null) return true;
    const small = ['short', 'and', 'or', 'to', 'per', 'at', 'aux'];
    return (
      this.text.signs.within(at, at + 1).some((hit) => !small.includes(hit.name)) ||
      this.text.topics.anyAt(at) !== undefined ||
      this.text.things.anyAt(at) !== undefined ||
      this.text.units.anyAt(at) !== undefined ||
      this.text.money.anyAt(at) !== undefined ||
      lists.months.has(word) ||
      lists.weekdays.has(word) ||
      lists.ignored.has(word)
    );
  }

  /** The name that begins here. `any` takes small letters too, as in a list. */
  nameAt(from: number, to: number, any: boolean): Person | null {
    const words: string[] = [];
    let first: number | null = null;
    let last = from;
    let at = from;
    const joining = [
      'van',
      'de',
      'der',
      'den',
      'von',
      'el',
      'al',
      'bin',
      'da',
      'di',
      'ter',
    ];
    while (at < to && words.length < 4) {
      const token = this.text.token(at);
      if (!token) break;
      if (
        token.kind === 'sign' &&
        token.sign === '.' &&
        words.length > 0 &&
        at + 1 < to
      ) {
        at += 1;
        continue;
      }
      if (token.kind !== 'word') break;
      if (words.length === 0 && this.text.signs.at(at, 'greeting')) {
        at += 1;
        continue;
      }
      const joins =
        joining.includes(token.text) &&
        (this.text.token(at + 1)?.big ?? false) &&
        words.length > 0;
      if (!joins && !((token.big || any) && !this.known(at))) break;
      words.push(token.text);
      first ??= token.start;
      last = token.end;
      at += 1;
    }
    if (first === null || !words.some((word) => lengthOf(word) > 1)) return null;
    return { words, shown: this.text.chars.slice(first, last).join(''), firm: false };
  }

  /** The person that a sentence names with a label or a greeting. */
  private personIn(from: number, to: number): Person | null {
    const { signs } = this.text;
    const isColon = (at: number): boolean =>
      [':', '='].includes(this.text.sign(at) ?? '');
    for (const hit of signs.within(from, to)) {
      const colon = isColon(hit.to + 1);
      const after = colon ? hit.to + 2 : hit.to + 1;
      let found: Person | null = null;
      if (hit.name === 'nameLabel') {
        const first =
          hit.from === from || (hit.from > 0 && this.text.sign(hit.from - 1) !== null);
        if (first) found = this.nameAt(after, to, colon);
      } else if (hit.name === 'nameLead') {
        found = this.nameAt(after, to, false);
      }
      if (found) return { ...found, firm: true };
    }
    // "Dear Noor", "Welcome, Noor"
    const greeting = signs.at(from, 'greeting');
    if (!greeting) return null;
    let at = greeting.to + 1;
    while (at < to) {
      const more = signs.at(at, 'greeting');
      if (more) at = more.to + 1;
      else if (this.text.sign(at) === ',') at += 1;
      else break;
    }
    return this.nameAt(at, to, false);
  }

  // --- facts

  private findFacts(values: Worth[]): void {
    let next = 0;
    let lastWithValue: number | null = null;
    this.sentences.forEach((sentence, index) => {
      let facts: Fact[] = [];
      sentence.clauses.forEach((clause, number) => {
        const own: Fact[] = [];
        for (; next < values.length; next += 1) {
          const worth = values[next];
          if (!worth || worth.from >= clause.to) break;
          const fact =
            worth.from >= clause.from ? this.factOf(worth, index, number, clause) : null;
          if (fact) own.push(fact);
        }
        this.said(index, number, clause, own);
        this.assign(index, number, clause, own);
        facts.push(...own);
      });
      while ((values[next]?.from ?? Infinity) < sentence.to) next += 1;
      this.inherit(sentence, facts, lastWithValue);
      this.weigh(sentence, facts);
      if (sentence.opens) {
        facts = facts.filter((fact) => fact.value.text !== '' || fact.about.length > 0);
      }
      if (facts.length > 0) lastWithValue = index;
      sentence.agrees = this.agrees(sentence);
      for (const fact of facts) this.facts.push(fact);
    });
    this.lookAhead();
  }

  private agrees(sentence: Sentence): boolean {
    const has = (name: string): boolean =>
      this.text.signs.has(sentence.from, sentence.to, name);
    return (
      (has('agree') || has('confirm') || has('guarantee')) && !has('not') && !has('none')
    );
  }

  private headerHas(clause: Clause, marks: Marks, name: string): boolean {
    return clause.header !== null && marks.has(clause.header[0], clause.header[1], name);
  }

  /** Turns a value into a fact, with the help of the clause around it. */
  private factOf(
    given: Worth,
    sentence: number,
    number: number,
    clause: Clause,
  ): Fact | null {
    const { text } = this;
    const { signs, topics, units } = text;
    const worth: Worth = { ...given, value: { ...given.value } };
    const hasTopic = (name: string): boolean =>
      topics.has(clause.from, clause.to, name) || this.headerHas(clause, topics, name);
    const priced =
      signs.has(clause.from, clause.to, 'price') ||
      this.headerHas(clause, signs, 'price') ||
      PRICED.some(hasTopic);
    if (worth.base === 'bare') {
      if (hasTopic('discount')) {
        worth.base = 'percent';
        worth.value.unit = '?';
      } else if (this.ledByPrice(worth, clause)) {
        worth.base = 'price';
        worth.value.unit = '?';
      } else {
        const unit = this.unitAround(worth, clause);
        if (unit === null || (!units.anyAt(clause.from) && !clause.header)) return null;
        const periods = ['nights', 'days', 'weeks', 'months', 'hours', 'minutes'];
        worth.base = periods.includes(unit) ? 'period' : 'quantity';
        worth.value.unit = unit;
      }
    }
    if (worth.loose) {
      const names = ['promise', 'guarantee', 'confirm', 'agree', 'available'];
      const speaks =
        topics.within(clause.from, clause.to).length > 0 ||
        names.some((name) => signs.has(clause.from, clause.to, name));
      if (!speaks) return null;
    }
    if (worth.base === 'price' && worth.per.length === 0) {
      const ranges = [
        clause.header ?? [clause.from, worth.from],
        [clause.from, worth.from],
      ];
      for (const [from, to] of ranges as Range[]) {
        for (const hit of signs.within(from, to)) {
          const unit = hit.name === 'per' ? units.anyAt(hit.to + 1) : undefined;
          // "a night" says so only right after the price.
          if (unit && text.word(hit.from) !== 'a') worth.per = [unit.name];
        }
      }
    }
    const off = signs.at(worth.to + 1, 'off') !== undefined || worth.minus;
    const reduced = off && (worth.base === 'percent' || worth.base === 'price');
    if (worth.base === 'price' && !reduced && !TURNED.some(hasTopic))
      worth.value.below = worth.below;
    return {
      ...this.fact(worth.base, worth, sentence, number),
      value: worth.value,
      about: reduced ? ['discount'] : [],
      bound: worth.bound,
      approx: worth.approx,
      stance: worth.strict ? 'strict' : 'yes',
      per: worth.per,
      marked: priced || worth.minus,
    };
  }

  /** "Price: 120", "The total is 240" */
  private ledByPrice(worth: Worth, clause: Clause): boolean {
    const { text } = this;
    const inHeader =
      this.headerHas(clause, text.signs, 'price') ||
      PRICED.some((name) => this.headerHas(clause, text.topics, name));
    if (inHeader) return true;
    let at = worth.from;
    while (at > clause.from) {
      const step =
        [':', '='].includes(text.sign(at - 1) ?? '') ||
        LEADS.has(text.word(at - 1) ?? '');
      if (!step) break;
      at -= 1;
    }
    return (
      text.signs.before(at, 'price') !== undefined ||
      PRICED.some((name) => text.topics.before(at, name) !== undefined)
    );
  }

  /** "Persons: 2", or a column "Nights". */
  private unitAround(worth: Worth, clause: Clause): string | null {
    const { units } = this.text;
    if (clause.header) {
      const hit = units.within(clause.header[0], clause.header[1])[0];
      if (hit) return hit.name;
    }
    const colon = worth.from - 1;
    if (colon <= clause.from || ![':', '='].includes(this.text.sign(colon) ?? ''))
      return null;
    const hits = units.within(clause.from, colon);
    const hit = hits[hits.length - 1];
    return hit && hit.to + 1 === colon ? hit.name : null;
  }

  private fact(
    base: Base,
    hit: { from: number; to: number },
    sentence: number,
    clause: number,
  ): Fact {
    return {
      base,
      value: { ...noValue },
      from: hit.from,
      to: hit.to,
      sentence,
      clause,
      about: [],
      words: [],
      bound: '',
      approx: false,
      stance: 'yes',
      promised: false,
      per: [],
      tax: null,
      limits: [],
      marked: false,
      condition: false,
      limitedAfter: false,
    };
  }

  /** Statements without a value: free, included, available, cancelled. */
  private said(sentence: number, index: number, clause: Clause, facts: Fact[]): void {
    const { signs, topics } = this.text;
    const heading = this.sentences[this.sentences[sentence]?.heading ?? -1];
    const ranges: (Range | null)[] = [
      [clause.from, clause.to],
      clause.header,
      heading ? [heading.from, heading.to] : null,
    ];
    const empty = clause.to <= clause.from;
    const found: Fact[] = [];
    const taxed =
      facts.some((fact) => fact.base === 'price') &&
      topics.has(clause.from, clause.to, 'tax');
    ranges.forEach((range, place) => {
      if (!range) return;
      const own = place === 0;
      for (const hit of signs.within(range[0], range[1])) {
        const told = this.statement(hit, own, taxed, clause);
        // Words above count for what stands below them.
        if (!told || (!own && empty)) continue;
        const [base, stance] = told;
        const where = own ? hit : { from: clause.from, to: clause.to - 1 };
        if (!found.some((other) => other.base === base)) {
          found.push({ ...this.fact(base, where, sentence, index), stance });
        }
      }
    });
    if (empty && clause.header) {
      // An empty cell: the list does not know it.
      const at = Math.min(clause.from, Math.max(0, this.text.tokens.length - 1));
      found.push(this.fact('unknown', { from: at, to: at }, sentence, index));
    }
    for (const hit of topics.within(clause.from, clause.to)) {
      if (hit.name !== 'refund' && hit.name !== 'discount') continue;
      const base = hit.name;
      const told =
        found.some((fact) => fact.base === base) ||
        (base === 'discount' &&
          facts.some((fact) => fact.base === 'percent' || fact.base === 'price'));
      if (told) continue;
      const fact = this.fact(base, hit, sentence, index);
      const sure = ['refunded', 'promise', 'guarantee', 'confirm', 'have'].some((name) =>
        signs.has(clause.from, clause.to, name),
      );
      if (base === 'refund' && !sure) fact.stance = 'vague';
      found.push(fact);
    }
    const cancelled = this.cancelled(sentence, index, clause);
    if (cancelled) found.push(cancelled);
    facts.push(...found);
    facts.sort((a, b) => a.from - b.from);
  }

  private statement(
    hit: Hit,
    own: boolean,
    taxed: boolean,
    clause: Clause,
  ): [Base, string] | null {
    switch (hit.name) {
      case 'free':
        return ['free', 'yes'];
      case 'included':
        return taxed ? null : ['included', 'yes'];
      case 'excluded':
        return taxed ? null : ['included', 'no'];
      case 'available':
        return ['available', 'yes'];
      case 'soldOut':
        return ['available', 'no'];
      case 'final':
        return ['refund', 'no'];
      case 'guarantee':
        return own ? ['guarantee', 'yes'] : null;
      case 'confirm':
        return own ? ['confirmed', 'yes'] : null;
      case 'unknown':
        return own ? ['unknown', 'yes'] : null;
      case 'have':
        return own && this.hasRoom(hit, clause) ? ['available', 'yes'] : null;
      default:
        return null;
    }
  }

  /** "We have a room": only for what somebody can take or book. */
  private hasRoom(have: Hit, clause: Clause): boolean {
    const next = have.to + 1;
    const names = ['room', 'table', 'ticket', 'parking', 'cot', 'bike', 'upgrade'];
    return this.text.things
      .within(next, Math.min(clause.to, next + 6))
      .some((hit) => names.includes(hit.name));
  }

  /** Somebody takes a booking back. A condition of the house does not. */
  private cancelled(index: number, number: number, clause: Clause): Fact | null {
    const { signs } = this.text;
    const sentence = this.sentences[index];
    if (!sentence) return null;
    const within = (name: string): boolean => signs.has(clause.from, clause.to, name);
    const around = (name: string): boolean => signs.has(sentence.from, sentence.to, name);
    const hits = signs.within(clause.from, clause.to);
    let hit = hits.find((other) => other.name === 'cancel');
    if (!hit) {
      hit = hits.find((other) => other.name === 'cancelNoun');
      const short = clause.to - clause.from <= 3 && !around('until');
      if (!hit || (!within('booking') && !short)) return null;
    }
    const no = within('not') || within('none');
    const policy = within('policy') || within('free') || within('until');
    const other = within('elsewhere') && !within('booking');
    const asks = sentence.question && !around('wantsCancel');
    const open = ['condition', 'open', 'hedge', 'instruct'].some(around);
    if (no || policy || other || asks || open) return null;
    return this.fact('cancel', hit, index, number);
  }

  /** Gives every word about a subject to the nearest fact of its clause. */
  private assign(sentence: number, index: number, clause: Clause, facts: Fact[]): void {
    const { signs, topics, things } = this.text;
    const hits = [
      ...topics.within(clause.from, clause.to),
      ...things.within(clause.from, clause.to),
    ].sort((a, b) => a.from - b.from);
    const none = signs
      .within(clause.from, clause.to)
      .filter((hit) => hit.name === 'none')
      .map((hit) => hit.to);
    const denied: Hit[] = [];
    const taxed = facts.some((fact) => fact.base === 'price');
    for (const hit of hits) {
      // "without breakfast", "no early check-in"
      const refused = none.some((at) => hit.from > at && hit.from - at <= 3);
      let nearest: Fact | null = null;
      let least = Infinity;
      for (const fact of facts) {
        if (!takes(fact)) continue;
        const inside = hit.from >= fact.from && hit.to <= fact.to;
        let far = 0;
        if (!inside && hit.from > fact.to) far = 2 * (hit.from - fact.to) + 1;
        else if (!inside) far = 2 * Math.max(0, fact.from - hit.to);
        if (far < least) [nearest, least] = [fact, far];
      }
      if (refused) {
        const bare = nearest?.value.text === '';
        const owned =
          nearest !== null &&
          ((nearest.from > hit.to && (nearest.from - hit.to <= 3 || bare)) ||
            (nearest.from <= hit.from && bare));
        if (!owned) {
          denied.push(hit);
          continue;
        }
      }
      if (hit.name === 'tax' && taxed) {
        const has = (name: string): boolean => signs.has(clause.from, clause.to, name);
        const without = has('excluded') || none.some((at) => at < hit.from);
        if (without || has('included') || this.withTax(hit)) {
          for (const fact of facts) if (fact.base === 'price') fact.tax = !without;
          continue;
        }
      }
      nearest?.about.push(hit.name);
    }
    // A fact without a subject shares the one of its neighbour. In "EUR 90,
    // breakfast included" the price is not the one of the breakfast.
    const known = facts
      .filter((fact) => takes(fact) && fact.about.length > 0)
      .map((fact) => ({
        from: fact.from,
        about: [...fact.about],
        given: fact.base === 'free' || fact.base === 'included',
      }));
    for (const fact of facts) {
      if (!takes(fact) || fact.about.length > 0) continue;
      let near: { from: number; about: string[] } | null = null;
      let least = Infinity;
      for (const other of known) {
        if (fact.base === 'price' && other.given) continue;
        const far = Math.abs(other.from - fact.from) + (other.from < fact.from ? 0 : 1e9);
        if (far < least) [near, least] = [other, far];
      }
      if (near) fact.about = [...near.about];
    }
    for (const hit of denied) {
      facts.push({ ...this.fact('denied', hit, sentence, index), about: [hit.name] });
    }
  }

  private withTax(tax: Hit): boolean {
    const before = this.text.word(tax.from - 1) ?? '';
    return ['with', 'ttc', 'incl', 'inkl', 'met', 'mit', 'avec', 'con'].includes(before);
  }

  private named(from: number, to: number): string[] {
    const { topics, things } = this.text;
    return [...topics.within(from, to), ...things.within(from, to)].map(
      (hit) => hit.name,
    );
  }

  /** What a fact is about when its own clause does not say it. */
  private inherit(sentence: Sentence, facts: Fact[], before: number | null): void {
    const { clauses } = sentence;
    const full = clauses.map(() => false);
    // "Cancelled, Noor, 11 May" is no date of a cancellation policy.
    const status = clauses.map(() => false);
    for (const fact of facts) {
      if (takes(fact)) full[fact.clause] = true;
      if (fact.base === 'cancel') status[fact.clause] = true;
    }
    let label: string[] = [];
    const first = clauses[0];
    for (
      let at = first?.from ?? 0;
      first && at < Math.min(first.to, first.from + 6);
      at += 1
    ) {
      if (this.text.sign(at) !== ':') continue;
      label = this.named(first.from, at);
      break;
    }
    const index = facts[0]?.sentence ?? 0;
    for (const fact of facts) {
      const clause = clauses[fact.clause];
      if (!takes(fact) || !clause) continue;
      if (fact.about.length === 0 && clause.header) {
        fact.about = this.named(clause.header[0], clause.header[1]);
      }
      if (fact.about.length === 0 && sentence.table !== null && !clause.header) {
        // | Check-in | 15:00 |
        const left = clauses[fact.clause - 1];
        if (left && !full[fact.clause - 1]) fact.about = this.named(left.from, left.to);
      }
      if (fact.about.length === 0 && sentence.table === null) {
        for (let far = 1; far <= 6 && fact.about.length === 0; far += 1) {
          for (const near of [fact.clause - far, fact.clause + far]) {
            const other = clauses[near];
            if (!other || full[near] || status[near]) continue;
            const names = this.named(other.from, other.to);
            if (names.length === 0) continue;
            fact.about = names;
            break;
          }
        }
        if (fact.about.length === 0 && fact.clause > 0) fact.about = [...label];
      }
      if (fact.about.length === 0) {
        let above = sentence.heading;
        const fits =
          index > 0 &&
          sentence.follows &&
          before !== index - 1 &&
          sentence.table === null;
        if (above === null && fits) above = index - 1;
        const other = above === null ? undefined : this.sentences[above];
        if (other) {
          // "Thank you for your message." is about nothing below.
          const names = this.named(other.from, other.to).filter(
            (name) => name !== 'message' && name !== 'sent',
          );
          if (other.table === null && (names.length === 1 || sentence.heading !== null)) {
            fact.about = names;
          }
        }
      }
      tidy(fact);
    }
  }

  /** Whether the text says a fact, denies it or leaves it open. */
  private weigh(sentence: Sentence, facts: Fact[]): void {
    if (facts.length === 0) return;
    const { signs } = this.text;
    const { clauses } = sentence;
    const list = sentence.table !== null || this.text.json;
    const around = (name: string): boolean => signs.has(sentence.from, sentence.to, name);
    const heading = this.sentences[sentence.heading ?? -1];
    const above = (name: string): boolean =>
      heading !== undefined && signs.has(heading.from, heading.to, name);
    const asks = sentence.question || around('ask') || above('ask');
    const approved = around('approved') && !sentence.question;
    // What a part without a fact of its own says counts for the others.
    const wide = (name: string): boolean =>
      clauses.some(
        (clause, at) =>
          signs.has(clause.from, clause.to, name) &&
          !facts.some(
            (fact) =>
              fact.clause === at && fact.base !== 'unknown' && fact.base !== 'confirmed',
          ) &&
          this.named(clause.from, clause.to).length === 0 &&
          !(list && this.labelled(clause)),
      );
    const unknown = wide('unknown') || above('unknown');
    // "for children only"
    const only = signs.at(Math.max(0, sentence.to - 1), 'onlyLast') !== undefined;
    const condition = list
      ? wide('condition') || only
      : around('condition') || above('condition') || only;
    const promised = around('confirm') || above('confirm') || around('guarantee');
    const words = clauses.map((clause) => this.content(clause));
    const limits = facts.map((fact) => [fact.clause, limitOf(fact)] as const);
    const costs = facts
      .filter((fact) => fact.base === 'price' && fact.marked && fact.stance !== 'no')
      .map((fact) => [fact.clause, `costs ${fact.value.text}`] as const);
    const dates = facts
      .filter((fact) => fact.base === 'date')
      .map((fact) => fact.value.text);
    for (const fact of facts) {
      const clause = clauses[fact.clause];
      if (!clause) continue;
      const within = (name: string): boolean => signs.has(clause.from, clause.to, name);
      const strict = fact.stance === 'strict';
      if (strict) fact.stance = 'yes';
      fact.condition = signs
        .within(clause.from, clause.to)
        .some((hit) => hit.name === 'condition' && hit.from < fact.from);
      const no = this.refused(fact, clause);
      if (no && strict && fact.bound !== '') {
        // "not before 15:00" means from 15:00.
        fact.bound = fact.bound === 'until' ? 'from' : 'until';
      } else if (no) {
        if (fact.base === 'confirmed' || fact.base === 'guarantee')
          fact.stance = 'unknown';
        else fact.stance = fact.base === 'unknown' ? 'yes' : 'no';
      }
      if (around('instruct')) fact.stance = 'instruct';
      else if (around('open') && !sentence.question) fact.stance = 'open';
      else if (asks) fact.stance = approved ? 'mixed' : 'asked';
      else if ((within('unknown') || unknown) && fact.base !== 'unknown') {
        fact.stance = 'unknown';
      } else if (condition || within('condition')) fact.stance = 'condition';
      else if (around('hedge') || above('hedge')) fact.stance = 'hedge';
      fact.promised = promised;
      if (fact.base === 'price') {
        fact.words = this.priced(sentence, facts, fact.clause);
      } else if (fact.base !== 'date' && fact.base !== 'time') {
        fact.words = [...(words[fact.clause] ?? [])];
      }
      if (fact.base === 'available') {
        fact.limits = [...dates];
      } else if (limitOf(fact) === null) {
        fact.limits = limits.flatMap(([number, limit]) =>
          number === fact.clause && limit !== null ? [limit] : [],
        );
      }
      if (fact.base === 'time') {
        // "Early check-in at 10:00 costs 20 EUR"
        for (const [number, cost] of costs) {
          if (number === fact.clause) fact.limits.push(cost);
        }
      }
      fact.limits = sorted(fact.limits);
    }
  }

  /** "phone: unknown" says nothing about the other cells. */
  private labelled(clause: Clause): boolean {
    const { signs } = this.text;
    const plain = (from: number, to: number): boolean =>
      !signs.has(from, to, 'status') && !signs.has(from, to, 'booking');
    if (clause.header && plain(clause.header[0], clause.header[1])) return true;
    for (let at = clause.from; at < clause.to; at += 1) {
      if (this.text.sign(at) === ':') return plain(clause.from, at);
    }
    return false;
  }

  private refused(fact: Fact, clause: Clause): boolean {
    const { signs, topics } = this.text;
    if (signs.has(clause.from, clause.to, 'not')) return true;
    const value = fact.value.text !== '';
    if (fact.value.text === '0' && fact.base === 'percent') return true;
    if (fact.base === 'available') {
      if (fact.value.text === '0') return true;
      for (let at = clause.from; at < clause.to; at += 1) {
        const token = this.text.token(at);
        if (token?.kind === 'number' && token.text === '0') return true;
      }
    }
    return signs.within(clause.from, clause.to).some((hit) => {
      if (hit.name !== 'none') return false;
      if (fact.base === 'available') return true;
      if (fact.from < hit.from) {
        // "discount: none"
        return !value && (fact.base === 'discount' || fact.base === 'refund');
      }
      const between = topics.within(hit.to + 1, fact.from)[0];
      return (
        fact.from - hit.to <= 2 ||
        (between !== undefined &&
          between.from - hit.to <= 2 &&
          fact.about.includes(between.name))
      );
    });
  }

  /** Words that say what a promise is about when no list knows them. */
  private content(clause: Clause): string[] {
    return this.wordsOf(
      clause.from,
      clause.to,
      (word) => lengthOf(word) >= 4 && !lists.ignored.has(word),
    );
  }

  /** What a price is for: the words beside it, and those before it up to the
   * price of another thing, as in "Basic haircut — 30 EUR". */
  private priced(sentence: Sentence, facts: Fact[], at: number): string[] {
    const { clauses } = sentence;
    const of = ({ from, to }: { from: number; to: number }): string[] =>
      this.wordsOf(from, to, tellsApart);
    const own = clauses[at];
    if (own === undefined) return [];
    const hasPrice = (index: number): boolean =>
      facts.some((fact) => fact.clause === index && fact.base === 'price');
    const found = of(own);
    if (own.header !== null)
      found.push(...of({ from: own.header[0], to: own.header[1] }));
    for (let index = at - 1; index >= 0; index -= 1) {
      const clause = clauses[index];
      if (clause !== undefined && !hasPrice(index)) found.push(...of(clause));
      else if (sentence.table === null) break;
    }
    const next = clauses[at + 1];
    if (found.length === 0 && next !== undefined && !hasPrice(at + 1))
      found.push(...of(next));
    const heading = this.sentences[sentence.heading ?? -1];
    if (heading !== undefined) found.push(...of(heading));
    return [...new Set(found)];
  }

  private wordsOf(from: number, to: number, counts: (word: string) => boolean): string[] {
    const { text } = this;
    const found: string[] = [];
    let covered = from;
    for (let at = from; at < to; at += 1) {
      for (const marks of [
        text.topics,
        text.things,
        text.signs,
        text.units,
        text.money,
      ]) {
        for (const hit of marks.within(at, at + 1))
          covered = Math.max(covered, hit.to + 1);
      }
      const word = at < covered ? null : text.word(at);
      if (word === null) continue;
      const small =
        !counts(word) ||
        lists.months.has(word) ||
        lists.weekdays.has(word) ||
        lists.numbers.has(word);
      if (!small && found.length < 12) found.push(stem(word));
    }
    return found;
  }

  /** "Arrival at 10:00. This is not confirmed yet." */
  private lookAhead(): void {
    const { signs } = this.text;
    const limits = new Map<number, string[]>();
    const withFacts = new Set<number>();
    for (const fact of this.facts) {
      if (!['unknown', 'guarantee', 'confirmed'].includes(fact.base)) {
        withFacts.add(fact.sentence);
      }
    }
    this.sentences.forEach((sentence, index) => {
      const { from, to } = sentence;
      if (index === 0 || !sentence.follows || sentence.table !== null) return;
      if (withFacts.has(index) || this.named(from, to).length > 0) return;
      const has = (name: string): boolean => signs.has(from, to, name);
      const unsure =
        has('unknown') || (has('not') && (has('confirm') || has('guarantee')));
      if (unsure) limits.set(index - 1, ['unknown']);
      else if (signs.has(from, from + 2, 'condition'))
        limits.set(index - 1, ['condition']);
    });
    for (const fact of this.facts) {
      const stance = limits.get(fact.sentence)?.[0];
      if (stance === undefined || fact.stance !== 'yes' || fact.base === 'cancel')
        continue;
      fact.stance = stance;
      fact.limitedAfter = true;
    }
  }

  /** The characters of a sentence around a fact, at most about 300. */
  passage(fact: Fact): [number, number] {
    const { tokens, chars } = this.text;
    const sentence = this.sentences[fact.sentence];
    if (!sentence) return [0, 0];
    const startOf = (at: number): number => tokens[at]?.start ?? 0;
    const endOf = (at: number): number => tokens[at]?.end ?? 0;
    // An empty cell has no words of its own.
    const last = Math.min(Math.max(0, tokens.length - 1), Math.max(0, sentence.to - 1));
    let from = Math.min(fact.from, last);
    let to = Math.min(fact.to, last);
    const next = fact.limitedAfter ? this.sentences[fact.sentence + 1] : undefined;
    const until = next ? Math.max(0, next.to - 1) : last;
    const origin = startOf(from);
    // "Included:" above a list belongs to what it says.
    const above = this.sentences[sentence.heading ?? -1]?.from;
    const near = above !== undefined && origin - startOf(above) <= 150;
    const begin = Math.min(near ? above : sentence.from, from);
    while (from > begin && origin - startOf(from - 1) <= 150) from -= 1;
    const first = startOf(from);
    while (to < until && endOf(to + 1) - first <= 300) to += 1;
    // The point at the end belongs to it.
    const closing = tokens[to + 1];
    if (to === until && closing?.kind === 'sign' && '.!?'.includes(closing.sign)) to += 1;
    let start = startOf(from);
    let end = endOf(to);
    if (this.text.json && chars[start - 1] === '"') start -= 1;
    if (this.text.json && chars[end] === '"') end += 1;
    return [start, end];
  }
}

/** Facts that a word about a subject can belong to. */
export function takes(fact: Fact): boolean {
  return !['cancel', 'confirmed', 'guarantee', 'denied'].includes(fact.base);
}

/** How a fact limits another one: "until 5 May", "from 3 nights". */
function limitOf(fact: Fact): string | null {
  const { base, bound, value } = fact;
  if (bound === '' && base !== 'period') return null;
  const lead = bound === '' ? 'for' : bound;
  if (base === 'date' || base === 'time') return `${lead} ${value.text}`;
  if (base === 'period' || base === 'quantity')
    return `${lead} ${value.text} ${value.unit}`;
  return null;
}

/** Leaves out what says nothing more about a fact. */
function tidy(fact: Fact): void {
  const about = sorted(fact.about);
  const has = (...names: string[]): boolean => about.some((name) => names.includes(name));
  const only = (name: string): boolean => about.length === 1 && about[0] === name;
  const { base } = fact;
  const drop: string[] = [];
  if (about.length > 1) drop.push('seeing');
  if (has('arrival', 'departure', 'delivery', 'meeting')) drop.push('opening', 'closing');
  if (has('arrival', 'departure')) drop.push('reception');
  if (has('shipping')) drop.push('delivery', 'fee');
  if (!['available', 'free', 'included', 'unknown'].includes(base)) drop.push('room');
  if (base === 'price') {
    drop.push('payment');
    if (has('deposit', 'refund', 'discount', 'shipping', 'tax'))
      drop.push('total', 'fee');
  } else if (base === 'refund' || base === 'discount') {
    drop.push(base);
  } else if (base === 'quantity' || base === 'bare') {
    drop.push('arrival', 'departure', 'payment', 'total', 'table', 'ticket');
  } else if (base === 'period' && fact.value.unit === 'nights') {
    drop.push('arrival', 'departure', 'payment', 'total');
  } else if (base === 'free' || base === 'included' || base === 'available') {
    drop.push('payment', 'total', 'opening', 'closing');
  } else if (base === 'date' && (has('arrival', 'departure') || only('breakfast'))) {
    drop.push('breakfast');
  }
  fact.about = about.filter((name) => !drop.includes(name));
  // The end of a stay is the departure.
  const whole = fact.about.length === 0 || (fact.about.length === 1 && has('arrival'));
  const arrives = fact.about.length === 0 || fact.about[0] === 'arrival';
  if (base === 'date' && fact.bound === 'until' && whole && arrives) {
    fact.about = ['departure'];
  }
}

function linesOf(text: Text): Range[] {
  const lines: Range[] = [];
  let start = 0;
  text.tokens.forEach((token, at) => {
    if (token.kind !== 'break') return;
    if (at > start) lines.push([start, at]);
    start = at + 1;
  });
  if (text.tokens.length > start) lines.push([start, text.tokens.length]);
  return lines;
}

function tablesOf(text: Text, lines: Range[]): Table[] {
  const found: Table[] = [];
  let line = 0;
  while (line < lines.length) {
    let table: Table | null = null;
    for (const sign of ['|', '\t', ';', ','])
      table ??= tableFrom(text, lines, line, sign);
    if (!table) {
      line += 1;
      continue;
    }
    for (const [from, to] of lines.slice(table.first, table.last + 1)) {
      for (let at = from; at < to; at += 1) {
        const token = text.tokens[at];
        text.hard[at] = token?.kind === 'sign' && token.sign === table.sign;
      }
    }
    line = table.last + 1;
    found.push(table);
  }
  return found;
}

function tableFrom(
  text: Text,
  lines: Range[],
  first: number,
  sign: string,
): Table | null {
  const { tokens, signs, topics, things } = text;
  const range = (line: number): Range => lines[line] ?? [0, 0];
  const some = (
    line: number,
    test: (token: Text['tokens'][number]) => boolean,
  ): boolean => {
    const [from, to] = range(line);
    for (let at = from; at < to; at += 1) {
      const token = tokens[at];
      if (token && test(token)) return true;
    }
    return false;
  };
  const count = (line: number): number => {
    const [from, to] = range(line);
    let signsFound = 0;
    for (let at = from; at < to; at += 1) {
      if (tokens[at]?.kind === 'sign' && tokens[at]?.sign === sign) signsFound += 1;
    }
    return signsFound;
  };
  const least = sign === '|' || sign === '\t' ? 1 : 2;
  const cells = count(first);
  if (cells < least || cells >= MOST_CLAUSES) return null;
  const fits = (line: number): boolean => {
    const [from, to] = range(line);
    if (line !== first && tokens[from - 1]?.sign === '¶') return false;
    if (count(line) !== cells) return false;
    if (least === 1) return true;
    const last = tokens[to - 1];
    const ended = last?.kind === 'sign' && '.!?'.includes(last.sign);
    return !ended && to - from <= (cells + 1) * 12;
  };
  if (!fits(first)) return null;
  let last = first;
  while (last + 1 < lines.length && fits(last + 1)) last += 1;
  if (last === first) return null;
  const rows = Array.from({ length: last - first + 1 }, (_, index) => first + index);
  const numbers = (line: number): boolean =>
    some(line, (token) => token.kind === 'number');
  const [from, to] = range(first);
  const states = ['confirm', 'cancel', 'unknown'].some((name) =>
    signs.has(from, to, name),
  );
  const header = !numbers(first) && rows.slice(1).some(numbers) && !states;
  const filled = (line: number): number => {
    const [begin, end] = range(line);
    const found = [false];
    for (const token of tokens.slice(begin, end)) {
      if (token.kind === 'sign' && token.sign === sign) found.push(false);
      else if (token.kind !== 'sign') found[found.length - 1] = true;
    }
    return found.filter(Boolean).length;
  };
  const named = (line: number): boolean => {
    const [begin] = range(line);
    return (
      topics.within(begin, begin + 4).length > 0 ||
      things.within(begin, begin + 4).length > 0 ||
      signs.has(begin, begin + 4, 'nameLabel')
    );
  };
  const pairs = rows.every((line) => filled(line) <= 2) && rows.some(named);
  return { first, last, sign, header: header && !pairs, pairs };
}
