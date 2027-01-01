import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { decimals, locale, shown } from '../lib/language';
import { BudgetSection } from './BudgetSection';
import { Notice, useNoticeMessage } from './Notice';
import { FormError, useSubmitValidation } from './FormValidation';
import { getBackend, mayEdit } from '../lib/backend';
import { EditOnly } from './EditOnly';
import { ADAPTER_KINDS } from '../lib/agents';
import { errorMessage } from '../lib/errors';
import { estimateRangeUsd } from '../lib/run-controls';
import { formatTime } from '../lib/time';
import { useSimple } from '../lib/ui-mode';
import { PHONE, useMedia } from '../lib/use-media';
import {
  DEFAULT_PLAN_PROVIDERS,
  emptyUsageSummary,
  estimatePlanCost,
  formatDurationMs,
  formatUsd,
  formatUsdExact,
  MAX_PLAN_MONTHLY_USD,
  parsePlanShare,
  parsePlans,
  isPlanProvider,
  planCostGap,
  planProviderLabel,
  planSectionId,
  profilePlanProvider,
  providerLabel,
  type PlanCostLine,
  type ProviderPlan,
  type ProviderPlans,
  type UsageDay,
  type UsageFilter,
  type UsageSummary,
  validateUsageSetting,
} from '../lib/usage';
import { WorkspaceLoader } from './WorkspaceLoader';
import { SettingsHeader } from './SettingsView';
import { BrandIcon } from './BrandIcon';
import { LessAiFinder } from './LessAi';
import { WhatItBrought } from './WhatItBrought';
import { useAppStore } from '../store';
import { Segmented } from './Segmented';

const PLANS_KEY = 'usage.plans';
const SHARE_KEY = 'usage.planShare';

/** Plan names only, to save typing; amounts always come from the user. */
const PLAN_NAME_SUGGESTIONS: Readonly<Partial<Record<string, string[]>>> = {
  claude: ['Pro', 'Max', 'Ultra', 'Team', 'Enterprise'],
  codex: [
    'ChatGPT Go',
    'ChatGPT Plus',
    'ChatGPT Pro',
    'ChatGPT Business',
    'ChatGPT Enterprise',
  ],
};

interface PlanDraftEntry {
  billing: ProviderPlan['billing'] | '';
  name: string;
  amount: string;
}

type PlanDraft = Record<string, PlanDraftEntry>;
const EMPTY_PLAN: PlanDraftEntry = { billing: '', name: '', amount: '' };

function draftFromPlans(plans: ProviderPlans): PlanDraft {
  const draft: PlanDraft = {};
  for (const [provider, plan] of Object.entries(plans)) {
    if (plan === undefined) continue;
    draft[provider] = {
      billing: plan.billing,
      name: plan.name ?? '',
      amount: plan.billing === 'subscription' ? String(plan.monthlyUsd) : '',
    };
  }
  return draft;
}

/** The plans a draft describes, or what has to be fixed before saving it. */
function plansFromDraft(
  draft: PlanDraft,
  labels: ReadonlyMap<string, string>,
): { plans: ProviderPlans; errors: string[] } {
  const plans: ProviderPlans = {};
  const errors: string[] = [];
  for (const [provider, entry] of Object.entries(draft)) {
    const label = labels.get(provider) ?? planProviderLabel(provider);
    if (entry.billing === 'api' || entry.billing === 'free')
      plans[provider] = {
        billing: entry.billing,
        ...(entry.name === '' ? {} : { name: entry.name }),
      };
    if (entry.billing === 'subscription') {
      const name = entry.name.trim();
      if (new TextEncoder().encode(name).length > 80)
        errors.push(`Keep the ${label} plan name under 80 bytes.`);
      const named = name === '' ? {} : { name };
      const amount = Number(entry.amount);
      if (
        entry.amount.trim() === '' ||
        !Number.isFinite(amount) ||
        amount < 0 ||
        amount > MAX_PLAN_MONTHLY_USD
      )
        errors.push(
          `Enter what you pay each month for ${label}, in USD (0 to ${String(MAX_PLAN_MONTHLY_USD)}).`,
        );
      else plans[provider] = { billing: 'subscription', monthlyUsd: amount, ...named };
    }
  }
  return { plans, errors };
}

/** "Max · USD 100/month", "Pay per use" or "Not set". */
function planLabel(line: Pick<PlanCostLine, 'plan'>): string {
  const plan = line.plan;
  if (plan === null) return 'Not set';
  if (plan.billing === 'free') return 'Free / local';
  const name = plan.name !== undefined && plan.name !== '' ? `${plan.name} · ` : '';
  return plan.billing === 'subscription'
    ? `${name}${formatUsd(plan.monthlyUsd)}/month`
    : `${name}Pay per use`;
}

/** Zero-filled calendar span is capped so unbounded ranges stay cheap. */
const MAX_CHART_DAYS = 366;

function isoDay(offsetDays: number): string {
  const date = new Date(Date.now() - offsetDays * 86_400_000);
  return date.toISOString().slice(0, 10);
}

type Period = 'month' | '7' | '30';

/** The first and the last day of a period. The month is the one that Home shows. */
function daysOf(period: Period): { from: string; to: string } {
  const to = isoDay(0);
  return {
    from: period === 'month' ? `${to.slice(0, 7)}-01` : isoDay(Number(period) - 1),
    to,
  };
}

/** Thousands separators for counts; never invents precision. */
function formatCount(value: number): string {
  return value.toLocaleString(locale());
}

/** "13× your estimated cost": how much API value the plans bought. */
function valueMultiple(apiValue: number, costUsd: number): string {
  const ratio = apiValue / costUsd;
  if (!Number.isFinite(ratio)) return '';
  return `${decimals(ratio, ratio >= 10 ? 0 : 1)}× your estimated cost`;
}

function isDayString(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const time = Date.parse(`${value}T00:00:00.000Z`);
  return Number.isFinite(time) && new Date(time).toISOString().slice(0, 10) === value;
}

function nextDay(value: string): string {
  const date = new Date(`${value}T00:00:00.000Z`);
  date.setUTCDate(date.getUTCDate() + 1);
  return date.toISOString().slice(0, 10);
}

/**
 * The backend only returns days with runs. Fill every calendar day in the
 * selected span with explicit zeroes so sparse activity never reads as
 * consecutive dates.
 */
function fillDays(
  active: UsageDay[],
  from: string,
  to: string,
): { days: UsageDay[]; truncated: boolean } {
  const first = active[0]?.day ?? '';
  const last = active[active.length - 1]?.day ?? '';
  const start = from !== '' && isDayString(from) ? from : first;
  const end = to !== '' && isDayString(to) ? to : last;
  if (start === '' || end === '' || start > end)
    return { days: active, truncated: false };
  const byDay = new Map(active.map((day) => [day.day, day]));
  const days: UsageDay[] = [];
  let cursor = start;
  let truncated = false;
  while (cursor <= end) {
    const known = byDay.get(cursor);
    days.push(
      known ?? {
        day: cursor,
        runs: 0,
        agentAttempts: 0,
        reportedUsd: 0,
        inputTokens: 0,
        outputTokens: 0,
      },
    );
    if (days.length >= MAX_CHART_DAYS) {
      truncated = nextDay(cursor) <= end;
      break;
    }
    cursor = nextDay(cursor);
  }
  return { days, truncated };
}

