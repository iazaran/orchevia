/**
 * Reading single values that people and documents write: amounts, whole
 * numbers, currencies, dates, yes or no. Nothing is guessed. TypeScript twin of
 * `crates/core/src/values.rs`; `src/test/values.json` pins both.
 */

import { INVISIBLE } from './watch';

export type ValueKind = 'text' | 'whole' | 'amount' | 'currency' | 'date' | 'yesNo';
export type Decimals = 'unknown' | 'comma' | 'point';
export type DayOrder = 'unknown' | 'dayFirst' | 'monthFirst';

/** What is known about the way in which the source writes its values. */
export interface ValueStyle {
  decimals?: Decimals;
  dates?: DayOrder;
}

/** An exact decimal: its digits, and how many of them stand behind the point. */
export interface Decimal {
  units: bigint;
  places: number;
}

export type Value =
  | { kind: 'text' | 'currency' | 'date'; text: string }
  | { kind: 'whole' | 'amount'; number: Decimal }
  | { kind: 'yesNo'; yes: boolean };

/** Why a value cannot be read, and everything that it can mean. */
export interface Unclear {
  why: string;
  may: string[];
}

/** `null`: there is no value. It is never taken for zero. */
export type Found<T> = { value: T | null } | { unclear: Unclear };

const unclear = (why: string, may: string[] = []): { unclear: Unclear } => ({
  unclear: { why, may },
});
const MISSING = { value: null };

const MAX_DIGITS = 24;
const MAX_PLACES = 10;

function decimal(negative: boolean, whole: string, part: string): Decimal | null {
  const digits = whole + part;
  if (!/^[0-9]+$/.test(digits) || digits.length > MAX_DIGITS || part.length > MAX_PLACES)
    return null;
  const units = BigInt(digits);
  return { units: negative ? -units : units, places: part.length };
}

/** A number as programs write it, such as `-1250.50`. */
export function plainDecimal(text: string): Decimal | null {
  const [, minus = '', whole = '', part = ''] =
    /^(-?)([0-9]+)(?:\.([0-9]+))?$/.exec(text.trim()) ?? [];
  return whole === '' ? null : decimal(minus !== '', whole, part);
}

const atPlaces = (one: Decimal, places: number): bigint =>
  one.units * 10n ** BigInt(places - one.places);

export function compareDecimals(a: Decimal, b: Decimal): number {
  const places = Math.max(a.places, b.places);
  const difference = atPlaces(a, places) - atPlaces(b, places);
  return difference < 0n ? -1 : difference > 0n ? 1 : 0;
}

export function sumOf(a: Decimal, b: Decimal): Decimal {
  const places = Math.max(a.places, b.places);
  return { units: atPlaces(a, places) + atPlaces(b, places), places };
}

/** Rounded to the nearest whole, a half away from zero. */
function divided(units: bigint, by: bigint): bigint {
  const rest = units % by;
  const up = (rest < 0n ? -rest : rest) * 2n >= by;
  return units / by + (up ? (units < 0n ? -1n : 1n) : 0n);
}

/** With exactly this many decimals: `5` is `5.00`. */
export function withPlaces(one: Decimal, places: number): Decimal {
  return places >= one.places
    ? { units: atPlaces(one, places), places }
    : { units: divided(one.units, 10n ** BigInt(one.places - places)), places };
}

/** The product. What stands behind its tenth decimal is rounded. `null`: it has
 * too many digits. */
export function productOf(a: Decimal, b: Decimal): Decimal | null {
  const units = a.units * b.units;
  const size = (number: bigint): bigint => (number < 0n ? -number : number);
  if (size(units) >= 2n ** 127n) return null;
  const all = { units, places: a.places + b.places };
  const short = all.places > MAX_PLACES ? withPlaces(all, MAX_PLACES) : all;
  return size(short.units) < 10n ** 28n ? short : null;
}

/** `1.234` gets one more zero (`Decimal::unmistaken`): in a later step nobody
 * could tell it from the 1234 of a table that writes points between thousands. */
