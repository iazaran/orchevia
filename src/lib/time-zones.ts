import { pairedBrowser } from './backend';
import { shown } from './language';
import { scheduleTitle } from './schedule-text';
import { computerTimeZone, validTimezone } from './schedule-times';
import type { Schedule } from './scheduler';

/** Every zone name the browser knows, or only this computer's in an old one. */
export function timeZoneNames(): string[] {
  try {
    return Intl.supportedValuesOf('timeZone').filter((zone) => zone.includes('/'));
  } catch {
    return [computerTimeZone()].filter((zone) => zone.includes('/'));
  }
}

/** How a stored zone reads in the app: `America/New_York` as "America/New York".
 * `local` is the zone of the computer that runs the schedule, which a paired
 * browser elsewhere cannot name. */
export function timeZoneLabel(timezone: string): string {
  const lower = timezone.trim().toLowerCase();
  if (lower === 'local')
    return pairedBrowser() !== null
      ? 'The computer’s time zone'
      : `This computer (${computerTimeZone().replaceAll('_', ' ')})`;
  if (lower === 'utc') return 'UTC';
  if (/^[+-]?\d/.test(lower)) return `UTC${/^\d/.test(lower) ? '+' : ''}${lower}`;
  return timezone.trim().replaceAll('_', ' ');
}

/**
 * The zone of the times that a person sees and types here. In a paired browser
 * that is the zone of the browser: its computer may be in another one.
 */
export function ownTimeZone(): string {
  if (pairedBrowser() === null) return 'local';
  const zone = computerTimeZone();
  return validTimezone(zone) ? zone : 'local';
}

/** " (America/New York)" behind the times of a schedule, or "" for the zone of
 * the person who reads it. A single date is shown in their own time already. */
export function zoneNote(kind: { kind: string }, timezone: string): string {
  const zone = timezone.trim().toLowerCase();
  if (kind.kind === 'oneTime' || timezone.trim() === ownTimeZone()) return '';
  return ` (${timeZoneLabel(zone === 'utc' ? zone : timezone)})`;
}

/** The zone to store for what a person typed or picked: a label from the list,
 * a zone name, a city on its own, or an offset. `undefined` when none fits. */
export function timeZoneFromText(text: string): string | undefined {
  const typed = text.trim().toLowerCase();
  if (typed === 'local' || typed === timeZoneLabel('local').toLowerCase()) return 'local';
  if (typed === 'utc') return 'utc';
  const offset = /^(?:utc|gmt)?\s*([+-])(\d{1,2}):(\d{2})$/.exec(typed);
  if (offset !== null) {
    const zone = `${offset[1] ?? '+'}${(offset[2] ?? '').padStart(2, '0')}:${offset[3] ?? ''}`;
    return validTimezone(zone) ? zone : undefined;
  }
  const name = typed.replace(/\s+/g, '_');
  const names = timeZoneNames();
  const exact = names.find((zone) => zone.toLowerCase() === name);
  if (exact !== undefined) return exact;
  // Older names, such as US/Pacific, are not in the list but still work.
  if (name.includes('/')) return validTimezone(name) ? text.trim() : undefined;
  const places = names.filter((zone) => zone.toLowerCase().endsWith(`/${name}`));
  return places.length === 1 ? places[0] : undefined;
}

/** "Every day at 9:00 AM (Asia/Tokyo)". */
export const scheduleWhen = ({
  kind,
  timezone,
}: Pick<Schedule, 'kind' | 'timezone'>): string =>
  `${scheduleTitle(kind)}${shown(zoneNote(kind, timezone))}`;
