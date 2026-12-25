/** What the person tries out, and the workflow with it (`what_if/change.rs`).
 * `src/test/what-if-changes.json` pins both to the same answers. */
import type { AgentProfile } from './agents';
import { MAX_NESTED_DEPTH, type WorkflowLookup } from './nested';
import { shownReason } from './rehearsal';
import { stepLabel } from './run-report';
import {
  classifyEdgeLabel,
  commandPublishes,
  findLoopEdges,
  isPublicationStep,
  type NodeKind,
  type Workflow,
  type WorkflowEdge,
  type WorkflowNode,
} from './workflow';

/** From, to. The same number twice is exactly that. */
export interface Between {
  low: number;
  high: number;
}

export type Change =
  | { kind: 'volume'; perWeek: Between }
  | {
      kind: 'ai';
      stepId: string;
      profileId: string;
      tookMs?: Between;
      costUsd?: Between;
    }
  | { kind: 'noAi'; stepId: string }
  | { kind: 'addApproval'; before: string; waitMs?: Between }
  | { kind: 'removeApproval'; stepId: string }
  | { kind: 'answer'; stepId?: string; waitMs: Between }
  | { kind: 'retries'; stepId: string; maxAttempts: number }
  | { kind: 'atOnce'; first: string; second: string };

const nameOf = (node: WorkflowNode): string => stepLabel(node.id, node.label);

function find(workflow: Workflow, id: string): WorkflowNode {
  const node = workflow.nodes.find((one) => one.id === id);
  if (node === undefined) throw new Error('This step is not in the workflow any more.');
  return node;
}

/** `wanted`, or with a number when something has that id. */
function free(taken: ReadonlySet<string>, wanted: string): string {
  if (!taken.has(wanted)) return wanted;
  let number = 2;
  while (taken.has(`${wanted}-${String(number)}`)) number++;
  return `${wanted}-${String(number)}`;
}

const edgeIds = (workflow: Workflow): Set<string> =>
  new Set(workflow.edges.map((edge) => edge.id));

const isFailure = (edge: WorkflowEdge): boolean =>
  classifyEdgeLabel(edge.label) === 'failure';

function from(workflow: Workflow, start: string): Set<string> {
  const seen = new Set<string>();
  const next = [start];
  for (let id = next.pop(); id !== undefined; id = next.pop())
    for (const edge of workflow.edges)
      if (edge.source === id && !seen.has(edge.target)) {
        seen.add(edge.target);
        next.push(edge.target);
      }
  return seen;
}

/** Whether a step reads the result of another one. */
function reads(node: WorkflowNode, other: string): boolean {
  const { inputRefs = [], contextRefs = [] } = node.config;
  if ([...inputRefs, ...contextRefs].includes(other)) return true;
  const text = JSON.stringify(node.config);
  const name = `node.${other}`;
  for (let at = text.indexOf(name); at >= 0; at = text.indexOf(name, at + 1))
    if (!/^[\p{L}\p{N}_-]/u.test(text.slice(at + name.length))) return true;
  return false;
}

function addApproval(workflow: Workflow, before: string): Workflow {
  const step = find(workflow, before);
  if (step.type === 'start')
    throw new Error('An approval cannot stand before the start.');
  const incoming = workflow.edges.filter((edge) => edge.target === before);
  const first = incoming[0];
  if (first === undefined)
    throw new Error('Nothing leads to this step, so an approval changes nothing.');
  const loops = findLoopEdges(workflow);
  const { maxVisits } = step.config;
  const again = maxVisits !== undefined && incoming.some((edge) => loops.has(edge.id));
  const above =
    workflow.nodes.find((node) => node.id === first.source)?.position ?? step.position;
  const id = free(new Set(workflow.nodes.map((node) => node.id)), 'approval');
  const approval: WorkflowNode = {
    id,
    type: 'approval',
    position: {
      x: (above.x + step.position.x) / 2,
      y: (above.y + step.position.y) / 2,
    },
    config: {
      message: 'Please check the work before it goes on.',
      ...(again && { maxVisits }),
    },
    label: `Approval before ${nameOf(step)}`,
  };
  return {
    ...workflow,
    nodes: workflow.nodes.flatMap((node) =>
      node.id === before ? [approval, node] : [node],
    ),
    edges: [
      ...workflow.edges.map((edge) =>
        edge.target === before ? { ...edge, target: id } : edge,
      ),
      { id: free(edgeIds(workflow), `${id}-${before}`), source: id, target: before },
    ],
  };
}

