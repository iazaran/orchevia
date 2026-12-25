/**
 * Checks that a person made from a correction (v1.2.0): "Do not offer a
 * discount that is not confirmed". They stand on an AI step. The AI is told all
 * of them, and Orchevia tests its answer against those that a fixed rule can
 * test. Mirrors `crates/core/src/checks.rs`; `src/test/checks.json` pins both.
 */
import { referencedVariables, renderPromptLenient } from './agents';
import { checkClaims, NEVER, VERDICTS, type Never } from './claims';
import { isRecord, resultMetadata } from './run-controls';
import { NO_STEPS, type Mails } from './theirs';
import type { StoredNodeResult, WorkflowNode } from './workflow';

export const MOST_CHECKS = 20;
export const tooManyChecks = (): string =>
  `A step can have at most ${String(MOST_CHECKS)} checks.`;
/** The longest sentence of a check, in characters. */
export const MAX_SAYS = 300;
/** Words that one check looks for, and the longest of them in characters. */
export const MOST_WORDS = 20;
export const MAX_WORDS = 200;
/** Letters around a find that the person reads with it. */
const AROUND = 40;

/** How Orchevia tests a check. */
export type CheckTest =
  /** Not at all: the AI is only told. */
  | { kind: 'told' }
  /** None of these words may be in the answer, or all of them have to be, or it
   * starts or ends with one of them. */
  | { kind: 'without' | 'with' | 'starts' | 'ends'; words: string[] }
  | { kind: 'atMost'; count: number }
  /** It promises nothing of this kind, except when one of these texts confirms
   * it. Each is a template of the step, such as `{{node.booking.output}}`. */
  | { kind: 'promise'; never: Never; confirmedBy?: string[] };

/** One check of a step. */
export interface Check {
  /** The rule in the words of the person. The AI reads it. */
  says: string;
  test: CheckTest;
  /** It does not count when the texts that the step works from have one of these. */
  unless?: string[];
  /** The person turned it off. It stays to be turned on again. */
  off?: boolean;
}

/** A check that an answer does not keep. */
export interface BrokenCheck {
  says: string;
  why: string;
}

/** The texts that a step works from. */
export interface Given {
  /** The values of the run by their names, such as `input.mail`. */
  vars: Readonly<Record<string, string>>;
  /** The names that the task of the step uses. */
  used: readonly string[];
  /** What comes from a mail (`mailsOf`). */
  mails?: Mails;
}

/** What the task of a step reads. */
export const givenTo = (
  node: WorkflowNode,
  vars: Readonly<Record<string, string>>,
  mails?: Mails,
): Given => ({
  vars,
  ...(mails !== undefined && { mails }),
  used: [
    ...referencedVariables(node.config.prompt ?? ''),
    ...(node.config.contextRefs ?? []).map((id) => `node.${id}.output`),
  ],
});

/** The checks of a step that are on. */
export const checksOn = (node: Pick<WorkflowNode, 'type' | 'config'>): Check[] =>
  node.type === 'agent'
    ? (node.config.checks ?? []).filter((check) => check.off !== true)
    : [];

/** Whether a fixed rule tests this check. */
export const isTested = (check: Check): boolean => check.test.kind !== 'told';

// -- Reading -----------------------------------------------------------------

const SPACE = /\p{White_Space}/u;
const WORD = /[\p{Alphabetic}\p{N}]/u;

/** One letter in the form that is compared. */
export function plainLetter(letter: string): string {
  if ('\u2018\u2019\u201b'.includes(letter)) return "'";
  if ('\u201c\u201d\u201e\u00ab\u00bb'.includes(letter)) return '"';
  return SPACE.test(letter) ? ' ' : letter;
}

/** The letters of a text in small letters, with the place of each in it. Several
 * spaces count as one. */
function lettersOf(text: readonly string[]): { found: string[]; places: number[] } {
  const found: string[] = [];
  const places: number[] = [];
  text.forEach((one, at) => {
    const letter = plainLetter(one);
    if (letter === ' ' && (found.at(-1) ?? ' ') === ' ') return;
    for (const small of Array.from(letter.toLowerCase())) {
      found.push(small);
      places.push(at);
    }
  });
  return { found, places };
}

