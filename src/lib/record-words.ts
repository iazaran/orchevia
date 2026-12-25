/** What a person reads about the entries of a table that wait. */

import { shown } from './language';
import { OUTCOME_NAMES } from './record-presets';
import type { RecordDo, RecordEntry, RecordState } from './record-review';
import type { RecordCounts, RecordOutcome } from './records';
import { resultMetadata } from './run-controls';
import type { StoredNodeResult } from './workflow';

/** The groups of the page, the quick ones first. */
export const OUTCOME_ORDER: readonly RecordOutcome[] = [
  'ready',
  'revised',
  'unusual',
  'incomplete',
  'unclear',
  'duplicate',
];

export const OUTCOME_HELP: Record<RecordOutcome, string> = {
  ready: 'These are complete, and the table does not have them yet.',
  revised: 'The table has these records with other values. Choose which one is right.',
  unusual: 'A value is outside of the limits that you set. Add them if they are right.',
  incomplete: 'Fill in what is missing, or leave them out.',
  unclear:
    'A value can mean more than one thing, or nobody can read it. Correct it, or leave the entry out.',
  duplicate: 'These say the same as a row of the table or as another entry.',
};

export const STATE_NAMES: Record<RecordState, string> = {
  waiting: 'Waits',
  added: 'Added',
  same: 'It was there already',
  replaced: 'Replaced the old row',
  kept: 'The old row stays',
  skipped: 'Left out',
};

/** What a press does, on the button itself. */
export function doWords(act: RecordDo, outcome: RecordOutcome): string {
  switch (act) {
    case 'add':
      return 'Add this row';
    case 'replace':
      return 'Replace the old row';
    case 'keep':
      return outcome === 'duplicate' ? 'Leave it out' : 'Keep the old row';
    case 'skip':
      return 'Leave it out';
    case 'save':
      return 'Save the correction';
    case 'reopen':
      return 'Look at it again';
  }
}

/** What happened, for the line that a screen reader says. */
export function doneWords(act: RecordDo, title: string, table: string): string {
  switch (act) {
    case 'add':
      return `“${title}” was added to “${table}”.`;
    case 'replace':
      return `The row of “${title}” in “${table}” was replaced.`;
    case 'keep':
    case 'skip':
      return `“${title}” was left out. “${table}” stays as it is.`;
    case 'save':
      return `The correction of “${title}” was saved. It still waits.`;
    case 'reopen':
      return `“${title}” waits again.`;
  }
}

export const waitingWords = (count: number): string =>
  count === 1 ? '1 entry needs a look' : `${String(count)} entries need a look`;

export const tableWords = (rows: number): string =>
  rows === 1 ? 'The table has 1 row now.' : `The table has ${String(rows)} rows now.`;

export const addAllWords = (count: number, table: string): string =>
  count === 1
    ? `Add 1 new row to “${table}”`
    : `Add ${String(count)} new rows to “${table}”`;

export const effectWords = (
  title: string,
  before: RecordOutcome,
  after: RecordOutcome,
): string =>
  `“${title}” changes from “${shown(OUTCOME_NAMES[before].label)}” to “${shown(OUTCOME_NAMES[after].label)}”.`;

/** What the source says about where the entry comes from. */
export const sourceOf = (entry: RecordEntry): string =>
  entry.values
    .filter(({ type, text }) => type === 'source' && text.trim() !== '')
    .map(({ text }) => text.trim())
    .join(', ');

/** What a step did with its records (`recordsKept`). */
export function recordsKept(
  row: StoredNodeResult,
): (RecordCounts & { summary: string; place: string }) | null {
  const about = resultMetadata(row).recordsKept;
  if (typeof about !== 'object' || about === null) return null;
  const kept = about as Partial<Record<string, unknown>>;
  const number = (name: string): number =>
    typeof kept[name] === 'number' ? kept[name] : 0;
  return {
    added: number('added'),
    alreadyThere: number('alreadyThere'),
    toReview: number('toReview'),
    decidedBefore: number('decidedBefore'),
    summary: typeof kept.summary === 'string' ? kept.summary : '',
    place: typeof kept.place === 'string' ? kept.place : '',
  };
}
