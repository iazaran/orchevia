import catalog from './assistants.json';

/** The names of the columns that templates and assistants read, without signs
 * and accents, in five languages. */
export const COLUMNS: ReadonlyMap<string, readonly string[]> = new Map(
  Object.entries(catalog.columns).map(([name, words]) => [name, words.split(' ')]),
);

/** A name of a column without signs and accents, in small letters. */
export const plainName = (name: string): string =>
  name
    .normalize('NFD')
    .replace(/[^\p{L}\p{N}]/gu, '')
    .toLowerCase();

/** Whether a column is the one that a template calls `wanted` (`is_same`). */
export const isSameColumn = (wanted: string, column: string): boolean =>
  COLUMNS.get(wanted.trim())?.includes(plainName(column)) === true;
