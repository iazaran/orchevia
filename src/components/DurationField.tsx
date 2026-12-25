// A length of time with its unit, kept in seconds (v1.2.0).
import { useId, useState } from 'react';
import { durationText, unitOf, UNITS } from '../lib/duration';
import { shown } from '../lib/language';

export function DurationField({
  label,
  secs,
  onChange,
  min = 1,
  max,
  usual,
  hint,
  parts = 1,
}: {
  label: string;
  /** `undefined` when nothing is chosen. */
  secs: number | undefined;
  onChange: (secs: number | undefined) => void;
  min?: number;
  max: number;
  /** What counts while the field is empty. Without it a time is needed. */
  usual?: number;
  hint?: React.ReactNode;
  /** How finely a second is kept: 1000 for thousandths. */
  parts?: number;
}): React.JSX.Element {
  const id = useId();
  const [unit, setUnit] = useState(() => unitOf(secs ?? usual ?? 60));
  // What is typed, as long as it does not mean a time that is stored.
  const [typed, setTyped] = useState<string | null>(null);
  const written =
    typed ??
    (secs === undefined || secs === 0
      ? ''
      : String(Number((secs / unit.seconds).toFixed(parts === 1 ? 2 : 3))));
  const read = (text: string, per: number): number | null => {
    if (text.trim() === '') return null;
    const value = Math.round(Number(text) * per * parts) / parts;
    return Number.isFinite(value) && value >= min && value <= max ? value : null;
  };
  const wrong =
    typed !== null && typed.trim() !== '' && read(typed, unit.seconds) === null;
  const take = (text: string, per: number): void => {
    const value = read(text, per);
    setTyped(value === null || value !== Number(text) * per ? text : null);
    if (value !== null) onChange(value);
    else if (text.trim() === '') onChange(undefined);
  };
  return (
    <div className="field">
      <label className="field-label" htmlFor={id}>
        {label}
      </label>
      <div className="step-row">
        <input
          id={id}
          className="input"
          type="number"
          min={0}
          step="any"
          placeholder={
            usual === undefined
              ? undefined
              : String(Number((usual / unit.seconds).toFixed(2)))
          }
          value={written}
          aria-invalid={wrong}
          aria-describedby={`${id}-hint`}
          onChange={(e) => take(e.target.value, unit.seconds)}
          onBlur={() => {
            if (!wrong) setTyped(null);
          }}
        />
        <select
          className="input"
          aria-label={`${label}: unit`}
          value={unit.value}
          onChange={(e) => {
            const next = UNITS.find((one) => one.value === e.target.value) ?? unit;
            setUnit(next);
            // “5 minutes” becomes “5 hours”: the number stays, its meaning changes.
            if (written !== '') take(written, next.seconds);
          }}
        >
          {UNITS.filter((one) => one.seconds <= max || one === unit).map((one) => (
            <option key={one.value} value={one.value}>
              {shown(one.value)}
            </option>
          ))}
        </select>
      </div>
      <span className="field-hint" id={`${id}-hint`} role={wrong ? 'alert' : undefined}>
        {wrong
          ? `Choose a time from ${durationText(min)} to ${durationText(max)}. The one before is kept.`
          : hint}
      </span>
    </div>
  );
}
