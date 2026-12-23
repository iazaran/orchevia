import { stepValues } from '../lib/step-values';
import type { Workflow } from '../lib/workflow';

/** Adds the result of an earlier step to a text. */
export function InsertValue({
  workflow,
  nodeId,
  onPick,
  label = 'Insert a result or input…',
}: {
  workflow: Workflow;
  nodeId: string;
  onPick: (value: string) => void;
  label?: string;
}): React.JSX.Element | null {
  const values = stepValues(workflow, nodeId);
  if (values.length === 0) return null;
  return (
    <select
      className="input"
      aria-label={label}
      value=""
      onChange={(e) => {
        if (e.target.value !== '') onPick(e.target.value);
      }}
    >
      <option value="">{label}</option>
      {values.map(({ value, label: name }) => (
        <option key={value} value={value}>
          {name}
        </option>
      ))}
    </select>
  );
}
