/**
 * What somebody types at a run and did not send yet: answers, a decision,
 * feedback, their own words for a step. Runs shows another run, or another page
 * opens, and the form is gone; its text is not, while the window stays open.
 */
import { useCallback, useSyncExternalStore } from 'react';

/** The most forms whose texts are kept, oldest first out. */
const KEPT = 50;
const drafts = new Map<string, unknown>();
const listeners = new Set<() => void>();

const subscribe = (listener: () => void): (() => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

function keep(key: string, value: unknown): void {
  drafts.delete(key);
  if (value !== undefined) drafts.set(key, value);
  const [oldest] = drafts.keys();
  if (drafts.size > KEPT && oldest !== undefined) drafts.delete(oldest);
  listeners.forEach((listener) => listener());
}

/**
 * The text kept under this key, and how to change it. `undefined`: nothing was
 * typed, or it was sent. The key names the form, the run and the step.
 */
export function useTypedDraft<T>(
  key: string,
): [
  T | undefined,
  (next: T | undefined | ((before: T | undefined) => T | undefined)) => void,
] {
  const draft = useSyncExternalStore(subscribe, () => drafts.get(key) as T | undefined);
  const change = useCallback(
    (next: T | undefined | ((before: T | undefined) => T | undefined)): void =>
      keep(
        key,
        typeof next === 'function'
          ? (next as (before: T | undefined) => T | undefined)(
              drafts.get(key) as T | undefined,
            )
          : next,
      ),
    [key],
  );
  return [draft, change];
}

export function __forgetTypedForTests(): void {
  drafts.clear();
}
