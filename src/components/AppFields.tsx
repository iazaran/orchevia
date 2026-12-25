// The fields of an action in a business app: plain values, the lines of an
// invoice and the columns of a table (v1.2.0).
import { useId, useState } from 'react';
import type { AppField } from '../lib/business-apps';
import { appFieldProblem, fieldOfRows, rowsOfField } from '../lib/business-fields';
import type { Workflow } from '../lib/workflow';
import { BrowseButton } from './DirPicker';
import { InsertValue } from './InsertValue';

interface FieldProps {
  field: AppField;
  value: string;
  workflow: Workflow;
  nodeId: string;
  onChange: (value: string) => void;
}

/** Values of other steps are read when the step runs. */
const isOpen = (text: string): boolean => text.includes('{{');

const YES_NO = [
  { value: 'yes', label: 'Yes' },
  { value: 'no', label: 'No' },
];

/** What stands in an empty field, in words. */
const usual = (field: AppField): string =>
  (field.default ?? '') === '{today}'
    ? 'The day of the run'
    : ((field.choices ?? YES_NO).find((one) => one.value === field.default)?.label ??
      field.default ??
      '');

function PlainInput({
  field,
  value,
  onChange,
  onBlur,
  ...marks
}: Pick<FieldProps, 'field' | 'value' | 'onChange'> & {
  id?: string;
  onBlur?: () => void;
  'aria-label'?: string;
  'aria-describedby'?: string;
  'aria-invalid'?: boolean;
  'aria-required'?: boolean;
}): React.JSX.Element {
  const choices = field.type === 'yesNo' ? YES_NO : field.choices;
  const standard = usual(field);
  if (choices !== undefined && !isOpen(value)) {
    const known = choices.some((one) => one.value === value);
    return (
      <select
        {...marks}
        className="input"
        value={value}
        onBlur={onBlur}
        onChange={(e) => onChange(e.target.value)}
      >
        <option value="">{standard === '' ? 'Choose' : `As usual: ${standard}`}</option>
        {value !== '' && !known && <option value={value}>{value}</option>}
        {choices.map((one) => (
          <option key={one.value} value={one.value}>
            {one.label}
          </option>
        ))}
      </select>
    );
  }
  if (field.type === 'long')
    return (
      <textarea
        {...marks}
        className="textarea"
        rows={3}
        dir="auto"
        value={value}
        onBlur={onBlur}
        onChange={(e) => onChange(e.target.value)}
      />
    );
  const number = ['amount', 'number', 'percent', 'whole'].includes(field.type ?? '');
  return (
    <input
      {...marks}
      className="input"
      dir="auto"
      value={value}
      placeholder={standard === '' ? (field.example ?? '') : standard}
      inputMode={number ? 'decimal' : field.type === 'email' ? 'email' : undefined}
      autoComplete="off"
      onBlur={onBlur}
      onChange={(e) => onChange(e.target.value)}
    />
  );
}

export function AppFieldRow(props: FieldProps): React.JSX.Element {
  const { field } = props;
  if (field.type === 'lines') return <LinesField {...props} />;
  if (field.type === 'pairs') return <PairsField {...props} />;
  return <OneField {...props} />;
}

