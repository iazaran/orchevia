/**
 * A workflow for somebody else, in one file that also shows that it works
 * (mirror of `orchevia-core` `routine.rs`). The core makes, reads and tests the
 * file; here are only the words for it.
 */
import { locale, shown } from './language';
import { placeWords } from './place-words';
import { appActionTitle } from './business-apps';
import type { Outcome, TrialCase } from './examples';
import type { FoundKind } from './share-copy';
import type { TouchLabel } from './touch';
import type { NodeKind, Workflow, WorkflowNode } from './workflow';

export type RoutineSystem = 'windows' | 'macos' | 'linux';
export type RoutineNeedKind =
  | 'ai'
  | 'app'
  | 'key'
  | 'service'
  | 'mailbox'
  | 'website'
  | 'folder'
  | 'file'
  | 'program'
  | 'gitHub'
  | 'unfinished';

/** Something that the person chooses or sets up. */
export interface RoutineNeed {
  kind: RoutineNeedKind;
  name: string;
  /** The names of the steps, and the id of the first one. */
  steps: string[];
  node: string;
}

export interface RoutineSample {
  name: string;
  /** The day that it takes for today, such as `2026-12-24`. */
  day: string;
  /** The language of the app that it was made with, such as `nl`. */
  language?: string;
  inputs: Record<string, string>;
  answers?: {
    step: string;
    text: string;
    failed?: boolean;
    exitCode?: number;
    fresh?: boolean;
    more?: Record<string, unknown>;
  }[];
  expected: Outcome;
}

/** How many examples ended how. */
export interface RoutineCount {
  examples: number;
  same: number;
  different: number;
  broken: number;
  untested: number;
}

/** `worked`: done again here. `passed`: it waits or asks a person. `held`: only
 * shown. `saved` and `fresh`: it took an answer of the file. */
export type RoutineHow = 'worked' | 'passed' | 'held' | 'saved' | 'fresh' | 'not';

export interface RoutineStepTest {
  step: string;
  name: string;
  how: RoutineHow;
  why?: string;
}

/** What the author's computer says about its test. */
export interface RoutineTests extends RoutineCount {
  day: string;
  app: string;
  system: RoutineSystem;
  steps: RoutineStepTest[];
}

/** The part of the file that makes a workflow a routine. */
export interface Routine {
  version: number;
  description?: string;
  author?: string;
  license?: string;
  reach: TouchLabel;
  needs: RoutineNeed[];
  fits: { app: string; systems: RoutineSystem[]; steps: string[] };
  examples: RoutineSample[];
  tests?: RoutineTests;
}

/** Where the file says less than its steps do. */
export interface ReachDifference {
  wrong: 'notSaid' | 'noQuestion' | 'onlySaid';
  what: string;
  where?: string;
}

/** A file that was read, as this computer sees it. */
export interface OpenedRoutine {
  workflow: Workflow;
  routine: Routine;
  reach: TouchLabel;
  differences: ReachDifference[];
  needs: RoutineNeed[];
  system: RoutineSystem;
  /** Steps that cannot work on this computer, and why. */
  unfit: { node: string; step: string; why: string }[];
  /** What is left out when it is added. */
  notes: string[];
}

export interface RoutineProof {
  cases: TrialCase[];
  count: RoutineCount;
  steps: RoutineStepTest[];
}

/** Something in the file that may be private. */
export interface RoutineFind {
  kind: FoundKind;
  value: string;
  places: string[];
  /** The word that takes its place. */
  word: string;
  /** It opens something, so the file cannot have it. */
  blocks: boolean;
  /** Only in examples, whose values the person called made up. */
  madeUp: boolean;
}

export interface RoutineWish {
  /** The ids of the examples that go along. */
  examples: string[];
  description: string;
  author: string;
  license: string;
  decisions: { value: string; keep: boolean }[];
}

export interface MadeRoutine {
  finds: RoutineFind[];
  /** How many of them still need a decision or stop the file. */
  open: number;
  /** What stays on this computer, in words. */
  leftOut: string[];
  proof: RoutineProof | null;
  opened: OpenedRoutine | null;
  file: string | null;
  fileName: string;
}

/** A value of a real example and the one that takes its place. */
export interface MadeUpWord {
  kind: FoundKind;
  value: string;
  word: string;
}

/** Whether a text is such a file. The core reads it. */
export function isRoutine(text: string): boolean {
  if (!text.includes('"routine"')) return false;
  try {
    const value: unknown = JSON.parse(text.replace(/^\ufeff/, ''));
    const part = (value as { routine?: unknown } | null)?.routine;
    return typeof part === 'object' && part !== null && !Array.isArray(part);
  } catch {
    return false;
  }
}

