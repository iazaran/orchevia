/**
 * Adding a step where it belongs: it is connected by itself, and what followed
 * now follows the new step (v1.2.0).
 */
import { stepName } from './run-report';
import { markExact, showsExactly } from './exact-steps';
import { givesPlace } from './file-step';
import {
  checksFacts,
  classifyEdgeLabel,
  findLoopEdges,
  newId,
  type NodeConfig,
  type NodeKind,
  type Position,
  type Workflow,
  type WorkflowEdge,
  type WorkflowNode,
} from './workflow';

/** One place where a step can go. */
export interface StepPlace {
  id: string;
  text: string;
  /** The step before it. */
  after: string;
  /** The connections that go on from the new step instead. */
  moves: string[];
  /** The label of the connection into the new step. */
  label?: string;
  /** More connections that lead to the new step, from the other ways that meet
   * here, and the step where those ways part. */
  joins?: string[];
  fork?: string;
}

export interface NewStep {
  kind: NodeKind;
  label: string;
  config: NodeConfig;
}

/** The name of a step as people read it. */
const nameOf = (node: WorkflowNode): string => stepName(node.id, node);

/** Kinds that go on or stop, but do not fail by themselves. A no to an approval
 * ends the run, so nothing can follow it. */
const NO_FAILURE = new Set<NodeKind>(['start', 'end', 'condition', 'wait', 'approval']);

/** Whether a run comes to this place because the step before did not work. */
export const isAfterFailure = (place: StepPlace): boolean =>
  classifyEdgeLabel(place.label) === 'failure';

/** Places from the first step to the last, as the canvas shows them. */
export function stepPlaces(workflow: Workflow): StepPlace[] {
  const nodes = workflow.nodes
    .filter((node) => node.type !== 'end')
    .sort((a, b) => a.position.y - b.position.y || a.position.x - b.position.x);
  const out = (id: string, of: (label?: string) => boolean): string[] =>
    workflow.edges.filter((e) => e.source === id && of(e.label)).map((e) => e.id);
  const next = nodes.flatMap((node): StepPlace[] => {
    const name = nameOf(node);
    if (node.type === 'condition')
      return (['true', 'false'] as const).map((branch) => ({
        id: `${node.id}:${branch}`,
        text: `After “${name}”, if ${branch === 'true' ? 'yes' : 'no'}`,
        after: node.id,
        moves: out(node.id, (label) => classifyEdgeLabel(label) === branch),
        label: branch,
      }));
    return [
      {
        id: node.id,
        text: node.type === 'start' ? 'At the start' : `After “${name}”`,
        after: node.id,
        moves: out(node.id, (label) => classifyEdgeLabel(label) !== 'failure'),
      },
    ];
  });
  const failed = nodes
    .filter((node) => !NO_FAILURE.has(node.type))
    .map((node): StepPlace => ({
      id: `${node.id}:failure`,
      text: `If “${nameOf(node)}” does not work`,
      after: node.id,
      moves: out(node.id, (label) => classifyEdgeLabel(label) === 'failure'),
      label: 'failure',
    }));
  return [...next, ...failed];
}

/** Between two steps, and with which answer or outcome a run comes there: both
 * answers of a question can lead to the same step. */
export function textBetween(
  from: WorkflowNode,
  to: WorkflowNode,
  label: string | undefined,
): string {
  const kind = classifyEdgeLabel(label);
  if (kind === 'true') return `Between “${nameOf(from)}” and “${nameOf(to)}”, if yes`;
  if (kind === 'false') return `Between “${nameOf(from)}” and “${nameOf(to)}”, if no`;
  if (kind === 'failure')
    return `Between “${nameOf(from)}” and “${nameOf(to)}”, if it does not work`;
  return `Between “${nameOf(from)}” and “${nameOf(to)}”`;
}

/** Between the two steps of one connection. */
export function placeOnEdge(workflow: Workflow, edgeId: string): StepPlace | null {
  const edge = workflow.edges.find((e) => e.id === edgeId);
  const from = workflow.nodes.find((n) => n.id === edge?.source);
  const to = workflow.nodes.find((n) => n.id === edge?.target);
  if (edge === undefined || from === undefined || to === undefined) return null;
  return {
    id: `edge:${edge.id}`,
    text: textBetween(from, to, edge.label),
    after: from.id,
    moves: [edge.id],
    ...(edge.label !== undefined && { label: edge.label }),
  };
}

