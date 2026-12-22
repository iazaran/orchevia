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
  version: '1.0.3',
  items: [
    {
      id: 'updates-again',
      icon: 'sparkle',
      title: 'Updates arrive in the app again',
      text: 'Versions 1.0.0 to 1.0.2 could not check for updates. From this version on, new releases are offered here.',
      action: { label: 'Open Settings', view: 'settings' },
    },
    {
      id: 'save-conflicts',
      icon: 'workflows',
      title: 'Keep both versions of a workflow',
      text: 'When a workflow was also saved in a browser or another window, use the newer version or keep yours as a copy.',
      action: { label: 'Open Workflows', view: 'workflows' },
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
