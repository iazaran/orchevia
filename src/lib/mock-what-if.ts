/** "What if" in the browser copy (twin of `what_if.rs` and
 * `what_if/history.rs`). It reads the simulated runs and saves nothing. */
import { nestedBelow, nestedSteps } from './nested';
import { noAnswerOf, standsInOf } from './no-answer';
import { isPractice, isRecord, resultMetadata } from './run-controls';
import { stepLabel } from './run-report';
import { opinionPart } from './second-opinion';
import { missingIn } from './unfinished';
import {
  ENOUGH_RUNS,
  type Assumed,
  type Between,
  type Change,
  type Count,
  type Difference,
  type ProcessView,
  type Range,
  type Shift,
  type Side,
  type StepRef,
  type StepView,
  type Usual,
  type Waiting,
  type What,
  type WhatIf,
  type WhatIfNote,
  type WhatIfRequest,
} from './what-if';
import {
  mark,
  partOf,
  seenAmount,
  type Amount,
  type Share,
  type Tally,
  type Typed,
} from './what-if-chance';
import { applyChange, canRetry, isEdit, outsideSteps } from './what-if-change';
import {
  differenceOf,
  placeKey,
  rangeOf,
  runProcess,
  sizeOf,
  Ways,
  type Arrivals,
  type Flow,
  type KnownStep,
  type Process,
  type World,
} from './what-if-flow';
import type { StoredNodeResult, StoredRun, Workflow, WorkflowNode } from './workflow';

const MOST_RUNS = 300;
const DAY_MS = 86_400_000;
const MOST_DAYS_MS = 180 * DAY_MS;
const DAYS_OF_WORK = 56;
const MOST_MS = 31_536_000_000;

/** What the calculation reads from the browser copy. */
export interface WhatIfHost {
  workflow(id: string): Workflow | undefined;
  runs: readonly StoredRun[];
  rows(runId: string): readonly StoredNodeResult[];
  /** The run's own copy of its workflow. */
  definition(runId: string): Workflow | undefined;
  inTurn(workflow: Workflow): ProcessView['inTurn'];
  entries(workflowId: string): { state: string; createdAt: string; decidedAt: string }[];
}

interface Attempts {
  took: number[];
  tookFailed: number[];
  first: Tally;
  again: Tally;
  costs: number[];
  unknownCosts: number;
  runs: Set<number>;
}
interface Seen {
  runs: number[];
  older: number;
  own: Attempts;
  others: Map<string, Attempts>;
  tests: Map<string, Attempts>;
  yes: Tally;
  yesAgain: Tally;
  asked: Tally;
  waits: number[];
  rejected: Tally;
  items: number[];
}
interface History {
  ids: string[];
  finished: number;
  failed: number;
  stopped: number;
  open: number;
  starts: number[];
  first: number | null;
  steps: Map<string, Seen>;
  limits: Tally;
  limitWaits: number[];
}
interface Visit {
  count: number;
  tried: number;
  before: number;
  asked: boolean;
  askedAt: string | undefined;
  /** What an answer and its check by other AIs cost so far; null: not known. */
  checked: number | null | undefined;
}

const none = (): Tally => ({ yes: 0, of: 0 });
const add = (tally: Tally, yes: boolean): void => {
  tally.of += 1;
  if (yes) tally.yes += 1;
};
const noAttempts = (): Attempts => ({
  took: [],
  tookFailed: [],
  first: none(),
  again: none(),
  costs: [],
  unknownCosts: 0,
  runs: new Set(),
});
const noVisit = (count = 0): Visit => ({
  count,
  tried: 0,
  before: 0,
  asked: false,
  askedAt: undefined,
  checked: undefined,
});
const apart = (from: string | undefined, to: string | undefined): number[] =>
  from === undefined || to === undefined
    ? []
    : [Math.max(0, Date.parse(to) - Date.parse(from))];

function getOr<K, V>(map: Map<K, V>, key: K, make: () => V): V {
  const found = map.get(key);
  if (found !== undefined) return found;
  const made = make();
  map.set(key, made);
  return made;
}

interface Row {
  row: StoredNodeResult;
  about: Record<string, unknown>;
  ms: number;
  /** The part of this row when other AIs check the answer. */
  part: string | undefined;
}

function realRows(rows: readonly StoredNodeResult[]): Row[] {
  return rows.flatMap((row) => {
    const about = resultMetadata(row);
    const reused = isRecord(about.reusedFrom) && about.reusedFrom.runId !== undefined;
    const part = opinionPart(row)?.part;
    // The end of a check asks no AI itself, but it ends a real question.
    const real =
      !reused &&
      about.rehearsed === undefined &&
      ![about.simulated, about.stored].includes(true) &&
      // An AI that did not answer says nothing about its work.
      noAnswerOf(row)?.goesOn === undefined &&
      (part !== undefined || about.notDispatched !== true);
    const measured = row.durationMs ?? 0;
    const ms = measured > 0 ? measured : (apart(row.startedAt, row.finishedAt)[0] ?? 0);
    return real ? [{ row, about, ms, part }] : [];
  });
}

