/**
 * Picking values out of a text by fixed rules: the TypeScript twin of
 * `crates/core/src/pick.rs`. `src/test/pick.json` pins both.
 */
import { onlyValue } from './claims';
import {
  alike,
  currenciesOf,
  isMonth,
  moneyOfPlain,
  plainDecimal,
  plainMoney,
  quoted,
  readAmount,
  readDate,
  readDone,
  decimalText,
  unmistaken,
  shownCurrency,
  type ValueStyle,
} from './values';

export const MAX_PICKS = 30;
/** Where a condition finds what is wrong. Empty when all values are clear. */
export const PROBLEMS = 'problems';
/** The text that an item of a list was. */
export const ITEM_TEXT = 'text';
const MAX_VALUE = 2_000;
const MAX_MORE = 14;

export const SHAPES = [
  'text',
  'number',
  'money',
  'currency',
  'date',
  'time',
  'done',
] as const;
/**
 * What a value has to be. `money` is an amount with its currency, when it names
 * one, and `currency` that of the amounts beside it. A date can be without its
 * year. `done` is `yes` or `no`: nothing there is a no, a date or a tick is a
 * yes.
 */
export type Shape = (typeof SHAPES)[number];
export const WRITINGS = ['asIs', 'capital', 'small', 'large', 'plain'] as const;
export type Writing = (typeof WRITINGS)[number];

/** Where a value stands. Numbers count from 1, and from the end below zero. */
export type Place =
  | { place: 'after'; text: string }
  | { place: 'part'; number: number; by?: string; line?: number }
  | { place: 'between'; after?: string; before?: string }
  | { place: 'word'; number: number; line?: number }
  | { place: 'line'; number: number }
  | { place: 'field'; path: string }
  | { place: 'all' };

export interface Pick {
  name: string;
  from: Place;
  shape?: Shape;
  write?: Writing;
  /** Everything that it can be. Another value is a problem. For `done`: more
   * words that mean a yes. */
  known?: string[];
  /** It may be missing. */
  optional?: boolean;
  /** The person chose this field in their own table. When it is not there any
   * more, that is a problem, also when the value may be missing. */
  expected?: boolean;
  /** Words in front of the value, only when there is one: `, room `. */
  lead?: string;
}

/** With how the texts write their amounts and dates, when somebody knows it. */
export interface Picks extends ValueStyle {
  values: Pick[];
  /**
   * The words that such a text has besides its values. With this list,
   * everything else in a text is a problem.
   */
  usual?: string[];
  /** The step fails when something is missing or not clear, so nothing after it
   * goes on with half a text. */
  strict?: boolean;
}

// -- Signs ---------------------------------------------------------------------

/** Words with a point behind them that end no sentence. */
const SHORT = new Set(
  'dr mr mrs ms mme mlle prof st ste nr str tel inc ltd jr sr ca bd av dhr mevr hr fr approx sra srta dra avda'.split(
    ' ',
  ),
);

const LETTER = /^\p{Alphabetic}$/u;
const LETTER_OR_NUMBER = /^[\p{Alphabetic}\p{N}]$/u;
const SPACE = /^\s$/u;
const LOWER = /^\p{Lowercase}$/u;
const digitAt = (chars: string[], at: number): boolean => /^[0-9]$/.test(chars[at] ?? '');
const spaceAt = (chars: string[], at: number): boolean => SPACE.test(chars[at] ?? '');

function wordBefore(chars: string[], at: number): string {
  let start = at;
  while (start > 0 && LETTER.test(chars[start - 1] ?? '')) start--;
  return chars
    .slice(start, at)
    .map((c) => c.toLowerCase())
    .join('');
}

function wordFrom(chars: string[], at: number): string {
  let end = at;
  while (LETTER.test(chars[end] ?? '')) end++;
  return chars
    .slice(at, end)
    .map((c) => c.toLowerCase())
    .join('');
}

