/** What the "What if" window says. Whole sentences, so that they can be
 * translated. */
import { countRange, shareRange, timeRange, usdRange } from './roughly';
import type { Change } from './what-if-change';
import type { NoteKind, Shift, Side, StepView, Waiting, What, WhatIf } from './what-if';
import { stepLabel } from './run-report';
import type { Workflow } from './workflow';

/** What the person can type about a step of this kind. */
export function canType(
  step: Pick<StepView, 'kind' | 'asked' | 'items' | 'missing'>,
): What[] {
  switch (step.kind) {
    case 'start':
    case 'end':
    case 'wait':
      return [];
    case 'approval':
      return ['wait'];
    case 'condition':
      return ['yes'];
    case 'workflow':
      return step.items !== undefined || step.missing?.includes('items') === true
        ? ['items']
        : [];
    case 'agent':
      return ['took', 'cost', 'fails', ...(step.asked ? (['wait'] as const) : [])];
    default:
      return ['took', 'fails'];
  }
}

export const WHAT_LABELS: Record<What, string> = {
  took: 'How long its work takes',
  wait: 'How long it waits for a person',
  fails: 'How often it fails',
  yes: 'How often the answer is yes',
  cost: 'What the AI costs each time',
  items: 'How many items the list has',
};

/** A sentence about something that nobody knows yet. */
export function missingText(what: What, label: string): string {
  switch (what) {
    case 'took':
      return `How long “${label}” takes. It counts as no time.`;
    case 'wait':
      return `How long “${label}” waits for a person. It counts as no time.`;
    case 'yes':
      return `How often “${label}” says yes. Everything from never to always is tried.`;
    case 'cost':
      return `What some answers of the AI at “${label}” cost.`;
    case 'items':
      return `How many items “${label}” goes through. It counts as one.`;
    case 'fails':
      return `How often “${label}” fails.`;
  }
}

/** What the person typed, as text. */
export function assumedText(what: What, ends: { low: number; high: number }): string {
  switch (what) {
    case 'took':
    case 'wait':
      return timeRange(ends);
    case 'fails':
    case 'yes':
      return shareRange(ends);
    case 'cost':
      return usdRange(ends);
    case 'items':
      return countRange(ends);
  }
}

export function changeText(
  change: Change,
  workflow: Workflow,
  ai: (id: string) => string,
): string {
  const name = (id: string): string =>
    stepLabel(id, workflow.nodes.find((node) => node.id === id)?.label);
  switch (change.kind) {
    case 'volume':
      return `${countRange(change.perWeek)} pieces of work come in each week.`;
    case 'ai':
      return `“${name(change.stepId)}” works with “${ai(change.profileId)}”.`;
    case 'noAi':
      return `“${name(change.stepId)}” works with a fixed rule, without an AI.`;
    case 'addApproval':
      return change.waitMs === undefined
        ? `A person approves before “${name(change.before)}”.`
        : `A person approves before “${name(change.before)}”, and that takes ${timeRange(change.waitMs)}.`;
    case 'removeApproval':
      return `“${name(change.stepId)}” is left out.`;
    case 'answer':
      return change.stepId === undefined
        ? `People answer everything in ${timeRange(change.waitMs)}.`
        : `People answer “${name(change.stepId)}” in ${timeRange(change.waitMs)}.`;
    case 'retries':
      return change.maxAttempts === 1
        ? `“${name(change.stepId)}” is not tried again.`
        : `“${name(change.stepId)}” is tried up to ${String(change.maxAttempts)} times.`;
    case 'atOnce':
      return `“${name(change.first)}” and “${name(change.second)}” work at the same time.`;
  }
}

/** Where most of the waiting is, when waiting is most of the time. */
export function longestWait(side: Side): Waiting | null {
  const { typicalMs, waitMs, workMs, waiting } = side;
  const [first] = waiting;
  if (!typicalMs || !waitMs || !workMs || !first || first.ms.mid <= 0) return null;
  return waitMs.mid > workMs.mid ? first : null;
}

