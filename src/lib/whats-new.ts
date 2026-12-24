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
 * The highlights of a minor version, in people's words. Home shows them while a
 * version of it runs, so a minor version without new notes shows nothing rather
 * than old news. A patch keeps them: it adds a line at most, and its fixes are in
 * the changelog.
 */
export const WHATS_NEW: { version: string; items: WhatsNewItem[] } = {
  version: '1.2',
  items: [
    {
      id: 'do-it-now',
      icon: 'play',
      title: 'Say it once, and it is done',
      text: 'Type a task on Home and your AI does it right away. If you need it again, keep it and choose when it repeats.',
      action: { label: 'Open Home', view: 'home' },
    },
    {
      id: 'starts-by-itself',
      icon: 'automations',
      title: 'It starts when something happens',
      text: 'A new mail, a new post or video, a page that changes, a file that arrives, or another workflow that is done or fails.',
      action: { label: 'Open Automations', view: 'automations' },
    },
    {
      id: 'services-by-name',
      icon: 'search',
      title: 'Online services by name',
      text: 'Type a name such as WordPress or Notion, choose what to do and fill in a short form. Steps for pages, lists, files and messages need no AI.',
      action: { label: 'Open Workflows', view: 'workflows' },
    },
    {
      id: 'ai-with-a-key',
      icon: 'sparkle',
      title: 'An AI without a program',
      text: 'Connect an AI with a key, or use one that runs on this computer. There is nothing to install in a terminal.',
      action: { label: 'Open AI agents', view: 'agents' },
    },
    {
      id: 'rehearse-and-undo',
      icon: 'check',
      title: 'Rehearse first, undo later',
      text: 'A rehearsal reads real data and asks your AI, but holds back what would send or change something. After a run, put changed files back.',
      action: { label: 'Open Runs', view: 'runs' },
    },
    {
      id: 'work-you-repeat',
      icon: 'history',
      title: 'It finds the work you repeat',
      text: 'Orchevia compares what you asked your AI, on this computer only, and offers to take it over. Home shows the time that you got back.',
      action: { label: 'Open Home', view: 'home' },
    },
    {
      id: 'plain-words',
      icon: 'workflows',
      title: 'Plain words everywhere',
      text: 'Choose a step by what should happen, write conditions as sentences, and see what a workflow can touch before it runs.',
      action: { label: 'Open Workflows', view: 'workflows' },
    },
  ],
};

const minor = (version: string): string => version.split('.').slice(0, 2).join('.');

/**
 * Whether Home shows the notes: they belong to this minor version, were not closed
 * for it or a patch of it, and the person used an earlier version (a closed earlier
 * note, or runs already in history). A first start has setup instead.
 */
export function showWhatsNew(
  current: string,
  seen: string | null,
  hasHistory: boolean,
): boolean {
  if (WHATS_NEW.version !== minor(current)) return false;
  return seen === null ? hasHistory : minor(seen) !== WHATS_NEW.version;
}
