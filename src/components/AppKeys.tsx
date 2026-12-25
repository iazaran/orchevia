// The keys an app (MCP server) needs: chosen from the saved ones, and given to
// the app only while it runs (v1.2.0).
import { useState } from 'react';
import { variableNameOk } from '../lib/keys';
import { KeyPicker } from './KeyPicker';

export function AppKeys({
  value,
  needed,
  optional,
  onChange,
}: {
  /** Variable to key name. */
  value: Readonly<Record<string, string>>;
  needed: readonly string[];
  optional: readonly string[];
  onChange: (keys: Record<string, string>) => void;
}): React.JSX.Element {
  const [name, setName] = useState('');
  const own = Object.keys(value).filter(
    (variable) => !needed.includes(variable) && !optional.includes(variable),
  );
  const set = (variable: string, key: string): void => {
    onChange(
      Object.fromEntries(
        Object.entries({ ...value, [variable]: key }).filter(
          ([, chosen]) => chosen !== '',
        ),
      ),
    );
  };
  const valueOf = (variable: string): string =>
    Object.hasOwn(value, variable) ? (value[variable] ?? '') : '';
  const typed = name.trim();
  const picker = (variable: string, more = ''): React.JSX.Element => (
    <KeyPicker
      key={variable}
      label={variable + more}
      value={valueOf(variable)}
      suggestedName={variable}
      forApp
      empty={
        // Orchevia made these names up, so no computer has them.
        variable.startsWith('ORCHEVIA_')
          ? 'No key'
          : 'From my computer’s settings (shell)'
      }
      onChange={(key) => set(variable, key)}
    />
  );
  return (
    <fieldset className="field app-keys">
      <legend className="field-label">Keys and details this app needs</legend>
      <p className="field-hint">
        Save each one here, and the app gets it only while it works. The steps above say
        where to find them. An address or account name can be saved the same way.
      </p>
      {needed.map((variable) => picker(variable))}
      {optional.map((variable) => picker(variable, ' (optional)'))}
      {own.map((variable) => picker(variable))}
      <details className="step-more">
        <summary>Add another variable</summary>
        <div className="step-row">
          <input
            className="input input-mono"
            aria-label="Name of the variable"
            placeholder="SERVICE_API_KEY"
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
        </div>
        {variableNameOk(typed) &&
          !needed.includes(typed) &&
          !optional.includes(typed) &&
          !own.includes(typed) &&
          picker(typed)}
      </details>
    </fieldset>
  );
}
