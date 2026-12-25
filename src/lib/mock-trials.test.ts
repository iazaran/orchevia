import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createDefaultProfile } from './agents';
import { __setMockBackendForTests, type Backend } from './backend';
import {
  askedAnother,
  stillOpen,
  type Allowed,
  type Example,
  type Trial,
  type TrialCase,
} from './examples';
import answers from '../test/shared-answers.json';
import tables from '../test/shared-tables.json';
import { mockAppWould } from './mock-business';
import { MockRecords } from './mock-records';
import { neededOf } from './mock-trials';
import type { PretendAis } from './mock-opinions';
import type { Workflow, WorkflowDefaults, WorkflowNode } from './workflow';

// The same cases as `crates/core/src/trial_tests.rs`. All data is invented.
const SHARED =
  'Another step of the workflow writes in the same table, so nobody can tell what this one would have done then.';
const FREE = { ask: false, read: false };
const ASK = { ask: true, read: false };
const READ = { ask: false, read: true };

let backend: Backend & { opinions: PretendAis };

const step = (
  id: string,
  type: WorkflowNode['type'],
  config: WorkflowNode['config'] = {},
): WorkflowNode => ({ id, type, position: { x: 0, y: 0 }, config });
const tell = (message: string): WorkflowNode =>
  step('tell', 'message', { message, sendTo: 'inbox' });

/** The steps one after the other, between Start and End. */
function chain(
  steps: WorkflowNode[],
  asks: string[] = [],
  defaults?: WorkflowDefaults,
): Workflow {
  const nodes = [step('start', 'start'), ...steps, step('end', 'end')];
  return {
    schemaVersion: 6,
    id: 'w',
    name: 'W',
    inputs: asks.map((name) => ({ name, required: true })),
    ...(defaults && { defaults }),
    nodes,
    edges: nodes.slice(1).map((node, at) => ({
      id: `e${String(at)}`,
      source: nodes[at]?.id ?? '',
      target: node.id,
    })),
  };
}

async function ran(
  workflow: Workflow,
  inputs: Record<string, string> = {},
  status = 'succeeded',
): Promise<string> {
  await backend.saveWorkflow(workflow);
  const { runId } = await backend.runWorkflow('w', inputs);
  await vi.waitFor(
    async () => expect((await backend.getRun(runId))?.status).toBe(status),
    { timeout: 10_000 },
  );
  return runId;
}

const over = async (id: string): Promise<Trial> =>
  vi.waitFor(
    async () => {
      const trial = await backend.getTrial(id);
      if (trial === null || trial.state === 'running') throw new Error('running');
      return trial;
    },
    { timeout: 10_000 },
  );
const tried = async (now: Workflow, allowed: Allowed = FREE): Promise<Trial> =>
  over((await backend.startTrial(now, null, [], allowed)).id);
const allowed = async (trial: Trial, more: Allowed): Promise<Trial> => {
  await backend.allowTrial(trial.id, more);
  return over(trial.id);
};
const only = (trial: Trial): TrialCase => {
  const [one] = trial.cases;
  if (one === undefined) throw new Error('no case');
  return one;
};
const whys = (trial: Trial): [string, string][] =>
  (only(trial).now?.untested ?? []).map(({ nodeId, why }) => [nodeId, why]);

beforeEach(() => {
  localStorage.clear();
  backend = __setMockBackendForTests();
});

