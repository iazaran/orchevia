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
  version: '0.7.0',
  items: [
    {
      id: 'assist',
      icon: 'workflows',
      title: 'Review workflow changes before applying',
      text: 'Assist is now Refine. See proposed steps, settings and prompts before applying changes, or edit your request from the review.',
      action: { label: 'Open Workflows', view: 'workflows' },
    },
    {
      id: 'linux',
      icon: 'terminal',
      title: 'AppImage support on Debian 13',
      text: 'The Linux AppImage starts on Debian 13 again.',
    },
    {
      id: 'known-models',
      icon: 'agents',
      title: 'Known models fit narrow windows',
      text: 'The Add button now stays on one line beside its model name field.',
      action: { label: 'Open AI agents', view: 'agents' },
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
