/**
 * A pilot: find out for one workflow whether it really saves time. Mirrors
 * `crates/core/src/pilot.rs` and `pilot/judge.rs`; both sides read the cases in
 * `src/test/pilot.json`.
 */
import {
  sumPieces,
  wasCorrected,
  type Piece,
  type Sums,
  type WorkValue,
} from './benefit';
import type { Range } from './what-if';

export const LEAST_BY_HAND = 3;
export const MOST_BY_HAND = 10;
export const MOST_WITH = 30;
const MOST_CHANGES = 50;
const MOST_TEXT = 2_000;
const MOST_MINUTES = 24 * 60;
const DAY = 86_400_000;

export interface PilotPlan {
  /** How the work was done before, in the words of the person. */
  howBefore: string;
  days: number;
  leastPieces: number;
  /** In percent. */
  lessTime: number;
  mostFailed?: number;
  mostCorrected?: number;
}

export type Way = 'byHand' | 'with';

export interface Timed {
  way: Way;
  minutes: number;
  /** The person typed it, and the stopwatch did not measure it. */
  typed?: boolean;
  at: string;
}

export interface Pilot {
  id: string;
  workflowId: string;
  workflow: string;
  plan: PilotPlan;
  createdAt: string;
  beganAt?: string;
  endedAt?: string;
  times: Timed[];
  /** Times that the person took out again. They stay visible. */
  takenOut?: Timed[];
  /** The plans before a change during the pilot. */
  changes?: { at: string; before: PilotPlan; why: string }[];
  /** The stopwatch, while it runs. */
  clock?: { way: Way; since: string };
}

export type PilotChange =
  | { kind: 'create'; workflowId: string; plan: PilotPlan }
  | { kind: 'plan'; id: string; plan: PilotPlan; why?: string }
  | { kind: 'begin'; id: string }
  | { kind: 'start'; id: string; way: Way }
  | { kind: 'stop'; id: string; keep: boolean }
  | { kind: 'add'; id: string; way: Way; minutes: number }
  | { kind: 'takeOut'; id: string; at: string }
  | { kind: 'end'; id: string }
  | { kind: 'delete'; id: string };

export interface Measured extends Range {
  count: number;
  typed: number;
}

/** From 0 to 1. */
export interface Share extends Range {
  count: number;
  of: number;
}

export type GoalKind = 'pieces' | 'lessTime' | 'failed' | 'corrected';
export type Met = 'yes' | 'no' | 'unclear' | 'unknown';
export interface Goal {
  kind: GoalKind;
  wanted: number;
  met: Met;
}

export type Conclusion = 'helped' | 'didNotHelp' | 'missed' | 'unclear' | 'notEnough';

export type GapKind =
  | 'errorsByHand'
  | 'chosen'
  | 'ownPart'
  | 'typed'
  | 'takenOut'
  | 'failedWork'
  | 'stopped'
  | 'open'
  | 'unknownCosts'
  | 'onPlan'
  | 'planChanged'
  | 'workflowChanged';
export interface Gap {
  kind: GapKind;
  count: number;
}

export interface Judged {
  sums: Sums;
  byHand?: Measured;
  with?: Measured;
  savedEach?: Range;
  savedAll?: Range;
  lessTime?: Range;
  failed?: Share;
  corrected?: Share;
  worth?: Range;
  goals: Goal[];
  conclusion: Conclusion;
  gaps: Gap[];
}

export interface PilotResult {
  pilot: Pilot;
  pieces: Piece[];
  value: WorkValue;
  versions: number;
  judged: Judged;
}

// -- What a person can do with it ------------------------------------------------

const whole = (value: number, least: number, most: number): boolean =>
  Number.isInteger(value) && value >= least && value <= most;

/** Throws what the person should correct. */
export function checkPlan(plan: PilotPlan): void {
  const length = Array.from(plan.howBefore).length;
  if (plan.howBefore.trim() === '')
    throw new Error('Write down how the work was done before.');
  if (length > MOST_TEXT) throw new Error(`Use at most ${String(MOST_TEXT)} characters.`);
  if (!whole(plan.days, 1, 365)) throw new Error('A pilot takes 1 to 365 days.');
  if (!whole(plan.leastPieces, 3, 10_000))
    throw new Error('Plan at least 3 finished pieces of work.');
  if (!whole(plan.lessTime, 1, 99))
    throw new Error('Enter from 1 to 99 percent less time.');
  for (const share of [plan.mostFailed, plan.mostCorrected])
    if (share !== undefined && !whole(share, 0, 100))
      throw new Error('Enter a share from 0 to 100 percent.');
}

