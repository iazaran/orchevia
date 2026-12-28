import { useCallback, useEffect, useState } from 'react';
import { getBackend } from '../lib/backend';
import {
  ALERT_KINDS,
  alertKind,
  newNtfyAddress,
  type AlertAddress,
  type AlertChannel,
  type AlertKind,
} from '../lib/alerts';
import { errorMessage } from '../lib/errors';
import { useAppStore } from '../store';
import { confirmDialog } from './ConfirmDialog';
import { Modal } from './Modal';
import { Notice } from './Notice';
import { Switch } from './Switch';

/** The title of the card, where another page can lead to. */
export const ALERTS_CARD = 'alert-channels-title';

type Say = (message: string | null, variant?: 'info' | 'warn' | 'error') => void;

/** Where approvals and failures are sent besides the Inbox. */
export function AlertChannels({
  onMessage,
}: {
  onMessage: Say;
}): React.JSX.Element | null {
  const [channels, setChannels] = useState<AlertChannel[] | null>(null);
  const [editing, setEditing] = useState<AlertChannel | 'new' | null>(null);
  const [testing, setTesting] = useState<string | null>(null);

  const load = useCallback(
    (): Promise<void> =>
      getBackend()
        .listAlertChannels()
        .then(setChannels)
        .catch((err: unknown) => {
          setChannels([]);
          onMessage(errorMessage(err), 'error');
        }),
    [onMessage],
  );
  useEffect(() => {
    void load();
  }, [load]);

  // Another page leads here, and what stands above the card is there by now.
  const wanted = useAppStore((s) => s.pendingSettingsSection === ALERTS_CARD);
  const ready = channels !== null;
  useEffect(() => {
    if (!wanted || !ready) return;
    useAppStore.getState().setPendingSettingsSection(null);
    const card = document.getElementById(ALERTS_CARD);
    (card as Partial<Element> | null)?.scrollIntoView?.({ block: 'start' });
    card?.focus({ preventScroll: true });
  }, [wanted, ready]);

  const act = async (work: () => Promise<unknown>, done?: string): Promise<void> => {
    onMessage(null);
    try {
      await work();
      if (done !== undefined) onMessage(done);
    } catch (err) {
      onMessage(errorMessage(err), 'error');
    }
    await load();
  };

  const test = async (channel: AlertChannel): Promise<void> => {
    setTesting(channel.id);
    await act(
      () => getBackend().testAlertChannel(channel.id),
      `Sent a test to ${channel.name}.`,
    );
    setTesting(null);
  };

  const remove = async (channel: AlertChannel): Promise<void> => {
    const ok = await confirmDialog({
      title: `Remove ${channel.name}?`,
      message: 'It gets no more alerts, and its address is deleted from this computer.',
      confirmLabel: 'Remove',
      danger: true,
    });
    if (ok) await act(() => getBackend().deleteAlertChannel(channel.id));
  };

  return (
    <section aria-labelledby={ALERTS_CARD} className="tool-card alert-card">
      <div className="background-card-head">
        <h3 id={ALERTS_CARD} className="card-title" tabIndex={-1}>
          Alerts on your phone and in chat
        </h3>
        <button
          className="btn"
          onClick={() => {
            setEditing('new');
          }}
        >
          Add a service
        </button>
      </div>
      <p className="field-hint">
        Get the events chosen above on your phone, in Slack or by email. Orchevia sends
        the workflow’s name and what it needs, straight from this computer. Results and
        prompts are not sent. A paired phone needs no service: open Orchevia Web there and
        turn on alerts in Settings.
      </p>
      {channels !== null && channels.length > 0 && (
        <ul className="alert-channels">
          {channels.map((channel) => (
            <li key={channel.id}>
              <Switch
                checked={channel.enabled}
                onChange={(enabled) => {
                  void act(() =>
                    getBackend().saveAlertChannel({ ...channel, enabled }, null),
                  );
                }}
                label={`Send alerts to ${channel.name}`}
              />
              <div className="alert-channel-name">
                <strong>{channel.name}</strong>
                <span className="field-hint">
                  {channel.kind === 'browser'
                    ? 'Paired phone or browser'
                    : alertKind(channel.kind).label}
                  {channel.target === '' ? '' : ` · ${channel.target}`}
                </span>
                {channel.lastError !== undefined && (
                  <span className="alert-channel-error" role="status">
                    The last alert did not arrive. {channel.lastError}
                  </span>
                )}
              </div>
              <div className="alert-channel-actions">
                <button
                  className="btn btn-ghost"
                  disabled={testing !== null}
                  aria-label={`Send a test to ${channel.name}`}
                  onClick={() => {
                    void test(channel);
                  }}
                >
                  {testing === channel.id ? 'Sending…' : 'Test'}
                </button>
                {channel.kind !== 'browser' && (
                  <button
                    className="btn btn-ghost"
                    aria-label={`Edit ${channel.name}`}
                    onClick={() => {
                      setEditing(channel);
                    }}
                  >
                    Edit
                  </button>
                )}
                <button
                  className="btn btn-ghost danger-hover"
                  aria-label={`Remove ${channel.name}`}
                  onClick={() => {
                    void remove(channel);
                  }}
                >
                  Remove
                </button>
              </div>
            </li>
          ))}
        </ul>
      )}
      {editing !== null && (
        <AlertForm
          channel={editing === 'new' ? null : editing}
          onClose={() => {
            setEditing(null);
          }}
          onSaved={(saved, isNew) => {
            setEditing(null);
            // The first test shows at once whether the address works.
            if (isNew) void test(saved);
            else void load();
          }}
        />
      )}
    </section>
  );
}

