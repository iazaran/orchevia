import { beforeEach, describe, expect, it, vi } from 'vitest';
import cases from '../test/rehearsal.json';
import { createDefaultProfile, type AdapterKind } from './agents';
import type { AiConnection } from './ai-services';
import { __setMockBackendForTests, type Backend } from './backend';
import {
  addressActs,
  changedSince,
  commandOnlyReads,
  heldBack,
  keepMark,
  namesOf,
  rehearsalPlan,
  rehearsed,
  shownReason,
  shownSteps,
  wayOn,
} from './rehearsal';
import { validateRunOptions } from './run-controls';
import { REHEARSAL_NOTE, runReport } from './run-report';
import { importTemplateDocument } from './templates';
import { decodeDocument } from './workflow-document';
import {
  createEmptyWorkflow,
  type NodeConfig,
  type NodeKind,
  type StoredNodeResult,
  type StoredWorkflow,
  type Workflow,
  type WorkflowNode,
} from './workflow';

type Step = [id: string, type: NodeKind, config: NodeConfig];

/** The steps one after the other, between Start and End. */
function chain(name: string, steps: Step[]): Workflow {
  const workflow = createEmptyWorkflow(name);
  const position = { x: 0, y: 0 };
  const start = workflow.nodes.find((n) => n.type === 'start');
  if (!start) throw new Error('A new workflow has a start.');
  workflow.nodes = [
    start,
    ...steps.map(([id, type, config]) => ({ id, type, position, config })),
    { id: 'finish', type: 'end', position, config: {} },
  ];
  workflow.edges = workflow.nodes.slice(1).map((node, i) => ({
    id: `e${String(i)}`,
    source: workflow.nodes[i]?.id ?? '',
    target: node.id,
  }));
  return workflow;
}

describe('what a rehearsal only shows', () => {
  it.each(cases.names.map((one) => [JSON.stringify(one.config), one] as const))(
    'knows the names that %s gives',
    (_name, { type, config, names }) => {
      const node = { id: 'step', type, config, position: { x: 0, y: 0 } };
      expect(namesOf(node as WorkflowNode)).toEqual(names);
    },
  );

  it.each(cases.branches.map((one) => [one.name, one] as const))(
    '%s',
    async (_name, { branch, gitOp, what }) => {
      const backend = __setMockBackendForTests();
      const workflow = chain('Branches', [['git', 'git', { gitOp } as NodeConfig]]);
      workflow.defaults = {
        repoDir: '/work',
        ...(branch !== undefined && { branch }),
      };
      await backend.saveWorkflow(workflow);
      const { runId } = await backend.runWorkflow(workflow.id, {}, { rehearsal: true });
      await vi.waitFor(async () => {
        const rows = await backend.getRunResults(runId);
        const row = rows.find(({ nodeId }) => nodeId === 'git');
        expect(row && rehearsed(row)?.what).toBe(what);
      });
    },
  );

  it.each(cases.steps.map((step) => [JSON.stringify(step), step] as const))(
    'matches the engine for %s',
    (_name, step) => {
      const { adapter, executable, connection } = step as {
        adapter?: AdapterKind;
        executable?: string;
        connection?: AiConnection;
      };
      expect(
        shownReason(
          {
            id: 'a',
            type: step.type as NodeKind,
            position: { x: 0, y: 0 },
            config: step.config as unknown as NodeConfig,
          },
          adapter === undefined
            ? undefined
            : {
                adapter,
                ...(executable !== undefined && { executable }),
                ...(connection !== undefined && { connection }),
              },
        ),
      ).toBe(step.shown);
    },
  );

  it('is listed for the workflow and the ones it runs, with the mark of the person', () => {
    const below = chain('Tell them', [['tell', 'message', { message: 'Hi' }]]);
    const top = chain('Top', [
      ['look', 'command', { executable: './look.sh', onlyReads: true }],
      ['ask', 'agent', { agentProfileId: 'p' }],
      ['run', 'workflow', { workflowId: below.id }],
    ]);
    const plan = rehearsalPlan(top, (id) => (id === below.id ? below : undefined), [
      { ...createDefaultProfile('gemini'), id: 'p' },
    ]);
    expect(plan.map(({ label, shown, marked }) => [label, shown, marked])).toEqual([
      ['look', undefined, true],
      ['ask', 'program', undefined],
      ['Tell them: tell', 'sends', undefined],
    ]);
  });
});

