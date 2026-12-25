/**
 * What the work on this computer brought. Mirrors `crates/core/src/benefit.rs`;
 * both sides read the cases in `src/test/benefit.json`.
 */

export const WORK_VALUE_SETTING = 'work.value';
export const MAX_WORK_VALUE_BYTES = 400;

/** What the person typed about the value of work. */
export interface WorkValue {
  /** What an hour of work costs, in `currency`. */
  hourly?: number;
  currency?: string;
  /** What one US dollar costs in `currency`. AI programs report dollars. */
  perUsd?: number;
  /** Minutes for one look: to approve, to answer, to correct or to decide. */
  lookMinutes?: number;
}

const KEYS = new Set(['hourly', 'currency', 'perUsd', 'lookMinutes']);

const between = (value: unknown, least: number, most: number): boolean =>
  value === undefined || (typeof value === 'number' && value >= least && value <= most);

/** An empty text means that nothing was typed. Throws what to correct. */
export function parseWorkValue(text: string): WorkValue {
  if (text.trim() === '') return {};
  const refused = 'This is not what Orchevia knows about the value of work.';
  let read: unknown;
  try {
    read = JSON.parse(text);
  } catch {
    throw new Error(refused);
  }
  if (typeof read !== 'object' || read === null || Array.isArray(read))
    throw new Error(refused);
  // Rust reads a missing number and an empty one the same way.
  const value = Object.fromEntries(
    Object.entries(read).filter(([, one]) => one !== null),
  ) as Record<string, unknown>;
  const { hourly, currency = '', perUsd, lookMinutes } = value;
  if (
    Object.keys(value).some((key) => !KEYS.has(key)) ||
    typeof currency !== 'string' ||
    [hourly, perUsd, lookMinutes].some(
      (one) => one !== undefined && typeof one !== 'number',
    )
  )
    throw new Error(refused);
  if (!between(hourly, 0.01, 100_000))
    throw new Error('Enter what an hour costs, from 0.01 to 100000.');
  const none = currency === '' && hourly === undefined && perUsd === undefined;
  if (!none && !/^[A-Z]{3}$/.test(currency))
    throw new Error('Enter a currency with three letters, such as EUR.');
  if (!between(perUsd, 0.000_001, 1_000_000))
    throw new Error('Enter what one US dollar costs in your currency.');
  if (!between(lookMinutes, 0, 480))
    throw new Error('Enter the minutes for one look, from 0 to 480.');
  return {
    ...(typeof hourly === 'number' && { hourly }),
    ...(currency !== '' && { currency }),
    ...(typeof perUsd === 'number' && { perUsd }),
    ...(typeof lookMinutes === 'number' && { lookMinutes }),
  };
}

export interface BenefitRequest {
  from: string;
  /** Not included. */
  to: string;
  /** Empty: every workflow. */
  workflowIds: string[];
}

/** `nothing`: there was nothing new. `declined`: a person said no to it. */
export type Ended = 'finished' | 'nothing' | 'declined' | 'failed' | 'stopped' | 'open';

/** A run with those that its steps started and those that went on with it. */
export interface Piece {
  runId: string;
  earlier?: string[];
  workflowId: string;
  startedAt: string;
  finishedAt?: string;
  ended: Ended;
  costUsd: number;
  unknownCosts: number;
  onPlan: number;
  duplicates: number;
  facts: number;
  letThrough: number;
  repaired: number;
  rejected: number;
  reworded: number;
  corrections: number;
  looks: number;
}

/** The options are estimates of the person; the others are counted. */
export interface Sums {
  finished: number;
  nothing: number;
  declined: number;
  failed: number;
  stopped: number;
  open: number;
  costUsd: number;
  unknownCosts: number;
  onPlan: number;
  duplicates: number;
  facts: number;
  letThrough: number;
  repaired: number;
  rejected: number;
  reworded: number;
  corrections: number;
  corrected: number;
  looks: number;
  estimated: number;
  byHandMinutes?: number;
  lookMinutes?: number;
  savedMinutes?: number;
  worth?: number;
  cost?: number;
}

/** Whether the same work was done again on day 8 to 14 after the first result.
 * `corrected`: yes, but a person had to change each result. */
export type SecondWeek = 'used' | 'corrected' | 'unused' | 'early';

/** How a workflow began in the period. */
export interface Beginning {
  /** Pieces of work until the first one that was finished, with that one. */
  tries: number;
  /** When the first finished one began. Missing: none was finished yet. */
  first?: string;
  secondWeek?: SecondWeek;
}

export interface OfWorkflow {
  workflowId: string;
  workflow: string;
  byHand?: number;
  sums: Sums;
  /** Counted from all of its work, also from what the list leaves out. Missing:
   * it only looked, or its first piece still runs. */
  beginning?: Beginning;
}

export interface Benefit {
  from: string;
  to: string;
  value: WorkValue;
  all: Sums;
  workflows: OfWorkflow[];
  /** Newest first. */
  pieces: Piece[];
  /** Older ones that count above and are not in the list. */
  leftOut: number;
}

