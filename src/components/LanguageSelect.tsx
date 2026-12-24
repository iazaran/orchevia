import { useId } from 'react';
import { pairedBrowser } from '../lib/backend';
import { isLanguage, LANGUAGES, useLanguage } from '../lib/language';
import { chooseLanguage } from '../lib/language-choice';
import './LanguageSelect.css';

/** The language of the app: in Settings, at the first start and in the web workspace. */
export function LanguageSelect({
  label = 'Language',
  onError,
}: {
  label?: string;
  onError?: (error: unknown) => void;
}): React.JSX.Element {
  const id = useId();
  const { choice } = useLanguage();
  return (
    <div className="language-select">
      <label className="field-hint" htmlFor={id}>
        {label}
      </label>
      <select
        id={id}
        className="select"
        value={choice}
        onChange={(event) => {
          const { value } = event.target;
          void chooseLanguage(isLanguage(value) ? value : 'system').catch(
            (error: unknown) => onError?.(error),
          );
        }}
      >
        <option value="system">
          {pairedBrowser() === null ? 'As on this computer' : 'As on this device'}
        </option>
        {LANGUAGES.map(({ id: value, name }) => (
          // Everybody finds the own language by its own name.
          <option key={value} value={value} lang={value} translate="no">
            {name}
          </option>
        ))}
      </select>
    </div>
  );
}
