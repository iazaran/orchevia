/**
 * How a workflow of n8n started. A start becomes a proposal at most: nothing is
 * saved or switched on, and nothing opens this computer to the internet.
 */
import type { ImportStart, LineResult } from './import-report';
import { field, inside, listOf, shortType, textOf, type N8nFileNode } from './n8n-file';
import { scheduleText } from './schedule-text';
import { validTimezone, weeklyKind } from './schedule-times';
import { scheduleKindProblem, type ScheduleKind } from './scheduler';
import type { TemplateStart } from './template-start';
import { capital } from './capital';

export interface Started {
  result: LineResult;
  notes: string[];
  starts: Omit<ImportStart, 'line'>[];
}

const OFF = 'It is off. Set it up in this report when the workflow is ready.';
const DAYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'] as const;

/** One rule of a schedule, and what the file leaves open about it. */
function readRule(rule: unknown): { at: ScheduleKind | null; notes: string[] } {
  const notes: string[] = [];
  const count = (name: string, usual: number): number => {
    const value = field(rule, name);
    // An expression is no number, and nobody guesses it.
    return value === undefined ? usual : typeof value === 'number' ? value : NaN;
  };
  const clock = (): { hour: number; minute: number } => {
    if (field(rule, 'triggerAtHour') === undefined)
      notes.push('The file does not name the hour. The editor of n8n shows midnight.');
    return { hour: count('triggerAtHour', 0), minute: count('triggerAtMinute', 0) };
  };
  const every = (size: number, unit: 'days' | 'weeks' | 'months'): null => {
    if (!Number.isSafeInteger(size) || size <= 1) return null;
    const said = {
      days: `n8n started it every ${String(size)} days.`,
      weeks: `n8n started it every ${String(size)} weeks.`,
      months: `n8n started it every ${String(size)} months.`,
    };
    notes.push(
      `${said[unit]} Orchevia has no such rule. Choose the days yourself when you let it repeat.`,
    );
    return null;
  };
  const kind = textOf(field(rule, 'field')) || 'days';
  const made = (): ScheduleKind | null => {
    switch (kind) {
      case 'seconds': {
        const size = count('secondsInterval', 30);
        if (!Number.isSafeInteger(size) || size <= 0) return null;
        notes.push(
          `n8n started it every ${String(size)} seconds. Orchevia starts at most once a minute.`,
        );
        return { kind: 'interval', everySecs: 60 };
      }
      case 'minutes': {
        const size = count('minutesInterval', 5);
        return Number.isSafeInteger(size)
          ? { kind: 'interval', everySecs: size * 60 }
          : null;
      }
      case 'hours': {
        const size = count('hoursInterval', 1);
        const minute = count('triggerAtMinute', 0);
        if (
          !Number.isInteger(size) ||
          size < 1 ||
          size > 23 ||
          !Number.isInteger(minute) ||
          minute < 0 ||
          minute > 59
        )
          return null;
        if (24 % size !== 0) {
          if (minute !== 0)
            notes.push(
              `The interval cannot keep minute ${String(minute)}. Check the proposed times before turning it on.`,
            );
          return { kind: 'interval', everySecs: size * 3600 };
        }
        const hours = size === 1 ? '*' : `*/${String(size)}`;
        return { kind: 'cron', expr: `${String(minute)} ${hours} * * *` };
      }
      case 'days': {
        const size = count('daysInterval', 1);
        return size === 1 ? { kind: 'daily', ...clock() } : every(size, 'days');
      }
      case 'weeks': {
        const size = count('weeksInterval', 1);
        if (size !== 1) return every(size, 'weeks');
        const named = field(rule, 'triggerAtDay');
        if (
          named !== undefined &&
          (!Array.isArray(named) ||
            listOf(named).some(
              (day) =>
                !(
                  typeof day === 'number' ||
                  (typeof day === 'string' && /^[0-6]$/u.test(day))
                ) || DAYS[Number(day)] === undefined,
            ))
        )
          return null;
        const days = (named === undefined ? [0] : listOf(named)).flatMap(
          (day) => DAYS[Number(day)] ?? [],
        );
        // Without a day n8n starts on every one of them.
        return days.length === 0
          ? { kind: 'daily', ...clock() }
          : weeklyKind({ days, ...clock() });
      }
      case 'months': {
        const size = count('monthsInterval', 1);
        if (size !== 1) return every(size, 'months');
        const { hour, minute } = clock();
        const day = count('triggerAtDayOfMonth', 1);
        return {
          kind: 'cron',
          expr: `${String(minute)} ${String(hour)} ${String(day)} * *`,
        };
      }
      case 'cronExpression': {
        const words = textOf(field(rule, 'expression'))
          .trim()
          .replace(/\s*,\s*/g, ',')
          .split(/\s+/);
        if (words.length !== 5 && words.length !== 6) return null;
        // n8n takes seconds in front. Orchevia starts at most once a minute.
        if (words.length === 6 && !/^\d+$/.test(words[0] ?? '')) {
          notes.push(
            'n8n started it more than once a minute. Orchevia starts at most once a minute.',
          );
          return null;
        }
        if (words.length === 6) {
          const seconds = Number(words[0]);
          if (seconds > 59) return null;
          if (seconds !== 0)
            notes.push(
              'The proposal starts at the beginning of the minute. Check the time before turning it on.',
            );
        }
        return { kind: 'cron', expr: words.slice(-5).join(' ') };
      }
      default:
        return null;
    }
  };
  const at = made();
  if (at !== null && scheduleKindProblem(at) === null) return { at, notes };
  if (notes.length === 0)
    notes.push('Orchevia cannot read this rule. Choose the time yourself.');
  return { at: null, notes };
}

