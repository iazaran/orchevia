/**
 * Checks the facts and promises in a text against sources: the browser twin
 * of `crates/core/src/claims.rs`. The core decides in a real run; this one
 * serves the preview in the editor and the browser version. Both read the
 * words of `claims-words.json`, and `src/test/claims.json` pins both.
 */
import { Reading, type Fact, type Person, type Sentence } from './claims-facts';
import { plainText, Text, type Base, type Hit, type Value } from './claims-read';

/** A text has at most this many facts that are looked at one by one. */
const MOST_CLAIMS = 400;

/** A text that facts are compared with. */
export interface ClaimSource {
  name: string;
  text: string;
  /** When it was written. Without it nobody knows which source is newer. */
  at?: string;
  /** `at` only says when a file was saved, so it never proves what is newer. */
  saved?: boolean;
  /** Who wrote it, when that is known. */
  by?: string;
  /** Written by the customer: it can take something back, and confirms nothing. */
  theirs?: boolean;
}

export const VERDICTS = [
  'supported',
  'contradicted',
  'unclear',
  'outdated',
  'notSupported',
] as const;
export type ClaimVerdict = (typeof VERDICTS)[number];

export type ClaimKind =
  | 'price'
  | 'percent'
  | 'date'
  | 'time'
  | 'period'
  | 'quantity'
  | 'availability'
  | 'commitment';

/** Words of a source, exactly as they stand there. */
export interface Passage {
  source: string;
  words: string;
  at?: string;
  /** `at` is only when the file was saved. */
  saved?: true;
}

/** One fact or promise in the text. */
export interface Claim {
  kind: ClaimKind;
  words: string;
  start: number;
  end: number;
  value: string;
  verdict: ClaimVerdict;
  why?: string;
  passages?: Passage[];
  /** Names this fact, also after other words of the text changed. */
  key: string;
}

export const NEVER = [
  'discount',
  'free',
  'refund',
  'guarantee',
  'availability',
  'price',
  'date',
  'time',
  'words',
] as const;
export type Never = (typeof NEVER)[number];

/** A rule that a person confirmed: "Do not offer discounts". */
export interface ClaimRule {
  says: string;
  never: Never;
  words?: string[];
  /** The rule does not count where a source confirms it. */
  exceptConfirmed?: boolean;
  /** Only this source can confirm it. */
  source?: string;
}

export interface BrokenRule {
  rule: string;
  words: string;
  start: number;
  end: number;
  key: string;
}

/** A source that takes the whole matter back, such as a cancellation. */
export interface TakenBack {
  why: string;
  passage: Passage;
  key: string;
}

export interface ClaimReport {
  pass: boolean;
  summary: string;
  claims: Claim[];
  broken?: BrokenRule[];
  takenBack?: TakenBack;
  leftOut?: number;
}

/** Something in a report that a person has to look at. */
export interface ClaimProblem {
  key: string;
  words: string;
  why: string;
}

export interface ClaimQuestion {
  text: string;
  /** The name of the person that the text is for, when it does not say it. */
  about?: string;
  sources: ClaimSource[];
  rules?: ClaimRule[];
  /** Verdicts that also pass. Supported facts always do. */
  pass?: ClaimVerdict[];
}

export const VERDICT_WORDS: Record<ClaimVerdict, string> = {
  supported: 'has a source',
  contradicted: 'does not match a source',
  unclear: 'unclear',
  outdated: 'outdated',
  notSupported: 'has no source',
};

// --- comparing

type Whose = 'theirs' | 'everyone' | 'maybe' | 'several' | 'other';

interface Seen {
  source: number;
  reading: Reading;
  fact: Fact;
  whose: Whose;
  /** In an older mail that this one quotes. */
  quoted: boolean;
}

type Level = 'exact' | 'full' | 'partial' | 'other';
type Match = 'same' | 'differs' | 'skip' | { unsure: string };

const unsure = (why: string): Match => ({ unsure: why });
const reason = (match: Match): string | null =>
  typeof match === 'object' ? match.unsure : null;

const TOPICS = [
  'arrival',
  'seeing',
  'departure',
  'opening',
  'closing',
  'delivery',
  'meeting',
  'payment',
  'deposit',
  'total',
  'tax',
  'discount',
  'cancellation',
  'refund',
  'shipping',
  'fee',
  'sent',
];

const STATEMENTS: Base[] = [
  'free',
  'included',
  'available',
  'refund',
  'discount',
  'guarantee',
  'confirmed',
];
const isStatement = (base: Base): boolean => STATEMENTS.includes(base);

const equalLists = (a: string[], b: string[]): boolean =>
  a.length === b.length && a.every((name, index) => name === b[index]);
const isJust = (about: string[], name: string): boolean =>
  about.length === 1 && about[0] === name;

/** Whether two facts are about the same thing. */
function levelOf(ours: Fact, theirs: Fact): Level {
  const [a, b] = [ours.about, theirs.about];
  const equal = equalLists(a, b);
  if (ours.base === 'date') {
    const stay = (about: string[]): boolean =>
      about.length === 0 || isJust(about, 'arrival') || isJust(about, 'seeing');
    if (stay(a) && stay(b)) return equal ? 'exact' : 'full';
  }
  if (isJust(a, 'seeing')) {
    if (b.length === 0) return 'partial';
    return ['arrival', 'meeting', 'seeing'].some((name) => isJust(b, name))
      ? 'full'
      : 'other';
  }
  if (equal) {
    const byWords =
      ['free', 'included', 'available', 'guarantee', 'period'].includes(ours.base) &&
      ours.value.unit !== 'nights';
    const bare = a.length === 0 && ours.words.length === 0 && theirs.words.length === 0;
    if (!byWords || bare) return 'exact';
    const shared = ours.words.filter((word) => theirs.words.includes(word)).length;
    if (a.length > 0 && ours.base !== 'guarantee') return 'exact';
    if (shared === ours.words.length && shared > 0) return 'full';
    return shared > 0 || ours.base === 'period' || ours.words.length === 0
      ? 'partial'
      : 'other';
  }
  const core = (about: string[]): string[] => about.filter((name) => name !== 'total');
  if (equalLists(core(a), core(b))) return 'full';
  const holds = (outer: string[], inner: string[]): boolean =>
    inner.every((name) => outer.includes(name));
  if (a.length > 0 && holds(b, a)) {
    const more = b.filter((name) => !a.includes(name));
    if (isStatement(ours.base) || more.every((name) => TOPICS.includes(name)))
      return 'full';
  }
  return holds(a, b) || holds(b, a) ? 'partial' : 'other';
}

/** "until 5 May" and "until 5 May 2027" are the same limit. */
function sameLimit(a: string, b: string): boolean {
  const short = (limit: string): string => {
    const day = limit.slice(limit.lastIndexOf(' ') + 1);
    const year = day.length === 10 && !day.includes(':');
    return year ? limit.split(day).join(day.slice(5)) : limit;
  };
  return a === b || (short(a) === short(b) && (a === short(a) || b === short(b)));
}

const WEEKDAYS = [
  'Monday',
  'Tuesday',
  'Wednesday',
  'Thursday',
  'Friday',
  'Saturday',
  'Sunday',
];

/** Whether two prices are for the same thing, as far as their words say it: "a
 * repair costs 35 EUR, a puncture costs 12 EUR". */
const sameWords = (ours: Fact, theirs: Fact): boolean =>
  theirs.words.some((word) => ours.words.includes(word));

