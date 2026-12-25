import { describe, expect, it } from 'vitest';
import shared from '../test/theirs.json';
import { isMail, isTheirs } from './fact-check';
import { doubtsOf, looksLikeMail, mailSteps, soundsSent } from './theirs';
import type { Workflow, WorkflowInput, WorkflowNode } from './workflow';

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
  it('knows the words of a mail like the core', () => {
    for (const { name, nodes, theirs, others } of shared) {
      const steps = mailSteps({ nodes: nodes as unknown as WorkflowNode[] });
      const known = (all: string[]): [string, boolean][] =>
        all.map((template) => [template, isMail(template, steps)]);
      expect({ name, known: known(theirs) }).toEqual({
        name,
        known: theirs.map((template) => [template, true]),
      });
      expect({ name, known: known(others) }).toEqual({
        name,
        known: others.map((template) => [template, false]),
      });
    }
  });

  it('takes a file that came with a mail for one of the customer', () => {
    const file = { name: 'Offer', from: 'file' as const };
    expect(isTheirs({ ...file, text: '{{input.mailFiles}}' })).toBe(true);
    expect(isTheirs({ ...file, text: '/bookings/{{input.mailFrom}}.txt' })).toBe(false);
    expect(isTheirs({ ...file, text: '/rules.txt', theirs: true })).toBe(true);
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
