/** The calculation of "What if" for the browser copy (`what_if/flow.rs` and
 * `engine/simulate.rs`). `src/test/what-if.json` pins both to the same numbers. */
import { MAX_NESTED_RUNS } from './mock-nested';
import { MAX_NESTED_DEPTH } from './nested';
import { replayGraph } from './run-controls';
import type { Range } from './what-if';
import {
  between,
  drawAmount,
  drawShare,
  FOR,
  key,
  partOf,
  unit,
  type Amount,
  type Share,
  type Typed,
} from './what-if-chance';
import type { ItemFailure, NodeKind, StoredNodeResult, Workflow } from './workflow';

const WORLDS = 40;
const PIECES = 50;
const MOST_VISITS = 400_000;
const MOST_ARRIVALS = 3_000;
const DAY_MS = 86_400_000;
const WEEK_MS = 7 * DAY_MS;
const SEED = 20_261_224;
/** `MAX_PARALLEL_NODES` in the engine. */
const AT_A_TIME = 4;
const VISITS_OF_ONE = 5_000;

/** A part of what a step does. It waits at a place, or is at work. */
interface Part {
  ms: number;
  waits: number | null;
}
interface Visit {
  parts: Part[];
  ok: boolean;
  yes: boolean | null;
}
interface Went {
  stretches: Part[];
  ok: boolean;
  failedAt: string | null;
}

/** Where the work can be, by what was done before. Pieces that go the same way
 * share it, so each way is worked out once. */
interface Spot {
  rows: StoredNodeResult[];
  ready: string[];
  failed: boolean;
  visits: Map<string, number>;
  next: Map<string, Spot>;
}

const row = (nodeId: string, status: string, yes: boolean | null): StoredNodeResult => ({
  id: 0,
  runId: '',
  nodeId,
  status,
  stdout: yes === null ? '' : String(yes),
  stderr: '',
  startedAt: '',
});

/** The ways through one workflow. */
export class Ways {
  private readonly first: Spot;
  private readonly kinds: Map<string, NodeKind>;

  constructor(private readonly workflow: Workflow) {
    this.kinds = new Map(workflow.nodes.map((node) => [node.id, node.type]));
    this.first = this.at([]);
  }

  private at(rows: StoredNodeResult[]): Spot {
    const graph = replayGraph(this.workflow, rows);
    return {
      rows: [...rows, ...graph.skipped.map((id) => row(id, 'skipped', null))],
      ready: graph.ready,
      failed: graph.error !== null,
      visits: graph.visits,
      next: new Map(),
    };
  }

  /** One piece of work from start to end. */
  go(visit: (id: string, kind: NodeKind, number: number) => Visit): Went {
    interface Begun {
      id: string;
      parts: Part[];
      until: number;
      waits: number | null;
      ok: boolean;
      yes: boolean | null;
    }
    const went: Went = { stretches: [], ok: false, failedAt: null };
    const begun: Begun[] = [];
    let spot = this.first;
    let now = 0;
    let visits = 0;
    const next = (step: Begun): boolean => {
      const part = step.parts.shift();
      if (part === undefined) return false;
      step.until = now + Math.max(0, part.ms);
      step.waits = part.waits;
      return true;
    };
    const start = (id: string): void => {
      visits++;
      const one = visit(
        id,
        this.kinds.get(id) ?? 'command',
        (spot.visits.get(id) ?? 0) + 1,
      );
      const step = { ...one, id, parts: [...one.parts], until: now, waits: null };
      next(step);
      begun.push(step);
    };
    const decides = (step: Begun): boolean => this.kinds.get(step.id) === 'approval';
    for (;;) {
      const ready = spot.ready.filter((id) => !begun.some((step) => step.id === id));
      const atWork = begun.filter((step) => step.waits === null).length;
      const approval = ready.find((id) => this.kinds.get(id) === 'approval');
      if (!begun.some(decides)) {
        if (approval !== undefined && atWork === 0) start(approval);
        else {
          let room = AT_A_TIME - atWork;
          for (const id of ready) {
            const kind = this.kinds.get(id);
            const nested = (step: Begun): boolean =>
              this.kinds.get(step.id) === 'workflow';
            if (
              room <= 0 ||
              kind === 'approval' ||
              (kind === 'workflow' && begun.some(nested))
            )
              continue;
            room--;
            start(id);
          }
        }
      }
      if (visits > VISITS_OF_ONE) return went;
      if (begun.length === 0) {
        went.ok = !spot.failed;
        return went;
      }
      // While a person decides an approval, nothing else goes on.
      const decision = begun.find(decides);
      const step =
        decision ?? begun.reduce((one, other) => (other.until < one.until ? other : one));
      const until = Math.max(step.until, now);
      const working = begun.some((one) => one.waits === null);
      const waits = decision !== undefined || !working ? step.waits : null;
      const last = went.stretches[went.stretches.length - 1];
      if (until > now) {
        if (last !== undefined && last.waits === waits) last.ms += until - now;
        else went.stretches.push({ ms: until - now, waits });
      }
      now = until;
      if (next(step)) continue;
      begun.splice(begun.indexOf(step), 1);
      const status = step.ok ? 'succeeded' : 'failed';
      const way = `${step.id} ${status} ${String(step.yes)}`;
      let then = spot.next.get(way);
      if (then === undefined) {
        then = this.at([...spot.rows, row(step.id, status, step.yes)]);
        spot.next.set(way, then);
      }
      spot = then;
      if (spot.failed) {
        went.failedAt = step.id;
        return went;
      }
    }
  }
}

