/**
 * A workflow as a plan that reads from top to bottom: numbered steps, and under
 * a question what happens if yes and if no. It changes nothing by itself; the
 * map shows the same steps with their connections (v1.2.0).
 */
import { textBetween, type StepPlace } from './add-step';
import { shown } from './language';
import { usesWorkOf } from './run-controls';
import {
  classifyEdgeLabel,
  findLoopEdges,
  newId,
  reachableFrom,
  removeFromWorkflow,
  stepMeta,
  type Workflow,
  type WorkflowEdge,
  type WorkflowNode,
} from './workflow';

/** When a way is taken. `also` runs beside the others. */
export type PlanWhen = 'yes' | 'no' | 'failed' | 'also';

export interface PlanWay {
  when: PlanWhen;
  lines: PlanLine[];
  /** Where a step goes that is added as the last one of this way. */
  gap: PlanGap | null;
  /** It has no step and the run is over there. */
  ends: boolean;
}

/** A place between two lines. */
export interface PlanGap {
  /** The connections that lead through it, all to the same step. */
  edges: string[];
  /** The step where the ways through it part, when there are several. */
  fork?: string;
  /** A way that does not exist yet: the id of its place. */
  place?: string;
}

export type PlanLine =
  | {
      kind: 'step';
      id: string;
      number: number;
      gap: PlanGap | null;
      ways: PlanWay[];
      /** The answer with which the run goes on with the next line. */
      on?: PlanWhen;
    }
  /** Goes on with a step that stands somewhere else in the plan. */
  | { kind: 'goTo'; id: string; back: boolean; gap: PlanGap | null }
  | { kind: 'end'; id: string; gap: PlanGap | null };

export interface Plan {
  start: string | null;
  lines: PlanLine[];
  /** Steps that no connection leads to. */
  loose: string[];
  /** The number of each step that is shown. */
  numbers: ReadonlyMap<string, number>;
}

const kindOf = (edge: WorkflowEdge): ReturnType<typeof classifyEdgeLabel> =>
  classifyEdgeLabel(edge.label);
const isFailure = (edge: WorkflowEdge): boolean => kindOf(edge) === 'failure';

/** The step where all ways out of a step come together again. */
function meetings(
  workflow: Workflow,
  edges: readonly WorkflowEdge[],
): Map<string, string> {
  const next = new Map<string, string[]>();
  for (const edge of edges)
    next.set(edge.source, [...(next.get(edge.source) ?? []), edge.target]);
  // Each step after all that follow it.
  const order: string[] = [];
  const seen = new Set<string>();
  const open = new Set<string>();
  // Steps that the start does not lead to can go round, too. Such a way back
  // meets nothing.
  const back = new Set<string>();
  for (const { id } of workflow.nodes) {
    // Another step led to it already, and what is open now is on the way.
    if (seen.has(id)) continue;
    const stack: [string, number][] = [[id, 0]];
    seen.add(id);
    open.add(id);
    for (let top = stack.pop(); top !== undefined; top = stack.pop()) {
      const [at, index] = top;
      const target = next.get(at)?.[index];
      if (target === undefined) {
        order.push(at);
        open.delete(at);
        continue;
      }
      stack.push([at, index + 1]);
      if (open.has(target)) back.add(`${at} ${target}`);
      if (seen.has(target)) continue;
      seen.add(target);
      open.add(target);
      stack.push([target, 0]);
    }
  }
  const place = new Map(order.map((id, index) => [id, index]));
  // `null`: the run can end without a common step.
  const meet = new Map<string, string | null>();
  for (const id of order) {
    const targets = (next.get(id) ?? []).filter(
      (target) => place.has(target) && !back.has(`${id} ${target}`),
    );
    let common: string | null | undefined;
    for (const target of targets) {
      let one: string | null = common === undefined ? target : common;
      let other: string | null = target;
      while (one !== other) {
        if (one === null || other === null) {
          one = null;
          break;
        }
        if ((place.get(one) ?? 0) > (place.get(other) ?? 0)) one = meet.get(one) ?? null;
        else other = meet.get(other) ?? null;
      }
      common = one;
      if (common === null) break;
    }
    meet.set(id, common ?? null);
  }
  return new Map(
    [...meet].flatMap(([id, at]): [string, string][] => (at === null ? [] : [[id, at]])),
  );
}

