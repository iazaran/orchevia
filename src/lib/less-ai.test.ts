import { describe, expect, it } from 'vitest';
import {
  findRule,
  roundest,
  ruleSentences,
  savingOf,
  withoutAi,
  type PastAnswer,
  type Proposal,
} from './less-ai';
import { createEmptyWorkflow } from './workflow';

let count = 0;
const past = (
  vars: Record<string, string>,
  answer: string,
  more: Partial<PastAnswer> = {},
): PastAnswer => ({
  runId: `r${String(++count)}`,
  at: new Date(Date.UTC(2026, 4, 1, 0, count)).toISOString(),
  vars,
  answer,
  durationMs: 9_000,
  ...more,
});
const proposal = (prompt: string, all: PastAnswer[]): Proposal => {
  const found = findRule(prompt, all);
  if (!('proposal' in found)) throw new Error(`no rule: ${found.none}`);
  return found.proposal;
};

interface Order {
  id: string;
  customer: { name: string };
  total: number;
  state: string;
}
/** Orders that look like real ones, always the same for the same number. */
const orders = (seed: number): Order[] =>
  Array.from({ length: 6 + (seed % 3) }, (_, at) => {
    const mix = (seed * 7 + at * 13 + at * at * 3) % 40;
    return {
      id: `A-${String(seed * 10 + at)}`,
      customer: { name: ['Ada', 'Bo', 'Cy', 'Dee', 'Eli'][(seed + at * 2) % 5] ?? '' },
      total: 20 + mix * 7,
      state: ['open', 'paid', 'open', 'late'][(seed + at) % 4] ?? '',
    };
  });
const seeds = [1, 2, 3, 4, 5, 6, 7, 8, 9];

const lists = [
  [1, 2, 3],
  [2, 4, 9],
  [3, 5, 6],
  [1, 7, 8],
  [9, 1, 5],
  [4, 3, 8],
  [6, 2, 7],
  [8, 5, 1],
];

