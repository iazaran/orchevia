// Doing a step again when it fails (moved out of NodeInspector in v1.2.0).
import { useAppStore } from '../store';
import type { Workflow } from '../lib/workflow';
import { DurationField } from './DurationField';

/** One wait may take a minute at most. Longer pauses are a Wait step. */
const MAX_WAIT_SECS = 60;

export function RetryEditor({
  workflow,
  nodeId,
}: {
  workflow: Workflow;
  nodeId: string;
}): React.JSX.Element {
  const updateActiveWorkflow = useAppStore((s) => s.updateActiveWorkflow);
  const node = workflow.nodes.find((n) => n.id === nodeId);
  if (node === undefined) return <></>;
  const { retry } = node.config;
  const setRetry = (next: typeof retry): void => {
    const { retry: _was, ...config } = node.config;
    updateActiveWorkflow({
      ...workflow,
      nodes: workflow.nodes.map((n) =>
        n.id === nodeId
          ? { ...n, config: next === undefined ? config : { ...config, retry: next } }
          : n,
      ),
    });
  };
  return (
    <div className="field">
      <label className="check-row">
        <input
          type="checkbox"
          checked={retry !== undefined}
          onChange={(e) =>
            setRetry(
              e.target.checked
                ? { maxAttempts: 3, delayMs: 1000, backoff: true }
                : undefined,
            )
          }
        />
        <span>
          <strong>Try again when it fails</strong>. Good for a slow network or a busy
          service. Not for a step that sends or buys something.
        </span>
      </label>
      {retry !== undefined && (
        <div className="sub-fields">
          <label className="field">
            <span className="field-label">Tries in all</span>
            <select
              className="input"
              value={retry.maxAttempts}
              onChange={(e) =>
                setRetry({ ...retry, maxAttempts: Number(e.target.value) })
              }
            >
              {Array.from(new Set([retry.maxAttempts, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10]))
                .sort((a, b) => a - b)
                .map((count) => (
                  <option key={count} value={count}>
                    {count}
                  </option>
                ))}
            </select>
          </label>
          <DurationField
            label="Wait before the next try"
            secs={(retry.delayMs ?? 0) / 1000}
            min={0}
            max={MAX_WAIT_SECS}
            usual={0}
            parts={1000}
            onChange={(secs) =>
              setRetry({ ...retry, delayMs: Math.round((secs ?? 0) * 1000) })
            }
          />
          <label className="check-row">
            <input
              type="checkbox"
              checked={retry.backoff ?? false}
              onChange={(e) => setRetry({ ...retry, backoff: e.target.checked })}
            />
            <span>Wait twice as long after each try</span>
          </label>
        </div>
      )}
    </div>
  );
}
