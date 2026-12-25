import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createDefaultProfile } from './agents';
import { __setMockBackendForTests } from './backend';
import {
  MAX_NESTED_ITEMS,
  NESTED_CODES,
  checkNested,
  listItems,
  listReport,
  nestedProgress,
  workflowsUsing,
} from './nested';
import { resultRow, strictRow, textOf } from './mock-nested';
import { summarizeStep } from './step-summary';
import type { Schedule } from './scheduler';
import type {
  NodeConfig,
  StoredNodeResult,
  StoredRun,
  Workflow,
  WorkflowNode,
} from './workflow';
import { CURRENT_SCHEMA_VERSION } from './workflow';

interface Fixture {
  codes: string[];
  lists: { text: string; repeat?: number; items?: string[]; error?: string }[];
  checks: {
    name: string;
    workflow: Workflow;
    others: Workflow[];
    issues: { code: string; message: string; nodeId: string }[];
  }[];
}
/** The same fixture drives `lists_and_checks_match_the_ui` in the core. */
const fixture = JSON.parse(
  readFileSync('src/test/nested-parity.json', 'utf8'),
) as Fixture;

/** A line of steps from Start to End. */
function line(
  id: string,
  steps: { id: string; type: WorkflowNode['type']; config?: NodeConfig }[],
  extra: Partial<Workflow> = {},
): Workflow {
  const nodes = [
    { id: 'start', type: 'start' as const },
    ...steps,
    { id: 'end', type: 'end' as const },
  ].map((node) => ({ position: { x: 0, y: 0 }, config: {}, ...node }));
  return {
    schemaVersion: CURRENT_SCHEMA_VERSION,
    id,
    name: id,
    nodes,
    edges: nodes.slice(1).map((node, index) => ({
      id: `e${String(index)}`,
      source: nodes[index]?.id ?? '',
      target: node.id,
    })),
    ...extra,
  };
}

const command = (id: string): { id: string; type: 'command'; config: NodeConfig } => ({
  id,
  type: 'command',
  config: { executable: 'echo', args: ['{{input.topic}}'], workingDir: '/repo' },
});
const topic = { inputs: [{ name: 'topic', required: true }] };
const calls = (
  id: string,
  config: NodeConfig = {},
): { id: string; type: 'workflow'; config: NodeConfig } => ({
  id: 'each',
  type: 'workflow',
  config: { workflowId: id, workflowInputs: { topic: 'x' }, ...config },
});

describe('nested parity fixture', () => {
  it.each(fixture.lists.map((c) => [c.text.slice(0, 40), c] as const))(
    'list %j',
    (_name, { text, repeat, ...expected }) => {
      expect(listItems(text.repeat(repeat ?? 1))).toEqual(expected);
    },
  );
  it.each(fixture.checks.map((c) => [c.name, c] as const))('%s', (_name, c) => {
    const issues = checkNested(c.workflow, (id) => c.others.find((w) => w.id === id));
    expect(
      issues.map(({ code, message, nodeId }) => ({ code, message, nodeId })),
    ).toEqual(c.issues);
  });
  it('lists every code', () => {
    expect(fixture.codes).toEqual(NESTED_CODES);
  });
});

