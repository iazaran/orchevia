import { useId, useMemo, useState } from 'react';
import { timeZoneFromText, timeZoneLabel, timeZoneNames } from '../lib/time-zones';

/**
 * Searchable time zone field. The list filters while typing; a city on its own
 * ("Brussels") or an offset ("+02:00") works too. What does not name a zone is
 * passed on as typed, so the form can refuse it.
 */
export function TimeZoneField({
  id,
  value,
  onChange,
}: {
  id: string;
  value: string;
  onChange: (timezone: string) => void;
}): React.JSX.Element {
  const listId = useId();
  const hintId = useId();
  // Only while editing; otherwise the field shows the stored zone's label.
  const [text, setText] = useState<string | null>(null);
  const options = useMemo(() => ['local', 'utc', ...timeZoneNames()], []);
  return (
    <div className="field">
      <label className="field-label" htmlFor={id}>
        Time zone
      </label>
      <input
        id={id}
        className="input"
        list={listId}
        value={text ?? timeZoneLabel(value)}
        autoComplete="off"
        spellCheck={false}
        aria-describedby={hintId}
        // Typing replaces the shown zone instead of adding to it.
        onFocus={(e) => {
          e.target.select();
        }}
        onChange={(e) => {
          setText(e.target.value);
          onChange(timeZoneFromText(e.target.value) ?? e.target.value.trim());
        }}
        onBlur={() => {
          if (text !== null && timeZoneFromText(text) !== undefined) setText(null);
        }}
      />
      <datalist id={listId}>
        {options.map((zone) => (
          <option key={zone} value={timeZoneLabel(zone)} />
        ))}
      </datalist>
      <span className="field-hint" id={hintId}>
        Type a city to search.
      </span>
    </div>
  );
}
