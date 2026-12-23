import { useEffect, useState } from 'react';
import type { DeviceAlerts, DeviceAlertState } from '../lib/backend';
import { errorMessage } from '../lib/errors';
import { readLocal, writeLocal } from '../lib/storage';
import { useAppStore } from '../store';
import { CloseButton } from './CloseButton';
import { Icon } from './Icon';
import { Notice } from './Notice';

const OFFERED = 'orchevia.alerts-offer.v1';

function useDeviceAlerts(alerts: DeviceAlerts): {
  state: DeviceAlertState | null;
  busy: boolean;
  message: { text: string; failed: boolean } | null;
  /** Why the state could not be read. */
  issue: string | null;
  retry: () => void;
  act: (action: 'turnOn' | 'turnOff' | 'test') => void;
} {
  const [state, setState] = useState<DeviceAlertState | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ text: string; failed: boolean } | null>(null);
  const [issue, setIssue] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const online = useAppStore((s) => s.pairedConnection?.online !== false);
  // Only when the page opens and when the computer is back. Each question is a
  // message through the service, so it must not follow the regular refresh.
  useEffect(() => {
    if (!online) return;
    let alive = true;
    void alerts
      .read()
      .then((next) => {
        if (!alive) return;
        setState(next);
        setIssue(null);
      })
      .catch((err: unknown) => {
        if (alive) setIssue(errorMessage(err));
      });
    return () => {
      alive = false;
    };
  }, [alerts, online, attempt]);
  const retry = (): void => {
    setIssue(null);
    setAttempt((count) => count + 1);
  };
  const act = (action: 'turnOn' | 'turnOff' | 'test'): void => {
    setBusy(true);
    setMessage(null);
    // Not after an await: the browser asks for permission only during the click.
    const done =
      action === 'test'
        ? alerts.test().then(() => {
            // This one arrived, so what stopped an earlier one is over.
            setState((now) => (now === null ? now : { ...now, lastError: null }));
            setMessage({
              text: 'Sent. Open the notification on this device to try an approval.',
              failed: false,
            });
          })
        : alerts[action]().then(setState);
    void done
      .catch((err: unknown) => {
        setMessage({ text: errorMessage(err), failed: true });
      })
      .finally(() => {
        setBusy(false);
      });
  };
  return { state, busy, message, issue, retry, act };
}

function Controls({
  state,
  busy,
  message,
  issue,
  retry,
  act,
}: ReturnType<typeof useDeviceAlerts>): React.JSX.Element | null {
  const unread = issue !== null && (
    <Notice inline variant="warn">
      Could not read the alerts of this device. {issue}{' '}
      <button type="button" className="btn btn-inline" onClick={retry}>
        Try again
      </button>
    </Notice>
  );
  if (state === null) return unread === false ? null : unread;
  return (
    <>
      {unread}
      {state.blocked !== undefined && <p>{state.blocked}</p>}
      {!state.enabled && state.blocked === undefined && state.elsewhere !== undefined && (
        <p>
          This browser gets alerts from <bdi>{state.elsewhere}</bdi> now. It can get them
          from one computer at a time, so turning them on here ends those.
        </p>
      )}
      {state.enabled && state.lastError != null && (
        <Notice inline variant="warn">
          The last alert did not arrive. {state.lastError}
        </Notice>
      )}
      {message !== null && (
        <Notice inline variant={message.failed ? 'error' : 'info'}>
          {message.text}
        </Notice>
      )}
      {state.enabled ? (
        <div className="row">
          <button
            className="btn btn-primary"
            disabled={busy}
            onClick={() => {
              act('test');
            }}
          >
            Send a sample approval
          </button>
          <button
            className="btn btn-ghost"
            disabled={busy}
            onClick={() => {
              act('turnOff');
            }}
          >
            Turn off
          </button>
        </div>
      ) : (
        state.blocked === undefined && (
          <div className="row">
            <button
              className="btn btn-primary"
              disabled={busy}
              onClick={() => {
                act('turnOn');
              }}
            >
              {busy ? 'Turning on…' : 'Turn on alerts'}
            </button>
          </div>
        )
      )}
    </>
  );
}

/** Settings of a paired browser: alerts that arrive on this device. */
export function AlertsOnDevice({ alerts }: { alerts: DeviceAlerts }): React.JSX.Element {
  const control = useDeviceAlerts(alerts);
  return (
    <section className="device-alerts" aria-labelledby="device-alerts-title">
      <h3 id="device-alerts-title">
        Alerts on this device
        {control.state?.enabled === true && (
          <span className="status-pill status-succeeded">On</span>
        )}
      </h3>
      <p className="field-hint">
        A notification when a run needs your approval or fails, also while this page is
        closed. The computer has to be on. It encrypts each alert for this device, so the
        service that delivers it cannot read it.
      </p>
      <Controls {...control} />
    </section>
  );
}

/** Offered once on Home, right after a device is connected. */
export function AlertsOffer({
  alerts,
}: {
  alerts: DeviceAlerts;
}): React.JSX.Element | null {
  const [open, setOpen] = useState(() => readLocal(OFFERED) === null);
  if (!open) return null;
  return (
    <Offer
      alerts={alerts}
      onClose={() => {
        writeLocal(OFFERED, 'closed');
        setOpen(false);
      }}
    />
  );
}

function Offer({
  alerts,
  onClose,
}: {
  alerts: DeviceAlerts;
  onClose: () => void;
}): React.JSX.Element | null {
  const control = useDeviceAlerts(alerts);
  // It stays after the click, so that a sample can follow.
  const [offered, setOffered] = useState(false);
  const enabled = control.state?.enabled;
  // Somebody who blocked notifications has answered. Settings explains it there.
  const possible = control.state?.blocked === undefined || control.state.needsApp;
  if (enabled === false && possible === true && !offered) setOffered(true);
  if (!offered) return null;
  return (
    <section
      className="home-card device-alerts has-dismiss"
      aria-labelledby="alerts-offer-title"
    >
      <CloseButton variant="card" label="Close the alerts offer" onClose={onClose} />
      <h2 id="alerts-offer-title">
        <Icon name="inbox" size={18} />
        {enabled === true ? 'Alerts are on' : 'Get an alert when a run needs you'}
      </h2>
      <p className="field-hint">
        {enabled === true
          ? 'Send a sample approval to see how it works. The sample runs nothing.'
          : 'Approve from this device, also while this page is closed. You can turn alerts off in Settings.'}
      </p>
      <Controls {...control} />
    </section>
  );
}
