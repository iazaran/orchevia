/**
 * A second opinion (v1.2.0): other AIs check the answer of an AI step. Each
 * goes through it with exact quotes, Orchevia looks for them, and the first AI
 * corrects its answer or defends it. What stays open is for the person. Mirrors
 * `crates/core/src/second_opinion.rs`; `src/test/second-opinion.json` pins both.
 */
import makers from './ai-makers.json';
import { profileModelName, type AgentProfile } from './agents';
import { isElsewhere } from './ai-services';
import { plainLetter } from './checks';
import {
  MAX_LABEL_CHARS,
  type Answer,
  type Question,
  type QuestionRound,
} from './questions';
import { canOnlyRead } from './rehearsal';
import { isRecord, resultMetadata } from './run-controls';
import type { StoredNodeResult, WorkflowNode } from './workflow';

/** AIs that check one answer. */
export const MOST_CHECKERS = 3;
/** How often a disagreement goes back to the first AI. */
export const MOST_ROUNDS = 2;
/** A quote with fewer letters says nothing. */
const SHORTEST = 3;
/** How a quote from the task itself is named. */
export const TASK = 'The task of this step';
/** The same for the rules that the AI got before its task. */
export const RULES = 'The rules for every AI step';
/** The longest answer that a person writes, in characters. */
export const MAX_OWN_ANSWER = 100_000;

/** What happens with a disagreement that stays. */
export type WhenOpen = 'ask' | 'goOn' | 'fail';

/** The setting of an AI step. */
export interface SecondOpinion {
  /** The ids of the AIs that check the answer. */
  by: string[];
  /** How often a disagreement goes back to the first AI. Without: once. */
  rounds?: number;
  /** Without: `ask`. */
  whenOpen?: WhenOpen;
}

export const opinionRounds = ({ rounds = 1 }: SecondOpinion): number =>
  Math.min(Math.max(rounds, 1), MOST_ROUNDS);

/** The setting of a step whose answer other AIs check. */
export function opinionOn(
  node: Pick<WorkflowNode, 'type' | 'config'>,
): SecondOpinion | null {
  const found = node.config.secondOpinion;
  return node.type === 'agent' && found !== undefined && found.by.length > 0
    ? found
    : null;
}

/** The ids of all AIs that a step asks: the one that writes and those that check. */
export const aisOf = (node: Pick<WorkflowNode, 'type' | 'config'>): string[] =>
  node.type !== 'agent'
    ? []
    : [node.config.agentProfileId ?? [], opinionOn(node)?.by ?? []].flat();

/** Whether a value of a file has the form of the setting. */
export function isSecondOpinion(value: unknown): value is SecondOpinion {
  if (!isRecord(value)) return false;
  const { by, rounds, whenOpen } = value;
  return (
    Array.isArray(by) &&
    by.every((one) => typeof one === 'string') &&
    (rounds === undefined ||
      (typeof rounds === 'number' && Number.isInteger(rounds) && rounds >= 0)) &&
    (whenOpen === undefined ||
      whenOpen === 'ask' ||
      whenOpen === 'goOn' ||
      whenOpen === 'fail')
  );
}

/** What is wrong with the setting of a step. */
export function opinionProblems({
  type,
  config,
}: Pick<WorkflowNode, 'type' | 'config'>): string[] {
  const setting = config.secondOpinion;
  if (setting === undefined) return [];
  if (type !== 'agent')
    return ['Only the answer of an AI step can be checked by another AI.'];
  const found: string[] = [];
  const by = setting.by.map((id) => id.trim());
  if (by.length === 0 || by.includes(''))
    found.push('Choose the AI that checks the answer, or turn this check off.');
  if (by.length > MOST_CHECKERS)
    found.push(`At most ${String(MOST_CHECKERS)} AIs can check one answer.`);
  if (by.some((id, at) => id !== '' && by.indexOf(id) < at))
    found.push('The same AI is there twice to check the answer.');
  const { rounds } = setting;
  if (
    rounds !== undefined &&
    (!Number.isInteger(rounds) || rounds < 1 || rounds > MOST_ROUNDS)
  )
    found.push(`A disagreement can go back to the AI 1 to ${String(MOST_ROUNDS)} times.`);
  return found;
}

