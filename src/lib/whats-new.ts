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
  version: '0.8.0',
  items: [
    {
      id: 'generation-progress',
      icon: 'workflows',
      title: 'Follow a draft as it takes shape',
      text: 'See when the CLI last responded. Cancel a long wait, keep the request and compare retry times.',
      action: { label: 'Open Workflows', view: 'workflows' },
    },
    {
      id: 'draft-checks',
      icon: 'automations',
      title: 'Check a draft before scheduling it',
      text: 'Review required files, tools and failure routes in the preview. Check whether a failed step could still lead to publishing.',
      action: { label: 'Open Automations', view: 'automations' },
    },
    {
      id: 'agent-models',
      icon: 'agents',
      title: 'Choose a model and effort for each CLI',
      text: 'Refresh detection to see models and reasoning levels reported by Codex and Claude Code. Saved choices stay in place.',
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
