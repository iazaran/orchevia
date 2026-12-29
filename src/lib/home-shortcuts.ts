/**
 * The workflows that a person keeps at the top of Home: those that they chose,
 * and those that they often start by hand. What starts by itself needs no
 * shortcut, so it is only here when somebody chose it.
 */
import { locale } from './language';
import { localDayStart, type RunStamp } from './dashboard';
import type { StoredWorkflow } from './workflow';

/** The setting with the ids that the person chose (Rust `SHORTCUTS_SETTING`). */
export const SHORTCUTS_SETTING = 'home.shortcuts';
export const MOST_SHORTCUTS = 12;
export const MAX_SHORTCUTS_BYTES = 2000;

export interface Shortcut {
  workflow: StoredWorkflow;
  isChosen: boolean;
  /** Why it is here, for the person. */
  why: string;
}

/** Mirror of Rust `validate_shortcuts`. */
export function parseShortcuts(value: string): string[] {
  let found: unknown;
  try {
    found = JSON.parse(value);
  } catch {
    found = null;
  }
  if (
    !Array.isArray(found) ||
    found.length > MOST_SHORTCUTS ||
    !found.every((id): id is string => typeof id === 'string' && id.trim() !== '')
  )
    throw new Error(
      `Shortcuts must be a list of at most ${String(MOST_SHORTCUTS)} workflows.`,
    );
  return found;
}

/** What was saved, and nothing when it cannot be read. */
export function savedShortcuts(value: string | null): string[] {
  if (value === null) return [];
  try {
    return parseShortcuts(value);
  } catch {
    return [];
  }
}

const dayOf = (at: Date): string =>
  `${String(at.getFullYear())}-${String(at.getMonth())}-${String(at.getDate())}`;

/** What the words on Home call two weeks, with today. */
const RECENT_DAYS = 14;

/** `stamps` are the runs of the last weeks. Only those of two weeks count, but a
 * day that comes back needs a longer look. */
export function shortcutsOf({
  workflows,
  stamps,
  chosen,
  startsByItself,
  now,
  most,
}: {
  workflows: readonly StoredWorkflow[];
  stamps: readonly RunStamp[];
  chosen: readonly string[];
  startsByItself: ReadonlySet<string>;
  now: number;
  most: number;
}): Shortcut[] {
  const today = new Date(now);
  const recent = localDayStart(now, RECENT_DAYS - 1);
  const seen = new Map<string, { times: number; last: number; sameDays: Set<string> }>();
  for (const stamp of stamps) {
    const at = new Date(stamp.startedAt);
    if (
      stamp.practice ||
      stamp.unreadable ||
      Number.isNaN(at.getTime()) ||
      at.getTime() > now
    )
      continue;
    const one = seen.get(stamp.workflowId) ?? {
      times: 0,
      last: 0,
      sameDays: new Set<string>(),
    };
    if (at.getTime() >= recent) one.times += 1;
    one.last = Math.max(one.last, at.getTime());
    if (at.getDay() === today.getDay() && dayOf(at) !== dayOf(today))
      one.sameDays.add(dayOf(at));
    seen.set(stamp.workflowId, one);
  }
  const byId = new Map(workflows.map((one) => [one.id, one]));
  const kept = chosen
    .map((id) => byId.get(id))
    .filter((one): one is StoredWorkflow => one !== undefined);
  const often = workflows
    .filter(({ id }) => !chosen.includes(id) && !startsByItself.has(id))
    .map((workflow) => ({ workflow, use: seen.get(workflow.id) }))
    .flatMap(({ workflow, use }) =>
      use !== undefined && (use.times >= 2 || use.sameDays.size >= 2)
        ? [{ workflow, use }]
        : [],
    )
    .sort(
      (a, b) =>
        Number(b.use.sameDays.size >= 2) - Number(a.use.sameDays.size >= 2) ||
        b.use.times - a.use.times ||
        b.use.last - a.use.last,
    );
  const weekday = today.toLocaleDateString(locale(), { weekday: 'long' });
  return [
    ...kept.map((workflow) => ({ workflow, isChosen: true, why: 'You keep it here' })),
    ...often.map(({ workflow, use }) => ({
      workflow,
      isChosen: false,
      why:
        use.sameDays.size >= 2
          ? `You often run it on a ${weekday}`
          : `You ran it ${String(use.times)} times in two weeks`,
    })),
  ].slice(0, Math.max(most, kept.length));
}
