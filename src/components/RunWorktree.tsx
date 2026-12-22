import { useState } from 'react';
import { getBackend, pairedBrowser } from '../lib/backend';
import { errorMessage } from '../lib/errors';
import { hasWorktree, worktreeText } from '../lib/worktree';
import type { StoredRun } from '../lib/workflow';
import { confirmDialog } from './ConfirmDialog';

const listed = (files: readonly string[]): string => {
  const shown = files.slice(0, 5).join(', ');
  return files.length > 5 ? `${shown} and ${String(files.length - 5)} more` : shown;
};

/**
 * Where a run with a worktree of its own works, and what happened to that
 * folder afterwards. The folder is on the person's computer, so a paired
 * browser only reads about it.
 */
export function RunWorktree({
  run,
  onMessage,
  onChanged,
}: {
  run: StoredRun;
  onMessage: (message: string | null, variant?: 'error') => void;
  onChanged: () => void;
}): React.JSX.Element | null {
  const [busy, setBusy] = useState(false);
  const worktree = run.execution?.worktree;
  const nested = run.execution?.nested !== undefined;
  const line = worktree === undefined ? null : worktreeText(worktree, run.status, nested);
  if (worktree === undefined || line === null) return null;
  const present = hasWorktree(worktree) && pairedBrowser() === null;
  const finished = ['succeeded', 'failed', 'cancelled'].includes(run.status);

  const remove = async (): Promise<void> => {
    const sure = await confirmDialog({
      title: 'Remove this worktree?',
      message: `Orchevia removes ${worktree.path ?? 'the folder'} only when Git has all of its changes and commits.${
        run.status !== 'failed'
          ? ''
          : nested
            ? ' If you recover the first run, this one starts from its first step.'
            : ' You cannot recover this run afterwards.'
      }`,
      confirmLabel: 'Remove',
      danger: true,
    });
    if (!sure) return;
    setBusy(true);
    try {
      let answer = await getBackend().removeRunWorktree(run.id, false);
      const ignored = answer.ignored ?? [];
      if (!answer.removed && ignored.length > 0) {
        const lose = await confirmDialog({
          title: 'Delete ignored files too?',
          message: `Git ignores these files, so they exist only in this folder: ${listed(ignored)}.`,
          confirmLabel: 'Delete them',
          danger: true,
        });
        if (!lose) return;
        answer = await getBackend().removeRunWorktree(run.id, true);
      }
      if (answer.removed) onMessage('Worktree removed.');
      else onMessage(`The worktree was kept. ${answer.reason ?? ''}`.trim(), 'error');
    } catch (error) {
      onMessage(errorMessage(error), 'error');
    } finally {
      setBusy(false);
      onChanged();
    }
  };

  return (
    <div className="run-worktree">
      <p className="field-hint">
        {line.text}
        {line.code !== undefined && (
          <>
            {' '}
            <code>{line.code}</code>
          </>
        )}
        {line.more !== undefined && <> {line.more}</>}
      </p>
      {present && (
        <div className="run-worktree-actions">
          <button
            type="button"
            className="btn btn-ghost btn-inline"
            onClick={() => {
              void getBackend()
                .openRunWorktree(run.id)
                .catch((error: unknown) => {
                  onMessage(errorMessage(error), 'error');
                });
            }}
          >
            Open folder
          </button>
          {finished && worktree.shared !== true && (
            <button
              type="button"
              className="btn btn-ghost btn-inline danger-hover"
              disabled={busy}
              onClick={() => {
                void remove();
              }}
            >
              Remove worktree…
            </button>
          )}
        </div>
      )}
    </div>
  );
}
