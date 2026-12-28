/**
 * A website export that a person showed once: a list on a website that has no
 * interface for programs. The TypeScript twin of the types and checks in
 * `crates/core/src/web_export.rs`; `src/test/web-export.json` pins both. Only
 * the app opens a website.
 */

export const MAX_EXPORT_PAGES = 50;
export const MAX_EXPORT_ROWS = 5000;
const MAX_NAME = 80;

export type ColumnKind = 'text' | 'number' | 'amount' | 'date' | 'empty';

export interface WebsiteColumn {
  /** Its name on the page, or `#3` for the third one without a name. */
  source: string;
  /** The name in the result. */
  name: string;
  kind: ColumnKind;
  read: boolean;
}

export type StopReason = 'signIn' | 'changed' | 'unclear' | 'refused' | 'failed';

/** Why nothing was read. */
export interface WebsiteStop {
  why: StopReason;
  message: string;
}

/** How the last time went. Never what was read. */
export interface LastRead {
  at: string;
  rows: number;
  pages: number;
  stopped?: WebsiteStop;
}

/** What the lists of the interface need to know about a saved export. */
export interface WebsiteExportInfo {
  id: string;
  name: string;
  /** `shop.example.com` */
  site: string;
  /** The names in the result. */
  columns: string[];
  steps: string[];
  maxPages: number;
  maxRows: number;
  updatedAt: string;
  last?: LastRead;
}

/** What was read. */
export interface WebsiteReading {
  columns: string[];
  rows: string[][];
  pages: number;
  /** What the person should know, although it worked. */
  notes: string[];
}

export type ReadOutcome = { reading: WebsiteReading } | { stopped: WebsiteStop };

export type ShowingStage = 'browse' | 'showing' | 'choosing' | 'chosen' | 'next';

export interface WebsitePreview {
  kind: 'table' | 'cards';
  name: string;
  columns: WebsiteColumn[];
  rows: string[][];
  /** Rows on this page of the list. */
  total: number;
  /** What leads to the next page. */
  next: string | null;
}

/** What the interface shows while a person shows an export. */
export interface WebsiteShowing {
  id: string;
  /** The saved export that is shown again or signed in to. */
  name: string | null;
  /** Only signing in again: there is nothing to show. */
  onlySignIn: boolean;
  stage: ShowingStage;
  site: string;
  /** The page that is open, without its query. */
  page: string;
  start: {
    address: string;
    query: { name: string; value: string }[];
    leftOut: string[];
  } | null;
  steps: string[];
  /** Another website that this one wants to open, usually to sign in. */
  asks: string | null;
  /** `asks` is only a part of this page: the check that nobody is a robot. */
  robotCheck: boolean;
  /** The website says that it does not work in this window. */
  refused: boolean;
  /** Websites that only want to show a part of this page. */
  parts: string[];
  signIn: boolean;
  note: string | null;
  preview: WebsitePreview | null;
  maxPages: number;
  maxRows: number;
}

export interface ShowingNow {
  showing: WebsiteShowing;
  /** The window is gone: `signedIn`, or what the person should know. */
  ended: string | null;
}

/** What a person can do in the dialog while showing. */
export type ShowingAction =
  | 'begin'
  | 'again'
  | 'list'
  | 'next'
  | 'keepNext'
  | 'onePage'
  | 'front'
  /** The answer about this website, the one that the person read. */
  | { allow: string }
  | { refuse: string }
  | { allowPart: string };

/** What the person decided at the end. */
export interface WebsiteDraft {
  name: string;
  columns: WebsiteColumn[];
  maxPages: number;
  maxRows: number;
  /** Query values of the first address to leave out. */
  dropped: string[];
}

/** The setting of a **Web page or service** step that reads a saved export. */
export interface WebsiteUse {
  exportId: string;
  /** Its name when it was chosen, for a computer that does not have it. */
  name: string;
  /** Absent is a table (CSV). */
  shape?: 'csv' | 'json';
}