/**
 * Where a step goes when nobody says so: after the selected step, else as the
 * last one before the end.
 */
export function usualPlace(
  workflow: Workflow,
  places: StepPlace[],
  selected: string | null,
): StepPlace | null {
  const free = (id: string): StepPlace | undefined => {
    const own = places.filter((p) => p.after === id && !isAfterFailure(p));
    return own.find((p) => p.moves.length === 0) ?? own[0];
  };
  const chosen = workflow.nodes.find((n) => n.id === selected);
  if (chosen !== undefined && chosen.type !== 'end') return free(chosen.id) ?? null;
  const ends = new Set(workflow.nodes.filter((n) => n.type === 'end').map((n) => n.id));
  const last = workflow.edges
    .filter((e) => ends.has(e.target))
    .map((e) => places.find((p) => p.moves.includes(e.id)))
    .filter((p) => p !== undefined);
  const y = (place: StepPlace): number =>
    workflow.nodes.find((n) => n.id === place.after)?.position.y ?? 0;
  const lowest = last.sort((a, b) => y(b) - y(a))[0];
  if (lowest !== undefined) return lowest;
  // Nothing reaches the end: the last step that leads nowhere.
  return (
    places
      .filter((p) => p.moves.length === 0 && !isAfterFailure(p))
      .sort((a, b) => y(b) - y(a))[0] ??
    places[0] ??
    null
  );
}

/** A step that answers with one word for a condition: no text to go on with. */
export const givesVerdict = (node: WorkflowNode): boolean =>
  checksFacts(node) ||
  (node.type === 'agent' && /\bPASS\b[\s\S]*\bFAIL\b/.test(node.config.prompt ?? ''));

/** Steps whose result a following step can use. */
const givesResult = (node: WorkflowNode): boolean =>
  ['agent', 'http', 'data', 'command', 'mcp', 'git', 'github', 'ticket'].includes(
    node.type,
  ) ||
  node.type === 'workflow' ||
  (node.type === 'file' &&
    node.config.file !== undefined &&
    !givesPlace(node.config.file));

/** More than this many ways through a workflow are not looked at one by one. */
const MAX_WAYS = 4096;

/**
 * The steps that have surely worked when a run comes to this place, whichever
 * way it took.
 */
function surelyDone(workflow: Workflow, place: StepPlace): Set<string> {
  const back = findLoopEdges(workflow);
  const edges = workflow.edges.filter((edge) => !back.has(edge.id));
  const into = (id: string): WorkflowEdge[] => edges.filter((e) => e.target === id);
  // Every step before this place, each one after those that lead to it.
  const order: string[] = [];
  const visit = (id: string, above: readonly string[]): void => {
    if (order.includes(id) || above.includes(id)) return;
    for (const edge of into(id)) visit(edge.source, [...above, id]);
    order.push(id);
  };
  visit(place.after, []);
  const isCondition = (id: string): boolean =>
    workflow.nodes.find((n) => n.id === id)?.type === 'condition';
  // Only what the start leads to runs, unless this place is not connected yet.
  const starts = order.filter((id) =>
    workflow.nodes.some((n) => n.id === id && n.type === 'start'),
  );
  const begins = (id: string): boolean =>
    starts.length > 0 ? starts.includes(id) : into(id).length === 0;
  const wanted = classifyEdgeLabel(place.label);
  const hasWayToFail = (id: string): boolean =>
    (id === place.after && wanted === 'failure') ||
    edges.some((e) => e.source === id && classifyEdgeLabel(e.label) === 'failure');
  type Ending = 'good' | 'no' | 'failed';
  const forks = new Map<string, Ending[]>();
  for (const id of order) {
    const endings: Ending[] = ['good'];
    if (isCondition(id)) endings.push('no');
    if (hasWayToFail(id)) endings.push('failed');
    if (endings.length > 1) forks.set(id, endings);
  }
  const all = [...forks.values()].reduce((ways, endings) => ways * endings.length, 1);
  if (all > MAX_WAYS) return new Set(wanted === 'failure' ? [] : [place.after]);
  let sure: Set<string> | undefined;
  for (let way = 0; way < all; way += 1) {
    const endings = new Map<string, Ending>();
    let rest = way;
    for (const [id, ends] of forks) {
      endings.set(id, ends[rest % ends.length] ?? 'good');
      rest = Math.floor(rest / ends.length);
    }
    const failed = (id: string): boolean => endings.get(id) === 'failed';
    // Which connections a step takes after it ran.
    const takes = (id: string, label: string | undefined): boolean => {
      const kind = classifyEdgeLabel(label);
      if (failed(id)) return kind === 'failure';
      if (isCondition(id)) return kind === (endings.get(id) === 'no' ? 'false' : 'true');
      return kind === 'success' || kind === 'unknown';
    };
    const ran = new Set<string>();
    for (const id of order) {
      if (
        begins(id) ||
        into(id).some((edge) => ran.has(edge.source) && takes(edge.source, edge.label))
      )
        ran.add(id);
    }
    if (!ran.has(place.after) || !takes(place.after, place.label)) continue;
    const worked = [...ran].filter((id) => !failed(id));
    sure = new Set(sure === undefined ? worked : worked.filter((id) => sure?.has(id)));
  }
  return sure ?? new Set();
}

