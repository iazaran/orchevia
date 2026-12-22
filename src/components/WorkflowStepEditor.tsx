// The settings of a step that runs another workflow, once or for each item of
// a list (v1.1.0).
import { useId } from 'react';
import { MAX_NESTED_ITEMS, nestedSaveProblem } from '../lib/nested';
import {
  NODE_KIND_META,
  type NodeConfig,
  type Workflow,
  type WorkflowInput,
  type WorkflowNode,
} from '../lib/workflow';
import { useAppStore } from '../store';

/** What the values of a step can use, with a name people know. */
function variables(
  workflow: Workflow,
  nodeId: string,
): { value: string; label: string }[] {
  return [
    ...(workflow.inputs ?? []).map((input) => ({
      value: `{{input.${input.name}}}`,
      label: `Input: ${input.label?.trim() || input.name}`,
    })),
    ...workflow.nodes
      .filter((n) => n.id !== nodeId && !['start', 'end', 'condition'].includes(n.type))
      .map((n) => ({
        value: `{{node.${n.id}.output}}`,
        label: `Result: ${n.label?.trim() || NODE_KIND_META[n.type].label}`,
      })),
  ];
}

export function WorkflowStepEditor({
  workflow,
  node,
  onChange,
}: {
  workflow: Workflow;
  node: WorkflowNode;
  onChange: (config: NodeConfig) => void;
}): React.JSX.Element {
  const workflows = useAppStore((s) => s.workflows);
  const selectWorkflow = useAppStore((s) => s.selectWorkflow);
  const id = useId();
  const { config } = node;
  const lookup = (key: string): Workflow | undefined =>
    workflows.find((w) => w.id === key)?.definition;
  const targetId = config.workflowId ?? '';
  const target = lookup(targetId);
  const values = config.workflowInputs ?? {};
  // A name such as `constructor` is on every object, so ask for its own value.
  const valueOf = (name: string): string =>
    Object.hasOwn(values, name) ? (values[name] ?? '') : '';
  const each = config.forEach !== undefined;
  const offered = variables(workflow, node.id);

  const choose = (next: string): void => {
    // Every value stays. One that the chosen workflow has no input for, such as
    // a draft that guessed the name, is shown below until the person moves it.
    const changed: NodeConfig = { ...config, workflowId: next };
    if (next === '') delete changed.workflowId;
    onChange(changed);
  };
  const setValue = (name: string, value: string): void => {
    const next = Object.fromEntries(
      Object.entries({ ...values, [name]: value }).filter(([, text]) => text !== ''),
    );
    const changed: NodeConfig = { ...config, workflowInputs: next };
    if (Object.keys(next).length === 0) delete changed.workflowInputs;
    onChange(changed);
  };
  const setEach = (on: boolean): void => {
    const changed: NodeConfig = { ...config, forEach: '' };
    if (!on) {
      delete changed.forEach;
      delete changed.onItemFailure;
    }
    onChange(changed);
  };
  // Choosing one of these would make a workflow run itself.
  const blocked = (key: string): boolean =>
    nestedSaveProblem(
      {
        ...workflow,
        nodes: workflow.nodes.map((n) =>
          n.id === node.id ? { ...n, config: { ...config, workflowId: key } } : n,
        ),
      },
      lookup,
    ) !== null;
  const inputs = target?.inputs ?? [];
  const extra = target
    ? Object.keys(values).filter((name) => !inputs.some((input) => input.name === name))
    : [];

  const field = (input: WorkflowInput): React.JSX.Element => {
    const fieldId = `${id}-${input.name}`;
    const fallback = (input.default ?? '').trim();
    const needed = input.required === true && fallback === '';
    const shared = {
      id: fieldId,
      value: valueOf(input.name),
      placeholder:
        fallback === ''
          ? needed
            ? 'Needs a value'
            : 'Optional'
          : `Default: ${fallback}`,
      onChange: (
        e: React.ChangeEvent<HTMLInputElement> | React.ChangeEvent<HTMLTextAreaElement>,
      ) => setValue(input.name, e.target.value),
    };
    return (
      <div className="field" key={input.name}>
        <label className="field-label" htmlFor={fieldId}>
          {input.label?.trim() || input.name}
          {needed ? ' (required)' : ''}
        </label>
        {input.multiline === true ? (
          <textarea className="textarea" rows={3} {...shared} />
        ) : (
          <input className="input" list={`${id}-values`} {...shared} />
        )}
        {(input.options ?? []).length > 0 && (
          <span className="field-hint">One of: {input.options?.join(', ')}</span>
        )}
      </div>
    );
  };

  return (
    <>
      <div className="field">
        <label className="field-label" htmlFor={`${id}-workflow`}>
          Workflow to run
        </label>
        <select
          id={`${id}-workflow`}
          className="input"
          value={targetId}
          onChange={(e) => choose(e.target.value)}
        >
          <option value="">Choose a workflow</option>
          {targetId !== '' && target === undefined && (
            <option value={targetId}>Not found. Choose another one</option>
          )}
          {workflows
            .filter((w) => w.id !== workflow.id)
            .map((w) => {
              const loops = w.id !== targetId && blocked(w.id);
              return (
                <option key={w.id} value={w.id} disabled={loops}>
                  {w.name}
                  {loops ? ' (runs this workflow, or too many levels)' : ''}
                </option>
              );
            })}
        </select>
        {target !== undefined && (
          <button
            type="button"
            className="btn btn-ghost btn-inline"
            style={{ marginTop: 6, alignSelf: 'flex-start' }}
            onClick={() => selectWorkflow(targetId)}
          >
            Open this workflow
          </button>
        )}
        <span className="field-hint">
          It runs as its own run, in its own folder. You find it in Runs, in this step. If
          it asks for an approval or an answer, this workflow waits. Usage limits of this
          workflow count its AI steps too.
        </span>
      </div>

      <div className="field">
        <label className="field-hint" style={{ display: 'flex', gap: 8 }}>
          <input
            type="checkbox"
            checked={each}
            onChange={(e) => setEach(e.target.checked)}
          />
          <span>Run once for each item of a list</span>
        </label>
      </div>
      {each && (
        <>
          <div className="field">
            <label className="field-label" htmlFor={`${id}-list`}>
              List
            </label>
            <textarea
              id={`${id}-list`}
              className="textarea"
              rows={2}
              placeholder="{{input.items}}"
              value={config.forEach}
              onChange={(e) => onChange({ ...config, forEach: e.target.value })}
            />
            {offered.length > 0 && (
              <select
                className="input"
                style={{ marginTop: 6 }}
                aria-label="Take the list from"
                value=""
                onChange={(e) => onChange({ ...config, forEach: e.target.value })}
              >
                <option value="">Take the list from…</option>
                {offered.map(({ value, label }) => (
                  <option key={value} value={value}>
                    {label}
                  </option>
                ))}
              </select>
            )}
            <span className="field-hint">
              A JSON list, or one item for each line. At most {MAX_NESTED_ITEMS} items,
              one after another. Use <code>{'{{item}}'}</code> and{' '}
              <code>{'{{itemIndex}}'}</code> (1, 2, 3…) in the values below.
            </span>
          </div>
          <div className="field">
            <label className="field-label" htmlFor={`${id}-failure`}>
              When an item fails
            </label>
            <select
              id={`${id}-failure`}
              className="input"
              value={config.onItemFailure ?? 'stop'}
              onChange={(e) => {
                const changed: NodeConfig = { ...config, onItemFailure: 'continue' };
                if (e.target.value !== 'continue') delete changed.onItemFailure;
                onChange(changed);
              }}
            >
              <option value="stop">Stop. This step fails</option>
              <option value="continue">Go on, and report which items failed</option>
            </select>
          </div>
        </>
      )}

      {target !== undefined && (
        <>
          <p className="field-hint">
            {inputs.length === 0
              ? `“${target.name}” has no inputs, so it needs no values.`
              : `Values for the inputs of “${target.name}”:`}
          </p>
          {inputs.map(field)}
          {extra.map((name) => (
            <div className="field" key={name}>
              <span className="field-hint">
                “{target.name}” has no input “{name}”. Its value is{' '}
                <code style={{ overflowWrap: 'anywhere' }}>{valueOf(name)}</code>. Copy it
                to the right input if you need it.{' '}
                <button
                  type="button"
                  className="btn btn-ghost btn-inline"
                  onClick={() => setValue(name, '')}
                >
                  Remove this value
                </button>
              </span>
            </div>
          ))}
          {inputs.length > 0 && (
            <span className="field-hint">
              Type a value, or pick a result of an earlier step from the suggestions.
            </span>
          )}
          <datalist id={`${id}-values`}>
            {each && <option value="{{item}}">The item</option>}
            {each && <option value="{{itemIndex}}">The number of the item</option>}
            {offered.map(({ value, label }) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </datalist>
        </>
      )}
      <span className="field-hint">
        Later steps read the result as <code>{`{{node.${node.id}.output}}`}</code>
        {each ? ', a JSON list with the item, its status and its output or error.' : '.'}
      </span>
    </>
  );
}