const samePlan = (a: PilotPlan, b: PilotPlan): boolean =>
  a.howBefore === b.howBefore &&
  a.days === b.days &&
  a.leastPieces === b.leastPieces &&
  a.lessTime === b.lessTime &&
  a.mostFailed === b.mostFailed &&
  a.mostCorrected === b.mostCorrected;

export const timesOf = (pilot: Pilot, way: Way): Timed[] =>
  pilot.times.filter((timed) => timed.way === way);

/** Work that begins from here on does not count any more. In milliseconds. */
export function pilotUntil(pilot: Pilot): number | undefined {
  if (pilot.beganAt === undefined) return undefined;
  const planned = Date.parse(pilot.beganAt) + pilot.plan.days * DAY;
  return pilot.endedAt === undefined
    ? planned
    : Math.min(planned, Date.parse(pilot.endedAt));
}

function note(pilot: Pilot, way: Way, minutes: number, typed: boolean, now: Date): Pilot {
  const most = way === 'byHand' ? MOST_BY_HAND : MOST_WITH;
  if (way === 'byHand' && pilot.beganAt !== undefined)
    throw new Error('The pilot has begun, so the times by hand stay as they are.');
  if (way === 'with' && pilot.beganAt === undefined)
    throw new Error('Begin the pilot first.');
  if (timesOf(pilot, way).length >= most)
    throw new Error(`${String(most)} times are enough.`);
  const least = way === 'byHand' ? SHORTEST : 0;
  if (!Number.isFinite(minutes) || minutes < least || minutes > MOST_MINUTES)
    throw new Error('Enter the minutes for one piece of work, up to a day.');
  // The moment names it, so no two are the same.
  const last = Math.max(
    0,
    ...[...pilot.times, ...(pilot.takenOut ?? [])].map((one) => Date.parse(one.at) + 1),
  );
  const at = new Date(Math.max(now.getTime(), last)).toISOString();
  const rounded = Math.round(minutes * 10) / 10;
  return {
    ...pilot,
    times: [...pilot.times, { way, minutes: rounded, ...(typed && { typed }), at }],
  };
}

function changePlan(pilot: Pilot, plan: PilotPlan, reason: string, now: Date): Pilot {
  checkPlan(plan);
  if (samePlan(plan, pilot.plan)) return pilot;
  if (pilot.beganAt === undefined) return { ...pilot, plan };
  const why = reason.trim();
  if (why === '')
    throw new Error(
      'The pilot has begun. Say why you change the plan. The report shows it.',
    );
  if (Array.from(why).length > MOST_TEXT)
    throw new Error(`Use at most ${String(MOST_TEXT)} characters.`);
  const changes = pilot.changes ?? [];
  if (changes.length >= MOST_CHANGES)
    throw new Error(
      'The plan was changed too often. End this pilot and set up another one.',
    );
  return {
    ...pilot,
    plan,
    changes: [...changes, { at: now.toISOString(), before: pilot.plan, why }],
  };
}

