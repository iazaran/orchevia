import { projectScope } from './memory';
import { hasFullAccess, referencedVariables, usesBrowser } from './agents';
import type { AgentProfile } from './agents';
import {
  commandPublishes,
  isPublicationStep,
  resolveRunInputs,
  validateMotif,
  type Workflow,
} from './workflow';
import { errorMessage } from './errors';
import { isFullPath } from './paths';
import {
  checkCron,
  nextRun,
  validTimezone,
  weeklyTimes,
  WEEKDAYS,
  type WeekdayDto,
} from './schedule-times';
import { formatTime } from './time';
import {
  branchProblem,
  labelProblem,
  patternProblem,
  safeEventValue,
  safeValue,
} from './watch';
/**
 * Automation types (TypeScript mirror of `orchevia-core` schedule/notify/trust).
 */

export type MissedPolicy = 'skip' | 'runOnce';

export type ScheduleKind =
  | { kind: 'oneTime'; at: string }
  | { kind: 'interval'; everySecs: number }
  | { kind: 'daily'; hour: number; minute: number }
  /** One day. Several days are a cron, see `weeklyKind`. */
  | { kind: 'weekly'; weekday: WeekdayDto; hour: number; minute: number }
  | { kind: 'cron'; expr: string };

export { WEEKDAYS, type WeekdayDto };

export interface Schedule {
  id: string;
  name: string;
  workflowId: string;
  /** Only explicit overrides. Omitted fields follow the workflow defaults. */
  inputs?: Record<string, string>;
  kind: ScheduleKind;
  timezone: string;
  enabled: boolean;
  trusted: boolean;
  /**
   * What the person was shown and approved. The workflows that the steps run
   * may do no more than this (`nestedTrustError`).
   */
  approvedRisks?: RiskCategory[];
  missedPolicy: MissedPolicy;
  lastRunAt?: string | undefined;
  nextRunAt?: string | undefined;
  lastStatus?: string | undefined;
  /** A due slot held back by the run limit; it still runs when capacity frees. */
  deferredSlot?: string | undefined;
}

export type WatcherKind =
  | 'reviewRequested'
  | 'prUpdated'
  | 'feedback'
  | 'checksFailed'
  | 'newIssue'
  | 'folderChanged';

/** What starts the run, as the editor and the card name it. */
export const WATCHER_KINDS: Record<WatcherKind, string> = {
  reviewRequested: 'GitHub review requested',
  prUpdated: 'GitHub PR updated',
  feedback: 'Check / review feedback',
  checksFailed: 'GitHub checks failed',
  newIssue: 'New GitHub issue',
  folderChanged: 'New or changed files in a folder',
};

/** Mirrors `WatcherKind::records_first`: the first check only records what is
 * already there. */
export function recordsFirst(kind: WatcherKind): boolean {
  return kind === 'checksFailed' || kind === 'newIssue' || kind === 'folderChanged';
}

/** Mirrors `WatcherKind::min_interval_secs`: GitHub limits how often it
 * answers, a local folder does not. */
export function minWatcherInterval(kind: WatcherKind): number {
  return kind === 'folderChanged' ? 30 : 300;
}

export interface Watcher {
  id: string;
  name: string;
  workflowId: string;
  /** Only explicit overrides. Omitted fields follow the workflow defaults. */
  inputs?: Record<string, string>;
  kind: WatcherKind;
  /** The repository, or the folder a `folderChanged` watcher looks through. */
  repoDir: string;
  prNumber?: number | undefined;
  /** `checksFailed`: the branch to follow; without it, your own open PRs. */
  branch?: string | undefined;
  /** `newIssue`: only issues with this label. */
  label?: string | undefined;
  /** `folderChanged`: file name patterns such as `*.pdf, *.docx`. */
  pattern?: string | undefined;
  enabled: boolean;
  /** As on a schedule. */
  approvedRisks?: RiskCategory[];
  checkIntervalSecs: number;
  lastHeadSha?: string | undefined;
  lastCheckedAt?: string | undefined;
  lastResult?: string | undefined;
}

/** The trigger owns all these fields. Undefined values arrive with the event,
 * so the editor can skip just those checks until dispatch. */
