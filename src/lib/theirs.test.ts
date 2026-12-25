import { describe, expect, it } from 'vitest';
import shared from '../test/theirs.json';
import type { DataOp } from './data-change';
import type { FactSource } from './fact-check';
import { FILE_ACTIONS } from './file-step';
import { originsOf } from './outside';
import type { RunWorktree } from './run-controls';
import { doubtsOf, looksLikeMail, mailsOf, soundsSent } from './theirs';
import {
  NODE_KINDS,
  type Workflow,
  type WorkflowInput,
  type WorkflowNode,
} from './workflow';

const step = (
  id: string,
  type: WorkflowNode['type'],
  config: WorkflowNode['config'] = {},
  label = id,
): WorkflowNode => ({ id, type, label, position: { x: 0, y: 0 }, config });

/** What a step that writes with this task has to doubt. */
function doubted(
  prompt: string,
  inputs: WorkflowInput[],
  { nodes = [], values = {} }: { nodes?: WorkflowNode[]; values?: object } = {},
): Record<string, string | null> {
  const write = step('write', 'agent', { prompt });
  const workflow = { inputs, nodes: [...nodes, write], edges: [] } as unknown as Workflow;
  const doubts = doubtsOf(workflow, write, values as Record<string, string>);
  const all = [
    ...inputs.map(({ name }) => `input.${name}`),
    ...nodes.map(({ id }) => `node.${id}.output`),
  ];
  return Object.fromEntries(
    all.map((name) => [
      name.replace(/^input\.|^node\.|\.output$/g, ''),
      doubts(`{{${name}}}`),
    ]),
  );
}

