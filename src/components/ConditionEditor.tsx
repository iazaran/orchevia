// The form of a condition, as a sentence that a person reads (v1.2.0).
import { useId, useState } from 'react';
import {
  comparedValue,
  parseCondition,
  renderCondition,
  type ConditionClause,
  type ConditionConfig,
} from '../lib/conditions';
import { errorMessage } from '../lib/errors';
import { shown, t } from '../lib/language';
import {
  comesLater,
  PLAIN_OPS,
  VERDICTS,
  conditionValues,
  plainOp,
  usualAnswers,
  valueName,
  withPlainOp,
  type PlainOp,
} from '../lib/plain-condition';
import type { Workflow } from '../lib/workflow';
import { useAppStore } from '../store';
import { CloseButton } from './CloseButton';

const textOf = (condition: ConditionConfig): string => {
  try {
    return renderCondition(condition);
  } catch {
    return '';
  }
};

/** The same check with another text on the right. Who writes `{{input.closes}}`
 * there means the answer, and can still say that the text itself is meant. */
const withRight = (clause: ConditionClause, right: string): ConditionClause => {
  const next: ConditionClause = { ...clause, right, variable: true };
  if (comparedValue(right) === null) delete next.variable;
  return next;
};

export function ConditionEditor({
  workflow,
  nodeId,
}: {
  workflow: Workflow;
  nodeId: string;
}): React.JSX.Element {
  const id = useId();
  const updateActiveWorkflow = useAppStore((s) => s.updateActiveWorkflow);
  // “is exactly” with nothing typed yet is stored like “is empty”. Until the
  // person types, the form keeps the words that were chosen.
  const [chosen, setChosen] = useState<{
    index: number;
    op: PlainOp;
    /** How it is stored. Undo or another device can bring back another one. */
    stored: ConditionClause['op'];
  } | null>(null);
  const [text, setText] = useState<{
    condition: string;
    typed: string;
    error: string | null;
    /** A half-typed text is no error yet: it shows once the field is left. */
    left: boolean;
  } | null>(null);
  const node = workflow.nodes.find((n) => n.id === nodeId);
  if (node === undefined) return <></>;
  const condition = node.config.condition ?? { logic: 'or' as const, clauses: [] };
  const groups = conditionValues(workflow, nodeId);
  const comparesNumbers = condition.clauses.some((clause) =>
    ['greater', 'greaterOrEqual', 'less', 'lessOrEqual'].includes(plainOp(clause)),
  );

  const save = (next: ConditionConfig): void => {
    updateActiveWorkflow({
      ...workflow,
      nodes: workflow.nodes.map((n) =>
        n.id === nodeId ? { ...n, config: { ...n.config, condition: next } } : n,
      ),
    });
  };
  const change = (index: number, clause: ConditionClause): void => {
    save({
      ...condition,
      clauses: condition.clauses.map((old, i) => (i === index ? clause : old)),
    });
  };
  // What was typed as text counts only while it still belongs to this condition.
  const typed = text?.condition === JSON.stringify(condition) ? text : null;
  const problem = typed?.left === true ? typed.error : null;

  return (
    <>
      <div className="field" role="group" aria-labelledby={`${id}-title`}>
        <span className="field-label" id={`${id}-title`}>
          The answer is yes when
        </span>
        {condition.clauses.map((clause, index) => {
          const op =
            chosen?.index === index && clause.right === '' && clause.op === chosen.stored
              ? chosen.op
              : plainOp(clause);
          const which = condition.clauses.length > 1 ? ` ${String(index + 1)}` : '';
          const answers = usualAnswers(clause.left);
          const named = comparedValue(clause.right);
          const known = groups.some((group) =>
            group.values.some(({ value }) => value === clause.left),
          );
          return (
            <div key={index} className="clause">
              {index > 0 && (
                <select
                  className="input clause-logic"
                  aria-label={`Check${which}: “and” needs both, “or” needs only one of them`}
                  value={condition.logic}
                  onChange={(e) =>
                    save({ ...condition, logic: e.target.value === 'or' ? 'or' : 'and' })
                  }
                >
                  <option value="and">and</option>
                  <option value="or">or</option>
                </select>
              )}
              <div className="clause-value">
                <select
                  className="input"
                  aria-label={`What to look at${which}`}
                  value={clause.left}
                  onChange={(e) => change(index, { ...clause, left: e.target.value })}
                >
                  {clause.left === '' && <option value="">Choose what to look at</option>}
                  {clause.left !== '' && !known && (
                    <option value={clause.left}>
                      {valueName(workflow, clause.left)}
                    </option>
                  )}
                  {groups.map((group) => (
                    <optgroup key={group.title} label={group.title}>
                      {group.values.map(({ value, label }) => (
                        <option key={value} value={value}>
                          {label}
                        </option>
                      ))}
                    </optgroup>
                  ))}
                </select>
                {condition.clauses.length > 1 && (
                  <CloseButton
                    variant="ghost"
                    label={`Remove check${which}`}
                    title="Remove this check"
                    onClose={() => {
                      setChosen(null);
                      save({
                        ...condition,
                        clauses: condition.clauses.filter((_, i) => i !== index),
                      });
                    }}
                  />
                )}
              </div>
              <select
                className="input"
                aria-label={`How to compare${which}`}
                value={op}
                onChange={(e) => {
                  const next = e.target.value as PlainOp;
                  const changed = withPlainOp(clause, next);
                  setChosen({ index, op: next, stored: changed.op });
                  change(index, changed);
                }}
              >
                {PLAIN_OPS.map((one) => (
                  <option key={one.value} value={one.value}>
                    {one.label}
                  </option>
                ))}
              </select>
              {comesLater(workflow, nodeId, clause.left) && (
                <span className="field-hint" role="note">
                  That step does not come before this one, so there may be no result yet.
                </span>
              )}
              {op === 'verdictIs' ? (
                <>
                  <select
                    className="input"
                    aria-label={`Answer${which}`}
                    aria-describedby={`${id}-verdict-${String(index)}`}
                    value={clause.right}
                    onChange={(e) => change(index, { ...clause, right: e.target.value })}
                  >
                    {VERDICTS.map(({ value, label }) => (
                      <option key={value} value={value}>
                        {label}
                      </option>
                    ))}
                    {!VERDICTS.some(({ value }) => value === clause.right) && (
                      <option value={clause.right}>{clause.right}</option>
                    )}
                  </select>
                  <span className="field-hint" id={`${id}-verdict-${String(index)}`}>
                    Ask the AI step to reply with only PASS or FAIL. Any other reply stops
                    this step, so that a wrong answer never picks a way.
                  </span>
                </>
              ) : (
                op !== 'isEmpty' &&
                op !== 'isNotEmpty' && (
                  <>
                    <input
                      className="input"
                      aria-label={`Text or number${which}`}
                      placeholder={answers[0] ?? 'A word or a number'}
                      list={
                        answers.length > 0 ? `${id}-usual-${String(index)}` : undefined
                      }
                      value={clause.right}
                      onChange={(e) => change(index, withRight(clause, e.target.value))}
                    />
                    {(named !== null || clause.variable === true) && (
                      <label className="check-row">
                        <input
                          type="checkbox"
                          checked={clause.variable === true}
                          onChange={(e) => {
                            const next: ConditionClause = { ...clause, variable: true };
                            if (!e.target.checked) delete next.variable;
                            change(index, next);
                          }}
                        />
                        <span>
                          {t('Take the value of {0} here, not these words', [
                            shown(valueName(workflow, named ?? clause.right)),
                          ])}
                        </span>
                      </label>
                    )}
                    {answers.length > 0 && (
                      <datalist id={`${id}-usual-${String(index)}`}>
                        {answers.map((answer) => (
                          <option key={answer} value={answer} />
                        ))}
                      </datalist>
                    )}
                  </>
                )
              )}
            </div>
          );
        })}
        <button
          type="button"
          className="btn btn-ghost clause-add"
          onClick={() => {
            setChosen(null);
            save({
              ...condition,
              clauses: [
                ...condition.clauses,
                {
                  left: condition.clauses.at(-1)?.left ?? '',
                  op: 'contains',
                  right: '',
                },
              ],
            });
          }}
        >
          + Check something else too
        </button>
        <span className="field-hint">
          Yes goes on along <strong>yes</strong>, everything else along{' '}
          <strong>no</strong>. Upper and lower case count.
          {comparesNumbers &&
            ' “More than” and “less than” need two numbers: with a text, this step fails.'}
        </span>
      </div>
      <details className="more-settings">
        <summary>Write it as text</summary>
        <label className="field-label" htmlFor={`${id}-text`}>
          Condition as text
        </label>
        <textarea
          id={`${id}-text`}
          className="textarea"
          rows={2}
          value={typed?.typed ?? textOf(condition)}
          aria-invalid={problem !== null}
          aria-describedby={problem === null ? undefined : `${id}-problem`}
          onBlur={() => setText((now) => (now === null ? null : { ...now, left: true }))}
          onChange={(e) => {
            const value = e.target.value;
            setChosen(null);
            try {
              const next = parseCondition(value);
              setText({
                condition: JSON.stringify(next),
                typed: value,
                error: null,
                left: false,
              });
              save(next);
            } catch (error) {
              setText({
                condition: JSON.stringify(condition),
                typed: value,
                error: errorMessage(error),
                left: false,
              });
            }
          }}
        />
        {problem !== null && (
          <p className="form-error" role="alert" id={`${id}-problem`}>
            {problem}
          </p>
        )}
        <span className="field-hint">
          For example{' '}
          <code>{'node.review.severity == P0 or input.kind contains "new"'}</code>
        </span>
      </details>
    </>
  );
}
