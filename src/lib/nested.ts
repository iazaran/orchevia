/**
 * A step that runs another workflow, once or for each item of a list. Twin of
 * `crates/core/src/nested.rs`; `src/test/nested-parity.json` pins both to the
 * same answers.
 */
import { fileBeside } from './project-file-name';
import { clauseOp } from './conditions';
import { trimLikeRust } from './trim';
import { issueLine, validateWorkflowLocal } from './workflow';
import type {
  ItemFailure,
  StoredNodeResult,
  StoredRun,
  ValidationIssue,
  Workflow,
  WorkflowNode,
} from './workflow';

/** Workflows below the first one: A runs B, B runs C, C runs D. */
export const MAX_NESTED_DEPTH = 3;
/** Items one step goes through. */
export const MAX_NESTED_ITEMS = 50;

/** What only the other workflows can tell, on top of `VALIDATION_CODES`. */
export const NESTED_CODES = [
  'nested-workflow-missing',
  'nested-workflow-loop',
  'nested-workflow-depth',
  'nested-workflow-invalid',
  'nested-input-missing',
  'nested-input-unknown',
] as const;
type NestedCode = (typeof NESTED_CODES)[number];

/** The step a run was started by (`Origin` in the core). */
export interface NestedOrigin {
  parentRunId: string;
  nodeId: string;
  resultId: number;
  /** 0-based place in the list. */
  index: number;
  total: number;
  item?: string;
  /** Inputs that a step made up, such as the answer of an AI. */
  made?: string[];
  /** Inputs with words of a mail, or with what a mail chose. */
  theirs?: string[];
}

/** Why a run waits: a run it started waits for the person. */
export interface ChildPause {
  runId: string;
  since: string;
}

export interface NestedItemResult {
  runId?: string;
  status: 'running' | 'paused' | 'succeeded' | 'failed';
  output?: string;
  error?: string;
  /** Kept from the run this one recovers; nothing ran again. */
  reused?: boolean;
  /** Its answer is that of a step which a rehearsal only showed. */
  unknown?: boolean;
  /** How many steps of its run a rehearsal only showed. */
  heldBack?: number;
  /** The person chose there that nothing goes on. */
  stopped?: boolean;
}

