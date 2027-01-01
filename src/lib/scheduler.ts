import {
  appActionChanges,
  appActionSaves,
  appActionTalk,
  MESSAGE_APPS,
} from './business-apps';
import { namedValue } from './conditions';
import { writesFile } from './file-step';
import { projectScope } from './memory';
import { hasFullAccess, usesBrowser } from './agents';
import { withItsRules } from './ai-rules';
import type { AgentProfile } from './agents';
import { secondOf } from './no-answer';
import {
  sameContent,
  commandPublishes,
  isPublicationStep,
  resolveRunInputs,
  validateMotif,
  type Workflow,
  changesGitHub,
} from './workflow';
import { errorMessage } from './errors';
import {
  originsOf,
  outsideInputsOf,
  scriptProblem,
  templatesOf,
  variablesIn,
} from './outside';
import { missingIn } from './unfinished';
import { isFullPath } from './paths';
import {
  checkCron,
  nextRun,
  validTimezone,
  WEEKDAYS,
  type WeekdayDto,
} from './schedule-times';
import {
  branchProblem,
  labelProblem,
  isOutlookMailbox,
  mailboxProblems,
  normalizeMailbox,
  patternProblem,
  safeEventValue,
  safeValue,
  UNSAFE_FOLDER,
  watchedAddressProblem,
  wordsProblem,
  type Mailbox,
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
  | 'folderChanged'
  | 'newEntry'
  | 'pageChanged'
  | 'newMail'
  | 'newMessage'
  | 'workflowFailed'
  | 'workflowFinished';

/** Mirrors `WatcherKind::records_first`: the first check only records what is
 * already there. */
export function recordsFirst(kind: WatcherKind): boolean {
  return kind !== 'reviewRequested' && kind !== 'prUpdated' && kind !== 'feedback';
}

/** Mirrors `WatcherKind::is_github`. */
export function isGithubKind(kind: WatcherKind): boolean {
  return !recordsFirst(kind) || kind === 'checksFailed' || kind === 'newIssue';
}

/** Looks at a site or a page. */
export function isWebKind(kind: WatcherKind): boolean {
  return kind === 'newEntry' || kind === 'pageChanged';
}

/** Mirrors `Watcher::follows_runs`. */
export function followsRuns(kind: WatcherKind): boolean {
  return kind === 'workflowFailed' || kind === 'workflowFinished';
}

/** Mirrors `WatcherKind::min_interval_secs`: GitHub limits how often it
 * answers, a local folder does not. */
export function minWatcherInterval(kind: WatcherKind): number {
  if (kind === 'folderChanged' || kind === 'newMessage' || followsRuns(kind)) return 30;
  return kind === 'newMail' ? 60 : 300;
}

/** Whose messages start a workflow. Mirrors `ChatRule`. */
export interface ChatRule {
  /** The id of the app, such as `telegram`, and the name of the connection. */
  app: string;
  account: string;
  /** Private messages, also those that name the bot in a channel, or all. */
  from: 'direct' | 'mentions' | 'all';
  /** Only this channel: its number in the service, and the name for people. */
  channel?: string;
  channelName?: string;
}

export interface Watcher {
  id: string;
  name: string;
  workflowId: string;
  /** Only explicit overrides. Omitted fields follow the workflow defaults. */
  inputs?: Record<string, string>;
  kind: WatcherKind;
  /** The repository, the folder a `folderChanged` watcher looks through, or
   * where a `newMail` watcher saves attached files. Empty for the others. */
  repoDir: string;
  prNumber?: number | undefined;
  /** `checksFailed`: the branch to follow; without it, your own open PRs. */
  branch?: string | undefined;
  /** `newIssue`: only issues with this label. */
  label?: string | undefined;
  /** `folderChanged`: file name patterns such as `*.pdf, *.docx`. */
  pattern?: string | undefined;
  /** `newEntry`, `pageChanged`: the site, feed or page to look at. */
  address?: string | undefined;
  /** `newEntry`, `pageChanged`, `newMail`, `newMessage`: only what has one of
   * these words. */
  words?: string | undefined;
  /** `newMail`. */
  mailbox?: Mailbox | undefined;
  /** `newMessage`: whose messages. */
  chat?: ChatRule | undefined;
  /** `workflowFailed`, `workflowFinished`: the one to follow; absent = all. */
  afterWorkflow?: string | undefined;
  /** The first check also takes the newest that is there already. */
  startWithNewest?: boolean | undefined;
  /** Set by the scheduler: more was found than could start. */
  more?: boolean | undefined;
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
  };
  if (isGithubKind(kind) || kind === 'folderChanged')
    trigger.repoDir = automation.repoDir;
  const pending = (...names: string[]): void => {
    for (const name of names) trigger[name] = undefined;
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
      if (workflowConsumesInput(workflow, 'fileNames')) trigger.fileNames = undefined;
      if (workflowConsumesInput(workflow, 'filePath')) trigger.filePath = undefined;
      else if (!namesOnly(workflow)) trigger.filePaths = undefined;
      break;
    case 'newEntry':
      if (workflowConsumesInput(workflow, 'entryList')) trigger.entryList = undefined;
      else if (workflowConsumesInput(workflow, 'entries')) trigger.entries = undefined;
      else pending('entryTitle', 'entryUrl', 'entryText');
      break;
    case 'pageChanged':
      pending('pageUrl', 'pageChanges');
      break;
    case 'newMail':
      pending('mailFrom', 'mailSubject', 'mailText', 'mailFiles');
      if (isOutlookMailbox(automation.mailbox)) {
        pending('mailId', 'mailThread');
        trigger.mailAccount = automation.mailbox.account;
      }
      break;
    case 'newMessage':
      pending('chatId', 'chatApp', 'chatFrom', 'chatText', 'chatHistory', 'chatFiles');
      pending('chatLastAnswer');
      break;
    case 'workflowFailed':
    case 'workflowFinished':
      pending('endedWorkflow', 'endedRunId', 'endedResult');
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
        throw new Error('Automation scope changed during dispatch.');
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
    // A run stops before it does anything.
    if (missingIn(node) !== undefined) continue;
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
        const chosen = profiles.filter((p) =>
          id !== ''
            ? p.id === id
            : config.agentRole !== undefined && p.role === config.agentRole,
        );
        // The second choice of an AI can do the step as well.
        const candidates = chosen.flatMap((p) => {
          const second = secondOf(p, profiles);
          return second === undefined ? [p] : [p, second];
        });
        if (candidates.some(hasFullAccess)) risks.add('fullAccessAgent');
        if (candidates.some(usesBrowser)) risks.add('browserAgent');
        break;
      }
      case 'mcp':
      case 'ticket':
        risks.add('externalTool');
        break;
      case 'http': {
        const talk = config.appAction ? appActionTalk(config.appAction) : null;
        if (talk !== null) {
          // An answer to a customer is a message like any other.
          if (talk === 'sends') risks.add('sendMessages');
          break;
        }
        risks.add('webAccess');
        // Whether feedback is asked before it changes nothing here.
        if ((config.http?.method ?? 'get') !== 'get') risks.add('remoteWrite');
        if (config.appAction !== undefined) {
          if (appActionChanges(config.appAction)) risks.add('remoteWrite');
          if (appActionSaves(config.appAction)) risks.add('localWrite');
        }
        break;
      }
      case 'message':
        // A draft stays in the person's own mailbox at Microsoft.
        risks.add(config.draft === undefined ? 'sendMessages' : 'remoteWrite');
        break;
      case 'file':
        if (writesFile(config.file)) risks.add('localWrite');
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
        if (changesGitHub(config.githubOp?.op)) risks.add('remoteWrite');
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

/** Mirrors `ScheduleKind::problem`. */
export function scheduleKindProblem(kind: ScheduleKind): string | null {
  switch (kind.kind) {
    case 'oneTime':
      return null;
    case 'interval':
      return Number.isInteger(kind.everySecs) &&
        kind.everySecs >= 60 &&
        kind.everySecs <= 2_592_000
        ? null
        : 'Interval must be 60 s – 30 days.';
    case 'daily':
      return validClock(kind.hour, kind.minute)
        ? null
        : 'Daily time must be a valid HH:MM.';
    case 'weekly':
      return validClock(kind.hour, kind.minute)
        ? null
        : 'Weekly time must be a valid HH:MM.';
    case 'cron':
      try {
        checkCron(kind.expr);
        return null;
      } catch (err) {
        return `Invalid cron: ${err instanceof Error ? err.message : String(err)}`;
      }
  }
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
  const problem = scheduleKindProblem(schedule.kind);
  if (problem !== null) errors.push(problem);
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

/** How soon to look again when more was found than could start. */
const MORE_SECS = 30;

/** Next eligible check; the scheduler may run it on its next wake/tick. */
export function watcherNextCheck(watcher: Watcher): string | undefined {
  if (!watcher.enabled || watcher.lastCheckedAt === undefined) return undefined;
  const last = Date.parse(watcher.lastCheckedAt);
  if (!Number.isFinite(last)) return undefined;
  const every =
    watcher.more === true
      ? MORE_SECS
      : Math.max(minWatcherInterval(watcher.kind), watcher.checkIntervalSecs);
  return new Date(last + every * 1000).toISOString();
}

/** Mirrors `Watcher::validate` (same messages, same order). */
export function validateWatcher(watcher: Watcher): string[] {
  const errors: string[] = [];
  const folder = watcher.kind === 'folderChanged';
  const mail = watcher.kind === 'newMail';
  const github = isGithubKind(watcher.kind);
  if (watcher.id.trim() === '') errors.push('Automation id must not be empty.');
  if (watcher.name.trim() === '') errors.push('Automation name must not be empty.');
  if (watcher.workflowId.trim() === '') errors.push('Automation needs a workflow.');
  if (watcher.repoDir.trim() === '') {
    if (folder) errors.push('Automation needs a folder to watch.');
    else if (github) errors.push('Automation needs a repository directory.');
  } else if ((folder || mail) && !isFullPath(watcher.repoDir))
    errors.push(
      folder
        ? 'The folder to watch must be a full path.'
        : 'The folder for attached files must be a full path.',
    );
  // For a watched folder this depends on what its workflow reads: see
  // `validateWatcherScope`.
  else if (mail && !safeValue(watcher.repoDir)) errors.push(UNSAFE_FOLDER);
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
      `Automation interval must be ${String(minWatcherInterval(watcher.kind))} s to 30 days${
        github ? ' (be kind to the API)' : ''
      }.`,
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
    errors.push('Automations for one PR need a PR number.');
  if (isWebKind(watcher.kind)) {
    if ((watcher.address ?? '').trim() === '')
      errors.push('Enter the address of the site or page.');
    else detail(watcher.address, watchedAddressProblem);
  }
  if (mail)
    errors.push(...mailboxProblems(watcher.mailbox ?? { host: '', user: '', key: '' }));
  if (watcher.kind === 'newMessage' && chatRuleProblem(watcher.chat) !== null)
    errors.push('Choose where the messages come from.');
  detail(watcher.words, wordsProblem);
  if (
    followsRuns(watcher.kind) &&
    (watcher.afterWorkflow ?? '').trim() === watcher.workflowId.trim() &&
    watcher.workflowId.trim() !== ''
  )
    errors.push('A workflow cannot wait for itself. Choose another one.');
  return errors;
}

/** Mirrors `Watcher::normalize`: only the details this kind uses, without
 * stray spaces. */
export function normalizeWatcher(watcher: Watcher): Watcher {
  const {
    branch,
    label,
    pattern,
    prNumber,
    address,
    words,
    mailbox,
    chat,
    afterWorkflow,
    startWithNewest,
    ...rest
  } = watcher;
  const { kind } = watcher;
  const web = isWebKind(kind);
  const mail = kind === 'newMail';
  const message = kind === 'newMessage';
  if (web || message || followsRuns(kind)) rest.repoDir = '';
  // Messages come by themselves (`chats/collect.rs`).
  if (message && chat !== undefined) rest.checkIntervalSecs = minWatcherInterval(kind);
  // Its files go into commands, where `\` is more than part of a name.
  if ((kind === 'folderChanged' || mail) && /^(?:[A-Za-z]:|\\)\\/.test(rest.repoDir))
    rest.repoDir = rest.repoDir.replaceAll('\\', '/');
  const keep = (value: string | undefined, used: boolean): string | undefined =>
    (used && value?.trim()) || undefined;
  const kept = {
    branch: keep(branch, kind === 'checksFailed'),
    label: keep(label, kind === 'newIssue'),
    pattern: keep(pattern, kind === 'folderChanged'),
    address: keep(address, web),
    words: keep(words, web || mail || message),
    afterWorkflow: keep(afterWorkflow, followsRuns(kind)),
    prNumber: recordsFirst(kind) ? undefined : prNumber,
  };
  return {
    ...rest,
    ...(kept.prNumber !== undefined ? { prNumber: kept.prNumber } : {}),
    ...(kept.branch !== undefined ? { branch: kept.branch } : {}),
    ...(kept.label !== undefined ? { label: kept.label } : {}),
    ...(kept.pattern !== undefined ? { pattern: kept.pattern } : {}),
    ...(kept.address !== undefined ? { address: kept.address } : {}),
    ...(kept.words !== undefined ? { words: kept.words } : {}),
    ...(kept.afterWorkflow !== undefined ? { afterWorkflow: kept.afterWorkflow } : {}),
    ...(mail && mailbox !== undefined ? { mailbox: normalizeMailbox(mailbox) } : {}),
    ...(message && chat !== undefined ? { chat: normalizeChatRule(chat) } : {}),
    ...(startWithNewest === true && (web || mail) ? { startWithNewest } : {}),
  };
}

export function prepareWatcherSave(watcher: Watcher, previous?: Watcher): Watcher {
  const next = normalizeWatcher(watcher);
  if (previous !== undefined) {
    if (next.workflowId === previous.workflowId && samePlace(next, previous)) {
      next.lastHeadSha = previous.lastHeadSha;
      next.lastCheckedAt = previous.lastCheckedAt;
      next.lastResult = previous.lastResult;
      if (previous.more === true) next.more = true;
      else delete next.more;
      if (watcher.enabled && !previous.enabled) {
        delete next.more;
        delete next.lastCheckedAt;
        next.lastResult = 'waiting: first check after enabling';
      } else if (previous.enabled && previous.lastCheckedAt !== undefined) {
        // Only a first check starts with the newest one. A page that did not hear
        // of it yet must not ask for that again.
        if (previous.startWithNewest === true) next.startWithNewest = true;
        else delete next.startWithNewest;
      }
    } else {
      delete next.lastHeadSha;
      delete next.lastCheckedAt;
      delete next.lastResult;
      delete next.more;
    }
  }
  return next;
}

/**
 * Whether both look at the same place for the same things, whatever they are
 * called and whatever they give their workflow. Mirrors `Watcher::same_place` in
 * `schedule.rs`; `src/test/alongside.json` pins both.
 */
export function samePlace(a: Watcher, b: Watcher): boolean {
  const same = (one: string | undefined, other: string | undefined): boolean =>
    (one ?? '').trim() === (other ?? '').trim();
  return (
    a.kind === b.kind &&
    same(a.repoDir, b.repoDir) &&
    a.prNumber === b.prNumber &&
    same(a.branch, b.branch) &&
    same(a.label, b.label) &&
    same(a.pattern, b.pattern) &&
    same(a.address, b.address) &&
    same(a.words, b.words) &&
    same(a.afterWorkflow, b.afterWorkflow) &&
    sameMailbox(a.mailbox, b.mailbox) &&
    sameChatRule(a.chat, b.chat)
  );
}

function sameChatRule(a: ChatRule | undefined, b: ChatRule | undefined): boolean {
  return (
    a?.app === b?.app &&
    a?.account === b?.account &&
    a?.from === b?.from &&
    (a?.channel ?? '') === (b?.channel ?? '') &&
    (a?.channelName ?? '') === (b?.channelName ?? '')
  );
}

/** Mirrors `ChatRule::normalize`. */
function normalizeChatRule(rule: ChatRule): ChatRule {
  const channel = rule.channel?.trim() ?? '';
  const name = rule.channelName?.trim() ?? '';
  return {
    app: rule.app.trim(),
    account: rule.account.trim(),
    from: channel !== '' && rule.from === 'direct' ? 'mentions' : rule.from,
    ...(channel !== '' && { channel }),
    ...(channel !== '' && name !== '' && { channelName: name }),
  };
}

/** Mirrors `ChatRule::problem`. */
function chatRuleProblem(rule: ChatRule | undefined): string | null {
  const known = MESSAGE_APPS.some((app) => app.id === rule?.app);
  return !known || (rule?.account ?? '').trim() === ''
    ? 'Choose where the messages come from.'
    : null;
}

function sameMailbox(a: Mailbox | undefined, b: Mailbox | undefined): boolean {
  return (
    a?.host === b?.host &&
    a?.user === b?.user &&
    a?.key === b?.key &&
    (a?.account ?? '') === (b?.account ?? '') &&
    (a?.folder ?? '') === (b?.folder ?? '')
  );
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
      (op.number ?? 0) === 0 &&
      [
        'prDetails',
        'prFiles',
        'prChecks',
        'postComment',
        'askReview',
        'waitReview',
        'answerConversations',
      ].includes(op.op)
    )
      return true;
    if (node.type === 'condition')
      return (
        config.condition?.clauses.some(
          (clause) => clause.left === variable || namedValue(clause) === variable,
        ) === true
      );
    return variablesIn(templatesOf(withItsRules(workflow.defaults, node))).includes(
      variable,
    );
  });
}

