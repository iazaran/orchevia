import { useEffect, useMemo, useState } from 'react';
import {
  attemptGroups,
  costOf,
  MIN_COST_SAMPLES,
  rangeOf,
  type CostRange,
} from '../lib/attempts';
import { getBackend } from '../lib/backend';
import { formatUsd } from '../lib/usage';
import type { Workflow } from '../lib/workflow';
import { useAppStore } from '../store';

/**
 * The most AI attempts a run can make, and what they could cost judging by
 * earlier attempts of the same workflow on the same models. A bound, not a
 * forecast: most runs take one branch and need no retry.
 */
export function AttemptEstimate({
  workflow,
  limit,
}: {
  workflow: Workflow;
  /** The attempt limit that applies to this run. */
  limit?: number | undefined;
}): React.JSX.Element | null {
  const profiles = useAppStore((s) => s.profiles);
  const groups = useMemo(() => attemptGroups(workflow, profiles), [workflow, profiles]);
  const id = workflow.id;
  // The models alone decide what to ask; editing a prompt asks nothing.
  const key = JSON.stringify([id, groups.map((g) => g.model ?? null)]);
  const [found, setFound] = useState<{
    key: string;
    ranges: (CostRange | undefined)[];
  }>();
  useEffect(() => {
    const [workflowId, models] = JSON.parse(key) as [
      string,
      ({ adapter: string; name: string } | null)[],
    ];
    if (models.length === 0 || models.includes(null)) return;
    let current = true;
    void Promise.all(
      (models as Parameters<typeof rangeOf>[1][]).map(async (model) =>
        rangeOf(
          await getBackend().usageSummary({
            workflowIds: [workflowId],
            adapters: [model.adapter],
            models: [model.name],
          }),
          model,
        ),
      ),
    )
      .then((ranges) => {
        if (current) setFound({ key, ranges });
      })
      .catch(() => undefined);
    return () => {
      current = false;
    };
  }, [key]);
  const upper = groups.reduce((sum, group) => sum + group.attempts, 0);
  if (upper === 0) return null;
  const capped =
    limit !== undefined && Number.isInteger(limit) && limit > 0 && limit < upper;
  const attempts = capped ? limit : upper;
  const ranges = found?.key === key ? found.ranges : [];
  const priced = groups.flatMap((group, i) => {
    const range = ranges[i];
    return range === undefined ? [] : [{ attempts: group.attempts, range }];
  });
  const cost = priced.length === groups.length ? costOf(priced, attempts) : undefined;
  const samples = priced.reduce((sum, group) => sum + group.range.samples, 0);
  return (
    <p className="field-hint attempt-estimate">
      <strong>
        Up to {String(upper)} AI {upper === 1 ? 'attempt' : 'attempts'}
      </strong>
      {upper === 1
        ? '. '
        : ', counting every branch, loop, retry and round of questions. Most runs need fewer. '}
      {capped && `The limit pauses the run after ${String(attempts)}. `}
      {groups.some((group) => group.model === undefined)
        ? 'A cost range needs a named model in the profile of every AI step.'
        : cost === undefined
          ? `A cost range appears after ${String(MIN_COST_SAMPLES)} attempts with a reported cost on each model.`
          : `If a run uses ${attempts === 1 ? 'it' : `all ${String(attempts)}`}, the API value is about ${formatUsd(cost.low)} to ${formatUsd(cost.high)}, going by ${String(samples)} earlier attempts. A subscription may not charge this.`}
    </p>
  );
}
