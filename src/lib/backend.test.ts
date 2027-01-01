import { NEEDS_A_READER } from './rehearsal';
import { UNDO_SETTING } from './file-changes';
import { claudeTool, codexTool } from '../test/cli-models';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { __setMockBackendForTests, mockTicketKey } from './backend';
import { createDefaultProfile } from './agents';
import { createEmptyWorkflow } from './workflow';
import { builtinTemplates, instantiateTemplateLocal } from './templates';
import type { StoredNodeResult, StoredRun, Workflow, WorkflowNode } from './workflow';
import type { RunFilter } from './run-search';
import type { RunWorktree } from './run-controls';
import type { Schedule } from './scheduler';
import { FINAL_RESULT_SECTION, resultSection } from './run-report';
import { taskWorkflow } from './repeated-work';

function analyticsBackend(
  rows: Partial<StoredNodeResult>[],
  startedAt = '2026-10-01T00:00:00.000Z',
): ReturnType<typeof __setMockBackendForTests> {
  localStorage.clear();
  const definition = createEmptyWorkflow('Recorded name');
  definition.nodes.push({ id: 'a', type: 'agent', position: { x: 0, y: 0 }, config: {} });
  const run: StoredRun = {
    id: 'analytics',
    workflowId: definition.id,
    status: 'succeeded',
    startedAt,
  };
  localStorage.setItem(
    'orchevia.mock-backend.v1',
    JSON.stringify({
      workflows: [
        {
          id: definition.id,
          name: definition.name,
          definition,
          createdAt: startedAt,
          updatedAt: startedAt,
        },
      ],
      runs: [run],
      runWorkflows: [[run.id, definition]],
      results: [
        [
          run.id,
          rows.map((row, i) => ({
            id: i + 1,
            runId: run.id,
            nodeId: 'a',
            status: 'succeeded',
            attempt: 1,
            stdout: '',
            stderr: '',
            startedAt,
            ...row,
          })),
        ],
      ],
    }),
  );
  return __setMockBackendForTests();
}

it('usage analytics counts loop visits while excluding undispatched Agent rows', async () => {
  const usage = JSON.stringify({
    agentUsage: { adapter: 'claude', model: 'm', reported_cost_usd: 2 },
  });
  const backend = analyticsBackend([
    { structuredJson: usage },
    { structuredJson: usage },
    { status: 'skipped' },
    { status: 'guardPaused' },
  ]);
  const summary = await backend.usageSummary();
  expect(summary.totals.agentAttempts).toBe(2);
  expect(summary.totals.reportedUsd).toBe(4);
  expect(summary.totals.unknownUsdAttempts).toBe(0);
});

it('counts budget costs by the time of the step and keeps those of deleted runs', async () => {
  const cost = (adapter: string, usd?: number): string =>
    JSON.stringify({
      agentUsage: { adapter, ...(usd === undefined ? {} : { reported_cost_usd: usd }) },
    });
  const backend = analyticsBackend([
    // The run began months ago; only the steps of this month count.
    { structuredJson: cost('claude', 9), startedAt: '2025-01-05T10:00:00.000Z' },
    { structuredJson: cost('claude', 2), startedAt: new Date().toISOString() },
    { structuredJson: cost('codex'), startedAt: new Date().toISOString() },
  ]);
  const before = await backend.budgetStatus();
  expect(before).toMatchObject({ spentUsd: 2, unknownAttempts: 1 });
  await backend.clearFinishedRuns();
  expect(await backend.listRuns()).toEqual([]);
  expect(await backend.budgetStatus()).toEqual(before);
  await backend.setSetting('usage.plans', '{"claude":{"billing":"free"}}');
  expect(await backend.budgetStatus()).toMatchObject({ spentUsd: 0, unknownAttempts: 1 });
});

it('attributes profile usage to saved run nodes, including deleted and unknown profiles', async () => {
  localStorage.clear();
  const snapshot = createEmptyWorkflow('Recorded workflow');
  snapshot.nodes.push(
    {
      id: 'a',
      type: 'agent',
      position: { x: 0, y: 0 },
      config: { agentProfileId: 'p1' },
    },
    {
      id: 'b',
      type: 'agent',
      position: { x: 0, y: 0 },
      config: { agentProfileId: 'deleted-profile' },
    },
    { id: 'legacy', type: 'agent', position: { x: 0, y: 0 }, config: {} },
  );
  const current = structuredClone(snapshot);
  current.name = 'Renamed workflow';
  const currentAgent = current.nodes.find((node) => node.id === 'a');
  if (currentAgent) currentAgent.config.agentProfileId = 'deleted-profile';
  const first = '2026-10-01T00:00:00.000Z';
  const last = '2026-10-02T00:00:00.000Z';
  const runs: StoredRun[] = [
    { id: 'r1', workflowId: snapshot.id, startedAt: first, status: 'succeeded' },
    { id: 'r2', workflowId: snapshot.id, startedAt: last, status: 'succeeded' },
    { id: 'old', workflowId: snapshot.id, startedAt: first, status: 'succeeded' },
  ];
  const envelope = (cost?: number): string =>
    JSON.stringify({
      agentUsage: {
        adapter: 'claude',
        model: 'shared',
        ...(cost !== undefined ? { reported_cost_usd: cost } : {}),
      },
    });
  const row = (
    id: number,
    runId: string,
    nodeId: string,
    durationMs: number,
    structuredJson: string,
    status: StoredNodeResult['status'] = 'succeeded',
  ): StoredNodeResult => ({
    id,
    runId,
    nodeId,
    durationMs,
    structuredJson,
    status,
    attempt: 1,
    startedAt: first,
    stdout: '',
    stderr: '',
  });
  localStorage.setItem(
    'orchevia.mock-backend.v1',
    JSON.stringify({
      workflows: [
        {
          id: current.id,
          name: current.name,
          definition: current,
          createdAt: first,
          updatedAt: last,
        },
      ],
      profiles: [
        { ...createDefaultProfile('claude'), id: 'p1', name: 'Current renamed profile' },
      ],
      runs,
      runWorkflows: [
        ['r1', snapshot],
        ['r2', snapshot],
      ],
      results: [
        [
          'r1',
          [
            row(1, 'r1', 'a', 100, envelope(1)),
            row(2, 'r1', 'a', 200, envelope(), 'retrying'),
            row(3, 'r1', 'a', 300, envelope(0)),
            row(4, 'r1', 'b', 400, envelope(2)),
            row(
              5,
              'r1',
              'legacy',
              500,
              JSON.stringify({ agentUsage: { adapter: 'custom', model: 'text' } }),
              'failed',
            ),
            row(6, 'r1', 'a', 900, JSON.stringify({ reusedFrom: 'previous' })),
            row(7, 'r1', 'a', 900, JSON.stringify({ simulated: true })),
            row(8, 'r1', 'a', 900, '{}', 'guardPaused'),
            row(9, 'r1', 'a', 900, JSON.stringify({ notDispatched: true }), 'failed'),
          ],
        ],
        ['r2', [row(10, 'r2', 'a', 600, envelope(3))]],
        // Missing historical snapshot: today's assignment is not evidence.
        ['old', [row(11, 'old', 'a', 700, envelope())]],
      ],
    }),
  );
  const backend = __setMockBackendForTests();
  const summary = await backend.usageSummary();
  expect(summary).toHaveProperty('byProfile');
  expect(summary.byProfile).toEqual([
    {
      profileId: 'p1',
      runs: 2,
      agentAttempts: 4,
      totalDurationMs: 1200,
      lastRunAt: last,
      reportedUsd: 4,
      reportedUsdAttempts: 3,
      unknownUsdAttempts: 1,
    },
    {
      profileId: null,
      runs: 2,
      agentAttempts: 2,
      totalDurationMs: 1200,
      lastRunAt: first,
      reportedUsd: 0,
      reportedUsdAttempts: 0,
      unknownUsdAttempts: 2,
    },
    {
      profileId: 'deleted-profile',
      runs: 1,
      agentAttempts: 1,
      totalDurationMs: 400,
      lastRunAt: first,
      reportedUsd: 2,
      reportedUsdAttempts: 1,
      unknownUsdAttempts: 0,
    },
  ]);
  expect(summary.totals.agentAttempts).toBe(7);
  expect(summary.totals.reportedUsd).toBe(6);
  expect(summary.byModel).toHaveLength(2);
  for (const filter of [
    { adapters: ['codex'] },
    { models: ['other'] },
    { workflowIds: ['other'] },
    { to: first },
    { from: '2026-10-03T00:00:00.000Z' },
  ])
    expect((await backend.usageSummary(filter)).byProfile).toEqual([]);
  const filtered = await backend.usageSummary({
    workflowIds: [snapshot.id],
    adapters: ['claude'],
    models: ['shared'],
    from: last,
  });
  expect(filtered.byProfile).toEqual([
    {
      profileId: 'p1',
      runs: 1,
      agentAttempts: 1,
      totalDurationMs: 600,
      lastRunAt: last,
      reportedUsd: 3,
      reportedUsdAttempts: 1,
      unknownUsdAttempts: 0,
    },
  ]);
});

it('usage analytics normalizes cache tokens by adapter and preserves missing coverage', async () => {
  const backend = analyticsBackend([
    {
      structuredJson: JSON.stringify({
        agentUsage: {
          adapter: 'codex',
          model: 'c',
          input_tokens: 23,
          cached_input_tokens: 20,
          output_tokens: 3,
        },
      }),
    },
    {
      status: 'failed',
      structuredJson: JSON.stringify({
        agentUsage: {
          adapter: 'claude',
          model: 'm',
          input_tokens: 10,
          cache_read_input_tokens: 30,
          cache_creation_input_tokens: 20,
          output_tokens: 5,
        },
      }),
    },
    {
      status: 'cancelled',
      structuredJson: JSON.stringify({
        agentUsage: { adapter: 'custom', model: 'text' },
      }),
    },
  ]);
  const summary = await backend.usageSummary();
  expect(summary.totals.inputTokens).toBe(83);
  expect(summary.totals.outputTokens).toBe(8);
  expect(summary.totals.coverage.inputTokens).toBe(2);
  expect(summary.totals.coverage.toolCalls).toBe(0);
  expect(summary.totals.coverage.subagents).toBe(0);
});

it('usage provider filters exclude unmatched runs and apply RFC3339 instants', async () => {
  const backend = analyticsBackend([
    { structuredJson: JSON.stringify({ agentUsage: { adapter: 'claude', model: 'm' } }) },
  ]);
  expect((await backend.usageSummary({ adapters: ['codex'] })).totals.runs).toBe(0);
  expect(
    (
      await backend.usageSummary({
        from: '2026-10-01T04:00:00+04:00',
        to: '2026-10-01T04:00:01+04:00',
      })
    ).totals.runs,
  ).toBe(1);
  expect(
    (await backend.usageSummary({ to: '2026-10-01T04:00:00+04:00' })).totals.runs,
  ).toBe(0);
  await expect(backend.usageSummary({ from: '2026-10-01' })).rejects.toThrow('RFC 3339');
});

it('rejects ordinary live mock starts with structural validation errors', async () => {
  localStorage.clear();
  const backend = __setMockBackendForTests();
  const wf = createEmptyWorkflow('Invalid');
  wf.edges.push({ id: 'dangling', source: 'missing', target: wf.nodes[1]!.id });
  await backend.saveWorkflow(wf);
  await expect(backend.runWorkflow(wf.id, {})).rejects.toThrow();
  expect(await backend.listRuns()).toHaveLength(0);
});

it('rejects invalid usage settings without overwriting saved values', async () => {
  localStorage.clear();
  const backend = __setMockBackendForTests();
  await backend.setSetting('usage.planShare', '50');
  for (const value of ['101', '-1', 'NaN', 'Infinity']) {
    await expect(backend.setSetting('usage.planShare', value)).rejects.toThrow();
  }
  expect(await backend.getSetting('usage.planShare')).toBe('50');
  const plans = '{"claude":{"billing":"subscription","monthlyUsd":120,"name":"Max"}}';
  await backend.setSetting('usage.plans', plans);
  for (const value of [
    'not json',
    '{"custom":{"billing":"api"}}',
    '{"claude":{"billing":"subscription"}}',
    '{"codex":{"billing":"api","monthlyUsd":20}}',
  ])
    await expect(backend.setSetting('usage.plans', value)).rejects.toThrow();
  expect(await backend.getSetting('usage.plans')).toBe(plans);
  // The billing-period fee lists the plans replaced are no longer settings.
  await expect(backend.setSetting('usage.subscriptionFees', '[]')).rejects.toThrow(
    'not user-configurable',
  );
});

