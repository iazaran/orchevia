import { useEffect, useState } from 'react';
import {
  ACCESS_LEVELS,
  activityLabel,
  groupedCode,
  type AccessLevel,
  type BrowserActivity,
} from '../lib/access';
import { getBackend } from '../lib/backend';
import type { BrowserMember, WorkspaceAction, WorkspaceView } from '../lib/connected';
import { errorMessage } from '../lib/errors';
import { formatRelative, formatTime } from '../lib/time';
import { confirmDialog } from './ConfirmDialog';
import { Icon } from './Icon';
import { QrCode } from './QrCode';
import { Notice } from './Notice';

type Act = (action: WorkspaceAction) => Promise<void>;

function nameOf(browser: BrowserMember): string {
  if (browser.name) return browser.name;
  if (browser.paired) return 'Paired browser';
  return browser.kind.toLowerCase() === 'mobile' ? 'Phone or tablet' : 'Computer';
}
function when(at: number): string {
  return formatTime(new Date(at).toISOString());
}

function ago(at: number): string {
  return formatRelative(new Date(at).toISOString());
}

/** Choose what a browser may do, with what each choice means. */
export function LevelChoice({
  name,
  label,
  value,
  disabled,
  onChange,
}: {
  /** Groups the radio buttons; unique on the page. */
  name: string;
  label: string;
  value: AccessLevel;
  disabled: boolean;
  onChange: (level: AccessLevel) => void;
}): React.JSX.Element {
  return (
    <fieldset className="level-choice" disabled={disabled}>
      <legend>{label}</legend>
      {ACCESS_LEVELS.map((item) => (
        <label key={item.value}>
          <input
            type="radio"
            name={name}
            checked={value === item.value}
            onChange={() => {
              onChange(item.value);
            }}
          />
          <span>
            <strong>{item.label}</strong>
            <span className="field-hint">{item.hint}</span>
          </span>
        </label>
      ))}
    </fieldset>
  );
}

function Waiting({
  browser,
  grant,
  busy,
  act,
}: {
  browser: BrowserMember;
  grant: string;
  busy: boolean;
  act: Act;
}): React.JSX.Element {
  // A phone rarely needs more, and more can be given later.
  const [level, setLevel] = useState<AccessLevel>('operate');
  const code = browser.code ?? '';
  return (
    <li className="browser-waiting">
      <div>
        <b>{nameOf(browser)}</b>
        <p className="field-hint">Asked {when(browser.created)}</p>
      </div>
      <p>
        Compare this code with the one in that browser:{' '}
        <code className="browser-code">{groupedCode(code)}</code>
      </p>
      <LevelChoice
        name={`level-${browser.id}`}
        label="This browser may"
        value={level}
        disabled={busy}
        onChange={setLevel}
      />
      <div className="browser-actions">
        <button
          className="btn btn-primary"
          disabled={busy}
          onClick={() =>
            void act({ type: 'allowBrowser', grant, id: browser.id, level, code })
          }
        >
          The codes match, approve
        </button>
        <button
          className="btn btn-ghost danger-hover"
          disabled={busy}
          onClick={() => void act({ type: 'revokeBrowser', grant, id: browser.id })}
        >
          Decline
        </button>
      </div>
    </li>
  );
}

function Approved({
  browser,
  grant,
  busy,
  act,
}: {
  browser: BrowserMember & { level: AccessLevel };
  grant: string;
  busy: boolean;
  act: Act;
}): React.JSX.Element {
  const name = nameOf(browser);
  const change = async (level: AccessLevel): Promise<void> => {
    const more = level === 'full';
    if (
      more &&
      !(await confirmDialog({
        title: `Give ${name} full control?`,
        message:
          'It can then change workflows, agents, automations and settings, and run any command with your permissions.',
        confirmLabel: 'Give full control',
        danger: true,
      }))
    )
      return;
    await act({
      type: 'allowBrowser',
      grant,
      id: browser.id,
      level,
      code: browser.code ?? '',
    });
  };
  const revoke = async (): Promise<void> => {
    if (
      await confirmDialog({
        title: 'Revoke this browser?',
        message: `${name} loses its access, its alerts and its pending changes. It can ask again after a new sign-in, and then waits for your approval. Other browsers stay connected.`,
        confirmLabel: 'Revoke browser',
        danger: true,
      })
    )
      await act({ type: 'revokeBrowser', grant, id: browser.id });
  };
  return (
    <li className="settings-row access-row">
      <div>
        <b>{name}</b>{' '}
        <code className="browser-id" title="The start of its id, as in the history below">
          {browser.id.slice(0, 12)}
        </code>
        <p className="field-hint browser-times">
          {browser.seen ? (
            <span title={when(browser.seen)}>Last opened {ago(browser.seen)}</span>
          ) : null}
          <span title={when(browser.created)}>Added {ago(browser.created)}</span>
        </p>
      </div>
      <select
        className="select"
        aria-label={`What ${name} may do`}
        value={browser.level}
        disabled={busy}
        onChange={(event) => {
          const next = ACCESS_LEVELS.find((item) => item.value === event.target.value);
          if (next !== undefined) void change(next.value);
        }}
      >
        {ACCESS_LEVELS.map((item) => (
          <option key={item.value} value={item.value}>
            {item.label}
          </option>
        ))}
      </select>
      <button
        className="btn btn-ghost danger-hover"
        disabled={busy}
        aria-label={`Revoke browser ${name}`}
        onClick={() => void revoke()}
      >
        Revoke browser
      </button>
    </li>
  );
}

