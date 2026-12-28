// Signing in to Outlook or Microsoft 365. It happens on Microsoft's own page
// in the browser, so no password is ever typed here (v1.2.0).
import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { getBackend } from '../lib/backend';
import { errorMessage } from '../lib/errors';
import {
  outlookAppProblem,
  type OutlookAccount,
  type OutlookApp,
  type OutlookSetup,
} from '../lib/outlook';
import { Modal } from './Modal';
import { Notice } from './Notice';
import { WorkspaceLoader } from './WorkspaceLoader';
import './Mailboxes.css';

/** What Orchevia does there and what the permission would allow. */
function Rights(): React.JSX.Element {
  return (
    <ul className="mailbox-rights">
      <li>
        <strong>Reads mails</strong> of the folder that you choose, to start a workflow.
        They stay unread and where they are.
      </li>
      <li>
        <strong>Writes drafts</strong> of replies. You read them in Outlook and send them
        yourself. Orchevia never sends.
      </li>
      <li>
        Microsoft has no smaller permission for drafts. Its own page therefore says that
        an app with it could also change and delete mails. Orchevia does neither.
      </li>
    </ul>
  );
}

/** The registration that a company made itself. */
function OwnApp({
  setup,
  onSaved,
}: {
  setup: OutlookSetup;
  onSaved: (setup: OutlookSetup) => void;
}): React.JSX.Element {
  const id = useId();
  const [own, setOwn] = useState<OutlookApp>(setup.own);
  const [said, setSaid] = useState<{ text: string; wrong: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  const save = (): void => {
    const problem = outlookAppProblem(own);
    if (problem !== null) {
      setSaid({ text: problem, wrong: true });
      return;
    }
    setBusy(true);
    getBackend()
      .saveOutlookApp(own)
      .then((next) => {
        setOwn(next.own);
        setSaid({
          text:
            next.own.clientId === ''
              ? 'Saved. No registration of a company is used.'
              : 'Saved. The next sign-in uses this registration.',
          wrong: false,
        });
        onSaved(next);
      })
      .catch((err: unknown) => setSaid({ text: errorMessage(err), wrong: true }))
      .finally(() => setBusy(false));
  };
  const field = (name: keyof OutlookApp, label: string): React.JSX.Element => (
    <div className="field">
      <label className="field-label" htmlFor={`${id}-${name}`}>
        {label}
      </label>
      <input
        id={`${id}-${name}`}
        className="input input-mono"
        value={own[name]}
        placeholder="00001111-aaaa-2222-bbbb-3333cccc4444"
        spellCheck={false}
        autoComplete="off"
        onChange={(e) => {
          setSaid(null);
          setOwn({ ...own, [name]: e.target.value });
        }}
      />
    </div>
  );
  return (
    <details className="mailbox-advanced">
      <summary>Advanced: a registration of your company</summary>
      <p className="field-hint">
        Some companies allow only apps that they registered themselves. Their
        administrator then gives you these two numbers. Leave both empty otherwise.
      </p>
      {field('clientId', 'Application ID')}
      {field('tenant', 'Directory ID (optional)')}
      <button type="button" className="btn" disabled={busy} onClick={save}>
        {busy ? 'Saving…' : 'Save these numbers'}
      </button>
      {said !== null && (
        <Notice inline variant={said.wrong ? 'error' : 'info'}>
          {said.text}
        </Notice>
      )}
    </details>
  );
}

function NotYet(): React.JSX.Element {
  return (
    <>
      <Notice inline variant="warn">
        This version of Orchevia cannot sign in to Microsoft yet.
      </Notice>
      <p>These ways work today:</p>
      <ul className="mailbox-rights">
        <li>
          <strong>Forward the mails</strong> that you need from Outlook to a mailbox at
          another provider, such as Gmail. Then choose “Another mailbox (IMAP)”.
        </li>
        <li>
          <strong>Put files into a folder.</strong> The automation “A file arrives” starts
          a workflow for each one.
        </li>
      </ul>
    </>
  );
}

/** What a step in Excel, OneDrive or the calendar needs besides mail. */
export interface MorePermission {
  /** The name of the app, such as Excel. */
  app: string;
  scopes: string[];
  /** The same in plain words. */
  allows: string;
}

export function OutlookSignIn({
  account,
  more,
  note,
  onClose,
  onConnected,
}: {
  /** Sign in to this mailbox again; leave out to connect another one. */
  account?: Pick<OutlookAccount, 'id' | 'address'>;
  /** Asks Microsoft for this too. Without it, only for mail. */
  more?: MorePermission;
  /** What to know about the app that needs it. */
  note?: ReactNode;
  onClose: () => void;
  onConnected: (account: OutlookAccount) => void;
}): React.JSX.Element {
  const [setup, setSetup] = useState<OutlookSetup | null>(null);
  const [step, setStep] = useState<'read' | 'opening' | 'waiting'>('read');
  const [link, setLink] = useState('');
  const [error, setError] = useState<string | null>(null);
  const title =
    account === undefined
      ? 'Connect Outlook or Microsoft 365'
      : more === undefined
        ? `Sign in again to ${account.address}`
        : `Allow ${more.app} for ${account.address}`;
  /** Counts up with each try, so an earlier one cannot answer for it. */
  const tries = useRef(0);
  const going = useRef(false);

  useEffect(() => {
    let shown = true;
    getBackend()
      .outlookSetup()
      .then((found) => {
        if (shown) setSetup(found);
      })
      .catch((err: unknown) => {
        if (shown) setError(errorMessage(err));
      });
    return () => {
      shown = false;
      // A closed window waits for nobody.
      tries.current += 1;
      if (going.current)
        void getBackend()
          .cancelOutlookSignIn()
          .catch(() => {});
    };
  }, []);

  const stop = (): void => {
    tries.current += 1;
    going.current = false;
    setStep('read');
    void getBackend()
      .cancelOutlookSignIn()
      .catch(() => {});
  };

  const start = async (): Promise<void> => {
    const mine = (tries.current += 1);
    const current = (): boolean => tries.current === mine;
    setError(null);
    setStep('opening');
    going.current = true;
    try {
      const page = await (more === undefined
        ? getBackend().beginOutlookSignIn(account?.id)
        : getBackend().beginOutlookSignIn(account?.id, more.scopes));
      if (!current()) return;
      setLink(page);
      setStep('waiting');
      const done = getBackend().finishOutlookSignIn();
      // Shown while waiting: the page may still be opened by hand.
      if (page !== '')
        getBackend()
          .openLink(page)
          .catch((err: unknown) => {
            if (current()) setError(errorMessage(err));
          });
      const connected = await done;
      if (!current()) return;
      going.current = false;
      if (connected === null) setStep('read');
      else onConnected(connected);
    } catch (err) {
      if (!current()) return;
      going.current = false;
      setStep('read');
      setError(errorMessage(err));
    }
  };

  const ready = setup?.canSignIn === true;
  return (
    <Modal label={title} onClose={onClose} closeLabel="Close">
      <h3 className="modal-title">{title}</h3>
      <div className="modal-body mailbox-sign-in">
        {setup === null ? (
          error === null && <WorkspaceLoader>One moment…</WorkspaceLoader>
        ) : step === 'waiting' ? (
          <div role="status">
            <p>
              <strong>Go on in your browser.</strong> Microsoft’s page is open there. Sign
              in, agree, and come back here.
            </p>
            <p className="field-hint">This window waits for up to 10 minutes.</p>
          </div>
        ) : ready ? (
          <>
            <p>
              You sign in on Microsoft’s own page, in your browser. Orchevia never sees
              your password.
            </p>
            {more !== undefined && (
              <>
                <p>
                  Your step works in {more.app}. So Microsoft’s page asks for one more
                  permission: <strong>{more.allows}</strong>. Orchevia uses it only in the
                  steps that you make.
                </p>
                {note}
                <p>The connection also has what mailboxes need:</p>
              </>
            )}
            <Rights />
          </>
        ) : (
          <NotYet />
        )}
        {error !== null && (
          <Notice inline variant="error">
            {error}
          </Notice>
        )}
        {ready && step === 'waiting' && (
          <details className="mailbox-advanced">
            <summary>Microsoft says that an administrator has to approve it?</summary>
            <p className="field-hint">
              Your company decides which apps may read its{' '}
              {more === undefined ? 'mail' : 'data'}. Ask its administrator to allow
              Orchevia with the permission “
              {['Mail.ReadWrite', ...(more?.scopes ?? [])].join('” and “')}”, then sign in
              here once more.
            </p>
          </details>
        )}
        {setup !== null && step === 'read' && <OwnApp setup={setup} onSaved={setSetup} />}
      </div>
      <div className="modal-footer">
        <button
          type="button"
          className="btn btn-ghost"
          onClick={step === 'waiting' ? stop : onClose}
        >
          {step === 'waiting' ? 'Stop waiting' : ready ? 'Cancel' : 'Close'}
        </button>
        {step === 'waiting' && link !== '' && (
          <button
            type="button"
            className="btn"
            onClick={() => {
              setError(null);
              getBackend()
                .openLink(link)
                .catch((err: unknown) => setError(errorMessage(err)));
            }}
          >
            Open the page again
          </button>
        )}
        {ready && step !== 'waiting' && (
          <button
            type="button"
            className="btn btn-primary"
            disabled={step === 'opening'}
            onClick={() => {
              void start();
            }}
          >
            {step === 'opening' ? 'Opening…' : 'Sign in at Microsoft'}
          </button>
        )}
      </div>
    </Modal>
  );
}
