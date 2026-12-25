import { useEffect, useState } from 'react';
import { getBackend } from '../lib/backend';
import { describeBackup, type BackupSummary } from '../lib/backup';
import { errorMessage } from '../lib/errors';
import {
  START_PROBLEM_TEXT,
  copiesHelp,
  type AutomaticCopy,
  type StartProblem,
} from '../lib/start-problem';
import { useLanguage } from '../lib/language';
import { applyTheme, loadThemeLocal } from '../lib/theme';
import { formatTime } from '../lib/time';
import { RECOVERY_URL } from '../lib/updates';
import { ConfirmHost, confirmDialog } from './ConfirmDialog';
import { CopyButton } from './CopyButton';
import { Notice, useNoticeMessage } from './Notice';
import './StartProblemScreen.css';

function copyName(copy: AutomaticCopy): string {
  return `${formatTime(copy.madeAt)}, before ${copy.beforeRestore ? 'a restore' : 'an update'}`;
}

/**
 * All that the window shows when the database could not be opened. Nothing else
 * of the app runs then, so this uses only commands that work without it.
 * `children` is the app, for a window that has no such problem.
 */
export function StartProblemScreen({
  children,
}: {
  children: React.ReactNode;
}): React.ReactNode {
  useLanguage();
  const [problem, setProblem] = useState<StartProblem | null | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const [message, setMessage, variant, eventId] = useNoticeMessage('error');

  useEffect(() => {
    applyTheme(loadThemeLocal());
    let alive = true;
    void getBackend()
      .startProblem()
      .catch(() => null)
      .then((found) => {
        if (alive) setProblem(found);
      });
    return () => {
      alive = false;
    };
  }, []);

  if (problem === undefined) return null;
  if (problem === null) return children;

  // The buttons stay enabled: a disabled one cannot get the focus back when the
  // person closes the question that it opened.
  const act = async (work: () => Promise<void>): Promise<void> => {
    if (busy) return;
    setBusy(true);
    setMessage(null);
    try {
      // The app restarts when this works.
      await work();
    } catch (err) {
      setMessage(errorMessage(err), 'error');
    } finally {
      setBusy(false);
    }
  };

  const restore = async (choose: () => Promise<BackupSummary | null>): Promise<void> => {
    const backend = getBackend();
    const backup = await choose();
    if (backup === null) return;
    const ok = await confirmDialog({
      title: 'Go back to this copy?',
      message: `${describeBackup(backup)} Work that is newer than this copy is not in it. Orchevia keeps the file that it could not open, then restarts. Schedules and watchers start switched off.`,
      confirmLabel: 'Go back and restart',
    });
    if (ok) await backend.restoreBackup();
    else await backend.discardBackup();
  };

  const startEmpty = async (): Promise<void> => {
    const ok = await confirmDialog({
      title: 'Start without your workflows?',
      message:
        'Orchevia moves the damaged file to its folder “backups” and starts as if it were new: without workflows, runs, schedules and settings. You can still restore a backup later.',
      confirmLabel: 'Start empty',
      danger: true,
    });
    if (ok) await getBackend().startEmpty();
  };

  const useCopies = copiesHelp(problem.kind);
  return (
    <main className="start-problem">
      <h1>Orchevia could not open your data</h1>
      <p>{START_PROBLEM_TEXT[problem.kind]}</p>
      {message !== null && (
        <Notice
          inline
          variant={variant}
          eventId={eventId}
          onDismiss={() => {
            setMessage(null);
          }}
        >
          {message}
        </Notice>
      )}
      <div className="start-problem-actions">
        <button
          className="btn btn-primary"
          aria-disabled={busy}
          onClick={() => {
            void act(() => getBackend().startAgain());
          }}
        >
          Try again
        </button>
        <button
          className="btn btn-ghost"
          onClick={() => {
            void getBackend()
              .openExternalUrl(RECOVERY_URL)
              .catch((err: unknown) => {
                setMessage(errorMessage(err), 'error');
              });
          }}
        >
          Read the help page
        </button>
      </div>

      {useCopies && (
        <section aria-labelledby="start-problem-copies">
          <h2 id="start-problem-copies">Go back to a copy</h2>
          <p className="field-hint">
            {problem.copies.length === 0
              ? 'Orchevia has made no copy on this computer yet. It makes one before each update and restore.'
              : 'Orchevia made these copies itself. You see what is in one before anything changes.'}
          </p>
          {problem.copies.length > 0 && (
            <ul>
              {problem.copies.map((copy) => (
                <li key={copy.name}>
                  <button
                    className="btn"
                    aria-disabled={busy}
                    onClick={() => {
                      void act(() =>
                        restore(() => getBackend().chooseAutomaticCopy(copy.name)),
                      );
                    }}
                  >
                    {copyName(copy)}
                  </button>
                </li>
              ))}
            </ul>
          )}
          <div className="start-problem-actions">
            <button
              className="btn"
              aria-disabled={busy}
              onClick={() => {
                void act(() => restore(() => getBackend().chooseBackup(false)));
              }}
            >
              Choose a backup that you saved
            </button>
            {problem.kind === 'damaged' && (
              <button
                className="btn btn-ghost"
                aria-disabled={busy}
                onClick={() => {
                  void act(startEmpty);
                }}
              >
                Start without your workflows
              </button>
            )}
          </div>
        </section>
      )}

      <section aria-labelledby="start-problem-details">
        <h2 id="start-problem-details">Details</h2>
        <dl>
          <dt>Your data</dt>
          <dd>{problem.database}</dd>
          <dt>What the system said</dt>
          <dd>{problem.detail}</dd>
          <dt>Version</dt>
          <dd>{problem.version}</dd>
        </dl>
        <CopyButton
          text={`Orchevia ${problem.version} could not open ${problem.database}: ${problem.detail}`}
          label="Copy the details"
          className="btn btn-ghost"
        />
      </section>
      <ConfirmHost />
    </main>
  );
}