/** The most questions to each AI that the check adds to one visit of a step. A
 * step that sends or changes something by itself is never asked again. */
export function opinionAttempts(
  node: Pick<WorkflowNode, 'type' | 'config'>,
  acts: boolean,
): { writer: number; each: number; all: number } {
  const setting = opinionOn(node);
  if (setting === null) return { writer: 0, each: 0, all: 0 };
  const writer = acts ? 0 : opinionRounds(setting);
  const each = 1 + writer;
  return { writer, each, all: writer + setting.by.length * each };
}

// -- Quotes ------------------------------------------------------------------

const WORD = /[\p{Alphabetic}\p{N}]/u;

interface Letters {
  found: string[];
  /** The place of each in the text, and the one after it. */
  places: [number, number][];
}

/** Only the form of quotation marks, spaces and line ends do not count. */
function lettersOf(text: string): Letters {
  const found: string[] = [];
  const places: [number, number][] = [];
  let at = 0;
  for (const one of text) {
    const letter = plainLetter(one);
    const from = at;
    at += one.length;
    if (letter === ' ' && (found.at(-1) ?? ' ') === ' ') continue;
    found.push(letter);
    places.push([from, at]);
  }
  return { found, places };
}

const trimmed = (text: string): string =>
  text.replace(/^\p{White_Space}+|\p{White_Space}+$/gu, '');

/** Where these words stand in a text. Nothing but spaces, line ends and the form
 * of quotation marks may differ, and a part of a word or of a number is not the
 * word. */
