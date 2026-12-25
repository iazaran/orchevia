/** The words of the advisor. Every number comes from the calculation. */
import type {
  AdvisorShape,
  AdvisorSource,
  AdvisorRhythm,
  AdvisorTask,
  Against,
  AiCost,
  Level,
  Look,
  Opportunity,
  Origin,
  Part,
  Range,
  Reason,
  Sourced,
  Task,
  Unknown,
  Verdict,
  Why,
} from './advisor';
import { roughMoney } from './benefit-text';
import { timeRange, usdRange } from './roughly';

export const SOURCE_NAMES: Record<AdvisorSource, string> = {
  folder: 'A folder',
  mail: 'A mailbox',
  table: 'A table',
  runs: 'Your workflows',
  ai: 'Your questions to an AI',
  process: 'A process that you describe',
};

/** What is read, and what is not. */
export const SOURCE_READS: Record<AdvisorSource, string> = {
  folder:
    'It reads the names, types, sizes and dates of the files, also in the folders inside it. It opens no file.',
  mail: 'It reads the sender, the subject and the day of each mail of the last 90 days, whether a file hangs on it and whether it was answered. It reads no text of a mail, and every mail stays unread.',
  table:
    'It reads one CSV or TSV table: the names of the columns, how many rows were added in which week, and how many cells are empty. The values are only counted.',
  runs: 'It reads when you started your workflows, how often you corrected a result and how long a step waited for somebody. It reads no text of a run.',
  ai: 'It reads what you asked the AI programs on this computer and compares your questions with each other. No AI reads them.',
  process:
    'It reads only the text that you write or choose here, and splits it into steps by fixed rules.',
};

export const SHAPE_NAMES: Record<AdvisorShape, string> = {
  files: 'Files that arrive',
  tables: 'Tables that arrive',
  answers: 'Mails that get an answer',
  attachments: 'Mails with files',
  reading: 'Mails without an answer',
  rows: 'Rows in a table',
  asked: 'Questions to an AI',
  started: 'A workflow that you start yourself',
  corrected: 'Results that you correct',
  waiting: 'A step that waits for somebody',
  process: 'A process that you described',
};

/** What a topic is called where the own words of the person are left out. */
export const TOPIC_NAMES: Partial<Record<string, string>> = {
  invoice: 'invoices',
  receipt: 'receipts',
  order: 'orders',
  offer: 'offers',
  booking: 'bookings',
  delivery: 'deliveries',
  reminder: 'reminders',
  complaint: 'complaints',
  question: 'questions',
  report: 'reports',
  statement: 'statements',
  meeting: 'meetings',
  newsletter: 'newsletters',
  timesheet: 'working hours',
  payslip: 'payslips',
  applicant: 'applications',
  contract: 'contracts',
  tax: 'taxes',
  health: 'health',
};

export const titleOf = (task: Pick<Task, 'title'>): string =>
  task.title === '' ? 'Mails that have little in common' : task.title;

const DAYS = [
  'Monday',
  'Tuesday',
  'Wednesday',
  'Thursday',
  'Friday',
  'Saturday',
  'Sunday',
];

function rhythmText(rhythm: AdvisorRhythm): string {
  switch (rhythm.kind) {
    case 'few':
      return 'That is too little to see a rhythm.';
    case 'irregular':
      return 'It has no fixed rhythm.';
    case 'daily':
      return 'It happens nearly every day.';
    case 'workdays':
      return 'It happens nearly every working day.';
    case 'weekly':
      return `It happens nearly every week on ${DAYS[rhythm.day - 1] ?? 'the same day'}.`;
    case 'monthly':
      return rhythm.from === rhythm.to
        ? `It happens every month on day ${String(rhythm.from)}.`
        : `It happens every month between day ${String(rhythm.from)} and day ${String(rhythm.to)}.`;
  }
}