it('keeps each provider-day whole when a run or workflow filter narrows the summary', async () => {
  localStorage.clear();
  const backend = __setMockBackendForTests();
  const first = await backend.saveWorkflow(createEmptyWorkflow('First'));
  const second = await backend.saveWorkflow(createEmptyWorkflow('Second'));
  const one = await backend.runWorkflow(first.id, {});
  const two = await backend.runWorkflow(second.id, {});
  for (const { runId } of [one, two])
    await vi.waitFor(async () =>
      expect((await backend.getRun(runId))?.status).toBe('succeeded'),
    );
  const internals = backend as unknown as {
    results: Map<string, StoredNodeResult[]>;
  };
  const agentRow = (
    runId: string,
    id: number,
    durationMs: number,
    usage: Record<string, unknown> = {
      adapter: 'claude',
      model: 'm',
      reported_cost_usd: 1,
    },
  ): StoredNodeResult => ({
    id,
    runId,
    nodeId: 'agent',
    status: 'succeeded',
    stdout: '',
    stderr: '',
    startedAt: new Date().toISOString(),
    attempt: 1,
    durationMs,
    structuredJson: JSON.stringify({ agentUsage: usage }),
  });
  internals.results.set(one.runId, [agentRow(one.runId, 9001, 3000)]);
  internals.results.set(two.runId, [agentRow(two.runId, 9002, 1000)]);
  const run = await backend.usageSummary({ runIds: [one.runId] });
  expect(run.totals.runs).toBe(1);
  expect(run.providerDays).toHaveLength(1);
  expect(run.providerDays[0]).toMatchObject({
    adapter: 'claude',
    agentAttempts: 1,
    durationMs: 3000,
    reportedUsd: 1,
    allAgentAttempts: 2,
    allDurationMs: 4000,
  });
  const workflow = await backend.usageSummary({ workflowIds: [second.id] });
  expect(workflow.providerDays[0]).toMatchObject({
    durationMs: 1000,
    allDurationMs: 4000,
  });

  const cursor = { adapter: 'custom', planProvider: 'cli-cursor' };
  const manual = 'profile:["local","/usr/bin/local"]';
  internals.results.set(one.runId, [
    agentRow(one.runId, 9001, 750, cursor),
    agentRow(one.runId, 9003, 2000, {
      adapter: 'custom',
      planProvider: manual,
      planLabel: 'Local',
    }),
    agentRow(one.runId, 9004, 4000, { adapter: 'custom', reported_cost_usd: 8 }),
  ]);
  internals.results.set(two.runId, [agentRow(two.runId, 9002, 250, cursor)]);
  const selected = await backend.usageSummary({
    runIds: [one.runId],
    planProviders: ['cli-cursor'],
  });
  expect(selected.providerDays).toHaveLength(1);
  expect(selected.providerDays[0]).toMatchObject({
    adapter: 'custom',
    planProvider: 'cli-cursor',
    durationMs: 750,
    allDurationMs: 1000,
  });
  expect(selected.totals.agentAttempts).toBe(1);
  expect(selected.availablePlanProviders).toEqual([
    { id: 'cli-cursor' },
    { id: manual, label: 'Local' },
  ]);
});

it('counts a reused dry-run command once, as reuse, like the core', async () => {
  localStorage.clear();
  const backend = __setMockBackendForTests();
  const workflow = await backend.saveWorkflow(createEmptyWorkflow('Markers'));
  const { runId } = await backend.runWorkflow(workflow.id, {});
  await vi.waitFor(async () =>
    expect((await backend.getRun(runId))?.status).toBe('succeeded'),
  );
  const internals = backend as unknown as { results: Map<string, StoredNodeResult[]> };
  internals.results.set(runId, [
    {
      id: 9100,
      runId,
      nodeId: 'cmd',
      status: 'succeeded',
      stdout: '',
      stderr: '',
      startedAt: new Date().toISOString(),
      structuredJson: JSON.stringify({ reusedFrom: 'old-run', simulated: true }),
    },
  ]);
  const summary = await backend.usageSummary({});
  expect(summary.totals.reusedResults).toBe(1);
  expect(summary.totals.simulatedResults).toBe(0);
});

it('records the argv a script step runs, like the core, in real and dry runs', async () => {
  localStorage.clear();
  const backend = __setMockBackendForTests();
  const workflow = createEmptyWorkflow('Script');
  workflow.defaults = { repoDir: '/repo' };
  workflow.inputs = [{ name: 'suite', default: 'unit' }];
  const [start, end] = workflow.nodes;
  if (!start || !end) throw new Error('fixture');
  workflow.nodes.splice(1, 0, {
    id: 'ci',
    type: 'command',
    position: { x: 0, y: 0 },
    config: { scriptFile: 'scripts/ci.sh', args: ['--suite', '{{input.suite}}'] },
  });
  workflow.edges = [
    { id: 's', source: start.id, target: 'ci' },
    { id: 'e', source: 'ci', target: end.id },
  ];
  await backend.saveWorkflow(workflow);
  const command = async (runId: string): Promise<unknown> => {
    await vi.waitFor(
      async () => expect((await backend.getRun(runId))?.status).toBe('succeeded'),
      { timeout: 5000 },
    );
    const row = (await backend.getRunResults(runId)).find((r) => r.nodeId === 'ci');
    return (JSON.parse(row?.structuredJson ?? '{}') as { command?: unknown }).command;
  };
  const real = await backend.runWorkflow(workflow.id, { suite: 'e2e' });
  expect(await command(real.runId)).toBe('bash /repo/scripts/ci.sh --suite e2e');
  const dry = await backend.runWorkflow(
    workflow.id,
    {},
    { dryRun: true, fixtures: { ci: [{ status: 'succeeded' }] } },
  );
  expect(await command(dry.runId)).toBe('bash /repo/scripts/ci.sh --suite unit');
  // Fixtures cannot supply the command themselves.
  await expect(
    backend.runWorkflow(
      workflow.id,
      {},
      {
        dryRun: true,
        fixtures: { ci: [{ status: 'succeeded', structured: { command: 'other' } }] },
      },
    ),
  ).rejects.toThrow(/reserved/);
});

