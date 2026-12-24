/**
 * Past work that a change is tested on (mirror of `orchevia-core`
 * `examples.rs`; `src/test/examples.json` pins what counts as the same).
 */
import type { FixtureResult } from './run-controls';
import type { RunMemory } from './run-memory';
import { sameContent, type Workflow } from './workflow';

/** One thing that a run sent or changed, or would have. */
export interface Act {
  nodeId: string;
  step: string;
  /** In words, with where it goes. */
  what: string;
  text: string;
}

/** Something that a test could not find out. */
export interface Untested {
  nodeId: string;
  step: string;
  why: string;
}

export interface Outcome {
  /** The text that the run ended with. */
  text: string;
  actions: Act[];
  untested?: Untested[];
  /** Why it ended early. */
  problem?: string;
}

/** What a step answered to one question. */
export interface StoredAnswer {
  nodeId: string;
  asked: string;
  result: FixtureResult;
}

export interface Example {
  id: string;
  workflowId: string;
  name: string;
  inputs: Record<string, string>;
  /** The day it is about: a test takes this one for today. */
  at: string;
  answers?: StoredAnswer[];
  /** The steps with an answer. */
  stored?: string[];
  memory?: RunMemory;
  /** What is right, as the person accepted it. */
  expected: Outcome;
  /** Kept away from everything that learns, to see whether it learned. */
  apart?: boolean;
  /** Made-up values, so it may be given to others. */
  invented?: boolean;
  enabled: boolean;
  note?: string;
  runId?: string;
  createdAt?: string;
  updatedAt?: string;
}

/** Without `then` it is new, without `now` it is missing. */
export interface Change {
  part: 'result' | 'action';
  /** The field, or what the action does. Empty for a whole text. */
  name: string;
  then?: string;
  now?: string;
}

export type Verdict = 'same' | 'different' | 'broken' | 'untested';
export type Judged = 'better' | 'asGood' | 'worse';

/** What the answers of the AI took when they were asked, also when a test took
 * one of then and paid nothing. */
export interface Work {
  answers: number;
  costUsd: number;
  /** Answers whose AI did not say what they cost. */
  unknownCosts: number;
  durationMs: number;
}

/** One of several AIs that go through the same examples. */
export interface Contender {
  /** The tests of one comparison share it. */
  group: string;
  name: string;
  /** The steps that it does. */
  steps: string[];
  /** The saved AI. Without one it is the workflow as it is. */
  profileId?: string;
}

export interface TrialCase {
  exampleId: string;
  name: string;
  runId?: string;
  /** What is right, as the person accepted it. */
  then: Outcome;
  /** What the workflow did before the change, and whether that was right. */
  before?: Outcome;
  was?: Verdict;
  now?: Outcome;
  verdict?: Verdict;
  changes: Change[];
  /** The checks of the person that it broke, in words. */
  broken?: string[];
  /** Steps that took their answer of then, and steps that were asked anew. */
  stored: string[];
  asked: string[];
  costUsd: number;
  unknownCosts: number;
  durationMs: number;
  work?: Work;
  judged?: Judged;
}

/** What a test may do beside taking the answers of then. */
export interface Allowed {
  /** Ask the AI anew where the question is another one now. */
  ask: boolean;
  /** Read pages, files and apps anew where the step is another one now. */
  read: boolean;
}

export interface Trial {
  id: string;
  workflowId: string;
  workflow: Workflow;
  before?: Workflow;
  allowed: Allowed;
  contender?: Contender;
  state: 'running' | 'done' | 'stopped';
  cases: TrialCase[];
  createdAt: string;
  finishedAt?: string;
}

/** How a run knows that it is part of a test. */
export interface TrialRun {
  trialId: string;
  exampleId: string;
  allowed: Allowed;
  at: string;
  fromRun?: string;
}

export const MAX_EXAMPLES = 100;
export const MAX_CASES = 50;
const MAX_NAME = 200;

/** The words of a step that was left out, for what the person can allow. */
export const ASK_AGAIN = 'The AI is asked something else now.';
export const READ_AGAIN = 'It reads something else now.';
export const USES_UNTESTED = 'It uses the result of a step that this test could not try.';

/** Why an example cannot be saved, in the words of the engine. */
export function exampleProblem(name: string): string | null {
  const letters = Array.from(name.trim()).length;
  if (letters === 0) return 'Give the example a name.';
  return letters > MAX_NAME
    ? `The name has at most ${String(MAX_NAME)} characters.`
    : null;
}

/** The first line with words, not too long for a name. */
export function firstLine(text: string): string {
  const line = text
    .split('\n')
    .map((one) => one.trim())
    .find((one) => one !== '');
  const letters = Array.from(line ?? '');
  return letters.length > 80 ? `${letters.slice(0, 80).join('')}…` : letters.join('');
}

/** What a run was about: the first values that it was given. */
export function exampleName(
  workflow: Pick<Workflow, 'inputs'> | undefined,
  inputs: Readonly<Record<string, string>>,
): string | undefined {
  const given = (workflow?.inputs ?? [])
    .map(({ name }) => firstLine(inputs[name] ?? ''))
    .filter((value) => value !== '')
    .slice(0, 2);
  return given.length === 0 ? undefined : given.join(' · ');
}

// -- Comparing -----------------------------------------------------------------

