/**
 * The advisor: what somebody could hand over, and what it could bring.
 * Mirrors `crates/core/src/advisor.rs` with `advisor/calculate.rs` and
 * `advisor/catalog.rs`; both sides read the cases in `src/test/advisor.json`
 * and the words in `advisor-catalog.json`.
 */
import listed from './advisor-catalog.json';
import type { WorkValue } from './benefit';
import { plainText } from './claims-read';
import type { Conclusion } from './pilot';
import type { Mailbox } from './watch';

export type AdvisorSource = 'folder' | 'mail' | 'table' | 'runs' | 'ai' | 'process';
export type AdvisorShape =
  | 'files'
  | 'tables'
  | 'answers'
  | 'attachments'
  | 'reading'
  | 'rows'
  | 'asked'
  | 'started'
  | 'corrected'
  | 'waiting'
  | 'process';
export type By = 'rule' | 'ai' | 'person';
export type Why =
  'sending' | 'paying' | 'deciding' | 'people' | 'law' | 'health' | 'unclear';

export interface Part {
  /** A name of the catalog, or a step in the words of the person. */
  what: string;
  by: By;
  why?: Why;
}

export type NextKind =
  | 'template'
  | 'assistant'
  | 'teach'
  | 'generate'
  | 'repeats'
  | 'schedule'
  | 'whatIf'
  | 'alongside';
export interface Next {
  kind: NextKind;
  template?: string;
  assistant?: string;
}

export interface ProcessStep {
  text: string;
  /** Absent: its words do not tell. */
  by?: By;
  why?: Why;
  /** Who prepares it, when a person does it in the end. */
  help?: By;
}

export type AdvisorRhythm =
  | { kind: 'few' | 'irregular' | 'daily' | 'workdays' }
  | { kind: 'weekly'; day: number }
  | { kind: 'monthly'; from: number; to: number };

/** What was counted. No name and no subject is in it. */
export interface Seen {
  count: number;
  window: number;
  days: number;
  low: number;
  high: number;
  rhythm: AdvisorRhythm;
  quiet: number;
  others: number;
  mixed?: boolean;
  limited?: boolean;
  byName?: boolean;
  answered?: number;
  soon?: number;
  attached?: number;
  rows?: number;
  empty?: { column: string; count: number }[];
  of?: number;
  hours?: number;
}

export type Per = 'day' | 'week' | 'month';
export interface Times {
  count: number;
  per: Per;
}
export type Who = 'me' | 'somebody' | 'both';
export type Same = 'same' | 'partly' | 'different';
export type Unknown = 'times' | 'minutes' | 'same' | 'who';

export interface Answers {
  times?: Times;
  minutes?: number;
  same?: Same;
  who?: Who;
  /** Answered with "I do not know". */
  unknown?: Unknown[];
  leave?: boolean;
}

export interface Range {
  low: number;
  high: number;
}

export interface AdvisorNumbers {
  /** Shares in percent. */
  byRules: Range;
  byAi: Range;
  different: Range;
  /** Hundredths of a minute for one look. */
  review: Range;
  /** Minutes, once. */
  setup: Range;
  /** Minutes by hand when nobody knows. */
  minutes: Range;
}

export interface AdvisorMeasured {
  pieces: number;
  finished: number;
  fine: number;
  looks: number;
  costUsd: number;
  unknownCosts: number;
  onPlan: number;
}

export type Origin = 'seen' | 'you' | 'measured' | 'assumed';
export interface Sourced extends Range {
  from: Origin;
}

export type AiCost =
  { kind: 'none' | 'plan' | 'unknown' } | { kind: 'known'; low: number; high: number };
export type Level = 'good' | 'fair' | 'weak';
export type Reason =
  | 'few'
  | 'regular'
  | 'irregular'
  | 'told'
  | 'limited'
  | 'assumedMinutes'
  | 'assumedShare'
  | 'measuredShare'
  | 'oneSource'
  | 'severalSources';
