/**
 * The File step: read a file, list a folder, save a text as a file, add to
 * one, keep records in a table (`records.ts`), or work with e-invoices
 * (`invoice-step.ts`). TypeScript twin of `crates/core/src/file_step.rs`;
 * `src/test/file-step.json` pins what both share.
 */

import { isOwn, isPlace, type Origins } from './outside';
import { referencedVariables, renderPromptStrict } from './agents';
import { INVOICE_VALUES, ownProblems, type InvoiceWork } from './invoice-step';
import { joinPath } from './paths';
import { signOf } from './record-table';
import { recordProblems, type RecordWork } from './records';
import { INVISIBLE } from './watch';
import { trimLikeRust } from './trim';
import { listedFiles, normalizePathInput, type WorkflowNode } from './workflow';

export type FileAction =
  | 'read'
  | 'list'
  | 'save'
  | 'add'
  | 'record'
  /** Read and check an e-invoice, or all of a folder. */
  | 'invoice'
  /** A new e-invoice as an XML file. */
  | 'makeInvoice';

export interface FileWork {
  action: FileAction;
  /** Starts with `~/`, is a full path, or goes on from the step's folder. */
  path: string;
  /** What `save` and `add` write, and where the entries of `record` come from. */
  text?: string;
  /** Save over a file that has this name already. */
  replace?: boolean;
  /** The columns of the table for `record`. */
  records?: RecordWork;
  /** For the two actions with e-invoices. `text` is what an invoice is compared
   * with, or the data of a new one. */
  invoice?: InvoiceWork;
}

export const FILE_ACTIONS: readonly FileAction[] = [
  'read',
  'list',
  'save',
  'add',
  'record',
  'invoice',
  'makeInvoice',
];

/** What a step that keeps records tells besides its result (`RECORD_VALUES`). */
export const RECORD_VALUES: readonly string[] = ['summary', 'added', 'toReview'];

/** The same for a step that waits for a review (`REVIEW_VALUES`). */
export const REVIEW_VALUES: readonly string[] = ['decision', 'open', 'conversations'];

/** Whether this step waits for the review of a pull request (`waits_for_review`). */
export const waitsForReview = (node: Pick<WorkflowNode, 'type' | 'config'>): boolean =>
  node.type === 'github' && node.config.githubOp?.op === 'waitReview';

/** Whether this step keeps records in a table (`keeps_records`). */
export const keepsRecords = (node: Pick<WorkflowNode, 'type' | 'config'>): boolean =>
  node.type === 'file' && node.config.file?.action === 'record';

/** Whether this step reads e-invoices (`reads_invoices`). */
export const readsInvoices = (node: Pick<WorkflowNode, 'type' | 'config'>): boolean =>
  node.type === 'file' && node.config.file?.action === 'invoice';

/** Whether this step makes an e-invoice (`makes_invoice`). */
export const makesInvoice = (node: Pick<WorkflowNode, 'type' | 'config'>): boolean =>
  node.type === 'file' && node.config.file?.action === 'makeInvoice';

/** What a step tells besides its result (`values_of`). */
export const valuesOf = (
  node: Pick<WorkflowNode, 'type' | 'config'>,
): readonly string[] =>
  keepsRecords(node)
    ? RECORD_VALUES
    : readsInvoices(node) || makesInvoice(node)
      ? INVOICE_VALUES
      : waitsForReview(node)
        ? REVIEW_VALUES
        : [];

export const NEW_FILE_WORK: FileWork = { action: 'save', path: '', text: '' };

export const writesFile = (work: FileWork | undefined): boolean =>
  work?.action === 'record' || givesPlace(work);

/** Whether the result is the place of the file that was written. */
export const givesPlace = (work: FileWork | undefined): boolean =>
  work?.action === 'save' || work?.action === 'add' || work?.action === 'makeInvoice';

/** Whether `text` is a part of the step (`uses_text`). */
export const usesText = (work: FileWork | undefined): boolean =>
  work?.action === 'invoice' || writesFile(work);

/** The table with the invoices of before (`earlier`). */
export const earlierTable = (work: FileWork): string =>
  work.action === 'invoice' ? (work.invoice?.earlier ?? '').trim() : '';

/** Every text of the step that takes values: its places, and `text`. */
export const fileTemplates = (work: FileWork): string[] => [
  work.path.trim(),
  earlierTable(work),
  ...(usesText(work) ? [work.text ?? ''] : []),
];

