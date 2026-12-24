import { useEffect, useMemo, useState } from 'react';
import { getBackend, mayEdit, mayRun } from '../lib/backend';
import { errorMessage } from '../lib/errors';
import { failureHelp, failureReason, type Ending } from '../lib/failure-help';
import { doneAgain, goOn as startAgain, namesOf } from '../lib/go-on';
import { isNestedRun } from '../lib/nested';
import { canOnlyRead } from '../lib/rehearsal';
import { changedSteps, type WaysOn } from '../lib/run-controls';
import type { NodeConfig, StoredRun, StoredWorkflow, Workflow } from '../lib/workflow';
import { useAppStore } from '../store';
import { Icon } from './Icon';
import { useSystem } from './useSystem';
import './FailedRun.css';

/**
 * The saved workflow with one step changed, and its new version. Edits still
 * waiting go first.
 */
async function changeStep(
  workflowId: string,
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
  const [ways, setWays] = useState<{ saved: string | undefined; on: WaysOn } | null>(
    null,
  );
  const version = saved?.updatedAt;
  useEffect(() => {
    if (below) return;
    let alive = true;
    getBackend()
      .waysOn(run.id)
      .then((on) => {
        if (alive) setWays({ saved: version, on });
      })
      .catch(() => {
        // The buttons work without it, and say what is wrong.
      });
    return () => {
      alive = false;
    };
  }, [run.id, below, version]);
  const known = ways !== null && ways.saved === version ? ways.on : undefined;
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
          ? await changeStep(run.workflowId, row.nodeId, config)
          : version;
      const started = await startAgain(run.id, withChanges ? (saw ?? null) : null);
      await onStarted(started).catch((err: unknown) => {
        throw new Error(
          `The run goes on, but this page could not show it. It is in the list of runs. ${errorMessage(err)}`,
        );
      });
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
                disabled={off}
                onClick={() => goOn(true)}
              >
                {busy ? 'Starting…' : 'Go on with the changed workflow'}
              </button>
            )}
            {fix !== undefined && (
              <button
                className="btn btn-primary"
                disabled={off}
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
              disabled={off}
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
          {changed && againChanged.length > 0 && (
            <p className="failed-run-again">
              With the changed workflow, {doneAgain(againChanged)}
            </p>
          )}
          {again.length > 0 && (
            <p className="failed-run-again">
              {changed && 'Without the changes, '}
              {namesOf(again)} {again.length === 1 ? 'is' : 'are'} done again, because you
              undid file changes that the next steps may need.
            </p>
          )}
          <p className="field-hint">
            {(changed ? againChanged : again).length === 0
              ? 'Finished steps keep their results and are not done again.'
              : 'All other finished steps keep their results.'}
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