export type Against =
  | 'over'
  | 'tooRare'
  | 'reviewEats'
  | 'tooSmall'
  | 'paidBackLate'
  | 'onlyPerson'
  | 'tooDifferent'
  | 'sensitive'
  | 'decision'
  | 'nothingDone'
  | 'onlyWaiting';
export type Verdict = 'try' | 'maybe' | 'leave';

export interface Opportunity {
  /** How often in 30 days. Absent: nobody knows yet. */
  times?: Sourced;
  minutes: Sourced;
  share: Sourced;
  review: Sourced;
  setup: Sourced;
  /** Minutes in a month. */
  month?: Range;
  firstMonth?: Range;
  ai: AiCost;
  parts: Part[];
  level: Level;
  sure: Reason[];
  against: Against[];
  verdict: Verdict;
  next: Next[];
}

export interface Followed {
  workflowId: string;
  since: string;
  estimate?: Range;
  times?: Sourced;
}

export interface Task {
  source: AdvisorSource;
  shape: AdvisorShape;
  title: string;
  topic?: string;
  seen?: Seen;
  workflowId?: string;
  steps?: ProcessStep[];
  answers: Answers;
  triedAt?: string;
  followed?: Followed;
}

export interface Evidence {
  at: string;
  text: string;
  who?: string;
  answered?: boolean;
  attached?: boolean;
}

/** Where the person allows one look. */
export type Place =
  | { source: 'folder'; path: string }
  | { source: 'mail'; mailbox: Mailbox; sent: string }
  | { source: 'table'; path: string }
  | { source: 'runs' }
  | { source: 'ai' }
  | { source: 'process'; title: string; steps: ProcessStep[] };

export interface Look {
  id: string;
  source: AdvisorSource;
  at: string;
  counted: number;
  window: number;
  /** Kinds of work that repeat in it. */
  found: number;
  limited?: boolean;
  kept?: boolean;
}

export type Outcome =
  'early' | 'noMinutes' | 'noEstimate' | 'asExpected' | 'less' | 'more';
export interface Since {
  days: number;
  pieces: number;
  finished: number;
  corrected: number;
  saved?: number;
}
export interface Compared {
  outcome: Outcome;
  times: number;
  month?: number;
}

export interface Following {
  /** Absent: the workflow was deleted. */
  name?: string;
  since: Since;
  compared: Compared;
  pilot?: Conclusion;
}

export interface AdvisorTask extends Task {
  id: string;
  opportunity: Opportunity;
  worth?: Range;
  hasEvidence: boolean;
  following?: Following;
  /** A workflow that was made after the person took a next step. */
  maybe?: { workflowId: string; name: string };
}

export interface Question {
  task: string;
  what: Unknown;
}

export interface Total {
  month: Range;
  count: number;
  twice: number;
}

export interface AdvisorState {
  looks: Look[];
  tasks: AdvisorTask[];
  questions: Question[];
  total: Total;
  /** The value of the total in the currency of the person. */
  worth?: Range;
  numbers: AdvisorNumbers;
  ownNumbers: boolean;
  measured?: AdvisorMeasured;
  value: WorkValue;
}

export interface AdvisorLooked {
  look: Look;
  /** The lines behind each task, by its id. */
  evidence: Record<string, Evidence[]>;
  state: AdvisorState;
}

export interface Split {
  title: string;
  steps: ProcessStep[];
  limited?: boolean;
}

export type AdvisorChange =
  | { kind: 'answers'; task: string; answers: Answers }
  | { kind: 'numbers'; numbers: AdvisorNumbers | null }
  | { kind: 'tried'; task: string }
  | { kind: 'follow'; task: string; workflowId: string }
  | { kind: 'unfollow'; task: string }
  | { kind: 'remove'; task: string };

export const LEAST_MEASURED = 10;
export const MOST_SHARE = 90;
export const MOST_STEPS = 40;
export const FIRST_QUESTIONS = 5;
const LEAST_MINUTES = 15;
const PAID_BACK = 3;
const OVER = 35;
const LEAST_DAYS = 14;
const LEAST_PIECES = 5;

