import { useState } from 'react';
import { useDraftText } from './DraftText';

export function isDesktop(): boolean {
  return (
    typeof window !== 'undefined' &&
    ('__TAURI_INTERNALS__' in window || '__TAURI__' in window)
  );
}

/**
 * Browse… for a folder or a file with the system picker (Tauri dialog
 * plugin). Files are never filtered by type: agents read far more than text.
 * Renders nothing in the browser preview, where no native dialog exists.
 */
export function BrowseButton({
  pick,
  value,
  onPicked,
  disabled = false,
  label,
}: {
  pick: 'folder' | 'file';
  /** The current value; the picker opens there when it is a full path. */
  value?: string;
  onPicked: (path: string) => void;
  disabled?: boolean;
  /** Accessible name, e.g. "Browse for Document to translate". */
  label?: string;
}): React.JSX.Element | null {
  const [busy, setBusy] = useState(false);
  if (!isDesktop()) return null;
  const browse = (): void => {
    setBusy(true);
    void (async () => {
      try {
        const { open } = await import('@tauri-apps/plugin-dialog');
        const current = (value ?? '').trim();
        const selected = await open({
          directory: pick === 'folder',
          multiple: false,
          ...(current.startsWith('/') || /^[A-Za-z]:[\\/]/.test(current)
            ? { defaultPath: current }
            : {}),
        });
        if (typeof selected === 'string' && selected !== '') onPicked(selected);
      } catch {
        // No dialog available: the path can still be typed.
      } finally {
        setBusy(false);
      }
    })();
  };
  return (
    <button
      type="button"
      className="btn"
      style={{ whiteSpace: 'nowrap' }}
      disabled={busy || disabled}
      onClick={browse}
      title={`Choose a ${pick} with the system picker`}
      {...(label === undefined ? {} : { 'aria-label': label })}
    >
      {busy ? '…' : 'Browse…'}
    </button>
  );
}

/**
 * Path field with a native Browse button (Tauri dialog plugin): a folder by
 * default, or a file with `pick="file"`. Falls back to a plain text input in
 * the browser mock, where no native dialog exists.
 */
export function DirPicker({
  id,
  label,
  value,
  placeholder,
  onChange,
  onPicked,
  pick = 'folder',
  fromPicked,
}: {
  id: string;
  label: string;
  value: string;
  placeholder?: string;
  onChange: (v: string) => void;
  onPicked?: (path: string) => void;
  /** What the system picker chooses. */
  pick?: 'folder' | 'file';
  /** Rewrite a picked path before it is stored (e.g. relative to a folder). */
  fromPicked?: (path: string) => string;
}): React.JSX.Element {
  // Callers store the path trimmed; keep a typed space (`My Repo`) visible.
  const [shown, setDraft] = useDraftText(value, (text) => text.trim());

  return (
    <div className="field">
      <label className="field-label" htmlFor={id}>
        {label}
      </label>
      <div style={{ display: 'flex', gap: 8 }}>
        <input
          id={id}
          className="input"
          placeholder={placeholder ?? '/path/to/repo'}
          value={shown}
          onChange={(e) => {
            setDraft(e.target.value);
            onChange(e.target.value);
          }}
        />
        <BrowseButton
          pick={pick}
          onPicked={(selected) => {
            const path = fromPicked ? fromPicked(selected) : selected;
            onChange(path);
            onPicked?.(path);
          }}
        />
      </div>
    </div>
  );
}