/** Where a step is, kept as `nested` in its result's metadata. */
export interface NestedProgress {
  workflowId: string;
  workflowName: string;
  /** The list as it was when the step started; absent without one. */
  items?: string[];
  onItemFailure: ItemFailure;
  results: NestedItemResult[];
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const isText = (value: unknown): boolean =>
  value === undefined || typeof value === 'string';

/** Whether stored metadata has the shape that the core reads back. */
/** What a step notes about the workflows that it started, when it is that. */
export const asProgress = (value: unknown): NestedProgress | null =>
  isProgress(value) ? value : null;

function isProgress(value: unknown): value is NestedProgress {
  if (!isRecord(value) || typeof value.workflowName !== 'string') return false;
  const { items, results } = value;
  return (
    (items === undefined ||
      (Array.isArray(items) && items.every((item) => typeof item === 'string'))) &&
    Array.isArray(results) &&
    results.every(
      (result) =>
        isRecord(result) &&
        ['running', 'paused', 'succeeded', 'failed'].includes(String(result.status)) &&
        isText(result.runId) &&
        isText(result.output) &&
        isText(result.error),
    )
  );
}

/**
 * Where a step that runs a workflow is, or null for any other row. Data that
 * does not fit counts as none: a dry run before 1.1.0 could store anything.
 */
export function nestedProgress(row: StoredNodeResult | undefined): NestedProgress | null {
  if (!row?.structuredJson?.includes('"nested"')) return null;
  try {
    const value: unknown = JSON.parse(row.structuredJson);
    return isRecord(value) ? asProgress(value.nested) : null;
  } catch {
    return null;
  }
}

/**
 * Whether the person stopped the run of the last item, so that nothing goes on:
 * no item after it, and no step after this one (`Progress::stopped`).
 */
export function itemStopped(progress: NestedProgress | null): boolean {
  return progress?.results.at(-1)?.stopped === true;
}

/** Whether the items after a failed one do not start (`Progress::ends_early`). */
export function endsEarly(progress: NestedProgress): boolean {
  const failed = progress.results.at(-1)?.status === 'failed';
  return itemStopped(progress) || (failed && progress.onItemFailure === 'stop');
}

/** Whether a step of another run started this one. */
export function isNestedRun(run: StoredRun): boolean {
  return run.execution?.nested !== undefined;
}

/**
 * The run below that holds this one, when the person has nothing to decide
 * here: its approval or question is answered in that run.
 */
export function heldBy(run: StoredRun): string | null {
  if (run.status !== 'paused' || run.execution?.questionsPause !== undefined) return null;
  return run.execution?.childPause?.runId ?? null;
}

/** The steps of a workflow that run another one, with its id (may be blank). */
export function nestedSteps(workflow: Workflow): { node: WorkflowNode; id: string }[] {
  return workflow.nodes
    .filter((node) => node.type === 'workflow')
    .map((node) => ({ node, id: trimLikeRust(node.config.workflowId ?? '') }));
}

/** The steps whose reply a strict condition of the workflow reads. */
export function strictSources(workflow: Workflow): Set<string> {
  const clauses = workflow.nodes.flatMap((n) => n.config.condition?.clauses ?? []);
  return new Set(
    clauses
      .filter((clause) => clauseOp(clause) === 'verdictIs')
      .map(
        (clause) =>
          /^node\.(.+?)(?:\.output)?$/.exec(trimLikeRust(clause.left))?.[1] ?? '',
      ),
  );
}

export type WorkflowLookup = (id: string) => Workflow | undefined;

/** Every workflow below one, by id. One that is not there is left out. */
export function nestedBelow(
  workflow: Workflow,
  lookup: WorkflowLookup,
): Map<string, Workflow> {
  const tree = new Map<string, Workflow>();
  const open = nestedSteps(workflow).map((step) => step.id);
  for (let id = open.pop(); id !== undefined; id = open.pop()) {
    if (id === '' || id === workflow.id || tree.has(id)) continue;
    const found = lookup(id);
    if (found === undefined) continue;
    open.push(...nestedSteps(found).map((step) => step.id));
    tree.set(id, found);
  }
  return tree;
}

/**
 * The steps whose workflow, or one that it runs, is not the one it was
 * (`changed_below`).
 */
export function changedBelow(
  workflow: Workflow,
  then: readonly Workflow[],
  now: readonly Workflow[],
  isDifferent: (before: Workflow, now: Workflow) => boolean,
): string[] {
  const other = new Set(
    now
      .filter((w) => {
        const before = then.find((one) => one.id === w.id);
        return before === undefined || isDifferent(before, w);
      })
      .map((w) => w.id),
  );
  const runsOne = (w: Workflow): boolean =>
    nestedSteps(w).some(({ id }) => other.has(id));
  for (;;) {
    const more = now.filter((w) => !other.has(w.id) && runsOne(w));
    if (more.length === 0) break;
    more.forEach((w) => other.add(w.id));
  }
  return nestedSteps(workflow)
    .filter(({ id }) => other.has(id))
    .map(({ node }) => node.id);
}

/** Workflows, other than itself, with a step that runs `id`. */
export function workflowsUsing(
  id: string,
  workflows: readonly { id: string; name: string; definition: Workflow }[],
): string[] {
  return workflows
    .filter(
      (w) => w.id !== id && nestedSteps(w.definition).some((step) => step.id === id),
    )
    .map((w) => w.name);
}

/** Levels from `id` down, counting itself, or the last workflow of a loop. */
function levels(
  id: string,
  first: Workflow,
  tree: ReadonlyMap<string, Workflow>,
  above: readonly string[],
): number | { loop: string } {
  if (id === first.id || above.includes(id)) return { loop: above.at(-1) ?? '' };
  const workflow = tree.get(id);
  if (workflow === undefined) return 0;
  let below = 0;
  for (const step of nestedSteps(workflow)) {
    const found = levels(step.id, first, tree, [...above, id]);
    if (typeof found !== 'number') return found;
    below = Math.max(below, found);
  }
  return below + 1;
}

/** What the values of a step leave open or name wrongly for `target`. */
function inputIssues(node: WorkflowNode, target: Workflow): [NestedCode, string][] {
  const values = node.config.workflowInputs ?? {};
  // A name such as `constructor` is on every object, so ask for its own value.
  const value = (name: string): string =>
    Object.hasOwn(values, name) ? trimLikeRust(values[name] ?? '') : '';
  const issues: [NestedCode, string][] = [];
  const inputs = target.inputs ?? [];
  for (const input of inputs) {
    if (
      input.required === true &&
      trimLikeRust(input.default ?? '') === '' &&
      value(input.name) === ''
    )
      issues.push([
        'nested-input-missing',
        `'${target.name}' needs a value for '${input.name}'.`,
      ]);
  }
  for (const name of Object.keys(values).sort()) {
    if (value(name) !== '' && !inputs.some((input) => input.name === name))
      issues.push([
        'nested-input-unknown',
        `'${target.name}' has no input '${name}'. Remove this value.`,
      ]);
  }
  return issues;
}

/** Why a workflow below cannot run, or null when it and those below it can. */
function notReady(
  workflow: Workflow,
  tree: ReadonlyMap<string, Workflow>,
  seen: Set<string>,
): string | null {
  if (seen.has(workflow.id)) return null;
  seen.add(workflow.id);
  const steps = nestedSteps(workflow);
  const own = validateWorkflowLocal(workflow).find((i) => i.severity === 'error');
  let problem = own && issueLine(workflow, own);
  for (const { node, id } of steps) {
    if (problem !== undefined) break;
    const target = tree.get(id);
    problem =
      target === undefined
        ? 'A step runs a workflow that is not there.'
        : inputIssues(node, target)[0]?.[1];
  }
  if (problem !== undefined) return `'${workflow.name}' is not ready to run: ${problem}`;
  for (const { id } of steps) {
    const target = tree.get(id);
    const below = target === undefined ? null : notReady(target, tree, seen);
    if (below !== null) return below;
  }
  return null;
}

/**
 * Check the steps that run other workflows, with those workflows at hand. Blank
 * steps and a step that names its own workflow are left to
 * `validateWorkflowLocal`.
 */
export function checkNested(
  workflow: Workflow,
  lookup: WorkflowLookup,
): ValidationIssue[] {
  const tree = nestedBelow(workflow, lookup);
  const issues: ValidationIssue[] = [];
  for (const { node, id } of nestedSteps(workflow)) {
    if (id === '' || id === workflow.id) continue;
    const error = (code: NestedCode, message: string): void => {
      issues.push({ code, message, severity: 'error', nodeId: node.id });
    };
    const target = tree.get(id);
    if (target === undefined) {
      const file = fileBeside(id);
      error(
        'nested-workflow-missing',
        file === null
          ? 'The workflow this step runs is not there any more. Choose another one.'
          : `This step runs ${file}. Open that file from the project folder too, or choose another workflow.`,
      );
      continue;
    }
    const deep = levels(id, workflow, tree, []);
    if (typeof deep !== 'number') {
      const last = tree.get(deep.loop) ?? target;
      error(
        'nested-workflow-loop',
        `This would never end: '${last.name}' runs a workflow that it was started by.`,
      );
      continue;
    }
    if (deep > MAX_NESTED_DEPTH) {
      error(
        'nested-workflow-depth',
        `'${target.name}' runs workflows that run workflows, ${String(deep)} levels deep. At most ${String(MAX_NESTED_DEPTH)} are allowed.`,
      );
      continue;
    }
    for (const [code, message] of inputIssues(node, target)) error(code, message);
    const problem = notReady(target, tree, new Set());
    if (problem !== null) error('nested-workflow-invalid', problem);
  }
  return issues;
}

/**
 * Why this workflow cannot be saved: it would run itself through others, or
 * too many of them. Everything else can be finished later.
 */
export function nestedSaveProblem(
  workflow: Workflow,
  lookup: WorkflowLookup,
): string | null {
  if (nestedSteps(workflow).some((step) => step.id !== '' && step.id === workflow.id))
    return 'A workflow cannot run itself.';
  const issue = checkNested(workflow, lookup).find(
    (i) => i.code === 'nested-workflow-loop' || i.code === 'nested-workflow-depth',
  );
  return issue?.message ?? null;
}

function jsonItems(text: string): string[] | null {
  try {
    const value = JSON.parse(text) as unknown;
    if (!Array.isArray(value)) return null;
    return value.map((item: unknown) =>
      typeof item === 'string' ? item : JSON.stringify(item),
    );
  } catch {
    return null;
  }
}

/** The insides of the text's ``` blocks. */
function codeBlocks(text: string): string[] {
  const blocks: string[] = [];
  let open: string[] | null = null;
  for (const line of text.split(/\r?\n/)) {
    if (trimLikeRust(line).startsWith('```')) {
      if (open === null) open = [];
      else {
        blocks.push(open.join('\n'));
        open = null;
      }
    } else open?.push(line);
  }
  return blocks;
}

function isJsonObject(text: string): boolean {
  try {
    const value = JSON.parse(text) as unknown;
    return typeof value === 'object' && value !== null && !Array.isArray(value);
  } catch {
    return false;
  }
}

/**
 * The items of a list: a JSON list, alone or in a code block (the last one
 * counts, as AI steps put it at the end), or else one item for each line.
 */
export function listItems(source: string): { items: string[] } | { error: string } {
  let text = trimLikeRust(source);
  const blocks = codeBlocks(text);
  let items = jsonItems(text);
  for (const block of [...blocks].reverse()) items ??= jsonItems(trimLikeRust(block));
  if (items === null) {
    // A text that is one code block is read without its marks.
    if (text.startsWith('```') && text.endsWith('```') && blocks.length === 1)
      text = trimLikeRust(blocks[0] ?? '');
    if (text.startsWith('[') && text.endsWith(']'))
      return { error: 'The list starts like a JSON list but cannot be read as one.' };
    if (isJsonObject(text))
      return {
        error:
          'The list is a single JSON object. Give a JSON list, or one item for each line.',
      };
    items = text
      .split('\n')
      .map((line) => trimLikeRust(trimLikeRust(line).replace(/^[-*•] /, '')))
      .filter((line) => line !== '');
  }
  if (items.length > MAX_NESTED_ITEMS)
    return {
      error: `The list has ${String(items.length)} items. A step goes through at most ${String(MAX_NESTED_ITEMS)}.`,
    };
  return { items };
}

/** What a step says, as people read it. Later steps get the recorded output. */
export function readableOutput(row: StoredNodeResult): string {
  const progress = nestedProgress(row);
  return (progress && listReport(progress, row.stdout)) ?? row.stdout;
}

/** A list result as people read it: one part for each item. */
export function listReport(progress: NestedProgress, output: string): string | null {
  if (progress.items === undefined) return null;
  try {
    const entries = JSON.parse(output) as {
      item?: string;
      status?: string;
      output?: string;
      error?: string;
    }[];
    if (!Array.isArray(entries)) return null;
    return entries
      .map((entry, index) => {
        const text = entry.error ?? entry.output ?? '';
        const title = `${String(index + 1)}. ${entry.item ?? ''}`.replace(/\s+/g, ' ');
        const failed = entry.status === 'failed' ? ' (failed)' : '';
        return `### ${title}${failed}\n\n${text}`.trim();
      })
      .join('\n\n');
  } catch {
    return null;
  }
}
