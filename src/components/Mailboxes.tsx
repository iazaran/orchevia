// Connected Outlook mailboxes: the list in Settings, and choosing one with its
// folder in an automation or a step (v1.2.0).
import { useCallback, useEffect, useId, useState } from 'react';
import { getBackend, mayEdit, pairedBrowser } from '../lib/backend';
import { BUSINESS_APPS, isMicrosoftApp } from '../lib/business-apps';
import { errorMessage } from '../lib/errors';
import { shown as inWords } from '../lib/language';
import {
  outlookAccessPage,
  type OutlookAccount,
  type OutlookFolder,
} from '../lib/outlook';
import { useAppStore } from '../store';
import { confirmDialog } from './ConfirmDialog';
import { Icon } from './Icon';
import { Notice, useNoticeMessage } from './Notice';
import { OutlookSignIn } from './OutlookSignIn';
import { WorkspaceLoader } from './WorkspaceLoader';
import './Mailboxes.css';

/** The connected mailboxes, and a way to read them again after a change. */
export function useMailboxes(): {
  mailboxes: OutlookAccount[] | null;
  reload: () => Promise<void>;
} {
  const [mailboxes, setMailboxes] = useState<OutlookAccount[] | null>(null);
  const read = useCallback(
    // A browser without full access may not ask, and an older computer has none.
    async () =>
      mayEdit()
        ? getBackend()
            .listOutlookAccounts()
            .catch(() => [])
        : [],
    [],
  );
  const reload = useCallback(async () => setMailboxes(await read()), [read]);
  useEffect(() => {
    let shown = true;
    void read().then((list) => {
      if (shown) setMailboxes(list);
    });
    return () => {
      shown = false;
    };
  }, [read]);
  return { mailboxes, reload };
}

export type MailWay = 'outlook' | 'imap';

const WAYS: { id: MailWay; title: string; help: string; icon: 'inbox' | 'key' }[] = [
  {
    id: 'outlook',
    title: 'Outlook or Microsoft 365',
    help: 'Sign in at Microsoft. Also for Hotmail and Live, at home or at work.',
    icon: 'inbox',
  },
  {
    id: 'imap',
    title: 'Another mailbox (IMAP)',
    help: 'Gmail, iCloud, GMX, your own domain: with a password for programs.',
    icon: 'key',
  },
];

/** The two ways to a mailbox, side by side. */
export function MailWays({
  value,
  onPick,
}: {
  /** The way that is chosen; leave out when each card does something. */
  value?: MailWay;
  onPick: (way: MailWay) => void;
}): React.JSX.Element {
  const label = useId();
  return (
    <div className="mail-ways" role="group" aria-labelledby={label}>
      <span id={label} className={value === undefined ? 'sr-only' : 'field-label'}>
        Which mailbox?
      </span>
      <div className="choice-grid">
        {WAYS.map(({ id, title, help, icon }) => (
          <button
            key={id}
            type="button"
            className="choice-card"
            aria-pressed={value === undefined ? undefined : value === id}
            onClick={() => onPick(id)}
          >
            <span className="choice-card-icon">
              <Icon name={icon} />
            </span>
            <span className="choice-card-text">
              <strong>{title}</strong>
              <span>{help}</span>
            </span>
          </button>
        ))}
      </div>
    </div>
  );
}

