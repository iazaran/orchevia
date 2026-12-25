/**
 * A process in the words of somebody becomes a list of single steps, by rules.
 * Mirrors `split` in `crates/core/src/advisor/steps.rs`; both sides read the
 * cases in `src/test/advisor.json`.
 */
import listed from './advisor-catalog.json';
import { MOST_STEPS, phrasesOf, stepOf, wordsOf, type Split } from './advisor';

const MOST_DESCRIBED = 60_000;
const MOST_TEXT = 300;
const MOST_TITLE = 80;

const then = phrasesOf(listed.then);
const first = phrasesOf(listed.first);
const and = new Set(phrasesOf(listed.and).flat());
const step = new Set(phrasesOf(listed.step).flat());

const length = (text: string): number => Array.from(text).length;

const UNSEEN =
  /[\p{Cc}\u00ad\u061c\u180e\u200b\u200e\u200f\u2028-\u202e\u2060-\u206f\ufeff\ufff9-\ufffd\u{e0000}-\u{e007f}]/gu;

/** A text on one line, without signs that nobody sees. */
export function said(text: string, limit: number): string {
  const line = text.replace(UNSEEN, ' ').trim().split(/\s+/u).join(' ');
  if (length(line) <= limit) return line;
  return `${Array.from(line)
    .slice(0, limit - 1)
    .join('')
    .trimEnd()}…`;
}

type Line = { kind: 'empty' | 'heading' | 'item' | 'text'; text: string };

/** The text behind `3.`, `a)` or `Step 3:`. */
function behindNumber(line: string): string | undefined {
  const number = /^\p{N}{1,3}(?!\p{N})\s*[.):–-]+(?=\s|$)(.*)$/u.exec(line);
  if (number) return (number[1] ?? '').trim();
  const letter = /^\p{Alphabetic}\)(?=\s)(.*)$/u.exec(line);
  if (letter) return (letter[1] ?? '').trim();
  const named = /^(\S+)\s+\p{N}{1,3}(?!\p{N})(?:\s*[.):–-]+(?=\s|$)(.*)|$)$/u.exec(line);
  const words = wordsOf(named?.[1] ?? '');
  return named && words.length === 1 && step.has(words[0] ?? '')
    ? (named[2] ?? '').trim()
    : undefined;
}

function lineOf(whole: string): Line {
  const line = whole.trim();
  if (line === '') return { kind: 'empty', text: '' };
  const heading = /^#+(?=\s)(.*)$/u.exec(line);
  if (heading) return { kind: 'heading', text: (heading[1] ?? '').trim() };
  const bullet = /^[-*+•–—·◦▪‣→☐☑✓]\s+(?:\[[ xX]\])?(.*)$/u.exec(line);
  const item = bullet ? (bullet[1] ?? '').trim() : behindNumber(line);
  return item === undefined ? { kind: 'text', text: line } : { kind: 'item', text: item };
}

/** Single sentences. A point behind one letter or a number, inside a word or
 * before a small letter does not end one. */
function sentences(text: string): string[] {
  const signs = Array.from(text);
  const found: string[] = [];
  let here = '';
  let letters = 0;
  let odd = false;
  signs.forEach((sign, at) => {
    const next = signs[at + 1];
    const apart = next === undefined || /\s/u.test(next);
    let ends = '\n。！？।'.includes(sign) || ('!?;؟؛'.includes(sign) && apart);
    if (sign === '.' || sign === '…') {
      const behind = signs.slice(at + 1).find((one) => !/\s/u.test(one));
      const small = behind !== undefined && /\p{Lowercase}/u.test(behind);
      ends = apart && !small && letters > 1 && !odd;
    }
    if (ends) {
      found.push(here);
      here = '';
      letters = 0;
      odd = false;
      return;
    }
    here += sign;
    if (/\s/u.test(sign)) {
      letters = 0;
      odd = false;
    } else if (/\p{Alphabetic}/u.test(sign)) letters += 1;
    else if (/\p{N}/u.test(sign) || sign === '.') odd = true;
  });
  return [...found, here];
}

const tokensOf = (text: string): { word: string; plain: string[] }[] =>
  text
    .split(/\s+/u)
    .filter((word) => word !== '')
    .map((word) => ({ word, plain: wordsOf(word) }));
