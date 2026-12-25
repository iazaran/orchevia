/** What the app says about a comparison (`alongside.ts`). */
import { locale } from './language';
import {
  compared,
  needsYou,
  otherwise,
  type AlongsideItem,
  type AlongsidePlan,
  type Counts,
  type Glance,
  type ItemView,
  type Observation,
  type Verdict,
} from './alongside';
import type { IconName } from '../components/Icon';

const DAY = 86_400_000;

/** `Friday`, or `8 January` when it is a week away or more. */
export function dayName(iso: string, now: number = Date.now()): string {
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) return iso;
  const start = (time: Date): number => new Date(time).setHours(0, 0, 0, 0);
  const days = Math.round((start(at) - start(new Date(now))) / DAY);
  if (days === 0) return 'today';
  if (days === 1) return 'tomorrow';
  if (days === -1) return 'yesterday';
  return days > 1 && days < 7
    ? at.toLocaleDateString(locale(), { weekday: 'long' })
    : at.toLocaleDateString(locale(), { day: 'numeric', month: 'long' });
}

/** Where the comparison stands, in one sentence. */
export function stageLine({ observation }: Glance, now: number = Date.now()): string {
  const { stage, until, endedAt, endedWhy, turnedOn } = observation;
  if (turnedOn !== undefined) return 'You turned it on, so the comparison is over.';
  switch (stage) {
    case 'running':
      return `Working alongside you until ${dayName(until, now)}.`;
    case 'changed':
      return 'It waits for you: the workflow is another one now.';
    case 'limit':
      return 'It prepares nothing more, because the limit that you set is used up.';
    case 'comparing':
      return 'Its time is over. It still looks for what you do with the last items.';
    case 'done':
      return `It worked alongside you until ${dayName(until, now)}.`;
    case 'stopped':
      return endedWhy ?? stoppedText(dayName(endedAt ?? until, now));
  }
}

const stoppedText = (day: string): string =>
  day === 'today'
    ? 'It stopped today.'
    : day === 'yesterday'
      ? 'It stopped yesterday.'
      : `It stopped on ${day}.`;

/** `12 suggestions, 9 compared.` */
export function countLine(counts: Counts): string {
  const ready = counts.items - counts.preparing;
  if (counts.items === 0) return 'Nothing new came yet.';
  return `${ready === 1 ? '1 suggestion' : `${String(ready)} suggestions`}, ${String(compared(counts))} compared.`;
}

/** What the comparison shows. This is no advice. */
export function resultLine(counts: Counts): string {
  const [all, other] = [compared(counts), otherwise(counts)];
  if (all === 0) return 'Nothing is compared yet.';
  if (all === 1)
    return other === 0
      ? 'In the one case so far it would have done the same as you.'
      : 'In the one case so far it would have done something else.';
  return other === 0
    ? `In all ${String(all)} cases it would have done the same as you.`
    : `In ${String(other)} of ${String(all)} cases it would have done something else.`;
}

/** The comparison is about the workflow as it was then. */
export function sinceSaved(
  { endedAt, lookedAt, startedAt }: Observation,
  savedAt: string | undefined,
): string {
  const compared = Date.parse(endedAt ?? lookedAt ?? startedAt);
  return savedAt !== undefined && Date.parse(savedAt) > compared
    ? 'You saved the workflow after this comparison, so it can do something else now.'
    : '';
}

/** `2 items need a word from you.` */
export function askLine(counts: Counts): string | null {
  const count = needsYou(counts);
  if (count === 0) return null;
  return count === 1
    ? '1 item needs a word from you.'
    : `${String(count)} items need a word from you.`;
}

export const VERDICTS: Readonly<
  Record<Verdict, { name: string; help: string; icon: IconName }>