/** What browsers did here. It is read when the person opens it. */
function Activity({ browsers }: { browsers: BrowserMember[] }): React.JSX.Element {
  const [open, setOpen] = useState(false);
  const [browser, setBrowser] = useState('');
  const [entries, setEntries] = useState<BrowserActivity[] | null>(null);
  const [issue, setIssue] = useState('');
  // Every look at the workspace brings a new list that mostly says the same.
  const known = JSON.stringify(browsers);
  useEffect(() => {
    if (!open) return;
    let current = true;
    getBackend()
      .listBrowserActivity(browser === '' ? null : browser, 100)
      .then((list) => {
        if (!current) return;
        setEntries(list);
        setIssue('');
      })
      .catch((error: unknown) => {
        if (current) setIssue(errorMessage(error));
      });
    return () => {
      current = false;
    };
    // It changes with each approval, which is also an entry, and when one of them
    // was here.
  }, [open, browser, known]);
  return (
    <details
      className="browser-history"
      onToggle={(event) => {
        setOpen(event.currentTarget.open);
      }}
    >
      <summary>What browsers did here</summary>
      <p className="field-hint">
        Kept on this computer for up to 90 days. It lists changes, runs and approvals, not
        what was only read, and never inputs or answers.
      </p>
      {browsers.length > 1 && (
        <select
          className="select"
          aria-label="Show the activity of"
          value={browser}
          onChange={(event) => {
            setBrowser(event.target.value);
            // What is there belongs to the choice before.
            setEntries(null);
            setIssue('');
          }}
        >
          <option value="">All browsers</option>
          {browsers.map((item) => (
            <option key={item.id} value={item.id}>
              {nameOf(item)} · {item.id.slice(0, 12)}
            </option>
          ))}
        </select>
      )}
      {issue !== '' && (
        <Notice variant="error" inline>
          {issue}
        </Notice>
      )}
      {entries?.length === 0 && <p className="field-hint">Nothing yet.</p>}
      {entries !== null && entries.length > 0 && (
        <ul className="browser-activity">
          {entries.map((entry) => (
            <li key={entry.id}>
              <span>
                <strong>{activityLabel(entry.action)}</strong>
                {entry.detail === '' ? '' : ` · ${entry.detail}`}
                {!entry.ok && <span className="browser-refused"> · Did not work</span>}
              </span>
              <span className="field-hint browser-times">
                <span>{when(entry.at)}</span>
                <span>{entry.name}</span>
              </span>
            </li>
          ))}
        </ul>
      )}
    </details>
  );
}

/** Everyone who may use Full workspace, and who asks to. */
export function BrowserList({
  members,
  grant,
  busy,
  act,
  link = null,
  account = '',
}: {
  members: NonNullable<WorkspaceView['members']>;
  grant: string;
  busy: boolean;
  act: Act;
  /** The page of this computer on the website, to open on another device. */
  link?: string | null;
  account?: string;
}): React.JSX.Element {
  const waiting = members.browsers.filter((browser) => browser.level === null);
  const approved = members.browsers.flatMap((browser) =>
    browser.level === null ? [] : [{ ...browser, level: browser.level }],
  );
  return (
    <>
      {waiting.length > 0 && (
        <section className="browser-asking" aria-labelledby="browsers-waiting">
          <h4 id="browsers-waiting">
            <Icon name="alert" /> Waiting for your approval ({waiting.length})
          </h4>
          <p className="field-hint">
            Approve only a browser that you just opened yourself. If you do not know it,
            decline it and check who can sign in to your account.
          </p>
          <ul>
            {waiting.map((browser) => (
              <Waiting
                key={browser.id}
                browser={browser}
                grant={grant}
                busy={busy}
                act={act}
              />
            ))}
          </ul>
        </section>
      )}
      <section className="browser-list" aria-labelledby="browsers-approved">
        <h4 id="browsers-approved">Approved browsers ({approved.length})</h4>
        {approved.length > 0 ? (
          <ul>
            {approved.map((browser) => (
              <Approved
                key={browser.id}
                browser={browser}
                grant={grant}
                busy={busy}
                act={act}
              />
            ))}
          </ul>
        ) : (
          <p className="field-hint">
            {members.accepting
              ? 'Sign in to Orchevia Web on your phone or another computer. It then appears here for your approval.'
              : 'Allow new browsers before signing in on another device.'}
          </p>
        )}
        {members.accepting && link !== null && (
          <details className="add-browser">
            <summary>Add a phone or another computer</summary>
            <div className="pair-qr">
              <QrCode
                text={link}
                label="Link to this computer for the camera of a phone"
              />
              <p>
                Scan this with the camera of the phone and sign in as <bdi>{account}</bdi>
                . The phone shows a code and waits here until you approve it. On another
                computer, open <bdi>{new URL(link).host}</bdi> and sign in.
              </p>
            </div>
          </details>
        )}
      </section>
      <div className="settings-row access-row" data-enabled={members.accepting}>
        <div>
          <b>New browsers · {members.accepting ? 'May ask' : 'Paused'}</b>
          <p className="field-hint">
            {members.accepting
              ? 'A browser that signs in to your account waits here until you approve it.'
              : 'No other browser can ask. After you resume, new browsers must sign in again.'}
          </p>
        </div>
        <button
          className="btn"
          disabled={busy}
          onClick={() =>
            void act({ type: 'acceptBrowsers', grant, enabled: !members.accepting })
          }
        >
          {members.accepting ? 'Pause new browsers' : 'Allow new browsers'}
        </button>
      </div>
      <Activity browsers={members.browsers} />
    </>
  );
}
