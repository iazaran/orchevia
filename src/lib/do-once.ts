import {
  hasFullAccess,
  resolveForRun,
  withAppDefault,
  type AgentProfile,
  type AppPermissionDefault,
} from './agents';
import type { AppAbilities } from './abilities';
import { isElsewhere } from './ai-services';
import { getBackend } from './backend';
import {
  asWritten,
  changedTask,
  nameOf,
  taskOf,
  taskWorkflow,
  type Rhythm,
} from './repeated-work';
import { WEEKDAYS, type WeekdayDto } from './schedule-times';
import { comparisonJson, type StoredRun, type Workflow } from './workflow';

/**
 * A task that is done once: its workflow is not in the list until the person
 * keeps it. Mirrors `RunFile::is_once`.
 */
export const isOnce = (run: Pick<StoredRun, 'execution'>): boolean =>
  run.execution?.file?.path === '';

/**
 * The AI for the tasks of Home: the one with the role General purpose, or the
 * one the person chose for it. Never a guess: an AI for another job can have a
 * project as its folder and more rights. A single AI without a folder of its
 * own needs no question.
 */
export async function taskAgent(): Promise<string | null> {
  const backend = getBackend();
  const [roles, profiles] = await Promise.all([
    backend.roleMapDefault(),
    backend.listAgentProfiles(),
  ]);
  const usual = roles['generalPurpose'];
  const known = profiles.find((one) => one.id === usual);
  const [only] = profiles;
  if (known === undefined && profiles.length === 1 && only?.workingDirMode === 'node')
    return only.id;
  return known?.id ?? null;
}

/** Where a task of this AI works and with which rights, as Home says it. */
export function howItWorks(
  profile: AgentProfile,
  appDefault: AppPermissionDefault | null,
): string {
  const own = (profile.workingDir ?? '').trim();
  const place =
    profile.workingDirMode === 'profile' && own !== ''
      ? `in its folder ${own}`
      : profile.workingDirMode === 'inherit'
        ? 'in the folder that Orchevia started in'
        : 'in a new folder of the task';
  return hasFullAccess(withAppDefault(profile, appDefault))
    ? `${place} and with full access to this computer`
    : place;
}

/**
 * This AI as it would work now: its model, folder, and all that it may do. When
 * any of it is another one than the person saw, the task waits.
 */
export const toldAbout = (
  profile: AgentProfile,
  appDefault: AppPermissionDefault | null,
  abilities: AppAbilities,
): string => comparisonJson(resolveForRun(profile, appDefault, abilities)) ?? '';

/** The settings that decide what an AI may do. */
const RIGHTS = [
  'permissionLevel',
  'allowedTools',
  'extraArgs',
  'browser',
  'connection',
  'skills',
];

/** What became another one since the person saw it, in words. Both come from `toldAbout`. */
export function whatChanged(told: string, now: string): string {
  const [before, after] = [told, now].map(
    (text) => JSON.parse(text) as Record<string, unknown>,
  ) as [Record<string, unknown>, Record<string, unknown>];
  const keys = Object.keys({ ...before, ...after }).filter(
    (key) => comparisonJson(before[key]) !== comparisonJson(after[key]),
  );
  const rules = (one: Record<string, unknown>): string[] =>
    Array.isArray(one['allowedTools']) ? (one['allowedTools'] as string[]) : [];
  const more = rules(after).filter((rule) => !rules(before).includes(rule));
  const model = after['model'];
  const words = [
    keys.some((key) => key === 'adapter' || key === 'executable') && 'the program',
    keys.includes('model') &&
      `the model${typeof model === 'string' && model !== '' ? ` (now ${model})` : ''}`,
    keys.some((key) => key === 'workingDir' || key === 'workingDirMode') && 'the folder',
    keys.some((key) => RIGHTS.includes(key)) &&
      `what it may do${more.length > 0 ? ` (now also ${more.join(', ')})` : ''}`,
  ].filter((word) => word !== false);
  return words.length > 0 ? words.join(', ') : 'its other settings';
}

/** Keeps the choice, as the page of the playbooks does. */
export const keepTaskAgent = (profileId: string): Promise<unknown> =>
  getBackend().savePreference({
    key: 'role.generalPurpose.profile',
    scope: '*',
    value: profileId,
    source: 'manual',
    enabled: true,
    note: 'Chosen for the tasks of Home.',
  });

/**
 * Whether this AI can open a file that the person chose. A program on this
 * computer can. A model of an AI service can when its profile lets it read
 * files, and an agent of another system never sees this computer.
 */
export const opensFiles = (profile: AgentProfile): boolean =>
  profile.adapter !== 'direct' ||
  ((profile.connection?.files ?? 'none') !== 'none' && !isElsewhere(profile.connection));

/** Lets this AI do a task now. Gives the run. */
export async function doTask(
  task: string,
  profileId: string,
  files: readonly string[] = [],
): Promise<string> {
  const { runId } = await getBackend().doOnce(
    taskWorkflow({
      name: nameOf(task),
      // The person's own words, not the name of a value.
      prompt: asWritten(task),
      inputs: [],
      profileId,
      files,
    }),
  );
  return runId;
}

/**
 * Prepares that the same AI does a task again, from its answer and with what the
 * person wants to be different. What it gives starts it, and gives the run.
 */
export async function taskAgain(
  run: Pick<StoredRun, 'id'>,
  workflow: Workflow,
  answer: string,
  change: string,
): Promise<() => Promise<string>> {
  const task = taskOf(workflow);
  const profileId = task?.step.config.agentProfileId;
  if (task === null || profileId === undefined)
    throw new Error('This run has no task that can be done again.');
  const backend = getBackend();
  // Its files are where it left them, also those that no list shows. A folder that
  // stayed empty is gone by now.
  const { taskFolder, files } = await backend.listRunFiles(run.id);
  /** An older computer says it only with the files that it lists. */
  const byFiles = async (): Promise<string | undefined> =>
    task.step.config.workingDir ??
    [...files, ...(await backend.listChangedFiles(run.id)).files][0]?.folder;
  const folder = taskFolder === undefined ? await byFiles() : (taskFolder ?? undefined);
  const next = taskWorkflow({
    name: workflow.name,
    prompt: changedTask(task.prompt, answer, change),
    inputs: [],
    profileId,
    folder,
    files: task.files,
  });
  return async () => (await backend.doOnce(next)).runId;
}

/** The quarter of an hour and the day on which something was done. */
export function timeOf(at: string): Rhythm {
  const date = new Date(at);
  const day: WeekdayDto = WEEKDAYS[(date.getDay() + 6) % 7] ?? 'mon';
  return {
    days: [day],
    hour: date.getHours(),
    minute: Math.floor(date.getMinutes() / 15) * 15,
  };
}
