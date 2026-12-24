import { useEffect, useMemo, useState } from 'react';
import { getBackend, mayEdit, mayRun } from '../lib/backend';
import { errorMessage } from '../lib/errors';
import { failureHelp, failureReason, type Ending } from '../lib/failure-help';
import {
  allNames,
  doneAgain,
  doneAgainAsBefore,
  goOn as startAgain,
  showStarted,
} from '../lib/go-on';
import { isNestedRun } from '../lib/nested';
import { canOnlyRead } from '../lib/rehearsal';
import { changedSteps, type WaysOn } from '../lib/run-controls';
import type { NodeConfig, StoredRun, StoredWorkflow, Workflow } from '../lib/workflow';
import { useAppStore } from '../store';
import { Icon } from './Icon';
import { NameList } from './NameList';
import { useSystem } from './useSystem';
import './FailedRun.css';

/**
 * The saved workflow with one step changed, and its new version. Edits still
 * waiting go first. Only the version that the person sees is changed.
 */
async function changeStep(
  workflowId: string,
  seen: string | undefined,
  nodeId: string,
  config: Partial<NodeConfig>,
): Promise<string> {
  const store = useAppStore.getState();
  if ((store.workflowSaveStates[workflowId]?.status ?? 'saved') !== 'saved')
    await store.retryWorkflowSave(workflowId);
  const backend = getBackend();
  const saved = await backend.getWorkflow(workflowId);
  const node = saved?.definition.nodes.find((n) => n.id === nodeId);
  if (saved === null || node === undefined)
    throw new Error('This step is not in the workflow any more.');
  if (saved.updatedAt !== seen)
    throw new Error('The workflow changed in the meantime. Look at it, then try again.');
  const { updatedAt } = await backend.saveWorkflow(
    {
      ...saved.definition,
      nodes: saved.definition.nodes.map((n) =>
        n.id === nodeId ? { ...n, config: { ...n.config, ...config } } : n,
      ),
    },
    saved.updatedAt,
  );
  await store.refreshWorkflows();
  return updatedAt;
}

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
  const profile = profiles.find((p) => p.id === node?.config.agentProfileId);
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
    (profiles.length === 0 || profiles.some(canOnlyRead));

  const goOn = (withChanges: boolean, config?: Partial<NodeConfig>): void => {
    if (busy || waiting) return;
    setBusy(true);
    setError(null);
    void (async () => {
      const saw =
        config !== undefined && row !== undefined
          ? await changeStep(run.workflowId, version, row.nodeId, config)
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
      await showStarted(onStarted(started));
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
  const off = busy || waiting;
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
              {node?.label ?? row.nodeId}
            </a>
          )}
          <h3>{help.title}</h3>
        </div>
      </div>
      <p>{help.advice}</p>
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
                className={`btn${changed || fix !== undefined ? '' : ' btn-primary'}`}
                disabled={off}
                onClick={suggest}
              >
                Suggest a repair
              </button>
            )}
            <button
              className={`btn${changed || fix !== undefined || repair ? '' : ' btn-primary'}`}
              disabled={wait}
              onClick={() => goOn(false)}
            >
              {changed
                ? 'Go on without the changes'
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
