import { usedValues, valuesBefore } from '../lib/step-values';
import type { Workflow } from '../lib/workflow';

/** Adds the result of an earlier step to a text, and names what the text uses. */
export function InsertValue({
  workflow,
  nodeId,
  onPick,
  text,
  label = 'Insert a result or input…',
}: {
  workflow: Workflow;
  nodeId: string;
  onPick: (value: string) => void;
  /** The text with `{{…}}` in it, to say in plain words what these are. Empty
   * where the field below or above says it already. */
  text: string;
  label?: string;
}): React.JSX.Element | null {
  const values = valuesBefore(workflow, nodeId, text);
  if (values.length === 0) return null;
  const used = usedValues(text, values);
  return (
    <span className="insert-value">
      <select
        className="input"
        aria-label={label}
        value=""
        onChange={(e) => {
          if (e.target.value !== '') onPick(e.target.value);
        }}
      >
        <option value="">{label}</option>
        {values.map(({ value, label: words }) => (
          <option key={value} value={value}>
            {words}
          </option>
        ))}
      </select>
      {used.length > 0 && (
        <span className="insert-value-used">
          Uses{' '}
          {used.map(({ value, label: words }) => (
            <span key={value} className="value-chip" title={value}>
              {words}
            </span>
          ))}
        </span>
      )}
    </span>
  );
}