const longestText = ({ kind, label }: Waiting): string => {
  switch (kind) {
    case 'start':
      return 'Most of that time it waits for its turn, because one run goes on at a time.';
    case 'approval':
      return `Most of that time it waits for a person at “${label}”.`;
    case 'answer':
      return `Most of that time it waits for an answer to a question of the AI at “${label}”.`;
    case 'limit':
      return 'Most of that time it stands at a usage limit.';
  }
};

/** The one sentence that the window begins with. */
export function headline({ view, before, after, difference }: WhatIf): string {
  const was = before.typicalMs;
  if (after === undefined || difference?.typicalMs === undefined) {
    if (was === undefined)
      return `Nobody knows yet how long “${view.name}” takes. Run it a few times, or type what you think.`;
    const longest = longestWait(before);
    const time = `One piece of work usually takes ${timeRange(was)} from start to end.`;
    return longest === null ? time : `${time} ${longestText(longest)}`;
  }
  if (after.grows === 'yes' && before.grows !== 'yes')
    return 'With this change more work comes in than can be done, so it piles up.';
  if (before.grows === 'yes' && after.grows === 'no')
    return 'With this change the work no longer piles up.';
  const { verdict } = difference.typicalMs;
  const by = timeRange(apart(difference.typicalMs));
  switch (verdict) {
    case 'less':
      return `With this change a piece of work is usually done ${by} sooner.`;
    case 'more':
      return `With this change a piece of work usually takes ${by} longer.`;
    case 'same':
      return 'This change makes no real difference to how long a piece of work takes.';
    case 'unclear':
      return 'With what is known today, nobody can say whether a piece of work is done sooner or later.';
  }
}

/** How far apart both sides are, whichever way it goes. */
function apart({ low, high, verdict }: Shift): { low: number; high: number } {
  return verdict === 'less' ? { low: -high, high: -low } : { low, high };
}

type Format = (ends: { low: number; high: number }) => string;

/** What changed in one row. `isLeast`: a part of one side is not known. */
export function shiftText(shift: Shift, format: Format, isLeast = false): string {
  const amount = format(apart(shift));
  switch (shift.verdict) {
    case 'less':
      return isLeast ? `Less by at least ${amount}` : `Less by ${amount}`;
    case 'more':
      return isLeast ? `More by at least ${amount}` : `More by ${amount}`;
    case 'same':
      return 'No real difference';
    case 'unclear':
      return 'Can go either way';
  }
}

/** One place where work waits. */
export function waitingText({ kind, label, ms, pieces }: Waiting): string {
  const time = timeRange(ms);
  const stand =
    pieces === undefined || pieces.high < 0.05
      ? ''
      : ` Waiting here at any moment: ${countRange(pieces)}.`;
  switch (kind) {
    case 'start':
      return `Before it begins, a piece of work waits ${time} for its turn.${stand}`;
    case 'approval':
      return `At “${label}” a piece of work waits ${time} for a person.${stand}`;
    case 'answer':
      return `At “${label}” the AI asks something, and a piece of work waits ${time} for the answer.${stand}`;
    case 'limit':
      return `At a usage limit of “${label}” a piece of work stands ${time}.${stand}`;
  }
}

export function noteText(kind: NoteKind, label: string): string {
  switch (kind) {
    case 'againUnknown':
      return `“${label}” was never tried again after a failure, so nobody knows whether that helps. The numbers go from “never” to “as often as the first time”.`;
    case 'answersUnknown':
      return `Whether the answers of the other AI at “${label}” are as good is not part of this. Compare them on your examples before you decide.`;
    case 'ruleUnknown':
      return `Whether a fixed rule can do “${label}” is not part of this. Look at that first.`;
    case 'approvalUnknown':
      return `How often a person would say no before “${label}” is not part of this. Nobody knows it yet.`;
    case 'nobodyLooks':
      return `“${label}” would send or change something outside, and nobody looks at it before.`;
    case 'sameFiles':
      return `“${label}” must not need a file that the other step makes. Orchevia only sees whether it reads its result.`;
    case 'changed':
      return `“${label}” has other settings than in the runs so far. The numbers are from before.`;
  }
}

export { countRange, shareRange, timeRange, usdRange };
