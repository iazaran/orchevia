/** What a person reads about an answer that other AIs checked. */
import {
  isProven,
  namesOf,
  openPoints,
  type Checker,
  type OpinionPoint,
  type Opinions,
  type Said,
} from './second-opinion';

export type OpinionTone = 'ok' | 'warn' | 'neutral';

/** An AI that did not check the answer, and why. */
export function notChecked({ name, state, problem = '' }: Checker): string | null {
  switch (state) {
    case 'checked':
      return null;
    case 'noEvidence':
      return `${name} did not check the answer: nothing that it quoted is in the texts.`;
    case 'partly':
      return `${name} did not check the whole answer: the texts are too long, so it saw only a part.`;
    case 'wrongForm':
      return `${name} did not check the answer: it answered in the wrong form.`;
    case 'noAnswer':
      return `${name} did not check the answer: it said nothing. ${problem}`.trim();
    default:
      return `${name} was not asked.`;
  }
}

/** Why an AI is not independent. */
export function notIndependent({ name, same, sameAs }: Checker): string | null {
  const other = sameAs ?? 'the AI that writes the answer';
  switch (same) {
    case 'ai':
      return `${name} is the same AI as ${other}. It can make the same mistakes.`;
    case 'model':
      return `${name} uses the same model as ${other}. It can make the same mistakes.`;
    case 'provider':
      return `${name} comes from the same provider as ${other}. It can make the same mistakes.`;
    default:
      return null;
  }
}

/** The AIs of these points, each once. */
const whoOf = (opinions: Opinions, points: readonly OpinionPoint[]): string[] =>
  opinions.by
    .filter(({ id }) => points.some(({ by }) => by === id))
    .map((one) => one.name);

const DECIDED = {
  keep: ['You kept the answer as it was.', 'A person kept the answer as it was.'],
  take: ['You took the words of another AI.', 'A person took the words of another AI.'],
  own: ['You wrote the answer yourself.', 'A person wrote the answer.'],
  stop: ['You stopped the step.', 'A person stopped the step.'],
} as const;

/** The first line: never a vote, and never "right". A copy is read by others, so
 * nobody is "you" there. */
export function opinionLine(
  opinions: Opinions,
  forOthers = false,
): { text: string; tone: OpinionTone } {
  const { by, points, corrected, decided } = opinions;
  const checked = by.filter(({ state }) => state === 'checked');
  if (by.length > 0 && by.every(({ state }) => state === 'notAsked'))
    return {
      text: 'No other AI was asked, because this is a sample answer.',
      tone: 'neutral',
    };
  const open = whoOf(opinions, openPoints(opinions));
  if (open.length > 0) {
    const text =
      open.length === 1
        ? `${open[0] ?? ''} disagrees with this answer.`
        : `${namesOf(open)} disagree with this answer.`;
    return decided === undefined
      ? { text, tone: 'warn' }
      : {
          text: `${text} ${DECIDED[decided.chosen][forOthers ? 1 : 0]}`,
          tone: 'neutral',
        };
  }
  const settled = whoOf(
    opinions,
    points.filter(({ end }) => end === 'corrected' || end === 'withdrawn'),
  );
  if (settled.length > 0)
    return {
      text:
        corrected === true
          ? `The first AI corrected its answer, and ${namesOf(settled)} found nothing wrong with it any more.`
          : `${namesOf(settled)} disagreed at first and took it back.`,
      tone: 'ok',
    };
  if (checked.length === 0)
    return { text: 'No other AI checked this answer.', tone: 'warn' };
  const doubts = whoOf(opinions, points.filter(isDoubt));
  const calm = checked
    .filter(({ name }) => !doubts.includes(name))
    .map(({ name }) => name);
  if (calm.length === 0)
    return {
      text:
        doubts.length === 1
          ? `${doubts[0] ?? ''} disagrees, but without evidence.`
          : `${namesOf(doubts)} disagree, but without evidence.`,
      tone: 'warn',
    };
  return {
    text:
      calm.length === 1
        ? `1 other AI found nothing wrong: ${calm[0] ?? ''}.`
        : `${String(calm.length)} other AIs found nothing wrong: ${namesOf(calm)}.`,
    tone: checked.length === by.length && doubts.length === 0 ? 'ok' : 'warn',
  };
}

/** Somebody disagrees, and Orchevia found no evidence for it. */
const isDoubt = (point: OpinionPoint): boolean =>
  point.says === 'disagrees' && point.end === undefined;

/** What belongs to the first line, each a sentence. */
export function opinionNotes(opinions: Opinions): string[] {
  const { by, notUsed } = opinions;
  if (by.every(({ state }) => state === 'notAsked')) return [];
  return [
    ...by.map(notChecked),
    ...by.map(notIndependent),
    notUsed === undefined || notUsed === '' ? null : notUsed,
  ].filter((text) => text !== null);
}

/** How a point stands, as a word and a color. */
export function pointState(point: OpinionPoint): { words: string; pill: string } {
  switch (point.end) {
    case 'open':
      return { words: 'Disagrees', pill: 'status-failed' };
    case 'corrected':
      return { words: 'Corrected', pill: 'status-succeeded' };
    case 'withdrawn':
      return { words: 'Taken back', pill: 'status-succeeded' };
    default:
  }
  if (point.says === 'unclear') return { words: 'Cannot tell', pill: 'status-cancelled' };
  if (!isProven(point)) return { words: 'Without evidence', pill: 'status-paused' };
  return { words: 'Agrees', pill: 'status-succeeded' };
}

/** What Orchevia found of the quote of an AI. */
export function quoteState({ quote = '', from, inAnswer }: Said): {
  words: string;
  found: boolean;
} {
  if (inAnswer !== true)
    return { words: 'These words are not in the answer.', found: false };
  if (quote === '') return { words: 'No quote was given.', found: false };
  return from === undefined
    ? { words: 'Orchevia did not find this quote in the texts.', found: false }
    : { words: `Orchevia found this quote in “${from}”.`, found: true };
}

/** What a part of a check is, for the line of its row in a run. */
export function partLabel(
  part: string,
  name: string,
  round = 0,
): { label: string; purpose: string } {
  switch (part) {
    case 'answer':
      return {
        label: 'First answer',
        purpose: 'The answer that the other AIs check before it counts',
      };
    case 'reply':
      return {
        label: 'Reply to a disagreement',
        purpose: 'The first AI corrects its answer or defends it',
      };
    default:
      return {
        label: 'Second opinion',
        purpose:
          round > 0
            ? `${name} looks at its open points again`
            : `${name} checks the answer, without hearing the others`,
      };
  }
}