/** The workflow gets the names of new files as a text and never where they
 * are, so any name will do. Mirrors `names_only`. */
export function namesOnly(workflow: Workflow): boolean {
  const reads = (input: string): boolean => workflowConsumesInput(workflow, input);
  return reads('fileNames') && !reads('filePath') && !reads('filePaths');
}

/** The folder that an AI works in when its step has this one. */
const placeOf = (
  { workingDirMode, workingDir }: AgentProfile,
  ofStep: string | undefined,
): string | undefined =>
  workingDirMode === 'node'
    ? ofStep
    : workingDirMode === 'profile'
      ? workingDir
      : undefined;

/** Browser mock mirrors declared directory checks; native resolves Git roots and symlinks. */
export function validateWatcherScope(
  workflow: Workflow,
  watcher: Watcher,
  profiles: AgentProfile[],
  below: readonly Workflow[] = [],
): string[] {
  const origins = originsOf(workflow, outsideInputsOf(watcher.kind));
  for (const node of workflow.nodes) {
    const problem = scriptProblem(node, origins);
    if (problem !== null) return [`Step '${node.id}': ${problem}`];
  }
  // Only the names of the files reach the steps, so the folder may have any
  // name as well.
  const readsPlace = !namesOnly(workflow) || workflowConsumesInput(workflow, 'repoDir');
  if (watcher.kind === 'folderChanged' && readsPlace && !safeValue(watcher.repoDir))
    return [UNSAFE_FOLDER];
  // Only a repository says where the steps must work.
  if (!isGithubKind(watcher.kind)) return [];
  const expected = projectScope(watcher.repoDir);
  const nodes = [workflow, ...below].flatMap((w) =>
    w.nodes.map((node) => ({ node, defaults: w.defaults })),
  );
  for (const { node, defaults } of nodes) {
    const explicit = node.config.workingDir?.trim() || undefined;
    const fallback = defaults?.repoDir?.trim() || undefined;
    const usual = explicit ?? fallback;
    const directories: (string | undefined)[] = [];
    if (node.type === 'git' || node.type === 'github' || node.type === 'command')
      directories.push(usual);
    else if (node.type === 'agent') {
      const first = profiles.find(({ id }) => id === node.config.agentProfileId);
      // Its second choice can do the step as well.
      const second = first && secondOf(first, profiles);
      directories.push(first && placeOf(first, usual), second && placeOf(second, usual));
    }
    const known = directories.filter((directory) => directory !== undefined);
    if (known.some((directory) => projectScope(directory) !== expected))
      return [
        `The step '${node.id}' works in another folder than the one that is watched. Choose the watched folder there, or in the settings of the workflow.`,
      ];
    if (known.length === 0 && (node.type === 'git' || node.type === 'github'))
      return [
        `The step '${node.id}' needs the watched folder. Choose it there, or in the settings of the workflow.`,
      ];
  }
  return [];
}

/** What schedules and watchers change by themselves. */
const BY_ITSELF = new Set([
  'lastRunAt',
  'nextRunAt',
  'lastStatus',
  'deferredSlot',
  'lastHeadSha',
  'lastCheckedAt',
  'lastResult',
  'more',
]);
const settings = (record: object, checked: boolean): object =>
  Object.fromEntries(
    Object.entries(record).filter(
      // The first check of a watcher takes this back, and before it a person decides.
      ([key]) => !BY_ITSELF.has(key) && !(checked && key === 'startWithNewest'),
    ),
  );
const wasChecked = (record: object): boolean =>
  'enabled' in record &&
  record.enabled === true &&
  'lastCheckedAt' in record &&
  typeof record.lastCheckedAt === 'string';

/** Compare the settings people can change. A completed check is not a change of settings. */
export function sameSettings(now: object | undefined, previous: object): boolean {
  if (now === undefined) return false;
  const checked = wasChecked(now);
  return sameContent(settings(now, checked), settings(previous, checked));
}
