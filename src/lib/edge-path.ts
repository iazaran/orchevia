/** How a connection runs on the canvas when a straight one would be hidden. */

export interface Box {
  id: string;
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface EdgeRoute {
  path: string;
  /** Where its name stands. */
  x: number;
  y: number;
}

interface Point {
  along: number;
  across: number;
}

/** A step, seen in the direction in which the workflow runs. */
interface Lane {
  id: string;
  start: number;
  end: number;
  low: number;
  high: number;
}

/** Whether the steps go on beside each other, not below each other. */
export function runsSideways(
  steps: readonly { id: string; position: { x: number; y: number } }[],
  edges: readonly { source: string; target: string }[],
): boolean {
  const places = new Map(steps.map((step) => [step.id, step.position]));
  let beside = 0;
  let below = 0;
  for (const edge of edges) {
    const from = places.get(edge.source);
    const to = places.get(edge.target);
    if (from === undefined || to === undefined) continue;
    beside += Math.max(0, to.x - from.x);
    below += Math.abs(to.y - from.y);
  }
  return beside > 2 * below;
}

const GAP = 20;
const CORNER = 10;
const BETWEEN = 14;
/** Places are fractions: without this, a line can be “too near” forever. */
const NEAR = 0.01;

const laneOf = (box: Box, horizontal: boolean): Lane =>
  horizontal
    ? {
        id: box.id,
        start: box.x,
        end: box.x + box.width,
        low: box.y,
        high: box.y + box.height,
      }
    : {
        id: box.id,
        start: box.y,
        end: box.y + box.height,
        low: box.x,
        high: box.x + box.width,
      };

/** Where the usual curve between two steps is, when it is this far along. */
function curveAt(from: Point, to: Point, along: number): number {
  const share = (along - from.along) / (to.along - from.along);
  if (share <= 0) return from.across;
  if (share >= 1) return to.across;
  // Both ways of the curve only ever go on, so halving finds the place.
  let low = 0;
  let high = 1;
  for (let step = 0; step < 24; step++) {
    const t = (low + high) / 2;
    if (1.5 * t * (1 - t) + t ** 3 < share) low = t;
    else high = t;
  }
  return from.across + (to.across - from.across) * low ** 2 * (3 - 2 * low);
}

/** Whether that curve runs behind a step, not only along its edge. */
function hides(lane: Lane, from: Point, to: Point): boolean {
  if (lane.end <= from.along || lane.start >= to.along) return false;
  const one = curveAt(from, to, lane.start);
  const other = curveAt(from, to, lane.end);
  return Math.max(one, other) > lane.low + 1 && Math.min(one, other) < lane.high - 1;
}

/** Lines with round corners. */
function rounded(points: Point[], horizontal: boolean): string {
  const at = ({ along, across }: Point): string =>
    horizontal
      ? `${String(Math.round(along))},${String(Math.round(across))}`
      : `${String(Math.round(across))},${String(Math.round(along))}`;
  const toward = (from: Point, to: Point): Point => {
    const length = Math.hypot(to.along - from.along, to.across - from.across);
    const share = length === 0 ? 0 : Math.min(CORNER, length / 2) / length;
    return {
      along: from.along + (to.along - from.along) * share,
      across: from.across + (to.across - from.across) * share,
    };
  };
  return points
    .map((point, index) => {
      const before = points[index - 1];
      const after = points[index + 1];
      if (before === undefined) return `M${at(point)}`;
      if (after === undefined) return `L${at(point)}`;
      return `L${at(toward(point, before))} Q${at(point)} ${at(toward(point, after))}`;
    })
    .join(' ');
}

/**
 * The connections that would run behind a step, each led around the steps in
 * its way. All others are absent and keep their usual curve.
 */
export function edgeRoutes(
  boxes: readonly Box[],
  edges: readonly { id: string; source: string; target: string }[],
  horizontal = false,
): Map<string, EdgeRoute> {
  const lanes = boxes.map((box) => laneOf(box, horizontal));
  const known = new Map(lanes.map((lane) => [lane.id, lane]));
  const routes = new Map<string, EdgeRoute>();
  const taken: { across: number; start: number; end: number; target: string }[] = [];
  for (const edge of edges) {
    const source = known.get(edge.source);
    const target = known.get(edge.target);
    if (source === undefined || target === undefined) continue;
    const from = { along: source.end, across: (source.low + source.high) / 2 };
    const to = { along: target.start, across: (target.low + target.high) / 2 };
    const isBack = to.along < from.along;
    const hidden =
      isBack ||
      lanes.some((lane) => lane !== source && lane !== target && hides(lane, from, to));
    if (!hidden) continue;
    const most = isBack ? GAP : Math.min(GAP, (to.along - from.along) / 3);
    const start = Math.min(from.along + most, to.along - most);
    const end = Math.max(from.along + most, to.along - most);
    const beside = lanes.filter((lane) => lane.end > start && lane.start < end);
    const kept = [
      ...beside.map(({ low, high }) => ({ low: low - GAP, high: high + GAP })),
      ...taken
        .filter((other) => other.target !== edge.target)
        .filter((other) => other.end > start && other.start < end)
        .map(({ across }) => ({ low: across - BETWEEN, high: across + BETWEEN })),
    ];
    // Outward from the straight way. In this order, one look at each is enough.
    const free = (side: 1 | -1): number =>
      [...kept]
        .sort((a, b) => (side === 1 ? a.low - b.low : b.high - a.high))
        .reduce(
          (across, { low, high }) =>
            across > low + NEAR && across < high - NEAR
              ? side === 1
                ? high
                : low
              : across,
          (from.across + to.across) / 2,
        );
    const around = (side: 1 | -1): { across: number; out: number; into: number } => {
      const across = free(side);
      const inTheWay =
        (one: number) =>
        (lane: Lane): boolean =>
          Math.max(one, across) > lane.low && Math.min(one, across) < lane.high;
      // It turns in the free room before the next step and after the last one.
      const turn = (one: number, room: (lane: Lane) => number): number =>
        lanes
          .filter(inTheWay(one))
          .map(room)
          .filter((space) => space > NEAR)
          .reduce((least, space) => Math.min(least, space / 2), most);
      return {
        across,
        out: from.along + turn(from.across, (lane) => lane.start - from.along),
        into: to.along - turn(to.across, (lane) => to.along - lane.end),
      };
    };
    // A step in the way weighs more than any detour.
    const cost = ({ across, out, into }: ReturnType<typeof around>): number =>
      [
        { along: out, one: from.across },
        { along: into, one: to.across },
      ].reduce(
        (sum, { along, one }) =>
          sum +
          Math.abs(across - one) +
          100_000 *
            lanes.filter(
              (lane) =>
                along > lane.start &&
                along < lane.end &&
                Math.max(one, across) > lane.low &&
                Math.min(one, across) < lane.high,
            ).length,
        0,
      );
    const right = around(1);
    const left = around(-1);
    const { across, out, into } = cost(left) < cost(right) ? left : right;
    taken.push({ across, start, end, target: edge.target });
    const points = [
      from,
      { along: out, across: from.across },
      { along: out, across },
      { along: into, across },
      { along: into, across: to.across },
      to,
    ];
    const middle = { along: (start + end) / 2, across };
    routes.set(edge.id, {
      path: rounded(points, horizontal),
      x: horizontal ? middle.along : middle.across,
      y: horizontal ? middle.across : middle.along,
    });
  }
  return routes;
}
