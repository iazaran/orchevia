// Finding a business app and what a step should do in it (v1.2.0).
import { useId, useState } from 'react';
import { locale } from '../lib/language';
import { findAppChoices, isConnected, type AppChoice } from '../lib/app-choices';
import {
  APPS_CHECKED,
  BUSINESS_APPS,
  type AppConnection,
  type BusinessApp,
} from '../lib/business-apps';
import { BrandIcon } from './BrandIcon';
import { Modal } from './Modal';
import './BusinessApps.css';

/** The apps as tiles, those that are connected first. */
export function AppTiles({
  apps,
  connections,
  onOpen,
}: {
  apps: readonly BusinessApp[];
  connections: readonly AppConnection[];
  onOpen: (app: BusinessApp) => void;
}): React.JSX.Element {
  const has = (app: BusinessApp): boolean => isConnected(app, connections);
  const sorted = [...apps.filter(has), ...apps.filter((app) => !has(app))];
  return (
    <div className="mcp-preset-grid">
      {sorted.map((app) => (
        <button
          key={app.id}
          type="button"
          className="mcp-preset-tile"
          onClick={() => onOpen(app)}
        >
          <BrandIcon kind="mcp" id={app.id} name={app.name} size={38} />
          <span className="mcp-tile-text">
            <strong>{app.name}</strong>
            <span>{app.about}</span>
            {has(app) && (
              <span className="mcp-tile-tags">
                <span className="tag tag-green">Connected</span>
              </span>
            )}
          </span>
        </button>
      ))}
    </div>
  );
}

/** One action, with a sign when it changes something. */
export function AppActionButton({
  choice,
  title,
  onPick,
}: {
  choice: AppChoice;
  title: string;
  onPick: () => void;
}): React.JSX.Element {
  const { deed } = choice;
  return (
    <button type="button" className="service-action" onClick={onPick}>
      <strong>{title}</strong>
      <span className={deed.reads === true ? 'tag tag-green' : 'tag'}>
        {deed.reads === true ? 'Only reads' : 'Adds or changes'}
      </span>
      <span>{deed.help}</span>
    </button>
  );
}

export function AppPicker({
  connections,
  only,
  startWith,
  onClose,
  onPick,
}: {
  connections: readonly AppConnection[];
  /** Only actions that read, or only those that change something. */
  only?: 'reads' | 'changes';
  /** Opens with the actions of this app. */
  startWith?: BusinessApp;
  onClose: () => void;
  onPick: (choice: AppChoice) => void;
}): React.JSX.Element {
  const id = useId();
  const [app, setApp] = useState<BusinessApp | null>(startWith ?? null);
  const [query, setQuery] = useState('');
  const typed = query.trim();
  const { choices } = findAppChoices(typed, connections, app === null ? only : undefined);
  const inApp = app === null ? choices : choices.filter((one) => one.app.id === app.id);
  const shown = app === null && typed === '' ? [] : inApp;
  const title =
    app === null ? 'Choose a business app' : `What should it do in ${app.name}?`;
  const day = new Date(`${APPS_CHECKED}T12:00:00`).toLocaleDateString(locale(), {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
  });
  return (
    <Modal label={title} onClose={onClose} closeLabel="Close" maxWidth={760}>
      <h3 className="modal-title app-title">
        {app !== null && <BrandIcon kind="mcp" id={app.id} name={app.name} size={28} />}
        {title}
      </h3>
      <div className="service-search">
        {app !== null && (
          <button
            type="button"
            className="btn"
            onClick={() => {
              setApp(null);
              setQuery('');
            }}
          >
            All apps
          </button>
        )}
        <label className="sr-only" htmlFor={id}>
          What should it do?
        </label>
        <input
          id={id}
          className="input"
          type="search"
          autoFocus
          placeholder={
            app === null
              ? 'draft invoice, customer, booking, Odoo…'
              : 'find, list, create…'
          }
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
      </div>
      <div className="modal-body">
        {app === null && typed === '' ? (
          <>
            <AppTiles apps={BUSINESS_APPS} connections={connections} onOpen={setApp} />
            <p className="field-hint">
              Made from the official documentation of each app, read on {day}. Try a step
              before you rely on it.
            </p>
          </>
        ) : (
          <ul className="service-actions" aria-label="What it can do">
            {shown.map((choice) => (
              <li key={choice.id}>
                <AppActionButton
                  choice={choice}
                  title={app === null ? choice.title : choice.deed.name}
                  onPick={() => onPick(choice)}
                />
              </li>
            ))}
          </ul>
        )}
        {shown.length === 0 && typed !== '' && (
          <p className="empty-note">
            No action has these words. Try another one, such as invoice, customer or list.
          </p>
        )}
      </div>
    </Modal>
  );
}
