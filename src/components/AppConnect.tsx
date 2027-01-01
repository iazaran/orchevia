// Connecting a business app: a key that is pasted once, or a sign-in in the
// browser. The key goes to the password store of the computer (v1.2.0).
import { useEffect, useId, useRef, useState } from 'react';
import { getBackend } from '../lib/backend';
import {
  connectionNameProblem,
  findConnection,
  isMicrosoftApp,
  SAGE_CALLBACK,
  type AppCompany,
  type AppConnection,
  type AppField,
  type BusinessApp,
  type SavedAppConnection,
} from '../lib/business-apps';
import { appFieldProblem } from '../lib/business-fields';
import { errorMessage } from '../lib/errors';
import { uniqueName } from '../lib/unique-name';
import { NotTestedYet } from './AppPicker';
import { BrandIcon } from './BrandIcon';
import { CopyButton } from './CopyButton';
import { Modal } from './Modal';
import { Notice } from './Notice';
import { OutlookSignIn } from './OutlookSignIn';
import './BusinessApps.css';

function openPage(link: string, onError: (problem: string) => void): void {
  getBackend()
    .openLink(link)
    .catch((err: unknown) => onError(errorMessage(err)));
}

/** Where the person finds the key, in the words of the app. */
function KeyHelp({
  app,
  open,
  onError,
}: {
  app: BusinessApp;
  open: boolean;
  onError: (problem: string) => void;
}): React.JSX.Element {
  const { steps, link, note, keyLabel } = app.signIn;
  return (
    <details className="app-key-help" open={open}>
      <summary>{keyLabel}: where do I find it?</summary>
      <ol>
        {steps.map((step) => (
          <li key={step}>{step}</li>
        ))}
      </ol>
      {app.signIn.kind === 'sage' && (
        <p className="app-callback">
          Callback address: <code>{SAGE_CALLBACK}</code>{' '}
          <CopyButton
            className="btn btn-ghost btn-inline"
            text={SAGE_CALLBACK}
            label="Copy the address"
          />
        </p>
      )}
      {note !== undefined && <p className="field-hint">{note}</p>}
      <p className="app-links">
        {link !== undefined && (
          <button type="button" className="btn" onClick={() => openPage(link, onError)}>
            Open the page in {app.name}
          </button>
        )}
        <button
          type="button"
          className="btn btn-ghost btn-inline"
          onClick={() => openPage(app.docs, onError)}
        >
          Read the help of {app.name}
        </button>
      </p>
    </details>
  );
}

function SettingField({
  field,
  value,
  onChange,
}: {
  field: AppField;
  value: string;
  onChange: (value: string) => void;
}): React.JSX.Element {
  const id = useId();
  const described = field.help === undefined ? {} : { 'aria-describedby': `${id}-help` };
  return (
    <div className="field">
      <label className="field-label" htmlFor={id}>
        {field.label}
        {field.required === true ? '' : ' (optional)'}
      </label>
      {field.choices === undefined ? (
        <input
          id={id}
          className="input"
          value={value}
          placeholder={field.example ?? ''}
          spellCheck={false}
          autoComplete="off"
          {...described}
          onChange={(e) => onChange(e.target.value)}
        />
      ) : (
        <select
          id={id}
          className="input"
          value={value || (field.default ?? '')}
          {...described}
          onChange={(e) => onChange(e.target.value)}
        >
          {field.choices.map((choice) => (
            <option key={choice.value} value={choice.value}>
              {choice.label}
            </option>
          ))}
        </select>
      )}
      {field.help !== undefined && (
        <span className="field-hint" id={`${id}-help`}>
          {field.help}
        </span>
      )}
    </div>
  );
}

/** One key can open several companies. The step works in one of them. */
export function ChooseCompany({
  app,
  connection,
  companies,
  onClose,
  onChosen,
}: {
  app: BusinessApp;
  connection: AppConnection;
  companies: AppCompany[];
  onClose: () => void;
  onChosen: (connection: AppConnection) => void;
}): React.JSX.Element {
  const id = useId();
  const [company, setCompany] = useState(connection.company?.id ?? '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const save = (): void => {
    setBusy(true);
    setError(null);
    getBackend()
      .chooseAppCompany(app.id, connection.name, company)
      .then(onChosen)
      .catch((err: unknown) => {
        setError(errorMessage(err));
        setBusy(false);
      });
  };
  const title = `Which company in ${app.name}?`;
  return (
    <Modal label={title} onClose={onClose} closeLabel="Close" closeDisabled={busy}>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          save();
        }}
      >
        <h3 className="modal-title">{title}</h3>
        <div className="modal-body">
          <fieldset className="app-companies">
            <legend>
              This connection opens more than one company. Steps with “{connection.name}”
              work only in the one that you choose.
            </legend>
            {companies.map((one) => (
              <label key={one.id}>
                <input
                  type="radio"
                  name={`${id}-company`}
                  checked={company === one.id}
                  onChange={() => setCompany(one.id)}
                />
                <span dir="auto">{one.name || `Company ${one.id}`}</span>
              </label>
            ))}
          </fieldset>
          <p className="field-hint">
            For another company, make a second connection with a name of its own.
          </p>
          {error !== null && (
            <Notice inline variant="error">
              {error}
            </Notice>
          )}
        </div>
        <div className="modal-footer">
          <button
            type="button"
            className="btn btn-ghost"
            disabled={busy}
            onClick={onClose}
          >
            Decide later
          </button>
          <button
            type="submit"
            className="btn btn-primary"
            disabled={busy || company === ''}
          >
            {busy ? 'One moment…' : 'Use this company'}
          </button>
        </div>
      </form>
    </Modal>
  );
}

