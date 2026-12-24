import { useId } from 'react';
import { nthText } from '../lib/learn';
import {
  MAX_PICKS,
  type Pick,
  type Picks,
  type Place,
  type Shape,
  type Writing,
} from '../lib/pick';

const PLACES: { value: Place['place']; label: string; first: Place }[] = [
  {
    value: 'after',
    label: 'After a word or a label',
    first: { place: 'after', text: '' },
  },
  {
    value: 'part',
    label: 'A part between commas or other signs',
    first: { place: 'part', number: 1 },
  },
  {
    value: 'between',
    label: 'Between two texts',
    first: { place: 'between', after: '', before: '' },
  },
  { value: 'word', label: 'A word', first: { place: 'word', number: 1 } },
  { value: 'line', label: 'A whole line', first: { place: 'line', number: 1 } },
  {
    value: 'field',
    label: 'A field of the data',
    first: { place: 'field', path: '' },
  },
  { value: 'all', label: 'The whole text', first: { place: 'all' } },
];
const SHAPES: { value: Shape; label: string }[] = [
  { value: 'text', label: 'Any text' },
  { value: 'number', label: 'A number or an amount' },
  { value: 'money', label: 'An amount with its currency' },
  { value: 'currency', label: 'The currency of the amounts beside it' },
  { value: 'date', label: 'A date' },
  { value: 'time', label: 'A time' },
  { value: 'done', label: 'Whether it is done' },
];
const WRITINGS: { value: Writing; label: string }[] = [
  { value: 'asIs', label: 'As it stands there' },
  { value: 'capital', label: 'With a capital letter first' },
  { value: 'small', label: 'In small letters' },
  { value: 'large', label: 'In capital letters' },
];
const PLAIN = {
  number: 'As a plain number, such as 1250.50',
  money: 'As a plain amount, such as 1250.50 EUR',
  currency: 'As its short name, such as EUR',
  date: 'As a plain date, such as 2026-12-31',
  time: 'As a plain time, such as 09:30',
};
const SIGNS: { value: string; label: string }[] = [
  { value: ',', label: 'commas' },
  { value: ';', label: 'semicolons' },
  { value: '|', label: 'bars' },
  { value: '\t', label: 'tabs' },
  { value: ' - ', label: 'dashes' },
  { value: ': ', label: 'colons' },
  { value: ' / ', label: 'slashes' },
];
const NUMBERS = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, -1, -2, -3];

function NumberField({
  label,
  what,
  value,
  onChange,
}: {
  label: string;
  what: 'line' | 'part' | 'word';
  value: number;
  onChange: (value: number) => void;
}): React.JSX.Element {
  const all = NUMBERS.includes(value) ? NUMBERS : [...NUMBERS, value];
  return (
    <select
      className="input"
      aria-label={label}
      value={value}
      onChange={(e) => onChange(Number(e.target.value))}
    >
      {all.map((number) => (
        <option key={number} value={number}>
          {nthText(number, what)}
        </option>
      ))}
    </select>
  );
}