const costOf = ({ about }: Row): number | null => {
  const cost = isRecord(about.agentUsage) ? about.agentUsage.reported_cost_usd : null;
  return typeof cost === 'number' && Number.isFinite(cost) && cost >= 0 ? cost : null;
};

function ended(attempts: Attempts, visit: Visit, run: number, one: Row): void {
  const { status } = one.row;
  if (status === 'asking') visit.before += one.ms;
  if (!['succeeded', 'failed', 'retrying'].includes(status)) return;
  const hasFailed = status !== 'succeeded';
  attempts.runs.add(run);
  (hasFailed ? attempts.tookFailed : attempts.took).push(one.ms + visit.before);
  add(visit.tried === 0 ? attempts.first : attempts.again, hasFailed);
  visit.tried += 1;
  visit.before = 0;
  if (status !== 'retrying') Object.assign(visit, noVisit(visit.count + 1));
}

function pay(attempts: Attempts, cost: number | null): void {
  if (cost === null) attempts.unknownCosts += 1;
  else attempts.costs.push(cost);
}

/** The answer, its check by other AIs and a correction are one attempt. */
function attempt(attempts: Attempts, visit: Visit, run: number, one: Row): void {
  const { status } = one.row;
  const isEnd = status === 'succeeded' || status === 'failed';
  if (one.part !== undefined) {
    if (status === 'checked') {
      const cost = costOf(one);
      const { checked = 0 } = visit;
      visit.checked = checked === null || cost === null ? null : checked + cost;
      visit.before += one.ms;
    } else if (isEnd) {
      if (visit.checked === undefined) {
        // All of it comes from an earlier run.
        Object.assign(visit, noVisit(visit.count + 1));
        return;
      }
      pay(attempts, visit.checked);
    }
  } else if (isEnd || status === 'retrying' || status === 'asking')
    pay(attempts, costOf(one));
  ended(attempts, visit, run, one);
}

function decided(seen: Seen, visit: Visit, { row, about }: Row): void {
  if (row.status === 'paused') {
    visit.asked = true;
    visit.askedAt ??= row.startedAt;
  } else if (row.status === 'approved' || row.status === 'rejected') {
    const byPerson = about.standing === undefined && about.sent !== true;
    add(seen.asked, byPerson);
    if (byPerson) {
      seen.waits.push(...apart(visit.askedAt, row.finishedAt));
      add(seen.rejected, row.status === 'rejected');
    }
    Object.assign(visit, noVisit());
  }
}

function historyOf(host: WhatIfHost, workflow: Workflow, now: Date): History {
  const newest = host.runs
    .filter((run) => run.workflowId === workflow.id)
    .sort((a, b) => b.startedAt.localeCompare(a.startedAt) || (a.id < b.id ? -1 : 1));
  const isTest = (run: StoredRun): boolean => run.execution?.trial !== undefined;
  const runs = [
    ...newest.filter((run) => !isTest(run) && !isPractice(run)).slice(0, MOST_RUNS),
    ...newest.filter(isTest).slice(0, MOST_RUNS),
  ].filter((run) => Date.parse(run.startedAt) >= now.getTime() - MOST_DAYS_MS);
  const history: History = {
    ids: runs.map((run) => run.id),
    finished: 0,
    failed: 0,
    stopped: 0,
    open: 0,
    starts: [],
    first: null,
    steps: new Map(),
    limits: none(),
    limitWaits: [],
  };
  const nodes = new Map(workflow.nodes.map((node) => [node.id, node]));
  runs.forEach((run, index) => {
    const rows = realRows(host.rows(run.id));
    if (!isTest(run)) countRun(history, run, rows);
    const then = new Map(
      host.definition(run.id)?.nodes.map((node) => [node.id, node]) ?? [],
    );
    stepsOf(history, nodes, then, index, isTest(run), rows);
  });
  return history;
}

function countRun(history: History, run: StoredRun, rows: Row[]): void {
  if (run.status === 'succeeded') history.finished += 1;
  else if (run.status === 'failed') history.failed += 1;
  else if (run.status === 'cancelled') history.stopped += 1;
  else history.open += 1;
  const at = Date.parse(run.startedAt);
  const { nested, recoveredFrom } = run.execution ?? {};
  if (nested === undefined && recoveredFrom === undefined) history.starts.push(at);
  history.first = Math.min(history.first ?? at, at);
  let since: string | undefined;
  let paused = false;
  for (const { row } of rows)
    if (row.status === 'guardPaused') {
      since = row.finishedAt;
      paused = true;
    } else if (row.status === 'guardContinued') {
      history.limitWaits.push(...apart(since, row.finishedAt));
      since = undefined;
    }
  add(history.limits, paused);
}

