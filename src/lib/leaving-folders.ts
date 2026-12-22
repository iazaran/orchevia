import { getBackend } from './backend';
import { leavingFolders } from './worktree';

/**
 * What a confirmation says about the worktrees that go with a run, all runs of
 * a workflow, or with neither every finished run. The runs that steps started
 * have folders too, and go with their first run.
 */
export function runFoldersLeaving(
  runId: string | null,
  workflowId?: string,
): Promise<string> {
  return getBackend()
    .runWorktreeFolders(runId, workflowId)
    .then(leavingFolders)
    .catch(
      () => ' If a run has a worktree, that goes too only when Git has everything in it.',
    );
}