describe('files that a test would have to open', () => {
  const keep = (path: string): WorkflowNode =>
    step('keep', 'file', {
      file: {
        action: 'record',
        path,
        text: '{{input.list}}',
        records: { fields: [{ name: 'Supplier', type: 'text', key: true }] },
      },
    });
  const steps = (path: string): WorkflowNode[] => [
    keep(path),
    tell('{{node.keep.summary}}'),
  ];
  const given = { list: '[{"supplier": "Pine"}]' };

  it('opens no table before the person allows it', async () => {
    const before = chain(steps('/work/first.csv'), ['list']);
    await backend.keepExample(await ran(before, given));
    expect(only(await tried(before)).verdict).toBe('same');
    const open = await tried(chain(steps('/work/other.csv'), ['list']));
    expect(only(open).verdict).toBe('untested');
    expect(whys(open)[0]).toEqual(['keep', 'It reads something else now.']);
    expect(stillOpen(open)).toEqual({ ask: 0, read: 1 });
    // What it would add is a thing that the table says.
    expect(only(open).now?.actions).toEqual([]);
    const now = await allowed(open, READ);
    expect(whys(now)).toEqual([]);
    expect(only(now).now?.text).toContain('1 added');
  });

  /** The same step with a change, after a run that added one row. */
  const changed = (
    more: Partial<NonNullable<NonNullable<WorkflowNode['config']['file']>['records']>>,
  ): Workflow => {
    const now = chain(steps('/work/first.csv'), ['list']);
    const work = now.nodes[1]?.config.file;
    if (work?.records !== undefined) work.records = { ...work.records, ...more };
    return now;
  };

  it('never takes the result of a records step for a changed one', async () => {
    const before = chain(steps('/work/first.csv'), ['list']);
    const kept = await backend.keepExample(await ran(before, given));
    expect(kept.expected.actions[0]?.stored).toBe('1 added.\n\nSupplier: Pine');
    expect(only(await tried(before)).verdict).toBe('same');

    const open = await tried(changed({ ask: true }));
    expect(only(open).verdict).toBe('untested');
    expect(whys(open)[0]).toEqual(['keep', 'It reads something else now.']);
    const now = only(await allowed(open, READ));
    expect(now.verdict).toBe('different');
    expect(now.now?.untested ?? []).toEqual([]);
    expect(now.now?.text).toContain('1 needs a look');
    expect(now.now?.actions[0]?.stored).toBe('1 needs a look.\n\nSupplier: Pine');

    // The row of its own run is not in the table of then.
    const another = await allowed(await tried(changed({ decimals: 'comma' })), READ);
    expect(only(another).verdict).toBe('same');
  });

  it('does not guess what a table held that changed since the run', async () => {
    const before = chain(steps('/work/first.csv'), ['list']);
    const run = await ran(before, given);
    await backend.keepExample(run);
    // A later run adds another row. The table of then did not have it.
    await ran(before, { list: '[{"supplier": "Elm"}]' });
    const open = await allowed(await tried(changed({ ask: true })), READ);
    expect(only(open).now?.text).toContain('1 needs a look');
    // Without the run nobody knows which row was its own.
    await backend.deleteRun(run);
    const gone = await allowed(await tried(changed({ ask: true })), READ);
    expect(whys(gone)[0]).toEqual([
      'keep',
      'Its table was changed since that run, so nobody can tell what it would have done then.',
    ]);
  });

  /** The same with a day, which can be read in two ways. */
  const dated = (records: object): Workflow => {
    const now = chain(steps('/work/first.csv'), ['list']);
    const work = now.nodes[1]?.config.file;
    if (work?.records !== undefined)
      work.records = {
        fields: [...work.records.fields, { name: 'Date', type: 'date' }],
        dates: 'dayFirst',
        ...records,
      };
    return now;
  };

  it('tells a day that the table would get in another way', async () => {
    const list = '[{"supplier": "Pine", "date": "03/04/2026"}]';
    await backend.keepExample(await ran(dated({}), { list }));
    const open = await tried(dated({ dates: 'monthFirst' }));
    const now = only(await allowed(open, READ));
    expect(now.now?.text).toBe(now.then.text);
    expect(now.verdict).toBe('different');
    expect(now.changes).toEqual([
      expect.objectContaining({
        then: '1 added.\n\nSupplier: Pine · Date: 2026-04-03',
        now: '1 added.\n\nSupplier: Pine · Date: 2026-03-04',
      }),
    ]);
  });

  it('takes the day of the example for a limit of today', async () => {
    const list = '[{"supplier": "Pine", "date": "2026-12-02"}]';
    const { id } = await backend.keepExample(await ran(dated({}), { list }));
    const kept = (await backend.listExamples('w')).find((one) => one.id === id);
    if (kept === undefined) throw new Error('no example');
    const late = dated({
      fields: [
        { name: 'Supplier', type: 'text', key: true },
        { name: 'Date', type: 'date', max: 'today' },
      ],
    });
    for (const [at, text] of [
      ['2026-12-01T08:00:00Z', '1 needs a look.'],
      ['2026-12-01T20:00:00Z', '1 added.'],
    ] as const) {
      await backend.saveExample({ ...kept, at, zone: 300 });
      const now = only(await allowed(await tried(late), READ));
      expect([at, now.now?.text]).toEqual([at, text]);
    }
  });

  it('does not forget the rows of an earlier step', async () => {
    const both = (first: string, ask: boolean): Workflow => {
      const [one, two] = [keep(first), keep('/work/first.csv')];
      const work = two.config.file?.records;
      if (work !== undefined && ask) work.ask = true;
      const said = tell('{{node.first.summary}} {{node.keep.summary}}');
      return chain([{ ...one, id: 'first' }, two, said], ['list']);
    };
    const before = both('/work/first.csv', false);
    const kept = await backend.keepExample(await ran(before, given));
    expect(kept.expected.actions[1]?.stored).toBe('1 was already there.');
    expect(only(await tried(before)).verdict).toBe('same');
    const open = await allowed(await tried(both('/work/first.csv', true)), READ);
    expect(only(open).verdict).toBe('untested');
    expect(whys(open)[0]).toEqual([
      'keep',
      'Another step of the workflow writes in the same table, so nobody can tell what this one would have done then.',
    ]);
    const other = await allowed(await tried(both('/work/other.csv', true)), READ);
    expect(whys(other)).toEqual([]);
    expect(only(other).now?.text).toContain('1 needs a look');
  });

  it.each(tables)('uses a saved answer after the same steps only: $name', async (one) => {
    const flow = (steps: string[][]): Workflow =>
      chain([
        ...steps.map(([id = '', table = '', paid = '']) => {
          const node = keep(`/work/${table}.csv`);
          const work = node.config.file;
          if (work?.records === undefined) throw new Error('no records');
          work.text = JSON.stringify([{ supplier: 'Pine', paid }]);
          work.records.fields.push({ name: 'Paid', type: 'text' });
          return { ...node, id };
        }),
        tell('Done'),
      ]);
    await backend.keepExample(await ran(flow(one.before)));
    const now = only(await allowed(await tried(flow(one.now)), READ));
    expect((now.now?.untested ?? []).map(({ nodeId, why }) => [nodeId, why])).toEqual(
      one.untested.map((id) => [id, SHARED]),
    );
    expect(now.verdict).toBe(one.verdict);
  });

  it('knows that a workflow that a step starts can write there too', async () => {
    const own = (paid: string, ask = false): WorkflowNode => {
      const node = keep('/work/first.csv');
      const work = node.config.file;
      if (work?.records === undefined) throw new Error('no records');
      work.text = JSON.stringify([{ supplier: 'Pine', paid }]);
      work.records.fields.push({ name: 'Paid', type: 'text' });
      if (ask) work.records.ask = true;
      return node;
    };
    await backend.saveWorkflow({ ...chain([own('100')]), id: 'below', name: 'Below' });
    const starts = step('starts', 'workflow', { workflowId: 'below' });
    const before = chain([starts, own('200'), tell('Done')]);
    const kept = await backend.keepExample(await ran(before));
    const did = kept.expected.actions.find(({ nodeId }) => nodeId === 'keep');
    expect(did?.stored).toContain('1 needs a look.');
    expect(only(await tried(before, READ)).verdict).toBe('same');
    for (const steps of [
      [own('200'), starts],
      [starts, own('200', true)],
      [own('200')],
    ]) {
      const now = await tried(chain([...steps, tell('Done')]), READ);
      expect(whys(now)).toEqual([['keep', SHARED]]);
    }
    // The list of runs is cleared, and with it what the one below did.
    await backend.clearFinishedRuns();
    expect(only(await tried(before, READ)).verdict).toBe('same');
    expect(whys(await tried(chain([own('200'), tell('Done')]), READ))).toEqual([
      ['keep', SHARED],
    ]);
    // The one below writes something else now.
    await backend.saveWorkflow({ ...chain([own('150')]), id: 'below', name: 'Below' });
    expect(whys(await tried(before, READ)).map(([id]) => id)).toEqual(['starts', 'keep']);
  });

  it('knows a started workflow with another usual answer as another one', async () => {
    const own = (number: string): WorkflowNode => {
      const node = keep('/work/first.csv');
      if (node.config.file !== undefined)
        node.config.file.text = JSON.stringify([{ supplier: number }]);
      return node;
    };
    const below = async (number: string, name = 'Below'): Promise<void> => {
      const inputs = [{ name: 'number', default: number }];
      const steps = chain([own('{{input.number}}')]);
      await backend.saveWorkflow({ ...steps, inputs, id: 'below', name });
    };
    await below('7');
    const steps = (more: WorkflowNode['config'] = {}): Workflow =>
      chain([
        step('starts', 'workflow', { workflowId: 'below', ...more }),
        own('8'),
        tell('Done'),
      ]);
    await backend.keepExample(await ran(steps()));
    const ids = async (now: Workflow): Promise<string[]> =>
      whys(await tried(now, READ)).map(([id]) => id);
    expect(await ids(steps())).toEqual([]);
    expect(await ids(steps({ onItemFailure: 'continue' }))).toEqual(['starts', 'keep']);
    await below('9');
    expect(await ids(steps())).toEqual(['starts', 'keep']);
    // Its steps can write its name.
    await below('7', 'Another name');
    expect(await ids(steps())).toEqual(['starts', 'keep']);
    await below('7');
    expect(await ids(steps())).toEqual([]);
  });

  it('goes on after a step whose path cannot be used', async () => {
    const own = keep('/work/first.csv');
    if (own.config.file !== undefined)
      own.config.file.text = JSON.stringify([{ supplier: 'Pine' }]);
    const before = chain([own, tell('Done')], ['folder']);
    await backend.keepExample(await ran(before, { folder: '/work/' }));
    const now = structuredClone(before);
    const file = now.nodes[1]?.config.file;
    if (file === undefined) throw new Error('no file');
    // A folder is no table, and only a run can tell that it is one.
    file.path = '{{input.folder}}';
    now.nodes.push(step('sorry', 'message', { message: 'No table', sendTo: 'inbox' }));
    now.edges.push(
      { id: 'else', source: 'keep', target: 'sorry', label: 'failure' },
      { id: 'after', source: 'sorry', target: 'end' },
    );
    const found = only(await tried(now, READ));
    expect(found.now?.actions.map(({ nodeId }) => nodeId)).toEqual(['sorry']);
    expect(found.verdict).toBe('different');
  });

  it('lets a workflow that writes nowhere stand anywhere', async () => {
    const own = keep('/work/first.csv');
    if (own.config.file !== undefined)
      own.config.file.text = JSON.stringify([{ supplier: 'Pine' }]);
    const starts = (id: string): WorkflowNode => step(id, 'workflow', { workflowId: id });
    for (const [id, inside] of [
      ['below', own],
      ['other', tell('Hello')],
    ] as const)
      await backend.saveWorkflow({ ...chain([inside]), id, name: id });
    const order = (...steps: WorkflowNode[]): Workflow => chain([...steps, tell('Done')]);
    const [below, other] = [starts('below'), starts('other')];
    await backend.keepExample(await ran(order(below, other, own)));
    expect(whys(await tried(order(below, own, other), READ))).toEqual([]);
    expect(whys(await tried(order(other, own, below), READ))).toEqual([['keep', SHARED]]);
  });

  it('does not repeat a failure when the step before makes another table now', async () => {
    const steps = (head: string): WorkflowNode[] => [
      step('make', 'file', {
        file: { action: 'save', path: '/work/first.csv', text: head, replace: true },
      }),
      keep('/work/first.csv'),
      tell('Done'),
    ];
    const list = { list: '[{"supplier": "Pine"}]' };
    const id = await ran(chain(steps('Paid'), ['list']), list, 'failed');
    await backend.keepExample(id);
    expect(whys(await tried(chain(steps('Paid'), ['list']), READ))).toEqual([]);
    const now = await tried(chain(steps('Supplier'), ['list']), READ);
    expect(whys(now)[0]).toEqual(['keep', SHARED]);
  });

  it('takes the saved answer without a look at the table', async () => {
    const workflow = chain(steps('/work/first.csv'), ['list']);
    await ran(workflow, given);
    // This one finds the row of the first run.
    await backend.keepExample(await ran(workflow, given));
    const read = vi.spyOn(MockRecords.prototype, 'preview').mockImplementation(() => {
      throw new Error('“first.csv” has no column “Supplier”.');
    });
    const same = only(await tried(workflow));
    expect([same.changes, same.verdict]).toEqual([[], 'same']);
    expect(read).not.toHaveBeenCalled();
    read.mockRestore();
  });

  it('shows a command and an app with the day of the example', async () => {
    const workflow = chain([
      step('run', 'command', { executable: 'report', args: ['{{run.date}}'] }),
    ]);
    await backend.saveWorkflow(workflow);
    await backend.saveExample({ ...example(), zone: 0 });
    const acts = only(await tried(workflow)).now?.actions ?? [];
    expect(acts[0]?.text).toContain('2026-12-01');
    const action = { app: 'calendar', action: 'list-events', account: '', fields: {} };
    const { text } = mockAppWould(action, { 'run.date': '2026-12-01' });
    expect(text.match(/2026-12-01/g)).toHaveLength(2);
  });

  it('tells nothing about an e-invoice of other data', async () => {
    const make = (currency: string): Workflow =>
      chain([
        step('make', 'file', {
          file: {
            action: 'makeInvoice',
            path: '/work/out.xml',
            text: '{"number": "2027-001"}',
            invoice: { own: { currency } },
          },
        }),
        tell('{{node.make.summary}}'),
      ]);
    await backend.keepExample(await ran(make('EUR')));
    const same = only(await tried(make('EUR')));
    expect([same.changes, same.verdict]).toEqual([[], 'same']);
    expect(only(await tried(make('USD'))).verdict).toBe('untested');
  });

  it('opens none at all for a comparison with n8n', async () => {
    const workflow = chain(steps('/work/first.csv'), ['list']);
    await backend.saveWorkflow(workflow);
    await backend.saveExample({
      ...example(given),
      fromN8n: { steps: [{ nodeId: 'keep', name: 'Sheet', ran: true }] },
    });
    expect(whys(await tried(workflow, READ))[0]).toEqual([
      'keep',
      'It first looks into a table, and this test opens none.',
    ]);
  });

  it('does not read an invoice again before the person allows it', async () => {
    const send = (path: string): Workflow =>
      chain([
        step('send', 'http', {
          http: {
            method: 'post',
            url: `https://a.example/${path}`,
            invoice: '/work/out.xml',
            body: { type: 'json', text: '{"number": "{{invoice.number}}"}' },
          },
        }),
        tell('It is sent'),
      ]);
    const before = send('one');
    await backend.keepExample(await ran(before));
    // The test is about the invoice of then.
    expect(only(await tried(before)).verdict).toBe('same');
    const elsewhere = send('one');
    const http = elsewhere.nodes[1]?.config.http;
    if (http !== undefined) http.invoice = '/work/other.xml';
    const open = await tried(elsewhere);
    expect(whys(open)).toEqual([['send', 'It reads something else now.']]);
    expect(whys(await allowed(open, READ))).toEqual([]);
  });
});

