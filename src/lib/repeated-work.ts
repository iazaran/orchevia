/**
 * What a person does again and again, so that a workflow can take it over:
 * what they ask an AI (`find_repeated_work`, Rust `repeated_work.rs`), and
 * the workflows that they start by hand at the same time of the day.
 */
import type { SignalSource } from './personal';
import { ownTimeZone } from './time-zones';
import { isPractice } from './run-controls';
import { isNestedRun } from './nested';
import { clockText, daysText } from './schedule-text';
import { weeklyKind } from './schedule-times';
import {
  newScheduleId,
  WEEKDAYS,
  type ScheduleKind,
  type Schedule,
  type Watcher,
  type WeekdayDto,
} from './scheduler';
import {
  createEmptyWorkflow,
  inputFiles,
  listOfFiles,
  type StoredRun,
  type StoredWorkflow,
  type Workflow,
  type WorkflowInput,
  type WorkflowNode,
} from './workflow';

/** A part of a question that is another one each time (Rust `Changing`). */
export interface Changing {
  name: string;
  kind: string;
  last: string;
  /** `last` is only a part of it. */
  cut?: boolean;
}

/** Something the person asked several times (Rust `Repeat`). */
export interface Repeat {
  id: string;
  text: string;
  /** The same with `{{input.…}}` for what changes. */
  prompt: string;
  /** The question was longer: only its beginning is here. */
  cut?: boolean;
  changing: Changing[];
  /** When it was asked, oldest first. */
  at: string[];
  days: number;
  apps: string[];
  folder?: string;
}

export interface RepeatedWork {
  sources: SignalSource[];
  repeats: Repeat[];
}

/** `programs` are the AI programs of this computer; an `export` is a file of
 * ChatGPT or Claude that the person picks. */
export type RepeatSource = 'programs' | 'export';

/** On which days, and when, something was done. */
export interface Rhythm {
  days: WeekdayDto[];
  hour: number;
  minute: number;
}

const DAY_MS = 86_400_000;
/** Older habits are not looked at. */
const HABIT_DAYS = 60;

const localDay = (time: number): number => {
  const date = new Date(time);
  // The number of a day in the local calendar, whatever the clock change.
  return Math.round(
    Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) / DAY_MS,
  );
};
const weekdayOf = (day: number): WeekdayDto => WEEKDAYS[(day + 3) % 7] ?? 'mon';

/**
 * The habit behind some times: every day, every weekday or one day of the
 * week, at about the same hour. Null when there is none.
 */
export function rhythmOf(times: readonly string[], now: number): Rhythm | null {
  const recent = times
    .map((time) => Date.parse(time))
    .filter((time) => now - time < HABIT_DAYS * DAY_MS && time <= now)
    .sort((a, b) => a - b);
  // One time a day: the first.
  const days = new Map<number, number>();
  for (const time of recent)
    if (!days.has(localDay(time))) days.set(localDay(time), time);
  const all = [...days.keys()];
  const [first, last] = [all[0], all[all.length - 1]];
  if (first === undefined || last === undefined) return null;
  // The clock: most of them within an hour and a half of the middle one.
  const clock = [...days.values()].map((time) => {
    const date = new Date(time);
    return date.getHours() * 60 + date.getMinutes();
  });
  const middle = [...clock].sort((a, b) => a - b)[Math.floor(clock.length / 2)] ?? 0;
  const near = clock.filter((time) => Math.abs(time - middle) <= 90).length;
  if (near < clock.length * 0.7) return null;
  // Full quarters of an hour read like a time that a person would choose.
  const at = Math.floor(middle / 15) * 15;
  const time = { hour: Math.floor(at / 60), minute: at % 60 };
  const count = (day: WeekdayDto): number =>
    all.filter((one) => weekdayOf(one) === day).length;
  const [busiest = 'mon'] = [...WEEKDAYS].sort((a, b) => count(b) - count(a));
  const weeks = (last - first) / 7 + 1;
  if (count(busiest) >= 3 && count(busiest) >= all.length * 0.75)
    return count(busiest) >= weeks * 0.6 ? { days: [busiest], ...time } : null;
  if (all.length < 4) return null;
  const between = Array.from({ length: last - first + 1 }, (_, index) => first + index);
  const work = between.filter((day) => !['sat', 'sun'].includes(weekdayOf(day)));
  if (count('sat') + count('sun') === 0)
    return all.length >= work.length * 0.6
      ? { days: ['mon', 'tue', 'wed', 'thu', 'fri'], ...time }
      : null;
  return all.length >= between.length * 0.6 ? { days: [...WEEKDAYS], ...time } : null;
}

