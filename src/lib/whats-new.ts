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
  version: '1.4.0',
  items: [
    {
      id: 'connected-drafts',
      icon: 'sparkle',
      title: 'Drafts that know your setup',
      text: 'A new draft uses the apps, workflows and AI helpers you already have, and has chosen the ones that clearly fit.',
      action: { label: 'Draft a workflow', view: 'home' },
    },
    {
      id: 'already-there',
      icon: 'search',
      title: 'Find what you already have',
      text: 'While you type a goal on Home, Orchevia shows your workflows and templates for it. You may not need a draft.',
      action: { label: 'Open Home', view: 'home' },
    },
    {
      id: 'more-apps',
      icon: 'plug',
      title: 'Connect 17 more apps',
      text: 'HubSpot, Asana, Box, DeepL, n8n, Home Assistant and others are ready to set up. 93 in total.',
      action: { label: 'Open Apps', view: 'apps' },
    },
    {
      id: 'more-clis',
      icon: 'terminal',
      title: 'Five more AI tools and new models',
      text: 'CodeBuddy Code, Command Code, Deep Agents Code, gptme and MiMo Code, and the current Claude, Gemini and Muse models.',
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
