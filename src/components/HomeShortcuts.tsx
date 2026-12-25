import { useEffect, useMemo, useState } from 'react';
import { getBackend, mayEdit, mayRun } from '../lib/backend';
import type { RunStamp } from '../lib/dashboard';
import { errorMessage } from '../lib/errors';
import {
  MOST_SHORTCUTS,
  savedShortcuts,
  SHORTCUTS_SETTING,
  shortcutsOf,
} from '../lib/home-shortcuts';
import { useSimple } from '../lib/ui-mode';
import { useAppStore } from '../store';
import { Icon } from './Icon';
import './HomeShortcuts.css';

/** One change after the other, so that a quick second one finds the first. */
let lastChange: Promise<void> = Promise.resolve();

/** The workflows that the person chose for the top of Home. */
export function useChosenShortcuts(): {
  chosen: readonly string[];
  toggle: (id: string, name: string) => void;
} {
  const [chosen, setChosen] = useState<readonly string[]>([]);
  useEffect(() => {
    let alive = true;
    getBackend()
      .getSetting(SHORTCUTS_SETTING)
      .then((saved) => {
        if (alive) setChosen(savedShortcuts(saved));
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, []);
  const toggle = (id: string, name: string): void => {
    const change = async (): Promise<void> => {
      const tell = (content: string, variant: 'info' | 'error'): void => {
        useAppStore.getState().pushUiNotice({ content, text: content, variant });
      };
      try {
        const backend = getBackend();
        // Another device can have changed them, and workflows can be gone.
        const known = new Set(useAppStore.getState().workflows.map((one) => one.id));
        const saved = savedShortcuts(await backend.getSetting(SHORTCUTS_SETTING));
        const before = saved.filter((one) => known.has(one));
        const isThere = before.includes(id);
        if (!isThere && before.length >= MOST_SHORTCUTS) {
          tell(
            `Home has room for ${String(MOST_SHORTCUTS)} shortcuts. Take one away first.`,
            'info',
          );
          return;
        }
        const next = isThere ? before.filter((one) => one !== id) : [...before, id];
        await backend.setSetting(SHORTCUTS_SETTING, JSON.stringify(next));
        setChosen(next);
        tell(
          isThere
            ? `“${name}” is no longer a shortcut.`
            : `“${name}” stays at the top of Home.`,
          'info',
        );
      } catch (error) {
        tell(errorMessage(error), 'error');
      }
    };
    lastChange = lastChange.then(change);
  };
  return { chosen, toggle };
}

export function ShortcutButton({
  id,
  name,
  chosen,
  onToggle,
}: {
  id: string;
  name: string;
  chosen: readonly string[];
  onToggle: (id: string, name: string) => void;
}): React.JSX.Element | null {
  if (!mayEdit()) return null;
  const isChosen = chosen.includes(id);
  return (
    <button
      type="button"
      className="btn btn-ghost btn-icon home-keep"
      aria-pressed={isChosen}
      aria-label={`Keep ${name} at the top`}
      title={isChosen ? 'Do not keep it at the top any more' : 'Keep it at the top'}
      onClick={() => onToggle(id, name)}
    >
      <Icon name="bookmark" size={16} />
    </button>
  );
}

/** What this person starts by hand, one press away. */
export function HomeShortcuts({
  stamps,
  now,
  chosen,
  onToggle,
  onOpen,
}: {
  stamps: readonly RunStamp[];
  now: number;
  chosen: readonly string[];
  onToggle: (id: string, name: string) => void;
  onOpen: (id: string, run: boolean) => void;
}): React.JSX.Element | null {
  const workflows = useAppStore((s) => s.workflows);
  const schedules = useAppStore((s) => s.schedules);
  const watchers = useAppStore((s) => s.watchers);
  const simple = useSimple();
  const startsByItself = useMemo(
    () =>
      new Set(
        [...schedules, ...watchers]
          .filter((one) => one.enabled)
          .map((one) => one.workflowId),
      ),
    [schedules, watchers],
  );
  const shortcuts = shortcutsOf({
    workflows,
    stamps,
    chosen,
    startsByItself,
    now,
    most: simple ? 4 : 6,
  });
  if (shortcuts.length === 0) return null;
  return (
    <section className="home-shortcuts" aria-labelledby="home-shortcuts-title">
      <h2 id="home-shortcuts-title" className="section-title">
        Your shortcuts
      </h2>
      <ul>
        {shortcuts.map(({ workflow, why }) => (
          <li key={workflow.id} className="home-shortcut-card">
            <button
              type="button"
              className="home-shortcut-open"
              onClick={() => onOpen(workflow.id, false)}
            >
              <strong>{workflow.name}</strong>
              <span className="field-hint">{why}</span>
            </button>
            <ShortcutButton
              id={workflow.id}
              name={workflow.name}
              chosen={chosen}
              onToggle={onToggle}
            />
            {mayRun() && (
              <button
                type="button"
                className="btn btn-primary btn-icon"
                aria-label={`Run ${workflow.name}`}
                title="Run it"
                onClick={() => onOpen(workflow.id, true)}
              >
                <Icon name="play" size={16} />
              </button>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}
