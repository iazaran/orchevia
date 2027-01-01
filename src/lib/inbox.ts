import { waitingChats, type Chat } from './chats';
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

/** A conversation has a place of its own in the Inbox, so its line is not
 * counted and shown beside it. */
export const isAboutChat = ({ kind }: Notification): boolean => kind === 'chat';

/** The number beside the Inbox: what is new, every run and every conversation
 * that waits, each once. */
export function inboxCount(
  notifications: readonly Notification[],
  runs: readonly StoredRun[],
  chats: readonly Chat[] = [],
): number {
  const waiting = new Set(runsWaiting(runs).map((run) => run.id));
  return (
    waiting.size +
    waitingChats(chats) +
    notifications.filter(
      (entry) => !entry.read && !isAboutChat(entry) && !saysItWaits(entry, waiting),
    ).length
  );
}
