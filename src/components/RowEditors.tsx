import { useId } from 'react';
import type { DataOp } from '../lib/data-change';
import { MATCH, MAX_DECIMALS, MAX_PAIRS, WHY, type Fit, type Pair } from '../lib/rows';

const FITS: { value: Fit; label: string }[] = [
  { value: 'same', label: 'is the same as' },
  { value: 'amount', label: 'is the same amount as' },
  { value: 'has', label: 'has inside of it' },
  { value: 'inside', label: 'stands inside of' },
];

type Of<Op extends DataOp['op']> = Extract<DataOp, { op: Op }>;

/** A field of the items, with the known ones to pick from. */
function FieldName({
  label,
  value,
  known,
  onChange,
}: {
  label: string;
  value: string;
  known: string[];
  onChange: (name: string) => void;
}): React.JSX.Element {
  const id = useId();
  return (
    <>
      <input
        className="input"
        aria-label={label}
        placeholder={label}
        dir="auto"
        list={id}
        value={value}
        onChange={(e) => onChange(e.target.value)}
      />
      <datalist id={id}>
        {known.map((name) => (
          <option key={name} value={name} />
        ))}
      </datalist>
    </>
  );
}

function NewName({
  value,
  onChange,
}: {
  value: string;
  onChange: (name: string) => void;
}): React.JSX.Element {
  return (
    <input
      className="input"
      aria-label="Name of the new field"
      placeholder="Name of the new field"
      dir="auto"
      value={value}
      onChange={(e) => onChange(e.target.value)}
    />
  );
}

export function DaysFields({
  op,
  known,
  onChange,
}: {
  op: Of<'days'>;
  known: string[];
  onChange: (op: DataOp) => void;
}): React.JSX.Element {
  return (
    <>
      <div className="step-row">
        <select
          className="input"
          aria-label="Which days to count"
          value={op.since === true ? 'since' : 'until'}
          onChange={(e) => {
            const next: Of<'days'> = { ...op, since: true };
            if (e.target.value === 'until') delete next.since;
            onChange(next);
          }}
        >
          <option value="until">The days until the date</option>
          <option value="since">The days since the date</option>
        </select>
        <FieldName
          label="Field with the date"
          value={op.field}
          known={known}
          onChange={(field) => onChange({ ...op, field })}
        />
        <NewName value={op.to} onChange={(to) => onChange({ ...op, to })} />
      </div>
      <span className="field-hint">
        It counts from the day of the run. The date has to look like 2026-12-31: picking
        values can write it so. Without a clear date, the new field stays empty.
      </span>
    </>
  );
}

export function CalcFields({
  op,
  known,
  onChange,
}: {
  op: Of<'calc'>;
  known: string[];
  onChange: (op: DataOp) => void;
}): React.JSX.Element {
  return (
    <>
      <div className="step-row">
        <FieldName
          label="First number"
          value={op.left}
          known={known}
          onChange={(left) => onChange({ ...op, left })}
        />
        <select
          className="input"
          aria-label="What to do with them"
          value={op.how}
          onChange={(e) => onChange({ ...op, how: e.target.value as typeof op.how })}
        >
          <option value="times">times</option>
          <option value="plus">plus</option>
          <option value="minus">minus</option>
        </select>
        <FieldName
          label="Second number"
          value={op.right}
          known={known}
          onChange={(right) => onChange({ ...op, right })}
        />
      </div>
      <div className="step-row">
        <NewName value={op.to} onChange={(to) => onChange({ ...op, to })} />
        <select
          className="input"
          aria-label="How many decimals"
          value={op.places === undefined ? '' : String(op.places)}
          onChange={(e) => {
            const next: Of<'calc'> = { ...op, places: Number(e.target.value) };
            if (e.target.value === '') delete next.places;
            onChange(next);
          }}
        >
          <option value="">As many decimals as needed</option>
          {Array.from({ length: MAX_DECIMALS + 1 }, (_, places) => (
            <option key={places} value={places}>
              {places === 0
                ? 'No decimals'
                : places === 1
                  ? 'One decimal'
                  : `${String(places)} decimals`}
            </option>
          ))}
        </select>
      </div>
      <span className="field-hint">
        It works out every number exactly. When one of the two is missing, the new field
        stays empty.
      </span>
    </>
  );
}

