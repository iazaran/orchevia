import { expect, test } from 'vitest';
import type { RunFeedback } from './feedback';
import { mockBenefit, mockPieces, MockPilots, type BenefitHost } from './mock-benefit';
import type { StoredNodeResult, StoredRun, Workflow } from './workflow';

const MINUTE = 60_000;
type Row = [string, StoredNodeResult['status'], object?, string?];

/** Invented runs, as `benefit/tests.rs` has them for the desktop app. */
class Past implements BenefitHost {
  private readonly all: StoredRun[] = [];
  private readonly steps = new Map<string, StoredNodeResult[]>();
  readonly said = new Map<string, RunFeedback[]>();
  minutes: string | undefined;
  worth: string | undefined;

  constructor(private readonly flow: Workflow) {}

  run(
    id: string,
    startedAt: string,
    rows: Row[],
    execution?: object,
    status: StoredRun['status'] = 'succeeded',
  ): void {
    const time = Date.parse(startedAt);
    this.all.push({
      id,
      workflowId: this.flow.id,
      status,
      startedAt,
      finishedAt: new Date(time + 5 * MINUTE).toISOString(),
      ...(execution && {
        execution: { options: {}, ...execution },
      }),
    });
    this.steps.set(
      id,
      rows.map(([nodeId, how, about = {}, stdout = ''], index) => ({
        id: index + 1,
        runId: id,
        nodeId,
        status: how,
        stdout,
        stderr: '',
        startedAt,
        structuredJson: JSON.stringify(about),
      })),
    );
  }

  workflow = (id: string): Workflow | undefined =>
    id === this.flow.id ? this.flow : undefined;
  runs = (): readonly StoredRun[] => this.all;
  rows = (id: string): readonly StoredNodeResult[] => this.steps.get(id) ?? [];
  definition = (): Workflow => this.flow;
  feedback = (id: string): readonly RunFeedback[] => this.said.get(id) ?? [];
  repaired = (): Promise<number> => Promise.resolve(0);
  plans = (): object => ({ claude: { billing: 'subscription' } });
  byHand = (): string | undefined => this.minutes;
  value = (): string | undefined => this.worth;
}

const flow = {
  schemaVersion: 6,
  id: 'invoices',
  name: 'Invoices',
  nodes: [
    { id: 'read', type: 'agent', config: {} },
    { id: 'new', type: 'data', config: { data: { changes: [{ op: 'new' }] } } },
    { id: 'ok', type: 'approval', config: {} },
  ],
  edges: [],
} as unknown as Workflow;

const paid = (cost: number, adapter = 'custom'): object => ({
  agentUsage: { adapter, reported_cost_usd: cost },
});
const FIRST = Date.parse('2026-12-01T00:00:00Z');
const LAST = Date.parse('2027-01-01T00:00:00Z');

test('runs that go on are one piece, and runs below belong to it', async () => {
  const past = new Past(flow);
  past.run(
    'first',
    '2026-12-02T09:00:00Z',
    [['read', 'failed', paid(0.5)]],
    undefined,
    'failed',
  );
  past.run(
    'again',
    '2026-12-02T10:00:00Z',
    [
      // Taken over from the run before, so it is not paid twice.
      ['new', 'succeeded', { reusedFrom: 'first' }, '[1]'],
      ['read', 'succeeded', paid(0.25)],
    ],
    { recoveredFrom: 'first' },
  );
  past.run('below', '2026-12-02T10:01:00Z', [['read', 'succeeded', paid(0.125)]], {
    nested: { parentRunId: 'again', nodeId: 'x', resultId: 1, index: 0, total: 1 },
  });
  const pieces = await mockPieces(past, FIRST, LAST, []);
  expect(pieces).toEqual([
    expect.objectContaining({
      runId: 'again',
      earlier: ['first'],
      ended: 'finished',
      costUsd: 0.875,
    }),
  ]);
});

test('practice, tests and comparisons never count', async () => {
  const past = new Past(flow);
  const rows: Row[] = [['read', 'succeeded', paid(1)]];
  past.run('real', '2026-12-02T09:00:00Z', rows);
  past.run('dry', '2026-12-02T10:00:00Z', rows, { options: { dryRun: true } });
  past.run('rehearsed', '2026-12-02T11:00:00Z', rows, { options: { rehearsal: true } });
  past.run('test', '2026-12-02T12:00:00Z', rows, { trial: { kind: 'test' } });
  const pieces = await mockPieces(past, FIRST, LAST, []);
  expect(pieces.map((piece) => piece.runId)).toEqual(['real']);
});

