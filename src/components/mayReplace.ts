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
]);
const settings = (record: object, checked: boolean): object =>
  Object.fromEntries(
    Object.entries(record).filter(
      // The first check of a watcher takes this back, and before it a person decides.
      ([key]) => !BY_ITSELF.has(key) && !(checked && key === 'startWithNewest'),
    ),
  );
const wasChecked = (record: object): boolean =>
  'enabled' in record &&
  record.enabled === true &&
  'lastCheckedAt' in record &&
  typeof record.lastCheckedAt === 'string';

/** What a form began with that was saved before, and is not a new one. */
const stored = new WeakSet();
/** A copy of something saved, for a form that changes it. */
export function toChange<T extends object>(one: T): T {
  const copy = { ...one };
  stored.add(copy);
  return copy;
}

/**
 * A form can be open for a while, and another device can save or delete the same
 * thing meanwhile. Asks before `form`, which began as `began`, replaces it or
 * brings it back. `read` brings what is saved now: a list on the screen can be
 * older. Fails when that cannot be read.
 */
export async function replacement<T extends { id: string; name: string }>(
  form: T,
  began: T | null,
  read: () => Promise<readonly T[]>,
): Promise<{ expected?: T } | null> {
  if (began === null) return {};
  const now = (await read()).find((one) => one.id === form.id);
  if (now === undefined) {
    if (!stored.has(began)) return {};
    return (await confirmDialog({
      title: `Bring back '${began.name}'?`,
      message:
        'It was deleted while this form was open, for example on another device. Saving makes it again.',
      confirmLabel: 'Bring back',
      danger: true,
    })) && !(await read()).some((one) => one.id === form.id)
      ? {}
      : null;
  }
  const checked = wasChecked(now);
  const isLike = (other: T): boolean =>
    sameContent(settings(now, checked), settings(other, checked));
  if (isLike(began) || isLike(form)) return { expected: now };
  const agreed = await confirmDialog({
    title: `Replace the newer version of '${now.name}'?`,
    message:
      'It was changed while this form was open, for example on another device. Saving puts everything back as this form has it.',
    confirmLabel: 'Replace',
    danger: true,
  });
  if (!agreed) return null;
  // The decision applies only to the version shown in the dialog.
  const latest = (await read()).find((one) => one.id === form.id);
  return latest !== undefined && isLike(latest) ? { expected: latest } : null;
}

export async function mayReplace<T extends { id: string; name: string }>(
  form: T,
  began: T | null,
  read: () => Promise<readonly T[]>,
): Promise<boolean> {
  return (await replacement(form, began, read)) !== null;
}

/** For a form that shows why it was not saved. */
export const KEPT_NEWER = 'Nothing was saved. Close this form to see how it is now.';
