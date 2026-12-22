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
  version: '1.3.0',
  items: [
    {
      id: 'run-a-workflow',
      icon: 'workflows',
      title: 'Run one workflow from another',
      text: 'Add the step Run a workflow, once or for each item of a list. Runs shows each run that it started.',
      action: { label: 'Open Workflows', view: 'workflows' },
    },
    {
      id: 'run-worktrees',
      icon: 'folder',
      title: 'Give each ticket its own folder',
      text: 'Turn on a Git worktree in the settings of a workflow. Several tickets can run at once, and your checkout stays as it is.',
      action: { label: 'Open Workflows', view: 'workflows' },
    },
    {
      id: 'attempts',
      icon: 'gauge',
      title: 'See the AI attempts before a run',
      text: 'The start form shows the most AI attempts a run can make and, after a few runs, a cost range.',
      action: { label: 'Open Workflows', view: 'workflows' },
    },
    {
      id: 'strict-verdict',
      icon: 'check',
      title: 'Decide only on a clear PASS or FAIL',
      text: 'A condition can now fail on any other reply of an AI review, so an unclear answer never picks a branch.',
    },
    {
      id: 'samples',
      icon: 'play',
      title: 'Try three samples that only read',
      text: 'Explain a project, see what changed in it, or check this computer. You find them in Templates.',
      action: { label: 'Open Templates', view: 'templates' },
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
