/**
 * Reads a text into tokens and finds the values in it: dates, times, prices,
 * percentages, periods and quantities, written the way people write them in
 * English, French, Dutch, German and Spanish. The twin of `claims/words.rs` and
 * `claims/read.rs` in the core.
 */
import list from './claims-words.json';

type Groups = Record<string, Record<string, string>>;

interface Phrase {
  words: string[];
  /** The last word stands for every word that begins so. */
  open: boolean;
  /** Counts only in a text of this language. */
  only: string | null;
  name: string;
}

/** Where a phrase stands: its first and its last word, and its name. */
export interface Hit {
  from: number;
  to: number;
  name: string;
}

const firstLetters = (word: string): string => Array.from(word).slice(0, 3).join('');

class Phrases {
  private exact = new Map<string, Phrase[]>();
  private begins = new Map<string, Phrase[]>();

  constructor(groups: Groups) {
    // The order of the core, which sorts the names.
    for (const name of Object.keys(groups).sort()) {
      const languages = groups[name] ?? {};
      for (const language of Object.keys(languages).sort()) {
        for (const text of (languages[language] ?? '').split(', ')) {
          if (text === '') continue;
          const plain = text.replace(/!+$/, '');
          const words = plain.replace(/\*+$/, '').split(' ');
          const phrase: Phrase = {
            words,
            open: plain.endsWith('*'),
            only: text.endsWith('!') ? language : null,
            name,
          };
          const first = words[0] ?? '';
          const map = phrase.open && words.length === 1 ? this.begins : this.exact;
          const key = map === this.begins ? firstLetters(first) : first;
          const known = map.get(key);
          if (known) known.push(phrase);
          else map.set(key, [phrase]);
        }
      }
    }
  }

  /** The longest phrases that begin at `at`, added to `found`. */
  at(
    words: (string | null)[],
    at: number,
    language: string | null,
    found: Hit[],
  ): number {
    const first = words[at];
    if (first === undefined || first === null) return 0;
    const begin = found.length;
    let longest = 0;
    for (const phrases of [this.exact.get(first), this.begins.get(firstLetters(first))]) {
      for (const phrase of phrases ?? []) {
        const length = phrase.words.length;
        if (length < longest || at + length > words.length) continue;
        if (phrase.only !== null && language !== null && phrase.only !== language) {
          continue;
        }
        const fits = phrase.words.every((word, index) => {
          const given = words[at + index];
          if (given === undefined || given === null) return false;
          return phrase.open && index + 1 === length
            ? given.startsWith(word)
            : given === word;
        });
        if (!fits) continue;
        if (length > longest) {
          found.length = begin;
          longest = length;
        }
        const twice = found.slice(begin).some((hit) => hit.name === phrase.name);
        if (!twice) found.push({ from: at, to: at + length - 1, name: phrase.name });
      }
    }
    return longest;
  }
}

const numbered = (lists: string[], first: number): Map<string, number> => {
  const numbers = new Map<string, number>();
  lists.forEach((words, index) => {
    for (const word of words.split(', ')) numbers.set(word, index + first);
  });
  return numbers;
};

const wordSet = (text: string): Set<string> => new Set(text.split(', '));

const DAYS = ['today', 'tomorrow', 'the day after tomorrow'];
const folds = new Map<string, string>();
for (const [plain, letters] of Object.entries(list.folds)) {
  for (const letter of letters) folds.set(letter, plain);
}

export const words = {
  topics: new Phrases(list.topics),
  backs: new Phrases(list.backs),
  things: new Phrases(list.things),
  signs: new Phrases(list.signs),
  units: new Phrases(list.units),
  currencies: new Phrases(list.currencies),
  days: new Phrases(
    Object.fromEntries(
      list.days.map((day, index) => [DAYS[index] ?? 'another day', { en: day }]),
    ),
  ),
  months: numbered(list.months, 1),
  weekdays: numbered(list.weekdays, 0),
  numbers: numbered(list.numbers, 1),
  ignored: wordSet(list.ignored),
  kinds: wordSet(list.kinds),
  small: wordSet(list.small),
  joins: wordSet(list.joins),
  steps: wordSet(list.steps),
};

const languages = Object.keys(list.languages)
  .sort()
  .map((name) => ({
    name,
    known: wordSet((list.languages as Record<string, string>)[name] ?? ''),
  }));

/** The language with the most small words of its own, if one has the most. */
function languageOf(given: Iterable<string>): string | null {
  const counts = languages.map(() => 0);
  for (const word of given) {
    languages.forEach((language, index) => {
      if (language.known.has(word)) counts[index] = (counts[index] ?? 0) + 1;
    });
  }
  const most = Math.max(...counts);
  const leading = languages.filter((_, index) => counts[index] === most);
  return most > 1 && leading.length === 1 ? (leading[0]?.name ?? null) : null;
}

const isMark = (sign: string): boolean => sign >= '\u0300' && sign <= '\u036f';

function plainLetter(letter: string): string {
  let plain = '';
  for (const small of letter.toLowerCase()) {
    plain += folds.get(small) ?? (isMark(small) ? '' : small);
  }
  return plain;
}

/** Signs that nobody sees: the direction of the text, a possible hyphen. */
const unseen = (sign: string): boolean =>
  sign === '\u00ad' ||
  (sign >= '\u200b' && sign <= '\u200f') ||
  (sign >= '\u202a' && sign <= '\u202e') ||
  (sign >= '\u2060' && sign <= '\u2069') ||
  sign === '\ufeff';

const isLetter = (sign: string): boolean => /^\p{Alphabetic}$/u.test(sign);
const isSmall = (sign: string): boolean => /^\p{Lowercase}$/u.test(sign);
const isBig = (sign: string): boolean => /^\p{Uppercase}$/u.test(sign);
const isSpace = (sign: string): boolean => /^\p{White_Space}$/u.test(sign);
const isWordSign = (sign: string): boolean =>
  /^[\p{Alphabetic}\p{Nd}\p{Nl}\p{No}]$/u.test(sign);

/** A text in plain letters, words with one space between. */
export function plainText(text: string): string {
  let plain = '';
  for (const letter of text) {
    if (unseen(letter)) continue;
    if (isWordSign(letter) || isMark(letter)) plain += plainLetter(letter);
    else if (plain !== '' && !plain.endsWith(' ')) plain += ' ';
  }
  return plain.trimEnd();
}

export type TokenKind = 'word' | 'number' | 'sign' | 'break' | 'address';