function PlaceFields({
  name,
  from,
  onChange,
}: {
  name: string;
  from: Place;
  onChange: (from: Place) => void;
}): React.JSX.Element | null {
  const text = (
    label: string,
    value: string,
    placeholder: string,
    set: (value: string) => Place,
  ): React.JSX.Element => (
    <input
      className="input"
      aria-label={`${label}: ${name}`}
      placeholder={placeholder}
      value={value}
      onChange={(e) => onChange(set(e.target.value))}
    />
  );
  switch (from.place) {
    case 'after':
      return text('Word in front of it', from.text, 'Invoice number:', (one) => ({
        ...from,
        text: one,
      }));
    case 'field':
      return text('Field', from.path, 'customer.name', (path) => ({ ...from, path }));
    case 'between':
      return (
        <div className="step-row">
          {text('Text in front of it', from.after ?? '', 'In front', (after) => ({
            ...from,
            after,
          }))}
          {text('Text behind it', from.before ?? '', 'Behind', (before) => ({
            ...from,
            before,
          }))}
        </div>
      );
    case 'part': {
      const by = from.by ?? ',';
      const signs = SIGNS.some(({ value }) => value === by)
        ? SIGNS
        : [...SIGNS, { value: by, label: `“${by.trim()}”` }];
      return (
        <div className="step-row">
          <NumberField
            label={`Which part: ${name}`}
            what="part"
            value={from.number}
            onChange={(number) => onChange({ ...from, number })}
          />
          <select
            className="input"
            aria-label={`Signs between the parts: ${name}`}
            value={by}
            onChange={(e) => {
              const next: Place = { ...from, by: e.target.value };
              if (e.target.value === ',') delete next.by;
              onChange(next);
            }}
          >
            {signs.map(({ value, label }) => (
              <option key={value} value={value}>
                between {label}
              </option>
            ))}
          </select>
        </div>
      );
    }
    case 'word':
      return (
        <NumberField
          label={`Which word: ${name}`}
          what="word"
          value={from.number}
          onChange={(number) => onChange({ ...from, number })}
        />
      );
    case 'line':
      return (
        <NumberField
          label={`Which line: ${name}`}
          what="line"
          value={from.number}
          onChange={(number) => onChange({ ...from, number })}
        />
      );
    case 'all':
      return null;
  }
}

const listed = (text: string): string[] =>
  text
    .split(',')
    .map((one) => one.trim())
    .filter((one) => one !== '');

/** A list that a person writes with commas. The text stays as it is typed. */
function Words({
  id,
  label,
  hint,
  words,
  onChange,
}: {
  id: string;
  label: string;
  hint: string;
  words: string[];
  onChange: (words: string[]) => void;
}): React.JSX.Element {
  return (
    <label className="field" htmlFor={id}>
      <span className="field-label">{label}</span>
      <input
        id={id}
        className="input"
        // Written only when the person leaves it: a comma ends no word before.
        key={words.join('\n')}
        defaultValue={words.join(', ')}
        onBlur={(e) => {
          const next = listed(e.target.value);
          if (next.join('\n') !== words.join('\n')) onChange(next);
        }}
      />
      <span className="field-hint">{hint}</span>
    </label>
  );
}

