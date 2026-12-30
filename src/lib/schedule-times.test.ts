import { describe, expect, it } from 'vitest';
import fixture from '../test/schedule-times.json';
import {
  checkCron,
  nextRun,
  upcoming,
  validTimezone,
  weeklyKind,
  weeklyTimes,
} from './schedule-times';
import type { ScheduleKind } from './scheduler';

describe('schedule times', () => {
  // `schedule.rs` reads the same file, so both sides give the same slots.
  it.each(fixture.slots)('$name', ({ kind, timezone, now, next }) => {
    const slots = upcoming(
      kind as ScheduleKind,
      timezone,
      new Date(now),
      next.length,
    ).map((slot) => slot.toISOString().replace('.000Z', 'Z'));
    expect(slots).toEqual(next);
  });

  it('knows the same time zones as the desktop app', () => {
    for (const zone of fixture.validZones)
      expect(validTimezone(zone), `${zone} is a time zone`).toBe(true);
    for (const zone of fixture.invalidZones)
      expect(validTimezone(zone), `${zone} is not a time zone`).toBe(false);
  });

  it('gives no slot for a past one-time run, a bad zone or a bad cron', () => {
    const now = new Date('2026-03-04T10:00:00Z');
    expect(nextRun({ kind: 'oneTime', at: '2026-03-04T10:00:00Z' }, 'utc', now)).toBe(
      undefined,
    );
    expect(nextRun({ kind: 'daily', hour: 9, minute: 0 }, 'Mars/Olympus', now)).toBe(
      undefined,
    );
    expect(nextRun({ kind: 'cron', expr: 'often' }, 'utc', now)).toBe(undefined);
    expect(upcoming({ kind: 'interval', everySecs: 60 }, 'utc', now, 50)).toHaveLength(8);
  });

  it('stores several weekdays as a cron that every version runs', () => {
    const one = weeklyKind({ days: ['fri'], hour: 9, minute: 5 });
    expect(one).toEqual({ kind: 'weekly', weekday: 'fri', hour: 9, minute: 5 });
    expect(weeklyTimes(one)).toEqual({ days: ['fri'], hour: 9, minute: 5 });
    const some = weeklyKind({ days: ['sun', 'wed', 'mon'], hour: 9, minute: 5 });
    expect(some).toEqual({ kind: 'cron', expr: '5 9 * * 1,3,0' });
    expect(weeklyTimes(some)).toEqual({
      days: ['mon', 'wed', 'sun'],
      hour: 9,
      minute: 5,
    });
    for (const expr of [
      '5 9 * * 1',
      '5 9 * * 1-5',
      '5 9 1 * 1,3',
      '*/5 9 * * 1,3',
      '5 9 * * 1,7',
      '5 9 * * 01,3',
      '5 24 * * 1,3',
      '60 9 * * 1,3',
      '0x5 9 * * 1,3',
    ])
      expect(weeklyTimes({ kind: 'cron', expr }), expr).toBe(undefined);
  });

  // The same cases as in `schedule.rs`.
  it('goes on to the end after a step behind one number', () => {
    const from = new Date('2026-03-01T00:00:00Z');
    const slots = (expr: string): string[] => {
      const found: string[] = [];
      let now = from;
      for (let count = 0; count < 5; count += 1) {
        const slot = nextRun({ kind: 'cron', expr }, 'utc', now);
        if (slot === undefined) break;
        found.push(slot.toISOString().slice(8, 16));
        now = slot;
      }
      return found;
    };
    expect(slots('5/15 * * * *')).toEqual([
      '01T00:05',
      '01T00:20',
      '01T00:35',
      '01T00:50',
      '01T01:05',
    ]);
    expect(slots('0 9/4 * * *').slice(0, 4)).toEqual([
      '01T09:00',
      '01T13:00',
      '01T17:00',
      '01T21:00',
    ]);
    expect(slots('0 0 20/5 * *').slice(0, 3)).toEqual([
      '20T00:00',
      '25T00:00',
      '30T00:00',
    ]);
    expect(slots('5,30/20 * * * *').slice(0, 3)).toEqual([
      '01T00:05',
      '01T00:30',
      '01T00:50',
    ]);
    expect(() => checkCron('70/5 * * * *')).toThrow('Value out of range');
  });

  it('reads cron numbers as the desktop app does', () => {
    expect(() => checkCron('+5 * * * *')).not.toThrow();
    expect(() => checkCron('*/4294967295 * * * *')).not.toThrow();
    expect(() => checkCron('*/4294967296 * * * *')).toThrow("Bad step '4294967296'");
    expect(() => checkCron('++5 * * * *')).toThrow("Bad value '++5'");
  });
});

it.each(['5, 9 * * *', '5,,20 9 * * *', '0 9 * * ,1'])(
  'rejects an empty cron list item in %s instead of adding every slot',
  (expr) => {
    expect(() => checkCron(expr)).toThrow();
    expect(
      nextRun({ kind: 'cron', expr }, 'utc', new Date('2026-04-09T08:00:00Z')),
    ).toBeUndefined();
  },
);
