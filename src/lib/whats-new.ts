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
  version: '0.7.4',
  items: [
    {
      id: 'run-results',
      icon: 'runs',
      title: 'Find the files your workflow made',
      text: 'Runs shows deliverables first and puts Open full report above the preview. Use Show all files to see diagnostics.',
      action: { label: 'Open Runs', view: 'runs' },
    },
    {
      id: 'draft-review',
      icon: 'workflows',
      title: 'Read the proposed steps before accepting',
      text: 'Generated drafts open with the steps visible. You can scroll through the details while keeping the review actions in view.',
      action: { label: 'Open Workflows', view: 'workflows' },
    },
    {
      id: 'agent-setup',
      icon: 'agents',
      title: 'Set up agents and plans in one place',
      text: 'Find your local CLIs and profiles, check setup, and go straight to the billing plan for each CLI.',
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
