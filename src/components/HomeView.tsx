import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { entryWords, locale, shown, t } from '../lib/language';
import { useAppStore } from '../store';
import { HelpMark } from './HelpMark';
import { WorkspaceShortcut } from './ConnectedWorkspace';
import { AssistantsOffer } from './AssistantsOffer';
import { Icon, type IconName } from './Icon';
import { formatRelative, formatTime } from '../lib/time';
import { windowSystem } from '../lib/system';
import { TOUCH, useMedia } from '../lib/use-media';
import {
  TEMPLATE_DOMAINS,
  templateDomain,
  type TemplateDomain,
} from '../lib/template-domains';
import { getBackend, lookAgain, mayEdit, mayRefresh, mayRun } from '../lib/backend';
import { doTask, opensFiles, taskAgent, toldAbout, whatChanged } from '../lib/do-once';
import { errorMessage } from '../lib/errors';
import { showStarted } from '../lib/go-on';
import { heldBy, isNestedRun } from '../lib/nested';
import { isPractice } from '../lib/run-controls';
import { runProgress, stepsDone, type RunProgress } from '../lib/run-report';
import { statusWords, stepsText } from '../lib/run-status';
import {
  activityByDay,
  attentionItems,
  DASHBOARD_DAYS,
  formatSpan,
  localDayStart,
  mergeActiveRuns,
  unfinished,
  workflowHighlights,
  runPriority,
  monthToDateFilter,
  upcomingAutomations,
  weekDelta,
  weekStats,
  type ActivityDay,
  type AttentionItem,
  type RunStamp,
} from '../lib/dashboard';
import { chatName } from '../lib/chats';
import {
  estimatePlanCost,
  formatUsd,
  parsePlanShare,
  parsePlans,
  type PlanCost,
  type UsageSummary,
} from '../lib/usage';
import { shortcutsOf } from '../lib/home-shortcuts';
import {
  NODE_KIND_META,
  SAMPLE_ID,
  type StoredRun,
  type Workflow,
} from '../lib/workflow';
import { LiveBadge } from './LiveBadge';
import { FittingActions, SimilarStarts } from './SimilarStarts';
import { ChooseTaskAgent, TaskAgentLine } from './TaskAgent';
import {
  PERSONAL_SETTING,
  WORK_ROLES,
  parsePersonalProfile,
  recommendFor,
  type PersonalProfile,
} from '../lib/personal';
import { setupQuestionsLeft } from '../lib/onboarding';
import { exampleTasks, firstTasks } from '../lib/role-examples';
import { readLocal, writeLocal } from '../lib/storage';
import { useSimple } from '../lib/ui-mode';
import { openBuilder } from './BuildWithAi';
import { CloseButton } from './CloseButton';
import { confirmDialog } from './ConfirmDialog';
import { ShortcutButton, useChosenShortcuts } from './HomeShortcuts';
import { TIME_BACK_DAYS } from '../lib/time-back';
import { AdvisorCard, useAdvisorCard } from './AdvisorCard';
import { RepeatedWork } from './RepeatedWork';
import { LookoutCards } from './LookoutCards';
import { ModelEndsOnHome } from './ModelEnds';
import { checkExampleFiles, TaskFiles } from './TaskFiles';
import { WorkflowReliability } from './WorkflowReliability';
import { TimeBack } from './TimeBack';
import { ExampleWindow, TryExampleOffer } from './TryExample';
import { WhatsNew } from './WhatsNew';
import { madeFrom } from '../lib/your-words';

const DOMAIN_ICON: Record<TemplateDomain, IconName> = {
  everyday: 'clock',
  software: 'code',
  business: 'briefcase',
  content: 'file',
  research: 'search',
  media: 'image',
  data: 'gauge',
  start: 'play',
  other: 'templates',
};

function greeting(now: Date): string {
  const hour = now.getHours();
  if (hour < 5) return 'Working late';
  if (hour < 12) return 'Good morning';
  if (hour < 18) return 'Good afternoon';
  return 'Good evening';
}

/** At most this many live runs get a progress card. */
const LIVE_LIMIT = 3;
/** Workflows on Home. Those that the person keeps there all stay. */
const HOME_WORKFLOWS = 6;

/** `late`: the last look got no answer, so this is from an earlier one. */
type LiveProgress = RunProgress & { late?: boolean };

/** Each running run's progress, read again while it runs. */
function useLiveProgress(runIds: string[]): Record<string, LiveProgress> {
  const [progress, setProgress] = useState<Record<string, LiveProgress>>({});
  // A run's workflow snapshot never changes: read it once per run.
  const snapshots = useRef(new Map<string, Workflow>());
  const key = runIds.join('|');
  useEffect(() => {
    // Nothing runs: keep the last reading; the cards look up only live runs.
    if (key === '') return;
    let alive = true;
    let busy = false;
    let refreshed = 0;
    const ids = key.split('|');
    const load = async (): Promise<void> => {
      // One reading at a time, and none while the window is out of view.
      if (busy || !mayRefresh(refreshed)) return;
      busy = true;
      refreshed = Date.now();
      const backend = getBackend();
      const entries = await Promise.all(
        ids.map(async (id) => {
          try {
            const [workflow, results] = await Promise.all([
              snapshots.current.get(id) ??
                backend.getRunWorkflow(id).then((snapshot) => {
                  if (snapshot !== null) snapshots.current.set(id, snapshot);
                  return snapshot;
                }),
              backend.getRunResults(id),
            ]);
            return workflow === null
              ? null
              : ([id, runProgress(workflow, results)] as const);
          } catch {
            return null;
          }
        }),
      );
      busy = false;
      if (!alive) return;
      // A computer that does not answer in time says nothing about the progress.
      setProgress((before) => {
        const next: Record<string, LiveProgress> = {};
        ids.forEach((id, at) => {
          const now = entries[at]?.[1];
          const known = before[id];
          if (now !== undefined) next[id] = now;
          else if (known !== undefined) next[id] = { ...known, late: true };
        });
        return next;
      });
    };
    void load();
    const stop = lookAgain(() => void load(), 3000);
    return () => {
      alive = false;
      stop();
    };
  }, [key]);
  return progress;
}

/**
 * Every run of the last 30 days (status and times only), read again when
 * the recent list changes: the figures count the whole window, not the
 * store's capped list. Null until the first answer; 'error' if it failed.
 */
function useRunStamps(
  refreshKey: string,
  setNow: (now: number) => void,
): {
  stamps: RunStamp[] | 'error' | null;
  updating: boolean;
  refresh: () => Promise<{ stamps: RunStamp[]; now: number } | null>;
} {
  const [read, setRead] = useState<{ key: string; stamps: RunStamp[] | 'error' } | null>(
    null,
  );
  const request = useRef<symbol | null>(null);
  const refresh = useCallback(async () => {
    const turn = Symbol();
    request.current = turn;
    // The first day starts at local midnight, including across a DST change.
    const since = new Date(localDayStart(Date.now(), TIME_BACK_DAYS - 1));
    const stamps = await getBackend()
      .runStamps(since.toISOString())
      .catch(() => 'error' as const);
    if (turn !== request.current) return null;
    setRead({ key: refreshKey, stamps });
    if (stamps === 'error') return null;
    // A run can start and finish between ticks of the Home clock.
    const now = Date.now();
    setNow(now);
    return { stamps, now };
  }, [refreshKey, setNow]);
  useEffect(() => {
    void refresh();
    return () => {
      request.current = null;
    };
  }, [refresh]);
  return { stamps: read?.stamps ?? null, updating: read?.key !== refreshKey, refresh };
}

interface MonthUsage {
  summary: UsageSummary;
  cost: PlanCost;
  /** True when a plan is entered for at least one provider. */
  hasPlans: boolean;
}

/** This UTC month's agent work and its estimated cost on the user's plans. */
function useMonthUsage(refreshKey: string): MonthUsage | 'error' | null {
  const [state, setState] = useState<MonthUsage | 'error' | null>(null);
  useEffect(() => {
    let alive = true;
    const load = async (): Promise<void> => {
      try {
        const backend = getBackend();
        const [summary, plansRaw, shareRaw] = await Promise.all([
          backend.usageSummary({
            ...monthToDateFilter(Date.now()),
            timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
          }),
          backend.getSetting('usage.plans').catch(() => null),
          backend.getSetting('usage.planShare').catch(() => null),
        ]);
        const plans = parsePlans(plansRaw);
        if (!alive) return;
        setState({
          summary,
          cost: estimatePlanCost(summary.providerDays, plans, parsePlanShare(shareRaw)),
          hasPlans: Object.keys(plans).length > 0,
        });
      } catch {
        if (alive) setState('error');
      }
    };
    void load();
    return () => {
      alive = false;
    };
  }, [refreshKey]);
  return state;
}

function formatCompact(value: number): string {
  return new Intl.NumberFormat(locale(), {
    notation: 'compact',
    maximumFractionDigits: 1,
  }).format(value);
}

function runDuration(run: StoredRun, now: number): string | null {
  const started = Date.parse(run.startedAt);
  const ended = run.finishedAt === undefined ? now : Date.parse(run.finishedAt);
  if (!Number.isFinite(started) || !Number.isFinite(ended)) return null;
  return formatSpan(Math.max(0, ended - started));
}

