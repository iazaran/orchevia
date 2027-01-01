/**
 * The language of the app. The source, the database and the core speak plain
 * English; a text becomes French, Dutch, German or Spanish where it is shown.
 * The build puts the calls of `t` and `shown` into the components
 * (`scripts/languages/compile.mjs`). How it works: `docs/languages.md`.
 */
import {
  createElement,
  Fragment,
  useEffect,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from 'react';
import { readLocal, writeLocal } from './storage';
import { readDatesAs } from './time';

export const LANGUAGES = [
  { id: 'en', name: 'English' },
  { id: 'fr', name: 'Français' },
  { id: 'nl', name: 'Nederlands' },
  { id: 'de', name: 'Deutsch' },
  { id: 'es', name: 'Español' },
] as const;
export type Language = (typeof LANGUAGES)[number]['id'];
/** `system`: the language of this computer when it is one of the five. */
export type LanguageChoice = 'system' | Language;
export type Words = Record<string, string>;
/** The numbers of a message that hold a name of a person or a file. */
type Names = Record<string, number[] | undefined>;

const LISTS: Record<Exclude<Language, 'en'>, () => Promise<{ default: Words }>> = {
  fr: () => import('../languages/fr.json'),
  nl: () => import('../languages/nl.json'),
  de: () => import('../languages/de.json'),
  es: () => import('../languages/es.json'),
};
const NAMES = (): Promise<{ default: Names }> => import('../languages/names.json');
const CHOICE = 'orchevia.language.v1';

export const isLanguage = (value: unknown): value is Language =>
  LANGUAGES.some(({ id }) => id === value);

/** Mirrors `language::SETTING` in the core. */
export const LANGUAGE_SETTING = 'ui.language';
/**
 * `de`, or `system:de` on a computer that speaks German: the core does not have
 * to find out for itself. `null` for anything else.
 */
export function parseLanguageSetting(value: string | null): LanguageChoice | null {
  if (isLanguage(value)) return value;
  const [system, language, more] = value?.split(':') ?? [];
  return system === 'system' && isLanguage(language) && more === undefined
    ? 'system'
    : null;
}

/** The language that `system` stands for here. */
export function systemLanguage(
  wanted: readonly string[] = navigator.languages,
): Language {
  for (const one of wanted) {
    const base = one.toLowerCase().split('-')[0];
    if (isLanguage(base)) return base;
  }
  return 'en';
}

interface State {
  choice: LanguageChoice;
  language: Language;
  /** False only while the first list loads, so that no English flashes by. */
  ready: boolean;
}
/** The words of one language, with what was already looked up in them. */
interface List {
  words: Map<string, string>;
  names: Names;
  patterns: Patterns | null;
  known: Map<string, string>;
}
const listOf = (words: Words, names: Names): List => ({
  words: new Map(Object.entries(words)),
  names,
  patterns: null,
  known: new Map(),
});

let state: State | null = null;
/** The one of the app. `null`: English, or it is not here yet. */
let own: List | null = null;
/** Every one that is here. A run that started in French goes on in French when
 * the app speaks another language meanwhile. */
const lists = new Map<Language, List>();
let region = '';
let asked = 0;
const listeners = new Set<() => void>();

function speak(language: Language, list: List | null, choice: LanguageChoice): void {
  own = list;
  if (list !== null) lists.set(language, list);
  region = '';
  state = { choice, language, ready: true };
  document.documentElement.lang = language;
  listeners.forEach((tell) => {
    tell();
  });
}

/** Show the app in another language, from now on and on the next start. */
export async function setLanguage(choice: LanguageChoice): Promise<void> {
  writeLocal(CHOICE, choice, true);
  await load(choice);
}

/** `undefined`: it cannot be loaded. */
const fetched = (language: Exclude<Language, 'en'>): Promise<List | undefined> =>
  Promise.all([LISTS[language](), NAMES()]).then(
    ([file, given]) => listOf(file.default, given.default),
    () => undefined,
  );

async function load(choice: LanguageChoice): Promise<void> {
  const language = choice === 'system' ? systemLanguage() : choice;
  const mine = ++asked;
  const list =
    language === 'en' ? null : (lists.get(language) ?? (await fetched(language)));
  if (mine !== asked) return;
  // Without its list, the app stays as it is and says so nowhere: it is readable.
  if (list === undefined) speak('en', null, choice);
  else speak(language, list, choice);
}

/** For tests: a language with a list of its own. */
export function setWordsForTests(
  language: Language,
  list: Words | null,
  given: Names = {},
): void {
  asked++;
  lists.clear();
  speak(language, list === null ? null : listOf(list, given), language);
}

/** The words of any language here. `null`: not loaded. */
const listFor = (language: Language): List | null => lists.get(language) ?? null;

/** Whether a text can be written in this language now. English always can. */
export const hasWordsOf = (language: Language): boolean =>
  language === 'en' || listFor(language) !== null;

/** Fetch the words of a language that the app does not speak, for results in it.
 * It says whether they are here. */
export async function loadWordsOf(language: Language): Promise<boolean> {
  if (language === 'en' || hasWordsOf(language)) return true;
  const list = await fetched(language);
  if (list !== undefined) lists.set(language, list);
  return list !== undefined;
}

/** The same for a component. It is drawn again when they are here. */
export function useWordsOf(language: Language): boolean {
  useLanguage();
  const [, setTries] = useState(0);
  const isHere = hasWordsOf(language);
  useEffect(() => {
    if (isHere) return;
    let isShown = true;
    void loadWordsOf(language).then(() => {
      if (isShown) setTries((tries) => tries + 1);
    });
    return () => {
      isShown = false;
    };
  }, [language, isHere]);
  return isHere;
}

function snapshot(): State {
  if (state === null) {
    const saved = readLocal(CHOICE, true);
    const choice = isLanguage(saved) ? saved : 'system';
    const language = choice === 'system' ? systemLanguage() : choice;
    state = { choice, language, ready: language === 'en' };
    document.documentElement.lang = language;
    if (language !== 'en') void load(choice);
  }
  return state;
}
/** The choice and the language that it stands for now. */
export const currentLanguage = (): State => snapshot();
const subscribe = (tell: () => void): (() => void) => {
  listeners.add(tell);
  return () => {
    listeners.delete(tell);
  };
};
/** Reads the language and draws the component again when it changes. */
export const useLanguage = (): State => useSyncExternalStore(subscribe, snapshot);

/**
 * For dates, numbers and sorting: the language of the app with the habits of
 * the region of this computer, such as `de-AT`. English outside of the United
 * States puts the day before the month.
 */
export function locale(): string {
  if (region === '') {
    const { language } = snapshot();
    const own = navigator.languages.find((one) => one.toLowerCase().startsWith(language));
    const place = /-([A-Z]{2})\b/.exec(navigator.language)?.[1];
    const best = own ?? (place === undefined ? language : `${language}-${place}`);
    const real = new Intl.DateTimeFormat(best).resolvedOptions().locale;
    region = real === 'en' && place !== undefined && place !== 'US' ? 'en-001' : real;
  }
  return region;
}

readDatesAs(locale);

/** A number as people here write it: `1,234.5`, in German `1.234,5`. */
export const plainNumber = (value: number, mostDigits = 2): string =>
  value.toLocaleString(locale(), { maximumFractionDigits: mostDigits });

/** A number with a fixed count of decimals: `0.50`, in German `0,50`. */
export const decimals = (value: number, digits: number): string =>
  snapshot().language === 'en'
    ? value.toFixed(digits)
    : value.toLocaleString(locale(), {
        minimumFractionDigits: digits,
        maximumFractionDigits: digits,
        useGrouping: false,
      });

// --- Texts that the build found -----------------------------------------------

type Tag = (inside: ReactNode) => ReactNode;
const NUMBERS = /\{(\d+)\}/g;
const PARTS = /\{(\d+)\}|<(\d+)\/>|<(\d+)>|<\/(\d+)>/g;

/** Spaces and signs around a text are no part of the message: `✓ Saved`. */
const EDGES = /^((?:[\s·•→←↑↓✓✗×▸▾▶✦⧉⤢]|\+ )*)([^]*?)([\s·•→←↑↓✓✗×▸▾▶✦⧉⤢]*)$/;
function within(text: string, find: (bare: string) => string | null): string {
  const [, before = '', bare = '', after = ''] = EDGES.exec(text) ?? [];
  const found = bare === '' ? null : find(bare);
  return found === null ? text : before + found + after;
}

const translated = (message: string): string =>
  own?.words.get(message) ?? within(message, (bare) => own?.words.get(bare) ?? null);

const asText = (value: unknown): string =>
  typeof value === 'string' || typeof value === 'number' ? String(value) : '';

/** Put the parts of a message where the language wants them. */
export function t(message: string, args: readonly (string | number)[]): string;
export function t(
  message: string,
  args?: readonly unknown[],
  tags?: readonly Tag[],
): ReactNode;
export function t(
  message: string,
  args: readonly unknown[] = [],
  tags?: readonly Tag[],
): ReactNode {
  const text = translated(message);
  if (
    tags === undefined &&
    !args.some((one) => typeof one === 'object' && one !== null)
  ) {
    if (args.length === 0) return text;
    const out = text.replace(NUMBERS, (_, at: string) => asText(args[Number(at)]));
    // It is ready, so `shown` must not look for words of the app in its names.
    if (own !== null) remember(own, out, out);
    return out;
  }
  const top: ReactNode[] = [];
  const open: { inside: ReactNode[]; tag: string }[] = [{ inside: top, tag: '' }];
  let from = 0;
  const add = (one: ReactNode): void => {
    open[open.length - 1]?.inside.push(one);
  };
  const close = (): void => {
    const last = open.length > 1 ? open.pop() : undefined;
    const wrap = last && tags?.[Number(last.tag) - 1];
    if (last) add(wrap ? wrap(group(last.inside)) : group(last.inside));
  };
  for (const found of text.matchAll(PARTS)) {
    if (found.index > from) add(text.slice(from, found.index));
    from = found.index + found[0].length;
    const [, value, empty, start] = found;
    if (value !== undefined) add(args[Number(value)] as ReactNode);
    else if (empty !== undefined) add(tags?.[Number(empty) - 1]?.(null));
    else if (start !== undefined) open.push({ inside: [], tag: start });
    else close();
  }
  if (from < text.length) add(text.slice(from));
  while (open.length > 1) close();
  return group(top);
}
const group = (nodes: ReactNode[]): ReactNode =>
  nodes.length === 1 ? nodes[0] : createElement(Fragment, null, ...nodes);

/** “A”, “A and B” or “A, B and C”, with the word of the language. */
export const andList = (names: readonly string[]): string =>
  names.length < 2
    ? (names[0] ?? '')
    : t('{0} and {1}', [names.slice(0, -1).join(', '), names[names.length - 1] ?? '']);
/** The same with “or”. */
export const orList = (names: readonly string[]): string =>
  names.length < 2
    ? (names[0] ?? '')
    : t('{0} or {1}', [names.slice(0, -1).join(', '), names[names.length - 1] ?? '']);

// --- Texts that come as values --------------------------------------------------

/** Longer ones are documents of people, never a message. */
const LONGEST = 3000;
const WORD = /[\p{L}\p{N}]+/gu;

interface Pattern {
  parts: string[];
  /** Letters that are fixed. The pattern with the most of them wins. */
  weight: number;
  text: string;
  names: number[];
}
/** Every pattern is found by its rarest word. */
interface Patterns {
  byWord: Map<string, Pattern[]>;
  others: Pattern[];
}

function buildPatterns({ words: list, names }: List): Patterns {
  const all: { pattern: Pattern; found: Set<string> }[] = [];
  const often = new Map<string, number>();
  for (const [message, text] of list) {
    if (!message.includes('{') || /<\d+\/?>/.test(message)) continue;
    const parts = message.split(/\{\d+\}/);
    if (parts.length === 1) continue;
    const found = new Set<string>();
    let weight = 0;
    parts.forEach((part, at) => {
      for (const { 0: word, index } of part.matchAll(WORD)) {
        weight += word.length;
        // A word that touches a number can go on in it.
        const cut =
          (index === 0 && at > 0) ||
          (index + word.length === part.length && at < parts.length - 1);
        if (!cut) found.add(word);
      }
    });
    if (weight === 0) continue;
    for (const word of found) often.set(word, (often.get(word) ?? 0) + 1);
    all.push({ pattern: { parts, weight, text, names: names[message] ?? [] }, found });
  }
  const byWord = new Map<string, Pattern[]>();
  const others: Pattern[] = [];
  for (const { pattern, found } of all) {
    let best = '';
    for (const word of found)
      if (best === '' || (often.get(word) ?? 0) < (often.get(best) ?? 0)) best = word;
    const list = best === '' ? others : (byWord.get(best) ?? []);
    list.push(pattern);
    if (best !== '') byWord.set(best, list);
  }
  return { byWord, others };
}

/** Whether a text ends within a name in quotes or within brackets, such as
 * `Result of “Only what` and `Notes (date`. */
const isWithinName = (text: string): boolean =>
  text.split('“').length !== text.split('”').length ||
  text.split('(').length !== text.split(')').length;
/** `column{0}` is about `column2`, and not about `columns`. */
const isOneWord = (before: string, after: string): boolean =>
  /\p{L}$/u.test(before) && /^\p{L}/u.test(after);

/** What stands in the numbers of a pattern, or `null` when it does not fit. */
function fits({ parts, weight }: Pattern, text: string): string[] | null {
  const last = parts.length - 1;
  const first = parts[0] ?? '';
  const end = text.length - (parts[last] ?? '').length;
  if (end < first.length || !text.startsWith(first) || !text.endsWith(parts[last] ?? ''))
    return null;
  const out: string[] = [];
  let from = first.length;
  for (let at = 1; at < last; at++) {
    const part = parts[at] ?? '';
    const next = (after: number): number => {
      const found = text.indexOf(part, after);
      return found + part.length > end ? -1 : found;
    };
    const first = next(from);
    if (first < 0) return null;
    // The words of a name do not count: “Only what is new” is empty.
    let found = first;
    while (found >= 0 && isWithinName(text.slice(from, found))) found = next(found + 1);
    if (found < 0 && weight < WEAK) return null;
    if (found < 0) found = first;
    out.push(text.slice(from, found));
    from = found + part.length;
  }
  out.push(text.slice(from, end));
  const grown = out.some(
    (one, at) => isOneWord(parts[at] ?? '', one) || isOneWord(one, parts[at + 1] ?? ''),
  );
  return grown ? null : out;
}

/** Fewer fixed letters than this fit too much: only numbers, or a value in another
 * message. A sentence that stands by itself can be of a person. */
const WEAK = 5;
const DEEPEST = 3;
/** One message has at most so many sentences. */
const MOST_SENTENCES = 4;

/** `{0} is missing.` with its full stop goes before `{0} is missing`. */
const isBetter = (one: Pattern, than: Pattern): boolean =>
  one.weight === than.weight
    ? one.parts.join('').length > than.parts.join('').length
    : one.weight > than.weight;

function look(list: List, text: string, depth: number, alone = false): string | null {
  const { words } = list;
  const exact = words.get(text);
  if (exact !== undefined) return exact;
  // `1 needs a look.` is a message with a full stop, not one about `a look.`.
  const bare = text.endsWith('.') ? text.slice(0, -1) : null;
  const ended = bare === null ? undefined : words.get(bare);
  if (ended !== undefined) return `${ended}.`;
  if (text.length > LONGEST || !/\p{L}/u.test(text)) return null;
  // `A failed. B failed` is two messages, not one about `A failed. B`.
  const best = bestFit(list, text, alone);
  if (best === null || best.parts.some(isSeveral)) {
    const pieces = inPieces(list, text, depth, best === null);
    if (pieces !== null) return pieces;
  }
  // The end of a list of messages has a full stop of its own.
  if (best === null) {
    const inner = bare === null ? null : look(list, bare, depth, alone);
    return inner === null ? null : `${inner}.`;
  }
  return filled(list, best, depth);
}

interface Fit {
  is: Pattern;
  parts: string[];
}
const isSeveral = (part: string): boolean => /[.!?:]["”’)]? |\n| · |, /.test(part);

/** The pattern with the most fixed letters that this text has. */
function bestFit(list: List, text: string, alone: boolean): Fit | null {
  const patterns = (list.patterns ??= buildPatterns(list));
  const best: { fit: Fit | null } = { fit: null };
  const attempt = (one: Pattern): void => {
    if (best.fit !== null && !isBetter(one, best.fit.is)) return;
    const found = fits(one, text);
    if (found === null) return;
    // `{0} steps` counts, so it says nothing about “Dance steps”.
    const counts = one.parts.length === 2 && /^, \p{Ll}+$/u.test(one.parts.join(','));
    if (
      (counts || (one.weight < WEAK && alone)) &&
      found.some((part) => !/^[\d.,:\s]+$/.test(part))
    )
      return;
    best.fit = { is: one, parts: found };
  };
  for (const word of new Set(text.match(WORD)))
    patterns.byWord.get(word)?.forEach(attempt);
  patterns.others.forEach(attempt);
  return best.fit;
}

/** The translation of this pattern with what stood in the text. */
function filled(list: List, { is, parts }: Fit, depth: number): string {
  const { parts: fixed, text: target } = is;
  return target.replace(NUMBERS, (_, number: string) => {
    const at = Number(number);
    const part = parts[at] ?? '';
    // Names that people gave stand in quotes, or the list knows them.
    const given =
      is.names.includes(at) ||
      /^“[^“”]*”$/.test(part) ||
      (/[“‘„«"'`]\s?$/.test(fixed[at] ?? '') &&
        /^\s?[”’“»"'`]/.test(fixed[at + 1] ?? ''));
    if (given || depth >= DEEPEST) return part;
    // `X is not clear: “Y” is missing.` has the full stop of both messages.
    if (fixed[at + 1]?.startsWith('.') === true) {
      const whole = look(list, `${part}.`, depth + 1);
      if (whole?.endsWith('.') === true) return whole.slice(0, -1);
    }
    return look(list, part, depth + 1) ?? part;
  });
}

/** The sentences and lines of a text, and what stands between them. */
export function sentencesOf(text: string): { pieces: string[]; between: string[] } {
  const split = apart(text);
  return {
    pieces: split.filter((_, at) => at % 2 === 0),
    between: split.filter((_, at) => at % 2 === 1),
  };
}
/** The same in one list, with what stands between them at the odd places. */
const apart = (text: string): string[] =>
  text
    .replace(/([.!?:]["”’)]?) (?=[\p{Lu}\d“‘"'])/gu, '$1\ue000')
    .split(/(\ue000|\s*\n\s*| · )/)
    .map((one) => (one === '\ue000' ? ' ' : one));

/** One message that has several sentences itself. */
function lookWhole(list: List, text: string, depth: number): string | null {
  const exact = list.words.get(text);
  if (exact !== undefined) return exact;
  const best = bestFit(list, text, true);
  return best === null || best.parts.some(isSeveral) ? null : filled(list, best, depth);
}

/** Several messages in one text: lines, sentences, parts with a dot between, lists. */
function inPieces(
  list: List,
  text: string,
  depth: number,
  partly: boolean,
): string | null {
  if (depth >= DEEPEST) return null;
  const pieces = apart(text);
  if (pieces.length > 1) return everyPiece(list, pieces, depth, partly, MOST_SENTENCES);
  // A list only when every word of it is known. Else it can be a sentence.
  const words = text.split(/(, )/);
  return words.length > 1 ? everyPiece(list, words, depth, false, 1) : null;
}

/** The pieces, with what stands between them at the odd places. `most`: so many of
 * them can be one message, such as `It is not over yet. This is known so far.` */
function everyPiece(
  list: List,
  pieces: string[],
  depth: number,
  partly: boolean,
  most: number,
): string | null {
  let out = '';
  let isOther = false;
  for (let at = 0; at < pieces.length; at += 2) {
    let end = Math.min(at + 2 * (most - 1), pieces.length - 1);
    let found: string | null = null;
    for (; end > at; end -= 2) {
      found = lookWhole(list, pieces.slice(at, end + 1).join(''), depth + 1);
      if (found !== null) break;
    }
    const piece = pieces.slice(at, end + 1).join('');
    if (end === at)
      found = /\p{L}/u.test(piece) ? look(list, piece, depth + 1, true) : piece;
    if (found === null && !partly) return null;
    isOther ||= found !== null && found !== piece;
    out += (found ?? piece) + (pieces[end + 1] ?? '');
    at = end;
  }
  return isOther ? out : null;
}

function shownText(list: List, text: string): string {
  const before = list.known.get(text);
  if (before !== undefined) return before;
  const out = within(text, (bare) => look(list, bare, 0, true));
  remember(list, text, out);
  return out;
}
function remember({ known }: List, text: string, out: string): void {
  if (known.size >= 4000) known.clear();
  known.set(text, out);
}

/**
 * A value that people read, in the language of the app: the message, else a
 * message with its parts, else the text as it is. Never for texts of people.
 */
export function shown<T>(value: T): T {
  if (own === null) return value;
  if (typeof value === 'string') return shownText(own, value) as T;
  if (Array.isArray(value) && value.some((one) => typeof one === 'string'))
    return value.map((one: unknown) => shown(one)) as T;
  return value;
}

/** `shown` in any language (`Language::say`). Without its words, the text stays
 * as it is, see `loadWordsOf`. */
export function shownIn(language: Language, text: string): string {
  const list = listFor(language);
  return list === null ? text : shownText(list, text);
}

/** The same for a whole text of the app, and for nothing less
 * (`Language::whole`). `null`: it has none here. */
export const wholeIn = (language: Language, text: string): string | null =>
  listFor(language)?.words.get(text) ?? null;

const STEP = /\{\{node\.([^{}.]+)/g;
/** The text with `0`, `1` and so on for the steps in it, and what they are called. */
function withoutSteps(text: string): { text: string; steps: string[] } {
  const steps: string[] = [];
  const bare = text.replace(STEP, (_, step: string) => {
    if (!steps.includes(step)) steps.push(step);
    return `{{node.${String(steps.indexOf(step))}`;
  });
  return { text: bare, steps };
}

/** The steps of a new workflow have new ids, so `Late: {{node.x1.output}}` is
 * the text with `{{node.late.output}}` in it. */
function withItsSteps({ words }: List, text: string): string | null {
  if (!text.includes('{{node.')) return null;
  const asked = withoutSteps(text);
  for (const [message, translation] of words) {
    if (!message.includes('{{node.')) continue;
    const one = withoutSteps(message);
    if (one.text === asked.text)
      return translation.replace(
        STEP,
        (_, step: string) => `{{node.${asked.steps[one.steps.indexOf(step)] ?? step}`,
      );
  }
  return null;
}

/** The translation of a whole text of the app, and of nothing less. */
export function shownWhole(text: string): string {
  const list = own;
  if (list === null) return text;
  return within(text, (bare) => list.words.get(bare) ?? withItsSteps(list, bare));
}
/** A text of a person that goes the way of the texts of the app. */
export function asWritten(text: string): string {
  if (own !== null) remember(own, text, text);
  return text;
}

/** The words of an entry in the Inbox. Those of a message step are the person's
 * own, as `notify::show` in the core has it. */
export const entryWords = (kind: string, text: string): string =>
  kind === 'message' || (kind === 'chat' && !isOurs(text)) ? text : shown(text);

/** Mirrors `is_ours` in `chats/act.rs`: the rest is what a customer wrote. */
const isOurs = (line: string): boolean =>
  line.startsWith('New message ') ||
  line.startsWith('An answer did not arrive: ') ||
  line.startsWith('It is not known whether this answer arrived: ') ||
  line.endsWith(' waits for you') ||
  line.endsWith(' wait for you') ||
  line.endsWith(
    ' automatic answers within an hour. Two programs may be writing to each other.',
  ) ||
  line.endsWith(' did not get the answer') ||
  [
    'Handed over to you',
    'A file',
    'It is more than a day old, so no workflow answers it.',
    'It is too long for a workflow, so no workflow answers it.',
  ].includes(line);

const READ = ['title', 'placeholder', 'alt', 'label', 'aria-label', 'aria-description'];
/** The same for attributes that a component passes on. */
export function shownProps<T extends object>(props: T): T {
  if (own === null) return props;
  const out = { ...props } as Record<string, unknown>;
  for (const name of READ)
    if (typeof out[name] === 'string') out[name] = shown(out[name]);
  return out as T;
}

/** What a search looks through: the text as it is shown, and in English. */
export function findable(text: string): string {
  const here = shown(text);
  return here === text ? text : `${here} ${text}`;
}
/** Sorts names and labels as people of this language expect. */
export const byName = (a: string, b: string): number =>
  shown(a).localeCompare(shown(b), locale());
