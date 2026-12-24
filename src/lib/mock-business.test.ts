import { beforeEach, describe, expect, it, vi } from 'vitest';
import { __setMockBackendForTests, type Backend } from './backend';
import type { OutsideAction } from './actions';
import type { AppAction, NewAppConnection } from './business-apps';
import { exactIn } from './exact';
import { conditionValues } from './plain-condition';
import { rememberTry, sampleValues, stepValues } from './step-values';
import {
  createEmptyWorkflow,
  type StoredNodeResult,
  type Workflow,
  type WorkflowNode,
} from './workflow';

// The preview behaves as `crates/core/src/business_engine_tests.rs` says of
// the app itself. All data is invented.
type Step = Pick<WorkflowNode, 'id' | 'type' | 'config'>;

function chain(...steps: Step[]): Workflow {
  const workflow = createEmptyWorkflow('Apps');
  const [start, end] = ['start', 'end'].map((type) =>
    workflow.nodes.find((node) => node.type === type),
  );
  if (!start || !end) throw new Error('A new workflow has both.');
  const position = { x: 0, y: 0 };
  workflow.nodes = [start, ...steps.map((one) => ({ ...one, position })), end];
  workflow.edges = workflow.nodes.slice(1).map((node, i) => ({
    id: `e${String(i)}`,
    source: workflow.nodes[i]?.id ?? '',
    target: node.id,
  }));
  return workflow;
}

const inApp = (
  id: string,
  app: string,
  action: string,
  fields: Record<string, string>,
  account = 'Shop',
): Step => ({
  id,
  type: 'http',
  config: { appAction: { app, action, account, fields } },
});

const shop = (more: Partial<NewAppConnection> = {}): NewAppConnection => ({
  app: 'pennylane',
  name: 'Shop',
  settings: {},
  key: 'made-up-key',
  ...more,
});

let backend: Backend;
beforeEach(() => {
  localStorage.clear();
  backend = __setMockBackendForTests();
});

async function run(
  workflow: Workflow,
  status = 'succeeded',
  options = {},
): Promise<{ id: string; rows: StoredNodeResult[] }> {
  const saved = await backend.saveWorkflow(workflow);
  const { runId } = await backend.runWorkflow(saved.id, {}, options);
  await vi.waitFor(async () =>
    expect((await backend.getRun(runId))?.status).toBe(status),
  );
  return { id: runId, rows: await backend.getRunResults(runId) };
}
const out = (rows: StoredNodeResult[], id: string): string =>
  rows.filter((row) => row.nodeId === id).at(-1)?.stdout ?? '';

/** The line of the change in the app. */
const changed = async (runId: string): Promise<OutsideAction | undefined> =>
  (await backend.listOutsideActions({ runId })).find((one) => one.nodeId === 'make');

const invoice = inApp('make', 'pennylane', 'create-invoice-draft', {
  customer: '4201',
  date: '2026-12-24',
  due: '2027-01-23',
  lines: '[{"description":"Bread","price":"90","vat":"20 %"}]',
});

