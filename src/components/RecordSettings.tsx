// The fields of a table that keeps records, and how a sample would be read (v1.2.0).
import { useId, useState } from 'react';
import { renderPromptStrict } from '../lib/agents';
import { errorMessage } from '../lib/errors';
import {
  FIELD_NAMES,
  OUTCOME_NAMES,
  presetFields,
  RECORD_PRESETS,
} from '../lib/record-presets';
import {
  CURRENCY_LOST,
  entriesOf,
  FIELD_TYPES,
  hasLimits,
  losesCurrency,
  openSheet,
  recordProblems,
  titleOf,
  type FieldType,
  type Judged,
  type RecordField,
  type RecordWork,
} from '../lib/records';
import { valueText, type DayOrder, type Decimals } from '../lib/values';
import { Notice } from './Notice';
import './RecordSettings.css';
import './RecordValues.css';

/** So many entries of a sample are enough to see how it goes. */
const MOST_SHOWN = 20;

function FieldRow({
  field,
  at,
  onChange,
  onUp,
  onRemove,
}: {
  field: RecordField;
  at: number;
  onChange: (field: RecordField) => void;
  onUp: (() => void) | undefined;
  onRemove: () => void;
}): React.JSX.Element {
  const id = useId();
  const name = field.name.trim() === '' ? `Field ${String(at + 1)}` : field.name.trim();
  const set = (patch: Partial<RecordField>): void => {
    const next: RecordField = { ...field, ...patch };
    if (next.type === 'source') delete next.key;
    if (next.key !== true) delete next.key;
    if (next.required !== true || next.key === true) delete next.required;
    for (const limit of ['min', 'max'] as const)
      if (!hasLimits(next.type) || (next[limit] ?? '') === '')
        Reflect.deleteProperty(next, limit);
    onChange(next);
  };
  const isDate = field.type === 'date';
  return (
    <li>
      <fieldset className="record-field" aria-label={name}>
        <div className="record-field-main">
          <div className="field">
            <label className="field-label" htmlFor={`${id}-name`}>
              Name
            </label>
            <input
              id={`${id}-name`}
              className="input"
              dir="auto"
              value={field.name}
              onChange={(e) => set({ name: e.target.value })}
            />
          </div>
          <div className="field">
            <label className="field-label" htmlFor={`${id}-type`}>
              Kind of value
            </label>
            <select
              id={`${id}-type`}
              className="input"
              value={field.type}
              onChange={(e) => {
                const { min: _min, max: _max, ...rest } = field;
                const { key, required } = rest;
                onChange({
                  name: rest.name,
                  type: e.target.value as FieldType,
                  ...(required === true && { required }),
                  ...(key === true && e.target.value !== 'source' && { key }),
                });
              }}
            >
              {FIELD_TYPES.map((type) => (
                <option key={type} value={type}>
                  {FIELD_NAMES[type]}
                </option>
              ))}
            </select>
          </div>
        </div>
        {field.type !== 'source' && (
          <label className="check-row">
            <input
              type="checkbox"
              checked={field.key === true}
              onChange={(e) => set({ key: e.target.checked })}
            />
            Tells one record from another
          </label>
        )}
        <label className="check-row">
          <input
            type="checkbox"
            checked={field.required === true || field.key === true}
            disabled={field.key === true}
            onChange={(e) => set({ required: e.target.checked })}
          />
          Every entry must have it
        </label>
        {hasLimits(field.type) && (
          <details className="step-more" open={(field.min ?? field.max) !== undefined}>
            <summary>Ask me when it is unusual</summary>
            <div className="record-field-main">
              {(['min', 'max'] as const).map((limit) => (
                <div className="field" key={limit}>
                  <label className="field-label" htmlFor={`${id}-${limit}`}>
                    {limit === 'min'
                      ? isDate
                        ? 'Before this day'
                        : 'Less than'
                      : isDate
                        ? 'After this day'
                        : 'More than'}
                  </label>
                  <input
                    id={`${id}-${limit}`}
                    className="input"
                    placeholder={
                      isDate
                        ? limit === 'min'
                          ? '2026-01-01'
                          : 'today'
                        : limit === 'min'
                          ? '0'
                          : '10000'
                    }
                    value={field[limit] ?? ''}
                    onChange={(e) => set({ [limit]: e.target.value })}
                  />
                </div>
              ))}
            </div>
          </details>
        )}
        <div className="record-field-buttons">
          {onUp !== undefined && (
            <button
              type="button"
              className="btn btn-ghost"
              aria-label={`Move up: ${name}`}
              onClick={onUp}
            >
              Move up
            </button>
          )}
          <button
            type="button"
            className="btn btn-ghost"
            aria-label={`Remove: ${name}`}
            onClick={onRemove}
          >
            Remove
          </button>
        </div>
      </fieldset>
    </li>
  );
}

