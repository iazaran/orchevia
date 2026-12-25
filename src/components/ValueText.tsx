import { useRef } from 'react';
import { shown } from '../lib/language';
import { copyNames, withEdit, withNames, type Earlier } from '../lib/named-text';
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
  const earlier = useRef<Earlier>(new Map());
  const sent = useRef(value);
  const copy = ({
    currentTarget: field,
  }: React.ClipboardEvent<HTMLTextAreaElement>): void =>
    copyNames(value, values, field.selectionStart, field.selectionEnd);
  return (
    <textarea
      className="textarea prose"
      {...props}
      value={withNames(value, values)}
      onCopy={copy}
      onCut={copy}
      onChange={(e) => {
        // Changed from elsewhere, it is another text.
        if (sent.current !== value) earlier.current.clear();
        sent.current = withEdit(value, e.target.value, values, earlier.current);
        onChange(sent.current);
      }}
    />
  );
}