/** Files that hold more than a text. */
const NOT_TEXTS =
  'pdf doc docx xls xlsx ppt pptx odt ods odp rtf pages numbers key epub png jpg jpeg gif webp heic mp3 m4a wav mp4 mov zip exe'.split(
    ' ',
  );

function wrongEnding(path: string): string | null {
  const name = path.split(/[/\\]/).at(-1) ?? '';
  const dot = name.lastIndexOf('.');
  const end =
    dot < 0
      ? ''
      : name
          .slice(dot + 1)
          .trim()
          .toLowerCase();
  return NOT_TEXTS.includes(end)
    ? `This step saves texts, and a .${end} file holds more than a text. Choose a name that ends in .txt, .md, .csv or .html, or let an AI step make the file.`
    : null;
}

/** The most characters that a step can pass on. */
const MAX_TEXT = 200_000;
export const MAX_FILES_LISTED = 1000;

export const isTooLong = (text: string): boolean =>
  text.length > MAX_TEXT && Array.from(text).length > MAX_TEXT;

/** What the preview says in the place of a file that it cannot open. */
export const notReadHere = (name: string): string =>
  `The text of ${name}. The preview cannot read the files of this computer.`;

export const TOO_LONG_TOGETHER =
  'The files are together longer than the 200000 characters that a step can pass on. Choose fewer files, or let an AI step read them: write their paths in the task.';

export const tooLong = (name: string): string =>
  `'${name}' is longer than the ${String(MAX_TEXT)} characters that a step can pass on. Let an AI step read it: write its path in the task. Or use a smaller file.`;

/** The list that a step gives back, whole JSON however long the names are, and
 * what is not in it. `found` is how many files the folder has. */
export function fileList(
  items: readonly unknown[],
  found: number,
): { text: string; note: string } {
  let count = Math.min(items.length, MAX_FILES_LISTED);
  let text = JSON.stringify(items.slice(0, count), null, 2);
  while (isTooLong(text)) {
    count = Math.floor((count * 9) / 10);
    text = JSON.stringify(items.slice(0, count), null, 2);
  }
  return {
    text,
    note:
      found > count
        ? `The folder has ${String(found - count)} more files. Only the newest ${String(count)} are in the list.`
        : '',
  };
}

/** Without a name at the end, the folder itself would be taken for the file. */
const noName = (path: string): string | null =>
  path !== '' && /(^|[/\\])\s*\.{0,2}\s*$/.test(path)
    ? 'Write the name of the file after its folder.'
    : null;

