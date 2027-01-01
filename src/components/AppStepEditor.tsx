// A step that does one thing in a business app: which connection, a small
// form, and a try (v1.2.0).
import { useId, useState } from 'react';
import { appStep, type AppChoice } from '../lib/app-choices';
import { getBackend, pairedBrowser } from '../lib/backend';
import {
  appActionProblems,
  appFamily,
  businessApp,
  connectionLabel,
  connectionProblem,
  deedGives,
  findConnection,
  isMicrosoftApp,
  knownAction,
  lacksPermission,
  type AppAction,
  type AppCompany,
  type AppConnection,
  type AppDeed,
  type BusinessApp,
  type TriedAppAction,
} from '../lib/business-apps';
import { HIGHEST_MOST, MOST, USUAL_MOST } from '../lib/business-fields';
import { errorMessage } from '../lib/errors';
import { shown } from '../lib/language';
import { rememberTry, sampleValues } from '../lib/step-values';
import { useNow } from '../lib/use-now';
import type { Workflow } from '../lib/workflow';
import { useAppStore } from '../store';
import { AppConnect, ChooseCompany } from './AppConnect';
import { AppFieldRow } from './AppFields';
import { AppPicker, NotTestedYet } from './AppPicker';
import { BrandIcon } from './BrandIcon';
import { confirmDialog } from './ConfirmDialog';
import { Notice } from './Notice';
import { useAppConnections } from './useAppConnections';
import './BusinessApps.css';

const SHOWN = 4000;
/** How many fields show at once when none of them is needed. */
const SHOWN_FIELDS = 3;

/** Which account or company the step works in, and what is missing for it. In a
 * draft it is for all steps of the app. */