export function automationTriggerInputs(
  workflow: Workflow,
  automation: Schedule | Watcher,
): Record<string, string | undefined> {
  if (!('repoDir' in automation)) {
    return {
      automationId: automation.id,
      automationKind: 'schedule',
      automationTrigger: 'scheduled',
    };
  }
  const { kind } = automation;
  const trigger: Record<string, string | undefined> = {
    automationId: automation.id,
    automationKind: 'watcher',
    automationTrigger: 'watcher',
    watcherKind: kind.charAt(0).toUpperCase() + kind.slice(1),
    repoDir: automation.repoDir,
  };
  switch (kind) {
    case 'checksFailed':
      trigger.branch = automation.branch?.trim() || undefined;
      if (trigger.branch === undefined) {
        trigger.prNumber = undefined;
        trigger.prHeadSha = undefined;
      }
      trigger.headSha = undefined;
      trigger.failedCount = undefined;
      break;
    case 'newIssue':
      trigger.issueNumber = undefined;
      trigger.issueUrl = undefined;
      break;
    case 'folderChanged':
      if (workflowConsumesInput(workflow, 'filePath')) trigger.filePath = undefined;
      else trigger.filePaths = undefined;
      break;
    case 'reviewRequested':
    case 'prUpdated':
    case 'feedback':
      if (kind === 'reviewRequested' && !workflowConsumesPrNumber(workflow)) {
        trigger.prNumbers = undefined;
        trigger.prHeadShas = undefined;
        break;
      }
      trigger.prNumber =
        kind === 'reviewRequested' ? undefined : automation.prNumber?.toString();
      trigger.prHeadSha = undefined;
      if (kind === 'feedback') trigger.feedbackCount = undefined;
      break;
  }
  return trigger;
}

/** Mirror the core's enable/dispatch checks without persisting resolved defaults. */
export function resolveAutomationInputs(
  workflow: Workflow,
  automation: Schedule | Watcher,
  event?: 'manual' | Record<string, string>,
): Record<string, string> {
  const trigger = automationTriggerInputs(workflow, automation);
  if (event === 'manual' && !('repoDir' in automation))
    trigger.automationTrigger = 'manual';
  const supplied: Record<string, string> = {};
  const pending = new Set<string>();
  for (const [name, value] of Object.entries(trigger)) {
    if (value !== undefined) supplied[name] = value;
    else if (event === undefined || event === 'manual') pending.add(name);
    else {
      const fromEvent = event[name];
      if (fromEvent === undefined)
        throw new Error('Watcher scope changed during dispatch.');
      if (
        'repoDir' in automation &&
        recordsFirst(automation.kind) &&
        !safeEventValue(name, fromEvent)
      )
        throw new Error(
          `The ${name} value has characters that are not safe in a workflow.`,
        );
      supplied[name] = fromEvent;
    }
  }
  const declared = (workflow.inputs ?? []).filter((field) => !pending.has(field.name));
  const names = new Set(declared.map((field) => field.name));
  const overrides = Object.fromEntries(
    Object.entries(automation.inputs ?? {}).filter(([name]) => names.has(name)),
  );
  try {
    const values = resolveRunInputs(declared, { ...overrides, ...supplied });
    validateMotif(workflow, values);
    return values;
  } catch (error) {
    throw new Error(
      `${errorMessage(error)} Edit the automation or update the workflow.`,
      { cause: error },
    );
  }
}

export interface Notification {
  id: number;
  kind: string;
  title: string;
  body: string;
  runId?: string | undefined;
  createdAt: string;
  read: boolean;
}

export interface NotificationPrefs {
  onApproval: boolean;
  onFailure: boolean;
  onActionableFindings: boolean;
  onScheduledSuccess: boolean;
  onFeedbackNeedsAction: boolean;
}

export type RiskCategory =
  | 'readOnly'
  | 'localWrite'
  | 'repositoryMutation'
  | 'remoteWrite'
  | 'externalTool'
  | 'fullAccessAgent'
  | 'browserAgent'
  | 'webAccess'
  | 'sendMessages';

