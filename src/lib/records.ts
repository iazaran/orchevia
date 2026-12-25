/**
 * Records in a table: what an entry says, and whether it is new, already there,
 * changed, incomplete, unclear or unusual. Twin of `crates/core/src/records.rs`;
 * `src/test/records.json` pins both.
 */

import { cellSign, cellsOf, hasContent } from './data-change';
import {
  cellOf,
  changedLine,
  columnsOf,
  lineOf,
  openTable,
  tableName,
  type RecordTable,
} from './record-table';
import { ofSupplier } from './supplier-columns';
import { columnKey, csvLine, noFormula } from './table-file';
import {
  alike,
  compareDecimals,
  dayOrderOf,
  decimalsOf,
  decimalText,
  plainDecimal,
  quoted,
  readAmount,
  readValue,
  sameValue,
  severalCurrencies,
  valueKey,
  valueText,
  withComma,
  type DayOrder,
  type Decimals,
  type Value,
  type ValueKind,
  type ValueStyle,
} from './values';

export const MAX_FIELDS = 50;
export const MAX_ENTRIES = 1_000;
/** Places in a text where JSON could begin and did not. */
const MAX_TRIES = 200;
/** Stands before a number of JSON, whose point is always in front of decimals. No text
 * has this sign: it belongs to no script. */
const NUMBER = '\uE0CE';
/** A list of sentences in an entry with this name says what a person should look at
 *  before the entry goes into the table. */
const TO_CHECK = 'toCheck';
const MAX_TO_CHECK = 50;

export type FieldType = ValueKind | 'source';
export const FIELD_TYPES: readonly FieldType[] = [
  'text',
  'whole',
  'amount',
  'currency',
  'date',
  'yesNo',
  'source',
];

/** A column of the table. */
export interface RecordField {
  name: string;
  type: FieldType;
  required?: boolean;
  /** Together with the other keys it tells one record from another. */
  key?: boolean;
  /** Less than this is unusual, and so is an earlier day. */
  min?: string;
  /** The same for more, or a later day. `today` is the day of the run. */
  max?: string;
}

/** What a File step keeps in its table. */
export interface RecordWork {
  fields: RecordField[];
  /** How the source writes its amounts. Unknown: an unclear one waits. */
  decimals?: Decimals;
  dates?: DayOrder;
  /** Also new entries wait for the person. */
  ask?: boolean;
}

const kindOf = (type: FieldType): ValueKind => (type === 'source' ? 'text' : type);
export const hasLimits = (type: FieldType): boolean =>
  type === 'whole' || type === 'amount' || type === 'date';

const styleFor = (work: RecordWork): ValueStyle => ({
  decimals: work.decimals ?? 'unknown',
  dates: work.dates ?? 'unknown',
});

export const fieldNames = (work: RecordWork): string[] =>
  work.fields.map((field) => field.name.trim());

/** The day of the run, in each language of the app. Mirrors `TODAY`. */
const TODAY = ['today', "aujourd'hui", 'vandaag', 'heute', 'hoy'];

/** A limit as it is typed, as a number or a day. `null`: it is neither. */
function limitOf(type: FieldType, typed: string, today: string): Value | null {
  const text = typed.trim();
  if (type !== 'date') {
    const number = plainDecimal(text);
    return number === null ? null : { kind: 'amount', number };
  }
  const isToday = TODAY.includes(text.toLowerCase().replace('’', "'"));
  const day = isToday ? today : text;
  if (!/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(day)) return null;
  const time = Date.parse(`${day}T00:00:00Z`);
  const real = !Number.isNaN(time) && new Date(time).toISOString().startsWith(day);
  return real ? { kind: 'date', text: day } : null;
}

/** What is wrong with the settings. */
export function recordProblems(work: RecordWork): string[] {
  const found: string[] = [];
  const say = (text: string): void => {
    if (found.at(-1) !== text) found.push(text);
  };
  if (work.fields.length === 0)
    return ['Add the fields of a record, such as Supplier, Number and Amount.'];
  if (work.fields.length > MAX_FIELDS) say(`Use at most ${String(MAX_FIELDS)} fields.`);
  const known: string[] = [];
  for (const field of work.fields) {
    const name = field.name.trim();
    const key = columnKey(name);
    if (key === '' || /[\n\r]/.test(name)) {
      say('Give each field a name with letters or digits, on one line.');
      continue;
    }
    if (known.includes(key)) say(`Two fields have the name “${name}”.`);
    known.push(key);
    if (field.key === true && field.type === 'source')
      say(`“${name}” says where an entry comes from, so it cannot tell records apart.`);
    if (!hasLimits(field.type)) continue;
    for (const limit of [field.min, field.max]) {
      const text = limit?.trim() ?? '';
      if (text === '' || limitOf(field.type, text, '2000-01-01') !== null) continue;
      say(
        field.type === 'date'
          ? `The limit “${text}” of “${name}” is not a date. Write it such as 2026-12-31, or today.`
          : `The limit “${text}” of “${name}” is not a number. Write it such as 10000 or 99.50.`,
      );
    }
  }
  if (!work.fields.some((field) => field.key === true))
    say(
      'Choose which fields together tell one record from another, such as Supplier and Number.',
    );
  return found;
}

