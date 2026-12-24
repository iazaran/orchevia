import { useState } from 'react';
import { pairedBrowser } from '../lib/backend';
import { errorMessage } from '../lib/errors';
import { isFullPath } from '../lib/paths';
import { Modal } from './Modal';
import { Notice } from './Notice';
import { useDraftText } from './DraftText';
import { examplePath } from '../lib/system';
import { useSystem } from './useSystem';

export function isDesktop(): boolean {
  return (
    typeof window !== 'undefined' &&
    ('__TAURI_INTERNALS__' in window || '__TAURI__' in window)
  );
}

/** Whether a folder or file can be picked here; the browser preview cannot. */
export function canBrowse(): boolean {
  return isDesktop() || pairedBrowser() !== null;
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
  text = 'Browse…',
  className = 'btn',
}: {
  pick: 'folder' | 'file';
  /** The current value; the picker opens there when it is a full path. */
  value?: string;
  onPicked: (path: string) => void;
  disabled?: boolean;
  /** Accessible name, e.g. "Browse for Document to translate". */
  label?: string;
  /** Shown text, when picking does more than fill in a field. */
  text?: string;
  className?: string;
}): React.JSX.Element | null {
  const [busy, setBusy] = useState(false);
  const browser = pairedBrowser();
  const [folders, setFolders] = useState<{
    path: string;
    parent: string | null;
    items: { name: string; folder: boolean; path: string }[];
    more: boolean;
  } | null>(null);
  const [error, setError] = useState('');
  if (!isDesktop() && !browser) return null;
  const list = (path: string): void => {
    if (!browser) return;
    setBusy(true);
    setError('');
    void browser
      .invoke('browse_folder', { path })
      .then((data) => setFolders(data as typeof folders))
      .catch((e: unknown) => setError(errorMessage(e)))
      .finally(() => setBusy(false));
  };
  const browse = (): void => {
    if (browser) {
      list('');
      return;
    }
    setBusy(true);
    void (async () => {
      try {
        const { open } = await import('@tauri-apps/plugin-dialog');
        const current = (value ?? '').trim();
        const selected = await open({
          directory: pick === 'folder',
          multiple: false,
          ...(isFullPath(current) ? { defaultPath: current } : {}),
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
    <>
      <button
        type="button"
        className={className}
        style={{ whiteSpace: 'nowrap' }}
        disabled={busy || disabled}
        onClick={browse}
        title={
          browser
            ? 'Browse on ' + browser.device
            : 'Choose a ' + pick + ' with the system picker'
        }
        {...(label === undefined ? {} : { 'aria-label': label })}
      >
        {busy ? '…' : text}
      </button>
      {browser && (folders || error) && (
        <Modal
          label={'Choose a ' + pick}
          onClose={() => {
            setError('');
            setFolders(null);
          }}
          closeDisabled={busy}
        >
          <h2 className="modal-title">
            Choose a {pick} · {browser.device}
          </h2>
          <div className="modal-body">
            {error && <Notice variant="error">{error}</Notice>}
            {folders && (
              <>
                <p className="field-hint" style={{ overflowWrap: 'anywhere' }}>
                  {folders.path}
                </p>
                {folders.parent && (
                  <button
                    type="button"
                    className="btn"
                    disabled={busy}
                    onClick={() => list(folders.parent ?? '')}
                  >
                    Parent folder
                  </button>
                )}
                <div className="paired-folder">
                  {folders.items
                    .filter((item) => item.folder || pick === 'file')
                    .map((item) => (
                      <button
                        type="button"
                        className="btn btn-ghost"
                        disabled={busy}
                        key={item.path}
                        onClick={() => {
                          if (item.folder) list(item.path);
                          else {
                            onPicked(item.path);
                            setFolders(null);
                          }
                        }}
                      >
                        {item.name}
                        {item.folder ? '/' : ''}
                      </button>
                    ))}
                </div>
                <p className="field-hint">
                  Browsing shows {folders.more ? 'the first 500 ' : ''}visible items in
                  your home and workspace folders. You can also type a path.
                </p>
              </>
            )}
          </div>
          <div className="modal-footer">
            <button
              type="button"
              className="btn"
              disabled={busy}
              onClick={() => {
                setError('');
                setFolders(null);
              }}
            >
              Cancel
            </button>
            {folders && pick === 'folder' && (
              <button
                type="button"
                disabled={busy}
                className="btn btn-primary"
                onClick={() => {
                  onPicked(folders.path);
                  setFolders(null);
                }}
              >
                Choose folder
              </button>
            )}
          </div>
        </Modal>
      )}
    </>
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
  example = 'repo',
  onChange,
  onPicked,
  pick = 'folder',
  fromPicked,
  disabled = false,
}: {
  id: string;
  label: string;
  value: string;
  placeholder?: string | undefined;
  /** The last part of the path shown while there is no `placeholder`. */
  example?: string;
  onChange: (v: string) => void;
  onPicked?: (path: string) => void;
  /** What the system picker chooses. */
  pick?: 'folder' | 'file';
  /** Rewrite a picked path before it is stored (e.g. relative to a folder). */
  fromPicked?: (path: string) => string;
  disabled?: boolean;
}): React.JSX.Element {
  // Callers store the path trimmed; keep a typed space (`My Repo`) visible.
  const [shown, setDraft] = useDraftText(value, (text) => text.trim());
  const system = useSystem();

  return (
    <div className="field">
      <label className="field-label" htmlFor={id}>
        {label}
      </label>
      <div style={{ display: 'flex', gap: 8 }}>
        <input
          id={id}
          className="input"
          placeholder={placeholder ?? examplePath(example, system)}
          value={shown}
          disabled={disabled}
          onChange={(e) => {
            setDraft(e.target.value);
            onChange(e.target.value);
          }}
        />
        <BrowseButton
          pick={pick}
          disabled={disabled}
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
