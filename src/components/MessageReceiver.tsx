// The small program on the free Cloudflare account of the person that takes the
// messages of Meta and Microsoft until this computer fetches them (v1.5.0).
import { useEffect, useId, useState } from 'react';
import { getBackend } from '../lib/backend';
import type { AppConnection } from '../lib/business-apps';
import { RECEIVER_TOKEN_LINK, serviceName, type ReceiverInfo } from '../lib/chats';
import { errorMessage } from '../lib/errors';
import { confirmDialog } from './ConfirmDialog';
import { CopyButton } from './CopyButton';
import { Modal } from './Modal';
import { Notice, useNoticeMessage } from './Notice';

function openPage(link: string, onError: (problem: string) => void): void {
  getBackend()
    .openLink(link)
    .catch((err: unknown) => onError(errorMessage(err)));
}

function SetUp({
  onClose,
  onDone,
}: {
  onClose: () => void;
  onDone: (info: ReceiverInfo) => void;
}): React.JSX.Element {
  const id = useId();
  const [token, setToken] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const title = 'Set up your free receiver';
  const save = (): void => {
    if (token.trim() === '') {
      setError('Paste the token of Cloudflare.');
      return;
    }
    setBusy(true);
    setError(null);
    getBackend()
      .setUpMessageReceiver(token.trim())
      .then(onDone)
      .catch((err: unknown) => {
        setError(errorMessage(err));
        setBusy(false);
      });
  };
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
          <p>
            Meta and Microsoft send messages only to an address on the internet, and your
            computer has none. Orchevia puts a small program into your own free Cloudflare
            account. It keeps each message until your computer fetches it, for 7 days at
            most.
          </p>
          <ol className="receiver-steps">
            <li>
              Make a free account at Cloudflare if you have none, and confirm your email
              address.
            </li>
            <li>
              Open the page for the token. The rights are filled in already.
              <div className="app-links">
                <button
                  type="button"
                  className="btn"
                  onClick={() => openPage(RECEIVER_TOKEN_LINK, setError)}
                >
                  Open the page in Cloudflare
                </button>
              </div>
            </li>
            <li>
              With several accounts, choose one under Account Resources. Then choose
              Continue to summary and Create Token.
            </li>
            <li>Copy the token. Cloudflare shows it only this time. Paste it here.</li>
          </ol>
          <div className="field">
            <label className="field-label" htmlFor={id}>
              Token of Cloudflare
            </label>
            <input
              id={id}
              className="input input-mono"
              type="password"
              value={token}
              autoComplete="new-password"
              aria-describedby={`${id}-help`}
              disabled={busy}
              onChange={(e) => setToken(e.target.value)}
            />
            <span className="field-hint" id={`${id}-help`}>
              Orchevia uses it once and saves it nowhere. You can delete it in Cloudflare
              afterwards.
            </span>
          </div>
          {busy && (
            <p className="field-hint" role="status">
              This takes up to two minutes. A new address can need up to half an hour. If
              it does not answer yet, try again later with the same token.
            </p>
          )}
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
            Cancel
          </button>
          <button type="submit" className="btn btn-primary" disabled={busy}>
            {busy ? 'Setting it up…' : 'Set up the receiver'}
          </button>
        </div>
      </form>
    </Modal>
  );
}

/** One value for the page of Meta or Microsoft. */
function Value({ label, text }: { label: string; text: string }): React.JSX.Element {
  return (
    <div className="receiver-value">
      <span className="field-hint">{label}</span>
      <code>{text}</code>
      <CopyButton className="btn btn-ghost btn-inline" text={text} label="Copy" />
    </div>
  );
}

