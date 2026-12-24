import { describe, expect, it } from 'vitest';
import cases from '../test/by-hand.json';
import type { RunStamp } from './dashboard';
import { minutesText, readByHand, timeBack } from './time-back';

const NOW = new Date(2026, 11, 24, 12).getTime();
const stamp = (
  workflowId: string,
  daysAgo: number,
  more?: Partial<RunStamp>,
): RunStamp => ({
  workflowId,
  status: 'succeeded',
  startedAt: new Date(NOW - daysAgo * 86_400_000).toISOString(),
  ...more,
});

describe('the time that workflows gave back', () => {
  it('takes the same answers as the computer', () => {
    for (const value of cases.good) expect(() => readByHand(value), value).not.toThrow();
    for (const value of cases.bad)
      expect(() => readByHand(value), value).toThrow('minutes');
    expect(readByHand('{"wf-a":15}')).toEqual({ 'wf-a': 15 });
  });

  it('counts only real runs that worked, in the last 30 days', () => {
    const found = timeBack(
      [
        stamp('a', 0),
        stamp('a', 29),
        stamp('a', 31),
        stamp('a', 1, { status: 'failed' }),
        stamp('a', 1, { practice: true }),
        stamp('b', 2),
      ],
      { a: 45, gone: 480 },
      NOW,
    );
    expect(found).toMatchObject({ minutes: 90, runs: 2 });
    // The form also asks about those without an answer.
    expect([...found.worked]).toEqual([
      ['a', 2],
      ['b', 1],
    ]);
    expect(timeBack([], {}, NOW).minutes).toBe(0);
  });

  it('reads like a person says it', () => {
    expect([5, 60, 200, 60_000].map(minutesText)).toEqual([
      '5 min',
      '1 h',
      '3 h 20 min',
      '1,000 h',
    ]);
  });
});
