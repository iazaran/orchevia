import { cleanHost } from './keys';
import { isOutlookId } from './outlook';
import { OUTSIDE_INPUTS } from './outside';

/**
 * Rules for the newer watcher kinds (mirror of `orchevia-core` `watch.rs`).
 * `src/test/watchers.json` holds cases both test suites read.
 */

/** Control characters, line separators and the marks that reorder text. */
export const INVISIBLE =
  // eslint-disable-next-line no-control-regex
  /[\u0000-\u001f\u007f-\u009f\u00ad\u061c\u180e\u200b\u200e\u200f\u2028-\u202e\u2060-\u206f\ufeff\ufff9-\ufffd]|[\u{e0000}-\u{e007f}]/u;

/** Whether a value from outside may become a workflow input: it is put into
 * commands and prompts as it is, so nothing a shell, a script or a template
 * would read as more than a name. Mirrors `safe_value`. */
export function safeValue(value: string): boolean {
  return (
    value.trim() !== '' &&
    new TextEncoder().encode(value).length <= 1024 &&
    !value.includes('{{') &&
    !value.includes('}}') &&
    !value.split(/\s/u).some((word) => word.length > 1 && word.startsWith('-')) &&
    !/[$`\\"';&|<>*?]/.test(value) &&
    !INVISIBLE.test(value)
  );
}

/** Mirrors `UNSAFE_FOLDER` in `schedule.rs`. */
export const UNSAFE_FOLDER =
  'The folder path has characters that are not safe in a workflow, such as quotes or $.';

/** The longest text of an event, in characters. */
export const MAX_OUTSIDE_TEXT = 20_000;

/** A text of somebody else as an input: what cannot be seen or would be read
 * as a variable is taken out. Mirrors `outside_text`. */
export function outsideText(text: string): string {
  let clean = '';
  let before = ' ';
  let count = 0;
  for (const c of text.replaceAll('\r\n', '\n')) {
    // Between each pair, also in `}}}` at the end of a JSON text.
    const brace = (c === '{' || c === '}') && c === before;
    count += brace ? 2 : 1;
    if (count > MAX_OUTSIDE_TEXT) break;
    clean += (brace ? ' ' : '') + (c !== '\n' && INVISIBLE.test(c) ? ' ' : c);
    before = c;
  }
  return clean.trim();
}

/** The address of a page that somebody else wrote, as it may go into a run.
 * Mirrors `safe_link`. */
export function safeLink(link: string): string | null {
  let url: URL;
  try {
    url = new URL(link.trim());
  } catch {
    return null;
  }
  if (
    !['http:', 'https:'].includes(url.protocol) ||
    url.username !== '' ||
    url.password !== '' ||
    url.hostname === ''
  )
    return null;
  const counts = /^(?:utm_.*|fbclid|gclid|mc_cid|mc_eid)$/;
  const kept = url.search
    .slice(1)
    .split('&')
    .filter((part) => !counts.test(part.split('=')[0] ?? ''));
  // Set as a text: `searchParams` would write other characters differently.
  url.search = kept.join('&');
  const safe = Array.from(url.href, (c) =>
    /^[!-~]$/.test(c) && !'$`\\"\';|<>*{}'.includes(c)
      ? c
      : Array.from(
          new TextEncoder().encode(c),
          (byte) => `%${byte.toString(16).toUpperCase().padStart(2, '0')}`,
        ).join(''),
  ).join('');
  return safe.length <= 2000 ? safe : null;
}

/** One detail of an event before it goes into a run. Mirrors
 * `safe_event_value`: a list of files is JSON, so its parts are checked. */
export function safeEventValue(name: string, value: string): boolean {
  const kind = OUTSIDE_INPUTS[name];
  if (kind === 'link') return value === '' || safeLink(value) === value;
  if (kind === undefined || ['filePath', 'mailId', 'mailThread'].includes(name))
    return safeValue(value);
  if (kind === 'text' || kind === 'told')
    return Array.from(value).length <= MAX_OUTSIDE_TEXT && outsideText(value) === value;
  let paths: unknown;
  try {
    paths = JSON.parse(value);
  } catch {
    return false;
  }
  return (
    Array.isArray(paths) &&
    paths.every((path) => typeof path === 'string' && safeValue(path))
  );
}

/** Words that a person looks for: any of them is enough. Mirrors `mentions`. */
export function mentions(text: string, words: string | undefined): boolean {
  if (words === undefined) return true;
  const all = text.toLowerCase();
  return words
    .split(',')
    .map((word) => word.trim().toLowerCase())
    .some((word) => word !== '' && all.includes(word));
}

/** Mirrors `words_problem`. */
export function wordsProblem(words: string): string | null {
  if (Array.from(words).length > 300 || INVISIBLE.test(words))
    return 'The words are too long. Write up to 300 characters.';
  if (words.split(',').some((word) => word.trim() === ''))
    return "There is an empty part between two commas. Write words such as 'invoice, receipt'.";
  return null;
}