export const CAREFUL: AdvisorNumbers = {
  byRules: { low: 60, high: 90 },
  byAi: { low: 40, high: 70 },
  different: { low: 20, high: 40 },
  review: { low: 100, high: 200 },
  setup: { low: 30, high: 90 },
  minutes: { low: 3, high: 6 },
};

const whole = (value: number, least: number, most: number): boolean =>
  Number.isInteger(value) && value >= least && value <= most;

/** Throws what the person should correct. */
export function checkNumbers(numbers: AdvisorNumbers): void {
  const fits = ({ low, high }: Range, most: number): boolean =>
    whole(low, 0, high) && whole(high, 0, most);
  if (
    ![numbers.byRules, numbers.byAi, numbers.different].every((share) =>
      fits(share, MOST_SHARE),
    )
  )
    throw new Error(
      `Enter a share from 0 to ${String(MOST_SHARE)} percent, the lower one first.`,
    );
  if (!fits(numbers.review, 48_000) || !fits(numbers.setup, 10_000))
    throw new Error('Enter the minutes with the lower number first.');
  if (numbers.minutes.low === 0 || !fits(numbers.minutes, 1_440))
    throw new Error('Enter from 1 to 1440 minutes, the lower number first.');
}

/** Throws what the person should correct. */
export function checkAnswers(answers: Answers): void {
  if (answers.times && !whole(answers.times.count, 1, 1_000))
    throw new Error('Enter how often from 1 to 1000.');
  if (answers.minutes !== undefined && !whole(answers.minutes, 1, 1_440))
    throw new Error('Enter whole minutes from 1 to 1440.');
}

/** An answer takes the place of "I do not know". */
export function withoutKnown(answers: Answers): Answers {
  const { unknown = [], ...rest } = answers;
  const open = unknown.filter((what) => rest[what] === undefined);
  return open.length > 0 ? { ...rest, unknown: open } : rest;
}

// -- What the advisor knows about work --------------------------------------------

type Lists = Partial<Record<string, string>>;
interface ListedShape {
  parts: string[][];
  next: Next[];
  for?: Partial<Record<string, string>>;
}

/** Words in plain letters. A `*` at an end stands for more letters there. */
class Words {
  private readonly exact = new Set<string>();
  private readonly begins: string[] = [];
  private readonly ends: string[] = [];

  constructor(lists: Lists) {
    for (const word of allOf(lists)) {
      if (word.startsWith('*')) this.ends.push(word.slice(1));
      else if (word.endsWith('*')) this.begins.push(word.slice(0, -1));
      else this.exact.add(word);
    }
  }

  has(word: string): boolean {
    return (
      this.exact.has(word) ||
      this.begins.some((begin) => word.startsWith(begin)) ||
      this.ends.some((end) => word.endsWith(end))
    );
  }
}

const allOf = (lists: Lists): string[] =>
  Object.values(lists).flatMap((list) => (list ?? '').split(', '));

/** Phrases of one or more words, the longest first. */
export const phrasesOf = (lists: Lists): string[][] =>
  allOf(lists)
    .map((phrase) => phrase.split(' '))
    .sort((a, b) => b.length - a.length);

const byName = <T>(record: Record<string, T>): [string, T][] =>
  Object.entries(record).sort(([a], [b]) => (a < b ? -1 : 1));

interface ListedTopic {
  words: Lists;
  /** Says little: another topic of the same text comes first. */
  general?: boolean;
  person?: string[];
  care?: Why;
  /** The ready-made assistant that prepares it. */
  assistant?: string;
}
type Topic = Omit<ListedTopic, 'words'> & { name: string; words: Words };
const topics: Topic[] = byName(listed.topics as Record<string, ListedTopic>)
  .map(([name, topic]) => ({ ...topic, name, words: new Words(topic.words) }))
  // A word can belong to two of them, such as a payslip that ends like an invoice.
  .sort((a, b) => Number(a.care === undefined) - Number(b.care === undefined));