function afterSpaces(chars: string[], at: number): number {
  let place = at;
  while (spaceAt(chars, place)) place++;
  return place;
}

/** A comma that separates: not that of `1.250,50` or of `December 10, 2026`. */
function separates(chars: string[], at: number): boolean {
  if (digitAt(chars, at - 1) && digitAt(chars, at + 1)) return false;
  const next = afterSpaces(chars, at + 1);
  const year =
    [0, 1, 2, 3].every((more) => digitAt(chars, next + more)) &&
    !digitAt(chars, next + 4);
  if (!year || !digitAt(chars, at - 1)) return true;
  // Over the day and the space in front of it.
  let space = at - 1;
  while (space >= 0 && digitAt(chars, space)) space--;
  return space < 0 || !isMonth(wordBefore(chars, space));
}

/** Whether a `.`, `!` or `?` ends a sentence. */
function ends(chars: string[], at: number): boolean {
  if (at + 1 < chars.length && !spaceAt(chars, at + 1)) return false;
  const next = afterSpaces(chars, at + 1);
  if (chars[at] === '.') {
    const before = wordBefore(chars, at);
    if (Array.from(before).length === 1 || SHORT.has(before)) return false;
    // `8. Mai`
    if (digitAt(chars, at - 1) && isMonth(wordFrom(chars, next))) return false;
  }
  return !LOWER.test(chars[next] ?? '');
}

/** Without spaces, quotes and the stars of Markdown around it. */
const tidy = (text: string): string => text.replace(/^[\s*"“”„«»]+|[\s*"“”„«»]+$/gu, '');

/** A value that stands in a sentence or a list goes as far as this. */
function cut(chars: string[]): string {
  const end = chars.findIndex((sign, at) => {
    if (sign === ';' || sign === '|' || sign === '\t') return true;
    if (sign === ',') return separates(chars, at);
    return (sign === '.' || sign === '!' || sign === '?') && ends(chars, at);
  });
  return tidy(chars.slice(0, end < 0 ? chars.length : end).join(''));
}

/** Lines with something in them. */
const linesOf = (text: string): string[] =>
  text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line !== '');

/** `1` is the first one and `-1` the last one. */
const nth = <T>(all: T[], number: number): T | undefined =>
  number === 0 ? undefined : all.at(number > 0 ? number - 1 : number);

// -- Finding -------------------------------------------------------------------

/**
 * What stands after a label. One with a colon counts more than the same word in
 * a sentence.
 */
function after(text: string, wanted: string): string[] {
  const label = Array.from(wanted.trim());
  const lines = linesOf(text).map((line) => Array.from(line));
  const signed: string[] = [];
  const plain: string[] = [];
  if (label.length === 0) return plain;
  const joined = (a: string | undefined, b: string | undefined): boolean =>
    LETTER_OR_NUMBER.test(a ?? '') && LETTER_OR_NUMBER.test(b ?? '');
  lines.forEach((line, row) => {
    let from = 0;
    while (from + label.length <= line.length) {
      const end = from + label.length;
      const start = from;
      const same = label.every(
        (sign, at) => sign.toLowerCase() === line[start + at]?.toLowerCase(),
      );
      if (
        !same ||
        joined(line[from - 1], line[from]) ||
        joined(line[end - 1], line[end])
      ) {
        from++;
        continue;
      }
      from = end;
      let at = end;
      while (spaceAt(line, at) || line[at] === '*') at++;
      const sign = /^[:=：]$/.test(line[at] ?? '');
      const dash = /^[-–—]$/.test(line[at] ?? '') && spaceAt(line, at + 1);
      if (sign || dash) at++;
      const rest = line.slice(at);
      const next = lines[row + 1];
      // The value of `Check-in:` can stand in the next line.
      const below = next !== undefined && rest.every((c) => SPACE.test(c) || c === '*');
      const found = cut(below ? next : rest);
      if (found !== '') (sign ? signed : plain).push(found);
    }
  });
  return signed.length > 0 ? signed : plain;
}