/** Small integer tick steps (1/2/5 × 10^k) for the attempts axis. */
function attemptTicks(maxValue: number): number[] {
  if (maxValue <= 0) return [0];
  const raw = maxValue / 4;
  const magnitude = 10 ** Math.floor(Math.log10(raw));
  const normalized = raw / magnitude;
  const exact =
    normalized <= 1
      ? magnitude
      : normalized <= 2
        ? 2 * magnitude
        : normalized <= 5
          ? 5 * magnitude
          : 10 * magnitude;
  // Attempt counts are integers: never offer fractional ticks.
  const step = Math.max(1, exact);
  const ticks: number[] = [];
  for (let value = 0; value < maxValue; value += step) ticks.push(value);
  const top = ticks[ticks.length - 1] ?? 0;
  ticks.push(top < maxValue ? top + step : top);
  return ticks;
}

/** Chart coordinate widths: the panel's width, within readable bounds. */
const CHART_MIN_WIDTH = 480;
const CHART_MAX_WIDTH = 1600;

function DailyChart({ days }: { days: UsageDay[] }): React.JSX.Element {
  const panel = useRef<HTMLDivElement>(null);
  const [measured, setMeasured] = useState(760);
  // Draw at the panel's own width (one coordinate per pixel), so the chart
  // fills the page column while its labels keep their size.
  useLayoutEffect(() => {
    const element = panel.current;
    if (element === null || typeof ResizeObserver === 'undefined') return;
    const update = (): void => {
      const inner = element.clientWidth - 24;
      if (inner > 0)
        setMeasured(
          Math.round(Math.min(CHART_MAX_WIDTH, Math.max(CHART_MIN_WIDTH, inner))),
        );
    };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(element);
    return () => {
      observer.disconnect();
    };
  }, []);
  const height = 240;
  const padLeft = 60;
  const padTop = 10;
  const padBottom = 30;
  const padRight = 10;
  const count = days.length;
  // Keep axis text and plot height independent of the date span. More days
  // produce narrower bars, not a huge viewBox scaled into unreadable labels.
  const width = measured;
  const plotWidth = width - padLeft - padRight;
  const slot = Math.min(96, plotWidth / Math.max(1, count));
  const barWidth = Math.min(34, slot * 0.62);
  const startX = padLeft + (plotWidth - count * slot) / 2;
  const maxAttempts = Math.max(0, ...days.map((d) => d.agentAttempts));
  const ticks = attemptTicks(maxAttempts);
  const top = ticks[ticks.length - 1] ?? 0;
  const plotHeight = height - padTop - padBottom;
  const baseline = padTop + plotHeight;
  const y = (value: number): number =>
    top === 0 ? baseline : padTop + plotHeight * (1 - value / top);
  const labelStride = Math.max(1, Math.ceil(count / 10));
  const firstDay = days[0]?.day ?? '';
  const lastDay = days[days.length - 1]?.day ?? '';

  return (
    <div className="usage-chart-panel" ref={panel}>
      <svg
        className="usage-chart"
        viewBox={`0 0 ${String(width)} ${String(height)}`}
        preserveAspectRatio="xMidYMid meet"
        role="img"
        aria-label={`AI attempts per day from ${firstDay} to ${lastDay}`}
        style={{ width: '100%', height: 240 }}
      >
        {ticks.map((tick) => (
          <g key={tick}>
            <line
              x1={padLeft}
              x2={width - padRight}
              y1={y(tick)}
              y2={y(tick)}
              className="usage-grid"
            />
            <text x={padLeft - 6} y={y(tick) + 4} textAnchor="end" className="usage-tick">
              {formatCount(tick)}
            </text>
          </g>
        ))}
        <line
          x1={padLeft}
          x2={width - padRight}
          y1={baseline}
          y2={baseline}
          className="usage-axis"
        />
        {days.map((day, index) => {
          const barHeight =
            day.agentAttempts === 0 || top === 0 ? 0 : y(0) - y(day.agentAttempts);
          const x = startX + index * slot + (slot - barWidth) / 2;
          return (
            <g key={day.day}>
              {day.agentAttempts > 0 && (
                <rect
                  x={x}
                  y={y(day.agentAttempts)}
                  width={barWidth}
                  height={barHeight}
                  className="usage-bar"
                >
                  <title>
                    {day.day}: {formatCount(day.agentAttempts)} attempts,{' '}
                    {formatCount(day.runs)} runs, {formatUsdExact(day.reportedUsd)} API
                    value reported
                  </title>
                </rect>
              )}
              {index % labelStride === 0 && (
                <text
                  x={startX + index * slot + slot / 2}
                  y={height - 10}
                  textAnchor="middle"
                  className="usage-tick"
                >
                  {day.day.slice(5)}
                </text>
              )}
            </g>
          );
        })}
      </svg>
      <p className="field-hint">
        How often an AI worked on each day. A day without a bar had none. Days are counted
        in UTC.
      </p>
    </div>
  );
}

/** Inline validation for the date filters; the summary request never fires while set. */
function dateRangeError(from: string, to: string): string | null {
  if (from !== '' && !isDayString(from)) return 'Choose a first day.';
  if (to !== '' && !isDayString(to)) return 'Choose a last day.';
  if (from !== '' && to !== '' && from > to)
    return 'The first day must be before the last day.';
  return null;
}

/**
 * One usage figure with its coverage stated inline: measured zero (full
 * reports, value 0), partial, or unknown (no reports). Never combines the
 * value with other counters.
 */
function CoveredValue({
  value,
  reported,
  attempts,
  format,
}: {
  value: number;
  reported: number;
  attempts: number;
  format: (value: number) => string;
}): React.JSX.Element {
  if (attempts === 0) return <>—</>;
  if (reported === 0) return <span title="Nobody reported this">Unknown</span>;
  const text = format(value);
  if (reported < attempts)
    return (
      <span
        title={`${formatCount(reported)} of ${formatCount(attempts)} attempts reported this. The others are not counted.`}
      >
        {text} <span className="coverage-flag">partial</span>
      </span>
    );
  return <span>{text}</span>;
}

function UsageMetric({
  label,
  value,
  detail,
  title,
  featured,
}: {
  label: string;
  value: React.ReactNode;
  detail?: React.ReactNode;
  title?: string | undefined;
  featured?: boolean;
}): React.JSX.Element {
  return (
    <div className={`usage-card${featured === true ? ' usage-card-primary' : ''}`}>
      <div className="usage-card-label">{label}</div>
      <div className="usage-card-value" title={title}>
        {value}
      </div>
      {detail !== undefined && <div className="usage-card-sub">{detail}</div>}
    </div>
  );
}

type BreakdownTab = 'workflow' | 'profile' | 'model';
const BREAKDOWN_TABS: [BreakdownTab, string][] = [
  ['workflow', 'Workflow'],
  ['profile', 'AI'],
  ['model', 'Service and model'],
];

type UsagePart = 'costs' | 'results' | 'plans';

const inPlans = (section: string): boolean => section !== 'settings-section-title';

