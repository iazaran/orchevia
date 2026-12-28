/**
 * What somebody else gets who wants to check the numbers: a report to read and
 * a table with one line for each piece of work. The table has no words of the
 * work, no names of people and no accounts. Its checksum stands in the report,
 * so that a reader sees that both belong together.
 */
import { decimals, locale, plainNumber } from './language';
import type { Benefit, Piece } from './benefit';
import {
  COUNTED,
  countedIn,
  headline,
  limitsOf,
  money,
  roughMinutes,
  roughMoney,
  shownIn,
  type Counted,
} from './benefit-text';
import { DOUBT, type PilotResult, type Timed } from './pilot';
import {
  conclusionText,
  foundText,
  gapText,
  goalText,
  MET_LABELS,
  savedText,
} from './pilot-text';

const COLUMNS = [
  'line',
  'workflow',
  'run',
  'day',
  'ended',
  'minutes_from_start_to_end',
  'cost_usd',
  'ai_steps_without_cost',
  'ai_steps_on_plan',
  'duplicates',
  'facts_held_up',
  'let_through',
  'checks_repaired',
  'rejected',
  'texts_changed',
  'corrections',
  'looks',
  'minutes_of_a_person',
  'measured_with',
] as const;

/** A value that a table program reads as text, and never as a formula. */
function cell(value: string): string {
  const safe = /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
  return /[",\r\n]/.test(safe) ? `"${safe.replaceAll('"', '""')}"` : safe;
}

/** For the table, which programs read: without more digits than anybody needs,
 * and never with an exponent. */
const number = (value: number, digits: number): string =>
  String(Number(value.toFixed(digits)));

// The words of the first column are the same in every language, because the
// report says how to calculate with them.
const [PIECE, BY_HAND, OWN_PART, TAKEN_OUT] = [
  'piece of work',
  'by hand',
  'own part',
  'taken out',
];

const day = (iso: string): string => new Date(iso).toISOString().slice(0, 10);

function pieceLine(piece: Piece, workflow: string): string {
  const took =
    piece.finishedAt === undefined
      ? ''
      : number(
          Math.max(0, Date.parse(piece.finishedAt) - Date.parse(piece.startedAt)) /
            60_000,
          1,
        );
  return [
    PIECE,
    cell(workflow),
    // Enough to find it in Orchevia.
    cell(piece.runId.slice(0, 8)),
    day(piece.startedAt),
    piece.ended,
    took,
    piece.costUsd.toFixed(6).replace(/\.?0+$/, ''),
    ...[
      piece.unknownCosts,
      piece.onPlan,
      piece.duplicates,
      piece.facts,
      piece.letThrough,
      piece.repaired,
      piece.rejected,
      piece.reworded,
      piece.corrections,
      piece.looks,
    ].map(String),
    '',
    '',
  ].join(',');
}

const timeLine = (timed: Timed, workflow: string, out: boolean): string =>
  [
    out ? TAKEN_OUT : timed.way === 'byHand' ? BY_HAND : OWN_PART,
    cell(workflow),
    '',
    day(timed.at),
    ...Array<string>(13).fill(''),
    number(timed.minutes, 1),
    timed.typed === true ? 'typed' : 'stopwatch',
  ].join(',');

const table = (lines: readonly string[]): string =>
  `${[COLUMNS.join(','), ...lines].join('\n')}\n`;

/** One line for each piece of work, oldest first. */
export const benefitTable = (
  { pieces }: Benefit,
  name: (workflowId: string) => string,
): string =>
  table([...pieces].reverse().map((piece) => pieceLine(piece, name(piece.workflowId))));

export const pilotTable = ({ pilot, pieces }: PilotResult, name: string): string =>
  table([
    ...pilot.times.map((timed) => timeLine(timed, name, false)),
    ...(pilot.takenOut ?? []).map((timed) => timeLine(timed, name, true)),
    ...pieces.map((piece) => pieceLine(piece, name)),
  ]);

/** The SHA-256 of a text as it is saved, in the usual hexadecimal digits. */
export async function checksum(text: string): Promise<string> {
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(hash)]
    .map((byte) => byte.toString(16).padStart(2, '0'))
    .join('');
}