/** What is known of one step (`Step` in Rust). */
export interface KnownStep {
  mark: number;
  took: Amount;
  tookFailed: Amount;
  fails: Share;
  failsAgain: Share;
  yes: Share;
  yesAgain: Share;
  cost: Amount;
  /** An AI does it, so it has a price, also when that is nothing. */
  isAi: boolean;
  asked: Share;
  wait: Amount;
  rejected: Share;
  attempts: number;
  delayMs: number;
  backoff: boolean;
  place: number;
  child: number | null;
  items: Amount;
  list: boolean;
  onItemFailure: ItemFailure;
  unfinished: boolean;
  approval: boolean;
}

export interface Flow {
  ways: Ways;
  steps: Map<string, KnownStep>;
  limited: Share;
  limitWait: Amount;
  limitPlace: number;
  mark: number;
}

export type Arrivals =
  { days: readonly (readonly number[])[]; times: Typed } | { perWeek: Typed } | null;

export interface Process {
  flows: Flow[];
  arrivals: Arrivals;
  inTurn: boolean;
  /** How long a person works on one decision, in milliseconds. */
  minutes: Typed | null;
  places: number;
  canFail: number;
}

export interface World {
  typical: number | null;
  slow: number | null;
  work: number;
  waits: number[];
  startWait: number | null;
  standing: number[] | null;
  startStanding: number | null;
  come: number[];
  decisions: number;
  minutes: number;
  cost: number;
  fails: number;
  rejected: number;
  perWeek: number | null;
  load: number | null;
  failsAt: Map<string, number>;
}

/** A step of a flow as one word. */
export const placeKey = (flow: number, id: string): string => `${String(flow)} ${id}`;

interface Piece {
  went: Went;
  cost: number;
  asked: number[];
  failedAt: { flow: number; id: string } | null;
  /** Runs of other workflows that it started, with those that these started. */
  runs: number;
}

interface Drawn {
  step: KnownStep;
  took: (luck: number) => number;
  tookFailed: (luck: number) => number;
  fails: number;
  failsAgain: number;
  yes: number;
  yesAgain: number;
  cost: (luck: number) => number;
  asked: number;
  wait: (luck: number) => number;
  rejected: number;
  items: (luck: number) => number;
}

interface DrawnFlow {
  flow: Flow;
  steps: Map<string, Drawn>;
  limited: number;
  limitWait: (luck: number) => number;
}

