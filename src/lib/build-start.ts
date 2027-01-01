import { clockText, DAY_NAMES, daysText } from './schedule-text';
import { WEEKDAYS, type WeekdayDto } from './schedule-times';
import type { Rhythm } from './repeated-work';

/**
 * What makes a new workflow start. The AI that drafts the steps makes no
 * schedule, so Orchevia reads it from the words of the person, shows it, and
 * opens the filled-in automation after the draft. No AI is asked for this.
 */
export type BuildStart =
  | { kind: 'hand' }
  | { kind: 'times'; rhythm: Rhythm }
  | { kind: 'mail' }
  | { kind: 'files' };

const WORKDAYS: WeekdayDto[] = ['mon', 'tue', 'wed', 'thu', 'fri'];
export const MORNING = 8;
const AFTERNOON = 14;
const EVENING = 18;

/** Words of English, French, Dutch, German and Spanish. */
const DAY_WORDS: Readonly<Record<WeekdayDto, string>> = {
  mon: 'mondays?|lundis?|maandag|montag|lunes',
  tue: 'tuesdays?|mardis?|dinsdag|dienstag|martes',
  wed: 'wednesdays?|mercredis?|woensdag|mittwoch|mi[eé]rcoles',
  thu: 'thursdays?|jeudis?|donderdag|donnerstag|jueves',
  fri: 'fridays?|vendredis?|vrijdag|freitag|viernes',
  sat: 'saturdays?|samedis?|zaterdag|samstag|sonnabend|s[aá]bados?',
  sun: 'sundays?|dimanches?|zondag|sonntag|domingos?',
};
const DAY = Object.values(DAY_WORDS).join('|');
const EVERY =
  'every|each|chaque|tous les|toutes les|elke|iedere|elk|ieder|jeden|jede|jedes|cada|todos los|todas las';
const WORKDAY =
  'weekdays?|work(?:ing)? ?days?|business days?|jours? ouvrables?|jours? ouvr[eé]s?|jours? de semaine|werkdag|weekdag|werktag|wochentag|arbeitstag|d[ií]as? laborables?|d[ií]as? h[aá]bil(?:es)?';
const DAY_MORNING = 'mornings?|matins?|matin[eé]es?|ochtend|morgen|ma[nñ]anas?';
const DAY_AFTERNOON = 'afternoons?|apr[eè]s-midis?|middag|namiddag|nachmittag';
const DAY_EVENING =
  'evenings?|nights?|soirs?|soir[eé]es?|avond|abend|nacht|tardes?|noches?';
const ANY_DAY = 'days?|jours?|dag|tag|d[ií]as?';
const WEEK = 'weeks?|semaines?|week|woche|semanas?';

/** "for every day of the trip" says for what, not when. */
const FOR = '(?:for|per|of|in|pour|par|de|voor|van|für|pro|para|por) $';

const EDGE = '(?=$|[^\\p{L}])';
const when = new RegExp(
  `(^|[^\\p{L}])(?:(?:${EVERY}) (?:(${WORKDAY})|(${DAY_MORNING})|(${DAY_AFTERNOON})|(${DAY_EVENING})|(${ANY_DAY})|(${WEEK})|((?:${DAY})(?: ?(?:,|and|et|en|und|y|&) ?(?:(?:${EVERY}|les|los) )?(?:${DAY}))*(?: ?, ?(?:and|et|en|und|y) (?:${DAY}))?)(?: (?:(${DAY_MORNING})|(${DAY_AFTERNOON})|(${DAY_EVENING})))?)|on ((?:mon|tues|wednes|thurs|fri|satur|sun)days)|((?:mon|diens|donners|frei|sams|sonn)tags|mittwochs)|los (lunes|martes|mi[eé]rcoles|jueves|viernes|s[aá]bados|domingos))${EDGE}`,
  'iu',
);