export function placesOf(text: string, words: string): [number, number][] {
  const found = exactPlaces(text, words);
  if (found.length > 0) return found;
  // An AI often puts a quote in quotation marks.
  const bare = trimmed(words).replace(
    /^["'\u2018\u2019\u201c\u201d\u201e«»]+|["'\u2018\u2019\u201c\u201d\u201e«»]+$/g,
    '',
  );
  return bare.length < trimmed(words).length ? exactPlaces(text, bare) : found;
}

function exactPlaces(text: string, words: string): [number, number][] {
  const looked = lettersOf(trimmed(words)).found;
  if (
    looked.filter((letter) => letter !== ' ').length < SHORTEST ||
    !looked.some((letter) => WORD.test(letter))
  )
    return [];
  const { found, places } = lettersOf(text);
  const isWord = (letter: string | undefined): boolean =>
    letter !== undefined && WORD.test(letter);
  const all: [number, number][] = [];
  for (let at = 0; at + looked.length <= found.length;) {
    const end = at + looked.length;
    if (
      looked.every((letter, index) => found[at + index] === letter) &&
      !(isWord(looked[0]) && isWord(found[at - 1])) &&
      !(isWord(looked.at(-1)) && isWord(found[end]))
    ) {
      all.push([places[at]?.[0] ?? 0, places[end - 1]?.[1] ?? 0]);
      at = end;
    } else at++;
  }
  return all;
}

/** A text that the step worked from, with the name that a person knows. */
export interface OpinionText {
  name: string;
  text: string;
}

const foundIn = (
  texts: readonly OpinionText[],
  quote: string | undefined,
): string | undefined =>
  texts.find((one) => placesOf(one.text, quote ?? '').length > 0)?.name;

// -- What an AI says ---------------------------------------------------------

export type Says = 'agrees' | 'disagrees' | 'unclear';

/** What an AI wrote for one point. Empty fields are left out. */
export interface RawPoint {
  /** The number of the earlier point that it is about, from 1. */
  point?: number;
  says: Says;
  /** The words of the answer. */
  words: string;
  why?: string;
  quote?: string;
  /** What should stand there instead. */
  instead?: string;
}

/** What an AI says about one place of an answer, tested. */
export interface Said extends Omit<RawPoint, 'point'> {
  /** The text in which Orchevia found the quote. Absent: in none of them. */
  from?: string;
  /** The words really stand in the answer. */
  inAnswer?: boolean;
}

/** What the first AI did with a disagreement, tested. */
export interface OpinionReply {
  does: 'corrects' | 'defends';
  why?: string;
  quote?: string;
  from?: string;
}

/** One point of an AI that checked the answer. */
export interface OpinionPoint extends Said {
  /** The id of this AI. */
  by: string;
  /** What the first AI answered last. */
  reply?: OpinionReply;
  /** What this AI says since then. */
  again?: Said;
  /** Only for a disagreement with evidence. */
  end?: 'corrected' | 'withdrawn' | 'open';
}

/** Every state but `checked` means that it did not check the answer. */
export type CheckerState =
  'checked' | 'noEvidence' | 'partly' | 'wrongForm' | 'noAnswer' | 'notAsked';

/** What two AIs have in common, so that they can make the same mistakes. */
export type Same = 'ai' | 'model' | 'provider';

/** An AI that checks the answer. */
export interface Checker {
  id: string;
  name: string;
  state: CheckerState;
  /** Why it did not check the answer. */
  problem?: string;
  same?: Same;
  /** The other AI that checks and has this in common with it. Absent: the AI
   * that wrote the answer. */
  sameAs?: string;
}

/** What the person decided about the disagreements that stayed. */
export interface Decided {
  chosen: 'keep' | 'take' | 'own' | 'stop';
  /** The ids of the AIs whose words the person took. */
  by?: string[];
}

/** Everything about one checked answer. */
export interface Opinions {
  /** The name of the AI that wrote the answer. */
  writer: string;
  by: Checker[];
  points: OpinionPoint[];
  /** The first AI corrected its answer. */
  corrected?: boolean;
  /** Why a correction was not used, or why the first AI was not asked for one. */
  notUsed?: string;
  /** The step changed files, which stay as they are. */
  files?: boolean;
  decided?: Decided;
}

/** Orchevia found the words in the answer and the quote in a text. */
export const isProven = (said: Said): boolean =>
  said.inAnswer === true && said.from !== undefined;

/** The disagreement as it stands about the answer of now. */
export const saidNow = (point: OpinionPoint): Said =>
  point.again?.says === 'disagrees' && point.again.inAnswer === true
    ? point.again
    : point;

export const openPoints = (opinions: Opinions): OpinionPoint[] =>
  opinions.points.filter((point) => point.end === 'open');

export const checkerName = (opinions: Opinions, id: string): string =>
  opinions.by.find((one) => one.id === id)?.name ?? id;

/** Those that have an open disagreement, in their order. */
const against = (opinions: Opinions): Checker[] => {
  const open = openPoints(opinions);
  return opinions.by.filter((one) => open.some((point) => point.by === one.id));
};

/** The part that a row has in a check: `answer`, `opinion`, `reply`, `asks` or
 * `result`. */
export function opinionPart(row: StoredNodeResult): {
  part: string;
  name?: string;
  by?: string;
  round?: number;
} | null {
  const mark = resultMetadata(row).secondOpinion;
  if (!isRecord(mark) || typeof mark.part !== 'string') return null;
  return {
    part: mark.part,
    ...(typeof mark.name === 'string' && { name: mark.name }),
    // Of a result this is the list of all who checked.
    ...(typeof mark.by === 'string' && { by: mark.by }),
    ...(typeof mark.round === 'number' && { round: mark.round }),
  };
}

/** What a row says about a second opinion, if it is the result of its step or
 * the question to the person. */
export function opinionsIn(row: StoredNodeResult): Opinions | null {
  const mark = resultMetadata(row).secondOpinion;
  if (!isRecord(mark) || (mark.part !== 'result' && mark.part !== 'asks')) return null;
  if (!Array.isArray(mark.by) || !Array.isArray(mark.points)) return null;
  const { part: _part, choices: _choices, ...opinions } = mark;
  return { writer: '', ...opinions } as unknown as Opinions;
}

// -- Testing -----------------------------------------------------------------

function tested(
  { point: _point, ...raw }: RawPoint,
  answer: string,
  texts: readonly OpinionText[],
): Said {
  const from = foundIn(texts, raw.quote);
  return {
    ...raw,
    ...(from !== undefined && { from }),
    ...(placesOf(answer, raw.words).length > 0 && { inAnswer: true }),
  };
}

/** The points of one AI, each tested against the answer and the texts. */
export function testPoints(
  by: string,
  raw: readonly RawPoint[],
  answer: string,
  texts: readonly OpinionText[],
): OpinionPoint[] {
  return raw.map((one) => {
    const said = tested(one, answer, texts);
    return {
      by,
      ...said,
      ...(said.says === 'disagrees' && isProven(said) && { end: 'open' as const }),
    };
  });
}

/** Whether an AI went through the answer, by what its points are worth. */
export function stateOf(points: readonly OpinionPoint[], cut: boolean): CheckerState {
  if (cut) return 'partly';
  return points.some(isProven) ? 'checked' : 'noEvidence';
}

/** What the first AI wrote for one point. */
export interface RawReply {
  point: number;
  does: OpinionReply['does'];
  why: string;
  quote: string;
}

/** Note what the first AI did with the points `asked`. Only a correction, or a
 * defence with a real quote, is something that the other AI can look at. Gives
 * back those points. */
export function noteReplies(
  points: OpinionPoint[],
  asked: readonly number[],
  replies: readonly RawReply[],
  texts: readonly OpinionText[],
): number[] {
  const toLookAt: number[] = [];
  asked.forEach((at, index) => {
    const reply = replies.filter((one) => one.point === index + 1).at(-1);
    const point = points[at];
    if (reply === undefined || point === undefined) return;
    const from = foundIn(texts, reply.quote);
    if (reply.does === 'corrects' || from !== undefined) toLookAt.push(at);
    const { again: _again, ...rest } = point;
    points[at] = {
      ...rest,
      reply: {
        does: reply.does,
        ...(reply.why !== '' && { why: reply.why }),
        ...(reply.quote !== '' && { quote: reply.quote }),
        ...(from !== undefined && { from }),
      },
    };
  });
  return toLookAt;
}

/** Note what an AI says about its own points now. It only closes one when it
 * says itself that the answer is right, about words that stand in the answer and
 * with a real quote: a proven disagreement ends with nothing less. */
export function noteLooks(
  points: OpinionPoint[],
  asked: readonly number[],
  raw: readonly RawPoint[],
  answer: string,
  texts: readonly OpinionText[],
): void {
  asked.forEach((at, index) => {
    const found = raw.filter((one) => one.point === index + 1).at(-1);
    const point = points[at];
    if (found === undefined || point === undefined) return;
    const again = tested(found, answer, texts);
    const end = point.reply?.does === 'corrects' ? 'corrected' : 'withdrawn';
    const closes = again.says === 'agrees' && isProven(again);
    points[at] = { ...point, again, ...(closes && { end }) };
  });
}

// -- Who is independent ------------------------------------------------------

/** An AI that Orchevia can hold to only answering. */
export const canCheckAnswers = (profile: AgentProfile): boolean =>
  canOnlyRead(profile) && !isElsewhere(profile.connection);

/** Mirrors `NEEDS_A_READER` in `second_opinion.rs`. */
export const NEEDS_A_CHECKER =
  'Orchevia cannot hold this AI to only reading, so it cannot check an answer. Choose Claude Code, Codex or an AI service.';

/** Why a chosen AI cannot check answers now, as a code of the check before a run. */
export type MissingChecker = 'ai-missing' | 'ai-not-suitable' | 'ai-service-not-ready';

function modelOf(profile: AgentProfile): string {
  const [first, second = ''] = profile.extraArgs;
  const run = profile.adapter === 'custom' && first === 'run' ? second : '';
  const model = (profileModelName(profile) ?? run).trim();
  // A service of many models puts the maker in front of the name.
  return (model.split('/').at(-1) ?? model).trim().toLowerCase();
}

/** Who makes the model of an AI, or null when its name does not say it. */
export function makerOf(profile: AgentProfile): string | null {
  // The name of an agent says nothing about the model behind it.
  if (isElsewhere(profile.connection)) return null;
  const model = modelOf(profile);
  for (const [word = '', maker = ''] of makers.models)
    for (let at = model.indexOf(word); at !== -1; at = model.indexOf(word, at + 1))
      if (!/\p{Alphabetic}/u.test(model[at - 1] ?? '')) return maker;
  if (profile.connection !== undefined) {
    const services: Readonly<Record<string, string>> = makers.services;
    return services[profile.connection.service] ?? null;
  }
  switch (profile.adapter) {
    case 'claude':
      return 'Anthropic';
    case 'codex':
      return 'OpenAI';
    case 'gemini':
    case 'antigravity':
      return 'Google';
    default:
      return null;
  }
}

/** What two AIs have in common, as far as it is known. */
export function sameOf(one: AgentProfile, other: AgentProfile): Same | null {
  if (one.id === other.id) return 'ai';
  const [model, also] = [modelOf(one), modelOf(other)];
  const [maker, by] = [makerOf(one), makerOf(other)];
  const sameMaker = maker !== null && maker === by;
  if (model === '' ? also === '' && sameMaker : model === also) return 'model';
  return sameMaker ? 'provider' : null;
}

/** The AIs of a step that check its answer, before they are asked. An AI that is
 * not there any more has only its id. */
export function checkersOf(
  setting: SecondOpinion,
  writer: AgentProfile | undefined,
  profiles: readonly AgentProfile[],
): Checker[] {
  const known: AgentProfile[] = [];
  return setting.by.map((id) => {
    const profile = profiles.find((one) => one.id === id);
    const one: Checker = { id, name: profile?.name ?? id, state: 'notAsked' };
    if (profile === undefined) return one;
    const same = writer === undefined ? null : sameOf(writer, profile);
    if (same !== null) one.same = same;
    else
      for (const other of known) {
        const like = sameOf(other, profile);
        if (like === null) continue;
        one.same = like;
        one.sameAs = other.name;
        break;
      }
    known.push(profile);
    return one;
  });
}

// -- What the person gets ----------------------------------------------------

/** "A", "A and B", "A, B and C" */
export const namesOf = (names: readonly string[]): string =>
  names.length < 2
    ? (names[0] ?? '')
    : `${names.slice(0, -1).join(', ')} and ${names.at(-1) ?? ''}`;

function short(text: string | undefined, most: number): string {
  const letters = Array.from(
    (text ?? '')
      .split(/\p{White_Space}+/u)
      .filter(Boolean)
      .join(' '),
  );
  return letters.length <= most
    ? letters.join('')
    : `${letters.slice(0, most).join('').trimEnd()}…`;
}

/** Why a step stopped because of a disagreement. */
export function stoppedByOpinion(opinions: Opinions): string {
  const [first, ...others] = openPoints(opinions);
  if (first === undefined) return 'You stopped this step.';
  const said = saidNow(first);
  const more =
    others.length === 0
      ? ''
      : others.length === 1
        ? ' Another point is open too.'
        : ` ${String(others.length)} other points are open too.`;
  return `“${checkerName(opinions, first.by)}” disagrees with “${short(said.words, 120)}”. ${short(said.why, 300)}${more}`;
}

/** The answer with the words of these points in it. Null when a point has no
 * words for it, or when nobody can tell for certain where they belong. */
function withWords(answer: string, points: readonly OpinionPoint[]): string | null {
  const changes = new Map<string, [number, number, string]>();
  for (const point of points) {
    const { words, instead = '' } = saidNow(point);
    const [place, second] = placesOf(answer, words);
    if (place === undefined || second !== undefined || instead === '') return null;
    changes.set(JSON.stringify([place, instead]), [...place, instead]);
  }
  const all = [...changes.values()].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  if (all.some((one, at) => at > 0 && (all[at - 1]?.[1] ?? 0) > one[0])) return null;
  let out = answer;
  for (const [from, to, words] of all.reverse())
    out = `${out.slice(0, from)}${words}${out.slice(to)}`;
  return out === answer ? null : out;
}

/** One of the answers that the person can choose. */
export interface OpinionChoice {
  label: string;
  chosen: Decided['chosen'];
  by?: string[];
  /** The answer that the run goes on with. */
  answer?: string;
}

export const KEEP = 'Keep the answer';
export const TAKE_ALL = 'Take all these corrections';
export const STOP = 'Stop here';

/** What the person can choose. */
export function opinionChoices(opinions: Opinions, answer: string): OpinionChoice[] {
  const found: OpinionChoice[] = [{ label: KEEP, chosen: 'keep', answer }];
  const open = openPoints(opinions);
  const all = against(opinions);
  for (const one of all) {
    const changed = withWords(
      answer,
      open.filter((point) => point.by === one.id),
    );
    if (changed === null) continue;
    let label = short(`Take the correction of ${one.name}`, MAX_LABEL_CHARS - 10);
    if (found.some((other) => other.label === label))
      label = `${label} (${String(found.length)})`;
    found.push({ label, chosen: 'take', by: [one.id], answer: changed });
  }
  if (all.length > 1) {
    const changed = withWords(answer, open);
    if (changed !== null)
      found.push({
        label: TAKE_ALL,
        chosen: 'take',
        by: all.map((one) => one.id),
        answer: changed,
      });
  }
  return [...found, { label: STOP, chosen: 'stop' }];
}

/** The name of the only question. */
export const OPINION_QUESTION = 'secondOpinion';

const ABOUT: Record<Decided['chosen'], string> = {
  keep: 'The run goes on with the answer as it is.',
  take: 'The run goes on with these words in the answer.',
  own: '',
  stop: 'This step fails, and no other step uses its answer.',
};

/** The question to the person, in the form of every question of a step. An older
 * app or browser shows it with everything that it needs in words. */
export function opinionQuestion(
  opinions: Opinions,
  choices: readonly OpinionChoice[],
): QuestionRound {
  const names = against(opinions).map((one) => one.name);
  let question =
    names.length === 1
      ? `${names[0] ?? ''} disagrees with this answer. What counts?`
      : `${namesOf(names)} disagree with this answer. What counts?`;
  openPoints(opinions).forEach((point, at) => {
    const said = saidNow(point);
    question += `\n\n${String(at + 1)}. The answer says “${short(said.words, 200)}”. ${checkerName(opinions, point.by)}: ${short(said.why, 300)} The quote is from “${said.from ?? ''}”: “${short(said.quote, 200)}”.`;
    // Whole, because "Take the correction" goes on with just these words.
    if (said.instead !== undefined && said.instead !== '')
      question += ` It should say “${said.instead}”.`;
    if (point.reply !== undefined)
      question += ` The first AI: ${short(point.reply.why, 300)}`;
    if (point.again?.says === 'agrees')
      question += ` After that ${checkerName(opinions, point.by)} agreed, but without evidence.`;
  });
  return {
    round: 1,
    items: [
      {
        id: OPINION_QUESTION,
        header: 'Second opinion',
        question,
        options: choices.map(({ label, chosen }) => ({
          label,
          description: ABOUT[chosen],
        })),
      },
    ],
  };
}

/** This question without the points, for where they stand beside it. */
export const shortRound = (round: QuestionRound): QuestionRound => ({
  ...round,
  items: round.items.map((item) => ({
    ...item,
    question: item.question.split('\n')[0] ?? item.question,
  })),
});

/** The answer of the person, as it is kept. A question of Orchevia itself has no
 * "decide yourself": without a choice nobody knows what counts. */
export function validDecision(
  asked: readonly Question[],
  answers: readonly Answer[],
): Answer[] {
  const [answer, more] = answers;
  if (answer === undefined || more !== undefined)
    throw new Error('Choose what counts, or write the answer yourself.');
  const labels = asked.flatMap((one) => (one.options ?? []).map(({ label }) => label));
  const { choices = [], text = '' } = answer;
  if (
    !asked.some((one) => one.id === answer.id) ||
    choices.some((one) => !labels.includes(one))
  )
    throw new Error('This is not one of the choices.');
  const own = trimmed(text);
  if (choices.length === 0 && own === '')
    throw new Error('Choose what counts, or write the answer yourself.');
  if (choices.length === 0 && Array.from(own).length > MAX_OWN_ANSWER)
    throw new Error(`An answer can have at most ${String(MAX_OWN_ANSWER)} characters.`);
  if (choices.length > 1 || (choices.length === 1 && own !== ''))
    throw new Error('Choose one of the answers or write your own, not both.');
  return [answer];
}

/** What the person decided, with the answer that counts now. Without an answer
 * the step stops. */
export function decidedBy(
  choices: readonly OpinionChoice[],
  answers: readonly Answer[],
): { decided: Decided; answer?: string } | null {
  const [answer] = answers;
  if (answer === undefined) return null;
  const [label] = answer.choices ?? [];
  if (label === undefined) {
    const own = trimmed(answer.text ?? '');
    return own === '' ? null : { decided: { chosen: 'own' }, answer: own };
  }
  const choice = choices.find((one) => one.label === label);
  if (choice === undefined) return null;
  return {
    decided: { chosen: choice.chosen, ...(choice.by !== undefined && { by: choice.by }) },
    ...(choice.answer !== undefined && { answer: choice.answer }),
  };
}
