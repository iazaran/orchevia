import { useEffect, useState } from 'react';
import { getBackend, mayEdit } from '../lib/backend';
import { errorMessage } from '../lib/errors';
import { MOST_SHORTCUTS, savedShortcuts, SHORTCUTS_SETTING } from '../lib/home-shortcuts';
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