/** A name that ends with a value of the run is only known then (`no_table`). */
const noTable = (path: string): string | null =>
  path === '' || path.endsWith('}}') || signOf(path.replace(/["']+$/, '')) !== null
    ? null
    : 'Choose a table that ends in .csv or .tsv. A spreadsheet program can save a table as “CSV UTF-8”.';

/** The same for the name of a new e-invoice (`no_invoice`). */
const noInvoice = (path: string): string | null =>
  path === '' ||
  path.endsWith('}}') ||
  normalizePathInput(path).toLowerCase().endsWith('.xml')
    ? null
    : 'An e-invoice is an XML file. Choose a name that ends in .xml.';

const NO_PATH: Partial<Record<FileAction, string>> = {
  list: 'Choose the folder to list.',
  record: 'Choose the table.',
  invoice: 'Choose the e-invoice, or a folder with e-invoices.',
  makeInvoice: 'Choose where the e-invoice is saved.',
};

/** What is wrong with the name of a file that is written (`wrong_name`). */
const wrongName = (typed: string): string | null => {
  const plain = normalizePathInput(typed);
  return noName(typed) ?? wrongEnding(typed) ?? noName(plain) ?? wrongEnding(plain);
};

/** The settings that miss something or cannot work. */
export function fileProblems(work: FileWork): string[] {
  const path = work.path.trim();
  const found: string[] = [];
  const earlier = earlierTable(work);
  if (path === '') found.push(NO_PATH[work.action] ?? 'Choose the file.');
  if (work.action === 'record') {
    const problem = noName(path) ?? noTable(path);
    if (problem !== null) found.push(problem);
    if ((work.text ?? '').trim() === '')
      found.push('Choose where the entries come from.');
    found.push(...recordProblems(work.records ?? { fields: [] }));
  } else if (earlier !== '') {
    if (noTable(earlier) !== null)
      found.push(
        'The table with earlier invoices must be a file that ends in .csv or .tsv.',
      );
  } else if (work.action === 'makeInvoice') {
    const problem = wrongName(path) ?? noInvoice(path);
    if (problem !== null) found.push(problem);
    if ((work.text ?? '').trim() === '') found.push('Choose the data of the invoice.');
    found.push(...ownProblems(work.invoice ?? {}));
  } else if (writesFile(work)) {
    const problem = wrongName(path);
    if (problem !== null) found.push(problem);
    if ((work.text ?? '').trim() === '') found.push('Write what goes into the file.');
  }
  return found;
}

export const fileReferences = (work: FileWork): string[] =>
  [...new Set(fileTemplates(work).flatMap(referencedVariables))].sort();

const SIGNS: Readonly<Record<string, string>> = {
  "'": '’',
  '`': '’',
  '"': '’',
  $: '＄',
  '&': '＆',
  ';': '；',
  '|': '-',
  '*': '-',
  '?': '-',
  '<': '-',
  '>': '-',
  '{': '(',
  '}': ')',
};

const MAX_NAME = 80;

/** A text as a part of a file name (`as_name`). */
export function asName(text: string): string {
  const line =
    text
      .split(/\r?\n/)
      .map((part) => part.trim())
      .find((part) => part !== '') ?? '';
  const words = Array.from(line)
    .map((c) => (INVISIBLE.test(c) ? ' ' : (SIGNS[c] ?? c)))
    .join('')
    .split(/\s+/u)
    .filter(Boolean)
    .map((word) => (/^-./.test(word) ? `–${word.replace(/^-+/, '')}` : word))
    .join(' ');
  // The core counts bytes here.
  let bytes = 0;
  let short = '';
  for (const c of words) {
    bytes += new TextEncoder().encode(c).length;
    if (bytes > MAX_NAME * 2) break;
    short += c;
  }
  const name = short.replace(/[/\\:＊？｜‹›]/g, '-').replace(/^[\s.~-]+|[\s.~-]+$/gu, '');
  return Array.from(name)
    .slice(0, MAX_NAME)
    .join('')
    .replace(/[ .]+$/, '');
}

/** Whether a value in the path is only a part of a name (`only_a_name`). */
export function onlyAName(work: FileWork, origins: Origins, name: string): boolean {
  if (name.startsWith('run.') || isPlace(origins, name)) return false;
  return origins.has(name) || (writesFile(work) && !isOwn(origins, name));
}

/** The files of a step whose path is nothing but one value with a list of them
 * (`listed_places`). `null`: the path is that of one file or folder. */
export function filePaths(
  work: FileWork,
  origins: Origins,
  vars: Readonly<Record<string, string>>,
): string[] | null {
  const name = /^\{\{\s*([^{}]*?)\s*\}\}$/.exec(work.path.trim())?.[1];
  const files = name === undefined ? null : listedFiles(vars[name] ?? '');
  if (name === undefined || files === null) return null;
  if (onlyAName(work, origins, name))
    throw new Error(
      'This list of files comes from a text that somebody else wrote. Use the files that the workflow started with, or a step that lists a folder.',
    );
  if (files.length === 0)
    throw new Error('The list has no file, so there is nothing to read.');
  return files.map((path) => {
    const plain = normalizePathInput(path);
    if (plain.trim() === '' || /[\n\r\0]/.test(plain))
      throw new Error('The list has something that is not the path of a file.');
    return plain;
  });
}

/** The texts of several files, each one below its name (`read_all`). */
export const textsOfFiles = (files: readonly { name: string; text: string }[]): string =>
  files.map(({ name, text }) => `=== ${name} ===\n\n${text.trimEnd()}`).join('\n\n');

/** The path with its values filled in, relative to the step's folder or whole. */
export function filePath(
  work: FileWork,
  origins: Origins,
  vars: Readonly<Record<string, string>>,
): string {
  const filled = { ...vars };
  const free = (path: string): string[] =>
    referencedVariables(path).filter((name) => onlyAName(work, origins, name));
  // The person's own part is read first: with a text of others in it, `file://`
  // would mean something else. That can bring out more names.
  const template =
    free(work.path).length > 0 ? normalizePathInput(work.path) : trimLikeRust(work.path);
  const names = free(template);
  for (const name of names) {
    const value = vars[name];
    if (value === undefined) continue;
    const part = asName(value);
    if (part === '')
      throw new Error(
        `The file has no name: {{${name}}} is empty, or holds nothing that a file name can have.`,
      );
    filled[name] = part;
  }
  const first = /^\{\{\s*([^{}]*?)\s*\}\}/.exec(template)?.[1];
  const start = first === undefined ? undefined : filled[first];
  if (
    first !== undefined &&
    start !== undefined &&
    names.length > 0 &&
    !names.includes(first)
  )
    filled[first] = normalizePathInput(start);
  const result = renderPromptStrict(template, filled);
  if ('error' in result) throw new Error(result.error);
  const typed = result.rendered.trim();
  const path = names.length > 0 ? typed : normalizePathInput(typed);
  if (/[\n\r\0]/.test(path))
    throw new Error('The path has more than one line. It must be the path of one file.');
  const problem = writesFile(work)
    ? (wrongName(typed) ??
      wrongName(path) ??
      (work.action === 'makeInvoice' ? noInvoice(path) : null))
    : null;
  if (problem !== null) throw new Error(problem);
  if (path === '') throw new Error('Choose the file.');
  if (climbs(template, names, filled))
    throw new Error(
      "'..' cannot stand after a name that comes from elsewhere. Write the folder in front of it.",
    );
  return path;
}

/** Whether the path goes up again after a name of others (`folder_before`). */
function climbs(
  template: string,
  names: readonly string[],
  filled: Record<string, string>,
): boolean {
  for (let from = 0; ;) {
    const start = template.indexOf('{{', from);
    const end = template.indexOf('}}', start);
    if (start < 0 || end < 0) return false;
    if (names.includes(template.slice(start + 2, end).trim())) {
      const own = template.slice(0, start).search(/[^/\\]*$/);
      const rest = renderPromptStrict(template.slice(own), filled);
      return 'rendered' in rest && rest.rendered.split(/[/\\]/).includes('..');
    }
    from = end + 2;
  }
}

/** Whether a value in the text is not all the person's own (`needs_care`). */
export const needsCare = (work: FileWork, origins: Origins): boolean =>
  referencedVariables(work.text ?? '').some(
    (name) => origins.has(name) || !isOwn(origins, name),
  );

export const isTableFile = (path: string): boolean => /\.(csv|tsv)$/i.test(path.trim());

/** `week (2).md` (`numbered`). */
export function numberedPath(path: string, number: number): string {
  if (number < 2) return path;
  const [, stem = path, end = ''] = /^(.*[^/\\])(\.[^./\\]+)$/.exec(path) ?? [];
  return `${stem} (${String(number)})${end}`;
}

// Whole sentences, so that every language can put the name where it belongs.
const DOES: Record<FileAction, (fileName: string) => string> = {
  read: (fileName) => `Reads ${fileName}`,
  list: (fileName) => `Lists the files of ${fileName}`,
  save: (fileName) => `Saves ${fileName}`,
  add: (fileName) => `Adds to ${fileName}`,
  record: (fileName) => `Keeps records in ${fileName}`,
  invoice: (fileName) => `Checks e-invoices from ${fileName}`,
  makeInvoice: (fileName) => `Makes the e-invoice ${fileName}`,
};

/** One line about a File step. */
export function fileText(work: FileWork | undefined): string {
  const path = work?.path.trim() ?? '';
  if (work === undefined || path === '') return 'No file chosen';
  return DOES[work.action](path.split(/[/\\]/).filter(Boolean).at(-1) ?? path);
}

/** The folder and the name of a path, as two fields of a form. */
export function splitPlace(path: string): { folder: string; name: string } {
  const at = Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\'));
  const whole = at === 0 || /^[A-Za-z]:$/.test(path.slice(0, at));
  return {
    folder: path.slice(0, whole ? at + 1 : Math.max(at, 0)),
    name: path.slice(at + 1),
  };
}

/** The other way round. Without a folder, the file goes into the step's own. */
export function joinPlace(folder: string, name: string): string {
  if (folder === '') return name;
  return /[/\\]$/.test(folder) ? folder + name : joinPath(folder, name);
}
