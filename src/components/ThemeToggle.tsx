import { useEffect, useRef, useState } from 'react';
import { getBackend, mayEdit } from '../lib/backend';
import { useMedia } from '../lib/use-media';
import { Segmented } from './Segmented';
import {
  applyTheme,
  LIGHT,
  loadThemeLocal,
  saveThemeLocal,
  type ThemeChoice,
} from '../lib/theme';

export function useTheme(): { theme: ThemeChoice; setTheme: (t: ThemeChoice) => void } {
  const [theme, setThemeState] = useState<ThemeChoice>(() => loadThemeLocal());

  const edits = useRef({ revision: 0, pending: 0 });
  useEffect(() => {
    let mounted = true;
    const refresh = (): void => {
      // A browser that may not change settings keeps its own choice.
      if (edits.current.pending || !mayEdit()) return;
      const revision = edits.current.revision;
      void getBackend()
        .getSetting('ui.theme')
        .then((saved) => {
          if (!mounted || revision !== edits.current.revision) return;
          if (saved === 'light' || saved === 'dark' || saved === 'system') {
            setThemeState(saved);
            saveThemeLocal(saved);
          }
        })
        .catch(() => {});
    };
    refresh();
    window.addEventListener('orchevia-refresh-view', refresh);
    return () => {
      mounted = false;
      window.removeEventListener('orchevia-refresh-view', refresh);
    };
  }, []);

  useEffect(() => {
    applyTheme(theme);
    const media =
      typeof window !== 'undefined' && typeof window.matchMedia === 'function'
        ? window.matchMedia(LIGHT)
        : null;
    const onChange = (): void => {
      if (theme === 'system') applyTheme('system');
    };
    media?.addEventListener('change', onChange);
    return () => {
      media?.removeEventListener('change', onChange);
    };
  }, [theme]);

  const setTheme = (next: ThemeChoice): void => {
    edits.current.revision++;
    setThemeState(next);
    saveThemeLocal(next);
    if (!mayEdit()) return;
    edits.current.pending++;
    void getBackend()
      .setSetting('ui.theme', next)
      .catch(() => {})
      .finally(() => {
        edits.current.pending--;
      });
  };

  return { theme, setTheme };
}

export function ThemeToggle({
  theme,
  setTheme,
}: {
  theme: ThemeChoice;
  setTheme: (t: ThemeChoice) => void;
}): React.JSX.Element {
  const light = useMedia(LIGHT);
  const auto = theme !== 'system' ? 'Auto' : light ? 'Auto · Light' : 'Auto · Dark';
  return (
    <div className="theme-toggle">
      <span className="field-hint" id="theme-label">
        Theme
      </span>
      <Segmented
        labelledBy="theme-label"
        size="small"
        className="segmented-fill"
        value={theme}
        onChange={setTheme}
        options={[
          { value: 'system', label: auto, title: 'Follow the system theme' },
          { value: 'dark', label: 'Dark' },
          { value: 'light', label: 'Light' },
        ]}
      />
    </div>
  );
}
