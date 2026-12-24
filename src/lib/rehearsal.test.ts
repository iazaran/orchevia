import { beforeEach, describe, expect, it } from 'vitest';
import cases from '../test/rehearsal.json';
import { createDefaultProfile, type AdapterKind } from './agents';
import { __setMockBackendForTests, type Backend } from './backend';
import { rehearsalPlan, rehearsed, shownReason } from './rehearsal';
import { validateRunOptions } from './run-controls';
import { REHEARSAL_NOTE, runReport } from './run-report';
import { importTemplateDocument } from './templates';
import {
  createEmptyWorkflow,
  type NodeConfig,
  type NodeKind,
  type StoredNodeResult,
  type Workflow,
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
  it.each(cases.steps.map((step) => [JSON.stringify(step), step] as const))(
    'matches the engine for %s',
    (_name, step) => {
      const { adapter } = step as { adapter?: AdapterKind };
      expect(
        shownReason(
          {
            id: 'a',
            type: step.type as NodeKind,
            position: { x: 0, y: 0 },
            config: step.config as unknown as NodeConfig,
          },
          adapter === undefined ? undefined : { adapter },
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
    expect(report?.parts[0]?.text).toContain('| `post` | only shown |');
    expect(report?.parts[0]?.text).toContain(REHEARSAL_NOTE);
  });

  it('is not mixed with a dry run', () => {
    const workflow = createEmptyWorkflow('Any');
    expect(() => validateRunOptions(workflow, { rehearsal: true, dryRun: true })).toThrow(
      'not both',
    );
  });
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