export function UsageView(): React.JSX.Element {
  const simple = useSimple();
  // Another page opens a place in the plans, such as the price of one AI.
  const [part, setPart] = useState<UsagePart>(() => {
    const pending = useAppStore.getState().pendingSettingsSection;
    return pending !== null && inPlans(pending) ? 'plans' : 'costs';
  });
  useEffect(
    () =>
      useAppStore.subscribe(({ pendingSettingsSection: next }, before) => {
        if (next !== null && next !== before.pendingSettingsSection && inPlans(next))
          setPart('plans');
      }),
    [],
  );
  const phone = useMedia(PHONE);
  const [filtersOpen, setFiltersOpen] = useState(!simple && !phone);
  const openPlans = (): void => {
    setPart('plans');
    setTimeout(() => {
      const plans = document.getElementById('usage-plans');
      plans?.scrollIntoView({ block: 'start' });
      plans?.focus({ preventScroll: true });
    });
  };
  const workflows = useAppStore((s) => s.workflows);
  const profiles = useAppStore((s) => s.profiles);
  const tools = useAppStore((s) => s.tools);
  const setView = useAppStore((s) => s.setView);
  const [from, setFrom] = useState(() => daysOf('month').from);
  const [to, setTo] = useState(() => daysOf('month').to);
  const [asPeriod, setAsPeriod] = useState<Period>('month');
  const [workflowId, setWorkflowId] = useState('');
  const [adapter, setAdapter] = useState('');
  // Keep an archived agent selected even when another filter leaves it with no rows.
  const [selectedProvider, setSelectedProvider] = useState<{
    key: string;
    label: string;
  } | null>(null);
  const [model, setModel] = useState('');
  const [breakdown, setBreakdown] = useState<BreakdownTab>('workflow');
  const [summary, setSummary] = useState<UsageSummary>(emptyUsageSummary());
  // What `summary` counts. Numbers of another choice never stand under this one.
  const [counted, setCounted] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError, , errorEvent] = useNoticeMessage('error');
  const filterError = dateRangeError(from, to);
  const [draft, setDraft] = useState<PlanDraft>(() => draftFromPlans({}));
  const [planSearch, setPlanSearch] = useState('');
  const [share, setShare] = useState('');
  const [savedPlans, setSavedPlans] = useState<ProviderPlans>({});
  const [savedShare, setSavedShare] = useState(100);
  const [settingsError, setSettingsError, , settingsErrorEvent] =
    useNoticeMessage('error');
  const [settingsSaved, setSettingsSaved] = useState(false);
  const [saving, setSaving] = useState(false);
  const savingRef = useRef(false);
  const [settingsLoading, setSettingsLoading] = useState(true);
  const [settingsLoadAttempt, setSettingsLoadAttempt] = useState(0);
  const [target, setTarget] = useState('');
  const refreshGeneration = useRef(0);
  const [asked, setAsked] = useState(0);
  const [savedSnapshot, setSavedSnapshot] = useState<string | null>(null);
  const planProviders = new Map<string, string>();
  const addPlanProvider = (key: string, label = planProviderLabel(key)): void => {
    if (!planProviders.has(key)) planProviders.set(key, label);
  };
  for (const provider of DEFAULT_PLAN_PROVIDERS) addPlanProvider(provider);
  for (const profile of profiles) {
    const key = profilePlanProvider(profile);
    if (isPlanProvider(key)) addPlanProvider(key, planProviderLabel(key, profile.name));
  }
  for (const tool of tools)
    if (tool.installed && isPlanProvider(tool.id)) addPlanProvider(tool.id);
  for (const { id, label } of summary.availablePlanProviders)
    addPlanProvider(id, planProviderLabel(id, label));
  for (const key of Object.keys(draft)) addPlanProvider(key);
  if (selectedProvider !== null)
    addPlanProvider(selectedProvider.key, selectedProvider.label);
  const visiblePlans = [...planProviders].filter(([, label]) =>
    label.toLowerCase().includes(planSearch.trim().toLowerCase()),
  );
  const planDraft = plansFromDraft(draft, planProviders);
  const shareError = ((): string | null => {
    try {
      validateUsageSetting(SHARE_KEY, share);
      return null;
    } catch (err: unknown) {
      return errorMessage(err);
    }
  })();
  const planValidation = useSubmitValidation([
    ...planDraft.errors,
    ...(shareError === null ? [] : [shareError]),
  ]);

  const draftSnapshot = JSON.stringify({ draft, share: share.trim() });
  const settingsLoaded = savedSnapshot !== null;
  const settingsDirty = settingsLoaded && draftSnapshot !== savedSnapshot;
  const plansEntered = Object.keys(savedPlans).length > 0;
  const setPlanField = (provider: string, patch: Partial<PlanDraftEntry>): void => {
    setSettingsSaved(false);
    setDraft((current) => ({
      ...current,
      [provider]: { ...(current[provider] ?? EMPTY_PLAN), ...patch },
    }));
  };

  const chosen = JSON.stringify([
    from,
    to,
    workflowId,
    adapter,
    selectedProvider?.key,
    model.trim(),
  ]);
  const refresh = useCallback(() => {
    // Invalid or reversed dates show inline validation; no request is built.
    if (filterError !== null) return;
    const generation = ++refreshGeneration.current;
    void (async () => {
      setLoading(true);
      setError(null);
      const filter: UsageFilter = {
        timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      };
      if (from !== '') filter.from = `${from}T00:00:00.000Z`;
      // `to` is an inclusive calendar day in the UI; the backend boundary is
      // exclusive, so advance it by one day.
      if (to !== '') {
        const exclusive = new Date(`${to}T00:00:00.000Z`);
        exclusive.setUTCDate(exclusive.getUTCDate() + 1);
        filter.to = exclusive.toISOString();
      }
      if (workflowId !== '') filter.workflowIds = [workflowId];
      if (selectedProvider !== null) filter.planProviders = [selectedProvider.key];
      else if (adapter !== '') filter.adapters = [adapter];
      if (model.trim() !== '') filter.models = [model.trim()];
      try {
        const result = await getBackend().usageSummary(filter);
        if (refreshGeneration.current !== generation) return;
        setSummary(result);
        setCounted(chosen);
      } catch (err: unknown) {
        if (refreshGeneration.current === generation) setError(errorMessage(err));
      } finally {
        if (refreshGeneration.current === generation) setLoading(false);
      }
    })();
  }, [
    from,
    to,
    workflowId,
    adapter,
    selectedProvider,
    model,
    chosen,
    setError,
    filterError,
  ]);

  useEffect(() => {
    refresh();
    return () => {
      refreshGeneration.current += 1;
    };
  }, [refresh]);

  useEffect(() => {
    let cancelled = false;
    void Promise.all([
      getBackend().getSetting(PLANS_KEY),
      getBackend().getSetting(SHARE_KEY),
    ])
      .then(([plansRaw, shareRaw]) => {
        if (cancelled) return;
        const plans = parsePlans(plansRaw);
        const shareText = (shareRaw ?? '').trim();
        setDraft(draftFromPlans(plans));
        setShare(shareText);
        setSavedPlans(plans);
        setSavedShare(parsePlanShare(shareText));
        setSavedSnapshot(
          JSON.stringify({ draft: draftFromPlans(plans), share: shareText }),
        );
      })
      .catch((err: unknown) => {
        if (!cancelled) setSettingsError(errorMessage(err));
      })
      .finally(() => {
        if (!cancelled) setSettingsLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [setSettingsError, settingsLoadAttempt]);

  const savePlans = (): void => {
    if (savingRef.current || !settingsDirty) return;
    savingRef.current = true;
    setSettingsError(null);
    setSettingsSaved(false);
    setSaving(true);
    const { plans } = planDraft;
    const shareText = share.trim();
    const snapshot = draftSnapshot;
    void (async () => {
      try {
        const backend = getBackend();
        await backend.setSetting(PLANS_KEY, JSON.stringify(plans));
        await backend.setSetting(SHARE_KEY, shareText);
        // Success is claimed only when both writes succeeded. The draft stays
        // in state either way, so a failure loses nothing.
        setSavedPlans(plans);
        setSavedShare(parsePlanShare(shareText));
        setSavedSnapshot(snapshot);
        setSettingsSaved(true);
      } catch (err: unknown) {
        setSettingsError(errorMessage(err));
      } finally {
        savingRef.current = false;
        setSaving(false);
      }
    })();
  };

  const totals = summary.totals;
  const apiValue = {
    value:
      totals.reportedUsdAttempts > 0 ? formatUsd(totals.reportedUsd) : shown('Unknown'),
    title:
      totals.reportedUsdAttempts > 0 ? formatUsdExact(totals.reportedUsd) : undefined,
  };
  const cost = useMemo(
    () => estimatePlanCost(summary.providerDays, savedPlans, savedShare),
    [summary.providerDays, savedPlans, savedShare],
  );
  // A provider filter keeps whole provider-days; workflow and model filters split them.
  const splitsDays = workflowId !== '' || model.trim() !== '';
  const targetNum = Number(target);
  const estimate = useMemo(
    () =>
      summary.byWorkflow.length === 1 &&
      summary.byModel.length === 1 &&
      summary.byModel[0]?.model !== 'unknown' &&
      summary.byModel[0]?.adapter !== 'unknown'
        ? estimateRangeUsd(summary.recentAttemptUsd, 3)
        : undefined,
    [summary],
  );
  const modelOptions = useMemo(
    () => [...new Set(summary.byModel.map((row) => row.model))].sort(),
    [summary.byModel],
  );
  const chart = useMemo(() => fillDays(summary.days, from, to), [summary.days, from, to]);
  // Filling calendar gaps is bounded, but the accessible table must retain all
  // actual activity even when the selected range exceeds that chart limit.
  const dailyRows = chart.truncated ? summary.days : chart.days;

  const applyPeriod = (next: Period): void => {
    setAsPeriod(next);
    setFrom(daysOf(next).from);
    setTo(daysOf(next).to);
  };
  // Two periods can have the same days, such as on the 7th: the chosen one counts.
  const period = ([asPeriod, 'month', '7', '30'] as const).find((one) => {
    const days = daysOf(one);
    return days.from === from && days.to === to;
  });

  const resetFilters = (): void => {
    applyPeriod('month');
    setWorkflowId('');
    setAdapter('');
    setSelectedProvider(null);
    setModel('');
  };

  const filtersCustomized =
    period !== 'month' ||
    workflowId !== '' ||
    adapter !== '' ||
    selectedProvider !== null ||
    model !== '';

  return (
    <>
      <SettingsHeader
        current="usage"
        actions={
          <>
            <button className="btn btn-ghost" onClick={() => setView('runs')}>
              Runs <span aria-hidden="true">→</span>
            </button>
            <button
              className="btn"
              onClick={() => {
                refresh();
                setAsked((count) => count + 1);
              }}
              disabled={loading}
            >
              {loading ? 'Loading…' : 'Refresh'}
            </button>
          </>
        }
      />
      <div className="view usage-view">
        <div data-help="usage-parts">
          <Segmented<UsagePart>
            label="What to look at"
            className="segmented-fill usage-parts"
            value={part}
            onChange={setPart}
            options={[
              { value: 'costs', label: 'Costs' },
              { value: 'results', label: 'Results' },
              { value: 'plans', label: 'Plans' },
            ]}
          />
        </div>
        {part !== 'plans' && (
          <section aria-label="Filters" className="usage-filters-section">
            <div className="usage-filter-actions">
              <Segmented
                label="Date range"
                value={period ?? 'custom'}
                onChange={(next) => {
                  if (next === 'custom') {
                    setFiltersOpen(true);
                    setTimeout(() => document.getElementById('usage-from')?.focus());
                  } else applyPeriod(next);
                }}
                options={[
                  { value: 'month', label: 'This month' },
                  { value: '7', label: 'Last 7 days' },
                  { value: '30', label: 'Last 30 days' },
                  { value: 'custom', label: 'Custom', title: 'Pick dates below' },
                ]}
              />
              {filtersCustomized && (
                <button
                  className="btn btn-ghost"
                  onClick={resetFilters}
                  title="Back to this month, without filters"
                >
                  Clear filters
                </button>
              )}
            </div>
            <details
              className="usage-more-filters"
              open={filtersOpen}
              onToggle={(event) => setFiltersOpen(event.currentTarget.open)}
            >
              <summary>Choose days, a workflow or an AI</summary>
              <div className="usage-filters">
                <div className="field">
                  <label className="field-label" htmlFor="usage-from">
                    First day
                  </label>
                  <input
                    id="usage-from"
                    type="date"
                    className="input"
                    value={from}
                    max={to !== '' ? to : undefined}
                    onChange={(e) => setFrom(e.target.value)}
                  />
                </div>
                <div className="field">
                  <label className="field-label" htmlFor="usage-to">
                    Last day
                  </label>
                  <input
                    id="usage-to"
                    type="date"
                    className="input"
                    value={to}
                    min={from !== '' ? from : undefined}
                    onChange={(e) => setTo(e.target.value)}
                  />
                </div>
                <div className="field">
                  <label className="field-label" htmlFor="usage-workflow">
                    Workflow
                  </label>
                  <select
                    id="usage-workflow"
                    className="input"
                    value={workflowId}
                    onChange={(e) => setWorkflowId(e.target.value)}
                  >
                    <option value="">All workflows</option>
                    {workflows.map((w) => (
                      <option key={w.id} value={w.id}>
                        {w.name}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="field">
                  <label className="field-label" htmlFor="usage-provider">
                    Service
                  </label>
                  <select
                    id="usage-provider"
                    className="input"
                    value={selectedProvider?.key ?? adapter}
                    onChange={(e) => {
                      const key = e.target.value;
                      const label = planProviders.get(key);
                      if (
                        label !== undefined &&
                        !ADAPTER_KINDS.some((kind) => kind === key)
                      ) {
                        setSelectedProvider({ key, label });
                        setAdapter('');
                      } else {
                        setSelectedProvider(null);
                        setAdapter(key);
                      }
                    }}
                  >
                    <option value="">All services</option>
                    {ADAPTER_KINDS.map((id) => (
                      <option key={id} value={id}>
                        {id === 'custom'
                          ? 'All programs you added yourself'
                          : providerLabel(id)}
                      </option>
                    ))}
                    {[...planProviders]
                      .filter(([key]) => !ADAPTER_KINDS.some((kind) => kind === key))
                      .map(([key, label]) => (
                        <option key={key} value={key}>
                          {label}
                        </option>
                      ))}
                    <option value="unknown">Unknown (from an old version)</option>
                  </select>
                </div>
                <div className="field">
                  <label className="field-label" htmlFor="usage-model">
                    Model
                  </label>
                  <input
                    id="usage-model"
                    className="input"
                    list="usage-model-options"
                    value={model}
                    placeholder="All models"
                    onChange={(e) => setModel(e.target.value)}
                  />
                  <datalist id="usage-model-options">
                    {modelOptions.map((name) => (
                      <option key={name} value={name} />
                    ))}
                  </datalist>
                </div>
              </div>
            </details>
            {filterError !== null && (
              <p className="form-error" role="alert">
                {filterError}
              </p>
            )}
          </section>
        )}
        {error !== null && (
          <Notice
            inline
            variant="error"
            eventId={errorEvent}
            onDismiss={() => setError(null)}
          >
            {error}
          </Notice>
        )}
        {part === 'costs' && settingsError !== null && (
          <Notice inline variant="error" eventId={settingsErrorEvent}>
            {settingsError}
          </Notice>
        )}
        {part !== 'costs' ? null : loading ? (
          <WorkspaceLoader>Loading usage…</WorkspaceLoader>
        ) : counted !== chosen ? null : summary.runsScanned === 0 ? (
          <Notice inline>
            No runs on these days. Every run shows here, but a dry run does not count.
          </Notice>
        ) : (
          <>
            <section aria-labelledby="usage-overview-title" className="usage-overview">
              <div className="usage-section-head">
                <h2 id="usage-overview-title">Overview</h2>
              </div>
              <div className="usage-cards usage-key-metrics">
                {/* One amount: the cost on the plans, or else what the AIs say. */}
                {plansEntered ? (
                  <UsageMetric
                    label="Estimated cost"
                    featured
                    title={
                      cost.totalUsd === null ? undefined : formatUsdExact(cost.totalUsd)
                    }
                    value={
                      <>
                        {cost.totalUsd !== null
                          ? formatUsd(cost.totalUsd)
                          : cost.lines.length === 0
                            ? '—'
                            : 'Unknown'}
                        {cost.totalUsd !== null && !cost.complete && (
                          <span className="coverage-flag"> partial</span>
                        )}
                      </>
                    }
                    detail={
                      cost.lines.length === 0
                        ? 'No AI worked on these days'
                        : cost.complete
                          ? 'On your plans, for the days they were used'
                          : planCostGap(cost)
                    }
                  />
                ) : (
                  <UsageMetric
                    label="API value"
                    featured
                    {...apiValue}
                    detail={
                      <>
                        What the AIs report. With a plan it is not your bill.
                        {settingsLoaded && mayEdit() && (
                          <button
                            type="button"
                            className="btn btn-primary usage-enter-plans"
                            onClick={openPlans}
                          >
                            Enter your plans
                          </button>
                        )}
                      </>
                    }
                  />
                )}
                <UsageMetric label="Workflow runs" value={formatCount(totals.runs)} />
                <UsageMetric
                  label="AI attempts"
                  value={formatCount(totals.agentAttempts)}
                  detail={`${formatCount(totals.failedAttempts)} failed · ${formatCount(totals.retriedAttempts)} tried again`}
                />
              </div>
              <details className="field-hint usage-about" open={!simple}>
                <summary>How this is counted</summary>
                <p>
                  Days are counted in UTC. Your time zone is {summary.timezone || 'UTC'}.
                  The estimated cost spreads the fees of your plans over the days on which
                  an AI worked. The API value is what the AI itself reports. Results that
                  were used again and dry runs cost nothing. Missing dollar reports for{' '}
                  {formatCount(totals.unknownUsdAttempts)}{' '}
                  {totals.unknownUsdAttempts === 1 ? 'attempt' : 'attempts'}. Unknown
                  provider or model for {formatCount(totals.unknownModelAttempts)}{' '}
                  {totals.unknownModelAttempts === 1 ? 'attempt' : 'attempts'}.
                </p>
                <div className="usage-cards usage-activity-metrics">
                  {plansEntered && (
                    <UsageMetric
                      label="API value"
                      {...apiValue}
                      detail={
                        <>
                          Told by the AIs · {formatCount(totals.reportedUsdAttempts)}/
                          {formatCount(totals.agentAttempts)} reports
                          {cost.complete &&
                            cost.totalUsd !== null &&
                            cost.totalUsd > 0 &&
                            totals.reportedUsdAttempts > 0 &&
                            totals.reportedUsdAttempts === totals.agentAttempts && (
                              <> · {valueMultiple(totals.reportedUsd, cost.totalUsd)}</>
                            )}
                        </>
                      }
                    />
                  )}
                  {[
                    {
                      label: 'Tools used',
                      count: totals.observedToolCalls,
                      reported: totals.coverage.toolCalls,
                    },
                    {
                      label: 'Helpers of the AIs',
                      count: totals.observedSubagents,
                      reported: totals.coverage.subagents,
                    },
                  ].map(({ label, count, reported }) => (
                    <UsageMetric
                      key={label}
                      label={label}
                      value={
                        <CoveredValue
                          value={count}
                          reported={reported}
                          attempts={totals.agentAttempts}
                          format={formatCount}
                        />
                      }
                      detail={`${formatCount(reported)}/${formatCount(totals.agentAttempts)} attempts reported`}
                    />
                  ))}
                  <UsageMetric
                    label="Results used again"
                    value={formatCount(totals.reusedResults)}
                    detail={`${formatCount(totals.simulatedResults)} from dry runs · cost nothing`}
                  />
                </div>
              </details>
            </section>
            {plansEntered && cost.lines.length > 0 && (
              <section aria-label="Cost by service">
                <h2>Cost by service</h2>
                <div className="table-wrap">
                  <table>
                    <thead>
                      <tr>
                        <th scope="col">Provider</th>
                        <th scope="col">Your plan</th>
                        <th scope="col" className="num">
                          Days used
                        </th>
                        <th scope="col" className="num">
                          Attempts
                        </th>
                        <th scope="col" className="num">
                          Estimated cost
                        </th>
                        <th scope="col" className="num">
                          API value
                        </th>
                      </tr>
                    </thead>
                    <tbody>
                      {cost.lines.map((line) => (
                        <tr key={line.provider ?? line.adapter}>
                          <td>{planProviders.get(line.provider ?? '') ?? line.label}</td>
                          <td>{planLabel(line)}</td>
                          <td className="num">{formatCount(line.activeDays)}</td>
                          <td className="num">{formatCount(line.agentAttempts)}</td>
                          <td
                            className="num"
                            title={
                              line.usd === null ? undefined : formatUsdExact(line.usd)
                            }
                          >
                            {line.usd === null ? 'Unknown' : formatUsd(line.usd)}
                            {line.plan?.billing === 'api' &&
                              line.unknownUsdAttempts > 0 && (
                                <span className="coverage-flag"> partial</span>
                              )}
                          </td>
                          <td className="num" title={formatUsdExact(line.reportedUsd)}>
                            {line.unknownUsdAttempts === line.agentAttempts
                              ? 'Not reported'
                              : formatUsd(line.reportedUsd)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                <p className="field-hint">
                  A monthly plan costs its fee divided by the days of that month, for each
                  day on which it worked here
                  {savedShare !== 100 ? `, times your ${String(savedShare)}% share` : ''}.
                  {splitsDays
                    ? ' With a filter, each day is split by the time that the AI worked.'
                    : ''}{' '}
                  Pay per use costs the API value. Days are UTC.
                </p>
              </section>
            )}
            <section aria-label="Daily activity">
              <h2>AI attempts on each day</h2>
              {chart.days.length === 0 ? (
                <p className="field-hint">No AI worked on these days.</p>
              ) : (
                <>
                  <DailyChart days={chart.days} />
                  {chart.truncated && (
                    <p className="field-hint">
                      The chart shows at most {String(MAX_CHART_DAYS)} days. The table
                      below has every day with runs.
                    </p>
                  )}
                  <details className="usage-daily-table">
                    <summary>
                      Day by day ({formatCount(dailyRows.length)}{' '}
                      {dailyRows.length === 1 ? 'day' : 'days'}
                      {chart.truncated ? ' with runs' : ''}, UTC)
                    </summary>
                    <div className="table-wrap">
                      <table>
                        <caption className="sr-only">
                          AI attempts, runs, estimated cost on your plans and reported API
                          value on each day. An AI that reports no value is not in it.
                        </caption>
                        <thead>
                          <tr>
                            <th scope="col">Day (UTC)</th>
                            <th scope="col" className="num">
                              Runs
                            </th>
                            <th scope="col" className="num">
                              AI attempts
                            </th>
                            {plansEntered && (
                              <th scope="col" className="num">
                                Estimated cost
                              </th>
                            )}
                            <th scope="col" className="num">
                              API value
                            </th>
                          </tr>
                        </thead>
                        <tbody>
                          {dailyRows.map((day) => (
                            <tr key={day.day}>
                              <td>{day.day}</td>
                              <td className="num">{formatCount(day.runs)}</td>
                              <td className="num">{formatCount(day.agentAttempts)}</td>
                              {plansEntered && (
                                <td className="num">
                                  {day.agentAttempts === 0
                                    ? '—'
                                    : cost.byDay[day.day] === undefined
                                      ? 'Unknown'
                                      : formatUsd(cost.byDay[day.day] ?? 0)}
                                  {cost.byDay[day.day] !== undefined &&
                                    cost.partialDays.includes(day.day) && (
                                      <span className="coverage-flag"> partial</span>
                                    )}
                                </td>
                              )}
                              <td className="num" title={formatUsdExact(day.reportedUsd)}>
                                {day.agentAttempts === 0
                                  ? '—'
                                  : formatUsd(day.reportedUsd)}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                    <p className="field-hint">
                      The API value adds up what the AIs reported. The tables below say
                      how many did.
                    </p>
                  </details>
                </>
              )}
            </section>
            <section aria-label="Breakdown">
              <h2>Breakdown</h2>
              <div
                className="segmented usage-tabs"
                role="tablist"
                aria-label="What to group by"
              >
                {BREAKDOWN_TABS.map(([tab, label], index) => (
                  <button
                    key={tab}
                    id={`usage-tab-${tab}`}
                    role="tab"
                    aria-selected={breakdown === tab}
                    aria-controls={`usage-panel-${tab}`}
                    tabIndex={breakdown === tab ? 0 : -1}
                    className={`segmented-option${breakdown === tab ? ' is-selected' : ''}`}
                    onClick={() => setBreakdown(tab)}
                    onKeyDown={(event) => {
                      const nextIndex =
                        event.key === 'ArrowRight'
                          ? (index + 1) % BREAKDOWN_TABS.length
                          : event.key === 'ArrowLeft'
                            ? (index + BREAKDOWN_TABS.length - 1) % BREAKDOWN_TABS.length
                            : event.key === 'Home'
                              ? 0
                              : event.key === 'End'
                                ? BREAKDOWN_TABS.length - 1
                                : null;
                      if (nextIndex === null) return;
                      const next = BREAKDOWN_TABS[nextIndex];
                      if (next === undefined) return;
                      event.preventDefault();
                      setBreakdown(next[0]);
                      document.getElementById(`usage-tab-${next[0]}`)?.focus();
                    }}
                  >
                    {label}
                  </button>
                ))}
              </div>
              {breakdown === 'workflow' && (
                <div
                  id="usage-panel-workflow"
                  role="tabpanel"
                  aria-label="By workflow"
                  tabIndex={0}
                >
                  {summary.byWorkflow.length === 0 ? (
                    <p className="field-hint">No workflow ran on these days.</p>
                  ) : (
                    <div className="table-wrap">
                      <table>
                        <thead>
                          <tr>
                            <th scope="col">Workflow</th>
                            <th scope="col" className="num">
                              Runs
                            </th>
                            <th scope="col" className="num">
                              Attempts
                            </th>
                            <th scope="col" className="num">
                              API value
                            </th>
                            <th scope="col" className="num">
                              Attempts without a value
                            </th>
                          </tr>
                        </thead>
                        <tbody>
                          {summary.byWorkflow.map((row) => (
                            <tr key={row.workflowId}>
                              <td title={row.workflowId}>{row.workflowName}</td>
                              <td className="num">{formatCount(row.runs)}</td>
                              <td className="num">{formatCount(row.agentAttempts)}</td>
                              <td className="num" title={formatUsdExact(row.reportedUsd)}>
                                {row.agentAttempts > row.unknownUsdAttempts
                                  ? formatUsd(row.reportedUsd)
                                  : 'Unknown'}
                              </td>
                              <td className="num">
                                {formatCount(row.unknownUsdAttempts)}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                  <p className="field-hint">
                    The names are those from when the runs started.
                  </p>
                </div>
              )}
              {breakdown === 'profile' && (
                <div
                  id="usage-panel-profile"
                  role="tabpanel"
                  aria-label="By AI"
                  tabIndex={0}
                >
                  {summary.byProfile.length === 0 ? (
                    <p className="field-hint">No AI worked on these days.</p>
                  ) : (
                    <div className="table-wrap">
                      <table>
                        <thead>
                          <tr>
                            <th scope="col">AI profile</th>
                            <th scope="col" className="num">
                              Runs
                            </th>
                            <th scope="col" className="num">
                              Attempts
                            </th>
                            <th scope="col">Execution time</th>
                            <th scope="col">Last run</th>
                            <th scope="col" className="num">
                              API value
                            </th>
                          </tr>
                        </thead>
                        <tbody>
                          {summary.byProfile.map((row) => {
                            const current = profiles.find(
                              (profile) => profile.id === row.profileId,
                            );
                            const label =
                              current?.name ?? row.profileId ?? shown('Unknown');
                            return (
                              <tr key={JSON.stringify(row.profileId)}>
                                <td>
                                  <div
                                    className="cell-ellipsis"
                                    title={
                                      row.profileId === null
                                        ? label
                                        : `${label} · ${row.profileId}`
                                    }
                                  >
                                    {label}
                                  </div>
                                  {current && (
                                    <span className="field-hint">current name</span>
                                  )}
                                </td>
                                <td className="num">{formatCount(row.runs)}</td>
                                <td className="num">{formatCount(row.agentAttempts)}</td>
                                <td>{formatDurationMs(row.totalDurationMs)}</td>
                                <td title={row.lastRunAt}>
                                  {row.lastRunAt ? formatTime(row.lastRunAt) : 'Unknown'}
                                </td>
                                <td
                                  className="num"
                                  title={
                                    row.reportedUsdAttempts > 0
                                      ? formatUsdExact(row.reportedUsd)
                                      : undefined
                                  }
                                >
                                  {row.reportedUsdAttempts > 0
                                    ? formatUsd(row.reportedUsd)
                                    : 'Unknown'}{' '}
                                  <span className="coverage-flag">
                                    ({formatCount(row.reportedUsdAttempts)}/
                                    {formatCount(row.agentAttempts)} reports;{' '}
                                    {formatCount(row.unknownUsdAttempts)} unknown)
                                  </span>
                                </td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>
                  )}
                  <p className="field-hint">
                    Profile IDs come from each saved run snapshot; missing attribution
                    stays Unknown. Deleted profiles retain their recorded IDs. Attempts
                    and execution time include retries and loop visits; execution time
                    sums recorded attempt durations, including concurrent work.
                  </p>
                </div>
              )}
              {breakdown === 'model' && (
                <div
                  id="usage-panel-model"
                  role="tabpanel"
                  aria-label="By service and model"
                  tabIndex={0}
                >
                  {summary.byModel.length === 0 ? (
                    <p className="field-hint">No model worked on these days.</p>
                  ) : (
                    <div className="table-wrap">
                      <table>
                        <thead>
                          <tr>
                            <th scope="col">Provider</th>
                            <th scope="col">Model</th>
                            <th scope="col" className="num">
                              Attempts
                            </th>
                            <th scope="col" className="num">
                              Tokens in
                            </th>
                            <th scope="col" className="num">
                              Tokens out
                            </th>
                            <th scope="col" className="num">
                              API value
                            </th>
                            <th scope="col">Details</th>
                          </tr>
                        </thead>
                        <tbody>
                          {summary.byModel.map((row) => (
                            <tr key={`${row.adapter}::${row.model}`}>
                              <td>{row.adapter}</td>
                              <td>{row.model}</td>
                              <td className="num">{formatCount(row.agentAttempts)}</td>
                              <td className="num">
                                <CoveredValue
                                  value={row.inputTokens}
                                  reported={row.coverage.inputTokens}
                                  attempts={row.agentAttempts}
                                  format={formatCount}
                                />
                              </td>
                              <td className="num">
                                <CoveredValue
                                  value={row.outputTokens}
                                  reported={row.coverage.outputTokens}
                                  attempts={row.agentAttempts}
                                  format={formatCount}
                                />
                              </td>
                              <td
                                className="num"
                                title={
                                  row.reportedUsdAttempts > 0
                                    ? formatUsdExact(row.reportedUsd)
                                    : undefined
                                }
                              >
                                {row.reportedUsdAttempts > 0
                                  ? formatUsd(row.reportedUsd)
                                  : 'Unknown'}{' '}
                                <span className="coverage-flag">
                                  ({formatCount(row.reportedUsdAttempts)}/
                                  {formatCount(row.agentAttempts)} reports)
                                </span>
                              </td>
                              <td>
                                <details>
                                  <summary>Counters</summary>
                                  <dl className="usage-counters">
                                    <div>
                                      <dt>Tools used</dt>
                                      <dd>
                                        <CoveredValue
                                          value={row.observedToolCalls}
                                          reported={row.coverage.toolCalls}
                                          attempts={row.agentAttempts}
                                          format={formatCount}
                                        />
                                      </dd>
                                    </div>
                                    <div>
                                      <dt>Helpers of the AIs</dt>
                                      <dd>
                                        <CoveredValue
                                          value={row.observedSubagents}
                                          reported={row.coverage.subagents}
                                          attempts={row.agentAttempts}
                                          format={formatCount}
                                        />
                                      </dd>
                                    </div>
                                    {row.coverage.cachedInputTokens > 0 && (
                                      <div>
                                        <dt>Codex: read from its cache</dt>
                                        <dd>
                                          <CoveredValue
                                            value={row.cachedInputTokens}
                                            reported={row.coverage.cachedInputTokens}
                                            attempts={row.agentAttempts}
                                            format={formatCount}
                                          />
                                        </dd>
                                      </div>
                                    )}
                                    {row.coverage.cacheReadInputTokens > 0 && (
                                      <div>
                                        <dt>Claude: read from its cache</dt>
                                        <dd>
                                          <CoveredValue
                                            value={row.cacheReadInputTokens}
                                            reported={row.coverage.cacheReadInputTokens}
                                            attempts={row.agentAttempts}
                                            format={formatCount}
                                          />
                                        </dd>
                                      </div>
                                    )}
                                    {row.coverage.cacheCreationInputTokens > 0 && (
                                      <div>
                                        <dt>Claude: written to its cache</dt>
                                        <dd>
                                          <CoveredValue
                                            value={row.cacheCreationInputTokens}
                                            reported={
                                              row.coverage.cacheCreationInputTokens
                                            }
                                            attempts={row.agentAttempts}
                                            format={formatCount}
                                          />
                                        </dd>
                                      </div>
                                    )}
                                    {row.coverage.reasoningOutputTokens > 0 && (
                                      <div>
                                        <dt>Tokens for thinking</dt>
                                        <dd>
                                          <CoveredValue
                                            value={row.reasoningOutputTokens}
                                            reported={row.coverage.reasoningOutputTokens}
                                            attempts={row.agentAttempts}
                                            format={formatCount}
                                          />
                                        </dd>
                                      </div>
                                    )}
                                  </dl>
                                  <p className="field-hint">
                                    Only reported metrics appear above. Identity is
                                    recorded at execution time; legacy rows without it
                                    stay “unknown”. Input totals include available Claude
                                    cache read/write components; Codex: read from its
                                    cache is already included in its input count.
                                    Reasoning is a separate reported subset of output.
                                  </p>
                                </details>
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>
              )}
            </section>
          </>
        )}
        {part === 'results' && (
          <WhatItBrought from={from} to={to} workflowId={workflowId} asked={asked} />
        )}
        {part === 'costs' && (
          <EditOnly>
            <LessAiFinder />
          </EditOnly>
        )}
        {part === 'plans' && (
          <EditOnly>
            <BudgetSection summary={summary} plans={savedPlans} />
            <section
              aria-label="Your plans"
              id="usage-plans"
              className="usage-plans"
              tabIndex={-1}
            >
              <h2>Your plans</h2>
              <p className="field-hint section-hint">
                Say what you pay each month, or choose pay per use, free or local. It
                stays on this device. How much of a plan is left, only its provider knows.
              </p>
              {settingsError !== null && (
                <Notice
                  variant="error"
                  eventId={settingsErrorEvent}
                  onDismiss={() => setSettingsError(null)}
                >
                  {settingsError}
                </Notice>
              )}
              {settingsLoading && (
                <p className="field-hint" role="status">
                  Loading your plans…
                </p>
              )}
              {!settingsLoaded && !settingsLoading && (
                <button
                  className="btn"
                  onClick={() => {
                    setSettingsLoading(true);
                    setSettingsError(null);
                    setSettingsLoadAttempt((attempt) => attempt + 1);
                  }}
                >
                  Try again
                </button>
              )}
              <fieldset
                className="usage-settings-fields"
                disabled={!settingsLoaded || saving}
                aria-label="Plans"
              >
                {(planProviders.size > 5 || planSearch !== '') && (
                  <div className="field usage-plan-search">
                    <label htmlFor="usage-plan-search" className="field-label">
                      Find a plan
                    </label>
                    <input
                      id="usage-plan-search"
                      className="input"
                      type="search"
                      value={planSearch}
                      onChange={(event) => setPlanSearch(event.target.value)}
                    />
                  </div>
                )}
                {visiblePlans.length === 0 && <p className="field-hint">No match.</p>}
                {visiblePlans.map(([provider, label]) => {
                  const entry = draft[provider] ?? EMPTY_PLAN;
                  const section = planSectionId(provider);
                  const suggestions = PLAN_NAME_SUGGESTIONS[provider] ?? [];
                  return (
                    <div
                      className="usage-plan-row"
                      key={provider}
                      id={section}
                      tabIndex={-1}
                    >
                      <div className="usage-plan-identity">
                        <BrandIcon
                          kind="cli"
                          id={provider.replace(/^cli-/, '')}
                          name={label}
                          size={32}
                        />
                        <label htmlFor={`${section}-billing`}>{label}</label>
                      </div>
                      <div className="usage-plan-fields">
                        <div className="field">
                          <span className="field-label" aria-hidden="true">
                            Billing
                          </span>
                          <select
                            id={`${section}-billing`}
                            className="input"
                            value={entry.billing}
                            onChange={(e) => {
                              const billing = e.target.value;
                              setPlanField(provider, {
                                billing:
                                  billing === 'subscription' ||
                                  billing === 'api' ||
                                  billing === 'free'
                                    ? billing
                                    : '',
                                ...(billing === 'subscription'
                                  ? {}
                                  : { name: '', amount: '' }),
                              });
                            }}
                          >
                            <option value="">Not set</option>
                            <option value="subscription">Monthly plan</option>
                            <option value="api">Pay per use</option>
                            <option value="free">Free / local</option>
                          </select>
                        </div>
                        {entry.billing === 'subscription' && (
                          <>
                            <div className="field">
                              <label className="field-label" htmlFor={`${section}-name`}>
                                Plan name (optional)
                              </label>
                              <input
                                id={`${section}-name`}
                                className="input"
                                list={`${section}-names`}
                                value={entry.name}
                                placeholder={suggestions[0]}
                                onChange={(e) =>
                                  setPlanField(provider, { name: e.target.value })
                                }
                              />
                              <datalist id={`${section}-names`}>
                                {suggestions.map((name) => (
                                  <option key={name} value={name} />
                                ))}
                              </datalist>
                            </div>
                            <div className="field field-narrow">
                              <label
                                className="field-label"
                                htmlFor={`${section}-amount`}
                              >
                                You pay per month (USD)
                              </label>
                              <input
                                id={`${section}-amount`}
                                className="input"
                                type="number"
                                min={0}
                                max={MAX_PLAN_MONTHLY_USD}
                                step="any"
                                value={entry.amount}
                                onChange={(e) =>
                                  setPlanField(provider, { amount: e.target.value })
                                }
                              />
                            </div>
                          </>
                        )}
                      </div>
                      {entry.billing === 'api' && (
                        <p className="field-hint usage-plan-note">
                          The cost is what the AI reports for each attempt.
                          {provider === 'codex'
                            ? ' Codex does not report a dollar figure, so its cost stays unknown.'
                            : ''}
                        </p>
                      )}
                    </div>
                  );
                })}
                <div className="usage-plan-share">
                  <div className="field field-narrow">
                    <label className="field-label" htmlFor="usage-share">
                      Orchevia&apos;s share (%)
                    </label>
                    <input
                      id="usage-share"
                      className="input"
                      type="number"
                      min={0}
                      max={100}
                      step="any"
                      value={share}
                      placeholder="100"
                      onChange={(e) => {
                        setSettingsSaved(false);
                        setShare(e.target.value);
                      }}
                    />
                  </div>
                  <p className="field-hint usage-plan-note">
                    How much of your plans you use through Orchevia. Empty: all of it, on
                    days when Orchevia used the plan. If you also work with these AIs
                    outside Orchevia, enter less.
                  </p>
                </div>
                <FormError error={planValidation.error} />
                <div className="usage-plan-actions">
                  <button
                    className="btn btn-primary"
                    onClick={() => planValidation.attempt(savePlans)}
                    disabled={!settingsDirty || saving}
                  >
                    {saving ? 'Saving…' : 'Save plans'}
                  </button>
                  {settingsDirty && (
                    <span className="field-hint" role="status">
                      Unsaved changes.
                    </span>
                  )}
                  {settingsSaved && !settingsDirty && (
                    <span className="field-hint" role="status">
                      Plans saved.
                    </span>
                  )}
                </div>
              </fieldset>
            </section>
          </EditOnly>
        )}
        {part === 'costs' && (
          <section aria-label="What a budget is enough for">
            <h2>What a budget is enough for</h2>
            <details className="field-hint usage-about">
              <summary>How does this work?</summary>
              <p>
                Choose one workflow and one model at the top. Orchevia looks at what their
                past AI attempts cost, and says how many of them a budget is roughly
                enough for. It is an estimate from your own runs: it stops nothing, and it
                says nothing about the limits of your plan.
              </p>
            </details>
            <div className="usage-form-grid">
              <div className="field field-narrow">
                <label className="field-label" htmlFor="usage-target">
                  Budget in USD
                </label>
                <input
                  id="usage-target"
                  className="input"
                  type="number"
                  min={0.000001}
                  step="any"
                  value={target}
                  placeholder="e.g. 5"
                  onChange={(e) => setTarget(e.target.value)}
                />
              </div>
            </div>
            {estimate === undefined ? (
              <p className="field-hint" role="status">
                Choose one workflow and one model above that worked at least 3 times and
                reported a value. There is not enough to compare yet.
              </p>
            ) : (
              <p className="field-hint">
                From {formatCount(estimate.samples)} past attempts with a known cost: most
                of them cost {formatUsd(estimate.low)} to {formatUsd(estimate.high)}.
                {target.trim() !== '' &&
                Number.isFinite(targetNum) &&
                targetNum > 0 &&
                estimate.low > 0 &&
                estimate.high > 0 &&
                Number.isFinite(targetNum / estimate.low) &&
                Number.isFinite(targetNum / estimate.high) ? (
                  <>
                    {' '}
                    {formatUsd(targetNum)} is enough for about{' '}
                    {formatCount(Math.floor(targetNum / estimate.high))} to{' '}
                    {formatCount(Math.ceil(targetNum / estimate.low))} of them.
                  </>
                ) : null}
              </p>
            )}
          </section>
        )}
        {part === 'costs' && !loading && counted === chosen && (
          <p className="field-hint">
            Looked up at{' '}
            {new Date().toLocaleTimeString(locale(), {
              hour: '2-digit',
              minute: '2-digit',
            })}
            , from {formatCount(summary.runsScanned)}{' '}
            {summary.runsScanned === 1 ? 'run' : 'runs'}.
          </p>
        )}
      </div>
    </>
  );
}