export function unmistaken(one: Decimal): Decimal {
  const whole = (one.units < 0n ? -one.units : one.units) / 1000n;
  return one.places === 3 && whole >= 1n && whole < 1000n ? withPlaces(one, 4) : one;
}

export function decimalText({ units, places }: Decimal): string {
  const digits = String(units < 0n ? -units : units).padStart(places + 1, '0');
  const whole = digits.slice(0, digits.length - places);
  const part = digits.slice(digits.length - places);
  return `${units < 0n ? '-' : ''}${whole}${part === '' ? '' : `.${part}`}`;
}

/** The same with a comma, for a table that writes its amounts so. */
export const withComma = (one: Decimal): string => decimalText(one).replace('.', ',');

function asWhole(one: Decimal): Decimal | null {
  const unit = 10n ** BigInt(one.places);
  return one.units % unit === 0n ? { units: one.units / unit, places: 0 } : null;
}

export function valueText(value: Value): string {
  if ('number' in value) return decimalText(value.number);
  return 'yes' in value ? (value.yes ? 'yes' : 'no') : value.text;
}

/** The same for two values that say the same. */
export function valueKey(value: Value): string {
  if (value.kind === 'text') return alike(value.text);
  const text = valueText(value);
  return 'number' in value && text.includes('.') ? text.replace(/\.?0+$/, '') : text;
}

export const sameValue = (a: Value, b: Value): boolean =>
  a.kind === b.kind &&
  ('number' in a && 'number' in b
    ? compareDecimals(a.number, b.number) === 0
    : valueKey(a) === valueKey(b));

/** Signs that change nothing that is read. */
const HIDDEN = new RegExp(`(?![\\s\\u0085])(?:${INVISIBLE.source}|\\uFEFF)`, 'gu');

const oneLine = (text: string): string =>
  text
    .split(/[\p{White_Space}]+/u)
    .filter(Boolean)
    .join(' ');

/** A text without what the eye does not see: capital letters, the way in which
 * an `ü` is stored, spaces and hidden signs. */
export const alike = (text: string): string =>
  oneLine(text.replace(HIDDEN, '').normalize('NFC').toLowerCase());

const ZEROS = [0x660, 0x6f0, 0xff10];

/** Digits of other scripts, spaces, minus signs and apostrophes as they are on
 * every keyboard. */