function removeApproval(workflow: Workflow, id: string): Workflow {
  if (find(workflow, id).type !== 'approval')
    throw new Error('Only an approval can be taken out here.');
  const next = workflow.edges.filter((edge) => edge.source === id && !isFailure(edge));
  if (next.length === 0)
    throw new Error('Nothing follows this approval, so it cannot be taken out.');
  const taken = edgeIds(workflow);
  const edges: WorkflowEdge[] = [];
  for (const edge of workflow.edges) {
    if (edge.source === id) continue;
    if (edge.target !== id) {
      edges.push(edge);
      continue;
    }
    next.forEach((after, index) => {
      const same = (other: WorkflowEdge): boolean =>
        other.source === edge.source &&
        other.target === after.target &&
        classifyEdgeLabel(other.label) === classifyEdgeLabel(edge.label);
      if (edges.some(same) || workflow.edges.some(same)) return;
      const own = index === 0 ? edge.id : free(taken, `${edge.id}-${after.target}`);
      taken.add(own);
      edges.push({ ...edge, id: own, target: after.target });
    });
  }
  return { ...workflow, nodes: workflow.nodes.filter((node) => node.id !== id), edges };
}

const FIXED: ReadonlySet<NodeKind> = new Set(['start', 'end', 'approval', 'condition']);

/** Whether a step can send or change something, as a rehearsal sees it
 * (`shownReason`). Where nobody knows, it can. */
function canChange(node: WorkflowNode, ais: readonly AgentProfile[]): boolean {
  // Another workflow can do anything, whatever this step says of itself.
  if (node.type === 'workflow' || goesOut(node)) return true;
  const ai = ais.find(({ id }) => id === node.config.agentProfileId);
  if (node.type === 'agent' && ai === undefined) return true;
  const reason = shownReason(node, ai);
  return reason !== null && reason !== 'waits';
}

function atOnce(
  workflow: Workflow,
  first: string,
  second: string,
  ais: readonly AgentProfile[],
): Workflow {
  const [one, two] = [find(workflow, first), find(workflow, second)];
  if (FIXED.has(one.type) || FIXED.has(two.type))
    throw new Error('Only two steps that do some work can go on at the same time.');
  if (one.type === 'workflow' && two.type === 'workflow')
    throw new Error('Steps that run another workflow take turns.');
  if (from(workflow, first).has(first) || from(workflow, second).has(second))
    throw new Error(
      'One of these steps is repeated in a loop, so they stay in this order.',
    );
  const arrives = workflow.edges.filter((edge) => edge.target === second);
  if (
    arrives.length === 0 ||
    !arrives.every((edge) => edge.source === first && !isFailure(edge))
  )
    throw new Error(`"${nameOf(two)}" does not come right after "${nameOf(one)}".`);
  if (reads(two, first))
    throw new Error(
      `"${nameOf(two)}" uses the result of "${nameOf(one)}", so it has to wait for it.`,
    );
  const talk = one.config.sessionGroup;
  if (talk !== undefined && talk === two.config.sessionGroup)
    throw new Error('Both steps are parts of one talk with the AI, so they take turns.');
  // A step goes on as soon as one way leads to it. So what follows both would
  // go on although one of them failed, when that failure has its own way.
  const caught = [one, two].find(({ id }) =>
    workflow.edges.some((edge) => edge.source === id && isFailure(edge)),
  );
  if (caught !== undefined)
    throw new Error(
      `"${nameOf(caught)}" has its own way for a failure, so these steps stay in this order.`,
    );
  if (canChange(two, ais))
    throw new Error(
      `"${nameOf(two)}" can send or change something, so it waits until "${nameOf(one)}" went well.`,
    );
  const taken = edgeIds(workflow);
  const added: WorkflowEdge[] = [];
  const add = (edge: WorkflowEdge): void => {
    const id = free(taken, edge.id);
    taken.add(id);
    added.push({ ...edge, id });
  };
  for (const edge of workflow.edges) {
    if (edge.target === first)
      add({ ...edge, id: `${edge.id}-${second}`, target: second });
    const there = workflow.edges.some(
      (other) => other.source === first && other.target === edge.target,
    );
    if (edge.source === second && !there)
      add({ id: `${edge.id}-${first}`, source: first, target: edge.target });
  }
  return {
    ...workflow,
    edges: [
      ...workflow.edges.filter(
        (edge) => !(edge.source === first && edge.target === second),
      ),
      ...added,
    ],
  };
}