function onSchedule(node: N8nFileNode, zone: string): Started {
  const old = shortType(node.type) !== 'scheduleTrigger';
  const rules = listOf(
    old
      ? inside(node.parameters, 'triggerTimes', 'item')
      : inside(node.parameters, 'rule', 'interval'),
  );
  if (old)
    return {
      result: 'unsupported',
      notes: [
        'This is an old kind of schedule. Choose the same time yourself under Automations.',
      ],
      starts: [],
    };
  const known = zone !== '' && validTimezone(zone);
  const read = (rules.length === 0 ? [{}] : rules).slice(0, 20).map(readRule);
  const starts = read.flatMap(({ at }): Started['starts'] =>
    at === null
      ? []
      : [
          {
            start: { by: 'time', at },
            ...(known && { timezone: zone }),
          },
        ],
  );
  const times = read.flatMap(({ at }) => (at === null ? [] : [scheduleText(at)]));
  return {
    result: starts.length === 0 ? 'unsupported' : 'different',
    notes: [
      ...times.map((time) => `The proposal: ${time}.`),
      ...new Set(read.flatMap(({ notes }) => notes)),
      ...(starts.length === 0 ? [] : [OFF]),
    ],
    starts,
  };
}

const byEvent = (
  start: Extract<TemplateStart, { by: 'event' }>,
  result: LineResult,
  notes: string[],
): Started => ({ result, notes: [...notes, OFF], starts: [{ start }] });

/** Triggers of services that Orchevia gets messages from. */
const MESSAGES: Readonly<Record<string, string>> = {
  telegramTrigger: 'Telegram',
  slackTrigger: 'Slack',
  whatsAppTrigger: 'WhatsApp',
  microsoftTeamsTrigger: 'Teams',
};

const FROM_OUTSIDE = new Set([
  'webhook',
  'formTrigger',
  'chatTrigger',
  'mcpTrigger',
  'manualChatTrigger',
]);

