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
  version: '1.0.0',
  items: [
    {
      id: 'running-workflows',
      icon: 'runs',
      title: 'Find the workflow that’s running',
      text: 'Open an active run from any page. Search shows start times so you can tell repeated runs apart.',
      action: { label: 'Open Runs', view: 'runs' },
    },
    {
      id: 'workflow-previews',
      icon: 'workflows',
      title: 'Pick up your last workflow',
      text: 'Home shows a preview of each recent workflow. Look for running and paused badges in the workflow list.',
      action: { label: 'Open Workflows', view: 'workflows' },
    },
    {
      id: 'template-start',
      icon: 'templates',
      title: 'Choose how to start',
      text: 'Try a pull request review or bug investigation, or choose Start from scratch for a blank canvas.',
      action: { label: 'Open Templates', view: 'templates' },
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
