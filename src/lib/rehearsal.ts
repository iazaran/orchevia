import { appActionChanges, appActionSaves } from './business-apps';
import { RECORD_VALUES, valuesOf, writesFile } from './file-step';
import type { AgentProfile } from './agents';
import { mayAct } from './ai-services';
import { referencedVariables } from './agents';
import { nestedBelow, nestedProgress } from './nested';
import rules from './rehearsal-rules.json';
import { isRecord, resultMetadata } from './run-controls';
import { stepLabel } from './run-report';
import {
  CHECK_FIELDS,
  checksFacts,
  classifyEdgeLabel,
  findLoopEdges,
  isMotif,
  programName,
  TICKET_FIELDS,
  type NodeConfig,
  type StoredNodeResult,
  type StoredRun,
  type StoredWorkflow,
  type Workflow,
  type WorkflowNode,
} from './workflow';

/**
 * A rehearsal reads real data and asks the real AI, but holds back what is sent,
 * published or changed: a step that would do so is only shown. Mirrors
 * `crates/core/src/rehearsal.rs`; `src/test/rehearsal.json` pins both.
 */
export type ShownReason =
  'asks' | 'waits' | 'sends' | 'changes' | 'app' | 'program' | 'depends' | 'untested';

/** Why, in the words of the start form and of the run. */
export const SHOWN_WHY: Record<ShownReason, string> = {
  asks: 'would ask you, and goes on',
  waits: 'would wait, and goes on',
  sends: 'would send something',
  changes: 'could change something',
  app: 'an app could do anything with it',
  program: 'this AI program cannot be held to only reading',
  depends: 'needs an answer that only a real run has',
  untested: 'past work has no answer for it',
};

const includes = (list: string, word: string): boolean => list.split(' ').includes(word);

const { plain, programs, acts: ACTS, things, verbs, tools } = rules;

/** Options that only change what is shown (`Program::allows`). */
function allows(options: string, option: string): boolean {
  const name = option.split('=')[0] ?? option;
  if (includes(options, name)) return true;
  // `-5`, `-n5`, `-U3`, or several in one: `-sb`.
  const [, letters = '', number = ''] = /^-([A-Za-z]*)(\d*)$/.exec(name) ?? [];
  return (
    letters + number !== '' &&
    (number === '' || letters.length <= 1) &&
    letters.split('').every((letter) => includes(options, `-${letter}`))
  );
}

/** Whether a command only reads (`only_reads`). */
export function commandOnlyReads(executable: string, args: readonly string[]): boolean {
  if (/[/\\]/.test(executable)) return false;
  const program = programName(executable);
  if (includes(plain, program)) return true;
  const known = Object.entries(programs).find(([name]) => name === program)?.[1];
  const words = args.map((arg) => arg.trim());
  if (known === undefined || words.length < known.words) return false;
  if (!known.commands.includes(words.slice(0, known.words).join(' '))) return false;
  let names = false;
  return words.slice(known.words).every((word) => {
    if (word.includes('%G')) return false;
    names ||= word === '--';
    return names || word === '-' || !word.startsWith('-') || allows(known.options, word);
  });
}

/** The first word of `sendMessage`, `send-message` or `Send`. */
const firstWord = (name: string): string =>
  (/^\p{L}+/u.exec(name)?.[0] ?? '')
    .replace(/(\p{Ll})\p{Lu}[\s\S]*$/u, '$1')
    .toLowerCase();

/** The letters that an address writes as numbers: `/%73end` is `/send`. */
const decoded = (address: string): string =>
  address.replace(/%([0-9a-f]{2})/gi, (number, code: string) => {
    const letter = String.fromCharCode(Number.parseInt(code, 16));
    return /[a-z0-9]/i.test(letter) ? letter : number;
  });