/** "at 8", "um 8:30 Uhr", "à 8h30", "om 17 uur", "a las 9", "at 5 pm". */
const time = new RegExp(
  '(?:^|[^\\p{L}])(?:at|around|à|vers|om|rond|um|gegen|a las|a la|sobre las) ' +
    '(\\d\\d?)(?:(?:[:.]| ?h ?| ?uhr )(\\d\\d))? ?(a\\.?m\\.?|p\\.?m\\.?|uhr|uur|heures?|h)?' +
    '(?= ?(?:$|[,.;:!?)\\n]))',
  'iu',
);
/** In the middle of a sentence a bare number can be anything: "look at 3 shops". */
const clearTime = new RegExp(
  '(?:^|[^\\p{L}])(?:at|around|à|vers|om|rond|um|gegen|a las|a la|sobre las) ' +
    '(\\d\\d?)(?:(?:[:.]| ?h ?| ?uhr )(\\d\\d)(?: ?(a\\.?m\\.?|p\\.?m\\.?))?| ?(a\\.?m\\.?|p\\.?m\\.?|uhr|uur|heures?|h))' +
    '(?=$|[^\\p{L}\\d])',
  'iu',
);

const WHEN =
  'when|whenever|as soon as|each time|every time|quand|lorsque|dès que|chaque fois|wanneer|zodra|telkens als|als|wenn|sobald|cuando|cada vez que|en cuanto';
const EACH_NEW =
  '(?:for )?(?:every|each) new|(?:pour |à )chaque nouve(?:au|l|lle)|(?:bij|voor) (?:elke|elk|iedere|ieder) nieuwe?|(?:bei jeder|bei jedem|für jede|für jedes|für jeden) neuen?s?|(?:con|por|para) cada nuev[oa]';
const MAIL = 'e-?mails?|mails?|mailtje|courriels?|correos?(?: electrónicos?)?';
const FILE =
  'files?|documents?|pdfs?|invoices?|receipts?|scans?|photos?|pictures?|fichiers?|factures?|reçus?|bestand(?:en)?|documenten|facturen|factuur|bonnen|datei(?:en)?|dokumente?|rechnung(?:en)?|belege?|fotos?|archivos?|documentos?|facturas?|recibos?';
const ARRIVES =
  'arriv[\\p{L}]*|comes?|lands?|gets?|receiv[\\p{L}]*|appears?|reçoi[\\p{L}]*|tombe|binnenkom[\\p{L}]*|binnen|aankom[\\p{L}]*|krijg[\\p{L}]*|ontvang[\\p{L}]*|komt|kommt|ankomm[\\p{L}]*|eintr[\\p{L}]*|eingeht|landet|bekomm[\\p{L}]*|erhalt[\\p{L}]*|llega[\\p{L}]*|llegue[\\p{L}]*|recib[\\p{L}]*|entr[ea][\\p{L}]*|aparece';
const word = (words: string): RegExp =>
  new RegExp(`(?:^|[^\\p{L}])(?:${words})${EDGE}`, 'iu');
const isMail = word(MAIL);
const isFile = word(FILE);
const arrives = word(ARRIVES);
const event = new RegExp(
  `(?:^|[^\\p{L}])(?:(${WHEN})${EDGE}|lorsqu'|dès qu'|(${EACH_NEW}) )`,
  'giu',
);

const daysOf = (names: string): WeekdayDto[] =>
  WEEKDAYS.filter((day) =>
    new RegExp(`(?:^|[^\\p{L}])(?:${DAY_WORDS[day]})s?${EDGE}`, 'iu').test(names),
  );

function timeIn(text: string): { hour: number; minute: number } | null {
  const clear = clearTime.exec(text);
  const found = clear ?? time.exec(text);
  if (found === null) return null;
  const half = (clear ? (found[3] ?? found[4]) : found[3])?.toLowerCase().charAt(0);
  const spoken = Number(found[1]);
  const minute = Number(found[2] ?? 0);
  const hour =
    half === 'p' && spoken < 12
      ? spoken + 12
      : half === 'a' && spoken === 12
        ? 0
        : spoken;
  return hour > 23 || minute > 59 ? null : { hour, minute };
}