interface ConnectProps {
  app: BusinessApp;
  /** What this computer has already. */
  connections: readonly AppConnection[];
  /** Change this one, or let it do more. Leave out to connect another one. */
  existing?: AppConnection;
  onClose: () => void;
  onConnected: (connection: AppConnection) => void;
}

/** Connects an app in the way that it asks for. */
export function AppConnect(props: ConnectProps): React.JSX.Element {
  const { app, existing, onClose, onConnected } = props;
  if (!isMicrosoftApp(app)) return <KeyConnect {...props} />;
  const { scopes = [], allows = '' } = app.signIn;
  return (
    <OutlookSignIn
      {...(existing?.mailbox !== undefined && {
        account: { id: existing.mailbox, address: existing.name },
      })}
      more={{ app: app.name, scopes, allows }}
      note={<NotTestedYet app={app} />}
      onClose={onClose}
      onConnected={(account) =>
        onConnected({
          app: 'microsoft',
          name: account.address,
          settings: {},
          mailbox: account.id,
          personal: account.personal,
          allowed: account.more ?? [],
        })
      }
    />
  );
}

function KeyConnect({
  app,
  connections,
  existing,
  onClose,
  onConnected,
}: ConnectProps): React.JSX.Element {
  const id = useId();
  const signsIn = app.signIn.kind === 'sage';
  const [name, setName] = useState(
    () =>
      existing?.name ??
      uniqueName(
        app.name,
        connections.filter((one) => one.app === app.id).map((one) => one.name),
      ),
  );
  const [settings, setSettings] = useState<Record<string, string>>(
    existing?.settings ?? {},
  );
  const [key, setKey] = useState('');
  const [second, setSecond] = useState('');
  const [step, setStep] = useState<'form' | 'checking' | 'waiting'>('form');
  const [link, setLink] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState<SavedAppConnection | null>(null);
  /** Counts up with each try, so an earlier one cannot answer for it. */
  const tries = useRef(0);
  const waits = useRef(false);
  const errorRef = useRef<HTMLDivElement>(null);
  const { keyLabel } = app.signIn;
  const title =
    existing === undefined ? `Connect ${app.name}` : `Change “${existing.name}”`;

  useEffect(
    () => () => {
      // A closed window waits for nobody.
      tries.current += 1;
      if (waits.current)
        void getBackend()
          .cancelAppSignIn()
          .catch(() => {});
    },
    [],
  );
  useEffect(() => {
    if (error !== null) errorRef.current?.scrollIntoView({ block: 'nearest' });
  }, [error]);

  const problem = (): string | null => {
    const nameProblem = connectionNameProblem(name);
    if (nameProblem !== null) return nameProblem;
    if (existing === undefined && findConnection(connections, app, name) !== undefined)
      return `You already have a connection to ${app.name} with this name. Choose another name.`;
    for (const field of app.settings ?? []) {
      const wrong = appFieldProblem(field, settings[field.name] ?? '');
      if (wrong !== null) return wrong;
    }
    if (existing !== undefined) return null;
    if (key.trim() === '') return `Paste the ${keyLabel}.`;
    return app.signIn.second !== undefined && second.trim() === ''
      ? `Paste the ${app.signIn.second.label}.`
      : null;
  };

  const connect = async (): Promise<void> => {
    const wrong = problem();
    setError(wrong);
    if (wrong !== null) return;
    const mine = (tries.current += 1);
    const current = (): boolean => tries.current === mine;
    const made = {
      app: app.id,
      name: name.trim(),
      settings,
      key: key.trim() === '' ? null : key.trim(),
      ...(app.signIn.second !== undefined &&
        second.trim() !== '' && { second: second.trim() }),
    };
    setStep('checking');
    try {
      let done: SavedAppConnection | null;
      if (signsIn) {
        waits.current = true;
        const page = await getBackend().beginAppSignIn(made);
        if (!current()) return;
        setLink(page);
        setStep('waiting');
        const finished = getBackend().finishAppSignIn();
        if (page !== '')
          openPage(page, (text) => {
            if (current()) setError(text);
          });
        done = await finished;
        waits.current = false;
      } else done = await getBackend().saveAppConnection(made);
      if (!current()) return;
      setKey('');
      setSecond('');
      if (done === null) setStep('form');
      else if (done.companies.length > 0) setSaved(done);
      else onConnected(done.connection);
    } catch (err) {
      if (!current()) return;
      waits.current = false;
      setStep('form');
      setError(errorMessage(err));
    }
  };

  const stop = (): void => {
    tries.current += 1;
    waits.current = false;
    setStep('form');
    void getBackend()
      .cancelAppSignIn()
      .catch(() => {});
  };

  if (saved !== null)
    return (
      <ChooseCompany
        app={app}
        connection={saved.connection}
        companies={saved.companies}
        // It is saved. The step says that a company is missing.
        onClose={() => onConnected(saved.connection)}
        onChosen={onConnected}
      />
    );

  const busy = step === 'checking';
  return (
    <Modal label={title} onClose={onClose} closeLabel="Close" closeDisabled={busy}>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          void connect();
        }}
      >
        <h3 className="modal-title app-title">
          <BrandIcon kind="mcp" id={app.id} name={app.name} size={28} />
          {title}
        </h3>
        <div className="modal-body">
          {step === 'waiting' ? (
            <div role="status">
              <p>
                <strong>Go on in your browser.</strong> The page of {app.name} is open
                there. Sign in, agree, and come back here.
              </p>
              <p className="field-hint">This window waits for up to 10 minutes.</p>
            </div>
          ) : (
            <>
              <NotTestedYet app={app} />
              <KeyHelp app={app} open={existing === undefined} onError={setError} />
              {(app.settings ?? []).map((field) => (
                <SettingField
                  key={field.name}
                  field={field}
                  value={settings[field.name] ?? ''}
                  onChange={(value) => setSettings({ ...settings, [field.name]: value })}
                />
              ))}
              <div className="field">
                <label className="field-label" htmlFor={`${id}-key`}>
                  {existing === undefined
                    ? keyLabel
                    : `${keyLabel} (leave empty to keep the saved one)`}
                </label>
                <input
                  id={`${id}-key`}
                  className="input input-mono"
                  type="password"
                  value={key}
                  autoComplete="new-password"
                  aria-describedby={`${id}-key-help`}
                  onChange={(e) => setKey(e.target.value)}
                />
                <span className="field-hint" id={`${id}-key-help`}>
                  It stays in this computer’s own password store and goes only to{' '}
                  {app.name}. Orchevia does not show it again and does not put it in
                  workflows, results or backups.
                </span>
              </div>
              {app.signIn.second !== undefined && (
                <div className="field">
                  <label className="field-label" htmlFor={`${id}-second`}>
                    {existing === undefined
                      ? app.signIn.second.label
                      : `${app.signIn.second.label} (leave empty to keep the saved one)`}
                  </label>
                  <input
                    id={`${id}-second`}
                    className="input input-mono"
                    type="password"
                    value={second}
                    autoComplete="new-password"
                    aria-describedby={`${id}-second-help`}
                    onChange={(e) => setSecond(e.target.value)}
                  />
                  <span className="field-hint" id={`${id}-second-help`}>
                    {app.signIn.second.help}
                  </span>
                </div>
              )}
              <div className="field">
                <label className="field-label" htmlFor={`${id}-name`}>
                  Name of this connection
                </label>
                <input
                  id={`${id}-name`}
                  className="input"
                  dir="auto"
                  value={name}
                  readOnly={existing !== undefined}
                  autoComplete="off"
                  aria-describedby={`${id}-name-help`}
                  onChange={(e) => setName(e.target.value)}
                />
                <span className="field-hint" id={`${id}-name-help`}>
                  You choose it by this name in your steps. With two companies, name each
                  connection after one.
                </span>
              </div>
            </>
          )}
          <div ref={errorRef}>
            {error !== null && (
              <Notice inline variant="error">
                {error}
              </Notice>
            )}
          </div>
        </div>
        <div className="modal-footer">
          {step === 'waiting' ? (
            <>
              {link !== '' && (
                <button
                  type="button"
                  className="btn"
                  onClick={() => {
                    setError(null);
                    openPage(link, setError);
                  }}
                >
                  Open the page again
                </button>
              )}
              <button type="button" className="btn btn-ghost" onClick={stop}>
                Stop waiting
              </button>
            </>
          ) : (
            <>
              <button
                type="button"
                className="btn btn-ghost"
                disabled={busy}
                onClick={onClose}
              >
                Cancel
              </button>
              <button type="submit" className="btn btn-primary" disabled={busy}>
                {busy
                  ? `Asking ${app.name}…`
                  : signsIn
                    ? `Sign in to ${app.name}`
                    : existing === undefined
                      ? 'Connect'
                      : 'Save'}
              </button>
            </>
          )}
        </div>
      </form>
    </Modal>
  );
}
