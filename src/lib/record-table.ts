/**
 * A table of records in a CSV file: read it, add rows and change one, and leave
 * everything else as it is. Twin of `crates/core/src/record_table.rs`, for the
 * preview in the editor and the browser version.
 */

import { hasContent } from './data-change';
import { columnKey, csvLine, noFormula } from './table-file';

interface Cell {
  /** With its quotes. */
  raw: string;
  text: string;
}

interface Line {
  from: number;
  to: number;
  cells: Cell[];
}

export interface RecordTable {
  exists: boolean;
  hasHeader: boolean;
  content: string;
  sign: string;
  lineEnd: string;
  columns: string[];
  rows: Line[];
}

export const tableName = (path: string): string => path.split(/[/\\]/).at(-1) ?? path;

/** How the cells of a new table are separated. `null`: the file is no table. */
export function signOf(path: string): string | null {
  if (/\.csv$/i.test(path)) return ',';
  return /\.tsv$/i.test(path) ? '\t' : null;
}

/** The sign between the cells of the first line. */
function usualSign(text: string): string {
  let inside = false;
  let hasText = false;
  const counts = new Map([
    [',', 0],
    [';', 0],
    ['\t', 0],
  ]);
  for (const c of text) {
    if (c === '"') inside = !inside;
    if (!/[ \t\n\r\f]/.test(c)) hasText = true;
    if (c === '\n' && !inside && hasText) break;
    const count = counts.get(c);
    if (count !== undefined && !inside) counts.set(c, count + 1);
  }
  let most = ',';
  for (const [sign, count] of counts) if (count > (counts.get(most) ?? 0)) most = sign;
  return most;
}

function unquoted(raw: string): string {
  if (!raw.startsWith('"')) return raw;
  const [, inner = '', rest = ''] = /^"((?:[^"]|"")*)"?([^]*)$/.exec(raw) ?? [];
  return inner.replaceAll('""', '"') + rest;
}

/** Throws the number of the line with a quotation mark that is never closed. */
function linesOf(text: string, start: number, sign: string): Line[] {
  const lines: Line[] = [];
  let cells: Cell[] = [];
  let lineStart = start;
  let cellStart = start;
  let quoted = -1;
  const cell = (to: number): void => {
    const raw = text.slice(cellStart, to);
    cells.push({ raw, text: unquoted(raw) });
  };
  for (let at = start; at < text.length; at++) {
    const c = text[at];
    if (quoted >= 0) {
      if (c !== '"') continue;
      if (text[at + 1] === '"') at++;
      else quoted = -1;
    } else if (c === '"' && at === cellStart) quoted = at;
    else if (c === sign) {
      cell(at);
      cellStart = at + 1;
    } else if (c === '\n') {
      const to = at > cellStart && text[at - 1] === '\r' ? at - 1 : at;
      cell(to);
      lines.push({ from: lineStart, to, cells });
      cells = [];
      lineStart = at + 1;
      cellStart = at + 1;
    }
  }
  if (quoted >= 0) throw new RangeError(String(text.slice(0, quoted).split('\n').length));
  if (lineStart < text.length) {
    const to =
      text.endsWith('\r') && cellStart < text.length ? text.length - 1 : text.length;
    cell(to);
    lines.push({ from: lineStart, to, cells });
  }
  return lines;
}

/** Read the table. One that is not there yet gets the columns `fresh`. */
export function openTable(
  path: string,
  found: string | null,
  fresh: readonly string[],
): RecordTable {
  const usual = signOf(path);
  if (usual === null) throw new Error('Choose a table that ends in .csv or .tsv.');
  const content = found ?? '';
  const name = tableName(path);
  const table: RecordTable = {
    exists: found !== null,
    hasHeader: false,
    content,
    sign: usual,
    lineEnd: '\n',
    columns: [...fresh],
    rows: [],
  };
  let start = content.startsWith('\uFEFF') ? 1 : 0;
  if (usual === ',') {
    table.sign = usualSign(content.slice(start));
    // A first line with only this tells Excel the sign.
    const [first, sign] =
      /^sep=([,;\t|])(?:\r?\n|\r?$)/i.exec(content.slice(start)) ?? [];
    if (first !== undefined && sign !== undefined) {
      table.sign = sign;
      start += first.length;
    }
  }
  let lines: Line[];
  try {
    lines = linesOf(content, start, table.sign);
  } catch (error) {
    if (!(error instanceof RangeError)) throw error;
    throw new Error(
      `A quotation mark in line ${error.message} of “${name}” is never closed, so nobody can tell where its rows end. Correct the table first.`,
      { cause: error },
    );
  }
  const [head, ...rows] = lines.filter((line) =>
    hasContent(line.cells.map((cell) => cell.text)),
  );
  const long = content.split('\r\n').length - 1;
  if (long * 2 > content.split('\n').length - 1) table.lineEnd = '\r\n';
  if (head === undefined) return table;
  table.hasHeader = true;
  table.columns = head.cells.map((cell) => cell.text.trim());
  table.rows = rows;
  return table;
}

