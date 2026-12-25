/**
 * Reads what a person or an earlier step wrote into the fields of an action.
 * A value that can mean two things is refused, never guessed. Twin of
 * `crates/core/src/business/fields.rs`; `src/test/business-apps.json` pins both.
 */
import { renderPromptStrict } from './agents';
import { BUSINESS_APPS, type AppDeed, type AppField } from './business-apps';
import { cleanHost } from './keys';
import { columnKey } from './table-file';
import {
  alike,
  decimalText,
  readAmount,
  readCurrency,
  readDate,
  readWhole,
  readYesNo,
  type Found,
} from './values';

/** The field that every list has besides its own. */
export const MOST = 'most';
export const USUAL_MOST = 100;
export const HIGHEST_MOST = 1000;
const MAX_LINES = 200;
const MAX_TEXT = 50_000;

/** One value as a person sees it, and where it belongs. */
export interface ShownValue {
  field: string;
  /** The line and the column in it, for a list. */
  at?: { line: number; column: string };
  label: string;
  text: string;
}

type Row = Record<string, unknown>;
type Texts = Record<string, string>;

const isRow = (value: unknown): value is Row =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

const textOf = (value: unknown): string =>
  value === null || value === undefined
    ? ''
    : typeof value === 'string'
      ? value
      : JSON.stringify(value);

const two = (part: number): string => String(part).padStart(2, '0');

/** The day of today on the clock of this computer, as `2026-12-24`. */
export function localDay(now = new Date()): string {
  return `${String(now.getFullYear())}-${two(now.getMonth() + 1)}-${two(now.getDate())}`;
}

const orDefault = (text: string, field: AppField): string =>
  text.trim() === '' ? (field.default ?? '').replaceAll('{today}', localDay()) : text;

function valueOf<T>(label: string, text: string, found: Found<T>): T {
  if ('unclear' in found) throw new Error(`${label}: ${found.unclear.why}`);
  if (found.value === null) throw new Error(`${label}: “${text}” is no value.`);
  return found.value;
}

function email(label: string, text: string): string {
  const [name = '', ...rest] = text.split('@');
  const host = rest.join('@');
  if (
    name === '' ||
    !host.includes('.') ||
    host.includes('@') ||
    /[\s\p{Cc}<>,;"()]/u.test(text)
  )
    throw new Error(`${label}: “${text}” is not one email address.`);
  return text;
}

function choice(field: AppField, text: string): string {
  const key = alike(text);
  const all = field.choices ?? [];
  const found = all.find((one) =>
    [one.value, one.label, ...(one.also ?? [])].some((name) => alike(name) === key),
  );
  if (found === undefined)
    throw new Error(
      `${field.label}: “${text}” is not one of these: ${all.map((one) => one.label).join(', ')}.`,
    );
  return found.value;
}

const clockOf = (at: Date): string =>
  `${two(at.getHours())}:${two(at.getMinutes())}:${two(at.getSeconds())}`;

/** Every moment at which the clock of this computer shows this time, in order. */
function momentsOf(day: string, clock: string): Date[] {
  const shown = Date.parse(`${day}T${clock}Z`);
  const offsets = [-1, 1].map((days) =>
    new Date(shown + days * 86_400_000).getTimezoneOffset(),
  );
  return Array.from(new Set(offsets))
    .map((minutes) => new Date(shown + minutes * 60_000))
    .filter((at) => localDay(at) === day && clockOf(at) === clock)
    .sort((a, b) => a.getTime() - b.getTime());
}

/** The time with what tells it apart, such as `2026-11-01T01:30:00-05:00`. */
function exactly(at: Date): string {
  const ahead = -at.getTimezoneOffset();
  const away = Math.abs(ahead);
  const zone = `${ahead < 0 ? '-' : '+'}${two(Math.floor(away / 60))}:${two(away % 60)}`;
  return `${localDay(at)}T${clockOf(at)}${zone}`;
}

/**
 * A day with a time on the clock of this computer. When the clock is set back,
 * it shows an hour twice: only then the text says which of the two it is.
 */
function time(label: string, text: string): string {
  if (/^\d{4}-\d\d-\d\d[T ]\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)$/i.test(text)) {
    const at = new Date(text.replace(' ', 'T'));
    if (!Number.isNaN(at.getTime()))
      return momentsOf(localDay(at), clockOf(at)).length > 1
        ? exactly(at)
        : `${localDay(at)}T${clockOf(at)}`;
  }
  const spaced = text.replace('T', ' ').trim();
  const cut = spaced.lastIndexOf(' ');
  if (cut < 0)
    throw new Error(`${label}: write the day and the time, such as 2026-12-28 14:00.`);
  const hour = spaced.slice(cut + 1);
  const [, h = '', m = '', s = '0'] =
    /^(\d{1,2}):(\d{1,2})(?::(\d{1,2}))?$/.exec(hour) ?? [];
  if (h === '' || Number(h) > 23 || Number(m) > 59 || Number(s) > 59)
    throw new Error(`${label}: “${hour}” is not a time such as 14:00.`);
  const written = spaced.slice(0, cut);
  const found = readDate(written);
  if ('unclear' in found) throw new Error(`${label}: ${found.unclear.why}`);
  if (found.value === null) throw new Error(`${label}: the day is missing.`);
  const day = found.value;
  const wanted = `${two(Number(h))}:${two(Number(m))}:${two(Number(s))}`;
  const [first, second] = momentsOf(day, wanted);
  if (first === undefined)
    throw new Error(`${label}: the clock skips this time on that day.`);
  if (second !== undefined)
    throw new Error(
      `${label}: the clock shows this time twice on that day, because it is set back. Write ${exactly(first).replace('T', ' ')} for the first one or ${exactly(second).replace('T', ' ')} for the second one.`,
    );
  return `${day}T${wanted}`;
}

