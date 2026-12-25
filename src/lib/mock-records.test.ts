import { beforeEach, describe, expect, it, vi } from 'vitest';
import { __setMockBackendForTests, type Backend } from './backend';
import { exactIn } from './exact';
import type { FileChange } from './file-changes';
import type { RecordDecision, RecordDo, RecordEntry } from './record-review';
import type { Typed } from './records';
import { createEmptyWorkflow, type StoredWorkflow, type Workflow } from './workflow';

// The same cases as `crates/core/src/records_engine_tests.rs`. All data is invented.
const PLACE = '/work/Invoices.csv';
const HEAD = 'Source,Supplier,Number,Currency,Amount,Date';
const SIX = `I read six mails:
\`\`\`json
[
 {"source": "harbor-7.pdf", "supplier": "Blue Harbor", "number": "INV-7", "amount": "EUR 120.00", "date": "2026-12-10"},
 {"source": "Fwd harbor.pdf", "supplier": "Blue Harbor", "number": "INV-7", "amount": "EUR 120.00", "date": "2026-12-10"},
 {"source": "pine-7.pdf", "supplier": "Pine Studio", "number": "INV-7", "amount": "EUR 120.00", "date": "2026-12-10"},
 {"source": "harbor-8.pdf", "supplier": "Blue Harbor", "number": "INV-8", "currency": "EUR", "amount": "", "date": "2026-12-11"},
 {"source": "pine-9.pdf", "supplier": "Pine Studio", "number": "INV-9", "amount": "EUR 1.250,50", "date": "2026-12-12"},
 {"source": "harbor-7b.pdf", "supplier": "Blue Harbor", "number": "INV-7", "amount": "EUR 135.00", "date": "2026-12-10", "note": "revised"}
]
\`\`\``;
const THREE = `harbor-7.pdf,Blue Harbor,INV-7,EUR,120.00,2026-12-10
pine-7.pdf,Pine Studio,INV-7,EUR,120.00,2026-12-10
pine-9.pdf,Pine Studio,INV-9,EUR,1250.50,2026-12-12
`;

function records(asks = false): Workflow {
  const workflow = createEmptyWorkflow('Invoices');
  const [start, end] = ['start', 'end'].map((type) =>
    workflow.nodes.find((node) => node.type === type),
  );
  if (!start || !end) throw new Error('A new workflow has both.');
  const position = { x: 0, y: 0 };
  workflow.inputs = [{ name: 'list' }];
  workflow.nodes = [
    start,
    ...(asks
      ? [{ id: 'ask', type: 'approval' as const, position, config: { exact: true } }]
      : []),
    {
      id: 'keep',
      type: 'file',
      label: 'Keep the invoices',
      position,
      config: {
        file: {
          action: 'record',
          path: PLACE,
          text: '{{input.list}}',
          records: {
            fields: [
              { name: 'Source', type: 'source' },
              { name: 'Supplier', type: 'text', key: true },
              { name: 'Number', type: 'text', key: true },
              { name: 'Currency', type: 'currency', required: true },
              { name: 'Amount', type: 'amount', required: true },
              { name: 'Date', type: 'date', required: true },
            ],
          },
        },
      },
    },
    {
      id: 'tell',
      type: 'message',
      position,
      config: { message: '{{node.keep.summary}} ({{node.keep.toReview}})' },
    },
    end,
  ];
  workflow.edges = workflow.nodes.slice(1).map((node, i) => ({
    id: `e${String(i)}`,
    source: workflow.nodes[i]?.id ?? '',
    target: node.id,
  }));
  return workflow;
}

let backend: Backend;
let saved: StoredWorkflow;
beforeEach(async () => {
  localStorage.clear();
  backend = __setMockBackendForTests();
  saved = await backend.saveWorkflow(records());
});

async function run(list: string, status = 'succeeded', options = {}): Promise<string> {
  const { runId } = await backend.runWorkflow(saved.id, { list }, options);
  await vi.waitFor(async () =>
    expect((await backend.getRun(runId))?.status).toBe(status),
  );
  return runId;
}