describe('business apps in the preview', () => {
  it('keeps connections without their key and says what is wrong', async () => {
    await expect(backend.saveAppConnection(shop({ key: null }))).rejects.toThrow(
      'Paste the API token.',
    );
    await expect(backend.saveAppConnection(shop({ key: 'wrong' }))).rejects.toThrow(
      'Pennylane does not accept this API token. Check that you copied all of it',
    );
    expect(await backend.listAppConnections()).toEqual([]);
    const { connection, companies } = await backend.saveAppConnection(shop());
    expect(companies).toEqual([]);
    expect(connection.company?.name).toBe('Sample Company');
    expect(JSON.stringify(await backend.listAppConnections())).not.toContain('made-up');
    await backend.removeAppConnection('pennylane', 'shop');
    expect(await backend.listAppConnections()).toEqual([]);
  });

  it('asks which company when a key opens several', async () => {
    const saved = await backend.saveAppConnection(shop({ app: 'moneybird' }));
    expect(saved.connection.company).toBeUndefined();
    expect(saved.companies).toHaveLength(2);
    const action: AppAction = {
      app: 'moneybird',
      action: 'find-contact',
      account: 'Shop',
      fields: { search: 'Bakery' },
    };
    await expect(backend.tryAppAction(action, {})).rejects.toThrow('Choose the company');
    await backend.chooseAppCompany('moneybird', 'Shop', '902');
    expect((await backend.tryAppAction(action, {})).count).toBeGreaterThan(0);
  });

  it('gives a list to a list step, and one thing by name', async () => {
    await backend.saveAppConnection(shop());
    const { rows } = await run(
      chain(
        inApp('find', 'pennylane', 'find-customer', { name: 'Bakery', most: '1' }),
        {
          id: 'sorted',
          type: 'data',
          config: {
            data: {
              source: '{{node.find.output}}',
              changes: [{ op: 'first', count: 1 }],
            },
          },
        },
        {
          id: 'tell',
          type: 'message',
          config: { message: '{{node.find.count}}: {{node.find.name}} {{node.find.id}}' },
        },
      ),
    );
    expect(JSON.parse(out(rows, 'sorted'))).toHaveLength(1);
    expect(out(rows, 'tell')).toBe('1: Bakery 4201');
  });

  it('writes a change into the record, and a rehearsal only shows it', async () => {
    await backend.saveAppConnection(shop());
    const workflow = chain(invoice, {
      id: 'tell',
      type: 'message',
      config: { message: 'Draft {{node.make.id}}' },
    });
    const shown = await run(workflow, 'succeeded', { rehearsal: true });
    expect(shown.rows.find((row) => row.nodeId === 'make')?.structuredJson).toContain(
      'Create a draft invoice in Pennylane, with the connection “Shop”',
    );
    expect(await backend.listOutsideActions({ runId: shown.id })).toEqual([]);
    const done = await run(workflow);
    expect(out(done.rows, 'tell')).toBe('Draft 4201');
    const line = await changed(done.id);
    expect(line).toMatchObject({
      kind: 'web',
      target: 'Pennylane, Sample Company',
      account: 'the connection “Shop”',
      externalId: '4201',
    });
    expect(line?.content).toContain('Line 1, VAT: 20 % (France)');
  });

  it('shows the app, the company and every field before a yes', async () => {
    await backend.saveAppConnection(shop());
    const { id, rows } = await run(
      chain({ id: 'ask', type: 'approval', config: { exact: true } }, invoice),
      'paused',
    );
    const row = rows.at(-1);
    const exact = exactIn(row);
    const [action] = exact?.actions ?? [];
    expect(action).toMatchObject({
      does: 'Create a draft invoice in Pennylane',
      target: 'Pennylane, Sample Company',
      account: 'the connection “Shop”',
    });
    const name = 'Line 1, Price without tax, for one, in EUR';
    expect(action?.fields).toContainEqual({ name, value: '90' });
    const decide = (value: string): Promise<unknown> =>
      backend.approveRun(id, true, undefined, row?.id ?? 0, {
        seen: exact?.seen ?? '',
        edits: [{ nodeId: 'make', fields: [{ name, value }] }],
      });
    await expect(decide('ninety')).rejects.toThrow('is not an amount');
    await decide('95.50');
    await vi.waitFor(async () =>
      expect((await backend.getRun(id))?.status).toBe('succeeded'),
    );
    const line = await changed(id);
    expect(line?.content).toContain(`${name}: 95.50`);
  });

  it('does not start without a connection, and asks Microsoft for more once', async () => {
    const workflow = chain(
      inApp(
        'rows',
        'excel',
        'read-rows',
        { file: 'a.xlsx', table: 'T' },
        'ada@example.com',
      ),
    );
    const saved = await backend.saveWorkflow(workflow);
    await expect(backend.runWorkflow(saved.id, {})).rejects.toThrow(
      'is not on this computer',
    );
    await backend.beginOutlookSignIn();
    const account = await backend.finishOutlookSignIn();
    await expect(backend.runWorkflow(saved.id, {})).rejects.toThrow(
      'Sign in to allow it',
    );
    await backend.beginOutlookSignIn(account?.id, ['Files.ReadWrite']);
    expect((await backend.finishOutlookSignIn())?.more).toEqual(['Files.ReadWrite']);
    const { rows } = await run(workflow);
    expect(JSON.parse(out(rows, 'rows'))).toHaveLength(2);
  }, 10_000);

  it('offers what an app gives by its name', async () => {
    const workflow = chain(
      {
        ...inApp('find', 'pennylane', 'find-customer', { name: 'B' }),
        label: 'Look',
      } as Step,
      { id: 'tell', type: 'message', config: { message: '' } },
    );
    expect(stepValues(workflow, 'tell')).toContainEqual({
      value: '{{node.find.email}}',
      label: 'Email, when it is one: Look',
    });
    const all = conditionValues(workflow, 'tell').flatMap((group) => group.values);
    expect(all).toContainEqual({
      value: 'node.find.count',
      label: 'How many it found, from “Look”',
    });
    rememberTry(workflow.id, 'find', '[]', { count: 0, text: '' });
    expect(await sampleValues(workflow)).toMatchObject({
      'node.find.output': '[]',
      'node.find.count': '0',
    });
  });
});