describe('a step that runs a workflow, in the browser preview', () => {
  let backend: ReturnType<typeof __setMockBackendForTests>;
  beforeEach(() => {
    vi.useFakeTimers();
    localStorage.clear();
    backend = __setMockBackendForTests();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  const until = async (id: string, status: StoredRun['status']): Promise<StoredRun> => {
    for (let i = 0; i < 400; i++) {
      const run = await backend.getRun(id);
      if (run?.status === status) return run;
      if (run !== null && run.status !== 'running' && run.status !== 'paused')
        throw new Error(`${id} is ${run.status}`);
      await vi.advanceTimersByTimeAsync(50);
    }
    throw new Error(`${id} never became ${status}`);
  };
  const last = async (id: string, node = 'each'): Promise<StoredNodeResult> => {
    const row = (await backend.getRunResults(id)).filter((r) => r.nodeId === node).at(-1);
    if (row === undefined) throw new Error(`no result of ${node}`);
    return row;
  };
  const childOf = async (id: string): Promise<string> => {
    const child = nestedProgress(await last(id))?.results.at(-1)?.runId;
    if (child === undefined) throw new Error('no run below');
    return child;
  };
  const gate = { id: 'gate', type: 'approval' as const };

  it('runs once for each item, in order, and keeps the runs out of the list', async () => {
    await backend.saveWorkflow(line('leaf', [command('say')], topic));
    await backend.saveWorkflow(
      line('top', [
        calls('leaf', {
          forEach: 'a\nb',
          workflowInputs: { topic: '{{itemIndex}} {{item}}' },
        }),
        { id: 'after', type: 'command', config: { ...command('x').config, args: [] } },
      ]),
    );
    const { runId } = await backend.runWorkflow('top');
    await until(runId, 'succeeded');
    const row = await last(runId);
    const entries = JSON.parse(row.stdout) as { item: string; output: string }[];
    expect(entries.map((e) => e.item)).toEqual(['a', 'b']);
    expect(entries[1]?.output).toContain('2 b');
    const runs = nestedProgress(row)?.results.map((r) => r.runId ?? '') ?? [];
    expect((await backend.getRun(runs[1] ?? ''))?.execution?.nested).toMatchObject({
      parentRunId: runId,
      index: 1,
      total: 2,
      item: 'b',
    });
    expect((await backend.listRuns()).map((r) => r.id)).toEqual([runId]);
    expect(await backend.runStamps('2020-01-01T00:00:00Z')).toHaveLength(1);
    const search = { text: '', status: '' as const, workflowId: '', limit: 50 };
    expect(await backend.searchRuns(search)).toHaveLength(1);
    expect(await backend.searchRuns({ ...search, workflowId: 'leaf' })).toHaveLength(2);
    await expect(backend.deleteRun(runs[0] ?? '')).rejects.toThrow(/started this one/);
    expect(await backend.clearFinishedRuns()).toEqual({ removed: 1, kept: 0 });
    expect(await backend.getRun(runs[0] ?? '')).toBeNull();
  });

  it('an approval below holds the run above, and giving it goes on', async () => {
    await backend.saveWorkflow(line('leaf', [gate]));
    await backend.saveWorkflow(line('top', [calls('leaf', { workflowInputs: {} })]));
    const { runId } = await backend.runWorkflow('top');
    const held = await until(runId, 'paused');
    const child = await childOf(runId);
    expect(held.execution?.childPause?.runId).toBe(child);
    await expect(backend.approveRun(runId, true)).rejects.toThrow(/decided already/);
    await backend.approveRun(child, true);
    await until(runId, 'succeeded');
    expect((await backend.getRun(runId))?.execution?.childPause).toBeUndefined();
  });

  it('an approval shows the values of its run', async () => {
    const message = ' About {{input.topic}}? {{input.gone}} ';
    await backend.saveWorkflow(line('leaf', [{ ...gate, config: { message } }], topic));
    await backend.saveWorkflow(line('top', [calls('leaf')]));
    const { runId } = await backend.runWorkflow('top');
    await until(runId, 'paused');
    const child = await childOf(runId);
    const text = 'About x? {{input.gone}}';
    expect((await last(child, 'gate')).error).toBe(text);
    await backend.approveRun(child, true);
    await until(runId, 'succeeded');
    const results = await backend.getRunResults(child);
    const node = { ...gate, position: { x: 0, y: 0 }, config: { message } };
    const purpose = (status: string): string | undefined => {
      const row = results.find((r) => r.nodeId === 'gate' && r.status === status);
      return row && summarizeStep(row, node, { results }).purpose;
    };
    expect(purpose('paused')).toBe('Waits for your approval');
    expect(purpose('approved')).toBe(text);
  });

  it('rejecting it fails the item, and cancelling the run above ends both', async () => {
    await backend.saveWorkflow(line('leaf', [gate]));
    await backend.saveWorkflow(line('top', [calls('leaf', { workflowInputs: {} })]));
    const rejected = await backend.runWorkflow('top');
    await until(rejected.runId, 'paused');
    await backend.approveRun(await childOf(rejected.runId), false);
    await until(rejected.runId, 'failed');
    expect((await last(rejected.runId)).error).toMatch(/^'leaf' did not succeed/);

    const cancelled = await backend.runWorkflow('top');
    await until(cancelled.runId, 'paused');
    const child = await childOf(cancelled.runId);
    await backend.cancelRun(cancelled.runId);
    expect((await backend.getRun(child))?.status).toBe('cancelled');
    expect((await last(cancelled.runId)).status).toBe('cancelled');
  });

  it('a restart keeps what waits and ends what lost its run above', async () => {
    await backend.saveWorkflow(line('leaf', [gate]));
    await backend.saveWorkflow(line('top', [calls('leaf', { workflowInputs: {} })]));
    const { runId } = await backend.runWorkflow('top');
    await until(runId, 'paused');
    const child = await childOf(runId);
    backend = __setMockBackendForTests();
    expect((await backend.getRun(runId))?.status).toBe('paused');
    await backend.approveRun(child, true);
    await until(runId, 'succeeded');
  });

  it('recovering keeps the items that succeeded', async () => {
    const leaf = line(
      'leaf',
      [
        {
          id: 'issue',
          type: 'github',
          config: { githubOp: { op: 'issueDetails', number: 0 }, workingDir: '/repo' },
        },
      ],
      { inputs: [{ name: 'issueNumber' }] },
    );
    await backend.saveWorkflow(leaf);
    await backend.saveWorkflow(
      line('top', [
        calls('leaf', {
          forEach: '1\nnone\n3',
          workflowInputs: { issueNumber: '{{item}}' },
        }),
      ]),
    );
    const { runId } = await backend.runWorkflow('top');
    await until(runId, 'failed');
    const first = await last(runId);
    expect(first.error).toMatch(
      /^Item 2 of 3 failed: .* The item after it did not start\.$/,
    );
    const kept = nestedProgress(first)?.results[0]?.runId;
    await expect(
      backend.previewRecovery(nestedProgress(first)?.results[1]?.runId ?? ''),
    ).rejects.toThrow(/Recover that run/);
    const plan = await backend.previewRecovery(runId);
    const next = await backend.recoverRun(
      runId,
      { each: 'replay' },
      plan.fingerprint,
      'again',
    );
    await until(next.runId, 'failed');
    const again = nestedProgress(await last(next.runId))?.results ?? [];
    expect(again[0]).toMatchObject({ runId: kept, reused: true, status: 'succeeded' });
    expect(again[1]?.reused).toBeUndefined();
  });

  it('recovering starts every item again after new work before it', async () => {
    const leaf = line('leaf', [issue], { inputs: [{ name: 'issueNumber' }] });
    await backend.saveWorkflow(leaf);
    const each = calls('leaf', {
      forEach: '1\nnone',
      workflowInputs: { issueNumber: '{{item}}' },
    });
    await backend.saveWorkflow(
      line('top', [
        { id: 'make', type: 'command', config: { executable: 'true', args: [] } },
        each,
      ]),
    );
    const { runId } = await backend.runWorkflow('top');
    await until(runId, 'failed');
    const recovered = async (make: 'reuse' | 'replay'): Promise<boolean | undefined> => {
      const plan = await backend.previewRecovery(runId);
      const choices = { make, each: 'replay' as const };
      const next = await backend.recoverRun(runId, choices, plan.fingerprint, make);
      await until(next.runId, 'failed');
      return nestedProgress(await last(next.runId))?.results[0]?.reused;
    };
    expect(await recovered('reuse')).toBe(true);
    expect(await recovered('replay')).toBeUndefined();
  });

  /** A step that fails while the input `none` is not a number. */
  const issue = {
    id: 'issue',
    type: 'github' as const,
    config: { githubOp: { op: 'issueDetails' as const, number: 0 }, workingDir: '/repo' },
  };
  const tree = (worktree: boolean): Partial<Workflow> => ({
    defaults: { repoDir: '/repo', ...(worktree ? { worktree } : {}) },
  });

  it('an item has its own worktree, and a recovery continues in it', async () => {
    const inputs = [{ name: 'topic' }, { name: 'issueNumber' }];
    const steps = [command('say'), issue];
    await backend.saveWorkflow(line('leaf', steps, { inputs, ...tree(true) }));
    await backend.saveWorkflow(
      line(
        'top',
        [
          calls('leaf', {
            forEach: '1\nnone',
            workflowInputs: { topic: 'x', issueNumber: '{{item}}' },
          }),
        ],
        tree(true),
      ),
    );
    const { runId } = await backend.runWorkflow('top');
    const top = (await until(runId, 'failed')).execution?.worktree;
    const ids =
      nestedProgress(await last(runId))?.results.map((r) => r.runId ?? '') ?? [];
    const trees = await Promise.all(
      ids.map(async (id) => (await backend.getRun(id))?.execution?.worktree),
    );
    expect(new Set([top, ...trees].map((t) => t?.path)).size).toBe(3);
    expect(trees.map((t) => t?.shared)).toEqual([undefined, undefined]);
    // The one that failed keeps its folder for the recovery of the first run.
    expect(trees.map((t) => t?.removed !== undefined)).toEqual([true, false]);
    const left = [top?.path, trees[1]?.path].sort();
    expect(await backend.runWorktreeFolders(runId)).toEqual(left);
    expect(await backend.runWorktreeFolders(null)).toEqual(left);

    const plan = await backend.previewRecovery(runId);
    const choices = { each: 'replay' as const };
    const next = await backend.recoverRun(runId, choices, plan.fingerprint, 'again');
    await until(next.runId, 'failed');
    const again = nestedProgress(await last(next.runId))?.results[1]?.runId ?? '';
    const run = await backend.getRun(again);
    expect(run?.execution).toMatchObject({
      recoveredFrom: ids[1],
      nested: { parentRunId: next.runId },
      worktree: { path: trees[1]?.path },
    });
    const rows = await backend.getRunResults(again);
    expect(rows.find((r) => r.nodeId === 'say')?.structuredJson).toContain('reusedFrom');
    // The first run still has these folders, and the next one too.
    expect(await backend.runWorktreeFolders(runId)).toEqual([]);
    await backend.deleteRun(runId);
    expect(await backend.runWorktreeFolders(next.runId)).toEqual(left);
  });

  it('a run without a worktree works in the one above, which cleans it up', async () => {
    await backend.saveWorkflow(line('leaf', [command('say'), gate], topic));
    await backend.saveWorkflow(line('top', [calls('leaf')], tree(true)));
    const { runId } = await backend.runWorkflow('top');
    const above = (await until(runId, 'paused')).execution?.worktree;
    const child = await childOf(runId);
    const shared = (await backend.getRun(child))?.execution?.worktree;
    expect(shared).toMatchObject({ path: above?.path, owner: runId, shared: true });
    await expect(backend.removeRunWorktree(child, false)).rejects.toThrow(
      /belongs to the run that started this one/,
    );
    await backend.approveRun(child, true);
    await until(runId, 'succeeded');
    for (const id of [runId, child])
      expect((await backend.getRun(id))?.execution?.worktree?.removed).toBeDefined();
  });

  it('a list keeps its turn between two items', async () => {
    await backend.saveWorkflow(line('leaf', [gate, command('say')], topic));
    await backend.saveWorkflow(line('other', [command('say')], topic));
    const top = line('top', [
      { ...calls('other'), id: 'other' },
      calls('leaf', { forEach: 'a\nb' }),
    ]);
    // Both start together, and the list is held by its first approval.
    top.edges = [
      ['start', 'side'],
      ['side', 'other'],
      ['start', 'each'],
      ['each', 'end'],
      ['other', 'end'],
    ].map(([source = '', target = ''], i) => ({ id: `x${String(i)}`, source, target }));
    top.nodes.push({ ...command('side'), position: { x: 0, y: 0 } });
    await backend.saveWorkflow(top);
    const { runId } = await backend.runWorkflow('top');
    for (const done of [0, 1]) {
      await until(runId, 'paused');
      const progress = nestedProgress(await last(runId));
      expect(progress?.results).toHaveLength(done + 1);
      const rows = await backend.getRunResults(runId);
      expect(rows.some((row) => row.nodeId === 'other')).toBe(false);
      await backend.approveRun(await childOf(runId), true);
      await vi.advanceTimersByTimeAsync(3000);
    }
    await until(runId, 'succeeded');
    expect((await last(runId, 'other')).status).toBe('succeeded');
  });

  it('a list from a step that was skipped is not an empty list', async () => {
    await backend.saveWorkflow(line('leaf', [command('say')], topic));
    const top = line(
      'top',
      [
        {
          id: 'gate',
          type: 'condition',
          config: {
            condition: {
              logic: 'and',
              clauses: [{ left: 'input.topic', op: 'equals', right: 'go' }],
            },
          },
        },
        command('list'),
        calls('leaf', { forEach: '{{node.list.output}}' }),
      ],
      topic,
    );
    top.edges = [
      { id: '1', source: 'start', target: 'gate' },
      { id: '2', source: 'gate', target: 'list', label: 'true' },
      { id: '3', source: 'gate', target: 'each', label: 'false' },
      { id: '4', source: 'list', target: 'each' },
      { id: '5', source: 'each', target: 'end' },
    ];
    await backend.saveWorkflow(top);
    const { runId } = await backend.runWorkflow('top', { topic: 'no' });
    await until(runId, 'failed');
    expect((await last(runId)).error).toBe(
      "There is no list: 'list' was skipped in this run.",
    );
  });

  it('more for a run below is more for the run above', async () => {
    const profile = { ...createDefaultProfile('claude'), id: 'helper' };
    await backend.saveAgentProfile(profile);
    const ask = (id: string): { id: string; type: 'agent'; config: NodeConfig } => ({
      id,
      type: 'agent',
      config: { agentProfileId: 'helper', prompt: 'Work' },
    });
    await backend.saveWorkflow(line('leaf', [ask('one'), ask('two')]));
    await backend.saveWorkflow(
      line('top', [calls('leaf', { workflowInputs: {} })], {
        limits: { maxAgentAttempts: 1 },
      }),
    );
    const { runId } = await backend.runWorkflow('top');
    await until(runId, 'paused');
    const child = await childOf(runId);
    const pause = (await backend.getRun(child))?.execution?.usagePause;
    if (pause === undefined) throw new Error('no pause');
    await expect(backend.continueUsageRun(child, pause.id)).rejects.toThrow(
      /needs a number/,
    );
    expect((await backend.getRun(child))?.status).toBe('paused');
    await backend.continueUsageRun(child, pause.id, 3);
    const above = (await backend.getRun(runId))?.execution;
    expect(above?.resolvedLimits?.maxAgentAttempts).toBe(3);
    await until(runId, 'succeeded');
  });

  it('a run that an open recovery reads cannot be deleted', async () => {
    await backend.saveWorkflow(line('leaf', [gate]));
    await backend.saveWorkflow(line('top', [calls('leaf', { workflowInputs: {} })]));
    const { runId } = await backend.runWorkflow('top');
    await until(runId, 'paused');
    await backend.approveRun(await childOf(runId), false);
    await until(runId, 'failed');
    const plan = await backend.previewRecovery(runId);
    const choices = { each: 'replay' as const };
    const next = await backend.recoverRun(runId, choices, plan.fingerprint, 'again');
    await until(next.runId, 'paused');
    await expect(backend.deleteRun(runId)).rejects.toThrow(/recovers this one/);
    expect(await backend.clearFinishedRuns()).toEqual({ removed: 0, kept: 2 });
    await backend.cancelRun(next.runId);
    expect(await backend.clearFinishedRuns()).toEqual({ removed: 2, kept: 0 });
  });

  it('an earlier PASS does not answer for a last step that said nothing', () => {
    const workflow = line('leaf', [command('review'), command('last')]);
    const row = (nodeId: string, stdout: string): StoredNodeResult => ({
      id: nodeId === 'review' ? 1 : 2,
      runId: 'r',
      nodeId,
      status: 'succeeded',
      stdout,
      stderr: '',
      startedAt: '',
    });
    const rows = [row('review', 'PASS'), row('last', '')];
    expect(textOf(resultRow(workflow, rows))).toBe('PASS');
    expect(textOf(strictRow(workflow, rows))).toBe('');
    expect(textOf(strictRow(workflow, [row('last', ' PASS\n')]))).toBe('PASS');
  });

  it('a waiting run whose first run was interrupted can go on after a recovery', async () => {
    await backend.saveWorkflow(line('leaf', [command('say'), gate], topic));
    await backend.saveWorkflow(line('top', [calls('leaf')]));
    const { runId } = await backend.runWorkflow('top');
    await until(runId, 'paused');
    const child = await childOf(runId);
    const stored = JSON.parse(
      localStorage.getItem('orchevia.mock-backend.v1') ?? '{}',
    ) as {
      runs: StoredRun[];
    };
    for (const run of stored.runs) if (run.id === runId) run.status = 'running';
    localStorage.setItem('orchevia.mock-backend.v1', JSON.stringify(stored));
    backend = __setMockBackendForTests();
    expect((await backend.getRun(child))?.status).toBe('failed');
    expect((await backend.listWorkflows()).length).toBeGreaterThan(1);
    const plan = await backend.previewRecovery(runId);
    const choices = { each: 'replay' as const };
    const next = await backend.recoverRun(runId, choices, plan.fingerprint, 'again');
    await until(next.runId, 'paused');
    const again = await childOf(next.runId);
    expect((await backend.getRun(again))?.execution?.recoveredFrom).toBe(child);
    await backend.approveRun(again, true);
    await until(next.runId, 'succeeded');
  });

  it('a strict condition reads the result of the other workflow', async () => {
    const verdict = {
      left: 'node.each.output',
      op: 'equals' as const,
      right: 'PASS',
      strict: true,
    };
    const check = {
      id: 'check',
      type: 'condition' as const,
      config: { condition: { logic: 'and' as const, clauses: [verdict] } },
    };
    await backend.saveWorkflow(line('leaf', [command('say')], topic));
    await backend.saveWorkflow(line('mid', [calls('leaf')]));
    const top = line('top', [calls('mid', { workflowInputs: {} }), check]);
    for (const edge of top.edges) if (edge.source === 'check') edge.label = 'true';
    top.edges.push({ id: 'no', source: 'check', target: 'end', label: 'false' });
    await backend.saveWorkflow(top);
    const { runId } = await backend.runWorkflow('top', undefined, { dryRun: true });
    await until(runId, 'succeeded');
    expect((await last(runId)).stdout).toBe('PASS');
    expect((await last(runId, 'check')).stdout).toBe('true');
    // The preview's made-up reply is neither word, so a real run stops there.
    const real = await backend.runWorkflow('top');
    await until(real.runId, 'failed');
    expect((await last(real.runId, 'check')).error).toMatch(/exactly PASS or FAIL/);
  });

  it('a mail confirms nothing in a workflow below either', async () => {
    const check = {
      id: 'check',
      type: 'data' as const,
      config: {
        data: {
          source: 'Dear Noor, you get 20% off.',
          changes: [
            {
              op: 'check' as const,
              sources: [{ name: 'Booking', text: '{{input.topic}}' }],
              rules: [
                {
                  says: 'No discounts.',
                  never: 'discount' as const,
                  exceptConfirmed: true,
                },
              ],
            },
          ],
        },
      },
    };
    await backend.saveWorkflow(line('leaf', [gate, check], topic));
    const pass = (below: string, from: string): ReturnType<typeof calls> =>
      calls(below, { workflowInputs: { topic: from } });
    await backend.saveWorkflow(line('mid', [pass('leaf', '{{input.topic}}')], topic));
    const said = 'Noor. A discount of 20% is confirmed.';
    for (const [from, result] of [
      ['topic', 'PASS'],
      ['mailText', 'FAIL'],
    ] as const) {
      await backend.saveWorkflow(
        line('top', [pass('mid', `{{input.${from}}}`)], {
          inputs: [{ name: 'topic' }, { name: 'mailText' }],
        }),
      );
      const { runId } = await backend.runWorkflow('top', {
        topic: said,
        mailText: said,
      });
      await until(runId, 'paused');
      const child = await childOf(await childOf(runId));
      await backend.approveRun(child, true);
      await until(runId, 'succeeded');
      expect((await last(child, 'check')).stdout.trim()).toBe(result);
    }
  });

  it('goes on after a failed item when asked to, and reports it', async () => {
    await backend.saveWorkflow(
      line(
        'leaf',
        [
          {
            id: 'issue',
            type: 'github',
            config: { githubOp: { op: 'issueDetails', number: 0 }, workingDir: '/repo' },
          },
        ],
        { inputs: [{ name: 'issueNumber' }] },
      ),
    );
    await backend.saveWorkflow(
      line('top', [
        calls('leaf', {
          forEach: 'none\n3',
          onItemFailure: 'continue',
          workflowInputs: { issueNumber: '{{item}}' },
        }),
      ]),
    );
    const { runId } = await backend.runWorkflow('top');
    await until(runId, 'succeeded');
    const row = await last(runId);
    const progress = nestedProgress(row);
    expect(progress?.results.map((r) => r.status)).toEqual(['failed', 'succeeded']);
    const report = progress && listReport(progress, row.stdout);
    expect(report).toMatch(/^### 1\. none \(failed\)\n\nIssue number is 0/);
    expect(report).toContain('### 2. 3\n\n#3 Mock issue 3');
  });

  it('tells what a changed workflow below does again, and does only that', async () => {
    const issue = {
      id: 'issue',
      type: 'github' as const,
      config: {
        githubOp: { op: 'issueDetails' as const, number: 0 },
        workingDir: '/repo',
      },
    };
    const inputs = { inputs: [{ name: 'issueNumber' }] };
    const other = { ...command('say'), config: { executable: 'other' } };
    await backend.saveWorkflow(
      line('done', [{ ...command('only'), config: { executable: 'echo' } }]),
    );
    await backend.saveWorkflow(
      line('leaf', [{ ...other, config: { executable: 'echo' } }, issue], inputs),
    );
    const early = { ...calls('done', { workflowInputs: {} }), id: 'early' };
    const list = { forEach: '3\nnone', workflowInputs: { issueNumber: '{{item}}' } };
    await backend.saveWorkflow(line('top', [early, calls('leaf', list)]));
    const { runId } = await backend.runWorkflow('top');
    await until(runId, 'failed');
    expect(await backend.waysOn(runId)).toEqual({ again: [] });
    // A step of the item that failed is another one now.
    await backend.saveWorkflow(line('leaf', [other, issue], inputs));
    const told = async (id = runId): Promise<string[] | undefined> =>
      (await backend.waysOn(id)).changed?.map((step) => step.name);
    expect(await told()).toEqual(['each, item 2: say']);
    // A workflow whose step had worked is another one now: all of it.
    await backend.saveWorkflow(line('done', [{ ...other, id: 'only' }]));
    expect(await told()).toEqual([
      'early',
      'each, item 1: say',
      'each, item 1: issue',
      'each, item 2: say',
    ]);
  });

  it('tells about another value and a change two workflows down', async () => {
    const issue = {
      id: 'issue',
      type: 'github' as const,
      config: {
        githubOp: { op: 'issueDetails' as const, number: 0 },
        workingDir: '/repo',
      },
    };
    const inputs = { inputs: [{ name: 'issueNumber' }] };
    await backend.saveWorkflow(line('leaf', [command('say')]));
    const mid = [{ ...calls('leaf', { workflowInputs: {} }), id: 'deep' }, issue];
    await backend.saveWorkflow(line('mid', mid, inputs));
    const once = { workflowInputs: { issueNumber: 'none' } };
    await backend.saveWorkflow(line('top', [calls('mid', once)]));
    const { runId } = await backend.runWorkflow('top');
    await until(runId, 'failed');
    expect(await backend.waysOn(runId)).toEqual({ again: [] });
    const other = { ...command('say'), config: { executable: 'other' } };
    await backend.saveWorkflow(line('leaf', [other]));
    expect((await backend.waysOn(runId)).changed).toEqual([
      { id: 'each[1]/deep', name: 'each: deep' },
    ]);
    const own = { workflowInputs: { issueNumber: '{{run.id}}' } };
    await backend.saveWorkflow(line('top', [calls('mid', own)]));
    const next = await backend.runWorkflow('top');
    await until(next.runId, 'failed');
    expect((await backend.waysOn(next.runId)).again).toEqual([
      { id: 'each[1]/deep', name: 'each: deep' },
    ]);
  });

  it('tells about another text in a step that works on a list', async () => {
    const issue = {
      id: 'issue',
      type: 'github' as const,
      config: {
        githubOp: { op: 'issueDetails' as const, number: 0 },
        workingDir: '/repo',
      },
    };
    const inputs = { inputs: [{ name: 'issueNumber' }] };
    await backend.saveWorkflow(line('leaf', [command('say'), issue], inputs));
    const steps = (source: string): Workflow =>
      line('top', [
        {
          id: 'made',
          type: 'data',
          config: { data: { source, changes: [{ op: 'first', count: 1 }] } },
        },
        calls('leaf', { workflowInputs: { issueNumber: '{{node.made.output}}' } }),
      ]);
    await backend.saveWorkflow(steps('["none"]'));
    const { runId } = await backend.runWorkflow('top');
    await until(runId, 'failed');
    expect(await backend.waysOn(runId)).toEqual({ again: [] });
    await backend.saveWorkflow(steps('["nobody"]'));
    expect((await backend.waysOn(runId)).changed).toEqual([
      { id: 'each[1]/say', name: 'each: say' },
    ]);
  });

  it('forgets no finished work when a run that goes on stops early', async () => {
    const issue = {
      id: 'issue',
      type: 'github' as const,
      config: {
        githubOp: { op: 'issueDetails' as const, number: 0 },
        workingDir: '/repo',
      },
    };
    const inputs = { inputs: [{ name: 'issueNumber' }] };
    await backend.saveWorkflow(line('leaf', [command('say'), issue], inputs));
    const list = { forEach: '3\nnone', workflowInputs: { issueNumber: '{{item}}' } };
    const top = line('top', [command('first'), calls('leaf', list)]);
    await backend.saveWorkflow(top);
    const { runId } = await backend.runWorkflow('top');
    await until(runId, 'failed');
    const done = await childOf(runId);
    // A question beside the other steps comes first now, and the answer is no.
    top.nodes.splice(1, 0, { ...gate, position: { x: 0, y: 0 }, config: {} });
    top.edges.push(
      { id: 'in', source: 'start', target: 'gate' },
      { id: 'out', source: 'gate', target: 'end' },
    );
    await backend.saveWorkflow(top);
    const second = await backend.goOnWithRun(runId, true, 'second');
    await until(second.runId, 'paused');
    expect(await backend.getRunResults(second.runId)).not.toContainEqual(
      expect.objectContaining({ nodeId: 'each' }),
    );
    await backend.approveRun(second.runId, false);
    expect(await backend.waysOn(second.runId)).toEqual({ again: [] });
    const third = await backend.goOnWithRun(second.runId, false, 'third');
    await until(third.runId, 'paused');
    await backend.approveRun(third.runId, true);
    await until(third.runId, 'failed');
    const results = nestedProgress(await last(third.runId))?.results;
    expect(results?.[0]).toMatchObject({ reused: true });
    const next = results?.[1]?.runId ?? '';
    expect((await backend.getRun(next))?.execution?.recoveredFrom).toBe(done);
  });

  it('a limit on AI attempts covers the runs below', async () => {
    const profile = await backend.saveAgentProfile(createDefaultProfile('claude'));
    const ask = {
      id: 'ask',
      type: 'agent' as const,
      config: { agentProfileId: profile.id, prompt: 'Hi', workingDir: '/repo' },
    };
    await backend.saveWorkflow(line('leaf', [ask]));
    await backend.saveWorkflow(
      line('top', [calls('leaf', { forEach: 'a\nb', workflowInputs: {} })]),
    );
    const { runId } = await backend.runWorkflow('top', undefined, {
      maxAgentAttempts: 1,
    });
    const paused = await until(runId, 'paused');
    expect(paused.execution?.usagePause).toMatchObject({
      consumedAttempts: 1,
      limitAttempts: 1,
    });
    await backend.continueUsageRun(runId, paused.execution?.usagePause?.id ?? 0, 2);
    expect((await until(runId, 'succeeded')).execution?.consumedAgentAttempts).toBe(2);
  });

  it('a dry run follows the other workflow without doing anything', async () => {
    await backend.saveWorkflow(line('leaf', [command('say'), gate], topic));
    await backend.saveWorkflow(line('top', [calls('leaf', { forEach: 'a\nb' })]));
    const { runId } = await backend.runWorkflow('top', undefined, { dryRun: true });
    await until(runId, 'succeeded');
    const below = nestedProgress(await last(runId))?.results.map((r) => r.runId ?? '');
    expect(below).toHaveLength(2);
    for (const id of below ?? [])
      expect((await backend.getRun(id))?.execution?.options.dryRun).toBe(true);
  });

  it('refuses a loop when saving and a missing workflow when starting', async () => {
    await backend.saveWorkflow(line('a', [calls('b', { workflowInputs: {} })]));
    await expect(
      backend.saveWorkflow(line('b', [calls('a', { workflowInputs: {} })])),
    ).rejects.toThrow(/never end/);
    await expect(
      backend.saveWorkflow(line('c', [calls('c', { workflowInputs: {} })])),
    ).rejects.toThrow('A workflow cannot run itself.');
    await expect(backend.runWorkflow('a')).rejects.toThrow(/Choose another one/);
    const issues = await backend.validateWorkflow(line('a', [calls('gone')]));
    expect(issues.map((i) => i.code)).toEqual(['nested-workflow-missing']);
  });

  it('a workflow that an open run needs cannot be deleted', async () => {
    await backend.saveWorkflow(line('leaf', [gate]));
    await backend.saveWorkflow(
      line('top', [calls('leaf', { workflowInputs: {} }), command('x')], topic),
    );
    const stored = await backend.listWorkflows();
    expect(workflowsUsing('leaf', stored)).toEqual(['top']);
    const { runId } = await backend.runWorkflow('top', { topic: 't' });
    await until(runId, 'paused');
    const child = await childOf(runId);
    await expect(backend.deleteWorkflow('leaf')).rejects.toThrow(/running or paused/);
    await backend.approveRun(child, true);
    await until(child, 'succeeded');
    await expect(backend.deleteWorkflow('leaf')).rejects.toThrow(/A run of 'top'/);
    await until(runId, 'succeeded');
    expect(await backend.deleteWorkflow('leaf')).toBe(true);
  });

  it('an automation runs only what was approved below', async () => {
    const leaf = line('leaf', [command('say')], topic);
    await backend.saveWorkflow(leaf);
    await backend.saveWorkflow(line('top', [calls('leaf')]));
    const top = (await backend.getWorkflow('top'))?.definition;
    if (top === undefined) throw new Error('not saved');
    const risks = await backend.workflowRisks(top);
    expect(risks).toEqual(['readOnly', 'localWrite']);
    const schedule: Schedule = {
      id: 'nightly',
      name: 'Nightly',
      workflowId: 'top',
      kind: { kind: 'daily', hour: 2, minute: 0 },
      timezone: 'UTC',
      enabled: true,
      trusted: false,
      missedPolicy: 'skip',
    };
    await expect(backend.saveSchedule(schedule)).rejects.toThrow(/explicit trust/);
    const trusted = { ...schedule, trusted: true };
    await expect(backend.saveSchedule(trusted)).rejects.toThrow(/can now also do this/);
    await backend.saveSchedule({ ...trusted, approvedRisks: risks });
    const { runId } = await backend.fireScheduleNow('nightly');
    await until(runId, 'succeeded');

    const push = { ...command('push').config, executable: 'git', args: ['push'] };
    await backend.saveWorkflow({
      ...leaf,
      nodes: leaf.nodes.map((n) => (n.id === 'say' ? { ...n, config: push } : n)),
    });
    await expect(backend.fireScheduleNow('nightly')).rejects.toThrow(
      /can now also do this: Publish, push/,
    );
  });

  it('says so when a list is too long', () => {
    expect(listItems('x\n'.repeat(MAX_NESTED_ITEMS + 1))).toEqual({
      error: `The list has ${String(MAX_NESTED_ITEMS + 1)} items. A step goes through at most ${String(MAX_NESTED_ITEMS)}.`,
    });
  });
});