export const wasCorrected = (piece: Piece): boolean =>
  piece.corrections + piece.reworded + piece.rejected > 0;

export function sumPieces(
  pieces: readonly Piece[],
  byHand: Readonly<Record<string, number>>,
  value: WorkValue,
): Sums {
  const sums: Sums = {
    finished: 0,
    nothing: 0,
    declined: 0,
    failed: 0,
    stopped: 0,
    open: 0,
    costUsd: 0,
    unknownCosts: 0,
    onPlan: 0,
    duplicates: 0,
    facts: 0,
    letThrough: 0,
    repaired: 0,
    rejected: 0,
    reworded: 0,
    corrections: 0,
    corrected: 0,
    looks: 0,
    estimated: 0,
  };
  let minutes = 0;
  let looks = 0;
  let known = false;
  for (const piece of pieces) {
    sums[piece.ended] += 1;
    sums.costUsd += piece.costUsd;
    sums.unknownCosts += piece.unknownCosts;
    sums.onPlan += piece.onPlan;
    sums.duplicates += piece.duplicates;
    sums.facts += piece.facts;
    sums.letThrough += piece.letThrough;
    sums.repaired += piece.repaired;
    sums.rejected += piece.rejected;
    sums.reworded += piece.reworded;
    sums.corrections += piece.corrections;
    sums.corrected += wasCorrected(piece) ? 1 : 0;
    sums.looks += piece.looks;
    const each = Object.hasOwn(byHand, piece.workflowId)
      ? byHand[piece.workflowId]
      : undefined;
    if (each === undefined) continue;
    known = true;
    if (piece.ended === 'finished') {
      sums.estimated += 1;
      minutes += each;
    }
    // Also for work that failed: the person looked at it all the same.
    looks += piece.looks;
  }
  if (known) {
    sums.byHandMinutes = minutes;
    if (value.lookMinutes !== undefined) sums.lookMinutes = looks * value.lookMinutes;
    sums.savedMinutes = minutes - (sums.lookMinutes ?? 0);
    if (value.hourly !== undefined) sums.worth = (sums.savedMinutes / 60) * value.hourly;
  }
  if (value.currency === 'USD') sums.cost = sums.costUsd;
  else if (value.perUsd !== undefined) sums.cost = sums.costUsd * value.perUsd;
  return sums;
}

/** The runs given out with the numbers. The numbers count all of them. */
export const MOST_PIECES = 1_000;

/** `pieces` are all of one workflow, newest first. */
function beginningOf(pieces: readonly Piece[], now: number): Beginning | undefined {
  // A look that found nothing new and work that still runs were no tries.
  const tried = pieces
    .filter(({ ended }) => ended !== 'nothing' && ended !== 'open')
    .map((piece) => ({ ...piece, at: Date.parse(piece.startedAt) }))
    .reverse()
    .sort((a, b) => a.at - b.at);
  const index = tried.findIndex(({ ended }) => ended === 'finished');
  const first = tried[index];
  if (first === undefined)
    return tried.length === 0 ? undefined : { tries: tried.length };
  const day = (number: number): number => first.at + number * 86_400_000;
  const later = tried.filter(
    ({ ended, at }) => ended === 'finished' && at >= day(7) && at < day(14),
  );
  const secondWeek: SecondWeek = later.some((piece) => !wasCorrected(piece))
    ? 'used'
    : now < day(14)
      ? 'early'
      : later.length > 0
        ? 'corrected'
        : 'unused';
  return { tries: index + 1, first: first.startedAt, secondWeek };
}

/** Put a report together from pieces of work, newest first. */
export function benefitOf(
  { from, to }: BenefitRequest,
  pieces: readonly Piece[],
  names: (workflowId: string) => string,
  byHand: Readonly<Record<string, number>>,
  value: WorkValue,
): Benefit {
  const ids = [...new Set(pieces.map((piece) => piece.workflowId))];
  const workflows = ids
    .map((workflowId): OfWorkflow => {
      const own = pieces.filter((piece) => piece.workflowId === workflowId);
      const each = Object.hasOwn(byHand, workflowId) ? byHand[workflowId] : undefined;
      const beginning = beginningOf(own, Date.parse(to));
      return {
        workflowId,
        workflow: names(workflowId),
        ...(each !== undefined && { byHand: each }),
        sums: sumPieces(own, byHand, value),
        ...(beginning && { beginning }),
      };
    })
    .sort(
      (a, b) =>
        b.sums.finished - a.sums.finished ||
        (a.workflow < b.workflow ? -1 : a.workflow > b.workflow ? 1 : 0),
    );
  return {
    from,
    to,
    value,
    all: sumPieces(pieces, byHand, value),
    workflows,
    pieces: pieces.slice(0, MOST_PIECES),
    leftOut: Math.max(0, pieces.length - MOST_PIECES),
  };
}
