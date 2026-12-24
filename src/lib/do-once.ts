import {
  hasFullAccess,
  resolveForRun,
  withAppDefault,
  type AgentProfile,
  type AppPermissionDefault,
} from './agents';
import type { AppAbilities } from './abilities';
import { getBackend } from './backend';
import { nameOf, taskWorkflow, type Rhythm } from './repeated-work';
import { WEEKDAYS, type WeekdayDto } from './schedule-times';
import { comparisonJson, type StoredRun } from './workflow';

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

/** Lets this AI do a task now. Gives the run. */
export async function doTask(task: string, profileId: string): Promise<string> {
  const { runId } = await getBackend().doOnce(
    taskWorkflow({
      name: nameOf(task),
      // The person's own words, not the name of a value.
      prompt: task.trim().replace(/\{\{/g, '\\{{'),
      inputs: [],
      profileId,
    }),
  );
  return runId;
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