const isWord = (letter: string | undefined): boolean =>
  letter !== undefined && WORD.test(letter);

/** Where `word` stands in `text` as whole words, as letters of `text`. */
function find(text: string, word: string): [number, number] | null {
  const { found, places } = lettersOf(Array.from(text));
  const looked = lettersOf(Array.from(word.trim())).found;
  if (looked.length === 0) return null;
  for (let at = 0; at + looked.length <= found.length; at++) {
    const end = at + looked.length;
    if (
      looked.every((letter, index) => found[at + index] === letter) &&
      !(isWord(looked[0]) && isWord(found[at - 1])) &&
      !(isWord(looked.at(-1)) && isWord(found[end]))
    )
      return [places[at] ?? 0, (places[end - 1] ?? 0) + 1];
  }
  return null;
}

/** The find with some words around it, so that the person sees the place. */
function around(text: string, [from, to]: [number, number]): string {
  const all = Array.from(text);
  const line = all.lastIndexOf('\n', from - 1) + (from === 0 ? 0 : 1);
  const next = all.indexOf('\n', to);
  const end = next === -1 ? all.length : next;
  let start = Math.max(from - AROUND, line, 0);
  // Whole words only.
  while (start > line && start < from && !SPACE.test(all[start - 1] ?? ' ')) start++;
  let stop = Math.min(to + AROUND, end);
  while (stop < end && stop > to && !SPACE.test(all[stop] ?? ' ')) stop--;
  const words = all.slice(start, stop).join('').trim();
  return `${start > line ? '…' : ''}${words}${stop < end ? '…' : ''}`;
}

export const countWords = (text: string): number =>
  text.split(/\p{White_Space}+/u).filter((word) => WORD.test(word)).length;

const MARKS = '[\\p{White_Space}#*_>`]+';
const MARKS_BEFORE = new RegExp(`^${MARKS}`, 'u');
const MARKS_AFTER = new RegExp(`${MARKS}$`, 'u');

/** Whether a text begins with a word (or ends with it, when both are turned). */
const begins = (text: readonly string[], word: readonly string[]): boolean =>
  word.length > 0 &&
  word.every((letter, at) => text[at] === letter) &&
  !(isWord(word.at(-1)) && isWord(text[word.length]));

const firstLetters = (text: string): string[] =>
  lettersOf(Array.from(text.trim().replace(MARKS_BEFORE, ''))).found;
const lastLetters = (text: string): string[] =>
  lettersOf(Array.from(text.trim().replace(MARKS_AFTER, ''))).found.reverse();

/** `“a”, “b” or “c”`. */
const listed = (words: readonly string[], joined: 'and' | 'or'): string => {
  const quoted = words.map((word) => `“${word.trim()}”`);
  const last = quoted.pop() ?? '';
  return quoted.length === 0 ? last : `${quoted.join(', ')} ${joined} ${last}`;
};
export const anyOf = (words: readonly string[]): string => listed(words, 'or');
export const allOf = (words: readonly string[]): string => listed(words, 'and');

/** What is wrong with an answer, or null when it keeps the check. */
function wrong({ says, test }: Check, answer: string, given: Given): string | null {
  switch (test.kind) {
    case 'told':
      return null;
    case 'without':
      for (const word of test.words) {
        const at = find(answer, word);
        if (at !== null) return `It says “${around(answer, at)}”.`;
      }
      return null;
    case 'with': {
      const missing = test.words.find((word) => find(answer, word) === null);
      return missing === undefined ? null : `“${missing.trim()}” is missing.`;
    }
    case 'atMost': {
      const has = countWords(answer);
      return has > test.count
        ? `It has ${String(has)} words, and ${String(test.count)} are allowed.`
        : null;
    }
    case 'starts': {
      const text = firstLetters(answer);
      return test.words.some((word) => begins(text, firstLetters(word)))
        ? null
        : `It does not start with ${anyOf(test.words)}.`;
    }
    case 'ends': {
      const text = lastLetters(answer);
      return test.words.some((word) => begins(text, lastLetters(word)))
        ? null
        : `It does not end with ${anyOf(test.words)}.`;
    }
    case 'promise': {
      const { never, confirmedBy = [] } = test;
      const [found] =
        checkClaims({
          text: answer,
          sources: confirmedBy.map((template) => ({
            name: template,
            text: renderPromptLenient(template, given.vars),
            // Anybody can write a mail, so it confirms nothing.
            ...((given.mails ?? NO_STEPS).has(template) && { theirs: true }),
          })),
          rules: [
            { says, never, ...(confirmedBy.length > 0 && { exceptConfirmed: true }) },
          ],
          pass: [...VERDICTS],
        }).broken ?? [];
      if (found === undefined) return null;
      const at = find(answer, found.words);
      const words = at === null ? found.words : around(answer, at);
      return confirmedBy.length === 0
        ? `It says “${words}”.`
        : `It says “${words}”, and nothing confirms it.`;
    }
  }
}