interface Followed {
  lines: PlanLine[];
  gap: PlanGap | null;
  /** Every connection from here to the step where the ways meet. */
  tails: string[];
  /** The run is over at the end of these lines. */
  ends: boolean;
}

/** The plan of a workflow. */
export function planOf(workflow: Workflow): Plan {
  const nodes = new Map(workflow.nodes.map((node) => [node.id, node]));
  const loops = findLoopEdges(workflow);
  const edges = workflow.edges.filter(
    (edge) => nodes.has(edge.source) && nodes.has(edge.target),
  );
  const forward = edges.filter((edge) => !loops.has(edge.id));
  const meet = meetings(
    workflow,
    forward.filter((edge) => !isFailure(edge)),
  );
  const isEnd = (id: string | null): boolean =>
    id !== null && nodes.get(id)?.type === 'end';
  const shown = new Set<string>();
  const start = workflow.nodes.find((node) => node.type === 'start') ?? null;

  const wayOf = (
    when: PlanWhen,
    edge: WorkflowEdge,
    stop: string | null,
    avoid: ReadonlySet<string>,
  ): PlanWay & { tails: string[] } => {
    if (loops.has(edge.id))
      return {
        when,
        lines: [{ kind: 'goTo', id: edge.target, back: true, gap: { edges: [edge.id] } }],
        gap: null,
        ends: false,
        tails: [],
      };
    const { lines, gap, tails, ends } = follow(
      { edges: [edge.id] },
      edge.target,
      stop,
      avoid,
    );
    // “Done” alone is no step of this way.
    const [first] = lines;
    if (lines.length === 1 && first?.kind === 'end')
      return { when, lines: [], gap: first.gap, ends: true, tails };
    const over = ends || (lines.length === 0 && isEnd(stop));
    // The end waits below for the ways that have steps.
    return { when, lines, gap, ends: over, tails: over ? [] : tails };
  };

  /** A way that does not come back to these lines. */
  const plainWay = (
    when: PlanWhen,
    edge: WorkflowEdge,
    avoid: ReadonlySet<string>,
  ): PlanWay => {
    const { tails: _none, ...way } = wayOf(when, edge, null, avoid);
    return way;
  };

  function follow(
    into: PlanGap | null,
    target: string | null,
    stop: string | null,
    avoid: ReadonlySet<string>,
  ): Followed {
    const lines: PlanLine[] = [];
    // Ways that pass by the rest of these lines.
    const past: string[] = [];
    let gap = into;
    let at = target;
    for (;;) {
      if (at === null) return { lines, gap: null, tails: past, ends: true };
      if (at === stop)
        return { lines, gap, tails: [...past, ...(gap?.edges ?? [])], ends: false };
      const id: string = at;
      const node = nodes.get(id);
      if (node?.type === 'end') {
        lines.push({ kind: 'end', id, gap });
        return { lines, gap: null, tails: past, ends: true };
      }
      if (node === undefined || avoid.has(id) || shown.has(id)) {
        lines.push({ kind: 'goTo', id, back: false, gap });
        return { lines, gap: null, tails: past, ends: false };
      }
      shown.add(id);
      const ways: PlanWay[] = [];
      const line: PlanLine = { kind: 'step', id, number: 0, gap, ways };
      lines.push(line);
      const out = edges.filter((edge) => edge.source === id);
      const main = out.filter((edge) => !isFailure(edge));
      const join = meet.get(id) ?? null;

      // What happens when the step does not work stands right under it.
      const after = new Set(avoid);
      if (stop !== null) after.add(stop);
      for (const edge of main)
        if (!loops.has(edge.id))
          for (const later of reachableFrom({ ...workflow, edges: forward }, edge.target))
            if (!isEnd(later)) after.add(later);
      for (const edge of out.filter(isFailure))
        ways.push(plainWay('failed', edge, after));

      if (node.type === 'condition') {
        const branches = (['true', 'false'] as const).map((branch) => {
          const when: PlanWhen = branch === 'true' ? 'yes' : 'no';
          return {
            when,
            place: `${id}:${branch}`,
            edges: main.filter((edge) => kindOf(edge) === branch),
          };
        });
        const missing = branches.some((branch) => branch.edges.length === 0);
        const straight = (list: WorkflowEdge[]): boolean =>
          list.every((edge) => (!missing && edge.target === join) || isEnd(edge.target));
        const last = missing || join === null || join === stop || isEnd(join);
        // “Only if yes, else it is done”: the rest stays on the same level.
        const going = branches.filter((branch) => !straight(branch.edges));
        const only = last && going.length === 1 ? going[0] : undefined;
        const [way] = only?.edges ?? [];
        const flat =
          way !== undefined && only?.edges.length === 1 && !loops.has(way.id)
            ? way
            : undefined;
        const tails: string[] = [];
        for (const branch of branches) {
          if (branch === only && flat !== undefined) continue;
          if (branch.edges.length === 0)
            ways.push({
              when: branch.when,
              lines: [],
              gap: { edges: [], place: branch.place },
              ends: true,
            });
          for (const edge of branch.edges) {
            const { tails: more, ...one } = wayOf(branch.when, edge, join, avoid);
            ways.push(one);
            tails.push(...more);
          }
        }
        if (flat !== undefined && only !== undefined) {
          line.on = only.when;
          if (join === stop) past.push(...tails);
          gap = { edges: [flat.id] };
          at = flat.target;
          continue;
        }
        if (join === null) return { lines, gap: null, tails: past, ends: true };
        gap = gapTo(join, tails, id);
        at = join;
        continue;
      }

      const ahead = main.filter((edge) => !loops.has(edge.id));
      const back = main.filter((edge) => loops.has(edge.id));
      if (ahead.length > 1) {
        const tails: string[] = [];
        for (const edge of ahead) {
          const { tails: more, ...one } = wayOf('also', edge, join, avoid);
          ways.push(one);
          tails.push(...more);
        }
        for (const edge of back) ways.push(plainWay('also', edge, avoid));
        if (join === null) return { lines, gap: null, tails: past, ends: true };
        gap = gapTo(join, tails, id);
        at = join;
        continue;
      }
      const [only] = ahead;
      if (only === undefined) {
        const [again] = back;
        if (again !== undefined)
          lines.push({
            kind: 'goTo',
            id: again.target,
            back: true,
            gap: { edges: [again.id] },
          });
        return { lines, gap: null, tails: past, ends: again === undefined };
      }
      for (const edge of back) ways.push(plainWay('also', edge, avoid));
      gap = { edges: [only.id] };
      at = only.target;
    }
  }

  /** The place before the step where several ways meet. */
  function gapTo(join: string, tails: readonly string[], fork: string): PlanGap | null {
    const into = tails.filter((id) =>
      edges.some((e) => e.id === id && e.target === join),
    );
    if (into.length === 0) return null;
    return into.length === 1 ? { edges: into } : { edges: into, fork };
  }

  let lines: PlanLine[] = [];
  if (start !== null) {
    shown.add(start.id);
    const first = forward.filter((edge) => edge.source === start.id);
    const [only] = first;
    if (only !== undefined && first.length === 1)
      lines = follow({ edges: [only.id] }, only.target, null, new Set()).lines;
    else if (first.length > 1) {
      // Several steps begin at once. They stand under the start.
      shown.delete(start.id);
      lines = follow(null, start.id, null, new Set()).lines;
    }
  }
  const numbers = new Map<string, number>();
  const count = (list: PlanLine[]): void => {
    for (const line of list) {
      if (line.kind !== 'step') continue;
      if (line.id !== start?.id) {
        line.number = numbers.size + 1;
        numbers.set(line.id, line.number);
      }
      for (const way of line.ways) count(way.lines);
    }
  };
  count(lines);
  return {
    start: start?.id ?? null,
    lines,
    loose: workflow.nodes
      .filter(({ id, type }) => !shown.has(id) && type !== 'end' && type !== 'start')
      .map(({ id }) => id),
    numbers,
  };
}