/**
 * The nearest step before this place that has a result, or one that passes
 * `fits`. None when only some of the ways here have it: the person chooses.
 */
export function resultBefore(
  workflow: Workflow,
  place: StepPlace | null,
  fits: (node: WorkflowNode) => boolean = (node) => !givesVerdict(node),
): WorkflowNode | null {
  if (place === null) return null;
  // Where several ways meet, only what came before them is sure.
  if (place.fork !== undefined) {
    const { joins: _joins, fork, ...one } = place;
    const isQuestion = workflow.nodes.some(
      (node) => node.id === fork && node.type === 'condition',
    );
    const { label: _label, ...plain } = one;
    return resultBefore(
      workflow,
      { ...plain, after: fork, ...(isQuestion && { label: 'true' }) },
      fits,
    );
  }
  const seen = new Set<string>();
  const sure = surelyDone(workflow, place);
  // A step that did not work has no result: look before it.
  let row = [place.after];
  let skip = isAfterFailure(place);
  while (row.length > 0) {
    const nodes = row
      .filter((id) => !seen.has(id))
      .map((id) => workflow.nodes.find((n) => n.id === id))
      .filter((n) => n !== undefined);
    const found = skip ? [] : nodes.filter((n) => givesResult(n) && fits(n));
    if (found.length > 0) return found.find((n) => sure.has(n.id)) ?? null;
    skip = false;
    for (const node of nodes) seen.add(node.id);
    row = workflow.edges
      .filter((e) => nodes.some((n) => n.id === e.target))
      .map((e) => e.source);
  }
  return null;
}

const WIDE = 230;
const HIGH = 100;
const DOWN = 160;
const ACROSS = 280;

const overlaps = (a: Position, b: Position): boolean =>
  Math.abs(a.x - b.x) < WIDE && Math.abs(a.y - b.y) < HIGH;

/**
 * Room for the new step below the step before it (beside it in a sideways
 * drawing). Steps in the way and everything after them move on.
 */
function makeRoom(
  nodes: WorkflowNode[],
  before: WorkflowNode,
  targets: WorkflowNode[],
  sideways: boolean,
  beside: boolean,
): { at: Position; nodes: WorkflowNode[] } {
  const main = sideways ? 'x' : 'y';
  const other = sideways ? 'y' : 'x';
  const step = sideways ? ACROSS : DOWN;
  const from = before.position;
  const following = targets.filter((t) => t.position[main] > from[main]);
  const only = following.length === 1 ? following[0] : undefined;
  const at: Position = { x: 0, y: 0 };
  at[main] = from[main] + step;
  at[other] =
    only !== undefined
      ? only.position[other]
      : from[other] + (beside ? (sideways ? DOWN : ACROSS) : 0);
  let placed = nodes;
  if (following.length > 0) {
    const first = Math.min(...following.map((t) => t.position[main]));
    const move = Math.max(0, at[main] + step - first);
    if (move > 0)
      placed = nodes.map((n) =>
        n.id === before.id || n.position[main] < first
          ? n
          : { ...n, position: { ...n.position, [main]: n.position[main] + move } },
      );
  }
  while (placed.some((n) => overlaps(n.position, at)))
    at[other] += sideways ? DOWN : ACROSS;
  return { at, nodes: placed };
}

