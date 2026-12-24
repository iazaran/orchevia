import { getBackend } from './backend';
import { nameOf, taskWorkflow, type Rhythm } from './repeated-work';
import { WEEKDAYS, type WeekdayDto } from './schedule-times';
import type { StoredRun } from './workflow';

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
