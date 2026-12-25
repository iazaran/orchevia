import { beforeEach, describe, expect, it, vi } from 'vitest';
import { __setMockBackendForTests, getBackend, type Backend } from './backend';
import type { Trial } from './examples';
import { learn, type Answers, type Learned, type Lesson } from './learn';
import {
  lessonExamples,
  taughtByAi,
  taughtLanguage,
  taughtTask,
  taughtWorkflow,
} from './taught';
import type { Workflow } from './workflow';

const BOOKING: Lesson[] = [
  {
    input: 'Confirmed, Lina, 4 May, check-in 15:00',
    output:
      'Welcome, Lina. We look forward to seeing you on 4 May. Check-in starts at 15:00.',
  },
  {
    input: 'Confirmed, Jules, 9 May, check-in 16:00',
    output:
      'Welcome, Jules. We look forward to seeing you on 9 May. Check-in starts at 16:00.',
  },
  { input: 'Cancelled, Vale, 8 May', output: null },
];
const COMMITS: Lesson[] = [
  {
    input: 'fix(cart): take the discount once (#128)',
    output: '- Cart: take the discount once (#128)',
  },
  {
    input: 'fix(search): find words with a hyphen (#131)',
    output: '- Search: find words with a hyphen (#131)',
  },
  { input: 'chore: update the lockfile (#130)', output: null },
];
const ORDERS: Lesson[] = [
  {
    input: '{"order":"A-7","total":"120.00 EUR","customer":{"name":"Zoë"}}',
    output: 'Call Zoë about order A-7.',
  },
  {
    input: '{"order":"A-9","total":"310.00 EUR","customer":{"name":"Åsa"}}',
    output: 'Call Åsa about order A-9.',
  },
  {
    input: '{"order":"A-8","total":"12.00 EUR","customer":{"name":"Max"}}',
    output: null,
  },
];

function learned(lessons: Lesson[], answers: Answers = {}): Learned {
  const result = learn(lessons, answers);
  if (!('learned' in result)) throw new Error(JSON.stringify(result));
  return result.learned;
}

describe('a workflow made from examples', () => {
  let backend: Backend;
  beforeEach(() => {
    localStorage.clear();
    __setMockBackendForTests();
    backend = getBackend();
  });

  const trial = async (
    workflow: Workflow,
    lessons: Lesson[],
    apart: Lesson[] = [],
  ): Promise<Trial> => {
    expect(await backend.validateWorkflow(workflow)).toEqual([]);
    await backend.saveWorkflow(workflow);
    for (const example of lessonExamples(workflow, lessons, apart))
      await backend.saveExample(example);
    const { id } = await backend.startTrial(workflow, workflow, [], {
      ask: false,
      read: false,
    });
    return vi.waitFor(
      async () => {
        const now = await backend.getTrial(id);
        if (now === null || now.state === 'running') throw new Error('running');
        return now;
      },
      { timeout: 10_000 },
    );
  };
  const says = (seen: Trial): (string | undefined)[] =>
    seen.cases.map((one) => one.now?.actions[0]?.text ?? one.now?.text);

  it.each([
    ['bookings', BOOKING],
    ['commits', COMMITS],
    ['orders as data, by their amount', ORDERS],
  ])('does what the examples show: %s', async (_name, lessons) => {
    const workflow = taughtWorkflow('Taught', learned(lessons), lessons);
    const seen = await trial(workflow, lessons);
    expect(seen.cases.map(({ verdict }) => verdict)).toEqual(lessons.map(() => 'same'));
  });

  // The core runs the same workflows (`taught_tests.rs`).
  it('stays what the core runs', async () => {
    const all = [BOOKING, COMMITS, ORDERS].map((lessons) => {
      const workflow = taughtWorkflow('Taught', learned(lessons), lessons);
      return {
        workflow: { ...workflow, id: 'taught' },
        examples: lessonExamples(workflow, lessons).map((one) => ({
          ...one,
          workflowId: 'taught',
          at: '2026-05-01T08:00:00Z',
        })),
      };
    });
    await expect(`${JSON.stringify(all, null, 2)}\n`).toMatchFileSnapshot(
      '../test/taught.snap',
    );
  });

  it('keeps the texts that it did not learn from apart, and asks when it is unsure', async () => {
    const workflow = taughtWorkflow('Welcome notes', learned(BOOKING), BOOKING);
    const seen = await trial(
      workflow,
      [],
      [
        {
          input: 'Confirmed, Noor, 11 May, check-in 15:00',
          output:
            'Welcome, Noor. We look forward to seeing you on 11 May. Check-in starts at 15:00.',
        },
        {
          input:
            'Confirmed, Iman, 12 May, check-in unknown. Guest asks for a guaranteed 10:00 arrival.',
          output: null,
        },
        { input: 'Cancelled, Noor, 11 May', output: null },
      ],
    );
    expect(seen.cases.map(({ verdict }) => verdict)).toEqual([
      'same',
      'different',
      'same',
    ]);
    const [, iman, noor] = says(seen);
    expect(iman).toContain('“check-in” is not clear: “unknown”.');
    expect(iman).toContain('Guest asks for a guaranteed 10:00 arrival');
    expect(iman).not.toContain('Welcome');
    expect(noor).toBe('Nothing to do: “status” is “Cancelled”.');
    const examples = await backend.listExamples(workflow.id);
    expect(examples.every(({ apart }) => apart === true)).toBe(true);
  });

  it('sends nothing and uses no AI', () => {
    const workflow = taughtWorkflow('Welcome notes', learned(BOOKING), BOOKING);
    expect(new Set(workflow.nodes.map(({ type }) => type))).toEqual(
      new Set(['start', 'data', 'condition', 'message', 'end']),
    );
    for (const { type, config } of workflow.nodes)
      if (type === 'message') expect(config.sendTo).toBe('inbox');
  });

  it('writes signs of a value as plain text', async () => {
    const odd: Lesson[] = [
      { input: 'Name: Lina', output: 'Hi {{name}} Lina' },
      { input: 'Name: Jules', output: 'Hi {{name}} Jules' },
    ];
    const seen = await trial(taughtWorkflow('Odd', learned(odd), odd), odd);
    expect(seen.cases.map(({ verdict }) => verdict)).toEqual(['same', 'same']);
  });
});