/** Kinds that try again when their settings say so. */
export const canRetry = (kind: NodeKind): boolean =>
  kind === 'command' || kind === 'agent' || kind === 'http';

const withConfig = (
  workflow: Workflow,
  id: string,
  change: (config: WorkflowNode['config']) => WorkflowNode['config'],
): Workflow => ({
  ...workflow,
  nodes: workflow.nodes.map((node) =>
    node.id === id ? { ...node, config: change(node.config) } : node,
  ),
});

/** Puts a change into the workflow. Throws the reason when that cannot be.
 * `ais`: all AIs of this computer, to know what a step can do. */
export function applyChange(
  workflow: Workflow,
  change: Change,
  ais: readonly AgentProfile[],
): Workflow {
  switch (change.kind) {
    case 'volume':
      return workflow;
    case 'answer':
      if (change.stepId !== undefined) find(workflow, change.stepId);
      return workflow;
    case 'noAi':
    case 'ai':
      if (find(workflow, change.stepId).type !== 'agent')
        throw new Error('This step does not use an AI.');
      return change.kind === 'noAi'
        ? workflow
        : withConfig(workflow, change.stepId, (config) => ({
            ...config,
            agentProfileId: change.profileId,
          }));
    case 'addApproval':
      return addApproval(workflow, change.before);
    case 'removeApproval':
      return removeApproval(workflow, change.stepId);
    case 'retries': {
      const { stepId, maxAttempts } = change;
      if (!canRetry(find(workflow, stepId).type))
        throw new Error('This step cannot be tried again by itself.');
      if (!Number.isInteger(maxAttempts) || maxAttempts < 1 || maxAttempts > 10)
        throw new Error('A step is tried 1 to 10 times.');
      return withConfig(workflow, stepId, ({ retry, ...config }) =>
        maxAttempts === 1
          ? config
          : {
              ...config,
              retry: {
                maxAttempts,
                delayMs: retry?.delayMs ?? 1000,
                backoff: retry?.backoff ?? false,
              },
            },
      );
    }
    case 'atOnce':
      return atOnce(workflow, change.first, change.second, ais);
  }
}

/** Whether it is something that the editor can take over. */
export const isEdit = (change: Change): boolean =>
  change.kind !== 'volume' && change.kind !== 'answer' && change.kind !== 'noAi';

export interface Outside {
  workflowId: string;
  stepId: string;
  looked: boolean;
}

/** Whether a step sends or changes something outside this computer. */
const goesOut = (node: WorkflowNode): boolean =>
  node.type !== 'workflow' &&
  (isPublicationStep(node) ||
    (node.type === 'command' &&
      commandPublishes(node.config.executable ?? '', node.config.args ?? [])));

/** The steps that send or change something outside, with whether a person looks
 * before each of them on every way. */
export function outsideSteps(
  workflow: Workflow,
  lookup: WorkflowLookup,
  looked = false,
  depth = 0,
): Outside[] {
  const start = workflow.nodes.find((node) => node.type === 'start');
  if (start === undefined) return [];
  // What can be reached without passing an approval.
  const kindOf = new Map(workflow.nodes.map((node) => [node.id, node.type]));
  const open = new Set([start.id]);
  const next = [start.id];
  for (let id = next.pop(); id !== undefined; id = next.pop()) {
    if (kindOf.get(id) === 'approval') continue;
    for (const edge of workflow.edges)
      if (edge.source === id && !open.has(edge.target)) {
        open.add(edge.target);
        next.push(edge.target);
      }
  }
  const reached = from(workflow, start.id);
  return workflow.nodes
    .filter((node) => reached.has(node.id))
    .flatMap((node) => {
      const seen = looked || !open.has(node.id);
      const own = goesOut(node)
        ? [{ workflowId: workflow.id, stepId: node.id, looked: seen }]
        : [];
      const child =
        node.type === 'workflow' && depth < MAX_NESTED_DEPTH
          ? lookup(node.config.workflowId?.trim() ?? '')
          : undefined;
      return child === undefined
        ? own
        : [...own, ...outsideSteps(child, lookup, seen, depth + 1)];
    });
}
