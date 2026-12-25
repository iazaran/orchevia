import { expect, it } from 'vitest';
import cases from '../test/again.json';
import weeks from '../test/first-weeks.json';
import type { Benefit, Ended, Piece } from './benefit';
import { benefitOf } from './benefit';
import { beginnings, feedbackText, lasting, readAgain } from './first-use';

const START = Date.parse('2026-12-01T09:00:00Z');
const piece = (
  workflowId: string,
  day: number,
  ended: Ended,
  more: Partial<Piece> = {},
): Piece => ({
  runId: `${workflowId}-${String(day)}`,
  workflowId,
  startedAt: new Date(START + day * 86_400_000).toISOString(),
  ended,
  costUsd: 0,
  unknownCosts: 0,
  onPlan: 0,
  duplicates: 0,
  facts: 0,
  letThrough: 0,
  repaired: 0,
  rejected: 0,
  reworded: 0,
  corrections: 0,
  looks: 0,
  ...more,
});
const at = (day: number): string => new Date(START + day * 86_400_000).toISOString();
const found = (pieces: Piece[], to = at(30)): Benefit =>
  benefitOf(
    { from: '1970-01-01T00:00:00Z', to, workflowIds: [] },
    [...pieces].reverse(),
    (id) => `Name of ${id}`,
    {},
    {},
  );

it('takes the same answers as the engine', () => {
  for (const one of cases.good) expect(() => readAgain(one), one).not.toThrow();
  for (const one of cases.bad) expect(() => readAgain(one), one).toThrow('yes or no');
});

/** The desktop app says the same, `benefit/tests.rs`. */
it.each(weeks.cases.map((one) => [one.name, one] as const))(
  'tells how it began: %s',
  (_name, one) => {
    const pieces = one.pieces.map(({ day, ended, ...more }) =>
      piece('a', day, ended as Ended, more),
    );
    const { tries, first, secondWeek } = one;
    const began = beginnings(found(pieces, at(one.now)));
    if (tries === undefined) expect(began).toEqual([]);
    else
      expect(began).toEqual([
        {
          workflowId: 'a',
          workflow: 'Name of a',
          tries,
          ...(first !== undefined && { first: at(first), secondWeek }),
        },
      ]);
  },
);

it('knows the beginning of a workflow with more work than the list shows', () => {
  const pieces = Array.from({ length: 1_001 }, (_, index) =>
    piece('a', index / 50, 'finished'),
  );
  const all = found([piece('b', 0, 'failed'), ...pieces]);
  expect(all.leftOut).toBe(2);
  expect(beginnings(all)).toEqual([
    {
      workflowId: 'a',
      workflow: 'Name of a',
      tries: 1,
      first: at(0),
      secondWeek: 'used',
    },
    { workflowId: 'b', workflow: 'Name of b', tries: 1 },
  ]);
});

it('gives feedback without a name or a day', () => {
  const all = found(
    [
      piece('a', 0, 'finished', { costUsd: 0.5, looks: 2 }),
      piece('b', 0, 'failed', { unknownCosts: 1 }),
      piece('a', 8, 'finished'),
      piece('c', 9, 'finished', { corrections: 1 }),
    ],
    at(10),
  );
  const sums = lasting(beginnings(all), { a: true, c: false, gone: true });
  expect(sums).toEqual({
    workflows: 3,
    worked: 2,
    atOnce: 2,
    known: 1,
    used: 1,
    answered: 2,
    again: 1,
  });
  const text = feedbackText(sums, all, '9.9.9');
  expect(text).toContain('A result at the first try: 2 of 3');
  expect(text).toContain('second week, without a correction: 1 of 1');
  expect(text).toContain('Would be used for the next one: 1 of 2');
  expect(text).toContain('USD 0.50\nAI steps that did not say their cost: 1');
  expect(text).not.toMatch(/Name of|2026/);
  expect(feedbackText(lasting([], {}), found([]), '9.9.9')).toContain('not known yet');
});
