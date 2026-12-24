import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { getBackend } from '../lib/backend';
import { mergeActiveRuns } from '../lib/dashboard';
import { errorMessage } from '../lib/errors';
import { heldBy } from '../lib/nested';
import { formatRelative, formatTime } from '../lib/time';
import type { StoredNodeResult, StoredRun } from '../lib/workflow';
import { useAppStore } from '../store';
import { ApprovalDecision } from './ApprovalDecision';
import { Notice } from './Notice';
import { RunSent, SentLine, useSentActions } from './SentActions';

/** What a run waits for besides an approval, which its own page asks. */
function otherQuestion(run: StoredRun): string | null {
  const { execution } = run;
  if (execution?.questionsPause !== undefined) return 'An AI has a question for you.';
  if (execution?.spendPause !== undefined) return 'It reached its limit of AI attempts.';
  if (execution?.usagePause !== undefined) return 'It reached your usage limit.';
  if (execution?.feedback?.pause !== undefined)
    return 'It asks whether to go on with corrections.';
  return null;
}

/** One question with its answer, loaded when it is opened. */
function WaitingRun({
  run,
  name,
  first,
  onOpen,
}: {
  run: StoredRun;
  name: string;
  first: boolean;
  onOpen: () => void;
}): React.JSX.Element {
  const [open, setOpen] = useState(first);
  const [rows, setRows] = useState<StoredNodeResult[] | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const deciding = useRef(false);
  const pushUiNotice = useAppStore((s) => s.pushUiNotice);
  const refreshRuns = useAppStore((s) => s.refreshRuns);
  const refreshActiveRuns = useAppStore((s) => s.refreshActiveRuns);
  const load = useCallback(async (): Promise<void> => {
    setRows(await getBackend().getRunResults(run.id));
  }, [run.id]);
  useEffect(() => {
    if (!open) return;
    let alive = true;
    getBackend()
      .getRunResults(run.id)
      .then((found) => {
        if (alive) setRows(found);
      })
      .catch((err: unknown) => {
        if (alive) setProblem(errorMessage(err));
      });
    return () => {
      alive = false;
    };
    // A run that asks again has another time at which it stopped.
  }, [open, run.id, run.finishedAt]);
  const refresh = async (): Promise<void> => {
    await Promise.all([refreshRuns(), refreshActiveRuns()]);
  };
  const row = rows === null ? undefined : [...rows].reverse().find(isWaiting);
  return (
    <details
      className="waiting-run"
      open={open}
      onToggle={(event) => setOpen(event.currentTarget.open)}
    >
      <summary>
        <span className="status-pill status-paused">Needs you</span>
        <strong dir="auto">{name}</strong>
        <time
          className="field-hint"
          dateTime={run.finishedAt ?? run.startedAt}
          title={formatTime(run.finishedAt ?? run.startedAt)}
        >
          {formatRelative(run.finishedAt ?? run.startedAt)}
        </time>
      </summary>
      {problem !== null && (
        <Notice inline variant="error" className="exact-notice">
          {problem}
        </Notice>
      )}
      {open && rows === null && problem === null && (
        <p className="field-hint">Loading…</p>
      )}
      {row !== undefined && (
        <ApprovalDecision
          key={row.id}
          run={run}
          row={row}
          busy={busy}
          decide={(work) => {
            // Two taps at once are one answer.
            if (deciding.current) return;
            deciding.current = true;
            setBusy(true);
            setProblem(null);
            void work()
              // The card may be gone in a moment, when somebody else decided.
              .catch((err: unknown) =>
                pushUiNotice({
                  content: `“${name}”: ${errorMessage(err)}`,
                  variant: 'error',
                }),
              )
              // Also after a failure: somebody else may have decided.
              .then(refresh)
              .then(load)
              .catch((err: unknown) => setProblem((now) => now ?? errorMessage(err)))
              .finally(() => {
                deciding.current = false;
                setBusy(false);
              });
          }}
          onChecked={() => {
            void refresh().catch(() => undefined);
          }}
        />
      )}
      {rows !== null && <RunSent runId={run.id} version={String(rows.at(-1)?.id ?? 0)} />}
      <button type="button" className="btn btn-ghost" onClick={onOpen}>
        Open the whole run
      </button>
    </details>
  );
}

/** Things whose answer got lost, over all runs: only the person can tell. */
export function UnsureActions({
  onOpenRun,
}: {
  onOpenRun: (runId: string) => void;
}): React.JSX.Element | null {
  // A run that ended may have left something.
  const version = useAppStore((s) => s.runs.map((run) => run.status).join());
  const { actions, more, busy, loadMore, put } = useSentActions(
    { uncertain: true },
    version,
  );
  if (actions === null || actions.length === 0) return null;
  return (
    <section className="waiting-list" aria-label="Please look">
      <h2>Did this happen?</h2>
      <ul className="sent-list">
        {actions.map((action) => (
          <SentLine
            key={action.id}
            action={action}
            onSettled={put}
            onOpenRun={() => onOpenRun(action.runId)}
          />
        ))}
      </ul>
      {more && (
        <button type="button" className="btn" disabled={busy} onClick={loadMore}>
          {busy ? 'Loading…' : 'Show more'}
        </button>
      )}
    </section>
  );
}

const isWaiting = (row: StoredNodeResult): boolean => row.status === 'paused';

/** Every run that waits for this person, with the question and its answer. */
export function WaitingRuns({
  onOpenRun,
}: {
  onOpenRun: (runId: string) => void;
}): React.JSX.Element | null {
  const runs = useAppStore((s) => s.runs);
  const activeRuns = useAppStore((s) => s.activeRuns);
  const runsCurrent = useAppStore((s) => s.runsCurrent);
  const workflows = useAppStore((s) => s.workflows);
  const waiting = useMemo(
    () =>
      mergeActiveRuns(runs, activeRuns).filter(
        // A run that only waits for a run it started has nothing to decide.
        (run) => run.status === 'paused' && heldBy(run) === null,
      ),
    [runs, activeRuns],
  );
  if (waiting.length === 0) return null;
  const nameOf = (run: StoredRun): string =>
    workflows.find((one) => one.id === run.workflowId)?.name ?? run.workflowId;
  const firstQuestion = waiting.find((run) => otherQuestion(run) === null)?.id;
  return (
    <section className="waiting-list" aria-label="Waiting for your answer">
      <h2>
        {waiting.length === 1
          ? 'One run waits for your answer'
          : `${String(waiting.length)} runs wait for your answer`}
      </h2>
      {!runsCurrent && (
        <p className="field-hint" role="status">
          This is the last known state. It is brought up to date as soon as your computer
          answers.
        </p>
      )}
      {waiting.map((run) => {
        const other = otherQuestion(run);
        return other === null ? (
          <WaitingRun
            key={run.id}
            run={run}
            name={nameOf(run)}
            first={run.id === firstQuestion}
            onOpen={() => onOpenRun(run.id)}
          />
        ) : (
          <div key={run.id} className="waiting-run waiting-other">
            <span>
              <strong dir="auto">{nameOf(run)}</strong> {other}
            </span>
            <button type="button" className="btn" onClick={() => onOpenRun(run.id)}>
              Open run
            </button>
          </div>
        );
      })}
    </section>
  );
}
