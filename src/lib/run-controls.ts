import { aiRulesOf, withoutAiRules } from './ai-rules';
import type { AlongsideRun } from './alongside';
import type { TrialRun } from './examples';
import type {
  NodeKind,
  StoredNodeResult,
  StoredRun,
  Workflow,
  WorkflowNode,
  WorkflowEdge,
} from './workflow';
import type { FeedbackState } from './feedback';
import type { StartedByAi } from './other-ais';
import type { RunMemory } from './run-memory';
import {
  itemStopped,
  nestedProgress,
  type ChildPause,
  type NestedOrigin,
} from './nested';
import { openQuestions } from './questions';
import { missingIn, NOT_FINISHED } from './unfinished';
import {
  classifyEdgeLabel,
  isMotif,
  MAX_ATTEMPTS_LIMIT,
  MAX_SUBAGENT_LIMIT,
  MAX_TOOL_CALL_LIMIT,
  sameContent,
  validateLimitValue,
  type WorkflowLimits,
} from './workflow';

export interface FixtureResult {
  status: string;
  stdout?: string;
  stderr?: string;
  exitCode?: number | null;
  structured?: Record<string, unknown> | null;
}
export interface RunOptions {
  dryRun?: boolean;
  /** Real data and real AI, but messages and changes are held back (`rehearsal.ts`). */
  rehearsal?: boolean;
  fixtures?: Record<string, FixtureResult[]>;
  spendLimitUsd?: number | null;
  /** Per-run override for the saved Agent-attempt budget (None inherits). */
  maxAgentAttempts?: number | null;
  /** Per-run override for the advisory tool-call allowance. */
  maxToolCalls?: number | null;
  /** Per-run override for the advisory nested-subagent allowance. */
  maxSubagents?: number | null;
  /** Explicitly ignore saved workflow limits for this run. */
  ignoreSavedLimits?: boolean;
  /**
   * The memory this run continues, by name (created on first use). Blank
   * means none; absent uses the workflow's `defaults.memory` (v0.5.0).
   */
  memory?: string;
}
/** A dry run or a rehearsal: nothing outside this run may count on it. */
export const isPractice = (run: Pick<StoredRun, 'execution'>): boolean =>
  run.execution?.options.dryRun === true || run.execution?.options.rehearsal === true;

/** A test on past work, or a suggestion beside the work of the person: no list
 * of runs shows it. */
export const isPrivate = (run: { execution?: RunExecution | undefined }): boolean =>
  run.execution?.trial !== undefined || run.execution?.alongside !== undefined;

export type RecoveryChoice = 'reuse' | 'replay' | 'skip';
export interface SpendPause {
  id: number;
  reportedUsd: number;
}
/** Durable pause when the enforced Agent-attempt budget is exhausted. */
export interface UsagePause {
  id: number;
  consumedAttempts: number;
  limitAttempts: number;
}
/** Effective per-run limits snapshotted at start (saved + overrides). */
export interface ResolvedLimits {
  maxAgentAttempts?: number;
  maxToolCalls?: number;
  maxSubagents?: number;
  spendLimitUsd?: number;
  maxCorrectionRounds?: number;
}
export interface RunExecution {
  options: RunOptions;
  recoveredFrom?: string;
  /** The test on past work that this run belongs to (`examples.ts`). */
  trial?: TrialRun;
  /** It only prepares a suggestion for this item (`alongside.ts`). */
  alongside?: AlongsideRun;
  /** The language of the app when it started (v1.2.0). */
  language?: string;
  recoveryChoices?: Record<string, RecoveryChoice>;
  spendPause?: SpendPause;
  resolvedLimits?: ResolvedLimits;
  consumedAgentAttempts?: number;
  usagePause?: UsagePause;
  /** Feedback cutoff, correction rounds and a feedback pause. */
  feedback?: FeedbackState;
  /** The workspace folder recorded when the run started (v0.4.0). */
  workspace?: string;
  /** The run's own Git worktree, when the workflow asks for one (v1.1.0). */
  worktree?: RunWorktree;
  /** The memory this run continues, as it read when the run started. */
  memory?: RunMemory;
  /** Paused because AI steps wait for the person's answers (v0.5.3). */
  questionsPause?: QuestionsPause;
  /** The step of another run that started this one (v1.1.0). */
  nested?: NestedOrigin;
  /** Paused because a run that a step started waits for the person (v1.1.0). */
  childPause?: ChildPause;
  /** Another AI started it (v1.2.0). */
  startedBy?: StartedByAi;
  /**
   * The file this run was started from, when its workflow is not saved in
   * Orchevia, or a task that is done once (`isOnce` in `do-once.ts`).
   */
  file?: RunFile;
  /** A task that is done once and was not asked for a short result: its whole reply is
   * the answer. An earlier version asked, and says nothing here. */
  wholeAnswer?: boolean;
}
/** Mirrors `RunFile`. */
export interface RunFile {
  /** The name of the workflow in it. */
  name: string;
  /** Empty for a task that is done once. */
  path: string;
}
/** Mirrors `RunWorktree` in `crates/core/src/worktree.rs`. */
export interface RunWorktree {
  /** The repository the worktree belongs to. */
  repo?: string;
  /** The folder the run works in. Absent when it uses the project folder. */
  path?: string;
  /** The run it was made for. */
  owner?: string;
  created?: boolean;
  /** It is the folder of the run that started this one, which cleans it up. */
  shared?: boolean;
  /** Why this run works in the project folder itself. */
  note?: string;
  /** Why the folder stayed after the run. */
  kept?: string;
  removed?: { at: string; branch?: string; commit?: string };
}
/** Mirrors `WorktreeRemoval`. */
export interface WorktreeRemoval {
  removed: boolean;
  reason?: string;
  /** Only these ignored files are in the way. */
  ignored?: string[];
}
/** A copy of a project that a run left. Mirrors `worktree/left_behind.rs`. */
export interface LeftBehind {
  path: string;
  /** The project that it is a copy of. */
  repo: string;
  /** The last run that worked there, while it is in the history. */
  runId?: string;
  workflow?: string;
  madeAt?: string;
  /** Why it stays, as far as this shows without a look at its files. */
  stays?: string;
}
/** Mirrors `LookedAt` there. */
export interface LookedAt {
  /** Why it stays. Absent: Git has everything that is in it. */
  stays?: string;
  bytes: number;
  /** `false`: it is larger, and Orchevia stopped counting. */
  whole: boolean;
}
/** Mirrors `QuestionsPause`. */
export interface QuestionsPause {
  since: string;
}
export interface RecoveryNode {
  nodeId: string;
  label: string;
  kind: NodeKind;
  affected: boolean;
  previousStatus: string | null;
  choices: RecoveryChoice[];
}
export interface RecoveryPlan {
  sourceRunId: string;
  fingerprint: string;
  nodes: RecoveryNode[];
}
export const isEffectful = (kind: NodeKind): boolean =>
  [
    'command',
    'agent',
    'git',
    'github',
    'ticket',
    'mcp',
    'workflow',
    'http',
    'message',
    'file',
  ].includes(kind);