export interface Token {
  kind: TokenKind;
  /** Plain letters, or digits. */
  text: string;
  sign: string;
  /** Places are counted in characters. */
  start: number;
  end: number;
  /** Begins with a capital letter, or its script has none. */
  big: boolean;
  /** Nothing stands between this one and the one before. */
  glued: boolean;
  /** In an older message that this one quotes. */
  quoted: boolean;
}

/** So many tokens away, a word says nothing about an amount any more. */
const MOST_BACK = 24;

/** Phrases of one kind in a text, in their order. */
export class Marks {
  private hits: Hit[] = [];
  /** For every token, the first hit that begins there or later. */
  private starts: number[] = [];

  constructor(phrases: Phrases, given: (string | null)[], language: string | null) {
    let end = 0;
    given.forEach((_, at) => {
      const begin = this.hits.length;
      this.starts.push(begin);
      const length = phrases.at(given, at, language, this.hits);
      // "not confirmed" says nothing about "confirmed".
      if (at + length <= end) this.hits.length = begin;
      else end = at + length;
    });
    this.starts.push(this.hits.length);
  }

  /** Other hits in the place of these, in any order. */
  replace(hits: Hit[]): void {
    this.hits = hits.slice().sort((a, b) => a.from - b.from);
    let next = 0;
    this.starts = this.starts.map((_, at) => {
      while ((this.hits[next]?.from ?? Infinity) < at) next += 1;
      return next;
    });
  }

  all(): readonly Hit[] {
    return this.hits;
  }

  /** The hits that begin in these tokens. */
  within(from: number, to: number): Hit[] {
    const last = Math.max(0, this.starts.length - 1);
    const first = this.starts[Math.min(Math.max(from, 0), last)] ?? 0;
    const end = this.starts[Math.min(Math.max(to, 0), last)] ?? 0;
    return first < end ? this.hits.slice(first, end) : [];
  }

  at(at: number, name: string): Hit | undefined {
    if (at < 0) return undefined;
    return this.within(at, at + 1).find((hit) => hit.name === name);
  }

  anyAt(at: number): Hit | undefined {
    return at < 0 ? undefined : this.within(at, at + 1)[0];
  }

  /** The hit that ends right before this token. */
  before(at: number, name: string): Hit | undefined {
    return this.within(at - 6, at).find((hit) => hit.name === name && hit.to + 1 === at);
  }

  has(from: number, to: number, name: string): boolean {
    return this.within(from, to).some((hit) => hit.name === name);
  }
}

export type Base =
  | 'price'
  | 'percent'
  | 'date'
  | 'time'
  | 'period'
  | 'quantity'
  | 'bare'
  | 'available'
  | 'free'
  | 'included'
  | 'refund'
  | 'discount'
  | 'guarantee'
  | 'confirmed'
  | 'cancel'
  | 'unknown'
  | 'denied';

export type Bound = '' | 'from' | 'until';

/** A value in one form, whatever way it was written. */
export interface Value {
  text: string;
  /** "EUR", "%", "nights". "?" when the text does not say it. */
  unit: string;
  year: number | null;
  month: number;
  day: number;
  /** The other way to read 03/04: month and day. */
  other: [number, number] | null;
  minutes: number;
  /** Could also be twelve hours later. */
  half: boolean;
  /** Why this cannot be read for sure. */
  unsure: string;
  /** Whether an amount is below zero. `null`: the words say what its sign means, as
   * in "paid: -50 EUR". */
  below: boolean | null;
}

export const noValue: Value = {
  text: '',
  unit: '',
  year: null,
  month: 0,
  day: 0,
  other: null,
  minutes: 0,
  half: false,
  unsure: '',
  below: null,
};

export interface Worth {
  base: Base;
  value: Value;
  from: number;
  to: number;
  per: string[];
  bound: Bound;
  approx: boolean;
  /** "at 10": a time only where the words around it speak of one. */
  loose: boolean;
  /** "-20 %". */
  minus: boolean;
  /** "Balance: -50 EUR". */
  below: boolean;
  /** The bound was "before", which "not" turns around. */
  strict: boolean;
}

/** Words right before a value: "the balance is 50 EUR". */
export const LEADS: ReadonlySet<string> = new Set([
  'is',
  'are',
  'of',
  'est',
  'de',
  'van',
  'ist',
  'von',
  'sind',
  'be',
  'es',
  'son',
]);

const worthOf = (base: Base, value: Partial<Value>, from: number, to: number): Worth => ({
  base,
  value: { ...noValue, ...value },
  from,
  to,
  per: [],
  bound: '',
  approx: false,
  loose: false,
  minus: false,
  below: false,
  strict: false,
});

const countIn = (line: string[], from: number, to: number, sign: string): number => {
  let count = 0;
  for (let at = from; at < to && line[at] !== '\n'; at += 1) {
    if (line[at] === sign) count += 1;
  }
  return count;
};

/**
 * Whether a line goes on in the next one, as in a mail with lines of one
 * length. Rows of a table never do.
 */
function joinedLine(
  tokens: Token[],
  chars: string[],
  line: number,
  end: number,
  next: number,
): boolean {
  const sign = chars[next];
  if (sign === undefined) return false;
  const count = (mark: string): number => countIn(chars, line, end, mark);
  const commas = count(',');
  const row =
    count('|') + count('\t') > 0 ||
    count(';') > 1 ||
    (commas > 1 &&
      commas === countIn(chars, next, Math.min(chars.length, next + 2000), ','));
  if (row) return false;
  const last = tokens[tokens.length - 1];
  if (!last || last.kind === 'break') return false;
  const small = isLetter(sign) && isSmall(sign);
  const goesOn = last.kind === 'word' && words.joins.has(last.text);
  if (goesOn && (small || digit(sign) !== null)) return true;
  const ended = last.kind === 'sign' && '.!?:;|'.includes(last.sign);
  return small && end - line >= 56 && !ended;
}

function trimmed(chars: string[], from: number, to: number): number {
  let end = to;
  while (end > from + 1 && '.,;:!?)'.includes(chars[end - 1] ?? ' ')) end -= 1;
  return end;
}

/** The end of a page or mail address that begins here. */
function address(chars: string[], at: number): number | null {
  const limit = Math.min(chars.length, at + 2000);
  const is = (text: string): boolean =>
    Array.from(text).every((sign, index) => chars[at + index] === sign);
  const find = (
    from: number,
    to: number,
    stops: (sign: string) => boolean,
  ): number | null => {
    for (let index = from; index < to; index += 1) {
      if (stops(chars[index] ?? ' ')) return index;
    }
    return null;
  };
  const stops = (sign: string): boolean => isSpace(sign) || '<>"|'.includes(sign);
  if (is('http://') || is('https://') || is('www.')) {
    return trimmed(chars, at, find(at, limit, stops) ?? limit);
  }
  const end = find(at, limit, (sign) => stops(sign) || ',;():'.includes(sign)) ?? limit;
  const sign = find(at, end, (other) => other === '@');
  if (sign === null || sign === at) return null;
  return find(sign, end, (other) => other === '.') === null
    ? null
    : trimmed(chars, at, end);
}