describe('a yes is about the AIs that the person saw', () => {
  const ai = async (id: string, model?: string): Promise<void> => {
    await backend.saveAgentProfile({
      ...createDefaultProfile('claude'),
      id,
      name: id,
      ...(model !== undefined && { model }),
    });
  };
  const think = (prompt: string, more: WorkflowNode['config'] = {}): WorkflowNode =>
    step('think', 'agent', { agentProfileId: 'writer', prompt, ...more });
  const NOOR = { guest: 'Noor comes at nine.' };
  beforeEach(async () => {
    // The one that checks finds everything right.
    backend.opinions = {
      checks: () => [
        {
          says: 'agrees',
          words: 'Hello from Orchevia',
          why: 'The guest is there.',
          quote: NOOR.guest,
        },
      ],
      replies: () => null,
    };
    await ai('writer');
    await ai('second');
  });

  it('refuses a yes that does not say how the AI was set', async () => {
    const flow = (prompt: string): Workflow =>
      chain([think(prompt), tell('{{node.think.output}}')], ['guest']);
    await backend.keepExample(await ran(flow('Greet {{input.guest}}'), NOOR));
    const now = flow('Greet {{input.guest}} warmly');
    const open = await tried(now);
    const id = only(open).exampleId;
    const named = { ...ASK, steps: { [id]: ['think'] } };
    for (const yes of [ASK, { ...ASK, ais: {} }, named]) {
      await expect(backend.allowTrial(open.id, yes)).rejects.toThrow('say yes once more');
      await expect(backend.startTrial(now, null, [], yes)).rejects.toThrow(
        'say yes once more',
      );
    }
    // It names no step with an AI.
    await allowed(open, { ...ASK, steps: { [id]: ['tell'] } });
    expect(only(await tried(now)).asked).toEqual([]);
  });

  it('asks again when the AI that writes changed since then', async () => {
    const flow = (prompt: string): Workflow =>
      chain([think(prompt), tell('{{node.think.output}}')], ['guest']);
    await backend.keepExample(await ran(flow('Greet {{input.guest}}'), NOOR));
    const open = await tried(flow('Greet {{input.guest}} warmly'));
    const ais = await backend.aiMarks();
    await ai('writer', 'of-somebody-else');
    const other = await allowed(open, { ...ASK, ais });
    expect(only(other).asked).toEqual([]);
    expect(only(other).verdict).toBe('untested');
    expect(whys(other)[0]?.[1]).toContain('changed after your yes');
    expect(askedAnother(other)).toBe(true);
    expect(stillOpen(other)).toEqual({ ask: 1, read: 0 });
    const now = await allowed(other, { ...ASK, ais: await backend.aiMarks() });
    expect(only(now).asked).toEqual(['think']);
    expect(askedAnother(now)).toBe(false);
  });

  it('asks again when the AI that checks changed since then', async () => {
    const flow = (prompt: string): Workflow =>
      chain([think(prompt, { secondOpinion: { by: ['second'] } })], ['guest']);
    await backend.keepExample(await ran(flow('Greet {{input.guest}}'), NOOR));
    const ais = await backend.aiMarks();
    await ai('second', 'of-somebody-else');
    const other = await tried(flow('Greet {{input.guest}} warmly'), { ...ASK, ais });
    expect(only(other).asked).toEqual([]);
    expect(whys(other)[0]?.[1]).toContain('changed after your yes');
  });

  it('takes a new yes only for the steps that it names', async () => {
    const flow = (more: string): Workflow =>
      chain(
        [
          think(`Greet {{input.guest}}${more}`),
          step('check', 'agent', {
            agentProfileId: 'second',
            prompt: 'Check {{node.think.output}}',
          }),
        ],
        ['guest'],
      );
    await backend.keepExample(await ran(flow(''), NOOR));
    const open = await tried(flow(' warmly'));
    const id = only(open).exampleId;
    const ais = await backend.aiMarks();
    await ai('writer', 'of-somebody-else');
    const first = await allowed(open, { ...ASK, steps: { [id]: ['think'] }, ais });
    expect(only(first).asked).toEqual([]);
    const second = await allowed(first, {
      ...ASK,
      steps: { [id]: ['check'] },
      ais: await backend.aiMarks(),
    });
    expect(only(second).asked).toEqual([]);
    expect(whys(second)[0]?.[0]).toBe('think');
  });

  it('knows an answer of then by all that the AI got and was', async () => {
    const more = { workingDir: '/work' };
    const before = chain(
      [
        think('Greet {{input.guest}}', more),
        step('sum', 'agent', {
          agentProfileId: 'writer',
          prompt: 'Sum up',
          contextRefs: ['think'],
        }),
      ],
      ['guest'],
    );
    await backend.keepExample(
      await ran(before, {
        guest: 'Noor '.repeat(100),
      }),
    );
    expect(only(await tried(before))).toMatchObject({ verdict: 'same', asked: [] });
    // Less of the first answer goes to the second one.
    const short = structuredClone(before);
    const sum = short.nodes[2];
    if (sum !== undefined) sum.config.contextMaxChars = 256;
    expect(whys(await tried(short)).map(([id]) => id)).toEqual(['sum']);
    const [writer] = (await backend.listAgentProfiles()).filter(
      ({ id }) => id === 'writer',
    );
    if (writer === undefined) throw new Error('no AI');
    for (const other of [
      { extraArgs: ['--verbose'] },
      { skills: ['letters'] },
      { workingDirMode: 'inherit' as const },
      { effort: 'low' },
    ]) {
      await backend.saveAgentProfile({ ...writer, ...other });
      expect(only(await tried(before)).verdict, JSON.stringify(other)).toBe('untested');
    }
    await backend.saveAgentProfile({ ...writer, name: 'Ada', defaultTimeoutSecs: 5 });
    expect(only(await tried(before)).verdict).toBe('same');
  });

  it('knows an answer of a started workflow by the AI that checks it', async () => {
    const below = chain([think('Greet Noor', { secondOpinion: { by: ['second'] } })]);
    await backend.saveWorkflow({ ...below, id: 'below', name: 'Below' });
    const above = chain([step('starts', 'workflow', { workflowId: 'below' })]);
    await backend.keepExample(await ran(above));
    expect(only(await tried(above)).verdict).toBe('same');
    await ai('second', 'of-somebody-else');
    expect(only(await tried(above)).verdict).toBe('untested');
  });

  it('knows an answer of a started workflow by the AI that may stand in', async () => {
    const [writer] = (await backend.listAgentProfiles()).filter(
      ({ id }) => id === 'writer',
    );
    if (writer === undefined) throw new Error('no AI');
    await backend.saveAgentProfile({ ...writer, secondChoice: 'second' });
    const check = step('check', 'agent', { agentProfileId: 'second', prompt: 'Check' });
    const below = chain([think('Greet Noor'), check]);
    await backend.saveWorkflow({ ...below, id: 'below', name: 'Below' });
    const above = chain([step('starts', 'workflow', { workflowId: 'below' })]);
    await backend.keepExample(await ran(above));
    expect(only(await tried(above)).verdict).toBe('same');
    // Both AIs are still asked, but nobody stands in any more.
    await backend.saveAgentProfile(writer);
    expect(only(await tried(above)).verdict).toBe('untested');
    await backend.saveAgentProfile({ ...writer, secondChoice: 'second' });
    expect(only(await tried(above)).verdict).toBe('same');
    await ai('second', 'of-somebody-else');
    expect(only(await tried(above)).verdict).toBe('untested');
  });

  it('knows an answer by the AI that checked it then', async () => {
    const before = chain(
      [think('Greet {{input.guest}}', { secondOpinion: { by: ['second'] } })],
      ['guest'],
    );
    const runId = await ran(before, NOOR);
    // Its settings changed before the run became an example.
    await ai('second', 'of-somebody-else');
    await backend.keepExample(runId);
    expect(only(await tried(before)).verdict).toBe('untested');
    await ai('second');
    expect(only(await tried(before)).verdict).toBe('same');
  });
});

