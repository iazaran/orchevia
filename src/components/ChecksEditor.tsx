import { useEffect, useState } from 'react';
import { getBackend } from '../lib/backend';
import { MOST_CHECKS, type Check } from '../lib/checks';
import { aboutProofs, howTested } from '../lib/corrections';
import type { Example } from '../lib/examples';
import { useSampleValues } from '../lib/useSampleValues';
import type { Workflow, WorkflowNode } from '../lib/workflow';
import { CheckForm } from './CheckForm';
import { confirmDialog } from './ConfirmDialog';
import { Notice } from './Notice';
import { Switch } from './Switch';
import './Checks.css';

/** The rules that an AI step keeps from now on, made from earlier corrections. */
export function ChecksEditor({
  workflow,
  node,
  onChange,
}: {
  workflow: Workflow;
  node: WorkflowNode;
  onChange: (checks: Check[]) => void;
}): React.JSX.Element {
  const checks = node.config.checks ?? [];
  // The place of the check that is open, or one more for a new one.
  const [open, setOpen] = useState<number | null>(null);
  const [examples, setExamples] = useState<Example[]>([]);
  const editing = open !== null;
  useEffect(() => {
    if (!editing) return;
    let alive = true;
    getBackend()
      .listExamples(workflow.id)
      .then((all) => {
        if (alive) setExamples(all.filter(({ enabled }) => enabled));
      })
      // Then it cannot be tried here. It can still be saved.
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [editing, workflow.id]);
  const put = (index: number, check: Check): void =>
    onChange(
      index < checks.length
        ? checks.map((one, at) => (at === index ? check : one))
        : [...checks, check],
    );
  const remove = (index: number): void => {
    void confirmDialog({
      title: 'Remove this check?',
      message: `“${checks[index]?.says ?? ''}” does not count any more. To stop it only for a while, turn it off.`,
      confirmLabel: 'Remove',
      danger: true,
    }).then((yes) => {
      if (yes) onChange(checks.filter((_, at) => at !== index));
    });
  };
  const values = useSampleValues(
    workflow,
    checks.some(({ test }) => test.kind === 'promise' && test.confirmedBy !== undefined),
  );
  const proofs = checks.map((check) =>
    check.off === true ? null : aboutProofs(check, workflow, node, values),
  );
  const opened = open === null ? undefined : checks[open];
  return (
    <div className="field checks-field" role="group" aria-label="Checks">
      <span className="field-label">Checks</span>
      {checks.length > 0 && (
        <ul className="checks-list">
          {checks.map((check, index) => (
            <li key={String(index)} data-off={check.off === true}>
              <div className="checks-item">
                <span dir="auto">{check.says}</span>
                <Switch
                  checked={check.off !== true}
                  label={`Use the check “${check.says}”`}
                  onChange={(on) => {
                    const { off: _old, ...rest } = check;
                    put(index, on ? rest : { ...rest, off: true });
                  }}
                />
              </div>
              <span className="field-hint">
                {check.off === true
                  ? 'Turned off. It does not count now.'
                  : howTested(check, workflow, node.id)}
              </span>
              {(proofs[index] ?? null) !== null && (
                <Notice inline variant="warn">
                  {proofs[index]}
                </Notice>
              )}
              <div className="checks-buttons">
                <button
                  type="button"
                  className="btn"
                  aria-label={`Change the check “${check.says}”`}
                  onClick={() => setOpen(index)}
                >
                  Change
                </button>
                <button
                  type="button"
                  className="btn btn-ghost"
                  aria-label={`Remove the check “${check.says}”`}
                  onClick={() => remove(index)}
                >
                  Remove
                </button>
              </div>
            </li>
          ))}
        </ul>
      )}
      <button
        type="button"
        className="btn btn-inline"
        disabled={checks.length >= MOST_CHECKS}
        onClick={() => setOpen(checks.length)}
      >
        + Add a check
      </button>
      <span className="field-hint">
        {checks.length === 0
          ? 'A rule that every answer has to keep, such as “Never offer a discount”. When you correct a result, Orchevia offers to make one.'
          : 'Orchevia tests every answer before the next step gets it.'}
      </span>
      {open !== null && (
        <CheckForm
          key={String(open)}
          title={opened === undefined ? 'A new check' : 'Change the check'}
          workflow={workflow}
          node={node}
          proposals={[opened ?? { says: '', test: { kind: 'told' } }]}
          examples={examples}
          onSave={(check) => {
            put(open, check);
            setOpen(null);
            return Promise.resolve();
          }}
          onClose={() => setOpen(null)}
        />
      )}
    </div>
  );
}
