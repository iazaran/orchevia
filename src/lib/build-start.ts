import { offersMessages } from './business-apps';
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
  | { kind: 'message' }
  | { kind: 'files' };

const WORKDAYS: WeekdayDto[] = ['mon', 'tue', 'wed', 'thu', 'fri'];
export const MORNING = 8;
const AFTERNOON = 14;
const EVENING = 18;

/** Words of English, French, Dutch, German and Spanish. */
const DAY_WORDS: Readonly<Record<WeekdayDto, string>> = {
  mon: 'mondays?|lundis?|maandag(?:en)?|montags?|lunes',
  tue: 'tuesdays?|mardis?|dinsdag(?:en)?|dienstags?|martes',
  wed: 'wednesdays?|mercredis?|woensdag(?:en)?|mittwochs?|mi[eé]rcoles',
  thu: 'thursdays?|jeudis?|donderdag(?:en)?|donnerstags?|jueves',
  fri: 'fridays?|vendredis?|vrijdag(?:en)?|freitags?|viernes',
  sat: 'saturdays?|samedis?|zaterdag(?:en)?|samstags?|sonnabends?|s[aá]bados?',
  sun: 'sundays?|dimanches?|zondag(?:en)?|sonntags?|domingos?',
};
const DAY = Object.values(DAY_WORDS).join('|');
/** Names that mean each week without "every": "on Mondays", "montags", "los lunes". */
const EACH_DAY =
  'on (?:mon|tues|wednes|thurs|fri|satur|sun)days|(?:mon|diens|donners|frei|sams|sonn)tags|mittwochs|sonnabends|op (?:maan|dins|woens|donder|vrij|zater|zon)dagen|les (?:lundis|mardis|mercredis|jeudis|vendredis|samedis|dimanches)|los (?:lunes|martes|mi[eé]rcoles|jueves|viernes|s[aá]bados|domingos)';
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
/** "Monday, Wednesday and every Friday", after the first name. */
const MORE_DAYS = `(?: ?(?:,|and|et|en|und|y|&) ?(?:(?:and|et|en|und|y) )?(?:(?:${EVERY}|les|los|on|op) )?(?:${DAY})${EDGE})*`;
/** "Monday to Friday". */
const TO_DAY = ' ?(?:to|till|until|through|bis|au|tot en met|t/m|tot|a|-|–) ?';
const when = new RegExp(
  `(^|[^\\p{L}])(?:(?:${EVERY}) (?:(${WORKDAY})|(${DAY_MORNING})|(${DAY_AFTERNOON})|(${DAY_EVENING})|(${ANY_DAY})|(${WEEK})|((?:${DAY})(?:${TO_DAY}(?:${DAY})|${MORE_DAYS})))|((?:${EACH_DAY})${MORE_DAYS}))${EDGE}`,
  'iu',
);

/** "every Friday afternoon", "todos los viernes por la tarde". */
const partOfDay = new RegExp(
  `^ (?:(?:in|on|por|en|am|le|dans|de) )?(?:(?:the|la|der|den) |l')?(?:(${DAY_MORNING})|(${DAY_AFTERNOON})|(${DAY_EVENING}))${EDGE}`,
  'iu',
);
/** "vrijdagmiddag" and "Freitagabend" are two words in one. */
const DAY_AND_PART = new RegExp(
  `(dag|tag|mittwoch|sonnabend)(ochtend|morgen|middag|namiddag|nachmittag|avond|abend|nacht)s?${EDGE}`,
  'giu',
);

