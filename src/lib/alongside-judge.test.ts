import { describe, expect, it } from 'vitest';
import cases from '../test/alongside.json';
import type { AlongsideItem, Judged, Observation } from './alongside';
import { expected, judge, ownWords, sameCell } from './alongside-judge';
import { samePlace, type Watcher } from './scheduler';

const NOW = '2027-01-01T12:00:00Z';

type Case = (typeof cases.judge)[number];

const itemOf = (one: Case): AlongsideItem =>
  ({ tries: 1, inputs: {}, ...cases.item, ...one.item }) as unknown as AlongsideItem;
const seenOf = (one: Case): Observation =>
  ({
    ...cases.seen,
    ...one.seen,
    plan: { ...cases.plan, ...one.plan },
  }) as unknown as Observation;

/** The engine writes no parts of a second. */
const plain = ({ until, ...one }: Judged): unknown => ({
  ...one,
  ...(until !== undefined && { until: until.replace('.000Z', 'Z') }),
});

describe('what was suggested beside what the person did', () => {
  it.each(cases.judge.map((one) => [one.name, one] as const))('%s', (_, one) => {
    const item = itemOf(one);
    expect(plain(judge(item, seenOf(one), Date.parse(one.now ?? NOW)))).toEqual(
      one.judged,
    );
    if (one.expected !== undefined) expect(expected(item)).toEqual(one.expected);
  });

  it('never calls something the same that cannot be seen', () => {
    for (const one of cases.judge.filter(({ judged }) => judged.verdict === 'same')) {
      const { did } = itemOf(one);
      const seen = seenOf(one);
      const looked = seen.comparedAt !== undefined;
      expect(did !== undefined || looked, one.name).toBe(true);
    }
  });

  it.each(cases.ownWords)('takes only the own words of a mail: %j', (text, own) => {
    expect(ownWords(text)).toBe(own);
  });

  it.each(cases.sameCell)('compares cells: %s and %s', (one, other, same) => {
    expect(sameCell(String(one), String(other))).toBe(same);
  });

  it.each(cases.samePlace)('compares what is watched: $name', (one) => {
    const { mailbox, ...rest } = { mailbox: undefined, ...one.watcher, ...one.other };
    const other = { ...rest, ...(mailbox != null && { mailbox }) } as unknown as Watcher;
    const watcher = one.watcher as unknown as Watcher;
    expect(samePlace(watcher, other)).toBe(one.same);
    expect(samePlace(other, watcher)).toBe(one.same);
  });
});
