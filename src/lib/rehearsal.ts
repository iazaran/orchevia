import type { AgentProfile } from './agents';
import { referencedVariables } from './agents';
import { nestedBelow } from './nested';
import { isRecord, resultMetadata } from './run-controls';
import { stepLabel } from './run-report';
import {
  isMotif,
  programName,
  type StoredNodeResult,
  type Workflow,
  type WorkflowNode,
} from './workflow';

/**
 * A rehearsal reads real data and asks the real AI, but nothing is sent,
 * published or changed: a step that would do so is only shown. Mirrors
 * `crates/core/src/rehearsal.rs`; `src/test/rehearsal.json` pins both.
 */
export type ShownReason =
  'asks' | 'waits' | 'sends' | 'changes' | 'app' | 'program' | 'depends';

/** Why, in the words of the start form and of the run. */
export const SHOWN_WHY: Record<ShownReason, string> = {
  asks: 'would ask you, and goes on',
  waits: 'would wait, and goes on',
  sends: 'would send something',
  changes: 'could change something',
  app: 'an app could do anything with it',
  program: 'this AI program cannot be held to only reading',
  depends: 'needs an answer that only a real run has',
};

const includes = (list: string, word: string): boolean => list.split(' ').includes(word);

/** Commands that only read, whatever their arguments are. */
function commandOnlyReads(executable: string, args: readonly string[]): boolean {
  const words = args.map((arg) => arg.trim());
  const [first = '', second = ''] = words;
  if (
    /[/\\]/.test(executable) ||
    words.some((word) => word.startsWith('--output') || word === '--web' || word === '-w')
  )
    return false;
  const program = programName(executable);
  if (includes('ls cat head tail wc pwd whoami uname df du echo', program)) return true;
  if (program === 'git')
    return includes('status diff log show rev-parse ls-files blame shortlog', first);
  if (program !== 'gh') return false;
  const reads: Record<string, string> = {
    pr: 'view diff list checks status',
    issue: 'view list status',
    run: 'view list',
    repo: 'view list',
    release: 'view list',
  };
  return Object.hasOwn(reads, first) && includes(reads[first] ?? '', second);
}

/** Whether Orchevia can hold this AI to reading. */
export const canOnlyRead = (profile: Pick<AgentProfile, 'adapter'>): boolean =>
  ['direct', 'claude', 'codex'].includes(profile.adapter);

/** Whether it is up to the person to say that this step only reads. */
export const mayOnlyRead = (node: WorkflowNode): boolean => {
  if (!['command', 'http', 'mcp'].includes(node.type)) return false;
  const { onlyReads, ...config } = node.config;
  return onlyReads === true || shownReason({ ...node, config }, undefined) !== null;
};

/** Why a rehearsal only shows this step, or null: it really does it. */
export function shownReason(
  node: WorkflowNode,
  profile: Pick<AgentProfile, 'adapter'> | undefined,
): ShownReason | null {
  const { config } = node;
  const marked = config.onlyReads === true;
  switch (node.type) {
    case 'approval':
      return 'asks';
    case 'wait':
      return 'waits';
    case 'message':
      return 'sends';
    case 'http':
      return marked ||
        (config.publishes !== true && (config.http?.method ?? 'get') === 'get')
        ? null
        : 'sends';
    case 'command':
      return marked ||
        (config.scriptFile === undefined &&
          config.publishes !== true &&
          commandOnlyReads(config.executable ?? '', config.args ?? []))
        ? null
        : 'changes';
    case 'mcp':
      return marked ? null : 'app';
    case 'git':
      return includes(
        'branchCreate checkout stage commit worktreeAdd worktreeRemove',
        config.gitOp?.op ?? '',
      )
        ? 'changes'
        : null;
    case 'github':
      return includes(
        'createPr postComment commentIssue runWorkflow',
        config.githubOp?.op ?? '',
      )
        ? 'sends'
        : null;
    case 'agent':
      return profile !== undefined && !canOnlyRead(profile) ? 'program' : null;
    default:
      return null;
  }
}

export interface PlannedStep {
  key: string;
  label: string;
  /** Absent: a rehearsal really does the step. */
  shown?: ShownReason;
  /** Really done because the person said that the step only reads. */
  marked?: boolean;
}

/** What a rehearsal does with every step, also of the workflows it runs. */
export function rehearsalPlan(
  workflow: Workflow,
  find: (id: string) => Workflow | undefined,
  profiles: readonly AgentProfile[],
): PlannedStep[] {
  return [workflow, ...nestedBelow(workflow, find).values()].flatMap((w) =>
    w.nodes
      .filter((node) => !['start', 'end', 'condition', 'workflow'].includes(node.type))
      .map((node) => {
        const profile = profiles.find((p) => p.id === node.config.agentProfileId);
        const shown = shownReason(node, profile);
        const label = stepLabel(node.id, node.label);
        return {
          key: `${w.id}/${node.id}`,
          label: w === workflow ? label : `${w.name}: ${label}`,
          ...(shown === null
            ? node.config.onlyReads === true && { marked: true }
            : { shown }),
        };
      }),
  );
}

/** A workflow that only collects news has nothing to rehearse. */
export const canRehearse = (workflow: Workflow): boolean => !isMotif(workflow);

/** What a step would have done, as its result keeps it. */
export interface Rehearsed {
  reason: ShownReason;
  /** One line, such as “Send “News” to your Inbox”. */
  what: string;
  text: string;
  /** Nobody knows its answer before a real run. */
  unknown: boolean;
}

export function rehearsed(row: StoredNodeResult): Rehearsed | null {
  const value = resultMetadata(row).rehearsed;
  if (!isRecord(value)) return null;
  const { reason, what, text, unknown } = value;
  if (typeof reason !== 'string' || !Object.hasOwn(SHOWN_WHY, reason)) return null;
  return {
    reason: reason as ShownReason,
    what: typeof what === 'string' ? what : '',
    text: typeof text === 'string' ? text : '',
    unknown: unknown === true,
  };
}

/** The steps that were only shown and whose answer nobody knows. */
export function unknownAnswers(rows: readonly StoredNodeResult[]): Set<string> {
  const latest = new Map(rows.map((row) => [row.nodeId, row]));
  return new Set(
    [...latest].filter(([, row]) => rehearsed(row)?.unknown === true).map(([id]) => id),
  );
}

/** Whether a step uses the answer of one of `unknown`. */
export function dependsOnUnknown(
  node: WorkflowNode,
  unknown: ReadonlySet<string>,
): boolean {
  if (unknown.size === 0 || node.type === 'agent' || node.type === 'condition')
    return false;
  return referencedVariables(JSON.stringify(node.config)).some((name) => {
    if (!name.startsWith('node.')) return false;
    const [, id = '', field = 'output'] = name.split('.');
    return field === 'output' && unknown.has(id);
  });
}

/** What the steps after a step that was only shown read as its answer. */
export const noAnswer = (label: string): string =>
  `(Only a real run knows the answer of “${label}”.)`;
