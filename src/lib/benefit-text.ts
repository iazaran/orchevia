/** What "What it brought" says, on the page and in a report. */
import { wasCorrected, type Benefit, type Ended, type Piece, type Sums } from './benefit';
import { decimals, plainNumber } from './language';
import { roughNumber } from './roughly';

/** One counted number, and what each piece of work adds to it. */
export interface Counted {
  key: string;
  label: string;
  /** The column of the table in the saved files, and how to add it up. */
  check: string;
  of: (piece: Piece) => number;
}

const ended =
  (how: Ended) =>
  (piece: Piece): number =>
    piece.ended === how ? 1 : 0;

export const COUNTED: Record<'work' | 'caught' | 'people', Counted[]> = {
  work: [
    {
      key: 'finished',
      label: 'Finished pieces of work',
      check: 'Count the lines where “ended” is “finished”.',
      of: ended('finished'),
    },
    {
      key: 'failed',
      label: 'Failed',
      check: 'Count the lines where “ended” is “failed”.',
      of: ended('failed'),
    },
    {
      key: 'declined',
      label: 'Finished, but a person said no to the result',
      check: 'Count the lines where “ended” is “declined”.',
      of: ended('declined'),
    },
    {
      key: 'stopped',
      label: 'Stopped by a person',
      check: 'Count the lines where “ended” is “stopped”.',
      of: ended('stopped'),
    },
    {
      key: 'nothing',
      label: 'Looked, and found nothing new to do',
      check: 'Count the lines where “ended” is “nothing”.',
      of: ended('nothing'),
    },
    {
      key: 'open',
      label: 'Not over yet',
      check: 'Count the lines where “ended” is “open”.',
      of: ended('open'),
    },
  ],
  caught: [
    {
      key: 'duplicates',
      label: 'Entries that a table had already, so they were not written twice',
      check: 'Add up “duplicates”.',
      of: (piece) => piece.duplicates,
    },
    {
      key: 'facts',
      label: 'Facts and promises without a source that were held up',
      check: 'Add up “facts_held_up”.',
      of: (piece) => piece.facts,
    },
    {
      key: 'repaired',
      label: 'Checks that failed first and passed later',
      check: 'Add up “checks_repaired”.',
      of: (piece) => piece.repaired,
    },
    {
      key: 'rejected',
      label: 'Approvals where a person said no',
      check: 'Add up “rejected”.',
      of: (piece) => piece.rejected,
    },
    {
      key: 'reworded',
      label: 'Texts that a person changed before they went out',
      check: 'Add up “texts_changed”.',
      of: (piece) => piece.reworded,
    },
  ],
  people: [
    {
      key: 'corrected',
      label: 'Pieces of work that a person had to correct',
      check:
        'Count the lines where “corrections”, “rejected” or “texts_changed” is more than 0.',
      of: (piece) => (wasCorrected(piece) ? 1 : 0),
    },
    {
      key: 'looks',
      label: 'Times that a person had to look, answer or decide',
      check: 'Add up “looks”.',
      of: (piece) => piece.looks,
    },
    {
      key: 'letThrough',
      label: 'Facts without a source that a person let through',
      check: 'Add up “let_through”.',
      of: (piece) => piece.letThrough,
    },
  ],
};

/** The number of a line in the sums. */
export const countedIn = (sums: Sums, key: string): number =>
  (sums as unknown as Record<string, number>)[key] ?? 0;

/** Two of them always stand there, also when they are 0. */
const ALWAYS = new Set(['finished', 'failed']);
export const shownIn = (sums: Sums, lines: readonly Counted[]): Counted[] =>
  lines.filter(({ key }) => ALWAYS.has(key) || countedIn(sums, key) > 0);

export const piecesText = (count: number): string =>
  count === 1 ? '1 piece of work' : `${plainNumber(count)} pieces of work`;

/** “45 minutes”, “12 hours”. Two digits: it rests on an estimate. */
export function roughMinutes(minutes: number): string {
  const size = Math.abs(minutes);
  if (size < 1) return 'less than a minute';
  if (size < 90) {
    const count = roughNumber(size);
    return count === '1' ? '1 minute' : `${count} minutes`;
  }
  return `${roughNumber(size / 60)} hours`;
}

const withSign = (value: number, currency: string, text: string): string =>
  `${value < 0 ? '−' : ''}${currency} ${text}`;

/** What was paid: “EUR 2.28”. */
export const money = (value: number, currency: string): string =>
  withSign(value, currency, decimals(Math.abs(value), 2));

/** What rests on an estimate: “EUR 1,300”. */
export function roughMoney(value: number, currency: string): string {
  const size = Math.abs(value);
  return withSign(value, currency, size >= 10 ? roughNumber(size) : decimals(size, 2));
}

/** The one sentence on top. */
export function headline({ all }: Pick<Benefit, 'all'>): string {
  const { finished, savedMinutes: saved, estimated } = all;
  if (finished === 0)
    return all.failed + all.declined + all.stopped + all.open + all.nothing === 0
      ? 'No real work ran on these days.'
      : 'No piece of work was finished on these days.';
  const were = finished === 1 ? 'was' : 'were';
  const done = `${piecesText(finished)} ${were} finished.`;
  if (saved === undefined || estimated === 0)
    return `${done} How much time that saved is not known, because nobody typed how long it takes by hand.`;
  if (Math.abs(saved) < 1) return `${done} By your estimates that saved no time.`;
  return saved < 0
    ? `${done} By your estimates that took ${roughMinutes(saved)} more than by hand.`
    : `${done} By your estimates that saved about ${roughMinutes(saved)}.`;
}

/** What the numbers of a period do not say. */
export function limitsOf({ all, value }: Pick<Benefit, 'all' | 'value'>): string[] {
  const said: string[] = [];
  const without = all.finished - all.estimated;
  if (all.savedMinutes !== undefined && without > 0)
    said.push(
      without === 1
        ? 'Nobody typed how long 1 of the finished pieces of work takes by hand. It saved no time here.'
        : `Nobody typed how long ${String(without)} of the finished pieces of work take by hand. They saved no time here.`,
    );
  if (all.savedMinutes !== undefined && all.lookMinutes === undefined && all.looks > 0)
    said.push(
      'The time that people spent on looking, answering and correcting is not known, so it is not taken off. The saved time is too high by that much.',
    );
  if (all.lookMinutes !== undefined)
    said.push(
      'Starting work and reading results takes people time too. Orchevia does not measure it.',
    );
  if (all.unknownCosts > 0)
    said.push(
      all.unknownCosts === 1
        ? '1 AI step did not say what it cost, so the costs are higher.'
        : `${String(all.unknownCosts)} AI steps did not say what they cost, so the costs are higher.`,
    );
  if (all.onPlan > 0)
    said.push(
      all.onPlan === 1
        ? '1 AI step ran on a monthly plan or for free. The fee of the plan is not in the costs.'
        : `${String(all.onPlan)} AI steps ran on a monthly plan or for free. The fee of the plan is not in the costs.`,
    );
  if (all.costUsd > 0 && all.worth !== undefined && all.cost === undefined)
    said.push(
      `AI programs tell their costs in US dollars. Nobody typed what a dollar costs in ${value.currency ?? 'your currency'}, so the costs are not taken off.`,
    );
  if (countedIn(all, 'duplicates') + all.facts + all.repaired > 0)
    said.push(
      'Something that was held up is not always a mistake, and a mistake that nobody noticed is not here.',
    );
  return said;
}
