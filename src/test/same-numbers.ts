import { expect } from 'vitest';

/** The same shape with the same numbers, but for the last digits. */
export function sameNumbers(found: unknown, wanted: unknown, path = ''): void {
  if (typeof found === 'number' && typeof wanted === 'number') {
    const most = 1e-6 * Math.max(Math.abs(found), Math.abs(wanted), 1e-6);
    expect(Math.abs(found - wanted), `${path}: ${String(found)} ${String(wanted)}`)
      // Not equal, because Rust and a browser can round the last digit apart.
      .toBeLessThanOrEqual(most);
    return;
  }
  const both = [found, wanted];
  if (!both.every((one) => typeof one === 'object' && one !== null)) {
    expect(found, path).toEqual(wanted);
    return;
  }
  const [a, b] = both as [Record<string, unknown>, Record<string, unknown>];
  expect(Object.keys(a).sort(), path).toEqual(Object.keys(b).sort());
  for (const key of Object.keys(a)) sameNumbers(a[key], b[key], `${path}.${key}`);
}