/** What a trigger becomes. `address` has no key in it. */
export function startOf(
  node: N8nFileNode,
  zone: string,
  address: (text: string) => string,
): Started {
  const type = shortType(node.type);
  const p = node.parameters;
  if (type === 'manualTrigger' || type === 'start')
    return { result: 'same', notes: ['You start it with Run.'], starts: [] };
  if (type === 'executeWorkflowTrigger')
    return {
      result: 'different',
      notes: [
        'Another workflow starts it with the step “Run a workflow”. What n8n handed over became questions at the start of a run.',
      ],
      starts: [],
    };
  if (/^(schedule|cron|interval)/i.test(type)) return onSchedule(node, zone);
  if (type === 'gmailTrigger' || type === 'emailReadImap')
    return byEvent({ by: 'event', kind: 'newMail' }, 'connect', [
      'Choose the mailbox again. Orchevia only reads it.',
      'Orchevia starts once for each new mail. n8n can handle several in one run.',
      'The filters of n8n are not taken over. Set them in the form that opens.',
    ]);
  const service = MESSAGES[type];
  if (service !== undefined)
    return byEvent({ by: 'event', kind: 'newMessage' }, 'connect', [
      `Connect ${service} in Settings under Apps, then choose it in the form that opens.`,
      'Orchevia puts messages that come shortly after each other into one run, and keeps the conversation.',
      'For an answer, use the step “Answer in a conversation”.',
    ]);
  if (type === 'rssFeedReadTrigger') {
    const url = address(textOf(p.feedUrl));
    return byEvent({ by: 'event', kind: 'newEntry' }, 'different', [
      ...(url === '' ? [] : [`Enter this address in the form that opens: ${url}`]),
      'Orchevia starts once for each new entry.',
    ]);
  }
  if (type === 'localFileTrigger') {
    const path = textOf(p.path);
    return byEvent({ by: 'event', kind: 'folderChanged', folder: true }, 'connect', [
      path === ''
        ? 'Choose the folder again.'
        : `Choose the folder again. In n8n it was ${path}, on the computer of n8n.`,
    ]);
  }
  if (type === 'errorTrigger')
    return byEvent({ by: 'event', kind: 'workflowFailed' }, 'different', [
      'It starts when another workflow of Orchevia fails. A workflow in n8n does not start it.',
    ]);
  if (FROM_OUTSIDE.has(type))
    return {
      result: 'unsupported',
      notes: [
        'It waits for calls from the internet. Orchevia does not open your computer for that.',
        'Start the workflow yourself and fill in the values, or let a time or a new mail start it.',
      ],
      starts: [],
    };
  return {
    result: 'unsupported',
    notes: [
      `Orchevia cannot start by itself for “${capital(type.replace(/Trigger$/, ''))}”. Start the workflow yourself, or let a time start it that looks for news.`,
    ],
    starts: [],
  };
}

/** Whether a node starts a workflow in n8n. */
export const isTrigger = (type: string): boolean =>
  /trigger$/i.test(type) ||
  ['webhook', 'cron', 'interval', 'start', 'emailReadImap'].includes(shortType(type));

/** The fields of a trigger, under the names that Orchevia gives them. */
const ARRIVES = new Map<string, [string, string][]>([
  [
    'gmailTrigger',
    [
      ['From', 'mailFrom'],
      ['from', 'mailFrom'],
      ['from.text', 'mailFrom'],
      ['Subject', 'mailSubject'],
      ['subject', 'mailSubject'],
      ['snippet', 'mailText'],
      ['text', 'mailText'],
      ['threadId', 'mailThread'],
      ['id', 'mailId'],
    ],
  ],
  [
    'emailReadImap',
    [
      ['from', 'mailFrom'],
      ['from.text', 'mailFrom'],
      ['subject', 'mailSubject'],
      ['textPlain', 'mailText'],
      ['text', 'mailText'],
    ],
  ],
  [
    'rssFeedReadTrigger',
    [
      ['title', 'entryTitle'],
      ['link', 'entryUrl'],
      ['contentSnippet', 'entryText'],
      ['content', 'entryText'],
    ],
  ],
  ['localFileTrigger', [['path', 'filePath']]],
  [
    'errorTrigger',
    [
      ['workflow.name', 'endedWorkflow'],
      ['execution.error.message', 'endedResult'],
    ],
  ],
]);

/** The questions that Orchevia fills in by itself when a trigger starts a run. */
export const broughtBy = (node: N8nFileNode): string[] =>
  (ARRIVES.get(shortType(node.type)) ?? []).map(([, name]) => name);

/** The question at the start of a run that holds a field of a trigger. Null
 * when the start of Orchevia does not bring it. Other fields can lead to the
 * same name, except for those in `broughtBy`. */
export function arrivesAs(node: N8nFileNode, path: string): string | null {
  const type = shortType(node.type);
  const known = ARRIVES.get(type);
  if (known !== undefined) return known.find(([from]) => from === path)?.[1] ?? null;
  if (/^(schedule|cron|interval)/i.test(type)) return null;
  const name = path.replace(/[^\w-]/g, '_');
  return /^[_-]*$/.test(name.slice(0, 60)) ? null : name;
}
