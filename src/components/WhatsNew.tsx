import { useEffect, useState } from 'react';
import { getBackend, mayEdit } from '../lib/backend';
import { WHATS_NEW, WHATS_NEW_SETTING, showWhatsNew } from '../lib/whats-new';
import { useAppStore } from '../store';
import { CloseButton } from './CloseButton';
import { openBuilder } from './BuildWithAi';
import { Icon } from './Icon';
import { ExampleWindow } from './TryExample';
import { version } from '../../package.json';

/**
 * Home's "New in this version" card: once per release for people who used an
 * earlier one, until they close it. Each item can open what it talks about.
 */
export function WhatsNew(): React.JSX.Element | null {
  const hasHistory = useAppStore((s) => s.runs.length > 0);
  const setView = useAppStore((s) => s.setView);
  const setShortcutsOpen = useAppStore((s) => s.setShortcutsOpen);
  // undefined while the setting loads, so nothing flashes.
  const [seen, setSeen] = useState<string | null | undefined>(undefined);
  const [example, setExample] = useState(false);
  useEffect(() => {
    let alive = true;
    void getBackend()
      .getSetting(WHATS_NEW_SETTING)
      .then((value) => {
        if (alive) setSeen(value);
      })
      .catch(() => {
        if (alive) setSeen(version);
      });
    return () => {
      alive = false;
    };
  }, []);
  if (seen === undefined || !showWhatsNew(version, seen, hasHistory)) return null;
  const close = (): void => {
    setSeen(version);
    void getBackend()
      .setSetting(WHATS_NEW_SETTING, version)
      .catch(() => undefined);
  };
  return (
    <section
      className="home-card whats-new has-dismiss"
      aria-labelledby="whats-new-title"
    >
      <CloseButton variant="card" label="Close what's new" onClose={close} />
      <div className="whats-new-head">
        <span className="whats-new-badge" aria-hidden="true">
          <Icon name="sparkle" size={16} />
        </span>
        <h2 id="whats-new-title" className="section-title">
          New in Orchevia {WHATS_NEW.version}
        </h2>
      </div>
      <ul className="whats-new-list">
        {WHATS_NEW.items.map((item) => (
          <li key={item.id} className="whats-new-item">
            <span className="whats-new-icon" aria-hidden="true">
              <Icon name={item.icon} size={18} />
            </span>
            <div className="whats-new-text">
              <strong>{item.title}</strong>
              <span>{item.text}</span>
              {item.action !== undefined && (!('here' in item.action) || mayEdit()) && (
                <button
                  type="button"
                  className={`btn btn-inline ${'here' in item.action && item.action.here === 'build' ? 'btn-build' : 'btn-ghost'}`}
                  onClick={() => {
                    const action = item.action;
                    if (action === undefined) return;
                    if ('view' in action) setView(action.view);
                    else if ('here' in action) {
                      if (action.here === 'example') setExample(true);
                      else if (action.here === 'build') openBuilder();
                      // The page shows a field that gets the focus.
                      else document.getElementById('home-goal')?.focus();
                    } else setShortcutsOpen(true);
                  }}
                >
                  {item.action.label}
                </button>
              )}
            </div>
          </li>
        ))}
      </ul>
      {example && <ExampleWindow onClose={() => setExample(false)} />}
    </section>
  );
}
