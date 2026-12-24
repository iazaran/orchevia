import { comparisonJson, type StoredWorkflow, type Workflow } from './workflow';

/** Mirrors the limits in `crates/core/src/workflow_history.rs`. */
export const MAX_VERSIONS = 50;
export const MAX_VERSION_BYTES = 5_000_000;
export const EDITING_MINUTES = 10;

/** Changes that always keep the version before them. */
export type KeepingReason = 'restore' | 'refine' | 'json' | 'examples' | 'whatIf';
/** Why something is saved over what is there. */
export type ReplaceReason =
  | KeepingReason
  /** A task that was done once is kept. Refused when it is kept already. */
  | 'once';
/** Why an earlier version was kept. */
export type VersionReason = KeepingReason | 'remote' | 'run' | 'edit';

/** One earlier version, without its definition. */
export interface WorkflowVersion {
  id: number;
  reason: VersionReason;
  /** When this version was saved, not when it was replaced. */
  savedAt: string;
}

export interface WorkflowVersionContent extends WorkflowVersion {
  definition: Workflow;
}

export const VERSION_REASONS: Record<VersionReason, string> = {
  restore: 'Before an older version was restored',
  refine: 'Before a refined draft was applied',
  json: 'Before a JSON edit or a newer project file',
  examples: 'Before a change that you compared on your examples',
  whatIf: 'Before a change that you tried in “What if”',
  remote: 'Before a change from another device',
  run: 'Used by a run',
  edit: 'Before more edits',
};

/** A version as the browser preview stores it. */
export interface KeptVersion extends WorkflowVersionContent {
  keptAt: string;
}

/**
 * The rule of `workflow_history::keep` (core) for the mock: the versions to
 * keep, newest first, once `next` replaces `previous`. The mock has no other
 * device, so nothing is ever kept as `remote`.
 */
export function keepVersion(
  kept: readonly KeptVersion[],
  previous: StoredWorkflow,
  next: Workflow,
  change: { id: number; reason: KeepingReason | undefined; ran: boolean; now: string },
): KeptVersion[] {
  const content = comparisonJson(previous.definition);
  if (content === comparisonJson(next)) return [...kept];
  const reason = change.reason ?? (change.ran ? 'run' : 'edit');
  const since = Date.parse(change.now) - EDITING_MINUTES * 60_000;
  if (
    reason === 'edit' &&
    kept.some(
      (v) =>
        (v.reason === 'edit' || v.reason === 'remote') &&
        Date.parse(v.keptAt) > since &&
        v.keptAt <= change.now,
    )
  )
    return [...kept];
  const versions: KeptVersion[] = [
    {
      id: change.id,
      reason,
      savedAt: previous.updatedAt,
      keptAt: change.now,
      definition: previous.definition,
    },
    ...kept.filter((v) => comparisonJson(v.definition) !== content),
  ];
  let bytes = 0;
  return versions.filter((version, index) => {
    bytes += new TextEncoder().encode(JSON.stringify(version.definition)).length;
    return index === 0 || (index < MAX_VERSIONS && bytes <= MAX_VERSION_BYTES);
  });
}
