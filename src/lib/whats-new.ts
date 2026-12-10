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
  version: '0.7.2',
  items: [
    {
      id: 'linux',
      icon: 'terminal',
      title: 'Linux downloads and updates',
      text: 'If you installed through APT, this release arrives with your regular system updates. The 0.7.0 packaging update restored AppImage launch on Debian 13.',
    },
    {
      id: 'assist',
      icon: 'workflows',
      title: 'Review workflow changes before applying',
      text: 'Introduced in 0.7.0, Refine previews proposed steps, settings and prompts. You can revise your request from the review.',
      action: { label: 'Open Workflows', view: 'workflows' },
    },
    {
      id: 'known-models',
      icon: 'agents',
      title: 'Known models fit narrow windows',
      text: 'The 0.7.0 layout keeps the Add button on one line beside its model name field.',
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