/**
 * The words of a line, without the signs around them. `15:00`, `1.250,50` and
 * `ada@example.com` are one word each, and `fix(cart):` is two.
 */
export function wordsOf(line: string): string[] {
  const chars = Array.from(line);
  const inside = (sign: string, at: number): boolean => {
    if ("-_'’@&+%€$£".includes(sign) || LETTER_OR_NUMBER.test(sign)) return true;
    const near = (is: RegExp): boolean =>
      is.test(chars[at - 1] ?? '') && is.test(chars[at + 1] ?? '');
    if (sign === '.' || sign === '/') return near(LETTER_OR_NUMBER);
    return (sign === ':' || sign === ',') && near(/^[0-9]$/);
  };
  return chars
    .map((sign, at) => (inside(sign, at) ? sign : '\n'))
    .join('')
    .split('\n')
    .filter((word) => /[\p{Alphabetic}\p{N}]/u.test(word));
}

function partsOf(line: string, by: string): string[] {
  if (by !== ',') return line.split(by).map(tidy);
  const chars = Array.from(line);
  const found: string[] = [];
  let start = 0;
  chars.forEach((sign, at) => {
    if (sign !== ',' || !separates(chars, at)) return;
    found.push(cut(chars.slice(start, at)));
    start = at + 1;
  });
  return [...found, cut(chars.slice(start))];
}

/** In the first line that has both. */
function between(text: string, before: string, behind: string): string | undefined {
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    const from = line.indexOf(before);
    if (from < 0) continue;
    const rest = line.slice(from + before.length);
    const end = behind === '' ? rest.length : rest.indexOf(behind);
    if (end >= 0) return tidy(rest.slice(0, end));
  }
  return undefined;
}

/** The name that a path in quotes stands for: `["Invoice no."]`. */
export function plainPath(path: string): string {
  if (!path.startsWith('[') || !path.endsWith(']')) return path;
  try {
    const name: unknown = JSON.parse(path.slice(1, -1));
    return typeof name === 'string' ? name : path;
  } catch {
    return path;
  }
}

/** What stands in a place. A number in JSON stays one: its point is one of
 * decimals, whatever the texts beside it mean with a point. */
export type Found = string | number;
const textIn = (found: Found): string => String(found).trim();
const isThere = (found: Found): boolean => textIn(found) !== '';

/** A field of an item. `undefined`: it has none with this name. */
export interface Field {
  own?: Found | undefined;
  /** The columns that can be meant too, such as `Klant` for `Customer`. */
  others?: readonly { column: string; found: Found }[];
}
export type FieldOf = (path: string) => Field;

/** Everything that can be the value. */
export function placesIn(item: Found, from: Place, fieldOf: FieldOf): Found[] {
  const text = String(item);
  const line = (number = 1): string => nth(linesOf(text), number) ?? '';
  const one = (): string | undefined => {
    switch (from.place) {
      case 'after':
      case 'field':
        return undefined;
      case 'part': {
        const own = line(from.line);
        return own === '' ? undefined : nth(partsOf(own, from.by ?? ','), from.number);
      }
      case 'between':
        return between(text, from.after ?? '', from.before ?? '');
      case 'word':
        return nth(wordsOf(line(from.line)), from.number);
      case 'line':
        return tidy(line(from.number));
      case 'all':
        return text.trim();
    }
  };
  // The whole item can be a number.
  const typed = (found: string): Found =>
    typeof item === 'number' && found === text ? item : found;
  if (from.place === 'after') return after(text, from.text).map(typed);
  if (from.place === 'field') {
    const { own, others = [] } = fieldOf(from.path);
    // Two that differ are not clear.
    const all = own === undefined ? others.map(({ found }) => found) : [own];
    return all
      .filter(isThere)
      .map((found) => (typeof found === 'number' ? found : found.trim()));
  }
  const found = one();
  return found === undefined || found === '' ? [] : [typed(found)];
}

