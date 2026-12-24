import { expect, it } from 'vitest';
import { scheduleText } from './schedule-text';
import { weeklyKind, WEEKDAYS, type WeekdayDto } from './schedule-times';

it('says when a schedule runs as a person would', () => {
  const at = (...days: WeekdayDto[]): string =>
    scheduleText(weeklyKind({ days, hour: 9, minute: 5 }));
  expect(at('fri')).toBe('every Friday at 9:05 AM');
  expect(at('wed', 'mon')).toBe('every Monday and Wednesday at 9:05 AM');
  expect(at('sat', 'mon', 'wed')).toBe('every Monday, Wednesday and Saturday at 9:05 AM');
  expect(at('mon', 'tue', 'wed', 'thu', 'fri')).toBe('every weekday at 9:05 AM');
  expect(at(...WEEKDAYS)).toBe('every day at 9:05 AM');
  expect(scheduleText({ kind: 'daily', hour: 20, minute: 0 })).toBe(
    'every day at 8:00 PM',
  );
  const every = (everySecs: number): string =>
    scheduleText({ kind: 'interval', everySecs });
  expect([every(900), every(3600), every(172_800)]).toEqual([
    'every 15 minutes',
    'every hour',
    'every 2 days',
  ]);
  expect(scheduleText({ kind: 'cron', expr: '0 9 * * 1-5' })).toBe(
    'at the cron times 0 9 * * 1-5',
  );
});
