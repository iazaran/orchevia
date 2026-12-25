import { useAppStore } from '../store';
import { getBackend } from './backend';
import type { Workflow } from './workflow';

/**
 * Change a workflow as it is stored now, not as this page read it: another
 * device can have edited it since. Null leaves it as it is. A change in the
 * short time between is refused by the computer, and nothing is overwritten.
 */
export async function changeStored(
  id: string,
  change: (workflow: Workflow) => Workflow | null,
): Promise<boolean> {
  const stored = await getBackend().getWorkflow(id);
  const next = stored === null ? null : change(stored.definition);
  if (stored === null || next === null) return false;
  await getBackend().saveWorkflow(next, stored.updatedAt);
  // It is saved, also when the list cannot be read again right now.
  await useAppStore
    .getState()
    .refreshWorkflows()
    .catch(() => undefined);
  return true;
}