export function MatchFields({
  op,
  known,
  others,
  lists,
  onChange,
}: {
  op: Of<'match'>;
  known: string[];
  /** The fields of the other list. */
  others: string[];
  lists: { value: string; label: string }[];
  onChange: (op: DataOp) => void;
}): React.JSX.Element {
  const setPair = (at: number, pair: Pair): void =>
    onChange({ ...op, pairs: op.pairs.map((one, i) => (i === at ? pair : one)) });
  const take = op.take ?? [];
  return (
    <>
      <div className="step-row">
        <select
          className="input"
          aria-label="The other list"
          value={op.with.trim()}
          onChange={(e) => onChange({ ...op, with: e.target.value })}
        >
          <option value="">Choose the other list</option>
          {lists.map(({ value, label }) => (
            <option key={value} value={value}>
              {label}
            </option>
          ))}
          {op.with.trim() !== '' &&
            !lists.some(({ value }) => value === op.with.trim()) && (
              <option value={op.with.trim()}>{op.with.trim()}</option>
            )}
        </select>
        <select
          className="input"
          aria-label="How to read the other list"
          value={op.read ?? 'auto'}
          onChange={(e) => {
            const next: Of<'match'> = { ...op, read: 'csv' };
            if (e.target.value !== 'csv') delete next.read;
            onChange(next);
          }}
        >
          <option value="auto">It is a list</option>
          <option value="csv">It is a table</option>
        </select>
      </div>
      {op.pairs.map((pair, at) => (
        <div className="step-row" key={at}>
          <FieldName
            label={`Own field ${String(at + 1)}`}
            value={pair.own}
            known={known}
            onChange={(own) => setPair(at, { ...pair, own })}
          />
          <select
            className="input"
            aria-label={`How field ${String(at + 1)} has to fit`}
            value={pair.how ?? 'same'}
            onChange={(e) => {
              const next: Pair = { ...pair, how: e.target.value as Fit };
              if (next.how === 'same') delete next.how;
              setPair(at, next);
            }}
          >
            {FITS.map(({ value, label }) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
          <FieldName
            label={`Field ${String(at + 1)} of the other list`}
            value={pair.other}
            known={others}
            onChange={(other) => setPair(at, { ...pair, other })}
          />
          {op.pairs.length > 1 && (
            <button
              type="button"
              className="btn btn-ghost"
              aria-label={`Remove comparison ${String(at + 1)}`}
              onClick={() =>
                onChange({ ...op, pairs: op.pairs.filter((_, i) => i !== at) })
              }
            >
              Remove
            </button>
          )}
        </div>
      ))}
      <button
        type="button"
        className="btn btn-inline"
        disabled={op.pairs.length >= MAX_PAIRS}
        onClick={() => onChange({ ...op, pairs: [...op.pairs, { own: '', other: '' }] })}
      >
        Compare one more field
      </button>
      {take.map((field, at) => (
        <div className="step-row" key={at}>
          <FieldName
            label={`Field ${String(at + 1)} to take from the other list`}
            value={field.from}
            known={others}
            onChange={(from) =>
              onChange({
                ...op,
                take: take.map((one, i) => (i === at ? { ...one, from } : one)),
              })
            }
          />
          <button
            type="button"
            className="btn btn-ghost"
            aria-label={`Do not take field ${String(at + 1)}`}
            onClick={() => {
              const next: Of<'match'> = { ...op, take: take.filter((_, i) => i !== at) };
              if (next.take?.length === 0) delete next.take;
              onChange(next);
            }}
          >
            Remove
          </button>
        </div>
      ))}
      <button
        type="button"
        className="btn btn-inline"
        onClick={() => onChange({ ...op, take: [...take, { from: '' }] })}
      >
        Take a field from the other list
      </button>
      <span className="field-hint">
        Each item gets the field <code>{MATCH}</code>: <code>sure</code> when everything
        fits exactly one entry, <code>unclear</code> when only a part fits or more than
        one entry does, and <code>none</code>. The field <code>{WHY}</code> says what a
        person has to look at.
      </span>
    </>
  );
}
