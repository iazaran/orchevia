// Finding an online service and one of its actions by name (v1.2.0).
import { useEffect, useId, useRef, useState } from 'react';
import { getBackend } from '../lib/backend';
import { errorMessage } from '../lib/errors';
import type { ActionForm, FoundActions, ServiceInfo } from '../lib/services';
import { Modal } from './Modal';
import { Notice } from './Notice';

const GROUPS: { origin: ServiceInfo['origin']; title: string; help?: string }[] = [
  { origin: 'everyday', title: 'Free, without a key' },
  { origin: 'service', title: 'Well-known services' },
  {
    origin: 'directory',
    title: 'From a public directory',
    help: 'Thousands of services. Some of these descriptions are old, so try a step before you rely on it.',
  },
];

/** `https://api.example.com/openapi.json`, or a website typed without https. */
const asAddress = (text: string): string | null => {
  const address = text.trim();
  if (/^https?:\/\/\S+$/i.test(address)) return address;
  return /^[a-z0-9-]+(\.[a-z0-9-]+)+(\/\S*)?$/i.test(address)
    ? `https://${address}`
    : null;
};

export function ServicePicker({
  initialQuery = '',
  onClose,
  onPick,
}: {
  initialQuery?: string;
  onClose: () => void;
  onPick: (form: ActionForm) => void | Promise<void>;
}): React.JSX.Element {
  const id = useId();
  const [query, setQuery] = useState(initialQuery);
  const [services, setServices] = useState<ServiceInfo[] | null>(null);
  const [source, setSource] = useState<string | null>(null);
  const [found, setFound] = useState<FoundActions | null>(null);
  const [actionQuery, setActionQuery] = useState('');
  const [busy, setBusy] = useState(true);
  const [picking, setPicking] = useState<string | null>(null);
  /** The choice that may still answer. Going back or closing ends it. */
  const choice = useRef(0);
  useEffect(
    () => () => {
      choice.current += 1;
    },
    [],
  );
  const [error, setError] = useState<string | null>(null);

  // The app looks a service up on this computer, so a moment of quiet after
  // typing is enough. A late answer to an earlier text is dropped.
  const text = source === null ? query : actionQuery;
  useEffect(() => {
    let current = true;
    const timer = setTimeout(
      () => {
        setBusy(true);
        const backend = getBackend();
        const look =
          source === null
            ? backend.findServices(text).then((list) => {
                if (current) setServices(list);
              })
            : backend.openService(source, text).then((got) => {
                if (current) setFound(got);
              });
        look
          .then(() => {
            if (current) setError(null);
          })
          .catch((err: unknown) => {
            if (current) setError(errorMessage(err));
          })
          .finally(() => {
            if (current) setBusy(false);
          });
      },
      text === '' ? 0 : 250,
    );
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [source, text]);

  const open = (address: string): void => {
    setFound(null);
    setError(null);
    setActionQuery('');
    setBusy(true);
    setSource(address);
  };
  const back = (): void => {
    choice.current += 1;
    setPicking(null);
    setSource(null);
    setFound(null);
    setError(null);
  };
  const pick = (action: string): void => {
    if (source === null) return;
    choice.current += 1;
    const mine = choice.current;
    setPicking(action);
    getBackend()
      .serviceAction(source, action, true)
      .then((form) => {
        if (mine !== choice.current || form === null) return;
        return Promise.resolve(onPick(form)).then(() => {
          // Still open when the person kept what the step did before.
          if (mine === choice.current) setPicking(null);
        });
      })
      .catch((err: unknown) => {
        if (mine !== choice.current) return;
        setError(errorMessage(err));
        setPicking(null);
      });
  };

  const address = asAddress(query);
  const title =
    source === null ? 'Find a service' : (found?.service.name ?? 'One moment…');
  return (
    <Modal label="Find a service" onClose={onClose} closeLabel="Close" maxWidth={760}>
      <h3 className="modal-title">{title}</h3>
      <div className="service-search">
        {source === null ? (
          <>
            <label className="sr-only" htmlFor={`${id}-service`}>
              Which service?
            </label>
            <input
              id={`${id}-service`}
              key="service"
              className="input"
              type="search"
              autoFocus
              placeholder="weather, holidays, WordPress, Notion, GitHub…"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
          </>
        ) : (
          <>
            <button type="button" className="btn" onClick={back}>
              Back
            </button>
            <label className="sr-only" htmlFor={`${id}-action`}>
              What should it do?
            </label>
            <input
              id={`${id}-action`}
              key="action"
              className="input"
              type="search"
              autoFocus
              placeholder="What should it do? create, list, search…"
              value={actionQuery}
              onChange={(e) => setActionQuery(e.target.value)}
            />
          </>
        )}
      </div>
      <div className="modal-body" aria-busy={busy}>
        {error !== null && (
          <Notice inline variant="error">
            {error}
          </Notice>
        )}
        {source === null ? (
          <>
            {address !== null && (
              <div className="field">
                <button type="button" className="btn" onClick={() => open(address)}>
                  Look for a service at {address.replace(/^https?:\/\//i, '')}
                </button>
                <span className="field-hint">
                  Reads the description that many services publish for programs (OpenAPI).
                </span>
              </div>
            )}
            {GROUPS.map(({ origin, title: heading, help }) => {
              const list = (services ?? []).filter((item) => item.origin === origin);
              if (list.length === 0) return null;
              return (
                <section key={origin} aria-label={heading} className="service-group">
                  <h4 className="field-label">{heading}</h4>
                  {help !== undefined && <p className="field-hint">{help}</p>}
                  <div className="mcp-preset-grid">
                    {list.map((item) => (
                      <button
                        key={item.source}
                        type="button"
                        className="mcp-preset-tile"
                        onClick={() => open(item.source)}
                      >
                        <span className="mcp-tile-text">
                          <strong>{item.name}</strong>
                          <span>{item.about}</span>
                          {item.updated !== '' && (
                            <span>Description from {item.updated.slice(0, 4)}</span>
                          )}
                        </span>
                      </button>
                    ))}
                  </div>
                </section>
              );
            })}
            {services?.length === 0 && address === null && !busy && (
              <p className="empty-note">
                Nothing has this name. Try a shorter word, or paste the web address of the
                service’s API help page.
              </p>
            )}
            {services === null && busy && <p className="empty-note">Searching…</p>}
          </>
        ) : (
          <>
            {found === null && busy && (
              <p className="empty-note">
                Reading what this service can do. The first time takes a few seconds.
              </p>
            )}
            {found !== null && (
              <>
                {found.service.about !== '' && (
                  <p className="field-hint">{found.service.about}</p>
                )}
                <ul className="service-actions">
                  {found.actions.map((action) => (
                    <li key={action.id}>
                      <button
                        type="button"
                        className="service-action"
                        disabled={picking !== null || action.note !== undefined}
                        onClick={() => pick(action.id)}
                      >
                        <strong>{action.name}</strong>
                        {action.sends && <span className="tag">Sends or changes</span>}
                        {(action.note ?? action.about) !== '' && (
                          <span>{action.note ?? action.about}</span>
                        )}
                      </button>
                    </li>
                  ))}
                </ul>
                {found.total > found.actions.length && (
                  <p className="field-hint">
                    {found.total - found.actions.length} more. Type a word to find the one
                    you need.
                  </p>
                )}
                {found.total === 0 && (
                  <p className="empty-note">
                    No action has these words. Try another one, such as create, list or
                    send.
                  </p>
                )}
              </>
            )}
          </>
        )}
      </div>
    </Modal>
  );
}
