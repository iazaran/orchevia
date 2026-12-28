/**
 * Rows for a table in a file, as a File step adds them. Twin of `rows_for`
 * and `table_file` in `crates/core/src/data.rs`.
 */

import {
  cellSign,
  cellsOf,
  csvLine,
  hasContent,
  tableOf,
  tableStart,
} from './data-change';

export { csvLine };

export interface NewRows {
  /** With the names of the columns first when the table has none yet. */
  lines: string;
  count: number;
  /** Fields that no column of the table has. */
  leftOut: string[];
}

/** A spreadsheet works out a cell that starts like a formula, also one that it
 * finds in the middle of this one when it splits the lines at another sign. */
export function noFormula(raw: string): string {
  const cell = raw.replace(/([,;\t\n\r])(?=[=+\-@＝＋－＠][^])/gu, '$1 ');
  // A number stays one, but `+1-2` is a sum.
  const formula =
    /^[\t\r]/.test(cell) || /^\s*(?:[=@＝＠]|[+\-＋－].*?[^0-9 .,%€$£])/su.test(cell);
  return formula ? `'${cell}` : cell;
}

export const columnKey = (name: string): string =>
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
  const isEmpty = start.trim() === '';
  // The names stand below a `sep=;` for Excel.
  const { table, sign: said } = tableStart(start.trimStart());
  const own = sign === '\t' || isEmpty ? sign : said;
  const isNew = table.trim() === '';
  const { names, rows: found } = tableOf(
    text,
    sign === '\t' || !isEmpty ? own : undefined,
  );
  const rows = names === null ? found.filter(hasContent) : found;
  if (isNew) {
    const all = names === null ? rows : [names, ...rows];
    return {
      lines: all.map((row) => csvLine(clean(row), own)).join('\n'),
      count: Math.max(0, all.length - 1),
      leftOut: [],
    };
  }
  const columns = cellsOf(table, own).find(hasContent) ?? [];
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
  places.forEach((place, at) => {
    const before = places.indexOf(place);
    if (place >= 0 && before < at)
      throw new Error(
        `The fields ${names[before] ?? ''} and ${names[at] ?? ''} both belong to the column ${columns[place] ?? ''}. Leave one of them out.`,
      );
  });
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
  const isTsv = sign === '\t';
  const { names, rows } = tableOf(text, isTsv ? sign : undefined);
  if (names !== null) return rowsFor('', text, sign, guard).lines;
  if (!guard) return text.trim();
  // Written again cell by cell, as the program that opens it splits them.
  const own = isTsv ? sign : cellSign(text);
  return rows.map((row) => csvLine(row.map(noFormula), own)).join('\n');
}
