import type { IconName } from '../components/Icon';
import type { View } from '../store';

/** The version whose notes someone closed, so Home shows each release's once. */
export const WHATS_NEW_SETTING = 'whatsNew.seen';

export interface WhatsNewItem {
  id: string;
  icon: IconName;
  title: string;
  text: string;
  /** Where the item's button goes: a page, the shortcuts sheet, or what is meant
   * on Home. The notes stand on Home, so a button that opens Home does nothing. */
  action?:
    | { label: string; view: Exclude<View, 'home'> }
    | { label: string; shortcuts: true }
    | { label: string; here: 'example' | 'task' };
}

/**
 * The highlights of a minor version, in people's words. Home shows them while a
 * version of it runs, so a minor version without new notes shows nothing rather
 * than old news. A patch keeps them: it adds a line at most, and its fixes are in
 * the changelog.
 */
export const WHATS_NEW: { version: string; items: WhatsNewItem[] } = {
  version: '1.4',
  items: [
    {
      id: 'reliability',
      icon: 'check',
      title: 'Which workflows need attention?',
      text: 'Open Workflow reliability on Home to see repeated failures, open the last one or save a report.',
      action: { label: 'Open Runs', view: 'runs' },
    },
    {
      id: 'task-lists',
      icon: 'search',
      title: 'Read tasks without AI',
      text: 'Try “Todoist tasks” or “Asana tasks” on Home. Pick a project to read its tasks.',
      action: { label: 'Go to the field', here: 'task' },
    },
    {
      id: 'more-tools',
      icon: 'plug',
      title: 'New AI tools',
      text: 'Set up AIChat or ShellGPT. Look up public repositories with DeepWiki or read the Astro and Svelte guides.',
      action: { label: 'Open AI agents', view: 'agents' },
    },
    {
      id: 'try-an-example',
      icon: 'play',
      title: 'See it work before you set anything up',
      text: 'Try an example: made-up invoices go in, and reminders come out. You need no AI and no account.',
      action: { label: 'Try an example', here: 'example' },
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
