/** How the interface says when a schedule runs (v1.2.0). */
import { capital } from './capital';
import { asWritten, locale, shown } from './language';
import { WEEKDAYS, weeklyTimes, type WeekdayDto } from './schedule-times';
import type { ScheduleKind } from './scheduler';
import { formatTime } from './time';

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

/** Whole sentences: other languages do not put “every” and a number together. */
function intervalText(seconds: number): string {
  if (seconds % 86_400 === 0) {
    const days = seconds / 86_400;
    return days === 1 ? 'every day' : `every ${String(days)} days`;
  }
  if (seconds % 3600 === 0) {
    const hours = seconds / 3600;
    return hours === 1 ? 'every hour' : `every ${String(hours)} hours`;
  }
  if (seconds % 60 === 0) {
    const minutes = seconds / 60;
    return minutes === 1 ? 'every minute' : `every ${String(minutes)} minutes`;
  }
  return seconds === 1 ? 'every second' : `every ${String(seconds)} seconds`;
}

/** "every weekday at 8:00 AM", "every 15 minutes". */
export function scheduleText(kind: ScheduleKind): string {
  const weekly = weeklyTimes(kind);
  if (weekly !== undefined) {
    const days = daysText(weekly.days);
    const time = clockText(weekly);
    if (days === 'every day') return `every day at ${time}`;
    if (days === 'every weekday') return `every weekday at ${time}`;
    return `${days} at ${time}`;
  }
  switch (kind.kind) {
    case 'oneTime':
      return `once, on ${formatTime(kind.at)}`;
    case 'interval':
      return intervalText(kind.everySecs);
    case 'daily':
      return `every day at ${clockText(kind)}`;
    case 'cron':
      return `at the cron times ${kind.expr}`;
    case 'weekly':
      return '';
  }
}

/** The same as a text of its own, such as on a card: "Every 15 minutes". The
 * capital comes after the translation, else no language finds its words. */
export const scheduleTitle = (kind: ScheduleKind): string =>
  asWritten(capital(shown(scheduleText(kind))));