/** The evidence in sentences, without a name or a subject. */
export function evidenceText({ shape, seen, steps = [] }: Task): string[] {
  if (!seen)
    return [
      steps.length === 1
        ? 'You described it in 1 step. Nothing was counted.'
        : `You described it in ${String(steps.length)} steps. Nothing was counted.`,
    ];
  const { count, window, days, answered, soon, attached, others } = seen;
  const said: string[] = [];
  const mails = shape === 'answers' || shape === 'attachments' || shape === 'reading';
  if (mails) {
    if (!answered)
      said.push(`${String(count)} mails in ${String(window)} days. None was answered.`);
    else if (soon === undefined)
      said.push(
        `${String(count)} mails in ${String(window)} days, ${String(answered)} of them were answered.`,
      );
    else
      said.push(
        `${String(count)} mails in ${String(window)} days, ${String(answered)} of them were answered, ${String(soon)} within a day.`,
      );
    if (attached) said.push(`A file came with ${String(attached)} of them.`);
    said.push(
      others === 1
        ? 'All came from one address.'
        : `They came from ${String(others)} addresses.`,
    );
  } else if (shape === 'files' || shape === 'tables') {
    said.push(
      `${String(count)} files in ${String(window)} days, on ${String(days)} different days.`,
    );
    if (seen.byName)
      said.push(
        'The days are those in the names of the files, because the files were all saved at about the same time.',
      );
  } else if (shape === 'rows') {
    said.push(`The table has ${String(seen.rows ?? count)} rows.`);
    if (window === 0)
      return [
        ...said,
        'No column holds the day of a row, so nobody can see how often one is added.',
        ...emptyText(seen.empty),
      ];
    said.push(`${String(count)} of them are from the last ${String(window)} days.`);
    said.push(...emptyText(seen.empty));
  } else if (shape === 'asked')
    said.push(`You asked for this ${String(count)} times in ${String(window)} days.`);
  else if (shape === 'started')
    said.push(
      `You started it yourself ${String(count)} times in ${String(window)} days, at about the same time and with the same answers.`,
    );
  else if (shape === 'corrected')
    said.push(
      `You changed or turned down ${String(count)} of ${String(seen.of ?? count)} results in ${String(window)} days.`,
    );
  else if (shape === 'waiting')
    said.push(
      `A step waited for somebody ${String(count)} times in ${String(window)} days, usually for about ${String(seen.hours ?? 0)} hours.`,
    );
  if (shape !== 'corrected' && shape !== 'waiting') said.push(rhythmText(seen.rhythm));
  if (seen.quiet >= 14) said.push(`The last time was ${String(seen.quiet)} days ago.`);
  if (seen.limited)
    said.push('There was too much for one look, so these are not all of them.');
  return said;
}

const emptyText = (empty: { column: string; count: number }[] = []): string[] =>
  empty.map(({ column, count }) => `“${column}” is empty in ${String(count)} rows.`);

const PARTS: Partial<Record<string, string>> = {
  notice: 'Notice that something new is there',
  read: 'Read it and take out what matters',
  readTable: 'Read the rows',
  check: 'Check it with fixed rules',
  table: 'Write it into a table',
  sumUp: 'Sum it up',
  draft: 'Write a draft',
  send: 'Send it',
  decide: 'Look at the result and decide',
  gaps: 'Show which values are missing',
  start: 'Start it at the right time',
  ask: 'Answer the same question each time',
  learn: 'Keep your corrections as rules',
  remind: 'Remind you before it waits too long',
  pay: 'Pay it',
  judge: 'Judge it',
};

/** A part of the work. A step of the person keeps its own words. */
export const partText = (task: Pick<Task, 'shape'>, { what }: Part): string =>
  task.shape === 'process' && what !== 'judge' ? what : (PARTS[what] ?? what);

export const WHY: Record<Why, string> = {
  sending: 'What was sent cannot be taken back.',
  paying: 'Money should only move when a person says so.',
  deciding: 'Somebody has to answer for the decision.',
  people: 'It is about people. Orchevia prepares it, and a person decides.',
  law: 'It can have legal effects. Orchevia gives no advice about law or tax.',
  health: 'It is about health. A person has to judge it.',
  unclear: 'The words of this step do not say who could do it.',
};

