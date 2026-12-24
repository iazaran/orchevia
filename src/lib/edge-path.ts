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

/** Points of the usual curve between two steps. */
function curve(from: Point, to: Point): Point[] {
  const middle = (from.along + to.along) / 2;
  return Array.from({ length: 23 }, (_, index) => {
    const t = (index + 1) / 24;
    const back = 1 - t;
    const mix = (a: number, b: number, c: number, d: number): number =>
      back ** 3 * a + 3 * back ** 2 * t * b + 3 * back * t ** 2 * c + t ** 3 * d;
    return {
      along: mix(from.along, middle, middle, to.along),
      across: mix(from.across, from.across, to.across, to.across),
    };
  });
}

const covers = (lane: Lane, { along, across }: Point): boolean =>
  along > lane.start && along < lane.end && across > lane.low && across < lane.high;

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
      curve(from, to).some((point) =>
        lanes.some((lane) => lane !== source && lane !== target && covers(lane, point)),
      );
    if (!hidden) continue;
    const gap = isBack ? GAP : Math.min(GAP, (to.along - from.along) / 3);
    const start = Math.min(from.along + gap, to.along - gap);
    const end = Math.max(from.along + gap, to.along - gap);
    const beside = lanes.filter((lane) => lane.end > start && lane.start < end);
    // Outward from the straight way, step by step, until nothing is there.
    const free = (side: 1 | -1): number => {
      let across = (from.across + to.across) / 2;
      for (let moved = true; moved;) {
        moved = false;
        for (const lane of beside)
          if (across > lane.low - GAP && across < lane.high + GAP) {
            across = side === 1 ? lane.high + GAP : lane.low - GAP;
            moved = true;
          }
        for (const other of taken)
          if (
            other.target !== edge.target &&
            other.end > start &&
            other.start < end &&
            Math.abs(other.across - across) < BETWEEN
          ) {
            across = other.across + side * BETWEEN;
            moved = true;
          }
      }
      return across;
    };
    const cost = (across: number): number =>
      Math.abs(across - from.across) + Math.abs(across - to.across);
    const right = free(1);
    const left = free(-1);
    const across = cost(left) < cost(right) ? left : right;
    taken.push({ across, start, end, target: edge.target });
    const points = [
      from,
      { along: from.along + gap, across: from.across },
      { along: from.along + gap, across },
      { along: to.along - gap, across },
      { along: to.along - gap, across: to.across },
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
