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
  version: '0.7.6',
  items: [
    {
      id: 'form-actions',
      icon: 'workflows',
      title: 'Keep form controls in reach',
      text: 'Scroll through a long workflow request without losing the title, close button or Generate button.',
      action: { label: 'Open Workflows', view: 'workflows' },
    },
    {
      id: 'automation-forms',
      icon: 'automations',
      title: 'Review a schedule before saving',
      text: 'Save and Cancel stay visible while you check inputs on a schedule or watcher.',
      action: { label: 'Open Automations', view: 'automations' },
    },
    {
      id: 'profile-roles',
      icon: 'agents',
      title: 'Choose a Planner on each AI',
      text: 'Add the same roles on each tool and compare models before saving. New Codex profiles start with GPT-6.3 Astra.',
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