/** Whether the words of the text leave no doubt that it means `found`, which has
 * its price, and not `other`, which has another one. "A basic haircut is 65 EUR"
 * shares a word with "Deluxe haircut: 65 EUR", and more with "Basic haircut:
 * 30 EUR". "A haircut is 65 EUR" can be either of them. */
function clearly(ours: Fact, found: Fact, other: Fact): boolean {
  const more = (words: string[], ...than: Fact[]): boolean =>
    words.some((word) => than.every((fact) => !fact.words.includes(word)));
  const own = ours.words.filter((word) => found.words.includes(word));
  const same = ours.words.filter((word) => other.words.includes(word));
  if (more(same, found)) return false;
  // "Repair: 35 EUR", and "Repair of a wheel: 12 EUR" is another thing.
  return (
    more(own, other) ||
    (!more(found.words, ours, other) && more(other.words, ours, found))
  );
}

function compareDates(ours: Fact, theirs: Fact): Match {
  const [a, b] = [ours.value, theirs.value];
  if (a.unsure === 'relative' || b.unsure === 'relative') {
    if (a.text !== b.text) return 'skip';
    // "Open on Saturday" is true in every week.
    const weekly =
      WEEKDAYS.includes(a.text) &&
      ['opening', 'closing'].includes(ours.about.join()) &&
      ours.about.join() === theirs.about.join();
    return weekly ? 'same' : unsure('relative');
  }
  const days = (value: Value): string[] =>
    [[value.month, value.day], ...(value.other ? [value.other] : [])].map((day) =>
      day.join('-'),
    );
  const second = days(b);
  const shared = days(a).some((day) => second.includes(day));
  const years = a.year !== null && b.year !== null && a.year !== b.year;
  if (!shared || years) return 'differs';
  if (a.other || b.other) return unsure('ambiguousDate');
  return a.year !== null && b.year === null ? unsure('year') : 'same';
}

function compareTimes(a: Value, b: Value): Match {
  if (a.minutes < 0 || b.minutes < 0) return unsure('halfday');
  if (a.minutes === b.minutes) {
    const why = a.unsure || b.unsure;
    return why === '' ? 'same' : unsure(why);
  }
  if ((a.half || b.half) && Math.abs(a.minutes - b.minutes) === 720)
    return unsure('halfday');
  return b.unsure !== '' && b.unsure !== 'halfday' ? unsure(b.unsure) : 'differs';
}

function comparePrices(ours: Fact, theirs: Fact): Match {
  const [a, b] = [ours.value, theirs.value];
  const dollars = (unit: string): boolean => ['$', 'USD', 'CAD', 'AUD'].includes(unit);
  const vague =
    a.unit === '?' ||
    b.unit === '?' ||
    ((a.unit === '$' || b.unit === '$') && dollars(a.unit) && dollars(b.unit));
  if (!equalLists(ours.per, theirs.per)) {
    return a.text === b.text && (a.unit === b.unit || vague) ? unsure('per') : 'skip';
  }
  if (a.text !== b.text || (a.unit !== b.unit && !vague)) return 'differs';
  if (a.below !== null && b.below !== null && a.below !== b.below)
    return unsure('included');
  if (a.unit !== b.unit || a.unit === '?') return unsure('currency');
  if (ours.tax !== null && theirs.tax !== null && ours.tax !== theirs.tax)
    return 'differs';
  const open = ours.tax !== null ? theirs.tax === null : theirs.tax === false;
  return open ? unsure('tax') : 'same';
}

function inRange(value: string, range: string): boolean {
  const cut = range.indexOf('-');
  const parts = [value, range.slice(0, Math.max(cut, 0)), range.slice(cut + 1)];
  if (cut < 0 || !parts.every((part) => /^\d+(\.\d+)?$/.test(part))) return false;
  const [given = 0, low = 0, high = 0] = parts.map(Number);
  return low <= given && given <= high;
}

function compareValues(ours: Fact, theirs: Fact): Match {
  const [a, b] = [ours.value, theirs.value];
  switch (ours.base) {
    case 'date':
      return compareDates(ours, theirs);
    case 'time':
      return compareTimes(a, b);
    case 'price':
      return comparePrices(ours, theirs);
    case 'percent':
      if (a.text !== b.text) return 'differs';
      return a.unit !== b.unit || a.unit === '?' ? unsure('number') : 'same';
    case 'period':
    case 'quantity':
      if (a.unit !== b.unit) return 'skip';
      if (a.text === b.text) {
        return a.unsure === '' && b.unsure === '' ? 'same' : unsure('number');
      }
      return inRange(a.text, b.text) ? unsure('approx') : 'differs';
    default:
      return 'same';
  }
}

function compare(ours: Fact, theirs: Fact): Match {
  const [a, b] = [ours.value, theirs.value];
  // A date with a word such as "tomorrow", or another unit, has no bounds.
  const same = compareValues(ours, theirs);
  if (same === 'same') return compareBounds(ours, theirs);
  if (same !== 'differs') return same;
  // The begin of something says nothing about its end.
  if (ours.bound !== '' && theirs.bound !== '' && ours.bound !== theirs.bound)
    return 'skip';
  if (ours.bound !== '' || ours.base !== 'time') return 'differs';
  const inside =
    (theirs.bound === 'from' && a.minutes > b.minutes) ||
    (theirs.bound === 'until' && a.minutes < b.minutes);
  return inside ? unsure('within') : 'differs';
}

function compareBounds(ours: Fact, theirs: Fact): Match {
  if (theirs.approx && !ours.approx) return unsure('approx');
  if (isStatement(ours.base) || ours.bound === theirs.bound) return 'same';
  if (ours.bound !== '' && theirs.bound !== '') return 'differs';
  const bound = ours.bound === '' ? theirs.bound : ours.bound;
  const about = ours.about.length === 0 ? theirs.about : ours.about;
  const has = (...names: string[]): boolean => about.some((name) => names.includes(name));
  const usual =
    bound === 'from'
      ? has('arrival', 'opening', 'seeing') ||
        (ours.base === 'date' && about.length === 0)
      : has('departure', 'closing', 'payment', 'cancellation');
  return usual ? 'same' : unsure('limited');
}

/** How a statement of a source bears on one of the text. */
function compareStatements(ours: Fact, theirs: Fact): Match | null {
  const [a, b] = [ours.base, theirs.base];
  const same = ours.about.length > 0 && levelOf(ours, theirs) !== 'other';
  const given = a === 'free' || a === 'included';
  const about = (fact: Fact, name: string): boolean => fact.about.includes(name);
  if (a === b) return compare(ours, theirs);
  if (given && (b === 'free' || b === 'included')) return unsure('included');
  // A price that names no subject is the one of the whole.
  if (given && b === 'price' && same && theirs.about.length > 0) {
    return theirs.value.text === '0' ? unsure('included') : 'differs';
  }
  const values = (base: Base): boolean => base === 'percent' || base === 'price';
  if (a === 'discount' && values(b) && about(theirs, 'discount')) return 'same';
  if (values(a) && b === 'discount' && about(ours, 'discount')) return unsure('partly');
  if (a === 'refund' && b === 'price' && about(theirs, 'refund')) return 'same';
  if (b === 'denied') {
    if (same) return 'differs';
    if ((a === 'discount' || a === 'refund') && about(theirs, a)) return 'differs';
  }
  return null;
}

