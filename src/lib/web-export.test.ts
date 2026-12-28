import { beforeEach, describe, expect, it } from 'vitest';
import shared from '../test/web-export.json';
import { __setMockBackendForTests, type Backend } from './backend';
import { failureHelp } from './failure-help';
import { typedAddress } from './mock-website';
import { STEP_CHOICES } from './step-choices';
import { touchLabel, type TouchNames } from './touch';
import {
  csvText,
  exportProblems,
  readingText,
  readText,
  sourceText,
  websiteStepProblems,
  websiteText,
  type WebsiteColumn,
  type WebsiteExportInfo,
  type WebsiteUse,
} from './web-export';
import { createEmptyWorkflow, type Workflow, type WorkflowNode } from './workflow';
import { decodeDocument, encodeDocument } from './workflow-document';

describe('what is wrong with an export', () => {
  it.each(shared.exports)('$name', ({ problems, columns, ...draft }) => {
    expect(exportProblems({ ...draft, columns: columns as WebsiteColumn[] })).toEqual(
      problems,
    );
  });
  it.each(shared.steps)('in a step: $website.name', ({ website, problems, ...step }) => {
    expect(
      websiteStepProblems(website as WebsiteUse, 'alsoWeb' in step && step.alsoWeb),
    ).toEqual(problems);
  });
});

describe('what was read, as text', () => {
  const reading = {
    columns: ['Order', 'Customer'],
    rows: [
      ['1001', 'Moss, "Ada"'],
      ['1002', '=1+1'],
    ],
    pages: 1,
    notes: [],
  };
  it('is a table that a list step reads, with quotes where they are needed', () => {
    expect(csvText(reading.columns, reading.rows)).toBe(
      'Order,Customer\n1001,"Moss, ""Ada"""\n1002,=1+1',
    );
  });
  it('is data with the columns in their order', () => {
    expect(readingText(reading, 'json')).toBe(
      JSON.stringify(
        [
          { Order: '1001', Customer: 'Moss, "Ada"' },
          { Order: '1002', Customer: '=1+1' },
        ],
        null,
        2,
      ),
    );
  });
  it('never shows the code of a page as the name of a column', () => {
    const named = (source: string): string =>
      sourceText({ source, name: '', kind: 'text', read: true }, 2);
    expect(named('div>span.price')).toBe('Part 3');
    expect(named('#3')).toBe('Column 3, without a name on the page');
    expect(named('Total')).toBe('Total');
  });
  it('is said in a few words', () => {
    expect(readText(1, 1)).toBe('1 row');
    expect(readText(23, 3)).toBe('23 rows from 3 pages');
    expect(websiteText({ exportId: '', name: ' ' })).toBe('Reads a website export');
  });
});

it('takes only addresses that nobody can read along', () => {
  expect(typedAddress(' shop.example.com/orders ')).toBe(
    'https://shop.example.com/orders',
  );
  expect(typedAddress('localhost:4180')).toBe('http://localhost:4180/');
  for (const wrong of [
    'http://shop.example.com',
    'shop',
    'ftp://a.example',
    'https://me:x@a.example',
  ])
    expect(() => typedAddress(wrong), wrong).toThrow();
});

/** Show the made-up shop to the preview, as a person would. */
async function shown(backend: Backend, address: string): Promise<WebsiteExportInfo> {
  await backend.startWebsiteShowing(address, null, false);
  await backend.websiteShowingAction('begin');
  while (((await backend.websiteShowing())?.showing.steps.length ?? 2) < 2);
  await backend.websiteShowingAction('list');
  const preview = (await backend.websiteShowing())?.showing.preview;
  if (preview == null) throw new Error('No list was chosen.');
  return backend.saveWebsiteExport({
    name: `Orders of ${address}`,
    columns: preview.columns.map((column) =>
      column.name === 'Date' ? { ...column, read: false } : column,
    ),
    maxPages: 2,
    maxRows: 1000,
    dropped: [],
  });
}

