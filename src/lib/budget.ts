import { locale } from './language';
import type { ProviderPlans } from './usage';

/** Mirrors `crates/core/src/budget.rs`. */
export const BUDGET_SETTING = 'usage.budget';

export interface Budget {
  monthlyUsd: number;
  /** Schedules and watchers start no AI work once it is used up. */
  holdAutomations: boolean;
}

export interface BudgetStatus {
  budget?: Budget;
  /** `2026-12` (UTC). */
  month: string;
  spentUsd: number;
  /** Attempts of counted providers that reported no amount. */
  unknownAttempts: number;
}

/** An empty text means no budget. Throws what the person should correct. */
export function parseBudget(value: string): Budget | null {
  if (value.trim() === '') return null;
  let budget: unknown;
  try {
    budget = JSON.parse(value);
  } catch {
    budget = null;
  }
  const record =
    typeof budget === 'object' && budget !== null
      ? (budget as Record<string, unknown>)
      : {};
  const { monthlyUsd, holdAutomations, ...rest } = record;
  if (
    typeof monthlyUsd !== 'number' ||
    typeof holdAutomations !== 'boolean' ||
    Object.keys(rest).length > 0
  )
    throw new Error('A budget has a monthly amount and one choice.');
  if (!Number.isFinite(monthlyUsd) || monthlyUsd < 0.01 || monthlyUsd > 100_000)
    throw new Error('Enter a monthly budget from 0.01 to 100000 USD.');
  return { monthlyUsd, holdAutomations };
}

/** A monthly plan or free use has no price per step, so it does not count. */
export function countsForBudget(
  plans: ProviderPlans,
  provider: string | undefined,
): boolean {
  const plan = provider === undefined ? undefined : plans[provider];
  return plan === undefined || plan.billing === 'api';
}

/** "December 2026" for `2026-12`. */
export function monthName(month: string): string {
  const time = Date.parse(`${month}-01T00:00:00Z`);
  return Number.isNaN(time)
    ? month
    : new Date(time).toLocaleDateString(locale(), {
        month: 'long',
        year: 'numeric',
        timeZone: 'UTC',
      });
}