export function MessageReceiver({
  connections,
  onlyMissing = false,
}: {
  /** The services for messages. A new one gets an address of its own. */
  connections: readonly AppConnection[];
  /** Says nothing when it was set up before. */
  onlyMissing?: boolean;
}): React.JSX.Element | null {
  const [before, setBefore] = useState(false);
  const [info, setInfo] = useState<ReceiverInfo | null | undefined>(undefined);
  const [settingUp, setSettingUp] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage, variant, event] = useNoticeMessage();
  const about = connections.map(({ app, name }) => `${app}/${name}`).join('\n');
  useEffect(() => {
    let shown = true;
    getBackend()
      .messageReceiver()
      .then((found) => {
        if (!shown) return;
        setInfo(found);
        if (found !== null) setBefore(true);
      })
      .catch((err: unknown) => {
        if (!shown) return;
        setInfo(null);
        setMessage(errorMessage(err), 'error');
      });
    return () => {
      shown = false;
    };
  }, [about, setMessage]);

  const check = (): void => {
    setBusy(true);
    getBackend()
      .checkMessageReceiver()
      .then((waiting) =>
        setMessage(
          waiting === 0
            ? 'The receiver works. No message waits there.'
            : waiting === 1
              ? 'The receiver works. 1 message waits there.'
              : `The receiver works. ${String(waiting)} messages wait there.`,
        ),
      )
      .catch((err: unknown) => setMessage(errorMessage(err), 'error'))
      .finally(() => setBusy(false));
  };
  const remove = async (): Promise<void> => {
    const ok = await confirmDialog({
      title: 'Forget the receiver?',
      message:
        'Messages of WhatsApp and Teams stop arriving here. The small program stays in your Cloudflare account until you delete it there: it is under Workers and is named orchevia-receiver.',
      confirmLabel: 'Forget it',
      danger: true,
    });
    if (!ok) return;
    try {
      await getBackend().removeMessageReceiver();
      setInfo(null);
    } catch (err) {
      setMessage(errorMessage(err), 'error');
    }
  };

  if (onlyMissing && (before || info === undefined)) return null;
  return (
    <div className="receiver" aria-label="Receiver for WhatsApp and Teams" role="group">
      <div className="receiver-head">
        <strong>Receiver for WhatsApp and Teams</strong>
        {info !== null && info !== undefined && (
          <div className="alert-channel-actions">
            <button
              type="button"
              className="btn btn-ghost"
              disabled={busy}
              onClick={check}
            >
              {busy ? 'Checking…' : 'Check the receiver'}
            </button>
            <button
              type="button"
              className="btn btn-ghost danger-hover"
              onClick={() => void remove()}
            >
              Forget it
            </button>
          </div>
        )}
      </div>
      {message !== null && (
        <Notice variant={variant} eventId={event} onDismiss={() => setMessage(null)}>
          {message}
        </Notice>
      )}
      {info === undefined ? (
        <p className="field-hint">Looking for your receiver…</p>
      ) : info === null ? (
        <>
          <p className="field-hint">
            Meta and Microsoft bring messages only to an address on the internet. Your own
            free Cloudflare account gives you one. Until then nothing arrives.
          </p>
          <button
            type="button"
            className="btn btn-primary"
            onClick={() => setSettingUp(true)}
          >
            Set up the free receiver
          </button>
        </>
      ) : (
        info.doors.map((door) => (
          <div key={`${door.app}/${door.account}`} className="receiver-door">
            <p>
              {door.app === 'teams' ? (
                <>
                  For “{door.account}”: paste this address as the endpoint address of your
                  bot, in the Developer Portal of Teams under Tools and Bot management.
                </>
              ) : (
                <>
                  For “{door.account}” ({serviceName(door.app)}): in your Meta app, open
                  WhatsApp and Configuration. Paste the address and the word there, and
                  subscribe to “messages”.
                </>
              )}
            </p>
            <Value label="Address" text={door.address} />
            {door.word !== '' && <Value label="Word to verify" text={door.word} />}
          </div>
        ))
      )}
      {settingUp && (
        <SetUp
          onClose={() => setSettingUp(false)}
          onDone={(made) => {
            setSettingUp(false);
            setInfo(made);
            setMessage('Your receiver is ready. Now copy its address.');
          }}
        />
      )}
    </div>
  );
}