/** What becomes of a pilot. Throws why it does not work. */
export function changedPilot(pilot: Pilot, change: PilotChange, now: Date): Pilot {
  if (pilot.endedAt !== undefined)
    throw new Error('This pilot is over, so it stays as it is.');
  switch (change.kind) {
    case 'create':
    case 'delete':
      return pilot;
    case 'plan':
      return changePlan(pilot, change.plan, change.why ?? '', now);
    case 'begin':
      if (pilot.beganAt !== undefined) throw new Error('This pilot has begun already.');
      if (timesOf(pilot, 'byHand').length < LEAST_BY_HAND)
        throw new Error(
          `Time at least ${String(LEAST_BY_HAND)} pieces of work by hand first.`,
        );
      if (pilot.clock !== undefined) throw new Error('Stop the stopwatch first.');
      return { ...pilot, beganAt: now.toISOString() };
    case 'start':
      if (pilot.clock !== undefined) throw new Error('The stopwatch runs already.');
      // The same rules as for the time that will come out of it.
      note(pilot, change.way, 1, false, now);
      return { ...pilot, clock: { way: change.way, since: now.toISOString() } };
    case 'stop': {
      const { clock, ...rest } = pilot;
      if (clock === undefined) throw new Error('The stopwatch does not run.');
      if (!change.keep) return rest;
      const minutes = Math.max(0, now.getTime() - Date.parse(clock.since)) / 60_000;
      if (minutes > MOST_MINUTES)
        throw new Error(
          'The stopwatch ran for more than a day. Stop it without keeping the time, and type the minutes.',
        );
      return note(rest, clock.way, Math.max(0.1, minutes), false, now);
    }
    case 'add':
      return note(pilot, change.way, change.minutes, true, now);
    case 'takeOut': {
      const at = Date.parse(change.at);
      const gone = pilot.times.find((timed) => Date.parse(timed.at) === at);
      if (gone === undefined) throw new Error('This time is not there any more.');
      if (gone.way === 'byHand' && pilot.beganAt !== undefined)
        throw new Error('The pilot has begun, so the times by hand stay as they are.');
      return {
        ...pilot,
        times: pilot.times.filter((timed) => timed !== gone),
        takenOut: [...(pilot.takenOut ?? []), gone],
      };
    }
    case 'end': {
      if (pilot.beganAt === undefined) throw new Error('This pilot has not begun.');
      const { clock: _clock, ...rest } = pilot;
      return { ...rest, endedAt: now.toISOString() };
    }
  }
}

// -- What it shows ---------------------------------------------------------------

/** Student's t for 5 percent on each side, from 2 times on. */
export const DOUBT = [
  6.314, 2.92, 2.353, 2.132, 2.015, 1.943, 1.895, 1.86, 1.833, 1.812, 1.796, 1.782, 1.771,
  1.761, 1.753, 1.746, 1.74, 1.734, 1.729, 1.725, 1.721, 1.717, 1.714, 1.711, 1.708,
  1.706, 1.703, 1.701, 1.699,
];
const SHARE_DOUBT = 1.645;
const LEAST_DOUBT = 0.1;
const LEAST_MINUTES = 0.5;
/** Nobody works by hand in no time. The shortest time that can be noted down. */
const SHORTEST = 0.1;

function measured(times: readonly Timed[]): Measured | undefined {
  const count = times.length;
  if (count < LEAST_BY_HAND) return undefined;
  const mean = times.reduce((all, timed) => all + timed.minutes, 0) / count;
  const squares = times.reduce(
    (all, timed) => all + (timed.minutes - mean) * (timed.minutes - mean),
    0,
  );
  const spread = Math.sqrt(squares / (count - 1));
  const doubt = DOUBT[count - 2] ?? SHARE_DOUBT;
  const off = Math.max(
    (doubt * spread) / Math.sqrt(count),
    mean * LEAST_DOUBT,
    LEAST_MINUTES,
  );
  return {
    count,
    typed: times.filter((timed) => timed.typed === true).length,
    low: Math.max(0, mean - off),
    mid: mean,
    high: mean + off,
  };
}

const clamp = (value: number, least: number, most: number): number =>
  Math.min(most, Math.max(least, value));

/** A share with the range of Wilson, which also works for 0 of 10. */
export function shareOf(count: number, of: number): Share | undefined {
  if (of === 0) return undefined;
  const part = count / of;
  const square = SHARE_DOUBT * SHARE_DOUBT;
  const middle = part + square / (2 * of);
  const off = SHARE_DOUBT * Math.sqrt((part * (1 - part)) / of + square / (4 * of * of));
  const whole = 1 + square / of;
  return {
    count,
    of,
    low: clamp((middle - off) / whole, 0, part),
    mid: part,
    high: clamp((middle + off) / whole, part, 1),
  };
}

function atMost(share: Share | undefined, percent: number): Met {
  const wanted = percent / 100;
  if (share === undefined) return 'unknown';
  if (share.high <= wanted) return 'yes';
  return share.low > wanted ? 'no' : 'unclear';
}