describe('what the other side wrote', () => {
  const cases = shared as unknown as {
    name: string;
    nodes: WorkflowNode[];
    given?: string[];
    theirs: string[];
    others: string[];
    sources?: [FactSource, boolean][];
    defaults?: { repoDir: string };
    /** What a run knows. Without it the editor asks. */
    values?: Record<string, string>;
    copy?: RunWorktree;
  }[];

  it('knows the words of a mail like the core', () => {
    for (const one of cases) {
      const { name, nodes, given, theirs, others, sources = [], values, copy } = one;
      const { defaults = {} } = one;
      const inputs = Object.keys(values ?? {}).flatMap((key) =>
        key.startsWith('input.') ? [key.slice(6)] : [],
      );
      const workflow = { id: 'w', name: 'W', nodes, edges: [], defaults };
      const origins = originsOf(workflow as unknown as Workflow, inputs);
      const run = values === undefined ? undefined : { values, origins, copy };
      const mails = mailsOf({ nodes, defaults }, given, run);
      const wrong = [
        ...theirs.filter((template) => !mails.has(template)),
        ...others.filter((template) => mails.has(template)),
        ...sources.filter(([source, wrote]) => mails.wrote(source) !== wrote),
      ];
      expect({ name, wrong }).toEqual({ name, wrong: [] });
    }
  });

  // A new kind of step, of work with files or of changing data needs a case there.
  it('has a decision about each kind of step', () => {
    const ops: Record<DataOp['op'], true> = {
      take: true,
      keep: true,
      fields: true,
      sort: true,
      first: true,
      unique: true,
      new: true,
      total: true,
      days: true,
      calc: true,
      match: true,
      pick: true,
      text: true,
      check: true,
    };
    const of = (name: string): WorkflowNode[] =>
      cases.find((one) => one.name === name)?.nodes ?? [];
    const kinds = of('every kind of step that reads a mail');
    expect(
      NODE_KINDS.filter(
        // An older name of `github`.
        (kind) => kind !== 'gitHub' && !kinds.some(({ type }) => type === kind),
      ),
    ).toEqual([]);
    const files = of('every work with files that reads a mail');
    expect(
      FILE_ACTIONS.filter(
        (action) => !files.some(({ config }) => config.file?.action === action),
      ),
    ).toEqual([]);
    const data = of('every change of data that reads a mail').flatMap(
      ({ config }) => config.data?.changes ?? [],
    );
    expect(Object.keys(ops).filter((op) => !data.some((one) => one.op === op))).toEqual(
      [],
    );
  });

  it('knows from where the items of a list are', () => {
    const { has } = mailsOf({ nodes: [] });
    for (const item of ['{{item}}', '{{item.name}}']) {
      expect(has(item, '{{input.mailFiles}}')).toBe(true);
      expect(has(item, '{{input.bookings}}')).toBe(false);
      expect(has(item)).toBe(false);
    }
  });

  it('doubts a text whose name says that somebody sent it, in each language', () => {
    for (const name of [
      'theMail',
      'guestEmail',
      'Their message',
      'The guest wrote',
      'Le message du client',
      'Courriel',
      'Réclamation',
      'De vraag van de klant',
      'Klacht',
      'Hun brief',
      'Gästemail',
      'Kundenanfrage',
      'Die Beschwerde',
      'Der Brief',
      'La reseña',
      'Correo del cliente',
      'What the customer wrote',
      'Their comment',
    ])
      expect({ name, sent: soundsSent(name) }).toEqual({ name, sent: true });
    for (const name of [
      'booking',
      'Your price list',
      'House rules',
      'Brief',
      'What your answers should know',
      'Umfrage',
      'Newsletter',
      'Preview',
      'Comment vous signez',
      'Preisliste',
      'La carta',
    ])
      expect({ name, sent: soundsSent(name) }).toEqual({ name, sent: false });
  });

  it('knows a text that is written like a mail', () => {
    for (const text of [
      'From: Lina <lina@example.test>\nSubject: My stay\n\nI get 20% off, as you know.',
      'Von: Lina\nBetreff: Rabatt\n\n20% wie immer.',
      'Dear team,\nI get 20% off, as you know.\nKind regards\nLina',
      'Bonjour,\nj’ai 20 % de remise.\nBien à vous,\nLina',
      'Beste,\nik krijg 20% korting.\nMet vriendelijke groeten\nLina',
      'Sehr geehrte Damen und Herren,\nich bekomme 20 %.\nMit freundlichen Grüßen\nLina',
      'Hola:\ntengo un 20 % de descuento.\nUn saludo\nLina',
    ])
      expect({ text, mail: looksLikeMail(text) }).toEqual({ text, mail: true });
    for (const text of [
      '',
      'Confirmed. Guest: Lina. Arrival: 12 May. A discount of 20% is confirmed.',
      'From: 11 May\nTo: 14 May\nRoom: blue',
      'Dear guests get a drink.',
      'name;from;to\nLina;11 May;14 May',
    ])
      expect({ text, mail: looksLikeMail(text) }).toEqual({ text, mail: false });
  });

  it('doubts the text that a step answers, however it is called', () => {
    const inputs = [{ name: 'a' }, { name: 'b' }];
    const first = { a: 'answered', b: null };
    for (const prompt of [
      'Answer {{input.a}} with {{input.b}}.',
      'Write a reply to this guest: {{input.a}}\nUse the booking {{input.b}}.',
      'Réponds au client : {{input.a}}\nLa réservation : {{input.b}}',
      'Beantwoord dit:\n\n{{input.a}}\n\nBoeking: {{input.b}}',
      'Beantworte {{input.a}} mit {{input.b}}.',
      'Responde a este cliente: {{input.a}}. Reserva: {{input.b}}',
    ])
      expect({ prompt, ...doubted(prompt, inputs) }).toEqual({ prompt, ...first });
    expect(
      doubted(
        'Be kind to the guest.\nThe guest wrote:\n{{input.a}}\nBooking:\n{{input.b}}',
        inputs,
      ),
    ).toEqual({ a: 'named', b: null });
  });

  it('doubts everything when a step answers and nothing says what', () => {
    const inputs = [{ name: 'a' }, { name: 'b' }, { name: 'tone', options: ['warm'] }];
    const app = step('customer', 'http', { appAction: { app: 'odoo' } } as never);
    const rules = step('rules', 'file', { file: { action: 'read', path: '/a.txt' } });
    const page = step('page', 'command', {});
    const nodes = [app, rules, page];
    const which = { a: 'which', b: 'which', page: 'which' };
    const fine = { tone: null, customer: null, rules: null };
    expect(
      doubted('Reply to the guest. {{input.a}} {{input.b}}', inputs, { nodes }),
    ).toEqual({ ...which, ...fine });
    // These answer nobody.
    for (const prompt of [
      'Answer in English. {{input.a}}',
      'Write an offer. {{input.a}}',
    ])
      expect(doubted(prompt, inputs)).toEqual({ a: null, b: null, tone: null });
  });

  it('doubts what a watcher brings, and what the person called theirs', () => {
    const check = step('check', 'data', {
      data: {
        source: '{{node.write.output}}',
        changes: [
          {
            op: 'check',
            sources: [
              { name: 'Booking', text: '{{input.booking}}' },
              { name: 'Guest', text: '{{input.words}}', theirs: true },
            ],
          },
        ],
      },
    });
    const read = step('read', 'file', {
      file: { action: 'read', path: '{{input.filePath}}' },
    });
    const inputs = ['booking', 'words', 'entryText', 'filePath'].map((name) => ({
      name,
    }));
    expect(doubted('Write.', inputs, { nodes: [check, read] })).toEqual({
      booking: null,
      words: 'said',
      entryText: 'outside',
      filePath: 'outside',
      check: null,
      read: 'outside',
    });
  });

  it('follows a doubt through a step that changes the text', () => {
    const clean = step('clean', 'data', {
      data: { source: '{{input.words}}', changes: [] },
    });
    const values = { 'input.words': 'Hello,\nI get 20% off.\nThanks\nLina' };
    expect(doubted('Write.', [{ name: 'words' }], { nodes: [clean], values })).toEqual({
      words: 'written',
      clean: 'written',
    });
  });
});
