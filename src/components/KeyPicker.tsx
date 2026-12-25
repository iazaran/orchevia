// Choosing and adding a saved key. The value goes to the credential store of
// this computer and is never shown again (v1.2.0).
import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { getBackend, pairedBrowser } from '../lib/backend';
import { errorMessage } from '../lib/errors';
import { cleanHost, keyMayGoTo, keyNameProblem, type KeyInfo } from '../lib/keys';
import { Modal } from './Modal';
import { Notice } from './Notice';

/** The saved keys, and a way to read them again after a change. */
export function useKeys(): { keys: KeyInfo[] | null; reload: () => Promise<void> } {
  const [keys, setKeys] = useState<KeyInfo[] | null>(null);
  const reload = useCallback(async () => {
    try {
      setKeys(await getBackend().listKeys());
    } catch {
      // An older computer has no keys. The field then says there are none.
      setKeys([]);
    }
  }, []);
  useEffect(() => {
    let shown = true;
    void getBackend()
      .listKeys()
      .catch(() => [])
      .then((list) => {
        if (shown) setKeys(list);
      });
    return () => {
      shown = false;
    };
  }, []);
  return { keys, reload };
}

export function KeyForm({
  existing,
  name: startName = '',
  host = null,
  forApp = false,
  password = false,
  onClose,
  onSaved,
}: {
  /** Change this one; leave out to add a key. */
  existing?: KeyInfo;
  name?: string;
  /** The site the key is for, when the step already says it. */
  host?: string | null;
  /** The key goes to an app on this computer, so it needs no address. */
  forApp?: boolean;
  /** It is the password of a mailbox and not the key of a service. */
  password?: boolean;
  onClose: () => void;
  onSaved: (key: KeyInfo) => void;
}): React.JSX.Element {
  const id = useId();
  const [name, setName] = useState(existing?.name ?? startName);
  const [value, setValue] = useState('');
  const [hosts, setHosts] = useState(
    (existing?.hosts ?? (host ? [host] : [])).join('\n'),
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const title = existing
    ? `Change ${existing.name}`
    : password
      ? 'Add a password'
      : 'Add a key';

  const save = async (): Promise<void> => {
    const problem = keyNameProblem(name.trim());
    if (problem !== null) {
      setError(problem);
      return;
    }
    const list = hosts.split(/[\n,\s]+/).filter((text) => text !== '');
    const wrong = list.find((text) => cleanHost(text) === null);
    if (wrong !== undefined) {
      setError(`'${wrong}' is not an address. Write a host such as api.example.com.`);
      return;
    }
    setBusy(true);
    setError(null);
    try {
      if (!existing) {
        const taken = (await getBackend().listKeys()).some((k) => k.name === name.trim());
        if (taken)
          throw new Error('You already have a key with this name. Choose another name.');
      }
      onSaved(
        await getBackend().saveKey(name.trim(), value.trim() === '' ? null : value, list),
      );
    } catch (err) {
      setError(errorMessage(err));
      setBusy(false);
    }
  };

  return (
    <Modal label={title} onClose={onClose} closeLabel="Close" closeDisabled={busy}>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          void save();
        }}
      >
        <h3 className="modal-title">{title}</h3>
        <div className="modal-body">
          <p className="field-hint">
            {password
              ? 'Many providers want an app password here: a second password that is only for programs. You make it in the settings of your account and can remove it there at any time.'
              : 'A key is like a password that an online service gives you, so that programs can use it for you. You find it on the service’s website, often under Settings, API or Developer.'}
          </p>
          <div className="field">
            <label className="field-label" htmlFor={`${id}-name`}>
              Name
            </label>
            <input
              id={`${id}-name`}
              className="input"
              value={name}
              readOnly={existing !== undefined}
              required
              autoComplete="off"
              placeholder="weather"
              onChange={(e) => setName(e.target.value)}
            />
          </div>
          <div className="field">
            <label className="field-label" htmlFor={`${id}-value`}>
              {existing
                ? 'New key (leave empty to keep the saved one)'
                : password
                  ? 'Password'
                  : 'Key'}
            </label>
            <input
              id={`${id}-value`}
              className="input input-mono"
              type="password"
              value={value}
              required={existing === undefined}
              autoComplete="new-password"
              onChange={(e) => setValue(e.target.value)}
            />
            <span className="field-hint">
              It stays in this computer’s own password store. Orchevia does not show it
              again and does not put it in workflows, results or backups.
            </span>
          </div>
          <div className="field">
            <label className="field-label" htmlFor={`${id}-hosts`}>
              Where it may go{forApp ? ' (not needed for an app)' : ''}
            </label>
            <textarea
              id={`${id}-hosts`}
              className="textarea"
              rows={2}
              value={hosts}
              placeholder="api.example.com"
              onChange={(e) => setHosts(e.target.value)}
            />
            <span className="field-hint">
              One website for each line. A workflow can send it only there, so a wrong
              address cannot take it. <code>*.example.com</code> stands for every part of
              a website.
            </span>
          </div>
          {error !== null && (
            <Notice inline variant="error">
              {error}
            </Notice>
          )}
        </div>
        <div className="modal-footer">
          <button
            className="btn btn-ghost"
            type="button"
            onClick={onClose}
            disabled={busy}
          >
            Cancel
          </button>
          <button className="btn btn-primary" type="submit" disabled={busy}>
            {busy ? 'Saving…' : password ? 'Save password' : 'Save key'}
          </button>
        </div>
      </form>
    </Modal>
  );
}