function OneField({
  field,
  value,
  workflow,
  nodeId,
  onChange,
}: FieldProps): React.JSX.Element {
  const id = useId();
  const [touched, setTouched] = useState(false);
  const problem =
    touched && value.trim() !== '' && !isOpen(value)
      ? appFieldProblem(field, value)
      : null;
  const choices = field.type === 'yesNo' || field.choices !== undefined;
  const optional = field.required !== true;
  const { help = '' } = field;
  const described = [
    ...(help === '' ? [] : [`${id}-help`]),
    ...(problem === null ? [] : [`${id}-problem`]),
  ].join(' ');
  return (
    <div className="field">
      <label className="field-label" htmlFor={id}>
        {field.label}
        {optional ? ' (optional)' : ''}
      </label>
      <div className="with-browse">
        <PlainInput
          id={id}
          field={field}
          value={value}
          {...(described !== '' && { 'aria-describedby': described })}
          aria-invalid={problem !== null}
          aria-required={!optional && (field.default ?? '') === ''}
          onBlur={() => setTouched(true)}
          onChange={onChange}
        />
        {(field.type === 'file' || field.type === 'folder') && (
          <BrowseButton
            pick={field.type}
            value={value}
            label={`Browse for ${field.label}`}
            onPicked={onChange}
          />
        )}
      </div>
      {help !== '' && (
        <span className="field-hint" id={`${id}-help`}>
          {help}
        </span>
      )}
      {problem !== null && (
        <span className="field-error" role="alert" id={`${id}-problem`}>
          {problem}
        </span>
      )}
      <InsertValue
        workflow={workflow}
        nodeId={nodeId}
        label={`Insert a result or input into ${field.label}…`}
        text={value}
        onPick={(picked) => onChange(choices ? picked : value + picked)}
      />
    </div>
  );
}

/** A whole list from an earlier step, in place of what is typed here. */
function FromStep({
  field,
  value,
  workflow,
  nodeId,
  own,
  onChange,
}: FieldProps & { /** What the other way is called. */ own: string }): React.JSX.Element {
  const id = useId();
  return (
    <div className="field">
      <label className="field-label" htmlFor={id}>
        {field.label}
      </label>
      <input
        id={id}
        className="input input-mono"
        value={value}
        spellCheck={false}
        aria-describedby={`${id}-help`}
        onChange={(e) => onChange(e.target.value)}
      />
      <span className="field-hint" id={`${id}-help`}>
        {field.columns === undefined
          ? 'A result with names, one for each column of the table.'
          : `A list from an earlier step. It needs these columns: ${field.columns
              .map((column) =>
                column.required === true ? column.label : `${column.label} (optional)`,
              )
              .join('; ')}.`}
      </span>
      <InsertValue
        workflow={workflow}
        nodeId={nodeId}
        label="Use another result or input…"
        text={value}
        onPick={onChange}
      />
      <button type="button" className="btn btn-inline" onClick={() => onChange('')}>
        {own}
      </button>
    </div>
  );
}

function LinesField(props: FieldProps): React.JSX.Element {
  const { field, value, workflow, nodeId, onChange } = props;
  const id = useId();
  const rows = rowsOfField(field, value);
  if (rows === null) return <FromStep {...props} own="Fill in the lines here instead" />;
  const columns = field.columns ?? [];
  const change = (at: number, name: string, text: string): void =>
    onChange(
      fieldOfRows(rows.map((row, i) => (i === at ? { ...row, [name]: text } : row))),
    );
  const empty = Object.values(rows.at(-1) ?? {}).every((text) => text === '');
  return (
    <fieldset className="field app-lines">
      <legend className="field-label">{field.label}</legend>
      {field.help !== undefined && <span className="field-hint">{field.help}</span>}
      {rows.map((row, at) => (
        <div
          className="app-line"
          role="group"
          aria-label={`Line ${String(at + 1)}`}
          // Lines have no name of their own, and they stay in their order.
          key={at}
        >
          {columns.map((column) => (
            <div key={column.name} className="app-cell">
              <label htmlFor={`${id}-${String(at)}-${column.name}`}>
                {column.label}
                {column.required === true ? '' : ' (optional)'}
              </label>
              <PlainInput
                id={`${id}-${String(at)}-${column.name}`}
                field={column}
                value={row[column.name] ?? ''}
                onChange={(text) => change(at, column.name, text)}
              />
              <InsertValue
                workflow={workflow}
                nodeId={nodeId}
                label={`Insert a result into ${column.label}…`}
                text={row[column.name] ?? ''}
                onPick={(picked) =>
                  change(at, column.name, (row[column.name] ?? '') + picked)
                }
              />
            </div>
          ))}
          {rows.length > 1 && (
            <button
              type="button"
              className="btn btn-ghost"
              onClick={() => onChange(fieldOfRows(rows.filter((_, i) => i !== at)))}
            >
              Remove line {at + 1}
            </button>
          )}
        </div>
      ))}
      <div className="app-line-buttons">
        <button
          type="button"
          className="btn"
          disabled={empty}
          onClick={() => onChange(fieldOfRows([...rows, {}]))}
        >
          Add a line
        </button>
        <InsertValue
          workflow={workflow}
          nodeId={nodeId}
          label="Take all lines from an earlier step…"
          text=""
          onPick={onChange}
        />
      </div>
    </fieldset>
  );
}