// Project the vertical canvas onto a wide card, keeping branches visible.
function WorkflowPreview({ workflow }: { workflow: Workflow }): React.JSX.Element | null {
  const { nodes, edges } = workflow;
  if (!nodes.length) return null;
  const project = (axis: 'x' | 'y', span: number) => {
    const values = nodes.map((node) => node.position[axis]);
    const min = Math.min(...values);
    const range = Math.max(...values) - min;
    return (value: number) =>
      12 + (range === 0 ? span / 2 : ((value - min) / range) * span);
  };
  const across = project('y', 212);
  const down = project('x', 44);
  const points = new Map(
    nodes.map(({ id, type, position }) => [
      id,
      { x: across(position.y), y: down(position.x), type },
    ]),
  );
  return (
    <svg className="home-preview" viewBox="0 0 236 68" aria-hidden="true">
      {edges.map(({ id, source, target }) => {
        const a = points.get(source);
        const b = points.get(target);
        if (!a || !b) return null;
        const mid = (a.x + b.x) / 2;
        return (
          <path
            key={id}
            d={['M', a.x, a.y, 'C', mid, a.y, mid, b.y, b.x, b.y].join(' ')}
          />
        );
      })}
      {[...points].map(([id, { x, y, type }]) => (
        <g
          key={id}
          transform={`translate(${String(x)},${String(y)})`}
          color={NODE_KIND_META[type].accent}
        >
          <rect x="-9" y="-9" width="18" height="18" rx="5" />
          <text>
            {type === 'agent'
              ? '✦'
              : type === 'approval'
                ? 'Ⅱ'
                : type === 'condition'
                  ? '◆'
                  : type === 'end'
                    ? '■'
                    : '●'}
          </text>
        </g>
      ))}
    </svg>
  );
}

/** Seven tiny bars: runs per day this week. */
function Sparkline({ days }: { days: ActivityDay[] }): React.JSX.Element {
  const totals = days.map((d) => d.succeeded + d.failed + d.other);
  const max = Math.max(1, ...totals);
  return (
    <span className="home-spark" aria-hidden="true">
      {totals.map((total, index) => (
        <span
          key={days[index]?.day ?? index}
          style={{ height: `${String(Math.max(8, (100 * total) / max))}%` }}
          className={total === 0 ? 'empty' : undefined}
        />
      ))}
    </span>
  );
}

function Ring({ percent }: { percent: number }): React.JSX.Element {
  const radius = 15.5;
  const length = 2 * Math.PI * radius;
  return (
    <svg className="home-ring" viewBox="0 0 40 40" aria-hidden="true">
      <circle cx="20" cy="20" r={radius} className="home-ring-track" />
      <circle
        cx="20"
        cy="20"
        r={radius}
        className="home-ring-value"
        strokeDasharray={`${String((length * percent) / 100)} ${String(length)}`}
      />
    </svg>
  );
}

