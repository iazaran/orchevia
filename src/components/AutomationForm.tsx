// What the forms of schedules and watchers share: the inputs of the workflow,
// and what the workflows below may do.
import { useEffect, useState } from 'react';
import { getBackend } from '../lib/backend';
import { errorMessage } from '../lib/errors';
import { nestedSteps } from '../lib/nested';
import {
  RISK_LABELS,
  automationTriggerInputs,
  type RiskCategory,
  type Schedule,
  type Watcher,
} from '../lib/scheduler';
import { isMotif, type Workflow } from '../lib/workflow';
import { Notice } from './Notice';
import { WorkflowInputFields } from './WorkflowInputFields';

export function AutomationInputs({
  form,
  workflow,
  onChange,
}: {
  form: Schedule | Watcher;
  workflow: Workflow;
  onChange: (inputs: Record<string, string>) => void;
}): React.JSX.Element | null {
  const [picked, setPicked] = useState<Record<string, string>>({});
  if (!workflow.inputs?.length) return null;
  const trigger = automationTriggerInputs(workflow, form);
  return (
    <section className="automation-inputs" aria-label="Workflow inputs">
      <h4>What the workflow asks for</h4>
      {workflow.inputs.some((input) => !Object.hasOwn(trigger, input.name)) && (
        <p className="field-hint">
          Used at every start. Saved as plain text on this computer, so do not type
          passwords here.
        </p>
      )}
      <WorkflowInputFields
        workflow={workflow}
        historyFor={isMotif(workflow) ? workflow.id : undefined}
        fields={workflow.inputs}
        inputs={form.inputs ?? {}}
        trigger={trigger}
        picked={picked}
        setPicked={setPicked}
        setInput={(name, value) => onChange({ ...form.inputs, [name]: value })}
        onReset={(name) => {
          onChange(
            Object.fromEntries(
              Object.entries(form.inputs ?? {}).filter(([key]) => key !== name),
            ),
          );
        }}
      />
    </section>
  );
}

/** Drop defaults, removed fields and values now owned by a different trigger. */
export function withOverrides<T extends Schedule | Watcher>(
  form: T,
  workflow: Workflow | undefined,
): T {
  if (workflow === undefined || form.inputs === undefined) return form;
  const trigger = automationTriggerInputs(workflow, form);
  const editable = new Set(
    (workflow.inputs ?? [])
      .filter((field) => !Object.hasOwn(trigger, field.name))
      .map((field) => field.name),
  );
  const saved = { ...form };
  saved.inputs = Object.fromEntries(
    Object.entries(form.inputs).filter(([name]) => editable.has(name)),
  );
  if (!Object.keys(saved.inputs).length) delete saved.inputs;
  return saved;
}

/** What a workflow with steps that run others may do, for the person to approve
 * by saving. Those workflows change in their own editor; the automation stops
 * when one of them needs more than what was approved here. */
export function useNestedRisks(workflow: Workflow | undefined): {
  /** Undefined without such steps. */
  risks: RiskCategory[] | undefined;
  /** Still reading them, or they could not be read: nothing to approve yet. */
  waiting: boolean;
  notice: React.JSX.Element | null;
} {
  const nested = workflow !== undefined && nestedSteps(workflow).length > 0;
  const [found, setFound] = useState<{
    workflow: Workflow;
    risks: RiskCategory[] | string;
  } | null>(null);
  useEffect(() => {
    if (!nested) return;
    let active = true;
    getBackend()
      .workflowRisks(workflow)
      .then((risks) => {
        if (active) setFound({ workflow, risks });
      })
      .catch((err: unknown) => {
        if (active) setFound({ workflow, risks: errorMessage(err) });
      });
    return () => {
      active = false;
    };
  }, [workflow, nested]);
  if (!nested) return { risks: undefined, waiting: false, notice: null };
  const risks = found?.workflow === workflow ? found.risks : null;
  if (risks === null || typeof risks === 'string')
    return {
      risks: undefined,
      waiting: true,
      notice: (
        <Notice inline variant={risks === null ? 'info' : 'error'}>
          {risks ?? 'Checking what the workflows it runs may do…'}
        </Notice>
      ),
    };
  return {
    risks,
    waiting: false,
    notice: (
      <Notice inline>
        This workflow runs other workflows. Together they can do this:{' '}
        <strong>{risks.map((risk) => RISK_LABELS[risk]).join(' · ') || 'nothing'}</strong>
        . Saving allows it. If one of them is changed later and needs more, nothing starts
        until you save here again.
      </Notice>
    ),
  };
}

/** The form with what the person approved, or without it when nothing needs it. */
export function withApproval<T extends Schedule | Watcher>(
  form: T,
  risks: RiskCategory[] | undefined,
): T {
  const { approvedRisks: _old, ...rest } = form;
  return (risks === undefined ? rest : { ...rest, approvedRisks: risks }) as T;
}
