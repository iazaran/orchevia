/** The report of the advisor for somebody else. */
import type { AdvisorState, AdvisorTask, Verdict } from './advisor';
import {
  againstText,
  aiCostText,
  evidenceText,
  followText,
  LEVELS,
  monthText,
  ORIGINS,
  partText,
  REASONS,
  SHAPE_NAMES,
  SOURCE_NAMES,
  sumLines,
  sumText,
  titleOf,
  TOPIC_NAMES,
  totalText,
  VERDICTS,
  WHY,
  worthText,
} from './advisor-text';
import { plainNumber } from './language';
import { formatDate } from './time';

/** A text of a person inside Markdown. */
const words = (text: string): string =>
  text.replace(/[\\`*_[\]<>|#]/gu, (sign) => `\\${sign}`).replace(/\s+/gu, ' ');

const list = (lines: readonly string[]): string =>
  lines.map((line) => `- ${line}`).join('\n');

/** What a task is called when its own words are left out. */
export function neutralTitle(task: AdvisorTask, index: number): string {
  const topic = TOPIC_NAMES[task.topic ?? ''];
  const kind = SHAPE_NAMES[task.shape];
  return topic === undefined
    ? `Work ${String(index + 1)}: ${kind}`
    : `Work ${String(index + 1)}: ${kind}, about ${topic}`;
}

function section(
  task: AdvisorTask,
  title: string,
  withNames: boolean,
  currency: string | undefined,
): string {
  const { opportunity: found, seen } = task;
  const parts = found.parts.map((part, index) => {
    const own = task.shape === 'process' && part.what !== 'judge';
    const text =
      own && !withNames ? `Step ${String(index + 1)}` : words(partText(task, part));
    if (part.by === 'rule') return `${text}: a fixed rule can do this.`;
    if (part.by === 'ai') return `${text}: an AI can prepare this.`;
    return `${text}: a person does this. ${part.why ? WHY[part.why] : ''}`.trim();
  });
  // The name of a column is a word of the person too.
  const evidence = withNames
    ? evidenceText(task).map(words)
    : evidenceText({ ...task, ...(seen && { seen: { ...seen, empty: [] } }) });
  const worth = task.worth && worthText(task.worth, currency);
  const sum = sumText(found);
  return [
    `### ${words(title)}`,
    found.month
      ? `**${monthText(found.month)}**`
      : found.times
        ? '**It could shorten the waiting. It saves no working time.**'
        : '**Nobody said yet how often this happens, so nothing is calculated.**',
    ...(worth ? [worth] : []),
    '#### What was seen',
    list(evidence),
    '#### Who can do which part',
    list(parts),
    '#### How it is calculated',
    '| Number | Value | Where it comes from |\n| --- | --- | --- |\n' +
      sumLines(found)
        .map(
          ({ label, value, from }) =>
            `| ${label} | ${value} | ${from ? ORIGINS[from] : 'calculated'} |`,
        )
        .join('\n'),
    ...(sum ? [sum] : []),
    aiCostText(found.ai),
    '#### How sure this is',
    list([LEVELS[found.level], ...found.sure.map((one) => REASONS[one])]),
    ...(found.against.length > 0
      ? ['#### What speaks against it', list(againstText(task))]
      : []),
    ...(task.following
      ? [
          '#### What became of it',
          list(followText(task).map((one) => (withNames ? words(one) : one))),
        ]
      : []),
  ].join('\n\n');
}

const ORDER: Verdict[] = ['try', 'maybe', 'leave'];

/** What was seen, what is assumed and how it was calculated, in Markdown.
 * Without names it holds no word of a file, a mail or a person. */
export function advisorReport(
  state: AdvisorState,
  withNames: boolean,
  now: string,
): string {
  const currency = state.value.hourly === undefined ? undefined : state.value.currency;
  const numbered = state.tasks.map((task, index) => ({
    task,
    title: withNames ? titleOf(task) : neutralTitle(task, index),
  }));
  const { numbers, total } = state;
  const range = ({ low, high }: { low: number; high: number }, by = 1): string =>
    `${plainNumber(low / by)} to ${plainNumber(high / by)}`;
  return [
    '# What could be prepared by Orchevia',
    `As of ${formatDate(now)}. These are estimates. They rest on what was counted once on this computer, on what a person typed and on the assumptions below. Nobody promises them. In this report, “you” is the person who made it.`,
    `**${totalText(total.month, total.count)}**`,
    ...(total.twice > 0
      ? [
          'Work about the same thing that was seen in two places is in this sum only once.',
        ]
      : []),
    '## Where it looked',
    list(
      state.looks.map(
        ({ source, at, counted, window, limited }) =>
          `${SOURCE_NAMES[source]}, on ${formatDate(at)}: ${plainNumber(counted)} counted${window > 0 ? `, from ${String(window)} days` : ''}${limited ? ', and there was more' : ''}.`,
      ),
    ),
    ...ORDER.flatMap((verdict) => {
      const own = numbered.filter(({ task }) => task.opportunity.verdict === verdict);
      if (own.length === 0) return [];
      return [
        `## ${VERDICTS[verdict].title}`,
        VERDICTS[verdict].text,
        ...own.map(({ task, title }) => section(task, title, withNames, currency)),
      ];
    }),
    '## The assumptions',
    list([
      `With fixed rules alone, ${range(numbers.byRules)} % of the work can be prepared.`,
      `With an AI that reads and writes, ${range(numbers.byAi)} %.`,
      `When it is different each time, ${range(numbers.different)} %.`,
      `Looking at one result and correcting it takes ${range(numbers.review, 100)} minutes.`,
      `Setting it up takes ${range(numbers.setup)} minutes, once.`,
      `When nobody said how long it takes by hand, ${range(numbers.minutes)} minutes count.`,
      state.ownNumbers
        ? 'A person changed these assumptions.'
        : 'These are the careful assumptions that Orchevia starts with.',
      ...(state.measured
        ? [
            `Where it says “measured in your runs”, ${String(state.measured.pieces)} finished pieces of work of the last 90 days count in place of an assumption.`,
          ]
        : []),
    ]),
    '## How it is calculated',
    'How often in a month, times the minutes by hand, times the share that can be prepared, less the time to look at each result and correct it. The time to set it up is taken off in the first month. The lower end takes the careful number each time, and the upper end the other one.',
    'It says nothing about who should do which work, and it compares no people. It is no advice about law, tax or staff.',
  ].join('\n\n');
}
