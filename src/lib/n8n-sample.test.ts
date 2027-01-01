import { beforeEach, describe, expect, it, vi } from 'vitest';
import last from '../test/n8n/edit-fields-last.json';
import lastOther from '../test/n8n/edit-fields-last-other-run.json';
import lastRun from '../test/n8n/edit-fields-last-run.json';
import limited from '../test/n8n/edit-fields-limit.json';
import limitedRun from '../test/n8n/edit-fields-limit-run.json';
import execution from '../test/n8n/execution.json';
import merge from '../test/n8n/merge-batches.json';
import pinned from '../test/n8n/pinned.json';
import webhook from '../test/n8n/webhook-if-slack.json';
import { __setMockBackendForTests, type Backend } from './backend';
import type { TrialCase } from './examples';
import { fromN8n } from './n8n-import';
import { asExample, hasPinned, readSamples, type Sample } from './n8n-sample';
import { decodeDocument } from './workflow-document';
import type { ImportReport } from './import-report';
import { UNFINISHED_USED } from './from-n8n';
import { finished } from './unfinished';
import type { Workflow } from './workflow';

const NOW = new Date('2026-12-24T09:00:00Z');
function imported(file: unknown): { report: ImportReport; workflow: Workflow } {
  const { document, report } = fromN8n(file, NOW);
  const workflow = decodeDocument(JSON.stringify(document), [], { implementation: 'p1' });
  return { report, workflow };
}
const read = (
  value: unknown,
  { report, workflow } = imported(pinned),
): ReturnType<typeof readSamples> =>
  readSamples(JSON.stringify(value), report, workflow, NOW);
const one = (value: unknown, from = imported(pinned)): Sample => {
  const [sample] = read(value, from).samples;
  if (sample === undefined) throw new Error('No sample');
  return sample;
};
const gave = (sample: Sample, name: string): unknown => {
  const {
    nodeId: _id,
    name: _name,
    ...rest
  } = sample.fromN8n.steps.find((step) => step.name === name) ?? {};
  return rest;
};

type Task = Record<string, unknown>;
const task = (...ways: unknown[][]): Task => ({
  executionStatus: 'success',
  data: { main: ways.map((items) => items.map((json) => ({ json }))) },
});
const saved = (
  runData: Record<string, Task[]>,
  more: object = {},
  lastNodeExecuted?: string,
): unknown => ({
  id: 7,
  status: 'success',
  startedAt: '2026-12-20T10:00:00.000Z',
  data: { resultData: { runData, lastNodeExecuted } },
  ...more,
});
const order = { body: { id: 5, customer: 'Ada', total: 1200 } };