function conclude(goals: readonly Goal[], saved: Range | undefined): Conclusion {
  const any = (met: Met): boolean => goals.some((goal) => goal.met === met);
  if (saved !== undefined && saved.mid <= 0) return 'didNotHelp';
  if (goals.some((goal) => goal.kind !== 'pieces' && goal.met === 'no')) return 'missed';
  if (any('no') || any('unknown')) return 'notEnough';
  return any('unclear') ? 'unclear' : 'helped';
}

const times = (range: Range, by: number): Range => ({
  low: range.low * by,
  mid: range.mid * by,
  high: range.high * by,
});

export function judgePilot(
  pilot: Pilot,
  pieces: readonly Piece[],
  value: WorkValue,
  versions: number,
): Judged {
  const { plan } = pilot;
  const sums = sumPieces(pieces, {}, value);
  const byHand = measured(timesOf(pilot, 'byHand'));
  const own = timesOf(pilot, 'with');
  const part = measured(own);
  let savedEach: Range | undefined;
  let lessTime: Range | undefined;
  if (byHand !== undefined && part !== undefined) {
    // The two ranges against each other are wider than needed, on purpose.
    savedEach = {
      low: byHand.low - part.high,
      mid: byHand.mid - part.mid,
      high: byHand.high - part.low,
    };
    const less = (now: number, before: number): number =>
      // Only a low end that reaches zero is moved, never an average.
      1 - now / Math.max(before, SHORTEST);
    lessTime = {
      low: less(part.high, byHand.low),
      mid: less(part.mid, byHand.mid),
      high: less(part.low, byHand.high),
    };
  }
  const savedAll = savedEach && times(savedEach, sums.finished);
  const worth =
    savedAll && value.hourly !== undefined
      ? times(savedAll, value.hourly / 60)
      : undefined;

  const gone = sums.failed + sums.declined;
  const over = sums.finished + gone;
  const failed = shareOf(gone, over);
  const corrected = shareOf(
    pieces.filter(
      (piece) =>
        ['finished', 'failed', 'declined'].includes(piece.ended) && wasCorrected(piece),
    ).length,
    over,
  );

  const wanted = plan.lessTime / 100;
  const goals: Goal[] = [
    {
      kind: 'pieces',
      wanted: plan.leastPieces,
      met: sums.finished >= plan.leastPieces ? 'yes' : 'no',
    },
    {
      kind: 'lessTime',
      wanted: plan.lessTime,
      met:
        lessTime === undefined
          ? 'unknown'
          : lessTime.low >= wanted
            ? 'yes'
            : lessTime.high < wanted
              ? 'no'
              : 'unclear',
    },
  ];
  if (plan.mostFailed !== undefined)
    goals.push({
      kind: 'failed',
      wanted: plan.mostFailed,
      met: atMost(failed, plan.mostFailed),
    });
  if (plan.mostCorrected !== undefined)
    goals.push({
      kind: 'corrected',
      wanted: plan.mostCorrected,
      met: atMost(corrected, plan.mostCorrected),
    });

  const gaps: Gap[] = [
    { kind: 'ownPart', count: part === undefined ? own.length + 1 : 0 },
    { kind: 'failedWork', count: gone },
    { kind: 'stopped', count: sums.stopped },
    { kind: 'open', count: sums.open },
    { kind: 'unknownCosts', count: sums.unknownCosts },
    { kind: 'onPlan', count: sums.onPlan },
    { kind: 'workflowChanged', count: Math.max(0, versions - 1) },
    { kind: 'planChanged', count: pilot.changes?.length ?? 0 },
    { kind: 'takenOut', count: pilot.takenOut?.length ?? 0 },
    { kind: 'typed', count: pilot.times.filter((one) => one.typed === true).length },
    { kind: 'chosen', count: 1 },
    { kind: 'errorsByHand', count: 1 },
  ];
  return {
    sums,
    ...(byHand && { byHand }),
    ...(part && { with: part }),
    ...(savedEach && { savedEach }),
    ...(savedAll && { savedAll }),
    ...(lessTime && { lessTime }),
    ...(failed && { failed }),
    ...(corrected && { corrected }),
    ...(worth && { worth }),
    goals,
    conclusion: conclude(goals, savedEach),
    gaps: gaps.filter((gap) => gap.count > 0),
  };
}