function stepsOf(
  history: History,
  nodes: ReadonlyMap<string, WorkflowNode>,
  definition: ReadonlyMap<string, WorkflowNode>,
  index: number,
  tested: boolean,
  rows: Row[],
): void {
  const visits = new Map<string, Visit>();
  for (const one of rows) {
    const { row, about } = one;
    const node = nodes.get(row.nodeId);
    const then = definition.get(row.nodeId);
    if (about.feedbackCheck !== undefined || node === undefined) continue;
    if (then !== undefined && then.type !== node.type) continue;
    const seen = getOr(history.steps, row.nodeId, () => ({
      runs: [],
      older: 0,
      own: noAttempts(),
      others: new Map(),
      tests: new Map(),
      yes: none(),
      yesAgain: none(),
      asked: none(),
      waits: [],
      rejected: none(),
      items: [],
    }));
    const visit = getOr(visits, row.nodeId, () => noVisit());
    const profile = standsInOf(one.row)?.by.id ?? then?.config.agentProfileId;
    if (tested) {
      if (node.type === 'agent' && profile !== undefined)
        attempt(getOr(seen.tests, profile, noAttempts), visit, index, one);
      continue;
    }
    if (['skipped', 'cancelled', 'running'].includes(row.status)) continue;
    if (seen.runs[seen.runs.length - 1] !== index) {
      seen.runs.push(index);
      if (
        then !== undefined &&
        JSON.stringify(then.config) !== JSON.stringify(node.config)
      )
        seen.older += 1;
    }
    if (node.type === 'approval') {
      decided(seen, visit, one);
      continue;
    }
    if (row.status === 'asking') {
      visit.asked = true;
      visit.askedAt = row.finishedAt;
    } else if (row.status === 'answered') {
      seen.waits.push(...apart(visit.askedAt, row.finishedAt ?? row.startedAt));
      visit.askedAt = undefined;
    } else if (row.status === 'succeeded' || row.status === 'failed') {
      if (node.type === 'agent') add(seen.asked, visit.asked);
      const { branch, nested } = about;
      if (branch === 'true' || branch === 'false')
        add(visit.count === 0 ? seen.yes : seen.yesAgain, branch === 'true');
      if (isRecord(nested) && Array.isArray(nested.items))
        seen.items.push(nested.items.length);
    }
    const isOther = profile !== undefined && node.config.agentProfileId !== profile;
    const attempts = isOther ? getOr(seen.others, profile, noAttempts) : seen.own;
    (node.type === 'agent' ? attempt : ended)(attempts, visit, index, one);
  }
}

/** What is known of a step with one AI: in real runs, then in tests. */
function withAi(
  seen: Seen,
  profile: string | undefined,
  now: string | undefined,
): [Attempts, number, number] {
  const real = profile === now ? seen.own : seen.others.get(profile ?? '');
  const tests = profile === undefined ? undefined : seen.tests.get(profile);
  const all = structuredClone(real ?? noAttempts());
  if (tests !== undefined) {
    all.took.push(...tests.took);
    all.tookFailed.push(...tests.tookFailed);
    all.costs.push(...tests.costs);
    all.unknownCosts += tests.unknownCosts;
    for (const part of ['first', 'again'] as const) {
      all[part].yes += tests[part].yes;
      all[part].of += tests[part].of;
    }
  }
  return [all, all.runs.size, tests?.runs.size ?? 0];
}

function usual(samples: readonly number[]): Usual | undefined {
  const sorted = [...samples].sort((a, b) => a - b);
  const [typical, slow] = [partOf(sorted, 0.5), partOf(sorted, 0.9)];
  return typical === null || slow === null
    ? undefined
    : { typical, slow, count: sorted.length };
}
const countOf = (tally: Tally | undefined): Count | undefined =>
  tally !== undefined && tally.of > 0 ? { ...tally } : undefined;

function checkBetween({ low, high }: Between, most: number): void {
  if (!(Number.isFinite(low) && Number.isFinite(high) && low >= 0 && low <= high))
    throw new Error('Type a number, or two with the smaller one first.');
  if (high > most) throw new Error('This number is too large.');
}

const MOST: Record<What, number> = {
  took: MOST_MS,
  wait: MOST_MS,
  fails: 1,
  yes: 1,
  cost: 100_000,
  items: 50,
};

function check(request: WhatIfRequest): void {
  if (request.changes.length > 20 || request.assumed.length > 500)
    throw new Error('These are too many changes at once.');
  if (request.perWeek) checkBetween(request.perWeek, 100_000);
  if (request.minutes) checkBetween(request.minutes, 1_440);
  for (const one of request.assumed) checkBetween(one, MOST[one.what]);
  for (const change of request.changes) {
    if (change.kind === 'volume') checkBetween(change.perWeek, 100_000);
    if ((change.kind === 'answer' || change.kind === 'addApproval') && change.waitMs)
      checkBetween(change.waitMs, MOST_MS);
    if (change.kind === 'ai') {
      if (change.tookMs) checkBetween(change.tookMs, MOST_MS);
      if (change.costUsd) checkBetween(change.costUsd, 100_000);
    }
  }
}

