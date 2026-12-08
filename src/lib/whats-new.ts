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
  version: '0.6.1',
  items: [
    {
      id: 'settings',
      icon: 'settings',
      title: 'Settings, easier to find your way',
      text: 'Your version and updates come first. AI agents, apps and local tools each have a page of their own.',
      action: { label: 'Open Settings', view: 'settings' },
    },
    {
      id: 'apps',
      icon: 'plug',
      title: 'Apps with their logos',
      text: 'Spot Google Workspace, GitHub, Slack or Notion at a glance, and add a popular one in one click.',
      action: { label: 'See apps', view: 'apps' },
    },
    {
      id: 'helpers',
      icon: 'sparkle',
      title: 'Paste any workflow',
      text: 'When a workflow names an AI helper you do not have, Orchevia offers to create it instead of stopping.',
    },
    {
      id: 'keys',
      icon: 'command',
      title: 'Keyboard shortcuts',
      text: 'Press ? anywhere to see them: Ctrl/⌘ + 1–5 for the main pages, Ctrl/⌘ + , for Settings.',
      action: { label: 'Show shortcuts', shortcuts: true },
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