describe('rules in place of an AI', () => {
  it('finds a filter with a number from the task, and a line for each entry', () => {
    const prompt =
      'List the orders of 100 or more, one line for each: "- customer: total".\n{{node.read.output}}';
    const found = proposal(
      prompt,
      seeds.map((seed) => {
        const list = orders(seed);
        const answer = list
          .filter((one) => one.total >= 100)
          .map((one) => `- ${one.customer.name}: ${String(one.total)}`);
        return past(
          { 'node.read.output': JSON.stringify({ page: 1, orders: list }) },
          answer.join('\n'),
        );
      }),
    );
    expect(found.change).toEqual({
      source: '{{node.read.output}}',
      changes: [
        { op: 'take', path: 'orders' },
        { op: 'keep', field: 'total', test: 'atLeast', value: '100' },
        { op: 'text', template: '- {{item.customer.name}}: {{item.total}}' },
      ],
    });
    expect(found.tried.every((one) => one.same)).toBe(true);
    expect(found.learnedFrom + found.tried.length).toBe(9);
    expect(ruleSentences(found.change)).toEqual([
      'Takes the list “orders”.',
      'Keeps only the entries that fit: “total” is at least “100”.',
      'Writes for each one “- [customer.name]: [total]”',
    ]);
  });

  it('finds a filter, a sort and the first ones, and keeps the data as data', () => {
    const found = proposal(
      'Give me the 3 largest open orders as JSON with id and total. {{input.orders}}',
      seeds.map((seed) => {
        const list = orders(seed);
        const answer = list
          .filter((one) => one.state === 'open')
          .sort((a, b) => b.total - a.total)
          .slice(0, 3)
          .map(({ id, total }) => ({ id, total }));
        return past(
          { 'input.orders': JSON.stringify(list) },
          `\`\`\`json\n${JSON.stringify(answer, null, 2)}\n\`\`\``,
        );
      }),
    );
    expect(found.change.changes).toContainEqual({
      op: 'sort',
      field: 'total',
      descending: true,
    });
    expect(found.change.changes).toContainEqual({
      op: 'keep',
      field: 'state',
      test: 'is',
      value: 'open',
    });
    expect(found.change.changes.at(-1)).toEqual({
      op: 'fields',
      fields: [{ from: 'id' }, { from: 'total' }],
    });
    expect(found.tried.every((one) => one.same)).toBe(true);
    expect(ruleSentences(found.change, found.tried[0]?.past)).toContain(
      'Sorts them by “total”, the largest first.',
    );
  });

  it('is not misled by entries that look alike in the answer', () => {
    const list = (seed: number): Order[] => {
      const all = orders(seed);
      const open = all.find((one) => one.state === 'open' && one.total >= 100);
      // The same customer and total again, first in the list and not open.
      return open === undefined
        ? all
        : [{ ...open, id: `B-${String(seed)}`, state: 'late' }, ...all];
    };
    const found = proposal(
      'The open orders of 100 or more, the largest first: "- customer: total". {{input.orders}}',
      seeds.map((seed) =>
        past(
          { 'input.orders': JSON.stringify(list(seed)) },
          list(seed)
            .filter((one) => one.state === 'open' && one.total >= 100)
            .sort((a, b) => b.total - a.total)
            .map((one) => `- ${one.customer.name}: ${String(one.total)}`)
            .join('\n'),
        ),
      ),
    );
    expect(found.change.changes.slice(0, -1)).toEqual([
      { op: 'keep', field: 'state', test: 'is', value: 'open' },
      { op: 'keep', field: 'total', test: 'atLeast', value: '100' },
      { op: 'sort', field: 'total', descending: true },
    ]);
    expect(found.tried.every((one) => one.same)).toBe(true);
  });

  it('finds lines with a word, without duplicates', () => {
    const words = ['Bread', 'Milk', 'Bread', 'Tea', 'Oil', 'Milk'];
    const found = proposal(
      'Which of these are sold out? Only the names, each once.\n{{input.list}}',
      seeds.map((seed) => {
        const lines = words.map(
          (word, at) =>
            `${word} ${String((seed + at) % 3)}: ${(seed + at) % 2 === 0 ? 'sold out' : 'there'}`,
        );
        const kept = lines.filter((line) => line.endsWith('sold out'));
        return past({ 'input.list': [...lines, ...lines].join('\n') }, kept.join('\n'));
      }),
    );
    expect(found.change.changes.map(({ op }) => op)).toEqual(['keep', 'unique']);
    expect(found.tried.every((one) => one.same)).toBe(true);
  });

  it('counts and adds up', () => {
    const rule = (prompt: string, answer: (list: Order[]) => number): unknown =>
      proposal(
        `${prompt} {{input.orders}}`,
        seeds.map((seed) =>
          past(
            { 'input.orders': JSON.stringify(orders(seed)) },
            String(answer(orders(seed))),
          ),
        ),
      ).change.changes;
    expect(
      rule('How many are late?', (list) => list.filter((o) => o.state === 'late').length),
    ).toEqual([
      { op: 'keep', field: 'state', test: 'is', value: 'late' },
      { op: 'total', what: 'count' },
    ]);
    expect(
      rule('Add up the totals.', (list) => list.reduce((sum, one) => sum + one.total, 0)),
    ).toEqual([{ op: 'total', what: 'sum', field: 'total' }]);
  });

  it('puts the values of a text into a sentence, and stops when one is missing', () => {
    const names = ['Ada', 'Bo', 'Cy', 'Dee', 'Eli', 'Fay', 'Gus'];
    const found = proposal(
      'Write one friendly sentence.\n{{input.mail}}',
      names.map((name, at) =>
        past(
          {
            'input.mail': `Name: ${name}\nArrival: ${String(at + 3)} May\nRoom: ${String(at + 101)}`,
          },
          `Dear ${name}, room ${String(at + 101)} is ready on ${String(at + 3)} May.`,
        ),
      ),
    );
    expect(found.tried.every((one) => one.same)).toBe(true);
    expect(found.change.changes[0]).toMatchObject({ op: 'pick', strict: true });
    expect(ruleSentences(found.change).at(-1)).toMatch(/^Writes “Dear \[/);
  });

  it('says so when there is no rule, or too little to see one', () => {
    const texts = [
      'The pool is cold.',
      'Great stay!',
      'Too loud.',
      'Nice food.',
      'Hm.',
      'Ok',
    ];
    const answers = [
      'Heat the pool',
      'Nothing',
      'Quiet hours',
      'Thank the cook',
      'Ask',
      'Rest',
    ];
    const all = texts.map((text, at) => past({ 'input.text': text }, answers[at] ?? ''));
    expect(findRule('What should we do? {{input.text}}', all)).toEqual({
      none: 'noRule',
      answers: 6,
    });
    expect(findRule('What? {{input.text}}', all.slice(0, 4))).toEqual({
      none: 'few',
      answers: 4,
    });
    // The same text again is no other proof.
    const again = all.slice(0, 4).flatMap((one) => [one, { ...one, runId: 'again' }]);
    expect(findRule('What? {{input.text}}', again)).toEqual({ none: 'few', answers: 4 });
    // Always the same answer, whatever comes in.
    const fine = texts.map((text) => past({ 'input.text': text }, 'PASS'));
    expect(findRule('Is it fine? {{input.text}}', fine)).toMatchObject({
      none: 'noRule',
    });
  });

  it('never takes numbers for the texts that the AI wrote', () => {
    const [prompt, none] = ['Give the ids. {{input.list}}', 'noRule'];
    const some = lists.map((ids, at) => ids.slice(0, 2 + (at % 2)));
    const given = (write: (id: number) => unknown): PastAnswer[] =>
      some.map((ids) =>
        past(
          { 'input.list': JSON.stringify(ids.map((id) => ({ id, name: 'x' }))) },
          JSON.stringify(ids.map((id) => ({ id: write(id) }))),
        ),
      );
    expect(
      proposal(
        prompt,
        given((id) => id),
      ).tried.every((one) => one.same),
    ).toBe(true);
    expect(findRule(prompt, given(String))).toMatchObject({ none });
    // Spaces in a text of the data count too.
    const spaced = some.map((ids) =>
      past(
        { 'input.list': JSON.stringify(ids.map((id) => ({ id: `${String(id)} ` }))) },
        JSON.stringify(ids.map((id) => ({ id: String(id) }))),
      ),
    );
    expect(findRule(prompt, spaced)).toMatchObject({ none });
  });

  it('learns from an answer that it got wrong, and then does not count it', () => {
    // The first lists come sorted, so only a later one shows that it sorts.
    const found = proposal(
      'Sort them. {{input.list}}',
      lists.map((list) =>
        past(
          { 'input.list': list.join('\n') },
          [...list].sort((a, b) => a - b).join('\n'),
        ),
      ),
    );
    expect(found.change.changes).toEqual([{ op: 'sort' }]);
    expect(found.learnedFrom).toBe(5);
    expect(found.tried).toHaveLength(3);
  });

  it('never learns from what the person keeps apart', () => {
    const all = lists.map((list, index) =>
      past(
        { 'input.list': list.join('\n') },
        [...list].sort((a, b) => a - b).join('\n'),
        index > 3 ? { apart: true } : {},
      ),
    );
    // Only what is kept apart shows that it sorts, so no rule is found.
    expect(findRule('Sort them. {{input.list}}', all)).toMatchObject({ none: 'noRule' });
  });

  it.each([1, 8])('shows the answers that a rule does not give (%i)', (odd) => {
    const found = findRule(
      'Only the open ones. {{input.orders}}',
      seeds.map((seed) => {
        const open = orders(seed).filter((one) => one.state === 'open');
        // Once the AI did something else.
        const kept = seed === odd ? open.slice(1) : open;
        return past(
          { 'input.orders': JSON.stringify(orders(seed)) },
          JSON.stringify(kept),
        );
      }),
    );
    expect(found).toMatchObject({ proposal: { change: { changes: [{ op: 'keep' }] } } });
    if (!('proposal' in found)) return;
    const wrong = found.proposal.tried.filter((one) => !one.same);
    expect(wrong).toHaveLength(1);
    expect(wrong[0]?.now).toContain('open');
  });
});

it('chooses round numbers', () => {
  expect(roundest(48, 53)).toBe(50);
  expect(roundest(99, 100)).toBe(100);
  expect(roundest(0.2, 0.31)).toBe(0.3);
  expect(roundest(7, 8)).toBe(8);
});

it('puts the step in the place of the AI and keeps its lines', () => {
  const workflow = createEmptyWorkflow('Orders');
  const ai = {
    id: 'think',
    type: 'agent' as const,
    label: 'Sort them',
    position: { x: 1, y: 2 },
    config: { prompt: 'Sort {{input.list}}', agentProfileId: 'a', maxVisits: 4 },
  };
  const change = { source: '{{input.list}}', changes: [{ op: 'sort' as const }] };
  const next = withoutAi(
    { ...workflow, nodes: [...workflow.nodes, ai] },
    'think',
    change,
  );
  expect(next.edges).toBe(workflow.edges);
  expect(next.nodes.at(-1)).toEqual({
    ...ai,
    type: 'data',
    config: { data: change, maxVisits: 4 },
  });
});

it('adds up what the last 30 days took', () => {
  const now = Date.UTC(2026, 5, 1);
  const day = (days: number): string => new Date(now - days * 86_400_000).toISOString();
  expect(
    savingOf(
      [
        past({}, 'a', { at: day(1), costUsd: 0.02, durationMs: 4_000 }),
        past({}, 'b', { at: day(2), durationMs: 8_000 }),
        past({}, 'c', { at: day(3), costUsd: 0.04, durationMs: 90_000 }),
        past({}, 'd', { at: day(40), costUsd: 5 }),
      ],
      now,
    ),
  ).toEqual({ answers: 3, eachMs: 8_000, costUsd: 0.06, unknownCosts: 1 });
});