const actions = byName(
  listed.actions as Record<string, { by: By; why?: Why; words: Lists }>,
).map(([name, action]) => ({ ...action, name, words: new Words(action.words) }));
const shapes = listed.shapes as unknown as Partial<Record<AdvisorShape, ListedShape>>;

export const wordsOf = (text: string): string[] =>
  plainText(text)
    .split(' ')
    .filter((word) => word !== '');

const topicNamed = (name: string | undefined): Topic | undefined =>
  topics.find((topic) => topic.name === name);
export const careOf = (topic: string | undefined): Why | undefined =>
  topicNamed(topic)?.care;

/** What a text is about: a topic that needs care first. */
export function topicOf(text: string): string | undefined {
  const found = wordsOf(text)
    .map((word) => topics.find((topic) => topic.words.has(word)))
    .filter((topic) => topic !== undefined);
  const first =
    found.find((topic) => topic.care !== undefined) ??
    found.find((topic) => topic.general !== true) ??
    found[0];
  return first?.name;
}

/** What a step does, as far as its words tell. */
export function stepOf(text: string): ProcessStep {
  let person: { why?: Why } | undefined;
  let help: By | undefined;
  for (const word of wordsOf(text)) {
    for (const action of actions) {
      if (!action.words.has(word)) continue;
      if (action.by === 'person') person ??= action;
      else if (help !== 'ai') help = action.by;
    }
  }
  if (!person) return { text, ...(help && { by: help }) };
  return {
    text,
    by: 'person',
    ...(person.why && { why: person.why }),
    ...(help && { help }),
  };
}

function partsOf(task: Task): Part[] {
  const topic = topicNamed(task.topic);
  const judge: Part[] = topic?.care
    ? [{ what: 'judge', by: 'person', why: topic.care }]
    : [];
  if (task.shape === 'process') {
    const steps = (task.steps ?? []).map((step): Part => {
      if (step.by === undefined) return { what: step.text, by: 'person', why: 'unclear' };
      return step.by === 'person'
        ? { what: step.text, by: 'person', why: step.why ?? 'deciding' }
        : { what: step.text, by: step.by };
    });
    return [...steps, ...judge];
  }
  const parts = (shapes[task.shape]?.parts ?? []).map(
    ([what = '', by, why]) => ({ what, by, ...(why !== undefined && { why }) }) as Part,
  );
  // Work that is only started or waits says nothing about its topic.
  if (task.shape === 'started' || task.shape === 'waiting') return parts;
  for (const name of topic?.person ?? []) {
    if (parts.some((part) => part.what === name)) continue;
    const why = actions.find((action) => action.name === name)?.why;
    parts.push({ what: name, by: 'person', ...(why && { why }) });
  }
  return [...parts, ...judge];
}

function nextOf(task: Task): Next[] {
  const shape = shapes[task.shape];
  if (!shape) return [];
  const template = task.topic === undefined ? undefined : shape.for?.[task.topic];
  const next: Next[] = template
    ? [
        { kind: 'template', template },
        ...shape.next.filter((one) => one.kind !== 'template'),
      ]
    : [...shape.next];
  // An assistant prepares new work. These belong to a workflow that is there.
  const theirs = ['started', 'corrected', 'waiting'].includes(task.shape);
  const assistant = theirs ? undefined : topicNamed(task.topic)?.assistant;
  if (assistant !== undefined) next.splice(1, 0, { kind: 'assistant', assistant });
  // They belong to a workflow that is there.
  return next.filter(
    ({ kind }) =>
      !['whatIf', 'alongside', 'schedule'].includes(kind) ||
      task.workflowId !== undefined,
  );
}

// -- The calculation ---------------------------------------------------------------

/** What a task needs beside itself. */
export interface Known {
  numbers: AdvisorNumbers;
  measured?: AdvisorMeasured | undefined;
  own?: AdvisorMeasured | undefined;
  byHand?: number | undefined;
  lookMinutes?: number | undefined;
  elsewhere?: boolean | undefined;
}

const of = ({ low, high }: Range, from: Origin): Sourced => ({ low, high, from });
const exactly = (minutes: number): Sourced => ({
  low: minutes,
  high: minutes,
  from: 'you',
});

