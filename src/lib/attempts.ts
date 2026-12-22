import type { AdapterKind, AgentProfile } from './agents';
import { allowedRounds } from './questions';
import { estimateRangeUsd } from './run-controls';
import type { UsageSummary } from './usage';
import type { NodeConfig, Workflow } from './workflow';

/** Reported costs needed before a range says anything. */
export const MIN_COST_SAMPLES = 3;

/** The most AI attempts one step can make: each visit may retry, and each
 * round of questions is one more attempt. */
export function stepAttempts(config: NodeConfig): number {
  const visits = Math.min(Math.max(config.maxVisits ?? 1, 1), 100);
  const tries = Math.max(config.retry?.maxAttempts ?? 1, 1);
  const rounds =
    config.askQuestions === true ? allowedRounds(config.maxQuestionRounds) : 0;
  return visits * tries * (1 + rounds);
}

/** AI steps that share a model, so earlier costs of one say something of all. */
export interface AttemptGroup {
  attempts: number;
  /** Absent when the step has no named model to compare with. */
  model?: { adapter: AdapterKind; name: string };
}

export function attemptGroups(
  workflow: Workflow,
  profiles: readonly AgentProfile[],
): AttemptGroup[] {
  const groups = new Map<string, AttemptGroup>();
  for (const { type, config } of workflow.nodes) {
    if (type !== 'agent') continue;
    const profile = profiles.find((p) => p.id === config.agentProfileId);
    const name = profile?.model?.trim() ?? '';
    const known = profile !== undefined && profile.adapter !== 'custom' && name !== '';
    const key = known ? `${profile.adapter} ${name}` : '';
    const group = groups.get(key) ?? {
      attempts: 0,
      ...(known ? { model: { adapter: profile.adapter, name } } : {}),
    };
    group.attempts += stepAttempts(config);
    groups.set(key, group);
  }
  return [...groups.values()];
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
