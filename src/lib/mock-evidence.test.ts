import { expect, it } from 'vitest';
import shared from '../test/invoice-step.json';
import { firstLine } from './evidence';
import { simulatedEvidence, simulatedPrivateText } from './mock-evidence';
import {
  createEmptyWorkflow,
  type StoredNodeResult,
  type Workflow,
  type WorkflowNode,
} from './workflow';

const position = { x: 0, y: 0 };
function shop(): Workflow {
  const workflow = createEmptyWorkflow('Check a change');
  workflow.nodes = [
    { id: 'start', type: 'start', position, config: {} },
    { id: 'one', type: 'agent', label: 'First reviewer', position, config: {} },
    { id: 'two', type: 'agent', label: 'Second reviewer', position, config: {} },
    {
      id: 'tests',
      type: 'command',
      label: 'Tests',
      position,
      config: { executable: 'pnpm', args: ['test'] },
    },
    { id: 'yes', type: 'approval', label: 'May this go out?', position, config: {} },
    { id: 'end', type: 'end', position, config: {} },
  ];
  workflow.edges = [
    { id: 'a', source: 'start', target: 'one' },
    { id: 'b', source: 'one', target: 'two' },
    { id: 'c', source: 'two', target: 'tests' },
    { id: 'd', source: 'tests', target: 'yes' },
    { id: 'e', source: 'yes', target: 'end' },
  ];
  return workflow;
}
let id = 0;
const row = (
  nodeId: string,
  status: string,
  stdout = '',
  more: Partial<StoredNodeResult> = {},
): StoredNodeResult => ({
  id: ++id,
  runId: 'r',
  nodeId,
  status,
  stdout,
  stderr: '',
  startedAt: `2026-11-03T09:${String(id).padStart(2, '0')}:00Z`,
  ...more,
});
const look = (
  rows: StoredNodeResult[],
  run: Partial<Parameters<typeof simulatedEvidence>[0]['run']> = {},
): ReturnType<typeof simulatedEvidence> =>
  simulatedEvidence({
    run: {
      id: 'r',
      workflowId: 'w',
      status: 'succeeded',
      startedAt: '2026-11-03T09:00:00Z',
      ...run,
    },
    workflow: shop(),
    rows,
    outside: [],
    feedback: [],
    files: [],
  });

it('shows a disagreement, and a claim beside the tests that ran', () => {
  const found = look([
    row('one', 'succeeded', 'PASS. All tests pass.'),
    row('two', 'succeeded', 'FAIL\nOrders of exactly 100 pay.'),
    row('tests', 'failed', 'Tests  1 failed | 3 passed (4)', { exitCode: 1 }),
    row('tests', 'succeeded', 'Tests  4 passed (4)', { exitCode: 0 }),
    row('yes', 'approved', 'Fine for me'),
  ]);
  const [failed, passed] = found.checks;
  expect(failed).toMatchObject({ outcome: 'failed', superseded: true });
  expect(failed?.repairedAt).toBe(passed?.at);
  expect(found.statements[0]?.claims).toEqual([
    { words: 'All tests pass.', beside: [passed?.key] },
  ]);
  expect(found.disagreements[0]?.sides.map((side) => side.good)).toEqual([true, false]);
  expect(found.decisions).toMatchObject([{ kind: 'approved', words: 'Fine for me' }]);
  expect(firstLine(found)).toBe(
    '1 check ran. The list also has 1 earlier try of one of these checks. 1 check failed at first and passed later. 1 thing is open.',
  );
});