export function ConnectionField({
  app,
  deeds,
  account,
  connections,
  reload,
  onChange,
  required = false,
}: {
  app: BusinessApp;
  deeds: readonly AppDeed[];
  account: string;
  /** Saving the form needs it: an attempt without one goes here. */
  required?: boolean;
  connections: AppConnection[];
  reload: () => Promise<void>;
  onChange: (account: string) => void;
}): React.JSX.Element {
  const id = useId();
  const [open, setOpen] = useState<'new' | 'change' | null>(null);
  const [companies, setCompanies] = useState<AppCompany[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const local = !pairedBrowser();
  const own = connections.filter((one) => one.app === appFamily(app));
  const chosen = findConnection(connections, app, account);
  const missing = account.trim() !== '' && chosen === undefined;
  const problem = account.trim() === '' ? null : connectionProblem(app, account, own);
  const lacks = chosen !== undefined && lacksPermission(app, chosen).length > 0;
  const noCompany =
    chosen !== undefined && app.who?.list !== undefined && !chosen.company;
  const needs = [...new Set(deeds.map((deed) => shown(deed.needs)))].join(' ');
  const personal = deeds.some((deed) => deed.work === true) && chosen?.personal === true;
  const microsoft = isMicrosoftApp(app);

  const connected = (connection: AppConnection): void => {
    setOpen(null);
    setCompanies(null);
    setError(null);
    onChange(connection.name);
    void reload();
  };
  const askCompanies = (): void => {
    if (chosen === undefined) return;
    getBackend()
      .checkAppConnection(app.id, chosen.name)
      .then((saved) => {
        if (saved.companies.length === 0) connected(saved.connection);
        else setCompanies(saved.companies);
      })
      .catch((err: unknown) => setError(errorMessage(err)));
  };

  return (
    <div className="field">
      <label className="field-label" htmlFor={id}>
        {microsoft ? 'Microsoft account' : `Connection to ${app.name}`}
      </label>
      <div className="step-row">
        <select
          id={id}
          className="input"
          value={chosen?.name ?? account}
          aria-required={required || undefined}
          aria-describedby={`${id}-help`}
          onChange={(e) => {
            setError(null);
            onChange(e.target.value);
          }}
        >
          <option value="">
            {own.length === 0 ? 'Nothing connected yet' : 'Choose a connection'}
          </option>
          {missing && <option value={account}>{account} (not on this computer)</option>}
          {own.map((one) => (
            <option key={one.name} value={one.name}>
              {connectionLabel(one)}
            </option>
          ))}
        </select>
        {local && (
          <button
            type="button"
            className={own.length === 0 ? 'btn btn-primary' : 'btn'}
            onClick={() => setOpen('new')}
          >
            {own.length === 0
              ? `Connect ${microsoft ? 'Microsoft' : app.name}`
              : 'Connect another one'}
          </button>
        )}
      </div>
      <span className="field-hint" id={`${id}-help`}>
        {deeds.length === 1
          ? `What this step needs: ${needs}`
          : `What these steps need: ${needs}`}
      </span>
      {!local && (
        <span className="field-hint">
          Connect apps in the desktop app. Keys and sign-ins stay on that computer.
        </span>
      )}
      {personal && (
        <Notice inline variant="warn">
          Microsoft does not offer this for personal accounts such as Outlook.com. Choose
          an account of a company or a school.
        </Notice>
      )}
      {problem !== null && (
        <Notice inline variant="warn">
          {lacks && (chosen.problem ?? '') === ''
            ? `${chosen.name} may not use ${app.name} yet.`
            : problem}{' '}
          {local && lacks && (
            <button type="button" className="btn" onClick={() => setOpen('change')}>
              Sign in to allow it
            </button>
          )}
          {local && !lacks && noCompany && (
            <button type="button" className="btn" onClick={askCompanies}>
              Choose the company
            </button>
          )}
          {local && !lacks && !noCompany && chosen !== undefined && (
            <button type="button" className="btn" onClick={() => setOpen('change')}>
              {microsoft ? 'Sign in again' : 'Change the connection'}
            </button>
          )}
        </Notice>
      )}
      {error !== null && (
        <Notice inline variant="error">
          {error}
        </Notice>
      )}
      {open !== null && (
        <AppConnect
          app={app}
          connections={connections}
          {...(open === 'change' && chosen !== undefined && { existing: chosen })}
          onClose={() => setOpen(null)}
          onConnected={connected}
        />
      )}
      {companies !== null && chosen !== undefined && (
        <ChooseCompany
          app={app}
          connection={chosen}
          companies={companies}
          onClose={() => setCompanies(null)}
          onChosen={connected}
        />
      )}
    </div>
  );
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const shownValue = (value: unknown): string =>
  value === null || value === undefined
    ? ''
    : typeof value === 'string'
      ? value
      : JSON.stringify(value);

/** What the app answered: a table for a list, names and values for one. */
function AppAnswer({
  deed,
  output,
}: {
  deed: AppDeed;
  output: string;
}): React.JSX.Element {
  let found: unknown = null;
  try {
    found = JSON.parse(output);
  } catch {
    // Some answers are a text.
  }
  const rows = Array.isArray(found) ? found.filter(isRecord) : [];
  const names = [...new Set(rows.flatMap((row) => Object.keys(row)))];
  const labels = new Map(
    deedGives(deed)
      .filter(({ name }) => Object.hasOwn(deed.results, name))
      .map(({ name, label }) => [name, label]),
  );
  if (deed.list !== undefined && names.length > 0)
    return (
      <div
        className="table-wrap app-answer"
        role="region"
        aria-label="What it found"
        tabIndex={0}
      >
        <table>
          <thead>
            <tr>
              {names.map((name) => (
                <th key={name} scope="col" dir="auto">
                  {labels.get(name) ?? name}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((row, at) => (
              // The rows stay in the order of the app.
              <tr key={at}>
                {names.map((name) => (
                  <td key={name} dir="auto">
                    {shownValue(row[name])}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    );
  if (isRecord(found))
    return (
      <dl className="app-answer app-one">
        {Object.entries(found).map(([name, value]) => (
          <div key={name}>
            <dt>{labels.get(name) ?? name}</dt>
            <dd dir="auto">{shownValue(value)}</dd>
          </div>
        ))}
      </dl>
    );
  return (
    <pre className="step-sample" tabIndex={0} dir="auto">
      {output.length > SHOWN ? `${output.slice(0, SHOWN)}\n…` : output}
    </pre>
  );
}

/** Reading actions are tried for real. Others are only shown, in a rehearsal. */
function TryAction({
  workflow,
  nodeId,
  app,
  deed,
  action,
  ready,
}: {
  workflow: Workflow;
  nodeId: string;
  app: BusinessApp;
  deed: AppDeed;
  action: AppAction;
  ready: boolean;
}): React.JSX.Element {
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<TriedAppAction | null>(null);
  const [error, setError] = useState<string | null>(null);
  if (deed.reads !== true || deed.file !== undefined)
    return (
      <div className="field">
        <button
          type="button"
          className="btn"
          onClick={() => useAppStore.getState().setPendingIntent({ kind: 'rehearse' })}
        >
          Rehearse the workflow
        </button>
        <span className="field-hint">
          {deed.file === undefined
            ? `This step changes something in ${app.name}, so it is not tried from here.`
            : 'This step saves a file, so it is not tried from here.'}{' '}
          A rehearsal reads your real data and shows what the step would do, without doing
          it.
        </span>
      </div>
    );
  const tryIt = async (): Promise<void> => {
    setBusy(true);
    setError(null);
    setResult(null);
    try {
      const got = await getBackend().tryAppAction(action, await sampleValues(workflow));
      setResult(got);
      rememberTry(workflow.id, nodeId, got.output, got.values);
    } catch (err) {
      setError(errorMessage(err));
    }
    setBusy(false);
  };
  return (
    <>
      <div className="field">
        <button
          type="button"
          className="btn"
          disabled={busy || !ready}
          onClick={() => {
            void tryIt();
          }}
        >
          {busy ? `Asking ${app.name}…` : 'Try it now'}
        </button>
        <span className="field-hint">
          {ready
            ? `Reads it once${deed.list === undefined ? '' : ', up to 20 entries,'} and shows what later steps get. It changes nothing.`
            : 'Choose a connection and fill in what is needed. Then you can try it.'}
        </span>
      </div>
      {error !== null && (
        <Notice inline variant="error">
          {error}
        </Notice>
      )}
      {result !== null && (
        <div className="field" role="status">
          <span className="field-label">What later steps get</span>
          {deed.list !== undefined && (
            <span className="field-hint">
              {result.count === 0
                ? `${app.name} found nothing.`
                : `${String(result.count)} found.`}
              {result.more ? ` ${app.name} has more. A run reads more of them.` : ''}
            </span>
          )}
          {result.count > 0 && <AppAnswer deed={deed} output={result.output} />}
        </div>
      )}
    </>
  );
}

/** The other fields. They stay open while the person empties the last one. */
function MoreFields({
  count,
  used,
  children,
}: {
  count: number;
  used: boolean;
  children: React.ReactNode;
}): React.JSX.Element {
  const [open] = useState(used);
  return (
    <details className="step-more" open={open}>
      <summary>More you can fill in ({count})</summary>
      {children}
    </details>
  );
}

export function AppStepEditor({
  workflow,
  nodeId,
  action,
  onChange,
  onOther,
}: {
  workflow: Workflow;
  nodeId: string;
  action: AppAction;
  onChange: (action: AppAction) => void;
  /** Read a web page or ask another service instead. */
  onOther: () => void;
}): React.JSX.Element {
  const { connections, reload } = useAppConnections();
  const [picking, setPicking] = useState(false);
  const known = knownAction(action);
  const filled = Object.values(action.fields).some((text) => text.trim() !== '');
  const now = useNow({ action, onChange });

  const pick = async ({ app, deed, fields: said }: AppChoice): Promise<void> => {
    if (
      filled &&
      (app.id !== action.app || deed.id !== action.action) &&
      !(await confirmDialog({
        title: 'Replace what this step does?',
        message:
          'Fields that the new action has too keep what you wrote. The others go. You can undo it.',
        confirmLabel: 'Replace it',
      }))
    )
      return;
    setPicking(false);
    // The step can have changed while the question was open.
    const { action: old, onChange: change } = now();
    const before = businessApp(old.app);
    const same = before !== undefined && appFamily(before) === appFamily(app);
    const own = (connections ?? []).filter((one) => one.app === appFamily(app));
    change({
      app: app.id,
      action: deed.id,
      account: same ? old.account : own.length === 1 ? (own[0]?.name ?? '') : '',
      fields: {
        ...said,
        ...Object.fromEntries(
          Object.entries(old.fields).filter(
            ([name]) =>
              deed.fields.some((field) => field.name === name) ||
              (name === MOST && deed.list !== undefined),
          ),
        ),
      },
    });
  };
  const picker = picking && (
    <AppPicker
      connections={connections ?? []}
      {...(known !== null && { startWith: known.app })}
      onClose={() => setPicking(false)}
      onPick={(choice) => {
        void pick(choice);
      }}
    />
  );
  if (known === null)
    return (
      <>
        <Notice inline variant="warn">
          This version of Orchevia does not know this action. The workflow may come from a
          newer one. Update Orchevia, or choose another action.
        </Notice>
        <div className="field">
          <button type="button" className="btn" onClick={() => setPicking(true)}>
            Choose an action
          </button>
        </div>
        {picker}
      </>
    );

  const { app, deed } = known;
  const set = (name: string, value: string): void => {
    const { [name]: _before, ...rest } = action.fields;
    onChange({ ...action, fields: value === '' ? rest : { ...rest, [name]: value } });
  };
  const needed = (name: string): boolean => (deed.oneOf ?? []).includes(name);
  const must = deed.fields.filter((one) => one.required === true || needed(one.name));
  // A search without a field that it needs still shows what to search by.
  const first = must.length > 0 ? must : deed.fields.slice(0, SHOWN_FIELDS);
  const more = deed.fields.filter((one) => !first.includes(one));
  const row = (field: AppDeed['fields'][number]): React.JSX.Element => (
    <AppFieldRow
      key={`${app.id}/${deed.id}/${field.name}`}
      field={field}
      value={action.fields[field.name] ?? ''}
      workflow={workflow}
      nodeId={nodeId}
      onChange={(value) => set(field.name, value)}
    />
  );
  const list = deed.list !== undefined;
  const gives = deedGives(deed);
  const extra = more.length + (list ? 1 : 0);
  const used = [...more.map(({ name }) => name), MOST].some(
    (name) => (action.fields[name] ?? '') !== '',
  );
  const ready =
    action.account.trim() !== '' &&
    connectionProblem(app, action.account, connections ?? []) === null &&
    appActionProblems(action).every(([hint]) => hint);

  return (
    <div className="app-step">
      <div className="service-head app-head">
        <BrandIcon kind="mcp" id={app.id} name={app.name} size={34} />
        <div>
          <strong>{deed.name}</strong>
          <span className="field-hint">{app.name}</span>
        </div>
        <button type="button" className="btn btn-inline" onClick={() => setPicking(true)}>
          Change
        </button>
      </div>
      <p className="field-hint">{deed.help}</p>
      <NotTestedYet app={app} deed={deed} />
      {deed.careful !== undefined && (
        <Notice inline variant="warn">
          {deed.careful}
        </Notice>
      )}
      {connections !== null && (
        <ConnectionField
          app={app}
          deeds={[deed]}
          account={action.account}
          connections={connections}
          reload={reload}
          onChange={(account) => onChange({ ...action, account })}
        />
      )}
      {(deed.oneOf ?? []).length > 1 && (
        <p className="field-hint">Fill in at least one of these.</p>
      )}
      {first.map(row)}
      {extra > 0 && (
        <MoreFields key={`${app.id}/${deed.id}/more`} count={extra} used={used}>
          {more.map(row)}
          {list && (
            <AppFieldRow
              field={{
                name: MOST,
                label: 'How many at most',
                type: 'whole',
                default: String(USUAL_MOST),
                help: `Up to ${String(HIGHEST_MOST)}. The result says when there are more.`,
              }}
              value={action.fields[MOST] ?? ''}
              workflow={workflow}
              nodeId={nodeId}
              onChange={(value) => set(MOST, value)}
            />
          )}
        </MoreFields>
      )}
      {deed.note !== undefined && <p className="field-hint">{deed.note}</p>}
      <TryAction
        key={`${app.id}/${deed.id}`}
        workflow={workflow}
        nodeId={nodeId}
        app={app}
        deed={deed}
        action={action}
        ready={ready}
      />
      <details className="step-more">
        <summary>What the next steps can use</summary>
        <p className="field-hint">
          Choose these by name in a later step, under “Insert a result or input”.
        </p>
        <ul className="app-gives">
          {gives.map(({ name, label, example }) => (
            <li key={name}>
              <strong>{label}</strong>{' '}
              <span>{name === 'text' ? 'for a message' : `such as ${example}`}</span>
            </li>
          ))}
          <li>
            <strong>{list ? 'The whole list' : 'The whole result'}</strong>{' '}
            <span>
              {list ? 'for a list step, a table or an AI' : 'for a table or an AI'}
            </span>
          </li>
        </ul>
        {list && (
          <p className="field-hint">
            The single values are there only when exactly one entry was found. For
            several, use the whole list.
          </p>
        )}
      </details>
      <button type="button" className="btn btn-ghost btn-inline" onClick={onOther}>
        Use a web page or another service instead
      </button>
      {picker}
    </div>
  );
}

/** From a web request to a ready action of a business app. */
export function BusinessAppButton({
  onPick,
}: {
  onPick: (action: AppAction) => void;
}): React.JSX.Element {
  const { connections } = useAppConnections();
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" className="btn app-more" onClick={() => setOpen(true)}>
        Choose a business app
      </button>
      <span className="field-hint">
        Ready actions for Odoo, Excel, Stripe and others, such as a draft invoice.
      </span>
      {open && (
        <AppPicker
          connections={connections ?? []}
          onClose={() => setOpen(false)}
          onPick={(choice) => {
            setOpen(false);
            onPick(appStep(choice, connections ?? []).config.appAction);
          }}
        />
      )}
    </>
  );
}
