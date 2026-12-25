/**
 * What a Change data step works out for the rows of a table: the days until a
 * date, a number out of two others, and the entry of another list that belongs
 * to a row. TypeScript twin of `crates/core/src/rows.rs`;
 * `src/test/data-change.json` pins both.
 */
import {
  alike,
  compareDecimals,
  moneyOfPlain,
  plainMoney,
  productOf,
  quoted,
  sumOf,
  unmistaken,
  withPlaces,
  type Money,
} from './values';

/** `sure`, `unclear` or `none`, for each row that was compared. */
export const MATCH = 'match';
/** Why it is not sure. Empty when it is. */
export const WHY = 'why';
export const MAX_DECIMALS = 6;
export const MAX_PAIRS = 5;
const MAX_COMPARED = 4_000_000;
const MAX_NAMED = 3;
/** A shorter number stands in every second text by chance. */
const MIN_INSIDE = 3;

export type How = 'plus' | 'minus' | 'times';
/** When two fields fit: the same text, the same number in the same currency, the
 * own value inside of the other one, or the other way round. */
export type Fit = 'same' | 'amount' | 'inside' | 'has';

export interface Pair {
  own: string;
  other: string;
  how?: Fit;
}

/** The other list, and what has to fit. */
export interface Match {
  with: string;
  read?: 'auto' | 'json' | 'csv' | 'lines' | 'text';
  pairs: Pair[];
  /** Fields of the entry that a row gets when it is sure. */
  take?: { from: string; to?: string }[];
}

const DAY = /^([0-9]{4})-([0-9]{2})-([0-9]{2})$/;

/** The number of a day, or null when the text is no date such as 2026-12-24. */
function dayNumber(text: string): number | null {
  const [, year, month, date] = DAY.exec(text.trim()) ?? [];
  if (year === undefined || month === undefined || date === undefined) return null;
  const day = new Date(0);
  day.setUTCFullYear(Number(year), Number(month) - 1, Number(date));
  return day.toISOString().slice(0, 10) === `${year}-${month}-${date}`
    ? day.getTime() / 86_400_000
    : null;
}

/** The days from the day of the run until a date, or since it. */
export function daysBetween(today: string, found: string, since: boolean): number | '' {
  const now = dayNumber(today);
  if (now === null) throw new Error('the day of the run is not known.');
  const date = dayNumber(found);
  if (date === null) return '';
  // Never a minus zero.
  return since ? now - date : date - now;
}

const DIGITS = 'a number has too many digits.';

const sameCurrency = (a: Money, b: Money): boolean =>
  a.currencies.join(' ') === b.currencies.join(' ');

/** With this many decimals, or as many as it has. */
const written = (money: Money, places: number | undefined): string =>
  plainMoney({
    ...money,
    amount: unmistaken(
      places === undefined ? money.amount : withPlaces(money.amount, places),
    ),
  });

/** One number out of two, exact. Nothing when one of them is none, and nothing
 * for two currencies. An amount keeps its currency: `2 × 10 EUR`. */
export function calculated(
  left: string,
  how: How,
  right: string,
  places?: number,
): string {
  const [a, b] = [moneyOfPlain(left), moneyOfPlain(right)];
  if (a === null || b === null) return '';
  const { currencies } = a.currencies.length === 0 ? b : a;
  if (
    how === 'times'
      ? a.currencies.length > 0 && b.currencies.length > 0
      : !sameCurrency(a, b)
  )
    return '';
  const amount =
    how === 'times'
      ? productOf(a.amount, b.amount)
      : sumOf(
          a.amount,
          how === 'minus' ? { ...b.amount, units: -b.amount.units } : b.amount,
        );
  if (amount === null) throw new Error(DIGITS);
  return written({ amount, currencies }, places);
}

/** The exact sum. A value that is no number is an error. Each currency has its
 * own sum: `25.00 EUR + 30.00 USD`. */
export function exactSum(texts: string[], places: number): string {
  const all: Money[] = [];
  for (const text of texts) {
    if (text.trim() === '') continue;
    const money = moneyOfPlain(text);
    if (money === null)
      throw new Error(`'${Array.from(text).slice(0, 40).join('')}' is not a number.`);
    const same = all.find((one) => sameCurrency(one, money));
    if (same === undefined) all.push(money);
    else same.amount = sumOf(same.amount, money.amount);
  }
  if (all.length === 0) all.push({ amount: { units: 0n, places: 0 }, currencies: [] });
  return all.map((money) => written(money, places)).join(' + ');
}

// -- Another list --------------------------------------------------------------

interface Side {
  text: string;
  money: Money | null;
}
const sideOf = (text: string): Side => ({
  text: alike(text),
  money: moneyOfPlain(text),
});

const SIGN = /[\p{Alphabetic}\p{N}]/u;
const lastSign = (text: string): string => Array.from(text.slice(-2)).at(-1) ?? '';
const firstSign = (text: string): string => Array.from(text.slice(0, 2))[0] ?? '';

/** Whether a text has another one as whole words: `INV-20` is not in `INV-204`. */
function has(text: string, inside: string): boolean {
  if (Array.from(inside).filter((c) => SIGN.test(c)).length < MIN_INSIDE) return false;
  const joined = (a: string, b: string): boolean => SIGN.test(a) && SIGN.test(b);
  for (
    let at = text.indexOf(inside);
    at >= 0;
    at = text.indexOf(inside, at + inside.length)
  ) {
    const before = lastSign(text.slice(0, at));
    const after = firstSign(text.slice(at + inside.length));
    if (!joined(before, firstSign(inside)) && !joined(lastSign(inside), after))
      return true;
  }
  return false;
}