/**
 * Steps that a recovery keeps by itself when nothing before them runs again
 * (`carried` in `run_controls.rs`): a wait is over, and the items of a list
 * count as handled only with the result that had them.
 */
export const isCarried = (node: WorkflowNode): boolean =>
  node.type === 'wait' ||
  (node.type === 'data' &&
    (node.config.data?.changes ?? []).some((change) => change.op === 'new'));

export function validateRunOptions(workflow: Workflow, options: RunOptions): void {
  const raw: unknown = options;
  if (!isRecord(raw)) throw new Error('Run options must be an object.');
  if (raw.dryRun !== undefined && typeof raw.dryRun !== 'boolean')
    throw new Error('dryRun must be a boolean.');
  if (raw.rehearsal !== undefined && typeof raw.rehearsal !== 'boolean')
    throw new Error('rehearsal must be a boolean.');
  if (options.rehearsal && options.dryRun)
    throw new Error('Choose a rehearsal or a dry run, not both.');
  if (options.rehearsal && isMotif(workflow))
    throw new Error('This workflow only reads. Run it instead of rehearsing it.');
  if (raw.fixtures !== undefined && !isRecord(raw.fixtures))
    throw new Error('The results must be an object with the ids of steps.');
  if (
    options.spendLimitUsd !== undefined &&
    options.spendLimitUsd !== null &&
    (!Number.isFinite(options.spendLimitUsd) || options.spendLimitUsd <= 0)
  )
    throw new Error('Spend limit must be a positive finite USD amount.');
  for (const [key, value, max, label] of [
    [
      'maxAgentAttempts',
      options.maxAgentAttempts,
      MAX_ATTEMPTS_LIMIT,
      'Agent attempt limit',
    ],
    [
      'maxToolCalls',
      options.maxToolCalls,
      MAX_TOOL_CALL_LIMIT,
      'The number of tool uses',
    ],
    ['maxSubagents', options.maxSubagents, MAX_SUBAGENT_LIMIT, 'The number of helpers'],
  ] as const) {
    if (value === undefined || value === null) continue;
    const error = validateLimitValue(label, value, max);
    if (error !== null) throw new Error(error);
    void key;
  }
  if (
    options.ignoreSavedLimits !== undefined &&
    typeof options.ignoreSavedLimits !== 'boolean'
  )
    throw new Error('ignoreSavedLimits must be a boolean.');
  if (options.memory !== undefined && typeof options.memory !== 'string')
    throw new Error('memory must be a string.');
  if (!options.dryRun && Object.keys(options.fixtures ?? {}).length)
    throw new Error('Fixtures require Dry run.');
  if (
    options.dryRun &&
    options.spendLimitUsd !== undefined &&
    options.spendLimitUsd !== null
  )
    throw new Error('Dry-run fixtures do not measure actual spend.');
  if (
    Object.keys(options).some(
      (key) =>
        ![
          'dryRun',
          'rehearsal',
          'fixtures',
          'spendLimitUsd',
          'maxAgentAttempts',
          'maxToolCalls',
          'maxSubagents',
          'ignoreSavedLimits',
          'memory',
        ].includes(key),
    )
  )
    throw new Error('Unknown run option.');
  for (const [key, fixtures] of Object.entries(options.fixtures ?? {})) {
    // `feedback:<AI step>` feeds that step's feedback checks.
    const check = key.startsWith('feedback:');
    const id = check ? key.slice('feedback:'.length) : key;
    const node = workflow.nodes.find((n) => n.id === id);
    if (node === undefined) throw new Error(`There is no step '${key}' for this result.`);
    if (check && node.type !== 'agent')
      throw new Error(`Feedback-check fixtures need an AI step; '${id}' is not one.`);
    if (!isEffectful(node.type) && node.type !== 'approval')
      throw new Error(`'${id}' gives no result that you could write.`);
    if (!Array.isArray(fixtures) || fixtures.length > 1000)
      throw new Error('At most 1000 fixture attempts per node.');
    for (const fixture of fixtures) {
      if (!isRecord(fixture) || typeof fixture.status !== 'string')
        throw new Error('Each fixture needs a status.');
      if (
        Object.keys(fixture).some(
          (key) =>
            !['status', 'stdout', 'stderr', 'exitCode', 'structured'].includes(key),
        )
      )
        throw new Error('Unknown fixture field.');
      const allowed =
        node.type === 'approval'
          ? ['approved', 'rejected', 'paused']
          : ['succeeded', 'failed'];
      if (!allowed.includes(fixture.status))
        throw new Error(`Invalid fixture status for '${id}'.`);
      if (
        (fixture.stdout !== undefined && typeof fixture.stdout !== 'string') ||
        (fixture.stderr !== undefined && typeof fixture.stderr !== 'string')
      )
        throw new Error('Fixture output must be text.');
      if (
        fixture.exitCode !== undefined &&
        fixture.exitCode !== null &&
        (!Number.isInteger(fixture.exitCode) ||
          fixture.exitCode < -2147483648 ||
          fixture.exitCode > 2147483647)
      )
        throw new Error('Fixture exitCode must be a 32-bit integer.');
      if (
        new TextEncoder().encode(
          (fixture.stdout ?? '') +
            (fixture.stderr ?? '') +
            JSON.stringify(fixture.structured ?? null),
        ).length > 800000
      )
        throw new Error('Fixture output exceeds 800000 bytes.');
      if (
        fixture.structured !== undefined &&
        fixture.structured !== null &&
        !isRecord(fixture.structured)
      )
        throw new Error('Fixture structured output must be an object.');
      if (
        Object.keys(fixture.structured ?? {}).some((key) =>
          [
            'agentSession',
            'agentUsage',
            'agentActivity',
            'simulated',
            'reusedFrom',
            'command',
            'agentDigest',
            'correction',
            'feedbackCheck',
            'nested',
            'secondOpinion',
          ].includes(key),
        )
      )
        throw new Error('Fixture contains reserved execution metadata.');
    }
  }
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Merge saved workflow limits with per-run overrides (mirrors Rust
 * `resolve_limits`). `ignoreSavedLimits` clears every saved value while
 * explicit overrides still apply on top.
 */
export function resolveLimits(
  saved: WorkflowLimits | undefined,
  options: RunOptions,
): ResolvedLimits {
  const base = options.ignoreSavedLimits === true ? undefined : saved;
  const resolved: ResolvedLimits = {};
  const attempts = options.maxAgentAttempts ?? base?.maxAgentAttempts;
  if (attempts !== undefined) resolved.maxAgentAttempts = attempts;
  const tools = options.maxToolCalls ?? base?.maxToolCalls;
  if (tools !== undefined) resolved.maxToolCalls = tools;
  const subagents = options.maxSubagents ?? base?.maxSubagents;
  if (subagents !== undefined) resolved.maxSubagents = subagents;
  const spend = options.spendLimitUsd ?? base?.spendLimitUsd;
  if (spend !== undefined) resolved.spendLimitUsd = spend;
  if (base?.maxCorrectionRounds !== undefined)
    resolved.maxCorrectionRounds = base.maxCorrectionRounds;
  return resolved;
}

export function remainingAttempts(
  limits: ResolvedLimits | undefined,
  consumed: number,
): number | undefined {
  if (limits?.maxAgentAttempts === undefined) return undefined;
  return Math.max(0, limits.maxAgentAttempts - consumed);
}

/** Agent attempts actually dispatched: new executions of Agent nodes only. */
export function countAgentAttempts(workflow: Workflow, rows: StoredNodeResult[]): number {
  const agentIds = new Set(
    workflow.nodes.filter((n) => n.type === 'agent').map((n) => n.id),
  );
  return rows.filter((row) => agentIds.has(row.nodeId) && isDispatchedRecord(row)).length;
}

/** Statuses of a row that dispatched a CLI process (`is_dispatched_record`). */
export const DISPATCHED_STATUSES = [
  'running',
  'succeeded',
  'failed',
  'retrying',
  'cancelled',
  'checked',
  'asking',
];

/** Mirrors `is_dispatched_record`: guard, skip and preflight rows never count. */
export function isDispatchedRecord(row: StoredNodeResult): boolean {
  const data = resultMetadata(row);
  return (
    DISPATCHED_STATUSES.includes(row.status) &&
    data.reusedFrom === undefined &&
    data.simulated !== true &&
    data.notDispatched !== true
  );
}

export type Capability = 'enforced' | 'observed' | 'advisory' | 'unsupported';

export interface AdapterCapabilities {
  adapter: string;
  agentAttempts: Capability;
  agentTurns: Capability;
  toolCalls: Capability;
  subagents: Capability;
  spendEstimate: Capability;
  note: string;
}

/**
 * Honest per-adapter control coverage (mirrors Rust `adapter_capabilities`).
 * Only the run attempt budget is Orchevia-enforced; everything inside a
 * CLI's tool loop is advisory guidance plus observed stream counts.
 */
export function adapterCapabilities(adapter: string): AdapterCapabilities {
  if (adapter === 'codex')
    return {
      adapter,
      agentAttempts: 'enforced',
      agentTurns: 'advisory',
      toolCalls: 'observed',
      subagents: 'advisory',
      spendEstimate: 'unsupported',
      note: 'Attempts enforced per run by Orchevia. No verified Codex turn/spend flags: turns and subagents are advisory guidance; tool-completion events are observed where the CLI reports them. Codex runs report no USD.',
    };
  if (adapter === 'direct')
    return {
      adapter,
      agentAttempts: 'enforced',
      agentTurns: 'enforced',
      toolCalls: 'observed',
      subagents: 'unsupported',
      spendEstimate: 'advisory',
      note: 'Attempts enforced per run by Orchevia, and each attempt ends after 100 turns. Tokens and tools are counted. The cost is known for Anthropic, OpenRouter and models on this computer.',
    };
  if (adapter !== 'claude')
    return {
      adapter,
      agentAttempts: 'enforced',
      agentTurns: 'unsupported',
      toolCalls: 'unsupported',
      subagents: 'unsupported',
      spendEstimate: 'unsupported',
      note: 'Custom/text adapters report no usage: only the Orchevia attempt gate applies; turns, tools, subagents and spend are uncovered.',
    };
  return {
    adapter: 'claude',
    agentAttempts: 'enforced',
    agentTurns: 'advisory',
    toolCalls: 'advisory',
    subagents: 'advisory',
    spendEstimate: 'enforced',
    note: 'Attempts enforced per run by Orchevia. Turns/tools/subagents are advisory guidance plus observed stream counts: Claude --max-turns counts agentic turns, not tools, and --max-budget-usd is a client-side estimate that can overshoot; Orchevia passes neither flag itself.',
  };
}

/**
 * Suggest an API-equivalent target range from comparable measured history.
 * `undefined` means Insufficient history — never a fabricated rate.
 */
export function estimateRangeUsd(
  samplesUsd: number[],
  minSamples: number,
): { low: number; high: number; samples: number } | undefined {
  const valid = samplesUsd
    .filter((n) => Number.isFinite(n) && n >= 0)
    .sort((a, b) => a - b);
  if (valid.length < minSamples) return undefined;
  const low = valid[Math.floor(valid.length / 4)] ?? 0;
  const high = valid[Math.floor((valid.length * 3) / 4)] ?? low;
  return { low, high: Math.max(high, low), samples: valid.length };
}
export function resultMetadata(row: StoredNodeResult): Record<string, unknown> {
  try {
    const value: unknown = JSON.parse(row.structuredJson ?? '{}');
    return isRecord(value) ? value : {};
  } catch {
    return {};
  }
}
export function reportedSpend(
  workflow: Workflow,
  rows: StoredNodeResult[],
  dryRun = false,
): { reportedUsd: number; reportedAttempts: number; unknownAttempts: number } {
  const result = { reportedUsd: 0, reportedAttempts: 0, unknownAttempts: 0 };
  if (dryRun) return result;
  for (const row of rows) {
    if (
      !workflow.nodes.some((n) => n.id === row.nodeId && n.type === 'agent') ||
      ['running', 'paused', 'skipped', 'answered'].includes(row.status)
    )
      continue;
    const data = resultMetadata(row);
    if (
      data.reusedFrom !== undefined ||
      data.simulated === true ||
      data.notDispatched === true
    )
      continue;
    const cost = isRecord(data.agentUsage)
      ? data.agentUsage.reported_cost_usd
      : undefined;
    if (typeof cost === 'number' && Number.isFinite(cost) && cost >= 0) {
      result.reportedUsd += cost;
      result.reportedAttempts++;
    } else {
      result.unknownAttempts++;
    }
  }
  return result;
}

/**
 * The results that still stand: a feedback correction supersedes a step's
 * results before its round. Mirrors `current_results`.
 */
export function currentResults(rows: StoredNodeResult[]): StoredNodeResult[] {
  const superseded = supersededByCorrections(rows);
  return rows.filter((r) => r.id > (superseded.get(r.nodeId) ?? -Infinity));
}

/**
 * The steps of a changed workflow that are not as they were: another setting or
 * another way in. Names and places on the canvas do not count (`changed_steps`).
 */
export function changedSteps(before: Workflow, now: Workflow): string[] {
  // Its folder and branch hold for every step, its rules only for the steps that
  // get them.
  const moved = !sameContent(
    withoutAiRules(before.defaults),
    withoutAiRules(now.defaults),
  );
  return now.nodes
    .filter((node) => {
      const old = before.nodes.find((n) => n.id === node.id);
      return (
        moved ||
        old === undefined ||
        old.type !== node.type ||
        !sameContent(old.config, node.config) ||
        aiRulesOf(before.defaults, old) !== aiRulesOf(now.defaults, node) ||
        !sameWays(before, now, node.id)
      );
    })
    .map((node) => node.id);
}

/** Whether the same lines lead to a step in both (`same_ways`). */
export function sameWays(before: Workflow, now: Workflow, id: string): boolean {
  const ways = (workflow: Workflow): string[] =>
    workflow.edges
      .filter((edge) => edge.target === id)
      .map((edge) => JSON.stringify([edge.source, edge.label ?? null]))
      .sort();
  return sameContent(ways(before), ways(now));
}

/** What a step says that the person left out of a recovery. */
export const LEFT_OUT = 'Explicitly skipped during recovery.';

/**
 * Whether the way of a loop's last round did not lead to a step that did its
 * work in a round before. That work still stands (`only_later_round`).
 */
const onlyLaterRound = (
  before: StoredNodeResult | undefined,
  row: StoredNodeResult,
): boolean =>
  row.status === 'skipped' && row.error !== LEFT_OUT && before?.status === 'succeeded';

/**
 * Steps that a run did not do: the way to them was not taken, or (`true`) the
 * person left them out. No result after them has anything of theirs. Mirrors
 * `passed_by`.
 */
export function passedBy(rows: StoredNodeResult[]): Map<string, boolean> {
  const passed = new Map<string, boolean>();
  const before = new Map<string, StoredNodeResult>();
  for (const row of currentResults(rows)) {
    if (onlyLaterRound(before.get(row.nodeId), row)) continue;
    if (row.status === 'skipped') passed.set(row.nodeId, row.error === LEFT_OUT);
    else passed.delete(row.nodeId);
    before.set(row.nodeId, row);
  }
  return passed;
}

/** A step that is done again although it worked. The id tells apart steps with
 * the same name, and the same step for each item of a list. */
export interface Again {
  id: string;
  name: string;
}

/**
 * The ways on from a failed run, with the finished steps that each does again.
 * Mirrors `WaysOn` in `run_controls.rs`.
 */
export interface WaysOn {
  /** With the workflow as the run used it. */
  again: Again[];
  /** As it is saved now. Absent when it, and those that it runs, are the same. */
  changed?: Again[];
}

export function recoveryPlan(
  run: StoredRun,
  workflow: Workflow,
  rows: StoredNodeResult[],
  changed: string[] = [],
): RecoveryPlan {
  const current = currentResults(rows);
  const latest = new Map<string, StoredNodeResult>();
  for (const row of current)
    if (
      ['succeeded', 'failed', 'cancelled', 'approved', 'rejected', 'skipped'].includes(
        row.status,
      ) &&
      !onlyLaterRound(latest.get(row.nodeId), row)
    )
      latest.set(row.nodeId, row);
  const affected = recoveryInvalidated(workflow, current, changed);
  return {
    sourceRunId: run.id,
    fingerprint: `${run.id}:${String(rows.length)}:${String(rows.at(-1)?.id ?? 0)}`,
    nodes: workflow.nodes
      .filter((n) => isEffectful(n.type))
      .map((n) => {
        const prior = latest.get(n.id);
        return {
          nodeId: n.id,
          label: n.label ?? n.id,
          kind: n.type,
          affected: affected.has(n.id),
          previousStatus: prior?.status ?? null,
          choices:
            !affected.has(n.id) && prior?.status === 'succeeded'
              ? ['reuse', 'replay', 'skip']
              : ['replay', 'skip'],
        };
      }),
  };
}

/** `node` names the work of `source` in its settings. `text` is `node.config` as JSON. */
function namesWork(node: WorkflowNode, source: WorkflowNode, text: string): boolean {
  return (
    node.id !== source.id &&
    (node.config.contextRefs?.includes(source.id) === true ||
      node.config.inputRefs?.includes(source.id) === true ||
      (source.type === 'ticket' && text.includes('ticket.')) ||
      text.includes(`node.${source.id}.`) ||
      text.includes(`node.${source.id}"`) ||
      text.includes(`node.${source.id}}}`))
  );
}

/** One step uses the work of another by its settings, whatever the arrows say. */
export function usesWorkOf(workflow: Workflow, id: string, source: string): boolean {
  const node = workflow.nodes.find((one) => one.id === id);
  const from = workflow.nodes.find((one) => one.id === source);
  return (
    node !== undefined &&
    from !== undefined &&
    namesWork(node, from, JSON.stringify(node.config))
  );
}

/**
 * Every "B uses A's work" pair: edges, `contextRefs`, `inputRefs`,
 * `{{node.A…}}` references and ticket variables. Mirrors `dependency_pairs`.
 */
export function dependencyPairs(workflow: Workflow): [string, string][] {
  const dependencies: [string, string][] = workflow.edges.map((e) => [
    e.source,
    e.target,
  ]);
  for (const node of workflow.nodes) {
    const text = JSON.stringify(node.config);
    for (const source of workflow.nodes)
      if (namesWork(node, source, text)) dependencies.push([source.id, node.id]);
  }
  return dependencies;
}

function roundSteps(
  row: StoredNodeResult,
): { reruns: string[]; refreshed: string[] } | null {
  if (row.nodeId !== '__feedback' || row.status !== 'correcting') return null;
  const round = resultMetadata(row).feedbackRound;
  if (!isRecord(round)) return null;
  const list = (keys: string[]): string[] =>
    keys.flatMap((key) => {
      const ids: unknown = round[key];
      return Array.isArray(ids)
        ? ids.filter((id): id is string => typeof id === 'string')
        : [];
    });
  return { reruns: list(['roots', 'affected']), refreshed: list(['refreshed']) };
}

/**
 * For each step a feedback correction round reran (or refreshed and ran
 * again after it), the id of the last such round's marker row. Mirrors
 * `superseded_by_corrections`.
 */
export function supersededByCorrections(rows: StoredNodeResult[]): Map<string, number> {
  const superseded = new Map<string, number>();
  for (const row of rows) {
    const steps = roundSteps(row);
    if (steps === null) continue;
    for (const id of steps.reruns) superseded.set(id, row.id);
    for (const id of steps.refreshed)
      if (
        rows.some(
          (later) =>
            later.id > row.id &&
            later.nodeId === id &&
            ['succeeded', 'failed', 'approved', 'rejected'].includes(later.status),
        )
      )
        superseded.set(id, row.id);
  }
  return superseded;
}

/** Every step a correction round named. Mirrors `corrected_steps`. */
export function correctedSteps(rows: StoredNodeResult[]): Set<string> {
  const steps = new Set<string>();
  for (const row of rows) {
    const named = roundSteps(row);
    if (named !== null)
      [...named.reruns, ...named.refreshed].forEach((id) => steps.add(id));
  }
  return steps;
}

/** Every step using the work of `seeds`. Mirrors `downstream_closure`. */
export function downstreamClosure(workflow: Workflow, seeds: Set<string>): Set<string> {
  const dependencies = dependencyPairs(workflow);
  const reached = new Set<string>();
  const frontier = [...seeds];
  for (let id = frontier.pop(); id !== undefined; id = frontier.pop())
    for (const [source, target] of dependencies)
      if (source === id && !reached.has(target)) {
        reached.add(target);
        frontier.push(target);
      }
  return reached;
}

export function recoveryInvalidated(
  workflow: Workflow,
  rows: StoredNodeResult[],
  changed: string[] = [],
): Set<string> {
  const latest = new Map<string, StoredNodeResult>();
  for (const row of rows)
    if (
      ['succeeded', 'failed', 'cancelled', 'approved', 'rejected', 'skipped'].includes(
        row.status,
      )
    )
      latest.set(row.nodeId, row);
  const affected = new Set(
    [...latest.values()]
      .filter((r) => ['failed', 'cancelled', 'rejected'].includes(r.status))
      .map((r) => r.nodeId),
  );
  changed.forEach((id) => affected.add(id));
  const dependencies = dependencyPairs(workflow);
  for (;;) {
    let updated = false;
    for (const [source, target] of dependencies)
      if (affected.has(source) && !affected.has(target)) {
        affected.add(target);
        updated = true;
      }
    if (!updated) break;
  }
  return affected;
}

export interface TimelineEntry {
  id: number;
  nodeId: string;
  status: string;
  attempt: number;
  offsetMs: number | null;
  durationMs: number | null;
  reused: boolean;
}
export function timelineEntries(
  run: StoredRun,
  rows: StoredNodeResult[],
  now = Date.now(),
): TimelineEntry[] {
  const origin = Date.parse(run.startedAt);
  return rows.map((row, index) => {
    const start = Date.parse(row.startedAt);
    let end =
      row.finishedAt === undefined
        ? ['running', 'paused'].includes(run.status)
          ? now
          : Date.parse(run.finishedAt ?? '')
        : Date.parse(row.finishedAt);
    if (row.status === 'paused' || row.status === 'guardPaused') {
      // A round that does the step again takes the question back.
      const decision = rows
        .slice(index + 1)
        .find(
          (r) =>
            (r.nodeId === row.nodeId &&
              ['approved', 'rejected', 'guardContinued'].includes(r.status)) ||
            roundSteps(r)?.reruns.includes(row.nodeId) === true,
        );
      end = decision
        ? Date.parse(decision.startedAt)
        : ['running', 'paused'].includes(run.status)
          ? now
          : Date.parse(run.finishedAt ?? '');
    }
    const reused = resultMetadata(row).reusedFrom !== undefined;
    // Older integration rows retained measured elapsed time but no start timestamp.
    // Preserve the measurement without inventing its position on the common axis.
    const legacyMeasured = !reused && start === end && (row.durationMs ?? 0) > 0;
    return {
      id: row.id,
      nodeId: row.nodeId,
      status: row.status,
      attempt: row.attempt ?? 1,
      offsetMs:
        !legacyMeasured && Number.isFinite(origin) && Number.isFinite(start)
          ? Math.max(0, start - origin)
          : null,
      durationMs: reused
        ? 0
        : legacyMeasured
          ? (row.durationMs ?? null)
          : Number.isFinite(start) && Number.isFinite(end) && end >= start
            ? end - start
            : null,
      reused,
    };
  });
}

type EdgeKind = 'success' | 'failure' | 'true' | 'false';

/** Mirrors `classify_edge_label`; unknown labels behave as success edges. */
function edgeKind(label?: string): EdgeKind {
  const kind = classifyEdgeLabel(label);
  return kind === 'unknown' ? 'success' : kind;
}

type Outcome = 'succeeded' | 'failed' | 'skipped' | 'cancelled';

const TERMINAL_STATUSES: Record<string, Outcome> = {
  succeeded: 'succeeded',
  approved: 'succeeded',
  failed: 'failed',
  rejected: 'failed',
  skipped: 'skipped',
  cancelled: 'cancelled',
};

/** The branch a condition row took: its structured `branch`, else its output. */
function branchOf(row: StoredNodeResult): boolean | null {
  try {
    const data: unknown = JSON.parse(row.structuredJson ?? '{}');
    if (isRecord(data) && typeof data.branch === 'string') return data.branch === 'true';
  } catch {
    // Older mock rows carry the branch only as their output.
  }
  const text = row.stdout.trim();
  return text === 'true' ? true : text === 'false' ? false : null;
}

/**
 * Browser-only replay of the engine's routing (`crates/core/src/engine.rs`):
 * the same loop-back edges and loop bodies, one arrival per edge per pass,
 * re-armed passes, held loop exits and released waits. History rows replay in
 * order; steps here run one at a time, so it never proves native concurrency.
 *
 * `skipped` lists the steps this replay skipped that have no skip row yet, in
 * the order the engine would record them.
 */
/** Why the run ended, when the person chose to stop at an answer about which the
 * AIs did not agree. Mirrors `STOPPED_HERE` in `second_opinion.rs`. */
const STOPPED_HERE = 'You chose to stop here, so the next steps did not start.';

/** Whether no other step may use the answer in this row: the AIs did not agree
 * about it, and it was not to go on. The row keeps it for the person. Mirrors
 * `is_kept_back` in `second_opinion.rs`. */
export function isKeptBack(row: StoredNodeResult): boolean {
  if (row.status !== 'failed') return false;
  const about = resultMetadata(row).secondOpinion;
  return isRecord(about) && about.part === 'result';
}

/** Why the step ended, when the person chose to stop. */
export const YOU_STOPPED =
  'You stopped this step, because the AIs did not agree about its answer.';

/** Whether the person chose to stop at this row, or in a run that this step
 * started. It ends the whole run. Mirrors `is_stopped_here` in
 * `second_opinion.rs` and `is_stopped` in `nested.rs`. */
export function stoppedHere(row: StoredNodeResult): boolean {
  return stoppedAt(row) || itemStopped(nestedProgress(row));
}

function stoppedAt(row: StoredNodeResult): boolean {
  const about = resultMetadata(row).secondOpinion;
  const decided = isRecord(about) ? about.decided : undefined;
  return isKeptBack(row) && isRecord(decided) && decided.chosen === 'stop';
}

/** Why a step failed, for everybody but the person: the steps after it, the run
 * that started its run, a memory. The words that the AIs did not agree about are
 * not in it. Mirrors `error_to_pass_on` in `second_opinion.rs`. */
export function errorToPassOn(row: StoredNodeResult): string | undefined {
  if (!isKeptBack(row)) return row.error;
  return stoppedAt(row) ? YOU_STOPPED : 'The AIs did not agree about its answer.';
}

export function replayGraph(
  workflow: Workflow,
  rows: StoredNodeResult[],
): {
  ready: string[];
  skipped: string[];
  visits: Map<string, number>;
  /** Steps waiting for the person's answers (v0.5.3). */
  asking: string[];
  error: string | null;
} {
  const nodes = new Map(workflow.nodes.map((n) => [n.id, n]));
  const asking = openQuestions(rows);
  const edgesById = new Map(
    workflow.edges.map((edge, index) => [edge.id, { edge, index }]),
  );
  const outgoing = new Map<string, WorkflowEdge[]>();
  const incoming = new Map<string, WorkflowEdge[]>();
  for (const edge of workflow.edges) {
    outgoing.set(edge.source, [...(outgoing.get(edge.source) ?? []), edge]);
    incoming.set(edge.target, [...(incoming.get(edge.target) ?? []), edge]);
  }
  const out = (id: string): WorkflowEdge[] => outgoing.get(id) ?? [];
  const into = (id: string): WorkflowEdge[] => incoming.get(id) ?? [];
  const reach = (from: string): Set<string> => {
    const seen = new Set<string>();
    const stack = [from];
    for (let id = stack.pop(); id !== undefined; id = stack.pop()) {
      if (seen.has(id)) continue;
      seen.add(id);
      out(id).forEach((e) => stack.push(e.target));
    }
    return seen;
  };
  const maxVisits = (id: string): number =>
    Math.min(100, Math.max(1, nodes.get(id)?.config.maxVisits ?? 1));

  // Loop-back edges: edges into a step on the depth-first path from Start.
  const loopEdges = new Set<string>();
  const start = workflow.nodes.find((n) => n.type === 'start');
  if (start) {
    const onPath = new Set<string>();
    const seen = new Set([start.id]);
    const dfs = (id: string): void => {
      onPath.add(id);
      for (const edge of out(id)) {
        if (onPath.has(edge.target)) loopEdges.add(edge.id);
        else if (!seen.has(edge.target)) {
          seen.add(edge.target);
          dfs(edge.target);
        }
      }
      onPath.delete(id);
    };
    dfs(start.id);
  }

  // The steps each loop repeats: the natural loop of its loop-back edge, plus
  // the loops nested in it (whose condition branches out all land in it).
  const naturalLoop = (edge: WorkflowEdge): Set<string> => {
    const fromTarget = reach(edge.target);
    const body = new Set([edge.target]);
    const stack = [edge.source];
    for (let id = stack.pop(); id !== undefined; id = stack.pop()) {
      if (!fromTarget.has(id) || body.has(id)) continue;
      body.add(id);
      into(id).forEach((e) => stack.push(e.source));
    }
    return body;
  };
  const branchesOut = (id: string, body: Set<string>): string[] =>
    nodes.get(id)?.type === 'condition'
      ? out(id)
          .filter((e) => ['true', 'false'].includes(edgeKind(e.label)))
          .filter((e) => !body.has(e.target))
          .map((e) => e.target)
      : [];
  const natural = workflow.edges
    .filter((edge) => loopEdges.has(edge.id))
    .map((edge) => ({ edge, body: naturalLoop(edge) }));
  const bodies = natural.map(({ body }) => new Set(body));
  // Bodies only grow, so this settles.
  let changed = true;
  while (changed) {
    changed = false;
    for (const [inner, { edge, body }] of natural.entries()) {
      const innerBody = bodies[inner];
      if (innerBody === undefined) continue;
      for (const [outer, outerBody] of bodies.entries()) {
        if (
          inner === outer ||
          !outerBody.has(edge.target) ||
          [...innerBody].every((id) => outerBody.has(id))
        )
          continue;
        const nested = [...body].every((id) =>
          branchesOut(id, body).every((target) => outerBody.has(target)),
        );
        if (!nested) continue;
        innerBody.forEach((id) => outerBody.add(id));
        changed = true;
      }
    }
  }
  const loops = natural.map(({ edge }, i) => ({
    edgeId: edge.id,
    body: bodies[i] ?? new Set<string>(),
  }));

  const terminal = new Map<string, Outcome>();
  const visits = new Map<string, number>();
  const pending = new Map(
    workflow.nodes.map((n) => [
      n.id,
      into(n.id).filter((e) => !loopEdges.has(e.id)).length,
    ]),
  );
  const taken = new Set(start ? [start.id] : []);
  // Non-loop edges resolved this pass, and whether each was taken.
  const resolved = new Map<string, boolean>();
  // Untaken exits of loops that may still go round.
  const held = new Set<string>();
  // Skips this replay made that no row records yet.
  const unrecorded = new Set<string>();
  let error: string | null = null;

  const exitWaits = (source: string, target: string): boolean =>
    loops.some(
      ({ body }) =>
        body.has(source) &&
        !body.has(target) &&
        [...body].some((id) => !terminal.has(id)),
    );
  const markSkipped = (id: string): void => {
    if (terminal.has(id)) return;
    unrecorded.delete(id);
    unrecorded.add(id);
    terminal.set(id, 'skipped');
    out(id)
      .filter((e) => !loopEdges.has(e.id))
      .forEach((e) => resolveEdge(e.target, e.id, false));
  };
  // `resolveEdge` without holding loop exits.
  const settleEdge = (target: string, edgeId: string | null, isTaken: boolean): void => {
    if (edgeId !== null) held.delete(edgeId);
    if (terminal.has(target)) return;
    if (edgeId !== null) {
      const again = resolved.has(edgeId);
      resolved.set(edgeId, isTaken);
      if (again) return;
    }
    pending.set(target, Math.max(0, (pending.get(target) ?? 0) - 1));
    if (isTaken) taken.add(target);
    if ((pending.get(target) ?? 0) === 0 && !taken.has(target)) markSkipped(target);
  };
  function resolveEdge(target: string, edgeId: string | null, isTaken: boolean): void {
    if (terminal.has(target)) return;
    if (edgeId !== null) {
      // One arrival per edge per pass.
      if (resolved.has(edgeId)) {
        resolved.set(edgeId, isTaken);
        return;
      }
      const edge = edgesById.get(edgeId)?.edge;
      if (!isTaken && edge !== undefined && exitWaits(edge.source, target)) {
        held.add(edgeId);
        return;
      }
    }
    settleEdge(target, edgeId, isTaken);
  }
  const releaseSettledExits = (): void => {
    for (;;) {
      const settled = [...held]
        .map((id) => edgesById.get(id))
        .filter((entry) => entry !== undefined)
        .filter(({ edge }) => !exitWaits(edge.source, edge.target))
        .sort((a, b) => a.index - b.index);
      for (const id of held) if (!edgesById.has(id)) held.delete(id);
      if (settled.length === 0) return;
      settled.forEach(({ edge }) => settleEdge(edge.target, edge.id, false));
    }
  };
  const resetCycle = (loopEdge: WorkflowEdge): void => {
    const fromTarget = reach(loopEdge.target);
    const rearmed = new Set(loops.find((l) => l.edgeId === loopEdge.id)?.body ?? []);
    rearmed.add(loopEdge.source);
    rearmed.add(loopEdge.target);
    for (;;) {
      const more = [...fromTarget].filter(
        (id) =>
          !rearmed.has(id) &&
          terminal.get(id) === 'skipped' &&
          into(id).some((e) => !loopEdges.has(e.id) && rearmed.has(e.source)),
      );
      if (more.length === 0) break;
      more.forEach((id) => rearmed.add(id));
    }
    rearmed.forEach((id) => {
      terminal.delete(id);
      unrecorded.delete(id);
    });
    // A re-armed step arrives again at steps still waiting off the loop.
    rearmed.forEach((id) => {
      for (const edge of out(id)) {
        const waiting =
          !rearmed.has(edge.target) &&
          !terminal.has(edge.target) &&
          (pending.get(edge.target) ?? 0) > 0;
        if (loopEdges.has(edge.id) || !waiting || !resolved.delete(edge.id)) continue;
        pending.set(edge.target, (pending.get(edge.target) ?? 0) + 1);
        if (into(edge.target).some((e) => resolved.get(e.id) === true))
          taken.add(edge.target);
        else taken.delete(edge.target);
      }
    });
    rearmed.forEach((id) => {
      let count = 0;
      for (const edge of into(id)) {
        held.delete(edge.id);
        if (loopEdges.has(edge.id) || terminal.has(edge.source)) continue;
        resolved.delete(edge.id);
        count += 1;
      }
      pending.set(id, count);
      taken.delete(id);
    });
  };
  // A feedback correction round (`Engine::reset_for_correction`): the
  // corrected steps run first; the steps using their work wait, then rerun.
  const correction: { gate: { roots: Set<string>; gated: Set<string> } | null } = {
    gate: null,
  };
  const resetForCorrection = (
    roots: string[],
    affected: string[],
    refreshed: string[],
  ): void => {
    const named = new Set([...roots, ...affected].filter((id) => nodes.has(id)));
    // A skipped step that only uses the corrected work by reference, and
    // that no rerunning step routes to, cannot be reached by the reruns.
    const passedBy = new Set<string>();
    for (;;) {
      const more = [...named].filter(
        (id) =>
          !roots.includes(id) &&
          !passedBy.has(id) &&
          terminal.get(id) === 'skipped' &&
          into(id).every(
            (e) =>
              loopEdges.has(e.id) ||
              ((!named.has(e.source) || passedBy.has(e.source)) &&
                resolved.get(e.id) !== true),
          ),
      );
      if (more.length === 0) break;
      more.forEach((id) => passedBy.add(id));
    }
    const reset = new Set([...named].filter((id) => !passedBy.has(id)));
    reset.forEach((id) => {
      terminal.delete(id);
      unrecorded.delete(id);
      visits.set(id, 0);
    });
    // Reached only through a loop-back edge: a fresh allowance, no rerun.
    refreshed.filter((id) => nodes.has(id)).forEach((id) => visits.set(id, 0));
    // The loops the reruns can send round again, and the steps after them:
    // they wait for the loop to decide again.
    const looped = new Set<string>();
    const sentRound = new Set<string>();
    for (;;) {
      const more = workflow.edges.filter(
        (e) =>
          loopEdges.has(e.id) &&
          !sentRound.has(e.id) &&
          (reset.has(e.source) || looped.has(e.source)),
      );
      if (more.length === 0) break;
      for (const edge of more) {
        sentRound.add(edge.id);
        loops.find((l) => l.edgeId === edge.id)?.body.forEach((id) => looped.add(id));
        looped.add(edge.source);
        looped.add(edge.target);
      }
    }
    const after = new Set<string>();
    const frontier = [...looped];
    for (let id = frontier.pop(); id !== undefined; id = frontier.pop())
      for (const edge of out(id))
        if (
          !loopEdges.has(edge.id) &&
          !looped.has(edge.target) &&
          !reset.has(edge.target) &&
          refreshed.includes(edge.target) &&
          !after.has(edge.target)
        ) {
          after.add(edge.target);
          frontier.push(edge.target);
        }
    after.forEach((id) => {
      terminal.delete(id);
      unrecorded.delete(id);
    });
    for (const edge of workflow.edges) {
      const again =
        after.has(edge.target) && (looped.has(edge.source) || after.has(edge.source));
      if (reset.has(edge.source) || reset.has(edge.target) || again) held.delete(edge.id);
      if (!loopEdges.has(edge.id) && (reset.has(edge.source) || again))
        resolved.delete(edge.id);
    }
    after.forEach((id) => {
      const incoming = into(id).filter((e) => !loopEdges.has(e.id));
      pending.set(id, incoming.filter((e) => !resolved.has(e.id)).length);
      if (incoming.some((e) => resolved.get(e.id) === true)) taken.add(id);
      else taken.delete(id);
    });
    reset.forEach((id) => {
      const incoming = into(id).filter((e) => !loopEdges.has(e.id));
      pending.set(id, incoming.filter((e) => !resolved.has(e.id)).length);
      if (incoming.some((e) => resolved.get(e.id) === true)) taken.add(id);
      else taken.delete(id);
    });
    const rootSet = new Set(roots.filter((id) => nodes.has(id)));
    rootSet.forEach((id) => {
      pending.set(id, 0);
      taken.add(id);
    });
    correction.gate =
      rootSet.size > 0
        ? { roots: rootSet, gated: new Set([...reset].filter((id) => !rootSet.has(id))) }
        : null;
  };
  const settleGate = (id: string): void => {
    const gate = correction.gate;
    if (gate === null) return;
    gate.roots.delete(id);
    if (gate.roots.size === 0) correction.gate = null;
  };
  const loopLimit = (id: string): string =>
    `Loop limit exceeded at '${id}' (max ${String(maxVisits(id))} visits).`;
  /** Route a finished step; returns the run's failure, if this ends it. */
  const applyCompletion = (
    nodeId: string,
    outcome: Outcome,
    branch: boolean | null,
  ): string | null => {
    const node = nodes.get(nodeId);
    const isCondition = node?.type === 'condition';
    const takenLoop: WorkflowEdge[] = [];
    const takenNormal: WorkflowEdge[] = [];
    const untakenNormal: WorkflowEdge[] = [];
    // The way for a failure is not for a step that nobody finished.
    const unfinished = node !== undefined && missingIn(node) !== undefined;
    for (const edge of out(nodeId)) {
      const kind = edgeKind(edge.label);
      const isTaken =
        outcome === 'succeeded'
          ? isCondition
            ? (branch === true && kind === 'true') ||
              (branch === false && kind === 'false')
            : kind === 'success'
          : outcome === 'failed' && !unfinished && kind === 'failure';
      if (loopEdges.has(edge.id)) {
        if (isTaken) takenLoop.push(edge);
      } else (isTaken ? takenNormal : untakenNormal).push(edge);
    }
    let failure: string | null = null;
    for (const edge of takenLoop) {
      if ((visits.get(edge.target) ?? 0) < maxVisits(edge.target)) {
        resetCycle(edge);
        resolveEdge(edge.target, null, true);
      } else failure = loopLimit(edge.target);
    }
    if (failure !== null) return failure;
    let routed = false;
    for (const edge of takenNormal) {
      if (terminal.has(edge.target)) continue;
      const used = visits.get(edge.target) ?? 0;
      if (used > 0 && used >= maxVisits(edge.target)) return loopLimit(edge.target);
      routed = true;
      resolveEdge(edge.target, edge.id, true);
    }
    for (const edge of untakenNormal) {
      if (terminal.has(edge.target)) continue;
      if (takenLoop.length === 0) resolveEdge(edge.target, edge.id, false);
      else if (exitWaits(nodeId, edge.target)) held.add(edge.id);
    }
    if (outcome === 'failed' && !routed && takenLoop.length === 0) {
      const label = node?.label ?? nodeId;
      failure = unfinished
        ? `'${label}' ${NOT_FINISHED}`
        : takenNormal.length === 0
          ? `'${label}' failed, and no way is set for that.`
          : `'${label}' failed, and the way for that already ran.`;
    }
    releaseSettledExits();
    return failure;
  };

  for (const row of rows) {
    // `ROUND_NODE` in ./feedback.
    if (row.nodeId === '__feedback' && row.status === 'correcting') {
      const round = resultMetadata(row).feedbackRound;
      const list = (key: string): string[] => {
        const value: unknown = isRecord(round) ? round[key] : undefined;
        return Array.isArray(value)
          ? value.filter((v): v is string => typeof v === 'string')
          : [];
      };
      resetForCorrection(list('roots'), list('affected'), list('refreshed'));
      continue;
    }
    const outcome = TERMINAL_STATUSES[row.status];
    if (!nodes.has(row.nodeId) || outcome === undefined) continue;
    // A skip this replay already made is the one this row records.
    if (outcome === 'skipped' && terminal.get(row.nodeId) === 'skipped') {
      unrecorded.delete(row.nodeId);
      continue;
    }
    if (outcome === 'succeeded' || outcome === 'failed')
      visits.set(row.nodeId, (visits.get(row.nodeId) ?? 0) + 1);
    terminal.set(row.nodeId, outcome);
    settleGate(row.nodeId);
    if (outcome === 'cancelled') {
      error ??= 'Run cancelled.';
      continue;
    }
    if (stoppedHere(row)) {
      error ??= STOPPED_HERE;
      continue;
    }
    // Like the engine, keep replaying after a failure; the first one ends the run.
    error ??= applyCompletion(row.nodeId, outcome, branchOf(row));
  }
  if (start) {
    const reachable = reach(start.id);
    workflow.nodes.filter((n) => !reachable.has(n.id)).forEach((n) => markSkipped(n.id));
  }
  const readyNodes = (): string[] =>
    workflow.nodes
      .filter(
        (n) =>
          !terminal.has(n.id) &&
          (pending.get(n.id) ?? 0) === 0 &&
          taken.has(n.id) &&
          (visits.get(n.id) ?? 0) < maxVisits(n.id) &&
          !(correction.gate?.gated.has(n.id) ?? false) &&
          !asking.has(n.id),
      )
      .map((n) => n.id);
  // When nothing can run, release the waits no step can end any more (exits a
  // loop left waiting when it ended another way); a run still stuck fails.
  let ready = readyNodes();
  // Steps waiting for answers hold the run (the engine pauses for them).
  while (
    error === null &&
    ready.length === 0 &&
    asking.size === 0 &&
    workflow.nodes.some((n) => !terminal.has(n.id))
  ) {
    const waiting = workflow.nodes
      .filter((n) => !terminal.has(n.id))
      .flatMap((n) => {
        const edges = into(n.id);
        const settled =
          edges.length > 0 &&
          edges.every((e) => loopEdges.has(e.id) || terminal.has(e.source));
        return settled && (pending.get(n.id) ?? 0) > 0
          ? [
              {
                id: n.id,
                unresolved: edges
                  .filter((e) => !loopEdges.has(e.id) && !resolved.has(e.id))
                  .map((e) => e.id),
              },
            ]
          : [];
      });
    if (waiting.length === 0) {
      const stuck = workflow.nodes.filter((n) => !terminal.has(n.id)).map((n) => n.id);
      error = `The run cannot go on. These steps wait for something that never came: ${stuck.join(', ')}.`;
      break;
    }
    for (const { id, unresolved } of waiting) {
      unresolved.forEach((edgeId) => settleEdge(id, edgeId, false));
      while (!terminal.has(id) && (pending.get(id) ?? 0) > 0) settleEdge(id, null, false);
    }
    releaseSettledExits();
    ready = readyNodes();
  }
  return { ready, skipped: [...unrecorded], visits, asking: [...asking], error };
}