export const RISK_LABELS: Record<RiskCategory, string> = {
  readOnly: 'Read repository',
  localWrite: 'Modify local files',
  repositoryMutation: 'Create commits / branches',
  remoteWrite: 'Publish, push or send data to a service',
  externalTool: 'Invoke external tools (AI CLI / MCP)',
  fullAccessAgent: 'Run AI CLI with full access (permission checks bypassed)',
  browserAgent: 'Use your browser and its signed-in sites',
  webAccess: 'Contact web addresses',
  sendMessages: 'Send messages through your services',
};

const RISK_ORDER: RiskCategory[] = [
  'readOnly',
  'localWrite',
  'repositoryMutation',
  'remoteWrite',
  'externalTool',
  'fullAccessAgent',
  'browserAgent',
  'webAccess',
  'sendMessages',
];

/**
 * Mirror of Rust `trust::workflow_risks_with_profiles`: the node mix plus
 * Agent nodes whose profile bypasses every permission check or uses the
 * browser (a role-only node counts every profile with that role). `below` are
 * the workflows its steps run (`nestedBelow`), which count as its own.
 */
export function workflowRisks(
  workflow: Workflow,
  profiles: AgentProfile[],
  below: Iterable<Workflow> = [],
): RiskCategory[] {
  const risks = new Set<RiskCategory>(['readOnly']);
  for (const node of [workflow, ...below].flatMap((w) => w.nodes)) {
    const config = node.config;
    // Marked by the person, or by the workflow's author.
    if (node.type !== 'workflow' && config.publishes === true && isPublicationStep(node))
      risks.add('remoteWrite');
    switch (node.type) {
      case 'command':
        risks.add('localWrite');
        if (commandPublishes(config.executable ?? '', config.args ?? []))
          risks.add('remoteWrite');
        break;
      case 'agent': {
        risks.add('localWrite');
        risks.add('externalTool');
        const id = (config.agentProfileId ?? '').trim();
        const candidates = profiles.filter((p) =>
          id !== ''
            ? p.id === id
            : config.agentRole !== undefined && p.role === config.agentRole,
        );
        if (candidates.some(hasFullAccess)) risks.add('fullAccessAgent');
        if (candidates.some(usesBrowser)) risks.add('browserAgent');
        break;
      }
      case 'mcp':
      case 'ticket':
        risks.add('externalTool');
        break;
      case 'http':
        risks.add('webAccess');
        // Whether feedback is asked before it changes nothing here.
        if ((config.http?.method ?? 'get') !== 'get') risks.add('remoteWrite');
        break;
      case 'message':
        risks.add('sendMessages');
        break;
      case 'git':
        if (
          [
            'branchCreate',
            'checkout',
            'stage',
            'commit',
            'worktreeAdd',
            'worktreeRemove',
          ].includes(config.gitOp?.op ?? '')
        )
          risks.add('repositoryMutation');
        break;
      case 'github':
        if (
          ['createPr', 'postComment', 'commentIssue', 'runWorkflow'].includes(
            config.githubOp?.op ?? '',
          )
        )
          risks.add('remoteWrite');
        break;
      default:
        break;
    }
  }
  return RISK_ORDER.filter((risk) => risks.has(risk));
}

/** Mirror of Rust `trust::may_enable_schedule`: the message, or `null` when allowed. */
export function scheduleTrustError(
  workflow: Workflow,
  profiles: AgentProfile[],
  trusted: boolean,
  below: Iterable<Workflow> = [],
): string | null {
  const labels = workflowRisks(workflow, profiles, below)
    .filter((risk) => risk !== 'readOnly')
    .map((risk) => RISK_LABELS[risk]);
  if (labels.length === 0 || trusted) return null;
  return `Schedule needs explicit trust for: ${labels.join(', ')}. Review the workflow, then opt in.`;
}

/**
 * Mirror of Rust `trust::may_run_nested`: the workflows below can change later
 * in their own editor. What they can do now and was not approved stops the
 * automation until it is reviewed.
 */
