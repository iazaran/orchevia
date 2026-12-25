/**
 * What n8n did with the same values, beside what Orchevia does. Mirrors
 * `crates/core/src/from_n8n.rs`; `src/test/from-n8n.json` pins both. All of it
 * is text from outside: it is compared and shown, never followed.
 */
import { textChanges } from './text-changes';
import type { Change, Outcome, Untested, Verdict } from './examples';

/** One step of n8n, and the step here that stands for it. */
export interface Gave {
  nodeId: string;
  /** Its name in n8n. */
  name: string;
  /** Whether n8n got to it. */
  ran: boolean;
  /** What came out, written as the step here would write it. */
  gave?: string;
  /** Why nobody can say what came out, in words. */
  why?: string;
}

export interface FromN8n {
  /** In the order of the workflow. */
  steps: Gave[];
  /** What the run of n8n ended with, when its file says it. */
  end?: string;
}

/** What a step did in the test. */
export type Did =
  'gone' | 'nothing' | 'stopped' | { gave: string } | { untested: string };

export type Compared = 'same' | 'different' | 'untested';

export interface ComparedLine {
  nodeId: string;
  /** Its name in n8n. */
  name: string;
  result: Compared;
  then?: string;
  now?: string;
  why?: string;
}

export interface Beside {
  steps: ComparedLine[];
  /** What the run ended with. */
  end: ComparedLine;
}

const MAX_SHOWN = 20_000;
export const ANSWER_USED =
  'The answer of n8n was used. Nobody asked the service or the AI.';
export const UNFINISHED_USED =
  'This step is not finished. The answer of n8n was used, so that the rest could be tested.';
export const NO_ANSWER = 'The file of n8n does not say what came out of this step.';
export const ONLY_SHOWN =
  'It sends or changes something. The test only looked at what it would do.';

const BEYOND = 'The run of n8n has nothing to compare this step with.';

/** Whether two results are the same to a person. */
export const sameResult = (then: string, now: string): boolean =>
  textChanges('result', '', then, now).length === 0;

const shorten = (text: string): string => {
  const letters = Array.from(text);
  return letters.length <= MAX_SHOWN
    ? text
    : `${letters.slice(0, MAX_SHOWN - 1).join('')}…`;
};

/** One step of both. */
export function comparedLine(step: Gave, did: Did): ComparedLine {
  const made = (
    result: Compared,
    then: string | undefined,
    now: string | undefined,
    why = '',
  ): ComparedLine => ({
    nodeId: step.nodeId,
    name: step.name,
    result,
    ...(then !== undefined && { then: shorten(then) }),
    ...(now !== undefined && { now: shorten(now) }),
    ...(why !== '' && { why }),
  });
  const untested = (why: string): ComparedLine =>
    made('untested', step.gave, undefined, why);
  if (did === 'gone') return untested('This step is not in the workflow any more.');
  if (did === 'stopped') return untested('The test stopped before this step.');
  if (typeof did === 'object' && 'untested' in did) return untested(did.untested);
  const unknown = step.why ?? '';
  // Nobody knows whether n8n got to it.
  if (!step.ran && unknown !== '') return untested(unknown);
  if (did === 'nothing')
    return step.ran
      ? made('different', 'n8n did this step.', 'Orchevia did not do this step.')
      : made('same', undefined, undefined, 'Neither of them did this step.');
  if (!step.ran) return made('different', 'n8n did not do this step.', did.gave);
  if (step.gave === undefined) return untested(unknown === '' ? NO_ANSWER : unknown);
  return made(
    sameResult(step.gave, did.gave) ? 'same' : 'different',
    step.gave,
    did.gave,
  );
}

/** Both beside each other. `last` is the step whose result the run ended with. */
export function beside(
  from: FromN8n,
  did: (nodeId: string) => Did,
  last: string | undefined,
): Beside {
  const steps = from.steps.map((step) => comparedLine(step, did(step.nodeId)));
  const own = steps.find((line) => line.nodeId === last);
  const nobodyKnows = (why: string): ComparedLine => ({
    nodeId: last ?? '',
    name: '',
    result: 'untested',
    why,
  });
  if (last === undefined)
    return { steps, end: nobodyKnows('The test did not come to a result.') };
  // Both can end with another step, so the results count.
  const end =
    from.end === undefined
      ? (own ?? nobodyKnows('The step at the end is not one of n8n.'))
      : comparedLine(
          { nodeId: last, name: own?.name ?? '', ran: true, gave: from.end },
          did(last),
        );
  return { steps, end };
}

/** What the whole comparison says. One difference counts more than a part that
 * nobody could test, and only a test of everything is the same. */
export function besideVerdict(seen: Beside, outcome: Outcome): Verdict {
  const any = (result: Compared): boolean =>
    [...seen.steps, seen.end].some((line) => line.result === result);
  if ((outcome.problem ?? '') !== '') return 'broken';
  if (any('different')) return 'different';
  return any('untested') || seen.steps.length === 0 || (outcome.untested ?? []).length > 0
    ? 'untested'
    : 'same';
}

/** The differences, step by step, and the one of the end when no step has it. */
export function besideChanges({ steps, end }: Beside): Change[] {
  const lines = steps.filter((line) => line.result === 'different');
  if (end.result === 'different' && !lines.some((line) => line.nodeId === end.nodeId))
    lines.push({ ...end, name: '' });
  return lines.flatMap((line) =>
    textChanges('result', line.name, line.then ?? '', line.now ?? ''),
  );
}

/** What nobody could test and the outcome of the run does not say yet: steps of
 * n8n, and what the workflow does outside beyond them. */
export function besideUntested({ steps }: Beside, outcome: Outcome): Untested[] {
  const found: Untested[] = [];
  const add = (one: Untested): void => {
    const known = [...(outcome.untested ?? []), ...found];
    if (!known.some(({ nodeId }) => nodeId === one.nodeId)) found.push(one);
  };
  for (const { nodeId, name, result, why = '' } of steps)
    if (result === 'untested') add({ nodeId, step: name, why });
  for (const { nodeId, step } of outcome.actions)
    if (!steps.some((line) => line.nodeId === nodeId)) add({ nodeId, step, why: BEYOND });
  return found;
}
