import { useCallback, useEffect, useRef, useState } from 'react';
import { getBackend, mayEdit } from './backend';
import { madeWorse, sameWork, type Trial } from './examples';
import type { StoredWorkflow, Workflow } from './workflow';

const LOOK_MS = 400;
/** The person is still typing before. */
const QUIET_MS = 2500;
/** A quiet test stays small, however many examples there are. */
export const QUIET_EXAMPLES = 10;

/** Follows a test until it is over. */
export function useTrial(): {
  trial: Trial | null;
  /** Show a test and follow it while it runs. */
  follow: (trial: Trial | null) => void;
} {
  const [trial, follow] = useState<Trial | null>(null);
  const id = trial?.state === 'running' ? trial.id : null;
  useEffect(() => {
    if (id === null) return;
    let alive = true;
    let timer = 0;
    const look = (): void => {
      void getBackend()
        .getTrial(id)
        // The next look may work again.
        .catch(() => undefined)
        .then((found) => {
          if (!alive) return;
          if (found === null) follow(null);
          else if (found !== undefined)
            follow((shown) => (shown?.id === id ? found : shown));
          if (found === undefined || found?.state === 'running')
            timer = window.setTimeout(look, LOOK_MS);
        });
    };
    timer = window.setTimeout(look, LOOK_MS);
    return () => {
      alive = false;
      window.clearTimeout(timer);
    };
  }, [id]);
  return { trial, follow };
}

/** Follows several tests that belong together until all are over. */
export function useTrials(): {
  trials: readonly Trial[];
  follow: (trials: readonly Trial[]) => void;
  /** One of them has a newer state. */
  change: (trial: Trial) => void;
} {
  const [trials, follow] = useState<readonly Trial[]>([]);
  const change = useCallback(
    (found: Trial) =>
      follow((shown) => shown.map((one) => (one.id === found.id ? found : one))),
    [],
  );
  const open = trials
    .filter((one) => one.state === 'running')
    .map(({ id }) => id)
    .join('\n');
  useEffect(() => {
    if (open === '') return;
    let alive = true;
    let timer = 0;
    const look = (): void => {
      void Promise.all(
        open.split('\n').map((id) =>
          getBackend()
            .getTrial(id)
            // The next look may work again.
            .catch(() => undefined)
            .then((found) => {
              if (!alive || found === undefined) return;
              if (found === null) follow((shown) => shown.filter((one) => one.id !== id));
              else change(found);
            }),
        ),
      ).then(() => {
        if (alive) timer = window.setTimeout(look, LOOK_MS);
      });
    };
    timer = window.setTimeout(look, LOOK_MS);
    return () => {
      alive = false;
      window.clearTimeout(timer);
    };
  }, [open, change]);
  return { trials, follow, change };
}

/**
 * After each saved change, the examples are tried with their answers of then.
 * That costs nothing, sends nothing and asks no AI. Gives the test when an
 * example that was right before the change is not any more.
 */
export function useQuietTest(active: StoredWorkflow | null): {
  warning: Trial | null;
  dismiss: () => void;
} {
  const { trial, follow } = useTrial();
  const good = useRef<Workflow | null>(null);
  const tried = useRef<Workflow | null>(null);
  const id = active?.id;
  const now = active?.definition;
  useEffect(() => {
    good.current = null;
    tried.current = null;
    follow(null);
  }, [id, follow]);
  useEffect(() => {
    if (now === undefined || !mayEdit()) return;
    if (good.current === null) {
      good.current = now;
      tried.current = now;
      return;
    }
    if (sameWork(tried.current ?? now, now)) return;
    const timer = window.setTimeout(() => {
      tried.current = now;
      const before = good.current;
      if (before === null || sameWork(before, now)) {
        follow(null);
        return;
      }
      void (async () => {
        const examples = (await getBackend().listExamples(now.id)).filter(
          (one) => one.enabled,
        );
        if (examples.length === 0) return;
        const started = await getBackend().startTrial(
          now,
          before,
          examples.slice(-QUIET_EXAMPLES).map((one) => one.id),
          { ask: false, read: false },
        );
        // Another workflow, or a newer change, has its own test.
        if (tried.current === now) follow(started);
        // The person can still test it with a click, and sees the reason there.
      })().catch(() => undefined);
    }, QUIET_MS);
    return () => window.clearTimeout(timer);
  }, [now, follow]);
  const over = trial !== null && trial.state !== 'running' ? trial : null;
  const worse = over !== null && madeWorse(over).length > 0;
  useEffect(() => {
    if (over !== null && !worse) good.current = over.workflow;
  }, [over, worse]);
  const dismiss = useCallback(() => {
    good.current = tried.current;
    follow(null);
  }, [follow]);
  return { warning: worse ? over : null, dismiss };
}