export function KeyPicker({
  label,
  value,
  onChange,
  host = null,
  suggestedName = '',
  forApp = false,
  empty = 'Choose a key',
  password = false,
  required = false,
}: {
  label: string;
  value: string;
  onChange: (name: string) => void;
  /** The site the key goes to, to warn when the key may not go there. */
  host?: string | null;
  suggestedName?: string;
  forApp?: boolean;
  /** What no choice means. */
  empty?: string;
  password?: boolean;
  /** Save goes there while nothing is chosen. */
  required?: boolean;
}): React.JSX.Element {
  const id = useId();
  const { keys, reload } = useKeys();
  const [adding, setAdding] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const chosen = keys?.find((key) => key.name === value);
  const paired = pairedBrowser();
  // Saving a key takes a while. It goes into the step as that is then, and
  // nowhere when the step does not ask for a key any more.
  const choose = useRef<((name: string) => void) | null>(null);
  useLayoutEffect(() => {
    choose.current = onChange;
    return () => {
      choose.current = null;
    };
  });
  const blocked =
    !forApp && chosen !== undefined && host !== null && !keyMayGoTo(chosen.hosts, host);

  return (
    <div className="field">
      <label className="field-label" htmlFor={id}>
        {label}
      </label>
      <div className="step-row">
        <select
          id={id}
          className="input"
          value={value}
          aria-required={required || undefined}
          onChange={(e) => onChange(e.target.value)}
        >
          <option value="">{empty}</option>
          {value !== '' && keys !== null && chosen === undefined && (
            <option value={value}>{value} (not saved on this computer)</option>
          )}
          {(keys ?? []).map((key) => (
            <option key={key.name} value={key.name}>
              {key.name}
              {key.ending === '' ? '' : ` (ends in ${key.ending})`}
            </option>
          ))}
        </select>
        {!paired && (
          <button type="button" className="btn" onClick={() => setAdding(true)}>
            {password ? 'Add a password' : 'Add a key'}
          </button>
        )}
      </div>
      {paired && (
        <span className="field-hint">
          Add keys in the desktop app. They stay on that computer.
        </span>
      )}
      {blocked && (
        <Notice inline variant="warn">
          This key may not go to {host} yet.{' '}
          {!paired && (
            <button
              type="button"
              className="btn btn-ghost btn-inline"
              onClick={() => {
                setError(null);
                void getBackend()
                  .allowKeyHost(chosen.name, host)
                  .then(reload)
                  .catch((err: unknown) => {
                    setError(errorMessage(err));
                  });
              }}
            >
              Allow {host}
            </button>
          )}
        </Notice>
      )}
      {error !== null && (
        <Notice inline variant="error">
          {error}
        </Notice>
      )}
      {adding && (
        <KeyForm
          name={value !== '' && chosen === undefined ? value : suggestedName}
          host={host}
          forApp={forApp}
          password={password}
          onClose={() => setAdding(false)}
          onSaved={(key) => {
            setAdding(false);
            choose.current?.(key.name);
            void reload();
          }}
        />
      )}
    </div>
  );
}