function ActivityChart({ days }: { days: ActivityDay[] }): React.JSX.Element {
  const max = Math.max(1, ...days.map((d) => d.succeeded + d.failed + d.other));
  const sum = (key: 'succeeded' | 'failed' | 'other'): number =>
    days.reduce((total, day) => total + day[key], 0);
  const succeeded = sum('succeeded');
  const failed = sum('failed');
  const other = sum('other');
  const lastIndex = days.length - 1;
  return (
    <>
      <div
        className="home-chart"
        role="img"
        aria-label={`Runs per day over the last ${String(days.length)} days: ${String(succeeded)} succeeded, ${String(failed)} failed, ${String(other)} other.`}
      >
        {days.map((day, index) => {
          const total = day.succeeded + day.failed + day.other;
          const date = new Date(`${day.day}T12:00:00`);
          const label =
            index === lastIndex
              ? 'Today'
              : date.toLocaleDateString(locale(), { weekday: 'narrow' });
          return (
            <div
              key={day.day}
              className={`home-chart-col${index === lastIndex ? ' today' : ''}`}
              title={`${date.toLocaleDateString(locale(), { weekday: 'long', month: 'short', day: 'numeric' })}: ${String(total)} run${total === 1 ? '' : 's'} (${String(day.succeeded)} succeeded, ${String(day.failed)} failed${day.other > 0 ? `, ${String(day.other)} other` : ''})`}
            >
              <div
                className="home-chart-bar"
                style={{ height: `${String((100 * total) / max)}%` }}
              >
                {day.failed > 0 && (
                  <span className="seg failed" style={{ flexGrow: day.failed }} />
                )}
                {day.other > 0 && (
                  <span className="seg other" style={{ flexGrow: day.other }} />
                )}
                {day.succeeded > 0 && (
                  <span className="seg succeeded" style={{ flexGrow: day.succeeded }} />
                )}
              </div>
              <span className="home-chart-label" aria-hidden="true">
                {label}
              </span>
            </div>
          );
        })}
      </div>
      <table className="sr-only">
        <caption>Runs per day over the last {days.length} days</caption>
        <thead>
          <tr>
            <th scope="col">Day</th>
            <th scope="col">Succeeded</th>
            <th scope="col">Failed</th>
            <th scope="col">Other</th>
          </tr>
        </thead>
        <tbody>
          {days.map((day) => (
            <tr key={day.day}>
              <th scope="row">
                {new Date(`${day.day}T12:00:00`).toLocaleDateString(locale(), {
                  weekday: 'long',
                  month: 'short',
                  day: 'numeric',
                })}
              </th>
              <td>{day.succeeded}</td>
              <td>{day.failed}</td>
              <td>{day.other}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <ul className="home-legend" aria-hidden="true">
        <li>
          <span className="dot succeeded" /> {succeeded} succeeded
        </li>
        <li>
          <span className="dot failed" /> {failed} failed
        </li>
        {other > 0 && (
          <li>
            <span className="dot other" /> {other} other
          </li>
        )}
      </ul>
    </>
  );
}

/**
 * Home: describe what you want done, see what is running and what needs you,
 * this week's activity and this month's usage, then start from a kind of work
 * or get back to your workflows.
 */
const FOR_YOU_DISMISSED = 'orchevia.forYou.dismissed.v1';

/**
 * What the person told setup about their work, read again whenever the
 * setup wizard or the first task closes: undefined while reading, null when
 * nothing is saved.
 * `questionsLeft` says that the person did not go through setup yet.
 */
function usePersonalProfile(): {
  personal: PersonalProfile | null | undefined;
  questionsLeft: boolean;
} {
  const asking = useAppStore((s) => s.wizardOpen || s.firstResultOpen);
  const [questionsLeft, setQuestionsLeft] = useState(false);
  const [profile, setProfile] = useState<PersonalProfile | null | undefined>(undefined);
  useEffect(() => {
    if (asking) return;
    let alive = true;
    getBackend()
      .getSetting(PERSONAL_SETTING)
      .then((raw) => {
        if (alive) setProfile(parsePersonalProfile(raw));
      })
      .catch(() => {
        if (alive) setProfile(null);
      });
    setupQuestionsLeft()
      .then((left) => {
        if (alive) setQuestionsLeft(left);
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [asking]);
  return { personal: profile, questionsLeft };
}

/**
 * "For you": ideas the person's own AI builds into workflows and ready-made
 * workflows that fit their work; before setup knows their work, an offer to
 * tell it.
 */
function ForYou({
  profile,
  onDraft,
}: {
  profile: PersonalProfile | null | undefined;
  onDraft: (goal: string) => void;
}): React.JSX.Element | null {
  const workflows = useAppStore((s) => s.workflows);
  const builtinTemplates = useAppStore((s) => s.builtinTemplates);
  const setView = useAppStore((s) => s.setView);
  const setWizardOpen = useAppStore((s) => s.setWizardOpen);
  const setTemplateDomain = useAppStore((s) => s.setTemplateDomain);
  const setTemplateQuery = useAppStore((s) => s.setTemplateQuery);
  const [dismissed, setDismissed] = useState(() => readLocal(FOR_YOU_DISMISSED) === '1');
  if (profile === undefined) return null;
  if (profile === null || profile.roles.length + profile.tasks.length === 0) {
    if (dismissed) return null;
    return (
      <section
        className="home-card home-for-you is-offer has-dismiss"
        aria-labelledby="home-for-you-title"
      >
        <CloseButton
          variant="card"
          label="Dismiss personal setup"
          onClose={() => {
            writeLocal(FOR_YOU_DISMISSED, '1');
            setDismissed(true);
          }}
        />
        <div className="home-for-you-offer">
          <span className="home-for-you-icon" aria-hidden="true">
            <Icon name="sparkle" />
          </span>
          <div>
            <h2 id="home-for-you-title" className="section-title">
              Make Orchevia yours
            </h2>
            <p className="field-hint">
              Say what you do for work, whatever it is. You get AI helpers and workflows
              that fit, in about three minutes.
            </p>
          </div>
          <button
            className="btn btn-primary"
            onClick={() => {
              setWizardOpen(true);
            }}
          >
            Personalize
          </button>
        </div>
      </section>
    );
  }
  const recs = recommendFor(profile);
  const ideas = (profile.ideas.length > 0 ? profile.ideas : recs.ideas).slice(0, 4);
  const ready = recs.templates
    .map((id) => builtinTemplates.find((t) => t.id === id))
    .filter(
      (t): t is NonNullable<typeof t> =>
        t !== undefined && madeFrom(t, workflows) === undefined,
    )
    .slice(0, 4);
  const kinds = profile.roles
    .map((id) => WORK_ROLES.find((r) => r.id === id)?.label)
    .filter((label): label is string => label !== undefined);
  return (
    <section className="home-card home-for-you" aria-labelledby="home-for-you-title">
      <div className="home-card-head">
        <h2 id="home-for-you-title" className="section-title">
          For you{kinds.length > 0 ? ` · ${kinds.join(', ')}` : ''}
        </h2>
        <button
          className="btn btn-ghost"
          onClick={() => {
            setWizardOpen(true);
          }}
        >
          Change
        </button>
      </div>
      {ideas.length > 0 && (
        <ul className="home-ideas" aria-label="Ideas your AI can build">
          {ideas.map((idea) => (
            <li key={idea}>
              <Icon name="wand" size={16} />
              <span>{idea}</span>
              <button
                className="btn"
                aria-label={`Build: ${idea}`}
                onClick={() => {
                  onDraft(idea);
                }}
              >
                Build
              </button>
            </li>
          ))}
        </ul>
      )}
      {ready.length > 0 && (
        <div className="home-for-you-ready">
          <span className="field-hint">Ready to add:</span>
          {ready.map((template) => (
            <button
              key={template.id}
              type="button"
              className="filter-chip"
              onClick={() => {
                setTemplateDomain('all');
                setTemplateQuery(template.name);
                setView('templates');
              }}
            >
              {shown(template.name)}
            </button>
          ))}
        </div>
      )}
      <p className="field-hint home-for-you-note">
        Build asks your own AI to draft the workflow (about five minutes); you review it
        before anything runs.
      </p>
    </section>
  );
}

/** "in 5 min". A start whose time has come is not "3 min ago". */
const whenDue = (at: string, now: number): string =>
  Date.parse(at) <= now ? 'due now' : formatRelative(at, now);

export function HomeView(): React.JSX.Element {
  const advisor = useAdvisorCard();
  const workflows = useAppStore((s) => s.workflows);
  const runs = useAppStore((s) => s.runs);
  const activeRuns = useAppStore((s) => s.activeRuns);
  const profiles = useAppStore((s) => s.profiles);
  const schedules = useAppStore((s) => s.schedules);
  const watchers = useAppStore((s) => s.watchers);
  const notifications = useAppStore((s) => s.notifications);
  const builtinTemplates = useAppStore((s) => s.builtinTemplates);
  const setView = useAppStore((s) => s.setView);
  const selectWorkflow = useAppStore((s) => s.selectWorkflow);
  const openRunInRuns = useAppStore((s) => s.openRunInRuns);
  const pushUiNotice = useAppStore((s) => s.pushUiNotice);
  const setTemplateDomain = useAppStore((s) => s.setTemplateDomain);
  const setTemplateQuery = useAppStore((s) => s.setTemplateQuery);
  const setPendingIntent = useAppStore((s) => s.setPendingIntent);
  const setWizardOpen = useAppStore((s) => s.setWizardOpen);
  const setConnectAiOpen = useAppStore((s) => s.setConnectAiOpen);
  const firstResultOpen = useAppStore((s) => s.firstResultOpen);
  const { personal, questionsLeft } = usePersonalProfile();
  const simple = useSimple();
  const [moreExamples, setMoreExamples] = useState(false);
  const [exampleOpen, setExampleOpen] = useState(false);
  // On a phone the kinds of work are one long column.
  const narrow = useMedia('(max-width: 720px)');
  const showAllExamples = !simple || moreExamples;
  const { chosen, toggle } = useChosenShortcuts();
  const goalInput = useRef<HTMLTextAreaElement>(null);
  const goal = useAppStore((s) => s.homeTask);
  const setGoal = useAppStore((s) => s.setHomeTask);
  const doing = useAppStore((s) => s.startingTask);
  // Who does a task, and the question for it, which can go on with a task.
  const [agentId, setAgentId] = useState<string | null>(null);
  const [asking, setAsking] = useState<{
    task: string | null;
    files: readonly string[];
  } | null>(null);
  useEffect(() => {
    let alive = true;
    taskAgent()
      .then((id) => {
        if (alive) setAgentId(id);
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [profiles]);
  const agent = profiles.find((one) => one.id === agentId);
  const [now, setNow] = useState(() => Date.now());
  // The recent list plus older runs that still work or wait.
  const touch = useMedia(TOUCH);
  const runsCurrent = useAppStore((s) => s.runsCurrent);
  // Something that is not known yet can still run or wait.
  const unsure = useAppStore((s) => !s.runsCurrent || s.activeRunsLate);
  const inboxLate = useAppStore((s) => s.notificationsLate);
  const chats = useAppStore((s) => s.chats);
  const setOpenChat = useAppStore((s) => s.setOpenChat);
  const automationsCurrent = useAppStore((s) => s.automationsCurrent);
  const connection = useAppStore((s) => s.pairedConnection);
  const current = useMemo(() => {
    if (!runsCurrent) return runs.filter((run) => !unfinished(run));
    return mergeActiveRuns(runs, activeRuns);
  }, [runs, activeRuns, runsCurrent]);
  // A run counts once, with the runs its steps start.
  const running = current.filter((r) => r.status === 'running' && !isNestedRun(r));
  const live = running.length > 0;
  // The app refreshes runs every 5 s; this clock decides "today" and "the
  // last 7 days", and ticks every second while something runs so its elapsed
  // time moves.
  useEffect(() => {
    const tick = setInterval(
      () => {
        setNow(Date.now());
      },
      live ? 1000 : 10_000,
    );
    return () => {
      clearInterval(tick);
    };
  }, [live]);
  // Schedules move their next slot once it runs: read them again while Home
  // is in view, so Up next never shows a spent slot for long.
  useEffect(
    () =>
      lookAgain(
        () =>
          void useAppStore
            .getState()
            .refreshAutomations()
            .catch(() => undefined),
        30_000,
      ),
    [],
  );

  const workflowNames = useMemo(
    () => new Map(workflows.map((w) => [w.id, w.name])),
    [workflows],
  );
  const nameOf = (run: StoredRun): string =>
    workflowNames.get(run.workflowId) ?? run.execution?.file?.name ?? run.workflowId;
  const reportName = useMemo(() => {
    // File runs can exist without a matching library entry.
    const known = new Map(workflowNames);
    for (const run of runs) {
      const file = run.execution?.file;
      if (file && !known.has(run.workflowId)) known.set(run.workflowId, file.name);
    }
    return (id: string): string => known.get(id) ?? id;
  }, [workflowNames, runs]);
  const liveRuns = running.slice(0, LIVE_LIMIT);
  const progress = useLiveProgress(liveRuns.map((r) => r.id));
  const waiting = current.filter((r) => r.status === 'paused' && heldBy(r) === null);
  const attention = attentionItems(
    current,
    runsCurrent ? notifications : notifications.filter((n) => !n.runId),
    now,
    4,
    chats,
  );
  const moreNotices = attention.rest.filter((item) => item.kind === 'notice').length;
  const moreChats = attention.rest.filter((item) => item.kind === 'chat').length;
  const moreRuns = attention.rest.length - moreNotices - moreChats;
  // A run starting, pausing or finishing changes this key, and so does a new
  // UTC month: the figures and this month's usage are read again then.
  const runsKey =
    String(runsCurrent) + current.map((run) => `${run.id}:${run.status}`).join('|');
  const monthKey = new Date(now).toISOString().slice(0, 7);
  const [retry, setRetry] = useState(0);
  const { stamps, updating, refresh } = useRunStamps(
    JSON.stringify([runsKey, retry, localDayStart(now, 0), connection?.online, unsure]),
    setNow,
  );
  // Until the window arrives (or if it cannot be read) count what is listed.
  const counted = useMemo(
    () =>
      Array.isArray(stamps)
        ? stamps.filter((stamp) => !stamp.unreadable && !stamp.practice)
        : runs.filter((run) => !isNestedRun(run) && !isPractice(run)),
    [stamps, runs],
  );
  const stats = weekStats(counted, now);
  const delta = weekDelta(stats);
  const activity = useMemo(
    () => activityByDay(counted, now, DASHBOARD_DAYS),
    [counted, now],
  );
  const upcoming = automationsCurrent
    ? upcomingAutomations(schedules, watchers, workflows)
    : [];
  // Agent steps record usage while their run still runs: read it again each
  // minute then.
  const liveMinute = live ? String(Math.floor(now / 60_000)) : '';
  const usage = useMonthUsage(`${runsKey}#${monthKey}#${liveMinute}`);
  const highlights = useMemo(
    () => workflowHighlights(runsCurrent ? current : runs),
    [current, runs, runsCurrent],
  );
  const priority = (id: string): number => runPriority(highlights.get(id)?.run);
  const shortcuts = shortcutsOf({
    workflows,
    stamps: counted,
    chosen,
    startsByItself: new Set(
      [...schedules, ...watchers]
        .filter((one) => one.enabled)
        .map((one) => one.workflowId),
    ),
    now,
    most: HOME_WORKFLOWS,
  });
  const kept = shortcuts.filter((one) => one.isChosen).map((one) => one.workflow);
  /** Why it is here, for what the person often starts by hand. */
  const often = new Map(
    shortcuts.flatMap(({ workflow, isChosen, why }) =>
      isChosen ? [] : [[workflow.id, why] as const],
    ),
  );
  // First what the person keeps there, then what runs, what they often start and
  // what changed last.
  const shownWorkflows = [
    ...kept,
    ...workflows
      .filter(({ id }) => !kept.some((one) => one.id === id))
      .sort(
        (a, b) =>
          priority(b.id) - priority(a.id) ||
          Number(often.has(b.id)) - Number(often.has(a.id)) ||
          b.updatedAt.localeCompare(a.updatedAt),
      ),
  ].slice(0, Math.max(HOME_WORKFLOWS, kept.length));
  // Setup saves its answers even when it is skipped, then without any work.
  // The first task asks for the work only. The other questions stay open.
  const neverSetUp =
    questionsLeft && (personal === null || (personal?.roles.length ?? 0) > 0);
  const steps: {
    done: boolean;
    label: string;
    hint: string;
    actionLabel?: string;
    action: () => void;
  }[] = [
    {
      done: profiles.length > 0,
      label: 'Connect an AI',
      hint: 'Use the plan you have for Claude, ChatGPT or Gemini, a key, or a model on your own computer.',
      action: () => {
        setConnectAiOpen(true);
      },
    },
    {
      done: runs.length > 0,
      label: 'Run your first workflow',
      ...(neverSetUp
        ? {
            hint: 'See one with made-up invoices first. It needs no AI and no account.',
            actionLabel: 'Try an example',
            action: () => {
              setExampleOpen(true);
            },
          }
        : {
            hint: 'It needs no AI: it runs one small command and asks for your yes.',
            actionLabel: 'Try First Workflow',
            action: () => {
              setTemplateQuery('First Workflow');
              setTemplateDomain('start');
              setView('templates');
            },
          }),
    },
    {
      done: schedules.length + watchers.length > 0,
      label: 'Let something start by itself',
      hint: 'Every morning, or when a mail, a file or a page is new.',
      action: () => {
        setView('automations');
      },
    },
  ];
  const nextStep = steps.find((s) => !s.done);
  const setupLeft = steps.filter((s) => !s.done).length;
  const setupDone = steps.length - setupLeft;
  const setupOpen = mayEdit() && setupLeft > 0;
  /** Somebody who starts sees the other ways to begin in one place. */
  const begins = setupOpen && runs.length < 10;
  const knowsNoWork =
    personal == null || personal.roles.length + personal.tasks.length === 0;

  const ready = simple ? firstTasks(personal ?? null).slice(0, 3) : [];
  const examples = [
    ...ready,
    ...(showAllExamples
      ? exampleTasks(personal)
          .filter(([label]) => !ready.some((one) => one.label === label))
          .map(([label, task]) => ({
            label,
            task: shown(task),
            instruction: shown(task),
          }))
      : []),
  ];
  const showExample = (task: string, instruction: string): void => {
    const show = (): void => {
      // An example can contain an entire made-up letter or invoice. Never
      // use that as the contents of a real file.
      const example = useAppStore.getState().homeFiles.length ? instruction : task;
      setGoal(example, example === instruction ? null : instruction);
      const box = goalInput.current;
      box?.focus();
      // What the person pastes goes behind it.
      requestAnimationFrame(() => box?.setSelectionRange(example.length, example.length));
    };
    const own = goal.trim();
    if (
      own === '' ||
      firstTasks(personal ?? null).some(({ task }) => task.trim() === own) ||
      exampleTasks(personal).some(([, text]) => shown(text).trim() === own)
    )
      show();
    else
      void confirmDialog({
        title: 'Replace your text with the example?',
        message: `You have not sent this yet: “${own.length > 200 ? `${own.slice(0, 200)}…` : own}”`,
        confirmLabel: 'Replace it',
        cancelLabel: 'Keep it',
      }).then((yes) => {
        if (yes) show();
      });
  };
  /** An AI builds the steps for the task in the box. The text and the files stay
   * here until the workflow exists. */
  const draftTask = (): void => {
    if (checkExampleFiles()) return;
    // Only the names: the workflow asks for the files when it starts.
    const names = useAppStore
      .getState()
      .homeFiles.slice(0, 5)
      .map((path) => path.split(/[\\/]/).at(-1) ?? '')
      .join(', ');
    const homeNote =
      names === ''
        ? ''
        : `\n\n${t('It works with files such as {0}, which it asks for at the start.', [names])}`;
    // Without a text, the window helps to find the words.
    setPendingIntent({
      kind: 'generate',
      goal: `${goal.trim()}${homeNote}`.trimStart(),
      homeNote,
    });
    setView('workflows');
  };
  /** One AI does it now. A task that comes back is kept on the page of its run. */
  const doNow = (chosen?: {
    id: string;
    told: string;
    task: string;
    files: readonly string[];
  }): void => {
    const seen = useAppStore.getState();
    // The task and its files belong together, also when the box has another
    // task by now.
    const task = chosen?.task ?? goal;
    const files = chosen?.files ?? seen.homeFiles;
    const isInBox = (): boolean => {
      const { homeTask, homeFiles } = useAppStore.getState();
      return (
        homeTask === task &&
        homeFiles.length === files.length &&
        homeFiles.every((path, index) => path === files[index])
      );
    };
    if (seen.startingTask || task.trim() === '') return;
    if (!chosen && checkExampleFiles()) return;
    useAppStore.setState({ startingTask: true });
    // Only the AI that the person sees starts, as it is now.
    const told =
      chosen?.told ??
      (agent && toldAbout(agent, seen.agentPermissionDefault, seen.agentAbilities));
    void (async () => {
      try {
        const by = chosen?.id ?? (await taskAgent());
        // Without its settings of this moment, nothing starts.
        const { profiles: all, ...may } = await useAppStore.getState().agentsNow();
        if (by === null) {
          if (all.length > 0) {
            setAsking({ task, files });
            return;
          }
          setConnectAiOpen(true);
          return;
        }
        const fresh = all.find((one) => one.id === by);
        if (
          fresh === undefined ||
          toldAbout(fresh, may.agentPermissionDefault, may.agentAbilities) !== told
        ) {
          setAgentId(by);
          const content =
            fresh !== undefined && told != null && by === (chosen?.id ?? agent?.id)
              ? `${fresh.name} just changed: ${whatChanged(told, toldAbout(fresh, may.agentPermissionDefault, may.agentAbilities))}. If that is right, choose Do it now once more.`
              : 'Look below the box who does it now. Then choose Do it now once more.';
          pushUiNotice({ content, text: content, variant: 'info' });
          return;
        }
        if (files.length > 0 && !opensFiles(fresh)) {
          setAgentId(by);
          // The box says so itself while the task is still in it.
          if (!isInBox()) {
            const content = `${fresh.name} cannot open files, so this task did not start: “${task.trim().slice(0, 200)}”`;
            pushUiNotice({ content, text: content, variant: 'info' });
          }
          return;
        }
        const runId = await doTask(task, by, files);
        // The next task can be in the box already.
        if (isInBox()) {
          setGoal('', null);
          useAppStore.setState({ homeFiles: [] });
        }
        await showStarted(runId, () => openRunInRuns(runId));
      } catch (err) {
        const message = errorMessage(err);
        pushUiNotice({ content: message, text: message, variant: 'error' });
      } finally {
        useAppStore.setState({ startingTask: false });
      }
    })();
  };
  /**
   * Show a run in Runs. An Inbox entry it came from is marked read once the
   * run is open (as the Inbox does); a run that is gone says so.
   */
  const openRun = (runId: string, notificationId?: number): void => {
    void (async () => {
      try {
        const opened = await openRunInRuns(runId);
        if (opened && notificationId !== undefined && mayRun()) {
          await getBackend().markNotificationRead(notificationId);
          await useAppStore.getState().refreshNotifications();
        }
      } catch (err) {
        const message = errorMessage(err);
        pushUiNotice({ content: message, text: message, variant: 'error' });
      }
    })();
  };
  const openWorkflow = (id: string, run: boolean): void => {
    selectWorkflow(id);
    if (run) setPendingIntent({ kind: 'run' });
    setView('workflows');
  };
  const openOneOf = (some: readonly StoredRun[]): void => {
    const [only, ...more] = some;
    if (only !== undefined && more.length === 0) openRun(only.id);
    else setView('runs');
  };
  const today = new Date(now);
  const next = connection
    ? upcoming.find((item) => Date.parse(item.at) > now)
    : upcoming[0];

  const pulse: { key: string; tone: string; text: string; open?: () => void }[] = [];
  if (!runsCurrent || (unsure && running.length === 0))
    pulse.push({ key: 'unconfirmed', tone: 'idle', text: 'Run status unavailable' });
  if (running.length > 0)
    pulse.push({
      key: 'running',
      tone: 'running',
      text: `${String(running.length)} running`,
      open: () => openOneOf(running),
    });
  if (waiting.length > 0)
    pulse.push({
      key: 'waiting',
      tone: 'paused',
      text: `${String(waiting.length)} waiting for you`,
      open: () => openOneOf(waiting),
    });
  if (next !== undefined)
    pulse.push({
      key: 'next',
      tone: 'idle',
      text: `${next.kind === 'schedule' ? 'Next run' : 'Next check'}: ${next.name}, ${whenDue(next.at, now)}`,
      open: () => setView('automations'),
    });
  if (!simple && pulse.length === 0)
    pulse.push({ key: 'quiet', tone: 'idle', text: 'Nothing running right now' });

  const attentionRow = (item: AttentionItem): React.JSX.Element => {
    if (item.kind === 'waiting')
      return (
        <li key={`w-${item.run.id}`} className="home-feed-item tone-paused">
          <span className="home-feed-icon" aria-hidden="true">
            <Icon name="clock" size={16} />
          </span>
          <span className="home-feed-text">
            <span className="status-pill status-paused">Waiting</span>
            <strong>{nameOf(item.run)}</strong>
            <span className="field-hint">
              {item.run.execution?.questionsPause !== undefined
                ? 'Has questions for you.'
                : 'Needs your decision to continue.'}
            </span>
          </span>
          <button
            className="btn btn-primary"
            onClick={() => {
              openRun(item.run.id);
            }}
          >
            Review
          </button>
        </li>
      );
    if (item.kind === 'chat') {
      const { chat } = item;
      const why = chat.reason ?? '';
      return (
        <li key={`c-${chat.id}`} className="home-feed-item tone-paused">
          <span className="home-feed-icon" aria-hidden="true">
            <Icon name="chat" size={16} />
          </span>
          <span className="home-feed-text">
            <span className="status-pill status-paused">Waits for an answer</span>
            <strong dir="auto">{chatName(chat)}</strong>
            <span className="field-hint home-feed-body" dir="auto">
              {why === '' ? chat.lastText : entryWords('chat', why)}
            </span>
            <span className="field-hint" title={formatTime(chat.lastAt)}>
              {formatRelative(chat.lastAt, now)}
            </span>
          </span>
          <button
            className="btn btn-primary"
            onClick={() => {
              setOpenChat(chat.id);
              setView('conversations');
            }}
          >
            {mayRun() ? 'Answer' : 'Open'}
          </button>
        </li>
      );
    }
    if (item.kind === 'failed')
      return (
        <li key={`f-${item.run.id}`} className="home-feed-item tone-failed">
          <span className="home-feed-icon" aria-hidden="true">
            <Icon name="alert" size={16} />
          </span>
          <span className="home-feed-text">
            <span className="status-pill status-failed">Failed</span>
            <strong>{nameOf(item.run)}</strong>
            <span
              className="field-hint"
              title={formatTime(item.run.finishedAt ?? item.run.startedAt)}
            >
              {formatRelative(item.run.finishedAt ?? item.run.startedAt, now)}
            </span>
          </span>
          <button
            className="btn"
            onClick={() => {
              openRun(item.run.id);
            }}
          >
            Open
          </button>
        </li>
      );
    const { notification } = item;
    const tone =
      notification.kind === 'approval' || notification.kind.startsWith('feedback')
        ? 'paused'
        : notification.kind === 'failure' ||
            notification.kind.endsWith('-failed') ||
            notification.kind.endsWith('-error') ||
            notification.kind.endsWith('-blocked')
          ? 'failed'
          : 'info';
    const runId = notification.runId;
    return (
      <li key={`n-${String(notification.id)}`} className={`home-feed-item tone-${tone}`}>
        <span className="home-feed-icon" aria-hidden="true">
          <Icon name={tone === 'failed' ? 'alert' : 'inbox'} size={16} />
        </span>
        <span className="home-feed-text">
          <strong dir="auto">{entryWords(notification.kind, notification.title)}</strong>
          <span
            dir="auto"
            className="field-hint home-feed-body"
            title={entryWords(notification.kind, notification.body)}
          >
            {entryWords(notification.kind, notification.body)}
          </span>
          <span className="field-hint" title={formatTime(notification.createdAt)}>
            {formatRelative(notification.createdAt, now)}
          </span>
        </span>
        <button
          className="btn"
          onClick={() => {
            if (runId !== undefined) openRun(runId, notification.id);
            else setView('inbox');
          }}
        >
          {runId !== undefined ? 'Open run' : 'Inbox'}
        </button>
      </li>
    );
  };

  const costTile = ((): { value: string; hint: string } => {
    if (connection?.online === false)
      return { value: '—', hint: 'Reconnect to update usage' };
    if (usage === null) return { value: '…', hint: 'Reading usage' };
    if (usage === 'error') return { value: '—', hint: 'Usage could not be read' };
    if (usage.hasPlans && usage.cost.totalUsd !== null)
      return {
        value: formatUsd(usage.cost.totalUsd),
        hint: usage.cost.complete
          ? 'Estimated on your plans'
          : 'Estimated on your plans, partly known',
      };
    // The API value is what pay-as-you-go would charge, not money spent: it
    // never stands in for a cost.
    return {
      value: '—',
      hint: usage.hasPlans
        ? 'Not known yet for your plans'
        : 'Enter your plans in Usage for an estimate',
    };
  })();

  const usedAi =
    usage !== null && usage !== 'error' && usage.summary.totals.agentAttempts > 0;
  const hasNews =
    unsure || !automationsCurrent || liveRuns.length + upcoming.length + runs.length > 0;
  const needsYou = (
    <section
      className={`home-card${attention.total > 0 ? ' home-attention' : ''}`}
      aria-labelledby="home-attention-title"
    >
      <div className="home-card-head">
        <h2 id="home-attention-title" className="section-title">
          Needs you
        </h2>
        {attention.total > 0 && <span className="home-count">{attention.total}</span>}
      </div>
      {(unsure || inboxLate) && attention.total === 0 ? (
        <p className="field-hint">
          Approvals and other requests will update when the computer responds.
        </p>
      ) : attention.total === 0 ? (
        <div className="home-idle">
          <span className="home-idle-icon ok" aria-hidden="true">
            <Icon name="checkCircle" size={22} />
          </span>
          <div>
            <strong>All clear.</strong>
            <p className="field-hint">
              Approvals, failures and findings land here and in the Inbox.
            </p>
          </div>
        </div>
      ) : (
        <ul className="home-feed">{attention.items.map(attentionRow)}</ul>
      )}
      {attention.rest.length > 0 && (
        <div className="home-more">
          {moreChats > 0 && (
            <button
              type="button"
              className="btn btn-ghost"
              onClick={() => {
                setOpenChat('');
                setView('conversations');
              }}
            >
              {String(moreChats)} more in Conversations{' '}
              <Icon name="arrowRight" size={14} />
            </button>
          )}
          {moreNotices > 0 && (
            <button
              type="button"
              className="btn btn-ghost"
              onClick={() => {
                setView('inbox');
              }}
            >
              {String(moreNotices)} more in the Inbox <Icon name="arrowRight" size={14} />
            </button>
          )}
          {moreRuns > 0 && (
            <button
              type="button"
              className="btn btn-ghost"
              onClick={() => {
                setView('runs');
              }}
            >
              {String(moreRuns)} more in Runs <Icon name="arrowRight" size={14} />
            </button>
          )}
        </div>
      )}
    </section>
  );

  // The sample that Orchevia put there is not work of the person yet.
  const yourWorkflows = (runs.length > 0 ||
    workflows.some(({ id }) => id !== SAMPLE_ID)) && (
    <section aria-labelledby="home-workflows-title">
      <div className="home-card-head">
        <h2 id="home-workflows-title" className="section-title">
          Your workflows
        </h2>
        <div className="topbar-actions">
          {workflows.length > 0 && (
            <button
              type="button"
              className="btn btn-ghost"
              onClick={() => {
                setView('workflows');
              }}
            >
              All workflows ({workflows.length}) <Icon name="arrowRight" size={14} />
            </button>
          )}
          {mayEdit() && (
            <button
              type="button"
              className="btn btn-ghost"
              onClick={() => {
                setPendingIntent({ kind: 'new' });
                setView('workflows');
              }}
            >
              <Icon name="plus" size={14} /> New
            </button>
          )}
        </div>
      </div>
      <ul className="home-workflows">
        {shownWorkflows.map((workflow) => {
          const highlight = highlights.get(workflow.id);
          const last = highlight?.run;
          const stale = !runsCurrent && last !== undefined && unfinished(last);
          return (
            <li
              key={workflow.id}
              className="home-workflow"
              data-status={stale ? undefined : last?.status}
            >
              <button
                type="button"
                className="home-link home-workflow-open"
                title={workflow.name}
                onClick={() => {
                  openWorkflow(workflow.id, false);
                }}
              >
                {!simple && <WorkflowPreview workflow={workflow.definition} />}
                <span className="home-workflow-name" dir="auto">
                  {workflow.name}
                </span>
              </button>
              <ShortcutButton
                id={workflow.id}
                name={workflow.name}
                chosen={chosen}
                onToggle={toggle}
              />
              <span className="field-hint">
                {often.get(workflow.id) ?? stepsText(workflow.definition.nodes)}
                {last === undefined && !often.has(workflow.id) ? ' · never run' : ''}
              </span>
              {last !== undefined && (
                <button
                  type="button"
                  className="home-link home-workflow-last"
                  aria-label={`View run for ${workflow.name} · ${stale ? 'unconfirmed' : statusWords(last.status)}`}
                  onClick={() => openRun(last.id)}
                  title={formatTime(last.startedAt)}
                >
                  <span
                    className={stale ? 'home-dot' : `home-dot status-${last.status}`}
                    aria-hidden="true"
                  />
                  <span className="field-hint" title={formatTime(last.startedAt)}>
                    {stale ? 'Unconfirmed' : statusWords(last.status)} ·{' '}
                    {!stale && runPriority(last) > 0
                      ? (runDuration(last, now) ?? '—')
                      : formatRelative(last.startedAt, now)}
                    {!stale &&
                      highlight &&
                      highlight.activeCount > 1 &&
                      ` +${String(highlight.activeCount - 1)}`}
                  </span>
                  <Icon name="arrowRight" size={13} />
                </button>
              )}
              {mayRun() && (
                <button
                  type="button"
                  className="btn home-workflow-run"
                  aria-label={`Run ${workflow.name}`}
                  onClick={() => {
                    openWorkflow(workflow.id, true);
                  }}
                >
                  <Icon name="play" size={14} /> Run
                </button>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );

  return (
    <>
      <div className="topbar">
        <h1>Home</h1>
        <HelpMark />
        <span className="topbar-sub">Your AI does the work. You stay in charge.</span>
      </div>
      <div className={simple ? 'view home-view home-simple' : 'view home-view'}>
        <WorkspaceShortcut home />
        {asking !== null && (
          <ChooseTaskAgent
            current={agentId}
            starts={asking.task}
            onChosen={(id, told) => {
              setAgentId(id);
              setAsking(null);
              const { task, files } = asking;
              if (task !== null) doNow({ id, told, task, files });
            }}
            onClose={() => setAsking(null)}
          />
        )}
        {exampleOpen && <ExampleWindow onClose={() => setExampleOpen(false)} />}
        {/* A decision of the person holds work up, so it comes before new work. */}
        {waiting.length > 0 && needsYou}
        <section className="home-hero" aria-labelledby="home-goal-title">
          <div className="home-hero-head">
            <div>
              <p className="home-date">
                {today.toLocaleDateString(locale(), {
                  weekday: 'long',
                  month: 'long',
                  day: 'numeric',
                })}
                {' · '}
                <time dateTime={today.toISOString()}>
                  {today.toLocaleTimeString(locale(), {
                    hour: 'numeric',
                    minute: '2-digit',
                  })}
                </time>
              </p>
              <h2 id="home-goal-title">
                {greeting(today)}.{mayEdit() && ' What do you want done?'}
              </h2>
            </div>
            {pulse.length > 0 && (
              <ul className="home-pulse" aria-label="Right now">
                {pulse.map((item) => (
                  <li key={item.key} className={`home-pulse-item tone-${item.tone}`}>
                    {item.open === undefined ? (
                      <>
                        <span className="home-pulse-dot" aria-hidden="true" />
                        {item.text}
                      </>
                    ) : (
                      <button type="button" onClick={item.open}>
                        <span className="home-pulse-dot" aria-hidden="true" />
                        {item.text}
                      </button>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </div>
          {mayEdit() && (
            <>
              <form
                className="home-goal"
                data-help="home-task"
                onSubmit={(event) => {
                  event.preventDefault();
                  doNow();
                }}
              >
                <label className="sr-only" htmlFor="home-goal">
                  Describe what you want done
                </label>
                <textarea
                  id="home-goal"
                  ref={goalInput}
                  className="textarea"
                  rows={2}
                  value={goal}
                  placeholder="Write a friendly answer to a guest who asks for a late check-out…"
                  onChange={(e) => {
                    setGoal(e.target.value);
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
                      e.preventDefault();
                      draftTask();
                    }
                  }}
                />
                <TaskFiles agent={agent} />
                <div className="home-goal-actions">
                  <div className="home-task-choices">
                    <button
                      type="submit"
                      className={simple ? 'choice-card' : 'btn btn-primary'}
                      aria-labelledby={simple ? 'home-once-label' : undefined}
                      aria-describedby={simple ? 'home-once' : undefined}
                      title="Your AI does it once, right away"
                      disabled={goal.trim() === '' || doing}
                    >
                      {simple ? (
                        <>
                          <span className="choice-card-icon">
                            <Icon name="play" />
                          </span>
                          <span className="choice-card-text">
                            <strong id="home-once-label">
                              {doing ? 'Starting…' : 'Do it now'}
                            </strong>
                            <span id="home-once">Ask your AI for one result now.</span>
                          </span>
                        </>
                      ) : doing ? (
                        'Starting…'
                      ) : (
                        'Do it now'
                      )}
                    </button>
                    <button
                      type="button"
                      className={simple ? 'choice-card choice-build' : 'btn btn-build'}
                      aria-labelledby={simple ? 'home-plan-label' : undefined}
                      aria-describedby={simple ? 'home-plan' : undefined}
                      data-help="home-draft"
                      title="Your AI builds the steps, and you check them before anything runs"
                      onClick={draftTask}
                    >
                      {simple ? (
                        <>
                          <span className="choice-card-icon">
                            <Icon name="sparkle" />
                          </span>
                          <span className="choice-card-text">
                            <strong id="home-plan-label">Build with AI</strong>
                            <span id="home-plan">
                              Describe work that comes back. Your AI builds the steps.
                            </span>
                          </span>
                        </>
                      ) : (
                        <>
                          <Icon name="sparkle" size={15} /> Build with AI
                        </>
                      )}
                    </button>
                  </div>
                  <button
                    type="button"
                    className="btn"
                    onClick={() => {
                      setTemplateQuery('');
                      setTemplateDomain('all');
                      setView('templates');
                    }}
                  >
                    Browse templates
                  </button>
                  <button
                    type="button"
                    className="btn"
                    title="Show two answers that you wrote, and Orchevia finds the rule. It needs no AI"
                    onClick={() => useAppStore.getState().setTeachOpen(true)}
                  >
                    Teach by example
                  </button>
                  <button
                    type="button"
                    className="btn"
                    title="What a step can do in Odoo, Excel, Stripe and other apps, without AI"
                    onClick={() => useAppStore.getState().setAppsOpen('')}
                  >
                    <Icon name="plug" size={15} /> Apps
                  </button>
                  {!simple &&
                    (touch ? (
                      <span className="field-hint home-shortcut">
                        Does the work come back? Build with AI, and check the steps before
                        they run.
                      </span>
                    ) : (
                      <span className="field-hint home-shortcut">
                        Does the work come back? Build with AI (
                        <kbd>
                          {windowSystem() === 'macos' ? '⌘' : shown('Ctrl')} +{' '}
                          {shown('Enter')}
                        </kbd>
                        ), and check the steps before they run.
                      </span>
                    ))}
                </div>
                {simple && goal.trim() !== '' && profiles.length === 0 && (
                  <span className="field-hint">
                    Do it now needs an AI. You can connect one next. Your draft stays
                    here.
                  </span>
                )}
                {goal.trim() !== '' && agent !== undefined && (
                  <TaskAgentLine
                    agent={agent}
                    onChange={() => setAsking({ task: null, files: [] })}
                  />
                )}
                <SimilarStarts
                  goal={goal}
                  work={personal?.roles}
                  onOpenWorkflow={(id) => openWorkflow(id, false)}
                />
                {goal.trim() !== '' && <FittingActions goal={goal} />}
              </form>
              <div className="home-examples" role="group" aria-label="Example goals">
                <span className="field-hint">Examples:</span>
                {examples.map(({ label, task, instruction }) => (
                  <button
                    key={label}
                    type="button"
                    className="filter-chip"
                    onClick={() => showExample(task, instruction)}
                  >
                    {label}
                  </button>
                ))}
                {simple && (
                  <button
                    type="button"
                    className="btn btn-ghost"
                    aria-expanded={moreExamples}
                    onClick={() => setMoreExamples(!moreExamples)}
                  >
                    {moreExamples ? 'Fewer examples' : 'More examples'}
                  </button>
                )}
              </div>
            </>
          )}
        </section>

        {waiting.length === 0 && attention.total > 0 && needsYou}
        {mayEdit() && <AssistantsOffer work={personal?.roles ?? []} />}
        {/* The steps further down lead to the same example. */}
        {!firstResultOpen && !(setupOpen && neverSetUp) && <TryExampleOffer />}
        <ModelEndsOnHome now={now} />

        {yourWorkflows}

        {stamps === 'error' && (
          <p className="field-hint" role="status">
            Only recent runs are available. The workflow report needs the full history.{' '}
            <button
              className="btn"
              disabled={updating}
              onClick={() => setRetry(retry + 1)}
            >
              Try again
            </button>
          </p>
        )}
        {runs.length > 0 && (
          <section className="home-stats" aria-label="At a glance">
            <button
              type="button"
              className="home-stat"
              aria-label={`Workflows (${String(workflows.length)}). Open library`}
              onClick={() => {
                setView('workflows');
              }}
            >
              <span className="home-stat-label">Workflows</span>
              <span className="home-stat-row">
                <span className="home-stat-value">{workflows.length}</span>
                <span className="home-stat-icon" aria-hidden="true">
                  <Icon name="workflows" size={20} />
                </span>
              </span>
              <span className="home-stat-hint">Open library →</span>
            </button>
            <button
              type="button"
              className="home-stat"
              onClick={() => {
                setView('runs');
              }}
            >
              <span
                className="home-stat-label"
                title="Saved runs by start time, including today. Practice and child runs stay out."
              >
                Runs, last 7 days
              </span>
              <span className="home-stat-row">
                <span className="home-stat-value">{stats.runs}</span>
                <Sparkline days={activity.slice(-7)} />
              </span>
              <span
                className={`home-stat-hint${delta === null ? '' : ` trend-${delta.trend}`}`}
              >
                {delta?.text ?? 'No runs in the last 14 days'}
              </span>
            </button>
            <button
              type="button"
              className="home-stat"
              onClick={() => {
                setView('runs');
              }}
            >
              <span className="home-stat-label">Success rate</span>
              <span className="home-stat-row">
                <span className="home-stat-value">
                  {stats.successRate === null ? '—' : `${String(stats.successRate)}%`}
                </span>
                {stats.successRate !== null && <Ring percent={stats.successRate} />}
              </span>
              <span className="home-stat-hint">
                {stats.finished === 0
                  ? 'No finished runs in 7 days'
                  : `${String(stats.succeeded)} of ${String(stats.finished)} finished runs`}
              </span>
            </button>
            <TimeBack stamps={counted} now={now} />
            <button
              type="button"
              className="home-stat"
              onClick={() => {
                setView('usage');
              }}
            >
              <span className="home-stat-label">Cost this month</span>
              <span className="home-stat-row">
                <span className="home-stat-value">{costTile.value}</span>
                <span className="home-stat-icon" aria-hidden="true">
                  <Icon name="usage" size={20} />
                </span>
              </span>
              <span className="home-stat-hint">{costTile.hint}</span>
            </button>
          </section>
        )}

        {Array.isArray(stamps) && stamps.length > 0 && (
          <WorkflowReliability
            stamps={stamps}
            now={now}
            workflowName={reportName}
            openRun={openRun}
            refresh={refresh}
            updating={updating || connection?.online === false || unsure}
          />
        )}

        {/* One thing after the other: first something that works. */}
        {mayEdit() && (
          <>
            {advisor.offered && !begins && <AdvisorCard onDismiss={advisor.dismiss} />}
            <RepeatedWork offer={!advisor.offered} />
          </>
        )}
        {setupOpen && (
          <section className="home-card home-setup" aria-labelledby="home-setup-title">
            <div className="home-card-head">
              <h2 id="home-setup-title" className="section-title">
                Get set up · {String(setupDone)} of {String(steps.length)}
              </h2>
              <span
                className="home-meter"
                role="progressbar"
                aria-label="Setup progress"
                aria-valuemin={0}
                aria-valuemax={steps.length}
                aria-valuenow={setupDone}
              >
                <span style={{ width: `${String((100 * setupDone) / steps.length)}%` }} />
              </span>
            </div>
            <ol className="home-steps">
              {steps.map((step, index) => (
                <li key={step.hint} className={step.done ? 'done' : undefined}>
                  <span className="home-step-mark" aria-hidden="true">
                    {step.done ? <Icon name="check" size={13} /> : String(index + 1)}
                  </span>
                  <span>
                    <strong>{shown(step.label)}</strong>
                    {step.done && <span className="sr-only"> (done)</span>}
                    <span className="field-hint"> {step.hint}</span>
                  </span>
                  {!step.done && (
                    <button
                      className={`btn ${step === nextStep ? 'btn-primary' : ''}`.trim()}
                      onClick={step.action}
                    >
                      {step.actionLabel ?? 'Start'}
                    </button>
                  )}
                </li>
              ))}
            </ol>
            {neverSetUp && (
              <div className="home-setup-more">
                <span className="field-hint">
                  {personal === null
                    ? 'Optional: say what you work on and choose permissions, notifications and apps.'
                    : 'Optional: choose permissions, notifications and apps.'}
                </span>
                <button
                  type="button"
                  className="btn btn-ghost"
                  onClick={() => {
                    setWizardOpen(true);
                  }}
                >
                  Answer setup questions
                </button>
              </div>
            )}
          </section>
        )}

        {mayEdit() && (
          <>
            {/* Read after the first screen closes, which marks it as seen. */}
            {!firstResultOpen && <WhatsNew />}
            {/* The steps above ask for the same already. */}
            {!(setupOpen && neverSetUp && knowsNoWork) && (
              <ForYou profile={personal} onDraft={openBuilder} />
            )}
            {begins && <LookoutCards advisor={advisor.offered} />}
          </>
        )}

        {/* Nothing is shown about work that has not begun. */}
        {(hasNews || usedAi || attention.total > 0) && (
          <div className={hasNews ? 'home-grid' : 'home-col'}>
            {hasNews && (
              <div className="home-col">
                {runs.length > 0 && (
                  <section className="home-card" aria-labelledby="home-activity-title">
                    <div className="home-card-head">
                      <h2 id="home-activity-title" className="section-title">
                        Activity · last 14 days
                      </h2>
                      <button
                        type="button"
                        className="btn btn-ghost"
                        onClick={() => {
                          setView('runs');
                        }}
                      >
                        Runs <Icon name="arrowRight" size={14} />
                      </button>
                    </div>
                    <ActivityChart days={activity} />
                  </section>
                )}

                {(!simple || !runsCurrent || liveRuns.length > 0) && (
                  <section className="home-card" aria-labelledby="home-live-title">
                    <div className="home-card-head">
                      <h2 id="home-live-title" className="section-title">
                        {runsCurrent ? 'Running now' : 'Run status'}
                      </h2>
                      {live && <LiveBadge />}
                    </div>
                    {!runsCurrent || (unsure && liveRuns.length === 0) ? (
                      <p className="field-hint">
                        {connection?.online === false
                          ? 'Can’t reach the computer. Recent runs show the last available history.'
                          : 'Waiting for the computer to confirm current runs.'}
                      </p>
                    ) : liveRuns.length === 0 ? (
                      <div className="home-idle">
                        <span className="home-idle-icon" aria-hidden="true">
                          <Icon name="pulse" size={22} />
                        </span>
                        <div>
                          <strong>Nothing is running.</strong>
                          <p className="field-hint">
                            {next === undefined || Date.parse(next.at) <= now
                              ? 'Start a workflow below, or let one start by itself.'
                              : next.kind === 'schedule'
                                ? `${next.name} starts ${formatRelative(next.at, now)}.`
                                : `${next.name} checks again ${formatRelative(next.at, now)}.`}
                          </p>
                        </div>
                      </div>
                    ) : (
                      <ul className="home-live">
                        {liveRuns.map((run) => {
                          const p = progress[run.id];
                          const finished =
                            p === undefined
                              ? 0
                              : p.done + p.failed + p.rejected + p.cancelled + p.skipped;
                          const percent =
                            p === undefined || p.total === 0
                              ? 0
                              : (100 * finished) / p.total;
                          const current = p?.running.join(', ') ?? '';
                          return (
                            <li key={run.id} className="home-live-item">
                              <div className="home-live-top">
                                <span className="home-live-spinner" aria-hidden="true" />
                                <button
                                  type="button"
                                  className="home-link home-live-name"
                                  onClick={() => {
                                    openRun(run.id);
                                  }}
                                >
                                  {nameOf(run)}
                                </button>
                                <span
                                  className="field-hint"
                                  title={formatTime(run.startedAt)}
                                >
                                  {runDuration(run, now) ?? ''}
                                </span>
                              </div>
                              {/* Without a reading yet the bar has no value (indeterminate). */}
                              <div
                                className="home-progress"
                                role="progressbar"
                                aria-label={`${nameOf(run)} progress`}
                                {...(p === undefined
                                  ? {}
                                  : {
                                      'aria-valuemin': 0,
                                      'aria-valuemax': p.total,
                                      'aria-valuenow': finished,
                                      'aria-valuetext': stepsDone(finished, p.total),
                                    })}
                              >
                                <span
                                  style={{ width: `${String(Math.max(4, percent))}%` }}
                                />
                              </div>
                              <span className="field-hint">
                                {p === undefined
                                  ? 'Starting…'
                                  : `${stepsDone(finished, p.total)}${current === '' ? '' : ` · ${current}`}`}
                              </span>
                              {p?.late === true && (
                                <span className="field-hint">
                                  The computer has not answered yet, so this can be from
                                  before.
                                </span>
                              )}
                            </li>
                          );
                        })}
                        {running.length > LIVE_LIMIT && (
                          <li>
                            <button
                              type="button"
                              className="btn btn-ghost"
                              onClick={() => {
                                setView('runs');
                              }}
                            >
                              {String(running.length - LIVE_LIMIT)} more running →
                            </button>
                          </li>
                        )}
                      </ul>
                    )}
                  </section>
                )}

                {(!simple || !automationsCurrent || upcoming.length > 0) && (
                  <section className="home-card" aria-labelledby="home-next-title">
                    <div className="home-card-head">
                      <h2 id="home-next-title" className="section-title">
                        Up next
                      </h2>
                      <button
                        type="button"
                        className="btn btn-ghost"
                        onClick={() => {
                          setView('automations');
                        }}
                      >
                        Automations <Icon name="arrowRight" size={14} />
                      </button>
                    </div>
                    {!automationsCurrent ? (
                      <p className="field-hint">
                        The computer hasn’t confirmed the next run or check yet.
                      </p>
                    ) : upcoming.length === 0 ? (
                      <p className="field-hint">
                        Nothing starts by itself yet. Let a workflow start every morning,
                        or when a mail, a file or a page is new.
                      </p>
                    ) : (
                      <ul className="home-upcoming">
                        {upcoming.map((item) => (
                          <li key={`${item.kind}-${item.id}`}>
                            <span className="home-upcoming-icon" aria-hidden="true">
                              <Icon
                                name={item.kind === 'schedule' ? 'clock' : 'eye'}
                                size={16}
                              />
                            </span>
                            <span className="home-upcoming-text">
                              <strong title={item.name}>{item.name}</strong>
                              <span className="field-hint">
                                {item.kind === 'schedule' ? 'Runs' : 'Watches for'}{' '}
                                {item.workflowName}
                              </span>
                            </span>
                            <span
                              className="home-upcoming-when"
                              title={formatTime(item.at)}
                            >
                              {item.kind === 'watcher' && Date.parse(item.at) > now
                                ? `checks ${whenDue(item.at, now)}`
                                : whenDue(item.at, now)}
                            </span>
                          </li>
                        ))}
                      </ul>
                    )}
                  </section>
                )}

                {(!simple || runs.length > 0) && (
                  <section className="home-card" aria-labelledby="home-runs-title">
                    <div className="home-card-head">
                      <h2 id="home-runs-title" className="section-title">
                        Recent runs
                      </h2>
                      {runs.length > 0 && (
                        <button
                          type="button"
                          className="btn btn-ghost"
                          onClick={() => {
                            setView('runs');
                          }}
                        >
                          All runs <Icon name="arrowRight" size={14} />
                        </button>
                      )}
                    </div>
                    {runs.length === 0 ? (
                      <p className="field-hint">
                        No runs yet. Runs show each step’s output, the files it made and
                        what it cost.
                      </p>
                    ) : (
                      <ul className="home-list">
                        {runs.slice(0, 6).map((run) => (
                          <li key={run.id}>
                            {!runsCurrent && unfinished(run) ? (
                              <span
                                className="status-pill"
                                title={'Last known: ' + statusWords(run.status)}
                              >
                                Unconfirmed
                              </span>
                            ) : (
                              <span className={`status-pill status-${run.status}`}>
                                {statusWords(run.status)}
                              </span>
                            )}
                            <button
                              type="button"
                              className="home-list-name home-link"
                              dir="auto"
                              onClick={() => {
                                openRun(run.id);
                              }}
                            >
                              {nameOf(run)}
                            </button>
                            <span className="field-hint home-list-meta">
                              {runsCurrent || !unfinished(run)
                                ? (runDuration(run, now) ?? '')
                                : ''}
                            </span>
                            <span
                              className="field-hint home-list-when"
                              title={formatTime(run.startedAt)}
                            >
                              {formatRelative(run.startedAt, now)}
                            </span>
                          </li>
                        ))}
                      </ul>
                    )}
                  </section>
                )}
              </div>
            )}
            <div className="home-col">
              {attention.total === 0 && (!simple || unsure || inboxLate) && needsYou}
              <section className="home-card" aria-labelledby="home-usage-title">
                <div className="home-card-head">
                  <h2 id="home-usage-title" className="section-title">
                    Usage this month
                  </h2>
                  <button
                    type="button"
                    className="btn btn-ghost"
                    onClick={() => {
                      setView('usage');
                    }}
                  >
                    Details <Icon name="arrowRight" size={14} />
                  </button>
                </div>
                {connection?.online === false ? (
                  <p className="field-hint">Reconnect the computer to update usage.</p>
                ) : (
                  <HomeUsage usage={usage} />
                )}
              </section>
            </div>
          </div>
        )}

        {mayEdit() && (
          <details className="home-kinds-fold" open={runs.length === 0 && !narrow}>
            <summary>
              <h2 className="section-title">Start from a kind of work</h2>
            </summary>
            <div className="home-kinds">
              {TEMPLATE_DOMAINS.filter((d) => d.id !== 'start').map((domain) => {
                const count = builtinTemplates.filter(
                  (t) => templateDomain(t.category) === domain.id,
                ).length;
                return (
                  <button
                    key={domain.id}
                    type="button"
                    className={`home-kind kind-${domain.id}`}
                    onClick={() => {
                      setTemplateQuery('');
                      setTemplateDomain(domain.id);
                      setView('templates');
                    }}
                  >
                    <span className="home-kind-icon" aria-hidden="true">
                      <Icon name={DOMAIN_ICON[domain.id]} size={20} />
                    </span>
                    <span className="home-kind-label">{domain.label}</span>
                    <span className="home-kind-blurb">{domain.blurb}</span>
                    {count > 0 && (
                      <span className="home-kind-count">
                        {String(count)} template{count === 1 ? '' : 's'} →
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
          </details>
        )}
      </div>
    </>
  );
}

/** Month-to-date usage: the cost estimate, the work behind it, top workflows. */
function HomeUsage({ usage }: { usage: MonthUsage | 'error' | null }): React.JSX.Element {
  if (usage === null) return <p className="field-hint">Reading usage…</p>;
  if (usage === 'error')
    return <p className="field-hint">Usage could not be read. Open Usage & costs.</p>;
  const { summary, cost, hasPlans } = usage;
  const totals = summary.totals;
  if (totals.agentAttempts === 0)
    return (
      <p className="field-hint">
        No AI has worked for you this month yet. What it uses and costs adds up here.
      </p>
    );
  const top = [...summary.byWorkflow]
    .sort((a, b) => b.agentAttempts - a.agentAttempts)
    .slice(0, 3);
  const most = Math.max(1, ...top.map((row) => row.agentAttempts));
  // Attempts that reported any token count (missing counts are never zeros).
  const tokenReports = Math.max(
    totals.coverage.inputTokens,
    totals.coverage.outputTokens,
  );
  return (
    <div className="home-usage">
      <div className="home-usage-figures">
        <div>
          <span className="home-usage-value">
            {hasPlans && cost.totalUsd !== null ? formatUsd(cost.totalUsd) : '—'}
          </span>
          <span className="field-hint">
            {hasPlans
              ? cost.complete
                ? 'Estimated on your plans'
                : 'Estimated, partly known'
              : 'Enter your plans for an estimate'}
          </span>
        </div>
        <div>
          <span className="home-usage-value">
            {totals.reportedUsdAttempts > 0 ? formatUsd(totals.reportedUsd) : '—'}
          </span>
          <span className="field-hint">
            {totals.reportedUsdAttempts === 0
              ? 'API value unknown'
              : totals.reportedUsdAttempts < totals.agentAttempts
                ? `API value, ${String(totals.reportedUsdAttempts)} of ${String(totals.agentAttempts)} known`
                : 'API value'}
          </span>
        </div>
        <div>
          <span className="home-usage-value">{formatCompact(totals.agentAttempts)}</span>
          <span className="field-hint">AI attempts</span>
        </div>
        <div>
          <span className="home-usage-value">
            {tokenReports === 0
              ? '—'
              : formatCompact(totals.inputTokens + totals.outputTokens)}
          </span>
          <span className="field-hint">
            {tokenReports === 0
              ? 'Tokens unknown'
              : tokenReports < totals.agentAttempts
                ? 'Tokens, partly known'
                : 'Tokens'}
          </span>
        </div>
      </div>
      {top.length > 0 && (
        <ul className="home-bars" aria-label="Workflows that used an AI most">
          {top.map((row) => (
            <li key={row.workflowId}>
              <span className="home-bars-name" title={row.workflowName}>
                {row.workflowName}
              </span>
              <span className="home-bars-track" aria-hidden="true">
                <span style={{ width: `${String((100 * row.agentAttempts) / most)}%` }} />
              </span>
              <span className="home-bars-value">{row.agentAttempts}</span>
            </li>
          ))}
        </ul>
      )}
      <p className="field-hint home-usage-note">
        This month so far, for what ran in Orchevia. It cannot see what is left of your
        plan.
      </p>
    </div>
  );
}