const nameOf = (node: WorkflowNode): string => node.label?.trim() || stepMeta(node).label;

/** The place for a new step in a gap, or `null` when the gap is gone. */
export function placeInGap(
  workflow: Workflow,
  gap: PlanGap,
  places: readonly StepPlace[],
): StepPlace | null {
  if (gap.place !== undefined)
    return places.find((place) => place.id === gap.place) ?? null;
  const edges = gap.edges.flatMap((id) => workflow.edges.filter((e) => e.id === id));
  const [first, ...others] = edges;
  const from = workflow.nodes.find((node) => node.id === first?.source);
  const to = workflow.nodes.find((node) => node.id === first?.target);
  if (first === undefined || from === undefined || to === undefined) return null;
  const fork = workflow.nodes.find((node) => node.id === gap.fork);
  return {
    id: `gap:${gap.edges.join(' ')}`,
    text:
      others.length === 0 || fork === undefined
        ? textBetween(from, to, first.label)
        : `After all ways of “${nameOf(fork)}”`,
    after: from.id,
    moves: [first.id],
    ...(first.label !== undefined && { label: first.label }),
    ...(others.length > 0 &&
      fork !== undefined && { joins: others.map((edge) => edge.id), fork: fork.id }),
  };
}

/** The step that takes the place of another one, or the end. */
function followerOf(
  workflow: Workflow,
  id: string,
  loops: ReadonlySet<string>,
): string | undefined {
  const out = workflow.edges.filter((edge) => edge.source === id && !isFailure(edge));
  const ahead = out.filter((edge) => !loops.has(edge.id));
  const isQuestion = workflow.nodes.some(
    (node) => node.id === id && node.type === 'condition',
  );
  if (!isQuestion) {
    // What only goes back still goes back.
    const [only, ...more] = ahead.length > 0 ? ahead : out;
    if (only !== undefined && more.length === 0) return only.target;
  }
  // Ways that never meet are over after it.
  const end = workflow.nodes.find((node) => node.type === 'end' && node.id !== id)?.id;
  const forward = workflow.edges.filter(
    (edge) => !isFailure(edge) && !loops.has(edge.id),
  );
  // A way that only goes back does not go on after a question.
  const goesOn = (edge: WorkflowEdge): boolean => {
    const later = reachableFrom({ ...workflow, edges: forward }, edge.target);
    return !(
      workflow.edges.some((one) => loops.has(one.id) && later.has(one.source)) &&
      !workflow.nodes.some((node) => node.type === 'end' && later.has(node.id))
    );
  };
  return (
    meetings(
      workflow,
      forward.filter((edge) => edge.source !== id || goesOn(edge)),
    ).get(id) ?? end
  );
}

