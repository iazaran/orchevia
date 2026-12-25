/** "What it brought" and pilots in the browser copy (twin of `benefit.rs`,
 * `benefit/pieces.rs` and `pilot.rs`). It reads the simulated runs. */
import { readByHand } from './time-back';
import {
  benefitOf,
  parseWorkValue,
  type Benefit,
  type BenefitRequest,
  type Ended,
  type Piece,
  type WorkValue,
} from './benefit';
import { claimProblems, type ClaimReport } from './claims';
import { exactIn } from './exact';
import type { RunFeedback } from './feedback';
import {
  changedPilot,
  checkPlan,
  judgePilot,
  pilotUntil,
  type Pilot,
  type PilotChange,
  type PilotResult,
} from './pilot';
import { isPractice, isRecord, resultMetadata } from './run-controls';
import { countsForBudget } from './budget';
import type { ProviderPlans } from './usage';
import type { StoredNodeResult, StoredRun, Workflow, WorkflowNode } from './workflow';

const MOST_PILOTS = 100;

/** What the report reads from the browser copy. */
export interface BenefitHost {
  workflow(id: string): Workflow | undefined;
  runs(): readonly StoredRun[];
  rows(runId: string): readonly StoredNodeResult[];
  /** The run's own copy of its workflow. */
  definition(runId: string): Workflow | undefined;
  feedback(runId: string): readonly RunFeedback[];
  /** The steps of a run whose check failed first and passed later. */
  repaired(runId: string): Promise<number>;
  plans(): ProviderPlans;
  byHand(): string | undefined;
  value(): string | undefined;
}

const changesOf = (node: WorkflowNode): { op: string }[] =>
  node.type === 'data' ? (node.config.data?.changes ?? []) : [];

const passOf = (node: WorkflowNode | undefined): never[] => {
  const check = node === undefined ? undefined : changesOf(node).at(-1);
  return check?.op === 'check' && 'pass' in check ? (check.pass as never[]) : [];
};

const count = (value: unknown): number =>
  typeof value === 'number' && value > 0 ? Math.floor(value) : 0;

/** A run that reached its end did not always do a piece of work. */
function howItEnded(
  workflow: Workflow | undefined,
  rows: readonly StoredNodeResult[],
): Ended {
  const last = new Map(rows.map((row) => [row.nodeId, row]));
  const of = (wanted: (node: WorkflowNode) => boolean): StoredNodeResult[] =>
    (workflow?.nodes ?? []).filter(wanted).flatMap((node) => {
      const row = last.get(node.id);
      return row === undefined ? [] : [row];
    });
  if (of((node) => node.type === 'approval').some((row) => row.status === 'rejected'))
    return 'declined';
  const fresh = of((node) => changesOf(node).some(({ op }) => op === 'new')).filter(
    (row) => row.status === 'succeeded',
  );
  const empty = fresh.every((row) => ['', '[]'].includes(row.stdout.trim()));
  return fresh.length > 0 && empty ? 'nothing' : 'finished';
}

const ENDED: Partial<Record<StoredRun['status'], Ended>> = {
  succeeded: 'finished',
  failed: 'failed',
  cancelled: 'stopped',
};
const TRIED = new Set([
  'succeeded',
  'failed',
  'retrying',
  'cancelled',
  'checked',
  'asking',
]);

/** Rows that did something real in this run. */
const realRows = (rows: readonly StoredNodeResult[]): StoredNodeResult[] =>
  rows.filter((row) => {
    const about = resultMetadata(row);
    return (
      about.simulated !== true &&
      about.notDispatched !== true &&
      about.reusedFrom === undefined &&
      about.rehearsed === undefined
    );
  });

function pay(
  piece: Piece,
  row: StoredNodeResult,
  isAi: boolean,
  plans: ProviderPlans,
): void {
  const about = resultMetadata(row);
  const usage = isRecord(about.agentUsage) ? about.agentUsage : undefined;
  if (!TRIED.has(row.status) || about.stored === true || !(isAi || usage)) return;
  const adapter = usage?.adapter;
  const provider =
    adapter === 'custom' || adapter === undefined ? usage?.planProvider : adapter;
  if (typeof provider === 'string' && !countsForBudget(plans, provider)) {
    piece.onPlan += 1;
    return;
  }
  const cost = usage?.reported_cost_usd;
  if (typeof cost === 'number' && Number.isFinite(cost) && cost >= 0)
    piece.costUsd += cost;
  else piece.unknownCosts += 1;
}