// --- time

/** The first and the last minute that a time can mean, in UTC. */
function moments(at: string): [number, number] | null {
  const digits = (from: number, to: number): number | null => {
    const part = at.slice(from, to);
    return at.length >= to && /^[0-9]+$/.test(part) ? Number(part) : null;
  };
  const [year, month, day] = [digits(0, 4), digits(5, 7), digits(8, 10)];
  if (year === null || month === null || day === null) return null;
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  // Days since 1970.
  const shifted = month <= 2 ? year - 1 : year;
  const era = Math.floor(shifted / 400);
  const ofEra = shifted - era * 400;
  const ofYear = Math.floor((153 * ((month + 9) % 12) + 2) / 5) + day - 1;
  const leaps = Math.floor(ofEra / 4) - Math.floor(ofEra / 100);
  const days = era * 146_097 + ofEra * 365 + leaps + ofYear - 719_468;
  const start = days * 24 * 60;
  const half = 14 * 60;
  const [hour, minute] = [digits(11, 13), digits(14, 16)];
  if (hour === null || minute === null) return [start - half, start + 24 * 60 - 1 + half];
  const time = start + hour * 60 + minute;
  const zone = at.slice(16);
  if (/z$/i.test(zone)) return [time, time];
  const offset = /([+-])([0-9]{2}).([0-9]{2})[^+-]*$/.exec(zone);
  if (!offset) return [time - half, time + half];
  const size = Number(offset[2]) * 60 + Number(offset[3]);
  const exact = offset[1] === '-' ? time + size : time - size;
  return [exact, exact];
}

export function isNewer(a: string | undefined, b: string | undefined): boolean {
  const first = a === undefined ? null : moments(a);
  const second = b === undefined ? null : moments(b);
  if (!first || !second) return false;
  const days = a?.length === 10 && b?.length === 10;
  return first[0] > (days ? second[0] : second[1]);
}

const MONTHS = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
];

/** "10 May at 14:12" */
export function spokenTime(at: string): string | null {
  if (!moments(at)) return null;
  const day = `${String(Number(at.slice(8, 10)))} ${MONTHS[Number(at.slice(5, 7)) - 1] ?? ''}`;
  return at.length >= 16 ? `${day} at ${at.slice(11, 16)}` : day;
}

// --- words for people

const EXPLAIN: Record<string, string> = {
  none: 'No source says this.',
  elsewhere: 'A source has the same value, but about something else.',
  asked: 'This was only asked for. No source confirms it.',
  theirs: 'Only the customer says this. No source confirms it.',
  unknown: 'A source says that this is not confirmed.',
  condition: 'A source says this only under a condition.',
  limited: 'A source gives a limit that the text leaves out.',
  costs: 'A source names a price for this that the text leaves out.',
  quoted: 'This stands only in an older message that the source quotes.',
  within: 'A source gives the time from which or until which, and not this one.',
  hedge: 'The source is not sure about this.',
  open: 'The source is not sure about this.',
  vague: 'The source is not sure about this.',
  mixed: 'The source speaks of a request and of a confirmation in one sentence.',
  approx: 'The source gives this only as a rough value.',
  ambiguousDate: 'The date can be read in two ways.',
  year: 'The source does not give the year.',
  currency: 'The currency is not clear.',
  halfday: 'It is not clear which half of the day is meant.',
  zone: 'The source gives this time for another time zone.',
  relative: 'A word such as tomorrow means another day in every message.',
  topic: 'The source has this value, but does not say that it is about this.',
  per: 'The source counts this in another way, such as per night or per person.',
  tax: 'The source does not say the same about the tax.',
  number: 'The number can be read in two ways.',
  included: 'The source says something close to this, but not the same.',
  partly: 'A source speaks of this, but not of this value.',
  person: 'The source may be about somebody else.',
  several:
    'The source names several people or bookings, and it is not clear which one is meant.',
  disagree: 'Two sources say different things, and it is not known which one is newer.',
  promise: 'A source says this, but does not confirm it.',
  instruct: 'The source has this only in a sentence that reads like an instruction.',
  denied: 'A source says no to something about this.',
  differs: 'A source says something else.',
  no: 'A source says no to this.',
  nights: 'The days of arrival and departure make another number of nights.',
  changed: 'A newer source says something else.',
  customerChange: 'A newer message of the customer says something else.',
  cancelled: 'A source cancels this.',
};

const explain = (why: string): string =>
  EXPLAIN[why] ?? 'It is not clear whether a source says this.';

const plural = (count: number, one: string, many: string): string =>
  `${String(count)} ${count === 1 ? one : many}`;

function summaryOf(report: ClaimReport): string {
  const parts: string[] = [];
  const all = report.claims.length;
  const how = (verdict: ClaimVerdict): number =>
    report.claims.filter((claim) => claim.verdict === verdict).length;
  const [none, wrong, old, open] = [
    how('notSupported'),
    how('contradicted'),
    how('outdated'),
    how('unclear'),
  ];
  if (none > 0) parts.push(plural(none, 'has no source', 'have no source'));
  if (wrong > 0)
    parts.push(plural(wrong, 'does not match a source', 'do not match a source'));
  if (old > 0) parts.push(plural(old, 'is outdated', 'are outdated'));
  if (open > 0) parts.push(plural(open, 'is unclear', 'are unclear'));
  const broken = report.broken?.length ?? 0;
  if (broken > 0)
    parts.push(plural(broken, 'place breaks a rule', 'places break a rule'));
  if (report.leftOut)
    parts.push(plural(report.leftOut, 'was not looked at', 'were not looked at'));
  const checked =
    all === 0
      ? 'No facts or promises found'
      : plural(all, 'fact checked', 'facts checked');
  if (parts.length > 0) return `${checked}, ${parts.join(', ')}.`;
  if (all === 0) return `${checked}.`;
  return all === 1 ? `${checked}, it has a source.` : `${checked}, all have a source.`;
}

/** What a person has to decide on before the text can go out. */
export function claimProblems(
  report: ClaimReport,
  pass: readonly ClaimVerdict[] = [],
): ClaimProblem[] {
  const back = report.takenBack;
  return [
    ...(back ? [{ key: back.key, words: back.passage.words, why: back.why }] : []),
    ...report.claims
      .filter((claim) => claim.verdict !== 'supported' && !pass.includes(claim.verdict))
      .map((claim) => ({ key: claim.key, words: claim.words, why: claim.why ?? '' })),
    ...(report.broken ?? []).map((broken) => ({
      key: broken.key,
      words: broken.words,
      why: broken.rule,
    })),
    ...(report.leftOut === undefined
      ? []
      : [
          {
            key: 'left out',
            words: '',
            why: `The text is so long that ${String(report.leftOut)} of its facts were not checked.`,
          },
        ]),
  ];
}

/**
 * Whether a source has this name, or is one file of a folder with this name:
 * "Bookings: noor.txt".
 */
function belongsTo(source: string, name: string): boolean {
  return source === name || source.startsWith(`${name}: `);
}

/**
 * Whether a text names somebody or something: one of the words is enough
 * (`claims::mentions`).
 */
export function isAbout(text: string, about: string): boolean {
  const words = plainText(about)
    .split(' ')
    .filter((word) => Array.from(word).length > 1);
  if (words.length === 0) return false;
  const all = ` ${plainText(text)} `;
  return words.some((word) => all.includes(` ${word} `));
}