function timesIn(text: string): { at: number; rhythm: Rhythm } | null {
  const found = when.exec(text);
  if (found === null) return null;
  const at = found.index + (found[1]?.length ?? 0);
  if (new RegExp(`(?:^|[^\\p{L}])${FOR}`, 'iu').test(text.slice(0, at))) return null;
  const [, , workday, morning, afternoon, evening, day, week, names] = found;
  const named = names ?? found[12] ?? found[13] ?? found[14];
  const days =
    named !== undefined
      ? daysOf(named)
      : workday !== undefined
        ? WORKDAYS
        : week !== undefined
          ? (['mon'] as WeekdayDto[])
          : [morning, afternoon, evening, day].some((part) => part !== undefined)
            ? [...WEEKDAYS]
            : [];
  if (days.length === 0) return null;
  // The time stands near the day, in the same line.
  const [line = ''] = text.slice(at, at + 90).split('\n');
  const usual =
    (evening ?? found[11]) !== undefined
      ? EVENING
      : (afternoon ?? found[10]) !== undefined
        ? AFTERNOON
        : MORNING;
  return { at, rhythm: { days, ...(timeIn(line) ?? { hour: usual, minute: 0 }) } };
}

function eventIn(text: string): { at: number; kind: 'mail' | 'files' } | null {
  for (const found of text.matchAll(event)) {
    const at = found.index;
    const [clause = ''] = text
      .slice(at + found[0].length, at + found[0].length + 90)
      .split(/[,.;:!?\n]/u);
    // "for every new mail" needs no "arrives".
    if (found[2] === undefined && !arrives.test(clause)) continue;
    const near = found[2] === undefined ? clause : clause.split(' ', 3).join(' ');
    if (isMail.test(near)) return { at, kind: 'mail' };
    if (isFile.test(near)) return { at, kind: 'files' };
  }
  return null;
}

/** When the person wants it to start, as far as the words say it. */
export function startInText(words: string): BuildStart {
  const text = words
    .normalize('NFC')
    .replace(/[’‘]/gu, "'")
    .replace(/[ \t\u00a0]+/gu, ' ');
  const times = timesIn(text);
  const happens = eventIn(text);
  if (times !== null && (happens === null || times.at < happens.at))
    return { kind: 'times', rhythm: times.rhythm };
  return happens === null ? { kind: 'hand' } : { kind: happens.kind };
}

/** The starts that a person can choose, besides the one in the text. */
export const USUAL_STARTS: Readonly<Record<string, BuildStart>> = {
  hand: { kind: 'hand' },
  daily: { kind: 'times', rhythm: { days: [...WEEKDAYS], hour: MORNING, minute: 0 } },
  workdays: { kind: 'times', rhythm: { days: WORKDAYS, hour: MORNING, minute: 0 } },
  weekly: { kind: 'times', rhythm: { days: ['mon'], hour: MORNING, minute: 0 } },
  mail: { kind: 'mail' },
  files: { kind: 'files' },
};

/** The key of a start in `USUAL_STARTS`, or undefined for another day or time. */
export const usualStart = (start: BuildStart): string | undefined =>
  Object.entries(USUAL_STARTS).find(
    ([, one]) => JSON.stringify(one) === JSON.stringify(start),
  )?.[0];

/** "every Monday at 8:00 AM", "when a mail arrives". */
export function startText(start: BuildStart): string {
  switch (start.kind) {
    case 'hand':
      return 'when you press Run';
    case 'mail':
      return 'when a mail arrives';
    case 'files':
      return 'when a file arrives';
    case 'times':
      return `${daysText(start.rhythm.days)} at ${clockText(start.rhythm)}`;
  }
}

/**
 * What the AI that drafts has to know about the start, in English like the
 * rest of its instructions. Empty when a person starts it.
 */
export function startForDraft(start: BuildStart): string {
  const alone =
    'Nobody is there at the start: give every other input a usual answer, or leave it out. Orchevia sets up the start itself after the draft, so add no step that waits for it, looks for it or plans it.';
  switch (start.kind) {
    case 'hand':
      return '';
    case 'times': {
      const { days, hour, minute } = start.rhythm;
      const at = `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`;
      const on =
        days.length === 7
          ? 'every day'
          : `every ${days.map((d) => DAY_NAMES[d]).join(', ')}`;
      return `How it starts: by itself, ${on} at ${at}. ${alone.replace('every other input', 'every input')}`;
    }
    case 'mail':
      return `How it starts: by itself, when a new mail arrives. Declare the required text inputs mailFrom, mailSubject and mailText and work with that one mail: they are filled in at the start. ${alone}`;
    case 'files':
      return `How it starts: by itself, when a new file arrives in a folder. Declare the required input filePath, the full path of that one file, and work with that file: it is filled in at the start. ${alone}`;
  }
}
