import { useEffect, useMemo, useState } from 'react';
import {
  costOf,
  countAttempts,
  MIN_COST_SAMPLES,
  rangeOf,
  type CostRange,
} from '../lib/attempts';
import { getBackend } from '../lib/backend';
import { MAX_NESTED_ITEMS } from '../lib/nested';
import { formatUsd } from '../lib/usage';
import type { Workflow } from '../lib/workflow';
import { useAppStore } from '../store';

/**
 * The most AI attempts a run can make, and what they could cost judging by
 * earlier attempts of the same workflows on the same models. A bound, not a
 * forecast: most runs take one branch and need no retry. The workflows that its
 * steps run are counted too. A list whose length only the run knows counts as
 * one item, and the text says so.
 */
export function AttemptEstimate({
  workflow,
  limit,
  inputs,
  test = false,
}: {
  workflow: Workflow;
  /** The values given so far; a list among them has a known length. */
  inputs?: Readonly<Record<string, string>>;
  /** The attempt limit that applies to this run. */
  limit?: number | undefined;
  /** A test is about one AI, so nobody is asked in its place. */
  test?: boolean;
}): React.JSX.Element | null {
  const profiles = useAppStore((s) => s.profiles);
  const workflows = useAppStore((s) => s.workflows);
  const { groups, below, openList, seconds } = useMemo(
    () =>
      countAttempts(
        workflow,
        test ? profiles.map(({ secondChoice: _, ...one }) => one) : profiles,
        (id) => workflows.find((w) => w.id === id)?.definition,
        inputs,
      ),
    [workflow, profiles, workflows, inputs, test],
  );
  // The models alone decide what to ask; editing a prompt asks nothing.
  const key = JSON.stringify(
    groups.map((g) => (g.model === undefined ? null : [g.workflowId, g.model])),
  );
  const [found, setFound] = useState<{
    key: string;
    ranges: (CostRange | undefined)[];
  }>();
  useEffect(() => {
    const asked = JSON.parse(key) as ([string, Parameters<typeof rangeOf>[1]] | null)[];
    const known = asked.filter((entry) => entry !== null);
    if (asked.length === 0 || known.length < asked.length) return;
    let current = true;
    void Promise.all(
      known.map(async ([workflowId, model]) =>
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
  const limited = limit !== undefined && Number.isInteger(limit) && limit > 0;
  const attempts = limited ? Math.min(limit, upper) : upper;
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
        {openList && ' with one item in each list'}
      </strong>
      {upper === 1
        ? '. '
        : below
          ? ', counting every branch, loop, retry, round of questions and workflow it runs. Most runs need fewer. '
          : ', counting every branch, loop, retry and round of questions. Most runs need fewer. '}
      {seconds === true &&
        'The second choice of an AI is counted too, for when the first one does not answer. '}
      {openList &&
        `A list counts as one item until its length is known. Each further item adds its own attempts, for up to ${String(MAX_NESTED_ITEMS)} items. `}
      {limited &&
        (openList || limit < upper) &&
        `The limit pauses the run after ${String(limit)}. `}
      {groups.some((group) => group.model === undefined)
        ? 'A cost range appears when every AI step names its model.'
        : cost === undefined
          ? `A cost range appears after ${String(MIN_COST_SAMPLES)} attempts with a reported cost on each model${below ? ' of each workflow' : ''}.`
          : `If a run uses ${attempts === 1 ? 'it' : `all ${String(attempts)}`}, the API value is about ${formatUsd(cost.low)} to ${formatUsd(cost.high)}, going by ${String(samples)} earlier attempts. A plan may not charge this.`}
    </p>
  );
}