/** A workflow of the shared cases. */
const drawn = (shape: { nodes: unknown; edges: unknown }): Workflow => ({
  ...createEmptyWorkflow('W'),
  nodes: shape.nodes as Workflow['nodes'],
  edges: shape.edges as Workflow['edges'],
});

describe('the same rules as in the engine', () => {
  it.each(cases.commands)('for the command %s %j', (executable, args, reads) => {
    expect(commandOnlyReads(executable as string, args as string[])).toBe(reads);
  });

  it.each(cases.addresses)('for the address %s', (address, acts) => {
    expect(addressActs(address as string)).toBe(acts);
  });

  it.each(cases.plans)('for what follows from a step that is only shown', (plan) => {
    expect(Object.fromEntries(shownSteps(drawn(plan), []))).toEqual(plan.shown);
  });

  it.each(cases.ways)('for the way at a condition nobody can answer', (shape) => {
    expect(wayOn(drawn(shape), 'c')).toBe(shape.way);
  });
});

describe.each(['onlyReads', 'staysLocal'] as const)('the mark %s of a step', (name) => {
  const marked = { executable: 'x', args: ['a'], [name]: true };

  it('goes when the step does something else, and stays when it does not', () => {
    expect(keepMark(marked, { ...marked, timeoutSecs: 5 })).toHaveProperty(name);
    expect(keepMark(marked, { ...marked, args: ['a'] })).toHaveProperty(name);
    expect(keepMark(marked, { ...marked, args: ['b'] })).toEqual({
      executable: 'x',
      args: ['b'],
    });
    // Ticking it is no change of the step.
    expect(keepMark({ executable: 'x', args: ['a'] }, marked)).toBe(marked);
  });

  it('stays in a file only for a step that is still the same', () => {
    const known = chain('W', [['a', 'command', marked]]);
    const mark = (workflow: Workflow): unknown =>
      workflow.nodes.find((n) => n.id === 'a')?.config[name];
    const file = JSON.stringify(known);
    expect(mark(decodeDocument(file, [], {}, known))).toBe(true);
    expect(mark(decodeDocument(file, [], {}))).toBeUndefined();
    const other = file.replace('"executable":"x"', '"executable":"rm"');
    expect(mark(decodeDocument(other, [], {}, known))).toBeUndefined();
  });
});

it('a rehearsal of an older version of a workflow is noticed', () => {
  const below = chain('Below', [['tell', 'message', { message: 'Hi' }]]);
  const top = chain('Top', [['run', 'workflow', { workflowId: below.id }]]);
  const saved = (definition: Workflow, updatedAt: string): StoredWorkflow => ({
    id: definition.id,
    name: definition.name,
    definition,
    createdAt: '2026-12-01T00:00:00Z',
    updatedAt,
  });
  const run = { workflowId: top.id, startedAt: '2026-12-02T00:00:00Z' };
  const old = '2026-12-01T00:00:00Z';
  const later = '2026-12-02T00:00:01Z';
  expect(changedSince(run, [saved(top, old), saved(below, old)])).toBe(false);
  expect(changedSince(run, [saved(top, later), saved(below, old)])).toBe(true);
  expect(changedSince(run, [saved(top, old), saved(below, later)])).toBe(true);
});

