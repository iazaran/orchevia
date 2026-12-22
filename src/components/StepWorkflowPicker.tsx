import { checkNested } from '../lib/nested';
import type { Workflow, WorkflowNode } from '../lib/workflow';
import { useAppStore } from '../store';

/** Which saved workflow a drafted step runs, and what it still needs. */
export function StepWorkflowPicker({
  node,
  draft,
  wanted,
  busy,
  onChange,
}: {
  node: WorkflowNode;
  draft: Workflow;
  /** The workflow the draft asks for, by name. */
  wanted?: string | undefined;
  busy: boolean;
  onChange: (value: string) => void;
}): React.JSX.Element {
  const saved = useAppStore((s) => s.workflows);
  const label = node.label ?? node.id;
  const chosen = node.config.workflowId ?? '';
  const choices = saved
    .filter((w) => w.id !== draft.id)
    .sort((a, b) => a.name.localeCompare(b.name));
  const problem =
    chosen === ''
      ? undefined
      : checkNested(draft, (id) => saved.find((w) => w.id === id)?.definition).find(
          (issue) => issue.nodeId === node.id,
        );
  return (
    <div className="draft-binding">
      <span className="field-label">Workflow it runs</span>
      <select
        className="select"
        aria-label={`Workflow for ${label}`}
        disabled={busy || choices.length === 0}
        value={chosen}
        onChange={(e) => onChange(e.target.value)}
      >
        <option value="">
          {choices.length > 0 ? 'Choose a workflow or set up later' : 'No saved workflow'}
        </option>
        {choices.map((w) => (
          <option key={w.id} value={w.id}>
            {w.name}
          </option>
        ))}
      </select>
      {chosen === '' ? (
        <small>
          {wanted === undefined || saved.some((w) => w.name === wanted)
            ? 'Choose the workflow it runs here or on the canvas before running.'
            : `The draft asks for “${wanted}”, which is not saved here. Choose another workflow before running.`}
        </small>
      ) : (
        problem && <small className="draft-warning">{problem.message}</small>
      )}
    </div>
  );
}