export const VERDICTS: Record<Verdict, { title: string; text: string }> = {
  try: {
    title: 'Worth trying',
    text: 'Orchevia could prepare a good part of this, and nothing speaks against a first try.',
  },
  maybe: {
    title: 'Maybe',
    text: 'It could help, but something is not clear yet or speaks against it.',
  },
  leave: {
    title: 'Leave this as it is',
    text: 'Setting it up would bring little, or it belongs to a person. That is a result too.',
  },
};

const AGAINST: Record<Exclude<Against, 'sensitive'>, string> = {
  over: 'It did not happen for five weeks or more, so it may be over.',
  tooRare: 'It happens less than twice a month. By hand is simpler.',
  reviewEats: 'Checking the result would take about as long as the work itself.',
  tooSmall: 'It would save less than a quarter of an hour in a month.',
  paidBackLate: 'Setting it up could take longer than it saves in three months.',
  onlyPerson: 'Every part of it needs a person.',
  tooDifferent: 'It is different each time, so less of it can be prepared.',
  decision: 'Most of it is a decision, and that stays with a person.',
  nothingDone: 'Nobody answers these mails, so there may be no work behind them.',
  onlyWaiting: 'It would shorten the waiting. It saves no working time.',
};

const SENSITIVE: Partial<Record<string, string>> = {
  timesheet: WHY.people,
  payslip: WHY.people,
  applicant: WHY.people,
  contract: WHY.law,
  tax: WHY.law,
  health: WHY.health,
};

export function againstText(task: Pick<AdvisorTask, 'opportunity' | 'topic'>): string[] {
  return task.opportunity.against.map((one) =>
    one === 'sensitive' ? (SENSITIVE[task.topic ?? ''] ?? WHY.deciding) : AGAINST[one],
  );
}

export const LEVELS: Record<Level, string> = {
  good: 'This rests on good evidence.',
  fair: 'This rests on fair evidence.',
  weak: 'This rests on little evidence.',
};

export const REASONS: Record<Reason, string> = {
  few: 'It was seen only a few times, or for less than a month.',
  regular: 'It comes back with a clear rhythm.',
  irregular: 'It comes back without a clear rhythm, so the range is wide.',
  told: 'Nobody counted it. It rests on what you described.',
  limited: 'The look stopped before it had seen everything.',
  assumedMinutes: 'Nobody said how long it takes by hand. That is assumed.',
  assumedShare: 'How much of it can be prepared is assumed.',
  measuredShare: 'How much of it can be prepared was measured in your own runs.',
  oneSource: 'It was seen in one place.',
  severalSources: 'Work about the same thing was seen in more than one place.',
};

export const ORIGINS: Record<Origin, string> = {
  seen: 'seen',
  you: 'from you',
  measured: 'measured in your runs',
  assumed: 'assumed',
};

/** What it could bring, as one sentence. `together` when it is about several. */
export function monthText({ low, high }: Range, together = false): string {
  const about = (minutes: number): string => {
    const size = Math.abs(minutes) * 60_000;
    return timeRange({ low: size, high: size });
  };
  if (high <= 0) {
    const more =
      high === low ? about(low) : timeRange({ low: -high * 60_000, high: -low * 60_000 });
    return together
      ? `Together they would take ${more} a month more than by hand.`
      : `It would take ${more} a month more than by hand.`;
  }
  if (low < 0)
    return together
      ? `Together they could save up to ${about(high)} a month, or cost you up to ${about(low)} more.`
      : `It could save up to ${about(high)} a month, or cost you up to ${about(low)} more.`;
  const saved = timeRange({ low: low * 60_000, high: high * 60_000 });
  return together
    ? `Together they could save ${saved} a month.`
    : `It could save ${saved} a month.`;
}

/** The same for everything that is worth trying. */
export function totalText(month: Range, count: number): string {
  if (count === 0) return 'Nothing is clearly worth trying yet.';
  const said =
    count === 1
      ? `One kind of work is worth trying. ${monthText(month)}`
      : `${String(count)} kinds of work are worth trying. ${monthText(month, true)}`;
  return month.low <= 0 ? `${said} There may also be nothing to save.` : said;
}

