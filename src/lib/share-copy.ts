/**
 * A copy of a report without private details. The rules that find them are in
 * `orchevia-core` `redact.rs`; here the values are replaced, where the person
 * sees it and can turn it off. Rules miss things, so the copy says that
 * somebody has to read it. The original is never changed.
 */
import type { Evidence } from './evidence';
import { renderMarkdown } from './markdown';

export type FoundKind =
  | 'person'
  | 'mail'
  | 'phone'
  | 'amount'
  | 'folder'
  | 'host'
  | 'link'
  | 'secret'
  | 'account';

/** Mirror of `PrivateText` in `redact.rs`. */
export interface PrivateText {
  kind: FoundKind;
  value: string;
}

/** `own` is what the person added. */
export type ReplacedKind = FoundKind | 'own';

export interface Replacement {
  kind: ReplacedKind;
  value: string;
  /** What stands there instead, always the same for the same value. */
  word: string;
  on: boolean;
}

export const KINDS: Record<ReplacedKind, { word: string; many: string }> = {
  person: { word: 'Person', many: 'names of people' },
  mail: { word: 'Mail address', many: 'mail addresses' },
  phone: { word: 'Phone number', many: 'phone numbers' },
  amount: { word: 'Amount', many: 'amounts' },
  folder: { word: 'Folder', many: 'folders' },
  host: { word: 'Computer', many: 'names of computers' },
  link: { word: 'Link', many: 'links' },
  secret: { word: 'Key', many: 'passwords and keys' },
  account: { word: 'Account', many: 'accounts' },
  own: { word: 'Hidden', many: 'other words' },
};
const ORDER = Object.keys(KINDS) as ReplacedKind[];

const isWordPart = (letter: string | undefined): boolean =>
  letter !== undefined && /[\p{L}\p{N}_]/u.test(letter);

/** The letter before or after a place, also one that takes two units. */
const before = (text: string, at: number): string | undefined =>
  Array.from(text.slice(Math.max(0, at - 2), at)).at(-1);
const after = (text: string, at: number): string | undefined =>
  Array.from(text.slice(at, at + 2))[0];

/** Those that count wherever they stand, also as a part of something longer. */
const ANYWHERE = new Set<ReplacedKind>(['secret', 'link', 'mail', 'folder']);

interface Swap {
  from: string;
  to: string;
  anywhere: boolean;
}

/** All of them in one go, so that no new word is replaced again. */
function swapAll(text: string, swaps: readonly Swap[]): string {
  const byStart = new Map<string, Swap[]>();
  for (const swap of swaps) {
    const first = swap.from[0]?.toLowerCase();
    if (first === undefined) continue;
    byStart.set(first, [...(byStart.get(first) ?? []), swap]);
  }
  // The longest first: a folder before the name of a person in it.
  for (const list of byStart.values()) list.sort((a, b) => b.from.length - a.from.length);
  let made = '';
  let from = 0;
  let at = 0;
  while (at < text.length) {
    const here = byStart.get(text[at]?.toLowerCase() ?? '')?.find((swap) => {
      const end = at + swap.from.length;
      return (
        text.slice(at, end).toLowerCase() === swap.from.toLowerCase() &&
        (swap.anywhere ||
          !(
            (isWordPart(after(swap.from, 0)) && isWordPart(before(text, at))) ||
            (isWordPart(before(swap.from, swap.from.length)) &&
              isWordPart(after(text, end)))
          ))
      );
    });
    if (here === undefined) {
      at += 1;
      continue;
    }
    made += text.slice(from, at) + here.to;
    at += here.from.length;
    from = at;
  }
  return made + text.slice(from);
}

const hide = (one: Replacement): Swap => ({
  from: one.value,
  to: one.word,
  anywhere: ANYWHERE.has(one.kind),
});

/** The text with neutral words for everything that is turned on. */
export function replaced(text: string, all: readonly Replacement[]): string {
  const on = all.filter((one) => one.on);
  // The words that are there already stay, also when somebody hides “Person”.
  const kept = on.map(({ word }) => ({ from: word, to: word, anywhere: false }));
  return swapAll(text, [...kept, ...on.map(hide)]);
}

/** Neutral words are no private details, also when a rule finds them. */
const NEUTRAL = new RegExp(
  `^(?:${ORDER.map((kind) => KINDS[kind].word).join('|')})(?: \\d+)?$`,
  'i',
);

/**
 * Give each new value a word, and keep the words of those that are known. A
 * word that the text has already is not used, so that nobody takes one for the
 * other.
 */