/** How the entries of a text would be read, beside an empty table. */
function Sample({
  work,
  text,
  vars,
}: {
  work: RecordWork;
  text: string;
  vars: Readonly<Record<string, string>>;
}): React.JSX.Element {
  const id = useId();
  const [own, setOwn] = useState<string | null>(null);
  const filled = renderPromptStrict(text, vars);
  const last = 'rendered' in filled ? filled.rendered : '';
  const sample = own ?? last;
  let judged: Judged[] = [];
  let problem = '';
  let lost = false;
  const [wrong] = recordProblems(work);
  if (sample.trim() !== '' && wrong !== undefined) problem = wrong;
  else if (sample.trim() !== '')
    try {
      const entries = entriesOf(work, sample);
      const sheet = openSheet('table.csv', null, work);
      judged = sheet.judge(
        entries.map((entry) => ({ entry })),
        // The day of the run, for the limit `today`.
        vars['run.date'] ?? '',
      );
      lost = losesCurrency(work, entries);
      if (judged.length === 0) problem = 'There is no entry in this text.';
    } catch (error) {
      problem = errorMessage(error);
    }
  return (
    <div className="field">
      <label className="field-label" htmlFor={`${id}-sample`}>
        Try it with a text
      </label>
      <textarea
        id={`${id}-sample`}
        className="textarea"
        rows={4}
        dir="auto"
        value={sample}
        placeholder={
          '[{"supplier": "Blue Harbor", "number": "INV-7", "amount": "EUR 120.00"}]'
        }
        onChange={(e) => setOwn(e.target.value)}
      />
      <span className="field-hint">
        This shows how the entries would be read. It does not look at your table, and
        nothing is saved.
      </span>
      <div aria-live="polite">
        {problem !== '' && <p className="field-hint">{problem}</p>}
        {lost && <p className="field-hint">{CURRENCY_LOST}</p>}
        {judged.length > 0 && (
          <ul className="record-sample">
            {judged.slice(0, MOST_SHOWN).map((one, at) => {
              const { label, look } = OUTCOME_NAMES[one.outcome];
              return (
                <li key={at}>
                  <div className="record-sample-head">
                    <span className={`status-pill ${look}`}>{label}</span>
                    <strong dir="auto">
                      {titleOf(work, one.values) || `Entry ${String(at + 1)}`}
                    </strong>
                  </div>
                  <dl className="record-values">
                    {work.fields.map((field, column) => {
                      const value = one.values[column] ?? null;
                      return (
                        value !== null && (
                          <div key={column}>
                            <dt>
                              <bdi>{field.name}</bdi>
                            </dt>
                            <dd>
                              <bdi>{valueText(value)}</bdi>
                            </dd>
                          </div>
                        )
                      );
                    })}
                  </dl>
                  {one.problems.map(({ field, why }) => (
                    <p className="field-hint" key={field} dir="auto">
                      {why}
                    </p>
                  ))}
                </li>
              );
            })}
          </ul>
        )}
        {judged.length > MOST_SHOWN && (
          <p className="field-hint">
            {`These are the first ${String(MOST_SHOWN)} of ${String(judged.length)} entries.`}
          </p>
        )}
      </div>
    </div>
  );
}

