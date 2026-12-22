import { describe, expect, it } from 'vitest';
import fixture from '../test/schedule-times.json';
import { nextRun, upcoming, validTimezone, weekDays } from './schedule-times';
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

  it('reads the days of old and new weekly schedules', () => {
    expect(weekDays({ weekday: 'fri' })).toEqual(['fri']);
    expect(weekDays({ weekday: 'fri', weekdays: [] })).toEqual(['fri']);
    expect(weekDays({ weekday: 'fri', weekdays: ['sun', 'mon', 'sun'] })).toEqual([
      'mon',
      'sun',
    ]);
  });
});
