/** The state of a run or a step, in the words that every screen uses (v1.2.0). */
const WORDS: Record<string, string> = {
  pending: 'Not started',
  queued: 'Waits for its turn',
  running: 'Running',
  paused: 'Waiting',
  succeeded: 'Succeeded',
  failed: 'Failed',
  cancelled: 'Cancelled',
  approved: 'Approved',
  rejected: 'Rejected',
  skipped: 'Skipped',
  asking: 'Asks you',
  answered: 'Answered',
  guardContinued: 'Continued',
  guardPaused: 'Waiting',
};

export const statusWords = (status: string): string =>
  WORDS[status] ?? status.charAt(0).toUpperCase() + status.slice(1);

/** What a workflow does, without its start and its end. */
export function stepsText(nodes: { type: string }[]): string {
  const count = nodes.filter(({ type }) => type !== 'start' && type !== 'end').length;
  return `${String(count)} step${count === 1 ? '' : 's'}`;
}
