import type { ScheduleKind } from './scheduler';

/**
 * When a schedule runs: the TypeScript twin of `Zone`, `next_run` and
 * `upcoming` in `crates/core/src/schedule.rs`. The desktop app computes slots
 * in Rust; the browser mock uses these. `src/test/schedule-times.json` holds
 * both to the same answers.
 *
 * A wall-clock time that does not exist on the day the clocks change runs at
 * the first valid moment after it. One that exists twice runs the first time.
 */

export type WeekdayDto = 'mon' | 'tue' | 'wed' | 'thu' | 'fri' | 'sat' | 'sun';

export const WEEKDAYS: WeekdayDto[] = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'];

export interface WeeklyTimes {
  /** Monday first, one at least. */
  days: WeekdayDto[];
  hour: number;
  minute: number;
}

/** 0 = Sunday, as in cron. */
const cronDay = (day: WeekdayDto): number => (WEEKDAYS.indexOf(day) + 1) % 7;

/** A weekly schedule on one day or on several. Several days are stored as a
 * plain cron (`0 9 * * 1,3`), so that every version runs all of them. */
export function weeklyKind({ days, hour, minute }: WeeklyTimes): ScheduleKind {
  const chosen = WEEKDAYS.filter((day) => days.includes(day));
  const [first = 'mon'] = chosen;
  if (chosen.length < 2) return { kind: 'weekly', weekday: first, hour, minute };
  const list = chosen.map(cronDay).join(',');
  return { kind: 'cron', expr: `${String(minute)} ${String(hour)} * * ${list}` };
}

/** The days and time of a schedule that [weeklyKind] can make. */
export function weeklyTimes(kind: ScheduleKind): WeeklyTimes | undefined {
  if (kind.kind === 'weekly')
    return { days: [kind.weekday], hour: kind.hour, minute: kind.minute };
  if (kind.kind !== 'cron') return undefined;
  const found = /^(\S+) (\S+) \* \* ([0-6](?:,[0-6])+)$/.exec(kind.expr);
  const [minute, hour] = [cronNumber(found?.[1] ?? ''), cronNumber(found?.[2] ?? '')];
  const list = found?.[3];
  if (list === undefined || !(hour <= 23 && minute <= 59)) return undefined;
  const days = WEEKDAYS.filter((day) => list.includes(String(cronDay(day))));
  return { days, hour, minute };
}

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** Milliseconds east of UTC at an instant (milliseconds since 1970). */
type Zone = (instant: number) => number;

/** The zone this computer uses, as an IANA name. */
export function computerTimeZone(): string {
  return Intl.DateTimeFormat().resolvedOptions().timeZone;
}

