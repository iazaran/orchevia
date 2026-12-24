/** What a pilot says, on the page and in its report. */
import { roughMinutes } from './benefit-text';
import type { Gap, Goal, Judged, Pilot, PilotPlan } from './pilot';
import { shareRange, timeRange } from './roughly';

const MINUTE = 60_000;

/** “8 to 12 minutes”. Both ends are more than nothing. */
const minutes = ({ low, high }: { low: number; high: number }): string =>
  timeRange({ low: low * MINUTE, high: high * MINUTE });

/** Saved time can be less than nothing, and then it says so. */
export function savedText({ low, high }: { low: number; high: number }): string {
  if (low >= 0) return `${minutes({ low, high })} saved`;
  if (high <= 0) return `${minutes({ low: -high, high: -low })} more than by hand`;
  return `between ${roughMinutes(low)} more than by hand and ${roughMinutes(high)} saved`;
}

/** The plain answer. */
export function conclusionText({ conclusion, savedEach, goals }: Judged): string {
  switch (conclusion) {
    case 'helped':
      return 'It helped. Everything that was written down before the beginning was reached.';
    case 'didNotHelp':
      return 'It did not help. On average people needed no less time for a piece of work than before.';
    case 'missed':
      return savedEach !== undefined && savedEach.low > 0
        ? 'It did not succeed. It saved time, but less than planned or with too many problems.'
        : 'It did not succeed. A goal that was written down before the beginning was not reached.';
    case 'unclear':
      return savedEach !== undefined && savedEach.low > 0
        ? 'It saved time, but it is not clear whether every goal was reached. There were too few pieces of work for that, or they were too different.'
        : 'It is not clear whether it helped. The numbers go both ways, because there were too few of them or they were too different.';
    case 'notEnough':
      return goals.some((goal) => goal.kind === 'lessTime' && goal.met === 'unknown')
        ? 'This pilot does not say whether it helped, because the time that people still need was not measured.'
        : 'This pilot does not say whether it helped, because too little work was finished.';
  }
}

export function goalText({ kind, wanted }: Pick<Goal, 'kind' | 'wanted'>): string {
  switch (kind) {
    case 'pieces':
      return `At least ${String(wanted)} pieces of work are finished.`;
    case 'lessTime':
      return `People need at least ${String(wanted)} percent less time for one.`;
    case 'failed':
      return `At most ${String(wanted)} of 100 fail or are turned down.`;
    case 'corrected':
      return `At most ${String(wanted)} of 100 need a correction by a person.`;
  }
}

/** What counts as success, in the words of the plan. */
export function goalsOf(plan: PilotPlan): string[] {
  const { mostFailed, mostCorrected } = plan;
  return [
    goalText({ kind: 'pieces', wanted: plan.leastPieces }),
    goalText({ kind: 'lessTime', wanted: plan.lessTime }),
    ...(mostFailed === undefined
      ? []
      : [goalText({ kind: 'failed', wanted: mostFailed })]),
    ...(mostCorrected === undefined
      ? []
      : [goalText({ kind: 'corrected', wanted: mostCorrected })]),
  ];
}

/** What came out for a goal, in words. */
export function foundText(goal: Goal, judged: Judged): string {
  switch (goal.kind) {
    case 'pieces':
      return judged.sums.finished === 1
        ? '1 was finished.'
        : `${String(judged.sums.finished)} were finished.`;
    case 'lessTime': {
      const less = judged.lessTime;
      if (less === undefined)
        return 'Not measured. Time your own part of at least 3 pieces of work.';
      if (less.high <= 0) return 'People needed as much time as before, or more.';
      if (less.low < 0)
        return `Between more time than before and ${String(Math.round(less.high * 100))} percent less.`;
      const [from, to] = [Math.round(less.low * 100), Math.round(less.high * 100)];
      return from === to
        ? `${String(to)} percent less.`
        : `${String(from)} to ${String(to)} percent less.`;
    }
    case 'failed':
    case 'corrected': {
      const share = judged[goal.kind];
      if (share === undefined) return 'Nothing is over yet.';
      return `${String(share.count)} of ${String(share.of)}. For more work like this, that means ${shareRange(share)}.`;
    }
  }
}

export const MET_LABELS: Record<Goal['met'], string> = {
  yes: 'Reached',
  no: 'Not reached',
  unclear: 'Not clear',
  unknown: 'Not known',
};

/** What a result does not say. */
export function gapText({ kind, count }: Gap): string {
  const one = count === 1;
  switch (kind) {
    case 'errorsByHand':
      return 'How often work by hand went wrong was not measured. So nobody can say here whether there are fewer mistakes than before.';
    case 'chosen':
      return 'You chose which pieces of work you timed, and by hand they came first. Other pieces can take longer or shorter.';
    case 'ownPart':
      return 'The time that people still need for a piece of work was timed fewer than 3 times. Without it there is no comparison.';
    case 'typed':
      return one
        ? '1 time was typed. The stopwatch did not measure it.'
        : `${String(count)} times were typed. The stopwatch did not measure them.`;
    case 'takenOut':
      return one
        ? '1 time was taken out again. It is in the table.'
        : `${String(count)} times were taken out again. They are in the table.`;
    case 'failedWork':
      return one
        ? '1 piece of work failed or was turned down. The time that people lost with it is not taken off.'
        : `${String(count)} pieces of work failed or were turned down. The time that people lost with them is not taken off.`;
    case 'stopped':
      return one
        ? '1 piece of work was stopped by a person. It does not count as failed.'
        : `${String(count)} pieces of work were stopped by a person. They do not count as failed.`;
    case 'open':
      return one
        ? '1 piece of work was not over yet.'
        : `${String(count)} pieces of work were not over yet.`;
    case 'unknownCosts':
      return one
        ? '1 AI step did not say what it cost.'
        : `${String(count)} AI steps did not say what they cost.`;
    case 'onPlan':
      return one
        ? '1 AI step ran on a monthly plan or for free. The fee of the plan is not in the costs.'
        : `${String(count)} AI steps ran on a monthly plan or for free. The fee of the plan is not in the costs.`;
    case 'planChanged':
      return one
        ? 'The plan was changed once during the pilot. The change stands below.'
        : `The plan was changed ${String(count)} times during the pilot. The changes stand below.`;
    case 'workflowChanged':
      return one
        ? 'The workflow was changed during the pilot, so two versions did the work.'
        : `The workflow was changed during the pilot, so ${String(count + 1)} versions did the work.`;
  }
}

const DAY = 86_400_000;

/** “Day 4 of 30”. */
export function dayText(pilot: Pilot, now: number): string {
  const began = Date.parse(pilot.beganAt ?? '');
  const day = Math.max(0, Math.floor((now - began) / DAY)) + 1;
  return day > pilot.plan.days
    ? `The ${String(pilot.plan.days)} days are over. End the pilot to write down the result.`
    : `Day ${String(day)} of ${String(pilot.plan.days)}`;
}
