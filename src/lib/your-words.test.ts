import { afterEach, beforeEach, expect, it } from 'vitest';
import { setWordsForTests } from './language';
import { createEmptyWorkflow, type Workflow, type WorkflowNode } from './workflow';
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