// -- Entries ---------------------------------------------------------------------

/** One value of an entry as it came. */
export interface EntryPart {
  name: string;
  text: string;
  /** A list or a record stood there, and `text` is its JSON. */
  several?: boolean;
  /** It was a number of JSON, and no text. */
  number?: boolean;
}
export type Entry = EntryPart[];
/** The values that a person typed instead, by the name of the field. */
export type Typed = Readonly<Record<string, string>>;

type Json = null | boolean | string | Json[] | { [name: string]: Json };
const isRecord = (value: Json): value is Record<string, Json> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

/** The end of the JSON that begins at `start`, when its brackets close. */
function endOfJson(text: string, start: number): number | null {
  let depth = 0;
  let inside = false;
  for (let at = start; at < text.length; at++) {
    const c = text[at];
    if (inside) {
      if (c === '\\') at++;
      else if (c === '"') inside = false;
    } else if (c === '"') inside = true;
    else if (c === '{' || c === '[') depth++;
    else if (c === '}' || c === ']') {
      depth--;
      if (depth <= 0) return at + 1;
    }
  }
  return null;
}

/** JSON with its numbers as texts that start with `NUMBER`: `1.250` stays what it is, and
 * no amount goes through a binary number. `undefined`: this is no JSON. */
function parsed(json: string): Json | undefined {
  try {
    JSON.parse(json);
    const text = json.replace(/"(?:[^"\\]|\\.)*"|-?[0-9][0-9.eE+-]*/g, (part) =>
      part.startsWith('"') ? part : `"${NUMBER}${part}"`,
    );
    return JSON.parse(text) as Json;
  } catch {
    return undefined;
  }
}

/** Whether this looks like the beginning of records, and not like brackets in a sentence. */
const isLikeRecords = (rest: string): boolean => /^(?:\{\s*"|\[\s*\{\s*["}])/.test(rest);

/** Every list of records and every record in the text, also inside of a fenced
 * block or between sentences. */