interface Place {
  kind: Waiting['kind'];
  workflowId: string;
  stepId: string;
  label: string;
}
interface Built {
  process: Process;
  places: Place[];
  ids: string[];
  workflows: Workflow[];
  labels: Map<string, string>;
  missing: { flow: number; stepId: string; what: What }[];
  usesAi: boolean;
}

const QUICK = new Set(['start', 'end', 'condition', 'approval']);
const isTyped = (amount: Amount): amount is Typed => Array.isArray(amount);
const isSeen = (amount: Amount): boolean => amount !== null && !isTyped(amount);
const nameOf = (node: WorkflowNode): string => stepLabel(node.id, node.label);

/** Everything that both sides are built from. */
class Known {
  constructor(
    readonly request: WhatIfRequest,
    readonly saved: ReadonlyMap<string, Workflow>,
    readonly histories: ReadonlyMap<string, History>,
    readonly days: number[][],
  ) {}

  typed(workflowId: string, stepId: string, what: What): Typed | null {
    const same = (one: Assumed): boolean =>
      one.workflowId === workflowId && one.stepId === stepId && one.what === what;
    const found = this.request.assumed.filter(same);
    const last = found[found.length - 1];
    return last === undefined ? null : [last.low, last.high];
  }

  private was(workflowId: string, id: string): WorkflowNode | undefined {
    return this.saved.get(workflowId)?.nodes.find((node) => node.id === id);
  }

  seen(workflowId: string, node: WorkflowNode): Seen | undefined {
    return this.was(workflowId, node.id)?.type === node.type
      ? this.histories.get(workflowId)?.steps.get(node.id)
      : undefined;
  }

  attempts(workflowId: string, node: WorkflowNode): Attempts {
    const seen = this.seen(workflowId, node);
    if (seen === undefined) return noAttempts();
    if (node.type !== 'agent') return seen.own;
    const now = this.was(workflowId, node.id)?.config.agentProfileId;
    return withAi(seen, node.config.agentProfileId, now)[0];
  }

  build(
    workflow: Workflow,
    below: ReadonlyMap<string, Workflow>,
    changes: Change[],
  ): Built {
    // As a sorted map in Rust.
    const others = [...below].filter(([id]) => id !== workflow.id);
    others.sort(([a], [b]) => (a < b ? -1 : 1));
    const workflows = [workflow, ...others.map(([, one]) => one)];
    const { minutes } = this.request;
    const built: Built = {
      process: {
        flows: [],
        arrivals: this.arrivals(changes),
        inTurn: false,
        minutes: minutes ? [minutes.low * 60_000, minutes.high * 60_000] : null,
        places: 0,
        canFail: 0,
      },
      places: [],
      ids: [workflow.id, ...others.map(([id]) => id)],
      workflows,
      labels: new Map(),
      missing: [],
      usesAi: false,
    };
    workflows.forEach((one, index) => {
      const steps: Flow['steps'] = new Map();
      for (const node of one.nodes) {
        steps.set(
          node.id,
          this.step(one, node, index === 0 ? changes : [], index, built),
        );
        built.labels.set(placeKey(index, node.id), nameOf(node));
      }
      const history = this.histories.get(one.id);
      built.places.push({
        kind: 'limit',
        workflowId: one.id,
        stepId: '',
        label: one.name,
      });
      const { limits } = history ?? {};
      built.process.flows.push({
        ways: new Ways(one),
        steps,
        limited: limits !== undefined && limits.yes > 0 ? limits : [0, 0],
        limitWait: seenAmount(history?.limitWaits ?? []),
        limitPlace: built.places.length - 1,
        mark: mark(one.id),
      });
    });
    built.process.places = built.places.length;
    return built;
  }