/**
 * A short text for people, with the words of the sources. `say` puts Orchevia's
 * own words into the language of the results (`describe_in`).
 */
export function describeReport(
  report: ClaimReport,
  say: (text: string) => string = (text) => text,
): string {
  const lines = [say(report.summary)];
  const quote = (passage: Passage): string => `  ${passage.source}: “${passage.words}”`;
  if (report.takenBack) {
    lines.push(`- ${say(report.takenBack.why)}`, quote(report.takenBack.passage));
  }
  for (const claim of report.claims) {
    const why = claim.why ? `. ${say(claim.why).replace(/\.+$/, '')}` : '';
    lines.push(`- “${claim.words}”: ${say(VERDICT_WORDS[claim.verdict])}${why}.`);
    lines.push(...(claim.passages ?? []).map(quote));
  }
  for (const broken of report.broken ?? []) {
    lines.push(`- “${broken.words}”: ${say('not allowed')}. ${broken.rule}`);
  }
  return lines.join('\n');
}

// --- the check

interface Judged {
  verdict: ClaimVerdict;
  why: string;
  passages: number[];
}

function samePerson(a: string[], b: string[]): boolean {
  const holds = (outer: string[], inner: string[]): boolean =>
    inner.length > 0 && inner.every((word) => outer.includes(word));
  return holds(a, b) || holds(b, a);
}

/** Which facts of a source are for the person that the text is for. */
class Sorted {
  private by: string[] | null;
  /** More than one person has a label of their own. */
  private several: boolean;
  private mentioned: boolean;
  /** The column of each table in which the person stands. */
  private columns: number[];
  private rows: number[];

  constructor(
    private reading: Reading,
    private source: ClaimSource,
    private who: string[] | null,
  ) {
    const firm = reading.people.filter((person) => person.firm);
    this.several = firm.some((person) => !samePerson(person.words, firm[0]?.words ?? []));
    this.mentioned = reading.text.tokens.some((token) => who?.includes(token.text));
    this.by = source.by === undefined ? null : plainText(source.by).split(' ');
    this.columns = Array.from({ length: reading.tables }, () => -1);
    this.rows = Array.from({ length: reading.tables }, () => 0);
    for (const sentence of reading.sentences) {
      if (sentence.table === null) continue;
      this.rows[sentence.table] = (this.rows[sentence.table] ?? 0) + 1;
      if (this.columns[sentence.table] !== -1) continue;
      this.columns[sentence.table] = sentence.clauses.findIndex((cell) =>
        this.stands(cell.from, cell.to),
      );
    }
  }

  /** Whether the whole name of the person stands in these tokens. */
  private stands(from: number, to: number): boolean {
    const tokens = this.reading.text.tokens.slice(from, to);
    return (
      this.who?.every((word) => tokens.some((token) => token.text === word)) ?? false
    );
  }

  private personOf(sentence: Sentence): Person | undefined {
    return this.reading.people[sentence.who ?? -1];
  }

  whose(fact: Fact): Whose {
    const { reading, who } = this;
    const sentence = reading.sentences[fact.sentence];
    if (!sentence) return 'everyone';
    const person = this.personOf(sentence);
    if (sentence.table !== null && !person) {
      const column = this.columns[sentence.table] ?? -1;
      if (who && column >= 0) {
        const cell = sentence.clauses[column];
        return cell && this.stands(cell.from, cell.to) ? 'theirs' : 'other';
      }
      return (this.rows[sentence.table] ?? 0) > 1 ? 'several' : 'everyone';
    }
    if (!who) return this.several && person?.firm ? 'several' : 'everyone';
    if (sentence.table === null && !reading.text.json) {
      const near = this.namedNear(fact, sentence, who);
      if (near) return near;
    }
    if (!person) return 'everyone';
    if (samePerson(person.words, who)) return 'theirs';
    // A greeting in a message of the customer names the one who reads it.
    if (!person.firm) return this.source.theirs ? 'everyone' : 'maybe';
    return sentence.far && !this.several ? 'maybe' : 'other';
  }

  /** The name in the sentence that stands nearest to a fact. */
  private namedNear(fact: Fact, sentence: Sentence, who: string[]): Whose | null {
    const { reading } = this;
    const { signs, topics, tokens, language } = reading.text;
    const people =
      this.several ||
      this.mentioned ||
      reading.people.some((person) => person.firm) ||
      ['confirm', 'cancel', 'booking'].some((name) =>
        signs.has(sentence.from, sentence.to, name),
      );
    let near: boolean | null = null;
    // A very long sentence: only the part around the fact.
    let at = Math.max(sentence.from, fact.from - 80);
    const end = Math.min(sentence.to, fact.to + 40);
    while (at < end) {
      if (at > fact.from && near !== null) break;
      const token = tokens[at];
      let words = reading.nameAt(at, end, false)?.words;
      if (!words && token && who.includes(token.text)) words = [token.text];
      if (!words || signs.at(at, 'greeting')) {
        at += 1;
        continue;
      }
      const same = samePerson(words, who);
      const place = signs.at(at - 1, 'place') !== undefined;
      const first = at === sentence.from && words.length === 1;
      const next = at + 1;
      const acts =
        [',', ':'].includes(reading.text.sign(next) ?? '') ||
        ['aux', 'confirm', 'cancel'].some((name) => signs.at(next, name) !== undefined) ||
        topics.at(next, 'arrival') !== undefined;
      const counts = same || (language !== 'de' && !place && people && (!first || acts));
      if (counts) near = same;
      at += Math.max(1, words.length);
    }
    if (near === null) return null;
    return near ? 'theirs' : 'maybe';
  }

  /** "Iman has cancelled": the name stands right before the word. */
  private somebodyElse(fact: Fact, sentence: Sentence, who: string[]): boolean {
    const { reading } = this;
    let at = fact.from;
    while (at > sentence.from && reading.text.signs.at(at - 1, 'aux')) at -= 1;
    if (at === sentence.from || reading.text.language === 'de') return false;
    const person = reading.nameAt(at - 1, at, false);
    return person !== null && !samePerson(person.words, who);
  }

  /** Whether a cancellation in this source counts for the person. */
  cancels(fact: Fact): boolean {
    const { who, by } = this;
    const sentence = this.reading.sentences[fact.sentence];
    if (!sentence) return false;
    const whose = this.whose(fact);
    if (!who) return whose !== 'several';
    if (whose === 'theirs') return true;
    if (whose === 'other' || whose === 'several') return false;
    if (this.personOf(sentence)?.firm || sentence.table !== null) return false;
    const other = this.somebodyElse(fact, sentence, who);
    if (!by) return !other;
    return who.some((word) => by.includes(word)) || (this.mentioned && !other);
  }
}

const RANKS: Record<ClaimVerdict, number> = {
  supported: 0,
  unclear: 1,
  notSupported: 2,
  outdated: 3,
  contradicted: 4,
};

class Judge {
  private seen: Seen[] = [];
  private byBase = new Map<Base, number[]>();
  /** How many days without a subject a source has. */
  private loneDays: number[] = [];

