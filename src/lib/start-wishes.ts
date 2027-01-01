import type { BuildStart } from './build-start';
import { WEEKDAYS } from './schedule-times';
import { readLocal, writeLocal } from './storage';

/**
 * The start that a person wanted for a workflow that an AI built, by the id of
 * the workflow, until it is set up or the person says no. It is only a
 * reminder on this screen: nothing starts because of it.
 */
export type StartWishes = Readonly<Record<string, BuildStart>>;
const STORAGE_KEY = 'orchevia.startWishes.v1';
const MOST = 20;

const upTo = (value: unknown, most: number): value is number =>
  Number.isInteger(value) && Number(value) >= 0 && Number(value) <= most;

function parsed(value: unknown): BuildStart | null {
  if (typeof value !== 'object' || value === null) return null;
  const { kind, rhythm } = value as { kind?: unknown; rhythm?: unknown };
  if (kind === 'mail' || kind === 'message' || kind === 'files') return { kind };
  if (kind !== 'times' || typeof rhythm !== 'object' || rhythm === null) return null;
  const { days, hour, minute } = rhythm as Record<string, unknown>;
  const known = Array.isArray(days) ? WEEKDAYS.filter((day) => days.includes(day)) : [];
  return known.length > 0 && upTo(hour, 23) && upTo(minute, 59)
    ? { kind: 'times', rhythm: { days: known, hour, minute } }
    : null;
}

export function readStartWishes(): StartWishes {
  try {
    const saved: unknown = JSON.parse(readLocal(STORAGE_KEY) ?? '{}');
    if (typeof saved !== 'object' || saved === null) return {};
    return Object.fromEntries(
      Object.entries(saved).flatMap(([id, value]) => {
        const start = parsed(value);
        return start === null ? [] : [[id, start]];
      }),
    );
  } catch {
    return {};
  }
}

/** The wishes with this one, or without it. The oldest ones go first. */
export function withStartWish(
  wishes: StartWishes,
  workflowId: string,
  start: BuildStart | null,
): StartWishes {
  const others = Object.entries(wishes).filter(([id]) => id !== workflowId);
  const next = Object.fromEntries(
    start === null || start.kind === 'hand'
      ? others
      : [...others, [workflowId, start] as const].slice(-MOST),
  );
  writeLocal(STORAGE_KEY, JSON.stringify(next));
  return next;
}
