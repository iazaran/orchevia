import { useState } from 'react';
import { getBackend } from '../lib/backend';
import { describeBackup } from '../lib/backup';
import { errorMessage } from '../lib/errors';
import { saveOpenEdits } from '../store';
import { confirmDialog } from './ConfirmDialog';
import { Notice, useNoticeMessage } from './Notice';

/** Save everything on this computer to one file, or bring a file back. */
export function BackupSection(): React.JSX.Element {
  const [busy, setBusy] = useState<'save' | 'restore' | null>(null);
  const [message, setMessage, messageVariant, messageEvent] = useNoticeMessage();

  const save = async (): Promise<void> => {
    setBusy('save');
    setMessage(null);
    try {
      const unsaved = await saveOpenEdits();
      const path = await getBackend().saveBackup();
      if (path === null) return;
      if (unsaved.length === 0) setMessage(`Saved to ${path}`);
      else
        setMessage(
          `Saved to ${path}, without the unsaved edits in ${unsaved.join(', ')}.`,
          'error',
        );
    } catch (err) {
      setMessage(errorMessage(err), 'error');
    } finally {
      setBusy(null);
    }
  };

  const restore = async (automatic: boolean): Promise<void> => {
    setBusy('restore');
    setMessage(null);
    const backend = getBackend();
    try {
      const unsaved = await saveOpenEdits();
      if (unsaved.length > 0)
        throw new Error(
          `Some edits are not saved yet and would be lost. Open ${unsaved.join(', ')} and save them first.`,
        );
      const backup = await backend.chooseBackup(automatic);
      if (backup === null) return;
      const ok = await confirmDialog({
        title: 'Replace everything with this backup?',
        message: `${describeBackup(backup)} It replaces all workflows, runs, schedules and settings on this computer, including runs that wait for you. Orchevia keeps a copy of what is here now, then restarts. Schedules and watchers start switched off.`,
        confirmLabel: 'Restore and restart',
        danger: true,
      });
      if (ok) await backend.restoreBackup();
      else await backend.discardBackup();
    } catch (err) {
      setMessage(errorMessage(err), 'error');
    } finally {
      setBusy(null);
    }
  };

  return (
    <section
      id="settings-backup"
      className="settings-card"
      aria-labelledby="settings-backup-title"
      tabIndex={-1}
    >
      <div className="settings-card-head">
        <h2 id="settings-backup-title" className="section-title">
          Backup
        </h2>
        <div className="settings-row">
          <button
            className="btn"
            disabled={busy !== null}
            aria-busy={busy === 'save'}
            onClick={() => {
              void save();
            }}
          >
            {busy === 'save' ? 'Saving…' : 'Save a backup'}
          </button>
          <button
            className="btn btn-ghost"
            disabled={busy !== null}
            aria-busy={busy === 'restore'}
            onClick={() => {
              void restore(false);
            }}
          >
            Restore a backup
          </button>
        </div>
      </div>
      <p className="field-hint">
        One file with your workflows, runs, schedules and settings. It also holds prompts
        and results, so keep it private. Passwords and keys stay in this computer’s
        keyring, and files that runs created stay in their folders.
      </p>
      <p className="field-hint">
        Orchevia also makes a copy before each update and restore, and keeps the last two.
      </p>
      <div>
        <button
          className="btn btn-ghost"
          disabled={busy !== null}
          onClick={() => {
            void restore(true);
          }}
        >
          Restore an automatic copy
        </button>
      </div>
      {message !== null && (
        <Notice
          variant={messageVariant}
          eventId={messageEvent}
          onDismiss={() => {
            setMessage(null);
          }}
        >
          {message}
        </Notice>
      )}
    </section>
  );
}