function digit(sign: string): string | null {
  if (sign >= '0' && sign <= '9') return sign;
  const code = sign.codePointAt(0) ?? 0;
  for (const zero of [0x660, 0x6f0, 0xff10]) {
    if (code >= zero && code <= zero + 9) return String(code - zero);
  }
  return null;
}

const SIGNS: Record<string, string> = {
  '–': '-',
  '—': '-',
  '−': '-',
  '‐': '-',
  '‑': '-',
  '，': ',',
  '،': ',',
  '：': ':',
  '؟': '?',
  '？': '?',
  '؛': ';',
  '。': '.',
  '•': '•',
  '·': '•',
  '▪': '•',
  '◦': '•',
};

function tokensOf(chars: string[], json: boolean): Token[] {
  const tokens: Token[] = [];
  let at = 0;
  let line = 0;
  let glued = false;
  let quoted = false;
  let begins = true;
  const push = (
    kind: TokenKind,
    text: string,
    sign: string,
    start: number,
    end: number,
  ): {
    kind: TokenKind;
    text: string;
    sign: string;
    start: number;
    end: number;
    big: boolean;
    glued: boolean;
    quoted: boolean;
  } => {
    const token = { kind, text, sign, start, end, big: false, glued, quoted };
    tokens.push(token);
    return token;
  };
  while (at < chars.length) {
    const sign = chars[at] ?? ' ';
    const escaped = json && sign === '\\';
    if ((sign === '\n' && !json) || (escaped && chars[at + 1] === 'n')) {
      const start = at;
      let lines = 0;
      let end = at;
      for (;;) {
        const next = chars[end];
        if (next === undefined) break;
        if (next === '\n') {
          lines += 1;
          end += 1;
        } else if (json && next === '\\' && chars[end + 1] === 'n') {
          lines += 1;
          end += 2;
        } else if ((isSpace(next) && next !== '\t') || unseen(next)) {
          end += 1;
        } else break;
      }
      if (lines > 1 || !joinedLine(tokens, chars, line, start, end)) {
        glued = false;
        quoted = false;
        push('break', '', lines > 1 ? '¶' : '\n', start, end);
      }
      at = end;
      line = end;
      glued = false;
      quoted = false;
      begins = true;
      continue;
    }
    if (escaped) {
      at += 2;
      glued = false;
      continue;
    }
    if (isSpace(sign) && sign !== '\t') {
      glued = false;
      at += 1;
      continue;
    }
    if (unseen(sign) || "'’‘ʼ`´".includes(sign) || isMark(sign)) {
      at += 1;
      continue;
    }
    if (begins && sign === '>') {
      quoted = true;
      at += 1;
      continue;
    }
    const first = begins;
    begins = false;
    const before = chars[at - 1];
    if (before === undefined || isSpace(before) || '<>"|,;(:'.includes(before)) {
      const end = address(chars, at);
      if (end !== null) {
        push('address', '', ' ', at, end);
        at = end;
        glued = true;
        continue;
      }
    }
    if (digit(sign) !== null) {
      const start = at;
      let text = '';
      for (; at < chars.length; at += 1) {
        const found = digit(chars[at] ?? ' ');
        if (found !== null) text += found;
        else if (!unseen(chars[at] ?? ' ')) break;
      }
      push('number', text, ' ', start, at);
      glued = true;
      continue;
    }
    if (isLetter(sign)) {
      const start = at;
      let text = '';
      let small = false;
      for (; at < chars.length; at += 1) {
        const letter = chars[at] ?? ' ';
        if (isLetter(letter) || isMark(letter)) {
          if (small && isBig(letter)) break;
          small = isSmall(letter);
          text += plainLetter(letter);
        } else if (!unseen(letter)) break;
      }
      push('word', text, ' ', start, at).big = !isSmall(sign);
      glued = true;
      continue;
    }
    if ('"“”„«»_'.includes(sign)) {
      glued = false;
      at += 1;
      continue;
    }
    const plain = SIGNS[sign] ?? sign;
    const next = chars[at + 1];
    if (plain === '-' && !first && before !== undefined && next !== undefined) {
      // "check-in" is read like "check in".
      if (isLetter(before) && isLetter(next)) {
        glued = false;
        at += 1;
        continue;
      }
    }
    const spaced = next === undefined || isSpace(next);
    const bullet = first && spaced && '-*+'.includes(plain);
    push('sign', '', bullet ? '•' : plain, at, at + 1);
    at += 1;
    glued = true;
  }
  return tokens;
}

interface Amount {
  last: number;
  text: string;
  /** 1.234 can be one thousand or a little more than one. */
  unsure: boolean;
}

function plainAmount(whole: string, rest: string): string {
  const number = whole.replace(/^0+/, '') || '0';
  const cents = rest.replace(/0+$/, '');
  return cents === '' ? number : `${number}.${cents}`;
}

/** More groups of digits than this are a list or a code, and no amount. */
const MOST_GROUPS = 8;

const PERIODS = [
  'nights',
  'days',
  'working days',
  'weeks',
  'months',
  'years',
  'hours',
  'minutes',
];

/** A word without the ending that makes it plural. */
export function stem(word: string): string {
  for (const ending of ['en', 's', 'n', 'e']) {
    if (word.endsWith(ending)) {
      const short = word.slice(0, word.length - ending.length);
      if (Array.from(short).length >= 4) return short;
    }
  }
  return word;
}

const small = (text: string | null | undefined): number | null =>
  text === null || text === undefined || text.length > 2 ? null : Number(text);

const two = (number: number): string => String(number).padStart(2, '0');

const dayText = (year: number | null, month: number, day: number): string =>
  year === null
    ? `${two(month)}-${two(day)}`
    : `${String(year).padStart(4, '0')}-${two(month)}-${two(day)}`;

const isDay = (day: number): boolean => day >= 1 && day <= 31;
const isMonth = (month: number): boolean => month >= 1 && month <= 12;

const WEEKDAYS = [
  'Monday',
  'Tuesday',
  'Wednesday',
  'Thursday',
  'Friday',
  'Saturday',
  'Sunday',
];