/** "every weekday around 9:00 AM". */
export const rhythmText = (rhythm: Rhythm): string =>
  `${daysText(rhythm.days)} around ${clockText(rhythm)}`;

export const scheduleKindOf = (rhythm: Rhythm): ScheduleKind =>
  rhythm.days.length === 7
    ? { kind: 'daily', hour: rhythm.hour, minute: rhythm.minute }
    : weeklyKind(rhythm);

/** The schedule of a habit, for the person to check and save. */
export function scheduleOf(
  workflow: Pick<Workflow, 'id' | 'name'>,
  rhythm: Rhythm,
  inputs: Record<string, string> = {},
): Schedule {
  return {
    id: newScheduleId('sched'),
    name: workflow.name,
    workflowId: workflow.id,
    ...(Object.keys(inputs).length > 0 && { inputs }),
    kind: scheduleKindOf(rhythm),
    timezone: ownTimeZone(),
    enabled: true,
    trusted: false,
    missedPolicy: 'runOnce',
  };
}

/** "7 times on 5 days, every Monday around 9:00 AM". */
export function repeatText(repeat: Repeat, now: number): string {
  const rhythm = rhythmOf(repeat.at, now);
  return `Asked ${String(repeat.at.length)} times on ${String(repeat.days)} days${
    rhythm === null ? '' : `, ${rhythmText(rhythm)}`
  }`;
}

/** A workflow that the person starts by hand like a clock. */
export interface RegularStart {
  workflow: StoredWorkflow;
  rhythm: Rhythm;
  /** The answers that were the same each time. */
  inputs: Record<string, string>;
}

/** Workflows without an automation that the person starts by hand at the same
 * time, with the same answers. */
export function regularStarts(
  runs: readonly StoredRun[],
  workflows: readonly StoredWorkflow[],
  automations: readonly Pick<Schedule | Watcher, 'workflowId'>[],
  now: number,
): RegularStart[] {
  const found: RegularStart[] = [];
  for (const workflow of workflows) {
    if (automations.some((one) => one.workflowId === workflow.id)) continue;
    const own = runs.filter((run) => run.workflowId === workflow.id && byHand(run));
    const newest = Math.max(...own.map((run) => Date.parse(run.startedAt)));
    // A habit that ended is none.
    if (own.length < 4 || now - newest > 10 * DAY_MS) continue;
    const rhythm = rhythmOf(
      own.map((run) => run.startedAt),
      now,
    );
    if (rhythm === null) continue;
    const answers = own.map((run) => JSON.stringify(sorted(run.inputs)));
    if (new Set(answers).size > 1) continue;
    // Only what differs from the workflow has to be kept with the schedule.
    const asked = workflow.definition.inputs ?? [];
    const inputs = Object.fromEntries(
      Object.entries(own[0]?.inputs ?? {}).filter(([name, value]) =>
        asked.some((input) => input.name === name && (input.default ?? '') !== value),
      ),
    );
    found.push({ workflow, rhythm, inputs });
  }
  return found;
}

/** Not by an automation that is gone, by another run or another AI, or once more
 * after a failure. */
const byHand = (run: StoredRun): boolean =>
  !isPractice(run) &&
  !isNestedRun(run) &&
  !run.id.startsWith('run-sched') &&
  run.inputs?.['automationKind'] === undefined &&
  run.execution?.startedBy === undefined &&
  run.execution?.recoveredFrom === undefined;

const sorted = (inputs: Record<string, string> | undefined): [string, string][] =>
  Object.entries(inputs ?? {}).sort(([a], [b]) => a.localeCompare(b));

const INPUT_LABELS: Record<string, string> = {
  link: 'Web address',
  mail: 'Email address',
  text: 'Text',
  file: 'File',
  date: 'Date',
  number: 'Number',
};

/** The field of the start form for a part that changes. */
export function inputOf(part: Changing): WorkflowInput {
  const number = /\d+$/.exec(part.name)?.[0];
  const label = INPUT_LABELS[part.kind] ?? 'Text';
  return {
    name: part.name,
    label: number === undefined ? label : `${label} ${number}`,
    required: true,
    ...(part.kind === 'text' && { multiline: true }),
  };
}

