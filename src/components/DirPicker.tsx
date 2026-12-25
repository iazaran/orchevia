import { useState } from 'react';
import { pairedBrowser } from '../lib/backend';
import { errorMessage } from '../lib/errors';
import { t } from '../lib/language';
import { isFullPath } from '../lib/paths';
import { pickedNameProblem } from '../lib/picked-names';
import { useNow } from '../lib/use-now';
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
 * Renders nothing in the browser preview, where no native dialog exists. What
 * has a name that cannot be used is not taken, and the person reads why.
 */
export function BrowseButton({
  id,
  pick,
  value,
  onPicked,
  onPickedAll,
  refuse,
  disabled = false,
  label,
  text = 'Browse…',
  className = 'btn',
}: {
  id?: string;
  /** `files` lets the person pick more than one (`onPickedAll`). */
  pick: 'folder' | 'file' | 'files';
  /** The current value; the picker opens there when it is a full path. */
  value?: string;
  onPicked: (path: string) => void;
  onPickedAll?: (paths: string[]) => void;
  /** Why a file cannot be used for this, when its name alone would do. */
  refuse?: (path: string) => string | null;
  disabled?: boolean;
  /** Accessible name, e.g. "Browse for Document to translate". */
  label?: string;
  /** Shown text, when picking does more than fill in a field. */
  text?: string;
  className?: string;
}): React.JSX.Element | null {
  const [busy, setBusy] = useState(false);
  // The window of the system can stay open while the page changes.
  const now = useNow({ onPicked, onPickedAll, refuse });
  const browser = pairedBrowser();
  const [folders, setFolders] = useState<{
    path: string;
    parent: string | null;
    items: { name: string; folder: boolean; path: string }[];
    more: boolean;
  } | null>(null);
  const [error, setError] = useState('');
  const [marked, setMarked] = useState<string[]>([]);
  const [refused, setRefused] = useState<string[]>([]);
  const title =
    pick === 'files'
      ? 'Choose files'
      : pick === 'file'
        ? 'Choose a file'
        : 'Choose a folder';
  const close = (): void => {
    setError('');
    setFolders(null);
    setMarked([]);
  };
  if (!isDesktop() && !browser) return null;
  const take = (paths: readonly string[]): void => {
    const { onPicked, onPickedAll, refuse } = now();
    const why = (path: string): string | null =>
      pickedNameProblem(path) ?? refuse?.(path) ?? null;
    setRefused([...new Set(paths.flatMap((path) => why(path) ?? []))]);
    const good = paths.filter((path) => why(path) === null);
    const [only] = good;
    if (only === undefined) return;
    if (pick === 'files' && onPickedAll !== undefined) onPickedAll(good);
    else onPicked(only);
  };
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
    setRefused([]);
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
          multiple: pick === 'files',
          ...(isFullPath(current) ? { defaultPath: current } : {}),
        });
        const paths = Array.isArray(selected) ? selected : [selected ?? ''];
        take(paths.filter((path) => path !== ''));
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
        {...(id === undefined ? {} : { id })}
        className={className}
        style={{ whiteSpace: 'nowrap' }}
        disabled={busy || disabled}
        onClick={browse}
        title={browser ? t('Browse on {0}', [browser.device]) : title}
        {...(label === undefined ? {} : { 'aria-label': label })}
      >
        {busy ? '…' : text}
      </button>
      {refused.length > 0 && (
        <span className="field-hint picked-refused" role="alert">
          {refused.map((words) => (
            <span key={words}>{words}</span>
          ))}
        </span>
      )}
      {browser && (folders || error) && (
        <Modal label={title} onClose={close} closeDisabled={busy}>
          <h2 className="modal-title">
            {title} · <span translate="no">{browser.device}</span>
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
                    .filter((item) => item.folder || pick !== 'folder')
                    .map((item) =>
                      pick === 'files' && !item.folder ? (
                        <label key={item.path} className="pick-many">
                          <input
                            type="checkbox"
                            disabled={busy}
                            checked={marked.includes(item.path)}
                            onChange={(e) =>
                              setMarked(
                                e.target.checked
                                  ? [...marked, item.path]
                                  : marked.filter((path) => path !== item.path),
                              )
                            }
                          />
                          <span dir="auto">{item.name}</span>
                        </label>
                      ) : (
                        <button
                          type="button"
                          className="btn btn-ghost"
                          disabled={busy}
                          key={item.path}
                          onClick={() => {
                            if (item.folder) list(item.path);
                            else {
                              take([item.path]);
                              setFolders(null);
                            }
                          }}
                        >
                          {item.name}
                          {item.folder ? '/' : ''}
                        </button>
                      ),
                    )}
                </div>
                <p className="field-hint">
                  Browsing shows {folders.more ? 'the first 500 ' : ''}visible items in
                  your home and workspace folders. You can also type a path.
                </p>
              </>
            )}
          </div>
          <div className="modal-footer">
            <button type="button" className="btn" disabled={busy} onClick={close}>
              Cancel
            </button>
            {folders && pick === 'files' && (
              <button
                type="button"
                disabled={busy || marked.length === 0}
                className="btn btn-primary"
                onClick={() => {
                  take(marked);
                  close();
                }}
              >
                {marked.length <= 1
                  ? 'Choose the file'
                  : `Choose ${String(marked.length)} files`}
              </button>
            )}
            {folders && pick === 'folder' && (
              <button
                type="button"
                disabled={busy}
                className="btn btn-primary"
                onClick={() => {
                  take([folders.path]);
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
  required = false,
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
  required?: boolean;
}): React.JSX.Element {
  // Callers store the path trimmed; keep a typed space (`My Repo`) visible.
  const [shown, setDraft] = useDraftText(value, (text) => text.trim());
  const system = useSystem();

  return (
    <div className="field">
      <label className="field-label" htmlFor={id}>
        {label}
      </label>
      <div className="with-browse">
        <input
          id={id}
          className="input"
          placeholder={placeholder ?? examplePath(example, system)}
          value={shown}
          disabled={disabled}
          aria-required={required || undefined}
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
