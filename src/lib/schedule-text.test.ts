import { expect, it } from 'vitest';
import { setLanguage, setWordsForTests, shown } from './language';
import { scheduleText, scheduleTitle } from './schedule-text';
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

it('begins with a capital in every language', async () => {
  const at = weeklyKind({ days: ['mon'], hour: 9, minute: 5 });
  expect(scheduleTitle(at)).toBe('Every Monday at 9:05 AM');
  await setLanguage('de');
  setWordsForTests('de', {
    'every {0} at {1}': 'jeden {0} um {1}',
    '{0} at {1}': '{0} um {1}',
    'every {0}': 'jeden {0}',
    Monday: 'Montag',
    'every {0} minutes': 'alle {0} Minuten',
  });
  try {
    expect(scheduleTitle(at)).toMatch(/^Jeden Montag um 0?9:05$/);
    // Shown once more on the page, it stays as it is.
    expect(shown(scheduleTitle({ kind: 'interval', everySecs: 900 }))).toBe(
      'Alle 15 Minuten',
    );
  } finally {
    setWordsForTests('de', null);
    await setLanguage('en');
  }
});
