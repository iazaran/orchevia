import { describe, expect, it } from 'vitest';
import type { Counts, Glance, Observation, Stage } from './alongside';
import {
  askLine,
  countLine,
  dayName,
  daysText,
  endLine,
  GROUPS,
  hoursText,
  resultLine,
  sinceSaved,
  stageLine,
  VERDICTS,
} from './alongside-words';

// A Monday, at noon here.
const NOW = new Date(2027, 0, 4, 12).getTime();
const day = (days: number): string =>
  new Date(new Date(2027, 0, 4 + days, 12)).toISOString();

const counts = (some: Partial<Counts> = {}): Counts => ({
  items: 0,
  preparing: 0,
  waiting: 0,
  asks: 0,
  open: 0,
  same: 0,
  different: 0,
  omission: 0,
  falseAlarm: 0,
  unclear: 0,
  earlier: 0,
  ...some,
});
const glance = (stage: Stage, more: Partial<Observation> = {}): Glance => ({
  observation: { stage, until: day(4), startedAt: day(0), ...more } as Observation,
  workflowName: 'Orders',
  counts: counts(),
});

describe('what the app says about a comparison', () => {
  it('names a day that is near, and a date that is not', () => {
    expect([0, 1, -1, 4, 7, -3].map((days) => dayName(day(days), NOW))).toEqual([
      'today',
      'tomorrow',
      'yesterday',
      'Friday',
      'January 11',
      'January 1',
    ]);
  });

  it('says where it stands in one sentence', () => {
    expect(stageLine(glance('running'), NOW)).toBe('Working alongside you until Friday.');
    expect(stageLine(glance('done', { until: day(-1) }), NOW)).toBe(
      'It worked alongside you until yesterday.',
    );
    expect(stageLine(glance('stopped', { endedAt: day(-3) }), NOW)).toBe(
      'It stopped on January 1.',
    );
    expect(stageLine(glance('stopped', { endedAt: day(0) }), NOW)).toBe(
      'It stopped today.',
    );
    expect(stageLine(glance('stopped', { endedWhy: 'It is on.' }), NOW)).toBe(
      'It is on.',
    );
    expect(stageLine(glance('stopped', { turnedOn: 'w' }), NOW)).toMatch(/turned it on/);
    for (const stage of ['changed', 'limit', 'comparing'] as const)
      expect(stageLine(glance(stage), NOW)).toMatch(/^It.+\.$/);
  });

  it('counts, and shows what it would have done otherwise without advice', () => {
    const week = counts({
      items: 23,
      preparing: 1,
      same: 17,
      different: 1,
      omission: 1,
      falseAlarm: 1,
      asks: 1,
      open: 1,
    });
    expect(countLine(week)).toBe('22 suggestions, 20 compared.');
    expect(resultLine(week)).toBe('In 3 of 20 cases it would have done something else.');
    expect(askLine(week)).toBe('2 items need a word from you.');
    expect(countLine(counts())).toBe('Nothing new came yet.');
    expect(countLine(counts({ items: 1, waiting: 1 }))).toBe('1 suggestion, 0 compared.');
    expect(resultLine(counts({ items: 1, waiting: 1 }))).toBe('Nothing is compared yet.');
    expect(resultLine(counts({ items: 1, same: 1 }))).toMatch(/the same as you/);
    expect(resultLine(counts({ items: 2, same: 2 }))).toBe(
      'In all 2 cases it would have done the same as you.',
    );
    expect(askLine(counts({ unclear: 1 }))).toBe('1 item needs a word from you.');
    expect(askLine(week.asks === 0 ? week : counts())).toBeNull();
  });

  it('says how long and until when', () => {
    expect([1, 3, 7, 14].map(daysText)).toEqual(['a day', '3 days', 'a week', '2 weeks']);
    expect([1, 5, 24, 48].map(hoursText)).toEqual([
      'an hour',
      '5 hours',
      'a day',
      '2 days',
    ]);
    const plan = { days: 7 } as Parameters<typeof endLine>[0];
    expect(endLine(plan, NOW)).toMatch(/after a week, on Monday,? January 11\./);
  });

  it('says when the workflow was saved after the comparison', () => {
    const { observation } = glance('done', { endedAt: day(1) });
    expect(sinceSaved(observation, day(0))).toBe('');
    expect(sinceSaved(observation, undefined)).toBe('');
    expect(sinceSaved(observation, day(2))).toMatch(/can do something else now/);
  });

  it('puts every kind of item into one group beside all', () => {
    for (const verdict of Object.keys(VERDICTS))
      expect(
        GROUPS.filter(({ of }) => (of as readonly string[] | null)?.includes(verdict)),
        verdict,
      ).toHaveLength(1);
  });
});