function drawFlow(flow: Flow, world: number, rare: number): DrawnFlow {
  const steps = new Map<string, Drawn>();
  for (const [id, step] of flow.steps) {
    const by = (what: number): number => key(SEED, world, step.mark, what);
    const fails = drawShare(step.fails, by(FOR.fails), rare) ?? 0;
    const helps = unit(by(FOR.helps));
    const yes = drawShare(step.yes, by(FOR.yes), 0.5) ?? unit(by(FOR.yes));
    steps.set(id, {
      step,
      took: drawAmount(step.took, by(FOR.took)),
      tookFailed: drawAmount(step.tookFailed, by(FOR.tookFailed)),
      fails,
      failsAgain:
        drawShare(step.failsAgain, by(FOR.failsAgain), 0.5) ??
        fails + helps * (1 - fails),
      yes,
      yesAgain: drawShare(step.yesAgain, by(FOR.yesAgain), 0.5) ?? yes,
      cost: drawAmount(step.cost, by(FOR.cost)),
      asked: drawShare(step.asked, by(FOR.asked), 0.5) ?? 0,
      wait: drawAmount(step.wait, by(FOR.wait)),
      rejected: drawShare(step.rejected, by(FOR.rejected), rare) ?? 0,
      items: step.list ? drawAmount(step.items, by(FOR.items)) : () => 1,
    });
  }
  const by = (what: number): number => key(SEED, world, flow.mark, what);
  return {
    flow,
    steps,
    limited: drawShare(flow.limited, by(FOR.limit), rare) ?? 0,
    limitWait: drawAmount(flow.limitWait, by(FOR.limitWait)),
  };
}

interface Coming {
  perWeek: number;
  moments: number[];
}

function comingIn(arrivals: Arrivals, world: number): Coming | null {
  if (arrivals === null) return null;
  const luck = (what: number, a: number, b: number): number =>
    key(SEED, world, what, a, b);
  const horizon = (perWeek: number): number => {
    const perDay = perWeek / 7;
    const wanted = Math.min(364, Math.max(28, Math.ceil(PIECES / perDay)));
    const days = Math.min(wanted, Math.max(1, Math.floor(MOST_ARRIVALS / perDay)));
    return days >= 7 ? Math.floor(days / 7) * 7 : days;
  };
  const moments: number[] = [];
  let perWeek: number;
  if ('perWeek' in arrivals) {
    perWeek = between(luck(FOR.perWeek, 0, 0), arrivals.perWeek);
    if (perWeek <= 0) return null;
    const days = horizon(perWeek);
    const count = Math.round((perWeek * days) / 7);
    for (let piece = 0; piece < count; piece++) {
      // The first five days of each week, from nine to five.
      const any = Math.floor(unit(luck(FOR.day, piece, 0)) * days);
      const day = any % 7 >= 5 ? any - (any % 7) + (any % 5) : any;
      const hour = 9 + 8 * unit(luck(FOR.moment, piece, 0));
      moments.push((day + hour / 24) * DAY_MS);
    }
  } else {
    const { days: seen } = arrivals;
    const all = seen.reduce((sum, day) => sum + day.length, 0);
    const times = between(luck(FOR.perWeek, 0, 0), arrivals.times);
    const expected = (all / Math.max(1, seen.length)) * 7 * times;
    if (expected <= 0) return null;
    const days = horizon(expected);
    const weeks = Math.floor(seen.length / 7);
    let number = 0;
    for (let day = 0; day < days; day++) {
      const pick = unit(luck(FOR.day, day, 0));
      const source =
        weeks >= 3
          ? Math.floor(pick * weeks) * 7 + (day % 7)
          : Math.floor(pick * seen.length);
      for (const moment of seen[source] ?? []) {
        number++;
        const part = unit(luck(FOR.copies, number, 0));
        const copies = Math.floor(times) + (part < times % 1 ? 1 : 0);
        for (let copy = 0; copy < copies; copy++) {
          const later = copy === 0 ? 0 : unit(luck(FOR.moment, number, copy)) * 3_600_000;
          moments.push(day * DAY_MS + moment + later);
        }
      }
    }
    perWeek = (moments.length / days) * 7;
  }
  moments.sort((a, b) => a - b);
  return { perWeek, moments };
}

