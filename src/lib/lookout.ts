import { errorMessage } from './errors';
import { locale } from './language';
import { formatDate } from './time';
import type { Workflow } from './workflow';

/**
 * What is new in a folder or on a site, without setup (mirror of
 * `orchevia-core` `lookout.rs`), and the sentences that say it.
 */

export type PlaceKind = 'folder' | 'feed';

/** A file or a headline. */
export interface Seen {
  name: string;
  size?: number;
  link?: string;
  date?: string;
  /** The name was known, its content is another one now. */
  newVersion?: boolean;
}

/** What was new at one look. */
export interface News {
  at: string;
  count: number;
  items: Seen[];
}

/** The automation that tells about a place. */
export interface Repeat {
  watcherId: string;
  workflowId: string;
  enabled: boolean;
  everySecs: number;
  /** False: the person made more of its workflow, so it works for itself. */
  onlyTells: boolean;
}

export interface Looked {
  kind: PlaceKind;
  place: string;
  name: string;
  at: string;
  /** The look before; null at the first one. */
  since: string | null;
  total: number;
  items: Seen[];
  fresh: Seen[];
  freshCount: number;
  /** Files that something is still writing. */
  writing: string[];
  writingCount: number;
  /** What an earlier look showed as new. */
  before: News | null;
  repeat: Repeat | null;
}

/** A place where somebody looked before. */
export interface Lookout {
  kind: PlaceKind;
  place: string;
  name: string;
  lookedAt: string;
  repeat: Repeat | null;
}

/** What came while an automation was paused. */
export interface Missed {
  count: number;
  items: Seen[];
  since: string | null;
  /** Why nobody can say it now, such as a site that does not answer. */
  problem: string | null;
}

/** The window can open with nothing chosen, or at a place from before. */
export interface LookoutTarget {
  kind: PlaceKind;
  place?: string;
}

/** What a person reads when the paired computer does not know something yet. */
export const OLDER_COMPUTER =
  'The computer has an older version of Orchevia. Update it there to use this.';

/** A paired computer with an older version does not know every action. */
export function olderComputer(message: string): boolean {
  return (
    message === OLDER_COMPUTER ||
    message === 'This action requires the desktop app.' ||
    message.startsWith('Update Orchevia on the selected computer')
  );
}

/** The message of an error, or what to do when the computer is too old for it. */
export function computerMessage(err: unknown): string {
  const message = errorMessage(err);
  return olderComputer(message) ? OLDER_COMPUTER : message;
}

function isToday(iso: string, now: number): boolean {
  return new Date(iso).toDateString() === new Date(now).toDateString();
}

function timeOfDay(iso: string): string {
  return new Date(iso).toLocaleTimeString(locale(), {
    hour: '2-digit',
    minute: '2-digit',
  });
}

/** `14:05` today, with the date on other days. */
export function clock(iso: string, now: number = Date.now()): string {
  if (Number.isNaN(Date.parse(iso))) return iso;
  return isToday(iso, now) ? timeOfDay(iso) : `${formatDate(iso)}, ${timeOfDay(iso)}`;
}

/** `14:05` today, only the date on other days. */
export function dayOrTime(iso: string, now: number = Date.now()): string {
  return isToday(iso, now) ? timeOfDay(iso) : formatDate(iso);
}

/** The sentence that answers a look. */
export function newsLine(looked: Looked, now: number = Date.now()): string {
  const { kind, since, freshCount: count, total } = looked;
  const n = String(count);
  if (since === null) {
    const all = String(total);
    if (kind === 'folder')
      return total === 0
        ? 'This folder is empty.'
        : total === 1
          ? 'There is 1 file.'
          : `There are ${all} files.`;
    return total === 0
      ? 'There are no headlines.'
      : total === 1
        ? 'There is 1 headline.'
        : `There are ${all} headlines.`;
  }
  if (count > 0 && looked.repeat?.onlyTells === true && !looked.repeat.enabled)
    return pauseLine(kind, count);
  const at = clock(since, now);
  if (count === 0) return `Nothing new since ${at}.`;
  if (kind === 'folder')
    return count === 1 ? `1 new file since ${at}.` : `${n} new files since ${at}.`;
  return count === 1 ? `1 new headline since ${at}.` : `${n} new headlines since ${at}.`;
}

/** What came in a pause. */
export function pauseLine(kind: PlaceKind, count: number): string {
  const n = String(count);
  if (kind === 'folder')
    return count === 1
      ? '1 file came while this was paused.'
      : `${n} files came while this was paused.`;
  return count === 1
    ? '1 headline came while this was paused.'
    : `${n} headlines came while this was paused.`;
}

/** What an earlier look showed as new. */
export function beforeLine(kind: PlaceKind, before: News, now?: number): string {
  const [n, at] = [String(before.count), clock(before.at, now)];
  if (kind === 'folder')
    return before.count === 1
      ? `1 file was new at ${at}`
      : `${n} files were new at ${at}`;
  return before.count === 1
    ? `1 headline was new at ${at}`
    : `${n} headlines were new at ${at}`;
}

/** The workflow puts everything that is new into the Inbox and does nothing
 * else with it. Mirrors `tells_only`. */
export function tellsOnly(workflow: Workflow): boolean {
  const steps = workflow.nodes.filter(({ type }) => type !== 'start' && type !== 'end');
  return (
    steps.length > 0 &&
    steps.every(
      ({ type, config }) =>
        type === 'message' && config.draft === undefined && config.sendTo === 'inbox',
    )
  );
}
