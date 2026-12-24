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

/** The AI for a task when the person named none. */
export function usualAgent(
  roles: Record<string, string>,
  profiles: readonly { id: string }[],
): string | undefined {
  const usual = roles['generalPurpose'];
  return profiles.some((one) => one.id === usual) ? usual : profiles[0]?.id;
}

/** Lets one AI do a task now. Gives the run, or null when there is no AI yet. */
export async function doTask(task: string): Promise<string | null> {
  const backend = getBackend();
  const [roles, profiles] = await Promise.all([
    backend.roleMapDefault(),
    backend.listAgentProfiles(),
  ]);
  const profileId = usualAgent(roles, profiles);
  if (profileId === undefined) return null;
  const { runId } = await backend.doOnce(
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