/** `currency`: the same number, and nobody can tell whether it is the same
 * currency. */
function sameAmount(own: Money | null, other: Money | null): boolean | 'currency' {
  if (own === null || other === null) return false;
  if (compareDecimals(own.amount, other.amount) !== 0) return false;
  if (sameCurrency(own, other)) return true;
  const open = own.currencies.length === 0 || other.currencies.length === 0;
  return open || own.currencies.some((one) => other.currencies.includes(one))
    ? 'currency'
    : false;
}

function fits(how: Fit, own: Side, other: Side): boolean | 'currency' {
  switch (how) {
    case 'same':
      return own.text !== '' && own.text === other.text;
    case 'amount':
      return sameAmount(own.money, other.money);
    case 'inside':
      return has(other.text, own.text);
    case 'has':
      return has(own.text, other.text);
  }
}

/** What a row found: the entry, when it is sure, and otherwise why it is not. */
export interface Matched {
  entry: number | null;
  match: 'sure' | 'unclear' | 'none';
  why: string;
}

/** `own` and `others`: for each row the texts of the fields that are compared.
 * `problems`: what a step before says is wrong with a row, see `pick.ts`. */
export function matchRows(
  own: string[][],
  others: string[][],
  pairs: Pair[],
  problems: { own: string[]; others: string[] } = { own: [], others: [] },
): Matched[] {
  if (own.length * others.length > MAX_COMPARED)
    throw new Error('the two lists are too long to compare. Keep fewer items before.');
  const howOf = (at: number): Fit => pairs[at]?.how ?? 'same';
  const theirs = others.map((row) => row.map(sideOf));
  const found = own.map((row) => {
    const sides = row.map(sideOf);
    const whole: number[] = [];
    const unsure = new Set<number>();
    const part: { at: number; fit: number[] }[] = [];
    theirs.forEach((other, at) => {
      const fit = pairs.flatMap((_, pair) => {
        const [a, b] = [sides[pair], other[pair]];
        const fit = a !== undefined && b !== undefined && fits(howOf(pair), a, b);
        if (fit === 'currency') unsure.add(at);
        return fit === false ? [] : [pair];
      });
      if (fit.length === pairs.length) whole.push(at);
      else if (fit.length > 0) part.push({ at, fit });
    });
    // The same amount says less than the same name.
    const words = (fit: number[]): number =>
      fit.filter((pair) => howOf(pair) !== 'amount').length;
    part.sort((a, b) => words(b.fit) - words(a.fit) || b.fit.length - a.fit.length);
    return { whole, part, unsure };
  });
  const taken = new Map<number, number>();
  for (const { whole } of found)
    if (whole.length === 1 && whole[0] !== undefined)
      taken.set(whole[0], (taken.get(whole[0]) ?? 0) + 1);
  const naming = Math.max(
    0,
    pairs.findIndex(({ how }) => how !== 'amount'),
  );
  const shown = (at: number): string => quoted(others[at]?.[naming] ?? '');
  const named = (all: string[]): string => {
    const first = all.slice(0, MAX_NAMED).join(', ');
    return all.length > MAX_NAMED
      ? `${first} and ${String(all.length - MAX_NAMED)} more`
      : first;
  };
  return found.map(({ whole, part, unsure }, row): Matched => {
    const [first] = whole;
    const unclear = (why: string): Matched => ({ entry: null, match: 'unclear', why });
    const odd = problems.own[row] ?? '';
    if (odd !== '') return unclear(`This one is not clear itself: ${odd}`);
    const theirs = problems.others[first ?? -1] ?? '';
    if (first !== undefined && whole.length === 1 && theirs !== '')
      return unclear(`${shown(first)} fits, but it is not clear itself: ${theirs}`);
    if (first !== undefined && whole.length === 1 && unsure.has(first))
      return unclear(
        `${shown(first)} fits, but it is not clear whether the currency is the same.`,
      );
    if (first !== undefined && whole.length === 1)
      return taken.get(first) === 1
        ? { entry: first, match: 'sure', why: '' }
        : unclear(`Another row fits ${shown(first)} too.`);
    if (whole.length > 1)
      return unclear(`More than one fits: ${named(whole.map(shown))}.`);
    if (part.length === 0) return { entry: null, match: 'none', why: 'Nothing fits.' };
    const each = part.map(
      ({ at, fit }) =>
        `${shown(at)} (${fit.map((pair) => pairs[pair]?.own.trim() ?? '').join(', ')})`,
    );
    return unclear(`Only a part fits: ${named(each)}.`);
  });
}

// -- Settings ------------------------------------------------------------------

/** Why a new field cannot have a name. */
export function fieldNameProblem(raw: string): string | null {
  const name = raw.trim();
  if (name === '') return 'name the new field.';
  return /[.{}[\]\n]/.test(name) || Array.from(name).length > 60
    ? `${quoted(name)} cannot be a name. Use letters and numbers.`
    : null;
}

/** What is missing in the settings. Mirrors Rust `rows::problems`. */
export function matchProblems(how: Match): string[] {
  const found: string[] = [];
  if (how.with.trim() === '') found.push('choose the other list.');
  if (
    how.pairs.length === 0 ||
    how.pairs.some(({ own, other }) => own.trim() === '' || other.trim() === '')
  )
    found.push('say which fields have to fit.');
  if (how.pairs.length > MAX_PAIRS)
    found.push(`compare at most ${String(MAX_PAIRS)} fields.`);
  if ((how.take ?? []).some(({ from }) => from.trim() === ''))
    found.push('name each field to take.');
  return found;
}
