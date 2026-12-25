// The form of one action of an online service, in place of the technical
// fields of a web request (v1.2.0).
import { useCallback, useEffect, useId, useState } from 'react';
import { getBackend } from '../lib/backend';
import { errorMessage } from '../lib/errors';
import {
  fieldKey,
  fieldProblem,
  formFields,
  isOfInvoice,
  requestOf,
  valuesOf,
  type ActionForm,
  type FormValues,
  type Service,
  type ServiceField,
} from '../lib/services';
import type { ServiceRef, WebRequest } from '../lib/web-request';
import type { Workflow } from '../lib/workflow';
import { InsertValue } from './InsertValue';
import { PlaceFinder } from './PlaceFinder';
import { Notice } from './Notice';

const hostOf = (address: string): string =>
  address.replace(/^https?:\/\//i, '').split(/[/?#]/)[0] ?? '';

export function ServiceForm({
  workflow,
  nodeId,
  request,
  from,
  onChange,
  onFind,
  onPlain,
  children,
}: {
  workflow: Workflow;
  nodeId: string;
  request: WebRequest;
  from: ServiceRef;
  onChange: (request: WebRequest) => void;
  /** Choose another action. */
  onFind: () => void;
  /** Show the technical fields instead. */
  onPlain: () => void;
  /** The sign-in fields. The service is known once its description is read. */
  children: (service: Service | null) => React.ReactNode;
}): React.JSX.Element {
  const [form, setForm] = useState<ActionForm | null>(null);
  const [state, setState] = useState<{ seen: string; values: FormValues | null }>({
    seen: '',
    values: null,
  });
  const [unread, setUnread] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { source, action } = from;
  const read = useCallback(
    (asked: boolean): Promise<void> =>
      getBackend()
        .serviceAction(source, action, asked)
        .then((got) => {
          setError(null);
          setUnread(got === null);
          setForm(got);
        })
        .catch((err: unknown) => {
          setError(errorMessage(err));
        }),
    [source, action],
  );
  useEffect(() => {
    void read(false);
  }, [read]);

  // What the person types stays in the fields. When the request changes in
  // another way, such as an undo, the fields show the request again.
  const now = JSON.stringify(request);
  if (form !== null && state.seen !== now)
    setState({ seen: now, values: valuesOf(form, request) });
  const changed = form !== null && state.seen === now && state.values === null;

  const all = form !== null && state.values !== null ? formFields(form) : [];
  // Nobody has to look at what the e-invoice fills in by itself.
  const filled = all.filter(
    (field) => isOfInvoice(field) && state.values?.[fieldKey(field)] === field.preset,
  );
  const fields = all.filter((field) => !filled.includes(field));
  const first = fields.filter((field) => field.required);
  const more = fields.filter((field) => !field.required);
  const latitude = first.find((field) => field.path[0] === 'latitude');
  const longitude = first.find((field) => field.path[0] === 'longitude');
  const fill = (changes: FormValues): void => {
    if (form === null) return;
    const values = { ...state.values, ...changes };
    const next = requestOf(form, values, request);
    setState({ seen: JSON.stringify(next), values });
    onChange(next);
  };
  const row = (field: ServiceField): React.JSX.Element => (
    <FieldRow
      key={fieldKey(field)}
      field={field}
      value={state.values?.[fieldKey(field)] ?? ''}
      workflow={workflow}
      nodeId={nodeId}
      onChange={(value) => fill({ [fieldKey(field)]: value })}
    />
  );

  return (
    <>
      <div className="service-head">
        <div>
          <strong>{from.name}</strong>
          <span className="field-hint">{from.service}</span>
        </div>
        <button type="button" className="btn btn-inline" onClick={onFind}>
          Change
        </button>
      </div>
      {form?.action.about ? <p className="field-hint">{form.action.about}</p> : null}
      {error !== null && (
        <Notice inline variant="error">
          {error} The step still works as it is saved.
        </Notice>
      )}
      {unread && (
        <Notice inline variant="info">
          The form of this step is described at {hostOf(source)}. This computer has not
          read it yet. The step works without it.{' '}
          <button
            type="button"
            className="btn btn-inline"
            onClick={() => {
              void read(true);
            }}
          >
            Read it now
          </button>
        </Notice>
      )}
      {changed && (
        <Notice inline variant="warn">
          The service describes this action in another way now, so its form cannot show
          what is saved. The step still works as it is. Press Change to choose the action
          again, or show the technical request to edit it.
        </Notice>
      )}
      {form === null && error === null && !unread && (
        <p className="field-hint">One moment…</p>
      )}
      {latitude !== undefined && longitude !== undefined && (
        <PlaceFinder
          onPick={(place) =>
            fill({
              [fieldKey(latitude)]: place.latitude,
              [fieldKey(longitude)]: place.longitude,
            })
          }
        />
      )}
      {first.map(row)}
      {filled.length > 0 && (
        <p className="field-hint">
          Filled in from the e-invoice: {filled.map((field) => field.label).join(', ')}.
        </p>
      )}
      {children(form?.service ?? null)}
      {more.length > 0 && (
        <details className="step-more">
          <summary>
            {first.length > 0 ? 'More you can fill in' : 'What you can fill in'} (
            {more.length})
          </summary>
          {more.map(row)}
        </details>
      )}
      <button type="button" className="btn btn-ghost btn-inline" onClick={onPlain}>
        Show the technical request
      </button>
    </>
  );
}

function FieldRow({
  field,
  value,
  workflow,
  nodeId,
  onChange,
}: {
  field: ServiceField;
  value: string;
  workflow: Workflow;
  nodeId: string;
  onChange: (value: string) => void;
}): React.JSX.Element {
  const id = useId();
  const [touched, setTouched] = useState(false);
  const problem = touched ? fieldProblem(field, value) : null;
  const choices = field.kind === 'yesNo' ? ['true', 'false'] : (field.choices ?? []);
  const isJson = field.kind === 'json';
  const long = field.kind === 'list' || field.kind === 'numbers' || isJson;
  const wide =
    long ||
    field.place === 'text' ||
    (field.kind === 'text' &&
      ['body', 'form'].includes(field.place) &&
      /content|text|body|message|description|note|summary|query/i.test(field.label));
  const example = field.example ?? '';
  // A field inside another one: `Author, name`.
  const label =
    field.path.length > 1 && field.place === 'body'
      ? `${field.path.slice(0, -1).join(', ')}: ${field.label}`
      : field.label;
  const common = {
    id,
    'aria-describedby': problem === null ? `${id}-help` : `${id}-help ${id}-problem`,
    'aria-invalid': problem !== null,
    'aria-required': field.required,
    onBlur: () => setTouched(true),
  };
  return (
    <div className="field">
      <label className="field-label" htmlFor={id}>
        {label}
        {field.required ? '' : ' (optional)'}
      </label>
      {choices.length > 0 && !value.includes('{{') ? (
        <select
          {...common}
          className="input"
          value={value}
          onChange={(e) => onChange(e.target.value)}
        >
          <option value="">{field.required ? 'Choose' : 'As the service decides'}</option>
          {value !== '' && !choices.includes(value) && (
            <option value={value}>{value}</option>
          )}
          {choices.map((choice) => (
            <option key={choice} value={choice}>
              {field.kind === 'yesNo' ? (choice === 'true' ? 'Yes' : 'No') : choice}
            </option>
          ))}
        </select>
      ) : wide ? (
        <textarea
          {...common}
          className={isJson ? 'textarea input-mono' : 'textarea'}
          rows={isJson ? 6 : 3}
          value={value}
          placeholder={isJson ? '' : example}
          spellCheck={!isJson}
          onChange={(e) => onChange(e.target.value)}
        />
      ) : (
        <input
          {...common}
          className="input"
          value={value}
          placeholder={example}
          inputMode={field.kind === 'number' ? 'decimal' : undefined}
          onChange={(e) => onChange(e.target.value)}
        />
      )}
      <span className="field-hint" id={`${id}-help`}>
        {field.help}
        {field.kind === 'list' || field.kind === 'numbers' ? ' One for each line.' : ''}
      </span>
      {isJson && value.trim() === '' && example !== '' && (
        <button
          type="button"
          className="btn btn-inline"
          onClick={() => onChange(example)}
        >
          Start with an example
        </button>
      )}
      {problem !== null && (
        <span className="field-error" role="alert" id={`${id}-problem`}>
          {problem}
        </span>
      )}
      <InsertValue
        workflow={workflow}
        nodeId={nodeId}
        label={`Insert a result or input into ${label}…`}
        text={value}
        onPick={(picked) => onChange(choices.length > 0 ? picked : value + picked)}
      />
    </div>
  );
}
