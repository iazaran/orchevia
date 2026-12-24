// A length of time with its unit, kept as whole seconds (v1.2.0).
import { useId, useState } from 'react';

const UNITS = [
  { value: 'hours', seconds: 3600 },
  { value: 'minutes', seconds: 60 },
  { value: 'seconds', seconds: 1 },
] as const;

const unitOf = (secs: number): (typeof UNITS)[number] =>
  UNITS.find((unit) => secs > 0 && secs % unit.seconds === 0) ?? UNITS[1];

/** “3 minutes”, for the limits below and above a field. */
function plain(secs: number): string {
  const unit = unitOf(secs);
  const count = secs / unit.seconds;
  return `${String(count)} ${count === 1 ? unit.value.slice(0, -1) : unit.value}`;
}

export function DurationField({
  label,
  secs,
  onChange,
  min = 1,
  max,
  usual,
  hint,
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
}): React.JSX.Element {
  const id = useId();
  const [unit, setUnit] = useState(() => unitOf(secs ?? usual ?? 60));
  // What is typed, as long as it does not mean a time that is stored.
  const [typed, setTyped] = useState<string | null>(null);
  const shown =
    typed ??
    (secs === undefined || secs === 0
      ? ''
      : String(Number((secs / unit.seconds).toFixed(2))));
  const read = (text: string, per: number): number | null => {
    if (text.trim() === '') return null;
    const value = Math.round(Number(text) * per);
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
          value={shown}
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
            if (shown !== '') take(shown, next.seconds);
          }}
        >
          {UNITS.filter((one) => one.seconds <= max || one === unit).map((one) => (
            <option key={one.value} value={one.value}>
              {one.value}
            </option>
          ))}
        </select>
      </div>
      <span className="field-hint" id={`${id}-hint`} role={wrong ? 'alert' : undefined}>
        {wrong
          ? `Choose a time from ${plain(min)} to ${plain(max)}. The one before is kept.`
          : hint}
      </span>
    </div>
  );
}