/** The JSON of a text, also inside a fenced block. */
function jsonIn(text: string): unknown {
  const whole = text.trim();
  const fenced = /^```[^\n]*\n([\s\S]*)```$/.exec(whole);
  const inner = (fenced?.[1] ?? whole).trim();
  if (!/^[[{]/.test(inner)) return undefined;
  try {
    return JSON.parse(inner) as unknown;
  } catch {
    return undefined;
  }
}

/** Every value of a JSON text with its place, such as `2 › amount`. */
function fieldsOf(
  value: unknown,
  place = '',
  into = new Map<string, string>(),
): Map<string, string> {
  const below = (name: string): string => (place === '' ? name : `${place} › ${name}`);
  if (Array.isArray(value) && value.length > 0)
    value.forEach((one, at) => fieldsOf(one, below(String(at + 1)), into));
  else if (
    typeof value === 'object' &&
    value !== null &&
    !Array.isArray(value) &&
    Object.keys(value).length > 0
  )
    for (const [name, one] of Object.entries(value)) fieldsOf(one, below(name), into);
  else into.set(place, typeof value === 'string' ? value.trim() : JSON.stringify(value));
  return into;
}

/** Without what nobody sees: line ends, spaces at the end, empty lines around. */
const plain = (text: string): string =>
  text
    .trim()
    .split(/\r?\n/)
    .map((line) => line.trimEnd())
    .join('\n');

function textChanges(
  part: Change['part'],
  name: string,
  before: string,
  after: string,
): Change[] {
  const [then, now] = [plain(before), plain(after)];
  if (then === now) return [];
  const [old, fresh] = [jsonIn(then), jsonIn(now)];
  if (old !== undefined && fresh !== undefined) {
    const [a, b] = [fieldsOf(old), fieldsOf(fresh)];
    const names = [...new Set([...a.keys(), ...b.keys()])];
    names.sort((x, y) => (x < y ? -1 : x > y ? 1 : 0));
    return names
      .filter((field) => a.get(field) !== b.get(field))
      .map((field) => {
        const [was, is] = [a.get(field), b.get(field)];
        return {
          part,
          name: [name, field].filter((one) => one !== '').join(' › '),
          ...(was !== undefined && { then: was }),
          ...(is !== undefined && { now: is }),
        };
      });
  }
  return [{ part, name, ...(then !== '' && { then }), ...(now !== '' && { now }) }];
}

/** What is another one now. An action is the same one when it is the same step,
 * or when it does the same at the same place. */
export function outcomeChanges(then: Outcome, now: Outcome): Change[] {
  const left = [...now.actions];
  const pairs = then.actions.map((old): { old: Act; fresh: Act | undefined } => ({
    old,
    fresh: undefined,
  }));
  const same: ((a: Act, b: Act) => boolean)[] = [
    (a, b) => a.what === b.what && plain(a.text) === plain(b.text),
    (a, b) => a.nodeId !== '' && a.nodeId === b.nodeId,
    (a, b) => a.what === b.what,
  ];
  for (const is of same)
    for (const pair of pairs.filter(({ fresh }) => fresh === undefined)) {
      const at = left.findIndex((act) => is(pair.old, act));
      if (at >= 0) pair.fresh = left.splice(at, 1)[0];
    }
  const whole = (act: Act): string => (act.text.trim() === '' ? act.what : act.text);
  const found: Change[] = [];
  for (const { old, fresh } of pairs) {
    if (fresh === undefined) {
      found.push({ part: 'action', name: old.what, then: whole(old) });
      continue;
    }
    if (old.what !== fresh.what)
      found.push({ part: 'action', name: old.step, then: old.what, now: fresh.what });
    found.push(...textChanges('action', fresh.what, old.text, fresh.text));
  }
  for (const act of left) found.push({ part: 'action', name: act.what, now: whole(act) });
  // What was sent is compared already, so the same text is not told twice.
  const told = ({ text, actions }: Outcome): boolean =>
    actions.some((act) => plain(act.text) === plain(text));
  if (!(told(then) && told(now)))
    found.push(...textChanges('result', '', then.text, now.text));
  return found;
}

export function verdictOf(
  now: Outcome,
  changes: readonly Change[],
  broken: readonly string[] = [],
): Verdict {
  if (broken.length > 0 || (now.problem ?? '') !== '') return 'broken';
  if ((now.untested ?? []).length > 0) return 'untested';
  return changes.length === 0 ? 'same' : 'different';
}

/** The part that decides what a run does: not the names and places of steps. */
const working = ({ nodes, edges, inputs, defaults }: Workflow): unknown => ({
  nodes: nodes.map(({ position: _position, label: _label, ...node }) => node),
  edges: edges.map(({ id: _id, ...edge }) => edge),
  inputs: inputs ?? [],
  defaults: defaults ?? {},
});

/** Whether both do the same, so a test of the one holds for the other. */
export const sameWork = (a: Workflow, b: Workflow): boolean =>
  a === b || sameContent(working(a), working(b));

// -- For the screen --------------------------------------------------------------

/** The cases that were right before the change and are not any more. */
export const madeWorse = (trial: Trial): TrialCase[] =>
  trial.cases.filter(
    (one) =>
      one.was === 'same' && (one.verdict === 'different' || one.verdict === 'broken'),
  );

export interface Count {
  verdict: Verdict;
  count: number;
}

export function verdictCounts(trial: Trial): Count[] {
  const order: Verdict[] = ['broken', 'different', 'untested', 'same'];
  return order
    .map((verdict) => ({
      verdict,
      count: trial.cases.filter((one) => one.verdict === verdict).length,
    }))
    .filter(({ count }) => count > 0);
}

/** What the person could allow, so that nothing stays untested. */
export function stillOpen(trial: Trial): { ask: number; read: number } {
  const count = (why: string): number =>
    trial.cases.filter((one) =>
      (one.now?.untested ?? []).some((step) => step.why === why),
    ).length;
  return {
    ask: trial.allowed.ask ? 0 : count(ASK_AGAIN),
    read: trial.allowed.read ? 0 : count(READ_AGAIN),
  };
}
