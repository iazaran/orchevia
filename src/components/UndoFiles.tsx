import { useEffect, useMemo, useState } from 'react';
import { getBackend, mayEdit, mayRun } from '../lib/backend';
import { errorMessage } from '../lib/errors';
import {
  canGoBack,
  changesInWords,
  countFiles,
  UNDO_DAYS,
  UNDO_SETTING,
  UNREAD,
  whyItStays,
  type FileChange,
  type RunChanges,
} from '../lib/file-changes';
import { formatBytes } from '../lib/outputs';
import type { StoredRun } from '../lib/workflow';
import { confirmDialog } from './ConfirmDialog';
import { Modal } from './Modal';
import { Notice } from './Notice';

const WHAT: Record<FileChange['kind'], string> = {
  changed: 'changed',
  new: 'new, so it will be removed',
  deleted: 'deleted, so it comes back',
};

/** What a finished run did to the files, and the way to put them back. */
export function UndoFiles({
  run,
  onDone,
}: {
  run: StoredRun;
  onDone: () => void;
}): React.JSX.Element | null {
  const [changes, setChanges] = useState<RunChanges | null>(null);
  const [choosing, setChoosing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [missing, setMissing] = useState<string | null>(null);
  const [tries, setTries] = useState(0);

  useEffect(() => {
    if (!mayRun()) return;
    let alive = true;
    getBackend()
      .runChanges(run.id)
      .then((next) => {
        if (alive) setChanges(next);
      })
      .catch((err: unknown) => {
        // The run page works without it.
        if (alive) setMissing(errorMessage(err));
      });
    return () => {
      alive = false;
    };
  }, [run.id, run.status, tries]);

  /** Files may have changed since this page was opened, so look again. */
  const choose = (): void => {
    setBusy(true);
    setError(null);
    getBackend()
      .runChanges(run.id)
      .then((next) => {
        setChanges(next);
        setChoosing(true);
      })
      .catch((err: unknown) => setError(errorMessage(err)))
      .finally(() => setBusy(false));
  };

  const move = (files: readonly FileChange[], again: boolean): void => {
    setBusy(true);
    setError(null);
    getBackend()
      .putFilesBack(
        run.id,
        files.map(({ path, seen }) => ({ path, seen })),
        again,
      )
      .then((next) => {
        setChanges(next);
        setChoosing(false);
        onDone();
      })
      .catch((err: unknown) => {
        setError(errorMessage(err));
        setChoosing(false);
      })
      .finally(() => {
        setBusy(false);
      });
  };

  if (changes === null && missing !== null)
    return (
      <section className="undo-files" aria-label="Changes to your files">
        <p role="status">
          <span>The changes to your files cannot be shown now: {missing}</span>
          <button
            type="button"
            className="btn"
            onClick={() => {
              setMissing(null);
              setTries((n) => n + 1);
            }}
          >
            Try again
          </button>
        </p>
      </section>
    );
  if (
    changes === null ||
    (changes.files.length === 0 &&
      changes.problems.length === 0 &&
      changes.saved.length === 0 &&
      !changes.partial &&
      error === null)
  )
    return null;
  const undone = changes.files.filter((file) => file.state === 'undone');
  const own = changes.files.filter((file) => file.state === 'own');
  const left = changes.files.filter(
    (file) => file.state !== 'undone' && file.state !== 'own',
  );
  return (
    <section className="undo-files" aria-label="Changes to your files">
      {left.length > 0 && (
        <p>
          <span>
            <strong>Changes to your files:</strong> {changesInWords(left)}.
          </span>
          {mayEdit() && (
            <button type="button" className="btn" disabled={busy} onClick={choose}>
              Undo file changes…
            </button>
          )}
        </p>
      )}
      {undone.length > 0 && (
        <p role="status">
          <span>
            {countFiles(undone.length)} {undone.length === 1 ? 'is' : 'are'} as before
            this run.
          </span>
          {mayEdit() && (
            <button
              type="button"
              className="btn"
              disabled={busy}
              onClick={() => move(undone, true)}
            >
              Bring the changes back
            </button>
          )}
        </p>
      )}
      {own.length > 0 && (
        <p>
          <span>
            {countFiles(own.length)} changed after you put{' '}
            {own.length === 1 ? 'it' : 'them'} back, so{' '}
            {own.length === 1 ? 'it stays' : 'they stay'} as{' '}
            {own.length === 1 ? 'it is' : 'they are'}.
          </span>
          {mayEdit() && (
            <button
              type="button"
              className="btn"
              disabled={busy}
              onClick={() => move(own, true)}
            >
              Save the run’s version beside {own.length === 1 ? 'it' : 'them'}
            </button>
          )}
        </p>
      )}
      {changes.saved.length > 0 && (
        <p role="status">
          Saved as{' '}
          {changes.saved.map((name, index) => (
            <span key={name}>
              {index > 0 && ', '}
              <code>{name}</code>
            </span>
          ))}
          .
        </p>
      )}
      {error !== null && (
        <Notice inline variant="error">
          {error}
        </Notice>
      )}
      {changes.problems.length > 0 && (
        <Notice inline variant="warn">
          {countFiles(changes.problems.length)} stayed as{' '}
          {changes.problems.length === 1 ? 'it is' : 'they are'}:
          <ul>
            {changes.problems.map(({ relPath, problem }) => (
              <li key={relPath}>
                <code>{relPath}</code> {problem}
              </li>
            ))}
          </ul>
        </Notice>
      )}
      {changes.partial && (
        <p className="field-hint">
          Some files could not be looked at, for example because the folder is very large.
          Changes to them are not listed here.
        </p>
      )}
      {choosing && left.length > 0 && (
        <UndoDialog
          files={left}
          changes={changes}
          busy={busy}
          onUndo={(files) => move(files, false)}
          onClose={() => setChoosing(false)}
        />
      )}
    </section>
  );
}

function UndoDialog({
  files,
  changes,
  busy,
  onUndo,
  onClose,
}: {
  files: FileChange[];
  changes: RunChanges;
  busy: boolean;
  onUndo: (files: FileChange[]) => void;
  onClose: () => void;
}): React.JSX.Element {
  const possible = useMemo(() => files.filter(canGoBack), [files]);
  const [ticked, setTicked] = useState(
    () =>
      new Set(files.filter((file) => file.state === 'ready').map((file) => file.path)),
  );
  const folders = [...new Set(files.map((file) => file.folder))];
  const chosen = possible.filter((file) => ticked.has(file.path));
  const all = chosen.length === possible.length;
  const tick = (path: string, on: boolean): void => {
    const next = new Set(ticked);
    if (on) next.add(path);
    else next.delete(path);
    setTicked(next);
  };
  return (
    <Modal label="Undo file changes" onClose={onClose} closeDisabled={busy}>
      <h2 className="modal-title">Undo file changes</h2>
      <div className="modal-body">
        <p>
          The ticked files become what they were before this run. What is there now is
          kept
          {changes.keptUntil !== undefined && ` for ${String(UNDO_DAYS)} days`}, so you
          can bring it back.
        </p>
        {changes.branchMoved && (
          <Notice inline variant="warn">
            This run went to another Git branch or commit, so files of that branch are in
            the list too. Going back with Git may be better.
          </Notice>
        )}
        {possible.length > 1 && (
          <label className="check-row">
            <input
              type="checkbox"
              checked={all}
              onChange={() =>
                setTicked(new Set(all ? [] : possible.map((file) => file.path)))
              }
            />
            <span>
              <strong>All files</strong>
            </span>
          </label>
        )}
        {folders.map((folder) => (
          <div key={folder}>
            <p className="field-hint">
              In <code>{folder}</code>
            </p>
            <ul className="undo-list">
              {files
                .filter((file) => file.folder === folder)
                .map((file) => (
                  <li key={file.path}>
                    <label className="check-row">
                      <input
                        type="checkbox"
                        disabled={!canGoBack(file)}
                        checked={ticked.has(file.path)}
                        onChange={(event) => tick(file.path, event.target.checked)}
                      />
                      <span>
                        <span className="undo-name">{file.relPath}</span>{' '}
                        <span className="field-hint">
                          {file.state === 'noCopy'
                            ? `${file.kind}. There is no copy of it, mostly because of its size, so it cannot come back.`
                            : file.other !== undefined
                              ? `${file.kind}. ${whyItStays(file.other)}`
                              : file.unread === true
                                ? `${file.kind}. ${UNREAD}`
                                : `${WHAT[file.kind]}.`}
                          {file.state === 'later' &&
                            canGoBack(file) &&
                            ' Something else changed it too, and that would go as well.'}
                        </span>
                      </span>
                    </label>
                  </li>
                ))}
            </ul>
          </div>
        ))}
        <p className="field-hint">
          The list has what AI steps and commands changed while they worked. Commits,
          packages and caches are not in it.
          {changes.partial &&
            ' Some files could not be looked at, so it is not complete.'}
        </p>
      </div>
      <div className="modal-footer">
        <button type="button" className="btn btn-ghost" disabled={busy} onClick={onClose}>
          Cancel
        </button>
        <button
          type="button"
          className="btn btn-primary"
          disabled={busy || chosen.length === 0}
          onClick={() => onUndo(chosen)}
        >
          {busy
            ? 'Working…'
            : chosen.length > 0 && chosen.every((file) => file.kind === 'new')
              ? `Remove ${countFiles(chosen.length)}`
              : `Put ${countFiles(chosen.length)} back`}
        </button>
      </div>
    </Modal>
  );
}

/** Settings → Tools & folders: whether copies are kept, and their size. */
export function UndoSetting(): React.JSX.Element {
  const [on, setOn] = useState<boolean | null>(null);
  const [bytes, setBytes] = useState(0);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    void Promise.all([
      getBackend().getSetting(UNDO_SETTING),
      getBackend().undoSpace(),
    ]).then(
      ([value, space]) => {
        if (!alive) return;
        setOn(value !== '0');
        setBytes(space);
      },
      (err: unknown) => {
        if (alive) setError(errorMessage(err));
      },
    );
    return () => {
      alive = false;
    };
  }, []);
  const change = async (next: boolean): Promise<void> => {
    if (
      !next &&
      bytes > 0 &&
      !(await confirmDialog({
        title: 'Delete the copies?',
        message:
          'You can no longer undo the file changes of earlier runs. Your own files stay as they are.',
        confirmLabel: 'Delete the copies',
        danger: true,
      }))
    )
      return;
    try {
      await getBackend().setSetting(UNDO_SETTING, next ? '1' : '0');
      setOn(next);
      setBytes(await getBackend().undoSpace());
      setError(null);
    } catch (err) {
      setError(errorMessage(err));
    }
  };
  return (
    <section aria-labelledby="undo-setting-title">
      <h2 id="undo-setting-title" className="section-title">
        Undo file changes
      </h2>
      <label className="check-row">
        <input
          type="checkbox"
          checked={on !== false}
          disabled={on === null}
          onChange={(event) => void change(event.target.checked)}
        />
        <span>
          Copy files before a run changes them, so that I can put them back
          <span className="field-hint">
            The copies stay on this computer for {String(UNDO_DAYS)} days and take about 1
            GB at most.
            {bytes > 0 && ` They take ${formatBytes(bytes)} now.`}
          </span>
        </span>
      </label>
      {error !== null && (
        <Notice inline variant="error">
          {error}
        </Notice>
      )}
    </section>
  );
}
