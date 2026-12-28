import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { getBackend } from '../lib/backend';
import { mergeActiveRuns } from '../lib/dashboard';
import { errorMessage } from '../lib/errors';
import { shown } from '../lib/language';
import { heldBy } from '../lib/nested';
import { formatRelative, formatTime } from '../lib/time';
import { asksAboutOpinions, pendingQuestions } from '../lib/questions';
import { stepName } from '../lib/run-report';
import type { StoredNodeResult, StoredRun, WorkflowNode } from '../lib/workflow';
import { useAppStore } from '../store';
import { ApprovalDecision } from './ApprovalDecision';
import { Notice } from './Notice';
import { OpinionDecision } from './SecondOpinion';
import { RunSent, SentLine, useSentActions } from './SentActions';

/** What a run waits for besides an approval, which its own page asks. */
function otherQuestion(run: StoredRun): string | null {
  const { execution } = run;
  if (execution?.spendPause !== undefined) return 'It reached its limit of AI attempts.';
  if (execution?.usagePause !== undefined) return 'It reached your usage limit.';
  if (execution?.feedback?.pause !== undefined)
    return 'It asks whether to go on with corrections.';
  return null;
}

/** So many questions are open from the start. More would load a lot at once. */
const OPEN_AT_FIRST = 10;

