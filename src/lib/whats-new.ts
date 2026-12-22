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
  version: '1.2.0',
  items: [
    {
      id: 'phone-alerts',
      icon: 'inbox',
      title: 'Approve from your phone',
      text: 'Pair a phone with a QR code in Connected devices. It gets an alert when a run needs you, also while the page is closed.',
      action: { label: 'Open Settings', view: 'settings' },
    },
    {
      id: 'browser-access',
      icon: 'shield',
      title: 'Decide what each device may do',
      text: 'Choose view only, run and approve, or full control. A new browser waits until you approve it here.',
      action: { label: 'Open Settings', view: 'settings' },
    },
    {
      id: 'report-links',
      icon: 'file',
      title: 'Share a report with a link',
      text: 'Anyone with the link can read the report, without an account. It is encrypted and ends when you choose.',
      action: { label: 'Open Runs', view: 'runs' },
    },
    {
      id: 'terminal',
      icon: 'terminal',
      title: 'Run workflows from the terminal',
      text: 'Use orchevia run, list and status in scripts, also on a computer without a display.',
    },
    {
      id: 'project-folder',
      icon: 'folder',
      title: 'Keep workflows with your project',
      text: 'Save a workflow to a project folder, for example in Git, and see what a colleague changed before you take it over.',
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