/** Whether an address names an action: `/sendMessage`, `?action=delete`. */
export function addressActs(address: string): boolean {
  const text = decoded(
    address.replace(/\{\{[\s\S]*?(?:\}\}|$)/g, '').split('#')[0] ?? '',
  );
  const [before = '', ...after] = text.split('?');
  const [host = '', ...path] = before.replace(/^[\s\S]*?:\/\//, '').split('/');
  if (['hook', 'hooks', 'webhook', 'webhooks'].includes(firstWord(host))) return true;
  const does = (part: string, thing: boolean): boolean =>
    part.split(/[.:,]/).some((name) => {
      const word = firstWord(name);
      return (
        includes(ACTS, word) &&
        !(thing && name.length === word.length && includes(things, word))
      );
    });
  const parts = path.filter((part) => part !== '');
  return (
    parts.some((part, index) => does(part, index < parts.length - 1)) ||
    after
      .join('?')
      .split('&')
      .some((pair) => {
        const [name = '', ...value] = pair.split('=');
        return includes(verbs, name.toLowerCase()) && does(value.join('='), false);
      })
  );
}

/** Whether the name of a tool says that it only reads: `jira_get_issue`. */
export function readingTool(name: string): boolean {
  const words: string[] = [];
  for (let rest = name.trim(); rest !== '';) {
    const word = firstWord(rest);
    words.push(word);
    rest = rest.slice(Math.max(1, word.length));
  }
  return (
    words.some((word) => includes(tools, word)) &&
    !words.some((word) => includes(ACTS, word))
  );
}

type Program = Pick<AgentProfile, 'adapter' | 'executable' | 'connection'>;

/** Whether Orchevia can hold this AI to reading. */
export const canOnlyRead = (profile: Program): boolean =>
  // The person can say that an agent of another system only answers.
  (profile.adapter === 'direct' && !mayAct(profile.connection)) ||
  ((profile.adapter === 'claude' || profile.adapter === 'codex') &&
    // A path can lead to any program with that name.
    !/[/\\]/.test(profile.executable ?? '') &&
    programName(profile.executable?.trim() || profile.adapter) === profile.adapter);

/** Why another AI suggests no repair of a failed run (`NEEDS_A_READER`). */
export const NEEDS_A_READER =
  'What the failed step printed can hold words of others, so a repair needs an AI that Orchevia can hold to reading: Claude Code, Codex or an AI service.';

/**
 * Whether Orchevia itself sees that a step only reads. What a workflow says of
 * itself with `onlyReads` does not count: it can come from somebody else.
 */
export function isSeenToRead(node: WorkflowNode): boolean {
  const { onlyReads: _said, ...config } = node.config;
  return shownReason({ ...node, config }, undefined) === null;
}

/** Whether it is up to the person to say that this step only reads. */
export const mayOnlyRead = (node: WorkflowNode): boolean =>
  ['command', 'http', 'mcp', 'ticket'].includes(node.type) &&
  // What an action of an app does is known.
  node.config.appAction === undefined &&
  (node.config.onlyReads === true || !isSeenToRead(node));

/** Why a rehearsal only shows this step, or null: it really does it. */
export function shownReason(
  node: WorkflowNode,
  profile: Program | undefined,
): ShownReason | null {
  const { config } = node;
  const marked = config.onlyReads === true;
  switch (node.type) {
    case 'approval':
      return 'asks';
    case 'wait':
      return 'waits';
    case 'message':
      return config.draft === undefined ? 'sends' : 'changes';
    case 'file':
      return writesFile(config.file) ? 'changes' : null;
    case 'http':
      // The list of apps knows what an action does, whatever the step says.
      if (config.appAction !== undefined)
        return appActionChanges(config.appAction) || appActionSaves(config.appAction)
          ? 'changes'
          : null;
      return marked ||
        (config.publishes !== true &&
          (config.http?.method ?? 'get') === 'get' &&
          !addressActs(config.http?.url ?? ''))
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
    case 'ticket': {
      const tool = (config.mcpTool ?? '').trim();
      return marked || tool === '' || readingTool(tool) ? null : 'app';
    }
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

/** Stands for the values of a ticket that nobody read. */
const TICKET = 'ticket.';

const readsTicket = (node: WorkflowNode): boolean =>
  node.type === 'ticket' || node.config.githubOp?.op === 'issueDetails';

/** Why each step is only shown, as far as this is known before the run (`plan`). */
export function shownSteps(
  workflow: Workflow,
  profiles: readonly AgentProfile[],
): Map<string, ShownReason> {
  const why = new Map<string, ShownReason>();
  const unknown = new Set<string>();
  for (let known = -1; known < why.size;) {
    known = why.size;
    for (const node of workflow.nodes) {
      if (why.has(node.id)) continue;
      const profile = profiles.find((p) => p.id === node.config.agentProfileId);
      const reason =
        shownReason(node, profile) ??
        (dependsOnUnknown(node, unknown) ? 'depends' : null);
      if (reason === null) continue;
      why.set(node.id, reason);
      if (['message', 'wait', 'approval', 'condition'].includes(node.type)) continue;
      unknown.add(node.id);
      if (readsTicket(node)) unknown.add(TICKET);
    }
  }
  return why;
}

export interface PlannedStep {
  key: string;
  label: string;
  /** Absent: a rehearsal really does the step. */
  shown?: ShownReason;
  /** The person can say that this step only reads. */
  markable?: boolean;
  /** Really done because the person said that the step only reads. */
  marked?: boolean;
}

/** What a rehearsal does with every step, also of the workflows it runs. */
export function rehearsalPlan(
  workflow: Workflow,
  find: (id: string) => Workflow | undefined,
  profiles: readonly AgentProfile[],
): PlannedStep[] {
  return [workflow, ...nestedBelow(workflow, find).values()].flatMap((w) => {
    const why = shownSteps(w, profiles);
    return w.nodes
      .filter(
        (node) =>
          !['start', 'end', 'condition', 'workflow'].includes(node.type) ||
          (node.type === 'workflow' && why.has(node.id)),
      )
      .map((node) => {
        const shown = why.get(node.id);
        const label = stepLabel(node.id, node.label);
        return {
          key: `${w.id}/${node.id}`,
          label: w === workflow ? label : `${w.name}: ${label}`,
          ...(shown === undefined
            ? node.config.onlyReads === true && { marked: true }
            : { shown, ...(mayOnlyRead(node) && { markable: true }) }),
        };
      });
  });
}

/** The way a rehearsal takes at a condition nobody can answer (`way`). */
export function wayOn(workflow: Workflow, nodeId: string): boolean {
  const back = findLoopEdges(workflow);
  const leadsOn = (answer: 'true' | 'false'): boolean =>
    workflow.edges.some(
      (edge) =>
        edge.source === nodeId &&
        !back.has(edge.id) &&
        classifyEdgeLabel(edge.label) === answer,
    );
  return leadsOn('true') || !leadsOn('false');
}

const same = (a: unknown, b: unknown): boolean => {
  if (!isRecord(a) || !isRecord(b))
    return Array.isArray(a) && Array.isArray(b)
      ? a.length === b.length && a.every((item, index) => same(item, b[index]))
      : a === b;
  const names = [...new Set([...Object.keys(a), ...Object.keys(b)])];
  return names.every((name) => same(a[name], b[name]));
};

/** What decides what a step does, and so whether it only reads. */
const DOES = [
  'executable',
  'args',
  'scriptFile',
  'workingDir',
  'http',
  'mcpServerId',
  'mcpTool',
  'mcpArgs',
  'ticketKey',
] as const;

/** A step that does something else has to be marked again as one that “only
 * reads” or “stays on this computer”. */
export function keepMark(before: NodeConfig, after: NodeConfig): NodeConfig {
  if (DOES.every((name) => same(before[name], after[name]))) return after;
  const { onlyReads, staysLocal, ...config } = after;
  return {
    ...config,
    // Set together with what the step does, a mark is about the new work.
    ...(onlyReads !== undefined && before.onlyReads === undefined && { onlyReads }),
    ...(staysLocal !== undefined && before.staysLocal === undefined && { staysLocal }),
  };
}

/**
 * Take back every “This step only reads” and “This step stays on this
 * computer” that the person did not give to this very step: a file or a draft
 * cannot say so about itself (`keep_marks`).
 */
export const keepMarks = (workflow: Workflow, known?: Workflow): Workflow => ({
  ...workflow,
  nodes: workflow.nodes.map((node) => {
    if (node.config.onlyReads === undefined && node.config.staysLocal === undefined)
      return node;
    const old = known?.nodes.find((n) => n.id === node.id);
    if (old?.type === node.type && same(old.config, node.config)) return node;
    const { onlyReads: _reads, staysLocal: _stays, ...config } = node.config;
    return { ...node, config };
  }),
});

/** A workflow that only collects news has nothing to rehearse. */
export const canRehearse = (workflow: Workflow): boolean => !isMotif(workflow);

/** Whether a workflow, or one that it runs, changed after a rehearsal began. */
export function changedSince(
  run: Pick<StoredRun, 'workflowId' | 'startedAt'>,
  saved: readonly StoredWorkflow[],
): boolean {
  const find = (id: string): StoredWorkflow | undefined => saved.find((w) => w.id === id);
  const now = find(run.workflowId);
  if (now === undefined) return false;
  const below = nestedBelow(now.definition, (id) => find(id)?.definition);
  return [now, ...[...below.keys()].map(find)].some(
    (w) => w !== undefined && Date.parse(w.updatedAt) > Date.parse(run.startedAt),
  );
}

/** What a step would have done, as its result keeps it. */
export interface Rehearsed {
  reason: ShownReason;
  /** One line, such as “Send “News” to your Inbox”. */
  what: string;
  text: string;
  /** Nobody knows its answer before a real run. */
  unknown: boolean;
  /** What steps after it use of that answer, besides its text. */
  names?: string[];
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

/** Whether nobody knows the answer of this step (`has_no_answer`). */
export const hasNoAnswer = (row: StoredNodeResult): boolean =>
  rehearsed(row)?.unknown === true || resultMetadata(row).unknownAnswer === true;

/** How many steps of a run were only shown, also in the runs it started. */
export const heldBack = (rows: readonly StoredNodeResult[]): number =>
  rows.reduce((sum, row) => sum + (rehearsed(row) === null ? 0 : 1) + heldBelow(row), 0);

/** The same for the runs that one step started. */
export const heldBelow = (row: StoredNodeResult): number =>
  (nestedProgress(row)?.results ?? []).reduce(
    (sum, item) => sum + (item.heldBack ?? 0),
    0,
  );

/** The names that a step gives to the steps after it, besides its result. An app
 * gives its own ones (`names_of`). */
export const namesOf = (node: WorkflowNode): string[] => [
  ...[...valuesOf(node), ...(checksFacts(node) ? CHECK_FIELDS : [])].map(
    (name) => `node.${node.id}.${name}`,
  ),
  ...(readsTicket(node) ? TICKET_FIELDS.map((name) => `${TICKET}${name}`) : []),
];

/** The names of `namesOf` whose values nobody knows, in the result of a step. */
export function unknownNames(row: StoredNodeResult): string[] {
  const { rehearsed: about } = resultMetadata(row);
  if (!isRecord(about) || !Array.isArray(about.names)) return [];
  return about.names.filter((name) => typeof name === 'string');
}

/** The steps that were only shown and whose answer nobody knows. */
export function unknownAnswers(
  workflow: Workflow,
  rows: readonly StoredNodeResult[],
): Set<string> {
  const latest = new Map(rows.map((row) => [row.nodeId, row]));
  const unknown = new Set(
    [...latest].filter(([, row]) => hasNoAnswer(row)).map(([id]) => id),
  );
  if (workflow.nodes.some((node) => readsTicket(node) && unknown.has(node.id)))
    unknown.add(TICKET);
  for (const [id, row] of latest)
    // Its table was looked into.
    if (unknown.has(id) && isRecord(resultMetadata(row).recordsKept))
      for (const name of RECORD_VALUES) unknown.add(known(`node.${id}.${name}`));
  return unknown;
}

/** Stands among the unknown answers for a value that is known all the same. */
export const known = (name: string): string => `known ${name}`;

/** Whether a step uses the answer of one of `unknown`. */
export function dependsOnUnknown(
  node: WorkflowNode,
  unknown: ReadonlySet<string>,
): boolean {
  if (unknown.size === 0 || node.type === 'agent') return false;
  const names =
    node.type === 'condition'
      ? (node.config.condition?.clauses ?? []).map((clause) => clause.left.trim())
      : referencedVariables(JSON.stringify(node.config));
  return names.some((name) => {
    if (name.startsWith(TICKET)) return unknown.has(TICKET);
    if (!name.startsWith('node.')) return false;
    // A step that was only shown counts as done, so its status is known.
    const [, id = '', field = 'output'] = name.split('.');
    return (
      !['status', 'exitCode', 'visits'].includes(field) &&
      !unknown.has(known(name)) &&
      unknown.has(id)
    );
  });
}

/** What the steps after a step that was only shown read as its answer. */
export const noAnswer = (label: string): string =>
  `(Only a real run knows the answer of “${label}”.)`;
