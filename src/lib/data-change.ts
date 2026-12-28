/**
 * The **Change data** step: the TypeScript twin of `crates/core/src/data.rs`.
 * It gives the editor a live preview and the mock backend a real result.
 * `src/test/data-change.json` pins both.
 */
import { referencedVariables, renderPromptStrict } from './agents';
import type { ClaimReport } from './claims';
import {
  compareText,
  evidenceOf,
  factCheckProblems,
  factCheckTemplates,
  type Evidence,
  type FactCheck,
  type ReadSource,
} from './fact-check';
import { inResults } from './answer-language';
import { isSameColumn } from './column-names';
import { formsOfReason } from './reasons';
import type { Language } from './language';
import { localForm } from './local-form';
import {
  ITEM_TEXT,
  missingNames,
  pickProblems,
  PROBLEMS,
  pickValues,
  type FieldOf,
  type Found,
  type Picks,
} from './pick';
import {
  calculated,
  daysBetween,
  exactSum,
  fieldNameProblem,
  matchProblems,
  matchRows,
  MATCH,
  MAX_DECIMALS,
  WHY,
  type How,
  type Match,
} from './rows';
import {
  compareDecimals,
  decimalText,
  moneyOfPlain,
  plainDecimal,
  quoted,
  unmistaken,
  type Money,
} from './values';
import type { Mails } from './theirs';

export type ReadAs = 'auto' | 'json' | 'csv' | 'lines' | 'text';
export type WriteAs = 'auto' | 'csv' | 'table' | 'lines';
export type DataTest =
  | 'is'
  | 'isNot'
  | 'contains'
  | 'notContains'
  | 'greater'
  | 'less'
  | 'atLeast'
  | 'atMost'
  | 'empty'
  | 'notEmpty';
export type Total = 'count' | 'sum' | 'average' | 'smallest' | 'largest';

export interface FieldPick {
  from: string;
  to?: string;
}

export type DataOp =
  | { op: 'take'; path: string }
  | {
      op: 'keep';
      field?: string;
      test: DataTest;
      value?: string;
      /** `is` and `isNot` compare the texts, so 007 is not 7. */
      exact?: boolean;
    }
  | { op: 'fields'; fields: FieldPick[] }
  | { op: 'sort'; field?: string; descending?: boolean }
  | { op: 'first'; count: number }
  | { op: 'unique'; field?: string }
  | { op: 'new'; field?: string }
  | {
      op: 'total';
      what: Total;
      field?: string;
      by?: string;
      /** Only for a sum: exact, and written with this many decimals. */
      places?: number;
    }
  /** A new field with the days until a date, or since it. */
  | { op: 'days'; field: string; to: string; since?: boolean }
  /** A new field with a number out of two others. */
  | { op: 'calc'; to: string; left: string; how: How; right: string; places?: number }
  /** Find for each item the entry of another list that belongs to it. */
  | ({ op: 'match' } & Match)
  | ({ op: 'pick' } & Picks)
  /** `empty`: what to write when there is no item. */
  | {
      op: 'text';
      template: string;
      empty?: string;
      /** Fields with a date or a number that the text shows as people write them. */
      local?: string[];
    }
  | ({ op: 'check' } & FactCheck);

export interface DataChange {
  source: string;
  read?: ReadAs;
  changes: DataOp[];
  write?: WriteAs;
}

export const MAX_CHANGES = 20;
const MAX_ITEMS = 100_000;
/** What a step keeps of its result, in characters (`MAX_RESULT` in `data.rs`). */
const MAX_RESULT = 200_000;
/** More than any list a step reads (`MAX_SEEN_ITEMS` in `db.rs`). */
export const MAX_SEEN_ITEMS = 20_000;
/** Why a recovery cannot go on with a list of new items. */
export const HANDLED_SINCE =
  'Another run handled some of these items since, or they are too old. Start the workflow again to get those that are left.';
const TOO_LONG =
  "The result is too long for a step. Keep fewer items or fields, for example with 'Keep the first few'.";

/** Fields in the order they came, with any name (`__proto__` too). */
export class Row {
  readonly fields = new Map<string, Value>();
}
export type Value = null | boolean | number | string | Value[] | Row;

export const needsValue = (test: DataTest): boolean =>
  test !== 'empty' && test !== 'notEmpty';

const NUMBER = /^-?\d+(?:\.\d+)?$/;
export const textNumber = (text: string): number | null =>
  NUMBER.test(text.trim()) ? Number(text.trim()) : null;

function tidy(value: number): number {
  const scaled = value * 1e10;
  if (Math.abs(scaled) >= 9e15) return value;
  return (Math.sign(scaled) * Math.round(Math.abs(scaled))) / 1e10;
}

function fromJson(value: unknown): Value {
  if (value === null || typeof value !== 'object') return value as Value;
  if (Array.isArray(value)) return value.map(fromJson);
  const row = new Row();
  for (const [key, item] of Object.entries(value)) row.fields.set(key, fromJson(item));
  return row;
}

/** JSON by hand: a plain object would move number-like names to the front. */
function toJson(value: Value, indent: string | null): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  const inner = indent === null ? null : indent + '  ';
  const wrap = (open: string, parts: string[], close: string): string => {
    if (parts.length === 0) return open + close;
    return inner === null
      ? open + parts.join(',') + close
      : `${open}\n${parts.map((p) => inner + p).join(',\n')}\n${indent ?? ''}${close}`;
  };
  if (Array.isArray(value))
    return wrap(
      '[',
      value.map((item) => toJson(item, inner)),
      ']',
    );
  const space = indent === null ? ':' : ': ';
  return wrap(
    '{',
    [...value.fields].map(
      ([key, item]) => JSON.stringify(key) + space + toJson(item, inner),
    ),
    '}',
  );
}

export function textOf(value: Value): string {
  if (value === null) return '';
  if (typeof value === 'object') return toJson(value, null);
  return String(value);
}

/**
 * The names that later steps can use of a step that picks values out of one
 * text. A list gives none: each of its items has its own.
 */
