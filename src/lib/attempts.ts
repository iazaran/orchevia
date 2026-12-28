import { renderPromptStrict, type AdapterKind, type AgentProfile } from './agents';
import { checksOn, isTested } from './checks';
import { actsByItself } from './exact-steps';
import { listItems, type WorkflowLookup } from './nested';
import { secondOf } from './no-answer';
import { allowedRounds } from './questions';
import { estimateRangeUsd } from './run-controls';
import { opinionAttempts, opinionOn } from './second-opinion';
import type { UsageSummary } from './usage';
import type { NodeConfig, Workflow, WorkflowNode } from './workflow';

/** Reported costs needed before a range says anything. */
export const MIN_COST_SAMPLES = 3;

/** How often a run can come to a step. */
export const visitsOf = (config: NodeConfig): number =>
  Math.min(Math.max(config.maxVisits ?? 1, 1), 100);

/** The most attempts of the AI of one step: each visit may retry, and each
 * round of questions is one more attempt. */
export function stepAttempts(config: NodeConfig, writesAgain = false): number {
  const visits = visitsOf(config);
  const tries = Math.max(config.retry?.maxAttempts ?? 1, 1) + (writesAgain ? 1 : 0);
  const rounds =
    config.askQuestions === true ? allowedRounds(config.maxQuestionRounds) : 0;
  return visits * tries * (1 + rounds);
}

/** An answer that breaks a check of the person is written once more, unless the
 * step sends or changes something by itself. */
const writesAgain = (node: WorkflowNode): boolean =>
  checksOn(node).some(isTested) && !actsByItself(node);

/** The most attempts of one step for each AI: its own, the second choice of that
 * one, and those that check its answer. `either` are the ones that the first AI
 * makes when this one does not. */
export function attemptsOf(
  node: WorkflowNode,
  second?: AgentProfile,
): { id: string | null; most: number; either?: number }[] {
  const { config } = node;
  const visits = visitsOf(config);
  const opinions = opinionAttempts(node, actsByItself(node));
  const own = stepAttempts(config, writesAgain(node));
  const replies = visits * opinions.writer;
  return [
    { id: config.agentProfileId ?? null, most: own + replies },
    ...(second === undefined
      ? []
      : [{ id: second.id, most: own + replies, either: replies }]),
    ...(opinionOn(node)?.by ?? []).map((id) => ({ id, most: visits * opinions.each })),
  ];
}

/** AI steps of one workflow that share a model, so earlier costs of one say
 * something of all. */
export interface AttemptGroup {
  workflowId: string;
  attempts: number;
  /** Absent when the step has no named model to compare with. */
  model?: { adapter: AdapterKind; name: string };
}

export interface AttemptCount {
  groups: AttemptGroup[];
  /** Steps run other workflows, and their AI steps are counted. */
  below: boolean;
  /** A list whose items only the run knows: it counts as one item here. */
  openList: boolean;
  /** An AI has a second choice, whose attempts are counted too. */
  seconds?: true;
  /** What all of them make together. The first AI or its second choice answers
   * the other AIs, so this is less than the sum of the groups then. */
  most: number;
}

/** The items a step goes through, or null when only the run knows. */
function itemCount(config: NodeConfig, vars: Record<string, string>): number | null {
  if (config.forEach === undefined) return 1;
  const text = renderPromptStrict(config.forEach, vars);
  if ('error' in text || text.rendered.trim() === '') return null;
  const list = listItems(text.rendered);
  return 'error' in list ? null : list.items.length;
}

/**
 * Every AI attempt a run can make, with those of the workflows that its steps
 * run. `inputs` are the values the person gave so far: a list that comes from
 * one of them has a known length. A workflow below also uses the defaults of its
 * own inputs, as in a run; the ones of `workflow` can still change.
 */