  private step(
    workflow: Workflow,
    node: WorkflowNode,
    changes: Change[],
    index: number,
    built: Built,
  ): KnownStep {
    const { id, type, config } = node;
    const typed = (what: What): Typed | null => this.typed(workflow.id, id, what);
    const amount = (what: What, all: readonly number[]): Amount =>
      typed(what) ?? seenAmount(all);
    const share = (what: What, tally: Tally | undefined): Share =>
      typed(what) ?? (tally !== undefined && tally.of > 0 ? tally : null);
    const seen = this.seen(workflow.id, node);
    const attempts = this.attempts(workflow.id, node);
    const rule = changes.some((change) => change.kind === 'noAi' && change.stepId === id);
    const isAi = type === 'agent' && !rule;
    const missing: What[] = [];
    let took = amount('took', attempts.took);
    const tookFailed = amount('took', attempts.tookFailed);
    let cost: Amount = isAi ? amount('cost', attempts.costs) : [0, 0];
    if (isAi) built.usesAi = true;
    for (const change of changes) {
      if (change.kind !== 'ai' || change.stepId !== id || rule) continue;
      if (change.tookMs) took = [change.tookMs.low, change.tookMs.high];
      if (change.costUsd) cost = [change.costUsd.low, change.costUsd.high];
    }
    if (rule) took = [0, 1000];
    else if (type === 'wait') {
      const ms = (config.waitSecs ?? 0) * 1000;
      took = [ms, ms];
    } else if (took === null) {
      if (QUICK.has(type)) took = [0, 0];
      else if (type !== 'workflow') missing.push('took');
    }
    if (cost === null || (attempts.unknownCosts > 0 && !isTyped(cost)))
      missing.push('cost');
    const yes = share('yes', seen?.yes);
    if (type === 'condition' && yes === null) missing.push('yes');
    const approval = type === 'approval';
    const asks = approval || (isAi && config.askQuestions === true);
    // How long it takes says nothing about how often it happens.
    const isAsked = asks && (seen?.asked.of ?? 0) > 0;
    const asked: Share = isAsked && seen ? seen.asked : approval ? [1, 1] : [0, 0];
    let wait = amount('wait', seen?.waits ?? []);
    if (approval && wait === null)
      wait = seenAmount(
        workflow.nodes.flatMap((other) =>
          other.type === 'approval' ? (this.seen(workflow.id, other)?.waits ?? []) : [],
        ),
      );
    for (const change of asks ? changes : [])
      if (change.kind === 'answer' && (change.stepId ?? id) === id)
        wait = [change.waitMs.low, change.waitMs.high];
    if (approval && seen === undefined) {
      const leads = (to: string): boolean =>
        workflow.edges.some((edge) => edge.source === id && edge.target === to);
      for (const change of changes)
        if (change.kind === 'addApproval' && leads(change.before) && change.waitMs) {
          wait = [change.waitMs.low, change.waitMs.high];
          break;
        }
    }
    if (approval && wait === null) missing.push('wait');
    const list = type === 'workflow' && (config.forEach ?? '').trim() !== '';
    let items = list ? amount('items', seen?.items ?? []) : null;
    if (list && items === null) {
      missing.push('items');
      items = [1, 1];
    }
    if (type !== 'start' && type !== 'end') built.process.canFail += 1;
    built.missing.push(...missing.map((what) => ({ flow: index, stepId: id, what })));
    const retry = canRetry(type) && !rule ? config.retry : undefined;
    built.places.push({
      kind: approval ? 'approval' : 'answer',
      workflowId: workflow.id,
      stepId: id,
      label: nameOf(node),
    });
    const target = nestedSteps({ ...workflow, nodes: [node] })[0]?.id;
    const child = target === undefined ? -1 : built.ids.indexOf(target);
    return {
      mark: mark(`${workflow.id} ${id}`),
      took,
      tookFailed: tookFailed ?? took,
      fails: rule ? [0, 0] : share('fails', attempts.first),
      failsAgain: share('fails', attempts.again),
      yes,
      yesAgain: typed('yes') === null ? share('yes', seen?.yesAgain) : null,
      cost,
      isAi,
      asked,
      wait,
      rejected: seen?.rejected ?? none(),
      attempts: retry === undefined ? 1 : Math.min(10, Math.max(1, retry.maxAttempts)),
      delayMs: Math.min(60_000, retry?.delayMs ?? 0),
      backoff: retry?.backoff === true,
      place: built.places.length - 1,
      child: child < 0 ? null : child,
      items,
      list,
      onItemFailure: config.onItemFailure ?? 'stop',
      unfinished: missingIn(node) !== undefined,
      approval,
    };
  }

  private arrivals(changes: Change[]): Arrivals {
    const { days, request } = this;
    const changed = changes.filter((change) => change.kind === 'volume').pop()?.perWeek;
    const count = days.reduce((sum, day) => sum + day.length, 0);
    const seen = (count / Math.max(1, days.length)) * 7;
    const typed = changed ?? request.perWeek;
    if (seen > 0)
      return { days, times: typed ? [typed.low / seen, typed.high / seen] : [1, 1] };
    return typed ? { perWeek: [typed.low, typed.high] } : null;
  }
}

/** The moments of each day in which work came in, up to yesterday (UTC). */
function daysOf(starts: readonly number[], now: Date): number[][] {
  const today = Math.floor(now.getTime() / DAY_MS);
  if (starts.length === 0) return [];
  const first = Math.min(...starts.map((at) => Math.floor(at / DAY_MS)));
  const end = first >= today ? today + 1 : today;
  let from = Math.max(first, end - DAYS_OF_WORK);
  if (end - from >= 21) from = end - Math.floor((end - from) / 7) * 7;
  const days = Array.from({ length: Math.max(0, end - from) }, (): number[] => []);
  // Whole seconds, as in Rust.
  for (const at of starts)
    days[Math.floor(at / DAY_MS) - from]?.push(Math.floor((at % DAY_MS) / 1000) * 1000);
  days.forEach((day) => day.sort((a, b) => a - b));
  return days;
}

type Value = (world: World) => number | null;

const waited = (world: World): number =>
  world.waits.reduce((sum, ms) => sum + ms, 0) + (world.startWait ?? 0);
const hours = (world: World): number | null =>
  world.perWeek === null ? null : (world.minutes / 3_600_000) * world.perWeek;
const month = (world: World): number | null =>
  world.perWeek === null ? null : (world.cost * world.perWeek * 365) / 12 / 7;