function plainSigns(text: string): string {
  return oneLine(
    text
      .replace(HIDDEN, '')
      .replace(/[٠-٩۰-۹０-９]/g, (c) => {
        const code = c.charCodeAt(0);
        return String(
          code - (ZEROS.find((zero) => code >= zero && code < zero + 10) ?? 0),
        );
      })
      .replace(/[٫，]/g, ',')
      .replace(/[٬’‘ʼ´`]/g, "'")
      .replace(/．/g, '.')
      .replace(/[−–—‐‑－]/g, '-')
      .replace(/／/g, '/'),
  );
}

/** A value as a person reads it in a sentence. */
export function quoted(text: string): string {
  const signs = Array.from(oneLine(text));
  return signs.length > 60 ? `“${signs.slice(0, 60).join('')}…”` : `“${signs.join('')}”`;
}

const isNothing = (line: string): boolean => /^(?:|-|--|\?|n\/a)$/i.test(line);
/** The same where no name can stand: somebody can be called Null. */
const isNoValue = (line: string): boolean =>
  isNothing(line) || /^(?:null|none|unknown)$/i.test(line);

export function readValue(
  kind: ValueKind,
  text: string,
  style: ValueStyle = {},
): Found<Value> {
  const as = <T>(found: Found<T>, of: (value: T) => Value): Found<Value> =>
    'unclear' in found ? found : { value: found.value === null ? null : of(found.value) };
  switch (kind) {
    case 'text': {
      const line = oneLine(text);
      return isNothing(plainSigns(line)) ? MISSING : { value: { kind, text: line } };
    }
    case 'whole':
      return as(readWhole(text, style), (number) => ({ kind, number }));
    case 'amount':
      return as(readAmount(text, style), ({ amount }) => ({ kind, number: amount }));
    case 'currency':
      return as(readCurrency(text), (name) => ({ kind, text: name }));
    case 'date':
      return as(readDate(text, style), (day) => ({ kind, text: day }));
    case 'yesNo':
      return as(readYesNo(text), (yes) => ({ kind, yes }));
  }
}

export interface Money {
  amount: Decimal;
  /** What the text says about the currency: `$` can be several. */
  currencies: string[];
}

const CURRENCIES =
  'AED AFN ALL AMD ANG AOA ARS AUD AWG AZN BAM BBD BDT BGN BHD BIF BMD BND BOB BRL BSD BTN BWP BYN BZD CAD CDF CHF CLP CNY COP CRC CUP CVE CZK DJF DKK DOP DZD EGP ERN ETB EUR FJD FKP GBP GEL GHS GIP GMD GNF GTQ GYD HKD HNL HTG HUF IDR ILS INR IQD IRR ISK JMD JOD JPY KES KGS KHR KMF KPW KRW KWD KYD KZT LAK LBP LKR LRD LSL LYD MAD MDL MGA MKD MMK MNT MOP MRU MUR MVR MWK MXN MYR MZN NAD NGN NIO NOK NPR NZD OMR PAB PEN PGK PHP PKR PLN PYG QAR RON RSD RUB RWF SAR SBD SCR SDG SEK SGD SHP SLE SOS SRD SSP STN SYP SZL THB TJS TMT TND TOP TRY TTD TWD TZS UAH UGX USD UYU UZS VED VES VND VUV WST XAF XCD XCG XOF XPF YER ZAR ZMW ZWG'.split(
    ' ',
  );

/** Signs and words, with every currency that they can mean. */
const SIGNS: Readonly<Record<string, string>> = {
  '€': 'EUR',
  euro: 'EUR',
  euros: 'EUR',
  '£': 'GBP',
  $: 'USD CAD AUD NZD SGD HKD MXN',
  us$: 'USD',
  ca$: 'CAD',
  c$: 'CAD',
  au$: 'AUD',
  a$: 'AUD',
  nz$: 'NZD',
  s$: 'SGD',
  hk$: 'HKD',
  r$: 'BRL',
  '¥': 'JPY CNY',
  '￥': 'JPY CNY',
  元: 'CNY TWD',
  円: 'JPY',
  kr: 'SEK NOK DKK ISK',
  'kr.': 'SEK NOK DKK ISK',
  fr: 'CHF',
  'fr.': 'CHF',
  sfr: 'CHF',
  'sfr.': 'CHF',
  zł: 'PLN',
  kč: 'CZK',
  ft: 'HUF',
  '₹': 'INR',
  '₺': 'TRY',
  '₽': 'RUB',
  '₴': 'UAH',
  '₪': 'ILS',
  '₩': 'KRW',
  '₫': 'VND',
  '₸': 'KZT',
  '₾': 'GEL',
  '₼': 'AZN',
  '֏': 'AMD',
  '₦': 'NGN',
  '₱': 'PHP',
  '฿': 'THB',
};

/** Every currency that a short name, a sign or a word can mean. */
export function currenciesOf(text: string): string[] {
  const low = text.trim().toLowerCase();
  if (Object.hasOwn(SIGNS, low)) return (SIGNS[low] ?? '').split(' ');
  return CURRENCIES.filter((name) => name.toLowerCase() === low);
}

/** The short name of a currency, or the sign that can mean these. */
export function shownCurrency(may: readonly string[]): string {
  const [one = ''] = may;
  if (may.length < 2) return one;
  const names = may.join(' ');
  return Object.entries(SIGNS).find(([, all]) => all === names)?.[0] ?? '';
}

/** In one fixed form, such as `1250.50 EUR`. A sign that can mean several
 * currencies stays: `7 $`. */
export function plainMoney({ amount, currencies }: Money): string {
  const name = shownCurrency(currencies);
  return decimalText(amount) + (name === '' ? '' : ` ${name}`);
}

/** Reads what `plainMoney` writes, and plain numbers. Nothing else, so that
 * `2 cup` never becomes an amount. */
export function moneyOfPlain(text: string): Money | null {
  const [, number = '', name = ''] = /^([^ ]*)(?: (.*))?$/s.exec(text.trim()) ?? [];
  const currencies = currenciesOf(name);
  const amount = plainDecimal(number);
  return amount === null || shownCurrency(currencies) !== name
    ? null
    : { amount, currencies };
}

export const severalCurrencies = (sign: string, may: string[]): Unclear => ({
  why: `${quoted(sign)} can mean several currencies. Write the short name, such as ${may[0] ?? 'EUR'}.`,
  may,
});

export function readCurrency(text: string): Found<string> {
  const line = plainSigns(text);
  if (isNoValue(line)) return MISSING;
  const may = currenciesOf(line);
  const [one] = may;
  if (one === undefined)
    return unclear(
      `${quoted(text)} is not a currency that Orchevia knows. Write its short name, such as EUR.`,
    );
  return may.length === 1 ? { value: one } : { unclear: severalCurrencies(text, may) };
}

/** Whether a sign stands between groups of digits, as in `1,250,000`. In India
 * the groups before the last one have two digits. */
function inGroups(text: string, sign: string): boolean {
  const groups = text.split(sign);
  const last = groups.at(-1) ?? '';
  const first = groups[0] ?? '';
  const middle = groups.slice(1, -1);
  if (groups.length < 2 || !groups.every((part) => /^[0-9]+$/.test(part))) return false;
  const threes = middle.every((part) => part.length === 3) && first.length <= 3;
  const twos =
    middle.length > 0 && middle.every((part) => part.length === 2) && first.length <= 2;
  return last.length === 3 && !first.startsWith('0') && (threes || twos);
}

/** What the digits of a number with the signs between them can mean. */
function numbersOf(body: string, negative: boolean, decimals: Decimals): Decimal[] {
  const of = (whole: string, part: string): Decimal[] => {
    const found = decimal(negative, whole.replace(/[^0-9]/g, ''), part);
    return found === null ? [] : [found];
  };
  const signs = Array.from(body.matchAll(/[^0-9]/gu));
  if (signs.some(([sign]) => !".,' ".includes(sign))) return [];
  const end = signs.at(-1);
  if (end === undefined) return of(body, '');
  const [last] = end;
  const whole = body.slice(0, end.index);
  const part = body.slice(end.index + 1);
  const others = signs.slice(0, -1).map(([sign]) => sign);
  const oneSign = (sign: string): boolean => others.every((one) => one === sign);
  const asGroups = (sign: string): Decimal[] =>
    oneSign(sign) && inGroups(body, sign) ? of(body, '') : [];
  if (last === ' ' || last === "'") return asGroups(last);
  const [first] = others;
  if (first === last) return asGroups(last);
  if (first !== undefined)
    return oneSign(first) && inGroups(whole, first) ? of(whole, part) : [];
  const isDecimal = decimals === 'unknown' || (decimals === 'comma') === (last === ',');
  const isGroup = inGroups(body, last);
  return [
    ...(isGroup && (decimals === 'unknown' || !isDecimal) ? of(body, '') : []),
    ...(!isGroup || isDecimal ? of(whole === '' ? '0' : whole, part) : []),
  ];
}

interface Parts {
  negative: boolean;
  body: string;
  /** What stands around it. */
  around: string[];
}

function partsOf(line: string): Parts | null {
  const found = /[0-9](?:.*[0-9])?/s.exec(line);
  if (found === null) return null;
  const end = found.index + found[0].length;
  const start = /(?:^|[ -])[.,]$/.test(line.slice(0, found.index))
    ? found.index - 1
    : found.index;
  let before = line.slice(0, start).trim();
  let after = line.slice(end);
  let minus = 0;
  let plus = 0;
  // `120,-` and `120.--` are whole amounts, and `120,00-` is a negative one.
  if (/^[.,]-/.test(after)) after = after.replace(/^[.,]-+/, '');
  else if (after.startsWith('-')) {
    after = after.slice(1);
    minus += 1;
  }
  for (const sign of ['-', '+']) {
    if (before.startsWith(sign)) before = before.slice(1).trim();
    else if (before.endsWith(sign)) before = before.slice(0, -1).trim();
    else continue;
    if (sign === '-') minus += 1;
    else plus += 1;
  }
  // A second sign says that nobody knows what is meant.
  if (minus + plus > 1) return null;
  return {
    negative: minus === 1,
    body: line.slice(start, end),
    around: [before, after.trim()].filter((part) => part !== ''),
  };
}

/** A number that nobody can take for another one: `1.255` could be a thousand. */
function clearNumber(number: Decimal): string {
  const text = valueKey({ kind: 'amount', number });
  return text.includes('.') && decimalsOf(text) === 'unknown' ? `${text}0` : text;
}

function severalNumbers(text: string, found: readonly Decimal[]): { unclear: Unclear } {
  const may = found.map(clearNumber);
  return unclear(`${quoted(text)} can mean ${may.join(' or ')}.`, may);
}

export function readAmount(text: string, style: ValueStyle = {}): Found<Money> {
  const line = plainSigns(text);
  if (isNoValue(line)) return MISSING;
  const notOne = (): { unclear: Unclear } => unclear(`${quoted(text)} is not an amount.`);
  const found = partsOf(line);
  if (found === null) return notOne();
  let currencies: string[] | null = null;
  for (const part of found.around) {
    const all = currenciesOf(part);
    if (all.length === 0) return notOne();
    // `$ 100 USD`
    const known: string[] | null = currencies;
    const may: string[] =
      known === null ? all : all.filter((name) => known.includes(name));
    if (may.length === 0) return unclear(`${quoted(text)} names two currencies.`);
    currencies = may;
  }
  const numbers = numbersOf(found.body, found.negative, style.decimals ?? 'unknown');
  const [amount] = numbers;
  if (amount === undefined) return notOne();
  return numbers.length > 1
    ? severalNumbers(text, numbers)
    : { value: { amount, currencies: currencies ?? [] } };
}

export function readWhole(text: string, style: ValueStyle = {}): Found<Decimal> {
  const line = plainSigns(text);
  if (isNoValue(line)) return MISSING;
  const found = partsOf(line);
  const numbers =
    found === null || found.around.length > 0
      ? []
      : numbersOf(found.body, found.negative, style.decimals ?? 'unknown')
          .map(asWhole)
          .filter((one) => one !== null);
  const [one] = numbers;
  if (one === undefined) return unclear(`${quoted(text)} is not a whole number.`);
  return numbers.length > 1 ? severalNumbers(text, numbers) : { value: one };
}

/** What the way in which this amount is written tells about others beside it. */
export function decimalsOf(text: string): Decimals {
  const found = partsOf(plainSigns(text));
  if (found === null) return 'unknown';
  const numbers = numbersOf(found.body, false, 'unknown');
  const [one] = numbers;
  const last = found.body.replace(/[0-9]/g, '').at(-1);
  if (one === undefined || numbers.length > 1 || (last !== ',' && last !== '.'))
    return 'unknown';
  // `1.250.000` has points between its groups.
  return (last === ',') === one.places > 0 ? 'comma' : 'point';
}

/** Whether a word in small letters is a month in one of the languages here. */
export const isMonth = (word: string): boolean => monthOf(word) > 0;

const MONTHS = [
  'january jan januar janvier januari enero ene gennaio gen janv',
  'february feb februar février fevrier février févr fevr februari febrero febbraio',
  'march mar märz maerz mär mrz mars maart mrt marzo',
  'april apr avril avr abril abr aprile',
  'may mai mei mayo maggio mag',
  'june jun juni juin junio giugno giu',
  'july jul juli juillet juil julio luglio lug',
  'august aug août aout augustus agosto ago',
  'september sep sept septembre septiembre setiembre settembre set',
  'october oct oktober okt octobre octubre ottobre ott',
  'november nov novembre noviembre',
  'december dec dezember dez décembre decembre déc diciembre dic dicembre',
].map((names) => names.split(' '));

const MONTH_NAMES =
  'January February March April May June July August September October November December'.split(
    ' ',
  );

/** Words that a written date can have around its parts. */
const FILLERS =
  'le den der of the de del am on monday tuesday wednesday thursday friday saturday sunday montag dienstag mittwoch donnerstag freitag samstag sonntag lundi mardi mercredi jeudi vendredi samedi dimanche maandag dinsdag woensdag donderdag vrijdag zaterdag zondag el lunes martes miércoles miercoles jueves viernes sábado sabado domingo'.split(
    ' ',
  );

const monthOf = (word: string): number =>
  MONTHS.findIndex((names) => names.includes(word)) + 1;

/** `2026-12-10`, when there is such a day. */
function dayOf(year: number, month: number, day: number): string | null {
  const date = new Date(Date.UTC(year, month - 1, day));
  return year >= 1800 &&
    year <= 2199 &&
    date.getUTCMonth() === month - 1 &&
    date.getUTCDate() === day
    ? date.toISOString().slice(0, 10)
    : null;
}

interface Written {
  /** Every day that the numbers can mean. */
  may: string[];
  shortYear: boolean;
}

const withoutTime = (line: string): string =>
  line.replace(/,*[T ][0-9]{1,2}:[0-9].*$/s, '');

function written(text: string, order: DayOrder): Written | null {
  const line = withoutTime(text);
  const one = (
    year: number,
    month: number,
    day: number,
    shortYear = false,
  ): Written | null => {
    const found = dayOf(year, month, day);
    return found === null ? null : { may: [found], shortYear };
  };
  const plain =
    /^([0-9]{4})([0-9]{2})([0-9]{2})$/.exec(line) ??
    /^([0-9]{4}) ?年 ?([0-9]{1,2}) ?月 ?([0-9]{1,2}) ?[日号]?$/.exec(line) ??
    /^([0-9]{4}) ?(?:[.] ?([0-9]{1,2}) ?[.]|[/] ?([0-9]{1,2}) ?[/]|- ?([0-9]{1,2}) ?-) ?([0-9]{1,2})$/.exec(
      line,
    );
  if (plain !== null) {
    const [year, month, day] = plain.slice(1).filter(Boolean);
    return one(Number(year), Number(month), Number(day));
  }
  const numbers =
    /^([0-9]{1,2}) ?([./-]) ?([0-9]{1,2}) ?([./-]) ?([0-9]{2}|[0-9]{4})$/.exec(line);
  if (numbers !== null && numbers[2] === numbers[4]) {
    const [, first, sign, second, , end = ''] = numbers;
    const shortYear = end.length === 2;
    const year = Number(end) + (shortYear ? 2000 : 0);
    const dayFirst = dayOf(year, Number(second), Number(first));
    const monthFirst = dayOf(year, Number(first), Number(second));
    // Nobody writes the month first with points.
    const may =
      sign === '.' || (order === 'dayFirst' && dayFirst !== null)
        ? [dayFirst]
        : order === 'monthFirst' && monthFirst !== null
          ? [monthFirst]
          : [dayFirst, monthFirst];
    const days = [...new Set(may.filter((day) => day !== null))];
    return days.length === 0 ? null : { may: days, shortYear };
  }
  // `10. Dezember 2026`, `December 10th, 2026`, `le 1er décembre 2026`.
  const words = line
    .toLowerCase()
    .split(/[ ,./-]/)
    .filter((word) => word !== '' && !FILLERS.includes(word));
  const [a = '', b = '', c = ''] = words;
  if (words.length !== 3) return null;
  const named: [number, string, string] =
    monthOf(b) > 0
      ? a.length === 4
        ? [monthOf(b), c, a]
        : [monthOf(b), a, c]
      : [monthOf(a), b, c];
  const [month, date, year] = named;
  const day = /^([0-9]{1,2})(?:st|nd|rd|th|er|e|º)?$/.exec(date)?.[1];
  if (month === 0 || day === undefined || !/^(?:[0-9]{2}|[0-9]{4})$/.test(year))
    return null;
  const shortYear = year.length === 2;
  return one(Number(year) + (shortYear ? 2000 : 0), month, Number(day), shortYear);
}

/** `10 December 2026` */
const inWords = (day: string): string =>
  `${String(Number(day.slice(8)))} ${MONTH_NAMES[Number(day.slice(5, 7)) - 1] ?? ''} ${day.slice(0, 4)}`;

/** The day as `2026-12-10`. */
export function readDate(text: string, style: ValueStyle = {}): Found<string> {
  const line = plainSigns(text);
  if (isNoValue(line)) return MISSING;
  const found = written(line, style.dates ?? 'unknown');
  if (found === null)
    return unclear(
      `${quoted(text)} is not a date that Orchevia can read. Write it such as 2026-12-31.`,
    );
  const { may, shortYear } = found;
  if (shortYear) return unclear(`The year of ${quoted(text)} has only two digits.`, may);
  const [day] = may;
  return may.length === 1 && day !== undefined
    ? { value: day }
    : unclear(`${quoted(text)} can mean ${may.map(inWords).join(' or ')}.`, may);
}

/** In `25/12/2026` the day stands first. */
export function dayOrderOf(text: string): DayOrder {
  const line = withoutTime(plainSigns(text));
  const [, a, b] = /^([0-9]{1,2}) ?[/-] ?([0-9]{1,2}) ?[/-] ?[0-9]{4}$/.exec(line) ?? [];
  if (a === undefined || b === undefined || written(line, 'unknown')?.may.length !== 1)
    return 'unknown';
  return Number(a) > 12 ? 'dayFirst' : Number(b) > 12 ? 'monthFirst' : 'unknown';
}

export function readYesNo(text: string): Found<boolean> {
  const line = plainSigns(text).toLowerCase();
  if (isNoValue(line)) return MISSING;
  if (/^(?:yes|y|true|1|ja|oui|si|sí|sì|waar|wahr|vrai|verdadero)$/.test(line))
    return { value: true };
  if (/^(?:no|n|false|0|nein|nee|non|onwaar|falsch|faux|falso)$/.test(line))
    return { value: false };
  return unclear(`${quoted(text)} is neither yes nor no.`, ['yes', 'no']);
}

/** Words for something that still has to happen. */
const OPEN = new Set([
  ...[
    'open',
    'unpaid',
    'outstanding',
    'pending',
    'waiting',
    'overdue',
    'late',
    'not yet',
  ],
  ...['openstaand', 'onbetaald', 'wachtend', 'te laat', 'nog niet', 'ouvert', 'ouverte'],
  ...['impayé', 'impayée', 'en attente', 'en retard', 'pas encore', 'offen', 'unbezahlt'],
  ...['ausstehend', 'überfällig', 'wartend', 'noch nicht', 'abierto', 'abierta'],
  ...['pendiente', 'impagado', 'impagada', 'todavía no'],
]);

/** Whether something is done: a yes, a tick or the date on which it was. `null`:
 * the text says something else. */
export function readDone(text: string, style: ValueStyle = {}): boolean | null {
  const line = plainSigns(text).toLowerCase();
  if (isNoValue(line) || OPEN.has(line)) return false;
  if (/^(?:x|✓|✔|✔\uFE0F|✅|ok)$/u.test(line)) return true;
  const answer = readYesNo(text);
  if ('value' in answer && answer.value !== null) return answer.value;
  const day = readDate(text, style);
  const isDay = 'value' in day ? day.value !== null : day.unclear.may.length > 0;
  return isDay ? true : null;
}
