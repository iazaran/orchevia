/**
 * How the workflow of a template can start by itself: at a time or when
 * something happens (`TemplateStart` in `crates/core/src/templates.rs`). The
 * person decides, and fills in what only they know.
 */
import type { AutomationIntent } from '../store';
import { capital } from './capital';
import { scheduleText } from './schedule-text';
import { ownTimeZone } from './time-zones';
import {
  isWebKind,
  newScheduleId,
  scheduleKindProblem,
  type ScheduleKind,
  type WatcherKind,
} from './scheduler';
import { patternProblem, wordsProblem } from './watch';
import { KINDS } from './watch-kinds';
import { arrivals } from './watch-use';
import type { Workflow, WorkflowInput } from './workflow';

export type TemplateStart =
  | { by: 'time'; at: ScheduleKind }
  | {
      by: 'event';
      kind: WatcherKind;
      /** Only for an entry, page or mail with one of these words. */
      words?: string;
      /** Only for files with such a name. */
      pattern?: string;
      /** The person chooses a folder: the one to watch, or the one for the
       * files of a mail. The workflow works in it too. */
      folder?: boolean;
    };

/** Why such a start cannot be used; mirrors `TemplateStart::problem`. */
export function startProblem(start: TemplateStart): string | null {
  if (start.by === 'time')
    return start.at.kind === 'oneTime'
      ? 'A template starts again and again, not at one moment.'
      : scheduleKindProblem(start.at);
  const { kind, words, pattern, folder } = start;
  const mail = kind === 'newMail';
  const files = kind === 'folderChanged';
  if (
    (words !== undefined && !mail && !isWebKind(kind)) ||
    (pattern !== undefined && !files) ||
    (folder === true && !mail && !files)
  )
    return 'The template looks for something that its start cannot find.';
  return (
    (words === undefined ? null : wordsProblem(words)) ??
    (pattern === undefined ? null : patternProblem(pattern))
  );
}

const NUMBERS: Record<ScheduleKind['kind'], readonly string[]> = {
  oneTime: [],
  interval: ['everySecs'],
  daily: ['hour', 'minute'],
  weekly: ['hour', 'minute'],
  cron: [],
};
const DAYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'];

function readKind(value: unknown): ScheduleKind | null {
  if (typeof value !== 'object' || value === null) return null;
  const at = value as Record<string, unknown>;
  const kind = String(at.kind);
  if (!Object.hasOwn(NUMBERS, kind)) return null;
  const numbers = NUMBERS[kind as ScheduleKind['kind']];
  const fits =
    numbers.every((name) => Number.isSafeInteger(at[name]) && Number(at[name]) >= 0) &&
    (kind !== 'cron' || typeof at.expr === 'string') &&
    (kind !== 'oneTime' || typeof at.at === 'string') &&
    (kind !== 'weekly' || DAYS.includes(String(at.weekday)));
  return fits ? (at as unknown as ScheduleKind) : null;
}

/** The start in a file that somebody imports. Throws when it is none. */
export function readStart(value: unknown): TemplateStart | undefined {
  if (value === undefined || value === null) return undefined;
  const wrong = new Error('Invalid template start.');
  if (typeof value !== 'object') throw wrong;
  const start = value as Record<string, unknown>;
  if (start.by === 'time') {
    const at = readKind(start.at);
    if (at === null) throw wrong;
    return { by: 'time', at };
  }
  const { by, kind, words, pattern, folder } = start;
  const text = (one: unknown): one is string | null | undefined =>
    one === undefined || one === null || typeof one === 'string';
  if (
    by !== 'event' ||
    !Object.hasOwn(KINDS, String(kind)) ||
    !text(words) ||
    !text(pattern) ||
    (folder !== undefined && typeof folder !== 'boolean')
  )
    throw wrong;
  return {
    by,
    kind: kind as WatcherKind,
    ...(typeof words === 'string' && { words }),
    ...(typeof pattern === 'string' && { pattern }),
    ...(folder === true && { folder }),
  };
}

/** "Every weekday at 8:00 AM", "When a mail arrives". */
export const startText = (start: TemplateStart): string =>
  start.by === 'time'
    ? capital(scheduleText(start.at))
    : `When ${KINDS[start.kind].title.replace(/^./, (first) => first.toLowerCase())}`;

/** What the person still sets on the page after the template. */
export function startNext(start: TemplateStart): string {
  if (start.by === 'time') return 'Next you check the time.';
  switch (start.kind) {
    case 'newMail':
      return 'Next you choose the mailbox. Orchevia only reads it.';
    case 'newEntry':
      return 'Next you enter the address of the site.';
    case 'pageChanged':
      return 'Next you enter the address of the page.';
    case 'folderChanged':
      return 'Next you check which files count.';
    default:
      return 'Next you check the details.';
  }
}

/** What the person is asked for: not what the event brings. */
export function askedWith(
  start: TemplateStart | undefined,
  inputs: readonly WorkflowInput[],
): WorkflowInput[] {
  const brought =
    start?.by === 'event' ? arrivals(start.kind).map(({ name }) => name) : [];
  return inputs.filter(({ name }) => !brought.includes(name));
}

/** The form that comes after the template, as far as it is known. */
export function startIntent(
  start: TemplateStart,
  workflow: Pick<Workflow, 'id' | 'name'>,
  folder: string,
): AutomationIntent {
  if (start.by === 'time')
    return {
      kind: 'schedule',
      schedule: {
        id: newScheduleId('sched'),
        name: workflow.name,
        workflowId: workflow.id,
        kind: start.at,
        timezone: ownTimeZone(),
        enabled: true,
        trusted: false,
        missedPolicy: 'runOnce',
      },
    };
  const { kind, words, pattern } = start;
  return {
    kind: 'watcher',
    workflowId: workflow.id,
    preset: {
      kind,
      ...(words !== undefined && { words }),
      ...(pattern !== undefined && { pattern }),
      ...(start.folder === true && { repoDir: folder }),
    },
  };
}
