/**
 * Rows for a table in a file, as a File step adds them. Twin of `rows_for`
 * and `table_file` in `crates/core/src/data.rs`.
 */

import { cellSign, cellsOf, tableOf } from './data-change';

export interface NewRows {
  /** With the names of the columns first when the table has none yet. */
  lines: string;
  count: number;
  /** Fields that no column of the table has. */
  leftOut: string[];
}

const csvLine = (row: readonly string[], sign: string): string =>
  row
    .map((cell) =>
      cell.includes(sign) || /["\n\r]/.test(cell)
        ? `"${cell.replaceAll('"', '""')}"`
        : cell,
    )
    .join(sign);

/** A spreadsheet works out a cell that starts like a formula. */
function noFormula(cell: string): string {
  const start = cell.trimStart().charAt(0);
  const formula =
    /^[\t\r]/.test(cell) ||
    start === '=' ||
    start === '@' ||
    ('+-＝＋－＠'.includes(start) && start !== '' && /[^0-9 +\-.,()/%€$£]/u.test(cell));
  return formula ? `'${cell}` : cell;
}

const columnKey = (name: string): string =>
  name.replace(/[^\p{Alphabetic}\p{N}]/gu, '').toLowerCase();

/** Rows for the end of a table that starts with `head`. `guard`: the text is
 * not all the person's own. */
export function rowsFor(
  head: string,
  text: string,
  sign: string,
  guard: boolean,
): NewRows {
  const start = head.replace(/^\uFEFF+/, '');
  const clean = (row: readonly string[]): string[] =>
    guard ? row.map(noFormula) : [...row];
  const { names, rows } = tableOf(text);
  if (start.trim() === '') {
    const all = names === null ? rows : [names, ...rows];
    return {
      lines: all.map((row) => csvLine(clean(row), sign)).join('\n'),
      count: Math.max(0, all.length - 1),
      leftOut: [],
    };
  }
  const own = sign === '\t' ? sign : cellSign(start);
  const columns = cellsOf(start, own)[0] ?? [];
  const keys = columns.map(columnKey);
  const line = (row: readonly string[]): string => csvLine(clean(row), own);
  if (names === null) {
    const [first] = rows;
    const again =
      first !== undefined &&
      first.length > 1 &&
      first.length === keys.length &&
      first.every((cell, i) => columnKey(cell) === keys[i]);
    const lines = (again ? rows.slice(1) : rows).map(line);
    return { lines: lines.join('\n'), count: lines.length, leftOut: [] };
  }
  let places = names.map((name) => {
    const same = columns.findIndex((column) => column.trim() === name.trim());
    const key = columnKey(name);
    return same >= 0 || key === '' ? same : keys.indexOf(key);
  });
  // A plain list has no names of its own.
  if (names.length === 1 && names[0] === 'value' && places[0] === -1) places = [0];
  if (names.length > 0 && places.every((place) => place < 0))
    throw new Error(
      `The table has none of these fields: ${names.join(', ')}. Its columns are ${columns.join(', ')}.`,
    );
  const lines = rows.map((row) => {
    const cells = columns.map(() => '');
    row.forEach((cell, i) => {
      const place = places[i] ?? -1;
      if (place >= 0) cells[place] = cell;
    });
    return line(cells);
  });
  return {
    lines: lines.join('\n'),
    count: lines.length,
    leftOut: names.filter((_, i) => (places[i] ?? -1) < 0),
  };
}

/** A text as the content of a new table file. JSON becomes a table. */
export function tableFile(text: string, sign: string, guard: boolean): string {
  const { names, rows } = tableOf(text);
  if (names !== null) return rowsFor('', text, sign, guard).lines;
  if (!guard || rows.every((row) => row.every((cell) => noFormula(cell) === cell)))
    return text.trim();
  const own = cellSign(text);
  return rows.map((row) => csvLine(row.map(noFormula), own)).join('\n');
}