export const SYSTEM_NAMES: Record<RoutineSystem, string> = {
  windows: 'Windows',
  macos: 'macOS',
  linux: 'Linux',
};

/** What the person chooses or sets up, by kind. */
export const NEED_WORDS: Record<RoutineNeedKind, string> = {
  ai: 'An AI for the role',
  app: 'The app',
  key: 'A key with the name',
  service: 'A place for messages',
  mailbox: 'A mailbox',
  website: 'A website that you show once',
  folder: 'A folder',
  file: 'A file',
  program: 'The program',
  gitHub: 'A sign-in to',
  unfinished: 'Something that its author left open',
};

/** What a step does, for somebody who sees the workflow for the first time. */
const STEP_WORDS: Record<NodeKind, string> = {
  start: 'Starts',
  end: 'Ends',
  agent: 'Asks an AI',
  approval: 'Asks you before it goes on',
  command: 'Runs a program',
  condition: 'Chooses how it goes on',
  data: 'Changes a text or a list, without an AI',
  file: 'Works with a file',
  git: 'Works with Git',
  github: 'Works on GitHub',
  http: 'Opens a web address',
  mcp: 'Uses an app',
  message: 'Writes a message',
  ticket: 'Reads a ticket',
  wait: 'Waits',
  workflow: 'Runs another workflow',
};

export function stepWords({ type, config }: WorkflowNode): string {
  if (type === 'http' && config.appAction !== undefined)
    return appActionTitle(config.appAction);
  if (type === 'http' && config.website !== undefined)
    return 'Reads a list on a website where you sign in';
  if (type === 'http' && (config.http?.invoice ?? '') !== '') return 'Sends an e-invoice';
  if (type === 'file' && config.file?.action === 'invoice')
    return 'Reads and checks e-invoices';
  if (type === 'file' && config.file?.action === 'makeInvoice')
    return 'Makes an e-invoice';
  return STEP_WORDS[type];
}

export const HOW_WORDS: Record<RoutineHow, string> = {
  worked: 'Worked out again',
  passed: 'Went on without waiting or asking',
  held: 'Only shown, nothing was sent or changed',
  saved: 'Took the saved answer',
  fresh: 'Took an answer that was asked anew for a test',
  not: 'Not tested',
};

/** What the examples showed, in one sentence. `untested` is never a pass. */
export function countSentence(count: RoutineCount): string {
  const { examples, same, untested, different, broken } = count;
  if (examples === 0) return 'It has no example, so nothing was tested.';
  if (same === examples)
    return examples === 1
      ? 'The example gave the expected result.'
      : `All ${String(examples)} examples gave the expected result.`;
  const parts = [
    `${String(same)} of ${String(examples)} examples gave the expected result.`,
    different > 0 ? `Another result: ${String(different)}.` : '',
    broken > 0 ? `Stopped with a mistake: ${String(broken)}.` : '',
    untested > 0 ? `Not tested to the end: ${String(untested)}.` : '',
  ];
  return parts.filter((part) => part !== '').join(' ');
}

/** Whether the examples gave here what they gave the author. */
export function besideAuthor(
  here: RoutineCount,
  said: RoutineCount | undefined,
): { same: boolean; text: string } {
  if (here.examples === 0)
    return { same: false, text: 'There is nothing to try: the file has no example.' };
  if (said === undefined)
    return {
      same: false,
      text: 'The author did not say how it ended there, so there is nothing to compare with.',
    };
  const equal = (['examples', 'same', 'different', 'broken', 'untested'] as const).every(
    (name) => here[name] === said[name],
  );
  if (!equal)
    return { same: false, text: 'This is not what the author’s computer says.' };
  return here.same === here.examples
    ? { same: true, text: 'The same result as at the author.' }
    : {
        same: false,
        text: 'The same as at the author, and not everything gave the expected result there either.',
      };
}

/** What is wrong with what the file says about itself. */
export function differenceSentence({ wrong, what, where }: ReachDifference): string {
  const it =
    where === undefined || where === ''
      ? shown(what)
      : `${shown(what)} ${placeWords(where)}`;
  if (wrong === 'notSaid') return `The author’s list does not say this: ${it}.`;
  if (wrong === 'noQuestion')
    return `The author’s list says that it asks first, and it does not: ${it}.`;
  return `Only the author’s list says this: ${it}.`;
}

/** The day of a test, as the person writes days. */
export function dayText(day: string): string {
  const date = new Date(`${day}T12:00:00Z`);
  return Number.isNaN(date.getTime())
    ? day
    : date.toLocaleDateString(locale(), { dateStyle: 'long', timeZone: 'UTC' });
}
