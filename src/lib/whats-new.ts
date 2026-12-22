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
 * What changed for people in this release, in their words. Home shows it only
 * while `version` is the running version, so a release without new notes
 * shows nothing rather than old news.
 */
export const WHATS_NEW: { version: string; items: WhatsNewItem[] } = {
  version: '1.1.0',
  items: [
    {
      id: 'workflow-history',
      icon: 'history',
      title: 'Undo and earlier versions',
      text: 'Undo any change with Ctrl or ⌘ + Z. Open History in a workflow’s menu to look at an earlier version and restore it.',
      action: { label: 'Open Workflows', view: 'workflows' },
    },
    {
      id: 'phone-alerts',
      icon: 'inbox',
      title: 'Alerts on your phone and in chat',
      text: 'Get approvals and failures through the ntfy app, Slack, Discord, Teams or email, sent straight from this computer.',
      action: { label: 'Open Automations', view: 'automations' },
    },
    {
      id: 'more-triggers',
      icon: 'automations',
      title: 'More ways to start a workflow',
      text: 'Choose weekdays and a time zone, or start when checks fail, an issue is opened or a file arrives in a folder.',
      action: { label: 'Open Automations', view: 'automations' },
    },
    {
      id: 'monthly-budget',
      icon: 'usage',
      title: 'A monthly budget for AI steps',
      text: 'Orchevia tells you at 80 and 100 percent and can hold schedules until the next month.',
      action: { label: 'Open Usage & costs', view: 'usage' },
    },
    {
      id: 'backup',
      icon: 'folder',
      title: 'Back up everything in one file',
      text: 'Save your workflows, runs and settings, and restore them on this or another computer.',
      action: { label: 'Open Settings', view: 'settings' },
    },
  ],
};

/**
 * Whether Home shows the notes: they belong to this version, were not closed
 * for it, and the person used an earlier version (a closed earlier note, or
 * runs already in history). A first start has setup instead.
 */
export function showWhatsNew(
  current: string,
  seen: string | null,
  hasHistory: boolean,
): boolean {
  if (WHATS_NEW.version !== current || seen === current) return false;
  return seen !== null || hasHistory;
}