/** The time that it costs first. */
export const setupText = ({ setup: { low, high } }: Opportunity): string =>
  `Setting it up takes ${timeRange({ low: low * 60_000, high: high * 60_000 })}, once.`;

/** Money only when the person typed what an hour costs. */
export function worthText(
  { low, high }: Range,
  currency: string | undefined,
): string | null {
  if (currency === undefined || high <= 0) return null;
  const from = roughMoney(Math.max(0, low), currency);
  const to = roughMoney(high, currency);
  return from === to
    ? `At your value of an hour that is about ${to} a month.`
    : `At your value of an hour that is ${from} to ${to} a month.`;
}

export function aiCostText(cost: AiCost): string {
  switch (cost.kind) {
    case 'none':
      return 'No AI is needed for it.';
    case 'plan':
      return 'Its AI ran on a monthly plan or for free until now.';
    case 'known':
      return `The AI for it would cost ${usdRange(cost)} a month, as in its own runs.`;
    case 'unknown':
      return 'What an AI would cost for it is not known. A first run shows it.';
  }
}

const plain = new Intl.NumberFormat('en-US', { maximumFractionDigits: 2 });
/** With a real minus sign. */
const count = (value: number): string => plain.format(value).replace('-', '−');
const both = ({ low, high }: Range, by = 1): string =>
  low === high ? count(low / by) : `${count(low / by)} to ${count(high / by)}`;

export interface SumLine {
  label: string;
  value: string;
  from?: Origin;
}

/** The sum behind the range, line by line. */
export function sumLines(found: Opportunity): SumLine[] {
  const line = (label: string, value: string, from?: Sourced): SumLine => ({
    label,
    value,
    ...(from && { from: from.from }),
  });
  const { times, minutes, share, review, setup, month, firstMonth } = found;
  return [
    line('How often in a month', times ? both(times) : 'not known', times),
    line('Minutes by hand, each time', both(minutes), minutes),
    line('Share that can be prepared', `${both(share)} %`, share),
    line('Minutes to look and correct, each time', both(review, 100), review),
    line('Minutes saved in a month', month ? both(month) : 'not known'),
    line('Minutes to set it up, once', both(setup), setup),
    line('Minutes saved in the first month', firstMonth ? both(firstMonth) : 'not known'),
  ];
}

/** The same as one calculation with the numbers in it. */
export function sumText({
  times,
  minutes,
  share,
  review,
  month,
}: Opportunity): string | null {
  if (!times || !month) return null;
  const one = (
    often: number,
    by: number,
    part: number,
    look: number,
    sum: number,
  ): string =>
    `${count(often)} × (${count(by)} min × ${String(part)} % − ${count(look / 100)} min) = ${count(sum)} min`;
  const eachLow = minutes.low * share.low - review.high;
  const eachHigh = minutes.high * share.high - review.low;
  const low = one(
    eachLow < 0 ? times.high : times.low,
    minutes.low,
    share.low,
    review.high,
    month.low,
  );
  const high = one(
    eachHigh < 0 ? times.low : times.high,
    minutes.high,
    share.high,
    review.low,
    month.high,
  );
  return `At least: ${low}. At most: ${high}. Parts of a minute are left out.`;
}

/** A question about one task. */
export function questionText(task: Pick<Task, 'title' | 'shape'>, what: Unknown): string {
  const name = `“${titleOf(task)}”`;
  switch (what) {
    case 'times':
      return `How often does this happen? ${name}`;
    case 'minutes':
      return task.shape === 'corrected'
        ? `How many minutes does it take to correct one result? ${name}`
        : `How many minutes does one of them take by hand? ${name}`;
    case 'same':
      return `Is the work nearly the same each time? ${name}`;
    case 'who':
      return `Who does this work today? ${name}`;
  }
}

const COUNTED: Record<AdvisorSource, [string, string]> = {
  folder: ['file', 'files'],
  mail: ['mail', 'mails'],
  table: ['row', 'rows'],
  runs: ['run', 'runs'],
  ai: ['question', 'questions'],
  process: ['step', 'steps'],
};

