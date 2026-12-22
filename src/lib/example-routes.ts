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
  /** Not followed to its end: too long, or a condition nobody can tell here. */
  cut: boolean;
  /** Steps that publish on this route. */
  published: string[];
  /** Steps that can still publish after the point where the example stops. */
  mayPublish: string[];
}

/** Large graphs replay slowly, and nobody reads such a route. */
const MAX_NODES = 60;
const MAX_EDGES = 200;
const MAX_STEPS = 150;

/** What the example assumes: every step works, one step fails, a review gives
 * no clear verdict, or a loop never gets the answer it waits for. */
type Sample = 'works' | 'fails' | 'unclear' | 'repeats';

const name = (node: WorkflowNode): string => node.label?.trim() || node.id;

/** A step and everything after it. */
function reach(
  workflow: Workflow,
  from: string,
  without: ReadonlySet<string> = new Set(),
): Set<string> {
  const seen = new Set<string>();
  const queue = [from];
  for (let id = queue.pop(); id !== undefined; id = queue.pop()) {
    if (seen.has(id)) continue;
    seen.add(id);
    for (const edge of workflow.edges)
      if (edge.source === id && !without.has(edge.id)) queue.push(edge.target);
  }
  return seen;
}

/** The branch of a condition that goes round a loop again, if only one does. */
function repeatBranch(
  workflow: Workflow,
  node: WorkflowNode,
  loops: ReadonlySet<string>,
): boolean | null {
  const back = workflow.edges.filter(
    (edge) => loops.has(edge.id) && reach(workflow, edge.target, loops).has(node.id),
  );
  const again = new Set<string>();
  for (const edge of workflow.edges) {
    if (edge.source !== node.id) continue;
    const kind = classifyEdgeLabel(edge.label);
    if (kind !== 'true' && kind !== 'false') continue;
    const after = loops.has(edge.id) ? null : reach(workflow, edge.target, loops);
    if (after === null || back.some((loop) => after.has(loop.source))) again.add(kind);
  }
  return again.size === 1 ? again.has('true') : null;
}

/** What the steps so far would report. Their output is not known here, and an
 * input counts only with its default: this never invents a value for one. */
function sampleVars(
  workflow: Workflow,
  rows: readonly StoredNodeResult[],
): Record<string, string> {
  const vars = new Map([['workflow.name', workflow.name]]);
  for (const input of workflow.inputs ?? [])
    if (input.default !== undefined) vars.set(`input.${input.name}`, input.default);
  const visits = new Map<string, number>();
  for (const { nodeId, status, stdout } of rows) {
    visits.set(nodeId, (visits.get(nodeId) ?? 0) + 1);
    vars.set(`node.${nodeId}.visits`, String(visits.get(nodeId)));
    vars.set(`node.${nodeId}.status`, status);
    // A step that works reports no error and a review finds nothing.
    vars.set(`node.${nodeId}.exitCode`, status === 'failed' ? '1' : '0');
    if (status === 'failed') vars.delete(`node.${nodeId}.severity`);
    else vars.set(`node.${nodeId}.severity`, '');
    // Only a condition says something that is known here.
    if (stdout !== '')
      for (const name of [`node.${nodeId}`, `node.${nodeId}.output`])
        vars.set(name, stdout);
  }
  return Object.fromEntries(vars);
}

/** What a condition decides in this example: null when it fails, `unknown` when
 * it depends on something that only a real run has. */
function sampleBranch(
  workflow: Workflow,
  node: WorkflowNode,
  loops: ReadonlySet<string>,
  sample: Sample,
  rows: readonly StoredNodeResult[],
): boolean | null | 'unknown' {
  const condition = node.config.condition;
  if (condition === undefined) return null;
  const strict = condition.clauses.some((c) => clauseOp(c) === 'verdictIs');
  if (strict && sample === 'unclear') return null;
  const again = repeatBranch(workflow, node, loops);
  if (again !== null && sample === 'repeats') return again;
  const vars = sampleVars(workflow, rows);
  const latest = new Map(rows.map((row) => [row.nodeId, row.status]));
  // Whether a clause reads a step that did its work in this example.
  const works = (left: string): boolean =>
    [...latest].some(
      ([id, status]) =>
        status !== 'failed' && (left === `node.${id}` || left.startsWith(`node.${id}.`)),
    );
  const answers: boolean[] = [];
  const open: string[] = [];
  for (const clause of condition.clauses) {
    const { left } = clause;
    // A review that works replies PASS.
    if (!Object.hasOwn(vars, left) && clauseOp(clause) === 'verdictIs' && works(left))
      vars[left] = 'PASS';
    if (!Object.hasOwn(vars, left)) {
      open.push(left);
      continue;
    }
    const decide = (value: string): boolean =>
      evalCondition({ logic: 'and', clauses: [clause] }, { ...vars, [left]: value });
    try {
      const value = vars[left] ?? '';
      const answer = decide(value);
      // A failed step has some exit code that is not 0, and nobody knows which.
      const codes =
        left.endsWith('.exitCode') && value !== '0' ? ['255', clause.right] : [];
      if (codes.some((code) => Number(code) !== 0 && decide(code) !== answer))
        open.push(left);
      else answers.push(answer);
    } catch {
      return null;
    }
  }
  // One answer can be enough: false for `and`, true for `or`.
  const enough = condition.logic === 'or';
  if (answers.includes(enough)) return enough;
  if (open.length === 0) return !enough;
  // Steps that work give a loop the answer it waits for.
  return again !== null && open.every(works) ? !again : 'unknown';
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
  const mayPublish = new Set<string>();
  let outcome = 'Too long to show here. Use a dry run to check it.';
  let reachesEnd = false;
  let cut = true;
  while (rows.length < MAX_STEPS) {
    const graph = replayGraph(workflow, rows);
    const node = nodes.get(graph.ready[0] ?? '');
    if (graph.error !== null || node === undefined) {
      cut = false;
      const failed = rows.find((row) => row.status === 'failed');
      // A loop asked for another round, and none is left.
      const roundsOver = graph.error?.startsWith('Loop limit exceeded') === true;
      reachesEnd =
        graph.error === null && rows.some((r) => nodes.get(r.nodeId)?.type === 'end');
      outcome = reachesEnd
        ? 'The run reaches End.'
        : roundsOver || (sample === 'repeats' && failed === undefined)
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
      const branch = sampleBranch(workflow, node, loops, sample, rows);
      if (branch === 'unknown') {
        times.set(node, (times.get(node) ?? 0) + 1);
        // Steps beside this one can go on as well.
        for (const id of graph.ready) {
          const after = reach(workflow, id);
          for (const step of publishers)
            if (after.has(step.id)) mayPublish.add(name(step));
        }
        outcome = `What follows depends on “${name(node)}”, which only a real run can decide.`;
        break;
      }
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
    mayPublish: [...mayPublish],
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