function timesOf(task: Task): Sourced | undefined {
  const typed = task.answers.times;
  if (typed) {
    const { count, per } = typed;
    if (per === 'day') return of({ low: count * 20, high: count * 22 }, 'you');
    if (per === 'month') return exactly(count);
    const month = (count * 30) / 7;
    return of({ low: Math.floor(month), high: Math.ceil(month) }, 'you');
  }
  // A table without dates does not tell how often a row comes.
  return task.seen && task.seen.window > 0 ? of(task.seen, 'seen') : undefined;
}

function minutesOf(task: Task, known: Known): Sourced {
  if (task.answers.minutes !== undefined) return exactly(task.answers.minutes);
  if (task.shape === 'started') return of({ low: 1, high: 2 }, 'assumed');
  // The time by hand of the workflow is not the time to correct it.
  const typed =
    task.shape === 'corrected' ? Math.ceil(known.lookMinutes ?? 0) : known.byHand;
  return typed !== undefined && typed >= 1 && typed <= 1_440
    ? exactly(typed)
    : of(known.numbers.minutes, 'assumed');
}

/** How much of a process can be prepared, in halves of a step, and of how many. */
function prepared(task: Task): [number, number] {
  if (task.shape !== 'process') return [1, 1];
  const steps = task.steps ?? [];
  const units = steps.map((step) => {
    if (step.by === 'rule' || step.by === 'ai') return 2;
    return step.by === 'person' && step.help ? 1 : 0;
  });
  return [units.reduce<number>((sum, one) => sum + one, 0), steps.length * 2];
}

const percent = (part: number, all: number): number =>
  Math.min(MOST_SHARE, Math.floor((part * 100) / Math.max(1, all)));

export function assess(task: Task, known: Known): Opportunity {
  const { numbers } = known;
  const parts = partsOf(task);
  const usesAi =
    parts.some((part) => part.by === 'ai') ||
    (task.steps ?? []).some((step) => step.help === 'ai');
  const different = task.answers.same
    ? task.answers.same === 'different'
    : task.seen?.mixed === true;
  const times = timesOf(task);
  const minutes = minutesOf(task, known);

  // The share, and the time to look at the result.
  const enough = (one: AdvisorMeasured | undefined): AdvisorMeasured | undefined =>
    one && one.pieces >= LEAST_MEASURED ? one : undefined;
  const measured =
    task.shape === 'started' || task.shape === 'waiting'
      ? undefined
      : (enough(known.own) ?? enough(known.measured));
  let full: Sourced;
  if (different) full = of(numbers.different, 'assumed');
  else if (measured) {
    const { fine, finished, pieces } = measured;
    full = of(
      { low: percent(fine, pieces), high: percent(finished, pieces) },
      'measured',
    );
  } else full = of(usesAi ? numbers.byAi : numbers.byRules, 'assumed');
  const [part, all] = prepared(task);
  const share = of(
    {
      low: Math.floor((full.low * part) / Math.max(1, all)),
      high: Math.floor((full.high * part) / Math.max(1, all)),
    },
    full.from,
  );
  let review: Sourced;
  if (task.shape === 'started') review = of({ low: 0, high: 0 }, 'assumed');
  else if (measured && known.lookMinutes !== undefined) {
    const one = Math.ceil(
      (Math.round(known.lookMinutes * 100) * measured.looks) / measured.pieces,
    );
    review = of({ low: one, high: one }, 'measured');
  } else if (usesAi || different) review = of(numbers.review, 'assumed');
  // A rule makes the same thing each time, so a glance is enough.
  else review = of({ low: 0, high: numbers.review.low }, 'assumed');
  const setup = of(
    task.shape === 'started' ? { low: 5, high: 15 } : numbers.setup,
    'assumed',
  );

  // In hundredths of a minute, rounded down at the end.
  let month: Range | undefined;
  if (times && task.shape !== 'waiting') {
    const eachLow = minutes.low * share.low - review.high;
    const eachHigh = minutes.high * share.high - review.low;
    // A loss is larger when it happens more often.
    month = {
      low: Math.floor(((eachLow < 0 ? times.high : times.low) * eachLow) / 100),
      high: Math.floor(((eachHigh < 0 ? times.low : times.high) * eachHigh) / 100),
    };
  }
  const against = againstOf(task, parts, times, month, setup, part, different);
  const { level, sure } = sureness(task, known, minutes, share);
  const has = (one: Against): boolean => against.includes(one);
  let verdict: Verdict = 'try';
  if (
    task.answers.leave ||
    has('over') ||
    has('tooRare') ||
    has('reviewEats') ||
    has('tooSmall') ||
    has('onlyPerson') ||
    (has('tooDifferent') && has('sensitive'))
  )
    verdict = 'leave';
  else if (against.length > 0 || !times || level === 'weak') verdict = 'maybe';
  return {
    ...(times && { times }),
    minutes,
    share,
    review,
    setup,
    ...(month && {
      month,
      firstMonth: { low: month.low - setup.high, high: month.high - setup.low },
    }),
    ai: aiCost(usesAi, known.own, times),
    parts,
    level,
    sure,
    against,
    verdict,
    next: nextOf(task),
  };
}