/** Columns that only the person knows, such as those of a table in Excel. */
function PairsField(props: FieldProps): React.JSX.Element {
  const { field, value, workflow, nodeId, onChange } = props;
  const read = (): { name: string; value: string }[] | null => {
    const rows = rowsOfField(field, value);
    const [row] = rows ?? [];
    if (rows?.length !== 1 || row === undefined) return null;
    const pairs = Object.entries(row).map(([name, text]) => ({ name, value: text }));
    return pairs.length === 0 ? [{ name: '', value: '' }] : pairs;
  };
  // A name that is being typed is no name of a column yet, so what the person
  // types stays here. A change from outside, such as an undo, is read again.
  const [state, setState] = useState(() => ({ seen: value, pairs: read() }));
  if (state.seen !== value) setState({ seen: value, pairs: read() });
  const { pairs } = state;
  if (pairs === null)
    return <FromStep {...props} own="Fill in the columns here instead" />;
  const keep = (next: { name: string; value: string }[]): void => {
    const row = Object.fromEntries(
      next
        .filter((one) => one.name.trim() !== '')
        .map((one) => [one.name.trim(), one.value]),
    );
    const seen = Object.keys(row).length === 0 ? '' : JSON.stringify(row);
    setState({ seen, pairs: next });
    onChange(seen);
  };
  const change = (at: number, patch: Partial<{ name: string; value: string }>): void =>
    keep(pairs.map((pair, i) => (i === at ? { ...pair, ...patch } : pair)));
  return (
    <fieldset className="field step-pairs">
      <legend className="field-label">{field.label}</legend>
      {field.help !== undefined && <span className="field-hint">{field.help}</span>}
      {pairs.map((pair, at) => (
        <div className="step-row" key={at}>
          <input
            className="input"
            dir="auto"
            aria-label={`Column ${String(at + 1)}`}
            placeholder="Name of the column"
            value={pair.name}
            onChange={(e) => change(at, { name: e.target.value })}
          />
          <input
            className="input"
            dir="auto"
            aria-label={`Value for ${pair.name || `column ${String(at + 1)}`}`}
            placeholder="Value"
            value={pair.value}
            onChange={(e) => change(at, { value: e.target.value })}
          />
          <InsertValue
            workflow={workflow}
            nodeId={nodeId}
            label={`Insert a result into ${pair.name || `column ${String(at + 1)}`}…`}
            text={pair.value}
            onPick={(picked) => change(at, { value: pair.value + picked })}
          />
          <button
            type="button"
            className="btn btn-ghost"
            aria-label={`Remove ${pair.name || `column ${String(at + 1)}`}`}
            onClick={() => keep(pairs.filter((_, i) => i !== at))}
          >
            Remove
          </button>
        </div>
      ))}
      <div className="app-line-buttons">
        <button
          type="button"
          className="btn"
          onClick={() => keep([...pairs, { name: '', value: '' }])}
        >
          Add a column
        </button>
        <InsertValue
          workflow={workflow}
          nodeId={nodeId}
          label="Take all values from an earlier step…"
          text=""
          onPick={onChange}
        />
      </div>
    </fieldset>
  );
}
