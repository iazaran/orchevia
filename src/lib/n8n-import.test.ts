import { describe, expect, it } from 'vitest';
import webhook from '../test/n8n/webhook-if-slack.json';
import schedule from '../test/n8n/schedule-http-sheets.json';
import mail from '../test/n8n/mail-ai-draft.json';
import code from '../test/n8n/code.json';
import merge from '../test/n8n/merge-batches.json';
import sub from '../test/n8n/sub-workflow.json';
import odds from '../test/n8n/disabled-unknown.json';
import pinned from '../test/n8n/pinned.json';
import fieldsLast from '../test/n8n/edit-fields-last.json';
import fieldsLimit from '../test/n8n/edit-fields-limit.json';
import {
  readReport,
  reportMarkdown,
  RESULT_WORDS,
  withDone,
  type ImportLine,
} from './import-report';
import { MAX_N8N_TEXT } from './n8n-file';
import { fromN8n, prepareImportText, type N8nImport } from './n8n-import';
import { decodeDocument, type DeveloperNode } from './workflow-document';
import { validateWorkflowLocal, type Workflow } from './workflow';

const NOW = new Date('2026-12-24T09:00:00Z');
const read = (value: unknown): N8nImport => fromN8n(value, NOW);
const asWorkflow = ({ document }: N8nImport): Workflow =>
  decodeDocument(JSON.stringify(document), [], { implementation: 'p1' });
const line = ({ report }: N8nImport, name: string): ImportLine => {
  const found = report.lines.find((one) => one.name === name);
  if (found === undefined) throw new Error(`No line for ${name}`);
  return found;
};
const step = ({ document }: N8nImport, label: string): DeveloperNode => {
  const found = document.nodes.find((one) => one.label === label);
  if (found === undefined) throw new Error(`No step ${label}`);
  return found;
};
const ways = ({ document }: N8nImport): string[] =>
  document.edges.map((e) => `${e.from}>${e.to}${e.label ? `:${e.label}` : ''}`);
const said = (made: N8nImport, name: string): string => line(made, name).notes.join(' ');

type Spec = [
  name: string,
  type: string,
  parameters?: Record<string, unknown>,
  more?: Record<string, unknown>,
];
/** A workflow in a row, from a manual trigger. */
function row(...specs: Spec[]): N8nImport {
  const nodes = [['Go', 'manualTrigger'] as Spec, ...specs].map(
    ([name, type, parameters = {}, more = {}]): {
      name: string;
      [more: string]: unknown;
    } => ({
      name,
      type: type.includes('.') ? type : `n8n-nodes-base.${type}`,
      typeVersion: 3,
      parameters,
      ...more,
    }),
  );
  const connections = Object.fromEntries<unknown>(
    nodes
      .slice(1)
      .map(({ name }, at) => [
        nodes[at]?.name ?? '',
        { main: [[{ node: name, type: 'main', index: 0 }]] },
      ]),
  );
  return read({ name: 'Row', nodes, connections });
}
const LIST: Spec = ['News', 'rssFeedRead', { url: 'https://news.example/feed' }];
const TELL = (text: string): Spec => [
  'Tell',
  'slack',
  { text, channelId: { value: 'C1', cachedResultName: 'team' } },
];

const all = {
  webhook,
  schedule,
  mail,
  code,
  merge,
  sub,
  odds,
  pinned,
  fieldsLast,
  fieldsLimit,
};

