// Finding a business app and what a step should do in it (v1.2.0).
import { useId, useState, type ReactNode } from 'react';
import { locale, orList } from '../lib/language';
import {
  choiceTitle,
  findAppChoices,
  isConnected,
  type AppChoice,
} from '../lib/app-choices';
import type { OtherApp } from '../lib/app-words';
import {
  APPS_CHECKED,
  availableApps,
  isOwnApp,
  isTested,
  type AppConnection,
  type AppDeed,
  type BusinessApp,
} from '../lib/business-apps';
import { BrandIcon } from './BrandIcon';
import { Modal } from './Modal';
import './BusinessApps.css';

/** Says what nobody has tried with a real account yet. It goes away when somebody did. */
export function NotTestedYet({
  app,
  deed,
}: {
  app: BusinessApp;
  /** One action. Leave out for all of the app. */
  deed?: AppDeed;
}): React.JSX.Element | null {
  if (isTested(app, deed)) return null;
  return (
    <p className="field-hint">
      Made from the documentation of {app.name}. Not tested with a real account yet, so
      look at the first result in {app.name}.
    </p>
  );
}

/** For a product that has none, so that no other one looks like it. */
export function NoReadyAction({
  others,
  onSearch,
}: {
  others: readonly OtherApp[];
  /** Opens the list of all apps with this name. */
  onSearch?: (name: string) => void;
}): React.JSX.Element | null {
  const [first] = others;
  if (first === undefined) return null;
  const names = orList(others.map((other) => other.name));
  return (
    <p className="field-hint" role="status">
      There is no ready action for {names}.{' '}
      {others.every((other) => other.setup !== null)
        ? 'An AI step can use it. Set it up in Settings under Apps.'
        : 'In Settings under Apps you can search a public list with thousands more, for an AI step.'}{' '}
      {onSearch !== undefined && (
        <button
          type="button"
          className="btn btn-ghost btn-inline"
          onClick={() => onSearch(first.name)}
        >
          Look for {first.name}
        </button>
      )}
    </p>
  );
}

/** The apps as tiles, those that are connected first. */
export function AppTiles({
  apps,
  connections,
  more,
  onOpen,
}: {
  apps: readonly BusinessApp[];
  connections: readonly AppConnection[];
  /** One more thing to know about an app. */
  more?: (app: BusinessApp) => string | null;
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
            {(has(app) || (more?.(app) ?? null) !== null) && (
              <span className="mcp-tile-tags">
                {has(app) && <span className="tag tag-green">Connected</span>}
                {(more?.(app) ?? null) !== null && (
                  <span className="tag">{more?.(app)}</span>
                )}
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
  intro,
  footer,
  onSearch,
  onClose,
  onPick,
}: {
  connections: readonly AppConnection[];
  /** Only actions that read, or only those that change something. */
  only?: 'reads' | 'changes';
  /** Opens with the actions of this app. */
  startWith?: BusinessApp;
  /** What happens with the chosen action. */
  intro?: ReactNode;
  /** Buttons below the list. */
  footer?: ReactNode;
  /** Looks for another product in the list of all apps. */
  onSearch?: (name: string) => void;
  onClose: () => void;
  onPick: (choice: AppChoice) => void;
}): React.JSX.Element {
  const id = useId();
  const [app, setApp] = useState<BusinessApp | null>(startWith ?? null);
  const [query, setQuery] = useState('');
  const typed = query.trim();
  const { choices, others } =
    app === null
      ? findAppChoices(typed, connections, only)
      : findAppChoices(typed, connections, undefined, app);
  const shown = app === null && typed === '' ? [] : choices;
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
        {intro}
        {app === null && typed === '' ? (
          <>
            <AppTiles apps={availableApps()} connections={connections} onOpen={setApp} />
            <p className="field-hint">
              Made from the official documentation of each app, read on {day}. Try a step
              before you rely on it.{' '}
              {availableApps().every((one) => isOwnApp(one) || !isTested(one)) &&
                'None was tested with a real account yet.'}
            </p>
          </>
        ) : (
          <>
            {app !== null && <NotTestedYet app={app} />}
            <NoReadyAction
              others={others}
              {...(onSearch !== undefined && { onSearch })}
            />
            <ul className="service-actions" aria-label="What it can do">
              {shown.map((choice) => (
                <li key={choice.id}>
                  <AppActionButton
                    choice={choice}
                    title={app === null ? choiceTitle(choice) : choice.deed.name}
                    onPick={() => onPick(choice)}
                  />
                </li>
              ))}
            </ul>
          </>
        )}
        {shown.length === 0 && typed !== '' && others.length === 0 && (
          <p className="empty-note">
            No action has these words. Try another one, such as invoice, customer or list.
          </p>
        )}
      </div>
      {footer !== undefined && <div className="modal-footer">{footer}</div>}
    </Modal>
  );
}