export function nestedTrustError(
  below: Iterable<Workflow>,
  profiles: AgentProfile[],
  approved: readonly RiskCategory[],
): string | null {
  const risks = new Set([...below].flatMap((w) => workflowRisks(w, profiles)));
  const added = RISK_ORDER.filter(
    (risk) => risk !== 'readOnly' && risks.has(risk) && !approved.includes(risk),
  );
  if (added.length === 0) return null;
  return `The workflows its steps run can now also do this: ${added.map((risk) => RISK_LABELS[risk]).join(', ')}. Open the automation, review it and save it again.`;
}

export interface ReviewFinding {
  severity: string;
  category: string;
  title: string;
  explanation: string;
  file?: string | undefined;
  lineStart?: number | undefined;
  lineEnd?: number | undefined;
  confidence?: string | undefined;
  source: string;
  suggestedFix?: string | undefined;
  fingerprint: string;
}

export type FindingState = 'fixed' | 'stillOpen' | 'new' | 'reintroduced';

export interface FindingHistory {
  id: string;
  state: FindingState;
  occurrences: { resultId: number; visit: number; finding: ReviewFinding }[];
  previousSeverity?: string;
}

export interface GroupedFinding {
  finding: ReviewFinding;
  sources: string[];
  resultIds?: number[];
  history?: FindingHistory[];
}

export function newScheduleId(prefix: string): string {
  const rand = Math.random().toString(36).slice(2, 8);
  return `${prefix}-${Date.now().toString(36)}${rand}`;
}

export function describeScheduleKind(kind: ScheduleKind): string {
  const weekly = weeklyTimes(kind);
  if (weekly !== undefined) {
    const { days, hour, minute } = weekly;
    const names =
      days.length === 7
        ? 'every day'
        : days.join() === 'mon,tue,wed,thu,fri'
          ? 'weekdays'
          : days.join(', ');
    return `${names} ${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`;
  }
  switch (kind.kind) {
    case 'oneTime':
      return `once at ${formatTime(kind.at)}`;
    case 'interval':
      return `every ${String(kind.everySecs)}s`;
    case 'daily':
      return `daily ${String(kind.hour).padStart(2, '0')}:${String(kind.minute).padStart(2, '0')}`;
    case 'cron':
      return `cron ${kind.expr}`;
    case 'weekly':
      return '';
  }
}