const tooLong = (text: string, most: number): boolean =>
  Array.from(text).length > most || /\p{Cc}/u.test(text);

/** What is wrong with the choices of the person. Mirrors Rust `problems`. */
export function exportProblems(
  draft: Pick<WebsiteDraft, 'name' | 'columns' | 'maxPages' | 'maxRows'>,
): string[] {
  const found: string[] = [];
  if (draft.name.trim() === '') found.push('Give the export a name.');
  else if (tooLong(draft.name, MAX_NAME))
    found.push(`A name has up to ${String(MAX_NAME)} characters.`);
  const names = draft.columns.filter((c) => c.read).map((c) => c.name.trim());
  if (names.length === 0) found.push('Choose at least one column.');
  if (names.includes('')) found.push('Name each column you want.');
  const own = names.filter((name) => name !== '').map((name) => name.toLowerCase());
  if (new Set(own).size < own.length)
    found.push('Two columns have the same name. Give each its own.');
  const fits = (value: number, most: number): boolean =>
    Number.isInteger(value) && value >= 1 && value <= most;
  if (!fits(draft.maxPages, MAX_EXPORT_PAGES))
    found.push(`Read 1 to ${String(MAX_EXPORT_PAGES)} pages.`);
  if (!fits(draft.maxRows, MAX_EXPORT_ROWS))
    found.push(`Read 1 to ${String(MAX_EXPORT_ROWS)} rows.`);
  return found;
}

/** What is wrong with the setting of a step. Mirrors Rust `step_problems`. */
export function websiteStepProblems(chosen: WebsiteUse, alsoWeb: boolean): string[] {
  const found: string[] = [];
  if (chosen.exportId.trim() === '')
    found.push('Choose the website export that this step reads.');
  if (alsoWeb)
    found.push('This step reads a web address and a website export. Choose one.');
  return found;
}

/** Mirrors Rust `not_here`. */
export function websiteMissing(name: string): string {
  const which = name.trim() === '' ? '' : ` “${name.trim()}”`;
  return `The website export${which} is not saved on this computer. Show it here, or choose another one in the step.`;
}

/** One line about a step that reads an export. */
export const websiteText = (chosen: WebsiteUse): string =>
  chosen.name.trim() === ''
    ? 'Reads a website export'
    : `Reads the website export “${chosen.name.trim()}”`;

const PLAIN_KINDS: Record<ColumnKind, string> = {
  text: 'text',
  number: 'number',
  amount: 'amount',
  date: 'date',
  empty: 'nothing yet',
};
export const columnKindText = (kind: ColumnKind): string => PLAIN_KINDS[kind];

/** What a person calls a column. Without a header, only its place is known. */
export function sourceText({ source }: WebsiteColumn, at: number): string {
  // A part of a block is stored by its place in the code of the page.
  if (source.includes('>')) return `Part ${String(at + 1)}`;
  return source.startsWith('#')
    ? `Column ${String(at + 1)}, without a name on the page`
    : source;
}

/** `23 rows from 3 pages` */
export function readText(rows: number, pages: number): string {
  const count = `${String(rows)} ${rows === 1 ? 'row' : 'rows'}`;
  return pages > 1 ? `${count} from ${String(pages)} pages` : count;
}

/** A table with commas. Mirrors Rust `csv_text`. */
export function csvText(columns: readonly string[], rows: readonly string[][]): string {
  const cell = (text: string): string =>
    /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
  return [columns, ...rows].map((row) => row.map(cell).join(',')).join('\n');
}

/** The result of a step. Mirrors Rust `Reading::text`. */
export const readingText = (
  reading: WebsiteReading,
  shape: WebsiteUse['shape'],
): string =>
  shape === 'json'
    ? JSON.stringify(
        reading.rows.map((row) =>
          Object.fromEntries(reading.columns.map((name, at) => [name, row[at] ?? ''])),
        ),
        null,
        2,
      )
    : csvText(reading.columns, reading.rows);
