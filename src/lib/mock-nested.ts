/**
 * What the browser mock needs to run other workflows from a step, with the
 * rules of `crates/core/src/nested.rs`.
 */
import type { FixtureResult, ResolvedLimits } from './run-controls';
import { errorToPassOn, isEffectful } from './run-controls';
import {
  endsEarly,
  nestedProgress,
  strictSources,
  type NestedItemResult,
  type NestedProgress,
} from './nested';
import { finalStepIds, lastWords } from './run-report';
import { trimLikeRust } from './trim';
import type { StoredNodeResult, Workflow } from './workflow';

/** Runs one run can start, with the runs that those start (`MAX_RUNS`). */
export const MAX_NESTED_RUNS = 200;

/** The step's row and place in its list while its visit is not over. */
export function openStep(
  rows: readonly StoredNodeResult[],
  nodeId: string,
): { row: StoredNodeResult; progress: NestedProgress } | null {
  const row = rows.filter((r) => r.nodeId === nodeId).at(-1);
  if (row?.status !== 'running') return null;
  const progress = nestedProgress(row);
  return progress === null ? null : { row, progress };
}

/** The last item, when its run has not ended yet. */
export function activeItem(progress: NestedProgress): NestedItemResult | undefined {
  const last = progress.results.at(-1);
  return last?.status === 'running' || last?.status === 'paused' ? last : undefined;
}

export const nestedTotal = (progress: NestedProgress): number =>
  progress.items?.length ?? 1;

/** Why a run failed, from its last failed step. */
export function failureText(rows: readonly StoredNodeResult[]): string {
  const failed = rows
    .filter((row) => row.status === 'failed' || row.status === 'rejected')
    .filter((row) => (errorToPassOn(row) ?? '').trim() !== '' || row.nodeId === 'run')
    .reverse();
  const row = failed.find((r) => r.nodeId !== 'run') ?? failed[0];
  // The mock's own failures keep their text in the output.
  const text = (row === undefined ? '' : (errorToPassOn(row) ?? row.stdout)).trim();
  return text === '' ? 'The run failed.' : text.slice(0, 600);
}

/** The text a finished run gives to the step that started it. */
export function resultRow(
  workflow: Workflow,
  rows: readonly StoredNodeResult[],
): StoredNodeResult | undefined {
  return lastWords(
    workflow,
    rows.filter((row) => row.status === 'succeeded'),
  );
}

/**
 * The result that a strict PASS or FAIL condition reads: what the last step
 * before an End printed, also when that is nothing (`strict_row`).
 */
export function strictRow(
  workflow: Workflow,
  rows: readonly StoredNodeResult[],
): StoredNodeResult | undefined {
  const finals = finalStepIds(workflow);
  if (finals.size === 0) return resultRow(workflow, rows);
  return rows
    .filter((row) => row.status === 'succeeded' && finals.has(row.nodeId))
    .at(-1);
}

export const textOf = (row: StoredNodeResult | undefined): string =>
  trimLikeRust(row?.stdout ?? '');

/** Same text as in `nested.rs`. */
export const LIMITED_ABOVE =
  'The run that started this one has a limit, so this one needs a number too.';

/** The step's result once its items ended, or it stopped at one. */
export function nestedOutcome(progress: NestedProgress): {
  status: 'succeeded' | 'failed';
  output: string;
  error?: string;
} {
  const { items, results, workflowName: name } = progress;
  if (items === undefined) {
    const only = results[0];
    const output = only?.output ?? '';
    return only?.error === undefined
      ? { status: 'succeeded', output }
      : {
          status: 'failed',
          output,
          error: `'${name}' did not succeed: ${only.error}`,
        };
  }
  const output = JSON.stringify(
    results.map((result, index) => ({
      item: items[index],
      status: result.status,
      ...(result.error === undefined
        ? { output: result.output ?? '' }
        : { error: result.error }),
    })),
  );
  const failed = results.filter((result) => result.status === 'failed').length;
  const total = items.length;
  if (endsEarly(progress)) {
    const left = total - results.length;
    const rest =
      left === 0
        ? ''
        : left === 1
          ? ' The item after it did not start.'
          : ` The ${String(left)} items after it did not start.`;
    return {
      status: 'failed',
      output,
      error: `Item ${String(results.length)} of ${String(total)} failed: ${results.at(-1)?.error ?? ''}${rest}`,
    };
  }
  if (failed > 0 && failed === total)
    return { status: 'failed', output, error: `All ${String(total)} items failed.` };
  return { status: 'succeeded', output };
}

/**
 * A dry run goes through the other workflow too: its steps succeed with a
 * made-up result and its approvals are given. A step that a strict condition
 * reads replies PASS, and so do the last steps when `decides`.
 */
export function simulatedFixtures(
  workflow: Workflow,
  decides = false,
): Record<string, FixtureResult[]> {
  const strict = strictSources(workflow);
  if (decides) for (const id of finalStepIds(workflow)) strict.add(id);
  return Object.fromEntries(
    workflow.nodes
      .filter(
        (node) =>
          node.type === 'approval' ||
          (isEffectful(node.type) && node.type !== 'workflow'),
      )
      .map((node) => {
        const approval = node.type === 'approval';
        const visits = Math.min(100, Math.max(1, node.config.maxVisits ?? 1));
        const result: FixtureResult = {
          status: approval ? 'approved' : 'succeeded',
          stdout: approval
            ? ''
            : strict.has(node.id)
              ? 'PASS'
              : `Simulated result of '${node.label ?? node.id}'.`,
        };
        return [node.id, Array.from({ length: visits }, () => ({ ...result }))];
      }),
  );
}

function smaller(own: number | undefined, left: number | undefined): number | undefined {
  return own === undefined || (left !== undefined && left < own) ? left : own;
}

/** Its own saved limits, and never more than the run that starts it has left. */
export function limitsBelow(
  own: ResolvedLimits,
  parent: ResolvedLimits,
  used: { attempts: number; usd: number },
): ResolvedLimits {
  const limits: ResolvedLimits = { ...own };
  const set = (
    key: 'maxAgentAttempts' | 'spendLimitUsd' | 'maxToolCalls' | 'maxSubagents',
    left: number | undefined,
  ): void => {
    const value = smaller(own[key], left);
    if (value !== undefined) limits[key] = value;
  };
  set(
    'maxAgentAttempts',
    parent.maxAgentAttempts === undefined
      ? undefined
      : Math.max(0, parent.maxAgentAttempts - used.attempts),
  );
  set(
    'spendLimitUsd',
    parent.spendLimitUsd === undefined
      ? undefined
      : Math.max(0, parent.spendLimitUsd - used.usd),
  );
  set('maxToolCalls', parent.maxToolCalls);
  set('maxSubagents', parent.maxSubagents);
  return limits;
}
