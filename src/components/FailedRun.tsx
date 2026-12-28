import { useEffect, useId, useMemo, useState } from 'react';
import { getBackend, mayEdit, mayRun } from '../lib/backend';
import { brokenIn } from '../lib/checks';
import { errorMessage } from '../lib/errors';
import { failureHelp, failureReason, type Ending } from '../lib/failure-help';
import {
  allNames,
  doneAgain,
  doneAgainAsBefore,
  goOn as startAgain,
  goOnWithWords,
} from '../lib/go-on';
import { isNestedRun } from '../lib/nested';
import { standsInOf } from '../lib/no-answer';
import { changeStep } from '../lib/save-step';
import { canCheckAnswers } from '../lib/second-opinion';
import { changedSteps, type WaysOn } from '../lib/run-controls';
import { stepName } from '../lib/run-report';
import { useTypedDraft } from '../lib/typed-drafts';
import type { NodeConfig, StoredRun, StoredWorkflow, Workflow } from '../lib/workflow';
import { useAppStore } from '../store';
import { Icon } from './Icon';
import { NameList } from './NameList';
import { useSystem } from './useSystem';
import './FailedRun.css';

/**
 * What went wrong in a failed run, and the ways on: a change that solves it, a
 * repair suggested by AI, or another try from the step that failed.
 */