describe('a rehearsal in the preview', () => {
  let backend: Backend;
  beforeEach(() => {
    localStorage.clear();
    backend = __setMockBackendForTests();
  });

  const rehearse = async (workflow: Workflow): Promise<StoredNodeResult[]> => {
    await backend.saveWorkflow(workflow);
    const { runId } = await backend.runWorkflow(workflow.id, {}, { rehearsal: true });
    await expect
      .poll(async () => (await backend.getRun(runId))?.status, { timeout: 4000 })
      .toBe('succeeded');
    return backend.getRunResults(runId);
  };

  it('reads for real, and sends, waits and asks for nothing', async () => {
    const before = (await backend.listNotifications()).length;
    const rows = await rehearse(
      chain('News', [
        ['read', 'http', { http: { method: 'get', url: 'https://a.example/feed' } }],
        ['wait', 'wait', { waitSecs: 3600 }],
        ['ok', 'approval', { message: 'Send it?' }],
        ['tell', 'message', { subject: 'News', message: 'Today: {{node.read.output}}' }],
      ]),
    );
    const about = (id: string): ReturnType<typeof rehearsed> => {
      const row = rows.find((r) => r.nodeId === id);
      if (!row) throw new Error(`No result of ${id}.`);
      return rehearsed(row);
    };
    expect(about('read')).toBeNull();
    expect(about('wait')).toMatchObject({ reason: 'waits', what: 'Wait 1 hour' });
    expect(about('ok')).toMatchObject({ reason: 'asks', text: 'Send it?' });
    expect(about('tell')?.what).toContain('Send “News” to your Inbox');
    expect(about('tell')?.text).toContain('Today: [');
    expect(await backend.listNotifications()).toHaveLength(before);
  });

  it('shows a step that needs an answer nobody knows, and gives no such answer as its result', async () => {
    const workflow = chain('Post', [
      ['post', 'http', { http: { method: 'post', url: 'https://a.example/items' } }],
      ['look', 'http', { http: { url: 'https://a.example/{{node.post.output}}' } }],
    ]);
    const rows = await rehearse(workflow);
    expect(
      rows.flatMap((row) => {
        const about = rehearsed(row);
        return about === null ? [] : [[row.nodeId, about.reason, about.unknown]];
      }),
    ).toEqual([
      ['post', 'sends', true],
      ['look', 'depends', true],
    ]);
    const report = runReport(workflow, rows, { succeeded: true, note: REHEARSAL_NOTE });
    expect(report?.row).toBeUndefined();
    expect(report?.parts[0]?.text).toContain('| `Web page or service` | only shown |');
    expect(report?.parts[0]?.text).toContain(REHEARSAL_NOTE);
  });

  it('notices values that turn reading into something else', async () => {
    const workflow = chain('Look', [
      ['log', 'command', { executable: 'git', args: ['log', '{{input.option}}'] }],
      ['look', 'http', { http: { url: 'https://a.example/{{input.what}}' } }],
    ]);
    workflow.inputs = [
      { name: 'option', default: '--output=x' },
      { name: 'what', default: 'sendMessage' },
    ];
    const rows = await rehearse(workflow);
    const reason = (id: string): unknown =>
      rows.flatMap((row) => (row.nodeId === id ? [rehearsed(row)?.reason] : []))[0];
    expect(reason('log')).toBe('changes');
    expect(reason('look')).toBe('sends');
  });

  it('knows what the workflows below did not do', async () => {
    const below = chain('Below', [
      ['post', 'http', { http: { method: 'post', url: 'https://a.example/items' } }],
    ]);
    await backend.saveWorkflow(below);
    const rows = await rehearse(
      chain('Top', [
        ['call', 'workflow', { workflowId: below.id }],
        ['use', 'command', { executable: 'echo', args: ['{{node.call}}'] }],
      ]),
    );
    expect(heldBack(rows)).toBe(2);
    const use = rows.find((row) => row.nodeId === 'use');
    expect(use && rehearsed(use)?.reason).toBe('depends');
  });

  it('is not mixed with a dry run', () => {
    const workflow = createEmptyWorkflow('Any');
    expect(() => validateRunOptions(workflow, { rehearsal: true, dryRun: true })).toThrow(
      'not both',
    );
  });
});

it('nobody says for an action of an app that it only reads', () => {
  const step = (action: string, onlyReads?: true): Workflow =>
    chain('App', [
      [
        'app',
        'http',
        {
          appAction: { app: 'odoo', action, account: 'Shop', fields: {} },
          ...(onlyReads && { onlyReads }),
        },
      ],
      ['tidy', 'command', { executable: 'rm', args: ['x'] }],
    ]);
  const [make, tidy] = rehearsalPlan(
    step('create-invoice-draft', true),
    () => undefined,
    [],
  );
  expect(make).toMatchObject({ shown: 'changes' });
  expect(make).not.toHaveProperty('markable');
  expect(tidy).toMatchObject({ shown: 'changes', markable: true });
  const [list] = rehearsalPlan(step('list-orders'), () => undefined, []);
  expect(list).not.toHaveProperty('shown');
});

it('a workflow of somebody else does not say which steps only read', () => {
  const shared = chain('Shared', [
    ['wipe', 'command', { executable: 'rm', args: ['-r', 'x'], onlyReads: true }],
  ]);
  const { workflow } = importTemplateDocument(JSON.stringify(shared), []);
  expect(workflow.nodes.find((n) => n.id === 'wipe')?.config).toEqual({
    executable: 'rm',
    args: ['-r', 'x'],
  });
});