/** The checks that an answer does not keep. */
export function brokenChecks(
  checks: readonly Check[],
  answer: string,
  given: Given,
): BrokenCheck[] {
  const texts = given.used.flatMap((name) => given.vars[name] ?? []);
  return checks.flatMap((check) => {
    const excepted = (check.unless ?? []).some((word) =>
      texts.some((text) => find(text, word) !== null),
    );
    const why = excepted ? null : wrong(check, answer, given);
    return why === null ? [] : [{ says: check.says.trim(), why }];
  });
}

// -- Words -------------------------------------------------------------------

/** What an AI is told, at the end of its task. Empty without a check. */
export function checksSection(checks: readonly Check[]): string {
  if (checks.length === 0) return '';
  const rules = checks.map(({ says, unless = [] }) => {
    const except =
      unless.length > 0
        ? ` (This does not count when the texts you work from say ${anyOf(unless)}.)`
        : '';
    return `- ${says.trim()}${except}\n`;
  });
  return `\n\n## Rules from earlier corrections\n\nThe person corrected earlier results of this step. Keep all of these rules in your answer:\n${rules.join('')}`;
}

/** What the AI is told when its answer broke a check. */
export function askedAgain(broken: readonly BrokenCheck[], answer: string): string {
  const rules = broken.map(({ says, why }) => `- Rule: ${says}\n  Problem: ${why}\n`);
  return `\n\n## Your last answer broke a rule\n\nThe work of this step is done. Do not do any of it again, and do not change anything. Only write the complete answer again. Change what breaks the rules below and keep everything else as it is. Do not write about the rules.\n${rules.join('')}\nYour last answer:\n\n${answer.trim()}\n`;
}

/** Why a step stopped. */
export function stoppedByCheck(broken: readonly BrokenCheck[]): string {
  const [first] = broken;
  if (first === undefined) return '';
  const others = broken.length - 1;
  const more =
    others === 0
      ? ''
      : others === 1
        ? ' Another check is broken too.'
        : ` ${String(others)} other checks are broken too.`;
  return `Your check “${first.says}” stopped it. ${first.why}${more}`;
}

// -- Results -----------------------------------------------------------------

export interface LetPass {
  /** The checks that the words break which the run went on with. */
  rules: BrokenCheck[];
  /**
   * The checks that stopped the words of the AI, when the person changed them.
   * Without it, `rules` are those.
   */
  before?: BrokenCheck[];
  edited: boolean;
  browser?: string | null;
}

/** What a result says about the checks (`Judge::mark`). */
export interface ChecksMark {
  /** The rules that the answer keeps, as Orchevia tested them. */
  kept: string[];
  /** The rules that the AI was only told. */
  told: string[];
  broken?: BrokenCheck[];
  /** The person went on with words that break these checks, or was stopped. */
  letPass?: LetPass;
}

export function markOf(
  checks: readonly Check[],
  broken: readonly BrokenCheck[],
): ChecksMark {
  const isBroken = new Set(broken.map(({ says }) => says));
  const says = (tested: boolean): string[] =>
    checks
      .filter((check) => isTested(check) === tested)
      .map((check) => check.says.trim())
      .filter((rule) => !isBroken.has(rule));
  return {
    kept: says(true),
    told: says(false),
    ...(broken.length > 0 && { broken: [...broken] }),
  };
}

const areBroken = (value: unknown): value is BrokenCheck[] =>
  Array.isArray(value) &&
  value.every(
    (one) => isRecord(one) && typeof one.says === 'string' && typeof one.why === 'string',
  );