export const cellOf = (table: RecordTable, row: number, column: number): string =>
  table.rows[row]?.cells[column]?.text ?? '';

/** A row as it stands in the file. */
export const rowText = (table: RecordTable, row: number): string => {
  const line = table.rows[row];
  return line === undefined ? '' : table.content.slice(line.from, line.to);
};

/** The table without these rows, each once and the last one like it. `null`: one of
 * them is not there as it was written (`leave_out`). */
export function leaveOut(table: RecordTable, lines: readonly string[]): string | null {
  const places = new Map<string, Line[]>();
  for (const row of table.rows) {
    const line = lineOf(
      table,
      row.cells.map(({ text }) => text),
    );
    places.set(line, [...(places.get(line) ?? []), row]);
  }
  const gone: Line[] = [];
  for (const line of lines) {
    const row = places.get(line)?.pop();
    if (row === undefined) return null;
    gone.push(row);
  }
  let { content } = table;
  for (const { from, to } of gone.sort((a, b) => b.from - a.from))
    content = content.slice(0, from) + content.slice(to).replace(/^\r?\n/, '');
  return content;
}

/** The column of each field, by its name in any way of writing it. */
export function columnsOf(
  table: RecordTable,
  fields: readonly string[],
  name: string,
): number[] {
  const keys = table.columns.map(columnKey);
  const missing: string[] = [];
  const found: number[] = [];
  for (const field of fields) {
    const exact = table.columns.indexOf(field.trim());
    const key = columnKey(field);
    const alike = keys.flatMap((one, at) => (one === key ? [at] : []));
    const at = exact >= 0 ? exact : (alike[0] ?? -1);
    if (exact < 0 && alike.length > 1)
      throw new Error(
        `“${name}” has two columns for “${field}”: ${table.columns[at] ?? ''} and ${table.columns[alike[1] ?? 0] ?? ''}. Give one of them another name.`,
      );
    if (at >= 0) found.push(at);
    else missing.push(`“${field}”`);
  }
  if (missing.length > 0)
    throw new Error(
      `“${name}” has no column for ${missing.join(', ')}. Its columns are ${table.columns.join(', ')}. Add the missing ones to the first line of the table, or change the fields of the step. Nothing was written.`,
    );
  return found;
}

/** A new row as a line of this table. No cell can be a formula. */
export const lineOf = (table: RecordTable, cells: readonly string[]): string =>
  csvLine(cells.map(noFormula), table.sign);

/** A row with some cells changed. The others stay as they are written. */
export function changedLine(
  table: RecordTable,
  row: number,
  cells: ReadonlyMap<number, string>,
): string {
  const old = table.rows[row]?.cells ?? [];
  const count = Math.max(old.length, ...[...cells.keys()].map((at) => at + 1));
  return Array.from({ length: count }, (_, at) => {
    const text = cells.get(at);
    return text === undefined ? (old[at]?.raw ?? '') : lineOf(table, [text]);
  }).join(table.sign);
}

/** The first line, for a person. */
export const headOf = (table: RecordTable): string => csvLine(table.columns, table.sign);

/** The whole file with new rows at its end and other text in some rows. */
export function tableWith(
  table: RecordTable,
  added: readonly string[],
  changed: ReadonlyMap<number, string> = new Map(),
): string {
  let all = '';
  let from = 0;
  table.rows.forEach((line, at) => {
    const text = changed.get(at);
    if (text === undefined) return;
    all += table.content.slice(from, line.from) + text;
    from = line.to;
  });
  all += table.content.slice(from);
  if (added.length === 0) return all;
  if (all !== '' && all !== '\uFEFF' && !all.endsWith('\n')) all += table.lineEnd;
  if (!table.hasHeader) {
    // Excel takes a CSV file for one with old letters without it.
    if (all === '' && table.sign === ',') all += '\uFEFF';
    all += headOf(table) + table.lineEnd;
  }
  return all + added.map((line) => line + table.lineEnd).join('');
}