/** "every week on Friday": the days of a week, right after it. */
const daysOfWeek = new RegExp(
  `^(?: ?,)? (?:(?:on|le|les|am|op|el|los|always|toujours|altijd|immer|siempre) )?((?:${DAY})(?:${TO_DAY}(?:${DAY})|${MORE_DAYS}))${EDGE}`,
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

const AT = '(?:at|around|à|vers|om|rond|um|gegen|a las|a la|sobre las)';
const CLOCK =
  '(\\d\\d?)(?:(?:[:.]| ?h ?| ?uhr )(\\d\\d))? ?(a\\.?m\\.?|p\\.?m\\.?|uhr|uur|heures?|h)?(?![\\p{L}\\d%€$])';
/** Right beside the day a number is the time: "every Monday at 9 send me the report". */
const timeAfter = new RegExp(`^ ?,? ?${AT} ${CLOCK}`, 'iu');
const timeBefore = new RegExp(`(?:^|[^\\p{L}])${AT} ${CLOCK} ?,? ?$`, 'iu');

const WHEN =
  'when|whenever|as soon as|each time|every time|quand|lorsque|dès que|chaque fois|wanneer|zodra|telkens als|als|wenn|sobald|cuando|cada vez que|en cuanto';
const EACH_NEW =
  '(?:for )?(?:every|each) new|(?:pour |à )chaque nouve(?:au|l|lle)|(?:bij|voor) (?:elke|elk|iedere|ieder) nieuwe?|(?:bei jeder|bei jedem|für jede|für jedes|für jeden) neuen?s?|(?:con|por|para) cada nuev[oa]';
const MAIL = 'e-?mails?|mails?|mailtje|courriels?|correos?(?: electrónicos?)?';
const FILE =
  'files?|documents?|pdfs?|invoices?|receipts?|scans?|photos?|pictures?|fichiers?|factures?|reçus?|bestand(?:en)?|documenten|facturen|factuur|bonnen|datei(?:en)?|dokumente?|rechnung(?:en)?|belege?|fotos?|archivos?|documentos?|facturas?|recibos?';
const ARRIVES =
  'arriv[\\p{L}]*|comes?|lands?|gets?|receiv[\\p{L}]*|appears?|reçoi[\\p{L}]*|tombe|binnenkom[\\p{L}]*|binnen|aankom[\\p{L}]*|krijg[\\p{L}]*|ontvang[\\p{L}]*|komt|kommt|ankomm[\\p{L}]*|eintr[\\p{L}]*|eingeht|landet|bekomm[\\p{L}]*|erhalt[\\p{L}]*|llega[\\p{L}]*|llegue[\\p{L}]*|recib[\\p{L}]*|entr[ea][\\p{L}]*|aparece';
const MESSAGE =
  'messages?|dms?|chats?|slack|telegram|whatsapp|discord|teams|bericht(?:en|je|jes)?|(?:chat|direkt)?nachricht(?:en)?|mensajes?';
/** Somebody writes. Only forms that are no order to the workflow, as far as the
 * language tells them apart. */
const WRITES =
  'writes?|sends|asks|texts|messages|écri[\\p{L}]*|envoie(?:nt)?|demande(?:nt)?|schrijf[\\p{L}]*|stuurt|sturen|vraagt|schreib[\\p{L}]*|schickt|sendet|fragt|escrib[\\p{L}]*|manda|env[ií]a|pregunta';
const word = (words: string): RegExp =>
  new RegExp(`(?:^|[^\\p{L}])(?:${words})${EDGE}`, 'iu');
const mailWord = word(MAIL);
const fileWord = word(FILE);
const arrives = word(ARRIVES);
/** "an invoice comes by mail", but not "a file arrives, send it by mail". */
const byMail = new RegExp(
  `(?:^|[^\\p{L}])(?:${ARRIVES}|${FILE})(?: in| an| ein| binnen)? (?:by|per|via|par|with|in|im|met|mit|con|por|en|dans) (?:\\p{L}+ )?(?:${MAIL}|mail ?box|inbox|postfach|posteingang|bo[iî]te mail|buz[oó]n)${EDGE}`,
  'iu',
);
/** A few words between two others, up to the edge of a word. */
const between = (most: number): string =>
  `(?=[^\\p{L}])[^,.]{0,${String(most)}}?[^\\p{L},.]`;
/** "a message arrives", "a customer writes to us on WhatsApp", "I get a message". */
const byMessage = new RegExp(
  `(?:^|[^\\p{L}])(?:(?:${MESSAGE})${between(44)}(?:${ARRIVES}|${WRITES})|(?:${WRITES}|${ARRIVES})${between(29)}(?:${MESSAGE}))${EDGE}`,
  'iu',
);
const messageWord = word(MESSAGE);
/** "a file arrives send me a message": what the person wants, not what arrives. */
const TO_ME =
  'me|us|moi|nous|mir|uns|mij|ons|m[áa]ndame|env[ií]ame|av[ií]same|escr[ií]beme|m[áa]ndanos|env[ií]anos';
const toMe = word(TO_ME);
const event = new RegExp(
  `(?:^|[^\\p{L}])(?:(${WHEN})${EDGE}|lorsqu'|dès qu'|(${EACH_NEW}) )`,
  'giu',
);

function daysOf(names: string): WeekdayDto[] {
  const named = (text: string): WeekdayDto[] =>
    WEEKDAYS.filter((day) =>
      new RegExp(`(?:^|[^\\p{L}])(?:${DAY_WORDS[day]})${EDGE}`, 'iu').test(text),
    );
  const last = new RegExp(`${TO_DAY}(${DAY})$`, 'iu').exec(names);
  const [from] = named(names.slice(0, last?.index));
  const [to] = named(last?.[1] ?? '');
  if (last === null || from === undefined || to === undefined) return named(names);
  // "Friday to Monday" goes over the end of the week.
  const week = [...WEEKDAYS, ...WEEKDAYS].slice(WEEKDAYS.indexOf(from));
  const run = week.slice(0, week.indexOf(to) + 1);
  return WEEKDAYS.filter((day) => run.includes(day));
}

/** What stands before and after the day, and which part of the day it names. */
function timeNear(
  before: string,
  after: string,
  part: 'afternoon' | 'evening' | 'tarde' | undefined,
): { hour: number; minute: number } | null {
  const clear = clearTime.exec(after);
  const plain = time.exec(after);
  const found =
    timeAfter.exec(after) ??
    timeBefore.exec(before) ??
    (clear !== null && (plain === null || clear.index <= plain.index) ? clear : plain);
  if (found === null) return null;
  // "Uhr", "uur" and "h" say nothing about the half of the day.
  const half = /^[ap]/iu.exec(found[3] ?? found[4] ?? '')?.[0].toLowerCase();
  const spoken = Number(found[1]);
  const minute = Number(found[2] ?? 0);
  // "every evening at 6" is 18:00, and "every night at 2" stays 2:00.
  const late =
    half === undefined &&
    ((part === 'evening' && spoken > 4) ||
      (part === 'afternoon' && spoken < 7) ||
      (part === 'tarde' && spoken > 0));
  const hour =
    (half === 'p' || late) && spoken < 12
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
  const end = found.index + found[0].length;
  const inWeek = week === undefined ? null : daysOfWeek.exec(text.slice(end));
  const named = names ?? found[9] ?? inWeek?.[1];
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
  // The part of the day and the time stand near the day, in the same line.
  let from = end + (inWeek?.[0].length ?? 0);
  const next = partOfDay.exec(text.slice(from));
  from += next?.[0].length ?? 0;
  const [after = ''] = text.slice(from, from + 90).split('\n');
  const before = text.slice(0, at).split('\n').at(-1) ?? '';
  const late = evening ?? next?.[3];
  const part =
    late !== undefined
      ? /^tarde/iu.test(late)
        ? 'tarde'
        : 'evening'
      : (afternoon ?? next?.[2]) !== undefined
        ? 'afternoon'
        : undefined;
  const usual = part === undefined ? MORNING : part === 'afternoon' ? AFTERNOON : EVENING;
  const clock = timeNear(before, after, part) ?? { hour: usual, minute: 0 };
  return { at, rhythm: { days, ...clock } };
}

type Happens = 'mail' | 'message' | 'files';

function eventIn(text: string): { at: number; kind: Happens } | null {
  for (const found of text.matchAll(event)) {
    const at = found.index;
    const [clause = ''] = text
      .slice(at + found[0].length, at + found[0].length + 90)
      .split(/[,.;:!?\n]/u);
    // "for every new mail" needs no "arrives".
    // "when a customer writes on WhatsApp" has a word of its own for it.
    const comes = arrives.test(clause) || byMessage.test(clause);
    if (found[2] === undefined && !comes) continue;
    const near = found[2] === undefined ? clause : clause.split(' ', 3).join(' ');
    // What arrives comes first: "when a file arrives send me an email".
    const mail = mailWord.exec(near)?.index ?? Infinity;
    const file = fileWord.exec(near)?.index ?? Infinity;
    // Not "when a file arrives, send me a message", with or without the comma.
    const said = (found[2] === undefined ? byMessage : messageWord).exec(near);
    const message = said === null || toMe.test(said[0]) ? undefined : said.index;
    const before = near.slice(0, message ?? 0);
    const other = Math.min(mail, file) < (message ?? 0) && arrives.test(before);
    if (message !== undefined && !other && !byMail.test(near) && mail > message)
      return { at, kind: 'message' };
    if (mail < file || byMail.test(near)) return { at, kind: 'mail' };
    if (file < Infinity) return { at, kind: 'files' };
  }
  return null;
}

/** When the person wants it to start, as far as the words say it. */
export function startInText(words: string): BuildStart {
  const text = words
    .normalize('NFC')
    .replace(/[’‘]/gu, "'")
    .replace(/[ \t\u00a0]+/gu, ' ')
    .replace(DAY_AND_PART, '$1 $2');
  const times = timesIn(text);
  const happens = eventIn(text);
  if (times !== null && (happens === null || times.at < happens.at))
    return { kind: 'times', rhythm: times.rhythm };
  // The computer of a paired browser can be too old for messages.
  if (happens === null || (happens.kind === 'message' && !offersMessages()))
    return { kind: 'hand' };
  return { kind: happens.kind };
}

/** The starts that a person can choose, besides the one in the text. */
export const USUAL_STARTS: Readonly<Record<string, BuildStart>> = {
  hand: { kind: 'hand' },
  daily: { kind: 'times', rhythm: { days: [...WEEKDAYS], hour: MORNING, minute: 0 } },
  workdays: { kind: 'times', rhythm: { days: WORKDAYS, hour: MORNING, minute: 0 } },
  weekly: { kind: 'times', rhythm: { days: ['mon'], hour: MORNING, minute: 0 } },
  mail: { kind: 'mail' },
  message: { kind: 'message' },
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
    case 'message':
      return 'when a message arrives';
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
    case 'message':
      return `How it starts: by itself, when somebody writes on Slack, WhatsApp, Telegram, Discord or Teams. Declare the required text inputs chatId, chatFrom, chatText and chatHistory and work with that one conversation: they are filled in at the start. ${alone}`;
    case 'files':
      return `How it starts: by itself, when a new file arrives in a folder. Declare the required input filePath, the full path of that one file, and work with that file: it is filled in at the start. ${alone}`;
  }
}