// -- Shapes --------------------------------------------------------------------

/** One form of a value, or why it has none. `''`: it is something else. */
type Form = { form: string | null } | { why: string };

export function plainForm(shape: Shape, item: Found, style: ValueStyle = {}): Form {
  const text = String(item);
  const amountIn = (): ReturnType<typeof readAmount> => {
    if (typeof item === 'string') return readAmount(item, style);
    const amount = plainDecimal(text);
    return { value: amount === null ? null : { amount, currencies: [] } };
  };
  if (shape === 'text') return { form: null };
  if (shape === 'number') {
    const found = amountIn();
    if ('unclear' in found)
      return { why: found.unclear.may.length > 0 ? found.unclear.why : '' };
    return found.value === null
      ? { why: '' }
      : { form: decimalText(unmistaken(found.value.amount)) };
  }
  if (shape === 'money') {
    const found = amountIn();
    if ('unclear' in found)
      return { why: found.unclear.may.length > 0 ? found.unclear.why : '' };
    if (found.value === null) return { why: '' };
    const { amount, currencies } = found.value;
    return { form: plainMoney({ amount: unmistaken(amount), currencies }) };
  }
  if (shape === 'currency') {
    const name = shownCurrency(currenciesOf(text));
    return name === '' ? { why: '' } : { form: name };
  }
  if (shape === 'done') {
    const done = readDone(text, style);
    return done === null ? { why: '' } : { form: done ? 'yes' : 'no' };
  }
  const shown = onlyValue(text);
  if (shape === 'time')
    return shown?.kind === 'time' ? { form: shown.text } : { why: '' };
  const found = readDate(text, style);
  if ('unclear' in found && found.unclear.may.length > 0)
    return { why: found.unclear.why };
  if ('value' in found && found.value !== null) return { form: found.value };
  return { why: shown?.kind === 'date' ? `${quoted(text)} has no year.` : '' };
}

/** Whether a text has a shape, also when nobody can tell which value it is. */
export function fitsShape(shape: Shape, found: Found, style: ValueStyle = {}): boolean {
  const form = plainForm(shape, found, style);
  return 'form' in form || form.why !== '';
}

function written(
  pick: Pick,
  found: Found,
  style: ValueStyle,
): { text: string } | { why: string } {
  const text = String(found);
  if (pick.shape === 'done' && pick.known?.some((word) => alike(word) === alike(text)))
    return { text: 'yes' };
  const form = plainForm(pick.shape ?? 'text', found, style);
  if ('why' in form && form.why === '') return form;
  if (pick.shape === 'done') return 'why' in form ? form : { text: form.form ?? '' };
  switch (pick.write ?? 'asIs') {
    case 'asIs':
      return { text };
    case 'small':
      return { text: text.toLowerCase() };
    case 'large':
      return { text: text.toUpperCase() };
    case 'capital': {
      const [first = '', ...rest] = Array.from(text);
      return { text: first.toUpperCase() + rest.join('') };
    }
    case 'plain':
      return 'why' in form ? form : { text: form.form ?? text };
  }
}