describe('mock backend (browser dev)', () => {
  it('keeps new items and a finished wait when a run goes on', async () => {
    const backend = __setMockBackendForTests();
    const workflow = createEmptyWorkflow('Watch');
    const start = workflow.nodes[0]!;
    const end = workflow.nodes[1]!;
    const at = { x: 0, y: 0 };
    // The message has no text, so its step fails.
    workflow.inputs = [
      { name: 'list', label: 'List' },
      { name: 'note', label: 'Note' },
    ];
    workflow.nodes.splice(
      1,
      0,
      {
        id: 'new',
        type: 'data',
        position: at,
        config: {
          data: { source: '{{input.list}}', changes: [{ op: 'new' }] },
        },
      },
      { id: 'rest', type: 'wait', position: at, config: { waitSecs: 1 } },
      {
        id: 'tell',
        type: 'message',
        position: at,
        config: { message: '{{input.note}}' },
      },
    );
    workflow.edges = [
      { id: '1', source: start.id, target: 'new' },
      { id: '2', source: 'new', target: 'rest' },
      { id: '3', source: 'rest', target: 'tell' },
      { id: '4', source: 'tell', target: end.id },
    ];
    await backend.saveWorkflow(workflow);
    const run = async (list: string): Promise<string> => {
      const { runId } = await backend.runWorkflow(workflow.id, { list });
      await over(runId);
      return runId;
    };
    const over = (id: string): Promise<void> =>
      vi.waitFor(async () =>
        expect((await backend.getRun(id))?.status).toMatch(/failed|succeeded/),
      );
    const result = async (id: string, node: string): Promise<string | undefined> =>
      (await backend.getRunResults(id)).filter((r) => r.nodeId === node).at(-1)?.stdout;

    const first = await run('a\nb');
    expect(await result(first, 'new')).toBe('a\nb');
    // It failed, so its items come again.
    const again = await run('a\nb\nc');
    expect(await result(again, 'new')).toBe('a\nb\nc');

    const plan = await backend.previewRecovery(again);
    const { runId } = await backend.recoverRun(
      again,
      { tell: 'skip' },
      plan.fingerprint,
      'go-on',
    );
    await over(runId);
    expect((await backend.getRun(runId))?.status).toBe('succeeded');
    expect(await result(runId, 'new')).toBe('a\nb\nc');
    expect(await result(runId, 'rest')).toBe('Waited 1 second.');
    // The deleted run handled nothing, the one that went on did.
    await backend.deleteRun(again);
    expect(await result(await run('c\nd'), 'new')).toBe('d');
  });
  it('dry-runs all branches without profiles and recovers with explicit choices', async () => {
    const backend = __setMockBackendForTests();
    const workflow = createEmptyWorkflow('Dry');
    const start = workflow.nodes[0]!;
    const end = workflow.nodes[1]!;
    workflow.nodes.splice(
      1,
      0,
      {
        id: 'a',
        type: 'agent',
        position: { x: 0, y: 0 },
        config: { agentProfileId: 'missing', prompt: 'Test' },
      },
      {
        id: 'b',
        type: 'command',
        position: { x: 0, y: 0 },
        config: { executable: 'must-never-run' },
      },
    );
    workflow.edges = [
      { id: 'sa', source: start.id, target: 'a' },
      { id: 'ab', source: 'a', target: 'b' },
      { id: 'be', source: 'b', target: end.id },
    ];
    await backend.saveWorkflow(workflow);
    const { runId } = await backend.runWorkflow(
      workflow.id,
      {},
      {
        dryRun: true,
        fixtures: {
          a: [{ status: 'succeeded', stdout: 'kept' }],
          b: [{ status: 'failed' }],
        },
      },
    );
    await vi.waitFor(async () =>
      expect((await backend.getRun(runId))?.status).toBe('failed'),
    );
    const once = { name: 'Dry', path: '' };
    const { runs } = backend as unknown as { runs: StoredRun[] };
    const failed = runs.find((run) => run.id === runId);
    if (failed?.execution) failed.execution.file = once;
    const plan = await backend.previewRecovery(runId);
    await expect(
      backend.recoverRun(runId, {}, plan.fingerprint, 'bad'),
    ).rejects.toThrow();
    const child = await backend.recoverRun(
      runId,
      { a: 'reuse', b: 'skip' },
      plan.fingerprint,
      'recovery',
    );
    await vi.waitFor(async () =>
      expect((await backend.getRun(child.runId))?.status).toBe('succeeded'),
    );
    expect(
      (await backend.getRunResults(child.runId)).find((r) => r.nodeId === 'a')?.stdout,
    ).toBe('kept');
    // A task that was done once stays one, so it can still be kept.
    expect((await backend.getRun(child.runId))?.execution?.file).toEqual(once);
    expect(
      await backend.recoverRun(
        runId,
        { a: 'reuse', b: 'skip' },
        plan.fingerprint,
        'recovery',
      ),
    ).toEqual(child);
    await backend.deleteRun(child.runId);
    const reopened = __setMockBackendForTests();
    expect(await reopened.getRun(child.runId)).toBeNull();
    const replacement = await reopened.recoverRun(
      runId,
      { a: 'reuse', b: 'skip' },
      plan.fingerprint,
      'recovery',
    );
    expect(replacement.runId).not.toBe(child.runId);
    await vi.waitFor(async () =>
      expect((await reopened.getRun(replacement.runId))?.status).toBe('succeeded'),
    );
  });
  it('goes on with a failed run, as it was or with the repaired workflow', async () => {
    const backend = __setMockBackendForTests();
    const workflow = createEmptyWorkflow('Repaired');
    const [start, end] = workflow.nodes;
    if (!start || !end) throw new Error('fixture');
    const step = (id: string): Workflow['nodes'][number] => ({
      id,
      type: 'command',
      position: { x: 0, y: 0 },
      config: { executable: 'tool' },
    });
    workflow.nodes = [start, step('a'), step('b'), step('c'), end];
    workflow.edges = [start.id, 'a', 'b', 'c'].map((source, at) => ({
      id: source,
      source,
      target: ['a', 'b', 'c', end.id][at] ?? '',
    }));
    await backend.saveWorkflow(workflow);
    const { runId } = await backend.runWorkflow(
      workflow.id,
      {},
      {
        dryRun: true,
        fixtures: {
          a: [{ status: 'succeeded' }],
          b: [{ status: 'failed' }],
        },
      },
    );
    const done = async (id: string): Promise<Record<string, boolean>> => {
      await vi.waitFor(async () =>
        expect((await backend.getRun(id))?.status).toMatch(/failed|succeeded/),
      );
      return Object.fromEntries(
        (await backend.getRunResults(id))
          .filter((r) => 'abc'.includes(r.nodeId))
          .map((r) => [r.nodeId, r.structuredJson?.includes('reusedFrom') === true]),
      );
    };
    await done(runId);
    const again = await backend.goOnWithRun(runId, false, 'one');
    expect(await done(again.runId)).toEqual({ a: true, b: false });
    // The same request does not start another run.
    expect(await backend.goOnWithRun(runId, false, 'one')).toEqual(again);

    const change = async (id: string, args: string[]): Promise<void> => {
      const saved = structuredClone(workflow);
      const node = saved.nodes.find((n) => n.id === id);
      if (!node) throw new Error('fixture');
      node.config.args = args;
      await backend.saveWorkflow(saved);
    };
    await change('b', ['repaired']);
    const repaired = await backend.goOnWithRun(runId, true, 'two');
    expect(await done(repaired.runId)).toMatchObject({ a: true, b: false });
    expect(
      (await backend.getRunWorkflow(repaired.runId))?.nodes.find((n) => n.id === 'b')
        ?.config.args,
    ).toEqual(['repaired']);
    // An earlier step that is not as it was runs again too.
    await change('a', ['new']);
    const earlier = await backend.goOnWithRun(runId, true, 'three');
    expect(await done(earlier.runId)).toMatchObject({ a: false, b: false });

    await expect(backend.goOnWithRun(runId, false, ' ')).rejects.toThrow(/request id/);
    await expect(
      backend.goOnWithRun(runId, true, 'four', '2020-01-01T00:00:00Z'),
    ).rejects.toThrow('changed just before the start');
  });
  it('repeats nothing after a way that was not taken', async () => {
    const backend = __setMockBackendForTests();
    const workflow = createEmptyWorkflow('Two ways');
    const [start, end] = workflow.nodes;
    if (!start || !end) throw new Error('fixture');
    const step = (id: string): Workflow['nodes'][number] => ({
      id,
      type: 'command',
      label: id.toUpperCase(),
      position: { x: 0, y: 0 },
      config: { executable: 'echo', args: ['yes'] },
    });
    workflow.nodes = [
      start,
      step('a'),
      {
        id: 'gate',
        type: 'condition',
        position: { x: 0, y: 0 },
        config: {
          condition: {
            logic: 'and',
            clauses: [{ left: 'node.a.output', op: 'contains', right: 'yes' }],
          },
        },
      },
      step('yes'),
      step('no'),
      step('both'),
      step('last'),
      end,
    ];
    workflow.edges = [
      [start.id, 'a'],
      ['a', 'gate'],
      ['gate', 'yes', 'true'],
      ['gate', 'no', 'false'],
      ['yes', 'both'],
      ['no', 'both'],
      ['both', 'last'],
      ['last', end.id],
    ].map(([source = '', target = '', label], index) => ({
      id: String(index),
      source,
      target,
      ...(label !== undefined && { label }),
    }));
    await backend.saveWorkflow(workflow);
    const { runId } = await backend.runWorkflow(
      workflow.id,
      {},
      {
        dryRun: true,
        fixtures: Object.fromEntries(
          ['a', 'yes', 'no', 'both', 'last'].map((id) => [
            id,
            [{ status: id === 'last' ? 'failed' : 'succeeded', stdout: 'yes' }],
          ]),
        ),
      },
    );
    await vi.waitFor(async () =>
      expect((await backend.getRun(runId))?.status).toBe('failed'),
    );
    expect(await backend.waysOn(runId)).toEqual({ again: [] });
    const change = async (id: string): Promise<void> => {
      const saved = structuredClone(workflow);
      const node = saved.nodes.find((n) => n.id === id);
      if (!node) throw new Error('fixture');
      node.config.args = ['changed'];
      await backend.saveWorkflow(saved);
    };
    // Another version of the step that never ran changes nothing.
    await change('no');
    expect(await backend.waysOn(runId)).toEqual({ again: [], changed: [] });
    await change('a');
    expect(await backend.waysOn(runId)).toEqual({
      again: [],
      changed: ['A', 'YES', 'BOTH'].map((name) => ({ id: name.toLowerCase(), name })),
    });
  });
  it('asks only an AI for a repair that can be held to reading', async () => {
    const backend = __setMockBackendForTests();
    const other = await backend.saveAgentProfile(createDefaultProfile('gemini'));
    await expect(
      backend.generateWorkflow(
        other.id,
        'Repair it.',
        {},
        { workflowId: 'w', mode: 'repair', runId: 'r' },
      ),
    ).rejects.toThrow(NEEDS_A_READER);
  });
  it('closes interrupted attempt rows when browser history reopens', async () => {
    const backend = __setMockBackendForTests();
    const workflows = await backend.listWorkflows();
    localStorage.setItem(
      'orchevia.mock-backend.v1',
      JSON.stringify({
        workflows,
        runs: [
          {
            id: 'interrupted',
            workflowId: workflows[0]?.id,
            status: 'running',
            startedAt: '2026-10-08T00:00:00Z',
          },
        ],
        results: [
          [
            'interrupted',
            [
              {
                id: 1,
                runId: 'interrupted',
                nodeId: 'a',
                status: 'running',
                stdout: 'partial output',
                stderr: '',
                startedAt: '2026-10-08T00:00:00Z',
              },
            ],
          ],
        ],
      }),
    );
    const reopened = __setMockBackendForTests();
    const row = (await reopened.getRunResults('interrupted'))[0];
    expect(row?.status).toBe('failed');
    expect(row?.stdout).toBe('partial output');
    expect(row?.finishedAt).toBeDefined();
    expect((await reopened.getRun('interrupted'))?.status).toBe('failed');
  });
  it('simulates grouped sessions across approval, rotates and bounds handoffs', async () => {
    const backend = __setMockBackendForTests();
    const profile = createDefaultProfile('claude');
    await backend.saveAgentProfile(profile);
    const workflow = createEmptyWorkflow('Context');
    workflow.inputs = [{ name: 'item', required: true }];
    const start = workflow.nodes[0]!;
    const end = workflow.nodes[1]!;
    workflow.nodes.splice(
      1,
      0,
      ...['a', 'gate', 'b', 'c'].map((id) => ({
        id,
        type: id === 'gate' ? ('approval' as const) : ('agent' as const),
        position: { x: 0, y: 0 },
        config:
          id === 'gate'
            ? {}
            : {
                agentProfileId: profile.id,
                prompt:
                  id === 'b'
                    ? 'Handle {{input.item}}; prior visits {{node.a.visits}}, severity {{node.a.severity}}'
                    : 'Handle {{input.item}} P2',
                sessionGroup: 'dev-{{input.item}}',
                sessionMaxTurns: 2,
                ...(id === 'b' ? { contextRefs: ['a'], contextMaxChars: 256 } : {}),
              },
      })),
    );
    const ids = [start.id, 'a', 'gate', 'b', 'c', end.id];
    workflow.edges = ids
      .slice(1)
      .map((id, i) => ({ id: `e${String(i)}`, source: ids[i]!, target: id }));
    await backend.saveWorkflow(workflow);
    const { runId } = await backend.runWorkflow(workflow.id, { item: 'X' });
    await vi.waitFor(
      async () => expect((await backend.getRun(runId))?.status).toBe('paused'),
      { timeout: 2000 },
    );
    // Who would be asked in its place does not end its conversation.
    await backend.saveAgentProfile({ ...createDefaultProfile('codex'), id: 'other' });
    await backend.saveAgentProfile({ ...profile, secondChoice: 'other' });
    await backend.approveRun(runId, true);
    await vi.waitFor(
      async () => expect((await backend.getRun(runId))?.status).toBe('succeeded'),
      { timeout: 3000 },
    );
    const rows = (await backend.getRunResults(runId)).filter((row) =>
      ['a', 'b', 'c'].includes(row.nodeId),
    );
    const metadata = rows.map(
      (row) =>
        JSON.parse(row.structuredJson ?? '{}') as {
          simulated: boolean;
          agentSession: { id: string; turn: number; reused: boolean };
          agentUsage?: unknown;
        },
    );
    expect(metadata.map((m) => m.agentSession.reused)).toEqual([false, true, false]);
    expect(metadata[0]?.agentSession.id).toBe(metadata[1]?.agentSession.id);
    expect(metadata[2]?.agentSession.id).not.toBe(metadata[0]?.agentSession.id);
    expect(metadata.every((m) => m.simulated && m.agentUsage === undefined)).toBe(true);
    expect(rows[1]?.stdout).toContain('Workflow handoff excerpts');
    expect(rows[1]?.stdout).toContain('Handle X');
    expect(rows[1]?.stdout).toContain('prior visits 1, severity P2');
    const custom = {
      ...profile,
      adapter: 'custom' as const,
      speed: undefined,
      executable: '/usr/bin/custom',
    };
    await backend.saveAgentProfile(custom);
    await expect(backend.runWorkflow(workflow.id, { item: 'X' })).rejects.toThrow(
      'Custom CLI',
    );
  });

  it('records unreachable skips once, including after approval replay', async () => {
    const backend = __setMockBackendForTests();
    const workflow = createEmptyWorkflow('Unreachable nodes');
    const start = workflow.nodes.find((node) => node.type === 'start');
    const end = workflow.nodes.find((node) => node.type === 'end');
    if (!start || !end) throw new Error('fixture');
    workflow.nodes.push(
      { id: 'gate', type: 'approval', position: { x: 0, y: 0 }, config: {} },
      ...['orphan', 'orphan-child', 'isolated'].map((id) => ({
        id,
        type: 'command' as const,
        position: { x: 0, y: 0 },
        config: { executable: 'false' },
      })),
    );
    workflow.edges = [
      { id: 'to-gate', source: start.id, target: 'gate' },
      { id: 'to-end', source: 'gate', target: end.id },
      { id: 'orphan-chain', source: 'orphan', target: 'orphan-child' },
      { id: 'orphan-join', source: 'orphan-child', target: end.id },
    ];
    await backend.saveWorkflow(workflow);
    const { runId } = await backend.runWorkflow(workflow.id);
    await vi.waitFor(async () =>
      expect((await backend.getRun(runId))?.status).toBe('paused'),
    );
    for (const id of ['orphan', 'orphan-child', 'isolated']) {
      expect(
        (await backend.getRunResults(runId))
          .filter((row) => row.nodeId === id)
          .map((row) => row.status),
      ).toEqual(['skipped']);
    }
    await backend.approveRun(runId, true);
    await vi.waitFor(async () =>
      expect((await backend.getRun(runId))?.status).toBe('succeeded'),
    );
    for (const id of ['orphan', 'orphan-child', 'isolated']) {
      expect(
        (await backend.getRunResults(runId))
          .filter((row) => row.nodeId === id)
          .map((row) => row.status),
      ).toEqual(['skipped']);
    }
  });

  it('pauses at every approval gate after resuming', async () => {
    const backend = __setMockBackendForTests();
    const wf = createEmptyWorkflow('Two gates');
    const start = wf.nodes.find((n) => n.type === 'start');
    const end = wf.nodes.find((n) => n.type === 'end');
    if (start === undefined || end === undefined) throw new Error('fixture broken');
    wf.nodes.push(
      ...['gate1', 'gate2'].map((id) => ({
        id,
        type: 'approval' as const,
        position: { x: 0, y: 0 },
        config: {},
      })),
    );
    wf.edges = [
      { id: 'e1', source: start.id, target: 'gate1' },
      { id: 'e2', source: 'gate1', target: 'gate2' },
      { id: 'e3', source: 'gate2', target: end.id },
    ];
    await backend.saveWorkflow(wf);
    const { runId } = await backend.runWorkflow(wf.id);
    await new Promise((resolve) => setTimeout(resolve, 400));
    await backend.approveRun(runId, true);
    await new Promise((resolve) => setTimeout(resolve, 400));
    expect((await backend.listRuns()).find((run) => run.id === runId)?.status).toBe(
      'paused',
    );
    expect(
      (await backend.getRunResults(runId)).find((result) => result.nodeId === 'gate2')
        ?.status,
    ).toBe('paused');
    await expect(backend.approveRun(runId, true, undefined, 2)).rejects.toThrow(
      'Approval changed',
    );
    await backend.cancelRun(runId);
  });

  it('evaluates conditions with the supplied run inputs', async () => {
    const backend = __setMockBackendForTests();
    const wf = createEmptyWorkflow('Input condition');
    const start = wf.nodes.find((n) => n.type === 'start');
    const end = wf.nodes.find((n) => n.type === 'end');
    if (start === undefined || end === undefined) throw new Error('fixture broken');
    wf.inputs = [{ name: 'count', default: '0', required: false }];
    wf.nodes.push({
      id: 'condition',
      type: 'condition',
      position: { x: 0, y: 0 },
      config: {
        condition: {
          logic: 'and',
          clauses: [{ left: 'input.count', op: 'greater', right: '1' }],
        },
      },
    });
    wf.nodes.push({ id: 'yes', type: 'end', position: { x: 0, y: 0 }, config: {} });
    wf.edges = [
      { id: 'e1', source: start.id, target: 'condition' },
      { id: 'e2', source: 'condition', target: 'yes', label: 'true' },
      { id: 'e3', source: 'condition', target: end.id, label: 'false' },
    ];
    await backend.saveWorkflow(wf);
    const { runId } = await backend.runWorkflow(wf.id, { count: '3' });
    await new Promise((resolve) => setTimeout(resolve, 900));
    expect(
      (await backend.getRunResults(runId)).some((result) => result.nodeId === 'yes'),
    ).toBe(true);
    const falseRun = await backend.runWorkflow(wf.id, { count: '0' });
    await new Promise((resolve) => setTimeout(resolve, 900));
    expect(
      (await backend.getRunResults(falseRun.runId)).find(
        (result) => result.nodeId === 'condition',
      )?.stdout,
    ).toBe('false');
  });
  it('previews custom CLI flags before the final prompt', async () => {
    const backend = __setMockBackendForTests();
    const profile = {
      ...createDefaultProfile('custom'),
      executable: 'aichat',
      model: 'local-model',
      extraArgs: ['--no-stream'],
    };
    await backend.saveAgentProfile(profile);
    const preview = await backend.previewAgentCommand(profile.id, 'implement this');
    expect(preview.args).toEqual([
      '--model',
      'local-model',
      '--no-stream',
      'implement this',
    ]);
  });

  it('previews native effort flags and rechecks saved settings when detection changes', async () => {
    const backend = __setMockBackendForTests();
    const muse = { ...createDefaultProfile('muse'), effort: 'minimal' };
    await backend.saveAgentProfile(muse);
    expect((await backend.previewAgentCommand(muse.id, 'test')).args).toEqual([
      'exec',
      '--reasoning-effort',
      'minimal',
      '--',
      'test',
    ]);
    const profile = { ...createDefaultProfile('claude'), model: 'opus', effort: 'xhigh' };
    await backend.saveAgentProfile(profile);
    vi.spyOn(backend, 'detectTools').mockResolvedValue([claudeTool]);
    expect((await backend.previewAgentCommand(profile.id, 'test')).args).toContain(
      'xhigh',
    );
    await expect(backend.saveAgentProfile(profile)).rejects.toThrow('This model');
    expect(
      (await backend.listAgentProfiles()).find((p) => p.id === profile.id)?.effort,
    ).toBe('xhigh');
    await backend.saveAgentProfile({ ...profile, effort: undefined });
    expect((await backend.previewAgentCommand(profile.id, 'test')).args).not.toContain(
      '--effort',
    );
  });

  it('previews Codex model, effort, skills, and referenced variables', async () => {
    const backend = __setMockBackendForTests();
    const profile = {
      ...createDefaultProfile('codex'),
      model: 'my-model',
      effort: 'high',
      skills: ['review'],
      extraArgs: ['--json'],
    };
    await backend.saveAgentProfile(profile);
    const preview = await backend.previewAgentCommand(profile.id, '{{input.task}}');
    // The profile's own --json keeps the text invocation; the prompt is stdin.
    expect(preview.args).toEqual([
      'exec',
      '--model',
      'my-model',
      '-c',
      'model_reasoning_effort="high"',
      '-c',
      'service_tier="default"',
      '-',
      '--json',
    ]);
    expect(preview.preview).toContain('<prompt via stdin, 23 chars>');
    expect(preview.preview).not.toContain('{{input.task}}');
    expect(preview.referencedVariables).toEqual(['input.task']);
  });

  it('remembers the tools of an app until its setup changes', async () => {
    const backend = __setMockBackendForTests();
    const app = { id: 'mail', name: 'Mail', command: 'mail', args: [], enabled: true };
    await backend.saveMcpServer(app);
    expect(await backend.rememberedMcpTools()).toEqual({});
    await backend.mcpListTools('mail');
    const known = (await backend.rememberedMcpTools())['mail'];
    expect(known?.tools.map((tool) => tool.name)).toEqual(['example_tool']);
    await backend.saveMcpServer({ ...app, args: ['--other'] });
    expect(await backend.rememberedMcpTools()).toEqual({});
  });

  it('previews the options of a newer Codex', async () => {
    const backend = __setMockBackendForTests();
    vi.spyOn(backend, 'detectTools').mockResolvedValue([
      {
        ...codexTool,
        catalog: {
          signedIn: true,
          models: [],
          codexOptions: { effort: true, serviceTier: true },
        },
      },
    ]);
    const profile = { ...createDefaultProfile('codex'), effort: 'high' };
    await backend.saveAgentProfile(profile);
    expect((await backend.previewAgentCommand(profile.id, 'Review')).args).toEqual([
      'exec',
      '--json',
      '--effort',
      'high',
      '--service-tier',
      'default',
      '-',
    ]);
  });

  it('previews structured Claude and Codex invocations with the prompt on stdin', async () => {
    const backend = __setMockBackendForTests();
    const claude = { ...createDefaultProfile('claude'), model: 'haiku' };
    const codex = {
      ...createDefaultProfile('codex'),
      extraArgs: ['--sandbox', 'read-only'],
    };
    await backend.saveAgentProfile(claude);
    await backend.saveAgentProfile(codex);
    const claudePreview = await backend.previewAgentCommand(claude.id, 'Review 🙂');
    expect(claudePreview.args).toEqual([
      '-p',
      '--output-format',
      'stream-json',
      '--verbose',
      '--model',
      'haiku',
      '--settings',
      '{"fastMode":false}',
    ]);
    expect(claudePreview.preview).toMatch(/<prompt via stdin, 8 chars>$/);
    const codexPreview = await backend.previewAgentCommand(codex.id, 'Review');
    expect(codexPreview.args).toEqual([
      'exec',
      '--json',
      '-c',
      'service_tier="default"',
      '--sandbox',
      'read-only',
      '-',
    ]);
    const ownInput = { ...claude, extraArgs: ['--input-format', 'stream-json'] };
    await backend.saveAgentProfile(ownInput);
    const legacy = await backend.previewAgentCommand(ownInput.id, 'Review');
    expect(legacy.args).toEqual([
      '-p',
      'Review',
      '--output-format',
      'text',
      '--model',
      'haiku',
      '--settings',
      '{"fastMode":false}',
      '--input-format',
      'stream-json',
    ]);
    expect(legacy.preview).not.toContain('stdin');
    // Permission flags follow model/effort, before extra arguments (agents.rs).
    const allowed = {
      ...claude,
      id: 'prof-allowed',
      permissionLevel: 'allowedTools' as const,
      allowedTools: ['mcp__jira', 'Bash(git status *)'],
    };
    await backend.saveAgentProfile(allowed);
    expect((await backend.previewAgentCommand(allowed.id, 'Review')).args).toEqual([
      '-p',
      '--output-format',
      'stream-json',
      '--verbose',
      '--model',
      'haiku',
      '--settings',
      '{"fastMode":false}',
      '--allowedTools',
      'mcp__jira,Bash(git status *)',
    ]);
    const full = {
      ...createDefaultProfile('codex'),
      permissionLevel: 'fullAccess' as const,
    };
    await backend.saveAgentProfile(full);
    expect((await backend.previewAgentCommand(full.id, 'Review')).args).toEqual([
      'exec',
      '--json',
      '-c',
      'service_tier="default"',
      '--dangerously-bypass-approvals-and-sandbox',
      '-',
    ]);
    await expect(
      backend.saveAgentProfile({ ...full, extraArgs: ['--sandbox', 'read-only'] }),
    ).rejects.toThrow('sets what it may do too');
    // A profile at the app default previews what a run would use.
    const follows = { ...createDefaultProfile('codex'), id: 'prof-follows' };
    await backend.saveAgentProfile(follows);
    expect((await backend.previewAgentCommand(follows.id, 'Review')).args).toEqual([
      'exec',
      '--json',
      '-c',
      'service_tier="default"',
      '-',
    ]);
    await backend.setSetting('agents.permissionDefault', 'fullAccess');
    expect((await backend.previewAgentCommand(follows.id, 'Review')).args).toEqual([
      'exec',
      '--json',
      '-c',
      'service_tier="default"',
      '--dangerously-bypass-approvals-and-sandbox',
      '-',
    ]);
  });

  it('mirrors the app-wide agent permission setting and its trust risk', async () => {
    const backend = __setMockBackendForTests();
    expect(await backend.getSetting('agents.permissionDefault')).toBeNull();
    for (const value of ['allowedTools', 'appDefault', ''])
      await expect(backend.setSetting('agents.permissionDefault', value)).rejects.toThrow(
        'Agent permissions must be cliSettings or fullAccess.',
      );
    const profile = { ...createDefaultProfile('claude'), id: 'prof-risk' };
    await backend.saveAgentProfile(profile);
    const workflow = createEmptyWorkflow('Agent');
    workflow.nodes.splice(1, 0, {
      id: 'agent',
      type: 'agent',
      position: { x: 0, y: 0 },
      config: { agentProfileId: profile.id, prompt: 'Work' },
    });
    expect(await backend.workflowRisks(workflow)).not.toContain('fullAccessAgent');
    await backend.setSetting('agents.permissionDefault', 'fullAccess');
    expect(await backend.workflowRisks(workflow)).toContain('fullAccessAgent');
    await backend.setSetting('agents.permissionDefault', 'cliSettings');
    expect(await backend.workflowRisks(workflow)).not.toContain('fullAccessAgent');
  });

  it('mirrors the app-wide abilities: --chrome, its rule and the browser risk', async () => {
    const backend = __setMockBackendForTests();
    await expect(backend.setSetting('agents.abilities', '[]')).rejects.toThrow(
      'Agent abilities must be a JSON object.',
    );
    await expect(
      backend.setSetting('agents.abilities', '{"allowedTools":["Bash(rm -rf /"]}'),
    ).rejects.toThrow();
    const profile = {
      ...createDefaultProfile('claude'),
      id: 'prof-browser',
      model: undefined,
    };
    await backend.saveAgentProfile(profile);
    const workflow = createEmptyWorkflow('Agent');
    workflow.nodes.splice(1, 0, {
      id: 'agent',
      type: 'agent',
      position: { x: 0, y: 0 },
      config: { agentProfileId: profile.id, prompt: 'Work' },
    });
    expect(await backend.workflowRisks(workflow)).not.toContain('browserAgent');
    await backend.setSetting(
      'agents.abilities',
      '{"browser":true,"allowedTools":["mcp__claude_ai_Slack"]}',
    );
    const args = (await backend.previewAgentCommand(profile.id, 'Review')).args;
    expect(args.slice(args.indexOf('--allowedTools'))).toEqual([
      '--allowedTools',
      'mcp__claude_ai_Slack,mcp__claude-in-chrome',
      '--chrome',
    ]);
    expect(await backend.workflowRisks(workflow)).toContain('browserAgent');
    await backend.saveAgentProfile({ ...profile, browser: false });
    expect(await backend.workflowRisks(workflow)).not.toContain('browserAgent');
    expect((await backend.previewAgentCommand(profile.id, 'Review')).args).not.toContain(
      '--chrome',
    );
    const found = await backend.detectAgentAbilities('claude');
    expect(found.connectorsNote).toMatch(/Demo data/);
  });
  beforeEach(() => {
    localStorage.clear();
    __setMockBackendForTests();
  });

  it('seeds a sample workflow and round-trips saves', async () => {
    const backend = __setMockBackendForTests();
    const initial = await backend.listWorkflows();
    expect(initial.length).toBeGreaterThanOrEqual(1);

    const wf = createEmptyWorkflow('My Flow');
    const stored = await backend.saveWorkflow(wf);
    expect(stored.name).toBe('My Flow');
    const fetched = await backend.getWorkflow(wf.id);
    expect(fetched?.definition.name).toBe('My Flow');
    expect(await backend.deleteWorkflow(wf.id)).toBe(true);
    expect(await backend.getWorkflow(wf.id)).toBeNull();
  });

  it('simulates a run to success with node results', async () => {
    const backend = __setMockBackendForTests();
    const [first] = await backend.listWorkflows();
    if (first === undefined) throw new Error('expected seeded workflow');
    const { runId } = await backend.runWorkflow(first.id);
    // Wait for the simulated execution to finish.
    for (let i = 0; i < 40; i++) {
      const [run] = (await backend.listRuns()).filter((r) => r.id === runId);
      if (run?.status === 'succeeded') break;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    const [run] = (await backend.listRuns()).filter((r) => r.id === runId);
    expect(run?.status).toBe('succeeded');
    const results = await backend.getRunResults(runId);
    expect(results.length).toBeGreaterThan(0);
  });

  it('shows a running command result before it finishes and updates the same row', async () => {
    const backend = __setMockBackendForTests();
    const wf = createEmptyWorkflow('Live command');
    const start = wf.nodes.find((n) => n.type === 'start');
    const end = wf.nodes.find((n) => n.type === 'end');
    if (start === undefined || end === undefined) throw new Error('fixture broken');
    wf.nodes.push({
      id: 'cmd',
      type: 'command',
      position: { x: 0, y: 0 },
      config: { executable: 'echo', args: ['hello'] },
    });
    wf.edges = [
      { id: 'e1', source: start.id, target: 'cmd' },
      { id: 'e2', source: 'cmd', target: end.id },
    ];
    await backend.saveWorkflow(wf);
    const { runId } = await backend.runWorkflow(wf.id);
    let live = (await backend.getRunResults(runId)).find((r) => r.nodeId === 'cmd');
    for (let i = 0; i < 25 && live === undefined; i++) {
      await new Promise((resolve) => setTimeout(resolve, 20));
      live = (await backend.getRunResults(runId)).find((r) => r.nodeId === 'cmd');
    }
    expect(live?.status).toBe('running');
    expect(live?.stdout).toContain('mock$ echo hello');
    expect(live?.finishedAt).toBeUndefined();
    await new Promise((resolve) => setTimeout(resolve, 450));
    const final = (await backend.getRunResults(runId)).find((r) => r.nodeId === 'cmd');
    expect(final?.id).toBe(live?.id);
    expect(final?.status).toBe('succeeded');
    expect(final?.stdout).toContain('Hello from Orchevia');
  });

  it('asks the last AI step for a short result and ends its reply with one', async () => {
    const backend = __setMockBackendForTests();
    const profile = createDefaultProfile('claude');
    await backend.saveAgentProfile(profile);
    const wf = createEmptyWorkflow('Short result');
    const start = wf.nodes.find((n) => n.type === 'start');
    const end = wf.nodes.find((n) => n.type === 'end');
    if (start === undefined || end === undefined) throw new Error('fixture broken');
    wf.nodes.push(
      {
        id: 'research',
        type: 'agent',
        label: 'Research',
        position: { x: 0, y: 0 },
        config: { agentProfileId: profile.id, prompt: 'Find the facts.' },
      },
      {
        id: 'brief',
        type: 'agent',
        label: 'Brief',
        position: { x: 0, y: 0 },
        config: { agentProfileId: profile.id, prompt: 'Write the brief.' },
      },
    );
    wf.edges = [
      { id: 'e1', source: start.id, target: 'research' },
      { id: 'e2', source: 'research', target: 'brief' },
      { id: 'e3', source: 'brief', target: end.id },
    ];
    await backend.saveWorkflow(wf);
    const { runId } = await backend.runWorkflow(wf.id);
    for (let i = 0; i < 60; i++) {
      const [run] = (await backend.listRuns()).filter((r) => r.id === runId);
      if (run?.status !== 'running') break;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    const rows = await backend.getRunResults(runId);
    const research = rows.find((r) => r.nodeId === 'research');
    const brief = rows.find((r) => r.nodeId === 'brief');
    expect(research?.stdout).not.toContain(FINAL_RESULT_SECTION.trim());
    expect(research?.stdout).not.toContain('## Result');
    expect(brief?.stdout).toContain(FINAL_RESULT_SECTION.trim());
    expect(resultSection(brief?.stdout ?? '')).toContain('| Brief |');
  });

  it('asks a task that is done once for no short result, until it is kept', async () => {
    const backend = __setMockBackendForTests();
    const profile = createDefaultProfile('claude');
    await backend.saveAgentProfile(profile);
    const task = taskWorkflow({
      name: 'Welcome',
      prompt: 'Write a short welcome.',
      inputs: [],
      profileId: profile.id,
    });
    const reply = async (runId: string): Promise<string> => {
      await vi.waitFor(
        async () => expect((await backend.getRun(runId))?.status).toBe('succeeded'),
        { timeout: 3_000 },
      );
      const rows = await backend.getRunResults(runId);
      return rows.find((row) => row.nodeId.endsWith('-task'))?.stdout ?? '';
    };
    const once = await reply((await backend.doOnce(task)).runId);
    expect(once).toContain('Write a short welcome.');
    expect(once).not.toContain(FINAL_RESULT_SECTION.trim());
    expect(resultSection(once)).toBeNull();
    await backend.saveWorkflow(task);
    const kept = await reply((await backend.runWorkflow(task.id)).runId);
    expect(kept).toContain(FINAL_RESULT_SECTION.trim());
    expect(resultSection(kept)).not.toBeNull();
  });

  it('pauses at approval nodes and resumes on approve', async () => {
    const backend = __setMockBackendForTests();
    const wf = createEmptyWorkflow('Approval flow');
    const start = wf.nodes.find((n) => n.type === 'start');
    const end = wf.nodes.find((n) => n.type === 'end');
    if (start === undefined || end === undefined) throw new Error('fixture broken');
    const gateId = 'node-gate';
    wf.nodes.push({ id: gateId, type: 'approval', position: { x: 0, y: 0 }, config: {} });
    wf.nodes.push({
      id: 'after-approval',
      type: 'command',
      position: { x: 0, y: 0 },
      config: { executable: 'echo', args: ['approved'] },
    });
    wf.edges = [
      { id: 'e1', source: start.id, target: gateId },
      { id: 'e2', source: gateId, target: 'after-approval' },
      { id: 'e3', source: 'after-approval', target: end.id },
    ];
    await backend.saveWorkflow(wf);
    const { runId } = await backend.runWorkflow(wf.id);
    for (let i = 0; i < 40; i++) {
      const [run] = (await backend.listRuns()).filter((r) => r.id === runId);
      if (run?.status === 'paused') break;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    let [run] = (await backend.listRuns()).filter((r) => r.id === runId);
    expect(run?.status).toBe('paused');
    await expect(backend.deleteWorkflow(wf.id)).rejects.toThrow('running or paused');
    const afterNode = wf.nodes.find((node) => node.id === 'after-approval');
    if (afterNode === undefined) throw new Error('fixture broken');
    afterNode.config.args = ['edited after pause'];
    await backend.saveWorkflow(wf);
    await backend.approveRun(runId, true);
    const afterApproval = (await backend.getRunResults(runId)).find(
      (r) => r.nodeId === 'after-approval',
    );
    expect(afterApproval?.status).toBe('running');
    for (let i = 0; i < 40; i++) {
      [run] = (await backend.listRuns()).filter((r) => r.id === runId);
      if (run?.status === 'succeeded') break;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    expect(run?.status).toBe('succeeded');
    expect(
      (await backend.getRunResults(runId)).find((r) => r.nodeId === 'after-approval')
        ?.stdout,
    ).toContain('approved');
    expect(
      (await backend.getRunResults(runId)).find((r) => r.nodeId === 'after-approval')
        ?.stdout,
    ).not.toContain('edited after pause');
    await expect(backend.approveRun(runId, true)).rejects.toThrow('decided already');
    await backend.deleteWorkflow(wf.id);
    expect((await backend.listRuns()).some((r) => r.id === runId)).toBe(false);
  });

  it('round-trips agent profiles and fails agent runs without one', async () => {
    const backend = __setMockBackendForTests();
    const profile = createDefaultProfile('claude');
    await backend.saveAgentProfile(profile);
    expect(await backend.listAgentProfiles()).toHaveLength(1);

    // Agent node referencing the saved profile succeeds in the mock.
    const wf = createEmptyWorkflow('Agent flow');
    const start = wf.nodes.find((n) => n.type === 'start');
    const end = wf.nodes.find((n) => n.type === 'end');
    if (start === undefined || end === undefined) throw new Error('fixture broken');
    const agentId = 'node-agent';
    wf.nodes.push({
      id: agentId,
      type: 'agent',
      position: { x: 0, y: 0 },
      config: { agentProfileId: profile.id, prompt: 'Do it' },
    });
    wf.edges = [
      { id: 'e1', source: start.id, target: agentId },
      { id: 'e2', source: agentId, target: end.id },
    ];
    await backend.saveWorkflow(wf);
    const { runId } = await backend.runWorkflow(wf.id);
    for (let i = 0; i < 40; i++) {
      const [run] = (await backend.listRuns()).filter((r) => r.id === runId);
      if (run?.status === 'succeeded' || run?.status === 'failed') break;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    const [run] = (await backend.listRuns()).filter((r) => r.id === runId);
    expect(run?.status).toBe('succeeded');

    // Unknown profile fails the run with a recorded failure.
    const wf2 = createEmptyWorkflow('Agent missing');
    const s2 = wf2.nodes.find((n) => n.type === 'start');
    const e2 = wf2.nodes.find((n) => n.type === 'end');
    if (s2 === undefined || e2 === undefined) throw new Error('fixture broken');
    wf2.nodes.push({
      id: 'node-agent-x',
      type: 'agent',
      position: { x: 0, y: 0 },
      config: { agentProfileId: 'nope', prompt: 'Do it' },
    });
    wf2.edges = [
      { id: 'e1', source: s2.id, target: 'node-agent-x' },
      { id: 'e2', source: 'node-agent-x', target: e2.id },
    ];
    await backend.saveWorkflow(wf2);
    const second = await backend.runWorkflow(wf2.id);
    for (let i = 0; i < 40; i++) {
      const [r] = (await backend.listRuns()).filter((x) => x.id === second.runId);
      if (r?.status === 'failed') break;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    const [failed] = (await backend.listRuns()).filter((x) => x.id === second.runId);
    expect(failed?.status).toBe('failed');

    expect(await backend.deleteAgentProfile(profile.id)).toBe(true);
  });

  it('keeps skill discovery and command previews available in the mock backend', async () => {
    const backend = __setMockBackendForTests();
    expect(await backend.listAgentSkills('custom')).toEqual([]);
    const profile = createDefaultProfile('codex');
    profile.skills = ['code-review'];
    await backend.saveAgentProfile(profile);
    const preview = await backend.previewAgentCommand(profile.id, 'Review this');
    expect(preview.preview).toContain(
      `<prompt via stdin, ${String('$code-review\n\nReview this'.length)} chars>`,
    );
    await expect(
      backend.saveAgentProfile({
        ...createDefaultProfile('custom'),
        executable: '/bin/echo',
        skills: ['code-review'],
      }),
    ).rejects.toThrow('Skills');
  });

  it('deletes single runs and clears finished ones, refusing active runs', async () => {
    const backend = __setMockBackendForTests();
    const wf = createEmptyWorkflow('Deletable flow');
    await backend.saveWorkflow(wf);
    const first = await backend.runWorkflow(wf.id);
    // Finish it by waiting for the mock simulation.
    for (let i = 0; i < 40; i++) {
      const [run] = (await backend.listRuns()).filter((r) => r.id === first.runId);
      if (run?.status === 'succeeded') break;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    expect(await backend.deleteRun(first.runId)).toBe(true);
    expect(await backend.deleteRun(first.runId)).toBe(false);
    expect(await backend.getRunResults(first.runId)).toHaveLength(0);

    // Active runs are refused until cancelled.
    const second = await backend.runWorkflow(wf.id);
    await expect(backend.deleteRun(second.runId)).rejects.toThrow(/cancel/i);
    await backend.cancelRun(second.runId);
    expect(await backend.deleteRun(second.runId)).toBe(true);

    // Clear keeps running runs, removes finished ones.
    const third = await backend.runWorkflow(wf.id);
    for (let i = 0; i < 40; i++) {
      const [run] = (await backend.listRuns()).filter((r) => r.id === third.runId);
      if (run?.status === 'succeeded') break;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    const fourth = await backend.runWorkflow(wf.id);
    const cleared = await backend.clearFinishedRuns();
    expect(cleared.removed).toBe(1);
    expect(cleared.kept).toBe(1);
    expect((await backend.listRuns()).map((r) => r.id)).toEqual([fourth.runId]);
  });
});

describe('custom model registry (mock)', () => {
  it('round-trips per-adapter lists with cleaning', async () => {
    const backend = __setMockBackendForTests();
    expect(await backend.listCustomModels('codex')).toEqual([]);
    const saved = await backend.saveCustomModels('codex', [
      ' gpt-6-astra ',
      '',
      'gpt-6-astra',
    ]);
    expect(saved).toEqual(['gpt-6-astra']);
    expect(await backend.listCustomModels('codex')).toEqual(['gpt-6-astra']);
    expect(await backend.listCustomModels('claude')).toEqual([]);
  });
});

it('mock rejects blank required project commands before creating a run', async () => {
  localStorage.clear();
  const backend = __setMockBackendForTests();
  const workflow = createEmptyWorkflow('Required command');
  workflow.inputs = [{ name: 'testCommand', required: true }];
  await backend.saveWorkflow(workflow);
  await expect(backend.runWorkflow(workflow.id, { testCommand: '  ' })).rejects.toThrow(
    /needs an answer/,
  );
  expect(await backend.listRuns()).toEqual([]);
  workflow.inputs[0]!.default = 'printf REAL_TEST';
  await backend.saveWorkflow(workflow);
  await expect(backend.runWorkflow(workflow.id, { testCommand: '  ' })).rejects.toThrow(
    /needs an answer/,
  );
  expect(await backend.listRuns()).toEqual([]);
});

it('mirrors desktop settings access and validation', async () => {
  localStorage.clear();
  const backend = __setMockBackendForTests();
  expect(await backend.getSetting('workflow.assistanceProfileId')).toBeNull();
  await backend.setSetting('workflow.assistanceProfileId', 'assistant');
  expect(await backend.getSetting('workflow.assistanceProfileId')).toBe('assistant');
  expect(
    await __setMockBackendForTests().getSetting('workflow.assistanceProfileId'),
  ).toBe('assistant');
  await expect(backend.getSetting('private.setting')).rejects.toThrow(
    'not user-configurable',
  );
  await expect(backend.setSetting('private.setting', 'x')).rejects.toThrow(
    'not user-configurable',
  );
  // The poll interval is fixed now; the old key is no longer a setting.
  await expect(backend.setSetting('scheduler.intervalSecs', '60')).rejects.toThrow(
    'not user-configurable',
  );
  await expect(backend.setSetting('updates.check', 'maybe')).rejects.toThrow(
    "on ('1') or off ('0')",
  );
  await expect(backend.setSetting('updates.dismissedVersion', 'soon')).rejects.toThrow(
    'not a release version',
  );
  await backend.setSetting('updates.check', '0');
  await backend.setSetting('updates.dismissedVersion', '9.9.9');
  expect(await backend.getSetting('updates.check')).toBe('0');
});

it('mirrors schedule save bookkeeping and validation', async () => {
  localStorage.clear();
  const backend = __setMockBackendForTests();
  const workflow = createEmptyWorkflow('Read only');
  workflow.id = 'wf';
  await backend.saveWorkflow(workflow);
  const base = {
    id: 's',
    name: 'Review PRs',
    workflowId: 'wf',
    kind: { kind: 'interval' as const, everySecs: 3600 },
    timezone: 'local',
    enabled: true,
    trusted: true,
    missedPolicy: 'skip' as const,
  };
  await backend.saveSchedule(base);
  // A stale editor copy cannot overwrite scheduler bookkeeping.
  const resaved = await backend.saveSchedule({
    ...base,
    name: 'Renamed',
    lastStatus: 'edited in the form',
    nextRunAt: '2000-01-01T00:00:00Z',
  });
  expect(resaved.name).toBe('Renamed');
  expect(resaved.lastStatus).toBeUndefined();
  // The slot is computed, never taken from the form.
  expect(Date.parse(resaved.nextRunAt ?? '')).toBeGreaterThan(Date.now());
  await expect(
    backend.saveSchedule({ ...base, kind: { kind: 'cron', expr: '0 9 * * mon' } }),
  ).rejects.toThrow("Invalid schedule: Invalid cron: Bad value 'mon' in 'mon'.");
  await expect(
    backend.saveSchedule({ ...base, kind: { kind: 'cron', expr: '0 0 31 2 *' } }),
  ).rejects.toThrow('Cron never matches');
  await expect(
    backend.saveSchedule({ ...base, timezone: 'Mars/Olympus' }),
  ).rejects.toThrow(
    "Timezone must be 'utc', 'local', '±HH:MM', or a name such as 'Europe/Brussels'.",
  );
});

it('previews schedule slots as the desktop command does', async () => {
  localStorage.clear();
  const backend = __setMockBackendForTests();
  const slots = await backend.schedulePreview(
    { kind: 'daily', hour: 9, minute: 0 },
    'Asia/Kolkata',
  );
  expect(slots).toHaveLength(3);
  for (const slot of slots) expect(slot).toMatch(/T03:30:00\.000Z$/);
  await expect(
    backend.schedulePreview({ kind: 'interval', everySecs: 5 }, 'Mars/Olympus'),
  ).rejects.toThrow(/^Timezone must be .*; Interval must be 60 s – 30 days\.$/);
});

it('mirrors desktop integration commands', async () => {
  localStorage.clear();
  const backend = __setMockBackendForTests();
  expect(await backend.desktopInfo()).toEqual({
    platform: 'browser',
    arch: 'unknown',
    installKind: 'unknown',
    inPlaceUpdates: false,
  });
  await expect(backend.installUpdate('9.9.9')).rejects.toThrow('cannot update itself');
  await expect(backend.quitApp()).rejects.toThrow('desktop app');
  await expect(backend.setStartAtLogin(true)).rejects.toThrow('desktop app');
  await backend.setSetting('power.keepAwake', 'always');
  expect(await backend.getSetting('power.keepAwake')).toBe('always');
  await expect(backend.setSetting('power.keepAwake', 'sometimes')).rejects.toThrow(
    "'never', 'runs' or 'always'",
  );
  await expect(backend.openExternalUrl('https://example.com/')).rejects.toThrow(
    "Only Orchevia's own GitHub pages",
  );
  await expect(backend.recordUpdateNotice('soon')).rejects.toThrow(
    'not a release version',
  );
  expect(await backend.recordUpdateNotice('0.0.1')).toBe(false);
  expect(await backend.recordUpdateNotice('999.0.0')).toBe(true);
  expect(await backend.recordUpdateNotice('v999.0.0')).toBe(false);
  expect(await backend.recordUpdateNotice('999.0.1')).toBe(true);
});

it('resolves same-role profiles in native binary name order', async () => {
  localStorage.clear();
  const backend = __setMockBackendForTests();
  await backend.saveAgentProfile({
    ...createDefaultProfile('claude'),
    name: 'a reviewer',
    role: 'fastReview',
  });
  const nativeFirst = await backend.saveAgentProfile({
    ...createDefaultProfile('codex'),
    name: 'Z reviewer',
    role: 'fastReview',
  });
  expect((await backend.roleMapDefault()).fastReview).toBe(nativeFirst.id);
});

it('maps the roles for work beyond code to the Maker until they have a profile', async () => {
  localStorage.clear();
  const backend = __setMockBackendForTests();
  const maker = await backend.saveAgentProfile({
    ...createDefaultProfile('claude'),
    role: 'implementation',
  });
  const writer = await backend.saveAgentProfile({
    ...createDefaultProfile('claude'),
    name: 'Pen',
    role: 'writer',
  });
  expect(await backend.roleMapDefault()).toEqual({
    implementation: maker.id,
    writer: writer.id,
    researcher: maker.id,
    analyst: maker.id,
    designer: maker.id,
  });
  // So every built-in template still instantiates with only a Maker.
  const map = await backend.roleMapDefault();
  for (const id of ['translate-document', 'spreadsheet-insights', 'image-set']) {
    const { workflow } = await backend.instantiateTemplate(id, true, {
      ...map,
      planning: maker.id,
      deepReview: maker.id,
    });
    for (const node of workflow.nodes.filter((n) => n.type === 'agent'))
      expect([maker.id, writer.id], `${id} ${node.id}`).toContain(
        node.config.agentProfileId,
      );
  }
});

it('exports and imports every built-in template, whatever roles it uses', async () => {
  localStorage.clear();
  const backend = __setMockBackendForTests();
  for (const id of ['translate-document', 'research-report', 'image-set']) {
    const json = await backend.exportTemplate(id, true);
    const imported = await backend.importTemplate(json);
    expect(
      imported.workflow.nodes
        .filter((n) => n.type === 'agent')
        .map((n) => n.config.agentRole)
        .filter((role) => role !== undefined),
    ).not.toHaveLength(0);
  }
});

it('refuses a required file input that is blank once cleaned', async () => {
  localStorage.clear();
  const backend = __setMockBackendForTests();
  const workflow = createEmptyWorkflow('Paths');
  workflow.inputs = [{ name: 'doc', kind: 'file', required: true }];
  await backend.saveWorkflow(workflow);
  await expect(backend.runWorkflow(workflow.id, { doc: "''" })).rejects.toThrow(
    '“doc” needs an answer.',
  );
});

it('stores a file input as a clean path when a run starts', async () => {
  localStorage.clear();
  const backend = __setMockBackendForTests();
  const workflow = createEmptyWorkflow('Paths');
  workflow.inputs = [{ name: 'doc', kind: 'file' }, { name: 'note' }];
  await backend.saveWorkflow(workflow);
  const { runId } = await backend.runWorkflow(workflow.id, {
    doc: "'file:///home/me/A%20B.pdf'",
    note: "'kept as typed'",
  });
  expect((await backend.getRun(runId))?.inputs).toEqual({
    doc: '/home/me/A B.pdf',
    note: "'kept as typed'",
  });
});

it('runs the built-in ticket implementation with simulated ticket aliases', async () => {
  const backend = __setMockBackendForTests();
  const profile = createDefaultProfile('claude');
  await backend.saveAgentProfile(profile);
  const template = builtinTemplates().find((t) => t.id === 'ticket-to-pr')!;
  const workflow = instantiateTemplateLocal(template, {
    implementation: profile.id,
    fastReview: profile.id,
    deepReview: profile.id,
  }).workflow;
  workflow.defaults = { repoDir: '/mock/repository' };
  const ticket = workflow.nodes.find((node) => node.type === 'ticket');
  if (ticket) ticket.config.mcpServerId = 'mock-tickets';
  // Stop after implementation to exercise the real built-in prompt without review-loop simulation.
  const implement = workflow.nodes.find((n) => n.label === 'Implement')!;
  const end = workflow.nodes.find((n) => n.type === 'end')!;
  workflow.edges = workflow.edges.filter((e) => e.source !== implement.id);
  workflow.edges.push({ id: 'stop-after-impl', source: implement.id, target: end.id });
  await backend.saveWorkflow(workflow);
  const { runId } = await backend.runWorkflow(workflow.id, {
    ticket: 'DEV-1',
    branch: 'fix/dev-1',
    testCommand: 'true',
  });
  await vi.waitFor(
    async () => expect((await backend.getRun(runId))?.status).toBe('succeeded'),
    { timeout: 3500 },
  );
  const result = (await backend.getRunResults(runId)).find(
    (row) => row.nodeId === implement.id,
  )!;
  expect(result.stdout).toContain('Implement DEV-1:');
  expect(result.stdout).toContain('Mock ticket DEV-1');
});

it('gives each run its own worktree, keeps it after a failure and lets it go', async () => {
  localStorage.clear();
  const backend = __setMockBackendForTests();
  const workflow = createEmptyWorkflow('Fix a bug');
  workflow.defaults = { repoDir: '/code/app', worktree: true };
  const branch = {
    id: 'branch',
    type: 'git' as const,
    position: { x: 0, y: 0 },
    config: { gitOp: { op: 'branchCreate' as const, name: '{{input.branch}}' } },
  };
  const check = {
    id: 'check',
    type: 'approval' as const,
    position: { x: 0, y: 0 },
    config: {},
  };
  const [start, end] = [
    workflow.nodes.find((n) => n.type === 'start')!,
    workflow.nodes.find((n) => n.type === 'end')!,
  ];
  workflow.nodes = [start, branch, check, end];
  workflow.edges = [
    { id: '1', source: start.id, target: 'branch' },
    { id: '2', source: 'branch', target: 'check' },
    { id: '3', source: 'check', target: end.id },
  ];
  workflow.inputs = [{ name: 'branch' }, { name: 'ticket' }];
  await backend.saveWorkflow(workflow);
  const paused = async (): Promise<string> => {
    const { runId } = await backend.runWorkflow(workflow.id, {
      ticket: 'dev-7',
      branch: 'fix/a',
    });
    await vi.waitFor(async () =>
      expect((await backend.getRun(runId))?.status).toBe('paused'),
    );
    return runId;
  };
  const worktree = async (id: string): Promise<RunWorktree | undefined> =>
    (await backend.getRun(id))?.execution?.worktree;

  const first = await paused();
  const second = await paused();
  expect((await worktree(first))?.path).toContain('/Worktrees/app/DEV-7-');
  expect((await worktree(first))?.path).not.toBe((await worktree(second))?.path);
  await expect(backend.removeRunWorktree(first, false)).rejects.toThrow('still works');
  const copies = await backend.leftBehind();
  expect(copies.map(({ runId, workflow, stays }) => [runId, workflow, stays])).toEqual(
    [first, second].map((id) => [
      id,
      'Fix a bug',
      'A run that waits for you works in it.',
    ]),
  );

  await backend.approveRun(first, true);
  await vi.waitFor(async () =>
    expect((await worktree(first))?.removed?.branch).toBe('fix/a'),
  );

  await backend.approveRun(second, false);
  expect((await worktree(second))?.removed).toBeUndefined();
  // It can go on there, so only its own page gives that up.
  const [left, ...others] = await backend.leftBehind();
  expect(others).toEqual([]);
  expect(left).toMatchObject({ runId: second, repo: '/code/app' });
  expect(left?.stays).toContain('can still go on there');
  const path = left?.path ?? '';
  expect((await backend.lookAtLeftBehind(path)).stays).toBe(left?.stays);
  expect(await backend.removeLeftBehind(path)).toEqual({
    removed: false,
    reason: left?.stays,
  });
  await expect(backend.removeLeftBehind('/code/app')).rejects.toThrow('not there');
  await expect(backend.removeRunWorktree(second, false)).resolves.toEqual({
    removed: true,
  });
  await expect(backend.removeRunWorktree(second, false)).rejects.toThrow('no worktree');
  expect(await backend.leftBehind()).toEqual([]);
  const plan = await backend.previewRecovery(second);
  await expect(
    backend.recoverRun(
      second,
      Object.fromEntries(plan.nodes.map((n) => [n.nodeId, 'replay'])),
      plan.fingerprint,
      'again',
    ),
  ).rejects.toThrow('was removed');

  const dry = await backend.runWorkflow(
    workflow.id,
    { ticket: 'dev-7', branch: 'fix/a' },
    { dryRun: true },
  );
  expect(await worktree(dry.runId)).toBeUndefined();
});

it('enforces the mock attempt budget and continues only with an explicit extension', async () => {
  localStorage.clear();
  const backend = __setMockBackendForTests();
  const profile = createDefaultProfile('claude');
  await backend.saveAgentProfile(profile);
  const workflow = createEmptyWorkflow('Mock budget');
  const agent = (id: string): (typeof workflow.nodes)[number] => ({
    id,
    type: 'agent',
    position: { x: 0, y: 0 },
    config: { agentProfileId: profile.id, prompt: 'Work' },
  });
  workflow.nodes.splice(1, 0, agent('a1'), agent('a2'));
  workflow.edges = [
    { id: 'e0', source: workflow.nodes[0]!.id, target: 'a1' },
    { id: 'e1', source: 'a1', target: 'a2' },
    { id: 'e2', source: 'a2', target: workflow.nodes.at(-1)!.id },
  ];
  const stored = await backend.saveWorkflow(workflow);
  const { runId } = await backend.runWorkflow(stored.id, {}, { maxAgentAttempts: 1 });
  await vi.waitFor(
    async () => {
      const run = await backend.getRun(runId);
      expect(run?.status).toBe('paused');
    },
    { timeout: 8000 },
  );
  const paused = await backend.getRun(runId);
  expect(paused?.execution?.usagePause?.consumedAttempts).toBe(1);
  expect(paused?.execution?.resolvedLimits?.maxAgentAttempts).toBe(1);
  // Ordinary approval cannot clear a usage pause.
  await expect(backend.approveRun(runId, true)).rejects.toThrow('decided already');
  // Stale pause ids and non-extending budgets are rejected.
  await expect(backend.continueUsageRun(runId, 9999, 2)).rejects.toThrow(
    'decided already',
  );
  await expect(
    backend.continueUsageRun(runId, paused?.execution?.usagePause?.id ?? 0, 1),
  ).rejects.toThrow('exceeding');
  await expect(
    backend.continueUsageRun(runId, paused?.execution?.usagePause?.id ?? 0, 10_001),
  ).rejects.toThrow();
  await backend.continueUsageRun(runId, paused?.execution?.usagePause?.id ?? 0, 2);
  await vi.waitFor(
    async () => {
      const run = await backend.getRun(runId);
      expect(run?.status).toBe('succeeded');
    },
    { timeout: 8000 },
  );
  const done = await backend.getRun(runId);
  expect(done?.execution?.consumedAgentAttempts).toBe(2);
});

it('aggregates usage over more than fifty runs with date boundaries', async () => {
  localStorage.clear();
  const backend = __setMockBackendForTests();
  const workflow = createEmptyWorkflow('Bulk history');
  const stored = await backend.saveWorkflow(workflow);
  // Runs start synchronously; background simulation finishes on its own.
  // Analytics must scan all of them, not a capped recent list.
  for (let n = 0; n < 55; n++) await backend.runWorkflow(stored.id, {});
  await vi.waitFor(
    async () => {
      const summary = await backend.usageSummary();
      expect(summary.runsScanned).toBe(55);
      expect(summary.totals.runs).toBe(55);
    },
    { timeout: 15000 },
  );
  const summary = await backend.usageSummary();
  // Command-only history: no agent attempts, no fabricated USD.
  expect(summary.totals.agentAttempts).toBe(0);
  expect(summary.totals.reportedUsd).toBe(0);
  expect(summary.byWorkflow).toHaveLength(1);
  const future = await backend.usageSummary({ from: '2999-01-01T00:00:00.000Z' });
  expect(future.totals.runs).toBe(0);
  await expect(backend.usageSummary({ from: 'not-a-date' })).rejects.toThrow(
    "Invalid 'from' date",
  );
}, 20000);

describe('mock parity with the desktop backend', () => {
  it('runs for real only what was rehearsed', async () => {
    localStorage.clear();
    const backend = __setMockBackendForTests();
    const workflow = createEmptyWorkflow('Rehearsed');
    await backend.saveWorkflow(workflow);
    const { runId } = await backend.runWorkflow(workflow.id, {}, { rehearsal: true });
    const again = (id: string): Promise<{ runId: string }> =>
      backend.runWorkflow(workflow.id, {}, {}, undefined, id);
    await expect(again('gone')).rejects.toThrow('Rehearse it again');
    const { runId: real } = await again(runId);
    // A real run is no rehearsal.
    await expect(again(real)).rejects.toThrow('Rehearse it again');
    await backend.saveWorkflow({ ...workflow, name: 'Another' });
    await expect(again(runId)).rejects.toThrow('Rehearse it again');
  });

  it('keeps schedules, notification choices and custom models across a reload', async () => {
    localStorage.clear();
    const backend = __setMockBackendForTests();
    const workflow = createEmptyWorkflow('Nightly');
    workflow.id = 'wf';
    await backend.saveWorkflow(workflow);
    await backend.saveSchedule({
      id: 's',
      name: 'Nightly',
      workflowId: 'wf',
      kind: { kind: 'interval', everySecs: 3600 },
      timezone: 'local',
      enabled: true,
      trusted: true,
      missedPolicy: 'skip',
    });
    // Each save is kept on its own, without a later unrelated save.
    expect((await __setMockBackendForTests().listSchedules()).map((s) => s.name)).toEqual(
      ['Nightly'],
    );
    const prefs = { ...(await backend.getNotificationPrefs()), onFailure: false };
    await backend.setNotificationPrefs(prefs);
    await backend.saveCustomModels('claude', [' opus ', 'opus', '', 'sonnet']);
    const reopened = __setMockBackendForTests();
    expect((await reopened.listSchedules()).map((s) => s.name)).toEqual(['Nightly']);
    expect(await reopened.getNotificationPrefs()).toEqual(prefs);
    expect(await reopened.listCustomModels('claude')).toEqual(['opus', 'sonnet']);
    await reopened.deleteSchedule('s');
    expect(await __setMockBackendForTests().listSchedules()).toEqual([]);
  });

  it('rejects what the desktop backend rejects', async () => {
    localStorage.clear();
    const backend = __setMockBackendForTests();
    await expect(backend.saveCustomModels('unregistered-agent', ['x'])).rejects.toThrow(
      'Unknown adapter.',
    );
    await expect(
      backend.saveCustomModels(
        'codex',
        Array.from({ length: 51 }, (_, i) => `m${String(i)}`),
      ),
    ).rejects.toThrow('At most 50 custom models per adapter.');
    await expect(backend.saveCustomModels('codex', ['x'.repeat(121)])).rejects.toThrow(
      'at most 120 characters',
    );
    await expect(
      backend.saveMcpServer({
        id: 'm',
        name: 'M',
        command: ' ',
        args: [],
        enabled: true,
      }),
    ).rejects.toThrow('Invalid MCP server');
  });

  it('previews an agent command before its prompt is written', async () => {
    localStorage.clear();
    const backend = __setMockBackendForTests();
    const profile = await backend.saveAgentProfile(createDefaultProfile('claude'));
    const preview = await backend.previewAgentCommand(profile.id, '');
    expect(preview.executable).not.toBe('');
  });
});

describe('mock setup check', () => {
  it('rejects unknown profiles and stops at the missing CLI, as the desktop app does', async () => {
    localStorage.clear();
    const backend = __setMockBackendForTests();
    await expect(backend.checkAgentSetup('missing')).rejects.toThrow(
      "The AI 'missing' is not there any more.",
    );
    const saved = await backend.saveAgentProfile({
      ...createDefaultProfile('codex'),
      name: 'Reviewer',
    });
    const report = await backend.checkAgentSetup(saved.id);
    expect(report).toMatchObject({
      profileId: saved.id,
      profileName: 'Reviewer',
      status: 'failed',
    });
    expect(report.items.map((i) => [i.id, i.status])).toEqual([
      ['installed', 'failed'],
      ['answered', 'skipped'],
      ['readFile', 'skipped'],
      ['editFile', 'skipped'],
    ]);
    expect(report.items[0]?.detail).toContain("'codex'");
  });
});

it('records a ticket link as the key the engine records', () => {
  // The same links as the Rust ticket_key and shortcut_story_id tests.
  for (const [input, key] of [
    ['DEV-1234', 'DEV-1234'],
    ['  sc-77 ', 'sc-77'],
    ['https://acme.atlassian.net/browse/OPS_2-77?focusedCommentId=9', 'OPS_2-77'],
    [
      'https://acme.atlassian.net/jira/software/projects/DEV/boards/1?selectedIssue=DEV-42',
      'DEV-42',
    ],
    ['https://app.shortcut.com/acme/story/4567/dark-mode', 'sc-4567'],
    ['https://app.shortcut.com/story/story/12/a-title', 'sc-12'],
    ['https://example.com/no-key-here', 'https://example.com/no-key-here'],
  ] as const) {
    expect(mockTicketKey(input), input).toBe(key);
  }
});

it('mock Inbox lists entries newest first and marks them read like the core', async () => {
  localStorage.clear();
  const entry = (id: number, read: boolean): Record<string, unknown> => ({
    id,
    kind: 'failure',
    title: `Entry ${String(id)}`,
    body: '',
    createdAt: '2026-11-27T10:00:00.000Z',
    read,
  });
  localStorage.setItem(
    'orchevia.mock-backend.v1',
    JSON.stringify({
      workflows: [],
      notifications: [entry(1, true), entry(3, false), entry(2, false)],
    }),
  );
  const backend = __setMockBackendForTests();
  expect((await backend.listNotifications()).map((n) => n.id)).toEqual([3, 2, 1]);
  expect((await backend.listNotifications(50, true)).map((n) => n.id)).toEqual([3, 2]);
  expect(await backend.listNotifications(0)).toHaveLength(1);
  await backend.markNotificationRead(3);
  expect((await backend.listNotifications(50, true)).map((n) => n.id)).toEqual([2]);
  // A missing id changes nothing, as in the core.
  await backend.markNotificationRead(99);
  await backend.markAllNotificationsRead();
  expect(await backend.listNotifications(50, true)).toEqual([]);
  // Read state survives a restart of the mock.
  const again = __setMockBackendForTests();
  expect((await again.listNotifications()).map((n) => [n.id, n.read])).toEqual([
    [3, true],
    [2, true],
    [1, true],
  ]);
});

it('mock Inbox keeps the newest 500 after a listing, like the core', async () => {
  localStorage.clear();
  const notifications = Array.from({ length: 501 }, (_, i) => ({
    id: i + 1,
    kind: 'failure',
    title: `Entry ${String(i + 1)}`,
    body: '',
    createdAt: '2026-11-27T10:00:00.000Z',
    // Only the oldest is unread.
    read: i !== 0,
  }));
  localStorage.setItem(
    'orchevia.mock-backend.v1',
    JSON.stringify({ workflows: [], notifications }),
  );
  const backend = __setMockBackendForTests();
  // The listing still sees the oldest entry, then retention drops it.
  expect((await backend.listNotifications(200, true)).map((n) => n.id)).toEqual([1]);
  expect(await backend.listNotifications(200, true)).toEqual([]);
  const all = await __setMockBackendForTests().listNotifications(200);
  expect(all).toHaveLength(200);
  expect(all.at(-1)?.id).toBe(302);
});

it('mock active runs include old waiting runs the recent list no longer reaches', async () => {
  localStorage.clear();
  const at = (minutesAgo: number): string =>
    new Date(Date.now() - minutesAgo * 60_000).toISOString();
  const runs: StoredRun[] = [
    ...Array.from({ length: 120 }, (_, i) => ({
      id: `new${String(i)}`,
      workflowId: 'w',
      status: 'succeeded' as const,
      startedAt: at(i + 1),
      finishedAt: at(i),
    })),
    { id: 'waiting', workflowId: 'w', status: 'paused', startedAt: at(600) },
  ];
  localStorage.setItem(
    'orchevia.mock-backend.v1',
    JSON.stringify({ workflows: [], runs }),
  );
  const backend = __setMockBackendForTests();
  expect((await backend.listRuns(100)).some((run) => run.id === 'waiting')).toBe(false);
  expect((await backend.listActiveRuns()).map((run) => run.id)).toEqual(['waiting']);
});

it('mock run search reaches every run, like the core', async () => {
  const at = (minutesAgo: number): string =>
    new Date(Date.now() - minutesAgo * 60_000).toISOString();
  const run = (
    id: string,
    status: StoredRun['status'],
    minutes: number,
    ticket: string,
  ): StoredRun => ({
    id,
    workflowId: id === 'old' ? 'one' : 'two',
    status,
    startedAt: at(minutes),
    inputs: { ticket },
  });
  localStorage.setItem(
    'orchevia.mock-backend.v1',
    JSON.stringify({
      workflows: [
        ['one', 'Übersicht'],
        ['two', 'Release notes'],
      ].map(([id = '', name = '']) => ({
        id,
        name,
        definition: { ...createEmptyWorkflow(name), id },
        createdAt: at(1000),
        updatedAt: at(1000),
      })),
      runs: [
        run('old', 'failed', 900, 'ABC-1 100%_done'),
        ...Array.from({ length: 120 }, (_, i) =>
          run(`n${String(i)}`, 'succeeded', 500 - i, 'none'),
        ),
        run('wait', 'paused', 1, 'ABC-2'),
      ],
    }),
  );
  const backend = __setMockBackendForTests();
  const find = async (filter: Partial<RunFilter>): Promise<string[]> =>
    (
      await backend.searchRuns({
        text: '',
        status: '',
        workflowId: '',
        limit: 100,
        ...filter,
      })
    ).map((found) => found.id);
  expect(await find({ text: 'abc' })).toEqual(['wait', 'old']);
  expect(await find({ text: '  ÜBERSICHT  abc-1 ' })).toEqual(['old']);
  expect(await find({ text: '100%_' })).toEqual(['old']);
  expect(await find({ status: 'active' })).toEqual(['wait']);
  expect(await find({ status: 'failed' })).toEqual(['old']);
  expect(await find({ workflowId: 'one' })).toEqual(['old']);
  expect(await find({ text: 'release', limit: 2 })).toEqual(['wait', 'n119']);
  expect(await find({ limit: 0 })).toHaveLength(1);
  expect(await find({ limit: Number.MAX_SAFE_INTEGER })).toHaveLength(122);
});

it('mock run stamps list every run in the window, newest first, like the core', async () => {
  localStorage.clear();
  const at = (daysAgo: number): string =>
    new Date(Date.now() - daysAgo * 86_400_000).toISOString();
  const runs: StoredRun[] = Array.from({ length: 150 }, (_, i) => ({
    id: `r${String(i)}`,
    workflowId: 'w',
    status: i % 10 === 0 ? 'failed' : 'succeeded',
    startedAt: at(i / 20),
    finishedAt: at(i / 20 - 0.001),
  }));
  runs.push({ id: 'old', workflowId: 'w', status: 'succeeded', startedAt: at(30) });
  localStorage.setItem(
    'orchevia.mock-backend.v1',
    JSON.stringify({ workflows: [], runs: [...runs].reverse() }),
  );
  const backend = __setMockBackendForTests();
  // The recent list stops at its cap; the window does not.
  expect(await backend.listRuns(100)).toHaveLength(100);
  const stamps = await backend.runStamps(at(14));
  expect(stamps).toHaveLength(150);
  expect(stamps[0]).toEqual({
    failedRunId: runs[0]?.id,
    workflowId: 'w',
    status: 'failed',
    startedAt: runs[0]?.startedAt,
    finishedAt: runs[0]?.finishedAt,
  });
  expect(
    stamps.every(
      (s, i) =>
        i === 0 || Date.parse(s.startedAt) <= Date.parse(stamps[i - 1]!.startedAt),
    ),
  ).toBe(true);
  await expect(backend.runStamps('last week')).rejects.toThrow(
    "Invalid 'since' date; use RFC 3339.",
  );
});

it('removes a deleted workflow’s schedules and leaves the others', async () => {
  localStorage.clear();
  const backend = __setMockBackendForTests();
  for (const id of ['wf-1', 'wf-2']) {
    const workflow = createEmptyWorkflow(id);
    workflow.id = id;
    await backend.saveWorkflow(workflow);
  }
  const schedule = (id: string, workflowId: string): Schedule => ({
    id,
    name: id,
    workflowId,
    kind: { kind: 'interval' as const, everySecs: 3600 },
    timezone: 'local',
    enabled: false,
    trusted: false,
    missedPolicy: 'skip' as const,
  });
  await backend.saveSchedule(schedule('mine', 'wf-1'));
  await backend.saveSchedule(schedule('other', 'wf-2'));
  expect(await backend.deleteWorkflow('wf-1')).toBe(true);
  expect((await backend.listSchedules()).map((s) => s.id)).toEqual(['other']);
});

it('takes files of a run back and brings them again', async () => {
  localStorage.clear();
  const backend = __setMockBackendForTests();
  const workflow = createEmptyWorkflow('Writer');
  const position = { x: 0, y: 0 };
  await backend.saveAgentProfile({ ...createDefaultProfile('claude'), id: 'p' });
  workflow.nodes = [
    { id: 'start', type: 'start', position, config: {} },
    {
      id: 'write',
      type: 'agent',
      position,
      config: { agentProfileId: 'p', prompt: 'Write it to outputs/{{run.id}}/a.md' },
    },
    { id: 'end', type: 'end', position, config: {} },
  ];
  workflow.edges = [
    { id: 'a', source: 'start', target: 'write' },
    { id: 'b', source: 'write', target: 'end' },
  ];
  await backend.saveWorkflow(workflow);
  const { runId } = await backend.runWorkflow(workflow.id, {});
  await expect
    .poll(async () => (await backend.getRun(runId))?.status, { timeout: 4000 })
    .toBe('succeeded');
  const [made] = (await backend.runChanges(runId)).files;
  expect(made).toMatchObject({ kind: 'new', state: 'ready' });
  const path = made?.path ?? '';
  const old = await backend.putFilesBack(runId, [{ path, seen: 'another' }], false);
  expect(old.files).toMatchObject([{ path, state: 'ready' }]);
  expect(old.problems).toHaveLength(1);
  const seen = made?.seen ?? '';
  const back = await backend.putFilesBack(runId, [{ path, seen }], false);
  expect(back.files).toMatchObject([{ path, state: 'undone' }]);
  expect((await backend.listRunFiles(runId)).files).toEqual([]);
  expect(await backend.undoSpace()).toBeGreaterThan(0);
  const [undone] = back.files;
  await backend.putFilesBack(runId, [{ path, seen: undone?.seen ?? '' }], true);
  expect((await backend.listRunFiles(runId)).files).toMatchObject([{ path }]);
  // Off deletes the copies, and on does not bring them back.
  await backend.setSetting(UNDO_SETTING, '0');
  await backend.setSetting(UNDO_SETTING, '1');
  expect((await backend.runChanges(runId)).files).toEqual([]);
  expect(await backend.undoSpace()).toBe(0);
});

it('saves, adds to and lists files without a project folder', async () => {
  localStorage.clear();
  const backend = __setMockBackendForTests();
  const empty = createEmptyWorkflow('Notes');
  const [start, end] = empty.nodes;
  if (start === undefined || end === undefined) throw new Error('no steps');
  const files = [
    { action: 'save' as const, path: 'week.md', text: 'One' },
    { action: 'save' as const, path: 'other.md', text: 'Two' },
    { action: 'add' as const, path: 'week.md', text: 'Three' },
    { action: 'list' as const, path: '.' },
  ];
  const steps = files.map((file, index) => ({
    id: `f${String(index)}`,
    type: 'file' as const,
    position: { x: 0, y: 0 },
    config: { file },
  }));
  const all = [start, ...steps, end];
  const workflow: Workflow = {
    ...empty,
    nodes: all,
    edges: all.slice(1).map((node, index) => ({
      id: `e${String(index)}`,
      source: all[index]?.id ?? '',
      target: node.id,
    })),
  };
  await backend.saveWorkflow(workflow);
  const { runId } = await backend.runWorkflow(workflow.id);
  await vi.waitFor(
    async () => expect((await backend.getRun(runId))?.status).not.toBe('running'),
    { timeout: 5000 },
  );
  const rows = await backend.getRunResults(runId);
  expect(rows.filter((row) => row.status === 'failed')).toEqual([]);
  const list = JSON.parse(rows.find((row) => row.nodeId === 'f3')?.stdout ?? '[]') as {
    name: string;
  }[];
  expect(list.map(({ name }) => name).sort()).toEqual(['other.md', 'week.md']);
});

it('reads listed files in the folder of the step, as the desktop does', async () => {
  localStorage.clear();
  const backend = __setMockBackendForTests();
  const empty = createEmptyWorkflow('Letters');
  const [start, end] = empty.nodes;
  if (start === undefined || end === undefined) throw new Error('no steps');
  const steps = [
    { action: 'save' as const, path: '/work/shop/a.txt', text: 'Dear Ana' },
    { action: 'read' as const, path: '{{input.letters}}' },
  ].map((file, index) => ({
    id: `f${String(index)}`,
    type: 'file' as const,
    position: { x: 0, y: 0 },
    config: { file, workingDir: '/work/shop' },
  }));
  const all = [start, ...steps, end];
  const workflow: Workflow = {
    ...empty,
    inputs: [{ name: 'letters', kind: 'files' }],
    nodes: all,
    edges: all.slice(1).map((node, index) => ({
      id: `e${String(index)}`,
      source: all[index]?.id ?? '',
      target: node.id,
    })),
  };
  await backend.saveWorkflow(workflow);
  const { runId } = await backend.runWorkflow(workflow.id, { letters: '["a.txt"]' });
  await vi.waitFor(
    async () => expect((await backend.getRun(runId))?.status).not.toBe('running'),
    { timeout: 5000 },
  );
  const rows = await backend.getRunResults(runId);
  expect(rows.find((row) => row.nodeId === 'f1')?.stdout).toContain('Dear Ana');
});

it('takes a saved mail for no proof, however its path is written', async () => {
  const proof = 'Confirmed, Sam, 14 May, 20 % discount confirmed';
  const verdict = async (path: string): Promise<string | undefined> => {
    localStorage.clear();
    const backend = __setMockBackendForTests();
    const empty = createEmptyWorkflow('Answers');
    const [start, end] = empty.nodes;
    if (start === undefined || end === undefined) throw new Error('no steps');
    const configs: WorkflowNode['config'][] = [
      { file: { action: 'save', path: 'in/a.txt', text: '{{input.mail}}' } },
      { file: { action: 'save', path: 'proof.txt', text: proof } },
      {
        data: {
          source: 'Dear Sam, you get 20 % off your stay.',
          changes: [
            {
              op: 'check',
              sources: [{ name: 'Bookings', from: 'file', text: path }],
              rules: [
                {
                  says: 'Do not offer discounts, unless the booking confirms one.',
                  never: 'discount',
                  exceptConfirmed: true,
                  source: 'Bookings',
                },
              ],
            },
          ],
        },
      },
    ];
    const steps = configs.map((config, index): WorkflowNode => ({
      id: `s${String(index)}`,
      type: config.data === undefined ? 'file' : 'data',
      position: { x: 0, y: 0 },
      config,
    }));
    const all = [start, ...steps, end];
    const workflow: Workflow = {
      ...empty,
      inputs: [{ name: 'mail' }],
      defaults: { repoDir: '/work/shop' },
      nodes: all,
      edges: all.slice(1).map((node, index) => ({
        id: `e${String(index)}`,
        source: all[index]?.id ?? '',
        target: node.id,
      })),
    };
    await backend.saveWorkflow(workflow);
    const { runId } = await backend.runWorkflow(workflow.id, { mail: proof });
    await vi.waitFor(
      async () => expect((await backend.getRun(runId))?.status).not.toBe('running'),
      { timeout: 5000 },
    );
    const rows = await backend.getRunResults(runId);
    return rows.find((row) => row.nodeId === 's2')?.stdout;
  };
  for (const path of ['in/a.txt', './in/a.txt', '/work/shop/in/a.txt', 'in/../in/a.txt'])
    expect([path, await verdict(path)]).toEqual([path, 'FAIL']);
  for (const path of ['proof.txt', '/work/shop/proof.txt'])
    expect([path, await verdict(path)]).toEqual([path, 'PASS']);
});

it('keeps a family of runs whole when one in its middle is deleted', async () => {
  localStorage.clear();
  const backend = __setMockBackendForTests();
  await backend.saveWorkflow({
    schemaVersion: 6,
    id: 'family',
    name: 'Family',
    nodes: [
      { id: 'start', type: 'start', position: { x: 0, y: 0 }, config: {} },
      { id: 'end', type: 'end', position: { x: 0, y: 100 }, config: {} },
    ],
    edges: [{ id: 'e', source: 'start', target: 'end' }],
  });
  const ids: string[] = [];
  for (let at = 0; at < 4; at += 1) {
    const { runId } = await backend.runWorkflow('family', {}, {});
    await vi.waitFor(async () =>
      expect((await backend.getRun(runId))?.status).toBe('succeeded'),
    );
    ids.push(runId);
  }
  const { runs } = backend as unknown as { runs: StoredRun[] };
  const before = (at: number): string | undefined =>
    runs.find((run) => run.id === ids[at])?.execution?.recoveredFrom;
  for (const at of [1, 2, 3]) {
    const execution = runs.find((run) => run.id === ids[at])?.execution;
    if (execution) execution.recoveredFrom = ids[at - 1] ?? '';
  }
  await backend.deleteRun(ids[1] ?? '');
  expect([before(2), before(3)]).toEqual([ids[0], ids[2]]);
  // The first one leaves its name to the others.
  await backend.deleteRun(ids[0] ?? '');
  await backend.deleteRun(ids[2] ?? '');
  expect(before(3)).toBe(ids[0]);
});
