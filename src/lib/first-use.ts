/**
 * Does a workflow last? After how many tries it gave a first result, whether
 * the same work was done with it again in its second week, and whether the
 * person wants it for the next one. Counted on this computer from the runs that
 * are kept here. Nothing is sent. The answer is a setting (Rust `by_hand.rs`).
 */
import { wasCorrected, type Benefit } from './benefit';

/** Workflow id to yes or no: would you take it for the next real one? */
export const AGAIN_SETTING = 'work.again';
export const MAX_AGAIN_BYTES = 64_000;
const DAY = 86_400_000;

/** Throws what the setting may not hold. */
export function readAgain(value: string): Record<string, boolean> {
  const refused = 'Say yes or no for each workflow.';
  let read: unknown;
  try {
    read = JSON.parse(value);
  } catch {
    throw new Error(refused);
  }
  if (typeof read !== 'object' || read === null || Array.isArray(read))
    throw new Error(refused);
  const all = Object.entries(read);
  const fine = all.every(
    (entry): entry is [string, boolean] =>
      entry[0] !== '' && typeof entry[1] === 'boolean',
  );
  if (!fine) throw new Error(refused);
  return Object.fromEntries(all);
}

/** `corrected`: used again, but a person had to change each result. */
export type SecondWeek = 'used' | 'corrected' | 'unused' | 'early';

export interface Beginning {
  workflowId: string;
  workflow: string;
  /** Pieces of work until the first one that was finished, with that one. */
  tries: number;
  /** When the first finished one began. Missing: none was finished yet. */
  first?: string;
  secondWeek?: SecondWeek;
}

/**
 * `found` has to reach back to the beginning. A workflow whose oldest work is
 * not in the list any more is left out, because its first day is not known.
 */
export function beginnings(found: Benefit, now: number): Beginning[] {
  return found.workflows.flatMap(({ workflowId, workflow, sums }): Beginning[] => {
    const own = found.pieces
      .filter((piece) => piece.workflowId === workflowId)
      .sort((a, b) => Date.parse(a.startedAt) - Date.parse(b.startedAt));
    const all =
      sums.finished +
      sums.nothing +
      sums.declined +
      sums.failed +
      sums.stopped +
      sums.open;
    if (own.length < all) return [];
    // A look that found nothing new and work that still runs were no tries.
    const tried = own.filter(({ ended }) => ended !== 'nothing' && ended !== 'open');
    if (tried.length === 0) return [];
    const at = tried.findIndex(({ ended }) => ended === 'finished');
    const first = tried[at];
    if (first === undefined) return [{ workflowId, workflow, tries: tried.length }];
    const start = Date.parse(first.startedAt);
    const later = tried.filter(({ ended, startedAt }) => {
      const days = (Date.parse(startedAt) - start) / DAY;
      return ended === 'finished' && days >= 7 && days < 14;
    });
    const secondWeek: SecondWeek = later.some((piece) => !wasCorrected(piece))
      ? 'used'
      : now < start + 14 * DAY
        ? 'early'
        : later.length > 0
          ? 'corrected'
          : 'unused';
    return [{ workflowId, workflow, tries: at + 1, first: first.startedAt, secondWeek }];
  });
}

export interface Lasting {
  workflows: number;
  /** Those with a result, and those with a result at the first try. */
  worked: number;
  atOnce: number;
  /** Those whose second week is over or that were used in it already. */
  known: number;
  used: number;
  answered: number;
  again: number;
}

export function lasting(
  all: readonly Beginning[],
  again: Readonly<Record<string, boolean>>,
): Lasting {
  const known = all.filter(
    ({ secondWeek }) => secondWeek !== undefined && secondWeek !== 'early',
  );
  const answers = all.flatMap(({ workflowId }) =>
    Object.hasOwn(again, workflowId) ? [again[workflowId]] : [],
  );
  return {
    workflows: all.length,
    worked: all.filter(({ first }) => first !== undefined).length,
    atOnce: all.filter(({ first, tries }) => first !== undefined && tries === 1).length,
    known: known.length,
    used: known.filter(({ secondWeek }) => secondWeek === 'used').length,
    answered: answers.length,
    again: answers.filter((yes) => yes === true).length,
  };
}

/** Only numbers: no name of a workflow, no day and nothing about a computer. */
export function feedbackText(sums: Lasting, { all }: Benefit, version: string): string {
  const of = (count: number, whole: number): string =>
    whole === 0 ? 'not known yet' : `${String(count)} of ${String(whole)}`;
  return [
    `Orchevia ${version}, counted on one computer`,
    `Workflows used for real work: ${String(sums.workflows)}`,
    `A result at the first try: ${of(sums.atOnce, sums.workflows)}`,
    `Used again in the second week, without a correction: ${of(sums.used, sums.known)}`,
    `Would be used for the next one: ${of(sums.again, sums.answered)}`,
    `Pieces of work: ${String(all.finished)} finished, ${String(all.failed)} failed, ${String(all.declined)} turned down`,
    `Corrected by a person: ${String(all.corrected)}`,
    `Looks, answers and decisions of a person: ${String(all.looks)}`,
    `Costs of AI: USD ${all.costUsd.toFixed(2)}`,
    ...(all.unknownCosts > 0
      ? [`AI steps that did not say their cost: ${String(all.unknownCosts)}`]
      : []),
  ].join('\n');
}
