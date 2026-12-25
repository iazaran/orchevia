import { useAppStore } from '../store';
import { getBackend, pairedBrowser } from './backend';
import { LEFT_OUT, leftOut } from './older-computer';
import type { NodeConfig, StoredWorkflow, Workflow } from './workflow';

export const CHANGED_MEANWHILE =
  'The workflow changed in the meantime. Look at it, then try again.';

/** Whether an older computer kept less than it was given. */
const keptLess = (sent: Workflow, stored: StoredWorkflow): boolean =>
  pairedBrowser() !== null && leftOut(sent, stored.definition);

/** Say it when an older computer kept less of a new workflow than it was given. */
export function tellLeftOut(sent: Workflow, stored: StoredWorkflow): void {
  if (!keptLess(sent, stored)) return;
  useAppStore.getState().pushUiNotice({
    content: LEFT_OUT,
    variant: 'warn',
    group: `workflow-save:${stored.id}`,
  });
}

/**
 * The saved workflow with one step changed, and its new version. Edits still
 * waiting go first. With `seen`, only the version that the person sees is
 * changed. It fails when an older computer left the change out.
 */
export async function changeStep(
  workflowId: string,
  nodeId: string,
  change: (config: NodeConfig) => NodeConfig,
  seen?: string,
): Promise<string> {
  const store = useAppStore.getState();
  if ((store.workflowSaveStates[workflowId]?.status ?? 'saved') !== 'saved')
    await store.retryWorkflowSave(workflowId);
  const backend = getBackend();
  const saved = await backend.getWorkflow(workflowId);
  const node = saved?.definition.nodes.find((n) => n.id === nodeId);
  if (saved === null || node === undefined)
    throw new Error('This step is not in the workflow any more.');
  if (seen !== undefined && saved.updatedAt !== seen) throw new Error(CHANGED_MEANWHILE);
  const next: Workflow = {
    ...saved.definition,
    nodes: saved.definition.nodes.map((n) =>
      n.id === nodeId ? { ...n, config: change(n.config) } : n,
    ),
  };
  const stored = await backend.saveWorkflow(next, saved.updatedAt);
  await store.refreshWorkflows();
  if (keptLess(next, stored)) throw new Error(LEFT_OUT);
  return stored.updatedAt;
}