/** The smallest first; the earlier one of two that are the same. */
class Heap<T> {
  private readonly all: { at: number; order: number; next: T }[] = [];
  private count = 0;

  private before(a: number, b: number): boolean {
    const [one, other] = [this.all[a], this.all[b]];
    if (one === undefined || other === undefined) return false;
    return one.at < other.at || (one.at === other.at && one.order < other.order);
  }

  private swap(a: number, b: number): void {
    const [one, other] = [this.all[a], this.all[b]];
    if (one === undefined || other === undefined) return;
    this.all[a] = other;
    this.all[b] = one;
  }

  push(at: number, next: T): void {
    this.all.push({ at, order: ++this.count, next });
    let index = this.all.length - 1;
    while (index > 0) {
      const above = (index - 1) >> 1;
      if (!this.before(index, above)) return;
      this.swap(index, above);
      index = above;
    }
  }

  pop(): { at: number; next: T } | undefined {
    const first = this.all[0];
    const last = this.all.pop();
    if (first === undefined || last === undefined || first === last) return first;
    this.all[0] = last;
    let index = 0;
    for (;;) {
      const [left, right] = [2 * index + 1, 2 * index + 2];
      let least = index;
      if (this.before(left, least)) least = left;
      if (this.before(right, least)) least = right;
      if (least === index) return first;
      this.swap(index, least);
      index = least;
    }
  }
}

/** One after another, or beside each other, with one person who takes one
 * decision at a time. Times in whole microseconds. */
function queue(
  pieces: readonly Piece[],
  coming: Coming,
  { inTurn, places }: Process,
  minutes: number,
): { took: number[]; startWait: number; waits: number[] } {
  const micro = (ms: number): number => Math.round(ms * 1000);
  const come = coming.moments.map(micro);
  const took = come.map(() => 0);
  const waits = Array.from({ length: places }, () => 0);
  let startWait = 0;
  const heap = new Heap<{ piece: number; index: number; asks: boolean }>();
  come.forEach((moment, piece) => {
    if (!inTurn || piece === 0) heap.push(moment, { piece, index: 0, asks: false });
  });
  let personFree = 0;
  const askedAt = new Map<number, number>();
  for (let one = heap.pop(); one !== undefined; one = heap.pop()) {
    const { at: now, next } = one;
    const { piece, index, asks } = next;
    const came = come[piece] ?? now;
    const stretch = pieces[piece % Math.max(1, pieces.length)]?.went.stretches[index];
    if (stretch === undefined) {
      took[piece] = Math.max(0, now - came) / 1000;
      const following = come[piece + 1];
      if (inTurn && following !== undefined)
        heap.push(Math.max(now, following), { piece: piece + 1, index: 0, asks: false });
      continue;
    }
    if (index === 0 && !asks) startWait += Math.max(0, now - came) / 1000;
    if (asks) {
      const over = Math.max(now, personFree) + micro(minutes);
      personFree = over;
      const { waits: place } = stretch;
      if (place !== null)
        waits[place] = (waits[place] ?? 0) + (over - (askedAt.get(piece) ?? now)) / 1000;
      heap.push(over, { piece, index: index + 1, asks: false });
    } else if (stretch.waits === null) {
      heap.push(now + micro(stretch.ms), { piece, index: index + 1, asks: false });
    } else {
      askedAt.set(piece, now);
      const works = Math.min(minutes, stretch.ms);
      heap.push(now + micro(stretch.ms - works), { piece, index, asks: true });
    }
  }
  return { took, startWait, waits };
}

const sum = (values: readonly number[]): number =>
  values.reduce((all, one) => all + one, 0);