export function FailedRun({
  run,
  workflow,
  saved,
  ending,
  step,
  waiting = false,
  filesMoved = 0,
  onStarted,
  onChoose,
}: {
  run: StoredRun;
  /** The workflow as this run used it. */
  workflow: Workflow | null;
  /** The same one as it is saved now. */
  saved: StoredWorkflow | undefined;
  ending: Ending;
  /** The number of the step that failed in the list of steps. */
  step: number | undefined;
  waiting?: boolean;
  /** Goes up when the person put files of the run back, or undid that. */
  filesMoved?: number;
  onStarted: (runId: string) => Promise<void>;
  onChoose: () => void;
}): React.JSX.Element {
  const profiles = useAppStore((s) => s.profiles);
  const system = useSystem();
  const { row } = ending;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const node = workflow?.nodes.find((n) => n.id === row?.nodeId);
  const standsIn = row === undefined ? null : standsInOf(row);
  const asked = standsIn?.by.id ?? node?.config.agentProfileId;
  const profile = profiles.find((p) => p.id === asked);
  const help = failureHelp(ending, node, profile, system);
  const reason = ending.reason ?? (row === undefined ? '' : failureReason(row));
  const below = isNestedRun(run);
  const version = saved?.updatedAt;
  const [tries, setTries] = useState(0);
  // A workflow that it runs, or a file, can change what is done again.
  const versions = useAppStore((s) => s.workflows.map((w) => w.updatedAt).join());
  const now = JSON.stringify([version, versions, filesMoved, tries]);
  const [ways, setWays] = useState<{ at: string; on?: WaysOn; problem?: string } | null>(
    null,
  );
  useEffect(() => {
    if (below) return;
    let alive = true;
    getBackend()
      .waysOn(run.id)
      .then((on) => {
        if (alive) setWays({ at: now, on });
      })
      .catch((err: unknown) => {
        if (alive) setWays({ at: now, problem: errorMessage(err) });
      });
    return () => {
      alive = false;
    };
  }, [run.id, below, now]);
  const looked = ways !== null && ways.at === now;
  const known = looked ? ways.on : undefined;
  // Changed since: then the way on is with the change, as that is why it was made.
  const looksChanged = useMemo(
    () =>
      workflow !== null &&
      saved !== undefined &&
      (saved.definition.nodes.length !== workflow.nodes.length ||
        changedSteps(workflow, saved.definition).length > 0),
    [workflow, saved],
  );
  // The computer also knows the workflows that this one runs.
  const changed =
    saved !== undefined &&
    (known === undefined ? looksChanged : known.changed !== undefined);
  const again = known?.again ?? [];
  const againChanged = known?.changed ?? [];
  const may = mayRun() && !below;
  const fix =
    may &&
    mayEdit() &&
    row !== undefined &&
    saved?.definition.nodes.some((n) => n.id === row.nodeId) === true &&
    !changed
      ? help.fix
      : undefined;
  const repair =
    may &&
    mayEdit() &&
    saved !== undefined &&
    !help.outside &&
    // With no AI yet, the form sets one up.
    (profiles.length === 0 || profiles.some(canCheckAnswers));

  const goOn = (withChanges: boolean, config?: Partial<NodeConfig>): void => {
    if (busy || waiting) return;
    setBusy(true);
    setError(null);
    void (async () => {
      const saw =
        config !== undefined && row !== undefined
          ? await changeStep(
              run.workflowId,
              row.nodeId,
              (old) => ({ ...old, ...config }),
              version,
            )
          : version;
      // Nothing is done again that the card did not name.
      const on = await getBackend().waysOn(run.id);
      const told = new Set(
        (withChanges ? [...againChanged, ...again] : again).map((one) => one.id),
      );
      const next = withChanges ? (on.changed ?? on.again) : on.again;
      if (!next.every((one) => told.has(one.id))) {
        setTries((n) => n + 1);
        throw new Error('Other steps are done again now. Read which, then go on.');
      }
      const started = await startAgain(run.id, withChanges ? (saw ?? null) : null);
      await onStarted(started);
    })()
      .catch((err: unknown) => {
        setError(errorMessage(err));
        // Someone may have changed the workflow in the meantime.
        void useAppStore
          .getState()
          .refreshWorkflows()
          .catch(() => {});
      })
      .finally(() => setBusy(false));
  };
  const id = useId();
  const off = busy || waiting;
  // A check of the person stopped the answer of an AI. They can go on with it.
  const broken = row === undefined ? [] : brokenIn(row);
  const stoppedByCheck = row?.status === 'failed' && broken.length > 0;
  const [typed, setTyped] = useTypedDraft<string>(
    `words/${run.id}/${String(row?.id ?? '')}`,
  );
  const words = typed ?? row?.stdout ?? '';
  const edited = words.trim() !== (row?.stdout ?? '').trim();
  const goOnWith = (): void => {
    if (busy || waiting || row === undefined) return;
    setBusy(true);
    setError(null);
    void goOnWithWords(run.id, row.nodeId, words)
      .then(async (started) => {
        await onStarted(started);
        setTyped(undefined);
      })
      .catch((err: unknown) => setError(errorMessage(err)))
      .finally(() => setBusy(false));
  };
  const suggest = (): void => {
    const store = useAppStore.getState();
    store.selectWorkflow(run.workflowId);
    store.setPendingIntent({
      kind: 'repair',
      workflowId: run.workflowId,
      runId: run.id,
    });
    store.setView('workflows');
  };
  // Until it is known what is done again.
  const wait = off || known === undefined;

  return (
    <section className="tool-card failed-run" aria-label="What went wrong">
      <div className="failed-run-head">
        <span className="failed-run-icon">
          <Icon name="alert" size={18} />
        </span>
        <div>
          {row !== undefined && (
            <a className="run-report-source" href={`#run-result-${String(row.id)}`}>
              Stopped at step {step === undefined ? '?' : String(step)} ·{' '}
              {stepName(row.nodeId, node)}
            </a>
          )}
          <h3>{help.title}</h3>
        </div>
      </div>
      <p>{help.advice}</p>
      {mayEdit() && help.second !== undefined && <p dir="auto">{help.second}</p>}
      {reason !== '' && (
        <details className="failed-run-said" open={reason.length <= 200}>
          <summary>What it said</summary>
          <pre>{reason}</pre>
        </details>
      )}
      {error !== null && (
        <p className="failed-run-error" role="alert">
          {error}
        </p>
      )}
      {may && stoppedByCheck && (
        <div className="failed-run-words">
          <label className="field-label" htmlFor={`${id}-words`}>
            The answer of the AI. Change what is wrong.
          </label>
          <textarea
            id={`${id}-words`}
            className="textarea prose"
            dir="auto"
            rows={Math.min(16, Math.max(4, words.split('\n').length + 1))}
            disabled={off}
            value={words}
            onChange={(event) => setTyped(event.target.value)}
          />
          <button
            type="button"
            className="btn btn-primary"
            disabled={off || words.trim() === ''}
            onClick={goOnWith}
          >
            {busy ? 'Starting…' : edited ? 'Go on with my words' : 'Allow it this time'}
          </button>
          <span className="field-hint">
            {edited
              ? 'The next steps get your words, and no AI is asked again. The check stays as it is.'
              : 'The next steps get this answer as it is. The check stays, and the report says that you allowed it.'}
          </span>
        </div>
      )}
      {may && (
        <>
          <div className="failed-run-actions">
            {changed && (
              <button
                className="btn btn-primary"
                disabled={wait}
                onClick={() => goOn(true)}
              >
                {busy ? 'Starting…' : 'Go on with the changed workflow'}
              </button>
            )}
            {fix !== undefined && (
              <button
                className="btn btn-primary"
                disabled={wait}
                onClick={() => goOn(true, fix.config)}
              >
                {busy ? 'Starting…' : `${fix.label} and go on`}
              </button>
            )}
            {repair && (
              <button
                className={`btn${changed || fix !== undefined || stoppedByCheck ? '' : ' btn-primary'}`}
                disabled={off}
                onClick={suggest}
              >
                Suggest a repair
              </button>
            )}
            <button
              className={`btn${changed || fix !== undefined || repair || stoppedByCheck ? '' : ' btn-primary'}`}
              disabled={wait}
              onClick={() => goOn(false)}
            >
              {changed
                ? 'Go on without the changes'
                : stoppedByCheck
                  ? 'Ask the AI again'
                  : row === undefined
                    ? 'Go on where it stopped'
                    : 'Go on from this step'}
            </button>
            {help.open !== undefined && (
              <button
                className="btn btn-ghost"
                onClick={() => {
                  if (help.open !== undefined)
                    useAppStore.getState().setView(help.open.view);
                }}
              >
                {help.open.label}
              </button>
            )}
            {mayEdit() && help.second !== undefined && (
              <button
                className="btn btn-ghost"
                onClick={() => useAppStore.getState().setView('agents')}
              >
                Choose an AI for such a case
              </button>
            )}
            <button className="btn btn-ghost" disabled={off} onClick={onChoose}>
              Choose for each step…
            </button>
          </div>
          {looked && ways.problem !== undefined && (
            <p className="failed-run-error" role="alert">
              {ways.problem}{' '}
              <button className="btn" onClick={() => setTries((n) => n + 1)}>
                Try again
              </button>
            </p>
          )}
          {changed && againChanged.length > 0 && (
            <div className="failed-run-again">
              <p>With the changed workflow, {doneAgain(againChanged)}</p>
              <NameList names={allNames(againChanged)} />
            </div>
          )}
          {again.length > 0 && (
            <div className="failed-run-again">
              <p>
                {changed && 'Without the changes, '}
                {doneAgainAsBefore(again)}
              </p>
              <NameList names={allNames(again)} />
            </div>
          )}
          <p className="field-hint">
            {known !== undefined &&
              ((changed ? againChanged : again).length === 0
                ? 'Finished steps keep their results and are not done again.'
                : 'All other finished steps keep their results.')}
            {row !== undefined &&
              row.status !== 'rejected' &&
              ' The step that failed starts over: what it already sent or changed stays.'}
          </p>
        </>
      )}
      {below && (
        <p className="field-hint">
          Another run started this one. Go on from that run: it keeps what is done here.
        </p>
      )}
    </section>
  );
}