export function givenFields(change: DataChange | undefined): string[] {
  const [pick, ...more] = change?.changes ?? [];
  if (
    pick?.op !== 'pick' ||
    more.length > 0 ||
    !['text', 'json'].includes(change?.read ?? '')
  )
    return [];
  return [...pick.values.map(({ name }) => name.trim()).filter(Boolean), PROBLEMS];
}

const MAX_FIELDS = 100;
const MAX_FIELD_TEXT = 65_536;

/**
 * The single values of a result that is one JSON object, by their paths, for
 * `{{node.step.output.path}}`. The first of two equal names counts. Mirrors
 * Rust `fields_of`.
 */
export function resultFields(result: string): Map<string, string> {
  const found = new Map<string, string>();
  const whole = result.trim();
  const text = (/^```[^\n]*\n([\s\S]*?)```/.exec(whole)?.[1] ?? whole).trim();
  if (!text.startsWith('{') || Array.from(text).length > MAX_FIELD_TEXT) return found;
  const add = (above: string, row: Row, depth: number): void => {
    for (const [own, value] of row.fields) {
      const name = above === '' ? own.trim() : `${above}.${own.trim()}`;
      if (name === '' || /[{}\n\r]/.test(name) || found.has(name)) continue;
      if (found.size >= MAX_FIELDS) return;
      found.set(name, textOf(value));
      if (value instanceof Row && depth < 3) add(name, value, depth + 1);
    }
  };
  try {
    const value = fromJson(JSON.parse(text));
    if (value instanceof Row) add('', value, 1);
  } catch {
    // Not data.
  }
  return found;
}

function isEmpty(value: Value): boolean {
  if (value === null) return true;
  if (typeof value === 'string') return value.trim() === '';
  if (Array.isArray(value)) return value.length === 0;
  return value instanceof Row && value.fields.size === 0;
}

export function numberOf(value: Value): number | null {
  if (typeof value === 'number') return value;
  return typeof value === 'string' ? textNumber(value) : null;
}

/** `["Invoice no."]`: one name as it is, for one that has signs of a path. */
function wholeName(path: string): string | null {
  const text = path.trim();
  if (!text.startsWith('[') || !text.endsWith(']')) return null;
  try {
    const name: unknown = JSON.parse(text.slice(1, -1));
    return typeof name === 'string' ? name : null;
  } catch {
    return null;
  }
}

function pathParts(path: string): string[] {
  const whole = wholeName(path);
  if (whole !== null) return [whole];
  const bad = (): never => {
    throw new Error(
      `'${path}' is not a path. Write field names with dots, such as 'data.items[0].name'.`,
    );
  };
  const parts: string[] = [];
  for (const piece of path.trim().split('.')) {
    const match = /^([^[]*)((?:\[\d+\])*)$/.exec(piece);
    if (!match) return bad();
    const name = (match[1] ?? '').trim();
    const indexes = match[2] ?? '';
    if (name === '' && indexes === '') return bad();
    if (name !== '') parts.push(name);
    parts.push(...[...indexes.matchAll(/\d+/g)].map((m) => m[0]));
  }
  return parts;
}

export function lookUp(value: Value, rawPath: string): Value | undefined {
  const path = rawPath.trim();
  if (path === '') return value;
  if (value instanceof Row && value.fields.has(path)) return value.fields.get(path);
  let at: Value | undefined = value;
  for (const part of pathParts(path)) {
    if (Array.isArray(at)) at = /^\d+$/.test(part) ? at[Number(part)] : undefined;
    else at = at instanceof Row ? at.fields.get(part) : undefined;
    if (at === undefined) return undefined;
  }
  return at;
}

function pathProblem(path: string): string | null {
  if (path.trim() === '') return null;
  try {
    pathParts(path);
    return null;
  } catch (error) {
    return (error as Error).message;
  }
}

function readLines(text: string): Value {
  return text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line !== '');
}

/** The first line without what is in quotes: a name there may hold any sign. */
const firstLine = (text: string): string =>
  /^(?:"[^"]*"?|[^"\n])*/.exec(text)?.[0].replace(/"[^"]*"?/g, '') ?? '';

/** The sign between the cells of the first line. */
export function cellSign(text: string): string {
  const head = firstLine(text);
  const count = (c: string): number => head.split(c).length - 1;
  let split = ',';
  for (const other of [';', '\t']) if (count(other) > count(split)) split = other;
  return split;
}

/** One line of a table (`csv_line`). */
export const csvLine = (row: readonly string[], sign: string): string =>
  row
    .map((cell) =>
      cell.includes(sign) || /["\n\r]/.test(cell)
        ? `"${cell.replaceAll('"', '""')}"`
        : cell,
    )
    .join(sign);

/** Where a table begins, and the sign between its cells. A first line with only
 * `sep=;` tells Excel the sign. */
export function tableStart(text: string): { table: string; sign: string } {
  const [first = '', own] = /^sep=([,;\t|])\r?(?:\n|$)/i.exec(text) ?? [];
  return own === undefined
    ? { table: text, sign: cellSign(text) }
    : { table: text.slice(first.length), sign: own };
}

/** Throws when nobody can tell which value of a table is which (`is_whole`). */
function checkWhole(raw: string): void {
  const text = raw.replace(/^\uFEFF+/, '').trimEnd();
  const { table, sign } = tableStart(text.trimStart());
  const { rows, open } = splitCells(table, sign);
  if (open !== null) {
    // The table is the end of the text, below empty lines and `sep=;`.
    const above = text.slice(0, text.length - table.length).split('\n').length - 1;
    throw new Error(
      `A quotation mark in line ${String(above + open + 1)} of the table is never closed, so nobody can tell where its rows end. Correct the table first.`,
    );
  }
  const [names = [], ...rest] = rows.filter(hasContent);
  // In a list with one column, no value can stand under another name.
  const moved = rest.find(
    (row) => names.length > 1 && hasContent(row.slice(names.length)),
  );
  if (moved !== undefined)
    throw new Error(
      `The line ${quoted(csvLine(moved, sign))} has more cells than the first line has names. If a cell has a comma or a semicolon in it, put quotation marks around that cell.`,
    );
}

/** The rows of a table that are not empty, the first line too. */
export const cellsOf = (text: string, split: string): string[][] =>
  splitCells(text, split).rows;

/** Also the line, counted from 0, with a quotation mark that is never closed. */
function splitCells(
  text: string,
  split: string,
): { rows: string[][]; open: number | null } {
  const rows: string[][] = [[]];
  let cell = '';
  let quoted = false;
  let line = 0;
  let opened = 0;
  const endCell = (): void => {
    rows.at(-1)?.push(cell);
    cell = '';
  };
  for (let i = 0; i < text.length; i++) {
    const c = text.charAt(i);
    if (c === '\n') line++;
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (c === '"') quoted = false;
      else cell += c;
    } else if (c === '"' && cell === '') {
      quoted = true;
      opened = line;
    } else if (c === split) endCell();
    else if (c === '\n') {
      endCell();
      rows.push([]);
    } else if (c !== '\r') cell += c;
  }
  endCell();
  // An empty line is no row. One with empty cells is.
  return {
    rows: rows.filter((row) => row.length > 1 || hasContent(row)),
    open: quoted ? opened : null,
  };
}

