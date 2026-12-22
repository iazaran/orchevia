import { getBackend } from '../lib/backend';
import { BUILTIN_ADAPTERS, type AdapterKind } from '../lib/agents';
import { helperProfile, helpersNeeded } from '../lib/missing-helpers';
import { useAppStore } from '../store';
import { confirmDialog } from './ConfirmDialog';

/** The built-in AI CLIs found on this computer. */
function installedAdapters(): AdapterKind[] {
  const { tools } = useAppStore.getState();
  return BUILTIN_ADAPTERS.filter((id) => tools.some((t) => t.id === id && t.installed));
}

/**
 * The CLI new helpers run on: an installed one a profile already uses, else
 * any installed one, else one a profile uses. Never a Custom CLI: a helper
 * made from nothing has no program to run.
 */
export function helperAdapter(
  profiles: readonly { adapter: AdapterKind }[],
  installed: readonly AdapterKind[],
): AdapterKind {
  const used = profiles
    .map((p) => p.adapter)
    .filter((adapter): adapter is Exclude<AdapterKind, 'custom'> => adapter !== 'custom');
  return (
    used.find((adapter) => installed.includes(adapter)) ??
    installed[0] ??
    used[0] ??
    'claude'
  );
}

/**
 * Before a workflow's JSON is saved or imported: when it uses AI helpers this
 * computer does not have (and no helper here takes their role), offer to
 * create them, as the recommended choice. Returns the names created; an
 * empty list when none were needed or the person chose Not now (the workflow
 * then saves with the steps' roles, to pick helpers for later).
 */
export async function offerMissingHelpers(text: string): Promise<string[]> {
  const backend = getBackend();
  const roleMap = await backend.roleMapDefault().catch(() => ({}));
  // Right after the app opens, the installed CLIs may not be known yet.
  if (useAppStore.getState().tools.length === 0)
    await useAppStore
      .getState()
      .refreshTools()
      .catch(() => undefined);
  const { profiles } = useAppStore.getState();
  const installed = installedAdapters();
  const needed = helpersNeeded(
    text,
    profiles,
    roleMap,
    helperAdapter(profiles, installed),
    installed,
  );
  if (needed.length === 0) return [];
  const one = needed.length === 1;
  const names = needed.map((helper) => `“${helper.name}”`).join(', ');
  const ok = await confirmDialog({
    title: one
      ? 'Create the AI helper this workflow uses?'
      : `Create the ${String(needed.length)} AI helpers this workflow uses?`,
    message: `This workflow uses ${names}, which ${one ? 'is' : 'are'} not set up on this computer yet. Creating ${one ? 'it' : 'them'} now is recommended: every AI step then has a helper to run on. Change ${one ? 'it' : 'them'} any time in Settings → AI agents.`,
    confirmLabel: one ? 'Create the helper' : 'Create the helpers',
    cancelLabel: 'Not now',
  });
  if (!ok) return [];
  const existing = [...useAppStore.getState().profiles];
  const created: string[] = [];
  for (const helper of needed) {
    const saved = await backend.saveAgentProfile(
      helperProfile(helper, existing, useAppStore.getState().tools),
    );
    existing.push(saved);
    created.push(saved.name);
  }
  await useAppStore.getState().refreshProfiles();
  return created;
}
