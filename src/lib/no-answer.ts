/**
 * When an AI does not answer, and who is asked in its place. Twin of
 * `crates/core/src/no_answer.rs`; both read the same words of the programs and
 * the same cases.
 */
import type { AgentProfile } from './agents';
import { mayAct } from './ai-services';
import signs from './no-answer.json';
import { conflictOf, type Privacy } from './private-mode';
import { isRecord, resultMetadata } from './run-controls';
import type { StoredNodeResult, WorkflowNode } from './workflow';

export const WHY = [
  'notInstalled',
  'signedOut',
  'planLimit',
  'noCredit',
  'noKey',
  'noModel',
  'busy',
  'unreachable',
] as const;

export type Why = (typeof WHY)[number];

/** An AI with the name that it had then. */
export interface Named {
  id: string;
  name: string;
}

/** Who did a step in whose place, and why. */
export interface StandsIn {
  why: Why;
  first: Named;
  by: Named;
}

// -- In words ----------------------------------------------------------------

/** What a sentence needs. `first.name` tells the lists of texts that it is a name. */
type Called = Pick<Named, 'name'>;

/** The core says it before the reason why nobody else was asked. */
export function saysWhy(why: Why, first: Called): string {
  switch (why) {
    case 'notInstalled':
      return `${first.name} is not installed on this computer.`;
    case 'signedOut':
      return `${first.name} is signed out.`;
    case 'planLimit':
      return `${first.name} reached its limit.`;
    case 'noCredit':
      return `${first.name} has no credit left.`;
    case 'noKey':
      return `${first.name} has no key that works.`;
    case 'noModel':
      return `${first.name} cannot use its model.`;
    case 'busy':
      return `${first.name} is too busy or has a problem of its own.`;
    case 'unreachable':
      return `${first.name} cannot be reached.`;
  }
}

/** For the row of the AI that did not answer. */
export function goesOn(why: Why, first: Called, by: Called): string {
  switch (why) {
    case 'notInstalled':
      return `${first.name} is not installed on this computer, so the step goes on with ${by.name}.`;
    case 'signedOut':
      return `${first.name} is signed out, so the step goes on with ${by.name}.`;
    case 'planLimit':
      return `${first.name} reached its limit, so the step goes on with ${by.name}.`;
    case 'noCredit':
      return `${first.name} has no credit left, so the step goes on with ${by.name}.`;
    case 'noKey':
      return `${first.name} has no key that works, so the step goes on with ${by.name}.`;
    case 'noModel':
      return `${first.name} cannot use its model, so the step goes on with ${by.name}.`;
    case 'busy':
      return `${first.name} is too busy or has a problem of its own, so the step goes on with ${by.name}.`;
    case 'unreachable':
      return `${first.name} cannot be reached, so the step goes on with ${by.name}.`;
  }
}

/** The same before a run. */
export function wouldGoOn(why: Why, first: Called, by: Called): string {
  switch (why) {
    case 'notInstalled':
      return `${first.name} is not installed on this computer, so ${by.name} does this step.`;
    case 'signedOut':
      return `${first.name} is signed out, so ${by.name} does this step.`;
    case 'planLimit':
      return `${first.name} reached its limit, so ${by.name} does this step.`;
    case 'noCredit':
      return `${first.name} has no credit left, so ${by.name} does this step.`;
    case 'noKey':
      return `${first.name} has no key that works, so ${by.name} does this step.`;
    case 'noModel':
      return `${first.name} cannot use its model, so ${by.name} does this step.`;
    case 'busy':
      return `${first.name} is too busy or has a problem of its own, so ${by.name} does this step.`;
    case 'unreachable':
      return `${first.name} cannot be reached, so ${by.name} does this step.`;
  }
}

/** For the row of the AI that was asked in its place. */
export function didInstead(why: Why, first: Called, by: Called): string {
  switch (why) {
    case 'notInstalled':
      return `${first.name} is not installed on this computer, so ${by.name} did this step.`;
    case 'signedOut':
      return `${first.name} was signed out, so ${by.name} did this step.`;
    case 'planLimit':
      return `${first.name} reached its limit, so ${by.name} did this step.`;
    case 'noCredit':
      return `${first.name} had no credit left, so ${by.name} did this step.`;
    case 'noKey':
      return `${first.name} had no key that works, so ${by.name} did this step.`;
    case 'noModel':
      return `${first.name} could not use its model, so ${by.name} did this step.`;
    case 'busy':
      return `${first.name} was too busy or had a problem of its own, so ${by.name} did this step.`;
    case 'unreachable':
      return `${first.name} could not be reached, so ${by.name} did this step.`;
  }
}

// -- What the programs say ---------------------------------------------------

const SIGNS = (signs as { why: Why | null; says: string[] }[]).map(({ why, says }) => ({
  why,
  says: says.map((one) => new RegExp(one, 'i')),
}));

