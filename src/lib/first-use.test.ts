import { expect, it } from 'vitest';
import cases from '../test/again.json';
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
const found = (...pieces: Piece[]): Benefit =>
  benefitOf(
    { from: '1970-01-01T00:00:00Z', to: '2027-01-01T00:00:00Z', workflowIds: [] },
    [...pieces].reverse(),
    (id) => `Name of ${id}`,
    {},
    {},
  );
const at = (day: number): number => START + day * 86_400_000;
const of = (pieces: Piece[], day: number): unknown =>
  beginnings(found(...pieces), at(day)).map(({ tries, secondWeek }) => [
    tries,
    secondWeek,
  ]);

it('takes the same answers as the engine', () => {
  for (const one of cases.good) expect(() => readAgain(one), one).not.toThrow();
  for (const one of cases.bad) expect(() => readAgain(one), one).toThrow('yes or no');
});

it('counts the tries until the first result', () => {
  expect(of([piece('a', 0, 'failed'), piece('a', 1, 'finished')], 2)).toEqual([
    [2, 'early'],
  ]);
  // A look with nothing new and work that still runs are no tries.
  expect(
    of([piece('a', 0, 'nothing'), piece('a', 1, 'finished'), piece('a', 2, 'open')], 2),
  ).toEqual([[1, 'early']]);
  expect(of([piece('a', 0, 'failed'), piece('a', 1, 'declined')], 30)).toEqual([
    [2, undefined],
  ]);
  expect(of([piece('a', 0, 'nothing')], 30)).toEqual([]);
});

it('looks at days 8 to 14 after the first result', () => {
  const first = piece('a', 0, 'finished');
  const then = (day: number, more?: Partial<Piece>): Piece =>
    piece('a', day, 'finished', more);
  expect(of([first, then(6.9), then(14)], 30)).toEqual([[1, 'unused']]);
  expect(of([first, then(7)], 8)).toEqual([[1, 'used']]);
  expect(of([first, then(13.9)], 30)).toEqual([[1, 'used']]);
  // Corrected is known only when the week is over.
  expect(of([first, then(8, { reworded: 1 })], 9)).toEqual([[1, 'early']]);
  expect(of([first, then(8, { reworded: 1 })], 14)).toEqual([[1, 'corrected']]);
  expect(of([first, then(8, { rejected: 1 }), then(9)], 14)).toEqual([[1, 'used']]);
});

it('leaves a workflow out when its first day is not known', () => {
  const all = found(piece('a', 0, 'finished'), piece('b', 1, 'finished'));
  const cut = { ...all, pieces: all.pieces.slice(0, 1), leftOut: 1 };
  expect(beginnings(cut, at(30)).map(({ workflowId }) => workflowId)).toEqual(['b']);
});

it('gives feedback without a name or a day', () => {
  const all = found(
    piece('a', 0, 'finished', { costUsd: 0.5, looks: 2 }),
    piece('a', 8, 'finished'),
    piece('b', 0, 'failed', { unknownCosts: 1 }),
    piece('c', 9, 'finished', { corrections: 1 }),
  );
  const sums = lasting(beginnings(all, at(10)), { a: true, c: false, gone: true });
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
  expect(feedbackText(lasting([], {}), found(), '9.9.9')).toContain('not known yet');
});
