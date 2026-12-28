import { useId } from 'react';
import { aiRulesProblems } from '../lib/ai-rules';
import { setWorkflowAiRules, type Workflow, type WorkflowNode } from '../lib/workflow';
import { InsertValue } from './InsertValue';
import { Notice } from './Notice';
import { ValueText } from './ValueText';
import './AiRules.css';

/** What every AI step of a workflow keeps to (v1.3.0), in its settings. */
export function AiRulesField({
  workflow,
  onChange,
}: {
  workflow: Workflow;
  onChange: (workflow: Workflow) => void;
}): React.JSX.Element | null {
  const id = useId();
  const rules = workflow.defaults?.aiRules ?? '';
  // Without an AI step nobody would read them.
  if (rules === '' && !workflow.nodes.some(({ type }) => type === 'agent')) return null;
  const problems = aiRulesProblems(workflow);
  const save = (text: string): void => onChange(setWorkflowAiRules(workflow, text));
  // No step has a result before the first one.
  const start = { ...workflow, nodes: [] };
  return (
    <div className="field">
      <label className="field-label" htmlFor={id}>
        Rules for every AI step (optional)
      </label>
      <ValueText
        workflow={start}
        nodeId=""
        id={id}
        rows={4}
        placeholder="For example: Write short sentences. Never promise a date. Do not change files that the task does not name."
        value={rules}
        aria-invalid={problems.length > 0}
        aria-describedby={`${id}-hint`}
        onChange={save}
      />
      <InsertValue
        workflow={start}
        nodeId=""
        label="Insert an answer or the date…"
        text={rules}
        onPick={(value) =>
          save(`${rules}${rules === '' || /\s$/.test(rules) ? '' : ' '}${value}`)
        }
      />
      <span id={`${id}-hint`} className="field-hint">
        Each AI of this workflow reads them before its task, so you write them only once.
        A step can do without them.
      </span>
      {problems.map((problem) => (
        <Notice key={problem} variant="error" inline>
          {problem}
        </Notice>
      ))}
    </div>
  );
}

/** In an AI step: that the rules come first, to read them or leave them out. */
export function StepAiRules({
  workflow,
  node,
  onSkip,
  onOpen,
}: {
  workflow: Workflow;
  node: WorkflowNode;
  onSkip: (skip: boolean) => void;
  /** Show the settings of the workflow, where the rules are changed. */
  onOpen: () => void;
}): React.JSX.Element | null {
  const rules = (workflow.defaults?.aiRules ?? '').trim();
  const skips = node.config.skipAiRules === true;
  // Without rules a choice from before says nothing, and can be taken back.
  if (rules === '' && !skips) return null;
  return (
    <details className="ai-rules">
      <summary>
        {skips
          ? 'This step does without the rules of this workflow.'
          : 'The rules of this workflow come first.'}
      </summary>
      {rules !== '' && (
        <>
          <p className="ai-rules-text" dir="auto" translate="no">
            {rules}
          </p>
          <button type="button" className="btn btn-ghost" onClick={onOpen}>
            Change the rules for all AI steps
          </button>
        </>
      )}
      <label className="check-row">
        <input
          type="checkbox"
          checked={skips}
          onChange={(e) => onSkip(e.target.checked)}
        />
        Leave the rules out in this step
      </label>
    </details>
  );
}
