import { afterEach, beforeEach, expect, it } from 'vitest';
import templates from './builtin-templates.json';
import { setLanguage, setWordsForTests } from './language';
import { createEmptyWorkflow, type Workflow, type WorkflowNode } from './workflow';
import { remapConfigReferences } from './workflow-document';
import { inYourWords, madeFrom, stepInYourWords } from './your-words';

const node = (
  id: string,
  type: WorkflowNode['type'],
  label: string,
  config: WorkflowNode['config'],
): WorkflowNode => ({ id, type, label, position: { x: 0, y: 0 }, config });

function example(): Workflow {
  return {
    ...createEmptyWorkflow('Morning news'),
    inputs: [
      { name: 'topic', label: 'Topic', description: 'What it is about' },
      { name: 'tone', label: 'Tone', options: ['Friendly', 'Short'], default: 'Short' },
      { name: 'size', label: 'Size', options: ['Long'], default: 'Long' },
    ],
    nodes: [
      node('read', 'agent', 'Read the news', { prompt: 'Read the news' }),
      node('ask', 'approval', 'Your yes', { message: 'Send this?' }),
      node('which', 'condition', 'Long or not', {
        condition: {
          logic: 'and',
          clauses: [{ left: '{{input.size}}', op: 'equals', right: 'Long' }],
        },
      }),
    ],
  };
}

beforeEach(() => {
  setWordsForTests('de', {
    'Morning news': 'Nachrichten am Morgen',
    'Read the news': 'Die Nachrichten lesen',
    'Your yes': 'Ihr Ja',
    'Send this?': 'Das senden?',
    Topic: 'Thema',
    Friendly: 'Freundlich',
    Short: 'Kurz',
    Long: 'Lang',
  });
});
afterEach(() => {
  setWordsForTests('en', null);
});

it('writes a new workflow in the language of the person, but never its prompts', () => {
  const made = inYourWords(example());
  expect(made.name).toBe('Nachrichten am Morgen');
  expect(made.nodes.map(({ label }) => label)).toEqual([
    'Die Nachrichten lesen',
    'Ihr Ja',
    'Long or not',
  ]);
  expect(made.nodes[0]?.config.prompt).toBe('Read the news');
  expect(made.nodes[1]?.config.message).toBe('Das senden?');
  // Without a translation it stays English.
  expect(made.inputs?.[0]).toMatchObject({
    name: 'topic',
    label: 'Thema',
    description: 'What it is about',
  });
});

it('translates choices with their usual one, unless a step compares them', () => {
  const [, tone, size] = inYourWords(example()).inputs ?? [];
  expect(tone).toMatchObject({ options: ['Freundlich', 'Kurz'], default: 'Kurz' });
  expect(size).toMatchObject({ options: ['Long'], default: 'Long' });
});

it('keeps the days that a decision compares with today, which every run knows in English', () => {
  const closed = (templates as unknown as { id: string; workflow: Workflow }[]).find(
    ({ id }) => id === 'reply-when-closed',
  )!.workflow;
  const days = ({ inputs }: Workflow): unknown =>
    inputs?.find(({ name }) => name === 'closed')?.options;
  expect(days(closed)).toContain('Saturday, Sunday');
  expect(days(inYourWords(closed))).toEqual(days(closed));
});

it('leaves the example itself as it is', () => {
  const before = example();
  const copy = structuredClone(before);
  inYourWords(before);
  expect(before).toEqual(copy);
  const step = { label: 'Your yes', config: { message: 'Send this?' } };
  expect(stepInYourWords(step)).not.toBe(step);
  expect(step.label).toBe('Your yes');
});

it('knows the workflow of an example in English and in the language of now', () => {
  const template = { name: 'Morning news' };
  const mine = { name: 'My news' };
  for (const name of ['Morning news', 'Nachrichten am Morgen'])
    expect(madeFrom(template, [mine, { name }])).toEqual({ name });
  expect(madeFrom(template, [mine])).toBeUndefined();
});

it('writes the texts that a step makes in the language of the person', () => {
  setWordsForTests('nl', {
    'No invoice is late.': 'Geen factuur is te laat.',
    'Late: {{node.count.output}}': 'Te laat: {{node.count.output}}',
    'Name a price.': 'Noem een prijs.',
    room: 'kamer',
    'Your task': 'Uw opdracht',
    'Kind regards': 'Met vriendelijke groet',
    NOTHING: 'NIETS',
  });
  const step = {
    config: {
      checks: [{ says: 'Name a price.', test: { kind: 'told' as const } }],
      file: {
        action: 'save' as const,
        path: 'Late {{run.date}}.md',
        text: 'Late: {{node.count.output}}\n',
      },
      data: {
        source: '{{node.a.output}}',
        changes: [
          {
            op: 'pick' as const,
            values: [
              {
                name: 'room',
                from: { place: 'field' as const, path: 'room' },
                shape: 'text' as const,
                lead: ', room ',
              },
            ],
          },
          { op: 'text' as const, template: '{{item.room}}', empty: 'NOTHING' },
          { op: 'text' as const, template: 'A new one', empty: 'No invoice is late.' },
          { op: 'check' as const, sources: [{ name: 'Your task', text: '{{input.t}}' }] },
        ],
      },
    },
  };
  const { config } = stepInYourWords(step);
  expect(config.checks[0]?.says).toBe('Noem een prijs.');
  // Its name is what another step or a program opens.
  expect(config.file).toEqual({
    action: 'save',
    path: 'Late {{run.date}}.md',
    text: 'Te laat: {{node.count.output}}\n',
  });
  expect(config.data.changes).toMatchObject([
    { values: [{ name: 'room', from: { path: 'room' }, lead: ', kamer ' }] },
    // A decision looks for this word.
    { template: '{{item.room}}', empty: 'NOTHING' },
    // Without a translation it stays English.
    { template: 'A new one', empty: 'Geen factuur is te laat.' },
    { sources: [{ name: 'Uw opdracht' }] },
  ]);

  const workflow = {
    ...createEmptyWorkflow('Mine'),
    inputs: [
      { name: 'sign', default: 'Kind regards' },
      { name: 'base', default: 'main' },
    ],
  };
  expect(inYourWords(workflow).inputs).toEqual([
    { name: 'sign', default: 'Met vriendelijke groet' },
    { name: 'base', default: 'main' },
  ]);
});

it.each(['de', 'es', 'fr', 'nl'] as const)(
  'finds the words of a text whatever the ids of its steps are: %s',
  async (language) => {
    setWordsForTests('en', null);
    await setLanguage(language);
    const translated = new Set<string>();
    for (const { workflow } of templates as unknown as { workflow: Workflow }[]) {
      const ids = Object.fromEntries(
        workflow.nodes.map(({ id }) => [id, `node-${id}-new`]),
      );
      const renamed = (one: Workflow): Workflow => ({
        ...one,
        nodes: one.nodes.map((step) => ({
          ...step,
          config: remapConfigReferences(step.config, ids),
        })),
      });
      const before = renamed(workflow);
      const made = inYourWords(before);
      expect(made).toEqual(renamed(inYourWords(workflow)));
      made.nodes.forEach(({ config }, at) => {
        const old = before.nodes[at]?.config;
        for (const [now, then] of [
          [config.message, old?.message],
          [config.file?.text, old?.file?.text],
        ])
          if (now?.includes('{{node.') === true && now !== then) translated.add(now);
      });
    }
    expect(translated.size).toBeGreaterThan(15);
    await setLanguage('en');
  },
);