/** Choose a connected mailbox, or connect one. */
export function MailboxPicker({
  label,
  value,
  onChange,
  arriving,
  required = false,
}: {
  label: string;
  value: string;
  onChange: (id: string) => void;
  /** Offers a value of the run in place of one mailbox. */
  arriving?: { value: string; label: string };
  /** Save goes there while none is chosen. */
  required?: boolean;
}): React.JSX.Element {
  const id = useId();
  const { mailboxes, reload } = useMailboxes();
  const [signingIn, setSigningIn] = useState<OutlookAccount | 'new' | null>(null);
  const chosen = mailboxes?.find((one) => one.id === value);
  const known = value === '' || value === arriving?.value || chosen !== undefined;
  const paired = pairedBrowser();
  const none = mailboxes?.length === 0;
  return (
    <div className="field">
      <label className="field-label" htmlFor={id}>
        {label}
      </label>
      <div className="step-row mailbox-row">
        <select
          id={id}
          className="input"
          value={value}
          aria-required={required || undefined}
          onChange={(e) => onChange(e.target.value)}
        >
          {(value === '' || arriving === undefined) && (
            <option value="">
              {none ? 'No mailbox is connected yet' : 'Choose a mailbox'}
            </option>
          )}
          {arriving !== undefined && (
            <option value={arriving.value}>{arriving.label}</option>
          )}
          {!known && (
            <option value={value}>
              {mailboxes === null
                ? 'Your mailbox'
                : value.includes('{{')
                  ? `The value ${value}`
                  : 'A mailbox that is not connected here'}
            </option>
          )}
          {(mailboxes ?? []).map((one) => (
            <option key={one.id} value={one.id}>
              {one.address}
              {one.problem === undefined ? '' : ' (sign in again)'}
            </option>
          ))}
        </select>
        {!paired && (
          <button
            type="button"
            className={none ? 'btn btn-primary' : 'btn'}
            onClick={() => setSigningIn('new')}
          >
            {none ? 'Connect Outlook' : 'Connect another'}
          </button>
        )}
      </div>
      {paired && (
        <span className="field-hint">
          Connect mailboxes in the desktop app. They stay on that computer.
        </span>
      )}
      {chosen?.problem !== undefined && (
        <Notice inline variant="warn">
          Microsoft asks you to sign in to {chosen.address} again.{' '}
          {paired ? (
            'Do it on the computer, in Settings under Apps.'
          ) : (
            <button
              type="button"
              className="btn btn-ghost btn-inline"
              onClick={() => setSigningIn(chosen)}
            >
              Sign in again
            </button>
          )}
        </Notice>
      )}
      {signingIn !== null && (
        <OutlookSignIn
          {...(signingIn === 'new' ? {} : { account: signingIn })}
          onClose={() => setSigningIn(null)}
          onConnected={(account) => {
            setSigningIn(null);
            void reload();
            onChange(account.id);
          }}
        />
      )}
    </div>
  );
}

/** Choose the folder of a connected mailbox by its name. */
export function MailboxFolder({
  account,
  value,
  name,
  onChange,
}: {
  account: string;
  value: string;
  /** What the chosen folder was called. */
  name: string | undefined;
  onChange: (folder: OutlookFolder) => void;
}): React.JSX.Element {
  const id = useId();
  const [again, setAgain] = useState(0);
  const about = `${account}\n${String(again)}`;
  const [read, setRead] = useState<{
    about: string;
    folders: OutlookFolder[];
    error: string | null;
  } | null>(null);
  useEffect(() => {
    if (account === '') return;
    let shown = true;
    getBackend()
      .listOutlookFolders(account)
      .then((folders) => {
        if (shown) setRead({ about, folders, error: null });
      })
      .catch((err: unknown) => {
        if (shown) setRead({ about, folders: [], error: errorMessage(err) });
      });
    return () => {
      shown = false;
    };
  }, [account, about]);
  const now = read?.about === about ? read : null;
  const folders = now?.folders ?? [];
  const known = folders.some((folder) => folder.id === value);
  return (
    <div className="field">
      <label className="field-label" htmlFor={id}>
        Folder
      </label>
      <select
        id={id}
        className="input"
        value={value}
        onChange={(e) => {
          const folder = folders.find((one) => one.id === e.target.value);
          if (folder !== undefined) onChange(folder);
        }}
      >
        {!known && (
          <option value={value}>
            {value === ''
              ? 'Inbox'
              : now !== null && now.error === null
                ? `${name ?? 'A folder'} (no longer there)`
                : (name ?? 'The chosen folder')}
          </option>
        )}
        {folders.map((folder) => (
          <option key={folder.id} value={folder.id}>
            {folder.name}
          </option>
        ))}
      </select>
      {account !== '' && now === null && (
        <span className="field-hint" role="status">
          Reading your folders…
        </span>
      )}
      {now !== null && now.error !== null && (
        <Notice inline variant="warn">
          The folders could not be read. {now.error}{' '}
          <button
            type="button"
            className="btn btn-ghost btn-inline"
            onClick={() => setAgain((n) => n + 1)}
          >
            Try again
          </button>
        </Notice>
      )}
    </div>
  );
}

