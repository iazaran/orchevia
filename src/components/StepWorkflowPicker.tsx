import { locale } from '../lib/language';
import { workflowsNamed } from '../lib/generation';
import { checkNested } from '../lib/nested';
import { stepName } from '../lib/run-report';
import {
  stepCount,
  type StoredWorkflow,
  type Workflow,
  type WorkflowNode,
} from '../lib/workflow';
import { useAppStore } from '../store';

/** What tells two workflows with one name apart. */
function detail(workflow: StoredWorkflow): string {
  const folder = workflow.definition.defaults?.repoDir?.trim();
  const count = stepCount(workflow.definition);
  const steps = count === 1 ? '1 step' : `${String(count)} steps`;
  return [folder, steps, workflow.id.slice(-6)].filter(Boolean).join(' · ');
}

/** Which saved workflow a drafted step runs, and what it still needs. */
export function StepWorkflowPicker({
  node,
  draft,
  wanted,
  suggested = false,
  busy,
  onChange,
}: {
  node: WorkflowNode;
  draft: Workflow;
  /** The workflow the draft asks for, by name. */
  wanted?: string | undefined;
  /** The draft chose it, not the person. */
  suggested?: boolean;
  busy: boolean;
  onChange: (value: string) => void;
}): React.JSX.Element {
  const saved = useAppStore((s) => s.workflows);
  const label = stepName(node.id, node);
  const chosen = node.config.workflowId ?? '';
  const choices = saved
    .filter((w) => w.id !== draft.id)
    .sort((a, b) => a.name.localeCompare(b.name, locale()));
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
            {workflowsNamed(w.name, saved).length > 1
              ? `${w.name} · ${detail(w)}`
              : w.name}
          </option>
        ))}
      </select>
      {chosen === '' ? (
        <small>
          {wanted === undefined || workflowsNamed(wanted, choices).length > 0
            ? 'Choose the workflow that it runs, here or later in the step.'
            : `The draft asks for “${wanted}”, which is not saved here. Choose another workflow before running.`}
        </small>
      ) : problem ? (
        <small className="draft-warning">{problem.message}</small>
      ) : (
        suggested && <small>Chosen by the draft, by its name.</small>
      )}
    </div>
  );
}
