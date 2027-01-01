/**
 * What works differently for people who already use Orchevia. The bar at the top of
 * the app and of the online workspace shows the newest one until somebody closes it.
 * This is the only list: the website takes over this file with a script, so it
 * imports nothing. `docs/development.md` says when a change needs an entry. New
 * features do not belong here, they stand in `whats-new.ts`.
 */
export interface ImportantChange {
  /** Small words with dashes, at most 30 signs. People close a change by its id, so
   * no later change has the same one. */
  id: string;
  /** The version that it comes with. */
  version: string;
  /** What is different now, in one short sentence or two. */
  text: string;
  /** The address of a guide that says more. */
  link?: string;
}

/** The newest one comes first. */
export const IMPORTANT_CHANGES: readonly ImportantChange[] = [
  {
    id: 'runs-answer-and-checks',
    version: '1.5.0',
    text: 'Runs now shows the whole answer to a task. “What is certain” is now “Checks in this run”. “Draft a workflow” and “Generate” are now one button: “Build with AI”.',
    link: 'https://github.com/iazaran/orchevia/blob/main/docs/execution.md#what-is-certain-v120',
  },
  {
    id: 'new-places-and-names',
    version: '1.5.0',
    text: 'Some things have a new place or name. “Sent and changed” is now in Runs. Watchers are now called automations, in one list with your schedules. “AI agents” in Settings is now “Your AIs”.',
  },
];

/** What a computer or a browser remembers about them. */
export interface SeenChanges {
  /** The version that somebody started with, or nothing for who came before it was
   * written down. What changed until then is not new for them. */
  since: string;
  /** The ids of the closed ones. */
  closed: readonly string[];
}

/** Starts with `ui.`, so a paired browser can save it without a line in Activity. */
export const IMPORTANT_CHANGES_SETTING = 'ui.importantChanges';
/** The same in a browser that cannot save it on the computer. */
export const IMPORTANT_CHANGES_LOCAL = 'orchevia.importantChanges';
/** Room for more changes than anybody closes (`set_setting_for_db` in Rust). */
export const MAX_IMPORTANT_CHANGES_BYTES = 4_000;
const MOST_CLOSED = 100;

const numbers = (version: string): number[] =>
  version.split('.').map((part) => Number.parseInt(part, 10) || 0);
function isNewer(version: string, than: string): boolean {
  const [a, b] = [numbers(version), numbers(than)];
  for (let at = 0; at < 3; at++) {
    const difference = (a[at] ?? 0) - (b[at] ?? 0);
    if (difference !== 0) return difference > 0;
  }
  return false;
}

/** The newest change that is new for this person and that nobody closed. */
export const changeToShow = (
  { since, closed }: SeenChanges,
  changes: readonly ImportantChange[] = IMPORTANT_CHANGES,
): ImportantChange | undefined =>
  changes.find(({ id, version }) => isNewer(version, since) && !closed.includes(id));

/** What was saved, or null when nothing was or when nobody can read it. */
export function readSeenChanges(saved: string | null): SeenChanges | null {
  if (saved === null) return null;
  try {
    const found = JSON.parse(saved) as { since?: unknown; closed?: unknown } | null;
    if (typeof found?.since !== 'string' || !Array.isArray(found.closed)) return null;
    const closed = found.closed.filter((id): id is string => typeof id === 'string');
    return { since: found.since, closed };
  } catch {
    return null;
  }
}

/** Both together: closed in one place is closed. */
export function bothSeen(
  one: SeenChanges | null,
  other: SeenChanges | null,
): SeenChanges | null {
  if (one === null || other === null) return one ?? other;
  return { since: one.since, closed: [...new Set([...other.closed, ...one.closed])] };
}

export const writeSeenChanges = ({ since, closed }: SeenChanges): string =>
  JSON.stringify({ since, closed: closed.slice(-MOST_CLOSED) });