const NOTHING = { low: 0, mid: 0, high: 0 };

/** Leaves out what is undefined, as Rust does. */
function present<T extends object>(value: { [K in keyof T]: T[K] | undefined }): T {
  return Object.fromEntries(
    Object.entries(value).filter(([, one]) => one !== undefined),
  ) as T;
}

function sideOf(
  known: Known,
  built: Built,
  { worlds, reached }: ReturnType<typeof runProcess>,
  below: ReadonlyMap<string, Workflow>,
): Side {
  const steps = built.process.flows.flatMap((flow) => [...flow.steps.values()]);
  const knowsSomething = steps.some(
    ({ took, wait }) => isSeen(took) || wait !== null || (isTyped(took) && took[1] > 0),
  );
  const of = (value: Value): Range | undefined => rangeOf(worlds, value);
  const time = (value: Value): Range | undefined =>
    knowsSomething ? of(value) : undefined;
  const waiting: Waiting[] = [];
  const top = built.workflows[0];
  const startWait = built.process.inTurn ? time((world) => world.startWait) : undefined;
  if (startWait !== undefined && top !== undefined)
    waiting.push(
      present<Waiting>({
        kind: 'start',
        workflowId: top.id,
        stepId: '',
        label: top.name,
        ms: startWait,
        pieces: of((world) => world.startStanding),
        come: { low: 1, mid: 1, high: 1 },
      }),
    );
  built.places.forEach((place, index) => {
    const come = of((world) => world.come[index] ?? null) ?? NOTHING;
    if (come.high <= 0) return;
    waiting.push(
      present<Waiting>({
        ...place,
        ms: of((world) => world.waits[index] ?? null) ?? NOTHING,
        pieces: of((world) => world.standing?.[index] ?? null),
        come,
      }),
    );
  });
  waiting.sort((a, b) => b.ms.mid - a.ms.mid);
  const at = (flow: number, stepId: string): StepRef => ({
    workflowId: built.ids[flow] ?? '',
    stepId,
    label: built.labels.get(placeKey(flow, stepId)) ?? stepId,
  });
  const failsAt = [...new Set(worlds.flatMap((world) => [...world.failsAt.keys()]))]
    .map((place) => {
      const gap = place.indexOf(' ');
      return {
        ...at(Number(place.slice(0, gap)), place.slice(gap + 1)),
        share: of((world) => world.failsAt.get(place) ?? 0) ?? NOTHING,
      };
    })
    .sort((a, b) => b.share.high - a.share.high || (a.stepId < b.stepId ? -1 : 1))
    .slice(0, 5);
  const loads = worlds.flatMap(({ load }) => (load === null ? [] : [load]));
  const full = loads.filter((load) => load >= 1).length * 10;
  const missing = built.missing
    .filter(({ flow, stepId }) => reached.has(placeKey(flow, stepId)))
    .map(({ flow, stepId, what }) => ({ ...at(flow, stepId), what }));
  const anyCost = built.process.flows.some((flow, index) =>
    [...flow.steps].some(
      ([id, { cost, isAi }]) => reached.has(placeKey(index, id)) && isAi && cost !== null,
    ),
  );
  const isWorking = known.request.minutes !== undefined;
  return present<Side>({
    typicalMs: time((world) => world.typical),
    slowMs: time((world) => world.slow),
    workMs: time((world) => world.work),
    waitMs: time(waited),
    decisions: of((world) => world.decisions) ?? NOTHING,
    personMinutes: isWorking ? of((world) => world.minutes / 60_000) : undefined,
    personHours: isWorking ? of(hours) : undefined,
    costUsd: anyCost ? of((world) => world.cost) : undefined,
    monthUsd: anyCost ? of(month) : undefined,
    costAtLeast: missing.some(({ what }) => what === 'cost'),
    usesAi: built.usesAi,
    perWeek: of((world) => world.perWeek),
    fails: of((world) => world.fails) ?? NOTHING,
    rejected: of((world) => world.rejected) ?? NOTHING,
    waiting,
    failsAt,
    goesOut:
      top === undefined
        ? []
        : outsideSteps(top, (id) => below.get(id)).map(
            ({ workflowId, stepId, looked }) => ({
              ...at(built.ids.indexOf(workflowId), stepId),
              looked,
            }),
          ),
    grows:
      full === 0
        ? 'no'
        : full >= loads.length * 9
          ? 'yes'
          : full >= loads.length
            ? 'maybe'
            : 'no',
    missing,
  });
}

function shift(before: World[], after: World[], of: Value): Shift | undefined {
  const [was, found] = [rangeOf(before, of), differenceOf(before, after, of)];
  if (was === undefined || found === undefined) return undefined;
  const small = Math.abs(was.mid) * 0.005;
  const isSame = Math.abs(found.low) <= small && Math.abs(found.high) <= small;
  return {
    ...found,
    verdict: isSame
      ? 'same'
      : found.low > 0
        ? 'more'
        : found.high < 0
          ? 'less'
          : 'unclear',
  };
}