const MICROSOFT_APPS = BUSINESS_APPS.filter(isMicrosoftApp);
/** The apps that the person allowed besides mail. */
const allowedApps = ({ more = [] }: OutlookAccount): string[] =>
  MICROSOFT_APPS.filter(({ signIn }) =>
    (signIn.scopes ?? []).every((scope) => more.includes(scope)),
  ).map((app) => app.name);

/** Settings › Apps › Mailboxes. */
export function MailboxSection(): React.JSX.Element {
  const { mailboxes, reload } = useMailboxes();
  const workflows = useAppStore((s) => s.workflows);
  const watchers = useAppStore((s) => s.watchers);
  const setView = useAppStore((s) => s.setView);
  const setPendingAutomation = useAppStore((s) => s.setPendingAutomation);
  const [signingIn, setSigningIn] = useState<OutlookAccount | 'new' | null>(null);
  const [checking, setChecking] = useState<string | null>(null);
  const [left, setLeft] = useState<OutlookAccount | null>(null);
  const [message, setMessage, variant, event] = useNoticeMessage();
  const local = !pairedBrowser();

  const usedBy = ({ id, address }: OutlookAccount): string[] => [
    ...workflows
      .filter((w) =>
        w.definition.nodes.some(
          ({ config: { draft, appAction } }) =>
            draft?.account === id ||
            (appAction !== undefined &&
              MICROSOFT_APPS.some((app) => app.id === appAction.app) &&
              appAction.account.trim().toLowerCase() === address.toLowerCase()),
        ),
      )
      .map((w) => w.name),
    ...watchers
      .filter((watcher) => watcher.mailbox?.account === id)
      .map((watcher) => `${watcher.name} (automation)`),
  ];

  const check = async (account: OutlookAccount): Promise<void> => {
    setChecking(account.id);
    try {
      await getBackend().checkOutlookAccount(account.id);
      setMessage(`${account.address} works.`);
    } catch (err) {
      setMessage(`${account.address}: ${errorMessage(err)}`, 'error');
    }
    // A look can also find that the person has to sign in again.
    await reload();
    setChecking(null);
  };

  const disconnect = async (account: OutlookAccount): Promise<void> => {
    const users = usedBy(account);
    const ok = await confirmDialog({
      title: `Disconnect ${account.address}?`,
      message: `Orchevia forgets how to open this mailbox. Your mails and drafts stay in Outlook.${
        users.length === 0
          ? ''
          : ` These stop working until you connect it again: ${users.join(', ')}.`
      }`,
      confirmLabel: 'Disconnect',
      danger: true,
    });
    if (!ok) return;
    try {
      await getBackend().disconnectOutlookAccount(account.id);
      setLeft(account);
    } catch (err) {
      setMessage(errorMessage(err), 'error');
    }
    await reload();
  };

  const pick = (way: MailWay): void => {
    if (way === 'outlook') {
      setSigningIn('new');
      return;
    }
    // Such a mailbox belongs to the automation that reads it.
    if (workflows.length === 0) {
      // A ready helper asks for its mailbox right after it was made.
      useAppStore.getState().setTemplateQuery(inWords('mail'));
      setView('templates');
      return;
    }
    setPendingAutomation({
      kind: 'watcher',
      workflowId: '',
      preset: { kind: 'newMail', mailbox: { host: '', user: '', key: '' } },
      nothingSaved: true,
    });
    setView('automations');
  };

  const access = left === null ? null : outlookAccessPage(left);
  return (
    <section
      id="settings-mailboxes"
      className="settings-card"
      aria-labelledby="settings-mailboxes-title"
      tabIndex={-1}
    >
      <h2 id="settings-mailboxes-title" className="section-title">
        Mailboxes
      </h2>
      <p className="field-hint">
        A new mail can start a workflow, and a step can prepare the reply in the same
        conversation. Orchevia never sends a mail from your mailbox.
      </p>
      {message !== null && (
        <Notice variant={variant} eventId={event} onDismiss={() => setMessage(null)}>
          {message}
        </Notice>
      )}
      {left !== null && access !== null && (
        <Notice inline onDismiss={() => setLeft(null)}>
          {left.address} is disconnected here. Microsoft remembers your permission until
          you remove it there. {access.how}{' '}
          <button
            type="button"
            className="btn btn-ghost btn-inline"
            onClick={() => {
              getBackend()
                .openLink(access.url)
                .catch((err: unknown) => setMessage(errorMessage(err), 'error'));
            }}
          >
            Open Microsoft’s page
          </button>
        </Notice>
      )}
      {mailboxes === null ? (
        <WorkspaceLoader>Reading your mailboxes…</WorkspaceLoader>
      ) : (
        mailboxes.length > 0 && (
          <ul className="alert-channels">
            {mailboxes.map((account) => {
              const users = usedBy(account);
              return (
                <li key={account.id}>
                  <div className="alert-channel-name">
                    <strong>{account.address}</strong>
                    <span className="field-hint">
                      {account.name === '' ? '' : `${account.name} · `}
                      {account.personal ? 'Outlook' : 'Microsoft 365'}
                    </span>
                    <span className="field-hint">
                      Reads mail and writes drafts. Orchevia never sends.
                    </span>
                    {allowedApps(account).length > 0 && (
                      <span className="field-hint">
                        Your steps may also use {allowedApps(account).join(', ')}.
                      </span>
                    )}
                    <span className="field-hint">
                      {users.length === 0
                        ? 'Not used yet'
                        : `Used by ${users.join(', ')}`}
                    </span>
                    {account.problem !== undefined && (
                      <span className="alert-channel-error">
                        Microsoft asks you to sign in again. Until then, nothing is read
                        or written here.
                      </span>
                    )}
                  </div>
                  <div className="alert-channel-actions mailbox-actions">
                    {account.problem !== undefined && local && (
                      <button
                        className="btn btn-primary"
                        aria-label={`Sign in again to ${account.address}`}
                        onClick={() => setSigningIn(account)}
                      >
                        Sign in again
                      </button>
                    )}
                    <button
                      className="btn btn-ghost"
                      aria-label={`Check ${account.address}`}
                      disabled={checking !== null}
                      onClick={() => {
                        void check(account);
                      }}
                    >
                      {checking === account.id ? 'Checking…' : 'Check'}
                    </button>
                    {local && (
                      <button
                        className="btn btn-ghost danger-hover"
                        aria-label={`Disconnect ${account.address}`}
                        onClick={() => {
                          void disconnect(account);
                        }}
                      >
                        Disconnect
                      </button>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
        )
      )}
      {local ? (
        <>
          <h3 className="mail-ways-title">Connect a mailbox</h3>
          <MailWays onPick={pick} />
          <p className="field-hint">
            Gmail and other mailboxes belong to what they start. Choosing one opens that
            form: you enter the mailbox and say which workflow its mails start.
          </p>
        </>
      ) : (
        <p className="field-hint">
          Mailboxes stay on the paired computer. Connect or disconnect them in the desktop
          app.
        </p>
      )}
      {signingIn !== null && (
        <OutlookSignIn
          {...(signingIn === 'new' ? {} : { account: signingIn })}
          onClose={() => setSigningIn(null)}
          onConnected={(account) => {
            setSigningIn(null);
            setLeft(null);
            setMessage(`${account.address} is connected.`);
            void reload();
          }}
        />
      )}
    </section>
  );
}