describe('what a file gets of an answer', () => {
  it.each(answers.map((one) => [one.name, one] as const))('%s', (_name, one) => {
    expect(neededOf(one.noted)).toEqual(one.kept);
  });
});

describe('what a step works on', () => {
  it('takes no answer of then for another branch of the workflow', async () => {
    const on = (branch: string): Workflow =>
      chain(
        [
          step('switch', 'git', { gitOp: { op: 'checkout', name: '' } }),
          tell('{{node.switch.output}}'),
        ],
        [],
        { repoDir: '/work', branch },
      );
    const before = on('one');
    await backend.keepExample(await ran(before));
    expect(only(await tried(before))).toMatchObject({
      verdict: 'same',
      stored: ['switch'],
    });
    const other = only(await tried(on('two')));
    expect(other.stored).toEqual([]);
    expect(other.now?.actions[0]?.what).toBe('Switch to the branch two');
    expect(other.verdict).not.toBe('same');
  });
});

describe('a message that failed then', () => {
  it('goes the same way in a test', async () => {
    const flow = (text: string): Workflow => {
      const workflow = chain([{ ...tell(text), id: 'reply' }]);
      workflow.nodes.push({ ...tell('No draft'), id: 'sorry' });
      workflow.edges.push(
        { id: 'else', source: 'reply', target: 'sorry', label: 'failure' },
        { id: 'over', source: 'sorry', target: 'end' },
      );
      return workflow;
    };
    const before = flow('Dear Noor');
    const runId = await ran(before);
    // The browser copy sends nothing, so nothing goes wrong by itself.
    for (let at = 0; at < localStorage.length; at++) {
      const key = localStorage.key(at) ?? '';
      const text = localStorage.getItem(key) ?? '';
      const change = (value: unknown): unknown => {
        if (Array.isArray(value)) return value.map(change);
        if (typeof value !== 'object' || value === null) return value;
        const all = Object.entries(value).map(([name, one]) => [name, change(one)]);
        const made = Object.fromEntries(all) as Record<string, unknown>;
        return made.nodeId === 'reply' && made.status === 'succeeded'
          ? { ...made, status: 'failed', error: 'There is no such mailbox.' }
          : made;
      };
      if (text.includes(runId))
        localStorage.setItem(key, JSON.stringify(change(JSON.parse(text))));
    }
    backend = __setMockBackendForTests();
    await backend.keepExample(runId);
    const did = (trial: Trial): string[] =>
      (only(trial).now?.actions ?? []).map(({ nodeId }) => nodeId);
    expect(did(await tried(before))).toEqual(['sorry']);
    // Nobody knows how another one would end, so it is shown.
    expect(did(await tried(flow('Hello Noor')))).toEqual(['reply']);
  });
});

