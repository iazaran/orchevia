import { sameContent } from '../lib/workflow';
import { confirmDialog } from './ConfirmDialog';

/** What schedules and watchers change by themselves. */
const BY_ITSELF = new Set([
  'lastRunAt',
  'nextRunAt',
  'lastStatus',
  'deferredSlot',
  'lastHeadSha',
  'lastCheckedAt',
  'lastResult',
  'more',
  'startWithNewest',
]);
const settings = (record: object): object =>
  Object.fromEntries(Object.entries(record).filter(([key]) => !BY_ITSELF.has(key)));
const same = (a: object, b: object): boolean => sameContent(settings(a), settings(b));

/**
 * A form can be open for a while, and another device can save the same thing
 * meanwhile. Asks before `form`, which began as `began`, replaces that. `read`
 * brings what is saved now: a list on the screen can be older. Fails when that
 * cannot be read.
 */
export async function mayReplace<T extends { id: string; name: string }>(
  form: T,
  began: T | null,
  read: () => Promise<readonly T[]>,
): Promise<boolean> {
  if (began === null) return true;
  const now = (await read()).find((one) => one.id === form.id);
  if (now === undefined || same(now, began) || same(now, form)) return true;
  return confirmDialog({
    title: `Replace the newer version of '${now.name}'?`,
    message:
      'It was changed while this form was open, for example on another device. Saving puts everything back as this form has it.',
    confirmLabel: 'Replace',
    danger: true,
  });
}

/** For a form that shows why it was not saved. */
export const KEPT_NEWER =
  'Nothing was saved. Close this form and open it again to see the newer version.';