describe('a saved run', () => {
  it('gives the values of the start, the steps and the end', () => {
    const sample = one(
      saved({
        'Order received': [task([order])],
        'Large order?': [task([order], [])],
        'Tell sales': [
          task([
            {
              ok: true,
              message: {
                text: 'Order 5 from Ada: 1200 EUR\n_Automated with this <https://n8n.example/w/1|n8n workflow>_',
              },
            },
          ]),
        ],
      }),
      imported(webhook),
    );
    expect(sample).toMatchObject({
      name: 'n8n run 7 of 2026-12-20',
      at: '2026-12-20T10:00:00.000Z',
      inputs: { body_total: '1200', body_id: '5', body_customer: 'Ada' },
      text: 'Order 5 from Ada: 1200 EUR',
      notes: [],
    });
    expect(gave(sample, 'Large order?')).toEqual({ ran: true, gave: 'true' });
    expect(gave(sample, 'Tell sales')).toEqual({
      ran: true,
      gave: 'Order 5 from Ada: 1200 EUR',
    });
  });

  it('says which steps n8n did not do, and which way it went', () => {
    const small = { body: { id: 6, customer: 'Ben', total: 3 } };
    const sample = one(
      saved({
        'Order received': [task([small])],
        'Large order?': [task([], [small])],
      }),
      imported(webhook),
    );
    expect(gave(sample, 'Large order?')).toEqual({ ran: true, gave: 'false' });
    expect(gave(sample, 'Tell sales')).toEqual({ ran: false });
  });

  it('writes lists with the names that Orchevia uses, and messages as one', () => {
    const sample = one(execution);
    const news = gave(sample, 'Read the news') as { gave: string };
    expect((JSON.parse(news.gave) as unknown[])[0]).toEqual({
      title: 'New oven',
      link: 'https://news.example/1',
      date: '2026-12-20T08:00:00.000Z',
      author: 'Ada',
      summary: 'It is hot.',
      id: 'n-1',
    });
    expect(sample.text).toBe(
      'New oven: https://news.example/1\nRye bread: https://news.example/2',
    );
    expect(sample.notes).toEqual([
      'n8n sent 2 messages at “Tell the team”. Their texts are compared as one message.',
    ]);
  });

  it('does not compare what it cannot read for certain, and says why', () => {
    const from = imported(webhook);
    const start = { 'Order received': [task([order])] };
    const both = one(
      saved({
        ...start,
        'Large order?': [task([order], [order])],
        'Tell sales': [task([{ message: { text: 'Hi' } }])],
      }),
      from,
    );
    expect(gave(both, 'Large order?')).toEqual({
      ran: true,
      why: expect.stringContaining('some the other way') as string,
    });
    const often = one(
      saved({
        ...start,
        'Large order?': [task([order], [])],
        'Tell sales': [task([order]), task([order])],
      }),
      from,
    );
    expect(gave(often, 'Tell sales')).toEqual({
      ran: true,
      why: 'n8n did this step 2 times in this run. Orchevia does it once.',
    });
    const failed = one(
      saved(
        {
          ...start,
          'Large order?': [task([order], [])],
          'Tell sales': [{ error: { message: 'channel_not_found' } }],
        },
        { status: 'error' },
      ),
      from,
    );
    expect(gave(failed, 'Tell sales')).toEqual({
      ran: true,
      why: 'This step failed in n8n.',
    });
    expect(failed.notes.join(' ')).toMatch(/did not end well in n8n/);
    const file = one(
      saved({
        ...start,
        'Large order?': [task([order], [])],
        'Tell sales': [
          { data: { main: [[{ json: { message: { text: 'x' } }, binary: { a: {} } }]] } },
        ],
      }),
      from,
    );
    expect(gave(file, 'Tell sales')).toMatchObject({
      why: expect.stringContaining('It gave a file') as string,
    });
  });

  it('leaves out keys, and says what a value was not', () => {
    const from = imported(webhook);
    const sample = one(
      saved({
        'Order received': [task([{ body: { id: 5, total: 1200 } }])],
        'Large order?': [task([order], [])],
        'Something new': [task([])],
      }),
      from,
    );
    expect(sample.inputs).toEqual({ body_total: '1200', body_id: '5' });
    expect(sample.notes.join(' ')).toMatch(/does not say what “body.customer”/);
    expect(sample.notes.join(' ')).toMatch(/not in the report.*Something new/);
    const answer = one(
      saved({
        'Shop A': [task([{ id: 1, accessToken: 'secret-in-an-answer' }])],
      }),
      imported(merge),
    );
    expect(JSON.stringify(answer)).not.toContain('secret-in');
    expect(gave(answer, 'Shop A')).toEqual({
      ran: true,
      gave: JSON.stringify({ id: 1, accessToken: '' }, null, 2),
    });
  });

  it('reads the list of the API, and names the runs that it cannot use', () => {
    const { samples, refused } = read({
      data: [
        execution,
        { ...execution, id: 232, status: 'running' },
        { id: 1, data: {} },
      ],
      nextCursor: null,
    });
    expect(samples).toHaveLength(1);
    expect(refused).toEqual(['Run 232: This run was not over in n8n. Use one that is.']);
  });

  it.each([
    ['5', /not a saved run/],
    ['{"id":1}', /includeData=true/],
    ['nothing', /not JSON/],
    ['{"id":1,"status":"success","data":"[{\\"a\\":\\"1\\"}]"}', /internal form of n8n/],
    ['{"id":1,"status":"success","data":{}}', /has no data in it/],
    [
      '{"status":"success","data":{"redactionInfo":{},"resultData":{"runData":{"A":[{}]}}}}',
      /has hidden the data/,
    ],
    [
      '{"startedAt":"2026-12-20T10:00:00Z","data":{"resultData":{"runData":{"__proto__":[{}],"Z":[{}]}}}}',
      /another workflow/,
    ],
    [
      '{"startedAt":"soon","data":{"resultData":{"runData":{"Read the news":[{}]}}}}',
      /when this run was/,
    ],
    [`${'['.repeat(300)}${']'.repeat(300)}`, /inside of each other/],
    [`"${'x'.repeat(5_000_001)}"`, /larger than 5 MB/],
  ])('refuses %s', (text, why) => {
    const { report, workflow } = imported(pinned);
    expect(() => readSamples(text, report, workflow)).toThrow(why);
  });

  it('does not choose one of several items that started a run', () => {
    expect(() =>
      one(
        saved({
          'Order received': [task([order, { body: { id: 6, total: 1 } }])],
          'Large order?': [task([order], [])],
        }),
        imported(webhook),
      ),
    ).toThrow(/started with 2 items at once/);
  });
});

describe('pinned data', () => {
  it('compares only the steps that have some', () => {
    expect(hasPinned(pinned)).toBe(true);
    expect(hasPinned(webhook)).toBe(false);
    const sample = one(pinned);
    expect(gave(sample, 'Newest two')).toMatchObject({ ran: true });
    expect(gave(sample, 'Tell the team')).toEqual({
      ran: false,
      why: 'The pinned data do not say what this step did.',
    });
    expect(() => one(webhook, imported(webhook))).toThrow(/no pinned data/);
  });
});