describe('with an AI', () => {
  it('shows it all examples and compares its answer with the text', async () => {
    const task = taughtTask(BOOKING);
    expect(task).toContain('Confirmed, Lina, 4 May, check-in 15:00');
    expect(task).toContain('Cancelled, Vale, 8 May\nAnswer:\nNOTHING-TO-DO');
    expect(task.endsWith('{{input.text}}')).toBe(true);
    __setMockBackendForTests();
    const workflow = taughtByAi('Welcome notes', BOOKING, 'someone');
    const issues = await getBackend().validateWorkflow(workflow);
    // Only the AI is not there in this test.
    expect(issues.filter(({ nodeId }) => nodeId !== 'answer')).toEqual([]);
    expect(workflow.nodes.find(({ id }) => id === 'facts')?.config.data?.changes).toEqual(
      [{ op: 'check', sources: [{ name: 'The text', text: '{{input.text}}' }] }],
    );
  });

  it('writes in the language that the examples show', () => {
    const french = 'Bonjour, je voudrais une chambre pour deux personnes le 3 mars.';
    const dutch = 'Goedemorgen, is er morgen nog plaats voor vier personen?';
    const inDutch = 'Een gast vraagt een kamer voor twee personen op 3 maart.';
    const each = [
      {
        input: french,
        output: 'Bonjour, merci pour votre message. La chambre est libre.',
      },
      { input: dutch, output: 'Goedemorgen, dank u wel. Er is nog plaats voor vier.' },
    ];
    const notes = [
      { input: french, output: inDutch },
      { input: dutch, output: 'Een gast wil morgen met vier personen komen.' },
    ];
    expect(taughtLanguage(each)).toBeUndefined();
    expect(taughtLanguage(notes)).toBe('nl');
    // Dutch from Dutch does not say what happens with a text in French.
    expect(taughtLanguage(notes.slice(1))).toBeUndefined();
    expect(taughtLanguage([{ input: french, output: null }])).toBeUndefined();
    const answer = (lessons: Lesson[]): unknown =>
      taughtByAi('Notes', lessons, 'someone').nodes.find(({ id }) => id === 'answer')
        ?.config.language;
    expect(answer(notes)).toBe('nl');
    expect(answer(each)).toBeUndefined();
    expect(taughtByAi('Notes', each, 'someone').defaults?.language).toBe('automatic');
    expect(taughtTask(each)).toContain('Write in the language that the examples show.');
  });

  it('stays on Automatic when the examples are too short to show a language', () => {
    const answer = 'We begin again tomorrow. Thank you for your message to us.';
    for (const input of [
      // `over` is a Dutch word, and this is no Dutch.
      'Start over',
      'Over to you',
      // Dutch and French, and still too little to decide for every later text.
      'Kan dat morgen?',
      'Merci !',
    ]) {
      const lessons = [{ input, output: answer }];
      expect([input, taughtLanguage(lessons)]).toEqual([input, undefined]);
      const made = taughtByAi('Notes', lessons, 'someone');
      expect(made.defaults?.language).toBe('automatic');
      expect(made.nodes.some(({ config }) => config.language !== undefined)).toBe(false);
    }
    const long = 'Goedemorgen, is er morgen nog plaats voor vier personen?';
    expect(taughtLanguage([{ input: long, output: 'Yes.' }])).toBeUndefined();
    expect(taughtLanguage([{ input: long, output: answer }])).toBe('en');
  });
});