type Tokens = ReturnType<typeof tokensOf>;

/** How many written words a phrase takes here. 0: it is not here. */
function phraseAt(tokens: Tokens, at: number, phrases: string[][]): number {
  for (const phrase of phrases) {
    let known = 0;
    for (let index = at; index < tokens.length; index += 1) {
      const plain = tokens[index]?.plain ?? [];
      if (plain.length === 0 || plain.some((word, more) => phrase[known + more] !== word))
        break;
      known += plain.length;
      if (known === phrase.length) return index - at + 1;
    }
  }
  return 0;
}

/** One sentence as its steps: "Check it, then file it" has two. */
function clauses(sentence: string): string[] {
  const all = tokensOf(sentence);
  const found: string[] = [];
  let here: Tokens = [];
  const close = (): void => {
    found.push(here.map(({ word }) => word).join(' '));
    here = [];
  };
  for (let at = 0; at < all.length;) {
    const taken = phraseAt(all, at, then);
    if (taken === 0) {
      here.push(...all.slice(at, at + 1));
      at += 1;
      continue;
    }
    // "and then": the "and" belongs to neither.
    for (;;) {
      const last = here[here.length - 1]?.plain ?? [];
      if (last.length === 0 || !last.every((word) => and.has(word))) break;
      here.pop();
    }
    close();
    at += taken;
  }
  close();
  return found;
}

/** Without words of order at its start and signs at its end, and with a
 * capital letter. */
function tidy(text: string): string {
  let words = tokensOf(text);
  for (;;) {
    const taken = Math.max(phraseAt(words, 0, first), phraseAt(words, 0, then));
    // A step that is nothing but such a word stays as it is.
    if (taken === 0 || taken >= words.length) break;
    words = words.slice(taken);
  }
  const plain = words
    .map(({ word }) => word)
    .join(' ')
    .replace(/^[,:; –-]+/u, '')
    .replace(/[,:;. –-]+$/u, '');
  const [start = '', ...rest] = Array.from(plain);
  return said(start.toUpperCase() + rest.join(''), MOST_TEXT);
}

const isTitle = (text: string): boolean => length(text) <= MOST_TITLE;

/** The steps of a description, by rules alone. */
export function splitProcess(text: string): Split {
  if (length(text) > MOST_DESCRIBED)
    throw new Error(
      'This text is too long for one process. Choose the part that is about it.',
    );
  const lines = text.split('\n').map(lineOf);
  const headings = lines.filter(({ kind }) => kind === 'heading');
  const start = lines.find(({ kind }) => kind !== 'empty');
  let title = '';
  const steps: string[] = [];
  if (lines.filter(({ kind }) => kind === 'item').length > 1) {
    if (start?.kind === 'heading' || (start?.kind === 'text' && isTitle(start.text)))
      title = start.text;
    // A line right below an item goes on with it.
    let open = false;
    for (const line of lines) {
      if (line.kind === 'item') steps.push(line.text);
      else if (line.kind === 'text' && open)
        steps.push(`${steps.pop() ?? ''} ${line.text}`);
      open = line.kind === 'item' || (line.kind === 'text' && open);
    }
  } else if (headings.length > 2) {
    // The first one names the process, the others are its steps.
    const [name, ...rest] = headings;
    title = name?.text ?? '';
    steps.push(...rest.map((one) => behindNumber(one.text) ?? one.text));
  } else {
    const rest: string[] = [];
    for (const { kind, text: line } of lines) {
      if (kind === 'heading' && title === '') title = line;
      else if (kind !== 'empty') rest.push(line);
    }
    const [name] = rest;
    if (title === '' && rest.length > 1 && name && isTitle(name) && name.endsWith(':')) {
      title = name;
      rest.shift();
    }
    steps.push(...sentences(rest.join('\n')).flatMap(clauses));
  }
  const found = steps.map(tidy).filter((one) => /\p{Alphabetic}/u.test(one));
  return {
    title: said(title.replace(/[:. ]+$/u, ''), 120),
    steps: found.slice(0, MOST_STEPS).map(stepOf),
    ...(found.length > MOST_STEPS && { limited: true }),
  };
}