async function countRun(
  host: BenefitHost,
  piece: Piece,
  facts: Set<string>,
  runId: string,
  rows: readonly StoredNodeResult[],
): Promise<void> {
  const nodes = new Map(host.definition(runId)?.nodes.map((node) => [node.id, node]));
  const plans = host.plans();
  for (const row of rows) {
    const about = resultMetadata(row);
    const node = nodes.get(row.nodeId);
    pay(piece, row, node?.type === 'agent', plans);
    if (isRecord(about.recordsKept)) {
      piece.duplicates += count(about.recordsKept.alreadyThere);
      piece.looks += count(about.recordsKept.toReview);
    }
    if (isRecord(about.facts) && isRecord(about.facts.report)) {
      const report = about.facts.report as unknown as ClaimReport;
      for (const { key } of claimProblems(report, passOf(node)))
        facts.add(`${row.nodeId}\n${key}`);
    }
    if (row.status === 'answered') piece.looks += 1;
    // Nobody was asked.
    const byItself = isRecord(about.standing) || about.sent === true;
    if (byItself || !['approved', 'rejected'].includes(row.status)) continue;
    piece.looks += 1;
    if (row.status === 'rejected') piece.rejected += 1;
    for (const action of exactIn(row)?.actions ?? []) {
      if (action.edited === true) piece.reworded += 1;
      for (const check of action.checks ?? [])
        piece.letThrough += check.allowed?.length ?? 0;
    }
  }
  const asked = host.feedback(runId).filter((one) => one.carriedFrom === undefined);
  piece.looks += asked.length;
  piece.corrections += asked.filter((one) => one.status !== 'satisfied').length;
  if (new Set(rows.map((row) => row.nodeId)).size < rows.length)
    piece.repaired += await host.repaired(runId);
}

/** The pieces of work that began in a period, oldest first. */
export async function mockPieces(
  host: BenefitHost,
  from: number,
  to: number,
  workflowIds: readonly string[],
): Promise<Piece[]> {
  const real = host
    .runs()
    .filter((run) => !isPractice(run) && run.execution?.trial === undefined)
    .sort((a, b) => Date.parse(a.startedAt) - Date.parse(b.startedAt));
  const parentOf = (run: StoredRun): string | undefined =>
    run.execution?.nested?.parentRunId;
  const top = real.filter((run) => parentOf(run) === undefined);
  const before = new Map(top.map((run) => [run.id, run.execution?.recoveredFrom]));
  const firstOf = (id: string): string => {
    const seen = new Set([id]);
    let first = id;
    for (;;) {
      const earlier = before.get(first);
      if (earlier === undefined || !before.has(earlier) || seen.has(earlier))
        return first;
      seen.add(earlier);
      first = earlier;
    }
  };
  const pieces: Piece[] = [];
  for (const run of top) {
    const began = Date.parse(run.startedAt);
    const chosen = workflowIds.length === 0 || workflowIds.includes(run.workflowId);
    if (!chosen || began < from || began >= to || firstOf(run.id) !== run.id) continue;
    const own = top.filter((one) => firstOf(one.id) === run.id);
    const last = own.at(-1) ?? run;
    const piece: Piece = {
      runId: last.id,
      ...(own.length > 1 && { earlier: own.slice(0, -1).map((one) => one.id) }),
      workflowId: run.workflowId,
      startedAt: run.startedAt,
      ...(last.finishedAt !== undefined && { finishedAt: last.finishedAt }),
      ended: ENDED[last.status] ?? 'open',
      costUsd: 0,
      unknownCosts: 0,
      onPlan: 0,
      duplicates: 0,
      facts: 0,
      letThrough: 0,
      repaired: 0,
      rejected: 0,
      reworded: 0,
      corrections: 0,
      looks: 0,
    };
    const facts = new Set<string>();
    const seen = new Set<string>();
    const next = own.map((one) => one.id);
    for (let id = next.pop(); id !== undefined; id = next.pop()) {
      if (seen.has(id)) continue;
      seen.add(id);
      const above = id;
      next.push(...real.filter((one) => parentOf(one) === above).map((one) => one.id));
      const rows = realRows(host.rows(id));
      await countRun(host, piece, facts, id, rows);
      if (id === last.id && piece.ended === 'finished')
        piece.ended = howItEnded(host.definition(id), rows);
    }
    piece.facts = Math.max(0, facts.size - piece.letThrough);
    pieces.push(piece);
  }
  return pieces;
}

function valueOf(host: BenefitHost): WorkValue {
  try {
    return parseWorkValue(host.value() ?? '');
  } catch {
    return {};
  }
}