function aiCost(
  usesAi: boolean,
  own: AdvisorMeasured | undefined,
  times: Sourced | undefined,
): AiCost {
  if (!usesAi) return { kind: 'none' };
  if (!own || own.pieces === 0 || !times || own.unknownCosts > 0)
    return { kind: 'unknown' };
  if (own.costUsd === 0) return { kind: own.onPlan > 0 ? 'plan' : 'unknown' };
  const each = own.costUsd / own.pieces;
  return { kind: 'known', low: each * times.low, high: each * times.high };
}

function againstOf(
  task: Task,
  parts: Part[],
  times: Sourced | undefined,
  month: Range | undefined,
  setup: Range,
  part: number,
  different: boolean,
): Against[] {
  const found: Against[] = [];
  if (!task.answers.times && task.seen && task.seen.quiet >= OVER) found.push('over');
  if (times && times.high < 2) found.push('tooRare');
  if (part === 0) found.push('onlyPerson');
  else if (month && month.high <= 0) found.push('reviewEats');
  else if (month && month.high < LEAST_MINUTES) found.push('tooSmall');
  else if (month && month.high * PAID_BACK < setup.high) found.push('paidBackLate');
  if (different) found.push('tooDifferent');
  const topic = topicNamed(task.topic);
  if (topic?.care) found.push('sensitive');
  const persons = parts.filter((one) => one.by === 'person').length;
  const decides =
    task.shape === 'process'
      ? persons * 2 > parts.length
      : topic?.person?.includes('decide') === true;
  if (decides) found.push('decision');
  if (task.shape === 'reading') found.push('nothingDone');
  if (task.shape === 'waiting') found.push('onlyWaiting');
  return found;
}

function sureness(
  task: Task,
  known: Known,
  minutes: Sourced,
  share: Sourced,
): { level: Level; sure: Reason[] } {
  const sure: Reason[] = [];
  let doubts = 0;
  let regular = false;
  const { seen } = task;
  if (!seen) {
    doubts += 1;
    sure.push('told');
  } else {
    if (seen.count < 8 || seen.window < 30) {
      doubts += 1;
      sure.push('few');
    }
    if (seen.rhythm.kind === 'irregular') sure.push('irregular');
    else if (seen.rhythm.kind !== 'few') {
      regular = true;
      sure.push('regular');
    }
    if (seen.limited) {
      doubts += 1;
      sure.push('limited');
    }
    sure.push(known.elsewhere ? 'severalSources' : 'oneSource');
  }
  if (minutes.from === 'assumed') {
    doubts += 1;
    sure.push('assumedMinutes');
  }
  sure.push(share.from === 'measured' ? 'measuredShare' : 'assumedShare');
  if (doubts > 1) return { level: 'weak', sure };
  return {
    level: doubts === 0 && (regular || known.elsewhere) ? 'good' : 'fair',
    sure,
  };
}