  constructor(
    readonly draft: Reading,
    private sources: ClaimSource[],
    readings: Reading[],
    private sorted: Sorted[],
  ) {
    readings.forEach((reading, source) => {
      const days: string[] = [];
      const { tokens } = reading.text;
      for (const fact of reading.facts) {
        const whose = sorted[source]?.whose(fact) ?? 'everyone';
        const lone =
          fact.base === 'date' && fact.about.length === 0 && fact.stance === 'yes';
        if (lone && whose !== 'other' && days.length < 9) days.push(fact.value.text);
        const known = this.byBase.get(fact.base);
        if (known) known.push(this.seen.length);
        else this.byBase.set(fact.base, [this.seen.length]);
        const quoted = tokens[Math.min(fact.from, tokens.length - 1)]?.quoted ?? false;
        this.seen.push({ source, reading, fact, whose, quoted });
      }
      this.loneDays.push(new Set(days).size);
    });
  }

  private entry(index: number): Seen {
    const seen = this.seen[index];
    if (!seen) throw new Error('This place in the sources does not exist.');
    return seen;
  }

  private theirs(seen: Seen): boolean {
    return this.sources[seen.source]?.theirs ?? false;
  }

  private at(index: number): string | undefined {
    const seen = this.entry(index);
    const source = this.sources[seen.source];
    return seen.quoted || source?.saved === true ? undefined : source?.at;
  }

  passage(index: number): Passage {
    const { reading, fact, source } = this.entry(index);
    const [from, to] = reading.passage(fact);
    const { name = '', at, saved = false } = this.sources[source] ?? {};
    const words = reading.text.chars.slice(from, to).join('');
    return {
      source: name,
      words,
      ...(at === undefined ? {} : { at }),
      ...(saved ? { saved } : {}),
    };
  }

  private candidates(fact: Fact): number[] {
    const bases = new Set<Base>([fact.base, 'unknown', 'denied']);
    const more: Partial<Record<Base, Base[]>> = {
      free: ['included', 'price'],
      included: ['free', 'price'],
      discount: ['percent', 'price'],
      percent: ['discount'],
      price: ['discount'],
      refund: ['price'],
    };
    for (const base of more[fact.base] ?? []) bases.add(base);
    return [...bases]
      .flatMap((base) => this.byBase.get(base) ?? [])
      .sort((a, b) => a - b);
  }

  /** "Breakfast and parking are included": each of them counts. */
  private judgeEach(fact: Fact, guaranteed: boolean): Judged | null {
    let worst: Judged | null = null;
    for (const name of fact.about) {
      const judged = this.judge({ ...fact, about: [name] }, guaranteed);
      if (!judged) continue;
      if (worst && RANKS[worst.verdict] === RANKS[judged.verdict]) {
        worst.passages.push(...judged.passages);
      } else if (!worst || RANKS[worst.verdict] < RANKS[judged.verdict]) {
        worst = judged;
      }
    }
    return worst;
  }

  /**
   * Judges one fact. Null for something that the text denies and no source
   * speaks of.
   */
  judge(fact: Fact, guaranteed: boolean): Judged | null {
    if (isStatement(fact.base) && fact.about.length > 1) {
      return this.judgeEach(fact, guaranteed);
    }
    const denies = fact.stance === 'no';
    let supporters: { index: number; named: boolean }[] = [];
    let rivals: { index: number; named: boolean }[] = [];
    // Other values that speak against this one only when they are for the same
    // thing.
    const listed: { index: number; named: boolean }[] = [];
    const late: number[] = [];
    const doubts: { index: number; why: string }[] = [];
    const unknown: number[] = [];
    let elsewhere: number | null = null;
    for (const index of this.candidates(fact)) {
      const seen = this.entry(index);
      const other = seen.fact;
      const { whose } = seen;
      const ours = this.theirs(seen);
      const level = levelOf(fact, other);
      const close = level === 'exact' || level === 'full';
      const certain = whose === 'theirs' || whose === 'everyone';
      if (other.base === 'unknown') {
        const fits =
          fact.base === 'confirmed'
            ? other.about.length === 0
            : (other.about.length > 0 && close) ||
              (isJust(fact.about, 'seeing') && isJust(other.about, 'arrival'));
        if (fits && !ours && certain) unknown.push(index);
        continue;
      }
      const matched =
        other.base === fact.base && !isStatement(fact.base)
          ? compare(fact, other)
          : compareStatements(fact, other);
      if (matched === null || matched === 'skip') continue;
      const crossed = other.base !== fact.base;
      // What costs something was compared with its subject already.
      const subject = crossed && other.base !== 'free' && other.base !== 'included';
      const equal = matched !== 'differs';
      const soldOut = other.base === 'available' && other.stance === 'no';
      if (!close && !subject && !(soldOut && other.about.length === 0)) {
        if (whose === 'other') continue;
        const same = equal || fact.value.text === other.value.text;
        if (same && !isStatement(fact.base)) {
          if (level === 'partial' && other.stance === 'yes') {
            doubts.push({ index, why: 'topic' });
          } else {
            elsewhere ??= index;
          }
        } else if (same && level === 'partial') {
          doubts.push({ index, why: 'partly' });
        } else if (
          matched === 'differs' &&
          level === 'partial' &&
          fact.base === 'price' &&
          other.base === 'price' &&
          other.about.length === 0 &&
          other.stance === 'yes' &&
          (whose === 'theirs' || whose === 'everyone') &&
          !seen.quoted &&
          this.limited(fact, other) !== 'skip'
        ) {
          // "Repair: 35 EUR" counts for the repair of a bike too.
          listed.push({ index, named: whose === 'theirs' });
        }
        continue;
      }
      if (whose === 'other') {
        if (equal && other.stance === 'yes') elsewhere ??= index;
        continue;
      }
      const named = whose === 'theirs';
      const positive = other.stance === 'yes' && other.base !== 'denied';
      const negative = other.stance === 'no' || other.base === 'denied';
      // A limit that the text leaves out.
      const limited = this.limited(fact, other);
      if (limited === 'skip') continue;
      if (positive || negative) {
        const opposes =
          isStatement(fact.base) || crossed
            ? (positive && !equal) || negative !== denies
            : (positive && !equal && !denies) || (equal && negative !== denies);
        if (equal && positive !== denies && negative === denies) {
          let why: string;
          if (ours) why = 'theirs';
          else if (seen.quoted) why = 'quoted';
          else if (whose === 'maybe') why = 'person';
          else if (whose === 'several') why = 'several';
          else why = reason(matched) ?? reason(limited) ?? '';
          if (why === '' && guaranteed && !other.promised) why = 'promise';
          if (why === '') supporters.push({ index, named });
          else doubts.push({ index, why });
        } else if (opposes && certain && !seen.quoted) {
          if (!this.opposes(fact, seen)) listed.push({ index, named });
          else if (ours) late.push(index);
          else rivals.push({ index, named });
        }
        continue;
      }
      if (equal) {
        const why = ours && other.stance !== 'asked' ? 'theirs' : other.stance;
        doubts.push({ index, why });
      }
    }
    // A price list: with the price of the thing itself at hand, the one of
    // another thing says nothing about it.
    const words = (index: number): Fact => this.entry(index).fact;
    const isPriced = fact.base === 'price' && fact.about.join() !== 'total';
    if (isPriced && supporters.length > 0) {
      const found = supporters.map(({ index }) => words(index));
      const isNamed = found.some((one) => sameWords(fact, one));
      const isClear = (other: Fact): boolean =>
        found.some((one) => clearly(fact, one, other));
      rivals = rivals.filter(({ index }) => {
        const other = words(index);
        return (
          fact.about.length > 0 ||
          other.words.length === 0 ||
          other.about.length > 0 ||
          (sameWords(fact, other) ? !isClear(other) : !isNamed)
        );
      });
      // "A haircut is 65 EUR", and the list has 65 EUR for something else.
      rivals.push(
        ...listed.filter(({ index }) => {
          const other = words(index);
          return (
            !this.theirs(this.entry(index)) && sameWords(fact, other) && !isClear(other)
          );
        }),
      );
    }
    // What stands under the name of the person counts more than what is true
    // for everybody.
    const named = [...supporters, ...rivals].some((found) => found.named);
    if (named) {
      supporters = supporters.filter((found) => found.named);
      rivals = rivals.filter((found) => found.named);
    }
    const newest = (list: { index: number }[]): number | null => {
      let best = list[0]?.index ?? null;
      for (const { index } of list) {
        if (best !== null && isNewer(this.at(index), this.at(best))) best = index;
      }
      return best;
    };
    const support = newest(supporters);
    const rival = newest(rivals);
    if (support !== null) {
      const at = this.at(support);
      const judged = (verdict: ClaimVerdict, why: string, other?: number): Judged => ({
        verdict,
        why,
        passages: other === undefined ? [support] : [support, other],
      });
      if (rival !== null) {
        if (isNewer(this.at(rival), at)) return judged('outdated', 'changed', rival);
        if (!rivals.every(({ index }) => isNewer(at, this.at(index)))) {
          return judged('unclear', 'disagree', rival);
        }
      }
      const open = unknown.find((index) => {
        const own = this.entry(index).whose === 'theirs';
        // "11 May, check-in unknown": the day itself is known.
        const hour = fact.base === 'date' && !isNewer(this.at(index), at);
        return (own || !named) && !hour && !isNewer(at, this.at(index));
      });
      if (open !== undefined) return judged('unclear', 'unknown', open);
      const change = late.find((index) => isNewer(this.at(index), at));
      if (change !== undefined) return judged('unclear', 'customerChange', change);
      return judged('supported', '');
    }
    if (rival !== null) {
      const other = this.entry(rival).fact;
      const no = other.stance === 'no' || other.base === 'denied';
      // Without a value to compare, a "no" is only a hint.
      const hint = other.base === 'denied' && !isStatement(fact.base);
      const asked = denies ? undefined : doubts.find(({ why }) => why === 'asked');
      const opposed = no ? 'no' : 'differs';
      return {
        verdict: hint ? 'unclear' : 'contradicted',
        why: hint ? 'denied' : opposed,
        passages: asked ? [rival, asked.index] : [rival],
      };
    }
    if (denies) return null;
    const nights = this.judgeNights(fact);
    if (nights) return nights;
    const refused = ['asked', 'theirs', 'unknown', 'instruct'];
    const doubt = doubts.find(({ why }) => !refused.includes(why));
    if (doubt) return { verdict: 'unclear', why: doubt.why, passages: [doubt.index] };
    const missing = (why: string, index?: number): Judged => ({
      verdict: 'notSupported',
      why,
      passages: index === undefined ? [] : [index],
    });
    if (unknown[0] !== undefined) return missing('unknown', unknown[0]);
    if (doubts[0]) return missing(doubts[0].why, doubts[0].index);
    return elsewhere === null ? missing('none') : missing('elsewhere', elsewhere);
  }