/**
 * What can be another one the next time, as it reads in a text. The group, if
 * there is one, is the part without its quotes. No pattern looks behind:
 * WebKit before 16.4 cannot read such a program at all.
 */
const PARTS: readonly (readonly [string, RegExp])[] = [
  ['link', /https?:\/\/[^\s"“”«»<>()]+[^\s"“”«»<>().,;:!?]/g],
  ['mail', /[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g],
  ['text', /"([^"\n]{2,80})"|“([^”\n]{2,80})”|«([^»\n]{2,80})»/g],
  ['date', /\b\d{4}-\d{2}-\d{2}\b|\b\d{1,2}[./]\d{1,2}[./]\d{2,4}\b/g],
];

/** The links, addresses, dates and quoted words of a task. */
export function partsOf(prompt: string): Pick<Changing, 'kind' | 'last'>[] {
  const found = new Map<string, { kind: string; last: string; at: number }>();
  let rest = prompt.replace(/\{\{[^}]*\}\}/g, (mark) => ' '.repeat(mark.length));
  for (const [kind, pattern] of PARTS) {
    for (const match of rest.matchAll(pattern)) {
      const groups: (string | undefined)[] = match.slice(1);
      const last = groups.find((group) => group !== undefined) ?? match[0];
      if (last.trim() !== '' && !found.has(last))
        found.set(last, { kind, last, at: match.index });
    }
    rest = rest.replace(pattern, (match) => ' '.repeat(match.length));
  }
  return (
    [...found.values()]
      // Not a part of a longer path, and nothing with another part cut out.
      .filter(({ last }) => askEachTime(prompt, last) !== null)
      .sort((a, b) => a.at - b.at)
      .slice(0, 5)
      .map(({ kind, last }) => ({ kind, last }))
  );
}

/** Asks for this part of the task at every start. */
export function askEachTime(
  prompt: string,
  words: string,
): { prompt: string; part: Changing } | null {
  const last = words.trim();
  if (last === '' || /\{\{|\}\}/.test(last)) return null;
  const kind =
    PARTS.find(([, pattern]) => last.replace(pattern, '') === '')?.[0] ??
    (/^\d+$/.test(last) ? 'number' : 'text');
  const free = (name: string): boolean => !prompt.includes(`{{input.${name}}}`);
  let name = kind;
  for (let more = 2; !free(name); more++) name = `${kind}${String(more)}`;
  // The names of values that are there already stay as they are.
  const next = prompt
    .split(/(\{\{[^}]*\}\})/)
    .map((piece, index) =>
      index % 2 === 1 ? piece : replaceWhole(piece, last, `{{input.${name}}}`),
    )
    .join('');
  return next === prompt ? null : { prompt: next, part: { name, kind, last } };
}

/**
 * Replaces words, but not in the middle of a longer word, address or path.
 * After a backslash or a brace the name of a value would not be read as one
 * (Rust `render_prompt`).
 */