it('never lets a good invoice repair another one', () => {
  const file = (id: string): WorkflowNode => ({
    id,
    type: 'file',
    label: id,
    position,
    config: { file: { action: 'invoice', path: '{{input.file}}' } },
  });
  const flow = createEmptyWorkflow('Invoices');
  flow.nodes.push(file('check'), file('second'));
  const checked = (
    nodeId: string,
    number: string,
    problems: number,
    more: Partial<StoredNodeResult> = {},
  ): StoredNodeResult =>
    row(
      nodeId,
      'succeeded',
      JSON.stringify({
        invoices: [
          {
            file: `/mail/${number}-${String(problems)}.xml`,
            result: problems > 0 ? 'wrong' : 'good',
            supplier: 'Molenbos Print BV',
            number,
          },
        ],
      }),
      {
        structuredJson: JSON.stringify({ invoicesChecked: { summary: 'x', problems } }),
        ...more,
      },
    );
  const counts = (rows: StoredNodeResult[]): [number, number] => {
    const { checks } = simulatedEvidence({
      run: { id: 'r', workflowId: 'w', status: 'running', startedAt: '' },
      workflow: flow,
      rows,
      outside: [],
      feedback: [],
      files: [],
    });
    return [
      checks.filter((one) => one.outcome === 'failed' && one.superseded !== true).length,
      checks.filter((one) => one.repairedAt !== undefined).length,
    ];
  };
  expect(counts([checked('check', '1', 1), checked('second', '2', 0)])).toEqual([1, 0]);
  expect(counts([checked('check', '1', 1), checked('check', '2', 0)])).toEqual([1, 0]);
  expect(counts([checked('check', '1', 1), checked('check', '1', 0)])).toEqual([0, 1]);
  // Another try of the same round repairs it, another round does not.
  const failed = (status: string): StoredNodeResult => row('check', status, '');
  const next = checked('check', '1', 0, { attempt: 2 });
  expect(counts([failed('retrying'), { ...next, id: ++id }])).toEqual([0, 1]);
  expect(counts([failed('failed'), checked('check', '1', 0)])).toEqual([1, 0]);
});

it.each(shared.mended)('knows an invoice by its company and number: $name', (one) => {
  const flow = createEmptyWorkflow('Invoices');
  flow.nodes.push({
    id: 'check',
    type: 'file',
    label: 'Check',
    position,
    config: { file: { action: 'invoice', path: '{{input.file}}' } },
  });
  const seen = (invoice: object, result: string, problems: number): StoredNodeResult =>
    row('check', 'succeeded', JSON.stringify({ invoices: [{ ...invoice, result }] }), {
      structuredJson: JSON.stringify({ invoicesChecked: { summary: 'x', problems } }),
    });
  const { counts } = simulatedEvidence({
    run: { id: 'r', workflowId: 'w', status: 'running', startedAt: '' },
    workflow: flow,
    rows: [seen(one.first, 'wrong', 1), seen(one.later, 'good', 0)],
    outside: [],
    feedback: [],
    files: [],
  });
  expect(counts).toMatchObject({
    failed: one.same ? 0 : 1,
    repaired: one.same ? 1 : 0,
  });
});

it('says that no step did a test that an AI claims', () => {
  const found = look([row('one', 'succeeded', 'PASS. All tests pass.')], {
    status: 'failed',
  });
  expect(found.statements[0]?.claims?.[0]?.beside).toEqual([]);
  expect(found.checks).toMatchObject([{ outcome: 'skipped', skipped: 'notReached' }]);
  expect(found.open.map((one) => one.kind)).toEqual(['checkSkipped', 'claim']);
});

it('never shows a dry run as a result', () => {
  const found = look(
    [row('one', 'succeeded', 'PASS'), row('tests', 'succeeded', '4 passed')],
    { execution: { options: { dryRun: true } } },
  );
  expect(found).toMatchObject({ practice: 'dryRun', statements: [] });
  expect(found.counts).toMatchObject({ ran: 0, skipped: 1 });
});

it('finds private details with a few plain rules', () => {
  const text =
    'Dear Noor, the file is in /home/noor/shop/a.md. Write to sam@example.com or +32 470 12 34 56 with ghp_abcdefgh12345678.';
  expect(simulatedPrivateText(text, [{ kind: 'host', value: 'the file' }])).toEqual([
    { kind: 'person', value: 'Noor' },
    { kind: 'host', value: 'the file' },
    { kind: 'folder', value: '/home/noor/shop' },
    { kind: 'mail', value: 'sam@example.com' },
    { kind: 'phone', value: '+32 470 12 34 56' },
    { kind: 'secret', value: 'ghp_abcdefgh12345678' },
  ]);
});