/** What led to the step leads to the one that follows it. */
function heal(workflow: Workflow, id: string): Workflow {
  const next = followerOf(workflow, id, findLoopEdges(workflow));
  const isEnd = (one: string): boolean =>
    workflow.nodes.some((node) => node.id === one && node.type === 'end');
  const end = workflow.nodes.find((node) => node.type === 'end' && node.id !== id)?.id;
  const edges: WorkflowEdge[] = [];
  for (const edge of workflow.edges) {
    if (edge.source === id) continue;
    if (edge.target !== id) {
      edges.push(edge);
      continue;
    }
    // A step does not lead to itself: the run is over there instead.
    const target = edge.source === next ? end : next;
    if (target === undefined || edge.source === target) continue;
    // Nothing is left to do about a failure, so the run fails. It must not look as
    // if all went well.
    if (isFailure(edge) && isEnd(target)) continue;
    const twin = workflow.edges.some(
      (other) =>
        other.source === edge.source &&
        other.target === target &&
        kindOf(other) === kindOf(edge),
    );
    if (!twin) edges.push({ ...edge, target });
  }
  return { ...workflow, edges };
}

/** A way back of a run: the step it starts from, and the one it leads to. */
type WayBack = readonly [from: string, to: string];

/** The ways back that a run does not have any more when this step goes. What a
 * step does when it fails goes with the step. */