/**
 * The reason in what a program itself says about its failure. Never give it
 * the words of a model: they can be about anything.
 */
export function readNoAnswer(text: string): Why | null {
  return SIGNS.find(({ says }) => says.some((one) => one.test(text)))?.why ?? null;
}

/**
 * The same for a program that does not report what it does. Only one that
 * failed before it said anything has surely done nothing.
 */
export function readPrinted(stdout: string, stderr: string): Why | null {
  if (stdout.trim() !== '') return null;
  // eslint-disable-next-line no-control-regex -- the colours of a terminal
  const lines = stderr.replace(/\x1b\[[0-9;]*m/g, '').split(/\r?\n/);
  // OpenCode names each tool there, in a line that starts with a sign.
  if (lines.some((line) => /^\s*[|$%→←✱⚙◇] /u.test(line))) return null;
  // What it tried again is not why it gave up.
  return readNoAnswer(
    lines.filter((line) => !/retrying|reconnecting/i.test(line)).join('\n'),
  );
}

// -- The marks on a row ------------------------------------------------------

const isWhy = (value: unknown): value is Why =>
  (WHY as readonly unknown[]).includes(value);

const namedOf = (value: unknown): Named | null =>
  isRecord(value) && typeof value.id === 'string' && typeof value.name === 'string'
    ? { id: value.id, name: value.name }
    : null;

/** What is known about an AI that did not answer. */
export interface NoAnswer {
  why: Why;
  /** With the one that goes on, when there is one. */
  goesOn?: { first: Named; next: Named };
  /** The second choice that was not asked. */
  notAsked?: Named;
}

export function noAnswerOf(row: StoredNodeResult): NoAnswer | null {
  const { noAnswer } = resultMetadata(row);
  if (!isRecord(noAnswer) || !isWhy(noAnswer.why)) return null;
  const first = namedOf(noAnswer.first);
  const next = namedOf(noAnswer.next);
  const notAsked = namedOf(noAnswer.notAsked);
  return {
    why: noAnswer.why,
    ...(first !== null && next !== null && { goesOn: { first, next } }),
    ...(notAsked !== null && { notAsked }),
  };
}

export function standsInOf(row: StoredNodeResult): StandsIn | null {
  const { standsIn } = resultMetadata(row);
  if (!isRecord(standsIn) || !isWhy(standsIn.why)) return null;
  const first = namedOf(standsIn.first);
  const by = namedOf(standsIn.by);
  return first === null || by === null ? null : { why: standsIn.why, first, by };
}

/** What a row says about it, in one sentence. */
export function insteadLine(row: StoredNodeResult): string | null {
  const next = noAnswerOf(row);
  if (next?.goesOn !== undefined)
    return goesOn(next.why, next.goesOn.first, next.goesOn.next);
  const mark = standsInOf(row);
  if (mark === null) return null;
  const { why, first, by } = mark;
  return row.status === 'succeeded' || row.status === 'checked'
    ? didInstead(why, first, by)
    : wouldGoOn(why, first, by);
}

// -- Who is asked then -------------------------------------------------------

const acts = ({ connection }: AgentProfile): boolean => mayAct(connection);

/** The second choice of an AI, when its settings allow one. */
export function secondOf(
  first: AgentProfile,
  all: readonly AgentProfile[],
): AgentProfile | undefined {
  const id = (first.secondChoice ?? '').trim();
  return id === '' || id === first.id || acts(first)
    ? undefined
    : all.find((one) => one.id === id);
}

/** The AIs that a person can choose as the second one. */
export const secondChoices = (
  first: AgentProfile,
  all: readonly AgentProfile[],
): AgentProfile[] => all.filter((one) => one.id !== first.id && !acts(one));

/** The names of the AIs that would lose their second choice without this one. */
export const secondFor = (id: string, all: readonly AgentProfile[]): string[] =>
  all.filter((one) => one.id !== id && one.secondChoice === id).map(({ name }) => name);

export type Second =
  | { is: 'nobody' }
  | { is: 'ready'; by: AgentProfile }
  /** Chosen, but not for this step or not now. */
  | { is: 'refused'; by: AgentProfile; because: string };

/** Who does this step when `first` does not answer. */
export function secondForStep(
  node: WorkflowNode,
  first: AgentProfile,
  all: readonly AgentProfile[],
  privacy: Privacy,
  /** What this computer lacks for an AI. */
  missing: (profile: AgentProfile) => string | null,
): Second {
  const by = secondOf(first, all);
  if (by === undefined) return { is: 'nobody' };
  const because = acts(by)
    ? 'It works in its own system and could change things there.'
    : node.config.sessionGroup !== undefined
      ? 'This step goes on with a conversation that only the first AI knows.'
      : (conflictOf(privacy, node, by)?.problem ?? missing(by));
  return because === null ? { is: 'ready', by } : { is: 'refused', by, because };
}