> = {
  preparing: {
    name: 'Not ready',
    help: 'Its suggestion is being prepared.',
    icon: 'clock',
  },
  waiting: {
    name: 'Waiting',
    help: 'You did nothing with it so far. It still counts when you do it later.',
    icon: 'clock',
  },
  asks: {
    name: 'Which one?',
    help: 'Something that you did could belong to this item. Only you know.',
    icon: 'eye',
  },
  open: {
    name: 'What did you do?',
    help: 'Your own work cannot be seen here, so say it yourself.',
    icon: 'eye',
  },
  same: {
    name: 'The same',
    help: 'It would have done what you did.',
    icon: 'checkCircle',
  },
  different: {
    name: 'Different',
    help: 'You both did something, and it is not the same.',
    icon: 'alert',
  },
  omission: {
    name: 'Missed',
    help: 'You did something. It would have done nothing.',
    icon: 'alert',
  },
  falseAlarm: {
    name: 'False alarm',
    help: 'It would have done something. You did nothing.',
    icon: 'alert',
  },
  unclear: {
    name: 'Not comparable',
    help: 'Orchevia cannot say whether it is the same.',
    icon: 'eye',
  },
};

/** Groups of items, in the order in which they help to decide. */
export const GROUPS = [
  { id: 'all', name: 'All', of: null },
  { id: 'you', name: 'Need you', of: ['asks', 'open', 'unclear'] },
  { id: 'different', name: 'Different', of: ['different'] },
  { id: 'omission', name: 'Missed', of: ['omission'] },
  { id: 'falseAlarm', name: 'False alarms', of: ['falseAlarm'] },
  { id: 'same', name: 'The same', of: ['same'] },
  { id: 'waiting', name: 'Waiting', of: ['waiting', 'preparing'] },
] as const satisfies readonly {
  id: string;
  name: string;
  of: readonly Verdict[] | null;
}[];
export type GroupId = (typeof GROUPS)[number]['id'];

export function inGroup(item: ItemView, group: GroupId): boolean {
  const of: readonly Verdict[] | null = GROUPS.find(({ id }) => id === group)?.of ?? null;
  return of === null || of.includes(item.verdict);
}

/** The person can say what they did with it. */
export const canAnswer = ({ state }: Pick<AlongsideItem, 'state'>): boolean =>
  state === 'ready' || state === 'failed';

/** It says something about the routine, so it can become an example. */
export const isCompared = ({ verdict }: Pick<ItemView, 'verdict'>): boolean =>
  ['same', 'different', 'omission', 'falseAlarm'].includes(verdict);

export const DAY_CHOICES = [
  { value: 2, label: '2 days', said: '2 days' },
  { value: 7, label: 'A week', said: 'a week' },
  { value: 14, label: '2 weeks', said: '2 weeks' },
  { value: 31, label: 'A month', said: 'a month' },
] as const;
export const WAIT_CHOICES = [
  { value: 12, label: '12 hours', said: '12 hours' },
  { value: 24, label: 'A day', said: 'a day' },
  { value: 48, label: '2 days', said: '2 days' },
  { value: 96, label: '4 days', said: '4 days' },
  { value: 168, label: 'A week', said: 'a week' },
] as const;

const spoken = (
  choices: readonly { value: number; said: string }[],
  value: number,
): string | undefined => choices.find((one) => one.value === value)?.said;

export const daysText = (days: number): string =>
  spoken(DAY_CHOICES, days) ?? (days === 1 ? 'a day' : `${String(days)} days`);
export const hoursText = (hours: number): string =>
  spoken(WAIT_CHOICES, hours) ?? (hours === 1 ? 'an hour' : `${String(hours)} hours`);

/** When it ends, before it began. */
export function endLine(plan: AlongsidePlan, now: number = Date.now()): string {
  const until = new Date(now + plan.days * DAY).toISOString();
  const day = new Date(until).toLocaleDateString(locale(), {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
  });
  return `It ends by itself after ${daysText(plan.days)}, on ${day}. You can stop it at any time.`;
}

/** What the person hears from it. */
export const TELLS = [
  { value: 'end', label: 'One line in the Inbox when it is over' },
  { value: 'daily', label: 'One line in the Inbox a day, at most' },
  { value: 'never', label: 'Nothing. I look myself' },
] as const;