export const hasContent = (row: readonly string[]): boolean =>
  row.some((cell) => cell.trim() !== '');

/**
 * The names of the columns in the first line. Two columns with one name get
 * numbers, `Price (1)` and `Price (2)`: nobody can tell which of them `Price`
 * would be. Mirrors Rust `data::table_of`.
 */
export function columnNames(first: readonly string[]): string[] {
  const names = first.map((name, i) => name.trim() || `column${String(i + 1)}`);
  const times = new Map<string, number>();
  for (const name of names) times.set(name, (times.get(name) ?? 0) + 1);
  const taken = new Set(names);
  return names.map((name) => {
    if (times.get(name) === 1) return name;
    let number = 1;
    while (taken.has(`${name} (${String(number)})`)) number++;
    const own = `${name} (${String(number)})`;
    taken.add(own);
    return own;
  });
}

/**
 * The names of a table that has no rows, as a row with empty cells. Mirrors
 * Rust `data::names_alone`.
 */
function namesAlone(raw: string, how: ReadAs, value: Value): Row | null {
  if (how !== 'csv' || !Array.isArray(value) || value.length > 0) return null;
  const text = raw.replace(/^\uFEFF+/, '').trim();
  const { table, sign } = tableStart(text);
  const [first] = cellsOf(table, sign).filter(hasContent);
  if (first === undefined) return null;
  const head = new Row();
  for (const name of columnNames(first)) head.fields.set(name, '');
  return head;
}

/** These only choose items, or their order. */
const KEEPS_FIELDS = new Set(['keep', 'sort', 'first', 'unique', 'new']);

function readCsv(text: string): Value {
  const { table, sign } = tableStart(text);
  const [first = [], ...rest] = cellsOf(table, sign).filter(hasContent);
  const names = columnNames(first);
  return rest.map((row) => {
    const item = new Row();
    names.forEach((name, i) => item.fields.set(name, row[i] ?? ''));
    return item;
  });
}

/** The data, and whether it was plain text with one item for each line. */
/**
 * Whether a text is a table from a spreadsheet: every line has as many cells
 * as the first one, which names them. The editor then reads it as a table.
 */
