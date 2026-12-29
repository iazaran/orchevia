/**
 * The time that workflows gave back: what the person would need for a run by
 * hand, times the runs that worked. The minutes are a setting of this computer
 * (Rust `by_hand.rs`), not a part of the workflow.
 */
import { locale } from './language';
import { localDayStart, type RunStamp } from './dashboard';

export const BY_HAND_SETTING = 'time.byHand';
export const MAX_BY_HAND_BYTES = 64_000;
/** The window of the figure on Home, today included. */
export const TIME_BACK_DAYS = 30;

/** What the form offers, in minutes. */
export const BY_HAND_CHOICES = [
  2, 5, 10, 15, 20, 30, 45, 60, 90, 120, 180, 240, 480,
] as const;

const REFUSED = 'Say how long each workflow takes by hand in whole minutes, up to a day.';

/** Minutes by workflow id. Throws what the setting may not hold. */
export function readByHand(value: string): Record<string, number> {
  let read: unknown;
  try {
    read = JSON.parse(value);
  } catch {
    throw new Error(REFUSED);
  }
  if (typeof read !== 'object' || read === null || Array.isArray(read))
    throw new Error(REFUSED);
  const all = Object.entries(read);
  const fine = all.every(
    (entry): entry is [string, number] =>
      entry[0] !== '' &&
      typeof entry[1] === 'number' &&
      Number.isInteger(entry[1]) &&
      entry[1] >= 1 &&
      entry[1] <= 1440,
  );
  if (!fine) throw new Error(REFUSED);
  return Object.fromEntries(all);
}

export interface TimeBack {
  minutes: number;
  /** Runs that count: they worked, and the person said how long it takes. */
  runs: number;
  /** Runs that worked, by workflow, also of those without an answer. */
  worked: Map<string, number>;
}

/** Runs that only showed what they would do gave no time back. */
export function timeBack(
  stamps: readonly RunStamp[],
  byHand: Record<string, number>,
  now: number,
): TimeBack {
  const since = localDayStart(now, TIME_BACK_DAYS - 1);
  const worked = new Map<string, number>();
  for (const { status, startedAt, workflowId, practice, unreadable } of stamps) {
    const started = Date.parse(startedAt);
    if (
      status === 'succeeded' &&
      !practice &&
      !unreadable &&
      started >= since &&
      started <= now
    )
      worked.set(workflowId, (worked.get(workflowId) ?? 0) + 1);
  }
  let minutes = 0;
  let runs = 0;
  for (const [id, count] of worked) {
    const each = byHand[id];
    if (each === undefined) continue;
    minutes += each * count;
    runs += count;
  }
  return { minutes, runs, worked };
}

/** "45 min", "2 h", "3 h 20 min". */
export function minutesText(minutes: number): string {
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  if (hours === 0) return `${String(rest)} min`;
  return rest === 0
    ? `${hours.toLocaleString(locale())} h`
    : `${hours.toLocaleString(locale())} h ${String(rest)} min`;
}