/** The page or feed to look at. Mirrors `address_problem`. */
export function watchedAddressProblem(address: string): string | null {
  const wrong = 'The address must start with https:// or http://, without spaces.';
  if (
    !/^https?:\/\/[^/]/.test(address) ||
    new TextEncoder().encode(address).length > 2000 ||
    /\s/u.test(address) ||
    INVISIBLE.test(address) ||
    address.includes('{{')
  )
    return wrong;
  try {
    const url = new URL(address);
    return url.username === '' && url.password === '' ? null : wrong;
  } catch {
    return wrong;
  }
}

/** Where the mails are. The password is a saved key. */
export interface Mailbox {
  /** The server for incoming mail, such as `imap.gmail.com`. */
  host: string;
  user: string;
  key: string;
  /** The folder in the mailbox; absent is the inbox. For Outlook its id. */
  folder?: string | undefined;
  /** A connected Outlook mailbox in place of a server, an address and a
   * password. */
  account?: string | undefined;
  /** How the person knows an Outlook folder. */
  folderName?: string | undefined;
}

/** Mirrors `Mailbox::is_outlook`. */
export const isOutlookMailbox = (
  mailbox: Mailbox | undefined,
): mailbox is Mailbox & { account: string } => (mailbox?.account ?? '').trim() !== '';

/** Mirrors `Mailbox::normalize`. */
export function normalizeMailbox(mailbox: Mailbox): Mailbox {
  const folder = mailbox.folder?.trim() ?? '';
  const host = mailbox.host.trim();
  if (isOutlookMailbox(mailbox)) {
    const folderName = mailbox.folderName?.trim() ?? '';
    return {
      host: '',
      user: '',
      key: '',
      ...(folder === '' || folder.toLowerCase() === 'inbox' ? {} : { folder }),
      account: mailbox.account.trim(),
      ...(folderName === '' ? {} : { folderName }),
    };
  }
  return {
    host: cleanHost(host) ?? host,
    user: mailbox.user.trim(),
    key: mailbox.key.trim(),
    ...(folder === '' || folder.toLowerCase() === 'inbox' ? {} : { folder }),
  };
}

/** Mirrors `Mailbox::problems`. */
export function mailboxProblems(mailbox: Mailbox): string[] {
  const problems: string[] = [];
  if (isOutlookMailbox(mailbox)) {
    const folder = mailbox.folder?.trim() ?? '';
    return isOutlookId(mailbox.account.trim()) && (folder === '' || isOutlookId(folder))
      ? []
      : ['Choose the mailbox and its folder again.'];
  }
  const host = mailbox.host.trim();
  if (host === '')
    problems.push('Enter the server for incoming mail, such as imap.gmail.com.');
  else if (host.startsWith('*') || cleanHost(host) === null)
    problems.push(`'${host}' is not a mail server. Write a name such as imap.gmail.com.`);
  if (mailbox.user.trim() === '') problems.push('Enter your email address.');
  if (mailbox.key.trim() === '')
    problems.push('Choose the key that holds the password of this mailbox.');
  const odd = (text: string): boolean =>
    // eslint-disable-next-line no-control-regex
    /[\u0000-\u001f\u007f-\u009f]/.test(text) ||
    new TextEncoder().encode(text).length > 320;
  if (odd(mailbox.user) || odd(mailbox.folder ?? ''))
    problems.push('The email address or the folder is not valid.');
  return problems;
}

/** What a look at a site or mailbox finds (Rust `watch_web::Look`). */
export interface WatchLook {
  /** Such as "Found 12 entries, 2 with your words." */
  text: string;
  /** The newest of them. */
  items: string[];
}

/** Mirrors `branch_problem` with `git::validate_branch_name`. */
export function branchProblem(branch: string): string | null {
  const valid =
    safeValue(branch) &&
    new TextEncoder().encode(branch).length <= 200 &&
    !/[\s{}~^:[]/u.test(branch) &&
    !branch.startsWith('-') &&
    !branch.includes('..') &&
    !branch.endsWith('/');
  return valid ? null : "Branch name is not valid. Write a name such as 'main'.";
}

/** Mirrors `label_problem`. */
export function labelProblem(label: string): string | null {
  return Array.from(label).length > 100 || label.includes(',') || INVISIBLE.test(label)
    ? 'Write one label, without commas.'
    : null;
}

/** Mirrors `pattern_problem`: `*.pdf`, or several with commas. */
export function patternProblem(pattern: string): string | null {
  if (Array.from(pattern).length > 200) return 'Name pattern is too long.';
  if (/[/\\]/.test(pattern))
    return "Name pattern must be a file name such as '*.pdf', without folders.";
  if (pattern.split(',').some((part) => part.trim() === ''))
    return "Name pattern has an empty part. Write patterns such as '*.pdf, *.docx'.";
  return null;
}