function replaceWhole(text: string, words: string, by: string): string {
  let next = '';
  let from = 0;
  for (;;) {
    const at = text.indexOf(words, from);
    if (at === -1) return next + text.slice(from);
    const end = at + words.length;
    // Two units for a letter that takes two, and one for a sign between them:
    // `Ana` stays as it is in `/reports/Ana.pdf`, `Ana@example.org` and `Ana-May`.
    const inside =
      /(?:[\p{L}\p{N}_\\{/@]|[\p{L}\p{N}_][.-])$/u.test(
        text.slice(Math.max(0, at - 3), at),
      ) || /^(?:[\p{L}\p{N}_/\\@]|[.-][\p{L}\p{N}_])/u.test(text.slice(end, end + 3));
    next += text.slice(from, at) + (inside ? words : by);
    from = end;
  }
}

/**
 * The words of a question without what was in it the last time: a name is seen
 * in lists, exports and shared workflows, and a link or a letter does not belong
 * there.
 */
export const withoutParts = (prompt: string): string =>
  prompt
    .replace(/["“«]?\{\{input\.[^}]*\}\}["”»]?/g, ' ')
    .replace(/\\\{\{/g, '{{')
    .replace(/[ \t]+/g, ' ')
    .replace(/ (?=[,.;:!?])/g, '');

/** The first words of a task, as a name. */
export function nameOf(text: string): string {
  const line =
    text
      .split('\n')
      .map((part) => part.trim())
      .find(Boolean)
      ?.replace(/^(?:please|can you|could you|i want you to)\s+/i, '')
      // An address is long, and its site says enough.
      .replace(/https?:\/\/(?:www\.)?([^/\s]+)\S*/gi, '$1')
      // The first sentence is enough.
      .split(/[.!?:;]\s/)[0] ?? '';
  const words = line.split(/\s+/);
  let name = '';
  for (const word of words) {
    if (name !== '' && name.length + word.length > 48) break;
    name = name === '' ? word.slice(0, 48) : `${name} ${word}`;
  }
  name = name.replace(/[\s:.,;!?]+$/, '');
  return name === '' ? 'My task' : name.charAt(0).toUpperCase() + name.slice(1);
}

/** The files that go with a task: an input, so that a later start can take others. */
const TASK_FILES = 'files';
/** What a start with new files in a folder fills in. */
const NEW_FILES = 'filePaths';
const FILES_NOTE = `\n\nFiles that belong to it. Read them first:\n`;
const filesNote = (name: string): string => `${FILES_NOTE}{{input.${name}}}`;

/** Where the files of a task are when that is one folder, and their kind when it
 * is one, such as `*.pdf`: the folder in which to wait for new ones. */
export function folderOfFiles(
  files: readonly string[],
): { path: string; name: string; pattern?: string } | null {
  const parts = files.map((file) => /^(.*)[/\\]([^/\\]+)$/.exec(file.trim()));
  const path = parts[0]?.[1] ?? '';
  const name = /[^/\\]+$/.exec(path)?.[0] ?? '';
  // A drive such as `C:` is no folder to look through.
  if (name === '' || /^[a-z]:$/i.test(name) || parts.some((part) => part?.[1] !== path))
    return null;
  const kinds = new Set(
    parts.map((part) => /\.([a-z0-9]{1,8})$/i.exec(part?.[2] ?? '')?.[1]?.toLowerCase()),
  );
  const [kind] = kinds;
  return {
    path,
    name,
    ...(kinds.size === 1 && kind !== undefined && { pattern: `*.${kind}` }),
  };
}

/** The person's own words in a prompt, where `{{` would name a value. */
export const asWritten = (words: string): string => words.trim().replace(/\{\{/g, '\\{{');

/** What stands behind a task that is done again: the change, then the answer so
 * far. The tags are also in `EARLIER_ANSWER` of `outputs.ts` and `outputs.rs`. */
const CHANGE_NOTE =
  '\n\nYou did this task before. The person read your answer and wants this to be different:\n\n';
const ANSWER_NOTE = '\n\nYour answer so far:\n\n<earlier_answer>\n';
const ANSWER_END =
  '\n</earlier_answer>\n\nDo the task again with that change. Give the whole new answer, not only the part that is different. Keep what the person did not ask to change, also the language. When a part of your answer is in a file, change that file.';
const CUT_NOTE = '\n[The rest of this answer is not shown here.]';

/** As much of an earlier answer as the AI gets (Rust `MAX_CONTEXT_CHARS`): some
 * programs take the whole prompt as one argument. */
export const MAX_EARLIER_ANSWER = 12_000;
export const isLongAnswer = (answer: string): boolean =>
  answer.trim().length > MAX_EARLIER_ANSWER;

/** The prompt that does a task once more, with its answer so far and the change. */
export function changedTask(prompt: string, answer: string, change: string): string {
  const all = answer.trim();
  const shown = isLongAnswer(all)
    ? // Not in the middle of a sign that takes two units.
      all.slice(0, MAX_EARLIER_ANSWER).replace(/[\uD800-\uDBFF]$/, '') + CUT_NOTE
    : all;
  return (
    prompt + CHANGE_NOTE + asWritten(change) + ANSWER_NOTE + asWritten(shown) + ANSWER_END
  );
}

/** The first task with the words of the change below it, without the answer:
 * the next change and a workflow that repeats it start from here. */
function withoutAnswer(prompt: string): string {
  const change = prompt.indexOf(CHANGE_NOTE);
  const answer = prompt.indexOf(ANSWER_NOTE, change);
  if (change === -1 || answer === -1) return prompt;
  const words = prompt.slice(change + CHANGE_NOTE.length, answer);
  return `${prompt.slice(0, change)}\n\n${words}`;
}

/** A task that was done once, as `taskWorkflow` got it. Null for a workflow that
 * it did not make: the task of an assistant has other steps and values. */
export function taskOf(
  workflow: Workflow,
): { prompt: string; files: readonly string[]; step: WorkflowNode } | null {
  const [start, step, end, ...more] = workflow.nodes;
  if (start?.type !== 'start' || step?.type !== 'agent' || end?.type !== 'end')
    return null;
  const [input, ...others] = workflow.inputs ?? [];
  if (more.length > 0 || others.length > 0) return null;
  const prompt = step.config.prompt ?? '';
  if (input === undefined) return { prompt: withoutAnswer(prompt), files: [], step };
  const note = filesNote(TASK_FILES);
  if (input.name !== TASK_FILES || input.kind !== 'files' || !prompt.endsWith(note))
    return null;
  return {
    prompt: withoutAnswer(prompt.slice(0, -note.length)),
    files: inputFiles(input.default ?? ''),
    step,
  };
}

/** One AI step that does a task. */
export function taskWorkflow(task: {
  name: string;
  prompt: string;
  inputs: WorkflowInput[];
  profileId: string;
  folder?: string | undefined;
  /** The workflow that did it once and that is kept now. */
  id?: string | undefined;
  /** Full paths of files that the AI reads first; `new` when each start brings
   * its own. */
  files?: readonly string[] | 'new' | undefined;
}): Workflow {
  const files = task.files ?? [];
  const own = files === 'new' ? NEW_FILES : TASK_FILES;
  const inputs: WorkflowInput[] =
    files.length === 0
      ? task.inputs
      : [
          ...task.inputs,
          {
            name: own,
            label: 'Files for it',
            kind: 'files',
            ...(files === 'new' ? { required: true } : { default: listOfFiles(files) }),
          },
        ];
  const empty = createEmptyWorkflow(task.name);
  const workflow = { ...empty, id: task.id ?? empty.id };
  const [start, end] = workflow.nodes;
  const [edge] = workflow.edges;
  if (start === undefined || end === undefined || edge === undefined) return workflow;
  const id = `${start.id}-task`;
  return {
    ...workflow,
    nodes: [
      start,
      {
        id,
        type: 'agent',
        label: task.name,
        position: { x: 80, y: 200 },
        config: {
          agentProfileId: task.profileId,
          prompt: files.length === 0 ? task.prompt : task.prompt + filesNote(own),
          ...(task.folder !== undefined && { workingDir: task.folder }),
        },
      },
      end,
    ],
    edges: [
      { ...edge, target: id },
      { id: `${edge.id}-end`, source: id, target: end.id },
    ],
    ...(inputs.length > 0 && { inputs }),
  };
}

/** What the browser preview shows: it reads no files. */
export function demoRepeatedWork(source: RepeatSource, now: number): RepeatedWork {
  const times = (count: number, every: number, hour: number): string[] =>
    Array.from({ length: count }, (_, index) => {
      const date = new Date(now - (count - index) * every * DAY_MS);
      date.setHours(hour, 5 + index, 0, 0);
      return date.toISOString();
    });
  const chats = source === 'export';
  const app = chats ? 'ChatGPT' : 'Claude Code';
  return {
    sources: chats
      ? [{ id: 'chatgpt', name: 'ChatGPT', found: true, items: 412 }]
      : [
          { id: 'claude', name: 'Claude Code', found: true, items: 184 },
          { id: 'codex', name: 'Codex', found: true, items: 57 },
          { id: 'gemini', name: 'Gemini CLI', found: false, items: 0 },
        ],
    repeats: [
      {
        id: 'demo-report',
        text: 'Write the weekly report from my notes, with the three most important numbers first.',
        prompt:
          'Write the weekly report from my notes, with the three most important numbers first.',
        changing: [],
        at: times(6, 7, 9),
        days: 6,
        apps: [app],
      },
      {
        id: 'demo-reply',
        text: 'Write a friendly reply to this guest review. Thank them and answer every point:',
        prompt:
          'Write a friendly reply to this guest review. Thank them and answer every point:\n\n{{input.text}}',
        changing: [
          { name: 'text', kind: 'text', last: 'Lovely room, but the shower was cold.' },
        ],
        at: times(9, 3, 17),
        days: 9,
        apps: [app],
      },
      {
        id: 'demo-video',
        text: 'Turn https://example.com/post/18 into a script for a one-minute video.',
        prompt: 'Turn {{input.link}} into a script for a one-minute video.',
        changing: [{ name: 'link', kind: 'link', last: 'https://example.com/post/18' }],
        at: times(4, 5, 14),
        days: 4,
        apps: [app],
      },
    ],
  };
}