/** The table that a report belongs to. */
export interface TableFile {
  name: string;
  checksum: string;
}

const DATE: Intl.DateTimeFormatOptions = {
  day: 'numeric',
  month: 'long',
  year: 'numeric',
  timeZone: 'UTC',
};
export const dayInWords = (time: string | number): string =>
  new Date(time).toLocaleDateString(locale(), DATE);

/** What the person typed, in one line. Only what would make code, a link or a
 * mark of the text is taken apart. */
const words = (text: string): string =>
  text
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/`/g, 'ˋ')
    .replace(/\]\(/g, '] (')
    .replace(/\*\*/g, '* *');

const list = (lines: readonly string[]): string =>
  lines.map((line) => `- ${line}`).join('\n');

function belongs(file: TableFile): string {
  return [
    `Every number comes from the table \`${file.name}\`, which has one line for each piece of work. Its SHA-256 checksum is:`,
    `\`${file.checksum}\``,
    `To compare it, run \`Get-FileHash ${file.name}\` in Windows PowerShell, \`shasum -a 256 ${file.name}\` on a Mac or \`sha256sum ${file.name}\` on Linux. When you see other digits, this is not the table of this report, or somebody changed it. Do this before you open and save the table in another program.`,
    'The checksum shows that the report and the table belong together. It does not show that the work was really done. For that, ask to see some of the runs in Orchevia on the computer where they ran. The column “run” has the beginning of the id of each run.',
  ].join('\n\n');
}

const counted = (lines: readonly Counted[], of: (key: string) => number): string =>
  list(lines.map(({ key, label }) => `${label}: **${plainNumber(of(key))}**`));

const WAYS = [
  ['work', 'Work'],
  ['caught', 'Noticed before it went out'],
  ['people', 'What people had to do'],
] as const;