test('a run with nothing new and work that a person turned down saved nothing', async () => {
  const past = new Past(flow);
  past.minutes = '{"invoices":10}';
  past.worth = '{"lookMinutes":1}';
  past.run('empty', '2026-12-02T09:00:00Z', [['new', 'succeeded', {}, '[]']]);
  past.run('no', '2026-12-03T09:00:00Z', [
    ['new', 'succeeded', {}, '[1]'],
    ['ok', 'rejected'],
  ]);
  past.run('yes', '2026-12-04T09:00:00Z', [
    ['new', 'succeeded', {}, '[1]'],
    ['ok', 'approved'],
    ['read', 'succeeded', paid(3, 'claude')],
  ]);
  past.run('later', '2027-01-01T00:00:00Z', [['new', 'succeeded', {}, '[1]']]);
  const found = await mockBenefit(past, {
    from: '2026-12-01T00:00:00Z',
    to: '2027-01-01T00:00:00Z',
    workflowIds: [],
  });
  expect(found.pieces.map((piece) => piece.ended)).toEqual([
    'finished',
    'declined',
    'nothing',
  ]);
  // Looking at the one that was turned down took time too.
  expect(found.all).toMatchObject({
    finished: 1,
    byHandMinutes: 10,
    lookMinutes: 2,
    savedMinutes: 8,
    onPlan: 1,
    costUsd: 0,
  });
  await expect(
    mockBenefit(past, {
      from: '2026-12-02T00:00:00Z',
      to: '2026-12-01T00:00:00Z',
      workflowIds: [],
    }),
  ).rejects.toThrow('The period has to end after it begins.');
});

test('a pilot counts only its own days, and its result stays as it is', async () => {
  const past = new Past(flow);
  const pilots = new MockPilots(past);
  const at = (text: string): Date => new Date(text);
  const plan = { howBefore: 'By hand', days: 2, leastPieces: 3, lessTime: 30 };
  const made = await pilots.change(
    { kind: 'create', workflowId: 'invoices', plan },
    at('2026-12-01T08:00:00Z'),
  );
  const id = made?.id ?? '';
  await expect(
    pilots.change(
      { kind: 'create', workflowId: 'invoices', plan },
      at('2026-12-01T08:00:00Z'),
    ),
  ).rejects.toThrow('This workflow has a pilot already. End or delete it first.');
  for (const minutes of [10, 11, 12])
    await pilots.change(
      { kind: 'add', id, way: 'byHand', minutes },
      at('2026-12-01T09:00:00Z'),
    );
  await pilots.change({ kind: 'begin', id }, at('2026-12-02T00:00:00Z'));
  const work = (name: string, when: string): void =>
    past.run(name, when, [['read', 'succeeded', paid(0.1)]]);
  work('before', '2026-12-01T23:00:00Z');
  work('one', '2026-12-02T09:00:00Z');
  work('two', '2026-12-03T09:00:00Z');
  work('late', '2026-12-04T00:00:00Z');
  await pilots.change({ kind: 'end', id }, at('2026-12-05T00:00:00Z'));
  past.worth = '{"lookMinutes":3}';
  work('three', '2026-12-03T10:00:00Z');
  const result = await pilots.result(id, at('2026-12-06T00:00:00Z'));
  expect(result.pieces.map((piece) => piece.runId)).toEqual(['one', 'two']);
  expect(result.value).toEqual({});
  expect(result.judged.conclusion).toBe('notEnough');
  // It is still there after the page was opened again.
  const again = new MockPilots(past);
  again.restore(JSON.parse(JSON.stringify(pilots.data())) as never);
  expect(await again.result(id, at('2026-12-07T00:00:00Z'))).toEqual(result);
  await again.change({ kind: 'delete', id }, at('2026-12-07T00:00:00Z'));
  expect(again.list()).toEqual([]);
  await expect(again.result(id, at('2026-12-07T00:00:00Z'))).rejects.toThrow(
    'This pilot is not there any more.',
  );
});
