/**
 * What a run that goes on after a failure can count on (mirror of
 * `orchevia-core` `earlier.rs`).
 */
import { referencedVariables } from './agents';
import {
  isEffectful,
  type Again,
  downstreamClosure,
  type RecoveryChoice,
} from './run-controls';
import type { NestedItemResult, NestedProgress } from './nested';
import { isSeenToRead } from './rehearsal';
import {
  isPublicationStep,
  sameContent,
  type NodeConfig,
  type StoredNodeResult,
  type StoredRun,
  type Workflow,
  type WorkflowNode,
} from './workflow';

/** The results of a run, with those that it was to take from the runs before
 * it and did not get to. */
export interface History {
  rows: StoredNodeResult[];
  /** The steps that succeeded at least once, whatever became of it. */
  worked: Set<string>;
}

export const isDone = (row: StoredNodeResult): boolean =>
  row.status === 'succeeded' || row.status === 'approved';

/** The items with what is known of them from the run before, or null when that
 * says no more, or when they are other items (`with_earlier`). */
export function withEarlier(
  now: NestedProgress,
  old: NestedProgress,
): NestedProgress | null {
  if (now.workflowId !== old.workflowId || !sameContent(now.items, old.items))
    return null;
  let more = false;
  const results: NestedItemResult[] = [...now.results];
  for (const [index, result] of old.results.entries()) {
    const known = results[index];
    // Without a run it could not go on there, so nothing changed for it.
    if (
      known === undefined ||
      (known.runId === undefined && result.runId !== undefined)
    ) {
      results[index] = result;
      more = true;
    }
  }
  return more ? { ...now, results } : null;
}

/**
 * Whether an item can get other values than its run did, although all steps
 * before it kept their results. In doubt it does (`gets_other_values`).
 */
export function getsOtherValues(
  [before, then]: [Workflow | undefined, Workflow | undefined],
  [now, target]: [Workflow, Workflow | undefined],
  step: string,
): boolean {
  if (before === undefined || then === undefined || target === undefined) return true;
  const of = (workflow: Workflow): { list?: string; inputs: Record<string, string> } => {
    const config = workflow.nodes.find((node) => node.id === step)?.config;
    return {
      ...(config?.forEach !== undefined && { list: config.forEach }),
      inputs: config?.workflowInputs ?? {},
    };
  };
  const { list = '', inputs } = of(now);
  if (
    !sameContent(of(before), of(now)) ||
    then.id !== target.id ||
    !sameContent(then.inputs ?? [], target.inputs ?? [])
  )
    return true;
  // A list is worked on again, so what it is made of counts too.
  const lists = (workflow: Workflow): Record<string, NodeConfig> =>
    Object.fromEntries(
      workflow.nodes
        .filter((node) => node.type === 'data')
        .filter((node) => downstreamClosure(workflow, new Set([node.id])).has(step))
        .map((node) => [node.id, node.config]),
    );
  if (!sameContent(lists(before), lists(now))) return true;
  const made = Object.values(lists(now)).map((config) => JSON.stringify(config));
  const names = [list, ...Object.values(inputs), ...made].flatMap(referencedVariables);
  // So does the answer of a condition that one of the values names.
  const answers = now.nodes.filter((node) => node.type === 'condition');
  for (;;) {
    const at = answers.findIndex(({ id }) =>
      // `{{node.check}}` is short for `{{node.check.output}}`.
      names.some((name) => name === `node.${id}` || name.startsWith(`node.${id}.`)),
    );
    const [node] = at === -1 ? [] : answers.splice(at, 1);
    if (node === undefined) break;
    const then = before.nodes.find((one) => one.id === node.id);
    if (then === undefined || !sameContent(then.config, node.config)) return true;
    for (const { left, right } of node.config.condition?.clauses ?? [])
      names.push(left.trim(), ...referencedVariables(right));
  }
  const same = sameContent(before.inputs ?? [], now.inputs ?? []);
  // `{{run.id}}` is another one in every run.
  return names.some(
    (name) =>
      name.startsWith('run.') ||
      (name === 'workflow.name' && before.name !== now.name) ||
      (name.startsWith('input.') && !same),
  );
}

/** Whether a step can change or send something, however it calls itself. */
export function leavesAMark(node: WorkflowNode): boolean {
  if (node.type === 'workflow' || node.type === 'agent') return true;
  return isEffectful(node.type) && (isPublicationStep(node) || !isSeenToRead(node));
}

export const TOP: Again = { id: '', name: '' };

/** A step that a run does again although it worked. */
export const stepOf = (above: Again, node: WorkflowNode): Again => ({
  id: above.id + node.id,
  name: above.name + (node.label ?? node.id),
});

/** How the steps of an item begin: its own step, and which item of it. */
export const itemOf = (step: Again, progress: NestedProgress, index: number): Again => ({
  id: `${step.id}[${String(index + 1)}]/`,
  name: `${step.name}${progress.items === undefined ? '' : `, item ${String(index + 1)}`}: `,
});

/** What a run that goes on does with the run that an item had before (`Way`). */
export type Way = 'keep' | 'goOn' | 'afresh';

export const choicesOf = (run: StoredRun): Record<string, RecoveryChoice> =>
  run.execution?.recoveryChoices ?? {};