/** `names` are those of the workflows as they stand in the table. */
export function benefitReport(
  benefit: Benefit,
  names: readonly string[],
  file: TableFile,
): string {
  const { all, value } = benefit;
  const currency = value.currency ?? '';
  const parts = [
    '# What it brought',
    `${Date.parse(benefit.from) > 0 ? `From ${dayInWords(benefit.from)} to` : 'Everything up to'} ${dayInWords(Date.parse(benefit.to) - 1)}, in UTC. ${
      names.length === 1
        ? `Workflow: ${words(names[0] ?? '')}.`
        : `Workflows: ${names.map(words).join(', ') || 'none'}.`
    }`,
    `**${headline(benefit)}**`,
    '## Counted from the runs',
    'Orchevia wrote these numbers down while it worked. Dry runs, rehearsals and tests do not count.',
  ];
  for (const [key, title] of WAYS) {
    const lines = shownIn(all, COUNTED[key]);
    if (lines.length > 0)
      parts.push(
        `### ${title}`,
        counted(lines, (one) => countedIn(all, one)),
      );
  }
  parts.push(
    '### Costs of AI',
    `USD ${decimals(all.costUsd, 2)}, as the AI programs reported it.`,
    '## Estimates',
  );
  if (all.savedMinutes === undefined) {
    parts.push('Nobody typed how long this work takes by hand, so there is no estimate.');
  } else {
    const each = benefit.workflows.flatMap(({ byHand, sums }, index) =>
      byHand === undefined
        ? []
        : [
            `${words(names[index] ?? '')}: ${String(byHand)} minutes by hand for one, times ${String(sums.finished)} finished.`,
          ],
    );
    parts.push(
      'These numbers rest on what a person typed, and nobody measured that. They are only as good as those estimates.',
      list([
        ...each,
        `By hand that is ${roughMinutes(all.byHandMinutes ?? 0)}.`,
        ...(all.lookMinutes === undefined
          ? []
          : [
              `Taken off: ${roughMinutes(all.lookMinutes)} that people spent on looking, answering and correcting, at ${plainNumber(value.lookMinutes ?? 0, 2)} minutes each time.`,
            ]),
        `Saved time: **${all.savedMinutes < 0 ? 'none. It took ' : ''}${roughMinutes(all.savedMinutes)}${all.savedMinutes < 0 ? ' more' : ''}**.`,
        ...(all.worth === undefined
          ? []
          : [
              `At ${currency} ${plainNumber(value.hourly ?? 0, 2)} for an hour that is worth ${roughMoney(all.worth, currency)}.`,
            ]),
        ...(all.cost === undefined || all.worth === undefined
          ? []
          : [
              `The costs of AI are ${money(all.cost, currency)}, so ${roughMoney(all.worth - all.cost, currency)} are left.`,
            ]),
      ]),
    );
  }
  const limits = limitsOf(benefit);
  if (limits.length > 0) parts.push('## What these numbers do not say', list(limits));
  if (benefit.leftOut > 0)
    parts.push(
      `The table has only the newest ${String(benefit.pieces.length)} pieces of work. ${String(benefit.leftOut)} older ones count above and are not in it, so the numbers cannot be calculated again from the table. Choose fewer days for that.`,
    );
  const shown = WAYS.flatMap(([key]) => shownIn(all, COUNTED[key]));
  parts.push(
    '## How to check this report',
    belongs(file),
    'How to calculate each number again:',
    list([
      ...shown.map(({ label, check }) => `${label}: ${check}`),
      'Costs of AI: Add up “cost_usd”.',
      ...(all.savedMinutes === undefined
        ? []
        : [
            'Saved time: For each workflow, multiply its finished lines by the minutes above.',
          ]),
      ...(all.lookMinutes === undefined
        ? []
        : [
            'Time to take off: Add up “looks” of the workflows with minutes by hand, also of work that failed, and multiply it by the minutes for one look.',
          ]),
    ]),
  );
  return `${parts.join('\n\n')}\n`;
}

/** “12.3 minutes (10.1 to 14.5)”. */
const measured = ({
  low,
  mid,
  high,
}: {
  low: number;
  mid: number;
  high: number;
}): string =>
  `${plainNumber(mid, 1)} minutes on average, and between ${plainNumber(low, 1)} and ${plainNumber(high, 1)} with the uncertainty`;