const EMPTY_EMAIL = {
  host: '',
  port: '587',
  user: '',
  password: '',
  from: '',
  to: '',
};

/** Adds or changes a service, on this page and from where one is chosen. */
export function AlertForm({
  channel,
  onClose,
  onSaved,
}: {
  channel: AlertChannel | null;
  onClose: () => void;
  onSaved: (channel: AlertChannel, isNew: boolean) => void;
}): React.JSX.Element {
  const [kind, setKind] = useState<AlertKind>(
    channel === null || channel.kind === 'browser' ? 'ntfy' : channel.kind,
  );
  const [name, setName] = useState(channel?.name ?? '');
  const [url, setUrl] = useState(() => (channel === null ? newNtfyAddress() : ''));
  const [email, setEmail] = useState(EMPTY_EMAIL);
  // A saved address is never shown again, only replaced.
  const [replacing, setReplacing] = useState(channel === null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const info = alertKind(kind);

  const choose = (next: AlertKind): void => {
    setKind(next);
    setUrl(next === 'ntfy' ? newNtfyAddress() : '');
    setError(null);
  };

  const address = (): AlertAddress | null => {
    if (!replacing) return null;
    if (kind !== 'email') return { type: 'url', url };
    return { type: 'email', ...email, port: Number(email.port) };
  };

  const save = async (): Promise<void> => {
    setBusy(true);
    setError(null);
    try {
      const saved = await getBackend().saveAlertChannel(
        {
          id: channel?.id ?? '',
          kind,
          name: name.trim() === '' ? info.label : name,
          enabled: channel?.enabled ?? true,
          target: channel?.target ?? '',
        },
        address(),
      );
      onSaved(saved, channel === null);
    } catch (err) {
      setError(errorMessage(err));
      setBusy(false);
    }
  };

  const field = (
    key: keyof typeof EMPTY_EMAIL,
    label: string,
    more: React.InputHTMLAttributes<HTMLInputElement> = {},
  ): React.JSX.Element => (
    <div className="field">
      <label htmlFor={`alert-${key}`}>{label}</label>
      <input
        id={`alert-${key}`}
        className="input"
        autoComplete="off"
        value={email[key]}
        onChange={(event) => {
          const { value } = event.target;
          setEmail((current) => ({ ...current, [key]: value }));
        }}
        {...more}
      />
    </div>
  );

  return (
    <Modal
      label={channel === null ? 'Add a service for alerts' : `Edit ${channel.name}`}
      onClose={onClose}
      closeLabel="Close"
      closeDisabled={busy}
    >
      <form
        onSubmit={(event) => {
          event.preventDefault();
          // It can lie over another form, which must not be sent with it.
          event.stopPropagation();
          void save();
        }}
      >
        <h3 className="modal-title">
          {channel === null ? 'Add a service for alerts' : `Edit ${channel.name}`}
        </h3>
        <div className="modal-body">
          {channel === null && (
            <div className="field">
              <label htmlFor="alert-kind">Where</label>
              <select
                id="alert-kind"
                className="select"
                value={kind}
                onChange={(event) => {
                  const next = ALERT_KINDS.find((k) => k.kind === event.target.value);
                  if (next !== undefined) choose(next.kind);
                }}
              >
                {ALERT_KINDS.map((item) => (
                  <option key={item.kind} value={item.kind}>
                    {item.label}
                  </option>
                ))}
              </select>
            </div>
          )}
          <p className="field-hint">{info.help}</p>
          {!replacing ? (
            <p className="field-hint">
              The address stays in this computer’s credential store and is not shown.{' '}
              <button
                type="button"
                className="btn btn-ghost"
                onClick={() => {
                  setReplacing(true);
                }}
              >
                Enter a new address
              </button>
            </p>
          ) : kind === 'email' ? (
            <>
              {field('to', 'Send to', { type: 'email', required: true })}
              {field('from', 'Send from', { type: 'email', required: true })}
              {field('host', 'Mail server (SMTP)', {
                required: true,
                placeholder: 'smtp.example.com',
              })}
              {field('port', 'Port', {
                type: 'number',
                required: true,
                min: 1,
                max: 65535,
              })}
              {field('user', 'User name')}
              {field('password', 'Password or app password', {
                type: 'password',
                autoComplete: 'new-password',
              })}
            </>
          ) : (
            <div className="field">
              <label htmlFor="alert-url">Address</label>
              <input
                id="alert-url"
                className="input"
                type="url"
                required
                autoComplete="off"
                spellCheck={false}
                placeholder={info.placeholder}
                value={url}
                onChange={(event) => {
                  setUrl(event.target.value);
                }}
              />
            </div>
          )}
          <div className="field">
            <label htmlFor="alert-name">Name (optional)</label>
            <input
              id="alert-name"
              className="input"
              maxLength={60}
              placeholder={info.label}
              value={name}
              onChange={(event) => {
                setName(event.target.value);
              }}
            />
          </div>
          {error !== null && (
            <Notice variant="error" inline>
              {error}
            </Notice>
          )}
        </div>
        <div className="modal-footer">
          <button type="button" className="btn" disabled={busy} onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="btn btn-primary" disabled={busy}>
            {busy ? 'Saving…' : channel === null ? 'Save and send a test' : 'Save'}
          </button>
        </div>
      </form>
    </Modal>
  );
}