function worldOf(
  process: Process,
  world: number,
  count: number,
  reached: Set<string>,
  visited: { count: number },
): World {
  const rare = 0.5 / Math.max(1, process.canFail);
  const known = process.flows.map((flow) => drawFlow(flow, world, rare));
  const pieces: Piece[] = [];

  const walk = (piece: Piece, index: number, base: number, depth: number): Went => {
    const own = known[index];
    if (own === undefined || depth > MAX_NESTED_DEPTH)
      return { stretches: [], ok: true, failedAt: null };
    const went = own.flow.ways.go((id, kind, number) => {
      visited.count++;
      reached.add(placeKey(index, id));
      const found = own.steps.get(id);
      if (found === undefined) return { parts: [], ok: true, yes: null };
      const { step } = found;
      if (step.unfinished) return { parts: [], ok: false, yes: null };
      const luck = (attempt: number, what: number): number =>
        unit(key(base, step.mark, number, attempt, what));
      const ask = (): Part => {
        piece.asked[step.place] = (piece.asked[step.place] ?? 0) + 1;
        return { ms: found.wait(luck(0, FOR.wait)), waits: step.place };
      };
      if (kind === 'approval') {
        if (luck(0, FOR.asked) >= found.asked) return { parts: [], ok: true, yes: null };
        return {
          parts: [ask()],
          ok: luck(0, FOR.rejected) >= found.rejected,
          yes: null,
        };
      }
      const parts: Part[] = [];
      if (step.child !== null) {
        const items = Math.max(0, Math.round(found.items(luck(0, FOR.items))));
        let failed = 0;
        for (let item = 0; item < items; item++) {
          // One more does not start, and that counts as a failure.
          if (piece.runs < MAX_NESTED_RUNS) {
            piece.runs++;
            const child = walk(
              piece,
              step.child,
              key(base, step.mark, number, item),
              depth + 1,
            );
            parts.push(...child.stretches);
            if (child.ok) continue;
          }
          failed++;
          if (step.onItemFailure === 'stop') break;
        }
        const stops = step.onItemFailure === 'stop' || !step.list;
        const ok = failed === 0 || (!stops && failed < items);
        if (ok) piece.failedAt = null;
        return { parts, ok, yes: null };
      }
      let ms = 0;
      let ok = false;
      for (let attempt = 1; attempt <= Math.max(1, step.attempts); attempt++) {
        ok = luck(attempt, FOR.fails) >= (attempt === 1 ? found.fails : found.failsAgain);
        ms += (ok ? found.took : found.tookFailed)(luck(attempt, FOR.took));
        piece.cost += found.cost(luck(attempt, FOR.cost));
        if (ok) break;
        if (attempt < step.attempts)
          ms += Math.min(
            60_000,
            step.delayMs * (step.backoff ? 2 ** Math.min(attempt - 1, 6) : 1),
          );
      }
      parts.push({ ms, waits: null });
      if (luck(0, FOR.asked) < found.asked) parts.push(ask());
      const share = number === 1 ? found.yes : found.yesAgain;
      return {
        parts,
        ok,
        yes: kind === 'condition' ? luck(0, FOR.yes) < share : null,
      };
    });
    if (!went.ok && piece.failedAt === null && went.failedAt !== null)
      piece.failedAt = { flow: index, id: went.failedAt };
    const luck = (what: number): number => unit(key(base, own.flow.mark, what));
    if (luck(FOR.limit) < own.limited) {
      const place = own.flow.limitPlace;
      piece.asked[place] = (piece.asked[place] ?? 0) + 1;
      went.stretches.push({ ms: own.limitWait(luck(FOR.limitWait)), waits: place });
    }
    return went;
  };

  for (let number = 0; number < count; number++) {
    const piece: Piece = {
      went: { stretches: [], ok: false, failedAt: null },
      cost: 0,
      asked: Array.from({ length: process.places }, () => 0),
      failedAt: null,
      runs: 0,
    };
    piece.went = walk(piece, 0, key(SEED, world, number), 0);
    if (piece.went.ok) piece.failedAt = null;
    pieces.push(piece);
  }
  const minutes =
    process.minutes === null
      ? 0
      : between(key(SEED, world, FOR.minutes), process.minutes);
  const coming = comingIn(process.arrivals, world);
  const queued = coming === null ? null : queue(pieces, coming, process, minutes);
  const whole = pieces.map(({ went }) => sum(went.stretches.map(({ ms }) => ms)));
  const isOk = (number: number): boolean =>
    pieces[number % Math.max(1, pieces.length)]?.went.ok === true;
  const took = (queued?.took ?? whole).filter((_, number) => isOk(number));
  took.sort((a, b) => a - b);
  const alone = (place: number | null): number =>
    sum(
      pieces.flatMap(({ went }) =>
        went.stretches.filter(({ waits }) => waits === place).map(({ ms }) => ms),
      ),
    ) / count;
  const waits =
    queued === null
      ? Array.from({ length: process.places }, (_, place) => alone(place))
      : queued.waits.map((ms) => ms / Math.max(1, queued.took.length));
  const rate = coming === null ? null : coming.perWeek / WEEK_MS;
  const startWait =
    queued === null ? null : queued.startWait / Math.max(1, queued.took.length);
  const decisions = sum(pieces.map(({ asked }) => sum(asked))) / count;
  const failsAt = new Map<string, number>();
  for (const { failedAt } of pieces) {
    if (failedAt === null) continue;
    const at = placeKey(failedAt.flow, failedAt.id);
    failsAt.set(at, (failsAt.get(at) ?? 0) + 1 / count);
  }
  const refused = ({ failedAt }: Piece): boolean =>
    failedAt !== null &&
    process.flows[failedAt.flow]?.steps.get(failedAt.id)?.approval === true;
  const share = (test: (piece: Piece) => boolean): number =>
    pieces.filter(test).length / count;
  return {
    typical: partOf(took, 0.5),
    slow: partOf(took, 0.9),
    work: alone(null),
    waits,
    startWait,
    standing: rate === null ? null : waits.map((ms) => ms * rate),
    startStanding: rate === null || startWait === null ? null : startWait * rate,
    load: rate === null || !process.inTurn ? null : (sum(whole) / count) * rate,
    come: Array.from({ length: process.places }, (_, place) =>
      share(({ asked }) => (asked[place] ?? 0) > 0),
    ),
    decisions,
    minutes: decisions * minutes,
    cost: sum(pieces.map(({ cost }) => cost)) / count,
    fails: share((piece) => !piece.went.ok && !refused(piece)),
    rejected: share((piece) => !piece.went.ok && refused(piece)),
    perWeek: coming?.perWeek ?? null,
    failsAt,
  };
}