function namedZone(timeZone: string): Zone | undefined {
  // Browsers also know a few names the desktop app's zone list does not have.
  if (/^systemv\//i.test(timeZone)) return undefined;
  let format: Intl.DateTimeFormat;
  try {
    format = new Intl.DateTimeFormat('en-US', {
      timeZone,
      calendar: 'gregory',
      numberingSystem: 'latn',
      hourCycle: 'h23',
      year: 'numeric',
      month: 'numeric',
      day: 'numeric',
      hour: 'numeric',
      minute: 'numeric',
      second: 'numeric',
    });
  } catch {
    return undefined;
  }
  return (instant) => {
    const part: Partial<Record<Intl.DateTimeFormatPartTypes, number>> = {};
    for (const { type, value } of format.formatToParts(instant))
      part[type] = Number(value);
    const shown = Date.UTC(
      part.year ?? 0,
      (part.month ?? 1) - 1,
      part.day ?? 1,
      part.hour ?? 0,
      part.minute ?? 0,
      part.second ?? 0,
    );
    return shown - Math.floor(instant / 1000) * 1000;
  };
}

/** `utc`, `local`, `±HH:MM`, or an IANA name in any letter case. Names need a
 * `/`: short ones such as `EST` or `Turkey` are not the same everywhere.
 * Mirrors `Zone::parse`. */
function parseZone(name: string): Zone | undefined {
  const trimmed = name.trim();
  const lower = trimmed.toLowerCase();
  if (lower === 'utc') return () => 0;
  if (lower === 'local') return namedZone(computerTimeZone()) ?? (() => 0);
  if (trimmed.includes('/')) return namedZone(trimmed);
  const match = /^([+-]?)(\d+):(\d+)$/.exec(trimmed);
  if (match === null) return undefined;
  const hours = Number(match[2]);
  const minutes = Number(match[3]);
  if (hours > 23 || minutes > 59) return undefined;
  const offset = (match[1] === '-' ? -1 : 1) * (hours * HOUR + minutes * MINUTE);
  return () => offset;
}

export function validTimezone(name: string): boolean {
  return parseZone(name) !== undefined;
}

/** What the zone's clock shows, written as if it were UTC. */
function wallAt(zone: Zone, instant: number): number {
  return instant + zone(instant);
}

/** The instant a wall-clock time stands for: its first occurrence when the
 * clocks go back over it, and the first valid moment after it when the clocks
 * jump over it. Mirrors `Zone::instant`. */
function instantOf(zone: Zone, wall: number): number {
  // Offsets go from -12 to +14 hours, so a day on each side is enough to see
  // the zone before and after a change near `wall`.
  let before = wall - 26 * HOUR;
  let after = wall + 26 * HOUR;
  const exact = [before, after]
    .map((side) => wall - zone(side))
    .filter((instant) => wallAt(zone, instant) === wall);
  if (exact.length > 0) return Math.min(...exact);
  // Skipped: find the second the clock jumps past `wall`.
  while (after - before > 1000) {
    const probe = before + Math.floor((after - before) / 2000) * 1000;
    if (wallAt(zone, probe) < wall) before = probe;
    else after = probe;
  }
  return after;
}

/** The smaller of the January and July offsets; mirrors `standard_offset`. */
function standardOffset(zone: Zone, year: number): number {
  return Math.min(zone(Date.UTC(year, 0, 1, 12)), zone(Date.UTC(year, 6, 1, 12)));
}

/** The first of `times` (in clock order) after `now`, on the dates that
 * `matches` accepts, looking `days` days ahead from today in the zone. */
function nextOn(
  zone: Zone,
  now: number,
  days: number,
  times: [hour: number, minute: number][],
  matches: (date: Date) => boolean,
): number | undefined {
  const today = Math.floor(wallAt(zone, now) / DAY) * DAY;
  for (let ahead = 0; ahead < days; ahead += 1) {
    const date = today + ahead * DAY;
    if (!matches(new Date(date))) continue;
    for (const [hour, minute] of times) {
      const slot = instantOf(zone, date + hour * HOUR + minute * MINUTE);
      if (slot > now) return slot;
    }
  }
  return undefined;
}

interface CronSpec {
  minutes: number[];
  hours: number[];
  days: number[];
  months: number[];
  /** 0 = Sunday. */
  weekdays: number[];
  daysAny: boolean;
  weekdaysAny: boolean;
}

/** As Rust reads a `u32`: digits after an optional plus sign. */
function cronNumber(text: string): number {
  const value = /^\+?\d+$/.test(text) ? Number(text) : NaN;
  return value <= 0xffffffff ? value : NaN;
}

function parseCronField(text: string, min: number, max: number): number[] {
  const values: number[] = [];
  for (const raw of text.split(',')) {
    const part = raw.trim();
    if (part === '') throw new Error(`Bad value '${part}' in '${text}'.`);
    const slash = part.indexOf('/');
    const range = slash === -1 ? part : part.slice(0, slash);
    let step = 1;
    if (slash !== -1) {
      const stepText = part.slice(slash + 1);
      step = cronNumber(stepText);
      if (Number.isNaN(step)) throw new Error(`Bad step '${stepText}' in '${text}'.`);
      if (step === 0) throw new Error(`Step must be >= 1 in '${text}'.`);
    }
    let low: number;
    let high: number;
    const number = (value: string): number => {
      const read = cronNumber(value);
      if (Number.isNaN(read)) throw new Error(`Bad value '${value}' in '${text}'.`);
      return read;
    };
    if (range === '*' || range === '') {
      [low, high] = [min, max];
    } else if (range.includes('-')) {
      const dash = range.indexOf('-');
      [low, high] = [number(range.slice(0, dash)), number(range.slice(dash + 1))];
      if (low > high) throw new Error(`Reversed range '${range}' in '${text}'.`);
    } else {
      low = number(range);
      // As in other crons, `5/15` goes on from 5 to the end.
      high = slash === -1 ? low : Math.max(low, max);
    }
    if (low < min || high > max)
      throw new Error(`Value out of range ${String(min)}-${String(max)} in '${text}'.`);
    for (let value = low; value <= high; value += step) values.push(value);
  }
  return [...new Set(values)].sort((a, b) => a - b);
}

function parseCron(expr: string): CronSpec {
  const fields = expr.split(/\s+/).filter((field) => field !== '');
  const [minute, hour, day, month, weekday] = fields;
  if (
    fields.length !== 5 ||
    minute === undefined ||
    hour === undefined ||
    day === undefined ||
    month === undefined ||
    weekday === undefined
  )
    throw new Error('Cron needs 5 fields: minute hour day month weekday.');
  return {
    minutes: parseCronField(minute, 0, 59),
    hours: parseCronField(hour, 0, 23),
    days: parseCronField(day, 1, 31),
    months: parseCronField(month, 1, 12),
    weekdays: parseCronField(weekday, 0, 7).map((value) => value % 7),
    daysAny: day.startsWith('*'),
    weekdaysAny: weekday.startsWith('*'),
  };
}

/** Mirrors `CronSpec::never_matches`: only day-of-month is restricted and no
 * chosen month has any of its days (`0 0 31 2 *`). */
function cronNeverMatches(spec: CronSpec): boolean {
  const longest = (month: number): number =>
    month === 2 ? 29 : [4, 6, 9, 11].includes(month) ? 30 : 31;
  return (
    !spec.daysAny &&
    spec.weekdaysAny &&
    spec.months.every((month) => spec.days.every((day) => day > longest(month)))
  );
}

/** Throws the desktop app's message when a cron expression is not usable. */
export function checkCron(expr: string): void {
  readCron(expr);
}

function readCron(expr: string): CronSpec {
  const spec = parseCron(expr);
  if (cronNeverMatches(spec))
    throw new Error('Cron never matches: no chosen month has that day.');
  return spec;
}

/** As in standard cron, when both day fields are restricted a date matching
 * either one runs. */
function cronDateMatches(spec: CronSpec, date: Date): boolean {
  if (!spec.months.includes(date.getUTCMonth() + 1)) return false;
  const day = spec.days.includes(date.getUTCDate());
  const weekday = spec.weekdays.includes(date.getUTCDay());
  return spec.daysAny || spec.weekdaysAny ? day && weekday : day || weekday;
}

/** How far ahead a cron may fire: enough for 29 February. */
const CRON_DAYS = 5 * 366;

/** A cron restricted to certain hours follows the same daylight-saving rules
 * as a daily schedule. One with a `*` hour field runs in every real hour:
 * nothing in a skipped hour, and again in a repeated one. */
function nextCron(spec: CronSpec, zone: Zone, now: number): number | undefined {
  if (spec.hours.length < 24)
    return nextOn(
      zone,
      now,
      CRON_DAYS,
      spec.hours.flatMap((hour) =>
        spec.minutes.map((minute): [number, number] => [hour, minute]),
      ),
      (date) => cronDateMatches(spec, date),
    );
  let cursor = Math.floor(now / MINUTE) * MINUTE + MINUTE;
  const limit = cursor + CRON_DAYS * DAY;
  while (cursor < limit) {
    const wall = wallAt(zone, cursor);
    if (!cronDateMatches(spec, new Date(wall))) {
      const midnight = Math.floor(wall / DAY) * DAY + DAY;
      cursor = Math.max(instantOf(zone, midnight), cursor + MINUTE);
    } else if (spec.minutes.includes(new Date(wall).getUTCMinutes())) {
      return cursor;
    } else {
      cursor += MINUTE;
    }
  }
  return undefined;
}

function nextInstant(kind: ScheduleKind, zone: Zone, now: number): number | undefined {
  switch (kind.kind) {
    case 'oneTime': {
      const at = Date.parse(kind.at);
      return at > now ? at : undefined;
    }
    case 'interval': {
      if (!(kind.everySecs > 0)) return undefined;
      const every = Math.max(60, kind.everySecs) * 1000;
      const offset = standardOffset(zone, new Date(now).getUTCFullYear());
      return Math.floor((now + offset) / every) * every + every - offset;
    }
    case 'daily':
      return nextOn(zone, now, 3, [[kind.hour, kind.minute]], () => true);
    case 'weekly':
      return nextOn(
        zone,
        now,
        15,
        [[kind.hour, kind.minute]],
        (date) => date.getUTCDay() === cronDay(kind.weekday),
      );
    case 'cron':
      try {
        return nextCron(readCron(kind.expr), zone, now);
      } catch {
        return undefined;
      }
  }
}

/** Next fire time strictly after `now`; mirrors `next_run`. */
export function nextRun(
  kind: ScheduleKind,
  timezone: string,
  now: Date,
): Date | undefined {
  const zone = parseZone(timezone);
  if (zone === undefined) return undefined;
  const slot = nextInstant(kind, zone, now.getTime());
  return slot === undefined ? undefined : new Date(slot);
}

/** The next slots, eight at most; mirrors `upcoming`. */
export function upcoming(
  kind: ScheduleKind,
  timezone: string,
  now: Date,
  count: number,
): Date[] {
  const slots: Date[] = [];
  let cursor = now;
  while (slots.length < Math.min(count, 8)) {
    const slot = nextRun(kind, timezone, cursor);
    if (slot === undefined) break;
    slots.push(slot);
    cursor = new Date(slot.getTime() + 1000);
  }
  return slots;
}
