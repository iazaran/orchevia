import { useAppStore } from '../store';
import { getBackend } from './backend';
import type { NodeConfig } from './workflow';

/**
 * The saved workflow with one step changed, and its new version. Edits still
 * waiting go first. With `seen`, only the version that the person sees is
 * changed.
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
  if (seen !== undefined && saved.updatedAt !== seen)
    throw new Error('The workflow changed in the meantime. Look at it, then try again.');
  const { updatedAt } = await backend.saveWorkflow(
    {
      ...saved.definition,
      nodes: saved.definition.nodes.map((n) =>
        n.id === nodeId ? { ...n, config: change(n.config) } : n,
      ),
    },
    saved.updatedAt,
  );
  await store.refreshWorkflows();
  return updatedAt;
}