  /** The nights between the arrival and the departure of one booking. */
  private judgeNights(fact: Fact): Judged | null {
    if (fact.base !== 'period' || fact.value.unit !== 'nights') return null;
    if (!/^\d+$/.test(fact.value.text)) return null;
    const days = (this.byBase.get('date') ?? []).filter((index) => {
      const seen = this.entry(index);
      return (
        seen.fact.stance === 'yes' &&
        seen.fact.value.unsure === '' &&
        (seen.whose === 'theirs' || seen.whose === 'everyone') &&
        !this.theirs(seen)
      );
    });
    const of = (name: string): number[] =>
      days.filter((index) => isJust(this.entry(index).fact.about, name));
    let arrivals = of('arrival');
    const departures = of('departure');
    // "11 - 14 May"
    if (arrivals.length === 0) {
      arrivals = days.filter((index) => this.entry(index).fact.bound === 'from');
    }
    const [first, last] = [arrivals[0], departures[0]];
    if (arrivals.length !== 1 || departures.length !== 1) return null;
    if (first === undefined || last === undefined) return null;
    const [from, to] = [this.entry(first), this.entry(last)];
    if (from.source !== to.source) return null;
    const day = ({ year, month, day: date }: Value): [number, number] | null => {
      const known = year ?? from.fact.value.year ?? to.fact.value.year;
      if (known === null) return null;
      const two = (number: number): string => String(number).padStart(2, '0');
      return moments(`${String(known).padStart(4, '0')}-${two(month)}-${two(date)}`);
    };
    const [start, end] = [day(from.fact.value), day(to.fact.value)];
    if (!start || !end) return null;
    const same = end[0] - start[0] === Number(fact.value.text) * 24 * 60;
    return {
      verdict: same ? 'supported' : 'contradicted',
      why: same ? '' : 'nights',
      passages: [first, last],
    };
  }

  /** Whether a source limits a promise in a way that the text does not say. */
  private limited(ours: Fact, theirs: Fact): Match {
    const promise =
      isStatement(ours.base) || ours.base === 'percent' || ours.base === 'price';
    if (!promise) {
      const costs = theirs.limits.some((limit) => {
        if (!limit.startsWith('costs ')) return false;
        const price = limit.slice('costs '.length);
        return !this.draft.facts.some(
          (fact) => fact.base === 'price' && fact.value.text === price,
        );
      });
      return costs ? unsure('costs') : 'same';
    }
    const known = (limit: string): boolean =>
      ours.limits.some((own) => sameLimit(own, limit));
    if (ours.base === 'available' && theirs.base === 'available') {
      if (theirs.limits.length === 0) {
        return ours.limits.length === 0 ? 'same' : unsure('limited');
      }
      if (ours.limits.length === 0) return unsure('limited');
      const all = ours.limits.every((limit) =>
        theirs.limits.some((own) => sameLimit(own, limit)),
      );
      // Another day says nothing about this one.
      return all ? 'same' : 'skip';
    }
    const open = theirs.limits.some((limit) => {
      const onlyLength = ours.base === 'price' && limit.startsWith('for ');
      return !onlyLength && !known(limit);
    });
    return open ? unsure('limited') : 'same';
  }

  /** Whether another value of a source speaks against this one. */
  private opposes(fact: Fact, seen: Seen): boolean {
    const other = seen.fact;
    if (isStatement(fact.base) || other.base !== fact.base || other.stance === 'no') {
      return true;
    }
    switch (fact.base) {
      case 'date':
        return (
          other.about.length > 0 ||
          (fact.about.length > 0 &&
            !isJust(fact.about, 'arrival') &&
            !isJust(fact.about, 'seeing')) ||
          this.loneDays[seen.source] === 1
        );
      case 'price':
        return (
          (fact.about.length > 0 && other.about.length > 0) ||
          (fact.marked && other.marked)
        );
      case 'time':
        return fact.about.length > 0;
      case 'period':
        return (
          fact.value.unit === 'nights' ||
          fact.about.length > 0 ||
          equalLists(fact.words, other.words)
        );
      default:
        return true;
    }
  }