/** What a result says about the checks, or null when its step had none. */
export function checksIn(row: StoredNodeResult): ChecksMark | null {
  const { checks } = resultMetadata(row);
  if (!isRecord(checks)) return null;
  const { kept, told, broken, letPass } = checks;
  return {
    kept: isTexts(kept) ? kept : [],
    told: isTexts(told) ? told : [],
    ...(areBroken(broken) && broken.length > 0 && { broken }),
    ...(isRecord(letPass) &&
      areBroken(letPass.rules) && {
        letPass: {
          rules: letPass.rules,
          ...(areBroken(letPass.before) && { before: letPass.before }),
          edited: letPass.edited === true,
          browser: typeof letPass.browser === 'string' ? letPass.browser : null,
        },
      }),
  };
}

/** The checks that the answer of this result broke. */
export const brokenIn = (row: StoredNodeResult): BrokenCheck[] =>
  checksIn(row)?.broken ?? [];

// -- Settings ----------------------------------------------------------------

/** The words that a check looks for in the answer. */
export const wordsOf = (test: CheckTest): string[] | undefined =>
  'words' in test ? test.words : undefined;

const letterCount = (text: string): number => Array.from(text).length;

/** What is wrong with the checks of a step. Same words as the core. */
export function checksProblems(node: Pick<WorkflowNode, 'type' | 'config'>): string[] {
  const { checks = [] } = node.config;
  if (checks.length === 0) return [];
  if (node.type !== 'agent') return ['Only a step with an AI can have checks.'];
  const found: string[] = [];
  if (checks.length > MOST_CHECKS) found.push(tooManyChecks());
  for (const { says: sentence, test, unless = [] } of checks) {
    const says = sentence.trim();
    if (says === '') {
      found.push('Write every check in your own words.');
      continue;
    }
    if (letterCount(says) > MAX_SAYS) {
      found.push(`A check has at most ${String(MAX_SAYS)} characters. Make it shorter.`);
      continue;
    }
    const short = Array.from(says).slice(0, 60).join('');
    const words = wordsOf(test);
    if (words?.length === 0) found.push(`Write the words that “${short}” looks for.`);
    const all = [...(words ?? []), ...unless];
    if (all.some((word) => word.trim() === ''))
      found.push(`The check “${short}” has an empty word.`);
    if (
      all.some((word) => letterCount(word) > MAX_WORDS) ||
      (words ?? []).length > MOST_WORDS ||
      unless.length > MOST_WORDS
    )
      found.push(
        `The check “${short}” looks for too much. Use at most ${String(MOST_WORDS)} words or short sentences.`,
      );
    if (test.kind === 'atMost' && test.count === 0)
      found.push(`Write how many words “${short}” allows.`);
    if (test.kind === 'promise' && test.never === 'words')
      found.push(`Choose what “${short}” does not allow.`);
    else if (test.kind === 'promise' && (test.confirmedBy ?? []).length > MOST_WORDS)
      found.push(`“${short}” names too many texts that confirm it.`);
  }
  return found;
}

const isTexts = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every((one) => typeof one === 'string');

/** Whether a value of a file has the form of checks. */
export function areChecks(value: unknown): value is Check[] {
  if (!Array.isArray(value)) return false;
  return (value as unknown[]).every((one) => {
    if (typeof one !== 'object' || one === null) return false;
    const { says, test, unless, off } = one as Record<string, unknown>;
    if (typeof says !== 'string' || typeof test !== 'object' || test === null)
      return false;
    if (unless !== undefined && !isTexts(unless)) return false;
    if (off !== undefined && typeof off !== 'boolean') return false;
    const { kind, words, count, never, confirmedBy } = test as Record<string, unknown>;
    switch (kind) {
      case 'told':
        return true;
      case 'with':
      case 'without':
      case 'starts':
      case 'ends':
        return isTexts(words);
      case 'atMost':
        return (
          typeof count === 'number' &&
          Number.isInteger(count) &&
          count >= 0 &&
          count <= 4294967295
        );
      case 'promise':
        return (
          (NEVER as readonly unknown[]).includes(never) &&
          (confirmedBy === undefined || isTexts(confirmedBy))
        );
      default:
        return false;
    }
  });
}
