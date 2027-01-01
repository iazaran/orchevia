import { changedElsewhere, useAppStore } from '../store';
import { getBackend } from './backend';
import type { RunOptions } from './run-controls';
import { CHANGED_MEANWHILE } from './save-step';
import type { StoredWorkflow } from './workflow';

/** Start the open workflow as the person saw it, with the edits made so far. */
export async function startAsSeen(
  seen: StoredWorkflow,
  inputs: Record<string, string>,
  options: RunOptions,
): Promise<string> {
  const { workflowSaveStates, saveActiveWorkflow } = useAppStore.getState();
  const saveStatus = workflowSaveStates[seen.id]?.status;
  const saved =
    saveStatus === 'saving' || saveStatus === 'error'
      ? await saveActiveWorkflow()
      : undefined;
  // An undo while the start is being prepared must not change what runs.
  const version = saved ?? useAppStore.getState().workflows.find((w) => w.id === seen.id);
  // Only what the person saw starts, and not what came in while it was checked.
  if (changedElsewhere(seen, version)) throw new Error(CHANGED_MEANWHILE);
  const { runId } = await getBackend().runWorkflow(
    seen.id,
    inputs,
    options,
    version?.updatedAt,
  );
  return runId;
}
