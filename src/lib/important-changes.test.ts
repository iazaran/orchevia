import { expect, it } from 'vitest';
import {
  bothSeen,
  changeToShow,
  IMPORTANT_CHANGES,
  MAX_IMPORTANT_CHANGES_BYTES,
  readSeenChanges,
  writeSeenChanges,
  type ImportantChange,
} from './important-changes';

const LIST: readonly ImportantChange[] = [
  { id: 'newest', version: '1.10.0', text: 'The newest.' },
  { id: 'older', version: '1.9.2', text: 'An older one.' },
  { id: 'first', version: '1.5.0', text: 'The first one.' },
];
const shows = (since: string, ...closed: string[]): string | undefined =>
  changeToShow({ since, closed }, LIST)?.id;

it('shows the newest change that is new for a person and that nobody closed', () => {
  // Somebody from before the list existed.
  expect(shows('')).toBe('newest');
  expect(shows('', 'newest')).toBe('older');
  expect(shows('', 'newest', 'older', 'first')).toBeUndefined();
  // 1.10 is newer than 1.9, and a patch counts too.
  expect(shows('1.9.1', 'newest')).toBe('older');
  expect(shows('1.9.2')).toBe('newest');
  expect(shows('1.9.2', 'newest')).toBeUndefined();
  // Whoever started with the version of a change knows nothing else.
  expect(shows('1.10.0')).toBeUndefined();
  expect(shows('2.0.0')).toBeUndefined();
  expect(changeToShow({ since: '', closed: [] }, [])).toBeUndefined();
});

it('reads what was saved, and takes nothing else for it', () => {
  const seen = { since: '1.5.0', closed: ['first', 'older'] };
  expect(readSeenChanges(writeSeenChanges(seen))).toEqual(seen);
  for (const other of [null, '', 'x', 'null', '[]', '{}', '{"since":1,"closed":[]}'])
    expect(readSeenChanges(other)).toBeNull();
  expect(readSeenChanges('{"since":"","closed":[1,"a"]}')).toEqual({
    since: '',
    closed: ['a'],
  });
});

it('keeps what was closed in both places', () => {
  const here = { since: '1.5.0', closed: ['a', 'b'] };
  const there = { since: '', closed: ['b', 'c'] };
  expect(bothSeen(here, there)).toEqual({ since: '1.5.0', closed: ['b', 'c', 'a'] });
  expect(bothSeen(here, null)).toBe(here);
  expect(bothSeen(null, there)).toBe(there);
  expect(bothSeen(null, null)).toBeNull();
});

it('always fits into the setting, with the last ones that were closed', () => {
  const closed = Array.from(
    { length: 300 },
    (_, n) => `${'x'.repeat(26)}-${String(100 + n)}`,
  );
  const saved = writeSeenChanges({ since: '10.10.10', closed });
  expect(saved.length).toBeLessThanOrEqual(MAX_IMPORTANT_CHANGES_BYTES);
  expect(readSeenChanges(saved)?.closed.at(-1)).toBe(closed.at(-1));
});

it('has a list that the bar can use', () => {
  const ids = IMPORTANT_CHANGES.map(({ id }) => id);
  expect(new Set(ids).size).toBe(ids.length);
  for (const { id, version, text, link } of IMPORTANT_CHANGES) {
    expect(id).toMatch(/^[a-z0-9]+(?:-[a-z0-9]+)*$/);
    expect(id.length).toBeLessThanOrEqual(30);
    expect(version).toMatch(/^\d+\.\d+\.\d+$/);
    expect(text.length, 'one or two short sentences').toBeLessThanOrEqual(200);
    if (link !== undefined) expect(link).toMatch(/^https:\/\//);
  }
  const order = IMPORTANT_CHANGES.map(({ version }) =>
    version
      .split('.')
      .map((part) => part.padStart(4, '0'))
      .join('.'),
  );
  expect(order).toEqual([...order].sort().reverse());
});