function compared(before: Side, after: Side, was: World[], is: World[]): Difference {
  const both = (isShown: boolean, of: Value): Shift | undefined =>
    isShown ? shift(was, is, of) : undefined;
  const times = before.typicalMs !== undefined && after.typicalMs !== undefined;
  // Without a price of a step, the costs of that side are only the least. So
  // what is known holds in one direction: a side that is known costs less than
  // the least of the other one, or nobody can say.
  const isPriced = before.costUsd !== undefined || after.costUsd !== undefined;
  const cost = (of: Value): Shift | undefined => {
    const found = both(isPriced, of);
    if (!before.costAtLeast && !after.costAtLeast) return found;
    if (before.costAtLeast && after.costAtLeast) return undefined;
    const certain = before.costAtLeast ? 'less' : 'more';
    return found?.verdict === certain ? found : undefined;
  };
  const people = before.personHours !== undefined && after.personHours !== undefined;
  return present<Difference>({
    typicalMs: both(times, (world) => world.typical),
    slowMs: both(times, (world) => world.slow),
    waitMs: both(times, waited),
    costUsd: cost((world) => world.cost),
    monthUsd: cost(month),
    fails: both(true, (world) => world.fails),
    decisions: both(true, (world) => world.decisions),
    personHours: both(people, hours),
  });
}

function notesOf(
  known: Known,
  before: Workflow,
  after: Workflow,
  sides: [Side, Side],
): WhatIfNote[] {
  const all: WhatIfNote[] = [];
  const note = (kind: WhatIfNote['kind'], stepId: string, label?: string): void => {
    const node = after.nodes.find(({ id }) => id === stepId);
    const one = {
      kind,
      stepId,
      label: label ?? (node === undefined ? stepId : nameOf(node)),
    };
    if (!all.some((other) => other.kind === kind && other.stepId === stepId))
      all.push(one);
  };
  for (const change of known.request.changes) {
    if (change.kind === 'ai') note('answersUnknown', change.stepId);
    if (change.kind === 'noAi') note('ruleUnknown', change.stepId);
    if (change.kind === 'addApproval') note('approvalUnknown', change.before);
    if (change.kind === 'atOnce') note('sameFiles', change.second);
    if (change.kind === 'retries' && change.maxAttempts > 1) {
      const node = after.nodes.find(({ id }) => id === change.stepId);
      const tried = node === undefined ? 0 : known.attempts(after.id, node).again.of;
      if (tried === 0 && known.typed(after.id, change.stepId, 'fails') === null)
        note('againUnknown', change.stepId);
    }
  }
  for (const one of sides[1].goesOut) {
    const was = sides[0].goesOut.find(
      ({ workflowId, stepId }) => workflowId === one.workflowId && stepId === one.stepId,
    );
    if (!one.looked && was?.looked === true) note('nobodyLooks', one.stepId, one.label);
  }
  for (const node of known.request.edited?.nodes ?? []) {
    const was = before.nodes.find(({ id }) => id === node.id);
    const isOther =
      was?.type === node.type &&
      JSON.stringify(was.config) !== JSON.stringify(node.config);
    if (isOther && known.seen(before.id, node) !== undefined)
      note('changed', node.id, nameOf(node));
  }
  return all;
}

function viewSteps(
  known: Known,
  built: Built,
  below: ReadonlyMap<string, Workflow>,
): StepView[] {
  const [top] = built.workflows;
  const out = top === undefined ? [] : outsideSteps(top, (id) => below.get(id));
  return built.workflows.flatMap((workflow, index) =>
    workflow.nodes
      .filter(({ type }) => type !== 'start' && type !== 'end')
      .map((node) => {
        const seen = known.seen(workflow.id, node);
        const profile = node.config.agentProfileId;
        const ids = new Set([
          ...(seen?.others.keys() ?? []),
          ...(seen?.tests.keys() ?? []),
        ]);
        const others = [...ids]
          .filter((id) => id !== profile)
          .sort()
          .flatMap((profileId) => {
            if (seen === undefined) return [];
            const [attempts, runs, tests] = withAi(seen, profileId, profile);
            const [took, cost] = [usual(attempts.took), usual(attempts.costs)];
            return [{ profileId, runs, tests, took: took ?? null, cost: cost ?? null }];
          });
        const looks = out.filter(
          (one) => one.workflowId === workflow.id && one.stepId === node.id,
        );
        const isQuick = node.type === 'workflow' || node.type === 'approval';
        const missing = built.missing.filter(
          (one) => one.flow === index && one.stepId === node.id,
        );
        const asked = countOf(seen?.asked);
        const history = known.histories.get(workflow.id);
        return present<StepView>({
          workflowId: workflow.id,
          within: index > 0 ? workflow.name : undefined,
          stepId: node.id,
          label: nameOf(node),
          kind: node.type,
          profileId: profile,
          runs: seen?.runs.length ?? 0,
          older: seen?.older ?? 0,
          took: isQuick ? undefined : usual(seen?.own.took ?? []),
          fails: countOf(seen?.own.first),
          failsAgain: countOf(seen?.own.again),
          yes: countOf(
            seen && {
              yes: seen.yes.yes + seen.yesAgain.yes,
              of: seen.yes.of + seen.yesAgain.of,
            },
          ),
          cost: usual(seen?.own.costs ?? []),
          unknownCosts: seen?.own.unknownCosts ?? 0,
          asked:
            node.type === 'approval' || (asked !== undefined && asked.yes > 0)
              ? asked
              : undefined,
          wait: usual(seen?.waits ?? []),
          rejected: countOf(seen?.rejected),
          items: usual(seen?.items ?? []),
          maxAttempts: canRetry(node.type)
            ? Math.min(10, Math.max(1, node.config.retry?.maxAttempts ?? 1))
            : 1,
          looked: looks.length === 0 ? undefined : looks.every(({ looked }) => looked),
          others: others.length === 0 ? undefined : others,
          missing: missing.length === 0 ? undefined : missing.map(({ what }) => what),
          runIds: (seen?.runs ?? [])
            .slice(0, 5)
            .flatMap((run) => history?.ids[run] ?? []),
        });
      }),
  );
}