describe('the preview', () => {
  let backend: Backend;
  beforeEach(() => {
    localStorage.clear();
    backend = __setMockBackendForTests();
  });

  it('shows, saves, reads, renames and deletes an export', async () => {
    const saved = await shown(backend, 'shop.example.com');
    expect(saved).toMatchObject({
      site: 'shop.example.com',
      columns: ['Order', 'Customer', 'Amount'],
      steps: ['Press “Orders”', 'Choose “Open” in “Status”'],
    });
    expect(await backend.websiteShowing()).toBeNull();
    const outcome = await backend.runWebsiteExport(saved.id);
    if (!('reading' in outcome)) throw new Error(outcome.stopped.message);
    expect(outcome.reading.rows).toHaveLength(20);
    expect(outcome.reading.notes[0]).toMatch(/after 2 pages.*The list has more/);
    await backend.renameWebsiteExport(saved.id, 'Orders');
    const [listed] = await backend.listWebsiteExports();
    expect(listed).toMatchObject({ name: 'Orders', last: { rows: 20, pages: 2 } });
    await backend.deleteWebsiteExport(saved.id);
    expect(await backend.listWebsiteExports()).toEqual([]);
  });

  it('does not give two exports one name', async () => {
    const saved = await shown(backend, 'shop.example.com');
    const other = await shown(backend, 'other.example.com');
    await expect(
      backend.renameWebsiteExport(other.id, saved.name.toUpperCase()),
    ).rejects.toThrow(/already an export called/);
  });

  const workflow = (website: { exportId: string; name: string }): Workflow => {
    const step = (id: string, type: WorkflowNode['type'], config = {}): WorkflowNode => ({
      id,
      type,
      label: id,
      position: { x: 0, y: 0 },
      config,
    });
    return {
      ...createEmptyWorkflow('Orders'),
      id: 'orders',
      nodes: [
        step('start', 'start'),
        step('read', 'http', { website }),
        step('end', 'end'),
      ],
      edges: [
        { id: 'a', source: 'start', target: 'read' },
        { id: 'b', source: 'read', target: 'end' },
      ],
    };
  };
  const rowOf = async (
    definition: Workflow,
  ): Promise<{ status: string; text: string }> => {
    await backend.saveWorkflow(definition);
    const { runId } = await backend.runWorkflow(definition.id);
    for (;;) {
      const rows = await backend.getRunResults(runId);
      const row = rows.find((r) => r.nodeId === 'read' && r.status !== 'running');
      if (row !== undefined)
        return { status: row.status, text: `${row.stdout}${row.error ?? ''}` };
      await new Promise((done) => setTimeout(done, 20));
    }
  };

  it('gives the list to the next steps of a workflow', async () => {
    const { id, name } = await shown(backend, 'shop.example.com');
    const row = await rowOf(workflow({ exportId: id, name }));
    expect(row.status).toBe('succeeded');
    expect(row.text.split('\n').slice(0, 2)).toEqual([
      'Order,Customer,Amount',
      '1001,Ada Moss,€ 12.50',
    ]);
  });

  it('stops a workflow when the website wants a sign-in, and says where to go', async () => {
    const { id, name } = await shown(backend, 'signed-out.example.com');
    const definition = workflow({ exportId: id, name });
    const row = await rowOf(definition);
    expect(row.status).toBe('failed');
    expect(row.text).toContain('choose “Sign in again” for “Orders of signed-out');
    const [saved] = await backend.listWebsiteExports();
    expect(saved?.last?.stopped?.why).toBe('signIn');
  });

  it('says before a start that an export is not on this computer', async () => {
    const definition = workflow({ exportId: crypto.randomUUID(), name: 'Invoices' });
    await backend.saveWorkflow(definition);
    await expect(backend.runWorkflow(definition.id)).rejects.toThrow(
      /website export “Invoices” is not saved on this computer/,
    );
  });

  it('signs in again without changing the export', async () => {
    const saved = await shown(backend, 'shop.example.com');
    const showing = await backend.startWebsiteShowing(null, saved.id, true);
    expect(showing).toMatchObject({ onlySignIn: true, id: saved.id });
    await backend.websiteShowingAction('begin');
    expect((await backend.websiteShowing())?.ended).toBe('signedIn');
    expect(await backend.listWebsiteExports()).toEqual([saved]);
  });
});

describe('around the step', () => {
  const step: WorkflowNode = {
    id: 'read',
    type: 'http',
    label: 'Orders',
    position: { x: 0, y: 0 },
    config: { website: { exportId: 'x', name: 'Open orders', shape: 'json' } },
  };

  it('is offered as a website where people sign in', () => {
    const choice = STEP_CHOICES.find((one) => one.id === 'website');
    expect(choice).toMatchObject({ kind: 'http', group: 'get' });
    expect(choice?.title).toBe('From a website where I sign in');
  });

  it('stays in a workflow file', () => {
    const workflow = { ...createEmptyWorkflow('A'), nodes: [step], edges: [] };
    const again = decodeDocument(encodeDocument(workflow, []).json, [], {});
    expect(again.nodes[0]?.config).toEqual(step.config);
  });

  it('is explained by its name', () => {
    const names = { profiles: [], lookup: () => undefined } as unknown as TouchNames;
    expect(
      JSON.stringify(touchLabel({ ...createEmptyWorkflow('A'), nodes: [step] }, names)),
    ).toContain('Open orders');
  });

  it('leads to the page with websites when it fails', () => {
    const row = {
      id: 1,
      runId: 'r',
      nodeId: 'read',
      status: 'failed' as const,
      stdout: '',
      stderr: '',
      error:
        'The website asks you to sign in again. Open Settings, Websites, and choose “Sign in again” for “Open orders”.',
    };
    const help = failureHelp(
      { row: row as never, reason: undefined },
      step,
      undefined,
      null,
    );
    expect(help.title).toBe('The website asks you to sign in again.');
    expect(help.open?.view).toBe('websites');
    expect(help.outside).toBe(true);
  });
});