/** How many worlds and pieces there is time for. */
export function sizeOf(process: Process): [number, number] {
  const visited = { count: 0 };
  worldOf(process, 0, 10, new Set(), visited);
  const each = Math.max(1, Math.floor(visited.count / 10));
  if (each * WORLDS * PIECES <= MOST_VISITS) return [WORLDS, PIECES];
  return [
    25,
    Math.min(PIECES, Math.max(15, Math.floor(Math.floor(MOST_VISITS / each) / 25))),
  ];
}

export function runProcess(
  process: Process,
  [worlds, pieces]: readonly [number, number],
): { worlds: World[]; reached: Set<string> } {
  const reached = new Set<string>();
  return {
    worlds: Array.from({ length: worlds }, (_, world) =>
      worldOf(process, world, pieces, reached, { count: 0 }),
    ),
    reached,
  };
}

function spread(values: (number | null)[]): Range | undefined {
  const known = values.filter((value) => value !== null).sort((a, b) => a - b);
  // Some worlds without an answer are no answer.
  if (known.length * 2 < values.length) return undefined;
  const [low, mid, high] = [partOf(known, 0.1), partOf(known, 0.5), partOf(known, 0.9)];
  return low === null || mid === null || high === null ? undefined : { low, mid, high };
}

/** Where most of the worlds lie: a tenth is below, a tenth above. */
export const rangeOf = (
  worlds: readonly World[],
  of: (world: World) => number | null,
): Range | undefined => spread(worlds.map(of));

/** The difference in each world, so that the same luck stands on both sides. */
export const differenceOf = (
  before: readonly World[],
  after: readonly World[],
  of: (world: World) => number | null,
): Range | undefined =>
  spread(
    before.map((world, index) => {
      const other = after[index];
      const [was, is] = [of(world), other === undefined ? null : of(other)];
      return was === null || is === null ? null : is - was;
    }),
  );