/** A name that people recognise where a text uses the result of the step. */
function idFor(workflow: Workflow, step: NewStep): string {
  const words = step.label
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((word) => word !== '');
  let name = '';
  for (const word of words) {
    const longer = name === '' ? word.slice(0, 28) : `${name}-${word}`;
    if (longer.length > 28) break;
    name = longer;
  }
  if (name === '') name = step.kind;
  const taken = new Set(workflow.nodes.map((n) => n.id));
  let id = name;
  for (let count = 2; taken.has(id); count += 1) id = `${name}-${String(count)}`;
  return id;
}

/**
 * The workflow with the step in its place. Without a place it stands alone at
 * `free`. The definition is the only thing that changes: nothing runs.
 */
export function insertStep(
  workflow: Workflow,
  step: NewStep,
  place: StepPlace | null,
  free: Position,
  sideways = false,
): { workflow: Workflow; id: string } {
  const id = idFor(workflow, step);
  const node = (position: Position): WorkflowNode => ({
    id,
    type: step.kind,
    label: step.label,
    position: { x: Math.round(position.x), y: Math.round(position.y) },
    config: step.config,
  });
  const before = workflow.nodes.find((n) => n.id === place?.after);
  if (place === null || before === undefined)
    return { workflow: { ...workflow, nodes: [...workflow.nodes, node(free)] }, id };

  const moves = new Set(place.moves);
  const inward: WorkflowEdge = {
    id: newId('edge'),
    source: before.id,
    target: id,
    ...(place.label !== undefined && { label: place.label }),
  };
  const isCondition = step.kind === 'condition';
  const onward = (edge: WorkflowEdge): WorkflowEdge => ({
    id: edge.id,
    source: id,
    target: edge.target,
    ...(isCondition && { label: 'true' }),
  });
  const joins = new Set(place.joins);
  const targets: WorkflowNode[] = [];
  const edges: WorkflowEdge[] = [];
  for (const edge of workflow.edges) {
    if (joins.has(edge.id)) {
      edges.push({ ...edge, target: id });
      continue;
    }
    if (!moves.has(edge.id)) {
      edges.push(edge);
      continue;
    }
    if (!edges.includes(inward)) edges.push(inward);
    edges.push(onward(edge));
    const target = workflow.nodes.find((n) => n.id === edge.target);
    if (target !== undefined) targets.push(target);
  }
  if (!edges.includes(inward)) edges.push(inward);

  // A step that nothing follows goes on to the end, so the run ends well.
  const end = workflow.nodes.find((n) => n.type === 'end');
  if (end !== undefined && step.kind !== 'end') {
    if (targets.length === 0)
      edges.push(onward({ id: newId('edge'), source: id, target: end.id }));
    if (isCondition)
      edges.push({ id: newId('edge'), source: id, target: end.id, label: 'false' });
  }
  const goesTo = targets.length > 0 || end === undefined ? targets : [end];
  const branch = classifyEdgeLabel(place.label);
  const beside =
    targets.length === 0 &&
    branch !== 'success' &&
    workflow.edges.some((e) => e.source === before.id);
  const room = makeRoom(
    workflow.nodes,
    before,
    // The end stays where it is when it only waits for this branch too.
    beside ? [] : goesTo,
    sideways,
    beside,
  );
  const added = { ...workflow, nodes: [...room.nodes, node(room.at)], edges };
  return {
    // An approval shows what it is asked for, when it first can.
    workflow: markExact(added, (one) => one.id === id || !showsExactly(workflow, one.id)),
    id,
  };
}