export function pilotReport(result: PilotResult, name: string, file: TableFile): string {
  const { pilot, judged, value } = result;
  const { plan, beganAt = pilot.createdAt, endedAt } = pilot;
  const { sums } = judged;
  const over = endedAt !== undefined;
  const parts = [
    `# Pilot: ${words(name)}`,
    over
      ? `From ${dayInWords(beganAt)} to ${dayInWords(endedAt)}. Planned were ${String(plan.days)} days.`
      : `It began on ${dayInWords(beganAt)} and is not over. This is not the result.`,
    `**${conclusionText(judged)}**`,
    '## What was written down before it began',
    `How the work was done before: ${words(plan.howBefore)}`,
    'It succeeds when all of this is true:',
    judged.goals
      .map(
        (goal) =>
          `- ${goalText(goal)} **${MET_LABELS[goal.met]}.** ${foundText(goal, judged)}`,
      )
      .join('\n'),
  ];
  const changes = pilot.changes ?? [];
  if (changes.length > 0)
    parts.push(
      '### The plan was changed after the beginning',
      list(
        changes.map(
          ({ at, before, why }) =>
            `On ${dayInWords(at)}, because: ${words(why)} Before that it was ${String(before.days)} days, at least ${String(before.leastPieces)} pieces of work, at least ${String(before.lessTime)} percent less time, ${
              before.mostFailed === undefined
                ? 'no limit for failures'
                : `at most ${String(before.mostFailed)} of 100 failed`
            } and ${
              before.mostCorrected === undefined
                ? 'no limit for corrections'
                : `at most ${String(before.mostCorrected)} of 100 corrected`
            }.`,
        ),
      ),
    );
  parts.push('## The time of people for one piece of work');
  parts.push(
    list([
      judged.byHand === undefined
        ? 'By hand: not measured.'
        : `By hand, before: ${measured(judged.byHand)}. It rests on ${String(judged.byHand.count)} pieces of work.`,
      judged.with === undefined
        ? 'With Orchevia: not measured.'
        : `With Orchevia: ${measured(judged.with)}. It rests on ${String(judged.with.count)} pieces of work.`,
      ...(judged.savedEach === undefined || judged.savedAll === undefined
        ? []
        : [
            `For one piece of work: ${savedText(judged.savedEach)}.`,
            `For all ${String(sums.finished)} that were finished: ${savedText(judged.savedAll)}.`,
          ]),
    ]),
  );
  if (judged.worth !== undefined && value.currency !== undefined)
    parts.push(
      `At ${value.currency} ${plainNumber(value.hourly ?? 0, 2)} for an hour, which a person typed, the time is worth ${roughMoney(judged.worth.low, value.currency)} to ${roughMoney(judged.worth.high, value.currency)}.${
        sums.cost === undefined
          ? ''
          : ` The costs of AI were ${money(sums.cost, value.currency)}.`
      }`,
    );
  parts.push('## Counted from the runs');
  for (const [key, title] of WAYS) {
    const lines = shownIn(sums, COUNTED[key]);
    if (lines.length > 0)
      parts.push(
        `### ${title}`,
        counted(lines, (one) => countedIn(sums, one)),
      );
  }
  parts.push(
    '### Costs of AI',
    `USD ${decimals(sums.costUsd, 2)}, as the AI programs reported it.`,
    '## What was not measured',
    list(judged.gaps.map(gapText)),
    '## How to check this report',
    belongs(file),
    'How to calculate each number again:',
    list([
      `Averages: Take “minutes_of_a_person” of the lines “${BY_HAND}”, and of the lines “${OWN_PART}”. Lines that say “${TAKEN_OUT}” do not count.`,
      `Uncertainty of an average: Multiply the standard deviation (STDEV.S in a table program) by Student’s t for 5 percent on each side (${plainNumber(DOUBT[1] ?? 0, 3)} for 3 times, ${plainNumber(DOUBT[3] ?? 0, 3)} for 5, ${plainNumber(DOUBT[8] ?? 0, 3)} for 10), and divide it by the square root of how many times there are. It is at least a tenth of the average and at least half a minute.`,
      'Saved time for one piece of work: The low end by hand without the high end with Orchevia, to the high end by hand without the low end with Orchevia. That is wider than needed, on purpose. Multiply it by the finished pieces for all of them.',
      'Less time in percent: 1 minus the time with Orchevia divided by the time by hand, with the same ends. When the low end by hand is nothing, it counts as 0.1 minutes.',
      ...shownIn(sums, [...COUNTED.work, ...COUNTED.caught, ...COUNTED.people]).map(
        ({ label, check }) => `${label}: ${check}`,
      ),
      'Failed or corrected of 100: Divide by the finished, failed and declined lines together. The range is that of Wilson with z = 1.645.',
      'Costs of AI: Add up “cost_usd”.',
    ]),
    '## What this report is',
    `It is about one workflow on one computer, with ${sums.finished === 1 ? '1 finished piece of work' : `${String(sums.finished)} finished pieces of work`} and ${pilot.times.length === 1 ? '1 time that somebody noted down' : `${String(pilot.times.length)} times that people noted down`}. It is no scientific study. For other work it can come out differently.`,
  );
  return `${parts.join('\n\n')}\n`;
}