export function lookText(look: Look): string {
  const { found } = look;
  const [one, many] = COUNTED[look.source];
  const counted =
    look.counted === 1
      ? `1 ${one} was counted.`
      : `${look.counted.toLocaleString('en-US')} ${many} were counted.`;
  if (look.source === 'process') return counted;
  const result =
    found === 0
      ? 'Nothing in it repeats often enough.'
      : found === 1
        ? '1 kind of work repeats.'
        : `${String(found)} kinds of work repeat.`;
  return look.limited
    ? `${counted} There was too much for one look. ${result}`
    : `${counted} ${result}`;
}

/** What became of an estimate. */
export function followText({ following, followed }: AdvisorTask): string[] {
  if (!following) return [];
  const { compared, since, name, pilot } = following;
  if (name === undefined) return ['This workflow is not there any more.'];
  const estimate = followed?.estimate;
  const said = [
    since.finished === 1
      ? `1 piece of work was finished in ${String(since.days)} days, and ${String(since.corrected)} were corrected.`
      : `${String(since.finished)} pieces of work were finished in ${String(since.days)} days, and ${String(since.corrected)} were corrected.`,
  ];
  if (estimate) said.push(`The estimate was: ${monthText(estimate)}`);
  const measured =
    compared.month === undefined
      ? null
      : `So far it goes like this: ${monthText({ low: compared.month, high: compared.month })}`;
  switch (compared.outcome) {
    case 'early':
      said.push('It is too early to compare. That needs 14 days and 5 finished pieces.');
      break;
    case 'noMinutes':
      said.push(
        'Say how many minutes it takes by hand, and Orchevia can compare the estimate.',
      );
      break;
    case 'noEstimate':
      said.push('There was no estimate to compare with.');
      if (measured) said.push(measured);
      break;
    case 'asExpected':
      if (measured) said.push(measured);
      said.push('The estimate was right.');
      break;
    case 'less':
      if (measured) said.push(measured);
      said.push('The estimate was too high.');
      break;
    case 'more':
      if (measured) said.push(measured);
      said.push('The estimate was too low.');
  }
  if (pilot === 'helped') said.push('Its pilot found that it helped.');
  if (pilot === 'didNotHelp') said.push('Its pilot found that it did not help.');
  return said;
}

/** The task as a goal for the generator. The person reads it there first. */
export function goalOf(task: AdvisorTask): string {
  const name = titleOf(task).replaceAll('"', '’');
  const { rhythm } = task.seen ?? {};
  const start =
    rhythm?.kind === 'weekly'
      ? ` It happens every week on ${DAYS[rhythm.day - 1] ?? 'the same day'}.`
      : rhythm?.kind === 'daily' || rhythm?.kind === 'workdays'
        ? ' It happens nearly every day.'
        : '';
  const last =
    'Prepare everything and stop before anything is sent, paid or changed outside, so that I can look at it and decide.';
  if (task.shape === 'process') {
    const steps = (task.steps ?? []).map(
      ({ text }, index) => `${String(index + 1)}. ${text}`,
    );
    return `This is how I do “${name}” today:\n${steps.join('\n')}\n\n${last}`;
  }
  const what: Partial<Record<AdvisorShape, string>> = {
    files: `Files with names like “${name}” arrive in a folder again and again.${start} Read each new one, take out what matters, check it and add it to a table.`,
    tables: `Tables with names like “${name}” arrive in a folder again and again.${start} Read each new one, check the values and sum up what is different or missing.`,
    answers: `I get mails about “${name}” again and again.${start} Read each new one and write a draft of the answer.`,
    attachments: `I get mails about “${name}” with files again and again.${start} Read the files, take out what matters, check it and add it to a table.`,
    reading: `I get mails about “${name}” again and again.${start} Sum up the new ones in one short note.`,
    rows: `I keep the table “${name}”.${start} Check the new rows, show me which values are missing and sum up what is new.`,
    asked: `I ask an AI for this again and again: “${name}”.${start}`,
  };
  return `${what[task.shape] ?? `I do this again and again: “${name}”.${start}`} ${last}`;
}
