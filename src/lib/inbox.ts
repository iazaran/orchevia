import { heldBy } from './nested';
import type { Notification } from './scheduler';
import type { StoredRun } from './workflow';

/** The runs that wait for this person. One that only waits for a run it started
 * has nothing to decide. */
export const runsWaiting = (runs: readonly StoredRun[]): StoredRun[] =>
  runs.filter((run) => run.status === 'paused' && heldBy(run) === null);

/** Whether an entry of the Inbox only says that one of these runs waits. */
export const saysItWaits = (
  { kind, runId }: Notification,
  waiting: ReadonlySet<string>,
): boolean => (kind === 'approval' || kind === 'feedback') && waiting.has(runId ?? '');

/** What customers write is on the page Conversations. The Inbox is for what
 * Orchevia itself has to say. */
export const isAboutChat = ({ kind }: Notification): boolean => kind === 'chat';

/** The number beside the Inbox: what is new and every run that waits, each once. */
export function inboxCount(
  notifications: readonly Notification[],
  runs: readonly StoredRun[],
): number {
  const waiting = new Set(runsWaiting(runs).map((run) => run.id));
  return (
    waiting.size +
    notifications.filter(
      (entry) => !entry.read && !isAboutChat(entry) && !saysItWaits(entry, waiting),
    ).length
  );
}
