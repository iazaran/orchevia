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
  version: '1.3',
  items: [
    {
      id: 'try-an-example',
      icon: 'play',
      title: 'See it work before you set anything up',
      text: 'Try an example: made-up invoices go in, and reminders come out. You need no AI and no account.',
      action: { label: 'Try an example', here: 'example' },
    },
    {
      id: 'your-own-words',
      icon: 'search',
      title: 'Find an action in your own words',
      text: 'Write “Which customers are overdue?” on Home, and Orchevia shows what your apps can do for that, without an AI.',
      action: { label: 'Go to the field', here: 'task' },
    },
    {
      id: 'reminders-from-an-app',
      icon: 'file',
      title: 'Reminders from your invoices',
      text: 'Unpaid invoices can come from Odoo, Pennylane, Billit, Lexware, sevdesk, Moneybird, Sage or Holded. You read each reminder first.',
      action: { label: 'Open Templates', view: 'templates' },
    },
    {
      id: 'better-drafts',
      icon: 'sparkle',
      title: 'Better drafts',
      text: 'A draft uses the apps that you name and says how many of its steps ask an AI. Rules for every AI step are written only once.',
      action: { label: 'Open Workflows', view: 'workflows' },
    },
    {
      id: 'review-on-github',
      icon: 'check',
      title: 'A pull request to its end',
      text: 'New steps push the branch, ask for a review, wait for it and answer its conversations.',
      action: { label: 'Open Workflows', view: 'workflows' },
    },
    {
      id: 'left-behind',
      icon: 'folder',
      title: 'What runs left behind',
      text: 'See the copies of projects that are still on your computer, and remove those that Git has all the work of.',
      action: { label: 'Open Tools & folders', view: 'tools' },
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