export function withWords(
  known: readonly Replacement[],
  found: readonly { kind: ReplacedKind; value: string }[],
  text: string,
): Replacement[] {
  const all = [...known];
  const words = new Set(all.map((one) => one.word));
  const lower = text.toLowerCase();
  for (const { kind, value } of found) {
    const same = (one: Replacement): boolean =>
      one.value.toLowerCase() === value.toLowerCase();
    const neutral = kind !== 'own' && NEUTRAL.test(value.trim());
    if (value.trim() === '' || neutral || words.has(value) || all.some(same)) continue;
    const next = (count: number): string => `${KINDS[kind].word} ${String(count)}`;
    let count = 1;
    while (words.has(next(count)) || lower.includes(next(count).toLowerCase())) count++;
    words.add(next(count));
    // An amount is often the point of a report, so the person marks it.
    all.push({ kind, value, word: next(count), on: kind !== 'amount' });
  }
  return all;
}

/**
 * Turn one replacement on or off in a text that the person may have changed.
 * What it hides inside, such as a name in a folder, stays hidden.
 */
export function turned(
  text: string,
  all: readonly Replacement[],
  value: string,
  on: boolean,
): { text: string; all: Replacement[] } {
  const next = all.map((one) => (one.value === value ? { ...one, on } : one));
  const chosen = next.find((one) => one.value === value);
  if (chosen === undefined) return { text, all: next };
  if (!on) {
    const back = swapAll(text, [
      { from: chosen.word, to: chosen.value, anywhere: false },
    ]);
    return { text: replaced(back, next), all: next };
  }
  const others = next.filter((one) => one !== chosen);
  const inside = replaced(chosen.value, others);
  const swaps = [hide(chosen), { ...hide(chosen), from: inside }];
  return { text: swapAll(text, swaps), all: next };
}

/** Which kinds of details have a neutral word in this text. */
export function kindsIn(text: string, all: readonly Replacement[]): ReplacedKind[] {
  const used = new Set(
    all
      .filter(
        (one) =>
          one.on && swapAll(text, [{ from: one.word, to: '', anywhere: false }]) !== text,
      )
      .map((one) => one.kind),
  );
  return ORDER.filter((kind) => used.has(kind));
}

/** What stands above every copy. It is made anew when the copy is made. */
export function copyNote(text: string, all: readonly Replacement[]): string {
  const kinds = kindsIn(text, all).map((kind) => KINDS[kind].many);
  return kinds.length === 0
    ? 'This is a copy to share. No private detail was replaced in it. Rules looked for them, and rules miss things. Read all of it before you share it.'
    : `This is a copy to share, with private details replaced: ${kinds.join(', ')}. The same word always stands for the same detail. Rules did this, and rules miss things. Read all of it before you share it.`;
}

export const copyMarkdown = (text: string, all: readonly Replacement[]): string =>
  `> ${copyNote(text, all)}\n\n${text.trim()}\n`;

const escaped = (text: string): string =>
  text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

const STYLE = `:root{color-scheme:light dark}
body{max-width:760px;margin:0 auto;padding:24px 16px;font:16px/1.55 system-ui,sans-serif;overflow-wrap:anywhere}
.note{padding:12px 16px;border:1px solid;border-radius:8px}
h1{font-size:1.6em}h2{margin-top:1.6em;font-size:1.2em}
ul{padding-inline-start:1.3em}ul ul{color:GrayText}
code{font-size:.92em}`;

/** One file that loads nothing from anywhere. */
export function copyHtml(text: string, all: readonly Replacement[]): string {
  const title = /^#\s+(.+)$/m.exec(text)?.[1]?.trim() ?? 'Copy to share';
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">
<title>${escaped(title)}</title>
<style>
${STYLE}
</style>
</head>
<body>
<p class="note">${escaped(copyNote(text, all))}</p>
${renderMarkdown(text.trim())}
</body>
</html>
`;
}

/**
 * What the page knows without a rule: the accounts, the browsers that somebody
 * decided in, and whom a message went to.
 */
export function knownIn(evidence: Evidence): PrivateText[] {
  const known: PrivateText[] = [];
  const add = (kind: FoundKind, value: string | undefined): void => {
    if (value !== undefined && value.trim().length > 2)
      known.push({ kind, value: value.trim() });
  };
  for (const one of evidence.outside) {
    add('account', one.account);
    if (one.kind === 'message' || one.kind === 'draft') add('account', one.target);
  }
  for (const one of [...evidence.decisions, ...(evidence.opinions ?? [])])
    add('host', one.device?.browser);
  // The rules leave a mail address and a link their own word.
  return known.filter(
    ({ value }, index) =>
      !/[@/\\]/.test(value) && known.findIndex((one) => one.value === value) === index,
  );
}