export function RecordSettings({
  work,
  text,
  vars,
  onChange,
}: {
  work: RecordWork;
  /** Where the entries come from, with the names of its values. */
  text: string;
  vars: Readonly<Record<string, string>>;
  onChange: (work: RecordWork) => void;
}): React.JSX.Element {
  const id = useId();
  const set = (patch: Partial<RecordWork>): void => {
    const next: RecordWork = { ...work, ...patch };
    if (next.decimals === 'unknown') delete next.decimals;
    if (next.dates === 'unknown') delete next.dates;
    if (next.ask !== true) delete next.ask;
    onChange(next);
  };
  const has = (...types: FieldType[]): boolean =>
    work.fields.some((field) => types.includes(field.type));
  return (
    <>
      <div className="field">
        <span className="field-label" id={`${id}-fields`}>
          Fields of a record
        </span>
        {work.fields.length === 0 && (
          <select
            className="input"
            aria-label="Start with the fields for"
            value=""
            onChange={(e) => {
              if (e.target.value !== '') set({ fields: presetFields(e.target.value) });
            }}
          >
            <option value="">Start with the fields for…</option>
            {RECORD_PRESETS.map((one) => (
              <option key={one.id} value={one.id}>
                {one.label}
              </option>
            ))}
          </select>
        )}
        <ul className="record-fields" aria-labelledby={`${id}-fields`}>
          {work.fields.map((field, at) => (
            <FieldRow
              key={at}
              field={field}
              at={at}
              onChange={(next) =>
                set({ fields: work.fields.map((old, i) => (i === at ? next : old)) })
              }
              onUp={
                at === 0
                  ? undefined
                  : () => {
                      const fields = [...work.fields];
                      const [moved] = fields.splice(at, 1);
                      if (moved !== undefined) fields.splice(at - 1, 0, moved);
                      set({ fields });
                    }
              }
              onRemove={() => set({ fields: work.fields.filter((_, i) => i !== at) })}
            />
          ))}
        </ul>
        <div>
          <button
            type="button"
            className="btn"
            onClick={() => set({ fields: [...work.fields, { name: '', type: 'text' }] })}
          >
            Add a field
          </button>
        </div>
        <span className="field-hint">
          Each field is a column of the table. If the table is there already, use the
          names in its first line. Its other columns stay as they are.
        </span>
      </div>

      {has('amount', 'whole') && (
        <div className="field">
          <label className="field-label" htmlFor={`${id}-decimals`}>
            How the entries write numbers
          </label>
          <select
            id={`${id}-decimals`}
            className="input"
            value={work.decimals ?? 'unknown'}
            onChange={(e) => set({ decimals: e.target.value as Decimals })}
          >
            <option value="unknown">It differs. Ask me when it is not clear</option>
            <option value="comma">1.250,50 with a comma before the cents</option>
            <option value="point">1,250.50 with a point before the cents</option>
          </select>
        </div>
      )}
      {has('date') && (
        <div className="field">
          <label className="field-label" htmlFor={`${id}-dates`}>
            How the entries write dates
          </label>
          <select
            id={`${id}-dates`}
            className="input"
            value={work.dates ?? 'unknown'}
            onChange={(e) => set({ dates: e.target.value as DayOrder })}
          >
            <option value="unknown">It differs. Ask me when it is not clear</option>
            <option value="dayFirst">31/12/2026 with the day first</option>
            <option value="monthFirst">12/31/2026 with the month first</option>
          </select>
        </div>
      )}
      <div className="field">
        <label className="check-row">
          <input
            type="checkbox"
            checked={work.ask === true}
            onChange={(e) => set({ ask: e.target.checked })}
          />
          <span>
            Show me new entries too, before they are added
            <span className="field-hint">
              Otherwise the step adds what is new and clear by itself.
            </span>
          </span>
        </label>
      </div>
      <Notice inline variant="info">
        Entries that are changed, unusual, not clear or not complete wait in your Inbox.
        They are added when you say so.
      </Notice>
      <Sample work={work} text={text} vars={vars} />
    </>
  );
}
