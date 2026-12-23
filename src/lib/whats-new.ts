import type { IconName } from '../components/Icon';
import type { View } from '../store';

/** The version whose notes someone closed, so Home shows each release's once. */
export const WHATS_NEW_SETTING = 'whatsNew.seen';

export interface WhatsNewItem {
  id: string;
  icon: IconName;
  title: string;
  text: string;
  /** Where the item's button goes: a page, or the shortcuts sheet. */
  action?: { label: string; view: View } | { label: string; shortcuts: true };
}

/**
 * The highlights of a minor version, in people's words. Home shows them while a
 * version of it runs, so a minor version without new notes shows nothing rather
 * than old news. A patch keeps them: it adds a line at most, and its fixes are in
 * the changelog.
 */
export const WHATS_NEW: { version: string; items: WhatsNewItem[] } = {
  version: '1.1',
  items: [
    {
      id: 'approve-on-phone',
      icon: 'inbox',
      title: 'Approve from your phone',
      text: 'Pair a phone with a QR code in Connected devices. It gets an alert when a run needs you, and you decide what it may do.',
      action: { label: 'Open Settings', view: 'settings' },
    },
    {
      id: 'connected-drafts',
      icon: 'sparkle',
      title: 'Drafts that know your setup',
      text: 'A new draft uses the apps, workflows and AI helpers you already have, and has chosen the ones that clearly fit.',
      action: { label: 'Draft a workflow', view: 'home' },
    },
    {
      id: 'run-a-workflow',
      icon: 'workflows',
      title: 'Workflows that run workflows',
      text: 'Add the step Run a workflow, once or for each item of a list. Each ticket can have its own Git worktree.',
      action: { label: 'Open Workflows', view: 'workflows' },
    },
    {
      id: 'workflow-history',
      icon: 'history',
      title: 'Undo, history and backups',
      text: 'Undo any change, restore an earlier version of a workflow, or save everything to one backup file.',
      action: { label: 'Open Workflows', view: 'workflows' },
    },
    {
      id: 'more-triggers',
      icon: 'automations',
      title: 'More ways to start and be told',
      text: 'Start when checks fail, an issue is opened or a file arrives. Get alerts in Slack, Discord, Teams, ntfy or email.',
      action: { label: 'Open Automations', view: 'automations' },
    },
    {
      id: 'more-tools',
      icon: 'plug',
      title: '17 more apps and five more AI tools',
      text: 'HubSpot, Asana, Box, n8n, Home Assistant and others are ready to set up, with the current AI models.',
      action: { label: 'Open Apps', view: 'apps' },
    },
    {
      id: 'windows',
      icon: 'terminal',
      title: 'A preview for Windows 11',
      text: 'Orchevia now also has an installer for Windows. It is a first version, so tell us what does not work.',
    },
  ],
};

const minor = (version: string): string => version.split('.').slice(0, 2).join('.');

/**
 * Whether Home shows the notes: they belong to this minor version, were not closed
 * for it or a patch of it, and the person used an earlier version (a closed earlier
 * note, or runs already in history). A first start has setup instead.
 */
export function showWhatsNew(
  current: string,
  seen: string | null,
  hasHistory: boolean,
): boolean {
  if (WHATS_NEW.version !== minor(current)) return false;
  return seen === null ? hasHistory : minor(seen) !== WHATS_NEW.version;
}
