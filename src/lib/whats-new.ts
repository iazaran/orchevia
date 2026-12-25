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
      id: 'assistants',
      icon: 'headset',
      title: 'An assistant for your kind of work',
      text: 'Choose a ready one, such as for guests, invoices or a shop. It prepares the work beside you first, and repeats a job by itself only when you say so.',
      action: { label: 'Open Assistants', view: 'assistants' },
    },
    {
      id: 'services-by-name',
      icon: 'plug',
      title: 'Your apps by name',
      text: 'Connect your bookkeeping, shop or mailbox, or type the name of an online service and fill in a short form. Steps for pages, lists, files and messages need no AI.',
      action: { label: 'Open Apps', view: 'apps' },
    },
    {
      id: 'exactly-this',
      icon: 'check',
      title: 'You approve exactly what goes out',
      text: 'Read the message as it will be sent, on the computer or your phone. Orchevia notes what was sent, so that nothing goes out twice.',
      action: { label: 'Open Sent and changed', view: 'sent' },
    },
    {
      id: 'what-may-leave',
      icon: 'shield',
      title: 'You say what may leave this computer',
      text: 'Hide names, addresses and account numbers before an AI sees them, or let nothing leave this computer at all.',
      action: { label: 'Open Settings', view: 'settings' },
    },
    {
      id: 'ai-with-a-key',
      icon: 'sparkle',
      title: 'An AI without a program',
      text: 'Connect an AI with a key, or use one that runs on this computer. There is nothing to install in a terminal.',
      action: { label: 'Open AI agents', view: 'agents' },
    },
    {
      id: 'your-language',
      icon: 'compass',
      title: 'In your language',
      text: 'Orchevia now follows the language of your computer: English, French, Dutch, German or Spanish. Choose another one in Settings.',
      action: { label: 'Open Settings', view: 'settings' },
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
