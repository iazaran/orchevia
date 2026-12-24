/** How the interface says when a schedule runs (v1.2.0). */
import { locale } from './language';
import { WEEKDAYS, weeklyTimes, type WeekdayDto } from './schedule-times';
import type { ScheduleKind } from './scheduler';
import { formatTime } from './time';
import { everyText } from './watch-kinds';

export const DAY_NAMES: Record<WeekdayDto, string> = {
  mon: 'Monday',
  tue: 'Tuesday',
  wed: 'Wednesday',
  thu: 'Thursday',
  fri: 'Friday',
  sat: 'Saturday',
  sun: 'Sunday',
};

/** "9:00 AM" or "09:00", as this computer writes times. */
export const clockText = (at: { hour: number; minute: number }): string =>
  new Date(2026, 0, 1, at.hour, at.minute).toLocaleTimeString(locale(), {
    hour: 'numeric',
    minute: '2-digit',
  });

/** "every weekday", "every Monday and Friday". */
export function daysText(days: readonly WeekdayDto[]): string {
  const chosen = WEEKDAYS.filter((day) => days.includes(day));
  if (chosen.length === 7) return 'every day';
  if (chosen.join() === 'mon,tue,wed,thu,fri') return 'every weekday';
  const names = chosen.map((day) => DAY_NAMES[day]);
  const last = names.pop() ?? '';
  return `every ${names.length === 0 ? '' : `${names.join(', ')} and `}${last}`;
}

/** "every weekday at 8:00 AM", "every 15 minutes". */
export function scheduleText(kind: ScheduleKind): string {
  const weekly = weeklyTimes(kind);
  if (weekly !== undefined) return `${daysText(weekly.days)} at ${clockText(weekly)}`;
  switch (kind.kind) {
    case 'oneTime':
      return `once, on ${formatTime(kind.at)}`;
    case 'interval':
      return `every ${everyText(kind.everySecs).replace(/^1 /, '')}`;
    case 'daily':
      return `every day at ${clockText(kind)}`;
    case 'cron':
      return `at the cron times ${kind.expr}`;
    case 'weekly':
      return '';
  }
}
