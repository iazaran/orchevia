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
    | { label: string; here: 'example' | 'task' | 'build' };
}

/**
 * The highlights of a minor version, in people's words. Home shows them while a
 * version of it runs, so a minor version without new notes shows nothing rather
 * than old news. A patch keeps them: it adds a line at most, and its fixes are in
 * the changelog.
 */
export const WHATS_NEW: { version: string; items: WhatsNewItem[] } = {
  version: '1.5',
  items: [
    {
      id: 'customer-messages',
      icon: 'chat',
      title: 'Answer customers where they write to you',
      text: 'Connect WhatsApp, Telegram, Slack, Discord or Teams. A message starts a workflow, and your AI prepares the answer from your own facts. It goes out after your yes, and every conversation has a page of its own.',
      action: { label: 'Connect a service', view: 'apps' },
    },
    {
      id: 'build-with-ai',
      icon: 'wand',
      title: 'Describe your work, and AI builds the workflow',
      text: 'Build with AI now has its own color, ideas and ready sentences. Say “every Monday at 9” or “when an invoice arrives”, and Orchevia prepares the start too.',
      action: { label: 'Build with AI', here: 'build' },
    },
    {
      id: 'change-an-answer',
      icon: 'sparkle',
      title: 'Almost right? Say what should be different',
      text: 'Give an AI a task on Home. Below its answer in Runs, write “shorter” or “in French”, and it does the task again. The first answer stays.',
      action: { label: 'Go to the field', here: 'task' },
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