/** Value for an `<input type="datetime-local">`: the instant in local time. */
export function toLocalInputValue(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  const pad = (n: number): string => String(n).padStart(2, '0');
  return `${String(date.getFullYear())}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/** Parse a `datetime-local` value as local time; `null` when empty or invalid. */
export function fromLocalInputValue(value: string): string | null {
  if (value.trim() === '') return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

function validClock(hour: number, minute: number): boolean {
  return (
    Number.isInteger(hour) &&
    Number.isInteger(minute) &&
    hour >= 0 &&
    hour <= 23 &&
    minute >= 0 &&
    minute <= 59
  );
}

/** Mirrors `Schedule::validate` (same messages), so the browser mock refuses
 * what the desktop app refuses. */
export function validateSchedule(schedule: Schedule): string[] {
  const errors: string[] = [];
  if (schedule.id.trim() === '') errors.push('Schedule id must not be empty.');
  if (schedule.name.trim() === '') errors.push('Schedule name must not be empty.');
  if (schedule.workflowId.trim() === '') errors.push('Schedule needs a workflow.');
  if (!validTimezone(schedule.timezone))
    errors.push(
      "Timezone must be 'utc', 'local', '±HH:MM', or a name such as 'Europe/Brussels'.",
    );
  const kind = schedule.kind;
  switch (kind.kind) {
    case 'oneTime':
      break;
    case 'interval':
      if (
        !Number.isInteger(kind.everySecs) ||
        kind.everySecs < 60 ||
        kind.everySecs > 2592000
      )
        errors.push('Interval must be 60 s – 30 days.');
      break;
    case 'daily':
      if (!validClock(kind.hour, kind.minute))
        errors.push('Daily time must be a valid HH:MM.');
      break;
    case 'weekly':
      if (!validClock(kind.hour, kind.minute))
        errors.push('Weekly time must be a valid HH:MM.');
      break;
    case 'cron':
      try {
        checkCron(kind.expr);
      } catch (err) {
        errors.push(`Invalid cron: ${err instanceof Error ? err.message : String(err)}`);
      }
      break;
  }
  return errors;
}

/** Mirrors `Schedule::one_time_completed`: a one-time schedule that ran at or
 * after its time. */
export function oneTimeCompleted(schedule: Schedule): boolean {
  if (schedule.kind.kind !== 'oneTime' || schedule.lastRunAt === undefined) return false;
  return Date.parse(schedule.lastRunAt) >= Date.parse(schedule.kind.at);
}

/** Mirrors `Schedule::one_time_spent`: why a one-time schedule cannot be
 * turned on as it is (already ran at its time, or its time passed more than
 * 15 minutes ago with the Skip policy); `null` otherwise. */
export function oneTimeSpent(
  schedule: Schedule,
  now: number = Date.now(),
): string | null {
  if (schedule.kind.kind !== 'oneTime') return null;
  const at = Date.parse(schedule.kind.at);
  if (Number.isNaN(at)) return null;
  if (oneTimeCompleted(schedule))
    return 'This one-time schedule already ran. Pick a new time to run it again.';
  if (schedule.missedPolicy === 'skip' && now - at > 15 * 60 * 1000)
    return "This one-time schedule's time has passed. Pick a new time.";
  return null;
}

function sameKind(a: ScheduleKind, b: ScheduleKind): boolean {
  switch (a.kind) {
    case 'oneTime':
      return b.kind === 'oneTime' && Date.parse(a.at) === Date.parse(b.at);
    case 'interval':
      return b.kind === 'interval' && a.everySecs === b.everySecs;
    case 'daily':
      return b.kind === 'daily' && a.hour === b.hour && a.minute === b.minute;
    case 'weekly':
      return (
        b.kind === 'weekly' &&
        a.weekday === b.weekday &&
        a.hour === b.hour &&
        a.minute === b.minute
      );
    case 'cron':
      return b.kind === 'cron' && a.expr === b.expr;
  }
}

/** Mirrors `Schedule::prepare_save`: run bookkeeping comes from the stored
 * copy; the slot is kept only while the schedule stays enabled with the same
 * timing, and otherwise computed from `now`. */
export function prepareScheduleSave(
  schedule: Schedule,
  previous?: Schedule,
  now: Date = new Date(),
): Schedule {
  const next: Schedule = { ...schedule };
  delete next.nextRunAt;
  delete next.deferredSlot;
  if (previous !== undefined) {
    delete next.lastRunAt;
    delete next.lastStatus;
    if (previous.lastRunAt !== undefined) next.lastRunAt = previous.lastRunAt;
    if (previous.lastStatus !== undefined) next.lastStatus = previous.lastStatus;
    const keep =
      schedule.enabled &&
      previous.enabled &&
      schedule.timezone === previous.timezone &&
      sameKind(schedule.kind, previous.kind);
    if (keep && previous.nextRunAt !== undefined) next.nextRunAt = previous.nextRunAt;
    if (keep && previous.deferredSlot !== undefined)
      next.deferredSlot = previous.deferredSlot;
  }
  if (next.enabled && next.nextRunAt === undefined) {
    const slot = nextRun(next.kind, next.timezone, now);
    if (slot !== undefined) next.nextRunAt = slot.toISOString();
  }
  return next;
}

/** Next eligible check; the scheduler may run it on its next wake/tick. */
export function watcherNextCheck(watcher: Watcher): string | undefined {
  if (!watcher.enabled || watcher.lastCheckedAt === undefined) return undefined;
  const last = Date.parse(watcher.lastCheckedAt);
  if (!Number.isFinite(last)) return undefined;
  const every = Math.max(minWatcherInterval(watcher.kind), watcher.checkIntervalSecs);
  return new Date(last + every * 1000).toISOString();
}

/** Mirrors `Watcher::validate` (same messages, same order). */
export function validateWatcher(watcher: Watcher): string[] {
  const errors: string[] = [];
  const folder = watcher.kind === 'folderChanged';
  if (watcher.id.trim() === '') errors.push('Watcher id must not be empty.');
  if (watcher.name.trim() === '') errors.push('Watcher name must not be empty.');
  if (watcher.workflowId.trim() === '') errors.push('Watcher needs a workflow.');
  if (watcher.repoDir.trim() === '')
    errors.push(
      folder
        ? 'Watcher needs a folder to watch.'
        : 'Watcher needs a repository directory.',
    );
  else if (folder && !isFullPath(watcher.repoDir))
    errors.push('The folder to watch must be a full path.');
  else if (folder && !safeValue(watcher.repoDir))
    errors.push(
      'The folder path has characters that are not safe in a workflow, such as quotes or $.',
    );
  if (
    watcher.prNumber !== undefined &&
    (!Number.isInteger(watcher.prNumber) || watcher.prNumber <= 0)
  )
    errors.push('PR number must be above 0.');
  if (
    !Number.isInteger(watcher.checkIntervalSecs) ||
    watcher.checkIntervalSecs < minWatcherInterval(watcher.kind) ||
    watcher.checkIntervalSecs > 2592000
  )
    errors.push(
      folder
        ? 'Watcher interval must be 30 s to 30 days.'
        : 'Watcher interval must be 300 s to 30 days (be kind to the API).',
    );
  const detail = (
    value: string | undefined,
    check: (text: string) => string | null,
  ): void => {
    const text = value?.trim() ?? '';
    const problem = text === '' ? null : check(text);
    if (problem !== null) errors.push(problem);
  };
  if (watcher.kind === 'checksFailed') detail(watcher.branch, branchProblem);
  if (watcher.kind === 'newIssue') detail(watcher.label, labelProblem);
  if (folder) detail(watcher.pattern, patternProblem);
  if (
    (watcher.kind === 'prUpdated' || watcher.kind === 'feedback') &&
    watcher.prNumber === undefined
  )
    errors.push('PR-scoped watchers need a PR number.');
  return errors;
}

/** Mirrors `Watcher::normalize`: only the details this kind uses, without
 * stray spaces. */
export function normalizeWatcher(watcher: Watcher): Watcher {
  const { branch, label, pattern, prNumber, ...rest } = watcher;
  const { kind } = watcher;
  // Its files go into commands, where `\` is more than part of a name.
  if (kind === 'folderChanged' && /^(?:[A-Za-z]:|\\)\\/.test(rest.repoDir))
    rest.repoDir = rest.repoDir.replaceAll('\\', '/');
  const keep = (value: string | undefined, used: boolean): string | undefined =>
    (used && value?.trim()) || undefined;
  const kept = {
    branch: keep(branch, kind === 'checksFailed'),
    label: keep(label, kind === 'newIssue'),
    pattern: keep(pattern, kind === 'folderChanged'),
    prNumber: recordsFirst(kind) ? undefined : prNumber,
  };
  return {
    ...rest,
    ...(kept.prNumber !== undefined ? { prNumber: kept.prNumber } : {}),
    ...(kept.branch !== undefined ? { branch: kept.branch } : {}),
    ...(kept.label !== undefined ? { label: kept.label } : {}),
    ...(kept.pattern !== undefined ? { pattern: kept.pattern } : {}),
  };
}

export function prepareWatcherSave(watcher: Watcher, previous?: Watcher): Watcher {
  const next = normalizeWatcher(watcher);
  if (previous !== undefined) {
    if (
      next.repoDir === previous.repoDir &&
      next.workflowId === previous.workflowId &&
      next.kind === previous.kind &&
      next.prNumber === previous.prNumber &&
      next.branch === previous.branch &&
      next.label === previous.label &&
      next.pattern === previous.pattern
    ) {
      next.lastHeadSha = previous.lastHeadSha;
      next.lastCheckedAt = previous.lastCheckedAt;
      next.lastResult = previous.lastResult;
      if (watcher.enabled && !previous.enabled) {
        delete next.lastCheckedAt;
        next.lastResult = 'waiting: first check after enabling';
      }
    } else {
      delete next.lastHeadSha;
      delete next.lastCheckedAt;
      delete next.lastResult;
    }
  }
  return next;
}

function readsVariable(value: unknown, name: string): boolean {
  if (typeof value === 'string') return referencedVariables(value).includes(name);
  if (Array.isArray(value)) return value.some((item) => readsVariable(item, name));
  if (typeof value === 'object' && value !== null)
    return Object.values(value).some((item) => readsVariable(item, name));
  return false;
}

export function workflowConsumesPrNumber(workflow: Workflow): boolean {
  return workflowConsumesInput(workflow, 'prNumber');
}

/** Mirrors `workflow_consumes_input`: a step reads `{{input.<input>}}`. */
export function workflowConsumesInput(workflow: Workflow, input: string): boolean {
  const variable = `input.${input}`;
  const start = workflow.nodes.find((node) => node.type === 'start');
  const pending = start === undefined ? [] : [start.id];
  const reachable = new Set<string>();
  while (pending.length > 0) {
    const current = pending.pop();
    if (current === undefined || reachable.has(current)) continue;
    reachable.add(current);
    for (const edge of workflow.edges)
      if (edge.source === current) pending.push(edge.target);
  }
  return workflow.nodes.some((node) => {
    if (!reachable.has(node.id)) return false;
    const config = node.config;
    const op = config.githubOp;
    if (
      input === 'prNumber' &&
      node.type === 'github' &&
      op !== undefined &&
      'number' in op &&
      op.number === 0 &&
      ['prDetails', 'prFiles', 'prChecks', 'postComment'].includes(op.op)
    )
      return true;
    switch (node.type) {
      case 'condition':
        return (
          config.condition?.clauses.some((clause) => clause.left === variable) === true
        );
      case 'command':
        return readsVariable(config.args, variable);
      case 'agent':
        return readsVariable(config.prompt, variable);
      case 'approval':
        return readsVariable(config.message, variable);
      case 'mcp':
        return readsVariable(config.mcpArgs, variable);
      case 'ticket':
        return readsVariable(config.ticketKey, variable);
      case 'message':
        return (
          readsVariable(config.message, variable) ||
          readsVariable(config.subject, variable)
        );
      case 'http':
        return readsVariable(config.http, variable);
      case 'data':
        return readsVariable(config.data, variable);
      case 'workflow':
        return (
          readsVariable(config.workflowInputs, variable) ||
          readsVariable(config.forEach, variable)
        );
      case 'git':
        return config.gitOp?.op !== 'stage' && readsVariable(config.gitOp, variable);
      case 'github':
        return op?.op !== 'listPrs' && readsVariable(op, variable);
      default:
        return false;
    }
  });
}

/** Browser mock mirrors declared directory checks; native resolves Git roots and symlinks. */
export function validateWatcherScope(
  workflow: Workflow,
  watcher: Watcher,
  profiles: AgentProfile[],
  below: readonly Workflow[] = [],
): string[] {
  // A folder of files is not a repository.
  if (watcher.kind === 'folderChanged') return [];
  const expected = projectScope(watcher.repoDir);
  const nodes = [workflow, ...below].flatMap((w) =>
    w.nodes.map((node) => ({ node, defaults: w.defaults })),
  );
  for (const { node, defaults } of nodes) {
    const explicit = node.config.workingDir?.trim() || undefined;
    const fallback = defaults?.repoDir?.trim() || undefined;
    let directory: string | undefined;
    if (node.type === 'git' || node.type === 'github' || node.type === 'command')
      directory = explicit ?? fallback;
    else if (node.type === 'agent') {
      const profile = profiles.find(
        (profile) => profile.id === node.config.agentProfileId,
      );
      if (profile?.workingDirMode === 'node') directory = explicit;
      else if (profile?.workingDirMode === 'profile') directory = profile.workingDir;
    }
    if (directory !== undefined && projectScope(directory) !== expected)
      return [
        `Watcher repository does not match workflow node '${node.id}'. Set its working directory (or applicable workflow/profile default) to the watched repository.`,
      ];
    if (directory === undefined && (node.type === 'git' || node.type === 'github'))
      return [
        `Workflow node '${node.id}' needs a repository directory matching the watcher; input.repoDir does not override directories.`,
      ];
  }
  return [];
}
