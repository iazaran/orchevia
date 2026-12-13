import { useId, useState, type Dispatch, type SetStateAction } from 'react';
import { inputPathKind, normalizePathInput, type WorkflowInput } from '../lib/workflow';
import { useAppStore } from '../store';
import { BrowseButton } from './DirPicker';

/** The same text, choice and path controls for Start run and automations.
 * Automations pass sparse overrides and reset by removing the key. */
export function WorkflowInputFields({
  fields,
  historyFor,
  inputs,
  setInput,
  picked,
  setPicked,
  busy = false,
  onReset,
  trigger = {},
}: {
  fields: WorkflowInput[];
  historyFor?: string | undefined;
  inputs: Record<string, string>;
  setInput: (name: string, value: string) => void;
  picked: Record<string, string>;
  setPicked: Dispatch<SetStateAction<Record<string, string>>>;
  busy?: boolean;
  onReset?: (name: string) => void;
  trigger?: Record<string, string | undefined>;
}): React.JSX.Element {
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const prefix = useId();
  const workflows = useAppStore((s) => s.workflows);
  return (
    <>
      {fields.map((input) => {
        const label = input.label ?? input.name;
        if (Object.hasOwn(trigger, input.name)) {
          return (
            <p className="field-hint" key={input.name}>
              {label}
              {input.required ? ' (required)' : ''} · Supplied by the trigger
            </p>
          );
        }
        const overridden = Object.hasOwn(inputs, input.name);
        const value = (overridden ? inputs[input.name] : input.default) ?? '';
        const id = `${prefix}-input-${input.name}`;
        const hintId = `${id}-hint`;
        const sources =
          historyFor && input.name === 'motifWorkflow' && !input.options?.length
            ? workflows.filter((w) => w.id !== historyFor)
            : undefined;
        const options = sources?.map((w) => w.id) ?? input.options ?? [];
        const pathKind = inputPathKind(input);
        const isExpanded =
          pathKind === null &&
          (input.multiline === true ||
            expanded[input.name] === true ||
            value.length > 80);
        const described =
          input.description !== undefined && input.description.trim() !== ''
            ? { 'aria-describedby': hintId }
            : {};
        return (
          <div className="field" key={input.name}>
            <div className="field-label-row">
              <label className="field-label" htmlFor={id}>
                {input.label ?? input.name}
                {input.required ? ' (required)' : ''}
              </label>
              {onReset !== undefined && overridden && (
                <button
                  type="button"
                  className="btn btn-ghost btn-inline"
                  aria-label={`Reset ${label} to workflow default`}
                  onClick={() => {
                    document.getElementById(id)?.focus({ preventScroll: true });
                    onReset(input.name);
                  }}
                >
                  Reset to default
                </button>
              )}
              {!sources &&
                options.length === 0 &&
                input.multiline !== true &&
                pathKind === null && (
                  <button
                    className="btn btn-ghost btn-inline"
                    aria-expanded={isExpanded}
                    aria-label={`${isExpanded ? 'Collapse' : 'Expand'} ${input.label ?? input.name}`}
                    disabled={busy}
                    title={
                      isExpanded ? 'Collapse to a single line' : 'Expand for long text'
                    }
                    onClick={() => {
                      setExpanded((current) => ({
                        ...current,
                        [input.name]: !isExpanded,
                      }));
                    }}
                  >
                    {isExpanded ? 'Collapse ▲' : 'Expand ▼'}
                  </button>
                )}
            </div>
            {sources || options.length > 0 ? (
              <select
                id={id}
                className="input"
                // A padded default shows as the choice it names.
                value={
                  value.trim() === ''
                    ? ''
                    : (options.find((o) => o.trim() === value.trim())?.trim() ?? value)
                }
                disabled={busy}
                onChange={(e) => setInput(input.name, e.target.value)}
                {...described}
              >
                {value.trim() === '' && input.required === true && (
                  <option value="" disabled>
                    Choose…
                  </option>
                )}
                {input.required !== true && (
                  <option value="">{sources ? 'Skip workflow history' : '(none)'}</option>
                )}
                {value.trim() !== '' &&
                  !options.some((o) => o.trim() === value.trim()) && (
                    <option value={value} disabled={!!sources}>
                      {sources
                        ? 'Unavailable workflow · clear or select another'
                        : value + ' (not a choice)'}
                    </option>
                  )}
                {options.map((option, index) => (
                  <option key={option} value={option.trim()}>
                    {sources?.[index]?.name ?? option.trim()}
                  </option>
                ))}
              </select>
            ) : pathKind !== null ? (
              <div className="path-input-row">
                <input
                  id={id}
                  className="input"
                  value={value}
                  placeholder={
                    input.default !== undefined && input.default.trim() !== ''
                      ? input.default
                      : `Full path to the ${pathKind}`
                  }
                  disabled={busy}
                  spellCheck={false}
                  onChange={(e) => setInput(input.name, e.target.value)}
                  onBlur={() => {
                    // A pasted file manager URI or quoted path becomes the path.
                    // Focusing a default must never turn it into a saved override.
                    if (!overridden || picked[input.name] === value) return;
                    const clean = normalizePathInput(value);
                    if (clean === value) return;
                    // Cleaned once: Start sends it as it now reads.
                    setPicked((current) => ({ ...current, [input.name]: clean }));
                    setInput(input.name, clean);
                  }}
                  {...described}
                />
                <BrowseButton
                  pick={pathKind}
                  value={value}
                  disabled={busy}
                  label={`Browse for ${input.label ?? input.name}`}
                  onPicked={(path) => {
                    setPicked((current) => ({ ...current, [input.name]: path }));
                    setInput(input.name, path);
                  }}
                />
              </div>
            ) : isExpanded ? (
              <textarea
                id={id}
                className="textarea"
                rows={input.multiline === true ? 6 : 4}
                value={value}
                placeholder={input.default ?? ''}
                disabled={busy}
                onChange={(e) => setInput(input.name, e.target.value)}
                {...described}
              />
            ) : (
              <input
                id={id}
                className="input"
                value={value}
                placeholder={input.default ?? ''}
                disabled={busy}
                onChange={(e) => setInput(input.name, e.target.value)}
                {...described}
              />
            )}
            {onReset !== undefined &&
              input.default !== undefined &&
              input.default !== '' && (
                <span className="field-hint input-default" title={input.default}>
                  {overridden ? 'Workflow default' : 'Using workflow default'} ·{' '}
                  {input.default}
                </span>
              )}
            {input.description !== undefined && input.description.trim() !== '' && (
              <span className="field-hint" id={hintId}>
                {input.description}
              </span>
            )}
          </div>
        );
      })}
    </>
  );
}