describe('Compare with n8n', () => {
  let backend: Backend;
  beforeEach(() => {
    localStorage.clear();
    backend = __setMockBackendForTests();
  });
  const compare = async (
    { report, workflow }: ReturnType<typeof imported>,
    sample: Sample,
  ): Promise<TrialCase> => {
    await backend.saveWorkflow(workflow);
    await backend.saveImportReport(workflow.id, report);
    const example = await backend.saveExample(asExample(sample, workflow.id));
    const { id } = await backend.startTrial(workflow, null, [example.id], {
      ask: false,
      read: false,
    });
    for (;;) {
      const trial = await backend.getTrial(id);
      const [first] = trial?.cases ?? [];
      if (trial?.state === 'done' && first !== undefined) return first;
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
  };

  /** The person chose who gets the messages. */
  const connected = (file: unknown): ReturnType<typeof imported> => {
    const from = imported(file);
    from.workflow.nodes = from.workflow.nodes.map((node) =>
      node.type === 'message' ? finished(node) : node,
    );
    return from;
  };

  it('does not count a step that is not finished as passed', async () => {
    const from = imported(pinned);
    const { n8n, verdict } = await compare(from, one(execution, from));
    expect(verdict).toBe('untested');
    expect(n8n?.end).toMatchObject({ result: 'untested', why: UNFINISHED_USED });
  });

  it('is the same, step by step, and nobody was asked or told', async () => {
    const from = connected(pinned);
    const { n8n, verdict } = await compare(from, one(execution, from));
    expect(n8n?.steps.map(({ name, result, why }) => [name, result, why])).toEqual([
      ['Read the news', 'untested', expect.stringContaining('answer of n8n was used')],
      ['Newest two', 'same', undefined],
      ['Tell the team', 'same', undefined],
    ]);
    expect(n8n?.end).toMatchObject({ name: 'Tell the team', result: 'same' });
    // An answer that was only taken over proves nothing about that step.
    expect(verdict).toBe('untested');
    expect(await backend.listOutsideActions({ unsettled: false } as never)).toEqual([]);
    expect(await backend.listNotifications()).toEqual([]);
  });

  it('shows both when a step does something else', async () => {
    const from = connected(pinned);
    const limit = from.workflow.nodes.find(({ label }) => label === 'Newest two');
    limit!.config.data!.changes = [{ op: 'first', count: 1 }];
    const { n8n, verdict } = await compare(from, one(execution, from));
    expect(verdict).toBe('different');
    expect(n8n?.steps[2]).toMatchObject({
      result: 'different',
      then: 'New oven: https://news.example/1\nRye bread: https://news.example/2',
      now: 'New oven: https://news.example/1',
    });
  });

  it('follows the way of the condition', async () => {
    const from = connected(webhook);
    const sample = one(
      saved({
        'Order received': [task([order])],
        'Large order?': [task([order], [])],
        'Tell sales': [task([{ message: { text: 'Order 5 from Ada: 1200 EUR' } }])],
      }),
      from,
    );
    const { n8n, verdict } = await compare(from, sample);
    expect(n8n?.steps.map(({ result }) => result)).toEqual(['same', 'same']);
    expect(verdict).toBe('same');
  });

  const PICKED = { origin: 'demo-origin', 'User-Agent': 'demo-client' };
  it.each([
    {
      what: 'the fields at the end',
      file: last,
      run: lastRun,
      steps: ['untested', 'same'],
      end: 'same',
      verdict: 'untested',
      now: PICKED,
    },
    {
      what: 'another value at the end',
      file: last,
      run: lastOther,
      steps: ['untested', 'different'],
      end: 'different',
      verdict: 'different',
      now: PICKED,
    },
    {
      what: 'the first item with only these fields',
      file: limited,
      run: limitedRun,
      steps: ['untested', 'same', 'same'],
      end: 'same',
      verdict: 'untested',
      now: [PICKED],
    },
  ])('ends with $what of Edit Fields', async ({ file, run, ...wanted }) => {
    const fetched = vi.spyOn(globalThis, 'fetch');
    const from = imported(file);
    const sample = one(run, from);
    // What n8n ended with is what its last node gave.
    const { lastNodeExecuted } = run.data.resultData;
    expect(sample.fromN8n.end).toBe(
      (gave(sample, lastNodeExecuted) as { gave: string }).gave,
    );
    expect(sample.text).toBe(sample.fromN8n.end);

    const { n8n, verdict, now, asked } = await compare(from, sample);
    expect(n8n?.steps.map(({ result }) => result)).toEqual(wanted.steps);
    expect(n8n?.steps[0]?.why).toMatch(/answer of n8n was used/);
    expect(n8n?.end).toMatchObject({ name: lastNodeExecuted, result: wanted.end });
    expect(verdict).toBe(wanted.verdict);
    expect(JSON.parse(now?.text ?? '')).toEqual(wanted.now);

    // Nothing went out.
    expect(fetched).not.toHaveBeenCalled();
    expect(asked).toEqual([]);
    expect(now?.actions).toEqual([]);
    expect(await backend.listOutsideActions({ unsettled: false } as never)).toEqual([]);
    expect(await backend.listNotifications()).toEqual([]);
    fetched.mockRestore();
  });

  const people = [
    { who: 'Ada', age: 36, mail: 'a@a.example' },
    { who: 'Ben', age: 40, mail: 'b@b.example' },
  ];
  type Nodes = [name: string, type: string, parameters?: object][];
  const row = (...rest: Nodes): unknown => {
    const nodes = [['Go', 'manualTrigger'], ['Get', 'httpRequest'], ...rest] as Nodes;
    return {
      name: 'People',
      nodes: nodes.map(([name, type, parameters = {}]) => ({
        name,
        type: `n8n-nodes-base.${type}`,
        typeVersion: type === 'set' ? 3.4 : 2,
        parameters: type === 'httpRequest' ? { url: 'https://a.invalid' } : parameters,
      })),
      connections: Object.fromEntries<unknown>(
        nodes
          .slice(1)
          .map(([name], at) => [nodes[at]?.[0] ?? '', { main: [[{ node: name }]] }]),
      ),
    };
  };
  const edit = (fields: Record<string, string>): object => ({
    assignments: {
      assignments: Object.entries(fields).map(([name, value]) => ({ name, value })),
    },
  });
  const isAda = (leftValue: string): object => ({
    conditions: {
      conditions: [
        {
          leftValue,
          rightValue: 'Ada',
          operator: { type: 'string', operation: 'equals' },
        },
      ],
    },
  });
  const EDIT = edit({ who: '={{ $json.who }}', years: '={{ $json.age }}' });
  const EDITED = people.map(({ who, age }) => ({ who, years: age }));

  it('follows the fields through the steps after Edit Fields', async () => {
    const from = imported(
      row(
        ['Edit', 'set', EDIT],
        ['Only Ada', 'filter', isAda('={{ $json.who }}')],
        ['Again', 'set', edit({ person: '={{ $json.who }}' })],
      ),
    );
    const sample = one(
      saved(
        {
          Get: [task(people)],
          Edit: [task(EDITED)],
          'Only Ada': [task(EDITED.slice(0, 1))],
          Again: [task([{ person: 'Ada' }])],
        },
        {},
        'Again',
      ),
      from,
    );
    const { n8n, now } = await compare(from, sample);
    expect(n8n?.steps.map(({ name, result }) => [name, result])).toEqual([
      ['Get', 'untested'],
      ['Edit', 'same'],
      ['Only Ada', 'same'],
      ['Again', 'same'],
    ]);
    expect(n8n?.end.result).toBe('same');
    expect(JSON.parse(now?.text ?? '')).toEqual([{ person: 'Ada' }]);
  });

  it('does not take the way of an If for what the run ends with', async () => {
    const [ada] = EDITED;
    const ends = async (leftValue: string): Promise<TrialCase> => {
      const from = imported(row(['Edit', 'set', EDIT], ['Ada?', 'if', isAda(leftValue)]));
      const runData = {
        Go: [task([{ who: 'Ada' }])],
        Get: [task(people.slice(0, 1))],
        Edit: [task([ada])],
        'Ada?': [task([ada], [])],
      };
      return compare(from, one(saved(runData, {}, 'Ada?'), from));
    };
    const start = await ends("={{ $('Go').item.json.who }}");
    expect(start.n8n?.end).toMatchObject({ name: 'Edit', result: 'same' });
    expect(JSON.parse(start.now?.text ?? '')).toEqual(ada);
    // The value that the If asks for comes from a step that n8n does not have.
    const own = await ends('={{ $json.who }}');
    expect(own.n8n?.steps.map(({ result }) => result)).toEqual([
      'untested',
      'same',
      'same',
    ]);
    expect(own.n8n?.end.result).toBe('untested');
  });

  it('says when n8n ended with a node that is no step here', () => {
    const from = imported(
      row(['Edit', 'set', edit({ who: '={{ $json.who.toUpperCase() }}' })]),
    );
    const sample = one(
      saved({ Get: [task(people)], Edit: [task([{ who: 'ADA' }])] }, {}, 'Edit'),
      from,
    );
    expect(sample.fromN8n.end).toBeUndefined();
    expect(sample.notes).toEqual([
      'n8n ended with “Edit”, which is not a step here. What it gave is not compared.',
    ]);
  });
});