/** The value, or what is wrong with it. */
export function settlePick(
  pick: Pick,
  found: readonly Found[],
  style: ValueStyle = {},
): { text: string } | { problem: string } {
  const name = quoted(pick.name);
  const fits = new Map<string, string>();
  let odd: string | null = null;
  for (const item of found) {
    const one = written(pick, item, style);
    if ('text' in one) {
      if (!fits.has(alike(one.text))) fits.set(alike(one.text), one.text);
    } else
      odd ??= `${name} is not clear: ${one.why === '' ? `${quoted(String(item))}.` : one.why}`;
  }
  const [first, second] = [...fits];
  if (first === undefined) {
    if (odd !== null) return { problem: odd };
    if (pick.shape === 'done') return { text: 'no' };
    return pick.optional === true ? { text: '' } : { problem: `${name} is missing.` };
  }
  if (second !== undefined)
    return {
      problem: `${name} is there more than once: ${quoted(first[1])} and ${quoted(second[1])}.`,
    };
  // Of two columns, both count. In a text, a name can stand there by chance.
  if (
    odd !== null &&
    pick.from.place === 'field' &&
    !(pick.shape === 'done' && first[1] === 'yes')
  )
    return { problem: odd };
  if ((pick.known ?? []).length === 0 || pick.shape === 'done') return { text: first[1] };
  // As the settings write it: a condition compares every sign.
  const known = pick.known?.find((one) => alike(one) === first[0]);
  return known === undefined
    ? { problem: `${name} has a new value: ${quoted(first[1])}.` }
    : { text: known };
}

export interface Picked {
  values: [name: string, text: string][];
  problems: string[];
}

/** The first words in a row that nobody expects. */
function moreThan(text: string, known: Set<string>): string {
  const more: string[] = [];
  for (const word of wordsOf(text)) {
    if (!known.has(alike(word))) more.push(word);
    else if (more.length > 0) break;
    if (more.length === MAX_MORE) break;
  }
  return more.join(' ');
}

/** The amounts of an item get the currency that a field beside them names. */
function nameCurrency(picked: { pick: Pick; text: string }[], problems: string[]): void {
  const named = picked.filter(
    ({ pick, text }) => pick.shape === 'currency' && text !== '',
  );
  const [beside] = named;
  if (beside === undefined || named.length > 1) return;
  const may = currenciesOf(beside.text);
  if (may.length === 0) return;
  for (const one of picked) {
    if (one.pick.shape !== 'money' || one.pick.write !== 'plain') continue;
    const money = moneyOfPlain(one.text);
    if (money === null) continue;
    const currencies =
      money.currencies.length === 0
        ? may
        : money.currencies.filter((name) => may.includes(name));
    if (currencies.length === 0)
      problems.push(
        `${quoted(one.pick.name)} and ${quoted(beside.pick.name)} name two currencies: ${quoted(one.text)} and ${quoted(beside.text)}.`,
      );
    else one.text = plainMoney({ ...money, currencies });
  }
}

/** The field that has to be there and is not. An empty one is there. */
function goneFrom(pick: Pick, fieldOf: FieldOf | undefined): string | null {
  if (pick.from.place !== 'field') return null;
  const { path } = pick.from;
  const { own, others = [] } = fieldOf?.(path) ?? {};
  const isHere = own !== undefined || others.length > 0;
  return (pick.expected === true || pick.optional !== true) && !isHere
    ? `${quoted(pick.name)} is missing: nothing here is called ${quoted(plainPath(path))}.`
    : null;
}

/**
 * What a table without rows says about the values: no row can tell that its
 * column is gone. Mirrors Rust `pick::check_names`.
 */
export const missingNames = (picks: Picks, fieldOf: FieldOf): string =>
  picks.values
    .map((pick) => goneFrom(pick, fieldOf))
    .filter((problem) => problem !== null)
    .join(' ');

/** Another column says something else than the own one: that one is empty, or it
 * says that nothing is done yet. Nobody can tell which one counts. */
function elsewhere(
  pick: Pick,
  style: ValueStyle,
  fieldOf: FieldOf | undefined,
): string | null {
  if (pick.from.place !== 'field') return null;
  const { own, others = [] } = fieldOf?.(pick.from.path) ?? {};
  if (own === undefined) return null;
  const isEmpty = !isThere(own);
  const says = (found: Found): string | null => {
    const one = settlePick(pick, [textIn(found)], style);
    return 'text' in one ? one.text : null;
  };
  const filled = others.filter(({ found }) => isThere(found));
  let other = isEmpty ? filled[0] : undefined;
  if (pick.shape === 'done') {
    if (!isEmpty && says(own) !== 'no') return null;
    // An empty cell already says no. Another word than that does not.
    other =
      filled.find(({ found }) => says(found) === 'yes') ??
      (isEmpty ? filled.find(({ found }) => says(found) !== 'no') : undefined);
  }
  if (other === undefined) return null;
  const [name, shown] = [quoted(pick.name), quoted(textIn(other.found))];
  return isEmpty
    ? `${name} is not clear: ${quoted(plainPath(pick.from.path))} is empty, and ${quoted(other.column)} is ${shown}.`
    : `${name} is there more than once: ${quoted(textIn(own))} and ${shown}.`;
}

