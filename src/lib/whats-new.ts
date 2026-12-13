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
  version: '0.7.5',
  items: [
    {
      id: 'run-results',
      icon: 'runs',
      title: 'Follow a run and save its results',
      text: 'See what needs you in Activity, compare parallel steps in Timing and save a copy of a file the workflow returned.',
      action: { label: 'Open Runs', view: 'runs' },
    },
    {
      id: 'automation-inputs',
      icon: 'workflows',
      title: 'Give every schedule its own inputs',
      text: 'Choose the inputs for each schedule or watcher. Reset a value to follow changes to the workflow default.',
      action: { label: 'Open Automations', view: 'automations' },
    },
    {
      id: 'agent-setup',
      icon: 'agents',
      title: 'Find a profile and choose its speed',
      text: 'Describe what a profile is best for. Review each helper in a draft. Claude Code and Codex can check whether Fast mode is available.',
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