describe('every import', () => {
  it.each(Object.entries(all))(
    '%s: one line for each node, valid steps',
    (_name, file) => {
      const made = read(file);
      const nodes = made.report.lines.filter(({ part }) => part === 'node');
      expect(nodes.map(({ name }) => name).sort()).toEqual(
        file.nodes.map(({ name }) => name).sort(),
      );
      const workflow = asWorkflow(made);
      expect(
        validateWorkflowLocal(workflow).filter((i) => i.severity === 'error'),
      ).toEqual([]);
      const ids = new Set(workflow.nodes.map(({ id }) => id));
      for (const one of made.report.lines) {
        for (const id of one.steps) expect(ids.has(id), `${one.name}: ${id}`).toBe(true);
        // Whoever has something to do reads what.
        if (one.result !== 'same') expect(one.notes.length, one.name).toBeGreaterThan(0);
        expect(one.notes.join(' ')).not.toMatch(/undefined|\[object|—|!/);
      }
      expect(new Set(made.report.lines.map(({ id }) => id)).size).toBe(
        made.report.lines.length,
      );
      // It can be stored and read again without a loss.
      const text = JSON.stringify(made.report);
      expect(readReport(JSON.parse(text) as unknown)).toEqual(made.report);
    },
  );

  it.each(Object.entries(all))(
    '%s: nothing that n8n did elsewhere can run',
    (_n, file) => {
      for (const node of asWorkflow(read(file)).nodes) {
        expect(node.config.executable).toBeUndefined();
        expect(node.config.scriptFile).toBeUndefined();
        // Whatever needs an account, a key, an AI or an app has to be chosen.
        if (
          ['agent', 'command', 'message', 'mcp', 'ticket', 'workflow'].includes(node.type)
        )
          expect(node.config.unfinished, node.label).toBeTruthy();
      }
    },
  );
});

describe('a line of the report', () => {
  it('says what works the same', () => {
    const made = read(webhook);
    expect(line(made, 'Large order?')).toMatchObject({
      kind: 'If',
      steps: ['large_order'],
      result: 'same',
      notes: [],
    });
    expect(step(made, 'Large order?').config.condition?.clauses).toEqual([
      { left: 'input.body_total', op: 'greater', right: '1000' },
    ]);
    expect(line(made, 'Nothing to do')).toMatchObject({ result: 'same', steps: [] });
    expect(ways(made)).toEqual([
      'start>large_order',
      'large_order>tell_sales:true',
      'large_order>end:false',
      'tell_sales>end',
    ]);
    expect(line(read(pinned), 'Newest two').result).toBe('same');
  });

  it('says what is a little different', () => {
    const made = read(schedule);
    expect(said(made, 'Get rates')).toMatch(/makes one item of each entry/);
    expect(said(made, 'Get rates')).toMatch(/options are not taken over: timeout/);
    expect(step(made, 'Get rates').config.retry).toEqual({
      maxAttempts: 4,
      delayMs: 5000,
    });
    expect(line(made, 'Time limit').notes[0]).toMatch(/after 300 seconds/);
    const batches = read(merge);
    expect(said(batches, 'Send a group')).toMatch(/in groups with a pause/);
    expect(line(batches, 'Order of the steps').result).toBe('different');
    const news = read(pinned);
    expect(said(news, 'Tell the team')).toMatch(/one message with a line for each item/);
    expect(step(news, 'Text for Tell the team').config.data).toEqual({
      source: '{{node.newest_two.output}}',
      changes: [{ op: 'text', template: '{{item.title}}: {{item.link}}' }],
    });
    // The error handling, the retries and the default values of a node.
    const other = row(
      [
        'Page',
        'httpRequest',
        { url: 'https://a.example' },
        {
          onError: 'continueRegularOutput',
          alwaysOutputData: true,
          retryOnFail: true,
          maxTries: 50,
          waitBetweenTries: 100_000,
        },
      ],
      TELL('Done'),
    );
    expect(said(other, 'Page')).toMatch(/goes on when this fails/);
    expect(said(other, 'Page')).toMatch(/up to 50 times. Orchevia tries up to 10 times/);
    expect(said(other, 'Page')).toMatch(/goes on with an empty item/);
  });

  it('says what has to be connected again, and never guesses it', () => {
    const made = read(webhook);
    expect(line(made, 'Tell sales').result).toBe('connect');
    expect(step(made, 'Tell sales').config).toMatchObject({
      message:
        'Order {{input.body_id}} from {{input.body_customer}}: {{input.body_total}} EUR',
      sendTo: 'inbox',
      unfinished: 'Choose who gets this message. In n8n it went to sales in Slack.',
    });
    expect(line(read(schedule), 'Get rates').result).toBe('connect');
    expect(step(read(schedule), 'Get rates').config.unfinished).toMatch(/Save the key/);
    const answers = read(mail);
    expect(line(answers, 'Write an answer').result).toBe('connect');
    expect(step(answers, 'Write an answer').config.unfinished).toBe(
      'Read the task and choose the AI for this step. In n8n it was gpt-4o-mini.',
    );
    expect(line(answers, 'OpenAI Chat Model')).toMatchObject({
      result: 'connect',
      steps: ['write_an_answer'],
    });
    const order = read(sub);
    expect(step(order, 'Write the invoice').config).toMatchObject({
      workflowInputs: { number: '{{input.orderId}}', name: '{{input.customer}}' },
      unfinished: expect.stringContaining('Import the workflow “Invoice”') as string,
    });
    expect(said(order, 'Write the invoice')).toMatch(/does not wait for that workflow/);
    // No name of an account and no id of a key comes along.
    for (const file of [webhook, schedule, mail]) {
      const text = JSON.stringify(read(file));
      expect(text).not.toMatch(/Slack of the shop|Rates key|bbbb2222|dddd4444/);
    }
  });

  it('says what is not supported, and what the person can do instead', () => {
    for (const [file, name, instead] of [
      [code, 'Tidy', /“Work on a list”/],
      [code, 'Older code', /does not have the n8n node “Function”/],
      [code, 'Save', /“Read or save a file”/],
      [merge, 'Same number', /does not join two lists/],
      [merge, 'In groups', /no loop over items/],
      [merge, 'Shop B', /reads several pages/],
      [odds, 'Convert', /somebody other than n8n/],
      [odds, 'Something newer', /does not have the n8n node “Brand New Thing”/],
      [odds, 'On another computer', /does not sign in to other computers/],
      [schedule, 'Add a row', /app for Google Sheets/],
      [mail, 'Save the draft', /app for Gmail/],
    ] as const) {
      const made = read(file);
      expect(line(made, name).result, name).toBe('unsupported');
      expect(step(made, name).config.unfinished, name).toMatch(instead);
    }
    expect(line(read(mail), 'Memory').notes[0]).toMatch(/does not remember/);
    // What it did in n8n is not lost.
    expect(said(read(schedule), 'Add a row')).toContain(
      '{{ $now.toISODate() }}, {{ $json.rates.USD }}',
    );
  });

  it('covers the whole workflow too', () => {
    expect(line(read(webhook), 'Switched on').notes[0]).toMatch(/Switch it off in n8n/);
    const made = read(schedule);
    expect(line(made, 'Time zone')).toMatchObject({ result: 'same' });
    expect(line(made, 'Error workflow').result).toBe('connect');
    expect(line(read(odds), 'Static data').result).toBe('unsupported');
    expect(line(read(pinned), 'Pinned data').result).toBe('different');
    expect(line(read(pinned), 'Time zone').notes[0]).toMatch(/does not say which/);
  });

  it('names what is off, only a note, or never ran', () => {
    const made = read(odds);
    expect(line(made, 'Old check')).toMatchObject({ steps: [], result: 'same' });
    expect(said(made, 'Sticky Note')).toContain('Ask Mia before you change this');
    expect(said(made, 'Never reached')).toMatch(/never ran there/);
    expect(ways(made)[0]).toBe('start>convert');
  });
});

describe('what an expression reads', () => {
  it('names one that nobody can follow, and stops there', () => {
    const made = row(LIST, TELL('={{ $json.title.toUpperCase() }} of {{ $json.link }}'));
    const { config } = step(made, 'Tell');
    expect(config.message).toBe('[[ $json.title.toUpperCase() ]] of {{item.link}}');
    expect(config.unfinished).toContain('{{ $json.title.toUpperCase() }}');
    expect(line(made, 'Tell').result).toBe('connect');
  });

  it('follows values through a Set node, a disabled node and an If node', () => {
    const made = row(
      [
        'Ask',
        'executeWorkflowTrigger',
        { workflowInputs: { values: [{ name: 'who' }] } },
      ],
      [
        'Values',
        'set',
        {
          assignments: {
            assignments: [
              { name: 'greeting', value: '=Hello {{ $json.who }}', type: 'string' },
              { name: 'team', value: 'sales', type: 'string' },
            ],
          },
        },
      ],
      ['Off', 'code', {}, { disabled: true }],
      [
        'Which team?',
        'if',
        {
          conditions: {
            conditions: [
              {
                leftValue: '={{ $json.team }}',
                rightValue: 'sales',
                operator: { type: 'string', operation: 'equals' },
              },
            ],
          },
        },
      ],
      TELL('={{ $json.greeting }} from {{ $json.team }}'),
    );
    expect(step(made, 'Tell').config.message).toBe(
      'Hello {{input.who}} from {{input.team}}',
    );
    expect(made.document.inputs).toEqual([
      { name: 'who', label: 'who', required: true },
      { name: 'team', label: 'team', default: 'sales' },
    ]);
  });

  it('takes a field out of an answer before the step that needs it', () => {
    const made = row(
      ['Order', 'httpRequest', { url: 'https://a.example/1' }],
      [
        'Paid?',
        'if',
        {
          conditions: {
            conditions: [
              {
                leftValue: '={{ $json.state.paid }}',
                operator: { type: 'boolean', operation: 'true', singleValue: true },
              },
            ],
          },
        },
      ],
    );
    expect(step(made, 'state.paid for Paid?').config.data).toEqual({
      source: '{{node.order.output}}',
      changes: [{ op: 'take', path: 'state.paid' }],
    });
    expect(step(made, 'Paid?').config.condition?.clauses).toEqual([
      { left: 'node.paid_state_paid.output', op: 'equals', right: 'true' },
    ]);
    expect(line(made, 'Paid?').steps).toEqual(['paid', 'paid_state_paid']);
    expect(said(made, 'Paid?')).toMatch(/missing or a list comes in, the run stops/);
  });

  it('keeps the items that a filter keeps, and ends when none is left', () => {
    const made = row(
      LIST,
      [
        'By Ada',
        'filter',
        {
          conditions: {
            options: { caseSensitive: true },
            conditions: [
              {
                leftValue: '={{ $json.creator }}',
                rightValue: 'Ada',
                operator: { type: 'string', operation: 'equals' },
              },
            ],
            combinator: 'and',
          },
        },
      ],
      TELL('={{ $json.title }}'),
    );
    expect(step(made, 'By Ada').config.data?.changes).toEqual([
      { op: 'keep', field: 'author', test: 'is', value: 'Ada' },
    ]);
    expect(ways(made)).toEqual(
      expect.arrayContaining([
        'by_ada>by_ada_left',
        'by_ada_left>end:false',
        'by_ada_left>tell_text:true',
      ]),
    );
    expect(line(made, 'By Ada').steps).toEqual(['by_ada', 'by_ada_left']);
  });

  it('keeps the code 7 apart from 007, and compares numbers as numbers', () => {
    const changes = (type: string, operation: string, rightValue: string): unknown =>
      step(
        row(
          LIST,
          [
            'Some',
            'filter',
            {
              conditions: {
                conditions: [
                  {
                    leftValue: '={{ $json.title }}',
                    rightValue,
                    operator: { type, operation },
                  },
                ],
              },
            },
          ],
          TELL('={{ $json.title }}'),
        ),
        'Some',
      ).config.data?.changes;
    const keep = { op: 'keep', field: 'title', value: '7' };
    expect(changes('string', 'equals', '7')).toEqual([
      { ...keep, test: 'is', exact: true },
    ]);
    expect(changes('string', 'notEquals', '7')).toEqual([
      { ...keep, test: 'isNot', exact: true },
    ]);
    expect(changes('string', 'contains', '7')).toEqual([{ ...keep, test: 'contains' }]);
    expect(changes('number', 'equals', '7')).toEqual([{ ...keep, test: 'is' }]);
    expect(changes('string', 'equals', 'Ada')).toEqual([
      { ...keep, test: 'is', value: 'Ada' },
    ]);
  });

  it('never leaves out what an expression does to a text', () => {
    const asks = (leftValue: string): N8nImport =>
      row([
        'Known?',
        'if',
        {
          conditions: {
            conditions: [
              {
                leftValue,
                rightValue: 'AB12',
                operator: { type: 'string', operation: 'equals' },
              },
            ],
          },
        },
      ]);
    for (const more of [
      '.replaceAll("-", "")',
      `.replaceAll("'", "")`,
      '.replaceAll("\\u0027", "")',
    ]) {
      const made = asks(`={{ String($json.code ?? "")${more} }}`);
      expect(line(made, 'Known?').result).toBe('unsupported');
      expect(step(made, 'Known?').config.unfinished).toContain('replaceAll');
    }
    const plain = asks('={{ String($json.code ?? "") }}');
    expect(step(plain, 'Known?').config.condition?.clauses).toEqual([
      { left: 'input.code', op: 'equals', right: 'AB12' },
    ]);
  });

  it('gives each field of a start its own question', () => {
    const made = row(
      TELL(
        '={{ $json.body.order.id }}/{{ $json.body.order_id }}/{{ $json.body.order.id }}',
      ),
    );
    expect(step(made, 'Tell').config.message).toBe(
      '{{input.body_order_id}}/{{input.body_order_id_2}}/{{input.body_order_id}}',
    );
    expect(made.report.inputs).toEqual([
      { input: 'body_order_id', node: 'Go', field: 'body.order.id' },
      { input: 'body_order_id_2', node: 'Go', field: 'body.order_id' },
    ]);
    // A long name keeps what makes it another one.
    const long = 'a'.repeat(70);
    const two = row(TELL(`={{ $json.${long}b }}/{{ $json.${long}c }}`));
    expect(two.document.inputs?.map(({ name }) => name)).toEqual([
      'a'.repeat(60),
      `${'a'.repeat(58)}_2`,
    ]);
    // A value that a node sets is not the field of the start with this name.
    const set = row(
      [
        'Fixed',
        'set',
        {
          assignments: { assignments: [{ name: 'code', value: 'A', type: 'string' }] },
        },
      ],
      TELL(`={{ $json.code }}/{{ $('Go').item.json.code }}`),
    );
    expect(set.report.inputs).toEqual([
      { input: 'code', node: 'Fixed', field: 'code' },
      { input: 'code_2', node: 'Go', field: 'code' },
    ]);
  });

  it('does not do a test of n8n that it does not have', () => {
    const test = (operator: object, options: object = {}): N8nImport =>
      row(LIST, [
        'Some',
        'filter',
        {
          conditions: {
            options,
            conditions: [
              { leftValue: '={{ $json.title }}', rightValue: 'Bread', operator },
            ],
          },
        },
      ]);
    const regex = test({ type: 'string', operation: 'regex' });
    expect(line(regex, 'Some').result).toBe('unsupported');
    expect(step(regex, 'Some').config.unfinished).toMatch(/with “regex” and Bread/);
    const loose = test({ type: 'string', operation: 'equals' }, { caseSensitive: false });
    expect(step(loose, 'Some').config.unfinished).toMatch(/ignores capital letters/);
    // Each item goes its own way in n8n.
    const split = row(LIST, [
      'Which?',
      'if',
      {
        conditions: {
          conditions: [
            {
              leftValue: '={{ $json.title }}',
              rightValue: 'x',
              operator: { type: 'string', operation: 'equals' },
            },
          ],
        },
      },
    ]);
    expect(step(split, 'Which?').config.unfinished).toMatch(/each item its own way/);
  });

  it('never takes the first item of a list for the one that n8n is at', () => {
    const some = (left: string): N8nImport =>
      row(LIST, [
        'Some',
        'filter',
        {
          conditions: {
            conditions: [
              {
                leftValue: left,
                rightValue: 'Bread',
                operator: { type: 'string', operation: 'equals' },
              },
            ],
          },
        },
      ]);
    expect(line(some('={{ $json.title }}'), 'Some').result).toBe('same');
    for (const one of ['$input.first()', '$input.last()', "$('News').first()"]) {
      const made = some(`={{ ${one}.json.title }}`);
      expect(line(made, 'Some').result, one).toBe('unsupported');
      expect(step(made, 'Some').config.unfinished, one).toContain(one);
    }
    // The same in a message, which has one line for each item.
    const tell = row(LIST, TELL('={{ $json.title }} of {{ $input.first().json.title }}'));
    expect(step(tell, 'Tell').config.unfinished).toContain('$input.first().json.title');
    // With one item it is the same.
    const start = row(TELL('={{ $input.first().json.code }}'));
    expect(step(start, 'Tell').config.message).toBe('{{input.code}}');
    const page: Spec = ['Page', 'httpRequest', { url: 'https://a.example' }];
    // Nobody knows how many items a web address gives, so the person decides.
    for (const one of ['$input.first()', '$input.last()', "$('Page').last()"]) {
      for (const what of [`${one}.json.code`, `JSON.stringify(${one}.json)`]) {
        const made = row(page, TELL(`={{ ${what} }}`));
        expect(step(made, 'Tell').config.unfinished, what).toContain(one);
      }
      // An AI never gets the whole answer in the place of one item.
      const ai: Spec = [
        'Judge',
        '@n8n/n8n-nodes-langchain.agent',
        { text: `={{ ${one}.json.data }}` },
      ];
      const { unfinished, prompt } = step(row(page, ai), 'Judge').config;
      expect(unfinished, one).toContain(one);
      expect(prompt, one).not.toContain('node.page');
    }
  });

  it('gives an AI no more fields than its task had', () => {
    const judge = (...specs: Spec[]): N8nImport => row(...specs);
    const JUDGE = (text: string): Spec => [
      'Judge',
      '@n8n/n8n-nodes-langchain.agent',
      { text },
    ];
    const page: Spec = ['Page', 'httpRequest', { url: 'https://a.example' }];
    const some = judge(page, JUDGE('={{ JSON.stringify($json, ["id"]) }}'));
    expect(step(some, 'Judge').config.unfinished).toContain(
      'JSON.stringify($json, ["id"])',
    );
    expect(step(some, 'Judge').config.prompt).not.toContain('node.page');
    const all = judge(page, JUDGE('={{ JSON.stringify($json, null, 2) }}'));
    expect(step(all, 'Judge').config.prompt).toBe('{{node.page.output}}');

    // One question for a list has the fields that the task names, and no others.
    const list = judge(LIST, JUDGE('=Is {{ $json.title }} ({{ $json.link }}) good?'));
    const fields = step(list, 'Fields for Judge');
    expect(fields.config.data).toEqual({
      source: '{{node.news.output}}',
      changes: [{ op: 'fields', fields: [{ from: 'title' }, { from: 'link' }] }],
    });
    expect(step(list, 'Judge').config.prompt).toBe(
      `Is {{node.${fields.key}.output}} ({{node.${fields.key}.output}}) good?`,
    );
    expect(ways(list)).toContain(`${fields.key}>judge`);
    expect(said(list, 'Judge')).toContain(
      'gives it all items with the fields that the task names',
    );
    const every = judge(LIST, JUDGE('={{ JSON.stringify($json) }}'));
    expect(step(every, 'Judge').config.prompt).toBe('{{node.news.output}}');
  });

  it('does not lose or mix up what a Set node adds to an item', () => {
    const page: Spec = ['Page', 'httpRequest', { url: 'https://a.example' }];
    const add = (name: string, value: string): Spec => [
      'Add',
      'set',
      {
        includeOtherFields: true,
        assignments: { assignments: [{ name, value, type: 'object' }] },
      },
    ];
    const missing = (spec: Spec, text: string): string => {
      const made = row(page, spec, TELL(`={{ ${text} }}`));
      return step(made, 'Tell').config.unfinished ?? '';
    };
    // The whole item has the new field too, which the page does not have.
    expect(missing(add('note', 'Hi'), 'JSON.stringify($json)')).toContain('$json');
    expect(missing(add('a', '{"b":1}'), '$json.a.b')).toContain('$json.a.b');
    expect(missing(add('a.b', '1'), 'JSON.stringify($json.a)')).toContain('$json.a');
    expect(missing(add('a.b', '1'), '$json.a')).toContain('$json.a');
    const other = row(page, add('note', 'Hi'), TELL('={{ $json.code }}'));
    expect(step(other, 'Text for Tell').config.data?.changes).toEqual([
      { op: 'text', template: '{{item.code}}' },
    ]);
  });

  it('gives the AI the tools, the form and the first words that it had', () => {
    const made = read({
      nodes: [
        { name: 'Go', type: 'n8n-nodes-base.manualTrigger' },
        {
          name: 'Judge',
          type: '@n8n/n8n-nodes-langchain.agent',
          parameters: { text: 'Is this good?', options: { maxIterations: 3 } },
        },
        {
          name: 'Shape',
          type: '@n8n/n8n-nodes-langchain.outputParserStructured',
          parameters: { jsonSchemaExample: '{"good": true}' },
        },
        { name: 'Search', type: '@n8n/n8n-nodes-langchain.toolSerpApi' },
        {
          name: 'Good?',
          type: 'n8n-nodes-base.if',
          typeVersion: 2,
          parameters: {
            conditions: {
              conditions: [
                {
                  leftValue: '={{ $json.output.good }}',
                  operator: { type: 'boolean', operation: 'true' },
                },
              ],
            },
          },
        },
      ],
      connections: {
        Go: { main: [[{ node: 'Judge', type: 'main', index: 0 }]] },
        Shape: {
          ai_outputParser: [[{ node: 'Judge', type: 'ai_outputParser', index: 0 }]],
        },
        Search: { ai_tool: [[{ node: 'Judge', type: 'ai_tool', index: 0 }]] },
        Judge: { main: [[{ node: 'Good?', type: 'main', index: 0 }]] },
      },
    });
    const { config } = step(made, 'Judge');
    expect(config.prompt).toBe(
      'Is this good?\n\nAnswer only with JSON, like this form or example:\n{"good": true}',
    );
    expect(config.unfinished).toMatch(/could use: Search/);
    expect(said(made, 'Judge')).toMatch(/options were not taken over: maxIterations/);
    expect(line(made, 'Shape').notes[0]).toMatch(/can ask again. Orchevia does not/);
    expect(line(made, 'Search').result).toBe('unsupported');
    expect(step(made, 'good for Good?').config.data?.changes).toEqual([
      { op: 'take', path: 'good' },
    ]);
  });
});

describe('an Edit Fields node that keeps only some fields', () => {
  const PICKS = [{ from: 'origin' }, { from: 'headers.User-Agent', to: 'User-Agent' }];

  it('is a step of its own at the end, and the report names it', () => {
    const made = read(fieldsLast);
    expect(step(made, 'Edit Fields')).toMatchObject({
      key: 'edit_fields',
      type: 'data',
      config: {
        data: {
          source: '{{node.get_response.output}}',
          changes: [{ op: 'fields', fields: PICKS }],
        },
      },
    });
    expect(ways(made)).toEqual([
      'start>get_response',
      'get_response>edit_fields',
      'edit_fields>end',
    ]);
    expect(line(made, 'Edit Fields')).toMatchObject({
      name: 'Edit Fields',
      steps: ['edit_fields'],
      gives: { as: 'items' },
    });
  });

  it('gives its own output to the list step after it', () => {
    const made = read(fieldsLimit);
    expect(step(made, 'Edit Fields').config.data?.source).toBe(
      '{{node.get_response.output}}',
    );
    expect(step(made, 'Keep one').config.data).toEqual({
      source: '{{node.edit_fields.output}}',
      changes: [{ op: 'first', count: 1 }],
    });
  });

  const GET: Spec = ['Get', 'httpRequest', { url: 'https://a.example' }];
  const edit = (
    fields: Record<string, string>,
    parameters: Record<string, unknown> = {},
    more: Record<string, unknown> = {},
    name = 'Edit',
  ): Spec => [
    name,
    'set',
    {
      assignments: {
        assignments: Object.entries(fields).map(([to, value]) => ({ name: to, value })),
      },
      ...parameters,
    },
    { typeVersion: 3.4, ...more },
  ];
  const EDIT = edit({ origin: '={{ $json.origin }}', who: '={{ $json.user.name }}' });
  const HARD = edit({ origin: '={{ $json.origin.trim() }}', who: '={{ $json.who }}' });
  const LIMIT: Spec = ['Limit', 'limit'];
  const asks = (leftValue: string): Record<string, unknown> => ({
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
  /** The nodes with these ways, each with its outputs in order. */
  const net = (specs: Spec[], to: Record<string, string[][]>): N8nImport =>
    read({
      name: 'Net',
      nodes: [['Go', 'manualTrigger'] as Spec, ...specs].map(
        ([name, type, parameters = {}, more = {}]) => ({
          name,
          type: type.includes('.') ? type : `n8n-nodes-base.${type}`,
          parameters,
          ...more,
        }),
      ),
      connections: Object.fromEntries(
        Object.entries(to).map(([from, outputs]) => [
          from,
          { main: outputs.map((names) => names.map((node) => ({ node }))) },
        ]),
      ),
    });
  const sourceOf = (made: N8nImport, label: string): string =>
    step(made, label).config.data?.source ?? '';
  const OWN = '{{node.edit.output}}';

  it.each<[string, Spec, unknown]>([
    [
      'sort',
      ['Next', 'sort', { sortFieldsUi: { sortField: [{ fieldName: 'who' }] } }],
      { op: 'sort', field: 'who' },
    ],
    [
      'filter',
      ['Next', 'filter', asks('={{ $json.who }}')],
      { op: 'keep', field: 'who', test: 'is', value: 'Ada' },
    ],
    [
      'remove duplicates',
      ['Next', 'removeDuplicates', { compare: 'selectedFields', fieldsToCompare: 'who' }],
      { op: 'unique', field: 'who' },
    ],
    [
      'split out',
      ['Next', 'splitOut', { fieldToSplitOut: 'who' }],
      { op: 'take', path: 'who' },
    ],
  ])('gives its own output to %s', (_name, next, change) => {
    const made = row(GET, EDIT, next);
    expect(step(made, 'Next').config).toEqual({
      data: { source: OWN, changes: [change] },
    });
    // A field that is gone cannot come back.
    const gone = JSON.parse(JSON.stringify(next).replace(/who/g, 'url')) as Spec;
    expect(step(row(GET, EDIT, gone), 'Next').config.unfinished).toMatch(/url/);
  });

  it('says which values n8n would also turn into another type', () => {
    const typed = (type: string, more: Record<string, unknown> = {}): N8nImport =>
      row(GET, [
        'Edit',
        'set',
        {
          assignments: {
            assignments: [
              { name: 'price', value: '={{ $json.price }}', type },
              { name: 'who', value: '={{ $json.who }}', type: 'string' },
            ],
          },
          ...more,
        },
        { typeVersion: 3.4 },
      ]);
    for (const type of ['number', 'boolean', 'array', 'object']) {
      const made = typed(type);
      expect(line(made, 'Edit').result, type).toBe('different');
      expect(said(made, 'Edit')).toContain('n8n changes the type of price, such as');
      expect(step(made, 'Edit').config.data?.changes).toEqual([
        { op: 'fields', fields: [{ from: 'price' }, { from: 'who' }] },
      ]);
    }
    expect(said(typed('string'), 'Edit')).not.toContain('changes the type');

    // Older nodes say it another way, and the first one left a value as it was.
    const older = (typeVersion: number, parameters: Record<string, unknown>): N8nImport =>
      row(GET, ['Edit', 'set', parameters, { typeVersion }]);
    const two = {
      keepOnlySet: true,
      values: { number: [{ name: 'price', value: '={{ $json.price }}' }] },
    };
    expect(said(older(2, two), 'Edit')).toContain('changes the type of price');
    expect(said(older(1, two), 'Edit')).not.toContain('changes the type');
    const three = {
      include: 'none',
      fields: {
        values: [
          { name: 'price', type: 'numberValue', numberValue: '={{ $json.price }}' },
        ],
      },
    };
    expect(said(older(3, three), 'Edit')).toContain('changes the type of price');
  });

  it('gives its own output to whatever reads single fields behind it', () => {
    const made = net(
      [
        GET,
        EDIT,
        LIMIT,
        ['Ada?', 'if', asks('={{ $json.who }}')],
        TELL('={{ $json.who }}: {{ $json.origin }}'),
        ['Judge', '@n8n/n8n-nodes-langchain.agent', { text: '={{ $json.who }}' }],
        ['All', 'aggregate', { aggregate: 'aggregateAllItemData' }],
        ['Sum up', '@n8n/n8n-nodes-langchain.agent', { text: '={{ $json.data }}' }],
      ],
      {
        Go: [['Get']],
        Get: [['Edit']],
        Edit: [['Limit', 'Ada?', 'Judge', 'All']],
        'Ada?': [['Tell'], []],
        All: [['Sum up']],
      },
    );
    expect(sourceOf(made, 'Limit')).toBe(OWN);
    expect(sourceOf(made, 'who for Ada?')).toBe(OWN);
    expect(sourceOf(made, 'Text for Tell')).toBe(OWN);
    expect(step(made, 'Text for Tell').config.data?.changes).toEqual([
      { op: 'text', template: '{{item.who}}: {{item.origin}}' },
    ]);
    expect(sourceOf(made, 'who for Judge')).toBe(OWN);
    expect(step(made, 'Sum up').config.prompt).toBe(OWN);
    // By its name too, and never a field that it left out.
    const named = (path: string): N8nImport =>
      row(GET, EDIT, LIMIT, TELL(`={{ $('Edit').item.json.${path} }}`));
    expect(sourceOf(named('who'), 'who for Tell')).toBe(OWN);
    expect(step(named('url'), 'Tell').config.unfinished).toContain('json.url');
  });

  it('is no step when only single fields of it are read', () => {
    const made = row(GET, EDIT, TELL('={{ $json.who }}'));
    expect(line(made, 'Edit')).toMatchObject({ steps: [], result: 'different' });
    expect(sourceOf(made, 'Text for Tell')).toBe('{{node.get.output}}');
    expect(said(made, 'Edit')).not.toMatch(/When the run ends here/);
  });

  it.each<[string, Spec[]]>([
    ['a node that does nothing', [['Rest', 'noOp']]],
    ['a node that is off', [['Rest', 'limit', {}, { disabled: true }]]],
    ['a wait', [['Rest', 'wait', { amount: 5 }, { typeVersion: 1.1 }]]],
    ['an approval', [['Rest', 'slack', { operation: 'sendAndWait' }]]],
    ['an If', [['Rest', 'if', asks('={{ $json.who }}')]]],
    [
      'one way of an If',
      [['Rest', 'if', asks('={{ $json.who }}')], TELL('={{ $json.who }}')],
    ],
  ])('is a step when the run can end behind %s', (_name, rest) => {
    const made = row(GET, EDIT, ...rest);
    expect(line(made, 'Edit').steps).toEqual(['edit']);
    expect(sourceOf(made, 'Edit')).toBe('{{node.get.output}}');
  });

  it('follows two of them, a new name and a feed', () => {
    const second = edit({ person: '={{ $json.who }}' }, {}, {}, 'Again');
    const two = row(GET, EDIT, second);
    expect(ways(two)).toEqual(['start>get', 'get>edit', 'edit>again', 'again>end']);
    expect(step(two, 'Again').config.data).toEqual({
      source: OWN,
      changes: [{ op: 'fields', fields: [{ from: 'who', to: 'person' }] }],
    });
    const feed = row(
      LIST,
      edit({ title: '={{ $json.title }}', day: '={{ $json.isoDate }}' }),
      LIMIT,
    );
    expect(step(feed, 'Edit').config.data?.changes).toEqual([
      { op: 'fields', fields: [{ from: 'title' }, { from: 'date', to: 'day' }] },
    ]);
    // Its own names are those of n8n, so nothing is renamed any more.
    expect(line(feed, 'Edit').gives).toEqual({ as: 'items', list: true });
    expect(line(feed, 'Limit').gives).toEqual({ as: 'items', list: true });
    // One item of a list is still a list.
    const first = row(LIST, LIMIT, edit({ title: '={{ $json.title }}' }), [
      'Ada?',
      'if',
      asks('={{ $json.title }}'),
    ]);
    expect(line(first, 'Edit').gives).toEqual({ as: 'items', list: true });
    expect(step(first, 'title for Ada?').config.data).toEqual({
      source: OWN,
      changes: [{ op: 'take', path: '[0].title' }],
    });
  });

  it('is a step on its own branch only, and inside a way back', () => {
    const branch = net([GET, EDIT, TELL('={{ $json.url }}')], {
      Go: [['Get']],
      Get: [['Edit', 'Tell']],
    });
    expect(ways(branch)).toEqual(
      expect.arrayContaining(['get>edit', 'edit>end', 'get>tell_text', 'tell>end']),
    );
    expect(sourceOf(branch, 'Text for Tell')).toBe('{{node.get.output}}');
    const back = net([GET, EDIT, ['Ada?', 'if', asks('={{ $json.who }}')], LIMIT], {
      Go: [['Get']],
      Get: [['Edit']],
      Edit: [['Ada?']],
      'Ada?': [['Get'], ['Limit']],
    });
    expect(ways(back)).toEqual(
      expect.arrayContaining(['ada>get:true', 'ada>limit:false']),
    );
    expect(sourceOf(back, 'Limit')).toBe(OWN);
    // Orchevia has no loop over items, so the run stops at it as before.
    const items = net([GET, ['Each', 'splitInBatches'], EDIT, TELL('Done')], {
      Go: [['Get']],
      Get: [['Each']],
      Each: [['Tell'], ['Edit']],
      Edit: [['Each']],
    });
    expect(step(items, 'Each').config.unfinished).toMatch(/no loop over items/);
    expect(line(items, 'Edit').steps).toEqual([]);
  });

  it('goes past one that is off', () => {
    const off = edit({ a: '={{ $json.a }}' }, {}, { disabled: true });
    expect(ways(row(GET, off))).toEqual(['start>get', 'get>end']);
    expect(line(row(GET, off), 'Edit')).toMatchObject({ steps: [], result: 'same' });
    expect(sourceOf(row(GET, off, LIMIT), 'Limit')).toBe('{{node.get.output}}');
  });

  const ENDS = /When the run ends here, the result is that of the step before/;
  const COMES_BACK = /Fields that n8n leaves out here are still in that result/;
  it.each<[string, Spec]>([
    ['an expression that does more than read', HARD],
    ['a fixed value', edit({ origin: '={{ $json.origin }}', kind: 'web' })],
    ['a whole object', edit({}, { mode: 'raw', jsonOutput: '={ "a": {{ $json.a }} }' })],
    ['a name with a path', edit({ 'user.name': '={{ $json.who }}' })],
    ['only the first item', edit({ a: '={{ $json.a }}' }, {}, { executeOnce: true })],
    ['nothing at all', edit({})],
  ])('says plainly what is lost at the end with %s', (_name, last) => {
    const made = row(GET, last);
    expect(ways(made)).toEqual(['start>get', 'get>end']);
    expect(line(made, 'Edit')).toMatchObject({ steps: [], result: 'unsupported' });
    expect(said(made, 'Edit')).toMatch(ENDS);
    expect(said(made, 'Edit')).toMatch(COMES_BACK);
    expect(made.notes.join(' ')).toMatch(COMES_BACK);
    // A list step after it does not take the step before instead.
    expect(step(row(GET, last, LIMIT), 'Limit').config).toMatchObject({
      data: { source: '' },
      unfinished: 'Choose the list that this step works on.',
    });
  });

  it('keeps what the first of two selects when nobody can follow the second', () => {
    const made = row(
      GET,
      EDIT,
      edit({ who: '={{ $json.who.trim() }}' }, {}, {}, 'Again'),
    );
    expect(ways(made)).toEqual(['start>get', 'get>edit', 'edit>end']);
    expect(line(made, 'Edit').steps).toEqual(['edit']);
    expect(line(made, 'Again').result).toBe('unsupported');
  });

  it('does not take away fields that n8n keeps', () => {
    const others = { includeOtherFields: true };
    const read = { who: '={{ $json.user.name }}' };
    for (const kept of [
      edit(read, others),
      // The versions before 3.3 keep them unless the file says something else.
      edit(read, {}, { typeVersion: 3.2 }),
      edit(read, { include: 'all' }, { typeVersion: 3 }),
    ]) {
      const made = row(GET, kept);
      expect(line(made, 'Edit')).toMatchObject({ steps: [], result: 'unsupported' });
      expect(said(made, 'Edit')).toMatch(ENDS);
      expect(said(made, 'Edit')).not.toMatch(COMES_BACK);
    }
    const none = row(GET, edit(read, { include: 'none' }, { typeVersion: 3.2 }));
    expect(line(none, 'Edit').steps).toEqual(['edit']);
    // It changes nothing, so nothing is lost.
    const same = row(GET, edit({}, others));
    expect(line(same, 'Edit').result).toBe('different');
    expect(said(same, 'Edit')).not.toMatch(ENDS);
  });

  it('says it also where no fields can come back', () => {
    for (const made of [
      row(edit({ kind: 'web' })),
      row(TELL('Hi'), edit({ ok: '={{ $json.ok }}' })),
    ]) {
      expect(said(made, 'Edit')).toMatch(ENDS);
      expect(said(made, 'Edit')).not.toMatch(COMES_BACK);
    }
    // Values of a start that an If reads are no result.
    const values = row(
      edit({ who: 'Ada' }),
      ['Ada?', 'if', asks('={{ $json.who }}')],
      TELL('Hi'),
    );
    expect(line(values, 'Edit').result).toBe('different');
    expect(said(values, 'Edit')).not.toMatch(ENDS);
  });

  it('stops at a page that is no JSON instead of making empty records', () => {
    const made = row(GET, edit({ page: '={{ $json.data }}' }));
    expect(step(made, 'Edit').config.data).toEqual({
      source: '{{node.get.output}}',
      read: 'json',
      changes: [{ op: 'fields', fields: [{ from: 'data', to: 'page' }] }],
    });
    expect(said(made, 'Edit')).toMatch(/When the answer is not JSON, the run stops here/);
  });
});

describe('how it started in n8n', () => {
  it('makes a proposal that is off, and keeps the time zone', () => {
    const made = read(schedule);
    expect(made.report.starts).toEqual([
      {
        line: line(made, 'Every weekday').id,
        start: { by: 'time', at: { kind: 'cron', expr: '30 7 * * 1,2,3,4,5' } },
        timezone: 'Europe/Brussels',
      },
    ]);
    expect(said(made, 'Every weekday')).toMatch(/It is off/);
    // Nothing of it is in the workflow.
    expect(JSON.stringify(made.document)).not.toMatch(/30 7|Brussels|schedule/i);
  });

  const start = (type: string, parameters: object, settings = {}): N8nImport =>
    read({
      nodes: [
        { name: 'When', type: `n8n-nodes-base.${type}`, typeVersion: 1.2, parameters },
        { name: 'Rest', type: 'n8n-nodes-base.wait', typeVersion: 1.1, parameters: {} },
      ],
      connections: { When: { main: [[{ node: 'Rest', type: 'main', index: 0 }]] } },
      settings,
    });
  const every = (rule: object): N8nImport =>
    start('scheduleTrigger', { rule: { interval: [rule] } });

  it.each([
    [
      { field: 'minutes', minutesInterval: 15 },
      { kind: 'interval', everySecs: 900 },
    ],
    [{ field: 'seconds' }, { kind: 'interval', everySecs: 60 }],
    [
      { field: 'hours', hoursInterval: 6 },
      { kind: 'cron', expr: '0 */6 * * *' },
    ],
    [
      { field: 'hours', hoursInterval: 5 },
      { kind: 'interval', everySecs: 18_000 },
    ],
    [
      { triggerAtHour: 9, triggerAtMinute: 5 },
      { kind: 'daily', hour: 9, minute: 5 },
    ],
    [
      { field: 'months', triggerAtDayOfMonth: 3, triggerAtHour: 6 },
      { kind: 'cron', expr: '0 6 3 * *' },
    ],
    [
      { field: 'cronExpression', expression: '0 30 8 * * 1' },
      { kind: 'cron', expr: '30 8 * * 1' },
    ],
  ])('reads the rule %o', (rule, at) => {
    expect(every(rule).report.starts.map((one) => one.start)).toEqual([
      { by: 'time', at },
    ]);
  });

  it.each([
    [{ field: 'days', daysInterval: 3 }, /every 3 days. Orchevia has no such rule/],
    [{ field: 'weeks', weeksInterval: 2 }, /every 2 weeks/],
    [{ field: 'months', monthsInterval: 6 }, /every 6 months/],
    [{ field: 'cronExpression', expression: '*/10 * * * * *' }, /at most once a minute/],
    [{ field: 'cronExpression', expression: '0 0 9 * * 1 3' }, /cannot read this rule/],
    [
      { field: 'hours', hoursInterval: 5, triggerAtMinute: '={{ 5 }}' },
      /cannot read this rule/,
    ],
    [{ field: 'days', daysInterval: '={{ $vars.days }}' }, /cannot read this rule/],
    [{ field: 'minutes', minutesInterval: 2.5 }, /cannot read this rule/],
    [{ field: 'weeks', triggerAtDay: '={{ day }}' }, /cannot read this rule/],
    [{ field: 'weeks', triggerAtDay: [2, 9] }, /cannot read this rule/],
    [{ field: 'months', monthsInterval: 0 }, /cannot read this rule/],
    [{ field: 'weeks', weeksInterval: 1.3 }, /cannot read this rule/],
    [{ field: 'cronExpression', expression: 'whenever' }, /cannot read this rule/],
    [{ field: 'hours', hoursInterval: '={{ 3 }}' }, /cannot read this rule/],
  ])('makes no proposal for %o', (rule, why) => {
    const made = every(rule);
    expect(made.report.starts).toEqual([]);
    expect(line(made, 'When').result).toBe('unsupported');
    expect(said(made, 'When')).toMatch(why);
  });

  it.each(['0 9 * * 1, 3', '0 0 9 * * 1 , 3'])(
    'preserves spaced lists in %s',
    (expression) => {
      expect(
        every({ field: 'cronExpression', expression }).report.starts[0]?.start,
      ).toEqual({ by: 'time', at: { kind: 'cron', expr: '0 9 * * 1,3' } });
    },
  );

  it('reports a minute that the interval cannot keep', () => {
    const made = every({ field: 'hours', hoursInterval: 5, triggerAtMinute: 30 });
    expect(said(made, 'When')).toMatch(/minute 30/);
    expect(made.report.starts[0]?.start).toEqual({
      by: 'time',
      at: { kind: 'interval', everySecs: 18000 },
    });
  });

  it('says when the file does not name the hour', () => {
    expect(said(every({ field: 'days' }), 'When')).toMatch(/does not name the hour/);
  });

  it('does not open the computer to the internet', () => {
    for (const type of ['webhook', 'formTrigger']) {
      const made = start(type, {});
      expect(made.report.starts).toEqual([]);
      expect(said(made, 'When')).toMatch(/does not open your computer/);
    }
    expect(said(start('stripeTrigger', {}), 'When')).toMatch(/cannot start by itself/);
  });

  it('maps a mail, a feed, a folder and a failure to what Orchevia has', () => {
    expect(read(mail).report.starts[0]?.start).toEqual({ by: 'event', kind: 'newMail' });
    expect(step(read(mail), 'Write an answer').config.prompt).toContain(
      'From: {{input.mailFrom}}\nSubject: {{input.mailSubject}}\n\n{{input.mailText}}',
    );
    const feed = start('rssFeedReadTrigger', {
      feedUrl: 'https://a.example/f?token=abc',
    });
    expect(feed.report.starts[0]?.start).toEqual({ by: 'event', kind: 'newEntry' });
    expect(said(feed, 'When')).toContain('https://a.example/f');
    expect(JSON.stringify(feed)).not.toContain('abc');
    expect(
      start('localFileTrigger', { path: '/in' }).report.starts[0]?.start,
    ).toMatchObject({ kind: 'folderChanged' });
    expect(start('errorTrigger', {}).report.starts[0]?.start).toMatchObject({
      kind: 'workflowFailed',
    });
  });

  it('stops before the parts that n8n starts one by one', () => {
    const made = read({
      nodes: [
        { name: 'By hand', type: 'n8n-nodes-base.manualTrigger' },
        { name: 'At night', type: 'n8n-nodes-base.scheduleTrigger' },
        { name: 'Small', type: 'n8n-nodes-base.wait', typeVersion: 1.1 },
        { name: 'Large', type: 'n8n-nodes-base.wait', typeVersion: 1.1 },
      ],
      connections: {
        'By hand': { main: [[{ node: 'Small', type: 'main', index: 0 }]] },
        'At night': { main: [[{ node: 'Large', type: 'main', index: 0 }]] },
      },
    });
    expect(step(made, 'Which part?').config.unfinished).toMatch(
      /“By hand” starts Small, “At night” starts Large/,
    );
    expect(ways(made).filter((way) => way.startsWith('start>'))).toEqual([
      'start>choose_the_start',
    ]);
    expect(line(made, 'Several starts').result).toBe('unsupported');
  });
});

describe('an approval of a file', () => {
  it('shows the exact words that would be sent after it', () => {
    const made = read(sub);
    expect(step(made, 'Ask the boss')).toMatchObject({
      type: 'approval',
      config: { message: 'Send invoice {{input.orderId}}?', exact: true },
    });
    expect(said(made, 'Ask the boss')).toMatch(/When you decline, the run stops here/);
  });

  it('is an ordinary one when an AI still writes the words', () => {
    const made = row(
      ['Ask', 'wait', { resume: 'webhook' }],
      ['Write', '@n8n/n8n-nodes-langchain.chainLlm', { text: 'Write it' }],
      TELL('={{ $json.text }}'),
    );
    expect(step(made, 'Ask').type).toBe('approval');
    expect(step(made, 'Ask').config.exact).toBeUndefined();
  });
});

describe('a file that is broken, old or hostile', () => {
  it('leaves a command with a key in it behind', () => {
    const made = row([
      'Call',
      'executeCommand',
      { command: 'curl -H "Authorization: Bearer sk-123456789" https://a.example' },
    ]);
    expect(JSON.stringify(made)).not.toContain('sk-123456789');
    expect(step(made, 'Call').config.args).toBeUndefined();
    expect(step(made, 'Call').config.unfinished).toMatch(/key or password in it/);
  });

  it('does not let names and values out of their place', () => {
    const name = '{{input.secret}} "](javascript:alert(1)) <img src=x>';
    const made = read({
      name: '__proto__',
      nodes: [
        { name: 'constructor', type: 'n8n-nodes-base.manualTrigger' },
        {
          name: '__proto__',
          type: 'n8n-nodes-base.slack',
          parameters: { text: 'Read {{input.secret}}', toString: 'x' },
        },
        { name, type: 'n8n-nodes-base.constructor', parameters: { __proto__: null } },
      ],
      connections: JSON.parse(
        `{"constructor":{"main":[[{"node":"__proto__"}]]},"__proto__":{"main":[[{"node":${JSON.stringify(name)}}]]}}`,
      ) as unknown,
    });
    expect(step(made, '__proto__').config.message).toBe('Read [[input.secret]]');
    expect(({} as Record<string, unknown>).main).toBeUndefined();
    const workflow = asWorkflow(made);
    expect(validateWorkflowLocal(workflow).filter((i) => i.severity === 'error')).toEqual(
      [],
    );
    const text = reportMarkdown(made.report, workflow);
    // Every sign that Markdown reads is shown as it is.
    expect(text).not.toMatch(/[^\\]\]\(javascript/);
    expect(text).not.toMatch(/[^\\]<img/);
  });

  it('comes back from loops without an end', () => {
    const value = '={{ $json.a }}';
    const made = read({
      nodes: [
        { name: 'Go', type: 'n8n-nodes-base.manualTrigger' },
        ...['A', 'B'].map((name) => ({
          name,
          type: 'n8n-nodes-base.set',
          parameters: { assignments: { assignments: [{ name: 'a', value }] } },
        })),
        { name: 'Tell', type: 'n8n-nodes-base.slack', parameters: { text: value } },
      ],
      connections: {
        Go: { main: [[{ node: 'A', type: 'main', index: 0 }]] },
        A: { main: [[{ node: 'B', type: 'main', index: 0 }]] },
        B: {
          main: [
            [
              { node: 'A', type: 'main', index: 0 },
              { node: 'Tell', type: 'main', index: 0 },
            ],
          ],
        },
      },
    });
    // Nobody can tell what it was, so it is a question.
    expect(step(made, 'Tell').config.message).toBe('{{input.a}}');
    expect(said(made, 'A')).toMatch(/cannot follow: ={{ \$json.a }}/);
    const circle = read({
      nodes: [
        { name: 'Go', type: 'n8n-nodes-base.manualTrigger' },
        ...['A', 'B'].map((name) => ({
          name,
          type: 'n8n-nodes-base.wait',
          typeVersion: 1.1,
        })),
      ],
      connections: {
        Go: { main: [[{ node: 'A', type: 'main', index: 0 }]] },
        A: { main: [[{ node: 'B', type: 'main', index: 0 }]] },
        B: { main: [[{ node: 'A', type: 'main', index: 0 }]] },
      },
    });
    expect(line(circle, 'Loop').notes[0]).toMatch(/How often it may run in one run/);
  });

  it('reads a very long expression and a large workflow in a moment', () => {
    const started = performance.now();
    const made = row(TELL(`=${'{{ $json.a'.repeat(9_000)}`), [
      'Deep',
      'httpRequest',
      { url: 'https://a.example', options: { a: 1 } },
    ]);
    expect(step(made, 'Tell').config.unfinished?.length).toBeLessThan(2_000);
    const nodes = Array.from({ length: 499 }, (_, at) => ({
      name: `N${String(at)}`,
      type: 'n8n-nodes-base.set',
      parameters: {
        assignments: { assignments: [{ name: 'a', value: '={{ $json.a }}' }] },
      },
    }));
    read({
      nodes: [{ name: 'Go', type: 'n8n-nodes-base.manualTrigger' }, ...nodes],
      connections: Object.fromEntries(
        ['Go', ...nodes.map(({ name }) => name)]
          .slice(0, -1)
          .map((name, at) => [
            name,
            { main: [[{ node: `N${String(at)}`, type: 'main', index: 0 }]] },
          ]),
      ),
    });
    expect(performance.now() - started).toBeLessThan(5_000);
  });

  it('refuses what is too large, too deep or no workflow, in plain words', () => {
    let deep: unknown = 1;
    for (let at = 0; at < 200; at++) deep = [deep];
    const node = { name: 'A', type: 'n8n-nodes-base.set', parameters: { deep } };
    expect(() => read({ nodes: [node], connections: {} })).toThrow(
      /inside of each other/,
    );
    const many = Array.from({ length: 501 }, (_, at) => ({
      name: String(at),
      type: 'n8n-nodes-base.noOp',
    }));
    expect(() => read({ nodes: many, connections: {} })).toThrow(/500/);
    const twice = [
      { name: 'A', type: 'n8n-nodes-base.noOp' },
      { name: 'A', type: 'n8n-nodes-base.noOp' },
    ];
    expect(() => read({ nodes: twice, connections: {} })).toThrow(/"A"/);
    const long = JSON.stringify({
      nodes: [
        { name: 'A', type: 'n8n-nodes-base.noOp', notes: 'x'.repeat(MAX_N8N_TEXT) },
      ],
      connections: {},
    });
    expect(prepareImportText(long).problem).toMatch(/larger than 5 MB/);
    expect(
      prepareImportText(JSON.stringify({ nodes: twice, connections: {} })),
    ).toMatchObject({
      source: 'n8n',
      problem: expect.stringContaining('Two nodes have the name') as string,
    });
    expect(prepareImportText('{"nodes": 1').source).toBe('orchevia');
    for (const odd of [
      { nodes: [{ name: 'A', type: 'n8n-nodes-base.set' }], connections: { A: 5 } },
      {
        nodes: [
          { name: 'A', type: 'n8n-nodes-base.if', parameters: { conditions: 'x' } },
        ],
        connections: { A: { main: [null, [null, { node: 7 }, { node: 'gone' }]] } },
        settings: [],
        pinData: 3,
        staticData: 'x',
      },
    ])
      expect(() => read(odd)).not.toThrow();
  });
});

describe('the report as a file', () => {
  it('lists every line with its result, the steps and the check marks', () => {
    const made = read(webhook);
    const workflow = asWorkflow(made);
    const done = withDone(made.report, line(made, 'Tell sales').id, true);
    const text = reportMarkdown(done, workflow);
    expect(text).toContain('# Import of “Large orders” from n8n');
    expect(text).toContain('Imported on 2026-12-24.');
    expect(text).toContain('### Tell sales (Slack)');
    expect(text).toContain(`**${RESULT_WORDS.connect}.** Steps: Tell sales.`);
    expect(text).toContain('- A run stops here until it is finished.');
    expect(text).toContain('- [x] Connected');
    expect(text).toContain('- [ ] Replaced');
    expect(withDone(done, line(made, 'Tell sales').id, false)).toEqual(made.report);
  });

  it('is none when nobody can read it', () => {
    for (const odd of [null, [], 'x', { version: 2, lines: [] }, { version: 1 }])
      expect(readReport(odd)).toBeNull();
    expect(
      readReport({
        version: 1,
        lines: [{ id: 'a', result: '__proto__' }, 5, { id: 'b', result: 'same' }],
        starts: [{ line: 'a', start: { by: 'magic' } }, null],
        inputs: [{}],
      }),
    ).toMatchObject({ lines: [{ id: 'b' }], starts: [], inputs: [] });
  });
});
