import { shown } from '../lib/language';
import { saysName, withCodes, withNames } from '../lib/named-text';
import { stepValues } from '../lib/step-values';
import { useSimple } from '../lib/ui-mode';
import type { Workflow } from '../lib/workflow';

/**
 * A text in which results of steps and answers of the start can stand. The
 * simple view shows their names, and the other one the codes of the workflow.
 */
export function ValueText({
  workflow,
  nodeId,
  value,
  onChange,
  ...props
}: {
  workflow: Workflow;
  nodeId: string;
  value: string;
  onChange: (text: string) => void;
} & Omit<
  React.TextareaHTMLAttributes<HTMLTextAreaElement>,
  'value' | 'onChange'
>): React.JSX.Element {
  const simple = useSimple();
  const values = simple
    ? stepValues(workflow, nodeId).map((one) => ({ ...one, label: shown(one.label) }))
    : [];
  const plain = saysName(value, values);
  return (
    <textarea
      className="textarea prose"
      {...props}
      value={withNames(value, values)}
      onChange={(e) =>
        onChange(plain ? e.target.value : withCodes(e.target.value, values))
      }
    />
  );
}