export function countAttempts(
  workflow: Workflow,
  profiles: readonly AgentProfile[],
  find: WorkflowLookup,
  inputs: Readonly<Record<string, string>> = {},
): AttemptCount {
  const groups = new Map<string, AttemptGroup>();
  const count: AttemptCount = { groups: [], below: false, openList: false, most: 0 };
  const add = (
    current: Workflow,
    /** A value that only the run knows is null. */
    given: ReadonlyMap<string, string | null>,
    times: number,
    above: readonly string[],
  ): void => {
    const vars: Record<string, string> = { 'workflow.name': current.name };
    for (const [name, value] of given)
      if (value !== null && value.trim() !== '') vars[`input.${name}`] = value;
    for (const node of current.nodes) {
      const { type, config } = node;
      if (type === 'agent') {
        const first = profiles.find((p) => p.id === config.agentProfileId);
        // A conversation is known to the first one only.
        const second =
          first === undefined || config.sessionGroup !== undefined
            ? undefined
            : secondOf(first, profiles);
        if (second !== undefined) count.seconds = true;
        for (const { id, most, either = 0 } of attemptsOf(node, second)) {
          count.most += times * (most - either);
          const profile = profiles.find((p) => p.id === id);
          const name = profile?.model?.trim() ?? '';
          const known =
            profile !== undefined && profile.adapter !== 'custom' && name !== '';
          const key = JSON.stringify([
            current.id,
            known ? [profile.adapter, name] : null,
          ]);
          const group = groups.get(key) ?? {
            workflowId: current.id,
            attempts: 0,
            ...(known ? { model: { adapter: profile.adapter, name } } : {}),
          };
          group.attempts += times * most;
          groups.set(key, group);
        }
      }
      if (type !== 'workflow') continue;
      const id = (config.workflowId ?? '').trim();
      const target = find(id);
      if (target === undefined || above.includes(id)) continue;
      const items = itemCount(config, vars);
      const values = new Map<string, string | null>();
      for (const input of target.inputs ?? [])
        if (input.default !== undefined) values.set(input.name, input.default);
      for (const [name, template] of Object.entries(config.workflowInputs ?? {})) {
        // An empty field leaves the default, as in a run.
        if (template.trim() === '') continue;
        const value = renderPromptStrict(template, vars);
        values.set(name, 'error' in value ? null : value.rendered);
      }
      const before = groups.size;
      const attempts = count.most;
      add(target, values, times * visitsOf(config) * (items ?? 1), [...above, id]);
      // A workflow without AI steps changes nothing about the number.
      if (groups.size === before && count.most === attempts) continue;
      count.below = true;
      if (items === null) count.openList = true;
    }
  };
  add(workflow, new Map(Object.entries(inputs)), 1, [workflow.id]);
  count.groups = [...groups.values()].filter((group) => group.attempts > 0);
  return count;
}

export type CostRange = NonNullable<ReturnType<typeof estimateRangeUsd>>;

/** What earlier attempts of this workflow on one model cost, when enough did. */
export function rangeOf(
  summary: UsageSummary,
  model: NonNullable<AttemptGroup['model']>,
): CostRange | undefined {
  const [row] = summary.byModel;
  return summary.byModel.length === 1 &&
    row?.model === model.name &&
    row.adapter === model.adapter
    ? estimateRangeUsd(summary.recentAttemptUsd, MIN_COST_SAMPLES)
    : undefined;
}

/** The cost of `limit` attempts: the cheapest ones for the low end, the most
 * expensive ones for the high end. */
export function costOf(
  groups: readonly { attempts: number; range: CostRange }[],
  limit: number,
): { low: number; high: number } {
  const sum = (end: 'low' | 'high'): number => {
    let left = limit;
    let total = 0;
    const order = [...groups].sort((a, b) =>
      end === 'low' ? a.range.low - b.range.low : b.range.high - a.range.high,
    );
    for (const { attempts, range } of order) {
      const used = Math.min(attempts, left);
      total += used * range[end];
      left -= used;
    }
    return total;
  };
  return { low: sum('low'), high: sum('high') };
}
