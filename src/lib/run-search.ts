import type { RunStatus, StoredRun } from './workflow';

/** The most runs one search returns; mirrors `MAX_FOUND_RUNS` (core db.rs). */
export const MAX_FOUND_RUNS = 1000;

/** What the Runs page looks for; mirrors `RunFilter` (core db.rs). */
export interface RunFilter {
  /** Words that all have to appear in the workflow name, an input or the run id. */
  text: string;
  /** `active` is pending, running or waiting. Empty matches every run. */
  status: '' | 'active' | RunStatus;
  workflowId: string;
  limit: number;
}

export function matchesStatus(status: RunStatus, wanted: RunFilter['status']): boolean {
  return wanted === 'active'
    ? ['pending', 'running', 'paused'].includes(status)
    : wanted === '' || wanted === status;
}

/** The rule of `search_runs`, for the mock and for runs already on screen. */
export function runMatches(
  run: StoredRun,
  filter: Pick<RunFilter, 'text' | 'status' | 'workflowId'>,
  names: readonly (string | undefined)[],
): boolean {
  if (filter.workflowId !== '' && run.workflowId !== filter.workflowId) return false;
  // A run that a step of another run started shows in that run: here only
  // when it was looked for.
  if (
    run.execution?.nested !== undefined &&
    filter.workflowId === '' &&
    filter.status === '' &&
    filter.text.trim() === ''
  )
    return false;
  if (!matchesStatus(run.status, filter.status)) return false;
  const words = filter.text.toLowerCase().split(/\s+/).filter(Boolean);
  const known = [...names, ...Object.values(run.inputs ?? {}), run.id].map((part) =>
    (part ?? '').toLowerCase(),
  );
  return words.every((word) => known.some((part) => part.includes(word)));
}