function waysBackLost(workflow: Workflow, id: string, after: Workflow): WayBack[] {
  const loops = findLoopEdges(workflow);
  const next = followerOf(workflow, id, loops);
  const left = findLoopEdges(after);
  // A question takes its ways with it, up to the step where they meet.
  const under = new Set([id]);
  for (const at of under)
    for (const edge of workflow.edges)
      if (
        edge.source === at &&
        edge.target !== next &&
        !loops.has(edge.id) &&
        !isFailure(edge)
      )
        under.add(edge.target);
  return workflow.edges.flatMap((edge): WayBack[] => {
    if (!loops.has(edge.id) || isFailure(edge)) return [];
    const lost =
      edge.target === id
        ? !left.has(edge.id)
        : under.has(edge.source) &&
          (edge.target !== next ||
            workflow.edges.some((into) => into.target === id && into.source === next));
    return lost ? [[edge.source, edge.target]] : [];
  });
}

/** A step without the steps that only belong to it, such as those under a
 * question. Where the start does not lead to the step, nothing says what
 * belongs to it: then it goes alone. */
function deleteOne(workflow: Workflow, id: string): { after: Workflow; gone: string[] } {
  // Only one start can lead on. What a second one leads to stays.
  const isStart = workflow.nodes.some((node) => node.id === id && node.type === 'start');
  const start = workflow.nodes.find((node) => node.type === 'start');
  const healed = isStart ? workflow : heal(workflow, id);
  const gone = new Set([id]);
  const before = start === undefined ? gone : reachableFrom(workflow, start.id);
  if (start !== undefined && !isStart && before.has(id)) {
    // Steps that hang free, or that a second start leads to, stay as well.
    const begins = workflow.nodes.filter(
      (node) => node === start || !before.has(node.id),
    );
    const still = new Set(begins.flatMap((node) => [...reachableFrom(healed, node.id)]));
    for (const node of workflow.nodes)
      if (!still.has(node.id) && node.type !== 'end') gone.add(node.id);
  }
  return { after: removeFromWorkflow(healed, gone, new Set()), gone: [...gone] };
}

/** What happens when steps are deleted. */
export interface Deletion {
  /** The workflow without them. What led to them leads on. */
  workflow: Workflow;
  /** All steps that go: the chosen ones, and those that only belong to them. */
  gone: ReadonlySet<string>;
  /** Steps to which a run does not go back from there any more. */
  back: string[];
}

/** Deletes steps, in the plan and on the map. `edges` are connections that a
 * person chose together with them. */
export function deleteSteps(
  workflow: Workflow,
  ids: Iterable<string>,
  edges: ReadonlySet<string> = new Set(),
): Deletion {
  let left = workflow;
  const gone = new Set<string>();
  const back: WayBack[] = [];
  const chosen = new Set(ids);
  const isQuestion = (id: string): boolean =>
    workflow.nodes.some((node) => node.id === id && node.type === 'condition');
  // Questions first: without the step to which one goes back, it would look as
  // if the run were over after that answer.
  for (const id of [...chosen].sort((a, b) => +isQuestion(b) - +isQuestion(a))) {
    if (!left.nodes.some((node) => node.id === id)) continue;
    const one = deleteOne(left, id);
    back.push(...waysBackLost(left, id, one.after));
    for (const step of one.gone) gone.add(step);
    left = one.after;
  }
  return {
    workflow: removeFromWorkflow(left, new Set(), edges),
    gone,
    // Nobody misses a way between steps that all go.
    back: [
      ...new Set(
        back.flatMap(([from, to]) => (gone.has(from) && gone.has(to) ? [] : [to])),
      ),
    ],
  };
}

export type MoveProblem = 'edge' | 'way' | 'uses';