function byHandOf(host: BenefitHost): Record<string, number> {
  try {
    return readByHand(host.byHand() ?? '{}');
  } catch {
    return {};
  }
}

export async function mockBenefit(
  host: BenefitHost,
  request: BenefitRequest,
): Promise<Benefit> {
  const [from, to] = [Date.parse(request.from), Date.parse(request.to)];
  if (!(from < to)) throw new Error('The period has to end after it begins.');
  const pieces = (await mockPieces(host, from, to, request.workflowIds)).reverse();
  const names = (id: string): string => {
    const run = pieces.find((piece) => piece.workflowId === id)?.runId;
    const then = run === undefined ? undefined : host.definition(run);
    return host.workflow(id)?.name ?? then?.name ?? id;
  };
  return benefitOf(request, pieces, names, byHandOf(host), valueOf(host));
}

type Kept = Omit<PilotResult, 'pilot'>;

export interface MockPilotData {
  pilots: Pilot[];
  kept: [string, Kept][];
}

/** Moving a step on the page makes no other version. */
const versionOf = (workflow: Workflow): string =>
  JSON.stringify([
    workflow.nodes.map(({ id, type, config }) => [id, type, config]),
    workflow.edges.map(({ source, target, label }) => [source, target, label]),
  ]);

export class MockPilots {
  private pilots: Pilot[] = [];
  private kept = new Map<string, Kept>();

  constructor(private readonly host: BenefitHost) {}

  data(): MockPilotData {
    return { pilots: this.pilots, kept: [...this.kept.entries()] };
  }

  restore({ pilots, kept }: MockPilotData): void {
    this.pilots = pilots;
    this.kept = new Map(kept);
  }

  /** Newest first. */
  list(): Pilot[] {
    return structuredClone(this.pilots);
  }

  private find(id: string): Pilot {
    const found = this.pilots.find((pilot) => pilot.id === id);
    if (found === undefined) throw new Error('This pilot is not there any more.');
    return found;
  }

  private async countUp(pilot: Pilot, now: Date): Promise<Kept> {
    const until = pilotUntil(pilot);
    const pieces =
      pilot.beganAt === undefined || until === undefined
        ? []
        : await mockPieces(
            this.host,
            Date.parse(pilot.beganAt),
            // The runs of this very moment count too.
            Math.min(until, now.getTime() + 1),
            [pilot.workflowId],
          );
    const definitions = pieces.flatMap((piece) => {
      const definition = this.host.definition(piece.runId);
      return definition === undefined ? [] : [versionOf(definition)];
    });
    const versions = new Set(definitions).size;
    const value = valueOf(this.host);
    return {
      pieces,
      value,
      versions,
      judged: judgePilot(pilot, pieces, value, versions),
    };
  }

  async result(id: string, now: Date): Promise<PilotResult> {
    const pilot = this.find(id);
    const kept = this.kept.get(id) ?? (await this.countUp(pilot, now));
    return structuredClone({ pilot, ...kept });
  }

  private create(change: PilotChange & { kind: 'create' }, now: Date): Pilot {
    checkPlan(change.plan);
    const workflow = this.host.workflow(change.workflowId);
    if (workflow === undefined) throw new Error('This workflow is not there any more.');
    const open = (pilot: Pilot): boolean =>
      pilot.workflowId === change.workflowId && pilot.endedAt === undefined;
    if (this.pilots.some(open))
      throw new Error('This workflow has a pilot already. End or delete it first.');
    if (this.pilots.length >= MOST_PILOTS)
      throw new Error(`There are ${String(MOST_PILOTS)} pilots. Delete one first.`);
    return {
      id: crypto.randomUUID(),
      workflowId: change.workflowId,
      workflow: workflow.name,
      plan: change.plan,
      createdAt: now.toISOString(),
      times: [],
    };
  }

  /** `null`: it is deleted. */
  async change(change: PilotChange, now: Date): Promise<Pilot | null> {
    if (change.kind === 'create') {
      const made = this.create(change, now);
      this.pilots = [made, ...this.pilots];
      return structuredClone(made);
    }
    const before = this.find(change.id);
    if (change.kind === 'delete') {
      this.pilots = this.pilots.filter((pilot) => pilot !== before);
      this.kept.delete(change.id);
      return null;
    }
    const after = changedPilot(before, change, now);
    if (after.endedAt !== undefined)
      this.kept.set(after.id, await this.countUp(after, now));
    this.pilots = this.pilots.map((pilot) => (pilot.id === change.id ? after : pilot));
    return structuredClone(after);
  }
}
