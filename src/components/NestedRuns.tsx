// The runs a "Run a workflow" step started, and the way back to the run that
// started one (v1.1.0).
import { useEffect, useState } from 'react';
import { getBackend } from '../lib/backend';
import type { NestedOrigin, NestedProgress } from '../lib/nested';
import { stepLabel } from '../lib/run-report';

const STATUS: Record<string, string> = {
  running: 'running',
  paused: 'waits for you',
  succeeded: 'succeeded',
  failed: 'failed',
};

/** In a step: every run it started, in the order of its list. */
export function NestedRuns({
  progress,
  live,
  gone,
  onOpen,
}: {
  progress: NestedProgress;
  /** The step still works or waits. */
  live: boolean;
  /** Runs that are not there any more. */
  gone: ReadonlySet<string>;
  onOpen: (runId: string) => void;
}): React.JSX.Element {
  const { items, results, workflowName } = progress;
  const count = (status: string): number =>
    results.filter((result) => result.status === status).length;
  const done = count('succeeded');
  const failed = count('failed');
  const rest = (items?.length ?? 1) - results.length;
  return (
    <div className="nested-runs">
      <p className="field-hint">
        {items === undefined
          ? `Runs “${workflowName}”`
          : [
              `Runs “${workflowName}” for each item`,
              `${String(done)} of ${String(items.length)} done`,
              ...(failed > 0 ? [`${String(failed)} failed`] : []),
              ...(rest > 0
                ? [live ? `${String(rest)} still to run` : `${String(rest)} not run`]
                : []),
            ].join(' · ')}
      </p>
      {results.length > 0 && (
        <ol
          className="nested-run-list"
          role="list"
          aria-label={`Runs of ${workflowName}`}
        >
          {results.map((result, index) => {
            const { runId } = result;
            const item = items?.[index];
            const name =
              item === undefined ? workflowName : `${String(index + 1)}. ${item}`;
            // A step that ended leaves no item running.
            const status = live || !['running', 'paused'].includes(result.status);
            return (
              <li key={index} className="nested-run">
                <span className="nested-run-item" title={item}>
                  {name}
                </span>
                <span
                  className={`status-pill status-${status ? result.status : 'cancelled'}`}
                >
                  {status ? STATUS[result.status] : 'stopped'}
                </span>
                {result.reused === true && (
                  <span className="step-label">kept from the earlier run</span>
                )}
                {runId !== undefined && gone.has(runId) && (
                  <span className="step-label">run not available any more</span>
                )}
                {runId !== undefined && !gone.has(runId) && (
                  <button
                    className={`btn ${live && result.status === 'paused' ? 'btn-primary' : 'btn-ghost'}`}
                    aria-label={`Open run for ${name}`}
                    onClick={() => onOpen(runId)}
                  >
                    Open run
                  </button>
                )}
                {result.error !== undefined && result.error !== '' && (
                  <span dir="auto" className="nested-run-error">
                    {result.error}
                  </span>
                )}
              </li>
            );
          })}
        </ol>
      )}
    </div>
  );
}

/** In a run another one started: which step of which run, and a way back. */
export function StartedBy({
  origin,
  onOpen,
}: {
  origin: NestedOrigin;
  onOpen: (runId: string) => void;
}): React.JSX.Element {
  const [parent, setParent] = useState<{ name: string; step: string } | null>(null);
  const { parentRunId, nodeId } = origin;
  useEffect(() => {
    let alive = true;
    getBackend()
      .getRunWorkflow(parentRunId)
      .then((workflow) => {
        if (!alive || workflow === null) return;
        const node = workflow.nodes.find((n) => n.id === nodeId);
        setParent({ name: workflow.name, step: stepLabel(nodeId, node?.label) });
      })
      .catch(() => {
        // The link works without the names.
      });
    return () => {
      alive = false;
    };
  }, [parentRunId, nodeId]);
  const { item, index, total } = origin;
  return (
    <p className="field-hint started-by">
      <span>
        {item === undefined
          ? parent === null
            ? 'Started by a step of another run'
            : `Started by “${parent.step}”`
          : parent === null
            ? `Started by a step of another run, item ${String(index + 1)} of ${String(total)}: ${item}`
            : `Started by “${parent.step}”, item ${String(index + 1)} of ${String(total)}: ${item}`}
      </span>{' '}
      <button className="btn btn-ghost btn-inline" onClick={() => onOpen(parentRunId)}>
        Open {parent === null ? 'that run' : `the run of “${parent.name}”`}
      </button>
    </p>
  );
}