/** The values of one item, and what is wrong with them. */
export function pickValues(
  item: Found,
  picks: Picks,
  /** Reads a field, when the item is a record. */
  fieldOf?: FieldOf,
): Picked {
  const picked: Picked = { values: [], problems: [] };
  const known = new Set<string>();
  const own: { pick: Pick; text: string }[] = [];
  for (const pick of picks.values) {
    const gone = goneFrom(pick, fieldOf);
    if (gone !== null) {
      // A column that has another name now says nothing about its values.
      picked.problems.push(gone);
      own.push({ pick, text: '' });
      continue;
    }
    const other = elsewhere(pick, picks, fieldOf);
    if (other !== null) {
      picked.problems.push(other);
      own.push({ pick, text: '' });
      continue;
    }
    const found = placesIn(item, pick.from, fieldOf ?? (() => ({})));
    for (const word of found.flatMap((one) => wordsOf(String(one))))
      known.add(alike(word));
    const one = settlePick(pick, found, picks);
    if ('problem' in one) picked.problems.push(one.problem);
    own.push({ pick, text: 'text' in one ? one.text : '' });
  }
  nameCurrency(own, picked.problems);
  for (const { pick, text: found } of own) {
    const value = found === '' ? '' : (pick.lead ?? '') + found;
    picked.values.push([
      pick.name.trim(),
      Array.from(value).slice(0, MAX_VALUE).join(''),
    ]);
  }
  if (picks.usual !== undefined && fieldOf === undefined) {
    for (const word of picks.usual) known.add(alike(word));
    const more = moreThan(String(item), known);
    if (more !== '') picked.problems.push(`There is more in the text: ${quoted(more)}.`);
  }
  return picked;
}

/** What is missing in the settings. Mirrors Rust `pick::problems`. */
export function pickProblems(
  picks: Picks,
  pathProblem: (path: string) => string | null,
): string[] {
  const found: string[] = [];
  if (picks.values.length === 0) found.push('add at least one value.');
  if (picks.values.length > MAX_PICKS)
    found.push(`pick at most ${String(MAX_PICKS)} values.`);
  const names: string[] = [];
  for (const { name: raw, from } of picks.values) {
    const name = raw.trim();
    if (name === '') {
      found.push('name each value.');
      continue;
    }
    const shown = quoted(name);
    if (name === PROBLEMS || name === ITEM_TEXT || names.includes(name))
      found.push(`the name ${shown} is taken.`);
    else if (/[.{}[\]\n]/.test(name) || Array.from(name).length > 60)
      found.push(`${shown} cannot be a name. Use letters and numbers.`);
    names.push(name);
    if (isNowhere(from)) found.push(`say where ${shown} stands.`);
    if (from.place === 'field') {
      const problem = pathProblem(from.path);
      if (problem !== null) found.push(problem);
    }
  }
  return found;
}

function isNowhere(from: Place): boolean {
  switch (from.place) {
    case 'after':
      return from.text.trim() === '';
    case 'field':
      return from.path.trim() === '';
    case 'part':
      return from.number === 0 || from.line === 0 || from.by === '';
    case 'between':
      return (from.after ?? '') === '' && (from.before ?? '') === '';
    case 'word':
      return from.number === 0 || from.line === 0;
    case 'line':
      return from.number === 0;
    case 'all':
      return false;
  }
}