const out = async (runId: string, node = 'keep'): Promise<string> =>
  (await backend.getRunResults(runId)).find((row) => row.nodeId === node)?.stdout ?? '';

/** The table as the newest run that wrote it left it. */
async function table(...runs: string[]): Promise<string> {
  const texts = await Promise.all(
    runs.map((id) => backend.readRunFile(id, PLACE).catch(() => null)),
  );
  const last = texts.filter((one) => one !== null).at(-1);
  return (last?.text ?? '').replace(/^\uFEFF/, '');
}

async function entry(source: string): Promise<RecordEntry> {
  const { entries } = await backend.reviewRecords(PLACE);
  const found = entries.find((one) => one.came.some(({ text }) => text === source));
  if (found === undefined) throw new Error(`${source} does not wait`);
  return found;
}

const decision = (
  one: RecordEntry,
  act: RecordDo,
  values: Typed = {},
): RecordDecision => ({
  id: one.id,
  revision: one.revision,
  do: act,
  values,
  seen: one.seen,
});

describe('records in a table, in the preview', () => {
  it('writes what is new, once, and lets the person look at the rest', async () => {
    const id = await run(SIX);
    expect(await table(id)).toBe(`${HEAD}\n${THREE}`);
    const result = JSON.parse(await out(id)) as Record<string, unknown>;
    expect(result.summary).toBe('3 added, 1 was already there, 2 need a look.');
    expect(result.records).toHaveLength(3);
    // Later steps get the sentence and the numbers.
    expect(await out(id, 'tell')).toBe(
      '3 added, 1 was already there, 2 need a look. (2)',
    );
    expect(await backend.listWaitingRecords()).toEqual([
      expect.objectContaining({ place: PLACE, name: 'Invoices.csv', count: 2 }),
    ]);
    const [note] = (await backend.listNotifications()).filter(
      ({ kind }) => kind === 'records',
    );
    expect(note?.title).toBe('2 entries for “Invoices.csv” need a look');
    expect(
      (await backend.listOutsideActions({ runId: id })).map((one) => one.kind),
    ).toEqual(['file', 'file', 'file']);
    const missing = await entry('harbor-8.pdf');
    expect(missing).toMatchObject({ outcome: 'incomplete', can: ['skip'] });
    const revised = await entry('harbor-7b.pdf');
    expect(revised).toMatchObject({
      outcome: 'revised',
      can: ['replace', 'keep'],
      differences: [{ field: 'Amount', old: '120.00', new: '135.00' }],
      oldRow: 'harbor-7.pdf,Blue Harbor,INV-7,EUR,120.00,2026-12-10',
    });
    // The same mails once more change nothing.
    const again = await run(SIX);
    expect(await out(again)).toContain(
      '"summary": "4 were already there, 2 need a look."',
    );
    expect((await backend.reviewRecords(PLACE)).entries).toHaveLength(2);
  });

  // As in the core (`a_vat_number_is_one_decision_however_it_is_written`).
  it('knows a VAT number that is a key however it is written', async () => {
    const workflow = records();
    const file = workflow.nodes.find(({ id }) => id === 'keep')?.config.file;
    if (file?.records === undefined) throw new Error('It keeps records.');
    file.records.fields = [
      { name: 'Supplier VAT', type: 'text', key: true },
      { name: 'Number', type: 'text', key: true },
      { name: 'Amount', type: 'amount', required: true },
    ];
    saved = await backend.saveWorkflow(workflow);
    const list = (vat: string, number: string, amount: string): string =>
      JSON.stringify([{ 'Supplier VAT': vat, Number: number, Amount: amount }]);
    const summary = async (text: string): Promise<unknown> =>
      (JSON.parse(await out(await run(text))) as Record<string, unknown>).summary;
    const first = await run(list('BE0777712346', '7', '120.00'));
    expect(await summary(list('BE 0777.712.346', '7', '120.00'))).toBe(
      '1 was already there.',
    );
    expect(await table(first)).toBe(
      'Supplier VAT,Number,Amount\nBE0777712346,7,120.00\n',
    );
    // The decision of the person is about the same entry, too.
    expect(await summary(list('BE0777712346', '8', ''))).toBe('1 needs a look.');
    const { entries } = await backend.reviewRecords(PLACE);
    await backend.decideRecords([decision(entries[0]!, 'skip')]);
    expect(await summary(list('be 0777-712-346', '8', ''))).toBe(
      '1 left out as you decided before.',
    );
    expect(await summary(list('BE0777712346', 'A-1', ''))).toBe('1 needs a look.');
    expect(await summary(list('BE0777712346', 'A1', ''))).toBe('1 needs a look.');
  });

  it('shows what a correction does before it is saved, and one of two devices wins', async () => {
    const id = await run(SIX);
    const missing = await entry('harbor-8.pdf');
    const values = { Number: 'INV-9', Supplier: 'Pine Studio', Amount: '1250.50' };
    const copy = await backend.checkRecord(missing.id, { ...values, Date: '2026-12-12' });
    expect(copy.entry).toMatchObject({ outcome: 'duplicate', can: ['keep', 'save'] });
    const typed = { Amount: '99,50' };
    const { entry: good } = await backend.checkRecord(missing.id, typed);
    expect(good).toMatchObject({ outcome: 'ready', can: ['add', 'skip'] });
    // Without the row that the person saw, nothing is written.
    const blind = { ...decision(missing, 'add', typed) };
    expect((await backend.decideRecords([blind]))[0]?.problem).toContain(
      'Look at it again',
    );
    expect(await backend.decideRecords([decision(good, 'add', typed)])).toEqual([
      { id: good.id },
    ]);
    expect((await backend.decideRecords([decision(good, 'skip')]))[0]?.problem).toBe(
      'Somebody decided about this entry already: it is in the table.',
    );
    expect(await table(id)).toBe(
      `${HEAD}\n${THREE}harbor-8.pdf,Blue Harbor,INV-8,EUR,99.50,2026-12-11\n`,
    );
    // It is remembered after the page was loaded again.
    backend = __setMockBackendForTests();
    const revised = await entry('harbor-7b.pdf');
    expect(await backend.decideRecords([decision(revised, 'replace')])).toEqual([
      { id: revised.id },
    ]);
    expect(await table(id)).toContain(
      'harbor-7b.pdf,Blue Harbor,INV-7,EUR,135.00,2026-12-10',
    );
    const { entries, settled } = await backend.reviewRecords(PLACE);
    expect(entries).toEqual([]);
    expect(settled.map(({ state }) => state)).toEqual(['replaced', 'added']);
    expect(await backend.listWaitingRecords()).toEqual([]);
  });

  it('remembers what was left out until the person takes it back', async () => {
    await run(SIX);
    const revised = await entry('harbor-7b.pdf');
    await backend.decideRecords([decision(revised, 'keep')]);
    const again = await run(SIX);
    expect(await out(again)).toContain('1 left out as you decided before');
    const [kept] = (await backend.reviewRecords(PLACE)).settled;
    if (kept === undefined) throw new Error('It is settled.');
    await backend.decideRecords([
      { id: kept.id, revision: kept.revision, do: 'reopen', seen: '' },
    ]);
    expect((await entry('harbor-7b.pdf')).outcome).toBe('revised');
  });

  it('asks about a number whose digits were decided about as a text', async () => {
    const list = (amount: string): string =>
      `[{"source": "a.pdf", "supplier": "A", "number": "1", "currency": "EUR", "amount": ${amount}, "date": "2026-12-10"}]`;
    await run(list('"1.250"'));
    await backend.decideRecords([decision(await entry('a.pdf'), 'skip')]);
    expect(await out(await run(list('"1.250"')))).toContain(
      '1 left out as you decided before.',
    );
    expect(await out(await run(list('1.250')))).toContain('1 needs a look.');
  });

  it('takes no rows of another run away with a table that goes back', async () => {
    const list = (number: string): string =>
      `[{"source": "${number}.pdf", "supplier": "A", "number": "${number}", "currency": "EUR", "amount": "5", "date": "2026-12-10"}]`;
    const [first, second] = [await run(list('1')), await run(list('2'))];
    const files = async (id: string): Promise<FileChange[]> =>
      (await backend.runChanges(id)).files;
    const back = async (id: string): Promise<string[]> => {
      const { problems } = await backend.putFilesBack(id, await files(id), false);
      return problems.map(({ problem }) => problem);
    };
    const [table] = await files(first);
    expect(table?.state).toBe('later');
    expect(table?.other).toMatchObject({ runId: second, isLater: true });
    expect(await back(first)).toEqual([
      'Another run changed it after this one, and that would be lost. Undo that run first.',
    ]);
    expect(await back(second)).toEqual([]);
    expect((await files(first))[0]).not.toHaveProperty('other');
    expect(await back(first)).toEqual([]);
  });

  it('takes none of the rows away that two runs added in turns', async () => {
    const one = (number: string): string =>
      `[{"source": "${number}.pdf", "supplier": "A", "number": "${number}", "currency": "EUR", "amount": "5", "date": "2026-12-10"}]`;
    // The first run adds rows, then another one, and then the person adds an entry
    // of the first run that waited.
    const first = await run(SIX);
    const second = await run(one('1'));
    await backend.decideRecords([decision(await entry('harbor-7b.pdf'), 'replace')]);
    for (const [id, other] of [
      [first, second],
      [second, first],
    ] as const) {
      const { files } = await backend.runChanges(id);
      expect(files.map(({ state }) => state)).toEqual(['later']);
      expect(files[0]?.other).toMatchObject({ runId: other, isLater: false });
      const { problems } = await backend.putFilesBack(id, files, false);
      expect(problems.map(({ problem }) => problem)).toEqual([
        'Another run changed it at the same time, and that would be lost.',
      ]);
    }
  });

  it('writes nothing in a rehearsal, and says what it would add', async () => {
    const id = await run(SIX, 'succeeded', { rehearsal: true });
    const row = (await backend.getRunResults(id)).find((one) => one.nodeId === 'keep');
    const { rehearsed } = JSON.parse(row?.structuredJson ?? '{}') as {
      rehearsed: { what: string; text: string };
    };
    expect(rehearsed.what).toBe(`Add 3 rows to ${PLACE}`);
    expect(rehearsed.text).toContain(THREE.trimEnd());
    expect(rehearsed.text).toContain('Not added: 1 was already there, 2 need a look.');
    expect(await table(id)).toBe('');
    expect(await backend.listWaitingRecords()).toEqual([]);
  });

  it('shows the rows before a yes, and writes only those', async () => {
    saved = await backend.saveWorkflow({ ...records(true), id: 'asks' });
    const id = await run(SIX, 'paused');
    const paused = (await backend.getRunResults(id)).at(-1);
    const exact = paused && exactIn(paused);
    expect(exact?.actions[0]).toMatchObject({
      does: 'Add 3 rows to',
      target: PLACE,
      content: `${HEAD}\n${THREE.trimEnd()}`,
      editable: false,
    });
    await backend.approveRun(id, true, undefined, paused?.id, {
      seen: exact?.seen ?? '',
      edits: [],
    });
    await vi.waitFor(async () =>
      expect((await backend.getRun(id))?.status).toBe('succeeded'),
    );
    expect(await table(id)).toBe(`${HEAD}\n${THREE}`);
  });

  it('gives a sample result in a dry run to later steps', async () => {
    const id = await run('', 'succeeded', {
      dryRun: true,
      fixtures: {
        keep: [{ status: 'succeeded', stdout: '{"added": 2, "toReview": 1}' }],
        tell: [{ status: 'succeeded', stdout: 'ok' }],
      },
    });
    const row = (await backend.getRunResults(id)).find((one) => one.nodeId === 'keep');
    expect(row?.structuredJson).toContain('2 added, 1 needs a look.');
  });
});
