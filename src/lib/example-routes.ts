import { clauseOp, evalCondition } from './conditions';
import { isEffectful, replayGraph } from './run-controls';
import {
  classifyEdgeLabel,
  findLoopEdges,
  type StoredNodeResult,
  type Workflow,
  type WorkflowNode,
} from './workflow';

/** One way through a workflow, worked out with sample answers. */
export interface ExampleRoute {
  kind: Sample;
  /** When this route happens. */
  when: string;
  /** The steps in order; a repeated step appears once with its count. */
  steps: { label: string; times: number }[];
  outcome: string;
  reachesEnd: boolean;
  /** Too long to follow to its end here. */
  cut: boolean;
  /** Steps that publish on this route. */
  published: string[];
}

/** Large graphs replay slowly, and nobody reads such a route. */
const MAX_NODES = 60;
const MAX_EDGES = 200;
const MAX_STEPS = 150;

/** What the example assumes: every step works, one step fails, a review gives
 * no clear verdict, or a loop never gets the answer it waits for. */
type Sample = 'works' | 'fails' | 'unclear' | 'repeats';

const name = (node: WorkflowNode): string => node.label?.trim() || node.id;

/** The branch of a condition that goes round a loop again, if only one does. */
function repeatBranch(
  workflow: Workflow,
  node: WorkflowNode,
  loops: ReadonlySet<string>,
): boolean | null {
  const reach = (from: string): Set<string> => {
    const seen = new Set<string>();
    const queue = [from];
    for (let id = queue.pop(); id !== undefined; id = queue.pop()) {
      if (seen.has(id)) continue;
      seen.add(id);
      for (const edge of workflow.edges)
        if (edge.source === id && !loops.has(edge.id)) queue.push(edge.target);
    }
    return seen;
  };
  const back = workflow.edges.filter(
    (edge) => loops.has(edge.id) && reach(edge.target).has(node.id),
  );
  const again = new Set<string>();
  for (const edge of workflow.edges) {
    if (edge.source !== node.id) continue;
    const kind = classifyEdgeLabel(edge.label);
    if (kind !== 'true' && kind !== 'false') continue;
    const after = loops.has(edge.id) ? null : reach(edge.target);
    if (after === null || back.some((loop) => after.has(loop.source))) again.add(kind);
  }
  return again.size === 1 ? again.has('true') : null;
}

/** What a condition decides in this example, or null when it fails. */
function sampleBranch(
  workflow: Workflow,
  node: WorkflowNode,
  loops: ReadonlySet<string>,
  sample: Sample,
): boolean | null {
  const condition = node.config.condition;
  const strict = condition?.clauses.some((c) => clauseOp(c) === 'verdictIs') ?? false;
  if (strict && sample === 'unclear') return null;
  const again = repeatBranch(workflow, node, loops);
  if (again !== null) return sample === 'repeats' ? again : !again;
  // What the steps before it would report when they work. An input counts
  // only with its default: this never invents a value for one.
  const vars: Record<string, string> = { 'workflow.name': workflow.name };
  for (const input of workflow.inputs ?? [])
    if (input.default !== undefined) vars[`input.${input.name}`] = input.default;
  for (const { id } of workflow.nodes) {
    vars[`node.${id}.status`] = 'succeeded';
    vars[`node.${id}.exitCode`] = '0';
    vars[`node.${id}.severity`] = '';
  }
  for (const clause of condition?.clauses ?? [])
    if (clauseOp(clause) === 'verdictIs') vars[clause.left] = 'PASS';
  try {
    return condition === undefined ? true : evalCondition(condition, vars);
  } catch {
    return true;
  }
}

function walk(
  workflow: Workflow,
  when: string,
  sample: Sample,
  failing: string | undefined,
  publishers: ReadonlySet<WorkflowNode>,
): ExampleRoute {
  const nodes = new Map(workflow.nodes.map((n) => [n.id, n]));
  const loops = findLoopEdges(workflow);
  const rows: StoredNodeResult[] = [];
  const times = new Map<WorkflowNode, number>();
  const published = new Set<string>();
  let outcome = 'Too long to show here. Use a dry run to check it.';
  let reachesEnd = false;
  let cut = true;
  while (rows.length < MAX_STEPS) {
    const graph = replayGraph(workflow, rows);
    const node = nodes.get(graph.ready[0] ?? '');
    if (graph.error !== null || node === undefined) {
      cut = false;
      const failed = rows.find((row) => row.status === 'failed');
      reachesEnd =
        graph.error === null && rows.some((r) => nodes.get(r.nodeId)?.type === 'end');
      outcome = reachesEnd
        ? 'The run reaches End.'
        : sample === 'repeats' && failed === undefined
          ? 'The run stops at its visit limit.'
          : failed !== undefined
            ? 'The run stops there as failed.'
            : (graph.error ?? 'The run stops before End.');
      break;
    }
    let status = node.type === 'approval' ? 'approved' : 'succeeded';
    let stdout = '';
    if (node.id === failing) status = 'failed';
    else if (node.type === 'condition') {
      const branch = sampleBranch(workflow, node, loops, sample);
      if (branch === null) status = 'failed';
      else stdout = String(branch);
    }
    if (status === 'succeeded' && publishers.has(node)) published.add(name(node));
    if (node.type !== 'start') times.set(node, (times.get(node) ?? 0) + 1);
    rows.push({
      id: rows.length + 1,
      runId: 'example',
      nodeId: node.id,
      status,
      stdout,
      stderr: '',
      startedAt: '',
    });
  }
  return {
    kind: sample,
    when,
    steps: [...times].map(([node, count]) => ({ label: name(node), times: count })),
    outcome,
    reachesEnd,
    cut,
    published: [...published],
  };
}

/**
 * Walk a workflow with sample answers, with the same routing as a dry run. No
 * step, command or AI runs, and nothing is saved.
 */
export function exerciseRoutes(
  workflow: Workflow,
  publishers: ReadonlySet<WorkflowNode>,
): ExampleRoute[] {
  if (workflow.nodes.length > MAX_NODES || workflow.edges.length > MAX_EDGES) return [];
  const conditions = workflow.nodes.filter((n) => n.type === 'condition');
  if (!conditions.length && !workflow.nodes.some((n) => isEffectful(n.type))) return [];
  const route = (when: string, sample: Sample, failing?: string): ExampleRoute =>
    walk(workflow, when, sample, failing, publishers);
  const normal = route('Every step works', 'works');
  const routes = [normal];
  // The step that fails in the example is one the normal route gets to.
  const visited = new Set(normal.steps.map((step) => step.label));
  const reached = workflow.nodes.filter((n) => visited.has(name(n)));
  const failing =
    reached.find((n) => n.type === 'agent') ?? reached.find((n) => isEffectful(n.type));
  if (failing !== undefined)
    routes.push(route(`“${name(failing)}” fails`, 'fails', failing.id));
  if (
    conditions.some((n) =>
      n.config.condition?.clauses.some((c) => clauseOp(c) === 'verdictIs'),
    )
  )
    routes.push(route('A review replies something other than PASS or FAIL', 'unclear'));
  if (findLoopEdges(workflow).size > 0)
    routes.push(route('A loop never ends', 'repeats'));
  return routes;
}
