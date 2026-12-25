import { describe, expect, it } from 'vitest';
import {
  countRange,
  roughNumber,
  roughTime,
  shareRange,
  timeRange,
  usdRange,
} from './roughly';

const ends = (low: number, high: number): { low: number; high: number } => ({
  low,
  high,
});
const MIN = 60_000;

describe('numbers that are not exact', () => {
  it('says a time in the unit that fits, with two digits', () => {
    expect(
      [0, 400, 1_000, 34_567, 89_000, 100_000, 42.4 * MIN, 150 * MIN, 50 * 60 * MIN].map(
        roughTime,
      ),
    ).toEqual([
      'no time',
      'less than a second',
      '1 second',
      '35 seconds',
      '89 seconds',
      '1.7 minutes',
      '42 minutes',
      '2.5 hours',
      '2.1 days',
    ]);
  });

  it('names the unit once when both ends share it', () => {
    expect(timeRange(ends(40 * MIN, 65 * MIN))).toBe('40 to 65 minutes');
    expect(timeRange(ends(50_000, 3 * MIN))).toBe('50 seconds to 3 minutes');
    expect(timeRange(ends(1 * MIN, 1.001 * MIN))).toBe('60 seconds');
    expect(timeRange(ends(0, 4 * MIN))).toBe('up to 4 minutes');
    expect(timeRange(ends(0, 0))).toBe('no time');
  });

  it('says money, shares and counts', () => {
    expect(usdRange(ends(0.051, 0.119))).toBe('USD 0.05 to 0.12');
    expect(usdRange(ends(0.001, 0.02))).toBe('up to USD 0.02');
    expect(usdRange(ends(0.001, 0.002))).toBe('less than USD 0.01');
    expect(usdRange(ends(0, 0))).toBe('USD 0.00');
    expect(usdRange(ends(1234, 1250))).toBe('USD 1,200 to 1,300');
    expect(shareRange(ends(0.03, 0.08))).toBe('3 to 8 of 100');
    expect(shareRange(ends(0, 0))).toBe('0 of 100');
    expect(shareRange(ends(0, 0.004))).toBe('fewer than 1 of 100');
    expect(countRange(ends(0.01, 2.34))).toBe('up to 2.3');
    expect(countRange(ends(2, 2))).toBe('2');
    expect(roughNumber(1234)).toBe('1,200');
  });
});