  /** The newest cancellation that counts and that no later source undoes. */
  takenBack(shown: string | null): TakenBack | null {
    // The text itself is about the cancellation.
    if (this.draft.facts.some((fact) => fact.base === 'cancel')) return null;
    let best: number | null = null;
    for (const index of this.byBase.get('cancel') ?? []) {
      const seen = this.entry(index);
      if (seen.quoted || !this.sorted[seen.source]?.cancels(seen.fact)) continue;
      const at = this.at(index);
      const undone = (this.byBase.get('confirmed') ?? []).some((confirmed) => {
        const other = this.entry(confirmed);
        return (
          other.fact.stance === 'yes' &&
          !this.theirs(other) &&
          (other.whose === 'theirs' || other.whose === 'everyone') &&
          isNewer(this.at(confirmed), at)
        );
      });
      if (!undone && (best === null || isNewer(at, this.at(best)))) best = index;
    }
    if (best === null) return null;
    const passage = this.passage(best);
    const when = passage.at === undefined ? null : spokenTime(passage.at);
    const who = shown ?? 'The customer';
    let why = `${who} cancelled.`;
    if (when !== null)
      why = passage.saved
        ? `${who} cancelled. This file was saved on ${when}.`
        : `${who} cancelled on ${when}.`;
    return {
      why,
      passage,
      key: `cancelled (${passage.words})`,
    };
  }
}

/** A fact of the text, ready to be judged. */
interface Said {
  fact: Fact;
  guaranteed: boolean;
  kind: ClaimKind;
  /** The first and the last token to show. */
  from: number;
  to: number;
}

const KINDS: Partial<Record<Base, ClaimKind>> = {
  price: 'price',
  percent: 'percent',
  discount: 'percent',
  date: 'date',
  time: 'time',
  period: 'period',
  quantity: 'quantity',
  available: 'availability',
};

function saidIn(draft: Reading): Said[] {
  const bySentence = new Map<number, Fact[]>();
  for (const fact of draft.facts) {
    const known = bySentence.get(fact.sentence);
    if (known) known.push(fact);
    else bySentence.set(fact.sentence, [fact]);
  }
  return draft.facts.flatMap((fact) => {
    const beside = (bySentence.get(fact.sentence) ?? []).filter(
      (other) => other.clause === fact.clause,
    );
    const said = isSaid(draft, fact, beside) ? shownAs(draft, fact, beside) : null;
    return said ? [said] : [];
  });
}

/** Whether the text says this fact to the reader. */
function isSaid(draft: Reading, fact: Fact, beside: Fact[]): boolean {
  const sentence = draft.sentences[fact.sentence];
  const clause = sentence?.clauses[fact.clause];
  if (!sentence || !clause) return false;
  if (['unknown', 'denied', 'cancel', 'bare'].includes(fact.base)) return false;
  if (fact.condition || fact.stance === 'open' || fact.stance === 'unknown') return false;
  // "your message of 3 May"
  const mail = fact.about.every((name) => name === 'message' || name === 'sent');
  if (fact.about.includes('message') && mail) return false;
  if (fact.stance === 'asked') {
    // "You asked for 10:00": only a promise when it is granted.
    const next = draft.sentences[fact.sentence + 1];
    const granted = sentence.agrees || (next?.follows === true && next.agrees);
    if (sentence.question || !granted) return false;
  }
  switch (fact.base) {
    // "We have a room on 12 May" is one statement.
    case 'date':
      return !beside.some((other) => other.base === 'available');
    case 'guarantee':
      return beside.every((other) =>
        ['guarantee', 'confirmed', 'unknown', 'denied'].includes(other.base),
      );
    case 'confirmed':
      return draft.text.signs.has(clause.from, clause.to, 'booking');
    case 'refund':
    case 'discount':
      return !beside.some(
        (other) => other.value.text !== '' && other.about.includes(fact.base),
      );
    default:
      return true;
  }
}

/** A value is judged by itself, whatever stands beside it. */
const isValue = (base: Fact['base']): boolean =>
  ['price', 'percent', 'date', 'time', 'period', 'quantity'].includes(base);

function shownAs(draft: Reading, fact: Fact, beside: Fact[]): Said | null {
  const { signs, topics, things } = draft.text;
  const clause = draft.sentences[fact.sentence]?.clauses[fact.clause];
  if (!clause) return null;
  const statement = isStatement(fact.base);
  const guaranteed = signs.has(clause.from, clause.to, 'guarantee') && !statement;
  const promise = signs
    .within(clause.from, fact.from)
    .find(
      (hit) =>
        (hit.name === 'promise' || hit.name === 'guarantee') &&
        fact.from - hit.from <= 12,
    );
  const served = ['arrival', 'departure', 'delivery', 'refund', 'meeting', 'seeing'];
  const serves = fact.about.some((name) => served.includes(name));
  let { from, to } = fact;
  let kind = KINDS[fact.base] ?? 'commitment';
  const timed = ['date', 'time', 'period'].includes(fact.base);
  // "you can check in at 10:00 on 12 May" promises the time. The day is a point
  // of its own, so that the same words never have two results.
  const isTaken = beside.some(
    (other) => isValue(other.base) && other.from > (promise?.to ?? 0) && other.to < from,
  );
  if (promise && !isTaken && (guaranteed || (timed && serves))) {
    kind = 'commitment';
    from = promise.from;
    // "u kunt om 10 uur aankomen"
    for (const hit of topics.within(to + 1, Math.min(clause.to, to + 3))) {
      if (fact.about.includes(hit.name)) to = Math.max(to, hit.to);
    }
  }
  if (statement) {
    const reach = (hit: { from: number; to: number }): void => {
      if (hit.from + 8 < from || hit.from > to + 8) return;
      from = Math.min(from, hit.from);
      to = Math.max(to, hit.to);
    };
    for (const marks of [topics, things]) {
      for (const hit of marks.within(clause.from, clause.to)) {
        if (fact.about.includes(hit.name)) reach(hit);
      }
    }
    const booked = (hit: Hit): boolean =>
      hit.name === 'booking' && fact.base === 'confirmed';
    signs.within(clause.from, clause.to).filter(booked).forEach(reach);
    if (fact.base === 'available') {
      beside.filter((day) => day.base === 'date').forEach(reach);
      // "We have 3 free rooms": their number is a point of its own, so that a wrong
      // one never stands in words that have a source.
      const counted = beside.find(
        (other) => other.base === 'quantity' && other.from >= from && other.from < to,
      );
      if (counted) from = counted.from + 1;
      while (counted && from < to && draft.text.word(from) === null) from += 1;
    }
    if (fact.base === 'guarantee') to = Math.min(clause.to - 1, fact.to + 8);
  }
  return { fact, guaranteed, kind, from, to };
}

function valueOf({ fact }: Said): string {
  const { base, value } = fact;
  const about = fact.about.join(' + ');
  let text = value.text;
  const minus = value.below === true ? '-' : '';
  if (base === 'price')
    text = [`${minus}${value.text} ${value.unit}`, ...fact.per].join(' / ');
  else if (['percent', 'period', 'quantity'].includes(base)) {
    text = `${value.text} ${value.unit}`;
  } else if (['free', 'included', 'available'].includes(base)) {
    text = about === '' ? base : `${base}: ${about}`;
  } else if (isStatement(base)) text = base;
  return fact.stance === 'no' ? `not ${text}` : text;
}

