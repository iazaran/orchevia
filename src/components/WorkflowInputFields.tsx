import { useId, useState, type Dispatch, type SetStateAction } from 'react';
import {
  inputInWords,
  inputPathKind,
  normalizePathInput,
  type Workflow,
  type WorkflowInput,
} from '../lib/workflow';
import { chosenFileProblem } from '../lib/picked-names';
import { isOwnId } from '../lib/watch-use';
import { useAppStore } from '../store';
import { BrowseButton } from './DirPicker';
import { FilesField } from './FilesField';

/** The same text, choice and path controls for Start run and automations.
 * Automations pass sparse overrides and reset by removing the key. */
export function WorkflowInputFields({
  fields,
  workflow,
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
  /** What reads the files that are chosen here. */
  workflow: Pick<Workflow, 'nodes' | 'defaults'>;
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
  const profiles = useAppStore((s) => s.profiles);
  const appDefault = useAppStore((s) => s.agentPermissionDefault);
  const refuse = (path: string): string | null =>
    chosenFileProblem(path, workflow, profiles, appDefault);
  return (
    <>
      {fields.map((input) => {
        const ownName = input.label ?? input.name;
        if (Object.hasOwn(trigger, input.name)) {
          return (
            <p className="field-hint" key={input.name} dir="auto">
              {ownName}
              {input.required ? ' (required)' : ''} · comes from what starts it
            </p>
          );
        }
        const overridden = Object.hasOwn(inputs, input.name);
        const value = (overridden ? inputs[input.name] : input.default) ?? '';
        if (value === '' && isOwnId(input)) return null;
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
        const described: { 'aria-describedby'?: string } =
          input.description !== undefined && input.description.trim() !== ''
            ? { 'aria-describedby': hintId }
            : {};
        return (
          <div className="field" key={input.name}>
            <div className="field-label-row">
              <label className="field-label own-words" htmlFor={id} dir="auto">
                {ownName}
                {input.required ? ' (required)' : ''}
              </label>
              {onReset !== undefined && overridden && (
                <button
                  type="button"
                  className="btn btn-ghost btn-inline"
                  aria-label={`Use the usual answer for ${ownName}`}
                  onClick={() => {
                    document.getElementById(id)?.focus({ preventScroll: true });
                    onReset(input.name);
                  }}
                >
                  Use the usual answer
                </button>
              )}
              {!sources &&
                options.length === 0 &&
                input.multiline !== true &&
                pathKind === null && (
                  <button
                    className="btn btn-ghost btn-inline"
                    aria-expanded={isExpanded}
                    aria-label={`${isExpanded ? 'Less' : 'More'} room for ${ownName}`}
                    disabled={busy}
                    onClick={() => {
                      setExpanded((current) => ({
                        ...current,
                        [input.name]: !isExpanded,
                      }));
                    }}
                  >
                    {isExpanded ? 'Less room' : 'More room'}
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
                {input.required !== true && <option value="">{'None'}</option>}
                {value.trim() !== '' &&
                  !options.some((o) => o.trim() === value.trim()) && (
                    <option value={value} disabled={!!sources} dir="auto">
                      {sources
                        ? 'Unavailable workflow · clear or select another'
                        : value + ' (not one of the choices)'}
                    </option>
                  )}
                {options.map((option, index) => (
                  <option key={option} value={option.trim()} dir="auto">
                    {sources?.[index]?.name ?? option.trim()}
                  </option>
                ))}
              </select>
            ) : pathKind === 'files' ? (
              <FilesField
                id={id}
                label={ownName}
                value={value}
                disabled={busy}
                describedBy={described['aria-describedby']}
                refuse={refuse}
                onChange={(next) => setInput(input.name, next)}
              />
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
                  label={`Browse for ${ownName}`}
                  refuse={refuse}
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
                <span
                  className="field-hint input-default"
                  title={input.default}
                  dir="auto"
                >
                  {overridden ? 'Usual answer' : 'This is the usual answer'}:{' '}
                  {inputInWords(input.default)}
                </span>
              )}
            {input.description !== undefined && input.description.trim() !== '' && (
              <span className="field-hint" id={hintId} dir="auto">
                {input.description}
              </span>
            )}
          </div>
        );
      })}
    </>
  );
}
