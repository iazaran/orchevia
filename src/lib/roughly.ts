// Numbers that are not exact, in words. Two digits say enough: more would
// look as if somebody knew it exactly.
import { decimals, locale } from './language';
import type { Range } from './what-if';

type Ends = Pick<Range, 'low' | 'high'>;

/** “42”, “0.35”, “1,200”. */
export const roughNumber = (value: number): string =>
  new Intl.NumberFormat(locale(), { maximumSignificantDigits: 2 }).format(value);

const TIMES = [
  { most: 90, seconds: 1, one: 'second', many: 'seconds' },
  { most: 90 * 60, seconds: 60, one: 'minute', many: 'minutes' },
  { most: 36 * 3600, seconds: 3600, one: 'hour', many: 'hours' },
  { most: Infinity, seconds: 86_400, one: 'day', many: 'days' },
] as const;

function inUnit(ms: number): { count: string; unit: string } {
  const secs = ms / 1000;
  const unit = TIMES.find(({ most }) => secs < most) ?? TIMES[3];
  const count = roughNumber(secs / unit.seconds);
  return { count, unit: count === '1' ? unit.one : unit.many };
}

/** “42 minutes”. */
export function roughTime(ms: number): string {
  if (ms < 1000) return ms <= 0 ? 'no time' : 'less than a second';
  const { count, unit } = inUnit(ms);
  return `${count} ${unit}`;
}

/** “40 to 65 minutes”, or one time when both ends read the same. */
export function timeRange({ low, high }: Ends): string {
  const [from, to] = [roughTime(low), roughTime(high)];
  if (from === to) return to;
  if (low < 1000) return `up to ${to}`;
  const [a, b] = [inUnit(low), inUnit(high)];
  return a.unit === b.unit ? `${a.count} to ${to}` : `${from} to ${to}`;
}

/** “USD 0.05 to 0.12”. */
export function usdRange({ low, high }: Ends): string {
  const text = (value: number): string =>
    value >= 100 ? roughNumber(value) : decimals(value, 2);
  if (high < 0.005)
    return high <= 0 ? `USD ${decimals(0, 2)}` : `less than USD ${decimals(0.01, 2)}`;
  const [from, to] = [text(low), text(high)];
  if (from === to) return `USD ${to}`;
  return low < 0.005 ? `up to USD ${to}` : `USD ${from} to ${to}`;
}

/** “3 to 8”, when 100 are looked at. */
export function perHundred({ low, high }: Ends): string {
  if (high <= 0) return '0';
  if (high < 0.01) return 'fewer than 1';
  const [from, to] = [String(Math.round(low * 100)), String(Math.round(high * 100))];
  return from === to ? to : `${from} to ${to}`;
}
/** “3 to 8 of 100”. */
export const shareRange = (share: Ends): string => `${perHundred(share)} of 100`;

/** “2 to 3.5”. */
export function countRange({ low, high }: Ends): string {
  const [from, to] = [roughNumber(low), roughNumber(high)];
  if (from === to) return to;
  return low < 0.05 ? `up to ${to}` : `${from} to ${to}`;
}