export function looksLikeTable(raw: string): boolean {
  const text = tableStart(raw.replace(/^\uFEFF+/, '').trim()).table;
  if (/^[{[]/.test(text) || text.includes('```')) return false;
  const lines = text.split(/\r?\n/).filter((line) => line.trim() !== '');
  if (lines.length < 2) return false;
  return ['\t', ';', ','].some((split) => {
    const names = (lines[0] ?? '').split(split).map((name) => name.trim());
    return (
      names.length > 1 &&
      new Set(names).size === names.length &&
      // A sentence with a comma is no list of names.
      names.every((name) => name !== '' && name.length <= 40 && !/[.!?]$/.test(name)) &&
      // Quoted cells may hold the sign itself, so they can only have more.
      lines.every((line) => {
        const cells = line.split(split).length;
        return cells === names.length || (line.includes('"') && cells > names.length);
      }) &&
      // Two short lines with one comma each can be anything.
      (names.length > 2 || split !== ',' || !/, /.test(lines[0] ?? ''))
    );
  });
}

/** The text begins with JSON whose end is missing: it is not whole itself, or the ```
 * fence around it never closes. */
function isHalfJson(text: string): boolean {
  if (/^[{[]/.test(text)) return true;
  const fence = text.indexOf('```');
  const line = fence < 0 ? -1 : text.indexOf('\n', fence);
  if (line < 0) return false;
  const body = text.slice(line + 1);
  return /^\s*[{[]/.test(body) && !body.includes('```');
}

/** `isShown`: its rows are only written for people. */
function read(
  raw: string,
  how: ReadAs,
  isShown = false,
): { value: Value; lines: boolean } {
  if (how === 'csv' && !isShown) checkWhole(raw);
  const text = raw.replace(/^\uFEFF+/, '').trim();
  if (how === 'csv') return { value: readCsv(text), lines: false };
  if (how === 'lines') return { value: readLines(text), lines: true };
  if (how === 'text') return { value: text, lines: false };
  const fence = /```[^\n]*\n([\s\S]*?)```/.exec(text);
  for (const candidate of [text, fence?.[1]]) {
    if (candidate === undefined) continue;
    if (/^\s*[{[]/.test(candidate) && hasLongNumber(candidate))
      throw new Error(LONG_NUMBER);
    try {
      return { value: fromJson(JSON.parse(candidate)), lines: false };
    } catch {
      // Not JSON: try the next reading.
    }
  }
  if (how === 'json' || isHalfJson(text))
    throw new Error(
      'The data is not complete JSON. It may have been cut off: ask the step before for fewer items.',
    );
  return { value: readLines(text), lines: true };
}

/** The data of a text, as a step reads it. */
export const readData = (text: string, how: ReadAs = 'auto'): Value =>
  read(text, how).value;

/** This reader rounds a number of more than 15 digits, and a run does not. */
const LONG_NUMBER =
  'The preview cannot show numbers this long exactly. A run keeps every digit.';
const hasLongNumber = (json: string): boolean =>
  (json.replace(/"(?:[^"\\]|\\.)*"/g, '').match(/\d{16,}(?![\d.eE])/g) ?? []).some(
    (digits) => !Number.isSafeInteger(Number(digits)),
  );

function table(value: Value): { names: string[]; rows: string[][] } {
  const items = Array.isArray(value) ? value : [value];
  const names = new Set<string>();
  for (const item of items) {
    if (item instanceof Row) for (const key of item.fields.keys()) names.add(key);
    else names.add('value');
  }
  // Every cell is at least the sign after it.
  if (names.size * items.length > MAX_RESULT) throw new Error(TOO_LONG);
  const rows = items.map((item) =>
    [...names].map((name) => {
      if (item instanceof Row) return textOf(item.fields.get(name) ?? null);
      return name === 'value' ? textOf(item) : '';
    }),
  );
  return { names: [...names], rows };
}

/** What a text holds as a table: the names of its columns, when it says them,
 * and its rows (`as_table`). `own`: the sign between the cells of the table
 * that they are for. */
export function tableOf(
  raw: string,
  own?: string,
): { names: string[] | null; rows: string[][] } {
  const text = raw.replace(/^\uFEFF+/, '').trim();
  const inner = /```[^\n]*\n([\s\S]*?)```/.exec(text)?.[1]?.trim() ?? text;
  for (const candidate of [text, inner]) {
    let value: Value;
    try {
      value = fromJson(JSON.parse(candidate));
    } catch {
      continue;
    }
    if (value !== null && typeof value === 'object') return table(value);
  }
  if (isHalfJson(text))
    throw new Error('The data is not complete JSON. It may have been cut off.');
  const sign =
    own !== undefined && firstLine(inner).includes(own) ? own : cellSign(inner);
  return { names: null, rows: cellsOf(inner, sign) };
}

function write(value: Value, how: WriteAs): string {
  if (how === 'auto')
    return value !== null && typeof value === 'object'
      ? toJson(value, '')
      : textOf(value);
  if (how === 'lines')
    return Array.isArray(value)
      ? value.map((item) => textOf(item).replace(/[\r\n]/g, ' ')).join('\n')
      : textOf(value);
  const { names, rows } = table(value);
  if (how === 'csv') {
    const cell = (text: string): string =>
      /[,"\n\r]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
    return [names, ...rows].map((row) => row.map(cell).join(',')).join('\n');
  }
  if (names.length === 0) return '';
  const line = (row: string[]): string =>
    `| ${row
      .map((c) => c.replace(/\r\n|[\r\n]/g, ' ').replaceAll('|', '\\|'))
      .join(' | ')} |`;
  return [line(names), `|${' --- |'.repeat(names.length)}`, ...rows.map(line)].join('\n');
}

/** In characters, as the engine counts: an emoji is one. */
const lengthOf = (text: string): number =>
  text.length <= MAX_RESULT ? text.length : Array.from(text).length;

export interface Changed {
  text: string;
  /** Items that came in and went out; null for a single value. */
  itemsIn: number | null;
  itemsOut: number | null;
  /** The items of "only new items" that this step handled. */
  fresh: string[];
}

function strict(template: string, vars: Record<string, string>): string {
  const result = renderPromptStrict(template, vars);
  if ('error' in result) throw new Error(result.error);
  return result.rendered;
}

/** The settings of a step that checks facts (`DataChange::check`). */
export const factCheckOf = (change: DataChange | undefined): FactCheck | undefined =>
  change?.changes.find((op) => op.op === 'check');

/** The text that a step checks: the source as it is, or a part of it. */
export function checkedText(change: DataChange, vars: Record<string, string>): string {
  const before = change.changes.slice(0, -1);
  if (before.length === 0) return strict(change.source, vars);
  return runDataChange({ ...change, changes: before, write: 'auto' }, vars).text;
}

export interface FactsChecked {
  text: string;
  evidence: Evidence;
  report: ClaimReport;
}

/** Compare the text of a step with its sources (`engine/facts.rs` `check`). */
export function checkFacts(
  change: DataChange,
  vars: Record<string, string>,
  read?: ReadSource,
  mails?: Mails,
): FactsChecked {
  const check = factCheckOf(change);
  if (check === undefined) throw new Error('This step has nothing to check.');
  const evidence = evidenceOf(check, vars, read, mails);
  const text = checkedText(change, vars);
  return { text, evidence, report: compareText(evidence, text) };
}

/** The result of a check, exactly as a condition reads it. */
export const factVerdict = (report: ClaimReport): 'PASS' | 'FAIL' =>
  report.pass ? 'PASS' : 'FAIL';

/** Whether a step writes the rows for people, and neither compares nor works out
 * a value (`only_shows`). */
function onlyShows({ changes, write }: DataChange): boolean {
  const last = changes.at(-1);
  const before = last?.op === 'text' ? changes.slice(0, -1) : changes;
  return (
    (last?.op === 'text' || write === 'table') &&
    before.every(({ op }) => op === 'fields' || op === 'sort' || op === 'first')
  );
}

/** Apply every change. Throws an error with a message for the person. */
export function runDataChange(
  change: DataChange,
  vars: Record<string, string>,
  seen: (key: string) => boolean = () => false,
  /** Of the results. Without one, what Orchevia writes is plain English. */
  language?: Language,
): Changed {
  if (factCheckOf(change) !== undefined)
    return {
      text: factVerdict(checkFacts(change, vars).report),
      itemsIn: null,
      itemsOut: null,
      fresh: [],
    };
  const raw = strict(change.source, vars);
  const source = read(raw, change.read ?? 'auto', onlyShows(change));
  let value = source.value;
  const count = (v: Value): number | null => (Array.isArray(v) ? v.length : null);
  if ((count(value) ?? 0) > MAX_ITEMS)
    throw new Error(`A step can change up to ${String(MAX_ITEMS)} items at once.`);
  let itemsIn = count(value);
  let itemsOut = itemsIn;
  const handled: Handled = { seen, keys: null, done: [], language };
  let head = namesAlone(raw, change.read ?? 'auto', value);
  let own: ReadonlySet<string> = new Set();
  change.changes.forEach((op, index) => {
    try {
      if (head !== null && op.op === 'pick') {
        const missing = missingNames(op, fieldsOf(head, language !== undefined));
        if (missing !== '') throw new Error(missing);
      }
      // After another change the fields can have other names.
      if (!KEEPS_FIELDS.has(op.op)) head = null;
      if (op.op === 'text') value = sayOwn(value, own, language);
      own = ownAfter(op, Array.isArray(value), own);
      value = apply(value, op, vars, handled);
    } catch (error) {
      throw new Error(`Change ${String(index + 1)}: ${(error as Error).message}`, {
        cause: error,
      });
    }
    itemsIn ??= count(value);
    // Items written as one text are still that many items.
    if (op.op !== 'text') itemsOut = count(value);
  });
  value = sayOwn(value, own, language);
  // Plain lines stay plain lines, for people and for the next step.
  const how = change.write ?? 'auto';
  const plain =
    source.lines &&
    Array.isArray(value) &&
    value.every((item) => typeof item === 'string');
  const text = write(value, how === 'auto' && plain ? 'lines' : how);
  if (lengthOf(text) > MAX_RESULT) throw new Error(TOO_LONG);
  settle(handled);
  return {
    text,
    itemsIn,
    itemsOut,
    fresh: handled.done,
  };
}

/** The name that a field has afterwards. */
const nameOf = ({ from, to }: FieldPick): string => to?.trim() || from.trim();

/** The parts of a path, none when it is no path. */
const partsOf = (path: string): string[] =>
  pathProblem(path) === null ? pathParts(path) : [];

/**
 * The fields with sentences that this step itself wrote, after one more change
 * (`own_after`). The changes compare them in plain English, whatever the
 * language of the results is. An empty name is the whole value.
 */
function ownAfter(
  op: DataOp,
  isList: boolean,
  own: ReadonlySet<string>,
): ReadonlySet<string> {
  const without = (names: string[], ...more: string[]): Set<string> =>
    new Set([...[...own].filter((name) => !names.includes(name)), ...more]);
  switch (op.op) {
    case 'pick':
      return without(
        op.values.map(({ name }) => name.trim()),
        PROBLEMS,
      );
    case 'match':
      return without((op.take ?? []).map(nameOf), WHY);
    case 'days':
    case 'calc':
      return without([op.to.trim()]);
    case 'fields': {
      const now = new Set<string>();
      for (const field of op.fields) {
        const parts = partsOf(field.from);
        const isOwn =
          own.has(field.from.trim()) || (parts.length === 1 && own.has(parts[0] ?? ''));
        if (isOwn) now.add(nameOf(field));
        else now.delete(nameOf(field));
      }
      return now;
    }
    case 'take': {
      // In a list, the number of the item comes first.
      const [name, ...deeper] = partsOf(op.path).slice(isList ? 1 : 0);
      if (name === undefined) return own;
      return new Set(own.has(name) && deeper.length === 0 ? [''] : []);
    }
    case 'total':
      return new Set(
        [...own].filter((name) => name !== '' && name === (op.by ?? '').trim()),
      );
    case 'text':
    case 'check':
      return new Set();
    case 'keep':
    case 'sort':
    case 'first':
    case 'unique':
    case 'new':
      return own;
  }
}

/** These fields of each item for people (`say_own`). */
function sayOwn(
  value: Value,
  own: ReadonlySet<string>,
  language: Language | undefined,
): Value {
  if (own.size === 0 || language === undefined) return value;
  if (Array.isArray(value)) return value.map((item) => sayOwn(item, own, language));
  if (typeof value === 'string') return own.has('') ? inResults(value, language) : value;
  if (!(value instanceof Row)) return value;
  const row = new Row();
  for (const [name, field] of value.fields)
    row.fields.set(
      name,
      own.has(name) && typeof field === 'string' ? inResults(field, language) : field,
    );
  return row;
}

function list(value: Value): Value[] {
  if (Array.isArray(value)) return value;
  if (value === null) return [];
  const inside =
    value instanceof Row
      ? [...value.fields].find(([, item]) => Array.isArray(item))?.[0]
      : undefined;
  throw new Error(
    inside === undefined
      ? 'this needs a list, but the data is a single value.'
      : `this needs a list, but the data is one record. Its list is in '${inside}': add 'Take a part' with '${inside}' before.`,
  );
}

/**
 * What "only new items" let through, as the keys of the items that are still
 * in the list (`Handled` in `data.rs`). An item that 'Keep the first few' or a filter
 * leaves out was not handled, so the next run gets it again.
 */
interface Handled {
  seen: (key: string) => boolean;
  /** For each item its own and those of its duplicates. */
  keys: string[][] | null;
  done: string[];
  language: Language | undefined;
}

function settle(handled: Handled): void {
  for (const key of (handled.keys ?? []).flat()) handled.done.push(key);
  handled.keys = null;
}

function follow(handled: Handled, picked: number[]): void {
  const { keys } = handled;
  if (keys !== null) handled.keys = picked.flatMap((at) => (keys[at] ? [keys[at]] : []));
}

function pickItems(
  items: Value[],
  op: Extract<DataOp, { op: 'keep' | 'sort' | 'first' | 'unique' | 'new' }>,
  vars: Record<string, string>,
  handled: Handled,
): Value[] {
  let picked = items.map((_, at) => at);
  const part = (at: number, field: string | undefined): Value =>
    lookUp(items[at] ?? null, field ?? '') ?? null;
  switch (op.op) {
    case 'keep': {
      const value = needsValue(op.test) ? strict(op.value ?? '', vars) : '';
      const wanted = COMPARES_SIZE.has(op.test)
        ? sizeToCompare(
            value,
            picked.map((at) => part(at, op.field)),
          )
        : value;
      const forms = formsOfReason(wanted, handled.language);
      picked = picked.filter((at) =>
        passes(part(at, op.field), op.test, wanted, op.exact, forms),
      );
      break;
    }
    case 'sort': {
      const keyed = picked.map((at) => ({ key: part(at, op.field), at }));
      const numbers = keyed.every(({ key }) => isEmpty(key) || numberOf(key) !== null);
      const compare = (a: Value, b: Value): number => {
        if (isEmpty(a) || isEmpty(b)) return Number(isEmpty(a)) - Number(isEmpty(b));
        const [x, y] = numbers
          ? [numberOf(a) ?? 0, numberOf(b) ?? 0]
          : [textOf(a).toLowerCase(), textOf(b).toLowerCase()];
        const order = x < y ? -1 : x > y ? 1 : 0;
        return op.descending === true ? -order : order;
      };
      picked = keyed.sort((a, b) => compare(a.key, b.key)).map(({ at }) => at);
      break;
    }
    case 'first':
      picked = picked.slice(0, op.count);
      break;
    case 'unique':
    case 'new': {
      const known = new Map<string, number>();
      picked = picked.filter((at) => {
        const key = textOf(part(at, op.field));
        if (op.op === 'new' && handled.seen(key)) return false;
        const stays = known.get(key);
        if (stays === undefined) {
          known.set(key, at);
          return true;
        }
        // A duplicate is handled with the item that stays for it.
        if (op.op === 'unique')
          handled.keys?.[stays]?.push(...(handled.keys[at]?.splice(0) ?? []));
        return false;
      });
      if (op.op === 'new') {
        settle(handled);
        handled.keys = [...known.keys()].map((key) => [key]);
        return picked.map((at) => items[at] ?? null);
      }
      break;
    }
  }
  follow(handled, picked);
  return picked.map((at) => items[at] ?? null);
}

/** Reads a field of a record. `byOtherNames`: a column can also have its name in
 * another language, such as `Klant` for `Customer`. Only a workflow with a
 * language of the results reads them. */
function fieldsOf(record: Row, byOtherNames: boolean): FieldOf {
  return (path) => {
    const own = lookUp(record, path);
    return {
      own: own === undefined ? undefined : foundIn(own),
      others: (byOtherNames ? [...record.fields] : [])
        .filter(([name]) => name.trim() !== path.trim() && isSameColumn(path, name))
        .map(([column, value]) => ({ column, found: foundIn(value) })),
    };
  };
}

/** A number in JSON stays a number, so that nobody reads its point in the style
 * of the texts. */
const foundIn = (value: Value): Found =>
  typeof value === 'number' ? value : textOf(value);

/** The values of one item, as the fields of a record. */
function pickedFrom(
  item: Value,
  picks: Picks,
  inList: boolean,
  byOtherNames: boolean,
): Row {
  const row = new Row();
  if (item instanceof Row)
    for (const [name, value] of item.fields) row.fields.set(name, value);
  else if (inList) row.fields.set(ITEM_TEXT, item);
  const { values, problems } = pickValues(
    foundIn(item),
    picks,
    item instanceof Row ? fieldsOf(item, byOtherNames) : undefined,
  );
  if (picks.strict === true && problems.length > 0) throw new Error(problems.join(' '));
  for (const [name, text] of values) row.fields.set(name, text);
  row.fields.set(PROBLEMS, problems.join(' '));
  return row;
}

/** The item with more fields. A plain text becomes the field `text`. */
function withFields(item: Value, more: [name: string, value: Value][]): Row {
  const row = new Row();
  if (item instanceof Row)
    for (const [name, value] of item.fields) row.fields.set(name, value);
  else row.fields.set(ITEM_TEXT, item);
  for (const [name, value] of more) row.fields.set(name.trim(), value);
  return row;
}

const fieldText = (item: Value, path: string): string =>
  textOf(lookUp(item, path) ?? null);

/** What a step before says is wrong with an entry, see `pick.ts`. */
const problemsOf = (item: Value): string =>
  item instanceof Row ? textOf(item.fields.get(PROBLEMS) ?? null).trim() : '';

/** Every item of a list, or the one record, with a change. */
const each = (value: Value, change: (item: Value) => Value): Value =>
  value instanceof Row ? change(value) : list(value).map(change);

function withEntries(items: Value[], op: Match, vars: Record<string, string>): Value[] {
  const others = list(read(strict(op.with, vars), op.read ?? 'auto').value);
  if (others.length > MAX_ITEMS)
    throw new Error(`a list can have up to ${String(MAX_ITEMS)} items.`);
  const found = matchRows(
    items.map((item) => op.pairs.map(({ own }) => fieldText(item, own))),
    others.map((item) => op.pairs.map(({ other: path }) => fieldText(item, path))),
    op.pairs,
    { own: items.map(problemsOf), others: others.map(problemsOf) },
  );
  return items.map((item, at) => {
    const one = found[at];
    const entry = one?.entry ?? null;
    return withFields(item, [
      ...(op.take ?? []).map((field): [string, Value] => [
        nameOf(field),
        (entry === null ? undefined : lookUp(others[entry] ?? null, field.from)) ?? '',
      ]),
      [MATCH, one?.match ?? 'none'],
      [WHY, one?.why ?? ''],
    ]);
  });
}

function apply(
  value: Value,
  op: DataOp,
  vars: Record<string, string>,
  handled: Handled,
): Value {
  if (op.op === 'take' && Array.isArray(value)) {
    // One item of the list: the others were not handled.
    const first = pathParts(op.path)[0];
    if (first !== undefined && /^\d+$/.test(first)) follow(handled, [Number(first)]);
  }
  if (op.op === 'take' || op.op === 'total' || op.op === 'text') settle(handled);
  switch (op.op) {
    // `runDataChange` does it with the whole text.
    case 'check':
      throw new Error('check the facts last.');
    case 'take': {
      const part = lookUp(value, op.path);
      if (part !== undefined) return part;
      if (value instanceof Row && value.fields.size > 0)
        throw new Error(
          `there is no '${op.path}'. The data has: ${[...value.fields.keys()].slice(0, 8).join(', ')}.`,
        );
      throw new Error(`there is no '${op.path}' in the data.`);
    }
    case 'pick':
      return Array.isArray(value)
        ? value.map((item) => pickedFrom(item, op, true, handled.language !== undefined))
        : pickedFrom(value, op, false, handled.language !== undefined);
    case 'keep':
    case 'sort':
    case 'first':
    case 'unique':
    case 'new':
      return pickItems(list(value), op, vars, handled);
    case 'fields': {
      const pick = (item: Value): Row => {
        const row = new Row();
        for (const field of op.fields)
          row.fields.set(nameOf(field), lookUp(item, field.from) ?? null);
        return row;
      };
      return value instanceof Row ? pick(value) : list(value).map(pick);
    }
    case 'days':
      return each(value, (item) => {
        const text = fieldText(item, op.field);
        const days = daysBetween(vars['run.date'] ?? '', text, op.since === true);
        return withFields(item, [[op.to, days]]);
      });
    case 'calc':
      return each(value, (item) => {
        const [left, right] = [fieldText(item, op.left), fieldText(item, op.right)];
        return withFields(item, [[op.to, calculated(left, op.how, right, op.places)]]);
      });
    case 'match':
      return withEntries(list(value), op, vars);
    case 'total': {
      const items = list(value);
      const by = (op.by ?? '').trim();
      const { places } = op;
      const totalOf = (own: Value[]): Value =>
        places !== undefined && op.what === 'sum'
          ? exactSum(
              own.map((item) => fieldText(item, op.field ?? '')),
              places,
            )
          : total(op.what, op.field ?? '', own);
      if (by === '') return totalOf(items);
      const groups = new Map<string, { group: Value; items: Value[] }>();
      for (const item of items) {
        const group = lookUp(item, by) ?? null;
        const known = groups.get(textOf(group));
        if (known) known.items.push(item);
        else groups.set(textOf(group), { group, items: [item] });
      }
      return [...groups.values()].map(({ group, items: own }) => {
        const row = new Row();
        row.fields.set(by, group);
        // `count` for each `count` needs two names.
        const name = op.what === by ? 'total' : op.what;
        row.fields.set(name, totalOf(own));
        return row;
      });
    }
    case 'text': {
      if (value === null || (Array.isArray(value) && value.length === 0))
        return strict(op.empty ?? '', vars);
      const names = referencedVariables(op.template).filter(isItemReference);
      const own = { ...vars };
      let length = 0;
      // `item` is the whole one, in a list of plain values.
      const local = new Set(op.local?.map((field) => field.trim()));
      const part = (item: Value, path: string): string => {
        const found = lookUp(item, path) ?? null;
        const text = textOf(found);
        if (handled.language === undefined || !local.has(path || 'item')) return text;
        // The point of a number in JSON is always one of decimals.
        const number = typeof found === 'number' ? plainDecimal(text) : null;
        return localForm(
          number === null ? text : decimalText(unmistaken(number)),
          handled.language,
        );
      };
      const line = (item: Value, index = 0): string => {
        for (const name of names)
          own[name] =
            name === ITEM_NUMBER
              ? String(index + 1)
              : part(item, name.replace(/^item\.?/, ''));
        const text = strict(op.template, own);
        length += Array.from(text).length + 1;
        // The last line has no line break after it.
        if (length > MAX_RESULT + 1) throw new Error(TOO_LONG);
        return text;
      };
      return value instanceof Row || ['string', 'number'].includes(typeof value)
        ? line(value)
        : list(value)
            .map((item, index) => line(item, index))
            .join('\n');
    }
  }
}

/** Counts the items: 1, 2, 3… */
export const ITEM_NUMBER = 'itemIndex';

/** `{{item}}`, `{{item.title}}` or `{{itemIndex}}` in the text of a change. */
export const isItemReference = (name: string): boolean =>
  name === 'item' || name === ITEM_NUMBER || name.startsWith('item.');

const COMPARES_SIZE: ReadonlySet<DataTest> = new Set([
  'greater',
  'less',
  'atLeast',
  'atMost',
]);

/** The number in `7 days`. */
const NUMBER_OF_DAYS = /^(\d+)\s*(?:days?|dag|dagen|tag|tagen?|jours?|días?|dias?)$/iu;

/** Two amounts beside each other: `90.00 EUR` and `100 EUR`, or only `100`. Two
 * currencies have no order. */
function compareAmounts(a: Money, b: Money): number | null {
  const same =
    b.currencies.length === 0 || a.currencies.join(' ') === b.currencies.join(' ');
  return same ? compareDecimals(a.amount, b.amount) : null;
}

/**
 * What a size is compared with. Numbers beside something that is no number
 * would leave out every item without a word, so that is an error
 * (`size_to_compare`).
 */
function sizeToCompare(wanted: string, all: Value[]): string {
  if (textNumber(wanted) !== null) return wanted;
  const filled = all.map(textOf).filter((text) => text.trim() !== '');
  const amounts = filled.map(moneyOfPlain);
  // Texts such as dates are compared as texts.
  if (amounts.every((money) => money === null)) return wanted;
  const text = wanted.trim();
  const number = NUMBER_OF_DAYS.exec(text)?.[1];
  if (number !== undefined) return number;
  if (amounts.includes(null)) return wanted;
  const inCurrency = amounts.some((money) => (money?.currencies.length ?? 0) > 0);
  if (inCurrency && moneyOfPlain(wanted) !== null) return wanted;
  if (text === '')
    throw new Error('there is no number to compare with. Write one, such as 7.');
  throw new Error(`${quoted(text)} is not a number. Write only the number, such as 7.`);
}

export function passes(
  found: Value,
  test: DataTest,
  wanted: string,
  exact = false,
  /** With the other ways to write a reason of a step before. */
  forms: readonly string[] = [wanted],
): boolean {
  const a = numberOf(found);
  const b = textNumber(wanted);
  const same =
    !exact && a !== null && b !== null ? a === b : forms.includes(textOf(found));
  const has = forms.some((one) =>
    Array.isArray(found)
      ? found.some((item) => textOf(item) === one)
      : textOf(found).includes(one),
  );
  const order = (): number | null => {
    if (a !== null && b !== null) return a - b;
    const [own, other] = [moneyOfPlain(textOf(found)), moneyOfPlain(wanted)];
    if (own !== null && other !== null) return compareAmounts(own, other);
    if (a !== null || b !== null || isEmpty(found)) return null;
    const text = textOf(found);
    return text < wanted ? -1 : text > wanted ? 1 : 0;
  };
  switch (test) {
    case 'is':
      return same;
    case 'isNot':
      return !same;
    case 'contains':
      return has;
    case 'notContains':
      return !has;
    case 'greater':
      return (order() ?? 0) > 0;
    case 'less':
      return (order() ?? 0) < 0;
    case 'atLeast':
      return (order() ?? -1) >= 0;
    case 'atMost':
      return (order() ?? 1) <= 0;
    case 'empty':
      return isEmpty(found);
    case 'notEmpty':
      return !isEmpty(found);
  }
}

function total(what: Total, field: string, items: Value[]): Value {
  if (what === 'count') return items.length;
  const numbers: number[] = [];
  for (const item of items) {
    const found = lookUp(item, field) ?? null;
    if (isEmpty(found)) continue;
    const value = numberOf(found);
    if (value === null)
      throw new Error(
        `'${Array.from(textOf(found)).slice(0, 40).join('')}' is not a number.`,
      );
    numbers.push(value);
  }
  if (numbers.length === 0) return what === 'sum' ? 0 : null;
  const sum = numbers.reduce((a, b) => a + b, 0);
  if (what === 'average') return tidy(sum / numbers.length);
  if (what === 'smallest') return tidy(numbers.reduce((a, b) => Math.min(a, b)));
  if (what === 'largest') return tidy(numbers.reduce((a, b) => Math.max(a, b)));
  return tidy(sum);
}

/** What is wrong with the settings. Mirrors Rust `data::problems`. */
export function dataChangeProblems(change: DataChange): string[] {
  const found: string[] = [];
  // A text as it is can be the text that a step writes.
  const writes = (change.write ?? 'auto') !== 'auto' || change.read === 'text';
  if (change.changes.length === 0 && !writes)
    found.push('Add at least one change, or choose how to write the result.');
  if (change.changes.length > MAX_CHANGES)
    found.push(`Use at most ${String(MAX_CHANGES)} changes in one step.`);
  change.changes.forEach((op, index) => {
    const say = (text: string): number =>
      found.push(`Change ${String(index + 1)}: ${text}`);
    let paths: string[] = [];
    switch (op.op) {
      case 'take':
        if (op.path.trim() === '') say("write which part to take, such as 'items'.");
        paths = [op.path];
        break;
      case 'keep':
        if (needsValue(op.test) && (op.value ?? '') === '')
          say('enter the value to compare with.');
        paths = [op.field ?? ''];
        break;
      case 'fields':
        if (op.fields.length === 0 || op.fields.some((f) => f.from.trim() === ''))
          say('name each field to keep.');
        paths = op.fields.map((f) => f.from);
        break;
      case 'first':
        if (op.count === 0) say('keep at least one item.');
        break;
      case 'sort':
      case 'unique':
      case 'new':
        paths = [op.field ?? ''];
        break;
      case 'days': {
        if (op.field.trim() === '') say('choose the field with the date.');
        const problem = fieldNameProblem(op.to);
        if (problem !== null) say(problem);
        paths = [op.field];
        break;
      }
      case 'calc': {
        if (op.left.trim() === '' || op.right.trim() === '') say('choose both numbers.');
        const problem = fieldNameProblem(op.to);
        if (problem !== null) say(problem);
        if ((op.places ?? 0) > MAX_DECIMALS)
          say(`use at most ${String(MAX_DECIMALS)} decimals.`);
        paths = [op.left, op.right];
        break;
      }
      case 'match':
        for (const problem of matchProblems(op)) say(problem);
        paths = [
          ...op.pairs.flatMap(({ own, other }) => [own, other]),
          ...(op.take ?? []).map(({ from }) => from),
        ];
        break;
      case 'total':
        if ((op.places ?? 0) > MAX_DECIMALS)
          say(`use at most ${String(MAX_DECIMALS)} decimals.`);
        paths = op.what === 'count' ? [op.by ?? ''] : [op.field ?? '', op.by ?? ''];
        break;
      case 'text':
        if (op.template.trim() === '') say('write the text for each item.');
        paths = op.local ?? [];
        break;
      case 'pick':
        for (const problem of pickProblems(op, pathProblem)) say(problem);
        break;
      case 'check':
        for (const problem of factCheckProblems(op)) say(problem);
        if (index < change.changes.length - 1) say('check the facts last.');
        if (change.changes.slice(0, index).some((one) => one.op !== 'take'))
          say("only 'Take a part' can stand before it.");
        if ((change.write ?? 'auto') !== 'auto')
          say('its result is PASS or FAIL, so it cannot be written another way.');
        break;
    }
    for (const path of paths) {
      const problem = pathProblem(path);
      if (problem !== null) say(problem);
    }
  });
  if (change.changes.filter((op) => op.op === 'new').length > 1)
    found.push("Use 'Keep only new items' once in a step.");
  return found;
}

/** Run variables a step reads, without `{{item…}}`. Mirrors Rust `data::referenced`. */
export function dataChangeReferences(change: DataChange): string[] {
  const names = new Set(referencedVariables(change.source));
  for (const op of change.changes) {
    if (op.op === 'check')
      for (const template of factCheckTemplates(op))
        for (const name of referencedVariables(template)) names.add(name);
    if (op.op === 'days') names.add('run.date');
    if (op.op === 'match')
      for (const name of referencedVariables(op.with)) names.add(name);
    if (op.op === 'text')
      for (const name of referencedVariables(op.empty ?? '')) names.add(name);
    const text =
      op.op === 'keep' && needsValue(op.test)
        ? (op.value ?? '')
        : op.op === 'text'
          ? op.template
          : '';
    for (const name of referencedVariables(text))
      if (op.op !== 'text' || !isItemReference(name)) names.add(name);
  }
  return [...names].sort();
}

/** Field names of the first items, to suggest while someone types. */
export function dataFields(change: DataChange, vars: Record<string, string>): string[] {
  try {
    const { text } = runDataChange({ ...change, write: 'auto' }, vars);
    const value = fromJson(JSON.parse(text));
    const rows = Array.isArray(value) ? value.slice(0, 20) : [value];
    const names = new Set<string>();
    for (const row of rows)
      if (row instanceof Row) for (const key of row.fields.keys()) names.add(key);
    return [...names].slice(0, 60);
  } catch {
    return [];
  }
}
