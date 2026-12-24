import { useEffect, useState } from 'react';
import { getBackend } from '../lib/backend';
import { errorMessage } from '../lib/errors';
import type { Example } from '../lib/examples';
import type { MadeUpWord } from '../lib/routine';
import { KINDS } from '../lib/share-copy';
import { inputInWords, type Workflow } from '../lib/workflow';
import { Notice } from './Notice';

/** The words with the values of the person, for texts on this page. */
const swapped = (text: string, words: readonly MadeUpWord[]): string =>
  [...words]
    .filter(({ value }) => value !== '')
    .sort((a, b) => b.value.length - a.value.length)
    .reduce((made, { value, word }) => made.split(value).join(word), text);

/** A name that no other example has. */
function newName(names: readonly string[]): string {
  const first = 'A made-up example';
  let name = first;
  for (let number = 2; names.includes(name); number += 1)
    name = `${first} ${String(number)}`;
  return name;
}

/** A made-up example from a real one: the same work with other values. */
export function MakeUpExample({
  example,
  workflow,
  names,
  onMade,
  onCancel,
}: {
  example: Example;
  workflow: Workflow;
  /** The names of the examples that exist. */
  names: readonly string[];
  onMade: (example: Example) => void;
  onCancel: () => void;
}): React.JSX.Element {
  const [words, setWords] = useState<MadeUpWord[] | null>(null);
  const [name, setName] = useState(() => newName(names));
  const [own, setOwn] = useState('');
  const [read, setRead] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    getBackend()
      .exampleWords(example.id)
      .then((found) => {
        if (alive) setWords(found);
      })
      .catch((err: unknown) => {
        if (!alive) return;
        setWords([]);
        setError(errorMessage(err));
      });
    return () => {
      alive = false;
    };
  }, [example.id]);
  if (words === null) return <p role="status">Looking for private details…</p>;
  const change = (at: number, word: string): void => {
    setRead(false);
    setWords(words.map((one, i) => (i === at ? { ...one, word } : one)));
  };
  const addOwn = (): void => {
    const value = own.trim();
    if (value === '' || words.some((one) => one.value === value)) return;
    setRead(false);
    setWords([...words, { kind: 'person', value, word: '' }]);
    setOwn('');
  };
  const values = Object.entries(example.inputs).filter(([, value]) => value !== '');
  const { text, actions } = example.expected;
  const empty = words.some(({ word }) => word.trim() === '');
  const make = (): void => {
    setBusy(true);
    setError(null);
    getBackend()
      .makeUpExample(example.id, name, words)
      .then(onMade)
      .catch((err: unknown) => setError(errorMessage(err)))
      .finally(() => setBusy(false));
  };
  return (
    <section className="routine-step" aria-label={`Made up from “${example.name}”`}>
      <h4 dir="auto">Made up from “{example.name}”</h4>
      <p>
        Orchevia puts other values in their place, everywhere in the example. The real
        example stays as it is. Rules look for the values, and rules miss things, so add
        what they missed.
      </p>
      <fieldset className="routine-plain" disabled={busy}>
        <legend className="sr-only">Values that change</legend>
        {words.length === 0 ? (
          <p className="field-hint">
            The rules found nothing private. Look yourself, too.
          </p>
        ) : (
          <ul className="routine-words">
            {words.map((one, at) => (
              <li key={one.value}>
                <label htmlFor={`made-up-${String(at)}`}>
                  <small className="field-hint">{KINDS[one.kind].word}</small>{' '}
                  <strong dir="auto">{one.value}</strong> becomes
                </label>
                <input
                  id={`made-up-${String(at)}`}
                  className="input"
                  dir="auto"
                  value={one.word}
                  onChange={(e) => change(at, e.target.value)}
                />
              </li>
            ))}
          </ul>
        )}
        <div className="routine-add">
          <label className="routine-field">
            <span>Another word to change</span>
            <input
              className="input"
              dir="auto"
              value={own}
              onChange={(e) => setOwn(e.target.value)}
              onKeyDown={(e) => {
                if (e.key !== 'Enter') return;
                e.preventDefault();
                addOwn();
              }}
            />
          </label>
          <button
            type="button"
            className="btn"
            disabled={own.trim() === ''}
            onClick={addOwn}
          >
            Add it
          </button>
        </div>
        <label className="routine-field">
          <span>Name of the new example</span>
          <input
            className="input"
            dir="auto"
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
        </label>
        <details className="preview-details" open>
          <summary>How it reads then</summary>
          <dl className="example-values example-body">
            {values.map(([key, value]) => (
              <div key={key}>
                <dt dir="auto">
                  {workflow.inputs?.find((input) => input.name === key)?.label ?? key}
                </dt>
                <dd dir="auto">{swapped(inputInWords(value), words)}</dd>
              </div>
            ))}
            {text.trim() !== '' && (
              <div>
                <dt>The expected result</dt>
                <dd dir="auto">{swapped(text, words)}</dd>
              </div>
            )}
            {actions.map((act, at) => (
              <div key={String(at)}>
                <dt dir="auto">{swapped(act.what, words)}</dt>
                <dd dir="auto">{swapped(act.text, words)}</dd>
              </div>
            ))}
          </dl>
        </details>
        <label className="routine-pick">
          <input
            type="checkbox"
            checked={read}
            onChange={(e) => setRead(e.target.checked)}
          />
          <span>I read it, and nothing in it is about a real person or company</span>
        </label>
      </fieldset>
      {error !== null && (
        <Notice inline variant="error">
          {error}
        </Notice>
      )}
      <div className="routine-actions">
        <button
          type="button"
          className="btn btn-primary"
          disabled={busy || !read || empty || name.trim() === ''}
          onClick={make}
        >
          Make this example
        </button>
        <button type="button" className="btn" disabled={busy} onClick={onCancel}>
          Back
        </button>
      </div>
      {empty && <p className="field-hint">Give each value another one first.</p>}
    </section>
  );
}