/** The values that a step picks out of a text, and where each one stands. */
export function PickEditor({
  op,
  onChange,
}: {
  op: Picks;
  onChange: (op: Picks) => void;
}): React.JSX.Element {
  const id = useId();
  const set = (index: number, pick: Pick): void =>
    onChange({ ...op, values: op.values.map((old, i) => (i === index ? pick : old)) });
  return (
    <div className="pick-values">
      {op.values.map((pick, index) => {
        const name = pick.name.trim() || `value ${String(index + 1)}`;
        const own = `${id}-${String(index)}`;
        const shape = pick.shape ?? 'text';
        return (
          <fieldset key={index} className="pick-value">
            <legend className="sr-only">{name}</legend>
            <div className="step-row">
              <input
                className="input"
                aria-label={`Name of value ${String(index + 1)}`}
                placeholder="Name, for example customer"
                value={pick.name}
                onChange={(e) => set(index, { ...pick, name: e.target.value })}
              />
              <button
                type="button"
                className="btn btn-ghost"
                aria-label={`Remove ${name}`}
                disabled={op.values.length === 1}
                onClick={() =>
                  onChange({ ...op, values: op.values.filter((_, i) => i !== index) })
                }
              >
                Remove
              </button>
            </div>
            <select
              className="input"
              aria-label={`Where it stands: ${name}`}
              value={pick.from.place}
              onChange={(e) => {
                const place = PLACES.find(({ value }) => value === e.target.value);
                if (place) set(index, { ...pick, from: { ...place.first } });
              }}
            >
              {PLACES.map(({ value, label }) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </select>
            <PlaceFields
              name={name}
              from={pick.from}
              onChange={(from) => set(index, { ...pick, from })}
            />
            <div className="step-row">
              <select
                className="input"
                aria-label={`What it is: ${name}`}
                value={shape}
                onChange={(e) => {
                  const next: Pick = { ...pick, shape: e.target.value as Shape };
                  if (e.target.value === 'text') delete next.shape;
                  if (next.write === 'plain' || next.shape === 'done') delete next.write;
                  // The words of a text are not those of something that is done.
                  if ((next.shape === 'done') !== (shape === 'done')) delete next.known;
                  set(index, next);
                }}
              >
                {SHAPES.map(({ value, label }) => (
                  <option key={value} value={value}>
                    {label}
                  </option>
                ))}
              </select>
              {shape !== 'done' && (
                <select
                  className="input"
                  aria-label={`How to write it: ${name}`}
                  value={pick.write ?? 'asIs'}
                  onChange={(e) => {
                    const next: Pick = { ...pick, write: e.target.value as Writing };
                    if (e.target.value === 'asIs') delete next.write;
                    set(index, next);
                  }}
                >
                  {WRITINGS.map(({ value, label }) => (
                    <option key={value} value={value}>
                      {label}
                    </option>
                  ))}
                  {shape !== 'text' && <option value="plain">{PLAIN[shape]}</option>}
                </select>
              )}
            </div>
            {(shape !== 'done' || pick.from.place === 'field') && (
              <label className="check-row">
                <input
                  type="checkbox"
                  checked={pick.optional === true}
                  onChange={(e) => {
                    const next: Pick = { ...pick, optional: true };
                    if (!e.target.checked) delete next.optional;
                    set(index, next);
                  }}
                />
                It may be missing
              </label>
            )}
            <input
              className="input"
              aria-label={`Words in front of it: ${name}`}
              placeholder="Words in front of it, when it is there (optional)"
              dir="auto"
              value={pick.lead ?? ''}
              onChange={(e) => {
                const next: Pick = { ...pick, lead: e.target.value };
                if (e.target.value === '') delete next.lead;
                set(index, next);
              }}
            />
            {(shape === 'text' || shape === 'done' || pick.known !== undefined) && (
              <Words
                id={`${own}-known`}
                label={
                  shape === 'done'
                    ? 'Words that mean yes (optional)'
                    : 'Only these are right (optional)'
                }
                hint={
                  shape === 'done'
                    ? 'With commas between them. A date, a tick and “yes” always mean yes. Nothing there, “no” and “open” mean no. Another word is a problem that a person looks at.'
                    : 'With commas between them. Another value is a problem that a person looks at.'
                }
                words={pick.known ?? []}
                onChange={(known) => {
                  const next: Pick = { ...pick, known };
                  if (known.length === 0) delete next.known;
                  set(index, next);
                }}
              />
            )}
          </fieldset>
        );
      })}
      <button
        type="button"
        className="btn btn-inline"
        disabled={op.values.length >= MAX_PICKS}
        onClick={() =>
          onChange({
            ...op,
            values: [...op.values, { name: '', from: { place: 'after', text: '' } }],
          })
        }
      >
        Add a value
      </button>
      <label className="check-row">
        <input
          type="checkbox"
          checked={op.usual !== undefined}
          onChange={(e) => {
            const next: Picks = { ...op, usual: [] };
            if (!e.target.checked) delete next.usual;
            onChange(next);
          }}
        />
        Tell me when the text says more than these values
      </label>
      {op.usual !== undefined && (
        <Words
          id={`${id}-usual`}
          label="Words that are always fine"
          hint="With commas between them, for example: check-in, Room"
          words={op.usual}
          onChange={(usual) => onChange({ ...op, usual })}
        />
      )}
      <label className="check-row">
        <input
          type="checkbox"
          checked={op.strict === true}
          onChange={(e) => {
            const next: Picks = { ...op, strict: true };
            if (!e.target.checked) delete next.strict;
            onChange(next);
          }}
        />
        Stop here when a value is missing or not clear
      </label>
      <span className="field-hint">
        A later step can use each value by its name. In a condition, “problems” is empty
        when every value is there and clear.
      </span>
    </div>
  );
}
