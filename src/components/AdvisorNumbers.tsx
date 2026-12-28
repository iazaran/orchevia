// The assumptions behind the ranges. Everybody can see and change them.
import { useId, useState } from 'react';
import {
  checkNumbers,
  type AdvisorMeasured,
  type AdvisorNumbers,
  type Range,
} from '../lib/advisor';
import { errorMessage } from '../lib/errors';
import { locale } from '../lib/language';
import { Notice } from './Notice';

const ROWS: {
  key: keyof AdvisorNumbers;
  label: string;
  unit: string;
  /** How many of the kept number make one of the shown one. */
  by: number;
}[] = [
  { key: 'byRules', label: 'Prepared with fixed rules alone', unit: '%', by: 1 },
  { key: 'byAi', label: 'Prepared with an AI', unit: '%', by: 1 },
  { key: 'different', label: 'When it is different each time', unit: '%', by: 1 },
  { key: 'review', label: 'Looking at one result', unit: 'minutes', by: 100 },
  { key: 'setup', label: 'Setting it up, once', unit: 'minutes', by: 1 },
  {
    key: 'minutes',
    label: 'By hand, when nobody said how long',
    unit: 'minutes',
    by: 1,
  },
];

type Typed = Record<keyof AdvisorNumbers, { low: string; high: string }>;
/** Without groups, because it is typed on: `1.5`, in German `1,5`. */
const shown = (value: number): string =>
  value.toLocaleString(locale(), { useGrouping: false });
const typedOf = (numbers: AdvisorNumbers): Typed =>
  Object.fromEntries(
    ROWS.map(({ key, by }) => [
      key,
      { low: shown(numbers[key].low / by), high: shown(numbers[key].high / by) },
    ]),
  ) as Typed;

/** What was typed, with a point or a comma. Throws what the person should correct. */
function readNumbers(typed: Typed): AdvisorNumbers {
  const numbers = Object.fromEntries(
    ROWS.map(({ key, by }): [string, Range] => {
      const end = (text: string): number => {
        const value = text.trim() === '' ? NaN : Number(text.replace(',', '.'));
        if (by === 1 && Number.isFinite(value) && !Number.isInteger(value))
          throw new Error(
            'Enter whole numbers. Only the minutes for looking at one result can have a part of a minute.',
          );
        return by === 1 ? value : Math.round(value * by);
      };
      return [key, { low: end(typed[key].low), high: end(typed[key].high) }];
    }),
  ) as unknown as AdvisorNumbers;
  checkNumbers(numbers);
  return numbers;
}

export function AdvisorAssumptions({
  numbers,
  own,
  measured,
  may,
  onSave,
}: {
  numbers: AdvisorNumbers;
  /** The person changed them. */
  own: boolean;
  measured: AdvisorMeasured | undefined;
  may: boolean;
  /** What is wrong, or null when they are kept. `null` takes the first ones. */
  onSave: (numbers: AdvisorNumbers | null) => Promise<string | null>;
}): React.JSX.Element {
  const id = useId();
  const [typed, setTyped] = useState<Typed>(() => typedOf(numbers));
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const save = (next: AdvisorNumbers | null): void => {
    setBusy(true);
    void onSave(next).then((wrong) => {
      setBusy(false);
      setProblem(wrong);
    });
  };
  return (
    <details className="settings-card advisor-numbers">
      <summary>The assumptions</summary>
      <p>
        Nobody measured these numbers at your place. They are careful, and you can change
        them. The lower end of each result takes the careful number, and the upper end the
        other one.
      </p>
      {measured && (
        <p>
          {measured.pieces === 1
            ? 'You have 1 finished piece of work in the last 90 days.'
            : `You have ${String(measured.pieces)} finished pieces of work in the last 90 days.`}{' '}
          Where a kind of work belongs to them, what was measured there takes the place of
          an assumption, and the line says so.
        </p>
      )}
      <form
        onSubmit={(event) => {
          event.preventDefault();
          try {
            save(readNumbers(typed));
          } catch (err) {
            setProblem(errorMessage(err));
          }
        }}
      >
        <ul>
          {ROWS.map(({ key, label, unit }) => (
            <li key={key} role="group" aria-labelledby={`${id}-${key}`}>
              <span id={`${id}-${key}`}>{label}</span>
              <span className="advisor-range">
                {(['low', 'high'] as const).map((end) => (
                  <label key={end}>
                    <span>{end === 'low' ? 'from' : 'to'}</span>
                    <input
                      className="input"
                      inputMode="decimal"
                      value={typed[key][end]}
                      readOnly={!may}
                      onChange={(event) =>
                        setTyped((now) => ({
                          ...now,
                          [key]: { ...now[key], [end]: event.target.value },
                        }))
                      }
                    />
                  </label>
                ))}
                <span>{unit}</span>
              </span>
            </li>
          ))}
        </ul>
        {problem !== null && (
          <Notice inline variant="error">
            {problem}
          </Notice>
        )}
        {may && (
          <div className="advisor-buttons">
            <button type="submit" className="btn btn-primary" disabled={busy}>
              Calculate with these
            </button>
            {own && (
              <button
                type="button"
                className="btn"
                disabled={busy}
                onClick={() => save(null)}
              >
                Back to the careful ones
              </button>
            )}
          </div>
        )}
      </form>
    </details>
  );
}