function entriesOf(host: WhatIfHost, id: string, now: Date): ProcessView['entries'] {
  const all = host.entries(id);
  const waiting = all.filter(({ state }) => state === 'waiting').length;
  const since = now.getTime() - MOST_DAYS_MS;
  const wait = usual(
    all
      .filter(
        ({ state, createdAt }) => state !== 'waiting' && Date.parse(createdAt) >= since,
      )
      .flatMap(({ createdAt, decidedAt }) =>
        decidedAt === '' ? [] : apart(createdAt, decidedAt),
      ),
  );
  return waiting === 0 && wait === undefined ? undefined : present({ waiting, wait });
}

/** Looks at a workflow as a process, and at what changes would do to it. */
export function lookAt(host: WhatIfHost, request: WhatIfRequest, now: Date): WhatIf {
  check(request);
  const saved = host.workflow(request.workflowId);
  const before = saved ?? request.edited;
  if (before === undefined) throw new Error('This workflow is not here any more.');
  const after = request.changes.reduce(applyChange, {
    ...(request.edited ?? before),
    id: before.id,
  });
  const lookup = (id: string): Workflow | undefined => host.workflow(id);
  const [below, belowAfter] = [nestedBelow(before, lookup), nestedBelow(after, lookup)];
  const all = new Map([[before.id, before], ...belowAfter, ...below]);
  const histories = new Map(
    [...all].map(([id, workflow]) => [id, historyOf(host, workflow, now)]),
  );
  const own = histories.get(before.id);
  const days = daysOf(own?.starts ?? [], now);
  const known = new Known(request, all, histories, days);
  const was = known.build(before, below, []);
  const inTurn = host.inTurn(before);
  was.process.inTurn = inTurn !== undefined;
  const limited = countOf(own?.limits);
  const first = own?.first ?? null;
  const view = present<ProcessView>({
    workflowId: before.id,
    name: before.name,
    runs:
      (own?.finished ?? 0) + (own?.failed ?? 0) + (own?.stopped ?? 0) + (own?.open ?? 0),
    finished: own?.finished ?? 0,
    failed: own?.failed ?? 0,
    stopped: own?.stopped ?? 0,
    open: own?.open ?? 0,
    since: first === null ? undefined : new Date(first).toISOString(),
    pieces: days.reduce((sum, day) => sum + day.length, 0),
    days: days.length,
    enough: (own?.finished ?? 0) >= ENOUGH_RUNS,
    inTurn,
    limited: limited !== undefined && limited.yes > 0 ? limited : undefined,
    entries: entriesOf(host, before.id, now),
    steps: viewSteps(known, was, below),
  });
  const isChanged =
    request.changes.length > 0 ||
    (request.edited !== undefined &&
      JSON.stringify(request.edited) !== JSON.stringify(saved));
  if (!isChanged) {
    const out = runProcess(was.process, sizeOf(was.process));
    return { view, before: sideOf(known, was, out, below), notes: [] };
  }
  const is = known.build(after, belowAfter, request.changes);
  is.process.inTurn = host.inTurn(after) !== undefined;
  const [one, other] = [sizeOf(was.process), sizeOf(is.process)];
  const size = [Math.min(one[0], other[0]), Math.min(one[1], other[1])] as const;
  const outs = [runProcess(was.process, size), runProcess(is.process, size)] as const;
  const sides: [Side, Side] = [
    sideOf(known, was, outs[0], below),
    sideOf(known, is, outs[1], belowAfter),
  ];
  const isEdited = request.edited !== undefined || request.changes.some(isEdit);
  return present<WhatIf>({
    view,
    before: sides[0],
    after: sides[1],
    difference: compared(sides[0], sides[1], outs[0].worlds, outs[1].worlds),
    workflow: isEdited ? after : undefined,
    notes: notesOf(known, before, after, sides),
  });
}