export interface Assessed {
  id: string;
  task: Task;
  opportunity: Opportunity;
}

/** The few questions that change the result the most, the most frequent work
 * first. */
export function questionsOf(tasks: Assessed[]): Question[] {
  const often = (one: Assessed): number => one.opportunity.times?.high ?? Infinity;
  const open = tasks
    .filter(
      ({ task, opportunity }) =>
        !task.answers.leave &&
        !task.followed &&
        !opportunity.against.some((one) =>
          ['over', 'tooRare', 'onlyPerson'].includes(one),
        ),
    )
    .sort((a, b) =>
      often(a) === often(b) ? (a.id < b.id ? -1 : 1) : often(b) - often(a),
    );
  const missing = ({ task, opportunity }: Assessed, what: Unknown): boolean => {
    const { source, shape, answers } = task;
    if (what === 'times') return !opportunity.times;
    if (what === 'minutes')
      return (
        opportunity.minutes.from === 'assumed' &&
        shape !== 'started' &&
        shape !== 'waiting'
      );
    if (what === 'same')
      return !answers.same && ['folder', 'mail', 'process'].includes(source);
    return !answers.who && source !== 'runs' && source !== 'ai';
  };
  return (['times', 'minutes', 'same', 'who'] as const)
    .flatMap((what) =>
      open
        .filter((one) => missing(one, what) && !one.task.answers.unknown?.includes(what))
        .map(({ id }) => ({ task: id, what })),
    )
    .slice(0, FIRST_QUESTIONS);
}

/** What everything worth trying could bring in a month. Work on one topic that
 * was seen in two places counts once, with the larger result. */
export function totalOf(tasks: Assessed[]): Total {
  const counted: { task: Task; month: Range }[] = [];
  let twice = 0;
  for (const { task, opportunity } of tasks) {
    const { month, verdict } = opportunity;
    if (!month || verdict !== 'try' || task.followed) continue;
    const same = counted.find(
      ({ task: other }) =>
        task.topic !== undefined &&
        other.topic === task.topic &&
        other.source !== task.source,
    );
    if (!same) counted.push({ task, month });
    else {
      twice += 1;
      if (month.high > same.month.high) Object.assign(same, { task, month });
    }
  }
  const sum = (pick: (month: Range) => number): number =>
    counted.reduce((all, { month }) => all + Math.max(0, pick(month)), 0);
  return {
    month: { low: sum((month) => month.low), high: sum((month) => month.high) },
    count: counted.length,
    twice,
  };
}

export function compare(estimate: Range | undefined, since: Since): Compared {
  const days = Math.max(1, since.days);
  const times = Math.floor((since.finished * 30) / days);
  const month =
    since.saved === undefined ? undefined : Math.floor((since.saved * 30) / days);
  let outcome: Outcome = 'asExpected';
  if (since.days < LEAST_DAYS || since.finished < LEAST_PIECES) outcome = 'early';
  else if (month === undefined) outcome = 'noMinutes';
  else if (!estimate) outcome = 'noEstimate';
  else if (month < estimate.low) outcome = 'less';
  else if (month > estimate.high) outcome = 'more';
  return { outcome, times, ...(month !== undefined && { month }) };
}

/** The saved time of a month in money, only with a value that was typed. */
export const worthOf = (month: Range, value: WorkValue): Range | undefined =>
  value.hourly === undefined
    ? undefined
    : {
        low: (month.low / 60) * value.hourly,
        high: (month.high / 60) * value.hourly,
      };

/** What is worth trying first, and what could bring the most of it. */
export function ranked(tasks: Assessed[]): Assessed[] {
  const order: Verdict[] = ['try', 'maybe', 'leave'];
  const could = ({ opportunity: { month } }: Assessed): number =>
    month ? month.low + month.high : 0;
  return [...tasks].sort(
    (a, b) =>
      order.indexOf(a.opportunity.verdict) - order.indexOf(b.opportunity.verdict) ||
      could(b) - could(a) ||
      (a.id < b.id ? -1 : 1),
  );
}
