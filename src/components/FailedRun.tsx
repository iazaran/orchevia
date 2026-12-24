import { useMemo, useState } from 'react';
import { getBackend, mayEdit, mayRun } from '../lib/backend';
import { errorMessage } from '../lib/errors';
import { failureHelp, failureReason, type Ending } from '../lib/failure-help';
import { isNestedRun } from '../lib/nested';
import { changedSteps } from '../lib/run-controls';
import type { NodeConfig, StoredRun, StoredWorkflow, Workflow } from '../lib/workflow';
import { useAppStore } from '../store';
import { Icon } from './Icon';
import { useSystem } from './useSystem';
import './FailedRun.css';

/** The saved workflow with one step changed. Edits still waiting go first. */
async function changeStep(
  workflowId: string,
  nodeId: string,
  config: Partial<NodeConfig>,
): Promise<void> {
  const store = useAppStore.getState();
  if ((store.workflowSaveStates[workflowId]?.status ?? 'saved') !== 'saved')
    await store.retryWorkflowSave(workflowId);
  const backend = getBackend();
  const saved = await backend.getWorkflow(workflowId);
  const node = saved?.definition.nodes.find((n) => n.id === nodeId);
  if (saved === null || node === undefined)
    throw new Error('This step is not in the workflow any more.');
  await backend.saveWorkflow(
    {
      ...saved.definition,
      nodes: saved.definition.nodes.map((n) =>
        n.id === nodeId ? { ...n, config: { ...n.config, ...config } } : n,
      ),
    },
    saved.updatedAt,
  );
  await store.refreshWorkflows();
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
  // Changed since: then the way on is with the change, as that is why it was made.
  const changed = useMemo(
    () =>
      workflow !== null &&
      saved !== undefined &&
      (saved.definition.nodes.length !== workflow.nodes.length ||
        changedSteps(workflow, saved.definition).length > 0),
    [workflow, saved],
  );
  const below = isNestedRun(run);
  const may = mayRun() && !below;
  const fix =
    may &&
    mayEdit() &&
    row !== undefined &&
    saved?.definition.nodes.some((n) => n.id === row.nodeId) === true &&
    !changed
      ? help.fix
      : undefined;
  const repair = may && mayEdit() && saved !== undefined && !help.outside;

  const goOn = (withChanges: boolean, config?: Partial<NodeConfig>): void => {
    if (busy || waiting) return;
    setBusy(true);
    setError(null);
    void (async () => {
      if (config !== undefined && row !== undefined)
        await changeStep(run.workflowId, row.nodeId, config);
      const started = await getBackend().goOnWithRun(
        run.id,
        withChanges,
        crypto.randomUUID(),
      );
      await onStarted(started.runId);
    })()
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
          <p className="field-hint">
            Finished steps keep their results and are not done again.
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