describe('beside n8n', () => {
  it.each(['First', 'Second'])(
    'compares the end that the run report shows, when n8n ended with “%s”',
    async (end) => {
      const gives = (id: string, template: string): WorkflowNode =>
        step(id, 'data', {
          data: { source: 'x', read: 'lines', changes: [{ op: 'text', template }] },
        });
      const workflow = chain([gives('a', 'First'), gives('b', 'Second')]);
      workflow.edges = [
        { id: '1', source: 'start', target: 'a' },
        { id: '2', source: 'start', target: 'b' },
        { id: '3', source: 'a', target: 'end' },
        { id: '4', source: 'b', target: 'end' },
      ];
      await backend.saveWorkflow(workflow);
      await backend.saveExample({
        ...example(),
        fromN8n: {
          steps: [
            { nodeId: 'a', name: 'A', ran: true, gave: 'First' },
            { nodeId: 'b', name: 'B', ran: true, gave: 'Second' },
          ],
          end,
        },
      });
      const one = only(await tried(workflow));
      expect(one.n8n?.end.now).toBe(one.now?.text);
      expect(one.n8n?.end.result).toBe(one.now?.text === end ? 'same' : 'different');
    },
  );
});

const example = (inputs: Record<string, string> = {}): Example => ({
  id: '',
  workflowId: 'w',
  name: 'Execution 12',
  inputs,
  at: '2026-12-01T08:00:00.000Z',
  expected: { text: '', actions: [] },
  enabled: true,
});