/** The two steps that change places, or why they cannot. */
function neighbours(
  workflow: Workflow,
  id: string,
  by: -1 | 1,
  loops: ReadonlySet<string>,
): { first: string; second: string } | MoveProblem {
  const out = (of: string): WorkflowEdge[] =>
    workflow.edges.filter((e) => e.source === of);
  const into = (of: string): WorkflowEdge[] =>
    workflow.edges.filter((e) => e.target === of);
  const other =
    by === 1
      ? out(id).find((edge) => !isFailure(edge))?.target
      : into(id).find((edge) => !loops.has(edge.id))?.source;
  const kind = workflow.nodes.find((node) => node.id === other)?.type;
  if (other === undefined || kind === undefined || kind === 'start' || kind === 'end')
    return 'edge';
  const [first, second] = by === 1 ? [id, other] : [other, id];
  const plain = (of: string): boolean => {
    const [edge, ...more] = out(of);
    return (
      edge !== undefined &&
      more.length === 0 &&
      kindOf(edge) === 'success' &&
      !loops.has(edge.id)
    );
  };
  if (!plain(first) || !plain(second) || into(second).length !== 1) return 'way';
  // Only this pair: a page asks this for every step, on every key.
  return usesWorkOf(workflow, second, first) ? 'uses' : { first, second };
}

/** Why a step cannot move up (-1) or down (1), or `null` when it can. Who asks for
 * many steps looks for the ways back (`loops`) once. */
export function moveProblem(
  workflow: Workflow,
  id: string,
  by: -1 | 1,
  loops: ReadonlySet<string> = findLoopEdges(workflow),
): MoveProblem | null {
  const found = neighbours(workflow, id, by, loops);
  return typeof found === 'string' ? found : null;
}

/** The workflow with the step one place higher or lower. */
export function moveInPlan(workflow: Workflow, id: string, by: -1 | 1): Workflow {
  const found = neighbours(workflow, id, by, findLoopEdges(workflow));
  if (typeof found === 'string') return workflow;
  const { first, second } = found;
  const at = (of: string): WorkflowNode['position'] | undefined =>
    workflow.nodes.find((node) => node.id === of)?.position;
  const [high, low] = [at(first), at(second)];
  return {
    ...workflow,
    nodes: workflow.nodes.map((node) =>
      node.id === first && low !== undefined
        ? { ...node, position: low }
        : node.id === second && high !== undefined
          ? { ...node, position: high }
          : node,
    ),
    edges: workflow.edges.map((edge) => {
      if (edge.source === first) return { ...edge, source: second, target: first };
      if (edge.source === second) return { ...edge, source: first };
      return edge.target === first ? { ...edge, target: second } : edge;
    }),
  };
}

/** Keep user names verbatim and fit translated suffixes on compact web steps. */
export function copiedStepLabel(
  label: string,
  taken: Iterable<string>,
  max = Infinity,
): string {
  const used = new Set([...taken].map((name) => name.trim().toLowerCase()));
  for (let n = 1; ; n++) {
    const suffix = ' ' + shown('copy') + (n === 1 ? '' : ' (' + String(n) + ')');
    const candidate =
      label
        .slice(0, max - suffix.length)
        .replace(/[\uD800-\uDBFF]$/, '')
        .trimEnd() + suffix;
    if (!used.has(candidate.trim().toLowerCase())) return candidate;
  }
}

export const canCopyInPlan = (node: WorkflowNode): boolean =>
  !['start', 'end', 'condition'].includes(node.type);

/** The workflow with a copy of the step right behind it, and the id of the copy. */
export function copyInPlan(
  workflow: Workflow,
  id: string,
  maxLabel = Infinity,
): { workflow: Workflow; id: string } | null {
  const node = workflow.nodes.find((one) => one.id === id);
  if (node === undefined || !canCopyInPlan(node)) return null;
  const main = workflow.edges.filter((edge) => edge.source === id && !isFailure(edge));
  const copy = newId('node');
  const following = new Set(main.map((edge) => edge.id));
  return {
    id: copy,
    workflow: {
      ...workflow,
      nodes: [
        ...workflow.nodes,
        {
          ...node,
          id: copy,
          label: copiedStepLabel(nameOf(node), workflow.nodes.map(nameOf), maxLabel),
          position: { x: node.position.x + 40, y: node.position.y + 80 },
          config: JSON.parse(JSON.stringify(node.config)) as WorkflowNode['config'],
        },
      ],
      edges: [
        ...workflow.edges.map((edge) =>
          following.has(edge.id) ? { ...edge, source: copy } : edge,
        ),
        { id: newId('edge'), source: id, target: copy },
      ],
    },
  };
}