/** One question with its answer, loaded when it is opened. */
function WaitingRun({
  run,
  name,
  atOnce,
  onOpen,
}: {
  run: StoredRun;
  name: string;
  /** Whether its question is open from the start. */
  atOnce: boolean;
  onOpen: () => void;
}): React.JSX.Element {
  const [open, setOpen] = useState(atOnce);
  const [rows, setRows] = useState<StoredNodeResult[] | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const deciding = useRef(false);
  const pushUiNotice = useAppStore((s) => s.pushUiNotice);
  const refreshRuns = useAppStore((s) => s.refreshRuns);
  const refreshActiveRuns = useAppStore((s) => s.refreshActiveRuns);
  // Two looks can overlap. The answer of an older one never replaces a newer one.
  const looks = useRef(0);
  const load = useCallback(async (): Promise<void> => {
    const look = ++looks.current;
    const found = await getBackend().getRunResults(run.id);
    if (look === looks.current) setRows(found);
  }, [run.id]);
  useEffect(() => {
    if (!open) return;
    let alive = true;
    load().catch((err: unknown) => {
      if (alive) setProblem(errorMessage(err));
    });
    return () => {
      alive = false;
    };
    // A run that asks again has another time at which it stopped.
  }, [open, load, run.finishedAt]);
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
        {run.notReady === undefined ? (
          <span className="status-pill status-paused">Needs you</span>
        ) : (
          <span className="status-pill status-failed">Not ready</span>
        )}
        <strong dir="auto">{name}</strong>
        <time
          className="field-hint"
          dateTime={run.finishedAt ?? run.startedAt}
          title={formatTime(run.finishedAt ?? run.startedAt)}
        >
          {formatRelative(run.finishedAt ?? run.startedAt)}
        </time>
        {run.notReady !== undefined && (
          <span className="waiting-why" dir="auto">
            {shown(run.notReady.why)}
            {run.notReady.passage !== undefined && (
              <span className="field-hint">
                {' '}
                {run.notReady.passage.source}: “{run.notReady.passage.words}”
              </span>
            )}
          </span>
        )}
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

/** A run whose AI steps ask something. A disagreement about an answer is decided
 * here, and other questions on the page of the run. */
function AskingRun({
  run,
  name,
  onOpen,
}: {
  run: StoredRun;
  name: string;
  onOpen: () => void;
}): React.JSX.Element {
  const [rows, setRows] = useState<StoredNodeResult[]>([]);
  const [steps, setSteps] = useState<readonly WorkflowNode[]>([]);
  const refreshRuns = useAppStore((s) => s.refreshRuns);
  const refreshActiveRuns = useAppStore((s) => s.refreshActiveRuns);
  const [again, setAgain] = useState(0);
  useEffect(() => {
    let alive = true;
    const backend = getBackend();
    Promise.all([backend.getRunResults(run.id), backend.getRunWorkflow(run.id)])
      .then(([found, workflow]) => {
        if (!alive) return;
        setRows(found);
        setSteps(workflow?.nodes ?? []);
      })
      // Then the page of the run shows it.
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [run.id, run.finishedAt, again]);
  const asked = pendingQuestions(rows).flatMap((pending) => {
    const row = rows.find(({ id }) => id === pending.resultId);
    return row !== undefined && asksAboutOpinions(row) ? [{ pending, row }] : [];
  });
  if (asked.length === 0)
    return (
      <div className="waiting-run waiting-other">
        <span>
          <strong dir="auto">{name}</strong> An AI has a question for you.
        </span>
        <button type="button" className="btn" onClick={onOpen}>
          Open run
        </button>
      </div>
    );
  return (
    <details className="waiting-run" open>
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
      {asked.map(({ pending, row }) => (
        <OpinionDecision
          key={pending.resultId}
          runId={run.id}
          pending={pending}
          row={row}
          stepName={stepName(
            row.nodeId,
            steps.find(({ id }) => id === row.nodeId),
          )}
          onAnswered={() => {
            void Promise.all([refreshRuns(), refreshActiveRuns()])
              .catch(() => undefined)
              .then(() => setAgain((count) => count + 1));
          }}
        />
      ))}
      <button type="button" className="btn btn-ghost" onClick={onOpen}>
        Open the whole run
      </button>
    </details>
  );
}

type SentActions = ReturnType<typeof useSentActions>;

/** Things whose answer got lost, over all runs: only the person can tell. */
export function useUnsureActions(): SentActions {
  // A run that ended may have left something.
  const version = useAppStore((s) => s.runs.map((run) => run.status).join());
  return useSentActions({ uncertain: true }, version);
}

export function UnsureActions({
  found: { actions, more, busy, loadMore, put },
  onOpenRun,
}: {
  found: SentActions;
  onOpenRun: (runId: string) => void;
}): React.JSX.Element | null {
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
    workflows.find((one) => one.id === run.workflowId)?.name ??
    run.execution?.file?.name ??
    run.workflowId;
  // A text that is not true any more is not among those that only need a yes.
  const ready = waiting.filter((run) => run.notReady === undefined);
  const stopped = waiting.filter((run) => run.notReady !== undefined);
  const atOnce = new Set(
    [...ready, ...stopped]
      .filter(
        (run) =>
          run.execution?.questionsPause === undefined && otherQuestion(run) === null,
      )
      .slice(0, OPEN_AT_FIRST)
      .map((run) => run.id),
  );
  return (
    <section className="waiting-list" aria-label="Waiting for your answer">
      {ready.length > 0 && (
        <h2>
          {ready.length === 1
            ? 'One run waits for your answer'
            : `${String(ready.length)} runs wait for your answer`}
        </h2>
      )}
      {!runsCurrent && (
        <p className="field-hint" role="status">
          This is the last known state. It is brought up to date as soon as your computer
          answers.
        </p>
      )}
      {/* One list, so that an open question stays open when it moves. */}
      {[...ready, null, ...stopped].map((run) => {
        if (run === null)
          return stopped.length === 0 ? null : (
            <h2 key="not-ready">
              {stopped.length === 1
                ? 'One text is not ready to go out'
                : `${String(stopped.length)} texts are not ready to go out`}
            </h2>
          );
        if (run.execution?.questionsPause !== undefined)
          return (
            <AskingRun
              key={run.id}
              run={run}
              name={nameOf(run)}
              onOpen={() => onOpenRun(run.id)}
            />
          );
        const other = otherQuestion(run);
        return other === null ? (
          <WaitingRun
            key={run.id}
            run={run}
            name={nameOf(run)}
            atOnce={atOnce.has(run.id)}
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