function isJson(text: string): boolean {
  if (!/^\s*[[{]/.test(text)) return false;
  try {
    JSON.parse(text);
    return true;
  } catch {
    return false;
  }
}

export class Text {
  chars: string[];
  tokens: Token[];
  language: string | null;
  /** The text is JSON, such as the result of an earlier step. */
  json: boolean;
  topics: Marks;
  things: Marks;
  signs: Marks;
  units: Marks;
  money: Marks;
  private days: Marks;
  /** Signs between the cells of a table: a value never crosses them. */
  hard: boolean[];
  /** Whether 03/04 means 3 April here, when the text shows it. */
  private dayFirst: boolean | null;

  constructor(text: string) {
    this.chars = Array.from(text);
    this.json = isJson(text);
    this.tokens = tokensOf(this.chars, this.json);
    const plain = this.tokens.map((token) => (token.kind === 'word' ? token.text : null));
    this.language = languageOf(plain.filter((word): word is string => word !== null));
    const find = (phrases: Phrases): Marks => new Marks(phrases, plain, this.language);
    this.topics = find(words.topics);
    this.things = find(words.things);
    this.signs = find(words.signs);
    this.units = find(words.units);
    this.money = find(words.currencies);
    this.days = find(words.days);
    this.hard = this.tokens.map(() => false);
    this.dayFirst = this.order();
    this.moneyBack(find(words.backs));
  }

  /** Whether a sentence, or a cell, ends at this token. */
  private ends(at: number): boolean {
    const token = this.token(at);
    if (!token) return true;
    // Not the sign inside `40.50`.
    return (
      token.kind === 'sign' && '.!?;:|\t'.includes(token.sign) && !this.after(at, '.:')
    );
  }

  /**
   * An amount of money goes back in many ways: `40 € zurück`, `EUR 40 terug`,
   * `nous vous rendons 40 €`. Setting it aside (`wir legen 40 € zurück`) is none.
   */
  private moneyBack(backs: Marks): void {
    const all = backs.all().filter(({ name }) => name === 'back' || name === 'returns');
    if (all.length === 0) return;
    const prices = this.values().filter(({ base }) => base === 'price');
    const gone = new Set<Hit>();
    const added: Hit[] = [];
    for (const hit of all) {
      let from = hit.from;
      while (from > 0 && hit.from - from < MOST_BACK && !this.ends(from - 1)) from -= 1;
      let to = hit.to + 1;
      while (to < this.tokens.length && to - hit.to < MOST_BACK && !this.ends(to))
        to += 1;
      // The amount before the word, and else the one behind it.
      const inside = prices.filter((one) => one.from >= from && one.to < to);
      const before = inside.filter((one) => one.to < hit.from).pop();
      const price = before ?? inside[0];
      let isBack = hit.name === 'returns';
      if (hit.name === 'back') {
        // The verb stands before the word, or right behind it.
        const verbs = [
          ...backs.within(hit.to + 1, hit.to + 2),
          ...backs.within(from, hit.from),
        ].filter(({ name }) => name === 'gives' || name === 'keeps');
        const verb = verbs[verbs.length - 1]?.name;
        if (verb === 'keeps') {
          for (const other of this.topics.within(from, hit.from))
            if (other.name === 'refund' && other.to === hit.to) gone.add(other);
          continue;
        }
        // `Wir zahlen Ihnen 40 € gern zurück`: the word closes the part.
        const next = this.word(hit.to + 1);
        const closes = next === null || words.joins.has(next);
        isBack =
          before !== undefined &&
          (before.to + 1 === hit.from ||
            (verb === 'gives' && closes && !this.comma(before.to + 1, hit.from)));
      }
      if (!isBack || price === undefined) continue;
      const known = this.topics
        .within(from, hit.to + 1)
        .some((other) => other.name === 'refund' && other.to >= hit.from);
      if (known) continue;
      added.push({
        from: Math.min(price.from, hit.from),
        to: Math.max(price.to, hit.to),
        name: 'refund',
      });
    }
    if (gone.size === 0 && added.length === 0) return;
    const kept = this.topics.all().filter((hit) => !gone.has(hit));
    this.topics.replace([...kept, ...added]);
  }

  private comma(from: number, to: number): boolean {
    for (let at = from; at < to; at += 1) if (this.sign(at) === ',') return true;
    return false;
  }

  token(at: number): Token | null {
    const token = this.tokens[at];
    return token && token.kind !== 'break' && !this.hard[at] ? token : null;
  }

  word(at: number): string | null {
    const token = this.token(at);
    return token?.kind === 'word' ? token.text : null;
  }

  sign(at: number): string | null {
    const token = this.token(at);
    return token?.kind === 'sign' ? token.sign : null;
  }

  private digits(at: number): string | null {
    const token = this.token(at);
    return token?.kind === 'number' ? token.text : null;
  }

  private glued(at: number): boolean {
    return this.token(at)?.glued ?? false;
  }

  /** Digits directly after a sign that is glued to both sides. */
  private after(at: number, signs: string): [string, string] | null {
    const sign = this.sign(at);
    if (sign === null || !signs.includes(sign)) return null;
    if (!this.glued(at) || !this.glued(at + 1)) return null;
    const digits = this.digits(at + 1);
    return digits === null ? null : [sign, digits];
  }

  /** How this text writes days and months with numbers. */
  private order(): boolean | null {
    if (['fr', 'nl', 'de', 'es'].includes(this.language ?? '')) return true;
    const found = new Set<boolean>();
    this.tokens.forEach((_, at) => {
      const first = small(this.digits(at));
      const next = this.after(at + 1, '/-');
      if (first === null || !next || !this.after(at + 3, next[0])) return;
      const second = small(next[1]);
      if (second === null) return;
      if (first >= 13 && first <= 31 && isMonth(second)) found.add(true);
      if (second >= 13 && second <= 31 && isMonth(first)) found.add(false);
    });
    return found.size === 1 ? found.has(true) : null;
  }

  private amount(at: number): Amount | null {
    const first = this.digits(at);
    if (first === null) return null;
    const groups = [first];
    const signs: string[] = [];
    let last = at;
    for (;;) {
      const next = this.after(last + 1, '.,');
      if (!next) break;
      signs.push(next[0]);
      groups.push(next[1]);
      last += 2;
      if (groups.length > MOST_GROUPS) return null;
    }
    const thousands = (parts: string[]): boolean => {
      const lead = parts[0] ?? '';
      return (
        lead.length >= 1 &&
        lead.length <= 3 &&
        !lead.startsWith('0') &&
        parts.slice(1).every((part) => part.length === 3)
      );
    };
    if (signs.length === 0) {
      // 1 234,50 € and 1'234
      let end = at;
      const more = [first];
      for (;;) {
        const digits = this.digits(end + 1);
        const [here, next] = [this.tokens[end], this.tokens[end + 1]];
        if (digits?.length !== 3 || !here || !next || next.start - here.end !== 1) break;
        more.push(digits);
        end += 1;
        if (more.length > MOST_GROUPS) return null;
      }
      if (end > at && thousands(more)) {
        const space = this.chars[this.tokens[at]?.end ?? 0];
        const cents = this.after(end + 1, ',.');
        const after = cents ? end + 3 : end + 1;
        if (space !== ' ' || this.currency(after)) {
          const text = plainAmount(more.join(''), cents?.[1] ?? '');
          return { last: after - 1, text, unsure: false };
        }
      }
      return { last, text: plainAmount(first, ''), unsure: false };
    }
    const whole = groups.slice(0, -1);
    const rest = groups[groups.length - 1] ?? '';
    if (signs.every((sign) => sign === signs[0]) && thousands(groups)) {
      const text = plainAmount(groups.join(''), '');
      return { last, text, unsure: signs.length === 1 };
    }
    const good =
      signs.length === 1 ||
      (signs.slice(0, -1).every((sign) => sign === signs[0]) &&
        signs[signs.length - 1] !== signs[0] &&
        thousands(whole));
    return { last, text: good ? plainAmount(whole.join(''), rest) : '', unsure: false };
  }

  /** An amount that makes sense. */
  private goodAmount(at: number): Amount | null {
    const amount = this.amount(at);
    return amount && amount.text !== '' ? amount : null;
  }

  /** The currency that begins here, and the last token of it. */
  private currency(at: number): [string, number] | null {
    const sign = this.sign(at);
    const unit = { '€': 'EUR', '£': 'GBP', $: '$', '¥': 'JPY' }[sign ?? ''];
    if (unit !== undefined) return [unit, at];
    const hit = this.money.anyAt(at);
    if (!hit || hit.name === '%' || this.word(at) === null) return null;
    return [hit.name, hit.to];
  }

  /** The currency that ends right before this token. */
  private currencyBefore(at: number): [string, number] | null {
    const before = at - 1;
    const found = before < 0 ? null : this.currency(before);
    if (!found || found[1] !== before) return null;
    const american =
      found[0] === '$' && this.glued(before) && this.word(before - 1) === 'us';
    return american ? ['USD', before - 1] : [found[0], before];
  }

  private percent(at: number): number | null {
    if (this.sign(at) === '%') return at;
    if (this.word(at) === null) return null;
    return this.money.at(at, '%')?.to ?? null;
  }

  private dayOf(sign: string, first: number, second: number): Partial<Value> | null {
    const asDay = isDay(first) && isMonth(second);
    const asMonth = isDay(second) && isMonth(first);
    const value = (
      month: number,
      day: number,
      other: [number, number] | null = null,
    ): {
      month: number;
      day: number;
      other: [number, number] | null;
      unsure: string;
    } => ({
      month,
      day,
      other,
      unsure: other ? 'ambiguousDate' : '',
    });
    if (asDay && asMonth && first !== second && sign !== '.') {
      if (this.dayFirst === true) return value(second, first);
      if (this.dayFirst === false) return value(first, second);
      return value(second, first, [first, second]);
    }
    if (asDay) return value(second, first);
    return asMonth && sign !== '.' ? value(first, second) : null;
  }

  private worthOfDay(
    value: Partial<Value>,
    year: number | null,
    from: number,
    to: number,
  ): Worth {
    let text = dayText(year, value.month ?? 0, value.day ?? 0);
    if (value.other) text += ` / ${dayText(year, value.other[0], value.other[1])}`;
    return worthOf('date', { ...value, year, text }, from, to);
  }

  private year(at: number): number | null {
    const digits = this.digits(at);
    if (digits?.length !== 4) return null;
    const year = Number(digits);
    return year >= 1900 && year <= 2199 ? year : null;
  }

  private date(at: number): Worth | null {
    const first = this.digits(at);
    if (first === null) return null;
    if (first.length === 4) {
      const year = this.year(at);
      const one = this.after(at + 1, '-/.');
      const other = one && this.after(at + 3, one[0]);
      const month = small(one?.[1]);
      const day = small(other?.[1]);
      if (year === null || month === null || day === null) return null;
      if (!isMonth(month) || !isDay(day)) return null;
      return this.worthOfDay({ month, day }, year, at, at + 4);
    }
    const day = small(first);
    if (day === null || !isDay(day)) return null;
    const next = this.after(at + 1, './-');
    if (next) {
      const sign = next[0];
      const second = small(next[1]);
      if (second === null) return null;
      const third = this.after(at + 3, sign);
      if (third) {
        if (this.after(at + 5, './-')) return null;
        const digits = third[1];
        let year: number | null = null;
        if (digits.length === 4) year = this.year(at + 4);
        else if (digits.length === 2) year = 2000 + Number(digits);
        const value = year === null ? null : this.dayOf(sign, day, second);
        return value && this.worthOfDay(value, year, at, at + 4);
      }
      const closed = this.sign(at + 3) === sign && this.glued(at + 3);
      if (sign === '.') {
        // 11.05. with its last point; without it this can be a price.
        const value = closed ? this.dayOf(sign, day, second) : null;
        return value && this.worthOfDay(value, null, at, at + 3);
      }
      if (sign === '-' || closed || (day === 24 && second === 7)) return null;
      const long = first.startsWith('0') || day >= 10 || second >= 10;
      if (!long && !words.steps.has(this.word(at - 1) ?? '')) return null;
      const value = this.dayOf(sign, day, second);
      return value && this.worthOfDay(value, null, at, at + 2);
    }
    // 11 May, 11th of May, 1er mai, 11. Mai
    let place = this.pastDay(at);
    if (['of', 'de', 'du'].includes(this.word(place) ?? '')) place += 1;
    const month = words.months.get(this.word(place) ?? '');
    if (month === undefined) return null;
    const [year, to] = this.yearAfter(place);
    return this.worthOfDay({ month, day }, year, at, to);
  }

  /** The token after a day: past "th", "er" and the point of "11.". */
  private pastDay(at: number): number {
    let next = at + 1;
    const ending = ['th', 'st', 'nd', 'rd', 'er', 'e', 'ste'].includes(
      this.word(next) ?? '',
    );
    if (ending && this.glued(next)) next += 1;
    if (this.sign(next) === '.' && this.glued(next)) next += 1;
    return next;
  }

  private yearAfter(month: number): [number | null, number] {
    for (let skip = 1; skip <= 3; skip += 1) {
      const year = this.year(month + skip);
      if (year !== null) return [year, month + skip];
      if (!['.', ','].includes(this.sign(month + skip) ?? '')) break;
    }
    return [null, month];
  }

  /** May 11, 2027 */
  private monthFirst(at: number): Worth | null {
    const month = words.months.get(this.word(at) ?? '');
    const day = small(this.digits(at + 1));
    if (month === undefined || day === null || !isDay(day)) return null;
    const goesOn =
      this.after(at + 2, ':.,') ||
      this.percent(at + 2) !== null ||
      this.currency(at + 2) ||
      this.units.anyAt(at + 2) ||
      words.months.has(this.word(at + 2) ?? '');
    if (goesOn) return null;
    const end = this.pastDay(at + 1) - 1;
    const [year, last] = this.yearAfter(this.sign(end) === '.' ? end - 1 : end);
    return this.worthOfDay({ month, day }, year, at, last);
  }

  /** "am" or "pm" here, and the last token of it. */
  private halfDay(at: number): [boolean, number] | null {
    const word = this.word(at);
    if (word === 'pm' || (word === 'am' && this.language !== 'de')) {
      return [word === 'pm', at];
    }
    const dotted =
      (word === 'a' || word === 'p') &&
      this.sign(at + 1) === '.' &&
      this.glued(at + 1) &&
      this.word(at + 2) === 'm' &&
      this.glued(at + 2);
    if (!dotted) return null;
    const closed = this.sign(at + 3) === '.' && this.glued(at + 3);
    return [word === 'p', closed ? at + 3 : at + 2];
  }

  /** "in the afternoon" or "de la tarde" for this hour, and the last token of it. */
  private partOfDay(at: number, hour: number): [boolean, number] | null {
    const early = this.signs.at(at, 'early');
    if (early) return [false, early.to];
    const late = this.signs.at(at, 'late');
    if (late) return [true, late.to];
    // Two at night is after midnight, and ten is before it.
    const night = this.signs.at(at, 'night');
    return night ? [hour >= 6, night.to] : null;
  }

  private hourWord(at: number): number | null {
    const word = this.word(at);
    if (word === null) return null;
    return word === 'h' ? at : (this.signs.at(at, 'hour')?.to ?? null);
  }

  private time(at: number): Worth | null {
    const first = this.digits(at);
    const hour = small(first);
    if (first === null || hour === null || hour > 24) return null;
    let minute = 0;
    let to = at;
    let clear = false;
    let zone = false;
    let half = hour >= 1 && hour <= 12 && !first.startsWith('0');
    const minutes = (digits: string | null | undefined): number | null =>
      digits?.length === 2 && Number(digits) < 60 ? Number(digits) : null;
    const colon = minutes(this.after(at + 1, ':')?.[1]);
    const point = minutes(this.after(at + 1, '.')?.[1]);
    if (colon !== null) {
      [minute, to, clear] = [colon, at + 2, true];
      for (;;) {
        const more = this.after(to + 1, ':.');
        if (!more || more[1].length === 1 || to > at + 6) break;
        to += 2;
      }
      const offset = this.after(to + 1, '+-');
      if (this.word(to + 1) === 'z' && this.glued(to + 1)) {
        [zone, to] = [true, to + 1];
      } else if (offset) {
        // 2027-05-11T15:00+02:00, and not 15:00-20:00.
        const zoned = this.word(at - 1) === 't' && this.glued(at);
        if (zoned && offset[1].length === 2 && this.after(to + 3, ':')) {
          to += 4;
          half = false;
        }
      }
    } else if (point !== null) {
      // 15.00 uur, um 15.00
      const led = this.signs.before(at, 'at') !== undefined;
      const priced = this.currency(at + 3) !== null || this.percent(at + 3) !== null;
      const marked = this.hourWord(at + 3) !== null || this.halfDay(at + 3) !== null;
      if (!marked && (!led || priced)) return null;
      [minute, to, clear] = [point, at + 2, true];
    }
    const late = this.halfDay(to + 1);
    if (late) {
      if (hour > 12) return null;
      const exact = (hour % 12) + (late[0] ? 12 : 0);
      return this.worthOfTime(exact * 60 + minute, false, zone, at, late[1]);
    }
    const last = this.hourWord(to + 1);
    if (last !== null) {
      if (!clear && this.signs.before(at, 'within') && this.word(at - 1) !== 'de') {
        return null;
      }
      to = last;
      if (!clear) {
        const glued = this.word(last) === 'h' && this.glued(last + 1);
        const digits = minutes(this.digits(last + 1));
        const counts = this.units.anyAt(last + 2) !== undefined;
        if (digits !== null && (glued || !counts)) [minute, to] = [digits, last + 1];
      }
      clear = true;
    }
    // Twelve is noon for one and midnight for another, so it stays open.
    const part = half && hour !== 12 ? this.partOfDay(to + 1, hour) : null;
    const led = ['at', 'to'].some((name) => this.signs.before(at, name) !== undefined);
    if (part && (clear || led)) {
      const exact = hour + (part[0] ? 12 : 0);
      return this.worthOfTime(exact * 60 + minute, false, zone, at, part[1]);
    }
    return clear ? this.worthOfTime(hour * 60 + minute, half, zone, at, to) : null;
  }

  private worthOfTime(
    exact: number,
    half: boolean,
    zone: boolean,
    from: number,
    to: number,
  ): Worth {
    const minutes = exact % (24 * 60);
    const text = `${two(Math.floor(minutes / 60))}:${two(minutes % 60)}`;
    return worthOf('time', { text, minutes, half, unsure: zone ? 'zone' : '' }, from, to);
  }

  /** The token after "-", "to" or "and" that leads to the end of a range. */
  private joined(at: number, paired: boolean): number | null {
    if (this.sign(at) === '-') return at + 1;
    if (this.word(at) === null) return null;
    const hit = this.signs.at(at, 'to');
    if (!hit) return null;
    return this.signs.at(at, 'and') && !paired ? null : hit.to + 1;
  }

  /** The first part of "11 to 14 May", "15-18 Uhr" or "3-5 days". */
  private openRange(at: number, paired: boolean): Worth | null {
    const number = small(this.digits(at));
    if (number === null) return null;
    const day = this.joined(this.pastDay(at), paired);
    const date = day === null ? null : this.date(day);
    if (date && isDay(number) && !date.value.other) {
      const value = { month: date.value.month, day: number };
      return this.worthOfDay(value, date.value.year, at, at);
    }
    const next = this.joined(at + 1, paired);
    const time = next === null ? null : this.time(next);
    if (!time || number > 24) return null;
    const said = small(this.digits(next ?? at)) ?? 24;
    const late =
      time.value.minutes >= 12 * 60 && (said < 12 || this.halfDay(time.to) !== null);
    const twelve = Math.floor(time.value.minutes / 60) % 12 || 12;
    const hour = late && number < 12 && number < twelve ? number + 12 : number;
    return this.worthOfTime(hour * 60, time.value.half, false, at, at);
  }

  private price(at: number): Worth | null {
    const amount = this.goodAmount(at);
    if (!amount) return null;
    let to = amount.last;
    // 120,-
    if (this.sign(to + 1) === ',' && this.sign(to + 2) === '-' && this.glued(to + 2)) {
      to += 2;
    }
    const after = this.currency(to + 1);
    const before = after ? null : this.currencyBefore(at);
    const found = after ?? before;
    if (!found) return null;
    const worth = worthOf(
      'price',
      { text: amount.text, unit: found[0] },
      before ? before[1] : at,
      after ? after[1] : to,
    );
    worth.below = this.isBelow(worth.from);
    this.addPer(worth);
    return worth;
  }

  /** "per person and night" after a price. */
  private addPer(worth: Worth): void {
    let at = worth.to + 1;
    for (;;) {
      const per = this.signs.at(at, 'per');
      let led = at;
      if (this.sign(at) === '/') led = at + 1;
      else if (this.word(at) !== null && per) led = per.to + 1;
      else if (worth.per.length > 0 && this.signs.at(at, 'and')) led = at + 1;
      const hit = this.word(led) === null ? undefined : this.units.anyAt(led);
      if (!hit || led <= at) break;
      worth.per.push(hit.name);
      worth.to = hit.to;
      at = hit.to + 1;
    }
    if (worth.per.length === 0 && this.word(at) === 'each') {
      worth.per.push('each');
      worth.to = at;
    }
    worth.per = [...new Set(worth.per)].sort();
  }

  private counted(
    unit: string,
    text: string,
    unsure: boolean,
    from: number,
    to: number,
  ): Worth {
    const base = PERIODS.includes(unit) ? 'period' : 'quantity';
    return worthOf(base, { text, unit, unsure: unsure ? 'number' : '' }, from, to);
  }

  /** Whether this is an amount below zero: "Balance: -50", "is -€50". The dash of a
   * list, of a range or between two words is none. */
  private isBelow(from: number): boolean {
    const dash = from - 1;
    if (this.sign(dash) !== '-' || !this.glued(from)) return false;
    const before = this.sign(dash - 1);
    if (before !== null)
      return ':=|'.includes(before) || (',;'.includes(before) && this.glued(dash));
    return LEADS.has(this.word(dash - 1) ?? '') && !this.glued(dash);
  }

  /** "free" or "available", which can stand between a number and its noun. */
  private isOffered(at: number): boolean {
    const all = this.signs.within(at, at + 1);
    return (
      all.length > 0 && all.every(({ name }) => name === 'free' || name === 'available')
    );
  }

  /** The unit that begins here, past one word such as "double" or "free". */
  private unit(at: number): [string, number] | null {
    for (let skip = 0; skip < 2; skip += 1) {
      const word = this.word(at + skip);
      if (word === null) return null;
      const hit = this.units.anyAt(at + skip);
      if (hit) return [hit.name, hit.to];
      const plain =
        (!this.signs.anyAt(at + skip) || this.isOffered(at + skip)) &&
        !this.topics.anyAt(at + skip) &&
        !words.months.has(word) &&
        byteLength(word) > 2;
      if (!plain || this.glued(at + skip)) return null;
    }
    return null;
  }

  private period(at: number): Worth | null {
    const amount = this.goodAmount(at);
    if (!amount) return null;
    let next = amount.last + 1;
    let text = amount.text;
    const joined = this.joined(next, false);
    const second = joined === null ? null : this.goodAmount(joined);
    if (
      second &&
      (this.unit(second.last + 1) || this.hourWord(second.last + 1) !== null)
    ) {
      text = `${text}-${second.text}`;
      next = second.last + 1;
    }
    const unit = this.unit(next);
    if (unit) return this.counted(unit[0], text, amount.unsure, at, unit[1]);
    // "within 24 h" is no time of the day.
    const to = this.hourWord(next);
    return to === null ? null : this.counted('hours', text, amount.unsure, at, to);
  }

  /** "two nights" */
  private inWords(at: number): Worth | null {
    const word = this.word(at);
    const number = words.numbers.get(word ?? '');
    if (number === undefined) return null;
    const unit = this.unit(at + 1);
    if (!unit) return null;
    // "ein Zimmer" is mostly "a room".
    if (number === 1 && word !== 'one' && unit[0] !== 'nights') return null;
    return this.counted(unit[0], String(number), false, at, unit[1]);
  }

  /** The word before says that the number is a name: "room 20". */
  private isName(at: number): boolean {
    const before = at - 1;
    if (before < 0) return false;
    if (this.glued(at) && this.word(before) !== null) return true;
    const sign = this.sign(before);
    if (sign === '#') return true;
    if (sign === '.' && this.signs.before(before, 'id')) return true;
    return this.signs.before(at, 'id') !== undefined;
  }

  private thing(at: number): Worth | null {
    const amount = this.goodAmount(at);
    if (!amount) return null;
    let next = amount.last + 1;
    // "5 available seats"
    if (this.isOffered(next) && this.things.anyAt(next + 1)) next += 1;
    const token = this.token(next);
    const word = this.word(next);
    if (!token || word === null || token.glued || amount.text.length > 4) return null;
    const hit = this.things.anyAt(next);
    if (hit) return this.counted(hit.name, amount.text, amount.unsure, at, hit.to);
    const known =
      this.signs.anyAt(next) !== undefined ||
      this.topics.anyAt(next) !== undefined ||
      words.ignored.has(word) ||
      words.months.has(word) ||
      words.weekdays.has(word);
    const named = token.big && this.language !== 'de';
    if (known || named || Array.from(word).length < 4) return null;
    return this.counted(stem(word), amount.text, amount.unsure, at, next);
  }

  private worth(at: number, paired: boolean): Worth | null {
    const token = this.token(at);
    if (!token) return null;
    if (token.kind === 'word') return this.worthInWords(at);
    if (token.kind !== 'number') return null;
    const id = this.isName(at);
    const afterDate = this.word(at - 1) === 't' && this.tokens[at - 2]?.kind === 'number';
    if (id && token.glued && this.word(at - 1) !== null && !afterDate) return null;
    const timed = this.date(at) ?? this.time(at) ?? this.openRange(at, paired);
    if (timed) return timed;
    const amount = this.amount(at);
    if (!amount) return null;
    const percent = this.percent(amount.last + 1);
    if (percent !== null) {
      if (amount.text === '') return null;
      const worth = worthOf('percent', { text: amount.text, unit: '%' }, at, percent);
      if (this.sign(at - 1) === '-' && token.glued) {
        worth.minus = at < 2 || this.tokens[at - 2]?.kind !== 'number';
      }
      return worth;
    }
    const price = this.price(at);
    if (price) return price;
    if (id) return null;
    const found = this.period(at) ?? this.loose(at) ?? this.thing(at);
    if (found) return found;
    if (amount.text === '') return null;
    const bare = worthOf('bare', { text: amount.text }, at, amount.last);
    bare.below = this.isBelow(at);
    return bare;
  }

  private worthInWords(at: number): Worth | null {
    const found = this.monthFirst(at) ?? this.inWords(at);
    if (found) return found;
    for (const [name, minutes] of [
      ['noon', 12 * 60],
      ['midnight', 0],
    ] as const) {
      const hit = this.signs.at(at, name);
      if (hit) return this.worthOfTime(minutes, false, false, at, hit.to);
    }
    const half = this.signs.at(at, 'half');
    if (half) {
      const next = half.to + 1;
      const digits = small(this.digits(next));
      const hour =
        digits !== null && isMonth(digits)
          ? digits
          : words.numbers.get(this.word(next) ?? '');
      if (hour === undefined || this.unit(next + 1)) return null;
      const to = this.hourWord(next + 1) ?? next;
      const value = { text: `half ${String(hour)}`, minutes: -1, unsure: 'halfday' };
      return worthOf('time', value, at, to);
    }
    const morning = this.signs.within(at - 3, at + 1);
    if (morning.some((hit) => hit.name === 'morning' && hit.to >= at)) return null;
    const weekday = words.weekdays.get(this.word(at) ?? '');
    const day = this.days.anyAt(at);
    let text: string | undefined;
    let to = at;
    if (weekday !== undefined) text = WEEKDAYS[weekday];
    else if (day) [text, to] = [day.name, day.to];
    if (text === undefined) return null;
    const worth = worthOf('date', { text, unsure: 'relative' }, at, to);
    worth.loose = true;
    return worth;
  }

  /** "at 10" */
  private loose(at: number): Worth | null {
    const hour = small(this.digits(at));
    if (hour === null || hour < 1 || hour > 24 || !this.signs.before(at, 'at'))
      return null;
    const next = this.token(at + 1);
    let ended = next === null;
    if (next?.kind === 'word') ended = !next.big && !this.things.anyAt(at + 1);
    if (next?.kind === 'sign') ended = !next.glued || !'/-%'.includes(next.sign);
    if (!ended || this.after(at + 1, '.,:/-')) return null;
    const worth = this.worthOfTime(hour * 60, hour <= 12, false, at, at);
    worth.loose = true;
    worth.value.unsure = 'halfday';
    return worth;
  }

  /** The words before a value: "until", "from", "around". */
  private lead(worth: Worth): void {
    let at = worth.from;
    for (let step = 0; step < 5; step += 1) {
      const before = this.word(at - 1);
      if (before === null) break;
      const approx = this.signs.before(at, 'approx');
      if (approx) {
        worth.approx = true;
        at = approx.from;
        continue;
      }
      // "voor 11 mei" is "for 11 May" as well.
      const vague =
        ['van', 'von', 'vom', 'de', 'du'].includes(before) ||
        (worth.base === 'date' && ['voor', 'des', 'from'].includes(before));
      const bounds = [
        ['from', 'from'],
        ['until', 'until'],
        ['after', 'from'],
      ] as const;
      let bound: [Hit, Bound] | null = null;
      for (const [name, found] of vague ? [] : bounds) {
        const hit = this.signs.before(at, name);
        if (hit && !bound) bound = [hit, found];
      }
      if (bound) {
        worth.bound = bound[1];
        const strict = ['before', 'avant', 'voor', 'vor', 'until', 'till', 'after'];
        strict.push('apres', 'na', 'nach');
        worth.strict = strict.includes(this.word(bound[0].from) ?? '');
        break;
      }
      if (!words.steps.has(before) && !words.weekdays.has(before)) break;
      at -= 1;
    }
    if (worth.bound === '') {
      for (const bound of ['until', 'from'] as const) {
        const hit = this.signs.at(worth.to + 1, bound);
        const last = ['latest', 'tard', 'uiterlijk', 'spatestens', 'onwards'];
        if (hit && last.includes(this.word(hit.to) ?? '')) {
          if (this.digits(hit.to + 1) === null) worth.bound = bound;
        }
      }
    }
    const approx = this.signs.at(worth.to + 1, 'approx');
    if (approx && this.digits(approx.to + 1) === null) worth.approx = true;
  }

  /** Every value in the text, in its order. */
  values(): Worth[] {
    const found: Worth[] = [];
    let at = 0;
    while (at < this.tokens.length) {
      const paired = this.signs.before(at, 'from') !== undefined;
      const worth = this.worth(at, paired);
      if (!worth) {
        at += 1;
        continue;
      }
      this.lead(worth);
      const next = worth.to + 1;
      const last = found[found.length - 1];
      if (last) this.pair(found, last, worth);
      found.push(worth);
      at = next;
    }
    return found;
  }

  /** Two values that belong together: a weekday and its date, or a range. */
  private pair(found: Worth[], last: Worth, worth: Worth): void {
    const weekday =
      last.base === 'date' &&
      last.loose &&
      worth.base === 'date' &&
      worth.from <= last.to + 2;
    if (weekday) {
      // "Friday 11 May" is one date.
      if (!worth.loose && worth.bound === '') worth.bound = last.bound;
      found.pop();
      return;
    }
    const timed = worth.base === 'date' || worth.base === 'time';
    if (last.base !== worth.base || !timed || last.to + 1 >= Math.max(1, worth.from))
      return;
    const from = this.sign(last.to + 1) === '.' ? last.to + 2 : last.to + 1;
    const next = this.joined(from, last.bound === 'from');
    if (next === null || next + 2 < worth.from) return;
    last.bound = 'from';
    worth.bound = 'until';
    worth.strict = false;
    if (last.value.year === null && !last.value.other && worth.value.year !== null) {
      last.value.year = worth.value.year;
      last.value.text = dayText(worth.value.year, last.value.month, last.value.day);
    }
  }
}

/** The core counts the letters of a word in bytes at one place. */
const byteLength = (word: string): number => new TextEncoder().encode(word).length;
