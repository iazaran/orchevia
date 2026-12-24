import { useEffect, useState } from 'react';
import type { AlertChannel } from '../lib/alerts';
import { getBackend, pairedBrowser } from '../lib/backend';
import { useAppStore } from '../store';

/** Where a message goes: the Inbox, one service, or everything that is on. */
export function SendTo({
  id,
  label,
  value,
  onChange,
}: {
  id: string;
  label: string;
  /** `inbox`, the id of a service, or empty for all of them. */
  value: string;
  onChange: (value: string) => void;
}): React.JSX.Element {
  const setView = useAppStore((s) => s.setView);
  const [services, setServices] = useState<AlertChannel[] | null>(null);
  useEffect(() => {
    let shown = true;
    void getBackend()
      .listAlertChannels()
      .catch(() => [])
      .then((list) => {
        if (shown) setServices(list);
      });
    return () => {
      shown = false;
    };
  }, []);
  const known =
    value === '' || value === 'inbox' || (services ?? []).some((s) => s.id === value);
  return (
    <div className="field">
      <label className="field-label" htmlFor={id}>
        {label}
      </label>
      <select
        id={id}
        className="input"
        value={value}
        onChange={(e) => onChange(e.target.value)}
      >
        <option value="inbox">Only my Inbox in Orchevia</option>
        <option value="">My Inbox and every service I turned on</option>
        {!known && (
          <option value={value}>
            {services === null
              ? 'One of your services'
              : pairedBrowser()
                ? 'A service on the computer'
                : 'A service that is not set up here'}
          </option>
        )}
        {(services ?? []).map((service) => (
          <option key={service.id} value={service.id}>
            {service.name}
            {service.enabled ? '' : ' (turned off)'}
          </option>
        ))}
      </select>
      {services?.length === 0 && !pairedBrowser() && (
        <>
          <span className="field-hint">
            Messages can also reach your phone, Slack, Discord, Teams or your mail.
          </span>
          <button
            type="button"
            className="btn btn-inline"
            onClick={() => setView('automations')}
          >
            Add a service in Automations
          </button>
        </>
      )}
    </div>
  );
}
