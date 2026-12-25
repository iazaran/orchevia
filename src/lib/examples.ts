/**
 * Past work that a change is tested on (mirror of `orchevia-core`
 * `examples.rs`; `src/test/examples.json` pins what counts as the same).
 */
import { factCheckOf } from './data-change';
import type { Beside, FromN8n } from './from-n8n';
import type { FixtureResult } from './run-controls';
import type { RunMemory } from './run-memory';
import { plain, textChanges } from './text-changes';
import { sameContent, type Workflow, type WorkflowNode } from './workflow';

/** One thing that a run sent or changed, or would have. */
export interface Act {
  nodeId: string;
  step: string;
  /** In words, with where it goes. */
  what: string;
  text: string;
  /** What the words do not say: the project, the folder, the key. Absent when
   * nobody noted it. */
  to?: string;
  /** What became of the records in `text`, with the values that the table gets. Absent
   * when it keeps none, or when a person wrote another text. */
  stored?: string;
}

/** The act with another text. What a table got for the one before says nothing about it. */
export function withText({ stored: _stored, ...act }: Act, text: string): Act {
  return { ...act, text };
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
  /** A test asked it anew after the run that the example comes from. */
  fresh?: boolean;
  /** What the step worked on, when it only confirms what it did. */
  target?: string;
  /** Why it failed then. */
  problem?: string;
}

export interface Example {
  id: string;
  workflowId: string;
  name: string;
  inputs: Record<string, string>;
  /** The day it is about: a test takes this one for today. */
  at: string;
  /** The time zone of then, in minutes from UTC. Without one it is that of here. */
  zone?: number;
  /** The language of the app then: a test writes in this one, so it compares. */
  language?: string;
  answers?: StoredAnswer[];
  /** The steps with an answer. */
  stored?: string[];
  memory?: RunMemory;
  /** What is right, as the person accepted it. */
  expected: Outcome;
  /** What n8n did with these values. Such an example compares with n8n, step by
   * step (`from-n8n.ts`). */
  fromN8n?: FromN8n;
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
  /** No AI: a fixed rule does the steps (`less-ai.ts`). */
  rule?: boolean;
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
  /** The same with the step of each check. Two steps can have the same words. */
  brokenIn?: { nodeId: string; says: string }[];
  /** Steps that took their answer of then, and steps that were asked anew. */
  stored: string[];
  asked: string[];
  /**
   * Steps whose answer was tested against the checks of the person. One that
   * n8n gave, for example, only goes on.
   */
  checked?: string[];
  costUsd: number;
  unknownCosts: number;
  durationMs: number;
  work?: Work;
  judged?: Judged;
  /** Each step beside what n8n did, for an example that comes from there. */
  n8n?: Beside;
}

/** What a test may do beside taking the answers of then. */
export interface Allowed {
  /** Ask the AI anew where the question is another one now. */
  ask: boolean;
  /** Read pages, files and apps anew where the step is another one now. */
  read: boolean;
  /** The steps that the person saw when they said yes, by the id of the example.
   * One that comes up only later can give the texts to somebody else, so it
   * needs a yes of its own. A new test without this is about every step. */
  steps?: Record<string, string[]>;
  /** The AIs with the settings that the person saw (`aiMarks`), by the id of the
   * AI. One that is set to another model or service gives the texts to somebody
   * else. Those that are not named here count as they are when the yes comes in. */
  ais?: Record<string, string>;
}

export const mayDo = (
  allowed: Allowed,
  kind: 'ask' | 'read',
  exampleId: string,
  nodeId: string,
): boolean => allowed[kind] && (allowed.steps?.[exampleId] ?? []).includes(nodeId);

export interface Trial {
  id: string;
  workflowId: string;
  workflow: Workflow;
  before?: Workflow;
  allowed: Allowed;
  contender?: Contender;
  state: 'running' | 'done' | 'stopped';
  /** How often the person let it go on. */
  round?: number;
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
  zone?: number;
  language?: string;
  fromRun?: string;
  /** The example came in a file, so only the answers of the file count. */
  portable?: boolean;
}

/** The day that an example takes for today, in its own time zone. */
export function exampleDay({ at, zone }: Pick<TrialRun, 'at' | 'zone'>): string {
  const time = new Date(at);
  const minutes = zone ?? -time.getTimezoneOffset();
  return new Date(time.getTime() + minutes * 60_000).toISOString().slice(0, 10);
}

export const MAX_EXAMPLES = 100;
export const MAX_CASES = 50;
const MAX_NAME = 200;

/** The words of a step that was left out, for what the person can allow. */
export const ASK_AGAIN = 'The AI is asked something else now.';
export const AI_CHANGED =
  'The settings of its AI changed after your yes, so the AI was not asked.';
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
    // The same words, and it goes somewhere else.
    else if (old.to !== undefined && fresh.to !== undefined && old.to !== fresh.to)
      found.push({
        part: 'action',
        name: old.what,
        then: old.to === '' ? old.what : old.to,
        now: fresh.to === '' ? fresh.what : fresh.to,
      });
    const texts = textChanges('action', fresh.what, old.text, fresh.text);
    // Two steps with the same entries can store something else.
    const { stored: before } = old;
    const { stored: after } = fresh;
    if (texts.length === 0 && before !== undefined && after !== undefined)
      if (before !== after)
        found.push({ part: 'action', name: fresh.what, then: before, now: after });
    found.push(...texts);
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

/** The cases that were right before the change and are not any more. One from
 * n8n has steps that no test can try, so there a new difference counts. */
export const madeWorse = (trial: Trial): TrialCase[] =>
  trial.cases.filter(
    (one) =>
      (one.was === 'same' || (one.n8n !== undefined && one.was === 'untested')) &&
      (one.verdict === 'different' || one.verdict === 'broken'),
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

/** Whether a yes can be about a step: an AI is asked, and what a step has from
 * outside is read (`Allowed::is_for`). */
export function isFor(
  { ask, read }: Pick<Allowed, 'ask' | 'read'>,
  { type, config }: WorkflowNode,
): boolean {
  if (type === 'agent') return ask;
  if (type === 'data') return read && factCheckOf(config.data) !== undefined;
  const own = ['start', 'end', 'approval', 'condition', 'message', 'wait', 'workflow'];
  return read && !own.includes(type);
}

/** The steps that a yes is about, by the id of the example (`open_steps`). */
export function openSteps(
  trial: Trial,
  allowed: Pick<Allowed, 'ask' | 'read'>,
): Record<string, string[]> {
  const meant = (id: string): boolean => {
    const node = trial.workflow.nodes.find((one) => one.id === id);
    return node !== undefined && isFor(allowed, node);
  };
  return Object.fromEntries(
    trial.cases
      .map((one): [string, string[]] => [
        one.exampleId,
        [...new Set((one.now?.untested ?? []).map(({ nodeId }) => nodeId).filter(meant))],
      ])
      .filter(([, ids]) => ids.length > 0),
  );
}

/** Whether an AI has other settings than the window showed for the last yes. */
export const askedAnother = (trial: Trial): boolean =>
  trial.cases.some((one) =>
    (one.now?.untested ?? []).some(({ why }) => why === AI_CHANGED),
  );

/** What the person could allow, so that nothing stays untested. */
export function stillOpen(trial: Trial): { ask: number; read: number } {
  const count = (...why: string[]): number =>
    trial.cases.filter((one) =>
      (one.now?.untested ?? []).some((step) => why.includes(step.why)),
    ).length;
  return { ask: count(ASK_AGAIN, AI_CHANGED), read: count(READ_AGAIN) };
}
