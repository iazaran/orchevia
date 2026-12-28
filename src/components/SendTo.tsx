import { useEffect, useState } from 'react';
import type { AlertChannel } from '../lib/alerts';
import { getBackend, pairedBrowser } from '../lib/backend';
import { errorMessage } from '../lib/errors';
import { AlertForm } from './AlertChannels';
import { Notice } from './Notice';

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
  const [services, setServices] = useState<AlertChannel[] | null>(null);
  const [adding, setAdding] = useState(false);
  /** What became of the test to the service that was just added. */
  const [test, setTest] = useState<{ name: string; failed?: string } | null>(null);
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
  const added = (service: AlertChannel): void => {
    setAdding(false);
    setServices((list) => [...(list ?? []), service]);
    onChange(service.id);
    setTest(null);
    // The form promises a test, and only that shows whether the address works.
    void getBackend()
      .testAlertChannel(service.id)
      .then(
        () => setTest({ name: service.name }),
        (err: unknown) => setTest({ name: service.name, failed: errorMessage(err) }),
      );
  };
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
      {services !== null && !pairedBrowser() && (
        <>
          <span className="field-hint">
            {services.length === 0 &&
              'Messages can also reach your phone, Slack, Discord, Teams or your mail. '}
            This is about messages to you, not about a mailbox that a workflow reads.
          </span>
          <button
            type="button"
            className="btn btn-inline"
            onClick={() => setAdding(true)}
          >
            Add a service
          </button>
        </>
      )}
      {test !== null && (
        <Notice
          inline
          variant={test.failed === undefined ? 'info' : 'error'}
          onDismiss={() => setTest(null)}
        >
          {test.failed === undefined
            ? `Sent a test to ${test.name}.`
            : `The test to ${test.name} did not arrive. ${test.failed} You can change this service in Automations.`}
        </Notice>
      )}
      {adding && (
        <AlertForm channel={null} onClose={() => setAdding(false)} onSaved={added} />
      )}
    </div>
  );
}