function jsonIn(text: string): Json[] {
  const found: Json[] = [];
  let from = 0;
  let tries = 0;
  for (;;) {
    const next = text.slice(from).search(/[{[]/);
    if (next < 0) break;
    const start = from + next;
    if (tries >= MAX_TRIES) {
      if (/\{\s*"|\[\s*\{\s*["}]/.test(text.slice(start)))
        throw new Error(
          'The text has so many other brackets that entries could be missed. Give the step only the entries.',
        );
      break;
    }
    const end = endOfJson(text, start);
    const value = end === null ? undefined : parsed(text.slice(start, end));
    if (end !== null && value !== undefined) {
      if (Array.isArray(value) && (value.length === 0 || value.some(isRecord))) {
        const odd = value.findIndex((one) => !isRecord(one));
        if (odd >= 0)
          throw new Error(
            `Item ${String(odd + 1)} of the list is not an entry with names and values.`,
          );
        found.push(value);
        from = end;
        continue;
      }
      if (isRecord(value)) {
        found.push(value);
        from = end;
        continue;
      }
    }
    // Brackets in a sentence are no records that were cut off.
    if (value === undefined && isLikeRecords(text.slice(start)))
      throw new Error(
        'The entries are not complete JSON. They may have been cut off: ask the step before for fewer at once.',
      );
    from = start + 1;
    tries++;
  }
  return found;
}

/** Where the cells of a table are that stand in quotes. A cell can have several lines. A
 * quotation mark in a sentence begins none: behind the second one comes the next cell or
 * the next row. */
function quotedCells(text: string): { start: number; end: number }[] {
  const sign = cellSign(text);
  const found: { start: number; end: number }[] = [];
  let start = text.indexOf('"');
  while (start >= 0) {
    let from = start + 1;
    if (start === 0 || [sign, '\n'].includes(text.charAt(start - 1))) {
      let end = text.indexOf('"', from);
      while (end >= 0 && text.charAt(end + 1) === '"') end = text.indexOf('"', end + 2);
      if (end >= 0 && ['', sign, '\r', '\n'].includes(text.charAt(end + 1))) {
        from = end + 1;
        found.push({ start, end: from });
      }
    }
    start = text.indexOf('"', from);
  }
  return found;
}

/** Whether a list or a record of JSON has lines for itself. In the cell of a table
 * something else stands beside it, or quotation marks are around it. */
function hasOwnJson(text: string): boolean {
  const cells = quotedCells(text);
  let from = 0;
  for (const line of text.split('\n')) {
    const start = from + (line.length - line.trimStart().length);
    from += line.length + 1;
    if (cells.some((cell) => cell.start <= start && start < cell.end)) continue;
    if (!/^[{[]/.test(text.slice(start, start + 1))) continue;
    const end = endOfJson(text, start);
    if (end === null) {
      if (isLikeRecords(text.slice(start))) return true;
      continue;
    }
    const [rest = ''] = text.slice(end).split('\n', 1);
    if (rest.trim() === '' && parsed(text.slice(start, end)) !== undefined) return true;
  }
  return false;
}

/** Whether entries begin in the first line of a text. Then it has no names. */
function startsJson(text: string): boolean {
  const [line = ''] = text.split('\n', 1);
  return [...line.matchAll(/[{[]/g)].some(({ index }) => {
    const rest = text.slice(index);
    return isLikeRecords(rest) || /^\[\s*\]/.test(rest);
  });
}

/** How much a text looks like a table with the names of the fields first: `some` of them
 * can stand in a sentence too, `whole` has every name that tells records apart. */
function headerOf(work: RecordWork, text: string): 'none' | 'some' | 'whole' {
  const [line = ''] = text.split('\n', 1);
  const names = cellsOf(line, cellSign(line)).flat().map(columnKey);
  const has = ({ name }: RecordField): boolean => names.includes(columnKey(name));
  if (startsJson(text) || !work.fields.some(has)) return 'none';
  return work.fields.filter(({ key }) => key === true).every(has) ? 'whole' : 'some';
}

const fencedOr = (text: string): string =>
  /^```[^\n]*\n([^]*?)\n?```/m.exec(text)?.[1]?.trim() ?? text;

/** The JSON of a text that holds entries. Empty: read it as a table. Brackets in a cell
 * are no entries: `A,[]` would lose every row. */
function jsonEntries(work: RecordWork, text: string): Json[] {
  const inner = fencedOr(text);
  const header = headerOf(work, inner);
  const isTable = (): boolean => header !== 'none' && !hasOwnJson(inner);
  let json: Json[];
  try {
    json = jsonIn(text);
  } catch (error) {
    if (header === 'whole' && isTable()) return [];
    throw error;
  }
  const isEmpty = (one: Json): boolean => Array.isArray(one) && one.length === 0;
  const known = (one: Json): boolean =>
    recordsOf(work, one).some((entry) => entry.some((part) => isField(work, part.name)));
  const isOther = header === 'some' ? json.every(isEmpty) : !json.some(known);
  return isTable() && isOther ? [] : json;
}

function partOf([name, value]: [string, Json]): EntryPart {
  if (value === null) return { name, text: '' };
  if (typeof value === 'string' && value.startsWith(NUMBER))
    return { name, text: value.slice(NUMBER.length), number: true };
  if (typeof value !== 'object') return { name, text: String(value) };
  if (Object.keys(value).length === 0) return { name, text: '' };
  const text = JSON.stringify(value).split(NUMBER).join('');
  return { name, text, several: true };
}

const isField = (work: RecordWork, name: string): boolean => {
  const key = columnKey(name);
  return key !== '' && work.fields.some((field) => columnKey(field.name) === key);
};

/** The entries of one JSON value. `{"invoices": […]}` holds a list. */
function recordsOf(work: RecordWork, value: Json): Entry[] {
  if (Array.isArray(value))
    return value.map((one) => (isRecord(one) ? Object.entries(one).map(partOf) : []));
  if (!isRecord(value)) return [];
  const lists = Object.values(value).filter(
    (one) => Array.isArray(one) && one.every(isRecord),
  );
  const known = Object.keys(value).some((name) => isField(work, name));
  const [list] = lists;
  return !known && list !== undefined && lists.length === 1
    ? recordsOf(work, list)
    : [Object.entries(value).map(partOf)];
}

/** The entries that a text holds: JSON, also with text around it, or lines as in
 * a CSV file with the names first. */
export function entriesOf(work: RecordWork, raw: string): Entry[] {
  const text = raw.replace(/^\uFEFF+/, '').trim();
  if (text === '') return [];
  const json = jsonEntries(work, text);
  const names = (): string => fieldNames(work).slice(0, 8).join(', ');
  let found: Entry[];
  if (json.length === 0) {
    const inner = fencedOr(text);
    const sign = cellSign(inner);
    const [columns = [], ...rows] = cellsOf(inner, sign).filter(hasContent);
    if (!columns.some((name) => isField(work, name)))
      throw new Error(
        `The text holds no entries. It must be JSON, or a table whose first line has the names of the fields: ${names()}.`,
      );
    found = rows.map((row) =>
      // With more cells than names, nobody knows which value is which.
      hasContent(row.slice(columns.length))
        ? [{ name: 'Line', text: csvLine(row, sign) }]
        : row
            .slice(0, columns.length)
            .map((cell, at) => ({ name: columns[at]?.trim() ?? '', text: cell })),
    );
  } else {
    found = json.flatMap((value) => recordsOf(work, value));
    const known = (entry: Entry): boolean =>
      entry.some((part) => isField(work, part.name));
    if (found.length > 0 && !found.some(known))
      throw new Error(`The entries have none of the fields of this table: ${names()}.`);
  }
  if (found.length > MAX_ENTRIES)
    throw new Error(
      `A step can keep up to ${String(MAX_ENTRIES)} entries at once. There are ${String(found.length)}.`,
    );
  return found;
}

// -- What an entry says ------------------------------------------------------------

export type RecordOutcome =
  'ready' | 'duplicate' | 'revised' | 'incomplete' | 'unclear' | 'unusual';

/** Why an entry waits, about one of its fields. */
export interface RecordProblem {
  field: string;
  what: RecordOutcome;
  why: string;
  /** Everything that the value can mean. */
  may?: string[];
}

export interface RecordDifference {
  field: string;
  old: string;
  new: string;
}

export interface Said {
  values: (Value | null)[];
  problems: RecordProblem[];
}

const problemOf = (
  field: string,
  what: RecordOutcome,
  why: string,
  may: string[] = [],
): RecordProblem => ({ field, what, why, ...(may.length > 0 ? { may } : {}) });

/** The one text of an entry for a field, and whether it was a number of JSON. */
function textFor(name: string, entry: Entry, typed: Typed): Omit<EntryPart, 'name'> {
  if (Object.hasOwn(typed, name)) return { text: typed[name] ?? '' };
  const key = columnKey(name);
  const all = entry.filter(
    (part) => columnKey(part.name) === key && part.text.trim() !== '',
  );
  const [first] = all;
  const second = all.find((one) => one.text.trim() !== first?.text.trim());
  if (first === undefined) return { text: '' };
  if (second !== undefined)
    throw new Error(
      `“${name}” is there twice: ${quoted(first.text)} and ${quoted(second.text)}.`,
    );
  if (first.several === true) throw new Error(`“${name}” holds more than one value.`);
  // The same digits as a text do not say what the number means.
  return { text: first.text, number: all.some((one) => one.number === true) };
}

interface Sign {
  field: string;
  text: string;
  currencies: string[];
}

/** The currency that stands beside an amount belongs into the field for it. */
function apart(work: RecordWork, signs: readonly Sign[], said: Said): void {
  const all = work.fields.flatMap((field, at) => (field.type === 'currency' ? [at] : []));
  const [at] = all;
  if (at === undefined || all.length > 1) return;
  const name = work.fields[at]?.name.trim() ?? '';
  if (said.problems.some((one) => one.field === name)) return;
  const given = said.values[at];
  const own = given?.kind === 'currency' ? given.text : null;
  let may: string[] | null = own === null ? null : [own];
  let before = own === null ? null : { field: name, text: own };
  for (const { field, text, currencies } of signs) {
    const known = may;
    const both =
      known === null ? currencies : currencies.filter((one) => known.includes(one));
    if (both.length === 0) {
      said.problems.push(
        problemOf(
          name,
          'unclear',
          `The currencies do not fit: “${before?.field ?? ''}” is ${quoted(before?.text ?? '')}, and “${field}” is ${quoted(text)}.`,
        ),
      );
      said.values[at] = null;
      return;
    }
    may = both;
    before ??= { field, text };
  }
  const [one, other] = may ?? [];
  if (one === undefined) return;
  if (other === undefined) said.values[at] = { kind: 'currency', text: one };
  else {
    const { why, may: names } = severalCurrencies(signs[0]?.text ?? '', may ?? []);
    said.problems.push(problemOf(name, 'unclear', why, names));
  }
}

function outsideLimits(field: RecordField, value: Value, today: string): string | null {
  const limit = (text: string | undefined): Value | null =>
    text === undefined || text.trim() === '' ? null : limitOf(field.type, text, today);
  const min = limit(field.min);
  const max = limit(field.max);
  let how: string | null = null;
  if (value.kind === 'whole' || value.kind === 'amount') {
    if (min?.kind === 'amount' && compareDecimals(value.number, min.number) < 0)
      how = `less than ${decimalText(min.number)}`;
    else if (max?.kind === 'amount' && compareDecimals(value.number, max.number) > 0)
      how = `more than ${decimalText(max.number)}`;
  } else if (value.kind === 'date') {
    if (min?.kind === 'date' && value.text < min.text) how = `before ${min.text}`;
    else if (max?.kind === 'date' && value.text > max.text) how = `after ${max.text}`;
  }
  return how === null
    ? null
    : `“${field.name.trim()}” is ${valueText(value)}. That is ${how}, the limit that you set.`;
}

/** What the step before wants a person to look at. A field of the table with this name
 *  is a value like any other. */
function toCheck(work: RecordWork, entry: Entry): RecordProblem[] {
  if (isField(work, TO_CHECK)) return [];
  return entry
    .filter((part) => part.several === true && part.name === TO_CHECK)
    .flatMap((part) => {
      const list: unknown = JSON.parse(part.text);
      const plain = Array.isArray(list) && list.every((one) => typeof one === 'string');
      return plain ? list : [];
    })
    .filter((why) => why.trim() !== '')
    .slice(0, MAX_TO_CHECK)
    .map((why) => problemOf('', 'unusual', why.trim()));
}

/** Read an entry strictly. What a person typed stands for what came. */
export function readEntry(
  work: RecordWork,
  entry: Entry,
  typed: Typed,
  today: string,
): Said {
  const said: Said = { values: [], problems: toCheck(work, entry) };
  const signs: Sign[] = [];
  for (const field of work.fields) {
    const name = field.name.trim();
    const style = styleFor(work);
    let text: string;
    try {
      const found = textFor(name, entry, typed);
      text = found.text;
      // The way of the source is about texts. `1.250` as a number of JSON is 1.25, and an
      // AI that copied it can mean a thousand: the person says it.
      if (found.number === true && style.decimals === 'comma') style.decimals = 'unknown';
    } catch (error) {
      said.problems.push(
        problemOf(name, 'unclear', error instanceof Error ? error.message : ''),
      );
      said.values.push(null);
      continue;
    }
    if (field.type === 'amount') {
      const money = readAmount(text, style);
      if ('value' in money && money.value !== null && money.value.currencies.length > 0)
        signs.push({ field: name, text, currencies: money.value.currencies });
    }
    const found = readValue(kindOf(field.type), text, style);
    if ('unclear' in found) {
      said.problems.push(
        problemOf(name, 'unclear', found.unclear.why, found.unclear.may),
      );
      said.values.push(null);
    } else said.values.push(found.value);
  }
  apart(work, signs, said);
  work.fields.forEach((field, at) => {
    const name = field.name.trim();
    const value = said.values[at] ?? null;
    if (value === null) {
      const known = said.problems.some((one) => one.field === name);
      if ((field.required === true || field.key === true) && !known)
        said.problems.push(problemOf(name, 'incomplete', `“${name}” is missing.`));
      return;
    }
    const why = outsideLimits(field, value, today);
    if (why !== null) said.problems.push(problemOf(name, 'unusual', why));
  });
  return said;
}

// -- Beside the table --------------------------------------------------------------

/** An entry with what a person did about it so far. */
export interface RecordCase {
  entry: Entry;
  typed?: Typed;
  /** The person takes it as it is. It counts as written for those after it. */
  accepted?: boolean;
}

/** An entry beside the table and beside the entries before it. */
export interface Judged extends Said {
  outcome: RecordOutcome;
  /** The rows of the table that have this record. */
  rows: number[];
  /** An entry before it that is about to be added and has this record. */
  twin: number | null;
  differences: RecordDifference[];
  /** The same for every entry about the same record. */
  key: string;
}

/** What people call a record: the values that tell it from others. */
export const titleOf = (work: RecordWork, values: readonly (Value | null)[]): string =>
  work.fields
    .flatMap((field, at) => {
      const value = values[at] ?? null;
      return field.key === true && value !== null ? [valueText(value)] : [];
    })
    .join(' · ');

/** What an entry had for a field as it came. */
export const cameFor = (entry: Entry, field: string): string => {
  const key = columnKey(field);
  const found = entry.find(
    (part) => columnKey(part.name) === key && part.text.trim() !== '',
  );
  return found?.text ?? '';
};

/** Whether an amount names its currency and no field of the table takes it. */
export const losesCurrency = (work: RecordWork, entries: readonly Entry[]): boolean =>
  !work.fields.some((field) => field.type === 'currency') &&
  work.fields.some(
    (field) =>
      field.type === 'amount' &&
      entries.some((entry) => {
        const money = readAmount(cameFor(entry, field.name), styleFor(work));
        return (
          'value' in money && money.value !== null && money.value.currencies.length > 0
        );
      }),
  );

export const CURRENCY_LOST =
  'The amounts name their currency, and the table has no field for it, so it is not kept. Add a field of the type currency to the step.';

/** Why an entry was not added, for a later step. */
export function whyItWaits(one: Judged): string {
  if (one.problems.length > 0) return one.problems.map(({ why }) => why).join(' ');
  if (one.outcome === 'revised')
    return `The table has this record already, with something else in ${one.differences.map(({ field }) => `“${field}”`).join(', ')}.`;
  return one.outcome === 'duplicate'
    ? 'Another entry that waits says the same.'
    : 'It waits for your yes.';
}

const BETWEEN = '\u001F';

/** A value among the others that tell records apart. The table can hold it with
 * the sign that keeps a spreadsheet from working it out. */
const keyPart = (value: Value): string =>
  value.kind === 'text' ? alike(noFormula(value.text)) : valueKey(value);

/** How the cells of a column write their values, when all of them agree. */
function styleOfColumn(type: FieldType, cells: readonly string[]): ValueStyle {
  if (!hasLimits(type)) return {};
  if (type === 'date') {
    const orders = new Set(cells.map(dayOrderOf).filter((one) => one !== 'unknown'));
    const [dates] = orders;
    return dates !== undefined && orders.size === 1 ? { dates } : {};
  }
  const signs = new Set(cells.map(decimalsOf).filter((one) => one !== 'unknown'));
  const [decimals] = signs;
  return decimals !== undefined && signs.size === 1 ? { decimals } : {};
}

/** What tells one record from another. */
interface Who {
  /** All of it as one text. */
  key: string;
  /** The keys without the supplier. */
  rest: string;
  /** The key that says who the supplier is. */
  supplier: string;
  vat: string;
}
/** A row of the table, or an entry before this one. */
interface Found {
  at: number;
  who: Who;
}
interface Stands extends Found {
  values: (Value | null)[];
}

/** A VAT number without its spaces and signs, or nothing. */
export function plainVat(text: string): string {
  const vat = text.replace(/[^\p{L}\p{N}]/gu, '').toUpperCase();
  return /[0-9]/.test(vat) ? vat : '';
}

/** `BE0777712346` is also written without its country. */
function isSameVat(a: string, b: string): boolean {
  if (a === '' || b === '' || a === b) return a !== '' && a === b;
  const country = /^[A-Z]{2}/;
  if (country.test(a) === country.test(b)) return false;
  return a.replace(country, '') === b.replace(country, '');
}
const hasVatOf = (a: Who, b: Who): boolean => isSameVat(a.vat, b.vat);

/** Two companies can have the same name and send the same number, so their VAT
 * numbers decide when both are known. A row without one is found by the name. */
const isSameSupplier = (a: Who, b: Who): boolean =>
  a.vat === '' || b.vat === '' ? a.supplier === b.supplier : hasVatOf(a, b);

/** Those that are the same record. One with the same VAT number goes before one that
 * only has the name. */
function among<T extends Found>(who: Who, all: readonly T[]): T[] {
  const same = all.filter(
    (one) => one.who.rest === who.rest && isSameSupplier(who, one.who),
  );
  const sure = same.filter((one) => hasVatOf(who, one.who));
  return sure.length > 0 ? sure : same;
}

/** The table of a step at one moment, with the place of each field. */
export interface Sheet {
  table: RecordTable;
  has: (key: string) => boolean;
  judge: (cases: readonly RecordCase[], today: string) => Judged[];
  newLine: (values: readonly (Value | null)[]) => string;
  /** The values of an entry as this table writes them, with their names. One that cannot
   * be read stands there as it came. */
  inWords: (entry: Entry, values: readonly (Value | null)[]) => string;
  changedLine: (row: number, values: readonly (Value | null)[]) => string;
}

export function openSheet(path: string, content: string | null, work: RecordWork): Sheet {
  const names = fieldNames(work);
  const table = openTable(path, content, names);
  const columns = columnsOf(table, names, tableName(path));
  const cell = (row: number, at: number): string => cellOf(table, row, columns[at] ?? -1);
  const rowNumbers = table.rows.map((_, row) => row);
  const styles = work.fields.map((field, at) =>
    styleOfColumn(
      field.type,
      rowNumbers.map((row) => cell(row, at)),
    ),
  );
  const kindAt = (at: number): ValueKind => kindOf(work.fields[at]?.type ?? 'text');
  const keys = work.fields.flatMap((field, at) => (field.key === true ? [at] : []));
  // The field with the VAT number of a supplier, and the key that says who it is: this
  // one, or the name beside it.
  const column = (isKey: boolean, what: 'name' | 'vat'): number =>
    work.fields.findIndex(
      ({ key = false, type, name }) =>
        key === isKey && type === 'text' && ofSupplier(name) === what,
    );
  const vatKey = column(true, 'vat');
  const vatAt = vatKey < 0 ? column(false, 'vat') : vatKey;
  const supplierAt = vatKey < 0 && vatAt >= 0 ? column(true, 'name') : vatKey;
  /** What tells a record with these values from another. */
  const whoIs = (valueOf: (at: number) => Value | null): Who => {
    const own = supplierAt < 0 ? null : valueOf(vatAt);
    const vat = own === null ? '' : plainVat(valueText(own));
    const part = (at: number): string => {
      if (at === vatAt && vat !== '') return vat;
      const value = valueOf(at);
      return value === null ? '' : keyPart(value);
    };
    const beside = vat === '' || vatAt === vatKey ? [] : [vat];
    return {
      key: [...keys.map(part), ...beside].join(BETWEEN),
      rest: keys
        .filter((at) => at !== supplierAt)
        .map(part)
        .join(BETWEEN),
      supplier: supplierAt < 0 ? '' : part(supplierAt),
      vat,
    };
  };
  const sure: Found[] = [];
  const unsure: Found[] = [];
  for (const row of rowNumbers) {
    const open: number[] = [];
    const who = whoIs((at) => {
      const found = readValue(kindAt(at), cell(row, at), styles[at]);
      if ('value' in found) return found.value;
      open.push(at);
      return null;
    });
    (open.length > 0 ? unsure : sure).push({ at: row, who });
  }
  const byRest = new Map<string, Found[]>();
  for (const one of sure)
    byRest.set(one.who.rest, [...(byRest.get(one.who.rest) ?? []), one]);

  /** A value as this table writes it. */
  const written = (at: number, value: Value): string =>
    value.kind === 'amount' && styles[at]?.decimals === 'comma'
      ? withComma(value.number)
      : valueText(value);

  /** Whether a cell says the same as a value. An unclear cell says it when it can
   * mean it (`open`): nothing is added a second time because of that. */
  const says = (row: number, at: number, value: Value, open: boolean): boolean => {
    const text = cell(row, at);
    const own = written(at, value);
    if ([own, noFormula(own)].some((one) => alike(one) === alike(text))) return true;
    if (at === vatAt && isSameVat(plainVat(text), plainVat(valueText(value))))
      return true;
    const found = readValue(kindAt(at), text, styles[at]);
    if ('unclear' in found) return open && found.unclear.may.includes(valueText(value));
    return found.value !== null && sameValue(found.value, value);
  };

  /** What is different in a row. A value that the entry does not have takes
   * nothing away. */
  const differences = (
    row: number,
    values: readonly (Value | null)[],
  ): RecordDifference[] =>
    work.fields.flatMap((field, at) => {
      const value = values[at] ?? null;
      if (field.type === 'source' || value === null || says(row, at, value, false))
        return [];
      return [
        { field: field.name.trim(), old: cell(row, at).trim(), new: written(at, value) },
      ];
    });

  const beside = (
    old: readonly (Value | null)[],
    fresh: readonly (Value | null)[],
  ): RecordDifference[] =>
    work.fields.flatMap((field, at) => {
      const [was, value] = [old[at] ?? null, fresh[at] ?? null];
      if (field.type === 'source' || value === null) return [];
      if (was !== null && sameValue(was, value)) return [];
      const plain = (one: Value | null): string =>
        one === null ? '' : plainVat(valueText(one));
      if (at === vatAt && isSameVat(plain(was), plain(value))) return [];
      return [
        {
          field: field.name.trim(),
          old: was === null ? '' : valueText(was),
          new: valueText(value),
        },
      ];
    });

  const judgeOne = (
    { entry, typed = {}, accepted = false }: RecordCase,
    today: string,
    place: number,
    known: Stands[],
  ): Judged => {
    const { values, problems } = readEntry(work, entry, typed, today);
    const parts = keys.map((at) => values[at] ?? null);
    const whole = parts.every((value) => value !== null);
    const who = whoIs((at) => values[at] ?? null);
    const rows = whole
      ? [
          ...among(who, byRest.get(who.rest) ?? []),
          ...unsure.filter((row) =>
            keys.every((at) => {
              if (at === supplierAt) return isSameSupplier(who, row.who);
              const value = values[at] ?? null;
              return value !== null && says(row.at, at, value, true);
            }),
          ),
        ]
          .map(({ at }) => at)
          .sort((a, b) => a - b)
      : [];
    const twin = whole ? among(who, known).at(-1) : undefined;
    const all = rows.map((row) => differences(row, values));
    const found =
      twin === undefined
        ? (all.find((one) => one.length === 0) ?? all.at(-1) ?? [])
        : beside(twin.values, values);
    const isThere = twin !== undefined || rows.length > 0;
    const has = (what: RecordOutcome): boolean =>
      problems.some((one) => one.what === what);
    let outcome: RecordOutcome = 'ready';
    if (has('unclear')) outcome = 'unclear';
    else if (has('incomplete')) outcome = 'incomplete';
    else if (isThere) outcome = found.length === 0 ? 'duplicate' : 'revised';
    else if (has('unusual')) outcome = 'unusual';
    if (
      outcome === 'ready' ||
      (accepted && (outcome === 'unusual' || outcome === 'revised'))
    ) {
      const last = rows.at(-1);
      // A changed row keeps what the entry does not say.
      const stands = values.map((value, at) => {
        if (value !== null || outcome !== 'revised' || last === undefined) return value;
        const old = readValue(kindAt(at), cell(last, at), styles[at]);
        return 'value' in old ? old.value : null;
      });
      if (twin !== undefined) known.splice(known.indexOf(twin), 1);
      // It knows what the row knows.
      known.push({
        at: place,
        values: stands,
        who: whoIs((at) => stands[at] ?? null),
      });
    }
    return {
      outcome,
      values,
      problems,
      rows,
      twin: twin?.at ?? null,
      differences: found,
      key: whole ? who.key : '',
    };
  };

  return {
    table,
    has: (key) => sure.some(({ who }) => who.key === key),
    judge: (cases, today) => {
      const known: Stands[] = [];
      return cases.map((one, place) => judgeOne(one, today, place, known));
    },
    newLine: (values) => {
      const cells = table.columns.map(() => '');
      values.forEach((value, at) => {
        const column = columns[at];
        if (value !== null && column !== undefined) cells[column] = written(at, value);
      });
      return lineOf(table, cells);
    },
    inWords: (entry, values) =>
      work.fields
        .flatMap(({ name }, at) => {
          const value = values[at] ?? null;
          const text = value === null ? cameFor(entry, name) : written(at, value);
          return text === '' ? [] : [`${name.trim()}: ${text}`];
        })
        .join(' · '),
    changedLine: (row, values) => {
      const cells = new Map<number, string>();
      values.forEach((value, at) => {
        const column = columns[at];
        if (value !== null && column !== undefined && !says(row, at, value, false))
          cells.set(column, written(at, value));
      });
      return changedLine(table, row, cells);
    },
  };
}

// -- What came out -----------------------------------------------------------------

/** What became of the entries of a step. */
export interface RecordCounts {
  added: number;
  alreadyThere: number;
  toReview: number;
  /** The person decided about the very same entry before. */
  decidedBefore: number;
}

/** One sentence for a person (`Counts::sentence`). */
export function countsText(counts: RecordCounts): string {
  const { added, alreadyThere, toReview, decidedBefore } = counts;
  const parts: string[] = [];
  if (added > 0) parts.push(`${String(added)} added`);
  if (alreadyThere === 1) parts.push('1 was already there');
  if (alreadyThere > 1) parts.push(`${String(alreadyThere)} were already there`);
  if (toReview === 1) parts.push('1 needs a look');
  if (toReview > 1) parts.push(`${String(toReview)} need a look`);
  if (decidedBefore > 0)
    parts.push(`${String(decidedBefore)} left out as you decided before`);
  return parts.length === 0
    ? 'There were no entries, so nothing was added.'
    : `${parts.join(', ')}.`;
}

/** Below the title of the notice, which says how many need a look (`notice`). */
export const noticeText = (counts: RecordCounts): string =>
  counts.added + counts.alreadyThere + counts.decidedBefore === 0
    ? 'Decide in the Inbox what becomes of them.'
    : `${countsText({ ...counts, toReview: 0 })} Decide in the Inbox about the rest.`;