/** One plain value. `null`: the field is empty and may be. */
export function readAppField(field: AppField, typed: string): unknown {
  const { label } = field;
  const text = typed.trim();
  if (text === '') {
    if (field.required === true) throw new Error(`${label}: this field is empty.`);
    return null;
  }
  if (Array.from(text).length > MAX_TEXT)
    throw new Error(`${label}: the text is too long.`);
  const single = (): string => {
    if (/\n[^]/.test(text)) throw new Error(`${label}: write it on one line.`);
    return text;
  };
  const amount = (of: string, euro: boolean): number => {
    const money = valueOf(label, text, readAmount(of));
    if (money.currencies.length > 0 && !(euro && money.currencies.includes('EUR'))) {
      if (field.type === 'amount')
        throw new Error(
          `${label}: write the amount without a currency. The app uses its own.`,
        );
      throw new Error(`${label}: “${text}” is no value.`);
    }
    return Number(decimalText(money.amount));
  };
  switch (field.type ?? 'text') {
    case 'long':
      return text;
    case 'text':
    case 'file':
    case 'folder':
      return single();
    case 'email':
      return email(label, text);
    case 'amount':
      return amount(text, label.includes('EUR'));
    case 'number':
      return amount(text, false);
    case 'percent':
      return amount(text.replace(/%+$/, '').trimEnd(), false);
    case 'whole':
      return Number(decimalText(valueOf(label, text, readWhole(text))));
    case 'date':
      return valueOf(label, text, readDate(text));
    case 'time':
      return time(label, text);
    case 'yesNo':
      return valueOf(label, text, readYesNo(text));
    case 'choice':
      return choice(field, text);
    case 'country': {
      const code = text.toUpperCase();
      if (!/^[A-Z]{2}$/.test(code))
        throw new Error(`${label}: write two letters, such as BE, not “${text}”.`);
      return code;
    }
    case 'currency':
      return valueOf(label, text, readCurrency(text));
    case 'host': {
      const host = cleanHost(text);
      if (host === null)
        throw new Error(
          `${label}: '${text}' is not an address. Write a host such as api.example.com.`,
        );
      if (field.under !== undefined && !host.endsWith(`.${field.under}`))
        throw new Error(`${label}: the address must end with .${field.under}.`);
      return host;
    }
    case 'site': {
      const bare = single().replace(/^[^]*?:\/\//, '');
      if (!(bare.split('/')[0] ?? '').includes('.'))
        throw new Error(`${label}: “${text}” is not the address of a site.`);
      return text;
    }
    case 'lines':
    case 'pairs':
      throw new Error(`${label}: this is a list.`);
  }
}

/** The value as the person knows it. */
function seen(field: AppField, value: unknown): string {
  if (typeof value === 'boolean') return value ? 'Yes' : 'No';
  const text = textOf(value);
  if (field.type === 'choice')
    return (field.choices ?? []).find((one) => one.value === text)?.label ?? text;
  // `2026-11-01 01:30:00-05:00` stays whole.
  return field.type === 'time'
    ? text.replace('T', ' ').replace(/^(.{16}):00$/, '$1')
    : text;
}

function json(label: string, text: string): unknown {
  const bare = /```[^\n]*\n([^]*?)```/.exec(text)?.[1] ?? text;
  try {
    return JSON.parse(bare.trim()) as unknown;
  } catch {
    throw new Error(
      `${label}: this is not a list that can be read. Use the output of a list or table step.`,
    );
  }
}

/** The rows of a list, whose columns are named as in the form or as people see
 * them. */
function lines(field: AppField, text: string, shown: ShownValue[]): Row[] | null {
  const { label } = field;
  const none = (): null => {
    if (field.required === true)
      throw new Error(`${label}: at least one line is needed.`);
    return null;
  };
  if (text.trim() === '') return none();
  const found = json(label, text);
  const rows = Array.isArray(found)
    ? (found as unknown[])
    : isRow(found)
      ? [found]
      : null;
  if (rows === null) throw new Error(`${label}: this is not a list of lines.`);
  if (rows.length > MAX_LINES)
    throw new Error(`${label}: there are more than ${String(MAX_LINES)} lines.`);
  const out: Row[] = [];
  for (const row of rows) {
    if (!isRow(row)) throw new Error(`${label}: every line needs values with names.`);
    const cells = Object.entries(row);
    if (cells.every(([, value]) => textOf(value).trim() === '')) continue;
    const line = out.length;
    const read: Row = {};
    for (const column of field.columns ?? []) {
      const keys = [columnKey(column.name), columnKey(column.label)];
      const cell = cells.find(([name]) => keys.includes(columnKey(name)));
      let value: unknown;
      try {
        value = readAppField(column, orDefault(textOf(cell?.[1]), column));
      } catch (error) {
        const why = error instanceof Error ? error.message : '';
        throw new Error(`${label}, line ${String(line + 1)}: ${why}`, { cause: error });
      }
      if (value === null) continue;
      shown.push({
        field: field.name,
        at: { line, column: column.name },
        label: `Line ${String(line + 1)}, ${column.label}`,
        text: seen(column, value),
      });
      read[column.name] = value;
    }
    out.push(read);
  }
  return out.length === 0 ? none() : out;
}

/** Values with names that only the person knows, one row or several. */
function pairs(field: AppField, text: string, shown: ShownValue[]): Row[] | null {
  const { label } = field;
  const none = (): null => {
    if (field.required === true)
      throw new Error(`${label}: at least one value is needed.`);
    return null;
  };
  if (text.trim() === '') return none();
  const found = json(label, text);
  const rows = Array.isArray(found) ? (found as unknown[]) : [found];
  if (rows.length > MAX_LINES)
    throw new Error(`${label}: there are more than ${String(MAX_LINES)} rows.`);
  const out: Row[] = [];
  rows.forEach((row, line) => {
    if (!isRow(row))
      throw new Error(`${label}: every value needs the name of its column.`);
    const read: Row = {};
    // Rust keeps them in the order of their names.
    for (const name of Object.keys(row).sort()) {
      const value = row[name];
      if (value !== null && typeof value === 'object')
        throw new Error(`${label}: “${name}” holds a list, not one value.`);
      const cell = textOf(value);
      if (name.trim() === '' || cell.trim() === '') continue;
      shown.push({
        field: field.name,
        at: { line, column: name },
        label: rows.length > 1 ? `Row ${String(line + 1)}, ${name}` : name,
        text: cell,
      });
      read[name] = cell;
    }
    if (Object.keys(read).length > 0) out.push(read);
  });
  return out.length === 0 ? none() : out;
}

function readOne(field: AppField, texts: Texts, shown: ShownValue[]): unknown {
  const text = orDefault(texts[field.name] ?? '', field);
  if (field.type === 'lines') return lines(field, text, shown);
  if (field.type === 'pairs') return pairs(field, text, shown);
  const value = readAppField(field, text);
  if (value !== null)
    shown.push({ field: field.name, label: field.label, text: seen(field, value) });
  return value;
}

/** Why a text cannot stand in a field, if it cannot. Mirrors `problem`. */
export function appFieldProblem(field: AppField, text: string): string | null {
  try {
    readOne(field, { [field.name]: text }, []);
    return null;
  } catch (error) {
    return error instanceof Error ? error.message : '';
  }
}

export interface GivenValues {
  /** Every field that has a value, in the order of the form. */
  shown: ShownValue[];
  values: Row;
  most: number;
}

/** Read every field of an action. Throws in words for people. */
export function readAppFields(deed: AppDeed, texts: Texts): GivenValues {
  const wanted = (texts[MOST] ?? '').trim();
  const most = wanted === '' ? USUAL_MOST : /^\d+$/.test(wanted) ? Number(wanted) : 0;
  if (most < 1 || most > HIGHEST_MOST)
    throw new Error(
      `How many at most: write a number from 1 to ${String(HIGHEST_MOST)}.`,
    );
  const shown: ShownValue[] = [];
  const values: Row = {};
  for (const field of deed.fields) values[field.name] = readOne(field, texts, shown);
  const oneOf = deed.oneOf ?? [];
  if (oneOf.length > 0 && oneOf.every((name) => (values[name] ?? null) === null))
    throw new Error(
      `Fill in at least one of these: ${deed.fields
        .filter((field) => oneOf.includes(field.name))
        .map((field) => `“${field.label}”`)
        .join(', ')}.`,
    );
  return { shown, values, most };
}

/** Put the values of earlier steps into the fields. Mirrors `render`. */
export function renderAppFields(
  deed: AppDeed,
  fields: Texts,
  vars: Record<string, string>,
): Texts {
  const out: Texts = {};
  for (const [name, template] of Object.entries(fields)) {
    const field = deed.fields.find((one) => one.name === name);
    const isList = field?.type === 'lines' || field?.type === 'pairs';
    // JSON that the form wrote: a value goes inside its quotes.
    const written = isList && /^\s*(?:\[|\{(?!\{))/.test(template);
    const safe = written
      ? Object.fromEntries(
          Object.entries(vars).map(([key, value]) => [
            key,
            JSON.stringify(value).slice(1, -1),
          ]),
        )
      : vars;
    const made = renderPromptStrict(template, safe);
    if ('error' in made) throw new Error(`${field?.label ?? name}: ${made.error}`);
    out[name] = made.rendered;
  }
  // A test on past work takes the day of then for today.
  const day = vars['run.date'];
  for (const { name, default: usual = '' } of deed.fields)
    if (day !== undefined && usual.includes('{today}') && (out[name] ?? '').trim() === '')
      out[name] = usual.replaceAll('{today}', day);
  return out;
}

/** The same for a value as an approval names it: “Line 2, Price”. */
export function changedAppFieldProblem(
  deed: AppDeed,
  label: string,
  text: string,
): string | null {
  const whole = deed.fields.find((field) => field.label === label);
  if (whole !== undefined) return appFieldProblem(whole, text);
  const [, name] = /^Line [^,]*, ([^]*)$/.exec(label) ?? [];
  const column = deed.fields
    .flatMap((field) => field.columns ?? [])
    .find((one) => one.label === name);
  return column === undefined ? null : appFieldProblem(column, text);
}

/** Why a value that a person changed in an exact approval cannot stand there.
 * `place` begins with the app and the action. Mirrors `changed_problem`. */
export function changedAppValueProblem(
  place: string,
  label: string,
  text: string,
): string | null {
  const [app = '', action = ''] = place.split('|');
  const deed = BUSINESS_APPS.find((one) => one.id === app)?.actions.find(
    (one) => one.id === action,
  );
  return deed === undefined ? null : changedAppFieldProblem(deed, label, text);
}

/** The rows that the form shows of a list, or null for a value of another step
 * and for what it cannot show. */
export function rowsOfField(field: AppField, text: string): Texts[] | null {
  if (text.trim() === '') return [{}];
  let found: unknown;
  try {
    found = JSON.parse(text);
  } catch {
    return null;
  }
  const rows = Array.isArray(found) ? (found as unknown[]) : [found];
  const known = (field.columns ?? []).map((column) => column.name);
  const fits = (row: unknown): row is Row =>
    isRow(row) &&
    Object.entries(row).every(
      ([name, value]) =>
        (value === null || typeof value !== 'object') &&
        (field.type === 'pairs' || known.includes(name)),
    );
  if (rows.length === 0 || !rows.every(fits)) return null;
  return rows.map((row) =>
    Object.fromEntries(Object.entries(row).map(([name, value]) => [name, textOf(value)])),
  );
}

/** What the form keeps of its rows. */
export function fieldOfRows(rows: readonly Texts[]): string {
  const filled = rows.map((row) =>
    Object.fromEntries(Object.entries(row).filter(([, text]) => text !== '')),
  );
  return filled.every((row) => Object.keys(row).length === 0)
    ? ''
    : JSON.stringify(filled);
}
