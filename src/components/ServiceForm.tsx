// The form of one action of an online service, in place of the technical
// fields of a web request (v1.2.0).
import { useEffect, useId, useState } from 'react';
import { getBackend } from '../lib/backend';
import { errorMessage } from '../lib/errors';
import {
  fieldKey,
  fieldProblem,
  formFields,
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
import { Notice } from './Notice';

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
  const [state, setState] = useState<{
    form: ActionForm;
    values: FormValues;
  } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const { source, action } = from;
  useEffect(() => {
    let shown = true;
    getBackend()
      .serviceAction(source, action)
      .then((form) => {
        if (!shown) return;
        setError(null);
        setState({ form, values: valuesOf(form, request) });
      })
      .catch((err: unknown) => {
        if (shown) setError(errorMessage(err));
      });
    return () => {
      shown = false;
    };
    // The form holds what is typed from here on; it reads the request once.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [source, action]);

  const form = state?.form;
  const fields = form ? formFields(form) : [];
  const first = fields.filter((field) => field.required);
  const more = fields.filter((field) => !field.required);
  const row = (field: ServiceField): React.JSX.Element => (
    <FieldRow
      key={fieldKey(field)}
      field={field}
      value={state?.values[fieldKey(field)] ?? ''}
      workflow={workflow}
      nodeId={nodeId}
      onChange={(value) => {
        if (state === null) return;
        const values = { ...state.values, [fieldKey(field)]: value };
        setState({ ...state, values });
        onChange(requestOf(state.form, values, request));
      }}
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
      {form?.action.note ? (
        <Notice inline variant="warn">
          {form.action.note}
        </Notice>
      ) : null}
      {error !== null && (
        <Notice inline variant="error">
          {error} The step still works as it is saved.
        </Notice>
      )}
      {form === undefined && error === null && <p className="field-hint">One moment…</p>}
      {first.map(row)}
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
    'aria-describedby': `${id}-help`,
    'aria-invalid': problem !== null,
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
        <span className="field-error" role="alert">
          {problem}
        </span>
      )}
      <InsertValue
        workflow={workflow}
        nodeId={nodeId}
        label={`Insert a result or input into ${label}…`}
        onPick={(picked) => onChange(choices.length > 0 ? picked : value + picked)}
      />
    </div>
  );
}