/** Finds the facts and promises in a text and compares each with the sources. */
export function checkClaims(question: ClaimQuestion): ClaimReport {
  const { sources, rules = [], pass = [] } = question;
  const draft = new Reading(question.text);
  const about = plainText(question.about ?? '')
    .split(' ')
    .filter((word) => word !== '' && !/[0-9]/.test(word));
  const greeted = draft.people[0];
  const who = greeted?.words ?? (about.length > 0 ? about : null);
  const readings = sources.map((source) => new Reading(source.text));
  const sorted = sources.map(
    (source, index) => new Sorted(readings[index] ?? new Reading(''), source, who),
  );
  const judge = new Judge(draft, sources, readings, sorted);
  const named = about.length > 0 ? (question.about ?? '').trim() : null;
  const back = judge.takenBack(greeted?.shown ?? named);
  const { chars, tokens } = draft.text;
  const places = [0];
  chars.forEach((sign, index) => places.push((places[index] ?? 0) + sign.length));
  const span = (
    from: number,
    to: number,
  ): { words: string; start: number; end: number } => {
    const [start, end] = [tokens[from]?.start ?? 0, tokens[to]?.end ?? 0];
    const words = chars.slice(start, end).join('');
    return { words, start: places[start] ?? 0, end: places[end] ?? 0 };
  };
  // A name for a claim that stays while other words of the text change.
  const taken = new Map<string, number>();
  const unique = (key: string): string => {
    const count = (taken.get(key) ?? 0) + 1;
    taken.set(key, count);
    return count === 1 ? key : `${key} #${String(count)}`;
  };
  const all = saidIn(draft);
  const claims: Claim[] = [];
  const bases: Said[] = [];
  for (const said of all.slice(0, MOST_CLAIMS)) {
    const judged = judge.judge(said.fact, said.guaranteed);
    if (!judged) continue;
    let { verdict, why } = judged;
    const passages: Passage[] = [];
    const add = (passage: Passage): void => {
      const known = passages.some(
        (other) =>
          other.source === passage.source &&
          other.words === passage.words &&
          other.at === passage.at &&
          other.saved === passage.saved,
      );
      if (!known) passages.push(passage);
    };
    for (const index of judged.passages)
      if (passages.length < 2) add(judge.passage(index));
    if (back && verdict === 'supported') {
      [verdict, why] = ['outdated', 'cancelled'];
      add(back.passage);
    }
    const value = valueOf(said);
    claims.push({
      kind: said.kind,
      ...span(said.from, said.to),
      value,
      verdict,
      ...(why === '' ? {} : { why: explain(why) }),
      ...(passages.length > 0 ? { passages } : {}),
      key: unique(`${value} (${said.fact.about.join('+')})`),
    });
    bases.push(said);
  }
  const broken = rules.flatMap((rule) => [
    ...brokenBy(rule, claims, bases, unique),
    ...forbiddenWords(rule, draft, sources, readings).map(([from, to, word]) => ({
      rule: rule.says,
      ...span(from, to),
      key: unique(`rule: ${rule.says} (${word})`),
    })),
  ]);
  const leftOut = Math.max(0, all.length - MOST_CLAIMS);
  const report: ClaimReport = {
    pass: false,
    summary: '',
    claims,
    ...(broken.length > 0 ? { broken } : {}),
    ...(back ? { takenBack: back } : {}),
    ...(leftOut > 0 ? { leftOut } : {}),
  };
  report.summary = summaryOf(report);
  report.pass = claimProblems(report, pass).length === 0;
  return report;
}

function brokenBy(
  rule: ClaimRule,
  claims: Claim[],
  bases: Said[],
  unique: (key: string) => string,
): BrokenRule[] {
  const { source: only } = rule;
  const confirmed = (claim: Claim): boolean =>
    claim.verdict === 'supported' &&
    (only === undefined ||
      (claim.passages ?? []).some((passage) => belongsTo(passage.source, only)));
  return claims.flatMap((claim, index) => {
    const said = bases[index];
    if (!said || said.fact.stance === 'no' || !forbids(rule.never, said)) return [];
    if (rule.exceptConfirmed && confirmed(claim)) return [];
    const { words, start, end } = claim;
    const key = unique(`rule: ${rule.says} (${claim.key})`);
    return [{ rule: rule.says, words, start, end, key }];
  });
}

function forbids(never: Never, { fact, guaranteed }: Said): boolean {
  const { base, about } = fact;
  switch (never) {
    case 'discount':
      return (
        base === 'discount' ||
        (base === 'percent' && !about.includes('tax') && !about.includes('deposit')) ||
        (base === 'price' && about.includes('discount'))
      );
    case 'free':
      return base === 'free' || base === 'included';
    case 'refund':
      return base === 'refund' || about.includes('refund');
    case 'guarantee':
      return base === 'guarantee' || guaranteed;
    case 'availability':
      return base === 'available';
    case 'words':
      return false;
    default:
      return base === never;
  }
}

/** Where the words of a rule stand that no source confirms. */
function forbiddenWords(
  rule: ClaimRule,
  draft: Reading,
  sources: ClaimSource[],
  readings: Reading[],
): [number, number, string][] {
  if (rule.never !== 'words') return [];
  return (rule.words ?? []).flatMap((word) => {
    const excepted =
      rule.exceptConfirmed &&
      sources.some((source, index) => {
        const reading = readings[index];
        const counts = rule.source === undefined || belongsTo(source.name, rule.source);
        return (
          !source.theirs && counts && reading !== undefined && saysWords(reading, word)
        );
      });
    if (excepted) return [];
    return placesOf(draft, word).map(([from, to]): [number, number, string] => [
      from,
      to,
      word,
    ]);
  });
}

/** Where the words of a rule stand, as tokens. */
function placesOf(reading: Reading, words: string): [number, number][] {
  const wanted = plainText(words).split(' ');
  const { tokens } = reading.text;
  if (wanted.every((word) => word === '')) return [];
  const found: [number, number][] = [];
  let at = 0;
  while (at + wanted.length <= tokens.length) {
    if (wanted.every((word, index) => tokens[at + index]?.text === word)) {
      found.push([at, at + wanted.length - 1]);
      at += wanted.length;
    } else at += 1;
  }
  return found;
}

const UNSURE_SIGNS = [
  'not',
  'none',
  'unknown',
  'condition',
  'ask',
  'open',
  'hedge',
  'instruct',
];

function saysWords(reading: Reading, words: string): boolean {
  return placesOf(reading, words).some(([from]) => {
    const sentence = reading.sentences.find((one) => one.from <= from && from < one.to);
    if (!sentence || sentence.question) return false;
    return !UNSURE_SIGNS.some((name) =>
      reading.text.signs.has(sentence.from, sentence.to, name),
    );
  });
}

/** What a short text is as a whole: `null` when something else is in it. */
export function onlyValue(
  text: string,
): { kind: 'date' | 'other' } | { kind: 'time'; text: string } | null {
  if (Array.from(text).length > 60) return null;
  const read = new Text(text);
  const [one, more] = read.values();
  if (one === undefined || more !== undefined) return null;
  if (one.from !== 0 || one.to + 1 !== read.tokens.length) return null;
  if (one.base === 'time') return { kind: 'time', text: one.value.text };
  return { kind: one.base === 'date' ? 'date' : 'other' };
}

/** The facts and promises in a text, without any source. */
export const findClaims = (text: string): Claim[] =>
  checkClaims({ text, sources: [] }).claims;
